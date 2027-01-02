'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const {
  readJsonSafe,
  normalizeFsPath,
  pathsEqual
} = require('../upmIndexLoader');
const {
  BRIDGE_REL_PATH,
  isProcessAlive,
  isPidNamespaceIsolated
} = require('../bridge/unityBridgeClient');
const { syncAgentEnvironmentOnDisk } = require('../agent/agentSync');
const { syncMcpRuntimeBundle } = require('../agent/agentSync');
const {
  computeProjectRootHash,
  loadWorktreesConfig,
  sanitizeBranchForFolderName,
  inspectGitWorktreeState
} = require('./worktreeUtils');
const { runWorktreeInit } = require('./worktreeInit');
const {
  discoverUwtScript,
  runUwtCommand,
  installUwtSkill,
  checkLocalFileUpmDepthCompatibility,
  coordinateUwtSeedGolden
} = require('./uwtManager');

let _worktreeOutputChannel = null;

function getWorktreeOutputChannel(vscode) {
  if (!_worktreeOutputChannel) {
    _worktreeOutputChannel = vscode.window.createOutputChannel('Monocle');
  }
  return _worktreeOutputChannel;
}

function disposeWorktreeResources() {
  if (_worktreeOutputChannel) {
    _worktreeOutputChannel.dispose();
    _worktreeOutputChannel = null;
  }
}

/**
 * Inspect live Unity Editor status for any worktree directory on disk by validating its
 * `Library/Monocle/bridge.json` against that worktree's `projectRootHash` and PID liveness.
 *
 * @param {string} worktreePath
 */
function inspectWorktreeLiveBridgeStatus(worktreePath) {
  const bridgePath = path.join(worktreePath, BRIDGE_REL_PATH);
  const meta = readJsonSafe(bridgePath);
  if (!meta || typeof meta !== 'object') {
    const hasLockfile = fs.existsSync(path.join(worktreePath, 'Temp', 'UnityLockfile'));
    return {
      unityRunning: hasLockfile,
      viaBridge: false,
      pid: null,
      port: null,
      unityVersion: null
    };
  }

  const expectedHash = computeProjectRootHash(worktreePath);
  if (
    meta.projectRootHash &&
    String(meta.projectRootHash).trim().toLowerCase() !== expectedHash
  ) {
    return {
      unityRunning: false,
      viaBridge: false,
      pid: null,
      port: null,
      unityVersion: null
    };
  }

  const pid = Number(meta.pid || 0);
  const alive =
    pid > 0 &&
    (isProcessAlive(pid) ||
      (isPidNamespaceIsolated() && fs.existsSync(path.join(worktreePath, 'Temp', 'UnityLockfile'))));
  if (!alive) {
    return {
      unityRunning: false,
      viaBridge: false,
      pid: null,
      port: null,
      unityVersion: null
    };
  }

  return {
    unityRunning: true,
    viaBridge: true,
    pid,
    port: Number(meta.port || 0) || null,
    unityVersion: meta.unityVersion || null
  };
}

function resolveBestOpenTargetForWorktree(worktreePath) {
  const folderName = path.basename(worktreePath);
  const preferredWs = path.join(worktreePath, `${folderName}.code-workspace`);
  if (fs.existsSync(preferredWs)) return preferredWs;

  try {
    const anyWs = fs
      .readdirSync(worktreePath)
      .find((f) => f.endsWith('.code-workspace'));
    if (anyWs) return path.join(worktreePath, anyWs);
  } catch {
    // Ignore
  }
  return worktreePath;
}

async function openWorktreeInEditorWindow(vscode, worktreePath, { forceNewWindow = true } = {}) {
  const appLower = String((vscode.env && vscode.env.appName) || '').toLowerCase();
  if (appLower.includes('zed')) {
    try {
      const child = spawn('zed', [worktreePath], {
        cwd: worktreePath,
        detached: true,
        stdio: 'ignore'
      });
      child.unref();
      return;
    } catch {
      // Fall back to vscode.openFolder
    }
  }

  const target = resolveBestOpenTargetForWorktree(worktreePath);
  await vscode.commands.executeCommand(
    'vscode.openFolder',
    vscode.Uri.file(target),
    { forceNewWindow }
  );
}

