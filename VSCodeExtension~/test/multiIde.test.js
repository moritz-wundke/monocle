'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  resolvePreferredUnityDebugConfigurations,
  buildUnityTestFilter
} = require('../src/testing/unityTestController');
const {
  indexWorkspaceTestSources,
  indexWorkspaceTestSourcesAsync
} = require('../src/testing/testSourceLocator');
const { UnityBridgeClient } = require('../src/bridge/unityBridgeClient');
const { UnityConsoleViewProvider } = require('../src/console/unityConsoleView');
const { AsmdefIndex } = require('../src/asmdef/asmdefIndex');
const vm = require('node:vm');
const {
  upsertZedContextServersFile,
  syncMcpConfigurationFiles
} = require('../src/agent/agentSync');
const { MonocleMcpRuntime } = require('../src/agent/mcpTools');
const {
  discoverPackageSamples,
  copySampleToAssetsOnDisk
} = require('../src/upmLifecycleActions');

function createTempUnityProject(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'monocle-multi-ide-'));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  fs.mkdirSync(path.join(dir, 'Assets'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'Packages'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'ProjectSettings'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'ProjectSettings', 'ProjectVersion.txt'),
    'm_EditorVersion: 6000.0.40f1\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(dir, 'Packages', 'manifest.json'),
    JSON.stringify({ dependencies: { 'com.example.demo': '1.4.2' } }, null, 2) + '\n',
    'utf8'
  );
  return dir;
}

test('resolvePreferredUnityDebugConfigurations prioritizes Open VSX "unity" on RSCode / DotRush and "vstuc" on VS Code', () => {
  const rscodeOrder = resolvePreferredUnityDebugConfigurations({
    workspaceConfigurations: [],
    installedExtensionIds: ['nromanov.dotrush', 'moritzwundke.monocle-vscode'],
    appName: 'RSCode'
  });
  assert.equal(rscodeOrder[0].type, 'unity');
  assert.equal(rscodeOrder[1].type, 'vstuc');

  const vscodeOrder = resolvePreferredUnityDebugConfigurations({
    workspaceConfigurations: [],
    installedExtensionIds: ['visualstudiotoolsforunity.vstuc', 'ms-dotnettools.csdevkit'],
    appName: 'Visual Studio Code'
  });
  assert.equal(vscodeOrder[0].type, 'vstuc');
  assert.equal(vscodeOrder[1].type, 'unity');

  const explicitWorkspaceOrder = resolvePreferredUnityDebugConfigurations({
    workspaceConfigurations: [
      { name: 'Custom RSCode Unity Attach', type: 'unity', request: 'attach', port: 56000 }
    ],
    installedExtensionIds: ['visualstudiotoolsforunity.vstuc'],
    appName: 'Visual Studio Code'
  });
  assert.equal(explicitWorkspaceOrder[0].name, 'Custom RSCode Unity Attach');
  assert.equal(explicitWorkspaceOrder[0].type, 'unity');
  assert.equal(explicitWorkspaceOrder.length, 2);
});

