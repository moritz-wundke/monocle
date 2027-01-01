using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.CompilerServices;
using System.Text;
using Unity.CodeEditor;
using UnityEditor;
using UnityEngine;

[assembly: InternalsVisibleTo("MoritzWundke.Monocle.Editor.Tests")]

namespace MoritzWundke.Monocle.Editor.Ide.VsCode
{
    /// <summary>
    /// Passive observer backend for Visual Studio Code and VSIX / <c>.code-workspace</c>-compatible forks
    /// (Antigravity, GrokCode, Cursor, Windsurf, VSCodium). Yields <see cref="IExternalCodeEditor"/> ownership
    /// to <c>com.unity.ide.visualstudio</c> or dedicated fork packages while syncing <c>.code-workspace</c> and managing <c>.vsix</c> installs.
    /// </summary>
    public class VsCodeCompatibleBackend : IMonocleIdeBackend
    {
        internal const string ManagedTagPrefix = "[UPM] ";
        internal const string LegacyRepoTagPrefix = "[UPM-Git] ";
        internal const string UnityAttachConfigName = "Attach to Unity Editor";

        private static readonly HashSet<string> SupportedBinaries = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "code",
            "code-insiders",
            "visual studio code",
            "visual studio code - insiders",
            "cursor",
            "windsurf",
            "codium",
            "vscodium",
            "antigravity",
            "antigravity-ide",
            "grokcode",
            "grok"
        };

        private static readonly string[] WholeLibraryExcludePatterns =
        {
            "Library/",
            "library/",
            "Library",
            "library",
            "[Ll]ibrary/",
            "[Ll]ibrary",
            "**/Library",
            "**/Library/",
            "**/library",
            "**/library/",
            "**/[Ll]ibrary",
            "**/[Ll]ibrary/"
        };

        public virtual string Id => "vscode-compatible";
        public virtual string DisplayName => "VS Code & Compatible Forks";
        public virtual int Priority => 50;

        public virtual MonocleIdeCapabilities Capabilities =>
            MonocleIdeCapabilities.WorkspaceSync |
            MonocleIdeCapabilities.VsixExtension |
            MonocleIdeCapabilities.CompanionExtension |
            MonocleIdeCapabilities.CSharpDevKitDiagnostics |
            MonocleIdeCapabilities.CustomSettingsGui |
            MonocleIdeCapabilities.MultiRootCliOpen |
            MonocleIdeCapabilities.McpContextServer;

        public virtual bool CanHandle(MonocleEditorTarget target) =>
            !target.IsEmpty && SupportedBinaries.Contains(target.NormalizedBinaryName);

        public virtual IEnumerable<CodeEditor.Installation> DiscoverInstallations() =>
            Array.Empty<CodeEditor.Installation>();

        public virtual void OnActivated(MonocleEditorTarget target)
        {
        }

        public virtual void OnDeactivated()
        {
        }

        protected virtual string ResolvePreferredDebugAdapterType(MonocleEditorTarget target)
        {
            // VSCodium defaults to Open VSX where DotRush / Unity Debug ("unity") is used unless vstuc is sideloaded
            if (target.NormalizedBinaryName is "codium" or "vscodium")
            {
                string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
                string codiumExts = Path.Combine(home, ".vscode-oss", "extensions");
                if (Directory.Exists(codiumExts) &&
                    Directory.EnumerateDirectories(codiumExts, "visualstudiotoolsforunity.vstuc*").Any())
                {
                    return "vstuc";
                }
                return "unity";
            }

            return "vstuc";
        }

        public virtual bool SyncWorkspace(MonocleSyncContext context, out string summaryMessage)
        {
            string debugType = ResolvePreferredDebugAdapterType(context.Target);
            bool changed = SyncDotCodeWorkspaceFile(
                context,
                preferredDebugAdapterType: debugType,
                out int folderCount,
                out string workspacePath);

            summaryMessage = $"{Path.GetFileName(workspacePath)} ({folderCount} workspace folders)";
            return changed;
        }

