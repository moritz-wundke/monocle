'use strict';

const fs = require('fs');
const path = require('path');
const { URL, pathToFileURL } = require('url');
const {
  readJsonSafe,
  normalizeFsPath,
  isPathInside,
  locateUnityProjectRoot,
  loadUpmIndex
} = require('../upmIndexLoader');
const { planCompanionMetaRenames } = require('../metaGuard');
const { AsmdefIndex, parseReferenceToken } = require('../asmdef/asmdefIndex');
const {
  DIAGNOSTIC_CODES,
  analyzeAsmdefDocument,
  analyzeAsmrefDocument
} = require('../asmdef/asmdefAnalyzer');
const {
  parseJsonAst,
  findProperty,
  findNodeAtOffset,
  detectEol
} = require('../asmdef/jsonAst');
const {
  parseCSharpUnityDocument,
  findEnclosingClassAtLine,
  findSerializedFieldAtLine,
  planFormerlySerializedAsEdits
} = require('../csharp/csharpAnalyzer');
const {
  getUnityMessagesForRole,
  isKnownUnityEventMethod,
  formatUnityMessageStubs
} = require('../csharp/unityMessages');
const { detectMagicStringAtColumn } = require('../csharp/magicStringsProvider');
const { ProjectSettingsCache } = require('../csharp/projectSettingsParser');
const {
  COMMON_UNITY_TYPES,
  resolveUnityDocumentationUrl
} = require('../csharp/unityDocsProvider');
const { YamlUsageIndex } = require('../yaml/yamlUsageIndex');
const { parseCSharpTestFile } = require('../testing/testSourceLocator');
const {
  resolveTargetUnityProjectRoot,
  resolveTargetedTestFilter,
  MonocleMcpRuntime
} = require('../agent/mcpTools');

const SERVER_NAME = 'monocle-unity-lsp';
const SERVER_VERSION = '0.9.0';

const COMMAND_RUN_TESTS = 'monocle.runUnityTests';
const COMMAND_PING_ASSET = 'monocle.pingUnityAsset';
const COMMAND_REFRESH_UNITY = 'monocle.refreshUnity';

function fileUriToFsPath(uri) {
  if (!uri || typeof uri !== 'string') return '';
  if (!uri.startsWith('file://')) return normalizeFsPath(uri);
  try {
    const parsed = new URL(uri);
    let pathname = decodeURIComponent(parsed.pathname || '');
    // Windows file:///C:/... pathname begins with '/C:/'
    if (/^\/[A-Za-z]:\//.test(pathname)) {
      pathname = pathname.slice(1);
    }
    return normalizeFsPath(pathname);
  } catch {
    return '';
  }
}

function fsPathToFileUri(fsPath) {
  try {
    return pathToFileURL(fsPath).toString();
  } catch {
    return `file://${fsPath}`;
  }
}

function resolveCanonicalPath(fsPath) {
  if (!fsPath) return '';
  try {
    if (fs.existsSync(fsPath)) {
      return normalizeFsPath(fs.realpathSync(fsPath));
    }
  } catch {
    // Fall through
  }
  return normalizeFsPath(fsPath);
}

function lineColToOffset(text, line, character) {
  const lines = String(text || '').split(/\r?\n/);
  const clampedLine = Math.max(0, Math.min(lines.length - 1, line));
  const rawSrc = String(text || '');
  let offset = 0;
  let currentLine = 0;
  while (currentLine < clampedLine && offset < rawSrc.length) {
    const nl = rawSrc.indexOf('\n', offset);
    if (nl < 0) {
      offset = rawSrc.length;
      break;
    }
    offset = nl + 1;
    currentLine++;
  }
  const lineStr = lines[clampedLine] || '';
  return offset + Math.max(0, Math.min(lineStr.length, character));
}

function makeRange(startLine, startChar, endLine, endChar) {
  return {
    start: { line: Math.max(0, startLine), character: Math.max(0, startChar) },
    end: { line: Math.max(0, endLine), character: Math.max(0, endChar) }
  };
}

function astNodeToLspRange(node) {
  if (!node) return makeRange(0, 0, 0, 0);
  return makeRange(
    node.startLine || 0,
    node.startChar || 0,
    node.endLine || 0,
    node.endChar || 0
  );
}

function getWordAtPosition(lineText, character) {
  if (!lineText) return null;
  const idx = Math.max(0, Math.min(lineText.length - 1, character));
  const isIdent = (ch) => /[A-Za-z0-9_]/.test(ch || '');
  let start = idx;
  let end = idx;
  if (!isIdent(lineText[idx]) && idx > 0 && isIdent(lineText[idx - 1])) {
    start = idx - 1;
    end = idx - 1;
  }
  if (!isIdent(lineText[start])) return null;
  while (start > 0 && isIdent(lineText[start - 1])) start--;
  while (end < lineText.length && isIdent(lineText[end])) end++;
  const word = lineText.slice(start, end);
  if (!word || /^\d/.test(word)) return null;
  return { word, startChar: start, endChar: end };
}

class MonocleLanguageServer {
  /**
   * @param {{
   *   projectRoot?: string | null,
   *   sendNotification?: (method: string, params: any) => void,
   *   mcpRuntime?: MonocleMcpRuntime | null
   * }} [options]
   */
  constructor(options = {}) {
    this._explicitProjectRoot = options.projectRoot || null;
    this._projectRoot = options.projectRoot
      ? resolveCanonicalPath(options.projectRoot)
      : null;
    this._sendNotification =
      typeof options.sendNotification === 'function'
        ? options.sendNotification
        : () => {};

    /** @type {Map<string, { uri: string, fsPath: string, canonicalPath: string, languageId: string, text: string }>} */
    this._documents = new Map();
    this._asmdefIndex = new AsmdefIndex();
    this._yamlIndex = new YamlUsageIndex();
    this._settingsCache = new ProjectSettingsCache();
    this._upmIndex = null;
    this._packagesMap = new Map();
    this._indexesLoadedAt = 0;
    this._yamlBuilt = false;
    this._yamlBuilding = false;
    this._refreshDebounceTimer = null;
    this._ownMcpRuntime = !options.mcpRuntime;
    this._mcpRuntime = options.mcpRuntime || null;
    this._disposed = false;
  }

  getProjectRoot() {
    return this._projectRoot;
  }

