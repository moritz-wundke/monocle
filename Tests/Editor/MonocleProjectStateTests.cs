using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Security;
using System.Text;
using MoritzWundke.Monocle.Editor.Ide.VsCode;
using MoritzWundke.Monocle.Editor.Ide.Zed;
using NUnit.Framework;
using UnityEditor;
using UnityEditor.PackageManager;

namespace MoritzWundke.Monocle.Editor.Tests
{
    [TestFixture]
    public sealed class MonocleProjectStateTests
    {
        private string _projectRoot;
        private string _fakeHome;
        private string _fakeExtSource;

        [SetUp]
        public void SetUp()
        {
            string baseTemp = Path.Combine(Path.GetTempPath(), "monocle_state_tests_" + Guid.NewGuid().ToString("N"));
            _projectRoot = Path.Combine(baseTemp, "SampleGame");
            _fakeHome = Path.Combine(baseTemp, "Home");
            _fakeExtSource = Path.Combine(baseTemp, "VSCodeExtension~");

            Directory.CreateDirectory(Path.Combine(_projectRoot, "Assets"));
            Directory.CreateDirectory(Path.Combine(_projectRoot, "Packages"));
            Directory.CreateDirectory(Path.Combine(_projectRoot, "ProjectSettings"));
            Directory.CreateDirectory(_fakeHome);
            Directory.CreateDirectory(_fakeExtSource);
            MonocleWorkspaceSync.ZedWorkspacesBaseDirOverrideForTesting = Path.Combine(baseTemp, "ZedWorkspaces");
            MonocleWorkspaceSync.ZedExtensionsDirOverrideForTesting = Path.Combine(baseTemp, "ZedExtensions");

            File.WriteAllText(
                Path.Combine(_projectRoot, "Packages", "manifest.json"),
                "{\n  \"dependencies\": {\n    \"com.moritzwundke.monocle\": \"0.8.0\"\n  }\n}\n",
                Encoding.UTF8);

            File.WriteAllText(
                Path.Combine(_fakeExtSource, "monocle-mcp.js"),
                "// monocle-mcp test bundle v0.8.0\n",
                Encoding.UTF8);
        }

        [TearDown]
        public void TearDown()
        {
            MonocleIdeRouter.ResetToProductionState();
            string parent = Directory.GetParent(_projectRoot)?.FullName;
            if (!string.IsNullOrEmpty(parent) && Directory.Exists(parent))
            {
                try
                {
                    Directory.Delete(parent, recursive: true);
                }
                catch
                {
                    // Best-effort temp cleanup
                }
            }
        }

        [Test]
        public void UnsyncedFreshProject_SurfacesMissingPrerequisitesAndPendingSyncActions()
        {
            Directory.CreateDirectory(Path.Combine(_fakeHome, ".cursor", "extensions"));

            var cfg = MonocleWorkspaceSync.EnsureConfigDefaults(new MonocleWorkspaceSync.SyncConfig());
            var packages = new List<MonoclePackageDescriptor>
            {
                new MonoclePackageDescriptor
                {
                    Name = "com.moritzwundke.monocle",
                    Version = "0.8.0",
                    Source = PackageSource.Registry
                },
                new MonoclePackageDescriptor
                {
                    Name = "com.unity.ide.vscode",
                    Version = "1.2.5",
                    Source = PackageSource.Registry
                }
            };

            MonocleProjectStateSnapshot snap = MonocleProjectStateInspector.Inspect(new MonocleInspectionOptions
            {
                ProjectRoot = _projectRoot,
                Config = cfg,
                Target = MonocleIdeRouter.BuildTarget("/Applications/Cursor.app"),
                ActiveBackend = new VsCodeCompatibleBackend(),
                Packages = packages,
                UnityVersion = "6000.0.40f1",
                BridgeRunning = false,
                UserHomeDirectory = _fakeHome,
                ShippedExtensionVersion = "0.8.0",
                MonocleExtensionSourceDir = _fakeExtSource,
                NodeBinaryPath = "/usr/local/bin/node",
                OverrideNodeBinaryPath = true,
                OverrideUnityCli = true,
                OverrideRigorBinaryPath = true
            });

            Assert.AreEqual(MonocleHealthLevel.Error, snap.OverallHealth);
            Assert.AreEqual(MonocleExtensionInstallStatus.NotInstalled, snap.ExtensionStatus);
            Assert.IsTrue(snap.NeedsExtensionInstallOrUpdate);
            Assert.IsTrue(snap.NeedsAnalyzerInstall);
            Assert.IsTrue(snap.NeedsWorkspaceSync);
            Assert.IsTrue(snap.NeedsAgentSync);
            Assert.IsTrue(snap.NeedsBridgeApply);

            string[] actionIds = snap.PendingActions.Select(a => a.ActionId).ToArray();
            CollectionAssert.Contains(actionIds, MonocleProjectStateInspector.ActionInstallVstu);
            CollectionAssert.Contains(actionIds, MonocleProjectStateInspector.ActionRemoveLegacyVsCode);
            CollectionAssert.Contains(actionIds, MonocleProjectStateInspector.ActionInstallVsix);
            CollectionAssert.Contains(actionIds, MonocleProjectStateInspector.ActionInstallAnalyzers);
            CollectionAssert.Contains(actionIds, MonocleProjectStateInspector.ActionSyncWorkspace);
            CollectionAssert.Contains(actionIds, MonocleProjectStateInspector.ActionConfigureAgents);
            CollectionAssert.Contains(actionIds, MonocleProjectStateInspector.ActionApplyBridge);
        }

