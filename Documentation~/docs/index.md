---
id: index
slug: /
title: Overview
sidebar_label: Overview
sidebar_position: 1
---

# Monocle (`com.moritzwundke.monocle`)

Unity workspace, package, language, and AI agent integration for **VS Code**, **RSCode**, **Antigravity**, **Cursor**, **Windsurf**, **GrokCode**, **VSCodium**, **Zed**, **Neovim**, and custom IDEs.

Modular Unity projects spread code and assets across `Assets/`, embedded `Packages/`, external `file:` repositories, and `Library/PackageCache/`. Standard text editors miss external UPM folders, expose cached packages to accidental edits, show raw hex GUIDs in `.asmdef` files, drop `.meta` files on renames, and require switching back to Unity to refresh assets, inspect Console logs, or run NUnit tests.

![Monocle IDE integration showing UPM Packages, Scene/Prefab YAML CodeLenses, Unity Console, and Play Mode status bar](/img/screenshots/workspace-overview.png)

Monocle connects Unity and your editor through two components:

1. **Unity Editor Package (`com.moritzwundke.monocle`):** Watches Unity's **External Script Editor** setting, syncs `.code-workspace`, `.zed/*`, or custom IDE configs, exports the UPM and `.asmdef` index, manages C# Style Guides and Roslyn analyzers, configures MCP servers and UPM `Skills~`, and runs a local loopback bridge while Unity is open.
2. **Companion IDE Extensions & Servers (`monocle-vscode`, `ZedExtension~` / `monocle-lsp.js`, `monocle-mcp.js`):** Provide the UPM & Unity Explorer, `.meta` rename/delete sync, `.asmdef` and YAML asset intelligence, Copy-on-Write Git worktree workflows, live Play Mode / Console / Test Runner controls, and a standalone 14-tool Node.js MCP server and CLI.

:::tip Quick Links
Start with **[Installation](./installation.md)**, check **[Supported IDEs & Setup](./supported-ides.mdx)** for your editor, read **[Getting Started](./getting-started.md)**, or jump to the per-editor guides: **[VS Code & VSIX Guides →](/docs/guides/vscode)** · **[Zed Guides →](/docs/guides/zed)**.
:::

---

## Architecture

Monocle writes project metadata to disk so your IDE and AI agents work offline before Unity opens, and upgrades to live RPC commands whenever the Unity Editor is running:

```mermaid
flowchart LR
  UNITY["Unity Editor"]
  WORKSPACE["Synced Workspace & Rules"]
  IDE["Your IDE (VSIX, Zed or Custom)"]
  AGENTS["AI Coding Agents"]

  UNITY -->|"Auto-syncs"| WORKSPACE
  WORKSPACE -->|"Offline project index"| IDE
  WORKSPACE -->|"Context, rules & skills"| AGENTS
  UNITY <-->|"Live Editor Bridge"| IDE
  UNITY <-->|"Live MCP Tools"| AGENTS
```

- **Unity Editor (`com.moritzwundke.monocle`):** Tracks UPM packages, `.asmdef` assemblies, generated `.csproj`/`.slnx` files, and External Tools changes, and hosts `MonocleBridgeServer` on `127.0.0.1` (`Library/Monocle/bridge.json`).
- **Synced Workspace & Rules:** Maintains `<Project>.code-workspace` or `.zed/*` (or `.nvim.lua`), `Library/Monocle/upm-packages.json`, `.editorconfig` / agent rules, `.monocle/topology.json`, and `.agents/skills/`.
- **Your IDE:** Surfaces UPM browsing, `.meta` sync, multi-repo Git, Copy-on-Write worktree commands, `.asmdef` & YAML tooling, and live Play Mode, Console, and Test Runner controls.
- **AI Coding Agents (`monocle-unity` MCP):** Reads the project topology, style rules, and UPM `Skills~`, and calls 14 Unity MCP tools over stdio or CLI.

---

## Capabilities & Guides

