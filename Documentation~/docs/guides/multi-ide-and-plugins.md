---
id: multi-ide-and-plugins
title: Multi-IDE Support (VS Code Forks, RSCode, Zed) & Custom IDE Plugins
description: Automatic IDE switching driven by Unity External Tools across VS Code forks, full-parity RSCode (Open VSX), native/headless Zed (.zed/, Roslyn, MCP & Tasks), graceful Dormant mode, and TypeCache-discovered IMonocleIdeBackend plugin assemblies.
sidebar_label: Multi-IDE (RSCode, Zed & Plugins)
sidebar_position: 10
---

# Multi-IDE Support (RSCode, Zed, VS Code Forks) & Custom IDE Plugins

Monocle adapts automatically to whichever **External Script Editor** you select inside Unity (**Edit > Preferences > External Tools**, or **Unity > Settings > External Tools** on macOS)—making switching across **VS Code & forks**, **RSCode**, **Zed**, and even unsupported editors like **Rider** or **Visual Studio** seamless and non-destructive.

---

## 1. Capability Matrix by Editor

| Capability | VS Code & Forks (`Antigravity`, `Cursor`, `Windsurf`, `GrokCode`, `VSCodium`) | RSCode (`rokartur/rscode`) | Zed (`zed-industries/zed`) | Unsupported Editors (`Rider`, `Visual Studio`, `Vim`, Internal) |
| :--- | :--- | :--- | :--- | :--- |
| **`IExternalCodeEditor` Owner** | `com.unity.ide.visualstudio` or fork package (`VsCodeCompatibleBackend` observes passively) | **Monocle** (`MonocleExternalCodeEditor` + `RscodeBackend`) | **Monocle** (`MonocleExternalCodeEditor` + `ZedIdeBackend`) | Native IDE package or Unity internal (`DormantIdeBackend`) |
| **Multi-root UPM workspace** | `<Project>.code-workspace` | `<Project>.code-workspace` (launch & settings kept at root) | Multi-root CLI worktrees (`zed "<Root>" --add "<Pkg>"`) | Paused (leaves existing files untouched) |
| **Companion `.vsix` (`monocle-vscode`)** | Full parity | **Full parity** (runs unmodified in RSCode's Bun extension host) | Not applicable (Zed uses Rust-to-WASM extensions) | Disabled |
| **UPM Actions, Console & Tests** | Sidebar TreeView, Status Bar, Webview Console & Testing UI | Sidebar TreeView, Status Bar, Webview Console & Testing UI | **`monocle-unity` MCP** (`context_servers`) + **8 `[Monocle]` Zed Tasks** (`.zed/tasks.json`) | Disabled |
| **`.meta` hiding & GUID safety** | `files.exclude` + `monocle-vscode` rename/delete hooks | `files.exclude` + `monocle-vscode` rename/delete hooks | `file_scan_exclusions` in `.zed/settings.json` + `unity_move_or_delete_asset` MCP tool | Untouched |
| **C# LSP & Unity Debugger (`F5`)** | SDK-style `.csproj` / `.slnx` + `"type": "vstuc"` (or `"unity"` on VSCodium) | SDK-style `.csproj` / `.slnx` + Open VSX `"type": "unity"` (no MS C# Dev Kit required) | SDK-style `.csproj` / `.slnx` + `lsp.roslyn` + `.zed/debug.json` (`"adapter": "unity"`) | Managed by active IDE |

---

## 2. RSCode Setup (Full Parity with Open VSX)

Despite its Rust/GPUI native workbench, **RSCode** preserves 1:1 compatibility with VS Code's extension host (powered by Bun) and `.code-workspace` protocol while defaulting to **Open VSX** instead of proprietary Microsoft services:

1. Open **Edit > Preferences > External Tools** in Unity and select **RSCode (Monocle)** (auto-discovered across `/Applications/RSCode.app`, `%LOCALAPPDATA%\Programs\RSCode\rscode.exe`, and `~/.local/bin/rscode`).
2. Run **Assets > Monocle > Install or Update IDE Extension** (or click **Install / Update Extension (.vsix)** right inside Preferences) to install `monocle-vscode` via `rscode --install-extension`.
3. Install an Open VSX C# / Unity extension in RSCode (such as **DotRush**). Monocle automatically configures `"type": "unity"` debug attachment (for both `F5` and **Debug Test** in the Testing sidebar), keeps workspace settings/launch configs at the `.code-workspace` root, and skips proprietary Microsoft C# Dev Kit warnings in **Assets > Monocle > Diagnose Solution & IDE Integration**.

---

## 3. Zed Setup (Roslyn LSP, Multi-Root Worktrees, MCP & Zed Tasks)

Zed is a standalone Rust/GPUI editor whose WebAssembly extension API does not yet support VS Code's custom sidebar TreeViews or file-rename interceptors. Monocle's **`ZedIdeBackend`** (`MoritzWundke.Monocle.Editor.Ide.Zed`) delivers a tailored native/headless integration:

1. Select **Zed (Monocle)** in **Edit > Preferences > External Tools** (auto-discovered across `Zed.app`, `Zed Preview.app`, Windows `Zed.exe`, and Linux `zed` / `zeditor` / `zed-editor`).
2. Monocle keeps SDK-style `.csproj` and `.sln` / `.slnx` generation alive (including `Microsoft.Unity.Analyzers` and `MonocleStyleSync` `.editorconfig` rules) and non-destructively syncs three files under `.zed/` while preserving all user customizations:
   - **`.zed/settings.json`:** Merges `file_scan_exclusions` (`**/*.meta`, `**/Library/**`, `**/Temp/**`, `**/Samples~/**`, etc.), configures `languages.CSharp` + `lsp.roslyn` (`solution` & `fullSolution` analyzer diagnostics), and registers Monocle's 14-tool **`monocle-unity` MCP server** under `context_servers`.
   - **`.zed/debug.json`:** Upserts `"Attach to Unity Editor"` (`"adapter": "unity"`, `"request": "attach"`, `"projectPath": "${ZED_WORKTREE_ROOT}"`) for Zed's **Unity Debugger** DAP extension.
   - **`.zed/tasks.json`:** Provides 8 ready-to-run `[Monocle]` tasks (`task: spawn`) powered by `node Library/Monocle/mcp/monocle-mcp.js --tool <name>`:
     - `[Monocle] Refresh & Compile Unity Editor`
     - `[Monocle] List UPM Packages & Dependency Tree`
     - `[Monocle] Find Scene & Prefab YAML Usages (Current Script)` (uses `$ZED_FILE`)
     - `[Monocle] Run Unity EditMode Tests` & `[Monocle] Run Unity PlayMode Tests`
     - `[Monocle] Show Unity Console Errors & Warnings`
     - `[Monocle] Inspect .asmdef Assembly Graph`
     - `[Monocle] Verify Unity Style Guide & .meta Pairing`
3. Double-clicking any script or Console stack trace in Unity—or clicking **Assets > Monocle > Open Workspace in IDE**—launches Zed via its single-instance CLI (`Zed.app/Contents/MacOS/cli` on macOS) with all editable UPM packages mounted side-by-side as worktrees (`zed "<ProjectRoot>" --add "<LocalPackageA>" "<file>:<line>:<column>"`).

---

## 4. Non-Destructive Switching & Graceful Dormant Mode

- **Zero Git Churn When Switching Editors:** Switching Unity from RSCode/VS Code to Zed starts syncing `.zed/*` and pauses `.code-workspace` updates without deleting previous IDE configs.
- **Dormant Mode on Unsupported Editors:** Selecting **Rider**, **Visual Studio**, **Vim**, or Unity's built-in opener activates `DormantIdeBackend`—immediately pausing Monocle's asset postprocessors, `.csproj` analyzer injection, and loopback TCP server (`Library/Monocle/bridge.json`), graying out unsupported menu actions, and displaying a clear status banner in **Edit > Preferences > Monocle**.

---

## 5. Extending Monocle with Custom IDE Plugin Assemblies (`IMonocleIdeBackend`)

Monocle discovers IDE backends dynamically across all loaded Editor assemblies via `UnityEditor.TypeCache.GetTypesDerivedFrom<IMonocleIdeBackend>()`, sorted deterministically by `Priority` (descending) then `Id` (ascending):

```mermaid
flowchart LR
  Core["MoritzWundke.Monocle.Editor\n(IMonocleIdeBackend + MonocleIdeRouter)"]
  VsCode["MoritzWundke.Monocle.Editor.Ide.VsCode\n(VsCodeCompatible p=50, Rscode p=100)"]
  Zed["MoritzWundke.Monocle.Editor.Ide.Zed\n(ZedIdeBackend p=100)"]
  Custom["MoritzWundke.Monocle.Samples.Ide.Neovim\n(Included Sample or External UPM Plugin p=100+)"]

  VsCode --> Core
  Zed --> Core
  Custom -. "References MoritzWundke.Monocle.Editor" .-> Core
```

### Complete Working Example: Included Neovim IDE Plugin Sample (`Samples~/NeovimIdePlugin`)

Monocle ships a production-ready **Neovim / Neovide / `nvim-qt` / Goneovim** plugin assembly right inside `Samples~/NeovimIdePlugin/` (`MoritzWundke.Monocle.Samples.Ide.Neovim`), built **exclusively against Monocle's public `IMonocleIdeBackend` contract**:

- **Try it in 1 click:** Open **Window > Package Manager > Monocle > Samples** in Unity (or right-click `Monocle` in Monocle's **UPM Packages** tree → **Import Sample into `Assets/Samples/...`**) and import **Custom IDE Plugin — Neovim (Roslyn & Neovide)**.
- **What `NeovimIdeBackend` does automatically on domain reload:**
  1. Registers **Neovide**, **Neovim Qt**, **Goneovim**, and **Neovim** in **Edit > Preferences > External Tools** across macOS, Windows, and Linux, while keeping Unity's SDK-style `.csproj` and `.sln` / `.slnx` generation alive.
  2. Non-destructively maintains a `-- BEGIN MONOCLE:NEOVIM ... -- END MONOCLE:NEOVIM` block inside `<ProjectRoot>/.nvim.lua` (loaded when `vim.o.exrc = true` + `:trust`), pinning `vim.g.roslyn_nvim_selected_solution` for [`seblyng/roslyn.nvim`](https://github.com/seblyng/roslyn.nvim), exporting editable UPM package roots (`vim.g.monocle_upm_packages`), hiding `*.meta` and `Library/` in `wildignore`, and defining `:UnityRefresh`, `:UnityPackages`, `:UnityTestsEditMode`, `:UnityTestsPlayMode`, `:UnityConsole`, and `:UnityVerifyStyle` commands backed by `monocle-mcp.js`.
  3. Reuses a single running Neovim / Neovide window via a project RPC socket (`Temp/monocle-nvim.sock` on macOS/Linux, `\\.\pipe\monocle-nvim-<hash>` on Windows) so double-clicking scripts or Unity Console stack traces jumps instantaneously via `--server --remote-send` (`:edit <file>` + `:call cursor(line, col)`).

### Packaging Your Own Standalone UPM IDE Plugin

To publish support for Neovim (or another editor like Helix, Emacs, or JetBrains Fleet) as an independent UPM package:

1. Create a new repository with a `package.json` depending on `"com.moritzwundke.monocle"` and copy `Samples~/NeovimIdePlugin/Editor/` as your starting template.
2. Ensure your Editor-only `.asmdef` references `"MoritzWundke.Monocle.Editor"` and your `IMonocleIdeBackend` class has a parameterless constructor (see **[API & Config Reference](../api-reference.md#authoring-a-custom-ide-plugin-assembly-imonocleidebackend)**).
3. On domain reload, Unity picks up your module automatically and lists its assembly under **Preferences > Monocle > Discovered IDE Plugin Modules**.
