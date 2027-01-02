let vscode = null;
try {
  vscode = require('vscode');
} catch {
  // Loaded outside VS Code host (e.g. Node.js automated tests)
}
const {
  indexWorkspaceTestSources,
  indexWorkspaceTestSourcesAsync
} = require('./testSourceLocator');
const {
  resolveUnityPathToFsPath,
  extractPrimaryLogLocation
} = require('../console/stackTraceParser');

const DEFAULT_RUN_TIMEOUT_MINUTES = 60;
const HEARTBEAT_INTERVAL_MS = 10000;
const DISCONNECT_GRACE_MS = 20000;
const UNRESPONSIVE_SILENCE_MS = 45000;
const MAX_TEST_OUTPUT_CHARS = 32768;
const ENQUEUE_YIELD_BATCH_SIZE = 250;

function yieldToEventLoop() {
  return new Promise((resolve) => setImmediate(resolve));
}

function escapeNUnitFilterRegex(raw) {
  return String(raw || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function iterateTestItemChildren(item, callback) {
  if (!item || !item.children || typeof item.children.forEach !== 'function') return;
  item.children.forEach((child) => callback(child));
}

function hasExcludedDescendant(item, excludedSet) {
  if (!excludedSet || excludedSet.size === 0 || !item) return false;
  if (excludedSet.has(item)) return true;
  let found = false;
  iterateTestItemChildren(item, (child) => {
    if (!found && hasExcludedDescendant(child, excludedSet)) {
      found = true;
    }
  });
  return found;
}

/**
 * Synthesize a minimal, exact `UnityEditor.TestTools.TestRunner.Api.Filter` payload for `mode`
 * so running all tests, whole assemblies, or large fixtures in projects with thousands of tests
 * sends O(1) assembly/group filters instead of a multi-thousand-element `testNames` array
 * (avoiding NUnit's O(N * M) filter bottleneck on Unity's main thread).
 *
 * Note: Unity's `Filter` ANDs `assemblyNames`, `groupNames`, and `testNames` together when
 * more than one array is populated, so at most one filter dimension is emitted per request.
 *
 * @param {'EditMode' | 'PlayMode'} mode
 * @param {Array<any>} rootsToRun
 * @param {Set<any>} excludedSet
 * @param {WeakMap<any, any> | Map<any, any>} itemMeta
 * @param {Array<{ item: any, meta: any }>} [fallbackModeLeaves]
 * @returns {{ testMode: 'EditMode' | 'PlayMode', assemblyNames?: string[], groupNames?: string[], testNames?: string[] }}
 */
function buildUnityTestFilter(mode, rootsToRun, excludedSet, itemMeta, fallbackModeLeaves = []) {
  let runEntireMode = false;
  /** @type {Array<{ kind: 'assembly' | 'suite' | 'test', item: any, meta: any }>} */
  const targets = [];

  const visit = (item) => {
    if (!item || (excludedSet && excludedSet.has(item))) return;
    const meta = itemMeta && typeof itemMeta.get === 'function' ? itemMeta.get(item) : null;
    if (meta && meta.testMode && meta.testMode !== mode) return;

    const cleanSubtree = !hasExcludedDescendant(item, excludedSet);
    if (meta && cleanSubtree) {
      if (meta.kind === 'modeRoot') {
        runEntireMode = true;
        return;
      }
      if (meta.kind === 'assembly' && meta.assemblyName) {
        targets.push({ kind: 'assembly', item, meta });
        return;
      }
      if (meta.kind === 'suite' && meta.fullName) {
        targets.push({ kind: 'suite', item, meta });
        return;
      }
      if (meta.kind === 'test' && meta.fullName) {
        targets.push({ kind: 'test', item, meta });
        return;
      }
    }

    iterateTestItemChildren(item, visit);
  };

  for (const root of rootsToRun || []) {
    visit(root);
    if (runEntireMode) break;
  }

  if (runEntireMode) {
    return { testMode: mode };
  }

  if (targets.length === 0) {
    const names = Array.from(
      new Set((fallbackModeLeaves || []).map((l) => l && l.meta && l.meta.fullName).filter(Boolean))
    );
    return names.length > 0 ? { testMode: mode, testNames: names } : { testMode: mode };
  }

  // 1. Pure assembly selection -> O(1) `assemblyNames`
  if (targets.every((t) => t.kind === 'assembly')) {
    const assemblyNames = Array.from(
      new Set(targets.map((t) => t.meta.assemblyName).filter(Boolean))
    );
    return { testMode: mode, assemblyNames };
  }

  // 2. Pure leaf test selection -> exact `testNames`
  if (targets.every((t) => t.kind === 'test')) {
    const testNames = Array.from(new Set(targets.map((t) => t.meta.fullName).filter(Boolean)));
    return { testMode: mode, testNames };
  }

  // 3. Suite selection (or mixed assembly/suite/test when exclusions prune part of a tree) ->
  //    Express each unexcluded target as a `groupNames` NUnit FullName regex so everything
  //    stays in a single OR-combined filter dimension without expanding thousands of leaf names.
  const groupPatterns = new Set();
  const pushTargetRegexes = (target) => {
    if (target.kind === 'suite' && target.meta.fullName) {
      groupPatterns.add(`^${escapeNUnitFilterRegex(target.meta.fullName)}(\\.|\\+|\\(|$)`);
    } else if (target.kind === 'test' && target.meta.fullName) {
      groupPatterns.add(`^${escapeNUnitFilterRegex(target.meta.fullName)}(\\(.*\\))?$`);
    } else if (target.kind === 'assembly') {
      let addedChild = false;
      iterateTestItemChildren(target.item, (child) => {
        const childMeta = itemMeta.get(child);
        if (childMeta && childMeta.kind === 'suite' && childMeta.fullName) {
          groupPatterns.add(`^${escapeNUnitFilterRegex(childMeta.fullName)}(\\.|\\+|\\(|$)`);
          addedChild = true;
        } else if (childMeta && childMeta.kind === 'test' && childMeta.fullName) {
          groupPatterns.add(`^${escapeNUnitFilterRegex(childMeta.fullName)}(\\(.*\\))?$`);
          addedChild = true;
        }
      });
      if (!addedChild && fallbackModeLeaves.length > 0) {
        for (const leaf of fallbackModeLeaves) {
          if (leaf.meta && leaf.meta.assemblyName === target.meta.assemblyName && leaf.meta.fullName) {
            groupPatterns.add(`^${escapeNUnitFilterRegex(leaf.meta.fullName)}(\\(.*\\))?$`);
          }
        }
      }
    }
  };

  for (const t of targets) {
    pushTargetRegexes(t);
  }

  if (groupPatterns.size > 0) {
    return { testMode: mode, groupNames: Array.from(groupPatterns) };
  }

  const fallbackNames = Array.from(
    new Set((fallbackModeLeaves || []).map((l) => l && l.meta && l.meta.fullName).filter(Boolean))
  );
  return fallbackNames.length > 0 ? { testMode: mode, testNames: fallbackNames } : { testMode: mode };
}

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
    this._activeRunErrorRejecter = null;
    this._activeRunUnfinishedLeaves = null;
    this._activeRunMode = null;
    this._activeRunLastActivityAt = 0;
    this._activeRunSawTestEvent = false;
    this._hasLiveUnityTree = false;
    this._lastBridgeStatus = this._bridge.getStatus();
    this._discoveryInFlight = null;
    this._discoveryQueued = false;
    this._pendingDiscoveryAfterRun = false;
    this._pendingOfflineRebuildAfterRun = false;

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
    this._onConnChanged = ({ status, statusChanged }) => {
      const prevStatus = this._lastBridgeStatus;
      this._lastBridgeStatus = status;
      const didTransition =
        typeof statusChanged === 'boolean' ? statusChanged : status !== prevStatus;

      if (status === 'reloading' && this._activeVsTestRun) {
        this._activeRunLastActivityAt = Date.now();
      }

      if (!didTransition) {
        return;
      }

      if (status === 'connected') {
        if (this._activeVsTestRun) {
          // Never wipe & replace TestController items mid-run (e.g. PlayMode Domain Reload reconnect);
          // defer tree refresh until the active TestRun completes.
          this._activeRunLastActivityAt = Date.now();
          this._pendingDiscoveryAfterRun = true;
        } else {
          this.discoverAllTests(false);
        }
      }
    };

    this._onTestsInvalidated = () => {
      if (this._activeVsTestRun) {
        this._pendingDiscoveryAfterRun = true;
        return;
      }
      this.discoverAllTests(false);
    };

    this._onBridgeLog = () => {
      if (this._activeVsTestRun) {
        this._activeRunLastActivityAt = Date.now();
      }
    };

    this._onTestRunStarted = () => {
      if (this._activeVsTestRun) {
        this._activeRunLastActivityAt = Date.now();
        this._activeRunSawTestEvent = true;
      }
    };

    this._onTestStarted = (data) => {
      if (!this._activeVsTestRun || !data || !data.fullName) return;
      this._activeRunLastActivityAt = Date.now();
      this._activeRunSawTestEvent = true;
      const item = this._findLeafItem(
        data.testMode || this._activeRunMode || 'EditMode',
        data.fullName
      );
      if (item) {
        this._activeVsTestRun.started(item);
      }
    };

    this._onTestFinished = (data) => {
      if (!this._activeVsTestRun || !data || !data.fullName) return;
      this._activeRunLastActivityAt = Date.now();
      this._activeRunSawTestEvent = true;
      const run = this._activeVsTestRun;
      const mode = data.testMode || this._activeRunMode || 'EditMode';
      const item = this._findLeafItem(mode, data.fullName);

      if (data.output) {
        let outStr = String(data.output);
        if (outStr.length > MAX_TEST_OUTPUT_CHARS) {
          outStr =
            outStr.slice(0, MAX_TEST_OUTPUT_CHARS) +
            `\n... [truncated ${outStr.length - MAX_TEST_OUTPUT_CHARS} chars]`;
        }
        run.appendOutput(
          outStr.replace(/\r?\n/g, '\r\n') + '\r\n',
          undefined,
          item || undefined
        );
      }

      if (!item) return;

      if (this._activeRunUnfinishedLeaves) {
        this._activeRunUnfinishedLeaves.delete(item);
      }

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
      this._activeRunLastActivityAt = Date.now();
      if (this._activeVsTestRun && data) {
        const summary = `\r\n[Unity ${data.testMode || this._activeRunMode || ''} Tests] Passed: ${data.passed ?? 0}, Failed: ${data.failed ?? 0}, Skipped: ${data.skipped ?? 0} (${data.durationMs ?? 0} ms)\r\n`;
        this._activeVsTestRun.appendOutput(summary);
      }
      if (this._activeRunDoneResolver) {
        const resolve = this._activeRunDoneResolver;
        this._activeRunDoneResolver = null;
        this._activeRunErrorRejecter = null;
        resolve();
      }
    };

    this._bridge.on('connectionChanged', this._onConnChanged);
    this._bridge.on('testsInvalidated', this._onTestsInvalidated);
    this._bridge.on('log', this._onBridgeLog);
    this._bridge.on('testRunStarted', this._onTestRunStarted);
    this._bridge.on('testStarted', this._onTestStarted);
    this._bridge.on('testFinished', this._onTestFinished);
    this._bridge.on('testRunFinished', this._onTestRunFinished);

    this._asmSub = this._asmdefIndex.onDidChange(() => {
      if (!this._bridge.isConnected() || !this._hasLiveUnityTree) {
        if (this._activeVsTestRun) {
          this._pendingOfflineRebuildAfterRun = true;
          return;
        }
        this.rebuildOfflineTests();
      }
    });
  }

  _findLeafItem(testMode, fullName) {
    const exact = this._leafItemsByKey.get(`${testMode}::${fullName}`);
    if (exact) return exact;
    // Fallback for parameterized NUnit test cases e.g. `Ns.Fixture.MyTest(42)` -> `Ns.Fixture.MyTest`
    const stripped = String(fullName).replace(/\(.*\)$/, '');
    const strippedMatch = this._leafItemsByKey.get(`${testMode}::${stripped}`);
    if (strippedMatch) return strippedMatch;

    // Cross-mode fallback in case Unity resumed after a PlayMode Domain Reload with default mode metadata
    if (this._activeRunMode && this._activeRunMode !== testMode) {
      return (
        this._leafItemsByKey.get(`${this._activeRunMode}::${fullName}`) ||
        this._leafItemsByKey.get(`${this._activeRunMode}::${stripped}`) ||
        null
      );
    }
    return null;
  }

  async discoverAllTests(manualTrigger = false) {
    if (this._activeVsTestRun && !manualTrigger) {
      this._pendingDiscoveryAfterRun = true;
      return;
    }

    if (this._discoveryInFlight) {
      if (!manualTrigger) {
        this._discoveryQueued = true;
        return this._discoveryInFlight;
      }
      await this._discoveryInFlight.catch(() => {});
    }

    const runDiscovery = async () => {
      const sourceIndex = await indexWorkspaceTestSourcesAsync(this._asmdefIndex);

      if (this._activeVsTestRun && !manualTrigger) {
        this._pendingDiscoveryAfterRun = true;
        return;
      }

      if (this._bridge.isConnected()) {
        try {
          const res = await this._bridge.discoverTests();
          if (this._activeVsTestRun && !manualTrigger) {
            this._pendingDiscoveryAfterRun = true;
            return;
          }
          if (res && res.available) {
            await this._populateFromUnityTrees(res.editMode, res.playMode, sourceIndex);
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

      if (!this._activeVsTestRun) {
        await this._populateFromOfflineScan(sourceIndex);
      }
    };

    this._discoveryInFlight = runDiscovery().finally(() => {
      this._discoveryInFlight = null;
      if (this._discoveryQueued && !this._activeVsTestRun) {
        this._discoveryQueued = false;
        this.discoverAllTests(false);
      }
    });

    return this._discoveryInFlight;
  }

  async rebuildOfflineTests() {
    if (this._activeVsTestRun) {
      this._pendingOfflineRebuildAfterRun = true;
      return;
    }
    const sourceIndex = await indexWorkspaceTestSourcesAsync(this._asmdefIndex);
    if (!this._activeVsTestRun) {
      await this._populateFromOfflineScan(sourceIndex);
    }
  }

  async _populateFromOfflineScan(sourceIndex) {
    this._hasLiveUnityTree = false;
    const nextLeafMap = new Map();

    const editRoot = this._controller.createTestItem('mode:EditMode', 'EditMode Tests');
    const playRoot = this._controller.createTestItem('mode:PlayMode', 'PlayMode Tests');
    this._itemMeta.set(editRoot, { kind: 'modeRoot', testMode: 'EditMode' });
    this._itemMeta.set(playRoot, { kind: 'modeRoot', testMode: 'PlayMode' });

    let createdItems = 0;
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
          nextLeafMap.set(`${entry.testMode}::${m.fullName}`, mItem);
          fixItem.children.add(mItem);
          createdItems++;
        }

        asmItem.children.add(fixItem);
        if (createdItems >= 400) {
          createdItems = 0;
          await yieldToEventLoop();
        }
      }

      modeRoot.children.add(asmItem);
    }

    const roots = [];
    if (editRoot.children.size > 0) roots.push(editRoot);
    if (playRoot.children.size > 0) roots.push(playRoot);

    this._leafItemsByKey = nextLeafMap;
    this._controller.items.replace(roots);
  }

  async _populateFromUnityTrees(editModeTree, playModeTree, sourceIndex) {
    const nextLeafMap = new Map();
    const yieldState = { count: 0 };

    const roots = [];
    for (const [mode, tree] of [
      ['EditMode', editModeTree],
      ['PlayMode', playModeTree]
    ]) {
      if (!tree || !Array.isArray(tree.children) || tree.children.length === 0) continue;
      const modeRoot = this._controller.createTestItem(`mode:${mode}`, `${mode} Tests`);
      this._itemMeta.set(modeRoot, { kind: 'modeRoot', testMode: mode });

      for (const child of tree.children) {
        const built = await this._buildItemFromUnityAdaptor(
          child,
          mode,
          sourceIndex,
          null,
          nextLeafMap,
          yieldState
        );
        if (built) modeRoot.children.add(built);
      }

      if (modeRoot.children.size > 0) {
        roots.push(modeRoot);
      }
    }

    this._leafItemsByKey = nextLeafMap;
    this._controller.items.replace(roots);
  }

  async _buildItemFromUnityAdaptor(
    node,
    testMode,
    sourceIndex,
    inheritedAsmName,
    targetLeafMap,
    yieldState
  ) {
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
      targetLeafMap.set(`${testMode}::${node.fullName}`, item);
    }

    yieldState.count++;
    if (yieldState.count >= 400) {
      yieldState.count = 0;
      await yieldToEventLoop();
    }

    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        const builtChild = await this._buildItemFromUnityAdaptor(
          child,
          testMode,
          sourceIndex,
          asmName,
          targetLeafMap,
          yieldState
        );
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

  _getRunTimeoutMs() {
    try {
      const cfg = vscode && vscode.workspace ? vscode.workspace.getConfiguration('monocle') : null;
      const mins = cfg ? Number(cfg.get('tests.runTimeoutMinutes', DEFAULT_RUN_TIMEOUT_MINUTES)) : DEFAULT_RUN_TIMEOUT_MINUTES;
      if (Number.isFinite(mins) && mins >= 1) {
        return Math.round(mins * 60 * 1000);
      }
    } catch {
      // Fallback below
    }
    return DEFAULT_RUN_TIMEOUT_MINUTES * 60 * 1000;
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
    this._bridge.setTestRunActive(true);
    const maxRunDurationMs = this._getRunTimeoutMs();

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

      let enqueuedCount = 0;
      for (const target of rootsToRun) {
        const leaves = [];
        this._collectLeafTestItems(target, excluded, leaves);
        for (const leaf of leaves) {
          run.enqueued(leaf.item);
          leavesByMode.get(leaf.meta.testMode).push(leaf);
          enqueuedCount++;
          if (enqueuedCount % ENQUEUE_YIELD_BATCH_SIZE === 0) {
            await yieldToEventLoop();
          }
        }
      }

      for (const mode of ['EditMode', 'PlayMode']) {
        if (cancellationToken.isCancellationRequested) break;
        const modeLeaves = leavesByMode.get(mode) || [];
        if (modeLeaves.length === 0) continue;

        const unfinishedLeaves = new Set(modeLeaves.map((l) => l.item));
        this._activeRunUnfinishedLeaves = unfinishedLeaves;
        this._activeRunMode = mode;
        const modeRunStartedAt = Date.now();
        this._activeRunLastActivityAt = modeRunStartedAt;
        this._activeRunSawTestEvent = false;

        const filterPayload = buildUnityTestFilter(
          mode,
          rootsToRun,
          excluded,
          this._itemMeta,
          modeLeaves
        );

        let offlineSince = null;
        let idleNotRunningPolls = 0;

        const finishedPromise = new Promise((resolve, reject) => {
          this._activeRunDoneResolver = resolve;
          this._activeRunErrorRejecter = reject;
        });

        const heartbeatTimer = setInterval(async () => {
          if (!this._activeRunDoneResolver) return;

          const now = Date.now();
          if (now - modeRunStartedAt > maxRunDurationMs) {
            const rej = this._activeRunErrorRejecter;
            this._activeRunDoneResolver = null;
            this._activeRunErrorRejecter = null;
            if (rej) {
              rej(
                new Error(
                  `Unity ${mode} test run exceeded safety ceiling (${Math.round(maxRunDurationMs / 60000)} min). Increase 'monocle.tests.runTimeoutMinutes' if needed.`
                )
              );
            }
            return;
          }

          const status = this._bridge.getStatus();
          if (status === 'reloading' || status === 'connecting') {
            // PlayMode / EnterPlayMode Domain Reload in progress — wait for reconnect
            offlineSince = null;
            idleNotRunningPolls = 0;
            this._activeRunLastActivityAt = now;
            return;
          }

          if (status === 'offline') {
            if (offlineSince === null) {
              offlineSince = now;
            } else if (now - offlineSince >= DISCONNECT_GRACE_MS) {
              const rej = this._activeRunErrorRejecter;
              this._activeRunDoneResolver = null;
              this._activeRunErrorRejecter = null;
              if (rej) {
                rej(new Error('Unity Editor disconnected before completing the test run.'));
              }
            }
            return;
          }

          offlineSince = null;

          // Out-of-band socket heartbeat: MonocleBridgeServer answers `ping` directly on its
          // background socket thread even when Unity's main thread is blocked for minutes inside a
          // synchronous EditMode `[Test]`.
          try {
            const pingState = await this._bridge.ping(5000);
            if (!this._activeRunDoneResolver) return;
            this._activeRunLastActivityAt = Date.now();

            if (
              pingState &&
              pingState.isRunningTests === false &&
              (this._activeRunSawTestEvent || Date.now() - modeRunStartedAt > 15000)
            ) {
              idleNotRunningPolls++;
              if (idleNotRunningPolls >= 2) {
                // Unity finished or aborted the test job across a Domain Reload without emitting testRunFinished
                const res = this._activeRunDoneResolver;
                this._activeRunDoneResolver = null;
                this._activeRunErrorRejecter = null;
                if (res) res();
              }
            } else {
              idleNotRunningPolls = 0;
            }
          } catch {
            if (
              this._activeRunDoneResolver &&
              Date.now() - this._activeRunLastActivityAt >= UNRESPONSIVE_SILENCE_MS
            ) {
              const rej = this._activeRunErrorRejecter;
              this._activeRunDoneResolver = null;
              this._activeRunErrorRejecter = null;
              if (rej) {
                rej(new Error('Lost connection to Unity Editor during test execution.'));
              }
            }
          }
        }, HEARTBEAT_INTERVAL_MS);

        const cancelSub = cancellationToken.onCancellationRequested(() => {
          if (this._activeRunDoneResolver) {
            const res = this._activeRunDoneResolver;
            this._activeRunDoneResolver = null;
            this._activeRunErrorRejecter = null;
            res();
          }
        });

        try {
          await this._bridge.runTests(filterPayload);
          await finishedPromise;
        } catch (err) {
          run.appendOutput(`\r\n[Monocle] Failed to run ${mode} tests: ${err.message}\r\n`);
          // Only mark remaining unfinished leaves as errored so already-passed/failed tests keep their results
          for (const item of unfinishedLeaves) {
            run.errored(item, new vscode.TestMessage(err.message));
          }
        } finally {
          clearInterval(heartbeatTimer);
          cancelSub.dispose();
          this._activeRunUnfinishedLeaves = null;
          this._activeRunMode = null;
        }
      }
    } finally {
      this._activeRunDoneResolver = null;
      this._activeRunErrorRejecter = null;
      this._activeRunUnfinishedLeaves = null;
      this._activeRunMode = null;
      this._activeVsTestRun = null;
      this._bridge.setTestRunActive(false);
      run.end();

      if (this._pendingDiscoveryAfterRun) {
        this._pendingDiscoveryAfterRun = false;
        this._pendingOfflineRebuildAfterRun = false;
        this.discoverAllTests(false);
      } else if (this._pendingOfflineRebuildAfterRun) {
        this._pendingOfflineRebuildAfterRun = false;
        this.rebuildOfflineTests();
      }
    }
  }

  dispose() {
    this._bridge.removeListener('connectionChanged', this._onConnChanged);
    this._bridge.removeListener('testsInvalidated', this._onTestsInvalidated);
    this._bridge.removeListener('log', this._onBridgeLog);
    this._bridge.removeListener('testRunStarted', this._onTestRunStarted);
    this._bridge.removeListener('testStarted', this._onTestStarted);
    this._bridge.removeListener('testFinished', this._onTestFinished);
    this._bridge.removeListener('testRunFinished', this._onTestRunFinished);
    if (this._asmSub) this._asmSub.dispose();
    this._controller.dispose();
  }
}

module.exports = {
  UnityTestController,
  resolvePreferredUnityDebugConfigurations,
  buildUnityTestFilter
};
