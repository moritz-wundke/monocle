---
id: yaml-usages-and-csharp-intelligence
title: YAML Asset Usages, Unity-Faithful Roslyn & C# Intelligence (Zed)
description: Zero-noise Unity 6 .slnx Roslyn C# configuration, Scene/Prefab/UnityEvent YAML usage inlay hints & Highlight in Unity actions, safe [FormerlySerializedAs] field renames, event generation, magic-string completions, and Unity Docs hovers in Zed.
sidebar_label: YAML Usages & C# Intelligence
sidebar_position: 7
---

# YAML Asset Usages, Unity-Faithful Roslyn & C# Intelligence in Zed

Out of the box, opening a Unity project (especially Unity 6 `.slnx` solutions like `ApexArena.slnx` or multi-root UPM workspaces) in Zed with default C# extensions often causes competing language servers (`omnisharp` + `roslyn`), `.NET 10` `FileBasedPrograms` false errors, `CS0433` `mscorlib`/`Unity.Tasks` type collisions, and zero visibility into `.unity` Scene or `.prefab` YAML references. Monocle solves every one of those issues automatically.

---

## 1. Zero-Noise, Unity-Faithful Roslyn C# Setup

Install Zed's official **C#** (`roslyn`) extension (`Cmd+Shift+X` / `Ctrl+Shift+X`) and select **Zed** in Unity's External Tools. `ZedIdeBackend` and `MonocleWorkspaceSync.OnGeneratedCSProject` configure both `.zed/settings.json` and Unity's `.csproj` files so Roslyn matches Unity's internal compiler 1:1:

- **Exclusive `roslyn` Execution (`"!omnisharp"`, `"!csharp-ls"`):** Zed's C# extension registers multiple servers under `CSharp`; without explicit negations, `"..."` spawns legacy `OmniSharp -lsp` in parallel—which ignores `.slnx`, crawls `Library/PackageCache`, and floods Zed with bogus diagnostics. Monocle disables competing servers automatically unless you explicitly opt in.
- **Multi-Root Solution Pinning:** Pins `lsp.roslyn.initialization_options.solution` *and* `<ProjectRoot>/.vscode/settings.json` `dotnet.defaultSolution` to `<ProjectName>.slnx` (or `.sln`), while setting `"dotnet.defaultSolution": "disable"` inside the `UPM Packages` hub so `Microsoft.CodeAnalysis.LanguageServer` never scans symlinked third-party package caches.
- **`.NET 10+` `FileBasedPrograms` Suppression:** Sets `dotnet_enable_file_based_programs: false` and `dotnet_enable_file_based_programs_when_ambiguous: false` so newly created scripts, `#if`-gated platform files, and read-only UPM scripts opened via symlinks never fall back into virtual single-file console-app mode or trigger unwanted NuGet restores.
- **`CompilationPipeline`-Aligned `.csproj` Normalization:**
  - Pins Unity's real C# `<LangVersion>` and isolates MSBuild `<AssemblySearchPaths>` (stripping `<None Include="*.dll" />` items) to eliminate false `Unity.Tasks` / `mscorlib` `CS0433` errors.
  - Restores Unity Source Generators (e.g. UI Toolkit / Netcode / Entities generators) omitted by standard VSTU `.csproj` output.
  - Emits `Library/Monocle/Style/UnityCompilerBaseline.globalconfig` to silence generic non-Unity `.NET` `IDE*` style hints unless explicitly enabled by your `.editorconfig` or Monocle Style Guide.
- **Editable-Only `Microsoft.Unity.Analyzers` (`UNT0001`–`UNT0039`):** Run **Assets > Monocle > Install or Update Unity Roslyn Analyzers** in Unity to download `Microsoft.Unity.Analyzers.dll` into `Library/Monocle/Analyzers/` and inject `<Analyzer>` strictly into editable `Assets/` and writable `Embedded` / `Local` `.csproj` files (skipping `Library/PackageCache`).

---

## 2. Scene, Prefab & `UnityEvent` YAML Usages in Zed