/**
 * Command: `monocle.installUwtSkill`
 * Installs `Unity-Technologies/unity-worktree-cow` via `npx -y skills add`, ensures `.gitattributes` LF rule,
 * and triggers agent sync to wire `.monocle/hooks/` + Cursor/Claude worktree hooks.
 */
async function installUwtSkillInteractive(
  vscode,
  projectRoot,
  { extensionRoot, unityBridge, getUpmIndex, asmdefIndex, onWorktreeStateChanged } = {}
) {
  if (!projectRoot) {
    vscode.window.showWarningMessage('Monocle: Open a Unity project workspace first.');
    return;
  }

  const chan = getWorktreeOutputChannel(vscode);
  chan.show(true);
  chan.appendLine(
    `[Monocle] Installing Unity-Technologies/unity-worktree-cow skill in '${projectRoot}'...`
  );

  const res = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: 'Monocle: Installing unity-worktree-cow (uwt) skill...'
    },
    async () =>
      installUwtSkill(projectRoot, {
        onLine: (line) => chan.appendLine(`  ${line}`)
      })
  );

  if (!res.ok) {
    vscode.window.showErrorMessage(
      `Monocle: Failed to install unity-worktree-cow skill: ${res.error}`
    );
    return;
  }

  if (unityBridge && unityBridge.isConnected()) {
    try {
      await unityBridge.syncAgents();
    } catch {
      // Fall back to disk sync
    }
  }

  const syncSummary = syncAgentEnvironmentOnDisk(projectRoot, {
    extensionRoot,
    upmIndex: typeof getUpmIndex === 'function' ? getUpmIndex() : null,
    asmdefIndex,
    appName: vscode.env.appName,
    forceConfigure: true
  });

  if (typeof onWorktreeStateChanged === 'function') {
    await onWorktreeStateChanged();
  }

  const choice = await vscode.window.showInformationMessage(
    `Monocle: Installed unity-worktree-cow (${res.scriptPath || 'uwt'}), enforced '*.sh text eol=lf' in .gitattributes, and wired ${(syncSummary.wiredWorktreeHooks || []).length} worktree hook file(s).`,
    'Seed Golden Snapshot (uwt seed)'
  );
  if (choice === 'Seed Golden Snapshot (uwt seed)') {
    await uwtSeedGoldenInteractive(vscode, projectRoot, {
      unityBridge,
      onWorktreeStateChanged
    });
  }
}

/**
 * Command: `monocle.uwtSeedGolden`
 * Orchestrates graceful Unity scene-save shutdown -> lock wait -> `uwt seed` -> `monocle-golden-meta.json` -> Unity reopen.
 */
async function uwtSeedGoldenInteractive(
  vscode,
  projectRoot,
  { unityBridge, onWorktreeStateChanged } = {}
) {
  if (!projectRoot) {
    vscode.window.showWarningMessage('Monocle: Open a Unity project workspace first.');
    return;
  }

  const chan = getWorktreeOutputChannel(vscode);
  chan.show(true);
  chan.appendLine('[Monocle] Starting Editor-coordinated golden snapshot refresh (uwt seed)...');

  const res = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: 'Monocle: Refreshing Worktree Golden Snapshot (uwt seed)',
      cancellable: false
    },
    async (progress) =>
      coordinateUwtSeedGolden(projectRoot, {
        unityBridge,
        onProgress: (stepMsg) => {
          chan.appendLine(`[Monocle] ${stepMsg}`);
          progress.report({ message: stepMsg });
        },
        onLine: (line) => chan.appendLine(`  [uwt] ${line}`),
        confirmUncommitted: async (dirtyLines) => {
          const pick = await vscode.window.showWarningMessage(
            `Monocle: Uncommitted modifications detected in ProjectVersion.txt or Packages/manifest.json (${dirtyLines.join(', ')}). Seed golden snapshot with current working tree state anyway?`,
            { modal: true },
            'Proceed with uwt seed'
          );
          return pick === 'Proceed with uwt seed';
        }
      })
  );

  if (typeof onWorktreeStateChanged === 'function') {
    await onWorktreeStateChanged();
  }

  if (res.canceled) {
    chan.appendLine('[Monocle] uwt seed canceled.');
    vscode.window.showInformationMessage('Monocle: Golden snapshot refresh (uwt seed) canceled.');
    return;
  }

  if (!res.ok) {
    chan.appendLine(`[Monocle] uwt seed failed (${res.stage}): ${res.error}`);
    const buttons = res.quickFix === 'installUwtSkill' ? ['Install unity-worktree-cow Skill'] : [];
    const pick = await vscode.window.showErrorMessage(
      `Monocle: Could not seed golden Library snapshot: ${res.error}`,
      ...buttons
    );
    if (pick === 'Install unity-worktree-cow Skill') {
      await vscode.commands.executeCommand('monocle.installUwtSkill');
    }
    return;
  }

  chan.appendLine(
    `[Monocle] Seeded golden Library snapshot successfully (${res.goldenMetaPath || '.git/uwt/golden'}).`
  );
  vscode.window.showInformationMessage(
    `Monocle: Refreshed Copy-on-Write golden snapshot (.git/uwt/golden)${res.relaunchedUnity ? ' and relaunched Unity Editor.' : '.'}`
  );
}

