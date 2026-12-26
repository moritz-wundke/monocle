---
id: upm-and-unity-explorer
title: UPM Packages, Unity Explorer & .meta Guardian (VS Code & VSIX)
description: Browse Assets, Packages, and ProjectSettings with live .asmdef badges, dependency graph navigation, scoped search, and workspace-wide .meta file protection in VS Code, RSCode, Antigravity, Cursor, Windsurf, and VSCodium.
sidebar_label: UPM, Unity Explorer & .meta
sidebar_position: 1
---

# UPM Packages, Unity Explorer & `.meta` Guardian

Monocle gives VSIX-compatible editors a dedicated, Unity-aware sidebar view (`UPM Packages` / `Unity Explorer`) paired with a workspace-wide `.meta` file guardian so you can browse, search, move, rename, and delete Unity assets anywhere in your project or packages without losing GUID references.

![Unity Explorer Mode showing Assets, Packages, ProjectSettings, and .asmdef boundary badges](/img/screenshots/upm-unity-explorer.png)

---

## Opening the UPM Packages View

Open your IDE's **Explorer** sidebar (`Cmd+Shift+E` on macOS / `Ctrl+Shift+E` on Windows & Linux) inside any Unity project or synced `<ProjectName>.code-workspace`. Monocle automatically activates `monocle.isUnityWorkspace` and displays the **UPM Packages** view:

- **Header Summary:** Displays total registered packages and how many are writable, e.g. `42 (3 editable)` or `3 editable (filtered)`.
- **Authoritative Unity Index + Offline Fallback:**
  - Once Unity has synced at least once, Monocle reads **`Library/Monocle/upm-packages.json` (schema v2)** containing the exact UPM resolution graph, Git roots, and `.asmdef` GUID metadata.
  - If you clone a repository and open it **before launching Unity**, Monocle falls back automatically to `Packages/manifest.json` + `Packages/packages-lock.json` + embedded `Packages/*` folders on disk.

---

## Toggling Unity Explorer Mode (`Assets` + `Packages` + `ProjectSettings`)

Standard code editors clutter the root Explorer with dozens of generated `.csproj`, `.sln` / `.slnx`, `Temp/`, and `Library/` folders. Enabling **Unity Explorer Mode** transforms Monocle's sidebar pane into a clean, Unity-style project tree:

1. Click the **`•••`** menu in the **UPM Packages** view header (or open the Command Palette) and run **`Monocle: Toggle Assets & ProjectSettings in View (Unity Explorer Mode)`** (`monocle.toggleShowProjectFolders`).
2. Or configure it permanently in User/Workspace Settings:
   ```json
   {
     "monocle.upmView.showProjectFolders": true
   }
   ```
3. The view header updates to **`Unity Explorer`** and organizes your project into three top-level roots:
   - **`Assets`** *(project assets)* — Expanded by default with `.meta` noise hidden and full `New Unity` scaffolding.
   - **`Packages`** — All direct, transitive, and built-in UPM packages.
   - **`ProjectSettings`** *(unity settings)* — Direct access to `TagManager.asset`, `EditorBuildSettings.asset`, `InputManager.asset`, and `Monocle.json`.

---

## Grouping Layouts & Filters

Use the toolbar icons in the view header to tailor how packages are organized:

| Action | Toolbar Icon / Menu | Behavior |
| :--- | :--- | :--- |
| **Dependency Hierarchy** *(default)* | Layers icon (`monocle.switchLayoutHierarchy`) | Places direct & editable packages at the top (writable packages first), with collapsible **`Implicit Packages`** *(transitive read-only)* and **`Modules`** *(`com.unity.modules.*`)* groups below. |
| **Group by Source** | Tree icon (`monocle.switchLayoutBySource`) | Organizes packages into **`Editable (Local & Embedded)`**, **`Registry Packages`**, **`Git & Tarball Packages`**, **`Built-in Packages`**, and **`Modules`**. |
| **Editable Packages Only** | Filter icon (`monocle.filterEditableOnlyOn` / `Off`) | Toggles read-only packages on/off so you can focus strictly on writable `Local` and `Embedded` packages. |
| **Toggle `.meta` Files** | `•••` → `Toggle Unity .meta Files in UPM View` | Hides `.meta` files by default (`monocle.upmView.showMetaFiles: false`) to keep folders clean; toggle on whenever you need to inspect raw `.meta` YAML. |
| **Auto-Reveal Active File** | `•••` → `Reveal Active File in UPM Packages` | Automatically expands and selects whichever file is active in the editor (`monocle.upmView.autoRevealActiveFile: true`), or trigger manually from the `•••` menu. |
| **AI Agents & Style Guides** | `•••` → `Configure AI Agents...` / `Open AI Agent Project Context Map` / `Initialize or Configure Unity Style Guide...` / `Verify Style...` | One-click access to AI agent MCP setup, `agent-context.md`, C# Style Guide initialization, and style/topology verification directly from the view header. |

