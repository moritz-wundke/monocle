using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.CompilerServices;
using System.Security.Cryptography;
using System.Text;
using UnityEditor;
using UnityEditor.PackageManager;
using UnityEngine;

namespace MoritzWundke.Monocle.Editor
{
    public enum MonocleHealthLevel
    {
        Ready = 0,
        Info = 1,
        NeedsAction = 2,
        Error = 3
    }

    public enum MonocleExtensionInstallStatus
    {
        NotApplicable = 0,
        InstalledUpToDate = 1,
        UpdateAvailable = 2,
        NotInstalled = 3,
        Unverified = 4
    }

    public sealed class MonocleComponentStatus
    {
        public string Id { get; }
        public string Title { get; }
        public string Summary { get; }
        public string Detail { get; }
        public MonocleHealthLevel Health { get; }
        public string PrimaryActionId { get; }
        public string PrimaryActionLabel { get; }
        public string SecondaryActionId { get; }
        public string SecondaryActionLabel { get; }

        public MonocleComponentStatus(
            string id,
            string title,
            string summary,
            string detail,
            MonocleHealthLevel health,
            string primaryActionId = null,
            string primaryActionLabel = null,
            string secondaryActionId = null,
            string secondaryActionLabel = null)
        {
            Id = id ?? string.Empty;
            Title = title ?? string.Empty;
            Summary = summary ?? string.Empty;
            Detail = detail ?? string.Empty;
            Health = health;
            PrimaryActionId = primaryActionId;
            PrimaryActionLabel = primaryActionLabel;
            SecondaryActionId = secondaryActionId;
            SecondaryActionLabel = secondaryActionLabel;
        }
    }

    public sealed class MonoclePendingAction
    {
        public string ActionId { get; }
        public string Title { get; }
        public string Reason { get; }
        public string ButtonLabel { get; }
        public MonocleHealthLevel Severity { get; }

        public MonoclePendingAction(
            string actionId,
            string title,
            string reason,
            string buttonLabel,
            MonocleHealthLevel severity)
        {
            ActionId = actionId ?? string.Empty;
            Title = title ?? string.Empty;
            Reason = reason ?? string.Empty;
            ButtonLabel = buttonLabel ?? string.Empty;
            Severity = severity;
        }
    }

    internal sealed class MonoclePackageDescriptor
    {
        public string Name;
        public string DisplayName;
        public string Version;
        public PackageSource Source;
        public string ResolvedPath;
        public bool IsDirectDependency;
        public bool IsModule;
    }

    internal sealed class MonocleInspectionOptions
    {
        public string ProjectRoot;
        public MonocleWorkspaceSync.SyncConfig Config;
        public MonocleEditorTarget Target;
        public IMonocleIdeBackend ActiveBackend;
        public IReadOnlyList<MonoclePackageDescriptor> Packages;
        public string UnityVersion;
        public bool IsCompiling;
        public bool ScriptCompilationFailed;
        public bool BridgeRunning;
        public int BridgePort;
        public int BridgeConnectedClients;
        public bool HasLiveTestProvider;
        public string UserHomeDirectory;
        public string ShippedExtensionVersion;
        public string MonocleExtensionSourceDir;
        public string NodeBinaryPath;
        public bool OverrideNodeBinaryPath;
        public string UnityCliBinaryPath;
        public string UnityCliVersion;
        public bool OverrideUnityCli;
        public string RigorBinaryPath;
        public bool OverrideRigorBinaryPath;
        public int CsprojGenerationFlagsMask = -1;
    }

    public sealed class MonocleProjectStateSnapshot
    {
        public string ProjectRoot { get; internal set; } = string.Empty;
        public string ProjectName { get; internal set; } = string.Empty;
        public string UnityVersion { get; internal set; } = string.Empty;
        public string MonoclePackageVersion { get; internal set; } = "0.9.0";
        public bool ConfigFileExists { get; internal set; }

        public bool IsIdeEnabled { get; internal set; }
        public string ActiveBackendId { get; internal set; } = string.Empty;
        public string ActiveBackendDisplayName { get; internal set; } = string.Empty;
        public string ActiveBackendAssembly { get; internal set; } = string.Empty;
        public MonocleIdeCapabilities ActiveCapabilities { get; internal set; }
        public string ConfiguredEditorDisplay { get; internal set; } = string.Empty;
        public string ResolvedEditorCliPath { get; internal set; }

        public string SolutionFileName { get; internal set; } = string.Empty;
        public bool SolutionExists { get; internal set; }
        public int MissingEditablePackageCsprojCount { get; internal set; }
        public IReadOnlyList<string> MissingEditablePackagesInSolution { get; internal set; } = Array.Empty<string>();
        public string VstuPackageVersion { get; internal set; }
        public string LegacyVsCodePackageVersion { get; internal set; }
        public string TestFrameworkVersion { get; internal set; }
        public string PipelinePackageVersion { get; internal set; }
        public bool IsCompiling { get; internal set; }
        public bool ScriptCompilationFailed { get; internal set; }

        public bool UpmIndexExists { get; internal set; }
        public int TotalUpmPackages { get; internal set; }
        public int EditableUpmPackages { get; internal set; }
        public int ReadOnlyUpmPackages { get; internal set; }
        public int TotalAssemblies { get; internal set; }
        public int RegisteredGitRepoCount { get; internal set; }
        public bool IdeWorkspaceArtifactExists { get; internal set; }
        public string IdeWorkspaceArtifactSummary { get; internal set; } = string.Empty;

        public MonocleExtensionInstallStatus ExtensionStatus { get; internal set; }
        public string ShippedExtensionVersion { get; internal set; } = "0.9.0";
        public string InstalledExtensionVersion { get; internal set; }
        public string ProbedExtensionsDirectory { get; internal set; }

        public bool AnalyzersInstalled { get; internal set; }
        public string InstalledAnalyzersVersion { get; internal set; }

        public bool BridgeRunning { get; internal set; }
        public int BridgePort { get; internal set; }
        public int BridgeConnectedClients { get; internal set; }

        public bool StyleGuideActive { get; internal set; }
        public string StyleGuideActivationReason { get; internal set; } = "disabled";
        public string StyleGuidePreset { get; internal set; } = "unity-modern";
        public int DiscoveredStylePackCount { get; internal set; }
        public IReadOnlyList<string> DiscoveredStylePackLabels { get; internal set; } = Array.Empty<string>();
        public string RigorBinaryPath { get; internal set; }

        public bool AgentIntegrationEnabled { get; internal set; }
        public bool McpServerSynced { get; internal set; }
        public int WiredMcpConfigCount { get; internal set; }
        public IReadOnlyList<string> WiredMcpConfigs { get; internal set; } = Array.Empty<string>();
        public int HarvestedSkillCount { get; internal set; }
        public IReadOnlyList<string> HarvestedSkills { get; internal set; } = Array.Empty<string>();
        public string NodeBinaryPath { get; internal set; }
        public string UnityCliBinaryPath { get; internal set; }
        public string UnityCliVersion { get; internal set; }

        public bool NeedsWorkspaceSync { get; internal set; }
        public bool NeedsCsprojRegeneration { get; internal set; }
        public bool NeedsStyleSync { get; internal set; }
        public bool NeedsAgentSync { get; internal set; }
        public bool NeedsExtensionInstallOrUpdate { get; internal set; }
        public bool NeedsAnalyzerInstall { get; internal set; }
        public bool NeedsBridgeApply { get; internal set; }

        public MonocleHealthLevel OverallHealth { get; internal set; }
        public string OverallHeadline { get; internal set; } = string.Empty;
        public IReadOnlyList<MonocleComponentStatus> Components { get; internal set; } = Array.Empty<MonocleComponentStatus>();
        public IReadOnlyList<MonoclePendingAction> PendingActions { get; internal set; } = Array.Empty<MonoclePendingAction>();
    }

    /// <summary>
    /// Evaluates the live and on-disk state of a Monocle-enabled Unity project:
    /// what tools, packages, extensions, and artifacts are installed, whether versions match,
    /// and which sync or regeneration actions need to re-run after settings or project changes.
    /// </summary>
    public static class MonocleProjectStateInspector
    {
        public const string ActionSyncWorkspace = "sync-workspace";
        public const string ActionOpenWorkspace = "open-workspace";
        public const string ActionRegenerateCsproj = "regenerate-csproj";
        public const string ActionFixPackageCsprojFlags = "fix-package-csproj-flags";
        public const string ActionInstallVsix = "install-vsix";
        public const string ActionBroadcastVsix = "broadcast-vsix";
        public const string ActionInstallZedExtension = "install-zed-extension";
        public const string ActionRevealZedExtension = "reveal-zed-extension";
        public const string ActionInstallAnalyzers = "install-analyzers";
        public const string ActionSyncStyleGuide = "sync-style-guide";
        public const string ActionConfigureAgents = "configure-agents";
        public const string ActionRestartBridge = "restart-bridge";
        public const string ActionApplyBridge = "apply-bridge";
        public const string ActionInstallVstu = "install-vstu";
        public const string ActionRemoveLegacyVsCode = "remove-legacy-vscode";
        public const string ActionInstallPipeline = "install-pipeline";
        public const string ActionInstallTestFramework = "install-test-framework";
        public const string ActionOpenExternalTools = "open-external-tools";
        public const string ActionDiagnoseIde = "diagnose-ide";
        public const string ActionDiagnoseAgents = "diagnose-agents";
        public const string ActionOpenAgentContext = "open-agent-context";
        public const string ActionOpenEditorConfig = "open-editorconfig";
        public const string ActionOpenAgentsMd = "open-agents-md";

        public static MonocleProjectStateSnapshot InspectLiveProject() =>
            InspectLiveProject(inMemoryConfig: null);

        internal static MonocleProjectStateSnapshot InspectLiveProject(MonocleWorkspaceSync.SyncConfig inMemoryConfig)
        {
            MonocleIdeRouter.RefreshActiveIde(triggerSync: false);
            string projectRoot = MonocleWorkspaceSync.GetProjectRoot();
            MonocleWorkspaceSync.SyncConfig config = inMemoryConfig != null
                ? MonocleWorkspaceSync.EnsureConfigDefaults(inMemoryConfig)
                : MonocleWorkspaceSync.LoadOrCreateConfig(projectRoot, createIfMissing: false);

            var descriptors = new List<MonoclePackageDescriptor>();
            try
            {
                UnityEditor.PackageManager.PackageInfo[] pkgs = GetRegisteredPackagesECall();
                if (pkgs != null)
                {
                    foreach (UnityEditor.PackageManager.PackageInfo p in pkgs)
                    {
                        if (p == null) continue;
                        bool isMod = string.Equals(p.type, "module", StringComparison.OrdinalIgnoreCase) ||
                                     (p.name != null && p.name.StartsWith("com.unity.modules.", StringComparison.OrdinalIgnoreCase));
                        descriptors.Add(new MonoclePackageDescriptor
                        {
                            Name = p.name ?? string.Empty,
                            DisplayName = !string.IsNullOrWhiteSpace(p.displayName) ? p.displayName : (p.name ?? string.Empty),
                            Version = p.version ?? string.Empty,
                            Source = p.source,
                            ResolvedPath = p.resolvedPath ?? string.Empty,
                            IsDirectDependency = p.isDirectDependency,
                            IsModule = isMod
                        });
                    }
                }
            }
            catch
            {
                // Standalone test fallback
            }

            string cliPath = MonocleAgentSync.PeekUnityCliStatus(out string cliVer, out _);
            int flagsMask = -1;
            try
            {
                flagsMask = (int)MonocleCsprojGeneratorBridge.ReadCurrentFlags();
            }
            catch
            {
                // Ignore EditorPrefs ECall unavailability outside Unity Editor
            }

            var options = new MonocleInspectionOptions
            {
                ProjectRoot = projectRoot,
                Config = config,
                Target = MonocleIdeRouter.CurrentTarget,
                ActiveBackend = MonocleIdeRouter.CurrentBackend ?? DormantIdeBackend.Instance,
                Packages = descriptors,
                UnityVersion = SafeGetUnityVersion(),
                IsCompiling = SafeGetIsCompiling(),
                ScriptCompilationFailed = SafeGetScriptCompilationFailed(),
                BridgeRunning = MonocleBridgeServer.IsRunning,
                BridgePort = MonocleBridgeServer.Port,
                BridgeConnectedClients = MonocleBridgeServer.ConnectedClientCount,
                HasLiveTestProvider = MonocleBridgeServer.TestProvider != null,
                UserHomeDirectory = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                ShippedExtensionVersion = MonocleWorkspaceSync.GetShippedExtensionVersion(projectRoot),
                MonocleExtensionSourceDir = SafeResolveExtensionSourceDir(projectRoot),
                UnityCliBinaryPath = cliPath,
                UnityCliVersion = cliVer,
                OverrideUnityCli = true,
                CsprojGenerationFlagsMask = flagsMask
            };

            return Inspect(options);
        }

