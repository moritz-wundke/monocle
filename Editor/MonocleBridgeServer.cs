using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Text;
using System.Threading;
using Unity.CodeEditor;
using UnityEditor;
using UnityEditor.Compilation;
using UnityEditor.PackageManager;
using UnityEditor.PackageManager.Requests;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.SceneManagement;
using Debug = UnityEngine.Debug;

namespace MoritzWundke.Monocle.Editor
{
    public interface IMonocleTestProvider
    {
        void DiscoverTestsAsync(Action<Dictionary<string, object>> onCompleted, Action<string> onError);
        void RunTests(Dictionary<string, object> filterParams, out string runId, out string error);
    }

    [InitializeOnLoad]
    public static class MonocleBridgeServer
    {
        private const string BridgeFileRelativePath = "Library/Monocle/bridge.json";
        private const int MaxBufferedLogs = 500;

        private static readonly object ServerLock = new object();
        private static readonly object LogLock = new object();
        private static readonly List<Dictionary<string, object>> LogBuffer = new List<Dictionary<string, object>>(MaxBufferedLogs);
        private static readonly ConcurrentDictionary<int, ClientSession> ActiveClients = new ConcurrentDictionary<int, ClientSession>();
        private static readonly ConcurrentQueue<Action> MainThreadQueue = new ConcurrentQueue<Action>();
        private static readonly List<Func<bool>> ActiveMainThreadPolls = new List<Func<bool>>();

        private static TcpListener _listener;
        private static Thread _acceptThread;
        private static volatile bool _isRunning;
        private static int _port;
        private static string _sessionToken;
        private static string _projectRoot;
        private static string _projectRootRealpath;
        private static string _projectRootHash;
        private static bool _isLinkedWorktree;
        private static string _gitBranch;
        private static string _editorExecutablePath;
        private static string _activeBuildTarget;
        private static string _startedAtUtc;
        private static string _unityVersion;
        private static volatile bool _isPlaying;
        private static volatile bool _isPaused;
        private static volatile bool _isCompiling;
        private static volatile bool _isUpdating;
        private static volatile bool _scriptCompilationFailed;
        private static volatile bool _isRunningTests;
        private static volatile bool _shuttingDownOrReloading;
        private static double _nextBridgeHealthCheckTime;
        private static long _nextLogId;
        private static int _nextClientId;

        internal static string BridgeFilePathOverrideForTesting;

        private static string ResolveBridgeFilePath(string projectRoot)
        {
            if (!string.IsNullOrEmpty(BridgeFilePathOverrideForTesting))
            {
                return BridgeFilePathOverrideForTesting;
            }

            return string.IsNullOrEmpty(projectRoot)
                ? string.Empty
                : Path.Combine(projectRoot, BridgeFileRelativePath);
        }

        private static bool IsSimulatedIdeRouterTestOverrideActive() =>
            MonocleIdeRouter.EditorPathProviderOverride != null &&
            string.IsNullOrEmpty(BridgeFilePathOverrideForTesting);

        private static IMonocleTestProvider _testProvider;

        public static void SetTestRunActive(bool isRunning)
        {
            if (_isRunningTests == isRunning) return;
            _isRunningTests = isRunning;
            BroadcastStateSnapshot();
        }

        internal static bool IsRunningTests => _isRunningTests;

        public static IMonocleTestProvider TestProvider
        {
            get => _testProvider;
            set
            {
                _testProvider = value;
                BroadcastStateSnapshot();
            }
        }

        internal static bool IsRunning => _isRunning;
        internal static int Port => _port;
        internal static int ConnectedClientCount => ActiveClients.Values.Count(c => c.Authenticated);

        internal static void ApplyBridgeSetting(bool enabled)
        {
            if (!MonocleIdeRouter.IsEnabled || !enabled)
            {
                StopServer(reason: enabled ? "dormant" : "disabled", removeBridgeFile: true);
            }
            else
            {
                EnsureBridgeHealthy();
            }
        }

        /// <summary>
        /// Ensures the loopback TCP bridge is listening and <c>Library/Monocle/bridge.json</c> exists on disk
        /// (self-healing if an external tool or sandbox deleted the discovery file while Unity remained open).
        /// </summary>
        internal static void EnsureBridgeHealthy()
        {
            if (_shuttingDownOrReloading || IsSimulatedIdeRouterTestOverrideActive()) return;

            if (!MonocleIdeRouter.IsEnabled || !MonocleWorkspaceSync.IsLiveBridgeEnabled())
            {
                if (_isRunning)
                {
                    StopServer(reason: MonocleIdeRouter.IsEnabled ? "disabled" : "dormant", removeBridgeFile: true);
                }
                return;
            }

            if (!_isRunning || _listener == null)
            {
                StartServer();
                return;
            }

            lock (ServerLock)
            {
                if (_isRunning && !_shuttingDownOrReloading && !string.IsNullOrEmpty(_projectRoot))
                {
                    string bridgePath = ResolveBridgeFilePath(_projectRoot);
                    if (!string.IsNullOrEmpty(bridgePath) && !File.Exists(bridgePath))
                    {
                        WriteBridgeMetadataFile(status: "listening");
                    }
                }
            }
        }

        private sealed class ClientSession : IDisposable
        {
            private const int MaxQueuedDroppableLogMessages = 4096;

            public readonly int Id;
            public readonly TcpClient Tcp;
            public readonly StreamWriter Writer;
            public volatile bool Authenticated;

            private readonly ConcurrentQueue<(string line, bool droppableLog)> _sendQueue =
                new ConcurrentQueue<(string line, bool droppableLog)>();
            private readonly AutoResetEvent _sendSignal = new AutoResetEvent(false);
            private readonly object _flushSyncLock = new object();
            private readonly Thread _writerThread;
            private volatile bool _disposed;
            private int _queuedDroppableLogCount;

            public ClientSession(int id, TcpClient tcp, StreamWriter writer)
            {
                Id = id;
                Tcp = tcp;
                Writer = writer;
                _writerThread = new Thread(WriterLoop)
                {
                    Name = $"MonocleBridgeWriter-{id}",
                    IsBackground = true
                };
                _writerThread.Start();
            }

            public void SendJson(Dictionary<string, object> payload, bool droppableLog = false)
            {
                if (_disposed) return;
                string line = MonocleWorkspaceSync.MiniJson.Serialize(payload, pretty: false);
                SendSerializedLine(line, droppableLog);
            }

            public void SendSerializedLine(string line, bool droppableLog = false)
            {
                if (_disposed || string.IsNullOrEmpty(line)) return;

                if (droppableLog)
                {
                    int current = Interlocked.Increment(ref _queuedDroppableLogCount);
                    if (current > MaxQueuedDroppableLogMessages)
                    {
                        Interlocked.Decrement(ref _queuedDroppableLogCount);
                        return;
                    }
                }

                _sendQueue.Enqueue((line, droppableLog));
                try
                {
                    _sendSignal.Set();
                }
                catch
                {
                    // Disposed concurrently
                }
            }

            public void FlushAndSendImmediate(Dictionary<string, object> payload)
            {
                if (_disposed) return;
                string finalLine = MonocleWorkspaceSync.MiniJson.Serialize(payload, pretty: false);
                lock (_flushSyncLock)
                {
                    DrainQueueLocked();
                    Writer.WriteLine(finalLine);
                    Writer.Flush();
                }
            }

            private void WriterLoop()
            {
                try
                {
                    while (!_disposed)
                    {
                        _sendSignal.WaitOne(250);
                        if (_disposed) break;
                        lock (_flushSyncLock)
                        {
                            DrainQueueLocked();
                        }
                    }
                }
                catch
                {
                    // Socket closed or client disconnected
                    ActiveClients.TryRemove(Id, out _);
                    Dispose();
                }
            }

            private void DrainQueueLocked()
            {
                bool wroteAny = false;
                while (!_disposed && _sendQueue.TryDequeue(out var item))
                {
                    if (item.droppableLog)
                    {
                        Interlocked.Decrement(ref _queuedDroppableLogCount);
                    }
                    Writer.WriteLine(item.line);
                    wroteAny = true;
                }

                if (wroteAny)
                {
                    Writer.Flush();
                }
            }