---

## Assembly Boundary Badges & Missing `.csproj` Warnings

Monocle indexes every `.asmdef` and `.asmref` across `Assets/` and all UPM packages and renders inline badges directly on folders and packages:

- **`asmdef • runtime`** — Folder contains a Runtime assembly definition.
- **`asmdef • editor`** — Folder contains an Editor-only assembly (`"includePlatforms": ["Editor"]`).
- **`asmdef • editmode tests`** / **`asmdef • playmode tests`** — Folder contains an NUnit test assembly (`TestRunner` / `UNITY_INCLUDE_TESTS`).
- **`asmref → <TargetAssembly>`** — Folder contains an `.asmref` extending another assembly across folders.
- **`no .csproj` Warning:** If an editable `Local` or `Embedded` package contains `.asmdef` files that are missing from your `.sln` / `.slnx` solution, Monocle flags the package node with `no .csproj` and explains in its hover tooltip how to enable **Local packages** / **Embedded packages** under **Unity > Edit > Preferences > External Tools**.
- **Unity-Ignored Folders (`*~`):** Folders ending in `~` (such as `Samples~`, `Documentation~`, and `MonocleStyle~`) or starting with `.` are visually dimmed with a `~` badge and labeled `unindexed` (or `sample • unindexed` for importable sample folders) to show they are ignored by Unity's Asset Importer.

---

## Navigating Package Dependencies & Scoped Search

### Jumping Across the Dependency Graph
1. Expand any UPM package that declares dependencies in `package.json` to see its **`Dependencies (<count>)`** node.
2. Each entry displays the resolved package name and version—including version upgrades when UPM resolved a newer version than declared (e.g. `1.11.0 → 1.11.2`).
3. Click the **Reveal Dependency Package** icon (`→`) inline (or right-click → **Reveal Dependency Package**) to jump straight to that target package in the tree. If **Editable Only** filtering is active and the target is read-only, Monocle automatically clears the filter so the target can be revealed.

### Scoped `Find in Package...`
- Click the inline **Search** magnifying-glass icon on any package, folder, `Assets`, or `ProjectSettings` node (or right-click → **Find in Package...**).
- Opens your IDE's native **Find in Files** pre-scoped to that directory.
- **Works inside `Library/PackageCache`:** Standard workspace `search.exclude` rules normally block `**/Library/**`. When searching inside a cached UPM package, Monocle automatically scopes the query via its mounted `[UPM] 🔒` workspace root so search results return immediately.

---

## Workspace-Wide `.meta` File Guardian & Orphan Auditor

Unity binds every Inspector reference, Prefab link, and script attachment to the 32-character GUID stored in each file or folder's companion `.meta` file. Moving or deleting a script in a code editor without moving its `.meta` file breaks Scene and Prefab references on the next Unity refresh.

![Workspace-wide .meta Guardian and Orphaned .meta Files cleanup QuickPick](/img/screenshots/meta-guardian-audit.png)

### Automatic Companion `.meta` Sync (`monocle.metaSync.enabled`)
Monocle hooks `vscode.workspace.onWillRenameFiles` and `onWillDeleteFiles` across **`Assets/`** and **all editable UPM packages (`Embedded` and external `Local`)**:

- **Works Everywhere in Your IDE:** Protects renames, drag-and-drop folder moves, copy/cut/delete actions in the native Explorer, Monocle's **Rename...** / **Delete** commands, automated C# file-rename refactorings, and AI coding agent file operations.
- **Single Undoable `WorkspaceEdit`:** Companion `.meta` moves and deletions are appended to the exact same `WorkspaceEdit`, so pressing `Cmd+Z` / `Ctrl+Z` cleanly undoes both the asset and its `.meta` file together.
- **Unity-Ignored Folder Awareness:** Automatically ignores files inside `*~` (`Documentation~/`, `Samples~/`) and hidden `.*` directories where Unity does not generate `.meta` files. If you move a tracked Unity asset *into* an ignored folder like `Documentation~/`, Monocle automatically removes the now-orphaned old `.meta` file instead of polluting `Documentation~/`.

### Auditing & Cleaning Orphaned `.meta` Files
If leftover `.meta` files accumulate from external shell commands or Git branch switches:

1. Open the Command Palette (`Cmd+Shift+P` / `Ctrl+Shift+P`) or click `•••` in the UPM view header and run **`Monocle: Check & Clean Orphaned .meta Files`**.
2. Monocle scans `Assets/` and every writable `Embedded` and `Local` package for `.meta` files whose corresponding file or directory no longer exists.
3. Uncheck any items you want to inspect manually, then press **`Enter`** to move the selected orphaned `.meta` files safely to the OS Trash (and trigger a background Unity refresh if connected).
