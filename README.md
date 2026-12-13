# Monocle (`com.moritzwundke.monocle`)

**UPM Vision, Read-Only Package Protection & Multi-Root Workspace Sync for Unity in VS Code.**

Monocle bridges Unity's project generation (`com.unity.ide.visualstudio`) and VS Code with two companion components: the Unity Editor package (`com.moritzwundke.monocle`) and the VS Code extension (`monocle-vscode`).

## Key Features

- **UPM Vision (`UPM Packages` View):** Browse *every* UPM package in your Unity project—`Local`, `Embedded`, `Registry`, `Git`, `LocalTarball`, `Implicit` transitive packages, and `Built-in Modules`—complete with expandable `Dependencies` subtrees, `.meta` hiding, `*~` unindexed folder badges (`Samples~`, `Documentation~`), `Find in Package...`, and Unity-aware file rename/delete (automatically moving/deleting companion `.meta` files).
- **Read-Only vs. Editable Protection:** Clearly marks UPM-managed packages (`Registry`, `BuiltIn`, `Git`, `LocalTarball`) with lock icons and `RO` badges, locks `Library/PackageCache` and Unity Editor `BuiltInPackages` natively in VS Code tabs via `files.readonlyInclude`, and lets you fork cached packages into `Packages/` in one click (**Embed Copy into `Packages/`**).
- **Zero-Duplication Git Monorepo Support:** Writable packages living inside parent Git monorepos appear **only once** as UPM packages (no duplicate `[UPM-Git]` workspace folders). Monocle opens parent `.git` roots headless via VS Code's `vscode.git` API (skipping local-only package repositories without a Git remote unless `registerGitRepositoriesWithoutRemotes` is enabled) so Source Control, gutter diffs, blame, and package-scoped Git actions (*Stage Package Changes*, *Checkout*, *Open Terminal at Git Root*) work seamlessly.
- **Automatic `.code-workspace` & Unity 6 `.slnx` Sync:** Mounts external `file:` local packages for Quick Open (`Ctrl+P`) and global search, configures `"dotnet.defaultSolution"` for C# Dev Kit, injects the `"Attach to Unity Editor"` (`vstuc`) launch configuration, and includes **Assets > Monocle > Diagnose Solution & C# Dev Kit**.

## Installation

### 1. Unity Package (via UPM Git URL)
Add to your Unity project's `Packages/manifest.json`:

```json
"com.moritzwundke.monocle": "https://github.com/moritz-wundke/monocle.git"
```

### 2. Companion VS Code Extension
In Unity, run **Assets > Monocle > Install or Update VS Code Extension** (automatically packages `VSCodeExtension~` into a `.vsix` and installs it into VS Code / Antigravity / Cursor).

### Configuration
Run **Assets > Monocle > Create or Edit Config** in Unity to customize `ProjectSettings/Monocle.json`:

```json
{
  "autoSyncOnSlnGeneration": true,
  "includeEmbeddedPackages": true,
  "registerGitRepositories": true,
  "registerGitRepositoriesWithoutRemotes": false,
  "enforceReadOnlyPackages": true,
  "injectUnityAttachLaunchConfig": true,
  "excludedPackages": [
    "com.moritzwundke.monocle"
  ]
}
```
