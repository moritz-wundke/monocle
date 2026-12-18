const fs = require('fs');
const path = require('path');
const {
  readJsonSafe,
  normalizeFsPath,
  toPathKey,
  pathsEqual,
  isPathInside
} = require('../upmIndexLoader');

const GUID_REF_REGEX = /^GUID:\s*([0-9a-fA-F]{32})$/i;
const META_GUID_REGEX = /^guid:\s*([0-9a-fA-F]{32})\b/im;

/**
 * Known Unity / Test Framework assemblies & GUIDs that may live inside the Unity Editor installation
 * when PackageCache hasn't been synced yet. Prevents false-positive "unresolved reference" warnings.
 */
const KNOWN_UNITY_ASSEMBLIES = new Map([
  ['unityengine.testrunner', { name: 'UnityEngine.TestRunner', guid: '27619889b8ba8c24d80f49ee34dbb44a', packageName: 'com.unity.test-framework' }],
  ['unityeditor.testrunner', { name: 'UnityEditor.TestRunner', guid: '0acc523941302664db1f4e527237feb3', packageName: 'com.unity.test-framework' }],
  ['unityengine.ui', { name: 'UnityEngine.UI', guid: 'f5f67c52d1564df4a8936ccd202a3bd8', packageName: 'com.unity.ugui' }],
  ['unityeditor.ui', { name: 'UnityEditor.UI', guid: '2bafac87e7f4b9b418d9448d219b01ab', packageName: 'com.unity.ugui' }],
  ['unity.textmeshpro', { name: 'Unity.TextMeshPro', guid: '6055be8ebefd69e48b49212b09b47b2f', packageName: 'com.unity.textmeshpro' }],
  ['unity.textmeshpro.editor', { name: 'Unity.TextMeshPro.Editor', guid: '75469ad4d38634e559750d17036d5f7c', packageName: 'com.unity.textmeshpro' }]
]);

const KNOWN_UNITY_GUIDS = new Map();
for (const info of KNOWN_UNITY_ASSEMBLIES.values()) {
  KNOWN_UNITY_GUIDS.set(info.guid, info);
}

function readGuidFromMetaFile(metaPath) {
  try {
    if (!metaPath || !fs.existsSync(metaPath)) return null;
    const raw = fs.readFileSync(metaPath, 'utf8');
    const match = META_GUID_REGEX.exec(raw);
    return match && match[1] ? match[1].toLowerCase() : null;
  } catch {
    return null;
  }
}

function parseReferenceToken(rawRef) {
  const trimmed = String(rawRef || '').trim();
  const match = GUID_REF_REGEX.exec(trimmed);
  if (match) {
    return {
      isGuid: true,
      guid: match[1].toLowerCase(),
      name: null,
      raw: trimmed
    };
  }
  return {
    isGuid: false,
    guid: null,
    name: trimmed || null,
    raw: trimmed
  };
}

function classifyAssemblyKind(record) {
  const includePlatforms = Array.isArray(record.includePlatforms) ? record.includePlatforms : [];
  const defineConstraints = Array.isArray(record.defineConstraints) ? record.defineConstraints : [];
  const references = Array.isArray(record.references) ? record.references : [];
  const precompiled = Array.isArray(record.precompiledReferences) ? record.precompiledReferences : [];
  const optionalUnityRefs = Array.isArray(record.optionalUnityReferences)
    ? record.optionalUnityReferences
    : [];

  const isEditorOnly =
    includePlatforms.length === 1 &&
    String(includePlatforms[0]).toLowerCase() === 'editor';

  const hasTestConstraint = defineConstraints.some((c) =>
    String(c).includes('UNITY_INCLUDE_TESTS')
  );
  const hasTestRunnerRef = references.some((r) => {
    const tok = parseReferenceToken(r);
    if (tok.isGuid) {
      return (
        tok.guid === '27619889b8ba8c24d80f49ee34dbb44a' ||
        tok.guid === '0acc523941302664db1f4e527237feb3'
      );
    }
    const low = (tok.name || '').toLowerCase();
    return low === 'unityengine.testrunner' || low === 'unityeditor.testrunner';
  });
  const hasNunit = precompiled.some((dll) =>
    String(dll).toLowerCase().startsWith('nunit.framework')
  );
  const hasOptionalTests = optionalUnityRefs.some(
    (r) => String(r).toLowerCase() === 'testassemblies'
  );

  const isTestAssembly =
    hasTestConstraint || hasTestRunnerRef || hasNunit || hasOptionalTests;

  if (isTestAssembly && isEditorOnly) return 'test-editmode';
  if (isTestAssembly) return 'test-playmode';
  if (isEditorOnly) return 'editor';
  return 'runtime';
}

