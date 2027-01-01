using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using UnityEditor;
using UnityEditor.PackageManager;
using UnityEditor.PackageManager.Requests;
using UnityEditor.UIElements;
using UnityEngine;
using UnityEngine.UIElements;

namespace MoritzWundke.Monocle.Editor
{
    internal static class MonocleUiToolkitHelper
    {
        private const string PackageUssPath = "Packages/com.moritzwundke.monocle/Editor/UI/MonocleSettings.uss";
        private static StyleSheet _cachedStyleSheet;

        internal static void ApplyThemeAndStyles(VisualElement root)
        {
            if (root == null) return;
            root.AddToClassList("monocle-root");
            root.EnableInClassList("monocle-theme--dark", EditorGUIUtility.isProSkin);
            root.EnableInClassList("monocle-theme--light", !EditorGUIUtility.isProSkin);

            StyleSheet sheet = LoadStyleSheet();
            if (sheet != null && !root.styleSheets.Contains(sheet))
            {
                root.styleSheets.Add(sheet);
            }
        }

        private static StyleSheet LoadStyleSheet()
        {
            if (_cachedStyleSheet != null) return _cachedStyleSheet;

            _cachedStyleSheet = AssetDatabase.LoadAssetAtPath<StyleSheet>(PackageUssPath);
            if (_cachedStyleSheet != null) return _cachedStyleSheet;

            string[] guids = AssetDatabase.FindAssets("MonocleSettings t:StyleSheet");
            foreach (string guid in guids)
            {
                string assetPath = AssetDatabase.GUIDToAssetPath(guid);
                if (!string.IsNullOrEmpty(assetPath) && assetPath.EndsWith("MonocleSettings.uss", StringComparison.OrdinalIgnoreCase))
                {
                    _cachedStyleSheet = AssetDatabase.LoadAssetAtPath<StyleSheet>(assetPath);
                    if (_cachedStyleSheet != null) return _cachedStyleSheet;
                }
            }

            return null;
        }

        internal static VisualElement CreateStatusDot(MonocleHealthLevel level)
        {
            var dot = new VisualElement();
            dot.AddToClassList("monocle-dot");
            ApplyDotLevel(dot, level);
            return dot;
        }

        internal static void ApplyDotLevel(VisualElement dot, MonocleHealthLevel level)
        {
            if (dot == null) return;
            dot.EnableInClassList("monocle-dot--ready", level == MonocleHealthLevel.Ready);
            dot.EnableInClassList("monocle-dot--warn", level == MonocleHealthLevel.NeedsAction);
            dot.EnableInClassList("monocle-dot--error", level == MonocleHealthLevel.Error);
            dot.EnableInClassList("monocle-dot--info", level == MonocleHealthLevel.Info);
        }

        internal static Label CreateHealthBadge(MonocleHealthLevel level, string customText = null)
        {
            var badge = new Label();
            badge.AddToClassList("monocle-badge");
            ApplyBadgeLevel(badge, level, customText);
            return badge;
        }

        internal static void ApplyBadgeLevel(Label badge, MonocleHealthLevel level, string customText = null)
        {
            if (badge == null) return;
            badge.text = customText ?? level switch
            {
                MonocleHealthLevel.Ready => "READY",
                MonocleHealthLevel.NeedsAction => "NEEDS RUN",
                MonocleHealthLevel.Error => "ATTENTION",
                _ => "INFO"
            };
            badge.EnableInClassList("monocle-badge--ready", level == MonocleHealthLevel.Ready);
            badge.EnableInClassList("monocle-badge--warn", level == MonocleHealthLevel.NeedsAction);
            badge.EnableInClassList("monocle-badge--error", level == MonocleHealthLevel.Error);
            badge.EnableInClassList("monocle-badge--info", level == MonocleHealthLevel.Info);
        }

        internal static Label CreateChip(string text)
        {
            var chip = new Label(text);
            chip.AddToClassList("monocle-chip");
            return chip;
        }
    }

    /// <summary>
    /// Modern UI Toolkit Project Settings provider (<c>Edit &gt; Project Settings &gt; Monocle</c>).
    /// Uses retained-mode <see cref="VisualElement"/> controls styled via <c>MonocleSettings.uss</c> with
    /// scheduled reactive updates so typing and scrolling never lose focus.
    /// </summary>
    internal static class MonocleProjectSettingsProvider
    {
        private const string AutoApplyPrefsKey = "Monocle.ProjectSettings.AutoApplySync";

        private static readonly string[] StylePresetValues = { "unity-modern", "minimal", "none" };
        private static readonly List<string> StylePresetChoices = new List<string>
        {
            "Unity Modern (_camelCase, file-scoped namespaces, UNT* errors)",
            "Minimal Safety (UNT* UnityEngine.Object traps & .meta safety only)",
            "None (UPM Style Packs & project overrides only)"
        };

        private static readonly string[] AgentModeValues = { "detected", "explicit", "all", "off" };
        private static readonly List<string> AgentModeChoices = new List<string>
        {
            "Detected (AGENTS.md + CLAUDE.md + adapters for detected IDEs)",
            "Explicit (emit only checked targets below)",
            "All (emit all 6 agent adapters)",
            "Off (disable agent rule projection)"
        };

        private static readonly string[] VerifierProviderValues = { "rigor", "none" };
        private static readonly List<string> VerifierProviderChoices = new List<string>
        {
            "Rigor (deterministic PITL CLI when installed + Monocle checks)",
            "None (Monocle topology, .meta & Roslyn checks only)"
        };

        private static readonly string[] SharedWorktreePolicyValues = { "readonly", "writable" };
        private static readonly List<string> SharedWorktreePolicyChoices = new List<string>
        {
            "Read-Only Guard [SHARED-WT 🔒] (Recommended — prevents parallel write races)",
            "Writable (Allow edits to shared external file: packages across worktrees)"
        };

        private static readonly (string id, string label)[] KnownAgentTargets =
        {
            ("agents-md", "AGENTS.md (Universal / Zed / Codex)"),
            ("claude", "CLAUDE.md (@AGENTS.md shim)"),
            ("cursor", "Cursor (.cursor/rules/monocle-unity-style.mdc)"),
            ("windsurf", "Windsurf (.windsurf/rules/monocle-style.md)"),
            ("copilot", "GitHub Copilot (.github/copilot-instructions.md)"),
            ("antigravity", "Antigravity (.agents/)")
        };

        private static ProjectSettingsView _activeView;
        private static Request _activeUpmRequest;
        private static string _activeUpmOpDescription;

        [SettingsProvider]
        public static SettingsProvider CreateProjectSettingsProvider()
        {
            return new SettingsProvider("Project/Monocle", SettingsScope.Project)
            {
                label = "Monocle",
                keywords = new HashSet<string>(new[]
                {
                    "Monocle", "IDE", "Workspace", "UPM", "Packages", "Embedded", "Local", "Read-Only",
                    "Transitive", "Modules", "Git", "Repository", "Debugger", "Attach", "Launch",
                    "VSIX", "Extension", "VS Code", "RSCode", "Cursor", "Antigravity", "Windsurf",
                    "VSCodium", "GrokCode", "Zed", "Neovim", "Bridge", "IPC", "Test", "Console",
                    "Roslyn", "Analyzers", "csproj", "Solution", "slnx", "AI", "Agents", "MCP",
                    "Skills", "Unity CLI", "Pipeline", "Style Guide", "EditorConfig", "AGENTS.md",
                    "CLAUDE.md", "Rigor", "Topology", "Diagnostics", "Safe Mode",
                    "Worktree", "Worktrees", "uwt", "unity-worktree-cow", "Copy-on-Write", "Golden"
                }),
                activateHandler = (searchContext, rootElement) =>
                {
                    _activeView = new ProjectSettingsView(rootElement, searchContext);
                    MonocleAgentSync.ProbeUnityCliAsync(() => _activeView?.RefreshState(forceReloadConfig: false));
                },
                deactivateHandler = () =>
                {
                    _activeView = null;
                }
            };
        }

        private static bool IsAutoApplyEnabled() =>
            EditorPrefs.GetBool(AutoApplyPrefsKey, defaultValue: false);

        private static void SetAutoApplyEnabled(bool value) =>
            EditorPrefs.SetBool(AutoApplyPrefsKey, value);

        private static void StartUpmRequest(Request req, string description)
        {
            if (_activeUpmRequest != null && !_activeUpmRequest.IsCompleted) return;
            _activeUpmRequest = req;
            _activeUpmOpDescription = description;
            _activeView?.RefreshState(forceReloadConfig: false);
            EditorApplication.update += PollUpmRequest;
        }

        private static void PollUpmRequest()
        {
            if (_activeUpmRequest == null)
            {
                EditorApplication.update -= PollUpmRequest;
                return;
            }
            if (!_activeUpmRequest.IsCompleted) return;

            EditorApplication.update -= PollUpmRequest;
            string desc = _activeUpmOpDescription;
            bool ok = _activeUpmRequest.Status == StatusCode.Success;
            string errMsg = _activeUpmRequest.Error?.message;

            _activeUpmRequest = null;
            _activeUpmOpDescription = null;

            if (ok)
            {
                MonocleWorkspaceSync.RegenerateProjectFilesAndSync(silent: true);
                _activeView?.ShowFeedback($"Completed UPM operation ({desc}).", HelpBoxMessageType.Info);
            }
            else
            {
                _activeView?.ShowFeedback($"UPM operation failed ({desc}): {errMsg}", HelpBoxMessageType.Warning);
            }

            _activeView?.RefreshState(forceReloadConfig: false);
        }

        // =====================================================================
        // Retained-Mode UI Toolkit View Controller
        // =====================================================================

        private enum SectionTab
        {
            All = 0,
            State = 1,
            Actions = 2,
            Settings = 3
        }

        private sealed class SearchableEntry
        {
            public VisualElement Element;
            public Foldout ParentFoldout;
            public string SearchBlob;
        }

        private sealed class ProjectSettingsView
        {
            private readonly VisualElement _root;
            private MonocleWorkspaceSync.SyncConfig _config;
            private DateTime _loadedConfigMtimeUtc;
            private MonocleProjectStateSnapshot _snapshot;

            private SectionTab _activeTab = SectionTab.All;
            private string _searchQuery = string.Empty;
            private string _lastPendingSignature;
            private string _lastComponentsSignature;

            // Hero & Overview elements
            private VisualElement _heroDot;
            private Label _heroBadge;
            private Label _versionBadge;
            private Label _headlineLabel;
            private Label _editorSubtitleLabel;
            private VisualElement _kpiContainer;
            private HelpBox _dormantHelpBox;
            private VisualElement _backendCustomGuiSlot;
            private string _mountedCustomGuiBackendId;
            private Button _btnHeroSync;
            private Button _btnHeroOpenIde;
            private Button _btnHeroRegenCsproj;
            private Button _btnHeroInstallVsix;
            private Foldout _discoveredModulesFoldout;
            private VisualElement _discoveredModulesList;

            // Feedback & UPM progress banners
            private VisualElement _feedbackRow;
            private HelpBox _feedbackBox;
            private HelpBox _upmProgressBox;

            // Pending Re-runs callout
            private VisualElement _pendingWrapper;

            // Tab buttons & main section containers
            private readonly List<(SectionTab tab, Button button)> _tabButtons = new List<(SectionTab, Button)>();
            private Button _stateTabButton;
            private VisualElement _stateSection;
            private VisualElement _actionsSection;
            private VisualElement _settingsSection;

            // Components & Actions elements
            private Foldout _componentsFoldout;
            private VisualElement _componentsListContainer;
            private Button _btnGridSync;
            private Button _btnGridOpenIde;
            private Button _btnGridRegenCsproj;
            private Button _btnGridInstallVsix;
            private Button _btnGridBroadcastVsix;
            private Button _btnGridInstallAnalyzers;
            private Button _btnGridSyncStyle;
            private Button _btnGridConfigureAgents;
            private Button _btnGridRestartBridge;
            private VisualElement _diagnosticsBox;
            private Label _diagnosticsTitleLabel;
            private TextField _diagnosticsTextField;

            // Settings Form bound controls (retained in-place to preserve focus!)
            private Toggle _autoApplyToggle;
            private readonly List<Action> _syncControlCallbacks = new List<Action>();
            private readonly List<SearchableEntry> _searchableEntries = new List<SearchableEntry>();
            private VisualElement _readOnlyChildrenGroup;
            private VisualElement _gitChildrenGroup;
            private VisualElement _agentChildrenGroup;
            private VisualElement _worktreeChildrenGroup;
            private VisualElement _agentTargetsGroup;
            private VisualElement _topologyPathWrapper;
            private VisualElement _rigorPathWrapper;
            private Toggle _csprojFlagEmbedded;
            private Toggle _csprojFlagLocal;
            private Toggle _csprojFlagRegistry;
            private Toggle _csprojFlagGit;
            private Label _discoveredPacksFieldLabel;