        public virtual bool TryOpenProject(
            MonocleEditorTarget target,
            string projectRoot,
            string filePath,
            int line,
            int column)
        {
            if (string.IsNullOrWhiteSpace(projectRoot)) return false;

            string projectName = Path.GetFileName(projectRoot);
            string workspacePath = Path.Combine(projectRoot, $"{projectName}.code-workspace");
            MonocleIdeRouter.RequestSync(isManualSync: false);

            string cli = ResolveCliExecutable(target);
            if (string.IsNullOrWhiteSpace(cli))
            {
                return false;
            }

            string workspaceOrRoot = File.Exists(workspacePath) ? workspacePath : projectRoot;
            string args;
            if (!string.IsNullOrWhiteSpace(filePath))
            {
                string fullFile = Path.IsPathRooted(filePath)
                    ? filePath
                    : Path.GetFullPath(Path.Combine(projectRoot, filePath));
                int safeLine = Math.Max(1, line);
                int safeCol = Math.Max(1, column);
                args = $"\"{workspaceOrRoot}\" -g \"{fullFile}:{safeLine}:{safeCol}\"";
            }
            else
            {
                args = $"\"{workspaceOrRoot}\"";
            }

            return MonocleWorkspaceSync.TryLaunchDetachedProcess(cli, args, projectRoot);
        }

        public virtual void InstallOrUpdateExtension(MonocleEditorTarget target, string projectRoot)
        {
            InstallVsixInternal(target, projectRoot, alsoBroadcastAllEditors: false);
        }

        internal static void InstallVsixInternal(
            MonocleEditorTarget target,
            string projectRoot,
            bool alsoBroadcastAllEditors)
        {
            MonocleWorkspaceSync.InstallVsixPackage(target, projectRoot, alsoBroadcastAllEditors);
        }

        public virtual void AppendIdeDiagnostics(MonocleEditorTarget target, string projectRoot, StringBuilder report)
        {
            string projectName = Path.GetFileName(projectRoot);
            string workspacePath = Path.Combine(projectRoot, $"{projectName}.code-workspace");
            report.AppendLine(File.Exists(workspacePath)
                ? $"  - OK: Multi-root workspace file '{Path.GetFileName(workspacePath)}' is synced."
                : $"  - WARNING: Workspace file '{Path.GetFileName(workspacePath)}' not generated yet. Run 'Assets > Monocle > Sync Workspace Now'.");

            string cli = ResolveCliExecutable(target);
            report.AppendLine(!string.IsNullOrEmpty(cli)
                ? $"  - OK: Editor CLI resolved at '{cli}'."
                : $"  - INFO: Could not auto-resolve CLI launcher from '{target.RawInstallationPath}' (VSIX can still be installed manually from Temp/monocle-vscode-*.vsix).");
        }

        public virtual void DrawSettingsGui(MonocleEditorTarget target)
        {
            EditorGUILayout.HelpBox(
                "Syncs <Project>.code-workspace with multi-root UPM folders, read-only Library/PackageCache guards, headless Git repositories, and Unity debugger attachment.",
                MessageType.None);

            if (GUILayout.Button("Install / Update VSIX Across All Detected Editors", EditorStyles.miniButton))
            {
                InstallVsixInternal(target, MonocleWorkspaceSync.GetProjectRoot(), alsoBroadcastAllEditors: true);
            }
        }

        protected virtual string ResolveCliExecutable(MonocleEditorTarget target)
        {
            string resolved = MonocleWorkspaceSync.ResolveEditorCliFromAppPath(target.RawInstallationPath);
            if (!string.IsNullOrEmpty(resolved)) return resolved;

            string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            foreach (var (label, binaries) in MonocleWorkspaceSync.GetPlatformEditorCliCandidates(home))
            {
                bool matches =
                    label.IndexOf(target.NormalizedBinaryName, StringComparison.OrdinalIgnoreCase) >= 0 ||
                    binaries.Any(b => string.Equals(Path.GetFileNameWithoutExtension(b), target.NormalizedBinaryName, StringComparison.OrdinalIgnoreCase));
                if (!matches) continue;

                foreach (string bin in binaries)
                {
                    if (Path.IsPathRooted(bin) && File.Exists(bin)) return bin;
                }
            }

            return !string.IsNullOrWhiteSpace(target.NormalizedBinaryName) ? target.NormalizedBinaryName : null;
        }

