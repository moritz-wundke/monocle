using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using UnityEditor;
using UnityEditor.PackageManager;
using UnityEditor.PackageManager.Requests;
using UnityEngine;
using Debug = UnityEngine.Debug;

namespace MoritzWundke.Monocle.Editor
{
    public static class MonocleAgentSync
    {
        internal const string McpBundleRelativeDir = "Library/Monocle/mcp";
        internal const string McpEntryRelativePath = "Library/Monocle/mcp/monocle-mcp.js";
        internal const string AgentContextRelativePath = "Library/Monocle/agent-context.md";
        internal const string AgentStatusRelativePath = "Library/Monocle/agent-status.json";
        internal const string HarvestedManifestRelativePath = "Library/Monocle/harvested-skills.json";
        private const string HarvestMarkerFileName = ".monocle-harvested.json";
        private const string BuiltInSkillName = "monocle-unity";

        private static string _cachedUnityCliPath;
        private static string _cachedUnityCliVersion;
        private static bool _unityCliProbed;
        private static volatile bool _unityCliProbeRunning;
        private static AddAndRemoveRequest _pendingPipelineInstallReq;

        internal static bool IsPipelineInstallInProgress =>
            _pendingPipelineInstallReq != null && !_pendingPipelineInstallReq.IsCompleted;

        internal static void RequestInstallUnityPipelinePackage() => InstallUnityPipelinePackage();

        internal static string FindSystemExecutable(string exeName) => FindExecutableOnSystem(exeName);

        internal static int GetUnityMajorVersion() => ParseUnityMajorVersion(Application.unityVersion);

        internal static string PeekUnityCliStatus(out string version, out bool versionVerified)
        {
            if (_unityCliProbed)
            {
                version = _cachedUnityCliVersion;
                versionVerified = true;
                return _cachedUnityCliPath;
            }

            version = null;
            versionVerified = false;
            foreach (string candidate in GetUnityCliCandidates())
            {
                if (File.Exists(candidate) &&
                    candidate.IndexOf("Unity.app/Contents/MacOS", StringComparison.OrdinalIgnoreCase) < 0)
                {
                    return MonocleWorkspaceSync.NormalizePath(candidate);
                }
            }
            return null;
        }

        internal static void ProbeUnityCliAsync(Action onCompleted = null)
        {
            if (_unityCliProbeRunning) return;
            _unityCliProbeRunning = true;
            ThreadPool.QueueUserWorkItem(_ =>
            {
                try
                {
                    DetectUnityCliBinary(forceRefresh: true, out string _);
                }
                finally
                {
                    _unityCliProbeRunning = false;
                    if (onCompleted != null)
                    {
                        EditorApplication.delayCall += () => onCompleted();
                    }
                }
            });
        }

        [MenuItem("Assets/Monocle/Configure AI Agents & Unity CLI", priority = 1058)]
        public static void ConfigureAgentsMenu()
        {
            _unityCliProbed = false;
            string projectRoot = MonocleWorkspaceSync.GetProjectRoot();
            Dictionary<string, object> summary = SyncAgentEnvironment(
                projectRoot,
                forceConfigureCli: true,
                silent: false);

            bool hasUnityCli = summary.TryGetValue("unityCliDetected", out object cliObj) && cliObj is bool cb && cb;
            bool hasPipeline = summary.TryGetValue("hasUnityPipeline", out object pipeObj) && pipeObj is bool pb && pb;
            int majorVer = ParseUnityMajorVersion(Application.unityVersion);

            if (hasUnityCli && !hasPipeline && majorVer >= 6000 && !Application.isBatchMode)
            {
                bool installPipeline = EditorUtility.DisplayDialog(
                    "Monocle — Install Unity Pipeline?",
                    "Official Unity CLI was detected, and this project runs Unity 6+.\n\n" +
                    "Install 'com.unity.pipeline' into Packages/manifest.json so AI agents can also drive live Scene & GameObject commands via 'unity command' and 'unity mcp'?",
                    "Install com.unity.pipeline",
                    "Skip for Now");

                if (installPipeline)
                {
                    InstallUnityPipelinePackage();
                }
            }

            if (hasUnityCli && summary.TryGetValue("unityCliPath", out object pathObj) && pathObj is string cliPath && !string.IsNullOrEmpty(cliPath))
            {
                ThreadPool.QueueUserWorkItem(_ =>
                {
                    TryRunProcess(cliPath, "skill refresh --yes --non-interactive", projectRoot, timeoutMs: 15000, out string _, out string _);
                });
            }
        }

        [MenuItem("Assets/Monocle/Configure AI Agents & Unity CLI", true)]
        private static bool ValidateConfigureAgentsMenu() => MonocleIdeRouter.IsEnabled;

        [MenuItem("Assets/Monocle/Diagnose AI Agents, Unity CLI & Safe Mode", priority = 1059)]
        public static void DiagnoseAgentsMenu()
        {
            Debug.Log(BuildAgentsDiagnosticReport());
        }

        internal static string BuildAgentsDiagnosticReport()
        {
            _unityCliProbed = false;
            string projectRoot = MonocleWorkspaceSync.GetProjectRoot();
            MonocleWorkspaceSync.SyncConfig config = MonocleWorkspaceSync.LoadOrCreateConfig(projectRoot, createIfMissing: false);
            UnityEditor.PackageManager.PackageInfo[] allPackages = UnityEditor.PackageManager.PackageInfo.GetAllRegisteredPackages();

            var report = new StringBuilder();
            report.AppendLine("[Monocle] AI Agents, MCP & Unity CLI Diagnostic Report:");
            report.AppendLine($"  - Project Root: {projectRoot}");
            report.AppendLine($"  - Unity Version: {Application.unityVersion}");
            report.AppendLine($"  - Script Compilation Health: {(EditorUtility.scriptCompilationFailed ? "FAILED (compile errors present — Pipeline/Safe Mode risk)" : "OK")}");
            report.AppendLine($"  - Agent Integration Enabled: {config.enableAgentIntegration} (MCP: {config.autoConfigureMcp}, Harvest Skills: {config.harvestPackageSkills}, Unity CLI: {config.autoConfigureUnityCli})");

            string mcpScript = Path.Combine(projectRoot, McpEntryRelativePath);
            report.AppendLine(File.Exists(mcpScript)
                ? $"  - OK: Built-in MCP server synced at '{McpEntryRelativePath}'."
                : $"  - MISSING: Built-in MCP server not found at '{McpEntryRelativePath}'. Run 'Configure AI Agents & Unity CLI' in Edit > Project Settings > Monocle.");

            string nodePath = FindExecutableOnSystem("node");
            report.AppendLine(!string.IsNullOrEmpty(nodePath)
                ? $"  - OK: Node.js runtime detected at '{nodePath}'."
                : "  - WARNING: 'node' executable was not found on PATH. Install Node.js 18+ so MCP clients can launch monocle-mcp.");

            string contextPath = Path.Combine(projectRoot, AgentContextRelativePath);
            report.AppendLine(File.Exists(contextPath)
                ? $"  - OK: Agent project context map present at '{AgentContextRelativePath}'."
                : $"  - INFO: Agent project context map not generated yet ('{AgentContextRelativePath}').");

            foreach (string relCfg in new[]
            {
                ".agents/plugins/monocle-unity/mcp_config.json",
                ".mcp.json",
                ".cursor/mcp.json",
                ".vscode/mcp.json",
                ".zed/settings.json"
            })
            {
                string full = Path.Combine(projectRoot, relCfg);
                if (File.Exists(full))
                {
                    report.AppendLine($"  - OK: MCP / IDE config present at '{relCfg}'.");
                }
            }

            string skillsDir = Path.Combine(projectRoot, ".agents", "skills");
            if (Directory.Exists(skillsDir))
            {
                string[] skillFolders = Directory.GetDirectories(skillsDir)
                    .Where(d => File.Exists(Path.Combine(d, "SKILL.md")))
                    .Select(Path.GetFileName)
                    .OrderBy(n => n, StringComparer.OrdinalIgnoreCase)
                    .ToArray();
                report.AppendLine($"  - OK: Workspace skills in '.agents/skills/' ({skillFolders.Length}): {(skillFolders.Length > 0 ? string.Join(", ", skillFolders) : "none")}");
            }

            string cliPath = DetectUnityCliBinary(forceRefresh: true, out string cliVersion);
            UnityEditor.PackageManager.PackageInfo pipelinePkg = allPackages.FirstOrDefault(p => p.name == "com.unity.pipeline");
            int major = ParseUnityMajorVersion(Application.unityVersion);

            if (!string.IsNullOrEmpty(cliPath))
            {
                report.AppendLine($"  - OK: Official Unity CLI detected at '{cliPath}'{(string.IsNullOrEmpty(cliVersion) ? "" : $" ({cliVersion})")}.");
            }
            else
            {
                report.AppendLine("  - INFO: Official Unity CLI ('unity') not detected on PATH. Monocle's built-in 'monocle-unity' MCP server still provides full Editor, UPM, Test, Console, YAML & Assembly tools on Unity 2021.3+.");
            }

            if (pipelinePkg != null)
            {
                report.AppendLine($"  - OK: 'com.unity.pipeline' v{pipelinePkg.version} installed (live 'unity command' / 'unity mcp' ready).");
            }
            else if (major >= 6000)
            {
                report.AppendLine("  - INFO: 'com.unity.pipeline' is not installed (optional for Unity 6+ live Scene/GameObject CLI commands; install it from Edit > Project Settings > Monocle).");
            }
            else
            {
                report.AppendLine($"  - INFO: Unity {Application.unityVersion} is pre-Unity 6 ('com.unity.pipeline' requires Unity 6.0+). Agents use 'monocle-unity' MCP seamlessly.");
            }

            List<MonocleStyleSync.DiscoveredStylePack> stylePacks =
                MonocleStyleSync.DiscoverUpmStylePacks(allPackages, config.styleGuide);
            bool styleActive = MonocleStyleSync.IsStyleGuideActive(config.styleGuide, stylePacks);
            report.AppendLine(
                $"  - Style Guide: {(styleActive ? $"ACTIVE (preset: {config.styleGuide.preset}, UPM style packs: {stylePacks.Count})" : "INACTIVE (enable or initialize in Edit > Project Settings > Monocle)")}");
            string rigorBin = FindExecutableOnSystem(MonocleWorkspaceSync.IsWindows ? "rigor.exe" : "rigor");
            report.AppendLine(!string.IsNullOrEmpty(rigorBin)
                ? $"  - OK: Rigor deterministic verifier detected at '{rigorBin}'."
                : "  - INFO: Rigor CLI ('rigor') not detected on PATH (optional PITL verifier; Monocle topology/.meta + Roslyn checks remain active).");

            MonocleGitWorktreeInfo wtInfo = MonocleWorktreeManager.InspectGitWorktree(projectRoot);
            report.AppendLine($"  - Worktree Identity: hash={wtInfo.ProjectRootHash}, linked={wtInfo.IsLinkedWorktree}, branch={(string.IsNullOrEmpty(wtInfo.GitBranch) ? "(detached/none)" : wtInfo.GitBranch)}");
            foreach (MonocleUwtDiagnostic uwtDiag in MonocleWorktreeManager.RunWorktreeDoctor(projectRoot, config.worktrees))
            {
                string prefix = uwtDiag.Severity switch
                {
                    MonocleUwtDiagnosticSeverity.Ok => "OK",
                    MonocleUwtDiagnosticSeverity.Error => "ERROR",
                    MonocleUwtDiagnosticSeverity.Warning => "WARNING",
                    _ => "INFO"
                };
                report.AppendLine($"  - {prefix} [{uwtDiag.Code}] {uwtDiag.Title}: {uwtDiag.Message}");
                if (!string.IsNullOrEmpty(uwtDiag.QuickFixHint))
                {
                    report.AppendLine($"    -> QUICK FIX: {uwtDiag.QuickFixHint}");
                }
            }

            return report.ToString();
        }

