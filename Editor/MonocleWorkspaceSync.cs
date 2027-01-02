using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net.Http;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using Unity.CodeEditor;
using UnityEditor;
using UnityEditor.PackageManager;
using UnityEngine;
using Debug = UnityEngine.Debug;

namespace MoritzWundke.Monocle.Editor
{
    [InitializeOnLoad]
    public sealed class MonocleWorkspaceSync : AssetPostprocessor
    {
        internal const string ConfigRelativePath = "ProjectSettings/Monocle.json";
        internal const string UpmIndexRelativePath = "Library/Monocle/upm-packages.json";
        internal const string AnalyzerDllRelativePath = "Library/Monocle/Analyzers/Microsoft.Unity.Analyzers.dll";
        internal const string SyncStateRelativePath = "Library/Monocle/sync-state.json";
        internal const string ZedExtensionBundleRelativeDir = "Library/Monocle/zed-extension";
        internal const string SchemasRelativeDir = "Library/Monocle/schemas";
        internal const string ZedUpmPackagesHubFolderName = "UPM Packages";
        internal static string ZedWorkspacesBaseDirOverrideForTesting;
        internal static string ZedExtensionsDirOverrideForTesting;
        private const string FallbackAnalyzerVersion = "1.22.0";

        // Heavy generated/binary Unity Library subdirectories excluded from IDE file trees, search, and watchers
        // when showLibraryFolder is enabled (keeping Library/Monocle, Library/PackageCache, logs, and JSON metadata visible).
        internal static readonly string[] HeavyLibraryCacheSubfolders =
        {
            "Artifacts",
            "Bee",
            "BurstCache",
            "Il2cppBuildCache",
            "metadata",
            "PlayerDataCache",
            "ScriptAssemblies",
            "ShaderCache",
            "StateCache"
        };

        internal static volatile bool IsAnalyzerInstallInProgress;

        internal static List<string> DefaultStyleExcludedPaths() => new List<string>
        {
            "**/*.g.cs",
            "**/*.gen.cs",
            "**/AssemblyMonoScriptTypes*.cs",
            "Assets/ThirdParty/**"
        };

        internal static List<string> DefaultStyleAgentTargets() => new List<string>
        {
            "agents-md",
            "claude",
            "cursor",
            "windsurf",
            "copilot",
            "antigravity"
        };

        [Serializable]
        internal sealed class StyleScopeConfig
        {
            public bool applyToAssets = true;
            public bool applyToEditablePackages = true;
            public bool excludeReadOnlyPackages = true;
            public List<string> excludedPaths = DefaultStyleExcludedPaths();
        }

        [Serializable]
        internal sealed class StyleRoslynConfig
        {
            public bool injectIntoEditableCsproj = true;
            public bool bundleUnityAnalyzers = true;
            public bool syncUnityEditorCompilerConfig = true;
            public bool enforceCodeStyleInBuild = false;
        }

        [Serializable]
        internal sealed class StyleAgentsConfig
        {
            public string mode = "detected";
            public List<string> targets = DefaultStyleAgentTargets();
            public bool emitPackageScopedRules = true;
            public bool gitIgnoreGeneratedAdapters = true;
        }

        [Serializable]
        internal sealed class StyleVerifierConfig
        {
            public bool exportTopologyManifest = true;
            public string topologyPath = ".monocle/topology.json";
            public string provider = "rigor";
            public string rigorBinaryPath = "";
            public bool runOnPreCheck = true;
        }

        [Serializable]
        internal sealed class StyleGuideConfig
        {
            public bool enabled = false;
            public bool autoActivateOnStylePack = true;
            public string preset = "unity-modern";
            public bool discoverFromUpmPackages = true;
            public List<string> stylePacks = new List<string>();
            public StyleScopeConfig scope = new StyleScopeConfig();
            public StyleRoslynConfig roslyn = new StyleRoslynConfig();
            public StyleAgentsConfig agents = new StyleAgentsConfig();
            public StyleVerifierConfig verifier = new StyleVerifierConfig();
        }

        [Serializable]
        internal sealed class WorktreesConfig
        {
            public bool enabled = true;
            public string uwtScriptPath = "";
            public string defaultParentDir = "..";
            public string sharedLocalPackagesPolicy = "readonly";
            public int goldenDriftCommitThreshold = 50;
            public bool autoReopenUnityAfterSeed = true;
            public bool autoConfigureAgentHooks = true;
        }

        [Serializable]
        internal sealed class SyncConfig
        {
            public bool autoSyncOnSlnGeneration = true;
            public bool includeEmbeddedPackages = true;
            public bool includeReadOnlyPackages = true;
            public bool includeTransitivePackages = true;
            public bool includeUnityModules = false;
            public bool showLibraryFolder = true;
            public bool registerGitRepositories = true;
            public bool registerGitRepositoriesWithoutRemotes = true;
            public bool enforceReadOnlyPackages = true;
            public bool injectUnityAttachLaunchConfig = true;
            public bool enableLiveBridge = true;
            public bool enableUnityRoslynAnalyzers = true;
            public bool enableAgentIntegration = true;
            public bool autoConfigureMcp = true;
            public bool harvestPackageSkills = true;
            public bool autoConfigureUnityCli = true;
            public List<string> excludedPackages = new List<string>
            {
                "com.moritzwundke.monocle"
            };
            public WorktreesConfig worktrees = new WorktreesConfig();
            public StyleGuideConfig styleGuide = new StyleGuideConfig();
        }

        static MonocleWorkspaceSync()
        {
            Events.registeredPackages += OnRegisteredPackages;
            EditorApplication.delayCall += () =>
            {
                if (!MonocleIdeRouter.IsEnabled) return;
                SyncIfAutoEnabled(slnPathOverride: null, slnContentOverride: null);
            };
        }

        private static void OnRegisteredPackages(PackageRegistrationEventArgs args)
        {
            if (!MonocleIdeRouter.IsEnabled) return;

            if ((args.added != null && args.added.Count > 0) ||
                (args.removed != null && args.removed.Count > 0) ||
                (args.changedTo != null && args.changedTo.Count > 0))
            {
                EditorApplication.delayCall += () =>
                {
                    if (!MonocleIdeRouter.IsEnabled) return;
                    SyncIfAutoEnabled(slnPathOverride: null, slnContentOverride: null);
                };
            }
        }

        public static string OnGeneratedSlnSolution(string path, string content)
        {
            if (!MonocleIdeRouter.IsEnabled) return content;
            SyncIfAutoEnabled(slnPathOverride: path, slnContentOverride: content);
            return content;
        }

        public static string OnGeneratedCSProject(string path, string content)
        {
            try
            {
                if (!MonocleIdeRouter.IsEnabled) return content;
                if (string.IsNullOrEmpty(content)) return content;
                string projectRoot = GetProjectRoot();
                SyncConfig config = LoadOrCreateConfig(projectRoot, createIfMissing: false);
                if (config == null) return content;
                return MonocleStyleSync.InjectGeneratedCsProject(projectRoot, config, path, content);
            }
            catch
            {
                return content;
            }
        }

        public static void OnGeneratedCSProjectFiles()
        {
            if (!MonocleIdeRouter.IsEnabled) return;
            try
            {
                string projectRoot = GetProjectRoot();
                SyncConfig cfg = LoadOrCreateConfig(projectRoot, createIfMissing: false);
                MonocleProjectStateInspector.RecordCsprojSynced(projectRoot, cfg);
            }
            catch
            {
                // Best-effort sync state update
            }
            SyncIfAutoEnabled(slnPathOverride: null, slnContentOverride: null);
        }

        private static void SyncIfAutoEnabled(string slnPathOverride, string slnContentOverride)
        {
            if (!MonocleIdeRouter.IsEnabled) return;

            try
            {
                string projectRoot = GetProjectRoot();
                SyncConfig config = LoadOrCreateConfig(projectRoot, createIfMissing: false);
                if (config.autoSyncOnSlnGeneration)
                {
                    SyncWorkspace(silent: true, slnPathOverride: slnPathOverride, slnContentOverride: slnContentOverride);
                }
            }
            catch (Exception ex)
            {
                Debug.LogWarning($"[Monocle] Failed to sync IDE workspace: {ex.Message}");
            }
        }

        [MenuItem("Assets/Monocle/Sync Workspace Now", priority = 1050)]
        public static void SyncWorkspaceMenu()
        {
            SyncWorkspace(silent: false, slnPathOverride: null, slnContentOverride: null);
        }

        [MenuItem("Assets/Monocle/Sync Workspace Now", true)]
        private static bool ValidateSyncWorkspaceMenu() =>
            MonocleIdeRouter.HasCapability(MonocleIdeCapabilities.WorkspaceSync);

        [MenuItem("Assets/Monocle/Open Workspace in IDE", priority = 1051)]
        public static void OpenWorkspaceInIdeMenu()
        {
            if (!MonocleIdeRouter.RequestOpenProject())
            {
                Debug.LogWarning("[Monocle] Could not launch configured External Script Editor. Check Edit > Preferences > External Tools.");
            }
        }

        [MenuItem("Assets/Monocle/Open Workspace in IDE", true)]
        private static bool ValidateOpenWorkspaceInIdeMenu() =>
            MonocleIdeRouter.HasCapability(MonocleIdeCapabilities.MultiRootCliOpen);

        [MenuItem("Assets/Monocle/Create or Edit Config", priority = 1052)]
        public static void CreateOrEditConfigMenu()
        {
            string projectRoot = GetProjectRoot();
            LoadOrCreateConfig(projectRoot, createIfMissing: true);
            string fullConfigPath = Path.Combine(projectRoot, ConfigRelativePath);
            EditorUtility.OpenWithDefaultApp(fullConfigPath);
        }

        [MenuItem("Assets/Monocle/Install or Update IDE Extension", priority = 1054)]
        public static void InstallVsCodeExtensionMenu()
        {
            if (MonocleIdeRouter.HasCapability(MonocleIdeCapabilities.VsixExtension) ||
                MonocleIdeRouter.HasCapability(MonocleIdeCapabilities.CompanionExtension))
            {
                MonocleIdeRouter.RequestExtensionInstall();
                return;
            }

            Debug.Log("[Monocle] Companion IDE extension applies only to editors with an installable Monocle extension (VS Code & VSIX forks, RSCode, Zed).");
        }

        [MenuItem("Assets/Monocle/Install or Update IDE Extension", true)]
        private static bool ValidateInstallVsCodeExtensionMenu() =>
            MonocleIdeRouter.HasCapability(MonocleIdeCapabilities.VsixExtension) ||
            MonocleIdeRouter.HasCapability(MonocleIdeCapabilities.CompanionExtension);

        [MenuItem("Assets/Monocle/Install or Update Unity Roslyn Analyzers", priority = 1056)]
        public static void InstallUnityAnalyzersMenu()
        {
            string projectRoot = GetProjectRoot();
            if (TryDownloadUnityAnalyzers(projectRoot, out string version, out string error))
            {
                MonocleStyleSync.InvalidateCsprojCache();
                RegenerateProjectFilesAndSync(silent: true);
                Debug.Log($"[Monocle] Installed Microsoft.Unity.Analyzers v{version} into '{AnalyzerDllRelativePath}' and updated .csproj files.");
            }
            else
            {
                Debug.LogWarning($"[Monocle] Failed to install Microsoft.Unity.Analyzers: {error}");
            }
        }

        [MenuItem("Assets/Monocle/Install or Update Unity Roslyn Analyzers", true)]
        private static bool ValidateInstallUnityAnalyzersMenu() => MonocleIdeRouter.IsEnabled;

        [MenuItem("Assets/Monocle/Monocle Project Settings...", priority = 1079)]
        public static void OpenMonocleProjectSettingsMenu()
        {
            SettingsService.OpenProjectSettings("Project/Monocle");
        }

        [MenuItem("Assets/Monocle/Monocle Preferences...", priority = 1080)]
        public static void OpenMonoclePreferencesMenu()
        {
            SettingsService.OpenUserPreferences("Preferences/Monocle");
        }

        internal static void InstallUnityAnalyzersAsync(Action<bool, string> onCompleted = null)
        {
            if (IsAnalyzerInstallInProgress) return;
            IsAnalyzerInstallInProgress = true;
            string projectRoot = GetProjectRoot();

            ThreadPool.QueueUserWorkItem(_ =>
            {
                bool ok = TryDownloadUnityAnalyzers(projectRoot, out string version, out string error);
                EditorApplication.delayCall += () =>
                {
                    IsAnalyzerInstallInProgress = false;
                    if (ok)
                    {
                        RegenerateProjectFilesAndSync(silent: true);
                        Debug.Log($"[Monocle] Installed Microsoft.Unity.Analyzers v{version} into '{AnalyzerDllRelativePath}' and updated .csproj files.");
                        onCompleted?.Invoke(true, version);
                    }
                    else
                    {
                        Debug.LogWarning($"[Monocle] Failed to install Microsoft.Unity.Analyzers: {error}");
                        onCompleted?.Invoke(false, error);
                    }
                };
            });
        }

        internal static void RegenerateProjectFilesAndSync(bool silent = false)
        {
            // Flush cached analyzer paths & assembly list BEFORE SyncAll triggers OnGeneratedCSProject
            MonocleStyleSync.InvalidateCsprojCache();

            bool syncedViaCurrentEditor = false;
            try
            {
                IExternalCodeEditor current = CodeEditor.CurrentEditor;
                if (current != null)
                {
                    current.SyncAll();
                    syncedViaCurrentEditor = ReferenceEquals(current, MonocleExternalCodeEditor.Instance);
                }
            }
            catch
            {
                // Ignore if no external editor active
            }

            try
            {
                if (!syncedViaCurrentEditor && MonocleCsprojGeneratorBridge.IsGeneratorAvailable)
                {
                    MonocleCsprojGeneratorBridge.SyncAll();
                }
            }
            catch
            {
                // Ignore generator fallback failures
            }

            string projectRoot = GetProjectRoot();
            MonocleStyleSync.PurgeStaleMsBuildDesignTimeCaches(projectRoot);
            SyncConfig config = LoadOrCreateConfig(projectRoot, createIfMissing: false);
            MonocleProjectStateInspector.RecordCsprojSynced(projectRoot, config);
            SyncWorkspace(silent: silent, slnPathOverride: null, slnContentOverride: null);
        }

