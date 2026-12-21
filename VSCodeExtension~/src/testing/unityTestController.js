let vscode = null;
try {
  vscode = require('vscode');
} catch {
  // Loaded outside VS Code host (e.g. Node.js automated tests)
}
const { indexWorkspaceTestSources } = require('./testSourceLocator');
const {
  resolveUnityPathToFsPath,
  extractPrimaryLogLocation
} = require('../console/stackTraceParser');

/**
 * Native VS Code `TestController` bridging Unity's EditMode & PlayMode NUnit `TestRunnerApi`.
 * Supports:
 *  - Offline C# `[Test]` / `[UnityTest]` discovery + inline gutter Run/Debug icons even before Unity opens
 *  - Live authoritative NUnit hierarchy sync from Unity (`discoverTests`)
 *  - Real-time test execution & failure stack-location reporting (`testStarted`, `testFinished`, `testRunFinished`)
 *  - Automatic Unity debugger attachment (`Attach to Unity Editor` / `vstuc`) on Debug runs
 */
/**
 * Determine ordered Unity attach debug configurations to try across both Microsoft C# Dev Kit (`vstuc`)
 * and Open VSX / RSCode / VSCodium debuggers (`unity`, e.g. DotRush / Unity Code).
 *
 * @param {{ workspaceConfigurations?: Array<any>, installedExtensionIds?: Array<string>, appName?: string }} [options]
 * @returns {Array<{ name: string, type: string, request: string }>}
 */
function resolvePreferredUnityDebugConfigurations(options = {}) {
  const workspaceConfigs = Array.isArray(options.workspaceConfigurations)
    ? options.workspaceConfigurations
    : [];
  const extIds = new Set(
    (Array.isArray(options.installedExtensionIds) ? options.installedExtensionIds : []).map((id) =>
      String(id || '').toLowerCase()
    )
  );
  const appLower = String(options.appName || '').toLowerCase();

  const candidates = [];
  const pushUnique = (cfg) => {
    if (!cfg || !cfg.type) return;
    if (!candidates.some((c) => c.type.toLowerCase() === String(cfg.type).toLowerCase())) {
      candidates.push(cfg);
    }
  };

  // 1. Respect an explicit Unity attach configuration already defined in .code-workspace / launch.json
  for (const cfg of workspaceConfigs) {
    if (!cfg || typeof cfg !== 'object') continue;
    const t = String(cfg.type || '').toLowerCase();
    const n = String(cfg.name || '');
    if (t === 'vstuc' || t === 'unity' || (cfg.request === 'attach' && /unity/i.test(n))) {
      pushUnique(cfg);
    }
  }

  // 2. Order fallback debug adapter types by installed extensions and host IDE (RSCode / VSCodium -> Open VSX "unity" first)
  const hasVstuc = extIds.has('visualstudiotoolsforunity.vstuc');
  const hasOpenVsxUnity =
    extIds.has('nromanov.dotrush') ||
    extIds.has('deitry.unity-code') ||
    extIds.has('klebersw.unity-code') ||
    extIds.has('unity.unity-debug');
  const isOpenVsxHost = appLower.includes('rscode') || appLower.includes('codium');

  const preferOpenVsxFirst =
    !hasVstuc && (hasOpenVsxUnity || isOpenVsxHost);

  const orderedTypes = preferOpenVsxFirst ? ['unity', 'vstuc'] : ['vstuc', 'unity'];
  for (const type of orderedTypes) {
    pushUnique({
      name: 'Attach to Unity Editor',
      type,
      request: 'attach'
    });
  }

  return candidates;
}