            public ProjectSettingsView(VisualElement rootElement, string initialSearchContext)
            {
                _root = rootElement;
                _root.Clear();
                MonocleUiToolkitHelper.ApplyThemeAndStyles(_root);

                ReloadConfigFromDisk(force: true);
                _snapshot = MonocleProjectStateInspector.InspectLiveProject(_config);

                BuildVisualTree(initialSearchContext);
                SyncAllControlsFromConfig();
                RefreshDynamicStatusElements(forceRebuildLists: true);

                if (!string.IsNullOrWhiteSpace(initialSearchContext))
                {
                    ApplySearchFilter(initialSearchContext);
                }

                // Scheduled reactive tick automatically pauses when Project Settings closes or switches tabs
                _root.schedule.Execute(OnScheduledTick).Every(2000);
            }

            private void OnScheduledTick()
            {
                MonocleUiToolkitHelper.ApplyThemeAndStyles(_root);
                RefreshState(forceReloadConfig: false);
            }

            public void RefreshState(bool forceReloadConfig)
            {
                bool configReloaded = ReloadConfigFromDisk(force: forceReloadConfig);
                if (configReloaded)
                {
                    SyncAllControlsFromConfig();
                }

                _snapshot = MonocleProjectStateInspector.InspectLiveProject(_config);
                SyncCsprojFlagToggles();
                RefreshDynamicStatusElements(forceRebuildLists: false);
            }

            public void ShowFeedback(string message, HelpBoxMessageType type)
            {
                if (string.IsNullOrWhiteSpace(message))
                {
                    _feedbackRow.style.display = DisplayStyle.None;
                    return;
                }

                _feedbackBox.text = message;
                _feedbackBox.messageType = type;
                _feedbackRow.style.display = DisplayStyle.Flex;
            }

            private bool ReloadConfigFromDisk(bool force)
            {
                string projectRoot = MonocleWorkspaceSync.GetProjectRoot();
                string fullPath = Path.Combine(projectRoot, MonocleWorkspaceSync.ConfigRelativePath);
                DateTime mtime = File.Exists(fullPath) ? File.GetLastWriteTimeUtc(fullPath) : DateTime.MinValue;

                if (force || _config == null || mtime != _loadedConfigMtimeUtc)
                {
                    _config = MonocleWorkspaceSync.LoadOrCreateConfig(projectRoot, createIfMissing: false);
                    _loadedConfigMtimeUtc = mtime;
                    return true;
                }

                return false;
            }

            private void SaveConfigFromUiEdit()
            {
                string projectRoot = MonocleWorkspaceSync.GetProjectRoot();
                MonocleWorkspaceSync.SaveConfig(projectRoot, _config);
                string fullPath = Path.Combine(projectRoot, MonocleWorkspaceSync.ConfigRelativePath);
                _loadedConfigMtimeUtc = File.Exists(fullPath) ? File.GetLastWriteTimeUtc(fullPath) : DateTime.UtcNow;

                UpdateDependentControlStates();
                _snapshot = MonocleProjectStateInspector.InspectLiveProject(_config);
                RefreshDynamicStatusElements(forceRebuildLists: false);

                if (IsAutoApplyEnabled() && _snapshot.IsIdeEnabled)
                {
                    RunAllPendingSyncs();
                }
            }

            // -----------------------------------------------------------------
            // Build UI Toolkit Visual Tree
            // -----------------------------------------------------------------

            private void BuildVisualTree(string initialSearchContext)
            {
                var scroll = new ScrollView(ScrollViewMode.Vertical);
                scroll.AddToClassList("monocle-scroll");
                _root.Add(scroll);

                scroll.Add(BuildHeroCard(initialSearchContext));
                scroll.Add(BuildFeedbackBanners());

                _pendingWrapper = new VisualElement();
                scroll.Add(_pendingWrapper);

                scroll.Add(BuildSegmentedTabBar());

                _stateSection = BuildInstalledComponentsCard();
                _actionsSection = BuildActionsAndDiagnosticsCard();
                _settingsSection = BuildSettingsSection();

                scroll.Add(_stateSection);
                scroll.Add(_actionsSection);
                scroll.Add(_settingsSection);

                UpdateActiveTabVisibility();
            }

            private VisualElement BuildHeroCard(string initialSearchContext)
            {
                var card = new VisualElement();
                card.AddToClassList("monocle-hero-card");

                // Top bar: Status Badge + Title + Version + Search + Utility Buttons
                var topRow = new VisualElement();
                topRow.AddToClassList("monocle-row--wrap");

                _heroDot = MonocleUiToolkitHelper.CreateStatusDot(MonocleHealthLevel.Ready);
                _heroBadge = MonocleUiToolkitHelper.CreateHealthBadge(MonocleHealthLevel.Ready);
                var title = new Label("Monocle");
                title.AddToClassList("monocle-title");
                _versionBadge = MonocleUiToolkitHelper.CreateChip("v0.9.0");

                topRow.Add(_heroDot);
                topRow.Add(title);
                topRow.Add(_heroBadge);
                topRow.Add(_versionBadge);

                var spacer = new VisualElement();
                spacer.AddToClassList("monocle-spacer");
                topRow.Add(spacer);

                var searchField = new ToolbarSearchField();
                searchField.AddToClassList("monocle-search-field");
                searchField.tooltip = "Filter installed components and ProjectSettings/Monocle.json options";
                if (!string.IsNullOrWhiteSpace(initialSearchContext))
                {
                    searchField.SetValueWithoutNotify(initialSearchContext);
                }
                searchField.RegisterValueChangedCallback(evt => ApplySearchFilter(evt.newValue));
                topRow.Add(searchField);

                var btnRefresh = CreateSmallButton("Refresh", "Re-probe installed tools, versions, and sync drift", () =>
                {
                    MonocleAgentSync.ProbeUnityCliAsync(() => RefreshState(forceReloadConfig: false));
                    RefreshState(forceReloadConfig: true);
                    ShowFeedback("Refreshed project installation status and sync fingerprints.", HelpBoxMessageType.Info);
                });
                var btnExtTools = CreateSmallButton("External Tools...", "Open Edit > Preferences > External Tools", () =>
                    ExecuteAction(MonocleProjectStateInspector.ActionOpenExternalTools));
                var btnOpenJson = CreateSmallButton("Monocle.json", "Create or open ProjectSettings/Monocle.json in default editor", () =>
                {
                    MonocleWorkspaceSync.CreateOrEditConfigMenu();
                    RefreshState(forceReloadConfig: true);
                });

                topRow.Add(btnRefresh);
                topRow.Add(btnExtTools);
                topRow.Add(btnOpenJson);
                card.Add(topRow);

                // Headline & Editor Subtitle
                _headlineLabel = new Label();
                _headlineLabel.AddToClassList("monocle-headline");
                _headlineLabel.style.marginTop = 6;
                card.Add(_headlineLabel);

                _editorSubtitleLabel = new Label();
                _editorSubtitleLabel.AddToClassList("monocle-muted");
                _editorSubtitleLabel.style.marginTop = 2;
                card.Add(_editorSubtitleLabel);

                // KPI Chips strip
                _kpiContainer = new VisualElement();
                _kpiContainer.AddToClassList("monocle-kpi-row");
                card.Add(_kpiContainer);

                // Dormant info box & optional active backend custom GUI container
                _dormantHelpBox = new HelpBox(
                    "Monocle workspace generation, .csproj analyzer hooks, and live bridge watchers are paused because an unsupported External Script Editor is selected. You can still edit ProjectSettings/Monocle.json below, or open External Tools to select a supported IDE.",
                    HelpBoxMessageType.Info);
                _dormantHelpBox.style.marginTop = 4;
                _dormantHelpBox.style.marginBottom = 4;
                card.Add(_dormantHelpBox);

                _backendCustomGuiSlot = new VisualElement();
                card.Add(_backendCustomGuiSlot);

                // Primary Quick Actions Toolbar
                var actionBar = new VisualElement();
                actionBar.AddToClassList("monocle-action-bar");

                _btnHeroSync = CreateActionButton(
                    "Sync Workspace Now",
                    "Sync active IDE workspace files, UPM Vision index, Style Guide, and AI Agent configs",
                    () => ExecuteAction(MonocleProjectStateInspector.ActionSyncWorkspace),
                    isPrimary: true);

                _btnHeroOpenIde = CreateActionButton(
                    "Open Workspace in IDE",
                    "Open multi-root workspace or worktrees in the configured External Script Editor",
                    () => ExecuteAction(MonocleProjectStateInspector.ActionOpenWorkspace));

                _btnHeroRegenCsproj = CreateActionButton(
                    "Regenerate .csproj & Sync",
                    "Regenerate Unity SDK-style .csproj and .slnx/.sln files and sync workspace",
                    () => ExecuteAction(MonocleProjectStateInspector.ActionRegenerateCsproj));

                _btnHeroInstallVsix = CreateActionButton(
                    "Install / Update Extension (.vsix)",
                    "Package VSCodeExtension~ and install monocle-vscode into the active editor",
                    () => ExecuteAction(MonocleProjectStateInspector.ActionInstallVsix));

                actionBar.Add(_btnHeroSync);
                actionBar.Add(_btnHeroOpenIde);
                actionBar.Add(_btnHeroRegenCsproj);
                actionBar.Add(_btnHeroInstallVsix);
                card.Add(actionBar);

                // Collapsible Discovered IDE Plugin Modules list
                _discoveredModulesFoldout = new Foldout
                {
                    text = "Discovered IDE Plugin Modules",
                    value = false
                };
                _discoveredModulesFoldout.AddToClassList("monocle-foldout");
                _discoveredModulesFoldout.style.marginTop = 6;
                _discoveredModulesList = new VisualElement();
                _discoveredModulesList.AddToClassList("monocle-indent");
                _discoveredModulesFoldout.Add(_discoveredModulesList);
                card.Add(_discoveredModulesFoldout);

                return card;
            }

            private VisualElement BuildFeedbackBanners()
            {
                var wrapper = new VisualElement();

                _feedbackRow = new VisualElement();
                _feedbackRow.AddToClassList("monocle-row");
                _feedbackRow.style.marginBottom = 8;
                _feedbackRow.style.display = DisplayStyle.None;

                _feedbackBox = new HelpBox(string.Empty, HelpBoxMessageType.Info);
                _feedbackBox.style.flexGrow = 1;
                var closeBtn = CreateSmallButton("✕", "Dismiss message", () => _feedbackRow.style.display = DisplayStyle.None);
                _feedbackRow.Add(_feedbackBox);
                _feedbackRow.Add(closeBtn);
                wrapper.Add(_feedbackRow);

                _upmProgressBox = new HelpBox(string.Empty, HelpBoxMessageType.Info);
                _upmProgressBox.style.marginBottom = 8;
                _upmProgressBox.style.display = DisplayStyle.None;
                wrapper.Add(_upmProgressBox);

                return wrapper;
            }

            private VisualElement BuildSegmentedTabBar()
            {
                var bar = new VisualElement();
                bar.AddToClassList("monocle-tabs");

                void AddTab(SectionTab tab, string label, out Button created)
                {
                    var btn = new Button(() =>
                    {
                        _activeTab = tab;
                        UpdateActiveTabVisibility();
                    })
                    {
                        text = label
                    };
                    btn.AddToClassList("monocle-tab-btn");
                    bar.Add(btn);
                    _tabButtons.Add((tab, btn));
                    created = btn;
                }

                AddTab(SectionTab.All, "All Sections", out _);
                AddTab(SectionTab.State, "Project State & Installed", out _stateTabButton);
                AddTab(SectionTab.Actions, "Actions & Diagnostics", out _);
                AddTab(SectionTab.Settings, "Settings (Monocle.json)", out _);

                return bar;
            }

            private void UpdateActiveTabVisibility()
            {
                foreach (var (tab, btn) in _tabButtons)
                {
                    btn.EnableInClassList("monocle-tab-btn--active", tab == _activeTab);
                }

                bool hasSearch = !string.IsNullOrWhiteSpace(_searchQuery);
                _stateSection.style.display = (hasSearch || _activeTab is SectionTab.All or SectionTab.State)
                    ? DisplayStyle.Flex
                    : DisplayStyle.None;
                _actionsSection.style.display = (!hasSearch && _activeTab is SectionTab.All or SectionTab.Actions)
                    ? DisplayStyle.Flex
                    : DisplayStyle.None;
                _settingsSection.style.display = (hasSearch || _activeTab is SectionTab.All or SectionTab.Settings)
                    ? DisplayStyle.Flex
                    : DisplayStyle.None;
            }

            private VisualElement BuildInstalledComponentsCard()
            {
                var card = new VisualElement();
                card.AddToClassList("monocle-card");

                _componentsFoldout = new Foldout
                {
                    text = "Project State & Installed Components",
                    value = true
                };
                _componentsFoldout.AddToClassList("monocle-foldout");

                _componentsListContainer = new VisualElement();
                _componentsListContainer.style.marginTop = 4;
                _componentsFoldout.Add(_componentsListContainer);
                card.Add(_componentsFoldout);

                return card;
            }

