using System;
using System.Collections.Generic;
using System.IO;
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

        [SetUp]
        public void SetUp()
        {
            _tempDir = Path.Combine(Path.GetTempPath(), "monocle_ide_tests_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(_tempDir);
        }

        [TearDown]
        public void TearDown()
        {
            MonocleCsprojGeneratorBridge.ResetForTesting();
            MonocleIdeRouter.ResetToProductionState();
            if (!string.IsNullOrEmpty(_tempDir) && Directory.Exists(_tempDir))
            {
                try
                {
                    Directory.Delete(_tempDir, recursive: true);
                }
                catch
                {
                    // Best-effort temp cleanup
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

            var mounted = new List<MonocleMountedPackage>
            {
                new MonocleMountedPackage(
                    "com.studio.core",
                    "Studio Core",
                    Path.Combine(_tempDir, "..", "com.studio.core"),
                    "../com.studio.core",
                    isReadOnly: false,
                    isDirectDependency: true,
                    isExternalToProjectRoot: true),
                new MonocleMountedPackage(
                    "com.studio.embedded",
                    "Studio Embedded",
                    Path.Combine(_tempDir, "Packages", "com.studio.embedded"),
                    "Packages/com.studio.embedded",
                    isReadOnly: false,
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

            bool firstChanged = ZedIdeBackend.SyncZedWorkspaceFiles(ctx, out int externalWorktrees);
            Assert.IsTrue(firstChanged);
            // Only external editable packages count as extra Zed worktrees; embedded Packages/* stay inside _tempDir
            Assert.AreEqual(1, externalWorktrees);

            // Second identical sync must be idempotent (no unnecessary disk rewrites)
            bool secondChanged = ZedIdeBackend.SyncZedWorkspaceFiles(ctx, out _);
            Assert.IsFalse(secondChanged);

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

            List<object> tasks = MonocleWorkspaceSync.LoadExistingJsonArray(Path.Combine(zedDir, "tasks.json"));
            Assert.AreEqual("Custom User Build", ((Dictionary<string, object>)tasks[0])["label"]);
            Assert.IsTrue(tasks.Count >= 9);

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
