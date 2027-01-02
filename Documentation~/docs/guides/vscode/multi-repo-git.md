---
id: multi-repo-git
title: Multi-Repo Git & Parallel Worktrees (VS Code & VSIX)
description: Connect external Local UPM package repositories without duplicate workspace folders, and orchestrate parallel Copy-on-Write Git worktrees (unity-worktree-cow / uwt) in VS Code and VSIX editors.
sidebar_label: Multi-Repo Git & Worktrees
sidebar_position: 3
---

# Multi-Repo Git & Parallel Worktrees

Modular Unity projects often reference external `Local` UPM packages (`file:../../packages/com.studio.gameplay`) stored in separate Git repositories or parent monorepos, or run parallel Git worktrees for concurrent feature branches and AI agents. Monocle manages both workflows without duplicate workspace folders or cross-worktree Unity collisions.

![Headless Multi-Repo Git integration showing branch badges, monorepo vs package dirty counts, and Git actions](/img/screenshots/multi-repo-git.png)

---

## Headless Multi-Repo Git Registration

In a standard `.code-workspace`, the built-in Git extension only discovers `.git` roots mounted directly as workspace folders. When multiple `Local` packages live inside subfolders of a parent monorepo (`studio-monorepo/packages/pkg-a` and `pkg-b`), mounting `studio-monorepo` as an extra workspace folder causes every package file to appear twice in Explorer, Quick Open, and search.

Monocle avoids duplicate folders:

1. **Git Root Discovery (`MonocleWorkspaceSync`):** Walks upward from each writable `Local` and `Embedded` package to locate its enclosing `.git` directory, worktree, or submodule (`gitRepoRoot` + `gitRepoRelativePath`) and checks whether a remote is configured (`gitHasRemote`).
2. **Headless `vscode.git` Registration:** Opens parent repositories via the `vscode.git` API (`openRepository`) and sets `"git.openRepositoryInParentFolders": "always"` in `.code-workspace`.
3. **Single-Copy Workspace:** Each package is mounted once while Git blame, gutter diffs, branch switching, and Source Control staging remain active.

### Branch Badges & Package-Scoped Git Actions

Editable Git-backed packages in **UPM Packages / Unity Explorer** show `⎇ <branch>`, ahead/behind counters (`↑1 ↓2`), file status badges (`M`, `U`), and hover details comparing package-scoped dirty counts against total monorepo changes (for example `2 modified/staged (5 total across monorepo)`).

Right-click a Git-backed editable package (or click its inline **Source Control** icon):

| Action | Behavior |
| :--- | :--- |
| **Git: Show in Source Control** | Focuses the Source Control panel for the package's repository. |
| **Git: Stage / Unstage Package Changes** | Stages or unstages changes strictly inside that package's directory, leaving sibling monorepo packages untouched. |
| **Git: Checkout Branch...** | Switches branches on the enclosing repository. |
| **Git: Pull / Push Repository** | Runs `git pull` or `git push` when a remote is configured. |
| **Git: Open Terminal at Repository Root** | Opens a terminal at `gitRepoRoot`. |

### Local Repositories Without Remotes

By default, Monocle includes writable package Git repositories even before a remote (`origin`, etc.) is configured (`"registerGitRepositoriesWithoutRemotes": true`). To exclude scratch local-only repositories from Source Control, set `"registerGitRepositoriesWithoutRemotes": false` in `ProjectSettings/Monocle.json` (or `"monocle.registerGitRepositoriesWithoutRemotes": false` in IDE settings).

---

## Parallel Copy-on-Write Worktrees (`unity-worktree-cow` / `uwt`)

Monocle integrates [`unity-worktree-cow`](https://github.com/Unity-Technologies/unity-worktree-cow) (`uwt`) so you can create parallel Git worktrees with `Library/` block-cloned on Copy-on-Write filesystems (macOS APFS, Windows 11 ReFS Dev Drive, Linux `btrfs` / `XFS` / `ZFS`) without waiting for a full Unity reimport.

### What Monocle Handles Automatically in Linked Worktrees

- **Per-Worktree IPC Isolation (`bridge.json` v2):** Stamps `Library/Monocle/bridge.json` with a canonical `projectRootHash` (16-char SHA-256 over resolved `realpath`). Cloned `bridge.json` files from a golden `Library/` snapshot are detected and unlinked so an IDE or MCP client in worktree B never connects to Unity running in worktree A.
- **Fast Headless Worktree Sanitizer (`--worktree-init`):** Rewrites cloned `.code-workspace`, `.zed/*`, MCP configs, `upm-packages.json`, `agent-context.md`, and `.monocle/topology.json` paths for the new worktree in `< 200 ms` without booting Unity, while leaving `Library/ArtifactDB` and `ShaderCache` untouched. Exits with code `2` if a nested worktree path (such as `.worktrees/feat`) breaks relative `file:../` UPM dependencies (`UWT004`).
- **Shared External `file:` Package Write-Locks (`[SHARED-WT 🔒]`):** External `file:../` packages outside the repository are shared on disk across linked worktrees. When `worktrees.sharedLocalPackagesPolicy` is `"readonly"` (default), linked worktrees mount those folders as `[SHARED-WT 🔒]`, lock them via `files.readonlyInclude`, and flag edits as `MONOCLE001` during `unity_verify_style`.
- **Worktree Status Bar Pill:** When working in a linked worktree or `uwt`-enabled repo, the status bar displays `WT: <branch> [CoW]` with golden snapshot drift status and cached `uwt measure` disk savings.
- **Cursor & Claude Code Hooks:** When `uwt` is detected and `worktrees.autoConfigureAgentHooks` is `true`, Monocle generates `.monocle/hooks/worktree-setup.sh` and `.monocle/hooks/claude-worktree-create.sh` and wires `.cursor/worktrees.json` and `.claude/settings.json` (`WorktreeCreate`) non-destructively.

### Worktree Commands in VS Code & VSIX Editors

| Command | Purpose |
| :--- | :--- |
| **`Monocle: Install unity-worktree-cow (uwt) Skill`** | Installs `Unity-Technologies/unity-worktree-cow` into `.agents/skills/`, configures `*.sh text eol=lf` in `.gitattributes`, and wires agent worktree hooks. |
| **`Monocle: Refresh Worktree Golden Snapshot (uwt seed)`** | Coordinates a clean Unity shutdown (`prepareForExternalShutdown` scene-save prompt + `Temp/UnityLockfile` wait), runs `uwt seed` into `.git/uwt/golden`, records `.git/uwt/monocle-golden-meta.json`, and optionally reopens Unity. |
| **`Monocle: Create CoW Worktree (uwt new)`** | Checks `UWT004` relative `file:` UPM depth compatibility, clones a sibling CoW worktree via `uwt new`, runs `--worktree-init`, and opens the new `.code-workspace`. |
| **`Monocle: Switch / Open Worktree...`** | Lists active Git and CoW worktrees (with live Unity Editor PID/status badges) and opens the selected worktree. |
| **`Monocle: Remove CoW Worktree`** | Verifies no Unity Editor holds `Temp/UnityLockfile` in the target worktree before removing it via `uwt remove`. |
| **`Monocle: Diagnose AI Agents & Worktrees`** | Runs `UWT001`–`UWT004` checks (skill/Bash runtime, CoW filesystem support, golden snapshot drift, and `file:` UPM path depth). |
