using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;

namespace MoritzWundke.Monocle.Editor
{
    /// <summary>
    /// Non-destructive worktree agent hook generator for Cursor (<c>.cursor/worktrees.json</c>)
    /// and Claude Code (<c>.claude/settings.json</c> <c>WorktreeCreate</c>), producing LF-enforced
    /// <c>.monocle/hooks/worktree-setup.sh</c> and <c>.monocle/hooks/claude-worktree-create.sh</c>
    /// scripts while honoring <c>styleGuide.agents.gitIgnoreGeneratedAdapters</c>.
    /// </summary>
    internal static class MonocleWorktreeHooks
    {
        internal const string WorktreeSetupHookRelPath = ".monocle/hooks/worktree-setup.sh";
        internal const string ClaudeWorktreeCreateHookRelPath = ".monocle/hooks/claude-worktree-create.sh";

        internal static string BuildWorktreeSetupHookScript()
        {
            return
                "#!/usr/bin/env bash\n" +
                "set -euo pipefail\n" +
                "WT_PATH=\"${1:-$PWD}\"\n\n" +
                "UWT=\"\"\n" +
                "for candidate in \\\n" +
                "  \"$WT_PATH/.agents/skills/unity-worktree-cow/scripts/unity-worktree-cow.sh\" \\\n" +
                "  \"$WT_PATH/.claude/skills/unity-worktree-cow/scripts/unity-worktree-cow.sh\" \\\n" +
                "  \"$WT_PATH/.github/skills/unity-worktree-cow/scripts/unity-worktree-cow.sh\"; do\n" +
                "  if [ -f \"$candidate\" ]; then UWT=\"$candidate\"; break; fi\n" +
                "done\n\n" +
                "if [ -z \"$UWT\" ] && command -v uwt >/dev/null 2>&1; then\n" +
                "  UWT=\"$(command -v uwt)\"\n" +
                "fi\n\n" +
                "if [ -n \"$UWT\" ]; then\n" +
                "  bash \"$UWT\" hydrate \"$WT_PATH\"\n" +
                "fi\n\n" +
                "if [ -f \"$WT_PATH/Library/Monocle/mcp/monocle-mcp.js\" ]; then\n" +
                "  node \"$WT_PATH/Library/Monocle/mcp/monocle-mcp.js\" --worktree-init \"$WT_PATH\" || {\n" +
                "    rc=$?\n" +
                "    [ \"$rc\" -eq 2 ] && exit 0\n" +
                "    exit \"$rc\"\n" +
                "  }\n" +
                "fi\n";
        }

