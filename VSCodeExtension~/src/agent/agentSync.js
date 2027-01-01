const fs = require('fs');
const path = require('path');
const {
  readJsonSafe,
  normalizeFsPath,
  toPathKey,
  pathsEqual,
  loadUpmIndex,
  loadMonocleConfig
} = require('../upmIndexLoader');
const { AsmdefIndex } = require('../asmdef/asmdefIndex');
const { readSerializationMode } = require('../yaml/yamlUsageIndex');
const {
  detectUnityCli,
  readProjectUnityVersion
} = require('./unityCliIntegration');
const { syncStyleGuideOnDisk } = require('../style/styleSync');
const {
  inspectGitWorktreeState,
  classifyManifestFileDependencies,
  loadWorktreesConfig
} = require('../worktree/worktreeUtils');
const { syncWorktreeAgentHooksOnDisk } = require('../worktree/uwtManager');

const MCP_BUNDLE_REL_DIR = 'Library/Monocle/mcp';
const MCP_ENTRY_REL_PATH = 'Library/Monocle/mcp/monocle-mcp.js';
const AGENT_CONTEXT_REL_PATH = 'Library/Monocle/agent-context.md';
const AGENT_STATUS_REL_PATH = 'Library/Monocle/agent-status.json';
const HARVEST_MANIFEST_REL_PATH = 'Library/Monocle/harvested-skills.json';
const HARVEST_MARKER_FILENAME = '.monocle-harvested.json';
const BUILTIN_SKILL_NAME = 'monocle-unity';

