'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { resolveTargetedTestFilter } = require('../src/agent/mcpTools');
const { AsmdefIndex } = require('../src/asmdef/asmdefIndex');
const {
  fsPathToFileUri,
  MonocleLanguageServer
} = require('../src/lsp/monocleLanguageServer');

function makeTempProject() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'monocle-lsp-test-')));
  const projectRoot = path.join(base, 'UnityGame');
  fs.mkdirSync(path.join(projectRoot, 'Assets', 'Runtime'), { recursive: true });
  fs.mkdirSync(path.join(projectRoot, 'Assets', 'Tests', 'EditMode'), { recursive: true });
  fs.mkdirSync(path.join(projectRoot, 'Assets', 'Tests', 'PlayMode'), { recursive: true });
  fs.mkdirSync(path.join(projectRoot, 'Assets', 'Scenes'), { recursive: true });
  fs.mkdirSync(path.join(projectRoot, 'Packages', 'com.studio.core', 'Runtime'), { recursive: true });
  fs.mkdirSync(path.join(projectRoot, 'ProjectSettings'), { recursive: true });
  fs.mkdirSync(path.join(projectRoot, 'Library', 'Monocle'), { recursive: true });

  fs.writeFileSync(
    path.join(projectRoot, 'Packages', 'com.studio.core', 'package.json'),
    JSON.stringify({ name: 'com.studio.core', displayName: 'Studio Core', version: '1.2.0' }, null, 2),
    'utf8'
  );

  fs.writeFileSync(
    path.join(projectRoot, 'ProjectSettings', 'ProjectVersion.txt'),
    'm_EditorVersion: 6000.0.74f1\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(projectRoot, 'ProjectSettings', 'TagManager.asset'),
    '%YAML 1.1\nTagManager:\n  tags:\n  - BossEnemy\n  layers:\n  - Default\n  - Water\n  m_SortingLayers:\n  - name: Default\n  - name: Foreground\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(projectRoot, 'ProjectSettings', 'EditorBuildSettings.asset'),
    '%YAML 1.1\nEditorBuildSettings:\n  m_Scenes:\n  - enabled: 1\n    path: Assets/Scenes/MainArena.unity\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(projectRoot, 'ProjectSettings', 'InputManager.asset'),
    '%YAML 1.1\nInputManager:\n  m_Axes:\n  - serializedVersion: 3\n    m_Name: FirePrimary\n',
    'utf8'
  );

  // Studio.Core assembly + .meta GUID
  const coreAsmdefPath = path.join(
    projectRoot,
    'Packages',
    'com.studio.core',
    'Runtime',
    'Studio.Core.asmdef'
  );
  fs.writeFileSync(
    coreAsmdefPath,
    JSON.stringify({ name: 'Studio.Core', rootNamespace: 'Studio.Core' }, null, 2),
    'utf8'
  );
  fs.writeFileSync(
    `${coreAsmdefPath}.meta`,
    'fileFormatVersion: 2\nguid: 11112222333344445555666677778888\n',
    'utf8'
  );

  // EditMode & PlayMode .asmdef files
  fs.writeFileSync(
    path.join(projectRoot, 'Assets', 'Tests', 'EditMode', 'Game.EditMode.Tests.asmdef'),
    JSON.stringify(
      {
        name: 'Game.EditMode.Tests',
        includePlatforms: ['Editor'],
        optionalUnityReferences: ['TestAssemblies']
      },
      null,
      2
    ),
    'utf8'
  );
  fs.writeFileSync(
    path.join(projectRoot, 'Assets', 'Tests', 'PlayMode', 'Game.PlayMode.Tests.asmdef'),
    JSON.stringify(
      {
        name: 'Game.PlayMode.Tests',
        includePlatforms: [],
        optionalUnityReferences: ['TestAssemblies']
      },
      null,
      2
    ),
    'utf8'
  );

  // UPM index
  fs.writeFileSync(
    path.join(projectRoot, 'Library', 'Monocle', 'upm-packages.json'),
    JSON.stringify(
      {
        schemaVersion: 2,
        projectName: 'UnityGame',
        projectRoot,
        unityVersion: '6000.0.74f1',
        packages: [
          {
            name: 'com.studio.core',
            displayName: 'Studio Core',
            version: '1.2.0',
            source: 'Embedded',
            isReadOnly: false,
            isDirectDependency: true,
            resolvedPath: path.join(projectRoot, 'Packages', 'com.studio.core')
          }
        ],
        assemblies: []
      },
      null,
      2
    ),
    'utf8'
  );

  return { base, projectRoot };
}

