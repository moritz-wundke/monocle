# Monocle

**Super-powered Unity integration for modern code editors. Gives you a complete vision over your project.**

Monocle works alongside the `com.moritzwundke.monocle` Unity package to give you full visibility and control over your Unity project, packages, dependencies, and Git repositories directly inside your favorite IDE (Antigravity, GrokCode, Cursor, Windsurf, VSCodium, Visual Studio Code, and other `.code-workspace`-compatible editors).

## Features

- **Complete Package Explorer:** Browse all direct, transitive, and built-in Unity packages in the **UPM Packages** sidebar view—complete with dependency trees, in-package search, `.meta` hiding, ignored `*~` folder indicators, and `.meta`-safe file operations.
- **Read-Only Protection & One-Click Embed:** Clear lock indicators and editor read-only protection keep cached and built-in packages safe from accidental edits, with one-click **Embed Copy into `Packages/`** when you need to make a package editable.
- **Clean Multi-Repo Git Integration:** Automatically connects editable package Git repositories to Source Control without adding duplicate workspace folders, surfacing branch status and package-scoped Git actions right on each package.
- **Unity Scaffolding & Package Wizard (`New Unity`):** Create Runtime, Editor, EditMode Test, and PlayMode Test `.asmdef` assemblies, `.asmref` references, complete Embedded or Local UPM packages, and namespace-accurate Unity C#, Shader, and UI Toolkit files directly from the Explorer or UPM Packages tree.
- **`.asmdef` / `.asmref` Intelligence:** Inline GUID-to-assembly-name inlay hints, `Cmd+Click` navigation, hover cards, CodeLens reference picker, JSON schema validation, and cross-package `.asmdef` <-> `package.json` dependency diagnostics with Quick Fixes.
- **Automatic Workspace Sync:** Seamlessly opens and stays in sync with your Unity project's `.code-workspace`, external local packages, C# solution, and Unity debugger configuration.
