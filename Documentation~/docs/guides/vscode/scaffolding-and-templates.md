---
id: scaffolding-and-templates
title: Unity Scaffolding, Package Wizard & Templates (VS Code & VSIX)
description: Scaffold Runtime, Editor, and Test .asmdefs, .asmrefs, full UPM packages via the 4-Step Wizard, and 20 namespace-aware C#, Shader, and UI Toolkit templates in VS Code and VSIX editors.
sidebar_label: Scaffolding & Templates
sidebar_position: 4
---

# Unity Scaffolding, Package Wizard & Templates

Monocle eliminates boilerplate setup when creating new Unity scripts, shaders, UI Toolkit assets, `.asmdef` / `.asmref` assemblies, and modular UPM packages—automatically calculating the exact C# `namespace` and pre-wiring assembly references.

![New Unity context menu and namespace-aware template picker](/img/screenshots/new-unity-scaffolding.png)

---

## Using the `New Unity` Menu

You can scaffold Unity items from **both** the native IDE Explorer and Monocle's **UPM Packages / Unity Explorer** view:

1. **Right-Click Context Menu:** Right-click any folder (or file) inside `Assets/` or an editable `Local` / `Embedded` UPM package and hover **`New Unity`**.
2. **Context-Ranked Picker (`All Templates`):** Select **`New Unity Item... (All Templates)`** (or run **`Monocle: New Unity Item... (All Templates)`** from the Command Palette).
   - Monocle inspects the target folder's governing assembly role and **ranks matching templates first**:
     - Inside `Editor/` folders → `EditorWindow`, `CustomEditor`, `PropertyDrawer`, `AssetPostprocessor`, and `ScriptedImporter` appear at the top.
     - Inside `Tests/Editor/` or `Tests/Runtime/` → `EditMode Test Fixture` or `PlayMode Test Fixture` appears first.
     - Inside runtime folders → `MonoBehaviour`, `ScriptableObject`, `C# Class`, `Interface`, and Shaders lead the list.

---

## 4-Step New UPM Package Wizard

Run **`Monocle: Create New UPM Package...`** (from **`New Unity > Create New UPM Package...`**, the **`+`** toolbar button, or the Command Palette) to scaffold a production-ready UPM package in seconds:

![4-Step Create New UPM Package Wizard and generated package tree](/img/screenshots/upm-package-wizard.png)

1. **Step 1 — Package Location:**
   - **Embedded (`Packages/<package-id>`):** Created directly inside `<UnityProject>/Packages/` (auto-discovered by Unity).
   - **External Local (`file:...`):** Pick any external parent folder (such as a shared `packages/` monorepo directory). Monocle scaffolds `<folder>/<package-id>` and automatically adds a portable relative `"file:../../packages/<package-id>"` entry to `Packages/manifest.json`.
2. **Step 2 — Package Identifier:**
   - Validates reverse-DNS UPM naming rules (e.g. `com.studio.inventory`).
3. **Step 3 — Display Name & Root Assembly / Namespace Prefix:**
   - Auto-suggests a human-readable Display Name (`Inventory`) and infers a clean PascalCase assembly/namespace prefix (`com.studio.inventory` → `Studio.Inventory`, stripping leading TLDs like `com`/`io`/`org`).
