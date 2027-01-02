let vscode = null;
try {
  vscode = require('vscode');
} catch {
  // Loaded outside VS Code host (e.g. Node.js automated tests)
}
const crypto = require('crypto');
const {
  resolveUnityPathToFsPath,
  extractPrimaryLogLocation
} = require('./stackTraceParser');

const MAX_CONSOLE_ENTRIES = 2000;
const MAX_CONSOLE_TEXT_CHARS = 32768;
const WEBVIEW_BATCH_FLUSH_MS = 45;

class UnityConsoleViewProvider {
  /**
   * @param {vscode.ExtensionContext} context
   * @param {import('../bridge/unityBridgeClient').UnityBridgeClient} bridgeClient
   * @param {() => string | null} getProjectRoot
   * @param {() => Map<string, any>} getPackagesMap
   */
  constructor(context, bridgeClient, getProjectRoot, getPackagesMap) {
    this._context = context;
    this._bridge = bridgeClient;
    this._getProjectRoot = getProjectRoot;
    this._getPackagesMap = getPackagesMap;

    /** @type {vscode.WebviewView | null} */
    this._view = null;
    /** @type {Array<any>} */
    this._entries = [];
    /** @type {Array<any>} */
    this._pendingWebviewEntries = [];
    this._webviewFlushTimer = null;
    this._needsFullSyncOnVisible = false;
    this._wasPlaying = false;

    this._collapse = context.workspaceState.get('monocle.console.collapse', false);
    this._clearOnPlay = context.workspaceState.get('monocle.console.clearOnPlay', true);
    this._showInfo = context.workspaceState.get('monocle.console.showInfo', true);
    this._showWarning = context.workspaceState.get('monocle.console.showWarning', true);
    this._showError = context.workspaceState.get('monocle.console.showError', true);

    this._bindBridgeEvents();
  }

  _bindBridgeEvents() {
    this._onLog = (entry) => {
      const enriched = this._enrichEntry(entry);
      this._appendEntry(enriched);
      this._enqueueWebviewLog(enriched);
    };

    this._onLogHistory = (entries) => {
      if (!Array.isArray(entries)) return;
      // Merge history without duplicating IDs already buffered in this session
      const existingKeys = new Set(
        this._entries.map((e) => `${e.timestamp}|${e.level}|${e.message}`)
      );
      let added = false;
      for (const raw of entries) {
        const key = `${raw.timestamp}|${raw.level}|${raw.message}`;
        if (!existingKeys.has(key)) {
          existingKeys.add(key);
          this._appendEntry(this._enrichEntry(raw));
          added = true;
        }
      }
      if (added) {
        this._clearPendingWebviewBatch();
        this._syncFullSnapshotToWebview();
      }
    };

    this._onLogCleared = () => {
      this._entries = [];
      this._clearPendingWebviewBatch();
      this._postToWebview({ type: 'logsCleared' });
    };

    this._onConnChanged = ({ status, state }) => {
      // Clear-on-Play transition: false -> true
      if (state && state.isPlaying && !this._wasPlaying && this._clearOnPlay) {
        this._entries = [];
        this._clearPendingWebviewBatch();
        this._postToWebview({ type: 'logsCleared' });
      }
      this._wasPlaying = Boolean(state && state.isPlaying);
      this._postToWebview({
        type: 'bridgeStatus',
        status,
        state
      });
    };

    this._bridge.on('log', this._onLog);
    this._bridge.on('logHistory', this._onLogHistory);
    this._bridge.on('logCleared', this._onLogCleared);
    this._bridge.on('connectionChanged', this._onConnChanged);
  }