        private static void InstallUnityPipelinePackage()
        {
            if (_pendingPipelineInstallReq != null && !_pendingPipelineInstallReq.IsCompleted)
            {
                Debug.Log("[Monocle] 'com.unity.pipeline' installation is already in progress...");
                return;
            }

            Debug.Log("[Monocle] Installing 'com.unity.pipeline' via Unity Package Manager...");
            _pendingPipelineInstallReq = Client.AddAndRemove(packagesToAdd: new[] { "com.unity.pipeline" });
            EditorApplication.update += PollPipelineInstall;
        }

        private static void PollPipelineInstall()
        {
            if (_pendingPipelineInstallReq == null)
            {
                EditorApplication.update -= PollPipelineInstall;
                return;
            }

            if (!_pendingPipelineInstallReq.IsCompleted) return;
            EditorApplication.update -= PollPipelineInstall;

            if (_pendingPipelineInstallReq.Status == StatusCode.Success)
            {
                Debug.Log("[Monocle] Installed 'com.unity.pipeline' and wired Unity CLI MCP config.");
                MonocleWorkspaceSync.SyncWorkspace(silent: true, slnPathOverride: null, slnContentOverride: null);
            }
            else
            {
                Debug.LogWarning($"[Monocle] Failed to install 'com.unity.pipeline': {_pendingPipelineInstallReq.Error?.message}");
            }

            _pendingPipelineInstallReq = null;
        }

        internal static bool ShouldIncludeUnityCliMcp(
            MonocleWorkspaceSync.SyncConfig config,
            UnityEditor.PackageManager.PackageInfo[] packages)
        {
            if (config == null || !config.autoConfigureUnityCli) return false;
            bool hasPipeline = packages != null &&
                               packages.Any(p => p != null && string.Equals(p.name, "com.unity.pipeline", StringComparison.Ordinal));
            if (!hasPipeline) return false;
            string cliPath = DetectUnityCliBinary(forceRefresh: false, out _);
            return !string.IsNullOrEmpty(cliPath);
        }

        internal static void UpsertZedContextServersInSettingsObject(
            Dictionary<string, object> zedSettingsRoot,
            string mcpEntryRelativePath,
            bool includeUnityCliMcp)
        {
            if (zedSettingsRoot == null) return;

            if (!zedSettingsRoot.TryGetValue("context_servers", out object csObj) ||
                csObj is not Dictionary<string, object> contextServers)
            {
                contextServers = new Dictionary<string, object>();
                zedSettingsRoot["context_servers"] = contextServers;
            }

            contextServers["monocle-unity"] = new Dictionary<string, object>
            {
                ["command"] = "node",
                ["args"] = new List<object> { mcpEntryRelativePath ?? McpEntryRelativePath }
            };

            if (includeUnityCliMcp)
            {
                if (!contextServers.ContainsKey("unity-cli") && !contextServers.ContainsKey("unity"))
                {
                    contextServers["unity-cli"] = new Dictionary<string, object>
                    {
                        ["command"] = "unity",
                        ["args"] = new List<object> { "mcp", "--project-path", "." }
                    };
                }
            }
            else if (IsMonocleManagedUnityCliEntry(contextServers, "unity-cli"))
            {
                contextServers.Remove("unity-cli");
            }
        }

        internal static Dictionary<string, object> SyncAgentEnvironment(
            string projectRoot,
            bool forceConfigureCli,
            bool silent)
        {
            MonocleWorkspaceSync.SyncConfig config = MonocleWorkspaceSync.LoadOrCreateConfig(projectRoot, createIfMissing: false);
            UnityEditor.PackageManager.PackageInfo[] packages = UnityEditor.PackageManager.PackageInfo.GetAllRegisteredPackages();
            Array.Sort(packages, (a, b) =>
            {
                int cmp = string.Compare(a.displayName, b.displayName, StringComparison.OrdinalIgnoreCase);
                return cmp != 0 ? cmp : string.Compare(a.name, b.name, StringComparison.OrdinalIgnoreCase);
            });

            string upmIndexPath = Path.Combine(projectRoot, "Library", "Monocle", "upm-packages.json");
            List<object> assemblies = new List<object>();
            if (File.Exists(upmIndexPath) &&
                MonocleWorkspaceSync.MiniJson.Deserialize(File.ReadAllText(upmIndexPath, Encoding.UTF8)) is Dictionary<string, object> idx &&
                idx.TryGetValue("assemblies", out object asmObj) &&
                asmObj is List<object> asmList)
            {
                assemblies = asmList;
            }

            string slnFileName = MonocleWorkspaceSync.ResolveSolutionFileNameForRoot(projectRoot);
            return SyncAgentEnvironmentCore(
                projectRoot,
                config,
                packages,
                assemblies,
                slnFileName,
                forceConfigureCli: forceConfigureCli,
                silent: silent);
        }

