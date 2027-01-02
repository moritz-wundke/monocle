using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text;
using MoritzWundke.Monocle.Editor.Ide.VsCode;
using MoritzWundke.Monocle.Editor.Ide.Zed;
using NUnit.Framework;
using Unity.CodeEditor;

namespace MoritzWundke.Monocle.Editor.Tests
{
    [TestFixture]
    public sealed class MonocleMultiIdePluginTests
    {
        private string _tempDir;
        private string _zedHubBaseDir;
        private string _zedInstalledExtsDir;

        [SetUp]
        public void SetUp()
        {
            _tempDir = Path.Combine(Path.GetTempPath(), "monocle_ide_tests_" + Guid.NewGuid().ToString("N"));
            _zedHubBaseDir = Path.Combine(Path.GetTempPath(), "monocle_zed_hubs_" + Guid.NewGuid().ToString("N"));
            _zedInstalledExtsDir = Path.Combine(Path.GetTempPath(), "monocle_zed_exts_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(_tempDir);
            Directory.CreateDirectory(_zedHubBaseDir);
            Directory.CreateDirectory(_zedInstalledExtsDir);
            MonocleWorkspaceSync.ZedWorkspacesBaseDirOverrideForTesting = _zedHubBaseDir;
            MonocleWorkspaceSync.ZedExtensionsDirOverrideForTesting = _zedInstalledExtsDir;
        }

        [TearDown]
        public void TearDown()
        {
            MonocleCsprojGeneratorBridge.ResetForTesting();
            MonocleIdeRouter.ResetToProductionState();
            foreach (string dir in new[] { _tempDir, _zedHubBaseDir, _zedInstalledExtsDir })
            {
                if (!string.IsNullOrEmpty(dir) && Directory.Exists(dir))
                {
                    try
                    {
                        Directory.Delete(dir, recursive: true);
                    }
                    catch
                    {
                        // Best-effort temp cleanup
                    }
                }
            }
        }

        [Test]
        public void BuildTarget_NormalizesMacAppBundlesWindowsExesAndLinuxBinaries()
        {
            MonocleEditorTarget zedOuter = MonocleIdeRouter.BuildTarget("/Applications/Zed.app");
            Assert.IsFalse(zedOuter.IsEmpty);
            Assert.IsTrue(zedOuter.IsMacAppBundle);
            Assert.AreEqual("/Applications/Zed.app", zedOuter.MacAppBundlePath);
            Assert.AreEqual("zed", zedOuter.NormalizedBinaryName);

            MonocleEditorTarget zedInnerCli = MonocleIdeRouter.BuildTarget("/Applications/Zed.app/Contents/MacOS/cli");
            Assert.IsTrue(zedInnerCli.IsMacAppBundle);
            Assert.AreEqual("/Applications/Zed.app", zedInnerCli.MacAppBundlePath);
            Assert.AreEqual("zed", zedInnerCli.NormalizedBinaryName);

            MonocleEditorTarget rscodeWin = MonocleIdeRouter.BuildTarget(@"C:\Users\Dev\AppData\Local\Programs\RSCode\rscode.exe");
            Assert.IsFalse(rscodeWin.IsMacAppBundle);
            Assert.AreEqual("rscode", rscodeWin.NormalizedBinaryName);

            MonocleEditorTarget archZed = MonocleIdeRouter.BuildTarget("/usr/bin/zeditor");
            Assert.AreEqual("zeditor", archZed.NormalizedBinaryName);

            MonocleEditorTarget internalFallback = MonocleIdeRouter.BuildTarget("internal");
            Assert.IsTrue(internalFallback.IsEmpty);

            MonocleEditorTarget emptyTarget = MonocleIdeRouter.BuildTarget("   ");
            Assert.IsTrue(emptyTarget.IsEmpty);
        }

        [Test]
        public void ResolveBackend_RoutesVsCodeForksRscodeZedAndUnsupportedDormantCleanly()
        {
            MonocleIdeRouter.SetRegisteredBackendsForTesting(new IMonocleIdeBackend[]
            {
                new VsCodeCompatibleBackend(),
                new RscodeBackend(),
                new ZedIdeBackend()
            });

            Assert.AreEqual("vscode-compatible", MonocleIdeRouter.ResolveBackend(MonocleIdeRouter.BuildTarget("/Applications/Cursor.app")).Id);
            Assert.AreEqual("vscode-compatible", MonocleIdeRouter.ResolveBackend(MonocleIdeRouter.BuildTarget("/Applications/Antigravity.app")).Id);
            Assert.AreEqual("vscode-compatible", MonocleIdeRouter.ResolveBackend(MonocleIdeRouter.BuildTarget("codium.cmd")).Id);
            Assert.AreEqual("rscode", MonocleIdeRouter.ResolveBackend(MonocleIdeRouter.BuildTarget("/Applications/RSCode.app")).Id);
            Assert.AreEqual("rscode", MonocleIdeRouter.ResolveBackend(MonocleIdeRouter.BuildTarget(@"C:\Apps\RSCode\rscode.exe")).Id);
            Assert.AreEqual("zed", MonocleIdeRouter.ResolveBackend(MonocleIdeRouter.BuildTarget("/Applications/Zed.app/Contents/MacOS/cli")).Id);
            Assert.AreEqual("zed", MonocleIdeRouter.ResolveBackend(MonocleIdeRouter.BuildTarget("/usr/bin/zeditor")).Id);

            // Unsupported editors must degrade quietly to DormantIdeBackend.Instance
            Assert.AreSame(DormantIdeBackend.Instance, MonocleIdeRouter.ResolveBackend(MonocleIdeRouter.BuildTarget("/Applications/Rider.app")));
            Assert.AreSame(DormantIdeBackend.Instance, MonocleIdeRouter.ResolveBackend(MonocleIdeRouter.BuildTarget(@"C:\Program Files\Microsoft Visual Studio\devenv.exe")));
            Assert.AreSame(DormantIdeBackend.Instance, MonocleIdeRouter.ResolveBackend(MonocleIdeRouter.BuildTarget("/usr/bin/vim")));
            Assert.AreSame(DormantIdeBackend.Instance, MonocleIdeRouter.ResolveBackend(MonocleIdeRouter.BuildTarget(string.Empty)));
        }

        [Test]
        public void CustomPluginAssembly_HigherPriorityOverridesBroaderFallbackAndFaultyPluginsIsolate()
        {
            var customCursorOverride = new StubIdeBackend(
                id: "custom-cursor-pro",
                priority: 200,
                canHandle: t => t.NormalizedBinaryName == "cursor");

            var faultyCanHandle = new StubIdeBackend(
                id: "faulty-can-handle",
                priority: 500,
                canHandle: _ => throw new InvalidOperationException("Simulated CanHandle crash"));

            var faultyActivation = new StubIdeBackend(
                id: "faulty-activation",
                priority: 150,
                canHandle: t => t.NormalizedBinaryName == "broken-ide",
                onActivated: _ => throw new InvalidOperationException("Simulated OnActivated crash"));

            var capturedWarnings = new List<string>();
            MonocleIdeRouter.WarningLoggerOverride = msg => capturedWarnings.Add(msg);

            MonocleIdeRouter.SetRegisteredBackendsForTesting(new IMonocleIdeBackend[]
            {
                new VsCodeCompatibleBackend(),
                customCursorOverride,
                faultyCanHandle,
                faultyActivation
            });

            // Faulty CanHandle at priority 500 is isolated and skipped; priority 200 custom plugin overrides priority 50 VsCodeCompatibleBackend
            IMonocleIdeBackend resolvedCursor = MonocleIdeRouter.ResolveBackend(MonocleIdeRouter.BuildTarget("/Applications/Cursor.app"));
            Assert.AreEqual("custom-cursor-pro", resolvedCursor.Id);

            // Faulty OnActivated degrades active backend to DormantIdeBackend.Instance without throwing
            int syncCalls = 0;
            MonocleIdeRouter.SyncDispatcherOverride = _ => syncCalls++;
            MonocleIdeRouter.EditorPathProviderOverride = () => "/usr/local/bin/broken-ide";

            Assert.DoesNotThrow(() => MonocleIdeRouter.RefreshActiveIde(triggerSync: true));
            Assert.AreSame(DormantIdeBackend.Instance, MonocleIdeRouter.CurrentBackend);
            Assert.IsFalse(MonocleIdeRouter.IsEnabled);
            Assert.AreEqual(0, syncCalls);
            Assert.IsTrue(capturedWarnings.Any(w => w.Contains("faulty-can-handle") && w.Contains("Simulated CanHandle crash")));
            Assert.IsTrue(capturedWarnings.Any(w => w.Contains("faulty-activation") && w.Contains("Simulated OnActivated crash")));
        }

        [Test]
        public void ZedSync_NonDestructivelyMergesSettingsDebugTasksAndBuildsMultiRootCliArgs()
        {
            string zedDir = Path.Combine(_tempDir, ".zed");
            Directory.CreateDirectory(zedDir);

            // Seed user customizations (with JSONC comments) + legacy v0.8.0 Samples~/Documentation~ exclusions
            File.WriteAllText(
                Path.Combine(zedDir, "settings.json"),
                "// Custom user Zed config\n{\n  \"theme\": \"One Dark\",\n  \"file_scan_exclusions\": [\"**/MyCustomScratch/**\", \"**/Samples~/**\", \"**/Documentation~/**\"]\n}\n",
                Encoding.UTF8);

            File.WriteAllText(
                Path.Combine(zedDir, "tasks.json"),
                "[\n  {\n    \"label\": \"Custom User Build\",\n    \"command\": \"echo\",\n    \"args\": [\"hi\"]\n  }\n]\n",
                Encoding.UTF8);

            string externalCoreDir = Path.Combine(_zedHubBaseDir, "ext_repos", "com.studio.core");
            string embeddedDir = Path.Combine(_tempDir, "Packages", "com.studio.embedded");
            string readOnlyUguiDir = Path.Combine(_tempDir, "Library", "PackageCache", "com.unity.ugui@2.0.0");
            Directory.CreateDirectory(externalCoreDir);
            Directory.CreateDirectory(embeddedDir);
            Directory.CreateDirectory(readOnlyUguiDir);
            File.WriteAllText(Path.Combine(embeddedDir, "EmbeddedMarker.cs"), "class EmbeddedMarker {}\n", Encoding.UTF8);
            File.WriteAllText(Path.Combine(readOnlyUguiDir, "Button.cs"), "class Button {}\n", Encoding.UTF8);

            var mounted = new List<MonocleMountedPackage>
            {
                new MonocleMountedPackage(
                    "com.studio.core",
                    "Studio Core",
                    externalCoreDir,
                    "../com.studio.core",
                    isReadOnly: false,
                    isDirectDependency: true,
                    isExternalToProjectRoot: true),
                new MonocleMountedPackage(
                    "com.studio.embedded",
                    "Studio Embedded",
                    embeddedDir,
                    "Packages/com.studio.embedded",
                    isReadOnly: false,
                    isDirectDependency: true,
                    isExternalToProjectRoot: false),
                new MonocleMountedPackage(
                    "com.unity.ugui",
                    "Unity UI",
                    readOnlyUguiDir,
                    "Library/PackageCache/com.unity.ugui@2.0.0",
                    isReadOnly: true,
                    isDirectDependency: true,
                    isExternalToProjectRoot: false)
            };

            var ctx = new MonocleSyncContext(
                target: MonocleIdeRouter.BuildTarget("/Applications/Zed.app"),
                projectRoot: _tempDir,
                projectName: "SampleGame",
                solutionPath: Path.Combine(_tempDir, "SampleGame.slnx"),
                solutionFileName: "SampleGame.slnx",
                isManualSync: true,
                silent: true,
                injectUnityAttachLaunchConfig: true,
                enableAgentIntegration: true,
                autoConfigureMcp: true,
                includeUnityCliMcp: true,
                mountedPackages: mounted);

            bool firstChanged = ZedIdeBackend.SyncZedWorkspaceFiles(ctx, out int extraWorktrees, out int hubPkgCount);
            Assert.IsTrue(firstChanged);
            // 1 external editable Local worktree + 1 `UPM Packages` hub worktree (hosting all 3 mounted UPM packages)
            Assert.AreEqual(2, extraWorktrees);
            Assert.AreEqual(3, hubPkgCount);

            // Second identical sync must be idempotent (no unnecessary disk rewrites or symlink churn)
            bool secondChanged = ZedIdeBackend.SyncZedWorkspaceFiles(ctx, out _, out _);
            Assert.IsFalse(secondChanged);

            string hubDir = MonocleWorkspaceSync.GetZedUpmPackagesHubDirectory(_tempDir);
            Assert.IsTrue(Directory.Exists(hubDir));
            Assert.AreEqual("UPM Packages", Path.GetFileName(hubDir));
            Assert.IsTrue(Directory.Exists(Path.Combine(hubDir, "[UPM] Studio Core (com.studio.core)")));
            Assert.IsTrue(Directory.Exists(Path.Combine(hubDir, "[UPM] Studio Embedded (com.studio.embedded)")));
            Assert.IsTrue(Directory.Exists(Path.Combine(hubDir, "[UPM] 🔒 Unity UI (com.unity.ugui)")));
            Assert.IsTrue(File.Exists(Path.Combine(hubDir, "[UPM] 🔒 Unity UI (com.unity.ugui)", "Button.cs")));

            Dictionary<string, object> hubSettings = MonocleWorkspaceSync.LoadExistingJsonObject(Path.Combine(hubDir, ".zed", "settings.json"));
            var hubExclusions = ((List<object>)hubSettings["file_scan_exclusions"]).Cast<string>().ToList();
            CollectionAssert.Contains(hubExclusions, "**/*.meta");
            var hubReadOnly = ((List<object>)hubSettings["read_only_files"]).Cast<string>().ToList();
            CollectionAssert.Contains(hubReadOnly, "**/[UPM] 🔒 */**");
            var hubCsharpServers = ((List<object>)((Dictionary<string, object>)((Dictionary<string, object>)hubSettings["languages"])["CSharp"])["language_servers"]).Cast<string>().ToList();
            CollectionAssert.Contains(hubCsharpServers, "roslyn");
            CollectionAssert.Contains(hubCsharpServers, "!omnisharp");
            CollectionAssert.Contains(hubCsharpServers, "!csharp-ls");

            Dictionary<string, object> settings = MonocleWorkspaceSync.LoadExistingJsonObject(Path.Combine(zedDir, "settings.json"));
            Assert.AreEqual("One Dark", settings["theme"]);

            var exclusions = ((List<object>)settings["file_scan_exclusions"]).Cast<string>().ToList();
            CollectionAssert.Contains(exclusions, "**/MyCustomScratch/**");
            CollectionAssert.Contains(exclusions, "**/*.meta");
            CollectionAssert.Contains(exclusions, "**/Library/Artifacts/**");
            CollectionAssert.Contains(exclusions, "**/Library/Bee/**");
            CollectionAssert.Contains(exclusions, "**/Documentation~/build/**");
            CollectionAssert.Contains(exclusions, "...");
            CollectionAssert.DoesNotContain(exclusions, "**/Library/**");
            CollectionAssert.DoesNotContain(exclusions, "**/Samples~/**");
            CollectionAssert.DoesNotContain(exclusions, "**/Documentation~/**");

            var readOnlyFiles = ((List<object>)settings["read_only_files"]).Cast<string>().ToList();
            CollectionAssert.Contains(readOnlyFiles, "**/[UPM] 🔒 */**");
            CollectionAssert.Contains(readOnlyFiles, "**/Library/PackageCache/**");
            CollectionAssert.Contains(readOnlyFiles, "**/Resources/PackageManager/BuiltInPackages/**");
            CollectionAssert.Contains(readOnlyFiles, "...");

            var projectPanel = (Dictionary<string, object>)settings["project_panel"];
            Assert.AreEqual(false, projectPanel["hide_gitignore"]);

            var contextServers = (Dictionary<string, object>)settings["context_servers"];
            Assert.IsTrue(contextServers.ContainsKey("monocle-unity"));
            Assert.IsTrue(contextServers.ContainsKey("unity-cli"));

            var lsp = (Dictionary<string, object>)settings["lsp"];
            var roslyn = (Dictionary<string, object>)lsp["roslyn"];
            var initOpts = (Dictionary<string, object>)roslyn["initialization_options"];
            Assert.AreEqual("SampleGame.slnx", initOpts["solution"]);

            // Verify .asmdef / .asmref JSON file_types & json-language-server schemas
            var fileTypes = (Dictionary<string, object>)settings["file_types"];
            var jsonTypes = ((List<object>)fileTypes["JSON"]).Cast<string>().ToList();
            CollectionAssert.Contains(jsonTypes, "*.asmdef");
            CollectionAssert.Contains(jsonTypes, "*.asmref");

            var jsonLsp = (Dictionary<string, object>)lsp["json-language-server"];
            var schemas = (List<object>)((Dictionary<string, object>)((Dictionary<string, object>)jsonLsp["settings"])["json"])["schemas"];
            Assert.AreEqual(5, schemas.Count);

            // Before `monocle-unity` Zed extension is installed, `monocle-unity-lsp` must NOT be added to language_servers,
            // while `!omnisharp` and `!csharp-ls` MUST be negated so Zed's `"..."` expansion never spawns OmniSharp in parallel with Roslyn!
            var csharpServersBefore = ((List<object>)((Dictionary<string, object>)((Dictionary<string, object>)settings["languages"])["CSharp"])["language_servers"]).Cast<string>().ToList();
            CollectionAssert.DoesNotContain(csharpServersBefore, "monocle-unity-lsp");
            CollectionAssert.AreEqual(new[] { "roslyn", "!omnisharp", "!csharp-ls", "..." }, csharpServersBefore);

            // Simulate installing `monocle-unity` in Zed -> next sync automatically activates `monocle-unity-lsp` on CSharp & JSON
            Directory.CreateDirectory(Path.Combine(_zedInstalledExtsDir, "monocle-unity"));
            File.WriteAllText(
                Path.Combine(_zedInstalledExtsDir, "monocle-unity", "extension.toml"),
                "id = \"monocle-unity\"\nversion = \"0.8.0\"\n",
                Encoding.UTF8);
            Assert.IsTrue(ZedIdeBackend.SyncZedWorkspaceFiles(ctx, out _, out _));

            Dictionary<string, object> settingsWithExt = MonocleWorkspaceSync.LoadExistingJsonObject(Path.Combine(zedDir, "settings.json"));
            var csharpServersAfter = ((List<object>)((Dictionary<string, object>)((Dictionary<string, object>)settingsWithExt["languages"])["CSharp"])["language_servers"]).Cast<string>().ToList();
            var jsonServersAfter = ((List<object>)((Dictionary<string, object>)((Dictionary<string, object>)settingsWithExt["languages"])["JSON"])["language_servers"]).Cast<string>().ToList();
            CollectionAssert.AreEqual(new[] { "roslyn", "monocle-unity-lsp", "!omnisharp", "!csharp-ls", "..." }, csharpServersAfter);
            CollectionAssert.Contains(jsonServersAfter, "json-language-server");
            CollectionAssert.Contains(jsonServersAfter, "monocle-unity-lsp");

            Dictionary<string, object> hubMarker = MonocleWorkspaceSync.LoadExistingJsonObject(Path.Combine(hubDir, ".zed", "monocle-project.json"));
            Assert.AreEqual(MonocleWorkspaceSync.NormalizePath(_tempDir), hubMarker["projectRoot"]);

            // Both `UPM Packages` hub AND external editable `Local` package worktrees receive synced `.zed/tasks.json`
            // (pointing `--project-path` and `cwd` back to `_tempDir`) so Zed's worktree-scoped `task: spawn` (`Run`)
            // modal finds all 21 `[Monocle]` tasks regardless of which worktree owns the active editor buffer!
            List<object> hubTasks = MonocleWorkspaceSync.LoadExistingJsonArray(Path.Combine(hubDir, ".zed", "tasks.json"));
            Assert.AreEqual(21, hubTasks.Count);
            var hubListUpmTask = hubTasks.Cast<Dictionary<string, object>>().First(t => (string)t["label"] == "[Monocle] List UPM Packages & Dependency Tree");
            Assert.AreEqual(MonocleWorkspaceSync.NormalizePath(_tempDir), hubListUpmTask["cwd"]);
            var hubTaskArgs = ((List<object>)hubListUpmTask["args"]).Cast<string>().ToList();
            CollectionAssert.Contains(hubTaskArgs, "--project-path");
            CollectionAssert.Contains(hubTaskArgs, MonocleWorkspaceSync.NormalizePath(_tempDir));

            List<object> extPkgTasks = MonocleWorkspaceSync.LoadExistingJsonArray(Path.Combine(externalCoreDir, ".zed", "tasks.json"));
            Assert.AreEqual(21, extPkgTasks.Count);
            Dictionary<string, object> extMarker = MonocleWorkspaceSync.LoadExistingJsonObject(Path.Combine(externalCoreDir, ".zed", "monocle-project.json"));
            Assert.AreEqual(MonocleWorkspaceSync.NormalizePath(_tempDir), extMarker["projectRoot"]);

            List<object> tasks = MonocleWorkspaceSync.LoadExistingJsonArray(Path.Combine(zedDir, "tasks.json"));
            Assert.AreEqual("Custom User Build", ((Dictionary<string, object>)tasks[0])["label"]);
            Assert.AreEqual(22, tasks.Count); // 1 custom user task + 21 [Monocle] Unity & Worktree tasks
            var cursorTestTask = tasks.Cast<Dictionary<string, object>>().First(t => (string)t["label"] == "[Monocle] Run Unity Test Under Cursor");
            var cursorTestTags = ((List<object>)cursorTestTask["tags"]).Cast<string>().ToList();
            CollectionAssert.Contains(cursorTestTags, "unity-test");
            var cursorTestArgs = ((List<object>)cursorTestTask["args"]).Cast<string>().ToList();
            CollectionAssert.Contains(cursorTestArgs, "--from-zed-cursor");
            CollectionAssert.DoesNotContain(cursorTestArgs, "--args");

            // Ensure no Monocle-managed Zed task passes raw JSON braces or unquoted $ZED_FILE args that zsh strips/globs
            foreach (Dictionary<string, object> managedTask in tasks.Skip(1).Cast<Dictionary<string, object>>())
            {
                var taskArgs = ((List<object>)managedTask["args"]).Cast<string>().ToList();
                Assert.IsFalse(taskArgs.Any(a => a.Contains("{") || a.Contains("}") || a.Contains("$ZED_")),
                    $"Managed Zed task '{managedTask["label"]}' must use shell-safe CLI flags instead of inline JSON or $ZED_* shell tokens.");
            }
            Assert.IsTrue(tasks.Cast<Dictionary<string, object>>().Any(t => (string)t["label"] == "[Monocle] Unity: Play / Stop"));
            Assert.IsTrue(tasks.Cast<Dictionary<string, object>>().Any(t => (string)t["label"] == "[Monocle] Worktrees: Install unity-worktree-cow Skill"));
            Assert.IsTrue(tasks.Cast<Dictionary<string, object>>().Any(t => (string)t["label"] == "[Monocle] Worktrees: Create CoW Worktree (uwt new)"));
            Assert.IsTrue(tasks.Cast<Dictionary<string, object>>().Any(t => (string)t["label"] == "[Monocle] Worktrees: Switch / Open Worktree"));
            Assert.IsTrue(tasks.Cast<Dictionary<string, object>>().Any(t => (string)t["label"] == "[Monocle] Worktrees: Remove CoW Worktree (uwt remove)"));
            Assert.IsTrue(tasks.Cast<Dictionary<string, object>>().Any(t => (string)t["label"] == "[Monocle] Worktrees: Refresh Golden Snapshot (uwt seed)"));
            Assert.IsTrue(tasks.Cast<Dictionary<string, object>>().Any(t => (string)t["label"] == "[Monocle] Worktrees: Sanitize Current Worktree (--worktree-init)"));

            List<object> debugConfigs = MonocleWorkspaceSync.LoadExistingJsonArray(Path.Combine(zedDir, "debug.json"));
            Assert.AreEqual(1, debugConfigs.Count);
            Assert.AreEqual("unity", ((Dictionary<string, object>)debugConfigs[0])["adapter"]);

            // Multi-root CLI open args check:
            // - External packages mount as space-separated positional roots WITHOUT `--add` (which Zed's trailing_var_arg treats as a file!)
            // - In-project Embedded child folders under <projectRoot>/Packages/* are not redundantly duplicated
            // - Solution files (.sln/.slnx) without a line target are not opened as raw text tabs
            string normRoot = MonocleWorkspaceSync.NormalizePath(_tempDir);
            string externalPkgFull = MonocleWorkspaceSync.NormalizePath(Path.Combine(_tempDir, "..", "com.studio.core_" + Guid.NewGuid().ToString("N")));
            string embeddedPkgFull = MonocleWorkspaceSync.NormalizePath(Path.Combine(_tempDir, "Packages", "com.studio.ui"));
            string scriptFull = MonocleWorkspaceSync.NormalizePath(Path.Combine(_tempDir, "Assets", "Player.cs"));

            string cliArgs = ZedIdeBackend.BuildZedOpenArguments(
                _tempDir,
                new[] { externalPkgFull, embeddedPkgFull },
                scriptFull,
                42,
                7);

            StringAssert.DoesNotContain("--add", cliArgs);
            Assert.AreEqual($"\"{normRoot}\" \"{externalPkgFull}\" \"{scriptFull}:42:7\"", cliArgs);

            string slnxOpenArgs = ZedIdeBackend.BuildZedOpenArguments(
                _tempDir,
                new[] { externalPkgFull },
                Path.Combine(_tempDir, "SampleGame.slnx"),
                line: -1,
                column: -1);
            Assert.AreEqual($"\"{normRoot}\" \"{externalPkgFull}\"", slnxOpenArgs);
        }

        [Test]
        public void ZedIndexLoader_RespectsExcludedWildcardsAndSkipsInProjectOrReadOnlyPackages()
        {
            string siblingBase = Path.Combine(Path.GetTempPath(), "monocle_zed_ext_" + Guid.NewGuid().ToString("N"));
            string externalIncludedDir = Path.Combine(siblingBase, "com.studio.gameplay");
            string externalExcludedDir = Path.Combine(siblingBase, "com.studio.internal.tools");
            string embeddedChildDir = Path.Combine(_tempDir, "Packages", "com.studio.embedded");
            string cachedReadOnlyDir = Path.Combine(_tempDir, "Library", "PackageCache", "com.unity.ugui@2.0.0");

            try
            {
                Directory.CreateDirectory(externalIncludedDir);
                Directory.CreateDirectory(externalExcludedDir);
                Directory.CreateDirectory(embeddedChildDir);
                Directory.CreateDirectory(cachedReadOnlyDir);
                Directory.CreateDirectory(Path.Combine(_tempDir, "ProjectSettings"));
                Directory.CreateDirectory(Path.Combine(_tempDir, "Library", "Monocle"));

                File.WriteAllText(
                    Path.Combine(_tempDir, "ProjectSettings", "Monocle.json"),
                    "{\n  \"excludedPackages\": [\n    \"com.moritzwundke.monocle\",\n    \"com.studio.internal.*\"\n  ]\n}\n",
                    Encoding.UTF8);

                var indexObj = new Dictionary<string, object>
                {
                    ["schemaVersion"] = 2L,
                    ["packages"] = new List<object>
                    {
                        new Dictionary<string, object>
                        {
                            ["name"] = "com.studio.gameplay",
                            ["source"] = "Local",
                            ["isReadOnly"] = false,
                            ["resolvedPath"] = externalIncludedDir
                        },
                        new Dictionary<string, object>
                        {
                            ["name"] = "com.studio.internal.tools",
                            ["source"] = "Local",
                            ["isReadOnly"] = false,
                            ["resolvedPath"] = externalExcludedDir
                        },
                        new Dictionary<string, object>
                        {
                            ["name"] = "com.studio.embedded",
                            ["source"] = "Embedded",
                            ["isReadOnly"] = false,
                            ["resolvedPath"] = embeddedChildDir
                        },
                        new Dictionary<string, object>
                        {
                            ["name"] = "com.unity.ugui",
                            ["source"] = "Registry",
                            ["isReadOnly"] = true,
                            ["resolvedPath"] = cachedReadOnlyDir
                        }
                    }
                };

                File.WriteAllText(
                    Path.Combine(_tempDir, "Library", "Monocle", "upm-packages.json"),
                    MonocleWorkspaceSync.MiniJson.Serialize(indexObj, pretty: true) + "\n",
                    Encoding.UTF8);

                List<string> loaded = ZedIdeBackend.LoadExternalEditablePackagePathsFromIndex(_tempDir);
                Assert.AreEqual(1, loaded.Count);
                Assert.AreEqual(MonocleWorkspaceSync.NormalizePath(externalIncludedDir), loaded[0]);

                // ResolveZedExtraWorktreeRoots mounts BOTH the external Local package AND the `UPM Packages` hub
                // containing all non-excluded packages (Local + Embedded + ReadOnly Registry)
                List<string> allZedRoots = ZedIdeBackend.ResolveZedExtraWorktreeRoots(_tempDir);
                string expectedHubDir = MonocleWorkspaceSync.GetZedUpmPackagesHubDirectory(_tempDir);
                Assert.AreEqual(2, allZedRoots.Count);
                Assert.AreEqual(MonocleWorkspaceSync.NormalizePath(externalIncludedDir), allZedRoots[0]);
                Assert.AreEqual(MonocleWorkspaceSync.NormalizePath(expectedHubDir), allZedRoots[1]);

                Assert.IsTrue(Directory.Exists(Path.Combine(expectedHubDir, "[UPM] com.studio.gameplay")));
                Assert.IsTrue(Directory.Exists(Path.Combine(expectedHubDir, "[UPM] com.studio.embedded")));
                Assert.IsTrue(Directory.Exists(Path.Combine(expectedHubDir, "[UPM] 🔒 com.unity.ugui")));
                Assert.IsFalse(Directory.Exists(Path.Combine(expectedHubDir, "[UPM] com.studio.internal.tools")));

                // Pruning a removed package (AND a dangling symlink whose PackageCache folder Unity deleted)
                // must unlink ONLY the symlink inside `UPM Packages` and NEVER delete target files!
                string preciousEmbeddedFile = Path.Combine(embeddedChildDir, "PreciousSource.cs");
                File.WriteAllText(preciousEmbeddedFile, "public class PreciousSource {}\n", Encoding.UTF8);
                Directory.Delete(cachedReadOnlyDir, recursive: true); // makes `[UPM] 🔒 com.unity.ugui` a dangling symlink

                File.WriteAllText(
                    Path.Combine(_tempDir, "ProjectSettings", "Monocle.json"),
                    "{\n  \"includeEmbeddedPackages\": false,\n  \"excludedPackages\": [\n    \"com.moritzwundke.monocle\",\n    \"com.studio.internal.*\"\n  ]\n}\n",
                    Encoding.UTF8);

                ZedIdeBackend.ResolveZedExtraWorktreeRoots(_tempDir);
                Assert.IsFalse(Directory.Exists(Path.Combine(expectedHubDir, "[UPM] com.studio.embedded")));
                Assert.IsFalse(ZedIdeBackend.TryReadPosixSymlinkTarget(Path.Combine(expectedHubDir, "[UPM] 🔒 com.unity.ugui"), out _));
                Assert.IsTrue(File.Exists(preciousEmbeddedFile), "Unlinking UPM hub symlink must NEVER delete target package files!");
            }
            finally
            {
                if (Directory.Exists(siblingBase))
                {
                    try { Directory.Delete(siblingBase, recursive: true); } catch { }
                }
            }
        }

        [Test]
        public void RscodeAndVsCode_UseAppropriateDebugTypesAndLeaveZedFilesUntouched()
        {
            string zedMarker = Path.Combine(_tempDir, ".zed", "settings.json");
            Directory.CreateDirectory(Path.GetDirectoryName(zedMarker)!);
            File.WriteAllText(zedMarker, "{ \"keep\": true }\n", Encoding.UTF8);

            var rscodeBackend = new RscodeBackend();
            var rscodeCtx = new MonocleSyncContext(
                target: MonocleIdeRouter.BuildTarget("rscode"),
                projectRoot: _tempDir,
                projectName: "Arena",
                solutionPath: Path.Combine(_tempDir, "Arena.sln"),
                solutionFileName: "Arena.sln",
                isManualSync: true,
                silent: true);

            bool changed = rscodeBackend.SyncWorkspace(rscodeCtx, out _);
            Assert.IsTrue(changed);

            string wsPath = Path.Combine(_tempDir, "Arena.code-workspace");
            Assert.IsTrue(File.Exists(wsPath));
            Dictionary<string, object> wsObj = MonocleWorkspaceSync.LoadExistingJsonObject(wsPath);
            var launch = (Dictionary<string, object>)wsObj["launch"];
            var configs = (List<object>)launch["configurations"];
            Assert.AreEqual(1, configs.Count);
            Assert.AreEqual("unity", ((Dictionary<string, object>)configs[0])["type"]);

            // Switching back to standard VS Code must NOT duplicate the existing "unity" attach config or touch .zed/settings.json
            var vsCodeBackend = new VsCodeCompatibleBackend();
            var vsCtx = new MonocleSyncContext(
                target: MonocleIdeRouter.BuildTarget("code"),
                projectRoot: _tempDir,
                projectName: "Arena",
                solutionPath: Path.Combine(_tempDir, "Arena.sln"),
                solutionFileName: "Arena.sln",
                isManualSync: true,
                silent: true);

            vsCodeBackend.SyncWorkspace(vsCtx, out _);
            Dictionary<string, object> wsAfter = MonocleWorkspaceSync.LoadExistingJsonObject(wsPath);
            var configsAfter = (List<object>)((Dictionary<string, object>)wsAfter["launch"])["configurations"];
            Assert.AreEqual(1, configsAfter.Count);
            Assert.AreEqual("{ \"keep\": true }\n", File.ReadAllText(zedMarker, Encoding.UTF8));
        }

        [Test]
        public void RscodeCliBootstrap_EnablesHeadlessNodeCliForNativeBinariesSkipsWrapperScriptsAndDeduplicatesSymlinks()
        {
            string binDir = Path.Combine(_tempDir, "fake_bin");
            string libDir = Path.Combine(_tempDir, "fake_lib");
            string wrapperDir = Path.Combine(_tempDir, "fake_wrappers");
            Directory.CreateDirectory(binDir);
            Directory.CreateDirectory(libDir);
            Directory.CreateDirectory(wrapperDir);

            // 1. Native ELF/Mach-O RSCode binary requires ELECTRON_RUN_AS_NODE=1 and "app/out/cli.js" argv[1]
            string nativeRscode = Path.Combine(libDir, "rscode");
            File.WriteAllBytes(nativeRscode, new byte[] { 0x7F, (byte)'E', (byte)'L', (byte)'F', 0x02, 0x01 });

            Assert.IsTrue(MonocleWorkspaceSync.RequiresRscodeNodeCliBootstrap(nativeRscode, nativeRscode));
            System.Diagnostics.ProcessStartInfo installPsi = MonocleWorkspaceSync.BuildEditorCliStartInfo(
                nativeRscode,
                "--install-extension \"/tmp/monocle-vscode-0.9.0.vsix\" --force",
                workingDirectory: null,
                redirectOutput: true);
            Assert.AreEqual(nativeRscode, installPsi.FileName);
            Assert.AreEqual(
                "\"app/out/cli.js\" --install-extension \"/tmp/monocle-vscode-0.9.0.vsix\" --force",
                installPsi.Arguments);
            CollectionAssert.Contains(installPsi.Environment.Keys, "ELECTRON_RUN_AS_NODE");
            Assert.AreEqual("1", installPsi.Environment["ELECTRON_RUN_AS_NODE"]);

            // Native Windows PE (rscode.exe) and macOS Mach-O (RSCode) executables also bootstrap CLI mode
            string nativeRscodeExe = Path.Combine(libDir, "rscode.exe");
            File.WriteAllBytes(nativeRscodeExe, new byte[] { (byte)'M', (byte)'Z', 0x90, 0x00 });
            Assert.IsTrue(MonocleWorkspaceSync.RequiresRscodeNodeCliBootstrap(nativeRscodeExe, nativeRscodeExe));

            string macMachORscode = Path.Combine(libDir, "rscode-insiders");
            File.WriteAllBytes(macMachORscode, new byte[] { 0xCF, 0xFA, 0xED, 0xFE, 0x0C, 0x00 });
            Assert.IsTrue(MonocleWorkspaceSync.RequiresRscodeNodeCliBootstrap(macMachORscode, macMachORscode));

            // 2. Shell (#!) and Windows (.cmd) wrapper scripts already invoke cli.js — must NOT double-prepend
            string shellWrapperRscode = Path.Combine(wrapperDir, "rscode");
            File.WriteAllText(shellWrapperRscode, "#!/usr/bin/env bash\nexec /usr/lib/rscode/rscode \"$@\"\n", Encoding.UTF8);
            Assert.IsFalse(MonocleWorkspaceSync.RequiresRscodeNodeCliBootstrap(shellWrapperRscode, shellWrapperRscode));
            System.Diagnostics.ProcessStartInfo wrapperPsi = MonocleWorkspaceSync.BuildEditorCliStartInfo(
                shellWrapperRscode,
                "--install-extension \"/tmp/monocle.vsix\" --force",
                workingDirectory: null,
                redirectOutput: true);
            Assert.AreEqual("--install-extension \"/tmp/monocle.vsix\" --force", wrapperPsi.Arguments);

            string cmdWrapperRscode = Path.Combine(wrapperDir, "rscode.cmd");
            File.WriteAllText(cmdWrapperRscode, "@echo off\r\n", Encoding.UTF8);
            Assert.IsFalse(MonocleWorkspaceSync.RequiresRscodeNodeCliBootstrap(cmdWrapperRscode, cmdWrapperRscode));

            // 3. Non-RSCode native binaries (e.g. code / zed) must never receive RSCode CLI bootstrap flags
            string nativeCode = Path.Combine(libDir, "code");
            File.WriteAllBytes(nativeCode, new byte[] { 0x7F, (byte)'E', (byte)'L', (byte)'F', 0x02, 0x01 });
            Assert.IsFalse(MonocleWorkspaceSync.RequiresRscodeNodeCliBootstrap(nativeCode, nativeCode));

            // 4. PATH + symlink deduplication ensures configured "/usr/bin/rscode", physical "/usr/lib/rscode/rscode",
            //    and bare "rscode" on PATH are never executed twice
            string pathRscodeEntry = Path.Combine(binDir, "rscode");
            bool createdSymlink = false;
            if (!MonocleWorkspaceSync.IsWindows)
            {
                try
                {
                    using var ln = System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo
                    {
                        FileName = "/bin/ln",
                        Arguments = $"-s \"{nativeRscode}\" \"{pathRscodeEntry}\"",
                        UseShellExecute = false,
                        CreateNoWindow = true
                    });
                    createdSymlink = ln != null && ln.WaitForExit(3000) && ln.ExitCode == 0 && File.Exists(pathRscodeEntry);
                }
                catch
                {
                    createdSymlink = false;
                }
            }
            if (!createdSymlink)
            {
                File.WriteAllBytes(pathRscodeEntry, new byte[] { 0x7F, (byte)'E', (byte)'L', (byte)'F', 0x02, 0x01 });
            }

            var tried = new HashSet<string>(MonocleWorkspaceSync.PathStringComparer);
            Assert.IsTrue(MonocleWorkspaceSync.TryRegisterTriedEditorBinary(tried, pathRscodeEntry, out string firstResolved, binDir));
            Assert.AreEqual(MonocleWorkspaceSync.NormalizePath(pathRscodeEntry), firstResolved);

            // Bare "rscode" resolved against PATH -> binDir/rscode must be skipped as already tried
            Assert.IsFalse(MonocleWorkspaceSync.TryRegisterTriedEditorBinary(tried, "rscode", out _, binDir));

            if (createdSymlink)
            {
                // Underlying symlink target libDir/rscode must also be skipped AND still recognize native RSCode CLI bootstrap
                Assert.IsFalse(MonocleWorkspaceSync.TryRegisterTriedEditorBinary(tried, nativeRscode, out _, binDir));
                Assert.IsTrue(MonocleWorkspaceSync.RequiresRscodeNodeCliBootstrap(pathRscodeEntry, firstResolved));
            }
        }

