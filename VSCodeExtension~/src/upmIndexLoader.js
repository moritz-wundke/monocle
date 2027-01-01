const fs = require('fs');
const path = require('path');

const UPM_INDEX_REL_PATH = path.join('Library', 'Monocle', 'upm-packages.json');
const MONOCLE_CONFIG_REL_PATH = path.join('ProjectSettings', 'Monocle.json');

/**
 * Strip single-line, block comments, and trailing commas from JSONC text.
 * @param {string} raw
 * @returns {string}
 */
function stripJsonComments(raw) {
  let out = '';
  let inString = false;
  let inLine = false;
  let inBlock = false;

  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    const next = i + 1 < raw.length ? raw[i + 1] : '';

    if (inLine) {
      if (c === '\n' || c === '\r') {
        inLine = false;
        out += c;
      }
      continue;
    }
    if (inBlock) {
      if (c === '*' && next === '/') {
        inBlock = false;
        i++;
      }
      continue;
    }
    if (inString) {
      out += c;
      if (c === '\\' && next) {
        out += next;
        i++;
      } else if (c === '"') {
        inString = false;
      }
      continue;
    }
    if (c === '"') {
      inString = true;
      out += c;
    } else if (c === '/' && next === '/') {
      inLine = true;
      i++;
    } else if (c === '/' && next === '*') {
      inBlock = true;
      i++;
    } else {
      out += c;
    }
  }

  // Remove trailing commas
  let clean = '';
  inString = false;
  for (let i = 0; i < out.length; i++) {
    const c = out[i];
    const next = i + 1 < out.length ? out[i + 1] : '';
    if (inString) {
      clean += c;
      if (c === '\\' && next) {
        clean += next;
        i++;
      } else if (c === '"') {
        inString = false;
      }
      continue;
    }
    if (c === '"') {
      inString = true;
      clean += c;
      continue;
    }
    if (c === ',') {
      let j = i + 1;
      while (j < out.length && /\s/.test(out[j])) j++;
      if (j < out.length && (out[j] === '}' || out[j] === ']')) {
        continue;
      }
    }
    clean += c;
  }
  return clean;
}

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(stripJsonComments(raw));
  } catch {
    return null;
  }
}

/**
 * Write UTF-8 text to `filePath` only when its content differs from what is already on disk.
 * Automatically creates parent directories when writing.
 * @param {string} filePath
 * @param {string} content
 * @returns {boolean} `true` if written/updated, `false` if already identical.
 */
