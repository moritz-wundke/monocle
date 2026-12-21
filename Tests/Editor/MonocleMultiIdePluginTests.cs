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

            // Seed user customizations (with JSONC comments) to verify non-destructive preservation
            File.WriteAllText(
                Path.Combine(zedDir, "settings.json"),
                "// Custom user Zed config\n{\n  \"theme\": \"One Dark\",\n  \"file_scan_exclusions\": [\"**/MyCustomScratch/**\"]\n}\n",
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
                    isExternalToProjectRoot: true)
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

            bool firstChanged = ZedIdeBackend.SyncZedWorkspaceFiles(ctx, out int worktrees);
            Assert.IsTrue(firstChanged);
            Assert.AreEqual(1, worktrees);

            // Second identical sync must be idempotent (no unnecessary disk rewrites)
            bool secondChanged = ZedIdeBackend.SyncZedWorkspaceFiles(ctx, out _);
            Assert.IsFalse(secondChanged);

            Dictionary<string, object> settings = MonocleWorkspaceSync.LoadExistingJsonObject(Path.Combine(zedDir, "settings.json"));
            Assert.AreEqual("One Dark", settings["theme"]);

            var exclusions = ((List<object>)settings["file_scan_exclusions"]).Cast<string>().ToList();
            CollectionAssert.Contains(exclusions, "**/MyCustomScratch/**");
            CollectionAssert.Contains(exclusions, "**/*.meta");
            CollectionAssert.Contains(exclusions, "**/Library/**");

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

            // Multi-root CLI open args check
            string pkgFull = MonocleWorkspaceSync.NormalizePath(Path.Combine(_tempDir, "Packages", "com.studio.ui"));
            string scriptFull = MonocleWorkspaceSync.NormalizePath(Path.Combine(_tempDir, "Assets", "Player.cs"));
            string cliArgs = ZedIdeBackend.BuildZedOpenArguments(_tempDir, new[] { pkgFull }, scriptFull, 42, 7);
            StringAssert.Contains($"--add \"{pkgFull}\"", cliArgs);
            StringAssert.EndsWith($"\"{scriptFull}:42:7\"", cliArgs);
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
    }
}
