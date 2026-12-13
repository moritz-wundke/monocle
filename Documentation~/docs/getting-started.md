---
id: getting-started
title: Getting Started
sidebar_label: Getting Started
sidebar_position: 3
---

# Getting Started

Once both the Unity package and the companion IDE extension are installed (see **[Installation](./installation.md)**), Monocle works automatically in the background across your editor of choice. This guide walks through the core workflows.

---

## 1. Opening Your Project & Automatic `.code-workspace` Sync

Whenever Unity registers packages or regenerates C# project files, Monocle writes two files:

- **`<ProjectName>.code-workspace`** at the Unity project root (safe to commit or keep local—any custom workspace folders, settings, or launch configurations you add are preserved).
- **`Library/Monocle/upm-packages.json`** containing the authoritative UPM dependency and Git topology.

When you double-click a script in Unity (or open the Unity project root folder in your IDE), Monocle detects `<ProjectName>.code-workspace` and **automatically switches the window** into the multi-root workspace session (`monocle.autoSwitch`).

Inside the workspace:

- Your main Unity project appears as **`<ProjectName> (Unity)`**.
- Writable **`Local`** and **`Embedded`** packages are mounted first as **`[UPM] <DisplayName> (<name>)`**.
- Cached **`Registry`**, **`Git`**, **`LocalTarball`**, and **`BuiltIn`** packages (excluding empty `com.unity.modules.*` stubs by default) are mounted right below as **`[UPM] 🔒 <DisplayName> (<name>)`** so every UPM package appears in your main Workspace Explorer and is **fully searchable via Quick Open (`Ctrl+P` / `Cmd+P`) and Find in Files (`Ctrl+Shift+F` / `Cmd+Shift+F`)**—while `Library/Artifacts` and binary Unity caches stay excluded and cached package tabs stay locked Read-Only.
- `dotnet.defaultSolution` is automatically pinned to `<ProjectName>.slnx` (Unity 6) or `<ProjectName>.sln`.

---

## 2. Exploring Packages with the UPM Packages View

Open the **Explorer** sidebar (`Ctrl+Shift+E` / `Cmd+Shift+E`) in your IDE to find the **UPM Packages** pane.

### Layouts & Filtering

Use the toolbar icons in the **UPM Packages** title bar to tailor the view:

- **Layout Mode:**
  - **Dependency Hierarchy (`hierarchy`, default):** Shows direct dependencies at the top (editable packages sorted first), followed by collapsible **Implicit Packages** (transitive dependencies) and **Modules** (`com.unity.modules.*`).
  - **Group by Source (`source`):** Buckets packages into **Editable**, **Registry**, **Git & Tarball**, **Built-in**, and **Modules**.
- **Editable-Only Filter:** Click the filter icon to toggle between all registered packages and only writable (`Local` / `Embedded`) packages.
- **Unity `.meta` Toggle:** `.meta` files are hidden by default for a clean tree; run **Monocle: Toggle Unity .meta Files in UPM View** from the view menu whenever you need to inspect GUIDs directly.
- **Unindexed `*~` Folders:** Unity-ignored folders such as `Samples~`, `Documentation~`, and `VSCodeExtension~` remain browsable in the tree with an `unindexed` badge.

### Navigating Dependencies & Searching

- Expand any package's **Dependencies** node to see its declared UPM dependencies and resolved versions. Click any dependency entry to jump straight to that package in the tree.
- Click the inline search icon (or right-click a package/folder and choose **Find in Package...**) to open Find in Files pre-scoped to that package—automatically bypassing `Library/` exclude filters when searching inside cached read-only packages.

---

## 3. Read-Only Protection & One-Click Package Embedding

Editing files directly inside `Library/PackageCache` is a classic Unity pitfall—Unity overwrites cached packages whenever packages re-resolve.

Monocle prevents accidental edits automatically:

1. Cached (`Registry`, `Git`, `LocalTarball`) and `BuiltIn` packages display a lock icon and **`RO`** badge.
2. Workspace settings configure `files.readonlyInclude` for `**/Library/PackageCache/**` and `**/Resources/PackageManager/BuiltInPackages/**` (while explicitly keeping `**/Packages/**` writable via `files.readonlyExclude`).

### Customizing a Read-Only Package

When you want to modify a cached package locally **from your IDE** (not Unity's Package Manager):

1. In your IDE, open the **Explorer** sidebar (`Ctrl+Shift+E` / `Cmd+Shift+E`) and expand the **UPM Packages** panel.
2. Right-click the **top-level package row** of a cached **`Registry`, `Git`, or `LocalTarball`** package (for example, *Addressables* or *Input System*) and select **Embed Copy into `Packages/` (Make Editable)**.
   :::note Built-in modules are not embeddable
   Unity `BuiltIn` packages and engine `Modules` (`com.unity.modules.*`) cannot be embedded into `Packages/`, so this action only appears on cached `Registry`, `Git`, and `LocalTarball` packages inside `Library/PackageCache/`.
   :::
3. Confirm the prompt. Monocle copies the package into `<UnityProject>/Packages/<package-name>`, marks all files writable, updates the UPM tree immediately, and opens the new `package.json`.
4. Focus Unity Editor so Unity re-resolves the embedded copy and regenerates `.csproj` files.

---

## 4. `.meta`-Safe File Operations

Inside writable (`Local` and `Embedded`) packages, right-click any package, folder, or file in **UPM Packages** to run:

- **New File...** (supports nested relative paths like `Runtime/Combat/Health.cs`)
- **New Folder...**
- **Rename...** — Automatically renames both the target file/folder and its companion `.meta` file (including case-only renames on Windows/macOS) so Unity asset references never break.
- **Delete** — Moves both the target file/folder and its companion `.meta` file to the OS trash.

---

## 5. Multi-Repo Git Integration (Zero Duplicate Folders)

If your Unity project references external `file:` packages or Git submodules/monorepos, mounting their Git roots as extra `.code-workspace` folders normally duplicates files in the Explorer and search results.

Monocle avoids this completely:

- Unity discovers the enclosing `.git` root for every writable UPM package (supporting standard `.git` directories, submodules, and `git worktree` setups).
- The IDE extension registers those repositories headlessly with your editor's built-in Git integration (`vscode.git`).
- By default, only package repositories with a configured Git remote are added to the Source Control panel (`registerGitRepositoriesWithoutRemotes: false`), keeping scratch local-only repos out of your SCM list until you explicitly open them.
- Each editable package in **UPM Packages** displays its live branch, ahead/behind counts, and **package-scoped change count** (even when the package lives in a subfolder of a larger monorepo!), plus context-menu actions:
  - **Git: Show in Source Control**
  - **Git: Stage Package Changes** / **Unstage Package Changes** (stages/unstages *only* files inside that UPM package path)
  - **Git: Checkout Branch...**, **Pull Repository**, **Push Repository**
  - **Git: Open Terminal at Repository Root**

---

## 6. Debugging & C# Language Server Troubleshooting

Monocle automatically injects an **`"Attach to Unity Editor"`** (`type: "vstuc"`) configuration into `<ProjectName>.code-workspace` if one is not already present. Press **`F5`** (or open the **Run and Debug** panel) to attach the debugger straight to your running Unity Editor.

If IntelliSense or solution loading ever gets out of sync:

- **In Unity:** Run **Assets > Monocle > Diagnose Solution & C# Dev Kit** to check `com.unity.ide.visualstudio`, `.slnx` / `.sln` generation, and whether every `.asmdef` in your local/embedded packages is linked in the solution.
- **In Your IDE:** Open the Command Palette and run **`Monocle: Reset C# Dev Kit & Roslyn Workspace Cache`** to clear stale `.vs` cache state and restart the Roslyn language server.
