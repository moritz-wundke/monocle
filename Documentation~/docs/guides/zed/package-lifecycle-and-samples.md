---
id: package-lifecycle-and-samples
title: Package Lifecycle, Read-Only Protection & Samples~ (Zed)
description: Lock cached UPM packages with Zed's native read_only_files guardrails, search Unity Registry & OpenUPM, add/remove dependencies, Embed or Un-Embed packages, and import Samples~ in Zed.
sidebar_label: Package Lifecycle & Samples~
sidebar_position: 2
---

# Package Lifecycle, Read-Only Protection & `Samples~` in Zed

Monocle protects cached Unity packages inside Zed using Zed's native read-only file guards while giving you full Unity Registry & OpenUPM search, dependency management, Embed / Un-Embed round-trips, and `Samples~` importing right from Zed's Agent Panel or terminal—without leaving your editor.

![Zed read_only_files lock on InputAction.cs alongside Zed Agent Panel installing UniTask from OpenUPM and importing Input System's Rebinding UI sample](/img/screenshots/zed-readonly-and-upm-lifecycle.png)

---

## Native Read-Only Guardrails in Zed (`read_only_files`)

Packages resolved from Unity Registry, OpenUPM, Git URLs, or Unity's installation reside inside `Library/PackageCache/` or `BuiltInPackages/`. Editing those cached files directly (such as `InputAction.cs` inside `com.unity.inputsystem`) is unsafe because Unity discards changes whenever packages re-resolve.

When `enforceReadOnlyPackages` is `true` (default in `ProjectSettings/Monocle.json`), `ZedIdeBackend` automatically configures Zed's native **`read_only_files`** globs in both `<ProjectRoot>/.zed/settings.json` and the `UPM Packages` worktree hub's `.zed/settings.json`:

```json
{
  "read_only_files": [
    "**/[UPM] 🔒 */**",
    "**/Library/PackageCache/**",
    "**/Resources/PackageManager/BuiltInPackages/**",
    "..."
  ]
}
```

- **Visual Lock Indicator in Project Panel:** Every read-only package mounted in the **`UPM Packages`** worktree hub is prefixed with `[UPM] 🔒` (e.g. `[UPM] 🔒 Addressables`, `[UPM] 🔒 Input System`, `[UPM] 🔒 UniTask`), whereas writable `Embedded` and `Local` packages use `[UPM]` (`[UPM] Core Gameplay`, `[UPM] Shared UI Kit`).
- **Locked Buffers, Full Navigation:** You can jump into any cached package via Go-to-Definition (`F12`), File Finder (`Cmd+P`), or Project Search (`Cmd+Shift+F`) and set Unity debugger breakpoints, while Zed blocks accidental keystrokes in those buffers until you embed a writable copy.

---

## Searching & Managing Packages in Zed's Agent Panel (MCP)

Because `ZedIdeBackend` registers `monocle-unity` under `context_servers` in `.zed/settings.json`, Zed's built-in **Agent Panel** (`Cmd+?` / `Ctrl+?`) can search, install, remove, embed, un-embed, and import samples in one prompt using **`unity_search_upm_packages`** and **`unity_manage_upm_packages`**:

- **Live Unity Registry + Offline-Capable OpenUPM Search:** Searches Official Unity Registry packages (via live `UnityEditor.PackageManager.Client.SearchAll` when Unity is open) alongside 3,500+ community packages on **OpenUPM** (even when Unity is closed).
- **Automatic `scopedRegistries` Wiring:** Installing an OpenUPM package (such as `com.cysharp.unitask@2.5.10`) automatically creates or merges the `package.openupm.com` scoped registry entry in `Packages/manifest.json` and runs `PackageManager.Client.AddAndRemove` live when connected.
- **Example Agent Panel Prompts:**
  - *"Search OpenUPM for `unitask` and install `com.cysharp.unitask@2.5.10`."*
  - *"Embed a writable copy of `com.unity.addressables` into `Packages/` so we can inspect and patch it."*
  - *"Un-embed `com.unity.addressables` back to its managed `2.3.1` registry version."*
  - *"Import the `Rebinding UI` sample from `com.unity.inputsystem` into `Assets/Samples/`."*

---

## Managing Packages from Zed's Terminal or Custom Tasks (`monocle-mcp.js`)

Prefer deterministic CLI commands or custom `.zed/tasks.json` bindings? Every UPM lifecycle action is available directly via `Library/Monocle/mcp/monocle-mcp.js` (`Node.js 18+`, zero npm dependencies):

### 1. Search Unity Registry & OpenUPM
```bash
node Library/Monocle/mcp/monocle-mcp.js --tool unity_search_upm_packages \
  --args '{"query":"unitask","source":"all","limit":10}'
```

### 2. Add Registry, OpenUPM, Git URL, or Local `file:` Packages
```bash
# Add by Unity Registry or OpenUPM ID@version (auto-wires package.openupm.com scopedRegistries if needed)
node Library/Monocle/mcp/monocle-mcp.js --tool unity_manage_upm_packages \
  --args '{"addPackages":["com.unity.addressables@2.3.1","com.cysharp.unitask@2.5.10"]}'

# Add from a UPM Git URL (supports ?path= and #tag / #branch)
node Library/Monocle/mcp/monocle-mcp.js --tool unity_manage_upm_packages \
  --args '{"addPackages":["https://github.com/Cysharp/UniTask.git?path=src/UniTask/Assets/Plugins/UniTask#2.5.10"]}'

# Link an external Local package via portable POSIX relative file: path
node Library/Monocle/mcp/monocle-mcp.js --tool unity_manage_upm_packages \
  --args '{"addPackages":["com.studio.gameplay@file:../../packages/com.studio.gameplay"]}'
```

### 3. Remove Direct Dependencies
```bash
node Library/Monocle/mcp/monocle-mcp.js --tool unity_manage_upm_packages \
  --args '{"removePackages":["com.cysharp.unitask"]}'
```

### 4. Embed & Un-Embed Packages (`Packages/<id>`)
- **Embed Copy into `Packages/` (Make Editable):** Copies `Library/PackageCache/<id>@<hash>` (for example `com.unity.addressables`) into `<ProjectRoot>/Packages/<id>`, unlocks write permissions (`chmod u+w`) recursively, refreshes Unity's `.csproj` files, and flips the `UPM Packages` hub entry from `[UPM] 🔒` to writable `[UPM]`:
  ```bash
  node Library/Monocle/mcp/monocle-mcp.js --tool unity_manage_upm_packages \
    --args '{"embedPackageId":"com.unity.addressables"}'
  ```
- **Un-Embed Package (Restore Managed Version):** Restores the managed version/Git URL from `manifest.json`, `packages-lock.json`, or `package.json` `"version"`, removes `Packages/<id>` (refusing if uncommitted Git changes are detected unless `"allowDirtyUnembed": true` is passed), and refreshes Unity:
  ```bash
  node Library/Monocle/mcp/monocle-mcp.js --tool unity_manage_upm_packages \
    --args '{"unembedPackageId":"com.unity.addressables"}'
  ```

### 5. Import Package Samples (`Samples~`) into `Assets/Samples/`
Copies any sample declared in `package.json` `"samples"` or `Samples~/<Folder>` (such as `Rebinding UI` or `Visualizers` in `com.unity.inputsystem`) into Unity's standard destination:

```text
Assets/Samples/Input System/1.11.2/Rebinding UI/
```

All copied files (e.g. `RebindActionUI.cs`) are automatically marked **writable** even when imported from a read-only `Library/PackageCache` package, and Unity refreshes assets in the background when connected:

```bash
node Library/Monocle/mcp/monocle-mcp.js --tool unity_manage_upm_packages \
  --args '{"importSample":{"packageId":"com.unity.inputsystem","sampleName":"Rebinding UI"}}'
```

---

## Direct `Packages/manifest.json` Editing in Zed

You can also edit `Packages/manifest.json` directly in Zed:
- When the companion **`monocle-unity`** Zed extension (`monocle-unity-lsp`) is active, **saving `Packages/manifest.json` in Zed automatically triggers a background `AssetDatabase.Refresh()`** in the connected Unity Editor—resolving new dependencies and updating `.csproj` files and the `UPM Packages` worktree hub without switching windows.
- Without the companion extension, open **`Run`** / **`task: spawn`** (`Option+Shift+R` / `Alt+Shift+T`) → **`[Monocle] Refresh & Compile Unity Editor`** after saving `Packages/manifest.json`.
