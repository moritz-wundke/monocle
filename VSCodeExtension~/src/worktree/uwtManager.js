'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const {
  readJsonSafe,
  writeTextIfChanged,
  normalizeFsPath,
  pathsEqual,
  isPathInside
} = require('../upmIndexLoader');
const {
  BRIDGE_REL_PATH,
  isProcessAlive,
  UnityBridgeClient
} = require('../bridge/unityBridgeClient');
const { readProjectUnityVersion } = require('../agent/unityCliIntegration');
const {
  resolvePhysicalRealpath,
  findNearestExistingDirectory,
  loadWorktreesConfig,
  inspectGitWorktreeState
} = require('./worktreeUtils');
const {
  WORKTREE_SETUP_HOOK_REL,
  CLAUDE_WORKTREE_CREATE_HOOK_REL,
  buildWorktreeSetupHookScript,
  buildClaudeWorktreeCreateHookScript,
  syncWorktreeAgentHooksOnDisk
} = require('./worktreeHooks');

const GOLDEN_META_FILENAME = 'monocle-golden-meta.json';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const UNITY_BUILD_TARGET_BY_ID = Object.freeze({
  2: 'StandaloneOSX',
  4: 'StandaloneOSXIntel',
  5: 'StandaloneWindows',
  9: 'iOS',
  13: 'Android',
  19: 'StandaloneWindows64',
  20: 'WebGL',
  21: 'WSAPlayer',
  24: 'StandaloneLinux64',
  25: 'PS4',
  27: 'StandaloneOSXIntel64',
  31: 'XboxOne',
  37: 'tvOS',
  38: 'Switch',
  44: 'PS5',
  46: 'GameCoreXboxSeries',
  47: 'GameCoreXboxOne',
  48: 'VisionOS'
});

/**
 * Map a numeric Unity `BuildTarget` enum value (from `EditorUserBuildSettings.asset` YAML) to its canonical name.
 * @param {number} id
 * @returns {string}
 */
function mapUnityBuildTargetId(id) {
  const num = Number(id);
  if (!Number.isFinite(num) || num <= 0) return '';
  const intId = Math.trunc(num);
  return UNITY_BUILD_TARGET_BY_ID[intId] || `BuildTarget:${intId}`;
}

/**
 * Read active Unity `BuildTarget` offline from `Library/EditorUserBuildSettings.asset`
 * (or `ProjectSettings/EditorUserBuildSettings.asset` if serialized as YAML).
 *
 * @param {string} projectRoot
 * @returns {string}
 */
function readProjectActiveBuildTarget(projectRoot) {
  if (!projectRoot || typeof projectRoot !== 'string') return '';
  const candidates = [
    path.join(projectRoot, 'Library', 'EditorUserBuildSettings.asset'),
    path.join(projectRoot, 'ProjectSettings', 'EditorUserBuildSettings.asset')
  ];

  for (const filePath of candidates) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const buf = fs.readFileSync(filePath);
      const headSlice = buf.subarray(0, Math.min(buf.length, 32768)).toString('utf8');
      const m = /^\s*m_ActiveBuildTarget:\s*(-?\d+)\s*$/m.exec(headSlice);
      if (m && m[1]) {
        const mapped = mapUnityBuildTargetId(Number(m[1]));
        if (mapped) return mapped;
      }
    } catch {
      // Ignore unreadable or binary asset
    }
  }
  return '';
}

/**
 * Probe OS-level Copy-on-Write file clone capability (`cp -c` on macOS APFS, `cp --reflink=always` on Linux)
 * inside an existing writable directory, cleaning up temporary probe files unconditionally.
 *
 * @param {string} dirPath
 * @param {string} [platform]
 * @returns {{ applicable: boolean, supported: boolean }}
 */
function probeNativeCowCloneSupport(dirPath, platform = process.platform) {
  if ((platform !== 'darwin' && platform !== 'linux') || !dirPath) {
    return { applicable: false, supported: false };
  }
  const suffix = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const srcFile = path.join(dirPath, `.monocle-cow-src-${suffix}`);
  const dstFile = path.join(dirPath, `.monocle-cow-dst-${suffix}`);
  try {
    fs.writeFileSync(srcFile, 'cow', 'utf8');
  } catch {
    return { applicable: false, supported: false };
  }

  try {
    const cpArgs =
      platform === 'darwin'
        ? ['-c', srcFile, dstFile]
        : ['--reflink=always', srcFile, dstFile];
    execFileSync('cp', cpArgs, {
      stdio: 'ignore',
      timeout: 3000,
      windowsHide: true
    });
    return { applicable: true, supported: true };
  } catch {
    return { applicable: true, supported: false };
  } finally {
    try {
      if (fs.existsSync(srcFile)) fs.unlinkSync(srcFile);
    } catch {}
    try {
      if (fs.existsSync(dstFile)) fs.unlinkSync(dstFile);
    } catch {}
  }
}

/**
 * Check whether a Windows bash path points to WSL's System32/Sysnative launcher,
 * which must NEVER be used for `uwt` because WSL mount drivers do not map Win11 ReFS Dev Drive block-clone ioctls.
 *
 * @param {string} candidatePath
 * @returns {boolean}
 */
