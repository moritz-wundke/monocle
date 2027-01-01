using System;
using System.Collections.Generic;
using System.Reflection;
using Unity.CodeEditor;
using UnityEditor;
using UnityEngine;

namespace MoritzWundke.Monocle.Editor
{
    /// <summary>
    /// Discovers all <see cref="IMonocleIdeBackend"/> plugin modules across loaded Editor assemblies via <see cref="TypeCache"/>,
    /// tracks changes to Unity's configured External Script Editor, and fault-isolates plugin invocations.
    /// </summary>
    [InitializeOnLoad]
    public static class MonocleIdeRouter
    {
        private static readonly List<IMonocleIdeBackend> Backends = new List<IMonocleIdeBackend>();
        private static string _lastRawPath;
        private static double _nextPollTime;

        // Test hooks allowing deterministic EditMode unit tests without mutating user EditorPrefs
        internal static Func<string> EditorPathProviderOverride;
        internal static Action<bool> SyncDispatcherOverride;
        internal static Action<string> WarningLoggerOverride;

        public static IReadOnlyList<IMonocleIdeBackend> RegisteredBackends => Backends;

        public static IMonocleIdeBackend CurrentBackend { get; private set; } = DormantIdeBackend.Instance;

        public static MonocleEditorTarget CurrentTarget { get; private set; } =
            new MonocleEditorTarget(string.Empty, string.Empty, string.Empty);

        public static bool IsEnabled =>
            CurrentBackend != null &&
            CurrentBackend != DormantIdeBackend.Instance &&
            CurrentBackend.Capabilities != MonocleIdeCapabilities.None;

        public static event Action<IMonocleIdeBackend, MonocleEditorTarget> ActiveBackendChanged;

        static MonocleIdeRouter()
        {
            DiscoverPlugins();
            RefreshActiveIde(triggerSync: false);

            try
            {
                EditorApplication.focusChanged += _ => RefreshActiveIde(triggerSync: true);
                EditorApplication.update += ThrottledPoll;
            }
            catch
            {
                // Running in standalone headless .NET test host outside native Unity C++ runtime
            }
        }

        public static void DiscoverPlugins()
        {
            var discovered = new List<IMonocleIdeBackend>();
            IEnumerable<Type> candidateTypes = EnumerateCandidateBackendTypes();

            foreach (Type type in candidateTypes)
            {
                if (type == null || type.IsAbstract || type.IsInterface || type == typeof(DormantIdeBackend))
                {
                    continue;
                }

                // Skip nested private test stubs lacking parameterless constructors cleanly
                ConstructorInfo parameterlessCtor = type.GetConstructor(
                    BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance,
                    binder: null,
                    Type.EmptyTypes,
                    modifiers: null);
                if (parameterlessCtor == null)
                {
                    continue;
                }

                try
                {
                    if (Activator.CreateInstance(type, nonPublic: true) is IMonocleIdeBackend instance &&
                        !string.IsNullOrWhiteSpace(instance.Id))
                    {
                        discovered.Add(instance);
                    }
                }
                catch (Exception ex)
                {
                    SafeLogWarning(
                        $"[Monocle] Skipped IDE module '{type.FullName}' from assembly '{type.Assembly.GetName().Name}': {ex.Message}");
                }
            }

            SetRegisteredBackends(discovered);
        }

        private static IEnumerable<Type> EnumerateCandidateBackendTypes()
        {
            try
            {
                return TypeCache.GetTypesDerivedFrom<IMonocleIdeBackend>();
            }
            catch
            {
                // Fallback for standalone .NET test hosts or early batch-mode startup where Unity native TypeCache ECall is unavailable
                var fallback = new List<Type>();
                Type contract = typeof(IMonocleIdeBackend);
                foreach (Assembly asm in GetLoadedAssemblies())
                {
                    Type[] types;
                    try
                    {
                        types = asm.GetTypes();
                    }
                    catch (ReflectionTypeLoadException rtle)
                    {
                        types = rtle.Types;
                    }
                    catch
                    {
                        continue;
                    }

                    if (types == null) continue;
                    foreach (Type t in types)
                    {
                        if (t != null && !t.IsAbstract && !t.IsInterface && contract.IsAssignableFrom(t))
                        {
                            fallback.Add(t);
                        }
                    }
                }
                return fallback;
            }
        }

