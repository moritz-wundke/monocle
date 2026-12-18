# Monocle (`com.moritzwundke.monocle`)

[![openupm](https://img.shields.io/npm/v/com.moritzwundke.monocle?label=openupm&registry_uri=https://package.openupm.com)](https://openupm.com/packages/com.moritzwundke.monocle/)
[![Docs](https://img.shields.io/badge/docs-GitHub%20Pages-0ea5e9)](https://moritz-wundke.github.io/monocle/)
[![Unity](https://img.shields.io/badge/Unity-2021.3%2B%20%7C%206-000000?logo=unity)](https://unity.com/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://github.com/moritz-wundke/monocle/blob/main/LICENSE.md)

**Super-powered Unity integration for modern code editors. Gives you a complete vision over your project.**

Monocle connects Unity with your favorite code editor—**Antigravity, GrokCode, Cursor, Windsurf, VSCodium, Visual Studio Code**, or any VSIX / `.code-workspace`-compatible IDE—through two lightweight companion pieces: a Unity Editor package (`com.moritzwundke.monocle`) and a companion IDE extension (`monocle-vscode`), so you can see, navigate, search, and manage your entire Unity project without blind spots.

**[Documentation & Guides →](https://moritz-wundke.github.io/monocle/)** *(offline source in [`Documentation~/`](./Documentation~/docs/index.md))*

## Features

- **Complete Project & Package Explorer:** Browse *every* package in your Unity project from a dedicated **UPM Packages** view in your IDE—local, embedded, registry, Git, tarball, transitive dependencies, and built-in Unity modules—or toggle **Unity Explorer Mode** to browse `Assets/`, `Packages`, and `ProjectSettings/` together with `.asmdef` / `.asmref` folder boundary badges. Inspect dependency trees, search within any package, hide `.meta` noise, spot ignored folders (`Samples~`, `Documentation~`), and rename or delete files anywhere in `Assets/` or editable packages with automatic workspace-wide `.meta` file syncing and orphan `.meta` auditing.
- **Read-Only Protection, Embed / Un-Embed & Full UPM Lifecycle:** Instantly see which packages are editable and which are managed by Unity. Cached and built-in packages are marked with lock badges and protected from accidental edits in your editor, with one-click **Embed Copy into `Packages/`**, **Un-Embed Package** (restore managed version), **Search Unity Registry & OpenUPM** (via live `UnityEditor.PackageManager.Client` resolution with automatic OpenUPM `scopedRegistries` setup), **Add / Remove UPM Dependencies** (Registry, Git URL, or Local `file:`), and one-click **Import Sample from `Samples~`** into `Assets/Samples/`.
- **Clean Multi-Repo Git Integration:** Develop local packages and Git monorepos without duplicate workspace folders cluttering your sidebar. Monocle automatically connects your editable packages' Git repositories to your IDE's Source Control panel so diffs, blame, branch status, and package-level Git actions (*Stage Package Changes*, *Checkout Branch*, *Open Terminal at Repository Root*) just work.
- **Unity Scaffolding, Assemblies & Templates (`New Unity`):** Right-click any folder in `Assets/` or an editable UPM package to scaffold **Runtime, Editor, EditMode Test, and PlayMode Test `.asmdef` assemblies** (with sibling & TestRunner references pre-wired), **`.asmref` files**, **full UPM packages** (Embedded or external Local `file:`), and **18+ namespace-aware C#, Shader, and UI Toolkit templates** (`MonoBehaviour`, `ScriptableObject`, `EditorWindow`, `CustomEditor`, `PropertyDrawer`, NUnit test fixtures, URP shaders, `.uxml`/`.uss`).
- **First-Class `.asmdef` & `package.json` Intelligence:** Inline resolved assembly names next to `"GUID:..."` references, `Cmd+Click` / `Ctrl+Click` navigation and rich hover cards across `.asmdef`, `.asmref`, and `package.json`, a `+ Add / Manage Assembly References` CodeLens picker, bundled JSON schemas, and live inspections for name mismatches, circular references, Editor/Runtime platform leaks, and missing UPM `package.json` dependencies.
- **Live Unity Editor Bridge, Play Mode, Console & Test Runner:** Zero-dependency loopback IPC connects your IDE directly to the running Unity Editor—triggering background `AssetDatabase.Refresh()` and `.csproj` regeneration without `Cmd+Tab`, controlling **Play / Pause / Step** from the status bar, streaming logs to an interactive **Unity Console** panel with clickable stack traces (even into external `file:` packages), highlighting assets inside Unity, and running or debugging **EditMode & PlayMode NUnit tests** from inline C# gutter icons and the native Testing sidebar.
- **Scene / Prefab YAML Usages & Unity C# Intelligence:** Background worker-thread YAML indexing shows live **Scene & Prefab usage CodeLenses** (`4 asset usages (1 Scene, 3 Prefabs)` and `UnityEvent` callbacks) with one-click Hierarchy GameObject highlighting in Unity, safe **`[FormerlySerializedAs]`** field renaming, a **Generate Unity Event Functions** QuickPick, implicit `Unity event` hints, `TagManager` / `EditorBuildSettings` / `InputManager` / Coroutine magic-string completions, version-matched offline/online **Unity Scripting Reference** links, and one-click **`Microsoft.Unity.Analyzers`** Roslyn `.csproj` integration.
- **Zero-Config AI Agents, Built-in MCP Server, UPM `Skills~` Harvester & Unity CLI Bridge:** Automatically syncs a zero-dependency **`monocle-unity` MCP server** (`Library/Monocle/mcp/monocle-mcp.js`, supporting **Unity 2021.3+ through Unity 6**), generates an authoritative **Agent Project & UPM Context Map** (`Library/Monocle/agent-context.md`), wires workspace MCP configs (`.agents/plugins/monocle-unity/`, `.mcp.json`, `.cursor/mcp.json`, `.vscode/mcp.json`), harvests `SKILL.md` skills shipped inside UPM packages (`Skills~/`, `.agents/skills/`) into `.agents/skills/`, and auto-detects the official **`unity` CLI** & **`com.unity.pipeline`** with built-in **Safe Mode** compile-error diagnostics.
- **Automatic Workspace, C# & Debugger Sync:** Keeps your `.code-workspace`, C# solution (`.sln` and Unity 6 `.slnx`), Quick Open (`Ctrl+P` / `Cmd+P`) search paths, and **"Attach to Unity Editor"** debugger setup automatically in sync whenever packages or scripts change—plus built-in diagnostics for C# Dev Kit.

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
    "com.moritzwundke.monocle": "0.6.0"
  }
}
```

#### Option B — Via UPM Git URL
Add directly to your Unity project's `Packages/manifest.json`:

```json
"com.moritzwundke.monocle": "https://github.com/moritz-wundke/monocle.git#v0.6.0"
```

### 2. Companion IDE Extension
In Unity, run **Assets > Monocle > Install or Update IDE Extension** (automatically packages `VSCodeExtension~` into a `.vsix` and installs it into your configured External Script Editor and detected IDEs such as Antigravity, GrokCode, Cursor, Windsurf, VSCodium, and VS Code).

### Configuration
Run **Assets > Monocle > Create or Edit Config** in Unity to customize `ProjectSettings/Monocle.json`:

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
  ]
}
```