            private VisualElement BuildActionsAndDiagnosticsCard()
            {
                var card = new VisualElement();
                card.AddToClassList("monocle-card");

                var foldout = new Foldout
                {
                    text = "All Actions & Live Diagnostic Reports",
                    value = true
                };
                foldout.AddToClassList("monocle-foldout");

                var hint = new Label("Execute any Monocle operation directly and inspect diagnostic reports inline:");
                hint.AddToClassList("monocle-muted");
                hint.style.marginTop = 2;
                hint.style.marginBottom = 8;
                foldout.Add(hint);

                // Row 1: Workspace & C# Solution
                var row1 = new VisualElement();
                row1.AddToClassList("monocle-action-grid-row");
                _btnGridSync = CreateGridButton("Sync Workspace Now", () => ExecuteAction(MonocleProjectStateInspector.ActionSyncWorkspace));
                _btnGridOpenIde = CreateGridButton("Open Workspace in IDE", () => ExecuteAction(MonocleProjectStateInspector.ActionOpenWorkspace));
                _btnGridRegenCsproj = CreateGridButton("Regenerate .csproj & Solution", () => ExecuteAction(MonocleProjectStateInspector.ActionRegenerateCsproj), isLastInRow: true);
                row1.Add(_btnGridSync);
                row1.Add(_btnGridOpenIde);
                row1.Add(_btnGridRegenCsproj);
                foldout.Add(row1);

                // Row 2: Companion VSIX & Roslyn Analyzers
                var row2 = new VisualElement();
                row2.AddToClassList("monocle-action-grid-row");
                _btnGridInstallVsix = CreateGridButton("Install / Update Extension (.vsix)", () => ExecuteAction(MonocleProjectStateInspector.ActionInstallVsix));
                _btnGridBroadcastVsix = CreateGridButton("Install VSIX in All Detected IDEs", () => ExecuteAction(MonocleProjectStateInspector.ActionBroadcastVsix));
                _btnGridInstallAnalyzers = CreateGridButton("Install / Update Roslyn Analyzers", () => ExecuteAction(MonocleProjectStateInspector.ActionInstallAnalyzers), isLastInRow: true);
                row2.Add(_btnGridInstallVsix);
                row2.Add(_btnGridBroadcastVsix);
                row2.Add(_btnGridInstallAnalyzers);
                foldout.Add(row2);

                // Row 3: Style Guide, AI Agents & Live Bridge
                var row3 = new VisualElement();
                row3.AddToClassList("monocle-action-grid-row");
                _btnGridSyncStyle = CreateGridButton("Initialize / Sync Style Guide", () => ExecuteAction(MonocleProjectStateInspector.ActionSyncStyleGuide));
                _btnGridConfigureAgents = CreateGridButton("Configure AI Agents & Unity CLI", () => ExecuteAction(MonocleProjectStateInspector.ActionConfigureAgents));
                _btnGridRestartBridge = CreateGridButton("Restart Live IDE Bridge", () => ExecuteAction(MonocleProjectStateInspector.ActionRestartBridge), isLastInRow: true);
                row3.Add(_btnGridSyncStyle);
                row3.Add(_btnGridConfigureAgents);
                row3.Add(_btnGridRestartBridge);
                foldout.Add(row3);

                // Row 4: Diagnostics
                var row4 = new VisualElement();
                row4.AddToClassList("monocle-action-grid-row");
                row4.Add(CreateGridButton("Diagnose Solution & IDE Integration", () => ExecuteAction(MonocleProjectStateInspector.ActionDiagnoseIde)));
                row4.Add(CreateGridButton("Diagnose AI Agents, Unity CLI & Safe Mode", () => ExecuteAction(MonocleProjectStateInspector.ActionDiagnoseAgents), isLastInRow: true));
                foldout.Add(row4);

                // Inline Diagnostic Report Viewer
                _diagnosticsBox = new VisualElement();
                _diagnosticsBox.AddToClassList("monocle-diag-box");
                _diagnosticsBox.style.display = DisplayStyle.None;

                var diagHeader = new VisualElement();
                diagHeader.AddToClassList("monocle-row--space-between");
                _diagnosticsTitleLabel = new Label("Diagnostic Report");
                _diagnosticsTitleLabel.AddToClassList("monocle-headline");
                diagHeader.Add(_diagnosticsTitleLabel);

                var diagBtns = new VisualElement();
                diagBtns.AddToClassList("monocle-row");
                diagBtns.Add(CreateSmallButton("Copy Report", "Copy report to system clipboard", () =>
                {
                    EditorGUIUtility.systemCopyBuffer = _diagnosticsTextField.value ?? string.Empty;
                    ShowFeedback("Copied diagnostic report to clipboard.", HelpBoxMessageType.Info);
                }));
                diagBtns.Add(CreateSmallButton("Clear", "Hide diagnostic report", () =>
                {
                    _diagnosticsTextField.SetValueWithoutNotify(string.Empty);
                    _diagnosticsBox.style.display = DisplayStyle.None;
                }));
                diagHeader.Add(diagBtns);
                _diagnosticsBox.Add(diagHeader);

                _diagnosticsTextField = new TextField
                {
                    multiline = true,
                    isReadOnly = true
                };
                _diagnosticsTextField.AddToClassList("monocle-diag-output");
                _diagnosticsBox.Add(_diagnosticsTextField);

                foldout.Add(_diagnosticsBox);
                card.Add(foldout);
                return card;
            }

            // -----------------------------------------------------------------
            // Settings Section (Retained Form Controls for Monocle.json)
            // -----------------------------------------------------------------

            private VisualElement BuildSettingsSection()
            {
                var container = new VisualElement();

                // Header bar
                var headerRow = new VisualElement();
                headerRow.AddToClassList("monocle-row--wrap");
                headerRow.style.marginBottom = 6;

                var heading = new Label("Project Configuration (ProjectSettings/Monocle.json)");
                heading.AddToClassList("monocle-section-heading");
                headerRow.Add(heading);

                var spacer = new VisualElement();
                spacer.AddToClassList("monocle-spacer");
                headerRow.Add(spacer);

                _autoApplyToggle = new Toggle("Auto-run sync on change")
                {
                    value = IsAutoApplyEnabled(),
                    tooltip = "When checked, modifying settings immediately runs the affected Workspace, Style Guide, Agent, or Live Bridge sync."
                };
                _autoApplyToggle.style.marginRight = 8;
                _autoApplyToggle.RegisterValueChangedCallback(evt => SetAutoApplyEnabled(evt.newValue));
                headerRow.Add(_autoApplyToggle);

                headerRow.Add(CreateSmallButton("Reset Defaults", "Reset ProjectSettings/Monocle.json to Monocle defaults", () =>
                {
                    if (EditorUtility.DisplayDialog(
                        "Reset Monocle Project Settings?",
                        "Reset ProjectSettings/Monocle.json back to Monocle's default configuration?",
                        "Reset to Defaults",
                        "Cancel"))
                    {
                        _config = MonocleWorkspaceSync.EnsureConfigDefaults(new MonocleWorkspaceSync.SyncConfig());
                        SyncAllControlsFromConfig();
                        SaveConfigFromUiEdit();
                        ShowFeedback("Reset ProjectSettings/Monocle.json to defaults.", HelpBoxMessageType.Info);
                    }
                }));

                container.Add(headerRow);

                // Card 1: Workspace, UPM Mounting & .csproj Targets
                container.Add(BuildWorkspaceSettingsCard());

                // Card 2: Multi-Repo Git, Read-Only Guardrails & Debugger
                container.Add(BuildGitAndGuardsSettingsCard());

                // Card 3: Live Bridge & Roslyn Analyzers
                container.Add(BuildBridgeAndRoslynSettingsCard());

                // Card 4: AI Agents, MCP Server, Skills & Unity CLI
                container.Add(BuildAgentsSettingsCard());

                // Card 5: Unity Style Guide, Multi-Agent Rules & Rigor Verifier
                container.Add(BuildStyleGuideSettingsCard());

                // Card 6: Parallel CoW Git Worktrees (unity-worktree-cow / uwt)
                container.Add(BuildWorktreesSettingsCard());

                return container;
            }

            private VisualElement BuildWorkspaceSettingsCard()
            {
                var (card, foldout) = CreateSettingsFoldoutCard("Workspace, UPM Package Mounting & C# Project Files");

                foldout.Add(CreateBoundToggle(
                    foldout,
                    "Auto-Sync on Solution / UPM Changes",
                    "Automatically sync IDE workspace files, UPM index, agent files, and active style guides whenever Unity loads packages or regenerates project files.",
                    () => _config.autoSyncOnSlnGeneration,
                    v => _config.autoSyncOnSlnGeneration = v,
                    "autoSyncOnSlnGeneration workspace sync"));

                foldout.Add(CreateBoundToggle(
                    foldout,
                    "Mount Embedded Packages (Packages/<id>)",
                    "Mount writable Embedded packages as top-level workspace folders / worktrees.",
                    () => _config.includeEmbeddedPackages,
                    v => _config.includeEmbeddedPackages = v,
                    "includeEmbeddedPackages embedded upm"));

                foldout.Add(CreateBoundToggle(
                    foldout,
                    "Mount Read-Only UPM Packages",
                    "Mount Library/PackageCache and BuiltInPackages with lock badges for instant search and code navigation.",
                    () => _config.includeReadOnlyPackages,
                    v => _config.includeReadOnlyPackages = v,
                    "includeReadOnlyPackages packagecache readonly"));

                _readOnlyChildrenGroup = new VisualElement();
                _readOnlyChildrenGroup.AddToClassList("monocle-indent");
                _readOnlyChildrenGroup.Add(CreateBoundToggle(
                    foldout,
                    "Include Transitive Dependencies",
                    "Also mount indirect UPM dependencies alongside direct manifest.json packages.",
                    () => _config.includeTransitivePackages,
                    v => _config.includeTransitivePackages = v,
                    "includeTransitivePackages transitive indirect"));
                _readOnlyChildrenGroup.Add(CreateBoundToggle(
                    foldout,
                    "Include Built-in Engine Modules",
                    "Include com.unity.modules.* marker folders in .code-workspace.",
                    () => _config.includeUnityModules,
                    v => _config.includeUnityModules = v,
                    "includeUnityModules modules engine"));
                foldout.Add(_readOnlyChildrenGroup);

                foldout.Add(CreateBoundToggle(
                    foldout,
                    "Show Library/ Folder in IDE File Tree",
                    "Reveal Unity's Library/ folder (Library/Monocle, Library/PackageCache, logs) in VS Code Explorer and Zed Project Panel while still excluding heavy binary caches (Artifacts/, Bee/, ShaderCache/, Il2cppBuildCache/).",
                    () => _config.showLibraryFolder,
                    v => _config.showLibraryFolder = v,
                    "showLibraryFolder library explorer project panel zed vscode"));

                // Inline Unity .csproj generation target flags
                var flagsRow = new VisualElement();
                flagsRow.AddToClassList("monocle-row--wrap");
                flagsRow.AddToClassList("monocle-field");
                flagsRow.style.marginTop = 6;

                var flagsPrefix = new Label("Unity .csproj Package Targets")
                {
                    tooltip = "Mirrors Preferences > External Tools > 'Generate .csproj files for'. Keep Embedded and Local enabled so editable UPM packages receive full Roslyn intelligence."
                };
                flagsPrefix.style.minWidth = 250;
                flagsRow.Add(flagsPrefix);

                _csprojFlagEmbedded = CreateCsprojFlagToggle("Embedded", MonocleCsprojGeneratorBridge.GenerationFlags.Embedded);
                _csprojFlagLocal = CreateCsprojFlagToggle("Local (file:)", MonocleCsprojGeneratorBridge.GenerationFlags.Local);
                _csprojFlagRegistry = CreateCsprojFlagToggle("Registry", MonocleCsprojGeneratorBridge.GenerationFlags.Registry);
                _csprojFlagGit = CreateCsprojFlagToggle("Git", MonocleCsprojGeneratorBridge.GenerationFlags.Git);

                flagsRow.Add(_csprojFlagEmbedded);
                flagsRow.Add(_csprojFlagLocal);
                flagsRow.Add(_csprojFlagRegistry);
                flagsRow.Add(_csprojFlagGit);
                RegisterSearchable(flagsRow, foldout, "csproj project generation embedded local registry git");
                foldout.Add(flagsRow);

                foldout.Add(CreateBoundStringListEditor(
                    foldout,
                    "Excluded Packages / Wildcards (excluded from top-level workspace mounting)",
                    "e.g. com.mycompany.internal.*",
                    () => _config.excludedPackages,
                    "excludedPackages exclude wildcard"));

                return card;
            }

            private Toggle CreateCsprojFlagToggle(string label, MonocleCsprojGeneratorBridge.GenerationFlags flag)
            {
                var toggle = new Toggle(label);
                toggle.style.marginRight = 12;
                toggle.RegisterValueChangedCallback(evt =>
                {
                    MonocleCsprojGeneratorBridge.GenerationFlags current = MonocleCsprojGeneratorBridge.ReadCurrentFlags();
                    bool isSet = (current & flag) == flag;
                    if (isSet != evt.newValue)
                    {
                        MonocleCsprojGeneratorBridge.ToggleFlag(flag, current);
                        RefreshState(forceReloadConfig: false);
                    }
                });
                return toggle;
            }

