'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const {
  readJsonSafe,
  resolveSharedLocalPackagesPolicy,
  normalizeFsPath,
  toPathKey,
  pathsEqual,
  isPathInside,
  resolveGitDirs,
  loadMonocleConfig
} = require('../upmIndexLoader');

const DEFAULT_WORKTREES_CONFIG = Object.freeze({
  enabled: true,
  uwtScriptPath: '',
  defaultParentDir: '..',
  sharedLocalPackagesPolicy: 'readonly',
  goldenDriftCommitThreshold: 50,
  autoReopenUnityAfterSeed: true,
  autoConfigureAgentHooks: true
});

/**
 * Resolve symlinks / junctions to canonical physical full path on disk.
 * Uses `fs.realpathSync.native` when the path exists; if leaf segments do not exist yet,
 * resolves the deepest existing ancestor via `fs.realpathSync.native` and appends remaining segments.
 *
 * @param {string} targetPath
 * @returns {string}
 */
function resolvePhysicalRealpath(targetPath) {
  if (!targetPath || typeof targetPath !== 'string') return '';
  const abs = path.resolve(targetPath);
  try {
    return fs.realpathSync.native(abs);
  } catch {
    // Walk upward to resolve symlinks on existing parent directories (e.g. /var -> /private/var on macOS)
    const trailingSegments = [];
    let current = abs;
    while (current) {
      try {
        const realAncestor = fs.realpathSync.native(current);
        return trailingSegments.length > 0
          ? path.join(realAncestor, ...trailingSegments.reverse())
          : realAncestor;
      } catch {
        const parent = path.dirname(current);
        if (parent === current) break;
        trailingSegments.push(path.basename(current));
        current = parent;
      }
    }
    return abs;
  }
}

/**
 * Walk upward from `targetPath` until an existing directory on disk is found.
 * Used when `worktrees.defaultParentDir` points to a not-yet-created directory so
 * filesystem volume and Copy-on-Write checks probe the nearest existing ancestor mount.
 *
 * @param {string} targetPath
 * @returns {string}
 */
function findNearestExistingDirectory(targetPath) {
  if (!targetPath || typeof targetPath !== 'string') return '';
  let curr = normalizeFsPath(targetPath);
  while (curr) {
    try {
      if (fs.existsSync(curr) && fs.statSync(curr).isDirectory()) {
        return curr;
      }
    } catch {
      // Continue walking up
    }
    const parent = path.dirname(curr);
    if (parent === curr) break;
    curr = parent;
  }
  return normalizeFsPath(targetPath);
}

/**
 * Fold ASCII uppercase A-Z to lowercase a-z deterministically (locale-independent).
 * @param {string} input
 * @returns {string}
 */
function foldAsciiLowercase(input) {
  return String(input || '').replace(/[A-Z]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) + 32)
  );
}

/**
 * Normalize an already-resolved physical path per Monocle's v0.9.0 canonical hashing contract:
 *  1. Replace all `\` with `/`
 *  2. Strip trailing `/` (except bare POSIX root `/`)
 *  3. Lowercase ASCII characters ONLY on case-insensitive OS platforms (`win32` and `darwin`),
 *     preserving exact casing on `linux`.
 *
 * @param {string} physicalPath
 * @param {string} [platform]
 * @returns {string}
 */
function canonicalizePathForHash(physicalPath, platform = process.platform) {
  if (!physicalPath || typeof physicalPath !== 'string') return '';
  let norm = physicalPath.replace(/\\/g, '/');
  while (norm.length > 1 && norm.endsWith('/')) {
    norm = norm.slice(0, -1);
  }
  const isCaseInsensitive = platform === 'win32' || platform === 'darwin';
  return isCaseInsensitive ? foldAsciiLowercase(norm) : norm;
}

/**
 * Compute the 16-character lowercase hex SHA-256 prefix (`projectRootHash`) for a project root.
 * Identical across C# (`MonocleWorktreeManager.ComputeProjectRootHash`) and Node.js.
 *
 * @param {string} projectRoot
 * @param {{ platform?: string, skipRealpath?: boolean }} [options]
 * @returns {string}
 */
