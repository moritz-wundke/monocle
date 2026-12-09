const vscode = require('vscode');
const fs = require('fs');
const path = require('path');

const { locateUnityProjectRoot, loadUpmIndex } = require('./src/upmIndexLoader');
const { GitBridge } = require('./src/gitBridge');
const { UpmDecorationProvider } = require('./src/upmDecorations');
const { UpmTreeProvider } = require('./src/upmTreeProvider');
const upmActions = require('./src/upmActions');

/**
 * @param {vscode.ExtensionContext} context
 */
async function activate(context) {
  const config = vscode.workspace.getConfiguration('monocle');

  // 1. Auto-switch single-folder Unity project to its .code-workspace before initializing views
  if (config.get('autoSwitch', true)) {
    const switched = await trySwitchToWorkspace(false);
    if (switched) {
      return;
    }
  }

  // 2. Core services: GitBridge + UPM TreeView + FileDecorationProvider
  const gitBridge = new GitBridge();
  const treeProvider = new UpmTreeProvider(gitBridge);
  const decorationProvider = new UpmDecorationProvider(
    () => treeProvider.getPackagesMap(),
    gitBridge
  );

  const initialLayout = context.workspaceState.get(
    'monocle.layoutMode',
    config.get('upmView.defaultLayout', 'hierarchy')
  );
  const initialEditableOnly = context.workspaceState.get('monocle.editableOnly', false);
  const initialShowMeta = config.get('upmView.showMetaFiles', false);

  treeProvider.setLayoutMode(initialLayout);
  treeProvider.setEditableOnly(initialEditableOnly);
  treeProvider.setShowMetaFiles(initialShowMeta);

  await vscode.commands.executeCommand('setContext', 'monocle.layoutMode', treeProvider.getLayoutMode());
  await vscode.commands.executeCommand('setContext', 'monocle.editableOnly', treeProvider.getEditableOnly());

  const treeView = vscode.window.createTreeView('monocle.upmPackagesView', {
    treeDataProvider: treeProvider,
    showCollapseAll: true
  });

  context.subscriptions.push(
    gitBridge,
    treeProvider,
    decorationProvider,
    treeView,
    vscode.window.registerFileDecorationProvider(decorationProvider)
  );

  let currentUnityRoot = detectUnityRootFromWorkspace();

  const updateViewSummary = (indexData) => {
    if (!indexData || !Array.isArray(indexData.packages)) {
      treeView.description = '';
      return;
    }
    const total = indexData.packages.length;
    const editableCount = indexData.packages.filter((p) => !p.isReadOnly).length;
    if (treeProvider.getEditableOnly()) {
      treeView.description = `${editableCount} editable (filtered)`;
    } else {
      treeView.description = `${total} (${editableCount} editable)`;
    }
  };

  const reloadUpmModel = async () => {
    currentUnityRoot = detectUnityRootFromWorkspace();
    const isUnity = Boolean(currentUnityRoot);
    await vscode.commands.executeCommand('setContext', 'monocle.isUnityWorkspace', isUnity);

    if (!currentUnityRoot) {
      treeProvider.setIndex(null);
      decorationProvider.refreshAll();
      updateViewSummary(null);
      return;
    }

    const indexData = loadUpmIndex(currentUnityRoot);
    treeProvider.setIndex(indexData);
    decorationProvider.refreshAll();
    updateViewSummary(indexData);

    await gitBridge.syncRepositories(indexData.gitRepositories || []);
  };

  // Refresh tree descriptions & badges whenever Git repository status changes
  context.subscriptions.push(
    gitBridge.onDidChangeStatus(() => {
      treeProvider.refresh();
      decorationProvider.refreshAll();
    })
  );

  // 3. Register Commands
  const setEditableFilter = async (val) => {
    treeProvider.setEditableOnly(val);
    await context.workspaceState.update('monocle.editableOnly', Boolean(val));
    await vscode.commands.executeCommand('setContext', 'monocle.editableOnly', Boolean(val));
    updateViewSummary(treeProvider.getIndex());
  };

  const setLayoutMode = async (mode) => {
    treeProvider.setLayoutMode(mode);
    await context.workspaceState.update('monocle.layoutMode', mode);
    await vscode.commands.executeCommand('setContext', 'monocle.layoutMode', mode);
  };

  const revealEditorInUpm = async (editor, manualTrigger) => {
    if (!editor || !editor.document || editor.document.uri.scheme !== 'file') {
      if (manualTrigger) {
        vscode.window.showInformationMessage('Monocle: Open a file inside a UPM package first.');
      }
      return;
    }

    const filePath = editor.document.uri.fsPath;
    let node = treeProvider.findNodeForFsPath(filePath);

    if (!node && manualTrigger && treeProvider.getEditableOnly()) {
      await setEditableFilter(false);
      node = treeProvider.findNodeForFsPath(filePath);
    }

    if (!node) {
      if (manualTrigger) {
        vscode.window.showInformationMessage('Monocle: Active file does not belong to a registered UPM package.');
      }
      return;
    }

    try {
      await treeView.reveal(node, {
        select: true,
        focus: Boolean(manualTrigger),
        expand: true
      });
    } catch {
      // Ignore reveal errors when view container is hidden and not manually triggered
    }
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('monocle.switchNow', () => trySwitchToWorkspace(true)),
    vscode.commands.registerCommand('monocle.resetCSharpCache', () => resetCSharpDevKitCache()),
    vscode.commands.registerCommand('monocle.refreshUpmPackages', () => reloadUpmModel()),

    vscode.commands.registerCommand('monocle.filterEditableOnlyOn', () => setEditableFilter(true)),
    vscode.commands.registerCommand('monocle.filterEditableOnlyOff', () => setEditableFilter(false)),
    vscode.commands.registerCommand('monocle.switchLayoutBySource', () => setLayoutMode('source')),
    vscode.commands.registerCommand('monocle.switchLayoutHierarchy', () => setLayoutMode('hierarchy')),

    vscode.commands.registerCommand('monocle.toggleShowMetaFiles', async () => {
      const next = !treeProvider.getShowMetaFiles();
      treeProvider.setShowMetaFiles(next);
      await vscode.workspace
        .getConfiguration('monocle')
        .update('upmView.showMetaFiles', next, vscode.ConfigurationTarget.Workspace);
    }),

    vscode.commands.registerCommand('monocle.revealActiveFileInUpm', () =>
      revealEditorInUpm(vscode.window.activeTextEditor, true)
    ),

    vscode.commands.registerCommand('monocle.navigateToDependency', async (depRefNode) => {
      const targetPkg = depRefNode && depRefNode.targetPkg;
      if (!targetPkg) return;

      if (treeProvider.getEditableOnly() && targetPkg.isReadOnly) {
        await setEditableFilter(false);
      }
      const pkgNode = treeProvider.findPackageNode(targetPkg.name);
      if (pkgNode) {
        await treeView.reveal(pkgNode, { select: true, focus: true, expand: 1 });
      }
    }),

    // Package & File Actions
    vscode.commands.registerCommand('monocle.findInPackage', (node) =>
      upmActions.findInPackage(node, currentUnityRoot, treeProvider.getShowMetaFiles())
    ),
    vscode.commands.registerCommand('monocle.openPackageJson', (node) =>
      upmActions.openPackageJson(node)
    ),
    vscode.commands.registerCommand('monocle.revealInOS', (node) => upmActions.revealInOS(node)),
    vscode.commands.registerCommand('monocle.openTerminalAtPackage', (node) =>
      upmActions.openTerminalAtPackage(node)
    ),
    vscode.commands.registerCommand('monocle.copyPackageName', (node) =>
      upmActions.copyPackageName(node)
    ),
    vscode.commands.registerCommand('monocle.copyPath', (node) => upmActions.copyPath(node)),
    vscode.commands.registerCommand('monocle.embedPackage', (node) =>
      upmActions.embedPackage(node, currentUnityRoot, reloadUpmModel)
    ),
    vscode.commands.registerCommand('monocle.newFileInPackage', (node) =>
      upmActions.newFileInPackage(node, () => treeProvider.refresh())
    ),
    vscode.commands.registerCommand('monocle.newFolderInPackage', (node) =>
      upmActions.newFolderInPackage(node, () => treeProvider.refresh())
    ),
    vscode.commands.registerCommand('monocle.renameInPackage', (node) =>
      upmActions.renameInPackage(node, () => treeProvider.refresh())
    ),
    vscode.commands.registerCommand('monocle.deleteInPackage', (node) =>
      upmActions.deleteInPackage(node, () => treeProvider.refresh())
    ),

    // Git Actions (bound to package's underlying Git repo without duplicate workspace folders)
    vscode.commands.registerCommand('monocle.gitFocusScm', (node) =>
      gitBridge.focusScm(node && node.pkg)
    ),
    vscode.commands.registerCommand('monocle.gitStagePackage', (node) =>
      gitBridge.stagePackageChanges(node && node.pkg)
    ),
    vscode.commands.registerCommand('monocle.gitUnstagePackage', (node) =>
      gitBridge.unstagePackageChanges(node && node.pkg)
    ),
    vscode.commands.registerCommand('monocle.gitOpenTerminalAtRepoRoot', (node) =>
      gitBridge.openTerminalAtRepoRoot(node && node.pkg)
    ),
    vscode.commands.registerCommand('monocle.gitCheckoutBranch', (node) =>
      gitBridge.checkoutBranch(node && node.pkg)
    ),
    vscode.commands.registerCommand('monocle.gitPullRepo', (node) =>
      gitBridge.pullRepository(node && node.pkg)
    ),
    vscode.commands.registerCommand('monocle.gitPushRepo', (node) =>
      gitBridge.pushRepository(node && node.pkg)
    )
  );

  // 4. Auto-reveal active UPM file when switching editor tabs (only if UPM Packages pane is visible)
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (!treeView.visible) return;
      const autoReveal = vscode.workspace
        .getConfiguration('monocle')
        .get('upmView.autoRevealActiveFile', true);
      if (autoReveal && editor) {
        revealEditorInUpm(editor, false);
      }
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('monocle.upmView.showMetaFiles')) {
        const show = vscode.workspace
          .getConfiguration('monocle')
          .get('upmView.showMetaFiles', false);
        treeProvider.setShowMetaFiles(show);
      }
      if (e.affectsConfiguration('monocle.registerGitRepositories')) {
        const idx = treeProvider.getIndex();
        if (idx && idx.gitRepositories) {
          gitBridge.syncRepositories(idx.gitRepositories);
        }
      }
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      reloadUpmModel();
    }),
    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (doc && doc.uri && doc.uri.scheme === 'file') {
        gitBridge.notifyFileActivity(doc.uri.fsPath);
      }
    }),
    vscode.workspace.onDidCreateFiles((e) => {
      for (const uri of e.files || []) {
        if (uri.scheme === 'file') gitBridge.notifyFileActivity(uri.fsPath);
      }
      treeProvider.refresh();
    }),
    vscode.workspace.onDidDeleteFiles((e) => {
      for (const uri of e.files || []) {
        if (uri.scheme === 'file') gitBridge.notifyFileActivity(uri.fsPath);
      }
      treeProvider.refresh();
    }),
    vscode.workspace.onDidRenameFiles((e) => {
      for (const item of e.files || []) {
        if (item.newUri && item.newUri.scheme === 'file') {
          gitBridge.notifyFileActivity(item.newUri.fsPath);
        }
      }
      treeProvider.refresh();
    })
  );

  // 5. Initialize Git bridge, load initial UPM index, and watch UPM files
  await gitBridge.initialize();
  await reloadUpmModel();
  setupUpmWatchers(context, reloadUpmModel);
}