        internal static MonocleProjectStateSnapshot Inspect(MonocleInspectionOptions opts)
        {
            string projectRoot = MonocleWorkspaceSync.NormalizePath(opts.ProjectRoot);
            string projectName = Path.GetFileName(projectRoot);
            MonocleWorkspaceSync.SyncConfig config = MonocleWorkspaceSync.EnsureConfigDefaults(opts.Config);
            IMonocleIdeBackend backend = opts.ActiveBackend ?? DormantIdeBackend.Instance;
            MonocleEditorTarget target = opts.Target;
            bool isIdeEnabled = backend != DormantIdeBackend.Instance && backend.Capabilities != MonocleIdeCapabilities.None;

            string shippedVer = !string.IsNullOrWhiteSpace(opts.ShippedExtensionVersion)
                ? opts.ShippedExtensionVersion.Trim()
                : "0.9.0";

            IReadOnlyList<MonoclePackageDescriptor> packages = opts.Packages ?? Array.Empty<MonoclePackageDescriptor>();
            MonoclePackageDescriptor monoclePkg = packages.FirstOrDefault(p => p.Name == "com.moritzwundke.monocle");
            MonoclePackageDescriptor vstuPkg = packages.FirstOrDefault(p => p.Name == "com.unity.ide.visualstudio");
            MonoclePackageDescriptor legacyVsCodePkg = packages.FirstOrDefault(p => p.Name == "com.unity.ide.vscode");
            MonoclePackageDescriptor testFrameworkPkg = packages.FirstOrDefault(p => p.Name == "com.unity.test-framework");
            MonoclePackageDescriptor pipelinePkg = packages.FirstOrDefault(p => p.Name == "com.unity.pipeline");

            var snapshot = new MonocleProjectStateSnapshot
            {
                ProjectRoot = projectRoot,
                ProjectName = projectName,
                UnityVersion = opts.UnityVersion ?? string.Empty,
                MonoclePackageVersion = monoclePkg != null && !string.IsNullOrWhiteSpace(monoclePkg.Version)
                    ? monoclePkg.Version
                    : shippedVer,
                ConfigFileExists = File.Exists(Path.Combine(projectRoot, MonocleWorkspaceSync.ConfigRelativePath)),
                IsIdeEnabled = isIdeEnabled,
                ActiveBackendId = backend.Id ?? "dormant",
                ActiveBackendDisplayName = backend.DisplayName ?? "Dormant",
                ActiveBackendAssembly = backend.GetType().Assembly.GetName().Name ?? string.Empty,
                ActiveCapabilities = backend.Capabilities,
                ConfiguredEditorDisplay = target.IsEmpty
                    ? "Open by file extension (Unity Internal)"
                    : $"{Path.GetFileName(target.RawInstallationPath)} ({target.RawInstallationPath})",
                ResolvedEditorCliPath = ResolveActiveEditorCli(target, backend),
                VstuPackageVersion = vstuPkg?.Version,
                LegacyVsCodePackageVersion = legacyVsCodePkg?.Version,
                TestFrameworkVersion = testFrameworkPkg?.Version,
                PipelinePackageVersion = pipelinePkg?.Version,
                IsCompiling = opts.IsCompiling,
                ScriptCompilationFailed = opts.ScriptCompilationFailed,
                ShippedExtensionVersion = shippedVer,
                BridgeRunning = opts.BridgeRunning,
                BridgePort = opts.BridgePort,
                BridgeConnectedClients = opts.BridgeConnectedClients,
                AgentIntegrationEnabled = config.enableAgentIntegration
            };

            string syncStatePath = Path.Combine(projectRoot, MonocleWorkspaceSync.SyncStateRelativePath);
            Dictionary<string, object> syncState = MonocleWorkspaceSync.LoadExistingJsonObject(syncStatePath, backupOnParseError: false);

            var components = new List<MonocleComponentStatus>();
            var pendingActions = new List<MonoclePendingAction>();

            // -----------------------------------------------------------------
            // 1. Active External Editor & Monocle IDE Module
            // -----------------------------------------------------------------
            if (!isIdeEnabled)
            {
                components.Add(new MonocleComponentStatus(
                    "ide-backend",
                    "External Editor & IDE Module",
                    $"Paused (Dormant) — {snapshot.ConfiguredEditorDisplay}",
                    "Select VS Code, RSCode, Cursor, Antigravity, Windsurf, GrokCode, VSCodium, Zed, or a custom Monocle IDE plugin in External Tools to activate.",
                    MonocleHealthLevel.Info,
                    ActionOpenExternalTools,
                    "External Tools..."));
            }
            else
            {
                string cliDetail = !string.IsNullOrEmpty(snapshot.ResolvedEditorCliPath)
                    ? $"CLI: {snapshot.ResolvedEditorCliPath} • Module: {snapshot.ActiveBackendId} ({snapshot.ActiveBackendAssembly})"
                    : $"CLI launcher not auto-resolved for '{target.RawInstallationPath}' • Module: {snapshot.ActiveBackendId}";
                components.Add(new MonocleComponentStatus(
                    "ide-backend",
                    "External Editor & IDE Module",
                    $"Active — {snapshot.ActiveBackendDisplayName}",
                    cliDetail,
                    MonocleHealthLevel.Ready,
                    (backend.Capabilities & MonocleIdeCapabilities.MultiRootCliOpen) != 0 ? ActionOpenWorkspace : ActionOpenExternalTools,
                    (backend.Capabilities & MonocleIdeCapabilities.MultiRootCliOpen) != 0 ? "Open in IDE" : "External Tools...",
                    ActionOpenExternalTools,
                    "External Tools..."));
            }

            // -----------------------------------------------------------------
            // 2. Companion IDE Extension (.vsix)
            // -----------------------------------------------------------------
            if (!isIdeEnabled || (backend.Capabilities & MonocleIdeCapabilities.VsixExtension) == 0)
            {
                snapshot.ExtensionStatus = MonocleExtensionInstallStatus.NotApplicable;
                if (isIdeEnabled && string.Equals(backend.Id, "zed", StringComparison.OrdinalIgnoreCase))
                {
                    bool zedExtInstalled = MonocleWorkspaceSync.IsMonocleZedExtensionInstalled(
                        out string zedExtVer,
                        opts.UserHomeDirectory);
                    snapshot.InstalledExtensionVersion = zedExtVer;
                    bool zedUpdateAvailable = zedExtInstalled &&
                                              !string.IsNullOrEmpty(shippedVer) &&
                                              !string.IsNullOrEmpty(zedExtVer) &&
                                              CompareSemVer(zedExtVer, shippedVer) < 0;
                    components.Add(zedExtInstalled
                        ? new MonocleComponentStatus(
                            "ide-extension",
                            "Companion Zed Extension (monocle-unity)",
                            zedUpdateAvailable
                                ? $"Update Available (v{zedExtVer} → v{shippedVer})"
                                : $"Installed (v{zedExtVer} — monocle-unity-lsp & Snippets Active)",
                            "Inline NUnit test Code Actions, .asmdef GUID inlay hints, YAML usages, .meta rename sync & Unity snippets enabled.",
                            MonocleHealthLevel.Ready,
                            ActionInstallZedExtension,
                            zedUpdateAvailable ? $"Update (v{shippedVer})" : "Reinstall / Update",
                            ActionRevealZedExtension,
                            "Reveal Source")
                        : new MonocleComponentStatus(
                            "ide-extension",
                            "Companion Zed Extension (monocle-unity)",
                            "Optional One-Click Extension Ready (Zero Rust Required)",
                            "13 [Monocle] tasks, JSON schemas & MCP work natively; click 'Install Zed Extension' to install the prebuilt monocle-unity Wasm extension directly into Zed (inline test Code Actions, .asmdef GUID inlay hints, YAML usages, .meta rename sync & snippets).",
                            MonocleHealthLevel.Ready,
                            ActionInstallZedExtension,
                            "Install Zed Extension",
                            ActionRevealZedExtension,
                            "Reveal Source"));
                }
                else if (isIdeEnabled)
                {
                    components.Add(new MonocleComponentStatus(
                        "ide-extension",
                        "Companion IDE Extension",
                        $"Not Required ({snapshot.ActiveBackendDisplayName} uses native project configs)",
                        "VSIX extension applies only to VS Code-compatible editors and RSCode.",
                        MonocleHealthLevel.Ready));
                }
            }
            else
            {
                string home = !string.IsNullOrEmpty(opts.UserHomeDirectory)
                    ? opts.UserHomeDirectory
                    : Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
                snapshot.ExtensionStatus = DetectInstalledVsixStatus(
                    target,
                    home,
                    shippedVer,
                    out string installedExtVer,
                    out string probedExtDir);
                snapshot.InstalledExtensionVersion = installedExtVer;
                snapshot.ProbedExtensionsDirectory = probedExtDir;

                switch (snapshot.ExtensionStatus)
                {
                    case MonocleExtensionInstallStatus.InstalledUpToDate:
                        components.Add(new MonocleComponentStatus(
                            "ide-extension",
                            "Companion IDE Extension (.vsix)",
                            $"Installed & Up to Date (v{installedExtVer})",
                            !string.IsNullOrEmpty(probedExtDir) ? $"Detected in {probedExtDir}" : "monocle-vscode",
                            MonocleHealthLevel.Ready,
                            ActionInstallVsix,
                            "Reinstall",
                            ActionBroadcastVsix,
                            "All IDEs"));
                        break;

                    case MonocleExtensionInstallStatus.UpdateAvailable:
                        snapshot.NeedsExtensionInstallOrUpdate = true;
                        pendingActions.Add(new MonoclePendingAction(
                            ActionInstallVsix,
                            "Companion IDE Extension Update Needed",
                            $"Installed monocle-vscode is v{installedExtVer}, while this package ships v{shippedVer}.",
                            $"Update Extension (v{shippedVer})",
                            MonocleHealthLevel.NeedsAction));
                        components.Add(new MonocleComponentStatus(
                            "ide-extension",
                            "Companion IDE Extension (.vsix)",
                            $"Update Needed (v{installedExtVer} → v{shippedVer})",
                            !string.IsNullOrEmpty(probedExtDir) ? $"Outdated version in {probedExtDir}" : "Outdated companion extension",
                            MonocleHealthLevel.NeedsAction,
                            ActionInstallVsix,
                            $"Update to v{shippedVer}",
                            ActionBroadcastVsix,
                            "All IDEs"));
                        break;

                    case MonocleExtensionInstallStatus.NotInstalled:
                        snapshot.NeedsExtensionInstallOrUpdate = true;
                        pendingActions.Add(new MonoclePendingAction(
                            ActionInstallVsix,
                            "Install Companion IDE Extension",
                            $"monocle-vscode (v{shippedVer}) was not found in '{probedExtDir}'.",
                            $"Install Extension (v{shippedVer})",
                            MonocleHealthLevel.NeedsAction));
                        components.Add(new MonocleComponentStatus(
                            "ide-extension",
                            "Companion IDE Extension (.vsix)",
                            $"Not Installed (package ships v{shippedVer})",
                            !string.IsNullOrEmpty(probedExtDir) ? $"Not found in {probedExtDir}" : "Run installer to package & install monocle-vscode",
                            MonocleHealthLevel.NeedsAction,
                            ActionInstallVsix,
                            $"Install v{shippedVer}",
                            ActionBroadcastVsix,
                            "All IDEs"));
                        break;

                    default:
                        components.Add(new MonocleComponentStatus(
                            "ide-extension",
                            "Companion IDE Extension (.vsix)",
                            $"Unverified (package ships v{shippedVer})",
                            "Custom editor profile or extensions directory not at default location — click Install / Update to ensure latest VSIX.",
                            MonocleHealthLevel.Info,
                            ActionInstallVsix,
                            $"Install / Update v{shippedVer}",
                            ActionBroadcastVsix,
                            "All IDEs"));
                        break;
                }
            }

            // -----------------------------------------------------------------
            // 3. UPM Style Packs & Style Guide Active Calculation (needed for .csproj & Style checks)
            // -----------------------------------------------------------------
            List<DiscoveredPackSummary> stylePacks = DiscoverStylePackSummaries(packages, config.styleGuide);
            bool styleActive = config.styleGuide.enabled ||
                               (config.styleGuide.autoActivateOnStylePack &&
                                config.styleGuide.discoverFromUpmPackages &&
                                stylePacks.Count > 0);
            snapshot.StyleGuideActive = styleActive;
            snapshot.StyleGuideActivationReason = config.styleGuide.enabled
                ? "monocle-config"
                : (styleActive ? "upm-style-pack" : "disabled");
            snapshot.StyleGuidePreset = MonocleStyleSync.NormalizePreset(config.styleGuide.preset);
            snapshot.DiscoveredStylePackCount = stylePacks.Count;
            snapshot.DiscoveredStylePackLabels = stylePacks.Select(p => $"{p.Id} ({p.PackageName})").ToList();

            // -----------------------------------------------------------------
            // 4. Roslyn Analyzers (Microsoft.Unity.Analyzers.dll)
            // -----------------------------------------------------------------
            string analyzerDllFull = Path.Combine(projectRoot, MonocleWorkspaceSync.AnalyzerDllRelativePath);
            snapshot.AnalyzersInstalled = File.Exists(analyzerDllFull);
            snapshot.InstalledAnalyzersVersion = snapshot.AnalyzersInstalled
                ? MonocleWorkspaceSync.GetInstalledAnalyzerVersion(projectRoot)
                : null;

            bool analyzersWanted = config.enableUnityRoslynAnalyzers ||
                                   (styleActive && config.styleGuide.roslyn.bundleUnityAnalyzers);

            if (snapshot.AnalyzersInstalled)
            {
                string verLabel = !string.IsNullOrEmpty(snapshot.InstalledAnalyzersVersion) &&
                                  snapshot.InstalledAnalyzersVersion != "installed"
                    ? $"v{snapshot.InstalledAnalyzersVersion}"
                    : "Installed";
                components.Add(new MonocleComponentStatus(
                    "roslyn-analyzers",
                    "Unity Roslyn Analyzers",
                    $"Installed ({verLabel})",
                    $"{MonocleWorkspaceSync.AnalyzerDllRelativePath} • Injected into editable .csproj: {(analyzersWanted ? "Yes" : "Disabled in settings")}",
                    MonocleHealthLevel.Ready,
                    ActionInstallAnalyzers,
                    "Check / Update"));
            }
            else if (analyzersWanted && isIdeEnabled)
            {
                snapshot.NeedsAnalyzerInstall = true;
                pendingActions.Add(new MonoclePendingAction(
                    ActionInstallAnalyzers,
                    "Install Microsoft.Unity.Analyzers",
                    "Unity Roslyn Analyzers are enabled in settings, but Microsoft.Unity.Analyzers.dll is not downloaded yet.",
                    "Install Analyzers",
                    MonocleHealthLevel.NeedsAction));
                components.Add(new MonocleComponentStatus(
                    "roslyn-analyzers",
                    "Unity Roslyn Analyzers",
                    "Not Installed (Enabled in Settings)",
                    "Download Microsoft.Unity.Analyzers from NuGet into Library/Monocle/Analyzers/ for UNT* diagnostics.",
                    MonocleHealthLevel.NeedsAction,
                    ActionInstallAnalyzers,
                    "Install Analyzers"));
            }
            else
            {
                components.Add(new MonocleComponentStatus(
                    "roslyn-analyzers",
                    "Unity Roslyn Analyzers",
                    "Not Installed (Disabled)",
                    "Enable 'Inject Microsoft.Unity.Analyzers' below or click Install to bundle UNT* analyzers.",
                    MonocleHealthLevel.Info,
                    ActionInstallAnalyzers,
                    "Install Analyzers"));
            }

            // -----------------------------------------------------------------
            // 5. Solution (.slnx / .sln), .csproj Coverage & Unity IDE Packages
            // -----------------------------------------------------------------
            string slnPath = MonocleWorkspaceSync.ResolveSolutionFilePath(projectRoot);
            snapshot.SolutionFileName = Path.GetFileName(slnPath);
            snapshot.SolutionExists = File.Exists(slnPath);

            var missingInSln = new List<string>();
            if (snapshot.SolutionExists)
            {
                string slnText = File.ReadAllText(slnPath, Encoding.UTF8);
                string packageCacheRoot = MonocleWorkspaceSync.NormalizePath(Path.Combine(projectRoot, "Library", "PackageCache"));

                foreach (MonoclePackageDescriptor pkg in packages)
                {
                    if (pkg.Source != PackageSource.Local && pkg.Source != PackageSource.Embedded) continue;
                    if (string.IsNullOrEmpty(pkg.ResolvedPath) || !Directory.Exists(pkg.ResolvedPath)) continue;
                    string normPkgPath = MonocleWorkspaceSync.NormalizePath(pkg.ResolvedPath);
                    if (MonocleWorkspaceSync.IsSubPathOf(normPkgPath, packageCacheRoot)) continue;
                    if (MonocleWorkspaceSync.IsPackageExcluded(pkg.Name, config.excludedPackages)) continue;

                    string[] asmdefs = MonocleWorkspaceSync.EnumerateActiveAsmdefFiles(normPkgPath).ToArray();
                    if (asmdefs.Length == 0) continue;

                    bool anyFound = asmdefs.Any(a => MonocleWorkspaceSync.IsAsmdefInSolution(a, slnText));
                    if (!anyFound)
                    {
                        missingInSln.Add(pkg.Name);
                    }
                }
            }

            snapshot.MissingEditablePackageCsprojCount = missingInSln.Count;
            snapshot.MissingEditablePackagesInSolution = missingInSln;

            if (packages.Count > 0 && vstuPkg == null && isIdeEnabled)
            {
                pendingActions.Add(new MonoclePendingAction(
                    ActionInstallVstu,
                    "Install Visual Studio Editor Package",
                    "'com.unity.ide.visualstudio' is missing — Unity requires it to generate modern SDK-style .csproj and .sln/.slnx files for Roslyn.",
                    "Install com.unity.ide.visualstudio",
                    MonocleHealthLevel.Error));
                components.Add(new MonocleComponentStatus(
                    "solution-csproj",
                    "C# Solution & Visual Studio Editor",
                    "Missing 'com.unity.ide.visualstudio'",
                    "Required for SDK-style .csproj generation across VS Code forks, RSCode, Zed, and Roslyn LSP.",
                    MonocleHealthLevel.Error,
                    ActionInstallVstu,
                    "Install Package"));
            }
            else
            {
                string csprojDriftReason = null;
                if (isIdeEnabled)
                {
                    if (!snapshot.SolutionExists)
                    {
                        csprojDriftReason = $"Solution file '{snapshot.SolutionFileName}' has not been generated yet.";
                    }
                    else if (missingInSln.Count > 0)
                    {
                        csprojDriftReason = $"{missingInSln.Count} editable UPM package(s) ({string.Join(", ", missingInSln.Take(3))}) have .asmdef files missing from '{snapshot.SolutionFileName}'.";
                    }
                    else
                    {
                        csprojDriftReason = DetectCsprojInjectionDrift(projectRoot, config, styleActive, snapshot.AnalyzersInstalled, syncState);
                    }
                }

                if (!string.IsNullOrEmpty(csprojDriftReason))
                {
                    snapshot.NeedsCsprojRegeneration = true;
                    string actionId = missingInSln.Count > 0 ? ActionFixPackageCsprojFlags : ActionRegenerateCsproj;
                    string actionBtn = missingInSln.Count > 0 ? "Enable Package .csproj & Regenerate" : "Regenerate .csproj & Sync";
                    MonocleHealthLevel sev = !snapshot.SolutionExists ? MonocleHealthLevel.Error : MonocleHealthLevel.NeedsAction;

                    pendingActions.Add(new MonoclePendingAction(
                        actionId,
                        "C# Solution / .csproj Regeneration Needed",
                        csprojDriftReason,
                        actionBtn,
                        sev));

                    string vstuNote = vstuPkg != null ? $"com.unity.ide.visualstudio v{vstuPkg.Version} • " : string.Empty;
                    components.Add(new MonocleComponentStatus(
                        "solution-csproj",
                        "C# Solution & .csproj Files",
                        !snapshot.SolutionExists ? $"Missing '{snapshot.SolutionFileName}'" : "Needs .csproj Regeneration",
                        vstuNote + csprojDriftReason,
                        sev,
                        actionId,
                        missingInSln.Count > 0 ? "Fix & Regenerate" : "Regenerate .csproj"));
                }
                else
                {
                    string vstuLabel = vstuPkg != null ? $"com.unity.ide.visualstudio v{vstuPkg.Version}" : "Project Generator Ready";
                    string flagsInfo = BuildCsprojFlagsSummary(opts.CsprojGenerationFlagsMask);
                    components.Add(new MonocleComponentStatus(
                        "solution-csproj",
                        "C# Solution & .csproj Files",
                        snapshot.SolutionExists ? $"Synced ({snapshot.SolutionFileName})" : "Paused",
                        $"{vstuLabel}{flagsInfo}",
                        snapshot.SolutionExists ? MonocleHealthLevel.Ready : MonocleHealthLevel.Info,
                        ActionRegenerateCsproj,
                        "Regenerate .csproj"));
                }
            }

            if (legacyVsCodePkg != null)
            {
                pendingActions.Add(new MonoclePendingAction(
                    ActionRemoveLegacyVsCode,
                    "Remove Deprecated 'com.unity.ide.vscode'",
                    $"Legacy 'com.unity.ide.vscode' v{legacyVsCodePkg.Version} is deprecated and conflicts with modern SDK-style .csproj generation.",
                    "Remove Legacy Package",
                    MonocleHealthLevel.NeedsAction));
                components.Add(new MonocleComponentStatus(
                    "legacy-vscode-pkg",
                    "Deprecated VS Code Package Check",
                    $"Warning — com.unity.ide.vscode v{legacyVsCodePkg.Version} Installed",
                    "Remove 'com.unity.ide.vscode' and keep 'com.unity.ide.visualstudio' (2.0.20+).",
                    MonocleHealthLevel.NeedsAction,
                    ActionRemoveLegacyVsCode,
                    "Remove Package"));
            }

            // Script compilation health
            if (snapshot.ScriptCompilationFailed)
            {
                components.Add(new MonocleComponentStatus(
                    "compilation-health",
                    "Script Compilation Health",
                    "Compile Errors Present (Safe Mode Risk)",
                    "Resolve C# compiler errors in Unity Console so Domain Reload, Test Runner, and Pipeline stay healthy.",
                    MonocleHealthLevel.Error));
            }
            else if (snapshot.IsCompiling)
            {
                components.Add(new MonocleComponentStatus(
                    "compilation-health",
                    "Script Compilation Health",
                    "Compiling C# Scripts...",
                    "Unity is currently compiling project assemblies.",
                    MonocleHealthLevel.Info));
            }

            // -----------------------------------------------------------------
            // 6. Workspace & UPM Vision Index (upm-packages.json + .code-workspace / .zed / .nvim.lua)
            // -----------------------------------------------------------------
            string upmIndexPath = Path.Combine(projectRoot, MonocleWorkspaceSync.UpmIndexRelativePath);
            snapshot.UpmIndexExists = File.Exists(upmIndexPath);
            PopulateUpmAndPackageCounts(projectRoot, upmIndexPath, packages, snapshot);

            InspectIdeWorkspaceArtifacts(
                projectRoot,
                projectName,
                backend,
                config,
                out bool ideArtifactExists,
                out string ideArtifactSummary,
                out string missingIdeArtifactReason);
            snapshot.IdeWorkspaceArtifactExists = ideArtifactExists;
            snapshot.IdeWorkspaceArtifactSummary = ideArtifactSummary;

            if (isIdeEnabled && (backend.Capabilities & MonocleIdeCapabilities.WorkspaceSync) != 0)
            {
                string wsDriftReason = DetectWorkspaceSyncDrift(
                    projectRoot,
                    config,
                    backend.Id,
                    snapshot.UpmIndexExists,
                    upmIndexPath,
                    ideArtifactExists,
                    missingIdeArtifactReason,
                    syncState);

                if (!string.IsNullOrEmpty(wsDriftReason))
                {
                    snapshot.NeedsWorkspaceSync = true;
                    pendingActions.Add(new MonoclePendingAction(
                        ActionSyncWorkspace,
                        "Workspace & UPM Index Sync Needed",
                        wsDriftReason,
                        "Sync Workspace Now",
                        MonocleHealthLevel.NeedsAction));

                    components.Add(new MonocleComponentStatus(
                        "workspace-sync",
                        "IDE Workspace & UPM Vision Index",
                        "Out of Sync — Needs Workspace Sync",
                        wsDriftReason,
                        MonocleHealthLevel.NeedsAction,
                        ActionSyncWorkspace,
                        "Sync Workspace",
                        (backend.Capabilities & MonocleIdeCapabilities.MultiRootCliOpen) != 0 ? ActionOpenWorkspace : null,
                        (backend.Capabilities & MonocleIdeCapabilities.MultiRootCliOpen) != 0 ? "Open in IDE" : null));
                }
                else
                {
                    components.Add(new MonocleComponentStatus(
                        "workspace-sync",
                        "IDE Workspace & UPM Vision Index",
                        $"Synced ({ideArtifactSummary})",
                        $"{snapshot.TotalUpmPackages} UPM packages ({snapshot.EditableUpmPackages} editable, {snapshot.ReadOnlyUpmPackages} read-only) • {snapshot.TotalAssemblies} assemblies • {snapshot.RegisteredGitRepoCount} git repos",
                        MonocleHealthLevel.Ready,
                        ActionSyncWorkspace,
                        "Sync Now",
                        (backend.Capabilities & MonocleIdeCapabilities.MultiRootCliOpen) != 0 ? ActionOpenWorkspace : null,
                        (backend.Capabilities & MonocleIdeCapabilities.MultiRootCliOpen) != 0 ? "Open in IDE" : null));
                }
            }

            // -----------------------------------------------------------------
            // 7. Live Unity Bridge & Test Framework
            // -----------------------------------------------------------------
            if (!isIdeEnabled)
            {
                components.Add(new MonocleComponentStatus(
                    "live-bridge",
                    "Live Unity Bridge & Test Runner",
                    "Paused (Dormant Mode)",
                    testFrameworkPkg != null
                        ? $"Unity Test Framework v{testFrameworkPkg.Version} installed."
                        : "Unity Test Framework (com.unity.test-framework) not installed.",
                    MonocleHealthLevel.Info));
            }
            else if (config.enableLiveBridge != snapshot.BridgeRunning)
            {
                snapshot.NeedsBridgeApply = true;
                string bridgeTitle = config.enableLiveBridge ? "Start Live IDE Bridge" : "Stop Live IDE Bridge";
                string bridgeReason = config.enableLiveBridge
                    ? "Live IDE Bridge is enabled in Monocle.json, but the loopback IPC server is currently stopped."
                    : $"Live IDE Bridge was disabled in Monocle.json, but is still listening on 127.0.0.1:{snapshot.BridgePort}.";
                pendingActions.Add(new MonoclePendingAction(
                    ActionApplyBridge,
                    bridgeTitle,
                    bridgeReason,
                    config.enableLiveBridge ? "Start Bridge" : "Stop Bridge",
                    MonocleHealthLevel.NeedsAction));
                components.Add(new MonocleComponentStatus(
                    "live-bridge",
                    "Live Unity Bridge & Test Runner",
                    config.enableLiveBridge ? "Stopped (Needs Start)" : $"Running on 127.0.0.1:{snapshot.BridgePort} (Needs Stop)",
                    bridgeReason,
                    MonocleHealthLevel.NeedsAction,
                    ActionApplyBridge,
                    config.enableLiveBridge ? "Start Bridge" : "Stop Bridge"));
            }
            else if (snapshot.BridgeRunning)
            {
                string testSummary = (testFrameworkPkg != null || opts.HasLiveTestProvider)
                    ? $"Test Framework {(testFrameworkPkg != null ? $"v{testFrameworkPkg.Version}" : "Ready")}"
                    : "Test Framework not installed (optional)";
                components.Add(new MonocleComponentStatus(
                    "live-bridge",
                    "Live Unity Bridge & Test Runner",
                    $"Listening on 127.0.0.1:{snapshot.BridgePort} ({snapshot.BridgeConnectedClients} client{(snapshot.BridgeConnectedClients == 1 ? "" : "s")})",
                    $"{testSummary} • Library/Monocle/bridge.json",
                    MonocleHealthLevel.Ready,
                    ActionRestartBridge,
                    "Restart Bridge",
                    testFrameworkPkg == null && !opts.HasLiveTestProvider && packages.Count > 0 ? ActionInstallTestFramework : null,
                    testFrameworkPkg == null && !opts.HasLiveTestProvider && packages.Count > 0 ? "Install Test Framework" : null));
            }
            else
            {
                components.Add(new MonocleComponentStatus(
                    "live-bridge",
                    "Live Unity Bridge & Test Runner",
                    "Disabled in Settings",
                    "Enable 'enableLiveBridge' below for zero-switch refresh, Play Mode controls, live Console, and IDE NUnit tests.",
                    MonocleHealthLevel.Info));
            }

            // -----------------------------------------------------------------
            // 8. Unity Style Guide, UPM MonocleStyle~ Packs & Rigor Verifier
            // -----------------------------------------------------------------
            string rigorPath = opts.OverrideRigorBinaryPath
                ? opts.RigorBinaryPath
                : ResolveRigorBinary(config.styleGuide.verifier);
            snapshot.RigorBinaryPath = rigorPath;

            string styleDriftReason = isIdeEnabled
                ? DetectStyleGuideDrift(projectRoot, config, backend.Id, styleActive, stylePacks, syncState)
                : null;

            string rigorNote = !string.IsNullOrEmpty(rigorPath)
                ? $"Rigor CLI: {rigorPath}"
                : "Rigor CLI: not on PATH (optional)";

            if (!string.IsNullOrEmpty(styleDriftReason))
            {
                snapshot.NeedsStyleSync = true;
                pendingActions.Add(new MonoclePendingAction(
                    ActionSyncStyleGuide,
                    "Style Guide Sync Needed",
                    styleDriftReason,
                    "Sync Style Guide",
                    MonocleHealthLevel.NeedsAction));

                components.Add(new MonocleComponentStatus(
                    "style-guide",
                    "Unity Style Guide & Rigor Verifier",
                    styleActive
                        ? $"Out of Sync (preset: {snapshot.StyleGuidePreset}, {stylePacks.Count} UPM pack{(stylePacks.Count == 1 ? "" : "s")})"
                        : "Cleanup Sync Needed (Style Guide Disabled)",
                    $"{styleDriftReason} • {rigorNote}",
                    MonocleHealthLevel.NeedsAction,
                    ActionSyncStyleGuide,
                    "Sync Style Guide"));
            }
            else if (styleActive)
            {
                string sourceNote = snapshot.StyleGuideActivationReason == "upm-style-pack"
                    ? "Auto-activated by UPM MonocleStyle~ pack"
                    : "Enabled in Monocle.json";
                string packDetail = stylePacks.Count > 0
                    ? $"UPM Packs: {string.Join(", ", snapshot.DiscoveredStylePackLabels)}"
                    : "No external UPM style packs";
                components.Add(new MonocleComponentStatus(
                    "style-guide",
                    "Unity Style Guide & Rigor Verifier",
                    $"Active & Synced ({snapshot.StyleGuidePreset})",
                    $"{sourceNote} • {packDetail} • {rigorNote}",
                    MonocleHealthLevel.Ready,
                    ActionSyncStyleGuide,
                    "Re-Sync Style",
                    File.Exists(Path.Combine(projectRoot, ".editorconfig")) ? ActionOpenEditorConfig : null,
                    File.Exists(Path.Combine(projectRoot, ".editorconfig")) ? "Open .editorconfig" : null));
            }
            else
            {
                string discoveredHint = stylePacks.Count > 0
                    ? $"{stylePacks.Count} UPM Style Pack(s) available ({string.Join(", ", snapshot.DiscoveredStylePackLabels)}) — enable autoActivateOnStylePack or Style Guide to apply."
                    : $"Single-source .editorconfig, Monocle.globalconfig, AGENTS.md fan-out, and .monocle/topology.json • {rigorNote}";
                components.Add(new MonocleComponentStatus(
                    "style-guide",
                    "Unity Style Guide & Rigor Verifier",
                    "Inactive",
                    discoveredHint,
                    MonocleHealthLevel.Info,
                    ActionSyncStyleGuide,
                    "Initialize Style Guide"));
            }

            // -----------------------------------------------------------------
            // 9. AI Agents, Built-in MCP Server, Skills & Node.js
            // -----------------------------------------------------------------
            string nodePath = opts.OverrideNodeBinaryPath
                ? opts.NodeBinaryPath
                : MonocleAgentSync.FindSystemExecutable(MonocleWorkspaceSync.IsWindows ? "node.exe" : "node");
            snapshot.NodeBinaryPath = nodePath;

            string mcpDestPath = Path.Combine(projectRoot, MonocleAgentSync.McpEntryRelativePath);
            string extDir = !string.IsNullOrEmpty(opts.MonocleExtensionSourceDir)
                ? opts.MonocleExtensionSourceDir
                : SafeResolveExtensionSourceDir(projectRoot);
            string mcpSrcPath = !string.IsNullOrEmpty(extDir) ? Path.Combine(extDir, "monocle-mcp.js") : null;

            bool mcpExists = File.Exists(mcpDestPath);
            bool mcpMatchesSource = mcpExists &&
                                    (string.IsNullOrEmpty(mcpSrcPath) ||
                                     !File.Exists(mcpSrcPath) ||
                                     FilesHaveIdenticalBytes(mcpSrcPath, mcpDestPath));
            snapshot.McpServerSynced = mcpExists && mcpMatchesSource;

            var wiredConfigs = new List<string>();
            foreach (string relCfg in new[]
            {
                ".agents/plugins/monocle-unity/mcp_config.json",
                ".mcp.json",
                ".cursor/mcp.json",
                ".vscode/mcp.json",
                ".zed/settings.json"
            })
            {
                if (File.Exists(Path.Combine(projectRoot, relCfg)))
                {
                    wiredConfigs.Add(relCfg);
                }
            }
            snapshot.WiredMcpConfigs = wiredConfigs;
            snapshot.WiredMcpConfigCount = wiredConfigs.Count;

            var skills = new List<string>();
            string skillsDir = Path.Combine(projectRoot, ".agents", "skills");
            if (Directory.Exists(skillsDir))
            {
                foreach (string d in Directory.GetDirectories(skillsDir))
                {
                    if (File.Exists(Path.Combine(d, "SKILL.md")))
                    {
                        skills.Add(Path.GetFileName(d));
                    }
                }
                skills.Sort(StringComparer.OrdinalIgnoreCase);
            }
            snapshot.HarvestedSkills = skills;
            snapshot.HarvestedSkillCount = skills.Count;

            if (!config.enableAgentIntegration)
            {
                components.Add(new MonocleComponentStatus(
                    "ai-agents-mcp",
                    "AI Agents, MCP Server & Skills",
                    "Disabled in Settings",
                    "Enable 'enableAgentIntegration' below to sync monocle-unity MCP server, agent-context.md, and UPM Skills~.",
                    MonocleHealthLevel.Info));
            }
            else
            {
                string agentDriftReason = isIdeEnabled
                    ? DetectAgentSyncDrift(projectRoot, config, backend.Id, shippedVer, snapshot.McpServerSynced, mcpExists, syncState)
                    : null;

                if (!string.IsNullOrEmpty(agentDriftReason))
                {
                    snapshot.NeedsAgentSync = true;
                    pendingActions.Add(new MonoclePendingAction(
                        ActionConfigureAgents,
                        "AI Agent & MCP Sync Needed",
                        agentDriftReason,
                        "Configure Agents & MCP",
                        MonocleHealthLevel.NeedsAction));

                    components.Add(new MonocleComponentStatus(
                        "ai-agents-mcp",
                        "AI Agents, MCP Server & Skills",
                        "Out of Sync — Needs Agent Sync",
                        $"{agentDriftReason} • Node.js: {(!string.IsNullOrEmpty(nodePath) ? nodePath : "NOT FOUND on PATH")}",
                        MonocleHealthLevel.NeedsAction,
                        ActionConfigureAgents,
                        "Sync Agents & MCP"));
                }
                else if (string.IsNullOrEmpty(nodePath))
                {
                    components.Add(new MonocleComponentStatus(
                        "ai-agents-mcp",
                        "AI Agents, MCP Server & Skills",
                        $"MCP Synced ({wiredConfigs.Count} configs, {skills.Count} skills) — Node.js Missing",
                        "Install Node.js 18+ on PATH so MCP clients can launch Library/Monocle/mcp/monocle-mcp.js.",
                        MonocleHealthLevel.NeedsAction,
                        ActionConfigureAgents,
                        "Re-Sync Agents"));
                }
                else
                {
                    bool hasContext = File.Exists(Path.Combine(projectRoot, MonocleAgentSync.AgentContextRelativePath));
                    components.Add(new MonocleComponentStatus(
                        "ai-agents-mcp",
                        "AI Agents, MCP Server & Skills",
                        $"Synced ({wiredConfigs.Count} MCP config{(wiredConfigs.Count == 1 ? "" : "s")}, {skills.Count} skill{(skills.Count == 1 ? "" : "s")})",
                        $"Node.js: {nodePath} • Skills: {(skills.Count > 0 ? string.Join(", ", skills.Take(5)) : "none")}",
                        MonocleHealthLevel.Ready,
                        ActionConfigureAgents,
                        "Re-Sync Agents",
                        hasContext ? ActionOpenAgentContext : null,
                        hasContext ? "Open Context" : null));
                }
            }

            // -----------------------------------------------------------------
            // 10. Official Unity CLI & com.unity.pipeline
            // -----------------------------------------------------------------
            string unityCliPath = opts.OverrideUnityCli
                ? opts.UnityCliBinaryPath
                : MonocleAgentSync.PeekUnityCliStatus(out _, out _);
            string unityCliVer = opts.OverrideUnityCli ? opts.UnityCliVersion : null;
            snapshot.UnityCliBinaryPath = unityCliPath;
            snapshot.UnityCliVersion = unityCliVer;

            int unityMajor = ParseMajorVersion(snapshot.UnityVersion);
            if (!string.IsNullOrEmpty(unityCliPath))
            {
                string cliVerLabel = !string.IsNullOrEmpty(unityCliVer) ? $" ({unityCliVer})" : string.Empty;
                if (pipelinePkg != null)
                {
                    components.Add(new MonocleComponentStatus(
                        "unity-cli",
                        "Official Unity CLI & Pipeline",
                        $"Installed{cliVerLabel} + com.unity.pipeline v{pipelinePkg.Version}",
                        $"CLI: {unityCliPath} • Live 'unity command' and 'unity mcp' ready.",
                        MonocleHealthLevel.Ready));
                }
                else if (unityMajor >= 6000)
                {
                    components.Add(new MonocleComponentStatus(
                        "unity-cli",
                        "Official Unity CLI & Pipeline",
                        $"CLI Detected{cliVerLabel} • com.unity.pipeline Not Installed",
                        $"CLI: {unityCliPath} • Optional: install 'com.unity.pipeline' on Unity 6+ for live Scene/GameObject CLI commands.",
                        MonocleHealthLevel.Info,
                        ActionInstallPipeline,
                        "Install Pipeline"));
                }
                else
                {
                    components.Add(new MonocleComponentStatus(
                        "unity-cli",
                        "Official Unity CLI & Pipeline",
                        $"CLI Detected{cliVerLabel} (Pre-Unity 6)",
                        $"CLI: {unityCliPath} • com.unity.pipeline requires Unity 6+; agents use monocle-unity MCP.",
                        MonocleHealthLevel.Ready));
                }
            }
            else
            {
                string pipeInfo = pipelinePkg != null
                    ? $"com.unity.pipeline v{pipelinePkg.Version} installed, but 'unity' CLI binary was not detected on PATH."
                    : "Optional external CLI not installed — Monocle's built-in monocle-unity MCP provides full Editor/UPM/Test/YAML tools.";
                components.Add(new MonocleComponentStatus(
                    "unity-cli",
                    "Official Unity CLI & Pipeline",
                    pipelinePkg != null ? "Pipeline Installed • CLI Not Found" : "Not Installed (Optional)",
                    pipeInfo,
                    MonocleHealthLevel.Info));
            }

            // -----------------------------------------------------------------
            // Overall Headline & Aggregate Health
            // -----------------------------------------------------------------
            snapshot.Components = components;
            snapshot.PendingActions = pendingActions;

            if (!isIdeEnabled)
            {
                snapshot.OverallHealth = MonocleHealthLevel.Info;
                snapshot.OverallHeadline = "Monocle Paused (Dormant) — Unsupported External Script Editor";
            }
            else if (pendingActions.Any(a => a.Severity == MonocleHealthLevel.Error) || snapshot.ScriptCompilationFailed)
            {
                snapshot.OverallHealth = MonocleHealthLevel.Error;
                int errCount = pendingActions.Count(a => a.Severity == MonocleHealthLevel.Error) + (snapshot.ScriptCompilationFailed ? 1 : 0);
                snapshot.OverallHeadline = $"Attention Needed ({errCount} Blocking Issue{(errCount == 1 ? "" : "s")}) — {snapshot.ActiveBackendDisplayName}";
            }
            else if (pendingActions.Count > 0)
            {
                snapshot.OverallHealth = MonocleHealthLevel.NeedsAction;
                snapshot.OverallHeadline = $"{pendingActions.Count} Action{(pendingActions.Count == 1 ? "" : "s")} Needed to Sync Project — {snapshot.ActiveBackendDisplayName}";
            }
            else
            {
                snapshot.OverallHealth = MonocleHealthLevel.Ready;
                snapshot.OverallHeadline = $"All Systems Synced & Ready — {snapshot.ActiveBackendDisplayName}";
            }

            return snapshot;
        }