class UnityTestController {
  /**
   * @param {import('../bridge/unityBridgeClient').UnityBridgeClient} bridgeClient
   * @param {import('../asmdef/asmdefIndex').AsmdefIndex} asmdefIndex
   * @param {() => string | null} getProjectRoot
   * @param {() => Map<string, any>} getPackagesMap
   */
  constructor(bridgeClient, asmdefIndex, getProjectRoot, getPackagesMap) {
    this._bridge = bridgeClient;
    this._asmdefIndex = asmdefIndex;
    this._getProjectRoot = getProjectRoot;
    this._getPackagesMap = getPackagesMap;

    this._controller = vscode.tests.createTestController('monocle.unityTests', 'Unity Tests');
    /** @type {WeakMap<vscode.TestItem, { kind: 'modeRoot'|'assembly'|'suite'|'test', testMode: 'EditMode'|'PlayMode', fullName?: string, assemblyName?: string }>} */
    this._itemMeta = new WeakMap();
    /** @type {Map<string, vscode.TestItem>} key = `${testMode}::${fullName}` */
    this._leafItemsByKey = new Map();

    this._activeVsTestRun = null;
    this._activeRunDoneResolver = null;
    this._hasLiveUnityTree = false;

    this._controller.refreshHandler = async () => {
      await this.discoverAllTests(true);
    };

    this._runProfile = this._controller.createRunProfile(
      'Run in Unity Editor',
      vscode.TestRunProfileKind.Run,
      (req, token) => this._executeTestRequest(req, token, false),
      true
    );

    this._debugProfile = this._controller.createRunProfile(
      'Debug in Unity Editor',
      vscode.TestRunProfileKind.Debug,
      (req, token) => this._executeTestRequest(req, token, true),
      true
    );

    this._bindEvents();
  }

  _bindEvents() {
    this._onConnChanged = ({ status }) => {
      if (status === 'connected') {
        this.discoverAllTests(false);
      }
    };

    this._onTestsInvalidated = () => {
      this.discoverAllTests(false);
    };

    this._onTestStarted = (data) => {
      if (!this._activeVsTestRun || !data || !data.fullName) return;
      const item = this._findLeafItem(data.testMode || 'EditMode', data.fullName);
      if (item) {
        this._activeVsTestRun.started(item);
      }
    };

    this._onTestFinished = (data) => {
      if (!this._activeVsTestRun || !data || !data.fullName) return;
      const run = this._activeVsTestRun;
      const mode = data.testMode || 'EditMode';
      const item = this._findLeafItem(mode, data.fullName);

      if (data.output) {
        run.appendOutput(
          String(data.output).replace(/\r?\n/g, '\r\n') + '\r\n',
          undefined,
          item || undefined
        );
      }

      if (!item) return;

      const dur = typeof data.durationMs === 'number' ? data.durationMs : undefined;
      const status = String(data.status || 'Passed');

      if (status === 'Passed') {
        run.passed(item, dur);
      } else if (status === 'Skipped' || status === 'Inconclusive') {
        run.skipped(item);
      } else {
        const errTitle = data.message || `Test '${data.name || data.fullName}' failed.`;
        const fullText = data.stackTrace ? `${errTitle}\n${data.stackTrace}` : errTitle;
        const testMsg = new vscode.TestMessage(fullText);

        const loc = extractPrimaryLogLocation(data.message || '', data.stackTrace || '');
        if (loc && loc.rawPath) {
          const fsPath = resolveUnityPathToFsPath(
            loc.rawPath,
            this._getProjectRoot(),
            this._getPackagesMap()
          );
          if (fsPath) {
            const pos = new vscode.Position(
              Math.max(0, (loc.line || 1) - 1),
              Math.max(0, (loc.column || 1) - 1)
            );
            testMsg.location = new vscode.Location(vscode.Uri.file(fsPath), pos);
          }
        } else if (item.uri && item.range) {
          testMsg.location = new vscode.Location(item.uri, item.range);
        }

        run.failed(item, testMsg, dur);
      }
    };

    this._onTestRunFinished = (data) => {
      if (this._activeVsTestRun && data) {
        const summary = `\r\n[Unity ${data.testMode || ''} Tests] Passed: ${data.passed ?? 0}, Failed: ${data.failed ?? 0}, Skipped: ${data.skipped ?? 0} (${data.durationMs ?? 0} ms)\r\n`;
        this._activeVsTestRun.appendOutput(summary);
      }
      if (this._activeRunDoneResolver) {
        const resolve = this._activeRunDoneResolver;
        this._activeRunDoneResolver = null;
        resolve();
      }
    };

    this._bridge.on('connectionChanged', this._onConnChanged);
    this._bridge.on('testsInvalidated', this._onTestsInvalidated);
    this._bridge.on('testStarted', this._onTestStarted);
    this._bridge.on('testFinished', this._onTestFinished);
    this._bridge.on('testRunFinished', this._onTestRunFinished);

    this._asmSub = this._asmdefIndex.onDidChange(() => {
      if (!this._bridge.isConnected() || !this._hasLiveUnityTree) {
        this.rebuildOfflineTests();
      }
    });
  }

