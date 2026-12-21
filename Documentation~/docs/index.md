---
id: index
slug: /
title: Overview
sidebar_label: Overview
sidebar_position: 1
---

# Monocle (`com.moritzwundke.monocle`)

**Super-powered Unity integration for modern code editors. Gives you complete vision over your Unity project.**

When developing modular Unity projects in modern code editors (**Antigravity, GrokCode, Cursor, Windsurf, VSCodium, Visual Studio Code, RSCode**, **Zed**, or custom IDEs), large parts of your project quickly become invisible or require constant `Cmd+Tab` context-switching back to Unity: external `file:` packages live outside the project root, cached `Library/PackageCache` packages are hidden from search or accidentally edited in-place, `.asmdef` GUID references are opaque hex strings, `.meta` files drift when moving assets, Unity logs & NUnit tests stay trapped inside the Editor, AI agents lack UPM & GUID guardrails, and Rider-level C# / YAML scene intelligence is missing in lightweight or AI-first editors.

![Monocle full IDE integration showing UPM Packages, Scene/Prefab YAML CodeLenses, Unity Console, and Play Mode status bar](/img/screenshots/workspace-overview.png)

**Monocle** closes that entire gap with two tightly integrated, zero-dependency companion pieces:

1. **Unity Editor Package (`com.moritzwundke.monocle`):** Routes automatically from Unity's **External Script Editor** setting via `TypeCache`-discovered `IMonocleIdeBackend` plugin assemblies (`VsCodeCompatibleBackend`, `RscodeBackend`, `ZedIdeBackend`, and `DormantIdeBackend`). Keeps `<ProjectName>.code-workspace` or `.zed/*` configs, an authoritative UPM + Assembly index (`Library/Monocle/upm-packages.json` v2), an AI Agent Project Map (`Library/Monocle/agent-context.md`), workspace MCP configs, and harvested UPM `Skills~` synced automatically, injects `Microsoft.Unity.Analyzers` into `.csproj` files, and hosts an authenticated, domain-reload-resilient loopback IPC bridge (`MonocleBridgeServer` + `PackageManager.Client` + optional `TestRunnerApi` adapter).
2. **Companion IDE Extension & Built-in MCP Server (`monocle-vscode` + `monocle-mcp.js`):** Installs into any VSIX-compatible editor (**VS Code, RSCode, Antigravity, GrokCode, Cursor, Windsurf, VSCodium**), auto-switches into the synced `.code-workspace`, renders the **UPM Packages / Unity Explorer** view, searches **Unity Registry & OpenUPM** live, protects `.meta` files workspace-wide, scaffolds Unity assemblies/packages/scripts, adds full `.asmdef` GUID intelligence, streams live **Unity Console** logs & **Play Mode** controls, executes **EditMode & PlayMode tests**, surfaces **Scene/Prefab YAML usage CodeLenses** + **Unity C# code intelligence**, enforces **Unity Style Guides & UPM `MonocleStyle~` packs**, and exposes 14 zero-dependency **MCP tools** & CLI tasks (also powering **Zed**'s `context_servers` and `.zed/tasks.json`) alongside **[Rigor](https://moritz-wundke.github.io/rigor/)** ([GitHub](https://github.com/moritz-wundke/rigor)) / **Unity CLI** & **Safe Mode** diagnostics.

:::tip New to Monocle?
Start with **[Installation](./installation.md)** to add the UPM package and install the companion IDE extension, walk through **[Getting Started](./getting-started.md)**, and explore the visual **[Usage Guides](./guides/upm-and-unity-explorer.md)**.
:::

---

## How Monocle Works