        // =====================================================================
        // Sync-State Recording (Library/Monocle/sync-state.json)
        // =====================================================================

        internal static void RecordWorkspaceSynced(string projectRoot, MonocleWorkspaceSync.SyncConfig config)
        {
            try
            {
                string normRoot = MonocleWorkspaceSync.NormalizePath(projectRoot);
                MonocleWorkspaceSync.SyncConfig cfg = MonocleWorkspaceSync.EnsureConfigDefaults(config);
                string backendId = MonocleIdeRouter.CurrentBackend?.Id ?? "dormant";
                UpdateSyncStateFile(normRoot, state =>
                {
                    state["workspaceFingerprint"] = ComputeWorkspaceFingerprint(normRoot, cfg, backendId);
                    state["workspaceBackendId"] = backendId;
                    state["workspaceSyncedAtUtc"] = DateTime.UtcNow.ToString("O", CultureInfo.InvariantCulture);
                });
            }
            catch
            {
                // Best-effort sync state persistence
            }
        }

        internal static void RecordCsprojSynced(string projectRoot, MonocleWorkspaceSync.SyncConfig config)
        {
            try
            {
                string normRoot = MonocleWorkspaceSync.NormalizePath(projectRoot);
                MonocleWorkspaceSync.SyncConfig cfg = MonocleWorkspaceSync.EnsureConfigDefaults(config);
                bool styleActive = ComputeIsStyleActiveSafe(cfg);
                UpdateSyncStateFile(normRoot, state =>
                {
                    state["csprojFingerprint"] = ComputeCsprojFingerprint(normRoot, cfg, styleActive);
                    state["csprojSyncedAtUtc"] = DateTime.UtcNow.ToString("O", CultureInfo.InvariantCulture);
                });
            }
            catch
            {
                // Best-effort sync state persistence
            }
        }

