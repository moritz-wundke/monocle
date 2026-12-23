using System;
using System.Collections.Generic;
using Unity.CodeEditor;
using UnityEditor;
using UnityEngine;

namespace MoritzWundke.Monocle.Editor
{
    /// <summary>
    /// Selective <see cref="IExternalCodeEditor"/> registered by Monocle to auto-discover and manage IDEs
    /// that lack an official Unity IDE package (RSCode, Zed, and custom <see cref="IMonocleIdeBackend"/> plugins
    /// declaring <see cref="MonocleIdeCapabilities.ClaimsExternalCodeEditor"/>), while yielding completely to
    /// <c>com.unity.ide.visualstudio</c>, <c>com.unity.ide.rider</c>, and other native integrations.
    /// </summary>
    [InitializeOnLoad]
    public sealed class MonocleExternalCodeEditor : IExternalCodeEditor
    {
        public static readonly MonocleExternalCodeEditor Instance = new MonocleExternalCodeEditor();

        [ThreadStatic]
        private static bool _inTryGetInstallation;

        private CodeEditor.Installation[] _cachedInstallations;

        static MonocleExternalCodeEditor()
        {
            try
            {
                CodeEditor.Register(Instance);
                Instance.EnsurePrioritizedInCodeEditorRegistry(rebindIfHijacked: false);
                EditorApplication.delayCall += () => Instance.EnsurePrioritizedInCodeEditorRegistry(rebindIfHijacked: true);
            }
            catch (Exception ex)
            {
                try
                {
                    Debug.LogWarning($"[Monocle] Could not register MonocleExternalCodeEditor: {ex.Message}");
                }
                catch
                {
                    // Running in standalone headless .NET test host outside native Unity C++ runtime
                }
            }
        }

        private MonocleExternalCodeEditor()
        {
        }

        internal static string FormatMonocleInstallationName(string rawName)
        {
            string trimmed = (rawName ?? string.Empty).Trim();
            if (string.IsNullOrEmpty(trimmed)) return "Monocle IDE (Monocle)";
            if (trimmed.EndsWith("(Monocle)", StringComparison.OrdinalIgnoreCase))
            {
                return trimmed;
            }
            return $"{trimmed} (Monocle)";
        }

        internal static bool PrioritizeEditorInList<T>(IList<T> editors, T target) where T : class
        {
            if (editors == null || target == null || editors.Count == 0) return false;
            if (ReferenceEquals(editors[0], target)) return false;

            int existingIdx = -1;
            for (int i = 1; i < editors.Count; i++)
            {
                if (ReferenceEquals(editors[i], target))
                {
                    existingIdx = i;
                    break;
                }
            }

            if (existingIdx < 0) return false;
            editors.RemoveAt(existingIdx);
            editors.Insert(0, target);
            return true;
        }

        /// <summary>
        /// Returns <c>true</c> only when <paramref name="otherEditor"/> is a dedicated third-party <see cref="IExternalCodeEditor"/>
        /// that should supersede Monocle. Explicitly ignores <c>DefaultExternalCodeEditor</c> and Unity's built-in
        /// <c>VisualStudioEditor</c> (<c>com.unity.ide.visualstudio</c>), whose <c>.*Code.*\.app$</c> / <c>.*Code.*\.exe$</c> / <c>*code</c>
        /// discovery regexes falsely hijack non-VS-Code editors containing "Code" in their name (such as <c>RSCode.app</c> / <c>rscode.exe</c>).
        /// Standard VS Code is unaffected because <c>VsCodeCompatibleBackend</c> does not set <see cref="MonocleIdeCapabilities.ClaimsExternalCodeEditor"/>.
        /// </summary>
        internal static bool ShouldYieldToOtherCodeEditor(object otherEditor, object selfEditor)
        {
            if (otherEditor == null || ReferenceEquals(otherEditor, selfEditor))
            {
                return false;
            }

            string typeName = otherEditor.GetType().Name;
            string fullName = otherEditor.GetType().FullName ?? typeName;

            if (string.Equals(typeName, "DefaultExternalCodeEditor", StringComparison.Ordinal))
            {
                return false;
            }

            if (string.Equals(typeName, "VisualStudioEditor", StringComparison.Ordinal) ||
                string.Equals(fullName, "Microsoft.Unity.VisualStudio.Editor.VisualStudioEditor", StringComparison.Ordinal))
            {
                return false;
            }

            return true;
        }

        private void EnsurePrioritizedInCodeEditorRegistry(bool rebindIfHijacked)
        {
            try
            {
                CodeEditor editorAggregator = CodeEditor.Editor;
                if (editorAggregator == null) return;

                var listField = typeof(CodeEditor).GetField(
                    "m_ExternalCodeEditors",
                     System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic);
                if (listField?.GetValue(editorAggregator) is IList<IExternalCodeEditor> editors)
                {
                    bool moved = PrioritizeEditorInList(editors, this);
                    if (rebindIfHijacked)
                    {
                        string currentPath = CodeEditor.CurrentEditorInstallation;
                        if (!string.IsNullOrWhiteSpace(currentPath) &&
                            !ReferenceEquals(CodeEditor.CurrentEditor, this) &&
                            TryGetInstallationForPath(currentPath, out _))
                        {
                            editorAggregator.SetCodeEditor(currentPath);
                        }
                        else if (moved && ReferenceEquals(CodeEditor.CurrentEditor, this) && !string.IsNullOrWhiteSpace(currentPath))
                        {
                            editorAggregator.SetCodeEditor(currentPath);
                        }
                    }
                }
            }
            catch
            {
                // Ignore if Unity internal CodeEditor field layout changes in a future engine version
            }
        }