        internal static void SyncAgentEnvironmentFromWorkspaceSync(
            string projectRoot,
            MonocleWorkspaceSync.SyncConfig config,
            UnityEditor.PackageManager.PackageInfo[] packages,
            List<object> allAssemblyEntries,
            string slnFileName,
            bool silent)
        {
            SyncAgentEnvironmentCore(
                projectRoot,
                config,
                packages,
                allAssemblyEntries,
                slnFileName,
                forceConfigureCli: false,
                silent: silent);
        }

        private static Dictionary<string, object> SyncAgentEnvironmentCore(
            string projectRoot,
            MonocleWorkspaceSync.SyncConfig config,
            UnityEditor.PackageManager.PackageInfo[] packages,
            List<object> allAssemblyEntries,
            string slnFileName,
            bool forceConfigureCli,
            bool silent)
        {
            bool mcpBundleSynced = SyncMcpRuntimeBundle(projectRoot);

            string cliPath = (config.autoConfigureUnityCli || forceConfigureCli)
                ? DetectUnityCliBinary(forceRefresh: forceConfigureCli, out _)
                : null;
            string cliVersion = _cachedUnityCliVersion;
            bool hasUnityCli = !string.IsNullOrEmpty(cliPath);
            bool hasPipeline = packages.Any(p => p != null && string.Equals(p.name, "com.unity.pipeline", StringComparison.Ordinal));

            var harvestedSkills = new List<Dictionary<string, object>>();
            if (config.enableAgentIntegration || forceConfigureCli)
            {
                harvestedSkills = SyncWorkspaceAndPackageSkills(
                    projectRoot,
                    packages,
                    harvestExternalPackages: config.harvestPackageSkills || forceConfigureCli);
            }

            var wiredMcpFiles = new List<object>();
            if (config.autoConfigureMcp || forceConfigureCli)
            {
                bool includeUnityCliMcp = (config.autoConfigureUnityCli || forceConfigureCli) && hasUnityCli && hasPipeline;
                foreach (string relPath in SyncMcpConfigurationFiles(projectRoot, includeUnityCliMcp, forceAllIdeConfigs: forceConfigureCli))
                {
                    wiredMcpFiles.Add(relPath);
                }
            }

            var wiredWorktreeHooks = new List<object>();
            if (config.enableAgentIntegration || forceConfigureCli)
            {
                bool shouldGitIgnore = config.styleGuide?.agents?.gitIgnoreGeneratedAdapters ?? true;
                foreach (string hookRel in MonocleWorktreeHooks.SyncWorktreeAgentHooks(projectRoot, config.worktrees, shouldGitIgnore))
                {
                    wiredWorktreeHooks.Add(hookRel);
                }
            }

            WriteAgentContextMarkdown(
                projectRoot,
                packages,
                allAssemblyEntries,
                slnFileName,
                cliPath,
                cliVersion,
                hasPipeline,
                harvestedSkills);

            var statusSummary = new Dictionary<string, object>
            {
                ["schemaVersion"] = 1,
                ["updatedAtUtc"] = DateTime.UtcNow.ToString("O", CultureInfo.InvariantCulture),
                ["mcpBundleSynced"] = mcpBundleSynced,
                ["mcpEntryPath"] = McpEntryRelativePath,
                ["agentContextPath"] = AgentContextRelativePath,
                ["unityCliDetected"] = hasUnityCli,
                ["unityCliPath"] = cliPath,
                ["unityCliVersion"] = cliVersion,
                ["hasUnityPipeline"] = hasPipeline,
                ["wiredMcpConfigs"] = wiredMcpFiles,
                ["wiredWorktreeHooks"] = wiredWorktreeHooks,
                ["harvestedSkillCount"] = harvestedSkills.Count,
                ["harvestedSkills"] = harvestedSkills.Cast<object>().ToList()
            };

            string statusPath = Path.Combine(projectRoot, AgentStatusRelativePath);
            WriteTextIfChanged(statusPath, MonocleWorkspaceSync.MiniJson.Serialize(statusSummary, pretty: true) + "\n");

            if (!silent)
            {
                Debug.Log(
                    $"[Monocle] Configured AI agent environment: MCP server ({(mcpBundleSynced ? "synced" : "skipped")}), " +
                    $"{wiredMcpFiles.Count} MCP config(s), {harvestedSkills.Count} workspace/package skill(s), " +
                    $"Unity CLI: {(hasUnityCli ? "detected" : "not installed")}, Pipeline: {(hasPipeline ? "installed" : "not installed")}.");
            }

            MonocleProjectStateInspector.RecordAgentsSynced(projectRoot, config);

            return statusSummary;
        }

        private static bool SyncMcpRuntimeBundle(string projectRoot)
        {
            string extSourceDir = MonocleWorkspaceSync.ResolveMonocleExtensionSourceDir(projectRoot);
            if (string.IsNullOrEmpty(extSourceDir) || !Directory.Exists(extSourceDir))
            {
                return false;
            }

            string srcMcpEntry = Path.Combine(extSourceDir, "monocle-mcp.js");
            if (!File.Exists(srcMcpEntry))
            {
                return false;
            }

            string destRoot = Path.Combine(projectRoot, McpBundleRelativeDir);
            Directory.CreateDirectory(destRoot);

            CopyFileIfChanged(srcMcpEntry, Path.Combine(destRoot, "monocle-mcp.js"));

            string srcLspEntry = Path.Combine(extSourceDir, "monocle-lsp.js");
            if (File.Exists(srcLspEntry))
            {
                CopyFileIfChanged(srcLspEntry, Path.Combine(destRoot, "monocle-lsp.js"));
            }

            string srcModulesDir = Path.Combine(extSourceDir, "src");
            string destModulesDir = Path.Combine(destRoot, "src");
            if (Directory.Exists(srcModulesDir))
            {
                SyncDirectoryFiles(srcModulesDir, destModulesDir, skipMetaFiles: true);
            }

            string srcSchemasDir = Path.Combine(extSourceDir, "schemas");
            string destSchemasDir = Path.Combine(projectRoot, "Library", "Monocle", "schemas");
            if (Directory.Exists(srcSchemasDir))
            {
                SyncDirectoryFiles(srcSchemasDir, destSchemasDir, skipMetaFiles: true);
            }

            return true;
        }