        [Test]
        public void VsixDetector_DistinguishesNotInstalledOutdatedObsoleteAndUpToDate()
        {
            MonocleEditorTarget rscodeTarget = MonocleIdeRouter.BuildTarget("/Applications/RSCode.app");
            string extRoot = Path.Combine(_fakeHome, ".rscode", "extensions");
            Directory.CreateDirectory(extRoot);

            // 1. Empty extensions folder -> NotInstalled
            Assert.AreEqual(
                MonocleExtensionInstallStatus.NotInstalled,
                MonocleProjectStateInspector.DetectInstalledVsixStatus(rscodeTarget, _fakeHome, "0.8.0", out string v1, out _));
            Assert.IsNull(v1);

            // 2. Older v0.7.0 installed -> UpdateAvailable
            string oldDir = Path.Combine(extRoot, "moritzwundke.monocle-vscode-0.7.0");
            Directory.CreateDirectory(oldDir);
            File.WriteAllText(Path.Combine(oldDir, "package.json"), "{\"name\":\"monocle-vscode\",\"version\":\"0.7.0\"}", Encoding.UTF8);

            Assert.AreEqual(
                MonocleExtensionInstallStatus.UpdateAvailable,
                MonocleProjectStateInspector.DetectInstalledVsixStatus(rscodeTarget, _fakeHome, "0.8.0", out string v2, out _));
            Assert.AreEqual("0.7.0", v2);

            // 3. Current v0.8.0 installed alongside v0.7.0 -> picks highest SemVer -> InstalledUpToDate
            string curDir = Path.Combine(extRoot, "moritzwundke.monocle-vscode-0.8.0");
            Directory.CreateDirectory(curDir);
            File.WriteAllText(Path.Combine(curDir, "package.json"), "{\"name\":\"monocle-vscode\",\"version\":\"0.8.0\"}", Encoding.UTF8);

            Assert.AreEqual(
                MonocleExtensionInstallStatus.InstalledUpToDate,
                MonocleProjectStateInspector.DetectInstalledVsixStatus(rscodeTarget, _fakeHome, "0.8.0", out string v3, out _));
            Assert.AreEqual("0.8.0", v3);

            // 4. If .obsolete marks 0.8.0 obsolete, detector ignores it and falls back to active 0.7.0
            File.WriteAllText(
                Path.Combine(extRoot, ".obsolete"),
                "{\"moritzwundke.monocle-vscode-0.8.0\":true}",
                Encoding.UTF8);

            Assert.AreEqual(
                MonocleExtensionInstallStatus.UpdateAvailable,
                MonocleProjectStateInspector.DetectInstalledVsixStatus(rscodeTarget, _fakeHome, "0.8.0", out string v4, out _));
            Assert.AreEqual("0.7.0", v4);
        }

        [Test]
        public void SyncedProject_ReportsReadyThenFlagsExactSubsystemsWhenConfigDrifts()
        {
            var zedBackend = new ZedIdeBackend();
            MonocleEditorTarget zedTarget = MonocleIdeRouter.BuildTarget("/Applications/Zed.app");
            MonocleIdeRouter.SetRegisteredBackendsForTesting(new IMonocleIdeBackend[] { zedBackend });
            MonocleIdeRouter.EditorPathProviderOverride = () => "/Applications/Zed.app";
            MonocleIdeRouter.RefreshActiveIde(triggerSync: false);

            var cfg = MonocleWorkspaceSync.EnsureConfigDefaults(new MonocleWorkspaceSync.SyncConfig());
            SeedFullySyncedZedProject(cfg);

            var packages = new List<MonoclePackageDescriptor>
            {
                new MonoclePackageDescriptor
                {
                    Name = "com.unity.ide.visualstudio",
                    Version = "2.0.23",
                    Source = PackageSource.Registry
                },
                new MonoclePackageDescriptor
                {
                    Name = "com.unity.test-framework",
                    Version = "1.4.5",
                    Source = PackageSource.Registry
                }
            };

            MonocleInspectionOptions BuildOpts() => new MonocleInspectionOptions
            {
                ProjectRoot = _projectRoot,
                Config = cfg,
                Target = zedTarget,
                ActiveBackend = zedBackend,
                Packages = packages,
                UnityVersion = "6000.0.40f1",
                BridgeRunning = true,
                BridgePort = 54123,
                BridgeConnectedClients = 1,
                HasLiveTestProvider = true,
                UserHomeDirectory = _fakeHome,
                ShippedExtensionVersion = "0.8.0",
                MonocleExtensionSourceDir = _fakeExtSource,
                NodeBinaryPath = "/opt/homebrew/bin/node",
                OverrideNodeBinaryPath = true,
                OverrideUnityCli = true,
                OverrideRigorBinaryPath = true
            };

            // 1. Fully synced baseline -> Ready with 0 pending actions
            MonocleProjectStateSnapshot readySnap = MonocleProjectStateInspector.Inspect(BuildOpts());
            Assert.AreEqual(MonocleHealthLevel.Ready, readySnap.OverallHealth);
            Assert.AreEqual(0, readySnap.PendingActions.Count);
            Assert.AreEqual(MonocleExtensionInstallStatus.NotApplicable, readySnap.ExtensionStatus);

            // 2. Mutating a workspace mounting option marks ONLY NeedsWorkspaceSync
            cfg.includeUnityModules = true;
            MonocleProjectStateSnapshot wsDriftSnap = MonocleProjectStateInspector.Inspect(BuildOpts());
            Assert.AreEqual(MonocleHealthLevel.NeedsAction, wsDriftSnap.OverallHealth);
            Assert.IsTrue(wsDriftSnap.NeedsWorkspaceSync);
            Assert.IsFalse(wsDriftSnap.NeedsCsprojRegeneration);
            Assert.IsFalse(wsDriftSnap.NeedsStyleSync);
            Assert.IsFalse(wsDriftSnap.NeedsAgentSync);

            // Re-recording workspace sync clears NeedsWorkspaceSync
            MonocleProjectStateInspector.RecordWorkspaceSynced(_projectRoot, cfg);
            Assert.AreEqual(0, MonocleProjectStateInspector.Inspect(BuildOpts()).PendingActions.Count);

            // 3. Enabling Style Guide marks NeedsStyleSync (and NeedsCsprojRegeneration once .editorconfig exists or fingerprint changes)
            cfg.styleGuide.enabled = true;
            MonocleProjectStateSnapshot styleDriftSnap = MonocleProjectStateInspector.Inspect(BuildOpts());
            Assert.IsTrue(styleDriftSnap.NeedsStyleSync);
            Assert.IsTrue(styleDriftSnap.NeedsCsprojRegeneration);

            // 4. Disabling Live Bridge while server is still running marks NeedsBridgeApply
            cfg.styleGuide.enabled = false;
            MonocleProjectStateInspector.RecordCsprojSynced(_projectRoot, cfg);
            cfg.enableLiveBridge = false;
            MonocleProjectStateSnapshot bridgeDriftSnap = MonocleProjectStateInspector.Inspect(BuildOpts());
            Assert.IsTrue(bridgeDriftSnap.NeedsBridgeApply);
            Assert.AreEqual(1, bridgeDriftSnap.PendingActions.Count);
            Assert.AreEqual(MonocleProjectStateInspector.ActionApplyBridge, bridgeDriftSnap.PendingActions[0].ActionId);

            // 5. If upm-packages.json contains mountable UPM packages for Zed before `UPM Packages` hub is synced,
            //    Inspect flags NeedsWorkspaceSync until SyncZedUpmPackagesHub creates the hub
            cfg.enableLiveBridge = true;
            string cachedPkgDir = Path.Combine(_projectRoot, "Library", "PackageCache", "com.unity.ugui@2.0.0");
            Directory.CreateDirectory(cachedPkgDir);
            File.WriteAllText(
                Path.Combine(_projectRoot, MonocleWorkspaceSync.UpmIndexRelativePath),
                "{\n" +
                "  \"schemaVersion\": 2,\n" +
                "  \"packages\": [\n" +
                "    {\n" +
                "      \"name\": \"com.unity.ugui\",\n" +
                "      \"displayName\": \"Unity UI\",\n" +
                "      \"source\": \"Registry\",\n" +
                "      \"isReadOnly\": true,\n" +
                "      \"isDirectDependency\": true,\n" +
                "      \"isModule\": false,\n" +
                "      \"resolvedPath\": \"" + cachedPkgDir.Replace("\\", "\\\\") + "\"\n" +
                "    }\n" +
                "  ],\n" +
                "  \"assemblies\": [],\n" +
                "  \"gitRepositories\": []\n" +
                "}\n",
                Encoding.UTF8);
            MonocleProjectStateInspector.RecordWorkspaceSynced(_projectRoot, cfg);

            MonocleProjectStateSnapshot missingHubSnap = MonocleProjectStateInspector.Inspect(BuildOpts());
            Assert.IsTrue(missingHubSnap.NeedsWorkspaceSync);
            Assert.IsFalse(missingHubSnap.IdeWorkspaceArtifactExists);

            ZedIdeBackend.ResolveZedExtraWorktreeRoots(_projectRoot);
            MonocleProjectStateSnapshot syncedHubSnap = MonocleProjectStateInspector.Inspect(BuildOpts());
            Assert.IsFalse(syncedHubSnap.NeedsWorkspaceSync);
            Assert.IsTrue(syncedHubSnap.IdeWorkspaceArtifactExists);
            StringAssert.Contains("UPM Packages (1 package)", syncedHubSnap.IdeWorkspaceArtifactSummary);
        }

