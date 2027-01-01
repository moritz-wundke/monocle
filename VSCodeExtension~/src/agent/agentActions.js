const fs = require('fs');
const path = require('path');
const {
  AGENT_CONTEXT_REL_PATH,
  syncAgentEnvironmentOnDisk
} = require('./agentSync');
const {
  detectUnityCli,
  runUnityCli,
  diagnoseUnityCliAndSafeMode
} = require('./unityCliIntegration');
const { resolveUnityPathToFsPath } = require('../console/stackTraceParser');
const { detectRigorCli } = require('../style/styleVerifier');
const { initializeStyleGuideInteractive } = require('../style/styleActions');
const {
  discoverUwtScript,
  normalizeScriptLf,
  ensureGitAttributesShellLf,
  installUwtSkill,
  diagnoseWorktreesAndUwt,
  coordinateUwtSeedGolden
} = require('../worktree/uwtManager');

let _outputChannel = null;

function getAgentOutputChannel(vscode) {
  if (!_outputChannel) {
    _outputChannel = vscode.window.createOutputChannel('Monocle AI & Unity CLI');
  }
  return _outputChannel;
}

/**
 * Open `Library/Monocle/agent-context.md` (generating it on disk first if missing).
 */
async function openAgentContextInteractive(
  vscode,
  projectRoot,
  { extensionRoot, upmIndex, asmdefIndex } = {}
) {
  if (!projectRoot) {
    vscode.window.showWarningMessage('Monocle: Open a Unity project workspace first.');
    return;
  }

  const ctxPath = path.join(projectRoot, AGENT_CONTEXT_REL_PATH);
  if (!fs.existsSync(ctxPath)) {
    syncAgentEnvironmentOnDisk(projectRoot, {
      extensionRoot,
      upmIndex,
      asmdefIndex,
      appName: vscode.env.appName,
      forceConfigure: true
    });
  }

  if (!fs.existsSync(ctxPath)) {
    vscode.window.showWarningMessage('Monocle: Could not generate agent-context.md.');
    return;
  }

  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(ctxPath));
  await vscode.window.showTextDocument(doc, { preview: false });
}

/**
 * Interactive Command (`monocle.configureAgents`):
 *  - Sync workspace MCP server (`Library/Monocle/mcp`), MCP configs, Agent Context Map, and harvested UPM skills
 *  - Install `com.unity.pipeline` on Unity 6+ for live `unity command` / `unity mcp`
 *  - Configure global AI clients via official `unity` CLI (`unity mcp configure` & `unity skill install/refresh`)
 *  - Open `Library/Monocle/agent-context.md`
 */
