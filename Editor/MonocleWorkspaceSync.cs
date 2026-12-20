using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net.Http;
using System.Text;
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
        private const string ManagedTagPrefix = "[UPM] ";
        private const string LegacyRepoTagPrefix = "[UPM-Git] ";
        private const string UnityAttachConfigName = "Attach to Unity Editor";
        private const string ConfigRelativePath = "ProjectSettings/Monocle.json";
        private const string UpmIndexRelativePath = "Library/Monocle/upm-packages.json";
        private const string AnalyzerDllRelativePath = "Library/Monocle/Analyzers/Microsoft.Unity.Analyzers.dll";
        private const string FallbackAnalyzerVersion = "1.22.0";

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
        internal sealed class SyncConfig
        {
            public bool autoSyncOnSlnGeneration = true;
            public bool includeEmbeddedPackages = true;
            public bool includeReadOnlyPackages = true;
            public bool includeTransitivePackages = true;
            public bool includeUnityModules = false;
            public bool registerGitRepositories = true;
            public bool registerGitRepositoriesWithoutRemotes = false;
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
            public StyleGuideConfig styleGuide = new StyleGuideConfig();
        }

        static MonocleWorkspaceSync()
        {
            Events.registeredPackages += OnRegisteredPackages;
            EditorApplication.delayCall += () =>
            {
                SyncIfAutoEnabled(slnPathOverride: null, slnContentOverride: null);
            };
        }

        private static void OnRegisteredPackages(PackageRegistrationEventArgs args)
        {
            if ((args.added != null && args.added.Count > 0) ||
                (args.removed != null && args.removed.Count > 0) ||
                (args.changedTo != null && args.changedTo.Count > 0))
            {
                EditorApplication.delayCall += () =>
                {
                    SyncIfAutoEnabled(slnPathOverride: null, slnContentOverride: null);
                };
            }
        }

        public static string OnGeneratedSlnSolution(string path, string content)
        {
            SyncIfAutoEnabled(slnPathOverride: path, slnContentOverride: content);
            return content;
        }

        public static string OnGeneratedCSProject(string path, string content)
        {
            try
            {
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
            SyncIfAutoEnabled(slnPathOverride: null, slnContentOverride: null);
        }

        private static void SyncIfAutoEnabled(string slnPathOverride, string slnContentOverride)
        {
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
                Debug.LogWarning($"[Monocle] Failed to sync .code-workspace: {ex.Message}");
            }
        }

        [MenuItem("Assets/Monocle/Sync Workspace Now", priority = 1050)]
        public static void SyncWorkspaceMenu()
        {
            SyncWorkspace(silent: false, slnPathOverride: null, slnContentOverride: null);
        }

        [MenuItem("Assets/Monocle/Create or Edit Config", priority = 1051)]
        public static void CreateOrEditConfigMenu()
        {
            string projectRoot = GetProjectRoot();
            LoadOrCreateConfig(projectRoot, createIfMissing: true);
            string fullConfigPath = Path.Combine(projectRoot, ConfigRelativePath);
            EditorUtility.OpenWithDefaultApp(fullConfigPath);
        }

        [MenuItem("Assets/Monocle/Install or Update IDE Extension", priority = 1053)]
        public static void InstallVsCodeExtensionMenu()
        {
            try
            {
                string projectRoot = GetProjectRoot();
                UnityEditor.PackageManager.PackageInfo monoclePkg = UnityEditor.PackageManager.PackageInfo
                    .GetAllRegisteredPackages()
                    .FirstOrDefault(p => p.name == "com.moritzwundke.monocle");

                string extSourceDir = monoclePkg != null && !string.IsNullOrEmpty(monoclePkg.resolvedPath)
                    ? Path.Combine(monoclePkg.resolvedPath, "VSCodeExtension~")
                    : Path.Combine(projectRoot, "Packages", "com.moritzwundke.monocle", "VSCodeExtension~");

                if (!Directory.Exists(extSourceDir))
                {
                    Debug.LogWarning($"[Monocle] Could not find VSCodeExtension~ directory at '{extSourceDir}'.");
                    return;
                }

                string vsixPath = BuildVsixArchive(projectRoot, extSourceDir, out string extVersion);
                var installedTargets = TryInstallVsixIntoEditors(vsixPath);

                if (installedTargets.Count > 0)
                {
                    Debug.Log($"[Monocle] Installed monocle-vscode v{extVersion} into: {string.Join(", ", installedTargets)}. Run 'Developer: Reload Window' in your editor to activate.");
                }
                else
                {
                    EditorUtility.RevealInFinder(vsixPath);
                    Debug.Log($"[Monocle] Built '{vsixPath}' (v{extVersion}). In your IDE, run 'Extensions: Install from VSIX...' and select this file.");
                }
            }
            catch (Exception ex)
            {
                Debug.LogWarning($"[Monocle] Failed to package/install IDE extension: {ex.Message}");
            }
        }

        [MenuItem("Assets/Monocle/Install or Update Unity Roslyn Analyzers", priority = 1055)]
        public static void InstallUnityAnalyzersMenu()
        {
            string projectRoot = GetProjectRoot();
            if (TryDownloadUnityAnalyzers(projectRoot, out string version, out string error))
            {
                try
                {
                    CodeEditor.CurrentEditor?.SyncAll();
                }
                catch
                {
                    // Ignore if no external editor active
                }
                SyncWorkspace(silent: true, slnPathOverride: null, slnContentOverride: null);
                Debug.Log($"[Monocle] Installed Microsoft.Unity.Analyzers v{version} into '{AnalyzerDllRelativePath}' and updated .csproj files.");
            }
            else
            {
                Debug.LogWarning($"[Monocle] Failed to install Microsoft.Unity.Analyzers: {error}");
            }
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

        [MenuItem("Assets/Monocle/Diagnose Solution & C# Dev Kit", priority = 1052)]
        public static void DiagnoseSlnMenu()
        {
            string projectRoot = GetProjectRoot();
            string slnPath = ResolveSolutionFilePath(projectRoot);
            string slnFileName = Path.GetFileName(slnPath);

            var report = new StringBuilder();
            report.AppendLine("[Monocle] C# Dev Kit & Solution Diagnostic Report:");

            // 1. Check Visual Studio Editor package (required for VS Code C# Dev Kit in Unity 2022+/6)
            UnityEditor.PackageManager.PackageInfo[] allPackages = UnityEditor.PackageManager.PackageInfo.GetAllRegisteredPackages();
            UnityEditor.PackageManager.PackageInfo vsPkg = allPackages.FirstOrDefault(p => p.name == "com.unity.ide.visualstudio");
            UnityEditor.PackageManager.PackageInfo oldVsCodePkg = allPackages.FirstOrDefault(p => p.name == "com.unity.ide.vscode");

            if (oldVsCodePkg != null)
            {
                report.AppendLine($"  - WARNING: Deprecated 'com.unity.ide.vscode' ({oldVsCodePkg.version}) is installed. Remove it and use 'com.unity.ide.visualstudio' (2.0.22+) for C# Dev Kit.");
            }

            if (vsPkg == null)
            {
                report.AppendLine("  - ERROR: 'com.unity.ide.visualstudio' is NOT installed. Install it via Package Manager so Unity generates modern SDK-style .csproj files.");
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
                    report.AppendLine("  -> FIX: Open Edit > Preferences > External Tools, check 'Embedded packages' and 'Local packages' under 'Generate .csproj files for', and click 'Regenerate project files'.");
                }
            }

            Debug.Log(report.ToString());
        }

        public static void SyncWorkspace(bool silent, string slnPathOverride, string slnContentOverride)
        {
            string projectRoot = GetProjectRoot();
            string projectName = Path.GetFileName(projectRoot);
            string workspacePath = Path.Combine(projectRoot, $"{projectName}.code-workspace");
            string upmIndexPath = Path.Combine(projectRoot, UpmIndexRelativePath);

            string packageCacheRoot = NormalizePath(Path.Combine(projectRoot, "Library", "PackageCache"));
            string editorContentsRoot = !string.IsNullOrEmpty(EditorApplication.applicationContentsPath)
                ? NormalizePath(EditorApplication.applicationContentsPath)
                : string.Empty;
            string builtInPackagesRoot = !string.IsNullOrEmpty(editorContentsRoot)
                ? NormalizePath(Path.Combine(editorContentsRoot, "Resources", "PackageManager", "BuiltInPackages"))
                : string.Empty;

            SyncConfig config = LoadOrCreateConfig(projectRoot, createIfMissing: !silent);
            Dictionary<string, object> rootObj = LoadExistingWorkspace(workspacePath);

            // 1. Build folder list: Unity Host + preserved user folders + synced external Local (and optional Embedded) UPM packages
            // Legacy [UPM-Git] entries are intentionally stripped and replaced by headless Git repository registration.
            var finalFolders = new List<Dictionary<string, object>>
            {
                new Dictionary<string, object>
                {
                    ["name"] = $"{projectName} (Unity)",
                    ["path"] = "."
                }
            };

            var seenPaths = new HashSet<string>(PathStringComparer) { "." };

            if (rootObj.TryGetValue("folders", out object existingFoldersObj) && existingFoldersObj is List<object> existingFolders)
            {
                foreach (object item in existingFolders)
                {
                    if (item is not Dictionary<string, object> folderDict) continue;
                    string pathVal = folderDict.TryGetValue("path", out object p) ? p?.ToString() ?? "" : "";
                    string nameVal = folderDict.TryGetValue("name", out object n) ? n?.ToString() ?? "" : "";

                    if (string.IsNullOrWhiteSpace(pathVal) || pathVal == ".") continue;

                    if (nameVal.StartsWith(ManagedTagPrefix, StringComparison.Ordinal) ||
                        nameVal.StartsWith(LegacyRepoTagPrefix, StringComparison.Ordinal))
                    {
                        continue;
                    }

                    string osAdjustedPath = pathVal
                        .Replace('\\', Path.DirectorySeparatorChar)
                        .Replace('/', Path.DirectorySeparatorChar);
                    string normRel = ToWorkspaceRelativePath(projectRoot, Path.GetFullPath(Path.Combine(projectRoot, osAdjustedPath)));
                    if (seenPaths.Add(normRel))
                    {
                        folderDict["path"] = normRel;
                        finalFolders.Add(folderDict);
                    }
                }
            }

            // 2. Discover ALL UPM packages for UPM Vision index, and mount writable Local (plus optional Embedded) packages in .code-workspace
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
            var mountedPackages = new List<(Dictionary<string, object> folder, bool isReadOnly, bool isDirect, string displayName, string name)>();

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

                bool isReadOnly = IsPackageReadOnly(pkg, resolvedFullPath, packageCacheRoot, editorContentsRoot);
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

                // Serialize dependencies for expandable Dependencies node in UPM Vision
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

                // Decide whether to mount as a top-level folder in .code-workspace so it appears in
                // Workspace Explorer and is indexed by Quick Open (Ctrl+P) & Find in Files (Ctrl+Shift+F).
                bool shouldMountEditable =
                    !isReadOnly &&
                    (pkg.source == PackageSource.Local || (config.includeEmbeddedPackages && pkg.source == PackageSource.Embedded));

                bool shouldMountReadOnly =
                    isReadOnly &&
                    config.includeReadOnlyPackages &&
                    (pkg.isDirectDependency || config.includeTransitivePackages) &&
                    (!isModule || config.includeUnityModules);

                if ((shouldMountEditable || shouldMountReadOnly) && !IsPackageExcluded(pkg.name, config.excludedPackages))
                {
                    string pkgRelPath = ToWorkspaceRelativePath(projectRoot, resolvedFullPath);
                    if (seenPaths.Add(pkgRelPath))
                    {
                        string folderPrefix = isReadOnly ? $"{ManagedTagPrefix}🔒 " : ManagedTagPrefix;
                        mountedPackages.Add((
                            new Dictionary<string, object>
                            {
                                ["name"] = $"{folderPrefix}{displayName} ({pkg.name})",
                                ["path"] = pkgRelPath
                            },
                            isReadOnly,
                            pkg.isDirectDependency,
                            displayName,
                            pkg.name
                        ));
                    }
                }
            }

            mountedPackages.Sort((a, b) =>
            {
                if (a.isReadOnly != b.isReadOnly) return a.isReadOnly ? 1 : -1;
                if (a.isDirect != b.isDirect) return a.isDirect ? -1 : 1;
                int cmp = string.Compare(a.displayName, b.displayName, StringComparison.OrdinalIgnoreCase);
                return cmp != 0 ? cmp : string.Compare(a.name, b.name, StringComparison.OrdinalIgnoreCase);
            });

            foreach (var entry in mountedPackages)
            {
                finalFolders.Add(entry.folder);
            }

            rootObj["folders"] = finalFolders.Cast<object>().ToList();

            // 3. Preserve custom settings while configuring C# Dev Kit, Git discovery (depth 2 + open editors + parent repos), and read-only UPM protection
            if (!rootObj.TryGetValue("settings", out object settingsObj) || settingsObj is not Dictionary<string, object> settings)
            {
                settings = new Dictionary<string, object>();
                rootObj["settings"] = settings;
            }

            settings["dotnet.defaultSolution"] = slnFileName;

            // Upgrade legacy "subFolders" setting to true so VS Code scans both subfolders and parent folders of open editors
            if (!settings.TryGetValue("git.autoRepositoryDetection", out object autoDetectVal) ||
                string.Equals(autoDetectVal?.ToString(), "subFolders", StringComparison.OrdinalIgnoreCase))
            {
                settings["git.autoRepositoryDetection"] = true;
            }
            if (!settings.ContainsKey("git.repositoryScanMaxDepth"))
            {
                settings["git.repositoryScanMaxDepth"] = 2L;
            }
            if (!settings.ContainsKey("git.repositoryScanIgnoredFolders"))
            {
                settings["git.repositoryScanIgnoredFolders"] = new List<object>
                {
                    "node_modules",
                    "Library",
                    "Temp",
                    "Logs",
                    "obj"
                };
            }
            if (config.registerGitRepositories && !settings.ContainsKey("git.openRepositoryInParentFolders"))
            {
                settings["git.openRepositoryInParentFolders"] = "always";
            }
            if (config.enforceReadOnlyPackages)
            {
                ConfigureReadOnlySettings(settings);
            }
            ConfigureWorkspaceExcludeSettings(settings);

            // 4. Inject Unity Attach debugger configuration if enabled and not already present
            if (config.injectUnityAttachLaunchConfig)
            {
                EnsureUnityLaunchConfig(rootObj);
            }

            // 5. Write .code-workspace and Library/Monocle/upm-packages.json only when content changed
            string serializedWorkspace = MiniJson.Serialize(rootObj, pretty: true) + "\n";
            bool workspaceChanged = !File.Exists(workspacePath) || File.ReadAllText(workspacePath, Encoding.UTF8) != serializedWorkspace;
            if (workspaceChanged)
            {
                File.WriteAllText(workspacePath, serializedWorkspace, new UTF8Encoding(encoderShouldEmitUTF8Identifier: false));
            }

            var sortedGitRepos = gitReposToRegister.OrderBy(r => r, StringComparer.OrdinalIgnoreCase).Cast<object>().ToList();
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
                ["gitRepositories"] = sortedGitRepos,
                ["packages"] = indexPackageEntries,
                ["assemblies"] = allAssemblyEntries
            };

            string serializedIndex = MiniJson.Serialize(indexRootObj, pretty: true) + "\n";
            bool indexChanged = !File.Exists(upmIndexPath) || File.ReadAllText(upmIndexPath, Encoding.UTF8) != serializedIndex;
            if (indexChanged)
            {
                Directory.CreateDirectory(Path.GetDirectoryName(upmIndexPath)!);
                File.WriteAllText(upmIndexPath, serializedIndex, new UTF8Encoding(encoderShouldEmitUTF8Identifier: false));
            }

            try
            {
                MonocleStyleSync.SyncStyleGuideFromWorkspaceSync(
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
                Debug.Log(workspaceChanged || indexChanged
                    ? $"[Monocle] Synced {Path.GetFileName(workspacePath)} ({finalFolders.Count} workspace folders) and UPM index ({indexPackageEntries.Count} packages, {sortedGitRepos.Count} git repos, solution: {slnFileName})."
                    : $"[Monocle] {Path.GetFileName(workspacePath)} and UPM index ({indexPackageEntries.Count} packages) are already up to date.");
            }

            if (missingCsprojWarnings > 0)
            {
                Debug.LogWarning($"[Monocle] {missingCsprojWarnings} writable package(s) have .asmdef files missing from '{slnFileName}'. Enable 'Embedded packages' and 'Local packages' in Edit > Preferences > External Tools and regenerate project files.");
            }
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

        internal static bool IsWindows => Application.platform == RuntimePlatform.WindowsEditor;
        internal static bool IsMacOS => Application.platform == RuntimePlatform.OSXEditor;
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

        private static void ConfigureReadOnlySettings(Dictionary<string, object> settings)
        {
            if (!settings.TryGetValue("files.readonlyInclude", out object includeObj) ||
                includeObj is not Dictionary<string, object> readonlyInclude)
            {
                readonlyInclude = new Dictionary<string, object>();
                settings["files.readonlyInclude"] = readonlyInclude;
            }

            // Prune machine-specific BuiltInPackages paths from previous syncs in favor of the OS-portable glob
            var staleIncludeKeys = readonlyInclude.Keys
                .Where(k => !string.Equals(k, "**/Resources/PackageManager/BuiltInPackages/**", StringComparison.Ordinal) &&
                            k.IndexOf("/Resources/PackageManager/BuiltInPackages/", StringComparison.OrdinalIgnoreCase) >= 0)
                .ToList();
            foreach (string stale in staleIncludeKeys)
            {
                readonlyInclude.Remove(stale);
            }

            readonlyInclude["**/Library/PackageCache/**"] = true;
            readonlyInclude["**/Resources/PackageManager/BuiltInPackages/**"] = true;

            if (!settings.TryGetValue("files.readonlyExclude", out object excludeObj) ||
                excludeObj is not Dictionary<string, object> readonlyExclude)
            {
                readonlyExclude = new Dictionary<string, object>();
                settings["files.readonlyExclude"] = readonlyExclude;
            }

            readonlyExclude["**/Packages/**"] = true;
        }

        private static void ConfigureWorkspaceExcludeSettings(Dictionary<string, object> settings)
        {
            if (!settings.TryGetValue("files.exclude", out object filesExcludeObj) ||
                filesExcludeObj is not Dictionary<string, object> filesExclude)
            {
                filesExclude = new Dictionary<string, object>();
                settings["files.exclude"] = filesExclude;
            }

            if (!filesExclude.ContainsKey("**/*.meta")) filesExclude["**/*.meta"] = true;
            if (!filesExclude.ContainsKey("**/.DS_Store")) filesExclude["**/.DS_Store"] = true;
            if (!filesExclude.ContainsKey("**/node_modules")) filesExclude["**/node_modules"] = true;
            if (!filesExclude.ContainsKey("**/.docusaurus")) filesExclude["**/.docusaurus"] = true;

            if (!settings.TryGetValue("search.exclude", out object searchExcludeObj) ||
                searchExcludeObj is not Dictionary<string, object> searchExclude)
            {
                searchExclude = new Dictionary<string, object>();
                settings["search.exclude"] = searchExclude;
            }

            if (!searchExclude.ContainsKey("**/*.meta")) searchExclude["**/*.meta"] = true;
            if (!searchExclude.ContainsKey("**/node_modules")) searchExclude["**/node_modules"] = true;
            if (!searchExclude.ContainsKey("**/.docusaurus")) searchExclude["**/.docusaurus"] = true;
            if (!searchExclude.ContainsKey("**/Documentation~/build")) searchExclude["**/Documentation~/build"] = true;
            if (!searchExclude.ContainsKey("**/package-lock.json")) searchExclude["**/package-lock.json"] = true;
        }

        private static string ResolveSolutionFilePath(string projectRoot)
        {
            string projectName = Path.GetFileName(projectRoot);
            string slnxPath = Path.Combine(projectRoot, $"{projectName}.slnx");
            if (File.Exists(slnxPath)) return slnxPath;

            string slnPath = Path.Combine(projectRoot, $"{projectName}.sln");
            if (File.Exists(slnPath)) return slnPath;

            return slnxPath;
        }

        private static bool IsAsmdefInSolution(string asmdefPath, string slnText)
        {
            string asmName = GetAssemblyNameFromAsmdef(asmdefPath);
            return slnText.IndexOf($"\"{asmName}.csproj\"", StringComparison.OrdinalIgnoreCase) >= 0 ||
                   slnText.IndexOf($"\"{asmName}\"", StringComparison.OrdinalIgnoreCase) >= 0;
        }

        private static IEnumerable<string> EnumerateActiveAsmdefFiles(string rootDir)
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

        private static void EnsureUnityLaunchConfig(Dictionary<string, object> rootObj)
        {
            if (!rootObj.TryGetValue("launch", out object launchObj) || launchObj is not Dictionary<string, object> launch)
            {
                launch = new Dictionary<string, object>
                {
                    ["version"] = "0.2.0",
                    ["configurations"] = new List<object>()
                };
                rootObj["launch"] = launch;
            }

            if (!launch.TryGetValue("configurations", out object configsObj) || configsObj is not List<object> configs)
            {
                configs = new List<object>();
                launch["configurations"] = configs;
            }

            bool alreadyHasUnityAttach = configs.OfType<Dictionary<string, object>>().Any(c =>
                (c.TryGetValue("type", out object t) && string.Equals(t?.ToString(), "vstuc", StringComparison.OrdinalIgnoreCase)) ||
                (c.TryGetValue("name", out object n) && string.Equals(n?.ToString(), UnityAttachConfigName, StringComparison.OrdinalIgnoreCase)));

            if (!alreadyHasUnityAttach)
            {
                configs.Insert(0, new Dictionary<string, object>
                {
                    ["name"] = UnityAttachConfigName,
                    ["type"] = "vstuc",
                    ["request"] = "attach"
                });
            }
        }

        private static bool IsPackageExcluded(string packageName, List<string> excludedPatterns)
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
                try
                {
                    string json = StripJsonComments(File.ReadAllText(fullPath, Encoding.UTF8));
                    SyncConfig loaded = JsonUtility.FromJson<SyncConfig>(json);
                    if (loaded != null) return EnsureConfigDefaults(loaded);
                }
                catch (Exception ex)
                {
                    Debug.LogWarning($"[Monocle] Invalid JSON in {ConfigRelativePath}, using defaults: {ex.Message}");
                }
            }

            SyncConfig defaultConfig = EnsureConfigDefaults(new SyncConfig());
            if (createIfMissing)
            {
                SaveConfig(projectRoot, defaultConfig);
            }
            return defaultConfig;
        }

        private static Dictionary<string, object> LoadExistingWorkspace(string workspacePath)
        {
            if (!File.Exists(workspacePath)) return new Dictionary<string, object>();

            try
            {
                string raw = StripJsonComments(File.ReadAllText(workspacePath, Encoding.UTF8));
                if (MiniJson.Deserialize(raw) is Dictionary<string, object> parsed) return parsed;
            }
            catch (Exception ex)
            {
                Debug.LogWarning($"[Monocle] Existing .code-workspace could not be parsed; backing up to .bak ({ex.Message})");
                File.Copy(workspacePath, workspacePath + ".bak", overwrite: true);
            }

            return new Dictionary<string, object>();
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

        private static string BuildVsixArchive(string projectRoot, string extSourceDir, out string extVersion)
        {
            string pkgJsonPath = Path.Combine(extSourceDir, "package.json");
            string name = "monocle-vscode";
            string publisher = "moritzwundke";
            string displayName = "Monocle";
            string description = "Super-powered Unity integration for modern code editors. Gives you a complete vision over your project.";
            extVersion = "0.6.0";

            if (File.Exists(pkgJsonPath) &&
                MiniJson.Deserialize(StripJsonComments(File.ReadAllText(pkgJsonPath, Encoding.UTF8))) is Dictionary<string, object> pkg)
            {
                if (pkg.TryGetValue("name", out object n) && n is string ns && !string.IsNullOrWhiteSpace(ns)) name = ns;
                if (pkg.TryGetValue("publisher", out object p) && p is string ps && !string.IsNullOrWhiteSpace(ps)) publisher = ps;
                if (pkg.TryGetValue("displayName", out object dn) && dn is string dns && !string.IsNullOrWhiteSpace(dns)) displayName = dns;
                if (pkg.TryGetValue("description", out object desc) && desc is string ds && !string.IsNullOrWhiteSpace(ds)) description = ds;
                if (pkg.TryGetValue("version", out object v) && v is string vs && !string.IsNullOrWhiteSpace(vs)) extVersion = vs;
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
                "<Default Extension=\".svg\" ContentType=\"image/svg+xml\"/>" +
                "<Default Extension=\".vsixmanifest\" ContentType=\"text/xml\"/>" +
                "</Types>";

            string manifestXml =
                "<?xml version=\"1.0\" encoding=\"utf-8\"?>" +
                "<PackageManifest Version=\"2.0.0\" xmlns=\"http://schemas.microsoft.com/developer/vsx-schema/2011\" xmlns:d=\"http://schemas.microsoft.com/developer/vsx-schema-design/2011\">" +
                "<Metadata>" +
                $"<Identity Language=\"en-US\" Id=\"{EscapeXml(name)}\" Version=\"{EscapeXml(extVersion)}\" Publisher=\"{EscapeXml(publisher)}\" />" +
                $"<DisplayName>{EscapeXml(displayName)}</DisplayName>" +
                $"<Description xml:space=\"preserve\">{EscapeXml(description)}</Description>" +
                "<Categories>Other,SCM Providers</Categories>" +
                "<Properties><Property Id=\"Microsoft.VisualStudio.Code.Engine\" Value=\"^1.85.0\" /></Properties>" +
                "</Metadata>" +
                "<Installation><InstallationTarget Id=\"Microsoft.VisualStudio.Code\"/></Installation>" +
                "<Dependencies/>" +
                "<Assets><Asset Type=\"Microsoft.VisualStudio.Code.Manifest\" Path=\"extension/package.json\" Addressable=\"true\" /></Assets>" +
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

        private static List<string> TryInstallVsixIntoEditors(string vsixPath)
        {
            var installed = new List<string>();
            var triedBinaries = new HashSet<string>(PathStringComparer);
            string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);

            // 1. Check Unity's currently configured External Script Editor first (External Tools preference)
            string configuredEditor = EditorPrefs.GetString("kScriptsDefaultApp", string.Empty);
            string configuredCli = ResolveEditorCliFromAppPath(configuredEditor);
            if (!string.IsNullOrEmpty(configuredCli) && triedBinaries.Add(configuredCli))
            {
                if (TryRunCliInstall(configuredCli, vsixPath))
                {
                    installed.Add(Path.GetFileNameWithoutExtension(configuredEditor));
                }
            }

            // 2. Check standard OS-specific CLI locations for VSIX-compatible IDEs
            var candidates = GetPlatformEditorCliCandidates(home);

            foreach (var (label, binaries) in candidates)
            {
                if (installed.Any(i => i.IndexOf(label, StringComparison.OrdinalIgnoreCase) >= 0))
                {
                    continue;
                }

                foreach (string bin in binaries)
                {
                    if (string.IsNullOrWhiteSpace(bin) || !triedBinaries.Add(bin)) continue;
                    bool isRootedOrRelativePath =
                        Path.IsPathRooted(bin) ||
                        bin.IndexOf(Path.DirectorySeparatorChar) >= 0 ||
                        bin.IndexOf(Path.AltDirectorySeparatorChar) >= 0;

                    if (isRootedOrRelativePath && !File.Exists(bin)) continue;

                    if (TryRunCliInstall(bin, vsixPath))
                    {
                        installed.Add(label);
                        break;
                    }
                }
            }

            return installed;
        }

        private static string ResolveEditorCliFromAppPath(string editorAppPath)
        {
            if (string.IsNullOrWhiteSpace(editorAppPath)) return null;
            string trimmed = editorAppPath.Trim().Trim('"');

            if (IsMacOS && trimmed.EndsWith(".app", StringComparison.OrdinalIgnoreCase) && Directory.Exists(trimmed))
            {
                string binDir = Path.Combine(trimmed, "Contents", "Resources", "app", "bin");
                if (Directory.Exists(binDir))
                {
                    foreach (string cliName in new[] { "antigravity", "antigravity-ide", "grokcode", "grok", "cursor", "windsurf", "codium", "code", "code-insiders" })
                    {
                        string candidate = Path.Combine(binDir, cliName);
                        if (File.Exists(candidate)) return candidate;
                    }
                    string anyCli = Directory.EnumerateFiles(binDir).FirstOrDefault();
                    if (!string.IsNullOrEmpty(anyCli)) return anyCli;
                }
            }
            else if (IsWindows && File.Exists(trimmed))
            {
                string exeDir = Path.GetDirectoryName(trimmed) ?? string.Empty;
                string exeStem = Path.GetFileNameWithoutExtension(trimmed).ToLowerInvariant();
                foreach (string relCandidate in new[]
                {
                    Path.Combine(exeDir, "bin", $"{exeStem}.cmd"),
                    Path.Combine(exeDir, "resources", "app", "bin", $"{exeStem}.cmd"),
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
                    Path.Combine(exeDir, "bin", "code-insiders.cmd")
                })
                {
                    if (File.Exists(relCandidate)) return relCandidate;
                }
            }
            else if (!IsWindows && !IsMacOS && File.Exists(trimmed))
            {
                return trimmed;
            }

            return null;
        }

        private static (string label, string[] binaries)[] GetPlatformEditorCliCandidates(string home)
        {
            if (IsWindows)
            {
                string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                string progFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
                string progFilesX86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);

                return new (string, string[])[]
                {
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

        private static bool TryRunCliInstall(string binary, string vsixPath)
        {
            try
            {
                ProcessStartInfo psi;
                if (IsWindows &&
                    (binary.EndsWith(".cmd", StringComparison.OrdinalIgnoreCase) ||
                     binary.EndsWith(".bat", StringComparison.OrdinalIgnoreCase)))
                {
                    // On Windows, .cmd/.bat launchers must run through cmd.exe when UseShellExecute is false
                    psi = new ProcessStartInfo
                    {
                        FileName = "cmd.exe",
                        Arguments = $"/d /s /c \"\"{binary}\" --install-extension \"{vsixPath}\" --force\"",
                        UseShellExecute = false,
                        RedirectStandardOutput = true,
                        RedirectStandardError = true,
                        CreateNoWindow = true
                    };
                }
                else
                {
                    psi = new ProcessStartInfo
                    {
                        FileName = binary,
                        Arguments = $"--install-extension \"{vsixPath}\" --force",
                        UseShellExecute = false,
                        RedirectStandardOutput = true,
                        RedirectStandardError = true,
                        CreateNoWindow = true
                    };
                }

                using Process proc = Process.Start(psi);
                if (proc == null) return false;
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
            UnityEditor.PackageManager.PackageInfo monoclePkg = UnityEditor.PackageManager.PackageInfo
                .GetAllRegisteredPackages()
                .FirstOrDefault(p => p.name == "com.moritzwundke.monocle");

            string extSourceDir = monoclePkg != null && !string.IsNullOrEmpty(monoclePkg.resolvedPath)
                ? Path.Combine(monoclePkg.resolvedPath, "VSCodeExtension~")
                : Path.Combine(projectRoot, "Packages", "com.moritzwundke.monocle", "VSCodeExtension~");

            return Directory.Exists(extSourceDir) ? NormalizePath(extSourceDir) : null;
        }

        internal static string ResolveSolutionFileNameForRoot(string projectRoot) =>
            Path.GetFileName(ResolveSolutionFilePath(projectRoot));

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
