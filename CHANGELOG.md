# Changelog

## [Unreleased]
- Isolate `Library/Monocle/bridge.json` (schema v2) per Git worktree using a canonical `projectRootHash`. Clients reject and clean up cloned `bridge.json` files so parallel Copy-on-Write worktrees never connect to another worktree's Unity Editor.
- Add `monocle-mcp.js --worktree-init` to sanitize freshly cloned worktrees without booting Unity: removes stale `bridge.json` files, updates `.code-workspace`, `.zed/*`, MCP configs, `upm-packages.json`, and `agent-context.md`, and exits with code `2` if nested worktree paths break relative `file:` UPM dependencies.
- Lock external `file:` UPM packages shared across linked worktrees (`[SHARED-WT 🔒]`) via IDE read-only globs and `.monocle/topology.json` (`MONOCLE001`), configurable via `worktrees.sharedLocalPackagesPolicy`.
- Integrate [`unity-worktree-cow`](https://github.com/Unity-Technologies/unity-worktree-cow) (`uwt`) with skill discovery, Windows Git Bash resolution, `UWT001`–`UWT004` diagnostics, one-click skill install, and Editor-coordinated `uwt seed` (saves open scenes, waits for `Temp/UnityLockfile` release, updates `.git/uwt/golden`, and reopens Unity).
- Add worktree create/switch/remove commands in VS Code, 8 `[Monocle] Worktrees:` tasks in `.zed/tasks.json`, a conditional `[CoW]` status bar item, and automatic Cursor (`.cursor/worktrees.json`) and Claude Code (`WorktreeCreate`) hooks.
- Fix Unity 6.5+ `UAC0005` compiler warnings in `MonocleIdeRouter` and `MonocleCsprojGeneratorBridge` by querying `CurrentAssemblies.GetLoadedAssemblies()`, and capture simulated plugin crash warnings during EditMode tests.
- Fix headless `.vsix` installation and CLI launching for native RSCode binaries (`ELECTRON_RUN_AS_NODE=1` + `app/out/cli.js`), and deduplicate symlinked/PATH CLI candidates so failed probes never spawn duplicate editor windows.
- Prevent IDE stalls during large or long-running Unity test suites: index test sources asynchronously, send compact assembly/suite NUnit filters, defer mid-run test tree rebuilds and auto-refreshes, verify Unity liveness via out-of-band socket heartbeats (`monocle.tests.runTimeoutMinutes`) and `SessionState` across PlayMode Domain Reloads, stream bridge packets via non-blocking background writer queues, and batch/incremental-render Unity Console webview logs.
- Bundle `VSCodeExtension~/icon.png` (`"icon": "icon.png"`) and declare `<Icon>` / `Microsoft.VisualStudio.Services.Icons.Default` in packaged `.vsix` manifests so RSCode and local VSIX installations render the Monocle extension icon instead of a generic fallback.
- Default `registerGitRepositoriesWithoutRemotes` (`monocle.registerGitRepositoriesWithoutRemotes`) to `true` so editable local UPM package Git repositories without a configured remote appear consistently in Source Control across VS Code, RSCode, and compatible editors unless explicitly disabled.
- Self-heal missing `Library/Monocle/bridge.json` discovery metadata in `MonocleBridgeServer` during workspace syncs and Editor update ticks, and skip `ESRCH` PID unlinking inside Linux user/PID-isolated sandboxes and Flatpak IDEs so external tools never leave the IDE stuck on `Unity Offline`.

## [0.8.0] - 2026-12-26
- Replace hardcoded `.code-workspace` sync with an extensible `IMonocleIdeBackend` plugin architecture so built-in modules (VS Code, RSCode, Zed) and third-party UPM packages can register IDE support.
- Add a UI Toolkit dashboard under **Edit > Project Settings > Monocle** to inspect subsystem health, fix configuration drift, and edit `ProjectSettings/Monocle.json`.
- Register RSCode and Zed in Unity's **External Script Editor** dropdown while yielding to `com.unity.ide.visualstudio` and `com.unity.ide.rider` when those editors are selected.
- Add RSCode and Open VSX support, including `.vsix` CLI installation and DotRush / `"type": "unity"` debugger compatibility.
- Add Zed support: `.zed/settings.json`, `.zed/debug.json`, `.zed/tasks.json`, a multi-root `UPM Packages` hub, `CompilationPipeline`-aligned `.csproj` cleanup for Roslyn, `monocle-lsp.js`, and a prebuilt `monocle-unity` Wasm extension installable from Unity without Rust.
- Pause background postprocessors, `.csproj` hooks, and the TCP bridge automatically when an unsupported editor (such as Rider or Visual Studio) is active.
- Ship an importable Neovim plugin sample (`Samples~/NeovimIdePlugin`) built on `IMonocleIdeBackend`, and split documentation into per-IDE guides for VS Code forks and Zed.

## [0.7.0] - 2026-12-20
- Add Unity style guide management (`styleGuide` in `ProjectSettings/Monocle.json`) with `unity-modern` and `minimal` presets, automatic `MonocleStyle~/monocle.style.json` discovery across installed UPM packages, and Package Wizard scaffolding.
- Generate scoped `.editorconfig`, `AGENTS.md`, `CLAUDE.md`, Cursor, Windsurf, and GitHub Copilot rules inside managed marker blocks without overwriting user content.
- Scope `.csproj` Roslyn analyzers and `<EnforceCodeStyleInBuild>` to editable `Assets/` and writable `Embedded`/`Local` packages, skipping `Library/PackageCache`.
- Export `.monocle/topology.json` and add `unity_get_style_guide` / `unity_verify_style` MCP tools combining built-in `.meta`, read-only, `rootNamespace`, and `UnityEditor` reference checks (`MONOCLE001`–`MONOCLE005`) with optional [Rigor](https://github.com/moritz-wundke/rigor) verification.
- Color-code Error, Exception, and Warning headers in the Unity Console details panel.

## [0.6.0] - 2026-12-18
- Bundle a standalone `monocle-unity` MCP stdio server and CLI (`Library/Monocle/mcp/monocle-mcp.js`) for Unity 2021.3+ and Unity 6, exposing 12 tools for UPM management, compilation, console logs, Play Mode, NUnit tests, YAML usages, assemblies, and GUID-safe asset moves/deletes.
- Generate `Library/Monocle/agent-context.md`, wire workspace MCP configs (`.mcp.json`, `.cursor/mcp.json`, `.vscode/mcp.json`, `.agents/plugins/monocle-unity/`), and harvest `SKILL.md` files from installed UPM packages into `.agents/skills/`.
- Detect the official `unity` CLI, wire `unity mcp` when `com.unity.pipeline` is present on Unity 6+, and report blocking `CS####` errors from `Editor.log` when Unity boots into Safe Mode.
- Add live Unity Registry and OpenUPM search/install commands in the IDE backed by `PackageManager.Client`.

## [0.5.0] - 2026-12-18
- Index Force-Text `.unity`, `.prefab`, `.asset`, and `.controller` YAML files on a background worker to show scene/prefab and `UnityEvent` usage CodeLenses on C# classes and methods, with click-to-ping in Unity's Hierarchy.
- Add a **Rename Serialized Field Safely** refactoring that renames symbols and inserts `[FormerlySerializedAs("<oldName>")]`.
- Add a **Generate Unity Event Functions...** command and CodeAction covering 45+ Unity lifecycle messages.
- Add string completions for Tags, Layers, Sorting Layers, Scenes, Input Axes, Coroutines, and `Invoke` targets, version-matched `docs.unity3d.com` lookup, and on-demand `Microsoft.Unity.Analyzers` installation.

## [0.4.0] - 2026-12-18
- Add an authenticated loopback IPC bridge (`127.0.0.1` + `Library/Monocle/bridge.json`) that triggers background `AssetDatabase.Refresh()` and `.csproj` updates on script/manifest changes without switching windows.
- Add Play, Pause, and Step status bar controls synced with the active Unity Editor.
- Add a **Unity Console** panel streaming live Editor logs with severity filters, search, collapse, clear-on-play, and clickable stack traces across `Assets/` and `Packages/`.
- Add a native `Unity Tests` runner (`MoritzWundke.Monocle.Editor.Testing` + VS Code `TestController`) for offline discovery and live EditMode/PlayMode test execution and debugging.

## [0.3.0] - 2026-12-18
- Automatically move or delete paired `.meta` files when renaming or deleting assets across `Assets/` and editable UPM packages in the IDE, plus an orphan `.meta` check command.
- Add `monocle.upmView.showProjectFolders` to display `Assets`, `Packages`, and `ProjectSettings` in one tree with `.asmdef` and `.asmref` folder badges.
- Add UPM package add/remove/un-embed actions and one-click `Samples~` import into `Assets/Samples/`.

## [0.2.0] - 2026-12-17
- Add **New Unity** scaffolding menus for Runtime, Editor, EditMode Test, and PlayMode Test `.asmdef` files, `.asmref` files, new UPM packages, and namespace-aware C#, Shader, and UI Toolkit templates.
- Add `.asmdef` and `.asmref` GUID inlay hints, Go-to-Definition, hover details, reference autocomplete, Name/GUID conversion, and JSON schemas.
- Report `.asmdef` diagnostics and Quick Fixes for filename mismatches, duplicate or circular references, Editor platform leaks, unresolved GUIDs, and missing `package.json` dependencies.
- Include `.asmdef` metadata and `.meta` GUIDs in `Library/Monocle/upm-packages.json` (schema v2).

## [0.1.0] - 2026-12-08
- Add the `UPM Packages` Explorer view showing `Embedded`, `Local`, `Registry`, `Git`, `LocalTarball`, `BuiltIn`, and module packages with dependency trees, `.meta` hiding, and `*~` folder indicators.
- Mark read-only packages with lock badges and `files.readonlyInclude` rules, with a one-click **Embed Copy into `Packages/`** action.
- Register package Git repositories headlessly through `vscode.git` instead of duplicating `[UPM-Git]` workspace folders.
- Export `Library/Monocle/upm-packages.json` from Unity with offline fallback to `manifest.json` and `packages-lock.json`.

## [0.0.1] - 2026-11-13
- Initial release of Monocle (`com.moritzwundke.monocle`).
- Automatic `.code-workspace` generation and non-destructive syncing for local and embedded UPM packages.
- Automatic Git repository root discovery for monorepo/subfolder packages.
- Support for Unity 6 `.slnx` and `.sln` solutions with C# Dev Kit diagnostics.