function isWslBashPath(candidatePath) {
  if (!candidatePath || typeof candidatePath !== 'string') return false;
  const norm = candidatePath.replace(/\//g, '\\').toLowerCase();
  return (
    norm.endsWith('\\windows\\system32\\bash.exe') ||
    norm.endsWith('\\windows\\sysnative\\bash.exe') ||
    norm.includes('\\windowsapps\\bash.exe')
  );
}

function findExecutableOnPath(exeNames, envPath = process.env.PATH || '') {
  const dirs = String(envPath || '')
    .split(path.delimiter)
    .map((d) => d.trim().replace(/^"|"$/g, ''))
    .filter(Boolean);

  if (process.platform !== 'win32') {
    const home = os.homedir();
    dirs.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', path.join(home, '.local', 'bin'));
  }

  for (const dir of dirs) {
    for (const exe of exeNames) {
      const full = path.join(dir, exe);
      try {
        if (fs.existsSync(full) && fs.statSync(full).isFile()) {
          return normalizeFsPath(full);
        }
      } catch {
        // Ignore
      }
    }
  }
  return null;
}

/**
 * Resolve Git Bash on Windows via `git --exec-path` (walking up to `<GitInstallRoot>\bin\bash.exe`
 * or `<GitInstallRoot>\usr\bin\bash.exe`), falling back to standard Git for Windows install folders.
 * Strictly rejects WSL `C:\Windows\System32\bash.exe`.
 *
 * @param {{ gitExecPathOverride?: string, candidateRootsOverride?: string[], skipSystemProbe?: boolean }} [options]
 * @returns {string | null}
 */
function resolveGitBashOnWindows(options = {}) {
  const checkGitRoot = (rootDir) => {
    if (!rootDir) return null;
    for (const rel of [
      path.join('bin', 'bash.exe'),
      path.join('usr', 'bin', 'bash.exe')
    ]) {
      const candidate = path.join(rootDir, rel);
      if (!isWslBashPath(candidate) && fs.existsSync(candidate)) {
        return normalizeFsPath(candidate);
      }
    }
    return null;
  };

  let execDir = options.gitExecPathOverride || null;
  if (!execDir && !options.skipSystemProbe) {
    try {
      execDir = execFileSync('git', ['--exec-path'], {
        encoding: 'utf8',
        timeout: 3000,
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true
      }).trim();
    } catch {
      execDir = null;
    }
  }

  if (execDir) {
    let curr = path.resolve(execDir.split(/\r?\n/)[0].trim());
    for (let depth = 0; depth < 5 && curr; depth++) {
      const hit = checkGitRoot(curr);
      if (hit) return hit;
      const parent = path.dirname(curr);
      if (parent === curr) break;
      curr = parent;
    }
  }

  const roots = Array.isArray(options.candidateRootsOverride)
    ? options.candidateRootsOverride
    : options.skipSystemProbe
      ? []
      : [
          process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Git'),
          process.env['ProgramFiles(x86)'] &&
            path.join(process.env['ProgramFiles(x86)'], 'Git'),
          process.env.LOCALAPPDATA &&
            path.join(process.env.LOCALAPPDATA, 'Programs', 'Git'),
          path.join(os.homedir(), 'scoop', 'apps', 'git', 'current')
        ].filter(Boolean);

  for (const r of roots) {
    const hit = checkGitRoot(r);
    if (hit) return hit;
  }

  return null;
}

/**
 * Resolve the platform shell invocation used to execute `unity-worktree-cow.sh`:
 *  - macOS / Linux: `/usr/bin/env bash` (falling back to discovered `bash`)
 *  - Windows (`win32`): Git Bash (`<GitInstallRoot>\bin\bash.exe`), never WSL `System32\bash.exe`.
 *
 * @param {{ platform?: string, winOpts?: any }} [options]
 * @returns {{ ok: boolean, command: string | null, prefixArgs: string[], displayPath: string | null, error?: string }}
 */
function resolveBashRuntime(options = {}) {
  const platform = options.platform || process.platform;
  if (platform === 'win32') {
    const gitBash = resolveGitBashOnWindows(options.winOpts);
    if (!gitBash) {
      return {
        ok: false,
        command: null,
        prefixArgs: [],
        displayPath: null,
        error:
          'Git Bash was not found via `git --exec-path` or Git for Windows directories (WSL C:\\Windows\\System32\\bash.exe is intentionally excluded for ReFS Dev Drive block-clone compatibility).'
      };
    }
    return {
      ok: true,
      command: gitBash,
      prefixArgs: [],
      displayPath: gitBash
    };
  }

  const bashOnPath = findExecutableOnPath(['bash']);
  if (!bashOnPath) {
    return {
      ok: false,
      command: null,
      prefixArgs: [],
      displayPath: null,
      error: "'bash' runtime was not found on PATH."
    };
  }

  const envBin = fs.existsSync('/usr/bin/env') ? '/usr/bin/env' : bashOnPath;
  const prefixArgs = envBin === '/usr/bin/env' ? ['bash'] : [];
  return {
    ok: true,
    command: envBin,
    prefixArgs,
    displayPath: bashOnPath
  };
}

/**
 * Discover `unity-worktree-cow.sh` (`uwt`) following Monocle's v0.9.0 resolution order:
 *  1. `worktrees.uwtScriptPath` in `ProjectSettings/Monocle.json` (if non-empty)
 *  2. `<projectRoot>/.agents/skills/unity-worktree-cow/scripts/unity-worktree-cow.sh`
 *  3. `<projectRoot>/.claude/skills/unity-worktree-cow/scripts/unity-worktree-cow.sh`
 *  4. `<projectRoot>/.github/skills/unity-worktree-cow/scripts/unity-worktree-cow.sh`
 *  5. `uwt` or `unity-worktree-cow.sh` resolved on `PATH` (or main worktree skills folder)
 *
 * @param {string} projectRoot
 * @param {{ uwtScriptPath?: string, mainWorktreePath?: string, envPath?: string }} [options]
 * @returns {{ found: boolean, scriptPath: string | null, source: string | null }}
 */
function discoverUwtScript(projectRoot, options = {}) {
  const normRoot = normalizeFsPath(projectRoot);
  const wtCfg = loadWorktreesConfig(normRoot);
  const configured =
    options.uwtScriptPath !== undefined
      ? String(options.uwtScriptPath || '').trim()
      : wtCfg.uwtScriptPath;

  const checkCandidate = (filePath, source) => {
    if (!filePath) return null;
    try {
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        return { found: true, scriptPath: normalizeFsPath(filePath), source };
      }
    } catch {
      // Ignore
    }
    return null;
  };

  if (configured) {
    const absConfigured = path.isAbsolute(configured)
      ? configured
      : path.resolve(normRoot, configured);
    const hit = checkCandidate(absConfigured, 'Monocle.json:worktrees.uwtScriptPath');
    if (hit) return hit;
  }

  const skillRels = [
    ['.agents/skills/unity-worktree-cow/scripts/unity-worktree-cow.sh', '.agents/skills'],
    ['.claude/skills/unity-worktree-cow/scripts/unity-worktree-cow.sh', '.claude/skills'],
    ['.github/skills/unity-worktree-cow/scripts/unity-worktree-cow.sh', '.github/skills']
  ];

  for (const [rel, label] of skillRels) {
    const hit = checkCandidate(path.join(normRoot, ...rel.split('/')), label);
    if (hit) return hit;
  }

  if (options.mainWorktreePath && !pathsEqual(options.mainWorktreePath, normRoot)) {
    for (const [rel, label] of skillRels) {
      const hit = checkCandidate(
        path.join(options.mainWorktreePath, ...rel.split('/')),
        `mainWorktree:${label}`
      );
      if (hit) return hit;
    }
  }

  const onPath = findExecutableOnPath(
    process.platform === 'win32'
      ? ['uwt', 'unity-worktree-cow.sh', 'uwt.sh']
      : ['uwt', 'unity-worktree-cow.sh'],
    options.envPath !== undefined ? options.envPath : process.env.PATH
  );
  if (onPath) {
    return { found: true, scriptPath: onPath, source: 'PATH' };
  }

  return { found: false, scriptPath: null, source: null };
}