  _resolveWorkspaceUnityRoot(initParams = {}) {
    if (this._explicitProjectRoot) {
      return resolveTargetUnityProjectRoot(this._explicitProjectRoot, __dirname);
    }

    const initOpts = initParams.initializationOptions || {};
    if (
      typeof initOpts.unityProjectRoot === 'string' &&
      initOpts.unityProjectRoot.trim()
    ) {
      const candidate = resolveTargetUnityProjectRoot(
        initOpts.unityProjectRoot.trim(),
        __dirname
      );
      if (candidate) return candidate;
    }

    const folderCandidates = [];
    if (Array.isArray(initParams.workspaceFolders)) {
      for (const wf of initParams.workspaceFolders) {
        if (wf && wf.uri) folderCandidates.push(fileUriToFsPath(wf.uri));
      }
    }
    if (initParams.rootUri) {
      folderCandidates.push(fileUriToFsPath(initParams.rootUri));
    } else if (initParams.rootPath) {
      folderCandidates.push(normalizeFsPath(initParams.rootPath));
    }

    for (const dir of folderCandidates) {
      if (!dir) continue;
      const direct = locateUnityProjectRoot([dir]);
      if (direct) return direct;

      // Check `.zed/monocle-project.json` pointer inside Monocle's external `UPM Packages` Zed hub
      const hubMarker = readJsonSafe(path.join(dir, '.zed', 'monocle-project.json'));
      if (hubMarker && typeof hubMarker.projectRoot === 'string') {
        const linked = locateUnityProjectRoot([hubMarker.projectRoot]);
        if (linked) return linked;
      }
    }

    return resolveTargetUnityProjectRoot(null, __dirname);
  }

  _ensureRuntime() {
    if (!this._projectRoot) return null;
    if (!this._mcpRuntime) {
      this._mcpRuntime = new MonocleMcpRuntime({ projectRoot: this._projectRoot });
      this._ownMcpRuntime = true;
    }
    return this._mcpRuntime;
  }

  _refreshIndexesIfNeeded(force = false) {
    if (!this._projectRoot) return;
    const now = Date.now();
    if (!force && this._upmIndex && now - this._indexesLoadedAt < 2500) {
      return;
    }

    this._indexesLoadedAt = now;
    const loaded = loadUpmIndex(this._projectRoot);
    this._upmIndex = loaded || {
      projectName: path.basename(this._projectRoot),
      projectRoot: this._projectRoot,
      packages: [],
      assemblies: []
    };

    const pkgMap = new Map();
    for (const p of this._upmIndex.packages || []) {
      if (p && p.name) pkgMap.set(p.name, p);
    }
    this._packagesMap = pkgMap;
    this._asmdefIndex.rebuild(this._projectRoot, this._upmIndex, pkgMap);
  }

  async _ensureYamlIndexWarm(useWorker = true) {
    if (!this._projectRoot || this._yamlBuilding || this._disposed) return;
    this._refreshIndexesIfNeeded();
    this._yamlBuilding = true;
    try {
      await this._yamlIndex.rebuild(this._projectRoot, this._packagesMap, {
        useWorker
      });
      this._yamlBuilt = true;
    } catch {
      // Best-effort background YAML index warm
    } finally {
      this._yamlBuilding = false;
    }
  }

  _isAsmdefPath(fsPath) {
    return Boolean(fsPath && fsPath.toLowerCase().endsWith('.asmdef'));
  }

  _isAsmrefPath(fsPath) {
    return Boolean(fsPath && fsPath.toLowerCase().endsWith('.asmref'));
  }

  _isCSharpPath(fsPath, languageId) {
    if (languageId === 'csharp' || languageId === 'CSharp') return true;
    return Boolean(fsPath && fsPath.toLowerCase().endsWith('.cs'));
  }

  _isWritableTargetPath(canonicalPath) {
    if (!this._projectRoot || !canonicalPath) return false;
    const low = canonicalPath.replace(/\\/g, '/').toLowerCase();
    if (
      low.includes('/library/packagecache/') ||
      low.includes('/resources/packagemanager/builtinpackages/')
    ) {
      return false;
    }
    if (isPathInside(canonicalPath, path.join(this._projectRoot, 'Assets'))) {
      return true;
    }
    if (isPathInside(canonicalPath, path.join(this._projectRoot, 'Packages'))) {
      return true;
    }
    for (const pkg of this._packagesMap.values()) {
      if (pkg && !pkg.isReadOnly && pkg.resolvedPath && isPathInside(canonicalPath, pkg.resolvedPath)) {
        return true;
      }
    }
    return false;
  }

  _getDocumentState(uri) {
    if (this._documents.has(uri)) {
      return this._documents.get(uri);
    }
    const fsPath = fileUriToFsPath(uri);
    if (!fsPath || !fs.existsSync(fsPath)) return null;
    try {
      const text = fs.readFileSync(fsPath, 'utf8');
      return {
        uri,
        fsPath,
        canonicalPath: resolveCanonicalPath(fsPath),
        languageId: '',
        text
      };
    } catch {
      return null;
    }
  }

  _publishAssemblyDiagnostics(docState) {
    if (!docState || !this._projectRoot) return;
    const isAsmdef = this._isAsmdefPath(docState.canonicalPath);
    const isAsmref = !isAsmdef && this._isAsmrefPath(docState.canonicalPath);
    if (!isAsmdef && !isAsmref) return;

    this._refreshIndexesIfNeeded();
    const rawIssues = isAsmdef
      ? analyzeAsmdefDocument(docState.canonicalPath, docState.text, this._asmdefIndex)
      : analyzeAsmrefDocument(docState.canonicalPath, docState.text, this._asmdefIndex);

    const diagnostics = rawIssues.map((issue) => ({
      range: astNodeToLspRange(issue.rangeNode),
      severity: issue.severity === 'error' ? 1 : 2,
      code: issue.code,
      source: 'monocle-unity',
      message: issue.message,
      data: issue.data || {}
    }));

    this._sendNotification('textDocument/publishDiagnostics', {
      uri: docState.uri,
      diagnostics
    });
  }

  _scheduleBackgroundUnityRefresh() {
    if (!this._projectRoot || this._disposed) return;
    if (this._refreshDebounceTimer) clearTimeout(this._refreshDebounceTimer);
    this._refreshDebounceTimer = setTimeout(async () => {
      this._refreshDebounceTimer = null;
      const rt = this._ensureRuntime();
      if (!rt) return;
      try {
        const connected = await rt.ensureBridgeConnected(1200);
        if (connected) {
          await rt._bridge.refreshAssets(false);
        }
      } catch {
        // Ignore offline Unity Editor during background auto-refresh
      }
    }, 450);
  }

