---
id: package-lifecycle-and-samples
title: Package Lifecycle, Read-Only Locks & Samples~ (Zed)
description: Lock cached UPM packages with Zed's read_only_files setting, search Unity Registry & OpenUPM, add/remove dependencies, Embed or Un-Embed packages, and import Samples~ in Zed.
sidebar_label: Package Lifecycle & Samples~
sidebar_position: 2
---

# Package Lifecycle, Read-Only Locks & `Samples~` in Zed

Monocle locks cached Unity packages using Zed's `read_only_files` setting and exposes Unity Registry & OpenUPM search, dependency updates, and Embed / Un-Embed operations through Zed's Agent Panel and `monocle-mcp.js` CLI.

![Zed read_only_files lock on InputAction.cs alongside Zed Agent Panel installing UniTask from OpenUPM and importing Input System's Rebinding UI sample](/img/screenshots/zed-readonly-and-upm-lifecycle.png)

---

## Read-Only Locks in Zed (`read_only_files`)

Packages resolved from Unity Registry, OpenUPM, Git URLs, or Unity's installation reside inside `Library/PackageCache/` or `BuiltInPackages/`. Unity discards local edits inside those directories when packages re-resolve.

When `enforceReadOnlyPackages` is `true` (default in `ProjectSettings/Monocle.json`), `ZedIdeBackend` configures `read_only_files` in `<ProjectRoot>/.zed/settings.json` and the `UPM Packages` hub:

```json
{
  "read_only_files": [
    "**/[UPM] 🔒 */**",
    "**/[SHARED-WT 🔒] */**",
    "**/Library/PackageCache/**",
    "**/Resources/PackageManager/BuiltInPackages/**",
    "..."
  ]
}
```

- **Project Panel Prefixes:** Read-only packages in **`UPM Packages`** use `[UPM] 🔒`, external `file:` packages shared across linked Git worktrees use `[SHARED-WT 🔒]`, and writable `Embedded` and `Local` packages use `[UPM]`.
- **Locked Buffers:** Go-to-Definition (`F12`), File Finder (`Cmd+P`), Project Search (`Cmd+Shift+F`), and debugger breakpoints work across cached packages while Zed blocks accidental edits.

---

## Managing Packages in Zed's Agent Panel (MCP)

`ZedIdeBackend` registers `monocle-unity` under `context_servers` in `.zed/settings.json`, allowing Zed's **Agent Panel** (`Cmd+?` / `Ctrl+?`) to search and manage UPM packages via **`unity_search_upm_packages`**, **`unity_list_upm_packages`**, and **`unity_manage_upm_packages`**:

- **Unity Registry & OpenUPM Search:** Queries the Unity Registry (via `UnityEditor.PackageManager.Client.SearchAll` when connected) and OpenUPM (even when Unity is closed).
- **Automatic `scopedRegistries` Setup:** Adding an OpenUPM package (such as `com.cysharp.unitask@2.5.10`) automatically adds or updates the `package.openupm.com` entry in `Packages/manifest.json` and calls `PackageManager.Client.AddAndRemove` when connected.
- **Example Prompts:**
  - *"Search OpenUPM for `unitask` and install `com.cysharp.unitask@2.5.10`."*
  - *"Embed a writable copy of `com.unity.addressables` into `Packages/`."*
  - *"Un-embed `com.unity.addressables` back to its managed registry version."*
  - *"Copy the `Rebinding UI` sample from `com.unity.inputsystem` (`Samples~/`) into `Assets/Samples/` and refresh Unity."*

---

## Managing Packages from Zed's Terminal (`monocle-mcp.js`)

Run UPM operations deterministically from Zed's terminal (`Ctrl+~`) with `Library/Monocle/mcp/monocle-mcp.js` (`Node.js 18+`):

### 1. Search Unity Registry & OpenUPM
```bash
node Library/Monocle/mcp/monocle-mcp.js --tool unity_search_upm_packages \
  --args '{"query":"unitask","registry":"all","limit":10}'
```

### 2. Add Registry, OpenUPM, Git URL, or Local `file:` Packages
```bash
# Add by Unity Registry or OpenUPM ID@version (auto-wires package.openupm.com scopedRegistries)
node Library/Monocle/mcp/monocle-mcp.js --tool unity_manage_upm_packages \
  --args '{"packagesToAdd":["com.unity.addressables@2.3.1","com.cysharp.unitask@2.5.10"]}'

# Add from a UPM Git URL (supports ?path= and #tag / #branch)
node Library/Monocle/mcp/monocle-mcp.js --tool unity_manage_upm_packages \
  --args '{"packagesToAdd":["https://github.com/Cysharp/UniTask.git?path=src/UniTask/Assets/Plugins/UniTask#2.5.10"]}'

# Add a Local package via a relative file: path (relative to Packages/)
node Library/Monocle/mcp/monocle-mcp.js --tool unity_manage_upm_packages \
  --args '{"packagesToAdd":["file:../../packages/com.studio.gameplay"]}'
```

### 3. Remove Direct Dependencies
```bash
node Library/Monocle/mcp/monocle-mcp.js --tool unity_manage_upm_packages \
  --args '{"packagesToRemove":["com.cysharp.unitask"]}'
```

### 4. Embed & Un-Embed Packages (`Packages/<id>`)
- **Embed into `Packages/`:** Copies `Library/PackageCache/<id>@<hash>` into `<ProjectRoot>/Packages/<id>`, unlocks write permissions (`chmod u+w`), and refreshes Unity:
  ```bash
  node Library/Monocle/mcp/monocle-mcp.js --tool unity_manage_upm_packages \
    --args '{"embedPackageId":"com.unity.addressables"}'
  ```
- **Un-Embed Package:** Restores the managed version or Git URL from `manifest.json`, `packages-lock.json`, or `package.json` `"version"`, removes `Packages/<id>`, and refreshes Unity:
  ```bash
  node Library/Monocle/mcp/monocle-mcp.js --tool unity_manage_upm_packages \
    --args '{"unembedPackageId":"com.unity.addressables"}'
  ```

### 5. Working with Package `Samples~`
Because Monocle keeps `Samples~/` folders visible in Zed's Project Panel and `unity_list_upm_packages` reports each package's declared `Samples~` directories, you (or Zed's Agent Panel) can inspect sample source files directly or copy a sample folder into `Assets/Samples/<Package Display Name>/<Version>/<Sample Name>/`, mark copied files writable (`chmod -R u+w`), and run **`[Monocle] Refresh & Compile Unity Editor`**.

---

## Editing `Packages/manifest.json` Directly

- With the **`monocle-unity`** Zed extension active, saving `Packages/manifest.json` automatically triggers a background `AssetDatabase.Refresh()` in Unity.
- Without the extension, spawn **`[Monocle] Refresh & Compile Unity Editor`** (`Option+Shift+R` / `Alt+Shift+T`) after saving `Packages/manifest.json`.
