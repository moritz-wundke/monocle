'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const {
  readJsonSafe,
  normalizeFsPath,
  toPathKey,
  pathsEqual,
  isPathInside
} = require('../upmIndexLoader');
const { classifyUnityAssetPath, findOrphanMetaFiles } = require('../metaGuard');
const { readGuidFromMetaFile } = require('../asmdef/asmdefIndex');
const {
  analyzeAsmdefDocument,
  analyzeAsmrefDocument
} = require('../asmdef/asmdefAnalyzer');
const { resolveUnityPathToFsPath } = require('../console/stackTraceParser');
const { scanEditorLogForCompileErrors } = require('../agent/unityCliIntegration');
const {
  resolveEffectiveStyleGuide,
  findEnclosingAssemblyForPath
} = require('./styleSync');

const UNITY_COMPILER_DIAG_REGEX =
  /^(.+?)\((\d+)(?:,(\d+))?\):\s*(error|warning)\s+([A-Za-z]+\d+):\s*(.+)$/i;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function toPosixRelative(fromDir, targetPath) {
  const rel = path.relative(fromDir, targetPath).replace(/\\/g, '/');
  return rel || '.';
}

function runProcessAsync(binary, args, { cwd, timeoutMs = 15000 } = {}) {
  return new Promise((resolve) => {
    const isWinCmd =
      process.platform === 'win32' && /\.(cmd|bat)$/i.test(String(binary || ''));
    const cmd = isWinCmd ? 'cmd.exe' : binary;
    const finalArgs = isWinCmd ? ['/d', '/s', '/c', binary, ...args] : args;

    execFile(
      cmd,
      finalArgs,
      {
        cwd: cwd || process.cwd(),
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true
      },
      (err, stdout, stderr) => {
        if (err) {
          const code = typeof err.code === 'number' ? err.code : 1;
          resolve({
            exitCode: code,
            stdout: String(stdout || ''),
            stderr: String(stderr || err.message || ''),
            timedOut: Boolean(err.killed)
          });
          return;
        }
        resolve({
          exitCode: 0,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
          timedOut: false
        });
      }
    );
  });
}

/**
 * Probe `explicitBinaryPath` or `PATH` / standard install locations for the `rigor` CLI binary.
 * @param {string} [explicitBinaryPath]
 * @returns {Promise<{ installed: boolean, binaryPath: string | null, version: string | null }>}
 */
async function detectRigorCli(explicitBinaryPath = '') {
  const candidates = [];
  if (explicitBinaryPath && explicitBinaryPath.trim()) {
    candidates.push(explicitBinaryPath.trim());
  }

  const home = os.homedir();
  const exeName = process.platform === 'win32' ? 'rigor.exe' : 'rigor';
  const pathEnv = process.env.PATH || '';
  for (const dir of pathEnv.split(path.delimiter)) {
    const clean = dir.trim().replace(/^"|"$/g, '');
    if (clean) candidates.push(path.join(clean, exeName));
  }

  if (process.platform === 'win32') {
    candidates.push(path.join(home, '.cargo', 'bin', 'rigor.exe'));
    candidates.push(path.join(home, '.local', 'bin', 'rigor.exe'));
  } else {
    candidates.push(path.join(home, '.cargo', 'bin', 'rigor'));
    candidates.push(path.join(home, '.local', 'bin', 'rigor'));
    candidates.push('/opt/homebrew/bin/rigor');
    candidates.push('/usr/local/bin/rigor');
    candidates.push('/usr/bin/rigor');
  }

  const seen = new Set();
  for (const candidate of candidates) {
    const norm = normalizeFsPath(candidate);
    const key = toPathKey(norm);
    if (seen.has(key)) continue;
    seen.add(key);
    if (!fs.existsSync(norm)) continue;
    try {
      if (!fs.statSync(norm).isFile()) continue;
    } catch {
      continue;
    }

    const res = await runProcessAsync(norm, ['--version'], { timeoutMs: 3500 });
    if (res.exitCode === 0) {
      const firstLine =
        (res.stdout || res.stderr)
          .split(/\r?\n/)
          .map((l) => l.trim())
          .find(Boolean) || null;
      return {
        installed: true,
        binaryPath: norm,
        version: firstLine
      };
    }
  }

  return {
    installed: false,
    binaryPath: null,
    version: null
  };
}

/**
 * Simple glob check for generated/excluded paths (e.g. `**\/*.g.cs`, `Assets/ThirdParty/**`).
 * @param {string} relPosixPath
 * @param {string[]} excludedGlobs
 */