| Capability | Summary | Guides |
| :--- | :--- | :--- |
| **Supported IDEs & Plugins** | Routes from Unity's External Script Editor across VS Code forks, RSCode (Open VSX), Zed, an importable Neovim sample, Dormant Mode (Rider / Visual Studio), and custom `IMonocleIdeBackend` plugins. | **[Supported IDEs →](./supported-ides.mdx)**<br/>**[Custom Plugins →](./guides/multi-ide-and-plugins.md)** |
| **UPM Explorer & `.meta` Sync** | Browse `Local`, `Embedded`, `Registry`, `Git`, `LocalTarball`, and `BuiltIn` packages via the UPM / Unity Explorer view (VSIX) or `UPM Packages` worktree hub (Zed), hide `.meta` clutter, and move `.meta` files automatically on renames. | **[VS Code & VSIX →](./guides/vscode/upm-and-unity-explorer.md)**<br/>**[Zed →](./guides/zed/upm-and-unity-explorer.md)** |
| **Package Lifecycle & Read-Only Locks** | Lock `Library/PackageCache` and `BuiltInPackages` via `files.readonlyInclude` / `read_only_files`, search Unity Registry and OpenUPM, add or remove dependencies, embed or un-embed packages, and import `Samples~`. | **[VS Code & VSIX →](./guides/vscode/package-lifecycle-and-samples.md)**<br/>**[Zed →](./guides/zed/package-lifecycle-and-samples.md)** |
| **Multi-Repo Git & CoW Worktrees** | Mount external `file:` package Git repositories without duplicate workspace folders, and orchestrate parallel [`unity-worktree-cow`](https://github.com/Unity-Technologies/unity-worktree-cow) (`uwt`) worktrees with per-worktree IPC isolation and shared package write-locks. | **[VS Code & VSIX →](./guides/vscode/multi-repo-git.md)**<br/>**[Zed →](./guides/zed/multi-repo-git.md)** |
| **Scaffolding, Snippets & Templates** | Create Runtime, Editor, and Test `.asmdef` files, `.asmref` links, UPM packages, and namespace-aware C#/Shader/UI Toolkit files (`New Unity` menus & Wizard in VSIX; C#/`.asmdef` snippets & MCP scaffolding in Zed). | **[VS Code & VSIX →](./guides/vscode/scaffolding-and-templates.md)**<br/>**[Zed →](./guides/zed/scaffolding-and-templates.md)** |
| **`.asmdef` & JSON Schemas** | Bundled JSON schemas (`*.asmdef`, `*.asmref`, `package.json`, `monocle.style.json`, `Monocle.json`), inline GUID inlay hints, autocomplete, hover cards, Name/GUID converters, and 7-rule diagnostics. | **[VS Code & VSIX →](./guides/vscode/asmdef-intelligence.md)**<br/>**[Zed →](./guides/zed/asmdef-intelligence.md)** |
| **Live Bridge, Console, Tests & Debugging** | Loopback IPC triggers background `AssetDatabase.Refresh()` and `.csproj` updates, controls Play / Pause / Step, streams Console logs with clickable stack traces, runs EditMode & PlayMode NUnit tests, and configures Unity debuggers. | **[VS Code & VSIX →](./guides/vscode/live-bridge-console-and-tests.md)**<br/>**[Zed →](./guides/zed/live-bridge-console-and-tests.md)** |
| **YAML Usages, Roslyn & C# Tools** | Background YAML indexing shows Scene, Prefab, and `UnityEvent` usages with click-to-highlight in Unity, `[FormerlySerializedAs]` field renames, Unity event generators, `ProjectSettings` string completions, Unity Docs links, and `Microsoft.Unity.Analyzers`. | **[VS Code & VSIX →](./guides/vscode/yaml-usages-and-csharp-intelligence.md)**<br/>**[Zed →](./guides/zed/yaml-usages-and-csharp-intelligence.md)** |
| **AI Agents, MCP & Unity CLI** | Syncs `Library/Monocle/mcp/monocle-mcp.js` (14 tools, Unity 2021.3–6), `Library/Monocle/agent-context.md`, workspace MCP configs, and harvested UPM `Skills~`, and integrates `unity` CLI + Safe Mode `CS####` diagnostics. | **[VS Code & VSIX →](./guides/vscode/ai-agents-mcp-and-unity-cli.md)**<br/>**[Zed →](./guides/zed/ai-agents-mcp-and-unity-cli.md)** |
| **Style Guides & Rigor Verification** | Compiles `unity-modern` / `minimal` presets and UPM `MonocleStyle~` packs into `.editorconfig`, `AGENTS.md`, `CLAUDE.md`, Cursor, Windsurf, and Copilot rules, scopes Roslyn analyzers to editable `.csproj` files, and runs `MONOCLE001`–`MONOCLE005` + [Rigor](https://moritz-wundke.github.io/rigor/) checks. | **[VS Code & VSIX →](./guides/vscode/style-guides-and-verification.md)**<br/>**[Zed →](./guides/zed/style-guides-and-verification.md)** |

---

## Next Steps

1. **[Installation](./installation.md)** — Install the UPM package, companion IDE extension, and `Microsoft.Unity.Analyzers`.
2. **[Supported IDEs & Setup](./supported-ides.mdx)** — Feature matrix and setup instructions for each supported editor.
3. **[Getting Started](./getting-started.md)** — Workspace sync, multi-root mounting, debugging, and C# troubleshooting.
4. **[Usage Guides](/docs/guides)** — Detailed guides for **[VS Code & VSIX Editors](/docs/guides/vscode)**, **[Zed](/docs/guides/zed)**, and **[Custom IDE Plugins](./guides/multi-ide-and-plugins.md)**.
5. **[API, Settings & Commands Reference](./api-reference.md)** — Reference for `ProjectSettings/Monocle.json`, Unity menus, C# APIs, MCP tools, diagnostics, and schemas.
6. **[Changelog](./changelog.mdx)** — Release history.
