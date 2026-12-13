# Monocle — Unity UPM Vision & Workspace Sync

Companion VS Code extension for `com.moritzwundke.monocle`.

## Features

- **UPM Packages View (UPM Vision):** Unified UPM tree in the Explorer sidebar showing all direct, transitive (`Implicit Packages`), and engine (`Modules`) UPM packages with expandable `Dependencies`, `.meta` filtering, `*~` unindexed folder badges, and `Find in Package...`.
- **Read-Only vs. Editable UX:** Lock icons and `RO` decorations on UPM-managed packages, full file creation and `.meta`-preserving rename/delete on editable (`Local` / `Embedded`) packages, plus one-click **Embed Copy into `Packages/`**.
- **Headless Git Monorepo Integration:** Registers parent Git repositories of writable UPM packages directly with `vscode.git` (eliminating duplicate `[UPM-Git]` workspace folders, while keeping local-only package repositories without a remote out of Source Control unless `monocle.registerGitRepositoriesWithoutRemotes` is enabled) and provides branch status and package-scoped Git actions right on each UPM package node.
- **Automatic `.code-workspace` Switch:** Transitions single-folder Unity sessions into `<ProjectName>.code-workspace` automatically.
