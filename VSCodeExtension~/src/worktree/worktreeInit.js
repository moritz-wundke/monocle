'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const {
  readJsonSafe,
  writeTextIfChanged,
  IS_CASE_INSENSITIVE_FS,
  toPathKey,
  normalizeFsPath,
  pathsEqual,
  isPathInside,
  loadUpmIndex
} = require('../upmIndexLoader');
const {
  BRIDGE_REL_PATH,
  isProcessAlive,
  isPidNamespaceIsolated,
  tryUnlinkStaleBridgeFile
} = require('../bridge/unityBridgeClient');
const { AsmdefIndex } = require('../asmdef/asmdefIndex');
const { resolveEffectiveStyleGuide } = require('../style/styleSync');
const {
  AGENT_CONTEXT_REL_PATH,
  writeAgentContextMarkdownIfNeeded
} = require('../agent/agentSync');
const {
  resolvePhysicalRealpath,
  computeProjectRootHash,
  loadWorktreesConfig,
  inspectGitWorktreeState,
  classifyManifestFileDependencies
} = require('./worktreeUtils');

const SHARED_WT_BADGE = '[SHARED-WT 🔒]';

function isValidUnityProjectDirectory(dirPath) {
  if (!dirPath || typeof dirPath !== 'string') return false;
  try {
    const norm = path.resolve(dirPath);
    return (
      fs.existsSync(norm) &&
      fs.statSync(norm).isDirectory() &&
      fs.existsSync(path.join(norm, 'Packages', 'manifest.json')) &&
      fs.existsSync(path.join(norm, 'ProjectSettings')) &&
      fs.statSync(path.join(norm, 'ProjectSettings')).isDirectory()
    );
  } catch {
    return false;
  }
}

function resolveSolutionFileName(projectRoot) {
  const projectName = path.basename(projectRoot);
  const slnx = `${projectName}.slnx`;
  if (fs.existsSync(path.join(projectRoot, slnx))) return slnx;
  const sln = `${projectName}.sln`;
  if (fs.existsSync(path.join(projectRoot, sln))) return sln;
  try {
    const entries = fs.readdirSync(projectRoot);
    const anySlnx = entries.find((f) => f.endsWith('.slnx'));
    if (anySlnx) return anySlnx;
    const anySln = entries.find((f) => f.endsWith('.sln'));
    if (anySln) return anySln;
  } catch {
    // Ignore
  }
  return slnx;
}

function isFileTrackedByGit(repoRoot, fileName) {
  try {
    if (!fs.existsSync(path.join(repoRoot, '.git'))) return false;
    execFileSync('git', ['-C', repoRoot, 'ls-files', '--error-unmatch', '--', fileName], {
      stdio: 'ignore',
      timeout: 1500,
      windowsHide: true
    });
    return true;
  } catch {
    return false;
  }
}