            public void Dispose()
            {
                if (_disposed) return;
                _disposed = true;
                try { _sendSignal.Set(); } catch { }
                try { Writer?.Dispose(); } catch { }
                try { Tcp?.Close(); } catch { }
                try { _sendSignal.Dispose(); } catch { }
            }
        }

        static MonocleBridgeServer()
        {
            Application.logMessageReceivedThreaded += OnLogMessageReceivedThreaded;
            EditorApplication.update += OnEditorUpdate;
            EditorApplication.playModeStateChanged += OnPlayModeStateChanged;
            EditorApplication.pauseStateChanged += OnPauseStateChanged;
            AssemblyReloadEvents.beforeAssemblyReload += OnBeforeAssemblyReload;
            EditorApplication.quitting += OnEditorQuitting;
            CompilationPipeline.compilationStarted += OnCompilationStarted;
            CompilationPipeline.compilationFinished += OnCompilationFinished;
            MonocleIdeRouter.ActiveBackendChanged += OnActiveIdeBackendChanged;

            EditorApplication.delayCall += () =>
            {
                if (MonocleIdeRouter.IsEnabled && MonocleWorkspaceSync.IsLiveBridgeEnabled())
                {
                    EnsureBridgeHealthy();
                }
            };
        }

        private static void OnActiveIdeBackendChanged(IMonocleIdeBackend backend, MonocleEditorTarget target)
        {
            if (IsSimulatedIdeRouterTestOverrideActive()) return;

            if (!MonocleIdeRouter.IsEnabled)
            {
                StopServer(reason: "dormant", removeBridgeFile: true);
            }
            else if (MonocleWorkspaceSync.IsLiveBridgeEnabled())
            {
                EnsureBridgeHealthy();
            }
        }

        [MenuItem("Assets/Monocle/Restart Live IDE Bridge", priority = 1055)]
        public static void RestartBridgeMenu()
        {
            if (!MonocleIdeRouter.IsEnabled)
            {
                Debug.Log("[Monocle] Live IDE bridge is paused because an unsupported External Script Editor is selected.");
                return;
            }
            _shuttingDownOrReloading = false;
            StopServer(reason: "restart", removeBridgeFile: false);
            StartServer();
            Debug.Log(_isRunning
                ? $"[Monocle] Live IDE bridge listening on 127.0.0.1:{_port}."
                : "[Monocle] Live IDE bridge failed to start.");
        }

        [MenuItem("Assets/Monocle/Restart Live IDE Bridge", true)]
        private static bool ValidateRestartBridgeMenu() => MonocleIdeRouter.IsEnabled;

        public static void StartServer()
        {
            lock (ServerLock)
            {
                if (_isRunning) return;

                try
                {
                    _shuttingDownOrReloading = false;
                    _projectRoot = MonocleWorkspaceSync.GetProjectRoot();
                    _unityVersion = Application.unityVersion;
                    _startedAtUtc = DateTime.UtcNow.ToString("O", CultureInfo.InvariantCulture);
                    MonocleGitWorktreeInfo wtInfo = MonocleWorktreeManager.InspectGitWorktree(_projectRoot);
                    _projectRootRealpath = wtInfo.ProjectRootRealpath;
                    _projectRootHash = wtInfo.ProjectRootHash;
                    _isLinkedWorktree = wtInfo.IsLinkedWorktree;
                    _gitBranch = wtInfo.GitBranch;
                    RefreshCachedEditorFlags();

                    _sessionToken = Guid.NewGuid().ToString("N") + Guid.NewGuid().ToString("N");
                    _listener = new TcpListener(IPAddress.Loopback, 0);
                    _listener.Start();
                    _port = ((IPEndPoint)_listener.LocalEndpoint).Port;
                    _isRunning = true;

                    WriteBridgeMetadataFile(status: "listening");

                    _acceptThread = new Thread(AcceptLoop)
                    {
                        Name = "MonocleBridgeAccept",
                        IsBackground = true
                    };
                    _acceptThread.Start();
                }
                catch (Exception ex)
                {
                    _isRunning = false;
                    try { _listener?.Stop(); } catch { }
                    _listener = null;
                    Debug.LogWarning($"[Monocle] Could not start live IDE bridge: {ex.Message}");
                }
            }
        }

        private static void StopServer(string reason, bool removeBridgeFile)
        {
            lock (ServerLock)
            {
                if (!_isRunning && _listener == null)
                {
                    if (removeBridgeFile) DeleteBridgeMetadataFile();
                    return;
                }

                foreach (var kv in ActiveClients)
                {
                    ClientSession session = kv.Value;
                    if (session.Authenticated)
                    {
                        try
                        {
                            session.FlushAndSendImmediate(new Dictionary<string, object>
                            {
                                ["event"] = "reloading",
                                ["data"] = new Dictionary<string, object>
                                {
                                    ["reason"] = reason
                                }
                            });
                        }
                        catch
                        {
                            // Ignore closed sockets during shutdown
                        }
                    }
                }

                _isRunning = false;

                try
                {
                    _listener?.Stop();
                }
                catch
                {
                    // Ignore listener shutdown errors
                }
                _listener = null;

                foreach (var kv in ActiveClients)
                {
                    if (ActiveClients.TryRemove(kv.Key, out ClientSession session))
                    {
                        session.Dispose();
                    }
                }

                if (removeBridgeFile)
                {
                    DeleteBridgeMetadataFile();
                }
                else
                {
                    WriteBridgeMetadataFile(status: reason);
                }
            }
        }

        private static void WriteBridgeMetadataFile(string status)
        {
            try
            {
                string bridgePath = ResolveBridgeFilePath(_projectRoot);
                if (string.IsNullOrEmpty(bridgePath)) return;
                string dir = Path.GetDirectoryName(bridgePath)!;
                Directory.CreateDirectory(dir);

                string nowIso = DateTime.UtcNow.ToString("O", CultureInfo.InvariantCulture);
                var meta = new Dictionary<string, object>
                {
                    ["schemaVersion"] = 2,
                    ["protocolVersion"] = 1,
                    ["status"] = status,
                    ["host"] = "127.0.0.1",
                    ["port"] = _port,
                    ["pid"] = Process.GetCurrentProcess().Id,
                    ["sessionToken"] = _sessionToken,
                    ["unityVersion"] = _unityVersion ?? string.Empty,
                    ["editorExecutablePath"] = _editorExecutablePath ?? string.Empty,
                    ["projectRoot"] = _projectRoot,
                    ["projectRootRealpath"] = _projectRootRealpath ?? _projectRoot,
                    ["projectRootHash"] = _projectRootHash ?? string.Empty,
                    ["isLinkedWorktree"] = _isLinkedWorktree,
                    ["gitBranch"] = _gitBranch,
                    ["startedAtUtc"] = _startedAtUtc ?? nowIso,
                    ["updatedAtUtc"] = nowIso
                };

                string json = MonocleWorkspaceSync.MiniJson.Serialize(meta, pretty: true) + "\n";
                string tmpPath = bridgePath + ".tmp";
                File.WriteAllText(tmpPath, json, new UTF8Encoding(false));
                if (File.Exists(bridgePath))
                {
                    File.Delete(bridgePath);
                }
                File.Move(tmpPath, bridgePath);
            }
            catch
            {
                // Best-effort bridge discovery write
            }
        }

        private static void DeleteBridgeMetadataFile()
        {
            try
            {
                string bridgePath = ResolveBridgeFilePath(_projectRoot);
                if (string.IsNullOrEmpty(bridgePath)) return;
                if (File.Exists(bridgePath))
                {
                    File.Delete(bridgePath);
                }
            }
            catch
            {
                // Best-effort cleanup
            }
        }

