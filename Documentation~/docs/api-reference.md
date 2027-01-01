---
id: api-reference
title: API, Settings & Commands Reference
sidebar_label: API & Config Reference
sidebar_position: 5
---

# API, Settings & Commands Reference

Complete reference for Monocle's Unity project configuration, Unity Editor menus and C# APIs, `monocle-unity` MCP tools & resources, generated index and Live NDJSON IPC schemas, `.asmdef` diagnostic codes, and all companion IDE extension settings and commands.

---

## Unity Project Configuration (`Edit > Project Settings > Monocle` & `ProjectSettings/Monocle.json`)

Open **Edit > Project Settings > Monocle** (or run **Assets > Monocle > Monocle Project Settings...**) to manage Monocle from a unified Project Settings dashboard:

- **Live Project State & Installed Components:** Shows active IDE backend & CLI launcher, installed vs. shipped `monocle-vscode` `.vsix` extension version, `com.unity.ide.visualstudio` & `.slnx`/`.sln` `.asmdef` coverage, `Microsoft.Unity.Analyzers` version, Live Bridge port & connected IDE clients, Unity Test Framework, Style Guide & UPM `MonocleStyle~` packs, Rigor CLI, Node.js, `monocle-mcp.js`, harvested skills, and official `unity` CLI / `com.unity.pipeline`.
- **Exact "Needs Re-run" Drift Detection:** Tracks fingerprints in `Library/Monocle/sync-state.json` alongside on-disk `.csproj`, `.editorconfig`, `Monocle.globalconfig`, `AGENTS.md`, and MCP config checks—highlighting which subsystems need to re-run after changing settings or manifests, with a one-click **Run All Needed Syncs** button.
- **Visual Settings Editor & Inline Diagnostics:** Edit every field of `ProjectSettings/Monocle.json` visually (with optional **Auto-run sync on change**), execute any Monocle action directly, and view/copy diagnostic reports inline without hunting through menu items or Console logs.

