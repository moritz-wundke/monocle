const { execFile, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readJsonSafe, normalizeFsPath, pathsEqual } = require('../upmIndexLoader');

let _cachedCliResult = null;

function getUnityCliCandidatePaths() {
  const home = os.homedir();
  const candidates = [];

  if (process.platform === 'win32') {
    const localAppData =
      process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    candidates.push(
      path.join(localAppData, 'Unity', 'CLI', 'bin', 'unity.exe'),
      path.join(home, '.unity', 'cli', 'bin', 'unity.exe'),
      path.join(home, '.local', 'bin', 'unity.exe')
    );
  } else {
    candidates.push(
      path.join(home, '.unity', 'cli', 'bin', 'unity'),
      path.join(home, '.local', 'bin', 'unity'),
      '/opt/homebrew/bin/unity',
      '/usr/local/bin/unity',
      '/usr/bin/unity'
    );
  }

  const pathEnv = process.env.PATH || '';
  const exeNames =
    process.platform === 'win32' ? ['unity.exe', 'unity.cmd'] : ['unity'];
  for (const rawDir of pathEnv.split(path.delimiter)) {
    const dir = rawDir.trim().replace(/^"|"$/g, '');
    if (!dir) continue;
    for (const exe of exeNames) {
      candidates.push(path.join(dir, exe));
    }
  }

  return candidates;
}

function buildUnityCliEnv() {
  return {
    ...process.env,
    UNITY_NO_BANNER: '1',
    UNITY_NO_PAGER: '1',
    UNITY_NON_INTERACTIVE: '1',
    UNITY_NO_CONSENT_PROMPT: '1'
  };
}

/**
 * Detect whether the official Unity CLI (`unity`) is installed on this machine.
 * Filters out Unity Editor app binaries (`Unity.app/Contents/MacOS/Unity`).
 *
 * @param {{ forceRefresh?: boolean }} [options]
 * @returns {{ installed: boolean, binaryPath: string | null, version: string | null }}
 */
function detectUnityCli(options = {}) {
  if (_cachedCliResult && !options.forceRefresh) {
    return _cachedCliResult;
  }

  const seen = new Set();
  for (const rawCandidate of getUnityCliCandidatePaths()) {
    if (!rawCandidate) continue;
    const norm = normalizeFsPath(rawCandidate);
    const key = process.platform === 'win32' ? norm.toLowerCase() : norm;
    if (seen.has(key)) continue;
    seen.add(key);

    if (!fs.existsSync(norm)) continue;
    if (/Unity\.app[\\/]Contents[\\/]MacOS/i.test(norm)) continue;

    try {
      const stdout =
        process.platform === 'win32' && /\.(cmd|bat)$/i.test(norm)
          ? execFileSync('cmd.exe', ['/d', '/s', '/c', `"${norm}" --version --no-banner`], {
              encoding: 'utf8',
              timeout: 3500,
              env: buildUnityCliEnv(),
              windowsHide: true
            })
          : execFileSync(norm, ['--version', '--no-banner'], {
              encoding: 'utf8',
              timeout: 3500,
              env: buildUnityCliEnv(),
              windowsHide: true
            });

      const firstLine = String(stdout || '')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find(Boolean);

      _cachedCliResult = {
        installed: true,
        binaryPath: norm,
        version: firstLine || 'detected'
      };
      return _cachedCliResult;
    } catch {
      // Candidate failed or timed out
    }
  }

  _cachedCliResult = {
    installed: false,
    binaryPath: null,
    version: null
  };
  return _cachedCliResult;
}

/**
 * Run an official `unity` CLI command safely without shell interpolation.
 * Note: per Unity CLI specification, `--format json` writes both success and failure JSON envelopes to `stdout`.
 *
 * @param {string[]} args
 * @param {{ cwd?: string, timeoutMs?: number, binaryPath?: string }} [options]
 * @returns {Promise<{ exitCode: number, stdout: string, stderr: string, json: any | null }>}
 */