        [Test]
        public void BuildVsixArchive_BundlesExtensionPngIconAndVsixManifestIconAssets()
        {
            string projectRoot = Directory.GetCurrentDirectory();
            string extSourceDir = MonocleWorkspaceSync.ResolveMonocleExtensionSourceDir(projectRoot);
            Assert.IsFalse(string.IsNullOrEmpty(extSourceDir), "Expected live VSCodeExtension~ directory.");

            string vsixPath = MonocleWorkspaceSync.BuildVsixArchive(_tempDir, extSourceDir, out string extVersion);
            Assert.IsFalse(string.IsNullOrEmpty(extVersion));
            Assert.IsTrue(File.Exists(vsixPath));

            using (ZipArchive zip = ZipFile.OpenRead(vsixPath))
            {
                ZipArchiveEntry contentTypesEntry = zip.GetEntry("[Content_Types].xml");
                Assert.IsNotNull(contentTypesEntry);
                using (var ctReader = new StreamReader(contentTypesEntry.Open(), Encoding.UTF8))
                {
                    string ctXml = ctReader.ReadToEnd();
                    StringAssert.Contains("Extension=\".png\" ContentType=\"image/png\"", ctXml);
                }

                ZipArchiveEntry manifestEntry = zip.GetEntry("extension.vsixmanifest");
                Assert.IsNotNull(manifestEntry);
                using (var mfReader = new StreamReader(manifestEntry.Open(), Encoding.UTF8))
                {
                    string mfXml = mfReader.ReadToEnd();
                    StringAssert.Contains("<Icon>extension/icon.png</Icon>", mfXml);
                    StringAssert.Contains(
                        "<Asset Type=\"Microsoft.VisualStudio.Services.Icons.Default\" Path=\"extension/icon.png\" Addressable=\"true\" />",
                        mfXml);
                }

                ZipArchiveEntry iconEntry = zip.GetEntry("extension/icon.png");
                Assert.IsNotNull(iconEntry, "Expected extension/icon.png packaged inside VSIX.");
                using Stream iconStream = iconEntry.Open();
                byte[] header = new byte[8];
                Assert.AreEqual(8, iconStream.Read(header, 0, 8));
                CollectionAssert.AreEqual(new byte[] { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A }, header);
            }
        }

