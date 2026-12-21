---
id: index
slug: /
title: Overview
sidebar_label: Overview
sidebar_position: 1
---

# Monocle (`com.moritzwundke.monocle`)

**Super-powered Unity integration for modern code editors. Gives you complete vision over your Unity project.**

When developing modular Unity projects in modern code editors (**Visual Studio Code, RSCode, Antigravity, GrokCode, Cursor, Windsurf, VSCodium**, **Zed**, **Neovim**, or custom IDEs), large parts of your project quickly become invisible or require constant `Cmd+Tab` context-switching back to Unity: external `file:` packages live outside the project root, cached `Library/PackageCache` packages are hidden from search or accidentally edited in-place, `.asmdef` GUID references are opaque hex strings, `.meta` files drift when moving assets, Unity logs & NUnit tests stay trapped inside the Editor, AI agents lack UPM & GUID guardrails, and Rider-level C# / YAML scene intelligence is missing in lightweight or AI-first editors.

![Monocle full IDE integration showing UPM Packages, Scene/Prefab YAML CodeLenses, Unity Console, and Play Mode status bar](/img/screenshots/workspace-overview.png)

**Monocle** closes that entire gap with two lightweight, zero-dependency companion pieces:

1. **Unity Editor Package (`com.moritzwundke.monocle`):** Automatically follows Unity's **External Script Editor** setting—keeping your `.code-workspace`, `.zed/*`, or custom IDE configs (such as `.nvim.lua`), UPM & `.asmdef` index, C# Style Guides, Roslyn analyzers, AI agent context, MCP configs, and harvested UPM `Skills~` in sync while hosting a local Live Bridge when Unity is open.
2. **Companion IDE Extension & Built-in MCP Server (`monocle-vscode` + `monocle-mcp.js`):** Runs in any VSIX-compatible editor (**VS Code, RSCode, Antigravity, Cursor, Windsurf, GrokCode, VSCodium**) to provide the **UPM & Unity Explorer**, workspace-wide `.meta` protection, `.asmdef` GUID & Scene/Prefab YAML intelligence, and live **Play Mode / Console / Test Runner**—while its zero-dependency **MCP server & CLI** also power **Zed**, **Neovim**, and AI coding agents.

:::tip New to Monocle?
Start with **[Installation](./installation.md)**, check **[Supported IDEs & Setup](./supported-ides.mdx)** for the full feature matrix and per-IDE setup (VS Code, RSCode, Antigravity, Cursor, Windsurf, GrokCode, VSCodium, Zed, and Neovim), and walk through **[Getting Started](./getting-started.md)**.
:::

---

## How Monocle Works

Monocle is built around four simple blocks—keeping your project readable offline on disk while connecting live whenever the Unity Editor is open:

```mermaid
flowchart LR
  UNITY["Unity Editor"]
  WORKSPACE["Synced Workspace & Rules"]
  IDE["Your IDE"]
  AGENTS["AI Coding Agents"]

  UNITY -->|"Auto-syncs"| WORKSPACE
  WORKSPACE -->|"Offline project vision"| IDE
  WORKSPACE -->|"Context, rules & skills"| AGENTS
  UNITY <-->|"Live Editor Bridge"| IDE
  UNITY <-->|"Live MCP Tools"| AGENTS
```

- **Unity Editor (`com.moritzwundke.monocle`):** Watches your UPM packages, `.asmdef` assemblies, C# solution, and selected External Script Editor, keeps disk configs updated automatically, and runs a local loopback bridge while Unity is open.
- **Synced Workspace & Rules (Offline-Ready on Disk):** Maintains `<Project>.code-workspace` (or `.zed/*` / `.nvim.lua`), your UPM & assembly map, C# `.editorconfig` / agent rules, and harvested skills—so your editor and AI agents understand the whole project even before Unity opens.
- **Your IDE (`monocle-vscode`, Native Zed or Custom Plugin):** Surfaces full UPM & Unity Explorer, `.meta` guardrails, multi-repo Git, `.asmdef` & YAML CodeLenses, and live Play Mode, Unity Console, and Test Runner workflows in VSIX editors & **RSCode**—or native worktrees, Roslyn LSP, and one-key Unity tasks in **Zed** and **Neovim**.
- **AI Coding Agents (`monocle-unity` MCP):** Connects AI assistants directly to your project topology, style rules, UPM `Skills~`, and 14 live or offline Unity MCP tools.