function hasCrLfLineEndings(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return false;
    const buf = fs.readFileSync(filePath);
    const maxCheck = Math.min(buf.length, 32768);
    for (let i = 0; i < maxCheck; i++) {
      if (buf[i] === 0x0d) return true;
    }
    return false;
  } catch {
    return false;
  }
}

function normalizeScriptLf(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return false;
  const raw = fs.readFileSync(filePath, 'utf8');
  const lf = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (lf === raw) return false;
  fs.writeFileSync(filePath, lf, 'utf8');
  return true;
}

/**
 * Ensure `.gitattributes` contains `*.sh text eol=lf` without clobbering existing attributes.
 * @param {string} projectRoot
 */
function ensureGitAttributesShellLf(projectRoot) {
  const gitAttrPath = path.join(projectRoot, '.gitattributes');
  const existing = fs.existsSync(gitAttrPath)
    ? fs.readFileSync(gitAttrPath, 'utf8').replace(/\r\n/g, '\n')
    : '';
  const hasShLfRule = existing
    .split('\n')
    .some((line) => /^\*\.sh\s+.*\beol=lf\b/i.test(line.trim()));
  if (hasShLfRule) return false;

  const ruleLine = '*.sh text eol=lf';
  const next = existing.trim()
    ? `${existing.trimEnd()}\n${ruleLine}\n`
    : `${ruleLine}\n`;
  return writeTextIfChanged(gitAttrPath, next);
}

/**
 * Execute an arbitrary spawned command with streaming line callbacks and timeout protection.
 */