function writeTextIfChanged(filePath, content) {
  if (fs.existsSync(filePath)) {
    try {
      if (fs.readFileSync(filePath, 'utf8') === content) return false;
    } catch {
      // Proceed to overwrite
    }
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
  return true;
}

function copyFileIfChanged(srcPath, destPath) {
  const srcBuf = fs.readFileSync(srcPath);
  if (fs.existsSync(destPath)) {
    try {
      const st = fs.statSync(destPath);
      if (st.size === srcBuf.length) {
        const dstBuf = fs.readFileSync(destPath);
        if (srcBuf.equals(dstBuf)) return false;
      }
    } catch {
      // Proceed to write
    }
  }
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(destPath, srcBuf);
  return true;
}

function syncDirectoryFiles(sourceDir, destDir, { skipMetaFiles = true, preservedExtraFileName = null } = {}) {
  fs.mkdirSync(destDir, { recursive: true });
  const expectedKeys = new Set();

  const walkCopy = (currSrc) => {
    let entries = [];
    try {
      entries = fs.readdirSync(currSrc, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.name || entry.name === '.git' || entry.name === 'node_modules') continue;
      if (skipMetaFiles && entry.name.toLowerCase().endsWith('.meta')) continue;
      const srcFull = path.join(currSrc, entry.name);
      const rel = path.relative(sourceDir, srcFull);
      const dstFull = path.join(destDir, rel);
      if (entry.isDirectory()) {
        walkCopy(srcFull);
      } else if (entry.isFile()) {
        expectedKeys.add(toPathKey(dstFull));
        copyFileIfChanged(srcFull, dstFull);
      }
    }
  };
  walkCopy(sourceDir);

  if (preservedExtraFileName) {
    expectedKeys.add(toPathKey(path.join(destDir, preservedExtraFileName)));
  }

  const walkPrune = (currDst) => {
    let entries = [];
    try {
      entries = fs.readdirSync(currDst, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(currDst, entry.name);
      if (entry.isDirectory()) {
        walkPrune(full);
      } else if (entry.isFile() && !expectedKeys.has(toPathKey(full))) {
        try {
          fs.unlinkSync(full);
        } catch {
          // Ignore
        }
      }
    }
  };
  walkPrune(destDir);
}

function getShortPackageSlug(packageName) {
  if (!packageName || !packageName.trim()) return 'package';
  const parts = packageName.trim().split('.').filter(Boolean);
  if (parts.length >= 3) {
    return parts.slice(2).join('-');
  }
  return parts[parts.length - 1] || packageName;
}

function sanitizeSkillFolderName(raw) {
  if (!raw || !String(raw).trim()) return '';
  return String(raw)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function buildWorkspaceAgentRulesMarkdown() {
  return (
    '# Monocle Unity Workspace Rules\n\n' +
    '- Read `AGENTS.md` (when present) and `Library/Monocle/agent-context.md` (or call `unity_project_overview` / `unity_get_style_guide` from `monocle-unity` MCP) to locate UPM packages (`Packages/`, external `file:` repositories, and read-only `Library/PackageCache/` paths), `.asmdef` assembly boundaries, and C# coding conventions.\n' +
    '- Never edit files inside `Library/PackageCache/` or built-in Unity Editor folders directly; embed a UPM package copy into `Packages/` first if edits are needed.\n' +
    '- Preserve Unity `.meta` GUIDs: use `unity_move_or_delete_asset` (or move/delete the companion `.meta` file alongside any tracked asset or folder in `Assets/` and editable packages).\n' +
    '- After editing C# scripts, `.asmdef` files, or UPM dependencies, run `unity_verify_style` or `unity_refresh_and_compile` from `monocle-unity` MCP to verify style, `.meta` pairing, and compilation cleanly.\n'
  );
}

function buildMonocleUnitySkillMarkdown() {
  return (
    '---\n' +
    'name: monocle-unity\n' +
    "description: Navigate, compile, test, inspect Scene/Prefab YAML usages, manage UPM packages, and drive the Unity Editor safely using Monocle's agent context map, monocle-unity MCP server, and Unity CLI.\n" +
    '---\n\n' +
    '# Monocle Unity Project & UPM Workflow\n\n' +
    'This Unity workspace is managed by **Monocle** (`com.moritzwundke.monocle`). Use these workflows whenever inspecting packages, editing C# scripts/assemblies, refactoring serialized fields, running NUnit tests, or installing UPM packages.\n\n' +
    '## 1. Orient First (`Library/Monocle/agent-context.md`)\n' +
    '- Read `Library/Monocle/agent-context.md` (or call `unity_project_overview` via `monocle-unity` MCP) before searching blindly.\n' +
    '- External `Local` (`file:...`) UPM packages live outside the Unity project root folder — `agent-context.md` and `Library/Monocle/upm-packages.json` list every package\'s exact `resolvedPath` and whether it is **writable** (`Local`, `Embedded`) or **read-only** (`Registry`, `Git`, `BuiltIn` under `Library/PackageCache/`).\n' +
    '- Never modify files inside `Library/PackageCache/` directly.\n\n' +
    '## 2. Prefer `monocle-unity` MCP Tools (Unity 2021.3+ & Offline Fallback)\n' +
    '- **`unity_project_overview` / `unity_list_upm_packages`**: Full project state, Unity version, render pipeline, and UPM package paths/dependencies.\n' +
    '- **`unity_refresh_and_compile`**: Triggers `AssetDatabase.Refresh()` in the live Unity Editor, waits for script compilation and Domain Reload to finish, and returns structured `CS####` compiler errors and warnings.\n' +
    '- **`unity_get_console_logs`**: Reads buffered Unity Console errors, exceptions, warnings, and logs (falls back to `Editor.log` / Safe Mode diagnostics when Unity is offline or stuck in Safe Mode).\n' +
    '- **`unity_run_tests`**: Discovers or executes EditMode and PlayMode NUnit tests in the warm Unity Editor in ~1s with full stack traces.\n' +
    '- **`unity_find_yaml_usages`**: Queries Monocle\'s Force-Text `.unity`, `.prefab`, `.asset`, and `.controller` index for MonoBehaviour/ScriptableObject script usages and `UnityEvent` callbacks before renaming or deleting code.\n' +
    '- **`unity_inspect_assemblies`**: Validates `.asmdef` / `.asmref` graphs for circular dependencies, Editor/Runtime leaks, unresolved GUIDs, and missing UPM `package.json` dependencies.\n' +
    '- **`unity_search_upm_packages` / `unity_manage_upm_packages`**: Searches Unity Registry & OpenUPM and adds/removes UPM packages cleanly via `UnityEditor.PackageManager.Client.AddAndRemove` (with automatic scoped registry wiring).\n' +
    '- **`unity_move_or_delete_asset`**: Moves, renames, or deletes Unity assets/folders while preserving `.meta` GUIDs via `AssetDatabase` (live) or Monocle\'s `.meta` planner (offline).\n' +
    '- **`unity_get_style_guide` / `unity_verify_style`**: Queries active C# style rules and exact `.asmdef` `rootNamespace` for a target file, and verifies `.meta` GUID pairing, read-only boundaries, assembly namespaces, Roslyn `UNT*` diagnostics, and Rigor invariants.\n\n' +
    '## 3. Live Scene & GameObject Editing (`unity` CLI + `com.unity.pipeline`)\n' +
    '- On Unity 6+ with `unity` CLI and `com.unity.pipeline` installed, prefer live Editor commands (`unity status`, `unity command`) over hand-editing `.unity` or `.prefab` YAML while Unity is open.\n' +
    '- If `unity status` / live bridge cannot connect even though Unity is open, call `unity_cli_doctor` (or `unity pipeline list`) to check if C# compile errors forced Unity into **Safe Mode**, fix the `error CS####` source files, and relaunch/focus Unity.\n'
  );
}

function discoverPackageSkillDirectories(pkgName, pkgRoot) {
  const discovered = [];
  const seenKeys = new Set();

  for (const containerRel of [
    'Skills~',
    'skills~',
    path.join('.agents', 'skills'),
    path.join('.agent', 'skills'),
    path.join('.claude', 'skills')
  ]) {
    const containerPath = path.join(pkgRoot, containerRel);
    if (!fs.existsSync(containerPath)) continue;

    let entries = [];
    try {
      entries = fs.readdirSync(containerPath, { withFileTypes: true });
    } catch {
      continue;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const subDir = normalizeFsPath(path.join(containerPath, entry.name));
      if (!fs.existsSync(path.join(subDir, 'SKILL.md'))) continue;
      const key = toPathKey(subDir);
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        discovered.push({
          skillName: entry.name,
          sourceDir: subDir,
          isPackageRootSkill: false
        });
      }
    }
  }

  if (discovered.length === 0 && fs.existsSync(path.join(pkgRoot, 'SKILL.md'))) {
    discovered.push({
      skillName: getShortPackageSlug(pkgName),
      sourceDir: normalizeFsPath(pkgRoot),
      isPackageRootSkill: true
    });
  }

  return discovered;
}

function writeHarvestMarker(markerPath, pkgName, pkgVersion, sourcePath) {
  const payload = {
    managedBy: 'com.moritzwundke.monocle',
    packageName: pkgName || '',
    packageVersion: pkgVersion || '',
    sourcePath: sourcePath || ''
  };
  writeTextIfChanged(markerPath, `${JSON.stringify(payload, null, 2)}\n`);
}

function syncMcpRuntimeBundle(projectRoot, extensionRoot) {
  const sourceRoot = extensionRoot
    ? normalizeFsPath(extensionRoot)
    : normalizeFsPath(path.resolve(__dirname, '..', '..'));
  const destRoot = normalizeFsPath(path.join(projectRoot, MCP_BUNDLE_REL_DIR));

  if (pathsEqual(sourceRoot, destRoot)) {
    return fs.existsSync(path.join(destRoot, 'monocle-mcp.js'));
  }

  const srcEntry = path.join(sourceRoot, 'monocle-mcp.js');
  if (!fs.existsSync(srcEntry)) return false;

  fs.mkdirSync(destRoot, { recursive: true });
  copyFileIfChanged(srcEntry, path.join(destRoot, 'monocle-mcp.js'));

  const srcModules = path.join(sourceRoot, 'src');
  if (fs.existsSync(srcModules)) {
    syncDirectoryFiles(srcModules, path.join(destRoot, 'src'), { skipMetaFiles: true });
  }
  return true;
}

function syncWorkspaceAndPackageSkills(projectRoot, packages, harvestExternalPackages) {
  const skillsRoot = path.join(projectRoot, '.agents', 'skills');
  fs.mkdirSync(skillsRoot, { recursive: true });

  const activeManagedKeys = new Set();
  const harvestedEntries = [];

  // 1. Built-in monocle-unity skill
  const builtInDir = path.join(skillsRoot, BUILTIN_SKILL_NAME);
  const builtInMarker = path.join(builtInDir, HARVEST_MARKER_FILENAME);
  if (!fs.existsSync(builtInDir) || fs.existsSync(builtInMarker)) {
    fs.mkdirSync(builtInDir, { recursive: true });
    writeTextIfChanged(path.join(builtInDir, 'SKILL.md'), buildMonocleUnitySkillMarkdown());
    writeHarvestMarker(builtInMarker, 'com.moritzwundke.monocle', '0.9.0', 'builtin:monocle-unity');
    activeManagedKeys.add(BUILTIN_SKILL_NAME.toLowerCase());
    harvestedEntries.push({
      skillName: BUILTIN_SKILL_NAME,
      packageName: 'com.moritzwundke.monocle',
      packageVersion: '0.9.0',
      relativePath: `.agents/skills/${BUILTIN_SKILL_NAME}/SKILL.md`,
      builtIn: true
    });
  }

  // 2. Harvest external UPM package skills
  if (harvestExternalPackages && Array.isArray(packages)) {
    for (const pkg of packages) {
      if (!pkg || !pkg.name || !pkg.resolvedPath) continue;
      if (pkg.name.toLowerCase() === 'com.moritzwundke.monocle') continue;
      if (pkg.isModule || pkg.name.toLowerCase().startsWith('com.unity.modules.')) continue;
      if (!fs.existsSync(pkg.resolvedPath)) continue;

      const discovered = discoverPackageSkillDirectories(pkg.name, pkg.resolvedPath);
      for (const item of discovered) {
        let safeName = sanitizeSkillFolderName(item.skillName);
        if (!safeName) continue;

        let candidateDir = path.join(skillsRoot, safeName);
        let candidateMarker = path.join(candidateDir, HARVEST_MARKER_FILENAME);

        if (
          (fs.existsSync(candidateDir) && !fs.existsSync(candidateMarker)) ||
          activeManagedKeys.has(safeName.toLowerCase())
        ) {
          const pkgSlug = sanitizeSkillFolderName(getShortPackageSlug(pkg.name));
          safeName = `${pkgSlug}--${safeName}`;
          candidateDir = path.join(skillsRoot, safeName);
          candidateMarker = path.join(candidateDir, HARVEST_MARKER_FILENAME);

          if (
            (fs.existsSync(candidateDir) && !fs.existsSync(candidateMarker)) ||
            activeManagedKeys.has(safeName.toLowerCase())
          ) {
            continue;
          }
        }

        if (item.isPackageRootSkill) {
          fs.mkdirSync(candidateDir, { recursive: true });
          copyFileIfChanged(
            path.join(item.sourceDir, 'SKILL.md'),
            path.join(candidateDir, 'SKILL.md')
          );
          const refsDir = path.join(item.sourceDir, 'references');
          if (fs.existsSync(refsDir)) {
            syncDirectoryFiles(refsDir, path.join(candidateDir, 'references'), {
              skipMetaFiles: true
            });
          }
        } else {
          syncDirectoryFiles(item.sourceDir, candidateDir, {
            skipMetaFiles: true,
            preservedExtraFileName: HARVEST_MARKER_FILENAME
          });
        }
        writeHarvestMarker(candidateMarker, pkg.name, pkg.version || '', item.sourceDir);

        activeManagedKeys.add(safeName.toLowerCase());
        harvestedEntries.push({
          skillName: safeName,
          packageName: pkg.name,
          packageVersion: pkg.version || '',
          sourcePath: item.sourceDir,
          relativePath: `.agents/skills/${safeName}/SKILL.md`,
          builtIn: false
        });
      }
    }
  }

  // 3. Prune stale harvested skill directories
  try {
    for (const entry of fs.readdirSync(skillsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const fullDir = path.join(skillsRoot, entry.name);
      const marker = path.join(fullDir, HARVEST_MARKER_FILENAME);
      if (!fs.existsSync(marker)) continue;
      if (activeManagedKeys.has(entry.name.toLowerCase())) continue;
      try {
        fs.rmSync(fullDir, { recursive: true, force: true });
      } catch {
        // Ignore
      }
    }
  } catch {
    // Ignore
  }

  writeTextIfChanged(
    path.join(projectRoot, HARVEST_MANIFEST_REL_PATH),
    `${JSON.stringify({ schemaVersion: 1, skills: harvestedEntries }, null, 2)}\n`
  );

  return harvestedEntries;
}

function isMonocleManagedUnityCliEntry(servers, key) {
  const entry = servers && servers[key];
  if (!entry || typeof entry !== 'object') return false;
  if (String(entry.command || '').toLowerCase() !== 'unity') return false;
  return Array.isArray(entry.args) && String(entry.args[0] || '').toLowerCase() === 'mcp';
}

function upsertStandardMcpFile(mcpFilePath, includeUnityCliMcp) {
  const root = readJsonSafe(mcpFilePath) || {};
  if (!root.mcpServers || typeof root.mcpServers !== 'object' || Array.isArray(root.mcpServers)) {
    root.mcpServers = {};
  }

  root.mcpServers['monocle-unity'] = {
    command: 'node',
    args: [MCP_ENTRY_REL_PATH]
  };

  if (includeUnityCliMcp) {
    if (!root.mcpServers['unity-cli'] && !root.mcpServers.unity) {
      root.mcpServers['unity-cli'] = {
        command: 'unity',
        args: ['mcp', '--project-path', '.']
      };
    }
  } else if (isMonocleManagedUnityCliEntry(root.mcpServers, 'unity-cli')) {
    delete root.mcpServers['unity-cli'];
  }

  writeTextIfChanged(mcpFilePath, `${JSON.stringify(root, null, 2)}\n`);
}

function upsertVsCodeMcpFile(vscodeMcpPath, includeUnityCliMcp) {
  const root = readJsonSafe(vscodeMcpPath) || {};
  if (!root.servers || typeof root.servers !== 'object' || Array.isArray(root.servers)) {
    root.servers = {};
  }

  root.servers['monocle-unity'] = {
    type: 'stdio',
    command: 'node',
    args: [`\${workspaceFolder}/${MCP_ENTRY_REL_PATH}`]
  };

  if (includeUnityCliMcp) {
    if (!root.servers['unity-cli'] && !root.servers.unity) {
      root.servers['unity-cli'] = {
        type: 'stdio',
        command: 'unity',
        args: ['mcp', '--project-path', '${workspaceFolder}']
      };
    }
  } else if (isMonocleManagedUnityCliEntry(root.servers, 'unity-cli')) {
    delete root.servers['unity-cli'];
  }

  writeTextIfChanged(vscodeMcpPath, `${JSON.stringify(root, null, 2)}\n`);
}

function upsertZedContextServersFile(zedSettingsPath, includeUnityCliMcp) {
  const root = readJsonSafe(zedSettingsPath) || {};
  if (!root.context_servers || typeof root.context_servers !== 'object' || Array.isArray(root.context_servers)) {
    root.context_servers = {};
  }

  root.context_servers['monocle-unity'] = {
    command: 'node',
    args: [MCP_ENTRY_REL_PATH]
  };

  if (includeUnityCliMcp) {
    if (!root.context_servers['unity-cli'] && !root.context_servers.unity) {
      root.context_servers['unity-cli'] = {
        command: 'unity',
        args: ['mcp', '--project-path', '.']
      };
    }
  } else if (isMonocleManagedUnityCliEntry(root.context_servers, 'unity-cli')) {
    delete root.context_servers['unity-cli'];
  }

  writeTextIfChanged(zedSettingsPath, `${JSON.stringify(root, null, 2)}\n`);
}

function syncMcpConfigurationFiles(projectRoot, { includeUnityCliMcp = false, appName = '', forceAllIdeConfigs = false } = {}) {
  const wired = [];
  const appLower = String(appName || '').toLowerCase();

  // 1. Antigravity workspace plugin (.agents/plugins/monocle-unity/)
  const agyPluginDir = path.join(projectRoot, '.agents', 'plugins', 'monocle-unity');
  fs.mkdirSync(path.join(agyPluginDir, 'rules'), { recursive: true });
  writeTextIfChanged(
    path.join(agyPluginDir, 'plugin.json'),
    `${JSON.stringify(
      {
        name: 'monocle-unity',
        author: {
          name: 'Monocle',
          url: 'https://github.com/moritz-wundke/monocle'
        },
        homepage: 'https://moritz-wundke.github.io/monocle/',
        repository: 'https://github.com/moritz-wundke/monocle'
      },
      null,
      2
    )}\n`
  );
  writeTextIfChanged(
    path.join(agyPluginDir, 'rules', 'AGENTS.md'),
    buildWorkspaceAgentRulesMarkdown()
  );
  upsertStandardMcpFile(path.join(agyPluginDir, 'mcp_config.json'), includeUnityCliMcp);
  wired.push('.agents/plugins/monocle-unity/mcp_config.json');

  // 2. Universal / Claude Code root .mcp.json
  upsertStandardMcpFile(path.join(projectRoot, '.mcp.json'), includeUnityCliMcp);
  wired.push('.mcp.json');

  // 3. Cursor .cursor/mcp.json
  const cursorDir = path.join(projectRoot, '.cursor');
  if (forceAllIdeConfigs || fs.existsSync(cursorDir) || appLower.includes('cursor')) {
    fs.mkdirSync(cursorDir, { recursive: true });
    upsertStandardMcpFile(path.join(cursorDir, 'mcp.json'), includeUnityCliMcp);
    wired.push('.cursor/mcp.json');
  }

  // 4. VS Code / VSCodium / RSCode .vscode/mcp.json
  const vscodeDir = path.join(projectRoot, '.vscode');
  if (
    forceAllIdeConfigs ||
    fs.existsSync(vscodeDir) ||
    appLower.includes('visual studio code') ||
    appLower.includes('vscode') ||
    appLower.includes('codium') ||
    appLower.includes('rscode')
  ) {
    fs.mkdirSync(vscodeDir, { recursive: true });
    upsertVsCodeMcpFile(path.join(vscodeDir, 'mcp.json'), includeUnityCliMcp);
    wired.push('.vscode/mcp.json');
  }

  // 5. Zed .zed/settings.json context_servers (when .zed/ exists or Zed is active)
  const zedDir = path.join(projectRoot, '.zed');
  if (fs.existsSync(zedDir) || appLower.includes('zed')) {
    fs.mkdirSync(zedDir, { recursive: true });
    upsertZedContextServersFile(path.join(zedDir, 'settings.json'), includeUnityCliMcp);
    wired.push('.zed/settings.json');
  }

  return wired;
}

function writeAgentContextMarkdownIfNeeded(
  projectRoot,
  upmIndex,
  asmdefIndex,
  cliInfo,
  hasPipeline,
  harvestedSkills,
  { overwriteExisting = true } = {}
) {
  const destPath = path.join(projectRoot, AGENT_CONTEXT_REL_PATH);
  if (!overwriteExisting && fs.existsSync(destPath)) {
    return destPath;
  }

  const packages = Array.isArray(upmIndex.packages) ? upmIndex.packages : [];
  const projectName = upmIndex.projectName || path.basename(projectRoot);
  const unityVersion =
    upmIndex.unityVersion || readProjectUnityVersion(projectRoot) || 'Unknown';
  const slnFileName = upmIndex.solutionFile || `${projectName}.sln`;
  const serModeNum = readSerializationMode(projectRoot);
  const serModeLabel =
    serModeNum === 2 ? 'ForceText' : serModeNum === 1 ? 'Mixed' : 'ForceBinary';

  const manifest = readJsonSafe(path.join(projectRoot, 'Packages', 'manifest.json')) || {};
  const manifestDeps = manifest.dependencies || {};
  const hasPkg = (id) =>
    packages.some((p) => p.name === id) ||
    Object.prototype.hasOwnProperty.call(manifestDeps, id);

  const hasUrp = hasPkg('com.unity.render-pipelines.universal');
  const hasHdrp = hasPkg('com.unity.render-pipelines.high-definition');
  const renderPipeline = hasHdrp
    ? 'HDRP (com.unity.render-pipelines.high-definition)'
    : hasUrp
      ? 'URP (com.unity.render-pipelines.universal)'
      : 'Built-in Render Pipeline';

  const hasNewInput = hasPkg('com.unity.inputsystem');
  const hasTestFramework = hasPkg('com.unity.test-framework');

  const editablePackages = [];
  const directReadOnlyPackages = [];
  const packageDocsAndRules = [];

  for (const pkg of packages) {
    if (!pkg || !pkg.resolvedPath || pkg.isModule) continue;
    if (!fs.existsSync(pkg.resolvedPath)) continue;

    if (!pkg.isReadOnly) {
      editablePackages.push(pkg);
    } else if (pkg.isDirectDependency) {
      directReadOnlyPackages.push(pkg);
    }

    if (!pkg.isReadOnly || pkg.isDirectDependency) {
      for (const docName of ['AGENTS.md', 'CLAUDE.md', 'Documentation~', 'Samples~']) {
        const candidate = path.join(pkg.resolvedPath, docName);
        if (fs.existsSync(candidate)) {
          packageDocsAndRules.push({ pkgName: pkg.name, kind: docName, fullPath: candidate });
        }
      }
    }
  }

  const lines = [];
  lines.push(`# Unity Project Agent Context — ${projectName}`, '');
  lines.push(
    '> Auto-generated by **Monocle** (`com.moritzwundke.monocle`). Re-synced automatically when UPM packages or scripts change.',
    ''
  );

  const wtState = inspectGitWorktreeState(projectRoot, { runGitCli: false });
  if (wtState.isLinkedWorktree) {
    const wtCfg = loadWorktreesConfig(projectRoot);
    const wtCls = classifyManifestFileDependencies(projectRoot, {
      mainWorktreePath: wtState.mainWorktreePath,
      isLinkedWorktree: true,
      sharedLocalPackagesPolicy: wtCfg.sharedLocalPackagesPolicy,
      branch: wtState.branch
    });
    lines.push('## Worktree Isolation & Shared UPM Guard');
    lines.push(
      `- **Worktree Mode:** \`Linked CoW / Git Worktree\` (\`projectRootHash: ${wtState.projectRootHash}\`)`
    );
    lines.push(
      `- **Active Worktree Root:** \`${wtState.targetWorktreeRealpath}\`${wtState.branch ? ` (branch: \`${wtState.branch}\`)` : ''}`
    );
    lines.push(`- **Main Worktree Root:** \`${wtState.mainWorktreePath}\``);
    lines.push(`- **Shared External \`file:\` UPM Policy:** \`${wtCls.policy}\``);
    if (wtCls.externalShared.length > 0) {
      lines.push('');
      if (wtCls.policy === 'readonly') {
        lines.push(
          '> **CRITICAL SHARED UPM GUARD:** The following external `file:` UPM packages reside outside this worktree and are **shared unbranched on disk** across parallel worktrees. They are **READ-ONLY (`MONOCLE001`)** in this worktree so parallel agents do not clobber shared package state:'
        );
      }
      for (const sharedPkg of wtCls.externalShared) {
        const badge = sharedPkg.isReadOnly
          ? 'LOCKED (`shared-worktree-package`)'
          : 'WRITABLE (shared)';
        lines.push(
          `- \`${sharedPkg.packageName}\` -> \`${sharedPkg.relativePath}\` (\`${sharedPkg.resolvedPath}\`) — **${badge}**`
        );
      }
    }
    lines.push('');
  }

  lines.push('## Project Environment');
  lines.push(`- **Unity Version:** \`${unityVersion}\``);
  lines.push(`- **Project Root:** \`${projectRoot}\``);
  lines.push(`- **C# Solution:** \`${slnFileName}\``);
  lines.push(`- **Asset Serialization:** \`${serModeLabel}\``);
  lines.push(`- **Render Pipeline:** ${renderPipeline}`);
  lines.push(
    `- **Input System Package (\`com.unity.inputsystem\`):** ${hasNewInput ? 'Installed' : 'Not installed (Legacy InputManager)'}`
  );
  lines.push(
    `- **Unity Test Framework (\`com.unity.test-framework\`):** ${hasTestFramework ? 'Installed' : 'Not installed'}`
  );
  lines.push(
    `- **Monocle Live Bridge Metadata:** \`Library/Monocle/bridge.json\` (MCP server: \`node ${MCP_ENTRY_REL_PATH}\`)`
  );
  lines.push(`- **Authoritative UPM & Assembly JSON Index:** \`Library/Monocle/upm-packages.json\``);
  if (cliInfo && cliInfo.installed && cliInfo.binaryPath) {
    lines.push(
      `- **Official Unity CLI:** \`${cliInfo.binaryPath}\`${cliInfo.version ? ` (\`${cliInfo.version}\`)` : ''} — Pipeline (\`com.unity.pipeline\`): ${hasPipeline ? 'Installed (live `unity command` available)' : 'Not installed'}`
    );
  } else {
    lines.push(
      '- **Official Unity CLI:** Not detected on `PATH` (use `monocle-unity` MCP tools for live Editor refresh, compile errors, UPM, tests, YAML usages, and `.meta`-safe asset moves)'
    );
  }

  lines.push('', '## Critical Unity & UPM Rules for AI Agents');
  lines.push(
    '1. **Never break `.meta` GUIDs:** Every file and folder inside `Assets/` and editable UPM packages (outside `*~` or `.*` ignored folders) has a companion `.meta` file. Use the `unity_move_or_delete_asset` MCP tool (or move/delete the `.meta` file alongside the asset) — never leave orphaned `.meta` files or strip GUIDs.'
  );
  lines.push(
    '2. **Respect Read-Only UPM Packages:** Packages under `Library/PackageCache/` or the Unity Editor installation are **read-only**. You may read their C# headers, shaders, and docs freely, but **never edit them in place** (Unity overwrites cache edits). Embed the package into `Packages/<id>` first if modifications are required.'
  );
  lines.push(
    '3. **Respect `.asmdef` Assembly Boundaries:** When adding types or cross-package references, verify `.asmdef` references and `package.json` dependencies (`unity_inspect_assemblies`). Keep Editor-only code inside `Editor` assemblies (`includePlatforms: ["Editor"]`).'
  );
  lines.push(
    '4. **Prefer Live Editor Verification:** After creating or modifying C# scripts, `.asmdef`s, or `Packages/manifest.json`, call `unity_refresh_and_compile` (via `monocle-unity` MCP) to trigger `AssetDatabase.Refresh()` and retrieve compiler errors/warnings directly.'
  );

  lines.push('', `## Editable UPM Packages (${editablePackages.length})`);
  if (editablePackages.length === 0) {
    lines.push('_No local (`file:`) or `Embedded` UPM packages; all project source lives under `Assets/`._');
  } else {
    lines.push('| Package ID | Version | Source | Disk Path (`resolvedPath`) |');
    lines.push('|---|---|---|---|');
    for (const pkg of editablePackages) {
      lines.push(`| \`${pkg.name}\` | \`${pkg.version || ''}\` | \`${pkg.source}\` | \`${pkg.resolvedPath}\` |`);
    }
  }

  lines.push('', `## Direct Read-Only UPM Dependencies (${directReadOnlyPackages.length})`);
  if (directReadOnlyPackages.length === 0) {
    lines.push('_None._');
  } else {
    lines.push('| Package ID | Version | Source | Read-Only Disk Path (`resolvedPath`) |');
    lines.push('|---|---|---|---|');
    for (const pkg of directReadOnlyPackages) {
      lines.push(`| \`${pkg.name}\` | \`${pkg.version || ''}\` | \`${pkg.source}\` | \`${pkg.resolvedPath}\` |`);
    }
  }

  const writableAssemblies = asmdefIndex
    ? asmdefIndex.getAllAssemblies().filter((a) => !a.isReadOnly)
    : [];
  lines.push('', `## Writable Project & Package Assemblies (${writableAssemblies.length})`);
  if (writableAssemblies.length === 0) {
    lines.push(
      '_No `.asmdef` files in `Assets/` or editable packages (uses Unity default `Assembly-CSharp` / `Assembly-CSharp-Editor`)._'
    );
  } else {
    lines.push('| Assembly Name | Scope | Root Namespace | `.asmdef` Path |');
    lines.push('|---|---|---|---|');
    for (const asm of writableAssemblies) {
      const scope = asm.packageName || 'Assets';
      const rootNs = asm.rootNamespace ? `\`${asm.rootNamespace}\`` : '_(none)_';
      const relAsm = path.relative(projectRoot, asm.fsPath).replace(/\\/g, '/');
      lines.push(`| \`${asm.name}\` | \`${scope}\` | ${rootNs} | \`${relAsm}\` |`);
    }
  }

  if (harvestedSkills.length > 0 || packageDocsAndRules.length > 0) {
    lines.push('', '## Package Skills, Rules & Documentation');
    for (const sk of harvestedSkills) {
      lines.push(`- **Skill \`${sk.skillName}\`** (from \`${sk.packageName}\`): \`${sk.relativePath}\``);
    }
    for (const item of packageDocsAndRules) {
      lines.push(`- **\`${item.pkgName}\` ${item.kind}:** \`${item.fullPath}\``);
    }
  }

  lines.push('');
  writeTextIfChanged(destPath, lines.join('\n'));
  return destPath;
}

/**
 * Synchronize Monocle's AI Agent & Unity CLI environment from Node.js / IDE extension.
 * Safe to run offline before Unity opens, during Safe Mode, or interactively from the Command Palette.
 *
 * @param {string} projectRoot
 * @param {{
 *   extensionRoot?: string,
 *   upmIndex?: any,
 *   asmdefIndex?: import('../asmdef/asmdefIndex').AsmdefIndex,
 *   appName?: string,
 *   forceConfigure?: boolean,
 *   forceAllIdeConfigs?: boolean
 * }} [options]
 */
function syncAgentEnvironmentOnDisk(projectRoot, options = {}) {
  const normRoot = normalizeFsPath(projectRoot);
  const monocleCfg = loadMonocleConfig(normRoot) || {};
  const enableAgentIntegration =
    options.forceConfigure || monocleCfg.enableAgentIntegration !== false;

  if (!enableAgentIntegration) {
    return {
      enabled: false,
      mcpBundleSynced: false,
      wiredMcpConfigs: [],
      harvestedSkills: []
    };
  }

  const autoConfigureMcp =
    options.forceConfigure || monocleCfg.autoConfigureMcp !== false;
  const harvestPackageSkills =
    options.forceConfigure || monocleCfg.harvestPackageSkills !== false;
  const autoConfigureUnityCli =
    options.forceConfigure || monocleCfg.autoConfigureUnityCli !== false;

  const upmIndex = options.upmIndex || loadUpmIndex(normRoot);
  let asmIndex = options.asmdefIndex || null;
  if (!asmIndex) {
    asmIndex = new AsmdefIndex();
    asmIndex.rebuild(normRoot, upmIndex);
  }

  const mcpBundleSynced = syncMcpRuntimeBundle(normRoot, options.extensionRoot);

  const cliInfo = autoConfigureUnityCli
    ? detectUnityCli({ forceRefresh: Boolean(options.forceConfigure) })
    : { installed: false, binaryPath: null, version: null };

  const manifest = readJsonSafe(path.join(normRoot, 'Packages', 'manifest.json')) || {};
  const hasPipeline =
    Boolean(manifest.dependencies && manifest.dependencies['com.unity.pipeline']) ||
    (Array.isArray(upmIndex.packages) &&
      upmIndex.packages.some((p) => p.name === 'com.unity.pipeline'));

  const harvestedSkills = syncWorkspaceAndPackageSkills(
    normRoot,
    upmIndex.packages || [],
    harvestPackageSkills
  );

  const wiredMcpConfigs = autoConfigureMcp
    ? syncMcpConfigurationFiles(normRoot, {
        includeUnityCliMcp: autoConfigureUnityCli && cliInfo.installed && hasPipeline,
        appName: options.appName || '',
        forceAllIdeConfigs: Boolean(options.forceAllIdeConfigs)
      })
    : [];

  const styleGuideSummary = syncStyleGuideOnDisk(normRoot, {
    upmIndex,
    asmdefIndex: asmIndex,
    appName: options.appName || '',
    forceAllTargets: Boolean(options.forceAllIdeConfigs)
  });

  const wiredWorktreeHooks = syncWorktreeAgentHooksOnDisk(normRoot, {
    appName: options.appName || '',
    forceAllIdeConfigs: Boolean(options.forceAllIdeConfigs)
  });

  writeAgentContextMarkdownIfNeeded(
    normRoot,
    upmIndex,
    asmIndex,
    cliInfo,
    hasPipeline,
    harvestedSkills,
    { overwriteExisting: !upmIndex.fromUnityIndex || Boolean(options.forceConfigure) }
  );

  const summary = {
    schemaVersion: 1,
    updatedAtUtc: new Date().toISOString(),
    enabled: true,
    mcpBundleSynced,
    mcpEntryPath: MCP_ENTRY_REL_PATH,
    agentContextPath: AGENT_CONTEXT_REL_PATH,
    unityCliDetected: cliInfo.installed,
    unityCliPath: cliInfo.binaryPath,
    unityCliVersion: cliInfo.version,
    hasUnityPipeline: hasPipeline,
    wiredMcpConfigs,
    wiredWorktreeHooks,
    harvestedSkillCount: harvestedSkills.length,
    harvestedSkills,
    styleGuide: styleGuideSummary
  };

  const statusPath = path.join(normRoot, AGENT_STATUS_REL_PATH);
  if (!upmIndex.fromUnityIndex || options.forceConfigure || !fs.existsSync(statusPath)) {
    writeTextIfChanged(statusPath, `${JSON.stringify(summary, null, 2)}\n`);
  }

  return summary;
}

module.exports = {
  MCP_BUNDLE_REL_DIR,
  MCP_ENTRY_REL_PATH,
  AGENT_CONTEXT_REL_PATH,
  AGENT_STATUS_REL_PATH,
  HARVEST_MANIFEST_REL_PATH,
  HARVEST_MARKER_FILENAME,
  BUILTIN_SKILL_NAME,
  discoverPackageSkillDirectories,
  syncMcpRuntimeBundle,
  syncWorkspaceAndPackageSkills,
  upsertZedContextServersFile,
  syncMcpConfigurationFiles,
  writeAgentContextMarkdownIfNeeded,
  syncAgentEnvironmentOnDisk
};
