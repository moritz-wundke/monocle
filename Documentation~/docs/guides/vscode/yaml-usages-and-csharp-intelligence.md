---
id: yaml-usages-and-csharp-intelligence
title: Scene & Prefab YAML Usages & Unity C# Intelligence (VS Code & VSIX)
description: Worker-thread Scene, Prefab & UnityEvent usage CodeLenses, safe [FormerlySerializedAs] field renames, 60+ Unity Event Function generator, magic-string completions, Unity Docs, and Roslyn analyzers in VS Code and VSIX editors.
sidebar_label: YAML Usages & C# Intelligence
sidebar_position: 7
---

# Scene & Prefab YAML Usages & Unity C# Intelligence

Standard C# language servers only see `.cs` references—leaving `MonoBehaviour` classes with `0 C# references` even when attached to dozens of Prefabs, `UnityEvent` UI button callbacks appearing unused, serialized field renames silently wiping Inspector values, and magic strings (`CompareTag`, `LoadScene`, `StartCoroutine`) prone to typos. Monocle adds Unity-native YAML and C# intelligence across every VSIX editor.

---

## Scene, Prefab & `UnityEvent` YAML Usage CodeLens

When your project uses Unity's default **Force Text** asset serialization (`Edit > Project Settings > Editor > Asset Serialization > Mode: Force Text`), Monocle incrementally indexes `.unity` scenes, `.prefab` prefabs, `.asset` ScriptableObjects, and `.controller` / `.overridecontroller` animators in a background Node.js `worker_threads` worker—keeping your editor UI 100% responsive even on large projects.

![Scene, Prefab, and UnityEvent YAML Usage CodeLenses and Asset Usages QuickPick](/img/screenshots/yaml-usages-codelens.png)

### What Monocle Indexes & Displays
- **Class-Level Asset Usages:** Above every `MonoBehaviour`, `ScriptableObject`, and `StateMachineBehaviour`, Monocle matches the script's `.cs.meta` GUID against YAML `m_Script: {fileID: ..., guid: ...}` blocks and displays a breakdown such as:
  ```text
  4 asset usages (1 Scene, 3 Prefabs)
  ```
- **Method-Level `UnityEvent` Usages:** Above instance methods bound in Inspector `m_PersistentCalls` (`Button.onClick`, `Toggle.onValueChanged`, custom `UnityEvent` fields), Monocle displays:
  ```text
  2 UnityEvent usages (1 Scene, 1 Prefab)
  ```
- **Full GameObject Hierarchy Reconstruction:** Rather than showing raw file names alone, Monocle reconstructs the YAML `Transform` / `RectTransform` parent chain (including nested Prefab `PrefabInstance` modifications) to show exact Hierarchy paths like `Canvas/HUD/TopOverlay/HealthBarPanel`.

### Highlighting GameObjects in Unity or Jumping to YAML
Click any `asset usages` or `UnityEvent usages` CodeLens to open the searchable **Asset Usages QuickPick**:

- **Highlight in Unity Hierarchy (Live Bridge Connected):** Press **`Enter`** on any usage to select and yellow-ping the asset—or for `.unity` scenes, highlight the **exact GameObject inside Unity's Hierarchy window** when that scene is loaded!
- **Jump Directly to YAML Line:** Click the **`Open YAML File in Editor`** file icon button on the right side of any row (or press `Enter` while Unity is offline) to open the `.unity` / `.prefab` / `.asset` file right at the referencing component line.
- **Manual Rescan:** Run **`Monocle: Rebuild Unity Scene & Prefab Usage Index`** (`monocle.rebuildYamlIndex`) at any time to force a full rescan.

---

## Safe `[FormerlySerializedAs]` Serialized Field Rename

Using a standard C# `F2` rename on a `[SerializeField]` or serialized `public` field updates your `.cs` code—but Unity scenes and prefabs still store the old field name in YAML, **resetting every configured Inspector value to default**!

![Safe [FormerlySerializedAs] field rename refactoring and Generate Unity Event Functions QuickPick](/img/screenshots/safe-serialized-rename-and-events.png)