        internal static void InstallVsixPackage(
            MonocleEditorTarget target,
            string projectRoot,
            bool alsoBroadcastAllEditors)
        {
            if (!TryBuildVsixPackage(projectRoot, out string vsixPath, out string extVersion, out string error))
            {
                Debug.LogWarning($"[Monocle] Failed to package IDE extension: {error}");
                return;
            }

            List<string> installedTargets = TryInstallVsixIntoTargetAndDetectedEditors(
                target,
                vsixPath,
                alsoInstallIntoOtherDetectedEditors: alsoBroadcastAllEditors);

            if (installedTargets.Count > 0)
            {
                Debug.Log(
                    $"[Monocle] Installed monocle-vscode v{extVersion} into: {string.Join(", ", installedTargets)}. Run 'Developer: Reload Window' in your editor to activate.");
            }
            else
            {
                if (!Application.isBatchMode)
                {
                    EditorUtility.RevealInFinder(vsixPath);
                }
                Debug.Log(
                    $"[Monocle] Built '{vsixPath}' (v{extVersion}). In your IDE, run 'Extensions: Install from VSIX...' and select this file.");
            }
        }

        internal static string GetShippedExtensionVersion(string projectRoot)
        {
            try
            {
                string extDir = ResolveMonocleExtensionSourceDir(projectRoot);
                if (!string.IsNullOrEmpty(extDir))
                {
                    string pkgJson = Path.Combine(extDir, "package.json");
                    if (File.Exists(pkgJson) &&
                        MiniJson.Deserialize(StripJsonComments(File.ReadAllText(pkgJson, Encoding.UTF8))) is Dictionary<string, object> dict &&
                        dict.TryGetValue("version", out object vObj) &&
                        vObj is string vs &&
                        !string.IsNullOrWhiteSpace(vs))
                    {
                        return vs.Trim();
                    }
                }
            }
            catch
            {
                // Fall back to default version below
            }
            return "0.9.0";
        }

        internal static string GetInstalledAnalyzerVersion(string projectRoot)
        {
            string dllPath = Path.Combine(projectRoot, AnalyzerDllRelativePath);
            if (!File.Exists(dllPath)) return null;

            try
            {
                string verFile = Path.Combine(Path.GetDirectoryName(dllPath)!, "version.txt");
                if (File.Exists(verFile))
                {
                    string ver = File.ReadAllText(verFile, Encoding.UTF8).Trim();
                    if (!string.IsNullOrEmpty(ver)) return ver;
                }

                FileVersionInfo fvi = FileVersionInfo.GetVersionInfo(dllPath);
                if (!string.IsNullOrWhiteSpace(fvi.ProductVersion))
                {
                    string pv = fvi.ProductVersion.Trim();
                    int plusIdx = pv.IndexOf('+');
                    return plusIdx > 0 ? pv.Substring(0, plusIdx) : pv;
                }
            }
            catch
            {
                // Fall back to generic marker
            }

            return "installed";
        }