        internal static void SetRegisteredBackendsForTesting(IEnumerable<IMonocleIdeBackend> customBackends)
        {
            var list = new List<IMonocleIdeBackend>();
            if (customBackends != null)
            {
                foreach (IMonocleIdeBackend backend in customBackends)
                {
                    if (backend != null && backend != DormantIdeBackend.Instance && !string.IsNullOrWhiteSpace(backend.Id))
                    {
                        list.Add(backend);
                    }
                }
            }

            SetRegisteredBackends(list);
            _lastRawPath = null;
        }

        internal static IReadOnlyList<Assembly> GetLoadedAssemblies()
        {
#if UNITY_6000_5_OR_NEWER
            return UnityEngine.Assemblies.CurrentAssemblies.GetLoadedAssemblies();
#else
            return AppDomain.CurrentDomain.GetAssemblies();
#endif
        }

        internal static void ResetToProductionState()
        {
            EditorPathProviderOverride = null;
            SyncDispatcherOverride = null;
            WarningLoggerOverride = null;
            MonocleWorkspaceSync.ZedWorkspacesBaseDirOverrideForTesting = null;
            MonocleWorkspaceSync.ZedExtensionsDirOverrideForTesting = null;
            MonocleStyleSync.CompilerInfoOverrideForTesting = null;
            MonocleStyleSync.InvalidateCsprojCache();
            _lastRawPath = null;
            DiscoverPlugins();
            RefreshActiveIde(triggerSync: false);
        }

        private static void SetRegisteredBackends(List<IMonocleIdeBackend> list)
        {
            Backends.Clear();
            Backends.AddRange(list);

            // Deterministic ordering: highest Priority first, then alphabetical by Id
            Backends.Sort((a, b) =>
            {
                int cmp = b.Priority.CompareTo(a.Priority);
                return cmp != 0 ? cmp : string.Compare(a.Id, b.Id, StringComparison.Ordinal);
            });
        }

        private static void ThrottledPoll()
        {
            if (EditorApplication.timeSinceStartup < _nextPollTime) return;
            _nextPollTime = EditorApplication.timeSinceStartup + 0.75;
            RefreshActiveIde(triggerSync: true);
        }

        /// <summary>
        /// Evaluates Unity's currently configured External Script Editor and switches active backend if changed.
        /// </summary>
        public static void RefreshActiveIde(bool triggerSync)
        {
            string rawPath = SafeGetCurrentEditorPath();
            if (_lastRawPath != null && string.Equals(rawPath, _lastRawPath, StringComparison.Ordinal))
            {
                return;
            }

            _lastRawPath = rawPath;
            MonocleEditorTarget nextTarget = BuildTarget(rawPath);
            IMonocleIdeBackend nextBackend = ResolveBackend(nextTarget);
            IMonocleIdeBackend previousBackend = CurrentBackend;

            if (previousBackend != null && previousBackend != DormantIdeBackend.Instance)
            {
                TryInvoke(previousBackend, b => b.OnDeactivated(), "OnDeactivated");
            }

            CurrentTarget = nextTarget;
            CurrentBackend = nextBackend ?? DormantIdeBackend.Instance;

            if (!TryInvoke(CurrentBackend, b => b.OnActivated(CurrentTarget), "OnActivated"))
            {
                // Faulty plugin during activation -> degrade gracefully to Dormant
                CurrentBackend = DormantIdeBackend.Instance;
            }

            try
            {
                ActiveBackendChanged?.Invoke(CurrentBackend, CurrentTarget);
            }
            catch (Exception ex)
            {
                SafeLogWarning($"[Monocle] ActiveBackendChanged listener failed: {ex.Message}");
            }

            if (triggerSync && HasCapability(MonocleIdeCapabilities.WorkspaceSync))
            {
                RequestSync(isManualSync: false);
            }
        }

        public static bool HasCapability(MonocleIdeCapabilities capability) =>
            CurrentBackend != null && (CurrentBackend.Capabilities & capability) == capability;