            private void SyncCsprojFlagToggles()
            {
                if (_csprojFlagEmbedded == null) return;
                MonocleCsprojGeneratorBridge.GenerationFlags flags = MonocleCsprojGeneratorBridge.ReadCurrentFlags();
                _csprojFlagEmbedded.SetValueWithoutNotify((flags & MonocleCsprojGeneratorBridge.GenerationFlags.Embedded) != 0);
                _csprojFlagLocal.SetValueWithoutNotify((flags & MonocleCsprojGeneratorBridge.GenerationFlags.Local) != 0);
                _csprojFlagRegistry.SetValueWithoutNotify((flags & MonocleCsprojGeneratorBridge.GenerationFlags.Registry) != 0);
                _csprojFlagGit.SetValueWithoutNotify((flags & MonocleCsprojGeneratorBridge.GenerationFlags.Git) != 0);
            }

            private VisualElement BuildGitAndGuardsSettingsCard()
            {
                var (card, foldout) = CreateSettingsFoldoutCard("Multi-Repo Git, Read-Only Guardrails & Debugger");

                foldout.Add(CreateBoundToggle(
                    foldout,
                    "Register Editable UPM Git Repositories",
                    "Discover parent Git repositories of writable UPM packages and register them headlessly in IDE Source Control.",
                    () => _config.registerGitRepositories,
                    v => _config.registerGitRepositories = v,
                    "registerGitRepositories git monorepo scm"));

                _gitChildrenGroup = new VisualElement();
                _gitChildrenGroup.AddToClassList("monocle-indent");
                _gitChildrenGroup.Add(CreateBoundToggle(
                    foldout,
                    "Include Git Repositories Without Remotes",
                    "Also register local-only UPM package Git repositories that have no configured remote.",
                    () => _config.registerGitRepositoriesWithoutRemotes,
                    v => _config.registerGitRepositoriesWithoutRemotes = v,
                    "registerGitRepositoriesWithoutRemotes git remote"));
                foldout.Add(_gitChildrenGroup);

                foldout.Add(CreateBoundToggle(
                    foldout,
                    "Enforce Read-Only PackageCache Guards",
                    "Configure files.readonlyInclude in .code-workspace so IDE tabs prevent accidental edits to Library/PackageCache.",
                    () => _config.enforceReadOnlyPackages,
                    v => _config.enforceReadOnlyPackages = v,
                    "enforceReadOnlyPackages readonly lock packagecache"));

                foldout.Add(CreateBoundToggle(
                    foldout,
                    "Inject 'Attach to Unity Editor' Debug Config",
                    "Ensure an F5 Unity debugger attach configuration exists in .code-workspace or .zed/debug.json.",
                    () => _config.injectUnityAttachLaunchConfig,
                    v => _config.injectUnityAttachLaunchConfig = v,
                    "injectUnityAttachLaunchConfig debugger attach launch vstuc f5"));

                return card;
            }

            private VisualElement BuildBridgeAndRoslynSettingsCard()
            {
                var (card, foldout) = CreateSettingsFoldoutCard("Live Unity Editor Bridge & Roslyn Analyzers");

                foldout.Add(CreateBoundToggle(
                    foldout,
                    "Enable Live Unity Editor IPC Bridge",
                    "Run loopback IPC server (127.0.0.1) for background AssetDatabase.Refresh(), Play Mode controls, live Console streaming, UPM search/install, and NUnit tests.",
                    () => _config.enableLiveBridge,
                    v => _config.enableLiveBridge = v,
                    "enableLiveBridge bridge ipc console playmode tests"));

                foldout.Add(CreateBoundToggle(
                    foldout,
                    "Inject Microsoft.Unity.Analyzers into .csproj",
                    "Inject downloaded Microsoft.Unity.Analyzers.dll into editable C# project files (Assets/ and writable Embedded/Local UPM packages).",
                    () => _config.enableUnityRoslynAnalyzers,
                    v => _config.enableUnityRoslynAnalyzers = v,
                    "enableUnityRoslynAnalyzers roslyn analyzers unt csproj"));

                return card;
            }

            private VisualElement BuildAgentsSettingsCard()
            {
                var (card, foldout) = CreateSettingsFoldoutCard("AI Agents, Built-in MCP Server, UPM Skills~ & Unity CLI");

                foldout.Add(CreateBoundToggle(
                    foldout,
                    "Enable AI Agent & MCP Integration",
                    "Sync Library/Monocle/mcp/monocle-mcp.js, agent-context.md, and .agents/skills/monocle-unity/SKILL.md.",
                    () => _config.enableAgentIntegration,
                    v => _config.enableAgentIntegration = v,
                    "enableAgentIntegration ai agents mcp context"));

                _agentChildrenGroup = new VisualElement();
                _agentChildrenGroup.AddToClassList("monocle-indent");
                _agentChildrenGroup.Add(CreateBoundToggle(
                    foldout,
                    "Auto-Configure Workspace MCP Files",
                    "Non-destructively wire monocle-unity (and unity-cli when com.unity.pipeline is installed) into .mcp.json, .agents/plugins/, .vscode/mcp.json, .cursor/mcp.json, and .zed/settings.json.",
                    () => _config.autoConfigureMcp,
                    v => _config.autoConfigureMcp = v,
                    "autoConfigureMcp mcp.json context_servers"));
                _agentChildrenGroup.Add(CreateBoundToggle(
                    foldout,
                    "Harvest SKILL.md Skills from UPM Packages",
                    "Sync Skills~/ and .agents/skills/ shipped inside installed UPM packages into .agents/skills/ with automatic cleanup on package removal.",
                    () => _config.harvestPackageSkills,
                    v => _config.harvestPackageSkills = v,
                    "harvestPackageSkills skills skill.md"));
                _agentChildrenGroup.Add(CreateBoundToggle(
                    foldout,
                    "Auto-Detect Official Unity CLI",
                    "Probe PATH and standard install directories for the official 'unity' CLI and wire 'unity-cli' MCP when 'com.unity.pipeline' is present.",
                    () => _config.autoConfigureUnityCli,
                    v => _config.autoConfigureUnityCli = v,
                    "autoConfigureUnityCli unity cli pipeline"));
                foldout.Add(_agentChildrenGroup);

                return card;
            }

            private VisualElement BuildStyleGuideSettingsCard()
            {
                var (card, foldout) = CreateSettingsFoldoutCard("Unity Style Guide, UPM MonocleStyle~ Packs & Rigor Verifier");

                foldout.Add(CreateBoundToggle(
                    foldout,
                    "Enable Project Style Guide",
                    "Explicitly activate single-source C# .editorconfig, Monocle.globalconfig, multi-agent rule projection, and .monocle/topology.json.",
                    () => _config.styleGuide.enabled,
                    v => _config.styleGuide.enabled = v,
                    "styleGuide enabled editorconfig style"));

                foldout.Add(CreateBoundToggle(
                    foldout,
                    "Auto-Activate on UPM MonocleStyle~ Pack",
                    "Automatically enable Style Guide projection whenever an installed UPM package contains MonocleStyle~/monocle.style.json.",
                    () => _config.styleGuide.autoActivateOnStylePack,
                    v => _config.styleGuide.autoActivateOnStylePack = v,
                    "autoActivateOnStylePack monoclestyle style pack"));

                foldout.Add(CreateBoundDropdown(
                    foldout,
                    "Base C# Style Preset",
                    "Base preset layered beneath UPM Style Packs and ProjectSettings/MonocleStyle.* overrides.",
                    StylePresetValues,
                    StylePresetChoices,
                    () => MonocleStyleSync.NormalizePreset(_config.styleGuide.preset),
                    v => _config.styleGuide.preset = v,
                    "preset unity-modern minimal none"));

                foldout.Add(CreateBoundToggle(
                    foldout,
                    "Discover UPM MonocleStyle~ Packs",
                    "Discover and layer MonocleStyle~/monocle.style.json packs from installed UPM packages.",
                    () => _config.styleGuide.discoverFromUpmPackages,
                    v => _config.styleGuide.discoverFromUpmPackages = v,
                    "discoverFromUpmPackages monoclestyle"));

                _discoveredPacksFieldLabel = new Label();
                _discoveredPacksFieldLabel.AddToClassList("monocle-muted");
                _discoveredPacksFieldLabel.style.marginTop = 2;
                foldout.Add(_discoveredPacksFieldLabel);

                // Scope & Roslyn subsection
                var scopeHeader = new Label("Scope & Roslyn Enforcement");
                scopeHeader.AddToClassList("monocle-subsection-title");
                foldout.Add(scopeHeader);

                foldout.Add(CreateBoundToggle(
                    foldout,
                    "Apply to Assets/",
                    "Enforce style rules and analyzers on scripts under Assets/.",
                    () => _config.styleGuide.scope.applyToAssets,
                    v => _config.styleGuide.scope.applyToAssets = v,
                    "applyToAssets scope assets"));

                foldout.Add(CreateBoundToggle(
                    foldout,
                    "Apply to Editable UPM Packages",
                    "Enforce style rules and analyzers on Embedded and Local (file:) UPM packages.",
                    () => _config.styleGuide.scope.applyToEditablePackages,
                    v => _config.styleGuide.scope.applyToEditablePackages = v,
                    "applyToEditablePackages scope editable packages"));

                foldout.Add(CreateBoundToggle(
                    foldout,
                    "Exclude Read-Only UPM Packages",
                    "Skip analyzer and code-style injection on Library/PackageCache and built-in packages.",
                    () => _config.styleGuide.scope.excludeReadOnlyPackages,
                    v => _config.styleGuide.scope.excludeReadOnlyPackages = v,
                    "excludeReadOnlyPackages scope packagecache"));

                foldout.Add(CreateBoundToggle(
                    foldout,
                    "Inject <EditorConfigFiles> into .csproj",
                    "Inject <EditorConfigFiles> and <Analyzer> entries into editable .csproj files.",
                    () => _config.styleGuide.roslyn.injectIntoEditableCsproj,
                    v => _config.styleGuide.roslyn.injectIntoEditableCsproj = v,
                    "injectIntoEditableCsproj editorconfigfiles csproj"));

                foldout.Add(CreateBoundToggle(
                    foldout,
                    "Bundle Microsoft.Unity.Analyzers",
                    "Include Microsoft.Unity.Analyzers.dll on editable assemblies.",
                    () => _config.styleGuide.roslyn.bundleUnityAnalyzers,
                    v => _config.styleGuide.roslyn.bundleUnityAnalyzers = v,
                    "bundleUnityAnalyzers roslyn analyzers"));

                foldout.Add(CreateBoundToggle(
                    foldout,
                    "Sync Unity Compiler Monocle.globalconfig",
                    "Emit Library/Monocle/Style/Monocle.globalconfig (is_global = true) so Unity's internal compiler applies UNT* severities.",
                    () => _config.styleGuide.roslyn.syncUnityEditorCompilerConfig,
                    v => _config.styleGuide.roslyn.syncUnityEditorCompilerConfig = v,
                    "syncUnityEditorCompilerConfig globalconfig compiler"));

                foldout.Add(CreateBoundToggle(
                    foldout,
                    "Enforce Code Style in .csproj Builds",
                    "Emit <EnforceCodeStyleInBuild>true</EnforceCodeStyleInBuild> in editable .csproj files.",
                    () => _config.styleGuide.roslyn.enforceCodeStyleInBuild,
                    v => _config.styleGuide.roslyn.enforceCodeStyleInBuild = v,
                    "enforceCodeStyleInBuild ide formatting build"));

                // Multi-Agent Rule Fan-Out subsection
                var agentsHeader = new Label("Multi-Agent Rule Projection");
                agentsHeader.AddToClassList("monocle-subsection-title");
                foldout.Add(agentsHeader);

                foldout.Add(CreateBoundDropdown(
                    foldout,
                    "Agent Projection Mode",
                    "Controls which AI coding agent rule files receive non-destructive managed blocks.",
                    AgentModeValues,
                    AgentModeChoices,
                    () => (_config.styleGuide.agents.mode ?? "detected").Trim().ToLowerInvariant(),
                    v => _config.styleGuide.agents.mode = v,
                    "agents mode detected explicit all off"));

                _agentTargetsGroup = new VisualElement();
                _agentTargetsGroup.AddToClassList("monocle-indent");
                _agentTargetsGroup.AddToClassList("monocle-target-grid");

                foreach (var (targetId, targetLabel) in KnownAgentTargets)
                {
                    string capturedId = targetId;
                    var t = new Toggle(targetLabel);
                    t.AddToClassList("monocle-target-toggle");
                    t.RegisterValueChangedCallback(evt =>
                    {
                        _config.styleGuide.agents.targets ??= MonocleWorkspaceSync.DefaultStyleAgentTargets();
                        bool exists = _config.styleGuide.agents.targets.Any(x => string.Equals(x, capturedId, StringComparison.OrdinalIgnoreCase));
                        if (evt.newValue && !exists)
                        {
                            _config.styleGuide.agents.targets.Add(capturedId);
                            SaveConfigFromUiEdit();
                        }
                        else if (!evt.newValue && exists)
                        {
                            _config.styleGuide.agents.targets.RemoveAll(x => string.Equals(x, capturedId, StringComparison.OrdinalIgnoreCase));
                            SaveConfigFromUiEdit();
                        }
                    });
                    _syncControlCallbacks.Add(() =>
                    {
                        var list = _config.styleGuide.agents.targets ?? new List<string>();
                        t.SetValueWithoutNotify(list.Any(x => string.Equals(x, capturedId, StringComparison.OrdinalIgnoreCase)));
                    });
                    _agentTargetsGroup.Add(t);
                }
                RegisterSearchable(_agentTargetsGroup, foldout, "agents targets agents.md claude.md cursor windsurf copilot antigravity");
                foldout.Add(_agentTargetsGroup);

                foldout.Add(CreateBoundToggle(
                    foldout,
                    "Link External file: UPM Packages",
                    "Emit managed style linkage inside external Local (file:) UPM packages outside the Unity project folder.",
                    () => _config.styleGuide.agents.emitPackageScopedRules,
                    v => _config.styleGuide.agents.emitPackageScopedRules = v,
                    "emitPackageScopedRules external local package agents.md"));

                foldout.Add(CreateBoundToggle(
                    foldout,
                    "Git-Ignore Pure Generated Shims",
                    "Maintain a managed .gitignore block for .monocle/ and purely Monocle-generated tool shims.",
                    () => _config.styleGuide.agents.gitIgnoreGeneratedAdapters,
                    v => _config.styleGuide.agents.gitIgnoreGeneratedAdapters = v,
                    "gitIgnoreGeneratedAdapters gitignore shims"));

                // Topology & Rigor Verifier subsection
                var verifierHeader = new Label("Topology Manifest & Rigor PITL Verifier");
                verifierHeader.AddToClassList("monocle-subsection-title");
                foldout.Add(verifierHeader);

                foldout.Add(CreateBoundToggle(
                    foldout,
                    "Export Topology Manifest",
                    "Export ground-truth editable roots, read-only roots, and .asmdef DAG on sync.",
                    () => _config.styleGuide.verifier.exportTopologyManifest,
                    v => _config.styleGuide.verifier.exportTopologyManifest = v,
                    "exportTopologyManifest topology.json"));

                _topologyPathWrapper = CreateBoundTextField(
                    foldout,
                    "Topology Output Path",
                    "Project-relative path for the machine-readable topology snapshot.",
                    () => _config.styleGuide.verifier.topologyPath ?? ".monocle/topology.json",
                    v => _config.styleGuide.verifier.topologyPath = v,
                    "topologyPath .monocle/topology.json");
                foldout.Add(_topologyPathWrapper);

                foldout.Add(CreateBoundDropdown(
                    foldout,
                    "Verifier Provider",
                    "Optional external deterministic verifier invoked by unity_verify_style.",
                    VerifierProviderValues,
                    VerifierProviderChoices,
                    () => (_config.styleGuide.verifier.provider ?? "rigor").Trim().ToLowerInvariant(),
                    v => _config.styleGuide.verifier.provider = v,
                    "verifier provider rigor"));

                _rigorPathWrapper = CreateBoundTextField(
                    foldout,
                    "Custom Rigor Binary Path",
                    "Leave blank to search system PATH automatically.",
                    () => _config.styleGuide.verifier.rigorBinaryPath ?? string.Empty,
                    v => _config.styleGuide.verifier.rigorBinaryPath = v,
                    "rigorBinaryPath rigor cli binary");
                foldout.Add(_rigorPathWrapper);

                foldout.Add(CreateBoundToggle(
                    foldout,
                    "Instruct Agents to Pre-Check Style",
                    "Instruct AI agents in AGENTS.md and MCP tools to run unity_verify_style before completing edits.",
                    () => _config.styleGuide.verifier.runOnPreCheck,
                    v => _config.styleGuide.verifier.runOnPreCheck = v,
                    "runOnPreCheck unity_verify_style"));

                foldout.Add(CreateBoundStringListEditor(
                    foldout,
                    "Suppressed / Generated Code Globs (dotnet_analyzer_diagnostic.severity = none)",
                    "e.g. Assets/Generated/**",
                    () => _config.styleGuide.scope.excludedPaths,
                    "excludedPaths generated thirdparty globs"));

                foldout.Add(CreateBoundStringListEditor(
                    foldout,
                    "Explicit UPM Style Pack Filter / Order (empty = apply all discovered packs)",
                    "e.g. com.mycompany.stylepack",
                    () => _config.styleGuide.stylePacks,
                    "stylePacks filter priority"));

                var overrideBar = new VisualElement();
                overrideBar.AddToClassList("monocle-action-bar");
                overrideBar.Add(CreateActionButton(
                    "Create / Edit MonocleStyle.editorconfig Override",
                    "Create or open ProjectSettings/MonocleStyle.editorconfig",
                    () => OpenOrCreateProjectOverrideFile(
                        MonocleStyleSync.ProjectOverrideEditorConfigRelPath,
                        "# Project-local .editorconfig overrides layered on top of Monocle's preset & UPM Style Packs\n[*.cs]\n")));
                overrideBar.Add(CreateActionButton(
                    "Create / Edit MonocleStyle.override.md Rules",
                    "Create or open ProjectSettings/MonocleStyle.override.md",
                    () => OpenOrCreateProjectOverrideFile(
                        MonocleStyleSync.ProjectOverrideMarkdownRelPath,
                        "<!-- Project-specific Unity & C# rules appended to AGENTS.md and agent shims -->\n")));
                foldout.Add(overrideBar);

                return card;
            }