  _findLeafItem(testMode, fullName) {
    const exact = this._leafItemsByKey.get(`${testMode}::${fullName}`);
    if (exact) return exact;
    // Fallback for parameterized NUnit test cases e.g. `Ns.Fixture.MyTest(42)` -> `Ns.Fixture.MyTest`
    const stripped = String(fullName).replace(/\(.*\)$/, '');
    return this._leafItemsByKey.get(`${testMode}::${stripped}`) || null;
  }

  async discoverAllTests(manualTrigger = false) {
    const sourceIndex = indexWorkspaceTestSources(this._asmdefIndex);

    if (this._bridge.isConnected()) {
      try {
        const res = await this._bridge.discoverTests();
        if (res && res.available) {
          this._populateFromUnityTrees(res.editMode, res.playMode, sourceIndex);
          this._hasLiveUnityTree = true;
          return;
        }
        if (manualTrigger && res && res.reason) {
          vscode.window.showInformationMessage(`Monocle: ${res.reason}`);
        }
      } catch (err) {
        if (manualTrigger) {
          vscode.window.showWarningMessage(
            `Monocle: Live Unity test discovery failed (${err.message}); showing static workspace scan.`
          );
        }
      }
    }

    this._populateFromOfflineScan(sourceIndex);
  }

  rebuildOfflineTests() {
    const sourceIndex = indexWorkspaceTestSources(this._asmdefIndex);
    this._populateFromOfflineScan(sourceIndex);
  }

  _populateFromOfflineScan(sourceIndex) {
    this._hasLiveUnityTree = false;
    this._leafItemsByKey.clear();
    this._controller.items.replace([]);

    const editRoot = this._controller.createTestItem('mode:EditMode', 'EditMode Tests');
    const playRoot = this._controller.createTestItem('mode:PlayMode', 'PlayMode Tests');
    this._itemMeta.set(editRoot, { kind: 'modeRoot', testMode: 'EditMode' });
    this._itemMeta.set(playRoot, { kind: 'modeRoot', testMode: 'PlayMode' });

    for (const entry of sourceIndex.assembliesWithTests) {
      const modeRoot = entry.testMode === 'PlayMode' ? playRoot : editRoot;
      const asmUri = vscode.Uri.file(entry.assembly.fsPath);
      const asmItem = this._controller.createTestItem(
        `${entry.testMode}:asm:${entry.assembly.name}`,
        entry.assembly.name,
        asmUri
      );
      this._itemMeta.set(asmItem, {
        kind: 'assembly',
        testMode: entry.testMode,
        assemblyName: entry.assembly.name
      });

      for (const fix of entry.fixtures) {
        const fileUri = vscode.Uri.file(fix.fsPath);
        const fixItem = this._controller.createTestItem(
          `${entry.testMode}:fix:${fix.fullTypeName}`,
          fix.fullTypeName,
          fileUri
        );
        fixItem.range = new vscode.Range(
          new vscode.Position(fix.line, 0),
          new vscode.Position(fix.line, 0)
        );
        this._itemMeta.set(fixItem, {
          kind: 'suite',
          testMode: entry.testMode,
          fullName: fix.fullTypeName,
          assemblyName: entry.assembly.name
        });

        for (const m of fix.methods) {
          const mItem = this._controller.createTestItem(
            `${entry.testMode}:test:${m.fullName}`,
            m.name,
            fileUri
          );
          mItem.range = new vscode.Range(
            new vscode.Position(m.line, 0),
            new vscode.Position(m.line, 0)
          );
          this._itemMeta.set(mItem, {
            kind: 'test',
            testMode: entry.testMode,
            fullName: m.fullName,
            assemblyName: entry.assembly.name
          });
          this._leafItemsByKey.set(`${entry.testMode}::${m.fullName}`, mItem);
          fixItem.children.add(mItem);
        }

        asmItem.children.add(fixItem);
      }

      modeRoot.children.add(asmItem);
    }

    const roots = [];
    if (editRoot.children.size > 0) roots.push(editRoot);
    if (playRoot.children.size > 0) roots.push(playRoot);
    this._controller.items.replace(roots);
  }