        public static MonocleEditorTarget BuildTarget(string rawPath) =>
            MonocleEditorTarget.FromPath(rawPath);

        public static IMonocleIdeBackend ResolveBackend(MonocleEditorTarget target)
        {
            if (target.IsEmpty) return DormantIdeBackend.Instance;

            foreach (IMonocleIdeBackend backend in Backends)
            {
                try
                {
                    if (backend.CanHandle(target))
                    {
                        return backend;
                    }
                }
                catch (Exception ex)
                {
                    SafeLogWarning($"[Monocle] IDE module '{backend.Id}' threw during CanHandle: {ex.Message}");
                }
            }

            return DormantIdeBackend.Instance;
        }

        public static void RequestSync(bool isManualSync)
        {
            if (!HasCapability(MonocleIdeCapabilities.WorkspaceSync)) return;

            if (SyncDispatcherOverride != null)
            {
                SyncDispatcherOverride(isManualSync);
                return;
            }

            MonocleWorkspaceSync.SyncWorkspace(
                silent: !isManualSync,
                slnPathOverride: null,
                slnContentOverride: null);
        }

        public static bool RequestSyncBackendWithContext(MonocleSyncContext context, out string summaryMessage)
        {
            summaryMessage = string.Empty;
            if (!HasCapability(MonocleIdeCapabilities.WorkspaceSync) || context == null)
            {
                return false;
            }

            bool changed = false;
            string msg = string.Empty;
            bool ok = TryInvoke(
                CurrentBackend,
                b => changed = b.SyncWorkspace(context, out msg),
                "SyncWorkspace");

            summaryMessage = ok ? (msg ?? string.Empty) : $"Module '{CurrentBackend.Id}' failed during SyncWorkspace.";
            return ok && changed;
        }

        public static void RequestExtensionInstall()
        {
            if (!HasCapability(MonocleIdeCapabilities.VsixExtension) &&
                !HasCapability(MonocleIdeCapabilities.CompanionExtension))
            {
                return;
            }
            string projectRoot = MonocleWorkspaceSync.GetProjectRoot();
            TryInvoke(
                CurrentBackend,
                b => b.InstallOrUpdateExtension(CurrentTarget, projectRoot),
                "InstallOrUpdateExtension");
        }

        public static bool RequestOpenProject(string filePath = "", int line = -1, int column = -1)
        {
            if (!IsEnabled) return false;

            string projectRoot = MonocleWorkspaceSync.GetProjectRoot();
            bool opened = false;
            bool ok = TryInvoke(
                CurrentBackend,
                b => opened = b.TryOpenProject(CurrentTarget, projectRoot, filePath, line, column),
                "TryOpenProject");
            return ok && opened;
        }

        internal static bool TryInvoke(IMonocleIdeBackend backend, Action<IMonocleIdeBackend> action, string phase)
        {
            if (backend == null || backend == DormantIdeBackend.Instance) return true;
            try
            {
                action(backend);
                return true;
            }
            catch (Exception ex)
            {
                SafeLogWarning(
                    $"[Monocle] IDE module '{backend.DisplayName}' ({backend.Id}) failed in {phase}: {ex.Message}");
                return false;
            }
        }

        private static void SafeLogWarning(string message)
        {
            if (WarningLoggerOverride != null)
            {
                WarningLoggerOverride(message);
                return;
            }

            try
            {
                Debug.LogWarning(message);
            }
            catch
            {
                // Standalone .NET test host outside native Unity C++ runtime
            }
        }

        private static string SafeGetCurrentEditorPath()
        {
            if (EditorPathProviderOverride != null)
            {
                try
                {
                    return EditorPathProviderOverride() ?? string.Empty;
                }
                catch
                {
                    return string.Empty;
                }
            }

            try
            {
                string current = CodeEditor.CurrentEditorInstallation;
                if (!string.IsNullOrWhiteSpace(current))
                {
                    return current;
                }
            }
            catch
            {
                // Fall back to EditorPrefs below
            }

            try
            {
                return EditorPrefs.GetString("kScriptsDefaultApp", string.Empty) ?? string.Empty;
            }
            catch
            {
                return string.Empty;
            }
        }
    }
}
