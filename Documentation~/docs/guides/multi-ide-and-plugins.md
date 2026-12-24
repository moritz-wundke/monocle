---
id: multi-ide-and-plugins
title: Multi-IDE Architecture, Custom IDE Plugins & Neovim Sample
description: How Monocle routes automatically from Unity External Tools across VS Code/RSCode, Zed, Dormant Mode, the included Neovim plugin sample, and custom TypeCache-discovered IMonocleIdeBackend plugin assemblies.
sidebar_label: Custom IDE Plugins & Neovim
sidebar_position: 3
---

# Multi-IDE Architecture, Custom IDE Plugins & Neovim Sample

Monocle adapts automatically to whichever **External Script Editor** you select inside Unity (**Edit > Preferences > External Tools**, or **Unity > Settings > External Tools** on macOS)—switching cleanly across **VS Code & VSIX forks**, **RSCode**, **Zed**, **Neovim** (via the included UPM sample), and unsupported editors like **Rider** or **Visual Studio** without clobbering existing project files.

:::tip Per-IDE Feature Guides & Setup
- **Using VS Code, RSCode, Antigravity, Cursor, Windsurf, GrokCode, or VSCodium?** Browse the **[VS Code & VSIX Editors Usage Guides →](/docs/guides/vscode)**.
- **Using Zed, Zed Preview, or Zed Nightly?** Browse the **[Zed Usage Guides →](/docs/guides/zed)**.
- **Looking for installation & debugger setup tabs?** See **[Supported IDEs, Feature Matrix & Setup →](../supported-ides.mdx)**.
:::

---

## 1. How Monocle Routes Across Editors (`MonocleIdeRouter`)

| Mode | Active Editors | Unity External Tools Behavior |
| :--- | :--- | :--- |
| **Passive Observer** | VS Code, Antigravity, Cursor, Windsurf, GrokCode, VSCodium | Yields `IExternalCodeEditor` to `com.unity.ide.visualstudio`; syncs `.code-workspace` & `.vsix`. |
| **Active External Editor** | RSCode, Zed, Neovim Sample, Custom Plugins | Auto-discovers installations in External Tools, keeps SDK-style `.csproj` / `.slnx` alive via `MonocleCsprojGeneratorBridge`, and syncs IDE configs. |
| **Dormant Mode** | Rider, Visual Studio, Unity Internal | Pauses postprocessors, analyzer injection, and live bridge; leaves existing IDE files untouched. |

### Non-Destructive Switching & Graceful Dormant Mode
- **Zero Git Churn When Switching Editors:** Switching Unity from VS Code / RSCode to Zed starts syncing `.zed/*` and pauses `.code-workspace` updates without deleting previous IDE configs.
- **Dormant Mode on Unsupported Editors:** Selecting **Rider**, **Visual Studio**, **Vim**, or Unity's built-in opener activates `DormantIdeBackend`—immediately pausing Monocle's asset postprocessors, `.csproj` analyzer injection, and loopback TCP server (`Library/Monocle/bridge.json`), graying out unsupported menu actions, and displaying a clear status banner in **Edit > Preferences > Monocle**.

---

## 2. Built-In First-Class IDE Modules

