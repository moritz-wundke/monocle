using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using UnityEditor;
using UnityEditor.PackageManager;
using UnityEditor.PackageManager.Requests;
using UnityEngine;

namespace MoritzWundke.Monocle.Editor
{
    /// <summary>
    /// Bridges <see cref="MonocleExternalCodeEditor"/> to Unity's <c>com.unity.ide.visualstudio</c>
    /// (<c>SdkStyleProjectGeneration</c> / <c>ProjectGeneration</c>) via reflection so SDK-style <c>.csproj</c>
    /// and <c>.sln</c>/<c>.slnx</c> files remain active when RSCode, Zed, or a third-party Monocle IDE plugin
    /// is selected as Unity's External Script Editor—without taking a hard compile-time assembly dependency.
    /// </summary>
    internal static class MonocleCsprojGeneratorBridge
    {
        private static readonly string[] VstuAssemblyNames =
        {
            "Unity.VisualStudio.Editor",
            "Microsoft.Unity.VisualStudio.Editor"
        };
        private const string VstuPackageId = "com.unity.ide.visualstudio";
        private const string ProjectGenFlagPrefsKey = "unity_project_generation_flag";

        // Matches Microsoft.Unity.VisualStudio.Editor.ProjectGenerationFlag bit values
        [Flags]
        internal enum GenerationFlags
        {
            None = 0,
            Embedded = 1,
            Local = 2,
            Registry = 4,
            Git = 8,
            BuiltIn = 16,
            Unknown = 32,
            PlayerAssemblies = 64,
            LocalTarBall = 128
        }

        private static bool _resolved;
        private static double _nextRetryTime;
        private static object _generatorInstance;
        private static MethodInfo _syncMethod;
        private static MethodInfo _syncIfNeededMethod;
        private static MethodInfo _hasSolutionBeenGeneratedMethod;
        private static PropertyInfo _assemblyNameProviderProp;
        private static MethodInfo _toggleProjectGenerationMethod;
        private static PropertyInfo _projectGenerationFlagProp;
        private static Type _flagEnumType;
        private static bool _isSdkStyleGenerator;
        private static AddRequest _pendingVstuInstallRequest;

        public static bool IsGeneratorAvailable
        {
            get
            {
                EnsureGeneratorResolved();
                return _generatorInstance != null && _syncMethod != null;
            }
        }

        internal static bool IsVstuInstallInProgress =>
            _pendingVstuInstallRequest != null && !_pendingVstuInstallRequest.IsCompleted;

        internal static void RequestInstallVisualStudioEditorPackage() =>
            InstallVisualStudioEditorPackage();

        internal static void EnsureEmbeddedAndLocalFlagsEnabled()
        {
            EnsureGeneratorResolved();
            GenerationFlags flags = ReadCurrentFlags();
            if ((flags & GenerationFlags.Embedded) == 0)
            {
                ToggleFlag(GenerationFlags.Embedded, flags);
                flags = ReadCurrentFlags();
            }
            if ((flags & GenerationFlags.Local) == 0)
            {
                ToggleFlag(GenerationFlags.Local, flags);
            }
        }

        public static void EnsureSolutionGenerated()
        {
            EnsureGeneratorResolved();
            if (_generatorInstance == null || _syncMethod == null) return;

            try
            {
                if (_hasSolutionBeenGeneratedMethod != null)
                {
                    object hasSln = _hasSolutionBeenGeneratedMethod.Invoke(_generatorInstance, null);
                    if (hasSln is bool exists && exists)
                    {
                        return;
                    }
                }

                _syncMethod.Invoke(_generatorInstance, null);
            }
            catch (Exception ex)
            {
                Debug.LogWarning($"[Monocle] Failed to generate initial C# solution files: {ex.Message}");
            }
        }

        public static void SyncAll()
        {
            EnsureGeneratorResolved();
            if (_generatorInstance == null || _syncMethod == null) return;

            try
            {
                _syncMethod.Invoke(_generatorInstance, null);
            }
            catch (Exception ex)
            {
                Debug.LogWarning($"[Monocle] Failed to sync .csproj / solution files: {ex.Message}");
            }
        }

        public static void SyncIfNeeded(
            string[] addedFiles,
            string[] deletedFiles,
            string[] movedFiles,
            string[] movedFromFiles,
            string[] importedFiles)
        {
            EnsureGeneratorResolved();
            if (_generatorInstance == null || _syncIfNeededMethod == null) return;

            try
            {
                IEnumerable<string> affected = (addedFiles ?? Array.Empty<string>())
                    .Union(deletedFiles ?? Array.Empty<string>())
                    .Union(movedFiles ?? Array.Empty<string>())
                    .Union(movedFromFiles ?? Array.Empty<string>());

                _syncIfNeededMethod.Invoke(
                    _generatorInstance,
                    new object[] { affected, importedFiles ?? Array.Empty<string>() });
            }
            catch (Exception ex)
            {
                Debug.LogWarning($"[Monocle] Failed during incremental .csproj sync: {ex.Message}");
            }
        }