        private static void AcceptLoop()
        {
            while (_isRunning)
            {
                TcpClient tcp = null;
                try
                {
                    TcpListener listener = _listener;
                    if (listener == null) break;
                    tcp = listener.AcceptTcpClient();
                    tcp.NoDelay = true;

                    int clientId = Interlocked.Increment(ref _nextClientId);
                    NetworkStream netStream = tcp.GetStream();
                    var writer = new StreamWriter(netStream, new UTF8Encoding(false)) { AutoFlush = false };
                    var session = new ClientSession(clientId, tcp, writer);
                    ActiveClients[clientId] = session;

                    var clientThread = new Thread(() => HandleClientLoop(session, netStream))
                    {
                        Name = $"MonocleBridgeClient-{clientId}",
                        IsBackground = true
                    };
                    clientThread.Start();
                }
                catch
                {
                    try { tcp?.Close(); } catch { }
                    if (!_isRunning) break;
                }
            }
        }

        private static void HandleClientLoop(ClientSession session, NetworkStream netStream)
        {
            try
            {
                // Require authentication handshake within 5 seconds
                session.Tcp.ReceiveTimeout = 5000;
                using var reader = new StreamReader(netStream, Encoding.UTF8);

                string helloLine = reader.ReadLine();
                if (string.IsNullOrWhiteSpace(helloLine))
                {
                    return;
                }

                if (MonocleWorkspaceSync.MiniJson.Deserialize(helloLine) is not Dictionary<string, object> helloMsg ||
                    !helloMsg.TryGetValue("type", out object typeObj) ||
                    !string.Equals(typeObj as string, "hello", StringComparison.Ordinal) ||
                    !helloMsg.TryGetValue("token", out object tokObj) ||
                    !string.Equals(tokObj as string, _sessionToken, StringComparison.Ordinal))
                {
                    session.SendJson(new Dictionary<string, object>
                    {
                        ["type"] = "error",
                        ["error"] = "Authentication failed."
                    });
                    return;
                }

                // Authenticated: remove read timeout for long-lived full-duplex session
                session.Tcp.ReceiveTimeout = 0;
                session.Authenticated = true;

                session.SendJson(new Dictionary<string, object>
                {
                    ["type"] = "welcome",
                    ["state"] = BuildStateDictionary()
                });

                // Replay buffered logs so early domain-reload / startup logs are immediately visible
                List<object> historyCopy;
                lock (LogLock)
                {
                    historyCopy = new List<object>(LogBuffer.Count);
                    foreach (var entry in LogBuffer)
                    {
                        historyCopy.Add(entry);
                    }
                }

                if (historyCopy.Count > 0)
                {
                    session.SendJson(new Dictionary<string, object>
                    {
                        ["event"] = "logHistory",
                        ["data"] = new Dictionary<string, object>
                        {
                            ["entries"] = historyCopy
                        }
                    });
                }

                while (_isRunning)
                {
                    string line = reader.ReadLine();
                    if (line == null) break;
                    if (string.IsNullOrWhiteSpace(line)) continue;

                    if (MonocleWorkspaceSync.MiniJson.Deserialize(line) is Dictionary<string, object> req)
                    {
                        DispatchClientRequest(session, req);
                    }
                }
            }
            catch
            {
                // Client disconnected or server stopped
            }
            finally
            {
                ActiveClients.TryRemove(session.Id, out _);
                session.Dispose();
            }
        }

        private static void DispatchClientRequest(ClientSession session, Dictionary<string, object> req)
        {
            object idObj = req.TryGetValue("id", out object rawId) ? rawId : null;
            string method = req.TryGetValue("method", out object mObj) ? mObj as string : null;
            var reqParams = req.TryGetValue("params", out object pObj) ? pObj as Dictionary<string, object> : null;

            if (string.IsNullOrEmpty(method))
            {
                SendRpcError(session, idObj, "Missing RPC method.");
                return;
            }

            if (string.Equals(method, "ping", StringComparison.Ordinal) ||
                string.Equals(method, "getState", StringComparison.Ordinal))
            {
                SendRpcResult(session, idObj, BuildStateDictionary());
                return;
            }

            if (string.Equals(method, "getConsoleLogs", StringComparison.Ordinal))
            {
                SendRpcResult(session, idObj, BuildFilteredConsoleLogsResult(reqParams ?? new Dictionary<string, object>()));
                return;
            }

            // All Unity Editor API operations execute safely on Unity's main thread
            EnqueueOnMainThread(() =>
            {
                try
                {
                    HandleMainThreadRpc(session, idObj, method, reqParams ?? new Dictionary<string, object>());
                }
                catch (Exception ex)
                {
                    SendRpcError(session, idObj, ex.Message);
                }
            });
        }