function spawnStreamingProcess(command, args, { cwd, timeoutMs = 120000, env, onLine } = {}) {
  return new Promise((resolve) => {
    const isWinCmd =
      process.platform === 'win32' && /\.(cmd|bat)$/i.test(String(command || ''));
    const bin = isWinCmd ? 'cmd.exe' : command;
    const finalArgs = isWinCmd ? ['/d', '/s', '/c', command, ...args] : args;

    let proc;
    try {
      proc = spawn(bin, finalArgs, {
        cwd: cwd || process.cwd(),
        env: env ? { ...process.env, ...env } : process.env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch (err) {
      resolve({
        exitCode: 1,
        stdout: '',
        stderr: err && err.message ? err.message : String(err),
        timedOut: false
      });
      return;
    }

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let outLineBuf = '';
    let errLineBuf = '';

    const emitLines = (chunkStr, isErr) => {
      if (typeof onLine !== 'function') return;
      if (isErr) {
        errLineBuf += chunkStr;
        let idx;
        while ((idx = errLineBuf.indexOf('\n')) >= 0) {
          const line = errLineBuf.slice(0, idx).replace(/\r$/, '');
          errLineBuf = errLineBuf.slice(idx + 1);
          onLine(line, 'stderr');
        }
      } else {
        outLineBuf += chunkStr;
        let idx;
        while ((idx = outLineBuf.indexOf('\n')) >= 0) {
          const line = outLineBuf.slice(0, idx).replace(/\r$/, '');
          outLineBuf = outLineBuf.slice(idx + 1);
          onLine(line, 'stdout');
        }
      }
    };

    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            try {
              proc.kill('SIGTERM');
            } catch {
              // Ignore
            }
          }, timeoutMs)
        : null;

    proc.stdout.on('data', (chunk) => {
      const s = chunk.toString('utf8');
      stdout += s;
      emitLines(s, false);
    });
    proc.stderr.on('data', (chunk) => {
      const s = chunk.toString('utf8');
      stderr += s;
      emitLines(s, true);
    });

    proc.on('error', (err) => {
      if (timer) clearTimeout(timer);
      resolve({
        exitCode: 1,
        stdout,
        stderr: `${stderr}\n${err.message}`.trim(),
        timedOut
      });
    });

    proc.on('close', (code) => {
      if (timer) clearTimeout(timer);
      if (typeof onLine === 'function') {
        if (outLineBuf.trim()) onLine(outLineBuf.replace(/\r$/, ''), 'stdout');
        if (errLineBuf.trim()) onLine(errLineBuf.replace(/\r$/, ''), 'stderr');
      }
      resolve({
        exitCode: typeof code === 'number' ? code : 1,
        stdout,
        stderr,
        timedOut
      });
    });
  });
}

/**
 * Execute `unity-worktree-cow.sh <subcommand> ...` using Monocle's platform shell rules.
 *
 * @param {string} uwtScriptPath
 * @param {string[]} subcommandArgs
 * @param {{ cwd?: string, timeoutMs?: number, onLine?: (line: string, stream: string) => void }} [options]
 */
async function runUwtCommand(uwtScriptPath, subcommandArgs, options = {}) {
  const bashRuntime = resolveBashRuntime();
  if (!bashRuntime.ok || !bashRuntime.command) {
    return {
      exitCode: 127,
      stdout: '',
      stderr: bashRuntime.error || 'Bash runtime unavailable.',
      timedOut: false
    };
  }

  return spawnStreamingProcess(
    bashRuntime.command,
    [...bashRuntime.prefixArgs, uwtScriptPath, ...subcommandArgs],
    options
  );
}

/**
 * One-click installer for `Unity-Technologies/unity-worktree-cow` via `npx -y skills add`.
 * Also enforces `*.sh text eol=lf` in `.gitattributes` and normalizes script line endings to LF.
 *
 * @param {string} projectRoot
 * @param {{ onLine?: (line: string, stream: string) => void }} [options]
 */
async function installUwtSkill(projectRoot, options = {}) {
  const normRoot = normalizeFsPath(projectRoot);
  const npxBin = findExecutableOnPath(
    process.platform === 'win32' ? ['npx.cmd', 'npx.exe', 'npx'] : ['npx']
  );
  if (!npxBin) {
    return {
      ok: false,
      error: "'npx' was not found on PATH. Install Node.js 18+ to install Agent Skills."
    };
  }

  // Try non-interactive `-y` install first (`npx -y skills add Unity-Technologies/unity-worktree-cow -y`),
  // falling back without trailing `-y` if the installed `skills` CLI version does not accept `-y`.
  let res = await spawnStreamingProcess(
    npxBin,
    ['-y', 'skills', 'add', 'Unity-Technologies/unity-worktree-cow', '-y'],
    {
      cwd: normRoot,
      timeoutMs: 90000,
      env: { CI: '1' },
      onLine: options.onLine
    }
  );

  let discovered = discoverUwtScript(normRoot);
  if (res.exitCode !== 0 && !discovered.found) {
    res = await spawnStreamingProcess(
      npxBin,
      ['-y', 'skills', 'add', 'Unity-Technologies/unity-worktree-cow'],
      {
        cwd: normRoot,
        timeoutMs: 90000,
        env: { CI: '1' },
        onLine: options.onLine
      }
    );
    discovered = discoverUwtScript(normRoot);
  }

  const gitAttributesUpdated = ensureGitAttributesShellLf(normRoot);
  if (discovered.found && discovered.scriptPath) {
    normalizeScriptLf(discovered.scriptPath);
  }

  if (!discovered.found && res.exitCode !== 0) {
    return {
      ok: false,
      exitCode: res.exitCode,
      error:
        (res.stderr || res.stdout || '').trim() ||
        'npx skills add Unity-Technologies/unity-worktree-cow failed.'
    };
  }

  return {
    ok: true,
    scriptPath: discovered.scriptPath,
    source: discovered.source,
    gitAttributesUpdated
  };
}

function computePackagesLockHash(projectRoot) {
  try {
    const lockPath = path.join(projectRoot, 'Packages', 'packages-lock.json');
    if (!fs.existsSync(lockPath)) return null;
    return crypto
      .createHash('sha256')
      .update(fs.readFileSync(lockPath))
      .digest('hex')
      .slice(0, 16);
  } catch {
    return null;
  }
}

function readGoldenMetaJson(gitCommonDir) {
  if (!gitCommonDir) return null;
  return readJsonSafe(path.join(gitCommonDir, 'uwt', GOLDEN_META_FILENAME));
}

function writeGoldenMetaJson(gitCommonDir, meta) {
  const dest = path.join(gitCommonDir, 'uwt', GOLDEN_META_FILENAME);
  const payload = {
    seededAtUtc: meta.seededAtUtc || new Date().toISOString(),
    headSha: meta.headSha || '',
    packagesLockHash: meta.packagesLockHash || '',
    projectVersion: meta.projectVersion || '',
    buildTarget: meta.buildTarget || ''
  };
  writeTextIfChanged(dest, `${JSON.stringify(payload, null, 2)}\n`);
  return { path: dest, meta: payload };
}

function countCommitsBetween(repoRoot, fromSha, toRef = 'HEAD') {
  if (!fromSha) return 0;
  try {
    const out = execFileSync(
      'git',
      ['-C', repoRoot, 'rev-list', '--count', `${fromSha}..${toRef}`],
      {
        encoding: 'utf8',
        timeout: 2500,
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true
      }
    ).trim();
    const n = Number(out);
    return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : 0;
  } catch {
    return 0;
  }
}

function getPlatformCowRequirementMessage(platform = process.platform) {
  if (platform === 'win32') {
    return 'Windows requires a Windows 11 24H2+ ReFS Dev Drive (with deduplication disabled) on the same volume.';
  }
  if (platform === 'darwin') {
    return 'macOS requires an APFS volume on the same mount.';
  }
  return 'Linux requires btrfs, XFS (reflink=1), or ZFS (2.2+) on the same filesystem mount.';
}

/**
 * Validate whether placing a worktree inside `candidateParentDir` preserves all relative `file:` UPM offsets
 * declared in `<mainWorktreePath>/Packages/manifest.json` (`UWT004`).
 *
 * @param {string} mainWorktreePath
 * @param {string} candidateParentDir
 */
function checkLocalFileUpmDepthCompatibility(mainWorktreePath, candidateParentDir) {
  const normMain = normalizeFsPath(mainWorktreePath);
  const resolvedParent = path.isAbsolute(candidateParentDir)
    ? normalizeFsPath(candidateParentDir)
    : normalizeFsPath(path.resolve(normMain, candidateParentDir));
  const simulatedWtRoot = path.join(
    resolvedParent,
    `${path.basename(normMain)}-wt-check`
  );
  const simulatedPackagesDir = path.join(simulatedWtRoot, 'Packages');

  const manifest =
    readJsonSafe(path.join(normMain, 'Packages', 'manifest.json')) || {};
  const deps =
    manifest.dependencies && typeof manifest.dependencies === 'object'
      ? manifest.dependencies
      : {};

  const brokenDependencies = [];
  for (const [pkgName, rawSpec] of Object.entries(deps)) {
    if (typeof rawSpec !== 'string' || !rawSpec.startsWith('file:')) continue;
    const rawRel = rawSpec.slice('file:'.length).trim();
    if (!rawRel) continue;
    const normRel =
      process.platform === 'win32' ? rawRel : rawRel.replace(/\\/g, '/');
    if (path.isAbsolute(normRel)) continue;

    const mainResolved = normalizeFsPath(
      path.resolve(normMain, 'Packages', normRel)
    );
    if (!fs.existsSync(mainResolved)) continue;
    // Internal packages inside the repository move along with the worktree
    if (isPathInside(mainResolved, normMain)) continue;

    const simulatedResolved = normalizeFsPath(
      path.resolve(simulatedPackagesDir, normRel)
    );
    if (!pathsEqual(mainResolved, simulatedResolved)) {
      brokenDependencies.push({
        packageName: pkgName,
        spec: rawSpec,
        mainResolvedPath: mainResolved,
        simulatedResolvedPath: simulatedResolved
      });
    }
  }

  return {
    compatible: brokenDependencies.length === 0,
    resolvedParentDir: resolvedParent,
    simulatedWorktreeRoot: simulatedWtRoot,
    brokenDependencies
  };
}

/**
 * Run Monocle's v0.9.0 Worktree Copy-on-Write Doctor (`UWT001` – `UWT004`).
 *
 * @param {string} projectRoot
 * @param {{ uwtScriptPath?: string, skipUwtDoctorExec?: boolean }} [options]
 */
async function diagnoseWorktreesAndUwt(projectRoot, options = {}) {
  const normRoot = normalizeFsPath(projectRoot);
  const wtConfig = loadWorktreesConfig(normRoot);
  const wtState = inspectGitWorktreeState(normRoot, { runGitCli: true });
  const mainRoot = wtState.mainWorktreePath || normRoot;

  const uwtDiscovery = discoverUwtScript(normRoot, {
    uwtScriptPath: options.uwtScriptPath,
    mainWorktreePath: mainRoot
  });
  const bashRuntime = resolveBashRuntime();
  const diagnostics = [];

  // UWT001 — uwt Skill & Bash Runtime
  let uwtHasCrLf = false;
  if (!uwtDiscovery.found || !uwtDiscovery.scriptPath) {
    diagnostics.push({
      code: 'UWT001',
      severity: 'info',
      status: 'missing',
      title: 'uwt Skill & Bash Runtime',
      message:
        "unity-worktree-cow ('unity-worktree-cow.sh') is not installed in .agents/skills/ or PATH.",
      quickFix: 'installUwtSkill',
      quickFixTitle: 'Install unity-worktree-cow Skill (npx skills)'
    });
  } else if (!bashRuntime.ok) {
    diagnostics.push({
      code: 'UWT001',
      severity: 'error',
      status: 'no-bash',
      title: 'uwt Skill & Bash Runtime',
      message: bashRuntime.error || 'Bash runtime not available.',
      quickFix: null,
      quickFixTitle: null
    });
  } else if ((uwtHasCrLf = hasCrLfLineEndings(uwtDiscovery.scriptPath))) {
    diagnostics.push({
      code: 'UWT001',
      severity: 'warning',
      status: 'crlf',
      title: 'uwt Skill & Bash Runtime',
      message: `'${uwtDiscovery.scriptPath}' has Windows CRLF line endings which corrupt bash shebang/execution.`,
      quickFix: 'normalizeCrLf',
      quickFixTitle: 'Normalize uwt Script to LF & Update .gitattributes'
    });
  } else {
    diagnostics.push({
      code: 'UWT001',
      severity: 'ok',
      status: 'ok',
      title: 'uwt Skill & Bash Runtime',
      message: `Found '${uwtDiscovery.scriptPath}' (${uwtDiscovery.source}) using bash '${bashRuntime.displayPath}'.`,
      quickFix: null,
      quickFixTitle: null
    });
  }

  // UWT002 — CoW Filesystem Support (`uwt doctor` + same-volume & parent-dir CoW check)
  const resolvedParentDir = path.isAbsolute(wtConfig.defaultParentDir)
    ? normalizeFsPath(wtConfig.defaultParentDir)
    : normalizeFsPath(path.resolve(mainRoot, wtConfig.defaultParentDir));
  const existingParentTarget = findNearestExistingDirectory(resolvedParentDir);
  const statDevFn =
    typeof options.statDevFn === 'function'
      ? options.statDevFn
      : (p) => fs.statSync(p).dev;

  let crossVolumeMismatch = false;
  try {
    if (fs.existsSync(mainRoot) && existingParentTarget && fs.existsSync(existingParentTarget)) {
      if (process.platform === 'win32') {
        const rootMain = path.parse(resolvePhysicalRealpath(mainRoot)).root.toLowerCase();
        const rootParent = path.parse(resolvePhysicalRealpath(existingParentTarget)).root.toLowerCase();
        if (rootMain && rootParent && rootMain !== rootParent) {
          crossVolumeMismatch = true;
        }
      }
      if (!crossVolumeMismatch) {
        const devMain = statDevFn(mainRoot);
        const devParent = statDevFn(existingParentTarget);
        if (
          typeof devMain === 'number' &&
          typeof devParent === 'number' &&
          (devMain !== 0 || devParent !== 0) &&
          devMain !== devParent
        ) {
          crossVolumeMismatch = true;
        }
      }
    }
  } catch {
    // Ignore stat device check failures
  }

  if (crossVolumeMismatch) {
    diagnostics.push({
      code: 'UWT002',
      severity: 'error',
      status: 'cross-volume',
      title: 'Copy-on-Write Filesystem Support',
      message: `Main repository ('${mainRoot}') and defaultParentDir ('${resolvedParentDir}') are on different filesystem volumes. Copy-on-Write block cloning requires both paths on the same volume. ${getPlatformCowRequirementMessage()}`,
      quickFix: null,
      quickFixTitle: null
    });
  } else if (
    uwtDiscovery.found &&
    uwtDiscovery.scriptPath &&
    bashRuntime.ok &&
    !uwtHasCrLf &&
    !options.skipUwtDoctorExec
  ) {
    const docRes = await runUwtCommand(uwtDiscovery.scriptPath, ['doctor'], {
      cwd: mainRoot,
      timeoutMs: 12000
    });
    if (docRes.exitCode === 0) {
      let parentCowUnsupported = false;
      if (
        existingParentTarget &&
        !pathsEqual(existingParentTarget, mainRoot)
      ) {
        const mainProbe = probeNativeCowCloneSupport(mainRoot);
        if (mainProbe.applicable && mainProbe.supported) {
          const parentProbe = probeNativeCowCloneSupport(existingParentTarget);
          if (parentProbe.applicable && !parentProbe.supported) {
            parentCowUnsupported = true;
          }
        }
      }

      if (parentCowUnsupported) {
        diagnostics.push({
          code: 'UWT002',
          severity: 'warning',
          status: 'unsupported-parent-fs',
          title: 'Copy-on-Write Filesystem Support',
          message: `defaultParentDir ('${resolvedParentDir}', probed at '${existingParentTarget}') does not support Copy-on-Write block cloning. ${getPlatformCowRequirementMessage()}`,
          quickFix: null,
          quickFixTitle: null
        });
      } else {
        diagnostics.push({
          code: 'UWT002',
          severity: 'ok',
          status: 'ok',
          title: 'Copy-on-Write Filesystem Support',
          message: `CoW block-cloning verified by 'uwt doctor' on '${mainRoot}' and '${resolvedParentDir}'.`,
          quickFix: null,
          quickFixTitle: null
        });
      }
    } else {
      const rawOut = (docRes.stderr || docRes.stdout || '').trim().split(/\r?\n/)[0] || '';
      diagnostics.push({
        code: 'UWT002',
        severity: 'warning',
        status: 'unsupported-fs',
        title: 'Copy-on-Write Filesystem Support',
        message: `'uwt doctor' failed (exit ${docRes.exitCode}). ${getPlatformCowRequirementMessage()}${rawOut ? ` [${rawOut}]` : ''}`,
        quickFix: null,
        quickFixTitle: null
      });
    }
  } else {
    diagnostics.push({
      code: 'UWT002',
      severity: 'info',
      status: 'skipped',
      title: 'Copy-on-Write Filesystem Support',
      message: 'Install unity-worktree-cow (UWT001) to run live CoW filesystem verification.',
      quickFix: null,
      quickFixTitle: null
    });
  }

  // UWT003 — Golden Snapshot Presence & Drift (`.git/uwt/golden`)
  let goldenInfo = {
    exists: false,
    goldenPath: null,
    meta: null,
    commitsBehind: 0,
    driftReasons: []
  };

  if (!wtState.gitCommonDir) {
    diagnostics.push({
      code: 'UWT003',
      severity: 'info',
      status: 'no-git',
      title: 'Golden Snapshot Presence & Drift',
      message: 'Workspace is not inside a Git repository.',
      quickFix: null,
      quickFixTitle: null
    });
  } else {
    const goldenDir = path.join(wtState.gitCommonDir, 'uwt', 'golden');
    const goldenExists = fs.existsSync(goldenDir);
    const meta = readGoldenMetaJson(wtState.gitCommonDir);
    goldenInfo = {
      exists: goldenExists,
      goldenPath: goldenDir,
      meta,
      commitsBehind: 0,
      driftReasons: []
    };

    if (!goldenExists) {
      diagnostics.push({
        code: 'UWT003',
        severity: 'info',
        status: 'missing',
        title: 'Golden Snapshot Presence & Drift',
        message: `No golden Library snapshot found at '${goldenDir}'. Seed it once so new CoW worktrees hydrate Library/ in seconds.`,
        quickFix: 'uwtSeedGolden',
        quickFixTitle: 'Refresh Worktree Golden Snapshot (uwt seed)'
      });
    } else {
      const driftReasons = [];
      const currentVersion = readProjectUnityVersion(mainRoot) || '';
      const currentLockHash = computePackagesLockHash(mainRoot) || '';
      const currentBuildTarget = readProjectActiveBuildTarget(mainRoot) || '';

      if (meta) {
        if (
          meta.projectVersion &&
          currentVersion &&
          meta.projectVersion !== currentVersion
        ) {
          driftReasons.push(
            `ProjectVersion.txt changed (${meta.projectVersion} -> ${currentVersion})`
          );
        }
        if (
          meta.packagesLockHash &&
          currentLockHash &&
          meta.packagesLockHash !== currentLockHash
        ) {
          driftReasons.push('Packages/packages-lock.json changed since last seed');
        }
        if (
          meta.buildTarget &&
          currentBuildTarget &&
          String(meta.buildTarget).toLowerCase() !== currentBuildTarget.toLowerCase()
        ) {
          driftReasons.push(
            `BuildTarget changed (${meta.buildTarget} -> ${currentBuildTarget})`
          );
        }
        if (meta.headSha && wtState.headSha && meta.headSha !== wtState.headSha) {
          const behind = countCommitsBetween(mainRoot, meta.headSha, 'HEAD');
          goldenInfo.commitsBehind = behind;
          if (behind > wtConfig.goldenDriftCommitThreshold) {
            driftReasons.push(
              `${behind} commits behind HEAD (threshold: ${wtConfig.goldenDriftCommitThreshold})`
            );
          }
        }
      }
      goldenInfo.driftReasons = driftReasons;

      if (driftReasons.length > 0) {
        diagnostics.push({
          code: 'UWT003',
          severity: 'warning',
          status: 'drifted',
          title: 'Golden Snapshot Presence & Drift',
          message: `Golden snapshot at '${goldenDir}' has drifted: ${driftReasons.join('; ')}.`,
          quickFix: 'uwtSeedGolden',
          quickFixTitle: 'Refresh Worktree Golden Snapshot (uwt seed)'
        });
      } else {
        diagnostics.push({
          code: 'UWT003',
          severity: 'ok',
          status: 'ok',
          title: 'Golden Snapshot Presence & Drift',
          message: `Golden Library snapshot ready at '${goldenDir}'${goldenInfo.commitsBehind > 0 ? ` (${goldenInfo.commitsBehind} commit(s) since seed)` : ''}.`,
          quickFix: null,
          quickFixTitle: null
        });
      }
    }
  }

  // UWT004 — Local `file:` UPM Relative Offset Compatibility
  const depthCheck = checkLocalFileUpmDepthCompatibility(
    mainRoot,
    wtConfig.defaultParentDir
  );
  if (!depthCheck.compatible) {
    const pkgSummary = depthCheck.brokenDependencies
      .map((b) => `${b.packageName} (${b.spec})`)
      .join(', ');
    diagnostics.push({
      code: 'UWT004',
      severity: 'warning',
      status: 'broken-depth',
      title: 'Local file: UPM Relative Offset Compatibility',
      message: `worktrees.defaultParentDir '${wtConfig.defaultParentDir}' breaks relative local UPM dependencies (${pkgSummary}). Use '..' (sibling directories like '../${path.basename(mainRoot)}-feat') so relative 'file:../' paths resolve identically.`,
      quickFix: null,
      quickFixTitle: null
    });
  } else {
    diagnostics.push({
      code: 'UWT004',
      severity: 'ok',
      status: 'ok',
      title: 'Local file: UPM Relative Offset Compatibility',
      message: `defaultParentDir '${wtConfig.defaultParentDir}' preserves all relative 'file:' UPM package links.`,
      quickFix: null,
      quickFixTitle: null
    });
  }

  return {
    projectRoot: normRoot,
    mainWorktreePath: mainRoot,
    worktreeState: wtState,
    worktreesConfig: wtConfig,
    uwt: uwtDiscovery,
    bash: bashRuntime,
    golden: goldenInfo,
    depthCheck,
    diagnostics
  };
}

function getUncommittedCriticalUnityFiles(mainWorktreePath) {
  try {
    const out = execFileSync(
      'git',
      [
        '-C',
        mainWorktreePath,
        'status',
        '--porcelain',
        '--',
        'ProjectSettings/ProjectVersion.txt',
        'Packages/manifest.json'
      ],
      {
        encoding: 'utf8',
        timeout: 2500,
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true
      }
    ).trim();
    return out
      ? out
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
      : [];
  } catch {
    return [];
  }
}

/**
 * Wait until Unity Editor PID exits and `<mainWorktreePath>/Temp/UnityLockfile` disappears.
 */
async function waitForUnityProjectLocksReleased(mainWorktreePath, pid, timeoutMs = 30000) {
  const lockfilePath = path.join(mainWorktreePath, 'Temp', 'UnityLockfile');
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const pidAlive = pid && Number(pid) > 0 ? isProcessAlive(Number(pid)) : false;
    const lockExists = fs.existsSync(lockfilePath);
    if (!pidAlive && !lockExists) {
      return { released: true };
    }
    await sleep(200);
  }

  return {
    released: false,
    pidStillAlive: Boolean(pid && Number(pid) > 0 && isProcessAlive(Number(pid))),
    lockfileStillPresent: fs.existsSync(lockfilePath)
  };
}