            private VisualElement BuildWorktreesSettingsCard()
            {
                var (card, foldout) = CreateSettingsFoldoutCard("Parallel Copy-on-Write Worktrees & unity-worktree-cow (uwt)");

                foldout.Add(CreateBoundToggle(
                    foldout,
                    "Enable Worktree Isolation & uwt Orchestration",
                    "Enable per-worktree IPC bridge fencing, shared external file: UPM package read-only protection, and uwt worktree management.",
                    () => _config.worktrees.enabled,
                    v => _config.worktrees.enabled = v,
                    "worktrees enabled uwt unity-worktree-cow cow"));

                _worktreeChildrenGroup = new VisualElement();
                _worktreeChildrenGroup.AddToClassList("monocle-indent");

                _worktreeChildrenGroup.Add(CreateBoundDropdown(
                    foldout,
                    "Shared External file: UPM Policy",
                    "Controls whether external local (file:) UPM packages outside the worktree are write-locked inside linked worktrees.",
                    SharedWorktreePolicyValues,
                    SharedWorktreePolicyChoices,
                    () => string.Equals(_config.worktrees.sharedLocalPackagesPolicy, "writable", StringComparison.OrdinalIgnoreCase)
                        ? "writable"
                        : "readonly",
                    v => _config.worktrees.sharedLocalPackagesPolicy = v,
                    "sharedLocalPackagesPolicy shared-worktree-package readonly writable"));

                _worktreeChildrenGroup.Add(CreateBoundTextField(
                    foldout,
                    "Default Worktree Parent Directory",
                    "Keep '..' (sibling folders like '../Repo-feat') so relative 'file:../' UPM dependencies resolve at identical directory depth.",
                    () => _config.worktrees.defaultParentDir ?? "..",
                    v => _config.worktrees.defaultParentDir = string.IsNullOrWhiteSpace(v) ? ".." : v.Trim(),
                    "defaultParentDir sibling worktree parent path"));

                _worktreeChildrenGroup.Add(CreateBoundTextField(
                    foldout,
                    "Custom uwt Script Path",
                    "Leave blank to auto-discover unity-worktree-cow.sh from .agents/skills/, .claude/skills/, .github/skills/, or PATH.",
                    () => _config.worktrees.uwtScriptPath ?? string.Empty,
                    v => _config.worktrees.uwtScriptPath = v?.Trim() ?? string.Empty,
                    "uwtScriptPath unity-worktree-cow.sh script path"));

                _worktreeChildrenGroup.Add(CreateBoundTextField(
                    foldout,
                    "Golden Snapshot Drift Commit Threshold",
                    "Warn (UWT003) when .git/uwt/golden falls more than this many commits behind HEAD.",
                    () => Math.Max(1, _config.worktrees.goldenDriftCommitThreshold).ToString(),
                    v =>
                    {
                        if (int.TryParse(v, out int parsed) && parsed >= 1)
                        {
                            _config.worktrees.goldenDriftCommitThreshold = parsed;
                        }
                    },
                    "goldenDriftCommitThreshold uwt003 golden seed commits"));

                _worktreeChildrenGroup.Add(CreateBoundToggle(
                    foldout,
                    "Auto-Reopen Unity After uwt seed",
                    "Automatically relaunch the Unity Editor on the main worktree after an IDE-coordinated 'uwt seed' refresh finishes.",
                    () => _config.worktrees.autoReopenUnityAfterSeed,
                    v => _config.worktrees.autoReopenUnityAfterSeed = v,
                    "autoReopenUnityAfterSeed reopen relaunch seed"));

                _worktreeChildrenGroup.Add(CreateBoundToggle(
                    foldout,
                    "Auto-Configure Claude Code & Cursor Worktree Hooks",
                    "Generate .monocle/hooks/worktree-setup.sh and non-destructively wire .cursor/worktrees.json and .claude/settings.json when uwt is detected.",
                    () => _config.worktrees.autoConfigureAgentHooks,
                    v => _config.worktrees.autoConfigureAgentHooks = v,
                    "autoConfigureAgentHooks cursor worktrees.json claude WorktreeCreate hooks"));

                foldout.Add(_worktreeChildrenGroup);
                return card;
            }

            // -----------------------------------------------------------------
            // Control Factory Helpers (Two-Way Bound + Searchable)
            // -----------------------------------------------------------------

            private static (VisualElement card, Foldout foldout) CreateSettingsFoldoutCard(string title)
            {
                var card = new VisualElement();
                card.AddToClassList("monocle-card");
                var foldout = new Foldout
                {
                    text = title,
                    value = true
                };
                foldout.AddToClassList("monocle-foldout");
                card.Add(foldout);
                return (card, foldout);
            }

            private Toggle CreateBoundToggle(
                Foldout parentFoldout,
                string label,
                string tooltip,
                Func<bool> getter,
                Action<bool> setter,
                string extraSearchKeywords)
            {
                var toggle = new Toggle(label) { tooltip = tooltip };
                toggle.AddToClassList("monocle-field");
                toggle.RegisterValueChangedCallback(evt =>
                {
                    if (getter() == evt.newValue) return;
                    setter(evt.newValue);
                    SaveConfigFromUiEdit();
                });
                _syncControlCallbacks.Add(() => toggle.SetValueWithoutNotify(getter()));
                RegisterSearchable(toggle, parentFoldout, $"{label} {tooltip} {extraSearchKeywords}");
                return toggle;
            }

            private DropdownField CreateBoundDropdown(
                Foldout parentFoldout,
                string label,
                string tooltip,
                string[] rawValues,
                List<string> displayChoices,
                Func<string> getter,
                Action<string> setter,
                string extraSearchKeywords)
            {
                int initialIdx = Math.Max(0, Array.IndexOf(rawValues, getter()));
                var dropdown = new DropdownField(label, displayChoices, initialIdx)
                {
                    tooltip = tooltip
                };
                dropdown.AddToClassList("monocle-field");
                dropdown.RegisterValueChangedCallback(evt =>
                {
                    int idx = displayChoices.IndexOf(evt.newValue);
                    if (idx < 0 || idx >= rawValues.Length) return;
                    string nextRaw = rawValues[idx];
                    if (string.Equals(getter(), nextRaw, StringComparison.OrdinalIgnoreCase)) return;
                    setter(nextRaw);
                    SaveConfigFromUiEdit();
                });
                _syncControlCallbacks.Add(() =>
                {
                    int idx = Math.Max(0, Array.IndexOf(rawValues, getter()));
                    if (idx < displayChoices.Count)
                    {
                        dropdown.SetValueWithoutNotify(displayChoices[idx]);
                    }
                });
                RegisterSearchable(dropdown, parentFoldout, $"{label} {tooltip} {extraSearchKeywords}");
                return dropdown;
            }

            private TextField CreateBoundTextField(
                Foldout parentFoldout,
                string label,
                string tooltip,
                Func<string> getter,
                Action<string> setter,
                string extraSearchKeywords)
            {
                var field = new TextField(label)
                {
                    tooltip = tooltip,
                    isDelayed = false
                };
                field.AddToClassList("monocle-field");
                field.RegisterValueChangedCallback(evt =>
                {
                    string nextVal = evt.newValue ?? string.Empty;
                    if (string.Equals(getter(), nextVal, StringComparison.Ordinal)) return;
                    setter(nextVal);
                    SaveConfigFromUiEdit();
                });
                _syncControlCallbacks.Add(() => field.SetValueWithoutNotify(getter() ?? string.Empty));
                RegisterSearchable(field, parentFoldout, $"{label} {tooltip} {extraSearchKeywords}");
                return field;
            }

