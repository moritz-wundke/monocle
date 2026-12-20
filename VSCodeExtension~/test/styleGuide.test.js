'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const {
  syncStyleGuideOnDisk,
  disableAndCleanStyleGuideOnDisk,
  getStyleGuideContext
} = require('../src/style/styleSync');
const { verifyProjectStyle } = require('../src/style/styleVerifier');
const { scaffoldUpmPackageOnDisk } = require('../src/templates/packageWizard');

function makeTempDir(prefix = 'monocle-style-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(root, relPath, content) {
  const full = path.join(root, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
  return full;
}

function writeUnityMeta(assetFullPath, guid32) {
  fs.writeFileSync(
    `${assetFullPath}.meta`,
    `fileFormatVersion: 2\nguid: ${guid32}\n`,
    'utf8'
  );
}

function createFixtureUnityProject(baseDir) {
  const projectRoot = path.join(baseDir, 'TestGame');
  writeFile(
    projectRoot,
    'ProjectSettings/ProjectVersion.txt',
    'm_EditorVersion: 6000.0.42f1\n'
  );
  writeFile(
    projectRoot,
    'Packages/manifest.json',
    JSON.stringify(
      {
        dependencies: {
          'com.moritzwundke.monocle': '0.6.0'
        }
      },
      null,
      2
    ) + '\n'
  );

  // Create Assets/Scripts/Simulation/Studio.Simulation.asmdef + Editor assembly
  const simAsmPath = writeFile(
    projectRoot,
    'Assets/Scripts/Simulation/Studio.Simulation.asmdef',
    JSON.stringify(
      {
        name: 'Studio.Simulation',
        rootNamespace: 'Studio.Simulation',
        references: [],
        includePlatforms: [],
        excludePlatforms: []
      },
      null,
      2
    ) + '\n'
  );
  writeUnityMeta(path.join(projectRoot, 'Assets/Scripts'), '11111111111111111111111111111111');
  writeUnityMeta(
    path.join(projectRoot, 'Assets/Scripts/Simulation'),
    '22222222222222222222222222222222'
  );
  writeUnityMeta(simAsmPath, '33333333333333333333333333333333');

  const edAsmPath = writeFile(
    projectRoot,
    'Assets/Scripts/Editor/Studio.EditorTools.asmdef',
    JSON.stringify(
      {
        name: 'Studio.EditorTools',
        rootNamespace: 'Studio.EditorTools',
        references: ['GUID:33333333333333333333333333333333'],
        includePlatforms: ['Editor'],
        excludePlatforms: []
      },
      null,
      2
    ) + '\n'
  );
  writeUnityMeta(
    path.join(projectRoot, 'Assets/Scripts/Editor'),
    '44444444444444444444444444444444'
  );
  writeUnityMeta(edAsmPath, '55555555555555555555555555555555');

  return projectRoot;
}

test('Safe upgrade default: uninitialized project without Style Pack writes zero dotfiles', (t) => {
  const tmp = makeTempDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const projectRoot = createFixtureUnityProject(tmp);

  const summary = syncStyleGuideOnDisk(projectRoot, { appName: 'Cursor' });
  assert.equal(summary.active, false);
  assert.equal(summary.activationReason, 'disabled');
  assert.equal(fs.existsSync(path.join(projectRoot, '.editorconfig')), false);
  assert.equal(fs.existsSync(path.join(projectRoot, 'AGENTS.md')), false);
  assert.equal(fs.existsSync(path.join(projectRoot, 'CLAUDE.md')), false);
});

test('Zero-touch UPM Style Pack discovery, 4-layer precedence, non-destructive blocks & cleanup', (t) => {
  const tmp = makeTempDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const projectRoot = createFixtureUnityProject(tmp);

  // Pre-seed user-authored prose in AGENTS.md, CLAUDE.md, .editorconfig, and .gitignore
  writeFile(
    projectRoot,
    'AGENTS.md',
    '# TestGame Custom Overview\n\nKeep combat deterministic at 60Hz.\n'
  );
  writeFile(
    projectRoot,
    'CLAUDE.md',
    '# Developer Local Claude Notes\n\nUse concise diffs.\n'
  );
  writeFile(
    projectRoot,
    '.editorconfig',
    'root = true\n\n[*.shader]\nindent_size = 2\n'
  );
  writeFile(projectRoot, '.gitignore', '/Library/\n/Temp/\n');

  // Add two UPM Style Packs with priority 50 and priority 200 to verify precedence
  writeFile(
    projectRoot,
    'Packages/com.studio.base-style/package.json',
    JSON.stringify({ name: 'com.studio.base-style', version: '1.0.0' }, null, 2)
  );
  writeFile(
    projectRoot,
    'Packages/com.studio.base-style/MonocleStyle~/monocle.style.json',
    JSON.stringify(
      {
        schemaVersion: 1,
        id: 'com.studio.base-style',
        priority: 50,
        csharp: { editorConfig: 'base.editorconfig' },
        agentInstructions: { root: 'agents.rules.md' }
      },
      null,
      2
    )
  );
  writeFile(
    projectRoot,
    'Packages/com.studio.base-style/MonocleStyle~/base.editorconfig',
    'root = true\n[*.cs]\ndotnet_diagnostic.UNT0001.severity = suggestion\n'
  );
  writeFile(
    projectRoot,
    'Packages/com.studio.base-style/MonocleStyle~/agents.rules.md',
    '- Base studio rule: prefer struct messages.'
  );

  writeFile(
    projectRoot,
    'Packages/com.studio.strict-style/package.json',
    JSON.stringify({ name: 'com.studio.strict-style', version: '2.1.0' }, null, 2)
  );
  writeFile(
    projectRoot,
    'Packages/com.studio.strict-style/MonocleStyle~/monocle.style.json',
    JSON.stringify(
      {
        schemaVersion: 1,
        id: 'com.studio.strict-style',
        priority: 200,
        csharp: {
          editorConfig: 'strict.editorconfig',
          analyzers: ['Analyzers/Studio.Custom.Analyzers.dll']
        },
        agentInstructions: {
          root: 'strict.md',
          cursorGlobs: ['**/*.hlsl']
        },
        rigor: {
          rulesDir: 'Rigor/'
        }
      },
      null,
      2
    )
  );
  writeFile(
    projectRoot,
    'Packages/com.studio.strict-style/MonocleStyle~/strict.editorconfig',
    '[*.cs]\ndotnet_diagnostic.UNT0001.severity = error\n'
  );
  writeFile(
    projectRoot,
    'Packages/com.studio.strict-style/MonocleStyle~/strict.md',
    '- Strict studio rule: zero allocations in FixedUpdate.'
  );
  writeFile(
    projectRoot,
    'Packages/com.studio.strict-style/MonocleStyle~/Analyzers/Studio.Custom.Analyzers.dll',
    'fake-dll-bytes'
  );
  writeFile(
    projectRoot,
    'Packages/com.studio.strict-style/MonocleStyle~/Rigor/unity-invariants.wasm',
    'fake-wasm'
  );

  // Layer 3: Project-local overrides
  writeFile(
    projectRoot,
    'ProjectSettings/MonocleStyle.editorconfig',
    '[*.cs]\ndotnet_diagnostic.UNT0026.severity = error\n'
  );
  writeFile(
    projectRoot,
    'ProjectSettings/MonocleStyle.override.md',
    '- Project override: use FishNet network ticks.'
  );

  // Sync with forceAllTargets so Cursor, Windsurf, Copilot, Claude, and AGENTS.md are all projected
  const summary = syncStyleGuideOnDisk(projectRoot, {
    appName: 'Cursor',
    forceAllTargets: true
  });

  assert.equal(summary.active, true);
  assert.equal(summary.activationReason, 'upm-style-pack');
  assert.equal(summary.stylePackCount, 2);
  assert.deepEqual(
    summary.stylePacks.map((p) => p.id),
    ['com.studio.base-style', 'com.studio.strict-style']
  );

  // Verify AGENTS.md preserves custom header and layers rules in ascending priority order
  const agentsMd = fs.readFileSync(path.join(projectRoot, 'AGENTS.md'), 'utf8');
  assert.match(agentsMd, /# TestGame Custom Overview/);
  assert.match(agentsMd, /Keep combat deterministic at 60Hz\./);
  const baseIdx = agentsMd.indexOf('com.studio.base-style');
  const strictIdx = agentsMd.indexOf('com.studio.strict-style');
  const projIdx = agentsMd.indexOf('FishNet network ticks');
  assert.ok(baseIdx > 0 && strictIdx > baseIdx && projIdx > strictIdx);

  // Verify CLAUDE.md preserved user notes, added @AGENTS.md, and was NOT gitignored (since user-authored!)
  const claudeMd = fs.readFileSync(path.join(projectRoot, 'CLAUDE.md'), 'utf8');
  assert.match(claudeMd, /# Developer Local Claude Notes/);
  assert.match(claudeMd, /@AGENTS\.md/);

  const gitIgnore = fs.readFileSync(path.join(projectRoot, '.gitignore'), 'utf8');
  assert.match(gitIgnore, /\/Library\//);
  assert.match(gitIgnore, /\.monocle\//);
  assert.match(gitIgnore, /\.cursor\/rules\/monocle-unity-style\.mdc/);
  assert.doesNotMatch(gitIgnore, /^CLAUDE\.md$/m);

  // Verify .editorconfig preserved user [*.shader] section AFTER Monocle block and had only one root = true preamble
  const editorConfig = fs.readFileSync(path.join(projectRoot, '.editorconfig'), 'utf8');
  const rootMatches = editorConfig.match(/^\s*root\s*=\s*true/gim) || [];
  assert.equal(rootMatches.length, 1);
  const managedEndIdx = editorConfig.indexOf('# END MONOCLE:STYLE');
  const shaderSectionIdx = editorConfig.indexOf('[*.shader]');
  assert.ok(managedEndIdx > 0 && shaderSectionIdx > managedEndIdx);

  // Verify Monocle.globalconfig has `is_global = true` and priority 200 pack overrode UNT0001 to error
  const globalCfg = fs.readFileSync(
    path.join(projectRoot, 'Library/Monocle/Style/Monocle.globalconfig'),
    'utf8'
  );
  assert.match(globalCfg, /^is_global = true$/m);
  assert.match(globalCfg, /^dotnet_diagnostic\.UNT0001\.severity = error$/m);
  assert.match(globalCfg, /^dotnet_diagnostic\.UNT0026\.severity = error$/m);

  // Verify Cursor .mdc includes merged custom glob '**/*.hlsl'
  const cursorMdc = fs.readFileSync(
    path.join(projectRoot, '.cursor/rules/monocle-unity-style.mdc'),
    'utf8'
  );
  assert.match(cursorMdc, /\*\*\/\*\.hlsl/);

  // Verify .monocle/topology.json resolved GUID assembly reference & Rigor Wasm rule pack
  const topo = JSON.parse(
    fs.readFileSync(path.join(projectRoot, '.monocle/topology.json'), 'utf8')
  );
  assert.equal(topo.schemaVersion, 1);
  assert.equal(topo.unityVersion, '6000.0.42f1');
  const editorAsm = topo.assemblies.find((a) => a.name === 'Studio.EditorTools');
  assert.ok(editorAsm);
  assert.equal(editorAsm.isEditorOnly, true);
  assert.deepEqual(editorAsm.references, ['Studio.Simulation']);
  assert.equal(topo.rigorRulePacks.length, 1);
  assert.match(topo.rigorRulePacks[0], /unity-invariants\.wasm$/);

  // Disable & clean: user prose in AGENTS.md and CLAUDE.md must remain intact!
  disableAndCleanStyleGuideOnDisk(projectRoot);
  const cleanedAgents = fs.readFileSync(path.join(projectRoot, 'AGENTS.md'), 'utf8');
  assert.match(cleanedAgents, /# TestGame Custom Overview/);
  assert.doesNotMatch(cleanedAgents, /BEGIN MONOCLE:STYLE/);
  assert.equal(
    fs.existsSync(path.join(projectRoot, '.cursor/rules/monocle-unity-style.mdc')),
    false
  );
});

test('External Local (file:) UPM package outside projectRoot receives linked AGENTS.md rules', (t) => {
  const tmp = makeTempDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const projectRoot = createFixtureUnityProject(tmp);
  const externalPkgDir = path.join(tmp, 'shared-packages', 'com.studio.core');

  writeFile(
    externalPkgDir,
    'package.json',
    JSON.stringify({ name: 'com.studio.core', version: '0.3.0' }, null, 2) + '\n'
  );
  writeFile(
    projectRoot,
    'Packages/manifest.json',
    JSON.stringify(
      {
        dependencies: {
          'com.studio.core': 'file:../../shared-packages/com.studio.core'
        }
      },
      null,
      2
    ) + '\n'
  );

  const summary = syncStyleGuideOnDisk(projectRoot, {
    persistStylePatch: { enabled: true, preset: 'unity-modern' }
  });
  assert.equal(summary.active, true);

  const extAgentsPath = path.join(externalPkgDir, 'AGENTS.md');
  assert.equal(fs.existsSync(extAgentsPath), true);
  const extAgentsText = fs.readFileSync(extAgentsPath, 'utf8');
  assert.match(extAgentsText, /com\.studio\.core/);
  assert.match(extAgentsText, /TestGame\/AGENTS\.md/);
});

test('Built-in verifier catches read-only writes, missing/orphan/duplicate .meta GUIDs, rootNamespace mismatch, and UnityEditor leaks', async (t) => {
  const tmp = makeTempDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const projectRoot = createFixtureUnityProject(tmp);

  // 1. Valid script inside Studio.Simulation (with #if UNITY_EDITOR guarded UnityEditor using -> NO error!)
  const validScript = writeFile(
    projectRoot,
    'Assets/Scripts/Simulation/ValidSimSystem.cs',
    [
      '#if UNITY_EDITOR',
      'using UnityEditor;',
      '#endif',
      'namespace Studio.Simulation.Movement;',
      'public sealed class ValidSimSystem {}'
    ].join('\n')
  );
  writeUnityMeta(validScript, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');

  // 2. Broken script: wrong namespace + unguarded `using UnityEditor;` + missing .meta file + duplicate GUID on another file
  writeFile(
    projectRoot,
    'Assets/Scripts/Simulation/BrokenSimActor.cs',
    [
      'using UnityEditor;',
      'namespace WrongNamespace;',
      'public sealed class BrokenSimActor {}'
    ].join('\n')
  );
  // Intentionally omit BrokenSimActor.cs.meta -> MONOCLE002

  // 3. Duplicate GUID script -> MONOCLE003
  const dupScript = writeFile(
    projectRoot,
    'Assets/Scripts/Editor/DuplicateGuidTool.cs',
    'namespace Studio.EditorTools;\npublic static class DuplicateGuidTool {}\n'
  );
  writeUnityMeta(dupScript, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'); // Collides with ValidSimSystem.cs!

  // 4. Orphaned .meta file -> MONOCLE002
  writeFile(
    projectRoot,
    'Assets/Scripts/Simulation/DeletedGhost.cs.meta',
    'fileFormatVersion: 2\nguid: bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\n'
  );

  // 5. Read-only PackageCache target -> MONOCLE001
  const readOnlyTarget = writeFile(
    projectRoot,
    'Library/PackageCache/com.unity.timeline@1.8.7/Runtime/Timeline.cs',
    'namespace UnityEngine.Timeline {}'
  );

  const reportFull = await verifyProjectStyle(projectRoot, { runRigor: false });
  assert.equal(reportFull.passed, false);

  const codes = new Set(reportFull.diagnostics.map((d) => d.code));
  assert.ok(codes.has('MONOCLE002'), 'Expected missing/orphan .meta MONOCLE002');
  assert.ok(codes.has('MONOCLE003'), 'Expected duplicate .meta GUID MONOCLE003');
  assert.ok(codes.has('MONOCLE004'), 'Expected rootNamespace mismatch MONOCLE004');
  assert.ok(codes.has('MONOCLE005'), 'Expected unguarded UnityEditor leak MONOCLE005');

  // Ensure ValidSimSystem.cs had zero MONOCLE004/MONOCLE005 violations
  const validViolations = reportFull.diagnostics.filter((d) =>
    d.relativePath.endsWith('ValidSimSystem.cs')
  );
  assert.equal(validViolations.length, 0);

  // Scoped check against readOnlyTarget triggers MONOCLE001
  const reportRo = await verifyProjectStyle(projectRoot, {
    files: [readOnlyTarget],
    runRigor: false
  });
  assert.equal(reportRo.passed, false);
  assert.equal(reportRo.diagnostics[0].code, 'MONOCLE001');
});

test('Rigor CLI integration merges both native JSON and SARIF v2.1.0 outputs', async (t) => {
  if (process.platform === 'win32') return; // Mock shell executable uses POSIX shebang
  const tmp = makeTempDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const projectRoot = createFixtureUnityProject(tmp);

  const simScript = writeFile(
    projectRoot,
    'Assets/Scripts/Simulation/RngSim.cs',
    'namespace Studio.Simulation;\npublic sealed class RngSim {}\n'
  );
  writeUnityMeta(simScript, 'cccccccccccccccccccccccccccccccc');

  // Mock rigor binary emitting SARIF v2.1.0
  const mockRigorPath = path.join(tmp, 'mock-rigor');
  fs.writeFileSync(
    mockRigorPath,
    [
      '#!/usr/bin/env node',
      'if (process.argv.includes("--version")) { console.log("rigor 0.4.0"); process.exit(0); }',
      'console.log(JSON.stringify({',
      '  version: "2.1.0",',
      '  runs: [{',
      '    results: [{',
      '      ruleId: "RIGOR_DETERMINISM_001",',
      '      level: "error",',
      '      message: { text: "Banned non-deterministic API UnityEngine.Random in Studio.Simulation" },',
      '      locations: [{ physicalLocation: { artifactLocation: { uri: "Assets/Scripts/Simulation/RngSim.cs" }, region: { startLine: 2, startColumn: 8 } } }]',
      '    }]',
      '  }]',
      '}));',
      'process.exit(1);'
    ].join('\n'),
    { mode: 0o755 }
  );

  syncStyleGuideOnDisk(projectRoot, {
    persistStylePatch: {
      enabled: true,
      verifier: {
        provider: 'rigor',
        rigorBinaryPath: mockRigorPath
      }
    }
  });

  const res = await verifyProjectStyle(projectRoot);
  assert.equal(res.rigor.installed, true);
  assert.equal(res.rigor.executed, true);
  assert.equal(res.passed, false);
  const rigorDiag = res.diagnostics.find((d) => d.code === 'RIGOR_DETERMINISM_001');
  assert.ok(rigorDiag);
  assert.equal(rigorDiag.source, 'rigor');
  assert.equal(rigorDiag.line, 2);
});

test('MCP CLI & JSON-RPC stdio expose style tools, resources, prompts, and package wizard MonocleStyle~', async (t) => {
  const tmp = makeTempDir();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const projectRoot = createFixtureUnityProject(tmp);

  // Scaffold a new Embedded UPM Style Pack using packageWizard
  const pkgDir = path.join(projectRoot, 'Packages', 'com.testgame.standards');
  scaffoldUpmPackageOnDisk({
    projectRoot,
    packageDir: pkgDir,
    packageId: 'com.testgame.standards',
    displayName: 'TestGame Standards',
    assemblyPrefix: 'TestGame.Standards',
    modules: {
      runtime: false,
      editor: false,
      editmodeTests: false,
      stylePack: true
    }
  });
  assert.equal(
    fs.existsSync(path.join(pkgDir, 'MonocleStyle~', 'monocle.style.json')),
    true
  );

  const mcpScript = path.resolve(__dirname, '..', 'monocle-mcp.js');

  // 1. One-shot CLI --list-tools
  const listOut = JSON.parse(
    execFileSync(
      process.execPath,
      [mcpScript, '--project-path', projectRoot, '--list-tools'],
      { encoding: 'utf8' }
    )
  );
  const toolNames = listOut.tools.map((tool) => tool.name);
  assert.ok(toolNames.includes('unity_get_style_guide'));
  assert.ok(toolNames.includes('unity_verify_style'));

  // 2. One-shot CLI --tool unity_get_style_guide
  const sgOut = JSON.parse(
    execFileSync(
      process.execPath,
      [
        mcpScript,
        '--project-path',
        projectRoot,
        '--tool',
        'unity_get_style_guide',
        '--args',
        JSON.stringify({
          filePath: 'Assets/Scripts/Simulation/NewSystem.cs',
          syncOnDisk: true
        })
      ],
      { encoding: 'utf8' }
    )
  );
  assert.equal(sgOut.success, true);
  assert.equal(sgOut.data.active, true);
  assert.equal(sgOut.data.assemblyContext.name, 'Studio.Simulation');
  assert.equal(sgOut.data.assemblyContext.rootNamespace, 'Studio.Simulation');
  assert.equal(sgOut.data.assemblyContext.isEditorOnly, false);

  // 3. Stdio JSON-RPC resources/list, resources/read, prompts/list, prompts/get
  const rpcResponses = await new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [mcpScript, '--project-path', projectRoot], {
      stdio: ['pipe', 'pipe', 'pipe']
    });
    const collected = [];
    let buf = '';
    proc.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) collected.push(JSON.parse(line));
        if (collected.length === 4) {
          proc.stdin.end();
        }
      }
    });
    proc.on('error', reject);
    proc.on('close', () => resolve(collected));

    const requests = [
      { jsonrpc: '2.0', id: 1, method: 'resources/list', params: {} },
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'resources/read',
        params: { uri: 'monocle://project/topology' }
      },
      { jsonrpc: '2.0', id: 3, method: 'prompts/list', params: {} },
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'prompts/get',
        params: {
          name: 'unity-style-guide',
          arguments: { filePath: 'Assets/Scripts/Editor/MyInspector.cs' }
        }
      }
    ];
    for (const req of requests) {
      proc.stdin.write(`${JSON.stringify(req)}\n`);
    }
  });

  assert.equal(rpcResponses.length, 4);
  const resUris = rpcResponses[0].result.resources.map((r) => r.uri);
  assert.ok(resUris.includes('monocle://project/style-guide'));
  assert.ok(resUris.includes('monocle://project/topology'));

  const topoFromMcp = JSON.parse(rpcResponses[1].result.contents[0].text);
  assert.equal(topoFromMcp.schemaVersion, 1);

  assert.equal(rpcResponses[2].result.prompts[0].name, 'unity-style-guide');
  assert.match(
    rpcResponses[3].result.messages[0].content.text,
    /Studio\.EditorTools/
  );
});