function escapeRegExp(literal) {
  return String(literal).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function replaceAtPathBoundary(text, needle, replacement) {
  if (!text || !needle || needle === replacement) return text;
  const flags = IS_CASE_INSENSITIVE_FS ? 'gi' : 'g';
  const pattern = new RegExp(`${escapeRegExp(needle)}(?=$|[/\\\\"'\`\\r\\n])`, flags);
  return text.replace(pattern, () => replacement);
}

/**
 * Replace all occurrences of stale `originRoots` prefixes with `targetRoot` inside a string
 * (handling native path separators, POSIX forward slashes, and JSON-escaped backslashes).
 * Matches strictly on path/token boundaries so sibling worktree folders sharing `origin` as a string prefix
 * (e.g. `/repos/Outpost` -> `/repos/Outpost-feat-ai`) are never double-rewritten across duplicate roots or re-runs.
 *
 * @param {string} rawText
 * @param {string[]} originRoots
 * @param {string} targetRoot
 * @returns {string}
 */
function rewriteRootPrefixesInText(rawText, originRoots, targetRoot) {
  if (!rawText || typeof rawText !== 'string' || !Array.isArray(originRoots)) {
    return rawText;
  }

  const seenKeys = new Set();
  const uniqueOrigins = [];
  for (const rawOrigin of originRoots) {
    if (!rawOrigin || typeof rawOrigin !== 'string') continue;
    const cleanOrigin = rawOrigin.replace(/[\\/]+$/, '');
    if (!cleanOrigin || cleanOrigin.length < 2 || pathsEqual(cleanOrigin, targetRoot)) {
      continue;
    }
    const key = IS_CASE_INSENSITIVE_FS ? cleanOrigin.toLowerCase() : cleanOrigin;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    uniqueOrigins.push(cleanOrigin);
  }

  // Replace longer/more-specific origin paths first
  uniqueOrigins.sort((a, b) => b.length - a.length);

  let out = rawText;
  const targetClean = String(targetRoot || '').replace(/[\\/]+$/, '');
  const targetPosix = targetClean.replace(/\\/g, '/');
  const targetJsonEscaped = targetClean.replace(/\\/g, '\\\\');

  for (const cleanOrigin of uniqueOrigins) {
    const originPosix = cleanOrigin.replace(/\\/g, '/');
    const originWin = cleanOrigin.replace(/\//g, '\\');
    const originJsonEscaped = originWin.replace(/\\/g, '\\\\');

    out = replaceAtPathBoundary(out, originJsonEscaped, targetJsonEscaped);
    out = replaceAtPathBoundary(out, originPosix, targetPosix);
    if (originWin !== originPosix) {
      out = replaceAtPathBoundary(out, originWin, targetClean);
    }
  }
  return out;
}

/**
 * Step 2: Inspect & purge stale cloned `Library/Monocle/bridge.json` without touching Unity AssetDB/ShaderCache.
 */
function purgeStaleClonedBridgeMetadata(targetRoot, expectedHash) {
  const bridgePath = path.join(targetRoot, BRIDGE_REL_PATH);
  if (!fs.existsSync(bridgePath)) {
    return { existed: false, purged: false, reason: null };
  }

  const meta = readJsonSafe(bridgePath);
  if (!meta || typeof meta !== 'object') {
    tryUnlinkStaleBridgeFile(bridgePath);
    return { existed: true, purged: true, reason: 'corrupt-json' };
  }

  if (
    typeof meta.projectRootHash === 'string' &&
    meta.projectRootHash.trim() &&
    meta.projectRootHash.trim().toLowerCase() !== expectedHash
  ) {
    tryUnlinkStaleBridgeFile(bridgePath);
    return { existed: true, purged: true, reason: 'hash-mismatch' };
  }

  if (!meta.projectRootHash) {
    const legacyRoot = meta.projectRootRealpath || meta.projectRoot || '';
    if (!legacyRoot || computeProjectRootHash(String(legacyRoot)) !== expectedHash) {
      tryUnlinkStaleBridgeFile(bridgePath);
      return { existed: true, purged: true, reason: 'legacy-root-mismatch' };
    }
  }

  if (meta.pid && !isPidNamespaceIsolated() && !isProcessAlive(Number(meta.pid))) {
    tryUnlinkStaleBridgeFile(bridgePath);
    return { existed: true, purged: true, reason: 'dead-pid' };
  }

  return { existed: true, purged: false, reason: null };
}

/**
 * Step 4a: Rewrite `Library/Monocle/upm-packages.json` `resolvedPath` entries & shared external read-only flags.
 */
function sanitizeUpmPackagesIndex(targetRoot, originRoots, classification, rewrittenFiles) {
  const upmIndexPath = path.join(targetRoot, 'Library', 'Monocle', 'upm-packages.json');
  if (!fs.existsSync(upmIndexPath)) return;

  const rawObj = readJsonSafe(upmIndexPath);
  if (!rawObj || typeof rawObj !== 'object') return;

  if (
    typeof rawObj.projectRoot === 'string' &&
    rawObj.projectRoot.trim() &&
    !pathsEqual(rawObj.projectRoot, targetRoot)
  ) {
    originRoots.push(normalizeFsPath(rawObj.projectRoot));
  }

  const sharedByPkg = new Map();
  for (const item of classification.externalShared) {
    sharedByPkg.set(item.packageName, item);
  }

  rawObj.projectRoot = targetRoot;
  rawObj.projectName = path.basename(targetRoot);
  rawObj.solutionFile = resolveSolutionFileName(targetRoot);

  if (Array.isArray(rawObj.packages)) {
    for (const pkg of rawObj.packages) {
      if (!pkg || typeof pkg !== 'object') continue;
      if (typeof pkg.resolvedPath === 'string') {
        pkg.resolvedPath = normalizeFsPath(
          rewriteRootPrefixesInText(pkg.resolvedPath, originRoots, targetRoot)
        );
      }
      if (typeof pkg.gitRepoRoot === 'string') {
        pkg.gitRepoRoot = normalizeFsPath(
          rewriteRootPrefixesInText(pkg.gitRepoRoot, originRoots, targetRoot)
        );
      }

      const sharedEntry = sharedByPkg.get(pkg.name);
      if (sharedEntry) {
        pkg.sharedAcrossWorktrees = true;
        pkg.isReadOnly = Boolean(sharedEntry.isReadOnly);
        if (sharedEntry.isReadOnly) {
          pkg.readOnlyReason = 'shared-worktree-package';
        } else {
          delete pkg.readOnlyReason;
        }
      }

      if (Array.isArray(pkg.assemblies)) {
        for (const asm of pkg.assemblies) {
          if (!asm || typeof asm !== 'object') continue;
          if (typeof asm.path === 'string') {
            asm.path = normalizeFsPath(
              rewriteRootPrefixesInText(asm.path, originRoots, targetRoot)
            );
          }
          if (sharedEntry) {
            asm.isReadOnly = Boolean(sharedEntry.isReadOnly);
          }
        }
      }
    }
  }

  if (Array.isArray(rawObj.assemblies)) {
    for (const asm of rawObj.assemblies) {
      if (!asm || typeof asm !== 'object') continue;
      if (typeof asm.path === 'string') {
        asm.path = normalizeFsPath(
          rewriteRootPrefixesInText(asm.path, originRoots, targetRoot)
        );
      }
      if (asm.packageName && sharedByPkg.has(asm.packageName)) {
        asm.isReadOnly = Boolean(sharedByPkg.get(asm.packageName).isReadOnly);
      }
    }
  }

  if (Array.isArray(rawObj.gitRepositories)) {
    rawObj.gitRepositories = rawObj.gitRepositories.map((r) =>
      typeof r === 'string'
        ? normalizeFsPath(rewriteRootPrefixesInText(r, originRoots, targetRoot))
        : r
    );
  }

  if (writeTextIfChanged(upmIndexPath, `${JSON.stringify(rawObj, null, 2)}\n`)) {
    rewrittenFiles.push('Library/Monocle/upm-packages.json');
  }
}

/**
 * Step 4b: Rename/mirror and rewrite `.code-workspace` with worktree `PackageCache` paths & `[SHARED-WT 🔒]` guards.
 */
function sanitizeCodeWorkspaceFiles(
  targetRoot,
  mainWorktreePath,
  originRoots,
  classification,
  rewrittenFiles
) {
  const targetFolderName = path.basename(targetRoot);
  const targetWsName = `${targetFolderName}.code-workspace`;
  const targetWsPath = path.join(targetRoot, targetWsName);

  const mainFolderName = mainWorktreePath ? path.basename(mainWorktreePath) : '';
  const mainWsInTarget =
    mainFolderName && mainFolderName !== targetFolderName
      ? path.join(targetRoot, `${mainFolderName}.code-workspace`)
      : null;

  let baseWorkspaceObj = null;

  if (fs.existsSync(targetWsPath)) {
    baseWorkspaceObj = readJsonSafe(targetWsPath);
  } else if (mainWsInTarget && fs.existsSync(mainWsInTarget)) {
    baseWorkspaceObj = readJsonSafe(mainWsInTarget);
    if (!isFileTrackedByGit(targetRoot, `${mainFolderName}.code-workspace`)) {
      try {
        fs.renameSync(mainWsInTarget, targetWsPath);
      } catch {
        // Fall through to write targetWsPath below
      }
    }
  } else {
    // Check any other *.code-workspace in targetRoot, or untracked mainWorktreePath/<Main>.code-workspace
    let existingOtherWs = null;
    try {
      existingOtherWs = fs
        .readdirSync(targetRoot)
        .find((f) => f.endsWith('.code-workspace'));
    } catch {
      existingOtherWs = null;
    }

    if (existingOtherWs) {
      const otherFull = path.join(targetRoot, existingOtherWs);
      baseWorkspaceObj = readJsonSafe(otherFull);
      if (!isFileTrackedByGit(targetRoot, existingOtherWs)) {
        try {
          fs.renameSync(otherFull, targetWsPath);
        } catch {
          // Ignore
        }
      }
    } else if (
      mainWorktreePath &&
      !pathsEqual(mainWorktreePath, targetRoot) &&
      fs.existsSync(path.join(mainWorktreePath, `${mainFolderName}.code-workspace`))
    ) {
      baseWorkspaceObj = readJsonSafe(
        path.join(mainWorktreePath, `${mainFolderName}.code-workspace`)
      );
    }
  }

  if (!baseWorkspaceObj || typeof baseWorkspaceObj !== 'object') {
    baseWorkspaceObj = {
      folders: [{ name: `${targetFolderName} (Unity)`, path: '.' }],
      settings: {}
    };
  }

  // Rewrite any embedded stale mainWorktreePath strings first
  const rewrittenJsonStr = rewriteRootPrefixesInText(
    JSON.stringify(baseWorkspaceObj),
    originRoots,
    targetRoot
  );
  const wsObj = JSON.parse(rewrittenJsonStr);

  if (!Array.isArray(wsObj.folders)) {
    wsObj.folders = [{ name: `${targetFolderName} (Unity)`, path: '.' }];
  }

  // Ensure root folder display name matches target worktree folder
  const targetCache = normalizeFsPath(path.join(targetRoot, 'Library', 'PackageCache'));
  let hasDotRoot = false;
  for (const folder of wsObj.folders) {
    if (!folder || typeof folder !== 'object') continue;
    if (folder.path === '.') {
      folder.name = `${targetFolderName} (Unity)`;
      hasDotRoot = true;
    } else if (typeof folder.path === 'string') {
      // Normalize any relative or absolute path pointing into targetRoot or mainWorktreePath Library/PackageCache/...
      const resolvedFolder = normalizeFsPath(path.resolve(targetRoot, folder.path));
      if (isPathInside(resolvedFolder, targetCache)) {
        const suffix = path.relative(targetCache, resolvedFolder).replace(/\\/g, '/');
        folder.path = suffix
          ? `Library/PackageCache/${suffix}`
          : 'Library/PackageCache';
        continue;
      }
      for (const origin of originRoots) {
        if (!origin || pathsEqual(origin, targetRoot)) continue;
        const originCache = normalizeFsPath(path.join(origin, 'Library', 'PackageCache'));
        if (isPathInside(resolvedFolder, originCache)) {
          const suffix = path.relative(originCache, resolvedFolder).replace(/\\/g, '/');
          folder.path = suffix
            ? `Library/PackageCache/${suffix}`
            : 'Library/PackageCache';
          break;
        }
      }
    }
  }
  if (!hasDotRoot) {
    wsObj.folders.unshift({ name: `${targetFolderName} (Unity)`, path: '.' });
  }

  if (!wsObj.settings || typeof wsObj.settings !== 'object' || Array.isArray(wsObj.settings)) {
    wsObj.settings = {};
  }

  wsObj.settings['dotnet.defaultSolution'] = resolveSolutionFileName(targetRoot);

  if (
    !wsObj.settings['files.readonlyInclude'] ||
    typeof wsObj.settings['files.readonlyInclude'] !== 'object' ||
    Array.isArray(wsObj.settings['files.readonlyInclude'])
  ) {
    wsObj.settings['files.readonlyInclude'] = {};
  }
  const readonlyInclude = wsObj.settings['files.readonlyInclude'];
  if (readonlyInclude['**/Library/PackageCache/**'] === undefined) {
    readonlyInclude['**/Library/PackageCache/**'] = true;
  }

  // Apply `[SHARED-WT 🔒]` folder badge & `files.readonlyInclude` glob for external-shared packages
  for (const sharedPkg of classification.externalShared) {
    const relPosix = sharedPkg.relativePath;
    const roGlob = `${relPosix}/**`;

    let matchedFolder = wsObj.folders.find((f) => {
      if (!f || typeof f.path !== 'string') return false;
      const normF = normalizeFsPath(path.resolve(targetRoot, f.path));
      return pathsEqual(normF, sharedPkg.resolvedPath) || f.path.replace(/\\/g, '/') === relPosix;
    });

    if (!matchedFolder) {
      const pkgJson = readJsonSafe(path.join(sharedPkg.resolvedPath, 'package.json')) || {};
      const displayName =
        (typeof pkgJson.displayName === 'string' && pkgJson.displayName.trim()) ||
        sharedPkg.packageName;
      matchedFolder = {
        name: `[UPM] ${displayName} (${sharedPkg.packageName})`,
        path: relPosix
      };
      wsObj.folders.push(matchedFolder);
    }

    const cleanBaseName = String(matchedFolder.name || sharedPkg.packageName)
      .replace(/\s*\[SHARED-WT 🔒\]/g, '')
      .trim();

    if (sharedPkg.isReadOnly) {
      matchedFolder.name = `${cleanBaseName} ${SHARED_WT_BADGE}`;
      readonlyInclude[roGlob] = true;
    } else {
      matchedFolder.name = cleanBaseName;
      delete readonlyInclude[roGlob];
    }
  }

  if (writeTextIfChanged(targetWsPath, `${JSON.stringify(wsObj, null, 2)}\n`)) {
    rewrittenFiles.push(targetWsName);
  }
}

/**
 * Step 4c: Rewrite stale `mainWorktreePath` prefixes across Zed, RSCode, VS Code, Cursor & Antigravity MCP configs.
 */
function sanitizeIdeAndMcpConfigs(targetRoot, originRoots, classification, rewrittenFiles) {
  const slnName = resolveSolutionFileName(targetRoot);
  const candidateRelPaths = [
    '.zed/settings.json',
    '.zed/tasks.json',
    '.zed/debug.json',
    '.mcp.json',
    '.cursor/mcp.json',
    '.vscode/mcp.json',
    '.vscode/settings.json',
    '.agents/plugins/monocle-unity/mcp_config.json',
    '.agents/plugins/monocle-unity/plugin.json'
  ];

  for (const relPath of candidateRelPaths) {
    const fullPath = path.join(targetRoot, ...relPath.split('/'));
    if (!fs.existsSync(fullPath)) continue;

    let rawText = '';
    try {
      rawText = fs.readFileSync(fullPath, 'utf8');
    } catch {
      continue;
    }

    let nextText = rewriteRootPrefixesInText(rawText, originRoots, targetRoot);

    if (relPath === '.zed/settings.json') {
      const parsed = readJsonSafe(fullPath);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const rewrittenObj = JSON.parse(
          rewriteRootPrefixesInText(JSON.stringify(parsed), originRoots, targetRoot)
        );

        // Keep Roslyn solution name aligned if present
        if (
          rewrittenObj.lsp &&
          rewrittenObj.lsp.roslyn &&
          rewrittenObj.lsp.roslyn.initialization_options &&
          rewrittenObj.lsp.roslyn.initialization_options.solution
        ) {
          rewrittenObj.lsp.roslyn.initialization_options.solution = slnName;
        }

        // Apply shared external read-only globs to Zed `read_only_files`
        if (classification.externalShared.length > 0) {
          const roList = Array.isArray(rewrittenObj.read_only_files)
            ? rewrittenObj.read_only_files.filter((x) => typeof x === 'string')
            : [];
          const roSet = new Set(roList);
          for (const sharedPkg of classification.externalShared) {
            const glob = `${sharedPkg.relativePath}/**`;
            if (sharedPkg.isReadOnly) {
              roSet.add(glob);
            } else {
              roSet.delete(glob);
            }
          }
          rewrittenObj.read_only_files = Array.from(roSet);
        }

        nextText = `${JSON.stringify(rewrittenObj, null, 2)}\n`;
      }
    }

    if (nextText !== rawText && writeTextIfChanged(fullPath, nextText)) {
      rewrittenFiles.push(relPath);
    }
  }
}

/**
 * Build the Markdown block for `## Worktree Isolation & Shared UPM Guard` inside `Library/Monocle/agent-context.md`.
 */
function buildWorktreeIsolationMarkdownSection(wtState, classification) {
  const lines = [
    '## Worktree Isolation & Shared UPM Guard',
    `- **Worktree Mode:** \`${wtState.isLinkedWorktree ? 'Linked CoW / Git Worktree' : 'Main Worktree'}\` (\`projectRootHash: ${wtState.projectRootHash}\`)`,
    `- **Active Worktree Root:** \`${wtState.targetWorktreeRealpath}\`${wtState.branch ? ` (branch: \`${wtState.branch}\`)` : ''}`,
    `- **Main Worktree Root:** \`${wtState.mainWorktreePath}\``,
    `- **Shared External \`file:\` UPM Policy:** \`${classification.policy}\``
  ];

  if (classification.externalShared.length > 0) {
    lines.push('');
    if (classification.policy === 'readonly') {
      lines.push(
        '> **CRITICAL SHARED UPM GUARD:** The following external `file:` UPM packages reside outside this worktree and are **shared unbranched on disk** across parallel worktrees. They are **READ-ONLY (`MONOCLE001`)** in this worktree so parallel agents do not clobber shared package state:'
      );
    } else {
      lines.push(
        '> **WARNING (Writable Shared UPM Policy):** The following external `file:` UPM packages are shared across active worktrees with write-protection overridden:'
      );
    }
    for (const pkg of classification.externalShared) {
      const badge = pkg.isReadOnly ? 'LOCKED (`shared-worktree-package`)' : 'WRITABLE (shared)';
      lines.push(
        `- \`${pkg.packageName}\` -> \`${pkg.relativePath}\` (\`${pkg.resolvedPath}\`) — **${badge}**`
      );
    }
  }

  if (classification.brokenDepth.length > 0) {
    lines.push('');
    lines.push(
      '> **WARNING (Broken Relative `file:` Depth):** One or more `Packages/manifest.json` `file:` dependencies failed to resolve at this worktree\'s nesting depth:'
    );
    for (const broken of classification.brokenDepth) {
      lines.push(`- \`${broken.packageName}\` (\`${broken.spec}\`): ${broken.message}`);
    }
  }

  return lines.join('\n');
}

/**
 * Insert or replace `## Worktree Isolation & Shared UPM Guard` inside `agent-context.md` text idempotently.
 */
function upsertWorktreeSectionInAgentContext(existingMarkdown, worktreeSection) {
  const normalized = String(existingMarkdown || '').replace(/\r\n/g, '\n');
  const heading = '## Worktree Isolation & Shared UPM Guard';
  const startIdx = normalized.indexOf(heading);

  if (startIdx >= 0) {
    const afterStart = startIdx + heading.length;
    const nextHeadingMatch = /\n##\s+/.exec(normalized.slice(afterStart));
    const endIdx = nextHeadingMatch
      ? afterStart + nextHeadingMatch.index + 1
      : normalized.length;
    const before = normalized.slice(0, startIdx).replace(/\s+$/, '');
    const after = normalized.slice(endIdx).replace(/^\s+/, '');
    return after
      ? `${before}\n\n${worktreeSection}\n\n${after.trimEnd()}\n`
      : `${before}\n\n${worktreeSection}\n`;
  }

  const projEnvIdx = normalized.indexOf('## Project Environment');
  if (projEnvIdx > 0) {
    const before = normalized.slice(0, projEnvIdx).replace(/\s+$/, '');
    const after = normalized.slice(projEnvIdx);
    return `${before}\n\n${worktreeSection}\n\n${after.trimEnd()}\n`;
  }

  return `${worktreeSection}\n\n${normalized.trimEnd()}\n`;
}

/**
 * Step 4d: Rewrite `Library/Monocle/agent-context.md` paths & inject `## Worktree Isolation & Shared UPM Guard`.
 */
function sanitizeAgentContextMarkdown(
  targetRoot,
  originRoots,
  wtState,
  classification,
  upmIndex,
  asmdefIndex,
  rewrittenFiles
) {
  const ctxPath = path.join(targetRoot, AGENT_CONTEXT_REL_PATH);
  if (!fs.existsSync(ctxPath)) {
    writeAgentContextMarkdownIfNeeded(
      targetRoot,
      upmIndex,
      asmdefIndex,
      { installed: false, binaryPath: null, version: null },
      false,
      [],
      { overwriteExisting: true }
    );
  }

  let content = fs.existsSync(ctxPath) ? fs.readFileSync(ctxPath, 'utf8') : '';
  content = rewriteRootPrefixesInText(content, originRoots, targetRoot);

  // Ensure `- **Project Root:**` reflects targetRoot even if originRoots didn't match
  content = content.replace(
    /^- \*\*Project Root:\*\* `[^`]+`$/m,
    `- **Project Root:** \`${targetRoot}\``
  );

  const section = buildWorktreeIsolationMarkdownSection(wtState, classification);
  const updated = upsertWorktreeSectionInAgentContext(content, section);
  if (writeTextIfChanged(ctxPath, updated)) {
    rewrittenFiles.push(AGENT_CONTEXT_REL_PATH);
  }
}

