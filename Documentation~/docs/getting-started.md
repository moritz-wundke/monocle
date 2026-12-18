---
id: getting-started
title: Getting Started
sidebar_label: Getting Started
sidebar_position: 3
---

# Getting Started

Once both the Unity package and the companion IDE extension are installed (see **[Installation](./installation.md)**), Monocle works automatically in the background across your editor of choice. This guide walks through every core workflow.

---

## 1. Opening Your Project & Automatic `.code-workspace` Sync

Whenever Unity registers packages or regenerates C# project files, Monocle maintains:

- **`<ProjectName>.code-workspace`** at the Unity project root (safe to commit or keep local—any custom workspace folders, settings, or launch configurations you add are preserved).
- **`Library/Monocle/upm-packages.json` (schema v2)** containing the authoritative UPM dependency graph, Git repository topology, and `.asmdef` assembly/GUID index across `Assets/` and all UPM packages.
- **`Library/Monocle/bridge.json`** announcing the authenticated loopback IPC endpoint while Unity Editor is open.

When you double-click a script in Unity (or open the Unity project root folder in your IDE), Monocle detects `<ProjectName>.code-workspace` and **automatically switches the window** into the multi-root workspace session (`monocle.autoSwitch`).

Inside the workspace:

- Your main Unity project appears as **`<ProjectName> (Unity)`**.
- Writable **`Local`** and **`Embedded`** packages are mounted first as **`[UPM] <DisplayName> (<name>)`**.
- Cached **`Registry`**, **`Git`**, **`LocalTarball`**, and **`BuiltIn`** packages (excluding empty `com.unity.modules.*` stubs by default) are mounted below as **`[UPM] 🔒 <DisplayName> (<name>)`** so every UPM package is **fully searchable via Quick Open (`Ctrl+P` / `Cmd+P`) and Find in Files (`Ctrl+Shift+F` / `Cmd+Shift+F`)**—while cached tabs stay locked Read-Only.
- `dotnet.defaultSolution` is automatically pinned to `<ProjectName>.slnx` (Unity 6) or `<ProjectName>.sln`.

---

## 2. Exploring Your Project: UPM Packages & Unity Explorer Mode

Open the **Explorer** sidebar (`Ctrl+Shift+E` / `Cmd+Shift+E`) to find the **UPM Packages** pane.

### Unity Explorer Mode (`Assets` + `Packages` + `ProjectSettings`)

Want a single asset-centric tree free of root `.csproj` and `.sln` clutter? Open the view's **`...`** menu and select **Toggle Assets & ProjectSettings in View (Unity Explorer Mode)** (or set `"monocle.upmView.showProjectFolders": true`). The view header switches to **`Unity Explorer`** and displays:

- **`Assets`** — Your host project assets with `.meta` files hidden and active editor tabs auto-revealed.
- **`Packages`** — All direct, transitive, and built-in UPM packages.
- **`ProjectSettings`** — Quick access to Unity's YAML project settings.

### Assembly Boundary Badges & Layouts

- **Live `.asmdef` / `.asmref` Folder Badges:** Any folder containing an `.asmdef` or `.asmref` displays an inline boundary badge (`asmdef • runtime`, `asmdef • editor`, `asmdef • editmode tests`, `asmdef • playmode tests`, or `asmref → TargetAssembly`).
- **Layout Mode:** Toggle between **Dependency Hierarchy** (`Direct` / `Implicit Packages` / `Modules`) and **Group by Source** (`Editable` / `Registry` / `Git & Tarball` / `Built-in` / `Modules`).
- **Editable-Only Filter & Scoped Search:** Filter down to writable packages in one click, or click the search icon on any package/folder (**Find in Package...**) to run Find in Files scoped to that directory (automatically bypassing `Library/` exclude rules for cached packages).

---

## 3. Read-Only Protection, Embed / Un-Embed & UPM Lifecycle

Monocle prevents accidental edits inside `Library/PackageCache` via lock badges (`RO`) and `files.readonlyInclude` workspace rules, while giving you full Package Manager control directly inside your IDE:

- **Add or Create UPM Package (`+` Toolbar Button):**
  - **Search Unity Registry & OpenUPM:** Live registry search across both the **Unity Registry** (when connected to Unity Editor) and **OpenUPM** (3,500+ community packages, even offline!), with version selection, automatic `package.openupm.com` `scopedRegistries` setup, and live installation via `UnityEditor.PackageManager.Client.AddAndRemove`.
  - **Add Registry Package by Exact ID / Version:** Enter `com.unity.cinemachine` or `com.unity.addressables@1.22.2`.
  - **Add Package from Git URL:** Supports HTTPS/SSH Git URLs with `?path=...` and `#tag` revisions (resolving automatically in one step when Unity is connected).
  - **Link Existing Local Folder (`file:...`):** Pick an existing package folder on disk; Monocle writes a portable relative `file:` entry to `Packages/manifest.json`.
  - **Scaffold Brand-New UPM Package:** Launches the 4-step Package Wizard.