        internal static void RecordStyleGuideSynced(string projectRoot, MonocleWorkspaceSync.SyncConfig config, bool isActive)
        {
            try
            {
                string normRoot = MonocleWorkspaceSync.NormalizePath(projectRoot);
                MonocleWorkspaceSync.SyncConfig cfg = MonocleWorkspaceSync.EnsureConfigDefaults(config);
                string backendId = MonocleIdeRouter.CurrentBackend?.Id ?? "dormant";
                UpdateSyncStateFile(normRoot, state =>
                {
                    state["styleFingerprint"] = ComputeStyleFingerprint(normRoot, cfg, backendId, isActive);
                    state["styleActive"] = isActive;
                    state["styleSyncedAtUtc"] = DateTime.UtcNow.ToString("O", CultureInfo.InvariantCulture);
                });
            }
            catch
            {
                // Best-effort sync state persistence
            }
        }

        internal static void RecordAgentsSynced(string projectRoot, MonocleWorkspaceSync.SyncConfig config)
        {
            try
            {
                string normRoot = MonocleWorkspaceSync.NormalizePath(projectRoot);
                MonocleWorkspaceSync.SyncConfig cfg = MonocleWorkspaceSync.EnsureConfigDefaults(config);
                string backendId = MonocleIdeRouter.CurrentBackend?.Id ?? "dormant";
                string shippedVer = MonocleWorkspaceSync.GetShippedExtensionVersion(normRoot);
                UpdateSyncStateFile(normRoot, state =>
                {
                    state["agentFingerprint"] = ComputeAgentFingerprint(normRoot, cfg, backendId, shippedVer);
                    state["agentSyncedAtUtc"] = DateTime.UtcNow.ToString("O", CultureInfo.InvariantCulture);
                });
            }
            catch
            {
                // Best-effort sync state persistence
            }
        }