        public static void DrawProjectGenerationPreferencesGui()
        {
            EnsureGeneratorResolved();

            if (_generatorInstance == null)
            {
                EditorGUILayout.HelpBox(
                    "Install Unity's 'Visual Studio Editor' package (com.unity.ide.visualstudio 2.0.20+) so Monocle can generate modern SDK-style .csproj and .sln/.slnx files for Roslyn C# intelligence.",
                    MessageType.Warning);

                using (new EditorGUI.DisabledScope(_pendingVstuInstallRequest != null && !_pendingVstuInstallRequest.IsCompleted))
                {
                    if (GUILayout.Button("Install com.unity.ide.visualstudio", GUILayout.Width(252f)))
                    {
                        InstallVisualStudioEditorPackage();
                    }
                }
                return;
            }

            EditorGUILayout.LabelField("Generate .csproj files for:");
            EditorGUI.indentLevel++;
            {
                GenerationFlags currentFlags = ReadCurrentFlags();
                DrawFlagToggle(currentFlags, GenerationFlags.Embedded, "Embedded packages", string.Empty);
                DrawFlagToggle(currentFlags, GenerationFlags.Local, "Local packages", string.Empty);
                DrawFlagToggle(currentFlags, GenerationFlags.Registry, "Registry packages", string.Empty);
                DrawFlagToggle(currentFlags, GenerationFlags.Git, "Git packages", string.Empty);
                DrawFlagToggle(currentFlags, GenerationFlags.BuiltIn, "Built-in packages", string.Empty);
                DrawFlagToggle(currentFlags, GenerationFlags.LocalTarBall, "Local tarball", string.Empty);
                DrawFlagToggle(currentFlags, GenerationFlags.Unknown, "Packages from unknown sources", string.Empty);

                if (!_isSdkStyleGenerator)
                {
                    DrawFlagToggle(
                        currentFlags,
                        GenerationFlags.PlayerAssemblies,
                        "Player projects",
                        "For each player project generate an additional csproj with the name 'project-player.csproj'");
                }

                Rect btnRect = EditorGUI.IndentedRect(EditorGUILayout.GetControlRect());
                btnRect.width = 252f;
                if (GUI.Button(btnRect, "Regenerate project files"))
                {
                    SyncAll();
                    MonocleIdeRouter.RequestSync(isManualSync: true);
                }
            }
            EditorGUI.indentLevel--;
        }

        private static void DrawFlagToggle(GenerationFlags currentFlags, GenerationFlags flag, string label, string tooltip)
        {
            bool prev = (currentFlags & flag) == flag;
            bool next = EditorGUILayout.Toggle(new GUIContent(label, tooltip), prev);
            if (next != prev)
            {
                ToggleFlag(flag, currentFlags);
            }
        }

        internal static GenerationFlags ReadCurrentFlags()
        {
            try
            {
                if (_generatorInstance != null && _assemblyNameProviderProp != null && _projectGenerationFlagProp != null)
                {
                    object provider = _assemblyNameProviderProp.GetValue(_generatorInstance);
                    if (provider != null)
                    {
                        object val = _projectGenerationFlagProp.GetValue(provider);
                        if (val != null)
                        {
                            return (GenerationFlags)Convert.ToInt32(val);
                        }
                    }
                }
            }
            catch
            {
                // Fall back to EditorPrefs
            }

            return (GenerationFlags)EditorPrefs.GetInt(
                ProjectGenFlagPrefsKey,
                (int)(GenerationFlags.Embedded | GenerationFlags.Local));
        }

        internal static void ToggleFlag(GenerationFlags flag, GenerationFlags currentFlags)
        {
            try
            {
                if (_generatorInstance != null &&
                    _assemblyNameProviderProp != null &&
                    _toggleProjectGenerationMethod != null &&
                    _flagEnumType != null)
                {
                    object provider = _assemblyNameProviderProp.GetValue(_generatorInstance);
                    if (provider != null)
                    {
                        object enumArg = Enum.ToObject(_flagEnumType, (int)flag);
                        _toggleProjectGenerationMethod.Invoke(provider, new[] { enumArg });
                        return;
                    }
                }
            }
            catch
            {
                // Fall back to direct EditorPrefs update
            }

            GenerationFlags updated = currentFlags ^ flag;
            EditorPrefs.SetInt(ProjectGenFlagPrefsKey, (int)updated);
        }

