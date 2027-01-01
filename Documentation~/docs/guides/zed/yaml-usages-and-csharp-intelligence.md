---
id: yaml-usages-and-csharp-intelligence
title: YAML Asset Usages, Roslyn & C# Tools (Zed)
description: Unity 6 .slnx Roslyn C# configuration, Scene/Prefab/UnityEvent YAML usage inlay hints & Highlight in Unity actions, [FormerlySerializedAs] field renames, event generation, string completions, and Unity Docs hovers in Zed.
sidebar_label: YAML Usages & C# Tools
sidebar_position: 7
---

# YAML Asset Usages, Roslyn & C# Tools in Zed

Opening a Unity project (especially Unity 6 `.slnx` solutions or multi-root UPM workspaces) in Zed with default C# settings can trigger competing language servers (`omnisharp` alongside `roslyn`), `.NET 10` `FileBasedPrograms` false positives, `CS0433` `mscorlib`/`Unity.Tasks` type collisions, and no visibility into `.unity` Scene or `.prefab` YAML references. Monocle configures Zed's C# setup and YAML indexing automatically.

---

## 1. Roslyn C# Configuration for Unity

Install Zed's **C#** (`roslyn`) extension (`Cmd+Shift+X` / `Ctrl+Shift+X`) and select **Zed** in Unity External Tools. `ZedIdeBackend` and `MonocleWorkspaceSync.OnGeneratedCSProject` configure `.zed/settings.json` and generated `.csproj` files:

- **Exclusive `roslyn` Server (`"!omnisharp"`, `"!csharp-ls"`):** Prevents Zed's C# extension from spawning legacy `OmniSharp -lsp` alongside `roslyn` on `.slnx` projects.
- **Multi-Root Solution Pinning:** Pins `lsp.roslyn.initialization_options.solution` and `<ProjectRoot>/.vscode/settings.json` `dotnet.defaultSolution` to `<ProjectName>.slnx` (or `.sln`), while setting `"dotnet.defaultSolution": "disable"` inside the `UPM Packages` hub so Roslyn skips symlinked cache folders.
- **`.NET 10+` `FileBasedPrograms` Disabled:** Sets `dotnet_enable_file_based_programs: false` and `dotnet_enable_file_based_programs_when_ambiguous: false` so new scripts, `#if`-gated files, and symlinked UPM files do not fall back into single-file console-app mode.
- **`CompilationPipeline`-Aligned `.csproj` Output:**
  - Pins Unity's active C# `<LangVersion>` and isolates MSBuild `<AssemblySearchPaths>` (removing `<None Include="*.dll" />` items) to avoid `Unity.Tasks` / `mscorlib` `CS0433` collisions.
  - Preserves Unity Source Generators (UI Toolkit, Netcode, Entities) omitted by standard VSTU `.csproj` generation.
  - Emits `Library/Monocle/Style/UnityCompilerBaseline.globalconfig` to mute generic non-Unity `IDE*` style hints unless enabled in `.editorconfig` or Monocle Style Guide.
- **Editable-Only `Microsoft.Unity.Analyzers` (`UNT0001`–`UNT0039`):** Run **Assets > Monocle > Install or Update Unity Roslyn Analyzers** in Unity to download `Microsoft.Unity.Analyzers.dll` into `Library/Monocle/Analyzers/` and attach `<Analyzer>` entries only to editable `Assets/` and writable `Embedded` / `Local` `.csproj` files.

---

## 2. Scene, Prefab & `UnityEvent` YAML Usages

For projects using Unity's default **Force Text** serialization (`Edit > Project Settings > Editor > Asset Serialization > Mode: Force Text`), Monocle indexes `.unity` scenes, `.prefab` prefabs, `.asset` ScriptableObjects, and `.controller` animators on a background `worker_threads` worker, reconstructing GameObject `Transform` / `RectTransform` Hierarchy paths.

![HealthBarPresenter.cs in Zed showing YAML asset & UnityEvent usage inlay hints, Markdown hierarchy hover breakdown, and Cmd+. Highlight in Unity actions](/img/screenshots/zed-yaml-usages-inlay-and-hover.png)

### Via Zed Task
Open any `MonoBehaviour` or `ScriptableObject` script and spawn **`[Monocle] Find Scene & Prefab YAML Usages (Current Script)`** (`Option+Shift+R` / `Alt+Shift+T`) to list referencing scenes, prefabs, ScriptableObjects, and `UnityEvent` bindings.

### Live Inlay Hints, Hovers & Highlight in Unity (`monocle-unity-lsp`)
With the **`monocle-unity`** Zed extension installed (`inlay_hints.enabled: true` under `languages.CSharp`):