        private static void UpdateSyncStateFile(string projectRoot, Action<Dictionary<string, object>> mutator)
        {
            string path = Path.Combine(projectRoot, MonocleWorkspaceSync.SyncStateRelativePath);
            Dictionary<string, object> root = MonocleWorkspaceSync.LoadExistingJsonObject(path, backupOnParseError: false);
            root["schemaVersion"] = 1;
            mutator(root);
            string serialized = MonocleWorkspaceSync.MiniJson.Serialize(root, pretty: true) + "\n";
            MonocleWorkspaceSync.WriteTextIfChanged(path, serialized);
        }

        // =====================================================================
        // Pure-C# Deterministic Fingerprints (Safe in Unity & Headless Tests)
        // =====================================================================

        internal static string ComputeWorkspaceFingerprint(
            string projectRoot,
            MonocleWorkspaceSync.SyncConfig cfg,
            string backendId)
        {
            var sb = new StringBuilder(512);
            sb.Append("v5|backend=").Append(backendId ?? string.Empty);
            sb.Append("|emb=").Append(cfg.includeEmbeddedPackages);
            sb.Append("|ro=").Append(cfg.includeReadOnlyPackages);
            sb.Append("|trans=").Append(cfg.includeTransitivePackages);
            sb.Append("|mod=").Append(cfg.includeUnityModules);
            sb.Append("|showLib=").Append(cfg.showLibraryFolder);
            sb.Append("|git=").Append(cfg.registerGitRepositories);
            sb.Append("|gitNoRem=").Append(cfg.registerGitRepositoriesWithoutRemotes);
            sb.Append("|roGuard=").Append(cfg.enforceReadOnlyPackages);
            sb.Append("|attach=").Append(cfg.injectUnityAttachLaunchConfig);
            sb.Append("|excl=").Append(string.Join(",", (cfg.excludedPackages ?? new List<string>()).Select(s => (s ?? string.Empty).Trim())));
            if (string.Equals(backendId, "zed", StringComparison.OrdinalIgnoreCase))
            {
                sb.Append("|zedExt=").Append(MonocleWorkspaceSync.IsMonocleZedExtensionInstalled(out _));
            }
            sb.Append("|manifest=").Append(ComputeFileHashOrMissing(Path.Combine(projectRoot, "Packages", "manifest.json")));
            return ComputeShortSha256(sb.ToString());
        }

        internal static string ComputeCsprojFingerprint(
            string projectRoot,
            MonocleWorkspaceSync.SyncConfig cfg,
            bool styleActive)
        {
            string analyzerPath = Path.Combine(projectRoot, MonocleWorkspaceSync.AnalyzerDllRelativePath);
            bool hasAnalyzer = File.Exists(analyzerPath);
            string analyzerVer = hasAnalyzer ? (MonocleWorkspaceSync.GetInstalledAnalyzerVersion(projectRoot) ?? "present") : "none";

            var sb = new StringBuilder(512);
            sb.Append("v3|roslyn=").Append(cfg.enableUnityRoslynAnalyzers);
            sb.Append("|style=").Append(styleActive);
            sb.Append("|assets=").Append(cfg.styleGuide.scope.applyToAssets);
            sb.Append("|pkgs=").Append(cfg.styleGuide.scope.applyToEditablePackages);
            sb.Append("|exclRo=").Append(cfg.styleGuide.scope.excludeReadOnlyPackages);
            sb.Append("|inj=").Append(cfg.styleGuide.roslyn.injectIntoEditableCsproj);
            sb.Append("|bundle=").Append(cfg.styleGuide.roslyn.bundleUnityAnalyzers);
            sb.Append("|enforce=").Append(cfg.styleGuide.roslyn.enforceCodeStyleInBuild);
            sb.Append("|anVer=").Append(analyzerVer);
            return ComputeShortSha256(sb.ToString());
        }

        internal static string ComputeStyleFingerprint(
            string projectRoot,
            MonocleWorkspaceSync.SyncConfig cfg,
            string backendId,
            bool styleActive)
        {
            MonocleWorkspaceSync.StyleGuideConfig sg = cfg.styleGuide;
            var sb = new StringBuilder(1024);
            sb.Append("v1|backend=").Append(backendId ?? string.Empty);
            sb.Append("|active=").Append(styleActive);
            sb.Append("|enabled=").Append(sg.enabled);
            sb.Append("|autoPack=").Append(sg.autoActivateOnStylePack);
            sb.Append("|preset=").Append(MonocleStyleSync.NormalizePreset(sg.preset));
            sb.Append("|disc=").Append(sg.discoverFromUpmPackages);
            sb.Append("|packs=").Append(string.Join(",", (sg.stylePacks ?? new List<string>()).Select(s => (s ?? string.Empty).Trim())));
            sb.Append("|scope=").Append(sg.scope.applyToAssets).Append(',').Append(sg.scope.applyToEditablePackages).Append(',').Append(sg.scope.excludeReadOnlyPackages);
            sb.Append("|exclPaths=").Append(string.Join(",", (sg.scope.excludedPaths ?? new List<string>()).Select(s => (s ?? string.Empty).Trim())));
            sb.Append("|roslyn=").Append(sg.roslyn.injectIntoEditableCsproj).Append(',').Append(sg.roslyn.bundleUnityAnalyzers)
              .Append(',').Append(sg.roslyn.syncUnityEditorCompilerConfig).Append(',').Append(sg.roslyn.enforceCodeStyleInBuild);
            sb.Append("|agentsMode=").Append((sg.agents.mode ?? "detected").Trim().ToLowerInvariant());
            sb.Append("|targets=").Append(string.Join(",", (sg.agents.targets ?? new List<string>()).Select(s => (s ?? string.Empty).Trim().ToLowerInvariant())));
            sb.Append("|pkgRules=").Append(sg.agents.emitPackageScopedRules);
            sb.Append("|gitIgnore=").Append(sg.agents.gitIgnoreGeneratedAdapters);
            sb.Append("|topo=").Append(sg.verifier.exportTopologyManifest).Append(':').Append((sg.verifier.topologyPath ?? string.Empty).Trim());
            sb.Append("|ver=").Append((sg.verifier.provider ?? string.Empty).Trim()).Append(':').Append(sg.verifier.runOnPreCheck);
            sb.Append("|ovEc=").Append(ComputeFileHashOrMissing(Path.Combine(projectRoot, MonocleStyleSync.ProjectOverrideEditorConfigRelPath)));
            sb.Append("|ovMd=").Append(ComputeFileHashOrMissing(Path.Combine(projectRoot, MonocleStyleSync.ProjectOverrideMarkdownRelPath)));
            return ComputeShortSha256(sb.ToString());
        }

        internal static string ComputeAgentFingerprint(
            string projectRoot,
            MonocleWorkspaceSync.SyncConfig cfg,
            string backendId,
            string shippedExtVersion)
        {
            var sb = new StringBuilder(256);
            sb.Append("v1|backend=").Append(backendId ?? string.Empty);
            sb.Append("|ver=").Append(shippedExtVersion ?? string.Empty);
            sb.Append("|en=").Append(cfg.enableAgentIntegration);
            sb.Append("|mcp=").Append(cfg.autoConfigureMcp);
            sb.Append("|skills=").Append(cfg.harvestPackageSkills);
            sb.Append("|cli=").Append(cfg.autoConfigureUnityCli);
            sb.Append("|manifest=").Append(ComputeFileHashOrMissing(Path.Combine(projectRoot, "Packages", "manifest.json")));
            return ComputeShortSha256(sb.ToString());
        }

        // =====================================================================
        // Drift & Extension Installation Detectors
        // =====================================================================