  _enrichEntry(raw) {
    let message = String(raw.message || '');
    let stackTrace = String(raw.stackTrace || '');
    if (message.length > MAX_CONSOLE_TEXT_CHARS) {
      message = message.slice(0, MAX_CONSOLE_TEXT_CHARS) + '\n... [truncated]';
    }
    if (stackTrace.length > MAX_CONSOLE_TEXT_CHARS) {
      stackTrace = stackTrace.slice(0, MAX_CONSOLE_TEXT_CHARS) + '\n... [truncated]';
    }

    const nlIdx = message.indexOf('\n');
    const firstLine = (nlIdx >= 0 ? message.slice(0, nlIdx) : message).replace(/\r$/, '');

    // Cap primary-location scan to top stack lines so 60-line NUnit traces during rapid test logging
    // stay O(1) on the extension host thread; full stack link tokenization happens lazily in the webview on selection.
    const cappedMsg = message.length > 2048 ? message.slice(0, 2048) : message;
    const cappedStack = stackTrace.length > 4096 ? stackTrace.slice(0, 4096) : stackTrace;
    const primaryLoc = extractPrimaryLogLocation(cappedMsg, cappedStack);

    return {
      id: raw.id || Date.now() + Math.random(),
      timestamp: raw.timestamp || new Date().toTimeString().slice(0, 8),
      level: raw.level || 'info',
      message,
      firstLine,
      stackTrace,
      isPlayMode: Boolean(raw.isPlayMode),
      primaryLoc
    };
  }

  _clearPendingWebviewBatch() {
    this._pendingWebviewEntries = [];
    if (this._webviewFlushTimer) {
      clearTimeout(this._webviewFlushTimer);
      this._webviewFlushTimer = null;
    }
  }

  _enqueueWebviewLog(entry) {
    if (!this._view || !this._view.webview) return;
    if (this._view.visible === false) {
      // Skip cross-process WebKitGTK/Electron postMessage traffic while Console tab is hidden;
      // full snapshot syncs immediately when the user makes the Console view visible.
      this._needsFullSyncOnVisible = true;
      return;
    }

    this._pendingWebviewEntries.push(entry);
    if (this._pendingWebviewEntries.length > MAX_CONSOLE_ENTRIES) {
      this._pendingWebviewEntries.splice(
        0,
        this._pendingWebviewEntries.length - MAX_CONSOLE_ENTRIES
      );
    }

    if (!this._webviewFlushTimer) {
      this._webviewFlushTimer = setTimeout(() => {
        this._webviewFlushTimer = null;
        if (!this._view || !this._view.webview || this._pendingWebviewEntries.length === 0) {
          this._pendingWebviewEntries = [];
          return;
        }
        const batch = this._pendingWebviewEntries;
        this._pendingWebviewEntries = [];
        this._postToWebview({ type: 'logsAppended', entries: batch });
      }, WEBVIEW_BATCH_FLUSH_MS);
    }
  }

  _appendEntry(entry) {
    if (this._entries.length >= MAX_CONSOLE_ENTRIES) {
      this._entries.shift();
    }
    this._entries.push(entry);
  }

  async clearAll() {
    this._entries = [];
    this._clearPendingWebviewBatch();
    this._postToWebview({ type: 'logsCleared' });
    if (this._bridge.isConnected()) {
      try {
        await this._bridge.clearConsole();
      } catch {
        // Local clear already completed
      }
    }
  }

  resolveWebviewView(webviewView) {
    this._view = webviewView;
    webviewView.webview.options = {
      enableScripts: true
    };

    const nonce = crypto.randomBytes(16).toString('hex');
    webviewView.webview.html = this._buildHtml(webviewView.webview, nonce);

    webviewView.webview.onDidReceiveMessage(async (msg) => {
      if (!msg || typeof msg !== 'object') return;

      switch (msg.type) {
        case 'ready':
          this._syncFullSnapshotToWebview();
          break;

        case 'clear':
          await this.clearAll();
          break;

        case 'updatePrefs':
          if (typeof msg.collapse === 'boolean') {
            this._collapse = msg.collapse;
            await this._context.workspaceState.update('monocle.console.collapse', msg.collapse);
          }
          if (typeof msg.clearOnPlay === 'boolean') {
            this._clearOnPlay = msg.clearOnPlay;
            await this._context.workspaceState.update('monocle.console.clearOnPlay', msg.clearOnPlay);
          }
          if (typeof msg.showInfo === 'boolean') {
            this._showInfo = msg.showInfo;
            await this._context.workspaceState.update('monocle.console.showInfo', msg.showInfo);
          }
          if (typeof msg.showWarning === 'boolean') {
            this._showWarning = msg.showWarning;
            await this._context.workspaceState.update('monocle.console.showWarning', msg.showWarning);
          }
          if (typeof msg.showError === 'boolean') {
            this._showError = msg.showError;
            await this._context.workspaceState.update('monocle.console.showError', msg.showError);
          }
          break;

        case 'openLocation':
          await this._openStackLocation(msg.rawPath, msg.line, msg.column);
          break;

        case 'copyText':
          if (typeof msg.text === 'string') {
            await vscode.env.clipboard.writeText(msg.text);
            vscode.window.setStatusBarMessage('Copied Unity log entry to clipboard', 2000);
          }
          break;

        default:
          break;
      }
    });

    if (typeof webviewView.onDidChangeVisibility === 'function') {
      webviewView.onDidChangeVisibility(() => {
        if (webviewView.visible && this._needsFullSyncOnVisible) {
          this._needsFullSyncOnVisible = false;
          this._clearPendingWebviewBatch();
          this._syncFullSnapshotToWebview();
        }
      });
    }

    webviewView.onDidDispose(() => {
      if (this._view === webviewView) {
        this._clearPendingWebviewBatch();
        this._view = null;
      }
    });
  }

