using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using UnityEditor;
using UnityEditor.PackageManager;
using UnityEditor.PackageManager.Requests;
using UnityEngine;

namespace MoritzWundke.Monocle.Editor
{
    /// <summary>
    /// Bridges <see cref="MonocleExternalCodeEditor"/> to Unity's <c>com.unity.ide.visualstudio</c>
    /// (<c>SdkStyleProjectGeneration</c> / <c>ProjectGeneration</c>) via reflection so SDK-style <c>.csproj</c>
    /// and <c>.sln</c>/<c>.slnx</c> files remain active when RSCode, Zed, or a third-party Monocle IDE plugin
    /// is selected as Unity's External Script Editor—without taking a hard compile-time assembly dependency.
    /// </summary>
    internal static class MonocleCsprojGeneratorBridge
    {
        private const string VstuAssemblyName = "Microsoft.Unity.VisualStudio.Editor";
        private const string VstuPackageId = "com.unity.ide.visualstudio";
        private const string ProjectGenFlagPrefsKey = "unity_project_generation_flag";

        // Matches Microsoft.Unity.VisualStudio.Editor.ProjectGenerationFlag bit values
        [Flags]
        internal enum GenerationFlags
        {
            None = 0,
            Embedded = 1,
            Local = 2,
            Registry = 4,
            Git = 8,
            BuiltIn = 16,
            Unknown = 32,
            PlayerAssemblies = 64,
            LocalTarBall = 128
        }

        private static bool _resolved;
        private static object _generatorInstance;
        private static MethodInfo _syncMethod;
        private static MethodInfo _syncIfNeededMethod;
        private static MethodInfo _hasSolutionBeenGeneratedMethod;
        private static PropertyInfo _assemblyNameProviderProp;
        private static MethodInfo _toggleProjectGenerationMethod;
        private static PropertyInfo _projectGenerationFlagProp;
        private static Type _flagEnumType;
        private static bool _isSdkStyleGenerator;
        private static AddRequest _pendingVstuInstallRequest;

        public static bool IsGeneratorAvailable
        {
            get
            {
                EnsureGeneratorResolved();
                return _generatorInstance != null && _syncMethod != null;
            }
        }

        internal static bool IsVstuInstallInProgress =>
            _pendingVstuInstallRequest != null && !_pendingVstuInstallRequest.IsCompleted;

        internal static void RequestInstallVisualStudioEditorPackage() =>
            InstallVisualStudioEditorPackage();

        internal static void EnsureEmbeddedAndLocalFlagsEnabled()
        {
            EnsureGeneratorResolved();
            GenerationFlags flags = ReadCurrentFlags();
            if ((flags & GenerationFlags.Embedded) == 0)
            {
                ToggleFlag(GenerationFlags.Embedded, flags);
                flags = ReadCurrentFlags();
            }
            if ((flags & GenerationFlags.Local) == 0)
            {
                ToggleFlag(GenerationFlags.Local, flags);
            }
        }

        public static void EnsureSolutionGenerated()
        {
            EnsureGeneratorResolved();
            if (_generatorInstance == null || _syncMethod == null) return;

            try
            {
                if (_hasSolutionBeenGeneratedMethod != null)
                {
                    object hasSln = _hasSolutionBeenGeneratedMethod.Invoke(_generatorInstance, null);
                    if (hasSln is bool exists && exists)
                    {
                        return;
                    }
                }

                _syncMethod.Invoke(_generatorInstance, null);
            }
            catch (Exception ex)
            {
                Debug.LogWarning($"[Monocle] Failed to generate initial C# solution files: {ex.Message}");
            }
        }

        public static void SyncAll()
        {
            EnsureGeneratorResolved();
            if (_generatorInstance == null || _syncMethod == null) return;

            try
            {
                _syncMethod.Invoke(_generatorInstance, null);
            }
            catch (Exception ex)
            {
                Debug.LogWarning($"[Monocle] Failed to sync .csproj / solution files: {ex.Message}");
            }
        }

        public static void SyncIfNeeded(
            string[] addedFiles,
            string[] deletedFiles,
            string[] movedFiles,
            string[] movedFromFiles,
            string[] importedFiles)
        {
            EnsureGeneratorResolved();
            if (_generatorInstance == null || _syncIfNeededMethod == null) return;

            try
            {
                IEnumerable<string> affected = (addedFiles ?? Array.Empty<string>())
                    .Union(deletedFiles ?? Array.Empty<string>())
                    .Union(movedFiles ?? Array.Empty<string>())
                    .Union(movedFromFiles ?? Array.Empty<string>());

                _syncIfNeededMethod.Invoke(
                    _generatorInstance,
                    new object[] { affected, importedFiles ?? Array.Empty<string>() });
            }
            catch (Exception ex)
            {
                Debug.LogWarning($"[Monocle] Failed during incremental .csproj sync: {ex.Message}");
            }
        }

