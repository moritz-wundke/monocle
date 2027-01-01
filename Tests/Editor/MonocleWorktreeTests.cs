using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using MoritzWundke.Monocle.Editor.Ide.VsCode;
using NUnit.Framework;

namespace MoritzWundke.Monocle.Editor.Tests
{
    [TestFixture]
    public sealed class MonocleWorktreeTests
    {
        private string _tempDir;

        [SetUp]
        public void SetUp()
        {
            _tempDir = Path.Combine(Path.GetTempPath(), "monocle_uwt_cs_tests_" + Guid.NewGuid().ToString("N"));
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
        public void ComputeProjectRootHash_MatchesNodeJsCanonicalSha256VectorsAcrossAllPlatforms()
        {
            // Exact 16-char SHA-256 hex parity with Node.js `worktreeCow.test.js`
            Assert.AreEqual(
                "1473ca8191a35f5b",
                MonocleWorktreeManager.ComputeProjectRootHash(
                    @"C:\Users\Dev\Worktrees\Outpost-Feat-AI\",
                    platformOverride: "win32",
                    skipRealpath: true));
            Assert.AreEqual(
                "1473ca8191a35f5b",
                MonocleWorktreeManager.ComputeProjectRootHash(
                    "c:/users/dev/worktrees/outpost-feat-ai",
                    platformOverride: "win32",
                    skipRealpath: true));

            Assert.AreEqual(
                "bc17078ebf3f525d",
                MonocleWorktreeManager.ComputeProjectRootHash(
                    "/Users/Dev/Worktrees/Outpost-Feat-AI/",
                    platformOverride: "darwin",
                    skipRealpath: true));
            Assert.AreEqual(
                "bc17078ebf3f525d",
                MonocleWorktreeManager.ComputeProjectRootHash(
                    "/users/dev/worktrees/outpost-feat-ai",
                    platformOverride: "darwin",
                    skipRealpath: true));

            // Linux preserves exact casing
            string linuxMixed = MonocleWorktreeManager.ComputeProjectRootHash(
                "/home/Dev/Worktrees/Outpost-Feat-AI/",
                platformOverride: "linux",
                skipRealpath: true);
            string linuxLower = MonocleWorktreeManager.ComputeProjectRootHash(
                "/home/dev/worktrees/outpost-feat-ai",
                platformOverride: "linux",
                skipRealpath: true);

            Assert.AreNotEqual(linuxMixed, linuxLower);
            Assert.AreEqual("af2c217474ebb8f5", linuxMixed);
            Assert.AreEqual("660f9d6c1c0ca607", linuxLower);
            Assert.AreEqual("/", MonocleWorktreeManager.CanonicalizePathForHash("/", "linux"));
        }

        [Test]
        public void ComputeProjectRootHash_ResolvesPosixAndMacOsSymlinksToIdenticalPhysicalHash()
        {
            string realProject = Path.Combine(_tempDir, "RealOutpostRepo");
            Directory.CreateDirectory(realProject);

            if (!MonocleWorkspaceSync.IsWindows)
            {
                string symlinkProject = Path.Combine(_tempDir, "SymlinkOutpostRepo");
                var psi = new System.Diagnostics.ProcessStartInfo
                {
                    FileName = "/bin/ln",
                    Arguments = $"-s \"{realProject}\" \"{symlinkProject}\"",
                    UseShellExecute = false,
                    CreateNoWindow = true
                };
                using (var proc = System.Diagnostics.Process.Start(psi))
                {
                    proc?.WaitForExit(5000);
                }

                Assert.IsTrue(Directory.Exists(symlinkProject));
                Assert.AreEqual(
                    MonocleWorktreeManager.ComputeProjectRootHash(realProject),
                    MonocleWorktreeManager.ComputeProjectRootHash(symlinkProject));

                if (MonocleWorkspaceSync.IsMacOS && _tempDir.StartsWith("/var/", StringComparison.Ordinal))
                {
                    StringAssert.StartsWith("/private/var/", MonocleWorktreeManager.ResolvePhysicalRealpath(realProject));
                }
            }
        }

        [Test]
        public void InspectGitWorktreeAndClassifyFileDependencies_DistinguishesMainLinkedSharedAndBrokenDepth()
        {
            string sharedPkgDir = Path.Combine(_tempDir, "packages", "com.studio.core");
            Directory.CreateDirectory(sharedPkgDir);
            File.WriteAllText(Path.Combine(sharedPkgDir, "package.json"), "{\"name\":\"com.studio.core\",\"version\":\"1.0.0\"}\n", Encoding.UTF8);

            // Simulate main git repository + linked git worktree admin layout
            string mainRepo = Path.Combine(_tempDir, "MainGame");
            string mainGitDir = Path.Combine(mainRepo, ".git");
            string wtAdminDir = Path.Combine(mainGitDir, "worktrees", "MainGame-feat-ai");
            Directory.CreateDirectory(wtAdminDir);
            File.WriteAllText(Path.Combine(mainGitDir, "HEAD"), "ref: refs/heads/main\n", Encoding.UTF8);
            File.WriteAllText(Path.Combine(wtAdminDir, "commondir"), "../..\n", Encoding.UTF8);
            File.WriteAllText(Path.Combine(wtAdminDir, "HEAD"), "ref: refs/heads/feat/ai-director\n", Encoding.UTF8);

            Directory.CreateDirectory(Path.Combine(mainRepo, "Packages"));
            string manifestJson = "{\n  \"dependencies\": {\n    \"com.studio.core\": \"file:../../packages/com.studio.core\"\n  }\n}\n";
            File.WriteAllText(Path.Combine(mainRepo, "Packages", "manifest.json"), manifestJson, Encoding.UTF8);

            MonocleGitWorktreeInfo mainInfo = MonocleWorktreeManager.InspectGitWorktree(mainRepo);
            Assert.IsFalse(mainInfo.IsLinkedWorktree);
            Assert.AreEqual("main", mainInfo.GitBranch);

            List<MonocleClassifiedFileDependency> mainDeps =
                MonocleWorktreeManager.ClassifyManifestFileDependencies(mainRepo, mainInfo, "readonly");
            Assert.AreEqual(1, mainDeps.Count);
            Assert.AreEqual("external-editable", mainDeps[0].Kind);
            Assert.IsFalse(mainDeps[0].IsReadOnly);

            // Sibling linked worktree
            string siblingWt = Path.Combine(_tempDir, "MainGame-feat-ai");
            Directory.CreateDirectory(Path.Combine(siblingWt, "Packages"));
            File.WriteAllText(Path.Combine(siblingWt, ".git"), $"gitdir: {wtAdminDir}\n", Encoding.UTF8);
            File.WriteAllText(Path.Combine(siblingWt, "Packages", "manifest.json"), manifestJson, Encoding.UTF8);

            MonocleGitWorktreeInfo linkedInfo = MonocleWorktreeManager.InspectGitWorktree(siblingWt);
            Assert.IsTrue(linkedInfo.IsLinkedWorktree);
            Assert.AreEqual("feat/ai-director", linkedInfo.GitBranch);
            Assert.AreEqual(MonocleWorktreeManager.ResolvePhysicalRealpath(mainRepo), linkedInfo.MainWorktreePath);

            List<MonocleClassifiedFileDependency> roDeps =
                MonocleWorktreeManager.ClassifyManifestFileDependencies(siblingWt, linkedInfo, "readonly");
            Assert.AreEqual(1, roDeps.Count);
            Assert.AreEqual("external-shared", roDeps[0].Kind);
            Assert.IsTrue(roDeps[0].IsReadOnly);
            Assert.IsTrue(roDeps[0].SharedAcrossWorktrees);
            Assert.AreEqual("shared-worktree-package", roDeps[0].Reason);

            // Verify VsCodeCompatibleBackend writes `[SHARED-WT 🔒]` and `files.readonlyInclude` glob
            var mounted = new List<MonocleMountedPackage>
            {
                new MonocleMountedPackage(
                    "com.studio.core",
                    "Studio Core",
                    sharedPkgDir,
                    "../packages/com.studio.core",
                    isReadOnly: true,
                    isDirectDependency: true,
                    isExternalToProjectRoot: true,
                    isSharedAcrossWorktrees: true)
            };
            var syncCtx = new MonocleSyncContext(
                MonocleIdeRouter.BuildTarget("/Applications/Cursor.app"),
                siblingWt,
                "MainGame-feat-ai",
                Path.Combine(siblingWt, "MainGame-feat-ai.slnx"),
                "MainGame-feat-ai.slnx",
                isManualSync: true,
                silent: true,
                mountedPackages: mounted);

            VsCodeCompatibleBackend.SyncDotCodeWorkspaceFile(syncCtx, "vstuc", out _, out string wsPath);
            Dictionary<string, object> wsObj = MonocleWorkspaceSync.LoadExistingJsonObject(wsPath);
            var folders = ((List<object>)wsObj["folders"]).Cast<Dictionary<string, object>>().ToList();
            Assert.IsTrue(folders.Any(f => ((string)f["name"]).Contains("[SHARED-WT 🔒]")));
            var roInclude = (Dictionary<string, object>)((Dictionary<string, object>)wsObj["settings"])["files.readonlyInclude"];
            Assert.AreEqual(true, roInclude["../packages/com.studio.core/**"]);

            // Nested worktree `.worktrees/nested` breaks `file:../../packages/com.studio.core`
            string nestedWt = Path.Combine(mainRepo, ".worktrees", "nested");
            Directory.CreateDirectory(Path.Combine(nestedWt, "Packages"));
            File.WriteAllText(Path.Combine(nestedWt, ".git"), $"gitdir: {wtAdminDir}\n", Encoding.UTF8);
            File.WriteAllText(Path.Combine(nestedWt, "Packages", "manifest.json"), manifestJson, Encoding.UTF8);

            MonocleGitWorktreeInfo nestedInfo = MonocleWorktreeManager.InspectGitWorktree(nestedWt);
            List<MonocleClassifiedFileDependency> brokenDeps =
                MonocleWorktreeManager.ClassifyManifestFileDependencies(nestedWt, nestedInfo, "readonly");
            Assert.AreEqual("broken-depth", brokenDeps[0].Kind);
        }

        [Test]
        public void WorktreesConfigAndAgentHookSync_PreservesIntThresholdAndMergesCursorAndClaudeHooks()
        {
            Directory.CreateDirectory(Path.Combine(_tempDir, "ProjectSettings"));
            File.WriteAllText(
                Path.Combine(_tempDir, "ProjectSettings", "Monocle.json"),
                "{\n  \"worktrees\": {\n    \"enabled\": true,\n    \"sharedLocalPackagesPolicy\": \"writable\",\n    \"goldenDriftCommitThreshold\": 85,\n    \"defaultParentDir\": \"..\"\n  }\n}\n",
                Encoding.UTF8);

            MonocleWorkspaceSync.SyncConfig cfg = MonocleWorkspaceSync.LoadOrCreateConfig(_tempDir, createIfMissing: false);
            Assert.IsNotNull(cfg.worktrees);
            Assert.AreEqual("writable", cfg.worktrees.sharedLocalPackagesPolicy);
            Assert.AreEqual(85, cfg.worktrees.goldenDriftCommitThreshold);

            // Seed uwt script + existing Cursor/Claude configs
            string uwtScript = Path.Combine(_tempDir, ".agents", "skills", "unity-worktree-cow", "scripts", "unity-worktree-cow.sh");
            Directory.CreateDirectory(Path.GetDirectoryName(uwtScript)!);
            File.WriteAllText(uwtScript, "#!/usr/bin/env bash\nexit 0\n", new UTF8Encoding(false));

            Directory.CreateDirectory(Path.Combine(_tempDir, ".cursor"));
            File.WriteAllText(
                Path.Combine(_tempDir, ".cursor", "worktrees.json"),
                "{\n  \"setup-worktree\": [\"npm ci\"]\n}\n",
                Encoding.UTF8);
            File.WriteAllText(Path.Combine(_tempDir, ".mcp.json"), "{}\n", Encoding.UTF8);

            List<string> wired = MonocleWorktreeManager.SyncWorktreeAgentHooks(_tempDir, cfg.worktrees);
            CollectionAssert.Contains(wired, ".monocle/hooks/worktree-setup.sh");
            CollectionAssert.Contains(wired, ".monocle/hooks/claude-worktree-create.sh");
            CollectionAssert.Contains(wired, ".cursor/worktrees.json");
            CollectionAssert.Contains(wired, ".claude/settings.json");

            Assert.IsFalse(MonocleWorktreeManager.HasCrLfLineEndings(Path.Combine(_tempDir, ".monocle", "hooks", "worktree-setup.sh")));

            Dictionary<string, object> cursorJson = MonocleWorkspaceSync.LoadExistingJsonObject(
                Path.Combine(_tempDir, ".cursor", "worktrees.json"));
            var setupCmds = ((List<object>)cursorJson["setup-worktree"]).Cast<string>().ToList();
            CollectionAssert.AreEqual(
                new[] { "npm ci", "bash .monocle/hooks/worktree-setup.sh \"$PWD\"" },
                setupCmds);

            string gitIgnore = File.ReadAllText(Path.Combine(_tempDir, ".gitignore"), Encoding.UTF8);
            StringAssert.Contains(".monocle/", gitIgnore);
        }
    }
}
