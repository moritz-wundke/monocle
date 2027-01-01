---
id: yaml-usages-and-csharp-intelligence
title: Scene & Prefab YAML Usages & Unity C# Tools (VS Code & VSIX)
description: Worker-thread Scene, Prefab & UnityEvent usage CodeLenses, [FormerlySerializedAs] field renames, Unity Event Function generator, string completions, Unity Docs, and Roslyn analyzers in VS Code and VSIX editors.
sidebar_label: YAML Usages & C# Tools
sidebar_position: 7
---

# Scene & Prefab YAML Usages & Unity C# Tools

C# language servers only track `.cs` references: `MonoBehaviour` scripts attached to Prefabs show `0 references`, `UnityEvent` callbacks look unused, plain `F2` renames on serialized fields drop Inspector values, and string literals in `CompareTag` or `LoadScene` go unchecked. Monocle adds YAML asset indexing and Unity C# helpers across VSIX editors.

---

## Scene, Prefab & `UnityEvent` YAML Usage CodeLens

For projects using Unity's default **Force Text** serialization (`Edit > Project Settings > Editor > Asset Serialization > Mode: Force Text`), Monocle indexes `.unity` scenes, `.prefab` prefabs, `.asset` ScriptableObjects, and `.controller` / `.overridecontroller` animators on a background `worker_threads` worker.

![Scene, Prefab, and UnityEvent YAML Usage CodeLenses and Asset Usages QuickPick](/img/screenshots/yaml-usages-codelens.png)

- **Class Usages:** Matches each script's `.cs.meta` GUID against `m_Script: {fileID: ..., guid: ...}` entries and renders counts such as `4 asset usages (1 Scene, 3 Prefabs)` above `MonoBehaviour`, `ScriptableObject`, and `StateMachineBehaviour` classes.
- **Method `UnityEvent` Usages:** Matches `m_PersistentCalls` bindings (`Button.onClick`, custom `UnityEvent` fields) and renders `2 UnityEvent usages (1 Scene, 1 Prefab)` above target methods.
- **Hierarchy Paths:** Reconstructs YAML `Transform` / `RectTransform` parent chains (including `PrefabInstance` overrides) to show full paths like `Canvas/HUD/TopOverlay/HealthBarPanel`.

### Jumping to Unity or YAML
Click an `asset usages` or `UnityEvent usages` CodeLens to open the **Asset Usages QuickPick**:

- **Highlight in Unity:** Press **`Enter`** while connected to Unity to ping the asset—or highlight the specific GameObject in Unity's Hierarchy window if the scene is loaded.
- **Open YAML Line:** Click the **`Open YAML File in Editor`** icon on any row (or press `Enter` while Unity is offline) to jump directly to the referencing YAML line.
- **Manual Rescan:** Run **`Monocle: Rebuild Unity Scene & Prefab Usage Index`** (`monocle.rebuildYamlIndex`) to force a full re-index.

---

## Safe `[FormerlySerializedAs]` Field Rename

Renaming a `[SerializeField]` or serialized `public` field with a plain `F2` rename updates C# references, but scenes and prefabs still serialize the old field name and lose their Inspector values.

![Safe [FormerlySerializedAs] field rename refactoring and Generate Unity Event Functions QuickPick](/img/screenshots/safe-serialized-rename-and-events.png)

1. Place the cursor on a `[SerializeField]` or serialized `public` field in a `MonoBehaviour`, `ScriptableObject`, or `[Serializable]` type.
2. Press **`Cmd+.`** / **`Ctrl+.`** (or open the Command Palette) and select **`Monocle: Rename Serialized Field Safely (Add [FormerlySerializedAs])...`**.
3. Enter the new field name and press **`Enter`**.

Monocle runs a solution-wide C# rename via your language server, adds `using UnityEngine.Serialization;` if missing, and attaches `[FormerlySerializedAs("<oldFieldName>")]` (skipping duplicates from earlier renames).

---

## Unity Event Generator & Implicit Usage Hints