        public static void DrawProjectGenerationPreferencesGui()
        {
            EnsureGeneratorResolved();

            if (_generatorInstance == null)
            {
                EditorGUILayout.HelpBox(
                    "Install Unity's 'Visual Studio Editor' package (com.unity.ide.visualstudio 2.0.20+) so Monocle can generate modern SDK-style .csproj and .sln/.slnx files for Roslyn C# intelligence.",
                    MessageType.Warning);

                using (new EditorGUI.DisabledScope(_pendingVstuInstallRequest != null && !_pendingVstuInstallRequest.IsCompleted))
                {
                    if (GUILayout.Button("Install com.unity.ide.visualstudio", GUILayout.Width(252f)))
                    {
                        InstallVisualStudioEditorPackage();
                    }
                }
                return;
            }

            EditorGUILayout.LabelField("Generate .csproj files for:");
            EditorGUI.indentLevel++;
            {
                GenerationFlags currentFlags = ReadCurrentFlags();
                DrawFlagToggle(currentFlags, GenerationFlags.Embedded, "Embedded packages", string.Empty);
                DrawFlagToggle(currentFlags, GenerationFlags.Local, "Local packages", string.Empty);
                DrawFlagToggle(currentFlags, GenerationFlags.Registry, "Registry packages", string.Empty);
                DrawFlagToggle(currentFlags, GenerationFlags.Git, "Git packages", string.Empty);
                DrawFlagToggle(currentFlags, GenerationFlags.BuiltIn, "Built-in packages", string.Empty);
                DrawFlagToggle(currentFlags, GenerationFlags.LocalTarBall, "Local tarball", string.Empty);
                DrawFlagToggle(currentFlags, GenerationFlags.Unknown, "Packages from unknown sources", string.Empty);

                if (!_isSdkStyleGenerator)
                {
                    DrawFlagToggle(
                        currentFlags,
                        GenerationFlags.PlayerAssemblies,
                        "Player projects",
                        "For each player project generate an additional csproj with the name 'project-player.csproj'");
                }

                Rect btnRect = EditorGUI.IndentedRect(EditorGUILayout.GetControlRect());
                btnRect.width = 252f;
                if (GUI.Button(btnRect, "Regenerate project files"))
                {
                    SyncAll();
                    MonocleIdeRouter.RequestSync(isManualSync: true);
                }
            }
            EditorGUI.indentLevel--;
        }

        private static void DrawFlagToggle(GenerationFlags currentFlags, GenerationFlags flag, string label, string tooltip)
        {
            bool prev = (currentFlags & flag) == flag;
            bool next = EditorGUILayout.Toggle(new GUIContent(label, tooltip), prev);
            if (next != prev)
            {
                ToggleFlag(flag, currentFlags);
            }
        }

        internal static GenerationFlags ReadCurrentFlags()
        {
            try
            {
                if (_generatorInstance != null && _assemblyNameProviderProp != null && _projectGenerationFlagProp != null)
                {
                    object provider = _assemblyNameProviderProp.GetValue(_generatorInstance);
                    if (provider != null)
                    {
                        object val = _projectGenerationFlagProp.GetValue(provider);
                        if (val != null)
                        {
                            return (GenerationFlags)Convert.ToInt32(val);
                        }
                    }
                }
            }
            catch
            {
                // Fall back to EditorPrefs
            }

            return (GenerationFlags)EditorPrefs.GetInt(
                ProjectGenFlagPrefsKey,
                (int)(GenerationFlags.Embedded | GenerationFlags.Local));
        }

        internal static void ToggleFlag(GenerationFlags flag, GenerationFlags currentFlags)
        {
            try
            {
                if (_generatorInstance != null &&
                    _assemblyNameProviderProp != null &&
                    _toggleProjectGenerationMethod != null &&
                    _flagEnumType != null)
                {
                    object provider = _assemblyNameProviderProp.GetValue(_generatorInstance);
                    if (provider != null)
                    {
                        object enumArg = Enum.ToObject(_flagEnumType, (int)flag);
                        _toggleProjectGenerationMethod.Invoke(provider, new[] { enumArg });
                        return;
                    }
                }
            }
            catch
            {
                // Fall back to direct EditorPrefs update
            }

            GenerationFlags updated = currentFlags ^ flag;
            EditorPrefs.SetInt(ProjectGenFlagPrefsKey, (int)updated);
        }

