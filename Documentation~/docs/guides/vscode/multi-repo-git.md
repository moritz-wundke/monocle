---
id: multi-repo-git
title: Multi-Repo Git Integration (VS Code & VSIX)
description: Connect external Local UPM packages and parent monorepos headlessly to Source Control with zero duplicate workspace folders and package-scoped Git actions in VS Code and VSIX editors.
sidebar_label: Multi-Repo Git
sidebar_position: 3
---

# Multi-Repo Git Integration

Modular Unity teams commonly store shared UPM packages (`file:../../packages/com.studio.gameplay`) in separate Git repositories or parent monorepos outside the Unity project folder. Monocle connects all of those Git repositories cleanly to your VSIX editor's Source Control without duplicating workspace folders.

![Headless Multi-Repo Git integration showing branch badges, monorepo vs package dirty counts, and Git actions](/img/screenshots/multi-repo-git.png)

---

## Why Headless Git Registration Matters

In a standard `.code-workspace`, your IDE's built-in Git extension only discovers repositories for folders mounted at the workspace root. If two `Local` UPM packages live inside subfolders of a shared monorepo (`studio-monorepo/packages/pkg-a` and `studio-monorepo/packages/pkg-b`), traditional workspace generators mount `[UPM-Git] studio-monorepo` as an extra workspace folder—causing **every file in those packages to appear twice** in Explorer, Quick Open, and search results.

Monocle solves this completely:

1. **Unity Git Root Discovery (`MonocleWorkspaceSync`):** Walks upward from every writable `Local` and `Embedded` package to find its enclosing `.git` directory or Git worktree/submodule file (`gitRepoRoot` + `gitRepoRelativePath`), recording whether a remote is configured (`gitHasRemote`).
2. **Headless `vscode.git` Registration (`GitBridge`):** Calls the built-in `vscode.git` API (`openRepository`) headlessly in the background and sets `"git.openRepositoryInParentFolders": "always"` in `.code-workspace`.
3. **Zero Duplicate Folders:** Each package appears **once** in your workspace while full Git blame, gutter diffs, branch switching, and Source Control staging work out of the box.

---

## Live Branch Badges & Monorepo-Aware Hover Cards

In the **UPM Packages / Unity Explorer** view, every editable package backed by a Git repository displays live status directly on the package row:

- **Inline Branch & Sync Status:** Shows `⎇ <branch>` plus ahead/behind commit counters (`↑1 ↓2`) whenever your local branch diverges from upstream.
- **Package-Scoped Dirty Counts & File Badges:** Modified (`M`) and untracked (`U`) badges highlight changed files inside the package, even when multiple packages share a single monorepo.
- **Rich Hover Breakdown:** Hover any editable package node to inspect:
  - Active Git branch (and whether the repository is local-only without a remote)
  - **Package-scoped modified/staged file count** alongside total monorepo changes—for example: `2 modified/staged (5 total across monorepo)`
  - Resolved Git repository root path (noting `*(parent monorepo)*` when applicable)

---

## Package-Scoped Git Actions

Right-click any Git-backed editable package in **UPM Packages** (or click the inline **Source Control** icon on the package row) to run Git operations without leaving the tree:

| Context Menu Action | What It Does |
| :--- | :--- |
| **Git: Show in Source Control** | Focuses your IDE's native Source Control sidebar for the repository. |
| **Git: Stage Package Changes** | Stages **only** modified/untracked files belonging to *this specific UPM package's folder*—leaving sibling packages in the same monorepo untouched. |
| **Git: Unstage Package Changes** | Unstages **only** staged changes inside *this specific UPM package's folder*. |
| **Git: Checkout Branch...** | Opens a branch QuickPick for the package's enclosing Git repository and checks out the selected branch. |
| **Git: Pull Repository** | Runs `git pull` on the enclosing repository *(shown when a Git remote is configured)*. |
| **Git: Push Repository** | Runs `git push` on the enclosing repository *(shown when a Git remote is configured)*. |
| **Git: Open Terminal at Repository Root** | Opens an integrated terminal `cd`'d directly to the enclosing `gitRepoRoot` (ideal for monorepo-level Git or CLI commands). |

---

## Filtering Local-Only Repositories Without Remotes

By default, Monocle skips opening writable package Git repositories that have **no configured Git remote** (`origin`, etc.) so temporary local `git init` scratch folders don't clutter your Source Control panel.

If you develop local-only Git repositories without remotes and want them registered in Source Control automatically, enable:

- In Unity's **`ProjectSettings/Monocle.json`**:
  ```json
  {
    "registerGitRepositories": true,
    "registerGitRepositoriesWithoutRemotes": true
  }
  ```
- Or in your IDE settings:
  ```json
  {
    "monocle.registerGitRepositories": true,
    "monocle.registerGitRepositoriesWithoutRemotes": true
  }
  ```
