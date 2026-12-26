---
id: scaffolding-and-templates
title: Unity Snippets, Assembly Templates & Scaffolding (Zed)
description: Author Unity C# scripts, NUnit test fixtures, and Runtime/Editor/Test .asmdef files in Zed using Monocle's companion snippets, .asmdef rootNamespace checks, and Agent Panel MCP scaffolding.
sidebar_label: Snippets & Scaffolding
sidebar_position: 4
---

# Unity Snippets, Assembly Templates & Scaffolding in Zed

Zed's extension API does not expose custom right-click Project Panel submenus (`New Unity > ...`). Instead, Monocle combines **ready-to-expand C# and `.asmdef` snippets** inside the companion `monocle-unity` Zed extension, **instant JSON schema validation**, **automatic background Unity `.meta` / `.csproj` refresh**, and **topology-aware AI Agent Panel package scaffolding**.

![Zed monocle-unity snippets inside DashAbility.cs (Studio.Gameplay.Abilities) alongside a scaffolded com.studio.inventory UPM package](/img/screenshots/zed-snippets-and-scaffolding.png)

---

## Installing the Companion `monocle-unity` Snippets & LSP

Monocle ships `monocle-unity` precompiled as a universal `wasm32-wasip2` WebAssembly component—**no Rust or `rustup` installation is required**:

1. In Unity, open **Edit > Project Settings > Monocle** and click **Install Zed Extension** *(or select **Assets > Monocle > Install or Update IDE Extension**)*.
2. Monocle installs `monocle-unity` (`extension.toml`, `extension.wasm`, and Unity C# / `.asmdef` snippets) directly into Zed's local extensions directory and automatically enables `"monocle-unity-lsp"` in `.zed/settings.json`.
3. If Zed is already open, run **`zed: reload extensions`** from Zed's Command Palette (`Option+Shift+P` / `Ctrl+Shift+P`) or restart Zed. *(Developing custom changes to the Rust extension source? Click **Reveal Source** in Project Settings and use Zed's **`zed: install dev extension`** on `Library/Monocle/zed-extension`.)*

---

## Built-In Unity C# Snippets (`csharp.json`)

Create a new `.cs` file in Zed's Project Panel (`New File`) inside `Assets/` or any editable `Embedded` / `Local` UPM package (for example `DashAbility.cs` inside `com.studio.gameplay/Runtime/Abilities/`), type one of the snippet prefixes below, and press **`Tab`** / **`Enter`** to expand with interactive tab-stops (`$1`, `$2`, `$0`):

| Prefix | Snippet Name | Expands To |
| :--- | :--- | :--- |
| `monobehaviour` | **Unity MonoBehaviour** | `public sealed class <Name> : MonoBehaviour` with `using UnityEngine;` and `private void Awake()` |
| `scriptableobject` | **Unity ScriptableObject** | `[CreateAssetMenu(fileName = "...", menuName = "...")]` `ScriptableObject` asset class with `[SerializeField]` |
| `sfield` | **Unity SerializeField** | `[SerializeField] private <Type> <name>;` |
| `formerly` | **Unity FormerlySerializedAs Field** | `[FormerlySerializedAs("<old>")]` + `[SerializeField] private <Type> <new>;` |
| `editorwindow` | **Unity EditorWindow (UI Toolkit)** | `EditorWindow` with `[MenuItem("Tools/...")]`, `GetWindow<T>()`, and UI Toolkit `CreateGUI()` |
| `customeditor` | **Unity CustomEditor Inspector** | `[CustomEditor(typeof(<Target>))]` `Editor` subclass with `serializedObject.Update()` & `ApplyModifiedProperties()` |
| `editmodetest` | **Unity EditMode Test Fixture** | NUnit `[TestFixture]` class with `[Test]` method stub |
| `playmodetest` | **Unity PlayMode UnityTest** | Coroutine `[UnityTest]` `IEnumerator` fixture using `UnityEngine.TestTools` and `yield return null;` |

