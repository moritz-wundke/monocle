using System;
using System.Collections.Generic;
using System.IO;
using UnityEditor;
using UnityEngine;
using UnityEngine.UIElements;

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
                        if (GUILayout.Button("Project Settings...", EditorStyles.miniButton, GUILayout.Width(122f)))
                        {
                            SettingsService.OpenProjectSettings("Project/Monocle");
                        }

                        if (GUILayout.Button("External Tools...", EditorStyles.miniButton, GUILayout.Width(115f)))
                        {
                            SettingsService.OpenUserPreferences("Preferences/External Tools");
                        }
                    }
                    else
                    {
                        if (GUILayout.Button("Monocle Project Settings...", EditorStyles.miniButton, GUILayout.Width(168f)))
                        {
                            SettingsService.OpenProjectSettings("Project/Monocle");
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

                    bool canInstallExt =
                        MonocleIdeRouter.HasCapability(MonocleIdeCapabilities.VsixExtension) ||
                        MonocleIdeRouter.HasCapability(MonocleIdeCapabilities.CompanionExtension);
                    bool isZedActive = string.Equals(backend?.Id, "zed", StringComparison.OrdinalIgnoreCase);
                    string installBtnLabel = isZedActive
                        ? "Install / Update Zed Extension"
                        : "Install / Update Extension (.vsix)";
                    using (new EditorGUI.DisabledScope(!canInstallExt))
                    {
                        if (GUILayout.Button(installBtnLabel))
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

    /// <summary>
    /// User-scoped Unity Preferences provider (<c>Edit &gt; Preferences &gt; Monocle</c>) built with UI Toolkit,
    /// displaying active IDE routing, discovered plugin assemblies, and a live link to <c>Project Settings &gt; Monocle</c>.
    /// </summary>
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
                activateHandler = (_, rootElement) => BuildPreferencesUi(rootElement)
            };
        }

        private static void BuildPreferencesUi(VisualElement root)
        {
            root.Clear();
            MonocleUiToolkitHelper.ApplyThemeAndStyles(root);

            var scroll = new ScrollView(ScrollViewMode.Vertical);
            scroll.AddToClassList("monocle-scroll");
            root.Add(scroll);

            // 1. Active IDE & Plugin Modules Card
            var heroCard = new VisualElement();
            heroCard.AddToClassList("monocle-hero-card");

            var topRow = new VisualElement();
            topRow.AddToClassList("monocle-row--wrap");

            var dot = MonocleUiToolkitHelper.CreateStatusDot(MonocleHealthLevel.Ready);
            var title = new Label("Monocle IDE Integration");
            title.AddToClassList("monocle-title");
            var badge = MonocleUiToolkitHelper.CreateHealthBadge(MonocleHealthLevel.Ready);

            topRow.Add(dot);
            topRow.Add(title);
            topRow.Add(badge);

            var spacer = new VisualElement();
            spacer.AddToClassList("monocle-spacer");
            topRow.Add(spacer);

            var btnProjectSettingsTop = new Button(() => SettingsService.OpenProjectSettings("Project/Monocle"))
            {
                text = "Project Settings..."
            };
            btnProjectSettingsTop.AddToClassList("monocle-btn--small");
            topRow.Add(btnProjectSettingsTop);

            var btnExtTools = new Button(() => SettingsService.OpenUserPreferences("Preferences/External Tools"))
            {
                text = "External Tools..."
            };
            btnExtTools.AddToClassList("monocle-btn--small");
            topRow.Add(btnExtTools);
            heroCard.Add(topRow);

            var editorLabel = new Label();
            editorLabel.AddToClassList("monocle-muted");
            editorLabel.style.marginTop = 6;
            heroCard.Add(editorLabel);

            var moduleLabel = new Label();
            moduleLabel.AddToClassList("monocle-muted");
            moduleLabel.style.marginTop = 2;
            heroCard.Add(moduleLabel);

            var dormantBox = new HelpBox(
                "Monocle workspace generation, .csproj analyzer hooks, and background watchers are paused so your current IDE setup stays untouched. Switch External Script Editor to a supported IDE (or install a Monocle IDE plugin assembly) to resume automatically.",
                HelpBoxMessageType.Info);
            dormantBox.style.marginTop = 6;
            heroCard.Add(dormantBox);

            var customGuiSlot = new VisualElement();
            heroCard.Add(customGuiSlot);

            var actionBar = new VisualElement();
            actionBar.AddToClassList("monocle-action-bar");

            var btnSync = new Button(() => MonocleIdeRouter.RequestSync(isManualSync: true))
            {
                text = "Sync Workspace Now"
            };
            btnSync.AddToClassList("monocle-btn");
            btnSync.AddToClassList("monocle-btn--primary");

            var btnOpen = new Button(() => MonocleIdeRouter.RequestOpenProject())
            {
                text = "Open Workspace in IDE"
            };
            btnOpen.AddToClassList("monocle-btn");

            var btnVsix = new Button(() => MonocleIdeRouter.RequestExtensionInstall())
            {
                text = "Install / Update Extension (.vsix)"
            };
            btnVsix.AddToClassList("monocle-btn");

            actionBar.Add(btnSync);
            actionBar.Add(btnOpen);
            actionBar.Add(btnVsix);
            heroCard.Add(actionBar);

            var modulesFoldout = new Foldout
            {
                text = "Discovered IDE Plugin Modules",
                value = false
            };
            modulesFoldout.AddToClassList("monocle-foldout");
            modulesFoldout.style.marginTop = 6;
            var modulesList = new VisualElement();
            modulesList.AddToClassList("monocle-indent");
            modulesFoldout.Add(modulesList);
            heroCard.Add(modulesFoldout);

            scroll.Add(heroCard);

            // 2. Project Configuration & Health Link Card
            var projectCard = new VisualElement();
            projectCard.AddToClassList("monocle-card");

            var projHeader = new VisualElement();
            projHeader.AddToClassList("monocle-row");
            var projDot = MonocleUiToolkitHelper.CreateStatusDot(MonocleHealthLevel.Ready);
            var projTitle = new Label("Project Configuration & Live Health Dashboard");
            projTitle.AddToClassList("monocle-headline");
            projHeader.Add(projDot);
            projHeader.Add(projTitle);
            projectCard.Add(projHeader);

            var projDesc = new Label();
            projDesc.AddToClassList("monocle-detail");
            projDesc.style.marginTop = 4;
            projectCard.Add(projDesc);

            var projActions = new VisualElement();
            projActions.AddToClassList("monocle-action-bar");

            var btnOpenProjSettings = new Button(() => SettingsService.OpenProjectSettings("Project/Monocle"))
            {
                text = "Open Project Settings > Monocle"
            };
            btnOpenProjSettings.AddToClassList("monocle-btn");
            btnOpenProjSettings.AddToClassList("monocle-btn--primary");

            var btnEditJson = new Button(() => MonocleWorkspaceSync.CreateOrEditConfigMenu())
            {
                text = "Edit ProjectSettings/Monocle.json"
            };
            btnEditJson.AddToClassList("monocle-btn");

            TextField diagField = null;
            VisualElement diagBox = null;

            var btnDiag = new Button(() =>
            {
                string report = MonocleWorkspaceSync.BuildSolutionAndIdeDiagnosticReport();
                Debug.Log(report);
                if (diagField != null && diagBox != null)
                {
                    diagField.SetValueWithoutNotify(report);
                    diagBox.style.display = DisplayStyle.Flex;
                }
            })
            {
                text = "Run Solution & IDE Diagnostics"
            };
            btnDiag.AddToClassList("monocle-btn");

            projActions.Add(btnOpenProjSettings);
            projActions.Add(btnEditJson);
            projActions.Add(btnDiag);
            projectCard.Add(projActions);

            diagBox = new VisualElement();
            diagBox.AddToClassList("monocle-diag-box");
            diagBox.style.display = DisplayStyle.None;
            diagField = new TextField
            {
                multiline = true,
                isReadOnly = true
            };
            diagField.AddToClassList("monocle-diag-output");
            diagBox.Add(diagField);
            projectCard.Add(diagBox);

            scroll.Add(projectCard);

            string mountedBackendId = null;

            void RefreshUi()
            {
                MonocleUiToolkitHelper.ApplyThemeAndStyles(root);
                MonocleIdeRouter.RefreshActiveIde(triggerSync: false);

                IMonocleIdeBackend backend = MonocleIdeRouter.CurrentBackend ?? DormantIdeBackend.Instance;
                MonocleEditorTarget target = MonocleIdeRouter.CurrentTarget;
                bool isActive = MonocleIdeRouter.IsEnabled;

                MonocleHealthLevel ideHealth = isActive ? MonocleHealthLevel.Ready : MonocleHealthLevel.Info;
                MonocleUiToolkitHelper.ApplyDotLevel(dot, ideHealth);
                MonocleUiToolkitHelper.ApplyBadgeLevel(badge, ideHealth, isActive ? backend.DisplayName : "PAUSED");

                string configuredDisplay = target.IsEmpty
                    ? "Open by file extension (Unity Internal)"
                    : $"{Path.GetFileName(target.RawInstallationPath)} ({target.RawInstallationPath})";
                editorLabel.text = $"External Script Editor: {configuredDisplay}";
                moduleLabel.text = $"Active Module: {backend.DisplayName} [{backend.Id}]  •  Assembly: {backend.GetType().Assembly.GetName().Name}";

                dormantBox.style.display = isActive ? DisplayStyle.None : DisplayStyle.Flex;

                bool wantsCustom = isActive && MonocleIdeRouter.HasCapability(MonocleIdeCapabilities.CustomSettingsGui);
                string nextId = wantsCustom ? backend.Id : null;
                if (!string.Equals(mountedBackendId, nextId, StringComparison.Ordinal))
                {
                    mountedBackendId = nextId;
                    customGuiSlot.Clear();
                    if (wantsCustom)
                    {
                        var imgui = new IMGUIContainer(() =>
                        {
                            IMonocleIdeBackend cur = MonocleIdeRouter.CurrentBackend;
                            if (cur != null && MonocleIdeRouter.IsEnabled)
                            {
                                MonocleIdeRouter.TryInvoke(cur, b => b.DrawSettingsGui(MonocleIdeRouter.CurrentTarget), "DrawSettingsGui");
                            }
                        });
                        imgui.style.marginTop = 6;
                        customGuiSlot.Add(imgui);
                    }
                }

                btnSync.SetEnabled(MonocleIdeRouter.HasCapability(MonocleIdeCapabilities.WorkspaceSync));
                btnOpen.SetEnabled(MonocleIdeRouter.HasCapability(MonocleIdeCapabilities.MultiRootCliOpen));
                bool canInstallExt =
                    MonocleIdeRouter.HasCapability(MonocleIdeCapabilities.VsixExtension) ||
                    MonocleIdeRouter.HasCapability(MonocleIdeCapabilities.CompanionExtension);
                btnVsix.SetEnabled(canInstallExt);
                btnVsix.text = string.Equals(backend?.Id, "zed", StringComparison.OrdinalIgnoreCase)
                    ? "Install / Update Zed Extension"
                    : "Install / Update Extension (.vsix)";

                IReadOnlyList<IMonocleIdeBackend> modules = MonocleIdeRouter.RegisteredBackends;
                modulesFoldout.text = $"Discovered IDE Plugin Modules ({modules.Count})";
                modulesList.Clear();
                foreach (IMonocleIdeBackend mod in modules)
                {
                    bool isCurrent = ReferenceEquals(mod, backend);
                    var lbl = new Label(
                        $"{(isCurrent ? "●" : "○")}  {mod.DisplayName} ({mod.Id})  —  Priority {mod.Priority} | {mod.GetType().Assembly.GetName().Name} | {mod.Capabilities}");
                    lbl.style.fontSize = 11;
                    lbl.style.unityFontStyleAndWeight = isCurrent ? FontStyle.Bold : FontStyle.Normal;
                    lbl.style.marginBottom = 2;
                    lbl.style.whiteSpace = WhiteSpace.Normal;
                    modulesList.Add(lbl);
                }

                MonocleProjectStateSnapshot snap = MonocleProjectStateInspector.InspectLiveProject();
                MonocleUiToolkitHelper.ApplyDotLevel(projDot, snap.OverallHealth);
                projDesc.text = snap.PendingActions.Count > 0
                    ? $"{snap.OverallHeadline} — open Project Settings > Monocle to view installed tools, pending re-runs, and edit settings visually."
                    : $"{snap.OverallHeadline} — edit ProjectSettings/Monocle.json visually and run all actions in Project Settings > Monocle.";
            }

            RefreshUi();
            root.schedule.Execute(RefreshUi).Every(2000);
        }
    }
}