async function configureAgentsInteractive(
  vscode,
  projectRoot,
  { extensionRoot, unityBridge, getUpmIndex, asmdefIndex, onReload } = {}
) {
  if (!projectRoot) {
    vscode.window.showWarningMessage('Monocle: Open a Unity project workspace first.');
    return;
  }

  const diag = await diagnoseUnityCliAndSafeMode(projectRoot);
  const cliDetected = diag.unityCli.installed;

  const items = [
    {
      label: '$(sparkle) Sync Workspace AI Agents, MCP & UPM Package Skills Now',
      description: 'Recommended',
      detail:
        'Updates Library/Monocle/mcp, agent-context.md, .mcp.json, Antigravity/Cursor/VS Code MCP configs, and harvests UPM Skills~',
      id: 'syncWorkspace'
    },
    {
      label: '$(book) Open AI Agent Project Context Map (agent-context.md)',
      detail:
        'View the live UPM package path map, assembly boundaries, and harvested skills index generated for AI agents',
      id: 'openContext'
    },
    {
      label: '$(law) Initialize or Configure Unity Style Guide & Multi-Agent Rules...',
      detail:
        'Configure .editorconfig, AGENTS.md/CLAUDE.md/.mdc fan-out, UPM MonocleStyle~ packs, Roslyn UNT* guardrails, and Rigor verification',
      id: 'styleGuide'
    }
  ];

  const uwtDetected = discoverUwtScript(projectRoot);
  if (!uwtDetected.found) {
    items.push({
      label: '$(git-branch) Install unity-worktree-cow (uwt) Skill for Instant Parallel Worktrees',
      detail:
        'Installs Unity-Technologies/unity-worktree-cow via npx skills, enforces LF in .gitattributes, and wires Cursor/Claude hooks',
      id: 'installUwt'
    });
  } else {
    items.push({
      label: '$(database) Refresh Worktree Golden Snapshot (uwt seed)...',
      description: 'unity-worktree-cow',
      detail:
        'Prompts Unity to save modified scenes, closes locks cleanly, seeds .git/uwt/golden, and reopens Unity',
      id: 'seedUwt'
    });
  }

  if (diag.supportsPipeline && !diag.hasPipelineInManifest) {
    items.push({
      label: '$(plug) Install Unity Pipeline (com.unity.pipeline) for Live Unity CLI Commands',
      description: `Unity ${diag.unityVersion || '6+'}`,
      detail:
        'Enables live Scene, Hierarchy & GameObject control via `unity command` and `unity mcp`',
      id: 'installPipeline'
    });
  }

  if (cliDetected) {
    items.push({
      label: '$(tools) Register Official Unity CLI MCP & Skills in Global AI Clients...',
      description: `Unity CLI ${diag.unityCli.version || ''}`.trim(),
      detail:
        'Runs `unity mcp configure` and `unity skill install / refresh` for Antigravity, Claude Code, Cursor, Windsurf, VS Code, or Codex',
      id: 'configureGlobalCli'
    });
  }

  items.push({
    label: '$(pulse) Run AI Agent, Unity CLI, Safe Mode & Worktrees Doctor',
    detail: diag.safeModeDetected
      ? 'WARNING: Safe Mode / C# compile errors detected — inspect blocking CS#### diagnostics'
      : 'Verify Node.js, monocle-mcp, Unity CLI, Pipeline, and unity-worktree-cow (UWT001–UWT004)',
    id: 'doctor'
  });

  const picked = await vscode.window.showQuickPick(items, {
    title: 'Monocle — Configure AI Agents, MCP & Unity CLI',
    placeHolder: 'Select an AI Agent or Unity CLI setup action'
  });
  if (!picked) return;

  if (picked.id === 'openContext') {
    await openAgentContextInteractive(vscode, projectRoot, {
      extensionRoot,
      upmIndex: typeof getUpmIndex === 'function' ? getUpmIndex() : null,
      asmdefIndex
    });
    return;
  }

  if (picked.id === 'styleGuide') {
    await initializeStyleGuideInteractive(vscode, projectRoot, {
      unityBridge,
      getUpmIndex,
      asmdefIndex
    });
    return;
  }

  if (picked.id === 'doctor') {
    await diagnoseUnityCliAndAgentsInteractive(vscode, projectRoot, {
      extensionRoot,
      unityBridge,
      getUpmIndex,
      asmdefIndex
    });
    return;
  }

  if (picked.id === 'installUwt') {
    await vscode.commands.executeCommand('monocle.installUwtSkill');
    return;
  }

  if (picked.id === 'seedUwt') {
    await vscode.commands.executeCommand('monocle.uwtSeedGolden');
    return;
  }

  if (picked.id === 'syncWorkspace') {
    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: 'Monocle: Syncing AI Agent MCP configs, context map, and UPM package skills...'
      },
      async () => {
        if (unityBridge && unityBridge.isConnected()) {
          try {
            await unityBridge.syncAgents();
          } catch {
            // Fall through to disk sync
          }
        }
        const summary = syncAgentEnvironmentOnDisk(projectRoot, {
          extensionRoot,
          upmIndex: typeof getUpmIndex === 'function' ? getUpmIndex() : null,
          asmdefIndex,
          appName: vscode.env.appName,
          forceConfigure: true,
          forceAllIdeConfigs: true
        });

        const action = await vscode.window.showInformationMessage(
          `Monocle: Wired ${summary.wiredMcpConfigs.length} MCP config(s) and ${summary.harvestedSkillCount} skill(s) in .agents/skills/.`,
          'Open Context Map'
        );
        if (action === 'Open Context Map') {
          await openAgentContextInteractive(vscode, projectRoot, {
            extensionRoot,
            upmIndex: typeof getUpmIndex === 'function' ? getUpmIndex() : null,
            asmdefIndex
          });
        }
      }
    );
    return;
  }

  if (picked.id === 'installPipeline') {
    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: "Monocle: Installing 'com.unity.pipeline' for live Unity CLI integration..."
      },
      async () => {
        let installedOk = false;
        let errMessage = '';

        if (unityBridge && unityBridge.isConnected()) {
          try {
            await unityBridge.upmAddAndRemove({
              packagesToAdd: ['com.unity.pipeline']
            });
            installedOk = true;
          } catch (err) {
            errMessage = err.message;
          }
        } else if (cliDetected && diag.unityCli.binaryPath) {
          const res = await runUnityCli(
            ['pipeline', 'install', '--project-path', projectRoot, '--format', 'json'],
            { cwd: projectRoot, binaryPath: diag.unityCli.binaryPath, timeoutMs: 45000 }
          );
          installedOk = res.exitCode === 0;
          if (!installedOk) {
            errMessage = res.stderr.trim() || res.stdout.trim() || 'unity pipeline install failed.';
          }
        } else {
          errMessage = 'Open the project in Unity or install the Unity CLI first.';
        }

        if (installedOk) {
          syncAgentEnvironmentOnDisk(projectRoot, {
            extensionRoot,
            appName: vscode.env.appName,
            forceConfigure: true
          });
          if (typeof onReload === 'function') await onReload();
          vscode.window.showInformationMessage(
            "Monocle: Installed 'com.unity.pipeline' and wired 'unity-cli' MCP."
          );
        } else {
          vscode.window.showErrorMessage(
            `Monocle: Could not install 'com.unity.pipeline': ${errMessage}`
          );
        }
      }
    );
    return;
  }

  if (picked.id === 'configureGlobalCli') {
    const clientChoices = [
      { label: 'Antigravity', id: 'antigravity', supportsSkill: false, picked: /antigravity/i.test(vscode.env.appName) },
      { label: 'Claude Code', id: 'claude-code', supportsSkill: true, picked: true },
      { label: 'Cursor', id: 'cursor', supportsSkill: true, picked: /cursor/i.test(vscode.env.appName) },
      { label: 'Windsurf', id: 'windsurf', supportsSkill: true, picked: /windsurf/i.test(vscode.env.appName) },
      { label: 'VS Code', id: 'vscode', supportsSkill: true, picked: /visual studio code/i.test(vscode.env.appName) },
      { label: 'Claude Desktop', id: 'claude', supportsSkill: false, picked: false },
      { label: 'Codex', id: 'codex', supportsSkill: true, picked: false }
    ];

    const selectedClients = await vscode.window.showQuickPick(clientChoices, {
      title: 'Configure Global AI Clients with Official Unity CLI',
      placeHolder: 'Select AI clients to configure with `unity mcp configure` and `unity skill install`',
      canPickMany: true
    });
    if (!selectedClients || selectedClients.length === 0) return;

    const chan = getAgentOutputChannel(vscode);
    chan.show(true);
    chan.appendLine(`[Monocle] Running Unity CLI configuration for ${selectedClients.length} client(s)...`);

    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: 'Monocle: Configuring AI clients via Unity CLI...'
      },
      async () => {
        for (const client of selectedClients) {
          const mcpRes = await runUnityCli(
            ['mcp', 'configure', client.id, '--project-path', projectRoot, '--yes'],
            { cwd: projectRoot, binaryPath: diag.unityCli.binaryPath, timeoutMs: 20000 }
          );
          chan.appendLine(
            `  [mcp configure ${client.id}] exit=${mcpRes.exitCode} ${(mcpRes.stdout || mcpRes.stderr).trim()}`
          );

          if (client.supportsSkill) {
            const skillRes = await runUnityCli(
              ['skill', 'install', client.id, '--yes'],
              { cwd: projectRoot, binaryPath: diag.unityCli.binaryPath, timeoutMs: 20000 }
            );
            chan.appendLine(
              `  [skill install ${client.id}] exit=${skillRes.exitCode} ${(skillRes.stdout || skillRes.stderr).trim()}`
            );
          }
        }
        await runUnityCli(['skill', 'refresh', '--yes'], {
          cwd: projectRoot,
          binaryPath: diag.unityCli.binaryPath,
          timeoutMs: 15000
        });
      }
    );

    vscode.window.showInformationMessage(
      `Monocle: Configured ${selectedClients.map((c) => c.label).join(', ')} via Unity CLI.`
    );
  }
}

