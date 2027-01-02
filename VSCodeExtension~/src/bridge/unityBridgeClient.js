const EventEmitter = require('events');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { readJsonSafe, normalizeFsPath } = require('../upmIndexLoader');
const { computeProjectRootHash } = require('../worktree/worktreeUtils');

const BRIDGE_REL_PATH = path.join('Library', 'Monocle', 'bridge.json');
const V1_VERIFY_RPC_ID = -9001;

function tryUnlinkStaleBridgeFile(bridgePath) {
  try {
    if (bridgePath && fs.existsSync(bridgePath)) {
      fs.unlinkSync(bridgePath);
    }
  } catch {
    // Ignore EACCES / ENOENT
  }
}

function isProcessAlive(pid) {
  if (!pid || typeof pid !== 'number' || pid <= 0) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means the process exists under another permission context
    return Boolean(err && err.code === 'EPERM');
  }
}

let _cachedPidNamespaceIsolated = null;
let _pidNamespaceIsolatedTestOverride = null;

function setPidNamespaceIsolatedOverrideForTesting(overrideValue) {
  _pidNamespaceIsolatedTestOverride =
    typeof overrideValue === 'boolean' ? overrideValue : null;
}

/**
 * Pure evaluator for Linux PID/user-namespace isolation markers (`/.flatpak-info`,
 * `/proc/self/uid_map`, `/proc/1/comm`). Inside Flatpak IDEs, bubblewrap (`bwrap`),
 * `unshare --user --pid` AI agent sandboxes, or containers, `process.kill(hostPid, 0)`
 * returns `ESRCH` even while the host Unity Editor is running.
 *
 * @param {{ platform?: string, hasFlatpakInfo?: boolean, comm1?: string, uidMap?: string }} snapshot
 * @returns {boolean}
 */
function evaluatePidNamespaceIsolation(snapshot) {
  if (!snapshot || snapshot.platform !== 'linux') return false;
  if (snapshot.hasFlatpakInfo) return true;

  if (typeof snapshot.uidMap === 'string' && snapshot.uidMap.trim()) {
    const firstLine = snapshot.uidMap.trim().split(/\r?\n/)[0].trim();
    const parts = firstLine.split(/\s+/);
    if (parts.length >= 3) {
      const mappedCount = Number(parts[2]);
      if (Number.isFinite(mappedCount) && mappedCount > 0 && mappedCount < 65536) {
        return true;
      }
    }
  }

  if (typeof snapshot.comm1 === 'string' && snapshot.comm1.trim()) {
    const initName = snapshot.comm1.trim().toLowerCase();
    if (initName !== 'systemd' && initName !== 'init') {
      return true;
    }
  }

  return false;
}

function isPidNamespaceIsolated(snapshotOverride = null) {
  if (snapshotOverride) {
    return evaluatePidNamespaceIsolation(snapshotOverride);
  }
  if (typeof _pidNamespaceIsolatedTestOverride === 'boolean') {
    return _pidNamespaceIsolatedTestOverride;
  }
  if (_cachedPidNamespaceIsolated !== null) {
    return _cachedPidNamespaceIsolated;
  }
  if (process.platform !== 'linux') {
    _cachedPidNamespaceIsolated = false;
    return false;
  }

  let hasFlatpakInfo = false;
  let comm1 = '';
  let uidMap = '';
  try {
    hasFlatpakInfo = fs.existsSync('/.flatpak-info');
  } catch {}
  try {
    comm1 = fs.readFileSync('/proc/1/comm', 'utf8').trim();
  } catch {}
  try {
    uidMap = fs.readFileSync('/proc/self/uid_map', 'utf8').trim();
  } catch {}

  _cachedPidNamespaceIsolated = evaluatePidNamespaceIsolation({
    platform: 'linux',
    hasFlatpakInfo,
    comm1,
    uidMap
  });
  return _cachedPidNamespaceIsolated;
}