function computeProjectRootHash(projectRoot, options = {}) {
  if (!projectRoot || typeof projectRoot !== 'string') return '';
  const platform = options.platform || process.platform;
  const physical = options.skipRealpath
    ? projectRoot
    : resolvePhysicalRealpath(projectRoot);
  const canonical = canonicalizePathForHash(physical, platform);
  return crypto
    .createHash('sha256')
    .update(Buffer.from(canonical, 'utf8'))
    .digest('hex')
    .slice(0, 16);
}

/**
 * Normalize `ProjectSettings/Monocle.json` `worktrees` configuration block with safe defaults.
 * @param {any} rawMonocleConfig
 * @returns {{
 *   enabled: boolean,
 *   uwtScriptPath: string,
 *   defaultParentDir: string,
 *   sharedLocalPackagesPolicy: 'readonly' | 'writable',
 *   goldenDriftCommitThreshold: number,
 *   autoReopenUnityAfterSeed: boolean,
 *   autoConfigureAgentHooks: boolean
 * }}
 */
function normalizeWorktreesConfig(rawMonocleConfig) {
  const root =
    rawMonocleConfig && typeof rawMonocleConfig === 'object' ? rawMonocleConfig : {};
  const wt = root.worktrees && typeof root.worktrees === 'object' ? root.worktrees : {};

  const sharedLocalPackagesPolicy = resolveSharedLocalPackagesPolicy(root);

  let threshold = DEFAULT_WORKTREES_CONFIG.goldenDriftCommitThreshold;
  if (
    typeof wt.goldenDriftCommitThreshold === 'number' &&
    Number.isFinite(wt.goldenDriftCommitThreshold) &&
    wt.goldenDriftCommitThreshold >= 1
  ) {
    threshold = Math.trunc(wt.goldenDriftCommitThreshold);
  }

  return {
    enabled:
      wt.enabled !== undefined ? Boolean(wt.enabled) : DEFAULT_WORKTREES_CONFIG.enabled,
    uwtScriptPath:
      typeof wt.uwtScriptPath === 'string' ? wt.uwtScriptPath.trim() : '',
    defaultParentDir:
      typeof wt.defaultParentDir === 'string' && wt.defaultParentDir.trim()
        ? wt.defaultParentDir.trim()
        : DEFAULT_WORKTREES_CONFIG.defaultParentDir,
    sharedLocalPackagesPolicy,
    goldenDriftCommitThreshold: threshold,
    autoReopenUnityAfterSeed:
      wt.autoReopenUnityAfterSeed !== undefined
        ? Boolean(wt.autoReopenUnityAfterSeed)
        : DEFAULT_WORKTREES_CONFIG.autoReopenUnityAfterSeed,
    autoConfigureAgentHooks:
      wt.autoConfigureAgentHooks !== undefined
        ? Boolean(wt.autoConfigureAgentHooks)
        : DEFAULT_WORKTREES_CONFIG.autoConfigureAgentHooks
  };
}

/**
 * Sanitize a Git branch name into a filesystem-safe suffix for sibling worktree directories
 * (e.g. `feat/ai-director` -> `feat-ai-director`).
 * @param {string} branchName
 * @returns {string}
 */