function runUnityCli(args, options = {}) {
  return new Promise((resolve) => {
    const cli = options.binaryPath
      ? { installed: true, binaryPath: options.binaryPath }
      : detectUnityCli();

    if (!cli.installed || !cli.binaryPath) {
      resolve({
        exitCode: 127,
        stdout: '',
        stderr: 'Official Unity CLI (`unity`) is not installed on PATH.',
        json: null
      });
      return;
    }

    const timeoutMs = options.timeoutMs || 30000;
    const isWinCmd =
      process.platform === 'win32' && /\.(cmd|bat)$/i.test(cli.binaryPath);
    const file = isWinCmd ? 'cmd.exe' : cli.binaryPath;
    const finalArgs = isWinCmd
      ? ['/d', '/s', '/c', `"${cli.binaryPath}" ${args.map((a) => `"${String(a).replace(/"/g, '\\"')}"`).join(' ')}`]
      : args;

    execFile(
      file,
      finalArgs,
      {
        cwd: options.cwd || undefined,
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        env: buildUnityCliEnv(),
        windowsHide: true
      },
      (err, stdout, stderr) => {
        const outStr = String(stdout || '');
        const errStr = String(stderr || '');
        let parsedJson = null;
        const trimmedOut = outStr.trim();
        if (trimmedOut.startsWith('{') || trimmedOut.startsWith('[')) {
          try {
            parsedJson = JSON.parse(trimmedOut);
          } catch {
            parsedJson = null;
          }
        }

        const exitCode =
          err && typeof err.code === 'number'
            ? err.code
            : err
              ? 1
              : 0;

        resolve({
          exitCode,
          stdout: outStr,
          stderr: errStr,
          json: parsedJson
        });
      }
    );
  });
}

/**
 * Parse ProjectSettings/ProjectVersion.txt when Unity index is offline.
 * @param {string} projectRoot
 * @returns {string | null}
 */
function readProjectUnityVersion(projectRoot) {
  if (!projectRoot) return null;
  try {
    const verFile = path.join(projectRoot, 'ProjectSettings', 'ProjectVersion.txt');
    if (!fs.existsSync(verFile)) return null;
    const raw = fs.readFileSync(verFile, 'utf8');
    const m = /^m_EditorVersion:\s*(\S+)/m.exec(raw);
    return m ? m[1].trim() : null;
  } catch {
    return null;
  }
}

function parseUnityMajorVersion(unityVersion) {
  if (!unityVersion) return 0;
  const head = String(unityVersion).split('.')[0];
  const n = Number.parseInt(head, 10);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Narrowly scan Unity's Editor.log for C# compiler errors (`CS####`) and Safe Mode markers.
 * Prioritizes `<projectRoot>/Logs/Editor.log` (Unity 6+ project-scoped log), falling back to the
 * global platform `Editor.log` ONLY if it references `<projectRoot>`.
 *
 * @param {string} projectRoot
 * @returns {{
 *   logPath: string | null,
 *   safeModeDetectedInLog: boolean,
 *   compilerErrors: Array<{ raw: string, file: string, line: number, column: number, code: string, message: string }>
 * }}
 */
function scanEditorLogForCompileErrors(projectRoot) {
  const result = {
    logPath: null,
    safeModeDetectedInLog: false,
    compilerErrors: []
  };
  if (!projectRoot) return result;

  const normRoot = normalizeFsPath(projectRoot);
  const projectLog = path.join(normRoot, 'Logs', 'Editor.log');
  let chosenLog = null;
  let logText = '';

  if (fs.existsSync(projectLog)) {
    chosenLog = projectLog;
    logText = readTailUtf8(projectLog, 256 * 1024);
  } else {
    const home = os.homedir();
    const globalLog =
      process.platform === 'darwin'
        ? path.join(home, 'Library', 'Logs', 'Unity', 'Editor.log')
        : process.platform === 'win32'
          ? path.join(
              process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'),
              'Unity',
              'Editor',
              'Editor.log'
            )
          : path.join(home, '.config', 'unity3d', 'Editor.log');

    if (fs.existsSync(globalLog)) {
      const headAndTail =
        readHeadUtf8(globalLog, 32 * 1024) + '\n' + readTailUtf8(globalLog, 256 * 1024);
      // Verify global log actually belongs to this project before extracting anything
      const normLower = normRoot.toLowerCase().replace(/\\/g, '/');
      if (headAndTail.toLowerCase().replace(/\\/g, '/').includes(normLower)) {
        chosenLog = globalLog;
        logText = headAndTail;
      }
    }
  }

  if (!chosenLog || !logText) return result;
  result.logPath = chosenLog;

  if (/Entering Safe Mode|Scripts have compiler errors/i.test(logText)) {
    result.safeModeDetectedInLog = true;
  }

  const seen = new Set();
  const diagRegex =
    /^(.+?)\((\d+),(\d+)\):\s*error\s+(CS\d+):\s*(.+)$/gm;
  let match;
  while ((match = diagRegex.exec(logText)) !== null) {
    const raw = match[0].trim();
    if (seen.has(raw)) continue;
    seen.add(raw);
    result.compilerErrors.push({
      raw,
      file: match[1].trim(),
      line: Number(match[2]),
      column: Number(match[3]),
      code: match[4].trim(),
      message: match[5].trim()
    });
  }

  // Keep most recent 40 unique compile errors
  if (result.compilerErrors.length > 40) {
    result.compilerErrors = result.compilerErrors.slice(-40);
  }
  return result;
}

function readHeadUtf8(filePath, maxBytes) {
  let fd = null;
  try {
    const st = fs.statSync(filePath);
    const len = Math.min(st.size, maxBytes);
    if (len <= 0) return '';
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(len);
    const bytesRead = fs.readSync(fd, buf, 0, len, 0);
    return buf.subarray(0, bytesRead).toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore
      }
    }
  }
}