Once inside any `MonoBehaviour`, `ScriptableObject`, `StateMachineBehaviour`, `Editor`, `EditorWindow`, or `AssetPostprocessor` class, press **`Cmd+.`** / **`Ctrl+.`** (`editor: toggle code actions`) to insert additional lifecycle methods (`OnEnable`, `Start`, `Update`, `FixedUpdate`, `OnValidate`, `OnTriggerEnter`, `OnInspectorGUI`, etc.) via `monocle-unity-lsp` — see **[YAML Usages & C# Intelligence in Zed](./yaml-usages-and-csharp-intelligence.md)**.

---

## Built-In `.asmdef` Assembly Snippets (`json.json`)

Because `ZedIdeBackend` maps `"file_types": { "JSON": ["*.asmdef", "*.asmref"] }` in `.zed/settings.json`, creating a new `<AssemblyName>.asmdef` file in Zed (such as `Studio.Inventory.asmdef`) automatically activates JSON mode, Monocle's `asmdef.schema.json` validation, and three dedicated assembly snippets:

| Prefix | Assembly Role | Pre-Configured Fields |
| :--- | :--- | :--- |
| `asmdef-runtime` | **Runtime `.asmdef`** | Matching `"name"` & `"rootNamespace"`, all platforms (`"includePlatforms": []`), `"autoReferenced": true` |
| `asmdef-editor` | **Editor-Only `.asmdef`** | `"<Prefix>.Editor"` name & `rootNamespace`, `"includePlatforms": ["Editor"]`, pre-wired `"<Prefix>"` runtime reference |
| `asmdef-editmode-tests` | **EditMode Test `.asmdef`** | `"<Prefix>.Editor.Tests"`, `"includePlatforms": ["Editor"]`, `"overrideReferences": true`, `"nunit.framework.dll"`, `UnityEngine.TestRunner`, `UnityEditor.TestRunner`, `"defineConstraints": ["UNITY_INCLUDE_TESTS"]`, `"autoReferenced": false` |

When you save a new or edited `.asmdef` / `.asmref` in Zed, `monocle-unity-lsp` automatically schedules a background `AssetDatabase.Refresh()` in Unity—generating the `.asmdef.meta` GUID and regenerating `.csproj` / `.slnx` files so `roslyn` picks up the new assembly within seconds. (Without the companion extension, run **`task: spawn`** → **`[Monocle] Refresh & Compile Unity Editor`**.)

---

## Smart `.asmdef`-Relative `rootNamespace` Alignment

Monocle resolves and enforces `.asmdef`-relative namespaces using the same structural-folder stripping rules (`Runtime`, `Scripts`, `Src`, `Code`, `Tests`) as JetBrains Rider:

- **Example:** Creating `DashAbility.cs` inside `Packages/com.studio.gameplay/Runtime/Abilities/` where `Studio.Gameplay.asmdef` defines `"rootNamespace": "Studio.Gameplay"` maps to `namespace Studio.Gameplay.Abilities`.
- **Query Exact Namespace via MCP:** Calling `unity_get_style_guide` on `Packages/com.studio.gameplay/Runtime/Abilities/DashAbility.cs` returns the governing `Studio.Gameplay` assembly, its `rootNamespace`, and whether it is Editor-only.
- **Verify Namespace & Platform Safety:** Open **`Run`** / **`task: spawn`** (`Option+Shift+R` / `Alt+Shift+T`) → **`[Monocle] Verify Unity Style Guide & .meta Pairing`** to catch `MONOCLE004` (`namespace` vs `.asmdef` `rootNamespace` drift) and `MONOCLE005` (unguarded `using UnityEditor;` inside a Runtime assembly).

---

## Scaffolding Complete UPM Packages in Zed's Agent Panel

Need to scaffold a complete `Embedded` (`Packages/com.studio.inventory`) or external `Local` (`file:../../packages/com.studio.inventory`) UPM package with `package.json`, `Runtime/Studio.Inventory.asmdef`, `Editor/Studio.Inventory.Editor.asmdef`, `Tests/Editor/Studio.Inventory.Editor.Tests.asmdef`, `Documentation~/index.md`, `Samples~/BasicSample`, or a `MonocleStyle~/` cross-project style pack (see **[Style Guides & Verification](./style-guides-and-verification.md)**)?

Open **Zed's Agent Panel** (`Cmd+?` / `Ctrl+?`) with `monocle-unity` MCP enabled:

1. The agent reads `monocle://project/agent-context` and `monocle://project/topology` to match your project's exact Unity `<major.minor>` version (`6000.0`), reverse-DNS package naming (`com.studio.inventory` → `Studio.Inventory`), and assembly reference format.
2. Ask: *"Scaffold a new Embedded UPM package `com.studio.inventory` (`Inventory`) with Runtime, Editor, and EditMode Test `.asmdef` assemblies, `Documentation~`, and `Samples~`, then refresh Unity."*
3. Calling `unity_refresh_and_compile` (or `unity_manage_upm_packages` to link an external `file:` package into `Packages/manifest.json`) immediately registers the package in Unity, generates all `.meta` GUIDs and `.csproj` files, and mounts `[UPM] Inventory (com.studio.inventory)` inside Zed's **`UPM Packages`** worktree hub.
