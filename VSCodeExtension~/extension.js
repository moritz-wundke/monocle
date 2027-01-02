const vscode = require('vscode');
const fs = require('fs');
const path = require('path');

const {
  locateUnityProjectRoot,
  loadUpmIndex,
  getUpmStateSignature,
  isPathInside
} = require('./src/upmIndexLoader');
const { GitBridge } = require('./src/gitBridge');
const { UpmDecorationProvider } = require('./src/upmDecorations');
const { UpmTreeProvider } = require('./src/upmTreeProvider');
const upmActions = require('./src/upmActions');
const { registerMetaFileGuardian } = require('./src/metaGuard');
const upmLifecycleActions = require('./src/upmLifecycleActions');

const { AsmdefIndex } = require('./src/asmdef/asmdefIndex');
const { AsmdefIntelligenceProviders } = require('./src/asmdef/asmdefProviders');
const {
  AsmdefDiagnosticsManager,
  addDependencyToPackageJson
} = require('./src/asmdef/asmdefDiagnostics');
const {
  manageAsmdefReferences,
  changeAsmrefTarget,
  convertAsmdefReferencesStyle
} = require('./src/asmdef/asmdefActions');
const scaffoldingActions = require('./src/templates/scaffoldingActions');

const { UnityBridgeClient } = require('./src/bridge/unityBridgeClient');
const { UnityStatusBarController } = require('./src/bridge/unityStatusBar');
const { UnityConsoleViewProvider } = require('./src/console/unityConsoleView');
const { UnityTestController } = require('./src/testing/unityTestController');

const { YamlUsageIndex, isYamlAssetPath } = require('./src/yaml/yamlUsageIndex');
const {
  UnityCSharpCodeLensAndActionsProvider,
  showYamlUsagesQuickPick,
  renameSerializedFieldInteractive
} = require('./src/csharp/unityCodeLensAndRefactor');
const { generateUnityEventFunctionsInteractive } = require('./src/csharp/unityMessages');
const { UnityMagicStringsCompletionProvider } = require('./src/csharp/magicStringsProvider');
const {
  UnityDocsHoverProvider,
  openUnityDocsInteractive
} = require('./src/csharp/unityDocsProvider');
const { syncAgentEnvironmentOnDisk } = require('./src/agent/agentSync');
const {
  openAgentContextInteractive,
  configureAgentsInteractive,
  diagnoseUnityCliAndAgentsInteractive,
  disposeAgentOutputChannel
} = require('./src/agent/agentActions');
const { syncStyleGuideOnDisk } = require('./src/style/styleSync');
const { verifyProjectStyle } = require('./src/style/styleVerifier');
const {
  publishDiagnosticsToProblemsPanel,
  initializeStyleGuideInteractive,
  syncStyleGuideInteractive,
  verifyStyleInteractive,
  disposeStyleResources
} = require('./src/style/styleActions');
const {
  WorktreeStatusBarController
} = require('./src/worktree/worktreeStatusBar');
const {
  installUwtSkillInteractive,
  uwtSeedGoldenInteractive,
  uwtCreateWorktreeInteractive,
  uwtOpenWorktreeInteractive,
  uwtRemoveWorktreeInteractive,
  disposeWorktreeResources
} = require('./src/worktree/worktreeActions');

const CSHARP_DOCUMENT_SELECTOR = [
  { scheme: 'file', language: 'csharp' },
  { scheme: 'file', pattern: '**/*.cs' }
];

const ASM_DOCUMENT_SELECTOR = [
  { scheme: 'file', pattern: '**/*.asmdef' },
  { scheme: 'file', pattern: '**/*.asmref' }
];

const DEFINITION_DOCUMENT_SELECTOR = [
  { scheme: 'file', pattern: '**/*.asmdef' },
  { scheme: 'file', pattern: '**/*.asmref' },
  { scheme: 'file', pattern: '**/package.json' }
];

const AUTO_REFRESH_PATH_REGEX =
  /\.(cs|asmdef|asmref|shader|compute|hlsl|cginc|uxml|uss)$/i;