        internal static bool TryDownloadUnityAnalyzers(string projectRoot, out string installedVersion, out string error)
        {
            installedVersion = null;
            error = null;

            try
            {
                using var http = new HttpClient
                {
                    Timeout = TimeSpan.FromSeconds(25)
                };

                string targetVersion = FallbackAnalyzerVersion;
                try
                {
                    string indexJson = http
                        .GetStringAsync("https://api.nuget.org/v3-flatcontainer/microsoft.unity.analyzers/index.json")
                        .GetAwaiter()
                        .GetResult();
                    if (MiniJson.Deserialize(indexJson) is Dictionary<string, object> indexObj &&
                        indexObj.TryGetValue("versions", out object versObj) &&
                        versObj is List<object> versList)
                    {
                        string latestStable = versList
                            .OfType<string>()
                            .LastOrDefault(v => !string.IsNullOrWhiteSpace(v) && !v.Contains("-"));
                        if (!string.IsNullOrEmpty(latestStable))
                        {
                            targetVersion = latestStable.Trim();
                        }
                    }
                }
                catch
                {
                    // Fall back to known stable version if NuGet version index call fails
                }

                string lowerVer = targetVersion.ToLowerInvariant();
                string nupkgUrl = $"https://api.nuget.org/v3-flatcontainer/microsoft.unity.analyzers/{lowerVer}/microsoft.unity.analyzers.{lowerVer}.nupkg";
                byte[] nupkgBytes = http.GetByteArrayAsync(nupkgUrl).GetAwaiter().GetResult();

                using var ms = new MemoryStream(nupkgBytes);
                using var zip = new ZipArchive(ms, ZipArchiveMode.Read);
                ZipArchiveEntry dllEntry = zip.Entries.FirstOrDefault(e =>
                    e.FullName.EndsWith("/Microsoft.Unity.Analyzers.dll", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(e.FullName, "Microsoft.Unity.Analyzers.dll", StringComparison.OrdinalIgnoreCase));

                if (dllEntry == null)
                {
                    error = "Could not locate Microsoft.Unity.Analyzers.dll inside downloaded NuGet archive.";
                    return false;
                }

                string destDllPath = Path.Combine(projectRoot, AnalyzerDllRelativePath);
                string destDir = Path.GetDirectoryName(destDllPath)!;
                Directory.CreateDirectory(destDir);

                string tmpPath = destDllPath + ".tmp";
                using (Stream entryStream = dllEntry.Open())
                using (FileStream outStream = new FileStream(tmpPath, FileMode.Create, FileAccess.Write))
                {
                    entryStream.CopyTo(outStream);
                }

                if (File.Exists(destDllPath)) File.Delete(destDllPath);
                File.Move(tmpPath, destDllPath);
                File.WriteAllText(Path.Combine(destDir, "version.txt"), targetVersion + "\n", new UTF8Encoding(false));

                installedVersion = targetVersion;
                return true;
            }
            catch (Exception ex)
            {
                error = ex.Message;
                return false;
            }
        }

        [MenuItem("Assets/Monocle/Diagnose Solution & IDE Integration", priority = 1053)]
        public static void DiagnoseSlnMenu()
        {
            Debug.Log(BuildSolutionAndIdeDiagnosticReport());
        }

        internal static string BuildSolutionAndIdeDiagnosticReport()
        {
            MonocleIdeRouter.RefreshActiveIde(triggerSync: false);
            string projectRoot = GetProjectRoot();
            string slnPath = ResolveSolutionFilePath(projectRoot);
            string slnFileName = Path.GetFileName(slnPath);
            IMonocleIdeBackend activeBackend = MonocleIdeRouter.CurrentBackend ?? DormantIdeBackend.Instance;
            MonocleEditorTarget target = MonocleIdeRouter.CurrentTarget;

            var report = new StringBuilder();
            report.AppendLine("[Monocle] IDE Integration & Solution Diagnostic Report:");
            report.AppendLine($"  - Configured External Editor: {(target.IsEmpty ? "Open by file extension (Unity Internal)" : target.RawInstallationPath)}");
            report.AppendLine($"  - Active Monocle IDE Module: {activeBackend.DisplayName} [{activeBackend.Id}] (Assembly: {activeBackend.GetType().Assembly.GetName().Name})");
            report.AppendLine($"  - Discovered IDE Modules ({MonocleIdeRouter.RegisteredBackends.Count}): {string.Join(", ", MonocleIdeRouter.RegisteredBackends.Select(b => $"{b.Id} (p={b.Priority})"))}");

            if (!MonocleIdeRouter.IsEnabled)
            {
                activeBackend.AppendIdeDiagnostics(target, projectRoot, report);
                return report.ToString();
            }

            // 1. Check Visual Studio Editor package (drives SDK-style .csproj generation for VS Code, RSCode, and Zed)
            UnityEditor.PackageManager.PackageInfo[] allPackages = UnityEditor.PackageManager.PackageInfo.GetAllRegisteredPackages();
            UnityEditor.PackageManager.PackageInfo vsPkg = allPackages.FirstOrDefault(p => p.name == "com.unity.ide.visualstudio");
            UnityEditor.PackageManager.PackageInfo oldVsCodePkg = allPackages.FirstOrDefault(p => p.name == "com.unity.ide.vscode");

            if (oldVsCodePkg != null && MonocleIdeRouter.HasCapability(MonocleIdeCapabilities.CSharpDevKitDiagnostics))
            {
                report.AppendLine($"  - WARNING: Deprecated 'com.unity.ide.vscode' ({oldVsCodePkg.version}) is installed. Remove it and use 'com.unity.ide.visualstudio' (2.0.22+) for C# Dev Kit.");
            }
            else if (oldVsCodePkg != null)
            {
                report.AppendLine($"  - WARNING: Deprecated 'com.unity.ide.vscode' ({oldVsCodePkg.version}) is installed. Prefer 'com.unity.ide.visualstudio' (2.0.20+) for modern SDK-style .csproj files.");
            }

            if (vsPkg == null)
            {
                report.AppendLine("  - ERROR: 'com.unity.ide.visualstudio' is NOT installed. Install it via Package Manager so Unity generates modern SDK-style .csproj files for Roslyn.");
            }
            else
            {
                report.AppendLine($"  - OK: 'com.unity.ide.visualstudio' v{vsPkg.version} detected.");
            }

            // 2. Check solution file (.slnx or .sln) existence and whether local/embedded packages have .csproj entries
            if (!File.Exists(slnPath))
            {
                report.AppendLine($"  - ERROR: Solution file '{slnFileName}' not found. Go to Edit > Preferences > External Tools and click 'Regenerate project files'.");
            }
            else
            {
                report.AppendLine($"  - OK: Solution file '{slnFileName}' detected.");
                string slnText = File.ReadAllText(slnPath, Encoding.UTF8);
                var targetPkgs = allPackages.Where(p => p.source == PackageSource.Local || p.source == PackageSource.Embedded).ToList();
                int missingCount = 0;

                foreach (var pkg in targetPkgs)
                {
                    string[] asmdefs = Directory.Exists(pkg.resolvedPath)
                        ? EnumerateActiveAsmdefFiles(pkg.resolvedPath).ToArray()
                        : Array.Empty<string>();

                    if (asmdefs.Length == 0)
                    {
                        report.AppendLine($"  - INFO: {pkg.source} package '{pkg.name}' has no .asmdef files (Unity will not generate a .csproj for code-less packages).");
                        continue;
                    }

                    bool foundInSln = asmdefs.Any(a => IsAsmdefInSolution(a, slnText));

                    if (!foundInSln)
                    {
                        missingCount++;
                        report.AppendLine($"  - MISSING IN SOLUTION: {pkg.source} package '{pkg.name}' has .asmdef files, but no matching .csproj is in '{slnFileName}'.");
                    }
                    else
                    {
                        report.AppendLine($"  - OK: {pkg.source} package '{pkg.name}' is linked in '{slnFileName}'.");
                    }
                }

                if (missingCount > 0)
                {
                    report.AppendLine("  -> FIX: Open Edit > Project Settings > Monocle (or Preferences > External Tools), enable 'Embedded packages' and 'Local packages' under 'Generate .csproj files for', and regenerate project files.");
                }
            }

            // 3. Append active IDE backend diagnostics (C# Dev Kit, RSCode Open VSX, Zed .zed/ configs, or third-party module)
            MonocleIdeRouter.TryInvoke(
                activeBackend,
                b => b.AppendIdeDiagnostics(target, projectRoot, report),
                "AppendIdeDiagnostics");

            return report.ToString();
        }

        public static void SyncWorkspace(bool silent, string slnPathOverride, string slnContentOverride)
        {
            MonocleIdeRouter.RefreshActiveIde(triggerSync: false);
            if (!MonocleIdeRouter.IsEnabled)
            {
                if (!silent)
                {
                    Debug.Log("[Monocle] Workspace sync skipped: Monocle is paused because an unsupported External Script Editor is selected.");
                }
                return;
            }

            string projectRoot = GetProjectRoot();
            string projectName = Path.GetFileName(projectRoot);
            string upmIndexPath = Path.Combine(projectRoot, UpmIndexRelativePath);

            string packageCacheRoot = NormalizePath(Path.Combine(projectRoot, "Library", "PackageCache"));
            string editorContentsRoot = !string.IsNullOrEmpty(EditorApplication.applicationContentsPath)
                ? NormalizePath(EditorApplication.applicationContentsPath)
                : string.Empty;
            string builtInPackagesRoot = !string.IsNullOrEmpty(editorContentsRoot)
                ? NormalizePath(Path.Combine(editorContentsRoot, "Resources", "PackageManager", "BuiltInPackages"))
                : string.Empty;

            SyncConfig config = LoadOrCreateConfig(projectRoot, createIfMissing: !silent);
            MonocleGitWorktreeInfo wtInfo = MonocleWorktreeManager.InspectGitWorktree(projectRoot);
            bool lockSharedExternalLocalPackages =
                config.worktrees != null &&
                config.worktrees.enabled &&
                wtInfo.IsLinkedWorktree &&
                !string.Equals(config.worktrees.sharedLocalPackagesPolicy, "writable", StringComparison.OrdinalIgnoreCase);

            // 1. Discover ALL UPM packages & project assemblies for the shared UPM Vision index and IDE sync context
            UnityEditor.PackageManager.PackageInfo[] packages = UnityEditor.PackageManager.PackageInfo.GetAllRegisteredPackages();
            Array.Sort(packages, (a, b) =>
            {
                int cmp = string.Compare(a.displayName, b.displayName, StringComparison.OrdinalIgnoreCase);
                return cmp != 0 ? cmp : string.Compare(a.name, b.name, StringComparison.OrdinalIgnoreCase);
            });

            string slnPath = !string.IsNullOrEmpty(slnPathOverride) ? slnPathOverride : ResolveSolutionFilePath(projectRoot);
            string slnFileName = Path.GetFileName(slnPath);
            string slnText = slnContentOverride;
            if (slnText == null && File.Exists(slnPath))
            {
                slnText = File.ReadAllText(slnPath, Encoding.UTF8);
            }

            int missingCsprojWarnings = 0;
            var gitReposToRegister = new HashSet<string>(PathStringComparer);
            var indexPackageEntries = new List<object>(packages.Length);
            var allAssemblyEntries = new List<object>();
            var mountedPackages = new List<MonocleMountedPackage>();
            var seenRelMountPaths = new HashSet<string>(PathStringComparer) { "." };

            // Discover project assemblies inside Assets/ (skipping Unity-ignored *~ and .* folders)
            string assetsRoot = NormalizePath(Application.dataPath);
            if (Directory.Exists(assetsRoot))
            {
                foreach (string asmPath in EnumerateActiveAsmdefFiles(assetsRoot))
                {
                    Dictionary<string, object> asmEntry = BuildAssemblyMetadataEntry(
                        asmPath,
                        projectRoot,
                        packageName: null,
                        packageDisplayName: "Assets",
                        isReadOnly: false,
                        isProjectAsset: true);
                    if (asmEntry != null)
                    {
                        allAssemblyEntries.Add(asmEntry);
                    }
                }
            }

            foreach (UnityEditor.PackageManager.PackageInfo pkg in packages)
            {
                if (string.IsNullOrEmpty(pkg.resolvedPath)) continue;
                string resolvedFullPath = NormalizePath(pkg.resolvedPath);
                if (!Directory.Exists(resolvedFullPath)) continue;

                bool isExternalPackage = !IsPathInside(resolvedFullPath, projectRoot);
                bool isSharedAcrossWorktrees =
                    wtInfo.IsLinkedWorktree &&
                    pkg.source == PackageSource.Local &&
                    isExternalPackage;
                bool isSharedWorktreeReadOnly =
                    isSharedAcrossWorktrees && lockSharedExternalLocalPackages;
                bool isReadOnly =
                    IsPackageReadOnly(pkg, resolvedFullPath, packageCacheRoot, editorContentsRoot) ||
                    isSharedWorktreeReadOnly;
                bool isModule = string.Equals(pkg.type, "module", StringComparison.OrdinalIgnoreCase) ||
                                pkg.name.StartsWith("com.unity.modules.", StringComparison.OrdinalIgnoreCase);

                string displayName = !string.IsNullOrWhiteSpace(pkg.displayName) ? pkg.displayName : pkg.name;
                string[] asmdefs = isModule ? Array.Empty<string>() : EnumerateActiveAsmdefFiles(resolvedFullPath).ToArray();
                bool hasAsmdef = asmdefs.Length > 0;
                bool isInSolution = true;
                string gitRepoRoot = null;
                string gitRepoRelativePath = null;
                bool gitHasRemote = false;

                var pkgAssemblyEntries = new List<object>(asmdefs.Length);
                foreach (string asmPath in asmdefs)
                {
                    Dictionary<string, object> asmEntry = BuildAssemblyMetadataEntry(
                        asmPath,
                        projectRoot,
                        packageName: pkg.name,
                        packageDisplayName: displayName,
                        isReadOnly: isReadOnly,
                        isProjectAsset: false);
                    if (asmEntry != null)
                    {
                        pkgAssemblyEntries.Add(asmEntry);
                        allAssemblyEntries.Add(asmEntry);
                    }
                }

                if (!isReadOnly)
                {
                    if (!string.IsNullOrEmpty(slnText) && hasAsmdef)
                    {
                        isInSolution = asmdefs.Any(a => IsAsmdefInSolution(a, slnText));
                        if (!isInSolution && !IsPackageExcluded(pkg.name, config.excludedPackages))
                        {
                            missingCsprojWarnings++;
                        }
                    }

                    gitRepoRoot = FindGitRepositoryRoot(resolvedFullPath);
                    if (!string.IsNullOrEmpty(gitRepoRoot))
                    {
                        gitRepoRelativePath = ToWorkspaceRelativePath(gitRepoRoot, resolvedFullPath);
                        gitHasRemote = HasGitRemote(gitRepoRoot);
                        if (config.registerGitRepositories &&
                            (gitHasRemote || config.registerGitRepositoriesWithoutRemotes))
                        {
                            gitReposToRegister.Add(gitRepoRoot);
                        }
                    }
                }

                var depList = new List<object>();
                if (pkg.dependencies != null)
                {
                    foreach (DependencyInfo dep in pkg.dependencies)
                    {
                        depList.Add(new Dictionary<string, object>
                        {
                            ["name"] = dep.name ?? string.Empty,
                            ["version"] = dep.version ?? string.Empty
                        });
                    }
                }

                indexPackageEntries.Add(new Dictionary<string, object>
                {
                    ["name"] = pkg.name,
                    ["displayName"] = displayName,
                    ["version"] = pkg.version ?? string.Empty,
                    ["source"] = pkg.source.ToString(),
                    ["resolvedPath"] = resolvedFullPath,
                    ["assetPath"] = pkg.assetPath ?? $"Packages/{pkg.name}",
                    ["description"] = pkg.description ?? string.Empty,
                    ["isDirectDependency"] = pkg.isDirectDependency,
                    ["isModule"] = isModule,
                    ["isReadOnly"] = isReadOnly,
                    ["sharedAcrossWorktrees"] = isSharedAcrossWorktrees,
                    ["readOnlyReason"] = isSharedWorktreeReadOnly ? "shared-worktree-package" : null,
                    ["hasAsmdef"] = hasAsmdef,
                    ["isInSolution"] = isInSolution,
                    ["gitRepoRoot"] = gitRepoRoot,
                    ["gitRepoRelativePath"] = gitRepoRelativePath,
                    ["gitHasRemote"] = gitHasRemote,
                    ["upmGitHash"] = pkg.git?.hash,
                    ["upmGitRevision"] = pkg.git?.revision,
                    ["dependencies"] = depList,
                    ["assemblies"] = pkgAssemblyEntries
                });

                bool shouldMountEditable =
                    !isReadOnly &&
                    (pkg.source == PackageSource.Local || (config.includeEmbeddedPackages && pkg.source == PackageSource.Embedded));

                bool shouldMountReadOnly =
                    isReadOnly &&
                    (isSharedWorktreeReadOnly ||
                     (config.includeReadOnlyPackages &&
                      (pkg.isDirectDependency || config.includeTransitivePackages) &&
                      (!isModule || config.includeUnityModules)));

                if ((shouldMountEditable || shouldMountReadOnly) && !IsPackageExcluded(pkg.name, config.excludedPackages))
                {
                    string pkgRelPath = ToWorkspaceRelativePath(projectRoot, resolvedFullPath);
                    if (seenRelMountPaths.Add(pkgRelPath))
                    {
                        bool isExternal = !IsPathInside(resolvedFullPath, projectRoot);
                        mountedPackages.Add(new MonocleMountedPackage(
                            pkg.name,
                            displayName,
                            resolvedFullPath,
                            pkgRelPath,
                            isReadOnly,
                            pkg.isDirectDependency,
                            isExternal,
                            isSharedAcrossWorktrees));
                    }
                }
            }

            mountedPackages.Sort((a, b) =>
            {
                if (a.IsReadOnly != b.IsReadOnly) return a.IsReadOnly ? 1 : -1;
                if (a.IsDirectDependency != b.IsDirectDependency) return a.IsDirectDependency ? -1 : 1;
                int cmp = string.Compare(a.DisplayName, b.DisplayName, StringComparison.OrdinalIgnoreCase);
                return cmp != 0 ? cmp : string.Compare(a.Name, b.Name, StringComparison.OrdinalIgnoreCase);
            });

            // 2. Write Library/Monocle/upm-packages.json only when content changed
            var sortedGitRepos = gitReposToRegister.OrderBy(r => r, StringComparer.OrdinalIgnoreCase).ToList();
            var indexRootObj = new Dictionary<string, object>
            {
                ["schemaVersion"] = 2,
                ["projectName"] = projectName,
                ["projectRoot"] = projectRoot,
                ["unityVersion"] = Application.unityVersion,
                ["solutionFile"] = slnFileName,
                ["editorContentsPath"] = !string.IsNullOrEmpty(editorContentsRoot) && Directory.Exists(editorContentsRoot) ? editorContentsRoot : null,
                ["editorBuiltInPackagesPath"] = Directory.Exists(builtInPackagesRoot) ? builtInPackagesRoot : null,
                ["hasUnityAnalyzers"] = File.Exists(Path.Combine(projectRoot, AnalyzerDllRelativePath)),
                ["gitRepositories"] = sortedGitRepos.Cast<object>().ToList(),
                ["packages"] = indexPackageEntries,
                ["assemblies"] = allAssemblyEntries
            };

            string serializedIndex = MiniJson.Serialize(indexRootObj, pretty: true) + "\n";
            bool indexChanged = WriteTextIfChanged(upmIndexPath, serializedIndex);

            // 3. Delegate IDE-specific workspace / configuration generation to the active IMonocleIdeBackend
            bool includeUnityCliMcp = config.enableAgentIntegration &&
                                      config.autoConfigureMcp &&
                                      MonocleAgentSync.ShouldIncludeUnityCliMcp(config, packages);
            List<MonocleStyleSync.DiscoveredStylePack> discoveredPacks =
                MonocleStyleSync.DiscoverUpmStylePacks(packages, config.styleGuide);
            bool styleGuideActive = MonocleStyleSync.IsStyleGuideActive(config.styleGuide, discoveredPacks);

            var syncContext = new MonocleSyncContext(
                target: MonocleIdeRouter.CurrentTarget,
                projectRoot: projectRoot,
                projectName: projectName,
                solutionPath: slnPath,
                solutionFileName: slnFileName,
                isManualSync: !silent,
                silent: silent,
                injectUnityAttachLaunchConfig: config.injectUnityAttachLaunchConfig,
                enforceReadOnlyPackages: config.enforceReadOnlyPackages,
                registerGitRepositories: config.registerGitRepositories,
                enableAgentIntegration: config.enableAgentIntegration,
                autoConfigureMcp: config.autoConfigureMcp,
                includeUnityCliMcp: includeUnityCliMcp,
                mcpEntryRelativePath: "Library/Monocle/mcp/monocle-mcp.js",
                upmIndexRelativePath: UpmIndexRelativePath,
                mountedPackages: mountedPackages,
                gitRepositories: sortedGitRepos,
                showLibraryFolder: config.showLibraryFolder,
                enableUnityRoslynAnalyzers: config.enableUnityRoslynAnalyzers,
                styleGuideActive: styleGuideActive);

            bool workspaceChanged = MonocleIdeRouter.RequestSyncBackendWithContext(syncContext, out string ideSummary);

            // 4. Sync Style Guides, Unity-Compiler .csproj Normalization & Universal Agent Environment
            try
            {
                MonocleStyleSync.SyncStyleGuideFromWorkspaceSync(
                    projectRoot,
                    config,
                    packages,
                    allAssemblyEntries,
                    slnFileName,
                    silent: silent);

                if (!string.IsNullOrEmpty(slnText))
                {
                    int upgradedCsprojs = MonocleStyleSync.UpgradeExistingSolutionCsprojFiles(
                        projectRoot,
                        config,
                        slnFileName,
                        slnText);
                    if (upgradedCsprojs > 0)
                    {
                        workspaceChanged = true;
                        MonocleProjectStateInspector.RecordCsprojSynced(projectRoot, config);
                    }
                }
            }
            catch (Exception ex)
            {
                if (!silent)
                {
                    Debug.LogWarning($"[Monocle] Style guide sync warning: {ex.Message}");
                }
            }

            if (config.enableAgentIntegration)
            {
                try
                {
                    MonocleAgentSync.SyncAgentEnvironmentFromWorkspaceSync(
                        projectRoot,
                        config,
                        packages,
                        allAssemblyEntries,
                        slnFileName,
                        silent: silent);
                }
                catch (Exception ex)
                {
                    if (!silent)
                    {
                        Debug.LogWarning($"[Monocle] Agent & CLI sync warning: {ex.Message}");
                    }
                }
            }

            if (!silent)
            {
                string backendSummary = !string.IsNullOrWhiteSpace(ideSummary)
                    ? ideSummary
                    : MonocleIdeRouter.CurrentBackend.DisplayName;
                Debug.Log(workspaceChanged || indexChanged
                    ? $"[Monocle] Synced {backendSummary} and UPM index ({indexPackageEntries.Count} packages, {sortedGitRepos.Count} git repos, solution: {slnFileName})."
                    : $"[Monocle] {backendSummary} and UPM index ({indexPackageEntries.Count} packages) are already up to date.");
            }

            if (missingCsprojWarnings > 0)
            {
                Debug.LogWarning($"[Monocle] {missingCsprojWarnings} writable package(s) have .asmdef files missing from '{slnFileName}'. Enable 'Embedded packages' and 'Local packages' in Edit > Project Settings > Monocle (or Preferences > External Tools) and regenerate project files.");
            }

            MonocleBridgeServer.ApplyBridgeSetting(config.enableLiveBridge);
            MonocleProjectStateInspector.RecordWorkspaceSynced(projectRoot, config);
        }

        private static bool IsPackageReadOnly(
            UnityEditor.PackageManager.PackageInfo pkg,
            string resolvedFullPath,
            string packageCacheRoot,
            string editorContentsRoot)
        {
            if (pkg.source != PackageSource.Embedded && pkg.source != PackageSource.Local)
            {
                return true;
            }

            if (!string.IsNullOrEmpty(packageCacheRoot) && IsPathInside(resolvedFullPath, packageCacheRoot))
            {
                return true;
            }

            if (!string.IsNullOrEmpty(editorContentsRoot) && IsPathInside(resolvedFullPath, editorContentsRoot))
            {
                return true;
            }

            return false;
        }

        internal static bool IsWindows => RuntimeInformation.IsOSPlatform(OSPlatform.Windows);
        internal static bool IsMacOS => RuntimeInformation.IsOSPlatform(OSPlatform.OSX);
        internal static bool IsCaseInsensitiveOS => IsWindows || IsMacOS;

        internal static StringComparison PathStringComparison =>
            IsCaseInsensitiveOS ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;

        internal static StringComparer PathStringComparer =>
            IsCaseInsensitiveOS ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal;

        internal static bool IsSubPathOf(string candidatePath, string parentDirPath) =>
            IsPathInside(candidatePath, parentDirPath);

        private static bool IsPathInside(string candidatePath, string parentDirPath)
        {
            if (string.IsNullOrEmpty(candidatePath) || string.IsNullOrEmpty(parentDirPath)) return false;
            string normCandidate = NormalizePath(candidatePath);
            string normParent = NormalizePath(parentDirPath);
            if (string.Equals(normCandidate, normParent, PathStringComparison)) return true;

            string prefix = normParent.EndsWith(Path.DirectorySeparatorChar.ToString(), StringComparison.Ordinal) ||
                            normParent.EndsWith(Path.AltDirectorySeparatorChar.ToString(), StringComparison.Ordinal)
                ? normParent
                : normParent + Path.DirectorySeparatorChar;
            return normCandidate.StartsWith(prefix, PathStringComparison);
        }

        internal static string ResolveSolutionFilePath(string projectRoot)
        {
            string projectName = Path.GetFileName(projectRoot);
            string slnxPath = Path.Combine(projectRoot, $"{projectName}.slnx");
            if (File.Exists(slnxPath)) return slnxPath;

            string slnPath = Path.Combine(projectRoot, $"{projectName}.sln");
            if (File.Exists(slnPath)) return slnPath;

            return slnxPath;
        }

        internal static bool IsAsmdefInSolution(string asmdefPath, string slnText)
        {
            string asmName = GetAssemblyNameFromAsmdef(asmdefPath);
            return slnText.IndexOf($"\"{asmName}.csproj\"", StringComparison.OrdinalIgnoreCase) >= 0 ||
                   slnText.IndexOf($"\"{asmName}\"", StringComparison.OrdinalIgnoreCase) >= 0;
        }

        internal static IEnumerable<string> EnumerateActiveAsmdefFiles(string rootDir)
        {
            if (string.IsNullOrEmpty(rootDir) || !Directory.Exists(rootDir)) yield break;

            var stack = new Stack<string>();
            stack.Push(rootDir);

            while (stack.Count > 0)
            {
                string current = stack.Pop();
                string[] files;
                try
                {
                    files = Directory.GetFiles(current, "*.asmdef", SearchOption.TopDirectoryOnly);
                }
                catch
                {
                    continue;
                }

                Array.Sort(files, StringComparer.OrdinalIgnoreCase);
                foreach (string file in files)
                {
                    string fileName = Path.GetFileName(file);
                    if (fileName.StartsWith(".", StringComparison.Ordinal) || fileName.EndsWith("~", StringComparison.Ordinal))
                    {
                        continue;
                    }
                    yield return NormalizePath(file);
                }

                string[] subDirs;
                try
                {
                    subDirs = Directory.GetDirectories(current, "*", SearchOption.TopDirectoryOnly);
                }
                catch
                {
                    continue;
                }

                Array.Sort(subDirs, StringComparer.OrdinalIgnoreCase);
                for (int i = subDirs.Length - 1; i >= 0; i--)
                {
                    string dirName = Path.GetFileName(subDirs[i]);
                    if (string.IsNullOrEmpty(dirName) ||
                        dirName.StartsWith(".", StringComparison.Ordinal) ||
                        dirName.EndsWith("~", StringComparison.Ordinal) ||
                        string.Equals(dirName, "node_modules", StringComparison.OrdinalIgnoreCase) ||
                        string.Equals(dirName, "obj", StringComparison.OrdinalIgnoreCase) ||
                        string.Equals(dirName, "bin", StringComparison.OrdinalIgnoreCase))
                    {
                        continue;
                    }
                    stack.Push(subDirs[i]);
                }
            }
        }

        private static Dictionary<string, object> BuildAssemblyMetadataEntry(
            string asmdefPath,
            string projectRoot,
            string packageName,
            string packageDisplayName,
            bool isReadOnly,
            bool isProjectAsset)
        {
            try
            {
                string fileStem = Path.GetFileNameWithoutExtension(asmdefPath);
                string rawText = File.ReadAllText(asmdefPath, Encoding.UTF8);
                var parsed = MiniJson.Deserialize(StripJsonComments(rawText)) as Dictionary<string, object>;

                string rawName = parsed != null &&
                                 parsed.TryGetValue("name", out object nObj) &&
                                 nObj is string nStr &&
                                 !string.IsNullOrWhiteSpace(nStr)
                    ? nStr.Trim()
                    : null;

                string effectiveName = rawName ?? fileStem;
                string rootNamespace = parsed != null &&
                                       parsed.TryGetValue("rootNamespace", out object nsObj) &&
                                       nsObj is string nsStr
                    ? nsStr.Trim()
                    : string.Empty;

                bool autoReferenced = true;
                if (parsed != null && parsed.TryGetValue("autoReferenced", out object arObj) && arObj is bool arBool)
                {
                    autoReferenced = arBool;
                }

                bool overrideReferences = false;
                if (parsed != null && parsed.TryGetValue("overrideReferences", out object orObj) && orObj is bool orBool)
                {
                    overrideReferences = orBool;
                }

                bool noEngineReferences = false;
                if (parsed != null && parsed.TryGetValue("noEngineReferences", out object nerObj) && nerObj is bool nerBool)
                {
                    noEngineReferences = nerBool;
                }

                string guid = ReadGuidFromMetaFile(asmdefPath + ".meta");
                if (string.IsNullOrEmpty(guid) && isProjectAsset)
                {
                    string relAssetPath = ToWorkspaceRelativePath(projectRoot, asmdefPath);
                    string dbGuid = AssetDatabase.AssetPathToGUID(relAssetPath);
                    if (!string.IsNullOrEmpty(dbGuid)) guid = dbGuid.ToLowerInvariant();
                }

                return new Dictionary<string, object>
                {
                    ["name"] = effectiveName,
                    ["rawName"] = rawName,
                    ["fileName"] = fileStem,
                    ["guid"] = guid,
                    ["path"] = NormalizePath(asmdefPath),
                    ["rootNamespace"] = rootNamespace,
                    ["references"] = ExtractStringObjectList(parsed, "references"),
                    ["includePlatforms"] = ExtractStringObjectList(parsed, "includePlatforms"),
                    ["excludePlatforms"] = ExtractStringObjectList(parsed, "excludePlatforms"),
                    ["defineConstraints"] = ExtractStringObjectList(parsed, "defineConstraints"),
                    ["precompiledReferences"] = ExtractStringObjectList(parsed, "precompiledReferences"),
                    ["overrideReferences"] = overrideReferences,
                    ["autoReferenced"] = autoReferenced,
                    ["noEngineReferences"] = noEngineReferences,
                    ["packageName"] = packageName,
                    ["packageDisplayName"] = packageDisplayName,
                    ["isProjectAsset"] = isProjectAsset,
                    ["isReadOnly"] = isReadOnly
                };
            }
            catch
            {
                return null;
            }
        }

        private static List<object> ExtractStringObjectList(Dictionary<string, object> dict, string key)
        {
            var result = new List<object>();
            if (dict == null || !dict.TryGetValue(key, out object val) || val is not List<object> list)
            {
                return result;
            }

            foreach (object item in list)
            {
                if (item is string s && !string.IsNullOrWhiteSpace(s))
                {
                    result.Add(s.Trim());
                }
            }
            return result;
        }

        private static string ReadGuidFromMetaFile(string metaPath)
        {
            if (string.IsNullOrEmpty(metaPath) || !File.Exists(metaPath)) return null;
            try
            {
                foreach (string line in File.ReadLines(metaPath, Encoding.UTF8))
                {
                    string trimmed = line.Trim();
                    if (trimmed.StartsWith("guid:", StringComparison.OrdinalIgnoreCase))
                    {
                        string candidate = trimmed.Substring("guid:".Length).Trim();
                        if (candidate.Length == 32 && candidate.All(IsHexChar))
                        {
                            return candidate.ToLowerInvariant();
                        }
                    }
                }
            }
            catch
            {
                // Ignore unreadable .meta file
            }
            return null;
        }

        private static bool IsHexChar(char c) =>
            (c >= '0' && c <= '9') ||
            (c >= 'a' && c <= 'f') ||
            (c >= 'A' && c <= 'F');

        private static string GetAssemblyNameFromAsmdef(string asmdefPath)
        {
            try
            {
                string raw = StripJsonComments(File.ReadAllText(asmdefPath, Encoding.UTF8));
                if (MiniJson.Deserialize(raw) is Dictionary<string, object> dict &&
                    dict.TryGetValue("name", out object nameObj) &&
                    nameObj is string nameStr &&
                    !string.IsNullOrWhiteSpace(nameStr))
                {
                    return nameStr.Trim();
                }
            }
            catch
            {
                // Fall back to filename
            }
            return Path.GetFileNameWithoutExtension(asmdefPath);
        }

        internal static bool IsPackageExcluded(string packageName, List<string> excludedPatterns)
        {
            if (excludedPatterns == null || excludedPatterns.Count == 0) return false;
            foreach (string pattern in excludedPatterns)
            {
                if (string.IsNullOrWhiteSpace(pattern)) continue;
                string trimmed = pattern.Trim();
                if (trimmed.EndsWith("*", StringComparison.Ordinal))
                {
                    string prefix = trimmed.Substring(0, trimmed.Length - 1);
                    if (packageName.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) return true;
                }
                else if (string.Equals(packageName, trimmed, StringComparison.OrdinalIgnoreCase))
                {
                    return true;
                }
            }
            return false;
        }

        internal static SyncConfig EnsureConfigDefaults(SyncConfig cfg)
        {
            cfg ??= new SyncConfig();
            cfg.excludedPackages ??= new List<string> { "com.moritzwundke.monocle" };
            cfg.worktrees ??= new WorktreesConfig();
            cfg.worktrees.uwtScriptPath ??= string.Empty;
            if (string.IsNullOrWhiteSpace(cfg.worktrees.defaultParentDir))
            {
                cfg.worktrees.defaultParentDir = "..";
            }
            cfg.worktrees.sharedLocalPackagesPolicy =
                string.Equals(cfg.worktrees.sharedLocalPackagesPolicy?.Trim(), "writable", StringComparison.OrdinalIgnoreCase)
                    ? "writable"
                    : "readonly";
            if (cfg.worktrees.goldenDriftCommitThreshold < 1)
            {
                cfg.worktrees.goldenDriftCommitThreshold = 50;
            }

            cfg.styleGuide ??= new StyleGuideConfig();
            cfg.styleGuide.stylePacks ??= new List<string>();
            if (string.IsNullOrWhiteSpace(cfg.styleGuide.preset)) cfg.styleGuide.preset = "unity-modern";

            cfg.styleGuide.scope ??= new StyleScopeConfig();
            cfg.styleGuide.scope.excludedPaths ??= DefaultStyleExcludedPaths();

            cfg.styleGuide.roslyn ??= new StyleRoslynConfig();

            cfg.styleGuide.agents ??= new StyleAgentsConfig();
            if (string.IsNullOrWhiteSpace(cfg.styleGuide.agents.mode)) cfg.styleGuide.agents.mode = "detected";
            cfg.styleGuide.agents.targets ??= DefaultStyleAgentTargets();

            cfg.styleGuide.verifier ??= new StyleVerifierConfig();
            if (string.IsNullOrWhiteSpace(cfg.styleGuide.verifier.topologyPath))
            {
                cfg.styleGuide.verifier.topologyPath = ".monocle/topology.json";
            }
            if (string.IsNullOrWhiteSpace(cfg.styleGuide.verifier.provider))
            {
                cfg.styleGuide.verifier.provider = "rigor";
            }
            cfg.styleGuide.verifier.rigorBinaryPath ??= string.Empty;
            return cfg;
        }

        internal static void SaveConfig(string projectRoot, SyncConfig config)
        {
            string fullPath = Path.Combine(projectRoot, ConfigRelativePath);
            Directory.CreateDirectory(Path.GetDirectoryName(fullPath)!);
            File.WriteAllText(
                fullPath,
                JsonUtility.ToJson(EnsureConfigDefaults(config), prettyPrint: true) + "\n",
                new UTF8Encoding(false));
        }

        internal static SyncConfig LoadOrCreateConfig(string projectRoot, bool createIfMissing)
        {
            string fullPath = Path.Combine(projectRoot, ConfigRelativePath);
            if (File.Exists(fullPath))
            {
                string json = null;
                try
                {
                    json = StripJsonComments(File.ReadAllText(fullPath, Encoding.UTF8));
                    SyncConfig loaded = JsonUtility.FromJson<SyncConfig>(json);
                    if (loaded != null) return EnsureConfigDefaults(loaded);
                }
                catch (System.Security.SecurityException)
                {
                    // Standalone headless .NET test host where Unity native JsonUtility ECall is unavailable
                    if (!string.IsNullOrEmpty(json) && MiniJson.Deserialize(json) is Dictionary<string, object> fallbackObj)
                    {
                        SyncConfig fallbackCfg = new SyncConfig();
                        PopulateSerializableObjectFromDict(fallbackCfg, fallbackObj);
                        return EnsureConfigDefaults(fallbackCfg);
                    }
                }
                catch (Exception ex)
                {
                    try
                    {
                        Debug.LogWarning($"[Monocle] Invalid JSON in {ConfigRelativePath}, using defaults: {ex.Message}");
                    }
                    catch
                    {
                        // Ignore logging ECall outside native Unity runtime
                    }
                }
            }

            SyncConfig defaultConfig = EnsureConfigDefaults(new SyncConfig());
            if (createIfMissing)
            {
                SaveConfig(projectRoot, defaultConfig);
            }
            return defaultConfig;
        }

        private static void PopulateSerializableObjectFromDict(object target, Dictionary<string, object> dict)
        {
            if (target == null || dict == null) return;
            foreach (System.Reflection.FieldInfo field in target.GetType().GetFields(
                         System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Instance))
            {
                if (!dict.TryGetValue(field.Name, out object rawVal) || rawVal == null) continue;
                if (field.FieldType == typeof(bool) && rawVal is bool b)
                {
                    field.SetValue(target, b);
                }
                else if (field.FieldType == typeof(string) && rawVal is string s)
                {
                    field.SetValue(target, s);
                }
                else if (field.FieldType == typeof(int))
                {
                    if (rawVal is long l) field.SetValue(target, (int)l);
                    else if (rawVal is int iv) field.SetValue(target, iv);
                    else if (rawVal is double dv) field.SetValue(target, (int)dv);
                }
                else if (field.FieldType == typeof(List<string>) && rawVal is List<object> list)
                {
                    field.SetValue(target, list.OfType<string>().ToList());
                }
                else if (!field.FieldType.IsPrimitive &&
                         field.FieldType != typeof(string) &&
                         rawVal is Dictionary<string, object> nestedDict)
                {
                    object nestedInstance = field.GetValue(target) ?? Activator.CreateInstance(field.FieldType);
                    PopulateSerializableObjectFromDict(nestedInstance, nestedDict);
                    field.SetValue(target, nestedInstance);
                }
            }
        }

        internal static bool WriteTextIfChanged(string path, string content)
        {
            if (File.Exists(path) && string.Equals(File.ReadAllText(path, Encoding.UTF8), content, StringComparison.Ordinal))
            {
                return false;
            }

            string dir = Path.GetDirectoryName(path);
            if (!string.IsNullOrEmpty(dir))
            {
                Directory.CreateDirectory(dir);
            }

            File.WriteAllText(path, content, new UTF8Encoding(encoderShouldEmitUTF8Identifier: false));
            return true;
        }

        internal static Dictionary<string, object> LoadExistingJsonObject(string filePath, bool backupOnParseError = true)
        {
            if (!File.Exists(filePath)) return new Dictionary<string, object>();

            try
            {
                string raw = StripJsonComments(File.ReadAllText(filePath, Encoding.UTF8));
                if (string.IsNullOrWhiteSpace(raw)) return new Dictionary<string, object>();
                if (MiniJson.Deserialize(raw) is Dictionary<string, object> parsed) return parsed;
            }
            catch (Exception ex)
            {
                if (backupOnParseError)
                {
                    Debug.LogWarning($"[Monocle] Existing JSON file '{Path.GetFileName(filePath)}' could not be parsed; backing up to .bak ({ex.Message})");
                    try { File.Copy(filePath, filePath + ".bak", overwrite: true); } catch { }
                }
            }

            return new Dictionary<string, object>();
        }

        internal static List<object> LoadExistingJsonArray(string filePath, bool backupOnParseError = true)
        {
            if (!File.Exists(filePath)) return new List<object>();

            try
            {
                string raw = StripJsonComments(File.ReadAllText(filePath, Encoding.UTF8));
                if (string.IsNullOrWhiteSpace(raw)) return new List<object>();
                if (MiniJson.Deserialize(raw) is List<object> parsed) return parsed;
            }
            catch (Exception ex)
            {
                if (backupOnParseError)
                {
                    Debug.LogWarning($"[Monocle] Existing JSON array '{Path.GetFileName(filePath)}' could not be parsed; backing up to .bak ({ex.Message})");
                    try { File.Copy(filePath, filePath + ".bak", overwrite: true); } catch { }
                }
            }

            return new List<object>();
        }

        private static string FindGitRepositoryRoot(string startDirectory)
        {
            DirectoryInfo current = new DirectoryInfo(startDirectory);
            while (current != null)
            {
                string dotGit = Path.Combine(current.FullName, ".git");
                if (Directory.Exists(dotGit) || File.Exists(dotGit))
                {
                    return NormalizePath(current.FullName);
                }
                current = current.Parent;
            }
            return null;
        }

        private static bool HasGitRemote(string repoRoot)
        {
            if (string.IsNullOrEmpty(repoRoot)) return false;

            try
            {
                string dotGit = Path.Combine(repoRoot, ".git");
                string gitDir = null;

                if (Directory.Exists(dotGit))
                {
                    gitDir = dotGit;
                }
                else if (File.Exists(dotGit))
                {
                    foreach (string line in File.ReadLines(dotGit, Encoding.UTF8))
                    {
                        string trimmed = line.Trim();
                        if (trimmed.StartsWith("gitdir:", StringComparison.OrdinalIgnoreCase))
                        {
                            string rawTarget = trimmed.Substring("gitdir:".Length).Trim();
                            if (!string.IsNullOrEmpty(rawTarget))
                            {
                                string adjusted = rawTarget
                                    .Replace('\\', Path.DirectorySeparatorChar)
                                    .Replace('/', Path.DirectorySeparatorChar);
                                gitDir = Path.GetFullPath(Path.Combine(repoRoot, adjusted));
                            }
                            break;
                        }
                    }
                }

                if (string.IsNullOrEmpty(gitDir) || !Directory.Exists(gitDir)) return false;

                string commonDir = gitDir;
                string commonDirFile = Path.Combine(gitDir, "commondir");
                if (File.Exists(commonDirFile))
                {
                    string relCommon = File.ReadAllText(commonDirFile, Encoding.UTF8).Trim();
                    if (!string.IsNullOrEmpty(relCommon))
                    {
                        string adjusted = relCommon
                            .Replace('\\', Path.DirectorySeparatorChar)
                            .Replace('/', Path.DirectorySeparatorChar);
                        string resolvedCommon = Path.GetFullPath(Path.Combine(gitDir, adjusted));
                        if (Directory.Exists(resolvedCommon))
                        {
                            commonDir = resolvedCommon;
                        }
                    }
                }

                if (GitConfigFileHasRemote(Path.Combine(commonDir, "config"))) return true;
                if (!string.Equals(gitDir, commonDir, PathStringComparison) &&
                    GitConfigFileHasRemote(Path.Combine(gitDir, "config")))
                {
                    return true;
                }

                string remotesDir = Path.Combine(commonDir, "remotes");
                if (Directory.Exists(remotesDir) && Directory.EnumerateFiles(remotesDir).Any())
                {
                    return true;
                }
            }
            catch
            {
                // Treat unreadable git metadata as having no remote
            }

            return false;
        }

        private static bool GitConfigFileHasRemote(string configPath)
        {
            if (!File.Exists(configPath)) return false;

            foreach (string rawLine in File.ReadLines(configPath, Encoding.UTF8))
            {
                string line = rawLine.Trim();
                if (line.Length == 0 || line[0] == '#' || line[0] == ';') continue;
                if (line[0] != '[') continue;

                int closeIdx = line.IndexOf(']');
                if (closeIdx <= 1) continue;

                string header = line.Substring(1, closeIdx - 1).Trim();
                if (header.StartsWith("remote", StringComparison.OrdinalIgnoreCase) &&
                    header.Length > "remote".Length &&
                    (char.IsWhiteSpace(header["remote".Length]) || header["remote".Length] == '.'))
                {
                    return true;
                }
            }

            return false;
        }

        internal static string BuildVsixArchive(string projectRoot, string extSourceDir, out string extVersion)
        {
            string pkgJsonPath = Path.Combine(extSourceDir, "package.json");
            string name = "monocle-vscode";
            string publisher = "moritzwundke";
            string displayName = "Monocle";
            string description = "Super-powered Unity integration for modern code editors. Gives you a complete vision over your project.";
            string engine = "^1.85.0";
            string categoriesCsv = "Other,SCM Providers";
            string iconRelPath = null;
            extVersion = "0.9.0";

            if (File.Exists(pkgJsonPath) &&
                MiniJson.Deserialize(StripJsonComments(File.ReadAllText(pkgJsonPath, Encoding.UTF8))) is Dictionary<string, object> pkg)
            {
                if (pkg.TryGetValue("name", out object n) && n is string ns && !string.IsNullOrWhiteSpace(ns)) name = ns;
                if (pkg.TryGetValue("publisher", out object p) && p is string ps && !string.IsNullOrWhiteSpace(ps)) publisher = ps;
                if (pkg.TryGetValue("displayName", out object dn) && dn is string dns && !string.IsNullOrWhiteSpace(dns)) displayName = dns;
                if (pkg.TryGetValue("description", out object desc) && desc is string ds && !string.IsNullOrWhiteSpace(ds)) description = ds;
                if (pkg.TryGetValue("version", out object v) && v is string vs && !string.IsNullOrWhiteSpace(vs)) extVersion = vs;
                if (pkg.TryGetValue("engines", out object engObj) &&
                    engObj is Dictionary<string, object> engDict &&
                    engDict.TryGetValue("vscode", out object vsEng) &&
                    vsEng is string vsEngStr &&
                    !string.IsNullOrWhiteSpace(vsEngStr))
                {
                    engine = vsEngStr;
                }

                if (pkg.TryGetValue("categories", out object catObj) && catObj is List<object> catList)
                {
                    string[] cats = catList
                        .OfType<string>()
                        .Where(c => !string.IsNullOrWhiteSpace(c))
                        .ToArray();
                    if (cats.Length > 0)
                    {
                        categoriesCsv = string.Join(",", cats);
                    }
                }

                if (pkg.TryGetValue("icon", out object ic) && ic is string iconRaw && !string.IsNullOrWhiteSpace(iconRaw))
                {
                    string normalizedIcon = iconRaw.Trim().Replace('\\', '/');
                    while (normalizedIcon.StartsWith("./", StringComparison.Ordinal))
                    {
                        normalizedIcon = normalizedIcon.Substring(2);
                    }

                    normalizedIcon = normalizedIcon.TrimStart('/');
                    if (!string.IsNullOrEmpty(normalizedIcon) &&
                        !normalizedIcon.Contains("..", StringComparison.Ordinal))
                    {
                        string candidatePath = Path.Combine(extSourceDir, normalizedIcon.Replace('/', Path.DirectorySeparatorChar));
                        if (File.Exists(candidatePath))
                        {
                            iconRelPath = normalizedIcon;
                        }
                    }
                }
            }

            string tempDir = Path.Combine(projectRoot, "Temp");
            Directory.CreateDirectory(tempDir);
            string vsixPath = Path.Combine(tempDir, $"{name}-{extVersion}.vsix");
            if (File.Exists(vsixPath)) File.Delete(vsixPath);

            string contentTypesXml =
                "<?xml version=\"1.0\" encoding=\"utf-8\"?>" +
                "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">" +
                "<Default Extension=\".json\" ContentType=\"application/json\"/>" +
                "<Default Extension=\".js\" ContentType=\"application/javascript\"/>" +
                "<Default Extension=\".md\" ContentType=\"text/markdown\"/>" +
                "<Default Extension=\".html\" ContentType=\"text/html\"/>" +
                "<Default Extension=\".css\" ContentType=\"text/css\"/>" +
                "<Default Extension=\".png\" ContentType=\"image/png\"/>" +
                "<Default Extension=\".svg\" ContentType=\"image/svg+xml\"/>" +
                "<Default Extension=\".vsixmanifest\" ContentType=\"text/xml\"/>" +
                "</Types>";

            string vsixIconEntry = !string.IsNullOrEmpty(iconRelPath) ? "extension/" + iconRelPath : null;
            string iconMetadataXml = vsixIconEntry != null
                ? $"<Icon>{EscapeXml(vsixIconEntry)}</Icon>"
                : string.Empty;
            string iconAssetXml = vsixIconEntry != null
                ? $"<Asset Type=\"Microsoft.VisualStudio.Services.Icons.Default\" Path=\"{EscapeXml(vsixIconEntry)}\" Addressable=\"true\" />"
                : string.Empty;

            string manifestXml =
                "<?xml version=\"1.0\" encoding=\"utf-8\"?>" +
                "<PackageManifest Version=\"2.0.0\" xmlns=\"http://schemas.microsoft.com/developer/vsx-schema/2011\" xmlns:d=\"http://schemas.microsoft.com/developer/vsx-schema-design/2011\">" +
                "<Metadata>" +
                $"<Identity Language=\"en-US\" Id=\"{EscapeXml(name)}\" Version=\"{EscapeXml(extVersion)}\" Publisher=\"{EscapeXml(publisher)}\" />" +
                $"<DisplayName>{EscapeXml(displayName)}</DisplayName>" +
                $"<Description xml:space=\"preserve\">{EscapeXml(description)}</Description>" +
                $"<Categories>{EscapeXml(categoriesCsv)}</Categories>" +
                iconMetadataXml +
                $"<Properties><Property Id=\"Microsoft.VisualStudio.Code.Engine\" Value=\"{EscapeXml(engine)}\" /></Properties>" +
                "</Metadata>" +
                "<Installation><InstallationTarget Id=\"Microsoft.VisualStudio.Code\"/></Installation>" +
                "<Dependencies/>" +
                "<Assets>" +
                "<Asset Type=\"Microsoft.VisualStudio.Code.Manifest\" Path=\"extension/package.json\" Addressable=\"true\" />" +
                iconAssetXml +
                "</Assets>" +
                "</PackageManifest>";

            using (FileStream fs = new FileStream(vsixPath, FileMode.Create, FileAccess.Write))
            using (ZipArchive zip = new ZipArchive(fs, ZipArchiveMode.Create))
            {
                WriteZipTextEntry(zip, "[Content_Types].xml", contentTypesXml);
                WriteZipTextEntry(zip, "extension.vsixmanifest", manifestXml);

                foreach (string filePath in Directory.GetFiles(extSourceDir, "*", SearchOption.AllDirectories))
                {
                    string rel = Path.GetRelativePath(extSourceDir, filePath).Replace('\\', '/');
                    if (rel.StartsWith(".git/", StringComparison.OrdinalIgnoreCase) ||
                        rel.StartsWith("node_modules/", StringComparison.OrdinalIgnoreCase) ||
                        rel.StartsWith("test/", StringComparison.OrdinalIgnoreCase) ||
                        rel.EndsWith(".vsix", StringComparison.OrdinalIgnoreCase))
                    {
                        continue;
                    }

                    ZipArchiveEntry entry = zip.CreateEntry("extension/" + rel, System.IO.Compression.CompressionLevel.Optimal);
                    using Stream entryStream = entry.Open();
                    using FileStream srcStream = File.OpenRead(filePath);
                    srcStream.CopyTo(entryStream);
                }
            }

            return vsixPath;
        }

        private static void WriteZipTextEntry(ZipArchive zip, string entryName, string content)
        {
            ZipArchiveEntry entry = zip.CreateEntry(entryName, System.IO.Compression.CompressionLevel.Optimal);
            using Stream s = entry.Open();
            byte[] bytes = Encoding.UTF8.GetBytes(content);
            s.Write(bytes, 0, bytes.Length);
        }

        private static string EscapeXml(string value) =>
            (value ?? string.Empty)
                .Replace("&", "&amp;")
                .Replace("<", "&lt;")
                .Replace(">", "&gt;")
                .Replace("\"", "&quot;")
                .Replace("'", "&apos;");

        internal static bool TryBuildVsixPackage(
            string projectRoot,
            out string vsixPath,
            out string extVersion,
            out string error)
        {
            vsixPath = null;
            extVersion = null;
            error = null;

            try
            {
                string extSourceDir = ResolveMonocleExtensionSourceDir(projectRoot);
                if (string.IsNullOrEmpty(extSourceDir) || !Directory.Exists(extSourceDir))
                {
                    error = "Could not locate VSCodeExtension~ directory in com.moritzwundke.monocle.";
                    return false;
                }

                vsixPath = BuildVsixArchive(projectRoot, extSourceDir, out extVersion);
                return true;
            }
            catch (Exception ex)
            {
                error = ex.Message;
                return false;
            }
        }

        internal static List<string> TryInstallVsixIntoTargetAndDetectedEditors(
            MonocleEditorTarget target,
            string vsixPath,
            bool alsoInstallIntoOtherDetectedEditors)
        {
            var installed = new List<string>();
            var triedBinaries = new HashSet<string>(PathStringComparer);
            string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);

            // 1. Prioritize the active target configured in Unity External Tools
            if (!target.IsEmpty)
            {
                string configuredCli = ResolveEditorCliFromAppPath(target.RawInstallationPath);
                if (TryRegisterTriedEditorBinary(triedBinaries, configuredCli, out string resolvedConfiguredCli))
                {
                    if (TryRunCliInstall(resolvedConfiguredCli, vsixPath))
                    {
                        string displayLabel = !string.IsNullOrEmpty(target.NormalizedBinaryName)
                            ? target.NormalizedBinaryName
                            : Path.GetFileNameWithoutExtension(target.RawInstallationPath);
                        installed.Add(displayLabel);
                    }
                }
            }

            if (!alsoInstallIntoOtherDetectedEditors && installed.Count > 0)
            {
                return installed;
            }

            // 2. Check standard OS-specific CLI locations (either as fallback for the active IDE family or broadcast sweep)
            var candidates = GetPlatformEditorCliCandidates(home);

            foreach (var (label, binaries) in candidates)
            {
                if (!alsoInstallIntoOtherDetectedEditors && !target.IsEmpty)
                {
                    // When targeting only the active editor, only probe candidate paths belonging to the same IDE family
                    bool matchesFamily =
                        label.IndexOf(target.NormalizedBinaryName, StringComparison.OrdinalIgnoreCase) >= 0 ||
                        binaries.Any(b => string.Equals(Path.GetFileNameWithoutExtension(b), target.NormalizedBinaryName, StringComparison.OrdinalIgnoreCase));
                    if (!matchesFamily) continue;
                }

                if (installed.Any(i => i.IndexOf(label, StringComparison.OrdinalIgnoreCase) >= 0 ||
                                       label.IndexOf(i, StringComparison.OrdinalIgnoreCase) >= 0))
                {
                    continue;
                }

                foreach (string bin in binaries)
                {
                    if (!TryRegisterTriedEditorBinary(triedBinaries, bin, out string resolvedBin)) continue;

                    if (TryRunCliInstall(resolvedBin, vsixPath))
                    {
                        installed.Add(label);
                        break;
                    }
                }
            }

            return installed;
        }