- **Embed Copy into `Packages/` (Make Editable):** Right-click any cached `Registry`, `Git`, or `LocalTarball` package to copy it into `<UnityProject>/Packages/<name>` and mark all files writable.
- **Un-Embed Package (Restore Managed Version):** Right-click any `Embedded` package to move `Packages/<name>` to the OS Trash and restore its locked/registry version in `Packages/manifest.json` (with automatic warnings if uncommitted Git changes exist).
- **Remove Package from `manifest.json`:** Right-click any direct non-embedded dependency to remove it cleanly.
- **Import Sample from `Samples~`:** Right-click any package containing samples—or expand `Samples~` and right-click a specific sample folder—and choose **Import Sample into `Assets/Samples/...`** (automatically making read-only cached sample files writable).

---

## 4. Workspace-Wide `.meta` Guardian & Orphan Auditor

Unity tracks asset references by the GUID stored inside each asset's companion `.meta` file.

- **Automatic Workspace-Wide Sync (`monocle.metaSync.enabled`):** Whenever you—or a refactoring tool or AI coding agent—rename, move, drag-and-drop, or delete files or folders anywhere inside `Assets/` or an editable UPM package (even from the native IDE Explorer), Monocle automatically hooks `onWillRenameFiles` / `onWillDeleteFiles` to move or delete the companion `.meta` file in the same undoable `WorkspaceEdit` (while skipping `*~` Unity-ignored folders).
- **Orphaned `.meta` Cleanup:** Run **`Monocle: Check & Clean Orphaned .meta Files`** from the Command Palette or view menu to scan `Assets/` and editable packages for leftover `.meta` files whose asset no longer exists.

---

## 5. Unity Scaffolding: Assemblies, Packages & Namespace-Aware Templates