/**
 * Resolve a raw Unity `EditorApplication.applicationPath` (which on macOS may point to the outer `.app` bundle
 * directory `.../Unity.app`) into the actual inner executable binary (`.../Unity.app/Contents/MacOS/Unity`).
 *
 * @param {string} editorExecutablePath
 * @param {string} [platform]
 * @returns {string}
 */
function resolveUnityExecutableForLaunch(editorExecutablePath, platform = process.platform) {
  if (!editorExecutablePath || typeof editorExecutablePath !== 'string') return '';
  const trimmed = editorExecutablePath.trim().replace(/[\\/]+$/, '');
  if (!trimmed) return '';

  if (platform === 'darwin') {
    let isDir = false;
    try {
      isDir = fs.existsSync(trimmed) && fs.statSync(trimmed).isDirectory();
    } catch {
      isDir = false;
    }
    if (/\.app$/i.test(trimmed) || isDir) {
      return path.join(trimmed, 'Contents', 'MacOS', 'Unity');
    }
  }
  return trimmed;
}

/**
 * Spawn Unity Editor detached with `-projectPath <projectPath>`, safely handling `.app` bundles on macOS
 * and listening for `'error'` vs `'spawn'` so invalid/non-executable paths never emit unhandled async errors.
 *
 * @param {string} editorExecutablePath
 * @param {string} projectPath
 * @param {{ platform?: string }} [options]
 * @returns {Promise<boolean>}
 */