        internal static string ResolveEditorCliFromAppPath(string editorAppPath)
        {
            if (string.IsNullOrWhiteSpace(editorAppPath)) return null;
            string trimmed = editorAppPath.Trim().Trim('"');

            if (IsMacOS)
            {
                int appIdx = trimmed.IndexOf(".app", StringComparison.OrdinalIgnoreCase);
                string bundleRoot = appIdx > 0 ? trimmed.Substring(0, appIdx + 4) : trimmed;
                if (bundleRoot.EndsWith(".app", StringComparison.OrdinalIgnoreCase) && Directory.Exists(bundleRoot))
                {
                    string binDir = Path.Combine(bundleRoot, "Contents", "Resources", "app", "bin");
                    if (Directory.Exists(binDir))
                    {
                        foreach (string cliName in new[] { "rscode", "rscode-insiders", "antigravity", "antigravity-ide", "grokcode", "grok", "cursor", "windsurf", "codium", "code", "code-insiders" })
                        {
                            string candidate = Path.Combine(binDir, cliName);
                            if (File.Exists(candidate)) return candidate;
                        }
                        string anyCli = Directory.EnumerateFiles(binDir).FirstOrDefault();
                        if (!string.IsNullOrEmpty(anyCli)) return anyCli;
                    }

                    string macOsDir = Path.Combine(bundleRoot, "Contents", "MacOS");
                    if (Directory.Exists(macOsDir))
                    {
                        foreach (string macBin in new[] { "cli", "rscode", "zed", "Electron" })
                        {
                            string candidate = Path.Combine(macOsDir, macBin);
                            if (File.Exists(candidate)) return candidate;
                        }
                    }
                }
                else if (File.Exists(trimmed))
                {
                    return trimmed;
                }
            }
            else if (IsWindows && File.Exists(trimmed))
            {
                string exeDir = Path.GetDirectoryName(trimmed) ?? string.Empty;
                string exeStem = Path.GetFileNameWithoutExtension(trimmed).ToLowerInvariant();
                foreach (string relCandidate in new[]
                {
                    Path.Combine(exeDir, "bin", $"{exeStem}.cmd"),
                    Path.Combine(exeDir, "bin", $"{exeStem}.exe"),
                    Path.Combine(exeDir, "resources", "app", "bin", $"{exeStem}.cmd"),
                    Path.Combine(exeDir, "bin", "rscode.cmd"),
                    Path.Combine(exeDir, "rscode.exe"),
                    Path.Combine(exeDir, "bin", "antigravity.cmd"),
                    Path.Combine(exeDir, "bin", "antigravity-ide.cmd"),
                    Path.Combine(exeDir, "resources", "app", "bin", "grokcode.cmd"),
                    Path.Combine(exeDir, "bin", "grokcode.cmd"),
                    Path.Combine(exeDir, "resources", "app", "bin", "cursor.cmd"),
                    Path.Combine(exeDir, "bin", "cursor.cmd"),
                    Path.Combine(exeDir, "bin", "windsurf.cmd"),
                    Path.Combine(exeDir, "resources", "app", "bin", "windsurf.cmd"),
                    Path.Combine(exeDir, "bin", "codium.cmd"),
                    Path.Combine(exeDir, "bin", "code.cmd"),
                    Path.Combine(exeDir, "bin", "code-insiders.cmd"),
                    trimmed
                })
                {
                    if (File.Exists(relCandidate)) return relCandidate;
                }
            }
            else if (File.Exists(trimmed))
            {
                return trimmed;
            }

            return null;
        }

