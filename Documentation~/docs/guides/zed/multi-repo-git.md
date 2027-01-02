---
id: multi-repo-git
title: Multi-Repo Git & Parallel Worktrees (Zed)
description: Work across your Unity project, Embedded packages, and external Local monorepo packages in Zed's Git Panel without duplicate folders, and orchestrate parallel Copy-on-Write Git worktrees (uwt) via Zed tasks.
sidebar_label: Multi-Repo Git & Worktrees
sidebar_position: 3
---

# Multi-Repo Git & Parallel Worktrees in Zed

Modular Unity projects often store shared UPM packages (`"com.studio.gameplay": "file:../../packages/com.studio.gameplay"`) in external Git repositories or parent monorepos, or run parallel Copy-on-Write Git worktrees for concurrent tasks. Monocle configures Zed's multi-root workspace and `.zed/tasks.json` for both workflows.

![Zed Git Panel docked on the right showing Changes / History tabs, Tracked and Untracked files in com.studio.gameplay, and the Select a repository picker switching between ApexArena and com.studio.gameplay](/img/screenshots/zed-multi-repo-git.png)

---

## Multi-Repo Worktree Layout in Zed

When Unity opens or syncs your project in Zed mode (`ZedIdeBackend`), Monocle separates editable repositories from cached read-only packages:

1. **Main Unity Project Root (`ApexArena`):** Primary Zed worktree containing `.zed/settings.json`, `.zed/tasks.json`, `.zed/debug.json`, `Assets/`, and any `Embedded` packages (`Packages/com.studio.ui`).
2. **External Editable `Local` (`file:`) Packages (`com.studio.gameplay`):** Each writable `Local` package outside `<ProjectRoot>` is mounted as its own top-level Zed worktree root.
   - Zed discovers enclosing `.git` directories (including parent monorepos, submodules, and linked Git worktrees) automatically.
   - Mounting only the specific UPM package folder (`studio-monorepo/packages/com.studio.gameplay`) rather than the entire `studio-monorepo` root keeps uninstalled sibling packages out of `Cmd+P` and Roslyn, with zero duplicate files.
3. **Symlinked `UPM Packages` Hub:** Read-only `Library/PackageCache` and `BuiltInPackages` symlinks live in an external app-data hub outside any `.git` repository, keeping Zed's Git Panel focused on editable repositories.

### Zed's Git Panel Across Repositories

Open Zed's **Git Panel** (`Cmd+Shift+G` / `Ctrl+Shift+G`):

- **Repository Switcher:** Click **`⑂ <repo> / <branch>`** above the commit box to switch between `ApexArena` and external `Local` package repositories (`com.studio.gameplay / feat/combat`), or let Zed follow the active editor tab.
- **Stage, Diff & Commit:** Review **`Changes`** and **`History`**, stage individual files or **`Stage All`**, commit, and `Fetch` / `Pull` / `Push` per repository.
- **Gutter Diffs & Blame:** Gutter change bars and **`git: blame`** (`Cmd+Shift+B` / `Alt+G B`) work across `Assets/`, `Embedded` packages, and external `Local` worktrees.
- **Local Repositories Without Remotes:** Local `git init` package repositories without remotes are included by default (`"registerGitRepositoriesWithoutRemotes": true`). Set `"registerGitRepositoriesWithoutRemotes": false` in `ProjectSettings/Monocle.json` to exclude scratch local-only package repositories from `Library/Monocle/upm-packages.json` and `agent-context.md`.

---

## Parallel Copy-on-Write Worktrees (`unity-worktree-cow` / `uwt`)

Monocle integrates [`unity-worktree-cow`](https://github.com/Unity-Technologies/unity-worktree-cow) (`uwt`) so you can spin up parallel Git worktrees with `Library/` block-cloned on Copy-on-Write filesystems (macOS APFS, Windows 11 ReFS Dev Drive, Linux `btrfs` / `XFS` / `ZFS`).

### Worktree Safety in Zed

- **Per-Worktree IPC Isolation (`bridge.json` v2):** `Library/Monocle/bridge.json` carries a canonical `projectRootHash` over resolved `realpath`. Zed tasks, `monocle-unity-lsp`, and `monocle-mcp.js` reject and unlink stale `bridge.json` files cloned from `.git/uwt/golden` so parallel worktrees never cross-talk with another worktree's Unity Editor.
- **Headless `.zed/` & MCP Sanitizer (`--worktree-init`):** Rewrites cloned `.zed/settings.json`, `.zed/tasks.json`, `.zed/debug.json`, MCP configs, `upm-packages.json`, `agent-context.md`, and `.monocle/topology.json` paths for the new worktree in `< 200 ms` without opening Unity, and exits with code `2` if nested worktree paths break relative `file:../` UPM dependencies (`UWT004`).
- **Shared External `file:` Package Write-Locks (`[SHARED-WT 🔒]`):** In linked worktrees, unbranched external `file:../` packages shared across worktrees are prefixed with `[SHARED-WT 🔒]`, added to Zed's `read_only_files`, and guarded by `MONOCLE001` during `unity_verify_style` when `worktrees.sharedLocalPackagesPolicy` is `"readonly"`.

### `[Monocle] Worktrees:` Tasks in Zed

Press **`Option+Shift+R`** / **`Alt+Shift+T`** (`task: spawn`) to run any of the 8 synced worktree tasks:

| Zed Task Label | Behavior |
| :--- | :--- |
| **`[Monocle] Worktrees: Install unity-worktree-cow Skill`** | Installs `Unity-Technologies/unity-worktree-cow` into `.agents/skills/`, sets `*.sh text eol=lf` in `.gitattributes`, and wires Claude Code / Cursor hooks. |
| **`[Monocle] Worktrees: Create CoW Worktree (uwt new)`** | Prompts for a branch, validates `UWT004` `file:` path depth, clones a sibling CoW worktree via `uwt new`, runs `--worktree-init`, and opens it in Zed. |
| **`[Monocle] Worktrees: Switch / Open Worktree`** | Lists active Git and CoW worktrees and launches Zed on the chosen worktree. |
| **`[Monocle] Worktrees: Remove CoW Worktree (uwt remove)`** | Checks that no Unity Editor holds `Temp/UnityLockfile` in the target worktree before running `uwt remove`. |
| **`[Monocle] Worktrees: List Active Git & CoW Worktrees`** | Prints all linked worktrees, branches, CoW status, and live Unity Editor bridge status. |
| **`[Monocle] Worktrees: Diagnose CoW & uwt Status (UWT001-004)`** | Checks `uwt` skill & Bash runtime (`UWT001`), CoW filesystem support (`UWT002`), golden snapshot drift (`UWT003`), and `file:` UPM relative path compatibility (`UWT004`). |
| **`[Monocle] Worktrees: Refresh Golden Snapshot (uwt seed)`** | Coordinates a clean Unity shutdown (`prepareForExternalShutdown` + `Temp/UnityLockfile` wait), runs `uwt seed` into `.git/uwt/golden`, and reopens Unity if configured. |
| **`[Monocle] Worktrees: Sanitize Current Worktree (--worktree-init)`** | Runs `monocle-mcp.js --worktree-init` on the current worktree to purge stale `bridge.json` files and rewrite cloned project paths. |