function detectUnityRootFromWorkspace() {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) return null;
  return locateUnityProjectRoot(folders.map((f) => f.uri.fsPath));
}

async function trySwitchToWorkspace(manualTrigger) {
  if (vscode.workspace.workspaceFile) {
    if (manualTrigger) {
      vscode.window.showInformationMessage('Monocle: Already inside a .code-workspace session.');
    }
    return false;
  }

  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length !== 1) {
    return false;
  }

  const rootPath = folders[0].uri.fsPath;
  const unityVersionFile = path.join(rootPath, 'ProjectSettings', 'ProjectVersion.txt');
  if (!fs.existsSync(unityVersionFile)) {
    return false;
  }

  const folderName = path.basename(rootPath);
  const preferredWorkspace = path.join(rootPath, `${folderName}.code-workspace`);
  let targetWorkspacePath = null;

  if (fs.existsSync(preferredWorkspace)) {
    targetWorkspacePath = preferredWorkspace;
  } else {
    const entries = fs.readdirSync(rootPath);
    const match = entries.find((f) => f.endsWith('.code-workspace'));
    if (match) {
      targetWorkspacePath = path.join(rootPath, match);
    }
  }

  if (!targetWorkspacePath) {
    if (manualTrigger) {
      vscode.window.showWarningMessage('Monocle: No .code-workspace file found in the Unity project root.');
    }
    return false;
  }

  const workspaceUri = vscode.Uri.file(targetWorkspacePath);
  await vscode.commands.executeCommand('vscode.openFolder', workspaceUri, {
    forceReuseWindow: true
  });
  return true;
}

