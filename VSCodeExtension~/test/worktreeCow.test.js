'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const {
  resolvePhysicalRealpath,
  canonicalizePathForHash,
  computeProjectRootHash,
  inspectGitWorktreeState
} = require('../src/worktree/worktreeUtils');
const {
  runWorktreeInit,
  rewriteRootPrefixesInText
} = require('../src/worktree/worktreeInit');
const {
  isWslBashPath,
  resolveGitBashOnWindows,
  discoverUwtScript,
  hasCrLfLineEndings,
  normalizeScriptLf,
  ensureGitAttributesShellLf,
  readProjectActiveBuildTarget,
  resolveUnityExecutableForLaunch,
  launchUnityEditorDetached,
  diagnoseWorktreesAndUwt,
  coordinateUwtSeedGolden,
  syncWorktreeAgentHooksOnDisk
} = require('../src/worktree/uwtManager');
const { computeWorktreeStatusSnapshot } = require('../src/worktree/worktreeStatusBar');
const { UnityBridgeClient } = require('../src/bridge/unityBridgeClient');
const { MonocleMcpRuntime } = require('../src/agent/mcpTools');
const {
  syncStyleGuideOnDisk,
  disableAndCleanStyleGuideOnDisk
} = require('../src/style/styleSync');
const { verifyProjectStyle } = require('../src/style/styleVerifier');

function makeTempDir(t, prefix = 'monocle-uwt-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function writeFile(root, relPath, content) {
  const full = path.join(root, ...relPath.split('/'));
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
  return full;
}

/**
 * Start a mock NDJSON `MonocleBridgeServer` on `127.0.0.1:0` to test live IPC fencing & graceful `uwt seed` shutdown.
 */
function startMockUnityBridgeServer({
  sessionToken,
  projectRoot,
  projectRootHash,
  omitWelcomeRootFields = false,
  eagerEventsOnWelcome = null,
  onPrepareShutdown
}) {
  const stats = {
    connections: 0,
    hellos: 0,
    pings: 0,
    otherRpcs: 0,
    shutdownCalls: 0
  };
  const sockets = new Set();

  const server = net.createServer((sock) => {
    stats.connections += 1;
    sockets.add(sock);
    sock.on('close', () => sockets.delete(sock));
    sock.setEncoding('utf8');
    let buf = '';

    const send = (obj) => {
      try {
        sock.write(`${JSON.stringify(obj)}\n`, 'utf8');
      } catch {
        // Ignore
      }
    };

    sock.on('data', (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        if (msg.type === 'hello') {
          stats.hellos += 1;
          if (msg.token !== sessionToken) {
            send({ type: 'error', error: 'Authentication failed.' });
            sock.destroy();
            return;
          }
          send({
            type: 'welcome',
            state: omitWelcomeRootFields
              ? {
                  unityVersion: '6000.0.41f1',
                  isPlaying: false,
                  isCompiling: false
                }
              : {
                  unityVersion: '6000.0.41f1',
                  projectRoot,
                  projectRootRealpath: resolvePhysicalRealpath(projectRoot),
                  projectRootHash,
                  isPlaying: false,
                  isCompiling: false
                }
          });
          if (Array.isArray(eagerEventsOnWelcome)) {
            for (const ev of eagerEventsOnWelcome) {
              send({ type: 'event', event: ev.event, data: ev.data });
            }
          }
          continue;
        }

        if (msg.method === 'ping' || msg.method === 'getState') {
          stats.pings += 1;
          send({
            id: msg.id,
            result: {
              unityVersion: '6000.0.41f1',
              projectRoot,
              projectRootRealpath: resolvePhysicalRealpath(projectRoot),
              projectRootHash,
              isPlaying: false
            }
          });
          continue;
        }

        if (msg.method === 'prepareForExternalShutdown') {
          stats.shutdownCalls += 1;
          const res = onPrepareShutdown
            ? onPrepareShutdown()
            : {
                ok: true,
                canceled: false,
                pid: process.pid,
                editorPath: '',
                buildTarget: 'StandaloneOSX'
              };
          send({ id: msg.id, result: res });
          continue;
        }

        stats.otherRpcs += 1;
        send({ id: msg.id, result: { ok: true } });
      }
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        port: addr.port,
        stats,
        close: () =>
          new Promise((done) => {
            for (const s of sockets) {
              try {
                s.destroy();
              } catch {}
            }
            server.close(() => done());
          })
      });
    });
  });
}

test('computeProjectRootHash matches canonical SHA-256 vectors across Windows casing, macOS symlinks, and Linux case sensitivity', (t) => {
  // 1. Cross-language deterministic vector checks (identical 16-char hex hashes asserted in C# MonocleWorktreeTests.cs)
  const expectedWin = crypto
    .createHash('sha256')
    .update('c:/users/dev/worktrees/outpost-feat-ai', 'utf8')
    .digest('hex')
    .slice(0, 16);

  assert.equal(expectedWin, '1473ca8191a35f5b');
  assert.equal(
    computeProjectRootHash('C:\\Users\\Dev\\Worktrees\\Outpost-Feat-AI\\', {
      platform: 'win32',
      skipRealpath: true
    }),
    '1473ca8191a35f5b'
  );
  assert.equal(
    computeProjectRootHash('c:/users/dev/worktrees/outpost-feat-ai', {
      platform: 'win32',
      skipRealpath: true
    }),
    '1473ca8191a35f5b'
  );

  // 2. macOS case-folding & trailing slash normalization
  const macUpper = computeProjectRootHash('/Users/Dev/Worktrees/Outpost-Feat-AI/', {
    platform: 'darwin',
    skipRealpath: true
  });
  const macLower = computeProjectRootHash('/users/dev/worktrees/outpost-feat-ai', {
    platform: 'darwin',
    skipRealpath: true
  });
  assert.equal(macUpper, macLower);
  assert.equal(macUpper, 'bc17078ebf3f525d');

  // 3. Linux preserves exact casing
  const linuxMixed = computeProjectRootHash('/home/Dev/Worktrees/Outpost-Feat-AI/', {
    platform: 'linux',
    skipRealpath: true
  });
  const linuxLower = computeProjectRootHash('/home/dev/worktrees/outpost-feat-ai', {
    platform: 'linux',
    skipRealpath: true
  });
  assert.notEqual(linuxMixed, linuxLower);
  assert.equal(linuxMixed, 'af2c217474ebb8f5');
  assert.equal(linuxLower, '660f9d6c1c0ca607');

  // 4. Bare POSIX root '/' keeps single slash
  assert.equal(canonicalizePathForHash('/', 'linux'), '/');

  // 5. Real filesystem symlink resolution (including /var -> /private/var on macOS)
  const tmp = makeTempDir(t);
  const realProject = path.join(tmp, 'RealUnityRepo');
  const symlinkProject = path.join(tmp, 'SymlinkUnityRepo');
  fs.mkdirSync(realProject, { recursive: true });
  fs.symlinkSync(
    realProject,
    symlinkProject,
    process.platform === 'win32' ? 'junction' : 'dir'
  );

  assert.equal(
    computeProjectRootHash(realProject),
    computeProjectRootHash(symlinkProject)
  );
  if (process.platform === 'darwin' && tmp.startsWith('/var/')) {
    assert.ok(resolvePhysicalRealpath(realProject).startsWith('/private/var/'));
  }
});

