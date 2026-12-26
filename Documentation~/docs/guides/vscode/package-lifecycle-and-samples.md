---
id: package-lifecycle-and-samples
title: Package Lifecycle, Read-Only Protection & Samples~ (VS Code & VSIX)
description: Protect cached packages from accidental edits, search Unity Registry & OpenUPM live, add Registry/Git/Local UPM dependencies, Embed or Un-Embed packages, and import Samples~ in VS Code and VSIX forks.
sidebar_label: Package Lifecycle & Samples~
sidebar_position: 2
---

# Package Lifecycle, Read-Only Protection & `Samples~`

Monocle brings essential Unity Package Manager (UPM) workflows directly into your VSIX code editor—letting you search, add, remove, embed, un-embed, and import `Samples~` without context-switching, while keeping Unity's package cache safe from accidental edits.

![Add or Create UPM Package QuickPick and Package Lifecycle context menu](/img/screenshots/upm-add-and-lifecycle.png)

---

## Read-Only Guardrails for Cached & Built-In Packages

Packages resolved from registries, Git URLs, tarballs, or Unity's installation live inside `Library/PackageCache/` or `BuiltInPackages/`. Editing those files directly is dangerous because Unity overwrites or discards changes whenever packages resolve.

Monocle protects you at two layers:

1. **Visual Indicators:** Read-only package rows in **UPM Packages** display a **lock icon** and an **`RO`** decoration badge, while read-only files opened in the editor display the editor's native read-only tab lock icon.
2. **Native Editor Tab Locking (`enforceReadOnlyPackages`):** Monocle injects workspace-level `files.readonlyInclude` and `files.readonlyExclude` rules into `<ProjectName>.code-workspace`:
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
   You can freely open, read, set breakpoints, and search inside any cached UPM package via `Cmd+P` / `Ctrl+P`, while your editor blocks accidental keystrokes until you intentionally embed an editable copy.

---

## Adding or Creating UPM Packages (`+`)

Click the **`+`** button in the **UPM Packages / Unity Explorer** toolbar (or right-click the `Packages` container node, or run **`Monocle: Add or Create UPM Package...`**) to choose from five workflows:

### 1. Search Unity Registry & OpenUPM Live
- Query both the **Official Unity Registry** (resolved live via `UnityEditor.PackageManager.Client.SearchAll` when connected to Unity) and **OpenUPM** (3,500+ open-source Unity packages, searchable even while Unity is offline!).
- Pick a package and target version from the interactive results list.
- **Automatic `scopedRegistries` Setup:** When you select an OpenUPM package whose scope is not yet covered in `Packages/manifest.json`, Monocle automatically creates or merges the `package.openupm.com` scoped registry entry and installs the package live via `PackageManager.Client.AddAndRemove`.

![Live Search across Unity Registry and OpenUPM with automatic scopedRegistries wiring](/img/screenshots/openupm-live-registry-search.png)

### 2. Add Package by Exact ID / Version
- Enter `name@version` in one step (for example `com.unity.addressables@2.3.1`), or when connected to Unity omit `@version` (`com.unity.cinemachine`) to let Unity Package Manager resolve the latest compatible release.
- When connected via the Live Bridge, Monocle resolves and installs the package directly through `PackageManager.Client.AddAndRemove` (automatically wiring `package.openupm.com` `scopedRegistries` for OpenUPM packages); when offline, it updates `Packages/manifest.json` sorted alphabetically.

### 3. Add Package from Git URL
- Paste any UPM-compatible HTTPS, SSH, `git@`, or `git+https` URL, including monorepo `?path=` query parameters and `#branch` / `#tag` revisions:
  ```text
  https://github.com/Cysharp/UniTask.git?path=src/UniTask/Assets/Plugins/UniTask#2.5.10
  ```
- When connected to Unity, `PackageManager.Client.AddAndRemove` installs the Git URL directly in one step; when Unity is offline, Monocle prompts you for the UPM package identifier (`com.cysharp.unitask`) and writes the entry into `Packages/manifest.json`.