/**
 * Pure Node.js full-duplex NDJSON client for `MonocleBridgeServer` (`127.0.0.1:<ephemeralPort>`).
 * Handles token authentication, Domain Reload transitions (`reloading` -> instant reconnect),
 * stale PID detection, RPC request/response correlation, and real-time Unity push events.
 *
 * Emitted events:
 *  - `'connectionChanged'` `({ status: 'offline'|'connecting'|'connected'|'reloading', state })`
 *  - `'state'` `(unityState)`
 *  - `'log'` `(logEntry)`
 *  - `'logHistory'` `(entries[])`
 *  - `'logCleared'` `()`
 *  - `'testsInvalidated'` `()`
 *  - `'testRunStarted'` `(data)`
 *  - `'testStarted'` `(data)`
 *  - `'testFinished'` `(data)`
 *  - `'testRunFinished'` `(data)`
 */
class UnityBridgeClient extends EventEmitter {
  /**
   * @param {{ pollIntervalMs?: number, reloadRetryMs?: number }} [options]
   */
  constructor(options = {}) {
    super();
    this._pollIntervalMs = options.pollIntervalMs || 1800;
    this._reloadRetryMs = options.reloadRetryMs || 250;

    this._projectRoot = null;
    this._expectedProjectRootHash = '';
    this._disposed = false;

    /** @type {'offline' | 'connecting' | 'connected' | 'reloading'} */
    this._status = 'offline';
    this._unityState = {
      unityVersion: '',
      isPlaying: false,
      isPaused: false,
      isCompiling: false,
      isUpdating: false,
      scriptCompilationFailed: false,
      isRunningTests: false,
      hasTestFramework: false
    };
    this._localTestRunActive = false;

    /** @type {net.Socket | null} */
    this._socket = null;
    this._activePort = 0;
    this._activeToken = '';
    this._recvBuffer = '';
    this._nextRpcId = 1;
    /** @type {Map<number, { resolve: Function, reject: Function, timer: NodeJS.Timeout }>} */
    this._pendingRpcs = new Map();

    this._dirWatcher = null;
    this._pollTimer = null;
    this._reconnectTimer = null;
    this._autoRefreshTimer = null;
  }

  getStatus() {
    return this._status;
  }

  isConnected() {
    return this._status === 'connected';
  }

  getUnityState() {
    return { ...this._unityState };
  }

  getProjectRoot() {
    return this._projectRoot;
  }

  /**
   * Bind the client to a Unity project root (or `null` to disconnect).
   * @param {string | null} projectRoot
   */
  setProjectRoot(projectRoot) {
    const nextRoot = projectRoot ? normalizeFsPath(projectRoot) : null;
    if (this._projectRoot === nextRoot) {
      if (nextRoot && !this.isConnected()) {
        this.tryConnect();
      }
      return;
    }

    this._closeWatchers();
    this._teardownSocket('Project changed');
    this._projectRoot = nextRoot;
    this._expectedProjectRootHash = nextRoot ? computeProjectRootHash(nextRoot) : '';

    if (!nextRoot || this._disposed) {
      this._setStatus('offline');
      return;
    }

    this._setupWatchers();
    this.tryConnect();
  }

  _setupWatchers() {
    if (!this._projectRoot || this._disposed) return;

    const ensureDirWatch = () => {
      if (!this._projectRoot || this._disposed || this._dirWatcher) return;
      const monocleDir = path.join(this._projectRoot, 'Library', 'Monocle');
      if (fs.existsSync(monocleDir)) {
        try {
          this._dirWatcher = fs.watch(monocleDir, (_evt, filename) => {
            if (!filename || String(filename).includes('bridge.json')) {
              this._scheduleReconnect(60);
            }
          });
          this._dirWatcher.on('error', () => {
            this._closeDirWatcher();
          });
        } catch {
          this._dirWatcher = null;
        }
      }
    };

    ensureDirWatch();

    this._pollTimer = setInterval(() => {
      if (this._disposed) return;
      ensureDirWatch();
      if (this._status !== 'connected' && this._status !== 'connecting') {
        this.tryConnect();
      }
    }, this._pollIntervalMs);

    if (typeof this._pollTimer.unref === 'function') {
      this._pollTimer.unref();
    }
  }