/**
 * Command: `monocle.uwtCreateWorktree`
 * Prompts for branch & target path -> validates UWT004 `file:` depth -> runs `$uwt new <branch> <targetPath>`
 * -> runs `monocle-mcp.js --worktree-init <targetPath>` -> prompts "Open in New Editor Window".
 */
async function uwtCreateWorktreeInteractive(
  vscode,
  projectRoot,
  { extensionRoot, onWorktreeStateChanged } = {}
) {
  if (!projectRoot) {
    vscode.window.showWarningMessage('Monocle: Open a Unity project workspace first.');
    return;
  }

  const wtState = inspectGitWorktreeState(projectRoot, { runGitCli: true });
  const mainRoot = wtState.mainWorktreePath || projectRoot;
  const wtConfig = loadWorktreesConfig(mainRoot);
  const uwt = discoverUwtScript(projectRoot, { mainWorktreePath: mainRoot });

  if (!uwt.found || !uwt.scriptPath) {
    const installChoice = await vscode.window.showWarningMessage(
      "Monocle: 'unity-worktree-cow' (uwt) is not installed in this project yet.",
      'Install unity-worktree-cow Skill',
      'Cancel'
    );
    if (installChoice === 'Install unity-worktree-cow Skill') {
      await vscode.commands.executeCommand('monocle.installUwtSkill');
    }
    return;
  }

  const branchInput = await vscode.window.showInputBox({
    title: 'Monocle — Create Copy-on-Write Worktree (uwt new)',
    prompt: 'Enter the Git branch name for the new parallel Unity worktree',
    placeHolder: 'feat/ai-director',
    validateInput: (val) => {
      const t = String(val || '').trim();
      if (!t) return 'Branch name is required.';
      if (/\s/.test(t) || t.includes('..') || t.endsWith('.lock')) {
        return 'Invalid Git branch name.';
      }
      return null;
    }
  });
  if (!branchInput) return;
  const branchName = branchInput.trim();

  const repoName = path.basename(mainRoot);
  const branchSlug = sanitizeBranchForFolderName(branchName);
  const defaultTarget = normalizeFsPath(
    path.resolve(mainRoot, wtConfig.defaultParentDir || '..', `${repoName}-${branchSlug}`)
  );

  const targetInput = await vscode.window.showInputBox({
    title: 'Monocle — Target Worktree Directory',
    prompt:
      'Confirm target worktree directory (keep sibling path ../<Repo>-<branch> so relative file:../ UPM packages resolve cleanly)',
    value: defaultTarget,
    validateInput: (val) => {
      const t = String(val || '').trim();
      if (!t) return 'Target directory path is required.';
      const abs = path.isAbsolute(t) ? t : path.resolve(mainRoot, t);
      if (fs.existsSync(abs)) {
        try {
          if (fs.readdirSync(abs).length > 0) {
            return `Target directory '${abs}' already exists and is not empty.`;
          }
        } catch {
          return `Target path '${abs}' already exists.`;
        }
      }
      return null;
    }
  });
  if (!targetInput) return;

  const targetPath = normalizeFsPath(
    path.isAbsolute(targetInput.trim())
      ? targetInput.trim()
      : path.resolve(mainRoot, targetInput.trim())
  );

  // UWT004 `file:` depth preflight on the chosen target parent directory
  const depthCheck = checkLocalFileUpmDepthCompatibility(
    mainRoot,
    path.dirname(targetPath)
  );
  if (!depthCheck.compatible) {
    const brokenList = depthCheck.brokenDependencies
      .map((b) => `${b.packageName} (${b.spec})`)
      .join(', ');
    const proceedAnyway = await vscode.window.showWarningMessage(
      `Monocle (UWT004): Target path '${targetPath}' changes directory nesting depth and will break relative local UPM dependencies: ${brokenList}. Recommended sibling path: '${defaultTarget}'.`,
      { modal: true },
      'Use Recommended Sibling Path',
      'Create Here Anyway'
    );
    if (!proceedAnyway) return;
    if (proceedAnyway === 'Use Recommended Sibling Path') {
      return uwtCreateWorktreeAtTarget(vscode, mainRoot, uwt.scriptPath, branchName, defaultTarget, {
        extensionRoot,
        onWorktreeStateChanged
      });
    }
  }

  return uwtCreateWorktreeAtTarget(vscode, mainRoot, uwt.scriptPath, branchName, targetPath, {
    extensionRoot,
    onWorktreeStateChanged
  });
}