function isStructuralUnityPath(fsPath) {
  if (!fsPath) return false;
  const base = path.basename(fsPath).toLowerCase();
  if (base === 'package.json' || base === 'manifest.json') return true;
  return AUTO_REFRESH_PATH_REGEX.test(base);
}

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

  let currentUnityRoot = detectUnityRootFromWorkspace();
  let lastUpmSignature = '';

  // 2. Core services: GitBridge + Assembly/GUID Index + UPM/Unity Explorer TreeView + Live Unity IPC Bridge
  const gitBridge = new GitBridge();
  const asmdefIndex = new AsmdefIndex();
  const treeProvider = new UpmTreeProvider(gitBridge, asmdefIndex);
  const decorationProvider = new UpmDecorationProvider(
    () => treeProvider.getPackagesMap(),
    gitBridge
  );
  const asmdefProviders = new AsmdefIntelligenceProviders(asmdefIndex);
  const asmdefDiagnostics = new AsmdefDiagnosticsManager(asmdefIndex);

  const unityBridge = new UnityBridgeClient();
  const unityStatusBar = new UnityStatusBarController(unityBridge);
  const worktreeStatusBar = new WorktreeStatusBarController();
  const unityConsoleProvider = new UnityConsoleViewProvider(
    context,
    unityBridge,
    () => currentUnityRoot,
    () => treeProvider.getPackagesMap()
  );
  const unityTestController = new UnityTestController(
    unityBridge,
    asmdefIndex,
    () => currentUnityRoot,
    () => treeProvider.getPackagesMap()
  );

  // Phase 6 & 7: YAML Scene/Prefab Usage Index + Unity C# CodeLens, Refactor, Magic Strings & Docs
  const yamlUsageIndex = new YamlUsageIndex();
  const csharpProvider = new UnityCSharpCodeLensAndActionsProvider(yamlUsageIndex);
  const magicStringsProvider = new UnityMagicStringsCompletionProvider(() => currentUnityRoot);
  const unityDocsHoverProvider = new UnityDocsHoverProvider(
    vscode,
    () => treeProvider.getIndex(),
    () => currentUnityRoot
  );

  const initialLayout = context.workspaceState.get(
    'monocle.layoutMode',
    config.get('upmView.defaultLayout', 'hierarchy')
  );
  const initialEditableOnly = context.workspaceState.get('monocle.editableOnly', false);
  const initialShowMeta = config.get('upmView.showMetaFiles', false);
  const initialShowProjectFolders = config.get('upmView.showProjectFolders', false);

  treeProvider.setLayoutMode(initialLayout);
  treeProvider.setEditableOnly(initialEditableOnly);
  treeProvider.setShowMetaFiles(initialShowMeta);
  treeProvider.setShowProjectFolders(initialShowProjectFolders);

  await vscode.commands.executeCommand('setContext', 'monocle.layoutMode', treeProvider.getLayoutMode());
  await vscode.commands.executeCommand('setContext', 'monocle.editableOnly', treeProvider.getEditableOnly());
  await vscode.commands.executeCommand('setContext', 'monocle.unityBridgeConnected', false);

  const treeView = vscode.window.createTreeView('monocle.upmPackagesView', {
    treeDataProvider: treeProvider,
    showCollapseAll: true
  });

  const syncViewHeaderTitle = () => {
    treeView.title = treeProvider.getShowProjectFolders() ? 'Unity Explorer' : 'UPM Packages';
  };
  syncViewHeaderTitle();

  unityBridge.on('connectionChanged', ({ status }) => {
    vscode.commands.executeCommand(
      'setContext',
      'monocle.unityBridgeConnected',
      status === 'connected'
    );
  });

  context.subscriptions.push(
    gitBridge,
    treeProvider,
    decorationProvider,
    treeView,
    asmdefProviders,
    asmdefDiagnostics,
    unityBridge,
    unityStatusBar,
    worktreeStatusBar,
    unityConsoleProvider,
    unityTestController,
    yamlUsageIndex,
    csharpProvider,
    vscode.window.registerFileDecorationProvider(decorationProvider),
    vscode.window.registerWebviewViewProvider('monocle.unityConsoleView', unityConsoleProvider, {
      webviewOptions: { retainContextWhenHidden: true }
    }),
    vscode.languages.registerInlayHintsProvider(ASM_DOCUMENT_SELECTOR, asmdefProviders),
    vscode.languages.registerDefinitionProvider(DEFINITION_DOCUMENT_SELECTOR, asmdefProviders),
    vscode.languages.registerHoverProvider(ASM_DOCUMENT_SELECTOR, asmdefProviders),
    vscode.languages.registerCodeLensProvider(ASM_DOCUMENT_SELECTOR, asmdefProviders),
    vscode.languages.registerCompletionItemProvider(ASM_DOCUMENT_SELECTOR, asmdefProviders, '"'),
    vscode.languages.registerCodeActionsProvider(ASM_DOCUMENT_SELECTOR, asmdefDiagnostics, {
      providedCodeActionKinds: [
        vscode.CodeActionKind.QuickFix,
        vscode.CodeActionKind.RefactorRewrite
      ]
    }),
    vscode.languages.registerCodeLensProvider(CSHARP_DOCUMENT_SELECTOR, csharpProvider),
    vscode.languages.registerCodeActionsProvider(CSHARP_DOCUMENT_SELECTOR, csharpProvider, {
      providedCodeActionKinds: [
        vscode.CodeActionKind.RefactorRewrite,
        vscode.CodeActionKind.Source
      ]
    }),
    vscode.languages.registerCompletionItemProvider(
      CSHARP_DOCUMENT_SELECTOR,
      magicStringsProvider,
      '"'
    ),
    vscode.languages.registerHoverProvider(CSHARP_DOCUMENT_SELECTOR, unityDocsHoverProvider)
  );

  const maybeScheduleUnityAutoRefresh = () => {
    const cfg = vscode.workspace.getConfiguration('monocle');
    if (!cfg.get('bridge.enabled', true)) return false;
    if (!cfg.get('bridge.autoRefreshOnStructuralChanges', true)) return false;
    if (!unityBridge.isConnected()) return false;

    unityBridge.scheduleAutoRefresh({
      allowDuringPlayMode: cfg.get('bridge.autoRefreshDuringPlayMode', false),
      delayMs: 450
    });
    return true;
  };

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

  const syncBridgeActivation = () => {
    const bridgeEnabled = vscode.workspace
      .getConfiguration('monocle')
      .get('bridge.enabled', true);
    unityStatusBar.setWorkspaceActive(Boolean(currentUnityRoot) && bridgeEnabled);
    unityBridge.setProjectRoot(bridgeEnabled ? currentUnityRoot : null);
  };

  const reloadUpmModel = async () => {
    currentUnityRoot = detectUnityRootFromWorkspace();
    const isUnity = Boolean(currentUnityRoot);
    await vscode.commands.executeCommand('setContext', 'monocle.isUnityWorkspace', isUnity);
    syncBridgeActivation();

    if (!currentUnityRoot) {
      lastUpmSignature = '';
      worktreeStatusBar.setProjectRoot(null);
      treeProvider.setIndex(null);
      asmdefIndex.rebuild(null, null);
      yamlUsageIndex.rebuild(null, null);
      decorationProvider.refreshAll();
      updateViewSummary(null);
      return;
    }

    worktreeStatusBar.setProjectRoot(currentUnityRoot);
    lastUpmSignature = getUpmStateSignature(currentUnityRoot);
    const indexData = loadUpmIndex(currentUnityRoot);
    treeProvider.setIndex(indexData);
    asmdefIndex.rebuild(currentUnityRoot, indexData);
    decorationProvider.refreshAll();
    updateViewSummary(indexData);

    // Kick off non-blocking background YAML scene/prefab usage scan if enabled
    if (vscode.workspace.getConfiguration('monocle').get('yaml.assetUsageCodeLens', true)) {
      yamlUsageIndex.rebuild(currentUnityRoot, treeProvider.getPackagesMap()).catch(() => {});
    }

    // Keep AI Agent MCP bundle, context map, MCP configs, harvested UPM skills, and active Style Guides in sync
    if (vscode.workspace.getConfiguration('monocle').get('agents.autoSync', true)) {
      try {
        syncAgentEnvironmentOnDisk(currentUnityRoot, {
          extensionRoot: context.extensionPath,
          upmIndex: indexData,
          asmdefIndex,
          appName: vscode.env.appName
        });
      } catch {
        // Non-fatal background agent sync
      }
    } else {
      try {
        syncStyleGuideOnDisk(currentUnityRoot, {
          upmIndex: indexData,
          asmdefIndex,
          appName: vscode.env.appName
        });
      } catch {
        // Non-fatal background style sync
      }
    }

    await gitBridge.syncFromIndex(indexData);
  };

  const reloadAndAutoRefresh = async () => {
    await reloadUpmModel();
    maybeScheduleUnityAutoRefresh();
  };

  const refreshAfterScaffolding = async (createdFsPath) => {
    if (createdFsPath) {
      gitBridge.notifyFileActivity(createdFsPath);
      const lower = createdFsPath.toLowerCase();
      if (
        lower.endsWith('package.json') ||
        lower.endsWith('.asmdef') ||
        lower.endsWith('.asmref')
      ) {
        await reloadUpmModel();
        maybeScheduleUnityAutoRefresh();
        return;
      }
      if (isStructuralUnityPath(createdFsPath)) {
        maybeScheduleUnityAutoRefresh();
      }
    }
    treeProvider.refresh();
  };

  const checkAndReloadIfChanged = () => {
    const root = detectUnityRootFromWorkspace();
    const nextSig = getUpmStateSignature(root);
    if (root !== currentUnityRoot || nextSig !== lastUpmSignature) {
      reloadUpmModel();
    }
  };

  // Refresh tree descriptions & badges whenever Git status or Assembly boundaries change
  context.subscriptions.push(
    gitBridge.onDidChangeStatus(() => {
      treeProvider.refresh();
      decorationProvider.refreshAll();
    }),
    asmdefIndex.onDidChange(() => {
      treeProvider.refresh();
    }),
    registerMetaFileGuardian(
      vscode,
      () => currentUnityRoot,
      () => treeProvider.getPackagesMap(),
      () => reloadAndAutoRefresh()
    )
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
        vscode.window.showInformationMessage(
          treeProvider.getShowProjectFolders()
            ? 'Monocle: Active file does not belong to Assets/, ProjectSettings/, or a registered UPM package.'
            : 'Monocle: Active file does not belong to a registered UPM package (toggle Unity Explorer Mode to include Assets/).'
        );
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

  const resolveUnityAssetPathForPing = (arg) => {
    if (!currentUnityRoot) return null;
    let fsPath = null;
    if (arg instanceof vscode.Uri) {
      fsPath = arg.fsPath;
    } else if (arg && typeof arg.fsPath === 'string') {
      fsPath = arg.fsPath;
    } else if (
      vscode.window.activeTextEditor &&
      vscode.window.activeTextEditor.document.uri.scheme === 'file'
    ) {
      fsPath = vscode.window.activeTextEditor.document.uri.fsPath;
    }
    if (!fsPath) return null;

    const assetsDir = path.join(currentUnityRoot, 'Assets');
    if (isPathInside(fsPath, assetsDir)) {
      return path.relative(currentUnityRoot, fsPath).replace(/\\/g, '/');
    }

    for (const pkg of treeProvider.getPackagesMap().values()) {
      if (pkg && pkg.resolvedPath && isPathInside(fsPath, pkg.resolvedPath)) {
        const rel = path.relative(pkg.resolvedPath, fsPath).replace(/\\/g, '/');
        return rel ? `Packages/${pkg.name}/${rel}` : `Packages/${pkg.name}`;
      }
    }
    return null;
  };

  const registerTemplateCmd = (commandId, templateId) =>
    vscode.commands.registerCommand(commandId, (arg) =>
      scaffoldingActions.createFromScriptTemplate(
        arg,
        templateId,
        asmdefIndex,
        currentUnityRoot,
        refreshAfterScaffolding
      )
    );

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

    vscode.commands.registerCommand('monocle.toggleShowProjectFolders', async () => {
      const next = !treeProvider.getShowProjectFolders();
      treeProvider.setShowProjectFolders(next);
      syncViewHeaderTitle();
      await vscode.workspace
        .getConfiguration('monocle')
        .update('upmView.showProjectFolders', next, vscode.ConfigurationTarget.Workspace);
    }),

    // Phase 3: UPM Lifecycle Actions (Add, Remove, Un-Embed, Import Sample)
    vscode.commands.registerCommand('monocle.addUpmPackage', () =>
      upmLifecycleActions.addUpmPackageInteractive(
        vscode,
        currentUnityRoot,
        reloadAndAutoRefresh,
        () =>
          scaffoldingActions.runCreateUpmPackageWizard(
            asmdefIndex,
            currentUnityRoot,
            refreshAfterScaffolding
          ),
        unityBridge
      )
    ),
    vscode.commands.registerCommand('monocle.removeUpmPackage', (node) =>
      upmLifecycleActions.removeUpmPackageInteractive(
        vscode,
        node,
        currentUnityRoot,
        reloadAndAutoRefresh,
        unityBridge
      )
    ),
    vscode.commands.registerCommand('monocle.unembedPackage', (node) =>
      upmLifecycleActions.unembedPackageInteractive(
        vscode,
        node,
        currentUnityRoot,
        gitBridge,
        reloadAndAutoRefresh
      )
    ),
    vscode.commands.registerCommand('monocle.importUpmSample', (node) =>
      upmLifecycleActions.importUpmSampleInteractive(
        vscode,
        node,
        currentUnityRoot,
        async (importedDir) => {
          treeProvider.refresh();
          maybeScheduleUnityAutoRefresh();
          const importedNode = treeProvider.findNodeForFsPath(importedDir);
          if (importedNode) {
            try {
              await treeView.reveal(importedNode, { select: true, focus: true, expand: 1 });
              return;
            } catch {
              // Fall back to native Explorer reveal
            }
          }
          try {
            await vscode.commands.executeCommand(
              'revealInExplorer',
              vscode.Uri.file(importedDir)
            );
          } catch {
            // Ignore if Explorer hidden
          }
        }
      )
    ),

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
      upmActions.embedPackage(node, currentUnityRoot, reloadAndAutoRefresh)
    ),
    vscode.commands.registerCommand('monocle.newFileInPackage', (node) =>
      upmActions.newFileInPackage(node, () => {
        treeProvider.refresh();
        maybeScheduleUnityAutoRefresh();
      })
    ),
    vscode.commands.registerCommand('monocle.newFolderInPackage', (node) =>
      upmActions.newFolderInPackage(node, () => treeProvider.refresh())
    ),
    vscode.commands.registerCommand('monocle.renameInPackage', (node) =>
      upmActions.renameInPackage(node, () => reloadAndAutoRefresh())
    ),
    vscode.commands.registerCommand('monocle.deleteInPackage', (node) =>
      upmActions.deleteInPackage(node, () => reloadAndAutoRefresh())
    ),

    // Phase 1: Unity Scaffolding
    vscode.commands.registerCommand('monocle.newUnityItem', (arg) =>
      scaffoldingActions.showNewUnityItemPicker(
        arg,
        asmdefIndex,
        currentUnityRoot,
        refreshAfterScaffolding
      )
    ),
    vscode.commands.registerCommand('monocle.createUpmPackage', () =>
      scaffoldingActions.runCreateUpmPackageWizard(
        asmdefIndex,
        currentUnityRoot,
        refreshAfterScaffolding
      )
    ),
    vscode.commands.registerCommand('monocle.newRuntimeAsmdef', (arg) =>
      scaffoldingActions.createAssemblyDefinition(
        arg,
        'runtime',
        asmdefIndex,
        currentUnityRoot,
        refreshAfterScaffolding
      )
    ),
    vscode.commands.registerCommand('monocle.newEditorAsmdef', (arg) =>
      scaffoldingActions.createAssemblyDefinition(
        arg,
        'editor',
        asmdefIndex,
        currentUnityRoot,
        refreshAfterScaffolding
      )
    ),
    vscode.commands.registerCommand('monocle.newEditModeTestAsmdef', (arg) =>
      scaffoldingActions.createAssemblyDefinition(
        arg,
        'test-editmode',
        asmdefIndex,
        currentUnityRoot,
        refreshAfterScaffolding
      )
    ),
    vscode.commands.registerCommand('monocle.newPlayModeTestAsmdef', (arg) =>
      scaffoldingActions.createAssemblyDefinition(
        arg,
        'test-playmode',
        asmdefIndex,
        currentUnityRoot,
        refreshAfterScaffolding
      )
    ),
    vscode.commands.registerCommand('monocle.newAsmref', (arg) =>
      scaffoldingActions.createAssemblyReference(
        arg,
        asmdefIndex,
        currentUnityRoot,
        refreshAfterScaffolding
      )
    ),
    registerTemplateCmd('monocle.newMonoBehaviour', 'monobehaviour'),
    registerTemplateCmd('monocle.newScriptableObject', 'scriptableobject'),
    registerTemplateCmd('monocle.newCSharpClass', 'class'),
    registerTemplateCmd('monocle.newCSharpInterface', 'interface'),
    registerTemplateCmd('monocle.newEditorWindow', 'editorwindow'),
    registerTemplateCmd('monocle.newCustomEditor', 'customeditor'),
    registerTemplateCmd('monocle.newPropertyDrawer', 'propertydrawer'),
    registerTemplateCmd('monocle.newEditModeTestScript', 'editmodetest'),
    registerTemplateCmd('monocle.newPlayModeTestScript', 'playmodetest'),

    // Phase 2: .asmdef / .asmref Reference Manager & Quick Fix Helpers
    vscode.commands.registerCommand('monocle.manageAsmdefReferences', (arg) =>
      manageAsmdefReferences(arg, asmdefIndex, refreshAfterScaffolding)
    ),
    vscode.commands.registerCommand('monocle.changeAsmrefTarget', (arg) =>
      changeAsmrefTarget(arg, asmdefIndex, refreshAfterScaffolding)
    ),
    vscode.commands.registerCommand('monocle.convertAsmdefRefsToNames', (arg) =>
      convertAsmdefReferencesStyle(arg, 'name', asmdefIndex, refreshAfterScaffolding)
    ),
    vscode.commands.registerCommand('monocle.convertAsmdefRefsToGuids', (arg) =>
      convertAsmdefReferencesStyle(arg, 'guid', asmdefIndex, refreshAfterScaffolding)
    ),
    vscode.commands.registerCommand(
      'monocle.addDependencyToPackageJson',
      (pkgJsonPath, depName, depVersion) =>
        addDependencyToPackageJson(pkgJsonPath, depName, depVersion, reloadAndAutoRefresh)
    ),

    // Phase 4 & 5: Live Unity Editor IPC Bridge, Play Mode, Console & Test Runner
    vscode.commands.registerCommand('monocle.unityReconnect', () => {
      unityBridge.tryConnect();
      if (!unityBridge.isConnected()) {
        vscode.window.showInformationMessage(
          'Monocle: Looking for running Unity Editor... Ensure the project is open in Unity with Monocle v0.4.0+ installed.'
        );
      }
    }),
    vscode.commands.registerCommand('monocle.unityRefresh', async () => {
      if (!unityBridge.isConnected()) {
        unityBridge.tryConnect();
        if (!unityBridge.isConnected()) {
          vscode.window.showWarningMessage(
            'Monocle: Unity Editor is offline. Open the project in Unity first.'
          );
          return;
        }
      }
      try {
        vscode.window.setStatusBarMessage('$(sync~spin) Monocle: Refreshing Unity assets...', 2500);
        await unityBridge.refreshAssets(false);
      } catch (err) {
        vscode.window.showErrorMessage(`Monocle: Unity refresh failed: ${err.message}`);
      }
    }),
    vscode.commands.registerCommand('monocle.unityTogglePlay', async () => {
      if (!unityBridge.isConnected()) {
        vscode.window.showWarningMessage('Monocle: Connect to Unity Editor first.');
        return;
      }
      try {
        await unityBridge.setPlayMode('togglePlay');
      } catch (err) {
        vscode.window.showErrorMessage(`Monocle: Play Mode toggle failed: ${err.message}`);
      }
    }),
    vscode.commands.registerCommand('monocle.unityTogglePause', async () => {
      if (!unityBridge.isConnected()) {
        vscode.window.showWarningMessage('Monocle: Connect to Unity Editor first.');
        return;
      }
      try {
        await unityBridge.setPlayMode('togglePause');
      } catch (err) {
        vscode.window.showErrorMessage(`Monocle: Pause toggle failed: ${err.message}`);
      }
    }),
    vscode.commands.registerCommand('monocle.unityStep', async () => {
      if (!unityBridge.isConnected()) {
        vscode.window.showWarningMessage('Monocle: Connect to Unity Editor first.');
        return;
      }
      try {
        await unityBridge.setPlayMode('step');
      } catch (err) {
        vscode.window.showErrorMessage(`Monocle: Frame step failed: ${err.message}`);
      }
    }),
    vscode.commands.registerCommand('monocle.focusUnityConsole', async () => {
      try {
        await vscode.commands.executeCommand('monocle.unityConsoleView.focus');
      } catch {
        // Ignore if panel unavailable
      }
    }),
    vscode.commands.registerCommand('monocle.clearUnityConsole', async () => {
      await unityConsoleProvider.clearAll();
    }),
    vscode.commands.registerCommand('monocle.discoverUnityTests', async () => {
      await unityTestController.discoverAllTests(true);
    }),
    vscode.commands.registerCommand('monocle.pingInUnity', async (arg) => {
      if (!unityBridge.isConnected()) {
        vscode.window.showWarningMessage('Monocle: Connect to Unity Editor first.');
        return;
      }
      const assetPath = resolveUnityAssetPathForPing(arg);
      if (!assetPath) {
        vscode.window.showWarningMessage(
          'Monocle: Selected item is not a Unity asset under Assets/ or a registered UPM package.'
        );
        return;
      }
      try {
        await unityBridge.pingAsset(assetPath);
      } catch (err) {
        vscode.window.showErrorMessage(`Monocle: Failed to highlight asset in Unity: ${err.message}`);
      }
    }),

    // Phase 6 & 7: YAML Asset Usages, [FormerlySerializedAs], Event Generator, Docs & Roslyn Analyzers
    vscode.commands.registerCommand('monocle.showYamlUsages', (payload) =>
      showYamlUsagesQuickPick(payload, unityBridge)
    ),
    vscode.commands.registerCommand('monocle.rebuildYamlIndex', async () => {
      if (!currentUnityRoot) return;
      vscode.window.setStatusBarMessage('$(sync~spin) Monocle: Indexing Unity scenes & prefabs...', 2500);
      await yamlUsageIndex.rebuild(currentUnityRoot, treeProvider.getPackagesMap());
      vscode.window.showInformationMessage('Monocle: Rebuilt Unity Scene & Prefab usage index.');
    }),
    vscode.commands.registerCommand('monocle.renameSerializedField', (uriArg, lineArg) =>
      renameSerializedFieldInteractive(uriArg, lineArg)
    ),
    vscode.commands.registerCommand('monocle.generateUnityEventFunctions', (uriArg, lineArg) =>
      generateUnityEventFunctionsInteractive(vscode, uriArg, lineArg)
    ),
    vscode.commands.registerCommand('monocle.openUnityDocs', (symbolArg) =>
      openUnityDocsInteractive(
        vscode,
        symbolArg,
        () => treeProvider.getIndex(),
        () => currentUnityRoot
      )
    ),
    vscode.commands.registerCommand('monocle.installUnityAnalyzers', async () => {
      if (!unityBridge.isConnected()) {
        vscode.window.showInformationMessage(
          'Monocle: Connect to the Unity Editor first (or run Assets > Monocle > Install or Update Unity Roslyn Analyzers inside Unity).'
        );
        return;
      }
      try {
        vscode.window.setStatusBarMessage(
          '$(sync~spin) Monocle: Downloading Microsoft.Unity.Analyzers and updating .csproj files...',
          6000
        );
        const res = await unityBridge.installAnalyzers();
        vscode.window.showInformationMessage(
          `Monocle: Installed Microsoft.Unity.Analyzers v${res.version} and wired it into Unity .csproj files.`
        );
      } catch (err) {
        vscode.window.showErrorMessage(
          `Monocle: Failed to install Microsoft.Unity.Analyzers: ${err.message}`
        );
      }
    }),

    // Phase 8: AI Agents, MCP, UPM Skill Harvester & Official Unity CLI Integration
    vscode.commands.registerCommand('monocle.configureAgents', () =>
      configureAgentsInteractive(vscode, currentUnityRoot, {
        extensionRoot: context.extensionPath,
        unityBridge,
        getUpmIndex: () => treeProvider.getIndex(),
        asmdefIndex,
        onReload: reloadAndAutoRefresh
      })
    ),
    vscode.commands.registerCommand('monocle.diagnoseUnityCliAndAgents', () =>
      diagnoseUnityCliAndAgentsInteractive(vscode, currentUnityRoot, {
        extensionRoot: context.extensionPath,
        unityBridge,
        getUpmIndex: () => treeProvider.getIndex(),
        asmdefIndex
      })
    ),
    vscode.commands.registerCommand('monocle.openAgentContext', () =>
      openAgentContextInteractive(vscode, currentUnityRoot, {
        extensionRoot: context.extensionPath,
        upmIndex: treeProvider.getIndex(),
        asmdefIndex
      })
    ),

    // Phase 9: Unity Style Guides, Multi-Agent Rule Fan-Out & Rigor / Topology Verification
    vscode.commands.registerCommand('monocle.initializeStyleGuide', () =>
      initializeStyleGuideInteractive(vscode, currentUnityRoot, {
        unityBridge,
        getUpmIndex: () => treeProvider.getIndex(),
        asmdefIndex,
        runCreateUpmPackageWizard: () =>
          scaffoldingActions.runCreateUpmPackageWizard(
            asmdefIndex,
            currentUnityRoot,
            refreshAfterScaffolding
          )
      })
    ),
    vscode.commands.registerCommand('monocle.syncStyleGuide', () =>
      syncStyleGuideInteractive(vscode, currentUnityRoot, {
        unityBridge,
        getUpmIndex: () => treeProvider.getIndex(),
        asmdefIndex
      })
    ),
    vscode.commands.registerCommand('monocle.verifyStyle', () =>
      verifyStyleInteractive(vscode, currentUnityRoot, {
        unityBridge,
        getUpmIndex: () => treeProvider.getIndex(),
        asmdefIndex
      })
    ),

    // Phase 10 (v0.9.0): Parallel CoW Git Worktrees & unity-worktree-cow (uwt) Orchestration
    vscode.commands.registerCommand('monocle.diagnoseWorktrees', () =>
      diagnoseUnityCliAndAgentsInteractive(vscode, currentUnityRoot, {
        extensionRoot: context.extensionPath,
        unityBridge,
        getUpmIndex: () => treeProvider.getIndex(),
        asmdefIndex
      })
    ),
    vscode.commands.registerCommand('monocle.installUwtSkill', () =>
      installUwtSkillInteractive(vscode, currentUnityRoot, {
        extensionRoot: context.extensionPath,
        unityBridge,
        getUpmIndex: () => treeProvider.getIndex(),
        asmdefIndex,
        onWorktreeStateChanged: () => worktreeStatusBar.refresh()
      })
    ),
    vscode.commands.registerCommand('monocle.uwtSeedGolden', () =>
      uwtSeedGoldenInteractive(vscode, currentUnityRoot, {
        unityBridge,
        onWorktreeStateChanged: () => worktreeStatusBar.refresh()
      })
    ),
    vscode.commands.registerCommand('monocle.uwtCreateWorktree', () =>
      uwtCreateWorktreeInteractive(vscode, currentUnityRoot, {
        extensionRoot: context.extensionPath,
        onWorktreeStateChanged: () => worktreeStatusBar.refresh()
      })
    ),
    vscode.commands.registerCommand('monocle.uwtOpenWorktree', () =>
      uwtOpenWorktreeInteractive(vscode, currentUnityRoot)
    ),
    vscode.commands.registerCommand('monocle.uwtRemoveWorktree', () =>
      uwtRemoveWorktreeInteractive(vscode, currentUnityRoot, {
        onWorktreeStateChanged: () => worktreeStatusBar.refresh()
      })
    ),

    // Git Actions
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

  // 4. Auto-reveal active UPM file, live .asmdef/.asmref validation & background Unity auto-refresh
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (editor && editor.document) {
        asmdefDiagnostics.validateDocument(editor.document);
      }
      if (!treeView.visible) return;
      const autoReveal = vscode.workspace
        .getConfiguration('monocle')
        .get('upmView.autoRevealActiveFile', true);
      if (autoReveal && editor) {
        revealEditorInUpm(editor, false);
      }
    }),
    vscode.workspace.onDidOpenTextDocument((doc) => {
      asmdefDiagnostics.validateDocument(doc);
    }),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (e && e.document) {
        asmdefDiagnostics.validateDocument(e.document);
      }
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('monocle.upmView.showMetaFiles')) {
        const show = vscode.workspace
          .getConfiguration('monocle')
          .get('upmView.showMetaFiles', false);
        treeProvider.setShowMetaFiles(show);
      }
      if (e.affectsConfiguration('monocle.upmView.showProjectFolders')) {
        const showProj = vscode.workspace
          .getConfiguration('monocle')
          .get('upmView.showProjectFolders', false);
        treeProvider.setShowProjectFolders(showProj);
        syncViewHeaderTitle();
      }
      if (e.affectsConfiguration('monocle.bridge.enabled')) {
        syncBridgeActivation();
      }
      if (
        e.affectsConfiguration('monocle.asmdef.inlayHints') ||
        e.affectsConfiguration('monocle.asmdef.codeLens')
      ) {
        asmdefProviders.refreshHintsAndLenses();
      }
      if (
        e.affectsConfiguration('monocle.yaml.assetUsageCodeLens') ||
        e.affectsConfiguration('monocle.csharp.implicitUsageHints')
      ) {
        if (
          e.affectsConfiguration('monocle.yaml.assetUsageCodeLens') &&
          vscode.workspace.getConfiguration('monocle').get('yaml.assetUsageCodeLens', true) &&
          currentUnityRoot
        ) {
          yamlUsageIndex.rebuild(currentUnityRoot, treeProvider.getPackagesMap()).catch(() => {});
        }
        csharpProvider.refreshCodeLenses();
      }
      if (
        e.affectsConfiguration('monocle.registerGitRepositories') ||
        e.affectsConfiguration('monocle.registerGitRepositoriesWithoutRemotes')
      ) {
        gitBridge.resetPolicyState();
        const idx = treeProvider.getIndex();
        if (idx) {
          gitBridge.syncFromIndex(idx);
        }
      }
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      reloadUpmModel();
    }),
    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (doc && doc.uri && doc.uri.scheme === 'file') {
        const fsPath = doc.uri.fsPath;
        gitBridge.notifyFileActivity(fsPath);
        const lower = fsPath.toLowerCase();
        if (
          lower.endsWith('.asmdef') ||
          lower.endsWith('.asmref') ||
          lower.endsWith('package.json') ||
          lower.endsWith('manifest.json')
        ) {
          asmdefIndex.rebuild(currentUnityRoot, treeProvider.getIndex());
          maybeScheduleUnityAutoRefresh();
        } else if (lower.endsWith('.cs') && !unityBridge.isConnected()) {
          // Keep offline test tree updated when editing test files while Unity is closed
          unityTestController.rebuildOfflineTests();
        }
      }
    }),
    vscode.workspace.onDidCreateFiles((e) => {
      let needsAsmRebuild = false;
      let needsUnityRefresh = false;
      for (const uri of e.files || []) {
        if (uri.scheme === 'file') {
          gitBridge.notifyFileActivity(uri.fsPath);
          if (/\.(asmdef|asmref)(\.meta)?$/i.test(uri.fsPath)) needsAsmRebuild = true;
          if (isStructuralUnityPath(uri.fsPath)) needsUnityRefresh = true;
        }
      }
      if (needsAsmRebuild) {
        asmdefIndex.rebuild(currentUnityRoot, treeProvider.getIndex());
      }
      if (needsUnityRefresh) {
        maybeScheduleUnityAutoRefresh();
      }
      treeProvider.refresh();
    }),
    vscode.workspace.onDidDeleteFiles((e) => {
      let needsAsmRebuild = false;
      let needsUnityRefresh = false;
      for (const uri of e.files || []) {
        if (uri.scheme === 'file') {
          gitBridge.notifyFileActivity(uri.fsPath);
          asmdefDiagnostics.clearUri(uri);
          if (/\.(asmdef|asmref)(\.meta)?$/i.test(uri.fsPath)) needsAsmRebuild = true;
          if (isStructuralUnityPath(uri.fsPath)) needsUnityRefresh = true;
        }
      }
      if (needsAsmRebuild) {
        asmdefIndex.rebuild(currentUnityRoot, treeProvider.getIndex());
      }
      if (needsUnityRefresh) {
        maybeScheduleUnityAutoRefresh();
      }
      treeProvider.refresh();
    }),
    vscode.workspace.onDidRenameFiles((e) => {
      let needsAsmRebuild = false;
      let needsUnityRefresh = false;
      for (const item of e.files || []) {
        if (item.oldUri) asmdefDiagnostics.clearUri(item.oldUri);
        if (item.newUri && item.newUri.scheme === 'file') {
          gitBridge.notifyFileActivity(item.newUri.fsPath);
          if (
            /\.(asmdef|asmref)(\.meta)?$/i.test(item.newUri.fsPath) ||
            (item.oldUri && /\.(asmdef|asmref)(\.meta)?$/i.test(item.oldUri.fsPath))
          ) {
            needsAsmRebuild = true;
          }
          if (
            isStructuralUnityPath(item.newUri.fsPath) ||
            (item.oldUri && isStructuralUnityPath(item.oldUri.fsPath))
          ) {
            needsUnityRefresh = true;
          }
        }
      }
      if (needsAsmRebuild) {
        asmdefIndex.rebuild(currentUnityRoot, treeProvider.getIndex());
      }
      if (needsUnityRefresh) {
        maybeScheduleUnityAutoRefresh();
      }
      treeProvider.refresh();
    })
  );

  // 5. Initialize Git bridge, load initial UPM + Assembly + YAML index, discover offline tests, and watch files
  await gitBridge.initialize();
  await reloadUpmModel();
  await unityTestController.rebuildOfflineTests();

  setupUpmWatchers(
    context,
    () => currentUnityRoot,
    reloadUpmModel,
    checkAndReloadIfChanged,
    () => asmdefIndex.rebuild(currentUnityRoot, treeProvider.getIndex()),
    maybeScheduleUnityAutoRefresh,
    yamlUsageIndex,
    unityBridge
  );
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