### How to Rename a Serialized Field Safely
1. Place your cursor on any `[SerializeField]` or serialized `public` field inside a `MonoBehaviour`, `ScriptableObject`, or `[Serializable]` class/struct.
2. Press **`Cmd+.`** / **`Ctrl+.`** (Quick Fix / Refactor lightbulb), right-click in the editor, or open the Command Palette and choose:
   **`Monocle: Rename Serialized Field Safely (Add [FormerlySerializedAs])...`**
3. Enter the new field name and press **`Enter`**.

Monocle automatically:
1. Executes a full **solution-wide C# rename** via your active C# language server (`vscode.executeDocumentRenameProvider`, with a class-scoped identifier fallback if no language server is running).
2. Adds `using UnityEngine.Serialization;` to the top of the file if not already imported.
3. Attaches `[FormerlySerializedAs("<oldFieldName>")]` to the field declaration (avoiding duplicates if `[FormerlySerializedAs("<oldFieldName>")]` already exists from an earlier rename).

---

## Generate Unity Event Functions & Implicit Usage Hints

### Generating Lifecycle Callbacks (60+ Official Unity Messages)
1. Place your cursor anywhere inside a `MonoBehaviour`, `ScriptableObject`, `StateMachineBehaviour`, `Editor`, `EditorWindow`, or `AssetPostprocessor` class.
2. Press **`Cmd+.`** / **`Ctrl+.`** (or right-click → **`Generate Unity Event Functions...`**).
3. Monocle opens a **multi-select QuickPick** tailored to that base class (filtering out event methods already declared in the class):
   - **`MonoBehaviour` (28 messages):** `Awake`, `OnEnable`, `Start`, `Update`, `FixedUpdate`, `LateUpdate`, `OnDisable`, `OnDestroy`, `OnValidate`, `Reset`, 3D & 2D `OnTrigger*` / `OnCollision*`, `OnDrawGizmos*`, `OnApplicationPause/Focus/Quit`, `OnBecameVisible/Invisible`, `OnAnimatorMove/IK`.
   - **`ScriptableObject` (6 messages):** `Awake`, `OnEnable`, `OnDisable`, `OnDestroy`, `OnValidate`, `Reset`.
   - **`StateMachineBehaviour` (5 messages):** `OnStateEnter`, `OnStateUpdate`, `OnStateExit`, `OnStateMove`, `OnStateIK`.
   - **`Editor` (6 messages):** `OnEnable`, `OnDisable`, `OnInspectorGUI`, `CreateInspectorGUI` (UI Toolkit), `OnSceneGUI`, `HasPreviewGUI`.
   - **`EditorWindow` (10 messages):** `CreateGUI` (UI Toolkit), `OnEnable`, `OnDisable`, `OnGUI`, `Update`, `OnInspectorUpdate`, `OnSelectionChange`, `OnFocus`, `OnLostFocus`, `OnDestroy`.
   - **`AssetPostprocessor` (6 messages):** `OnPreprocessTexture/Model/Audio`, `OnPostprocessTexture/Model`, `OnPostprocessAllAssets`.
4. Select as many callbacks as you need and press **`Enter`**—Monocle inserts properly indented method stubs before the class's closing brace and places your cursor inside the first generated method body.
   - *Tip:* Enable `"monocle.csharp.includeEventXmlDocs": true` to include `/// <summary>...</summary>` comments above generated callbacks.

### Implicit `Unity event` & `Unity callback` CodeLenses
When `monocle.csharp.implicitUsageHints` is `true`, Monocle renders non-intrusive CodeLens indicators above engine-invoked methods so you can distinguish Unity callbacks from dead code at a glance:
- **`Unity event`** — Known lifecycle messages on Unity base classes (`Awake`, `OnTriggerEnter`, `CreateGUI`, etc.).
- **`Unity callback`** — Methods decorated with `[RuntimeInitializeOnLoadMethod]`, `[InitializeOnLoadMethod]`, `[MenuItem]`, or `[ContextMenu]`.

---

## Magic-String IntelliSense, Unity Docs & Roslyn Analyzers

![Magic-String IntelliSense from ProjectSettings, version-matched Unity Docs hover link, and Microsoft.Unity.Analyzers](/img/screenshots/magic-strings-docs-analyzers.png)