        [Test]
        public void ShowLibraryFolder_TogglesGranularBinaryCacheExclusionsAcrossZedAndVsCodeIncludingDotVsCodeOverride()
        {
            // Seed VSTUC-style .vscode/settings.json hiding "Library/" and Zed settings hiding "**/Library/**"
            string dotVsCodeSettings = Path.Combine(_tempDir, ".vscode", "settings.json");
            Directory.CreateDirectory(Path.GetDirectoryName(dotVsCodeSettings)!);
            File.WriteAllText(
                dotVsCodeSettings,
                "{\n  \"files.exclude\": {\n    \"**/*.meta\": true,\n    \"Library/\": true,\n    \"**/[Ll]ibrary\": true\n  }\n}\n",
                Encoding.UTF8);

            string zedSettingsPath = Path.Combine(_tempDir, ".zed", "settings.json");
            Directory.CreateDirectory(Path.GetDirectoryName(zedSettingsPath)!);
            File.WriteAllText(
                zedSettingsPath,
                "{\n  \"file_scan_exclusions\": [\"**/Library/**\", \"**/CustomKeep/**\"]\n}\n",
                Encoding.UTF8);

            var vsBackend = new VsCodeCompatibleBackend();

            // 1. Default showLibraryFolder = true -> reveals Library/ in both .code-workspace & .vscode/settings.json while excluding heavy caches
            var vsShowCtx = new MonocleSyncContext(
                target: MonocleIdeRouter.BuildTarget("code"),
                projectRoot: _tempDir,
                projectName: "LibDemo",
                solutionPath: Path.Combine(_tempDir, "LibDemo.slnx"),
                solutionFileName: "LibDemo.slnx",
                isManualSync: true,
                silent: true,
                showLibraryFolder: true);

            Assert.IsTrue(vsBackend.SyncWorkspace(vsShowCtx, out _));
            Assert.IsFalse(vsBackend.SyncWorkspace(vsShowCtx, out _)); // Idempotent second pass

            Dictionary<string, object> wsShown = MonocleWorkspaceSync.LoadExistingJsonObject(Path.Combine(_tempDir, "LibDemo.code-workspace"));
            var wsFilesExcl = (Dictionary<string, object>)((Dictionary<string, object>)wsShown["settings"])["files.exclude"];
            Assert.AreEqual(false, wsFilesExcl["Library/"]);
            Assert.AreEqual(true, wsFilesExcl["**/Library/Artifacts"]);
            Assert.AreEqual(true, wsFilesExcl["**/Library/Bee"]);

            Dictionary<string, object> folderShown = MonocleWorkspaceSync.LoadExistingJsonObject(dotVsCodeSettings);
            var folderFilesExcl = (Dictionary<string, object>)folderShown["files.exclude"];
            Assert.AreEqual(false, folderFilesExcl["Library/"]);
            Assert.AreEqual(false, folderFilesExcl["**/[Ll]ibrary"]);
            Assert.AreEqual(true, folderFilesExcl["**/Library/Artifacts"]);

            var zedShowCtx = new MonocleSyncContext(
                target: MonocleIdeRouter.BuildTarget("/Applications/Zed.app"),
                projectRoot: _tempDir,
                projectName: "LibDemo",
                solutionPath: Path.Combine(_tempDir, "LibDemo.slnx"),
                solutionFileName: "LibDemo.slnx",
                isManualSync: true,
                silent: true,
                showLibraryFolder: true);

            Assert.IsTrue(ZedIdeBackend.SyncZedWorkspaceFiles(zedShowCtx, out _));
            var zedExclShown = ((List<object>)MonocleWorkspaceSync.LoadExistingJsonObject(zedSettingsPath)["file_scan_exclusions"]).Cast<string>().ToList();
            CollectionAssert.DoesNotContain(zedExclShown, "**/Library/**");
            CollectionAssert.Contains(zedExclShown, "**/Library/Artifacts/**");
            CollectionAssert.Contains(zedExclShown, "**/Library/Bee/**");
            CollectionAssert.Contains(zedExclShown, "**/CustomKeep/**");

            // 2. Toggling showLibraryFolder = false -> hides whole Library/ cleanly and removes granular binary-cache keys
            var vsHideCtx = new MonocleSyncContext(
                target: MonocleIdeRouter.BuildTarget("code"),
                projectRoot: _tempDir,
                projectName: "LibDemo",
                solutionPath: Path.Combine(_tempDir, "LibDemo.slnx"),
                solutionFileName: "LibDemo.slnx",
                isManualSync: true,
                silent: true,
                showLibraryFolder: false);

            Assert.IsTrue(vsBackend.SyncWorkspace(vsHideCtx, out _));
            var wsFilesExclHidden = (Dictionary<string, object>)((Dictionary<string, object>)MonocleWorkspaceSync
                .LoadExistingJsonObject(Path.Combine(_tempDir, "LibDemo.code-workspace"))["settings"])["files.exclude"];
            Assert.AreEqual(true, wsFilesExclHidden["Library/"]);
            Assert.IsFalse(wsFilesExclHidden.ContainsKey("**/Library/Artifacts"));

            var folderFilesExclHidden = (Dictionary<string, object>)MonocleWorkspaceSync.LoadExistingJsonObject(dotVsCodeSettings)["files.exclude"];
            Assert.AreEqual(true, folderFilesExclHidden["Library/"]);
            Assert.IsFalse(folderFilesExclHidden.ContainsKey("**/Library/Artifacts"));

            var zedHideCtx = new MonocleSyncContext(
                target: MonocleIdeRouter.BuildTarget("/Applications/Zed.app"),
                projectRoot: _tempDir,
                projectName: "LibDemo",
                solutionPath: Path.Combine(_tempDir, "LibDemo.slnx"),
                solutionFileName: "LibDemo.slnx",
                isManualSync: true,
                silent: true,
                showLibraryFolder: false);

            Assert.IsTrue(ZedIdeBackend.SyncZedWorkspaceFiles(zedHideCtx, out _));
            var zedExclHidden = ((List<object>)MonocleWorkspaceSync.LoadExistingJsonObject(zedSettingsPath)["file_scan_exclusions"]).Cast<string>().ToList();
            CollectionAssert.Contains(zedExclHidden, "**/Library/**");
            CollectionAssert.DoesNotContain(zedExclHidden, "**/Library/Artifacts/**");
            CollectionAssert.Contains(zedExclHidden, "**/CustomKeep/**");
        }