        private static List<Dictionary<string, object>> SyncWorkspaceAndPackageSkills(
            string projectRoot,
            UnityEditor.PackageManager.PackageInfo[] packages,
            bool harvestExternalPackages)
        {
            string skillsRoot = Path.Combine(projectRoot, ".agents", "skills");
            Directory.CreateDirectory(skillsRoot);

            var activeManagedDirs = new HashSet<string>(MonocleWorkspaceSync.PathStringComparer);
            var harvestedEntries = new List<Dictionary<string, object>>();

            // 1. Built-in Monocle Unity project skill (.agents/skills/monocle-unity/SKILL.md)
            string builtInDir = Path.Combine(skillsRoot, BuiltInSkillName);
            string builtInMarker = Path.Combine(builtInDir, HarvestMarkerFileName);
            if (!Directory.Exists(builtInDir) || File.Exists(builtInMarker))
            {
                Directory.CreateDirectory(builtInDir);
                WriteTextIfChanged(Path.Combine(builtInDir, "SKILL.md"), BuildMonocleUnitySkillMarkdown());
                WriteHarvestMarker(builtInMarker, "com.moritzwundke.monocle", "0.9.0", "builtin:monocle-unity");
                activeManagedDirs.Add(BuiltInSkillName);
                harvestedEntries.Add(new Dictionary<string, object>
                {
                    ["skillName"] = BuiltInSkillName,
                    ["packageName"] = "com.moritzwundke.monocle",
                    ["packageVersion"] = "0.9.0",
                    ["relativePath"] = $".agents/skills/{BuiltInSkillName}/SKILL.md",
                    ["builtIn"] = true
                });
            }

            // 2. Harvest skills shipped inside installed UPM packages (Skills~/, .agents/skills/, .claude/skills/, or root SKILL.md)
            if (harvestExternalPackages)
            {
                foreach (UnityEditor.PackageManager.PackageInfo pkg in packages)
                {
                    if (pkg == null || string.IsNullOrEmpty(pkg.resolvedPath)) continue;
                    if (string.Equals(pkg.name, "com.moritzwundke.monocle", StringComparison.OrdinalIgnoreCase)) continue;
                    bool isModule = string.Equals(pkg.type, "module", StringComparison.OrdinalIgnoreCase) ||
                                    pkg.name.StartsWith("com.unity.modules.", StringComparison.OrdinalIgnoreCase);
                    if (isModule) continue;

                    string pkgRoot = MonocleWorkspaceSync.NormalizePath(pkg.resolvedPath);
                    if (!Directory.Exists(pkgRoot)) continue;

                    foreach (var (rawSkillName, sourceDir, isPackageRootSkill) in DiscoverPackageSkillDirectories(pkg.name, pkgRoot))
                    {
                        string safeName = SanitizeSkillFolderName(rawSkillName);
                        if (string.IsNullOrEmpty(safeName)) continue;

                        string candidateDir = Path.Combine(skillsRoot, safeName);
                        string candidateMarker = Path.Combine(candidateDir, HarvestMarkerFileName);

                        // Never overwrite user-authored skills (those without .monocle-harvested.json)
                        // or skills already claimed by an earlier package in this sync pass.
                        if ((Directory.Exists(candidateDir) && !File.Exists(candidateMarker)) ||
                            activeManagedDirs.Contains(safeName))
                        {
                            string pkgSlug = SanitizeSkillFolderName(GetShortPackageSlug(pkg.name));
                            safeName = $"{pkgSlug}--{safeName}";
                            candidateDir = Path.Combine(skillsRoot, safeName);
                            candidateMarker = Path.Combine(candidateDir, HarvestMarkerFileName);

                            if ((Directory.Exists(candidateDir) && !File.Exists(candidateMarker)) ||
                                activeManagedDirs.Contains(safeName))
                            {
                                continue;
                            }
                        }

                        if (isPackageRootSkill)
                        {
                            Directory.CreateDirectory(candidateDir);
                            CopyFileIfChanged(Path.Combine(sourceDir, "SKILL.md"), Path.Combine(candidateDir, "SKILL.md"));
                            string refsDir = Path.Combine(sourceDir, "references");
                            if (Directory.Exists(refsDir))
                            {
                                SyncDirectoryFiles(refsDir, Path.Combine(candidateDir, "references"), skipMetaFiles: true);
                            }
                        }
                        else
                        {
                            SyncDirectoryFiles(
                                sourceDir,
                                candidateDir,
                                skipMetaFiles: true,
                                preservedExtraFileName: HarvestMarkerFileName);
                        }
                        WriteHarvestMarker(candidateMarker, pkg.name, pkg.version ?? string.Empty, sourceDir);

                        activeManagedDirs.Add(safeName);
                        harvestedEntries.Add(new Dictionary<string, object>
                        {
                            ["skillName"] = safeName,
                            ["packageName"] = pkg.name,
                            ["packageVersion"] = pkg.version ?? string.Empty,
                            ["sourcePath"] = sourceDir,
                            ["relativePath"] = $".agents/skills/{safeName}/SKILL.md",
                            ["builtIn"] = false
                        });
                    }
                }
            }

            // 3. Clean up stale harvested skill directories whose source UPM package was removed
            if (Directory.Exists(skillsRoot))
            {
                foreach (string existingDir in Directory.GetDirectories(skillsRoot))
                {
                    string folderName = Path.GetFileName(existingDir);
                    string markerPath = Path.Combine(existingDir, HarvestMarkerFileName);
                    if (!File.Exists(markerPath)) continue;
                    if (activeManagedDirs.Contains(folderName)) continue;

                    try
                    {
                        Directory.Delete(existingDir, recursive: true);
                    }
                    catch
                    {
                        // Best-effort cleanup
                    }
                }
            }

            string manifestPath = Path.Combine(projectRoot, HarvestedManifestRelativePath);
            var manifestObj = new Dictionary<string, object>
            {
                ["schemaVersion"] = 1,
                ["skills"] = harvestedEntries.Cast<object>().ToList()
            };
            WriteTextIfChanged(manifestPath, MonocleWorkspaceSync.MiniJson.Serialize(manifestObj, pretty: true) + "\n");

            return harvestedEntries;
        }

        private static List<(string skillName, string sourceDir, bool isPackageRootSkill)> DiscoverPackageSkillDirectories(string pkgName, string pkgRoot)
        {
            var discovered = new List<(string, string, bool)>();
            var seenDirs = new HashSet<string>(MonocleWorkspaceSync.PathStringComparer);

            foreach (string containerRel in new[]
            {
                "Skills~",
                "skills~",
                Path.Combine(".agents", "skills"),
                Path.Combine(".agent", "skills"),
                Path.Combine(".claude", "skills")
            })
            {
                string containerPath = Path.Combine(pkgRoot, containerRel);
                if (!Directory.Exists(containerPath)) continue;

                string[] subDirs;
                try
                {
                    subDirs = Directory.GetDirectories(containerPath);
                }
                catch
                {
                    continue;
                }

                Array.Sort(subDirs, StringComparer.OrdinalIgnoreCase);
                foreach (string subDir in subDirs)
                {
                    string dirName = Path.GetFileName(subDir);
                    if (string.IsNullOrEmpty(dirName) || dirName.StartsWith(".", StringComparison.Ordinal)) continue;
                    string skillMd = Path.Combine(subDir, "SKILL.md");
                    if (!File.Exists(skillMd)) continue;

                    string norm = MonocleWorkspaceSync.NormalizePath(subDir);
                    if (seenDirs.Add(norm))
                    {
                        discovered.Add((dirName, norm, false));
                    }
                }
            }

            // Support single-skill packages placing SKILL.md at package root (copies only SKILL.md + references/)
            if (discovered.Count == 0 && File.Exists(Path.Combine(pkgRoot, "SKILL.md")))
            {
                discovered.Add((GetShortPackageSlug(pkgName), pkgRoot, true));
            }

            return discovered;
        }

