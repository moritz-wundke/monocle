const EventEmitter = require('events');
const fs = require('fs');
const path = require('path');
const { Worker } = require('worker_threads');
const { normalizeFsPath, toPathKey, isPathInside } = require('../upmIndexLoader');
const { readGuidFromMetaFile } = require('../asmdef/asmdefIndex');
const { parseUnityYamlFile } = require('./yamlParser');

const YAML_ASSET_EXTENSIONS = new Set([
  '.unity',
  '.prefab',
  '.asset',
  '.controller',
  '.overridecontroller'
]);

function isYamlAssetPath(fsPath) {
  if (!fsPath) return false;
  return YAML_ASSET_EXTENSIONS.has(path.extname(fsPath).toLowerCase());
}

/**
 * Check `ProjectSettings/EditorSettings.asset` for `m_SerializationMode` (2 = Force Text, 1 = Mixed, 0 = Force Binary).
 */
function readSerializationMode(projectRoot) {
  if (!projectRoot) return 2;
  try {
    const p = path.join(projectRoot, 'ProjectSettings', 'EditorSettings.asset');
    if (!fs.existsSync(p)) return 2;
    const raw = fs.readFileSync(p, 'utf8');
    const m = /^\s*m_SerializationMode:\s*(\d+)/m.exec(raw);
    return m ? Number(m[1]) : 2;
  } catch {
    return 2;
  }
}

function enumerateYamlAssetFiles(rootDir) {
  const files = [];
  if (!rootDir || !fs.existsSync(rootDir)) return files;

  const stack = [normalizeFsPath(rootDir)];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      const name = entry.name;
      if (!name || name.startsWith('.') || name.endsWith('~')) continue;
      const fullPath = path.join(current, name);
      if (entry.isDirectory()) {
        const low = name.toLowerCase();
        if (low === 'node_modules' || low === 'obj' || low === 'bin' || low === 'library' || low === 'temp') {
          continue;
        }
        stack.push(fullPath);
      } else if (entry.isFile() && isYamlAssetPath(name)) {
        files.push(normalizeFsPath(fullPath));
      }
    }
  }
  return files;
}

/**
 * Background indexer mapping Unity C# script GUIDs and `UnityEvent` callback names to every
 * `.unity` scene, `.prefab`, `.asset` ScriptableObject, and `.controller` referencing them.
 */
class YamlUsageIndex extends EventEmitter {
  constructor() {
    super();
    this._projectRoot = null;
    this._packagesByName = new Map();
    this._serializationMode = 2;
    this._isIndexing = false;

    /** @type {Map<string, { fsPath: string, unityAssetPath: string, signature: string, scriptUsages: any[], eventUsages: any[] }>} */
    this._fileEntriesByKey = new Map();
    /** @type {Map<string, Array<any>>} guid -> usage records */
    this._usagesByGuid = new Map();
    /** @type {Map<string, Array<any>>} methodNameLower -> event usage records */
    this._eventsByMethodLower = new Map();

    this._activeWorker = null;
    this._disposed = false;
  }

  isReady() {
    return Boolean(this._projectRoot) && !this._isIndexing;
  }

  getSerializationMode() {
    return this._serializationMode;
  }

  /**
   * Read the 32-hex GUID from `<scriptFsPath>.meta`.
   */
  getScriptGuid(scriptFsPath) {
    if (!scriptFsPath) return null;
    return readGuidFromMetaFile(`${normalizeFsPath(scriptFsPath)}.meta`);
  }

  /**
   * Return all Scene / Prefab / ScriptableObject / Animator usages of a script `guid`.
   */
  getScriptUsagesByGuid(guid) {
    if (!guid) return [];
    return this._usagesByGuid.get(String(guid).toLowerCase()) || [];
  }

  /**
   * Return all `UnityEvent` persistent callback usages matching `methodName` on `fullTypeName` / `simpleTypeName`.
   */
  getUnityEventUsages(fullTypeName, simpleTypeName, methodName) {
    if (!methodName) return [];
    const candidates = this._eventsByMethodLower.get(String(methodName).toLowerCase()) || [];
    if (candidates.length === 0) return [];

    const fullLower = fullTypeName ? String(fullTypeName).toLowerCase() : '';
    const simpleLower = simpleTypeName ? String(simpleTypeName).toLowerCase() : '';

    return candidates.filter((ev) => {
      if (!ev.targetFullType) {
        // Older Unity serializations without m_TargetAssemblyTypeName: match by method name
        return true;
      }
      if (fullLower && ev.targetFullType.toLowerCase() === fullLower) return true;
      if (simpleLower && ev.targetSimpleType.toLowerCase() === simpleLower) return true;
      return false;
    });
  }