        internal static string BuildClaudeWorktreeCreateHookScript()
        {
            return
                "#!/usr/bin/env bash\n" +
                "# Managed by Monocle (com.moritzwundke.monocle) — Claude Code WorktreeCreate hook\n" +
                "set -euo pipefail\n\n" +
                "STDIN_JSON=\"\"\n" +
                "if [ ! -t 0 ]; then\n" +
                "  STDIN_JSON=\"$(cat)\"\n" +
                "fi\n\n" +
                "WT_NAME=\"${1:-}\"\n" +
                "HOOK_CWD=\"\"\n" +
                "if [ -n \"$STDIN_JSON\" ] && command -v node >/dev/null 2>&1; then\n" +
                "  eval \"$(printf '%s' \"$STDIN_JSON\" | node -e '\n" +
                "    let d = \"\";\n" +
                "    process.stdin.on(\"data\", c => d += c);\n" +
                "    process.stdin.on(\"end\", () => {\n" +
                "      try {\n" +
                "        const j = JSON.parse(d);\n" +
                "        const q = s => String(s || \"\").replace(/\\x27/g, \"\\x27\\\\\\x27\\x27\");\n" +
                "        if (j.name) console.log(\"WT_NAME=\\x27\" + q(j.name) + \"\\x27\");\n" +
                "        if (j.cwd) console.log(\"HOOK_CWD=\\x27\" + q(j.cwd) + \"\\x27\");\n" +
                "      } catch {}\n" +
                "    });\n" +
                "  ')\"\n" +
                "fi\n\n" +
                "if [ -z \"$WT_NAME\" ]; then\n" +
                "  WT_NAME=\"wt-$(date +%s)\"\n" +
                "fi\n\n" +
                "REPO_ROOT=\"${CLAUDE_PROJECT_DIR:-${HOOK_CWD:-$PWD}}\"\n" +
                "REPO_NAME=\"$(basename \"$REPO_ROOT\")\"\n" +
                "SAFE_SLUG=\"$(printf '%s' \"$WT_NAME\" | sed 's|^refs/heads/||; s|[^A-Za-z0-9._-]|-|g; s|--*|-|g; s|^-||; s|-$||')\"\n" +
                "[ -z \"$SAFE_SLUG\" ] && SAFE_SLUG=\"worktree\"\n\n" +
                "PARENT_DIR=\"..\"\n" +
                "CONFIGURED_UWT=\"\"\n" +
                "if [ -f \"$REPO_ROOT/ProjectSettings/Monocle.json\" ] && command -v node >/dev/null 2>&1; then\n" +
                "  eval \"$(node -e '\n" +
                "    const fs = require(\"fs\");\n" +
                "    try {\n" +
                "      const cfg = JSON.parse(fs.readFileSync(process.argv[1], \"utf8\"));\n" +
                "      const wt = (cfg && cfg.worktrees) || {};\n" +
                "      const q = s => String(s || \"\").replace(/\\x27/g, \"\\x27\\\\\\x27\\x27\");\n" +
                "      if (wt.defaultParentDir) console.log(\"PARENT_DIR=\\x27\" + q(wt.defaultParentDir) + \"\\x27\");\n" +
                "      if (wt.uwtScriptPath) console.log(\"CONFIGURED_UWT=\\x27\" + q(wt.uwtScriptPath) + \"\\x27\");\n" +
                "    } catch {}\n" +
                "  ' \"$REPO_ROOT/ProjectSettings/Monocle.json\")\"\n" +
                "fi\n\n" +
                "case \"$PARENT_DIR\" in\n" +
                "  /*) RESOLVED_PARENT=\"$PARENT_DIR\" ;;\n" +
                "  *) RESOLVED_PARENT=\"$(cd \"$REPO_ROOT\" && mkdir -p \"$PARENT_DIR\" && cd \"$PARENT_DIR\" && pwd -P)\" ;;\n" +
                "esac\n" +
                "TARGET_PATH=\"$RESOLVED_PARENT/${REPO_NAME}-${SAFE_SLUG}\"\n\n" +
                "UWT=\"\"\n" +
                "for candidate in \\\n" +
                "  \"$CONFIGURED_UWT\" \\\n" +
                "  \"$REPO_ROOT/$CONFIGURED_UWT\" \\\n" +
                "  \"$REPO_ROOT/.agents/skills/unity-worktree-cow/scripts/unity-worktree-cow.sh\" \\\n" +
                "  \"$REPO_ROOT/.claude/skills/unity-worktree-cow/scripts/unity-worktree-cow.sh\" \\\n" +
                "  \"$REPO_ROOT/.github/skills/unity-worktree-cow/scripts/unity-worktree-cow.sh\"; do\n" +
                "  if [ -n \"$candidate\" ] && [ -f \"$candidate\" ]; then UWT=\"$candidate\"; break; fi\n" +
                "done\n" +
                "if [ -z \"$UWT\" ] && command -v uwt >/dev/null 2>&1; then\n" +
                "  UWT=\"$(command -v uwt)\"\n" +
                "fi\n\n" +
                "if [ -n \"$UWT\" ]; then\n" +
                "  (cd \"$REPO_ROOT\" && bash \"$UWT\" new \"$WT_NAME\" \"$TARGET_PATH\") >&2\n" +
                "else\n" +
                "  git -C \"$REPO_ROOT\" worktree add -b \"$WT_NAME\" \"$TARGET_PATH\" >&2 || git -C \"$REPO_ROOT\" worktree add \"$TARGET_PATH\" \"$WT_NAME\" >&2\n" +
                "fi\n\n" +
                "if [ -f \"$TARGET_PATH/Library/Monocle/mcp/monocle-mcp.js\" ] && command -v node >/dev/null 2>&1; then\n" +
                "  node \"$TARGET_PATH/Library/Monocle/mcp/monocle-mcp.js\" --worktree-init \"$TARGET_PATH\" >&2 || {\n" +
                "    rc=$?\n" +
                "    if [ \"$rc\" -ne 2 ]; then exit \"$rc\"; fi\n" +
                "  }\n" +
                "fi\n\n" +
                "printf '%s\\n' \"$TARGET_PATH\"\n";
        }