        [Test]
        public void CsprojGeneratorBridge_ResolvesUnityVisualStudioEditorAssemblyAndBindsSdkGeneratorFactory()
        {
            // Verify fallback type-based & assembly-name discovery binds GeneratorFactory.GetInstance(GeneratorStyle.SDK)
            System.Reflection.Assembly testAsm = typeof(MonocleMultiIdePluginTests).Assembly;
            System.Reflection.Assembly located = MonocleCsprojGeneratorBridge.FindVstuAssembly(new[] { testAsm });
            Assert.AreSame(testAsm, located);
            Assert.IsTrue(MonocleCsprojGeneratorBridge.TryBindGeneratorFromAssembly(located));
            Assert.AreEqual(
                MonocleCsprojGeneratorBridge.GenerationFlags.Embedded | MonocleCsprojGeneratorBridge.GenerationFlags.Local,
                MonocleCsprojGeneratorBridge.ReadCurrentFlags());

            MonocleCsprojGeneratorBridge.ToggleFlag(
                MonocleCsprojGeneratorBridge.GenerationFlags.Registry,
                MonocleCsprojGeneratorBridge.ReadCurrentFlags());
            Assert.AreEqual(
                MonocleCsprojGeneratorBridge.GenerationFlags.Embedded |
                MonocleCsprojGeneratorBridge.GenerationFlags.Local |
                MonocleCsprojGeneratorBridge.GenerationFlags.Registry,
                MonocleCsprojGeneratorBridge.ReadCurrentFlags());
        }

