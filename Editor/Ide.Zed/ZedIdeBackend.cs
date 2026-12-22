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

namespace MoritzWundke.Monocle.Editor.Ide.Zed
{
    /// <summary>
    /// Active <see cref="IExternalCodeEditor"/> backend for the Zed editor (<c>zed-industries/zed</c>).
    /// Auto-discovers Zed installations, keeps SDK-style <c>.csproj</c> and <c>.sln</c>/<c>.slnx</c> files synced,
    /// non-destructively manages <c>.zed/settings.json</c> (<c>.meta</c> exclusions, Roslyn LSP, and <c>monocle-unity</c> MCP <c>context_servers</c>),
    /// <c>.zed/debug.json</c> (<c>unity</c> DAP attach), and <c>.zed/tasks.json</c> (one-command UPM, Refresh/Compile, Tests, Console, YAML &amp; Style tasks),
    /// and mounts external editable <c>Local</c> UPM packages as multi-root Zed worktrees via CLI (<c>zed "&lt;project&gt;" "&lt;externalPkg&gt;"</c>).
    /// </summary>
    public sealed class ZedIdeBackend : IMonocleIdeBackend
    {
        internal const string ManagedTaskPrefix = "[Monocle] ";
        internal const string UnityAttachLabel = "Attach to Unity Editor";

        private static readonly string[] BaseFileScanExclusions =
        {
            "**/*.meta",
            "**/.DS_Store",
            "**/Temp/**",
            "**/Logs/**",
            "**/obj/**",
            "**/UserSettings/**",
            "**/Documentation~/build/**",
            "**/.docusaurus/**",
            "**/node_modules/**"
        };

        private static readonly HashSet<string> WholeLibraryZedExclusions = new HashSet<string>(StringComparer.Ordinal)
        {
            "**/Library/**",
            "**/Library",
            "Library/**",
            "Library"
        };

        // Legacy v0.8.0 patterns that previously hid authored UPM Samples~/ and Documentation~/ source folders in Zed
        private static readonly HashSet<string> LegacyOverbroadExclusions = new HashSet<string>(StringComparer.Ordinal)
        {
            "**/Samples~/**",
            "**/Documentation~/**"
        };

        private static readonly HashSet<string> SupportedBinaries = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "zed",
            "zeditor",
            "zed-editor",
            "zed-preview",
            "zed-nightly",
            "zed preview",
            "zed nightly"
        };

        public string Id => "zed";
        public string DisplayName => "Zed";
        public int Priority => 100;

        // Omits VsixExtension so VSIX extension menus/buttons disable cleanly when Zed is selected
        public MonocleIdeCapabilities Capabilities =>
            MonocleIdeCapabilities.WorkspaceSync |
            MonocleIdeCapabilities.ClaimsExternalCodeEditor |
            MonocleIdeCapabilities.CustomSettingsGui |
            MonocleIdeCapabilities.MultiRootCliOpen |
            MonocleIdeCapabilities.McpContextServer;

        public bool CanHandle(MonocleEditorTarget target) =>
            !target.IsEmpty && SupportedBinaries.Contains(target.NormalizedBinaryName);

        public IEnumerable<CodeEditor.Installation> DiscoverInstallations()
        {
            var results = new List<CodeEditor.Installation>();
            var seen = new HashSet<string>(MonocleWorkspaceSync.PathStringComparer);
            string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);

            void TryAdd(string name, string candidatePath, bool isAppBundle = false)
            {
                if (string.IsNullOrWhiteSpace(candidatePath)) return;
                bool exists = isAppBundle ? Directory.Exists(candidatePath) : File.Exists(candidatePath);
                if (!exists) return;
                string norm = MonocleWorkspaceSync.NormalizePath(candidatePath);
                if (seen.Add(norm))
                {
                    results.Add(new CodeEditor.Installation
                    {
                        Name = name,
                        Path = norm
                    });
                }
            }