        internal static List<string> SyncWorktreeAgentHooks(
            string projectRoot,
            MonocleWorkspaceSync.WorktreesConfig wtConfig,
            bool? gitIgnoreGeneratedAdaptersOverride = null)
        {
            var wiredFiles = new List<string>();
            if (string.IsNullOrWhiteSpace(projectRoot) || wtConfig == null || !wtConfig.enabled || !wtConfig.autoConfigureAgentHooks)
            {
                return wiredFiles;
            }

            string uwtPath = MonocleWorktreeManager.DiscoverUwtScriptPath(projectRoot, wtConfig.uwtScriptPath);
            if (string.IsNullOrEmpty(uwtPath))
            {
                return wiredFiles;
            }

            // 1. Write LF-enforced .monocle/hooks/worktree-setup.sh & claude-worktree-create.sh
            string setupHookFull = Path.Combine(projectRoot, ".monocle", "hooks", "worktree-setup.sh");
            WriteLfScriptIfChanged(setupHookFull, BuildWorktreeSetupHookScript());
            wiredFiles.Add(WorktreeSetupHookRelPath);

            string claudeHookFull = Path.Combine(projectRoot, ".monocle", "hooks", "claude-worktree-create.sh");
            WriteLfScriptIfChanged(claudeHookFull, BuildClaudeWorktreeCreateHookScript());
            wiredFiles.Add(ClaudeWorktreeCreateHookRelPath);

            // 2. Non-destructively merge into Cursor .cursor/worktrees.json (when .cursor/ exists or Cursor is active)
            string configuredEditor = MonocleIdeRouter.CurrentTarget.RawInstallationPath ?? string.Empty;
            string cursorDir = Path.Combine(projectRoot, ".cursor");
            if (Directory.Exists(cursorDir) ||
                configuredEditor.IndexOf("cursor", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                Directory.CreateDirectory(cursorDir);
                string cursorWtPath = Path.Combine(cursorDir, "worktrees.json");
                Dictionary<string, object> root = MonocleWorkspaceSync.LoadExistingJsonObject(cursorWtPath);
                if (!root.TryGetValue("setup-worktree", out object swObj) || swObj is not List<object> setupCmds)
                {
                    setupCmds = new List<object>();
                    root["setup-worktree"] = setupCmds;
                }

                const string cursorHookCmd = "bash .monocle/hooks/worktree-setup.sh \"$PWD\"";
                bool alreadyPresent = setupCmds.OfType<string>().Any(c =>
                    c.IndexOf(".monocle/hooks/worktree-setup.sh", StringComparison.Ordinal) >= 0);
                if (!alreadyPresent)
                {
                    setupCmds.Add(cursorHookCmd);
                }

                MonocleWorkspaceSync.WriteTextIfChanged(
                    cursorWtPath,
                    MonocleWorkspaceSync.MiniJson.Serialize(root, pretty: true) + "\n");
                wiredFiles.Add(".cursor/worktrees.json");
            }

            // 3. Non-destructively merge into Claude Code .claude/settings.json
            string claudeDir = Path.Combine(projectRoot, ".claude");
            if (Directory.Exists(claudeDir) || File.Exists(Path.Combine(projectRoot, "CLAUDE.md")) || File.Exists(Path.Combine(projectRoot, ".mcp.json")))
            {
                Directory.CreateDirectory(claudeDir);
                string claudeSettingsPath = Path.Combine(claudeDir, "settings.json");
                Dictionary<string, object> claudeRoot = MonocleWorkspaceSync.LoadExistingJsonObject(claudeSettingsPath);
                if (!claudeRoot.TryGetValue("hooks", out object hooksObj) || hooksObj is not Dictionary<string, object> hooks)
                {
                    hooks = new Dictionary<string, object>();
                    claudeRoot["hooks"] = hooks;
                }

                const string claudeCmd = "bash \"${CLAUDE_PROJECT_DIR:-.}/.monocle/hooks/claude-worktree-create.sh\"";
                bool canManage = !hooks.TryGetValue("WorktreeCreate", out object wcObj) ||
                                 wcObj is not List<object> existingWc ||
                                 existingWc.Count == 0 ||
                                 IsMonocleManagedClaudeWorktreeHook(existingWc);

                if (canManage)
                {
                    hooks["WorktreeCreate"] = new List<object>
                    {
                        new Dictionary<string, object>
                        {
                            ["hooks"] = new List<object>
                            {
                                new Dictionary<string, object>
                                {
                                    ["type"] = "command",
                                    ["command"] = claudeCmd
                                }
                            }
                        }
                    };
                    MonocleWorkspaceSync.WriteTextIfChanged(
                        claudeSettingsPath,
                        MonocleWorkspaceSync.MiniJson.Serialize(claudeRoot, pretty: true) + "\n");
                    wiredFiles.Add(".claude/settings.json");
                }
            }

            // 4. Ensure .monocle/ is ignored in .gitignore under # BEGIN MONOCLE:STYLE-ADAPTERS ONLY when gitIgnoreGeneratedAdapters is enabled
            bool shouldGitIgnore = gitIgnoreGeneratedAdaptersOverride ??
                                   (MonocleWorkspaceSync.LoadOrCreateConfig(projectRoot, createIfMissing: false)?.styleGuide?.agents?.gitIgnoreGeneratedAdapters ?? true);
            if (shouldGitIgnore)
            {
                EnsureDotMonocleGitIgnored(projectRoot);
            }

            return wiredFiles;
        }

        private static bool IsMonocleManagedClaudeWorktreeHook(List<object> worktreeCreateEntries)
        {
            foreach (object item in worktreeCreateEntries)
            {
                if (item is not Dictionary<string, object> outer) continue;
                if (outer.TryGetValue("command", out object directCmd) &&
                    directCmd is string ds &&
                    ds.IndexOf(".monocle/hooks/claude-worktree-create.sh", StringComparison.Ordinal) >= 0)
                {
                    return true;
                }
                if (outer.TryGetValue("hooks", out object innerObj) && innerObj is List<object> innerList)
                {
                    foreach (object sub in innerList)
                    {
                        if (sub is Dictionary<string, object> subDict &&
                            subDict.TryGetValue("command", out object cObj) &&
                            cObj is string cs &&
                            cs.IndexOf(".monocle/hooks/claude-worktree-create.sh", StringComparison.Ordinal) >= 0)
                        {
                            return true;
                        }
                    }
                }
            }
            return false;
        }

        internal static void EnsureDotMonocleGitIgnored(string projectRoot)
        {
            const string beginPrefix = "# BEGIN MONOCLE:STYLE-ADAPTERS";
            const string beginLine = "# BEGIN MONOCLE:STYLE-ADAPTERS (Auto-generated by Monocle)";
            const string endLine = "# END MONOCLE:STYLE-ADAPTERS";

            string giPath = Path.Combine(projectRoot, ".gitignore");
            string existing = File.Exists(giPath)
                ? File.ReadAllText(giPath, Encoding.UTF8).Replace("\r\n", "\n")
                : string.Empty;

            foreach (string rawLine in existing.Split('\n'))
            {
                string t = rawLine.Trim();
                if (t is ".monocle/" or "/.monocle/" or ".monocle")
                {
                    return;
                }
            }

            int bIdx = existing.IndexOf(beginPrefix, StringComparison.Ordinal);
            int eIdx = bIdx >= 0 ? existing.IndexOf(endLine, bIdx, StringComparison.Ordinal) : -1;

            if (bIdx >= 0 && eIdx > bIdx)
            {
                int bodyStart = existing.IndexOf('\n', bIdx);
                if (bodyStart > 0 && bodyStart < eIdx)
                {
                    string body = existing.Substring(bodyStart + 1, eIdx - (bodyStart + 1)).TrimEnd();
                    string updatedBody = string.IsNullOrEmpty(body) ? ".monocle/" : body + "\n.monocle/";
                    string next = existing.Substring(0, bodyStart + 1) + updatedBody + "\n" + existing.Substring(eIdx);
                    MonocleWorkspaceSync.WriteTextIfChanged(giPath, next);
                    return;
                }
            }

            string block = $"{beginLine}\n.monocle/\n{endLine}\n";
            string appended = string.IsNullOrWhiteSpace(existing)
                ? block
                : existing.TrimEnd() + "\n\n" + block;
            MonocleWorkspaceSync.WriteTextIfChanged(giPath, appended);
        }

        private static void WriteLfScriptIfChanged(string fullPath, string content)
        {
            string lfContent = (content ?? string.Empty).Replace("\r\n", "\n");
            if (MonocleWorkspaceSync.WriteTextIfChanged(fullPath, lfContent) && !MonocleWorkspaceSync.IsWindows)
            {
                try
                {
                    var psi = new ProcessStartInfo
                    {
                        FileName = "/bin/chmod",
                        Arguments = $"+x \"{fullPath}\"",
                        UseShellExecute = false,
                        CreateNoWindow = true,
                        RedirectStandardOutput = true,
                        RedirectStandardError = true
                    };
                    using Process proc = Process.Start(psi);
                    proc?.WaitForExit(2000);
                }
                catch
                {
                    // Best-effort executable bit
                }
            }
        }
    }
}
