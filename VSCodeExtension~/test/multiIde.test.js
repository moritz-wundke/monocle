'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  resolvePreferredUnityDebugConfigurations
} = require('../src/testing/unityTestController');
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
