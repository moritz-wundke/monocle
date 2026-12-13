---
id: index
slug: /
title: Overview
sidebar_label: Overview
sidebar_position: 1
---

# Monocle (`com.moritzwundke.monocle`)

**Super-powered Unity integration for modern code editors. Gives you complete vision over your Unity project.**

When developing modular Unity projects in modern code editors (**Antigravity, GrokCode, Cursor, Windsurf, VSCodium, Visual Studio Code**, or any `.code-workspace` / VSIX-compatible IDE), large parts of your project quickly become invisible or awkward to manage: external `file:` packages live outside the project root, cached `Library/PackageCache` packages are hidden from search or accidentally edited in-place, multi-repo Git packages create duplicate workspace folders, and `.sln` / `.slnx` solution settings drift out of sync.

**Monocle** solves these pain points with two tightly integrated, zero-dependency companion pieces:

1. **Unity Editor Package (`com.moritzwundke.monocle`):** Runs automatically on package registration and project generation to keep `<ProjectName>.code-workspace` and an authoritative UPM index (`Library/Monocle/upm-packages.json`) up to date.
2. **Companion IDE Extension (`monocle-vscode`):** Installs into any VSIX-compatible editor, automatically switches into the synced `.code-workspace`, renders the **UPM Packages** Explorer view, enforces read-only protection with one-click package embedding, and bridges multi-repo Git headlessly into your IDE's Source Control.

:::tip New to Monocle?
Start with **[Installation](./installation.md)** to add the UPM package and install the companion IDE extension, then walk through **[Getting Started](./getting-started.md)**.
:::

---

## How Monocle Works

```mermaid
flowchart LR
  subgraph Unity["Unity Editor (com.moritzwundke.monocle)"]
    UPM["PackageManager Events & AssetPostprocessor"]
    CFG["ProjectSettings/Monocle.json"]
    SYNC["MonocleWorkspaceSync"]
    CFG --> SYNC
    UPM --> SYNC
  end

  subgraph Disk["Synced Project Artifacts"]
    WS["&lt;Project&gt;.code-workspace"]
    IDX["Library/Monocle/upm-packages.json"]
    FB["Packages/manifest.json + packages-lock.json"]
  end

  subgraph IDE["Your IDE — Antigravity / GrokCode / Cursor / VS Code"]
    AUTO["Auto-Switch Workspace"]
    TREE["UPM Packages Explorer View"]
    GIT["Headless Multi-Repo GitBridge"]
    DBG["C# Dev Kit + Unity Attach"]
  end

  SYNC --> WS
  SYNC --> IDX
  WS --> AUTO
  WS --> DBG
  IDX --> TREE
  FB -. "Offline fallback before Unity opens" .-> TREE
  IDX --> GIT
```

---

## Core Capabilities

| Capability | What Monocle Does |
| :--- | :--- |
| **IDE-Agnostic Compatibility** | Built on standard `.code-workspace` files and the open VSIX extension API—works seamlessly across **Antigravity**, **GrokCode**, **Cursor**, **Windsurf**, **VSCodium**, **Visual Studio Code**, and other compatible forks. |
| **UPM Packages Explorer** | Displays every `Local`, `Embedded`, `Registry`, `Git`, `LocalTarball`, and `BuiltIn` package (plus collapsible **Implicit Packages** and **Modules**), expandable **Dependencies** trees, `.meta` hiding, `*~` unindexed folder badges, and scoped **Find in Package...**. |
| **`.meta`-Safe File Editing** | Create, rename, and delete files or folders inside editable packages while automatically moving or deleting companion `.meta` files so Unity asset GUID references never break. |
| **Read-Only Guardrails & Embed** | Marks `Library/PackageCache` and `BuiltInPackages` with lock icons and `RO` badges, locks editor tabs via `files.readonlyInclude`, and provides a one-click **Embed Copy into `Packages/`** action when you want to customize a cached package. |
| **Headless Multi-Repo Git** | Registers editable package Git repositories directly with your editor's built-in Git integration (`openRepository`) instead of duplicating `.code-workspace` folders—surfacing branch, ahead/behind, package-scoped dirty counts, and Git actions right on each package node. |
| **Workspace, C# & Debugger Sync** | Non-destructively updates `.code-workspace` folders, sets `dotnet.defaultSolution` (supporting both Unity 6 `.slnx` and `.sln`), injects the `"Attach to Unity Editor"` (`vstuc`) launch configuration, and diagnoses missing `.csproj` assembly links. |
| **Offline UPM Fallback** | Even before Unity Editor launches, the extension reconstructs the package tree from `Packages/manifest.json`, `Packages/packages-lock.json`, `Packages/`, and `Library/PackageCache/`, then upgrades seamlessly once Unity writes `Library/Monocle/upm-packages.json`. |

---

## Where to Go Next

1. **[Installation](./installation.md)** — Add `com.moritzwundke.monocle` to Unity and install the companion extension into your IDE.
2. **[Getting Started](./getting-started.md)** — Tour the synced workspace, UPM Packages view, read-only embedding, multi-repo Git workflow, and C# debugger setup.
3. **[API, Settings & Commands Reference](./api-reference.md)** — Full reference for `ProjectSettings/Monocle.json`, Unity menu commands, C# `MonocleWorkspaceSync` API, and IDE settings/commands.
4. **[Changelog](./changelog.mdx)** — Release history and version notes.