        [Test]
        public void EditablePackageMissingFromSolution_RecommendsEnablingPackageCsprojFlags()
        {
            string embeddedPkgDir = Path.Combine(_projectRoot, "Packages", "com.studio.gameplay");
            Directory.CreateDirectory(embeddedPkgDir);
            File.WriteAllText(
                Path.Combine(embeddedPkgDir, "Studio.Gameplay.asmdef"),
                "{\n  \"name\": \"Studio.Gameplay\"\n}\n",
                Encoding.UTF8);

            // Solution exists, but only contains Assembly-CSharp.csproj (missing Studio.Gameplay.csproj)
            File.WriteAllText(
                Path.Combine(_projectRoot, "SampleGame.slnx"),
                "<Solution>\n  <Project Path=\"Assembly-CSharp.csproj\" />\n</Solution>\n",
                Encoding.UTF8);

            var cfg = MonocleWorkspaceSync.EnsureConfigDefaults(new MonocleWorkspaceSync.SyncConfig());
            var packages = new List<MonoclePackageDescriptor>
            {
                new MonoclePackageDescriptor
                {
                    Name = "com.unity.ide.visualstudio",
                    Version = "2.0.23",
                    Source = PackageSource.Registry
                },
                new MonoclePackageDescriptor
                {
                    Name = "com.studio.gameplay",
                    Version = "1.0.0",
                    Source = PackageSource.Embedded,
                    ResolvedPath = embeddedPkgDir,
                    IsDirectDependency = true
                }
            };

            MonocleProjectStateSnapshot snap = MonocleProjectStateInspector.Inspect(new MonocleInspectionOptions
            {
                ProjectRoot = _projectRoot,
                Config = cfg,
                Target = MonocleIdeRouter.BuildTarget("code"),
                ActiveBackend = new VsCodeCompatibleBackend(),
                Packages = packages,
                BridgeRunning = true,
                UserHomeDirectory = _fakeHome,
                MonocleExtensionSourceDir = _fakeExtSource,
                NodeBinaryPath = "/usr/bin/node",
                OverrideNodeBinaryPath = true,
                OverrideUnityCli = true,
                OverrideRigorBinaryPath = true
            });

            Assert.AreEqual(1, snap.MissingEditablePackageCsprojCount);
            CollectionAssert.Contains(snap.MissingEditablePackagesInSolution, "com.studio.gameplay");
            Assert.IsTrue(snap.NeedsCsprojRegeneration);
            Assert.IsTrue(snap.PendingActions.Any(a => a.ActionId == MonocleProjectStateInspector.ActionFixPackageCsprojFlags));

            // Excluding the package suppresses the missing-.csproj warning cleanly
            cfg.excludedPackages.Add("com.studio.gameplay");
            MonocleProjectStateSnapshot excludedSnap = MonocleProjectStateInspector.Inspect(new MonocleInspectionOptions
            {
                ProjectRoot = _projectRoot,
                Config = cfg,
                Target = MonocleIdeRouter.BuildTarget("code"),
                ActiveBackend = new VsCodeCompatibleBackend(),
                Packages = packages,
                BridgeRunning = true,
                UserHomeDirectory = _fakeHome,
                MonocleExtensionSourceDir = _fakeExtSource,
                NodeBinaryPath = "/usr/bin/node",
                OverrideNodeBinaryPath = true,
                OverrideUnityCli = true,
                OverrideRigorBinaryPath = true
            });
            Assert.AreEqual(0, excludedSnap.MissingEditablePackageCsprojCount);
        }