---

## Core Capabilities & Visual Usage Guides

| Capability | What Monocle Does | Usage Guide |
| :--- | :--- | :--- |
| **Supported IDEs & Multi-IDE Router** | Automatically routes from Unity's **External Script Editor** across **VS Code & forks** (`Antigravity`, `Cursor`, `Windsurf`, `GrokCode`, `VSCodium`), full-parity **RSCode** (Open VSX), native **Zed** (`.zed/`, Roslyn, MCP & Tasks), an importable **Neovim** sample (`Samples~/NeovimIdePlugin`), non-destructive **Dormant Mode** on Rider/VS, and custom IDE plugins. | **[Supported IDEs & Matrix →](./supported-ides.mdx)** |
| **UPM Packages & Unity Explorer** | Browse every `Local`, `Embedded`, `Registry`, `Git`, `LocalTarball`, and `BuiltIn` package (plus **Implicit Packages** and **Modules**), or toggle **Unity Explorer Mode** (`Assets/` + `Packages` + `ProjectSettings/`) with `.asmdef` / `.asmref` boundary badges, expandable **Dependencies**, and scoped **Find in Package...**. | **[UPM, Unity Explorer & `.meta` →](./guides/upm-and-unity-explorer.md)** |
| **Workspace-Wide `.meta` Guardian** | Hooks `onWillRenameFiles` and `onWillDeleteFiles` across `Assets/` and all editable packages so renames, folder moves, drag-and-drop, refactorings, and AI edits automatically move or delete companion `.meta` files—plus an **Orphaned `.meta` Auditor**. | **[`.meta` File Guardian →](./guides/upm-and-unity-explorer.md#workspace-wide-meta-file-guardian--orphan-auditor)** |
| **Read-Only Guardrails, Live OpenUPM Search & Lifecycle** | Locks `Library/PackageCache` and `BuiltInPackages` tabs via `files.readonlyInclude`, and gives you live **Search Unity Registry & OpenUPM** (with automatic `package.openupm.com` `scopedRegistries`), one-click **Embed Copy into `Packages/`**, **Un-Embed Package**, **Add / Remove UPM Dependencies**, and **Import Sample from `Samples~`**. | **[Package Lifecycle & `Samples~` →](./guides/package-lifecycle-and-samples.md)** |
| **Headless Multi-Repo Git** | Registers editable package Git repositories directly with your editor's built-in Source Control (`openRepository`) instead of duplicating `.code-workspace` folders—surfacing branch, ahead/behind, package-scoped dirty counts, and package Git actions right on each package node. | **[Multi-Repo Git →](./guides/multi-repo-git.md)** |
| **Unity Scaffolding & Package Wizard** | Right-click any folder in `Assets/` or an editable package (`New Unity`) to generate **Runtime, Editor, EditMode Test, and PlayMode Test `.asmdef` assemblies** (with sibling & TestRunner references pre-wired), **`.asmref` files**, **brand-new UPM packages**, and **20 `.asmdef`-relative namespace-aware C#, Shader, and UI Toolkit templates**. | **[Scaffolding & Templates →](./guides/scaffolding-and-templates.md)** |
| **First-Class `.asmdef` Intelligence** | Clickable inline GUID inlay hints (`"GUID:..." → Unity.InputSystem`), `Cmd+Click` Go-to-Definition and rich hover cards across `.asmdef`, `.asmref`, and `package.json`, `+ Add / Manage Assembly References` CodeLens picker, Name ↔ GUID converters, JSON schemas, and cross-package `package.json` dependency Quick Fixes. | **[`.asmdef` & GUID Intelligence →](./guides/asmdef-intelligence.md)** |
| **Live Unity Bridge, Console & Test Runner** | Authenticated loopback IPC triggers background `AssetDatabase.Refresh()` and `.csproj` regeneration without `Cmd+Tab`, drives **Play / Pause / Step** from the status bar, streams logs to an interactive **Unity Console** panel with clickable stack traces, highlights assets in Unity, and runs/debugs **EditMode & PlayMode NUnit tests** from C# gutter icons and the Testing sidebar. | **[Live Bridge, Console & Tests →](./guides/live-bridge-console-and-tests.md)** |
| **YAML Asset Usages & Unity C# Intelligence** | Background `worker_threads` YAML indexing surfaces **Scene, Prefab & `UnityEvent` usage CodeLenses** (click to highlight GameObjects in Unity's Hierarchy), safe **`[FormerlySerializedAs]`** field renaming, a 60+ **Unity Event Function Generator**, `TagManager` / `EditorBuildSettings` / `InputManager` / Coroutine magic-string completions, version-matched **Unity Docs** links, and one-click **`Microsoft.Unity.Analyzers`** Roslyn integration. | **[YAML Usages & C# Intelligence →](./guides/yaml-usages-and-csharp-intelligence.md)** |
| **Zero-Config AI Agents, MCP & Unity CLI** | Syncs a self-contained **`monocle-unity` MCP server** (`Library/Monocle/mcp/monocle-mcp.js`, 14 tools, Unity 2021.3–6), generates `Library/Monocle/agent-context.md`, wires `.agents/plugins/monocle-unity/`, `.mcp.json`, `.cursor/mcp.json`, `.vscode/mcp.json`, and `.zed/settings.json`, harvests UPM package `Skills~` into `.agents/skills/`, and wires official **`unity` CLI** + **`com.unity.pipeline`** with **Safe Mode** `CS####` compiler diagnostics. | **[AI Agents, MCP & Unity CLI →](./guides/ai-agents-mcp-and-unity-cli.md)** |
| **Unity Style Guides & Rigor Verification** | One-click `unity-modern` / `minimal` presets or zero-touch studio UPM `MonocleStyle~` packs projecting non-destructively into `.editorconfig`, `AGENTS.md`, `CLAUDE.md` (`@AGENTS.md`), `.cursor/rules/*.mdc`, Windsurf, and Copilot; scopes Roslyn `<Analyzer>` & `<EditorConfigFiles>` strictly to editable `.csproj` assemblies; and exports `.monocle/topology.json` for unified `.meta` / `rootNamespace` / Roslyn / [Rigor](https://moritz-wundke.github.io/rigor/) (`unity_verify_style`) checks. | **[Style Guides & Verification →](./guides/style-guides-and-verification.md)** |

---

## Where to Go Next

1. **[Installation](./installation.md)** — Add `com.moritzwundke.monocle` to Unity, install the companion extension, and enable `Microsoft.Unity.Analyzers`.
2. **[Supported IDEs, Feature Matrix & Setup](./supported-ides.mdx)** — Compare capabilities and follow step-by-step setup guides for VS Code, RSCode, Antigravity, Cursor, Windsurf, GrokCode, VSCodium, Zed, and the Neovim sample.
3. **[Getting Started](./getting-started.md)** — Understand `.code-workspace` & `.zed/` sync, `.slnx` / `.sln` C# configuration, `F5` Unity debugging, and tour every workflow.
4. **[Usage Guides](./guides/upm-and-unity-explorer.md)** — Visual step-by-step guides with screenshots for every Monocle feature (including **[Custom IDE Plugins (`IMonocleIdeBackend`)](./guides/multi-ide-and-plugins.md)**).
5. **[API, Settings & Commands Reference](./api-reference.md)** — Exhaustive reference for `ProjectSettings/Monocle.json`, Unity menus, C# & `IMonocleIdeBackend` APIs, MCP tools, schemas, diagnostics, and all IDE settings/commands.
6. **[Changelog](./changelog.mdx)** — Full release history from `v0.0.1` to `v0.7.0`.