        private static void HandleMainThreadRpc(
            ClientSession session,
            object idObj,
            string method,
            Dictionary<string, object> reqParams)
        {
            switch (method)
            {
                case "refresh":
                {
                    bool force = reqParams.TryGetValue("force", out object fObj) && fObj is bool fb && fb;
                    AssetDatabase.Refresh(force ? ImportAssetOptions.ForceUpdate : ImportAssetOptions.Default);
                    try
                    {
                        CodeEditor.CurrentEditor?.SyncAll();
                    }
                    catch
                    {
                        // Ignore code editor sync failure if no external editor package is active
                    }
                    MonocleWorkspaceSync.SyncWorkspace(silent: true, slnPathOverride: null, slnContentOverride: null);
                    RefreshCachedEditorFlags();
                    BroadcastStateSnapshot();

                    SendRpcResult(session, idObj, new Dictionary<string, object>
                    {
                        ["ok"] = true,
                        ["isCompiling"] = _isCompiling
                    });
                    break;
                }

                case "setPlayMode":
                {
                    string action = reqParams.TryGetValue("action", out object aObj) && aObj is string aStr
                        ? aStr
                        : "togglePlay";

                    switch (action)
                    {
                        case "play":
                            EditorApplication.isPlaying = true;
                            break;
                        case "stop":
                            EditorApplication.isPlaying = false;
                            break;
                        case "togglePlay":
                            EditorApplication.isPlaying = !EditorApplication.isPlaying;
                            break;
                        case "pause":
                            EditorApplication.isPaused = true;
                            break;
                        case "unpause":
                            EditorApplication.isPaused = false;
                            break;
                        case "togglePause":
                            EditorApplication.isPaused = !EditorApplication.isPaused;
                            break;
                        case "step":
                            EditorApplication.Step();
                            break;
                        default:
                            SendRpcError(session, idObj, $"Unknown playMode action '{action}'.");
                            return;
                    }

                    RefreshCachedEditorFlags();
                    BroadcastStateSnapshot();
                    SendRpcResult(session, idObj, BuildStateDictionary());
                    break;
                }

                case "clearConsole":
                {
                    lock (LogLock)
                    {
                        LogBuffer.Clear();
                    }
                    TryClearUnityEditorConsole();
                    BroadcastEvent("logCleared", new Dictionary<string, object>());
                    SendRpcResult(session, idObj, new Dictionary<string, object> { ["ok"] = true });
                    break;
                }

                case "pingAsset":
                {
                    string assetPath = reqParams.TryGetValue("assetPath", out object apObj) ? apObj as string : null;
                    string gameObjectName = reqParams.TryGetValue("gameObjectName", out object goObj) ? goObj as string : null;
                    bool openSceneIfNeeded = reqParams.TryGetValue("openScene", out object osObj) && osObj is bool osb && osb;
                    bool found = false;

                    if (!string.IsNullOrEmpty(assetPath))
                    {
                        if (assetPath.EndsWith(".unity", StringComparison.OrdinalIgnoreCase) &&
                            !string.IsNullOrEmpty(gameObjectName))
                        {
                            Scene targetScene = SceneManager.GetSceneByPath(assetPath);
                            if (!targetScene.IsValid() && openSceneIfNeeded && !EditorApplication.isPlaying)
                            {
                                if (EditorSceneManager.SaveCurrentModifiedScenesIfUserWantsTo())
                                {
                                    targetScene = EditorSceneManager.OpenScene(assetPath, OpenSceneMode.Single);
                                }
                            }

                            if (targetScene.IsValid() && targetScene.isLoaded)
                            {
                                GameObject matchedGo = FindGameObjectInScene(targetScene, gameObjectName);
                                if (matchedGo != null)
                                {
                                    Selection.activeGameObject = matchedGo;
                                    EditorGUIUtility.PingObject(matchedGo);
                                    found = true;
                                }
                            }
                        }

                        if (!found)
                        {
                            UnityEngine.Object target = AssetDatabase.LoadMainAssetAtPath(assetPath);
                            if (target != null)
                            {
                                Selection.activeObject = target;
                                EditorGUIUtility.PingObject(target);
                                found = true;
                            }
                        }
                    }
                    SendRpcResult(session, idObj, new Dictionary<string, object> { ["found"] = found });
                    break;
                }

                case "installAnalyzers":
                {
                    string root = _projectRoot ?? MonocleWorkspaceSync.GetProjectRoot();
                    ThreadPool.QueueUserWorkItem(_ =>
                    {
                        if (MonocleWorkspaceSync.TryDownloadUnityAnalyzers(root, out string version, out string dlError))
                        {
                            EnqueueOnMainThread(() =>
                            {
                                try { CodeEditor.CurrentEditor?.SyncAll(); } catch { }
                                MonocleWorkspaceSync.SyncWorkspace(silent: true, slnPathOverride: null, slnContentOverride: null);
                                SendRpcResult(session, idObj, new Dictionary<string, object>
                                {
                                    ["ok"] = true,
                                    ["version"] = version
                                });
                            });
                        }
                        else
                        {
                            SendRpcError(session, idObj, dlError ?? "Failed to download Microsoft.Unity.Analyzers.");
                        }
                    });
                    break;
                }

                case "discoverTests":
                {
                    if (_testProvider == null)
                    {
                        SendRpcResult(session, idObj, new Dictionary<string, object>
                        {
                            ["available"] = false,
                            ["reason"] = "Install 'com.unity.test-framework' in Unity Package Manager to discover and run Unity tests."
                        });
                        return;
                    }

                    _testProvider.DiscoverTestsAsync(
                        result => SendRpcResult(session, idObj, result),
                        err => SendRpcError(session, idObj, err));
                    break;
                }

                case "runTests":
                {
                    if (_testProvider == null)
                    {
                        SendRpcError(session, idObj, "Unity Test Framework ('com.unity.test-framework') is not installed.");
                        return;
                    }

                    _testProvider.RunTests(reqParams, out string runId, out string error);
                    if (!string.IsNullOrEmpty(error))
                    {
                        SendRpcError(session, idObj, error);
                        return;
                    }

                    SendRpcResult(session, idObj, new Dictionary<string, object>
                    {
                        ["ok"] = true,
                        ["runId"] = runId
                    });
                    break;
                }

                case "getCompilationState":
                {
                    RefreshCachedEditorFlags();
                    SendRpcResult(session, idObj, BuildCompilationStateResult());
                    break;
                }

                case "upmSearch":
                {
                    HandleUpmSearchRpc(session, idObj, reqParams);
                    break;
                }

                case "upmAddAndRemove":
                {
                    HandleUpmAddAndRemoveRpc(session, idObj, reqParams);
                    break;
                }

                case "moveOrDeleteAsset":
                {
                    HandleMoveOrDeleteAssetRpc(session, idObj, reqParams);
                    break;
                }

                case "syncAgents":
                {
                    string root = _projectRoot ?? MonocleWorkspaceSync.GetProjectRoot();
                    Dictionary<string, object> summary = MonocleAgentSync.SyncAgentEnvironment(root, forceConfigureCli: true, silent: true);
                    SendRpcResult(session, idObj, summary);
                    break;
                }

                case "syncStyleGuide":
                {
                    string root = _projectRoot ?? MonocleWorkspaceSync.GetProjectRoot();
                    bool forceAll = reqParams.TryGetValue("forceAllTargets", out object faObj) && faObj is bool fab && fab;
                    Dictionary<string, object> summary = MonocleStyleSync.SyncStyleGuide(root, forceAllTargets: forceAll, silent: true);
                    SendRpcResult(session, idObj, summary);
                    break;
                }

                case "verifyStyle":
                {
                    RefreshCachedEditorFlags();
                    string root = _projectRoot ?? MonocleWorkspaceSync.GetProjectRoot();
                    Dictionary<string, object> result = BuildCompilationStateResult();
                    result["projectRoot"] = root;
                    SendRpcResult(session, idObj, result);
                    break;
                }

                case "prepareForExternalShutdown":
                {
                    if (EditorApplication.isPlaying)
                    {
                        EditorApplication.isPlaying = false;
                    }

                    bool canProceed = Application.isBatchMode ||
                                      EditorSceneManager.SaveCurrentModifiedScenesIfUserWantsTo();
                    if (!canProceed)
                    {
                        SendRpcResult(session, idObj, new Dictionary<string, object>
                        {
                            ["ok"] = false,
                            ["canceled"] = true
                        });
                        break;
                    }

                    AssetDatabase.SaveAssets();
                    try
                    {
                        MonocleWorkspaceSync.SyncWorkspace(silent: true, slnPathOverride: null, slnContentOverride: null);
                    }
                    catch
                    {
                        // Best-effort workspace flush prior to shutdown
                    }

                    string editorPath = ResolveEditorExecutablePath(
                        !string.IsNullOrEmpty(EditorApplication.applicationPath)
                            ? EditorApplication.applicationPath
                            : (_editorExecutablePath ?? string.Empty));
                    string buildTarget = EditorUserBuildSettings.activeBuildTarget.ToString();
                    int currentPid = Process.GetCurrentProcess().Id;

                    SendRpcResult(session, idObj, new Dictionary<string, object>
                    {
                        ["ok"] = true,
                        ["canceled"] = false,
                        ["pid"] = currentPid,
                        ["editorPath"] = editorPath,
                        ["buildTarget"] = buildTarget,
                        ["unityVersion"] = Application.unityVersion ?? string.Empty
                    });

                    _shuttingDownOrReloading = true;
                    DeleteBridgeMetadataFile();

                    EditorApplication.delayCall += () =>
                    {
                        StopServer(reason: "quitting", removeBridgeFile: true);
                        EditorApplication.Exit(0);
                    };
                    break;
                }

                default:
                    SendRpcError(session, idObj, $"Unsupported method '{method}'.");
                    break;
            }
        }

        private static Dictionary<string, object> BuildFilteredConsoleLogsResult(Dictionary<string, object> reqParams)
        {
            string levelFilter = reqParams.TryGetValue("level", out object lvlObj) && lvlObj is string ls && !string.IsNullOrWhiteSpace(ls)
                ? ls.Trim().ToLowerInvariant()
                : "all";
            string search = reqParams.TryGetValue("search", out object sObj) && sObj is string ss && !string.IsNullOrWhiteSpace(ss)
                ? ss.Trim()
                : null;
            long sinceId = 0;
            if (reqParams.TryGetValue("sinceId", out object sinceObj) && sinceObj != null)
            {
                long.TryParse(sinceObj.ToString(), NumberStyles.Integer, CultureInfo.InvariantCulture, out sinceId);
            }

            int limit = 100;
            if (reqParams.TryGetValue("limit", out object limObj) && limObj != null &&
                int.TryParse(limObj.ToString(), NumberStyles.Integer, CultureInfo.InvariantCulture, out int parsedLim))
            {
                limit = Math.Max(1, Math.Min(MaxBufferedLogs, parsedLim));
            }

            var matched = new List<object>();
            int totalBuffered;
            long latestId = 0;

            lock (LogLock)
            {
                totalBuffered = LogBuffer.Count;
                if (LogBuffer.Count > 0 && LogBuffer[LogBuffer.Count - 1].TryGetValue("id", out object lastIdObj) && lastIdObj is long lid)
                {
                    latestId = lid;
                }

                for (int i = LogBuffer.Count - 1; i >= 0 && matched.Count < limit; i--)
                {
                    var entry = LogBuffer[i];
                    long entryId = entry.TryGetValue("id", out object idVal) && idVal is long eid ? eid : 0;
                    if (sinceId > 0 && entryId <= sinceId) break;

                    string lvl = entry.TryGetValue("level", out object lVal) && lVal is string lStr ? lStr : "info";
                    if (levelFilter != "all")
                    {
                        if (levelFilter == "error" || levelFilter == "errors")
                        {
                            if (lvl != "error" && lvl != "exception") continue;
                        }
                        else if (!string.Equals(lvl, levelFilter, StringComparison.OrdinalIgnoreCase))
                        {
                            continue;
                        }
                    }

                    if (!string.IsNullOrEmpty(search))
                    {
                        string msg = entry.TryGetValue("message", out object mVal) ? mVal?.ToString() ?? string.Empty : string.Empty;
                        string st = entry.TryGetValue("stackTrace", out object stVal) ? stVal?.ToString() ?? string.Empty : string.Empty;
                        if (msg.IndexOf(search, StringComparison.OrdinalIgnoreCase) < 0 &&
                            st.IndexOf(search, StringComparison.OrdinalIgnoreCase) < 0)
                        {
                            continue;
                        }
                    }

                    matched.Add(entry);
                }
            }

            matched.Reverse();

            return new Dictionary<string, object>
            {
                ["entries"] = matched,
                ["returnedCount"] = matched.Count,
                ["totalBuffered"] = totalBuffered,
                ["latestLogId"] = latestId,
                ["isCompiling"] = _isCompiling,
                ["scriptCompilationFailed"] = _scriptCompilationFailed
            };
        }