        internal static (string label, string[] binaries)[] GetPlatformEditorCliCandidates(string home)
        {
            if (IsWindows)
            {
                string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                string progFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
                string progFilesX86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);

                return new (string, string[])[]
                {
                    ("RSCode", new[]
                    {
                        Path.Combine(localAppData, "Programs", "RSCode", "bin", "rscode.cmd"),
                        Path.Combine(localAppData, "Programs", "RSCode", "rscode.exe"),
                        Path.Combine(progFiles, "RSCode", "bin", "rscode.cmd"),
                        Path.Combine(progFiles, "RSCode", "rscode.exe"),
                        Path.Combine(home, "scoop", "shims", "rscode.cmd"),
                        Path.Combine(home, "scoop", "shims", "rscode.exe"),
                        "rscode.cmd",
                        "rscode.exe"
                    }),
                    ("Antigravity", new[]
                    {
                        Path.Combine(localAppData, "Programs", "Antigravity", "bin", "antigravity.cmd"),
                        Path.Combine(localAppData, "Programs", "Antigravity", "bin", "antigravity-ide.cmd"),
                        Path.Combine(progFiles, "Antigravity", "bin", "antigravity.cmd"),
                        Path.Combine(progFiles, "Antigravity", "bin", "antigravity-ide.cmd"),
                        "antigravity.cmd",
                        "antigravity-ide.cmd"
                    }),
                    ("VS Code", new[]
                    {
                        Path.Combine(localAppData, "Programs", "Microsoft VS Code", "bin", "code.cmd"),
                        Path.Combine(progFiles, "Microsoft VS Code", "bin", "code.cmd"),
                        Path.Combine(progFilesX86, "Microsoft VS Code", "bin", "code.cmd"),
                        Path.Combine(localAppData, "Programs", "Microsoft VS Code Insiders", "bin", "code-insiders.cmd"),
                        "code.cmd"
                    }),
                    ("Cursor", new[]
                    {
                        Path.Combine(localAppData, "Programs", "cursor", "resources", "app", "bin", "cursor.cmd"),
                        Path.Combine(localAppData, "Programs", "Cursor", "resources", "app", "bin", "cursor.cmd"),
                        "cursor.cmd"
                    }),
                    ("GrokCode", new[]
                    {
                        Path.Combine(localAppData, "Programs", "grokcode", "resources", "app", "bin", "grokcode.cmd"),
                        Path.Combine(localAppData, "Programs", "GrokCode", "resources", "app", "bin", "grokcode.cmd"),
                        Path.Combine(localAppData, "Programs", "GrokCode", "bin", "grokcode.cmd"),
                        "grokcode.cmd"
                    }),
                    ("Windsurf", new[]
                    {
                        Path.Combine(localAppData, "Programs", "Windsurf", "bin", "windsurf.cmd"),
                        "windsurf.cmd"
                    }),
                    ("VSCodium", new[]
                    {
                        Path.Combine(localAppData, "Programs", "VSCodium", "bin", "codium.cmd"),
                        Path.Combine(progFiles, "VSCodium", "bin", "codium.cmd"),
                        "codium.cmd"
                    })
                };
            }