### 4. Add Existing Local Package from Disk (`file:...`)
- Select an existing UPM package folder anywhere on disk (containing a valid `package.json`).
- Monocle computes a **portable POSIX relative path** from `<UnityProject>/Packages/` (e.g. `"file:../../packages/com.studio.gameplay"`) and writes it to `Packages/manifest.json`.

### 5. Scaffold Brand-New UPM Package
- Launches the 4-step **New UPM Package Wizard** to generate a complete `Embedded` or external `Local` package with pre-wired assemblies (see **[Unity Scaffolding, Package Wizard & Templates](./scaffolding-and-templates.md)**).

---

## Embedding & Un-Embedding Packages

### Embed Copy into `Packages/` (Make Editable)
Need to debug, patch, or prototype inside a third-party `Registry`, `Git`, or `LocalTarball` package?

1. Right-click the read-only package in **UPM Packages** and select **`Embed Copy into Packages/ (Make Editable)`**.
2. Confirm the prompt. Monocle copies `Library/PackageCache/<name>@<hash>` into `<UnityProject>/Packages/<name>` and recursively unlocks file write permissions (`chmod u+w`) across every copied file and directory.
3. The package immediately transitions from `registry • RO` to **`embedded`** (writable), and Unity refreshes `.csproj` files in the background if connected.

### Un-Embed Package (Restore Managed Version)
Finished testing an embedded copy and want to return to the registry or Git version?

1. Right-click any **`Embedded`** package and select **`Un-Embed Package (Restore Managed Version)`**.
2. **Dirty Git Safety Check:** If the embedded folder has uncommitted Git modifications, Monocle warns you before proceeding so local work is never discarded by surprise.
3. **Smart Version Resolution:** Monocle automatically pre-fills the target version or Git URL to restore in `Packages/manifest.json` by checking:
   - Any existing non-`file:` entry in `Packages/manifest.json`
   - The locked version in `Packages/packages-lock.json`
   - The embedded `package.json` `"version"` field
4. Upon confirmation, Monocle moves `Packages/<name>` safely to the **OS Trash / Recycle Bin**, writes the managed version back to `Packages/manifest.json`, and triggers a background Unity refresh.

---

## Removing Direct Dependencies & Offline `manifest.json` Watcher

- **Remove Package from `manifest.json`:** Right-click any direct non-embedded dependency (or run **`Monocle: Remove Package from manifest.json`** from the Command Palette to pick from a list) to delete it from `Packages/manifest.json`.
- **Offline `manifest.json` Watcher (`monocle.watchManifest`):** If `Packages/manifest.json` is modified while Unity Editor is closed (for example after `git pull`), Monocle refreshes the offline UPM tree and reminds you that Unity will re-sync `.code-workspace` and `.csproj` files the next time the Editor opens.

---

## Importing Package Samples (`Samples~`)

UPM packages ship optional example scenes, prefabs, and scripts inside a `Samples~/` folder, which Unity ignores until imported into `Assets/Samples/`.

![Read-only cache tab protection and one-click Samples~ importer](/img/screenshots/readonly-and-samples-import.png)

You can import samples directly from your IDE in two ways:

1. **From the Package Node:** Right-click any package that contains `Samples~` and choose **`Import Sample into Assets/Samples/...`**. Monocle lists all samples declared in `package.json` `"samples"` (with descriptions) as well as any physical `Samples~/<Folder>` directories.
2. **Directly from a Sample Folder:** Expand `Samples~` inside any package and click the inline **Beaker (`⚗`)** action on a sample folder (or right-click → **`Import Sample into Assets/Samples/...`**).

Monocle copies the sample into Unity's standard destination:

```text
Assets/Samples/<Package Display Name>/<Version>/<Sample Display Name>/
```

All copied files are automatically marked **writable** (even when imported from a read-only `Library/PackageCache` package), prompts before overwriting if already imported, triggers a background Unity asset refresh when connected, and reveals the newly imported folder in the Explorer.