function readTailUtf8(filePath, maxBytes) {
  let fd = null;
  try {
    const st = fs.statSync(filePath);
    const len = Math.min(st.size, maxBytes);
    if (len <= 0) return '';
    const offset = Math.max(0, st.size - len);
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(len);
    const bytesRead = fs.readSync(fd, buf, 0, len, offset);
    return buf.subarray(0, bytesRead).toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore
      }
    }
  }
}

/**
 * Full diagnostic inspection of official `unity` CLI, `com.unity.pipeline`, Safe Mode state,
 * and blocking C# compiler errors for `projectRoot`.
 *
 * @param {string} projectRoot
 */
async function diagnoseUnityCliAndSafeMode(projectRoot) {
  const normRoot = normalizeFsPath(projectRoot);
  const cli = detectUnityCli({ forceRefresh: true });
  const unityVersion = readProjectUnityVersion(normRoot);
  const majorVersion = parseUnityMajorVersion(unityVersion);
  const supportsPipeline = majorVersion >= 6000;

  const manifest =
    readJsonSafe(path.join(normRoot, 'Packages', 'manifest.json')) || {};
  const deps = manifest.dependencies || {};
  const pipelineVersionInManifest = deps['com.unity.pipeline'] || null;

  const logScan = scanEditorLogForCompileErrors(normRoot);
  let pipelineStatus = null;
  let matchingInstance = null;
  let safeModeDetected = logScan.safeModeDetectedInLog && logScan.compilerErrors.length > 0;

  if (cli.installed && cli.binaryPath) {
    const pipeRes = await runUnityCli(['pipeline', 'list', '--format', 'json'], {
      cwd: normRoot,
      binaryPath: cli.binaryPath,
      timeoutMs: 10000
    });

    if (pipeRes.json && pipeRes.json.data) {
      pipelineStatus = pipeRes.json.data;
      const instances = Array.isArray(pipeRes.json.data.instances)
        ? pipeRes.json.data.instances
        : [];
      for (const inst of instances) {
        const instPath = inst && (inst.projectPath || inst.project || '');
        if (instPath && pathsEqual(instPath, normRoot)) {
          matchingInstance = inst;
          if (inst.safeMode && inst.safeMode.detected) {
            safeModeDetected = true;
          }
          break;
        }
      }
    }
  }

  return {
    projectRoot: normRoot,
    unityVersion,
    supportsPipeline,
    unityCli: cli,
    hasPipelineInManifest: Boolean(pipelineVersionInManifest),
    pipelineVersionInManifest,
    matchingInstance,
    safeModeDetected,
    editorLogPath: logScan.logPath,
    compilerErrors: logScan.compilerErrors,
    pipelineListSummary: pipelineStatus ? pipelineStatus.summary || null : null
  };
}

module.exports = {
  detectUnityCli,
  runUnityCli,
  readProjectUnityVersion,
  parseUnityMajorVersion,
  scanEditorLogForCompileErrors,
  diagnoseUnityCliAndSafeMode
};
