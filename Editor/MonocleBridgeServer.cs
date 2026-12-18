using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Text;
using System.Threading;
using Unity.CodeEditor;
using UnityEditor;
using UnityEditor.Compilation;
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

        private static TcpListener _listener;
        private static Thread _acceptThread;
        private static volatile bool _isRunning;
        private static int _port;
        private static string _sessionToken;
        private static string _projectRoot;
        private static string _unityVersion;
        private static volatile bool _isPlaying;
        private static volatile bool _isPaused;
        private static volatile bool _isCompiling;
        private static volatile bool _isUpdating;
        private static long _nextLogId;
        private static int _nextClientId;

        private static IMonocleTestProvider _testProvider;

        public static IMonocleTestProvider TestProvider
        {
            get => _testProvider;
            set
            {
                _testProvider = value;
                BroadcastStateSnapshot();
            }
        }

        private sealed class ClientSession : IDisposable
        {
            public readonly int Id;
            public readonly TcpClient Tcp;
            public readonly StreamWriter Writer;
            public readonly object WriteLock = new object();
            public volatile bool Authenticated;

            public ClientSession(int id, TcpClient tcp, StreamWriter writer)
            {
                Id = id;
                Tcp = tcp;
                Writer = writer;
            }

            public void SendJson(Dictionary<string, object> payload)
            {
                string line = MonocleWorkspaceSync.MiniJson.Serialize(payload, pretty: false);
                lock (WriteLock)
                {
                    Writer.WriteLine(line);
                    Writer.Flush();
                }
            }

            public void Dispose()
            {
                try { Writer?.Dispose(); } catch { }
                try { Tcp?.Close(); } catch { }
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

            EditorApplication.delayCall += () =>
            {
                if (MonocleWorkspaceSync.IsLiveBridgeEnabled())
                {
                    StartServer();
                }
            };
        }

        [MenuItem("Assets/Monocle/Restart Live IDE Bridge", priority = 1054)]
        public static void RestartBridgeMenu()
        {
            StopServer(reason: "restart", removeBridgeFile: false);
            StartServer();
            Debug.Log(_isRunning
                ? $"[Monocle] Live IDE bridge listening on 127.0.0.1:{_port}."
                : "[Monocle] Live IDE bridge failed to start.");
        }

        public static void StartServer()
        {
            lock (ServerLock)
            {
                if (_isRunning) return;

                try
                {
                    _projectRoot = MonocleWorkspaceSync.GetProjectRoot();
                    _unityVersion = Application.unityVersion;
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

                BroadcastEvent("reloading", new Dictionary<string, object>
                {
                    ["reason"] = reason
                });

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
                if (string.IsNullOrEmpty(_projectRoot)) return;
                string bridgePath = Path.Combine(_projectRoot, BridgeFileRelativePath);
                string dir = Path.GetDirectoryName(bridgePath)!;
                Directory.CreateDirectory(dir);

                var meta = new Dictionary<string, object>
                {
                    ["protocolVersion"] = 1,
                    ["status"] = status,
                    ["host"] = "127.0.0.1",
                    ["port"] = _port,
                    ["pid"] = Process.GetCurrentProcess().Id,
                    ["sessionToken"] = _sessionToken,
                    ["unityVersion"] = _unityVersion ?? string.Empty,
                    ["projectRoot"] = _projectRoot,
                    ["updatedAtUtc"] = DateTime.UtcNow.ToString("O", CultureInfo.InvariantCulture)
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
                if (string.IsNullOrEmpty(_projectRoot)) return;
                string bridgePath = Path.Combine(_projectRoot, BridgeFileRelativePath);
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
                    var writer = new StreamWriter(netStream, new UTF8Encoding(false)) { AutoFlush = true };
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

                default:
                    SendRpcError(session, idObj, $"Unsupported method '{method}'.");
                    break;
            }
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

            var packet = new Dictionary<string, object>
            {
                ["event"] = eventName,
                ["data"] = data ?? new Dictionary<string, object>()
            };

            foreach (var kv in ActiveClients)
            {
                ClientSession session = kv.Value;
                if (!session.Authenticated) continue;
                try
                {
                    session.SendJson(packet);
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
                ["isPlaying"] = _isPlaying,
                ["isPaused"] = _isPaused,
                ["isCompiling"] = _isCompiling,
                ["isUpdating"] = _isUpdating,
                ["hasTestFramework"] = _testProvider != null
            };
        }

        private static void RefreshCachedEditorFlags()
        {
            _isPlaying = EditorApplication.isPlaying || EditorApplication.isPlayingOrWillChangePlaymode;
            _isPaused = EditorApplication.isPaused;
            _isCompiling = EditorApplication.isCompiling;
            _isUpdating = EditorApplication.isUpdating;
        }

        private static void EnqueueOnMainThread(Action action)
        {
            if (action == null) return;
            MainThreadQueue.Enqueue(action);
        }

        private static void OnEditorUpdate()
        {
            bool prevCompiling = _isCompiling;
            bool prevUpdating = _isUpdating;
            bool prevPlaying = _isPlaying;
            bool prevPaused = _isPaused;

            RefreshCachedEditorFlags();

            if (prevCompiling != _isCompiling ||
                prevUpdating != _isUpdating ||
                prevPlaying != _isPlaying ||
                prevPaused != _isPaused)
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
            StopServer(reason: "domainReload", removeBridgeFile: false);
        }

        private static void OnEditorQuitting()
        {
            StopServer(reason: "quitting", removeBridgeFile: true);
        }
    }
}