        [Test]
        public void DormantMode_ReportsPausedInfoWithoutSpuriousSyncErrors()
        {
            var cfg = MonocleWorkspaceSync.EnsureConfigDefaults(new MonocleWorkspaceSync.SyncConfig());
            MonocleProjectStateSnapshot snap = MonocleProjectStateInspector.Inspect(new MonocleInspectionOptions
            {
                ProjectRoot = _projectRoot,
                Config = cfg,
                Target = MonocleIdeRouter.BuildTarget("/Applications/Rider.app"),
                ActiveBackend = DormantIdeBackend.Instance,
                Packages = Array.Empty<MonoclePackageDescriptor>(),
                BridgeRunning = false,
                UserHomeDirectory = _fakeHome,
                MonocleExtensionSourceDir = _fakeExtSource,
                OverrideNodeBinaryPath = true,
                OverrideUnityCli = true,
                OverrideRigorBinaryPath = true
            });

            Assert.IsFalse(snap.IsIdeEnabled);
            Assert.AreEqual(MonocleHealthLevel.Info, snap.OverallHealth);
            Assert.AreEqual(0, snap.PendingActions.Count);
        }

        [Test]
        public void SettingsProviders_UseUiToolkitActivateHandlerWithoutLegacyImguiHandler()
        {
            MethodInfo projFactory = typeof(MonocleProjectSettingsProvider)
                .GetMethod(nameof(MonocleProjectSettingsProvider.CreateProjectSettingsProvider), BindingFlags.Public | BindingFlags.Static);
            MethodInfo userFactory = typeof(MonocleSettingsProvider)
                .GetMethod(nameof(MonocleSettingsProvider.CreateProvider), BindingFlags.Public | BindingFlags.Static);

            Assert.IsNotNull(projFactory);
            Assert.IsNotNull(projFactory.GetCustomAttribute<SettingsProviderAttribute>());
            Assert.IsNotNull(userFactory);
            Assert.IsNotNull(userFactory.GetCustomAttribute<SettingsProviderAttribute>());

            try
            {
                SettingsProvider projectProvider = (SettingsProvider)projFactory.Invoke(null, null);
                Assert.IsNotNull(projectProvider);
                Assert.AreEqual("Project/Monocle", projectProvider.settingsPath);
                Assert.AreEqual(SettingsScope.Project, projectProvider.scope);
                Assert.IsNotNull(projectProvider.activateHandler);
                Assert.IsNull(projectProvider.guiHandler);

                SettingsProvider userPrefsProvider = (SettingsProvider)userFactory.Invoke(null, null);
                Assert.IsNotNull(userPrefsProvider);
                Assert.AreEqual("Preferences/Monocle", userPrefsProvider.settingsPath);
                Assert.AreEqual(SettingsScope.User, userPrefsProvider.scope);
                Assert.IsNotNull(userPrefsProvider.activateHandler);
                Assert.IsNull(userPrefsProvider.guiHandler);
            }
            catch (TargetInvocationException tie) when (tie.InnerException is SecurityException)
            {
                // Standalone .NET host outside native Unity C++ runtime (UnityEditor.L10n.Tr ECall):
                // inspect factory method IL metadata tokens to verify set_activateHandler is wired and set_guiHandler is absent.
                AssertMethodCallsSetter(projFactory, expectedSetter: "set_activateHandler", forbiddenSetter: "set_guiHandler");
                AssertMethodCallsSetter(userFactory, expectedSetter: "set_activateHandler", forbiddenSetter: "set_guiHandler");
            }
        }

        private static void AssertMethodCallsSetter(MethodInfo factoryMethod, string expectedSetter, string forbiddenSetter)
        {
            byte[] il = factoryMethod.GetMethodBody()?.GetILAsByteArray() ?? Array.Empty<byte>();
            Module mod = factoryMethod.Module;
            var calledMemberNames = new HashSet<string>(StringComparer.Ordinal);

            for (int i = 0; i < il.Length - 4; i++)
            {
                // OP_CALL (0x28) or OP_CALLVIRT (0x6F) followed by 4-byte metadata token (table 0x06 MethodDef or 0x0A MemberRef)
                if (il[i] != 0x28 && il[i] != 0x6F) continue;
                int token = BitConverter.ToInt32(il, i + 1);
                int table = (token >> 24) & 0xFF;
                if (table != 0x06 && table != 0x0A) continue;
                try
                {
                    MethodBase resolved = mod.ResolveMethod(token);
                    if (resolved != null) calledMemberNames.Add(resolved.Name);
                }
                catch
                {
                    // Ignore non-method operands that happen to contain 0x28/0x6F bytes
                }
            }

            CollectionAssert.Contains(calledMemberNames, expectedSetter);
            CollectionAssert.DoesNotContain(calledMemberNames, forbiddenSetter);
        }