  _computeUnityAssetPath(fsPath) {
    if (!this._projectRoot) return path.basename(fsPath);
    const assetsDir = path.join(this._projectRoot, 'Assets');
    if (isPathInside(fsPath, assetsDir)) {
      return path.relative(this._projectRoot, fsPath).replace(/\\/g, '/');
    }
    for (const pkg of this._packagesByName.values()) {
      if (pkg && pkg.resolvedPath && isPathInside(fsPath, pkg.resolvedPath)) {
        const rel = path.relative(pkg.resolvedPath, fsPath).replace(/\\/g, '/');
        return rel ? `Packages/${pkg.name}/${rel}` : `Packages/${pkg.name}`;
      }
    }
    return path.relative(this._projectRoot, fsPath).replace(/\\/g, '/');
  }

  /**
   * Rebuild or incrementally refresh the YAML index across `Assets/` and editable UPM packages.
   * Uses `worker_threads` for uncached files when `useWorker` is true (default).
   */
  async rebuild(projectRoot, packagesMap, { useWorker = true } = {}) {
    this._terminateWorker();

    if (!projectRoot || this._disposed) {
      this._projectRoot = null;
      this._fileEntriesByKey.clear();
      this._usagesByGuid.clear();
      this._eventsByMethodLower.clear();
      this.emit('didChange');
      return;
    }

    const normRoot = normalizeFsPath(projectRoot);
    if (this._projectRoot !== normRoot) {
      this._fileEntriesByKey.clear();
    }
    this._projectRoot = normRoot;
    this._packagesByName = packagesMap || new Map();
    this._serializationMode = readSerializationMode(normRoot);

    const allCandidateFiles = [];
    const assetsDir = path.join(normRoot, 'Assets');
    allCandidateFiles.push(...enumerateYamlAssetFiles(assetsDir));

    for (const pkg of this._packagesByName.values()) {
      if (pkg && !pkg.isReadOnly && pkg.resolvedPath) {
        allCandidateFiles.push(...enumerateYamlAssetFiles(pkg.resolvedPath));
      }
    }

    const activeKeys = new Set();
    const filesToParse = [];

    for (const file of allCandidateFiles) {
      const key = toPathKey(file);
      activeKeys.add(key);

      let sig = '';
      try {
        const st = fs.statSync(file);
        sig = `${Math.trunc(st.mtimeMs)}:${st.size}`;
      } catch {
        continue;
      }

      const cached = this._fileEntriesByKey.get(key);
      if (!cached || cached.signature !== sig) {
        filesToParse.push(file);
      }
    }

    // Prune deleted YAML assets
    for (const existingKey of Array.from(this._fileEntriesByKey.keys())) {
      if (!activeKeys.has(existingKey)) {
        this._fileEntriesByKey.delete(existingKey);
      }
    }

    if (filesToParse.length > 0) {
      this._isIndexing = true;
      try {
        const parsedResults = useWorker && filesToParse.length >= 4
          ? await this._parseInWorker(filesToParse)
          : filesToParse.map((f) => parseUnityYamlFile(f)).filter(Boolean);

        if (this._disposed || this._projectRoot !== normRoot) return;

        for (const res of parsedResults) {
          this._storeFileResult(res);
        }
      } finally {
        this._isIndexing = false;
      }
    }

    this._reindexMaps();
    this.emit('didChange');
  }