test('Cloned Library/Monocle/bridge.json from Path A is fenced and unlinked in Path B (both Schema v2 and Legacy v1) without touching Path A bridge', async (t) => {
  const tmp = makeTempDir(t);
  const pathA = path.join(tmp, 'Outpost-Main');
  const pathB = path.join(tmp, 'Outpost-Feat-AI');

  for (const root of [pathA, pathB]) {
    writeFile(root, 'ProjectSettings/ProjectVersion.txt', 'm_EditorVersion: 6000.0.41f1\n');
    writeFile(
      root,
      'Packages/manifest.json',
      JSON.stringify({ dependencies: { 'com.moritzwundke.monocle': '0.9.0' } }, null, 2) + '\n'
    );
  }

  const tokenA = 'session-token-worktree-a-1234567890';
  const hashA = computeProjectRootHash(pathA);
  const mockServerA = await startMockUnityBridgeServer({
    sessionToken: tokenA,
    projectRoot: pathA,
    projectRootHash: hashA
  });
  t.after(() => mockServerA.close());

  // Path A writes Schema v2 bridge.json and connects cleanly
  const bridgePayloadV2 = {
    schemaVersion: 2,
    protocolVersion: 1,
    status: 'listening',
    host: '127.0.0.1',
    port: mockServerA.port,
    pid: process.pid,
    sessionToken: tokenA,
    projectRoot: pathA,
    projectRootRealpath: resolvePhysicalRealpath(pathA),
    projectRootHash: hashA
  };
  writeFile(pathA, 'Library/Monocle/bridge.json', JSON.stringify(bridgePayloadV2, null, 2));

  const clientA = new UnityBridgeClient({ pollIntervalMs: 5000 });
  t.after(() => clientA.dispose());
  clientA.setProjectRoot(pathA);
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(clientA.isConnected(), true, 'Path A client should connect to Path A server');
  const connsAfterA = mockServerA.stats.connections;

  // Simulate `uwt new` block-cloning Path A's Library/Monocle/bridge.json verbatim into Path B
  const bridgeFileB = writeFile(
    pathB,
    'Library/Monocle/bridge.json',
    JSON.stringify(bridgePayloadV2, null, 2)
  );

  // Run monocle-mcp runtime in Path B: must reject Path A's bridge without opening a socket, unlink Path B's bridge.json, and serve offline overview
  const runtimeB = new MonocleMcpRuntime({ projectRoot: pathB });
  t.after(() => runtimeB.dispose());

  const overviewB = await runtimeB.callTool('unity_project_overview', {});
  assert.equal(overviewB.projectRoot, pathB);
  assert.equal(runtimeB._bridge.isConnected(), false);
  assert.equal(
    fs.existsSync(bridgeFileB),
    false,
    'Stale cloned Schema v2 bridge.json in Path B must be unlinked'
  );
  assert.equal(
    mockServerA.stats.connections,
    connsAfterA,
    'Schema v2 hash fence must prevent Path B from ever connecting to Path A socket'
  );
  assert.equal(clientA.isConnected(), true, 'Path A running bridge must remain untouched');

  // Also verify Legacy v1 fallback (when `projectRootHash` is absent from cloned bridge.json):
  // (a) Legacy v1 WITH `projectRoot: pathA` is rejected pre-socket without opening any TCP connection!
  const connsBeforeV1WithRoot = mockServerA.stats.connections;
  const bridgePayloadV1WithRoot = {
    protocolVersion: 1,
    status: 'listening',
    host: '127.0.0.1',
    port: mockServerA.port,
    pid: process.pid,
    sessionToken: tokenA,
    projectRoot: pathA
  };
  writeFile(pathB, 'Library/Monocle/bridge.json', JSON.stringify(bridgePayloadV1WithRoot, null, 2));

  const clientBv1Pre = new UnityBridgeClient({ pollIntervalMs: 5000 });
  t.after(() => clientBv1Pre.dispose());
  clientBv1Pre.setProjectRoot(pathB);
  await new Promise((r) => setTimeout(r, 80));

  assert.equal(clientBv1Pre.isConnected(), false);
  assert.equal(
    fs.existsSync(bridgeFileB),
    false,
    'Legacy v1 bridge.json with mismatched projectRoot must be unlinked pre-socket'
  );
  assert.equal(
    mockServerA.stats.connections,
    connsBeforeV1WithRoot,
    'Legacy v1 with explicit mismatched projectRoot must not open a TCP socket'
  );

  // (b) Minimal Legacy v1 WITHOUT `projectRoot` or `welcome.state.projectRoot` gates eager push events
  //     (`logHistory`, `state`) until `ping` completes, discarding them on mismatch and replaying them on match!
  const eagerServer = await startMockUnityBridgeServer({
    sessionToken: tokenA,
    projectRoot: pathA,
    projectRootHash: undefined,
    omitWelcomeRootFields: true,
    eagerEventsOnWelcome: [
      {
        event: 'logHistory',
        data: { entries: [{ level: 'error', message: 'FOREIGN_SERVER_LOG_LEAK' }] }
      },
      {
        event: 'state',
        data: { isPlaying: true }
      }
    ]
  });
  t.after(() => eagerServer.close());

  const minimalV1Payload = {
    protocolVersion: 1,
    status: 'listening',
    host: '127.0.0.1',
    port: eagerServer.port,
    pid: process.pid,
    sessionToken: tokenA
  };
  writeFile(pathB, 'Library/Monocle/bridge.json', JSON.stringify(minimalV1Payload, null, 2));

  const leakedEvents = [];
  const clientBv1Minimal = new UnityBridgeClient({ pollIntervalMs: 5000 });
  t.after(() => clientBv1Minimal.dispose());
  clientBv1Minimal.on('logHistory', (d) => leakedEvents.push(['logHistory', d]));
  clientBv1Minimal.on('state', (d) => leakedEvents.push(['state', d]));
  clientBv1Minimal.setProjectRoot(pathB);
  await new Promise((r) => setTimeout(r, 160));

  assert.equal(clientBv1Minimal.isConnected(), false, 'Minimal v1 ping fallback must reject mismatched root');
  assert.equal(fs.existsSync(bridgeFileB), false, 'Stale minimal v1 bridge.json must be unlinked after ping');
  assert.equal(eagerServer.stats.pings >= 1, true);
  assert.equal(
    leakedEvents.length,
    0,
    'Foreign push events sent before ping verification completes must never leak to client listeners'
  );

  // Verify valid minimal v1 connection DOES replay buffered push events once ping succeeds
  writeFile(pathA, 'Library/Monocle/bridge.json', JSON.stringify(minimalV1Payload, null, 2));
  const validReplayedEvents = [];
  const clientAv1Valid = new UnityBridgeClient({ pollIntervalMs: 5000 });
  t.after(() => clientAv1Valid.dispose());
  clientAv1Valid.on('logHistory', (d) => validReplayedEvents.push(d));
  clientAv1Valid.setProjectRoot(pathA);
  await new Promise((r) => setTimeout(r, 160));
  assert.equal(clientAv1Valid.isConnected(), true);
  assert.equal(validReplayedEvents.length, 1, 'Deferred logHistory must replay after ping verification succeeds');
});