  async _openStackLocation(rawPath, line = 1, column = 1) {
    const resolvedFsPath = resolveUnityPathToFsPath(
      rawPath,
      this._getProjectRoot(),
      this._getPackagesMap()
    );
    if (!resolvedFsPath) {
      vscode.window.showWarningMessage(
        `Monocle: Could not locate source file '${rawPath}' in workspace or UPM packages.`
      );
      return;
    }

    try {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(resolvedFsPath));
      const zeroLine = Math.max(0, Math.min(Number(line) - 1, Math.max(0, doc.lineCount - 1)));
      const zeroCol = Math.max(0, (Number(column) || 1) - 1);
      const pos = new vscode.Position(zeroLine, zeroCol);
      const editor = await vscode.window.showTextDocument(doc, { preview: false });
      editor.selection = new vscode.Selection(pos, pos);
      editor.revealRange(
        new vscode.Range(pos, pos),
        vscode.TextEditorRevealType.InCenterIfOutsideViewport
      );
    } catch (err) {
      vscode.window.showErrorMessage(`Monocle: Failed to open '${resolvedFsPath}': ${err.message}`);
    }
  }

  _syncFullSnapshotToWebview() {
    this._postToWebview({
      type: 'initSnapshot',
      entries: this._entries,
      prefs: {
        collapse: this._collapse,
        clearOnPlay: this._clearOnPlay,
        showInfo: this._showInfo,
        showWarning: this._showWarning,
        showError: this._showError
      },
      status: this._bridge.getStatus(),
      state: this._bridge.getUnityState()
    });
  }

  _postToWebview(payload) {
    if (this._view && this._view.webview) {
      this._view.webview.postMessage(payload).then(
        () => {},
        () => {}
      );
    }
  }

  _buildHtml(_webview, nonce) {
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style>
  :root {
    --border: var(--vscode-panel-border, rgba(128,128,128,0.25));
    --bg: var(--vscode-panel-background, var(--vscode-editor-background));
    --fg: var(--vscode-foreground);
    --muted: var(--vscode-descriptionForeground);
    --hover: var(--vscode-list-hoverBackground);
    --selected: var(--vscode-list-activeSelectionBackground);
    --selected-fg: var(--vscode-list-activeSelectionForeground, var(--vscode-foreground));
    --err: var(--vscode-testing-iconFailed, #f14c4c);
    --warn: var(--vscode-editorWarning-foreground, #cca700);
    --info: var(--vscode-editorInfo-foreground, #3794ff);
    --link: var(--vscode-textLink-foreground, #3794ff);
    --input-bg: var(--vscode-input-background);
    --input-fg: var(--vscode-input-foreground);
    --input-border: var(--vscode-input-border, transparent);
    --badge-bg: var(--vscode-badge-background);
    --badge-fg: var(--vscode-badge-foreground);
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0; padding: 0; height: 100%; width: 100%;
    background: var(--bg); color: var(--fg);
    font-family: var(--vscode-font-family, system-ui, sans-serif);
    font-size: var(--vscode-font-size, 12px);
    display: flex; flex-direction: column; overflow: hidden;
  }
  .toolbar {
    display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
    padding: 5px 8px; border-bottom: 1px solid var(--border);
    user-select: none; flex-shrink: 0;
  }
  button.pill {
    background: transparent; color: var(--fg);
    border: 1px solid var(--border); border-radius: 4px;
    padding: 2px 8px; font-size: 11px; cursor: pointer;
    display: inline-flex; align-items: center; gap: 4px;
  }
  button.pill:hover { background: var(--hover); }
  button.pill.active {
    background: var(--vscode-button-secondaryBackground, rgba(128,128,128,0.25));
    border-color: var(--vscode-focusBorder, var(--info));
  }
  .dot { width: 7px; height: 7px; border-radius: 50%; display: inline-block; }
  .dot.info { background: var(--info); }
  .dot.warn { background: var(--warn); }
  .dot.err { background: var(--err); }
  .dot.online { background: #3fb950; }
  .dot.offline { background: var(--muted); }
  .dot.reload { background: var(--warn); }
  input.search {
    flex: 1; min-width: 130px; max-width: 280px;
    background: var(--input-bg); color: var(--input-fg);
    border: 1px solid var(--input-border); border-radius: 4px;
    padding: 3px 8px; font-size: 11px; outline: none;
  }
  input.search:focus { border-color: var(--vscode-focusBorder, var(--info)); }
  .status-badge {
    margin-left: auto; font-size: 11px; color: var(--muted);
    display: inline-flex; align-items: center; gap: 5px;
  }
  .workspace {
    flex: 1; display: flex; flex-direction: column; overflow: hidden;
  }
  .log-list {
    flex: 1; overflow-y: auto; font-family: var(--vscode-editor-font-family, monospace);
    font-size: var(--vscode-editor-font-size, 12px);
  }
  .log-row {
    display: flex; align-items: baseline; gap: 8px;
    padding: 3px 10px; border-bottom: 1px solid rgba(128,128,128,0.1);
    cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .log-row:hover { background: var(--hover); }
  .log-row.selected { background: var(--selected); color: var(--selected-fg); }
  .log-row .time { color: var(--muted); font-size: 11px; flex-shrink: 0; }
  .log-row .sev { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; transform: translateY(1px); }
  .log-row .sev.info { background: var(--info); }
  .log-row .sev.warning { background: var(--warn); }
  .log-row .sev.error, .log-row .sev.exception { background: var(--err); }
  .log-row .msg { flex: 1; overflow: hidden; text-overflow: ellipsis; }
  .log-row.error .msg, .log-row.exception .msg { color: var(--err); }
  .log-row.warning .msg { color: var(--warn); }
  .log-row.selected .msg { color: var(--selected-fg); }
  .count-badge {
    background: var(--badge-bg); color: var(--badge-fg);
    border-radius: 9px; padding: 0 6px; font-size: 10px; flex-shrink: 0;
  }
  .detail-pane {
    height: 38%; min-height: 95px; border-top: 1px solid var(--border);
    overflow-y: auto; padding: 8px 12px;
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: var(--vscode-editor-font-size, 12px);
    line-height: 1.45; white-space: pre-wrap; word-break: break-word;
    display: none; position: relative;
  }
  .detail-pane.visible { display: block; }
  .detail-actions {
    position: sticky; top: 0; float: right; margin-left: 8px;
  }
  .detail-headline.error, .detail-headline.exception {
    color: var(--err);
  }
  .detail-headline.warning {
    color: var(--warn);
  }
  .detail-stack {
    margin-top: 6px;
    color: var(--muted);
  }
  a.stack-link {
    color: var(--link); text-decoration: underline; cursor: pointer;
  }
  .empty-state {
    padding: 24px; text-align: center; color: var(--muted); font-size: 12px;
  }
</style>
</head>
<body>
  <div class="toolbar">
    <button id="btnClear" class="pill" title="Clear Unity Console">Clear</button>
    <button id="btnCollapse" class="pill" title="Collapse identical messages">Collapse</button>
    <button id="btnClearOnPlay" class="pill" title="Clear console automatically when entering Play Mode">Clear on Play</button>
    <input id="searchInput" class="search" type="text" placeholder="Filter logs & stack traces..." />
    <button id="btnInfo" class="pill active"><span class="dot info"></span><span id="cntInfo">0</span></button>
    <button id="btnWarn" class="pill active"><span class="dot warn"></span><span id="cntWarn">0</span></button>
    <button id="btnErr" class="pill active"><span class="dot err"></span><span id="cntErr">0</span></button>
    <span class="status-badge"><span id="connDot" class="dot offline"></span><span id="connLabel">Unity Offline</span></span>
  </div>
  <div class="workspace">
    <div id="logList" class="log-list"></div>
    <div id="detailPane" class="detail-pane"></div>
  </div>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  let entries = [];
  let prefs = { collapse: false, clearOnPlay: true, showInfo: true, showWarning: true, showError: true };
  let filterQuery = '';
  let selectedKey = null;
  let bridgeStatus = 'offline';
  let unityState = {};

  const elList = document.getElementById('logList');
  const elDetail = document.getElementById('detailPane');
  const btnClear = document.getElementById('btnClear');
  const btnCollapse = document.getElementById('btnCollapse');
  const btnClearOnPlay = document.getElementById('btnClearOnPlay');
  const btnInfo = document.getElementById('btnInfo');
  const btnWarn = document.getElementById('btnWarn');
  const btnErr = document.getElementById('btnErr');
  const cntInfo = document.getElementById('cntInfo');
  const cntWarn = document.getElementById('cntWarn');
  const cntErr = document.getElementById('cntErr');
  const searchInput = document.getElementById('searchInput');
  const connDot = document.getElementById('connDot');
  const connLabel = document.getElementById('connLabel');

  function syncToolbarState() {
    btnCollapse.classList.toggle('active', prefs.collapse);
    btnClearOnPlay.classList.toggle('active', prefs.clearOnPlay);
    btnInfo.classList.toggle('active', prefs.showInfo);
    btnWarn.classList.toggle('active', prefs.showWarning);
    btnErr.classList.toggle('active', prefs.showError);

    connDot.className = 'dot ' + (bridgeStatus === 'connected' ? 'online' : bridgeStatus === 'reloading' || bridgeStatus === 'connecting' ? 'reload' : 'offline');
    if (bridgeStatus === 'connected') {
      connLabel.textContent = unityState.isPlaying ? 'Play Mode' : unityState.isCompiling ? 'Compiling...' : 'Connected';
    } else if (bridgeStatus === 'reloading') {
      connLabel.textContent = 'Reloading...';
    } else {
      connLabel.textContent = 'Unity Offline';
    }
  }

  function savePrefs() {
    syncToolbarState();
    vscode.postMessage({ type: 'updatePrefs', ...prefs });
    render();
  }

  btnClear.addEventListener('click', () => vscode.postMessage({ type: 'clear' }));
  btnCollapse.addEventListener('click', () => { prefs.collapse = !prefs.collapse; savePrefs(); });
  btnClearOnPlay.addEventListener('click', () => { prefs.clearOnPlay = !prefs.clearOnPlay; savePrefs(); });
  btnInfo.addEventListener('click', () => { prefs.showInfo = !prefs.showInfo; savePrefs(); });
  btnWarn.addEventListener('click', () => { prefs.showWarning = !prefs.showWarning; savePrefs(); });
  btnErr.addEventListener('click', () => { prefs.showError = !prefs.showError; savePrefs(); });
  searchInput.addEventListener('input', () => { filterQuery = searchInput.value.trim().toLowerCase(); render(); });

  const COMPILER_DIAG_RE =
    /((?:Assets|Packages|Library)[\\\\/][^\\s():]+\\.(?:cs|shader|compute|hlsl|cginc|uxml|uss|asmdef|asmref))\\((\\d+)(?:,(\\d+))?\\)/g;
  const AT_PAREN_FRAME_RE =
    /\\(at\\s+([^()\\r\\n]+?\\.(?:cs|shader|compute|hlsl|cginc)):(\\d+)\\)/g;
  const IN_COLON_FRAME_RE =
    /\\bin\\s+([^\\r\\n]+?\\.(?:cs|shader|compute|hlsl|cginc)):(\\d+)\\b/g;

  function tokenizeLineLazy(lineText) {
    const str = String(lineText || '');
    if (!str) return [{ type: 'text', text: '' }];
    const matches = [];
    const collect = (regex, extractFn) => {
      regex.lastIndex = 0;
      let m;
      while ((m = regex.exec(str)) !== null) {
        const info = extractFn(m);
        if (!info) continue;
        const overlaps = matches.some((ex) => !(info.end <= ex.start || info.start >= ex.end));
        if (!overlaps) matches.push(info);
      }
    };
    collect(COMPILER_DIAG_RE, (m) => ({
      start: m.index,
      end: m.index + m[0].length,
      linkText: m[0],
      rawPath: m[1],
      line: Number(m[2]) || 1,
      column: Number(m[3]) || 1
    }));
    collect(AT_PAREN_FRAME_RE, (m) => {
      const inner = m[1] + ':' + m[2];
      const off = m[0].indexOf(inner);
      const start = m.index + (off >= 0 ? off : 0);
      return { start, end: start + inner.length, linkText: inner, rawPath: m[1], line: Number(m[2]) || 1, column: 1 };
    });
    collect(IN_COLON_FRAME_RE, (m) => {
      const inner = m[1] + ':' + m[2];
      const off = m[0].indexOf(inner);
      const start = m.index + (off >= 0 ? off : 0);
      return { start, end: start + inner.length, linkText: inner, rawPath: m[1].trim(), line: Number(m[2]) || 1, column: 1 };
    });
    if (matches.length === 0) return [{ type: 'text', text: str }];
    matches.sort((a, b) => a.start - b.start);
    const segs = [];
    let cur = 0;
    for (const hit of matches) {
      if (hit.start > cur) segs.push({ type: 'text', text: str.slice(cur, hit.start) });
      segs.push({ type: 'link', text: hit.linkText, rawPath: hit.rawPath, line: hit.line, column: hit.column });
      cur = hit.end;
    }
    if (cur < str.length) segs.push({ type: 'text', text: str.slice(cur) });
    return segs;
  }

  let rafScheduled = false;
  let pendingIncrementalEntries = [];
  let forceFullRender = false;
  let infoCount = 0;
  let warnCount = 0;
  let errCount = 0;

  function recomputeSeverityCounts() {
    infoCount = 0;
    warnCount = 0;
    errCount = 0;
    for (const e of entries) {
      if (isErrorLevel(e.level)) errCount++;
      else if (e.level === 'warning') warnCount++;
      else infoCount++;
    }
    cntInfo.textContent = String(infoCount);
    cntWarn.textContent = String(warnCount);
    cntErr.textContent = String(errCount);
  }

  function adjustSeverityCount(lvl, delta) {
    if (isErrorLevel(lvl)) errCount = Math.max(0, errCount + delta);
    else if (lvl === 'warning') warnCount = Math.max(0, warnCount + delta);
    else infoCount = Math.max(0, infoCount + delta);
  }

  function flushSeverityCountLabels() {
    cntInfo.textContent = String(infoCount);
    cntWarn.textContent = String(warnCount);
    cntErr.textContent = String(errCount);
  }

  function matchesCurrentFilters(e) {
    if (isErrorLevel(e.level) && !prefs.showError) return false;
    if (e.level === 'warning' && !prefs.showWarning) return false;
    if (e.level === 'info' && !prefs.showInfo) return false;
    if (filterQuery) {
      const hay = (e.message + '\\n' + e.stackTrace).toLowerCase();
      if (!hay.includes(filterQuery)) return false;
    }
    return true;
  }

  function createLogRowElement(item) {
    const row = document.createElement('div');
    row.className = 'log-row ' + item.level + (item.key === selectedKey ? ' selected' : '');
    row.dataset.key = item.key;

    const sev = document.createElement('span');
    sev.className = 'sev ' + item.level;
    row.appendChild(sev);

    const time = document.createElement('span');
    time.className = 'time';
    time.textContent = '[' + item.timestamp + ']';
    row.appendChild(time);

    const msg = document.createElement('span');
    msg.className = 'msg';
    msg.textContent = item.firstLine || '(empty message)';
    row.appendChild(msg);

    if (item.count > 1) {
      const badge = document.createElement('span');
      badge.className = 'count-badge';
      badge.textContent = String(item.count);
      row.appendChild(badge);
    }

    row.addEventListener('click', () => {
      selectedKey = selectedKey === item.key ? null : item.key;
      const prevSelected = elList.querySelector('.log-row.selected');
      if (prevSelected) prevSelected.classList.remove('selected');
      if (selectedKey === item.key) {
        row.classList.add('selected');
        renderDetail(item);
      } else {
        renderDetail(null);
      }
    });

    row.addEventListener('dblclick', () => {
      if (item.primaryLoc) {
        vscode.postMessage({
          type: 'openLocation',
          rawPath: item.primaryLoc.rawPath,
          line: item.primaryLoc.line,
          column: item.primaryLoc.column || 1
        });
      }
    });

    return row;
  }

  function scheduleRender(full = true) {
    if (full) {
      forceFullRender = true;
      pendingIncrementalEntries = [];
    }
    if (rafScheduled) return;
    rafScheduled = true;
    requestAnimationFrame(() => {
      rafScheduled = false;
      if (forceFullRender || prefs.collapse) {
        forceFullRender = false;
        pendingIncrementalEntries = [];
        renderFull();
      } else if (pendingIncrementalEntries.length > 0) {
        const batch = pendingIncrementalEntries;
        pendingIncrementalEntries = [];
        appendIncremental(batch);
      }
    });
  }

  function render() {
    scheduleRender(true);
  }

  function isErrorLevel(lvl) {
    return lvl === 'error' || lvl === 'exception';
  }

  function renderSegmentedLines(container, tokenizedLines) {
    tokenizedLines.forEach((segments, idx) => {
      if (idx > 0) container.appendChild(document.createTextNode('\\n'));
      segments.forEach((seg) => {
        if (seg.type === 'link') {
          const a = document.createElement('a');
          a.className = 'stack-link';
          a.textContent = seg.text;
          a.title = 'Open ' + seg.rawPath + ':' + seg.line;
          a.addEventListener('click', (ev) => {
            ev.stopPropagation();
            vscode.postMessage({ type: 'openLocation', rawPath: seg.rawPath, line: seg.line, column: seg.column || 1 });
          });
          container.appendChild(a);
        } else {
          container.appendChild(document.createTextNode(seg.text));
        }
      });
    });
  }

  function renderDetail(item) {
    elDetail.innerHTML = '';
    if (!item) {
      elDetail.classList.remove('visible');
      return;
    }
    elDetail.classList.add('visible');

    const actionsDiv = document.createElement('div');
    actionsDiv.className = 'detail-actions';
    const copyBtn = document.createElement('button');
    copyBtn.className = 'pill';
    copyBtn.textContent = 'Copy';
    copyBtn.addEventListener('click', () => {
      const full = item.message + (item.stackTrace ? '\\n' + item.stackTrace : '');
      vscode.postMessage({ type: 'copyText', text: full });
    });
    actionsDiv.appendChild(copyBtn);
    elDetail.appendChild(actionsDiv);

    const allMsgLines =
      item.tokenizedMessageLines && item.tokenizedMessageLines.length > 0
        ? item.tokenizedMessageLines
        : String(item.message || '').split(/\\r?\\n/).map((l) => tokenizeLineLazy(l));
    const stackLinesTokenized =
      item.tokenizedStackLines && item.tokenizedStackLines.length > 0
        ? item.tokenizedStackLines
        : item.stackTrace
          ? String(item.stackTrace).split(/\\r?\\n/).filter((l) => l.trim().length > 0).map((l) => tokenizeLineLazy(l))
          : [];

    // Split leading headline/message lines from any embedded C# exception '  at ...' stack lines
    let embeddedStackStart = -1;
    for (let i = 1; i < allMsgLines.length; i++) {
      const rawLineText = allMsgLines[i].map((s) => s.text || '').join('');
      if (/^\\s*at\\s+/.test(rawLineText)) {
        embeddedStackStart = i;
        break;
      }
    }

    const headlineLines =
      embeddedStackStart > 0 ? allMsgLines.slice(0, embeddedStackStart) : allMsgLines;
    const embeddedStackLines =
      embeddedStackStart > 0 ? allMsgLines.slice(embeddedStackStart) : [];

    const msgBlock = document.createElement('div');
    msgBlock.className = 'detail-headline ' + (item.level || 'info');
    renderSegmentedLines(msgBlock, headlineLines);
    elDetail.appendChild(msgBlock);

    const combinedStackLines = [
      ...embeddedStackLines,
      ...stackLinesTokenized
    ];
    if (combinedStackLines.length > 0) {
      const sep = document.createElement('div');
      sep.className = 'detail-stack';
      renderSegmentedLines(sep, combinedStackLines);
      elDetail.appendChild(sep);
    }
  }

  function appendIncremental(batch) {
    flushSeverityCountLabels();
    const wasAtBottom = elList.scrollHeight - elList.scrollTop - elList.clientHeight < 28;
    const emptyEl = elList.querySelector('.empty-state');

    const frag = document.createDocumentFragment();
    let appendedCount = 0;

    for (const e of batch) {
      if (!matchesCurrentFilters(e)) continue;
      const item = { ...e, key: String(e.id), count: 1 };
      frag.appendChild(createLogRowElement(item));
      appendedCount++;
    }

    if (appendedCount === 0) {
      return;
    }

    if (emptyEl) {
      emptyEl.remove();
    }

    elList.appendChild(frag);
    while (elList.childElementCount > ${MAX_CONSOLE_ENTRIES}) {
      elList.removeChild(elList.firstElementChild);
    }

    if (wasAtBottom) {
      elList.scrollTop = elList.scrollHeight;
    }
  }

  function renderFull() {
    recomputeSeverityCounts();

    const wasAtBottom = elList.scrollHeight - elList.scrollTop - elList.clientHeight < 28;

    const visibleItems = [];
    const collapsedMap = new Map();

    for (const e of entries) {
      if (!matchesCurrentFilters(e)) continue;

      if (prefs.collapse) {
        const cKey = e.level + '|' + e.message + '|' + e.stackTrace;
        if (collapsedMap.has(cKey)) {
          const existing = collapsedMap.get(cKey);
          existing.count++;
          existing.timestamp = e.timestamp;
        } else {
          const clone = { ...e, key: cKey, count: 1 };
          collapsedMap.set(cKey, clone);
          visibleItems.push(clone);
        }
      } else {
        visibleItems.push({ ...e, key: String(e.id), count: 1 });
      }
    }

    elList.innerHTML = '';
    if (visibleItems.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = entries.length === 0
        ? (bridgeStatus === 'connected' ? 'No Unity console messages.' : 'Connect to Unity Editor to stream live Debug.Log, Warning, and Error messages.')
        : 'No console messages match the current filters.';
      elList.appendChild(empty);
      renderDetail(null);
      return;
    }

    let activeSelectedObj = null;
    const frag = document.createDocumentFragment();

    for (const item of visibleItems) {
      if (item.key === selectedKey) activeSelectedObj = item;
      frag.appendChild(createLogRowElement(item));
    }

    elList.appendChild(frag);
    renderDetail(activeSelectedObj);

    if (wasAtBottom) {
      elList.scrollTop = elList.scrollHeight;
    }
  }

  function ingestBatch(batch) {
    if (!Array.isArray(batch) || batch.length === 0) return;
    for (const entry of batch) {
      entries.push(entry);
      adjustSeverityCount(entry.level, 1);
      if (entries.length > ${MAX_CONSOLE_ENTRIES}) {
        const dropped = entries.shift();
        if (dropped) adjustSeverityCount(dropped.level, -1);
      }
      if (!forceFullRender && !prefs.collapse) {
        pendingIncrementalEntries.push(entry);
      }
    }
    scheduleRender(prefs.collapse);
  }

  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg) return;
    if (msg.type === 'initSnapshot') {
      entries = Array.isArray(msg.entries) ? msg.entries : [];
      prefs = { ...prefs, ...(msg.prefs || {}) };
      bridgeStatus = msg.status || 'offline';
      unityState = msg.state || {};
      syncToolbarState();
      forceFullRender = false;
      pendingIncrementalEntries = [];
      renderFull();
      elList.scrollTop = elList.scrollHeight;
    } else if (msg.type === 'logsAppended') {
      ingestBatch(msg.entries);
    } else if (msg.type === 'logAppended') {
      ingestBatch([msg.entry]);
    } else if (msg.type === 'logsCleared') {
      entries = [];
      selectedKey = null;
      infoCount = 0;
      warnCount = 0;
      errCount = 0;
      scheduleRender(true);
    } else if (msg.type === 'bridgeStatus') {
      bridgeStatus = msg.status || 'offline';
      unityState = msg.state || {};
      syncToolbarState();
      if (entries.length === 0) scheduleRender(true);
    }
  });

  vscode.postMessage({ type: 'ready' });
</script>
</body>
</html>`;
  }

  dispose() {
    this._clearPendingWebviewBatch();
    this._bridge.removeListener('log', this._onLog);
    this._bridge.removeListener('logHistory', this._onLogHistory);
    this._bridge.removeListener('logCleared', this._onLogCleared);
    this._bridge.removeListener('connectionChanged', this._onConnChanged);
  }
}

module.exports = {
  UnityConsoleViewProvider
};