function sanitizeBranchForFolderName(branchName) {
  const cleaned = String(branchName || '')
    .trim()
    .replace(/^refs\/heads\//, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '');
  return cleaned || 'worktree';
}

/**
 * Read current Git branch and HEAD SHA directly from `.git` metadata without spawning a child process.
 * @param {string} gitDir
 * @param {string} commonDir
 * @returns {{ branch: string | null, headSha: string | null, detached: boolean }}
 */
function readGitHeadFromDisk(gitDir, commonDir) {
  try {
    const headFile = path.join(gitDir, 'HEAD');
    if (!fs.existsSync(headFile)) {
      return { branch: null, headSha: null, detached: false };
    }
    const rawHead = fs.readFileSync(headFile, 'utf8').trim();
    if (rawHead.startsWith('ref:')) {
      const refPath = rawHead.slice(4).trim();
      const branch = refPath.startsWith('refs/heads/')
        ? refPath.slice('refs/heads/'.length)
        : refPath;

      let headSha = null;
      const localRefFile = path.join(gitDir, ...refPath.split('/'));
      const commonRefFile = path.join(commonDir, ...refPath.split('/'));
      if (fs.existsSync(localRefFile)) {
        headSha = fs.readFileSync(localRefFile, 'utf8').trim() || null;
      } else if (fs.existsSync(commonRefFile)) {
        headSha = fs.readFileSync(commonRefFile, 'utf8').trim() || null;
      } else {
        const packedRefs = path.join(commonDir, 'packed-refs');
        if (fs.existsSync(packedRefs)) {
          const lines = fs.readFileSync(packedRefs, 'utf8').split(/\r?\n/);
          for (const line of lines) {
            if (!line || line.startsWith('#') || line.startsWith('^')) continue;
            const spaceIdx = line.indexOf(' ');
            if (spaceIdx > 0 && line.slice(spaceIdx + 1).trim() === refPath) {
              headSha = line.slice(0, spaceIdx).trim();
              break;
            }
          }
        }
      }
      return { branch, headSha, detached: false };
    }

    return {
      branch: null,
      headSha: /^[0-9a-f]{7,40}$/i.test(rawHead) ? rawHead : null,
      detached: true
    };
  } catch {
    return { branch: null, headSha: null, detached: false };
  }
}

/**
 * Parse `git worktree list --porcelain` stdout into structured worktree entries.
 * @param {string} porcelainText
 * @returns {Array<{
 *   path: string,
 *   realpath: string,
 *   head: string | null,
 *   branch: string | null,
 *   detached: boolean,
 *   bare: boolean,
 *   locked: boolean,
 *   prunable: boolean,
 *   isMain: boolean
 * }>}
 */
function parseGitWorktreePorcelain(porcelainText) {
  if (!porcelainText || !String(porcelainText).trim()) return [];
  const entries = [];
  let current = null;

  const flush = () => {
    if (!current || !current.path) return;
    entries.push({
      path: normalizeFsPath(current.path),
      realpath: normalizeFsPath(resolvePhysicalRealpath(current.path)),
      head: current.head || null,
      branch: current.branch || null,
      detached: Boolean(current.detached),
      bare: Boolean(current.bare),
      locked: Boolean(current.locked),
      prunable: Boolean(current.prunable),
      isMain: entries.length === 0
    });
    current = null;
  };

  for (const rawLine of String(porcelainText).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      flush();
      continue;
    }
    if (line.startsWith('worktree ')) {
      flush();
      current = { path: line.slice('worktree '.length).trim() };
    } else if (current) {
      if (line.startsWith('HEAD ')) {
        current.head = line.slice('HEAD '.length).trim();
      } else if (line.startsWith('branch ')) {
        const ref = line.slice('branch '.length).trim();
        current.branch = ref.startsWith('refs/heads/')
          ? ref.slice('refs/heads/'.length)
          : ref;
      } else if (line === 'detached') {
        current.detached = true;
      } else if (line === 'bare') {
        current.bare = true;
      } else if (line === 'locked' || line.startsWith('locked ')) {
        current.locked = true;
      } else if (line === 'prunable' || line.startsWith('prunable ')) {
        current.prunable = true;
      }
    }
  }
  flush();
  return entries;
}

/**
 * Inspect Git worktree topology for a Unity project root.
 * Combines instant `.git` / `commondir` disk checks with `git worktree list --porcelain` (when `runGitCli` is true),
 * and gracefully handles non-Git / cloned test fixtures by inferring `mainWorktreePath` from ancestor Unity roots
 * or cloned `Library/Monocle/upm-packages.json` / `bridge.json` metadata.
 *
 * @param {string} targetWorktreePath
 * @param {{ runGitCli?: boolean, inferFromClonedMetadata?: boolean }} [options]
 */