        [Test]
        public void CsprojAnalyzerInjection_InjectsEditableCsprojWithPackageCacheHintPathsAndIgnoresStaleUnreferencedCsproj()
        {
            var zedBackend = new ZedIdeBackend();
            MonocleIdeRouter.SetRegisteredBackendsForTesting(new IMonocleIdeBackend[] { zedBackend });
            MonocleIdeRouter.EditorPathProviderOverride = () => "/Applications/Zed.app";
            MonocleIdeRouter.RefreshActiveIde(triggerSync: false);

            var cfg = MonocleWorkspaceSync.EnsureConfigDefaults(new MonocleWorkspaceSync.SyncConfig());
            SeedFullySyncedZedProject(cfg);

            // 1. Real Unity Assembly-CSharp.csproj files contain <HintPath> references into Library/PackageCache and BuiltInPackages:
            //    InjectGeneratedCsProject must inspect <Compile Include="..."> only and still inject Microsoft.Unity.Analyzers.dll!
            MonocleStyleSync.InvalidateCsprojCache();
            string realisticAssemblyCSharp =
                "<Project>\r\n" +
                "  <ItemGroup>\r\n" +
                "    <Compile Include=\"Assets\\Scripts\\Bootstrap.cs\" />\r\n" +
                "    <Reference Include=\"UnityEngine.UI\">\r\n" +
                "      <HintPath>Library\\PackageCache\\com.unity.ugui@2.0.0\\Runtime\\UnityEngine.UI.dll</HintPath>\r\n" +
                "    </Reference>\r\n" +
                "    <Reference Include=\"nunit.framework\">\r\n" +
                "      <HintPath>/Applications/Unity/Hub/Editor/6000.0.74f1/Unity.app/Contents/Resources/PackageManager/BuiltInPackages/com.unity.ext.nunit/net40/unity-custom/nunit.framework.dll</HintPath>\r\n" +
                "    </Reference>\r\n" +
                "  </ItemGroup>\r\n" +
                "</Project>\r\n";

            string csprojPath = Path.Combine(_projectRoot, "Assembly-CSharp.csproj");
            string injected = MonocleStyleSync.InjectGeneratedCsProject(_projectRoot, cfg, csprojPath, realisticAssemblyCSharp);
            StringAssert.Contains("Microsoft.Unity.Analyzers.dll", injected);

            // 2. Read-only package .csproj whose <Compile Include="..."> lives in Library/PackageCache must NOT be injected
            string readOnlyPkgCsproj =
                "<Project>\r\n" +
                "  <ItemGroup>\r\n" +
                "    <Compile Include=\"Library\\PackageCache\\com.unity.ugui@2.0.0\\Runtime\\UI\\Core\\Graphic.cs\" />\r\n" +
                "  </ItemGroup>\r\n" +
                "</Project>\r\n";
            string untouchedReadOnly = MonocleStyleSync.InjectGeneratedCsProject(
                _projectRoot,
                cfg,
                Path.Combine(_projectRoot, "UnityEngine.UI.csproj"),
                readOnlyPkgCsproj);
            StringAssert.DoesNotContain("Microsoft.Unity.Analyzers.dll", untouchedReadOnly);

            // 3. Stale unreferenced Assembly-CSharp.csproj left on disk (absent from SampleGame.slnx) must not trigger false drift
            Directory.CreateDirectory(Path.Combine(_projectRoot, "Assets", "Runtime"));
            File.WriteAllText(
                Path.Combine(_projectRoot, "Assets", "Runtime", "SampleGame.Runtime.asmdef"),
                "{\n  \"name\": \"SampleGame.Runtime\"\n}\n",
                Encoding.UTF8);
            File.WriteAllText(
                Path.Combine(_projectRoot, "SampleGame.slnx"),
                "<Solution>\n  <Project Path=\"SampleGame.Runtime.csproj\" />\n</Solution>\n",
                Encoding.UTF8);
            File.WriteAllText(csprojPath, realisticAssemblyCSharp, Encoding.UTF8); // stale uninjected Assembly-CSharp.csproj NOT in .slnx
            File.WriteAllText(Path.Combine(_projectRoot, "SampleGame.Runtime.csproj"), injected, Encoding.UTF8);
            MonocleProjectStateInspector.RecordWorkspaceSynced(_projectRoot, cfg);
            MonocleProjectStateInspector.RecordCsprojSynced(_projectRoot, cfg);

            var packages = new List<MonoclePackageDescriptor>
            {
                new MonoclePackageDescriptor { Name = "com.moritzwundke.monocle", Version = "0.8.0", Source = PackageSource.Local },
                new MonoclePackageDescriptor { Name = "com.unity.ide.visualstudio", Version = "2.0.27", Source = PackageSource.Registry }
            };

            MonocleProjectStateSnapshot snap = MonocleProjectStateInspector.Inspect(new MonocleInspectionOptions
            {
                ProjectRoot = _projectRoot,
                Config = cfg,
                Target = MonocleIdeRouter.BuildTarget("/Applications/Zed.app"),
                ActiveBackend = new ZedIdeBackend(),
                Packages = packages,
                UnityVersion = "6000.0.74f1",
                BridgeRunning = true,
                UserHomeDirectory = _fakeHome,
                ShippedExtensionVersion = "0.8.0",
                MonocleExtensionSourceDir = _fakeExtSource,
                NodeBinaryPath = "/usr/local/bin/node",
                OverrideNodeBinaryPath = true,
                OverrideUnityCli = true,
                OverrideRigorBinaryPath = true
            });

            Assert.IsFalse(snap.NeedsCsprojRegeneration);
            Assert.AreEqual(0, snap.PendingActions.Count);
            Assert.AreEqual(MonocleHealthLevel.Ready, snap.OverallHealth);
        }