            if (IsMacOS)
            {
                string userApps = Path.Combine(home, "Applications");
                return new (string, string[])[]
                {
                    ("RSCode", new[]
                    {
                        "/Applications/RSCode.app/Contents/Resources/app/bin/rscode",
                        "/Applications/RSCode.app/Contents/MacOS/rscode",
                        Path.Combine(userApps, "RSCode.app", "Contents", "Resources", "app", "bin", "rscode"),
                        Path.Combine(userApps, "RSCode.app", "Contents", "MacOS", "rscode"),
                        "/opt/homebrew/bin/rscode",
                        "/usr/local/bin/rscode",
                        Path.Combine(home, ".local", "bin", "rscode"),
                        "rscode"
                    }),
                    ("Antigravity", new[]
                    {
                        "/Applications/Antigravity.app/Contents/Resources/app/bin/antigravity",
                        "/Applications/Antigravity.app/Contents/Resources/app/bin/antigravity-ide",
                        Path.Combine(userApps, "Antigravity.app", "Contents", "Resources", "app", "bin", "antigravity"),
                        "/opt/homebrew/bin/antigravity",
                        "/usr/local/bin/antigravity",
                        "antigravity",
                        "antigravity-ide"
                    }),
                    ("VS Code", new[]
                    {
                        "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code",
                        Path.Combine(userApps, "Visual Studio Code.app", "Contents", "Resources", "app", "bin", "code"),
                        "/Applications/Visual Studio Code - Insiders.app/Contents/Resources/app/bin/code-insiders",
                        "/opt/homebrew/bin/code",
                        "/usr/local/bin/code",
                        "code"
                    }),
                    ("Cursor", new[]
                    {
                        "/Applications/Cursor.app/Contents/Resources/app/bin/cursor",
                        Path.Combine(userApps, "Cursor.app", "Contents", "Resources", "app", "bin", "cursor"),
                        "/opt/homebrew/bin/cursor",
                        "/usr/local/bin/cursor",
                        "cursor"
                    }),
                    ("GrokCode", new[]
                    {
                        "/Applications/GrokCode.app/Contents/Resources/app/bin/grokcode",
                        Path.Combine(userApps, "GrokCode.app", "Contents", "Resources", "app", "bin", "grokcode"),
                        "/opt/homebrew/bin/grokcode",
                        "/usr/local/bin/grokcode",
                        "grokcode"
                    }),
                    ("Windsurf", new[]
                    {
                        "/Applications/Windsurf.app/Contents/Resources/app/bin/windsurf",
                        Path.Combine(userApps, "Windsurf.app", "Contents", "Resources", "app", "bin", "windsurf"),
                        "/opt/homebrew/bin/windsurf",
                        "/usr/local/bin/windsurf",
                        "windsurf"
                    }),
                    ("VSCodium", new[]
                    {
                        "/Applications/VSCodium.app/Contents/Resources/app/bin/codium",
                        Path.Combine(userApps, "VSCodium.app", "Contents", "Resources", "app", "bin", "codium"),
                        "/opt/homebrew/bin/codium",
                        "/usr/local/bin/codium",
                        "codium"
                    })
                };
            }

            // Linux
            return new (string, string[])[]
            {
                ("RSCode", new[]
                {
                    Path.Combine(home, ".local", "bin", "rscode"),
                    "/usr/bin/rscode",
                    "/usr/local/bin/rscode",
                    "/opt/rscode/rscode",
                    "rscode"
                }),
                ("Antigravity", new[]
                {
                    "/usr/bin/antigravity-ide",
                    "/opt/antigravity-ide/bin/antigravity-ide",
                    "/usr/local/bin/antigravity-ide",
                    "antigravity-ide",
                    "/usr/bin/antigravity",
                    "antigravity"
                }),
                ("VS Code", new[]
                {
                    "/usr/bin/code",
                    "/usr/local/bin/code",
                    "/snap/bin/code",
                    "code"
                }),
                ("Cursor", new[]
                {
                    "/usr/bin/cursor",
                    Path.Combine(home, ".local", "bin", "cursor"),
                    "cursor"
                }),
                ("GrokCode", new[]
                {
                    "/usr/bin/grokcode",
                    "/usr/local/bin/grokcode",
                    Path.Combine(home, ".local", "bin", "grokcode"),
                    "grokcode"
                }),
                ("Windsurf", new[]
                {
                    "/usr/bin/windsurf",
                    "/usr/local/bin/windsurf",
                    Path.Combine(home, ".local", "bin", "windsurf"),
                    "windsurf"
                }),
                ("VSCodium", new[]
                {
                    "/usr/bin/codium",
                    "/usr/local/bin/codium",
                    "/snap/bin/codium",
                    "codium"
                })
            };
        }

        internal static string ResolveEditorCliExecutablePath(string binary, string pathEnvOverride = null)
        {
            if (string.IsNullOrWhiteSpace(binary)) return null;
            string trimmed = binary.Trim().Trim('"');
            if (string.IsNullOrEmpty(trimmed)) return null;

            bool hasDirSeparator =
                Path.IsPathRooted(trimmed) ||
                trimmed.IndexOf(Path.DirectorySeparatorChar) >= 0 ||
                trimmed.IndexOf(Path.AltDirectorySeparatorChar) >= 0;

            if (hasDirSeparator)
            {
                return File.Exists(trimmed) ? NormalizePath(trimmed) : null;
            }

            string pathEnv = pathEnvOverride ?? Environment.GetEnvironmentVariable("PATH") ?? string.Empty;
            bool hasExt = !string.IsNullOrEmpty(Path.GetExtension(trimmed));
            string[] winExts = IsWindows && !hasExt
                ? new[] { ".cmd", ".bat", ".exe", string.Empty }
                : new[] { string.Empty };

            foreach (string rawDir in pathEnv.Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries))
            {
                string dir = rawDir.Trim().Trim('"');
                if (string.IsNullOrEmpty(dir)) continue;
                foreach (string ext in winExts)
                {
                    try
                    {
                        string candidate = Path.Combine(dir, trimmed + ext);
                        if (File.Exists(candidate))
                        {
                            return NormalizePath(candidate);
                        }
                    }
                    catch
                    {
                        // Ignore malformed PATH entries
                    }
                }
            }

