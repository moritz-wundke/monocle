'use strict';

const fs = require('fs');
const path = require('path');
const { MONOCLE_CONFIG_REL_PATH } = require('../upmIndexLoader');
const {
  resolveEffectiveStyleGuide,
  syncStyleGuideOnDisk,
  disableAndCleanStyleGuideOnDisk
} = require('./styleSync');
const { verifyProjectStyle } = require('./styleVerifier');

let _styleOutputChannel = null;
let _styleDiagnosticCollection = null;

function getStyleOutputChannel(vscode) {
  if (!_styleOutputChannel) {
    _styleOutputChannel = vscode.window.createOutputChannel('Monocle Style & Verifier');
  }
  return _styleOutputChannel;
}

function getOrCreateStyleDiagnosticCollection(vscode) {
  if (!_styleDiagnosticCollection) {
    _styleDiagnosticCollection =
      vscode.languages.createDiagnosticCollection('monocle-style');
  }
  return _styleDiagnosticCollection;
}

function disposeStyleResources() {
  if (_styleOutputChannel) {
    _styleOutputChannel.dispose();
    _styleOutputChannel = null;
  }
  if (_styleDiagnosticCollection) {
    _styleDiagnosticCollection.dispose();
    _styleDiagnosticCollection = null;
  }
}

/**
 * Publish unified verification diagnostics into VS Code's Problems panel (`monocle-style`).
 * @param {any} vscode
 * @param {string} projectRoot
 * @param {any[]} diagnostics
 */
function publishDiagnosticsToProblemsPanel(vscode, projectRoot, diagnostics) {
  const collection = getOrCreateStyleDiagnosticCollection(vscode);
  collection.clear();

  const byFile = new Map();
  for (const d of diagnostics || []) {
    // Compiler CS#### errors are already surfaced by C# Dev Kit / Roslyn; focus Problems panel on
    // Monocle topology, .meta, namespace/Editor-leak, and Rigor diagnostics so nothing duplicates.
    if (d.source === 'unity-compiler') continue;
    const targetFile =
      d.file && fs.existsSync(d.file) && fs.statSync(d.file).isFile() ? d.file : null;
    if (!targetFile) continue;

    const lineZero = Math.max(0, (Number(d.line) || 1) - 1);
    const colZero = Math.max(0, (Number(d.column) || 1) - 1);
    const range = new vscode.Range(lineZero, colZero, lineZero, colZero + 1);
    const sev =
      d.severity === 'error'
        ? vscode.DiagnosticSeverity.Error
        : vscode.DiagnosticSeverity.Warning;

    const vDiag = new vscode.Diagnostic(range, d.message, sev);
    vDiag.code = d.code;
    vDiag.source = d.source === 'rigor' ? 'Monocle (Rigor)' : 'Monocle Style';

    const list = byFile.get(targetFile) || [];
    list.push(vDiag);
    byFile.set(targetFile, list);
  }

  for (const [fsPath, vDiags] of byFile.entries()) {
    collection.set(vscode.Uri.file(fsPath), vDiags);
  }
}

/**
 * Interactive Command (`monocle.syncStyleGuide`):
 * Re-projects `.editorconfig`, `Monocle.globalconfig`, `AGENTS.md`, `CLAUDE.md`, `.mdc`, `.gitignore`,
 * and `.monocle/topology.json` (activating with `unity-modern` if not yet enabled).
 */
