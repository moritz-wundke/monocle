# Monocle (`com.moritzwundke.monocle`)

[![openupm](https://img.shields.io/npm/v/com.moritzwundke.monocle?label=openupm&registry_uri=https://package.openupm.com)](https://openupm.com/packages/com.moritzwundke.monocle/)
[![Docs](https://img.shields.io/badge/docs-GitHub%20Pages-0ea5e9)](https://moritz-wundke.github.io/monocle/)
[![Unity](https://img.shields.io/badge/Unity-2021.3%2B%20%7C%206-000000?logo=unity)](https://unity.com/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://github.com/moritz-wundke/monocle/blob/main/LICENSE.md)

**Super-powered Unity integration for modern code editors. Gives you a complete vision over your project.**

Monocle connects Unity with your favorite code editor—**Antigravity, GrokCode, Cursor, Windsurf, VSCodium, Visual Studio Code, RSCode**, **Zed**, or any custom IDE via Monocle's extensible `IMonocleIdeBackend` plugin assemblies—driven automatically from Unity's **External Script Editor** setting (`Edit > Preferences > External Tools`), so you can see, navigate, search, and manage your entire Unity project without blind spots.

**[Documentation & Guides →](https://moritz-wundke.github.io/monocle/)** *(offline source in [`Documentation~/`](./Documentation~/docs/index.md))*

![Monocle IDE Integration Overview](./Documentation~/static/img/screenshots/workspace-overview.png)

## Per-IDE Usage Guides

- **[Installation & Setup](./Documentation~/docs/installation.md)** — OpenUPM / Git installation, VSIX & Zed setup, External Tools configuration, and `Microsoft.Unity.Analyzers`.
- **[Supported IDEs, Feature Matrix & Per-IDE Setup](./Documentation~/docs/supported-ides.mdx)** — Feature comparison and step-by-step setup for VS Code, RSCode, Antigravity, Cursor, Windsurf, GrokCode, VSCodium, Zed, and the Neovim plugin sample.
- **[Getting Started & Workspace Sync](./Documentation~/docs/getting-started.md)** — Automatic `.code-workspace` & `.zed/` sync, Unity 6 `.slnx` / `.sln`, and Unity debugger setup.
- **Feature Guides by IDE (VS Code & VSIX Editors · Zed):**
  - **UPM Packages, Explorer / Worktree Hub & `.meta` Protection:** [VS Code & VSIX](./Documentation~/docs/guides/vscode/upm-and-unity-explorer.md) · [Zed](./Documentation~/docs/guides/zed/upm-and-unity-explorer.md)
  - **Package Lifecycle, Read-Only Protection & `Samples~`:** [VS Code & VSIX](./Documentation~/docs/guides/vscode/package-lifecycle-and-samples.md) · [Zed](./Documentation~/docs/guides/zed/package-lifecycle-and-samples.md)
  - **Multi-Repo Git Integration:** [VS Code & VSIX](./Documentation~/docs/guides/vscode/multi-repo-git.md) · [Zed](./Documentation~/docs/guides/zed/multi-repo-git.md)
  - **Unity Scaffolding, Snippets & Templates:** [VS Code & VSIX](./Documentation~/docs/guides/vscode/scaffolding-and-templates.md) · [Zed](./Documentation~/docs/guides/zed/scaffolding-and-templates.md)
  - **`.asmdef`, `.asmref` & JSON Schema Intelligence:** [VS Code & VSIX](./Documentation~/docs/guides/vscode/asmdef-intelligence.md) · [Zed](./Documentation~/docs/guides/zed/asmdef-intelligence.md)
  - **Live Unity Bridge, Play Mode, Console & Test Runner:** [VS Code & VSIX](./Documentation~/docs/guides/vscode/live-bridge-console-and-tests.md) · [Zed](./Documentation~/docs/guides/zed/live-bridge-console-and-tests.md)
  - **Scene & Prefab YAML Usages, Roslyn & Unity C# Intelligence:** [VS Code & VSIX](./Documentation~/docs/guides/vscode/yaml-usages-and-csharp-intelligence.md) · [Zed](./Documentation~/docs/guides/zed/yaml-usages-and-csharp-intelligence.md)
  - **AI Agents, Built-in MCP Server, UPM `Skills~` & Unity CLI:** [VS Code & VSIX](./Documentation~/docs/guides/vscode/ai-agents-mcp-and-unity-cli.md) · [Zed](./Documentation~/docs/guides/zed/ai-agents-mcp-and-unity-cli.md)
  - **Unity Style Guides, Multi-Agent Rules & Rigor Verification:** [VS Code & VSIX](./Documentation~/docs/guides/vscode/style-guides-and-verification.md) · [Zed](./Documentation~/docs/guides/zed/style-guides-and-verification.md)
- **[Multi-IDE Architecture, Custom IDE Plugins & Neovim Sample](./Documentation~/docs/guides/multi-ide-and-plugins.md)** — Automatic routing from Unity External Tools, graceful **Dormant Mode**, the importable **Neovim (`Samples~/NeovimIdePlugin`)** plugin sample, and custom `IMonocleIdeBackend` assemblies.
- **[API, Settings & Commands Reference](./Documentation~/docs/api-reference.md)** — Full `Monocle.json`, C# API, MCP tools, Schema v2, NDJSON IPC protocol, and IDE command reference.

## Features

- **Complete Project & Package Explorer:** Browse *every* package in your Unity project from a dedicated **UPM Packages** view in your IDE—local, embedded, registry, Git, tarball, transitive dependencies, and built-in Unity modules—or toggle **Unity Explorer Mode** to browse `Assets/`, `Packages`, and `ProjectSettings/` together with `.asmdef` / `.asmref` folder boundary badges. Inspect dependency trees, search within any package, hide `.meta` noise, spot ignored folders (`Samples~`, `Documentation~`), and rename or delete files anywhere in `Assets/` or editable packages with automatic workspace-wide `.meta` file syncing and orphan `.meta` auditing.
- **Read-Only Protection, Embed / Un-Embed & Full UPM Lifecycle:** Instantly see which packages are editable and which are managed by Unity. Cached and built-in packages are marked with lock badges and protected from accidental edits in your editor, with one-click **Embed Copy into `Packages/`**, **Un-Embed Package** (restore managed version), **Search Unity Registry & OpenUPM** (via live `UnityEditor.PackageManager.Client` resolution with automatic OpenUPM `scopedRegistries` setup), **Add / Remove UPM Dependencies** (Registry, Git URL, or Local `file:`), and one-click **Import Sample from `Samples~`** into `Assets/Samples/`.
- **Clean Multi-Repo Git Integration:** Develop local packages and Git monorepos without duplicate workspace folders cluttering your sidebar. Monocle automatically connects your editable packages' Git repositories to your IDE's Source Control panel so diffs, blame, branch status, and package-level Git actions (*Stage Package Changes*, *Checkout Branch*, *Open Terminal at Repository Root*) just work.
- **Unity Scaffolding, Assemblies & Templates (`New Unity`):** Right-click any folder in `Assets/` or an editable UPM package to scaffold **Runtime, Editor, EditMode Test, and PlayMode Test `.asmdef` assemblies** (with sibling & TestRunner references pre-wired), **`.asmref` files**, **full UPM packages** (Embedded or external Local `file:`), and **20 namespace-aware C#, Shader, and UI Toolkit templates** (`MonoBehaviour`, `ScriptableObject`, `EditorWindow`, `CustomEditor`, `PropertyDrawer`, NUnit test fixtures, URP shaders, `.uxml`/`.uss`).
- **First-Class `.asmdef` & `package.json` Intelligence:** Inline resolved assembly names next to `"GUID:..."` references, `Cmd+Click` / `Ctrl+Click` navigation and rich hover cards across `.asmdef`, `.asmref`, and `package.json`, a `+ Add / Manage Assembly References` CodeLens picker, bundled JSON schemas, and live inspections for name mismatches, circular references, Editor/Runtime platform leaks, and missing UPM `package.json` dependencies.
- **Live Unity Editor Bridge, Play Mode, Console & Test Runner:** Zero-dependency loopback IPC connects your IDE directly to the running Unity Editor—triggering background `AssetDatabase.Refresh()` and `.csproj` regeneration without `Cmd+Tab`, controlling **Play / Pause / Step** from the status bar, streaming logs to an interactive **Unity Console** panel with clickable stack traces (even into external `file:` packages), highlighting assets inside Unity, and running or debugging **EditMode & PlayMode NUnit tests** from inline C# gutter icons and the native Testing sidebar.
- **Scene / Prefab YAML Usages & Unity C# Intelligence:** Background worker-thread YAML indexing shows live **Scene & Prefab usage CodeLenses** (`4 asset usages (1 Scene, 3 Prefabs)` and `UnityEvent` callbacks) with one-click Hierarchy GameObject highlighting in Unity, safe **`[FormerlySerializedAs]`** field renaming, a **Generate Unity Event Functions** QuickPick, implicit `Unity event` hints, `TagManager` / `EditorBuildSettings` / `InputManager` / Coroutine magic-string completions, version-matched offline/online **Unity Scripting Reference** links, and one-click **`Microsoft.Unity.Analyzers`** Roslyn `.csproj` integration.
- **Unity Style Guides, UPM `MonocleStyle~` Packs, Multi-Agent Fan-Out & Rigor Verification:** One-click single-project initialization (`unity-modern` or `minimal`) or zero-touch studio-wide inheritance from any UPM package shipping a `MonocleStyle~/monocle.style.json` pack. Compiles one canonical spec non-destructively into `.editorconfig`, `Monocle.globalconfig` (`is_global = true`), `AGENTS.md`, `CLAUDE.md` (`@AGENTS.md`), `.cursor/rules/monocle-unity-style.mdc`, `.windsurf/rules/monocle-style.md`, `.github/copilot-instructions.md`, and `.gitignore` shims; scopes Roslyn `<Analyzer>` and `<EditorConfigFiles>` strictly to editable `.csproj` assemblies (skipping `Library/PackageCache`); and exports `.monocle/topology.json` for unified `.meta`/namespace/Roslyn/[Rigor](https://moritz-wundke.github.io/rigor/) (`unity_verify_style`) verification.
- **Seamless Parallel Copy-on-Write Worktrees (`unity-worktree-cow` / `uwt`):** Spin up instant parallel Git worktrees with `Library/` block-cloned on macOS APFS, Windows 11 ReFS Dev Drive, or Linux `btrfs`/`XFS`/`ZFS`. Monocle fences `Library/Monocle/bridge.json` per worktree via canonical `projectRootHash`, sanitizes `.code-workspace`, `.zed/`, MCP configs, and `.monocle/topology.json` in `< 200 ms` via `monocle-mcp.js --worktree-init`, write-guards unbranched external `file:` UPM packages shared across sibling worktrees (`[SHARED-WT 🔒]` / `MONOCLE001`), diagnoses CoW & golden drift (`UWT001–UWT004`), coordinates graceful Editor save → quit → `uwt seed` → reopen in one click, and wires Cursor (`.cursor/worktrees.json`) and Claude Code (`WorktreeCreate`) hooks non-destructively.
- **Zero-Config AI Agents, Built-in MCP Server, UPM `Skills~` Harvester & Unity CLI Bridge:** Automatically syncs a zero-dependency **`monocle-unity` MCP server** (`Library/Monocle/mcp/monocle-mcp.js`, 14 tools + resources + prompts supporting **Unity 2021.3+ through Unity 6**), generates an authoritative **Agent Project & UPM Context Map** (`Library/Monocle/agent-context.md`), wires workspace MCP configs (`.agents/plugins/monocle-unity/`, `.mcp.json`, `.cursor/mcp.json`, `.vscode/mcp.json`), harvests `SKILL.md` skills shipped inside UPM packages (`Skills~/`, `.agents/skills/`) into `.agents/skills/`, and auto-detects the official **`unity` CLI** & **`com.unity.pipeline`** with built-in **Safe Mode** compile-error diagnostics.
- **Automatic Multi-IDE Workspace, C# & Debugger Sync + Live Project Settings Dashboard (VS Code Forks, RSCode, Zed & Extensible Plugin Assemblies):** Automatically adapts to your selected **External Script Editor** in Unity (`Preferences > External Tools`, `Project Settings > Monocle`, & `Preferences > Monocle`). Includes a full **`Edit > Project Settings > Monocle`** dashboard showing live project health, what tools/extensions/packages are installed (with version checks), what needs to re-run after config or manifest changes, one-click action execution with inline diagnostic reports, and visual editing of `ProjectSettings/Monocle.json`. Delivers full `.code-workspace` + `monocle-vscode` `.vsix` parity for **VS Code, Cursor, Windsurf, Antigravity, GrokCode, VSCodium**, and **RSCode** (with Open VSX C# / DotRush support and automatic `IExternalCodeEditor` registration); headless/native `.zed/settings.json`, `.zed/debug.json`, `.zed/tasks.json`, `monocle-unity` MCP `context_servers`, and multi-root CLI package worktrees for **Zed**; non-destructive **Dormant Mode** pause when switching to Rider / Visual Studio / unsupported editors; and `TypeCache`-discovered **`IMonocleIdeBackend` plugin assemblies** so studios can add new IDEs without modifying core code.

## Installation

### 1. Unity Package

#### Option A — Via OpenUPM (Recommended)
Install with [openupm-cli](https://github.com/openupm/openupm-cli):

```bash
openupm add com.moritzwundke.monocle
```

Or add the OpenUPM scoped registry to your Unity project's `Packages/manifest.json`:

```json
{
  "scopedRegistries": [
    {
      "name": "package.openupm.com",
      "url": "https://package.openupm.com",
      "scopes": [
        "com.moritzwundke.monocle"
      ]
    }
  ],
  "dependencies": {
    "com.moritzwundke.monocle": "0.8.0"
  }
}
```

#### Option B — Via UPM Git URL
Add directly to your Unity project's `Packages/manifest.json`:

```json
"com.moritzwundke.monocle": "https://github.com/moritz-wundke/monocle.git#v0.8.0"
```

### 2. Companion IDE Extension (VS Code Forks & RSCode)
In Unity, open **Edit > Project Settings > Monocle** and click **Install / Update Extension** (or run **Assets > Monocle > Install or Update IDE Extension**). For VSIX editors, Monocle automatically packages `VSCodeExtension~` into a `.vsix` and installs it into your configured External Script Editor (**RSCode**, **Antigravity**, **GrokCode**, **Cursor**, **Windsurf**, **VSCodium**, or **VS Code**); when **Zed** is selected, it installs the precompiled `monocle-unity` (`wasm32-wasip2`) extension directly into Zed with zero Rust requirement and syncs `.zed/*` (or `.nvim.lua` when using the **Neovim** sample)—see **[Supported IDEs, Feature Matrix & Setup](./Documentation~/docs/supported-ides.mdx)** for full per-IDE instructions.

### Configuration & Project Health Dashboard
Open **Edit > Project Settings > Monocle** (or **Assets > Monocle > Monocle Project Settings...**) to inspect installed tools/packages, see what needs to re-run, run any Monocle action or inline diagnostic report, and edit `ProjectSettings/Monocle.json` visually (or click **Open Monocle.json** to edit raw JSON):

```json
{
  "autoSyncOnSlnGeneration": true,
  "includeEmbeddedPackages": true,
  "includeReadOnlyPackages": true,
  "includeTransitivePackages": true,
  "includeUnityModules": false,
  "registerGitRepositories": true,
  "registerGitRepositoriesWithoutRemotes": false,
  "enforceReadOnlyPackages": true,
  "injectUnityAttachLaunchConfig": true,
  "enableLiveBridge": true,
  "enableUnityRoslynAnalyzers": true,
  "enableAgentIntegration": true,
  "autoConfigureMcp": true,
  "harvestPackageSkills": true,
  "autoConfigureUnityCli": true,
  "excludedPackages": [
    "com.moritzwundke.monocle"
  ],
  "styleGuide": {
    "enabled": false,
    "autoActivateOnStylePack": true,
    "preset": "unity-modern",
    "discoverFromUpmPackages": true
  }
}
```