            return null;
        }

        internal static bool TryRegisterTriedEditorBinary(
            HashSet<string> triedBinaries,
            string rawCandidate,
            out string resolvedPath,
            string pathEnvOverride = null)
        {
            resolvedPath = ResolveEditorCliExecutablePath(rawCandidate, pathEnvOverride);
            if (string.IsNullOrEmpty(resolvedPath))
            {
                return false;
            }

            string physicalPath = MonocleWorktreeManager.ResolvePhysicalRealpath(resolvedPath);
            if (triedBinaries.Contains(rawCandidate) ||
                triedBinaries.Contains(resolvedPath) ||
                (!string.IsNullOrEmpty(physicalPath) && triedBinaries.Contains(physicalPath)))
            {
                return false;
            }

            triedBinaries.Add(rawCandidate);
            triedBinaries.Add(resolvedPath);
            if (!string.IsNullOrEmpty(physicalPath))
            {
                triedBinaries.Add(physicalPath);
            }

            return true;
        }

        internal static bool RequiresRscodeNodeCliBootstrap(string binary, string resolvedPath)
        {
            static bool IsRscodeStem(string candidate)
            {
                if (string.IsNullOrWhiteSpace(candidate)) return false;
                string stem = Path.GetFileNameWithoutExtension(candidate.Trim().Trim('"')).ToLowerInvariant();
                return stem is "rscode" or "rscode-insiders" or "rscode - insiders";
            }

            string physicalPath = !string.IsNullOrEmpty(resolvedPath)
                ? MonocleWorktreeManager.ResolvePhysicalRealpath(resolvedPath)
                : null;

            if (!IsRscodeStem(binary) && !IsRscodeStem(resolvedPath) && !IsRscodeStem(physicalPath))
            {
                return false;
            }

            string checkPath = !string.IsNullOrEmpty(resolvedPath) ? resolvedPath : binary.Trim().Trim('"');
            string ext = Path.GetExtension(checkPath).ToLowerInvariant();
            if (ext is ".cmd" or ".bat" or ".ps1" or ".sh")
            {
                return false;
            }

            string inspectFile = !string.IsNullOrEmpty(physicalPath) && File.Exists(physicalPath)
                ? physicalPath
                : checkPath;

            if (!File.Exists(inspectFile))
            {
                return false;
            }

            try
            {
                byte[] header = new byte[4];
                int read;
                using (var fs = new FileStream(inspectFile, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
                {
                    read = fs.Read(header, 0, header.Length);
                }

                // Windows PE executable ('MZ')
                if (read >= 2 && header[0] == (byte)'M' && header[1] == (byte)'Z')
                {
                    return true;
                }

                if (read < 4)
                {
                    return false;
                }

                // Linux ELF executable (0x7F 'E' 'L' 'F')
                if (header[0] == 0x7F && header[1] == (byte)'E' && header[2] == (byte)'L' && header[3] == (byte)'F')
                {
                    return true;
                }

                // macOS Mach-O (32/64-bit, big/little endian) and Universal/Fat binaries
                uint magicBe = ((uint)header[0] << 24) | ((uint)header[1] << 16) | ((uint)header[2] << 8) | header[3];
                return magicBe is
                    0xFEEDFACEu or
                    0xCEFAEDFEu or
                    0xFEEDFACFu or
                    0xCFFAEDFEu or
                    0xCAFEBABEu or
                    0xBEBAFECAu or
                    0xCAFEBABFu or
                    0xBFBAFECAu;
            }
            catch
            {
                return false;
            }
        }

        internal static ProcessStartInfo BuildEditorCliStartInfo(
            string binary,
            string arguments,
            string workingDirectory,
            bool redirectOutput,
            string pathEnvOverride = null)
        {
            string resolvedPath = ResolveEditorCliExecutablePath(binary, pathEnvOverride) ?? binary.Trim().Trim('"');
            bool useRscodeNodeCli = RequiresRscodeNodeCliBootstrap(binary, resolvedPath);

            string effectiveArgs = useRscodeNodeCli
                ? (string.IsNullOrWhiteSpace(arguments) ? "\"app/out/cli.js\"" : $"\"app/out/cli.js\" {arguments}")
                : (arguments ?? string.Empty);

            ProcessStartInfo psi;
            if (IsWindows &&
                (resolvedPath.EndsWith(".cmd", StringComparison.OrdinalIgnoreCase) ||
                 resolvedPath.EndsWith(".bat", StringComparison.OrdinalIgnoreCase)))
            {
                // On Windows, .cmd/.bat launchers must run through cmd.exe when UseShellExecute is false
                psi = new ProcessStartInfo
                {
                    FileName = "cmd.exe",
                    Arguments = string.IsNullOrWhiteSpace(effectiveArgs)
                        ? $"/d /s /c \"\"{resolvedPath}\"\""
                        : $"/d /s /c \"\"{resolvedPath}\" {effectiveArgs}\"",
                    WorkingDirectory = !string.IsNullOrEmpty(workingDirectory) ? workingDirectory : string.Empty,
                    UseShellExecute = false,
                    RedirectStandardOutput = redirectOutput,
                    RedirectStandardError = redirectOutput,
                    CreateNoWindow = true
                };
            }
            else
            {
                psi = new ProcessStartInfo
                {
                    FileName = resolvedPath,
                    Arguments = effectiveArgs,
                    WorkingDirectory = !string.IsNullOrEmpty(workingDirectory) ? workingDirectory : string.Empty,
                    UseShellExecute = false,
                    RedirectStandardOutput = redirectOutput,
                    RedirectStandardError = redirectOutput,
                    CreateNoWindow = true
                };
            }

            if (useRscodeNodeCli)
            {
                psi.Environment["ELECTRON_RUN_AS_NODE"] = "1";
            }

            return psi;
        }

        internal static bool TryLaunchDetachedProcess(string binary, string arguments, string workingDirectory)
        {
            if (string.IsNullOrWhiteSpace(binary)) return false;

            try
            {
                ProcessStartInfo psi = BuildEditorCliStartInfo(
                    binary,
                    arguments,
                    workingDirectory,
                    redirectOutput: false);

                Process proc = Process.Start(psi);
                return proc != null;
            }
            catch
            {
                return false;
            }
        }

        private static bool TryRunCliInstall(string binary, string vsixPath)
        {
            try
            {
                ProcessStartInfo psi = BuildEditorCliStartInfo(
                    binary,
                    $"--install-extension \"{vsixPath}\" --force",
                    workingDirectory: null,
                    redirectOutput: true);

                using Process proc = Process.Start(psi);
                if (proc == null) return false;
                proc.OutputDataReceived += (_, _) => { };
                proc.ErrorDataReceived += (_, _) => { };
                proc.BeginOutputReadLine();
                proc.BeginErrorReadLine();
                if (!proc.WaitForExit(15000))
                {
                    try { proc.Kill(); } catch { }
                    return false;
                }
                return proc.ExitCode == 0;
            }
            catch
            {
                return false;
            }
        }

        internal static string GetProjectRoot() => NormalizePath(Directory.GetParent(Application.dataPath)!.FullName);

        internal static bool IsLiveBridgeEnabled()
        {
            try
            {
                SyncConfig cfg = LoadOrCreateConfig(GetProjectRoot(), createIfMissing: false);
                return cfg == null || cfg.enableLiveBridge;
            }
            catch
            {
                return true;
            }
        }

        internal static string ResolveMonocleExtensionSourceDir(string projectRoot)
        {
            return ResolveMonoclePackageSubdirectory(projectRoot, "VSCodeExtension~");
        }

        internal static string ResolveMonocleZedExtensionSourceDir(string projectRoot)
        {
            return ResolveMonoclePackageSubdirectory(projectRoot, "ZedExtension~");
        }

        private static string ResolveMonoclePackageSubdirectory(string projectRoot, string folderName)
        {
            UnityEditor.PackageManager.PackageInfo monoclePkg = null;
            try
            {
                monoclePkg = GetRegisteredPackagesNoInline()
                    .FirstOrDefault(p => p.name == "com.moritzwundke.monocle");
            }
            catch
            {
                // Headless .NET test host fallback outside native Unity C++ runtime
            }

            string candidate = monoclePkg != null && !string.IsNullOrEmpty(monoclePkg.resolvedPath)
                ? Path.Combine(monoclePkg.resolvedPath, folderName)
                : Path.Combine(projectRoot, "Packages", "com.moritzwundke.monocle", folderName);

            return Directory.Exists(candidate) ? NormalizePath(candidate) : null;
        }

        [MethodImpl(MethodImplOptions.NoInlining)]
        private static UnityEditor.PackageManager.PackageInfo[] GetRegisteredPackagesNoInline() =>
            UnityEditor.PackageManager.PackageInfo.GetAllRegisteredPackages();

        internal static string GetZedInstalledExtensionsDirectory(string userHomeOverride = null)
        {
            if (!string.IsNullOrWhiteSpace(ZedExtensionsDirOverrideForTesting))
            {
                return NormalizePath(ZedExtensionsDirOverrideForTesting);
            }

            string home = !string.IsNullOrWhiteSpace(userHomeOverride)
                ? userHomeOverride
                : Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);

            if (IsMacOS)
            {
                return Path.Combine(home, "Library", "Application Support", "Zed", "extensions", "installed");
            }

            if (IsWindows)
            {
                string localApp = !string.IsNullOrWhiteSpace(userHomeOverride)
                    ? Path.Combine(home, "AppData", "Local")
                    : Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                if (string.IsNullOrWhiteSpace(localApp))
                {
                    localApp = Path.Combine(home, "AppData", "Local");
                }
                return Path.Combine(localApp, "Zed", "extensions", "installed");
            }

            string xdgData = string.IsNullOrWhiteSpace(userHomeOverride)
                ? Environment.GetEnvironmentVariable("XDG_DATA_HOME")
                : null;
            string dataRoot = !string.IsNullOrWhiteSpace(xdgData)
                ? xdgData
                : Path.Combine(home, ".local", "share");
            return Path.Combine(dataRoot, "zed", "extensions", "installed");
        }

        internal static bool IsMonocleZedExtensionInstalled(out string installedVersion, string userHomeOverride = null)
        {
            installedVersion = null;
            try
            {
                string installedRoot = GetZedInstalledExtensionsDirectory(userHomeOverride);
                string manifestToml = Path.Combine(installedRoot, "monocle-unity", "extension.toml");
                if (!File.Exists(manifestToml))
                {
                    return false;
                }

                foreach (string rawLine in File.ReadAllLines(manifestToml, Encoding.UTF8))
                {
                    string line = rawLine.Trim();
                    if (!line.StartsWith("version", StringComparison.Ordinal)) continue;
                    int eq = line.IndexOf('=');
                    if (eq < 0) continue;
                    string ver = line.Substring(eq + 1).Trim().Trim('"', '\'').Trim();
                    if (!string.IsNullOrEmpty(ver))
                    {
                        installedVersion = ver;
                        break;
                    }
                }

                installedVersion ??= "0.9.0";
                return true;
            }
            catch
            {
                return false;
            }
        }

        internal static bool SyncZedSupportingBundles(string projectRoot)
        {
            if (string.IsNullOrWhiteSpace(projectRoot)) return false;
            bool anyChanged = false;

            // 1. Sync VSCodeExtension~/schemas/*.schema.json -> Library/Monocle/schemas/
            //    and VSCodeExtension~/monocle-lsp.js + monocle-mcp.js + src/ -> Library/Monocle/mcp/
            string vsExtSrc = ResolveMonocleExtensionSourceDir(projectRoot);
            if (!string.IsNullOrEmpty(vsExtSrc) && Directory.Exists(vsExtSrc))
            {
                string srcSchemas = Path.Combine(vsExtSrc, "schemas");
                if (Directory.Exists(srcSchemas))
                {
                    anyChanged |= SyncDirectoryTreeFiltered(
                        srcSchemas,
                        Path.Combine(projectRoot, SchemasRelativeDir));
                }

                string mcpDestDir = Path.Combine(projectRoot, "Library", "Monocle", "mcp");
                Directory.CreateDirectory(mcpDestDir);
                foreach (string entryScript in new[] { "monocle-mcp.js", "monocle-lsp.js" })
                {
                    string srcScript = Path.Combine(vsExtSrc, entryScript);
                    if (File.Exists(srcScript))
                    {
                        anyChanged |= CopyBinaryFileIfChanged(srcScript, Path.Combine(mcpDestDir, entryScript));
                    }
                }

                string srcJsModules = Path.Combine(vsExtSrc, "src");
                if (Directory.Exists(srcJsModules))
                {
                    anyChanged |= SyncDirectoryTreeFiltered(srcJsModules, Path.Combine(mcpDestDir, "src"));
                }
            }

            // 2. Sync ZedExtension~/ -> Library/Monocle/zed-extension/ (clean non-'~' folder for `zed: install dev extension`)
            string zedExtSrc = ResolveMonocleZedExtensionSourceDir(projectRoot);
            if (!string.IsNullOrEmpty(zedExtSrc) && Directory.Exists(zedExtSrc))
            {
                anyChanged |= SyncDirectoryTreeFiltered(
                    zedExtSrc,
                    Path.Combine(projectRoot, ZedExtensionBundleRelativeDir),
                    skipFolderNames: new[] { "target", ".git" });
            }

            return anyChanged;
        }

        internal static string RevealZedExtensionBundle(string projectRoot)
        {
            if (string.IsNullOrWhiteSpace(projectRoot))
            {
                projectRoot = GetProjectRoot();
            }

            SyncZedSupportingBundles(projectRoot);
            string zedExtDir = Path.Combine(projectRoot, ZedExtensionBundleRelativeDir);
            if (!Directory.Exists(zedExtDir))
            {
                string pkgZedExt = ResolveMonocleZedExtensionSourceDir(projectRoot);
                if (!string.IsNullOrEmpty(pkgZedExt) && Directory.Exists(pkgZedExt))
                {
                    zedExtDir = pkgZedExt;
                }
            }

            try
            {
                GUIUtility.systemCopyBuffer = zedExtDir;
                if (!Application.isBatchMode && !string.IsNullOrEmpty(zedExtDir) && Directory.Exists(zedExtDir))
                {
                    EditorUtility.RevealInFinder(zedExtDir);
                }
            }
            catch
            {
                // Ignore GUI/Finder calls in headless batch tests
            }

            Debug.Log($"[Monocle] Companion Zed extension source staged at '{zedExtDir}' (copied to clipboard).");
            return zedExtDir;
        }

        private static bool SyncDirectoryTreeFiltered(
            string sourceDir,
            string destDir,
            string[] skipFolderNames = null)
        {
            if (!Directory.Exists(sourceDir)) return false;
            bool changed = false;
            Directory.CreateDirectory(destDir);

            foreach (string srcFile in Directory.GetFiles(sourceDir))
            {
                if (srcFile.EndsWith(".meta", StringComparison.OrdinalIgnoreCase)) continue;
                string fileName = Path.GetFileName(srcFile);
                if (fileName == ".DS_Store") continue;
                changed |= CopyBinaryFileIfChanged(srcFile, Path.Combine(destDir, fileName));
            }

            foreach (string srcSubDir in Directory.GetDirectories(sourceDir))
            {
                string dirName = Path.GetFileName(srcSubDir);
                if (string.IsNullOrEmpty(dirName)) continue;
                if (skipFolderNames != null &&
                    skipFolderNames.Any(s => string.Equals(s, dirName, StringComparison.OrdinalIgnoreCase)))
                {
                    continue;
                }
                changed |= SyncDirectoryTreeFiltered(srcSubDir, Path.Combine(destDir, dirName), skipFolderNames);
            }

            return changed;
        }

        private static bool CopyBinaryFileIfChanged(string srcPath, string destPath)
        {
            byte[] srcBytes = File.ReadAllBytes(srcPath);
            if (File.Exists(destPath))
            {
                byte[] existingBytes = File.ReadAllBytes(destPath);
                if (srcBytes.Length == existingBytes.Length && srcBytes.SequenceEqual(existingBytes))
                {
                    return false;
                }
            }

            string parent = Path.GetDirectoryName(destPath);
            if (!string.IsNullOrEmpty(parent)) Directory.CreateDirectory(parent);
            File.WriteAllBytes(destPath, srcBytes);
            return true;
        }

        internal static string ResolveSolutionFileNameForRoot(string projectRoot) =>
            Path.GetFileName(ResolveSolutionFilePath(projectRoot));

        internal static string GetZedWorkspaceSlotDirectory(string projectRoot)
        {
            string normRoot = NormalizePath(projectRoot);
            string rawName = Path.GetFileName(normRoot);
            string slug = SanitizeSinglePathSegment(string.IsNullOrWhiteSpace(rawName) ? "UnityProject" : rawName, maxLength: 40);

            string hashInput = IsWindows ? normRoot.ToLowerInvariant() : normRoot;
            string hash8;
            using (SHA256 sha = SHA256.Create())
            {
                byte[] bytes = sha.ComputeHash(Encoding.UTF8.GetBytes(hashInput));
                var sb = new StringBuilder(8);
                for (int i = 0; i < 4; i++)
                {
                    sb.Append(bytes[i].ToString("x2", CultureInfo.InvariantCulture));
                }
                hash8 = sb.ToString();
            }

            string baseDir;
            if (!string.IsNullOrWhiteSpace(ZedWorkspacesBaseDirOverrideForTesting))
            {
                baseDir = NormalizePath(ZedWorkspacesBaseDirOverrideForTesting);
            }
            else if (IsMacOS)
            {
                string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
                baseDir = Path.Combine(home, "Library", "Application Support", "Monocle", "ZedWorkspaces");
            }
            else if (IsWindows)
            {
                string localApp = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                if (string.IsNullOrWhiteSpace(localApp))
                {
                    localApp = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "AppData", "Local");
                }
                baseDir = Path.Combine(localApp, "Monocle", "ZedWorkspaces");
            }
            else
            {
                string xdgData = Environment.GetEnvironmentVariable("XDG_DATA_HOME");
                string dataRoot = !string.IsNullOrWhiteSpace(xdgData)
                    ? xdgData
                    : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".local", "share");
                baseDir = Path.Combine(dataRoot, "monocle", "zed-workspaces");
            }

            return Path.Combine(baseDir, $"{slug}-{hash8}");
        }

        internal static string GetZedUpmPackagesHubDirectory(string projectRoot) =>
            Path.Combine(GetZedWorkspaceSlotDirectory(projectRoot), ZedUpmPackagesHubFolderName);

        internal static string SanitizeSinglePathSegment(string raw, int maxLength = 80)
        {
            if (string.IsNullOrWhiteSpace(raw)) return "package";

            var sb = new StringBuilder(raw.Length);
            bool prevSpace = false;
            foreach (char c in raw.Trim())
            {
                if (c < 32 || c == '/' || c == '\\' || c == ':' || c == '*' || c == '?' || c == '"' || c == '<' || c == '>' || c == '|')
                {
                    sb.Append('-');
                    prevSpace = false;
                }
                else if (char.IsWhiteSpace(c))
                {
                    if (!prevSpace)
                    {
                        sb.Append(' ');
                        prevSpace = true;
                    }
                }
                else
                {
                    sb.Append(c);
                    prevSpace = false;
                }
            }

            string cleaned = sb.ToString().Trim().TrimEnd('.');
            if (maxLength > 0 && cleaned.Length > maxLength)
            {
                int cut = maxLength;
                if (char.IsHighSurrogate(cleaned[cut - 1]))
                {
                    cut--;
                }
                cleaned = cleaned.Substring(0, Math.Max(1, cut)).Trim().TrimEnd('.');
            }

            return string.IsNullOrEmpty(cleaned) ? "package" : cleaned;
        }

        internal static string ToWorkspaceRelativePath(string projectRoot, string targetFullPath)
        {
            string rel = Path.GetRelativePath(projectRoot, targetFullPath).Replace('\\', '/');
            return string.IsNullOrEmpty(rel) ? "." : rel;
        }

        internal static string NormalizePath(string path)
        {
            string full = Path.GetFullPath(path);
            string root = Path.GetPathRoot(full) ?? string.Empty;
            if (full.Length <= root.Length)
            {
                return full;
            }
            return full.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        }

        internal static string StripJsonComments(string jsonc)
        {
            var sb = new StringBuilder(jsonc.Length);
            bool inString = false, inLineComment = false, inBlockComment = false;

            for (int i = 0; i < jsonc.Length; i++)
            {
                char c = jsonc[i];
                char next = i + 1 < jsonc.Length ? jsonc[i + 1] : '\0';

                if (inLineComment)
                {
                    if (c == '\n' || c == '\r') { inLineComment = false; sb.Append(c); }
                    continue;
                }
                if (inBlockComment)
                {
                    if (c == '*' && next == '/') { inBlockComment = false; i++; }
                    continue;
                }
                if (inString)
                {
                    sb.Append(c);
                    if (c == '\\' && next != '\0') { sb.Append(next); i++; }
                    else if (c == '"') inString = false;
                    continue;
                }
                if (c == '"') { inString = true; sb.Append(c); }
                else if (c == '/' && next == '/') { inLineComment = true; i++; }
                else if (c == '/' && next == '*') { inBlockComment = true; i++; }
                else sb.Append(c);
            }

            string noComments = sb.ToString();
            var clean = new StringBuilder(noComments.Length);
            inString = false;
            for (int i = 0; i < noComments.Length; i++)
            {
                char c = noComments[i];
                char next = i + 1 < noComments.Length ? noComments[i + 1] : '\0';
                if (inString)
                {
                    clean.Append(c);
                    if (c == '\\' && next != '\0') { clean.Append(next); i++; }
                    else if (c == '"') inString = false;
                    continue;
                }
                if (c == '"') { inString = true; clean.Append(c); continue; }
                if (c == ',')
                {
                    int lookahead = i + 1;
                    while (lookahead < noComments.Length && char.IsWhiteSpace(noComments[lookahead])) lookahead++;
                    if (lookahead < noComments.Length && (noComments[lookahead] == '}' || noComments[lookahead] == ']')) continue;
                }
                clean.Append(c);
            }
            return clean.ToString();
        }

        internal static class MiniJson
        {
            public static object Deserialize(string json) => string.IsNullOrEmpty(json) ? null : Parser.Parse(json);
            public static string Serialize(object obj, bool pretty) => Serializer.Serialize(obj, pretty);

            private sealed class Parser : IDisposable
            {
                private StringReader _json;
                private Parser(string jsonString) => _json = new StringReader(jsonString);
                public static object Parse(string jsonString) { using var i = new Parser(jsonString); return i.ParseValue(); }
                public void Dispose() { _json?.Dispose(); _json = null; }

                private Dictionary<string, object> ParseObject()
                {
                    var table = new Dictionary<string, object>();
                    _json.Read();
                    while (true)
                    {
                        switch (NextToken)
                        {
                            case Token.None: return null;
                            case Token.Comma: continue;
                            case Token.CurlyClose: return table;
                            default:
                                string name = ParseString();
                                if (name == null || NextToken != Token.Colon) return null;
                                _json.Read();
                                table[name] = ParseValue();
                                break;
                        }
                    }
                }

                private List<object> ParseArray()
                {
                    var array = new List<object>();
                    _json.Read();
                    while (true)
                    {
                        Token t = NextToken;
                        switch (t)
                        {
                            case Token.None: return null;
                            case Token.Comma: continue;
                            case Token.SquaredClose: return array;
                            default: array.Add(ParseByToken(t)); break;
                        }
                    }
                }

                private object ParseValue() => ParseByToken(NextToken);

                private object ParseByToken(Token token) => token switch
                {
                    Token.String => ParseString(),
                    Token.Number => ParseNumber(),
                    Token.CurlyOpen => ParseObject(),
                    Token.SquaredOpen => ParseArray(),
                    Token.True => true,
                    Token.False => false,
                    _ => null
                };

                private string ParseString()
                {
                    var s = new StringBuilder();
                    _json.Read();
                    while (_json.Peek() != -1)
                    {
                        char c = NextChar;
                        if (c == '"') break;
                        if (c == '\\')
                        {
                            if (_json.Peek() == -1) break;
                            c = NextChar;
                            switch (c)
                            {
                                case '"': case '\\': case '/': s.Append(c); break;
                                case 'b': s.Append('\b'); break;
                                case 'f': s.Append('\f'); break;
                                case 'n': s.Append('\n'); break;
                                case 'r': s.Append('\r'); break;
                                case 't': s.Append('\t'); break;
                                case 'u':
                                    var hex = new char[4];
                                    for (int i = 0; i < 4; i++) hex[i] = NextChar;
                                    s.Append((char)Convert.ToInt32(new string(hex), 16));
                                    break;
                            }
                        }
                        else s.Append(c);
                    }
                    return s.ToString();
                }

                private object ParseNumber()
                {
                    string num = NextWord;
                    if (num.IndexOf('.') == -1 && num.IndexOf('e') == -1 && num.IndexOf('E') == -1 &&
                        long.TryParse(num, NumberStyles.Any, CultureInfo.InvariantCulture, out long l)) return l;
                    double.TryParse(num, NumberStyles.Any, CultureInfo.InvariantCulture, out double d);
                    return d;
                }

                private void EatWhitespace()
                {
                    while (_json.Peek() != -1 && char.IsWhiteSpace(PeekChar)) _json.Read();
                }

                private char PeekChar => Convert.ToChar(_json.Peek());
                private char NextChar => Convert.ToChar(_json.Read());

                private string NextWord
                {
                    get
                    {
                        var w = new StringBuilder();
                        while (_json.Peek() != -1 && !IsWordBreak(PeekChar)) w.Append(NextChar);
                        return w.ToString();
                    }
                }

                private Token NextToken
                {
                    get
                    {
                        EatWhitespace();
                        if (_json.Peek() == -1) return Token.None;
                        switch (PeekChar)
                        {
                            case '{': return Token.CurlyOpen;
                            case '}': _json.Read(); return Token.CurlyClose;
                            case '[': return Token.SquaredOpen;
                            case ']': _json.Read(); return Token.SquaredClose;
                            case ',': _json.Read(); return Token.Comma;
                            case '"': return Token.String;
                            case ':': return Token.Colon;
                            case '-': case >= '0' and <= '9': return Token.Number;
                        }
                        return NextWord switch
                        {
                            "false" => Token.False,
                            "true" => Token.True,
                            "null" => Token.Null,
                            _ => Token.None
                        };
                    }
                }

                private static bool IsWordBreak(char c) => char.IsWhiteSpace(c) || "{}[],:\"".IndexOf(c) != -1;
                private enum Token { None, CurlyOpen, CurlyClose, SquaredOpen, SquaredClose, Colon, Comma, String, Number, True, False, Null }
            }

            private sealed class Serializer
            {
                private readonly StringBuilder _b = new StringBuilder();
                private readonly bool _pretty;
                private Serializer(bool pretty) => _pretty = pretty;
                public static string Serialize(object obj, bool pretty) { var s = new Serializer(pretty); s.SerializeValue(obj, 0); return s._b.ToString(); }

                private void SerializeValue(object value, int indent)
                {
                    switch (value)
                    {
                        case null: _b.Append("null"); break;
                        case string str: SerializeString(str); break;
                        case bool b: _b.Append(b ? "true" : "false"); break;
                        case IList<object> list: SerializeArray(list, indent); break;
                        case IDictionary<string, object> dict: SerializeObject(dict, indent); break;
                        default:
                            if (value is float f) _b.Append(f.ToString("R", CultureInfo.InvariantCulture));
                            else if (value is int or uint or long or sbyte or byte or short or ushort or ulong) _b.Append(value);
                            else if (value is double or decimal) _b.Append(Convert.ToDouble(value).ToString("R", CultureInfo.InvariantCulture));
                            else SerializeString(value.ToString());
                            break;
                    }
                }

                private void SerializeObject(IDictionary<string, object> obj, int indent)
                {
                    bool first = true;
                    _b.Append('{');
                    foreach (var kvp in obj)
                    {
                        if (!first) _b.Append(',');
                        Indent(indent + 1);
                        SerializeString(kvp.Key);
                        _b.Append(_pretty ? ": " : ":");
                        SerializeValue(kvp.Value, indent + 1);
                        first = false;
                    }
                    if (!first) Indent(indent);
                    _b.Append('}');
                }

                private void SerializeArray(IList<object> arr, int indent)
                {
                    bool first = true;
                    _b.Append('[');
                    foreach (object item in arr)
                    {
                        if (!first) _b.Append(',');
                        Indent(indent + 1);
                        SerializeValue(item, indent + 1);
                        first = false;
                    }
                    if (!first) Indent(indent);
                    _b.Append(']');
                }

                private void SerializeString(string str)
                {
                    _b.Append('"');
                    foreach (char c in str)
                    {
                        switch (c)
                        {
                            case '"': _b.Append("\\\""); break;
                            case '\\': _b.Append("\\\\"); break;
                            case '\b': _b.Append("\\b"); break;
                            case '\f': _b.Append("\\f"); break;
                            case '\n': _b.Append("\\n"); break;
                            case '\r': _b.Append("\\r"); break;
                            case '\t': _b.Append("\\t"); break;
                            default:
                                int cp = Convert.ToInt32(c);
                                if (cp >= 32 && cp <= 126) _b.Append(c);
                                else _b.Append("\\u" + cp.ToString("x4"));
                                break;
                        }
                    }
                    _b.Append('"');
                }

                private void Indent(int level) { if (_pretty) { _b.Append('\n'); _b.Append(' ', level * 2); } }
            }
        }
    }
}