        internal static MonocleExtensionInstallStatus DetectInstalledVsixStatus(
            MonocleEditorTarget target,
            string userHome,
            string shippedVersion,
            out string installedVersion,
            out string probedExtensionsDir)
        {
            installedVersion = null;
            probedExtensionsDir = null;

            if (target.IsEmpty || string.IsNullOrWhiteSpace(userHome))
            {
                return MonocleExtensionInstallStatus.Unverified;
            }

            string[] candidateExtDirs = ResolveExtensionsDirectoriesForTarget(target, userHome);
            if (candidateExtDirs.Length == 0)
            {
                return MonocleExtensionInstallStatus.Unverified;
            }

            bool anyParentOrExtDirExists = false;
            foreach (string extDir in candidateExtDirs)
            {
                string parentProfileDir = Path.GetDirectoryName(extDir);
                if (Directory.Exists(extDir) || (!string.IsNullOrEmpty(parentProfileDir) && Directory.Exists(parentProfileDir)))
                {
                    anyParentOrExtDirExists = true;
                    probedExtensionsDir ??= extDir;
                }

                if (!Directory.Exists(extDir)) continue;
                probedExtensionsDir = extDir;

                var obsoleteDirs = ReadObsoleteExtensionFolders(extDir);
                string bestVer = null;

                string[] subDirs;
                try
                {
                    subDirs = Directory.GetDirectories(extDir);
                }
                catch
                {
                    continue;
                }

                foreach (string subDir in subDirs)
                {
                    string folderName = Path.GetFileName(subDir);
                    if (string.IsNullOrEmpty(folderName) || obsoleteDirs.Contains(folderName)) continue;
                    if (folderName.IndexOf("monocle-vscode", StringComparison.OrdinalIgnoreCase) < 0) continue;

                    string ver = ReadExtensionVersionFromFolder(subDir, folderName);
                    if (string.IsNullOrEmpty(ver)) continue;

                    if (bestVer == null || CompareSemVer(ver, bestVer) > 0)
                    {
                        bestVer = ver;
                    }
                }

                if (!string.IsNullOrEmpty(bestVer))
                {
                    installedVersion = bestVer;
                    return CompareSemVer(bestVer, shippedVersion) >= 0
                        ? MonocleExtensionInstallStatus.InstalledUpToDate
                        : MonocleExtensionInstallStatus.UpdateAvailable;
                }
            }

            return anyParentOrExtDirExists
                ? MonocleExtensionInstallStatus.NotInstalled
                : MonocleExtensionInstallStatus.Unverified;
        }

        private static string[] ResolveExtensionsDirectoriesForTarget(MonocleEditorTarget target, string home)
        {
            return (target.NormalizedBinaryName ?? string.Empty).ToLowerInvariant() switch
            {
                "code" or "visual studio code" => new[] { Path.Combine(home, ".vscode", "extensions") },
                "code-insiders" or "visual studio code - insiders" => new[] { Path.Combine(home, ".vscode-insiders", "extensions") },
                "cursor" => new[] { Path.Combine(home, ".cursor", "extensions") },
                "antigravity" or "antigravity-ide" => new[] { Path.Combine(home, ".antigravity", "extensions") },
                "windsurf" => new[] { Path.Combine(home, ".windsurf", "extensions") },
                "rscode" => new[] { Path.Combine(home, ".rscode", "extensions") },
                "rscode-insiders" or "rscode - insiders" => new[]
                {
                    Path.Combine(home, ".rscode-insiders", "extensions"),
                    Path.Combine(home, ".rscode", "extensions")
                },
                "codium" or "vscodium" => new[] { Path.Combine(home, ".vscode-oss", "extensions") },
                "grokcode" or "grok" => new[] { Path.Combine(home, ".grokcode", "extensions") },
                _ => Array.Empty<string>()
            };
        }

        private static HashSet<string> ReadObsoleteExtensionFolders(string extensionsDir)
        {
            var set = new HashSet<string>(MonocleWorkspaceSync.PathStringComparer);
            string obsoletePath = Path.Combine(extensionsDir, ".obsolete");
            if (!File.Exists(obsoletePath)) return set;

            try
            {
                if (MonocleWorkspaceSync.MiniJson.Deserialize(File.ReadAllText(obsoletePath, Encoding.UTF8)) is Dictionary<string, object> dict)
                {
                    foreach (var kv in dict)
                    {
                        if (kv.Value is bool b && b)
                        {
                            set.Add(kv.Key);
                        }
                    }
                }
            }
            catch
            {
                // Ignore unreadable .obsolete file
            }
            return set;
        }

        private static string ReadExtensionVersionFromFolder(string extFolder, string folderName)
        {
            string pkgPath = Path.Combine(extFolder, "package.json");
            if (File.Exists(pkgPath))
            {
                try
                {
                    string raw = MonocleWorkspaceSync.StripJsonComments(File.ReadAllText(pkgPath, Encoding.UTF8));
                    if (MonocleWorkspaceSync.MiniJson.Deserialize(raw) is Dictionary<string, object> pkg)
                    {
                        if (pkg.TryGetValue("name", out object nObj) &&
                            nObj is string nameStr &&
                            !string.Equals(nameStr, "monocle-vscode", StringComparison.OrdinalIgnoreCase))
                        {
                            return null;
                        }
                        if (pkg.TryGetValue("version", out object vObj) &&
                            vObj is string vStr &&
                            !string.IsNullOrWhiteSpace(vStr))
                        {
                            return vStr.Trim();
                        }
                    }
                }
                catch
                {
                    // Fall back to folder suffix parsing below
                }
            }

            int idx = folderName.IndexOf("monocle-vscode-", StringComparison.OrdinalIgnoreCase);
            if (idx >= 0)
            {
                string tail = folderName.Substring(idx + "monocle-vscode-".Length).Trim();
                if (!string.IsNullOrEmpty(tail) && char.IsDigit(tail[0]))
                {
                    return tail;
                }
            }

            return null;
        }

        internal static int CompareSemVer(string a, string b)
        {
            if (string.Equals(a, b, StringComparison.OrdinalIgnoreCase)) return 0;
            ParseSemVer(a, out int aMaj, out int aMin, out int aPat, out string aPre);
            ParseSemVer(b, out int bMaj, out int bMin, out int bPat, out string bPre);

            int cmp = aMaj.CompareTo(bMaj);
            if (cmp != 0) return cmp;
            cmp = aMin.CompareTo(bMin);
            if (cmp != 0) return cmp;
            cmp = aPat.CompareTo(bPat);
            if (cmp != 0) return cmp;

            if (string.IsNullOrEmpty(aPre) && !string.IsNullOrEmpty(bPre)) return 1;
            if (!string.IsNullOrEmpty(aPre) && string.IsNullOrEmpty(bPre)) return -1;
            return string.Compare(aPre, bPre, StringComparison.OrdinalIgnoreCase);
        }