function launchUnityEditorDetached(editorExecutablePath, projectPath, options = {}) {
  const resolvedBin = resolveUnityExecutableForLaunch(
    editorExecutablePath,
    options.platform || process.platform
  );
  if (!resolvedBin) return Promise.resolve(false);

  try {
    if (!fs.existsSync(resolvedBin) || !fs.statSync(resolvedBin).isFile()) {
      return Promise.resolve(false);
    }
  } catch {
    return Promise.resolve(false);
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => {
      if (!settled) {
        settled = true;
        resolve(ok);
      }
    };

    let child;
    try {
      child = spawn(resolvedBin, ['-projectPath', projectPath], {
        cwd: projectPath,
        detached: true,
        stdio: 'ignore',
        windowsHide: false
      });
    } catch {
      finish(false);
      return;
    }

    child.once('error', () => finish(false));
    child.once('spawn', () => {
      try {
        child.unref();
      } catch {
        // Ignore
      }
      finish(true);
    });
  });
}

/**
 * Orchestrate Monocle's 5-step Editor-coordinated `uwt seed` Golden Snapshot refresh:
 *  1. Preflight (`UWT001` + `UWT002` + uncommitted `ProjectVersion.txt` / `manifest.json` warning)
 *  2. Graceful Unity shutdown via `prepareForExternalShutdown` NDJSON RPC (prompting to save dirty scenes)
 *  3. Poll until Unity PID exits and `Temp/UnityLockfile` releases (30s timeout)
 *  4. Run `$uwt seed` and write `.git/uwt/monocle-golden-meta.json`
 *  5. Auto-relaunch Unity Editor when `worktrees.autoReopenUnityAfterSeed` is enabled
 *
 * @param {string} projectRoot
 * @param {{
 *   unityBridge?: UnityBridgeClient | null,
 *   onProgress?: (stepMessage: string) => void,
 *   onLine?: (line: string, stream: string) => void,
 *   confirmUncommitted?: (dirtyLines: string[]) => Promise<boolean>
 * }} [options]
 */