1. **`MoritzWundke.Monocle.Editor.Ide.VsCode` (`VsCodeCompatibleBackend` & `RscodeBackend`):**
   - Powers **VS Code, Antigravity, Cursor, Windsurf, GrokCode, VSCodium**, and **RSCode** (auto-discovering RSCode across macOS, Windows, and Linux while defaulting to Open VSX `"type": "unity"` debugging without requiring proprietary Microsoft C# Dev Kit).
   - Full feature walkthroughs: **[VS Code & VSIX Editors Usage Guides →](/docs/guides/vscode)**.
2. **`MoritzWundke.Monocle.Editor.Ide.Zed` (`ZedIdeBackend`):**
   - Auto-discovers **Zed**, **Zed Preview**, and **Zed Nightly**, syncs `.zed/settings.json` (exclusive `roslyn` LSP, `.asmdef` JSON schemas, `.meta` exclusions, `read_only_files`, `monocle-unity-lsp`, and `monocle-unity` MCP `context_servers`), `.zed/debug.json` (`unity` DAP), `.zed/tasks.json` (13 shell-safe `[Monocle]` tasks), and mounts UPM packages in a multi-root **`UPM Packages`** Zed worktree hub.
   - Full feature walkthroughs: **[Zed Usage Guides →](/docs/guides/zed)**.

---

## 3. Extending Monocle with Custom IDE Plugin Assemblies (`IMonocleIdeBackend`)

Monocle discovers IDE backends dynamically across all loaded Editor assemblies via `UnityEditor.TypeCache.GetTypesDerivedFrom<IMonocleIdeBackend>()`, sorted deterministically by `Priority` (descending) then `Id` (ascending):

```mermaid
flowchart LR
  VsCode["Ide.VsCode (VS Code Forks & RSCode)"]
  Zed["Ide.Zed (ZedIdeBackend)"]
  Custom["Samples.Ide.Neovim (or Custom UPM Plugin)"]
  Core["Monocle.Editor (IMonocleIdeBackend Router)"]

  VsCode --> Core
  Zed --> Core
  Custom -.->|"TypeCache discovery"| Core
```

### Complete Working Example: Included Neovim IDE Plugin Sample (`Samples~/NeovimIdePlugin`)

Monocle ships a production-ready **Neovim / Neovide / `nvim-qt` / Goneovim** plugin assembly right inside `Samples~/NeovimIdePlugin/` (`MoritzWundke.Monocle.Samples.Ide.Neovim`), built **exclusively against Monocle's public `IMonocleIdeBackend` contract**:

- **Try it in 1 click:** Open **Window > Package Manager > Monocle > Samples** in Unity (or import `NeovimIdePlugin` via Monocle's `Samples~` importer) and import **Custom IDE Plugin — Neovim (Roslyn & Neovide)**.
- **What `NeovimIdeBackend` does automatically on domain reload:**
  1. Registers **Neovide**, **Neovim Qt**, **Goneovim**, and **Neovim** in **Edit > Preferences > External Tools** across macOS, Windows, and Linux, while keeping Unity's SDK-style `.csproj` and `.sln` / `.slnx` generation alive.
  2. Non-destructively maintains a `-- BEGIN MONOCLE:NEOVIM ... -- END MONOCLE:NEOVIM` block inside `<ProjectRoot>/.nvim.lua` (loaded when `vim.o.exrc = true` + `:trust`), pinning `vim.g.roslyn_nvim_selected_solution` for [`seblyng/roslyn.nvim`](https://github.com/seblyng/roslyn.nvim), exporting editable UPM package roots (`vim.g.monocle_upm_packages`), hiding `*.meta` and `Library/` in `wildignore`, and defining `:UnityRefresh`, `:UnityPackages`, `:UnityTestsEditMode`, `:UnityTestsPlayMode`, `:UnityConsole`, and `:UnityVerifyStyle` commands backed by `monocle-mcp.js`.
  3. Reuses a single running Neovim / Neovide window via a project RPC socket (`Temp/monocle-nvim.sock` on macOS/Linux, `\\.\pipe\monocle-nvim-<hash>` on Windows) so double-clicking scripts or Unity Console stack traces jumps instantaneously via `--server --remote-send` (`:edit <file>` + `:call cursor(line, col)`).

### Packaging Your Own Standalone UPM IDE Plugin

To publish support for Neovim (or another editor like Helix, Emacs, or JetBrains Fleet) as an independent UPM package:

1. Create a new repository with a `package.json` depending on `"com.moritzwundke.monocle"` and copy `Samples~/NeovimIdePlugin/Editor/` as your starting template.
2. Ensure your Editor-only `.asmdef` references `"MoritzWundke.Monocle.Editor"` and your `IMonocleIdeBackend` class has a parameterless constructor (see **[API & Config Reference](../api-reference.md#authoring-a-custom-ide-plugin-assembly-imonocleidebackend)**).
3. On domain reload, Unity picks up your module automatically and lists its assembly under **Preferences > Monocle > Discovered IDE Plugin Modules**.