test('monocle-mcp.js --worktree-init sanitizes paths in < 200ms, locks shared file:../packages/core, activates MONOCLE001, and flags nested depth with exit code 2', async (t) => {
  // Resolve physical realpath on tmp so macOS and Linux both test identical physical prefix paths
  // (e.g. `/.../Outpost` vs sibling `/.../Outpost-feat-ai` where `mainReal` is a string prefix of `linkedWt`)
  const tmp = resolvePhysicalRealpath(makeTempDir(t));
  const mcpScript = path.resolve(__dirname, '..', 'monocle-mcp.js');

  // Verify boundary-safe prefix rewriting never corrupts sibling worktree names on duplicate origins or re-runs
  const sampleSiblingRewrite = rewriteRootPrefixesInText(
    JSON.stringify({
      mcp: '/tmp/work/Outpost/Library/Monocle/mcp/monocle-mcp.js',
      alreadyTarget: '/tmp/work/Outpost-feat-ai/Library/Monocle/mcp/monocle-mcp.js',
      rootOnly: '/tmp/work/Outpost'
    }),
    ['/tmp/work/Outpost', '/tmp/work/Outpost', '/tmp/work/Outpost/'],
    '/tmp/work/Outpost-feat-ai'
  );
  assert.deepEqual(JSON.parse(sampleSiblingRewrite), {
    mcp: '/tmp/work/Outpost-feat-ai/Library/Monocle/mcp/monocle-mcp.js',
    alreadyTarget: '/tmp/work/Outpost-feat-ai/Library/Monocle/mcp/monocle-mcp.js',
    rootOnly: '/tmp/work/Outpost-feat-ai'
  });

  // Layout:
  //   <tmp>/packages/core   (external shared `file:../../packages/core` from Packages/manifest.json? Note: from <repo>/Packages, `../` is <repo>, `../../packages/core` is <tmp>/packages/core! Wait: let's also test `file:../../packages/core`!)
  // Wait: let's check what `path.resolve('<tmp>/Outpost/Packages', '../../packages/core')` resolves to: `<tmp>/packages/core`!
  // And if `<tmp>/packages` is at `<tmp>/Outpost/../packages/core`, relative to `Packages/` in `manifest.json` Unity resolves `file:` relative to `<projectRoot>/Packages`!
  const sharedCoreDir = path.join(tmp, 'packages', 'core');
  writeFile(
    sharedCoreDir,
    'package.json',
    JSON.stringify(
      { name: 'com.studio.core', displayName: 'Studio Core', version: '1.2.0' },
      null,
      2
    ) + '\n'
  );
  writeFile(sharedCoreDir, 'Runtime/CoreService.cs', 'namespace Studio.Core;\npublic class CoreService {}\n');

  const mainRepo = path.join(tmp, 'Outpost');
  fs.mkdirSync(mainRepo, { recursive: true });
  execFileSync('git', ['init', mainRepo], { stdio: 'ignore' });
  execFileSync('git', ['-C', mainRepo, 'config', 'user.email', 'dev@example.com'], { stdio: 'ignore' });
  execFileSync('git', ['-C', mainRepo, 'config', 'user.name', 'Dev'], { stdio: 'ignore' });

  writeFile(mainRepo, 'ProjectSettings/ProjectVersion.txt', 'm_EditorVersion: 6000.0.41f1\n');
  writeFile(mainRepo, 'Assets/Keep.cs', 'public class Keep {}\n');
  writeFile(mainRepo, 'Assets/Keep.cs.meta', 'fileFormatVersion: 2\nguid: 11111111111111111111111111111111\n');
  writeFile(
    mainRepo,
    'Packages/manifest.json',
    JSON.stringify(
      {
        dependencies: {
          'com.studio.core': 'file:../../packages/core',
          'com.unity.ugui': '2.0.0'
        }
      },
      null,
      2
    ) + '\n'
  );

  execFileSync('git', ['-C', mainRepo, 'add', '.'], { stdio: 'ignore' });
  execFileSync('git', ['-C', mainRepo, 'commit', '-m', 'initial'], { stdio: 'ignore' });

  // Create sibling linked Git worktree `<tmp>/Outpost-feat-ai`
  const linkedWt = path.join(tmp, 'Outpost-feat-ai');
  execFileSync('git', ['-C', mainRepo, 'worktree', 'add', '-b', 'feat/ai-director', linkedWt], {
    stdio: 'ignore'
  });

  // Simulate golden Library/ & IDE files cloned from `mainRepo` into `linkedWt`
  const mainReal = resolvePhysicalRealpath(mainRepo);
  writeFile(linkedWt, 'Library/ArtifactDB', 'untouched-uwt-artifact-db');
  writeFile(linkedWt, 'Library/SourceAssetDB', 'untouched-uwt-source-db');
  writeFile(linkedWt, 'Library/PackageCache/com.unity.ugui@2.0.0/package.json', '{"name":"com.unity.ugui","version":"2.0.0"}\n');
  writeFile(
    linkedWt,
    'Library/Monocle/bridge.json',
    JSON.stringify({
      schemaVersion: 2,
      port: 55111,
      pid: process.pid,
      sessionToken: 'stale-main-token',
      projectRoot: mainReal,
      projectRootRealpath: mainReal,
      projectRootHash: computeProjectRootHash(mainRepo)
    })
  );
  writeFile(
    linkedWt,
    'Library/Monocle/upm-packages.json',
    JSON.stringify(
      {
        schemaVersion: 2,
        projectName: 'Outpost',
        projectRoot: mainReal,
        unityVersion: '6000.0.41f1',
        solutionFile: 'Outpost.slnx',
        packages: [
          {
            name: 'com.studio.core',
            displayName: 'Studio Core',
            version: '1.2.0',
            source: 'Local',
            resolvedPath: resolvePhysicalRealpath(sharedCoreDir),
            isDirectDependency: true,
            isReadOnly: false,
            isModule: false
          },
          {
            name: 'com.unity.ugui',
            displayName: 'Unity UI',
            version: '2.0.0',
            source: 'Registry',
            resolvedPath: path.join(mainReal, 'Library/PackageCache/com.unity.ugui@2.0.0'),
            isDirectDependency: true,
            isReadOnly: true,
            isModule: false
          }
        ],
        assemblies: []
      },
      null,
      2
    )
  );
  writeFile(
    linkedWt,
    'Outpost.code-workspace',
    JSON.stringify(
      {
        folders: [
          { name: 'Outpost (Unity)', path: '.' },
          { name: '[UPM] Studio Core (com.studio.core)', path: '../packages/core' },
          {
            name: '[UPM] 🔒 Unity UI (com.unity.ugui)',
            path: path.join(mainReal, 'Library/PackageCache/com.unity.ugui@2.0.0')
          }
        ],
        settings: {
          'files.readonlyInclude': { '**/Library/PackageCache/**': true }
        }
      },
      null,
      2
    )
  );
  writeFile(
    linkedWt,
    '.zed/settings.json',
    JSON.stringify(
      {
        read_only_files: ['**/Library/PackageCache/**'],
        context_servers: {
          'monocle-unity': {
            command: 'node',
            args: [path.join(mainReal, 'Library/Monocle/mcp/monocle-mcp.js')]
          }
        }
      },
      null,
      2
    )
  );
  writeFile(
    linkedWt,
    '.mcp.json',
    JSON.stringify(
      {
        mcpServers: {
          'monocle-unity': {
            command: 'node',
            args: [path.join(mainReal, 'Library/Monocle/mcp/monocle-mcp.js')]
          }
        }
      },
      null,
      2
    )
  );
  writeFile(
    linkedWt,
    'Library/Monocle/agent-context.md',
    `# Unity Project Agent Context — Outpost\n\n> Auto-generated by **Monocle**.\n\n## Project Environment\n- **Project Root:** \`${mainReal}\`\n- **Cached UI:** \`${mainReal}/Library/PackageCache/com.unity.ugui@2.0.0\`\n`
  );

  // Execute CLI `node monocle-mcp.js --worktree-init <linkedWt> --json`
  const cliRun = spawnSync(
    process.execPath,
    [mcpScript, '--worktree-init', linkedWt, '--json'],
    { encoding: 'utf8' }
  );
  assert.equal(cliRun.status, 0, `Expected exit 0, stderr=${cliRun.stderr}`);
  const summary = JSON.parse(cliRun.stdout);

  assert.equal(summary.ok, true);
  assert.equal(summary.exitCode, 0);
  assert.ok(
    summary.durationMs < 200,
    `Expected --worktree-init latency < 200ms, got ${summary.durationMs}ms`
  );
  assert.equal(summary.isLinkedWorktree, true);
  assert.equal(summary.branch, 'feat/ai-director');
  assert.equal(summary.purgedStaleBridge, true);

  // Critical: Unity AssetDB caches untouched, stale bridge.json deleted
  assert.equal(fs.existsSync(path.join(linkedWt, 'Library/Monocle/bridge.json')), false);
  assert.equal(fs.readFileSync(path.join(linkedWt, 'Library/ArtifactDB'), 'utf8'), 'untouched-uwt-artifact-db');
  assert.equal(fs.readFileSync(path.join(linkedWt, 'Library/SourceAssetDB'), 'utf8'), 'untouched-uwt-source-db');

  // .code-workspace renamed to Outpost-feat-ai.code-workspace, PackageCache rewritten, [SHARED-WT 🔒] & readonlyInclude applied
  const renamedWsPath = path.join(linkedWt, 'Outpost-feat-ai.code-workspace');
  assert.equal(fs.existsSync(renamedWsPath), true);
  assert.equal(fs.existsSync(path.join(linkedWt, 'Outpost.code-workspace')), false);
  const wsJson = JSON.parse(fs.readFileSync(renamedWsPath, 'utf8'));
  const coreFolder = wsJson.folders.find((f) => f.path === '../packages/core');
  assert.ok(coreFolder);
  assert.match(coreFolder.name, /\[SHARED-WT 🔒\]/);
  assert.equal(wsJson.settings['files.readonlyInclude']['../packages/core/**'], true);
  const uguiFolder = wsJson.folders.find((f) => f.name.includes('com.unity.ugui'));
  assert.equal(uguiFolder.path, 'Library/PackageCache/com.unity.ugui@2.0.0');

  // .zed/settings.json, .mcp.json, upm-packages.json, and agent-context.md rewritten without double-suffix corruption
  const zedText = fs.readFileSync(path.join(linkedWt, '.zed/settings.json'), 'utf8');
  assert.ok(!zedText.includes(path.join(mainReal, 'Library')));
  assert.ok(!zedText.includes('Outpost-feat-ai-feat-ai'));
  const zedParsed = JSON.parse(zedText);
  assert.equal(
    zedParsed.context_servers['monocle-unity'].args[0],
    path.join(linkedWt, 'Library/Monocle/mcp/monocle-mcp.js')
  );
  assert.ok(zedParsed.read_only_files.includes('../packages/core/**'));

  const mcpText = fs.readFileSync(path.join(linkedWt, '.mcp.json'), 'utf8');
  assert.ok(!mcpText.includes(path.join(mainReal, 'Library')));
  assert.ok(!mcpText.includes('Outpost-feat-ai-feat-ai'));
  assert.equal(
    JSON.parse(mcpText).mcpServers['monocle-unity'].args[0],
    path.join(linkedWt, 'Library/Monocle/mcp/monocle-mcp.js')
  );

  // Re-running `--worktree-init` on an already-initialized sibling worktree must be 100% idempotent
  const secondInit = runWorktreeInit(linkedWt);
  assert.equal(secondInit.ok, true);
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(linkedWt, '.mcp.json'), 'utf8')).mcpServers['monocle-unity'].args[0],
    path.join(linkedWt, 'Library/Monocle/mcp/monocle-mcp.js')
  );

  const agentCtxText = fs.readFileSync(
    path.join(linkedWt, 'Library/Monocle/agent-context.md'),
    'utf8'
  );
  assert.match(agentCtxText, /## Worktree Isolation & Shared UPM Guard/);
  assert.match(agentCtxText, /com\.studio\.core/);
  assert.match(agentCtxText, /shared-worktree-package/);

  // .monocle/topology.json classifies ../packages/core into readOnlyRoots with reason: "shared-worktree-package"
  const topo = JSON.parse(
    fs.readFileSync(path.join(linkedWt, '.monocle/topology.json'), 'utf8')
  );
  assert.equal(topo.worktree.isLinkedWorktree, true);
  assert.equal(topo.worktree.projectRootHash, computeProjectRootHash(linkedWt));
  assert.equal(topo.worktree.branch, 'feat/ai-director');
  assert.equal(topo.worktree.sharedLocalPackagesPolicy, 'readonly');
  assert.equal(
    topo.editableRoots.some((r) => r.id === 'com.studio.core'),
    false,
    'Shared external package must move out of editableRoots'
  );
  const sharedRoRoot = topo.readOnlyRoots.find(
    (r) => typeof r === 'object' && r.packageName === 'com.studio.core'
  );
  assert.ok(sharedRoRoot);
  assert.equal(sharedRoRoot.path, '../packages/core');
  assert.equal(sharedRoRoot.reason, 'shared-worktree-package');
  assert.equal(sharedRoRoot.sharedAcrossWorktrees, true);

  // MONOCLE001 automatically rejects edits targeting the shared external package from the linked worktree
  const verifyShared = await verifyProjectStyle(linkedWt, {
    files: [path.join(sharedCoreDir, 'Runtime/CoreService.cs')],
    runRigor: false
  });
  assert.equal(verifyShared.passed, false);
  assert.ok(
    verifyShared.diagnostics.some(
      (d) => d.code === 'MONOCLE001' && /Shared external UPM package/i.test(d.message)
    )
  );

  // Depth-failure test: nested `.worktrees/nested` breaks `file:../../packages/core` -> exit code 2 + sibling recommendation
  const nestedWt = path.join(mainRepo, '.worktrees', 'nested');
  execFileSync('git', ['-C', mainRepo, 'worktree', 'add', '-b', 'feat/nested-broken', nestedWt], {
    stdio: 'ignore'
  });
  const nestedRun = spawnSync(
    process.execPath,
    [mcpScript, '--worktree-init', nestedWt],
    { encoding: 'utf8' }
  );
  assert.equal(nestedRun.status, 2, 'Expected exit code 2 on broken file: relative nesting depth');
  assert.match(nestedRun.stderr, /com\.studio\.core/);
  assert.match(nestedRun.stderr, /\.\.\/Outpost-feat-nested-broken/);

  // Fatal exit code 1 on invalid non-Unity directory
  const invalidDir = path.join(tmp, 'not-a-unity-project');
  fs.mkdirSync(invalidDir, { recursive: true });
  const fatalRun = spawnSync(
    process.execPath,
    [mcpScript, '--worktree-init', invalidDir],
    { encoding: 'utf8' }
  );
  assert.equal(fatalRun.status, 1);
});