        public CodeEditor.Installation[] Installations
        {
            get
            {
                EnsurePrioritizedInCodeEditorRegistry(rebindIfHijacked: false);
                if (_cachedInstallations != null) return _cachedInstallations;

                var discovered = new List<CodeEditor.Installation>();
                var seenPaths = new HashSet<string>(MonocleWorkspaceSync.PathStringComparer);

                foreach (IMonocleIdeBackend backend in MonocleIdeRouter.RegisteredBackends)
                {
                    if ((backend.Capabilities & MonocleIdeCapabilities.ClaimsExternalCodeEditor) == 0)
                    {
                        continue;
                    }

                    MonocleIdeRouter.TryInvoke(backend, b =>
                    {
                        IEnumerable<CodeEditor.Installation> items = b.DiscoverInstallations();
                        if (items == null) return;

                        foreach (CodeEditor.Installation inst in items)
                        {
                            if (string.IsNullOrWhiteSpace(inst.Path)) continue;
                            if (seenPaths.Add(inst.Path))
                            {
                                discovered.Add(new CodeEditor.Installation
                                {
                                    Name = FormatMonocleInstallationName(
                                        string.IsNullOrWhiteSpace(inst.Name) ? b.DisplayName : inst.Name),
                                    Path = inst.Path
                                });
                            }
                        }
                    }, "DiscoverInstallations");
                }

                _cachedInstallations = discovered.ToArray();
                return _cachedInstallations;
            }
        }

        internal void InvalidateInstallationsCache()
        {
            _cachedInstallations = null;
        }

        public void Initialize(string editorInstallationPath)
        {
            EnsurePrioritizedInCodeEditorRegistry(rebindIfHijacked: false);
            MonocleIdeRouter.RefreshActiveIde(triggerSync: true);
            if (MonocleIdeRouter.HasCapability(MonocleIdeCapabilities.ClaimsExternalCodeEditor))
            {
                MonocleCsprojGeneratorBridge.EnsureSolutionGenerated();
            }
        }

        public bool TryGetInstallationForPath(string editorPath, out CodeEditor.Installation installation)
        {
            installation = default;
            if (_inTryGetInstallation || string.IsNullOrWhiteSpace(editorPath))
            {
                return false;
            }

            MonocleEditorTarget target = MonocleIdeRouter.BuildTarget(editorPath);
            if (target.IsEmpty) return false;

            IMonocleIdeBackend backend = MonocleIdeRouter.ResolveBackend(target);
            if (backend == null ||
                backend == DormantIdeBackend.Instance ||
                (backend.Capabilities & MonocleIdeCapabilities.ClaimsExternalCodeEditor) == 0)
            {
                return false;
            }

            // Yield only if a dedicated non-default, non-VSTU IExternalCodeEditor package explicitly claims this binary
            _inTryGetInstallation = true;
            try
            {
                IExternalCodeEditor other = CodeEditor.Editor?.GetCodeEditorForPath(editorPath);
                if (ShouldYieldToOtherCodeEditor(other, this))
                {
                    return false;
                }
            }
            catch
            {
                // Ignore Unity internal lookup exceptions and proceed with Monocle ownership
            }
            finally
            {
                _inTryGetInstallation = false;
            }

            string matchedName = null;
            if (_cachedInstallations != null)
            {
                string normTarget = SafeNormalizePath(editorPath);
                foreach (CodeEditor.Installation item in _cachedInstallations)
                {
                    if (string.Equals(SafeNormalizePath(item.Path), normTarget, MonocleWorkspaceSync.PathStringComparison))
                    {
                        matchedName = item.Name;
                        break;
                    }
                }
            }

            installation = new CodeEditor.Installation
            {
                Name = !string.IsNullOrEmpty(matchedName)
                    ? matchedName
                    : FormatMonocleInstallationName(backend.DisplayName),
                Path = editorPath
            };
            return true;
        }

        private static string SafeNormalizePath(string rawPath)
        {
            if (string.IsNullOrWhiteSpace(rawPath)) return string.Empty;
            try
            {
                return MonocleWorkspaceSync.NormalizePath(rawPath);
            }
            catch
            {
                return rawPath.Trim();
            }
        }

        public void OnGUI()
        {
            MonocleIdeRouter.RefreshActiveIde(triggerSync: false);
            MonocleCsprojGeneratorBridge.DrawProjectGenerationPreferencesGui();
            EditorGUILayout.Space(6f);
            MonocleStatusBanner.Draw(insideExternalToolsPreferences: true);
        }

        public bool OpenProject(string filePath = "", int line = -1, int column = -1)
        {
            MonocleIdeRouter.RefreshActiveIde(triggerSync: false);
            if (!MonocleIdeRouter.IsEnabled)
            {
                return false;
            }

            MonocleCsprojGeneratorBridge.EnsureSolutionGenerated();
            return MonocleIdeRouter.RequestOpenProject(filePath, line, column);
        }

        public void SyncAll()
        {
            if (!MonocleIdeRouter.IsEnabled) return;
            MonocleCsprojGeneratorBridge.SyncAll();
            MonocleIdeRouter.RequestSync(isManualSync: false);
        }

        public void SyncIfNeeded(
            string[] addedFiles,
            string[] deletedFiles,
            string[] movedFiles,
            string[] movedFromFiles,
            string[] importedFiles)
        {
            if (!MonocleIdeRouter.IsEnabled) return;
            MonocleCsprojGeneratorBridge.SyncIfNeeded(
                addedFiles,
                deletedFiles,
                movedFiles,
                movedFromFiles,
                importedFiles);
        }
    }
}