```mermaid
flowchart LR
  subgraph Unity["Unity Editor (com.moritzwundke.monocle)"]
    UPM["PackageManager & AssetPostprocessor"]
    CFG["ProjectSettings/Monocle.json"]
    SYNC["MonocleWorkspaceSync & AgentSync"]
    IPC["MonocleBridgeServer & TestRunnerApi"]
    CFG --> SYNC
    UPM --> SYNC
    CFG --> IPC
  end

  subgraph Disk["Synced Project Artifacts (Offline-Ready)"]
    WS["&lt;Project&gt;.code-workspace or .zed/*"]
    IDX["Library/Monocle/upm-packages.json (v2)"]
    BRG["Library/Monocle/bridge.json"]
    MCP["Library/Monocle/mcp & agent-context.md"]
  end

  subgraph IDE["Your IDE & AI Agents — VS Code / RSCode / Zed / Cursor / Antigravity / Claude"]
    TREE["UPM Packages & Unity Explorer"]
    GIT["Headless Multi-Repo GitBridge"]
    ASM["Scaffolding & .asmdef GUID Intelligence"]
    LIVE["Play Mode, Unity Console & Test Runner"]
    YAML["YAML Scene/Prefab Usages & C# Helpers"]
    AGT["monocle-unity MCP, Skills~ & Unity CLI"]
  end

  SYNC --> WS
  SYNC --> IDX
  SYNC --> MCP
  IPC --> BRG
  WS --> TREE
  IDX --> TREE
  IDX --> ASM
  IDX --> GIT
  IPC <-->|"Loopback NDJSON IPC"| LIVE
  BRG -.-> LIVE
  IDX --> YAML
  MCP --> AGT
  IPC <--> AGT
```

---

## Core Capabilities & Visual Usage Guides

