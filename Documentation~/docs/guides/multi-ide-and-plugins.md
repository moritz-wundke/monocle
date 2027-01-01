---
id: multi-ide-and-plugins
title: Multi-IDE Architecture, Custom IDE Plugins & Neovim Sample
description: How Monocle routes from Unity External Tools across VS Code/RSCode, Zed, Dormant Mode, the included Neovim plugin sample, and custom TypeCache-discovered IMonocleIdeBackend plugin assemblies.
sidebar_label: Custom IDE Plugins & Neovim
sidebar_position: 3
---

# Multi-IDE Architecture, Custom IDE Plugins & Neovim Sample

Monocle follows Unity's **External Script Editor** setting (**Edit > Preferences > External Tools**, or **Unity > Settings > External Tools** on macOS), routing across **VS Code & VSIX forks**, **RSCode**, **Zed**, **Neovim** (via the included UPM sample), and Dormant Mode for editors like **Rider** or **Visual Studio**.

:::tip Per-IDE Guides & Setup
- **VS Code, RSCode, Antigravity, Cursor, Windsurf, GrokCode, VSCodium:** **[VS Code & VSIX Usage Guides →](/docs/guides/vscode)**
- **Zed, Zed Preview, Zed Nightly:** **[Zed Usage Guides →](/docs/guides/zed)**
- **Setup & Feature Matrix:** **[Supported IDEs & Setup →](../supported-ides.mdx)**
:::

---

## 1. Routing Modes (`MonocleIdeRouter`)

| Mode | Active Editors | External Tools Behavior |
| :--- | :--- | :--- |
| **Passive Observer** | VS Code, Antigravity, Cursor, Windsurf, GrokCode, VSCodium | Yields `IExternalCodeEditor` to `com.unity.ide.visualstudio`; syncs `.code-workspace` & `.vsix`. |
| **Active External Editor** | RSCode, Zed, Neovim Sample, Custom Plugins | Discovers binaries in External Tools, keeps SDK-style `.csproj` / `.slnx` active via `MonocleCsprojGeneratorBridge`, and syncs IDE configs. |
| **Dormant Mode** | Rider, Visual Studio, Unity Internal | Pauses postprocessors, analyzer injection, and live bridge; leaves existing IDE files untouched. |

Switching Unity from VS Code / RSCode to Zed starts syncing `.zed/*` and stops updating `.code-workspace` without deleting previous IDE files. Selecting Rider, Visual Studio, or Unity's built-in opener activates `DormantIdeBackend`, pausing Monocle's background hooks and showing a dormant status banner under **Edit > Preferences > Monocle**.

---

## 2. Built-In IDE Modules

1. **`MoritzWundke.Monocle.Editor.Ide.VsCode` (`VsCodeCompatibleBackend` & `RscodeBackend`):**
   - Supports VS Code, Antigravity, Cursor, Windsurf, GrokCode, VSCodium, and RSCode (auto-discovering RSCode across macOS, Windows, and Linux and configuring Open VSX `"type": "unity"` debugging).
   - Guides: **[VS Code & VSIX Editors →](/docs/guides/vscode)**.
2. **`MoritzWundke.Monocle.Editor.Ide.Zed` (`ZedIdeBackend`):**
   - Discovers Zed, Zed Preview, and Zed Nightly, syncs `.zed/settings.json` (`roslyn` LSP, JSON schemas, `.meta` exclusions, `read_only_files`, `monocle-unity-lsp`, and `monocle-unity` MCP `context_servers`), `.zed/debug.json` (`unity` DAP), `.zed/tasks.json` (21 `[Monocle]` tasks), and mounts UPM packages in a multi-root **`UPM Packages`** worktree hub.
   - Guides: **[Zed →](/docs/guides/zed)**.

---

## 3. Custom IDE Plugin Assemblies (`IMonocleIdeBackend`)

Monocle discovers IDE backends across loaded Editor assemblies via `UnityEditor.TypeCache.GetTypesDerivedFrom<IMonocleIdeBackend>()`, sorted by `Priority` (descending) then `Id` (ascending):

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

### Reference Sample: Neovim Plugin (`Samples~/NeovimIdePlugin`)

Monocle includes a working **Neovim / Neovide / `nvim-qt` / Goneovim** plugin assembly in `Samples~/NeovimIdePlugin/` (`MoritzWundke.Monocle.Samples.Ide.Neovim`), implemented exclusively against Monocle's public `IMonocleIdeBackend` interface:

- **Import:** Open **Window > Package Manager > Monocle > Samples** in Unity and import **Custom IDE Plugin — Neovim (Roslyn & Neovide)**.
- **Behavior:**
  1. Registers Neovide, Neovim Qt, Goneovim, and Neovim in **Edit > Preferences > External Tools** while keeping SDK-style `.csproj` and `.sln` / `.slnx` generation active.
  2. Updates a `-- BEGIN MONOCLE:NEOVIM ... -- END MONOCLE:NEOVIM` block inside `<ProjectRoot>/.nvim.lua` (loaded when `vim.o.exrc = true` + `:trust`), pinning `vim.g.roslyn_nvim_selected_solution` for [`seblyng/roslyn.nvim`](https://github.com/seblyng/roslyn.nvim), exporting editable UPM package paths (`vim.g.monocle_upm_packages`), adding `*.meta` and `Library/` to `wildignore`, and defining `:UnityRefresh`, `:UnityPackages`, `:UnityTestsEditMode`, `:UnityTestsPlayMode`, `:UnityConsole`, and `:UnityVerifyStyle`.
  3. Reuses a single running session via a project RPC socket (`Temp/monocle-nvim.sock` on macOS/Linux, `\\.\pipe\monocle-nvim-<hash>` on Windows) so opening scripts or Console stack traces from Unity navigates via `--server --remote-send`.

### Packaging a Standalone UPM IDE Plugin

To publish support for Neovim or another editor (such as Helix, Emacs, or Fleet) as an independent UPM package:

1. Create a repository with a `package.json` depending on `"com.moritzwundke.monocle"` and copy `Samples~/NeovimIdePlugin/Editor/` as a template.
2. Reference `"MoritzWundke.Monocle.Editor"` in an Editor-only `.asmdef` and provide a parameterless constructor on your `IMonocleIdeBackend` implementation (see **[API & Config Reference](../api-reference.md#authoring-a-custom-ide-plugin-assembly-imonocleidebackend)**).
3. On domain reload, Unity discovers the module and lists it under **Preferences > Monocle > Discovered IDE Plugin Modules**.