- **Class & Callback Inlay Hints:**
  - `public sealed class HealthBarPresenter : MonoBehaviour /* 4 Unity asset usages */`
  - `private void OnEnable() /* Unity event */` (marks lifecycle callbacks and `[RuntimeInitializeOnLoadMethod]` / `[InitializeOnLoadMethod]` methods)
  - `public void OnRetryClicked() /* 2 UnityEvent usages */`
- **YAML Hierarchy Hovers:** Hover a class or `UnityEvent`-bound method name to view referencing asset paths and Hierarchy paths (for example `Assets/Scenes/MainArena.unity → Canvas/HUD/TopOverlay/HealthBarPanel`).
- **Highlight in Unity (`Cmd+.`):** Press **`Cmd+.`** / **`Ctrl+.`** and select **`Highlight in Unity: <Asset> → <HierarchyPath>`** to ping the asset or select the GameObject inside Unity's Hierarchy window when that scene is open.

---

## 3. Safe `[FormerlySerializedAs]` Renames & Event Generation (`monocle-unity-lsp`)

![Safe [FormerlySerializedAs] field rename prep in PlayerStats.cs and Generate Unity Event Functions Code Actions in ArenaTrigger.cs inside Zed](/img/screenshots/zed-safe-rename-and-events.png)

### Safe `[FormerlySerializedAs]` Field Rename (2-Step Flow)
Renaming a `[SerializeField]` or serialized `public` field with `F2` alone updates C# code while losing serialized Scene and Prefab values. In Zed:

1. Place the cursor on the serialized field **before** renaming and press **`Cmd+.`** / **`Ctrl+.`**.
2. Select **`Add [FormerlySerializedAs("<oldName>")] (Safe Unity Rename Prep)`** to add `using UnityEngine.Serialization;` (if missing) and insert `[FormerlySerializedAs("<oldName>")]`.
3. Press **`F2`** (`editor: rename`) to run `roslyn`'s solution-wide C# symbol rename without losing Inspector values.

### Generate Unity Event Functions (`Cmd+.`)
Place the cursor inside a `MonoBehaviour`, `ScriptableObject`, `StateMachineBehaviour`, `Editor`, `EditorWindow`, or `AssetPostprocessor` class and press **`Cmd+.`** / **`Ctrl+.`** to insert undeclared lifecycle methods (`OnEnable()`, `OnTriggerEnter(Collider other)`, `OnValidate()`, `OnInspectorGUI()`, etc.) before the class's closing brace.

---

## 4. String Completions & Unity Scripting Reference Hovers

![ArenaPortalTrigger.cs in Zed showing TagManager magic-string completions, version-matched Unity 6000.0 Scripting Reference hover link, and Roslyn UNT0002 diagnostics](/img/screenshots/zed-magic-strings-docs-roslyn.png)

### `ProjectSettings` & Class String Completions (`monocle-unity-lsp`)
Type **`"`** inside supported Unity APIs for completions read from `ProjectSettings/*.asset` and the enclosing class:

| Unity API | Source | Details |
| :--- | :--- | :--- |
| `CompareTag("...")`, `FindWithTag("...")`, `FindGameObjectsWithTag("...")`, `.tag == "..."` | Built-in tags + `TagManager.asset` | Built-in vs custom tag |
| `LayerMask.NameToLayer("...")`, `LayerMask.GetMask("...")` | `TagManager.asset` | Layer index (`Layer 8`) |
| `SortingLayer.NameToID("...")`, `.sortingLayerName = "..."` | `TagManager.asset` | Sorting Layer order |
| `SceneManager.LoadScene("...")`, `LoadSceneAsync`, `UnloadSceneAsync`, `GetSceneByName` | `EditorBuildSettings.asset` | Build index & enabled state |
| `Input.GetAxis("...")`, `GetAxisRaw`, `GetButton*` | `InputManager.asset` | Legacy Input Manager axes |
| `StartCoroutine("...")`, `StopCoroutine("...")` | Enclosing C# class | Instance `IEnumerator` methods |
| `Invoke("...")`, `InvokeRepeating`, `CancelInvoke`, `IsInvoking` | Enclosing C# class | Instance `void` methods |

### Unity Scripting Reference Hovers
Hover `UnityEngine` / `UnityEditor` types, qualified members, or lifecycle callbacks in Zed to click **`Open <Symbol> in Unity <major.minor> Scripting Reference ↗`** (opening local Unity Hub offline HTML documentation if installed, or `docs.unity3d.com` online).