        [Test]
        public void ExternalCodeEditor_PreventsVstuRegexFromHijackingRscodeAndKeepsDropdownNamesStable()
        {
            object self = MonocleExternalCodeEditor.Instance;
            var fakeVstu = new Microsoft.Unity.VisualStudio.Editor.VisualStudioEditor();
            var fakeDefault = new DefaultExternalCodeEditor();
            var dedicatedThirdParty = new DedicatedRscodePluginEditor();

            // Must NOT yield RSCode to com.unity.ide.visualstudio's greedy `.*Code.*.app$` regex or DefaultExternalCodeEditor
            Assert.IsFalse(MonocleExternalCodeEditor.ShouldYieldToOtherCodeEditor(fakeVstu, self));
            Assert.IsFalse(MonocleExternalCodeEditor.ShouldYieldToOtherCodeEditor(fakeDefault, self));
            Assert.IsFalse(MonocleExternalCodeEditor.ShouldYieldToOtherCodeEditor(self, self));

            // Still yields cleanly if a dedicated third-party IExternalCodeEditor package is installed
            Assert.IsTrue(MonocleExternalCodeEditor.ShouldYieldToOtherCodeEditor(dedicatedThirdParty, self));

            var registry = new List<object> { fakeVstu, fakeDefault, self };
            Assert.IsTrue(MonocleExternalCodeEditor.PrioritizeEditorInList(registry, self));
            Assert.AreSame(self, registry[0]);
            Assert.AreSame(fakeVstu, registry[1]);
            Assert.IsFalse(MonocleExternalCodeEditor.PrioritizeEditorInList(registry, self));

            Assert.AreEqual("RSCode (Monocle)", MonocleExternalCodeEditor.FormatMonocleInstallationName("RSCode"));
            Assert.AreEqual("Zed Preview (Monocle)", MonocleExternalCodeEditor.FormatMonocleInstallationName("Zed Preview"));
            Assert.AreEqual("Zed (Monocle)", MonocleExternalCodeEditor.FormatMonocleInstallationName("Zed (Monocle)"));
        }