        private static Dictionary<string, object> BuildCompilationStateResult()
        {
            var compilerErrors = new List<object>();
            var compilerWarnings = new List<object>();

            lock (LogLock)
            {
                foreach (var entry in LogBuffer)
                {
                    string msg = entry.TryGetValue("message", out object mVal) ? mVal?.ToString() ?? string.Empty : string.Empty;
                    if (string.IsNullOrEmpty(msg)) continue;

                    bool isCompilerError =
                        msg.IndexOf(": error CS", StringComparison.OrdinalIgnoreCase) >= 0 ||
                        msg.IndexOf(": error UNT", StringComparison.OrdinalIgnoreCase) >= 0 ||
                        msg.IndexOf(": error IDE", StringComparison.OrdinalIgnoreCase) >= 0 ||
                        msg.IndexOf(": error CA", StringComparison.OrdinalIgnoreCase) >= 0 ||
                        msg.IndexOf("error CS", StringComparison.OrdinalIgnoreCase) >= 0;

                    bool isCompilerWarning =
                        msg.IndexOf(": warning CS", StringComparison.OrdinalIgnoreCase) >= 0 ||
                        msg.IndexOf(": warning UNT", StringComparison.OrdinalIgnoreCase) >= 0 ||
                        msg.IndexOf(": warning IDE", StringComparison.OrdinalIgnoreCase) >= 0 ||
                        msg.IndexOf(": warning CA", StringComparison.OrdinalIgnoreCase) >= 0;

                    if (!isCompilerError && !isCompilerWarning) continue;

                    string lvl = entry.TryGetValue("level", out object lVal) ? lVal?.ToString() ?? "info" : "info";
                    if (lvl == "error" || lvl == "exception" || isCompilerError)
                    {
                        compilerErrors.Add(msg);
                    }
                    else
                    {
                        compilerWarnings.Add(msg);
                    }
                }
            }

            UnityEditor.Compilation.Assembly[] assemblies = CompilationPipeline.GetAssemblies();
            return new Dictionary<string, object>
            {
                ["isCompiling"] = _isCompiling,
                ["isUpdating"] = _isUpdating,
                ["scriptCompilationFailed"] = _scriptCompilationFailed,
                ["assemblyCount"] = assemblies != null ? assemblies.Length : 0,
                ["compilerErrors"] = compilerErrors,
                ["compilerWarnings"] = compilerWarnings
            };
        }

        private static void HandleUpmSearchRpc(
            ClientSession session,
            object idObj,
            Dictionary<string, object> reqParams)
        {
            string packageId = reqParams.TryGetValue("packageId", out object pidObj) && pidObj is string pidStr && !string.IsNullOrWhiteSpace(pidStr)
                ? pidStr.Trim()
                : null;
            string query = reqParams.TryGetValue("query", out object qObj) && qObj is string qStr && !string.IsNullOrWhiteSpace(qStr)
                ? qStr.Trim()
                : null;
            bool offlineMode = reqParams.TryGetValue("offlineMode", out object offObj) && offObj is bool offBool && offBool;

            int limit = 40;
            if (reqParams.TryGetValue("limit", out object limObj) && limObj != null &&
                int.TryParse(limObj.ToString(), NumberStyles.Integer, CultureInfo.InvariantCulture, out int parsedLim))
            {
                limit = Math.Max(1, Math.Min(200, parsedLim));
            }

            SearchRequest searchReq = !string.IsNullOrEmpty(packageId)
                ? Client.Search(packageId, offlineMode)
                : Client.SearchAll(offlineMode);

            double deadline = EditorApplication.timeSinceStartup + 60.0;
            RegisterMainThreadPoll(() =>
            {
                if (!searchReq.IsCompleted)
                {
                    if (EditorApplication.timeSinceStartup > deadline)
                    {
                        SendRpcError(session, idObj, "UPM registry search timed out after 60s.");
                        return true;
                    }
                    return false;
                }

                if (searchReq.Status != StatusCode.Success)
                {
                    SendRpcError(session, idObj, searchReq.Error?.message ?? "UPM registry search failed.");
                    return true;
                }

                UnityEditor.PackageManager.PackageInfo[] rawResults = searchReq.Result ?? Array.Empty<UnityEditor.PackageManager.PackageInfo>();
                var scored = new List<(int score, UnityEditor.PackageManager.PackageInfo pkg)>(rawResults.Length);

                foreach (var pkg in rawResults)
                {
                    if (pkg == null || string.IsNullOrEmpty(pkg.name)) continue;
                    int score = ScorePackageMatch(pkg, query);
                    if (score < 0) continue;
                    scored.Add((score, pkg));
                }

                scored.Sort((a, b) =>
                {
                    int cmp = b.score.CompareTo(a.score);
                    return cmp != 0 ? cmp : string.Compare(a.pkg.name, b.pkg.name, StringComparison.OrdinalIgnoreCase);
                });

                var serialized = new List<object>(Math.Min(limit, scored.Count));
                for (int i = 0; i < scored.Count && serialized.Count < limit; i++)
                {
                    var pkg = scored[i].pkg;
                    var allVers = new List<object>();
                    if (pkg.versions?.all != null)
                    {
                        int start = Math.Max(0, pkg.versions.all.Length - 15);
                        for (int v = pkg.versions.all.Length - 1; v >= start; v--)
                        {
                            allVers.Add(pkg.versions.all[v]);
                        }
                    }

                    serialized.Add(new Dictionary<string, object>
                    {
                        ["name"] = pkg.name,
                        ["displayName"] = !string.IsNullOrWhiteSpace(pkg.displayName) ? pkg.displayName : pkg.name,
                        ["version"] = pkg.version ?? string.Empty,
                        ["latestVersion"] = pkg.versions?.latest ?? pkg.version ?? string.Empty,
                        ["latestCompatibleVersion"] = pkg.versions?.latestCompatible ?? pkg.versions?.latest ?? pkg.version ?? string.Empty,
                        ["recentVersions"] = allVers,
                        ["description"] = pkg.description ?? string.Empty,
                        ["source"] = pkg.source.ToString()
                    });
                }

                SendRpcResult(session, idObj, new Dictionary<string, object>
                {
                    ["totalMatches"] = scored.Count,
                    ["packages"] = serialized
                });
                return true;
            });
        }

        private static int ScorePackageMatch(UnityEditor.PackageManager.PackageInfo pkg, string query)
        {
            if (string.IsNullOrWhiteSpace(query)) return 10;
            string name = pkg.name ?? string.Empty;
            string display = pkg.displayName ?? string.Empty;
            string desc = pkg.description ?? string.Empty;

            if (string.Equals(name, query, StringComparison.OrdinalIgnoreCase)) return 100;
            if (name.StartsWith(query, StringComparison.OrdinalIgnoreCase)) return 85;
            if (name.IndexOf(query, StringComparison.OrdinalIgnoreCase) >= 0) return 70;
            if (string.Equals(display, query, StringComparison.OrdinalIgnoreCase)) return 65;
            if (display.IndexOf(query, StringComparison.OrdinalIgnoreCase) >= 0) return 50;
            if (desc.IndexOf(query, StringComparison.OrdinalIgnoreCase) >= 0) return 25;
            return -1;
        }

