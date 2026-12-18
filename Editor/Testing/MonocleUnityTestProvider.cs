using System;
using System.Collections.Generic;
using System.Linq;
using UnityEditor;
using UnityEditor.TestTools.TestRunner.Api;
using UnityEngine;

namespace MoritzWundke.Monocle.Editor.Testing
{
    [InitializeOnLoad]
    public sealed class MonocleUnityTestProvider : IMonocleTestProvider, ICallbacks
    {
        private static readonly MonocleUnityTestProvider Instance;
        private readonly TestRunnerApi _api;
        private string _activeRunId;
        private string _activeTestMode = "EditMode";

        static MonocleUnityTestProvider()
        {
            Instance = new MonocleUnityTestProvider();
            MonocleBridgeServer.TestProvider = Instance;
        }

        private MonocleUnityTestProvider()
        {
            _api = ScriptableObject.CreateInstance<TestRunnerApi>();
            _api.hideFlags = HideFlags.HideAndDontSave;
            _api.RegisterCallbacks(this);
        }

        public void DiscoverTestsAsync(Action<Dictionary<string, object>> onCompleted, Action<string> onError)
        {
            try
            {
                Dictionary<string, object> editModeRoot = null;
                Dictionary<string, object> playModeRoot = null;
                bool editDone = false;
                bool playDone = false;

                void TryFinish()
                {
                    if (!editDone || !playDone) return;
                    onCompleted?.Invoke(new Dictionary<string, object>
                    {
                        ["available"] = true,
                        ["editMode"] = editModeRoot,
                        ["playMode"] = playModeRoot
                    });
                }

                _api.RetrieveTestList(TestMode.EditMode, root =>
                {
                    editModeRoot = SerializeTestNode(root, "EditMode");
                    editDone = true;
                    TryFinish();
                });

                _api.RetrieveTestList(TestMode.PlayMode, root =>
                {
                    playModeRoot = SerializeTestNode(root, "PlayMode");
                    playDone = true;
                    TryFinish();
                });
            }
            catch (Exception ex)
            {
                onError?.Invoke(ex.Message);
            }
        }

        public void RunTests(Dictionary<string, object> filterParams, out string runId, out string error)
        {
            runId = null;
            error = null;

            try
            {
                string modeStr = filterParams != null &&
                                 filterParams.TryGetValue("testMode", out object mObj) &&
                                 mObj is string ms &&
                                 string.Equals(ms, "PlayMode", StringComparison.OrdinalIgnoreCase)
                    ? "PlayMode"
                    : "EditMode";

                TestMode mode = string.Equals(modeStr, "PlayMode", StringComparison.OrdinalIgnoreCase)
                    ? TestMode.PlayMode
                    : TestMode.EditMode;

                string[] testNames = ExtractStringArray(filterParams, "testNames");
                string[] groupNames = ExtractStringArray(filterParams, "groupNames");
                string[] assemblyNames = ExtractStringArray(filterParams, "assemblyNames");
                string[] categoryNames = ExtractStringArray(filterParams, "categoryNames");

                var filter = new Filter
                {
                    testMode = mode,
                    testNames = testNames.Length > 0 ? testNames : null,
                    groupNames = groupNames.Length > 0 ? groupNames : null,
                    assemblyNames = assemblyNames.Length > 0 ? assemblyNames : null,
                    categoryNames = categoryNames.Length > 0 ? categoryNames : null
                };

                _activeTestMode = modeStr;
                var execSettings = new ExecutionSettings(filter)
                {
                    runSynchronously = false
                };

                runId = _api.Execute(execSettings);
                if (string.IsNullOrEmpty(runId))
                {
                    runId = Guid.NewGuid().ToString("N");
                }
                _activeRunId = runId;
            }
            catch (Exception ex)
            {
                error = ex.Message;
            }
        }

        // ---------------------------------------------------------------------
        // ICallbacks Implementation — Streams live NUnit events over IPC bridge
        // ---------------------------------------------------------------------

        public void RunStarted(ITestAdaptor testsToRun)
        {
            MonocleBridgeServer.BroadcastEvent("testRunStarted", new Dictionary<string, object>
            {
                ["runId"] = _activeRunId ?? string.Empty,
                ["testMode"] = _activeTestMode,
                ["totalCount"] = testsToRun?.TestCaseCount ?? 0
            });
        }