        private static void ParseSemVer(string raw, out int major, out int minor, out int patch, out string preRelease)
        {
            major = 0;
            minor = 0;
            patch = 0;
            preRelease = string.Empty;
            if (string.IsNullOrWhiteSpace(raw)) return;

            string clean = raw.Trim().TrimStart('v', 'V');
            int plusIdx = clean.IndexOf('+');
            if (plusIdx >= 0) clean = clean.Substring(0, plusIdx);

            int dashIdx = clean.IndexOf('-');
            if (dashIdx >= 0)
            {
                preRelease = clean.Substring(dashIdx + 1);
                clean = clean.Substring(0, dashIdx);
            }

            string[] parts = clean.Split('.');
            if (parts.Length > 0) int.TryParse(parts[0], NumberStyles.Integer, CultureInfo.InvariantCulture, out major);
            if (parts.Length > 1) int.TryParse(parts[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out minor);
            if (parts.Length > 2) int.TryParse(parts[2], NumberStyles.Integer, CultureInfo.InvariantCulture, out patch);
        }

        private static void InspectIdeWorkspaceArtifacts(
            string projectRoot,
            string projectName,
            IMonocleIdeBackend backend,
            MonocleWorkspaceSync.SyncConfig config,
            out bool exists,
            out string summary,
            out string missingReason)
        {
            string id = (backend?.Id ?? string.Empty).ToLowerInvariant();
            if (id is "vscode-compatible" or "rscode")
            {
                string wsFile = $"{projectName}.code-workspace";
                string wsPath = Path.Combine(projectRoot, wsFile);
                if (!File.Exists(wsPath))
                {
                    exists = false;
                    summary = wsFile;
                    missingReason = $"Workspace file '{wsFile}' has not been generated yet.";
                    return;
                }

                int folderCount = 1;
                Dictionary<string, object> wsObj = MonocleWorkspaceSync.LoadExistingJsonObject(wsPath, backupOnParseError: false);
                if (wsObj.TryGetValue("folders", out object fObj) && fObj is List<object> fList)
                {
                    folderCount = fList.Count;
                }

                exists = true;
                summary = $"{wsFile}, {folderCount} folder{(folderCount == 1 ? "" : "s")}";
                missingReason = null;
                return;
            }

            if (id == "zed")
            {
                string settingsPath = Path.Combine(projectRoot, ".zed", "settings.json");
                string tasksPath = Path.Combine(projectRoot, ".zed", "tasks.json");
                string debugPath = Path.Combine(projectRoot, ".zed", "debug.json");

                if (!File.Exists(settingsPath) || !File.Exists(tasksPath))
                {
                    exists = false;
                    summary = ".zed/";
                    missingReason = "Zed configuration files ('.zed/settings.json' or '.zed/tasks.json') have not been generated yet.";
                    return;
                }

                if (config.injectUnityAttachLaunchConfig && !File.Exists(debugPath))
                {
                    exists = false;
                    summary = ".zed/";
                    missingReason = "'.zed/debug.json' is missing while 'injectUnityAttachLaunchConfig' is enabled.";
                    return;
                }

                int mountableUpmCount = CountMountablePackagesInUpmIndex(projectRoot, config);
                if (mountableUpmCount > 0)
                {
                    string hubDir = MonocleWorkspaceSync.GetZedUpmPackagesHubDirectory(projectRoot);
                    string hubManifest = Path.Combine(MonocleWorkspaceSync.GetZedWorkspaceSlotDirectory(projectRoot), "hub-manifest.json");
                    string hubTasksPath = Path.Combine(hubDir, ".zed", "tasks.json");
                    if (!Directory.Exists(hubDir) || !File.Exists(hubManifest) || !File.Exists(hubTasksPath))
                    {
                        exists = false;
                        summary = ".zed/ + UPM Packages";
                        missingReason = $"Zed 'UPM Packages' worktree hub ({mountableUpmCount} package(s)) has not been synced yet.";
                        return;
                    }

                    exists = true;
                    summary = $".zed/ + UPM Packages ({mountableUpmCount} package{(mountableUpmCount == 1 ? "" : "s")})";
                    missingReason = null;
                    return;
                }

                exists = true;
                summary = ".zed/ (settings, tasks" + (File.Exists(debugPath) ? ", debug)" : ")");
                missingReason = null;
                return;
            }

            if (id == "neovim")
            {
                string nvimLua = Path.Combine(projectRoot, ".nvim.lua");
                exists = File.Exists(nvimLua);
                summary = ".nvim.lua";
                missingReason = exists ? null : "'.nvim.lua' has not been generated yet.";
                return;
            }

            exists = File.Exists(Path.Combine(projectRoot, MonocleWorkspaceSync.UpmIndexRelativePath));
            summary = backend?.DisplayName ?? "Workspace";
            missingReason = exists ? null : $"'{MonocleWorkspaceSync.UpmIndexRelativePath}' has not been generated yet.";
        }

        private static int CountMountablePackagesInUpmIndex(string projectRoot, MonocleWorkspaceSync.SyncConfig config)
        {
            string upmIndexPath = Path.Combine(projectRoot, MonocleWorkspaceSync.UpmIndexRelativePath);
            if (!File.Exists(upmIndexPath)) return 0;

            try
            {
                Dictionary<string, object> root = MonocleWorkspaceSync.LoadExistingJsonObject(upmIndexPath, backupOnParseError: false);
                if (!root.TryGetValue("packages", out object pkgsObj) || pkgsObj is not List<object> pkgs)
                {
                    return 0;
                }

                int count = 0;
                foreach (object item in pkgs)
                {
                    if (item is not Dictionary<string, object> pkg) continue;
                    string name = pkg.TryGetValue("name", out object nObj) ? nObj?.ToString() ?? string.Empty : string.Empty;
                    if (string.IsNullOrEmpty(name) || MonocleWorkspaceSync.IsPackageExcluded(name, config.excludedPackages))
                    {
                        continue;
                    }

                    string resolvedPath = pkg.TryGetValue("resolvedPath", out object rpObj) ? rpObj?.ToString() ?? string.Empty : string.Empty;
                    if (string.IsNullOrWhiteSpace(resolvedPath) || !Directory.Exists(resolvedPath)) continue;

                    bool isReadOnly = pkg.TryGetValue("isReadOnly", out object roObj) && roObj is bool rob && rob;
                    string source = pkg.TryGetValue("source", out object srcObj) ? srcObj?.ToString() ?? string.Empty : string.Empty;
                    bool isDirect = !pkg.TryGetValue("isDirectDependency", out object ddObj) || (ddObj is bool ddb && ddb);
                    bool isModule = (pkg.TryGetValue("isModule", out object modObj) && modObj is bool mb && mb) ||
                                    name.StartsWith("com.unity.modules.", StringComparison.OrdinalIgnoreCase);

                    bool shouldMountEditable =
                        !isReadOnly &&
                        (string.Equals(source, "Local", StringComparison.OrdinalIgnoreCase) ||
                         (config.includeEmbeddedPackages && string.Equals(source, "Embedded", StringComparison.OrdinalIgnoreCase)));

                    bool shouldMountReadOnly =
                        isReadOnly &&
                        config.includeReadOnlyPackages &&
                        (isDirect || config.includeTransitivePackages) &&
                        (!isModule || config.includeUnityModules);

                    if (shouldMountEditable || shouldMountReadOnly)
                    {
                        count++;
                    }
                }
                return count;
            }
            catch
            {
                return 0;
            }
        }

        private static string DetectWorkspaceSyncDrift(
            string projectRoot,
            MonocleWorkspaceSync.SyncConfig config,
            string backendId,
            bool upmIndexExists,
            string upmIndexPath,
            bool ideArtifactExists,
            string missingIdeArtifactReason,
            Dictionary<string, object> syncState)
        {
            if (!upmIndexExists)
            {
                return $"UPM package index '{MonocleWorkspaceSync.UpmIndexRelativePath}' has not been generated yet.";
            }

            if (!ideArtifactExists)
            {
                return missingIdeArtifactReason ?? "IDE workspace configuration files have not been generated yet.";
            }

            string currentFp = ComputeWorkspaceFingerprint(projectRoot, config, backendId);
            if (syncState.TryGetValue("workspaceFingerprint", out object recordedObj) &&
                recordedObj is string recordedFp &&
                !string.IsNullOrEmpty(recordedFp))
            {
                if (!string.Equals(currentFp, recordedFp, StringComparison.Ordinal))
                {
                    string prevBackend = syncState.TryGetValue("workspaceBackendId", out object bObj) ? bObj as string : null;
                    if (!string.IsNullOrEmpty(prevBackend) && !string.Equals(prevBackend, backendId, StringComparison.Ordinal))
                    {
                        return $"Active IDE switched from '{prevBackend}' to '{backendId}' since last Workspace Sync.";
                    }
                    return "Workspace settings in ProjectSettings/Monocle.json or Packages/manifest.json changed since last sync.";
                }
                return null;
            }

            // Fallback when upgrading before sync-state.json exists
            DateTime indexMtime = File.GetLastWriteTimeUtc(upmIndexPath);
            string cfgPath = Path.Combine(projectRoot, MonocleWorkspaceSync.ConfigRelativePath);
            if (File.Exists(cfgPath) && File.GetLastWriteTimeUtc(cfgPath) > indexMtime.AddSeconds(1.5))
            {
                return "ProjectSettings/Monocle.json was modified after Library/Monocle/upm-packages.json.";
            }

            string manifestPath = Path.Combine(projectRoot, "Packages", "manifest.json");
            if (File.Exists(manifestPath) && File.GetLastWriteTimeUtc(manifestPath) > indexMtime.AddSeconds(1.5))
            {
                return "Packages/manifest.json was modified after Library/Monocle/upm-packages.json.";
            }

            return null;
        }

        private static string DetectCsprojInjectionDrift(
            string projectRoot,
            MonocleWorkspaceSync.SyncConfig config,
            bool styleActive,
            bool analyzersInstalled,
            Dictionary<string, object> syncState)
        {
            string sampleCsproj = FindSampleEditableCsprojPath(projectRoot, config);
            if (!string.IsNullOrEmpty(sampleCsproj) && File.Exists(sampleCsproj))
            {
                string content = File.ReadAllText(sampleCsproj, Encoding.UTF8);
                string fileName = Path.GetFileName(sampleCsproj);

                bool expectBundledAnalyzer =
                    (config.enableUnityRoslynAnalyzers || (styleActive && config.styleGuide.roslyn.injectIntoEditableCsproj)) &&
                    config.styleGuide.roslyn.bundleUnityAnalyzers &&
                    analyzersInstalled;

                bool hasBundledAnalyzer = content.IndexOf("Microsoft.Unity.Analyzers.dll", StringComparison.OrdinalIgnoreCase) >= 0;
                if (expectBundledAnalyzer && !hasBundledAnalyzer)
                {
                    return $"Editable '{fileName}' does not reference Microsoft.Unity.Analyzers.dll yet.";
                }
                if (!config.enableUnityRoslynAnalyzers && !(styleActive && config.styleGuide.roslyn.injectIntoEditableCsproj) && hasBundledAnalyzer)
                {
                    return $"Analyzer injection was disabled, but '{fileName}' still references Microsoft.Unity.Analyzers.dll.";
                }

                bool expectEditorConfig =
                    styleActive &&
                    config.styleGuide.roslyn.injectIntoEditableCsproj &&
                    File.Exists(Path.Combine(projectRoot, ".editorconfig"));
                bool hasEditorConfig =
                    content.IndexOf(".editorconfig\"", StringComparison.OrdinalIgnoreCase) >= 0;
                if (expectEditorConfig && !hasEditorConfig)
                {
                    return $"Editable '{fileName}' does not include <EditorConfigFiles> for the active Style Guide yet.";
                }

                if (content.IndexOf("<LangVersion>latest</LangVersion>", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    return $"'{fileName}' still uses '<LangVersion>latest</LangVersion>' instead of Unity's C# compiler version.";
                }

                if (content.IndexOf("<DesignTimeAssemblySearchPaths>{HintPathFromItem};{RawFileName}</DesignTimeAssemblySearchPaths>", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    return $"'{fileName}' uses deprecated narrow DesignTimeAssemblySearchPaths — re-sync to restore design-time references.";
                }

                if (content.IndexOf("<None Include=\"", StringComparison.OrdinalIgnoreCase) >= 0 &&
                    content.IndexOf(".dll\"", StringComparison.OrdinalIgnoreCase) >= 0 &&
                    content.IndexOf("<AssemblySearchPaths>", StringComparison.OrdinalIgnoreCase) < 0)
                {
                    return $"'{fileName}' lacks Unity assembly reference search-path isolation (can cause false CS0433 conflicts).";
                }

                bool expectEnforceBuild =
                    styleActive &&
                    config.styleGuide.roslyn.injectIntoEditableCsproj &&
                    config.styleGuide.roslyn.enforceCodeStyleInBuild;
                bool hasEnforceBuild =
                    content.IndexOf("<EnforceCodeStyleInBuild>true</EnforceCodeStyleInBuild>", StringComparison.OrdinalIgnoreCase) >= 0;
                if (expectEnforceBuild != hasEnforceBuild)
                {
                    return $"<EnforceCodeStyleInBuild> in '{fileName}' does not match current Style Guide Roslyn settings.";
                }
            }

            if (syncState.TryGetValue("csprojFingerprint", out object recObj) &&
                recObj is string recFp &&
                !string.IsNullOrEmpty(recFp))
            {
                string currentFp = ComputeCsprojFingerprint(projectRoot, config, styleActive);
                if (!string.Equals(currentFp, recFp, StringComparison.Ordinal))
                {
                    return "Roslyn analyzer or Style Guide .csproj settings changed since .csproj files were last generated.";
                }
            }

            return null;
        }

        private static string FindSampleEditableCsprojPath(string projectRoot, MonocleWorkspaceSync.SyncConfig config)
        {
            string slnPath = MonocleWorkspaceSync.ResolveSolutionFilePath(projectRoot);
            string slnText = File.Exists(slnPath) ? File.ReadAllText(slnPath, Encoding.UTF8) : null;

            bool IsActiveInSolution(string csprojFullPath)
            {
                if (!File.Exists(csprojFullPath)) return false;
                if (string.IsNullOrEmpty(slnText)) return true;
                string fileName = Path.GetFileName(csprojFullPath);
                return slnText.IndexOf(fileName, StringComparison.OrdinalIgnoreCase) >= 0;
            }

            if (config.styleGuide.scope.applyToAssets)
            {
                foreach (string defaultAsm in new[] { "Assembly-CSharp.csproj", "Assembly-CSharp-Editor.csproj" })
                {
                    string candidate = Path.Combine(projectRoot, defaultAsm);
                    if (IsActiveInSolution(candidate)) return candidate;
                }

                string assetsDir = Path.Combine(projectRoot, "Assets");
                if (Directory.Exists(assetsDir))
                {
                    foreach (string asmdef in MonocleWorkspaceSync.EnumerateActiveAsmdefFiles(assetsDir))
                    {
                        string asmName = ReadAsmdefNameSafe(asmdef);
                        if (string.IsNullOrEmpty(asmName)) continue;
                        string candidate = Path.Combine(projectRoot, $"{asmName}.csproj");
                        if (IsActiveInSolution(candidate)) return candidate;
                    }
                }
            }

            return null;
        }

        private static string DetectStyleGuideDrift(
            string projectRoot,
            MonocleWorkspaceSync.SyncConfig config,
            string backendId,
            bool styleActive,
            List<DiscoveredPackSummary> packs,
            Dictionary<string, object> syncState)
        {
            if (!styleActive)
            {
                if (syncState.TryGetValue("styleActive", out object prevActiveObj) && prevActiveObj is bool prevActive && prevActive)
                {
                    return "Style Guide was deactivated since last sync — run Style Guide Sync to update compiler shims.";
                }
                return null;
            }

            string preset = MonocleStyleSync.NormalizePreset(config.styleGuide.preset);
            bool expectsEditorConfig = !string.Equals(preset, "none", StringComparison.OrdinalIgnoreCase) ||
                                       packs.Any(p => p.HasEditorConfig) ||
                                       File.Exists(Path.Combine(projectRoot, MonocleStyleSync.ProjectOverrideEditorConfigRelPath));

            if (expectsEditorConfig)
            {
                string ecPath = Path.Combine(projectRoot, ".editorconfig");
                if (!File.Exists(ecPath) ||
                    File.ReadAllText(ecPath, Encoding.UTF8).IndexOf(MonocleStyleSync.HashStyleBeginPrefix, StringComparison.Ordinal) < 0)
                {
                    return "'.editorconfig' does not contain Monocle's managed Style Guide block yet.";
                }

                if (config.styleGuide.roslyn.syncUnityEditorCompilerConfig)
                {
                    string globalCfg = Path.Combine(projectRoot, MonocleStyleSync.GlobalAnalyzerConfigRelPath);
                    if (!File.Exists(globalCfg))
                    {
                        return $"'{MonocleStyleSync.GlobalAnalyzerConfigRelPath}' has not been generated yet.";
                    }
                }
            }

            if (config.styleGuide.verifier.exportTopologyManifest)
            {
                string topoRel = string.IsNullOrWhiteSpace(config.styleGuide.verifier.topologyPath)
                    ? ".monocle/topology.json"
                    : config.styleGuide.verifier.topologyPath.Trim().Replace('\\', '/');
                string topoFull = MonocleWorkspaceSync.NormalizePath(Path.Combine(projectRoot, topoRel));
                if (MonocleWorkspaceSync.IsSubPathOf(topoFull, projectRoot) && !File.Exists(topoFull))
                {
                    return $"Topology manifest '{topoRel}' has not been exported yet.";
                }
            }

            HashSet<string> targets = MonocleStyleSync.ResolveActiveAgentTargets(projectRoot, config.styleGuide.agents, forceAllTargets: false);
            bool expectsAgentsMd = (targets.Contains("agents-md") || targets.Contains("claude") || targets.Contains("cursor")) &&
                                   (!string.Equals(preset, "none", StringComparison.OrdinalIgnoreCase) ||
                                    packs.Any(p => p.HasAgentRules) ||
                                    File.Exists(Path.Combine(projectRoot, MonocleStyleSync.ProjectOverrideMarkdownRelPath)));
            if (expectsAgentsMd)
            {
                string agentsPath = Path.Combine(projectRoot, "AGENTS.md");
                if (!File.Exists(agentsPath) ||
                    File.ReadAllText(agentsPath, Encoding.UTF8).IndexOf(MonocleStyleSync.HtmlStyleBeginPrefix, StringComparison.Ordinal) < 0)
                {
                    return "'AGENTS.md' has not been synced with the active Style Guide rules yet.";
                }
            }

            if (syncState.TryGetValue("styleFingerprint", out object recObj) &&
                recObj is string recFp &&
                !string.IsNullOrEmpty(recFp))
            {
                string currentFp = ComputeStyleFingerprint(projectRoot, config, backendId, styleActive);
                if (!string.Equals(currentFp, recFp, StringComparison.Ordinal))
                {
                    return "Style Guide settings or ProjectSettings/MonocleStyle.* overrides changed since last Style Guide sync.";
                }
            }

            return null;
        }

        private static string DetectAgentSyncDrift(
            string projectRoot,
            MonocleWorkspaceSync.SyncConfig config,
            string backendId,
            string shippedExtVersion,
            bool mcpServerSynced,
            bool mcpEntryExists,
            Dictionary<string, object> syncState)
        {
            if (!mcpEntryExists)
            {
                return $"Built-in MCP server '{MonocleAgentSync.McpEntryRelativePath}' has not been synced yet.";
            }

            if (!mcpServerSynced)
            {
                return $"'{MonocleAgentSync.McpEntryRelativePath}' differs from the current package bundle and needs to be re-synced.";
            }

            if (!File.Exists(Path.Combine(projectRoot, MonocleAgentSync.AgentContextRelativePath)))
            {
                return $"Agent context map '{MonocleAgentSync.AgentContextRelativePath}' has not been generated yet.";
            }

            if (!File.Exists(Path.Combine(projectRoot, ".agents", "skills", "monocle-unity", "SKILL.md")))
            {
                return "Built-in '.agents/skills/monocle-unity/SKILL.md' skill has not been synced yet.";
            }

            if (config.autoConfigureMcp)
            {
                if (!File.Exists(Path.Combine(projectRoot, ".mcp.json")) ||
                    !File.Exists(Path.Combine(projectRoot, ".agents", "plugins", "monocle-unity", "mcp_config.json")))
                {
                    return "Workspace MCP configuration files ('.mcp.json' / '.agents/plugins/monocle-unity/mcp_config.json') are missing.";
                }
            }

            if (syncState.TryGetValue("agentFingerprint", out object recObj) &&
                recObj is string recFp &&
                !string.IsNullOrEmpty(recFp))
            {
                string currentFp = ComputeAgentFingerprint(projectRoot, config, backendId, shippedExtVersion);
                if (!string.Equals(currentFp, recFp, StringComparison.Ordinal))
                {
                    return "Agent / MCP settings or UPM packages changed since last Agent sync.";
                }
            }

            return null;
        }

        // =====================================================================
        // Helpers
        // =====================================================================

        private sealed class DiscoveredPackSummary
        {
            public string Id;
            public string PackageName;
            public bool HasEditorConfig;
            public bool HasAgentRules;
        }

        private static List<DiscoveredPackSummary> DiscoverStylePackSummaries(
            IReadOnlyList<MonoclePackageDescriptor> packages,
            MonocleWorkspaceSync.StyleGuideConfig sg)
        {
            var list = new List<DiscoveredPackSummary>();
            if (sg == null || !sg.discoverFromUpmPackages || packages == null) return list;

            var explicitFilter = new HashSet<string>(
                (sg.stylePacks ?? new List<string>()).Where(s => !string.IsNullOrWhiteSpace(s)).Select(s => s.Trim()),
                StringComparer.OrdinalIgnoreCase);

            var seenDirs = new HashSet<string>(MonocleWorkspaceSync.PathStringComparer);
            foreach (MonoclePackageDescriptor pkg in packages)
            {
                if (pkg == null || pkg.IsModule || string.IsNullOrEmpty(pkg.ResolvedPath)) continue;
                string pkgRoot = MonocleWorkspaceSync.NormalizePath(pkg.ResolvedPath);
                if (!Directory.Exists(pkgRoot)) continue;

                string styleDir = null;
                foreach (string rel in new[] { "MonocleStyle~", "monoclestyle~", ".monocle-style" })
                {
                    string cand = Path.Combine(pkgRoot, rel);
                    if (Directory.Exists(cand) && File.Exists(Path.Combine(cand, "monocle.style.json")))
                    {
                        styleDir = MonocleWorkspaceSync.NormalizePath(cand);
                        break;
                    }
                }
                if (styleDir == null && File.Exists(Path.Combine(pkgRoot, "monocle.style.json")))
                {
                    styleDir = pkgRoot;
                }
                if (styleDir == null || !seenDirs.Add(styleDir)) continue;

                Dictionary<string, object> manifest = MonocleWorkspaceSync.LoadExistingJsonObject(
                    Path.Combine(styleDir, "monocle.style.json"),
                    backupOnParseError: false);
                if (manifest.Count == 0) continue;

                string packId = manifest.TryGetValue("id", out object idObj) && idObj is string idStr && !string.IsNullOrWhiteSpace(idStr)
                    ? idStr.Trim()
                    : pkg.Name;

                if (explicitFilter.Count > 0 && !explicitFilter.Contains(packId) && !explicitFilter.Contains(pkg.Name))
                {
                    continue;
                }

                bool hasEc = manifest.TryGetValue("csharp", out object csObj) &&
                             csObj is Dictionary<string, object> csDict &&
                             csDict.TryGetValue("editorConfig", out object ecObj) &&
                             ecObj is string ecRel &&
                             !string.IsNullOrWhiteSpace(ecRel) &&
                             File.Exists(Path.Combine(styleDir, ecRel.Trim()));

                bool hasRules = manifest.TryGetValue("agentInstructions", out object aiObj) &&
                                aiObj is Dictionary<string, object> aiDict &&
                                aiDict.TryGetValue("root", out object rObj) &&
                                rObj is string rRel &&
                                !string.IsNullOrWhiteSpace(rRel) &&
                                File.Exists(Path.Combine(styleDir, rRel.Trim()));

                list.Add(new DiscoveredPackSummary
                {
                    Id = packId,
                    PackageName = pkg.Name,
                    HasEditorConfig = hasEc,
                    HasAgentRules = hasRules
                });
            }

            return list;
        }

        private static void PopulateUpmAndPackageCounts(
            string projectRoot,
            string upmIndexPath,
            IReadOnlyList<MonoclePackageDescriptor> livePackages,
            MonocleProjectStateSnapshot snapshot)
        {
            if (File.Exists(upmIndexPath))
            {
                Dictionary<string, object> idx = MonocleWorkspaceSync.LoadExistingJsonObject(upmIndexPath, backupOnParseError: false);
                if (idx.TryGetValue("packages", out object pObj) && pObj is List<object> pList)
                {
                    snapshot.TotalUpmPackages = pList.Count;
                    int editable = 0;
                    foreach (object item in pList)
                    {
                        if (item is Dictionary<string, object> pd &&
                            pd.TryGetValue("isReadOnly", out object roObj) &&
                            roObj is bool rob &&
                            !rob)
                        {
                            editable++;
                        }
                    }
                    snapshot.EditableUpmPackages = editable;
                    snapshot.ReadOnlyUpmPackages = Math.Max(0, pList.Count - editable);
                }

                if (idx.TryGetValue("assemblies", out object aObj) && aObj is List<object> aList)
                {
                    snapshot.TotalAssemblies = aList.Count;
                }

                if (idx.TryGetValue("gitRepositories", out object gObj) && gObj is List<object> gList)
                {
                    snapshot.RegisteredGitRepoCount = gList.Count;
                }
                return;
            }

            string pkgCacheRoot = MonocleWorkspaceSync.NormalizePath(Path.Combine(projectRoot, "Library", "PackageCache"));
            int total = 0;
            int ed = 0;
            foreach (MonoclePackageDescriptor p in livePackages)
            {
                if (p == null) continue;
                total++;
                bool ro = (p.Source != PackageSource.Embedded && p.Source != PackageSource.Local) ||
                          (!string.IsNullOrEmpty(p.ResolvedPath) && MonocleWorkspaceSync.IsSubPathOf(p.ResolvedPath, pkgCacheRoot));
                if (!ro) ed++;
            }
            snapshot.TotalUpmPackages = total;
            snapshot.EditableUpmPackages = ed;
            snapshot.ReadOnlyUpmPackages = Math.Max(0, total - ed);
        }

        private static string ResolveActiveEditorCli(MonocleEditorTarget target, IMonocleIdeBackend backend)
        {
            if (target.IsEmpty || backend == null || backend == DormantIdeBackend.Instance) return null;

            string fromApp = MonocleWorkspaceSync.ResolveEditorCliFromAppPath(target.RawInstallationPath);
            if (!string.IsNullOrEmpty(fromApp) && File.Exists(fromApp)) return fromApp;

            if (!string.IsNullOrEmpty(target.NormalizedBinaryName))
            {
                string exeName = MonocleWorkspaceSync.IsWindows
                    ? target.NormalizedBinaryName + ".exe"
                    : target.NormalizedBinaryName;
                string onPath = MonocleAgentSync.FindSystemExecutable(exeName);
                if (!string.IsNullOrEmpty(onPath)) return onPath;
            }

            return null;
        }

        private static string ResolveRigorBinary(MonocleWorkspaceSync.StyleVerifierConfig verifier)
        {
            if (verifier != null && !string.IsNullOrWhiteSpace(verifier.rigorBinaryPath))
            {
                string explicitPath = verifier.rigorBinaryPath.Trim();
                return File.Exists(explicitPath) ? MonocleWorkspaceSync.NormalizePath(explicitPath) : null;
            }

            return MonocleAgentSync.FindSystemExecutable(MonocleWorkspaceSync.IsWindows ? "rigor.exe" : "rigor");
        }

        private static string BuildCsprojFlagsSummary(int mask)
        {
            if (mask < 0) return string.Empty;
            var flags = (MonocleCsprojGeneratorBridge.GenerationFlags)mask;
            bool emb = (flags & MonocleCsprojGeneratorBridge.GenerationFlags.Embedded) != 0;
            bool loc = (flags & MonocleCsprojGeneratorBridge.GenerationFlags.Local) != 0;
            return $" • Package .csproj: Embedded={(emb ? "On" : "Off")}, Local={(loc ? "On" : "Off")}";
        }

        private static string ReadAsmdefNameSafe(string asmdefPath)
        {
            try
            {
                string raw = MonocleWorkspaceSync.StripJsonComments(File.ReadAllText(asmdefPath, Encoding.UTF8));
                if (MonocleWorkspaceSync.MiniJson.Deserialize(raw) is Dictionary<string, object> dict &&
                    dict.TryGetValue("name", out object nObj) &&
                    nObj is string ns &&
                    !string.IsNullOrWhiteSpace(ns))
                {
                    return ns.Trim();
                }
            }
            catch
            {
                // Fall back to file stem
            }
            return Path.GetFileNameWithoutExtension(asmdefPath);
        }

        private static bool ComputeIsStyleActiveSafe(MonocleWorkspaceSync.SyncConfig cfg)
        {
            if (cfg?.styleGuide == null) return false;
            if (cfg.styleGuide.enabled) return true;
            try
            {
                UnityEditor.PackageManager.PackageInfo[] pkgs = GetRegisteredPackagesECall();
                List<MonocleStyleSync.DiscoveredStylePack> packs = MonocleStyleSync.DiscoverUpmStylePacks(pkgs, cfg.styleGuide);
                return MonocleStyleSync.IsStyleGuideActive(cfg.styleGuide, packs);
            }
            catch
            {
                return cfg.styleGuide.enabled;
            }
        }

        [MethodImpl(MethodImplOptions.NoInlining)]
        private static UnityEditor.PackageManager.PackageInfo[] GetRegisteredPackagesECall() =>
            UnityEditor.PackageManager.PackageInfo.GetAllRegisteredPackages();

        private static bool FilesHaveIdenticalBytes(string pathA, string pathB)
        {
            try
            {
                var fiA = new FileInfo(pathA);
                var fiB = new FileInfo(pathB);
                if (!fiA.Exists || !fiB.Exists || fiA.Length != fiB.Length) return false;
                return File.ReadAllBytes(pathA).SequenceEqual(File.ReadAllBytes(pathB));
            }
            catch
            {
                return false;
            }
        }

        private static string ComputeFileHashOrMissing(string path)
        {
            if (string.IsNullOrEmpty(path) || !File.Exists(path)) return "missing";
            try
            {
                byte[] bytes = File.ReadAllBytes(path);
                using SHA256 sha = SHA256.Create();
                byte[] digest = sha.ComputeHash(bytes);
                return BitConverter.ToString(digest, 0, 8).Replace("-", string.Empty).ToLowerInvariant();
            }
            catch
            {
                return "unreadable";
            }
        }

        private static string ComputeShortSha256(string input)
        {
            using SHA256 sha = SHA256.Create();
            byte[] digest = sha.ComputeHash(Encoding.UTF8.GetBytes(input ?? string.Empty));
            return BitConverter.ToString(digest, 0, 12).Replace("-", string.Empty).ToLowerInvariant();
        }

        private static int ParseMajorVersion(string unityVersion)
        {
            if (string.IsNullOrWhiteSpace(unityVersion)) return 0;
            int dot = unityVersion.IndexOf('.');
            string head = dot > 0 ? unityVersion.Substring(0, dot) : unityVersion;
            return int.TryParse(head, NumberStyles.Integer, CultureInfo.InvariantCulture, out int major) ? major : 0;
        }

        private static string SafeGetUnityVersion()
        {
            try { return GetUnityVersionECall(); }
            catch { return string.Empty; }
        }

        [MethodImpl(MethodImplOptions.NoInlining)]
        private static string GetUnityVersionECall() => Application.unityVersion ?? string.Empty;

        private static bool SafeGetIsCompiling()
        {
            try { return GetIsCompilingECall(); }
            catch { return false; }
        }

        [MethodImpl(MethodImplOptions.NoInlining)]
        private static bool GetIsCompilingECall() => EditorApplication.isCompiling;

        private static bool SafeGetScriptCompilationFailed()
        {
            try { return GetScriptCompilationFailedECall(); }
            catch { return false; }
        }

        [MethodImpl(MethodImplOptions.NoInlining)]
        private static bool GetScriptCompilationFailedECall() => EditorUtility.scriptCompilationFailed;

        private static string SafeResolveExtensionSourceDir(string projectRoot)
        {
            try { return MonocleWorkspaceSync.ResolveMonocleExtensionSourceDir(projectRoot); }
            catch
            {
                string fallback = Path.Combine(projectRoot, "Packages", "com.moritzwundke.monocle", "VSCodeExtension~");
                return Directory.Exists(fallback) ? fallback : null;
            }
        }
    }
}