/**
 * Enumerate active *.asmdef and *.asmref files under rootDir, skipping Unity-ignored *~ and .* folders.
 * @param {string} rootDir
 * @returns {{ asmdefs: string[], asmrefs: string[] }}
 */
function scanActiveAssemblyFiles(rootDir) {
  const asmdefs = [];
  const asmrefs = [];
  if (!rootDir || !fs.existsSync(rootDir)) return { asmdefs, asmrefs };

  const stack = [normalizeFsPath(rootDir)];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));
    const subDirs = [];

    for (const entry of entries) {
      const name = entry.name;
      if (!name || name.startsWith('.') || name.endsWith('~')) {
        continue;
      }
      const lower = name.toLowerCase();
      if (entry.isDirectory()) {
        if (lower === 'node_modules' || lower === 'obj' || lower === 'bin' || lower === 'library' || lower === 'temp') {
          continue;
        }
        subDirs.push(path.join(current, name));
      } else if (entry.isFile()) {
        if (lower.endsWith('.asmdef')) {
          asmdefs.push(normalizeFsPath(path.join(current, name)));
        } else if (lower.endsWith('.asmref')) {
          asmrefs.push(normalizeFsPath(path.join(current, name)));
        }
      }
    }

    for (let i = subDirs.length - 1; i >= 0; i--) {
      stack.push(subDirs[i]);
    }
  }

  return { asmdefs, asmrefs };
}

function normalizeStringArray(arr) {
  if (!Array.isArray(arr)) return [];
  return arr
    .filter((item) => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim());
}

function buildAssemblyRecordFromDisk(asmdefPath, contextInfo) {
  const normPath = normalizeFsPath(asmdefPath);
  const parsed = readJsonSafe(normPath);
  if (!parsed || typeof parsed !== 'object') return null;

  const fileName = path.basename(normPath, path.extname(normPath));
  const rawName =
    typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim() : null;
  const name = rawName || fileName;
  const guid = readGuidFromMetaFile(`${normPath}.meta`) || contextInfo.fallbackGuid || null;

  const record = {
    name,
    rawName,
    fileName,
    guid,
    fsPath: normPath,
    dirPath: path.dirname(normPath),
    rootNamespace: typeof parsed.rootNamespace === 'string' ? parsed.rootNamespace.trim() : '',
    references: normalizeStringArray(parsed.references),
    includePlatforms: normalizeStringArray(parsed.includePlatforms),
    excludePlatforms: normalizeStringArray(parsed.excludePlatforms),
    defineConstraints: normalizeStringArray(parsed.defineConstraints),
    precompiledReferences: normalizeStringArray(parsed.precompiledReferences),
    optionalUnityReferences: normalizeStringArray(parsed.optionalUnityReferences),
    overrideReferences: Boolean(parsed.overrideReferences),
    autoReferenced: parsed.autoReferenced !== false,
    noEngineReferences: Boolean(parsed.noEngineReferences),
    allowUnsafeCode: Boolean(parsed.allowUnsafeCode),
    packageName: contextInfo.packageName || null,
    packageDisplayName: contextInfo.packageDisplayName || (contextInfo.isProjectAsset ? 'Assets' : null),
    packageVersion: contextInfo.packageVersion || '',
    isProjectAsset: Boolean(contextInfo.isProjectAsset),
    isReadOnly: Boolean(contextInfo.isReadOnly)
  };
  record.kind = classifyAssemblyKind(record);
  return record;
}