You can also click **Open Monocle.json** (or run **Assets > Monocle > Create or Edit Config**) to edit `ProjectSettings/Monocle.json` directly (supports standard JSON as well as `//` and `/* */` JSONC comments and trailing commas).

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
    "discoverFromUpmPackages": true,
    "stylePacks": [],
    "scope": {
      "applyToAssets": true,
      "applyToEditablePackages": true,
      "excludeReadOnlyPackages": true,
      "excludedPaths": [
        "**/*.g.cs",
        "**/*.gen.cs",
        "**/AssemblyMonoScriptTypes*.cs",
        "Assets/ThirdParty/**"
      ]
    },
    "roslyn": {
      "injectIntoEditableCsproj": true,
      "bundleUnityAnalyzers": true,
      "syncUnityEditorCompilerConfig": true,
      "enforceCodeStyleInBuild": false
    },
    "agents": {
      "mode": "detected",
      "targets": ["agents-md", "claude", "cursor", "windsurf", "copilot", "antigravity"],
      "emitPackageScopedRules": true,
      "gitIgnoreGeneratedAdapters": true
    },
    "verifier": {
      "exportTopologyManifest": true,
      "topologyPath": ".monocle/topology.json",
      "provider": "rigor",
      "rigorBinaryPath": "",
      "runOnPreCheck": true
    }
  }
}
```

| Field | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `autoSyncOnSlnGeneration` | `bool` | `true` | Automatically sync `.code-workspace` and `Library/Monocle/upm-packages.json` on editor load, UPM package registration changes, and `.sln` / `.csproj` generation. |
| `includeEmbeddedPackages` | `bool` | `true` | Mount writable `Embedded` packages (`Packages/<pkg>`) as `[UPM]` top-level workspace folders alongside external `Local` packages. |
| `includeReadOnlyPackages` | `bool` | `true` | Mount cached and built-in read-only UPM packages (`Library/PackageCache` & `BuiltInPackages`) as `[UPM] 🔒` workspace folders so they appear in Workspace Explorer and are indexed by Quick Open (`Ctrl+P`) and Find in Files (`Ctrl+Shift+F`). |
| `includeTransitivePackages` | `bool` | `true` | When `includeReadOnlyPackages` is enabled, also mount transitive UPM dependencies alongside direct `manifest.json` dependencies. |
| `includeUnityModules` | `bool` | `false` | Include built-in engine module marker folders (`com.unity.modules.*`) in `.code-workspace`. Disabled by default because module folders contain no C# source files. |
| `showLibraryFolder` | `bool` | `true` | Reveal Unity's `Library/` folder (`Library/Monocle`, `Library/PackageCache`, logs) in VS Code Explorer (overriding VSTUC's `.vscode/settings.json` `"Library/": true`) and Zed's Project Panel while still excluding heavy binary cache subfolders (`Artifacts/`, `Bee/`, `ShaderCache/`, `Il2cppBuildCache/`, etc.) from indexing and file watchers. |
| `registerGitRepositories` | `bool` | `true` | Discover enclosing Git repositories of writable UPM packages and configure `git.openRepositoryInParentFolders` + headless Source Control registration. |
| `registerGitRepositoriesWithoutRemotes` | `bool` | `false` | Include writable package Git repositories that have **no** configured Git remote in Source Control. |
| `enforceReadOnlyPackages` | `bool` | `true` | Inject `files.readonlyInclude` (`**/Library/PackageCache/**`, `**/Resources/PackageManager/BuiltInPackages/**`) and `files.readonlyExclude` (`**/Packages/**`) into `.code-workspace`. |
| `injectUnityAttachLaunchConfig` | `bool` | `true` | Ensure a `vstuc` `"Attach to Unity Editor"` launch configuration exists in `.code-workspace`. |
| `enableLiveBridge` | `bool` | `true` | Start the loopback IPC server (`MonocleBridgeServer` on `127.0.0.1`) for background `AssetDatabase.Refresh()`, Play Mode controls, live Unity Console streaming, UPM `Client` search/install, asset highlighting, and EditMode/PlayMode test execution. |
| `enableUnityRoslynAnalyzers` | `bool` | `true` | When `Library/Monocle/Analyzers/Microsoft.Unity.Analyzers.dll` is installed, automatically inject `<Analyzer Include="..." />` into editable `.csproj` assemblies (`Assets/` and writable `Embedded` / `Local` UPM packages) via `OnGeneratedCSProject`. |
| `enableAgentIntegration` | `bool` | `true` | Sync the built-in `monocle-unity` MCP server (`Library/Monocle/mcp/monocle-mcp.js`), generate `Library/Monocle/agent-context.md`, and maintain `.agents/skills/monocle-unity/SKILL.md`. |
| `autoConfigureMcp` | `bool` | `true` | Non-destructively register `monocle-unity` in `.agents/plugins/monocle-unity/mcp_config.json`, `.mcp.json`, and (when present/active) `.cursor/mcp.json` & `.vscode/mcp.json`. |
| `harvestPackageSkills` | `bool` | `true` | Scan installed UPM packages for `Skills~/<name>/SKILL.md`, `.agents/skills/<name>/SKILL.md`, `.agent/skills/<name>/SKILL.md`, `.claude/skills/<name>/SKILL.md`, or root `SKILL.md` and sync them into `.agents/skills/` with automatic cleanup when packages are removed. |
| `autoConfigureUnityCli` | `bool` | `true` | Detect the official `unity` CLI and automatically wire `unity-cli` (`unity mcp`) alongside `monocle-unity` when `com.unity.pipeline` is installed. |
| `excludedPackages` | `string[]` | `["com.moritzwundke.monocle"]` | Package names or trailing-wildcard prefixes (e.g. `"com.mycompany.internal.*"`) excluded from being mounted as `[UPM]` folders in `.code-workspace` and from missing-`.csproj` warnings. Excluded packages still appear in **UPM Packages**. |
| `styleGuide` | `StyleGuideConfig` | `{ "enabled": false, "autoActivateOnStylePack": true, "preset": "unity-modern", ... }` | Configures built-in C# style presets, UPM `MonocleStyle~` Style Pack inheritance, editable-only Roslyn `.csproj` & `Monocle.globalconfig` injection, multi-agent rule fan-out (`AGENTS.md`, `CLAUDE.md`, `.mdc`, Windsurf, Copilot), `.gitignore` shim management, and `.monocle/topology.json` + [Rigor](https://moritz-wundke.github.io/rigor/) ([GitHub](https://github.com/moritz-wundke/rigor)) verification. |

---

## Unity Editor Menu Commands

All Unity menu items live under **`Assets > Monocle`**:

| Menu Path | Action |
| :--- | :--- |
| `Assets/Monocle/Sync Workspace Now` | Immediately syncs the active IDE backend (`.code-workspace` or `.zed/*`), `Library/Monocle/upm-packages.json` (v2), Style Guides, and AI Agent artifacts. Disabled in Dormant mode. |
| `Assets/Monocle/Open Workspace in IDE` | Opens the multi-root workspace in the configured External Script Editor (`<Project>.code-workspace` for VS Code forks/RSCode, or `"<ProjectRoot>" "<ExternalEditablePkg>"...` for Zed). |
| `Assets/Monocle/Create or Edit Config` | Creates `ProjectSettings/Monocle.json` with default values if missing and opens it in the OS default editor. |
| `Assets/Monocle/Diagnose Solution & IDE Integration` | Always enabled. Reports the active `IMonocleIdeBackend` (or Dormant status), inspects `com.unity.ide.visualstudio`, checks `.slnx` / `.sln` `.asmdef` coverage, and runs IDE-specific checks (C# Dev Kit, RSCode Open VSX, or Zed `.zed/` configs). |
| `Assets/Monocle/Install or Update IDE Extension` | Enabled for VSIX-compatible backends (`VsCodeCompatibleBackend`, `RscodeBackend`). Packages `VSCodeExtension~/` into `Temp/monocle-vscode-<version>.vsix` and installs it into the active External Script Editor. |
| `Assets/Monocle/Restart Live IDE Bridge` | Rebinds `MonocleBridgeServer` on a fresh loopback port and updates `Library/Monocle/bridge.json`. |
| `Assets/Monocle/Install or Update Unity Roslyn Analyzers` | Downloads the latest stable `Microsoft.Unity.Analyzers` NuGet package into `Library/Monocle/Analyzers/Microsoft.Unity.Analyzers.dll` and regenerates `.csproj` files. |
| `Assets/Monocle/Initialize or Sync Style Guide` | Initializes or re-syncs the project's Unity Style Guide (`unity-modern` or `minimal`), UPM `MonocleStyle~` Style Packs, `.editorconfig`, `Monocle.globalconfig`, multi-agent rule files, and `.monocle/topology.json`. |
| `Assets/Monocle/Configure AI Agents & Unity CLI` | Syncs `Library/Monocle/mcp/`, `agent-context.md`, workspace MCP configs (including `.zed/settings.json` `context_servers` when Zed is used), and harvested UPM skills; offers one-click `com.unity.pipeline` installation on Unity 6+. |
| `Assets/Monocle/Diagnose AI Agents, Unity CLI & Safe Mode` | Always enabled. Logs a health report covering `monocle-mcp.js`, Node.js runtime, MCP config files, harvested skills, official `unity` CLI & `com.unity.pipeline`, and script compilation health. |
| `Assets/Monocle/Monocle Project Settings...` | Always enabled. Opens `Edit > Project Settings > Monocle` (`MonocleProjectSettingsProvider`) with the live project health & installation matrix, pending re-run detector, action runner, inline diagnostics, and visual `ProjectSettings/Monocle.json` editor. |
| `Assets/Monocle/Monocle Preferences...` | Always enabled. Opens `Edit > Preferences > Monocle` (`MonocleStatusBanner`) displaying active IDE status, loaded plugin assemblies, quick actions, and a shortcut to `Project Settings > Monocle`. |

---

## Unity C# Editor APIs & Multi-Assembly IDE Plugin Architecture

- **Core Contract & Services Assembly:** `MoritzWundke.Monocle.Editor` (`Editor/`)
- **Built-in VS Code & RSCode Module Assembly:** `MoritzWundke.Monocle.Editor.Ide.VsCode` (`Editor/Ide.VsCode/`)
- **Built-in Zed Module Assembly:** `MoritzWundke.Monocle.Editor.Ide.Zed` (`Editor/Ide.Zed/`)
- **Optional Test Runner Sub-Assembly:** `MoritzWundke.Monocle.Editor.Testing` (`Editor/Testing/`, conditionally compiled via `versionDefines` when `com.unity.test-framework` is present)
- **EditMode Unit Tests Assembly:** `MoritzWundke.Monocle.Editor.Tests` (`Tests/Editor/`, gated by `UNITY_INCLUDE_TESTS`)

### Authoring a Custom IDE Plugin Assembly (`IMonocleIdeBackend`)

> **Full Reference Sample Included:** Monocle ships a complete, working **Neovim / Neovide** plugin assembly inside `Samples~/NeovimIdePlugin/` (`MoritzWundke.Monocle.Samples.Ide.Neovim` — importable via **Window > Package Manager > Monocle > Samples** or Monocle's `Samples~` importer) featuring `.nvim.lua` `roslyn.nvim` solution pinning, `:UnityRefresh` / `:UnityTests*` commands, and single-instance `--server` RPC socket navigation.

External UPM packages or studio assemblies can add support for additional IDEs (e.g. Neovim, Helix, JetBrains Fleet) without modifying Monocle:

1. Create an Editor-only `.asmdef` referencing `"MoritzWundke.Monocle.Editor"`.
2. Implement `IMonocleIdeBackend` with a public or internal parameterless constructor. On the next domain reload, `MonocleIdeRouter` discovers it automatically via `UnityEditor.TypeCache`, orders it by `Priority` (descending) then `Id` (ascending), lists its assembly under `Preferences > Monocle > Discovered IDE Plugin Modules`, and activates it whenever Unity's External Script Editor matches `CanHandle`.

```csharp
using System;
using System.Collections.Generic;
using System.Text;
using MoritzWundke.Monocle.Editor;
using Unity.CodeEditor;

namespace MyStudio.Monocle.Editor.Ide.Neovim
{
    internal sealed class NeovimIdeBackend : IMonocleIdeBackend
    {
        public string Id => "neovim";
        public string DisplayName => "Neovim (Roslyn)";
        public int Priority => 100;
        public MonocleIdeCapabilities Capabilities =>
            MonocleIdeCapabilities.WorkspaceSync |
            MonocleIdeCapabilities.ClaimsExternalCodeEditor |
            MonocleIdeCapabilities.MultiRootCliOpen;

        public bool CanHandle(MonocleEditorTarget target) =>
            target.NormalizedBinaryName is "nvim" or "nvim-qt" or "neovide";

        public IEnumerable<CodeEditor.Installation> DiscoverInstallations() => Array.Empty<CodeEditor.Installation>();
        public void OnActivated(MonocleEditorTarget target) { }
        public void OnDeactivated() { }

        public bool SyncWorkspace(MonocleSyncContext context, out string summaryMessage)
        {
            summaryMessage = ".nvim.lua";
            return false;
        }

        public bool TryOpenProject(MonocleEditorTarget target, string projectRoot, string filePath, int line, int column) => true;
        public void InstallOrUpdateExtension(MonocleEditorTarget target, string projectRoot) { }
        public void AppendIdeDiagnostics(MonocleEditorTarget target, string projectRoot, StringBuilder report) { }
        public void DrawSettingsGui(MonocleEditorTarget target) { }
    }
}
```

```csharp
namespace MoritzWundke.Monocle.Editor
{
    [InitializeOnLoad]
    public sealed class MonocleWorkspaceSync : AssetPostprocessor
    {
        public static void SyncWorkspace(bool silent, string slnPathOverride, string slnContentOverride);
        public static void SyncWorkspaceMenu();
        public static void CreateOrEditConfigMenu();
        public static void DiagnoseSlnMenu();
        public static void InstallVsCodeExtensionMenu();
        public static void InstallUnityAnalyzersMenu();

        // Unity AssetPostprocessor callbacks
        public static string OnGeneratedSlnSolution(string path, string content);
        public static string OnGeneratedCSProject(string path, string content);
        public static void OnGeneratedCSProjectFiles();
    }

    public static class MonocleStyleSync
    {
        public static void InitializeOrSyncStyleGuideMenu();
    }

    public static class MonocleAgentSync
    {
        public static Dictionary<string, object> SyncAgentEnvironment(
            string projectRoot,
            bool forceConfigureCli = false,
            bool silent = true);
        public static void ConfigureAgentsMenu();
        public static void DiagnoseAgentsMenu();
    }

    public interface IMonocleTestProvider
    {
        void DiscoverTestsAsync(Action<Dictionary<string, object>> onCompleted, Action<string> onError);
        void RunTests(Dictionary<string, object> filterParams, out string runId, out string error);
    }

    [InitializeOnLoad]
    public static class MonocleBridgeServer
    {
        public static IMonocleTestProvider TestProvider { get; set; }
        public static void StartServer();
        public static void RestartBridgeMenu();
        public static void BroadcastEvent(string eventName, Dictionary<string, object> data);
        public static void BroadcastStateSnapshot();
    }
}
```

---

## IDE Extension Settings (`monocle.*`)

Configure these in your editor's User Settings or `<ProjectName>.code-workspace` under `"settings"`:

### Workspace, Explorer & `.meta` Settings

| Setting | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `monocle.autoSwitch` | `boolean` | `true` | Automatically switch a single-folder Unity window into its matching `<ProjectName>.code-workspace` session on startup. |
| `monocle.watchManifest` | `boolean` | `true` | Watch `Packages/manifest.json` and notify when dependencies are edited while Unity is offline. |
| `monocle.registerGitRepositories` | `boolean` | `true` | Headlessly open parent Git repositories of writable UPM packages in Source Control. |
| `monocle.registerGitRepositoriesWithoutRemotes` | `boolean` | `false` | Include writable UPM package Git repositories without a configured Git remote in Source Control. |
| `monocle.upmView.defaultLayout` | `"hierarchy" \| "source"` | `"hierarchy"` | Default grouping mode for **UPM Packages** (`"hierarchy"` or `"source"`). |
| `monocle.upmView.showMetaFiles` | `boolean` | `false` | Display Unity `.meta` files inside the **UPM Packages / Unity Explorer** tree view. |
| `monocle.upmView.showProjectFolders` | `boolean` | `false` | Show `Assets/` and `ProjectSettings/` alongside `Packages` in a unified **Unity Explorer** layout. |
| `monocle.upmView.autoRevealActiveFile` | `boolean` | `true` | Automatically select and reveal the active editor tab inside the tree whenever visible. |
| `monocle.metaSync.enabled` | `boolean` | `true` | Automatically move, rename, or delete companion `.meta` files whenever assets or folders are renamed or deleted inside `Assets/` or editable UPM packages. |

### Scaffolding, `.asmdef`, Live Bridge, C# & AI Agent Settings

| Setting | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `monocle.asmdef.referenceStyle` | `"auto" \| "name" \| "guid"` | `"auto"` | Format used when scaffolding or adding `.asmdef` / `.asmref` references (`"auto"` matches existing project style, falling back to readable assembly names). |
| `monocle.asmdef.inlayHints` | `boolean` | `true` | Show clickable resolved assembly names inline next to `"GUID:..."` references in `.asmdef` and `.asmref` files. |
| `monocle.asmdef.codeLens` | `boolean` | `true` | Show `+ Add / Manage Assembly References` CodeLens actions inside writable `.asmdef` and `.asmref` files. |
| `monocle.templates.fileHeader` | `string` | `""` | Optional header comment prepended to newly created C# scripts and shaders (`$HEADER$`). |
| `monocle.bridge.enabled` | `boolean` | `true` | Connect live to the running Unity Editor over loopback IPC for auto-refresh, Play Mode controls, Unity Console, UPM `Client` operations, and EditMode/PlayMode test execution. |
| `monocle.bridge.autoRefreshOnStructuralChanges` | `boolean` | `true` | Automatically trigger background Unity `AssetDatabase.Refresh()` and `.csproj` updates when scripts, assemblies, or UPM manifests are created, renamed, or deleted. |
| `monocle.bridge.autoRefreshDuringPlayMode` | `boolean` | `false` | Allow background auto-refresh triggers while Unity is actively in Play Mode. |
| `monocle.yaml.assetUsageCodeLens` | `boolean` | `true` | Index Unity Force-Text `.unity`, `.prefab`, `.asset`, and `.controller` files in a background worker thread and show usage counts above classes and `UnityEvent` methods. |
| `monocle.csharp.implicitUsageHints` | `boolean` | `true` | Display `Unity event` / `Unity callback` CodeLens indicators on engine-invoked Unity methods. |
| `monocle.csharp.magicStringCompletions` | `boolean` | `true` | Provide C# string IntelliSense for Unity Tags, Layers, Sorting Layers, Build Settings Scenes, Input Axes, Coroutines, and `Invoke` methods. |
| `monocle.csharp.unityDocsHoverLink` | `boolean` | `true` | Show a version-matched Unity Scripting Reference link when hovering `UnityEngine` / `UnityEditor` symbols and event functions. |
| `monocle.csharp.includeEventXmlDocs` | `boolean` | `false` | Include XML `<summary>` comments when generating Unity Event Functions. |
| `monocle.agents.autoSync` | `boolean` | `true` | Automatically sync `Library/Monocle/mcp/monocle-mcp.js`, `Library/Monocle/agent-context.md`, workspace MCP server configs, harvested UPM package skills (`.agents/skills/`), and active Style Guides. |
| `monocle.styleGuide.autoVerifyOnSave` | `boolean` | `false` | Automatically run Monocle's fast topology, `.meta` GUID, `rootNamespace`, and Rigor (when installed) style verification whenever a `.cs`, `.asmdef`, or `.asmref` file is saved. |

---

## Complete IDE Commands Reference

### Workspace, Explorer, Tree & `.meta` Commands

| Command ID | Title | Description |
| :--- | :--- | :--- |
| `monocle.switchNow` | `Monocle: Switch to Unity .code-workspace` | Switch from a single-folder Unity root into its `.code-workspace` session. |
| `monocle.resetCSharpCache` | `Monocle: Reset C# Dev Kit & Roslyn Workspace Cache` | Deletes `.vs` cache state and restarts the Roslyn language server. |
| `monocle.refreshUpmPackages` | `Monocle: Refresh UPM Packages` | Reloads the UPM & Assembly index and refreshes Git statuses. |
| `monocle.toggleShowProjectFolders` | `Monocle: Toggle Assets & ProjectSettings in View (Unity Explorer Mode)` | Switches between UPM-only view and full **Unity Explorer** (`Assets` + `Packages` + `ProjectSettings`). |
| `monocle.toggleShowMetaFiles` | `Monocle: Toggle Unity .meta Files in UPM View` | Toggles `.meta` visibility in the tree. |
| `monocle.filterEditableOnlyOn` / `filterEditableOnlyOff` | `Filter: Show Editable Packages Only` / `Show All UPM Packages` | Toggles the editable-only package filter in the tree toolbar. |
| `monocle.switchLayoutHierarchy` / `switchLayoutBySource` | `Layout: Dependency Hierarchy` / `Group Packages by Source` | Switches tree grouping between *Direct / Implicit / Modules* and *Source buckets*. |
| `monocle.revealActiveFileInUpm` | `Monocle: Reveal Active File in UPM Packages` | Expands and selects the active editor file inside **UPM Packages / Unity Explorer**. |
| `monocle.navigateToDependency` | `Reveal Dependency Package` | Jumps from a `Dependencies` reference row to the target UPM package node. |
| `monocle.findInPackage` | `Find in Package...` | Opens Find in Files scoped to the selected package or folder (bypassing `Library/` excludes). |
| `monocle.openPackageJson` | `Open package.json` | Opens `package.json` for the selected UPM package. |
| `monocle.newFileInPackage` / `newFolderInPackage` | `New Empty File...` / `New Folder...` | Creates a file or subfolder inside `Assets/` or a writable UPM package. |
| `monocle.renameInPackage` / `deleteInPackage` | `Rename...` / `Delete` | Renames or deletes a file/folder in a writable package (syncing companion `.meta` files). |
| `monocle.auditOrphanMetaFiles` | `Monocle: Check & Clean Orphaned .meta Files` | Scans `Assets/` and editable packages for orphaned `.meta` files and removes selected items. |
| `monocle.openTerminalAtPackage` | `Open in Integrated Terminal` | Opens a terminal at the selected package or folder directory. |
| `monocle.revealInOS` | `Reveal in File Manager` | Reveals the selected package, folder, or file in Finder / Explorer. |
| `monocle.copyPackageName` / `copyPath` | `Copy Package Name` / `Copy Path` | Copies the UPM package ID or filesystem path to the clipboard. |

### UPM Lifecycle & Multi-Repo Git Commands

| Command ID | Title | Description |
| :--- | :--- | :--- |
| `monocle.addUpmPackage` | `Monocle: Add or Create UPM Package...` | Search **Unity Registry & OpenUPM** live, add by Registry `name@version`, Git URL, existing Local `file:` folder, or scaffold a brand-new package. |
| `monocle.removeUpmPackage` | `Monocle: Remove Package from manifest.json` | Removes a direct dependency via `PackageManager.Client.AddAndRemove` or `Packages/manifest.json`. |
| `monocle.embedPackage` | `Embed Copy into Packages/ (Make Editable)` | Copies a cached package from `Library/PackageCache/` into `Packages/<name>` and marks files writable. |
| `monocle.unembedPackage` | `Un-Embed Package (Restore Managed Version)` | Moves an `Embedded` package to OS Trash and restores its managed version in `Packages/manifest.json`. |
| `monocle.importUpmSample` | `Import Sample into Assets/Samples/...` | Copies a `Samples~` sample into `Assets/Samples/<DisplayName>/<Version>/<Sample>/` and marks files writable. |
| `monocle.gitFocusScm` | `Git: Show in Source Control` | Focuses the IDE Source Control panel for the package's repository. |
| `monocle.gitStagePackage` / `gitUnstagePackage` | `Git: Stage / Unstage Package Changes` | Stages or unstages changes strictly within the selected UPM package's directory. |
| `monocle.gitCheckoutBranch` | `Git: Checkout Branch...` | Switches Git branches on the package's enclosing repository. |
| `monocle.gitPullRepo` / `gitPushRepo` | `Git: Pull / Push Repository` | Pulls or pushes the package's enclosing Git repository. |
| `monocle.gitOpenTerminalAtRepoRoot` | `Git: Open Terminal at Repository Root` | Opens an integrated terminal at `gitRepoRoot` (e.g. parent monorepo root). |

### Scaffolding & `.asmdef` Intelligence Commands

| Command ID | Title | Description |
| :--- | :--- | :--- |
| `monocle.newUnityItem` | `Monocle: New Unity Item... (All Templates)` | Context-ranked picker across all 20 C#, Shader, UI Toolkit, Assembly, and Package templates. |
| `monocle.createUpmPackage` | `Monocle: Create New UPM Package...` | 4-step wizard generating `Embedded` or external `Local` UPM packages with pre-linked assemblies. |
| `monocle.newRuntimeAsmdef` / `newEditorAsmdef` | `Monocle: Runtime / Editor Assembly (.asmdef)` | Scaffolds a Runtime or Editor `.asmdef` with auto-inferred namespace and sibling references. |
| `monocle.newEditModeTestAsmdef` / `newPlayModeTestAsmdef` | `Monocle: EditMode / PlayMode Test Assembly (.asmdef)` | Scaffolds an NUnit test `.asmdef` with `TestRunner`, `nunit.framework.dll`, and `UNITY_INCLUDE_TESTS`. |
| `monocle.newAsmref` | `Monocle: Assembly Definition Reference (.asmref)` | Scaffolds an `.asmref` pointing to an existing workspace assembly. |
| `monocle.newMonoBehaviour` / `newScriptableObject` | `Monocle: MonoBehaviour` / `ScriptableObject` | Quick-create commands in the `New Unity` menu for `MonoBehaviour` and `ScriptableObject`. |
| `monocle.newCSharpClass` / `newCSharpInterface` | `Monocle: C# Class` / `C# Interface` | Quick-create commands for namespace-accurate plain C# classes and interfaces. |
| `monocle.newEditorWindow` / `newCustomEditor` / `newPropertyDrawer` | `Monocle: EditorWindow` / `CustomEditor` / `PropertyDrawer` | Quick-create commands for Unity Editor extensions. |
| `monocle.newEditModeTestScript` / `newPlayModeTestScript` | `Monocle: EditMode / PlayMode Test Fixture` | Quick-create commands for NUnit `[Test]` and `[UnityTest]` fixtures. |
| `monocle.manageAsmdefReferences` | `Monocle: Manage Assembly References...` | Multi-select QuickPick to add/remove assembly references in an `.asmdef`. |
| `monocle.changeAsmrefTarget` | `Monocle: Change Target Assembly...` | Retargets an `.asmref` file to another `.asmdef`. |
| `monocle.convertAsmdefRefsToNames` / `convertAsmdefRefsToGuids` | `Monocle: Convert Assembly References to Readable Names / GUIDs` | Batch-converts all resolvable references in an `.asmdef` between assembly names and `"GUID:..."`. |
| `monocle.addDependencyToPackageJson` | `Add UPM Dependency to package.json` | Quick Fix command adding `"<depName>": "<depVersion>"` into `package.json` `"dependencies"`. |

### Live Unity Bridge, Console, Test Runner, C# & AI Agent Commands

| Command ID | Title | Description |
| :--- | :--- | :--- |
| `monocle.unityRefresh` | `Monocle: Refresh & Recompile Unity Editor` | Triggers `AssetDatabase.Refresh()` and `.csproj` regeneration over live IPC. |
| `monocle.unityReconnect` | `Monocle: Reconnect to Unity Editor` | Retries live IPC connection via `Library/Monocle/bridge.json`. |
| `monocle.unityTogglePlay` / `unityTogglePause` / `unityStep` | `Monocle: Unity: Play / Stop`, `Pause / Unpause`, `Step Single Frame` | Controls Unity Editor Play Mode directly from the IDE. |
| `monocle.focusUnityConsole` / `clearUnityConsole` | `Monocle: Focus / Clear Unity Console` | Focuses or clears the interactive **Unity Console** bottom panel (and Unity's internal console). |
| `monocle.discoverUnityTests` | `Monocle: Refresh Unity EditMode & PlayMode Tests` | Refreshes the native **Testing** sidebar from Unity's `TestRunnerApi` (or static C# fallback). |
| `monocle.pingInUnity` | `Highlight in Unity Editor` | Selects and pings an asset or Hierarchy GameObject inside the running Unity Editor. |
| `monocle.showYamlUsages` | `Show Unity Scene & Prefab Asset Usages` | Opens the interactive QuickPick of Scene, Prefab, and `UnityEvent` usages for a class or method. |
| `monocle.rebuildYamlIndex` | `Monocle: Rebuild Unity Scene & Prefab Usage Index` | Forces a full background rescan of `.unity`, `.prefab`, `.asset`, and `.controller` files. |
| `monocle.renameSerializedField` | `Monocle: Rename Serialized Field Safely (Add [FormerlySerializedAs])...` | Renames a serialized C# field across the solution and attaches `[FormerlySerializedAs("<oldName>")]`. |
| `monocle.generateUnityEventFunctions` | `Monocle: Generate Unity Event Functions...` | Multi-select picker inserting standard Unity lifecycle methods into the enclosing class. |
| `monocle.openUnityDocs` | `Monocle: Open Unity Scripting Reference` | Opens local offline or version-matched `docs.unity3d.com` documentation for the symbol under cursor. |
| `monocle.installUnityAnalyzers` | `Monocle: Install or Update Microsoft.Unity.Analyzers (Roslyn)` | Downloads `Microsoft.Unity.Analyzers.dll` via Unity and wires `<Analyzer>` entries into `.csproj` files. |
| `monocle.configureAgents` | `Monocle: Configure AI Agents, MCP & Unity CLI...` | Interactive setup menu to sync workspace MCP & UPM package skills, install `com.unity.pipeline` (Unity 6+), configure global AI clients via `unity` CLI, or open the Agent Context Map. |
| `monocle.diagnoseUnityCliAndAgents` | `Monocle: Diagnose AI Agents, Unity CLI & Safe Mode` | Opens a diagnostic report for `monocle-mcp`, MCP configs, harvested UPM skills, official `unity` CLI / Pipeline, and Safe Mode blocking `CS####` compiler errors. |
| `monocle.openAgentContext` | `Monocle: Open AI Agent Project Context Map` | Opens `Library/Monocle/agent-context.md` inside the editor. |
| `monocle.initializeStyleGuide` | `Monocle: Initialize or Configure Unity Style Guide...` | Interactive QuickPick to enable `unity-modern` or `minimal` presets, sync UPM `MonocleStyle~` packs, scaffold a new cross-project Style Pack, edit `Monocle.json`, or cleanly disable managed style blocks. |
| `monocle.syncStyleGuide` | `Monocle: Sync Unity Style Guide & Agent Rules` | Re-compiles `.editorconfig`, `Monocle.globalconfig`, `AGENTS.md`, `CLAUDE.md`, Cursor/Windsurf/Copilot shims, `.gitignore` adapter block, and `.monocle/topology.json`. |
| `monocle.verifyStyle` | `Monocle: Verify Style, .meta GUIDs, Assemblies & Rigor Invariants` | Runs unified Monocle topology/`.meta`/`rootNamespace` checks + optional [`rigor`](https://github.com/moritz-wundke/rigor) CLI + live Unity/Roslyn diagnostics and publishes violations to the Problems panel. |

---

## Built-In `monocle-unity` MCP Tools & Resources (`monocle-mcp.js`)

Synced automatically to `Library/Monocle/mcp/monocle-mcp.js` (speaks MCP JSON-RPC 2.0 over stdio or one-shot `--tool <name> --args '{}'` CLI):

| Tool / Resource URI | Description |
| :--- | :--- |
| `unity_project_overview` | Complete Unity version, render pipeline, `.slnx`/`.sln`, live Editor state, UPM summary, and Safe Mode / CLI status. |
| `unity_list_upm_packages` | Lists registered UPM packages with `resolvedPath`, read-only status, version, source, dependencies, assemblies, and `Samples~`. |
| `unity_search_upm_packages` | Searches Official Unity Registry (live) and OpenUPM (3,500+ community packages, online or offline). |
| `unity_manage_upm_packages` | Adds, updates, removes, embeds, un-embeds, or imports `Samples~` (auto-wiring `package.openupm.com` `scopedRegistries`). |
| `unity_refresh_and_compile` | Triggers `AssetDatabase.Refresh()` + `.csproj` sync and returns structured `CS####` compile errors. |
| `unity_get_console_logs` | Fetches filtered Unity Console logs (`level`, `search`, `sinceId`, `limit`). |
| `unity_set_play_mode` | Controls Play Mode (`play`, `stop`, `togglePlay`, `pause`, `unpause`, `togglePause`, `step`). |
| `unity_run_tests` | Discovers or runs EditMode & PlayMode NUnit tests with structured pass/fail diagnostics. |
| `unity_find_yaml_usages` | Finds Scene, Prefab, ScriptableObject, Animator, and `UnityEvent` usages with Hierarchy paths. |
| `unity_inspect_assemblies` | Lists `.asmdef` / `.asmref` assemblies and runs all 7 Monocle assembly/UPM dependency diagnostics. |
| `unity_move_or_delete_asset` | Moves, renames, or deletes Unity assets safely without breaking `.meta` GUIDs. |
| `unity_cli_doctor` | Diagnoses Node.js, `monocle-mcp`, official `unity` CLI, `com.unity.pipeline`, and `Editor.log` Safe Mode errors. |
| `unity_get_style_guide` | Returns active C# Style Guide rules, UPM `MonocleStyle~` packs, and the enclosing `.asmdef` (`rootNamespace`, `isEditorOnly`, read-only scope) for any target file or assembly. |
| `unity_verify_style` | Runs unified read-only write-guard, `.meta` GUID pairing, `rootNamespace` & `UnityEditor` leak, optional [`rigor check`](https://moritz-wundke.github.io/rigor/) (`.monocle/topology.json`), and live Unity/Roslyn (`CS####`/`UNT####`) verification. |
| `monocle://project/agent-context` | Markdown UPM & Assembly context map (`Library/Monocle/agent-context.md`). |
| `monocle://project/upm-packages` | Full UPM & Assembly JSON index (`Library/Monocle/upm-packages.json` v2). |
| `monocle://project/style-guide` | Compiled canonical Unity C# & multi-agent Markdown rules and `.editorconfig` preview. |
| `monocle://project/topology` | Machine-readable `.monocle/topology.json` snapshot (editable/read-only roots, `.asmdef` DAG, Rigor rule packs). |
| `unity-style-guide` *(Prompt)* | MCP prompt injecting pre-edit C# style rules and exact assembly `rootNamespace` context for an optional `filePath`. |

---

## `.asmdef` & `.asmref` Diagnostic Codes

| Diagnostic Code | Severity | Description |
| :--- | :--- | :--- |
| `monocle.asmdef.nameMismatch` | Warning | `.asmdef` `"name"` field does not match `<FileName>.asmdef`. |
| `monocle.asmdef.selfReference` | Error | Assembly references itself by name or GUID. |
| `monocle.asmdef.duplicateReference` | Warning | Duplicate reference entry (including mixed Name + GUID resolving to the same assembly). |
| `monocle.asmdef.circularDependency` | Error | Circular dependency cycle (`A → B → A`) across workspace `.asmdef` assemblies. |
| `monocle.asmdef.platformMismatch` | Warning | Non-Editor assembly references an Editor-only assembly (`includePlatforms: ["Editor"]`). |
| `monocle.asmdef.unresolvedReference` | Warning | Referenced assembly name or `"GUID:..."` cannot be found in `Assets/` or registered UPM packages. |
| `monocle.asmdef.missingPackageDependency` | Warning | Editable package `.asmdef` references an assembly from another UPM package missing from `package.json` `"dependencies"`. |
| `MONOCLE001` | Error | Write-scope violation targeting a read-only UPM path (`Library/PackageCache` or `BuiltInPackages`). |
| `MONOCLE002` | Error / Warning | Missing companion `.meta` file on a tracked Unity asset/folder, or orphaned `.meta` file with no matching asset on disk. |
| `MONOCLE003` | Error | Duplicate `guid:` collision across two Unity `.meta` files inside editable roots. |
| `MONOCLE004` | Warning | C# `namespace` does not match enclosing `.asmdef` `rootNamespace`. |
| `MONOCLE005` | Error | Unguarded `using UnityEditor;` inside a non-Editor (Runtime) `.asmdef` assembly. |

---

## Generated Artifact & Live IPC Schemas

### 1. Authoritative UPM & Assembly Index (`Library/Monocle/upm-packages.json` — Schema `v2`)

```json
{
  "schemaVersion": 2,
  "projectName": "MyUnityGame",
  "projectRoot": "/path/to/MyUnityGame",
  "unityVersion": "6000.0.28f1",
  "solutionFile": "MyUnityGame.slnx",
  "editorContentsPath": "/path/to/Unity/Hub/Editor/6000.0.28f1/Unity.app/Contents",
  "editorBuiltInPackagesPath": "/path/to/Unity/Hub/Editor/6000.0.28f1/Unity.app/Contents/Resources/PackageManager/BuiltInPackages",
  "hasUnityAnalyzers": true,
  "gitRepositories": [
    "/path/to/monorepo"
  ],
  "packages": [
    {
      "name": "com.studio.gameplay",
      "displayName": "Core Gameplay",
      "version": "1.4.0",
      "source": "Local",
      "resolvedPath": "/path/to/monorepo/packages/com.studio.gameplay",
      "assetPath": "Packages/com.studio.gameplay",
      "description": "Core gameplay systems.",
      "isDirectDependency": true,
      "isModule": false,
      "isReadOnly": false,
      "hasAsmdef": true,
      "isInSolution": true,
      "gitRepoRoot": "/path/to/monorepo",
      "gitRepoRelativePath": "packages/com.studio.gameplay",
      "gitHasRemote": true,
      "upmGitHash": null,
      "upmGitRevision": null,
      "dependencies": [
        { "name": "com.unity.inputsystem", "version": "1.11.2" }
      ],
      "assemblies": []
    }
  ],
  "assemblies": []
}
```

### 2. Live IPC Bridge Discovery (`Library/Monocle/bridge.json`) & NDJSON Protocol

Written atomically by `MonocleBridgeServer` while Unity Editor is running (updated to `"status": "domainReload"` or `"restart"` during reloads and deleted on Editor quit):

```json
{
  "schemaVersion": 2,
  "protocolVersion": 1,
  "status": "listening",
  "host": "127.0.0.1",
  "port": 54812,
  "pid": 41892,
  "sessionToken": "64-char-random-hex-token",
  "unityVersion": "6000.0.41f1",
  "editorExecutablePath": "/Applications/Unity/Hub/Editor/6000.0.41f1/Unity.app/Contents/MacOS/Unity",
  "projectRoot": "/path/to/MyUnityGame",
  "projectRootRealpath": "/path/to/MyUnityGame",
  "projectRootHash": "7c4a8d09ca3762af",
  "isLinkedWorktree": true,
  "gitBranch": "feat/ai-director",
  "startedAtUtc": "2026-12-31T12:00:00.0000000Z",
  "updatedAtUtc": "2026-12-31T12:00:00.0000000Z"
}
```

Clients connect to `127.0.0.1:<port>` using newline-delimited JSON (`\n`):

- **Session Handshake:**
  - Client sends `{ "type": "hello", "token": "<sessionToken>", "client": "monocle-vscode" }`.
  - Server responds with `{ "type": "welcome", "state": { ... } }` (followed immediately by a `logHistory` push event if buffered startup/reload logs exist).
- **Client RPC Requests (`{ "id", "method", "params" }` → `{ "id", "type": "response", "ok": true, "result" }`):**
  - `ping` / `getState` — Returns the current Editor state snapshot (`unityVersion`, `isPlaying`, `isPaused`, `isCompiling`, `isUpdating`, `scriptCompilationFailed`, `hasTestFramework`).
  - `refresh` — Runs `AssetDatabase.Refresh()` and regenerates `.csproj` / `.sln` files (`{ "force": bool }`).
  - `setPlayMode` — Controls Play Mode (`{ "action": "play" | "stop" | "togglePlay" | "pause" | "unpause" | "togglePause" | "step" }`).
  - `getConsoleLogs` — Non-blocking ring-buffer query (`{ "level", "search", "sinceId", "limit" }`).
  - `clearConsole` — Clears Unity's internal `LogEntries` console and broadcasts `logCleared`.
  - `getCompilationState` — Returns active compilation state and structured `CS####` compiler diagnostics.
  - `pingAsset` — Highlights an asset or Scene GameObject (`{ "assetPath": "Assets/...", "gameObjectName": "Canvas/HUD", "openScene": false }`).
  - `moveOrDeleteAsset` — GUID-safe `AssetDatabase.MoveAsset` / `MoveAssetToTrash` execution.
  - `upmSearch` — Live `UnityEditor.PackageManager.Client.SearchAll()` / `Search(packageId)` query.
  - `upmAddAndRemove` — Live `PackageManager.Client.AddAndRemove(packagesToAdd, packagesToRemove)`.
  - `installAnalyzers` — Downloads `Microsoft.Unity.Analyzers` into `Library/Monocle/Analyzers/` and syncs `.csproj` files.
  - `syncAgents` — Runs `MonocleAgentSync.SyncAgentEnvironment(...)` immediately.
  - `syncStyleGuide` — Runs `MonocleStyleSync.SyncStyleGuide(...)` immediately.
  - `verifyStyle` — Queries live Unity compilation & Roslyn (`CS####`/`UNT####`/`IDE####`) diagnostic state.
  - `prepareForExternalShutdown` — Prompts to save dirty scenes (`EditorSceneManager.SaveCurrentModifiedScenesIfUserWantsTo()`), flushes assets & workspace sync, deletes `bridge.json`, and exits Unity cleanly so external `uwt seed` can snapshot `Library/` without file-lock collisions.
  - `discoverTests` / `runTests` — Queries or executes `EditMode` and `PlayMode` NUnit tests via `TestRunnerApi`.
- **Server Push Events (`{ "type": "event", "event", "data" }`):**
  - `state` (`unityVersion`, `isPlaying`, `isPaused`, `isCompiling`, `isUpdating`, `scriptCompilationFailed`, `hasTestFramework`)
  - `reloading` (`reason`)
  - `log`, `logHistory`, `logCleared`
  - `testsInvalidated`, `testRunStarted`, `testStarted`, `testFinished`, `testRunFinished`

### 3. Project Topology Contract (`.monocle/topology.json` — Schema `v1`)

Exported automatically during Style Guide sync (`styleGuide.verifier.exportTopologyManifest: true`) for `unity_verify_style` and offline PITL verifiers such as [Rigor](https://moritz-wundke.github.io/rigor/):

```json
{
  "schemaVersion": 1,
  "unityVersion": "6000.0.28f1",
  "projectName": "MyUnityGame",
  "projectRoot": ".",
  "solutionFile": "MyUnityGame.slnx",
  "worktree": {
    "isLinkedWorktree": true,
    "projectRootHash": "7c4a8d09ca3762af",
    "mainWorktreePath": "/Users/dev/repos/MyUnityGame",
    "branch": "feat/ai-director",
    "sharedLocalPackagesPolicy": "readonly",
    "brokenFileDependencies": []
  },
  "editableRoots": [
    {
      "id": "project.assets",
      "path": "Assets",
      "source": "Assets",
      "isExternalToProjectRoot": false,
      "requiresMeta": true
    }
  ],
  "readOnlyRoots": [
    {
      "path": "Library/PackageCache",
      "reason": "upm-cache"
    },
    {
      "path": "ProjectSettings/Packages",
      "reason": "unity-package-settings"
    },
    {
      "path": "../packages/com.studio.gameplay",
      "packageName": "com.studio.gameplay",
      "reason": "shared-worktree-package",
      "sharedAcrossWorktrees": true
    }
  ],
  "assemblies": [
    {
      "name": "Studio.Gameplay",
      "guid": "e0cd26848372d4e5c891c569017e11f1",
      "asmdefPath": "../../packages/com.studio.gameplay/Runtime/Studio.Gameplay.asmdef",
      "asmdefDir": "../../packages/com.studio.gameplay/Runtime",
      "packageId": "com.studio.gameplay",
      "rootNamespace": "Studio.Gameplay",
      "kind": "runtime",
      "isEditorOnly": false,
      "isTestAssembly": false,
      "noEngineReferences": false,
      "includePlatforms": [],
      "excludePlatforms": [],
      "defineConstraints": [],
      "references": ["Unity.InputSystem"]
    }
  ],
  "styleGuide": {
    "active": true,
    "activationReason": "enabled",
    "preset": "unity-modern",
    "editorConfigPath": ".editorconfig",
    "globalConfigPath": "Library/Monocle/Style/Monocle.globalconfig",
    "excludedPaths": ["**/*.g.cs", "**/*.gen.cs", "**/AssemblyMonoScriptTypes*.cs", "Assets/ThirdParty/**"],
    "analyzers": ["Library/Monocle/Analyzers/Microsoft.Unity.Analyzers.dll"],
    "stylePacks": []
  },
  "rigorRulePacks": []
}
```
