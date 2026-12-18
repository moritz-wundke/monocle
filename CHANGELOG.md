# Changelog

## [0.3.0] - 2026-12-18
- **Workspace-Wide `.meta` File Guardian & Orphan Auditor:** Hooks `onWillRenameFiles` and `onWillDeleteFiles` across `Assets/` and all editable UPM packages (`Embedded` and external `Local`) so renames, folder moves, drag-and-drop, and deletions from the standard Explorer, refactorings, or AI agents automatically move or delete companion `.meta` files without breaking Unity GUIDs—plus a **Check & Clean Orphaned `.meta` Files** command.
- **Unity Explorer Mode & `.asmdef` Folder Badges:** Added an optional toggle (`monocle.upmView.showProjectFolders`) transforming the sidebar view into a unified **Unity Explorer** (`Assets` + `Packages` + `ProjectSettings`) with live `.asmdef` (`runtime`, `editor`, `editmode tests`, `playmode tests`) and `.asmref` boundary badges directly on folders.
- **Full UPM Package Lifecycle & `Samples~` Importer:** Added `+` **Add or Create UPM Package...** (Registry `name@version`, Git URL, existing Local `file:` folder, or brand-new package scaffolding), **Remove Package from `manifest.json`**, **Un-Embed Package** (restoring the locked/managed version with dirty-Git warnings), and one-click **Import Sample into `Assets/Samples/`** on any package or `Samples~/<Sample>` folder.

## [0.2.0] - 2026-12-17
- **Unity Assembly, Script & Package Scaffolding (`New Unity`):** Added context-aware creation menus in both the standard Explorer (`Assets/` and editable packages) and the `UPM Packages` tree for **Runtime, Editor, EditMode Test, and PlayMode Test `.asmdef` assemblies** (auto-wiring sibling assemblies, `nunit.framework.dll`, `TestRunner`, and `UNITY_INCLUDE_TESTS`), **`.asmref` files**, a 4-step **New UPM Package Wizard** (`Embedded` or external `Local` linked in `Packages/manifest.json`), and 18+ `.asmdef`-relative namespace-aware C#, Shader, and UI Toolkit templates.
- **First-Class `.asmdef` & `.asmref` Intelligence:** Added clickable inline GUID inlay hints (`"GUID:..." -> AssemblyName`), `Cmd+Click` / F12 Go-to-Definition (across `.asmdef`, `.asmref`, and `package.json` dependencies), rich hover cards, reference autocomplete, a `+ Add / Manage Assembly References` CodeLens multi-select picker, Name <-> GUID reference converters, and bundled JSON schemas (`*.asmdef`, `*.asmref`, UPM `package.json`).
- **Assembly & Cross-Package Diagnostics:** Live validation and Quick Fixes for `.asmdef` filename mismatches, self-references, duplicate/mixed references, circular assembly dependencies, Editor-only platform leaks, unresolved GUIDs, and missing UPM `package.json` dependencies when referencing assemblies across packages.
- **Schema v2 UPM & Assembly Index:** `MonocleWorkspaceSync` now exports `.asmdef` metadata and `.meta` GUIDs across `Assets/` and all UPM packages (automatically skipping `*~` Unity-ignored folders), backed by live disk indexing in `monocle-vscode`.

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