        [Test]
        public void ZedRoslynAnalyzerScope_MatchesUnityAnalyzersAndStyleGuideMode()
        {
            var settings = new Dictionary<string, object>();
            MonocleEditorTarget zedTarget = MonocleIdeRouter.BuildTarget("/Applications/Zed.app");

            MonocleSyncContext MakeCtx(bool enableAnalyzers, bool styleActive) => new MonocleSyncContext(
                target: zedTarget,
                projectRoot: _tempDir,
                projectName: "SampleGame",
                solutionPath: Path.Combine(_tempDir, "SampleGame.slnx"),
                solutionFileName: "SampleGame.slnx",
                isManualSync: false,
                silent: true,
                enableUnityRoslynAnalyzers: enableAnalyzers,
                styleGuideActive: styleActive);

            // Default (Unity analyzers enabled, Style Guide inactive) -> "openFiles" analyzer scope, "fullSolution" compiler scope,
            // and .NET 10+ FileBasedProgramsProjectSystem disabled so unclaimed / startup Unity scripts never emit false MonoBehaviour errors
            ZedIdeBackend.ConfigureZedSettingsObject(settings, MakeCtx(enableAnalyzers: true, styleActive: false));
            var roslynSettings = (Dictionary<string, object>)((Dictionary<string, object>)((Dictionary<string, object>)settings["lsp"])["roslyn"])["settings"];
            var bg = (Dictionary<string, object>)roslynSettings["csharp|background_analysis"];
            Assert.AreEqual("openFiles", bg["dotnet_analyzer_diagnostics_scope"]);
            Assert.AreEqual("fullSolution", bg["dotnet_compiler_diagnostics_scope"]);
            var csharpProj = (Dictionary<string, object>)roslynSettings["csharp|projects"];
            Assert.AreEqual(false, csharpProj["dotnet_enable_file_based_programs"]);
            Assert.AreEqual(false, csharpProj["dotnet_enable_file_based_programs_when_ambiguous"]);

            // Migrates legacy `["roslyn", "..."]` lists in existing `.zed/settings.json` to negate `!omnisharp` & `!csharp-ls`
            var legacySettings = new Dictionary<string, object>
            {
                ["languages"] = new Dictionary<string, object>
                {
                    ["CSharp"] = new Dictionary<string, object>
                    {
                        ["language_servers"] = new List<object> { "roslyn", "..." }
                    }
                }
            };
            ZedIdeBackend.ConfigureZedSettingsObject(legacySettings, MakeCtx(enableAnalyzers: true, styleActive: false));
            var migratedServers = ((List<object>)((Dictionary<string, object>)((Dictionary<string, object>)legacySettings["languages"])["CSharp"])["language_servers"]).Cast<string>().ToList();
            CollectionAssert.AreEqual(new[] { "roslyn", "!omnisharp", "!csharp-ls", "..." }, migratedServers);

            // Style Guide active -> upgrades analyzer scope to "fullSolution"
            ZedIdeBackend.ConfigureZedSettingsObject(settings, MakeCtx(enableAnalyzers: true, styleActive: true));
            Assert.AreEqual("fullSolution", bg["dotnet_analyzer_diagnostics_scope"]);

            // Both disabled -> pure Unity compiler diagnostics ("none" analyzer scope)
            ZedIdeBackend.ConfigureZedSettingsObject(settings, MakeCtx(enableAnalyzers: false, styleActive: false));
            Assert.AreEqual("none", bg["dotnet_analyzer_diagnostics_scope"]);
            Assert.AreEqual("fullSolution", bg["dotnet_compiler_diagnostics_scope"]);

            // Multi-worktree Roslyn solution pinning writes dotnet.defaultSolution in <ProjectRoot>/.vscode/settings.json
            // and "disable" in UPM Packages/.vscode/settings.json so --autoLoadProjects never falls back to scanning UPM packages
            string pkgDir = Path.Combine(_tempDir, "Library", "PackageCache", "com.unity.ugui@2.0.0");
            Directory.CreateDirectory(pkgDir);
            var fullZedCtx = new MonocleSyncContext(
                target: zedTarget,
                projectRoot: _tempDir,
                projectName: "SampleGame",
                solutionPath: Path.Combine(_tempDir, "SampleGame.slnx"),
                solutionFileName: "SampleGame.slnx",
                isManualSync: true,
                silent: true,
                mountedPackages: new[]
                {
                    new MonocleMountedPackage("com.unity.ugui", "Unity UI", pkgDir, "Library/PackageCache/com.unity.ugui@2.0.0", isReadOnly: true, isDirectDependency: true, isExternalToProjectRoot: false)
                });

            ZedIdeBackend.SyncZedWorkspaceFiles(fullZedCtx, out _, out int hubCount);
            Assert.AreEqual(1, hubCount);

            var rootVsSettings = MonocleWorkspaceSync.LoadExistingJsonObject(Path.Combine(_tempDir, ".vscode", "settings.json"));
            Assert.AreEqual("SampleGame.slnx", rootVsSettings["dotnet.defaultSolution"]);
            Assert.AreEqual(false, rootVsSettings["dotnet.enableWorkspaceBasedDevelopment"]);

            string hubDir = MonocleWorkspaceSync.GetZedUpmPackagesHubDirectory(_tempDir);
            var hubVsSettings = MonocleWorkspaceSync.LoadExistingJsonObject(Path.Combine(hubDir, ".vscode", "settings.json"));
            Assert.AreEqual("disable", hubVsSettings["dotnet.defaultSolution"]);
        }

