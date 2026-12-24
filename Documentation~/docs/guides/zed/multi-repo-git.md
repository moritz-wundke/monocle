---
id: multi-repo-git
title: Multi-Repo Worktree Git Integration (Zed)
description: Work across your Unity project, Embedded packages, and external Local monorepo packages using Zed's native per-worktree Git Panel, gutter diffs, and inline blame with zero duplicate folders.
sidebar_label: Multi-Repo Git
sidebar_position: 3
---

# Multi-Repo Worktree Git Integration in Zed

Modular Unity teams commonly store shared UPM packages (`"com.studio.gameplay": "file:../../packages/com.studio.gameplay"`) in separate Git repositories or parent monorepos (`studio-monorepo`) outside the Unity project folder. Monocle structures Zed's multi-root workspace so every editable repository gets first-class Git support without duplicate workspace folders.

![Zed Git Panel focused on the external com.studio.gameplay worktree (feat/combat ↑1) staging CombatDirector.cs and ComboChain.cs with inline Git blame](/img/screenshots/zed-multi-repo-git.png)

---

## How Monocle Mounts Multi-Repo Worktrees in Zed

When Unity opens or syncs your project in Zed mode (`ZedIdeBackend`), Monocle separates **editable external packages** from **cached read-only packages**:

1. **Main Unity Project Root (`ApexArena`):** Mounted as the primary Zed worktree—driving `.zed/settings.json`, `.zed/tasks.json`, `.zed/debug.json`, and your main Unity repository (plus any `Embedded` packages under `Packages/com.studio.ui`).
2. **External Editable `Local` (`file:`) Packages (`com.studio.gameplay`):** Each writable `Local` UPM package located outside `<ProjectRoot>` (e.g. `/Users/dev/studio-monorepo/packages/com.studio.gameplay`) is passed as its **own top-level Zed worktree root** alongside `ApexArena`.
   - Zed natively discovers enclosing `.git` directories (including parent monorepo roots like `/Users/dev/studio-monorepo`, Git submodules, and `git worktree` checkouts) for every top-level worktree.
   - **Zero Duplicate Folders:** Because Monocle mounts only the specific UPM package directories (`studio-monorepo/packages/com.studio.gameplay`) rather than mounting the entire `studio-monorepo` root, sibling uninstalled packages in the monorepo never pollute Zed's File Finder (`Cmd+P`) or Roslyn diagnostics—and every package file appears once.
3. **Symlinked `UPM Packages` Hub (Isolated from Git Clutter):** Read-only `Library/PackageCache` and `BuiltInPackages` directories live inside the external `UPM Packages` symlink/junction hub (outside any `.git` repository), keeping Zed's Git Panel clean and focused strictly on your editable repositories.

---

## Using Zed's Native Git Panel Across Repositories

Open Zed's **Git Panel** (`Cmd+Shift+G` on macOS / `Ctrl+Shift+G` on Windows & Linux, or `git panel: toggle focus` from the Command Palette):

- **Per-Worktree Repository Switcher:** Switch between `ApexArena` (`⎇ main`) and external `Local` package repositories like `com.studio.gameplay` (`⎇ feat/combat ↑1`) from Zed's Git Panel header or titlebar branch switcher—or let Zed automatically follow whichever worktree owns the active editor tab.
- **Stage, Unstage & Commit Per Package:** Stage modified (`Runtime/CombatDirector.cs` `M`) and untracked (`Runtime/ComboChain.cs` `U`) files, inspect hunk diffs, write commit messages (`Cmd+Enter`), switch branches, and pull/push directly from Zed's Git Panel.
- **Live Gutter Diffs & Inline Git Blame Across Packages:**
  - Modified, added, and deleted lines across `Assets/`, `Packages/com.studio.ui`, and external `com.studio.gameplay` files render live gutter bars with inline hunk diff previews and one-click hunk revert.
  - Run **`git: blame`** (`Cmd+Shift+B` / `Alt+G B` depending on keymap) inside `CombatDirector.cs` or any project script to inspect inline commit authors, timestamps, and commit hover cards.
- **Terminal at Any Package Root:** Right-click `com.studio.gameplay` in Zed's Project Panel and select **`Open in Terminal`** to run monorepo-level Git or CLI commands right from that directory.

---

## Authoritative Git Topology & Local-Only Repositories (`Monocle.json`)

During workspace sync, `MonocleWorkspaceSync` walks upward from every writable `Local` and `Embedded` package and records full Git topology metadata in `Library/Monocle/upm-packages.json` (schema v2) and `Library/Monocle/agent-context.md`:

- `gitRepoRoot` (e.g. `/Users/dev/studio-monorepo`) and `gitRepoRelativePath` (`packages/com.studio.gameplay`)
- `gitHasRemote` — By default, Monocle skips recording scratch `git init` package repositories that have no configured Git remote (`origin`, etc.). To include local-only repositories without remotes in Monocle's exported Git topology, enable in **`ProjectSettings/Monocle.json`**:
  ```json
  {
    "registerGitRepositories": true,
    "registerGitRepositoriesWithoutRemotes": true
  }
  ```

This ensures AI coding agents in **Zed's Agent Panel** (`monocle-unity` MCP) immediately know which packages share a parent monorepo vs. live inside your main Unity repository before staging changes or creating commits.