            if (MonocleWorkspaceSync.IsMacOS)
            {
                string userApps = Path.Combine(home, "Applications");
                TryAdd("Zed", "/Applications/Zed.app", isAppBundle: true);
                TryAdd("Zed", Path.Combine(userApps, "Zed.app"), isAppBundle: true);
                TryAdd("Zed Preview", "/Applications/Zed Preview.app", isAppBundle: true);
                TryAdd("Zed Preview", Path.Combine(userApps, "Zed Preview.app"), isAppBundle: true);
                TryAdd("Zed Nightly", "/Applications/Zed Nightly.app", isAppBundle: true);
                TryAdd("Zed Nightly", Path.Combine(userApps, "Zed Nightly.app"), isAppBundle: true);
                TryAdd("Zed", "/opt/homebrew/bin/zed");
                TryAdd("Zed", "/usr/local/bin/zed");
                TryAdd("Zed", Path.Combine(home, ".local", "bin", "zed"));
            }
            else if (MonocleWorkspaceSync.IsWindows)
            {
                string localApp = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                string progFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
                TryAdd("Zed", Path.Combine(localApp, "Programs", "Zed", "Zed.exe"));
                TryAdd("Zed", Path.Combine(localApp, "Programs", "Zed", "bin", "zed.exe"));
                TryAdd("Zed", Path.Combine(progFiles, "Zed", "Zed.exe"));
                TryAdd("Zed", Path.Combine(home, "scoop", "apps", "zed", "current", "Zed.exe"));
                TryAdd("Zed", FindOnSystemPath("zed.exe") ?? FindOnSystemPath("Zed.exe"));
            }
            else
            {
                TryAdd("Zed", Path.Combine(home, ".local", "bin", "zed"));
                TryAdd("Zed", "/usr/bin/zed");
                TryAdd("Zed", "/usr/bin/zeditor");
                TryAdd("Zed", "/usr/bin/zed-editor");
                TryAdd("Zed", "/usr/local/bin/zed");
                TryAdd("Zed", FindOnSystemPath("zed") ?? FindOnSystemPath("zeditor") ?? FindOnSystemPath("zed-editor"));
            }

