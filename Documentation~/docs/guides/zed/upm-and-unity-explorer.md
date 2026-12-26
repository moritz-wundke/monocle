---
id: upm-and-unity-explorer
title: UPM Worktree Hub, Project Panel & .meta Sync (Zed)
description: Browse Assets, external Local UPM packages, and cached/built-in packages via Monocle's multi-root Zed worktree hub, hide .meta clutter, and sync companion .meta files automatically on rename in Zed.
sidebar_label: UPM Worktrees & .meta
sidebar_position: 1
---

# UPM Worktree Hub, Project Panel & `.meta` Sync in Zed

Zed's WebAssembly extension API does not expose custom sidebar TreeView panes like VS Code's Explorer views. Instead, Monocle's **`ZedIdeBackend`** (`MoritzWundke.Monocle.Editor.Ide.Zed`) turns Zed's native **Project Panel** (`Cmd+Shift+E` / `Ctrl+Shift+E`), **File Finder** (`Cmd+P` / `Ctrl+P`), and **Project Search** (`Cmd+Shift+F` / `Ctrl+Shift+F`) into a complete multi-root Unity & UPM workspace—paired with `.meta` scan exclusions and LSP-driven `.meta` rename protection.

![Zed Project Panel showing ApexArena, external com.studio.gameplay worktree, UPM Packages hub, TagManager.asset, and List UPM Packages task](/img/screenshots/zed-upm-worktree-hub.png)

---

## Multi-Root Zed Project Panel & `UPM Packages` Worktree Hub

When you select **Zed** under **Unity > Edit > Preferences > External Tools** and double-click any script (or run **Assets > Monocle > Open Workspace in IDE**), Monocle launches Zed via its single-instance CLI (`Zed.app/Contents/MacOS/cli` on macOS, `Zed.exe` on Windows, `zed` / `zeditor` on Linux) with space-separated positional roots:

```text
UPM Packages                           # Synced multi-root UPM worktree hub (POSIX symlinks / Windows junctions)
  [UPM] 🔒 Addressables (com.unity.addressables) ↗
  [UPM] Core Gameplay (com.studio.gameplay) ↗
  [UPM] 🔒 Input System (com.unity.inputsystem) ↗
  [UPM] Shared UI Kit (com.studio.ui) ↗
  [UPM] 🔒 Universal RP (com.unity.render-pipelines.universal) ↗
ApexArena                              # Main Unity project root (Assets/, Packages/, ProjectSettings/)
com.studio.gameplay                    # Each external writable Local (file:../../...) UPM package worktree
```

### How the `UPM Packages` Hub Works
- **Per-Project OS App-Data Slot (Zero Repo Clutter):** Monocle maintains a lightweight directory of POSIX symlinks (macOS/Linux) or Windows directory junctions outside your Git repository:
  - **macOS:** `~/Library/Application Support/Monocle/ZedWorkspaces/<project>-<hash>/UPM Packages`
  - **Windows:** `%LOCALAPPDATA%\Monocle\ZedWorkspaces\<project>-<hash>\UPM Packages`
  - **Linux:** `~/.local/share/monocle/zed-workspaces/<project>-<hash>/UPM Packages`
- **Clear Editable vs. Read-Only Prefixes & Self-Pruning Symlinks:** Inside Zed's Project Panel, symlinked packages appear alphabetically with Zed's `↗` symlink indicator—using `[UPM] <DisplayName> (<id>)` for writable `Local` and `Embedded` packages and `[UPM] 🔒 <DisplayName> (<id>)` for read-only cached/built-in packages. Whenever UPM upgrades or removes a package, Monocle prunes stale symlinks/junctions automatically without touching the underlying target directories.
- **Full `Cmd+P` & `Cmd+Shift+F` Coverage:** Because `UPM Packages` is mounted as a real Zed worktree with its own `.zed/settings.json` and `.zed/monocle-project.json` back-pointer, Zed indexes every mounted UPM package (alongside `ProjectSettings/TagManager.asset`, `EditorBuildSettings.asset`, `InputManager.asset`, and `Monocle.json`) for instant File Finder navigation and cross-package full-text search—while `.vscode/settings.json` inside the hub pins `"dotnet.defaultSolution": "disable"` so Roslyn never crawls third-party cache folders for stray `.csproj` files.
- **Customizable Filtering (`ProjectSettings/Monocle.json`):** Control which packages mount in the hub via `includeEmbeddedPackages`, `includeReadOnlyPackages`, `includeTransitivePackages`, `includeUnityModules` (`false` by default to skip empty `com.unity.modules.*` markers), and `excludedPackages`.

---

## Clean Project Panel & Smart `Library/` Visibility