            private VisualElement CreateBoundStringListEditor(
                Foldout parentFoldout,
                string title,
                string placeholderTip,
                Func<List<string>> listGetter,
                string extraSearchKeywords)
            {
                var box = new VisualElement();
                box.AddToClassList("monocle-list-box");

                var header = new Label(title);
                header.style.unityFontStyleAndWeight = FontStyle.Bold;
                header.style.fontSize = 11;
                header.style.marginBottom = 4;
                box.Add(header);

                var itemsContainer = new VisualElement();
                box.Add(itemsContainer);

                void RebuildItems()
                {
                    itemsContainer.Clear();
                    List<string> list = listGetter();
                    if (list == null || list.Count == 0)
                    {
                        var empty = new Label("(none)");
                        empty.AddToClassList("monocle-muted");
                        empty.style.marginBottom = 4;
                        itemsContainer.Add(empty);
                        return;
                    }

                    for (int i = 0; i < list.Count; i++)
                    {
                        int capturedIndex = i;
                        var row = new VisualElement();
                        row.AddToClassList("monocle-list-row");

                        var tf = new TextField { value = list[capturedIndex] ?? string.Empty };
                        tf.AddToClassList("monocle-list-input");
                        tf.RegisterValueChangedCallback(evt =>
                        {
                            List<string> cur = listGetter();
                            if (cur != null && capturedIndex < cur.Count)
                            {
                                cur[capturedIndex] = evt.newValue ?? string.Empty;
                                SaveConfigFromUiEdit();
                            }
                        });

                        var removeBtn = CreateSmallButton("✕", "Remove entry", () =>
                        {
                            List<string> cur = listGetter();
                            if (cur != null && capturedIndex < cur.Count)
                            {
                                cur.RemoveAt(capturedIndex);
                                RebuildItems();
                                SaveConfigFromUiEdit();
                            }
                        });

                        row.Add(tf);
                        row.Add(removeBtn);
                        itemsContainer.Add(row);
                    }
                }

                // Add new item row
                var addRow = new VisualElement();
                addRow.AddToClassList("monocle-list-row");
                addRow.style.marginTop = 3;

                var newInput = new TextField();
                newInput.AddToClassList("monocle-list-input");

                Button addBtn = null;
                void CommitAdd()
                {
                    string trimmed = (newInput.value ?? string.Empty).Trim();
                    if (string.IsNullOrEmpty(trimmed)) return;
                    List<string> cur = listGetter();
                    cur?.Add(trimmed);
                    newInput.SetValueWithoutNotify(string.Empty);
                    addBtn?.SetEnabled(false);
                    RebuildItems();
                    SaveConfigFromUiEdit();
                }

                addBtn = CreateSmallButton("+ Add", "Add entry to list", CommitAdd);
                addBtn.SetEnabled(false);

                newInput.RegisterValueChangedCallback(evt =>
                    addBtn.SetEnabled(!string.IsNullOrWhiteSpace(evt.newValue)));
                newInput.RegisterCallback<KeyDownEvent>(evt =>
                {
                    if (evt.keyCode is KeyCode.Return or KeyCode.KeypadEnter && !string.IsNullOrWhiteSpace(newInput.value))
                    {
                        CommitAdd();
                        evt.StopPropagation();
                    }
                });

                addRow.Add(newInput);
                addRow.Add(addBtn);
                box.Add(addRow);

                if (!string.IsNullOrEmpty(placeholderTip))
                {
                    var tip = new Label($"Tip: {placeholderTip}");
                    tip.AddToClassList("monocle-muted");
                    tip.style.marginTop = 2;
                    box.Add(tip);
                }

                _syncControlCallbacks.Add(RebuildItems);
                RegisterSearchable(box, parentFoldout, $"{title} {placeholderTip} {extraSearchKeywords}");
                return box;
            }

            private void RegisterSearchable(VisualElement element, Foldout parentFoldout, string rawKeywords)
            {
                _searchableEntries.Add(new SearchableEntry
                {
                    Element = element,
                    ParentFoldout = parentFoldout,
                    SearchBlob = (rawKeywords ?? string.Empty).ToLowerInvariant()
                });
            }

            private void ApplySearchFilter(string query)
            {
                _searchQuery = (query ?? string.Empty).Trim().ToLowerInvariant();
                bool filtering = !string.IsNullOrEmpty(_searchQuery);

                UpdateActiveTabVisibility();

                var foldoutsWithMatches = new HashSet<Foldout>();
                foreach (SearchableEntry entry in _searchableEntries)
                {
                    bool matches = !filtering || entry.SearchBlob.IndexOf(_searchQuery, StringComparison.Ordinal) >= 0;
                    entry.Element.style.display = matches ? DisplayStyle.Flex : DisplayStyle.None;
                    if (matches && entry.ParentFoldout != null)
                    {
                        foldoutsWithMatches.Add(entry.ParentFoldout);
                    }
                }

                if (filtering)
                {
                    _componentsFoldout.value = true;
                    foreach (Foldout f in foldoutsWithMatches)
                    {
                        f.value = true;
                    }
                }

                RefreshDynamicStatusElements(forceRebuildLists: true);
            }

            private void SyncAllControlsFromConfig()
            {
                _autoApplyToggle?.SetValueWithoutNotify(IsAutoApplyEnabled());
                foreach (Action sync in _syncControlCallbacks)
                {
                    sync();
                }
                SyncCsprojFlagToggles();
                UpdateDependentControlStates();
            }

            private void UpdateDependentControlStates()
            {
                _readOnlyChildrenGroup?.SetEnabled(_config.includeReadOnlyPackages);
                _gitChildrenGroup?.SetEnabled(_config.registerGitRepositories);
                _agentChildrenGroup?.SetEnabled(_config.enableAgentIntegration);
                _worktreeChildrenGroup?.SetEnabled(_config.worktrees != null && _config.worktrees.enabled);

                string agentMode = (_config.styleGuide.agents.mode ?? "detected").Trim().ToLowerInvariant();
                _agentTargetsGroup?.SetEnabled(agentMode != "off" && agentMode != "all");
                _topologyPathWrapper?.SetEnabled(_config.styleGuide.verifier.exportTopologyManifest);
                string prov = (_config.styleGuide.verifier.provider ?? "rigor").Trim().ToLowerInvariant();
                _rigorPathWrapper?.SetEnabled(prov != "none");
            }

            // -----------------------------------------------------------------
            // Reactive Status Rendering (In-Place Without Touching Form Focus)
            // -----------------------------------------------------------------

            private void RefreshDynamicStatusElements(bool forceRebuildLists)
            {
                MonocleProjectStateSnapshot snap = _snapshot;
                if (snap == null) return;

                // 1. Hero status & KPI chips
                MonocleUiToolkitHelper.ApplyDotLevel(_heroDot, snap.OverallHealth);
                string heroBadgeText = !snap.IsIdeEnabled
                    ? "PAUSED"
                    : snap.OverallHealth switch
                    {
                        MonocleHealthLevel.Ready => "ALL SYNCED",
                        MonocleHealthLevel.NeedsAction => $"{snap.PendingActions.Count} ACTION{(snap.PendingActions.Count == 1 ? "" : "S")}",
                        MonocleHealthLevel.Error => "ATTENTION",
                        _ => "INFO"
                    };
                MonocleUiToolkitHelper.ApplyBadgeLevel(_heroBadge, snap.OverallHealth, heroBadgeText);

                _versionBadge.text = $"v{snap.MonoclePackageVersion}";
                _headlineLabel.text = snap.OverallHeadline;

                string cfgLabel = snap.ConfigFileExists
                    ? "ProjectSettings/Monocle.json"
                    : "Defaults (Monocle.json created on first edit)";
                _editorSubtitleLabel.text = $"External Script Editor: {snap.ConfiguredEditorDisplay}   •   Config: {cfgLabel}";

                _kpiContainer.Clear();
                if (!string.IsNullOrEmpty(snap.UnityVersion))
                {
                    _kpiContainer.Add(MonocleUiToolkitHelper.CreateChip($"Unity {snap.UnityVersion}"));
                }
                _kpiContainer.Add(MonocleUiToolkitHelper.CreateChip($"Solution: {snap.SolutionFileName}"));
                _kpiContainer.Add(MonocleUiToolkitHelper.CreateChip($"UPM: {snap.TotalUpmPackages} ({snap.EditableUpmPackages} editable)"));
                _kpiContainer.Add(MonocleUiToolkitHelper.CreateChip($"Assemblies: {snap.TotalAssemblies}"));
                _kpiContainer.Add(MonocleUiToolkitHelper.CreateChip($"Git Repos: {snap.RegisteredGitRepoCount}"));
                string bridgeChip = snap.BridgeRunning
                    ? $"Bridge: 127.0.0.1:{snap.BridgePort} ({snap.BridgeConnectedClients} client{(snap.BridgeConnectedClients == 1 ? "" : "s")})"
                    : (snap.IsIdeEnabled && _config.enableLiveBridge ? "Bridge: Stopped" : "Bridge: Off");
                _kpiContainer.Add(MonocleUiToolkitHelper.CreateChip(bridgeChip));
                _kpiContainer.Add(MonocleUiToolkitHelper.CreateChip(
                    snap.StyleGuideActive ? $"Style: {snap.StyleGuidePreset}" : "Style: Inactive"));

                _dormantHelpBox.style.display = snap.IsIdeEnabled ? DisplayStyle.None : DisplayStyle.Flex;

                // Mount active backend custom settings slot if supported
                IMonocleIdeBackend backend = MonocleIdeRouter.CurrentBackend;
                bool wantsCustomGui = snap.IsIdeEnabled &&
                                      backend != null &&
                                      MonocleIdeRouter.HasCapability(MonocleIdeCapabilities.CustomSettingsGui);
                string nextGuiBackendId = wantsCustomGui ? backend.Id : null;
                if (!string.Equals(_mountedCustomGuiBackendId, nextGuiBackendId, StringComparison.Ordinal))
                {
                    _mountedCustomGuiBackendId = nextGuiBackendId;
                    _backendCustomGuiSlot.Clear();
                    if (wantsCustomGui)
                    {
                        var imguiBridge = new IMGUIContainer(() =>
                        {
                            IMonocleIdeBackend cur = MonocleIdeRouter.CurrentBackend;
                            if (cur != null && MonocleIdeRouter.IsEnabled)
                            {
                                MonocleIdeRouter.TryInvoke(cur, b => b.DrawSettingsGui(MonocleIdeRouter.CurrentTarget), "DrawSettingsGui");
                            }
                        });
                        imguiBridge.style.marginTop = 4;
                        imguiBridge.style.marginBottom = 4;
                        _backendCustomGuiSlot.Add(imguiBridge);
                    }
                }

                // Enable/disable quick action buttons
                bool canSync = MonocleIdeRouter.HasCapability(MonocleIdeCapabilities.WorkspaceSync);
                bool canOpen = MonocleIdeRouter.HasCapability(MonocleIdeCapabilities.MultiRootCliOpen);
                bool canVsix = MonocleIdeRouter.HasCapability(MonocleIdeCapabilities.VsixExtension);
                bool canCompanionExt = canVsix || MonocleIdeRouter.HasCapability(MonocleIdeCapabilities.CompanionExtension);
                bool isZedActive = string.Equals(MonocleIdeRouter.CurrentBackend?.Id, "zed", StringComparison.OrdinalIgnoreCase);
                bool analyzersBusy = MonocleWorkspaceSync.IsAnalyzerInstallInProgress;

                _btnHeroSync.SetEnabled(canSync);
                _btnHeroOpenIde.SetEnabled(canOpen);
                _btnHeroRegenCsproj.SetEnabled(snap.IsIdeEnabled);
                _btnHeroInstallVsix.SetEnabled(canCompanionExt);
                string extBtnText = isZedActive
                    ? "Install / Update Zed Extension"
                    : snap.ExtensionStatus == MonocleExtensionInstallStatus.UpdateAvailable
                        ? $"Update Extension (v{snap.ShippedExtensionVersion})"
                        : "Install / Update Extension (.vsix)";
                _btnHeroInstallVsix.text = extBtnText;

                _btnGridSync?.SetEnabled(canSync);
                _btnGridOpenIde?.SetEnabled(canOpen);
                _btnGridRegenCsproj?.SetEnabled(snap.IsIdeEnabled);
                if (_btnGridInstallVsix != null)
                {
                    _btnGridInstallVsix.SetEnabled(canCompanionExt);
                    _btnGridInstallVsix.text = isZedActive
                        ? "Install / Update Zed Extension"
                        : "Install / Update Extension (.vsix)";
                }
                _btnGridBroadcastVsix?.SetEnabled(canVsix);
                if (_btnGridInstallAnalyzers != null)
                {
                    _btnGridInstallAnalyzers.SetEnabled(snap.IsIdeEnabled && !analyzersBusy);
                    _btnGridInstallAnalyzers.text = analyzersBusy
                        ? "Downloading Analyzers..."
                        : "Install / Update Roslyn Analyzers";
                }
                _btnGridSyncStyle?.SetEnabled(snap.IsIdeEnabled);
                _btnGridConfigureAgents?.SetEnabled(snap.IsIdeEnabled);
                _btnGridRestartBridge?.SetEnabled(snap.IsIdeEnabled);

                // UPM progress banner
                if (_activeUpmRequest != null && !_activeUpmRequest.IsCompleted)
                {
                    _upmProgressBox.text = $"Unity Package Manager operation in progress: {_activeUpmOpDescription ?? "resolving packages"}...";
                    _upmProgressBox.style.display = DisplayStyle.Flex;
                }
                else
                {
                    _upmProgressBox.style.display = DisplayStyle.None;
                }

                // Discovered IDE modules list
                IReadOnlyList<IMonocleIdeBackend> modules = MonocleIdeRouter.RegisteredBackends;
                _discoveredModulesFoldout.text = $"Discovered IDE Plugin Modules ({modules.Count})";
                _discoveredModulesList.Clear();
                foreach (IMonocleIdeBackend mod in modules)
                {
                    bool isCurrent = string.Equals(mod.Id, snap.ActiveBackendId, StringComparison.Ordinal);
                    var modLabel = new Label(
                        $"{(isCurrent ? "●" : "○")}  {mod.DisplayName} [{mod.Id}]  —  Priority {mod.Priority}  •  {mod.GetType().Assembly.GetName().Name}  •  {mod.Capabilities}");
                    modLabel.style.fontSize = 11;
                    modLabel.style.unityFontStyleAndWeight = isCurrent ? FontStyle.Bold : FontStyle.Normal;
                    modLabel.style.marginBottom = 2;
                    modLabel.style.whiteSpace = WhiteSpace.Normal;
                    _discoveredModulesList.Add(modLabel);
                }

                if (_discoveredPacksFieldLabel != null)
                {
                    _discoveredPacksFieldLabel.text = snap.DiscoveredStylePackCount > 0
                        ? $"Discovered UPM Style Packs ({snap.DiscoveredStylePackCount}): {string.Join(", ", snap.DiscoveredStylePackLabels)}"
                        : "Discovered UPM Style Packs: none installed";
                }

                if (_stateTabButton != null)
                {
                    _stateTabButton.text = $"Project State & Installed ({snap.Components.Count})";
                }

                // 2. Pending Re-runs Callout (rebuild only when signature changes)
                string pendingSig = BuildPendingSignature(snap);
                if (forceRebuildLists || !string.Equals(pendingSig, _lastPendingSignature, StringComparison.Ordinal))
                {
                    _lastPendingSignature = pendingSig;
                    RebuildPendingCallout(snap);
                }

                // 3. Installed Components Matrix (rebuild only when signature or search query changes)
                string compSig = BuildComponentsSignature(snap) + "|q=" + _searchQuery;
                if (forceRebuildLists || !string.Equals(compSig, _lastComponentsSignature, StringComparison.Ordinal))
                {
                    _lastComponentsSignature = compSig;
                    RebuildComponentsList(snap);
                }
            }

