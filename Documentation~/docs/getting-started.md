---
id: getting-started
title: Getting Started
sidebar_label: Getting Started
sidebar_position: 4
---

# Getting Started

After installing `com.moritzwundke.monocle` and your IDE extension (see **[Installation](./installation.md)** and **[Supported IDEs & Setup](./supported-ides.mdx)**), Monocle syncs project files automatically whenever Unity loads, resolves UPM packages, or regenerates C# project files.

![Synced Monocle workspace overview showing UPM Packages, C# CodeLenses, Unity Console, and status bar toolbar](/img/screenshots/workspace-overview.png)

---

## 1. Workspace Sync & Generated Files

Monocle inspects Unity's **External Script Editor** (`Edit > Preferences > External Tools`) and activates the matching `IMonocleIdeBackend`:

- **VS Code & Compatible Forks (`VsCodeCompatibleBackend`):** Syncs `<ProjectName>.code-workspace` with `[UPM]` folders, `files.readonlyInclude` cache locks, headless Git repository discovery, and Unity launch configurations.
- **RSCode (`RscodeBackend`):** Registers RSCode in Unity's External Tools dropdown, installs `monocle-vscode.vsix`, and configures Open VSX `"type": "unity"` debugging.
- **Zed (`ZedIdeBackend`):** Registers Zed in External Tools, normalizes `.csproj` files for Zed's `roslyn` server, syncs `.zed/settings.json`, `.zed/debug.json`, and `.zed/tasks.json` (21 `[Monocle]` tasks), mounts the **`UPM Packages`** multi-root worktree hub, and installs the `monocle-unity` Wasm extension (`monocle-lsp.js` + snippets).
- **Dormant Mode (`DormantIdeBackend`):** When Rider, Visual Studio, or Unity's internal opener is selected, Monocle pauses background watchers and leaves existing IDE config files untouched.

### Files Maintained on Sync

- **`<ProjectName>.code-workspace` or `.zed/*`** — Merged non-destructively; custom folders, settings, tasks, and launch configs you add manually are preserved.
- **`Library/Monocle/upm-packages.json` (schema v2)** — UPM dependency graph, enclosing Git roots, and `.asmdef` assembly/GUID index.
- **`Library/Monocle/bridge.json` (schema v2)** — Per-worktree loopback IPC endpoint while the Unity Editor is open.
- **`Library/Monocle/mcp/monocle-mcp.js` & `Library/Monocle/agent-context.md`** — 14-tool MCP server, UPM/assembly context map, workspace MCP configs, and harvested `.agents/skills/` from UPM `Skills~/` directories.
- **Style Guide & `.monocle/topology.json`** *(when enabled or when a UPM `MonocleStyle~` pack is installed)* — Managed blocks in `.editorconfig`, `AGENTS.md`, `CLAUDE.md`, Cursor/Windsurf/Copilot rules, `Library/Monocle/Style/Monocle.globalconfig`, and the project topology manifest.

### Opening Multi-Root Workspaces & Linked Worktrees

- **VS Code & VSIX Editors:** `monocle.autoSwitch` automatically upgrades a single-folder Unity window to `<ProjectName>.code-workspace` (or run **`Monocle: Switch to Unity .code-workspace`**), mounting `<ProjectName> (Unity)`, `[UPM] <Package>` (writable), `[UPM] 🔒 <Package>` (read-only cache), and `[SHARED-WT 🔒] <Package>` (external `file:` packages shared across linked Git worktrees) while pinning `dotnet.defaultSolution` to `<ProjectName>.slnx` / `.sln`.
- **Zed:** Opening a script from Unity or running **Assets > Monocle > Open Workspace in IDE** launches Zed with `<ProjectName>`, each external writable `Local` (`file:`) package, and the **`UPM Packages`** worktree hub while pinning `roslyn` to `<ProjectName>.slnx` / `.sln`.
- **Parallel Copy-on-Write Worktrees (`uwt`):** Freshly cloned Git worktrees can be sanitized in `< 200 ms` without booting Unity via `node Library/Monocle/mcp/monocle-mcp.js --worktree-init` (or created directly via **`Monocle: Create CoW Worktree (uwt new)`** / Zed's **`[Monocle] Worktrees: Create CoW Worktree (uwt new)`** task). See **[Multi-Repo Git & Parallel Worktrees](./guides/vscode/multi-repo-git.md)** ([Zed guide](./guides/zed/multi-repo-git.md)).

---

## 2. Attaching the Unity Debugger

When `injectUnityAttachLaunchConfig` is `true` in `ProjectSettings/Monocle.json`:

- **VS Code & VSIX Editors:** Press **`F5`** (or click a gutter **Debug Test** icon) to attach via `"type": "vstuc"` (`visualstudiotoolsforunity.vstuc` in VS Code) or `"type": "unity"` (**DotRush** in RSCode, Antigravity, Cursor, Windsurf, GrokCode, and VSCodium).
- **Zed:** Install Zed's **Unity Debugger** extension, run **`debugger: start`** (`F4` / `F5`), and pick **`Attach to Unity Editor`** (`"adapter": "unity"`).

---

## 3. Troubleshooting C# & Roslyn

If C# IntelliSense reports stale errors after switching branches or moving `.asmdef` files:

- **In Unity:** Open **Edit > Project Settings > Monocle** to check subsystem health and pending syncs, or run **Assets > Monocle > Diagnose Solution & IDE Integration** to verify `com.unity.ide.visualstudio` and `.slnx` / `.sln` `.asmdef` coverage.
- **In VS Code & VSIX Editors:** Run **`Monocle: Reset C# Dev Kit & Roslyn Workspace Cache`** (`monocle.resetCSharpCache`).
- **In Zed:** Run **`zed: restart language server`** (`roslyn`) from the Command Palette (`Option+Shift+P` / `Ctrl+Shift+P`), or spawn **`[Monocle] Refresh & Compile Unity Editor`** (`Option+Shift+R` / `Alt+Shift+T`) to regenerate `.csproj` / `.slnx` files.

---

## 4. Explore the Feature Guides

Browse detailed walkthroughs for your editor:

- **[VS Code & VSIX Editors Usage Guides →](/docs/guides/vscode)**
- **[Zed Usage Guides →](/docs/guides/zed)**
- **[Custom IDE Plugins & Neovim Sample (`IMonocleIdeBackend`) →](./guides/multi-ide-and-plugins.md)**
- **[API, Settings & Commands Reference →](./api-reference.md)**
