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
            }
            catch (Exception ex)
            {
                Debug.LogWarning($"[Monocle] Could not register MonocleExternalCodeEditor: {ex.Message}");
            }
        }

        private MonocleExternalCodeEditor()
        {
        }

        public CodeEditor.Installation[] Installations
        {
            get
            {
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
                                discovered.Add(inst);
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

            // Yield if another dedicated non-default IExternalCodeEditor package already claims this binary
            _inTryGetInstallation = true;
            try
            {
                IExternalCodeEditor other = CodeEditor.Editor?.GetCodeEditorForPath(editorPath);
                if (other != null &&
                    !ReferenceEquals(other, this) &&
                    !string.Equals(other.GetType().Name, "DefaultExternalCodeEditor", StringComparison.Ordinal))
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

            installation = new CodeEditor.Installation
            {
                Name = $"{backend.DisplayName} (Monocle)",
                Path = editorPath
            };
            return true;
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
