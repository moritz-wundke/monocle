# Monocle (`com.moritzwundke.monocle`)

[![openupm](https://img.shields.io/npm/v/com.moritzwundke.monocle?label=openupm&registry_uri=https://package.openupm.com)](https://openupm.com/packages/com.moritzwundke.monocle/)
[![Docs](https://img.shields.io/badge/docs-GitHub%20Pages-0ea5e9)](https://moritz-wundke.github.io/monocle/)
[![Unity](https://img.shields.io/badge/Unity-2021.3%2B%20%7C%206-000000?logo=unity)](https://unity.com/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://github.com/moritz-wundke/monocle/blob/main/LICENSE.md)

Unity workspace, package, language, and AI agent integration for **VS Code**, **RSCode**, **Antigravity**, **Cursor**, **Windsurf**, **GrokCode**, **VSCodium**, **Zed**, and custom IDEs.

Monocle follows Unity's **External Script Editor** setting (`Edit > Preferences > External Tools`) to keep your workspace configuration, UPM packages, `.asmdef` assemblies, Roslyn analyzers, style guides, and MCP tools synchronized.

**[Documentation & Guides →](https://moritz-wundke.github.io/monocle/)** *(source in [`Documentation~/`](./Documentation~/docs/index.md))*

![Monocle IDE Integration Overview](./Documentation~/static/img/screenshots/workspace-overview.png)

## Documentation

- **[Installation](./Documentation~/docs/installation.md)** — OpenUPM and Git setup, IDE extensions, External Tools, and `Microsoft.Unity.Analyzers`.
- **[Supported IDEs & Setup](./Documentation~/docs/supported-ides.mdx)** — Feature matrix and setup guides for VS Code forks, RSCode, Zed, and the Neovim sample.
- **[Getting Started](./Documentation~/docs/getting-started.md)** — Workspace sync, Unity 6 `.slnx` / `.sln` solutions, and debugger attachment.
- **Usage Guides ([VS Code & VSIX](./Documentation~/docs/guides/index.mdx) · [Zed](./Documentation~/docs/guides/index.mdx)):**
  - **UPM Packages, Explorer & `.meta` Sync:** [VS Code & VSIX](./Documentation~/docs/guides/vscode/upm-and-unity-explorer.md) · [Zed](./Documentation~/docs/guides/zed/upm-and-unity-explorer.md)
  - **Package Lifecycle, Read-Only Locks & `Samples~`:** [VS Code & VSIX](./Documentation~/docs/guides/vscode/package-lifecycle-and-samples.md) · [Zed](./Documentation~/docs/guides/zed/package-lifecycle-and-samples.md)
  - **Multi-Repo Git & Parallel Worktrees (`uwt`):** [VS Code & VSIX](./Documentation~/docs/guides/vscode/multi-repo-git.md) · [Zed](./Documentation~/docs/guides/zed/multi-repo-git.md)
  - **Scaffolding, Snippets & Templates:** [VS Code & VSIX](./Documentation~/docs/guides/vscode/scaffolding-and-templates.md) · [Zed](./Documentation~/docs/guides/zed/scaffolding-and-templates.md)
  - **`.asmdef`, `.asmref` & JSON Schemas:** [VS Code & VSIX](./Documentation~/docs/guides/vscode/asmdef-intelligence.md) · [Zed](./Documentation~/docs/guides/zed/asmdef-intelligence.md)
  - **Live Bridge, Play Mode, Console & Test Runner:** [VS Code & VSIX](./Documentation~/docs/guides/vscode/live-bridge-console-and-tests.md) · [Zed](./Documentation~/docs/guides/zed/live-bridge-console-and-tests.md)
  - **YAML Asset Usages, Roslyn & C# Tools:** [VS Code & VSIX](./Documentation~/docs/guides/vscode/yaml-usages-and-csharp-intelligence.md) · [Zed](./Documentation~/docs/guides/zed/yaml-usages-and-csharp-intelligence.md)
  - **AI Agents, MCP Server, `Skills~` & Unity CLI:** [VS Code & VSIX](./Documentation~/docs/guides/vscode/ai-agents-mcp-and-unity-cli.md) · [Zed](./Documentation~/docs/guides/zed/ai-agents-mcp-and-unity-cli.md)
  - **Style Guides, Agent Rules & Rigor Verification:** [VS Code & VSIX](./Documentation~/docs/guides/vscode/style-guides-and-verification.md) · [Zed](./Documentation~/docs/guides/zed/style-guides-and-verification.md)
- **[Custom IDE Plugins & Neovim Sample](./Documentation~/docs/guides/multi-ide-and-plugins.md)** — `IMonocleIdeBackend` architecture, Dormant Mode, and `Samples~/NeovimIdePlugin`.
- **[API, Settings & Commands Reference](./Documentation~/docs/api-reference.md)** — `Monocle.json`, C# API, MCP tools, schemas, diagnostics, and IDE commands.

## Features

- **UPM & Unity Explorer:** Browse local, embedded, registry, Git, transitive, and built-in packages, or enable Unity Explorer Mode (`Assets`, `Packages`, `ProjectSettings`) with `.asmdef` badges, scoped search, `.meta` hiding, and automatic `.meta` file sync on rename/delete.
- **Package Lifecycle & Read-Only Locks:** Lock `Library/PackageCache` and `BuiltInPackages` against accidental edits, search Unity Registry and OpenUPM, add or remove dependencies, embed or un-embed packages, and import `Samples~` into `Assets/Samples/`.
- **Multi-Repo Git & Copy-on-Write Worktrees (`uwt`):** Register external `file:` package repositories in Source Control without duplicate workspace folders. Orchestrate parallel [`unity-worktree-cow`](https://github.com/Unity-Technologies/unity-worktree-cow) Git worktrees with per-worktree IPC isolation, fast `--worktree-init` sanitization, shared `file:` package write-locks (`[SHARED-WT 🔒]`), `uwt seed` snapshots, and Cursor / Claude Code hooks.
- **Scaffolding & Package Wizard:** Create Runtime, Editor, EditMode Test, and PlayMode Test `.asmdef` files, `.asmref` files, new UPM packages, and 20 namespace-aware C#, Shader, and UI Toolkit templates.
- **`.asmdef` & `package.json` Tooling:** Inline GUID-to-assembly inlay hints, Go-to-Definition, hover details, reference picker, Name/GUID conversion, JSON schemas, and diagnostics for cycles, platform leaks, and missing UPM dependencies.
- **Live Editor Bridge, Console & Test Runner:** Trigger background `AssetDatabase.Refresh()` and `.csproj` updates on structural changes, control Play / Pause / Step, stream Unity Console logs with clickable stack traces, and run or debug EditMode and PlayMode NUnit tests.
- **Scene/Prefab YAML Usages & C# Tools:** Index Force-Text scenes, prefabs, and `UnityEvent` callbacks on a background worker with click-to-highlight in Unity. Includes `[FormerlySerializedAs]` field renames, Unity event generators, `ProjectSettings` string completions, Unity Scripting Reference links, and `Microsoft.Unity.Analyzers`.
- **Style Guides & Verification:** Apply built-in C# presets (`unity-modern`, `minimal`) or UPM `MonocleStyle~` packs across `.editorconfig`, `AGENTS.md`, `CLAUDE.md`, Cursor, Windsurf, and Copilot rules. Injects Roslyn analyzers into editable `.csproj` files only and exports `.monocle/topology.json` for `MONOCLE001`–`MONOCLE005` and [Rigor](https://moritz-wundke.github.io/rigor/) checks.
- **AI Agents, MCP Server & `Skills~`:** Syncs a standalone Node.js `monocle-unity` MCP server (`Library/Monocle/mcp/monocle-mcp.js`, 14 tools for Unity 2021.3–6), generates `Library/Monocle/agent-context.md`, harvests `SKILL.md` files from UPM packages into `.agents/skills/`, and integrates `unity` CLI + `com.unity.pipeline`.
- **Multi-IDE Routing & Project Settings UI:** Routes automatically across VS Code forks, RSCode, Zed, Dormant Mode (Rider / Visual Studio), and custom `TypeCache`-discovered `IMonocleIdeBackend` assemblies, managed from **Edit > Project Settings > Monocle**.

## Installation

### 1. Unity Package

#### OpenUPM (Recommended)

```bash
openupm add com.moritzwundke.monocle
```

Or add the OpenUPM scoped registry to `Packages/manifest.json`:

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

#### UPM Git URL

Add to `Packages/manifest.json`:

```json
"com.moritzwundke.monocle": "https://github.com/moritz-wundke/monocle.git#v0.8.0"
```

### 2. Companion IDE Extension

In Unity, open **Edit > Project Settings > Monocle** and click **Install / Update Extension** (or run **Assets > Monocle > Install or Update IDE Extension**):

- **VS Code forks & RSCode:** Builds `VSCodeExtension~` into a `.vsix` and installs it into your active External Script Editor.
- **Zed:** Installs the precompiled `monocle-unity` (`wasm32-wasip2`) extension into Zed (no Rust toolchain required) and syncs `.zed/*`.

See **[Supported IDEs & Setup](./Documentation~/docs/supported-ides.mdx)** for per-editor details.

## Configuration

Manage settings visually under **Edit > Project Settings > Monocle**, or edit `ProjectSettings/Monocle.json` directly:

```json
{
  "autoSyncOnSlnGeneration": true,
  "includeEmbeddedPackages": true,
  "includeReadOnlyPackages": true,
  "includeTransitivePackages": true,
  "includeUnityModules": false,
  "showLibraryFolder": true,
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
  "worktrees": {
    "enabled": true,
    "defaultParentDir": "..",
    "sharedLocalPackagesPolicy": "readonly"
  },
  "styleGuide": {
    "enabled": false,
    "autoActivateOnStylePack": true,
    "preset": "unity-modern",
    "discoverFromUpmPackages": true
  }
}
```