async function uwtCreateWorktreeAtTarget(
  vscode,
  mainRoot,
  uwtScriptPath,
  branchName,
  targetPath,
  { extensionRoot, onWorktreeStateChanged } = {}
) {
  const chan = getWorktreeOutputChannel(vscode);
  chan.show(true);
  chan.appendLine(
    `[Monocle] Creating CoW worktree '${branchName}' at '${targetPath}' via uwt...`
  );

  let createRes = null;
  let initRes = null;

  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: `Monocle: Creating CoW worktree '${branchName}'...`
    },
    async (progress) => {
      progress.report({ message: 'Running uwt new & block-cloning Library/...' });
      createRes = await runUwtCommand(
        uwtScriptPath,
        ['new', branchName, targetPath],
        {
          cwd: mainRoot,
          timeoutMs: 180000,
          onLine: (line) => chan.appendLine(`  [uwt] ${line}`)
        }
      );
      if (createRes.exitCode !== 0) return;

      progress.report({ message: 'Sanitizing IPC bridge, workspace & topology (--worktree-init)...' });
      if (extensionRoot) {
        syncMcpRuntimeBundle(targetPath, extensionRoot);
      }
      initRes = runWorktreeInit(targetPath);
      chan.appendLine(
        `[Monocle] --worktree-init completed in ${initRes.durationMs}ms (exit=${initRes.exitCode}, hash=${initRes.projectRootHash}).`
      );
    }
  );

  if (typeof onWorktreeStateChanged === 'function') {
    await onWorktreeStateChanged();
  }

  if (!createRes || createRes.exitCode !== 0) {
    const errText =
      (createRes && (createRes.stderr || createRes.stdout || '').trim()) ||
      'uwt new failed.';
    const needsSeed = /golden|seed/i.test(errText);
    const pick = await vscode.window.showErrorMessage(
      `Monocle: Failed to create CoW worktree '${branchName}': ${errText}`,
      ...(needsSeed ? ['Seed Golden Snapshot (uwt seed)'] : [])
    );
    if (pick === 'Seed Golden Snapshot (uwt seed)') {
      await vscode.commands.executeCommand('monocle.uwtSeedGolden');
    }
    return;
  }

  const openChoice = await vscode.window.showInformationMessage(
    `Monocle: Created CoW worktree '${branchName}' at '${targetPath}'${
      initRes && initRes.sharedExternalPackages && initRes.sharedExternalPackages.length > 0
        ? ` (${initRes.sharedExternalPackages.length} shared external file: UPM package(s) write-guarded)`
        : ''
    }.`,
    'Open in New Editor Window',
    'Open in Current Window'
  );

  if (openChoice === 'Open in New Editor Window') {
    await openWorktreeInEditorWindow(vscode, targetPath, { forceNewWindow: true });
  } else if (openChoice === 'Open in Current Window') {
    await openWorktreeInEditorWindow(vscode, targetPath, { forceNewWindow: false });
  }
}

/**
 * Command: `monocle.uwtOpenWorktree`
 * QuickPick listing `git worktree list` entries with branch, `[MAIN]` / `[CoW]` badge, and live Editor status.
 */