        internal static bool SyncDotCodeWorkspaceFile(
            MonocleSyncContext context,
            string preferredDebugAdapterType,
            out int workspaceFolderCount,
            out string workspacePath)
        {
            string projectRoot = context.ProjectRoot;
            string projectName = context.ProjectName;
            workspacePath = Path.Combine(projectRoot, $"{projectName}.code-workspace");

            Dictionary<string, object> rootObj = MonocleWorkspaceSync.LoadExistingJsonObject(workspacePath);

            // 1. Build folder list: Unity Host + preserved user folders + mounted UPM packages
            var finalFolders = new List<Dictionary<string, object>>
            {
                new Dictionary<string, object>
                {
                    ["name"] = $"{projectName} (Unity)",
                    ["path"] = "."
                }
            };

            var seenPaths = new HashSet<string>(MonocleWorkspaceSync.PathStringComparer) { "." };

            if (rootObj.TryGetValue("folders", out object existingFoldersObj) && existingFoldersObj is List<object> existingFolders)
            {
                foreach (object item in existingFolders)
                {
                    if (item is not Dictionary<string, object> folderDict) continue;
                    string pathVal = folderDict.TryGetValue("path", out object p) ? p?.ToString() ?? string.Empty : string.Empty;
                    string nameVal = folderDict.TryGetValue("name", out object n) ? n?.ToString() ?? string.Empty : string.Empty;

                    if (string.IsNullOrWhiteSpace(pathVal) || pathVal == ".") continue;

                    if (nameVal.StartsWith(ManagedTagPrefix, StringComparison.Ordinal) ||
                        nameVal.StartsWith(LegacyRepoTagPrefix, StringComparison.Ordinal))
                    {
                        continue;
                    }

                    string osAdjustedPath = pathVal
                        .Replace('\\', Path.DirectorySeparatorChar)
                        .Replace('/', Path.DirectorySeparatorChar);
                    string normRel = MonocleWorkspaceSync.ToWorkspaceRelativePath(
                        projectRoot,
                        Path.GetFullPath(Path.Combine(projectRoot, osAdjustedPath)));
                    if (seenPaths.Add(normRel))
                    {
                        folderDict["path"] = normRel;
                        finalFolders.Add(folderDict);
                    }
                }
            }

            foreach (MonocleMountedPackage pkg in context.MountedPackages)
            {
                if (seenPaths.Add(pkg.WorkspaceRelativePath))
                {
                    string folderName;
                    if (pkg.IsSharedAcrossWorktrees && pkg.IsReadOnly)
                    {
                        folderName = $"{ManagedTagPrefix}{pkg.DisplayName} ({pkg.Name}) [SHARED-WT 🔒]";
                    }
                    else
                    {
                        string folderPrefix = pkg.IsReadOnly ? $"{ManagedTagPrefix}🔒 " : ManagedTagPrefix;
                        folderName = $"{folderPrefix}{pkg.DisplayName} ({pkg.Name})";
                    }

                    finalFolders.Add(new Dictionary<string, object>
                    {
                        ["name"] = folderName,
                        ["path"] = pkg.WorkspaceRelativePath
                    });
                }
            }

            rootObj["folders"] = finalFolders.Cast<object>().ToList();
            workspaceFolderCount = finalFolders.Count;

            // 2. Preserve custom settings while configuring Roslyn solution, Git discovery, and read-only UPM protection
            if (!rootObj.TryGetValue("settings", out object settingsObj) || settingsObj is not Dictionary<string, object> settings)
            {
                settings = new Dictionary<string, object>();
                rootObj["settings"] = settings;
            }

            if (!string.IsNullOrEmpty(context.SolutionFileName))
            {
                settings["dotnet.defaultSolution"] = context.SolutionFileName;
            }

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
            if (context.RegisterGitRepositories && !settings.ContainsKey("git.openRepositoryInParentFolders"))
            {
                settings["git.openRepositoryInParentFolders"] = "always";
            }
            if (context.EnforceReadOnlyPackages)
            {
                ConfigureReadOnlySettings(settings, context.MountedPackages);
            }
            ConfigureWorkspaceExcludeSettings(settings, context.ShowLibraryFolder);

            // 3. Inject Unity Attach debugger configuration at workspace root if enabled and not already present
            if (context.InjectUnityAttachLaunchConfig)
            {
                EnsureUnityLaunchConfig(rootObj, string.IsNullOrWhiteSpace(preferredDebugAdapterType) ? "vstuc" : preferredDebugAdapterType);
            }

            string serializedWorkspace = MonocleWorkspaceSync.MiniJson.Serialize(rootObj, pretty: true) + "\n";
            bool workspaceChanged = MonocleWorkspaceSync.WriteTextIfChanged(workspacePath, serializedWorkspace);

            // 4. Sync folder-level .vscode/settings.json when present on disk:
            //    Unity's com.unity.ide.visualstudio / vstuc writes `"Library/": true` into .vscode/settings.json,
            //    and in VS Code folder-level settings override .code-workspace settings.
            bool folderSettingsChanged = SyncExistingDotVsCodeFolderLibraryVisibility(projectRoot, context.ShowLibraryFolder);

            return workspaceChanged || folderSettingsChanged;
        }