/**
 * Interactive Command (`monocle.diagnoseUnityCliAndAgents`):
 * Displays a complete diagnostic report for `monocle-mcp`, MCP configs, harvested skills,
 * official `unity` CLI, `com.unity.pipeline`, and Safe Mode blocking `CS####` compiler errors.
 */
async function diagnoseUnityCliAndAgentsInteractive(
  vscode,
  projectRoot,
  { extensionRoot, unityBridge, getUpmIndex, asmdefIndex } = {}
) {
  if (!projectRoot) {
    vscode.window.showWarningMessage('Monocle: Open a Unity project workspace first.');
    return;
  }

  const upmIndex = typeof getUpmIndex === 'function' ? getUpmIndex() : null;
  const packagesMap = new Map();
  if (upmIndex && Array.isArray(upmIndex.packages)) {
    for (const p of upmIndex.packages) packagesMap.set(p.name, p);
  }

  const summary = syncAgentEnvironmentOnDisk(projectRoot, {
    extensionRoot,
    upmIndex,
    asmdefIndex,
    appName: vscode.env.appName
  });
  const diag = await diagnoseUnityCliAndSafeMode(projectRoot);
  const cli = detectUnityCli({ forceRefresh: true });
  const rigorCli = await detectRigorCli();
  const uwtReport = await diagnoseWorktreesAndUwt(projectRoot);
  const bridgeConnected = Boolean(unityBridge && unityBridge.isConnected());
  const bridgeState = unityBridge ? unityBridge.getUnityState() : null;

  const chan = getAgentOutputChannel(vscode);
  chan.clear();
  chan.appendLine('======================================================================');
  chan.appendLine(' Monocle — AI Agents, MCP & Unity CLI Diagnostic Report');
  chan.appendLine('======================================================================');
  chan.appendLine(`Project Root       : ${projectRoot}`);
  chan.appendLine(`Unity Version      : ${diag.unityVersion || (bridgeState && bridgeState.unityVersion) || 'Unknown'}`);
  chan.appendLine(
    `Live Bridge Status : ${unityBridge ? unityBridge.getStatus() : 'disabled'}${
      bridgeConnected && bridgeState && bridgeState.scriptCompilationFailed
        ? ' (WARNING: Script Compilation Failed)'
        : ''
    }`
  );
  chan.appendLine(`MCP Server Bundle  : ${summary.mcpBundleSynced ? 'OK' : 'MISSING'} (${summary.mcpEntryPath})`);
  chan.appendLine(`Agent Context Map  : ${summary.agentContextPath}`);
  chan.appendLine(
    `Wired MCP Configs  : ${summary.wiredMcpConfigs.length > 0 ? summary.wiredMcpConfigs.join(', ') : 'none'}`
  );
  chan.appendLine(
    `Workspace Skills   : ${summary.harvestedSkills.map((s) => `${s.skillName} [${s.packageName}]`).join(', ') || 'none'}`
  );
  if (summary.styleGuide) {
    chan.appendLine(
      `Style Guide        : ${
        summary.styleGuide.active
          ? `ACTIVE (preset: ${summary.styleGuide.preset}, UPM style packs: ${summary.styleGuide.stylePackCount})`
          : 'INACTIVE (run Monocle: Initialize or Configure Unity Style Guide to enable)'
      }`
    );
  }
  chan.appendLine(
    `Rigor Verifier CLI : ${
      rigorCli.installed
        ? `${rigorCli.binaryPath} (${rigorCli.version || 'installed'})`
        : 'Not detected on PATH (optional PITL engine; Monocle topology + Roslyn active)'
    }`
  );
  chan.appendLine('');
  chan.appendLine('--- Official Unity CLI & Pipeline ---');
  chan.appendLine(
    `Unity CLI Binary   : ${cli.installed ? `${cli.binaryPath} (${cli.version})` : 'Not detected on PATH'}`
  );
  chan.appendLine(
    `Unity Pipeline Pkg : ${
      diag.hasPipelineInManifest
        ? `Installed (${diag.pipelineVersionInManifest})`
        : diag.supportsPipeline
          ? 'Not installed (Unity 6+ eligible — install via Monocle: Configure AI Agents)'
          : 'Not applicable (requires Unity 6.0+; agents use monocle-unity MCP)'
    }`
  );
  chan.appendLine(
    `Safe Mode Detected : ${diag.safeModeDetected ? 'YES (Pipeline & Editor packages disabled until C# compile errors are fixed!)' : 'No'}`
  );

  if (diag.compilerErrors.length > 0) {
    chan.appendLine('');
    chan.appendLine(`--- Compiler Errors in Editor.log (${diag.compilerErrors.length}) ---`);
    for (const err of diag.compilerErrors) {
      chan.appendLine(`  ${err.raw}`);
    }
  }

  chan.appendLine('');
  chan.appendLine('--- Parallel Worktrees & unity-worktree-cow (UWT001–UWT004) ---');
  chan.appendLine(
    `Worktree Identity  : hash=${uwtReport.worktreeState.projectRootHash}, linked=${uwtReport.worktreeState.isLinkedWorktree}, branch=${uwtReport.worktreeState.branch || '(detached/none)'}`
  );
  if (
    Array.isArray(summary.wiredWorktreeHooks) &&
    summary.wiredWorktreeHooks.length > 0
  ) {
    chan.appendLine(
      `Wired Agent Hooks  : ${summary.wiredWorktreeHooks.join(', ')}`
    );
  }
  for (const d of uwtReport.diagnostics) {
    const tag = d.severity.toUpperCase().padEnd(7);
    chan.appendLine(`  [${d.code}] ${tag} ${d.title}: ${d.message}`);
    if (d.quickFixTitle) {
      chan.appendLine(`            -> Quick Fix: ${d.quickFixTitle}`);
    }
  }
  chan.appendLine('======================================================================');
  chan.show(true);

  if (diag.safeModeDetected && diag.compilerErrors.length > 0) {
    const firstErr = diag.compilerErrors[0];
    const resolvedFs = resolveUnityPathToFsPath(firstErr.file, projectRoot, packagesMap);
    const jumpChoice = await vscode.window.showWarningMessage(
      `Monocle: Unity Safe Mode / C# compile errors detected (${diag.compilerErrors.length} error(s), starting with ${firstErr.code} in ${path.basename(firstErr.file)}).`,
      ...(resolvedFs ? ['Open First Compile Error'] : [])
    );
    if (jumpChoice === 'Open First Compile Error' && resolvedFs) {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(resolvedFs));
      const lineIdx = Math.max(0, (firstErr.line || 1) - 1);
      const colIdx = Math.max(0, (firstErr.column || 1) - 1);
      const pos = new vscode.Position(lineIdx, colIdx);
      await vscode.window.showTextDocument(doc, {
        selection: new vscode.Range(pos, pos)
      });
    }
  } else {
    const actionableUwt = uwtReport.diagnostics.find((d) => Boolean(d.quickFix));
    const quickButtons = actionableUwt && actionableUwt.quickFixTitle
      ? [actionableUwt.quickFixTitle]
      : [];
    const choice = await vscode.window.showInformationMessage(
      `Monocle Doctor: MCP ready (${summary.wiredMcpConfigs.length} config(s), ${summary.harvestedSkillCount} skill(s)), Live Bridge: ${
        bridgeConnected ? 'Connected' : 'Offline'
      }, uwt: ${uwtReport.uwt.found ? 'Detected' : 'Not installed'}.`,
      ...quickButtons
    );
    if (choice && actionableUwt && choice === actionableUwt.quickFixTitle) {
      if (actionableUwt.quickFix === 'installUwtSkill') {
        await vscode.commands.executeCommand('monocle.installUwtSkill');
      } else if (actionableUwt.quickFix === 'uwtSeedGolden') {
        await vscode.commands.executeCommand('monocle.uwtSeedGolden');
      } else if (
        actionableUwt.quickFix === 'normalizeCrLf' &&
        uwtReport.uwt.scriptPath
      ) {
        normalizeScriptLf(uwtReport.uwt.scriptPath);
        ensureGitAttributesShellLf(projectRoot);
        vscode.window.showInformationMessage(
          "Monocle: Normalized unity-worktree-cow.sh to LF and added '*.sh text eol=lf' to .gitattributes."
        );
      }
    }
  }
}

function disposeAgentOutputChannel() {
  if (_outputChannel) {
    _outputChannel.dispose();
    _outputChannel = null;
  }
}

module.exports = {
  openAgentContextInteractive,
  configureAgentsInteractive,
  diagnoseUnityCliAndAgentsInteractive,
  disposeAgentOutputChannel
};