When your project uses Unity's default **Force Text** serialization (`Edit > Project Settings > Editor > Asset Serialization > Mode: Force Text`), Monocle incrementally indexes `.unity` scenes, `.prefab` prefabs, `.asset` ScriptableObjects, and `.controller` animators in a background Node.js `worker_threads` worker—reconstructing full GameObject `Transform` / `RectTransform` Hierarchy paths (`Canvas/HUD/TopOverlay/HealthBarPanel`).

![HealthBarPresenter.cs in Zed showing YAML asset & UnityEvent usage inlay hints, Markdown hierarchy hover breakdown, and Cmd+. Highlight in Unity actions](/img/screenshots/zed-yaml-usages-inlay-and-hover.png)

### Without Any Zed Dev Extension (`task: spawn`)
Open any C# `MonoBehaviour` or `ScriptableObject` script (such as `HealthBarPresenter.cs`) in Zed and open **`Run`** / **`task: spawn`** (`Option+Shift+R` / `Alt+Shift+T`) → **`[Monocle] Find Scene & Prefab YAML Usages (Current Script)`**. Monocle prints every referencing Scene, Prefab, ScriptableObject, and `UnityEvent` callback wired to that script (`$ZED_FILE`).

### Live Inline Hints, Hovers & Highlight in Unity (`monocle-unity-lsp`)
With the companion **`monocle-unity`** Zed extension installed (`inlay_hints.enabled: true` auto-configured under `languages.CSharp`):

- **Class & Callback Inlay Hints:**
  - `public sealed class HealthBarPresenter : MonoBehaviour /* 4 Unity asset usages */`
  - `private void OnEnable() /* Unity event */` *(distinguishes engine-invoked lifecycle messages and `[RuntimeInitializeOnLoadMethod]` / `[InitializeOnLoadMethod]` callbacks from unused private methods)*
  - `public void OnRetryClicked() /* 2 UnityEvent usages */`
- **Rich YAML Hierarchy Hovers:** Hover `HealthBarPresenter` or any `UnityEvent`-bound `public` method name to view a Markdown breakdown of referencing scenes/prefabs and exact Hierarchy paths (e.g. `Assets/Scenes/MainArena.unity → Canvas/HUD/TopOverlay/HealthBarPanel`, `Assets/Prefabs/UI/PlayerHUD.prefab → PlayerHUDRoot/VitalsCluster/HealthBar`, `Assets/Prefabs/Enemies/BossTurret.prefab → BossUnit/WorldCanvas/BossHealthPlate`, and `Packages/com.studio.gameplay/Prefabs/CoopAlly.prefab → CoopAllyRig/FloatingBar`).
- **One-Click Highlight in Unity Editor (`Cmd+.`):** Press **`Cmd+.`** / **`Ctrl+.`** (`⚡` in the gutter) inside the script and select **`Highlight in Unity: Assets/Scenes/MainArena.unity → Canvas/HUD/TopOverlay/HealthBarPanel`** to select and yellow-ping the asset—or highlight the **exact GameObject inside Unity's Hierarchy window** when `MainArena.unity` is open!

---

## 3. Safe `[FormerlySerializedAs]` Renames & Event Generation (`monocle-unity-lsp`)

![Safe [FormerlySerializedAs] field rename prep in PlayerStats.cs and Generate Unity Event Functions Code Actions in ArenaTrigger.cs inside Zed](/img/screenshots/zed-safe-rename-and-events.png)

### Safe `[FormerlySerializedAs]` Serialized Field Rename (2-Step Flow in Zed)
Renaming a `[SerializeField]` or serialized `public` field (for example `maxHitPoints` → `_maxHealth` on `PlayerStats.cs`) with a plain `F2` rename updates C# references, but wipes every configured Scene and Prefab value in Unity YAML. In Zed with `monocle-unity-lsp`:

1. Place your cursor on the `[SerializeField]` or serialized `public` field line (`maxHitPoints`) **before** renaming and press **`Cmd+.`** / **`Ctrl+.`**.
2. Run **`Add [FormerlySerializedAs("maxHitPoints")] (Safe Unity Rename Prep)`** — Monocle automatically adds `using UnityEngine.Serialization;` (if missing) and inserts `[FormerlySerializedAs("maxHitPoints")]` above the field.
3. Press **`F2`** (`editor: rename`) to run `roslyn`'s solution-wide C# symbol rename to `_maxHealth` while preserving 100% of your Unity Inspector data!

### Generate Unity Event Functions (`Cmd+.`)
Place your cursor inside any `MonoBehaviour` (e.g. `ArenaTrigger.cs`), `ScriptableObject`, `StateMachineBehaviour`, `Editor`, `EditorWindow`, or `AssetPostprocessor` class and press **`Cmd+.`** / **`Ctrl+.`**. `monocle-unity-lsp` filters out callbacks already declared on the class and offers one-action **`Generate Unity Event: <signature>`** insertions (`OnEnable()`, `OnDisable()`, `OnTriggerEnter(Collider other)`, `OnValidate()`, `OnDrawGizmosSelected()`, etc.) right before the class's closing brace.

---

## 4. Magic-String Completions, Unity Docs & Roslyn Diagnostics

![ArenaPortalTrigger.cs in Zed showing TagManager magic-string completions, version-matched Unity 6000.0 Scripting Reference hover link, and Roslyn UNT0002 diagnostics](/img/screenshots/zed-magic-strings-docs-roslyn.png)

### ProjectSettings & Class Magic-String Completions (`monocle-unity-lsp`)
Type **`"`** inside any of the following Unity APIs in Zed (such as `other.CompareTag("...")` or `SceneManager.LoadScene("...")` in `ArenaPortalTrigger.cs`) to get live completions sourced directly from your project's YAML `ProjectSettings/` and enclosing class:

| Unity API Context | Completion Source | Details Shown in Zed |
| :--- | :--- | :--- |
| `CompareTag("...")`, `FindWithTag("...")`, `FindGameObjectsWithTag("...")`, `.tag == "..."` | Built-in Unity tags (`Player`) + `ProjectSettings/TagManager.asset` (`PlayerCompanion`, `BossWeakpoint`) | Built-in vs custom project tag |
| `LayerMask.NameToLayer("...")`, `LayerMask.GetMask("...")` | `ProjectSettings/TagManager.asset` (`ArenaProjectiles`, `DestructibleCover`) | Exact layer index (`Layer 8`) |
| `SortingLayer.NameToID("...")`, `.sortingLayerName = "..."` | `ProjectSettings/TagManager.asset` | Sorting Layer order |
| `SceneManager.LoadScene("...")`, `LoadSceneAsync`, `UnloadSceneAsync`, `GetSceneByName` | `ProjectSettings/EditorBuildSettings.asset` (`MainArena`) | Build Index & enabled/disabled scene path |
| `Input.GetAxis("...")`, `GetAxisRaw`, `GetButton*` | `ProjectSettings/InputManager.asset` | Legacy Input Manager axes |
| `StartCoroutine("...")`, `StopCoroutine("...")` | Enclosing C# class | Non-static `IEnumerator` coroutine methods |
| `Invoke("...")`, `InvokeRepeating`, `CancelInvoke`, `IsInvoking` | Enclosing C# class | Non-static `void` methods |

### Offline & Version-Matched Unity Scripting Reference Hovers
Hover any common `UnityEngine` / `UnityEditor` type (`MonoBehaviour`, `SerializeField`, `AssetDatabase`, `Physics`, etc.), qualified `UnityEngine.*` / `UnityEditor.*` symbol, or Unity lifecycle callback (`OnTriggerEnter` → `MonoBehaviour.OnTriggerEnter`) in Zed to click **`Open MonoBehaviour.OnTriggerEnter in Unity 6000.0 Scripting Reference ↗`** (resolving local Unity Hub offline HTML documentation first, or `docs.unity3d.com` online).