        private static void ConfigureReadOnlySettings(
            Dictionary<string, object> settings,
            IReadOnlyList<MonocleMountedPackage> mountedPackages = null)
        {
            if (!settings.TryGetValue("files.readonlyInclude", out object includeObj) ||
                includeObj is not Dictionary<string, object> readonlyInclude)
            {
                readonlyInclude = new Dictionary<string, object>();
                settings["files.readonlyInclude"] = readonlyInclude;
            }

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

            if (mountedPackages != null)
            {
                foreach (MonocleMountedPackage pkg in mountedPackages)
                {
                    if (pkg == null || !pkg.IsSharedAcrossWorktrees || string.IsNullOrWhiteSpace(pkg.WorkspaceRelativePath))
                    {
                        continue;
                    }

                    string glob = $"{pkg.WorkspaceRelativePath.TrimEnd('/')}/**";
                    if (pkg.IsReadOnly)
                    {
                        readonlyInclude[glob] = true;
                    }
                    else
                    {
                        readonlyInclude.Remove(glob);
                    }
                }
            }

            if (!settings.TryGetValue("files.readonlyExclude", out object excludeObj) ||
                excludeObj is not Dictionary<string, object> readonlyExclude)
            {
                readonlyExclude = new Dictionary<string, object>();
                settings["files.readonlyExclude"] = readonlyExclude;
            }

            readonlyExclude["**/Packages/**"] = true;
        }

        private static void ConfigureWorkspaceExcludeSettings(Dictionary<string, object> settings, bool showLibraryFolder)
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
            ApplyVsCodeFilesExcludeLibraryPolicy(filesExclude, showLibraryFolder);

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

            if (!settings.TryGetValue("files.watcherExclude", out object watcherExcludeObj) ||
                watcherExcludeObj is not Dictionary<string, object> watcherExclude)
            {
                watcherExclude = new Dictionary<string, object>();
                settings["files.watcherExclude"] = watcherExclude;
            }