        private static void HandleUpmAddAndRemoveRpc(
            ClientSession session,
            object idObj,
            Dictionary<string, object> reqParams)
        {
            string[] toAdd = ExtractStringArrayParam(reqParams, "packagesToAdd");
            string[] toRemove = ExtractStringArrayParam(reqParams, "packagesToRemove");

            bool registriesUpdated = false;
            if (reqParams.TryGetValue("scopedRegistries", out object srObj) && srObj is List<object> srList && srList.Count > 0)
            {
                string root = _projectRoot ?? MonocleWorkspaceSync.GetProjectRoot();
                registriesUpdated = TryMergeScopedRegistriesIntoManifest(root, srList, out string regErr);
                if (!string.IsNullOrEmpty(regErr))
                {
                    SendRpcError(session, idObj, regErr);
                    return;
                }
            }

            if (toAdd.Length == 0 && toRemove.Length == 0)
            {
                if (registriesUpdated)
                {
                    Client.Resolve();
                    SendRpcResult(session, idObj, new Dictionary<string, object>
                    {
                        ["ok"] = true,
                        ["registriesUpdated"] = true,
                        ["resolvedPackages"] = new List<object>()
                    });
                    return;
                }

                SendRpcError(session, idObj, "Specify at least one entry in 'packagesToAdd', 'packagesToRemove', or 'scopedRegistries'.");
                return;
            }

            AddAndRemoveRequest req = Client.AddAndRemove(
                packagesToAdd: toAdd.Length > 0 ? toAdd : null,
                packagesToRemove: toRemove.Length > 0 ? toRemove : null);

            double deadline = EditorApplication.timeSinceStartup + 300.0;
            RegisterMainThreadPoll(() =>
            {
                if (!req.IsCompleted)
                {
                    if (EditorApplication.timeSinceStartup > deadline)
                    {
                        SendRpcError(session, idObj, "UPM package installation timed out after 300s.");
                        return true;
                    }
                    return false;
                }

                if (req.Status != StatusCode.Success)
                {
                    SendRpcError(session, idObj, req.Error?.message ?? "UPM Client.AddAndRemove failed.");
                    return true;
                }

                try
                {
                    CodeEditor.CurrentEditor?.SyncAll();
                }
                catch
                {
                    // Ignore if no external editor active
                }
                MonocleWorkspaceSync.SyncWorkspace(silent: true, slnPathOverride: null, slnContentOverride: null);

                var resolved = new List<object>();
                if (req.Result != null)
                {
                    foreach (UnityEditor.PackageManager.PackageInfo pkg in req.Result)
                    {
                        if (pkg == null) continue;
                        resolved.Add(new Dictionary<string, object>
                        {
                            ["name"] = pkg.name,
                            ["displayName"] = pkg.displayName ?? pkg.name,
                            ["version"] = pkg.version ?? string.Empty,
                            ["source"] = pkg.source.ToString(),
                            ["resolvedPath"] = pkg.resolvedPath ?? string.Empty,
                            ["isDirectDependency"] = pkg.isDirectDependency
                        });
                    }
                }

                SendRpcResult(session, idObj, new Dictionary<string, object>
                {
                    ["ok"] = true,
                    ["added"] = new List<object>(toAdd),
                    ["removed"] = new List<object>(toRemove),
                    ["registriesUpdated"] = registriesUpdated,
                    ["resolvedCount"] = resolved.Count,
                    ["resolvedPackages"] = resolved
                });
                return true;
            });
        }

        private static bool TryMergeScopedRegistriesIntoManifest(
            string projectRoot,
            List<object> incomingRegistries,
            out string error)
        {
            error = null;
            try
            {
                string manifestPath = Path.Combine(projectRoot, "Packages", "manifest.json");
                if (!File.Exists(manifestPath))
                {
                    error = $"Packages/manifest.json not found at '{manifestPath}'.";
                    return false;
                }

                string raw = File.ReadAllText(manifestPath, Encoding.UTF8);
                if (MonocleWorkspaceSync.MiniJson.Deserialize(raw) is not Dictionary<string, object> manifest)
                {
                    error = "Could not parse Packages/manifest.json.";
                    return false;
                }

                if (!manifest.TryGetValue("scopedRegistries", out object existingObj) || existingObj is not List<object> registries)
                {
                    registries = new List<object>();
                    manifest["scopedRegistries"] = registries;
                }

                bool modified = false;
                foreach (object item in incomingRegistries)
                {
                    if (item is not Dictionary<string, object> regDict) continue;
                    string url = regDict.TryGetValue("url", out object uObj) && uObj is string us ? us.Trim() : string.Empty;
                    string name = regDict.TryGetValue("name", out object nObj) && nObj is string ns && !string.IsNullOrWhiteSpace(ns)
                        ? ns.Trim()
                        : url;
                    if (string.IsNullOrEmpty(url)) continue;

                    var scopesToAdd = new List<string>();
                    if (regDict.TryGetValue("scopes", out object scObj) && scObj is List<object> scList)
                    {
                        foreach (object sc in scList)
                        {
                            if (sc is string scStr && !string.IsNullOrWhiteSpace(scStr))
                            {
                                scopesToAdd.Add(scStr.Trim());
                            }
                        }
                    }
                    if (scopesToAdd.Count == 0) continue;

                    Dictionary<string, object> targetEntry = null;
                    foreach (object existingItem in registries)
                    {
                        if (existingItem is not Dictionary<string, object> ed) continue;
                        string eUrl = ed.TryGetValue("url", out object eu) && eu is string eus ? eus.Trim().TrimEnd('/') : string.Empty;
                        string eName = ed.TryGetValue("name", out object en) && en is string ens ? ens.Trim() : string.Empty;
                        if (string.Equals(eUrl, url.TrimEnd('/'), StringComparison.OrdinalIgnoreCase) ||
                            string.Equals(eName, name, StringComparison.OrdinalIgnoreCase))
                        {
                            targetEntry = ed;
                            break;
                        }
                    }

                    if (targetEntry == null)
                    {
                        var scopeObjs = new List<object>(scopesToAdd.Count);
                        foreach (string s in scopesToAdd) scopeObjs.Add(s);
                        registries.Add(new Dictionary<string, object>
                        {
                            ["name"] = name,
                            ["url"] = url,
                            ["scopes"] = scopeObjs
                        });
                        modified = true;
                    }
                    else
                    {
                        if (!targetEntry.TryGetValue("scopes", out object exScObj) || exScObj is not List<object> exScopes)
                        {
                            exScopes = new List<object>();
                            targetEntry["scopes"] = exScopes;
                        }

                        foreach (string scope in scopesToAdd)
                        {
                            bool exists = false;
                            foreach (object ex in exScopes)
                            {
                                if (ex is string exStr && string.Equals(exStr.Trim(), scope, StringComparison.OrdinalIgnoreCase))
                                {
                                    exists = true;
                                    break;
                                }
                            }
                            if (!exists)
                            {
                                exScopes.Add(scope);
                                modified = true;
                            }
                        }
                    }
                }

                if (modified)
                {
                    string serialized = MonocleWorkspaceSync.MiniJson.Serialize(manifest, pretty: true) + "\n";
                    File.WriteAllText(manifestPath, serialized, new UTF8Encoding(false));
                }
                return modified;
            }
            catch (Exception ex)
            {
                error = ex.Message;
                return false;
            }
        }