            private string BuildPendingSignature(MonocleProjectStateSnapshot snap)
            {
                var sb = new StringBuilder();
                sb.Append(snap.IsIdeEnabled).Append('|');
                foreach (MonoclePendingAction p in snap.PendingActions)
                {
                    sb.Append(p.ActionId).Append(':').Append(p.Severity).Append(':').Append(IsActionBusy(p.ActionId))
                      .Append(':').Append(p.Reason).Append(';');
                }
                return sb.ToString();
            }

            private string BuildComponentsSignature(MonocleProjectStateSnapshot snap)
            {
                var sb = new StringBuilder();
                foreach (MonocleComponentStatus c in snap.Components)
                {
                    sb.Append(c.Id).Append(':').Append(c.Health).Append(':').Append(c.Summary).Append(':')
                      .Append(c.Detail).Append(':').Append(IsActionBusy(c.PrimaryActionId)).Append(':')
                      .Append(IsActionBusy(c.SecondaryActionId)).Append(';');
                }
                return sb.ToString();
            }

            private void RebuildPendingCallout(MonocleProjectStateSnapshot snap)
            {
                _pendingWrapper.Clear();
                if (!snap.IsIdeEnabled) return;

                if (snap.PendingActions.Count == 0)
                {
                    var okCallout = new VisualElement();
                    okCallout.AddToClassList("monocle-callout");
                    okCallout.AddToClassList("monocle-callout--ready");

                    var row = new VisualElement();
                    row.AddToClassList("monocle-row");
                    row.Add(MonocleUiToolkitHelper.CreateStatusDot(MonocleHealthLevel.Ready));
                    var lbl = new Label("Everything is up to date — workspace, .csproj, Style Guide, MCP configs, and Live Bridge match ProjectSettings/Monocle.json.");
                    lbl.style.fontSize = 11;
                    lbl.style.whiteSpace = WhiteSpace.Normal;
                    lbl.style.flexShrink = 1;
                    row.Add(lbl);
                    okCallout.Add(row);

                    _pendingWrapper.Add(okCallout);
                    return;
                }

                bool hasError = snap.PendingActions.Any(a => a.Severity == MonocleHealthLevel.Error);
                var callout = new VisualElement();
                callout.AddToClassList("monocle-callout");
                callout.AddToClassList(hasError ? "monocle-callout--error" : "monocle-callout--warn");

                var headerRow = new VisualElement();
                headerRow.AddToClassList("monocle-row--space-between");
                headerRow.style.marginBottom = 4;

                var leftHeader = new VisualElement();
                leftHeader.AddToClassList("monocle-row");
                leftHeader.Add(MonocleUiToolkitHelper.CreateStatusDot(hasError ? MonocleHealthLevel.Error : MonocleHealthLevel.NeedsAction));
                var titleLbl = new Label($"Needs Re-run or Setup ({snap.PendingActions.Count} pending item{(snap.PendingActions.Count == 1 ? "" : "s")})");
                titleLbl.AddToClassList("monocle-headline");
                leftHeader.Add(titleLbl);
                headerRow.Add(leftHeader);

                bool anyBatchableSync = snap.NeedsWorkspaceSync ||
                                        snap.NeedsCsprojRegeneration ||
                                        snap.NeedsStyleSync ||
                                        snap.NeedsAgentSync ||
                                        snap.NeedsBridgeApply;
                if (anyBatchableSync)
                {
                    var runAllBtn = CreateActionButton(
                        "Run All Needed Syncs",
                        "Execute all pending Workspace, .csproj, Style Guide, Agent, and Live Bridge sync actions",
                        RunAllPendingSyncs,
                        isPrimary: true);
                    runAllBtn.style.marginBottom = 0;
                    headerRow.Add(runAllBtn);
                }

                callout.Add(headerRow);

                foreach (MonoclePendingAction pending in snap.PendingActions)
                {
                    string actionId = pending.ActionId;
                    var itemRow = new VisualElement();
                    itemRow.AddToClassList("monocle-pending-item");

                    var dot = MonocleUiToolkitHelper.CreateStatusDot(pending.Severity);
                    dot.style.marginTop = 4;
                    itemRow.Add(dot);

                    var textCol = new VisualElement();
                    textCol.AddToClassList("monocle-component-main");
                    var itemTitle = new Label(pending.Title);
                    itemTitle.style.unityFontStyleAndWeight = FontStyle.Bold;
                    itemTitle.style.fontSize = 12;
                    var itemReason = new Label(pending.Reason);
                    itemReason.AddToClassList("monocle-detail");
                    textCol.Add(itemTitle);
                    textCol.Add(itemReason);

                    bool busy = IsActionBusy(actionId);
                    var pendingActionsBox = new VisualElement();
                    pendingActionsBox.AddToClassList("monocle-component-actions");
                    var actBtn = CreateInlineButton(
                        busy ? "Working..." : pending.ButtonLabel,
                        pending.Reason,
                        () => ExecuteAction(actionId));
                    actBtn.SetEnabled(!busy);
                    pendingActionsBox.Add(actBtn);
                    textCol.Add(pendingActionsBox);

                    itemRow.Add(textCol);

                    callout.Add(itemRow);
                }

                _pendingWrapper.Add(callout);
            }

            private void RebuildComponentsList(MonocleProjectStateSnapshot snap)
            {
                _componentsListContainer.Clear();
                bool filtering = !string.IsNullOrEmpty(_searchQuery);

                var visibleComponents = snap.Components
                    .Where(c => !filtering ||
                                $"{c.Title} {c.Summary} {c.Detail}".ToLowerInvariant().IndexOf(_searchQuery, StringComparison.Ordinal) >= 0)
                    .ToList();

                _componentsFoldout.text = filtering
                    ? $"Project State & Installed Components ({visibleComponents.Count} of {snap.Components.Count})"
                    : $"Project State & Installed Components ({snap.Components.Count})";

                if (visibleComponents.Count == 0)
                {
                    var empty = new Label("No components match the current filter.");
                    empty.AddToClassList("monocle-muted");
                    _componentsListContainer.Add(empty);
                    return;
                }

                for (int i = 0; i < visibleComponents.Count; i++)
                {
                    MonocleComponentStatus comp = visibleComponents[i];
                    var row = new VisualElement();
                    row.AddToClassList("monocle-component-row");
                    if (i == visibleComponents.Count - 1)
                    {
                        row.AddToClassList("monocle-component-row--last");
                    }

                    var dot = MonocleUiToolkitHelper.CreateStatusDot(comp.Health);
                    dot.style.marginTop = 4;
                    row.Add(dot);

                    var mainCol = new VisualElement();
                    mainCol.AddToClassList("monocle-component-main");

                    var topLine = new VisualElement();
                    topLine.AddToClassList("monocle-row--wrap");

                    var titleLbl = new Label(comp.Title);
                    titleLbl.AddToClassList("monocle-component-title");

                    string badgeText = comp.Health switch
                    {
                        MonocleHealthLevel.Ready => "OK",
                        MonocleHealthLevel.NeedsAction => "ACTION",
                        MonocleHealthLevel.Error => "ISSUE",
                        _ => "INFO"
                    };
                    var badge = MonocleUiToolkitHelper.CreateHealthBadge(comp.Health, badgeText);

                    var summaryLbl = new Label(comp.Summary);
                    summaryLbl.AddToClassList("monocle-component-summary");

                    topLine.Add(titleLbl);
                    topLine.Add(badge);
                    topLine.Add(summaryLbl);
                    mainCol.Add(topLine);

                    if (!string.IsNullOrEmpty(comp.Detail))
                    {
                        var detailLbl = new Label(comp.Detail);
                        detailLbl.AddToClassList("monocle-detail");
                        mainCol.Add(detailLbl);
                    }

                    bool hasPrimary = !string.IsNullOrEmpty(comp.PrimaryActionId) && !string.IsNullOrEmpty(comp.PrimaryActionLabel);
                    bool hasSecondary = !string.IsNullOrEmpty(comp.SecondaryActionId) && !string.IsNullOrEmpty(comp.SecondaryActionLabel);
                    if (hasPrimary || hasSecondary)
                    {
                        var actionsBox = new VisualElement();
                        actionsBox.AddToClassList("monocle-component-actions");

                        if (hasPrimary)
                        {
                            string priId = comp.PrimaryActionId;
                            bool priBusy = IsActionBusy(priId);
                            var priBtn = CreateInlineButton(
                                priBusy ? "Working..." : comp.PrimaryActionLabel,
                                comp.PrimaryActionLabel,
                                () => ExecuteAction(priId));
                            priBtn.SetEnabled(!priBusy);
                            actionsBox.Add(priBtn);
                        }

                        if (hasSecondary)
                        {
                            string secId = comp.SecondaryActionId;
                            bool secBusy = IsActionBusy(secId);
                            var secBtn = CreateInlineButton(
                                secBusy ? "Working..." : comp.SecondaryActionLabel,
                                comp.SecondaryActionLabel,
                                () => ExecuteAction(secId));
                            secBtn.SetEnabled(!secBusy);
                            actionsBox.Add(secBtn);
                        }

                        mainCol.Add(actionsBox);
                    }

                    row.Add(mainCol);
                    _componentsListContainer.Add(row);
                }
            }

            // -----------------------------------------------------------------
            // Action Execution
            // -----------------------------------------------------------------

            private static bool IsActionBusy(string actionId) => actionId switch
            {
                MonocleProjectStateInspector.ActionInstallAnalyzers => MonocleWorkspaceSync.IsAnalyzerInstallInProgress,
                MonocleProjectStateInspector.ActionInstallVstu => MonocleCsprojGeneratorBridge.IsVstuInstallInProgress,
                MonocleProjectStateInspector.ActionInstallPipeline => MonocleAgentSync.IsPipelineInstallInProgress,
                MonocleProjectStateInspector.ActionRemoveLegacyVsCode => _activeUpmRequest != null && !_activeUpmRequest.IsCompleted,
                MonocleProjectStateInspector.ActionInstallTestFramework => _activeUpmRequest != null && !_activeUpmRequest.IsCompleted,
                _ => false
            };