4. **Step 4 — Modules & Assemblies (Multi-Select):**
   - **`Runtime Assembly` (`Runtime/<Prefix>.asmdef`)** *(checked by default)*
   - **`Editor Assembly` (`Editor/<Prefix>.Editor.asmdef`)** *(checked by default — restricted to `["Editor"]` and pre-wired to reference `<Prefix>`)*
   - **`EditMode Tests Assembly` (`Tests/Editor/<Prefix>.Editor.Tests.asmdef`)** *(checked by default — pre-wired with `TestRunner`, `nunit.framework.dll`, `UNITY_INCLUDE_TESTS`, and sibling Runtime + Editor assemblies)*
   - **`PlayMode Tests Assembly` (`Tests/Runtime/<Prefix>.Tests.asmdef`)** *(pre-wired for runtime platforms with `UnityEngine.TestRunner`, `nunit.framework.dll`, `UNITY_INCLUDE_TESTS`, and `<Prefix>`)*
   - **`Documentation~ Folder`** *(creates `Documentation~/index.md`, ignored by Unity's asset importer)*
   - **`Samples~ Starter`** *(creates `Samples~/BasicSample/README.md` and registers `"samples"` in `package.json`)*
   - **`MonocleStyle~ Cross-Project Style Pack`** *(scaffolds `MonocleStyle~/monocle.style.json`, `base.editorconfig`, and `agents.rules.md` for zero-touch cross-project style inheritance — see [Style Guides & Verification](./style-guides-and-verification.md))*

Monocle also generates `package.json` (matched to your project's `<major.minor>` Unity version), `README.md`, and `CHANGELOG.md`, and triggers a background Unity refresh if connected.

---

## Assembly Scaffolding (`.asmdef` & `.asmref`)

Under **`New Unity`**, you can scaffold individual assembly files inside any writable folder:

- **Runtime Assembly (`.asmdef`):** Infers assembly name and `rootNamespace` from the enclosing package or folder path.
- **Editor Assembly (`.asmdef`):** Sets `"includePlatforms": ["Editor"]` and automatically adds a reference to the nearest sibling Runtime `.asmdef` (matching your project's `GUID:...` or readable-name style via `monocle.asmdef.referenceStyle`).
- **EditMode Test Assembly (`.asmdef`):** Configures `"includePlatforms": ["Editor"]`, `"overrideReferences": true`, `"precompiledReferences": ["nunit.framework.dll"]`, `UnityEngine.TestRunner`, `UnityEditor.TestRunner`, `"defineConstraints": ["UNITY_INCLUDE_TESTS"]`, and sibling Runtime + Editor references.
- **PlayMode Test Assembly (`.asmdef`):** Configures runtime platforms (`"includePlatforms": []`) with `UnityEngine.TestRunner`, `nunit.framework.dll`, `UNITY_INCLUDE_TESTS`, and sibling Runtime reference.
- **Assembly Definition Reference (`.asmref`):** Opens a searchable picker of all project and editable UPM assemblies so you can split an assembly across non-nested folders.

---

## Smart `.asmdef`-Relative Namespace Inference

Whenever you create a C# script, Monocle computes `$NAMESPACE$` using the same rules as JetBrains Rider's *"Use assembly definition folder as namespace root"*:

1. **Walks Up to the Governing Assembly:** Finds the nearest ancestor `.asmdef`—or if the folder is governed by an `.asmref`, resolves the target `.asmdef`'s `rootNamespace`!
2. **Strips Structural Root Folders:** Ignores boilerplate structural directory names (`Runtime`, `Scripts`, `Src`, `Code`, `Tests`) directly under the assembly root while keeping meaningful feature subfolders.
   - Example: Creating `DashAbility.cs` inside `Packages/com.studio.gameplay/Runtime/Abilities/` where `Studio.Gameplay.asmdef` defines `"rootNamespace": "Studio.Gameplay"` produces `namespace Studio.Gameplay.Abilities`.
3. **Project Fallback & Clean Global Scope:** Outside any `.asmdef`, Monocle reads `m_ProjectGenerationRootNamespace` from `ProjectSettings/EditorSettings.asset`. If no root namespace is configured, Monocle omits the `namespace { ... }` wrapper cleanly without extra indentation.

---

## Built-In C#, Shader & UI Toolkit Templates

Monocle ships **20 built-in templates** across four categories:

| Category | Template (`templateId`) | Output | Highlights |
| :--- | :--- | :--- | :--- |
| **Runtime C#** | `MonoBehaviour` (`monobehaviour`) | `.cs` | Component deriving from `MonoBehaviour` with `Awake()` stub |
| **Runtime C#** | `ScriptableObject` (`scriptableobject`) | `.cs` | Includes `[CreateAssetMenu(fileName = "...", menuName = "...")]` |
| **Runtime C#** | `StateMachineBehaviour` (`statemachinebehaviour`) | `.cs` | Animator state callback with `OnStateEnter(...)` override |
| **Runtime C#** | `C# Class` (`class`) | `.cs` | Plain C# class in resolved namespace |
| **Runtime C#** | `C# Interface` (`interface`) | `.cs` | Interface (`INewService`) in resolved namespace |
| **Runtime C#** | `C# Struct` (`struct`) | `.cs` | `[Serializable]` value struct |
| **Runtime C#** | `C# Enum` (`enum`) | `.cs` | Enumeration starting with `None = 0` |
| **Editor C#** | `EditorWindow` (`editorwindow`) | `.cs` | `[MenuItem("Window/...")]` + UI Toolkit `CreateGUI()` |
| **Editor C#** | `CustomEditor (Inspector)` (`customeditor`) | `.cs` | Prompts for `$TARGET_TYPE$` and generates `[CustomEditor(typeof(...))]` |
| **Editor C#** | `PropertyDrawer` (`propertydrawer`) | `.cs` | Prompts for `$TARGET_TYPE$` and generates `[CustomPropertyDrawer(typeof(...))]` |
| **Editor C#** | `AssetPostprocessor` (`assetpostprocessor`) | `.cs` | `OnPostprocessAllAssets(...)` import hook |
| **Editor C#** | `ScriptedImporter` (`scriptedimporter`) | `.cs` | `[ScriptedImporter]` custom extension importer |
| **Tests C#** | `EditMode Test Fixture` (`editmodetest`) | `.cs` | NUnit `[Test]` and `[UnityTest]` `IEnumerator` methods |
| **Tests C#** | `PlayMode Test Fixture` (`playmodetest`) | `.cs` | Runtime `[UnityTest]` verifying `Application.isPlaying` |
| **Shaders & UI** | `URP Unlit Shader` (`shader-urp-unlit`) | `.shader` | Universal Render Pipeline HLSL `Core.hlsl` shader |
| **Shaders & UI** | `Built-in Unlit Shader` (`shader-unlit`) | `.shader` | Classic `CGPROGRAM` / `UnityCG.cginc` Unlit shader |
| **Shaders & UI** | `Compute Shader` (`compute-shader`) | `.compute` | HLSL GPU `[numthreads(8,8,1)]` `CSMain` kernel |
| **Shaders & UI** | `HLSL Include` (`hlsl-include`) | `.hlsl` | `#ifndef $GUARD$_INCLUDED` header-guarded HLSL include |
| **Shaders & UI** | `UI Toolkit Document` (`uitoolkit-uxml`) | `.uxml` | UIElements `<ui:UXML>` visual tree |
| **Shaders & UI** | `UI Toolkit Stylesheet` (`uitoolkit-uss`) | `.uss` | UIElements `#root` stylesheet |

---

## Custom File Headers & Project Template Overrides

- **Global File Header (`monocle.templates.fileHeader`):** Set a copyright or license comment string in your workspace/user settings to prepend it automatically to newly created scripts and shaders.
- **Per-Project Custom Templates (`.monocle/templates/<templateId>.txt`):** To customize any built-in template for your team, commit a text file at `<UnityProject>/.monocle/templates/<templateId>.txt` (for example `.monocle/templates/monobehaviour.txt`). Supported placeholders:
  - `$HEADER$` — Configured `monocle.templates.fileHeader`
  - `$NAMESPACE$` — Resolved C# namespace
  - `$CLASS$` — Sanitized type/asset name
  - `$TARGET_TYPE$` — Inspected component or attribute type (`customeditor` / `propertydrawer`)
  - `$MENU_PATH$` — Generated Unity menu path (`<NamespaceRoot>/<ClassName>`)
  - `$GUARD$` — `UPPER_SNAKE_CASE` include guard token (`hlsl-include`)
  - `$END$` — Exact line and column where the editor cursor lands after opening the created file