test('syncMcpConfigurationFiles and upsertZedContextServersFile preserve Zed settings and wire RSCode / Zed MCP', (t) => {
  const root = createTempUnityProject(t);
  const zedDir = path.join(root, '.zed');
  fs.mkdirSync(zedDir, { recursive: true });
  const zedSettingsPath = path.join(zedDir, 'settings.json');

  fs.writeFileSync(
    zedSettingsPath,
    JSON.stringify(
      {
        theme: 'Ayu Dark',
        file_scan_exclusions: ['**/*.meta'],
        context_servers: {
          'user-custom-mcp': { command: 'npx', args: ['custom-mcp'] }
        }
      },
      null,
      2
    ) + '\n',
    'utf8'
  );

  const wiredForZed = syncMcpConfigurationFiles(root, {
    includeUnityCliMcp: true,
    appName: 'Zed'
  });
  assert.ok(wiredForZed.includes('.zed/settings.json'));

  const parsedWithCli = JSON.parse(fs.readFileSync(zedSettingsPath, 'utf8'));
  assert.equal(parsedWithCli.theme, 'Ayu Dark');
  assert.deepEqual(parsedWithCli.context_servers['user-custom-mcp'], {
    command: 'npx',
    args: ['custom-mcp']
  });
  assert.deepEqual(parsedWithCli.context_servers['monocle-unity'], {
    command: 'node',
    args: ['Library/Monocle/mcp/monocle-mcp.js']
  });
  assert.ok(parsedWithCli.context_servers['unity-cli']);

  // Toggling includeUnityCliMcp off removes Monocle-managed unity-cli while keeping user-custom-mcp & monocle-unity
  upsertZedContextServersFile(zedSettingsPath, false);
  const parsedWithoutCli = JSON.parse(fs.readFileSync(zedSettingsPath, 'utf8'));
  assert.equal(parsedWithoutCli.context_servers['unity-cli'], undefined);
  assert.ok(parsedWithoutCli.context_servers['monocle-unity']);
  assert.ok(parsedWithoutCli.context_servers['user-custom-mcp']);

  // RSCode appName wires .vscode/mcp.json automatically
  const wiredForRscode = syncMcpConfigurationFiles(root, {
    includeUnityCliMcp: false,
    appName: 'RSCode'
  });
  assert.ok(wiredForRscode.includes('.vscode/mcp.json'));
});

test('unity_manage_upm_packages supports full embedPackageId -> unembedPackageId round-trip for headless/Zed workflows', async (t) => {
  const root = createTempUnityProject(t);

  // Create a cached read-only package in Library/PackageCache
  const cachePkgDir = path.join(root, 'Library', 'PackageCache', 'com.example.demo@1.4.2');
  fs.mkdirSync(cachePkgDir, { recursive: true });
  fs.writeFileSync(
    path.join(cachePkgDir, 'package.json'),
    JSON.stringify({ name: 'com.example.demo', displayName: 'Example Demo', version: '1.4.2' }, null, 2) + '\n',
    'utf8'
  );
  fs.writeFileSync(path.join(cachePkgDir, 'Demo.cs'), 'public class Demo {}\n', 'utf8');

  // Seed Library/Monocle/upm-packages.json pointing to the cached package
  const monocleLibDir = path.join(root, 'Library', 'Monocle');
  fs.mkdirSync(monocleLibDir, { recursive: true });
  fs.writeFileSync(
    path.join(monocleLibDir, 'upm-packages.json'),
    JSON.stringify(
      {
        schemaVersion: 2,
        projectName: 'TempGame',
        projectRoot: root,
        unityVersion: '6000.0.40f1',
        solutionFile: 'TempGame.slnx',
        packages: [
          {
            name: 'com.example.demo',
            displayName: 'Example Demo',
            version: '1.4.2',
            source: 'Registry',
            resolvedPath: cachePkgDir,
            isDirectDependency: true,
            isReadOnly: true,
            isModule: false,
            dependencies: [],
            assemblies: []
          }
        ],
        assemblies: []
      },
      null,
      2
    ) + '\n',
    'utf8'
  );

  const runtime = new MonocleMcpRuntime({ projectRoot: root });
  try {
    // 1. Embed read-only package into Packages/com.example.demo
    const embedRes = await runtime.callTool('unity_manage_upm_packages', {
      embedPackageId: 'com.example.demo'
    });
    const embeddedDir = path.join(root, 'Packages', 'com.example.demo');
    assert.equal(embedRes.ok, true);
    assert.equal(embedRes.embeddedPath, embeddedDir);
    assert.equal(fs.existsSync(path.join(embeddedDir, 'Demo.cs')), true);

    // 2. Un-embed Packages/com.example.demo back to managed version 1.4.2 in manifest.json
    const unembedRes = await runtime.callTool('unity_manage_upm_packages', {
      unembedPackageId: 'com.example.demo'
    });
    assert.equal(unembedRes.ok, true);
    assert.equal(fs.existsSync(embeddedDir), false);
    assert.equal(unembedRes.unembedded.packageId, 'com.example.demo');
    assert.equal(unembedRes.unembedded.restoredSpec, '1.4.2');

    const manifestAfter = JSON.parse(
      fs.readFileSync(path.join(root, 'Packages', 'manifest.json'), 'utf8')
    );
    assert.equal(manifestAfter.dependencies['com.example.demo'], '1.4.2');
  } finally {
    runtime.dispose();
  }
});