### Generating Lifecycle Methods
1. Place the cursor inside a `MonoBehaviour`, `ScriptableObject`, `StateMachineBehaviour`, `Editor`, `EditorWindow`, or `AssetPostprocessor` class.
2. Press **`Cmd+.`** / **`Ctrl+.`** (or right-click → **`Generate Unity Event Functions...`**).
3. Select from 60+ lifecycle callbacks filtered to that base class (excluding methods already declared) and press **`Enter`**. Enable `"monocle.csharp.includeEventXmlDocs": true` to include `<summary>` XML comments.

### Implicit `Unity event` & `Unity callback` CodeLenses
When `monocle.csharp.implicitUsageHints` is `true`, Monocle labels engine-invoked methods above their declarations:
- **`Unity event`** — Lifecycle messages on Unity base classes (`Awake`, `OnTriggerEnter`, `CreateGUI`, etc.).
- **`Unity callback`** — Methods marked with `[RuntimeInitializeOnLoadMethod]`, `[InitializeOnLoadMethod]`, `[MenuItem]`, or `[ContextMenu]`.

---

## String Completions, Unity Docs & Roslyn Analyzers

![Magic-String IntelliSense from ProjectSettings, version-matched Unity Docs hover link, and Microsoft.Unity.Analyzers](/img/screenshots/magic-strings-docs-analyzers.png)

### 1. `ProjectSettings` & Method String Completions (`monocle.csharp.magicStringCompletions`)
Type **`"`** inside supported Unity calls for completions read from `ProjectSettings/*.asset` and the enclosing class:

| Unity API | Source | Details |
| :--- | :--- | :--- |
| `CompareTag("...")`, `FindWithTag("...")`, `FindGameObjectsWithTag("...")`, `.tag == "..."` | Built-in tags + `TagManager.asset` | Built-in vs custom tag |
| `LayerMask.NameToLayer("...")`, `LayerMask.GetMask("...")` | `TagManager.asset` | Layer index (`Layer 8`) |
| `SortingLayer.NameToID("...")`, `.sortingLayerName = "..."` | `TagManager.asset` | Sorting Layer order |
| `SceneManager.LoadScene("...")`, `LoadSceneAsync`, `UnloadSceneAsync`, `GetSceneByName` | `EditorBuildSettings.asset` | Build index & enabled state |
| `Input.GetAxis("...")`, `GetAxisRaw`, `GetButton*` | `InputManager.asset` | Legacy Input Manager axes |
| `StartCoroutine("...")`, `StopCoroutine("...")` | Enclosing C# class | Instance `IEnumerator` methods |
| `Invoke("...")`, `InvokeRepeating`, `CancelInvoke`, `IsInvoking` | Enclosing C# class | Instance `void` methods |

### 2. Version-Matched Unity Scripting Reference
- **Hover Links (`monocle.csharp.unityDocsHoverLink`):** Hover `UnityEngine` / `UnityEditor` types, qualified members, or lifecycle methods to click **`Open in Unity <major.minor> Scripting Reference ↗`**.
- **Command (`monocle.openUnityDocs`):** Right-click a symbol or run **`Monocle: Open Unity Scripting Reference`**. Opens local Unity Hub HTML docs (`Documentation/en/ScriptReference/*.html`) when installed, or `docs.unity3d.com` for your project's `<major.minor>` version.

### 3. `Microsoft.Unity.Analyzers` Roslyn Integration
To enable official Unity Roslyn rules and Quick Fixes (`UNT0001`–`UNT0039`):

1. Run **Assets > Monocle > Install or Update Unity Roslyn Analyzers** in Unity, or **`Monocle: Install or Update Microsoft.Unity.Analyzers (Roslyn)`** from your IDE while connected.
2. Monocle downloads `Microsoft.Unity.Analyzers.dll` from NuGet into `Library/Monocle/Analyzers/`.
3. While `enableUnityRoslynAnalyzers` is `true`, `MonocleWorkspaceSync.OnGeneratedCSProject` injects `<Analyzer Include="..." />` into editable `.csproj` files (`Assets/` and writable `Embedded` / `Local` packages, skipping `Library/PackageCache`).
