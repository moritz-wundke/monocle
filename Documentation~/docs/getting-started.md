---
id: getting-started
title: Getting Started
sidebar_label: Getting Started
sidebar_position: 4
---

# Getting Started

Once the Unity package and your IDE integration are set up (see **[Installation](./installation.md)** and **[Supported IDEs, Feature Matrix & Setup](./supported-ides.mdx)**), Monocle works automatically in the background across your editor and AI coding agents. This guide walks through workspace syncing across **VS Code / VSIX Editors** and **Zed**, C# solution & debugger attachment, and links to per-IDE guides for every feature.

![Synced Monocle workspace overview showing UPM Packages, C# CodeLenses, Unity Console, and status bar toolbar](/img/screenshots/workspace-overview.png)

---

## 1. Multi-IDE Sync Driven by Unity External Tools

Monocle automatically inspects Unity's **External Script Editor** (`Edit > Preferences > External Tools`) and routes workspace sync to the matching `IMonocleIdeBackend` module:

- **VS Code & Compatible Forks (`VsCodeCompatibleBackend`):** Non-destructively syncs `<ProjectName>.code-workspace` with multi-root `[UPM]` folders, read-only cache locks (`files.readonlyInclude`), headless Git repositories, and `vstuc` / Open VSX `unity` launch configurations.
- **RSCode (`RscodeBackend` — Full VSIX Parity):** Auto-discovers RSCode in Unity's External Tools dropdown via `MonocleExternalCodeEditor`, keeps SDK-style `.csproj` / `.slnx` generation active, installs `monocle-vscode.vsix` into RSCode's Bun extension host, keeps configs at workspace root, and targets Open VSX Unity debugging (`type: "unity"`) without requiring proprietary Microsoft C# Dev Kit.
- **Zed (`ZedIdeBackend` + One-Click Companion `monocle-unity` Extension & `monocle-lsp.js`):** Auto-discovers Zed (`Zed`, `Zed Preview`, `Zed Nightly`) in Unity's dropdown, keeps SDK-style `.csproj` / `.slnx` generation active and normalized for Zed's `roslyn` LSP, non-destructively syncs `.zed/settings.json` (`.meta` exclusions, `.asmdef`/`.asmref`/`Monocle.json` JSON schemas, `read_only_files` cache locks, Roslyn solution path, `monocle-unity-lsp` & `monocle-unity` MCP `context_servers`), `.zed/debug.json` (`unity` DAP attach), and `.zed/tasks.json` (13 `[Monocle]` tasks including cursor/script NUnit test runners & Play Mode controls), mounts your UPM packages in a multi-root **`UPM Packages`** Zed worktree hub, and installs the precompiled `monocle-unity` Wasm extension into Zed in one click from Unity (zero Rust/`rustup` required) for inline test Code Actions, `.asmdef` GUID inlay hints, YAML usages, `.meta` rename sync, and Unity snippets.
- **Unsupported Editors (`DormantIdeBackend`):** Switching to Rider, Visual Studio, Vim, or Unity's internal opener pauses Monocle background watchers and leaves existing `.code-workspace`, `.vscode/`, and `.zed/` files untouched on disk.

Across all supported IDEs, whenever Unity loads your project, resolves UPM packages, or regenerates C# project files, Monocle non-destructively maintains:

- **`<ProjectName>.code-workspace` or `.zed/*`** (depending on the active IDE backend) — safe to commit or keep local. Custom workspace folders, settings, tasks, and launch/debug configurations you add by hand are **preserved across syncs**.
- **`Library/Monocle/upm-packages.json` (schema v2)** — authoritative UPM dependency graph, enclosing Git repository topology, and `.asmdef` assembly/GUID index across `Assets/` and all UPM packages.
- **`Library/Monocle/bridge.json`** — live loopback IPC endpoint while Unity Editor is open.
- **`Library/Monocle/mcp/monocle-mcp.js` & `Library/Monocle/agent-context.md`** — zero-dependency `monocle-unity` MCP server (14 tools), AI Agent UPM & assembly context map, workspace MCP configs (`.zed/settings.json` `context_servers`, `.agents/plugins/monocle-unity/`, `.mcp.json`), and harvested `.agents/skills/` from UPM `Skills~/` folders.
- **Unity Style Guide, Multi-Agent Rules & `.monocle/topology.json`** *(when enabled or when a UPM `MonocleStyle~` pack is installed)* — non-destructive `.editorconfig`, `Library/Monocle/Style/Monocle.globalconfig`, `AGENTS.md`, `CLAUDE.md`, Cursor/Windsurf/Copilot adapters, editable-only Roslyn `.csproj` enforcement, and a machine-readable topology manifest for `unity_verify_style` and [Rigor](https://moritz-wundke.github.io/rigor/).

### Multi-Root UPM Mounting in Both VS Code/VSIX & Zed
- **In VS Code & VSIX Editors:** `monocle.autoSwitch` automatically upgrades single-folder Unity opens into `<ProjectName>.code-workspace` (or run **`Monocle: Switch to Unity .code-workspace`**), mounting `<ProjectName> (Unity)`, `[UPM] <Package>` (writable), and `[UPM] 🔒 <Package>` (read-only cached/built-in, locked via `files.readonlyInclude`) while pinning `dotnet.defaultSolution` to `<ProjectName>.slnx` / `.sln`.
- **In Zed:** Double-clicking scripts in Unity or running **Assets > Monocle > Open Workspace in IDE** opens `<ProjectName>`, every external writable `Local` (`file:`) package worktree, and a synced **`UPM Packages`** multi-root worktree hub (`[UPM] <Package>` and `[UPM] 🔒 <Package>`, locked via Zed's `read_only_files`) while pinning `roslyn` exclusively to `<ProjectName>.slnx` / `.sln`.

---

## 2. Debugging Unity & Troubleshooting C# Language Servers

### Attaching the Unity Debugger
When `injectUnityAttachLaunchConfig` is `true` in `ProjectSettings/Monocle.json`:

- **In VS Code & VSIX Editors (`<ProjectName>.code-workspace`):** Press **`F5`** (or click any gutter **Debug Test** icon) to attach via `"type": "vstuc"` (`visualstudiotoolsforunity.vstuc` in VS Code) or `"type": "unity"` (**DotRush** in RSCode, Antigravity, Cursor, Windsurf, GrokCode, and VSCodium).
- **In Zed (`.zed/debug.json`):** Install Zed's **Unity Debugger** DAP extension, run **`debugger: start`** (`F4` / `F5`), and pick **`Attach to Unity Editor`** (`"adapter": "unity"`) to hit breakpoints across `Assets/`, external `Local` worktrees, and cached UPM packages.

### Diagnosing Solution & Roslyn Health
If C# IntelliSense ever shows stale squiggles after switching branches or moving assemblies:

- **In Unity Editor:** Open **Edit > Project Settings > Monocle** to see live installation status and what needs to re-run, or click **Diagnose Solution & IDE Integration** (**Assets > Monocle > Diagnose Solution & IDE Integration**) to verify active IDE module status, `com.unity.ide.visualstudio`, Open VSX / C# Dev Kit / Zed `.zed/` & `roslyn` readiness, and confirm every `Local` and `Embedded` `.asmdef` is present in `.slnx` / `.sln`.
- **In VS Code & VSIX Editors:** Run **`Monocle: Reset C# Dev Kit & Roslyn Workspace Cache`** (`monocle.resetCSharpCache`) from the Command Palette.
- **In Zed:** Run **`zed: restart language server`** (`roslyn`) from Zed's Command Palette (`Option+Shift+P` / `Ctrl+Shift+P`), or open **`Run`** / **`task: spawn`** (`Option+Shift+R` / `Alt+Shift+T`) → **`[Monocle] Refresh & Compile Unity Editor`** to regenerate `.csproj` / `.slnx` files cleanly.

---

## 3. Feature Tour & Per-IDE Usage Guides

Every supported feature is documented specifically for **[VS Code & VSIX Editors](/docs/guides/vscode)** and **[Zed](/docs/guides/zed)**:

1. **UPM Packages, Project Explorer / Worktree Hub & `.meta` Protection** — **[VS Code & VSIX](./guides/vscode/upm-and-unity-explorer.md)** · **[Zed](./guides/zed/upm-and-unity-explorer.md)**
   - Browse direct, transitive, and built-in UPM packages (with **Unity Explorer Mode** & `.asmdef` badges in VSIX, or the multi-root **`UPM Packages` worktree hub** in Zed), hide `.meta` clutter, and keep companion `.meta` files synced on file/folder moves.
2. **Package Lifecycle, Read-Only Protection & `Samples~`** — **[VS Code & VSIX](./guides/vscode/package-lifecycle-and-samples.md)** · **[Zed](./guides/zed/package-lifecycle-and-samples.md)**
   - Protect cached packages via `files.readonlyInclude` / `read_only_files`, search **Unity Registry & OpenUPM** (auto-wiring `package.openupm.com` `scopedRegistries`), add Registry/Git/`file:` packages, **Embed** / **Un-Embed** copies, and import `Samples~` into `Assets/Samples/`.
3. **Multi-Repo Git Integration** — **[VS Code & VSIX](./guides/vscode/multi-repo-git.md)** · **[Zed](./guides/zed/multi-repo-git.md)**
   - Work across external `Local` package repositories and parent monorepos with zero duplicate folders—using headless `vscode.git` registration & package-scoped actions in VSIX editors or native per-worktree Git Panel contexts in Zed.
4. **Unity Scaffolding, Snippets & Templates** — **[VS Code & VSIX](./guides/vscode/scaffolding-and-templates.md)** · **[Zed](./guides/zed/scaffolding-and-templates.md)**
   - Scaffold Runtime, Editor, and Test `.asmdef` assemblies, `.asmref` links, UPM packages, and namespace-aware C#/Shader/UI templates (`New Unity` menus & 4-Step Wizard in VSIX; companion C#/`.asmdef` snippets & Agent Panel MCP scaffolding in Zed).
5. **`.asmdef`, `.asmref` & JSON Schema Intelligence** — **[VS Code & VSIX](./guides/vscode/asmdef-intelligence.md)** · **[Zed](./guides/zed/asmdef-intelligence.md)**
   - Pre-wired JSON schemas, inline GUID-to-assembly inlay hints, reference autocomplete, assembly hover cards, Name ↔ GUID conversions, and 7-rule assembly/cross-package diagnostics.
6. **Live Unity Bridge, Play Mode, Console & Test Runner** — **[VS Code & VSIX](./guides/vscode/live-bridge-console-and-tests.md)** · **[Zed](./guides/zed/live-bridge-console-and-tests.md)**
   - Zero-switch `AssetDatabase.Refresh()`, **Play / Pause / Step** controls, **Unity Console** logs with clickable UPM stack traces, and **EditMode & PlayMode NUnit test execution** (sidebar/gutter in VSIX; 13 `[Monocle]` tasks + `Cmd+.` LSP Code Actions in Zed).
7. **Scene & Prefab YAML Usages, Roslyn & Unity C# Intelligence** — **[VS Code & VSIX](./guides/vscode/yaml-usages-and-csharp-intelligence.md)** · **[Zed](./guides/zed/yaml-usages-and-csharp-intelligence.md)**
   - Worker-thread **Scene, Prefab & `UnityEvent` usages** with one-click Hierarchy GameObject highlighting, safe **`[FormerlySerializedAs]`** field renames, Unity Event Function generation, magic-string completions, version-matched **Unity Docs** links, and **`Microsoft.Unity.Analyzers`**.
8. **AI Agents, Built-in MCP Server, UPM `Skills~` & Unity CLI** — **[VS Code & VSIX](./guides/vscode/ai-agents-mcp-and-unity-cli.md)** · **[Zed](./guides/zed/ai-agents-mcp-and-unity-cli.md)**
   - Zero-config `monocle-unity` MCP server (14 tools across Unity 2021.3–6), `agent-context.md` project map, automatic UPM `Skills~` harvesting into `.agents/skills/`, official `unity` CLI & `com.unity.pipeline`, and **Safe Mode** `CS####` diagnostics.
9. **Unity Style Guides, Multi-Agent Rules & Rigor Verification** — **[VS Code & VSIX](./guides/vscode/style-guides-and-verification.md)** · **[Zed](./guides/zed/style-guides-and-verification.md)**
   - One-click `unity-modern` / `minimal` C# presets and zero-touch UPM `MonocleStyle~` packs, non-destructive `AGENTS.md` / `CLAUDE.md` / `.mdc` fan-out, editable-only Roslyn `.csproj` enforcement, and unified `.monocle/topology.json` + [Rigor](https://moritz-wundke.github.io/rigor/) PITL verification (`unity_verify_style`).
10. **[Multi-IDE Architecture, Custom IDE Plugins & Neovim Sample](./guides/multi-ide-and-plugins.md)**
    - Understand `MonocleIdeRouter`, non-destructive Dormant Mode, the included **Neovim (`Samples~/NeovimIdePlugin`)** plugin sample, and how to package standalone `IMonocleIdeBackend` UPM plugins.
