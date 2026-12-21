using System.Collections.Generic;
using System.IO;
using UnityEditor;
using UnityEngine;

namespace MoritzWundke.Monocle.Editor
{
    /// <summary>
    /// Reusable IMGUI status &amp; quick-action banner rendered inside <c>Preferences/Monocle</c>
    /// and embedded inside <c>Preferences/External Tools</c> when <see cref="MonocleExternalCodeEditor"/> is active.
    /// </summary>
    public static class MonocleStatusBanner
    {
        private static bool _showLoadedModules;

        public static void Draw(bool insideExternalToolsPreferences = false)
        {
            IMonocleIdeBackend backend = MonocleIdeRouter.CurrentBackend ?? DormantIdeBackend.Instance;
            MonocleEditorTarget target = MonocleIdeRouter.CurrentTarget;
            bool isActive = MonocleIdeRouter.IsEnabled;

            EditorGUILayout.BeginVertical(EditorStyles.helpBox);
            {
                EditorGUILayout.BeginHorizontal();
                {
                    DrawStatusDot(isActive
                        ? new Color(0.22f, 0.78f, 0.38f)
                        : new Color(0.62f, 0.62f, 0.62f));

                    string headline = isActive
                        ? $"Monocle Active — {backend.DisplayName}"
                        : "Monocle Paused — Unsupported External Editor";
                    GUILayout.Label(headline, EditorStyles.boldLabel);

                    GUILayout.FlexibleSpace();

                    if (!insideExternalToolsPreferences)
                    {
                        if (GUILayout.Button("External Tools...", EditorStyles.miniButton, GUILayout.Width(115f)))
                        {
                            SettingsService.OpenUserPreferences("Preferences/External Tools");
                        }
                    }
                    else
                    {
                        if (GUILayout.Button("Monocle Settings...", EditorStyles.miniButton, GUILayout.Width(125f)))
                        {
                            SettingsService.OpenUserPreferences("Preferences/Monocle");
                        }
                    }
                }
                EditorGUILayout.EndHorizontal();

                GUILayout.Space(4f);

                string configuredDisplay = target.IsEmpty
                    ? "Open by file extension (Unity Internal)"
                    : $"{Path.GetFileName(target.RawInstallationPath)} ({target.RawInstallationPath})";
                string assemblyName = backend.GetType().Assembly.GetName().Name;

                EditorGUILayout.LabelField("External Editor", configuredDisplay, EditorStyles.miniLabel);
                EditorGUILayout.LabelField(
                    "Active Module",
                    $"{backend.DisplayName} [{backend.Id}] • Assembly: {assemblyName}",
                    EditorStyles.miniLabel);

                if (!isActive)
                {
                    GUILayout.Space(4f);
                    EditorGUILayout.HelpBox(
                        "Monocle workspace generation, .csproj analyzer hooks, and background watchers are paused so your current IDE setup stays untouched. Switch External Script Editor to a supported IDE (or install a Monocle IDE plugin assembly) to resume automatically.",
                        MessageType.Info);
                }
                else if (MonocleIdeRouter.HasCapability(MonocleIdeCapabilities.CustomSettingsGui))
                {
                    GUILayout.Space(4f);
                    MonocleIdeRouter.TryInvoke(backend, b => b.DrawSettingsGui(target), "DrawSettingsGui");
                }

                GUILayout.Space(6f);

                EditorGUILayout.BeginHorizontal();
                {
                    using (new EditorGUI.DisabledScope(!MonocleIdeRouter.HasCapability(MonocleIdeCapabilities.WorkspaceSync)))
                    {
                        if (GUILayout.Button("Sync Workspace Now"))
                        {
                            MonocleIdeRouter.RequestSync(isManualSync: true);
                        }
                    }

                    using (new EditorGUI.DisabledScope(!MonocleIdeRouter.HasCapability(MonocleIdeCapabilities.MultiRootCliOpen)))
                    {
                        if (GUILayout.Button("Open Workspace in IDE"))
                        {
                            MonocleIdeRouter.RequestOpenProject();
                        }
                    }

                    using (new EditorGUI.DisabledScope(!MonocleIdeRouter.HasCapability(MonocleIdeCapabilities.VsixExtension)))
                    {
                        if (GUILayout.Button("Install / Update Extension (.vsix)"))
                        {
                            MonocleIdeRouter.RequestExtensionInstall();
                        }
                    }
                }
                EditorGUILayout.EndHorizontal();

                GUILayout.Space(4f);

                IReadOnlyList<IMonocleIdeBackend> modules = MonocleIdeRouter.RegisteredBackends;
                _showLoadedModules = EditorGUILayout.Foldout(
                    _showLoadedModules,
                    $"Discovered IDE Plugin Modules ({modules.Count})",
                    toggleOnLabelClick: true);

                if (_showLoadedModules)
                {
                    EditorGUI.indentLevel++;
                    foreach (IMonocleIdeBackend mod in modules)
                    {
                        bool isCurrent = ReferenceEquals(mod, backend);
                        string prefix = isCurrent ? "● " : "○ ";
                        string asm = mod.GetType().Assembly.GetName().Name;
                        EditorGUILayout.LabelField(
                            $"{prefix}{mod.DisplayName} ({mod.Id})",
                            $"Priority {mod.Priority} | {asm} | {mod.Capabilities}",
                            isCurrent ? EditorStyles.boldLabel : EditorStyles.miniLabel);
                    }
                    EditorGUI.indentLevel--;
                }
            }
            EditorGUILayout.EndVertical();
        }

        private static void DrawStatusDot(Color color)
        {
            Rect rect = GUILayoutUtility.GetRect(12f, 18f, GUILayout.Width(14f));
            Rect dotRect = new Rect(rect.x + 2f, rect.y + 5f, 8f, 8f);
            Color prev = GUI.color;
            GUI.color = color;
            GUI.DrawTexture(dotRect, EditorGUIUtility.whiteTexture, ScaleMode.StretchToFill);
            GUI.color = prev;
        }
    }

    internal static class MonocleSettingsProvider
    {
        [SettingsProvider]
        public static SettingsProvider CreateProvider()
        {
            return new SettingsProvider("Preferences/Monocle", SettingsScope.User)
            {
                label = "Monocle",
                keywords = new HashSet<string>(new[]
                {
                    "Monocle", "IDE", "Workspace", "VS Code", "RSCode", "Zed", "VSIX", "MCP", "UPM"
                }),
                guiHandler = _ =>
                {
                    MonocleIdeRouter.RefreshActiveIde(triggerSync: false);
                    EditorGUILayout.Space(6f);
                    MonocleStatusBanner.Draw(insideExternalToolsPreferences: false);
                    EditorGUILayout.Space(8f);

                    EditorGUILayout.BeginHorizontal();
                    {
                        if (GUILayout.Button("Edit ProjectSettings/Monocle.json"))
                        {
                            MonocleWorkspaceSync.CreateOrEditConfigMenu();
                        }

                        if (GUILayout.Button("Run Solution & IDE Diagnostics"))
                        {
                            MonocleWorkspaceSync.DiagnoseSlnMenu();
                        }
                    }
                    EditorGUILayout.EndHorizontal();
                }
            };
        }
    }
}