function buildAssemblyRecordFromIndexEntry(entry, pkgMap) {
  if (!entry || !entry.path) return null;
  const normPath = normalizeFsPath(entry.path);
  const pkg = entry.packageName && pkgMap ? pkgMap.get(entry.packageName) : null;
  const fileName = entry.fileName || path.basename(normPath, path.extname(normPath));
  const rawName =
    typeof entry.rawName === 'string' && entry.rawName.trim()
      ? entry.rawName.trim()
      : typeof entry.name === 'string' && entry.name.trim()
        ? entry.name.trim()
        : null;
  const name = rawName || fileName;

  const record = {
    name,
    rawName,
    fileName,
    guid: typeof entry.guid === 'string' && entry.guid.length === 32 ? entry.guid.toLowerCase() : null,
    fsPath: normPath,
    dirPath: path.dirname(normPath),
    rootNamespace: typeof entry.rootNamespace === 'string' ? entry.rootNamespace.trim() : '',
    references: normalizeStringArray(entry.references),
    includePlatforms: normalizeStringArray(entry.includePlatforms),
    excludePlatforms: normalizeStringArray(entry.excludePlatforms),
    defineConstraints: normalizeStringArray(entry.defineConstraints),
    precompiledReferences: normalizeStringArray(entry.precompiledReferences),
    optionalUnityReferences: [],
    overrideReferences: Boolean(entry.overrideReferences),
    autoReferenced: entry.autoReferenced !== false,
    noEngineReferences: Boolean(entry.noEngineReferences),
    allowUnsafeCode: false,
    packageName: entry.packageName || null,
    packageDisplayName:
      entry.packageDisplayName ||
      (pkg && pkg.displayName) ||
      (entry.isProjectAsset ? 'Assets' : entry.packageName || null),
    packageVersion: (pkg && pkg.version) || '',
    isProjectAsset: Boolean(entry.isProjectAsset),
    isReadOnly: Boolean(entry.isReadOnly)
  };
  record.kind = classifyAssemblyKind(record);
  return record;
}

class AsmdefIndex {
  constructor() {
    this._projectRoot = null;
    this._packagesByName = new Map();
    /** @type {Map<string, any>} */
    this._byPathKey = new Map();
    /** @type {Map<string, any>} */
    this._byGuid = new Map();
    /** @type {Map<string, any[]>} */
    this._byNameLower = new Map();
    /** @type {Map<string, any>} */
    this._byDirKey = new Map();
    /** @type {Map<string, { fsPath: string, dirPath: string, reference: string, packageName: string | null, isProjectAsset: boolean, isReadOnly: boolean }>} */
    this._asmrefByDirKey = new Map();
    this._listeners = new Set();
  }

  onDidChange(listener) {
    this._listeners.add(listener);
    return {
      dispose: () => {
        this._listeners.delete(listener);
      }
    };
  }

  _emitChange() {
    for (const fn of this._listeners) {
      try {
        fn();
      } catch {
        // Ignore listener error
      }
    }
  }

  getProjectRoot() {
    return this._projectRoot;
  }

  getPackagesMap() {
    return this._packagesByName;
  }