  _closeDirWatcher() {
    if (this._dirWatcher) {
      try {
        this._dirWatcher.close();
      } catch {
        // Ignore
      }
      this._dirWatcher = null;
    }
  }

  _closeWatchers() {
    this._closeDirWatcher();
    if (this._pollTimer) {
      clearInterval(this._pollTimer);
      this._pollTimer = null;
    }
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
  }

  _scheduleReconnect(delayMs) {
    if (this._disposed || !this._projectRoot) return;
    if (this._reconnectTimer) clearTimeout(this._reconnectTimer);
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      this.tryConnect();
    }, delayMs);
  }

  _setStatus(nextStatus) {
    if (this._status === nextStatus) return;
    this._status = nextStatus;
    if (nextStatus === 'offline') {
      this._unityState.isRunningTests = false;
    }
    this.emit('connectionChanged', {
      status: this._status,
      state: this.getUnityState(),
      statusChanged: true
    });
  }

  _updateUnityState(partial) {
    if (!partial || typeof partial !== 'object') return;
    this._unityState = {
      unityVersion:
        typeof partial.unityVersion === 'string'
          ? partial.unityVersion
          : this._unityState.unityVersion,
      isPlaying:
        typeof partial.isPlaying === 'boolean'
          ? partial.isPlaying
          : this._unityState.isPlaying,
      isPaused:
        typeof partial.isPaused === 'boolean'
          ? partial.isPaused
          : this._unityState.isPaused,
      isCompiling:
        typeof partial.isCompiling === 'boolean'
          ? partial.isCompiling
          : this._unityState.isCompiling,
      isUpdating:
        typeof partial.isUpdating === 'boolean'
          ? partial.isUpdating
          : this._unityState.isUpdating,
      scriptCompilationFailed:
        typeof partial.scriptCompilationFailed === 'boolean'
          ? partial.scriptCompilationFailed
          : this._unityState.scriptCompilationFailed,
      isRunningTests:
        typeof partial.isRunningTests === 'boolean'
          ? partial.isRunningTests
          : this._unityState.isRunningTests,
      hasTestFramework:
        typeof partial.hasTestFramework === 'boolean'
          ? partial.hasTestFramework
          : this._unityState.hasTestFramework
    };
    this.emit('state', this.getUnityState());
    this.emit('connectionChanged', {
      status: this._status,
      state: this.getUnityState(),
      statusChanged: false
    });
  }

  isTestRunActive() {
    return Boolean(this._localTestRunActive || this._unityState.isRunningTests);
  }

  setTestRunActive(active) {
    this._localTestRunActive = Boolean(active);
    if (!active) {
      this._unityState.isRunningTests = false;
    }
  }

  /**
   * Attempt to read `Library/Monocle/bridge.json` and establish an authenticated loopback socket.
   */
  tryConnect() {
    if (this._disposed || !this._projectRoot) return;

    const bridgePath = path.join(this._projectRoot, BRIDGE_REL_PATH);
    const meta = readJsonSafe(bridgePath);

    if (!meta || typeof meta !== 'object') {
      this._teardownSocket('Bridge metadata missing');
      this._setStatus('offline');
      return;
    }

    const expectedHash =
      this._expectedProjectRootHash || computeProjectRootHash(this._projectRoot);
    this._expectedProjectRootHash = expectedHash;

    // 1. Schema v2 Worktree Fence: reject & purge cloned golden Library/Monocle/bridge.json from another worktree
    const hasSchemaV2Hash =
      typeof meta.projectRootHash === 'string' && meta.projectRootHash.trim().length > 0;
    if (hasSchemaV2Hash && meta.projectRootHash.trim().toLowerCase() !== expectedHash) {
      tryUnlinkStaleBridgeFile(bridgePath);
      this._teardownSocket('Stale golden clone bridge.json from another worktree');
      this._setStatus('offline');
      return;
    }

    // 1b. Legacy v1 pre-socket check: if v1 bridge.json explicitly records another projectRoot, fence immediately
    if (!hasSchemaV2Hash) {
      const v1MetaRoot =
        typeof meta.projectRootRealpath === 'string' && meta.projectRootRealpath.trim()
          ? meta.projectRootRealpath.trim()
          : typeof meta.projectRoot === 'string' && meta.projectRoot.trim()
            ? meta.projectRoot.trim()
            : '';
      if (v1MetaRoot && computeProjectRootHash(v1MetaRoot) !== expectedHash) {
        tryUnlinkStaleBridgeFile(bridgePath);
        this._teardownSocket('Stale legacy v1 bridge.json from another worktree');
        this._setStatus('offline');
        return;
      }
    }

    // 2. Process liveness gate before opening sockets or retry loops.
    //    Skip unlinking when running inside an isolated Linux PID/user namespace (e.g. Flatpak IDEs
    //    or sandboxed AI agent CLI tools) where host Unity PIDs are not visible to `process.kill(pid, 0)`.
    if (meta.pid && !isPidNamespaceIsolated() && !isProcessAlive(Number(meta.pid))) {
      tryUnlinkStaleBridgeFile(bridgePath);
      this._teardownSocket('Unity Editor process exited');
      this._setStatus('offline');
      return;
    }

    if (meta.unityVersion && !this._unityState.unityVersion) {
      this._unityState.unityVersion = String(meta.unityVersion);
    }

    if (meta.status === 'domainReload' || meta.status === 'restart') {
      this._teardownSocket('Unity Domain Reload in progress');
      this._setStatus('reloading');
      this._scheduleReconnect(this._reloadRetryMs);
      return;
    }

    const port = Number(meta.port);
    const token = typeof meta.sessionToken === 'string' ? meta.sessionToken : '';
    if (!port || port <= 0 || !token) {
      this._teardownSocket('Invalid bridge metadata');
      this._setStatus('offline');
      return;
    }

    // Already connected or connecting to this exact port & session token
    if (
      this._socket &&
      this._activePort === port &&
      this._activeToken === token &&
      (this._status === 'connected' || this._status === 'connecting')
    ) {
      return;
    }

    this._teardownSocket('Rebinding to updated Unity bridge session');
    this._activePort = port;
    this._activeToken = token;
    if (this._status !== 'reloading') {
      this._setStatus('connecting');
    }

    const sock = net.createConnection({ host: '127.0.0.1', port });
    sock.setNoDelay(true);
    sock.setEncoding('utf8');
    sock._monocleVerified = Boolean(hasSchemaV2Hash);
    sock._monocleDeferredEvents = [];
    this._socket = sock;
    this._recvBuffer = '';

    let handshakeTimeout = setTimeout(() => {
      if (this._socket === sock && this._status !== 'connected') {
        sock.destroy(new Error('Handshake timed out'));
      }
    }, 4500);

    sock.on('connect', () => {
      if (this._socket !== sock) return;
      this._sendRawLine(sock, {
        type: 'hello',
        token
      });
    });

    sock.on('data', (chunk) => {
      if (this._socket !== sock) return;
      this._recvBuffer += chunk;
      let nlIdx;
      while ((nlIdx = this._recvBuffer.indexOf('\n')) >= 0) {
        const line = this._recvBuffer.slice(0, nlIdx).trim();
        this._recvBuffer = this._recvBuffer.slice(nlIdx + 1);
        if (!line) continue;
        this._handleIncomingLine(sock, line, {
          bridgePath,
          expectedHash,
          hasSchemaV2Hash,
          onWelcomeVerified: () => {
            if (handshakeTimeout) {
              clearTimeout(handshakeTimeout);
              handshakeTimeout = null;
            }
          }
        });
      }
    });

    sock.on('error', () => {
      // Handled in close
    });

    sock.on('close', () => {
      if (handshakeTimeout) {
        clearTimeout(handshakeTimeout);
        handshakeTimeout = null;
      }
      if (this._socket !== sock) return;
      this._socket = null;
      this._rejectAllPendingRpcs('Connection to Unity Editor closed.');

      if (this._disposed) return;

      if (this._status === 'reloading') {
        this._scheduleReconnect(this._reloadRetryMs);
      } else {
        // Re-check bridge.json immediately in case Unity wrote status="domainReload"
        const latestMeta = this._projectRoot
          ? readJsonSafe(path.join(this._projectRoot, BRIDGE_REL_PATH))
          : null;
        const latestMatchesRoot =
          latestMeta &&
          (!latestMeta.projectRootHash ||
            String(latestMeta.projectRootHash).trim().toLowerCase() ===
              this._expectedProjectRootHash);
        if (
          latestMeta &&
          latestMatchesRoot &&
          (latestMeta.status === 'domainReload' || latestMeta.status === 'restart') &&
          (!latestMeta.pid || isPidNamespaceIsolated() || isProcessAlive(Number(latestMeta.pid)))
        ) {
          this._setStatus('reloading');
          this._scheduleReconnect(this._reloadRetryMs);
        } else {
          this._setStatus('offline');
        }
      }
    });
  }

  _sendRawLine(sock, payload) {
    try {
      sock.write(`${JSON.stringify(payload)}\n`, 'utf8');
    } catch {
      // Socket closed
    }
  }

  _handleIncomingLine(sock, line, verifyCtx) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    const onWelcomeVerified =
      typeof verifyCtx === 'function'
        ? verifyCtx
        : (verifyCtx && verifyCtx.onWelcomeVerified) || (() => {});

    // 1. Handshake responses
    if (msg.type === 'welcome') {
      if (verifyCtx && typeof verifyCtx === 'object' && !verifyCtx.hasSchemaV2Hash) {
        // Legacy v1 bridge.json fallback: issue a single authenticated `ping` RPC and verify projectRoot realpath
        sock._monoclePendingWelcomeState = msg.state || null;
        this._sendRawLine(sock, {
          id: V1_VERIFY_RPC_ID,
          method: 'ping',
          params: {}
        });
        return;
      }

      onWelcomeVerified();
      this._setStatus('connected');
      if (msg.state) {
        this._updateUnityState(msg.state);
      }
      return;
    }

    if (msg.type === 'error') {
      sock.destroy();
      return;
    }

    // 1b. Legacy v1 `ping` project-root verification response
    if (
      Object.prototype.hasOwnProperty.call(msg, 'id') &&
      Number(msg.id) === V1_VERIFY_RPC_ID
    ) {
      if (msg.error) {
        sock.destroy();
        return;
      }
      const pingState = msg.result && typeof msg.result === 'object' ? msg.result : {};
      const welcomeState = sock._monoclePendingWelcomeState || {};
      // Strictly verify the live server's returned projectRoot (never trusting unverified on-disk bridge.json)
      const remoteRoot =
        pingState.projectRootRealpath ||
        pingState.projectRoot ||
        welcomeState.projectRootRealpath ||
        welcomeState.projectRoot ||
        '';
      const remoteHash = remoteRoot ? computeProjectRootHash(String(remoteRoot)) : '';

      if (
        verifyCtx &&
        verifyCtx.expectedHash &&
        (!remoteHash || remoteHash !== verifyCtx.expectedHash)
      ) {
        sock._monocleDeferredEvents = [];
        tryUnlinkStaleBridgeFile(verifyCtx.bridgePath);
        if (this._socket === sock) {
          this._socket = null;
        }
        try {
          sock.destroy();
        } catch {
          // Ignore
        }
        this._setStatus('offline');
        return;
      }

      sock._monocleVerified = true;
      onWelcomeVerified();
      this._setStatus('connected');
      this._updateUnityState({ ...welcomeState, ...pingState });

      const deferred = Array.isArray(sock._monocleDeferredEvents)
        ? sock._monocleDeferredEvents.splice(0)
        : [];
      for (const deferredMsg of deferred) {
        this._dispatchServerEvent(deferredMsg);
      }
      return;
    }

    // 2. RPC responses
    if (Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== null && msg.id !== undefined) {
      const rpcId = Number(msg.id);
      const pending = this._pendingRpcs.get(rpcId);
      if (pending) {
        this._pendingRpcs.delete(rpcId);
        clearTimeout(pending.timer);
        if (msg.error) {
          pending.reject(new Error(String(msg.error)));
        } else {
          pending.resolve(msg.result);
        }
      }
      return;
    }

    // 3. Server push events (gated behind _monocleVerified so unverified v1 sockets never leak foreign events)
    if (typeof msg.event === 'string') {
      if (sock._monocleVerified === false) {
        if (Array.isArray(sock._monocleDeferredEvents) && sock._monocleDeferredEvents.length < 64) {
          sock._monocleDeferredEvents.push(msg);
        }
        return;
      }
      this._dispatchServerEvent(msg);
    }
  }

  _dispatchServerEvent(msg) {
    const data = msg.data || {};
    switch (msg.event) {
      case 'state':
        this._updateUnityState(data);
        break;

      case 'reloading':
        if (data.reason === 'quitting') {
          this._teardownSocket('Unity Editor quitting');
          this._setStatus('offline');
        } else {
          this._setStatus('reloading');
          this._scheduleReconnect(this._reloadRetryMs);
        }
        break;

      case 'log':
        this.emit('log', data);
        break;

      case 'logHistory':
        if (Array.isArray(data.entries)) {
          this.emit('logHistory', data.entries);
        }
        break;

      case 'logCleared':
        this.emit('logCleared');
        break;

      case 'testsInvalidated':
        this.emit('testsInvalidated');
        break;

      case 'testRunStarted':
        this._localTestRunActive = true;
        this._unityState.isRunningTests = true;
        this.emit(msg.event, data);
        break;

      case 'testStarted':
      case 'testFinished':
        this.emit(msg.event, data);
        break;

      case 'testRunFinished':
        this._localTestRunActive = false;
        this._unityState.isRunningTests = false;
        this.emit(msg.event, data);
        break;

      default:
        break;
    }
  }

  _rejectAllPendingRpcs(reason) {
    for (const [, pending] of this._pendingRpcs.entries()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(reason));
    }
    this._pendingRpcs.clear();
  }

  _teardownSocket(reason = 'Disconnected') {
    if (this._socket) {
      const s = this._socket;
      this._socket = null;
      try {
        s.destroy();
      } catch {
        // Ignore
      }
    }
    this._rejectAllPendingRpcs(reason);
  }

  /**
   * Send an authenticated JSON-RPC call to Unity Editor.
   * @param {string} method
   * @param {Record<string, any>} [params]
   * @param {number} [timeoutMs]
   * @returns {Promise<any>}
   */
  request(method, params = {}, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      if (!this._socket || this._status !== 'connected') {
        reject(
          new Error(
            this._status === 'reloading'
              ? 'Unity Editor is currently reloading assemblies. Try again in a moment.'
              : 'Unity Editor is not connected. Open the project in Unity with Monocle installed.'
          )
        );
        return;
      }

      const id = this._nextRpcId++;
      const timer = setTimeout(() => {
        if (this._pendingRpcs.has(id)) {
          this._pendingRpcs.delete(id);
          reject(new Error(`Unity RPC '${method}' timed out after ${timeoutMs}ms.`));
        }
      }, timeoutMs);

      this._pendingRpcs.set(id, { resolve, reject, timer });
      this._sendRawLine(this._socket, { id, method, params });
    });
  }

  ping(timeoutMs = 5000) {
    return this.request('ping', {}, timeoutMs);
  }

  refreshAssets(force = false) {
    return this.request('refresh', { force });
  }

  setPlayMode(action) {
    return this.request('setPlayMode', { action });
  }

  clearConsole() {
    return this.request('clearConsole');
  }

  pingAsset(assetPath, options = {}) {
    return this.request('pingAsset', {
      assetPath,
      gameObjectName: options.gameObjectName || undefined,
      openScene: Boolean(options.openScene)
    });
  }

  installAnalyzers() {
    return this.request('installAnalyzers', {}, 45000);
  }

  discoverTests(timeoutMs = 90000) {
    return this.request('discoverTests', {}, timeoutMs);
  }

  runTests(filterParams, timeoutMs = 120000) {
    return this.request('runTests', filterParams, timeoutMs);
  }

  getConsoleLogs(filterParams = {}) {
    return this.request('getConsoleLogs', filterParams, 10000);
  }

  getCompilationState() {
    return this.request('getCompilationState', {}, 10000);
  }

  upmSearch(searchParams = {}) {
    return this.request('upmSearch', searchParams, 65000);
  }

  upmAddAndRemove(upmParams = {}) {
    return this.request('upmAddAndRemove', upmParams, 310000);
  }

  moveOrDeleteAsset(assetParams = {}) {
    return this.request('moveOrDeleteAsset', assetParams, 20000);
  }

  syncAgents() {
    return this.request('syncAgents', {}, 25000);
  }

  syncStyleGuide(params = {}) {
    return this.request('syncStyleGuide', params, 25000);
  }

  verifyStyle(params = {}) {
    return this.request('verifyStyle', params, 25000);
  }

  prepareForExternalShutdown(timeoutMs = 120000) {
    return this.request('prepareForExternalShutdown', {}, timeoutMs);
  }

  /**
   * Debounced background AssetDatabase.Refresh() trigger after structural IDE edits
   * (creating/deleting/renaming .cs, .asmdef, .asmref, package.json, or manifest.json).
   * Skips auto-refresh during active Play Mode unless `allowDuringPlayMode` is true.
   */
  scheduleAutoRefresh({ allowDuringPlayMode = false, delayMs = 450 } = {}) {
    if (this._disposed || !this.isConnected()) return;
    if (this.isTestRunActive()) return;
    if (this._unityState.isPlaying && !allowDuringPlayMode) return;

    if (this._autoRefreshTimer) clearTimeout(this._autoRefreshTimer);
    this._autoRefreshTimer = setTimeout(() => {
      this._autoRefreshTimer = null;
      if (!this.isConnected()) return;
      if (this.isTestRunActive()) return;
      if (this._unityState.isPlaying && !allowDuringPlayMode) return;
      this.refreshAssets(false).catch(() => {
        // Best-effort background refresh
      });
    }, delayMs);
  }

  dispose() {
    this._disposed = true;
    if (this._autoRefreshTimer) {
      clearTimeout(this._autoRefreshTimer);
      this._autoRefreshTimer = null;
    }
    this._closeWatchers();
    this._teardownSocket('Extension deactivated');
    this.removeAllListeners();
  }
}

module.exports = {
  BRIDGE_REL_PATH,
  isProcessAlive,
  evaluatePidNamespaceIsolation,
  isPidNamespaceIsolated,
  setPidNamespaceIsolatedOverrideForTesting,
  tryUnlinkStaleBridgeFile,
  UnityBridgeClient
};
