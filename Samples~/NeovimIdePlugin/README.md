# Custom IDE Plugin Sample — Neovim (`NeovimIdeBackend`)

Reference `IMonocleIdeBackend` plugin assembly (`MoritzWundke.Monocle.Samples.Ide.Neovim`) adding **Neovim**, **Neovide**, **nvim-qt**, and **Goneovim** support to Monocle (`com.moritzwundke.monocle`) using only Monocle's public plugin interface.

Import it directly as a UPM sample, or copy it as a template for a standalone UPM package (for example `com.yourstudio.monocle.neovim` or `com.yourstudio.monocle.helix`).

## Features

1. **`TypeCache` Plugin Discovery:** References only `MoritzWundke.Monocle.Editor` (`includePlatforms: ["Editor"]`). Discovered automatically on domain reload and listed under **Edit > Preferences > Monocle > Discovered IDE Plugin Modules**.
2. **External Script Editor Discovery:** Registers **Neovide**, **Neovim Qt**, **Goneovim**, and **Neovim** in **Edit > Preferences > External Tools** across macOS, Windows, and Linux while keeping SDK-style `.csproj` and `.sln` / `.slnx` generation active.
3. **Managed `.nvim.lua` Block:** Updates a `-- BEGIN MONOCLE:NEOVIM ... -- END MONOCLE:NEOVIM` block inside `<ProjectRoot>/.nvim.lua` without overwriting surrounding Lua code:
   - Pins `vim.g.roslyn_nvim_selected_solution` for [`seblyng/roslyn.nvim`](https://github.com/seblyng/roslyn.nvim).
   - Exports `vim.g.monocle_upm_packages` with resolved paths for editable `Local` and `Embedded` packages.
   - Adds `*.meta`, `Library/`, `Temp/`, `Logs/`, `obj/`, and `UserSettings/` to `vim.opt.wildignore`.
   - Defines 6 commands backed by `Library/Monocle/mcp/monocle-mcp.js`: `:UnityRefresh`, `:UnityPackages`, `:UnityTestsEditMode`, `:UnityTestsPlayMode`, `:UnityConsole`, and `:UnityVerifyStyle`.
4. **Single-Instance RPC Navigation:** Reuses a project RPC socket (`Temp/monocle-nvim.sock` on macOS/Linux, `\\.\pipe\monocle-nvim-<hash>` on Windows) so opening scripts or Console stack traces from Unity jumps to the line in your existing Neovim / Neovide session.

## Setup

### Option A — Import as a UPM Sample

1. In Unity, open **Window > Package Manager > Monocle > Samples** and click **Import** next to **Custom IDE Plugin — Neovim (Roslyn & Neovide)**.
2. Select **Neovide (Monocle)** or **Neovim (Monocle)** under **Edit > Preferences > External Tools**.
3. Enable project-local `.nvim.lua` files in `~/.config/nvim/init.lua`:
   ```lua
   vim.o.exrc = true
   ```
   Run `:trust` the first time you open the project in Neovim.

### Option B — Standalone UPM Package

1. Create a new repository with a `package.json`:
   ```json
   {
     "name": "com.yourname.monocle.neovim",
     "version": "0.1.0",
     "displayName": "Monocle — Neovim IDE Plugin",
     "unity": "2021.3",
     "dependencies": {
       "com.moritzwundke.monocle": "0.8.0"
     }
   }
   ```
2. Copy `Editor/` from this sample into your package root and rename the `.asmdef` and namespace.
3. Install both packages in Unity; `MonocleIdeRouter` loads the plugin automatically on domain reload.
