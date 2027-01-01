'use strict';

const fs = require('fs');
const path = require('path');
const {
  readJsonSafe,
  writeTextIfChanged,
  normalizeFsPath,
  loadMonocleConfig
} = require('../upmIndexLoader');
const { upsertGitIgnoreAdapterBlock } = require('../style/stylePresets');
const { loadWorktreesConfig } = require('./worktreeUtils');

const WORKTREE_SETUP_HOOK_REL = '.monocle/hooks/worktree-setup.sh';
const CLAUDE_WORKTREE_CREATE_HOOK_REL = '.monocle/hooks/claude-worktree-create.sh';

function writeExecutableLfScript(filePath, content) {
  const lf = String(content || '').replace(/\r\n/g, '\n');
  const changed = writeTextIfChanged(filePath, lf);
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(filePath, 0o755);
    } catch {
      // Best-effort chmod
    }
  }
  return changed;
}

function buildWorktreeSetupHookScript() {
  return [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    'WT_PATH="${1:-$PWD}"',
    '',
    'UWT=""',
    'for candidate in \\',
    '  "$WT_PATH/.agents/skills/unity-worktree-cow/scripts/unity-worktree-cow.sh" \\',
    '  "$WT_PATH/.claude/skills/unity-worktree-cow/scripts/unity-worktree-cow.sh" \\',
    '  "$WT_PATH/.github/skills/unity-worktree-cow/scripts/unity-worktree-cow.sh"; do',
    '  if [ -f "$candidate" ]; then UWT="$candidate"; break; fi',
    'done',
    '',
    'if [ -z "$UWT" ] && command -v uwt >/dev/null 2>&1; then',
    '  UWT="$(command -v uwt)"',
    'fi',
    '',
    'if [ -n "$UWT" ]; then',
    '  bash "$UWT" hydrate "$WT_PATH"',
    'fi',
    '',
    'if [ -f "$WT_PATH/Library/Monocle/mcp/monocle-mcp.js" ]; then',
    '  node "$WT_PATH/Library/Monocle/mcp/monocle-mcp.js" --worktree-init "$WT_PATH" || {',
    '    rc=$?',
    '    [ "$rc" -eq 2 ] && exit 0',
    '    exit "$rc"',
    '  }',
    'fi',
    ''
  ].join('\n');
}

function buildClaudeWorktreeCreateHookScript() {
  return [
    '#!/usr/bin/env bash',
    '# Managed by Monocle (com.moritzwundke.monocle) — Claude Code WorktreeCreate hook',
    'set -euo pipefail',
    '',
    'STDIN_JSON=""',
    'if [ ! -t 0 ]; then',
    '  STDIN_JSON="$(cat)"',
    'fi',
    '',
    'WT_NAME="${1:-}"',
    'HOOK_CWD=""',
    'if [ -n "$STDIN_JSON" ] && command -v node >/dev/null 2>&1; then',
    '  eval "$(printf \'%s\' "$STDIN_JSON" | node -e \'',
    '    let d = "";',
    '    process.stdin.on("data", c => d += c);',
    '    process.stdin.on("end", () => {',
    '      try {',
    '        const j = JSON.parse(d);',
    '        const q = s => String(s || "").replace(/\\x27/g, "\\x27\\\\\\x27\\x27");',
    '        if (j.name) console.log("WT_NAME=\\x27" + q(j.name) + "\\x27");',
    '        if (j.cwd) console.log("HOOK_CWD=\\x27" + q(j.cwd) + "\\x27");',
    '      } catch {}',
    '    });',
    '  \')"',
    'fi',
    '',
    'if [ -z "$WT_NAME" ]; then',
    '  WT_NAME="wt-$(date +%s)"',
    'fi',
    '',
    'REPO_ROOT="${CLAUDE_PROJECT_DIR:-${HOOK_CWD:-$PWD}}"',
    'REPO_NAME="$(basename "$REPO_ROOT")"',
    'SAFE_SLUG="$(printf \'%s\' "$WT_NAME" | sed \'s|^refs/heads/||; s|[^A-Za-z0-9._-]|-|g; s|--*|-|g; s|^-||; s|-$||\')"',
    '[ -z "$SAFE_SLUG" ] && SAFE_SLUG="worktree"',
    '',
    'PARENT_DIR=".."',
    'CONFIGURED_UWT=""',
    'if [ -f "$REPO_ROOT/ProjectSettings/Monocle.json" ] && command -v node >/dev/null 2>&1; then',
    '  eval "$(node -e \'',
    '    const fs = require("fs");',
    '    try {',
    '      const cfg = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));',
    '      const wt = (cfg && cfg.worktrees) || {};',
    '      const q = s => String(s || "").replace(/\\x27/g, "\\x27\\\\\\x27\\x27");',
    '      if (wt.defaultParentDir) console.log("PARENT_DIR=\\x27" + q(wt.defaultParentDir) + "\\x27");',
    '      if (wt.uwtScriptPath) console.log("CONFIGURED_UWT=\\x27" + q(wt.uwtScriptPath) + "\\x27");',
    '    } catch {}',
    '  \' "$REPO_ROOT/ProjectSettings/Monocle.json")"',
    'fi',
    '',
    'case "$PARENT_DIR" in',
    '  /*) RESOLVED_PARENT="$PARENT_DIR" ;;',
    '  *) RESOLVED_PARENT="$(cd "$REPO_ROOT" && mkdir -p "$PARENT_DIR" && cd "$PARENT_DIR" && pwd -P)" ;;',
    'esac',
    'TARGET_PATH="$RESOLVED_PARENT/${REPO_NAME}-${SAFE_SLUG}"',
    '',
    'UWT=""',
    'for candidate in \\',
    '  "$CONFIGURED_UWT" \\',
    '  "$REPO_ROOT/$CONFIGURED_UWT" \\',
    '  "$REPO_ROOT/.agents/skills/unity-worktree-cow/scripts/unity-worktree-cow.sh" \\',
    '  "$REPO_ROOT/.claude/skills/unity-worktree-cow/scripts/unity-worktree-cow.sh" \\',
    '  "$REPO_ROOT/.github/skills/unity-worktree-cow/scripts/unity-worktree-cow.sh"; do',
    '  if [ -n "$candidate" ] && [ -f "$candidate" ]; then UWT="$candidate"; break; fi',
    'done',
    'if [ -z "$UWT" ] && command -v uwt >/dev/null 2>&1; then',
    '  UWT="$(command -v uwt)"',
    'fi',
    '',
    'if [ -n "$UWT" ]; then',
    '  (cd "$REPO_ROOT" && bash "$UWT" new "$WT_NAME" "$TARGET_PATH") >&2',
    'else',
    '  git -C "$REPO_ROOT" worktree add -b "$WT_NAME" "$TARGET_PATH" >&2 || git -C "$REPO_ROOT" worktree add "$TARGET_PATH" "$WT_NAME" >&2',
    'fi',
    '',
    'if [ -f "$TARGET_PATH/Library/Monocle/mcp/monocle-mcp.js" ] && command -v node >/dev/null 2>&1; then',
    '  node "$TARGET_PATH/Library/Monocle/mcp/monocle-mcp.js" --worktree-init "$TARGET_PATH" >&2 || {',
    '    rc=$?',
    '    if [ "$rc" -ne 2 ]; then exit "$rc"; fi',
    '  }',
    'fi',
    '',
    'printf \'%s\\n\' "$TARGET_PATH"',
    ''
  ].join('\n');
}