        internal static void ResetForTesting()
        {
            _resolved = false;
            _nextRetryTime = 0;
            _generatorInstance = null;
            _syncMethod = null;
            _syncIfNeededMethod = null;
            _hasSolutionBeenGeneratedMethod = null;
            _assemblyNameProviderProp = null;
            _toggleProjectGenerationMethod = null;
            _projectGenerationFlagProp = null;
            _flagEnumType = null;
            _isSdkStyleGenerator = false;
        }

        internal static Assembly FindVstuAssembly(IEnumerable<Assembly> assemblies = null)
        {
            Assembly[] pool = (assemblies ?? AppDomain.CurrentDomain.GetAssemblies()).ToArray();

            foreach (string candidateName in VstuAssemblyNames)
            {
                Assembly match = pool.FirstOrDefault(a =>
                    a != null && string.Equals(a.GetName().Name, candidateName, StringComparison.Ordinal));
                if (match != null)
                {
                    return match;
                }
            }

            foreach (Assembly asm in pool)
            {
                if (asm == null) continue;
                try
                {
                    if (asm.GetType("Microsoft.Unity.VisualStudio.Editor.ProjectGeneration", throwOnError: false) != null ||
                        asm.GetType("Microsoft.Unity.VisualStudio.Editor.SdkStyleProjectGeneration", throwOnError: false) != null)
                    {
                        return asm;
                    }
                }
                catch
                {
                    // Ignore dynamic or unloadable assemblies
                }
            }

            return null;
        }

        private static void EnsureGeneratorResolved()
        {
            if (_resolved && _generatorInstance != null) return;

            double now = SafeGetTimeSinceStartup();
            if (!_resolved && now > 0 && now < _nextRetryTime)
            {
                return;
            }

            _nextRetryTime = now + 1.0;

            try
            {
                Assembly vstuAsm = FindVstuAssembly();
                if (vstuAsm == null) return;

                if (TryBindGeneratorFromAssembly(vstuAsm))
                {
                    _resolved = true;
                }
            }
            catch (Exception ex)
            {
                Debug.LogWarning($"[Monocle] Could not initialize VSTU project generator bridge: {ex.Message}");
                _generatorInstance = null;
            }
        }