function inspectGitWorktreeState(targetWorktreePath, options = {}) {
  const runGitCli = options.runGitCli !== false;
  const inferFromClonedMetadata = Boolean(options.inferFromClonedMetadata);

  const normTarget = normalizeFsPath(targetWorktreePath);
  const realTarget = normalizeFsPath(resolvePhysicalRealpath(normTarget));
  const projectRootHash = computeProjectRootHash(normTarget);

  const dotGitPath = path.join(normTarget, '.git');
  let dotGitIsFile = false;
  let dotGitIsDir = false;
  try {
    if (fs.existsSync(dotGitPath)) {
      const st = fs.statSync(dotGitPath);
      dotGitIsFile = st.isFile();
      dotGitIsDir = st.isDirectory();
    }
  } catch {
    // Ignore stat errors
  }

  const gitDirs = resolveGitDirs(normTarget);
  let gitDir = gitDirs ? normalizeFsPath(gitDirs.gitDir) : null;
  let commonDir = gitDirs ? normalizeFsPath(gitDirs.commonDir) : null;
  let branch = null;
  let headSha = null;
  let worktrees = [];

  if (gitDir && commonDir) {
    const headInfo = readGitHeadFromDisk(gitDir, commonDir);
    branch = headInfo.branch;
    headSha = headInfo.headSha;
  }

  if (runGitCli && (dotGitIsFile || dotGitIsDir || gitDirs)) {
    try {
      const stdout = execFileSync(
        'git',
        ['-C', normTarget, 'worktree', 'list', '--porcelain'],
        {
          encoding: 'utf8',
          timeout: 2500,
          stdio: ['ignore', 'pipe', 'ignore'],
          windowsHide: true
        }
      );
      worktrees = parseGitWorktreePorcelain(stdout);
    } catch {
      worktrees = [];
    }
  }

  let mainWorktreePath = null;
  if (worktrees.length > 0) {
    mainWorktreePath = worktrees[0].realpath || worktrees[0].path;
    const matchedSelf = worktrees.find(
      (w) => pathsEqual(w.realpath, realTarget) || pathsEqual(w.path, normTarget)
    );
    if (matchedSelf) {
      if (!branch && matchedSelf.branch) branch = matchedSelf.branch;
      if (!headSha && matchedSelf.head) headSha = matchedSelf.head;
    }
  } else if (commonDir && path.basename(commonDir).toLowerCase() === '.git') {
    mainWorktreePath = normalizeFsPath(
      resolvePhysicalRealpath(path.dirname(commonDir))
    );
  }

  let isLinkedWorktree = false;
  if (dotGitIsFile) {
    isLinkedWorktree = true;
  } else if (
    gitDir &&
    commonDir &&
    !pathsEqual(gitDir, commonDir)
  ) {
    isLinkedWorktree = true;
  } else if (
    worktrees.length > 1 &&
    mainWorktreePath &&
    !pathsEqual(mainWorktreePath, realTarget) &&
    !pathsEqual(mainWorktreePath, normTarget)
  ) {
    isLinkedWorktree = true;
  }

  // Fallback for nested non-git or synthetic cloned worktree fixtures (e.g. `.worktrees/nested` or block-cloned dir)
  if (!mainWorktreePath || pathsEqual(mainWorktreePath, realTarget)) {
    if (inferFromClonedMetadata) {
      // 1. Check if nested under an enclosing main Unity project (e.g. <MainRepo>/.worktrees/nested)
      let ancestor = path.dirname(realTarget);
      while (ancestor && ancestor !== path.dirname(ancestor)) {
        if (
          fs.existsSync(path.join(ancestor, 'Packages', 'manifest.json')) &&
          fs.existsSync(path.join(ancestor, 'ProjectSettings'))
        ) {
          mainWorktreePath = normalizeFsPath(resolvePhysicalRealpath(ancestor));
          isLinkedWorktree = true;
          break;
        }
        ancestor = path.dirname(ancestor);
      }

      // 2. Check cloned Library/Monocle/upm-packages.json or bridge.json origin projectRoot
      if (!isLinkedWorktree) {
        const upmIdx = readJsonSafe(
          path.join(normTarget, 'Library', 'Monocle', 'upm-packages.json')
        );
        const bridgeMeta = readJsonSafe(
          path.join(normTarget, 'Library', 'Monocle', 'bridge.json')
        );
        const originCandidate =
          (bridgeMeta &&
            (bridgeMeta.projectRootRealpath || bridgeMeta.projectRoot)) ||
          (upmIdx && upmIdx.projectRoot) ||
          null;
        if (
          originCandidate &&
          typeof originCandidate === 'string' &&
          !pathsEqual(originCandidate, realTarget) &&
          !pathsEqual(originCandidate, normTarget)
        ) {
          mainWorktreePath = normalizeFsPath(
            fs.existsSync(originCandidate)
              ? resolvePhysicalRealpath(originCandidate)
              : originCandidate
          );
          isLinkedWorktree = true;
        }
      }
    }
  }

  if (!mainWorktreePath) {
    mainWorktreePath = realTarget;
  }

  return {
    targetWorktreePath: normTarget,
    targetWorktreeRealpath: realTarget,
    projectRootHash,
    mainWorktreePath,
    isLinkedWorktree,
    dotGitIsFile,
    gitDir,
    gitCommonDir: commonDir,
    branch: branch || null,
    headSha: headSha || null,
    worktrees
  };
}

