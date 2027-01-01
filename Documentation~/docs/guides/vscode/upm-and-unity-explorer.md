---
id: upm-and-unity-explorer
title: UPM Packages, Unity Explorer & .meta Sync (VS Code & VSIX)
description: Browse Assets, Packages, and ProjectSettings with .asmdef badges, dependency navigation, scoped search, and automatic .meta file sync in VS Code and VSIX editors.
sidebar_label: UPM, Unity Explorer & .meta
sidebar_position: 1
---

# UPM Packages, Unity Explorer & `.meta` Sync

Monocle adds a Unity-aware sidebar view (`UPM Packages` / `Unity Explorer`) and automatic `.meta` file synchronization so you can browse, search, move, rename, and delete Unity assets across `Assets/` and editable packages without breaking GUID references.

![Unity Explorer Mode showing Assets, Packages, ProjectSettings, and .asmdef boundary badges](/img/screenshots/upm-unity-explorer.png)

---

## Opening the UPM Packages View

Open the **Explorer** sidebar (`Cmd+Shift+E` on macOS / `Ctrl+Shift+E` on Windows & Linux) inside a Unity project or synced `<ProjectName>.code-workspace`. Monocle enables `monocle.isUnityWorkspace` and displays the **UPM Packages** view:

- **Header Summary:** Shows registered and writable package counts, such as `42 (3 editable)` or `3 editable (filtered)`.
- **Unity Index & Offline Fallback:**
  - After Unity syncs once, Monocle reads **`Library/Monocle/upm-packages.json` (schema v2)** for resolved UPM paths, Git roots, and `.asmdef` GUIDs.
  - Before Unity has opened, Monocle falls back to `Packages/manifest.json`, `Packages/packages-lock.json`, and embedded `Packages/*` folders on disk.

---

## Unity Explorer Mode (`Assets` + `Packages` + `ProjectSettings`)

Standard file explorers mix Unity folders with generated `.csproj`, `.sln` / `.slnx`, `Temp/`, and `Library/` entries. **Unity Explorer Mode** displays only Unity project roots in one pane:

1. Click **`•••`** in the **UPM Packages** header (or use the Command Palette) and run **`Monocle: Toggle Assets & ProjectSettings in View (Unity Explorer Mode)`** (`monocle.toggleShowProjectFolders`), or set it in settings:
   ```json
   {
     "monocle.upmView.showProjectFolders": true
   }
   ```
2. The view switches to **`Unity Explorer`** with three roots:
   - **`Assets`** — Expanded by default with `.meta` files hidden and `New Unity` scaffolding menus.
   - **`Packages`** — Direct, transitive, and built-in UPM packages.
   - **`ProjectSettings`** — Quick access to `TagManager.asset`, `EditorBuildSettings.asset`, `InputManager.asset`, and `Monocle.json`.

---

## Layouts & Filters

| Action | Toolbar / Menu | Behavior |
| :--- | :--- | :--- |
| **Dependency Hierarchy** *(default)* | Layers icon (`monocle.switchLayoutHierarchy`) | Lists direct and editable packages first, with collapsible **`Implicit Packages`** (transitive) and **`Modules`** (`com.unity.modules.*`) groups below. |
| **Group by Source** | Tree icon (`monocle.switchLayoutBySource`) | Groups packages into **`Editable (Local & Embedded)`**, **`Registry Packages`**, **`Git & Tarball Packages`**, **`Built-in Packages`**, and **`Modules`**. |
| **Editable Packages Only** | Filter icon (`monocle.filterEditableOnlyOn` / `Off`) | Hides read-only packages to show only writable `Local` and `Embedded` packages. |
| **Toggle `.meta` Files** | `•••` → `Toggle Unity .meta Files in UPM View` | Hides `.meta` files by default (`monocle.upmView.showMetaFiles: false`); toggle on to inspect raw `.meta` YAML. |
| **Auto-Reveal Active File** | `•••` → `Reveal Active File in UPM Packages` | Expands and selects the active editor file automatically (`monocle.upmView.autoRevealActiveFile: true`) or on demand. |
| **AI Agents & Style Guides** | `•••` → `Configure AI Agents...` / `Open AI Agent Project Context Map` / `Initialize or Configure Unity Style Guide...` / `Verify Style...` | Shortcuts for MCP configuration, `agent-context.md`, Style Guide presets, and topology checks. |

