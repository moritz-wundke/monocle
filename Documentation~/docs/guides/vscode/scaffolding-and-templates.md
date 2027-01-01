---
id: scaffolding-and-templates
title: Unity Scaffolding, Package Wizard & Templates (VS Code & VSIX)
description: Create Runtime, Editor, and Test .asmdefs, .asmrefs, UPM packages via the 4-Step Wizard, and 20 namespace-aware C#, Shader, and UI Toolkit templates in VS Code and VSIX editors.
sidebar_label: Scaffolding & Templates
sidebar_position: 4
---

# Unity Scaffolding, Package Wizard & Templates

Monocle scaffolds Unity scripts, shaders, UI Toolkit files, `.asmdef` / `.asmref` assemblies, and UPM packages with inferred C# namespaces and pre-wired assembly references.

![New Unity context menu and namespace-aware template picker](/img/screenshots/new-unity-scaffolding.png)

---

## Using the `New Unity` Menu

Scaffold items from either the native Explorer or **UPM Packages / Unity Explorer**:

1. Right-click a folder (or file) inside `Assets/` or a writable `Local` / `Embedded` package and hover **`New Unity`**.
2. Choose a template directly, or click **`New Unity Item... (All Templates)`** (`monocle.newUnityItem`) to open a context-ranked picker:
   - **`Editor/` folders** rank `EditorWindow`, `CustomEditor`, `PropertyDrawer`, `AssetPostprocessor`, and `ScriptedImporter` first.
   - **`Tests/Editor/` and `Tests/Runtime/`** rank `EditMode Test Fixture` and `PlayMode Test Fixture` first.
   - **Runtime folders** rank `MonoBehaviour`, `ScriptableObject`, `C# Class`, `C# Interface`, and Shaders first.

---

## 4-Step New UPM Package Wizard

Run **`Monocle: Create New UPM Package...`** (from **`New Unity`**, the **`+`** toolbar button, or the Command Palette):

![4-Step Create New UPM Package Wizard and generated package tree](/img/screenshots/upm-package-wizard.png)

1. **Location:**
   - **Embedded (`Packages/<package-id>`):** Created inside `<UnityProject>/Packages/`.
   - **External Local (`file:...`):** Created in an external directory (such as a shared `packages/` folder) and linked into `Packages/manifest.json` via a relative POSIX `file:` path.
2. **Package ID:** Validates reverse-DNS naming (`com.studio.inventory`).
3. **Display Name & Prefix:** Suggests a display name (`Inventory`) and PascalCase assembly/namespace prefix (`Studio.Inventory`).
4. **Modules & Folders (Multi-Select):**
   - **`Runtime Assembly`** (`Runtime/<Prefix>.asmdef`, selected by default)
   - **`Editor Assembly`** (`Editor/<Prefix>.Editor.asmdef`, `includePlatforms: ["Editor"]`, references `<Prefix>`, selected by default)
   - **`EditMode Tests Assembly`** (`Tests/Editor/<Prefix>.Editor.Tests.asmdef`, wired with `TestRunner`, `nunit.framework.dll`, `UNITY_INCLUDE_TESTS`, and sibling assemblies, selected by default)
   - **`PlayMode Tests Assembly`** (`Tests/Runtime/<Prefix>.Tests.asmdef`, runtime test assembly referencing `<Prefix>`)
   - **`Documentation~ Folder`** (`Documentation~/index.md`)
   - **`Samples~ Starter`** (`Samples~/BasicSample/README.md` + `"samples"` entry in `package.json`)
   - **`MonocleStyle~ Cross-Project Style Pack`** (`MonocleStyle~/monocle.style.json`, `base.editorconfig`, `agents.rules.md` — see [Style Guides & Verification](./style-guides-and-verification.md))