test('uwt discovery, Windows Git-Bash resolver, UWT001-004 Doctor, coordinated uwt seed, and Claude/Cursor hooks work end-to-end', async (t) => {
  const tmp = makeTempDir(t);

  // 1. Windows Git-Bash resolver rejects WSL System32\bash.exe and locates Git Bash from git --exec-path
  assert.equal(isWslBashPath('C:\\Windows\\System32\\bash.exe'), true);
  assert.equal(isWslBashPath('c:/windows/sysnative/bash.exe'), true);
  assert.equal(isWslBashPath('C:\\Program Files\\Git\\bin\\bash.exe'), false);

  const fakeGitRoot = path.join(tmp, 'FakeGitForWindows');
  const fakeExecPath = path.join(fakeGitRoot, 'mingw64', 'libexec', 'git-core');
  fs.mkdirSync(fakeExecPath, { recursive: true });
  const fakeGitBash = writeFile(fakeGitRoot, 'bin/bash.exe', 'stub');
  assert.equal(
    resolveGitBashOnWindows({
      gitExecPathOverride: fakeExecPath,
      skipSystemProbe: true
    }),
    fakeGitBash
  );

  // 2. Set up main Unity git repository with external `file:` package & mock `unity-worktree-cow.sh`
  const extPkg = path.join(tmp, 'packages', 'shared');
  writeFile(extPkg, 'package.json', '{"name":"com.studio.shared","version":"1.0.0"}\n');

  const repo = path.join(tmp, 'GameRepo');
  fs.mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', repo], { stdio: 'ignore' });
  execFileSync('git', ['-C', repo, 'config', 'user.email', 'dev@example.com'], { stdio: 'ignore' });
  execFileSync('git', ['-C', repo, 'config', 'user.name', 'Dev'], { stdio: 'ignore' });

  writeFile(repo, 'ProjectSettings/ProjectVersion.txt', 'm_EditorVersion: 6000.0.41f1\n');
  writeFile(
    repo,
    'Packages/manifest.json',
    JSON.stringify({ dependencies: { 'com.studio.shared': 'file:../../packages/shared' } }, null, 2) + '\n'
  );
  writeFile(
    repo,
    'Packages/packages-lock.json',
    JSON.stringify({ dependencies: {} }, null, 2) + '\n'
  );
  execFileSync('git', ['-C', repo, 'add', '.'], { stdio: 'ignore' });
  execFileSync('git', ['-C', repo, 'commit', '-m', 'init'], { stdio: 'ignore' });

  // Install mock uwt skill with CRLF first to test UWT001 CRLF detection + normalization
  const uwtPath = writeFile(
    repo,
    '.agents/skills/unity-worktree-cow/scripts/unity-worktree-cow.sh',
    [
      '#!/usr/bin/env bash',
      'cmd="${1:-}"',
      'if [ "$cmd" = "doctor" ]; then exit 0; fi',
      'if [ "$cmd" = "seed" ]; then',
      '  if [ -f "Temp/UnityLockfile" ]; then echo "Unity locked" >&2; exit 3; fi',
      '  mkdir -p ".git/uwt/golden/Library"',
      '  echo "seeded" > ".git/uwt/golden/Library/seeded.txt"',
      '  exit 0',
      'fi',
      'if [ "$cmd" = "new" ]; then',
      '  git worktree add -b "$2" "$3" >/dev/null 2>&1',
      '  mkdir -p "$3/Library"',
      '  exit 0',
      'fi',
      'exit 0',
      ''
    ].join('\r\n')
  );

  const discovered = discoverUwtScript(repo);
  assert.equal(discovered.found, true);
  assert.equal(hasCrLfLineEndings(uwtPath), true);

  // Test UWT004 warning when defaultParentDir is nested `.worktrees`
  writeFile(
    repo,
    'ProjectSettings/Monocle.json',
    JSON.stringify({ worktrees: { defaultParentDir: '.worktrees' } }, null, 2) + '\n'
  );
  const docBefore = await diagnoseWorktreesAndUwt(repo, { skipUwtDoctorExec: true });
  assert.equal(docBefore.diagnostics.find((d) => d.code === 'UWT001').status, 'crlf');
  assert.equal(docBefore.diagnostics.find((d) => d.code === 'UWT004').status, 'broken-depth');

  // Fix CRLF & switch defaultParentDir back to sibling `..`
  normalizeScriptLf(uwtPath);
  fs.chmodSync(uwtPath, 0o755);
  ensureGitAttributesShellLf(repo);
  assert.match(fs.readFileSync(path.join(repo, '.gitattributes'), 'utf8'), /\*\.sh text eol=lf/);

  writeFile(
    repo,
    'ProjectSettings/Monocle.json',
    JSON.stringify(
      {
        worktrees: {
          defaultParentDir: '..',
          autoReopenUnityAfterSeed: false,
          autoConfigureAgentHooks: true
        }
      },
      null,
      2
    ) + '\n'
  );

  // 3. Non-destructive Cursor & Claude Code hook generation
  writeFile(
    repo,
    '.cursor/worktrees.json',
    JSON.stringify({ 'setup-worktree': ['echo custom-user-step'] }, null, 2) + '\n'
  );
  writeFile(repo, '.mcp.json', '{}\n');
  writeFile(repo, '.gitignore', '/Library/\n');

  const wiredHooks = syncWorktreeAgentHooksOnDisk(repo, { forceAllIdeConfigs: true });
  assert.ok(wiredHooks.includes('.monocle/hooks/worktree-setup.sh'));
  assert.ok(wiredHooks.includes('.monocle/hooks/claude-worktree-create.sh'));
  assert.ok(wiredHooks.includes('.cursor/worktrees.json'));
  assert.ok(wiredHooks.includes('.claude/settings.json'));

  const cursorWt = JSON.parse(fs.readFileSync(path.join(repo, '.cursor/worktrees.json'), 'utf8'));
  assert.deepEqual(cursorWt['setup-worktree'], [
    'echo custom-user-step',
    'bash .monocle/hooks/worktree-setup.sh "$PWD"'
  ]);

  const claudeSettings = JSON.parse(
    fs.readFileSync(path.join(repo, '.claude/settings.json'), 'utf8')
  );
  assert.ok(Array.isArray(claudeSettings.hooks.WorktreeCreate));
  assert.match(
    fs.readFileSync(path.join(repo, '.gitignore'), 'utf8'),
    /# BEGIN MONOCLE:STYLE-ADAPTERS[\s\S]*\.monocle\/[\s\S]*# END MONOCLE:STYLE-ADAPTERS/
  );

  if (process.platform !== 'win32') {
    // 4. Test Editor-coordinated `uwt seed` lifecycle:
    //    (a) User cancels dirty-scene prompt -> Unity stays open & uwt seed aborts cleanly
    let cancelSceneSave = true;
    const lockfilePath = writeFile(repo, 'Temp/UnityLockfile', 'locked');
    const token = 'seed-test-token';
    const mockUnity = await startMockUnityBridgeServer({
      sessionToken: token,
      projectRoot: repo,
      projectRootHash: computeProjectRootHash(repo),
      onPrepareShutdown: () => {
        if (cancelSceneSave) {
          return { ok: false, canceled: true };
        }
        // Simulate Unity releasing Temp/UnityLockfile & deleting bridge.json 120ms after acknowledging shutdown
        setTimeout(() => {
          try {
            fs.unlinkSync(lockfilePath);
          } catch {}
          try {
            fs.unlinkSync(path.join(repo, 'Library/Monocle/bridge.json'));
          } catch {}
        }, 120);
        return {
          ok: true,
          canceled: false,
          pid: 99999991, // non-existent PID so lock-release waits on Temp/UnityLockfile removal
          editorPath: '',
          buildTarget: 'StandaloneOSX'
        };
      }
    });
    t.after(() => mockUnity.close());

    writeFile(
      repo,
      'Library/Monocle/bridge.json',
      JSON.stringify({
        schemaVersion: 2,
        port: mockUnity.port,
        pid: process.pid,
        sessionToken: token,
        projectRoot: repo,
        projectRootRealpath: resolvePhysicalRealpath(repo),
        projectRootHash: computeProjectRootHash(repo)
      })
    );

    const liveBridge = new UnityBridgeClient({ pollIntervalMs: 5000 });
    t.after(() => liveBridge.dispose());
    liveBridge.setProjectRoot(repo);
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(liveBridge.isConnected(), true);

    const canceledRes = await coordinateUwtSeedGolden(repo, { unityBridge: liveBridge });
    assert.equal(canceledRes.ok, false);
    assert.equal(canceledRes.canceled, true);
    assert.equal(fs.existsSync(lockfilePath), true, 'Unity lockfile must remain when user cancels scene save');

    //    (b) User saves scenes -> Unity releases lockfile -> `uwt seed` succeeds without exit code 3 -> writes monocle-golden-meta.json
    cancelSceneSave = false;
    const seededRes = await coordinateUwtSeedGolden(repo, { unityBridge: liveBridge });
    assert.equal(seededRes.ok, true, `Expected uwt seed success, got: ${JSON.stringify(seededRes)}`);
    assert.equal(fs.existsSync(path.join(repo, '.git/uwt/golden/Library/seeded.txt')), true);
    assert.equal(fs.existsSync(path.join(repo, '.git/uwt/monocle-golden-meta.json')), true);

    const goldenMeta = JSON.parse(
      fs.readFileSync(path.join(repo, '.git/uwt/monocle-golden-meta.json'), 'utf8')
    );
    const gitInfo = inspectGitWorktreeState(repo);
    assert.equal(goldenMeta.headSha, gitInfo.headSha);
    assert.equal(goldenMeta.projectVersion, '6000.0.41f1');
    assert.equal(goldenMeta.buildTarget, 'StandaloneOSX');

    //    (c) Doctor now reports UWT001, UWT002, UWT003, UWT004 all OK!
    const docAfter = await diagnoseWorktreesAndUwt(repo);
    for (const code of ['UWT001', 'UWT002', 'UWT003', 'UWT004']) {
      const entry = docAfter.diagnostics.find((d) => d.code === code);
      assert.equal(entry.severity, 'ok', `Expected ${code} ok, got ${JSON.stringify(entry)}`);
    }

    //    (d) Test Claude Code WorktreeCreate hook script end-to-end: echoes strictly the created worktree path to stdout!
    const claudeHookScript = path.join(repo, '.monocle/hooks/claude-worktree-create.sh');
    const hookRun = spawnSync(
      'bash',
      [claudeHookScript],
      {
        cwd: repo,
        env: { ...process.env, CLAUDE_PROJECT_DIR: repo },
        input: JSON.stringify({ name: 'claude-agent-task', cwd: repo }),
        encoding: 'utf8'
      }
    );
    assert.equal(hookRun.status, 0, `Claude hook failed: ${hookRun.stderr}`);
    const createdByHook = hookRun.stdout.trim();
    assert.equal(
      createdByHook,
      path.join(resolvePhysicalRealpath(tmp), 'GameRepo-claude-agent-task')
    );
    assert.equal(fs.existsSync(createdByHook), true);
  }
});

