using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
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
    /// non-destructively manages <c>.zed/settings.json</c> (<c>.meta</c> exclusions, <c>read_only_files</c>, Roslyn LSP, and <c>monocle-unity</c> MCP <c>context_servers</c>),
    /// <c>.zed/debug.json</c> (<c>unity</c> DAP attach), and <c>.zed/tasks.json</c> (one-command UPM, Refresh/Compile, Tests, Console, YAML &amp; Style tasks),
    /// and mounts UPM packages in an external multi-root <c>UPM Packages</c> Zed worktree hub alongside external editable <c>Local</c> packages.
    /// </summary>
    public sealed class ZedIdeBackend : IMonocleIdeBackend
    {
        internal const string ManagedTaskPrefix = "[Monocle] ";
        internal const string ManagedUpmPrefix = "[UPM] ";
        internal const string ManagedReadOnlyUpmPrefix = "[UPM] 🔒 ";
        internal const string MonocleZedLspId = "monocle-unity-lsp";
        internal const string UnityAttachLabel = "Attach to Unity Editor";

        private static readonly (string fileMatch, string schemaUrl)[] ManagedJsonSchemas =
        {
            ("*.asmdef", "./Library/Monocle/schemas/asmdef.schema.json"),
            ("*.asmref", "./Library/Monocle/schemas/asmref.schema.json"),
            ("**/Packages/*/package.json", "./Library/Monocle/schemas/upm-package.schema.json"),
            ("**/monocle.style.json", "./Library/Monocle/schemas/monocle-style.schema.json"),
            ("ProjectSettings/Monocle.json", "./Library/Monocle/schemas/monocle-config.schema.json")
        };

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

        // Omits VsixExtension so VSIX-specific broadcast controls disable cleanly, while advertising CompanionExtension
        // for one-click direct installation of the prebuilt monocle-unity Wasm extension into Zed's extensions directory.
        public MonocleIdeCapabilities Capabilities =>
            MonocleIdeCapabilities.WorkspaceSync |
            MonocleIdeCapabilities.CompanionExtension |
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
            bool changed = SyncZedWorkspaceFiles(context, out int extraWorktreeCount, out int hubPackageCount);
            string hubNote = hubPackageCount > 0 ? $", {hubPackageCount} UPM package(s) in '{MonocleWorkspaceSync.ZedUpmPackagesHubFolderName}'" : string.Empty;
            summaryMessage = $".zed/ (settings.json, debug.json, tasks.json; {extraWorktreeCount + 1} Zed worktree(s){hubNote})";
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

            // SyncWorkspace uses WriteTextIfChanged (no-op when already up to date) so `.zed/settings.json`,
            // `Library/Monocle/upm-packages.json`, and the `UPM Packages` Zed worktree hub are always fresh.
            MonocleIdeRouter.RequestSync(isManualSync: false);

            string cli = ResolveZedCliExecutable(target);
            if (string.IsNullOrWhiteSpace(cli))
            {
                return false;
            }

            List<string> extraWorktreeRoots = ResolveZedExtraWorktreeRoots(projectRoot);
            string args = BuildZedOpenArguments(projectRoot, extraWorktreeRoots, filePath, line, column);
            return MonocleWorkspaceSync.TryLaunchDetachedProcess(cli, args, projectRoot);
        }

        public void InstallOrUpdateExtension(MonocleEditorTarget target, string projectRoot)
        {
            if (string.IsNullOrWhiteSpace(projectRoot))
            {
                projectRoot = MonocleWorkspaceSync.GetProjectRoot();
            }

            if (TryInstallOrUpdateZedExtension(projectRoot, out string installedVersion, out string message))
            {
                UnityEngine.Debug.Log(
                    $"[Monocle] Installed companion Zed extension 'monocle-unity' v{installedVersion} ({message}) and enabled '{MonocleZedLspId}' in .zed/settings.json. " +
                    "If Zed is already open, run 'zed: reload extensions' from Zed's Command Palette (Option+Shift+P / Ctrl+Shift+P, or restart Zed) to load it.");
            }
            else
            {
                UnityEngine.Debug.LogWarning($"[Monocle] Could not auto-install Zed extension 'monocle-unity': {message}");
            }
        }

        public static void RevealZedExtensionBundle(string projectRoot)
        {
            MonocleWorkspaceSync.RevealZedExtensionBundle(projectRoot);
        }

        internal static bool TryInstallOrUpdateZedExtension(
            string projectRoot,
            out string installedVersion,
            out string statusMessage,
            string userHomeOverride = null,
            string sourceBundleOverride = null)
        {
            installedVersion = null;
            statusMessage = string.Empty;

            if (!string.IsNullOrWhiteSpace(projectRoot) && string.IsNullOrWhiteSpace(sourceBundleOverride))
            {
                MonocleWorkspaceSync.SyncZedSupportingBundles(projectRoot);
            }

            string sourceDir = !string.IsNullOrWhiteSpace(sourceBundleOverride)
                ? sourceBundleOverride
                : ResolveStagedOrPackageZedExtensionDir(projectRoot);

            if (string.IsNullOrWhiteSpace(sourceDir) || !Directory.Exists(sourceDir))
            {
                statusMessage = $"Zed extension bundle directory was not found (checked '{MonocleWorkspaceSync.ZedExtensionBundleRelativeDir}').";
                return false;
            }

            string srcToml = Path.Combine(sourceDir, "extension.toml");
            if (!File.Exists(srcToml))
            {
                statusMessage = $"Missing 'extension.toml' inside '{sourceDir}'.";
                return false;
            }

            Dictionary<string, string> tomlScalars = ParseSimpleTomlScalars(srcToml, out List<string> tomlAuthors, out List<string> tomlSnippets);
            string extId = tomlScalars.TryGetValue("id", out string rawId) && !string.IsNullOrWhiteSpace(rawId)
                ? rawId.Trim()
                : "monocle-unity";
            string extName = tomlScalars.TryGetValue("name", out string rawName) && !string.IsNullOrWhiteSpace(rawName)
                ? rawName.Trim()
                : "Monocle Unity";
            string extVersion = tomlScalars.TryGetValue("version", out string rawVer) && !string.IsNullOrWhiteSpace(rawVer)
                ? rawVer.Trim()
                : "0.9.0";
            string extDesc = tomlScalars.TryGetValue("description", out string rawDesc)
                ? rawDesc
                : "Unity & UPM intelligence for Zed.";
            string extRepo = tomlScalars.TryGetValue("repository", out string rawRepo)
                ? rawRepo
                : "https://github.com/moritz-wundke/monocle";
            long schemaVersion = tomlScalars.TryGetValue("schema_version", out string rawSchema) &&
                                 long.TryParse(rawSchema, out long parsedSchema)
                ? parsedSchema
                : 1L;

            string srcWasm = Path.Combine(sourceDir, "extension.wasm");
            if (!File.Exists(srcWasm) && !TryBuildZedExtensionWasmWithCargo(sourceDir, srcWasm, out string buildErr))
            {
                statusMessage =
                    $"Missing prebuilt 'extension.wasm' in '{sourceDir}'{(string.IsNullOrEmpty(buildErr) ? string.Empty : $" ({buildErr})")}. " +
                    "Install via Zed's 'zed: install dev extension' or build 'ZedExtension~/build-wasm.sh'.";
                return false;
            }

            string installedRoot = MonocleWorkspaceSync.GetZedInstalledExtensionsDirectory(userHomeOverride);
            string destExtDir = Path.Combine(installedRoot, extId);

            try
            {
                Directory.CreateDirectory(installedRoot);

                // If the user previously ran `zed: install dev extension`, `installed/monocle-unity` may be a directory
                // symlink/junction. Unlink the symlink entry itself first so we never mutate files through a stale link.
                TryRemoveDirectoryLinkOnly(destExtDir);
                Directory.CreateDirectory(destExtDir);

                CopyFileIfBytesDiffer(srcToml, Path.Combine(destExtDir, "extension.toml"));
                CopyFileIfBytesDiffer(srcWasm, Path.Combine(destExtDir, "extension.wasm"));

                foreach (string subFolder in new[] { "snippets", "queries" })
                {
                    string srcSub = Path.Combine(sourceDir, subFolder);
                    if (!Directory.Exists(srcSub)) continue;

                    string dstSub = Path.Combine(destExtDir, subFolder);
                    Directory.CreateDirectory(dstSub);
                    foreach (string file in Directory.GetFiles(srcSub))
                    {
                        CopyFileIfBytesDiffer(file, Path.Combine(dstSub, Path.GetFileName(file)));
                    }
                }
            }
            catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException)
            {
                statusMessage =
                    $"Could not write to '{destExtDir}' ({ex.Message}). If Zed is currently running on Windows, close Zed to release 'extension.wasm' and click 'Install / Update Zed Extension' again.";
                return false;
            }

            // Upsert `<ZedExtensions>/index.json` non-destructively so Zed recognizes `monocle-unity`, `monocle-unity-lsp`,
            // and its bundled C#/JSON snippets immediately on launch or `zed: reload extensions`.
            string extensionsRoot = string.Equals(Path.GetFileName(installedRoot), "installed", StringComparison.OrdinalIgnoreCase)
                ? (Path.GetDirectoryName(installedRoot) ?? installedRoot)
                : installedRoot;
            string indexPath = Path.Combine(extensionsRoot, "index.json");
            string wasmApiVersion = TryReadZedWasmApiVersion(srcWasm) ?? "0.7.0";

            try
            {
                UpsertZedExtensionIndexEntry(
                    indexPath,
                    extId,
                    extName,
                    extVersion,
                    schemaVersion,
                    extDesc,
                    extRepo,
                    tomlAuthors.Count > 0 ? tomlAuthors : new List<string> { "Moritz Wundke" },
                    tomlSnippets.Count > 0 ? tomlSnippets : new List<string> { "./snippets/csharp.json", "./snippets/json.json" },
                    wasmApiVersion);
            }
            catch (Exception ex)
            {
                statusMessage = $"Installed files to '{destExtDir}', but failed to update '{indexPath}': {ex.Message}";
                return false;
            }

            // Automatically activate `monocle-unity-lsp` in `.zed/settings.json` (and the UPM Packages hub settings)
            // so the user doesn't have to run a separate manual workspace sync step after installing the extension.
            if (!string.IsNullOrWhiteSpace(projectRoot))
            {
                ActivateMonocleLspInExistingZedSettings(projectRoot, userHomeOverride);
                if (MonocleIdeRouter.IsEnabled &&
                    string.Equals(MonocleIdeRouter.CurrentBackend?.Id, "zed", StringComparison.OrdinalIgnoreCase))
                {
                    MonocleIdeRouter.RequestSync(isManualSync: false);
                }
            }

            installedVersion = extVersion;
            statusMessage = destExtDir;
            return true;
        }

        public void AppendIdeDiagnostics(MonocleEditorTarget target, string projectRoot, StringBuilder report)
        {
            string zedDir = Path.Combine(projectRoot, ".zed");
            string settingsPath = Path.Combine(zedDir, "settings.json");
            string debugPath = Path.Combine(zedDir, "debug.json");
            string tasksPath = Path.Combine(zedDir, "tasks.json");

            report.AppendLine(File.Exists(settingsPath)
                ? "  - OK: Zed '.zed/settings.json' is synced (.meta exclusions, .asmdef JSON schemas, Roslyn LSP & monocle-unity MCP context_servers)."
                : "  - WARNING: '.zed/settings.json' not generated yet. Run 'Assets > Monocle > Sync Workspace Now'.");

            report.AppendLine(File.Exists(tasksPath)
                ? "  - OK: Zed '.zed/tasks.json' is synced (21 [Monocle] Unity tasks including cursor/script NUnit test runners, Play Mode controls & CoW Worktree tasks)."
                : "  - INFO: '.zed/tasks.json' not generated yet.");

            report.AppendLine(File.Exists(debugPath)
                ? "  - OK: Zed '.zed/debug.json' Unity Attach DAP configuration is present."
                : "  - INFO: '.zed/debug.json' not present (enable injectUnityAttachLaunchConfig in ProjectSettings/Monocle.json if using Zed's Unity Debugger extension).");

            bool zedExtInstalled = MonocleWorkspaceSync.IsMonocleZedExtensionInstalled(out string zedExtVer);
            report.AppendLine(zedExtInstalled
                ? $"  - OK: Companion Zed extension 'monocle-unity' v{zedExtVer} detected ('{MonocleZedLspId}' active for inline test Code Actions, .asmdef GUID inlay hints, YAML usages & .meta rename sync)."
                : "  - INFO: Optional Zed extension 'monocle-unity' not installed yet — run 'Assets > Monocle > Install or Update IDE Extension' (or click 'Install / Update Zed Extension' in Project Settings) for one-click install with zero Rust requirement.");

            string cli = ResolveZedCliExecutable(target);
            report.AppendLine(!string.IsNullOrEmpty(cli)
                ? $"  - OK: Zed CLI launcher resolved at '{cli}'."
                : $"  - WARNING: Could not locate Zed CLI launcher for '{target.RawInstallationPath}'.");

            List<MonocleMountedPackage> mountedPkgs = LoadMountedPackagesFromIndex(projectRoot, out _);
            int externalLocalCount = mountedPkgs.Count(p => !p.IsReadOnly && p.IsExternalToProjectRoot);
            string hubDir = MonocleWorkspaceSync.GetZedUpmPackagesHubDirectory(projectRoot);
            string projectName = Path.GetFileName(MonocleWorkspaceSync.NormalizePath(projectRoot));
            report.AppendLine(
                $"  - OK: Zed worktree roots: '{projectName}' + '{MonocleWorkspaceSync.ZedUpmPackagesHubFolderName}' hub ({mountedPkgs.Count} UPM package(s) at '{hubDir}') + {externalLocalCount} external editable Local package worktree(s).");

            string nodePath = FindOnSystemPath(MonocleWorkspaceSync.IsWindows ? "node.exe" : "node");
            report.AppendLine(!string.IsNullOrEmpty(nodePath)
                ? $"  - OK: Node.js detected at '{nodePath}' (powers Zed 'monocle-unity' MCP server, '{MonocleZedLspId}' & [Monocle] Zed Tasks)."
                : "  - INFO: Node.js ('node') was not found on PATH; install Node.js 18+ to use [Monocle] Zed Tasks and the monocle-unity MCP server in Zed's Agent Panel.");
        }

        public void DrawSettingsGui(MonocleEditorTarget target)
        {
            bool zedExtInstalled = MonocleWorkspaceSync.IsMonocleZedExtensionInstalled(out string zedExtVer);
            string extStatusLine = zedExtInstalled
                ? $"Companion Zed extension 'monocle-unity' v{zedExtVer} is active ({MonocleZedLspId} + Unity snippets)."
                : "Optional: click 'Install / Update Zed Extension' below (zero Rust/rustup required) to enable inline NUnit test Code Actions, .asmdef GUID inlay hints, YAML usages, .meta rename sync & snippets.";

            EditorGUILayout.HelpBox(
                "Zed mode syncs .zed/settings.json (Roslyn LSP, .asmdef JSON schemas, .meta exclusions, read_only_files guards & monocle-unity 14-tool MCP server), .zed/debug.json (Unity DAP), .zed/tasks.json (21 tasks including cursor/script NUnit test runners, Play Mode controls & CoW Worktree tasks), and mounts your UPM packages in a multi-root 'UPM Packages' Zed worktree. " +
                extStatusLine,
                MessageType.None);

            string projectRoot = MonocleWorkspaceSync.GetProjectRoot();
            string settingsPath = Path.Combine(projectRoot, ".zed", "settings.json");

            EditorGUILayout.BeginHorizontal();
            if (File.Exists(settingsPath) && GUILayout.Button("Open .zed/settings.json", EditorStyles.miniButton))
            {
                EditorUtility.OpenWithDefaultApp(settingsPath);
            }
            if (GUILayout.Button("Install / Update Zed Extension (monocle-unity)", EditorStyles.miniButton))
            {
                InstallOrUpdateExtension(target, projectRoot);
            }
            if (GUILayout.Button("Reveal Source", EditorStyles.miniButton))
            {
                RevealZedExtensionBundle(projectRoot);
            }
            EditorGUILayout.EndHorizontal();
        }

        internal static bool SyncZedWorkspaceFiles(MonocleSyncContext context, out int extraWorktreeCount) =>
            SyncZedWorkspaceFiles(context, out extraWorktreeCount, out _);

        internal static bool SyncZedWorkspaceFiles(
            MonocleSyncContext context,
            out int extraWorktreeCount,
            out int mountedHubPackageCount)
        {
            string projectRoot = context.ProjectRoot;
            string zedDir = Path.Combine(projectRoot, ".zed");
            Directory.CreateDirectory(zedDir);

            // 0. Stage Library/Monocle/schemas/, Library/Monocle/mcp/monocle-lsp.js, and Library/Monocle/zed-extension/
            bool bundlesChanged = MonocleWorkspaceSync.SyncZedSupportingBundles(projectRoot);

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

            // 4. Pin `dotnet.defaultSolution` inside `.vscode/settings.json` for `Microsoft.CodeAnalysis.LanguageServer`:
            //    when Zed opens multiple workspace folders (`<ProjectRoot>` + `UPM Packages`), Roslyn's `--autoLoadProjects`
            //    skips single-folder solution detection and reads `<worktree>/.vscode/settings.json` `dotnet.defaultSolution`
            //    before falling back to scanning every `**/*.csproj` on disk.
            bool roslynSolutionPinChanged = SyncRoslynDefaultSolutionSetting(projectRoot, context.SolutionFileName);

            // 5. Sync external `UPM Packages` Zed worktree hub (symlinks on macOS/Linux, directory junctions on Windows)
            bool hubChanged = SyncZedUpmPackagesHub(
                projectRoot,
                context.MountedPackages,
                context.EnforceReadOnlyPackages,
                out _,
                out mountedHubPackageCount);

            // 6. Sync `.zed/tasks.json` + `.zed/monocle-project.json` into all external editable `Local` (`file:`) UPM
            //    package worktrees (and exclude them locally in `.git/info/exclude` so `git status` stays clean).
            //    Zed scopes `Run` / `task: spawn` (Option+Shift+R on macOS / Alt+Shift+T on Windows & Linux) strictly to
            //    the active file's worktree, so without worktree-local `.zed/tasks.json`, opening `Run` inside an external
            //    package script would show "No matches".
            bool externalWorktreesChanged = SyncExternalEditableWorktreeZedFiles(
                projectRoot,
                context.MountedPackages,
                context.McpEntryRelativePath);

            int externalEditableLocalCount = context.MountedPackages.Count(p =>
                !p.IsReadOnly &&
                p.IsExternalToProjectRoot &&
                !string.IsNullOrWhiteSpace(p.ResolvedFullPath));
            extraWorktreeCount = externalEditableLocalCount + (mountedHubPackageCount > 0 ? 1 : 0);

            return bundlesChanged || settingsChanged || debugChanged || tasksChanged || roslynSolutionPinChanged || hubChanged || externalWorktreesChanged;
        }

        internal static bool SyncRoslynDefaultSolutionSetting(string worktreeRoot, string defaultSolutionValue)
        {
            if (string.IsNullOrWhiteSpace(worktreeRoot) || string.IsNullOrWhiteSpace(defaultSolutionValue))
            {
                return false;
            }

            try
            {
                string vscodeDir = Path.Combine(worktreeRoot, ".vscode");
                Directory.CreateDirectory(vscodeDir);
                string vscodeSettingsPath = Path.Combine(vscodeDir, "settings.json");
                Dictionary<string, object> vsSettings = MonocleWorkspaceSync.LoadExistingJsonObject(vscodeSettingsPath);
                vsSettings["dotnet.defaultSolution"] = defaultSolutionValue;
                if (!string.Equals(defaultSolutionValue, "disable", StringComparison.OrdinalIgnoreCase) &&
                    !vsSettings.ContainsKey("dotnet.enableWorkspaceBasedDevelopment"))
                {
                    vsSettings["dotnet.enableWorkspaceBasedDevelopment"] = false;
                }
                return MonocleWorkspaceSync.WriteTextIfChanged(
                    vscodeSettingsPath,
                    MonocleWorkspaceSync.MiniJson.Serialize(vsSettings, pretty: true) + "\n");
            }
            catch
            {
                return false;
            }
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

            // Protect cached & shared-worktree UPM packages in Zed via native `read_only_files` (matching VS Code's `files.readonlyInclude`)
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
                    "**/[UPM] 🔒 */**",
                    "**/Library/PackageCache/**",
                    "**/Resources/PackageManager/BuiltInPackages/**"
                })
                {
                    if (existingReadOnly.Add(roPattern))
                    {
                        int ellipsisIdx = readOnlyFiles.FindIndex(x => x is string s && s == "...");
                        if (ellipsisIdx >= 0) readOnlyFiles.Insert(ellipsisIdx, roPattern);
                        else readOnlyFiles.Add(roPattern);
                    }
                }

                if (context.MountedPackages != null)
                {
                    foreach (MonocleMountedPackage pkg in context.MountedPackages)
                    {
                        if (pkg == null || !pkg.IsSharedAcrossWorktrees || string.IsNullOrWhiteSpace(pkg.WorkspaceRelativePath))
                        {
                            continue;
                        }

                        string sharedGlob = $"{pkg.WorkspaceRelativePath.TrimEnd('/')}/**";
                        if (pkg.IsReadOnly)
                        {
                            if (existingReadOnly.Add(sharedGlob))
                            {
                                int ellipsisIdx = readOnlyFiles.FindIndex(x => x is string s && s == "...");
                                if (ellipsisIdx >= 0) readOnlyFiles.Insert(ellipsisIdx, sharedGlob);
                                else readOnlyFiles.Add(sharedGlob);
                            }
                        }
                        else if (existingReadOnly.Remove(sharedGlob))
                        {
                            readOnlyFiles.RemoveAll(x => x is string s && string.Equals(s, sharedGlob, StringComparison.Ordinal));
                        }
                    }
                }

                if (existingReadOnly.Add("..."))
                {
                    readOnlyFiles.Add("...");
                }
            }

            // 2. Associate Unity .asmdef / .asmref files with Zed's built-in JSON grammar & json-language-server
            EnsureZedJsonFileTypes(settingsRoot);

            // 3. Ensure languages.CSharp (and languages.JSON when monocle-unity extension is installed) configure language_servers
            bool zedExtensionInstalled = MonocleWorkspaceSync.IsMonocleZedExtensionInstalled(out _);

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

            ConfigureLanguageServerList(
                csharpLang,
                primaryServer: "roslyn",
                includeMonocleLsp: zedExtensionInstalled,
                disabledCompetingServers: new[] { "omnisharp", "csharp-ls" });

            if (zedExtensionInstalled)
            {
                EnsureInlayHintsEnabled(csharpLang);

                if (!languages.TryGetValue("JSON", out object jsonLangObj) ||
                    jsonLangObj is not Dictionary<string, object> jsonLang)
                {
                    jsonLang = new Dictionary<string, object>();
                    languages["JSON"] = jsonLang;
                }

                ConfigureLanguageServerList(
                    jsonLang,
                    primaryServer: "json-language-server",
                    includeMonocleLsp: true);
                EnsureInlayHintsEnabled(jsonLang);
            }
            else if (languages.TryGetValue("JSON", out object existingJsonObj) &&
                     existingJsonObj is Dictionary<string, object> existingJsonLang)
            {
                RemoveLanguageServerFromList(existingJsonLang, MonocleZedLspId);
            }

            // 4. Configure lsp.roslyn, lsp.json-language-server schemas & optional lsp.monocle-unity-lsp
            if (!settingsRoot.TryGetValue("lsp", out object lspObj) ||
                lspObj is not Dictionary<string, object> lsp)
            {
                lsp = new Dictionary<string, object>();
                settingsRoot["lsp"] = lsp;
            }

            ConfigureZedJsonSchemas(lsp);

            if (zedExtensionInstalled)
            {
                if (!lsp.TryGetValue(MonocleZedLspId, out object mLspObj) ||
                    mLspObj is not Dictionary<string, object> monocleLsp)
                {
                    monocleLsp = new Dictionary<string, object>();
                    lsp[MonocleZedLspId] = monocleLsp;
                }

                if (!monocleLsp.TryGetValue("initialization_options", out object mInitObj) ||
                    mInitObj is not Dictionary<string, object> mInitOpts)
                {
                    mInitOpts = new Dictionary<string, object>();
                    monocleLsp["initialization_options"] = mInitOpts;
                }

                mInitOpts["unityProjectRoot"] = ".";
            }
            else
            {
                lsp.Remove(MonocleZedLspId);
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

            string desiredAnalyzerScope = context.StyleGuideActive
                ? "fullSolution"
                : (context.EnableUnityRoslynAnalyzers ? "openFiles" : "none");

            if (!roslynSettings.TryGetValue("csharp|background_analysis", out object bgObj) ||
                bgObj is not Dictionary<string, object> bgAnalysis)
            {
                bgAnalysis = new Dictionary<string, object>();
                roslynSettings["csharp|background_analysis"] = bgAnalysis;
            }

            bgAnalysis["dotnet_analyzer_diagnostics_scope"] = desiredAnalyzerScope;
            if (!bgAnalysis.ContainsKey("dotnet_compiler_diagnostics_scope"))
            {
                bgAnalysis["dotnet_compiler_diagnostics_scope"] = "fullSolution";
            }

            if (!roslynSettings.ContainsKey("csharp|completion"))
            {
                roslynSettings["csharp|completion"] = new Dictionary<string, object>
                {
                    ["dotnet_show_completion_items_from_unimported_namespaces"] = true
                };
            }

            // Disable .NET 10+ FileBasedProgramsProjectSystem (`dotnet run app.cs` virtual console-app mode) so
            // Unity scripts opened during solution startup, behind inactive defineConstraints, or via read-only
            // UPM package symlinks never report false missing-UnityEngine / 'MonoBehaviour' errors or trigger NuGet restores.
            foreach (string projectsKey in new[] { "csharp|projects", "projects" })
            {
                if (!roslynSettings.TryGetValue(projectsKey, out object projObj) ||
                    projObj is not Dictionary<string, object> projSettings)
                {
                    projSettings = new Dictionary<string, object>();
                    roslynSettings[projectsKey] = projSettings;
                }

                if (!projSettings.ContainsKey("dotnet_enable_file_based_programs"))
                {
                    projSettings["dotnet_enable_file_based_programs"] = false;
                }

                if (!projSettings.ContainsKey("dotnet_enable_file_based_programs_when_ambiguous"))
                {
                    projSettings["dotnet_enable_file_based_programs_when_ambiguous"] = false;
                }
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

        internal static List<object> MergeMonocleZedTasks(
            List<object> existingTasks,
            string mcpEntryRelativePath,
            string targetUnityProjectRoot = null)
        {
            string mcpRel = string.IsNullOrWhiteSpace(mcpEntryRelativePath)
                ? "Library/Monocle/mcp/monocle-mcp.js"
                : mcpEntryRelativePath;

            string normUnityRoot = !string.IsNullOrWhiteSpace(targetUnityProjectRoot)
                ? MonocleWorkspaceSync.NormalizePath(targetUnityProjectRoot)
                : null;
            string effectiveMcpScript = !string.IsNullOrEmpty(normUnityRoot)
                ? MonocleWorkspaceSync.NormalizePath(Path.Combine(normUnityRoot, mcpRel))
                : mcpRel;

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

            // IMPORTANT: Zed executes task `command` + `args` through the user's interactive shell (e.g. `/bin/zsh -i -c`),
            // which strips unescaped double-quotes from inline JSON strings and glob-expands `[UPM]` / `(...)` in `$ZED_FILE`.
            // Always pass pure shell-safe CLI flags (`--test-mode`, `--from-zed-cursor`, `--from-zed-file`, `--action`, etc.)
            // so `monocle-mcp.js` reads `ZED_FILE`, `ZED_SYMBOL`, and `ZED_ROW` directly from `process.env` without shell corruption!
            var managedTasks = new List<object>
            {
                BuildMcpZedTask(
                    $"{ManagedTaskPrefix}Run Unity Test Under Cursor",
                    effectiveMcpScript,
                    "unity_run_tests",
                    extraFlags: new[] { "--from-zed-cursor", "--format", "human" },
                    reveal: "always",
                    tags: new[] { "unity-test", "csharp-unity-test" },
                    explicitUnityProjectRoot: normUnityRoot),
                BuildMcpZedTask(
                    $"{ManagedTaskPrefix}Run Unity Tests in Current Script",
                    effectiveMcpScript,
                    "unity_run_tests",
                    extraFlags: new[] { "--from-zed-file", "--format", "human" },
                    reveal: "always",
                    explicitUnityProjectRoot: normUnityRoot),
                BuildMcpZedTask(
                    $"{ManagedTaskPrefix}Run Unity EditMode Tests",
                    effectiveMcpScript,
                    "unity_run_tests",
                    extraFlags: new[] { "--test-mode", "EditMode", "--format", "human" },
                    reveal: "always",
                    explicitUnityProjectRoot: normUnityRoot),
                BuildMcpZedTask(
                    $"{ManagedTaskPrefix}Run Unity PlayMode Tests",
                    effectiveMcpScript,
                    "unity_run_tests",
                    extraFlags: new[] { "--test-mode", "PlayMode", "--format", "human" },
                    reveal: "always",
                    explicitUnityProjectRoot: normUnityRoot),
                BuildMcpZedTask(
                    $"{ManagedTaskPrefix}Unity: Play / Stop",
                    effectiveMcpScript,
                    "unity_set_play_mode",
                    extraFlags: new[] { "--action", "togglePlay", "--format", "human" },
                    reveal: "never",
                    explicitUnityProjectRoot: normUnityRoot),
                BuildMcpZedTask(
                    $"{ManagedTaskPrefix}Unity: Pause / Unpause",
                    effectiveMcpScript,
                    "unity_set_play_mode",
                    extraFlags: new[] { "--action", "togglePause", "--format", "human" },
                    reveal: "never",
                    explicitUnityProjectRoot: normUnityRoot),
                BuildMcpZedTask(
                    $"{ManagedTaskPrefix}Unity: Step Single Frame",
                    effectiveMcpScript,
                    "unity_set_play_mode",
                    extraFlags: new[] { "--action", "step", "--format", "human" },
                    reveal: "never",
                    explicitUnityProjectRoot: normUnityRoot),
                BuildMcpZedTask(
                    $"{ManagedTaskPrefix}Refresh & Compile Unity Editor",
                    effectiveMcpScript,
                    "unity_refresh_and_compile",
                    extraFlags: new[] { "--format", "human" },
                    reveal: "always",
                    explicitUnityProjectRoot: normUnityRoot),
                BuildMcpZedTask(
                    $"{ManagedTaskPrefix}Show Unity Console Errors & Warnings",
                    effectiveMcpScript,
                    "unity_get_console_logs",
                    extraFlags: new[] { "--level", "warning", "--limit", "80", "--format", "human" },
                    reveal: "always",
                    explicitUnityProjectRoot: normUnityRoot),
                BuildMcpZedTask(
                    $"{ManagedTaskPrefix}Find Scene & Prefab YAML Usages (Current Script)",
                    effectiveMcpScript,
                    "unity_find_yaml_usages",
                    extraFlags: new[] { "--from-zed-file", "--format", "human" },
                    reveal: "always",
                    explicitUnityProjectRoot: normUnityRoot),
                BuildMcpZedTask(
                    $"{ManagedTaskPrefix}List UPM Packages & Dependency Tree",
                    effectiveMcpScript,
                    "unity_list_upm_packages",
                    extraFlags: new[] { "--filter", "all" },
                    reveal: "always",
                    explicitUnityProjectRoot: normUnityRoot),
                BuildMcpZedTask(
                    $"{ManagedTaskPrefix}Inspect .asmdef Assembly Graph",
                    effectiveMcpScript,
                    "unity_inspect_assemblies",
                    extraFlags: null,
                    reveal: "always",
                    explicitUnityProjectRoot: normUnityRoot),
                BuildMcpZedTask(
                    $"{ManagedTaskPrefix}Verify Unity Style Guide & .meta Pairing",
                    effectiveMcpScript,
                    "unity_verify_style",
                    extraFlags: null,
                    reveal: "always",
                    explicitUnityProjectRoot: normUnityRoot),
                BuildCliFlagsZedTask(
                    $"{ManagedTaskPrefix}Worktrees: Install unity-worktree-cow Skill",
                    effectiveMcpScript,
                    new[] { "--worktree-install-skill", "--format", "human" },
                    reveal: "always",
                    explicitUnityProjectRoot: normUnityRoot),
                BuildCliFlagsZedTask(
                    $"{ManagedTaskPrefix}Worktrees: Create CoW Worktree (uwt new)",
                    effectiveMcpScript,
                    new[] { "--worktree-create", "--format", "human" },
                    reveal: "always",
                    explicitUnityProjectRoot: normUnityRoot),
                BuildCliFlagsZedTask(
                    $"{ManagedTaskPrefix}Worktrees: Switch / Open Worktree",
                    effectiveMcpScript,
                    new[] { "--worktree-open", "--format", "human" },
                    reveal: "always",
                    explicitUnityProjectRoot: normUnityRoot),
                BuildCliFlagsZedTask(
                    $"{ManagedTaskPrefix}Worktrees: Remove CoW Worktree (uwt remove)",
                    effectiveMcpScript,
                    new[] { "--worktree-remove", "--format", "human" },
                    reveal: "always",
                    explicitUnityProjectRoot: normUnityRoot),
                BuildCliFlagsZedTask(
                    $"{ManagedTaskPrefix}Worktrees: List Active Git & CoW Worktrees",
                    effectiveMcpScript,
                    new[] { "--worktree-list", "--format", "human" },
                    reveal: "always",
                    explicitUnityProjectRoot: normUnityRoot),
                BuildCliFlagsZedTask(
                    $"{ManagedTaskPrefix}Worktrees: Diagnose CoW & uwt Status (UWT001-004)",
                    effectiveMcpScript,
                    new[] { "--worktree-doctor", "--format", "human" },
                    reveal: "always",
                    explicitUnityProjectRoot: normUnityRoot),
                BuildCliFlagsZedTask(
                    $"{ManagedTaskPrefix}Worktrees: Refresh Golden Snapshot (uwt seed)",
                    effectiveMcpScript,
                    new[] { "--worktree-seed", "--format", "human" },
                    reveal: "always",
                    explicitUnityProjectRoot: normUnityRoot),
                BuildCliFlagsZedTask(
                    $"{ManagedTaskPrefix}Worktrees: Sanitize Current Worktree (--worktree-init)",
                    effectiveMcpScript,
                    new[] { "--worktree-init" },
                    reveal: "always",
                    explicitUnityProjectRoot: normUnityRoot)
            };

            var combined = new List<object>(preservedUserTasks.Count + managedTasks.Count);
            combined.AddRange(preservedUserTasks);
            combined.AddRange(managedTasks);
            return combined;
        }

        private static Dictionary<string, object> BuildMcpZedTask(
            string label,
            string mcpScriptPath,
            string toolName,
            string[] extraFlags,
            string reveal,
            string[] tags = null,
            string explicitUnityProjectRoot = null)
        {
            var args = new List<object>
            {
                mcpScriptPath
            };

            if (!string.IsNullOrEmpty(explicitUnityProjectRoot))
            {
                args.Add("--project-path");
                args.Add(explicitUnityProjectRoot);
            }

            args.Add("--tool");
            args.Add(toolName);

            if (extraFlags != null)
            {
                foreach (string flag in extraFlags)
                {
                    if (!string.IsNullOrEmpty(flag))
                    {
                        args.Add(flag);
                    }
                }
            }

            var task = new Dictionary<string, object>
            {
                ["label"] = label,
                ["command"] = "node",
                ["args"] = args,
                ["cwd"] = !string.IsNullOrEmpty(explicitUnityProjectRoot) ? explicitUnityProjectRoot : "$ZED_WORKTREE_ROOT",
                ["reveal"] = reveal
            };

            if (tags != null && tags.Length > 0)
            {
                task["tags"] = tags.Cast<object>().ToList();
            }

            return task;
        }

        private static Dictionary<string, object> BuildCliFlagsZedTask(
            string label,
            string mcpScriptPath,
            string[] cliFlags,
            string reveal,
            string explicitUnityProjectRoot = null)
        {
            var args = new List<object>
            {
                mcpScriptPath
            };

            if (!string.IsNullOrEmpty(explicitUnityProjectRoot))
            {
                args.Add("--project-path");
                args.Add(explicitUnityProjectRoot);
            }

            if (cliFlags != null)
            {
                foreach (string flag in cliFlags)
                {
                    if (!string.IsNullOrEmpty(flag))
                    {
                        args.Add(flag);
                    }
                }
            }

            return new Dictionary<string, object>
            {
                ["label"] = label,
                ["command"] = "node",
                ["args"] = args,
                ["cwd"] = !string.IsNullOrEmpty(explicitUnityProjectRoot) ? explicitUnityProjectRoot : "$ZED_WORKTREE_ROOT",
                ["reveal"] = reveal
            };
        }

        private static void EnsureZedJsonFileTypes(Dictionary<string, object> settingsRoot)
        {
            if (!settingsRoot.TryGetValue("file_types", out object ftObj) ||
                ftObj is not Dictionary<string, object> fileTypes)
            {
                fileTypes = new Dictionary<string, object>();
                settingsRoot["file_types"] = fileTypes;
            }

            if (!fileTypes.TryGetValue("JSON", out object jsonPatternsObj) ||
                jsonPatternsObj is not List<object> jsonPatterns)
            {
                jsonPatterns = new List<object>();
                fileTypes["JSON"] = jsonPatterns;
            }

            var existing = new HashSet<string>(jsonPatterns.OfType<string>(), StringComparer.OrdinalIgnoreCase);
            foreach (string pattern in new[] { "*.asmdef", "*.asmref" })
            {
                if (existing.Add(pattern))
                {
                    jsonPatterns.Add(pattern);
                }
            }
        }

        private static void ConfigureLanguageServerList(
            Dictionary<string, object> langBlock,
            string primaryServer,
            bool includeMonocleLsp,
            string[] disabledCompetingServers = null)
        {
            if (!langBlock.TryGetValue("language_servers", out object lsObj) ||
                lsObj is not List<object> servers)
            {
                servers = new List<object> { primaryServer, "..." };
                langBlock["language_servers"] = servers;
            }

            if (includeMonocleLsp)
            {
                if (!servers.OfType<string>().Any(s => string.Equals(s, MonocleZedLspId, StringComparison.Ordinal)))
                {
                    int insertIdx = servers.FindIndex(x =>
                        x is string s && (s == "..." || s.StartsWith("!", StringComparison.Ordinal)));
                    if (insertIdx >= 0)
                    {
                        servers.Insert(insertIdx, MonocleZedLspId);
                    }
                    else
                    {
                        servers.Add(MonocleZedLspId);
                    }
                }
            }
            else
            {
                servers.RemoveAll(x => x is string s && string.Equals(s, MonocleZedLspId, StringComparison.Ordinal));
            }

            // Zed's C# extension registers `roslyn`, `omnisharp`, and `csharp-ls` under `CSharp`; without explicit
            // `!omnisharp` and `!csharp-ls` exclusions, `"..."` spawns `OmniSharp -lsp` in parallel with `roslyn`,
            // which ignores `.slnx` solutions, crawls `Library/PackageCache` `.csproj` files, and floods Zed with false errors.
            if (disabledCompetingServers != null &&
                disabledCompetingServers.Length > 0 &&
                servers.OfType<string>().Any(s => string.Equals(s, primaryServer, StringComparison.Ordinal)))
            {
                foreach (string competing in disabledCompetingServers)
                {
                    if (string.IsNullOrEmpty(competing)) continue;

                    // Respect user opt-in if they explicitly listed the competing server positively
                    if (servers.OfType<string>().Any(s => string.Equals(s, competing, StringComparison.Ordinal)))
                    {
                        continue;
                    }

                    string negated = "!" + competing;
                    if (!servers.OfType<string>().Any(s => string.Equals(s, negated, StringComparison.Ordinal)))
                    {
                        int ellipsisIdx = servers.FindIndex(x => x is string s && s == "...");
                        if (ellipsisIdx >= 0)
                        {
                            servers.Insert(ellipsisIdx, negated);
                        }
                        else
                        {
                            servers.Add(negated);
                        }
                    }
                }
            }
        }

        private static void RemoveLanguageServerFromList(Dictionary<string, object> langBlock, string serverId)
        {
            if (langBlock.TryGetValue("language_servers", out object lsObj) && lsObj is List<object> servers)
            {
                servers.RemoveAll(x => x is string s && string.Equals(s, serverId, StringComparison.Ordinal));
            }
        }

        private static void EnsureInlayHintsEnabled(Dictionary<string, object> langBlock)
        {
            if (!langBlock.ContainsKey("inlay_hints"))
            {
                langBlock["inlay_hints"] = new Dictionary<string, object>
                {
                    ["enabled"] = true
                };
            }
        }

        private static void ConfigureZedJsonSchemas(Dictionary<string, object> lsp)
        {
            if (!lsp.TryGetValue("json-language-server", out object jlsObj) ||
                jlsObj is not Dictionary<string, object> jsonLsp)
            {
                jsonLsp = new Dictionary<string, object>();
                lsp["json-language-server"] = jsonLsp;
            }

            if (!jsonLsp.TryGetValue("settings", out object settingsObj) ||
                settingsObj is not Dictionary<string, object> jlsSettings)
            {
                jlsSettings = new Dictionary<string, object>();
                jsonLsp["settings"] = jlsSettings;
            }

            if (!jlsSettings.TryGetValue("json", out object jsonBlockObj) ||
                jsonBlockObj is not Dictionary<string, object> jsonBlock)
            {
                jsonBlock = new Dictionary<string, object>();
                jlsSettings["json"] = jsonBlock;
            }

            if (!jsonBlock.TryGetValue("schemas", out object schemasObj) ||
                schemasObj is not List<object> schemas)
            {
                schemas = new List<object>();
                jsonBlock["schemas"] = schemas;
            }

            var managedUrls = new HashSet<string>(ManagedJsonSchemas.Select(m => m.schemaUrl), StringComparer.Ordinal);
            var managedMatches = new HashSet<string>(ManagedJsonSchemas.Select(m => m.fileMatch), StringComparer.Ordinal);

            // Preserve custom user schemas while updating Monocle-managed entries cleanly
            schemas.RemoveAll(item =>
            {
                if (item is not Dictionary<string, object> entry) return false;
                if (entry.TryGetValue("url", out object uObj) && uObj is string uStr && managedUrls.Contains(uStr))
                {
                    return true;
                }
                if (entry.TryGetValue("fileMatch", out object fmObj) && fmObj is List<object> fmList &&
                    fmList.OfType<string>().All(s => managedMatches.Contains(s)) && fmList.Count > 0)
                {
                    return true;
                }
                return false;
            });

            foreach (var (fileMatch, schemaUrl) in ManagedJsonSchemas)
            {
                schemas.Add(new Dictionary<string, object>
                {
                    ["fileMatch"] = new List<object> { fileMatch },
                    ["url"] = schemaUrl
                });
            }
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
            List<MonocleMountedPackage> mounted = LoadMountedPackagesFromIndex(projectRoot, out _);
            return mounted
                .Where(p => !p.IsReadOnly && p.IsExternalToProjectRoot)
                .Select(p => p.ResolvedFullPath)
                .ToList();
        }

        internal static List<string> ResolveZedExtraWorktreeRoots(string projectRoot)
        {
            var roots = new List<string>();
            if (string.IsNullOrWhiteSpace(projectRoot)) return roots;

            List<MonocleMountedPackage> mounted = LoadMountedPackagesFromIndex(
                projectRoot,
                out MonocleWorkspaceSync.SyncConfig config);

            foreach (MonocleMountedPackage pkg in mounted)
            {
                if (!pkg.IsReadOnly && pkg.IsExternalToProjectRoot)
                {
                    roots.Add(pkg.ResolvedFullPath);
                }
            }

            SyncZedUpmPackagesHub(
                projectRoot,
                mounted,
                config.enforceReadOnlyPackages,
                out string hubDir,
                out int hubPackageCount);

            SyncExternalEditableWorktreeZedFiles(
                projectRoot,
                mounted,
                "Library/Monocle/mcp/monocle-mcp.js");

            if (hubPackageCount > 0 && !string.IsNullOrEmpty(hubDir) && Directory.Exists(hubDir))
            {
                roots.Add(hubDir);
            }

            return roots;
        }

        internal static List<MonocleMountedPackage> LoadMountedPackagesFromIndex(
            string projectRoot,
            out MonocleWorkspaceSync.SyncConfig config)
        {
            var mounted = new List<MonocleMountedPackage>();
            if (string.IsNullOrWhiteSpace(projectRoot))
            {
                config = MonocleWorkspaceSync.EnsureConfigDefaults(new MonocleWorkspaceSync.SyncConfig());
                return mounted;
            }

            string normRoot = MonocleWorkspaceSync.NormalizePath(projectRoot);
            config = MonocleWorkspaceSync.LoadOrCreateConfig(normRoot, createIfMissing: false);
            string upmIndexPath = Path.Combine(normRoot, MonocleWorkspaceSync.UpmIndexRelativePath);
            if (!File.Exists(upmIndexPath)) return mounted;

            try
            {
                Dictionary<string, object> root = MonocleWorkspaceSync.LoadExistingJsonObject(upmIndexPath, backupOnParseError: false);
                if (!root.TryGetValue("packages", out object pkgsObj) || pkgsObj is not List<object> pkgs)
                {
                    return mounted;
                }

                var seenPaths = new HashSet<string>(MonocleWorkspaceSync.PathStringComparer) { normRoot };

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

                    string normPkg = MonocleWorkspaceSync.NormalizePath(resolvedPath);
                    if (!seenPaths.Add(normPkg)) continue;

                    bool isReadOnly = pkg.TryGetValue("isReadOnly", out object roObj) && roObj is bool rob && rob;
                    bool isSharedAcrossWorktrees =
                        pkg.TryGetValue("sharedAcrossWorktrees", out object swObj) && swObj is bool swb && swb;
                    bool isSharedWorktreeReadOnly = isSharedAcrossWorktrees && isReadOnly;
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
                        (isSharedWorktreeReadOnly ||
                         (config.includeReadOnlyPackages &&
                          (isDirect || config.includeTransitivePackages) &&
                          (!isModule || config.includeUnityModules)));

                    if (!shouldMountEditable && !shouldMountReadOnly) continue;

                    string displayName = pkg.TryGetValue("displayName", out object dObj) &&
                                         dObj is string ds &&
                                         !string.IsNullOrWhiteSpace(ds)
                        ? ds
                        : name;
                    string relPath = MonocleWorkspaceSync.ToWorkspaceRelativePath(normRoot, normPkg);
                    bool isExternal = !MonocleWorkspaceSync.IsSubPathOf(normPkg, normRoot);

                    mounted.Add(new MonocleMountedPackage(
                        name,
                        displayName,
                        normPkg,
                        relPath,
                        isReadOnly,
                        isDirect,
                        isExternal,
                        isSharedAcrossWorktrees));
                }

                mounted.Sort((a, b) =>
                {
                    if (a.IsReadOnly != b.IsReadOnly) return a.IsReadOnly ? 1 : -1;
                    if (a.IsDirectDependency != b.IsDirectDependency) return a.IsDirectDependency ? -1 : 1;
                    int cmp = string.Compare(a.DisplayName, b.DisplayName, StringComparison.OrdinalIgnoreCase);
                    return cmp != 0 ? cmp : string.Compare(a.Name, b.Name, StringComparison.OrdinalIgnoreCase);
                });
            }
            catch
            {
                // Best-effort index read
            }

            return mounted;
        }

        internal static string FormatUpmHubEntryName(
            string packageName,
            string displayName,
            bool isReadOnly,
            HashSet<string> usedEntryNames = null,
            bool isSharedAcrossWorktrees = false)
        {
            string prefix = isReadOnly ? ManagedReadOnlyUpmPrefix : ManagedUpmPrefix;
            string sharedSuffix = isSharedAcrossWorktrees && isReadOnly ? " [SHARED-WT 🔒]" : string.Empty;
            string safeId = MonocleWorkspaceSync.SanitizeSinglePathSegment(packageName, maxLength: 96);
            string rawDisplay = !string.IsNullOrWhiteSpace(displayName) ? displayName : packageName;
            string safeDisplay = MonocleWorkspaceSync.SanitizeSinglePathSegment(rawDisplay, maxLength: 64);

            string candidate = string.Equals(safeDisplay, safeId, StringComparison.OrdinalIgnoreCase)
                ? $"{prefix}{safeId}{sharedSuffix}"
                : $"{prefix}{safeDisplay} ({safeId}){sharedSuffix}";

            if (usedEntryNames != null && !usedEntryNames.Add(candidate))
            {
                candidate = $"{prefix}{safeDisplay} [{safeId}]{sharedSuffix}";
                usedEntryNames.Add(candidate);
            }

            return candidate;
        }

        internal static bool SyncZedUpmPackagesHub(
            string projectRoot,
            IReadOnlyList<MonocleMountedPackage> mountedPackages,
            bool enforceReadOnlyPackages,
            out string hubDir,
            out int mountedHubPackageCount)
        {
            hubDir = string.Empty;
            mountedHubPackageCount = 0;
            if (string.IsNullOrWhiteSpace(projectRoot)) return false;

            string slotDir = MonocleWorkspaceSync.GetZedWorkspaceSlotDirectory(projectRoot);
            hubDir = MonocleWorkspaceSync.GetZedUpmPackagesHubDirectory(projectRoot);
            string manifestPath = Path.Combine(slotDir, "hub-manifest.json");

            var desiredLinks = new List<(string entryName, string targetDir)>();
            var desiredMap = new Dictionary<string, string>(MonocleWorkspaceSync.PathStringComparer);
            var usedNames = new HashSet<string>(MonocleWorkspaceSync.PathStringComparer);

            if (mountedPackages != null)
            {
                foreach (MonocleMountedPackage pkg in mountedPackages)
                {
                    if (pkg == null || string.IsNullOrWhiteSpace(pkg.ResolvedFullPath)) continue;
                    if (!Directory.Exists(pkg.ResolvedFullPath)) continue;

                    string normTarget = MonocleWorkspaceSync.NormalizePath(pkg.ResolvedFullPath);
                    string entryName = FormatUpmHubEntryName(
                        pkg.Name,
                        pkg.DisplayName,
                        pkg.IsReadOnly,
                        usedNames,
                        pkg.IsSharedAcrossWorktrees);
                    desiredLinks.Add((entryName, normTarget));
                    desiredMap[entryName] = normTarget;
                }
            }

            if (desiredLinks.Count == 0)
            {
                bool pruned = false;
                if (Directory.Exists(hubDir))
                {
                    pruned = PruneStaleHubLinks(hubDir, desiredMap);
                }

                bool manifestCleared = false;
                if (File.Exists(manifestPath))
                {
                    var emptyManifest = new Dictionary<string, object>
                    {
                        ["schemaVersion"] = 1L,
                        ["projectRoot"] = MonocleWorkspaceSync.NormalizePath(projectRoot),
                        ["entries"] = new Dictionary<string, object>()
                    };
                    manifestCleared = MonocleWorkspaceSync.WriteTextIfChanged(
                        manifestPath,
                        MonocleWorkspaceSync.MiniJson.Serialize(emptyManifest, pretty: true) + "\n");
                }

                return pruned || manifestCleared;
            }

            Directory.CreateDirectory(hubDir);

            // 1. Sync worktree-local `.zed/settings.json` + `.zed/monocle-project.json` inside `UPM Packages`
            //    so Zed applies `.meta` exclusions, `.asmdef` JSON highlighting, `read_only_files` locks, and links
            //    `monocle-unity-lsp` back to the owning Unity project root.
            string normProjectRoot = MonocleWorkspaceSync.NormalizePath(projectRoot);
            string hubZedDir = Path.Combine(hubDir, ".zed");
            Directory.CreateDirectory(hubZedDir);
            string hubSettingsPath = Path.Combine(hubZedDir, "settings.json");
            bool zedExtInstalled = MonocleWorkspaceSync.IsMonocleZedExtensionInstalled(out _);
            Dictionary<string, object> hubSettings = BuildZedUpmHubSettingsObject(enforceReadOnlyPackages, zedExtInstalled);
            bool hubSettingsChanged = MonocleWorkspaceSync.WriteTextIfChanged(
                hubSettingsPath,
                MonocleWorkspaceSync.MiniJson.Serialize(hubSettings, pretty: true) + "\n");

            string hubProjectMarkerPath = Path.Combine(hubZedDir, "monocle-project.json");
            var hubMarkerObj = new Dictionary<string, object>
            {
                ["projectRoot"] = normProjectRoot
            };
            bool hubMarkerChanged = MonocleWorkspaceSync.WriteTextIfChanged(
                hubProjectMarkerPath,
                MonocleWorkspaceSync.MiniJson.Serialize(hubMarkerObj, pretty: true) + "\n");

            string hubTasksPath = Path.Combine(hubZedDir, "tasks.json");
            List<object> existingHubTasks = MonocleWorkspaceSync.LoadExistingJsonArray(hubTasksPath);
            List<object> mergedHubTasks = MergeMonocleZedTasks(existingHubTasks, "Library/Monocle/mcp/monocle-mcp.js", normProjectRoot);
            bool hubTasksChanged = MonocleWorkspaceSync.WriteTextIfChanged(
                hubTasksPath,
                MonocleWorkspaceSync.MiniJson.Serialize(mergedHubTasks, pretty: true) + "\n");

            // Disable Roslyn `--autoLoadProjects` project scanning inside the `UPM Packages` worktree so
            // `Microsoft.CodeAnalysis.LanguageServer` never crawls symlinked third-party UPM packages for stray `.csproj` files.
            bool hubRoslynPinChanged = SyncRoslynDefaultSolutionSetting(hubDir, "disable");

            // 2. Remove stale package symlinks/junctions safely without touching target directories
            bool prunedAny = PruneStaleHubLinks(hubDir, desiredMap);

            // 3. Create or update directory symlinks (POSIX) / junctions (Windows)
            Dictionary<string, string> previousManifestMap = LoadHubManifestEntries(manifestPath);
            bool linksChanged = EnsureHubDirectoryLinks(hubDir, desiredLinks, previousManifestMap, out int activeCount);
            mountedHubPackageCount = activeCount;

            // 4. Persist hub-manifest.json in the parent slot folder (outside `UPM Packages/` so it never clutters Zed's file tree)
            var entriesObj = new Dictionary<string, object>();
            foreach (var (entryName, targetDir) in desiredLinks)
            {
                entriesObj[entryName] = targetDir;
            }
            var manifestObj = new Dictionary<string, object>
            {
                ["schemaVersion"] = 1L,
                ["projectRoot"] = MonocleWorkspaceSync.NormalizePath(projectRoot),
                ["entries"] = entriesObj
            };
            bool manifestChanged = MonocleWorkspaceSync.WriteTextIfChanged(
                manifestPath,
                MonocleWorkspaceSync.MiniJson.Serialize(manifestObj, pretty: true) + "\n");

            return hubSettingsChanged || hubMarkerChanged || hubTasksChanged || hubRoslynPinChanged || prunedAny || linksChanged || manifestChanged;
        }

        private static Dictionary<string, object> BuildZedUpmHubSettingsObject(
            bool enforceReadOnlyPackages,
            bool zedExtensionInstalled = false)
        {
            var exclusions = new List<object>(BaseFileScanExclusions.Length + 2);
            foreach (string pattern in BaseFileScanExclusions)
            {
                exclusions.Add(pattern);
            }
            exclusions.Add("**/.vscode/**");
            exclusions.Add("...");

            var csharpServers = zedExtensionInstalled
                ? new List<object> { "roslyn", MonocleZedLspId, "!omnisharp", "!csharp-ls", "..." }
                : new List<object> { "roslyn", "!omnisharp", "!csharp-ls", "..." };

            var root = new Dictionary<string, object>
            {
                ["file_scan_exclusions"] = exclusions,
                ["file_types"] = new Dictionary<string, object>
                {
                    ["JSON"] = new List<object> { "*.asmdef", "*.asmref" }
                },
                ["languages"] = new Dictionary<string, object>
                {
                    ["CSharp"] = new Dictionary<string, object>
                    {
                        ["language_servers"] = csharpServers
                    }
                },
                ["project_panel"] = new Dictionary<string, object>
                {
                    ["hide_gitignore"] = false
                }
            };

            if (enforceReadOnlyPackages)
            {
                root["read_only_files"] = new List<object>
                {
                    "**/[UPM] 🔒 */**",
                    "**/Library/PackageCache/**",
                    "**/Resources/PackageManager/BuiltInPackages/**",
                    "..."
                };
            }

            return root;
        }

        private static Dictionary<string, string> LoadHubManifestEntries(string manifestPath)
        {
            var map = new Dictionary<string, string>(MonocleWorkspaceSync.PathStringComparer);
            if (!File.Exists(manifestPath)) return map;

            try
            {
                Dictionary<string, object> root = MonocleWorkspaceSync.LoadExistingJsonObject(manifestPath, backupOnParseError: false);
                if (root.TryGetValue("entries", out object entriesObj) && entriesObj is Dictionary<string, object> entries)
                {
                    foreach (var kv in entries)
                    {
                        if (kv.Value is string target && !string.IsNullOrEmpty(target))
                        {
                            map[kv.Key] = target;
                        }
                    }
                }
            }
            catch
            {
                // Ignore corrupt manifest
            }

            return map;
        }

        private static bool PruneStaleHubLinks(string hubDir, Dictionary<string, string> desiredMap)
        {
            bool changed = false;
            string[] entries;
            try
            {
                // GetFileSystemEntries uses readdir and includes dangling symlinks whose target package cache folder was removed
                entries = Directory.GetFileSystemEntries(hubDir);
            }
            catch
            {
                return false;
            }

            foreach (string entryPath in entries)
            {
                string leaf = Path.GetFileName(entryPath);
                if (string.IsNullOrEmpty(leaf) ||
                    string.Equals(leaf, ".zed", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(leaf, ".vscode", StringComparison.OrdinalIgnoreCase))
                {
                    continue;
                }

                if (desiredMap.ContainsKey(leaf))
                {
                    continue;
                }

                if (TryRemoveDirectoryLinkOnly(entryPath))
                {
                    changed = true;
                }
            }

            return changed;
        }

        private static bool EnsureHubDirectoryLinks(
            string hubDir,
            List<(string entryName, string targetDir)> desiredLinks,
            Dictionary<string, string> previousManifestMap,
            out int activeLinkCount)
        {
            bool changed = false;
            activeLinkCount = 0;

            if (MonocleWorkspaceSync.IsWindows)
            {
                var pendingWindowsJunctions = new List<(string linkPath, string targetDir)>();
                foreach (var (entryName, targetDir) in desiredLinks)
                {
                    string linkPath = Path.Combine(hubDir, entryName);
                    if (IsWindowsReparsePoint(linkPath) &&
                        previousManifestMap.TryGetValue(entryName, out string prevTarget) &&
                        string.Equals(prevTarget, targetDir, MonocleWorkspaceSync.PathStringComparison) &&
                        Directory.Exists(linkPath))
                    {
                        activeLinkCount++;
                        continue;
                    }

                    TryRemoveDirectoryLinkOnly(linkPath);
                    pendingWindowsJunctions.Add((linkPath, targetDir));
                }

                if (pendingWindowsJunctions.Count > 0)
                {
                    CreateWindowsDirectoryJunctionsBatched(pendingWindowsJunctions);
                    foreach (var (linkPath, _) in pendingWindowsJunctions)
                    {
                        if (Directory.Exists(linkPath))
                        {
                            activeLinkCount++;
                            changed = true;
                        }
                    }
                }

                return changed;
            }

            foreach (var (entryName, targetDir) in desiredLinks)
            {
                string linkPath = Path.Combine(hubDir, entryName);
                if (TryReadPosixSymlinkTarget(linkPath, out string existingTarget))
                {
                    if (string.Equals(existingTarget, targetDir, StringComparison.Ordinal))
                    {
                        activeLinkCount++;
                        continue;
                    }

                    PosixUnlink(ToNullTerminatedUtf8(linkPath));
                }
                else if (File.Exists(linkPath))
                {
                    PosixUnlink(ToNullTerminatedUtf8(linkPath));
                }

                if (TryCreatePosixDirectorySymlink(targetDir, linkPath))
                {
                    activeLinkCount++;
                    changed = true;
                }
            }

            return changed;
        }

        internal static bool TryRemoveDirectoryLinkOnly(string linkPath)
        {
            if (string.IsNullOrWhiteSpace(linkPath)) return false;

            if (MonocleWorkspaceSync.IsWindows)
            {
                try
                {
                    if (!IsWindowsReparsePoint(linkPath)) return false;
                    // Strictly non-recursive: RemoveDirectoryW on an NTFS junction deletes ONLY the reparse point, never target files
                    Directory.Delete(linkPath, recursive: false);
                    return true;
                }
                catch
                {
                    return false;
                }
            }

            // POSIX unlink(2) operates on the dentry without following symlinks and refuses to remove real directories (EISDIR/EPERM)
            if (TryReadPosixSymlinkTarget(linkPath, out _) || File.Exists(linkPath))
            {
                return PosixUnlink(ToNullTerminatedUtf8(linkPath)) == 0;
            }

            return false;
        }

        private static bool IsWindowsReparsePoint(string path)
        {
            try
            {
                FileAttributes attrs = File.GetAttributes(path);
                return (attrs & FileAttributes.ReparsePoint) != 0;
            }
            catch
            {
                return false;
            }
        }

        private static void CreateWindowsDirectoryJunctionsBatched(List<(string linkPath, string targetDir)> junctions)
        {
            const int batchSize = 10;
            for (int i = 0; i < junctions.Count; i += batchSize)
            {
                int count = Math.Min(batchSize, junctions.Count - i);
                var cmdBuilder = new StringBuilder();
                for (int j = 0; j < count; j++)
                {
                    if (j > 0) cmdBuilder.Append(" & ");
                    var (linkPath, targetDir) = junctions[i + j];
                    cmdBuilder.Append("mklink /J \"")
                              .Append(linkPath.Replace("\"", string.Empty))
                              .Append("\" \"")
                              .Append(targetDir.Replace("\"", string.Empty))
                              .Append('"');
                }

                try
                {
                    var psi = new ProcessStartInfo
                    {
                        FileName = "cmd.exe",
                        Arguments = $"/d /s /c \"{cmdBuilder}\"",
                        UseShellExecute = false,
                        CreateNoWindow = true,
                        RedirectStandardOutput = true,
                        RedirectStandardError = true
                    };
                    using Process proc = Process.Start(psi);
                    proc?.WaitForExit(10000);
                }
                catch
                {
                    // Best-effort Windows junction batch creation
                }
            }
        }

        internal static bool TryReadPosixSymlinkTarget(string linkPath, out string target)
        {
            target = null;
            if (MonocleWorkspaceSync.IsWindows || string.IsNullOrEmpty(linkPath)) return false;

            try
            {
                byte[] pathBytes = ToNullTerminatedUtf8(linkPath);
                byte[] buffer = new byte[4096];
                long readLen = PosixReadLink(pathBytes, buffer, new IntPtr(buffer.Length)).ToInt64();
                if (readLen <= 0 || readLen >= buffer.Length)
                {
                    return false;
                }

                target = Encoding.UTF8.GetString(buffer, 0, (int)readLen);
                return true;
            }
            catch
            {
                return false;
            }
        }

        private static bool TryCreatePosixDirectorySymlink(string targetDir, string linkPath)
        {
            try
            {
                int rc = PosixSymlink(ToNullTerminatedUtf8(targetDir), ToNullTerminatedUtf8(linkPath));
                if (rc == 0) return true;
            }
            catch
            {
                // Fall through to /bin/ln fallback
            }

            try
            {
                var psi = new ProcessStartInfo
                {
                    FileName = "/bin/ln",
                    Arguments = $"-sfn \"{targetDir.Replace("\"", "\\\"")}\" \"{linkPath.Replace("\"", "\\\"")}\"",
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true
                };
                using Process proc = Process.Start(psi);
                proc?.WaitForExit(5000);
                return proc != null && proc.ExitCode == 0;
            }
            catch
            {
                return false;
            }
        }

        private static byte[] ToNullTerminatedUtf8(string value)
        {
            int maxBytes = Encoding.UTF8.GetByteCount(value);
            byte[] buf = new byte[maxBytes + 1];
            Encoding.UTF8.GetBytes(value, 0, value.Length, buf, 0);
            buf[maxBytes] = 0;
            return buf;
        }

        [DllImport("libc", EntryPoint = "symlink", SetLastError = true)]
        private static extern int PosixSymlink(byte[] target, byte[] linkPath);

        [DllImport("libc", EntryPoint = "unlink", SetLastError = true)]
        private static extern int PosixUnlink(byte[] path);

        [DllImport("libc", EntryPoint = "readlink", SetLastError = true)]
        private static extern IntPtr PosixReadLink(byte[] path, byte[] buffer, IntPtr bufferSize);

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

        private static string ResolveStagedOrPackageZedExtensionDir(string projectRoot)
        {
            if (!string.IsNullOrWhiteSpace(projectRoot))
            {
                string staged = Path.Combine(projectRoot, MonocleWorkspaceSync.ZedExtensionBundleRelativeDir);
                if (Directory.Exists(staged))
                {
                    return staged;
                }
            }

            string pkgZedExt = MonocleWorkspaceSync.ResolveMonocleZedExtensionSourceDir(projectRoot);
            return !string.IsNullOrEmpty(pkgZedExt) && Directory.Exists(pkgZedExt)
                ? pkgZedExt
                : (!string.IsNullOrWhiteSpace(projectRoot)
                    ? Path.Combine(projectRoot, MonocleWorkspaceSync.ZedExtensionBundleRelativeDir)
                    : null);
        }

        private static void CopyFileIfBytesDiffer(string sourcePath, string destPath)
        {
            byte[] srcBytes = File.ReadAllBytes(sourcePath);
            if (File.Exists(destPath))
            {
                var fi = new FileInfo(destPath);
                if (fi.Length == srcBytes.LongLength)
                {
                    byte[] dstBytes = File.ReadAllBytes(destPath);
                    if (srcBytes.AsSpan().SequenceEqual(dstBytes))
                    {
                        return;
                    }
                }
            }

            File.WriteAllBytes(destPath, srcBytes);
        }

        private static Dictionary<string, string> ParseSimpleTomlScalars(
            string tomlPath,
            out List<string> authors,
            out List<string> snippets)
        {
            var scalars = new Dictionary<string, string>(StringComparer.Ordinal);
            authors = new List<string>();
            snippets = new List<string>();
            bool inSection = false;

            foreach (string rawLine in File.ReadAllLines(tomlPath, Encoding.UTF8))
            {
                string line = rawLine.Trim();
                if (string.IsNullOrEmpty(line) || line.StartsWith("#", StringComparison.Ordinal)) continue;
                if (line.StartsWith("[", StringComparison.Ordinal))
                {
                    inSection = true;
                    continue;
                }

                if (inSection) continue;

                int eq = line.IndexOf('=');
                if (eq <= 0) continue;

                string key = line.Substring(0, eq).Trim();
                string val = line.Substring(eq + 1).Trim();

                if (val.StartsWith("[", StringComparison.Ordinal) && val.EndsWith("]", StringComparison.Ordinal))
                {
                    List<string> targetList = key == "authors" ? authors : key == "snippets" ? snippets : null;
                    if (targetList != null)
                    {
                        string inner = val.Substring(1, val.Length - 2);
                        foreach (string item in inner.Split(new[] { ',' }, StringSplitOptions.RemoveEmptyEntries))
                        {
                            string cleaned = item.Trim().Trim('"', '\'').Trim();
                            if (!string.IsNullOrEmpty(cleaned))
                            {
                                targetList.Add(cleaned);
                            }
                        }
                    }
                    continue;
                }

                scalars[key] = val.Trim('"', '\'');
            }

            return scalars;
        }

        internal static string TryReadZedWasmApiVersion(string wasmPath)
        {
            try
            {
                if (!File.Exists(wasmPath)) return null;
                byte[] bytes = File.ReadAllBytes(wasmPath);
                byte[] marker = Encoding.ASCII.GetBytes("zed:api-version");
                int idx = bytes.AsSpan().IndexOf(marker);
                if (idx < 0 || idx + marker.Length + 6 > bytes.Length) return null;

                int vOffset = idx + marker.Length;
                int major = (bytes[vOffset] << 8) | bytes[vOffset + 1];
                int minor = (bytes[vOffset + 2] << 8) | bytes[vOffset + 3];
                int patch = (bytes[vOffset + 4] << 8) | bytes[vOffset + 5];
                return $"{major}.{minor}.{patch}";
            }
            catch
            {
                return null;
            }
        }

        private static bool TryBuildZedExtensionWasmWithCargo(string sourceDir, string destWasmPath, out string error)
        {
            error = null;
            string cargoBin = FindOnSystemPath(MonocleWorkspaceSync.IsWindows ? "cargo.exe" : "cargo");
            string cargoToml = Path.Combine(sourceDir, "Cargo.toml");
            if (string.IsNullOrEmpty(cargoBin) || !File.Exists(cargoToml))
            {
                error = "cargo not found on PATH";
                return false;
            }

            string tempTargetDir = Path.Combine(Path.GetTempPath(), "monocle_zed_wasm_build");
            try
            {
                var psi = new ProcessStartInfo
                {
                    FileName = cargoBin,
                    Arguments = $"build --release --target wasm32-wasip2 --manifest-path \"{cargoToml}\" --target-dir \"{tempTargetDir}\"",
                    WorkingDirectory = sourceDir,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true
                };
                using Process proc = Process.Start(psi);
                if (proc == null || !proc.WaitForExit(120000) || proc.ExitCode != 0)
                {
                    error = proc == null ? "failed to start cargo" : proc.StandardError.ReadToEnd().Trim();
                    return false;
                }

                string built = Path.Combine(tempTargetDir, "wasm32-wasip2", "release", "monocle_unity_zed.wasm");
                if (!File.Exists(built))
                {
                    error = "compiled wasm32-wasip2 artifact not found";
                    return false;
                }

                CopyFileIfBytesDiffer(built, destWasmPath);
                return true;
            }
            catch (Exception ex)
            {
                error = ex.Message;
                return false;
            }
        }

        private static void UpsertZedExtensionIndexEntry(
            string indexPath,
            string extId,
            string extName,
            string extVersion,
            long schemaVersion,
            string extDescription,
            string extRepository,
            List<string> authors,
            List<string> snippets,
            string wasmApiVersion)
        {
            Dictionary<string, object> indexRoot = MonocleWorkspaceSync.LoadExistingJsonObject(indexPath);

            if (!indexRoot.TryGetValue("extensions", out object extsObj) ||
                extsObj is not Dictionary<string, object> extensions)
            {
                extensions = new Dictionary<string, object>();
                indexRoot["extensions"] = extensions;
            }

            foreach (string topMapKey in new[] { "themes", "icon_themes", "languages" })
            {
                if (!indexRoot.TryGetValue(topMapKey, out object subObj) || subObj is not Dictionary<string, object>)
                {
                    indexRoot[topMapKey] = new Dictionary<string, object>();
                }
            }

            var manifest = new Dictionary<string, object>
            {
                ["id"] = extId,
                ["name"] = extName,
                ["version"] = extVersion,
                ["schema_version"] = schemaVersion,
                ["description"] = extDescription,
                ["repository"] = extRepository,
                ["authors"] = authors.Cast<object>().ToList(),
                ["lib"] = new Dictionary<string, object>
                {
                    ["kind"] = "Rust",
                    ["version"] = wasmApiVersion
                },
                ["themes"] = new List<object>(),
                ["icon_themes"] = new List<object>(),
                ["languages"] = new List<object>(),
                ["grammars"] = new Dictionary<string, object>(),
                ["language_servers"] = new Dictionary<string, object>
                {
                    [MonocleZedLspId] = new Dictionary<string, object>
                    {
                        ["language"] = null,
                        ["languages"] = new List<object> { "CSharp", "JSON" },
                        ["language_ids"] = new Dictionary<string, object>(),
                        ["code_action_kinds"] = null
                    }
                },
                ["context_servers"] = new Dictionary<string, object>(),
                ["slash_commands"] = new Dictionary<string, object>(),
                ["snippets"] = snippets.Cast<object>().ToList(),
                ["capabilities"] = new List<object>(),
                ["debug_adapters"] = new Dictionary<string, object>(),
                ["debug_locators"] = new Dictionary<string, object>()
            };

            extensions[extId] = new Dictionary<string, object>
            {
                ["manifest"] = manifest,
                ["dev"] = false
            };

            string serialized = MonocleWorkspaceSync.MiniJson.Serialize(indexRoot, pretty: true) + "\n";
            MonocleWorkspaceSync.WriteTextIfChanged(indexPath, serialized);
        }

        private static void ActivateMonocleLspInExistingZedSettings(string projectRoot, string userHomeOverride)
        {
            if (!MonocleWorkspaceSync.IsMonocleZedExtensionInstalled(out _, userHomeOverride)) return;

            string projectSettingsPath = Path.Combine(projectRoot, ".zed", "settings.json");
            if (File.Exists(projectSettingsPath))
            {
                Dictionary<string, object> settingsRoot = MonocleWorkspaceSync.LoadExistingJsonObject(projectSettingsPath);
                EnableMonocleLspInSettingsDictionary(settingsRoot, includeProjectInitOptions: true);
                MonocleWorkspaceSync.WriteTextIfChanged(
                    projectSettingsPath,
                    MonocleWorkspaceSync.MiniJson.Serialize(settingsRoot, pretty: true) + "\n");
            }

            string hubDir = MonocleWorkspaceSync.GetZedUpmPackagesHubDirectory(projectRoot);
            string hubSettingsPath = Path.Combine(hubDir, ".zed", "settings.json");
            if (File.Exists(hubSettingsPath))
            {
                Dictionary<string, object> hubSettings = MonocleWorkspaceSync.LoadExistingJsonObject(hubSettingsPath);
                EnableMonocleLspInSettingsDictionary(hubSettings, includeProjectInitOptions: false);
                MonocleWorkspaceSync.WriteTextIfChanged(
                    hubSettingsPath,
                    MonocleWorkspaceSync.MiniJson.Serialize(hubSettings, pretty: true) + "\n");
            }
        }

        private static void EnableMonocleLspInSettingsDictionary(
            Dictionary<string, object> settingsRoot,
            bool includeProjectInitOptions)
        {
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

            ConfigureLanguageServerList(
                csharpLang,
                primaryServer: "roslyn",
                includeMonocleLsp: true,
                disabledCompetingServers: new[] { "omnisharp", "csharp-ls" });
            EnsureInlayHintsEnabled(csharpLang);

            if (!languages.TryGetValue("JSON", out object jsonObj) ||
                jsonObj is not Dictionary<string, object> jsonLang)
            {
                jsonLang = new Dictionary<string, object>();
                languages["JSON"] = jsonLang;
            }

            ConfigureLanguageServerList(
                jsonLang,
                primaryServer: "json-language-server",
                includeMonocleLsp: true);
            EnsureInlayHintsEnabled(jsonLang);

            if (includeProjectInitOptions)
            {
                if (!settingsRoot.TryGetValue("lsp", out object lspObj) ||
                    lspObj is not Dictionary<string, object> lsp)
                {
                    lsp = new Dictionary<string, object>();
                    settingsRoot["lsp"] = lsp;
                }

                if (!lsp.TryGetValue(MonocleZedLspId, out object mLspObj) ||
                    mLspObj is not Dictionary<string, object> monocleLsp)
                {
                    monocleLsp = new Dictionary<string, object>();
                    lsp[MonocleZedLspId] = monocleLsp;
                }

                if (!monocleLsp.TryGetValue("initialization_options", out object mInitObj) ||
                    mInitObj is not Dictionary<string, object> mInitOpts)
                {
                    mInitOpts = new Dictionary<string, object>();
                    monocleLsp["initialization_options"] = mInitOpts;
                }

                mInitOpts["unityProjectRoot"] = ".";
            }
        }

        internal static bool SyncExternalEditableWorktreeZedFiles(
            string projectRoot,
            IEnumerable<MonocleMountedPackage> mountedPackages,
            string mcpEntryRelativePath)
        {
            if (string.IsNullOrWhiteSpace(projectRoot)) return false;

            string normProjectRoot = MonocleWorkspaceSync.NormalizePath(projectRoot);
            var externalRoots = new HashSet<string>(MonocleWorkspaceSync.PathStringComparer);

            if (mountedPackages != null)
            {
                foreach (MonocleMountedPackage pkg in mountedPackages)
                {
                    if (pkg == null || pkg.IsReadOnly || !pkg.IsExternalToProjectRoot) continue;
                    if (string.IsNullOrWhiteSpace(pkg.ResolvedFullPath) || !Directory.Exists(pkg.ResolvedFullPath)) continue;
                    string normPkg = MonocleWorkspaceSync.NormalizePath(pkg.ResolvedFullPath);
                    if (!MonocleWorkspaceSync.IsSubPathOf(normPkg, normProjectRoot) &&
                        !string.Equals(normPkg, normProjectRoot, MonocleWorkspaceSync.PathStringComparison))
                    {
                        externalRoots.Add(normPkg);
                    }
                }
            }

            // Also include any external writable Local UPM packages recorded in `Library/Monocle/upm-packages.json`
            // even if listed in `excludedPackages` (for example `com.moritzwundke.monocle` itself when linked via `file:`
            // and opened alongside the Unity project in Zed).
            string upmIndexPath = Path.Combine(normProjectRoot, MonocleWorkspaceSync.UpmIndexRelativePath);
            if (File.Exists(upmIndexPath))
            {
                try
                {
                    Dictionary<string, object> root = MonocleWorkspaceSync.LoadExistingJsonObject(upmIndexPath, backupOnParseError: false);
                    if (root.TryGetValue("packages", out object pkgsObj) && pkgsObj is List<object> pkgs)
                    {
                        foreach (object item in pkgs)
                        {
                            if (item is not Dictionary<string, object> pkgDict) continue;
                            bool isReadOnly = pkgDict.TryGetValue("isReadOnly", out object roObj) && roObj is bool rob && rob;
                            if (isReadOnly) continue;

                            string resolvedPath = pkgDict.TryGetValue("resolvedPath", out object rpObj) ? rpObj?.ToString() ?? string.Empty : string.Empty;
                            if (string.IsNullOrWhiteSpace(resolvedPath) || !Directory.Exists(resolvedPath)) continue;

                            string normPkg = MonocleWorkspaceSync.NormalizePath(resolvedPath);
                            if (!MonocleWorkspaceSync.IsSubPathOf(normPkg, normProjectRoot) &&
                                !string.Equals(normPkg, normProjectRoot, MonocleWorkspaceSync.PathStringComparison))
                            {
                                externalRoots.Add(normPkg);
                            }
                        }
                    }
                }
                catch
                {
                    // Best-effort UPM index read
                }
            }

            bool anyChanged = false;
            foreach (string extRoot in externalRoots)
            {
                try
                {
                    string extZedDir = Path.Combine(extRoot, ".zed");
                    Directory.CreateDirectory(extZedDir);

                    string extTasksPath = Path.Combine(extZedDir, "tasks.json");
                    List<object> existingTasks = MonocleWorkspaceSync.LoadExistingJsonArray(extTasksPath);
                    List<object> mergedTasks = MergeMonocleZedTasks(existingTasks, mcpEntryRelativePath, normProjectRoot);
                    anyChanged |= MonocleWorkspaceSync.WriteTextIfChanged(
                        extTasksPath,
                        MonocleWorkspaceSync.MiniJson.Serialize(mergedTasks, pretty: true) + "\n");

                    string extMarkerPath = Path.Combine(extZedDir, "monocle-project.json");
                    var markerObj = new Dictionary<string, object>
                    {
                        ["projectRoot"] = normProjectRoot
                    };
                    anyChanged |= MonocleWorkspaceSync.WriteTextIfChanged(
                        extMarkerPath,
                        MonocleWorkspaceSync.MiniJson.Serialize(markerObj, pretty: true) + "\n");

                    EnsureGitInfoExcludeForExternalZedWorktree(extRoot);
                }
                catch
                {
                    // Best-effort sync for external package directory
                }
            }

            return anyChanged;
        }

        internal static void EnsureGitInfoExcludeForExternalZedWorktree(string externalPkgRoot)
        {
            if (string.IsNullOrWhiteSpace(externalPkgRoot)) return;

            string current = MonocleWorkspaceSync.NormalizePath(externalPkgRoot);
            string gitWorkTreeRoot = null;
            var infoDirs = new List<string>();

            while (!string.IsNullOrEmpty(current))
            {
                string dotGitPath = Path.Combine(current, ".git");
                if (Directory.Exists(dotGitPath))
                {
                    gitWorkTreeRoot = current;
                    infoDirs.Add(Path.Combine(dotGitPath, "info"));
                    break;
                }

                if (File.Exists(dotGitPath))
                {
                    gitWorkTreeRoot = current;
                    try
                    {
                        foreach (string rawLine in File.ReadAllLines(dotGitPath, Encoding.UTF8))
                        {
                            string line = rawLine.Trim();
                            if (!line.StartsWith("gitdir:", StringComparison.OrdinalIgnoreCase)) continue;
                            string rawGitDir = line.Substring("gitdir:".Length).Trim();
                            if (string.IsNullOrEmpty(rawGitDir)) break;

                            string resolvedGitDir = Path.IsPathRooted(rawGitDir)
                                ? MonocleWorkspaceSync.NormalizePath(rawGitDir)
                                : MonocleWorkspaceSync.NormalizePath(Path.GetFullPath(Path.Combine(current, rawGitDir)));

                            infoDirs.Add(Path.Combine(resolvedGitDir, "info"));

                            string commonDirFile = Path.Combine(resolvedGitDir, "commondir");
                            if (File.Exists(commonDirFile))
                            {
                                string relCommon = File.ReadAllText(commonDirFile, Encoding.UTF8).Trim();
                                if (!string.IsNullOrEmpty(relCommon))
                                {
                                    string resolvedCommon = Path.IsPathRooted(relCommon)
                                        ? MonocleWorkspaceSync.NormalizePath(relCommon)
                                        : MonocleWorkspaceSync.NormalizePath(Path.GetFullPath(Path.Combine(resolvedGitDir, relCommon)));
                                    if (!string.Equals(resolvedCommon, resolvedGitDir, MonocleWorkspaceSync.PathStringComparison))
                                    {
                                        infoDirs.Add(Path.Combine(resolvedCommon, "info"));
                                    }
                                }
                            }
                            break;
                        }
                    }
                    catch
                    {
                        // Ignore unreadable .git pointer file
                    }
                    break;
                }

                string parent = Path.GetDirectoryName(current);
                if (string.IsNullOrEmpty(parent) || string.Equals(parent, current, MonocleWorkspaceSync.PathStringComparison))
                {
                    break;
                }
                current = parent;
            }

            if (string.IsNullOrEmpty(gitWorkTreeRoot) || infoDirs.Count == 0) return;

            string relPrefix = string.Empty;
            string normWorkTree = MonocleWorkspaceSync.NormalizePath(gitWorkTreeRoot).TrimEnd('/');
            string normPkg = MonocleWorkspaceSync.NormalizePath(externalPkgRoot).TrimEnd('/');
            if (normPkg.Length > normWorkTree.Length &&
                normPkg.StartsWith(normWorkTree + "/", MonocleWorkspaceSync.PathStringComparison))
            {
                relPrefix = normPkg.Substring(normWorkTree.Length + 1) + "/";
            }

            string[] requiredPatterns =
            {
                $"/{relPrefix}.zed/tasks.json",
                $"/{relPrefix}.zed/monocle-project.json"
            };

            const string beginMarker = "# BEGIN MONOCLE:ZED-WORKTREE";
            const string endMarker = "# END MONOCLE:ZED-WORKTREE";

            foreach (string infoDir in infoDirs)
            {
                try
                {
                    Directory.CreateDirectory(infoDir);
                    string excludePath = Path.Combine(infoDir, "exclude");
                    string existing = File.Exists(excludePath) ? File.ReadAllText(excludePath, Encoding.UTF8) : string.Empty;

                    int bIdx = existing.IndexOf(beginMarker, StringComparison.Ordinal);
                    int eIdx = bIdx >= 0 ? existing.IndexOf(endMarker, bIdx, StringComparison.Ordinal) : -1;

                    var blockEntries = new List<string>();
                    var seenEntries = new HashSet<string>(StringComparer.Ordinal);

                    if (bIdx >= 0 && eIdx > bIdx)
                    {
                        string inner = existing.Substring(bIdx + beginMarker.Length, eIdx - (bIdx + beginMarker.Length));
                        foreach (string raw in inner.Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries))
                        {
                            string trimmed = raw.Trim();
                            if (!string.IsNullOrEmpty(trimmed) && seenEntries.Add(trimmed))
                            {
                                blockEntries.Add(trimmed);
                            }
                        }
                    }

                    foreach (string pat in requiredPatterns)
                    {
                        if (seenEntries.Add(pat))
                        {
                            blockEntries.Add(pat);
                        }
                    }

                    var blockSb = new StringBuilder();
                    blockSb.Append(beginMarker).Append('\n');
                    foreach (string entry in blockEntries)
                    {
                        blockSb.Append(entry).Append('\n');
                    }
                    blockSb.Append(endMarker);

                    string updated;
                    if (bIdx >= 0 && eIdx > bIdx)
                    {
                        int afterEnd = eIdx + endMarker.Length;
                        updated = existing.Substring(0, bIdx) + blockSb + existing.Substring(afterEnd);
                    }
                    else
                    {
                        string prefix = existing.Length == 0
                            ? string.Empty
                            : (existing.EndsWith("\n", StringComparison.Ordinal) ? existing + "\n" : existing + "\n\n");
                        updated = prefix + blockSb + "\n";
                    }

                    MonocleWorkspaceSync.WriteTextIfChanged(excludePath, updated);
                }
                catch
                {
                    // Best-effort .git/info/exclude update
                }
            }
        }
    }
}