            private void RunAllPendingSyncs()
            {
                ReloadConfigFromDisk(force: false);
                MonocleProjectStateSnapshot snap = MonocleProjectStateInspector.InspectLiveProject(_config);
                string projectRoot = MonocleWorkspaceSync.GetProjectRoot();
                var executed = new List<string>();

                if (snap.NeedsBridgeApply)
                {
                    MonocleBridgeServer.ApplyBridgeSetting(_config.enableLiveBridge);
                    executed.Add(_config.enableLiveBridge ? "Started Live Bridge" : "Stopped Live Bridge");
                }

                if (snap.NeedsStyleSync)
                {
                    MonocleStyleSync.SyncStyleGuide(projectRoot, forceAllTargets: false, silent: false);
                    executed.Add("Synced Style Guide");
                }

                if (snap.NeedsAgentSync && _config.enableAgentIntegration)
                {
                    MonocleAgentSync.SyncAgentEnvironment(projectRoot, forceConfigureCli: false, silent: false);
                    executed.Add("Synced AI Agents & MCP");
                }

                if (snap.NeedsCsprojRegeneration)
                {
                    if (snap.MissingEditablePackageCsprojCount > 0)
                    {
                        MonocleCsprojGeneratorBridge.EnsureEmbeddedAndLocalFlagsEnabled();
                    }
                    MonocleWorkspaceSync.RegenerateProjectFilesAndSync(silent: false);
                    executed.Add("Regenerated .csproj & Synced Workspace");
                }
                else if (snap.NeedsWorkspaceSync)
                {
                    MonocleWorkspaceSync.SyncWorkspace(silent: false, slnPathOverride: null, slnContentOverride: null);
                    executed.Add("Synced Workspace");
                }

                RefreshState(forceReloadConfig: false);
                if (executed.Count > 0)
                {
                    ShowFeedback($"Completed: {string.Join(" • ", executed)}.", HelpBoxMessageType.Info);
                }
            }

            private void ExecuteAction(string actionId)
            {
                string projectRoot = MonocleWorkspaceSync.GetProjectRoot();

                switch (actionId)
                {
                    case MonocleProjectStateInspector.ActionSyncWorkspace:
                        MonocleWorkspaceSync.SyncWorkspaceMenu();
                        RefreshState(forceReloadConfig: false);
                        ShowFeedback("Synced IDE workspace, UPM Vision index, Style Guide, and Agent configs.", HelpBoxMessageType.Info);
                        break;

                    case MonocleProjectStateInspector.ActionOpenWorkspace:
                        MonocleWorkspaceSync.OpenWorkspaceInIdeMenu();
                        ShowFeedback($"Requested opening project workspace in {_snapshot?.ActiveBackendDisplayName ?? "configured IDE"}.", HelpBoxMessageType.Info);
                        break;

                    case MonocleProjectStateInspector.ActionRegenerateCsproj:
                        MonocleWorkspaceSync.RegenerateProjectFilesAndSync(silent: false);
                        RefreshState(forceReloadConfig: false);
                        ShowFeedback("Regenerated C# .csproj / solution files and synced workspace.", HelpBoxMessageType.Info);
                        break;

                    case MonocleProjectStateInspector.ActionFixPackageCsprojFlags:
                        MonocleCsprojGeneratorBridge.EnsureEmbeddedAndLocalFlagsEnabled();
                        MonocleWorkspaceSync.RegenerateProjectFilesAndSync(silent: false);
                        RefreshState(forceReloadConfig: false);
                        ShowFeedback("Enabled Embedded & Local package .csproj generation and regenerated solution.", HelpBoxMessageType.Info);
                        break;

                    case MonocleProjectStateInspector.ActionInstallVsix:
                    case MonocleProjectStateInspector.ActionInstallZedExtension:
                        if (string.Equals(MonocleIdeRouter.CurrentBackend?.Id, "zed", StringComparison.OrdinalIgnoreCase))
                        {
                            MonocleIdeRouter.RequestExtensionInstall();
                            bool ok = MonocleWorkspaceSync.IsMonocleZedExtensionInstalled(out string zedVer);
                            RefreshState(forceReloadConfig: false);
                            ShowFeedback(
                                ok
                                    ? $"Installed companion Zed extension 'monocle-unity' v{zedVer} and enabled monocle-unity-lsp in .zed/settings.json. Run 'zed: reload extensions' (or restart Zed) if Zed is already open."
                                    : "Could not install Zed extension 'monocle-unity' automatically — check the Unity Console for details.",
                                ok ? HelpBoxMessageType.Info : HelpBoxMessageType.Warning);
                        }
                        else
                        {
                            MonocleWorkspaceSync.InstallVsCodeExtensionMenu();
                            RefreshState(forceReloadConfig: false);
                            bool vsixOk = _snapshot == null ||
                                          _snapshot.ExtensionStatus == MonocleExtensionInstallStatus.InstalledUpToDate ||
                                          _snapshot.ExtensionStatus == MonocleExtensionInstallStatus.Unverified;
                            ShowFeedback(
                                vsixOk
                                    ? $"Installed companion extension 'monocle-vscode' v{_snapshot?.ShippedExtensionVersion}. Run 'Developer: Reload Window' in your editor to activate."
                                    : $"Packaged companion VSIX (v{_snapshot?.ShippedExtensionVersion}), but automatic CLI install did not complete — check the Unity Console for details.",
                                vsixOk ? HelpBoxMessageType.Info : HelpBoxMessageType.Warning);
                        }
                        break;

                    case MonocleProjectStateInspector.ActionBroadcastVsix:
                        MonocleWorkspaceSync.InstallVsixPackage(MonocleIdeRouter.CurrentTarget, projectRoot, alsoBroadcastAllEditors: true);
                        RefreshState(forceReloadConfig: false);
                        ShowFeedback("Packaged and installed companion VSIX across all detected VS Code-compatible editors.", HelpBoxMessageType.Info);
                        break;

                    case MonocleProjectStateInspector.ActionRevealZedExtension:
                        string zedExtPath = MonocleWorkspaceSync.RevealZedExtensionBundle(projectRoot);
                        RefreshState(forceReloadConfig: false);
                        ShowFeedback(
                            $"Copied '{zedExtPath}' to clipboard and revealed in Finder/Explorer.",
                            HelpBoxMessageType.Info);
                        break;

                    case MonocleProjectStateInspector.ActionInstallAnalyzers:
                        ShowFeedback("Downloading Microsoft.Unity.Analyzers from NuGet in background...", HelpBoxMessageType.Info);
                        MonocleWorkspaceSync.InstallUnityAnalyzersAsync((ok, verOrErr) =>
                        {
                            _activeView?.RefreshState(forceReloadConfig: false);
                            _activeView?.ShowFeedback(
                                ok
                                    ? $"Installed Microsoft.Unity.Analyzers v{verOrErr} and updated .csproj files."
                                    : $"Failed to install Microsoft.Unity.Analyzers: {verOrErr}",
                                ok ? HelpBoxMessageType.Info : HelpBoxMessageType.Warning);
                        });
                        RefreshState(forceReloadConfig: false);
                        break;

                    case MonocleProjectStateInspector.ActionSyncStyleGuide:
                        MonocleStyleSync.InitializeOrSyncStyleGuideMenu();
                        RefreshState(forceReloadConfig: true);
                        ShowFeedback("Initialized / synced Unity Style Guide, .editorconfig, Monocle.globalconfig, and agent rules.", HelpBoxMessageType.Info);
                        break;

                    case MonocleProjectStateInspector.ActionConfigureAgents:
                        MonocleAgentSync.ConfigureAgentsMenu();
                        RefreshState(forceReloadConfig: false);
                        ShowFeedback("Synced built-in monocle-unity MCP server, agent-context.md, MCP configs, and harvested UPM skills.", HelpBoxMessageType.Info);
                        break;

                    case MonocleProjectStateInspector.ActionRestartBridge:
                        MonocleBridgeServer.RestartBridgeMenu();
                        RefreshState(forceReloadConfig: false);
                        ShowFeedback(
                            MonocleBridgeServer.IsRunning
                                ? $"Live IDE Bridge listening on 127.0.0.1:{MonocleBridgeServer.Port}."
                                : "Live IDE Bridge stopped.",
                            MonocleBridgeServer.IsRunning ? HelpBoxMessageType.Info : HelpBoxMessageType.Warning);
                        break;

                    case MonocleProjectStateInspector.ActionApplyBridge:
                        MonocleBridgeServer.ApplyBridgeSetting(_config.enableLiveBridge);
                        RefreshState(forceReloadConfig: false);
                        ShowFeedback(
                            _config.enableLiveBridge
                                ? $"Started Live IDE Bridge on 127.0.0.1:{MonocleBridgeServer.Port}."
                                : "Stopped Live IDE Bridge.",
                            HelpBoxMessageType.Info);
                        break;

                    case MonocleProjectStateInspector.ActionInstallVstu:
                        MonocleCsprojGeneratorBridge.RequestInstallVisualStudioEditorPackage();
                        RefreshState(forceReloadConfig: false);
                        ShowFeedback("Installing 'com.unity.ide.visualstudio' via Unity Package Manager...", HelpBoxMessageType.Info);
                        break;

                    case MonocleProjectStateInspector.ActionRemoveLegacyVsCode:
                        StartUpmRequest(Client.Remove("com.unity.ide.vscode"), "removing deprecated com.unity.ide.vscode");
                        break;

                    case MonocleProjectStateInspector.ActionInstallPipeline:
                        MonocleAgentSync.RequestInstallUnityPipelinePackage();
                        RefreshState(forceReloadConfig: false);
                        ShowFeedback("Installing 'com.unity.pipeline' via Unity Package Manager...", HelpBoxMessageType.Info);
                        break;

                    case MonocleProjectStateInspector.ActionInstallTestFramework:
                        StartUpmRequest(Client.Add("com.unity.test-framework"), "installing com.unity.test-framework");
                        break;

                    case MonocleProjectStateInspector.ActionOpenExternalTools:
                        SettingsService.OpenUserPreferences("Preferences/External Tools");
                        break;

                    case MonocleProjectStateInspector.ActionDiagnoseIde:
                    {
                        string report = MonocleWorkspaceSync.BuildSolutionAndIdeDiagnosticReport();
                        Debug.Log(report);
                        ShowDiagnosticReport("Solution & IDE Integration Diagnostic Report", report);
                        ShowFeedback("Generated Solution & IDE Diagnostic Report (shown below and logged to Console).", HelpBoxMessageType.Info);
                        break;
                    }

                    case MonocleProjectStateInspector.ActionDiagnoseAgents:
                    {
                        string report = MonocleAgentSync.BuildAgentsDiagnosticReport();
                        Debug.Log(report);
                        ShowDiagnosticReport("AI Agents, MCP, Unity CLI & Safe Mode Diagnostic Report", report);
                        ShowFeedback("Generated AI Agents & Unity CLI Diagnostic Report (shown below and logged to Console).", HelpBoxMessageType.Info);
                        break;
                    }

                    case MonocleProjectStateInspector.ActionOpenAgentContext:
                    {
                        string path = Path.Combine(projectRoot, MonocleAgentSync.AgentContextRelativePath);
                        if (File.Exists(path)) EditorUtility.OpenWithDefaultApp(path);
                        break;
                    }

                    case MonocleProjectStateInspector.ActionOpenEditorConfig:
                    {
                        string path = Path.Combine(projectRoot, ".editorconfig");
                        if (File.Exists(path)) EditorUtility.OpenWithDefaultApp(path);
                        break;
                    }

                    case MonocleProjectStateInspector.ActionOpenAgentsMd:
                    {
                        string path = Path.Combine(projectRoot, "AGENTS.md");
                        if (File.Exists(path)) EditorUtility.OpenWithDefaultApp(path);
                        break;
                    }
                }
            }

            private void ShowDiagnosticReport(string title, string reportText)
            {
                if (_activeTab is SectionTab.State or SectionTab.Settings)
                {
                    _activeTab = SectionTab.Actions;
                    UpdateActiveTabVisibility();
                }

                _diagnosticsTitleLabel.text = title;
                _diagnosticsTextField.SetValueWithoutNotify(reportText ?? string.Empty);
                _diagnosticsBox.style.display = DisplayStyle.Flex;
            }

            private void OpenOrCreateProjectOverrideFile(string relativePath, string initialTemplate)
            {
                string projectRoot = MonocleWorkspaceSync.GetProjectRoot();
                string fullPath = Path.Combine(projectRoot, relativePath);
                if (!File.Exists(fullPath))
                {
                    string dir = Path.GetDirectoryName(fullPath);
                    if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                    File.WriteAllText(fullPath, initialTemplate, new UTF8Encoding(false));
                }
                EditorUtility.OpenWithDefaultApp(fullPath);
                RefreshState(forceReloadConfig: false);
            }

            // -----------------------------------------------------------------
            // Small UI Button Helpers
            // -----------------------------------------------------------------

            private static Button CreateActionButton(string text, string tooltip, Action onClick, bool isPrimary = false)
            {
                var btn = new Button(onClick)
                {
                    text = text,
                    tooltip = tooltip
                };
                btn.AddToClassList("monocle-btn");
                if (isPrimary)
                {
                    btn.AddToClassList("monocle-btn--primary");
                }
                return btn;
            }

            private static Button CreateSmallButton(string text, string tooltip, Action onClick)
            {
                var btn = new Button(onClick)
                {
                    text = text,
                    tooltip = tooltip
                };
                btn.AddToClassList("monocle-btn--small");
                return btn;
            }

            private static Button CreateInlineButton(string text, string tooltip, Action onClick)
            {
                var btn = new Button(onClick)
                {
                    text = text,
                    tooltip = tooltip
                };
                btn.AddToClassList("monocle-btn--inline");
                return btn;
            }

            private static Button CreateGridButton(string text, Action onClick, bool isLastInRow = false)
            {
                var btn = new Button(onClick) { text = text };
                btn.AddToClassList("monocle-action-grid-btn");
                if (isLastInRow)
                {
                    btn.style.marginRight = 0;
                }
                return btn;
            }
        }
    }
}
