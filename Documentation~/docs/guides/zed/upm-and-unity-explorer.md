---
id: upm-and-unity-explorer
title: UPM Worktree Hub, Project Panel & .meta Sync (Zed)
description: Browse Assets, external Local UPM packages, and cached/built-in packages via Monocle's multi-root Zed worktree hub, hide .meta clutter, and sync companion .meta files on rename in Zed.
sidebar_label: UPM Worktrees & .meta
sidebar_position: 1
---

# UPM Worktree Hub, Project Panel & `.meta` Sync in Zed

Zed's WebAssembly extension API does not support custom sidebar TreeViews. Instead, `ZedIdeBackend` (`MoritzWundke.Monocle.Editor.Ide.Zed`) configures Zed's native **Project Panel** (`Cmd+Shift+E` / `Ctrl+Shift+E`), **File Finder** (`Cmd+P` / `Ctrl+P`), and **Project Search** (`Cmd+Shift+F` / `Ctrl+Shift+F`) as a multi-root Unity and UPM workspace, paired with `.meta` scan exclusions and LSP-driven `.meta` rename sync.

![Zed Project Panel showing ApexArena, external com.studio.gameplay worktree, UPM Packages hub, TagManager.asset, and List UPM Packages task](/img/screenshots/zed-upm-worktree-hub.png)

---

## Multi-Root Project Panel & `UPM Packages` Hub

When **Zed** is selected under **Unity > Edit > Preferences > External Tools**, double-clicking a script or running **Assets > Monocle > Open Workspace in IDE** launches Zed via its single-instance CLI (`Zed.app/Contents/MacOS/cli` on macOS, `Zed.exe` on Windows, `zed` / `zeditor` on Linux) with multiple roots:

```text
UPM Packages                           # Multi-root UPM worktree hub (POSIX symlinks / Windows junctions)
  [UPM] 🔒 Addressables (com.unity.addressables) ↗
  [UPM] Core Gameplay (com.studio.gameplay) ↗
  [UPM] 🔒 Input System (com.unity.inputsystem) ↗
  [UPM] Shared UI Kit (com.studio.ui) ↗
  [UPM] 🔒 Universal RP (com.unity.render-pipelines.universal) ↗
ApexArena                              # Main Unity project root (Assets/, Packages/, ProjectSettings/)
com.studio.gameplay                    # Each external writable Local (file:../../...) UPM package
```

### How the `UPM Packages` Hub Works
- **Stored Outside Your Repository:** Monocle maintains a directory of POSIX symlinks (macOS/Linux) or Windows junctions in OS app data:
  - **macOS:** `~/Library/Application Support/Monocle/ZedWorkspaces/<project>-<hash>/UPM Packages`
  - **Windows:** `%LOCALAPPDATA%\Monocle\ZedWorkspaces\<project>-<hash>\UPM Packages`
  - **Linux:** `~/.local/share/monocle/zed-workspaces/<project>-<hash>/UPM Packages`
- **Editable vs. Read-Only Prefixes:** Writable `Local` and `Embedded` packages use `[UPM] <DisplayName> (<id>)`, read-only cached/built-in packages use `[UPM] 🔒 <DisplayName> (<id>)`, and external `file:` packages shared across linked Git worktrees use `[SHARED-WT 🔒] <DisplayName> (<id>)`. Stale symlinks are pruned automatically when packages change.
- **File Finder & Search Coverage:** The hub carries its own `.zed/settings.json` and `.zed/monocle-project.json` back-pointer so `Cmd+P` and `Cmd+Shift+F` search all mounted packages, while `"dotnet.defaultSolution": "disable"` prevents Roslyn from scanning cache folders for stray `.csproj` files.
- **Filtering (`ProjectSettings/Monocle.json`):** Control mounted packages via `includeEmbeddedPackages`, `includeReadOnlyPackages`, `includeTransitivePackages`, `includeUnityModules` (`false` by default), and `excludedPackages`.

---