/**
 * Execute Monocle's zero-dependency `< 200 ms` `--worktree-init` post-hydrate sanitization pipeline.
 *
 * Exit codes:
 *  - `0`: Sanitization succeeded; all `Packages/manifest.json` `file:` dependencies resolved.
 *  - `2`: Sanitization succeeded with non-fatal topology warning (broken `file:` relative nesting depth).
 *  - `1`: Fatal error (invalid Unity project directory / missing `Packages/manifest.json` or `ProjectSettings/`).
 *
 * @param {string} targetWorktreePath
 * @param {{ allowSharedWrites?: boolean }} [options]
 */
function runWorktreeInit(targetWorktreePath, options = {}) {
  const startedMs = Date.now();

  if (!isValidUnityProjectDirectory(targetWorktreePath)) {
    return {
      ok: false,
      exitCode: 1,
      error: `Invalid Unity project directory '${targetWorktreePath || ''}': expected 'Packages/manifest.json' and 'ProjectSettings/'.`,
      durationMs: Date.now() - startedMs
    };
  }

  const normTarget = normalizeFsPath(targetWorktreePath);
  const wtConfig = loadWorktreesConfig(normTarget);
  const effectivePolicy = options.allowSharedWrites
    ? 'writable'
    : wtConfig.sharedLocalPackagesPolicy;

  // 1. Inspect Git worktree metadata
  const wtState = inspectGitWorktreeState(normTarget, {
    runGitCli: true,
    inferFromClonedMetadata: true
  });

  const originRoots = [];
  if (wtState.mainWorktreePath && !pathsEqual(wtState.mainWorktreePath, normTarget)) {
    originRoots.push(wtState.mainWorktreePath);
    const realMain = resolvePhysicalRealpath(wtState.mainWorktreePath);
    if (realMain && !pathsEqual(realMain, normTarget)) {
      originRoots.push(realMain);
    }
  }

  // Capture any stale origin root from bridge.json before purging it
  const existingBridge = readJsonSafe(path.join(normTarget, BRIDGE_REL_PATH));
  if (existingBridge && typeof existingBridge === 'object') {
    for (const candidate of [
      existingBridge.projectRoot,
      existingBridge.projectRootRealpath
    ]) {
      if (
        typeof candidate === 'string' &&
        candidate.trim() &&
        !pathsEqual(candidate, normTarget)
      ) {
        originRoots.push(normalizeFsPath(candidate));
      }
    }
  }

  // 2. Purge stale cloned IPC artifacts (bridge.json ONLY — never touching Library/ArtifactDB or ShaderCache)
  const bridgePurge = purgeStaleClonedBridgeMetadata(
    normTarget,
    wtState.projectRootHash
  );

  // 3. Classify local `file:` UPM packages in Packages/manifest.json
  const classification = classifyManifestFileDependencies(normTarget, {
    mainWorktreePath: wtState.mainWorktreePath,
    isLinkedWorktree: wtState.isLinkedWorktree,
    sharedLocalPackagesPolicy: effectivePolicy,
    branch: wtState.branch
  });

  const rewrittenFiles = [];

  // 4a. Sanitize Library/Monocle/upm-packages.json
  sanitizeUpmPackagesIndex(normTarget, originRoots, classification, rewrittenFiles);

  // 4b. Sanitize / rename / mirror .code-workspace
  sanitizeCodeWorkspaceFiles(
    normTarget,
    wtState.mainWorktreePath,
    originRoots,
    classification,
    rewrittenFiles
  );

  // 4c. Sanitize .zed/, .mcp.json, .cursor/mcp.json, .vscode/mcp.json & Antigravity plugin manifests
  sanitizeIdeAndMcpConfigs(normTarget, originRoots, classification, rewrittenFiles);

  // Reload UPM & Asmdef indexes after upm-packages.json rewrite
  const upmIndex = loadUpmIndex(normTarget);
  const asmdefIndex = new AsmdefIndex();
  asmdefIndex.rebuild(normTarget, upmIndex);

  // 4d. Sanitize Library/Monocle/agent-context.md & inject Worktree Isolation & Shared UPM Guard
  sanitizeAgentContextMarkdown(
    normTarget,
    originRoots,
    wtState,
    classification,
    upmIndex,
    asmdefIndex,
    rewrittenFiles
  );

  // 4e. Write / update .monocle/topology.json with `worktree` block & shared-package readOnlyRoots
  const resolvedStyle = resolveEffectiveStyleGuide(normTarget, {
    upmIndex,
    asmdefIndex,
    worktreeOverride: {
      wtState,
      classification
    }
  });
  const topologyRelPath =
    (resolvedStyle.styleConfig &&
      resolvedStyle.styleConfig.verifier &&
      resolvedStyle.styleConfig.verifier.topologyPath) ||
    '.monocle/topology.json';
  const topologyFullPath = normalizeFsPath(path.join(normTarget, topologyRelPath));
  if (isPathInside(topologyFullPath, normTarget)) {
    if (
      writeTextIfChanged(
        topologyFullPath,
        `${JSON.stringify(resolvedStyle.topology, null, 2)}\n`
      )
    ) {
      rewrittenFiles.push(topologyRelPath);
    }
  }

  const hasBrokenDepth = classification.brokenDepth.length > 0;
  const exitCode = hasBrokenDepth ? 2 : 0;

  return {
    ok: true,
    exitCode,
    durationMs: Date.now() - startedMs,
    projectRoot: normTarget,
    projectRootRealpath: wtState.targetWorktreeRealpath,
    projectRootHash: wtState.projectRootHash,
    isLinkedWorktree: wtState.isLinkedWorktree,
    mainWorktreePath: wtState.mainWorktreePath,
    branch: wtState.branch,
    sharedLocalPackagesPolicy: effectivePolicy,
    purgedStaleBridge: bridgePurge.purged,
    purgedBridgeReason: bridgePurge.reason,
    sharedExternalPackages: classification.externalShared.map((p) => ({
      packageName: p.packageName,
      path: p.relativePath,
      resolvedPath: p.resolvedPath,
      readOnly: p.isReadOnly
    })),
    brokenFileDependencies: classification.brokenDepth,
    recommendedSiblingPath: classification.recommendedSiblingPath,
    rewrittenFiles
  };
}

module.exports = {
  SHARED_WT_BADGE,
  isValidUnityProjectDirectory,
  rewriteRootPrefixesInText,
  upsertWorktreeSectionInAgentContext,
  runWorktreeInit
};