        [Test]
        public void ZedExtensionInstaller_InstallsPrebuiltWasmUpsertsIndexJsonUnlinksStaleSymlinkAndActivatesLsp()
        {
            // Layout matching real Zed: <zedExtsRoot>/installed and <zedExtsRoot>/index.json
            string zedExtsRoot = Path.Combine(Path.GetTempPath(), "monocle_zed_ext_root_" + Guid.NewGuid().ToString("N"));
            string zedInstalledDir = Path.Combine(zedExtsRoot, "installed");
            string oldDevExtTarget = Path.Combine(Path.GetTempPath(), "monocle_old_dev_ext_" + Guid.NewGuid().ToString("N"));
            string fakeShippedBundle = Path.Combine(Path.GetTempPath(), "monocle_shipped_zed_bundle_" + Guid.NewGuid().ToString("N"));

            try
            {
                Directory.CreateDirectory(zedInstalledDir);
                Directory.CreateDirectory(oldDevExtTarget);
                Directory.CreateDirectory(Path.Combine(fakeShippedBundle, "snippets"));
                MonocleWorkspaceSync.ZedExtensionsDirOverrideForTesting = zedInstalledDir;

                // Seed pre-existing Zed index.json with user's installed 'csharp' extension & languages
                string indexPath = Path.Combine(zedExtsRoot, "index.json");
                File.WriteAllText(
                    indexPath,
                    "{\n  \"extensions\": {\n    \"csharp\": {\n      \"manifest\": { \"id\": \"csharp\", \"version\": \"1.3.0\" },\n      \"dev\": false\n    }\n  },\n  \"themes\": {},\n  \"icon_themes\": {},\n  \"languages\": {\n    \"C#\": { \"extension\": \"csharp\" }\n  }\n}\n",
                    Encoding.UTF8);

                // Seed a pre-synced Zed workspace BEFORE extension is installed (so monocle-unity-lsp is initially absent)
                var ctx = new MonocleSyncContext(
                    target: MonocleIdeRouter.BuildTarget("/Applications/Zed.app"),
                    projectRoot: _tempDir,
                    projectName: "SampleGame",
                    solutionPath: Path.Combine(_tempDir, "SampleGame.slnx"),
                    solutionFileName: "SampleGame.slnx",
                    isManualSync: true,
                    silent: true,
                    mountedPackages: new List<MonocleMountedPackage>());
                ZedIdeBackend.SyncZedWorkspaceFiles(ctx, out _, out _);

                var beforeSettings = MonocleWorkspaceSync.LoadExistingJsonObject(Path.Combine(_tempDir, ".zed", "settings.json"));
                var beforeCsharpServers = ((List<object>)((Dictionary<string, object>)((Dictionary<string, object>)beforeSettings["languages"])["CSharp"])["language_servers"]).Cast<string>().ToList();
                CollectionAssert.DoesNotContain(beforeCsharpServers, "monocle-unity-lsp");

                // Simulate a leftover POSIX symlink at `installed/monocle-unity` from an older `zed: install dev extension`
                string preciousOldDevFile = Path.Combine(oldDevExtTarget, "keep_me.rs");
                File.WriteAllText(preciousOldDevFile, "// user dev source must never be deleted\n", Encoding.UTF8);
                if (!MonocleWorkspaceSync.IsWindows)
                {
                    string staleLink = Path.Combine(zedInstalledDir, "monocle-unity");
                    ZedIdeBackend.TryRemoveDirectoryLinkOnly(staleLink);
                    var lnPsi = new System.Diagnostics.ProcessStartInfo
                    {
                        FileName = "/bin/ln",
                        Arguments = $"-s \"{oldDevExtTarget}\" \"{staleLink}\"",
                        UseShellExecute = false,
                        CreateNoWindow = true
                    };
                    using (var lnProc = System.Diagnostics.Process.Start(lnPsi))
                    {
                        lnProc?.WaitForExit(5000);
                    }
                }

                // Stage a synthetic shipped bundle with valid extension.toml, snippets, and zed:api-version 0.7.0 Wasm bytes
                File.WriteAllText(
                    Path.Combine(fakeShippedBundle, "extension.toml"),
                    "id = \"monocle-unity\"\nname = \"Monocle Unity\"\nversion = \"0.8.0\"\nschema_version = 1\nauthors = [\"Moritz Wundke\"]\ndescription = \"Unity & UPM intelligence for Zed.\"\nrepository = \"https://github.com/moritz-wundke/monocle\"\nsnippets = [\"./snippets/csharp.json\", \"./snippets/json.json\"]\n\n[language_servers.monocle-unity-lsp]\nname = \"Monocle Unity LSP\"\nlanguages = [\"CSharp\", \"JSON\"]\n",
                    Encoding.UTF8);
                File.WriteAllText(Path.Combine(fakeShippedBundle, "snippets", "csharp.json"), "{}\n", Encoding.UTF8);
                File.WriteAllText(Path.Combine(fakeShippedBundle, "snippets", "json.json"), "{}\n", Encoding.UTF8);

                var fakeWasm = new List<byte>();
                fakeWasm.AddRange(new byte[] { 0x00, 0x61, 0x73, 0x6D, 0x0D, 0x00, 0x01, 0x00 });
                fakeWasm.AddRange(Encoding.ASCII.GetBytes("zed:api-version"));
                fakeWasm.AddRange(new byte[] { 0x00, 0x00, 0x00, 0x07, 0x00, 0x00 });
                File.WriteAllBytes(Path.Combine(fakeShippedBundle, "extension.wasm"), fakeWasm.ToArray());

                Assert.AreEqual("0.7.0", ZedIdeBackend.TryReadZedWasmApiVersion(Path.Combine(fakeShippedBundle, "extension.wasm")));

                // Execute one-click Zed extension installer
                bool ok = ZedIdeBackend.TryInstallOrUpdateZedExtension(
                    _tempDir,
                    out string installedVer,
                    out string statusMsg,
                    sourceBundleOverride: fakeShippedBundle);

                Assert.IsTrue(ok, statusMsg);
                Assert.AreEqual("0.8.0", installedVer);
                Assert.IsTrue(MonocleWorkspaceSync.IsMonocleZedExtensionInstalled(out string detectedVer));
                Assert.AreEqual("0.8.0", detectedVer);

                // Old dev symlink was safely unlinked without deleting target files
                Assert.IsTrue(File.Exists(preciousOldDevFile));
                Assert.IsFalse(ZedIdeBackend.TryReadPosixSymlinkTarget(Path.Combine(zedInstalledDir, "monocle-unity"), out _));
                Assert.IsTrue(File.Exists(Path.Combine(zedInstalledDir, "monocle-unity", "extension.toml")));
                Assert.IsTrue(File.Exists(Path.Combine(zedInstalledDir, "monocle-unity", "extension.wasm")));
                Assert.IsTrue(File.Exists(Path.Combine(zedInstalledDir, "monocle-unity", "snippets", "csharp.json")));
                Assert.IsTrue(File.Exists(Path.Combine(zedInstalledDir, "monocle-unity", "snippets", "json.json")));

                // Existing user extensions in index.json preserved + monocle-unity upserted cleanly
                var updatedIndex = MonocleWorkspaceSync.LoadExistingJsonObject(indexPath);
                var exts = (Dictionary<string, object>)updatedIndex["extensions"];
                Assert.IsTrue(exts.ContainsKey("csharp"));
                Assert.IsTrue(exts.ContainsKey("monocle-unity"));
                var monocleEntry = (Dictionary<string, object>)exts["monocle-unity"];
                Assert.AreEqual(false, monocleEntry["dev"]);
                var manifest = (Dictionary<string, object>)monocleEntry["manifest"];
                Assert.AreEqual("0.8.0", manifest["version"]);
                Assert.AreEqual("0.7.0", ((Dictionary<string, object>)manifest["lib"])["version"]);
                Assert.IsTrue(((Dictionary<string, object>)manifest["language_servers"]).ContainsKey("monocle-unity-lsp"));

                // Project .zed/settings.json automatically enabled monocle-unity-lsp on CSharp and JSON!
                var afterSettings = MonocleWorkspaceSync.LoadExistingJsonObject(Path.Combine(_tempDir, ".zed", "settings.json"));
                var afterCsharpServers = ((List<object>)((Dictionary<string, object>)((Dictionary<string, object>)afterSettings["languages"])["CSharp"])["language_servers"]).Cast<string>().ToList();
                var afterJsonServers = ((List<object>)((Dictionary<string, object>)((Dictionary<string, object>)afterSettings["languages"])["JSON"])["language_servers"]).Cast<string>().ToList();
                CollectionAssert.Contains(afterCsharpServers, "monocle-unity-lsp");
                CollectionAssert.Contains(afterJsonServers, "monocle-unity-lsp");
            }
            finally
            {
                foreach (string d in new[] { zedExtsRoot, oldDevExtTarget, fakeShippedBundle })
                {
                    if (Directory.Exists(d))
                    {
                        try { Directory.Delete(d, recursive: true); } catch { }
                    }
                }
            }
        }

        [Test]
        public void ExternalZedWorktreeSync_IncludesExcludedLocalPackagesAndRegistersGitInfoExcludeForMonoreposAndGitWorktrees()
        {
            string monorepoRoot = Path.Combine(Path.GetTempPath(), "monocle_ext_monorepo_" + Guid.NewGuid().ToString("N"));
            string pkgA = Path.Combine(monorepoRoot, "packages", "com.studio.gameplay");
            string linkedGitAdmin = Path.Combine(Path.GetTempPath(), "monocle_git_worktree_admin_" + Guid.NewGuid().ToString("N"));
            string worktreeCheckout = Path.Combine(Path.GetTempPath(), "monocle_git_wt_pkg_" + Guid.NewGuid().ToString("N"));

            try
            {
                // 1. Monorepo with standard `.git/` directory
                Directory.CreateDirectory(Path.Combine(monorepoRoot, ".git", "info"));
                File.WriteAllText(Path.Combine(monorepoRoot, ".git", "info", "exclude"), "# git ls-files --others\n*.swp\n", Encoding.UTF8);
                Directory.CreateDirectory(pkgA);

                // 2. Linked `git worktree` package where `.git` is a pointer file with `commondir`
                string wtEntryDir = Path.Combine(linkedGitAdmin, "worktrees", "feat-branch");
                Directory.CreateDirectory(wtEntryDir);
                Directory.CreateDirectory(Path.Combine(linkedGitAdmin, "info"));
                File.WriteAllText(Path.Combine(wtEntryDir, "commondir"), "../..\n", Encoding.UTF8);
                Directory.CreateDirectory(worktreeCheckout);
                File.WriteAllText(Path.Combine(worktreeCheckout, ".git"), $"gitdir: {wtEntryDir}\n", Encoding.UTF8);

                // Record `worktreeCheckout` as `com.moritzwundke.monocle` (excluded by default in SyncConfig) inside upm-packages.json
                Directory.CreateDirectory(Path.Combine(_tempDir, "Library", "Monocle"));
                var upmIdx = new Dictionary<string, object>
                {
                    ["schemaVersion"] = 2L,
                    ["packages"] = new List<object>
                    {
                        new Dictionary<string, object>
                        {
                            ["name"] = "com.moritzwundke.monocle",
                            ["source"] = "Local",
                            ["isReadOnly"] = false,
                            ["resolvedPath"] = worktreeCheckout
                        }
                    }
                };
                File.WriteAllText(
                    Path.Combine(_tempDir, "Library", "Monocle", "upm-packages.json"),
                    MonocleWorkspaceSync.MiniJson.Serialize(upmIdx, pretty: true) + "\n",
                    Encoding.UTF8);

                var mounted = new List<MonocleMountedPackage>
                {
                    new MonocleMountedPackage("com.studio.gameplay", "Gameplay", pkgA, "../../packages/com.studio.gameplay", isReadOnly: false, isDirectDependency: true, isExternalToProjectRoot: true)
                };

                bool first = ZedIdeBackend.SyncExternalEditableWorktreeZedFiles(_tempDir, mounted, "Library/Monocle/mcp/monocle-mcp.js");
                Assert.IsTrue(first);
                bool second = ZedIdeBackend.SyncExternalEditableWorktreeZedFiles(_tempDir, mounted, "Library/Monocle/mcp/monocle-mcp.js");
                Assert.IsFalse(second, "Second identical external worktree sync must be idempotent.");

                // Both the mounted monorepo package AND the excluded-from-hub Local `monocle` checkout receive `.zed/tasks.json`
                Assert.AreEqual(21, MonocleWorkspaceSync.LoadExistingJsonArray(Path.Combine(pkgA, ".zed", "tasks.json")).Count);
                Assert.AreEqual(21, MonocleWorkspaceSync.LoadExistingJsonArray(Path.Combine(worktreeCheckout, ".zed", "tasks.json")).Count);

                // Monorepo `.git/info/exclude` preserves user lines and ignores `/packages/com.studio.gameplay/.zed/tasks.json`
                string monorepoExclude = File.ReadAllText(Path.Combine(monorepoRoot, ".git", "info", "exclude"), Encoding.UTF8);
                StringAssert.Contains("*.swp", monorepoExclude);
                StringAssert.Contains("/packages/com.studio.gameplay/.zed/tasks.json", monorepoExclude);
                StringAssert.Contains("/packages/com.studio.gameplay/.zed/monocle-project.json", monorepoExclude);

                // Linked `git worktree` common admin `info/exclude` ignores `/.zed/tasks.json`
                string commonExclude = File.ReadAllText(Path.Combine(linkedGitAdmin, "info", "exclude"), Encoding.UTF8);
                StringAssert.Contains("/.zed/tasks.json", commonExclude);
                StringAssert.Contains("/.zed/monocle-project.json", commonExclude);
            }
            finally
            {
                foreach (string d in new[] { monorepoRoot, linkedGitAdmin, worktreeCheckout })
                {
                    if (Directory.Exists(d))
                    {
                        try { Directory.Delete(d, recursive: true); } catch { }
                    }
                }
            }
        }