## Project Panel Exclusions & `Library/` Visibility

Monocle merges `file_scan_exclusions` into `<ProjectRoot>/.zed/settings.json` while preserving your custom patterns:

- **Hidden Generated Directories:** `**/*.meta`, `**/Temp/**`, `**/Logs/**`, `**/obj/**`, `**/UserSettings/**`, `**/Documentation~/build/**`, `**/.docusaurus/**`, and `**/node_modules/**`.
- **Visible `*~` Source Folders:** Package `Samples~/` and `Documentation~/` directories remain visible in Zed's Project Panel.
- **Selective `Library/` Access (`showLibraryFolder: true`):** Sets `project_panel.hide_gitignore: false` and excludes heavy binary caches (`Library/Artifacts/**`, `Library/Bee/**`, `Library/ShaderCache/**`, `Library/Il2cppBuildCache/**`, etc.) so `Library/Monocle/` and `Library/PackageCache/` stay accessible. Set `"showLibraryFolder": false` in `ProjectSettings/Monocle.json` to hide `**/Library/**` completely.

---

## Inspecting the UPM Dependency Graph

- **Zed Task (`Option+Shift+R` / `Alt+Shift+T` → `task: spawn`):** Run **`[Monocle] List UPM Packages & Dependency Tree`** to output resolved versions, sources, `.asmdef` ownership, and dependencies from `Library/Monocle/upm-packages.json` (falling back to `Packages/manifest.json` + `packages-lock.json` offline).
- **Zed Agent Panel (`Cmd+?` / `Ctrl+?`):** Query `unity_list_upm_packages` or `monocle://project/upm-packages` through the pre-configured `monocle-unity` MCP server.

---

## Companion `.meta` Sync & Auditing in Zed

Unity stores asset GUIDs inside `.meta` files. Because `.meta` files are excluded from Zed's Project Panel, moving or deleting assets without updating their `.meta` files breaks Unity references.

![monocle-unity-lsp .meta rename sync on TurretBrain.cs and Verify Unity Style Guide & .meta Pairing task auditing orphaned .meta files](/img/screenshots/zed-meta-sync-and-verify.png)

### 1. Automatic `.meta` Sync on Rename (`monocle-unity-lsp`)
With the **`monocle-unity`** Zed extension installed (see **[Supported IDEs & Setup](../../supported-ides.mdx?monocle-ide=zed)**):

- Renaming or moving a script, `.asmdef`, `.asmref`, JSON file, or folder in Zed's Project Panel triggers `workspace/didRenameFiles` in `monocle-unity-lsp`.
- `monocle-unity-lsp` moves the companion `.meta` file (or removes it when moving an asset into an ignored `*~` or `.*` directory) and schedules a debounced `AssetDatabase.Refresh()` in Unity.

### 2. Safe Asset Deletes & Moves via MCP or CLI
Zed's LSP protocol does not expose an interceptable `willDeleteFiles` hook on Project Panel deletions. To delete or move Unity assets without orphaning `.meta` files:

- **Zed Agent Panel:** Ask the agent to move or delete the asset; `AGENTS.md` and `monocle-unity` route the action through **`unity_move_or_delete_asset`** (`AssetDatabase` live, or atomic asset + `.meta` update offline).
- **Zed Terminal (`Ctrl+~`):**
  ```bash
  node Library/Monocle/mcp/monocle-mcp.js --tool unity_move_or_delete_asset \
    --args '{"action":"delete","sourcePath":"Assets/Scripts/Legacy/OldSpawner.cs"}'
  ```

### 3. Checking Missing, Orphaned, or Duplicate `.meta` Files
Spawn **`[Monocle] Verify Unity Style Guide & .meta Pairing`** (`Option+Shift+R` / `Alt+Shift+T`) to scan `Assets/` and writable packages for:
- **`MONOCLE002`:** Missing or orphaned `.meta` files.
- **`MONOCLE003`:** Duplicate `guid:` values across `.meta` files.