test('Monocle package.json ships importable Custom IDE Plugin — Neovim sample in Samples~/NeovimIdePlugin', (t) => {
  const repoRoot = path.resolve(__dirname, '..', '..');
  const pkgJson = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));

  const samples = discoverPackageSamples({
    name: pkgJson.name,
    displayName: pkgJson.displayName,
    version: pkgJson.version,
    resolvedPath: repoRoot
  });

  const neovimSample = samples.find((s) => s.folderName === 'NeovimIdePlugin');
  assert.ok(neovimSample, 'Expected Samples~/NeovimIdePlugin to be discoverable via package.json samples');
  assert.match(neovimSample.displayName, /Neovim/i);

  const destProject = createTempUnityProject(t);
  const importedDir = copySampleToAssetsOnDisk(
    destProject,
    { name: pkgJson.name, displayName: pkgJson.displayName, version: pkgJson.version },
    neovimSample,
    true
  );

  assert.equal(
    fs.existsSync(path.join(importedDir, 'Editor', 'MoritzWundke.Monocle.Samples.Ide.Neovim.asmdef')),
    true
  );
  assert.equal(
    fs.existsSync(path.join(importedDir, 'Editor', 'NeovimIdeBackend.cs')),
    true
  );
});

test('buildUnityTestFilter emits compact O(1) mode/assembly/suite filters instead of expanding thousands of leaf testNames', () => {
  const makeNode = (id, children = []) => ({
    id,
    children: {
      size: children.length,
      forEach: (cb) => children.forEach(cb)
    }
  });

  const itemMeta = new WeakMap();
  const t1 = makeNode('t1');
  const t2 = makeNode('t2');
  const t3 = makeNode('t3');
  itemMeta.set(t1, { kind: 'test', testMode: 'EditMode', fullName: 'Game.Combat.DamageSuite.Hit', assemblyName: 'Game.Combat.Tests' });
  itemMeta.set(t2, { kind: 'test', testMode: 'EditMode', fullName: 'Game.Combat.DamageSuite.Crit', assemblyName: 'Game.Combat.Tests' });
  itemMeta.set(t3, { kind: 'test', testMode: 'EditMode', fullName: 'Game.AI.PathSuite.Route', assemblyName: 'Game.AI.Tests' });

  const damageSuite = makeNode('suite1', [t1, t2]);
  const pathSuite = makeNode('suite2', [t3]);
  itemMeta.set(damageSuite, { kind: 'suite', testMode: 'EditMode', fullName: 'Game.Combat.DamageSuite', assemblyName: 'Game.Combat.Tests' });
  itemMeta.set(pathSuite, { kind: 'suite', testMode: 'EditMode', fullName: 'Game.AI.PathSuite', assemblyName: 'Game.AI.Tests' });

  const combatAsm = makeNode('asm1', [damageSuite]);
  const aiAsm = makeNode('asm2', [pathSuite]);
  itemMeta.set(combatAsm, { kind: 'assembly', testMode: 'EditMode', assemblyName: 'Game.Combat.Tests' });
  itemMeta.set(aiAsm, { kind: 'assembly', testMode: 'EditMode', assemblyName: 'Game.AI.Tests' });

  const editRoot = makeNode('mode:EditMode', [combatAsm, aiAsm]);
  itemMeta.set(editRoot, { kind: 'modeRoot', testMode: 'EditMode' });

  // 1. Whole mode root with no exclusions -> O(1) { testMode }
  assert.deepEqual(buildUnityTestFilter('EditMode', [editRoot], new Set(), itemMeta), {
    testMode: 'EditMode'
  });

  // 2. Whole assembly -> O(1) { testMode, assemblyNames }
  assert.deepEqual(buildUnityTestFilter('EditMode', [combatAsm], new Set(), itemMeta), {
    testMode: 'EditMode',
    assemblyNames: ['Game.Combat.Tests']
  });

  // 3. Whole fixture suite -> O(1) { testMode, groupNames }
  assert.deepEqual(buildUnityTestFilter('EditMode', [damageSuite], new Set(), itemMeta), {
    testMode: 'EditMode',
    groupNames: ['^Game\\.Combat\\.DamageSuite(\\.|\\+|\\(|$)']
  });

  // 4. Individual leaf test -> exact { testMode, testNames }
  assert.deepEqual(buildUnityTestFilter('EditMode', [t1], new Set(), itemMeta), {
    testMode: 'EditMode',
    testNames: ['Game.Combat.DamageSuite.Hit']
  });

  // 5. Whole mode with t2 excluded -> excludes Crit while keeping Hit + whole AI suite in one groupNames OR-filter
  const withExclusion = buildUnityTestFilter('EditMode', [editRoot], new Set([t2]), itemMeta);
  assert.equal(withExclusion.testMode, 'EditMode');
  assert.deepEqual(withExclusion.groupNames, [
    '^Game\\.Combat\\.DamageSuite\\.Hit(\\(.*\\))?$',
    '^Game\\.AI\\.PathSuite(\\.|\\+|\\(|$)'
  ]);
});