        private static List<string> SyncMcpConfigurationFiles(
            string projectRoot,
            bool includeUnityCliMcp,
            bool forceAllIdeConfigs)
        {
            var updatedRelPaths = new List<string>();

            // 1. Antigravity workspace plugin (.agents/plugins/monocle-unity/)
            string agyPluginDir = Path.Combine(projectRoot, ".agents", "plugins", "monocle-unity");
            Directory.CreateDirectory(agyPluginDir);
            Directory.CreateDirectory(Path.Combine(agyPluginDir, "rules"));

            var pluginManifest = new Dictionary<string, object>
            {
                ["name"] = "monocle-unity",
                ["author"] = new Dictionary<string, object>
                {
                    ["name"] = "Monocle",
                    ["url"] = "https://github.com/moritz-wundke/monocle"
                },
                ["homepage"] = "https://moritz-wundke.github.io/monocle/",
                ["repository"] = "https://github.com/moritz-wundke/monocle"
            };
            WriteTextIfChanged(
                Path.Combine(agyPluginDir, "plugin.json"),
                MonocleWorkspaceSync.MiniJson.Serialize(pluginManifest, pretty: true) + "\n");

            WriteTextIfChanged(
                Path.Combine(agyPluginDir, "rules", "AGENTS.md"),
                BuildWorkspaceAgentRulesMarkdown());

            string agyMcpPath = Path.Combine(agyPluginDir, "mcp_config.json");
            UpsertStandardMcpServersFile(agyMcpPath, includeUnityCliMcp);
            updatedRelPaths.Add(".agents/plugins/monocle-unity/mcp_config.json");

            // 2. Universal / Claude Code project root .mcp.json
            string rootMcpPath = Path.Combine(projectRoot, ".mcp.json");
            UpsertStandardMcpServersFile(rootMcpPath, includeUnityCliMcp);
            updatedRelPaths.Add(".mcp.json");

            // 3. Cursor project .cursor/mcp.json (sync when .cursor/ exists, Cursor is configured editor, or forced)
            string configuredEditor = MonocleIdeRouter.CurrentTarget.RawInstallationPath ?? string.Empty;
            string normalizedBin = MonocleIdeRouter.CurrentTarget.NormalizedBinaryName ?? string.Empty;
            string cursorDir = Path.Combine(projectRoot, ".cursor");
            if (forceAllIdeConfigs ||
                Directory.Exists(cursorDir) ||
                configuredEditor.IndexOf("cursor", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                Directory.CreateDirectory(cursorDir);
                UpsertStandardMcpServersFile(Path.Combine(cursorDir, "mcp.json"), includeUnityCliMcp);
                updatedRelPaths.Add(".cursor/mcp.json");
            }

            // 4. VS Code / VSCodium / RSCode project .vscode/mcp.json (uses "servers" + "${workspaceFolder}")
            string vscodeDir = Path.Combine(projectRoot, ".vscode");
            if (forceAllIdeConfigs ||
                Directory.Exists(vscodeDir) ||
                normalizedBin is "code" or "code-insiders" or "visual studio code" or "visual studio code - insiders" or "codium" or "vscodium" or "rscode" or "rscode-insiders")
            {
                Directory.CreateDirectory(vscodeDir);
                UpsertVsCodeMcpServersFile(Path.Combine(vscodeDir, "mcp.json"), includeUnityCliMcp);
                updatedRelPaths.Add(".vscode/mcp.json");
            }

            // 5. Zed project .zed/settings.json context_servers (sync when .zed/ exists, Zed is active backend, or forced if .zed/ exists)
            string zedDir = Path.Combine(projectRoot, ".zed");
            if (Directory.Exists(zedDir) ||
                string.Equals(MonocleIdeRouter.CurrentBackend?.Id, "zed", StringComparison.OrdinalIgnoreCase))
            {
                Directory.CreateDirectory(zedDir);
                string zedSettingsPath = Path.Combine(zedDir, "settings.json");
                Dictionary<string, object> zedRoot = ReadJsonObjectSafe(zedSettingsPath);
                UpsertZedContextServersInSettingsObject(zedRoot, McpEntryRelativePath, includeUnityCliMcp);
                WriteTextIfChanged(zedSettingsPath, MonocleWorkspaceSync.MiniJson.Serialize(zedRoot, pretty: true) + "\n");
                updatedRelPaths.Add(".zed/settings.json");
            }

            return updatedRelPaths;
        }

        private static void UpsertStandardMcpServersFile(string mcpFilePath, bool includeUnityCliMcp)
        {
            Dictionary<string, object> root = ReadJsonObjectSafe(mcpFilePath);
            if (!root.TryGetValue("mcpServers", out object serversObj) || serversObj is not Dictionary<string, object> servers)
            {
                servers = new Dictionary<string, object>();
                root["mcpServers"] = servers;
            }

            servers["monocle-unity"] = new Dictionary<string, object>
            {
                ["command"] = "node",
                ["args"] = new List<object> { McpEntryRelativePath }
            };

            if (includeUnityCliMcp)
            {
                if (!servers.ContainsKey("unity-cli") && !servers.ContainsKey("unity"))
                {
                    servers["unity-cli"] = new Dictionary<string, object>
                    {
                        ["command"] = "unity",
                        ["args"] = new List<object> { "mcp", "--project-path", "." }
                    };
                }
            }
            else if (IsMonocleManagedUnityCliEntry(servers, "unity-cli"))
            {
                servers.Remove("unity-cli");
            }

            WriteTextIfChanged(mcpFilePath, MonocleWorkspaceSync.MiniJson.Serialize(root, pretty: true) + "\n");
        }

        private static void UpsertVsCodeMcpServersFile(string vscodeMcpPath, bool includeUnityCliMcp)
        {
            Dictionary<string, object> root = ReadJsonObjectSafe(vscodeMcpPath);
            if (!root.TryGetValue("servers", out object serversObj) || serversObj is not Dictionary<string, object> servers)
            {
                servers = new Dictionary<string, object>();
                root["servers"] = servers;
            }

            servers["monocle-unity"] = new Dictionary<string, object>
            {
                ["type"] = "stdio",
                ["command"] = "node",
                ["args"] = new List<object> { $"${{workspaceFolder}}/{McpEntryRelativePath}" }
            };

            if (includeUnityCliMcp)
            {
                if (!servers.ContainsKey("unity-cli") && !servers.ContainsKey("unity"))
                {
                    servers["unity-cli"] = new Dictionary<string, object>
                    {
                        ["type"] = "stdio",
                        ["command"] = "unity",
                        ["args"] = new List<object> { "mcp", "--project-path", "${workspaceFolder}" }
                    };
                }
            }
            else if (IsMonocleManagedUnityCliEntry(servers, "unity-cli"))
            {
                servers.Remove("unity-cli");
            }

            WriteTextIfChanged(vscodeMcpPath, MonocleWorkspaceSync.MiniJson.Serialize(root, pretty: true) + "\n");
        }

        private static bool IsMonocleManagedUnityCliEntry(Dictionary<string, object> servers, string key)
        {
            if (servers == null || !servers.TryGetValue(key, out object entryObj) || entryObj is not Dictionary<string, object> entry)
            {
                return false;
            }
            if (!entry.TryGetValue("command", out object cmdObj) || !string.Equals(cmdObj as string, "unity", StringComparison.OrdinalIgnoreCase))
            {
                return false;
            }
            return entry.TryGetValue("args", out object argsObj) &&
                   argsObj is List<object> argsList &&
                   argsList.Count > 0 &&
                   string.Equals(argsList[0] as string, "mcp", StringComparison.OrdinalIgnoreCase);
        }

        private static void WriteAgentContextMarkdown(
            string projectRoot,
            UnityEditor.PackageManager.PackageInfo[] packages,
            List<object> allAssemblyEntries,
            string slnFileName,
            string cliPath,
            string cliVersion,
            bool hasPipeline,
            List<Dictionary<string, object>> harvestedSkills)
        {
            string projectName = Path.GetFileName(projectRoot);
            bool hasUrp = packages.Any(p => p?.name == "com.unity.render-pipelines.universal");
            bool hasHdrp = packages.Any(p => p?.name == "com.unity.render-pipelines.high-definition");
            string renderPipeline = hasHdrp ? "HDRP (com.unity.render-pipelines.high-definition)" :
                                    hasUrp ? "URP (com.unity.render-pipelines.universal)" :
                                    "Built-in Render Pipeline";

            bool hasNewInput = packages.Any(p => p?.name == "com.unity.inputsystem");
            bool hasTestFramework = packages.Any(p => p?.name == "com.unity.test-framework");
            string serializationMode = EditorSettings.serializationMode.ToString();

            var editablePackages = new List<UnityEditor.PackageManager.PackageInfo>();
            var directReadOnlyPackages = new List<UnityEditor.PackageManager.PackageInfo>();
            var packageDocsAndRules = new List<(string pkgName, string kind, string path)>();

            string packageCacheRoot = MonocleWorkspaceSync.NormalizePath(Path.Combine(projectRoot, "Library", "PackageCache"));
            string editorContentsRoot = !string.IsNullOrEmpty(EditorApplication.applicationContentsPath)
                ? MonocleWorkspaceSync.NormalizePath(EditorApplication.applicationContentsPath)
                : string.Empty;

            foreach (UnityEditor.PackageManager.PackageInfo pkg in packages)
            {
                if (pkg == null || string.IsNullOrEmpty(pkg.resolvedPath)) continue;
                bool isModule = string.Equals(pkg.type, "module", StringComparison.OrdinalIgnoreCase) ||
                                pkg.name.StartsWith("com.unity.modules.", StringComparison.OrdinalIgnoreCase);
                if (isModule) continue;

                string resolved = MonocleWorkspaceSync.NormalizePath(pkg.resolvedPath);
                if (!Directory.Exists(resolved)) continue;

                bool isReadOnly =
                    (pkg.source != PackageSource.Embedded && pkg.source != PackageSource.Local) ||
                    (!string.IsNullOrEmpty(packageCacheRoot) && MonocleWorkspaceSync.IsSubPathOf(resolved, packageCacheRoot)) ||
                    (!string.IsNullOrEmpty(editorContentsRoot) && MonocleWorkspaceSync.IsSubPathOf(resolved, editorContentsRoot));

                if (!isReadOnly)
                {
                    editablePackages.Add(pkg);
                }
                else if (pkg.isDirectDependency)
                {
                    directReadOnlyPackages.Add(pkg);
                }

                if (!isReadOnly || pkg.isDirectDependency)
                {
                    foreach (string docCandidate in new[] { "AGENTS.md", "CLAUDE.md", "Documentation~", "Samples~" })
                    {
                        string fullCandidate = Path.Combine(resolved, docCandidate);
                        if (File.Exists(fullCandidate) || Directory.Exists(fullCandidate))
                        {
                            packageDocsAndRules.Add((pkg.name, docCandidate, fullCandidate));
                        }
                    }
                }
            }

            var sb = new StringBuilder(8192);
            sb.AppendLine($"# Unity Project Agent Context — {projectName}");
            sb.AppendLine();
            sb.AppendLine("> Auto-generated by **Monocle** (`com.moritzwundke.monocle`). Re-synced automatically when UPM packages or scripts change.");
            sb.AppendLine();

            MonocleGitWorktreeInfo wtInfo = MonocleWorktreeManager.InspectGitWorktree(projectRoot);
            if (wtInfo.IsLinkedWorktree)
            {
                MonocleWorkspaceSync.SyncConfig cfg = MonocleWorkspaceSync.LoadOrCreateConfig(projectRoot, createIfMissing: false);
                string policy = cfg.worktrees != null &&
                                string.Equals(cfg.worktrees.sharedLocalPackagesPolicy, "writable", StringComparison.OrdinalIgnoreCase)
                    ? "writable"
                    : "readonly";
                List<MonocleClassifiedFileDependency> sharedDeps = MonocleWorktreeManager
                    .ClassifyManifestFileDependencies(projectRoot, wtInfo, policy)
                    .Where(d => d.Kind == MonocleFileDependencyKind.ExternalShared)
                    .ToList();

                sb.AppendLine("## Worktree Isolation & Shared UPM Guard");
                sb.AppendLine($"- **Worktree Mode:** `Linked CoW / Git Worktree` (`projectRootHash: {wtInfo.ProjectRootHash}`)");
                sb.AppendLine($"- **Active Worktree Root:** `{wtInfo.ProjectRootRealpath}`{(string.IsNullOrEmpty(wtInfo.GitBranch) ? string.Empty : $" (branch: `{wtInfo.GitBranch}`)")}");
                sb.AppendLine($"- **Main Worktree Root:** `{wtInfo.MainWorktreePath}`");
                sb.AppendLine($"- **Shared External `file:` UPM Policy:** `{policy}`");
                if (sharedDeps.Count > 0)
                {
                    sb.AppendLine();
                    if (policy == "readonly")
                    {
                        sb.AppendLine("> **CRITICAL SHARED UPM GUARD:** The following external `file:` UPM packages reside outside this worktree and are **shared unbranched on disk** across parallel worktrees. They are **READ-ONLY (`MONOCLE001`)** in this worktree so parallel agents do not clobber shared package state:");
                    }
                    foreach (MonocleClassifiedFileDependency dep in sharedDeps)
                    {
                        string badge = dep.IsReadOnly ? "LOCKED (`shared-worktree-package`)" : "WRITABLE (shared)";
                        sb.AppendLine($"- `{dep.PackageName}` -> `{dep.RelativePath}` (`{dep.ResolvedPath}`) — **{badge}**");
                    }
                }
                sb.AppendLine();
            }

            sb.AppendLine("## Project Environment");
            sb.AppendLine($"- **Unity Version:** `{Application.unityVersion}`");
            sb.AppendLine($"- **Project Root:** `{projectRoot}`");
            sb.AppendLine($"- **C# Solution:** `{slnFileName}`");
            sb.AppendLine($"- **Asset Serialization:** `{serializationMode}`");
            sb.AppendLine($"- **Render Pipeline:** {renderPipeline}");
            sb.AppendLine($"- **Input System Package (`com.unity.inputsystem`):** {(hasNewInput ? "Installed" : "Not installed (Legacy InputManager)")}");
            sb.AppendLine($"- **Unity Test Framework (`com.unity.test-framework`):** {(hasTestFramework ? "Installed" : "Not installed")}");
            sb.AppendLine($"- **Monocle Live Bridge Metadata:** `Library/Monocle/bridge.json` (MCP server: `node {McpEntryRelativePath}`)");
            sb.AppendLine($"- **Authoritative UPM & Assembly JSON Index:** `Library/Monocle/upm-packages.json`");
            if (!string.IsNullOrEmpty(cliPath))
            {
                sb.AppendLine($"- **Official Unity CLI:** `{cliPath}`{(string.IsNullOrEmpty(cliVersion) ? "" : $" (`{cliVersion}`)")} — Pipeline (`com.unity.pipeline`): {(hasPipeline ? "Installed (live `unity command` available)" : "Not installed")}");
            }
            else
            {
                sb.AppendLine("- **Official Unity CLI:** Not detected on `PATH` (use `monocle-unity` MCP tools for live Editor refresh, compile errors, UPM, tests, YAML usages, and `.meta`-safe asset moves)");
            }

            sb.AppendLine();
            sb.AppendLine("## Critical Unity & UPM Rules for AI Agents");
            sb.AppendLine("1. **Never break `.meta` GUIDs:** Every file and folder inside `Assets/` and editable UPM packages (outside `*~` or `.*` ignored folders) has a companion `.meta` file. Use the `unity_move_or_delete_asset` MCP tool (or move/delete the `.meta` file alongside the asset) — never leave orphaned `.meta` files or strip GUIDs.");
            sb.AppendLine("2. **Respect Read-Only UPM Packages:** Packages under `Library/PackageCache/` or the Unity Editor installation are **read-only**. You may read their C# headers, shaders, and docs freely, but **never edit them in place** (Unity overwrites cache edits). Embed the package into `Packages/<id>` first if modifications are required.");
            sb.AppendLine("3. **Respect `.asmdef` Assembly Boundaries:** When adding types or cross-package references, verify `.asmdef` references and `package.json` dependencies (`unity_inspect_assemblies`). Keep Editor-only code inside `Editor` assemblies (`includePlatforms: [\"Editor\"]`).");
            sb.AppendLine("4. **Prefer Live Editor Verification:** After creating or modifying C# scripts, `.asmdef`s, or `Packages/manifest.json`, call `unity_refresh_and_compile` (via `monocle-unity` MCP) to trigger `AssetDatabase.Refresh()` and retrieve compiler errors/warnings directly.");

            sb.AppendLine();
            sb.AppendLine($"## Editable UPM Packages ({editablePackages.Count})");
            if (editablePackages.Count == 0)
            {
                sb.AppendLine("_No local (`file:`) or `Embedded` UPM packages; all project source lives under `Assets/`._");
            }
            else
            {
                sb.AppendLine("| Package ID | Version | Source | Disk Path (`resolvedPath`) |");
                sb.AppendLine("|---|---|---|---|");
                foreach (var pkg in editablePackages)
                {
                    sb.AppendLine($"| `{pkg.name}` | `{pkg.version}` | `{pkg.source}` | `{MonocleWorkspaceSync.NormalizePath(pkg.resolvedPath)}` |");
                }
            }

            sb.AppendLine();
            sb.AppendLine($"## Direct Read-Only UPM Dependencies ({directReadOnlyPackages.Count})");
            if (directReadOnlyPackages.Count == 0)
            {
                sb.AppendLine("_None._");
            }
            else
            {
                sb.AppendLine("| Package ID | Version | Source | Read-Only Disk Path (`resolvedPath`) |");
                sb.AppendLine("|---|---|---|---|");
                foreach (var pkg in directReadOnlyPackages)
                {
                    sb.AppendLine($"| `{pkg.name}` | `{pkg.version}` | `{pkg.source}` | `{MonocleWorkspaceSync.NormalizePath(pkg.resolvedPath)}` |");
                }
            }

            var writableAssemblies = new List<Dictionary<string, object>>();
            if (allAssemblyEntries != null)
            {
                foreach (object item in allAssemblyEntries)
                {
                    if (item is not Dictionary<string, object> dict) continue;
                    bool isRo = dict.TryGetValue("isReadOnly", out object roObj) && roObj is bool rob && rob;
                    if (!isRo) writableAssemblies.Add(dict);
                }
            }

            sb.AppendLine();
            sb.AppendLine($"## Writable Project & Package Assemblies ({writableAssemblies.Count})");
            if (writableAssemblies.Count == 0)
            {
                sb.AppendLine("_No `.asmdef` files in `Assets/` or editable packages (uses Unity default `Assembly-CSharp` / `Assembly-CSharp-Editor`)._");
            }
            else
            {
                sb.AppendLine("| Assembly Name | Scope | Root Namespace | `.asmdef` Path |");
                sb.AppendLine("|---|---|---|---|");
                foreach (var asm in writableAssemblies)
                {
                    string name = asm.TryGetValue("name", out object n) ? n?.ToString() ?? "" : "";
                    string scope = asm.TryGetValue("packageName", out object pn) && pn is string pns && !string.IsNullOrEmpty(pns)
                        ? pns
                        : "Assets";
                    string rootNs = asm.TryGetValue("rootNamespace", out object rns) && rns is string rnss && !string.IsNullOrEmpty(rnss)
                        ? $"`{rnss}`"
                        : "_(none)_";
                    string asmPath = asm.TryGetValue("path", out object p) && p is string ps
                        ? MonocleWorkspaceSync.ToWorkspaceRelativePath(projectRoot, ps)
                        : "";
                    sb.AppendLine($"| `{name}` | `{scope}` | {rootNs} | `{asmPath}` |");
                }
            }

            if (harvestedSkills.Count > 0 || packageDocsAndRules.Count > 0)
            {
                sb.AppendLine();
                sb.AppendLine("## Package Skills, Rules & Documentation");
                foreach (var sk in harvestedSkills)
                {
                    string sName = sk.TryGetValue("skillName", out object sn) ? sn?.ToString() ?? "" : "";
                    string pName = sk.TryGetValue("packageName", out object pn) ? pn?.ToString() ?? "" : "";
                    string rel = sk.TryGetValue("relativePath", out object rp) ? rp?.ToString() ?? "" : "";
                    sb.AppendLine($"- **Skill `{sName}`** (from `{pName}`): `{rel}`");
                }
                foreach (var (pkgName, kind, fullPath) in packageDocsAndRules)
                {
                    sb.AppendLine($"- **`{pkgName}` {kind}:** `{fullPath}`");
                }
            }

            string destPath = Path.Combine(projectRoot, AgentContextRelativePath);
            WriteTextIfChanged(destPath, sb.ToString());
        }

        private static string BuildWorkspaceAgentRulesMarkdown()
        {
            return
                "# Monocle Unity Workspace Rules\n\n" +
                "- Read `AGENTS.md` (when present) and `Library/Monocle/agent-context.md` (or call `unity_project_overview` / `unity_get_style_guide` from `monocle-unity` MCP) to locate UPM packages (`Packages/`, external `file:` repositories, and read-only `Library/PackageCache/` paths), `.asmdef` assembly boundaries, and C# coding conventions.\n" +
                "- Never edit files inside `Library/PackageCache/` or built-in Unity Editor folders directly; embed a UPM package copy into `Packages/` first if edits are needed.\n" +
                "- Preserve Unity `.meta` GUIDs: use `unity_move_or_delete_asset` (or move/delete the companion `.meta` file alongside any tracked asset or folder in `Assets/` and editable packages).\n" +
                "- After editing C# scripts, `.asmdef` files, or UPM dependencies, run `unity_verify_style` or `unity_refresh_and_compile` from `monocle-unity` MCP to verify style, `.meta` pairing, and compilation cleanly.\n";
        }

        private static string BuildMonocleUnitySkillMarkdown()
        {
            return
                "---\n" +
                "name: monocle-unity\n" +
                "description: Navigate, compile, test, inspect Scene/Prefab YAML usages, manage UPM packages, and drive the Unity Editor safely using Monocle's agent context map, monocle-unity MCP server, and Unity CLI.\n" +
                "---\n\n" +
                "# Monocle Unity Project & UPM Workflow\n\n" +
                "This Unity workspace is managed by **Monocle** (`com.moritzwundke.monocle`). Use these workflows whenever inspecting packages, editing C# scripts/assemblies, refactoring serialized fields, running NUnit tests, or installing UPM packages.\n\n" +
                "## 1. Orient First (`Library/Monocle/agent-context.md`)\n" +
                "- Read `Library/Monocle/agent-context.md` (or call `unity_project_overview` via `monocle-unity` MCP) before searching blindly.\n" +
                "- External `Local` (`file:...`) UPM packages live outside the Unity project root folder — `agent-context.md` and `Library/Monocle/upm-packages.json` list every package's exact `resolvedPath` and whether it is **writable** (`Local`, `Embedded`) or **read-only** (`Registry`, `Git`, `BuiltIn` under `Library/PackageCache/`).\n" +
                "- Never modify files inside `Library/PackageCache/` directly.\n\n" +
                "## 2. Prefer `monocle-unity` MCP Tools (Unity 2021.3+ & Offline Fallback)\n" +
                "- **`unity_project_overview` / `unity_list_upm_packages`**: Full project state, Unity version, render pipeline, and UPM package paths/dependencies.\n" +
                "- **`unity_refresh_and_compile`**: Triggers `AssetDatabase.Refresh()` in the live Unity Editor, waits for script compilation and Domain Reload to finish, and returns structured `CS####` compiler errors and warnings.\n" +
                "- **`unity_get_console_logs`**: Reads buffered Unity Console errors, exceptions, warnings, and logs (falls back to `Editor.log` / Safe Mode diagnostics when Unity is offline or stuck in Safe Mode).\n" +
                "- **`unity_run_tests`**: Discovers or executes EditMode and PlayMode NUnit tests in the warm Unity Editor in ~1s with full stack traces.\n" +
                "- **`unity_find_yaml_usages`**: Queries Monocle's Force-Text `.unity`, `.prefab`, `.asset`, and `.controller` index for MonoBehaviour/ScriptableObject script usages and `UnityEvent` callbacks before renaming or deleting code.\n" +
                "- **`unity_inspect_assemblies`**: Validates `.asmdef` / `.asmref` graphs for circular dependencies, Editor/Runtime leaks, unresolved GUIDs, and missing UPM `package.json` dependencies.\n" +
                "- **`unity_search_upm_packages` / `unity_manage_upm_packages`**: Searches Unity Registry & OpenUPM and adds/removes UPM packages cleanly via `UnityEditor.PackageManager.Client.AddAndRemove` (with automatic scoped registry wiring).\n" +
                "- **`unity_move_or_delete_asset`**: Moves, renames, or deletes Unity assets/folders while preserving `.meta` GUIDs via `AssetDatabase` (live) or Monocle's `.meta` planner (offline).\n" +
                "- **`unity_get_style_guide` / `unity_verify_style`**: Queries active C# style rules and exact `.asmdef` `rootNamespace` for a target file, and verifies `.meta` GUID pairing, read-only boundaries, assembly namespaces, Roslyn `UNT*` diagnostics, and Rigor invariants.\n\n" +
                "## 3. Live Scene & GameObject Editing (`unity` CLI + `com.unity.pipeline`)\n" +
                "- On Unity 6+ with `unity` CLI and `com.unity.pipeline` installed, prefer live Editor commands (`unity status`, `unity command`) over hand-editing `.unity` or `.prefab` YAML while Unity is open.\n" +
                "- If `unity status` / live bridge cannot connect even though Unity is open, call `unity_cli_doctor` (or `unity pipeline list`) to check if C# compile errors forced Unity into **Safe Mode**, fix the `error CS####` source files, and relaunch/focus Unity.\n";
        }

        private static List<string> GetUnityCliCandidates()
        {
            string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            var candidates = new List<string>();

            if (MonocleWorkspaceSync.IsWindows)
            {
                string localApp = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                candidates.Add(Path.Combine(localApp, "Unity", "CLI", "bin", "unity.exe"));
                candidates.Add(Path.Combine(home, ".unity", "cli", "bin", "unity.exe"));
                candidates.Add(Path.Combine(home, ".local", "bin", "unity.exe"));
                string fromPath = FindExecutableOnSystem("unity.exe") ?? FindExecutableOnSystem("unity.cmd");
                if (!string.IsNullOrEmpty(fromPath)) candidates.Add(fromPath);
            }
            else
            {
                candidates.Add(Path.Combine(home, ".unity", "cli", "bin", "unity"));
                candidates.Add(Path.Combine(home, ".local", "bin", "unity"));
                candidates.Add("/opt/homebrew/bin/unity");
                candidates.Add("/usr/local/bin/unity");
                candidates.Add("/usr/bin/unity");
                string fromPath = FindExecutableOnSystem("unity");
                if (!string.IsNullOrEmpty(fromPath)) candidates.Add(fromPath);
            }

            return candidates;
        }

        private static string DetectUnityCliBinary(bool forceRefresh, out string version)
        {
            if (_unityCliProbed && !forceRefresh)
            {
                version = _cachedUnityCliVersion;
                return _cachedUnityCliPath;
            }

            _unityCliProbed = true;
            _cachedUnityCliPath = null;
            _cachedUnityCliVersion = null;

            List<string> candidates = GetUnityCliCandidates();

            var tried = new HashSet<string>(MonocleWorkspaceSync.PathStringComparer);
            foreach (string candidate in candidates)
            {
                if (string.IsNullOrWhiteSpace(candidate) || !tried.Add(candidate)) continue;
                if (!File.Exists(candidate)) continue;

                // Ensure we don't confuse a Unity Editor binary named 'Unity' with the Unity CLI binary
                if (candidate.IndexOf("Unity.app/Contents/MacOS", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    continue;
                }

                if (TryRunProcess(candidate, "--version --no-banner", null, timeoutMs: 3500, out string stdout, out string _))
                {
                    string cleanVer = (stdout ?? string.Empty)
                        .Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries)
                        .Select(l => l.Trim())
                        .FirstOrDefault(l => !string.IsNullOrEmpty(l));
                    _cachedUnityCliPath = MonocleWorkspaceSync.NormalizePath(candidate);
                    _cachedUnityCliVersion = cleanVer;
                    break;
                }
            }

            version = _cachedUnityCliVersion;
            return _cachedUnityCliPath;
        }

        private static string FindExecutableOnSystem(string exeName)
        {
            string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? string.Empty;
            var dirs = new List<string>(pathEnv.Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries));

            if (!MonocleWorkspaceSync.IsWindows)
            {
                string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
                dirs.Add("/opt/homebrew/bin");
                dirs.Add("/usr/local/bin");
                dirs.Add(Path.Combine(home, ".local", "bin"));
                dirs.Add(Path.Combine(home, ".unity", "cli", "bin"));
                dirs.Add(Path.Combine(home, ".volta", "bin"));
                dirs.Add(Path.Combine(home, ".fnm", "current", "bin"));
            }

            foreach (string rawDir in dirs)
            {
                string dir = rawDir.Trim().Trim('"');
                if (string.IsNullOrEmpty(dir)) continue;
                try
                {
                    string full = Path.Combine(dir, exeName);
                    if (File.Exists(full)) return MonocleWorkspaceSync.NormalizePath(full);
                }
                catch
                {
                    // Ignore malformed PATH entry
                }
            }

            return null;
        }