Monocle also generates `package.json` (matched to your project's Unity `<major.minor>`), `README.md`, and `CHANGELOG.md`, and triggers a background Unity refresh if connected.

---

## Assembly Scaffolding (`.asmdef` & `.asmref`)

Under **`New Unity`**, create individual assembly files in any writable folder:

- **Runtime Assembly (`.asmdef`):** Infers assembly name and `rootNamespace` from the package or folder path.
- **Editor Assembly (`.asmdef`):** Sets `"includePlatforms": ["Editor"]` and references the nearest sibling Runtime `.asmdef` (respecting `monocle.asmdef.referenceStyle`).
- **EditMode Test Assembly (`.asmdef`):** Sets `"includePlatforms": ["Editor"]`, `"overrideReferences": true`, `"precompiledReferences": ["nunit.framework.dll"]`, `UnityEngine.TestRunner`, `UnityEditor.TestRunner`, `"defineConstraints": ["UNITY_INCLUDE_TESTS"]`, and sibling Runtime + Editor references.
- **PlayMode Test Assembly (`.asmdef`):** Configures runtime platforms (`"includePlatforms": []`) with `UnityEngine.TestRunner`, `nunit.framework.dll`, `UNITY_INCLUDE_TESTS`, and the sibling Runtime reference.
- **Assembly Definition Reference (`.asmref`):** Picks an existing workspace assembly so you can extend it across non-nested folders.

---

## `.asmdef`-Relative Namespace Inference

When generating C# scripts, Monocle resolves `$NAMESPACE$` from the folder hierarchy:

1. **Governing Assembly:** Finds the nearest ancestor `.asmdef` (or follows an `.asmref` to its target `.asmdef`) and reads `rootNamespace`.
2. **Structural Folder Stripping:** Strips top-level structural folder names (`Runtime`, `Scripts`, `Src`, `Code`, `Tests`) directly under the assembly directory while keeping feature subfolders. For example, `Packages/com.studio.gameplay/Runtime/Abilities/DashAbility.cs` with `"rootNamespace": "Studio.Gameplay"` resolves to `namespace Studio.Gameplay.Abilities`.
3. **Project Fallback:** Outside any `.asmdef`, reads `m_ProjectGenerationRootNamespace` from `ProjectSettings/EditorSettings.asset`, or omits the `namespace` block cleanly if unset.

---

## Built-In Templates

| Category | Template (`templateId`) | Ext | Contents |
| :--- | :--- | :--- | :--- |
| **Runtime C#** | `MonoBehaviour` (`monobehaviour`) | `.cs` | `MonoBehaviour` subclass with `Awake()` stub |
| **Runtime C#** | `ScriptableObject` (`scriptableobject`) | `.cs` | `ScriptableObject` with `[CreateAssetMenu]` |
| **Runtime C#** | `StateMachineBehaviour` (`statemachinebehaviour`) | `.cs` | Animator callback with `OnStateEnter(...)` |
| **Runtime C#** | `C# Class` (`class`) | `.cs` | Plain C# class |
| **Runtime C#** | `C# Interface` (`interface`) | `.cs` | C# interface |
| **Runtime C#** | `C# Struct` (`struct`) | `.cs` | `[Serializable]` struct |
| **Runtime C#** | `C# Enum` (`enum`) | `.cs` | Enum starting with `None = 0` |
| **Editor C#** | `EditorWindow` (`editorwindow`) | `.cs` | `[MenuItem("Window/...")]` + UI Toolkit `CreateGUI()` |
| **Editor C#** | `CustomEditor (Inspector)` (`customeditor`) | `.cs` | Prompts for `$TARGET_TYPE$`, emits `[CustomEditor(typeof(...))]` |
| **Editor C#** | `PropertyDrawer` (`propertydrawer`) | `.cs` | Prompts for `$TARGET_TYPE$`, emits `[CustomPropertyDrawer(typeof(...))]` |
| **Editor C#** | `AssetPostprocessor` (`assetpostprocessor`) | `.cs` | `OnPostprocessAllAssets(...)` hook |
| **Editor C#** | `ScriptedImporter` (`scriptedimporter`) | `.cs` | `[ScriptedImporter]` custom importer |
| **Tests C#** | `EditMode Test Fixture` (`editmodetest`) | `.cs` | NUnit `[Test]` and `[UnityTest]` stubs |
| **Tests C#** | `PlayMode Test Fixture` (`playmodetest`) | `.cs` | Runtime `[UnityTest]` checking `Application.isPlaying` |
| **Shaders & UI** | `URP Unlit Shader` (`shader-urp-unlit`) | `.shader` | URP HLSL `Core.hlsl` shader |
| **Shaders & UI** | `Built-in Unlit Shader` (`shader-unlit`) | `.shader` | Built-in `CGPROGRAM` / `UnityCG.cginc` Unlit shader |
| **Shaders & UI** | `Compute Shader` (`compute-shader`) | `.compute` | HLSL `[numthreads(8,8,1)]` `CSMain` kernel |
| **Shaders & UI** | `HLSL Include` (`hlsl-include`) | `.hlsl` | `#ifndef $GUARD$_INCLUDED` include file |
| **Shaders & UI** | `UI Toolkit Document` (`uitoolkit-uxml`) | `.uxml` | `<ui:UXML>` visual tree |
| **Shaders & UI** | `UI Toolkit Stylesheet` (`uitoolkit-uss`) | `.uss` | `#root` stylesheet |

---

## File Headers & Custom Project Templates

- **File Header (`monocle.templates.fileHeader`):** Prepends a license or copyright header comment to newly created scripts and shaders (`$HEADER$`).
- **Project Overrides (`.monocle/templates/<templateId>.txt`):** Override any built-in template by committing `<UnityProject>/.monocle/templates/<templateId>.txt` (for example `.monocle/templates/monobehaviour.txt`). Placeholders: `$HEADER$`, `$NAMESPACE$`, `$CLASS$`, `$TARGET_TYPE$`, `$MENU_PATH$`, `$GUARD$`, and `$END$` (initial cursor position).