async function coordinateUwtSeedGolden(projectRoot, options = {}) {
  const report = (msg) => {
    if (typeof options.onProgress === 'function') options.onProgress(msg);
  };

  report('Running preflight CoW & uwt checks (UWT001 / UWT002)...');
  const doctor = await diagnoseWorktreesAndUwt(projectRoot);
  const uwt001 = doctor.diagnostics.find((d) => d.code === 'UWT001');
  const uwt002 = doctor.diagnostics.find((d) => d.code === 'UWT002');

  if (!doctor.uwt.found || !doctor.uwt.scriptPath || (uwt001 && uwt001.severity !== 'ok')) {
    return {
      ok: false,
      stage: 'preflight-uwt001',
      error: (uwt001 && uwt001.message) || 'unity-worktree-cow skill is not ready.',
      quickFix: uwt001 ? uwt001.quickFix : 'installUwtSkill'
    };
  }

  if (uwt002 && (uwt002.severity === 'error' || uwt002.severity === 'warning')) {
    return {
      ok: false,
      stage: 'preflight-uwt002',
      error: uwt002.message
    };
  }

  const mainRoot = doctor.mainWorktreePath;
  const warnings = [];
  const dirtyCritical = getUncommittedCriticalUnityFiles(mainRoot);
  if (dirtyCritical.length > 0) {
    const warnMsg = `Warning: Uncommitted changes detected in ProjectVersion.txt or Packages/manifest.json (${dirtyCritical.join(', ')}); golden snapshot will capture the uncommitted working tree state.`;
    warnings.push(warnMsg);
    report(warnMsg);
    if (typeof options.confirmUncommitted === 'function') {
      const proceed = await options.confirmUncommitted(dirtyCritical);
      if (!proceed) {
        return { ok: false, canceled: true, stage: 'uncommitted-cancel', warnings };
      }
    }
  }

  // Step 2: Check if Unity Editor is currently open on `mainRoot`
  let wasUnityRunning = false;
  let editorPathToRelaunch = '';
  let buildTarget = '';
  let unityPid = 0;

  const mainBridgeMeta = readJsonSafe(path.join(mainRoot, BRIDGE_REL_PATH));
  if (mainBridgeMeta && typeof mainBridgeMeta.editorExecutablePath === 'string') {
    editorPathToRelaunch = mainBridgeMeta.editorExecutablePath;
  }
  if (mainBridgeMeta && mainBridgeMeta.pid && isProcessAlive(Number(mainBridgeMeta.pid))) {
    unityPid = Number(mainBridgeMeta.pid);
  }

  let activeMainBridge = null;
  let disposeTempBridge = false;

  if (
    options.unityBridge &&
    options.unityBridge.isConnected() &&
    (pathsEqual(options.unityBridge.getProjectRoot(), mainRoot) ||
      pathsEqual(
        resolvePhysicalRealpath(options.unityBridge.getProjectRoot()),
        resolvePhysicalRealpath(mainRoot)
      ))
  ) {
    activeMainBridge = options.unityBridge;
  } else if (unityPid > 0) {
    const tempBridge = new UnityBridgeClient({ pollIntervalMs: 500 });
    tempBridge.setProjectRoot(mainRoot);
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline && !tempBridge.isConnected()) {
      await sleep(80);
    }
    if (tempBridge.isConnected()) {
      activeMainBridge = tempBridge;
      disposeTempBridge = true;
    } else {
      tempBridge.dispose();
    }
  }

  try {
    if (activeMainBridge && activeMainBridge.isConnected()) {
      report('Requesting Unity Editor to save modified scenes and close cleanly...');
      const shutdownRes = await activeMainBridge.prepareForExternalShutdown(120000);
      if (!shutdownRes || shutdownRes.canceled || shutdownRes.ok === false) {
        return {
          ok: false,
          canceled: true,
          stage: 'unity-save-canceled',
          error: 'Unity scene save / shutdown was canceled by user.'
        };
      }
      wasUnityRunning = true;
      if (shutdownRes.pid) unityPid = Number(shutdownRes.pid);
      if (shutdownRes.editorPath) editorPathToRelaunch = String(shutdownRes.editorPath);
      if (shutdownRes.buildTarget) buildTarget = String(shutdownRes.buildTarget);
    } else if (
      unityPid > 0 ||
      fs.existsSync(path.join(mainRoot, 'Temp', 'UnityLockfile'))
    ) {
      return {
        ok: false,
        stage: 'unity-locked-without-bridge',
        error:
          `Unity holds a lock on '${mainRoot}' (Temp/UnityLockfile), but Monocle Live Bridge is not connected. ` +
          'Close Unity (or focus Unity so Monocle Live Bridge starts) before running uwt seed.'
      };
    }
  } finally {
    if (disposeTempBridge && activeMainBridge) {
      activeMainBridge.dispose();
    }
  }

  // Step 3: Wait for Unity PID & Temp/UnityLockfile release
  if (wasUnityRunning || unityPid > 0 || fs.existsSync(path.join(mainRoot, 'Temp', 'UnityLockfile'))) {
    report('Waiting for Unity Editor process and Temp/UnityLockfile to release...');
    const lockWait = await waitForUnityProjectLocksReleased(mainRoot, unityPid, 30000);
    if (!lockWait.released) {
      return {
        ok: false,
        stage: 'lock-timeout',
        error:
          'Timed out after 30s waiting for Unity Editor locks to release (`Temp/UnityLockfile`). Ensure Unity finished exiting and retry.'
      };
    }
  }

  // Step 4: Execute `uwt seed`
  report('Seeding Copy-on-Write golden Library snapshot (uwt seed)...');
  const seedRes = await runUwtCommand(doctor.uwt.scriptPath, ['seed'], {
    cwd: mainRoot,
    timeoutMs: 300000,
    onLine: options.onLine
  });

  let relaunchedUnity = false;
  if (
    doctor.worktreesConfig.autoReopenUnityAfterSeed &&
    wasUnityRunning &&
    editorPathToRelaunch
  ) {
    report('Relaunching Unity Editor...');
    relaunchedUnity = await launchUnityEditorDetached(editorPathToRelaunch, mainRoot);
  }

  if (seedRes.exitCode !== 0) {
    return {
      ok: false,
      stage: 'uwt-seed-failed',
      exitCode: seedRes.exitCode,
      relaunchedUnity,
      error:
        (seedRes.stderr || seedRes.stdout || '').trim() ||
        `uwt seed exited with code ${seedRes.exitCode}.`
    };
  }

  const refreshedGit = inspectGitWorktreeState(mainRoot, { runGitCli: false });
  if (!buildTarget) {
    buildTarget = readProjectActiveBuildTarget(mainRoot) || '';
  }
  let goldenMetaPath = null;
  let goldenMeta = null;
  if (refreshedGit.gitCommonDir) {
    const written = writeGoldenMetaJson(refreshedGit.gitCommonDir, {
      seededAtUtc: new Date().toISOString(),
      headSha: refreshedGit.headSha || doctor.worktreeState.headSha || '',
      packagesLockHash: computePackagesLockHash(mainRoot) || '',
      projectVersion: readProjectUnityVersion(mainRoot) || '',
      buildTarget
    });
    goldenMetaPath = written.path;
    goldenMeta = written.meta;
  }

  return {
    ok: true,
    mainWorktreePath: mainRoot,
    goldenMetaPath,
    goldenMeta,
    wasUnityRunning,
    relaunchedUnity,
    warnings
  };
}