        private static bool TryRunProcess(
            string binary,
            string arguments,
            string workingDir,
            int timeoutMs,
            out string stdout,
            out string stderr)
        {
            stdout = string.Empty;
            stderr = string.Empty;

            try
            {
                ProcessStartInfo psi;
                if (MonocleWorkspaceSync.IsWindows &&
                    (binary.EndsWith(".cmd", StringComparison.OrdinalIgnoreCase) ||
                     binary.EndsWith(".bat", StringComparison.OrdinalIgnoreCase)))
                {
                    psi = new ProcessStartInfo
                    {
                        FileName = "cmd.exe",
                        Arguments = $"/d /s /c \"\"{binary}\" {arguments}\"",
                        WorkingDirectory = !string.IsNullOrEmpty(workingDir) ? workingDir : string.Empty,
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
                        Arguments = arguments,
                        WorkingDirectory = !string.IsNullOrEmpty(workingDir) ? workingDir : string.Empty,
                        UseShellExecute = false,
                        RedirectStandardOutput = true,
                        RedirectStandardError = true,
                        CreateNoWindow = true
                    };
                }

                psi.EnvironmentVariables["UNITY_NO_BANNER"] = "1";
                psi.EnvironmentVariables["UNITY_NO_PAGER"] = "1";
                psi.EnvironmentVariables["UNITY_NON_INTERACTIVE"] = "1";
                psi.EnvironmentVariables["UNITY_NO_CONSENT_PROMPT"] = "1";

                using Process proc = Process.Start(psi);
                if (proc == null) return false;

                string outTemp = string.Empty;
                string errTemp = string.Empty;
                Thread outReader = new Thread(() => { try { outTemp = proc.StandardOutput.ReadToEnd(); } catch { } }) { IsBackground = true };
                Thread errReader = new Thread(() => { try { errTemp = proc.StandardError.ReadToEnd(); } catch { } }) { IsBackground = true };
                outReader.Start();
                errReader.Start();

                if (!proc.WaitForExit(timeoutMs))
                {
                    try { proc.Kill(); } catch { }
                    return false;
                }

                outReader.Join(500);
                errReader.Join(500);
                stdout = outTemp;
                stderr = errTemp;
                return proc.ExitCode == 0;
            }
            catch
            {
                return false;
            }
        }