  _populateFromUnityTrees(editModeTree, playModeTree, sourceIndex) {
    this._leafItemsByKey.clear();
    this._controller.items.replace([]);

    const roots = [];
    for (const [mode, tree] of [
      ['EditMode', editModeTree],
      ['PlayMode', playModeTree]
    ]) {
      if (!tree || !Array.isArray(tree.children) || tree.children.length === 0) continue;
      const modeRoot = this._controller.createTestItem(`mode:${mode}`, `${mode} Tests`);
      this._itemMeta.set(modeRoot, { kind: 'modeRoot', testMode: mode });

      for (const child of tree.children) {
        const built = this._buildItemFromUnityAdaptor(child, mode, sourceIndex, null);
        if (built) modeRoot.children.add(built);
      }

      if (modeRoot.children.size > 0) {
        roots.push(modeRoot);
      }
    }

    this._controller.items.replace(roots);
  }

  _buildItemFromUnityAdaptor(node, testMode, sourceIndex, inheritedAsmName) {
    if (!node) return null;
    if (node.isSuite && (!Array.isArray(node.children) || node.children.length === 0)) {
      return null;
    }

    const asmName = node.assemblyName || inheritedAsmName || null;
    const isAssemblyNode =
      node.isSuite &&
      typeof node.name === 'string' &&
      node.name.toLowerCase().endsWith('.dll');

    let uri;
    let range;

    if (isAssemblyNode && asmName) {
      const asmRec = this._asmdefIndex.getPrimaryAssemblyByName(asmName);
      // Filter out read-only third-party package internal test suites unless editable or project asset
      if (asmRec && asmRec.isReadOnly) {
        return null;
      }
      if (asmRec && asmRec.fsPath) {
        uri = vscode.Uri.file(asmRec.fsPath);
      }
    } else if (node.isSuite && node.typeName) {
      const loc = sourceIndex.locateType(node.typeName);
      if (loc) {
        uri = vscode.Uri.file(loc.fsPath);
        range = new vscode.Range(new vscode.Position(loc.line, 0), new vscode.Position(loc.line, 0));
      }
    } else if (!node.isSuite) {
      const loc = sourceIndex.locateMethod(node.typeName, node.methodName, node.fullName);
      if (loc) {
        uri = vscode.Uri.file(loc.fsPath);
        range = new vscode.Range(new vscode.Position(loc.line, 0), new vscode.Position(loc.line, 0));
      }
    }

    const label = isAssemblyNode ? asmName || node.name : node.name || node.fullName;
    const id = `${testMode}:u:${node.id || node.fullName}`;
    const item = this._controller.createTestItem(id, label, uri);
    if (range) item.range = range;

    if (isAssemblyNode) {
      this._itemMeta.set(item, {
        kind: 'assembly',
        testMode,
        assemblyName: asmName
      });
    } else if (node.isSuite) {
      this._itemMeta.set(item, {
        kind: 'suite',
        testMode,
        fullName: node.fullName,
        assemblyName: asmName
      });
    } else {
      this._itemMeta.set(item, {
        kind: 'test',
        testMode,
        fullName: node.fullName,
        assemblyName: asmName
      });
      this._leafItemsByKey.set(`${testMode}::${node.fullName}`, item);
    }

    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        const builtChild = this._buildItemFromUnityAdaptor(child, testMode, sourceIndex, asmName);
        if (builtChild) item.children.add(builtChild);
      }
    }

    // Prune empty non-leaf suites after filtering read-only assemblies
    if (node.isSuite && item.children.size === 0) {
      return null;
    }

    return item;
  }

  _collectLeafTestItems(item, excludedSet, outLeaves) {
    if (excludedSet && excludedSet.has(item)) return;
    const meta = this._itemMeta.get(item);
    if (meta && meta.kind === 'test') {
      outLeaves.push({ item, meta });
      return;
    }
    item.children.forEach((child) => {
      this._collectLeafTestItems(child, excludedSet, outLeaves);
    });
  }

  async _ensureDebuggerAttached() {
    const active = vscode.debug.activeDebugSession;
    if (active && (active.type === 'vstuc' || active.type === 'unity' || /unity/i.test(active.name))) {
      return;
    }

    const folders = vscode.workspace.workspaceFolders;
    const folder = folders && folders.length > 0 ? folders[0] : undefined;
    const launchCfg = vscode.workspace.getConfiguration('launch');
    const workspaceConfigurations = launchCfg ? launchCfg.get('configurations', []) : [];
    const installedExtensionIds = Array.isArray(vscode.extensions && vscode.extensions.all)
      ? vscode.extensions.all.map((e) => e.id)
      : [];
    const appName = (vscode.env && vscode.env.appName) || '';

    const candidates = resolvePreferredUnityDebugConfigurations({
      workspaceConfigurations,
      installedExtensionIds,
      appName
    });

    for (const debugConfig of candidates) {
      try {
        const started = await vscode.debug.startDebugging(folder, debugConfig);
        if (started !== false) {
          return;
        }
      } catch {
        // Try next candidate debug adapter type
      }
    }

    vscode.window.showWarningMessage(
      'Monocle: Could not auto-attach Unity debugger (ensure a Unity C# debugger extension such as VSTUC or DotRush is installed). Running tests without debugger.'
    );
  }

  async _executeTestRequest(request, cancellationToken, isDebug) {
    if (!this._bridge.isConnected()) {
      vscode.window.showWarningMessage(
        'Monocle: Connect to the Unity Editor first to run EditMode or PlayMode tests.'
      );
      return;
    }

    if (isDebug) {
      await this._ensureDebuggerAttached();
    }

    const run = this._controller.createTestRun(request);
    this._activeVsTestRun = run;

    try {
      const excluded = new Set(request.exclude || []);
      const rootsToRun = [];
      if (request.include && request.include.length > 0) {
        rootsToRun.push(...request.include);
      } else {
        this._controller.items.forEach((rootItem) => rootsToRun.push(rootItem));
      }

      /** @type {Map<'EditMode'|'PlayMode', Array<{ item: vscode.TestItem, meta: any }>>} */
      const leavesByMode = new Map([
        ['EditMode', []],
        ['PlayMode', []]
      ]);

      for (const target of rootsToRun) {
        const leaves = [];
        this._collectLeafTestItems(target, excluded, leaves);
        for (const leaf of leaves) {
          run.enqueued(leaf.item);
          leavesByMode.get(leaf.meta.testMode).push(leaf);
        }
      }

      for (const mode of ['EditMode', 'PlayMode']) {
        if (cancellationToken.isCancellationRequested) break;
        const modeLeaves = leavesByMode.get(mode) || [];
        if (modeLeaves.length === 0) continue;

        const testNames = Array.from(
          new Set(modeLeaves.map((l) => l.meta.fullName).filter(Boolean))
        );

        const finishedPromise = new Promise((resolve) => {
          this._activeRunDoneResolver = resolve;
        });

        const timeoutTimer = setTimeout(() => {
          if (this._activeRunDoneResolver) {
            const res = this._activeRunDoneResolver;
            this._activeRunDoneResolver = null;
            res();
          }
        }, 180000);

        const cancelSub = cancellationToken.onCancellationRequested(() => {
          if (this._activeRunDoneResolver) {
            const res = this._activeRunDoneResolver;
            this._activeRunDoneResolver = null;
            res();
          }
        });

        try {
          await this._bridge.runTests({
            testMode: mode,
            testNames
          });
          await finishedPromise;
        } catch (err) {
          run.appendOutput(`\r\n[Monocle] Failed to run ${mode} tests: ${err.message}\r\n`);
          for (const leaf of modeLeaves) {
            run.errored(leaf.item, new vscode.TestMessage(err.message));
          }
        } finally {
          clearTimeout(timeoutTimer);
          cancelSub.dispose();
        }
      }
    } finally {
      this._activeRunDoneResolver = null;
      this._activeVsTestRun = null;
      run.end();
    }
  }

  dispose() {
    this._bridge.removeListener('connectionChanged', this._onConnChanged);
    this._bridge.removeListener('testsInvalidated', this._onTestsInvalidated);
    this._bridge.removeListener('testStarted', this._onTestStarted);
    this._bridge.removeListener('testFinished', this._onTestFinished);
    this._bridge.removeListener('testRunFinished', this._onTestRunFinished);
    if (this._asmSub) this._asmSub.dispose();
    this._controller.dispose();
  }
}

module.exports = {
  UnityTestController,
  resolvePreferredUnityDebugConfigurations
};