| Capability | What Monocle Does | Usage Guide |
| :--- | :--- | :--- |
| **UPM Packages & Unity Explorer** | Browse every `Local`, `Embedded`, `Registry`, `Git`, `LocalTarball`, and `BuiltIn` package (plus **Implicit Packages** and **Modules**), or toggle **Unity Explorer Mode** (`Assets/` + `Packages` + `ProjectSettings/`) with `.asmdef` / `.asmref` boundary badges, expandable **Dependencies**, and scoped **Find in Package...**. | **[UPM, Unity Explorer & `.meta` →](./guides/upm-and-unity-explorer.md)** |
| **Workspace-Wide `.meta` Guardian** | Hooks `onWillRenameFiles` and `onWillDeleteFiles` across `Assets/` and all editable packages so renames, folder moves, drag-and-drop, refactorings, and AI edits automatically move or delete companion `.meta` files—plus an **Orphaned `.meta` Auditor**. | **[`.meta` File Guardian →](./guides/upm-and-unity-explorer.md#workspace-wide-meta-file-guardian--orphan-auditor)** |
| **Read-Only Guardrails, Live OpenUPM Search & Lifecycle** | Locks `Library/PackageCache` and `BuiltInPackages` tabs via `files.readonlyInclude`, and gives you live **Search Unity Registry & OpenUPM** (with automatic `package.openupm.com` `scopedRegistries`), one-click **Embed Copy into `Packages/`**, **Un-Embed Package**, **Add / Remove UPM Dependencies**, and **Import Sample from `Samples~`**. | **[Package Lifecycle & `Samples~` →](./guides/package-lifecycle-and-samples.md)** |
| **Headless Multi-Repo Git** | Registers editable package Git repositories directly with your editor's built-in Source Control (`openRepository`) instead of duplicating `.code-workspace` folders—surfacing branch, ahead/behind, package-scoped dirty counts, and package Git actions right on each package node. | **[Multi-Repo Git →](./guides/multi-repo-git.md)** |
| **Unity Scaffolding & Package Wizard** | Right-click any folder in `Assets/` or an editable package (`New Unity`) to generate **Runtime, Editor, EditMode Test, and PlayMode Test `.asmdef` assemblies** (with sibling & TestRunner references pre-wired), **`.asmref` files**, **brand-new UPM packages**, and **20 `.asmdef`-relative namespace-aware C#, Shader, and UI Toolkit templates**. | **[Scaffolding & Templates →](./guides/scaffolding-and-templates.md)** |
| **First-Class `.asmdef` Intelligence** | Clickable inline GUID inlay hints (`"GUID:..." → Unity.InputSystem`), `Cmd+Click` Go-to-Definition and rich hover cards across `.asmdef`, `.asmref`, and `package.json`, `+ Add / Manage Assembly References` CodeLens picker, Name ↔ GUID converters, JSON schemas, and cross-package `package.json` dependency Quick Fixes. | **[`.asmdef` & GUID Intelligence →](./guides/asmdef-intelligence.md)** |
| **Live Unity Bridge, Console & Test Runner** | Authenticated loopback IPC triggers background `AssetDatabase.Refresh()` and `.csproj` regeneration without `Cmd+Tab`, drives **Play / Pause / Step** from the status bar, streams logs to an interactive **Unity Console** panel with clickable stack traces, highlights assets in Unity, and runs/debugs **EditMode & PlayMode NUnit tests** from C# gutter icons and the Testing sidebar. | **[Live Bridge, Console & Tests →](./guides/live-bridge-console-and-tests.md)** |
| **YAML Asset Usages & Unity C# Intelligence** | Background `worker_threads` YAML indexing surfaces **Scene, Prefab & `UnityEvent` usage CodeLenses** (click to highlight GameObjects in Unity's Hierarchy), safe **`[FormerlySerializedAs]`** field renaming, a 60+ **Unity Event Function Generator**, `TagManager` / `EditorBuildSettings` / `InputManager` / Coroutine magic-string completions, version-matched **Unity Docs** links, and one-click **`Microsoft.Unity.Analyzers`** Roslyn integration. | **[YAML Usages & C# Intelligence →](./guides/yaml-usages-and-csharp-intelligence.md)** |
| **Zero-Config AI Agents, MCP & Unity CLI** | Syncs a self-contained **`monocle-unity` MCP server** (`Library/Monocle/mcp/monocle-mcp.js`, 14 tools, Unity 2021.3–6), generates `Library/Monocle/agent-context.md`, wires `.agents/plugins/monocle-unity/`, `.mcp.json`, `.cursor/mcp.json`, and `.vscode/mcp.json`, harvests UPM package `Skills~` into `.agents/skills/`, and wires official **`unity` CLI** + **`com.unity.pipeline`** with **Safe Mode** `CS####` compiler diagnostics. | **[AI Agents, MCP & Unity CLI →](./guides/ai-agents-mcp-and-unity-cli.md)** |
| **Unity Style Guides & Rigor Verification** | One-click `unity-modern` / `minimal` presets or zero-touch studio UPM `MonocleStyle~` packs projecting non-destructively into `.editorconfig`, `AGENTS.md`, `CLAUDE.md` (`@AGENTS.md`), `.cursor/rules/*.mdc`, Windsurf, and Copilot; scopes Roslyn `<Analyzer>` & `<EditorConfigFiles>` strictly to editable `.csproj` assemblies; and exports `.monocle/topology.json` for unified `.meta` / `rootNamespace` / Roslyn / [Rigor](https://moritz-wundke.github.io/rigor/) (`unity_verify_style`) checks. | **[Style Guides & Verification →](./guides/style-guides-and-verification.md)** |
| **Multi-IDE Router (RSCode, Zed & Plugins)** | Automatically follows Unity's **External Script Editor** setting across **VS Code forks**, full-parity **RSCode** (Open VSX), native/headless **Zed** (`.zed/`, Roslyn, MCP `context_servers`, Zed Tasks & multi-root CLI worktrees), non-destructive **Dormant Mode** on Rider/VS, and extensible `TypeCache` **`IMonocleIdeBackend` plugin assemblies**. | **[Multi-IDE & Plugins →](./guides/multi-ide-and-plugins.md)** |

---

## Where to Go Next

1. **[Installation](./installation.md)** — Add `com.moritzwundke.monocle` to Unity, install the companion extension into your IDE, and enable `Microsoft.Unity.Analyzers`.
2. **[Getting Started](./getting-started.md)** — Understand `.code-workspace` sync, `.slnx` / `.sln` C# configuration, `F5` Unity debugging, and tour every workflow.
3. **[Usage Guides](./guides/upm-and-unity-explorer.md)** — Visual step-by-step guides with screenshots for every Monocle feature.
4. **[API, Settings & Commands Reference](./api-reference.md)** — Exhaustive reference for `ProjectSettings/Monocle.json`, Unity menus, C# APIs, MCP tools, UPM index v2 & NDJSON IPC bridge schemas, diagnostics, and all IDE settings/commands.
5. **[Changelog](./changelog.mdx)** — Full release history from `v0.0.1` to `v0.7.0`.