        private static int ParseUnityMajorVersion(string unityVersion)
        {
            if (string.IsNullOrWhiteSpace(unityVersion)) return 0;
            int dotIdx = unityVersion.IndexOf('.');
            string head = dotIdx > 0 ? unityVersion.Substring(0, dotIdx) : unityVersion;
            return int.TryParse(head, NumberStyles.Integer, CultureInfo.InvariantCulture, out int major) ? major : 0;
        }

        private static string GetShortPackageSlug(string packageName)
        {
            if (string.IsNullOrWhiteSpace(packageName)) return "package";
            string[] parts = packageName.Split(new[] { '.' }, StringSplitOptions.RemoveEmptyEntries);
            if (parts.Length >= 3)
            {
                return string.Join("-", parts.Skip(2));
            }
            return parts.LastOrDefault() ?? packageName;
        }

        private static string SanitizeSkillFolderName(string raw)
        {
            if (string.IsNullOrWhiteSpace(raw)) return string.Empty;
            var sb = new StringBuilder(raw.Length);
            bool prevDash = false;
            foreach (char ch in raw.Trim().ToLowerInvariant())
            {
                if ((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch == '_')
                {
                    sb.Append(ch);
                    prevDash = false;
                }
                else if (!prevDash && sb.Length > 0)
                {
                    sb.Append('-');
                    prevDash = true;
                }
            }
            return sb.ToString().Trim('-');
        }

        private static void WriteHarvestMarker(string markerPath, string pkgName, string pkgVersion, string sourcePath)
        {
            var obj = new Dictionary<string, object>
            {
                ["managedBy"] = "com.moritzwundke.monocle",
                ["packageName"] = pkgName ?? string.Empty,
                ["packageVersion"] = pkgVersion ?? string.Empty,
                ["sourcePath"] = sourcePath ?? string.Empty
            };
            WriteTextIfChanged(markerPath, MonocleWorkspaceSync.MiniJson.Serialize(obj, pretty: true) + "\n");
        }

        private static Dictionary<string, object> ReadJsonObjectSafe(string path)
        {
            if (!File.Exists(path)) return new Dictionary<string, object>();
            try
            {
                string raw = MonocleWorkspaceSync.StripJsonComments(File.ReadAllText(path, Encoding.UTF8));
                if (MonocleWorkspaceSync.MiniJson.Deserialize(raw) is Dictionary<string, object> dict)
                {
                    return dict;
                }
            }
            catch
            {
                // Back up malformed config before rewriting
                try { File.Copy(path, path + ".bak", overwrite: true); } catch { }
            }
            return new Dictionary<string, object>();
        }

        private static void SyncDirectoryFiles(
            string sourceDir,
            string destDir,
            bool skipMetaFiles,
            string preservedExtraFileName = null)
        {
            Directory.CreateDirectory(destDir);
            var expectedRelPaths = new HashSet<string>(MonocleWorkspaceSync.PathStringComparer);

            foreach (string srcFile in Directory.GetFiles(sourceDir, "*", SearchOption.AllDirectories))
            {
                if (skipMetaFiles && srcFile.EndsWith(".meta", StringComparison.OrdinalIgnoreCase)) continue;
                string rel = Path.GetRelativePath(sourceDir, srcFile);
                if (rel.StartsWith(".git", StringComparison.OrdinalIgnoreCase)) continue;

                string destFile = Path.Combine(destDir, rel);
                expectedRelPaths.Add(MonocleWorkspaceSync.NormalizePath(destFile));
                CopyFileIfChanged(srcFile, destFile);
            }

            if (!string.IsNullOrEmpty(preservedExtraFileName))
            {
                expectedRelPaths.Add(MonocleWorkspaceSync.NormalizePath(Path.Combine(destDir, preservedExtraFileName)));
            }

            foreach (string existingFile in Directory.GetFiles(destDir, "*", SearchOption.AllDirectories))
            {
                string normExisting = MonocleWorkspaceSync.NormalizePath(existingFile);
                if (!expectedRelPaths.Contains(normExisting))
                {
                    try { File.Delete(existingFile); } catch { }
                }
            }
        }

        private static void CopyFileIfChanged(string srcPath, string destPath)
        {
            byte[] srcBytes = File.ReadAllBytes(srcPath);
            if (File.Exists(destPath))
            {
                FileInfo fi = new FileInfo(destPath);
                if (fi.Length == srcBytes.Length)
                {
                    byte[] dstBytes = File.ReadAllBytes(destPath);
                    if (srcBytes.SequenceEqual(dstBytes)) return;
                }
            }

            string dir = Path.GetDirectoryName(destPath);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            File.WriteAllBytes(destPath, srcBytes);
        }

        private static void WriteTextIfChanged(string path, string content)
        {
            if (File.Exists(path) && string.Equals(File.ReadAllText(path, Encoding.UTF8), content, StringComparison.Ordinal))
            {
                return;
            }
            string dir = Path.GetDirectoryName(path);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            File.WriteAllText(path, content, new UTF8Encoding(encoderShouldEmitUTF8Identifier: false));
        }
    }
}