### 1. ProjectSettings & Class Magic-String Completions (`monocle.csharp.magicStringCompletions`)
Type **`"`** inside any of the following Unity APIs in C# to get live, typo-free IntelliSense completions sourced directly from your project's YAML `ProjectSettings/` and enclosing class:

| Unity API Context | Completion Source | Details Shown |
| :--- | :--- | :--- |
| `CompareTag("...")`, `FindWithTag("...")`, `FindGameObjectsWithTag("...")`, `.tag == "..."` | Unity built-in tags + `ProjectSettings/TagManager.asset` | Built-in vs custom project tag |
| `LayerMask.NameToLayer("...")`, `LayerMask.GetMask("...", "...")` | `ProjectSettings/TagManager.asset` | Exact layer index (`Layer 8`) |
| `SortingLayer.NameToID("...")`, `.sortingLayerName = "..."` | `ProjectSettings/TagManager.asset` | Sorting Layer order |
| `SceneManager.LoadScene("...")`, `LoadSceneAsync`, `UnloadSceneAsync`, `GetSceneByName` | `ProjectSettings/EditorBuildSettings.asset` | Build Index & enabled/disabled status (`Assets/Scenes/...`) |
| `Input.GetAxis("...")`, `GetAxisRaw`, `GetButton`, `GetButtonDown`, `GetButtonUp` | `ProjectSettings/InputManager.asset` | Configured Legacy Input Manager axes |
| `StartCoroutine("...")`, `StopCoroutine("...")` | Enclosing C# class | Non-static `IEnumerator` coroutine methods |
| `Invoke("...")`, `InvokeRepeating`, `CancelInvoke`, `IsInvoking` | Enclosing C# class | Non-static `void` methods |

### 2. Version-Matched Offline & Online Unity Scripting Reference
- **Hover Links (`monocle.csharp.unityDocsHoverLink`):** Hover any common `UnityEngine` / `UnityEditor` type (`MonoBehaviour`, `AssetDatabase`, `Physics`, `SerializeField`, etc.), any `UnityEngine.*` / `UnityEditor.*` qualified member, or any Unity event function (`OnTriggerEnter` → `MonoBehaviour.OnTriggerEnter`) to click **`Open in Unity <major.minor> Scripting Reference ↗`**.
- **Command / Context Menu (`monocle.openUnityDocs`):** Right-click any symbol in a `.cs` file (or run **`Monocle: Open Unity Scripting Reference`**) to look up the symbol under your cursor or enter an API query.
- **Offline-First Resolution:** If local Unity Documentation was installed via Unity Hub alongside your Editor (`Documentation/en/ScriptReference/*.html`), Monocle opens the instant local HTML file; otherwise it opens the exact `<major.minor>` Scripting Reference search on `docs.unity3d.com`.

### 3. One-Click `Microsoft.Unity.Analyzers` Roslyn Integration
Bring all official open-source Unity Roslyn diagnostics and Quick Fixes (`UNT0001` through `UNT0039`—catching `UnityEngine.Object` `?.` / `??` lifetime bugs, `new MonoBehaviour()`, empty `Update()` methods, tag comparisons, and physics allocation anti-patterns) into **every** Roslyn-based VSIX editor (**C# Dev Kit**, **DotRush** on Open VSX / RSCode, **OmniSharp**):

1. Run **Assets > Monocle > Install or Update Unity Roslyn Analyzers** in Unity Editor, **or** run **`Monocle: Install or Update Microsoft.Unity.Analyzers (Roslyn)`** (`monocle.installUnityAnalyzers`) from your IDE Command Palette while connected to Unity.
2. Monocle downloads the latest stable `Microsoft.Unity.Analyzers.dll` from NuGet into `Library/Monocle/Analyzers/` (nothing binary is added to Git).
3. Whenever `enableUnityRoslynAnalyzers` is `true` in `ProjectSettings/Monocle.json`, `MonocleWorkspaceSync.OnGeneratedCSProject` automatically injects `<Analyzer Include="..." />` strictly into editable `.csproj` assemblies (`Assets/` and writable `Embedded` / `Local` UPM packages, skipping `Library/PackageCache`).