test('indexWorkspaceTestSourcesAsync indexes multi-file assemblies non-blockingly and UnityBridgeClient suppresses mid-test refreshes', async (t) => {
  const root = createTempUnityProject(t);
  const testsDir = path.join(root, 'Assets', 'Tests');
  fs.mkdirSync(testsDir, { recursive: true });
  fs.writeFileSync(
    path.join(testsDir, 'Game.Tests.asmdef'),
    JSON.stringify({
      name: 'Game.Tests',
      includePlatforms: ['Editor'],
      optionalUnityReferences: ['TestAssemblies']
    }, null, 2) + '\n',
    'utf8'
  );
  for (let i = 0; i < 45; i++) {
    fs.writeFileSync(
      path.join(testsDir, `LongSuite${i}.cs`),
      `using NUnit.Framework;\nnamespace Game.Tests {\n  public class LongSuite${i} {\n    [Test]\n    public void RunsLongStep_${i}() {}\n  }\n}\n`,
      'utf8'
    );
  }

  const asmIdx = new AsmdefIndex();
  asmIdx.rebuild(root, { packages: [] });

  const syncRes = indexWorkspaceTestSources(asmIdx);
  const asyncRes = await indexWorkspaceTestSourcesAsync(asmIdx);
  assert.equal(asyncRes.assembliesWithTests.length, 1);
  assert.equal(asyncRes.assembliesWithTests[0].fixtures.length, 45);
  assert.equal(syncRes.assembliesWithTests[0].fixtures.length, 45);
  assert.ok(asyncRes.locateMethod('Game.Tests.LongSuite42', 'RunsLongStep_42'));

  // Verify UnityBridgeClient statusChanged transition flag & auto-refresh suppression during test runs
  const bridge = new UnityBridgeClient();
  t.after(() => bridge.dispose());

  const events = [];
  bridge.on('connectionChanged', (ev) => events.push(ev));
  bridge._setStatus('connected');
  bridge._updateUnityState({ isPlaying: true });
  assert.equal(events.length, 2);
  assert.equal(events[0].statusChanged, true);
  assert.equal(events[1].statusChanged, false);

  let refreshCalled = 0;
  bridge.refreshAssets = async () => {
    refreshCalled++;
  };
  bridge.setTestRunActive(true);
  assert.equal(bridge.isTestRunActive(), true);
  bridge.scheduleAutoRefresh({ allowDuringPlayMode: true, delayMs: 10 });
  await new Promise((r) => setTimeout(r, 35));
  assert.equal(refreshCalled, 0);

  // Verify UnityConsoleViewProvider webview inline <script> parses with zero syntax/escaping errors
  const consoleProvider = new UnityConsoleViewProvider(
    { workspaceState: { get: (_k, def) => def, update: async () => {} } },
    bridge,
    () => root,
    () => new Map()
  );
  t.after(() => consoleProvider.dispose());
  const html = consoleProvider._buildHtml({}, 'testnonce');
  const scriptMatch = /<script[^>]*>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(scriptMatch && scriptMatch[1]);
  assert.doesNotThrow(() => new vm.Script(scriptMatch[1]));
});