        public void TestStarted(ITestAdaptor test)
        {
            if (test == null || test.IsSuite) return;
            MonocleBridgeServer.BroadcastEvent("testStarted", new Dictionary<string, object>
            {
                ["runId"] = _activeRunId ?? string.Empty,
                ["testMode"] = _activeTestMode,
                ["id"] = test.Id ?? string.Empty,
                ["name"] = test.Name ?? string.Empty,
                ["fullName"] = test.FullName ?? string.Empty
            });
        }

        public void TestFinished(ITestResultAdaptor result)
        {
            if (result == null || (result.Test != null && result.Test.IsSuite)) return;

            MonocleBridgeServer.BroadcastEvent("testFinished", new Dictionary<string, object>
            {
                ["runId"] = _activeRunId ?? string.Empty,
                ["testMode"] = _activeTestMode,
                ["id"] = result.Test?.Id ?? string.Empty,
                ["name"] = result.Name ?? string.Empty,
                ["fullName"] = result.FullName ?? string.Empty,
                ["status"] = result.TestStatus.ToString(),
                ["durationMs"] = Math.Round(result.Duration * 1000.0, 3),
                ["message"] = result.Message ?? string.Empty,
                ["stackTrace"] = result.StackTrace ?? string.Empty,
                ["output"] = result.Output ?? string.Empty
            });
        }

        public void RunFinished(ITestResultAdaptor result)
        {
            MonocleBridgeServer.BroadcastEvent("testRunFinished", new Dictionary<string, object>
            {
                ["runId"] = _activeRunId ?? string.Empty,
                ["testMode"] = _activeTestMode,
                ["status"] = result?.TestStatus.ToString() ?? "Passed",
                ["passed"] = result?.PassCount ?? 0,
                ["failed"] = result?.FailCount ?? 0,
                ["skipped"] = result?.SkipCount ?? 0,
                ["inconclusive"] = result?.InconclusiveCount ?? 0,
                ["durationMs"] = Math.Round((result?.Duration ?? 0.0) * 1000.0, 3)
            });
        }

        // ---------------------------------------------------------------------
        // Test Tree Serialization
        // ---------------------------------------------------------------------

        private static Dictionary<string, object> SerializeTestNode(ITestAdaptor node, string modeStr)
        {
            if (node == null) return null;

            string typeName = node.TypeInfo?.FullName;
            string assemblyName = node.TypeInfo?.Assembly?.GetName()?.Name;
            string methodName = node.Method?.Name;

            // Assembly suite nodes carry ".dll" as their Name when TypeInfo is null
            if (string.IsNullOrEmpty(assemblyName) &&
                node.IsSuite &&
                !string.IsNullOrEmpty(node.Name) &&
                node.Name.EndsWith(".dll", StringComparison.OrdinalIgnoreCase))
            {
                assemblyName = node.Name.Substring(0, node.Name.Length - 4);
            }

            var childrenList = new List<object>();
            if (node.HasChildren && node.Children != null)
            {
                foreach (ITestAdaptor child in node.Children)
                {
                    Dictionary<string, object> serializedChild = SerializeTestNode(child, modeStr);
                    if (serializedChild != null)
                    {
                        childrenList.Add(serializedChild);
                    }
                }
            }

            var cats = new List<object>();
            if (node.Categories != null)
            {
                foreach (string c in node.Categories)
                {
                    if (!string.IsNullOrEmpty(c)) cats.Add(c);
                }
            }

            return new Dictionary<string, object>
            {
                ["id"] = node.Id ?? string.Empty,
                ["name"] = node.Name ?? string.Empty,
                ["fullName"] = node.FullName ?? string.Empty,
                ["testMode"] = modeStr,
                ["isSuite"] = node.IsSuite,
                ["testCaseCount"] = node.TestCaseCount,
                ["runState"] = node.RunState.ToString(),
                ["assemblyName"] = assemblyName,
                ["typeName"] = typeName,
                ["methodName"] = methodName,
                ["categories"] = cats,
                ["children"] = childrenList
            };
        }

        private static string[] ExtractStringArray(Dictionary<string, object> dict, string key)
        {
            if (dict == null || !dict.TryGetValue(key, out object val) || val is not List<object> list)
            {
                return Array.Empty<string>();
            }
            return list
                .OfType<string>()
                .Where(s => !string.IsNullOrWhiteSpace(s))
                .Select(s => s.Trim())
                .ToArray();
        }
    }
}
