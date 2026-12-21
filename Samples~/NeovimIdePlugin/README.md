# Custom IDE Plugin Sample — Neovim (`NeovimIdeBackend`)

This UPM sample is a complete, working **`IMonocleIdeBackend` custom IDE plugin assembly** (`MoritzWundke.Monocle.Samples.Ide.Neovim`) adding **Neovim**, **Neovide**, **nvim-qt**, and **Goneovim** support to Monocle (`com.moritzwundke.monocle`) using **only Monocle's public plugin contract**.

Use it directly in your Unity project via **Import Sample**, or copy it as a starter template for your own standalone UPM IDE plugin package (e.g. `com.yourstudio.monocle.neovim`, `com.yourstudio.monocle.helix`, `com.yourstudio.monocle.emacs`).

---

## What It Provides

1. **Zero-Config `TypeCache` Plugin Registration:**
   - References only `"MoritzWundke.Monocle.Editor"` (`includePlatforms: ["Editor"]`).
   - Automatically discovered on Unity domain reload and listed under **Edit > Preferences > Monocle > Discovered IDE Plugin Modules**.
2. **External Script Editor Auto-Discovery (`ClaimsExternalCodeEditor`):**
   - Discovers **Neovide** (`Neovide.app`, `neovide.exe`, `neovide`), **Neovim Qt** (`nvim-qt`), **Goneovim**, and **Neovim CLI** (`nvim`) across macOS, Windows, and Linux so they appear directly in **Edit > Preferences > External Tools**.
   - Keeps Unity's SDK-style `.csproj` and `.sln` / `.slnx` generation alive (including `Microsoft.Unity.Analyzers` and Monocle Style Guide `.editorconfig` rules).
3. **Non-Destructive `.nvim.lua` Sync:**
   - Maintains a `-- BEGIN MONOCLE:NEOVIM ... -- END MONOCLE:NEOVIM` managed block inside `<ProjectRoot>/.nvim.lua` (preserving any custom Lua configuration outside the markers):
     - Pins `vim.g.roslyn_nvim_selected_solution` for [`seblyng/roslyn.nvim`](https://github.com/seblyng/roslyn.nvim) to your Unity `.slnx` / `.sln` file.
     - Exports `vim.g.monocle_upm_packages` with every editable `Local` and `Embedded` UPM package's resolved disk path.
     - Appends `*.meta`, `Library/`, `Temp/`, `Logs/`, `obj/`, and `UserSettings/` to `vim.opt.wildignore`.
     - Registers 6 Unity user commands powered by Monocle's zero-dependency `Library/Monocle/mcp/monocle-mcp.js` CLI:
       - `:UnityRefresh` — Triggers live `AssetDatabase.Refresh()` & script compilation diagnostics
       - `:UnityPackages` — Lists all UPM packages, versions & resolved disk paths
       - `:UnityTestsEditMode` — Runs EditMode NUnit tests in Unity
       - `:UnityTestsPlayMode` — Runs PlayMode NUnit tests in Unity
       - `:UnityConsole` — Shows recent Unity Console warnings & errors
       - `:UnityVerifyStyle` — Verifies Unity Style Guide, `.meta` GUID pairing & `.asmdef` boundaries
4. **Single-Instance RPC Socket Navigation (`--listen` / `--server`):**
   - Double-clicking scripts or Console stack traces inside Unity checks for an active project RPC socket (`Temp/monocle-nvim.sock` on macOS/Linux, `\\.\pipe\monocle-nvim-<hash>` on Windows) and sends `:edit <file> | call cursor(line, col)` instantaneously to your running Neovim / Neovide window instead of spawning duplicate windows.

---

## Quick Start

### Option A — Import Directly as a UPM Sample

1. In Unity Editor, open **Window > Package Manager**, select **Monocle**, expand **Samples**, and click **Import** next to **Custom IDE Plugin — Neovim (Roslyn & Neovide)** *(or right-click `Monocle` in Monocle's IDE tree and choose **Import Sample into `Assets/Samples/...`**)*.
2. Open **Edit > Preferences > External Tools** and set **External Script Editor** to **Neovide (Monocle)** or **Neovim (Monocle)**.
3. Ensure project-local `.nvim.lua` files are enabled in your global `~/.config/nvim/init.lua`:
   ```lua
   vim.o.exrc = true
   ```
   The first time you open the Unity project in Neovim, run `:trust` to allow `.nvim.lua`.

### Option B — Publish as Your Own Standalone UPM Plugin Package

To distribute this integration across multiple projects as an independent UPM package:

1. Create a new repository containing a `package.json`:
   ```json
   {
     "name": "com.yourname.monocle.neovim",
     "version": "0.1.0",
     "displayName": "Monocle — Neovim IDE Plugin",
     "unity": "2021.3",
     "dependencies": {
       "com.moritzwundke.monocle": "0.7.0"
     }
   }
   ```
2. Copy the `Editor/` folder from this sample into your package root (renaming the `.asmdef` and namespace to match your package).
3. Install both `com.moritzwundke.monocle` and `com.yourname.monocle.neovim` in any Unity project—`MonocleIdeRouter` discovers your assembly automatically!