test('resolveTargetedTestFilter auto-detects EditMode/PlayMode, cursor symbol, body line, and symlinked UPM scripts', () => {
  const { base, projectRoot } = makeTempProject();
  try {
    const editTestScript = path.join(
      projectRoot,
      'Assets',
      'Tests',
      'EditMode',
      'InventoryTests.cs'
    );
    fs.writeFileSync(
      editTestScript,
      [
        'using NUnit.Framework;',
        '',
        'namespace Game.Tests',
        '{',
        '    [TestFixture]',
        '    public sealed class InventoryTests',
        '    {',
        '        [Test]',
        '        public void AddItem_IncreasesCount()',
        '        {',
        '            int count = 1;',
        '            Assert.AreEqual(1, count);',
        '        }',
        '',
        '        [TestCase(1)]',
        '        [TestCase(2)]',
        '        public void RemoveItem_Parameterized(int amount)',
        '        {',
        '            Assert.Greater(amount, 0);',
        '        }',
        '    }',
        '}',
        ''
      ].join('\n'),
      'utf8'
    );

    const playTestScript = path.join(
      projectRoot,
      'Assets',
      'Tests',
      'PlayMode',
      'CombatPlayTests.cs'
    );
    fs.writeFileSync(
      playTestScript,
      [
        'using System.Collections;',
        'using UnityEngine.TestTools;',
        '',
        'public sealed class CombatPlayTests',
        '{',
        '    [UnityTest]',
        '    public IEnumerator SpawnHero_WaitsOneFrame()',
        '    {',
        '        yield return null;',
        '    }',
        '}',
        ''
      ].join('\n'),
      'utf8'
    );

    const asmIndex = new AsmdefIndex();
    asmIndex.rebuild(projectRoot, { packages: [], assemblies: [] }, new Map());

    // 1. Direct method symbol match
    const bySymbol = resolveTargetedTestFilter({
      root: projectRoot,
      asmdefIndex: asmIndex,
      scriptPath: editTestScript,
      symbolName: 'AddItem_IncreasesCount'
    });
    assert.equal(bySymbol.testMode, 'EditMode');
    assert.equal(bySymbol.scope, 'method');
    assert.deepEqual(bySymbol.testNames, ['Game.Tests.InventoryTests.AddItem_IncreasesCount']);

    // 2. Cursor inside method body (on `Assert.AreEqual` at 1-based line 12 where $ZED_SYMBOL is "AreEqual")
    const byBodyLine = resolveTargetedTestFilter({
      root: projectRoot,
      asmdefIndex: asmIndex,
      scriptPath: editTestScript,
      symbolName: 'AreEqual',
      line: 12
    });
    assert.equal(byBodyLine.scope, 'method');
    assert.deepEqual(byBodyLine.testNames, ['Game.Tests.InventoryTests.AddItem_IncreasesCount']);

    // 3. Parameterized [TestCase] method produces regex groupNames matching all parameter rows
    const parameterized = resolveTargetedTestFilter({
      root: projectRoot,
      asmdefIndex: asmIndex,
      scriptPath: editTestScript,
      symbolName: 'RemoveItem_Parameterized'
    });
    assert.equal(parameterized.scope, 'method');
    assert.ok(Array.isArray(parameterized.groupNames));
    assert.match('Game.Tests.InventoryTests.RemoveItem_Parameterized(2)', new RegExp(parameterized.groupNames[0]));

    // 4. PlayMode .asmdef + symlinked script path (simulating Zed's `UPM Packages` worktree hub)
    const hubDir = path.join(base, 'UPM Packages');
    fs.mkdirSync(hubDir, { recursive: true });
    const symlinkDir = path.join(hubDir, '[UPM] PlayMode Link');
    fs.symlinkSync(path.dirname(playTestScript), symlinkDir);

    const viaSymlink = resolveTargetedTestFilter({
      root: projectRoot,
      asmdefIndex: asmIndex,
      scriptPath: path.join(symlinkDir, 'CombatPlayTests.cs')
    });
    assert.equal(viaSymlink.testMode, 'PlayMode');
    assert.equal(viaSymlink.scope, 'script');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('MonocleLanguageServer serves .asmdef GUID inlay hints/diagnostics, C# test/refactor/event actions, magic strings, YAML usages, and .meta rename sync', async () => {
  const { base, projectRoot } = makeTempProject();
  const notifications = [];

  // Create a MonoBehaviour script + .meta + referencing .unity Scene
  const playerScript = path.join(projectRoot, 'Assets', 'Runtime', 'PlayerController.cs');
  const playerText = [
    'using UnityEngine;',
    '',
    'public class PlayerController : MonoBehaviour',
    '{',
    '    [SerializeField] private int maxHealth = 100;',
    '',
    '    private void Start()',
    '    {',
    '        gameObject.CompareTag("");',
    '    }',
    '',
    '    public void OnJumpPressed()',
    '    {',
    '    }',
    '}',
    ''
  ].join('\n');
  fs.writeFileSync(playerScript, playerText, 'utf8');
  fs.writeFileSync(
    `${playerScript}.meta`,
    'fileFormatVersion: 2\nguid: aaaabbbbccccddddeeeeffff00001111\n',
    'utf8'
  );

  fs.writeFileSync(
    path.join(projectRoot, 'Assets', 'Scenes', 'MainArena.unity'),
    [
      '%YAML 1.1',
      '%TAG !u! tag:unity3d.com,2011:',
      '--- !u!1 &100',
      'GameObject:',
      '  m_Component:',
      '  - component: {fileID: 101}',
      '  - component: {fileID: 102}',
      '  m_Name: HeroRoot',
      '--- !u!4 &101',
      'Transform:',
      '  m_GameObject: {fileID: 100}',
      '  m_Father: {fileID: 0}',
      '--- !u!114 &102',
      'MonoBehaviour:',
      '  m_GameObject: {fileID: 100}',
      '  m_Script: {fileID: 11500000, guid: aaaabbbbccccddddeeeeffff00001111, type: 3}',
      ''
    ].join('\n'),
    'utf8'
  );

  // Verify hub discovery via `.zed/monocle-project.json`
  const fakeHub = path.join(base, 'ZedHub', 'UPM Packages');
  fs.mkdirSync(path.join(fakeHub, '.zed'), { recursive: true });
  fs.writeFileSync(
    path.join(fakeHub, '.zed', 'monocle-project.json'),
    JSON.stringify({ projectRoot }),
    'utf8'
  );

  const server = new MonocleLanguageServer({
    sendNotification: (method, params) => notifications.push({ method, params })
  });

  try {
    const initRes = await server.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        rootUri: fsPathToFileUri(fakeHub)
      }
    });
    assert.equal(server.getProjectRoot(), fs.realpathSync(projectRoot));
    assert.equal(initRes.result.capabilities.inlayHintProvider, true);

    // 1. `.asmdef` GUID inlay hints, diagnostics & GUID -> Name code action
    const gameAsmdef = path.join(projectRoot, 'Assets', 'Runtime', 'Game.Runtime.asmdef');
    const gameAsmdefUri = fsPathToFileUri(gameAsmdef);
    const gameAsmdefText = JSON.stringify(
      {
        name: 'WrongName',
        references: ['GUID:11112222333344445555666677778888']
      },
      null,
      2
    );
    fs.writeFileSync(gameAsmdef, gameAsmdefText, 'utf8');

    await server.handleMessage({
      jsonrpc: '2.0',
      method: 'textDocument/didOpen',
      params: {
        textDocument: {
          uri: gameAsmdefUri,
          languageId: 'json',
          version: 1,
          text: gameAsmdefText
        }
      }
    });

    const pubDiag = notifications.find((n) => n.method === 'textDocument/publishDiagnostics');
    assert.ok(pubDiag);
    assert.ok(pubDiag.params.diagnostics.some((d) => d.code === 'monocle.asmdef.nameMismatch'));

    const asmHints = await server.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'textDocument/inlayHint',
      params: { textDocument: { uri: gameAsmdefUri } }
    });
    assert.equal(asmHints.result.length, 1);
    assert.equal(asmHints.result[0].label, '/* Studio.Core */');

    const asmActions = await server.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'textDocument/codeAction',
      params: {
        textDocument: { uri: gameAsmdefUri },
        range: { start: { line: 3, character: 10 }, end: { line: 3, character: 10 } }
      }
    });
    assert.ok(
      asmActions.result.some((a) => a.title.includes("Convert GUID Reference to Readable Name ('Studio.Core')"))
    );
    assert.ok(
      asmActions.result.some((a) => a.title.includes("Rename Assembly 'name' to 'Game.Runtime'"))
    );

    // 2. C# YAML usage inlay hints, `[FormerlySerializedAs]` refactor, lifecycle generator, magic strings & docs hover
    const playerUri = fsPathToFileUri(playerScript);
    await server.handleMessage({
      jsonrpc: '2.0',
      method: 'textDocument/didOpen',
      params: {
        textDocument: {
          uri: playerUri,
          languageId: 'csharp',
          version: 1,
          text: playerText
        }
      }
    });

    const csHints = await server.handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'textDocument/inlayHint',
      params: { textDocument: { uri: playerUri } }
    });
    assert.ok(csHints.result.some((h) => h.label === '/* 1 Unity asset usage */'));
    assert.ok(csHints.result.some((h) => h.label === '/* Unity event */'));

    const fieldActions = await server.handleMessage({
      jsonrpc: '2.0',
      id: 5,
      method: 'textDocument/codeAction',
      params: {
        textDocument: { uri: playerUri },
        range: { start: { line: 4, character: 15 }, end: { line: 4, character: 15 } }
      }
    });
    assert.ok(
      fieldActions.result.some((a) => a.title.includes('Add [FormerlySerializedAs("maxHealth")]'))
    );
    assert.ok(
      fieldActions.result.some((a) => a.title.includes('Generate Unity Event: private void Awake()'))
    );

    const tagCompletions = await server.handleMessage({
      jsonrpc: '2.0',
      id: 6,
      method: 'textDocument/completion',
      params: {
        textDocument: { uri: playerUri },
        position: { line: 8, character: 31 }
      }
    });
    assert.ok(tagCompletions.result.some((item) => item.label === 'BossEnemy'));

    const docsHover = await server.handleMessage({
      jsonrpc: '2.0',
      id: 7,
      method: 'textDocument/hover',
      params: {
        textDocument: { uri: playerUri },
        position: { line: 2, character: 34 } // `MonoBehaviour`
      }
    });
    assert.ok(docsHover.result);
    assert.match(docsHover.result.contents.value, /docs\.unity3d\.com\/6000\.0/);

    // 3. C# NUnit test Code Actions & CodeLens
    const testScript = path.join(projectRoot, 'Assets', 'Tests', 'EditMode', 'SmokeTests.cs');
    const testText = [
      'using NUnit.Framework;',
      'public class SmokeTests',
      '{',
      '    [Test]',
      '    public void Boot_Succeeds() {}',
      '}',
      ''
    ].join('\n');
    fs.writeFileSync(testScript, testText, 'utf8');
    const testUri = fsPathToFileUri(testScript);

    const testLenses = await server.handleMessage({
      jsonrpc: '2.0',
      id: 8,
      method: 'textDocument/codeLens',
      params: { textDocument: { uri: testUri } }
    });
    assert.equal(testLenses.result.length, 2);

    const testActions = await server.handleMessage({
      jsonrpc: '2.0',
      id: 9,
      method: 'textDocument/codeAction',
      params: {
        textDocument: { uri: testUri },
        range: { start: { line: 4, character: 10 }, end: { line: 4, character: 10 } }
      }
    });
    assert.ok(testActions.result.some((a) => a.title.includes("Run Unity Test 'Boot_Succeeds' (EditMode)")));

    // 4. `workspace/didRenameFiles` moves companion `.meta` automatically
    const renamedScript = path.join(projectRoot, 'Assets', 'Runtime', 'HeroController.cs');
    fs.renameSync(playerScript, renamedScript);
    await server.handleMessage({
      jsonrpc: '2.0',
      method: 'workspace/didRenameFiles',
      params: {
        files: [{ oldUri: playerUri, newUri: fsPathToFileUri(renamedScript) }]
      }
    });
    assert.equal(fs.existsSync(`${playerScript}.meta`), false);
    assert.equal(fs.existsSync(`${renamedScript}.meta`), true);
  } finally {
    server.dispose();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('ZedExtension~ ships valid extension.toml, Rust WASM crate, and Unity C#/.asmdef snippet files', () => {
  const zedExtRoot = path.resolve(__dirname, '..', '..', 'ZedExtension~');
  const toml = fs.readFileSync(path.join(zedExtRoot, 'extension.toml'), 'utf8');
  assert.match(toml, /id\s*=\s*"monocle-unity"/);
  assert.match(toml, /\[language_servers\.monocle-unity-lsp\]/);

  const csharpSnippets = JSON.parse(
    fs.readFileSync(path.join(zedExtRoot, 'snippets', 'csharp.json'), 'utf8')
  );
  assert.ok(csharpSnippets['Unity MonoBehaviour']);
  assert.ok(csharpSnippets['Unity EditMode Test Fixture']);

  const jsonSnippets = JSON.parse(
    fs.readFileSync(path.join(zedExtRoot, 'snippets', 'json.json'), 'utf8')
  );
  assert.ok(jsonSnippets['Unity Runtime Assembly Definition (.asmdef)']);
  assert.equal(fs.existsSync(path.join(zedExtRoot, 'src', 'lib.rs')), true);

  // Precompiled universal wasm32-wasip2 WebAssembly component for one-click install from Unity (zero Rust required)
  const wasmPath = path.join(zedExtRoot, 'extension.wasm');
  assert.equal(fs.existsSync(wasmPath), true, 'Expected precompiled ZedExtension~/extension.wasm');
  const wasmBytes = fs.readFileSync(wasmPath);
  assert.equal(wasmBytes.subarray(0, 8).toString('hex'), '0061736d0d000100');
  const apiMarker = Buffer.from('zed:api-version', 'ascii');
  const apiIdx = wasmBytes.indexOf(apiMarker);
  assert.ok(apiIdx > 0, 'Expected zed:api-version custom section in extension.wasm');
  assert.equal(
    wasmBytes.subarray(apiIdx + apiMarker.length, apiIdx + apiMarker.length + 6).toString('hex'),
    '000000070000'
  );
});

test('monocle-mcp.js CLI handles shell-safe Zed task flags, ZED_FILE/ZED_SYMBOL env vars with spaces/brackets, and zsh quote-stripped --args fallback', () => {
  const { spawnSync } = require('node:child_process');
  const {
    parseCliArgv,
    parseToolArgsFlexible,
    buildEffectiveToolArgs
  } = require('../monocle-mcp');

  // 1. Direct unit check of `--from-zed-cursor` with spaces, emoji, brackets & parentheses in ZED_FILE
  const complexZedPath =
    '/Users/dev/Library/Application Support/Monocle/ZedWorkspaces/game-a1b2/UPM Packages/[UPM] 🔒 Unity UI (com.unity.ugui)/Tests/ButtonTests.cs';
  const cursorOpts = parseCliArgv([
    '--tool',
    'unity_run_tests',
    '--from-zed-cursor',
    '--format',
    'human'
  ]);
  const builtCursorArgs = buildEffectiveToolArgs(cursorOpts, {
    ZED_FILE: complexZedPath,
    ZED_SYMBOL: 'OnClick_InvokesHandler',
    ZED_ROW: '58'
  });
  assert.equal(cursorOpts.outputFormat, 'human');
  assert.equal(builtCursorArgs.scriptPath, complexZedPath);
  assert.equal(builtCursorArgs.symbolName, 'OnClick_InvokesHandler');
  assert.equal(builtCursorArgs.line, '58');

  // 2. Fallback parser recovers zsh quote-stripped `{testMode:EditMode}` and `{level:warning,limit:80}`
  assert.deepEqual(parseToolArgsFlexible('{testMode:EditMode}'), {
    testMode: 'EditMode'
  });
  assert.deepEqual(parseToolArgsFlexible('{level:warning,limit:80}'), {
    level: 'warning',
    limit: 80
  });

  // 3. End-to-end `/bin/zsh -c` execution matching Zed's task runner (both new `--test-mode` flags and legacy unquoted JSON)
  const { base, projectRoot } = makeTempProject();
  try {
    const mcpScript = path.resolve(__dirname, '..', 'monocle-mcp.js');

    const flagRun = spawnSync(
      process.execPath,
      [
        mcpScript,
        '--project-path',
        projectRoot,
        '--tool',
        'unity_run_tests',
        '--test-mode',
        'EditMode',
        '--format',
        'human'
      ],
      { encoding: 'utf8' }
    );
    assert.equal(flagRun.status, 0, flagRun.stderr || flagRun.stdout);
    assert.match(flagRun.stdout, /Running Unity tests \(EditMode\)/);

    if (process.platform !== 'win32' && fs.existsSync('/bin/zsh')) {
      const zshLegacy = spawnSync(
        '/bin/zsh',
        [
          '-c',
          `"${process.execPath}" "${mcpScript}" --project-path "${projectRoot}" --tool unity_run_tests --args {"testMode":"EditMode"}`
        ],
        { encoding: 'utf8' }
      );
      assert.equal(zshLegacy.status, 0, zshLegacy.stderr || zshLegacy.stdout);
      const parsedOut = JSON.parse(zshLegacy.stdout);
      assert.equal(parsedOut.success, true);
      assert.equal(parsedOut.data.resolvedFilter.testMode, 'EditMode');
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