/**
 * Classify all `"file:..."` dependencies in `Packages/manifest.json` for worktree safety:
 *  - `internal`: exists inside `targetWorktreePath` -> writable
 *  - `external-shared`: exists outside `targetWorktreePath` while `isLinkedWorktree === true` -> shared across worktrees
 *  - `external-editable`: exists outside `targetWorktreePath` in a single/main worktree -> writable
 *  - `broken-depth`: missing at `targetWorktreePath`'s nesting depth (especially when resolvable from `mainWorktreePath`)
 *
 * @param {string} targetWorktreePath
 * @param {{
 *   mainWorktreePath?: string | null,
 *   isLinkedWorktree?: boolean,
 *   sharedLocalPackagesPolicy?: 'readonly' | 'writable',
 *   branch?: string | null
 * }} [options]
 */
function classifyManifestFileDependencies(targetWorktreePath, options = {}) {
  const normTarget = normalizeFsPath(targetWorktreePath);
  const realTarget = normalizeFsPath(resolvePhysicalRealpath(normTarget));
  const mainRoot = options.mainWorktreePath
    ? normalizeFsPath(options.mainWorktreePath)
    : realTarget;
  const isLinkedWorktree = Boolean(options.isLinkedWorktree);
  const policy =
    options.sharedLocalPackagesPolicy === 'writable' ? 'writable' : 'readonly';
  const branchSlug = sanitizeBranchForFolderName(options.branch || 'feature');
  const mainFolderName = path.basename(mainRoot || realTarget);
  const recommendedSiblingPath = `../${mainFolderName}-${branchSlug}`;

  const manifestPath = path.join(normTarget, 'Packages', 'manifest.json');
  const manifest = readJsonSafe(manifestPath) || {};
  const deps =
    manifest.dependencies && typeof manifest.dependencies === 'object'
      ? manifest.dependencies
      : {};

  const packagesDir = path.join(normTarget, 'Packages');
  const entries = [];
  const externalShared = [];
  const brokenDepth = [];
  const internal = [];

  for (const [packageName, rawSpec] of Object.entries(deps)) {
    if (typeof rawSpec !== 'string' || !rawSpec.startsWith('file:')) continue;
    const rawRelOrAbs = rawSpec.slice('file:'.length).trim();
    if (!rawRelOrAbs) continue;

    const normalizedSpecPath =
      process.platform === 'win32' ? rawRelOrAbs : rawRelOrAbs.replace(/\\/g, '/');
    const candidatePath = normalizeFsPath(
      path.resolve(packagesDir, normalizedSpecPath)
    );
    const existsAtTarget = fs.existsSync(candidatePath);

    if (existsAtTarget) {
      const realCandidate = normalizeFsPath(resolvePhysicalRealpath(candidatePath));
      const insideTarget =
        isPathInside(candidatePath, normTarget) ||
        isPathInside(realCandidate, realTarget);
      const relFromTarget =
        path.relative(normTarget, candidatePath).replace(/\\/g, '/') || '.';

      if (insideTarget) {
        const item = {
          packageName,
          spec: rawSpec,
          rawTarget: rawRelOrAbs,
          resolvedPath: candidatePath,
          relativePath: relFromTarget,
          kind: 'internal',
          isReadOnly: false,
          sharedAcrossWorktrees: false,
          reason: null
        };
        entries.push(item);
        internal.push(item);
      } else if (isLinkedWorktree) {
        const isReadOnly = policy !== 'writable';
        const item = {
          packageName,
          spec: rawSpec,
          rawTarget: rawRelOrAbs,
          resolvedPath: candidatePath,
          relativePath: relFromTarget,
          kind: 'external-shared',
          isReadOnly,
          sharedAcrossWorktrees: true,
          reason: isReadOnly ? 'shared-worktree-package' : null
        };
        entries.push(item);
        externalShared.push(item);
      } else {
        const item = {
          packageName,
          spec: rawSpec,
          rawTarget: rawRelOrAbs,
          resolvedPath: candidatePath,
          relativePath: relFromTarget,
          kind: 'external-editable',
          isReadOnly: false,
          sharedAcrossWorktrees: false,
          reason: null
        };
        entries.push(item);
      }
      continue;
    }

    // Candidate does not exist at targetWorktreePath/Packages/<rawRelOrAbs>
    const mainPackagesDir = path.join(mainRoot, 'Packages');
    const mainCandidatePath = normalizeFsPath(
      path.resolve(mainPackagesDir, normalizedSpecPath)
    );
    const existsAtMain =
      !pathsEqual(mainRoot, normTarget) && fs.existsSync(mainCandidatePath);

    const message = existsAtMain
      ? `Local UPM dependency '${packageName}' ('${rawSpec}') resolves to '${mainCandidatePath}' from main worktree '${mainRoot}', but breaks at '${candidatePath}' due to worktree directory nesting depth. Place worktrees in a sibling folder such as '${recommendedSiblingPath}' (defaultParentDir: '..').`
      : `Local UPM dependency '${packageName}' ('${rawSpec}') does not exist at '${candidatePath}'. If this worktree is nested (e.g. '.worktrees/...'), place it in a sibling directory such as '${recommendedSiblingPath}' so relative 'file:../' offsets match the main repository.`;

    const brokenItem = {
      packageName,
      spec: rawSpec,
      rawTarget: rawRelOrAbs,
      attemptedPath: candidatePath,
      mainResolvedPath: existsAtMain ? mainCandidatePath : null,
      existsAtMainWorktree: existsAtMain,
      recommendedSiblingPath,
      kind: 'broken-depth',
      message
    };
    entries.push(brokenItem);
    brokenDepth.push(brokenItem);
  }

  return {
    policy,
    isLinkedWorktree,
    recommendedSiblingPath,
    entries,
    internal,
    externalShared,
    brokenDepth
  };
}

/**
 * Load effective `worktrees` configuration for `projectRoot`.
 * @param {string} projectRoot
 */
function loadWorktreesConfig(projectRoot) {
  return normalizeWorktreesConfig(loadMonocleConfig(projectRoot));
}

module.exports = {
  DEFAULT_WORKTREES_CONFIG,
  resolvePhysicalRealpath,
  findNearestExistingDirectory,
  foldAsciiLowercase,
  canonicalizePathForHash,
  computeProjectRootHash,
  normalizeWorktreesConfig,
  loadWorktreesConfig,
  sanitizeBranchForFolderName,
  readGitHeadFromDisk,
  parseGitWorktreePorcelain,
  inspectGitWorktreeState,
  classifyManifestFileDependencies
};