        [Test]
        public void CsprojUnityCompilerParity_FixesLangVersionStripsNoneDllsPreventsCs0433RestoresGeneratorsAndUpgradesInPlace()
        {
            var cfg = MonocleWorkspaceSync.EnsureConfigDefaults(new MonocleWorkspaceSync.SyncConfig());
            SeedFullySyncedZedProject(cfg);

            // Create realistic Firebase/Parse legacy root Unity.Tasks.dll + dotNet45/Unity.Tasks.dll + Unity Source Generator + csc.rsp
            string legacyTasksDll = Path.Combine(_projectRoot, "Assets", "Parse", "Plugins", "Unity.Tasks.dll");
            string modernTasksDll = Path.Combine(_projectRoot, "Assets", "Parse", "Plugins", "dotNet45", "Unity.Tasks.dll");
            string disabledPluginDll = Path.Combine(_projectRoot, "Assets", "Plugins", "LegacyWinRT", "DisabledShim.dll");
            string uiToolkitSourceGenDll = Path.Combine(_projectRoot, "Library", "UnityGenerators", "Unity.UIElements.SourceGenerator.dll");
            string externalEditorSourceGenDll = Path.Combine(Path.GetDirectoryName(_projectRoot)!, "FakeUnityApp", "Tools", "Unity.SourceGenerators", "Unity.SourceGenerators.dll");
            string rulesetFile = Path.Combine(_projectRoot, "Assets", "Default.ruleset");
            string rspFile = Path.Combine(_projectRoot, "Assets", "csc.rsp");

            Directory.CreateDirectory(Path.GetDirectoryName(modernTasksDll)!);
            Directory.CreateDirectory(Path.GetDirectoryName(disabledPluginDll)!);
            Directory.CreateDirectory(Path.GetDirectoryName(uiToolkitSourceGenDll)!);
            Directory.CreateDirectory(Path.GetDirectoryName(externalEditorSourceGenDll)!);
            File.WriteAllBytes(legacyTasksDll, new byte[] { 0x4D, 0x5A });
            File.WriteAllBytes(modernTasksDll, new byte[] { 0x4D, 0x5A });
            File.WriteAllBytes(disabledPluginDll, new byte[] { 0x4D, 0x5A });
            File.WriteAllBytes(uiToolkitSourceGenDll, new byte[] { 0x4D, 0x5A });
            File.WriteAllBytes(externalEditorSourceGenDll, new byte[] { 0x4D, 0x5A });
            File.WriteAllText(rulesetFile, "<RuleSet Name=\"Unity\" ToolsVersion=\"16.0\" />\n", Encoding.UTF8);
            File.WriteAllText(rspFile, "-nowarn:0649,0414\n", Encoding.UTF8);

            var compilerInfo = new MonocleStyleSync.UnityAssemblyCompilerInfo
            {
                AssemblyName = "Assembly-CSharp",
                LanguageVersion = "9.0",
                RulesetPath = MonocleWorkspaceSync.NormalizePath(rulesetFile)
            };
            compilerInfo.AnalyzerDllPaths.Add(MonocleWorkspaceSync.NormalizePath(uiToolkitSourceGenDll));
            compilerInfo.AnalyzerDllPaths.Add(MonocleWorkspaceSync.NormalizePath(externalEditorSourceGenDll));
            compilerInfo.ValidReferenceFullPaths.Add(MonocleWorkspaceSync.NormalizePath(modernTasksDll));
            MonocleStyleSync.ParseResponseFileIntoCompilerInfo(
                rspFile,
                raw => MonocleWorkspaceSync.NormalizePath(Path.Combine(_projectRoot, raw)),
                compilerInfo);

            MonocleStyleSync.CompilerInfoOverrideForTesting =
                new Dictionary<string, MonocleStyleSync.UnityAssemblyCompilerInfo>(StringComparer.OrdinalIgnoreCase)
                {
                    ["Assembly-CSharp"] = compilerInfo
                };

            string vstuSdkCsproj =
                "<Project>\r\n" +
                "  <Import Project=\"Sdk.props\" Sdk=\"Microsoft.NET.Sdk\" />\r\n" +
                "  <PropertyGroup>\r\n" +
                "    <LangVersion>latest</LangVersion>\r\n" +
                "    <TargetFramework>netstandard2.1</TargetFramework>\r\n" +
                "    <NoWarn>0169;USG0001</NoWarn>\r\n" +
                "  </PropertyGroup>\r\n" +
                "  <ItemGroup>\r\n" +
                "    <Compile Include=\"Assets\\VoodooSauce\\Internal\\VoodooSauce.cs\" />\r\n" +
                "  </ItemGroup>\r\n" +
                "  <ItemGroup>\r\n" +
                "    <None Include=\"Assets\\Parse\\Plugins\\Unity.Tasks.dll\" />\r\n" +
                "    <None Include=\"Assets\\Parse\\Plugins\\dotNet45\\Unity.Tasks.dll\" />\r\n" +
                "    <None Include=\"Assets\\VoodooSauce\\Shaders\\Outline.shader\" />\r\n" +
                "  </ItemGroup>\r\n" +
                "  <ItemGroup>\r\n" +
                "    <Reference Include=\"Unity.Tasks\">\r\n" +
                "      <HintPath>Assets\\Parse\\Plugins\\Unity.Tasks.dll</HintPath>\r\n" +
                "      <Private>False</Private>\r\n" +
                "    </Reference>\r\n" +
                "    <Reference Include=\"Unity.Tasks\">\r\n" +
                "      <HintPath>Assets\\Parse\\Plugins\\dotNet45\\Unity.Tasks.dll</HintPath>\r\n" +
                "      <Private>False</Private>\r\n" +
                "    </Reference>\r\n" +
                "    <Reference Include=\"DisabledShim\">\r\n" +
                "      <HintPath>Assets\\Plugins\\LegacyWinRT\\DisabledShim.dll</HintPath>\r\n" +
                "      <Private>False</Private>\r\n" +
                "    </Reference>\r\n" +
                "  </ItemGroup>\r\n" +
                "  <Import Project=\"Sdk.targets\" Sdk=\"Microsoft.NET.Sdk\" />\r\n" +
                "</Project>\r\n";

            string csprojPath = Path.Combine(_projectRoot, "Assembly-CSharp.csproj");
            string normalized = MonocleStyleSync.InjectGeneratedCsProject(_projectRoot, cfg, csprojPath, vstuSdkCsproj);

            // 1. Pins Unity's exact <LangVersion>9.0</LangVersion> and merges csc.rsp <NoWarn>
            StringAssert.Contains("<LangVersion>9.0</LangVersion>", normalized);
            StringAssert.DoesNotContain("<LangVersion>latest</LangVersion>", normalized);
            StringAssert.Contains("<NoWarn>0169;USG0001;0649;0414</NoWarn>", normalized);

            // 2. Strips <None Include="*.dll" /> while preserving legitimate non-DLL <None> assets (e.g. .shader)
            StringAssert.DoesNotContain("<None Include=\"Assets\\Parse\\Plugins\\Unity.Tasks.dll\"", normalized);
            StringAssert.DoesNotContain("<None Include=\"Assets\\Parse\\Plugins\\dotNet45\\Unity.Tasks.dll\"", normalized);
            StringAssert.Contains("<None Include=\"Assets\\VoodooSauce\\Shaders\\Outline.shader\" />", normalized);

            // 3. Deduplicates duplicate simple-name <Reference> entries (prefers dotNet45/Unity.Tasks.dll) while keeping unique references intact
            StringAssert.Contains("<HintPath>Assets\\Parse\\Plugins\\dotNet45\\Unity.Tasks.dll</HintPath>", normalized);
            StringAssert.DoesNotContain("<HintPath>Assets\\Parse\\Plugins\\Unity.Tasks.dll</HintPath>", normalized);
            StringAssert.Contains("DisabledShim", normalized);

            // 4. Injects design-time-safe MSBuild reference search-path, SkipResolvePackageAssets & define isolation BEFORE <Import Project="Sdk.targets" ... />
            int searchPathsIdx = normalized.IndexOf("<AssemblySearchPaths>$(ReferencePath);{HintPathFromItem};{RawFileName};$(OutDir)</AssemblySearchPaths>", StringComparison.Ordinal);
            int sdkTargetsIdx = normalized.IndexOf("<Import Project=\"Sdk.targets\"", StringComparison.Ordinal);
            Assert.Greater(searchPathsIdx, 0);
            Assert.Less(searchPathsIdx, sdkTargetsIdx);
            StringAssert.DoesNotContain("<DesignTimeAssemblySearchPaths>", normalized);
            StringAssert.Contains("<SkipResolvePackageAssets>true</SkipResolvePackageAssets>", normalized);
            StringAssert.Contains("<GenerateDependencyFile>false</GenerateDependencyFile>", normalized);
            StringAssert.Contains("<DisableTransitiveProjectReferences>true</DisableTransitiveProjectReferences>", normalized);
            StringAssert.Contains("<DisableImplicitFrameworkDefines>true</DisableImplicitFrameworkDefines>", normalized);
            StringAssert.Contains("<GenerateTargetFrameworkAttribute>false</GenerateTargetFrameworkAttribute>", normalized);

            // 5. Restores Unity Source Generators (relative inside projectRoot, normalized absolute outside projectRoot),
            //    CodeAnalysisRuleSet, Microsoft.Unity.Analyzers & UnityCompilerBaseline.globalconfig
            StringAssert.Contains("<Analyzer Include=\"Library/UnityGenerators/Unity.UIElements.SourceGenerator.dll\" />", normalized);
            StringAssert.Contains($"<Analyzer Include=\"{MonocleWorkspaceSync.NormalizePath(externalEditorSourceGenDll)}\" />", normalized);
            StringAssert.DoesNotContain("../FakeUnityApp/", normalized);
            StringAssert.Contains("<CodeAnalysisRuleSet>Assets/Default.ruleset</CodeAnalysisRuleSet>", normalized);
            StringAssert.Contains("Microsoft.Unity.Analyzers.dll", normalized);
            StringAssert.Contains("Library/Monocle/Style/UnityCompilerBaseline.globalconfig", normalized);
            Assert.IsTrue(File.Exists(Path.Combine(_projectRoot, MonocleStyleSync.UnityBaselineGlobalConfigRelPath)));

            // 6. Byte-for-byte idempotency on repeated runs, and automatic migration away from deprecated DesignTimeAssemblySearchPaths
            string secondPass = MonocleStyleSync.InjectGeneratedCsProject(_projectRoot, cfg, csprojPath, normalized);
            Assert.AreEqual(normalized, secondPass);

            string legacyNarrowCsproj = vstuSdkCsproj.Insert(
                vstuSdkCsproj.IndexOf("<Import Project=\"Sdk.targets\"", StringComparison.Ordinal),
                "  <PropertyGroup>\r\n" +
                "    <AssemblySearchPaths>{HintPathFromItem};{RawFileName}</AssemblySearchPaths>\r\n" +
                "    <DesignTimeAssemblySearchPaths>{HintPathFromItem};{RawFileName}</DesignTimeAssemblySearchPaths>\r\n" +
                "  </PropertyGroup>\r\n");
            string migrated = MonocleStyleSync.InjectGeneratedCsProject(_projectRoot, cfg, csprojPath, legacyNarrowCsproj);
            StringAssert.DoesNotContain("<DesignTimeAssemblySearchPaths>", migrated);
            StringAssert.Contains("<AssemblySearchPaths>$(ReferencePath);{HintPathFromItem};{RawFileName};$(OutDir)</AssemblySearchPaths>", migrated);

            // 7. UpgradeExistingSolutionCsprojFiles upgrades active .csproj files, prunes stale Unity-generated root .csproj files
            //    (both *.Player.csproj and stale Legacy v4.7.1 package .csproj files), preserves custom non-Unity .csproj files,
            //    and clears stale Temp/obj/*.cache files
            File.WriteAllText(csprojPath, vstuSdkCsproj, Encoding.UTF8);
            string orphanPlayer = Path.Combine(_projectRoot, "Adn.Runtime.Player.csproj");
            File.WriteAllText(orphanPlayer, "<Project />\n", Encoding.UTF8);
            string staleLegacyUnityCsproj = Path.Combine(_projectRoot, "StaleRegistryPkg.csproj");
            File.WriteAllText(
                staleLegacyUnityCsproj,
                "<Project ToolsVersion=\"4.0\">\n  <!-- Generated file, do not modify, your changes will be overwritten (use AssetPostprocessor.OnGeneratedCSProject) -->\n  <PropertyGroup><TargetFrameworkVersion>v4.7.1</TargetFrameworkVersion></PropertyGroup>\n</Project>\n",
                Encoding.UTF8);
            string customHandwrittenCsproj = Path.Combine(_projectRoot, "CustomTool.csproj");
            File.WriteAllText(customHandwrittenCsproj, "<Project Sdk=\"Microsoft.NET.Sdk\"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>\n", Encoding.UTF8);

            string staleRarCache = Path.Combine(_projectRoot, "Temp", "obj", "Assembly-CSharp", "Assembly-CSharp.csproj.AssemblyReference.cache");
            Directory.CreateDirectory(Path.GetDirectoryName(staleRarCache)!);
            File.WriteAllText(staleRarCache, "stale", Encoding.UTF8);

            string slnxContent = File.ReadAllText(Path.Combine(_projectRoot, "SampleGame.slnx"), Encoding.UTF8);

            int updated = MonocleStyleSync.UpgradeExistingSolutionCsprojFiles(_projectRoot, cfg, "SampleGame.slnx", slnxContent);
            Assert.AreEqual(3, updated);
            Assert.IsFalse(File.Exists(orphanPlayer));
            Assert.IsFalse(File.Exists(staleLegacyUnityCsproj));
            Assert.IsTrue(File.Exists(customHandwrittenCsproj));
            Assert.IsFalse(File.Exists(staleRarCache));
            StringAssert.Contains("<LangVersion>9.0</LangVersion>", File.ReadAllText(csprojPath, Encoding.UTF8));
            Assert.AreEqual(0, MonocleStyleSync.UpgradeExistingSolutionCsprojFiles(_projectRoot, cfg, "SampleGame.slnx", slnxContent));
        }