async function uwtOpenWorktreeInteractive(vscode, projectRoot) {
  if (!projectRoot) {
    vscode.window.showWarningMessage('Monocle: Open a Unity project workspace first.');
    return;
  }

  const wtState = inspectGitWorktreeState(projectRoot, { runGitCli: true });
  const goldenExists = Boolean(
    wtState.gitCommonDir &&
      fs.existsSync(path.join(wtState.gitCommonDir, 'uwt', 'golden'))
  );

  const items = [];
  for (const wt of wtState.worktrees) {
    if (wt.bare) continue;
    const isCurrent =
      pathsEqual(wt.path, projectRoot) ||
      pathsEqual(wt.realpath, wtState.targetWorktreeRealpath);
    const hasLibrary = fs.existsSync(path.join(wt.path, 'Library'));
    const kindBadge = wt.isMain
      ? '[MAIN]'
      : hasLibrary || goldenExists
        ? '[CoW]'
        : '[WORKTREE]';
    const live = inspectWorktreeLiveBridgeStatus(wt.path);
    const liveLabel = live.unityRunning
      ? live.viaBridge
        ? `Unity Editor Connected (PID ${live.pid}${live.port ? `, :${live.port}` : ''})`
        : 'Unity Editor Open (Lockfile active)'
      : 'Unity Offline';

    items.push({
      label: `${live.unityRunning ? '$(pass-filled)' : '$(git-branch)'} ${wt.branch || '(detached)'} ${kindBadge}${isCurrent ? '  •  Current Window' : ''}`,
      description: liveLabel,
      detail: wt.path,
      wtPath: wt.path,
      isCurrent,
      action: 'open'
    });
  }

  items.push(
    {
      label: '',
      kind: vscode.QuickPickItemKind ? vscode.QuickPickItemKind.Separator : -1
    },
    {
      label: '$(add) Create New CoW Worktree (uwt new)...',
      detail: 'Spin up a parallel Git branch with block-cloned Library/ and isolated MCP bridge',
      action: 'create'
    },
    {
      label: '$(database) Refresh Worktree Golden Snapshot (uwt seed)...',
      detail:
        goldenExists
          ? 'Gracefully save/close Unity, update .git/uwt/golden, and relaunch Unity'
          : 'Seed initial .git/uwt/golden snapshot from the main worktree',
      action: 'seed'
    },
    {
      label: '$(trash) Remove CoW Worktree (uwt remove)...',
      detail: 'Safely delete a clean, inactive linked worktree',
      action: 'remove'
    }
  );

  const picked = await vscode.window.showQuickPick(items, {
    title: 'Monocle — Switch / Manage Parallel Unity Worktrees',
    placeHolder: 'Select a worktree to open or choose a unity-worktree-cow action'
  });
  if (!picked || !picked.action) return;

  if (picked.action === 'create') {
    await vscode.commands.executeCommand('monocle.uwtCreateWorktree');
    return;
  }
  if (picked.action === 'seed') {
    await vscode.commands.executeCommand('monocle.uwtSeedGolden');
    return;
  }
  if (picked.action === 'remove') {
    await vscode.commands.executeCommand('monocle.uwtRemoveWorktree');
    return;
  }
  if (picked.action === 'open' && picked.wtPath) {
    if (picked.isCurrent) {
      vscode.window.showInformationMessage(
        `Monocle: Worktree '${picked.wtPath}' is already open in this window.`
      );
      return;
    }
    await openWorktreeInEditorWindow(vscode, picked.wtPath, { forceNewWindow: true });
  }
}

function getWorktreeDirtyGitLines(worktreePath) {
  try {
    const out = execFileSync(
      'git',
      ['-C', worktreePath, 'status', '--porcelain'],
      {
        encoding: 'utf8',
        timeout: 3000,
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true
      }
    ).trim();
    return out
      ? out
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
      : [];
  } catch {
    return [];
  }
}

/**
 * Command: `monocle.uwtRemoveWorktree`
 * Confirms clean Git status and no active Unity Editor PID in that worktree, then delegates to `$uwt remove <path>`.
 */