async function syncStyleGuideInteractive(
  vscode,
  projectRoot,
  { unityBridge, getUpmIndex, asmdefIndex } = {}
) {
  if (!projectRoot) {
    vscode.window.showWarningMessage('Monocle: Open a Unity project workspace first.');
    return;
  }

  const upmIndex = typeof getUpmIndex === 'function' ? getUpmIndex() : null;
  const current = resolveEffectiveStyleGuide(projectRoot, { upmIndex, asmdefIndex });

  const summary = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: 'Monocle: Syncing Unity Style Guide, .editorconfig, Agent Rules & Topology...'
    },
    async () => {
      const diskSummary = syncStyleGuideOnDisk(projectRoot, {
        upmIndex,
        asmdefIndex,
        appName: vscode.env.appName,
        persistStylePatch: !current.isActive ? { enabled: true } : undefined
      });

      if (unityBridge && unityBridge.isConnected() && typeof unityBridge.syncStyleGuide === 'function') {
        try {
          await unityBridge.syncStyleGuide();
        } catch {
          // Disk sync already succeeded
        }
      }
      return diskSummary;
    }
  );

  const packInfo =
    summary.stylePackCount > 0
      ? ` + ${summary.stylePackCount} UPM Style Pack(s)`
      : '';
  const choice = await vscode.window.showInformationMessage(
    `Monocle: Synced '${summary.preset}' style guide${packInfo} (${summary.writtenFiles.length} file(s) updated).`,
    'Open AGENTS.md',
    'Open .editorconfig',
    'Verify Style'
  );

  if (choice === 'Open AGENTS.md') {
    const p = path.join(projectRoot, 'AGENTS.md');
    if (fs.existsSync(p)) {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(p));
      await vscode.window.showTextDocument(doc, { preview: false });
    }
  } else if (choice === 'Open .editorconfig') {
    const p = path.join(projectRoot, '.editorconfig');
    if (fs.existsSync(p)) {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(p));
      await vscode.window.showTextDocument(doc, { preview: false });
    }
  } else if (choice === 'Verify Style') {
    await verifyStyleInteractive(vscode, projectRoot, {
      unityBridge,
      getUpmIndex,
      asmdefIndex
    });
  }
}

/**
 * Interactive Command (`monocle.verifyStyle`):
 * Runs unified Monocle topology + `.meta` + `rootNamespace` + Rigor + Unity/Roslyn verification.
 */
async function verifyStyleInteractive(
  vscode,
  projectRoot,
  { unityBridge, getUpmIndex, asmdefIndex } = {}
) {
  if (!projectRoot) {
    vscode.window.showWarningMessage('Monocle: Open a Unity project workspace first.');
    return;
  }

  const upmIndex = typeof getUpmIndex === 'function' ? getUpmIndex() : null;
  const result = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: 'Monocle: Verifying Unity Style, .meta GUIDs, Assemblies & Rigor Invariants...'
    },
    async () =>
      verifyProjectStyle(projectRoot, {
        includeWarnings: true,
        runRigor: true,
        refreshUnity: false,
        unityBridge,
        upmIndex,
        asmdefIndex
      })
  );

  publishDiagnosticsToProblemsPanel(vscode, projectRoot, result.diagnostics);

  const chan = getStyleOutputChannel(vscode);
  chan.clear();
  chan.appendLine('=== Monocle Style, Topology & Invariant Verification ===');
  chan.appendLine(`Project Root : ${projectRoot}`);
  chan.appendLine(
    `Style Guide  : ${result.styleGuideActive ? `ACTIVE (preset: ${result.preset})` : 'INACTIVE (topology & .meta checks still active)'}`
  );
  if (result.stylePacks.length > 0) {
    chan.appendLine(`Style Packs  : ${result.stylePacks.join(', ')}`);
  }
  chan.appendLine(`Topology     : ${result.topologyPath || '(not exported)'}`);
  chan.appendLine(
    `Unity Bridge : ${result.unityConnected ? 'Connected (live compiler state checked)' : 'Offline'}`
  );
  chan.appendLine(
    `Rigor Engine : ${
      !result.rigor.configured
        ? 'Disabled in Monocle.json'
        : result.rigor.installed
          ? `Executed (${result.rigor.version || result.rigor.binaryPath}, exit=${result.rigor.exitCode})`
          : 'Not installed on PATH (gracefully skipped; using Monocle + Roslyn checks)'
    }`
  );
  chan.appendLine(
    `Verdict      : ${result.passed ? 'PASSED' : 'FAILED'} (${result.errorCount} error(s), ${result.warningCount} warning(s))`
  );
  chan.appendLine('');

  for (const d of result.diagnostics) {
    chan.appendLine(
      `[${d.severity.toUpperCase()}] [${d.source}:${d.code}] ${d.relativePath}:${d.line}:${d.column} — ${d.message}`
    );
  }

  if (result.totalCount > 0) {
    chan.show(true);
  }

  if (result.passed && result.warningCount === 0) {
    vscode.window.showInformationMessage(
      'Monocle Style Verification Passed: 0 errors, 0 warnings across editable Unity roots.'
    );
  } else if (result.passed) {
    vscode.window.showWarningMessage(
      `Monocle Style Verification Passed with ${result.warningCount} warning(s). Check Problems panel or Output.`,
      'Show Output'
    ).then((btn) => {
      if (btn === 'Show Output') chan.show(false);
    });
  } else {
    vscode.window.showErrorMessage(
      `Monocle Style Verification Found ${result.errorCount} error(s) and ${result.warningCount} warning(s).`,
      'Show Output'
    ).then((btn) => {
      if (btn === 'Show Output') chan.show(false);
    });
  }

  return result;
}