            return results;
        }

        public void OnActivated(MonocleEditorTarget target)
        {
        }

        public void OnDeactivated()
        {
        }

        public bool SyncWorkspace(MonocleSyncContext context, out string summaryMessage)
        {
            bool changed = SyncZedWorkspaceFiles(context, out int externalWorktreeCount);
            summaryMessage = $".zed/ (settings.json, debug.json, tasks.json; {externalWorktreeCount + 1} Zed worktree(s))";
            return changed;
        }

        public bool TryOpenProject(
            MonocleEditorTarget target,
            string projectRoot,
            string filePath,
            int line,
            int column)
        {
            if (string.IsNullOrWhiteSpace(projectRoot)) return false;

            // SyncWorkspace uses WriteTextIfChanged (no-op when already up to date) so `.zed/settings.json`
            // and `Library/Monocle/upm-packages.json` are always fresh after Monocle upgrades or config edits.
            MonocleIdeRouter.RequestSync(isManualSync: false);

            string cli = ResolveZedCliExecutable(target);
            if (string.IsNullOrWhiteSpace(cli))
            {
                return false;
            }

            List<string> externalEditablePackagePaths = LoadExternalEditablePackagePathsFromIndex(projectRoot);
            string args = BuildZedOpenArguments(projectRoot, externalEditablePackagePaths, filePath, line, column);
            return MonocleWorkspaceSync.TryLaunchDetachedProcess(cli, args, projectRoot);
        }

        public void InstallOrUpdateExtension(MonocleEditorTarget target, string projectRoot)
        {
            // Zed uses Rust-to-WASM extensions; VSIX installation does not apply.
        }

        public void AppendIdeDiagnostics(MonocleEditorTarget target, string projectRoot, StringBuilder report)
        {
            string zedDir = Path.Combine(projectRoot, ".zed");
            string settingsPath = Path.Combine(zedDir, "settings.json");
            string debugPath = Path.Combine(zedDir, "debug.json");
            string tasksPath = Path.Combine(zedDir, "tasks.json");

            report.AppendLine(File.Exists(settingsPath)
                ? "  - OK: Zed '.zed/settings.json' is synced (.meta exclusions, Roslyn LSP & monocle-unity MCP context_servers)."
                : "  - WARNING: '.zed/settings.json' not generated yet. Run 'Assets > Monocle > Sync Workspace Now'.");

            report.AppendLine(File.Exists(tasksPath)
                ? "  - OK: Zed '.zed/tasks.json' is synced (8 [Monocle] Unity tasks available via 'task: spawn')."
                : "  - INFO: '.zed/tasks.json' not generated yet.");

            report.AppendLine(File.Exists(debugPath)
                ? "  - OK: Zed '.zed/debug.json' Unity Attach DAP configuration is present."
                : "  - INFO: '.zed/debug.json' not present (enable injectUnityAttachLaunchConfig in ProjectSettings/Monocle.json if using Zed's Unity Debugger extension).");

            string cli = ResolveZedCliExecutable(target);
            report.AppendLine(!string.IsNullOrEmpty(cli)
                ? $"  - OK: Zed CLI launcher resolved at '{cli}'."
                : $"  - WARNING: Could not locate Zed CLI launcher for '{target.RawInstallationPath}'.");

            List<string> externalPkgs = LoadExternalEditablePackagePathsFromIndex(projectRoot);
            string projectName = Path.GetFileName(MonocleWorkspaceSync.NormalizePath(projectRoot));
            report.AppendLine(
                $"  - OK: Zed worktree roots: '{projectName}' + {externalPkgs.Count} external editable Local UPM package(s) (in-project Embedded packages live under '{projectName}/Packages/'; read-only Library/PackageCache packages stay unmounted to prevent accidental cache edits and resolve via Roslyn / [Monocle] tasks).");

            string nodePath = FindOnSystemPath(MonocleWorkspaceSync.IsWindows ? "node.exe" : "node");
            report.AppendLine(!string.IsNullOrEmpty(nodePath)
                ? $"  - OK: Node.js detected at '{nodePath}' (powers Zed 'monocle-unity' MCP server & [Monocle] Zed Tasks)."
                : "  - INFO: Node.js ('node') was not found on PATH; install Node.js 18+ to use [Monocle] Zed Tasks and the monocle-unity MCP server in Zed's Agent Panel.");
        }

        public void DrawSettingsGui(MonocleEditorTarget target)
        {
            EditorGUILayout.HelpBox(
                "Zed mode syncs .zed/settings.json (Roslyn LSP, .meta exclusions & monocle-unity 14-tool MCP server), .zed/debug.json (Unity DAP), and .zed/tasks.json (UPM, Refresh/Compile, NUnit Tests, Console, YAML & Style tasks), and mounts external editable Local UPM packages as sibling Zed worktrees (in-project Embedded packages live under Packages/; read-only Library/PackageCache packages stay unmounted so cached sources stay safe). VSIX extensions do not apply to Zed.",
                MessageType.None);

            string settingsPath = Path.Combine(MonocleWorkspaceSync.GetProjectRoot(), ".zed", "settings.json");
            if (File.Exists(settingsPath))
            {
                if (GUILayout.Button("Open .zed/settings.json", EditorStyles.miniButton))
                {
                    EditorUtility.OpenWithDefaultApp(settingsPath);
                }
            }
        }

        internal static bool SyncZedWorkspaceFiles(MonocleSyncContext context, out int externalWorktreeCount)
        {
            string projectRoot = context.ProjectRoot;
            string zedDir = Path.Combine(projectRoot, ".zed");
            Directory.CreateDirectory(zedDir);

            externalWorktreeCount = context.MountedPackages.Count(p => !p.IsReadOnly && p.IsExternalToProjectRoot);

            // 1. Non-destructively sync .zed/settings.json
            string settingsPath = Path.Combine(zedDir, "settings.json");
            Dictionary<string, object> settingsRoot = MonocleWorkspaceSync.LoadExistingJsonObject(settingsPath);
            ConfigureZedSettingsObject(settingsRoot, context);
            bool settingsChanged = MonocleWorkspaceSync.WriteTextIfChanged(
                settingsPath,
                MonocleWorkspaceSync.MiniJson.Serialize(settingsRoot, pretty: true) + "\n");

            // 2. Non-destructively sync .zed/debug.json (top-level JSON array)
            bool debugChanged = false;
            if (context.InjectUnityAttachLaunchConfig)
            {
                string debugPath = Path.Combine(zedDir, "debug.json");
                List<object> debugConfigs = MonocleWorkspaceSync.LoadExistingJsonArray(debugPath);
                EnsureZedUnityDebugConfig(debugConfigs);
                debugChanged = MonocleWorkspaceSync.WriteTextIfChanged(
                    debugPath,
                    MonocleWorkspaceSync.MiniJson.Serialize(debugConfigs, pretty: true) + "\n");
            }

            // 3. Non-destructively sync .zed/tasks.json (top-level JSON array)
            string tasksPath = Path.Combine(zedDir, "tasks.json");
            List<object> tasksList = MonocleWorkspaceSync.LoadExistingJsonArray(tasksPath);
            List<object> mergedTasks = MergeMonocleZedTasks(tasksList, context.McpEntryRelativePath);
            bool tasksChanged = MonocleWorkspaceSync.WriteTextIfChanged(
                tasksPath,
                MonocleWorkspaceSync.MiniJson.Serialize(mergedTasks, pretty: true) + "\n");

            return settingsChanged || debugChanged || tasksChanged;
        }

        internal static void ConfigureZedSettingsObject(
            Dictionary<string, object> settingsRoot,
            MonocleSyncContext context)
        {
            // 1. Merge file_scan_exclusions without removing user-authored exclusion globs,
            //    migrating legacy v0.8.0 "**/Samples~/**" / "**/Documentation~/**" patterns and applying ShowLibraryFolder policy
            if (!settingsRoot.TryGetValue("file_scan_exclusions", out object exclObj) ||
                exclObj is not List<object> exclusions)
            {
                exclusions = new List<object>();
                settingsRoot["file_scan_exclusions"] = exclusions;
            }

            var heavyLibGlobs = new List<string>(MonocleWorkspaceSync.HeavyLibraryCacheSubfolders.Length);
            foreach (string sub in MonocleWorkspaceSync.HeavyLibraryCacheSubfolders)
            {
                heavyLibGlobs.Add($"**/Library/{sub}/**");
            }
            var heavyLibGlobSet = new HashSet<string>(heavyLibGlobs, StringComparer.Ordinal);

            exclusions.RemoveAll(item =>
                item is string s &&
                (LegacyOverbroadExclusions.Contains(s) ||
                 (context.ShowLibraryFolder && WholeLibraryZedExclusions.Contains(s)) ||
                 (!context.ShowLibraryFolder && heavyLibGlobSet.Contains(s))));

            var existingExclusions = new HashSet<string>(
                exclusions.OfType<string>(),
                StringComparer.Ordinal);

            foreach (string pattern in BaseFileScanExclusions)
            {
                if (existingExclusions.Add(pattern))
                {
                    exclusions.Add(pattern);
                }
            }

            if (context.ShowLibraryFolder)
            {
                foreach (string heavyGlob in heavyLibGlobs)
                {
                    if (existingExclusions.Add(heavyGlob))
                    {
                        exclusions.Add(heavyGlob);
                    }
                }
            }
            else
            {
                if (existingExclusions.Add("**/Library/**"))
                {
                    exclusions.Add("**/Library/**");
                }
            }

            // Preserve Zed's built-in/user exclusions (e.g. "**/.git") via Zed's "..." inheritance sentinel
            if (existingExclusions.Add("..."))
            {
                exclusions.Add("...");
            }

            // Ensure gitignored folders (like Unity's Library/) remain visible in Zed's Project Panel when ShowLibraryFolder is enabled
            if (context.ShowLibraryFolder)
            {
                if (!settingsRoot.TryGetValue("project_panel", out object ppObj) ||
                    ppObj is not Dictionary<string, object> projectPanel)
                {
                    projectPanel = new Dictionary<string, object>();
                    settingsRoot["project_panel"] = projectPanel;
                }

                if (!projectPanel.ContainsKey("hide_gitignore"))
                {
                    projectPanel["hide_gitignore"] = false;
                }
            }

            // Protect cached UPM packages in Zed via native `read_only_files` (matching VS Code's `files.readonlyInclude`)
            if (context.EnforceReadOnlyPackages)
            {
                if (!settingsRoot.TryGetValue("read_only_files", out object roObj) ||
                    roObj is not List<object> readOnlyFiles)
                {
                    readOnlyFiles = new List<object>();
                    settingsRoot["read_only_files"] = readOnlyFiles;
                }

                var existingReadOnly = new HashSet<string>(readOnlyFiles.OfType<string>(), StringComparer.Ordinal);
                foreach (string roPattern in new[]
                {
                    "**/Library/PackageCache/**",
                    "**/Resources/PackageManager/BuiltInPackages/**",
                    "..."
                })
                {
                    if (existingReadOnly.Add(roPattern))
                    {
                        readOnlyFiles.Add(roPattern);
                    }
                }
            }

            // 2. Ensure languages.CSharp activates roslyn LSP
            if (!settingsRoot.TryGetValue("languages", out object langsObj) ||
                langsObj is not Dictionary<string, object> languages)
            {
                languages = new Dictionary<string, object>();
                settingsRoot["languages"] = languages;
            }

            if (!languages.TryGetValue("CSharp", out object csharpObj) ||
                csharpObj is not Dictionary<string, object> csharpLang)
            {
                csharpLang = new Dictionary<string, object>();
                languages["CSharp"] = csharpLang;
            }

            if (!csharpLang.ContainsKey("language_servers"))
            {
                csharpLang["language_servers"] = new List<object> { "roslyn", "..." };
            }

            // 3. Configure lsp.roslyn solution & background analyzer diagnostics
            if (!settingsRoot.TryGetValue("lsp", out object lspObj) ||
                lspObj is not Dictionary<string, object> lsp)
            {
                lsp = new Dictionary<string, object>();
                settingsRoot["lsp"] = lsp;
            }

            if (!lsp.TryGetValue("roslyn", out object roslynObj) ||
                roslynObj is not Dictionary<string, object> roslyn)
            {
                roslyn = new Dictionary<string, object>();
                lsp["roslyn"] = roslyn;
            }

            if (!string.IsNullOrEmpty(context.SolutionFileName))
            {
                if (!roslyn.TryGetValue("initialization_options", out object initObj) ||
                    initObj is not Dictionary<string, object> initOptions)
                {
                    initOptions = new Dictionary<string, object>();
                    roslyn["initialization_options"] = initOptions;
                }

                initOptions["solution"] = context.SolutionFileName;
            }

            if (!roslyn.TryGetValue("settings", out object roslynSettingsObj) ||
                roslynSettingsObj is not Dictionary<string, object> roslynSettings)
            {
                roslynSettings = new Dictionary<string, object>();
                roslyn["settings"] = roslynSettings;
            }

            if (!roslynSettings.ContainsKey("csharp|background_analysis"))
            {
                roslynSettings["csharp|background_analysis"] = new Dictionary<string, object>
                {
                    ["dotnet_analyzer_diagnostics_scope"] = "fullSolution",
                    ["dotnet_compiler_diagnostics_scope"] = "fullSolution"
                };
            }

            if (!roslynSettings.ContainsKey("csharp|completion"))
            {
                roslynSettings["csharp|completion"] = new Dictionary<string, object>
                {
                    ["dotnet_show_completion_items_from_unimported_namespaces"] = true
                };
            }

            // 4. Register monocle-unity (and optional unity-cli) in Zed context_servers
            if (context.EnableAgentIntegration && context.AutoConfigureMcp)
            {
                MonocleAgentSync.UpsertZedContextServersInSettingsObject(
                    settingsRoot,
                    context.McpEntryRelativePath,
                    context.IncludeUnityCliMcp);
            }
        }

        internal static void EnsureZedUnityDebugConfig(List<object> debugConfigs)
        {
            bool alreadyPresent = debugConfigs.OfType<Dictionary<string, object>>().Any(c =>
                (c.TryGetValue("adapter", out object a) &&
                 string.Equals(a?.ToString(), "unity", StringComparison.OrdinalIgnoreCase)) ||
                (c.TryGetValue("label", out object l) &&
                 string.Equals(l?.ToString(), UnityAttachLabel, StringComparison.OrdinalIgnoreCase)));

            if (alreadyPresent) return;

            var entry = new Dictionary<string, object>
            {
                ["label"] = UnityAttachLabel,
                ["adapter"] = "unity",
                ["request"] = "attach",
                ["projectPath"] = "${ZED_WORKTREE_ROOT}"
            };

            string detectedDap = FindOnSystemPath(MonocleWorkspaceSync.IsWindows ? "unity-dap.exe" : "unity-dap");
            if (!string.IsNullOrEmpty(detectedDap))
            {
                entry["adapterPath"] = detectedDap;
            }

            debugConfigs.Insert(0, entry);
        }

        internal static List<object> MergeMonocleZedTasks(List<object> existingTasks, string mcpEntryRelativePath)
        {
            string mcpRel = string.IsNullOrWhiteSpace(mcpEntryRelativePath)
                ? "Library/Monocle/mcp/monocle-mcp.js"
                : mcpEntryRelativePath;

            var preservedUserTasks = new List<object>();
            if (existingTasks != null)
            {
                foreach (object item in existingTasks)
                {
                    if (item is not Dictionary<string, object> taskDict) continue;
                    string label = taskDict.TryGetValue("label", out object lObj) ? lObj?.ToString() ?? string.Empty : string.Empty;
                    if (label.StartsWith(ManagedTaskPrefix, StringComparison.Ordinal))
                    {
                        continue;
                    }
                    preservedUserTasks.Add(taskDict);
                }
            }

            var managedTasks = new List<object>
            {
                BuildMcpZedTask(
                    $"{ManagedTaskPrefix}Refresh & Compile Unity Editor",
                    mcpRel,
                    "unity_refresh_and_compile",
                    argsJson: null,
                    reveal: "always"),
                BuildMcpZedTask(
                    $"{ManagedTaskPrefix}List UPM Packages & Dependency Tree",
                    mcpRel,
                    "unity_list_upm_packages",
                    argsJson: "{\"filter\":\"all\"}",
                    reveal: "always"),
                BuildMcpZedTask(
                    $"{ManagedTaskPrefix}Find Scene & Prefab YAML Usages (Current Script)",
                    mcpRel,
                    "unity_find_yaml_usages",
                    argsJson: "{\"scriptPath\":\"$ZED_FILE\"}",
                    reveal: "always"),
                BuildMcpZedTask(
                    $"{ManagedTaskPrefix}Run Unity EditMode Tests",
                    mcpRel,
                    "unity_run_tests",
                    argsJson: "{\"testMode\":\"EditMode\"}",
                    reveal: "always"),
                BuildMcpZedTask(
                    $"{ManagedTaskPrefix}Run Unity PlayMode Tests",
                    mcpRel,
                    "unity_run_tests",
                    argsJson: "{\"testMode\":\"PlayMode\"}",
                    reveal: "always"),
                BuildMcpZedTask(
                    $"{ManagedTaskPrefix}Show Unity Console Errors & Warnings",
                    mcpRel,
                    "unity_get_console_logs",
                    argsJson: "{\"level\":\"warning\",\"limit\":80}",
                    reveal: "always"),
                BuildMcpZedTask(
                    $"{ManagedTaskPrefix}Inspect .asmdef Assembly Graph",
                    mcpRel,
                    "unity_inspect_assemblies",
                    argsJson: null,
                    reveal: "always"),
                BuildMcpZedTask(
                    $"{ManagedTaskPrefix}Verify Unity Style Guide & .meta Pairing",
                    mcpRel,
                    "unity_verify_style",
                    argsJson: null,
                    reveal: "always")
            };

            var combined = new List<object>(preservedUserTasks.Count + managedTasks.Count);
            combined.AddRange(preservedUserTasks);
            combined.AddRange(managedTasks);
            return combined;
        }

        private static Dictionary<string, object> BuildMcpZedTask(
            string label,
            string mcpRelPath,
            string toolName,
            string argsJson,
            string reveal)
        {
            var args = new List<object>
            {
                mcpRelPath,
                "--tool",
                toolName
            };

            if (!string.IsNullOrEmpty(argsJson))
            {
                args.Add("--args");
                args.Add(argsJson);
            }

            return new Dictionary<string, object>
            {
                ["label"] = label,
                ["command"] = "node",
                ["args"] = args,
                ["cwd"] = "$ZED_WORKTREE_ROOT",
                ["reveal"] = reveal
            };
        }

        internal static string BuildZedOpenArguments(
            string projectRoot,
            IEnumerable<string> editablePackagePaths,
            string filePath,
            int line,
            int column)
        {
            string normRoot = MonocleWorkspaceSync.NormalizePath(projectRoot);
            var parts = new List<string> { $"\"{normRoot}\"" };
            var seen = new HashSet<string>(MonocleWorkspaceSync.PathStringComparer) { normRoot };

            // Zed CLI (`cli [OPTIONS] [PATHS_WITH_POSITION]...`) uses clap trailing_var_arg = true:
            // multiple directories open together as a multi-root project when passed as space-separated
            // positional paths (never place `--add` after `<projectRoot>`, or Zed opens `<projectRoot>/--add` as a file).
            if (editablePackagePaths != null)
            {
                foreach (string rawPkgPath in editablePackagePaths)
                {
                    if (string.IsNullOrWhiteSpace(rawPkgPath)) continue;
                    string normPkg = MonocleWorkspaceSync.NormalizePath(rawPkgPath);
                    if (MonocleWorkspaceSync.IsSubPathOf(normPkg, normRoot)) continue;
                    if (!seen.Add(normPkg)) continue;
                    parts.Add($"\"{normPkg}\"");
                }
            }

            if (!string.IsNullOrWhiteSpace(filePath))
            {
                string fullFile = Path.IsPathRooted(filePath)
                    ? MonocleWorkspaceSync.NormalizePath(filePath)
                    : MonocleWorkspaceSync.NormalizePath(Path.Combine(normRoot, filePath));

                bool isSolutionFile =
                    fullFile.EndsWith(".sln", StringComparison.OrdinalIgnoreCase) ||
                    fullFile.EndsWith(".slnx", StringComparison.OrdinalIgnoreCase);
                bool isRedundantDirectoryTarget =
                    line <= 0 &&
                    (string.Equals(fullFile, normRoot, MonocleWorkspaceSync.PathStringComparison) ||
                     (Directory.Exists(fullFile) && MonocleWorkspaceSync.IsSubPathOf(fullFile, normRoot)));

                if ((!isSolutionFile || line > 0) && !isRedundantDirectoryTarget)
                {
                    if (line > 0)
                    {
                        int safeCol = Math.Max(1, column);
                        parts.Add($"\"{fullFile}:{line}:{safeCol}\"");
                    }
                    else
                    {
                        parts.Add($"\"{fullFile}\"");
                    }
                }
            }

            return string.Join(" ", parts);
        }

        internal static List<string> LoadExternalEditablePackagePathsFromIndex(string projectRoot)
        {
            var paths = new List<string>();
            if (string.IsNullOrWhiteSpace(projectRoot)) return paths;

            string normRoot = MonocleWorkspaceSync.NormalizePath(projectRoot);
            string upmIndexPath = Path.Combine(normRoot, MonocleWorkspaceSync.UpmIndexRelativePath);
            if (!File.Exists(upmIndexPath)) return paths;

            try
            {
                Dictionary<string, object> root = MonocleWorkspaceSync.LoadExistingJsonObject(upmIndexPath, backupOnParseError: false);
                if (!root.TryGetValue("packages", out object pkgsObj) || pkgsObj is not List<object> pkgs)
                {
                    return paths;
                }

                MonocleWorkspaceSync.SyncConfig config = MonocleWorkspaceSync.LoadOrCreateConfig(normRoot, createIfMissing: false);

                foreach (object item in pkgs)
                {
                    if (item is not Dictionary<string, object> pkg) continue;
                    bool isReadOnly = pkg.TryGetValue("isReadOnly", out object roObj) && roObj is bool rob && rob;
                    if (isReadOnly) continue;

                    string source = pkg.TryGetValue("source", out object srcObj) ? srcObj?.ToString() ?? string.Empty : string.Empty;
                    bool isLocal = string.Equals(source, "Local", StringComparison.OrdinalIgnoreCase);
                    bool isEmbedded = string.Equals(source, "Embedded", StringComparison.OrdinalIgnoreCase);
                    if (!isLocal && !(isEmbedded && config.includeEmbeddedPackages)) continue;

                    string name = pkg.TryGetValue("name", out object nObj) ? nObj?.ToString() ?? string.Empty : string.Empty;
                    if (MonocleWorkspaceSync.IsPackageExcluded(name, config.excludedPackages))
                    {
                        continue;
                    }

                    string resolvedPath = pkg.TryGetValue("resolvedPath", out object rpObj) ? rpObj?.ToString() ?? string.Empty : string.Empty;
                    if (string.IsNullOrWhiteSpace(resolvedPath) || !Directory.Exists(resolvedPath)) continue;

                    string normPkg = MonocleWorkspaceSync.NormalizePath(resolvedPath);
                    if (MonocleWorkspaceSync.IsSubPathOf(normPkg, normRoot)) continue;

                    paths.Add(normPkg);
                }
            }
            catch
            {
                // Best-effort index read
            }

            return paths;
        }

        private static string ResolveZedCliExecutable(MonocleEditorTarget target)
        {
            if (MonocleWorkspaceSync.IsMacOS && target.IsMacAppBundle && Directory.Exists(target.MacAppBundlePath))
            {
                // Prefer Zed's single-instance IPC CLI wrapper inside the .app bundle
                string bundleCli = Path.Combine(target.MacAppBundlePath, "Contents", "MacOS", "cli");
                if (File.Exists(bundleCli)) return bundleCli;

                string bundleBin = Path.Combine(target.MacAppBundlePath, "Contents", "MacOS", "zed");
                if (File.Exists(bundleBin)) return bundleBin;
            }

            if (!target.IsEmpty && File.Exists(target.RawInstallationPath))
            {
                if (MonocleWorkspaceSync.IsWindows)
                {
                    string exeDir = Path.GetDirectoryName(target.RawInstallationPath) ?? string.Empty;
                    string cliWrapper = Path.Combine(exeDir, "bin", "zed.exe");
                    if (File.Exists(cliWrapper)) return cliWrapper;
                }
                return target.RawInstallationPath;
            }

            if (MonocleWorkspaceSync.IsMacOS)
            {
                string userApps = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                    "Applications");
                foreach (string candidate in new[]
                {
                    "/Applications/Zed.app/Contents/MacOS/cli",
                    Path.Combine(userApps, "Zed.app", "Contents", "MacOS", "cli"),
                    "/Applications/Zed Preview.app/Contents/MacOS/cli",
                    Path.Combine(userApps, "Zed Preview.app", "Contents", "MacOS", "cli"),
                    "/Applications/Zed Nightly.app/Contents/MacOS/cli",
                    Path.Combine(userApps, "Zed Nightly.app", "Contents", "MacOS", "cli"),
                    "/opt/homebrew/bin/zed",
                    "/usr/local/bin/zed"
                })
                {
                    if (File.Exists(candidate)) return candidate;
                }
            }

            if (MonocleWorkspaceSync.IsWindows)
            {
                return FindOnSystemPath("zed.exe") ?? FindOnSystemPath("Zed.exe");
            }

            return FindOnSystemPath("zed") ?? FindOnSystemPath("zeditor") ?? FindOnSystemPath("zed-editor");
        }

        private static string FindOnSystemPath(string executableName)
        {
            string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? string.Empty;
            var dirs = new List<string>(pathEnv.Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries));
            if (!MonocleWorkspaceSync.IsWindows)
            {
                dirs.Add("/opt/homebrew/bin");
                dirs.Add("/usr/local/bin");
                dirs.Add(Path.Combine(home, ".local", "bin"));
            }

            foreach (string rawDir in dirs)
            {
                string dir = rawDir.Trim().Trim('"');
                if (string.IsNullOrEmpty(dir)) continue;
                try
                {
                    string candidate = Path.Combine(dir, executableName);
                    if (File.Exists(candidate)) return candidate;
                }
                catch
                {
                    // Ignore malformed PATH entries
                }
            }
            return null;
        }
    }
}