function writeTextIfChanged(filePath, content) {
  if (fs.existsSync(filePath)) {
    try {
      if (fs.readFileSync(filePath, 'utf8') === content) return false;
    } catch {
      // Proceed to overwrite unreadable file
    }
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
  return true;
}

/**
 * Extract normalized `worktrees.sharedLocalPackagesPolicy` (`'readonly' | 'writable'`) from raw `Monocle.json`.
 * @param {any} monocleConfig
 * @returns {'readonly' | 'writable'}
 */
function resolveSharedLocalPackagesPolicy(monocleConfig) {
  const raw =
    monocleConfig &&
    monocleConfig.worktrees &&
    typeof monocleConfig.worktrees.sharedLocalPackagesPolicy === 'string'
      ? monocleConfig.worktrees.sharedLocalPackagesPolicy.trim().toLowerCase()
      : 'readonly';
  return raw === 'writable' ? 'writable' : 'readonly';
}

const IS_CASE_INSENSITIVE_FS =
  process.platform === 'win32' || process.platform === 'darwin';

function normalizeFsPath(p) {
  if (!p) return '';
  let resolved = path.resolve(p);
  if (process.platform === 'win32' && /^[a-z]:/.test(resolved)) {
    resolved = resolved[0].toUpperCase() + resolved.slice(1);
  }
  const root = path.parse(resolved).root;
  if (resolved.length > root.length) {
    resolved = resolved.replace(/[\\/]+$/, '');
  }
  return resolved;
}

function toPathKey(p) {
  const norm = normalizeFsPath(p);
  return IS_CASE_INSENSITIVE_FS ? norm.toLowerCase() : norm;
}

function pathsEqual(a, b) {
  if (!a || !b) return false;
  return toPathKey(a) === toPathKey(b);
}

function isPathInside(candidate, parentDir) {
  if (!candidate || !parentDir) return false;
  const kc = toPathKey(candidate);
  const kp = toPathKey(parentDir);
  if (kc === kp) return true;
  const prefix = kp.endsWith(path.sep) ? kp : kp + path.sep;
  return kc.startsWith(prefix);
}

/**
 * Walk upward from startDir to find the nearest enclosing Git repository root.
 * @param {string} startDir
 * @returns {string | null}
 */
function findGitRepoRoot(startDir) {
  if (!startDir) return null;
  let current = normalizeFsPath(startDir);
  while (true) {
    const dotGit = path.join(current, '.git');
    if (fs.existsSync(dotGit)) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

/**
 * Resolve the active gitDir and shared commonDir (for worktrees/submodules) of a Git repository root.
 * @param {string} repoRoot
 * @returns {{ gitDir: string, commonDir: string } | null}
 */
function resolveGitDirs(repoRoot) {
  if (!repoRoot) return null;
  const dotGit = path.join(repoRoot, '.git');
  try {
    const st = fs.statSync(dotGit);
    let gitDir = null;
    if (st.isDirectory()) {
      gitDir = dotGit;
    } else if (st.isFile()) {
      const raw = fs.readFileSync(dotGit, 'utf8');
      const match = /^gitdir:\s*(.+)$/im.exec(raw);
      if (match && match[1]) {
        gitDir = path.resolve(repoRoot, match[1].trim());
      }
    }
    if (!gitDir || !fs.existsSync(gitDir)) return null;

    let commonDir = gitDir;
    const commonDirFile = path.join(gitDir, 'commondir');
    if (fs.existsSync(commonDirFile)) {
      const relCommon = fs.readFileSync(commonDirFile, 'utf8').trim();
      if (relCommon) {
        const resolvedCommon = path.resolve(gitDir, relCommon);
        if (fs.existsSync(resolvedCommon)) {
          commonDir = resolvedCommon;
        }
      }
    }
    return { gitDir, commonDir };
  } catch {
    return null;
  }
}

function gitConfigFileHasRemote(configPath) {
  try {
    if (!fs.existsSync(configPath)) return false;
    const content = fs.readFileSync(configPath, 'utf8');
    const lines = content.split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';')) continue;
      if (/^\[\s*remote(?:\s+"[^"]+"|\.[^\]\s]+)\s*\]/i.test(trimmed)) {
        return true;
      }
    }
  } catch {
    // Ignore unreadable config
  }
  return false;
}

/**
 * Fast filesystem check for whether a Git repository has at least one configured remote.
 * Supports standard .git folders, submodules, and git worktrees.
 * @param {string} repoRoot
 * @returns {boolean}
 */
function hasGitRemote(repoRoot) {
  const dirs = resolveGitDirs(repoRoot);
  if (!dirs) return false;
  if (gitConfigFileHasRemote(path.join(dirs.commonDir, 'config'))) return true;
  if (dirs.gitDir !== dirs.commonDir && gitConfigFileHasRemote(path.join(dirs.gitDir, 'config'))) {
    return true;
  }
  try {
    const remotesDir = path.join(dirs.commonDir, 'remotes');
    if (fs.existsSync(remotesDir) && fs.readdirSync(remotesDir).length > 0) {
      return true;
    }
  } catch {
    // Ignore unreadable directory
  }
  return false;
}

function loadMonocleConfig(projectRoot) {
  if (!projectRoot) return null;
  return readJsonSafe(path.join(projectRoot, MONOCLE_CONFIG_REL_PATH));
}

/**
 * Locate the Unity project root from a list of workspace folder paths.
 * @param {string[]} folderPaths
 * @returns {string | null}
 */
function locateUnityProjectRoot(folderPaths) {
  if (!Array.isArray(folderPaths)) return null;
  for (const folderPath of folderPaths) {
    if (
      fs.existsSync(path.join(folderPath, 'ProjectSettings', 'ProjectVersion.txt')) ||
      fs.existsSync(path.join(folderPath, 'Packages', 'manifest.json'))
    ) {
      return normalizeFsPath(folderPath);
    }
  }
  return null;
}

function mapLockSourceToPascal(rawSource) {
  switch (String(rawSource || '').toLowerCase()) {
    case 'embedded':
      return 'Embedded';
    case 'local':
      return 'Local';
    case 'registry':
      return 'Registry';
    case 'builtin':
      return 'BuiltIn';
    case 'git':
      return 'Git';
    case 'local-tarball':
    case 'localtarball':
      return 'LocalTarball';
    default:
      return 'Unknown';
  }
}

function resolveSolutionFileName(projectRoot) {
  const projectName = path.basename(projectRoot);
  const slnx = `${projectName}.slnx`;
  if (fs.existsSync(path.join(projectRoot, slnx))) return slnx;
  const sln = `${projectName}.sln`;
  if (fs.existsSync(path.join(projectRoot, sln))) return sln;
  return slnx;
}

/**
 * Discover embedded packages directly under <projectRoot>/Packages/*.
 * @param {string} projectRoot
 * @returns {Map<string, { dirPath: string, pkgJson: any }>}
 */
function scanEmbeddedPackagesOnDisk(projectRoot) {
  const result = new Map();
  const packagesDir = path.join(projectRoot, 'Packages');
  if (!fs.existsSync(packagesDir)) return result;

  let entries = [];
  try {
    entries = fs.readdirSync(packagesDir, { withFileTypes: true });
  } catch {
    return result;
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dirPath = path.join(packagesDir, entry.name);
    const pkgJson = readJsonSafe(path.join(dirPath, 'package.json'));
    if (pkgJson && typeof pkgJson.name === 'string' && pkgJson.name.trim()) {
      result.set(pkgJson.name.trim(), { dirPath: normalizeFsPath(dirPath), pkgJson });
    }
  }
  return result;
}

/**
 * Build a map of packageName -> directory path inside Library/PackageCache.
 * @param {string} projectRoot
 * @returns {Map<string, string>}
 */
function scanPackageCacheOnDisk(projectRoot) {
  const cacheMap = new Map();
  const cacheDir = path.join(projectRoot, 'Library', 'PackageCache');
  if (!fs.existsSync(cacheDir)) return cacheMap;

  let entries = [];
  try {
    entries = fs.readdirSync(cacheDir, { withFileTypes: true });
  } catch {
    return cacheMap;
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const fullPath = normalizeFsPath(path.join(cacheDir, entry.name));
    const atIdx = entry.name.indexOf('@');
    const pkgName = atIdx > 0 ? entry.name.slice(0, atIdx) : entry.name;
    cacheMap.set(pkgName, fullPath);
  }
  return cacheMap;
}

function buildPackageEntryFromDisk({
  name,
  source,
  resolvedPath,
  isDirectDependency,
  lockEntry,
  projectRoot,
  packageCacheRoot
}) {
  const pkgJson = readJsonSafe(path.join(resolvedPath, 'package.json')) || {};
  const version =
    pkgJson.version ||
    (lockEntry && typeof lockEntry.version === 'string' && !lockEntry.version.startsWith('file:')
      ? lockEntry.version
      : '') ||
    '';
  const displayName =
    (typeof pkgJson.displayName === 'string' && pkgJson.displayName.trim()) || name;
  const description = typeof pkgJson.description === 'string' ? pkgJson.description : '';
  const isModule =
    String(pkgJson.type || '').toLowerCase() === 'module' ||
    name.toLowerCase().startsWith('com.unity.modules.');

  const isReadOnly =
    (source !== 'Embedded' && source !== 'Local') ||
    isPathInside(resolvedPath, packageCacheRoot);

  let gitRepoRoot = null;
  let gitRepoRelativePath = null;
  let gitHasRemote = false;
  if (!isReadOnly) {
    gitRepoRoot = findGitRepoRoot(resolvedPath);
    if (gitRepoRoot) {
      const rel = path.relative(gitRepoRoot, resolvedPath).replace(/\\/g, '/');
      gitRepoRelativePath = rel || '.';
      gitHasRemote = hasGitRemote(gitRepoRoot);
    }
  }

  const rawDeps =
    (lockEntry && lockEntry.dependencies) ||
    (pkgJson && pkgJson.dependencies) ||
    {};
  const dependencies = Object.entries(rawDeps).map(([depName, depVer]) => ({
    name: depName,
    version: String(depVer || '')
  }));

  return {
    name,
    displayName,
    version,
    source,
    resolvedPath: normalizeFsPath(resolvedPath),
    assetPath: `Packages/${name}`,
    description,
    isDirectDependency: Boolean(isDirectDependency),
    isModule,
    isReadOnly,
    hasAsmdef: false,
    isInSolution: true,
    gitRepoRoot,
    gitRepoRelativePath,
    gitHasRemote,
    upmGitHash: lockEntry && lockEntry.hash ? String(lockEntry.hash) : null,
    upmGitRevision: null,
    dependencies
  };
}

/**
 * Fallback UPM discovery directly from manifest.json, packages-lock.json, Packages/, and Library/PackageCache/.
 * Used before Unity generates Library/Monocle/upm-packages.json.
 * @param {string} projectRoot
 */
function loadFallbackUpmIndex(projectRoot) {
  const packagesDir = path.join(projectRoot, 'Packages');
  const normProjectRoot = normalizeFsPath(projectRoot);
  const hostGitDirs = resolveGitDirs(normProjectRoot);
  const isLinkedGitWorktree = Boolean(
    hostGitDirs && !pathsEqual(hostGitDirs.gitDir, hostGitDirs.commonDir)
  );
  const monocleConfig = loadMonocleConfig(normProjectRoot);
  const sharedLocalPolicy = resolveSharedLocalPackagesPolicy(monocleConfig);
  const packageCacheRoot = normalizeFsPath(path.join(projectRoot, 'Library', 'PackageCache'));
  const manifest = readJsonSafe(path.join(packagesDir, 'manifest.json')) || {};
  const manifestDeps = manifest.dependencies || {};
  const lockJson = readJsonSafe(path.join(packagesDir, 'packages-lock.json')) || {};
  const lockDeps = lockJson.dependencies || {};

  const directNames = new Set(Object.keys(manifestDeps));
  const embeddedOnDisk = scanEmbeddedPackagesOnDisk(projectRoot);
  const cachedOnDisk = scanPackageCacheOnDisk(projectRoot);

  const packagesByName = new Map();

  // 1. Embedded packages physically in Packages/<dir>
  for (const [pkgName, info] of embeddedOnDisk.entries()) {
    const lockEntry = lockDeps[pkgName] || null;
    packagesByName.set(
      pkgName,
      buildPackageEntryFromDisk({
        name: pkgName,
        source: 'Embedded',
        resolvedPath: info.dirPath,
        isDirectDependency: true,
        lockEntry,
        projectRoot,
        packageCacheRoot
      })
    );
  }

  // 2. Packages from packages-lock.json
  for (const [pkgName, lockEntry] of Object.entries(lockDeps)) {
    if (packagesByName.has(pkgName)) continue;
    const source = mapLockSourceToPascal(lockEntry.source);
    let resolvedPath = null;

    if (source === 'Local' && typeof lockEntry.version === 'string' && lockEntry.version.startsWith('file:')) {
      const relTarget = lockEntry.version.slice('file:'.length).replace(/\\/g, '/');
      resolvedPath = path.resolve(packagesDir, relTarget);
    } else if (source === 'Embedded') {
      const relTarget =
        typeof lockEntry.version === 'string' && lockEntry.version.startsWith('file:')
          ? lockEntry.version.slice('file:'.length).replace(/\\/g, '/')
          : pkgName;
      resolvedPath = path.resolve(packagesDir, relTarget);
    } else if (cachedOnDisk.has(pkgName)) {
      resolvedPath = cachedOnDisk.get(pkgName);
    }

    if (!resolvedPath || !fs.existsSync(resolvedPath)) continue;

    const isDirect = directNames.has(pkgName) || lockEntry.depth === 0;
    packagesByName.set(
      pkgName,
      buildPackageEntryFromDisk({
        name: pkgName,
        source,
        resolvedPath,
        isDirectDependency: isDirect,
        lockEntry,
        projectRoot,
        packageCacheRoot
      })
    );
  }

  // 3. Direct file: dependencies from manifest.json not yet in packages-lock.json
  for (const [pkgName, rawSpec] of Object.entries(manifestDeps)) {
    if (packagesByName.has(pkgName)) continue;
    if (typeof rawSpec === 'string' && rawSpec.startsWith('file:')) {
      const targetPath = path.resolve(packagesDir, rawSpec.slice('file:'.length).replace(/\\/g, '/'));
      if (fs.existsSync(targetPath)) {
        const isEmbedded = isPathInside(targetPath, packagesDir);
        packagesByName.set(
          pkgName,
          buildPackageEntryFromDisk({
            name: pkgName,
            source: isEmbedded ? 'Embedded' : 'Local',
            resolvedPath: targetPath,
            isDirectDependency: true,
            lockEntry: null,
            projectRoot,
            packageCacheRoot
          })
        );
      }
    }
  }

  const packages = Array.from(packagesByName.values())
    .map((pkg) => {
      if (
        isLinkedGitWorktree &&
        sharedLocalPolicy === 'readonly' &&
        pkg.source === 'Local' &&
        pkg.resolvedPath &&
        !isPathInside(pkg.resolvedPath, normProjectRoot)
      ) {
        return {
          ...pkg,
          isReadOnly: true,
          sharedAcrossWorktrees: true,
          readOnlyReason: 'shared-worktree-package'
        };
      }
      return pkg;
    })
    .sort((a, b) => {
      const cmp = a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base' });
      return cmp !== 0 ? cmp : a.name.localeCompare(b.name);
    });

  const hostGitRepoRoot = findGitRepoRoot(normProjectRoot);

  const gitReposByKey = new Map();
  for (const pkg of packages) {
    if (!pkg.isReadOnly && pkg.gitRepoRoot) {
      const key = toPathKey(pkg.gitRepoRoot);
      if (!gitReposByKey.has(key)) {
        gitReposByKey.set(key, {
          root: pkg.gitRepoRoot,
          hasRemote: Boolean(pkg.gitHasRemote),
          isHostProjectRepo: Boolean(hostGitRepoRoot && pathsEqual(pkg.gitRepoRoot, hostGitRepoRoot))
        });
      }
    }
  }

  const gitRepositoryDetails = Array.from(gitReposByKey.values()).sort((a, b) =>
    a.root.localeCompare(b.root)
  );

  return {
    schemaVersion: 1,
    fromUnityIndex: false,
    projectName: path.basename(normProjectRoot),
    projectRoot: normProjectRoot,
    hostGitRepoRoot,
    monocleConfig,
    solutionFile: resolveSolutionFileName(normProjectRoot),
    gitRepositories: gitRepositoryDetails.map((d) => d.root),
    gitRepositoryDetails,
    packages
  };
}

/**
 * Load the UPM package index for a Unity project root.
 * Prefers Unity's authoritative Library/Monocle/upm-packages.json and falls back to disk resolution.
 * Also overlays any newly embedded packages created in Packages/ before Unity re-imports.
 * @param {string} projectRoot
 */
function loadUpmIndex(projectRoot) {
  const normRoot = normalizeFsPath(projectRoot);
  const indexPath = path.join(normRoot, UPM_INDEX_REL_PATH);
  const packageCacheRoot = normalizeFsPath(path.join(normRoot, 'Library', 'PackageCache'));
  const unityIndex = readJsonSafe(indexPath);

  // Fall back to disk scan if upm-packages.json is missing or was generated on another OS/mount path
  if (
    !unityIndex ||
    !Array.isArray(unityIndex.packages) ||
    (unityIndex.projectRoot && !pathsEqual(unityIndex.projectRoot, normRoot))
  ) {
    return loadFallbackUpmIndex(normRoot);
  }

  const embeddedOnDisk = scanEmbeddedPackagesOnDisk(normRoot);
  const manifest = readJsonSafe(path.join(normRoot, 'Packages', 'manifest.json')) || null;
  const manifestDeps = (manifest && manifest.dependencies) || null;
  const directNames = manifestDeps ? new Set(Object.keys(manifestDeps)) : null;

  const lockJson = readJsonSafe(path.join(normRoot, 'Packages', 'packages-lock.json')) || null;
  const lockDeps = (lockJson && lockJson.dependencies) || null;
  const hasLockData = Boolean(lockDeps && Object.keys(lockDeps).length > 0);

  // Live fallback snapshot reconciles newly installed/removed packages before Unity finishes domain reload
  const liveFallback = loadFallbackUpmIndex(normRoot);
  const hostGitRepoRoot = findGitRepoRoot(normRoot);
  const hostGitDirs = resolveGitDirs(normRoot);
  const isLinkedGitWorktree = Boolean(
    hostGitDirs && !pathsEqual(hostGitDirs.gitDir, hostGitDirs.commonDir)
  );
  const monocleConfig = loadMonocleConfig(normRoot);
  const sharedLocalPolicy = resolveSharedLocalPackagesPolicy(monocleConfig);

  const gitReposByKey = new Map();
  const registerRepoDetail = (repoRoot, fallbackHasRemote = false) => {
    if (!repoRoot || !fs.existsSync(repoRoot)) return;
    const normRepo = normalizeFsPath(repoRoot);
    const key = toPathKey(normRepo);
    const detectedRemote = resolveGitDirs(normRepo) ? hasGitRemote(normRepo) : Boolean(fallbackHasRemote);
    const existing = gitReposByKey.get(key);
    gitReposByKey.set(key, {
      root: normRepo,
      hasRemote: existing ? existing.hasRemote || detectedRemote : detectedRemote,
      isHostProjectRepo: Boolean(hostGitRepoRoot && pathsEqual(normRepo, hostGitRepoRoot))
    });
  };

  if (Array.isArray(unityIndex.gitRepositories)) {
    for (const rawRepo of unityIndex.gitRepositories) {
      registerRepoDetail(rawRepo, false);
    }
  }

  const seenNames = new Set();
  const packages = [];

  for (const rawPkg of unityIndex.packages) {
    if (!rawPkg || !rawPkg.name) continue;
    const name = String(rawPkg.name);

    // Prune non-BuiltIn packages that were uninstalled from packages-lock.json & manifest.json
    if (
      hasLockData &&
      rawPkg.source !== 'BuiltIn' &&
      !lockDeps[name] &&
      !(directNames && directNames.has(name)) &&
      !embeddedOnDisk.has(name)
    ) {
      continue;
    }

    // If user embedded a copy into Packages/<name> while Unity wasn't focused yet, reflect immediately
    if (embeddedOnDisk.has(name) && rawPkg.source !== 'Embedded') {
      const embeddedInfo = embeddedOnDisk.get(name);
      const overlaid = buildPackageEntryFromDisk({
        name,
        source: 'Embedded',
        resolvedPath: embeddedInfo.dirPath,
        isDirectDependency: true,
        lockEntry: { dependencies: {} },
        projectRoot: normRoot,
        packageCacheRoot
      });
      if (Array.isArray(rawPkg.dependencies) && overlaid.dependencies.length === 0) {
        overlaid.dependencies = rawPkg.dependencies;
      }
      if (overlaid.gitRepoRoot) {
        registerRepoDetail(overlaid.gitRepoRoot, overlaid.gitHasRemote);
      }
      seenNames.add(name);
      packages.push(overlaid);
      continue;
    }

    if (!rawPkg.resolvedPath || !fs.existsSync(rawPkg.resolvedPath)) continue;

    const resolvedPath = normalizeFsPath(rawPkg.resolvedPath);
    const isSharedExternalLocked =
      Boolean(rawPkg.sharedAcrossWorktrees && rawPkg.isReadOnly) ||
      (isLinkedGitWorktree &&
        sharedLocalPolicy === 'readonly' &&
        String(rawPkg.source || '') === 'Local' &&
        !isPathInside(resolvedPath, normRoot));
    const isReadOnly = Boolean(rawPkg.isReadOnly) || isSharedExternalLocked;
    let gitRepoRoot =
      rawPkg.gitRepoRoot && fs.existsSync(rawPkg.gitRepoRoot)
        ? normalizeFsPath(rawPkg.gitRepoRoot)
        : null;
    let gitRepoRelativePath = rawPkg.gitRepoRelativePath || null;

    if (!isReadOnly && !gitRepoRoot) {
      gitRepoRoot = findGitRepoRoot(resolvedPath);
      if (gitRepoRoot) {
        gitRepoRelativePath = path.relative(gitRepoRoot, resolvedPath).replace(/\\/g, '/') || '.';
      }
    }
    let gitHasRemote = false;
    if (!isReadOnly && gitRepoRoot) {
      gitHasRemote = resolveGitDirs(gitRepoRoot)
        ? hasGitRemote(gitRepoRoot)
        : Boolean(rawPkg.gitHasRemote);
      registerRepoDetail(gitRepoRoot, gitHasRemote);
    }

    const isDirect = directNames
      ? directNames.has(name) || rawPkg.source === 'Embedded'
      : Boolean(rawPkg.isDirectDependency);

    seenNames.add(name);
    packages.push({
      name,
      displayName: rawPkg.displayName || name,
      version: rawPkg.version || '',
      source: rawPkg.source || 'Unknown',
      resolvedPath,
      assetPath: rawPkg.assetPath || `Packages/${name}`,
      description: rawPkg.description || '',
      isDirectDependency: isDirect,
      isModule: Boolean(rawPkg.isModule),
      isReadOnly,
      sharedAcrossWorktrees: Boolean(rawPkg.sharedAcrossWorktrees) || isSharedExternalLocked,
      readOnlyReason:
        rawPkg.readOnlyReason || (isSharedExternalLocked ? 'shared-worktree-package' : null),
      hasAsmdef: Boolean(rawPkg.hasAsmdef),
      isInSolution: rawPkg.isInSolution !== false,
      gitRepoRoot,
      gitRepoRelativePath,
      gitHasRemote,
      upmGitHash: rawPkg.upmGitHash || null,
      upmGitRevision: rawPkg.upmGitRevision || null,
      dependencies: Array.isArray(rawPkg.dependencies) ? rawPkg.dependencies : [],
      assemblies: Array.isArray(rawPkg.assemblies) ? rawPkg.assemblies : []
    });
  }

  // Reconcile any newly installed packages from packages-lock.json / manifest.json / Packages/ not yet in upm-packages.json
  for (const livePkg of liveFallback.packages) {
    if (seenNames.has(livePkg.name)) continue;
    seenNames.add(livePkg.name);
    if (!livePkg.isReadOnly && livePkg.gitRepoRoot) {
      registerRepoDetail(livePkg.gitRepoRoot, livePkg.gitHasRemote);
    }
    packages.push(livePkg);
  }

  packages.sort((a, b) => {
    const cmp = a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base' });
    return cmp !== 0 ? cmp : a.name.localeCompare(b.name);
  });

  const gitRepositoryDetails = Array.from(gitReposByKey.values()).sort((a, b) =>
    a.root.localeCompare(b.root)
  );

  return {
    schemaVersion: unityIndex.schemaVersion || 1,
    fromUnityIndex: true,
    projectName: unityIndex.projectName || path.basename(normRoot),
    projectRoot: normRoot,
    hostGitRepoRoot,
    monocleConfig,
    unityVersion: unityIndex.unityVersion || null,
    solutionFile: unityIndex.solutionFile || resolveSolutionFileName(normRoot),
    editorContentsPath: unityIndex.editorContentsPath || null,
    editorBuiltInPackagesPath: unityIndex.editorBuiltInPackagesPath || null,
    hasUnityAnalyzers: Boolean(unityIndex.hasUnityAnalyzers),
    gitRepositories: gitRepositoryDetails.map((d) => d.root),
    gitRepositoryDetails,
    packages,
    assemblies: Array.isArray(unityIndex.assemblies) ? unityIndex.assemblies : null
  };
}

/**
 * Compute a fast mtime+size signature of Unity's UPM files so watchers/focus checks detect changes
 * even inside directories excluded from VS Code's workspace watcher (such as Library/).
 * @param {string | null} projectRoot
 * @returns {string}
 */
function getUpmStateSignature(projectRoot) {
  if (!projectRoot) return '';
  const candidates = [
    path.join(projectRoot, UPM_INDEX_REL_PATH),
    path.join(projectRoot, MONOCLE_CONFIG_REL_PATH),
    path.join(projectRoot, 'Packages', 'manifest.json'),
    path.join(projectRoot, 'Packages', 'packages-lock.json')
  ];

  const parts = [];
  for (const filePath of candidates) {
    try {
      const st = fs.statSync(filePath);
      parts.push(`${Math.trunc(st.mtimeMs)}:${st.size}`);
    } catch {
      parts.push('missing');
    }
  }
  return parts.join('|');
}

module.exports = {
  UPM_INDEX_REL_PATH,
  MONOCLE_CONFIG_REL_PATH,
  IS_CASE_INSENSITIVE_FS,
  stripJsonComments,
  readJsonSafe,
  writeTextIfChanged,
  resolveSharedLocalPackagesPolicy,
  normalizeFsPath,
  toPathKey,
  pathsEqual,
  isPathInside,
  findGitRepoRoot,
  resolveGitDirs,
  hasGitRemote,
  loadMonocleConfig,
  locateUnityProjectRoot,
  loadUpmIndex,
  getUpmStateSignature
};
