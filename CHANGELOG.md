# Changelog

## [0.1.0] - 2026-12-08
- **UPM Vision (`monocle-vscode`):** Added a `UPM Packages` Explorer view displaying all registered UPM packages (`Embedded`, `Local`, `Registry`, `Git`, `LocalTarball`, `BuiltIn`, and collapsible `Implicit Packages` / `Modules` groups) with expandable `Dependencies` nodes, `.meta` filtering, `*~` ignored folder indicators, `Find in Package...`, and Unity-aware rename/delete.
- **Read-Only vs. Editable Awareness:** Visually distinguishes writable (`Local`, `Embedded`) and read-only (`Registry`, `BuiltIn`, `Git`, `LocalTarball`) packages with lock icons and `RO` decorations, enforces native VS Code tab locking via `files.readonlyInclude`, and provides a one-click **Embed Copy into `Packages/`** action.
- **Headless Git Integration (No Duplicate Workspace Folders):** Replaced `[UPM-Git]` workspace folder mounting with headless `vscode.git` repository registration (`openRepository`), displaying each package once while surfacing branch status and package-scoped Git actions (*Stage Package Changes*, *Show in Source Control*, *Open Terminal at Git Root*) directly on the UPM package node.
- **Authoritative UPM Index + Offline Fallback:** Unity exports `Library/Monocle/upm-packages.json` on sync, while the VS Code extension falls back to `manifest.json` + `packages-lock.json` before Unity opens.

## [0.0.1] - 2026-11-13
- Initial release of Monocle (`com.moritzwundke.monocle`).
- Automatic `.code-workspace` generation and non-destructive syncing for local and embedded UPM packages.
- Automatic Git repository root discovery for monorepo/subfolder packages.
- Support for Unity 6 `.slnx` and `.sln` solutions with C# Dev Kit diagnostics.