function isMonocleManagedClaudeWorktreeHook(worktreeCreateArray) {
  if (!Array.isArray(worktreeCreateArray)) return false;
  for (const item of worktreeCreateArray) {
    if (!item || typeof item !== 'object') continue;
    if (
      typeof item.command === 'string' &&
      item.command.includes('.monocle/hooks/claude-worktree-create.sh')
    ) {
      return true;
    }
    if (Array.isArray(item.hooks)) {
      for (const sub of item.hooks) {
        if (
          sub &&
          typeof sub.command === 'string' &&
          sub.command.includes('.monocle/hooks/claude-worktree-create.sh')
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

function shouldGitIgnoreGeneratedAdapters(monocleConfig) {
  if (!monocleConfig || typeof monocleConfig !== 'object') return true;
  const sg = monocleConfig.styleGuide;
  if (!sg || typeof sg !== 'object') return true;
  const agents = sg.agents;
  if (!agents || typeof agents !== 'object') return true;
  if (agents.gitIgnoreGeneratedAdapters === undefined) return true;
  return Boolean(agents.gitIgnoreGeneratedAdapters);
}

function ensureDotMonocleInGitIgnore(projectRoot) {
  const giPath = path.join(projectRoot, '.gitignore');
  const existing = fs.existsSync(giPath)
    ? fs.readFileSync(giPath, 'utf8').replace(/\r\n/g, '\n')
    : '';

  const lines = existing.split('\n').map((l) => l.trim());
  if (lines.includes('.monocle/') || lines.includes('/.monocle/') || lines.includes('.monocle')) {
    return false;
  }

  const beginMarker = '# BEGIN MONOCLE:STYLE-ADAPTERS';
  const endMarker = '# END MONOCLE:STYLE-ADAPTERS';
  const existingBlockEntries = [];
  const bIdx = existing.indexOf(beginMarker);
  const eIdx = bIdx >= 0 ? existing.indexOf(endMarker, bIdx) : -1;
  if (bIdx >= 0 && eIdx > bIdx) {
    const firstNl = existing.indexOf('\n', bIdx);
    if (firstNl > 0 && firstNl < eIdx) {
      for (const l of existing.slice(firstNl + 1, eIdx).split('\n')) {
        if (l.trim()) existingBlockEntries.push(l.trim());
      }
    }
  }
  existingBlockEntries.push('.monocle/');
  const updated = upsertGitIgnoreAdapterBlock(existing, existingBlockEntries);
  return writeTextIfChanged(giPath, updated);
}

/**
 * Generate `.monocle/hooks/worktree-setup.sh` and `.monocle/hooks/claude-worktree-create.sh`
 * and merge non-destructively into `.cursor/worktrees.json` and `.claude/settings.json`
 * whenever `uwt` is detected and `worktrees.autoConfigureAgentHooks` is enabled.
 * Respects `styleGuide.agents.gitIgnoreGeneratedAdapters` before touching `.gitignore`.
 *
 * @param {string} projectRoot
 * @param {{ appName?: string, forceAllIdeConfigs?: boolean, uwtScriptPath?: string }} [options]
 */
function syncWorktreeAgentHooksOnDisk(projectRoot, options = {}) {
  const normRoot = normalizeFsPath(projectRoot);
  const monocleCfg = loadMonocleConfig(normRoot);
  const wtConfig = loadWorktreesConfig(normRoot);
  const wiredFiles = [];

  if (!wtConfig.enabled || !wtConfig.autoConfigureAgentHooks) {
    return wiredFiles;
  }

  const { discoverUwtScript } = require('./uwtManager');
  const uwt = discoverUwtScript(normRoot, {
    uwtScriptPath: options.uwtScriptPath
  });
  if (!uwt.found) {
    return wiredFiles;
  }

  const setupHookPath = path.join(normRoot, ...WORKTREE_SETUP_HOOK_REL.split('/'));
  writeExecutableLfScript(setupHookPath, buildWorktreeSetupHookScript());
  wiredFiles.push(WORKTREE_SETUP_HOOK_REL);

  const claudeHookPath = path.join(
    normRoot,
    ...CLAUDE_WORKTREE_CREATE_HOOK_REL.split('/')
  );
  writeExecutableLfScript(claudeHookPath, buildClaudeWorktreeCreateHookScript());
  wiredFiles.push(CLAUDE_WORKTREE_CREATE_HOOK_REL);

  const appLower = String(options.appName || '').toLowerCase();

  // 1. Cursor (.cursor/worktrees.json)
  const cursorDir = path.join(normRoot, '.cursor');
  if (
    options.forceAllIdeConfigs ||
    fs.existsSync(cursorDir) ||
    appLower.includes('cursor')
  ) {
    fs.mkdirSync(cursorDir, { recursive: true });
    const cursorWtPath = path.join(cursorDir, 'worktrees.json');
    const root = readJsonSafe(cursorWtPath) || {};
    if (!Array.isArray(root['setup-worktree'])) {
      root['setup-worktree'] = [];
    }
    const hookCmd = 'bash .monocle/hooks/worktree-setup.sh "$PWD"';
    const hasHook = root['setup-worktree'].some(
      (c) => typeof c === 'string' && c.includes('.monocle/hooks/worktree-setup.sh')
    );
    if (!hasHook) {
      root['setup-worktree'].push(hookCmd);
    }
    writeTextIfChanged(cursorWtPath, `${JSON.stringify(root, null, 2)}\n`);
    wiredFiles.push('.cursor/worktrees.json');
  }

  // 2. Claude Code (.claude/settings.json)
  const claudeDir = path.join(normRoot, '.claude');
  if (
    options.forceAllIdeConfigs ||
    fs.existsSync(claudeDir) ||
    fs.existsSync(path.join(normRoot, 'CLAUDE.md')) ||
    fs.existsSync(path.join(normRoot, '.mcp.json'))
  ) {
    fs.mkdirSync(claudeDir, { recursive: true });
    const claudeSettingsPath = path.join(claudeDir, 'settings.json');
    const claudeRoot = readJsonSafe(claudeSettingsPath) || {};
    if (
      !claudeRoot.hooks ||
      typeof claudeRoot.hooks !== 'object' ||
      Array.isArray(claudeRoot.hooks)
    ) {
      claudeRoot.hooks = {};
    }

    const existingWc = claudeRoot.hooks.WorktreeCreate;
    const canManage =
      !existingWc ||
      (Array.isArray(existingWc) && existingWc.length === 0) ||
      isMonocleManagedClaudeWorktreeHook(existingWc);

    if (canManage) {
      claudeRoot.hooks.WorktreeCreate = [
        {
          hooks: [
            {
              type: 'command',
              command:
                'bash "${CLAUDE_PROJECT_DIR:-.}/.monocle/hooks/claude-worktree-create.sh"'
            }
          ]
        }
      ];
      writeTextIfChanged(claudeSettingsPath, `${JSON.stringify(claudeRoot, null, 2)}\n`);
      wiredFiles.push('.claude/settings.json');
    }
  }

  if (shouldGitIgnoreGeneratedAdapters(monocleCfg)) {
    ensureDotMonocleInGitIgnore(normRoot);
  }
  return wiredFiles;
}

module.exports = {
  WORKTREE_SETUP_HOOK_REL,
  CLAUDE_WORKTREE_CREATE_HOOK_REL,
  writeExecutableLfScript,
  buildWorktreeSetupHookScript,
  buildClaudeWorktreeCreateHookScript,
  isMonocleManagedClaudeWorktreeHook,
  shouldGitIgnoreGeneratedAdapters,
  ensureDotMonocleInGitIgnore,
  syncWorktreeAgentHooksOnDisk
};