  /**
   * Rebuild the assembly & GUID index from Unity project root + UPM index data.
   * Writable roots (`Assets/` + editable UPM packages) are always scanned live from disk so unsynced
   * files reflect immediately; read-only UPM packages use pre-indexed entries when available.
   * @param {string | null} projectRoot
   * @param {any | null} upmIndexData
   */
  rebuild(projectRoot, upmIndexData) {
    this._byPathKey.clear();
    this._byGuid.clear();
    this._byNameLower.clear();
    this._byDirKey.clear();
    this._asmrefByDirKey.clear();
    this._packagesByName.clear();

    if (!projectRoot) {
      this._projectRoot = null;
      this._emitChange();
      return;
    }

    const normRoot = normalizeFsPath(projectRoot);
    this._projectRoot = normRoot;

    const packages = (upmIndexData && Array.isArray(upmIndexData.packages)) ? upmIndexData.packages : [];
    for (const pkg of packages) {
      if (pkg && pkg.name) {
        this._packagesByName.set(pkg.name, pkg);
      }
    }

    // Collect any pre-indexed GUIDs from Unity's upm-packages.json (helpful when AssetDatabase knows a GUID without .meta)
    const unityGuidByPathKey = new Map();
    if (upmIndexData && Array.isArray(upmIndexData.assemblies)) {
      for (const entry of upmIndexData.assemblies) {
        if (entry && entry.path && entry.guid) {
          unityGuidByPathKey.set(toPathKey(entry.path), String(entry.guid).toLowerCase());
        }
      }
    }

    // 1. Live-scan Assets/
    const assetsDir = path.join(normRoot, 'Assets');
    if (fs.existsSync(assetsDir)) {
      const { asmdefs, asmrefs } = scanActiveAssemblyFiles(assetsDir);
      for (const asmPath of asmdefs) {
        const rec = buildAssemblyRecordFromDisk(asmPath, {
          isProjectAsset: true,
          isReadOnly: false,
          packageName: null,
          packageDisplayName: 'Assets',
          packageVersion: '',
          fallbackGuid: unityGuidByPathKey.get(toPathKey(asmPath)) || null
        });
        if (rec) this._insertRecord(rec);
      }
      for (const refPath of asmrefs) {
        this._insertAsmrefFromDisk(refPath, {
          isProjectAsset: true,
          isReadOnly: false,
          packageName: null
        });
      }
    }

    // 2. Scan UPM packages (live disk scan for editable packages; Unity index or disk fallback for read-only packages)
    for (const pkg of packages) {
      if (!pkg || pkg.isModule || !pkg.resolvedPath) continue;

      if (!pkg.isReadOnly && fs.existsSync(pkg.resolvedPath)) {
        const { asmdefs, asmrefs } = scanActiveAssemblyFiles(pkg.resolvedPath);
        for (const asmPath of asmdefs) {
          const rec = buildAssemblyRecordFromDisk(asmPath, {
            isProjectAsset: false,
            isReadOnly: false,
            packageName: pkg.name,
            packageDisplayName: pkg.displayName || pkg.name,
            packageVersion: pkg.version || '',
            fallbackGuid: unityGuidByPathKey.get(toPathKey(asmPath)) || null
          });
          if (rec) this._insertRecord(rec);
        }
        for (const refPath of asmrefs) {
          this._insertAsmrefFromDisk(refPath, {
            isProjectAsset: false,
            isReadOnly: false,
            packageName: pkg.name
          });
        }
      } else if (Array.isArray(pkg.assemblies) && pkg.assemblies.length > 0) {
        for (const entry of pkg.assemblies) {
          const rec = buildAssemblyRecordFromIndexEntry(entry, this._packagesByName);
          if (rec) this._insertRecord(rec);
        }
      } else if (fs.existsSync(pkg.resolvedPath)) {
        const { asmdefs } = scanActiveAssemblyFiles(pkg.resolvedPath);
        for (const asmPath of asmdefs) {
          const rec = buildAssemblyRecordFromDisk(asmPath, {
            isProjectAsset: false,
            isReadOnly: true,
            packageName: pkg.name,
            packageDisplayName: pkg.displayName || pkg.name,
            packageVersion: pkg.version || '',
            fallbackGuid: unityGuidByPathKey.get(toPathKey(asmPath)) || null
          });
          if (rec) this._insertRecord(rec);
        }
      }
    }

    this._emitChange();
  }

  _insertRecord(record) {
    const pKey = toPathKey(record.fsPath);
    this._byPathKey.set(pKey, record);
    this._byDirKey.set(toPathKey(record.dirPath), record);
    if (record.guid) {
      this._byGuid.set(record.guid.toLowerCase(), record);
    }
    const nameKey = record.name.toLowerCase();
    const list = this._byNameLower.get(nameKey) || [];
    list.push(record);
    this._byNameLower.set(nameKey, list);
  }

  _insertAsmrefFromDisk(asmrefPath, ctx) {
    const normPath = normalizeFsPath(asmrefPath);
    const parsed = readJsonSafe(normPath);
    if (!parsed || typeof parsed.reference !== 'string') return;
    const dirPath = path.dirname(normPath);
    this._asmrefByDirKey.set(toPathKey(dirPath), {
      fsPath: normPath,
      dirPath,
      reference: parsed.reference.trim(),
      packageName: ctx.packageName || null,
      isProjectAsset: Boolean(ctx.isProjectAsset),
      isReadOnly: Boolean(ctx.isReadOnly)
    });
  }

  /**
   * Return all indexed assemblies sorted: Assets first, then Editable UPM, then Read-Only UPM, alphabetical by name.
   */
  getAllAssemblies() {
    const list = Array.from(this._byPathKey.values());
    list.sort((a, b) => {
      const rank = (x) => (x.isProjectAsset ? 0 : !x.isReadOnly ? 1 : 2);
      const ra = rank(a);
      const rb = rank(b);
      if (ra !== rb) return ra - rb;
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });
    return list;
  }