        private void SeedFullySyncedZedProject(MonocleWorkspaceSync.SyncConfig cfg)
        {
            // Solution & sample editable .csproj with analyzer injected
            File.WriteAllText(
                Path.Combine(_projectRoot, "SampleGame.slnx"),
                "<Solution>\n  <Project Path=\"Assembly-CSharp.csproj\" />\n</Solution>\n",
                Encoding.UTF8);

            string analyzerDll = Path.Combine(_projectRoot, MonocleWorkspaceSync.AnalyzerDllRelativePath);
            Directory.CreateDirectory(Path.GetDirectoryName(analyzerDll)!);
            File.WriteAllBytes(analyzerDll, new byte[] { 0x4D, 0x5A });
            File.WriteAllText(Path.Combine(Path.GetDirectoryName(analyzerDll)!, "version.txt"), "1.22.0\n", Encoding.UTF8);

            File.WriteAllText(
                Path.Combine(_projectRoot, "Assembly-CSharp.csproj"),
                "<Project Sdk=\"Microsoft.NET.Sdk\">\n" +
                "  <ItemGroup>\n" +
                "    <Analyzer Include=\"Library/Monocle/Analyzers/Microsoft.Unity.Analyzers.dll\" />\n" +
                "  </ItemGroup>\n" +
                "</Project>\n",
                Encoding.UTF8);

            // UPM index & Zed workspace files
            string upmIndex = Path.Combine(_projectRoot, MonocleWorkspaceSync.UpmIndexRelativePath);
            Directory.CreateDirectory(Path.GetDirectoryName(upmIndex)!);
            File.WriteAllText(
                upmIndex,
                "{\"schemaVersion\":2,\"packages\":[],\"assemblies\":[],\"gitRepositories\":[]}\n",
                Encoding.UTF8);

            Directory.CreateDirectory(Path.Combine(_projectRoot, ".zed"));
            File.WriteAllText(Path.Combine(_projectRoot, ".zed", "settings.json"), "{}\n", Encoding.UTF8);
            File.WriteAllText(Path.Combine(_projectRoot, ".zed", "tasks.json"), "[]\n", Encoding.UTF8);
            File.WriteAllText(Path.Combine(_projectRoot, ".zed", "debug.json"), "[]\n", Encoding.UTF8);

            // Agent & MCP artifacts
            string mcpDest = Path.Combine(_projectRoot, MonocleAgentSync.McpEntryRelativePath);
            Directory.CreateDirectory(Path.GetDirectoryName(mcpDest)!);
            File.Copy(Path.Combine(_fakeExtSource, "monocle-mcp.js"), mcpDest, overwrite: true);

            File.WriteAllText(Path.Combine(_projectRoot, MonocleAgentSync.AgentContextRelativePath), "# Context\n", Encoding.UTF8);
            Directory.CreateDirectory(Path.Combine(_projectRoot, ".agents", "skills", "monocle-unity"));
            File.WriteAllText(Path.Combine(_projectRoot, ".agents", "skills", "monocle-unity", "SKILL.md"), "# Skill\n", Encoding.UTF8);
            Directory.CreateDirectory(Path.Combine(_projectRoot, ".agents", "plugins", "monocle-unity"));
            File.WriteAllText(Path.Combine(_projectRoot, ".agents", "plugins", "monocle-unity", "mcp_config.json"), "{}\n", Encoding.UTF8);
            File.WriteAllText(Path.Combine(_projectRoot, ".mcp.json"), "{}\n", Encoding.UTF8);

            MonocleProjectStateInspector.RecordWorkspaceSynced(_projectRoot, cfg);
            MonocleProjectStateInspector.RecordCsprojSynced(_projectRoot, cfg);
            MonocleProjectStateInspector.RecordStyleGuideSynced(_projectRoot, cfg, isActive: false);
            MonocleProjectStateInspector.RecordAgentsSynced(_projectRoot, cfg);
        }
    }
}
