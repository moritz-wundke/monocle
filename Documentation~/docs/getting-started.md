---
id: getting-started
title: Getting Started
sidebar_label: Getting Started
sidebar_position: 4
---

# Getting Started

Once both the Unity package and the companion IDE extension are installed (see **[Installation](./installation.md)** and **[Supported IDEs, Feature Matrix & Setup](./supported-ides.mdx)**), Monocle works automatically in the background across your editor and AI coding agents. This guide walks through workspace syncing, C# solution & debugger setup, and links to dedicated visual guides for every feature.

![Synced Monocle workspace overview showing UPM Packages, C# CodeLenses, Unity Console, and status bar toolbar](/img/screenshots/workspace-overview.png)

---

## 1. Multi-IDE Sync Driven by Unity External Tools

Monocle automatically inspects Unity's **External Script Editor** (`Edit > Preferences > External Tools`) and routes workspace sync to the matching `IMonocleIdeBackend` module:

- **VS Code & Compatible Forks (`VsCodeCompatibleBackend`):** Non-destructively syncs `<ProjectName>.code-workspace` with multi-root `[UPM]` folders, read-only cache locks, headless Git repositories, and `vstuc` / Open VSX `unity` launch configurations.
- **RSCode (`RscodeBackend` — Full Parity):** Auto-discovers RSCode in Unity's External Tools dropdown via `MonocleExternalCodeEditor`, keeps SDK-style `.csproj` / `.slnx` generation active, installs `monocle-vscode.vsix` into RSCode's Bun extension host, keeps configs at workspace root, and targets Open VSX Unity debugging (`type: "unity"`) without requiring proprietary Microsoft C# Dev Kit.
- **Zed (`ZedIdeBackend` + Companion `ZedExtension~` & `monocle-lsp.js`):** Auto-discovers Zed in Unity's dropdown, keeps SDK-style `.csproj` / `.slnx` generation active for Zed's `roslyn` LSP, non-destructively syncs `.zed/settings.json` (`.meta` exclusions, `.asmdef`/`.asmref`/`Monocle.json` JSON schemas, `read_only_files` cache locks, Roslyn solution path, `monocle-unity-lsp` & `monocle-unity` MCP `context_servers`), `.zed/debug.json` (`unity` DAP attach), and `.zed/tasks.json` (13 `[Monocle]` tasks including cursor/script NUnit test runners & Play Mode controls), mounts your UPM packages in a multi-root **`UPM Packages`** Zed worktree hub, and ships a companion `monocle-unity` Zed extension (`Library/Monocle/zed-extension`) for inline test Code Actions, `.asmdef` GUID inlay hints, YAML usages, `.meta` rename sync, and Unity snippets.
- **Unsupported Editors (`DormantIdeBackend`):** Switching to Rider, Visual Studio, Vim, or Unity's internal opener pauses Monocle background watchers and leaves existing `.code-workspace`, `.vscode/`, and `.zed/` files untouched on disk.

Across all supported IDEs, whenever Unity loads your project, resolves UPM packages, or regenerates C# project files, Monocle non-destructively maintains:

- **`<ProjectName>.code-workspace` or `.zed/*`** (depending on the active IDE backend) — safe to commit or keep local. Custom workspace folders, settings, tasks, and launch/debug configurations you add by hand are **preserved across syncs**.
- **`Library/Monocle/upm-packages.json` (schema v2)** — authoritative UPM dependency graph, enclosing Git repository topology, and `.asmdef` assembly/GUID index across `Assets/` and all UPM packages.
- **`Library/Monocle/bridge.json`** — live loopback IPC endpoint while Unity Editor is open.
- **`Library/Monocle/mcp/monocle-mcp.js` & `Library/Monocle/agent-context.md`** — zero-dependency `monocle-unity` MCP server (14 tools), AI Agent UPM & assembly context map, workspace MCP configs (`.agents/plugins/monocle-unity/`, `.mcp.json`), and harvested `.agents/skills/` from UPM `Skills~/` folders.
- **Unity Style Guide, Multi-Agent Rules & `.monocle/topology.json`** *(when enabled or when a UPM `MonocleStyle~` pack is installed)* — non-destructive `.editorconfig`, `Library/Monocle/Style/Monocle.globalconfig`, `AGENTS.md`, `CLAUDE.md`, Cursor/Windsurf/Copilot adapters, editable-only Roslyn `.csproj` enforcement, and a machine-readable topology manifest for `unity_verify_style` and [Rigor](https://moritz-wundke.github.io/rigor/).

### Seamless Auto-Switch (`monocle.autoSwitch`)
When you double-click a script inside Unity (which normally launches your IDE pointed at the single project root folder), `monocle-vscode` detects `<ProjectName>.code-workspace` and **automatically switches the window** into the multi-root workspace session (or run **`Monocle: Switch to Unity .code-workspace`** manually at any time).

Inside the synced workspace:

1. **`<ProjectName> (Unity)`** — Your main Unity project root.
2. **`[UPM] <DisplayName> (<name>)`** — Writable **`Local`** (`file:`) and **`Embedded`** (`Packages/<id>`) packages mounted at the top.
3. **`[UPM] 🔒 <DisplayName> (<name>)`** — Cached **`Registry`**, **`Git`**, **`LocalTarball`**, and **`BuiltIn`** packages (excluding empty `com.unity.modules.*` markers by default) mounted below so **every UPM package is indexed by Quick Open (`Cmd+P` / `Ctrl+P`) and Find in Files (`Cmd+Shift+F` / `Ctrl+Shift+F`)**—while `files.readonlyInclude` keeps cached tabs locked against accidental edits.
4. **Unity 6 `.slnx` & Legacy `.sln` Pinning:** `dotnet.defaultSolution` (and `omnisharp.defaultLaunchSolution`) is automatically pinned to `<ProjectName>.slnx` or `<ProjectName>.sln` so Roslyn / C# Dev Kit never picks the wrong solution.

---

## 2. Debugging Unity (`F5`) & Troubleshooting C# Language Servers

### Attaching the Unity Debugger (`F5`)
When `injectUnityAttachLaunchConfig` is `true` in `ProjectSettings/Monocle.json`, Monocle ensures an `"Attach to Unity Editor"` (`type: "vstuc"`) configuration exists in `<ProjectName>.code-workspace`:

1. Press **`F5`** in your IDE to attach breakpoints across `Assets/`, `Embedded` packages, and external `Local` monorepo packages.
2. Or click the inline **Debug Test** icon next to any `[Test]` / `[UnityTest]` method—Monocle automatically attaches the Unity debugger before starting the NUnit test run!

### Diagnosing Solution & Resetting Roslyn Cache
If C# IntelliSense ever shows stale red squiggles after switching branches or moving assemblies:

- **In Unity Editor:** Open **Edit > Project Settings > Monocle** to see live installation status and what needs to re-run, or click **Diagnose Solution & IDE Integration** (also available via **Assets > Monocle > Diagnose Solution & IDE Integration**) to verify active IDE module status, `com.unity.ide.visualstudio`, Open VSX / C# Dev Kit / Zed Roslyn readiness, and confirm every `Local` and `Embedded` `.asmdef` is present in `.slnx` / `.sln`.
- **In Your IDE:** Run **`Monocle: Reset C# Dev Kit & Roslyn Workspace Cache`** (`monocle.resetCSharpCache`) from the Command Palette to purge stale `.vs` cache state and restart the C# language server cleanly.

---

## 3. Feature Tour & Visual Usage Guides

Explore the dedicated step-by-step usage guides (with screenshots) for every Monocle workflow:

1. **[UPM Packages, Unity Explorer & `.meta` Guardian](./guides/upm-and-unity-explorer.md)**
   - Toggle **Unity Explorer Mode** (`Assets` + `Packages` + `ProjectSettings`), switch between *Dependency Hierarchy* and *Group by Source*, inspect live `.asmdef` / `.asmref` folder badges, jump across `Dependencies`, search inside cached packages, rely on automatic workspace-wide `.meta` rename/delete protection, and clean orphaned `.meta` files.
2. **[Package Lifecycle, Read-Only Protection & `Samples~`](./guides/package-lifecycle-and-samples.md)**
   - **Search Unity Registry & OpenUPM** live (auto-wiring `package.openupm.com` `scopedRegistries`); add packages via Registry `name@version`, Git URL, or Local `file:` path; **Embed** cached packages into `Packages/`; **Un-Embed** back to managed versions with dirty-Git checks; remove `manifest.json` dependencies; and import `Samples~` into `Assets/Samples/` in one click.
3. **[Multi-Repo Git Integration](./guides/multi-repo-git.md)**
   - Work across external `Local` package repositories and parent monorepos with **zero duplicate workspace folders**, inline `⎇ branch ↑ahead ↓behind` indicators, monorepo vs package dirty-count hover cards, and package-scoped Git staging/branch/terminal actions.
4. **[Unity Scaffolding, Package Wizard & Templates](./guides/scaffolding-and-templates.md)**
   - Scaffold Runtime, Editor, EditMode Test, and PlayMode Test `.asmdef` assemblies, `.asmref` links, complete Embedded or Local UPM packages via the **4-Step Package Wizard**, and **20 `.asmdef`-relative namespace-aware C#, Shader, and UI Toolkit templates** (plus custom `.monocle/templates/` overrides).
5. **[`.asmdef`, `.asmref` & `package.json` Intelligence](./guides/asmdef-intelligence.md)**
   - Read clickable inline `→ AssemblyName` GUID inlay hints, `Cmd+Click` across `.asmdef`, `.asmref`, and `package.json`, manage references visually via CodeLens, convert Names ↔ GUIDs, and apply Quick Fixes for circular dependencies, platform leaks, and missing cross-package `package.json` dependencies.
6. **[Live Unity Bridge, Play Mode, Console & Test Runner](./guides/live-bridge-console-and-tests.md)**
   - Eliminate `Cmd+Tab` with background `AssetDatabase.Refresh()` and `.csproj` updates, status bar **Play / Pause / Step** controls, **Highlight in Unity Editor**, the interactive **Unity Console** with clickable UPM stack traces, and the native **EditMode & PlayMode Unity Test Runner**.
7. **[Scene & Prefab YAML Usages & Unity C# Intelligence](./guides/yaml-usages-and-csharp-intelligence.md)**
   - Inspect background `worker_threads` **Scene, Prefab & `UnityEvent` usage CodeLenses** (click to highlight Hierarchy GameObjects in Unity), rename serialized fields safely with **`[FormerlySerializedAs]`**, generate **60+ Unity Event Functions**, autocomplete `TagManager` / `EditorBuildSettings` / `InputManager` / Coroutine magic strings, open version-matched **Unity Docs**, and run **`Microsoft.Unity.Analyzers`**.
8. **[AI Agents, Built-in MCP Server, UPM `Skills~` & Unity CLI](./guides/ai-agents-mcp-and-unity-cli.md)**
   - Zero-config `monocle-unity` MCP server (14 Unity & UPM tools across Unity 2021.3–6), live `agent-context.md` project map, automatic UPM `Skills~` harvesting into `.agents/skills/`, official `unity` CLI & `com.unity.pipeline` integration, and **Safe Mode** `CS####` compiler diagnostics.
9. **[Unity Style Guides, Multi-Agent Rules & Rigor Verification](./guides/style-guides-and-verification.md)**
   - One-click `unity-modern` / `minimal` C# presets and zero-touch cross-project UPM `MonocleStyle~` packs, non-destructive `AGENTS.md` / `CLAUDE.md` / `.mdc` fan-out, editable-only Roslyn `.csproj` & `Monocle.globalconfig` enforcement, and unified `.monocle/topology.json` + [Rigor](https://moritz-wundke.github.io/rigor/) PITL verification (`unity_verify_style`).