            if (showLibraryFolder)
            {
                searchExclude.Remove("**/Library");
                searchExclude.Remove("Library/");
                watcherExclude.Remove("**/Library/**");

                foreach (string sub in MonocleWorkspaceSync.HeavyLibraryCacheSubfolders)
                {
                    searchExclude[$"**/Library/{sub}"] = true;
                    watcherExclude[$"**/Library/{sub}/**"] = true;
                }
            }
            else
            {
                foreach (string sub in MonocleWorkspaceSync.HeavyLibraryCacheSubfolders)
                {
                    searchExclude.Remove($"**/Library/{sub}");
                    watcherExclude.Remove($"**/Library/{sub}/**");
                }

                searchExclude["**/Library"] = true;
                watcherExclude["**/Library/**"] = true;
            }
        }

        private static void ApplyVsCodeFilesExcludeLibraryPolicy(
            Dictionary<string, object> filesExclude,
            bool showLibraryFolder)
        {
            if (showLibraryFolder)
            {
                // Keep `"Library/": false` explicit so com.unity.ide.visualstudio / vstuc sees the key exists and does not re-inject true
                filesExclude["Library/"] = false;
                foreach (string pattern in WholeLibraryExcludePatterns)
                {
                    if (filesExclude.ContainsKey(pattern))
                    {
                        filesExclude[pattern] = false;
                    }
                }

                foreach (string sub in MonocleWorkspaceSync.HeavyLibraryCacheSubfolders)
                {
                    filesExclude[$"**/Library/{sub}"] = true;
                }
            }
            else
            {
                foreach (string sub in MonocleWorkspaceSync.HeavyLibraryCacheSubfolders)
                {
                    filesExclude.Remove($"**/Library/{sub}");
                }

                foreach (string pattern in WholeLibraryExcludePatterns)
                {
                    if (!string.Equals(pattern, "Library/", StringComparison.Ordinal) &&
                        filesExclude.TryGetValue(pattern, out object val) &&
                        val is bool b && !b)
                    {
                        filesExclude.Remove(pattern);
                    }
                }

                filesExclude["Library/"] = true;
            }
        }

        private static bool SyncExistingDotVsCodeFolderLibraryVisibility(string projectRoot, bool showLibraryFolder)
        {
            string vscodeSettingsPath = Path.Combine(projectRoot, ".vscode", "settings.json");
            if (!File.Exists(vscodeSettingsPath))
            {
                return false;
            }

            Dictionary<string, object> folderSettings = MonocleWorkspaceSync.LoadExistingJsonObject(vscodeSettingsPath);
            if (!folderSettings.TryGetValue("files.exclude", out object feObj) ||
                feObj is not Dictionary<string, object> filesExclude)
            {
                if (showLibraryFolder)
                {
                    return false;
                }

                filesExclude = new Dictionary<string, object>();
                folderSettings["files.exclude"] = filesExclude;
            }

            ApplyVsCodeFilesExcludeLibraryPolicy(filesExclude, showLibraryFolder);
            string serialized = MonocleWorkspaceSync.MiniJson.Serialize(folderSettings, pretty: true) + "\n";
            return MonocleWorkspaceSync.WriteTextIfChanged(vscodeSettingsPath, serialized);
        }

        internal static void EnsureUnityLaunchConfig(Dictionary<string, object> rootObj, string debugAdapterType)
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

            // Recognize both Microsoft's "vstuc" and Open VSX / DotRush "unity" debugger configurations
            bool alreadyHasUnityAttach = configs.OfType<Dictionary<string, object>>().Any(c =>
                (c.TryGetValue("type", out object t) &&
                 (string.Equals(t?.ToString(), "vstuc", StringComparison.OrdinalIgnoreCase) ||
                  string.Equals(t?.ToString(), "unity", StringComparison.OrdinalIgnoreCase))) ||
                (c.TryGetValue("name", out object n) &&
                 string.Equals(n?.ToString(), UnityAttachConfigName, StringComparison.OrdinalIgnoreCase)));

            if (!alreadyHasUnityAttach)
            {
                configs.Insert(0, new Dictionary<string, object>
                {
                    ["name"] = UnityAttachConfigName,
                    ["type"] = debugAdapterType,
                    ["request"] = "attach"
                });
            }
        }
    }
}