function setupUpmWatchers(
  context,
  getUnityRoot,
  reloadUpmModel,
  checkAndReloadIfChanged,
  rebuildAsmdefOnly,
  tryAutoRefreshUnity,
  yamlUsageIndex,
  unityBridge
) {
  let reloadTimer = null;
  const scheduleReload = (delayMs = 250) => {
    if (reloadTimer) clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => {
      reloadUpmModel();
    }, delayMs);
  };

  let asmTimer = null;
  const scheduleAsmRebuild = (delayMs = 200) => {
    if (asmTimer) clearTimeout(asmTimer);
    asmTimer = setTimeout(() => {
      if (typeof rebuildAsmdefOnly === 'function') rebuildAsmdefOnly();
    }, delayMs);
  };

  // 1. Workspace watchers for non-excluded files
  const lockWatcher = vscode.workspace.createFileSystemWatcher('**/Packages/packages-lock.json');
  const embeddedPkgWatcher = vscode.workspace.createFileSystemWatcher('**/Packages/*/package.json');
  const monocleCfgWatcher = vscode.workspace.createFileSystemWatcher('**/ProjectSettings/Monocle.json');
  const slnxWatcher = vscode.workspace.createFileSystemWatcher('**/*.slnx');
  const slnWatcher = vscode.workspace.createFileSystemWatcher('**/*.sln');
  const manifestWatcher = vscode.workspace.createFileSystemWatcher('**/Packages/manifest.json');
  const asmWatcher = vscode.workspace.createFileSystemWatcher('**/*.{asmdef,asmref}');

  for (const w of [lockWatcher, embeddedPkgWatcher, monocleCfgWatcher, slnxWatcher, slnWatcher]) {
    w.onDidChange(() => scheduleReload(), null, context.subscriptions);
    w.onDidCreate(() => scheduleReload(), null, context.subscriptions);
    w.onDidDelete(() => scheduleReload(), null, context.subscriptions);
    context.subscriptions.push(w);
  }

  asmWatcher.onDidChange(() => scheduleAsmRebuild(), null, context.subscriptions);
  asmWatcher.onDidCreate(() => scheduleAsmRebuild(), null, context.subscriptions);
  asmWatcher.onDidDelete(() => scheduleAsmRebuild(), null, context.subscriptions);
  context.subscriptions.push(asmWatcher);

  if (yamlUsageIndex) {
    const yamlWatcher = vscode.workspace.createFileSystemWatcher(
      '**/*.{unity,prefab,asset,controller,overrideController}'
    );
    const isTestingNow = () =>
      Boolean(unityBridge && typeof unityBridge.isTestRunActive === 'function' && unityBridge.isTestRunActive());
    yamlWatcher.onDidChange((uri) => {
      if (isTestingNow()) return;
      if (uri && uri.scheme === 'file' && isYamlAssetPath(uri.fsPath)) {
        yamlUsageIndex.refreshSingleFile(uri.fsPath);
      }
    }, null, context.subscriptions);
    yamlWatcher.onDidCreate((uri) => {
      if (isTestingNow()) return;
      if (uri && uri.scheme === 'file' && isYamlAssetPath(uri.fsPath)) {
        yamlUsageIndex.refreshSingleFile(uri.fsPath);
      }
    }, null, context.subscriptions);
    yamlWatcher.onDidDelete((uri) => {
      if (isTestingNow()) return;
      if (uri && uri.scheme === 'file') {
        yamlUsageIndex.removeSingleFile(uri.fsPath);
      }
    }, null, context.subscriptions);
    context.subscriptions.push(yamlWatcher);
  }

  // 2. Native OS directory watcher for Library/Monocle (bypasses VS Code's files.exclude on "Library/")
  let nativeMonocleWatcher = null;
  let nativeLibraryWatcher = null;

  const closeNativeWatchers = () => {
    if (nativeMonocleWatcher) {
      try { nativeMonocleWatcher.close(); } catch {}
      nativeMonocleWatcher = null;
    }
    if (nativeLibraryWatcher) {
      try { nativeLibraryWatcher.close(); } catch {}
      nativeLibraryWatcher = null;
    }
  };

  const ensureNativeLibraryWatcher = () => {
    const unityRoot = getUnityRoot();
    if (!unityRoot) {
      closeNativeWatchers();
      return;
    }

    const monocleDir = path.join(unityRoot, 'Library', 'Monocle');
    const libraryDir = path.join(unityRoot, 'Library');

    if (fs.existsSync(monocleDir)) {
      if (nativeLibraryWatcher) {
        try { nativeLibraryWatcher.close(); } catch {}
        nativeLibraryWatcher = null;
      }
      if (!nativeMonocleWatcher) {
        try {
          nativeMonocleWatcher = fs.watch(monocleDir, (_eventType, filename) => {
            if (filename && String(filename).includes('upm-packages.json')) {
              scheduleReload(150);
            } else if (!filename && typeof checkAndReloadIfChanged === 'function') {
              // Avoid full UPM/YAML/Git rebuilds when bridge.json is updated on platforms where fs.watch omits filename
              checkAndReloadIfChanged();
            }
          });
          nativeMonocleWatcher.on('error', () => {
            closeNativeWatchers();
          });
        } catch {
          nativeMonocleWatcher = null;
        }
      }
    } else if (fs.existsSync(libraryDir) && !nativeLibraryWatcher) {
      try {
        nativeLibraryWatcher = fs.watch(libraryDir, (_eventType, filename) => {
          if (!filename || String(filename) === 'Monocle') {
            ensureNativeLibraryWatcher();
            scheduleReload(150);
          }
        });
        nativeLibraryWatcher.on('error', () => {
          closeNativeWatchers();
        });
      } catch {
        nativeLibraryWatcher = null;
      }
    }
  };

  ensureNativeLibraryWatcher();

  // Optional fast style/topology verification on save when `monocle.styleGuide.autoVerifyOnSave` is enabled
  context.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (!currentUnityRoot || !doc || doc.uri.scheme !== 'file') return;
      if (!vscode.workspace.getConfiguration('monocle').get('styleGuide.autoVerifyOnSave', false)) {
        return;
      }
      if (!/\.(cs|asmdef|asmref)$/i.test(doc.uri.fsPath)) return;
      verifyProjectStyle(currentUnityRoot, {
        includeWarnings: true,
        runRigor: true,
        refreshUnity: false,
        unityBridge,
        upmIndex: treeProvider.getIndex(),
        asmdefIndex
      })
        .then((res) => publishDiagnosticsToProblemsPanel(vscode, currentUnityRoot, res.diagnostics))
        .catch(() => {});
    })
  );

  // 3. Window focus check + lightweight statSync mtime signature poll
  if (typeof vscode.window.onDidChangeWindowState === 'function') {
    context.subscriptions.push(
      vscode.window.onDidChangeWindowState((state) => {
        if (state && state.focused) {
          ensureNativeLibraryWatcher();
          checkAndReloadIfChanged();
          worktreeStatusBar.refresh();
        }
      })
    );
  }

  const pollInterval = setInterval(() => {
    ensureNativeLibraryWatcher();
    checkAndReloadIfChanged();
  }, 2500);
  if (typeof pollInterval.unref === 'function') {
    pollInterval.unref();
  }

  context.subscriptions.push({
    dispose: () => {
      if (reloadTimer) clearTimeout(reloadTimer);
      if (asmTimer) clearTimeout(asmTimer);
      clearInterval(pollInterval);
      closeNativeWatchers();
    }
  });

  // 4. Smart manifest.json watcher: auto-refresh over live Unity bridge if connected; otherwise prompt
  let manifestNotifyTimer = null;
  const onManifestChanged = (uri) => {
    scheduleReload(200);

    // If connected to Unity Editor over live IPC, auto-trigger background refresh without nagging!
    if (typeof tryAutoRefreshUnity === 'function' && tryAutoRefreshUnity()) {
      return;
    }

    const watchManifestAlert = vscode.workspace
      .getConfiguration('monocle')
      .get('watchManifest', true);
    if (!watchManifestAlert) return;

    if (manifestNotifyTimer) clearTimeout(manifestNotifyTimer);
    manifestNotifyTimer = setTimeout(async () => {
      const unityRoot = getUnityRoot();
      if (unityRoot) {
        try {
          const manifestPath = path.join(unityRoot, 'Packages', 'manifest.json');
          const lockPath = path.join(unityRoot, 'Packages', 'packages-lock.json');
          if (fs.existsSync(manifestPath) && fs.existsSync(lockPath)) {
            const manifestMtime = fs.statSync(manifestPath).mtimeMs;
            const lockMtime = fs.statSync(lockPath).mtimeMs;
            if (manifestMtime - lockMtime <= 1500) {
              return;
            }
          }
        } catch {
          // Proceed with notification on stat failure
        }
      }

      const choice = await vscode.window.showInformationMessage(
        'Monocle: Packages/manifest.json was modified outside Unity. Focus Unity to resolve packages and regenerate .csproj files.',
        'Open manifest.json',
        'Dismiss'
      );
      if (choice === 'Open manifest.json') {
        const doc = await vscode.workspace.openTextDocument(uri);
        await vscode.window.showTextDocument(doc);
      }
    }, 900);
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
    const availableCommands = new Set(await vscode.commands.getCommands(true));
    let restartedServer = false;
    for (const restartCmd of [
      'dotnet.restartServer',
      'dotrush.reloadWorkspace',
      'omnisharp.restartServer'
    ]) {
      if (availableCommands.has(restartCmd)) {
        await vscode.commands.executeCommand(restartCmd);
        restartedServer = true;
        break;
      }
    }
    vscode.window.showInformationMessage(
      restartedServer
        ? 'Monocle: Cleared .vs cache and restarted C# / Roslyn language server.'
        : 'Monocle: Cleared .vs cache. Reload the window to refresh your C# language server.'
    );
  } catch (err) {
    vscode.window.showErrorMessage(`Monocle: Failed to clear C# cache: ${err.message}`);
  }
}

function deactivate() {
  disposeAgentOutputChannel();
  disposeStyleResources();
  disposeWorktreeResources();
}

module.exports = {
  activate,
  deactivate
};