/**
 * Interactive Command (`monocle.initializeStyleGuide`):
 * One-click initializer and configuration hub for single-project presets and cross-project UPM Style Packs.
 */
async function initializeStyleGuideInteractive(
  vscode,
  projectRoot,
  { unityBridge, getUpmIndex, asmdefIndex, runCreateUpmPackageWizard } = {}
) {
  if (!projectRoot) {
    vscode.window.showWarningMessage('Monocle: Open a Unity project workspace first.');
    return;
  }

  const upmIndex = typeof getUpmIndex === 'function' ? getUpmIndex() : null;
  const resolved = resolveEffectiveStyleGuide(projectRoot, { upmIndex, asmdefIndex });

  const statusBadge = resolved.isActive
    ? `Active (${resolved.effectivePreset}${resolved.stylePacks.length ? ` + ${resolved.stylePacks.length} pack(s)` : ''})`
    : 'Not active yet';

  const items = [
    {
      label: '$(check-all) Initialize / Apply "Unity Modern" Style Preset',
      description:
        resolved.isActive && resolved.effectivePreset === 'unity-modern'
          ? 'Active'
          : 'Recommended',
      detail:
        '_camelCase private/serialized fields, file-scoped namespaces, UNT* fake-null errors, .editorconfig, AGENTS.md/CLAUDE.md/.mdc & .monocle/topology.json',
      id: 'preset-modern'
    },
    {
      label: '$(shield) Initialize / Apply "Minimal Safety" Style Preset',
      description:
        resolved.isActive && resolved.effectivePreset === 'minimal' ? 'Active' : '',
      detail:
        'Enforces only high-signal UnityEngine.Object lifetime & serialization traps (UNT*) + .meta/package rules without opinionated naming',
      id: 'preset-minimal'
    },
    {
      label: '$(sync) Sync Active Style Guide, Agent Rules & Topology Now',
      description: statusBadge,
      detail:
        'Re-compiles UPM MonocleStyle~ packs, .editorconfig, AGENTS.md, CLAUDE.md, Cursor/Windsurf/Copilot shims, and .monocle/topology.json',
      id: 'sync-now'
    },
    {
      label: '$(verified) Verify Style, .meta GUIDs, Assemblies & Rigor Invariants',
      detail:
        'Runs Monocle topology/.meta/rootNamespace checks + Rigor CLI (if installed) + live Unity/Roslyn diagnostics',
      id: 'verify-now'
    },
    {
      label: '$(package) Create Cross-Project UPM Style Pack Package (MonocleStyle~/)...',
      detail:
        'Launch UPM Package Wizard to scaffold a shareable studio coding-standards package',
      id: 'create-pack'
    },
    {
      label: '$(gear) Edit Style Guide Config in ProjectSettings/Monocle.json',
      detail:
        'Customize stylePacks, excludedPaths, Roslyn enforceCodeStyleInBuild, agent targets, gitIgnoreGeneratedAdapters, and Rigor verifier options',
      id: 'edit-config'
    }
  ];

  if (resolved.isActive) {
    items.push({
      label: '$(circle-slash) Disable Style Guide & Remove Managed Adapter Blocks',
      detail:
        'Removes Monocle managed blocks/shims cleanly while preserving all user-authored notes in AGENTS.md / .editorconfig',
      id: 'disable'
    });
  }

  const picked = await vscode.window.showQuickPick(items, {
    title: `Monocle — Unity Style Guide & Multi-Agent Rules (${statusBadge})`,
    placeHolder: 'Choose a Style Guide preset or verification action'
  });
  if (!picked) return;

  if (picked.id === 'preset-modern' || picked.id === 'preset-minimal') {
    const preset = picked.id === 'preset-modern' ? 'unity-modern' : 'minimal';
    const summary = syncStyleGuideOnDisk(projectRoot, {
      upmIndex,
      asmdefIndex,
      appName: vscode.env.appName,
      persistStylePatch: {
        enabled: true,
        preset
      }
    });

    if (unityBridge && unityBridge.isConnected()) {
      try {
        if (typeof unityBridge.syncStyleGuide === 'function') {
          await unityBridge.syncStyleGuide();
        }
        const analyzerPath = path.join(
          projectRoot,
          'Library',
          'Monocle',
          'Analyzers',
          'Microsoft.Unity.Analyzers.dll'
        );
        if (!fs.existsSync(analyzerPath) && typeof unityBridge.installAnalyzers === 'function') {
          await unityBridge.installAnalyzers();
        }
      } catch {
        // Ignore live bridge sync errors
      }
    }

    const action = await vscode.window.showInformationMessage(
      `Monocle: Initialized '${preset}' Style Guide (${summary.writtenFiles.length} file(s) synced).`,
      'Open AGENTS.md',
      'Open .editorconfig',
      'Verify Style'
    );
    if (action === 'Open AGENTS.md') {
      const doc = await vscode.workspace.openTextDocument(
        vscode.Uri.file(path.join(projectRoot, 'AGENTS.md'))
      );
      await vscode.window.showTextDocument(doc, { preview: false });
    } else if (action === 'Open .editorconfig') {
      const doc = await vscode.workspace.openTextDocument(
        vscode.Uri.file(path.join(projectRoot, '.editorconfig'))
      );
      await vscode.window.showTextDocument(doc, { preview: false });
    } else if (action === 'Verify Style') {
      await verifyStyleInteractive(vscode, projectRoot, {
        unityBridge,
        getUpmIndex,
        asmdefIndex
      });
    }
    return;
  }

  if (picked.id === 'sync-now') {
    await syncStyleGuideInteractive(vscode, projectRoot, {
      unityBridge,
      getUpmIndex,
      asmdefIndex
    });
    return;
  }

  if (picked.id === 'verify-now') {
    await verifyStyleInteractive(vscode, projectRoot, {
      unityBridge,
      getUpmIndex,
      asmdefIndex
    });
    return;
  }

  if (picked.id === 'create-pack' && typeof runCreateUpmPackageWizard === 'function') {
    await runCreateUpmPackageWizard();
    return;
  }

  if (picked.id === 'edit-config') {
    const cfgPath = path.join(projectRoot, MONOCLE_CONFIG_REL_PATH);
    if (!fs.existsSync(cfgPath)) {
      syncStyleGuideOnDisk(projectRoot, {
        upmIndex,
        asmdefIndex,
        appName: vscode.env.appName,
        persistStylePatch: { enabled: resolved.isActive }
      });
    }
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(cfgPath));
    await vscode.window.showTextDocument(doc, { preview: false });
    return;
  }

  if (picked.id === 'disable') {
    const res = disableAndCleanStyleGuideOnDisk(projectRoot);
    getOrCreateStyleDiagnosticCollection(vscode).clear();
    vscode.window.showInformationMessage(
      `Monocle: Disabled Style Guide and cleaned ${res.cleanedFiles.length} managed file(s).`
    );
  }
}

module.exports = {
  getOrCreateStyleDiagnosticCollection,
  publishDiagnosticsToProblemsPanel,
  initializeStyleGuideInteractive,
  syncStyleGuideInteractive,
  verifyStyleInteractive,
  disposeStyleResources
};