  /**
   * Handle an incoming JSON-RPC 2.0 request or notification.
   * Returns a response payload `{ jsonrpc: '2.0', id, result | error }` for requests, or `null` for notifications.
   */
  async handleMessage(msg) {
    if (!msg || typeof msg !== 'object') return null;
    const hasId = Object.prototype.hasOwnProperty.call(msg, 'id');
    const id = msg.id;
    const method = msg.method;
    const params = msg.params || {};

    if (!hasId) {
      await this._handleNotification(method, params);
      return null;
    }

    try {
      const result = await this._handleRequest(method, params);
      return {
        jsonrpc: '2.0',
        id,
        result
      };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        error: {
          code: -32603,
          message: err && err.message ? err.message : String(err)
        }
      };
    }
  }

  async _handleNotification(method, params) {
    switch (method) {
      case 'initialized': {
        if (this._projectRoot) {
          this._refreshIndexesIfNeeded(true);
          void this._ensureYamlIndexWarm(true);
        }
        return;
      }

      case 'textDocument/didOpen': {
        const td = params.textDocument || {};
        if (!td.uri) return;
        const fsPath = fileUriToFsPath(td.uri);
        const docState = {
          uri: td.uri,
          fsPath,
          canonicalPath: resolveCanonicalPath(fsPath),
          languageId: td.languageId || '',
          text: typeof td.text === 'string' ? td.text : ''
        };
        this._documents.set(td.uri, docState);
        this._publishAssemblyDiagnostics(docState);
        return;
      }

      case 'textDocument/didChange': {
        const td = params.textDocument || {};
        const changes = params.contentChanges || [];
        if (!td.uri || changes.length === 0) return;
        const existing = this._getDocumentState(td.uri);
        const latest = changes[changes.length - 1];
        const nextText =
          typeof latest.text === 'string'
            ? latest.text
            : existing
              ? existing.text
              : '';
        const fsPath = existing ? existing.fsPath : fileUriToFsPath(td.uri);
        const docState = {
          uri: td.uri,
          fsPath,
          canonicalPath: existing ? existing.canonicalPath : resolveCanonicalPath(fsPath),
          languageId: existing ? existing.languageId : '',
          text: nextText
        };
        this._documents.set(td.uri, docState);
        this._publishAssemblyDiagnostics(docState);
        return;
      }

      case 'textDocument/didSave': {
        const td = params.textDocument || {};
        if (!td.uri) return;
        const existing = this._getDocumentState(td.uri);
        if (existing && typeof params.text === 'string') {
          existing.text = params.text;
        }
        if (existing) {
          if (
            this._isAsmdefPath(existing.canonicalPath) ||
            this._isAsmrefPath(existing.canonicalPath)
          ) {
            this._refreshIndexesIfNeeded(true);
            this._publishAssemblyDiagnostics(existing);
            this._scheduleBackgroundUnityRefresh();
          } else if (
            existing.canonicalPath.endsWith('/Packages/manifest.json') ||
            existing.canonicalPath.endsWith('\\Packages\\manifest.json')
          ) {
            this._scheduleBackgroundUnityRefresh();
          }
        }
        return;
      }

      case 'textDocument/didClose': {
        const td = params.textDocument || {};
        if (td.uri) {
          this._documents.delete(td.uri);
        }
        return;
      }

      case 'workspace/didRenameFiles': {
        this._handleDidRenameFiles(params);
        return;
      }

      case 'exit': {
        this.dispose();
        return;
      }

      default:
        return;
    }
  }

  async _handleRequest(method, params) {
    switch (method) {
      case 'initialize': {
        const resolvedRoot = this._resolveWorkspaceUnityRoot(params);
        if (resolvedRoot) {
          this._projectRoot = resolveCanonicalPath(resolvedRoot);
          this._refreshIndexesIfNeeded(true);
        }

        return {
          capabilities: {
            textDocumentSync: {
              openClose: true,
              change: 1,
              save: { includeText: true }
            },
            inlayHintProvider: true,
            codeActionProvider: {
              codeActionKinds: ['quickfix', 'refactor', 'refactor.rewrite', 'source']
            },
            codeLensProvider: {
              resolveProvider: false
            },
            completionProvider: {
              triggerCharacters: ['"', '/']
            },
            hoverProvider: true,
            executeCommandProvider: {
              commands: [COMMAND_RUN_TESTS, COMMAND_PING_ASSET, COMMAND_REFRESH_UNITY]
            },
            workspace: {
              fileOperations: {
                didRename: {
                  filters: [{ pattern: { glob: '**/*' } }]
                }
              }
            }
          },
          serverInfo: {
            name: SERVER_NAME,
            version: SERVER_VERSION
          }
        };
      }

      case 'shutdown':
        return null;

      case 'textDocument/inlayHint':
        return this._provideInlayHints(params);

      case 'textDocument/codeLens':
        return this._provideCodeLenses(params);

      case 'textDocument/codeAction':
        return this._provideCodeActions(params);

      case 'textDocument/completion':
        return this._provideCompletions(params);

      case 'textDocument/hover':
        return this._provideHover(params);

      case 'workspace/executeCommand':
        return this._executeCommand(params);

      default:
        return null;
    }
  }

  // ---------------------------------------------------------------------------
  // 1. Companion `.meta` File Sync on Rename/Move
  // ---------------------------------------------------------------------------

  _handleDidRenameFiles(params) {
    if (!this._projectRoot || !Array.isArray(params.files)) return;
    this._refreshIndexesIfNeeded();

    const pairs = params.files
      .map((f) => ({
        oldPath: fileUriToFsPath(f.oldUri),
        newPath: fileUriToFsPath(f.newUri)
      }))
      .filter((p) => p.oldPath && p.newPath);

    const planned = planCompanionMetaRenames(
      pairs,
      this._projectRoot,
      this._packagesMap
    );
    if (planned.length === 0) return;

    let movedCount = 0;
    for (const op of planned) {
      try {
        if (op.deleteMetaOnly) {
          if (fs.existsSync(op.oldMetaPath)) {
            fs.unlinkSync(op.oldMetaPath);
            movedCount++;
          }
        } else if (fs.existsSync(op.oldMetaPath)) {
          fs.mkdirSync(path.dirname(op.newMetaPath), { recursive: true });
          fs.renameSync(op.oldMetaPath, op.newMetaPath);
          movedCount++;
        }
      } catch {
        // Best-effort companion .meta sync
      }
    }

    if (movedCount > 0) {
      this._scheduleBackgroundUnityRefresh();
    }
  }

  // ---------------------------------------------------------------------------
  // 2. Inlay Hints (`.asmdef` GUID names + C# YAML Asset Usages & Unity Events)
  // ---------------------------------------------------------------------------

  async _provideInlayHints(params) {
    if (!this._projectRoot) return [];
    const uri = params.textDocument && params.textDocument.uri;
    const doc = this._getDocumentState(uri);
    if (!doc) return [];

    this._refreshIndexesIfNeeded();

    if (this._isAsmdefPath(doc.canonicalPath) || this._isAsmrefPath(doc.canonicalPath)) {
      return this._provideAsmdefInlayHints(doc);
    }

    if (this._isCSharpPath(doc.canonicalPath, doc.languageId)) {
      if (!this._yamlBuilt && !this._yamlBuilding) {
        await this._ensureYamlIndexWarm(false);
      }
      return this._provideCSharpInlayHints(doc, params.range);
    }

    return [];
  }

  _provideAsmdefInlayHints(doc) {
    const { root } = parseJsonAst(doc.text);
    if (!root || root.type !== 'object') return [];

    const hints = [];
    const pushForStringNode = (node) => {
      if (!node || node.type !== 'string') return;
      const tok = parseReferenceToken(node.value);
      if (!tok.isGuid) return;

      const resolved = this._asmdefIndex.resolveReference(node.value);
      const asmName =
        (resolved && resolved.target && resolved.target.name) ||
        (resolved && resolved.knownFallback && resolved.knownFallback.name) ||
        null;
      if (!asmName) return;

      const pkgNote =
        resolved && resolved.target && resolved.target.packageName
          ? `Package: ${resolved.target.packageName}`
          : 'Project Assembly';

      hints.push({
        position: { line: node.endLine, character: node.endChar },
        label: `/* ${asmName} */`,
        paddingLeft: true,
        tooltip: `Resolved Unity assembly for ${node.value} (${pkgNote})`
      });
    };

    if (this._isAsmdefPath(doc.canonicalPath)) {
      const refsProp = findProperty(root, 'references');
      if (refsProp && refsProp.valueNode && refsProp.valueNode.type === 'array') {
        for (const el of refsProp.valueNode.elements || []) {
          pushForStringNode(el);
        }
      }
    } else {
      const refProp = findProperty(root, 'reference');
      if (refProp && refProp.valueNode) {
        pushForStringNode(refProp.valueNode);
      }
    }

    return hints;
  }

  _provideCSharpInlayHints(doc, requestedRange) {
    const parsed = parseCSharpUnityDocument(doc.text);
    if (!parsed.classes || parsed.classes.length === 0) return [];

    const minLine = requestedRange && requestedRange.start ? requestedRange.start.line : 0;
    const maxLine =
      requestedRange && requestedRange.end
        ? requestedRange.end.line
        : Number.MAX_SAFE_INTEGER;

    const hints = [];
    const scriptGuid = this._yamlIndex.getScriptGuid(doc.canonicalPath);
    const scriptUsages = scriptGuid
      ? this._yamlIndex.getScriptUsagesByGuid(scriptGuid)
      : [];

    for (const cls of parsed.classes) {
      if (
        scriptUsages.length > 0 &&
        (cls.unityRole === 'MonoBehaviour' || cls.unityRole === 'ScriptableObject') &&
        cls.declLine >= minLine &&
        cls.declLine <= maxLine
      ) {
        const preview = scriptUsages
          .slice(0, 6)
          .map((u) =>
            u.hierarchyPath
              ? `• ${u.unityAssetPath} (${u.hierarchyPath})`
              : `• ${u.unityAssetPath}`
          )
          .join('\n');
        hints.push({
          position: { line: cls.declLine, character: cls.nameEndChar },
          label: `/* ${scriptUsages.length} Unity asset usage${scriptUsages.length === 1 ? '' : 's'} */`,
          paddingLeft: true,
          tooltip: `Referenced in ${scriptUsages.length} Scene/Prefab/Asset file(s):\n${preview}`
        });
      }

      for (const m of cls.methods) {
        if (m.declLine < minLine || m.declLine > maxLine) continue;

        const isUnityCallback =
          isKnownUnityEventMethod(cls.unityRole, m.name) ||
          m.attributes.some((a) => {
            const simple = a.split('.').pop();
            return (
              simple === 'RuntimeInitializeOnLoadMethod' ||
              simple === 'InitializeOnLoadMethod'
            );
          });

        if (isUnityCallback) {
          hints.push({
            position: { line: m.declLine, character: m.nameEndChar },
            label: '/* Unity event */',
            paddingLeft: true,
            tooltip: `Invoked automatically by Unity (${cls.unityRole || 'Runtime'}).`
          });
        }

        if (m.visibility === 'public') {
          const evUsages = this._yamlIndex.getUnityEventUsages(
            cls.fullName,
            cls.name,
            m.name
          );
          if (evUsages.length > 0) {
            const evPreview = evUsages
              .slice(0, 6)
              .map((u) =>
                u.hierarchyPath
                  ? `• ${u.unityAssetPath} (${u.hierarchyPath}.${u.propertyPath || 'UnityEvent'})`
                  : `• ${u.unityAssetPath}`
              )
              .join('\n');
            hints.push({
              position: { line: m.declLine, character: m.nameEndChar },
              label: `/* ${evUsages.length} UnityEvent usage${evUsages.length === 1 ? '' : 's'} */`,
              paddingLeft: true,
              tooltip: `Wired as persistent UnityEvent callback:\n${evPreview}`
            });
          }
        }
      }
    }

    return hints;
  }

  // ---------------------------------------------------------------------------
  // 3. CodeLens (NUnit Tests & Scene/Prefab YAML Usages)
  // ---------------------------------------------------------------------------

  async _provideCodeLenses(params) {
    if (!this._projectRoot) return [];
    const uri = params.textDocument && params.textDocument.uri;
    const doc = this._getDocumentState(uri);
    if (!doc || !this._isCSharpPath(doc.canonicalPath, doc.languageId)) return [];

    this._refreshIndexesIfNeeded();
    const lenses = [];

    // 1. NUnit [Test] / [TestCase] / [UnityTest] & [TestFixture] lenses
    const fixtures = this._parseTestFixturesFromBuffer(doc);
    if (fixtures.length > 0) {
      const testMode = this._inferTestMode(doc.canonicalPath, fixtures);
      for (const fix of fixtures) {
        lenses.push({
          range: makeRange(fix.line, 0, fix.line, 0),
          command: {
            title: `▶ Run All Unity Tests in ${fix.className} (${testMode})`,
            command: COMMAND_RUN_TESTS,
            arguments: [
              {
                scriptPath: doc.canonicalPath,
                symbolName: fix.fullTypeName,
                testMode
              }
            ]
          }
        });

        for (const method of fix.methods) {
          lenses.push({
            range: makeRange(method.line, 0, method.line, 0),
            command: {
              title: `▶ Run Unity Test (${testMode})`,
              command: COMMAND_RUN_TESTS,
              arguments: [
                {
                  scriptPath: doc.canonicalPath,
                  symbolName: method.fullName,
                  testMode
                }
              ]
            }
          });
        }
      }
    }

    // 2. YAML Asset Usages lenses
    if (this._yamlBuilt) {
      const parsed = parseCSharpUnityDocument(doc.text);
      const guid = this._yamlIndex.getScriptGuid(doc.canonicalPath);
      const usages = guid ? this._yamlIndex.getScriptUsagesByGuid(guid) : [];
      if (usages.length > 0) {
        for (const cls of parsed.classes) {
          if (cls.unityRole === 'MonoBehaviour' || cls.unityRole === 'ScriptableObject') {
            lenses.push({
              range: makeRange(cls.declLine, 0, cls.declLine, 0),
              command: {
                title: `${usages.length} Unity Asset Usage${usages.length === 1 ? '' : 's'} (Highlight '${path.basename(usages[0].unityAssetPath)}')`,
                command: COMMAND_PING_ASSET,
                arguments: [
                  {
                    assetPath: usages[0].unityAssetPath,
                    gameObjectName: usages[0].gameObjectName || undefined
                  }
                ]
              }
            });
          }
        }
      }
    }

    return lenses;
  }

  _parseTestFixturesFromBuffer(doc) {
    if (!/\b(Test|TestCase|TestCaseSource|UnityTest)\b/.test(doc.text)) {
      return [];
    }
    if (fs.existsSync(doc.canonicalPath)) {
      // If unsaved edits exist, parse in-memory via csharpAnalyzer so unsaved [Test] methods work immediately
      const parsed = parseCSharpUnityDocument(doc.text);
      const fixtures = [];
      for (const cls of parsed.classes) {
        if (cls.kind !== 'class') continue;
        const testMethods = [];
        for (const m of cls.methods) {
          const testAttr = m.attributes
            .map((a) => a.split('.').pop().replace(/Attribute$/, ''))
            .find(
              (a) =>
                a === 'Test' ||
                a === 'TestCase' ||
                a === 'TestCaseSource' ||
                a === 'UnityTest'
            );
          if (testAttr) {
            testMethods.push({
              name: m.name,
              fullName: `${cls.fullName}.${m.name}`,
              line: m.declLine,
              attr: testAttr
            });
          }
        }
        if (testMethods.length > 0) {
          fixtures.push({
            fullTypeName: cls.fullName,
            className: cls.name,
            namespace: cls.namespace,
            fsPath: doc.canonicalPath,
            line: cls.declLine,
            methods: testMethods
          });
        }
      }
      if (fixtures.length > 0) return fixtures;
      return parseCSharpTestFile(doc.canonicalPath);
    }
    return [];
  }

  _inferTestMode(canonicalPath, fixtures) {
    const resolved = resolveTargetedTestFilter({
      root: this._projectRoot,
      asmdefIndex: this._asmdefIndex,
      scriptPath: canonicalPath
    });
    if (resolved && resolved.testMode) return resolved.testMode;
    if (
      fixtures.some((f) => (f.methods || []).some((m) => m.attr === 'UnityTest'))
    ) {
      return 'PlayMode';
    }
    return 'EditMode';
  }

  // ---------------------------------------------------------------------------
  // 4. Code Actions (`Cmd+.`: Run Tests, Safe [FormerlySerializedAs], Events, .asmdef)
  // ---------------------------------------------------------------------------

  async _provideCodeActions(params) {
    if (!this._projectRoot) return [];
    const uri = params.textDocument && params.textDocument.uri;
    const doc = this._getDocumentState(uri);
    if (!doc) return [];

    this._refreshIndexesIfNeeded();
    const startLine = params.range && params.range.start ? params.range.start.line : 0;
    const startChar =
      params.range && params.range.start ? params.range.start.character : 0;
    const isWritable = this._isWritableTargetPath(doc.canonicalPath);

    if (this._isAsmdefPath(doc.canonicalPath) || this._isAsmrefPath(doc.canonicalPath)) {
      return isWritable
        ? this._provideAsmdefCodeActions(doc, startLine, startChar)
        : [];
    }

    if (this._isCSharpPath(doc.canonicalPath, doc.languageId)) {
      return this._provideCSharpCodeActions(doc, startLine, isWritable);
    }

    return [];
  }

  _provideCSharpCodeActions(doc, cursorLine, isWritable) {
    const actions = [];
    const parsed = parseCSharpUnityDocument(doc.text);

    // 1. NUnit Test Runner Code Actions (works on both writable & read-only packages)
    const fixtures = this._parseTestFixturesFromBuffer(doc);
    if (fixtures.length > 0) {
      const testMode = this._inferTestMode(doc.canonicalPath, fixtures);
      for (const fix of fixtures) {
        const clsAst = parsed.classes.find(
          (c) => c.fullName === fix.fullTypeName || c.name === fix.className
        );
        const clsStart = clsAst ? clsAst.attrStartLine : Math.max(0, fix.line - 2);
        const clsEnd =
          clsAst && clsAst.closeBraceLine >= 0
            ? clsAst.closeBraceLine
            : Number.MAX_SAFE_INTEGER;
        if (cursorLine < clsStart || cursorLine > clsEnd) continue;

        // Check if cursor sits on or inside a specific [Test] method
        for (let i = 0; i < fix.methods.length; i++) {
          const m = fix.methods[i];
          const mStart = Math.max(0, m.line - 3);
          const nextStart =
            i + 1 < fix.methods.length
              ? Math.max(m.line + 1, fix.methods[i + 1].line - 2)
              : clsEnd;
          if (cursorLine >= mStart && cursorLine < nextStart) {
            actions.push({
              title: `▶ Run Unity Test '${m.name}' (${testMode})`,
              kind: 'source',
              isPreferred: true,
              command: {
                title: `Run Unity Test '${m.name}'`,
                command: COMMAND_RUN_TESTS,
                arguments: [
                  {
                    scriptPath: doc.canonicalPath,
                    symbolName: m.fullName,
                    testMode
                  }
                ]
              }
            });
            break;
          }
        }

        actions.push({
          title: `▶ Run All Unity Tests in '${fix.className}' (${testMode})`,
          kind: 'source',
          command: {
            title: `Run Unity Tests in '${fix.className}'`,
            command: COMMAND_RUN_TESTS,
            arguments: [
              {
                scriptPath: doc.canonicalPath,
                symbolName: fix.fullTypeName,
                testMode
              }
            ]
          }
        });
      }
    }

    // 2. Highlight Referencing Scene / Prefab in Unity Editor (YAML Usages)
    if (this._yamlBuilt) {
      const guid = this._yamlIndex.getScriptGuid(doc.canonicalPath);
      const usages = guid ? this._yamlIndex.getScriptUsagesByGuid(guid) : [];
      for (const u of usages.slice(0, 4)) {
        const goLabel = u.hierarchyPath ? ` → ${u.hierarchyPath}` : '';
        actions.push({
          title: `Highlight in Unity: ${u.unityAssetPath}${goLabel}`,
          kind: 'source',
          command: {
            title: 'Highlight in Unity Editor',
            command: COMMAND_PING_ASSET,
            arguments: [
              {
                assetPath: u.unityAssetPath,
                gameObjectName: u.gameObjectName || undefined
              }
            ]
          }
        });
      }
    }

    if (!isWritable) {
      return actions;
    }

    // 3. Safe [FormerlySerializedAs] Serialized Field Rename Prep
    const fieldHit = findSerializedFieldAtLine(parsed, cursorLine);
    if (fieldHit && !fieldHit.field.formerlySerializedAs.includes(fieldHit.field.name)) {
      const plannedEdits = planFormerlySerializedAsEdits(
        doc.text,
        parsed,
        fieldHit.field,
        fieldHit.field.name
      );
      if (plannedEdits.length > 0) {
        actions.push({
          title: `Add [FormerlySerializedAs("${fieldHit.field.name}")] (Safe Unity Rename Prep)`,
          kind: 'refactor.rewrite',
          edit: {
            changes: {
              [doc.uri]: plannedEdits.map((ed) => ({
                range: makeRange(ed.line, ed.char, ed.line, ed.char),
                newText: ed.insertText
              }))
            }
          }
        });
      }
    }

    // 4. Generate Unity Event Function Stubs for Enclosing Unity Class
    const cls = findEnclosingClassAtLine(parsed, cursorLine);
    if (cls && cls.unityRole && cls.closeBraceLine > cls.openBraceLine) {
      const catalog = getUnityMessagesForRole(cls.unityRole);
      const existingNames = new Set(cls.methods.map((m) => m.name));
      const available = catalog.filter((msg) => !existingNames.has(msg.name));
      const eol = detectEol(doc.text);

      for (const msg of available.slice(0, 6)) {
        const formatted = formatUnityMessageStubs(
          [msg],
          cls.memberIndent || '    ',
          false,
          eol
        );
        if (formatted.text) {
          actions.push({
            title: `Generate Unity Event: ${msg.signature}`,
            kind: 'source',
            edit: {
              changes: {
                [doc.uri]: [
                  {
                    range: makeRange(cls.closeBraceLine, 0, cls.closeBraceLine, 0),
                    newText: `${formatted.text}${eol}`
                  }
                ]
              }
            }
          });
        }
      }
    }

    return actions;
  }

  _provideAsmdefCodeActions(doc, cursorLine, cursorChar) {
    const actions = [];
    const { root } = parseJsonAst(doc.text);
    if (!root || root.type !== 'object') return actions;

    const offset = lineColToOffset(doc.text, cursorLine, cursorChar);
    const hit = findNodeAtOffset(root, offset);

    // 1. Single reference GUID <-> Readable Name toggle under cursor
    if (hit && hit.node && hit.node.type === 'string') {
      const parent = hit.ancestors[hit.ancestors.length - 1];
      const grand =
        hit.ancestors.length >= 2
          ? hit.ancestors[hit.ancestors.length - 2]
          : null;
      const isRefElement =
        (parent &&
          parent.type === 'array' &&
          grand &&
          grand.type === 'property' &&
          grand.key === 'references') ||
        (parent && parent.type === 'property' && parent.key === 'reference');

      if (isRefElement) {
        const tok = parseReferenceToken(hit.node.value);
        const resolved = this._asmdefIndex.resolveReference(hit.node.value);
        const targetName =
          (resolved && resolved.target && resolved.target.name) ||
          (resolved && resolved.knownFallback && resolved.knownFallback.name);
        const targetGuid = resolved && resolved.target && resolved.target.guid;

        if (tok.isGuid && targetName) {
          actions.push({
            title: `Convert GUID Reference to Readable Name ('${targetName}')`,
            kind: 'refactor.rewrite',
            edit: {
              changes: {
                [doc.uri]: [
                  {
                    range: astNodeToLspRange(hit.node),
                    newText: `"${targetName}"`
                  }
                ]
              }
            }
          });
        } else if (!tok.isGuid && targetGuid) {
          actions.push({
            title: `Convert Assembly Reference to GUID ('GUID:${targetGuid}')`,
            kind: 'refactor.rewrite',
            edit: {
              changes: {
                [doc.uri]: [
                  {
                    range: astNodeToLspRange(hit.node),
                    newText: `"GUID:${targetGuid}"`
                  }
                ]
              }
            }
          });
        }
      }
    }

    // 2. Bulk GUID <-> Name conversion + diagnostic quick-fixes for .asmdef
    if (this._isAsmdefPath(doc.canonicalPath)) {
      const refsProp = findProperty(root, 'references');
      if (refsProp && refsProp.valueNode && refsProp.valueNode.type === 'array') {
        const toNamesEdits = [];
        const toGuidsEdits = [];

        for (const el of refsProp.valueNode.elements || []) {
          if (!el || el.type !== 'string') continue;
          const tok = parseReferenceToken(el.value);
          const resolved = this._asmdefIndex.resolveReference(el.value);
          const targetName =
            (resolved && resolved.target && resolved.target.name) ||
            (resolved && resolved.knownFallback && resolved.knownFallback.name);
          const targetGuid = resolved && resolved.target && resolved.target.guid;

          if (tok.isGuid && targetName) {
            toNamesEdits.push({
              range: astNodeToLspRange(el),
              newText: `"${targetName}"`
            });
          } else if (!tok.isGuid && targetGuid) {
            toGuidsEdits.push({
              range: astNodeToLspRange(el),
              newText: `"GUID:${targetGuid}"`
            });
          }
        }

        if (toNamesEdits.length > 0) {
          actions.push({
            title: `Convert All Assembly References to Readable Names (${toNamesEdits.length})`,
            kind: 'source',
            edit: { changes: { [doc.uri]: toNamesEdits } }
          });
        }
        if (toGuidsEdits.length > 0) {
          actions.push({
            title: `Convert All Assembly References to GUIDs (${toGuidsEdits.length})`,
            kind: 'source',
            edit: { changes: { [doc.uri]: toGuidsEdits } }
          });
        }
      }

      // Quick-fix for assembly name mismatch
      const issues = analyzeAsmdefDocument(
        doc.canonicalPath,
        doc.text,
        this._asmdefIndex
      );
      for (const issue of issues) {
        if (
          issue.code === DIAGNOSTIC_CODES.NAME_MISMATCH &&
          issue.data &&
          issue.data.expectedName
        ) {
          actions.push({
            title: `Rename Assembly 'name' to '${issue.data.expectedName}'`,
            kind: 'quickfix',
            isPreferred: true,
            edit: {
              changes: {
                [doc.uri]: [
                  {
                    range: astNodeToLspRange(issue.rangeNode),
                    newText: `"${issue.data.expectedName}"`
                  }
                ]
              }
            }
          });
        }
      }
    }

    return actions;
  }

  // ---------------------------------------------------------------------------
  // 5. Completions (C# Magic Strings & `.asmdef` Assembly References)
  // ---------------------------------------------------------------------------

  _provideCompletions(params) {
    if (!this._projectRoot) return [];
    const uri = params.textDocument && params.textDocument.uri;
    const doc = this._getDocumentState(uri);
    if (!doc) return [];

    const pos = params.position || { line: 0, character: 0 };

    if (this._isCSharpPath(doc.canonicalPath, doc.languageId)) {
      return this._provideCSharpMagicStringCompletions(doc, pos);
    }

    if (this._isAsmdefPath(doc.canonicalPath) || this._isAsmrefPath(doc.canonicalPath)) {
      this._refreshIndexesIfNeeded();
      return this._provideAsmdefReferenceCompletions(doc, pos);
    }

    return [];
  }

  _provideCSharpMagicStringCompletions(doc, pos) {
    const lines = doc.text.split(/\r?\n/);
    const lineText = lines[pos.line] || '';
    const ctx = detectMagicStringAtColumn(lineText, pos.character);
    if (!ctx) return [];

    const replaceRange = makeRange(
      pos.line,
      ctx.stringInnerStartCol,
      pos.line,
      ctx.stringInnerEndCol
    );

    const makeItem = (label, kind, detail, sortText) => ({
      label,
      kind,
      detail,
      sortText,
      textEdit: {
        range: replaceRange,
        newText: label
      }
    });

    // LSP CompletionItemKind: Constant = 21, File = 17, Method = 2
    switch (ctx.kind) {
      case 'tag': {
        const { tags } = this._settingsCache.getTagManager(this._projectRoot);
        return tags.map((tag, idx) =>
          makeItem(
            tag,
            21,
            idx < 7 ? 'Unity Built-in Tag' : 'Project Tag (TagManager.asset)',
            String(idx).padStart(3, '0')
          )
        );
      }
      case 'layer': {
        const { layers } = this._settingsCache.getTagManager(this._projectRoot);
        return layers.map((layer) =>
          makeItem(
            layer.name,
            21,
            `Layer ${layer.index} (TagManager.asset)`,
            String(layer.index).padStart(2, '0')
          )
        );
      }
      case 'sortingLayer': {
        const { sortingLayers } = this._settingsCache.getTagManager(this._projectRoot);
        return sortingLayers.map((sl, idx) =>
          makeItem(sl, 21, 'Sorting Layer (TagManager.asset)', String(idx).padStart(3, '0'))
        );
      }
      case 'scene': {
        const { scenes } = this._settingsCache.getBuildSettings(this._projectRoot);
        return scenes.map((sc, idx) =>
          makeItem(
            sc.name,
            17,
            sc.enabled
              ? `Build Index ${sc.buildIndex} • ${sc.path}`
              : `(Disabled) • ${sc.path}`,
            `${sc.enabled ? '0' : '1'}_${String(idx).padStart(3, '0')}`
          )
        );
      }
      case 'inputAxis': {
        const { axes } = this._settingsCache.getInputAxes(this._projectRoot);
        return axes.map((ax, idx) =>
          makeItem(ax, 21, 'Input Axis (InputManager.asset)', String(idx).padStart(3, '0'))
        );
      }
      case 'coroutine': {
        const parsed = parseCSharpUnityDocument(doc.text);
        const cls = findEnclosingClassAtLine(parsed, pos.line);
        if (!cls) return [];
        return cls.methods
          .filter((m) => !m.isStatic && /IEnumerator$/i.test(m.returnType))
          .map((m, idx) =>
            makeItem(
              m.name,
              2,
              `Coroutine (${m.returnType} ${cls.name}.${m.name})`,
              String(idx).padStart(3, '0')
            )
          );
      }
      case 'invoke': {
        const parsed = parseCSharpUnityDocument(doc.text);
        const cls = findEnclosingClassAtLine(parsed, pos.line);
        if (!cls) return [];
        return cls.methods
          .filter((m) => !m.isStatic && m.returnType === 'void')
          .map((m, idx) =>
            makeItem(
              m.name,
              2,
              `Method (void ${cls.name}.${m.name})`,
              String(idx).padStart(3, '0')
            )
          );
      }
      default:
        return [];
    }
  }

  _provideAsmdefReferenceCompletions(doc, pos) {
    const { root } = parseJsonAst(doc.text);
    if (!root || root.type !== 'object') return [];

    const offset = lineColToOffset(doc.text, pos.line, pos.character);
    const hit = findNodeAtOffset(root, offset);
    if (!hit || !hit.node || hit.node.type !== 'string') return [];

    const parent = hit.ancestors[hit.ancestors.length - 1];
    const grand =
      hit.ancestors.length >= 2 ? hit.ancestors[hit.ancestors.length - 2] : null;
    const inRefsArray =
      parent &&
      parent.type === 'array' &&
      grand &&
      grand.type === 'property' &&
      grand.key === 'references';
    const inAsmrefProp =
      parent && parent.type === 'property' && parent.key === 'reference';
    if (!inRefsArray && !inAsmrefProp) return [];

    const preferGuid =
      inRefsArray &&
      (parent.elements || []).some(
        (el) => el && el.type === 'string' && el.value.startsWith('GUID:')
      );

    // Replace inside the string quotes
    const innerRange = makeRange(
      hit.node.startLine,
      hit.node.startChar + 1,
      hit.node.endLine,
      Math.max(hit.node.startChar + 1, hit.node.endChar - 1)
    );

    const selfStem = path
      .basename(doc.canonicalPath, path.extname(doc.canonicalPath))
      .toLowerCase();

    return this._asmdefIndex
      .getAllAssemblies()
      .filter((a) => a && a.name && a.name.toLowerCase() !== selfStem)
      .map((asm) => {
        const insertVal =
          preferGuid && asm.guid ? `GUID:${asm.guid}` : asm.name;
        const scopeLabel = asm.packageName || 'Assets';
        return {
          label: asm.name,
          filterText: `${asm.name} ${asm.guid || ''} ${scopeLabel}`,
          kind: 9, // Module
          detail: `${scopeLabel} (${asm.kind || 'runtime'})`,
          textEdit: {
            range: innerRange,
            newText: insertVal
          }
        };
      });
  }

  // ---------------------------------------------------------------------------
  // 6. Hover (Version-Matched Unity Docs, YAML Usages & `.asmdef` GUID Details)
  // ---------------------------------------------------------------------------

  async _provideHover(params) {
    if (!this._projectRoot) return null;
    const uri = params.textDocument && params.textDocument.uri;
    const doc = this._getDocumentState(uri);
    if (!doc) return null;

    const pos = params.position || { line: 0, character: 0 };
    this._refreshIndexesIfNeeded();

    if (this._isAsmdefPath(doc.canonicalPath) || this._isAsmrefPath(doc.canonicalPath)) {
      return this._provideAsmdefHover(doc, pos);
    }

    if (this._isCSharpPath(doc.canonicalPath, doc.languageId)) {
      return this._provideCSharpHover(doc, pos);
    }

    return null;
  }

  _provideAsmdefHover(doc, pos) {
    const { root } = parseJsonAst(doc.text);
    if (!root || root.type !== 'object') return null;
    const offset = lineColToOffset(doc.text, pos.line, pos.character);
    const hit = findNodeAtOffset(root, offset);
    if (!hit || !hit.node || hit.node.type !== 'string') return null;

    const resolved = this._asmdefIndex.resolveReference(hit.node.value);
    const target = resolved && resolved.target;
    const fallback = resolved && resolved.knownFallback;
    if (!target && !fallback) return null;

    const mdLines = [];
    if (target) {
      mdLines.push(`**Unity Assembly:** \`${target.name}\``);
      mdLines.push(
        `- **Scope:** ${target.packageName ? `UPM \`${target.packageName}\`` : '`Assets/` (Project)'}`
      );
      mdLines.push(`- **Kind:** \`${target.kind || 'runtime'}\``);
      if (target.rootNamespace) {
        mdLines.push(`- **Root Namespace:** \`${target.rootNamespace}\``);
      }
      if (target.guid) {
        mdLines.push(`- **GUID:** \`GUID:${target.guid}\``);
      }
    } else if (fallback) {
      mdLines.push(`**Known Unity Assembly:** \`${fallback.name}\``);
      if (fallback.packageName) {
        mdLines.push(`- **Package:** \`${fallback.packageName}\``);
      }
    }

    return {
      contents: {
        kind: 'markdown',
        value: mdLines.join('\n')
      },
      range: astNodeToLspRange(hit.node)
    };
  }

  _provideCSharpHover(doc, pos) {
    const lines = doc.text.split(/\r?\n/);
    const lineText = lines[pos.line] || '';
    const wordHit = getWordAtPosition(lineText, pos.character);
    if (!wordHit) return null;

    const { word, startChar, endChar } = wordHit;
    const parsed = parseCSharpUnityDocument(doc.text);
    const cls = findEnclosingClassAtLine(parsed, pos.line);

    const sections = [];

    // 1. YAML Scene/Prefab usages when hovering the class declaration or a UnityEvent callback
    if (this._yamlBuilt && cls) {
      if (cls.declLine === pos.line && cls.name === word) {
        const guid = this._yamlIndex.getScriptGuid(doc.canonicalPath);
        const usages = guid ? this._yamlIndex.getScriptUsagesByGuid(guid) : [];
        if (usages.length > 0) {
          const list = usages
            .slice(0, 10)
            .map((u) =>
              u.hierarchyPath
                ? `- \`${u.unityAssetPath}\` → \`${u.hierarchyPath}\``
                : `- \`${u.unityAssetPath}\``
            )
            .join('\n');
          sections.push(
            `**Monocle YAML Asset Usages (${usages.length}):**\n${list}`
          );
        }
      } else {
        const methodHit = cls.methods.find(
          (m) => m.declLine === pos.line && m.name === word
        );
        if (methodHit) {
          const evUsages = this._yamlIndex.getUnityEventUsages(
            cls.fullName,
            cls.name,
            methodHit.name
          );
          if (evUsages.length > 0) {
            const list = evUsages
              .slice(0, 10)
              .map((u) =>
                u.hierarchyPath
                  ? `- \`${u.unityAssetPath}\` → \`${u.hierarchyPath}\` (\`${u.propertyPath || 'UnityEvent'}\`)`
                  : `- \`${u.unityAssetPath}\``
              )
              .join('\n');
            sections.push(
              `**Monocle UnityEvent Callback Usages (${evUsages.length}):**\n${list}`
            );
          }
        }
      }
    }

    // 2. Version-matched Unity Scripting Reference link
    let docSymbol = null;
    if (COMMON_UNITY_TYPES.has(word)) {
      docSymbol = word;
    } else if (
      new RegExp(
        `\\b(?:UnityEngine|UnityEditor)(?:\\.[A-Za-z0-9_]+)*\\.${word}\\b`
      ).test(lineText)
    ) {
      docSymbol = word;
    } else if (cls && isKnownUnityEventMethod(cls.unityRole, word)) {
      docSymbol = `${cls.unityRole}.${word}`;
    }

    if (docSymbol) {
      const target = resolveUnityDocumentationUrl({
        symbol: docSymbol,
        unityVersion: this._upmIndex && this._upmIndex.unityVersion,
        projectRoot: this._projectRoot,
        editorContentsPath: this._upmIndex && this._upmIndex.editorContentsPath
      });
      const linkUrl = target.isOfflineFile
        ? fsPathToFileUri(target.fsPath)
        : target.url;
      sections.push(
        `📖 [Open \`${docSymbol}\` in Unity ${target.version} Scripting Reference](${linkUrl})`
      );
    }

    if (sections.length === 0) return null;

    return {
      contents: {
        kind: 'markdown',
        value: sections.join('\n\n---\n\n')
      },
      range: makeRange(pos.line, startChar, pos.line, endChar)
    };
  }

  // ---------------------------------------------------------------------------
  // 7. Workspace ExecuteCommand (`monocle.runUnityTests`, `pingUnityAsset`, etc.)
  // ---------------------------------------------------------------------------

  async _executeCommand(params) {
    const cmd = params.command;
    const arg0 =
      Array.isArray(params.arguments) && params.arguments.length > 0
        ? params.arguments[0] || {}
        : {};

    const rt = this._ensureRuntime();
    if (!rt) {
      throw new Error('Unity project root was not detected for Monocle LSP.');
    }

    switch (cmd) {
      case COMMAND_RUN_TESTS: {
        const res = await rt.callTool('unity_run_tests', {
          scriptPath: arg0.scriptPath,
          symbolName: arg0.symbolName,
          line: arg0.line,
          testMode: arg0.testMode
        });

        if (!res.connected) {
          this._sendNotification('window/showMessage', {
            type: 2, // Warning
            message:
              '[Monocle] Unity Editor is offline — open the project in Unity to execute NUnit tests.'
          });
          return res;
        }

        const passed = Number(res.passed || 0);
        const failed = Number(res.failed || 0);
        const skipped = Number(res.skipped || 0);
        if (failed > 0) {
          const firstFail =
            Array.isArray(res.failures) && res.failures.length > 0
              ? ` — ${res.failures[0].fullName}: ${String(res.failures[0].message || '').split(/\r?\n/)[0]}`
              : '';
          this._sendNotification('window/showMessage', {
            type: 1, // Error
            message: `[Monocle] Unity ${res.testMode} Tests FAILED (${failed} failed, ${passed} passed)${firstFail}`
          });
        } else {
          this._sendNotification('window/showMessage', {
            type: 3, // Info
            message: `[Monocle] Unity ${res.testMode} Tests PASSED (${passed} passed${skipped > 0 ? `, ${skipped} skipped` : ''})`
          });
        }
        return res;
      }

      case COMMAND_PING_ASSET: {
        const connected = await rt.ensureBridgeConnected();
        if (!connected) {
          this._sendNotification('window/showMessage', {
            type: 2,
            message:
              '[Monocle] Unity Editor is offline — open Unity to highlight assets in the Hierarchy/Project window.'
          });
          return { connected: false };
        }
        return rt._bridge.pingAsset(arg0.assetPath, {
          gameObjectName: arg0.gameObjectName,
          openScene: Boolean(arg0.openScene)
        });
      }

      case COMMAND_REFRESH_UNITY: {
        return rt.callTool('unity_refresh_and_compile', {
          force: Boolean(arg0.force)
        });
      }

      default:
        throw new Error(`Unknown Monocle LSP command '${cmd}'.`);
    }
  }

  dispose() {
    this._disposed = true;
    if (this._refreshDebounceTimer) {
      clearTimeout(this._refreshDebounceTimer);
      this._refreshDebounceTimer = null;
    }
    this._yamlIndex.dispose();
    if (this._ownMcpRuntime && this._mcpRuntime) {
      this._mcpRuntime.dispose();
      this._mcpRuntime = null;
    }
  }
}

module.exports = {
  SERVER_NAME,
  SERVER_VERSION,
  COMMAND_RUN_TESTS,
  COMMAND_PING_ASSET,
  COMMAND_REFRESH_UNITY,
  fileUriToFsPath,
  fsPathToFileUri,
  MonocleLanguageServer
};