test('Review fixes: macOS .app relaunch, .gitignore opt-out & preservation, UWT002 cross-volume, UWT003 buildTarget drift, seed dirty warning, status bar drift, and Zed CLI tasks', async (t) => {
  const tmp = makeTempDir(t);
  const mcpScript = path.resolve(__dirname, '..', 'monocle-mcp.js');

  // 1. macOS `.app` bundle resolution & safe detached launch without unhandled error events
  assert.equal(
    resolveUnityExecutableForLaunch('/Applications/Unity/Hub/Editor/6000.0.84f1/Unity.app', 'darwin'),
    path.join('/Applications/Unity/Hub/Editor/6000.0.84f1/Unity.app', 'Contents', 'MacOS', 'Unity')
  );
  assert.equal(
    resolveUnityExecutableForLaunch('C:\\Program Files\\Unity\\Editor\\Unity.exe', 'win32'),
    'C:\\Program Files\\Unity\\Editor\\Unity.exe'
  );
  // Passing a raw directory or missing binary must resolve cleanly to `false` without unhandled `'error'`
  assert.equal(await launchUnityEditorDetached(tmp, tmp, { platform: 'linux' }), false);
  assert.equal(
    await launchUnityEditorDetached(path.join(tmp, 'NonExistentUnity'), tmp),
    false
  );

  // 2. `.gitignore` `styleGuide.agents.gitIgnoreGeneratedAdapters: false` opt-out + styleSync `.monocle/` preservation
  const optOutRepo = path.join(tmp, 'GitIgnoreOptOutRepo');
  writeFile(optOutRepo, 'ProjectSettings/ProjectVersion.txt', 'm_EditorVersion: 6000.0.41f1\n');
  writeFile(optOutRepo, 'Packages/manifest.json', '{"dependencies":{}}\n');
  writeFile(
    optOutRepo,
    '.agents/skills/unity-worktree-cow/scripts/unity-worktree-cow.sh',
    '#!/usr/bin/env bash\nexit 0\n'
  );
  writeFile(
    optOutRepo,
    'ProjectSettings/Monocle.json',
    JSON.stringify(
      {
        styleGuide: {
          enabled: true,
          agents: { gitIgnoreGeneratedAdapters: false }
        },
        worktrees: { enabled: true, autoConfigureAgentHooks: true }
      },
      null,
      2
    ) + '\n'
  );

  const optOutHooks = syncWorktreeAgentHooksOnDisk(optOutRepo, { forceAllIdeConfigs: true });
  assert.ok(optOutHooks.includes('.monocle/hooks/worktree-setup.sh'));
  assert.equal(
    fs.existsSync(path.join(optOutRepo, '.gitignore')),
    false,
    'syncWorktreeAgentHooksOnDisk must not create or mutate .gitignore when gitIgnoreGeneratedAdapters is false'
  );

  // Now enable gitIgnoreGeneratedAdapters: true -> hooks write .monocle/, and disableAndCleanStyleGuideOnDisk preserves .monocle/!
  writeFile(
    optOutRepo,
    'ProjectSettings/Monocle.json',
    JSON.stringify(
      {
        styleGuide: {
          enabled: true,
          agents: { gitIgnoreGeneratedAdapters: true }
        },
        worktrees: { enabled: true, autoConfigureAgentHooks: true }
      },
      null,
      2
    ) + '\n'
  );
  syncWorktreeAgentHooksOnDisk(optOutRepo, { forceAllIdeConfigs: true });
  syncStyleGuideOnDisk(optOutRepo, { forceAllTargets: true });
  let giContent = fs.readFileSync(path.join(optOutRepo, '.gitignore'), 'utf8');
  assert.match(giContent, /\.monocle\//);

  disableAndCleanStyleGuideOnDisk(optOutRepo);
  giContent = fs.readFileSync(path.join(optOutRepo, '.gitignore'), 'utf8');
  assert.match(
    giContent,
    /\.monocle\//,
    'Disabling Style Guide while .monocle/hooks/ exists must preserve .monocle/ in .gitignore'
  );

  // 3. Offline BuildTarget detection, UWT002 cross-volume on uncreated defaultParentDir,
  //    unconditional `uwt seed` dirty-manifest warning, macOS .app auto-reopen, UWT003 buildTarget drift,
  //    Status Bar commit-drift tooltip, and Zed CLI `--worktree-create/open/remove`
  const gameRepo = path.join(tmp, 'StudioRepo');
  fs.mkdirSync(gameRepo, { recursive: true });
  execFileSync('git', ['init', gameRepo], { stdio: 'ignore' });
  execFileSync('git', ['-C', gameRepo, 'config', 'user.email', 'dev@example.com'], { stdio: 'ignore' });
  execFileSync('git', ['-C', gameRepo, 'config', 'user.name', 'Dev'], { stdio: 'ignore' });

  writeFile(gameRepo, '.gitignore', '/Library/\n/Temp/\n/.monocle/\n*.code-workspace\n');
  writeFile(gameRepo, 'ProjectSettings/ProjectVersion.txt', 'm_EditorVersion: 6000.0.84f1\n');
  writeFile(gameRepo, 'Packages/manifest.json', '{"dependencies":{}}\n');
  writeFile(gameRepo, 'Packages/packages-lock.json', '{"dependencies":{}}\n');
  writeFile(
    gameRepo,
    'Library/EditorUserBuildSettings.asset',
    '%YAML 1.1\n%TAG !u! tag:unity3d.com,2011:\n--- !u!114 &1\nEditorUserBuildSettings:\n  m_ActiveBuildTarget: 13\n'
  );
  assert.equal(readProjectActiveBuildTarget(gameRepo), 'Android');

  const uwtFile = writeFile(
    gameRepo,
    '.agents/skills/unity-worktree-cow/scripts/unity-worktree-cow.sh',
    [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      'cmd="${1:-}"',
      'if [ "$cmd" = "doctor" ]; then exit 0; fi',
      'if [ "$cmd" = "seed" ]; then',
      '  mkdir -p ".git/uwt/golden/Library"',
      '  exit 0',
      'fi',
      'if [ "$cmd" = "new" ]; then',
      '  git worktree add -b "$2" "$3" >/dev/null 2>&1',
      '  mkdir -p "$3/Library"',
      '  exit 0',
      'fi',
      'if [ "$cmd" = "remove" ]; then',
      '  git worktree remove "$2" >/dev/null 2>&1',
      '  exit 0',
      'fi',
      'exit 0',
      ''
    ].join('\n')
  );
  if (process.platform !== 'win32') {
    fs.chmodSync(uwtFile, 0o755);
  }

  // Test UWT002 cross-volume detection even when defaultParentDir points to a not-yet-created subdirectory
  const otherMountRoot = path.join(tmp, 'SimulatedExternalDrive');
  fs.mkdirSync(otherMountRoot, { recursive: true });
  writeFile(
    gameRepo,
    'ProjectSettings/Monocle.json',
    JSON.stringify(
      {
        worktrees: {
          defaultParentDir: path.join(otherMountRoot, 'uncreated-sub', 'worktrees'),
          goldenDriftCommitThreshold: 1,
          autoReopenUnityAfterSeed: true
        }
      },
      null,
      2
    ) + '\n'
  );
  execFileSync('git', ['-C', gameRepo, 'add', '.'], { stdio: 'ignore' });
  execFileSync('git', ['-C', gameRepo, 'commit', '-m', 'initial commit'], { stdio: 'ignore' });

  const crossVolReport = await diagnoseWorktreesAndUwt(gameRepo, {
    statDevFn: (p) => (p.startsWith(otherMountRoot) ? 9002 : 9001)
  });
  const uwt002Cross = crossVolReport.diagnostics.find((d) => d.code === 'UWT002');
  assert.equal(uwt002Cross.severity, 'error');
  assert.equal(uwt002Cross.status, 'cross-volume');

  // Switch defaultParentDir back to sibling `..`
  writeFile(
    gameRepo,
    'ProjectSettings/Monocle.json',
    JSON.stringify(
      {
        worktrees: {
          defaultParentDir: '..',
          goldenDriftCommitThreshold: 1,
          autoReopenUnityAfterSeed: true
        }
      },
      null,
      2
    ) + '\n'
  );
  execFileSync('git', ['-C', gameRepo, 'add', '.'], { stdio: 'ignore' });
  execFileSync('git', ['-C', gameRepo, 'commit', '-m', 'use sibling parent dir'], { stdio: 'ignore' });

  // Dirty `Packages/manifest.json` WITHOUT `confirmUncommitted` callback (headless CLI path):
  // `coordinateUwtSeedGolden` must emit warning unconditionally and record offline `buildTarget: 'Android'`!
  writeFile(
    gameRepo,
    'Packages/manifest.json',
    '{\n  "dependencies": {\n    "com.unity.ugui": "2.0.0"\n  }\n}\n'
  );

  if (process.platform !== 'win32') {
    const progressMessages = [];
    const offlineSeed = await coordinateUwtSeedGolden(gameRepo, {
      onProgress: (msg) => progressMessages.push(msg)
    });
    assert.equal(offlineSeed.ok, true);
    assert.equal(offlineSeed.warnings.length, 1);
    assert.match(offlineSeed.warnings[0], /Packages\/manifest\.json/);
    assert.ok(progressMessages.some((m) => /Uncommitted changes detected/i.test(m)));
    assert.equal(offlineSeed.goldenMeta.buildTarget, 'Android');

    // Commit manifest, then verify macOS `.app` bundle `autoReopenUnityAfterSeed: true` relaunches inner binary!
    execFileSync('git', ['-C', gameRepo, 'add', '.'], { stdio: 'ignore' });
    execFileSync('git', ['-C', gameRepo, 'commit', '-m', 'commit manifest'], { stdio: 'ignore' });

    const relaunchMarker = path.join(tmp, 'unity-relaunched-args.txt');
    const fakeUnityApp = path.join(tmp, 'FakeUnity.app');
    const fakeUnityInnerBin = writeFile(
      fakeUnityApp,
      'Contents/MacOS/Unity',
      `#!/usr/bin/env bash\nprintf '%s\\n' "$*" > "${relaunchMarker}"\nexit 0\n`
    );
    fs.chmodSync(fakeUnityInnerBin, 0o755);

    const lockPath = writeFile(gameRepo, 'Temp/UnityLockfile', 'locked');
    const mockSrv = await startMockUnityBridgeServer({
      sessionToken: 'relaunch-token',
      projectRoot: gameRepo,
      projectRootHash: computeProjectRootHash(gameRepo),
      onPrepareShutdown: () => {
        setTimeout(() => {
          try { fs.unlinkSync(lockPath); } catch {}
          try { fs.unlinkSync(path.join(gameRepo, 'Library/Monocle/bridge.json')); } catch {}
        }, 80);
        return {
          ok: true,
          canceled: false,
          pid: 99999992,
          editorPath: fakeUnityApp,
          buildTarget: 'Android'
        };
      }
    });
    t.after(() => mockSrv.close());

    writeFile(
      gameRepo,
      'Library/Monocle/bridge.json',
      JSON.stringify({
        schemaVersion: 2,
        port: mockSrv.port,
        pid: process.pid,
        sessionToken: 'relaunch-token',
        projectRoot: gameRepo,
        projectRootRealpath: resolvePhysicalRealpath(gameRepo),
        projectRootHash: computeProjectRootHash(gameRepo),
        editorExecutablePath: fakeUnityApp
      })
    );
    const bridgeForRelaunch = new UnityBridgeClient({ pollIntervalMs: 5000 });
    t.after(() => bridgeForRelaunch.dispose());
    bridgeForRelaunch.setProjectRoot(gameRepo);
    await new Promise((r) => setTimeout(r, 120));

    const relaunchSeed = await coordinateUwtSeedGolden(gameRepo, {
      unityBridge: bridgeForRelaunch,
      // Force darwin bundle resolution even on Linux CI by passing FakeUnity.app when darwin or inner binary otherwise
    });
    assert.equal(relaunchSeed.ok, true);
    if (process.platform === 'darwin') {
      assert.equal(relaunchSeed.relaunchedUnity, true);
      const markerDeadline = Date.now() + 3000;
      while (Date.now() < markerDeadline && !fs.existsSync(relaunchMarker)) {
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.equal(fs.existsSync(relaunchMarker), true);
      assert.match(fs.readFileSync(relaunchMarker, 'utf8'), /-projectPath/);
    }

    // Switch active BuildTarget in YAML from Android (13) -> iOS (9) and add 2 commits (> threshold 1):
    // Verify UWT003 flags BuildTarget drift AND Status Bar snapshot reports commit drift!
    writeFile(
      gameRepo,
      'Library/EditorUserBuildSettings.asset',
      '%YAML 1.1\n--- !u!114 &1\nEditorUserBuildSettings:\n  m_ActiveBuildTarget: 9\n'
    );
    writeFile(gameRepo, 'Assets/Commit1.txt', '1\n');
    execFileSync('git', ['-C', gameRepo, 'add', '.'], { stdio: 'ignore' });
    execFileSync('git', ['-C', gameRepo, 'commit', '-m', 'drift 1'], { stdio: 'ignore' });
    writeFile(gameRepo, 'Assets/Commit2.txt', '2\n');
    execFileSync('git', ['-C', gameRepo, 'add', '.'], { stdio: 'ignore' });
    execFileSync('git', ['-C', gameRepo, 'commit', '-m', 'drift 2'], { stdio: 'ignore' });

    const driftDoc = await diagnoseWorktreesAndUwt(gameRepo);
    const uwt003Drift = driftDoc.diagnostics.find((d) => d.code === 'UWT003');
    assert.equal(uwt003Drift.severity, 'warning');
    assert.match(uwt003Drift.message, /BuildTarget changed \(Android -> iOS\)/);
    assert.match(uwt003Drift.message, /2 commits behind HEAD/);

    const statusSnap = computeWorktreeStatusSnapshot(gameRepo);
    assert.equal(statusSnap.visible, true);
    assert.equal(statusSnap.commitsBehind, 2);
    assert.equal(statusSnap.driftExceeded, true);
    assert.match(statusSnap.buildTooltip('Saved 1.8 GB'), /Golden Drift: 2 commit\(s\) behind HEAD \(exceeds threshold 1/);
    assert.match(statusSnap.buildTooltip('Saved 1.8 GB'), /CoW Disk Savings: Saved 1\.8 GB/);

    // Test Zed CLI task flags in `monocle-mcp.js`: `--worktree-create`, `--worktree-open`, `--worktree-remove`
    const createCli = spawnSync(
      process.execPath,
      [mcpScript, '--project-path', gameRepo, '--worktree-create', '--branch', 'feat/zed-cli', '--no-open', '--json'],
      { encoding: 'utf8' }
    );
    assert.equal(createCli.status, 0, `createCli failed: ${createCli.stderr || createCli.stdout}`);
    const createdJson = JSON.parse(createCli.stdout);
    assert.equal(createdJson.ok, true);
    assert.equal(fs.existsSync(createdJson.targetPath), true);

    const openCli = spawnSync(
      process.execPath,
      [mcpScript, '--project-path', gameRepo, '--worktree-open', '--branch', 'feat/zed-cli', '--no-open', '--json'],
      { encoding: 'utf8' }
    );
    assert.equal(openCli.status, 0);
    assert.equal(JSON.parse(openCli.stdout).ok, true);

    // Verify `--worktree-remove` refuses when uncommitted/untracked user files exist, then succeeds once clean
    const dirtyScript = writeFile(createdJson.targetPath, 'Assets/UnsavedWork.cs', 'public class UnsavedWork {}\n');
    const refusedRemove = spawnSync(
      process.execPath,
      [mcpScript, '--project-path', gameRepo, '--worktree-remove', '--branch', 'feat/zed-cli', '--yes', '--json'],
      { encoding: 'utf8' }
    );
    assert.equal(refusedRemove.status, 1);
    assert.match(JSON.parse(refusedRemove.stdout).error, /uncommitted Git change/);
    fs.unlinkSync(dirtyScript);

    const removeCli = spawnSync(
      process.execPath,
      [mcpScript, '--project-path', gameRepo, '--worktree-remove', '--branch', 'feat/zed-cli', '--yes', '--json'],
      { encoding: 'utf8' }
    );
    assert.equal(removeCli.status, 0, `removeCli failed: ${removeCli.stderr || removeCli.stdout}`);
    assert.equal(JSON.parse(removeCli.stdout).ok, true);
    assert.equal(fs.existsSync(createdJson.targetPath), false);
  }
});