const _measureCache = new Map(); // mainWorktreePath -> { ts: number, summary: string | null }

/**
 * Lazy-cached `$uwt measure` disk savings probe for status bar tooltips (TTL: 60s).
 */
async function measureUwtDiskSavingsLazy(projectRoot, { ttlMs = 60000 } = {}) {
  const normRoot = normalizeFsPath(projectRoot);
  const wtState = inspectGitWorktreeState(normRoot, { runGitCli: false });
  const mainRoot = wtState.mainWorktreePath || normRoot;

  const cached = _measureCache.get(mainRoot);
  if (cached && Date.now() - cached.ts < ttlMs) {
    return cached.summary;
  }

  const uwt = discoverUwtScript(normRoot, { mainWorktreePath: mainRoot });
  if (!uwt.found || !uwt.scriptPath) {
    _measureCache.set(mainRoot, { ts: Date.now(), summary: null });
    return null;
  }

  const res = await runUwtCommand(uwt.scriptPath, ['measure'], {
    cwd: mainRoot,
    timeoutMs: 6000
  });
  const text =
    res.exitCode === 0
      ? (res.stdout || '')
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
          .slice(0, 4)
          .join(' | ') || null
      : null;

  _measureCache.set(mainRoot, { ts: Date.now(), summary: text });
  return text;
}

module.exports = {
  GOLDEN_META_FILENAME,
  WORKTREE_SETUP_HOOK_REL,
  CLAUDE_WORKTREE_CREATE_HOOK_REL,
  isWslBashPath,
  resolveGitBashOnWindows,
  resolveBashRuntime,
  discoverUwtScript,
  hasCrLfLineEndings,
  normalizeScriptLf,
  ensureGitAttributesShellLf,
  runUwtCommand,
  installUwtSkill,
  computePackagesLockHash,
  mapUnityBuildTargetId,
  readProjectActiveBuildTarget,
  probeNativeCowCloneSupport,
  readGoldenMetaJson,
  writeGoldenMetaJson,
  countCommitsBetween,
  checkLocalFileUpmDepthCompatibility,
  diagnoseWorktreesAndUwt,
  waitForUnityProjectLocksReleased,
  resolveUnityExecutableForLaunch,
  launchUnityEditorDetached,
  coordinateUwtSeedGolden,
  buildWorktreeSetupHookScript,
  buildClaudeWorktreeCreateHookScript,
  syncWorktreeAgentHooksOnDisk,
  measureUwtDiskSavingsLazy
};