test('VSCodeExtension manifest bundles valid PNG extension icon for RSCode and offline VSIX installs', () => {
  const extRoot = path.resolve(__dirname, '..');
  const pkg = JSON.parse(fs.readFileSync(path.join(extRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.icon, 'icon.png');

  const iconPath = path.join(extRoot, pkg.icon);
  assert.ok(fs.existsSync(iconPath), 'Expected bundled icon.png inside VSCodeExtension~');

  const buf = fs.readFileSync(iconPath);
  assert.ok(buf.length > 24, 'Expected non-empty PNG icon');
  assert.deepEqual(
    [...buf.subarray(0, 8)],
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    'Expected standard PNG signature'
  );
  assert.equal(buf.subarray(12, 16).toString('ascii'), 'IHDR');
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  assert.ok(width >= 128 && height >= 128, `Expected >=128x128 icon, got ${width}x${height}`);
  assert.equal(width, height, 'Expected square extension icon');
});

test('GitBridge includes editable UPM Git repositories without remotes by default across IDEs and honors explicit opt-out', async (t) => {
  const extRoot = path.resolve(__dirname, '..');
  const pkg = JSON.parse(fs.readFileSync(path.join(extRoot, 'package.json'), 'utf8'));
  const schema = JSON.parse(
    fs.readFileSync(path.join(extRoot, 'schemas', 'monocle-config.schema.json'), 'utf8')
  );

  assert.equal(
    pkg.contributes.configuration.properties['monocle.registerGitRepositoriesWithoutRemotes'].default,
    true
  );
  assert.equal(schema.properties.registerGitRepositoriesWithoutRemotes.default, true);

  const Module = require('node:module');
  const origLoad = Module._load;
  const gitBridgePath = require.resolve('../src/gitBridge');
  delete require.cache[gitBridgePath];

  const executedCommands = [];
  const openedRepoPaths = [];
  const liveRepos = [];
  let configValues = {};

  class StubEventEmitter {
    constructor() {
      this._listeners = [];
      this.event = (fn) => {
        this._listeners.push(fn);
        return { dispose: () => {} };
      };
    }
    fire(val) {
      for (const fn of this._listeners) fn(val);
    }
    dispose() {
      this._listeners = [];
    }
  }

  const stubGitApi = {
    state: 'initialized',
    git: { path: 'git' },
    repositories: liveRepos,
    onDidOpenRepository: () => ({ dispose: () => {} }),
    onDidCloseRepository: () => ({ dispose: () => {} }),
    onDidChangeState: () => ({ dispose: () => {} }),
    openRepository: async (uri) => {
      openedRepoPaths.push(uri.fsPath);
      const repoObj = {
        rootUri: uri,
        state: {
          HEAD: { name: 'main' },
          remotes: [],
          workingTreeChanges: [],
          indexChanges: [],
          mergeChanges: [],
          onDidChange: () => ({ dispose: () => {} })
        }
      };
      liveRepos.push(repoObj);
      return repoObj;
    }
  };

  const vscodeStub = {
    EventEmitter: StubEventEmitter,
    Uri: { file: (fsPath) => ({ scheme: 'file', fsPath }) },
    extensions: {
      getExtension: (id) =>
        id === 'vscode.git'
          ? { isActive: true, exports: { getAPI: () => stubGitApi } }
          : undefined
    },
    workspace: {
      getConfiguration: () => ({
        inspect: (key) => ({
          key: `monocle.${key}`,
          defaultValue: key === 'registerGitRepositoriesWithoutRemotes' ? true : true,
          globalValue: configValues[key],
          workspaceValue: undefined,
          workspaceFolderValue: undefined
        }),
        get: (key, defVal) => (configValues[key] !== undefined ? configValues[key] : defVal)
      })
    },
    commands: {
      executeCommand: async (cmd, ...args) => {
        executedCommands.push({ cmd, args });
      }
    },
    window: {
      showInformationMessage: () => {},
      showWarningMessage: () => {},
      showErrorMessage: () => {}
    }
  };

  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'vscode') return vscodeStub;
    return origLoad.call(this, request, parent, isMain);
  };
  t.after(() => {
    Module._load = origLoad;
    delete require.cache[gitBridgePath];
  });

  const { GitBridge } = require('../src/gitBridge');
  const root = createTempUnityProject(t);
  const remotePkgRoot = path.join(root, 'Packages', 'com.studio.with-remote');
  const localOnlyPkgRoot = path.join(root, 'LocalOnlyPkg');
  fs.mkdirSync(remotePkgRoot, { recursive: true });
  fs.mkdirSync(localOnlyPkgRoot, { recursive: true });

  const bridge = new GitBridge();
  t.after(() => bridge.dispose());
  bridge._refreshAllCliStatuses = async () => {};
  bridge._verifyHasRemoteViaCli = async (repoRoot) => repoRoot === remotePkgRoot;

  await bridge.initialize();

  // 1. Default policy (no explicit user override, no false in Monocle.json) opens BOTH repos and never calls git.close
  await bridge.syncFromIndex({
    monocleConfig: { registerGitRepositories: true },
    gitRepositoryDetails: [
      { root: remotePkgRoot, hasRemote: true, isHostProjectRepo: false },
      { root: localOnlyPkgRoot, hasRemote: false, isHostProjectRepo: false }
    ]
  });

  assert.equal(openedRepoPaths.length, 2);
  assert.equal(
    executedCommands.filter((c) => c.cmd === 'git.close').length,
    0,
    'Remote-less editable UPM repository must not be closed by default'
  );

  // 2. Explicit opt-out in ProjectSettings/Monocle.json closes the remote-less repository while keeping remote-backed open
  await bridge.syncFromIndex({
    monocleConfig: {
      registerGitRepositories: true,
      registerGitRepositoriesWithoutRemotes: false
    },
    gitRepositoryDetails: [
      { root: remotePkgRoot, hasRemote: true, isHostProjectRepo: false },
      { root: localOnlyPkgRoot, hasRemote: false, isHostProjectRepo: false }
    ]
  });

  const closeCalls = executedCommands.filter((c) => c.cmd === 'git.close');
  assert.equal(closeCalls.length, 1);
  assert.equal(closeCalls[0].args[0].fsPath, path.resolve(localOnlyPkgRoot));
});