        internal static bool TryBindGeneratorFromAssembly(Assembly vstuAsm)
        {
            if (vstuAsm == null) return false;

            const BindingFlags InstanceFlags = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance;
            const BindingFlags StaticFlags = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static;

            _generatorInstance = null;
            _isSdkStyleGenerator = false;

            // Prefer GeneratorFactory.GetInstance(GeneratorStyle.SDK) from com.unity.ide.visualstudio (Unity.VisualStudio.Editor),
            // falling back to SdkStyleProjectGeneration / ProjectGeneration constructors across older VSTU releases.
            Type factoryType = vstuAsm.GetType("Microsoft.Unity.VisualStudio.Editor.GeneratorFactory");
            Type styleEnumType = vstuAsm.GetType("Microsoft.Unity.VisualStudio.Editor.GeneratorStyle");
            Type sdkGenType = vstuAsm.GetType("Microsoft.Unity.VisualStudio.Editor.SdkStyleProjectGeneration");
            Type baseGenType = vstuAsm.GetType("Microsoft.Unity.VisualStudio.Editor.ProjectGeneration");
            Type iGenType = vstuAsm.GetType("Microsoft.Unity.VisualStudio.Editor.IGenerator");
            _flagEnumType = vstuAsm.GetType("Microsoft.Unity.VisualStudio.Editor.ProjectGenerationFlag");

            if (factoryType != null && styleEnumType != null && styleEnumType.IsEnum)
            {
                MethodInfo getInstance = factoryType.GetMethod(
                    "GetInstance",
                    StaticFlags,
                    binder: null,
                    new[] { styleEnumType },
                    modifiers: null);
                if (getInstance != null)
                {
                    object sdkEnumVal = Enum.IsDefined(styleEnumType, "SDK")
                        ? Enum.Parse(styleEnumType, "SDK")
                        : Enum.ToObject(styleEnumType, 1);
                    _generatorInstance = getInstance.Invoke(null, new[] { sdkEnumVal });
                    if (_generatorInstance != null)
                    {
                        _isSdkStyleGenerator =
                            _generatorInstance.GetType().Name.IndexOf("SdkStyle", StringComparison.OrdinalIgnoreCase) >= 0;
                    }
                }
            }

            if (_generatorInstance == null && sdkGenType != null)
            {
                ConstructorInfo ctor = sdkGenType.GetConstructor(InstanceFlags, binder: null, Type.EmptyTypes, modifiers: null);
                if (ctor != null)
                {
                    _generatorInstance = ctor.Invoke(null);
                    _isSdkStyleGenerator = true;
                }
            }

            if (_generatorInstance == null && baseGenType != null && !baseGenType.IsAbstract)
            {
                ConstructorInfo emptyCtor = baseGenType.GetConstructor(InstanceFlags, binder: null, Type.EmptyTypes, modifiers: null);
                if (emptyCtor != null)
                {
                    _generatorInstance = emptyCtor.Invoke(null);
                }
                else
                {
                    string projectRoot = MonocleWorkspaceSync.GetProjectRoot();
                    ConstructorInfo dirCtor = baseGenType.GetConstructor(
                        InstanceFlags,
                        binder: null,
                        new[] { typeof(string) },
                        modifiers: null);
                    if (dirCtor != null)
                    {
                        _generatorInstance = dirCtor.Invoke(new object[] { projectRoot });
                    }
                }
            }

            if (_generatorInstance == null) return false;

            Type methodSource = iGenType ?? _generatorInstance.GetType();
            _syncMethod = methodSource.GetMethod("Sync", InstanceFlags, binder: null, Type.EmptyTypes, modifiers: null)
                          ?? _generatorInstance.GetType().GetMethod("Sync", InstanceFlags, binder: null, Type.EmptyTypes, modifiers: null);

            _syncIfNeededMethod = methodSource.GetMethod(
                "SyncIfNeeded",
                InstanceFlags,
                binder: null,
                new[] { typeof(IEnumerable<string>), typeof(IEnumerable<string>) },
                modifiers: null)
                ?? _generatorInstance.GetType().GetMethod(
                    "SyncIfNeeded",
                    InstanceFlags,
                    binder: null,
                    new[] { typeof(IEnumerable<string>), typeof(IEnumerable<string>) },
                    modifiers: null);

            _hasSolutionBeenGeneratedMethod = methodSource.GetMethod(
                "HasSolutionBeenGenerated",
                InstanceFlags,
                binder: null,
                Type.EmptyTypes,
                modifiers: null)
                ?? _generatorInstance.GetType().GetMethod(
                    "HasSolutionBeenGenerated",
                    InstanceFlags,
                    binder: null,
                    Type.EmptyTypes,
                    modifiers: null);

            _assemblyNameProviderProp = methodSource.GetProperty("AssemblyNameProvider", InstanceFlags)
                                        ?? _generatorInstance.GetType().GetProperty("AssemblyNameProvider", InstanceFlags);

            if (_assemblyNameProviderProp != null)
            {
                Type providerType = _assemblyNameProviderProp.PropertyType;
                _projectGenerationFlagProp = providerType.GetProperty("ProjectGenerationFlag", InstanceFlags);
                if (_flagEnumType != null)
                {
                    _toggleProjectGenerationMethod = providerType.GetMethod(
                        "ToggleProjectGeneration",
                        InstanceFlags,
                        binder: null,
                        new[] { _flagEnumType },
                        modifiers: null);
                }
            }

            return _syncMethod != null;
        }

        private static double SafeGetTimeSinceStartup()
        {
            try
            {
                return EditorApplication.timeSinceStartup;
            }
            catch
            {
                return 0;
            }
        }

        private static void InstallVisualStudioEditorPackage()
        {
            if (_pendingVstuInstallRequest != null && !_pendingVstuInstallRequest.IsCompleted) return;
            Debug.Log($"[Monocle] Installing '{VstuPackageId}' via Unity Package Manager...");
            _pendingVstuInstallRequest = Client.Add(VstuPackageId);
            EditorApplication.update += PollVstuInstall;
        }

        private static void PollVstuInstall()
        {
            if (_pendingVstuInstallRequest == null)
            {
                EditorApplication.update -= PollVstuInstall;
                return;
            }
            if (!_pendingVstuInstallRequest.IsCompleted) return;

            EditorApplication.update -= PollVstuInstall;
            if (_pendingVstuInstallRequest.Status == StatusCode.Success)
            {
                _resolved = false;
                _nextRetryTime = 0;
                Debug.Log($"[Monocle] Installed '{VstuPackageId}'. Regenerating C# project files...");
                SyncAll();
                MonocleIdeRouter.RequestSync(isManualSync: false);
                SettingsService.NotifySettingsProviderChanged();
                EditorWindow.focusedWindow?.Repaint();
            }
            else
            {
                Debug.LogWarning($"[Monocle] Failed to install '{VstuPackageId}': {_pendingVstuInstallRequest.Error?.message}");
            }
            _pendingVstuInstallRequest = null;
        }
    }
}