  getAllAsmrefs() {
    return Array.from(this._asmrefByDirKey.values());
  }

  getAssemblyByPath(fsPath) {
    if (!fsPath) return null;
    return this._byPathKey.get(toPathKey(fsPath)) || null;
  }

  getDirectAssemblyInDir(dirPath) {
    if (!dirPath) return null;
    return this._byDirKey.get(toPathKey(dirPath)) || null;
  }

  getDirectAsmrefInDir(dirPath) {
    if (!dirPath) return null;
    return this._asmrefByDirKey.get(toPathKey(dirPath)) || null;
  }

  getAssemblyByGuid(guid) {
    if (!guid) return null;
    return this._byGuid.get(String(guid).toLowerCase()) || null;
  }

  getAssembliesByName(name) {
    if (!name) return [];
    return this._byNameLower.get(String(name).toLowerCase()) || [];
  }

  getPrimaryAssemblyByName(name) {
    const matches = this.getAssembliesByName(name);
    if (matches.length === 0) return null;
    if (matches.length === 1) return matches[0];
    // Prefer project asset > editable package > read-only package
    return (
      matches.find((m) => m.isProjectAsset) ||
      matches.find((m) => !m.isReadOnly) ||
      matches[0]
    );
  }

  getAssembliesInPackage(packageName) {
    if (!packageName) return [];
    return this.getAllAssemblies().filter((a) => a.packageName === packageName);
  }

  getProjectAssemblies() {
    return this.getAllAssemblies().filter((a) => a.isProjectAsset);
  }

  /**
   * Resolve an .asmdef / .asmref reference string ("GUID:<32hex>" or "<AssemblyName>").
   */
  resolveReference(rawRef) {
    const tok = parseReferenceToken(rawRef);
    if (!tok.raw) {
      return { ...tok, target: null, knownFallback: null };
    }

    if (tok.isGuid) {
      const target = this.getAssemblyByGuid(tok.guid);
      const knownFallback = !target ? KNOWN_UNITY_GUIDS.get(tok.guid) || null : null;
      return {
        ...tok,
        name: (target && target.name) || (knownFallback && knownFallback.name) || null,
        target,
        knownFallback
      };
    }

    const target = this.getPrimaryAssemblyByName(tok.name);
    const knownFallback =
      !target && tok.name
        ? KNOWN_UNITY_ASSEMBLIES.get(tok.name.toLowerCase()) || null
        : null;
    return {
      ...tok,
      guid: (target && target.guid) || (knownFallback && knownFallback.guid) || null,
      target,
      knownFallback
    };
  }

  /**
   * Locate the owning UPM package or project Assets root for any filesystem path.
   * @param {string} targetPath
   * @returns {{ scopeRoot: string, isAssets: boolean, pkg: any | null } | null}
   */
  findOwningScope(targetPath) {
    if (!targetPath) return null;
    const norm = normalizeFsPath(targetPath);

    // Check registered UPM packages first (supports Embedded packages under Packages/<pkg> and external Local packages)
    let bestPkg = null;
    let bestLen = -1;
    for (const pkg of this._packagesByName.values()) {
      if (pkg && pkg.resolvedPath && isPathInside(norm, pkg.resolvedPath)) {
        if (pkg.resolvedPath.length > bestLen) {
          bestPkg = pkg;
          bestLen = pkg.resolvedPath.length;
        }
      }
    }
    if (bestPkg) {
      return {
        scopeRoot: bestPkg.resolvedPath,
        isAssets: false,
        pkg: bestPkg
      };
    }

    if (this._projectRoot) {
      const assetsDir = path.join(this._projectRoot, 'Assets');
      if (isPathInside(norm, assetsDir)) {
        return {
          scopeRoot: assetsDir,
          isAssets: true,
          pkg: null
        };
      }
    }

    return null;
  }