  _parseInWorker(files) {
    return new Promise((resolve) => {
      const workerScript = path.join(__dirname, 'yamlParserWorker.js');
      let settled = false;

      const fallbackSync = () => {
        if (settled) return;
        settled = true;
        resolve(files.map((f) => parseUnityYamlFile(f)).filter(Boolean));
      };

      try {
        const worker = new Worker(workerScript, {
          workerData: { files }
        });
        this._activeWorker = worker;

        worker.once('message', (msg) => {
          if (this._activeWorker === worker) this._activeWorker = null;
          if (!settled) {
            settled = true;
            resolve(Array.isArray(msg && msg.results) ? msg.results : []);
          }
        });

        worker.once('error', () => {
          if (this._activeWorker === worker) this._activeWorker = null;
          fallbackSync();
        });

        worker.once('exit', (code) => {
          if (this._activeWorker === worker) this._activeWorker = null;
          if (!settled && code !== 0) {
            fallbackSync();
          }
        });
      } catch {
        fallbackSync();
      }
    });
  }

  _storeFileResult(parsedFile) {
    if (!parsedFile || !parsedFile.fsPath) return;
    const norm = normalizeFsPath(parsedFile.fsPath);
    const key = toPathKey(norm);
    this._fileEntriesByKey.set(key, {
      fsPath: norm,
      unityAssetPath: this._computeUnityAssetPath(norm),
      signature: parsedFile.signature,
      scriptUsages: parsedFile.scriptUsages || [],
      eventUsages: parsedFile.eventUsages || []
    });
  }

  _isScopedEditableYamlPath(normPath) {
    if (!this._projectRoot || !normPath) return false;
    const libDir = path.join(this._projectRoot, 'Library');
    if (isPathInside(normPath, libDir)) return false;

    const assetsDir = path.join(this._projectRoot, 'Assets');
    if (isPathInside(normPath, assetsDir)) return true;

    for (const pkg of this._packagesByName.values()) {
      if (pkg && !pkg.isReadOnly && pkg.resolvedPath && isPathInside(normPath, pkg.resolvedPath)) {
        return true;
      }
    }
    return false;
  }

  refreshSingleFile(fsPath) {
    if (!fsPath || !isYamlAssetPath(fsPath)) return;
    const norm = normalizeFsPath(fsPath);
    if (!fs.existsSync(norm)) {
      this.removeSingleFile(norm);
      return;
    }
    if (!this._isScopedEditableYamlPath(norm)) {
      return;
    }
    const parsed = parseUnityYamlFile(norm);
    if (parsed) {
      this._storeFileResult(parsed);
    } else {
      this._fileEntriesByKey.delete(toPathKey(norm));
    }
    this._reindexMaps();
    this.emit('didChange');
  }

  removeSingleFile(fsPath) {
    if (!fsPath) return;
    const key = toPathKey(fsPath);
    if (this._fileEntriesByKey.delete(key)) {
      this._reindexMaps();
      this.emit('didChange');
    }
  }

  _reindexMaps() {
    this._usagesByGuid.clear();
    this._eventsByMethodLower.clear();

    for (const fileEntry of this._fileEntriesByKey.values()) {
      for (const su of fileEntry.scriptUsages) {
        const list = this._usagesByGuid.get(su.guid) || [];
        list.push({
          assetFsPath: fileEntry.fsPath,
          assetUnityPath: fileEntry.unityAssetPath,
          assetKind: su.assetKind,
          hierarchyPath: su.hierarchyPath,
          line: su.line
        });
        this._usagesByGuid.set(su.guid, list);
      }

      for (const ev of fileEntry.eventUsages) {
        const mKey = ev.methodName.toLowerCase();
        const list = this._eventsByMethodLower.get(mKey) || [];
        list.push({
          assetFsPath: fileEntry.fsPath,
          assetUnityPath: fileEntry.unityAssetPath,
          assetKind: ev.assetKind,
          hierarchyPath: ev.hierarchyPath,
          line: ev.line,
          targetFullType: ev.targetFullType,
          targetSimpleType: ev.targetSimpleType,
          methodName: ev.methodName
        });
        this._eventsByMethodLower.set(mKey, list);
      }
    }
  }

  _terminateWorker() {
    if (this._activeWorker) {
      try {
        this._activeWorker.terminate();
      } catch {
        // Ignore
      }
      this._activeWorker = null;
    }
  }

  dispose() {
    this._disposed = true;
    this._terminateWorker();
    this.removeAllListeners();
  }
}

module.exports = {
  YAML_ASSET_EXTENSIONS,
  isYamlAssetPath,
  readSerializationMode,
  enumerateYamlAssetFiles,
  YamlUsageIndex
};