test('UnityBridgeClient preserves bridge.json and connects across Linux PID-isolated sandboxes and Flatpak IDEs', async (t) => {
  const net = require('node:net');
  const {
    UnityBridgeClient,
    evaluatePidNamespaceIsolation,
    setPidNamespaceIsolatedOverrideForTesting
  } = require('../src/bridge/unityBridgeClient');
  const { computeProjectRootHash } = require('../src/worktree/worktreeUtils');

  t.after(() => {
    setPidNamespaceIsolatedOverrideForTesting(null);
  });

  // 1. Pure PID/user-namespace detector checks
  assert.equal(
    evaluatePidNamespaceIsolation({
      platform: 'linux',
      hasFlatpakInfo: false,
      comm1: 'systemd',
      uidMap: '         0          0 4294967295'
    }),
    false
  );
  assert.equal(
    evaluatePidNamespaceIsolation({
      platform: 'darwin',
      hasFlatpakInfo: true,
      comm1: 'launchd',
      uidMap: '1000 1000 1'
    }),
    false
  );
  assert.equal(
    evaluatePidNamespaceIsolation({
      platform: 'linux',
      hasFlatpakInfo: true,
      comm1: 'systemd',
      uidMap: '         0          0 4294967295'
    }),
    true
  );
  assert.equal(
    evaluatePidNamespaceIsolation({
      platform: 'linux',
      hasFlatpakInfo: false,
      comm1: 'exe',
      uidMap: '      1000       1000          1'
    }),
    true
  );

  // 2. Inside a PID-isolated sandbox, an unreachable or invisible host PID must NEVER unlink host bridge.json,
  //    and a reachable loopback bridge must connect cleanly even when `meta.pid` is outside the sandbox namespace.
  const root = createTempUnityProject(t);
  const monocleDir = path.join(root, 'Library', 'Monocle');
  fs.mkdirSync(monocleDir, { recursive: true });
  const bridgePath = path.join(monocleDir, 'bridge.json');
  const rootHash = computeProjectRootHash(root);
  const unreachableHostPid = 99999993;

  const sessionToken = 'pid-namespace-bridge-token';
  const server = net.createServer((sock) => {
    sock.setEncoding('utf8');
    let buf = '';
    sock.on('data', (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        if (msg.type === 'hello' && msg.token === sessionToken) {
          sock.write(
            `${JSON.stringify({
              type: 'welcome',
              state: {
                unityVersion: '6000.6.7f1',
                projectRoot: root,
                projectRootHash: rootHash,
                isPlaying: false
              }
            })}\n`
          );
        }
      }
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const livePort = server.address().port;

  // (a) Isolated namespace + closed port -> stays offline WITHOUT deleting host bridge.json
  setPidNamespaceIsolatedOverrideForTesting(true);
  fs.writeFileSync(
    bridgePath,
    JSON.stringify(
      {
        schemaVersion: 2,
        protocolVersion: 1,
        status: 'listening',
        host: '127.0.0.1',
        port: 1,
        pid: unreachableHostPid,
        sessionToken,
        projectRoot: root,
        projectRootHash: rootHash
      },
      null,
      2
    ),
    'utf8'
  );

  const isolatedOfflineClient = new UnityBridgeClient({ pollIntervalMs: 5000 });
  t.after(() => isolatedOfflineClient.dispose());
  isolatedOfflineClient.setProjectRoot(root);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(isolatedOfflineClient.isConnected(), false);
  assert.equal(
    fs.existsSync(bridgePath),
    true,
    'PID-isolated sandbox client must never unlink host Library/Monocle/bridge.json'
  );

  // (b) Isolated namespace + live loopback port -> connects to host Unity despite invisible host PID
  fs.writeFileSync(
    bridgePath,
    JSON.stringify(
      {
        schemaVersion: 2,
        protocolVersion: 1,
        status: 'listening',
        host: '127.0.0.1',
        port: livePort,
        pid: unreachableHostPid,
        sessionToken,
        projectRoot: root,
        projectRootHash: rootHash
      },
      null,
      2
    ),
    'utf8'
  );

  const isolatedLiveClient = new UnityBridgeClient({ pollIntervalMs: 5000 });
  t.after(() => isolatedLiveClient.dispose());
  isolatedLiveClient.setProjectRoot(root);
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(
    isolatedLiveClient.isConnected(),
    true,
    'Flatpak / PID-isolated IDE sharing loopback networking must connect to host Unity bridge'
  );
  isolatedLiveClient.dispose();

  // (c) Non-isolated normal host + exited PID -> still cleans up stale bridge.json immediately
  setPidNamespaceIsolatedOverrideForTesting(false);
  const hostClient = new UnityBridgeClient({ pollIntervalMs: 5000 });
  t.after(() => hostClient.dispose());
  hostClient.setProjectRoot(root);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(hostClient.isConnected(), false);
  assert.equal(
    fs.existsSync(bridgePath),
    false,
    'Non-isolated host client must still unlink bridge.json when Unity PID has exited'
  );
});