Monocle non-destructively merges `file_scan_exclusions` in `<ProjectRoot>/.zed/settings.json` (preserving your custom patterns and Zed's `"..."` defaults):

- **Always Hidden Noise:** `**/*.meta`, `**/Temp/**`, `**/Logs/**`, `**/obj/**`, `**/UserSettings/**`, `**/Documentation~/build/**`, `**/.docusaurus/**`, and `**/node_modules/**`.
- **Authored `*~` Folders Stay Visible:** Package `Samples~/` and `Documentation~/` source directories remain visible in Zed's Project Panel so you can browse and edit package docs and samples directly.
- **Smart `showLibraryFolder` (`true` by default):** Sets `project_panel.hide_gitignore: false` and excludes *only* Unity's heavy binary cache subfolders (`Library/Artifacts/**`, `Library/Bee/**`, `Library/ShaderCache/**`, `Library/Il2cppBuildCache/**`, etc.). This keeps `Library/Monocle/` (`agent-context.md`, `upm-packages.json`, schemas) and `Library/PackageCache/` accessible without bogging down Zed's file watcher. Set `"showLibraryFolder": false` in `ProjectSettings/Monocle.json` if you prefer hiding `**/Library/**` completely.

---

## Inspecting the Full UPM Dependency Graph

To inspect resolved versions (including UPM upgrades such as `com.unity.inputsystem` `1.11.0 → 1.11.2`), package sources (`Local`, `Embedded`, `Registry`, `Git`, `BuiltIn`), `.asmdef` ownership, and dependency chains on demand:

1. **Via Zed Task (`Option+Shift+R` / `Alt+Shift+T` or `Option+Shift+P` / `Ctrl+Shift+P` → `task: spawn`):**
   Run **`[Monocle] List UPM Packages & Dependency Tree`**. Monocle outputs the full package list and dependency metadata (`unity_list_upm_packages`) as structured JSON from `Library/Monocle/upm-packages.json` (automatically falling back to `Packages/manifest.json` + `packages-lock.json` if Unity has not opened yet).
2. **Via Zed Agent Panel (`Cmd+?` / `Ctrl+?`):**
   Ask the assistant using the pre-configured `monocle-unity` MCP server (`unity_list_upm_packages` tool or `monocle://project/upm-packages` resource).

---

## Companion `.meta` File Sync & Orphaned `.meta` Auditing in Zed

Unity binds every Inspector reference, Prefab link (`BossTurret.prefab`), and script attachment (`TurretBrain.cs`) to the 32-character GUID inside each asset or folder's companion `.meta` file. Because `.meta` files are hidden from Zed's Project Panel via `file_scan_exclusions`, moving or deleting files without updating `.meta` companions can break Unity references.

![monocle-unity-lsp .meta rename sync on TurretBrain.cs and Verify Unity Style Guide & .meta Pairing task auditing orphaned .meta files](/img/screenshots/zed-meta-sync-and-verify.png)

### 1. Automatic `.meta` Rename & Move Sync (`monocle-unity-lsp`)
When the companion **`monocle-unity`** Zed extension is installed (see **[Supported IDEs & Setup](../../supported-ides.mdx?monocle-ide=zed)**):

- **`workspace/didRenameFiles` Hook:** Renaming or moving any C# script (e.g. `TurretController.cs` → `TurretBrain.cs`), `.asmdef`, `.asmref`, JSON file, or folder in Zed's Project Panel across `Assets/`, `Packages/`, or external `Local` package worktrees (`com.studio.gameplay`) notifies `monocle-unity-lsp`.
- **Companion `.meta` Move + Background Refresh:** `monocle-unity-lsp` automatically renames/moves the companion `.meta` file on disk (or deletes the old `.meta` if you moved an asset into a Unity-ignored `*~` or `.*` directory like `Documentation~/`) and schedules a debounced background `AssetDatabase.Refresh()` in Unity.

### 2. Safe Asset Deletes & Moves via MCP / CLI
Zed's current extension/LSP protocol does not emit an interceptable `willDeleteFiles` event when deleting files from the Project Panel. Whenever you or an AI agent delete or relocate Unity assets/folders, you have two GUID-safe paths:

- **In Zed's Agent Panel:** Ask the agent to move/delete the asset—Monocle's `AGENTS.md` rules and `monocle-unity` MCP server route the operation through **`unity_move_or_delete_asset`** (which invokes `AssetDatabase.MoveAsset` / `MoveAssetToTrash` live when Unity is open, or moves/deletes the asset + `.meta` atomically offline).
- **From Zed's Terminal (`Ctrl+~`):**
  ```bash
  # Delete an asset + its companion .meta safely (moves to Unity Trash when connected)
  node Library/Monocle/mcp/monocle-mcp.js --tool unity_move_or_delete_asset \
    --args '{"action":"delete","sourcePath":"Assets/Scripts/Legacy/OldSpawner.cs"}'
  ```

### 3. Auditing Missing, Orphaned, or Duplicate `.meta` Files
If leftover `.meta` files accumulate from external shell commands or Git branch switches (such as `Assets/Scripts/Legacy/OldSpawner.cs.meta`, `Assets/Art/VFX/DeprecatedSmoke.mat.meta`, or `../../packages/com.studio.gameplay/Runtime/ObsoleteBuffs.meta`), open **`Run`** / **`task: spawn`** (`Option+Shift+R` / `Alt+Shift+T`) → **`[Monocle] Verify Unity Style Guide & .meta Pairing`**. Monocle scans `Assets/` and every writable `Embedded` and `Local` package for:
- **`MONOCLE002`:** Missing companion `.meta` files or orphaned `.meta` files whose asset no longer exists on disk.
- **`MONOCLE003`:** Duplicate `guid:` collisions across two `.meta` files.