        private static void HandleMoveOrDeleteAssetRpc(
            ClientSession session,
            object idObj,
            Dictionary<string, object> reqParams)
        {
            string root = _projectRoot ?? MonocleWorkspaceSync.GetProjectRoot();
            string operation = reqParams.TryGetValue("operation", out object opObj) && opObj is string ops
                ? ops.Trim().ToLowerInvariant()
                : string.Empty;
            string rawSource = reqParams.TryGetValue("sourcePath", out object srcObj) && srcObj is string srcs
                ? srcs.Trim()
                : null;
            string rawDest = reqParams.TryGetValue("destinationPath", out object dstObj) && dstObj is string dsts
                ? dsts.Trim()
                : null;

            if (string.IsNullOrEmpty(rawSource))
            {
                SendRpcError(session, idObj, "Parameter 'sourcePath' is required.");
                return;
            }

            string absSource = Path.IsPathRooted(rawSource)
                ? Path.GetFullPath(rawSource)
                : Path.GetFullPath(Path.Combine(root, rawSource));
            string unitySourcePath = TryResolveUnityDatabaseAssetPath(root, absSource);

            if (operation == "delete")
            {
                if (!string.IsNullOrEmpty(unitySourcePath))
                {
                    bool deleted = AssetDatabase.DeleteAsset(unitySourcePath);
                    if (!deleted)
                    {
                        SendRpcError(session, idObj, $"AssetDatabase.DeleteAsset failed for '{unitySourcePath}'.");
                        return;
                    }
                    AssetDatabase.Refresh();
                    SendRpcResult(session, idObj, new Dictionary<string, object>
                    {
                        ["ok"] = true,
                        ["mode"] = "AssetDatabase",
                        ["assetPath"] = unitySourcePath
                    });
                    return;
                }

                // External writable file: package path — delete target + companion .meta safely on disk
                if (!File.Exists(absSource) && !Directory.Exists(absSource))
                {
                    SendRpcError(session, idObj, $"Target path does not exist: '{absSource}'.");
                    return;
                }

                if (Directory.Exists(absSource)) Directory.Delete(absSource, recursive: true);
                else File.Delete(absSource);

                string metaPath = absSource + ".meta";
                bool metaDeleted = false;
                if (File.Exists(metaPath))
                {
                    File.Delete(metaPath);
                    metaDeleted = true;
                }

                AssetDatabase.Refresh();
                SendRpcResult(session, idObj, new Dictionary<string, object>
                {
                    ["ok"] = true,
                    ["mode"] = "FileSystemWithMeta",
                    ["deletedPath"] = absSource,
                    ["metaDeleted"] = metaDeleted
                });
                return;
            }

            if (operation == "move" || operation == "rename")
            {
                if (string.IsNullOrEmpty(rawDest))
                {
                    SendRpcError(session, idObj, "Parameter 'destinationPath' is required for move/rename.");
                    return;
                }

                string absDest = Path.IsPathRooted(rawDest)
                    ? Path.GetFullPath(rawDest)
                    : Path.GetFullPath(Path.Combine(root, rawDest));
                string unityDestPath = TryResolveUnityDatabaseAssetPath(root, absDest);

                if (!string.IsNullOrEmpty(unitySourcePath) && !string.IsNullOrEmpty(unityDestPath))
                {
                    string destParentDir = Path.GetDirectoryName(absDest);
                    if (!string.IsNullOrEmpty(destParentDir) && !Directory.Exists(destParentDir))
                    {
                        Directory.CreateDirectory(destParentDir);
                        AssetDatabase.Refresh();
                    }

                    string moveErr = AssetDatabase.MoveAsset(unitySourcePath, unityDestPath);
                    if (!string.IsNullOrEmpty(moveErr))
                    {
                        SendRpcError(session, idObj, $"AssetDatabase.MoveAsset failed: {moveErr}");
                        return;
                    }
                    AssetDatabase.Refresh();
                    SendRpcResult(session, idObj, new Dictionary<string, object>
                    {
                        ["ok"] = true,
                        ["mode"] = "AssetDatabase",
                        ["fromAssetPath"] = unitySourcePath,
                        ["toAssetPath"] = unityDestPath
                    });
                    return;
                }

                if (!File.Exists(absSource) && !Directory.Exists(absSource))
                {
                    SendRpcError(session, idObj, $"Source path does not exist: '{absSource}'.");
                    return;
                }

                string parentDir = Path.GetDirectoryName(absDest);
                if (!string.IsNullOrEmpty(parentDir)) Directory.CreateDirectory(parentDir);

                if (Directory.Exists(absSource)) Directory.Move(absSource, absDest);
                else File.Move(absSource, absDest);

                string srcMeta = absSource + ".meta";
                string dstMeta = absDest + ".meta";
                bool metaMoved = false;
                if (File.Exists(srcMeta) && !File.Exists(dstMeta))
                {
                    File.Move(srcMeta, dstMeta);
                    metaMoved = true;
                }

                AssetDatabase.Refresh();
                SendRpcResult(session, idObj, new Dictionary<string, object>
                {
                    ["ok"] = true,
                    ["mode"] = "FileSystemWithMeta",
                    ["fromPath"] = absSource,
                    ["toPath"] = absDest,
                    ["metaMoved"] = metaMoved
                });
                return;
            }

            SendRpcError(session, idObj, $"Unsupported operation '{operation}'. Expected 'move' or 'delete'.");
        }

        private static string TryResolveUnityDatabaseAssetPath(string projectRoot, string fullPath)
        {
            string assetsDir = Path.Combine(projectRoot, "Assets");
            if (MonocleWorkspaceSync.IsSubPathOf(fullPath, assetsDir))
            {
                return Path.GetRelativePath(projectRoot, fullPath).Replace('\\', '/');
            }

            foreach (UnityEditor.PackageManager.PackageInfo pkg in UnityEditor.PackageManager.PackageInfo.GetAllRegisteredPackages())
            {
                if (pkg != null && pkg.source == PackageSource.Embedded && !string.IsNullOrEmpty(pkg.resolvedPath) &&
                    MonocleWorkspaceSync.IsSubPathOf(fullPath, pkg.resolvedPath))
                {
                    string relInsidePkg = Path.GetRelativePath(pkg.resolvedPath, fullPath).Replace('\\', '/');
                    return string.IsNullOrEmpty(relInsidePkg) || relInsidePkg == "."
                        ? $"Packages/{pkg.name}"
                        : $"Packages/{pkg.name}/{relInsidePkg}";
                }
            }

            return null;
        }

        private static string[] ExtractStringArrayParam(Dictionary<string, object> dict, string key)
        {
            if (dict == null || !dict.TryGetValue(key, out object val) || val is not List<object> list)
            {
                return Array.Empty<string>();
            }

            var result = new List<string>(list.Count);
            foreach (object item in list)
            {
                if (item is string s && !string.IsNullOrWhiteSpace(s))
                {
                    result.Add(s.Trim());
                }
            }
            return result.ToArray();
        }

        private static void RegisterMainThreadPoll(Func<bool> pollTick)
        {
            if (pollTick == null) return;
            ActiveMainThreadPolls.Add(pollTick);
        }

        private static GameObject FindGameObjectInScene(Scene scene, string targetPathOrName)
        {
            if (!scene.IsValid() || !scene.isLoaded || string.IsNullOrEmpty(targetPathOrName)) return null;
            string clean = targetPathOrName.Trim();
            string[] pathParts = clean.Split(new[] { '/' }, StringSplitOptions.RemoveEmptyEntries);
            GameObject[] roots = scene.GetRootGameObjects();

            // 1. Try full hierarchy path match (e.g. "Canvas/HUD/HealthBar")
            if (pathParts.Length > 1)
            {
                foreach (GameObject root in roots)
                {
                    if (!string.Equals(root.name, pathParts[0], StringComparison.Ordinal)) continue;
                    Transform current = root.transform;
                    bool matched = true;
                    for (int i = 1; i < pathParts.Length; i++)
                    {
                        current = current.Find(pathParts[i]);
                        if (current == null)
                        {
                            matched = false;
                            break;
                        }
                    }
                    if (matched && current != null) return current.gameObject;
                }
            }

            // 2. Fallback: breadth-first search by leaf GameObject name
            string leafName = pathParts.Length > 0 ? pathParts[pathParts.Length - 1] : clean;
            var queue = new Queue<Transform>();
            foreach (GameObject root in roots)
            {
                queue.Enqueue(root.transform);
            }
            while (queue.Count > 0)
            {
                Transform t = queue.Dequeue();
                if (string.Equals(t.name, leafName, StringComparison.Ordinal))
                {
                    return t.gameObject;
                }
                for (int i = 0; i < t.childCount; i++)
                {
                    queue.Enqueue(t.GetChild(i));
                }
            }

            return null;
        }

