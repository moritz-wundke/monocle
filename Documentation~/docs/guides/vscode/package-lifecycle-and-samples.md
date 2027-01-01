---
id: package-lifecycle-and-samples
title: Package Lifecycle, Read-Only Locks & Samples~ (VS Code & VSIX)
description: Lock cached UPM packages against accidental edits, search Unity Registry & OpenUPM, add/remove dependencies, Embed or Un-Embed packages, and import Samples~ in VS Code and VSIX forks.
sidebar_label: Package Lifecycle & Samples~
sidebar_position: 2
---

# Package Lifecycle, Read-Only Locks & `Samples~`

Monocle lets you search registries, add or remove dependencies, embed or un-embed packages, and import `Samples~` directly from your VSIX editor while preventing accidental edits to Unity's package cache.

![Add or Create UPM Package QuickPick and Package Lifecycle context menu](/img/screenshots/upm-add-and-lifecycle.png)

---

## Read-Only Locks for Cached & Built-In Packages

Packages resolved from registries, Git URLs, tarballs, or Unity's installation live inside `Library/PackageCache/` or `BuiltInPackages/`. Unity overwrites local edits in those directories whenever packages re-resolve.

Monocle locks them at two levels:

1. **Tree & Tab Badges:** Read-only rows in **UPM Packages** show a lock icon and **`RO`** badge; external `file:` packages shared across linked Git worktrees show **`[SHARED-WT 🔒]`** when `worktrees.sharedLocalPackagesPolicy` is `"readonly"`.
2. **Editor Tab Locking (`enforceReadOnlyPackages`):** Monocle writes `files.readonlyInclude` and `files.readonlyExclude` patterns into `<ProjectName>.code-workspace`:
   ```json
   {
     "files.readonlyInclude": {
       "**/Library/PackageCache/**": true,
       "**/Resources/PackageManager/BuiltInPackages/**": true
     },
     "files.readonlyExclude": {
       "**/Packages/**": true
     }
   }
   ```
   You can open, search, and set breakpoints in cached packages via `Cmd+P` / `Ctrl+P`, while keystrokes are blocked until you embed an editable copy.

---

## Adding or Creating UPM Packages (`+`)

Click **`+`** in the **UPM Packages / Unity Explorer** toolbar (or run **`Monocle: Add or Create UPM Package...`**) to pick one of five workflows:

### 1. Search Unity Registry & OpenUPM
- Searches the **Unity Registry** (via `UnityEditor.PackageManager.Client.SearchAll` when connected to Unity) and **OpenUPM** (works online even when Unity is closed).
- Select a package and version from the results list.
- **Automatic `scopedRegistries` Setup:** Selecting an OpenUPM package automatically adds or updates the `package.openupm.com` scoped registry entry in `Packages/manifest.json` and installs the package via `PackageManager.Client.AddAndRemove`.

![Live Search across Unity Registry and OpenUPM with automatic scopedRegistries wiring](/img/screenshots/openupm-live-registry-search.png)

### 2. Add Package by ID / Version
- Enter `name@version` (for example `com.unity.addressables@2.3.1`), or omit `@version` when connected to Unity to install the latest compatible version.
- Uses `PackageManager.Client.AddAndRemove` when connected to Unity, or writes directly to `Packages/manifest.json` when offline.

### 3. Add Package from Git URL
- Paste any UPM HTTPS, SSH, `git@`, or `git+https` URL, including `?path=` subfolder queries and `#branch` / `#tag` revisions:
  ```text
  https://github.com/Cysharp/UniTask.git?path=src/UniTask/Assets/Plugins/UniTask#2.5.10
  ```
- Installs via `PackageManager.Client.AddAndRemove` when connected; when offline, prompts for the package ID (`com.cysharp.unitask`) and updates `Packages/manifest.json`.

### 4. Add Existing Local Package (`file:...`)
- Select a folder on disk containing a `package.json`.
- Writes a POSIX relative `file:` path from `<UnityProject>/Packages/` (for example `"file:../../packages/com.studio.gameplay"`) into `Packages/manifest.json`.

### 5. Create New UPM Package
- Opens the 4-step **New UPM Package Wizard** to scaffold an `Embedded` or external `Local` package with `.asmdef` files (see **[Scaffolding & Templates](./scaffolding-and-templates.md)**).

---

## Embedding & Un-Embedding Packages

### Embed Copy into `Packages/`
To inspect and modify a `Registry`, `Git`, or `LocalTarball` package:

1. Right-click the read-only package in **UPM Packages** and choose **`Embed Copy into Packages/ (Make Editable)`**.
2. Monocle copies `Library/PackageCache/<name>@<hash>` into `<UnityProject>/Packages/<name>` and marks all copied files writable (`chmod u+w`).
3. The package switches to **`embedded`** and triggers a background `.csproj` refresh in Unity if connected.

### Un-Embed Package
To return an `Embedded` package to its managed registry or Git version:

1. Right-click the **`Embedded`** package and choose **`Un-Embed Package (Restore Managed Version)`**.
2. If uncommitted Git changes exist inside `Packages/<name>`, Monocle prompts for confirmation first.
3. Monocle pre-fills the version or Git URL to restore from `Packages/manifest.json`, `Packages/packages-lock.json`, or `package.json` `"version"`.
4. After confirmation, `Packages/<name>` is moved to the OS Trash, `Packages/manifest.json` is updated, and Unity refreshes in the background.

---

## Removing Dependencies & `manifest.json` Watcher

- **Remove Package:** Right-click a direct non-embedded dependency (or run **`Monocle: Remove Package from manifest.json`**) to remove it via `PackageManager.Client` or `Packages/manifest.json`.
- **Offline `manifest.json` Watcher (`monocle.watchManifest`):** Detects external edits to `Packages/manifest.json` (such as `git pull`) while Unity is closed and refreshes the offline UPM tree.

---

## Importing Package Samples (`Samples~`)

UPM packages place optional sample scenes, prefabs, and scripts in `Samples~/`, which Unity ignores until copied into `Assets/Samples/`.

![Read-only cache tab protection and one-click Samples~ importer](/img/screenshots/readonly-and-samples-import.png)

Import samples in two ways:

1. **From the Package Node:** Right-click a package containing `Samples~` and select **`Import Sample into Assets/Samples/...`**.
2. **From a Sample Folder:** Expand `Samples~` and click the **Beaker (`⚗`)** icon on a sample folder.

Monocle copies the sample to `Assets/Samples/<Package Display Name>/<Version>/<Sample Display Name>/`, marks files writable, prompts before overwriting existing imports, refreshes Unity if connected, and reveals the imported folder.