function matchesExcludedGlob(relPosixPath, excludedGlobs) {
  const cleanPath = String(relPosixPath || '').replace(/\\/g, '/');
  for (const rawGlob of excludedGlobs || []) {
    const g = String(rawGlob || '').trim().replace(/\\/g, '/');
    if (!g) continue;

    // Fast common suffix patterns (`**/*.g.cs`, `**/*.gen.cs`, `**/AssemblyMonoScriptTypes*.cs`)
    if (g.startsWith('**/') && !g.slice(3).includes('/')) {
      const fileNamePattern = g.slice(3);
      const base = path.posix.basename(cleanPath);
      const rxStr =
        '^' +
        fileNamePattern
          .replace(/[.+^${}()|[\]\\]/g, '\\$&')
          .replace(/\*/g, '.*')
          .replace(/\?/g, '.') +
        '$';
      if (new RegExp(rxStr, 'i').test(base)) return true;
      continue;
    }

    // Prefix directory pattern (`Assets/ThirdParty/**`)
    if (g.endsWith('/**')) {
      const prefix = g.slice(0, -3).replace(/\/+$/, '');
      if (
        cleanPath.toLowerCase() === prefix.toLowerCase() ||
        cleanPath.toLowerCase().startsWith(`${prefix.toLowerCase()}/`)
      ) {
        return true;
      }
    }

    // Generic glob-to-regex fallback
    const regexBody = g
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*\*\//g, '(?:.+/)?')
      .replace(/\*\*/g, '.*')
      .replace(/\*/g, '[^/]*')
      .replace(/\?/g, '[^/]');
    if (new RegExp(`^${regexBody}$`, 'i').test(cleanPath)) {
      return true;
    }
  }
  return false;
}

/**
 * Inspect a C# source text for:
 *  - declared `namespace Foo.Bar` (with 1-based line number)
 *  - unguarded `using UnityEditor...;` directives outside `#if [!]...UNITY_EDITOR` blocks
 *
 * @param {string} sourceText
 */