Right-click any folder inside `Assets/` or an editable UPM package (in either the native Explorer or Monocle's tree) and open the **`New Unity`** menu—or run **`Monocle: New Unity Item... (All Templates)`**:

### Assemblies (`.asmdef` & `.asmref`)
- **Runtime Assembly (`.asmdef`)** — Infers assembly name and `rootNamespace` from the package or folder hierarchy.
- **Editor Assembly (`.asmdef`)** — Sets `"includePlatforms": ["Editor"]` and automatically references the sibling Runtime assembly.
- **EditMode Test Assembly (`.asmdef`)** — Pre-configured with `"includePlatforms": ["Editor"]`, `"overrideReferences": true`, `"precompiledReferences": ["nunit.framework.dll"]`, `UnityEngine.TestRunner`, `UnityEditor.TestRunner`, `"defineConstraints": ["UNITY_INCLUDE_TESTS"]`, and sibling Runtime + Editor assembly references.
- **PlayMode Test Assembly (`.asmdef`)** — Pre-configured for runtime platforms with `UnityEngine.TestRunner`, `nunit.framework.dll`, `UNITY_INCLUDE_TESTS`, and sibling Runtime references.
- **Assembly Definition Reference (`.asmref`)** — Searchable picker of all workspace assemblies to extend an existing assembly into a split folder.

### C#, Shader & UI Toolkit Templates
- **Smart `$NAMESPACE$` Calculation:** Mirrors JetBrains Rider's *"Use assembly definition folder as namespace root"*—walking up to the governing `.asmdef` (including through `.asmref` links!), appending relative subfolder segments (stripping structural prefixes like `Runtime/` or `Scripts/`), and falling back to `ProjectSettings/EditorSettings.asset` (`m_ProjectGenerationRootNamespace`).
- **18+ Built-in Templates:** `MonoBehaviour`, `ScriptableObject`, `StateMachineBehaviour`, `C# Class` / `Interface` / `Struct` / `Enum`, `EditorWindow`, `CustomEditor` (prompts for target component), `PropertyDrawer`, `AssetPostprocessor`, `ScriptedImporter`, `EditMode Test Fixture`, `PlayMode Test Fixture`, `URP Unlit Shader`, `Built-in Unlit Shader`, `Compute Shader`, `HLSL Include`, and UI Toolkit `.uxml` / `.uss`.
- **Custom Project Overrides:** Drop custom template files in `<UnityProject>/.monocle/templates/<templateId>.txt` using `$HEADER$`, `$NAMESPACE$`, `$CLASS$`, `$TARGET_TYPE$`, `$MENU_PATH$`, and `$END$` (cursor landing marker).

---

## 6. First-Class `.asmdef`, `.asmref` & `package.json` Intelligence

Opening any `.asmdef` or `.asmref` file gives you full IDE intelligence:

- **Inline GUID Inlay Hints:** Unity stores references like `"GUID:6055be8ebefd69e48b49212b09b47b2f"`. Monocle renders a clickable inline hint (`→ Unity.TextMeshPro`) right next to every GUID.
- **`Cmd+Click` / `F12` Navigation & Rich Hover Cards:** Jump directly to referenced `.asmdef` files (or target `package.json` entries inside `"dependencies"`) and hover any reference to see its kind, `rootNamespace`, GUID, platforms, and owning UPM package.
- **Visual Reference Manager (`+ Add / Manage Assembly References`):** Click the CodeLens above `"references"` in any writable `.asmdef` to check/uncheck project and UPM assemblies from a searchable multi-select list—automatically matching your project's preferred `GUID:...` or readable-name convention (`monocle.asmdef.referenceStyle`).
- **Live Inspections & Quick Fixes (`Cmd+.`):**
  - Filename vs `"name"` mismatch
  - Self-references, duplicate references (even mixed Name + GUID pointing to the same assembly), and circular assembly dependency chains (`A → B → A`)
  - Runtime assemblies referencing Editor-only assemblies (with Quick Fixes to restrict platforms or remove the reference)
  - **Cross-Package UPM Check:** Warns when Package A's `.asmdef` references an assembly from Package B without listing Package B in `A/package.json` `"dependencies"`, offering a **one-click Quick Fix** to add `"<pkgB>": "<version>"` to `package.json`!

---

## 7. Live Unity Editor Bridge, Play Mode, Console & Test Runner

While Unity Editor is open (`enableLiveBridge: true`), Monocle connects automatically over an authenticated loopback socket (`127.0.0.1`) that seamlessly survives Unity Domain Reloads:

- **Zero-Switch Background Auto-Refresh:** Creating, renaming, or deleting `.cs`, `.asmdef`, `.asmref`, Shader/UI files, or UPM manifests automatically triggers `AssetDatabase.Refresh()` and `.csproj` regeneration in Unity in the background—no `Cmd+Tab` needed! (Skipped during active Play Mode by default so live sessions aren't interrupted.)
- **Status Bar Play / Pause / Step Controls:** View live Unity connection & compilation status (`Unity 6000.0` / `Compiling...`) and toggle **Play / Stop**, **Pause**, and **Step Single Frame** directly from the IDE status bar.
- **Highlight in Unity Editor:** Right-click any asset or script in Explorer or `UPM Packages` and choose **Highlight in Unity Editor** to ping and select it inside Unity's Project window.
- **Interactive Unity Console Panel:** Open the **Unity Console** tab in the bottom panel to view real-time Info, Warning, Error, and Exception logs (with domain-reload history replay), severity counters, **Collapse** badges, **Clear on Play**, search filtering, and **clickable stack traces & compiler errors** (resolving even virtual `Packages/<id>/...` paths into external `Local` monorepo folders!).
- **EditMode & PlayMode Test Runner (`Unity Tests`):** Open your IDE's native **Testing** sidebar (or click the inline ▶ **Run** / 🐞 **Debug** gutter icons next to `[Test]` and `[UnityTest]` methods in C# files) to run or debug Unity NUnit tests with live pass/fail durations and clickable failure stack locations.

---

## 8. Scene / Prefab YAML Usages & Unity C# Intelligence

- **Scene, Prefab & `UnityEvent` Usage CodeLens:** Monocle indexes Force-Text `.unity` scenes, `.prefab`s, `.asset` ScriptableObjects, and `.controller` animators in a background `worker_threads` worker—reconstructing full GameObject hierarchy paths (e.g. `Canvas/HUD/HealthBar`) and displaying `4 asset usages (1 Scene, 3 Prefabs)` above `MonoBehaviour` / `ScriptableObject` classes and `2 UnityEvent usages` above UI callback methods. Click the CodeLens to **highlight the exact Hierarchy GameObject inside Unity** or jump straight to the YAML line!
- **Safe `[FormerlySerializedAs]` Field Rename:** Place your cursor on any `[SerializeField]` or serialized `public` field, press `Cmd+.` (or right-click), and choose **Rename Serialized Field Safely (Add `[FormerlySerializedAs]`)...** to rename usages across your C# solution while preserving serialized Scene and Prefab Inspector data.
- **Generate Unity Event Functions:** Press `Cmd+.` (or right-click) inside any `MonoBehaviour`, `ScriptableObject`, `StateMachineBehaviour`, `Editor`, `EditorWindow`, or `AssetPostprocessor` and choose **Generate Unity Event Functions...** to pick from 45+ official lifecycle callbacks.
- **Magic-String Autocomplete:** Type `"` inside `CompareTag("...")`, `.tag == "..."`, `LayerMask.NameToLayer("...")`, `LayerMask.GetMask("...")`, `SortingLayer.NameToID("...")`, `SceneManager.LoadScene("...")`, `Input.GetAxis("...")`, `StartCoroutine("...")`, or `Invoke("...")` for instant completions sourced directly from `ProjectSettings/TagManager.asset`, `EditorBuildSettings.asset`, `InputManager.asset`, and your class's coroutines/methods.
- **Version-Matched Unity Scripting Reference:** Hover any `UnityEngine` / `UnityEditor` type or Unity event method (or run **`Monocle: Open Unity Scripting Reference`**) to open local offline Unity HTML docs when installed or the exact `<major.minor>` page on `docs.unity3d.com`.

---

## 9. Multi-Repo Git Integration & Debugger Troubleshooting

- **Headless Multi-Repo Git (Zero Duplicate Folders):** Enclosing Git repositories of writable UPM packages are opened headlessly in Source Control (`vscode.git`), displaying branch, ahead/behind, and **package-scoped dirty counts** on each package node with package-scoped **Stage / Unstage**, **Checkout Branch**, **Pull / Push**, and **Open Terminal at Repository Root** actions.
- **Debugging & C# Cache Reset:** Press **`F5`** to attach via the auto-injected `"Attach to Unity Editor"` (`vstuc`) configuration. If your C# language server ever drifts out of sync, run **Assets > Monocle > Diagnose Solution & C# Dev Kit** in Unity or **`Monocle: Reset C# Dev Kit & Roslyn Workspace Cache`** in your IDE.

---

## 10. Zero-Config AI Agents, Built-in MCP Server, UPM `Skills~` Harvester & Unity CLI

AI coding agents inside Antigravity, Claude Code, Cursor, Windsurf, VS Code, and Codex traditionally struggle with Unity projects because external `file:` packages live outside the project folder, cached `Library/PackageCache/` files get edited by mistake, shell `mv`/`rm` commands break `.meta` GUIDs, and UPM/CLI tooling must be wired up by hand. Monocle wires the entire AI workflow automatically:

- **Built-in `monocle-unity` MCP Server (`Library/Monocle/mcp/monocle-mcp.js`):** Zero npm dependencies, works across **Unity 2021.3+ through Unity 6**, and auto-registers into `.agents/plugins/monocle-unity/mcp_config.json` (Antigravity workspace plugin), `.mcp.json` (Claude Code / standard MCP), `.cursor/mcp.json`, and `.vscode/mcp.json`. Provides 12 Unity-aware tools (`unity_project_overview`, `unity_list_upm_packages`, `unity_search_upm_packages`, `unity_manage_upm_packages`, `unity_refresh_and_compile`, `unity_get_console_logs`, `unity_set_play_mode`, `unity_run_tests`, `unity_find_yaml_usages`, `unity_inspect_assemblies`, `unity_move_or_delete_asset`, and `unity_cli_doctor`).
- **Authoritative Agent Context Map (`Library/Monocle/agent-context.md`):** Auto-updated Markdown summary listing your Unity version, render pipeline, `.sln`/`.slnx` path, writable `.asmdef` boundaries, and the exact `resolvedPath` + read-only status of every `Local`, `Embedded`, and direct `Registry`/`Git` UPM package. Run **`Monocle: Open AI Agent Project Context Map`** anytime to inspect it.
- **UPM Package `Skills~` Harvester:** Any `SKILL.md` skills bundled inside your installed UPM packages (`Skills~/<name>/SKILL.md`, `.agents/skills/<name>/SKILL.md`, `.claude/skills/<name>/SKILL.md`, or package-root `SKILL.md`) are automatically harvested into `.agents/skills/`—never overwriting your own project skills and automatically cleaning up when a package is uninstalled.
- **Official Unity CLI (`unity`), Pipeline (`com.unity.pipeline`) & Safe Mode Doctor:** Run **`Monocle: Configure AI Agents, MCP & Unity CLI...`** (or **Assets > Monocle > Configure AI Agents & Unity CLI** in Unity) to install `com.unity.pipeline` on Unity 6+, wire `unity mcp` and global client skills, or run **`Monocle: Diagnose AI Agents, Unity CLI & Safe Mode`** to inspect blocking `CS####` compiler errors when Unity is stuck in Safe Mode.