        private static void TryClearUnityEditorConsole()
        {
            try
            {
                Type logEntriesType = Type.GetType("UnityEditor.LogEntries, UnityEditor.dll") ??
                                      Type.GetType("UnityEditorInternal.LogEntries, UnityEditor.dll");
                MethodInfo clearMethod = logEntriesType?.GetMethod("Clear", BindingFlags.Static | BindingFlags.Public);
                clearMethod?.Invoke(null, null);
            }
            catch
            {
                // Ignore internal reflection differences
            }
        }

        private static void SendRpcResult(ClientSession session, object idObj, Dictionary<string, object> result)
        {
            try
            {
                session.SendJson(new Dictionary<string, object>
                {
                    ["id"] = idObj,
                    ["result"] = result
                });
            }
            catch
            {
                // Client closed
            }
        }

        private static void SendRpcError(ClientSession session, object idObj, string errorMessage)
        {
            try
            {
                session.SendJson(new Dictionary<string, object>
                {
                    ["id"] = idObj,
                    ["error"] = errorMessage ?? "Unknown error"
                });
            }
            catch
            {
                // Client closed
            }
        }

        public static void BroadcastEvent(string eventName, Dictionary<string, object> data)
        {
            if (ActiveClients.IsEmpty) return;

            bool hasAuthenticatedClient = false;
            foreach (var kv in ActiveClients)
            {
                if (kv.Value.Authenticated)
                {
                    hasAuthenticatedClient = true;
                    break;
                }
            }
            if (!hasAuthenticatedClient) return;

            var packet = new Dictionary<string, object>
            {
                ["event"] = eventName,
                ["data"] = data ?? new Dictionary<string, object>()
            };
            string serializedLine = MonocleWorkspaceSync.MiniJson.Serialize(packet, pretty: false);
            bool isDroppableLog = string.Equals(eventName, "log", StringComparison.Ordinal);

            foreach (var kv in ActiveClients)
            {
                ClientSession session = kv.Value;
                if (!session.Authenticated) continue;
                try
                {
                    session.SendSerializedLine(serializedLine, droppableLog: isDroppableLog);
                }
                catch
                {
                    if (ActiveClients.TryRemove(kv.Key, out ClientSession dead))
                    {
                        dead.Dispose();
                    }
                }
            }
        }

        public static void BroadcastStateSnapshot()
        {
            BroadcastEvent("state", BuildStateDictionary());
        }

        private static Dictionary<string, object> BuildStateDictionary()
        {
            return new Dictionary<string, object>
            {
                ["unityVersion"] = _unityVersion ?? string.Empty,
                ["editorExecutablePath"] = _editorExecutablePath ?? string.Empty,
                ["buildTarget"] = _activeBuildTarget ?? string.Empty,
                ["projectRoot"] = _projectRoot ?? string.Empty,
                ["projectRootRealpath"] = _projectRootRealpath ?? _projectRoot ?? string.Empty,
                ["projectRootHash"] = _projectRootHash ?? string.Empty,
                ["isLinkedWorktree"] = _isLinkedWorktree,
                ["gitBranch"] = _gitBranch,
                ["isPlaying"] = _isPlaying,
                ["isPaused"] = _isPaused,
                ["isCompiling"] = _isCompiling,
                ["isUpdating"] = _isUpdating,
                ["scriptCompilationFailed"] = _scriptCompilationFailed,
                ["isRunningTests"] = _isRunningTests,
                ["hasTestFramework"] = _testProvider != null
            };
        }

        private static void RefreshCachedEditorFlags()
        {
            _isPlaying = EditorApplication.isPlaying || EditorApplication.isPlayingOrWillChangePlaymode;
            _isPaused = EditorApplication.isPaused;
            _isCompiling = EditorApplication.isCompiling;
            _isUpdating = EditorApplication.isUpdating;
            _scriptCompilationFailed = EditorUtility.scriptCompilationFailed;
            try
            {
                if (string.IsNullOrEmpty(_editorExecutablePath))
                {
                    _editorExecutablePath = ResolveEditorExecutablePath(EditorApplication.applicationPath);
                }
                _activeBuildTarget = EditorUserBuildSettings.activeBuildTarget.ToString();
            }
            catch
            {
                // Ignore Unity ECalls if invoked outside Unity native runtime
            }
        }

        internal static string ResolveEditorExecutablePath(string rawApplicationPath, bool? isMacOsOverride = null) =>
            MonocleWorktreeManager.ResolveEditorExecutablePath(rawApplicationPath, isMacOsOverride);

        private static void EnqueueOnMainThread(Action action)
        {
            if (action == null) return;
            MainThreadQueue.Enqueue(action);
        }

        private static void OnEditorUpdate()
        {
            if (!_shuttingDownOrReloading && EditorApplication.timeSinceStartup >= _nextBridgeHealthCheckTime)
            {
                _nextBridgeHealthCheckTime = EditorApplication.timeSinceStartup + 2.0;
                EnsureBridgeHealthy();
            }

            bool prevCompiling = _isCompiling;
            bool prevUpdating = _isUpdating;
            bool prevPlaying = _isPlaying;
            bool prevPaused = _isPaused;
            bool prevCompileFailed = _scriptCompilationFailed;

            RefreshCachedEditorFlags();

            if (prevCompiling != _isCompiling ||
                prevUpdating != _isUpdating ||
                prevPlaying != _isPlaying ||
                prevPaused != _isPaused ||
                prevCompileFailed != _scriptCompilationFailed)
            {
                BroadcastStateSnapshot();
            }

            int processed = 0;
            while (processed < 32 && MainThreadQueue.TryDequeue(out Action work))
            {
                processed++;
                try
                {
                    work();
                }
                catch (Exception ex)
                {
                    Debug.LogWarning($"[Monocle] Bridge RPC error: {ex.Message}");
                }
            }

            if (ActiveMainThreadPolls.Count > 0)
            {
                for (int i = ActiveMainThreadPolls.Count - 1; i >= 0; i--)
                {
                    bool finished = true;
                    try
                    {
                        finished = ActiveMainThreadPolls[i]();
                    }
                    catch (Exception ex)
                    {
                        Debug.LogWarning($"[Monocle] Bridge async poll error: {ex.Message}");
                    }

                    if (finished)
                    {
                        ActiveMainThreadPolls.RemoveAt(i);
                    }
                }
            }
        }

        private static void OnLogMessageReceivedThreaded(string condition, string stackTrace, LogType type)
        {
            string level = type switch
            {
                LogType.Warning => "warning",
                LogType.Error => "error",
                LogType.Assert => "error",
                LogType.Exception => "exception",
                _ => "info"
            };

            long logId = Interlocked.Increment(ref _nextLogId);
            var entry = new Dictionary<string, object>
            {
                ["id"] = logId,
                ["timestamp"] = DateTime.Now.ToString("HH:mm:ss.fff", CultureInfo.InvariantCulture),
                ["level"] = level,
                ["message"] = condition ?? string.Empty,
                ["stackTrace"] = stackTrace ?? string.Empty,
                ["isPlayMode"] = _isPlaying
            };

            lock (LogLock)
            {
                if (LogBuffer.Count >= MaxBufferedLogs)
                {
                    LogBuffer.RemoveAt(0);
                }
                LogBuffer.Add(entry);
            }

            BroadcastEvent("log", entry);
        }

        private static void OnPlayModeStateChanged(PlayModeStateChange change)
        {
            RefreshCachedEditorFlags();
            BroadcastStateSnapshot();
        }

        private static void OnPauseStateChanged(PauseState state)
        {
            RefreshCachedEditorFlags();
            BroadcastStateSnapshot();
        }

        private static void OnCompilationStarted(object context)
        {
            _isCompiling = true;
            BroadcastStateSnapshot();
        }

        private static void OnCompilationFinished(object context)
        {
            RefreshCachedEditorFlags();
            BroadcastStateSnapshot();
            BroadcastEvent("testsInvalidated", new Dictionary<string, object>());
        }

        private static void OnBeforeAssemblyReload()
        {
            _shuttingDownOrReloading = true;
            StopServer(reason: "domainReload", removeBridgeFile: false);
        }

        private static void OnEditorQuitting()
        {
            _shuttingDownOrReloading = true;
            StopServer(reason: "quitting", removeBridgeFile: true);
        }
    }
}
