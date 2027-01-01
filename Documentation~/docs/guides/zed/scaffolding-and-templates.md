---
id: scaffolding-and-templates
title: Unity Snippets, Assembly Templates & Scaffolding (Zed)
description: Create Unity C# scripts, NUnit test fixtures, and Runtime/Editor/Test .asmdef files in Zed using Monocle's snippets, .asmdef rootNamespace checks, and Agent Panel MCP scaffolding.
sidebar_label: Snippets & Scaffolding
sidebar_position: 4
---

# Unity Snippets, Assembly Templates & Scaffolding in Zed

Zed's extension API does not expose custom Project Panel context submenus (`New Unity > ...`). Instead, Monocle provides C# and `.asmdef` snippets inside the `monocle-unity` Zed extension, JSON schema validation, automatic background Unity refreshes, and topology-aware package scaffolding via Zed's Agent Panel.

![Zed monocle-unity snippets inside DashAbility.cs (Studio.Gameplay.Abilities) alongside a scaffolded com.studio.inventory UPM package](/img/screenshots/zed-snippets-and-scaffolding.png)

---

## Installing `monocle-unity` Snippets & LSP

`monocle-unity` ships precompiled for `wasm32-wasip2` (no Rust toolchain required):

1. In Unity, open **Edit > Project Settings > Monocle** and click **Install Zed Extension** (or run **Assets > Monocle > Install or Update IDE Extension**).
2. Monocle installs `monocle-unity` into Zed's local extensions folder and enables `"monocle-unity-lsp"` in `.zed/settings.json`.
3. If Zed is already running, run **`zed: reload extensions`** from Zed's Command Palette (`Option+Shift+P` / `Ctrl+Shift+P`).

---

## Unity C# Snippets (`csharp.json`)

Create a `.cs` file in Zed's Project Panel (`New File`) inside `Assets/` or a writable package, type a prefix, and press **`Tab`** / **`Enter`**:

| Prefix | Snippet | Expands To |
| :--- | :--- | :--- |
| `monobehaviour` | **Unity MonoBehaviour** | `public sealed class <Name> : MonoBehaviour` with `using UnityEngine;` and `private void Awake()` |
| `scriptableobject` | **Unity ScriptableObject** | `[CreateAssetMenu]` `ScriptableObject` class with `[SerializeField]` |
| `sfield` | **Unity SerializeField** | `[SerializeField] private <Type> <name>;` |
| `formerly` | **Unity FormerlySerializedAs Field** | `[FormerlySerializedAs("<old>")]` + `[SerializeField] private <Type> <new>;` |
| `editorwindow` | **Unity EditorWindow (UI Toolkit)** | `EditorWindow` with `[MenuItem("Tools/...")]`, `GetWindow<T>()`, and `CreateGUI()` |
| `customeditor` | **Unity CustomEditor Inspector** | `[CustomEditor(typeof(<Target>))]` `Editor` subclass with `serializedObject.Update()` / `ApplyModifiedProperties()` |
| `editmodetest` | **Unity EditMode Test Fixture** | NUnit `[TestFixture]` class with `[Test]` stub |
| `playmodetest` | **Unity PlayMode UnityTest** | `[UnityTest]` `IEnumerator` coroutine test using `UnityEngine.TestTools` |

Inside any Unity class, press **`Cmd+.`** / **`Ctrl+.`** (`editor: toggle code actions`) to insert lifecycle callbacks (`OnEnable`, `Start`, `Update`, `FixedUpdate`, `OnValidate`, `OnTriggerEnter`, `OnInspectorGUI`, etc.) via `monocle-unity-lsp` — see **[YAML Usages & C# Tools in Zed](./yaml-usages-and-csharp-intelligence.md)**.

---

## `.asmdef` Snippets (`json.json`)

`ZedIdeBackend` maps `"file_types": { "JSON": ["*.asmdef", "*.asmref"] }` in `.zed/settings.json`, activating JSON syntax, `asmdef.schema.json` validation, and three assembly snippets in new `<AssemblyName>.asmdef` files:

| Prefix | Role | Pre-Configured Fields |
| :--- | :--- | :--- |
| `asmdef-runtime` | **Runtime `.asmdef`** | Matching `"name"` and `"rootNamespace"`, `"includePlatforms": []`, `"autoReferenced": true` |
| `asmdef-editor` | **Editor `.asmdef`** | `"<Prefix>.Editor"` name and `rootNamespace`, `"includePlatforms": ["Editor"]`, references `"<Prefix>"` |
| `asmdef-editmode-tests` | **EditMode Test `.asmdef`** | `"<Prefix>.Editor.Tests"`, `"includePlatforms": ["Editor"]`, `"overrideReferences": true`, `"nunit.framework.dll"`, `UnityEngine.TestRunner`, `UnityEditor.TestRunner`, `"defineConstraints": ["UNITY_INCLUDE_TESTS"]`, `"autoReferenced": false` |

Saving an `.asmdef` or `.asmref` in Zed triggers a background `AssetDatabase.Refresh()` via `monocle-unity-lsp` so Unity generates `.asmdef.meta` and updates `.csproj` / `.slnx` files (without the extension, spawn **`[Monocle] Refresh & Compile Unity Editor`**).

---

## `.asmdef`-Relative `rootNamespace` Alignment

Monocle computes `.asmdef`-relative namespaces by stripping top-level structural directories (`Runtime`, `Scripts`, `Src`, `Code`, `Tests`) beneath the assembly root:

- **Example:** `Packages/com.studio.gameplay/Runtime/Abilities/DashAbility.cs` under `Studio.Gameplay.asmdef` (`"rootNamespace": "Studio.Gameplay"`) resolves to `namespace Studio.Gameplay.Abilities`.
- **Inspect via MCP:** Call `unity_get_style_guide` on a file path to inspect its governing `.asmdef`, `rootNamespace`, and Editor/Runtime scope.
- **Verify Alignment:** Spawn **`[Monocle] Verify Unity Style Guide & .meta Pairing`** (`Option+Shift+R` / `Alt+Shift+T`) to check `MONOCLE004` (`namespace` vs `rootNamespace` drift) and `MONOCLE005` (unguarded `using UnityEditor;` in Runtime assemblies).

---

## Scaffolding UPM Packages in Zed's Agent Panel

To scaffold a full `Embedded` (`Packages/com.studio.inventory`) or external `Local` (`file:../../packages/com.studio.inventory`) UPM package with `package.json`, Runtime/Editor/Test `.asmdef` files, `Documentation~`, `Samples~`, or `MonocleStyle~/`:

1. Open **Zed's Agent Panel** (`Cmd+?` / `Ctrl+?`) with `monocle-unity` MCP active.
2. Ask: *"Scaffold a new Embedded UPM package `com.studio.inventory` (`Inventory`) with Runtime, Editor, and EditMode Test `.asmdef` assemblies, `Documentation~`, and `Samples~`, then refresh Unity."*
3. The agent reads `monocle://project/agent-context` and `monocle://project/topology` for your Unity `<major.minor>` version and reference conventions, then calls `unity_refresh_and_compile` (or `unity_manage_upm_packages` for external `file:` packages) so Unity generates `.meta` GUIDs and mounts `[UPM] Inventory (com.studio.inventory)` in Zed's **`UPM Packages`** hub.