function setupUpmWatchers(context, reloadUpmModel) {
  let reloadTimer = null;
  const scheduleReload = () => {
    if (reloadTimer) clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => {
      reloadUpmModel();
    }, 300);
  };

  // Watch Unity's generated UPM index, packages-lock.json, and embedded package.json files
  const indexWatcher = vscode.workspace.createFileSystemWatcher('**/Library/Monocle/upm-packages.json');
  const lockWatcher = vscode.workspace.createFileSystemWatcher('**/Packages/packages-lock.json');
  const embeddedPkgWatcher = vscode.workspace.createFileSystemWatcher('**/Packages/*/package.json');
  const manifestWatcher = vscode.workspace.createFileSystemWatcher('**/Packages/manifest.json');

  for (const w of [indexWatcher, lockWatcher, embeddedPkgWatcher]) {
    w.onDidChange(scheduleReload, null, context.subscriptions);
    w.onDidCreate(scheduleReload, null, context.subscriptions);
    w.onDidDelete(scheduleReload, null, context.subscriptions);
    context.subscriptions.push(w);
  }

  let manifestNotifyTimer = null;
  const onManifestChanged = (uri) => {
    scheduleReload();

    const watchManifestAlert = vscode.workspace
      .getConfiguration('monocle')
      .get('watchManifest', true);
    if (!watchManifestAlert) return;

    if (manifestNotifyTimer) clearTimeout(manifestNotifyTimer);
    manifestNotifyTimer = setTimeout(async () => {
      const choice = await vscode.window.showInformationMessage(
        'Monocle: Packages/manifest.json changed. Focus Unity to resolve packages and update .slnx / UPM index.',
        'Open manifest.json',
        'Dismiss'
      );
      if (choice === 'Open manifest.json') {
        const doc = await vscode.workspace.openTextDocument(uri);
        await vscode.window.showTextDocument(doc);
      }
    }, 600);
  };

  manifestWatcher.onDidChange(onManifestChanged, null, context.subscriptions);
  manifestWatcher.onDidCreate(onManifestChanged, null, context.subscriptions);
  context.subscriptions.push(manifestWatcher);
}

async function resetCSharpDevKitCache() {
  const rootPath = detectUnityRootFromWorkspace();
  if (!rootPath) {
    vscode.window.showWarningMessage('Monocle: Could not locate a Unity project root in this workspace.');
    return;
  }

  const vsDir = path.join(rootPath, '.vs');

  try {
    if (fs.existsSync(vsDir)) {
      fs.rmSync(vsDir, { recursive: true, force: true });
    }
    await vscode.commands.executeCommand('dotnet.restartServer');
    vscode.window.showInformationMessage(
      'Monocle: Cleared .vs cache and restarted C# Dev Kit / Roslyn server.'
    );
  } catch (err) {
    vscode.window.showErrorMessage(`Monocle: Failed to clear C# cache: ${err.message}`);
  }
}

function deactivate() {}

module.exports = {
  activate,
  deactivate
};
