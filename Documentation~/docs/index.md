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

1. **Unity Editor Package (`com.moritzwundke.monocle`):** Automatically follows Unity's **External Script Editor** setting—keeping your `.code-workspace`, `.zed/*` + `UPM Packages` worktree hub, or custom IDE configs (such as `.nvim.lua`), UPM & `.asmdef` index, C# Style Guides, Roslyn analyzers, AI agent context, MCP configs, and harvested UPM `Skills~` in sync while hosting a local Live Bridge when Unity is open.
2. **Companion IDE Integrations, Unity LSP & Built-in MCP Server (`monocle-vscode`, `ZedExtension~` / `monocle-lsp.js` + `monocle-mcp.js`):** Delivers the full **UPM & Unity Explorer**, workspace-wide `.meta` protection, `.asmdef` GUID & Scene/Prefab YAML intelligence, and live **Play Mode / Console / Test Runner** across VSIX-compatible editors (**VS Code, RSCode, Antigravity, Cursor, Windsurf, GrokCode, VSCodium**) and **Zed**—while its zero-dependency **MCP server & CLI** also power **Neovim** and AI coding agents.

:::tip New to Monocle?
Start with **[Installation](./installation.md)**, check **[Supported IDEs & Setup](./supported-ides.mdx)** for the full feature matrix and per-IDE setup, walk through **[Getting Started](./getting-started.md)**, or jump straight into your editor's feature tree: **[VS Code & VSIX Guides →](/docs/guides/vscode)** · **[Zed Guides →](/docs/guides/zed)**.
:::

---

## How Monocle Works

Monocle is built around four simple blocks—keeping your project readable offline on disk while connecting live whenever the Unity Editor is open:

```mermaid
flowchart LR
  UNITY["Unity Editor"]
  WORKSPACE["Synced Workspace & Rules"]
  IDE["Your IDE (VSIX, Zed or Custom)"]
  AGENTS["AI Coding Agents"]

  UNITY -->|"Auto-syncs"| WORKSPACE
  WORKSPACE -->|"Offline project vision"| IDE
  WORKSPACE -->|"Context, rules & skills"| AGENTS
  UNITY <-->|"Live Editor Bridge"| IDE
  UNITY <-->|"Live MCP Tools"| AGENTS
```

- **Unity Editor (`com.moritzwundke.monocle`):** Watches your UPM packages, `.asmdef` assemblies, C# solution, and selected External Script Editor, keeps disk configs updated automatically, and runs a local loopback bridge while Unity is open.
- **Synced Workspace & Rules (Offline-Ready on Disk):** Maintains `<Project>.code-workspace` or `.zed/*` (plus `.nvim.lua` when using the Neovim sample), your UPM & assembly map, C# `.editorconfig` / agent rules, and harvested skills—so your editor and AI agents understand the whole project even before Unity opens.
- **Your IDE (`monocle-vscode`, Native Zed + `monocle-unity-lsp`, or Custom Plugin):** Surfaces UPM package vision, `.meta` guardrails, multi-repo Git, `.asmdef` & YAML intelligence, and live Play Mode, Unity Console, and Test Runner workflows natively in **VS Code / VSIX editors**, **Zed**, and custom IDEs.
- **AI Coding Agents (`monocle-unity` MCP):** Connects AI assistants directly to your project topology, style rules, UPM `Skills~`, and 14 live or offline Unity MCP tools.

---

## Core Capabilities & Per-IDE Usage Guides

Every supported feature is documented per IDE under **[VS Code & VSIX Editors](/docs/guides/vscode)** and **[Zed](/docs/guides/zed)**:

| Capability | What Monocle Does | Per-IDE Guides |
| :--- | :--- | :--- |
| **Supported IDEs & Multi-IDE Router** | Automatically routes from Unity's **External Script Editor** across **VS Code & forks** (`Antigravity`, `Cursor`, `Windsurf`, `GrokCode`, `VSCodium`), full-parity **RSCode** (Open VSX), native **Zed** (`.zed/`, `UPM Packages` hub, Roslyn, `monocle-unity-lsp`, MCP & Tasks), an importable **Neovim** sample, non-destructive **Dormant Mode**, and custom `IMonocleIdeBackend` plugins. | **[Supported IDEs →](./supported-ides.mdx)**<br/>**[Custom Plugins →](./guides/multi-ide-and-plugins.md)** |
| **UPM Packages, Explorer & `.meta` Protection** | Browse every `Local`, `Embedded`, `Registry`, `Git`, `LocalTarball`, and `BuiltIn` package via the **UPM / Unity Explorer** tree (VSIX) or multi-root **`UPM Packages` worktree hub** (Zed), hide `.meta` noise, and keep companion `.meta` files synced on file/folder moves. | **[VS Code & VSIX →](./guides/vscode/upm-and-unity-explorer.md)**<br/>**[Zed →](./guides/zed/upm-and-unity-explorer.md)** |
| **Read-Only Guardrails, Live OpenUPM Search & Lifecycle** | Locks `Library/PackageCache` and `BuiltInPackages` via `files.readonlyInclude` (VSIX) and `read_only_files` (Zed), with live **Unity Registry & OpenUPM** search (auto-wiring `package.openupm.com` `scopedRegistries`), **Embed / Un-Embed**, **Add / Remove Dependencies**, and **`Samples~` Import**. | **[VS Code & VSIX →](./guides/vscode/package-lifecycle-and-samples.md)**<br/>**[Zed →](./guides/zed/package-lifecycle-and-samples.md)** |
| **Multi-Repo Git Integration** | Connects external `Local` (`file:`) package repositories and parent monorepos without duplicate workspace folders—via headless `vscode.git` registration & package-scoped actions in VSIX editors, or native per-worktree Git Panel contexts in Zed. | **[VS Code & VSIX →](./guides/vscode/multi-repo-git.md)**<br/>**[Zed →](./guides/zed/multi-repo-git.md)** |
| **Unity Scaffolding, Snippets & Templates** | Scaffold Runtime, Editor, EditMode Test, and PlayMode Test `.asmdef` assemblies, `.asmref` links, UPM packages, and namespace-aware C#/Shader/UI Toolkit templates (`New Unity` menus & 4-Step Package Wizard in VSIX; companion C#/`.asmdef` snippets & Agent Panel MCP scaffolding in Zed). | **[VS Code & VSIX →](./guides/vscode/scaffolding-and-templates.md)**<br/>**[Zed →](./guides/zed/scaffolding-and-templates.md)** |
| **First-Class `.asmdef` & GUID Intelligence** | Pre-wired JSON schemas (`*.asmdef`, `*.asmref`, `package.json`, `monocle.style.json`, `Monocle.json`), inline GUID inlay hints (`→ Unity.InputSystem` / `/* Unity.InputSystem */`), reference autocomplete, hover cards, Name ↔ GUID converters, and 7-rule assembly/cross-package diagnostics. | **[VS Code & VSIX →](./guides/vscode/asmdef-intelligence.md)**<br/>**[Zed →](./guides/zed/asmdef-intelligence.md)** |
| **Live Unity Bridge, Console, Tests & Debugging** | Authenticated loopback IPC triggers background `AssetDatabase.Refresh()` and `.csproj` updates without `Cmd+Tab`, controls **Play / Pause / Step**, streams or queries **Unity Console** logs with clickable UPM stack traces, runs **EditMode & PlayMode NUnit tests**, and attaches `vstuc` / DotRush / Zed `unity` DAP debuggers. | **[VS Code & VSIX →](./guides/vscode/live-bridge-console-and-tests.md)**<br/>**[Zed →](./guides/zed/live-bridge-console-and-tests.md)** |
| **YAML Asset Usages, Roslyn & Unity C# Intelligence** | Background `worker_threads` YAML indexing surfaces **Scene, Prefab & `UnityEvent` usages** with one-click Hierarchy GameObject highlighting in Unity, safe **`[FormerlySerializedAs]`** field renames, Unity event function generation, `TagManager` / `EditorBuildSettings` / `InputManager` magic-string completions, version-matched **Unity Docs** links, and Unity-faithful **`Microsoft.Unity.Analyzers`** Roslyn integration. | **[VS Code & VSIX →](./guides/vscode/yaml-usages-and-csharp-intelligence.md)**<br/>**[Zed →](./guides/zed/yaml-usages-and-csharp-intelligence.md)** |
| **Zero-Config AI Agents, MCP & Unity CLI** | Syncs a self-contained **`monocle-unity` MCP server** (`Library/Monocle/mcp/monocle-mcp.js`, 14 tools, Unity 2021.3–6), generates `Library/Monocle/agent-context.md`, wires `.zed/settings.json` (`context_servers`), `.agents/plugins/monocle-unity/`, `.mcp.json`, `.cursor/mcp.json`, and `.vscode/mcp.json`, harvests UPM `Skills~`, and diagnoses **Safe Mode** `CS####` errors. | **[VS Code & VSIX →](./guides/vscode/ai-agents-mcp-and-unity-cli.md)**<br/>**[Zed →](./guides/zed/ai-agents-mcp-and-unity-cli.md)** |
| **Unity Style Guides & Rigor Verification** | One-click `unity-modern` / `minimal` presets or zero-touch UPM `MonocleStyle~` packs projecting non-destructively into `.editorconfig`, `AGENTS.md`, `CLAUDE.md`, `.cursor/rules/*.mdc`, Windsurf, and Copilot; scopes Roslyn `<Analyzer>` strictly to editable `.csproj` assemblies; and exports `.monocle/topology.json` for unified [Rigor](https://moritz-wundke.github.io/rigor/) (`unity_verify_style`) checks. | **[VS Code & VSIX →](./guides/vscode/style-guides-and-verification.md)**<br/>**[Zed →](./guides/zed/style-guides-and-verification.md)** |

---

## Where to Go Next

1. **[Installation](./installation.md)** — Add `com.moritzwundke.monocle` to Unity, set up your companion VSIX or Zed extension, and enable `Microsoft.Unity.Analyzers`.
2. **[Supported IDEs, Feature Matrix & Setup](./supported-ides.mdx)** — Compare capabilities and follow step-by-step setup guides for VS Code, RSCode, Antigravity, Cursor, Windsurf, GrokCode, VSCodium, Zed, and the Neovim sample.
3. **[Getting Started](./getting-started.md)** — Understand `.code-workspace` & `.zed/` sync, `.slnx` / `.sln` C# configuration, `F5` Unity debugging, and tour every workflow.
4. **[Usage Guides by IDE](/docs/guides)** — Dive into dedicated feature guides for **[VS Code & VSIX Editors](/docs/guides/vscode)**, **[Zed](/docs/guides/zed)**, and **[Custom IDE Plugins (`IMonocleIdeBackend`)](./guides/multi-ide-and-plugins.md)**.
5. **[API, Settings & Commands Reference](./api-reference.md)** — Exhaustive reference for `ProjectSettings/Monocle.json`, Unity menus, C# & `IMonocleIdeBackend` APIs, MCP tools, schemas, diagnostics, and all IDE settings/commands.
6. **[Changelog](./changelog.mdx)** — Full release history from `v0.0.1` to `v0.8.0`.