        private static void EnsureGeneratorResolved()
        {
            if (_resolved) return;
            _resolved = true;

            try
            {
                Assembly vstuAsm = AppDomain.CurrentDomain
                    .GetAssemblies()
                    .FirstOrDefault(a => string.Equals(a.GetName().Name, VstuAssemblyName, StringComparison.Ordinal));

                if (vstuAsm == null) return;

                const BindingFlags AllFlags = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance;

                // Prefer modern SdkStyleProjectGeneration (VSTU 2.0.20+ used by VS Code / Roslyn LSP),
                // falling back to LegacyStyleProjectGeneration or ProjectGeneration on older VSTU versions.
                Type sdkGenType = vstuAsm.GetType("Microsoft.Unity.VisualStudio.Editor.SdkStyleProjectGeneration");
                Type baseGenType = vstuAsm.GetType("Microsoft.Unity.VisualStudio.Editor.ProjectGeneration");
                Type iGenType = vstuAsm.GetType("Microsoft.Unity.VisualStudio.Editor.IGenerator");
                _flagEnumType = vstuAsm.GetType("Microsoft.Unity.VisualStudio.Editor.ProjectGenerationFlag");

                if (sdkGenType != null)
                {
                    ConstructorInfo ctor = sdkGenType.GetConstructor(AllFlags, binder: null, Type.EmptyTypes, modifiers: null);
                    if (ctor != null)
                    {
                        _generatorInstance = ctor.Invoke(null);
                        _isSdkStyleGenerator = true;
                    }
                }

                if (_generatorInstance == null && baseGenType != null && !baseGenType.IsAbstract)
                {
                    string projectRoot = MonocleWorkspaceSync.GetProjectRoot();
                    ConstructorInfo dirCtor = baseGenType.GetConstructor(
                        AllFlags,
                        binder: null,
                        new[] { typeof(string) },
                        modifiers: null);
                    if (dirCtor != null)
                    {
                        _generatorInstance = dirCtor.Invoke(new object[] { projectRoot });
                    }
                    else
                    {
                        ConstructorInfo emptyCtor = baseGenType.GetConstructor(AllFlags, binder: null, Type.EmptyTypes, modifiers: null);
                        if (emptyCtor != null)
                        {
                            _generatorInstance = emptyCtor.Invoke(null);
                        }
                    }
                }

                if (_generatorInstance == null) return;

                Type methodSource = iGenType ?? _generatorInstance.GetType();
                _syncMethod = methodSource.GetMethod("Sync", AllFlags, binder: null, Type.EmptyTypes, modifiers: null)
                              ?? _generatorInstance.GetType().GetMethod("Sync", AllFlags, binder: null, Type.EmptyTypes, modifiers: null);

                _syncIfNeededMethod = methodSource.GetMethod(
                    "SyncIfNeeded",
                    AllFlags,
                    binder: null,
                    new[] { typeof(IEnumerable<string>), typeof(IEnumerable<string>) },
                    modifiers: null)
                    ?? _generatorInstance.GetType().GetMethod(
                        "SyncIfNeeded",
                        AllFlags,
                        binder: null,
                        new[] { typeof(IEnumerable<string>), typeof(IEnumerable<string>) },
                        modifiers: null);

                _hasSolutionBeenGeneratedMethod = methodSource.GetMethod(
                    "HasSolutionBeenGenerated",
                    AllFlags,
                    binder: null,
                    Type.EmptyTypes,
                    modifiers: null)
                    ?? _generatorInstance.GetType().GetMethod(
                        "HasSolutionBeenGenerated",
                        AllFlags,
                        binder: null,
                        Type.EmptyTypes,
                        modifiers: null);

                _assemblyNameProviderProp = methodSource.GetProperty("AssemblyNameProvider", AllFlags)
                                            ?? _generatorInstance.GetType().GetProperty("AssemblyNameProvider", AllFlags);

                if (_assemblyNameProviderProp != null)
                {
                    Type providerType = _assemblyNameProviderProp.PropertyType;
                    _projectGenerationFlagProp = providerType.GetProperty("ProjectGenerationFlag", AllFlags);
                    if (_flagEnumType != null)
                    {
                        _toggleProjectGenerationMethod = providerType.GetMethod(
                            "ToggleProjectGeneration",
                            AllFlags,
                            binder: null,
                            new[] { _flagEnumType },
                            modifiers: null);
                    }
                }
            }
            catch (Exception ex)
            {
                Debug.LogWarning($"[Monocle] Could not initialize VSTU project generator bridge: {ex.Message}");
                _generatorInstance = null;
            }
        }

        private static void InstallVisualStudioEditorPackage()
        {
            if (_pendingVstuInstallRequest != null && !_pendingVstuInstallRequest.IsCompleted) return;
            Debug.Log($"[Monocle] Installing '{VstuPackageId}' via Unity Package Manager...");
            _pendingVstuInstallRequest = Client.Add(VstuPackageId);
            EditorApplication.update += PollVstuInstall;
        }

        private static void PollVstuInstall()
        {
            if (_pendingVstuInstallRequest == null)
            {
                EditorApplication.update -= PollVstuInstall;
                return;
            }
            if (!_pendingVstuInstallRequest.IsCompleted) return;

            EditorApplication.update -= PollVstuInstall;
            if (_pendingVstuInstallRequest.Status == StatusCode.Success)
            {
                _resolved = false;
                Debug.Log($"[Monocle] Installed '{VstuPackageId}'. Regenerating C# project files...");
                SyncAll();
            }
            else
            {
                Debug.LogWarning($"[Monocle] Failed to install '{VstuPackageId}': {_pendingVstuInstallRequest.Error?.message}");
            }
            _pendingVstuInstallRequest = null;
        }
    }
}
