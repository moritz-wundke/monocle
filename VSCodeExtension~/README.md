# Monocle (`monocle-vscode`)

Companion extension for the `com.moritzwundke.monocle` Unity package. Provides UPM package management, `.asmdef` tooling, live Editor controls, YAML scene usage indexing, style verification, Copy-on-Write worktree workflows, and MCP agent setup for **VS Code**, **RSCode**, **Antigravity**, **Cursor**, **Windsurf**, **GrokCode**, **VSCodium**, and compatible editors.

## Features

- **UPM & Unity Explorer:** Browse direct, transitive, and built-in UPM packages or switch to Unity Explorer Mode (`Assets`, `Packages`, `ProjectSettings`) with `.asmdef` badges, dependency navigation, scoped search, `.meta` hiding, and automatic `.meta` sync on rename/delete.
- **Package Lifecycle & Read-Only Locks:** Lock cached and built-in packages via `files.readonlyInclude`, search Unity Registry and OpenUPM, add or remove dependencies, embed or un-embed packages, and import `Samples~` into `Assets/Samples/`.
- **Multi-Repo Git & CoW Worktrees (`uwt`):** Headlessly register editable package Git repositories without duplicate workspace folders. Create, switch, seed, and diagnose parallel [`unity-worktree-cow`](https://github.com/Unity-Technologies/unity-worktree-cow) Git worktrees with per-worktree IPC isolation and shared `file:` package write-locks.
- **Scaffolding & Templates (`New Unity`):** Create Runtime, Editor, EditMode Test, and PlayMode Test `.asmdef` files, `.asmref` links, Embedded or Local UPM packages, and 20 namespace-aware C#, Shader, and UI Toolkit files.
- **`.asmdef` & `package.json` Tooling:** Inline GUID-to-assembly inlay hints, Go-to-Definition, hover cards, reference picker, JSON schema validation, Name/GUID converters, and cross-package dependency Quick Fixes.
- **Live Unity Bridge, Console & Test Runner:** Run background `AssetDatabase.Refresh()` and `.csproj` updates on structural changes, control Play / Pause / Step from the status bar, stream Unity Console logs with clickable stack traces, and run or debug EditMode and PlayMode NUnit tests.
- **YAML Usages & C# Tools:** View Scene, Prefab, and `UnityEvent` usage CodeLenses (click to highlight GameObjects in Unity), rename serialized fields with `[FormerlySerializedAs]`, generate Unity lifecycle methods, complete `ProjectSettings` strings, open version-matched Unity Docs, and install `Microsoft.Unity.Analyzers`.
- **Style Guides & Rigor Verification:** Initialize `unity-modern` / `minimal` presets or inherit UPM `MonocleStyle~` packs across `.editorconfig` and multi-agent rules (`AGENTS.md`, `CLAUDE.md`, `.cursor/rules`, Windsurf, Copilot), and verify `.meta` pairing, assembly boundaries, and [Rigor](https://moritz-wundke.github.io/rigor/) rules.
- **AI Agents, MCP Server & `Skills~`:** Auto-syncs `Library/Monocle/mcp/monocle-mcp.js` (14 tools for Unity 2021.3–6), `Library/Monocle/agent-context.md`, workspace MCP configs, harvested UPM `Skills~`, and official `unity` CLI diagnostics.

## Documentation

Full setup and per-editor guides: **[https://moritz-wundke.github.io/monocle/](https://moritz-wundke.github.io/monocle/)**