        [Test]
        public void DefaultSyncConfig_EnablesRegisterGitRepositoriesWithoutRemotesWhileRespectingExplicitOptOut()
        {
            Assert.IsTrue(new MonocleWorkspaceSync.SyncConfig().registerGitRepositoriesWithoutRemotes);

            // 1. Fresh project creates ProjectSettings/Monocle.json with registerGitRepositoriesWithoutRemotes = true
            MonocleWorkspaceSync.SyncConfig created = MonocleWorkspaceSync.LoadOrCreateConfig(_tempDir, createIfMissing: true);
            Assert.IsTrue(created.registerGitRepositoriesWithoutRemotes);

            string configPath = Path.Combine(_tempDir, "ProjectSettings", "Monocle.json");
            Assert.IsTrue(File.Exists(configPath));
            Dictionary<string, object> savedJson = MonocleWorkspaceSync.LoadExistingJsonObject(configPath);
            Assert.AreEqual(true, savedJson["registerGitRepositoriesWithoutRemotes"]);

            // 2. Legacy config omitting registerGitRepositoriesWithoutRemotes defaults to true
            File.WriteAllText(
                configPath,
                "{\n  \"registerGitRepositories\": true\n}\n",
                Encoding.UTF8);
            MonocleWorkspaceSync.SyncConfig legacyLoaded = MonocleWorkspaceSync.LoadOrCreateConfig(_tempDir, createIfMissing: false);
            Assert.IsTrue(legacyLoaded.registerGitRepositoriesWithoutRemotes);

            // 3. Explicit opt-out in ProjectSettings/Monocle.json is preserved
            File.WriteAllText(
                configPath,
                "{\n  \"registerGitRepositories\": true,\n  \"registerGitRepositoriesWithoutRemotes\": false\n}\n",
                Encoding.UTF8);
            MonocleWorkspaceSync.SyncConfig optOutLoaded = MonocleWorkspaceSync.LoadOrCreateConfig(_tempDir, createIfMissing: false);
            Assert.IsFalse(optOutLoaded.registerGitRepositoriesWithoutRemotes);
        }

        [Test]
        public void BridgeServer_EnsureBridgeHealthy_SelfHealsDeletedBridgeDiscoveryFileWithoutRestartingListener()
        {
            string tempBridgePath = Path.Combine(_tempDir, "Library", "Monocle", "bridge.json");
            bool wasInitiallyRunning = MonocleBridgeServer.IsRunning;

            try
            {
                if (!MonocleIdeRouter.IsEnabled)
                {
                    MonocleIdeRouter.SetRegisteredBackendsForTesting(new IMonocleIdeBackend[]
                    {
                        new VsCodeCompatibleBackend(),
                        new RscodeBackend(),
                        new ZedIdeBackend()
                    });
                    MonocleIdeRouter.EditorPathProviderOverride = () => "code";
                    MonocleIdeRouter.SyncDispatcherOverride = _ => { };
                    MonocleIdeRouter.RefreshActiveIde(triggerSync: false);
                }

                MonocleBridgeServer.BridgeFilePathOverrideForTesting = tempBridgePath;
                Assert.IsFalse(File.Exists(tempBridgePath));

                // 1. First EnsureBridgeHealthy call ensures listener is running and writes missing bridge.json
                MonocleBridgeServer.EnsureBridgeHealthy();
                Assert.IsTrue(MonocleBridgeServer.IsRunning);
                Assert.IsTrue(File.Exists(tempBridgePath), "Expected EnsureBridgeHealthy to create missing bridge.json.");

                Dictionary<string, object> firstMeta = MonocleWorkspaceSync.LoadExistingJsonObject(tempBridgePath);
                Assert.AreEqual("listening", firstMeta["status"]);
                Assert.AreEqual((long)MonocleBridgeServer.Port, Convert.ToInt64(firstMeta["port"]));
                string firstToken = firstMeta["sessionToken"] as string;
                Assert.IsFalse(string.IsNullOrEmpty(firstToken));

                // 2. Simulate external deletion of bridge.json while Unity remains open -> self-heals same port & sessionToken
                File.Delete(tempBridgePath);
                Assert.IsFalse(File.Exists(tempBridgePath));

                MonocleBridgeServer.EnsureBridgeHealthy();
                Assert.IsTrue(File.Exists(tempBridgePath), "Expected EnsureBridgeHealthy to re-create deleted bridge.json.");

                Dictionary<string, object> healedMeta = MonocleWorkspaceSync.LoadExistingJsonObject(tempBridgePath);
                Assert.AreEqual("listening", healedMeta["status"]);
                Assert.AreEqual((long)MonocleBridgeServer.Port, Convert.ToInt64(healedMeta["port"]));
                Assert.AreEqual(firstToken, healedMeta["sessionToken"]);
            }
            finally
            {
                MonocleBridgeServer.BridgeFilePathOverrideForTesting = null;
                if (!wasInitiallyRunning)
                {
                    MonocleIdeRouter.ResetToProductionState();
                }
                MonocleBridgeServer.EnsureBridgeHealthy();
            }
        }

        private sealed class StubIdeBackend : IMonocleIdeBackend
        {
            private readonly Func<MonocleEditorTarget, bool> _canHandle;
            private readonly Action<MonocleEditorTarget> _onActivated;

            public StubIdeBackend(
                string id,
                int priority,
                Func<MonocleEditorTarget, bool> canHandle,
                Action<MonocleEditorTarget> onActivated = null)
            {
                Id = id;
                DisplayName = id;
                Priority = priority;
                _canHandle = canHandle;
                _onActivated = onActivated;
            }

            public string Id { get; }
            public string DisplayName { get; }
            public int Priority { get; }
            public MonocleIdeCapabilities Capabilities => MonocleIdeCapabilities.WorkspaceSync;

            public bool CanHandle(MonocleEditorTarget target) => _canHandle != null && _canHandle(target);
            public IEnumerable<CodeEditor.Installation> DiscoverInstallations() => Array.Empty<CodeEditor.Installation>();
            public void OnActivated(MonocleEditorTarget target) => _onActivated?.Invoke(target);
            public void OnDeactivated() { }
            public bool SyncWorkspace(MonocleSyncContext context, out string summaryMessage)
            {
                summaryMessage = Id;
                return false;
            }
            public bool TryOpenProject(MonocleEditorTarget target, string projectRoot, string filePath, int line, int column) => false;
            public void InstallOrUpdateExtension(MonocleEditorTarget target, string projectRoot) { }
            public void AppendIdeDiagnostics(MonocleEditorTarget target, string projectRoot, StringBuilder report) { }
            public void DrawSettingsGui(MonocleEditorTarget target) { }
        }

        private sealed class DefaultExternalCodeEditor { }
        private sealed class DedicatedRscodePluginEditor { }
    }
}

// Mirrors com.unity.ide.visualstudio ("Unity.VisualStudio.Editor") internal reflection surface for unit testing
namespace Microsoft.Unity.VisualStudio.Editor
{
    internal sealed class VisualStudioEditor { }
    [System.Flags]
    internal enum ProjectGenerationFlag
    {
        None = 0,
        Embedded = 1,
        Local = 2,
        Registry = 4,
        Git = 8,
        BuiltIn = 16,
        Unknown = 32,
        PlayerAssemblies = 64,
        LocalTarBall = 128
    }

    internal enum GeneratorStyle
    {
        SDK = 1,
        Legacy = 2
    }

    internal interface IAssemblyNameProvider
    {
        ProjectGenerationFlag ProjectGenerationFlag { get; }
        void ToggleProjectGeneration(ProjectGenerationFlag preference);
    }

    internal interface IGenerator
    {
        bool SyncIfNeeded(System.Collections.Generic.IEnumerable<string> affectedFiles, System.Collections.Generic.IEnumerable<string> reimportedFiles);
        void Sync();
        bool HasSolutionBeenGenerated();
        IAssemblyNameProvider AssemblyNameProvider { get; }
    }

    internal sealed class StubAssemblyNameProvider : IAssemblyNameProvider
    {
        public ProjectGenerationFlag ProjectGenerationFlag { get; private set; } =
            ProjectGenerationFlag.Embedded | ProjectGenerationFlag.Local;

        public void ToggleProjectGeneration(ProjectGenerationFlag preference)
        {
            ProjectGenerationFlag ^= preference;
        }
    }

    internal class ProjectGeneration : IGenerator
    {
        public IAssemblyNameProvider AssemblyNameProvider { get; } = new StubAssemblyNameProvider();
        public int SyncCount { get; private set; }
        public void Sync() => SyncCount++;
        public bool SyncIfNeeded(System.Collections.Generic.IEnumerable<string> affectedFiles, System.Collections.Generic.IEnumerable<string> reimportedFiles) => true;
        public bool HasSolutionBeenGenerated() => SyncCount > 0;
    }

    internal sealed class SdkStyleProjectGeneration : ProjectGeneration
    {
    }

    internal static class GeneratorFactory
    {
        public static IGenerator GetInstance(GeneratorStyle style) =>
            style == GeneratorStyle.SDK ? new SdkStyleProjectGeneration() : new ProjectGeneration();
    }
}