function inspectCSharpFileStructure(sourceText) {
  const lines = String(sourceText || '').replace(/\r\n/g, '\n').split('\n');
  let inBlockComment = false;
  let declaredNamespace = null;
  let namespaceLine = 1;
  const unguardedUnityEditorUsings = [];

  // Track simple `#if` stack where `true` means definitely guarded by UNITY_EDITOR
  const ifStack = [];

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    let clean = '';
    let inString = false;
    let stringChar = '';

    for (let c = 0; c < rawLine.length; c++) {
      const ch = rawLine[c];
      const next = c + 1 < rawLine.length ? rawLine[c + 1] : '';

      if (inBlockComment) {
        if (ch === '*' && next === '/') {
          inBlockComment = false;
          c++;
        }
        continue;
      }

      if (inString) {
        if (ch === '\\' && next) {
          c++;
          continue;
        }
        if (ch === stringChar) {
          inString = false;
        }
        continue;
      }

      if (ch === '/' && next === '/') {
        break;
      }
      if (ch === '/' && next === '*') {
        inBlockComment = true;
        c++;
        continue;
      }
      if (ch === '"' || ch === '\'') {
        inString = true;
        stringChar = ch;
        clean += ch;
        continue;
      }

      clean += ch;
    }

    const trimmed = clean.trim();
    if (!trimmed) continue;

    // Preprocessor handling for `#if UNITY_EDITOR`
    if (trimmed.startsWith('#')) {
      const pp = trimmed.slice(1).trim();
      if (/^if\b/.test(pp)) {
        const expr = pp.slice(2).trim();
        const isEditorGuard =
          /\bUNITY_EDITOR\b/.test(expr) && !/!\s*\(?\s*UNITY_EDITOR\b/.test(expr);
        const parentGuarded = ifStack.length > 0 && ifStack[ifStack.length - 1];
        ifStack.push(Boolean(parentGuarded || isEditorGuard));
      } else if (/^elif\b/.test(pp)) {
        const expr = pp.slice(4).trim();
        const isEditorGuard =
          /\bUNITY_EDITOR\b/.test(expr) && !/!\s*\(?\s*UNITY_EDITOR\b/.test(expr);
        if (ifStack.length > 0) {
          const parentGuarded = ifStack.length > 1 && ifStack[ifStack.length - 2];
          ifStack[ifStack.length - 1] = Boolean(parentGuarded || isEditorGuard);
        }
      } else if (/^else\b/.test(pp)) {
        if (ifStack.length > 0) {
          const parentGuarded = ifStack.length > 1 && ifStack[ifStack.length - 2];
          ifStack[ifStack.length - 1] = Boolean(parentGuarded);
        }
      } else if (/^endif\b/.test(pp)) {
        if (ifStack.length > 0) ifStack.pop();
      }
      continue;
    }

    const isInsideEditorIf = ifStack.length > 0 && ifStack[ifStack.length - 1];

    if (!declaredNamespace) {
      const nsMatch = /^\bnamespace\s+([A-Za-z_][A-Za-z0-9_.]*)\s*(?:;|\{|$)/.exec(trimmed);
      if (nsMatch && nsMatch[1]) {
        declaredNamespace = nsMatch[1];
        namespaceLine = i + 1;
      }
    }

    if (!isInsideEditorIf) {
      const usingEditorMatch =
        /^\busing\s+(?:static\s+)?(?:[A-Za-z_][A-Za-z0-9_]*\s*=\s*)?(UnityEditor(?:\.[A-Za-z0-9_.]+)?)\s*;/.exec(
          trimmed
        );
      if (usingEditorMatch && usingEditorMatch[1]) {
        unguardedUnityEditorUsings.push({
          line: i + 1,
          column: rawLine.indexOf('using') + 1,
          importedNamespace: usingEditorMatch[1]
        });
      }
    }
  }

  return {
    declaredNamespace,
    namespaceLine,
    unguardedUnityEditorUsings
  };
}

/**
 * Parse Rigor CLI JSON output (supporting both Rigor native JSON diagnostics and SARIF v2.1.0).
 *
 * @param {string} stdoutText
 * @param {string} projectRoot
 * @returns {Array<{ file: string, relativePath: string, line: number, column: number, severity: 'error'|'warning', code: string, source: 'rigor', message: string }>}
 */
function parseRigorOutputJson(stdoutText, projectRoot) {
  if (!stdoutText || !stdoutText.trim()) return [];
  let parsed = null;
  try {
    parsed = JSON.parse(stdoutText);
  } catch {
    return [];
  }

  const out = [];
  const pushNormalized = (rawFile, line, col, rawSeverity, code, message) => {
    const cleanFile = rawFile
      ? path.isAbsolute(rawFile)
        ? normalizeFsPath(rawFile)
        : normalizeFsPath(path.resolve(projectRoot, String(rawFile).replace(/^file:\/\//i, '')))
      : projectRoot;
    const sevStr = String(rawSeverity || 'warning').toLowerCase();
    const severity =
      sevStr === 'error' || sevStr === 'fatal' || sevStr === 'critical'
        ? 'error'
        : 'warning';
    out.push({
      file: cleanFile,
      relativePath: toPosixRelative(projectRoot, cleanFile),
      line: Math.max(1, Number(line) || 1),
      column: Math.max(1, Number(col) || 1),
      severity,
      code: String(code || 'RIGOR001'),
      source: 'rigor',
      message: String(message || 'Rigor invariant violation')
    });
  };

  // Case 1: SARIF v2.1.0 (`runs[].results[]`)
  if (parsed && Array.isArray(parsed.runs)) {
    for (const run of parsed.runs) {
      if (!run || !Array.isArray(run.results)) continue;
      for (const res of run.results) {
        if (!res) continue;
        const loc =
          Array.isArray(res.locations) && res.locations[0] && res.locations[0].physicalLocation
            ? res.locations[0].physicalLocation
            : null;
        const uri =
          loc && loc.artifactLocation && loc.artifactLocation.uri
            ? loc.artifactLocation.uri
            : '';
        const region = (loc && loc.region) || {};
        const level = res.level === 'error' ? 'error' : 'warning';
        const msg =
          (res.message && (res.message.text || res.message.markdown)) ||
          'Rigor SARIF violation';
        pushNormalized(
          uri,
          region.startLine || 1,
          region.startColumn || 1,
          level,
          res.ruleId || 'RIGOR',
          msg
        );
      }
    }
    return out;
  }

  // Case 2: Native Rigor JSON (`diagnostics[]`, `violations[]`, `issues[]`, or top-level array)
  const items = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed.diagnostics)
      ? parsed.diagnostics
      : Array.isArray(parsed.violations)
        ? parsed.violations
        : Array.isArray(parsed.issues)
          ? parsed.issues
          : [];

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    pushNormalized(
      item.file || item.path || item.uri || '',
      item.line || (item.range && item.range.startLine) || 1,
      item.column || item.col || (item.range && item.range.startColumn) || 1,
      item.severity || item.level || 'error',
      item.code || item.ruleId || item.rule || 'RIGOR001',
      item.message || item.description || 'Rigor rule violation'
    );
  }

  return out;
}

/**
 * Walk editable roots (`Assets/` + writable UPM packages) to check:
 *  - Missing `.meta` files & duplicate `.meta` GUIDs
 *  - C# `rootNamespace` & `UnityEditor` leak invariants
 *
 * @param {string} projectRoot
 * @param {any} resolvedStyle
 * @param {Set<string> | null} targetFileKeys
 */
function runBuiltInTopologyVerification(projectRoot, resolvedStyle, targetFileKeys) {
  const diagnostics = [];
  const packagesMap = resolvedStyle.asmdefIndex.getPackagesMap();
  const excludedGlobs = resolvedStyle.styleConfig.scope.excludedPaths || [];

  const readOnlyRootEntries = [];
  const registerReadOnlyEntry = (rawEntry) => {
    if (!rawEntry) return;
    if (typeof rawEntry === 'string') {
      readOnlyRootEntries.push({
        absPath: normalizeFsPath(path.resolve(projectRoot, rawEntry)),
        reason: 'upm-cache',
        packageName: null
      });
    } else if (typeof rawEntry === 'object' && typeof rawEntry.path === 'string') {
      readOnlyRootEntries.push({
        absPath: normalizeFsPath(path.resolve(projectRoot, rawEntry.path)),
        reason: rawEntry.reason || 'readonly-root',
        packageName: rawEntry.packageName || null
      });
    }
  };

  const topoRoots =
    resolvedStyle.topology && Array.isArray(resolvedStyle.topology.readOnlyRoots)
      ? resolvedStyle.topology.readOnlyRoots
      : [
          { path: 'Library/PackageCache', reason: 'upm-cache' },
          { path: 'ProjectSettings/Packages', reason: 'unity-package-settings' }
        ];
  for (const entry of topoRoots) {
    registerReadOnlyEntry(entry);
  }
  if (resolvedStyle.upmIndex && resolvedStyle.upmIndex.editorBuiltInPackagesPath) {
    registerReadOnlyEntry({
      path: resolvedStyle.upmIndex.editorBuiltInPackagesPath,
      reason: 'unity-builtin-packages'
    });
  }

  // Also honor any readOnlyRoots persisted in .monocle/topology.json by --worktree-init
  const persistedTopoPath = path.join(
    projectRoot,
    (resolvedStyle.styleConfig &&
      resolvedStyle.styleConfig.verifier &&
      resolvedStyle.styleConfig.verifier.topologyPath) ||
      '.monocle/topology.json'
  );
  const persistedTopo = readJsonSafe(persistedTopoPath);
  if (persistedTopo && Array.isArray(persistedTopo.readOnlyRoots)) {
    for (const entry of persistedTopo.readOnlyRoots) {
      registerReadOnlyEntry(entry);
    }
  }

  // 1. Check explicitly passed files for read-only scope violations (MONOCLE001)
  if (targetFileKeys && targetFileKeys.size > 0) {
    for (const rawTarget of targetFileKeys.values()) {
      const hitReadOnly = readOnlyRootEntries.find((ro) =>
        isPathInside(rawTarget, ro.absPath)
      );
      if (hitReadOnly) {
        const relTarget = toPosixRelative(projectRoot, rawTarget);
        const msg =
          hitReadOnly.reason === 'shared-worktree-package'
            ? `Shared external UPM package${hitReadOnly.packageName ? ` '${hitReadOnly.packageName}'` : ''} ('${relTarget}') is read-only inside linked worktrees to prevent parallel edits on unbranched package code.`
            : `Read-only UPM path '${relTarget}' cannot be edited in place. Embed the package into Packages/ first.`;
        diagnostics.push({
          file: rawTarget,
          relativePath: relTarget,
          line: 1,
          column: 1,
          severity: 'error',
          code: 'MONOCLE001',
          source: 'monocle-topology',
          message: msg
        });
      }
    }
  }

  // 2. Scan editable roots for .meta pairing, duplicate GUIDs, and C# assembly invariants
  const editableRootDirs = [];
  if (resolvedStyle.styleConfig.scope.applyToAssets) {
    const assetsDir = normalizeFsPath(path.join(projectRoot, 'Assets'));
    if (fs.existsSync(assetsDir)) {
      editableRootDirs.push({ id: 'project.assets', dir: assetsDir });
    }
  }
  if (resolvedStyle.styleConfig.scope.applyToEditablePackages) {
    for (const pkg of packagesMap.values()) {
      if (!pkg || pkg.isReadOnly || pkg.isModule || !pkg.resolvedPath) continue;
      if (fs.existsSync(pkg.resolvedPath)) {
        editableRootDirs.push({ id: pkg.name, dir: normalizeFsPath(pkg.resolvedPath) });
      }
    }
  }

  const guidOwners = new Map(); // guid -> firstMetaPath
  const csFilesToCheck = [];

  for (const rootInfo of editableRootDirs) {
    const stack = [rootInfo.dir];
    while (stack.length > 0) {
      const curr = stack.pop();
      let entries = [];
      try {
        entries = fs.readdirSync(curr, { withFileTypes: true });
      } catch {
        continue;
      }

      entries.sort((a, b) => a.name.localeCompare(b.name));
      const namesLower = new Set(entries.map((e) => e.name.toLowerCase()));

      for (const entry of entries) {
        const name = entry.name;
        if (!name || name.startsWith('.') || name.endsWith('~')) continue;
        const low = name.toLowerCase();
        const fullPath = normalizeFsPath(path.join(curr, name));

        if (entry.isDirectory()) {
          if (low === 'node_modules' || low === 'obj' || low === 'bin') continue;
          // Every tracked Unity subfolder inside Assets/ or a UPM package must have a companion .meta
          const metaName = `${low}.meta`;
          const isTargeted = !targetFileKeys || targetFileKeys.has(fullPath);
          if (isTargeted && !namesLower.has(metaName)) {
            const cls = classifyUnityAssetPath(fullPath, projectRoot, packagesMap);
            if (cls.isTracked) {
              diagnostics.push({
                file: fullPath,
                relativePath: toPosixRelative(projectRoot, fullPath),
                line: 1,
                column: 1,
                severity: 'warning',
                code: 'MONOCLE002',
                source: 'monocle-topology',
                message: `Missing companion Unity '.meta' file for tracked folder '${toPosixRelative(projectRoot, fullPath)}' (refresh Unity Editor or restore paired .meta).`
              });
            }
          }
          stack.push(fullPath);
          continue;
        }

        if (!entry.isFile()) continue;

        if (low.endsWith('.meta')) {
          const guid = readGuidFromMetaFile(fullPath);
          if (guid) {
            const existingOwner = guidOwners.get(guid);
            if (existingOwner && !pathsEqual(existingOwner, fullPath)) {
              const matchesFilter =
                !targetFileKeys ||
                targetFileKeys.has(fullPath) ||
                targetFileKeys.has(fullPath.slice(0, -5)) ||
                targetFileKeys.has(existingOwner) ||
                targetFileKeys.has(existingOwner.slice(0, -5));
              if (matchesFilter) {
                diagnostics.push({
                  file: fullPath,
                  relativePath: toPosixRelative(projectRoot, fullPath),
                  line: 1,
                  column: 1,
                  severity: 'error',
                  code: 'MONOCLE003',
                  source: 'monocle-topology',
                  message: `Duplicate Unity .meta GUID '${guid}' collides with '${toPosixRelative(projectRoot, existingOwner)}'. Never copy/duplicate .meta GUIDs across assets.`
                });
              }
            } else {
              guidOwners.set(guid, fullPath);
            }
          }
          continue;
        }

        // Non-.meta file inside tracked Unity asset root
        const isTargeted = !targetFileKeys || targetFileKeys.has(fullPath);
        if (isTargeted && !namesLower.has(`${low}.meta`)) {
          const cls = classifyUnityAssetPath(fullPath, projectRoot, packagesMap);
          if (cls.isTracked) {
            diagnostics.push({
              file: fullPath,
              relativePath: toPosixRelative(projectRoot, fullPath),
              line: 1,
              column: 1,
              severity: 'warning',
              code: 'MONOCLE002',
              source: 'monocle-topology',
              message: `Missing companion Unity '.meta' file for '${toPosixRelative(projectRoot, fullPath)}' (refresh Unity Editor or restore paired .meta if renamed/moved).`
            });
          }
        }

        if (low.endsWith('.cs') && isTargeted) {
          const relPosix = toPosixRelative(projectRoot, fullPath);
          if (!matchesExcludedGlob(relPosix, excludedGlobs)) {
            csFilesToCheck.push(fullPath);
          }
        }
      }
    }
  }

  // 3. Orphaned .meta files (asset deleted without deleting its .meta)
  const orphans = findOrphanMetaFiles(projectRoot, packagesMap);
  for (const orphan of orphans) {
    const matchesFilter =
      !targetFileKeys ||
      targetFileKeys.has(orphan.metaPath) ||
      targetFileKeys.has(normalizeFsPath(orphan.missingAssetPath));
    if (!matchesFilter) continue;

    diagnostics.push({
      file: orphan.metaPath,
      relativePath: toPosixRelative(projectRoot, orphan.metaPath),
      line: 1,
      column: 1,
      severity: 'error',
      code: 'MONOCLE002',
      source: 'monocle-topology',
      message: `Orphaned '.meta' file '${toPosixRelative(projectRoot, orphan.metaPath)}' has no matching asset or folder on disk.`
    });
  }

  // 4. C# Assembly `rootNamespace` & `UnityEditor` leak verification
  for (const csPath of csFilesToCheck) {
    const asm = findEnclosingAssemblyForPath(
      csPath,
      resolvedStyle.asmdefIndex,
      projectRoot
    );
    if (!asm || asm.isReadOnly) continue;

    let text = '';
    try {
      text = fs.readFileSync(csPath, 'utf8');
    } catch {
      continue;
    }

    const structure = inspectCSharpFileStructure(text);
    const isEditorOnly = asm.kind === 'editor' || asm.kind === 'test-editmode';

    if (asm.rootNamespace) {
      if (!structure.declaredNamespace) {
        diagnostics.push({
          file: csPath,
          relativePath: toPosixRelative(projectRoot, csPath),
          line: 1,
          column: 1,
          severity: 'warning',
          code: 'MONOCLE004',
          source: 'monocle-topology',
          message: `Script belongs to assembly '${asm.name}' (rootNamespace '${asm.rootNamespace}') but declares no namespace.`
        });
      } else if (
        structure.declaredNamespace !== asm.rootNamespace &&
        !structure.declaredNamespace.startsWith(`${asm.rootNamespace}.`)
      ) {
        diagnostics.push({
          file: csPath,
          relativePath: toPosixRelative(projectRoot, csPath),
          line: structure.namespaceLine,
          column: 1,
          severity: 'warning',
          code: 'MONOCLE004',
          source: 'monocle-topology',
          message: `Namespace '${structure.declaredNamespace}' does not match enclosing assembly '${asm.name}' rootNamespace '${asm.rootNamespace}'.`
        });
      }
    }

    if (!isEditorOnly && structure.unguardedUnityEditorUsings.length > 0) {
      for (const leak of structure.unguardedUnityEditorUsings) {
        diagnostics.push({
          file: csPath,
          relativePath: toPosixRelative(projectRoot, csPath),
          line: leak.line,
          column: Math.max(1, leak.column),
          severity: 'error',
          code: 'MONOCLE005',
          source: 'monocle-topology',
          message: `Unguarded 'using ${leak.importedNamespace};' inside non-Editor assembly '${asm.name}' will break player builds. Move to an Editor assembly or wrap in '#if UNITY_EDITOR'.`
        });
      }
    }
  }

  // 5. Writable .asmdef / .asmref graph diagnostics
  for (const asm of resolvedStyle.asmdefIndex.getAllAssemblies()) {
    if (asm.isReadOnly || !fs.existsSync(asm.fsPath)) continue;
    if (targetFileKeys && !targetFileKeys.has(asm.fsPath)) continue;
    try {
      const rawText = fs.readFileSync(asm.fsPath, 'utf8');
      const report = analyzeAsmdefDocument(asm.fsPath, rawText, resolvedStyle.asmdefIndex);
      for (const d of report.diagnostics || []) {
        diagnostics.push({
          file: asm.fsPath,
          relativePath: toPosixRelative(projectRoot, asm.fsPath),
          line: (d.line || 0) + 1,
          column: (d.startCol || 0) + 1,
          severity: d.severity === 'error' ? 'error' : 'warning',
          code: d.code || 'ASMDEF',
          source: 'monocle-asmdef',
          message: d.message
        });
      }
    } catch {
      // Ignore unreadable asmdef
    }
  }

  for (const ref of resolvedStyle.asmdefIndex.getAllAsmrefs()) {
    if (ref.isReadOnly || !fs.existsSync(ref.fsPath)) continue;
    if (targetFileKeys && !targetFileKeys.has(ref.fsPath)) continue;
    try {
      const rawText = fs.readFileSync(ref.fsPath, 'utf8');
      const report = analyzeAsmrefDocument(ref.fsPath, rawText, resolvedStyle.asmdefIndex);
      for (const d of report.diagnostics || []) {
        diagnostics.push({
          file: ref.fsPath,
          relativePath: toPosixRelative(projectRoot, ref.fsPath),
          line: (d.line || 0) + 1,
          column: (d.startCol || 0) + 1,
          severity: d.severity === 'error' ? 'error' : 'warning',
          code: d.code || 'ASMREF',
          source: 'monocle-asmdef',
          message: d.message
        });
      }
    } catch {
      // Ignore
    }
  }

  return diagnostics;
}

/**
 * Parse a Unity / Roslyn compiler message line (`Assets/Foo.cs(10,4): error UNT0008: ...`) into a normalized diagnostic.
 */
function parseUnityCompilerMessage(rawMsg, projectRoot, packagesMap, defaultSeverity = 'error') {
  const firstLine = String(rawMsg || '')
    .split(/\r?\n/)[0]
    .trim();
  if (!firstLine) return null;

  const m = UNITY_COMPILER_DIAG_REGEX.exec(firstLine);
  if (!m) {
    return {
      file: projectRoot,
      relativePath: '.',
      line: 1,
      column: 1,
      severity: defaultSeverity,
      code: 'UNITY',
      source: 'unity-compiler',
      message: firstLine
    };
  }

  const resolvedFs =
    resolveUnityPathToFsPath(m[1].trim(), projectRoot, packagesMap) ||
    normalizeFsPath(path.resolve(projectRoot, m[1].trim()));
  const code = m[5].toUpperCase();
  const source = code.startsWith('UNT') || code.startsWith('IDE') ? 'roslyn' : 'unity-compiler';

  return {
    file: resolvedFs,
    relativePath: toPosixRelative(projectRoot, resolvedFs),
    line: Math.max(1, Number(m[2]) || 1),
    column: Math.max(1, Number(m[3]) || 1),
    severity: m[4].toLowerCase() === 'error' ? 'error' : 'warning',
    code,
    source,
    message: m[6].trim()
  };
}

/**
 * Run unified style & structural verification across:
 *  1. Monocle built-in topology, `.meta` GUID, read-only boundary, `rootNamespace`, and `UnityEditor` leak checks
 *  2. Optional external Rigor PITL engine (`rigor check --topology .monocle/topology.json --format json`)
 *  3. Live Unity Editor / Roslyn compiler diagnostics (or offline `Editor.log` fallback)
 *
 * @param {string} projectRoot
 * @param {{
 *   files?: string[],
 *   includeWarnings?: boolean,
 *   runRigor?: boolean,
 *   refreshUnity?: boolean,
 *   unityBridge?: any,
 *   upmIndex?: any,
 *   asmdefIndex?: any
 * }} [options]
 */
async function verifyProjectStyle(projectRoot, options = {}) {
  const normRoot = normalizeFsPath(projectRoot);
  const includeWarnings = options.includeWarnings !== false;
  const resolved = resolveEffectiveStyleGuide(normRoot, {
    upmIndex: options.upmIndex,
    asmdefIndex: options.asmdefIndex
  });

  const packagesMap = resolved.asmdefIndex.getPackagesMap();
  const pkgCacheDir = normalizeFsPath(path.join(normRoot, 'Library', 'PackageCache'));

  /** @type {Set<string> | null} */
  let targetFileSet = null;
  const normalizedTargetFiles = [];
  if (Array.isArray(options.files) && options.files.length > 0) {
    targetFileSet = new Set();
    for (const rawF of options.files) {
      if (typeof rawF !== 'string' || !rawF.trim()) continue;
      const full = path.isAbsolute(rawF.trim())
        ? normalizeFsPath(rawF.trim())
        : normalizeFsPath(path.resolve(normRoot, rawF.trim()));
      targetFileSet.add(full);
      normalizedTargetFiles.push(full);
    }
  }

  // Ensure .monocle/topology.json exists on disk when Rigor or exportTopologyManifest is configured
  const topologyRelPath =
    resolved.styleConfig.verifier.topologyPath || '.monocle/topology.json';
  const topologyFullPath = normalizeFsPath(path.join(normRoot, topologyRelPath));
  if (
    resolved.styleConfig.verifier.exportTopologyManifest &&
    isPathInside(topologyFullPath, normRoot)
  ) {
    fs.mkdirSync(path.dirname(topologyFullPath), { recursive: true });
    const serializedTopo = `${JSON.stringify(resolved.topology, null, 2)}\n`;
    if (
      !fs.existsSync(topologyFullPath) ||
      fs.readFileSync(topologyFullPath, 'utf8') !== serializedTopo
    ) {
      fs.writeFileSync(topologyFullPath, serializedTopo, 'utf8');
    }
  }

  // Layer 1: Monocle built-in fast topology & .meta checks
  const allDiagnostics = runBuiltInTopologyVerification(
    normRoot,
    resolved,
    targetFileSet
  );

  // Layer 2: Optional Rigor CLI execution
  const rigorProviderEnabled =
    resolved.styleConfig.verifier.provider === 'rigor' && options.runRigor !== false;
  let rigorStatus = {
    configured: rigorProviderEnabled,
    installed: false,
    executed: false,
    binaryPath: null,
    version: null,
    exitCode: null
  };

  if (rigorProviderEnabled) {
    const rigorCli = await detectRigorCli(
      resolved.styleConfig.verifier.rigorBinaryPath
    );
    rigorStatus.installed = rigorCli.installed;
    rigorStatus.binaryPath = rigorCli.binaryPath;
    rigorStatus.version = rigorCli.version;

    if (rigorCli.installed && rigorCli.binaryPath) {
      const cliArgs = ['check', '--topology', topologyRelPath, '--format', 'json'];
      for (const tf of normalizedTargetFiles) {
        cliArgs.push(toPosixRelative(normRoot, tf));
      }
      const res = await runProcessAsync(rigorCli.binaryPath, cliArgs, {
        cwd: normRoot,
        timeoutMs: 20000
      });
      rigorStatus.executed = true;
      rigorStatus.exitCode = res.exitCode;
      const rigorDiags = parseRigorOutputJson(res.stdout, normRoot);
      allDiagnostics.push(...rigorDiags);
    }
  }

  // Layer 3: Live Unity / Roslyn compiler diagnostics (or offline Editor.log fallback)
  let unityConnected = false;
  const bridge = options.unityBridge || null;
  if (bridge && typeof bridge.isConnected === 'function' && bridge.isConnected()) {
    unityConnected = true;
    try {
      if (options.refreshUnity && typeof bridge.refresh === 'function') {
        await bridge.refresh({ force: false });
        // Wait briefly for compilation / domain reload to settle
        const deadline = Date.now() + 25000;
        await sleep(150);
        while (Date.now() < deadline) {
          if (bridge.isConnected()) {
            const st = bridge.getUnityState();
            if (!st.isCompiling && !st.isUpdating) break;
          }
          await sleep(150);
        }
      }

      if (bridge.isConnected() && typeof bridge.getCompilationState === 'function') {
        const comp = await bridge.getCompilationState();
        for (const errMsg of comp.compilerErrors || []) {
          const parsed = parseUnityCompilerMessage(errMsg, normRoot, packagesMap, 'error');
          if (parsed) allDiagnostics.push(parsed);
        }
        for (const warnMsg of comp.compilerWarnings || []) {
          const parsed = parseUnityCompilerMessage(
            warnMsg,
            normRoot,
            packagesMap,
            'warning'
          );
          if (parsed) allDiagnostics.push(parsed);
        }
      }
    } catch {
      // Best-effort bridge query
    }
  } else {
    // Offline fallback: check Editor.log for blocking C# compiler errors
    try {
      const logScan = scanEditorLogForCompileErrors(normRoot);
      for (const errLine of (logScan && logScan.compilerErrors) || []) {
        const parsed = parseUnityCompilerMessage(errLine, normRoot, packagesMap, 'error');
        if (parsed) allDiagnostics.push(parsed);
      }
    } catch {
      // Ignore missing Editor.log
    }
  }

  // Filter out read-only PackageCache compiler noise (except explicit MONOCLE001 write-guard errors),
  // apply target file filter to compiler diagnostics, deduplicate, and filter warnings if requested.
  const deduped = [];
  const seenKeys = new Set();

  for (const d of allDiagnostics) {
    if (!includeWarnings && d.severity !== 'error') continue;
    if (
      d.code !== 'MONOCLE001' &&
      resolved.styleConfig.scope.excludeReadOnlyPackages &&
      d.file &&
      isPathInside(d.file, pkgCacheDir)
    ) {
      continue;
    }
    if (
      targetFileSet &&
      d.file &&
      !pathsEqual(d.file, normRoot) &&
      !targetFileSet.has(normalizeFsPath(d.file))
    ) {
      continue;
    }

    const dedupeKey = `${toPathKey(d.file || '')}:${d.line}:${d.column}:${d.severity}:${d.code}:${d.message}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);
    deduped.push(d);
  }

  deduped.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === 'error' ? -1 : 1;
    const fc = String(a.relativePath).localeCompare(String(b.relativePath));
    if (fc !== 0) return fc;
    return (a.line || 1) - (b.line || 1);
  });

  let errorCount = 0;
  let warningCount = 0;
  const summaryBySource = {};

  for (const d of deduped) {
    if (d.severity === 'error') errorCount++;
    else warningCount++;
    summaryBySource[d.source] = (summaryBySource[d.source] || 0) + 1;
  }

  return {
    passed: errorCount === 0,
    styleGuideActive: resolved.isActive,
    preset: resolved.effectivePreset,
    stylePacks: resolved.stylePacks.map((p) => p.id),
    unityConnected,
    topologyPath: fs.existsSync(topologyFullPath)
      ? toPosixRelative(normRoot, topologyFullPath)
      : null,
    rigor: rigorStatus,
    errorCount,
    warningCount,
    totalCount: deduped.length,
    summaryBySource,
    diagnostics: deduped
  };
}

module.exports = {
  detectRigorCli,
  matchesExcludedGlob,
  inspectCSharpFileStructure,
  parseRigorOutputJson,
  runBuiltInTopologyVerification,
  parseUnityCompilerMessage,
  verifyProjectStyle
};