---

## Assembly Badges & Missing `.csproj` Warnings

Monocle indexes `.asmdef` and `.asmref` files across `Assets/` and all UPM packages and labels folders inline:

- **`asmdef • runtime`** — Runtime assembly definition.
- **`asmdef • editor`** — Editor-only assembly (`"includePlatforms": ["Editor"]`).
- **`asmdef • editmode tests`** / **`asmdef • playmode tests`** — NUnit test assembly (`TestRunner` / `UNITY_INCLUDE_TESTS`).
- **`asmref → <TargetAssembly>`** — Assembly Definition Reference extending another assembly.
- **`no .csproj` Warning:** Shown when an editable `Local` or `Embedded` package has `.asmdef` files missing from `<Project>.sln` / `.slnx`. Hover the node for instructions to enable **Local packages** and **Embedded packages** under **Unity > Edit > Preferences > External Tools**.
- **Unity-Ignored Folders (`*~`):** Folders ending in `~` (`Samples~`, `Documentation~`, `MonocleStyle~`) or starting with `.` are dimmed and labeled `unindexed` because Unity's Asset Importer skips them.

---

## Dependency Navigation & Scoped Search

### Jumping to Dependencies
1. Expand any package with dependencies to view its **`Dependencies (<count>)`** node.
2. Entries show the resolved version, including UPM version upgrades (for example `1.11.0 → 1.11.2`).
3. Click **Reveal Dependency Package** (`→`) to jump to that package in the tree. If **Editable Only** is active and the target is read-only, Monocle clears the filter automatically.

### `Find in Package...`
- Click the inline **Search** icon on any package, folder, `Assets`, or `ProjectSettings` node (or right-click → **Find in Package...**).
- Opens **Find in Files** scoped to that directory. For cached packages under `Library/PackageCache`, Monocle targets the mounted `[UPM] 🔒` workspace root so default `**/Library/**` search excludes do not hide results.

---

## Automatic `.meta` Sync & Orphan Cleanup

Unity stores asset GUIDs in companion `.meta` files. Moving or deleting an asset in an external editor without moving its `.meta` file breaks Scene and Prefab references on the next import.

![Workspace-wide .meta sync and Orphaned .meta Files cleanup QuickPick](/img/screenshots/meta-guardian-audit.png)

### Companion `.meta` Sync (`monocle.metaSync.enabled`)
Monocle hooks `vscode.workspace.onWillRenameFiles` and `onWillDeleteFiles` across `Assets/` and writable `Embedded` and `Local` packages:

- **Covers All Editor Operations:** Applies to native Explorer renames, drag-and-drop moves, deletes, Monocle tree commands, C# rename refactorings, and agent edits using workspace file APIs.
- **Single Undo Step:** Companion `.meta` edits attach to the same `WorkspaceEdit`, so `Cmd+Z` / `Ctrl+Z` undoes both the asset and its `.meta` file together.
- **Ignored-Folder Handling:** Skips `*~` (`Documentation~/`, `Samples~/`) and hidden `.*` directories. Moving a tracked asset *into* an ignored folder deletes the old `.meta` file instead of copying it into the ignored directory.

### Checking & Cleaning Orphaned `.meta` Files
If leftover `.meta` files remain after shell commands or branch switches:

1. Run **`Monocle: Check & Clean Orphaned .meta Files`** from the Command Palette or the UPM view `•••` menu.
2. Review detected `.meta` files whose matching file or folder no longer exists.
3. Press **`Enter`** to move selected orphaned `.meta` files to the OS Trash and trigger a background Unity refresh if connected.