async function uwtRemoveWorktreeInteractive(
  vscode,
  projectRoot,
  { onWorktreeStateChanged } = {}
) {
  if (!projectRoot) {
    vscode.window.showWarningMessage('Monocle: Open a Unity project workspace first.');
    return;
  }

  const wtState = inspectGitWorktreeState(projectRoot, { runGitCli: true });
  const mainRoot = wtState.mainWorktreePath || projectRoot;
  const removable = wtState.worktrees.filter((w) => !w.bare && !w.isMain);

  if (removable.length === 0) {
    vscode.window.showInformationMessage(
      'Monocle: No linked Git worktrees exist to remove.'
    );
    return;
  }

  const items = removable.map((wt) => {
    const isCurrent =
      pathsEqual(wt.path, projectRoot) ||
      pathsEqual(wt.realpath, wtState.targetWorktreeRealpath);
    const live = inspectWorktreeLiveBridgeStatus(wt.path);
    return {
      label: `$(git-branch) ${wt.branch || '(detached)'}${isCurrent ? '  •  (Currently Open in This Window)' : ''}`,
      description: live.unityRunning
        ? `Unity Editor Active${live.pid ? ` (PID ${live.pid})` : ''}`
        : 'Unity Offline',
      detail: wt.path,
      wt,
      isCurrent,
      live
    };
  });

  const picked = await vscode.window.showQuickPick(items, {
    title: 'Monocle — Remove Copy-on-Write Worktree',
    placeHolder: 'Select a linked worktree to remove'
  });
  if (!picked) return;

  if (picked.live.unityRunning) {
    vscode.window.showErrorMessage(
      `Monocle: Cannot remove worktree '${picked.wt.path}' while Unity Editor is running inside it${picked.live.pid ? ` (PID ${picked.live.pid})` : ''}. Close that Unity Editor instance first.`
    );
    return;
  }

  const dirtyLines = getWorktreeDirtyGitLines(picked.wt.path);
  if (dirtyLines.length > 0) {
    vscode.window.showErrorMessage(
      `Monocle: Refusing to remove worktree '${picked.wt.path}' because it has ${dirtyLines.length} uncommitted Git change(s). Commit, stash, or discard changes in that worktree first.`
    );
    return;
  }

  const confirm = await vscode.window.showWarningMessage(
    `Remove worktree '${picked.wt.branch || path.basename(picked.wt.path)}' at '${picked.wt.path}'?`,
    { modal: true },
    'Remove Worktree'
  );
  if (confirm !== 'Remove Worktree') return;

  const chan = getWorktreeOutputChannel(vscode);
  chan.show(true);
  chan.appendLine(`[Monocle] Removing worktree '${picked.wt.path}'...`);

  const uwt = discoverUwtScript(mainRoot, { mainWorktreePath: mainRoot });
  let exitCode = 0;
  let errOut = '';

  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: `Monocle: Removing worktree '${path.basename(picked.wt.path)}'...`
    },
    async () => {
      if (uwt.found && uwt.scriptPath) {
        const res = await runUwtCommand(uwt.scriptPath, ['remove', picked.wt.path], {
          cwd: mainRoot,
          timeoutMs: 120000,
          onLine: (line) => chan.appendLine(`  [uwt] ${line}`)
        });
        exitCode = res.exitCode;
        errOut = (res.stderr || res.stdout || '').trim();
      } else {
        try {
          execFileSync('git', ['-C', mainRoot, 'worktree', 'remove', picked.wt.path], {
            encoding: 'utf8',
            timeout: 30000,
            windowsHide: true
          });
        } catch (err) {
          exitCode = 1;
          errOut = err && err.message ? err.message : String(err);
        }
      }
    }
  );

  if (typeof onWorktreeStateChanged === 'function') {
    await onWorktreeStateChanged();
  }

  if (exitCode !== 0) {
    vscode.window.showErrorMessage(
      `Monocle: Failed to remove worktree '${picked.wt.path}': ${errOut}`
    );
    return;
  }

  vscode.window.showInformationMessage(
    `Monocle: Removed worktree '${picked.wt.path}'.`
  );
}

module.exports = {
  inspectWorktreeLiveBridgeStatus,
  resolveBestOpenTargetForWorktree,
  installUwtSkillInteractive,
  uwtSeedGoldenInteractive,
  uwtCreateWorktreeInteractive,
  uwtOpenWorktreeInteractive,
  uwtRemoveWorktreeInteractive,
  disposeWorktreeResources
};