  /**
   * Walk upward from `targetDirOrFile` within its owning package or `Assets/` root to find
   * the governing `.asmdef` (automatically following `.asmref` indirection!).
   */
  findGoverningAssembly(targetDirOrFile) {
    if (!targetDirOrFile) return null;
    const norm = normalizeFsPath(targetDirOrFile);
    let current = norm;
    try {
      if (fs.existsSync(norm) && fs.statSync(norm).isFile()) {
        current = path.dirname(norm);
      }
    } catch {
      // Treat non-existent path as directory if no extension, else dirname
      if (path.extname(norm)) {
        current = path.dirname(norm);
      }
    }

    const scope = this.findOwningScope(current);
    const boundaryRoot = scope ? scope.scopeRoot : this._projectRoot;

    while (current) {
      const dirKey = toPathKey(current);
      if (this._byDirKey.has(dirKey)) {
        return {
          assembly: this._byDirKey.get(dirKey),
          asmdefDir: current,
          viaAsmref: null
        };
      }
      if (this._asmrefByDirKey.has(dirKey)) {
        const asmref = this._asmrefByDirKey.get(dirKey);
        const resolved = this.resolveReference(asmref.reference);
        return {
          assembly: resolved.target || null,
          asmdefDir: current,
          viaAsmref: asmref
        };
      }

      if (boundaryRoot && pathsEqual(current, boundaryRoot)) {
        break;
      }
      const parent = path.dirname(current);
      if (parent === current) break;
      if (boundaryRoot && !isPathInside(parent, boundaryRoot)) break;
      current = parent;
    }

    return null;
  }

  /**
   * Detect whether existing .asmdef files in the target package/project prefer `"GUID:..."` or readable names.
   * Defaults to `'name'` when no references exist or on ties.
   * @param {string | null} targetPath
   * @param {'auto' | 'name' | 'guid'} configuredMode
   * @returns {'name' | 'guid'}
   */
  detectPreferredReferenceStyle(targetPath, configuredMode = 'auto') {
    if (configuredMode === 'guid') return 'guid';
    if (configuredMode === 'name') return 'name';

    const countRefs = (assemblies) => {
      let guidCount = 0;
      let nameCount = 0;
      for (const asm of assemblies) {
        for (const ref of asm.references || []) {
          if (parseReferenceToken(ref).isGuid) guidCount++;
          else if (String(ref).trim()) nameCount++;
        }
      }
      return { guidCount, nameCount };
    };

    const scope = targetPath ? this.findOwningScope(targetPath) : null;
    if (scope) {
      const scopedAssemblies = scope.isAssets
        ? this.getProjectAssemblies()
        : this.getAssembliesInPackage(scope.pkg.name);
      const { guidCount, nameCount } = countRefs(scopedAssemblies);
      if (guidCount + nameCount > 0) {
        return guidCount > nameCount ? 'guid' : 'name';
      }
    }

    // Fallback to all writable assemblies across the workspace
    const writableAssemblies = this.getAllAssemblies().filter((a) => !a.isReadOnly);
    const { guidCount, nameCount } = countRefs(writableAssemblies);
    return guidCount > nameCount ? 'guid' : 'name';
  }

  /**
   * Detect reference style used inside a single .asmdef's existing `references` array,
   * falling back to scope/workspace preference.
   */
  detectFileReferenceStyle(existingRefs, fsPath, configuredMode = 'auto') {
    if (configuredMode === 'guid') return 'guid';
    if (configuredMode === 'name') return 'name';

    if (Array.isArray(existingRefs) && existingRefs.length > 0) {
      let guidCount = 0;
      let nameCount = 0;
      for (const r of existingRefs) {
        if (parseReferenceToken(r).isGuid) guidCount++;
        else if (String(r).trim()) nameCount++;
      }
      if (guidCount + nameCount > 0) {
        return guidCount > nameCount ? 'guid' : 'name';
      }
    }
    return this.detectPreferredReferenceStyle(fsPath, configuredMode);
  }

  /**
   * Format a reference string to `targetAsm` in the requested style ('name' or 'guid').
   * Falls back to `targetAsm.name` if GUID is not yet generated by Unity.
   */
  formatReference(targetAsm, style = 'name') {
    if (!targetAsm) return '';
    if (typeof targetAsm === 'string') return targetAsm;
    if (style === 'guid' && targetAsm.guid) {
      return `GUID:${targetAsm.guid}`;
    }
    return targetAsm.name;
  }
}

module.exports = {
  GUID_REF_REGEX,
  KNOWN_UNITY_ASSEMBLIES,
  KNOWN_UNITY_GUIDS,
  readGuidFromMetaFile,
  parseReferenceToken,
  classifyAssemblyKind,
  scanActiveAssemblyFiles,
  buildAssemblyRecordFromDisk,
  AsmdefIndex
};
