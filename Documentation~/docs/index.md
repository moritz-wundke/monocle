---
id: index
slug: /
title: Overview
sidebar_label: Overview
sidebar_position: 1
---

# Monocle (`com.moritzwundke.monocle`)

**Super-powered Unity integration for modern code editors. Gives you complete vision over your Unity project.**

When developing modular Unity projects in modern code editors (**Antigravity, GrokCode, Cursor, Windsurf, VSCodium, Visual Studio Code**, or any `.code-workspace` / VSIX-compatible IDE), large parts of your project quickly become invisible or require constant `Cmd+Tab` context-switching back to Unity: external `file:` packages live outside the project root, cached `Library/PackageCache` packages are hidden from search or accidentally edited in-place, `.asmdef` GUID references are opaque hex strings, `.meta` files drift when moving assets, Unity logs & NUnit tests stay trapped inside the Editor, and Rider-level C# / YAML scene intelligence is missing in lightweight or AI-first editors.

**Monocle** closes that entire gap with two tightly integrated, zero-dependency companion pieces:

1. **Unity Editor Package (`com.moritzwundke.monocle`):** Keeps `<ProjectName>.code-workspace`, an authoritative UPM + Assembly index (`Library/Monocle/upm-packages.json` v2), an AI Agent Project Map (`Library/Monocle/agent-context.md`), workspace MCP configs, and harvested UPM `Skills~` synced automatically, injects `Microsoft.Unity.Analyzers` into `.csproj` files, and hosts an authenticated, domain-reload-resilient loopback IPC bridge (`MonocleBridgeServer` + `PackageManager.Client` + optional `TestRunnerApi` adapter).
2. **Companion IDE Extension & Built-in MCP Server (`monocle-vscode` + `monocle-mcp.js`):** Installs into any VSIX-compatible editor, auto-switches into the synced `.code-workspace`, renders the **UPM Packages / Unity Explorer** view, searches **Unity Registry & OpenUPM** live, protects `.meta` files workspace-wide, scaffolds Unity assemblies/packages/scripts, adds full `.asmdef` GUID intelligence, streams live **Unity Console** logs & **Play Mode** controls, executes **EditMode & PlayMode tests**, surfaces **Scene/Prefab YAML usage CodeLenses** + **Unity C# code intelligence**, and exposes 12 zero-dependency **MCP tools** alongside official **`unity` CLI** & **Safe Mode** diagnostics.

:::tip New to Monocle?
Start with **[Installation](./installation.md)** to add the UPM package and install the companion IDE extension, then walk through **[Getting Started](./getting-started.md)**.
:::

---

## How Monocle Works

```mermaid
flowchart LR
  subgraph Unity["Unity Editor (com.moritzwundke.monocle)"]
    UPM["PackageManager & AssetPostprocessor"]
    CFG["ProjectSettings/Monocle.json"]
    SYNC["MonocleWorkspaceSync"]
    IPC["MonocleBridgeServer & TestRunnerApi"]
    CFG --> SYNC
    UPM --> SYNC
    CFG --> IPC
  end

  subgraph Disk["Synced Project Artifacts (Offline-Ready)"]
    WS["&lt;Project&gt;.code-workspace"]
    IDX["Library/Monocle/upm-packages.json (v2)"]
    BRG["Library/Monocle/bridge.json"]
  end

  subgraph IDE["Your IDE — Antigravity / GrokCode / Cursor / Windsurf / VS Code"]
    TREE["UPM Packages & Unity Explorer"]
    GIT["Headless Multi-Repo GitBridge"]
    ASM["Scaffolding & .asmdef GUID Intelligence"]
    LIVE["Play Mode, Unity Console & Test Runner"]
    YAML["YAML Scene/Prefab Usages & C# Helpers"]
  end

  SYNC --> WS
  SYNC --> IDX
  IPC --> BRG
  WS --> TREE
  IDX --> TREE
  IDX --> ASM
  IDX --> GIT
  IPC <-->|"Loopback NDJSON IPC"| LIVE
  BRG -.-> LIVE
  IDX --> YAML
```

---

## Core Capabilities

| Capability | What Monocle Does |
| :--- | :--- |
| **IDE-Agnostic Compatibility** | Built purely on standard `.code-workspace` files, open VS Code Extension APIs, and open-source Roslyn analyzers—works seamlessly across **Antigravity**, **GrokCode**, **Cursor**, **Windsurf**, **VSCodium**, **Visual Studio Code**, and other VSIX forks without requiring proprietary extensions. |
| **UPM Packages & Unity Explorer** | Browse every `Local`, `Embedded`, `Registry`, `Git`, `LocalTarball`, and `BuiltIn` package (plus **Implicit Packages** and **Modules**), or toggle **Unity Explorer Mode** to view `Assets/`, `Packages`, and `ProjectSettings/` together with `.asmdef` / `.asmref` folder boundary badges, expandable **Dependencies**, and scoped **Find in Package...**. |
| **Workspace-Wide `.meta` Guardian** | Hooks `onWillRenameFiles` and `onWillDeleteFiles` across `Assets/` and all editable packages so renames, folder moves, drag-and-drop, refactorings, and AI edits automatically move or delete companion `.meta` files—plus an **Orphaned `.meta` Auditor**. |
| **Read-Only Guardrails & Full UPM Lifecycle** | Locks `Library/PackageCache` and `BuiltInPackages` tabs via `files.readonlyInclude`, and gives you one-click **Embed Copy into `Packages/`**, **Un-Embed Package** (restore managed version), **Search Unity Registry & OpenUPM** (with live `PackageManager.Client` resolution and automatic OpenUPM `scopedRegistries`), **Add / Remove UPM Dependencies** (Registry, Git URL, or Local `file:`), and **Import Sample from `Samples~`**. |
| **Unity Scaffolding & Package Wizard** | Right-click any folder in `Assets/` or an editable package (`New Unity`) to generate **Runtime, Editor, EditMode Test, and PlayMode Test `.asmdef` assemblies** (with sibling & TestRunner references pre-wired), **`.asmref` files**, **brand-new UPM packages**, and **18+ `.asmdef`-relative namespace-aware C#, Shader, and UI Toolkit templates**. |
| **First-Class `.asmdef` Intelligence** | Clickable inline GUID inlay hints (`"GUID:..." → Unity.TextMeshPro`), `Cmd+Click` Go-to-Definition and rich hover cards across `.asmdef`, `.asmref`, and `package.json`, `+ Add / Manage Assembly References` CodeLens picker, Name ↔ GUID converters, JSON schemas, and cross-package `package.json` dependency diagnostics with Quick Fixes. |
| **Live Unity Bridge, Console & Test Runner** | Authenticated loopback IPC triggers background `AssetDatabase.Refresh()` and `.csproj` regeneration without `Cmd+Tab`, drives **Play / Pause / Step** from the status bar, streams logs to an interactive **Unity Console** panel with clickable stack traces, highlights assets in Unity, and runs/debugs **EditMode & PlayMode NUnit tests** from C# gutter icons and the Testing sidebar. |
| **YAML Asset Usages & Unity C# Intelligence** | Background `worker_threads` YAML indexing surfaces **Scene, Prefab & `UnityEvent` usage CodeLenses** (click to highlight GameObjects in Unity's Hierarchy), safe **`[FormerlySerializedAs]`** field renaming, a 45+ **Unity Event Function Generator**, `TagManager` / `EditorBuildSettings` / `InputManager` / Coroutine magic-string completions, version-matched **Unity Docs** links, and one-click **`Microsoft.Unity.Analyzers`** Roslyn integration. |
| **Zero-Config AI Agents, MCP & Unity CLI Bridge** | Syncs a self-contained **`monocle-unity` MCP server** (`Library/Monocle/mcp/monocle-mcp.js`, Unity 2021.3–6), generates `Library/Monocle/agent-context.md`, wires `.agents/plugins/monocle-unity/`, `.mcp.json`, `.cursor/mcp.json`, and `.vscode/mcp.json`, harvests UPM package `Skills~` into `.agents/skills/`, and wires official **`unity` CLI** + **`com.unity.pipeline`** with **Safe Mode** `CS####` compiler diagnostics. |
| **Headless Multi-Repo Git** | Registers editable package Git repositories directly with your editor's built-in Source Control (`openRepository`) instead of duplicating `.code-workspace` folders—surfacing branch, ahead/behind, package-scoped dirty counts, and package Git actions right on each package node. |

---

## Where to Go Next

1. **[Installation](./installation.md)** — Add `com.moritzwundke.monocle` to Unity, install the companion extension into your IDE, and optionally enable `Microsoft.Unity.Analyzers`.
2. **[Getting Started](./getting-started.md)** — Hands-on guide to the UPM & Unity Explorer, scaffolding assemblies/packages/scripts, `.asmdef` intelligence, Live Bridge, Unity Console, Test Runner, YAML usages, and C# helpers.
3. **[API, Settings & Commands Reference](./api-reference.md)** — Complete reference for `ProjectSettings/Monocle.json`, Unity menus, C# APIs, UPM index v2 & IPC bridge schemas, and all IDE settings/commands.
4. **[Changelog](./changelog.mdx)** — Full release history from `v0.0.1` to `v0.6.0`.
