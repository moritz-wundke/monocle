---
id: api-reference
title: API, Settings & Commands Reference
sidebar_label: API & Config Reference
sidebar_position: 5
---

# API, Settings & Commands Reference

Reference for `ProjectSettings/Monocle.json`, Unity Editor menus and C# APIs, IDE extension settings and commands, `monocle-unity` MCP tools and CLI flags, diagnostic codes, and on-disk / IPC schemas.

---

## Unity Project Configuration (`ProjectSettings/Monocle.json`)

Open **Edit > Project Settings > Monocle** (or **Assets > Monocle > Monocle Project Settings...**) to inspect installed tools, check which subsystems need to re-run (`Library/Monocle/sync-state.json`), run syncs or inline diagnostic reports, and edit `ProjectSettings/Monocle.json` visually.

Click **Open Monocle.json** (or run **Assets > Monocle > Create or Edit Config**) to edit the raw file (supports standard JSON plus `//` / `/* */` comments and trailing commas):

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
    "uwtScriptPath": "",
    "defaultParentDir": "..",
    "sharedLocalPackagesPolicy": "readonly",
    "goldenDriftCommitThreshold": 50,
    "autoReopenUnityAfterSeed": true,
    "autoConfigureAgentHooks": true
  },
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

### Top-Level Fields

| Field | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `autoSyncOnSlnGeneration` | `bool` | `true` | Sync active IDE configs, `Library/Monocle/upm-packages.json`, style rules, and agent files on Editor load, UPM changes, and `.sln` / `.csproj` generation. |
| `includeEmbeddedPackages` | `bool` | `true` | Mount writable `Embedded` packages (`Packages/<pkg>`) as `[UPM]` workspace folders alongside external `Local` packages. |
| `includeReadOnlyPackages` | `bool` | `true` | Mount cached and built-in UPM packages (`Library/PackageCache` & `BuiltInPackages`) as `[UPM] 🔒` folders for Quick Open and Find in Files. |
| `includeTransitivePackages` | `bool` | `true` | Also mount transitive UPM dependencies when `includeReadOnlyPackages` is `true`. |
| `includeUnityModules` | `bool` | `false` | Mount built-in engine module marker folders (`com.unity.modules.*`). Disabled by default because module markers contain no C# source. |
| `showLibraryFolder` | `bool` | `true` | Reveal `Library/` (`Library/Monocle`, `Library/PackageCache`) in VS Code Explorer and Zed Project Panel while excluding binary caches (`Artifacts/`, `Bee/`, `ShaderCache/`, `Il2cppBuildCache/`, etc.) from search and watchers. |
| `registerGitRepositories` | `bool` | `true` | Discover enclosing Git repositories of writable UPM packages and configure `git.openRepositoryInParentFolders` + headless Source Control registration. |
| `registerGitRepositoriesWithoutRemotes` | `bool` | `false` | Include writable package Git repositories that have no configured remote. |
| `enforceReadOnlyPackages` | `bool` | `true` | Configure `files.readonlyInclude` / `files.readonlyExclude` in `.code-workspace` and `read_only_files` in `.zed/settings.json`. |
| `injectUnityAttachLaunchConfig` | `bool` | `true` | Add an `"Attach to Unity Editor"` launch/debug configuration to `.code-workspace` or `.zed/debug.json`. |
| `enableLiveBridge` | `bool` | `true` | Start `MonocleBridgeServer` on `127.0.0.1` for background `AssetDatabase.Refresh()`, Play Mode controls, Console streaming, UPM `Client` calls, asset highlighting, and NUnit test runs. |
| `enableUnityRoslynAnalyzers` | `bool` | `true` | Inject `Library/Monocle/Analyzers/Microsoft.Unity.Analyzers.dll` (when installed) into editable `.csproj` assemblies via `OnGeneratedCSProject`. |
| `enableAgentIntegration` | `bool` | `true` | Stage `Library/Monocle/mcp/monocle-mcp.js`, generate `Library/Monocle/agent-context.md`, and maintain `.agents/skills/monocle-unity/SKILL.md`. |
| `autoConfigureMcp` | `bool` | `true` | Register `monocle-unity` in `.agents/plugins/monocle-unity/mcp_config.json`, `.mcp.json`, `.zed/settings.json` (`context_servers`), and (when present/active) `.cursor/mcp.json` & `.vscode/mcp.json`. |
| `harvestPackageSkills` | `bool` | `true` | Sync `SKILL.md` directories from installed UPM packages (`Skills~/`, `.agents/skills/`, `.agent/skills/`, `.claude/skills/`, or root `SKILL.md`) into `.agents/skills/`. |
| `autoConfigureUnityCli` | `bool` | `true` | Detect the official `unity` CLI and wire `unity-cli` (`unity mcp`) alongside `monocle-unity` when `com.unity.pipeline` is installed. |
| `excludedPackages` | `string[]` | `["com.moritzwundke.monocle"]` | Package IDs or wildcard prefixes (`"com.mycompany.internal.*"`) excluded from `[UPM]` folder mounting and missing-`.csproj` warnings. |
| `worktrees` | `WorktreesConfig` | `{ "enabled": true, ... }` | Configures Copy-on-Write Git worktrees (`unity-worktree-cow` / `uwt`), shared `file:` package write-locks, golden drift thresholds, and Cursor / Claude Code hooks (see table below). |
| `styleGuide` | `StyleGuideConfig` | `{ "enabled": false, ... }` | Configures C# presets (`unity-modern`, `minimal`, `none`), UPM `MonocleStyle~` inheritance, editable-only `.csproj` analyzer injection, multi-agent rule files, and `.monocle/topology.json` + [Rigor](https://moritz-wundke.github.io/rigor/) verification. |

### `worktrees.*` Fields

| Field | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `worktrees.enabled` | `bool` | `true` | Enable per-worktree isolation, `[CoW]` status bar indicator, shared external `file:` write-locks, and `uwt` commands. |
| `worktrees.uwtScriptPath` | `string` | `""` | Explicit path to `unity-worktree-cow.sh`. When empty, Monocle searches `.agents/skills/`, `.claude/skills/`, `.github/skills/`, and `PATH`. |
| `worktrees.defaultParentDir` | `string` | `".."` | Default parent directory for new worktrees. Keep `".."` (sibling directories) so relative `file:../` UPM offsets continue to resolve (`UWT004`). |
| `worktrees.sharedLocalPackagesPolicy` | `"readonly" \| "writable"` | `"readonly"` | Policy inside linked worktrees for external `file:` UPM packages shared across worktrees on disk (`[SHARED-WT 🔒]` + `MONOCLE001` when `"readonly"`). |
| `worktrees.goldenDriftCommitThreshold` | `int` | `50` | Commit count behind `HEAD` before `UWT003` warns that `.git/uwt/golden` should be refreshed via `uwt seed`. |
| `worktrees.autoReopenUnityAfterSeed` | `bool` | `true` | Relaunch Unity on the main worktree automatically after an Editor-coordinated `uwt seed` finishes. |
| `worktrees.autoConfigureAgentHooks` | `bool` | `true` | Generate `.monocle/hooks/worktree-setup.sh` and wire `.cursor/worktrees.json` and `.claude/settings.json` (`WorktreeCreate`) when `uwt` is detected. |

---

## Unity Editor Menu Commands (`Assets > Monocle`)

| Menu Path | Action |
| :--- | :--- |
| `Assets/Monocle/Sync Workspace Now` | Syncs the active IDE backend (`.code-workspace` or `.zed/*`), `Library/Monocle/upm-packages.json`, Style Guides, worktree hooks, and AI Agent files. Disabled in Dormant Mode. |
| `Assets/Monocle/Open Workspace in IDE` | Opens the multi-root workspace in the configured External Script Editor. |
| `Assets/Monocle/Create or Edit Config` | Creates `ProjectSettings/Monocle.json` with defaults if missing and opens it. |
| `Assets/Monocle/Diagnose Solution & IDE Integration` | Logs active `IMonocleIdeBackend` status, `com.unity.ide.visualstudio` version, `.slnx` / `.sln` `.asmdef` coverage, and IDE-specific checks. |
| `Assets/Monocle/Install or Update IDE Extension` | Packages and installs `Temp/monocle-vscode-<version>.vsix` for VSIX backends, or installs the prebuilt `monocle-unity` Wasm extension into Zed when Zed is active. |
| `Assets/Monocle/Restart Live IDE Bridge` | Rebinds `MonocleBridgeServer` on a new loopback port and rewrites `Library/Monocle/bridge.json`. |
| `Assets/Monocle/Install or Update Unity Roslyn Analyzers` | Downloads `Microsoft.Unity.Analyzers.dll` into `Library/Monocle/Analyzers/` and regenerates `.csproj` files. |
| `Assets/Monocle/Initialize or Sync Style Guide` | Syncs the project's C# Style Guide, UPM `MonocleStyle~` packs, `.editorconfig`, `Monocle.globalconfig`, agent rule files, and `.monocle/topology.json`. |
| `Assets/Monocle/Configure AI Agents & Unity CLI` | Syncs `Library/Monocle/mcp/`, `agent-context.md`, MCP configs, and harvested UPM skills; offers `com.unity.pipeline` installation on Unity 6+. |
| `Assets/Monocle/Diagnose AI Agents, Unity CLI & Safe Mode` | Logs a health report covering `monocle-mcp.js`, Node.js, MCP configs, harvested skills, `unity` CLI, worktree `UWT001`–`UWT004` checks, and script compilation state. |
| `Assets/Monocle/Monocle Project Settings...` | Opens `Edit > Project Settings > Monocle`. |
| `Assets/Monocle/Monocle Preferences...` | Opens `Edit > Preferences > Monocle`. |

---

## Unity C# Editor APIs & IDE Plugin Architecture

- **Core Assembly:** `MoritzWundke.Monocle.Editor` (`Editor/`)
- **VS Code & RSCode Module:** `MoritzWundke.Monocle.Editor.Ide.VsCode` (`Editor/Ide.VsCode/`)
- **Zed Module:** `MoritzWundke.Monocle.Editor.Ide.Zed` (`Editor/Ide.Zed/`)
- **Test Runner Adapter:** `MoritzWundke.Monocle.Editor.Testing` (`Editor/Testing/`, compiled via `versionDefines` when `com.unity.test-framework` is installed)
- **EditMode Unit Tests:** `MoritzWundke.Monocle.Editor.Tests` (`Tests/Editor/`, gated by `UNITY_INCLUDE_TESTS`)

### Authoring a Custom IDE Plugin Assembly (`IMonocleIdeBackend`)

> **Reference Sample:** `Samples~/NeovimIdePlugin/` (`MoritzWundke.Monocle.Samples.Ide.Neovim`, importable via **Window > Package Manager > Monocle > Samples**) implements full Neovim / Neovide support using only this public contract.

To add support for another IDE without modifying Monocle:

1. Create an Editor-only `.asmdef` referencing `"MoritzWundke.Monocle.Editor"`.
2. Implement `IMonocleIdeBackend` with a public or internal parameterless constructor. `MonocleIdeRouter` discovers it via `UnityEditor.TypeCache`, sorts by `Priority` (descending) then `Id` (ascending), lists it under `Preferences > Monocle > Discovered IDE Plugin Modules`, and activates it when Unity's External Script Editor matches `CanHandle`.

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

### Core Static Entry Points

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

Configure in User Settings or `<ProjectName>.code-workspace` under `"settings"`:

### Workspace, Explorer & `.meta` Settings

| Setting | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `monocle.autoSwitch` | `boolean` | `true` | Upgrade a single-folder Unity window into `<ProjectName>.code-workspace` on startup. |
| `monocle.watchManifest` | `boolean` | `true` | Watch `Packages/manifest.json` and refresh the tree when dependencies change while Unity is closed. |
| `monocle.registerGitRepositories` | `boolean` | `true` | Open parent Git repositories of writable UPM packages headlessly in Source Control. |
| `monocle.registerGitRepositoriesWithoutRemotes` | `boolean` | `false` | Include writable package Git repositories that have no configured remote. |
| `monocle.upmView.defaultLayout` | `"hierarchy" \| "source"` | `"hierarchy"` | Default grouping mode for **UPM Packages**. |
| `monocle.upmView.showMetaFiles` | `boolean` | `false` | Show `.meta` files inside **UPM Packages / Unity Explorer**. |
| `monocle.upmView.showProjectFolders` | `boolean` | `false` | Show `Assets/` and `ProjectSettings/` alongside `Packages` (**Unity Explorer Mode**). |
| `monocle.upmView.autoRevealActiveFile` | `boolean` | `true` | Select and reveal the active editor tab in the tree when visible. |
| `monocle.metaSync.enabled` | `boolean` | `true` | Move, rename, or delete companion `.meta` files whenever assets or folders are renamed or deleted in `Assets/` or editable packages. |

### Scaffolding, `.asmdef`, Live Bridge, C# & Agent Settings

| Setting | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `monocle.asmdef.referenceStyle` | `"auto" \| "name" \| "guid"` | `"auto"` | Reference format when adding `.asmdef` / `.asmref` entries (`"auto"` matches existing project style, defaulting to assembly names). |
| `monocle.asmdef.inlayHints` | `boolean` | `true` | Display resolved assembly names inline next to `"GUID:..."` references. |
| `monocle.asmdef.codeLens` | `boolean` | `true` | Show `+ Add / Manage Assembly References` CodeLenses in writable `.asmdef` / `.asmref` files. |
| `monocle.templates.fileHeader` | `string` | `""` | Header comment prepended to newly created C# scripts and shaders (`$HEADER$`). |
| `monocle.bridge.enabled` | `boolean` | `true` | Connect to the running Unity Editor over loopback IPC. |
| `monocle.bridge.autoRefreshOnStructuralChanges` | `boolean` | `true` | Trigger background `AssetDatabase.Refresh()` and `.csproj` updates when scripts, assemblies, or manifests are created, renamed, or deleted. |
| `monocle.bridge.autoRefreshDuringPlayMode` | `boolean` | `false` | Allow background auto-refresh triggers during Play Mode. |
| `monocle.yaml.assetUsageCodeLens` | `boolean` | `true` | Index Force-Text `.unity`, `.prefab`, `.asset`, and `.controller` files in a background worker and show usage CodeLenses. |
| `monocle.csharp.implicitUsageHints` | `boolean` | `true` | Show `Unity event` / `Unity callback` CodeLenses on engine-invoked methods. |
| `monocle.csharp.magicStringCompletions` | `boolean` | `true` | Provide C# string completions for Tags, Layers, Sorting Layers, Scenes, Input Axes, Coroutines, and `Invoke`. |
| `monocle.csharp.unityDocsHoverLink` | `boolean` | `true` | Show version-matched Unity Scripting Reference links on hover. |
| `monocle.csharp.includeEventXmlDocs` | `boolean` | `false` | Include `<summary>` XML comments when generating Unity Event Functions. |
| `monocle.agents.autoSync` | `boolean` | `true` | Sync `Library/Monocle/mcp/monocle-mcp.js`, `agent-context.md`, workspace MCP configs, harvested UPM skills, and active Style Guides. |
| `monocle.styleGuide.autoVerifyOnSave` | `boolean` | `false` | Run topology, `.meta` GUID, `rootNamespace`, and optional Rigor verification when `.cs`, `.asmdef`, or `.asmref` files are saved. |

---

## IDE Commands Reference

### Workspace, Explorer & `.meta` Commands

| Command ID | Title | Description |
| :--- | :--- | :--- |
| `monocle.switchNow` | `Monocle: Switch to Unity .code-workspace` | Switch from a single-folder Unity root into `<Project>.code-workspace`. |
| `monocle.resetCSharpCache` | `Monocle: Reset C# Dev Kit & Roslyn Workspace Cache` | Clear `.vs` cache state and restart the Roslyn language server. |
| `monocle.refreshUpmPackages` | `Monocle: Refresh UPM Packages` | Reload the UPM & Assembly index and refresh Git statuses. |
| `monocle.toggleShowProjectFolders` | `Monocle: Toggle Assets & ProjectSettings in View (Unity Explorer Mode)` | Toggle between UPM-only view and **Unity Explorer** (`Assets` + `Packages` + `ProjectSettings`). |
| `monocle.toggleShowMetaFiles` | `Monocle: Toggle Unity .meta Files in UPM View` | Toggle `.meta` file visibility in the tree. |
| `monocle.filterEditableOnlyOn` / `filterEditableOnlyOff` | `Filter: Show Editable Packages Only` / `Show All UPM Packages` | Toggle the editable-only package filter. |
| `monocle.switchLayoutHierarchy` / `switchLayoutBySource` | `Layout: Dependency Hierarchy` / `Group Packages by Source` | Switch grouping between *Direct / Implicit / Modules* and *Source buckets*. |
| `monocle.revealActiveFileInUpm` | `Monocle: Reveal Active File in UPM Packages` | Expand and select the active editor file in the tree. |
| `monocle.navigateToDependency` | `Reveal Dependency Package` | Jump from a `Dependencies` entry to the target UPM package node. |
| `monocle.findInPackage` | `Find in Package...` | Open Find in Files scoped to the selected package or folder. |
| `monocle.openPackageJson` | `Open package.json` | Open `package.json` for the selected UPM package. |
| `monocle.newFileInPackage` / `newFolderInPackage` | `New Empty File...` / `New Folder...` | Create a file or folder inside `Assets/` or a writable UPM package. |
| `monocle.renameInPackage` / `deleteInPackage` | `Rename...` / `Delete` | Rename or delete a file/folder in a writable package with paired `.meta` sync. |
| `monocle.auditOrphanMetaFiles` | `Monocle: Check & Clean Orphaned .meta Files` | Scan `Assets/` and editable packages for orphaned `.meta` files and move selected items to Trash. |
| `monocle.openTerminalAtPackage` | `Open in Integrated Terminal` | Open a terminal at the selected package or folder. |
| `monocle.revealInOS` | `Reveal in File Manager` | Reveal the selected item in Finder / Explorer. |
| `monocle.copyPackageName` / `copyPath` | `Copy Package Name` / `Copy Path` | Copy the UPM package ID or disk path to the clipboard. |

### UPM Lifecycle, Multi-Repo Git & Worktree (`uwt`) Commands

| Command ID | Title | Description |
| :--- | :--- | :--- |
| `monocle.addUpmPackage` | `Monocle: Add or Create UPM Package...` | Search Unity Registry & OpenUPM, add by `name@version`, Git URL, or Local `file:` folder, or create a new package. |
| `monocle.removeUpmPackage` | `Monocle: Remove Package from manifest.json` | Remove a direct dependency via `PackageManager.Client` or `Packages/manifest.json`. |
| `monocle.embedPackage` | `Embed Copy into Packages/ (Make Editable)` | Copy a cached package from `Library/PackageCache/` into `Packages/<name>` and unlock write permissions. |
| `monocle.unembedPackage` | `Un-Embed Package (Restore Managed Version)` | Move `Packages/<name>` to OS Trash and restore its managed version in `Packages/manifest.json`. |
| `monocle.importUpmSample` | `Import Sample into Assets/Samples/...` | Copy a `Samples~` folder into `Assets/Samples/<DisplayName>/<Version>/<Sample>/` and mark files writable. |
| `monocle.gitFocusScm` | `Git: Show in Source Control` | Focus the Source Control panel for the package's repository. |
| `monocle.gitStagePackage` / `gitUnstagePackage` | `Git: Stage / Unstage Package Changes` | Stage or unstage changes strictly within the selected package directory. |
| `monocle.gitCheckoutBranch` | `Git: Checkout Branch...` | Switch branches on the package's enclosing Git repository. |
| `monocle.gitPullRepo` / `gitPushRepo` | `Git: Pull / Push Repository` | Pull or push the package's enclosing Git repository. |
| `monocle.gitOpenTerminalAtRepoRoot` | `Git: Open Terminal at Repository Root` | Open a terminal at `gitRepoRoot`. |
| `monocle.installUwtSkill` | `Monocle: Install unity-worktree-cow (uwt) Skill` | Install `Unity-Technologies/unity-worktree-cow` into `.agents/skills/`, configure `.gitattributes`, and wire agent worktree hooks. |
| `monocle.uwtSeedGolden` | `Monocle: Refresh Worktree Golden Snapshot (uwt seed)` | Save scenes and exit Unity cleanly (`prepareForExternalShutdown`), run `uwt seed` into `.git/uwt/golden`, and optionally reopen Unity. |
| `monocle.uwtCreateWorktree` | `Monocle: Create CoW Worktree (uwt new)` | Validate `UWT004` `file:` depth, clone a CoW worktree via `uwt new`, run `--worktree-init`, and open the new `.code-workspace`. |
| `monocle.uwtOpenWorktree` | `Monocle: Switch / Open Worktree...` | List active Git and CoW worktrees (with live Unity Editor badges) and open the chosen worktree. |
| `monocle.uwtRemoveWorktree` | `Monocle: Remove CoW Worktree` | Check `Temp/UnityLockfile` and remove a worktree via `uwt remove`. |
| `monocle.diagnoseWorktrees` | `Monocle: Diagnose AI Agents & Worktrees` | Run AI agent, Unity CLI, Safe Mode, and `UWT001`–`UWT004` Copy-on-Write worktree diagnostics. |

### Scaffolding & `.asmdef` Commands

| Command ID | Title | Description |
| :--- | :--- | :--- |
| `monocle.newUnityItem` | `Monocle: New Unity Item... (All Templates)` | Context-ranked picker across all 20 C#, Shader, UI Toolkit, Assembly, and Package templates. |
| `monocle.createUpmPackage` | `Monocle: Create New UPM Package...` | 4-step wizard generating `Embedded` or external `Local` UPM packages. |
| `monocle.newRuntimeAsmdef` / `newEditorAsmdef` | `Monocle: Runtime / Editor Assembly (.asmdef)` | Scaffold a Runtime or Editor `.asmdef` with inferred namespace and sibling references. |
| `monocle.newEditModeTestAsmdef` / `newPlayModeTestAsmdef` | `Monocle: EditMode / PlayMode Test Assembly (.asmdef)` | Scaffold an NUnit test `.asmdef` with `TestRunner`, `nunit.framework.dll`, and `UNITY_INCLUDE_TESTS`. |
| `monocle.newAsmref` | `Monocle: Assembly Definition Reference (.asmref)` | Scaffold an `.asmref` targeting an existing workspace assembly. |
| `monocle.newMonoBehaviour` / `newScriptableObject` | `Monocle: MonoBehaviour` / `ScriptableObject` | Quick-create commands for `MonoBehaviour` and `ScriptableObject`. |
| `monocle.newCSharpClass` / `newCSharpInterface` | `Monocle: C# Class` / `C# Interface` | Quick-create commands for plain C# classes and interfaces. |
| `monocle.newEditorWindow` / `newCustomEditor` / `newPropertyDrawer` | `Monocle: EditorWindow` / `CustomEditor` / `PropertyDrawer` | Quick-create commands for Unity Editor scripts. |
| `monocle.newEditModeTestScript` / `newPlayModeTestScript` | `Monocle: EditMode / PlayMode Test Fixture` | Quick-create commands for NUnit `[Test]` and `[UnityTest]` fixtures. |
| `monocle.manageAsmdefReferences` | `Monocle: Manage Assembly References...` | Multi-select picker to add or remove assembly references in an `.asmdef`. |
| `monocle.changeAsmrefTarget` | `Monocle: Change Target Assembly...` | Retarget an `.asmref` to another `.asmdef`. |
| `monocle.convertAsmdefRefsToNames` / `convertAsmdefRefsToGuids` | `Monocle: Convert Assembly References to Readable Names / GUIDs` | Convert all resolvable references in an `.asmdef` between names and `"GUID:..."` tokens. |
| `monocle.addDependencyToPackageJson` | `Add UPM Dependency to package.json` | Quick Fix command adding `"<depName>": "<depVersion>"` to `package.json` `"dependencies"`. |

### Live Bridge, Console, Test Runner, C# & Agent Commands

| Command ID | Title | Description |
| :--- | :--- | :--- |
| `monocle.unityRefresh` | `Monocle: Refresh & Recompile Unity Editor` | Run `AssetDatabase.Refresh()` and `.csproj` regeneration over live IPC. |
| `monocle.unityReconnect` | `Monocle: Reconnect to Unity Editor` | Retry IPC connection via `Library/Monocle/bridge.json`. |
| `monocle.unityTogglePlay` / `unityTogglePause` / `unityStep` | `Monocle: Unity: Play / Stop`, `Pause / Unpause`, `Step Single Frame` | Control Unity Play Mode from the IDE. |
| `monocle.focusUnityConsole` / `clearUnityConsole` | `Monocle: Focus / Clear Unity Console` | Focus or clear the **Unity Console** panel (and Unity's internal Console). |
| `monocle.discoverUnityTests` | `Monocle: Refresh Unity EditMode & PlayMode Tests` | Refresh the **Testing** sidebar from Unity's `TestRunnerApi` (or offline C# discovery). |
| `monocle.pingInUnity` | `Highlight in Unity Editor` | Select and ping an asset or Hierarchy GameObject in Unity. |
| `monocle.showYamlUsages` | `Show Unity Scene & Prefab Asset Usages` | Open the QuickPick of Scene, Prefab, and `UnityEvent` usages for a class or method. |
| `monocle.rebuildYamlIndex` | `Monocle: Rebuild Unity Scene & Prefab Usage Index` | Force a full background rescan of `.unity`, `.prefab`, `.asset`, and `.controller` files. |
| `monocle.renameSerializedField` | `Monocle: Rename Serialized Field Safely (Add [FormerlySerializedAs])...` | Rename a serialized field across the solution and insert `[FormerlySerializedAs("<oldName>")]`. |
| `monocle.generateUnityEventFunctions` | `Monocle: Generate Unity Event Functions...` | Multi-select picker inserting Unity lifecycle callbacks into the enclosing class. |
| `monocle.openUnityDocs` | `Monocle: Open Unity Scripting Reference` | Open local offline or version-matched `docs.unity3d.com` documentation for the symbol under cursor. |
| `monocle.installUnityAnalyzers` | `Monocle: Install or Update Microsoft.Unity.Analyzers (Roslyn)` | Download `Microsoft.Unity.Analyzers.dll` via Unity and wire `<Analyzer>` entries into editable `.csproj` files. |
| `monocle.configureAgents` | `Monocle: Configure AI Agents, MCP & Unity CLI...` | Menu to sync MCP & UPM skills, install `com.unity.pipeline` (Unity 6+), configure global AI clients via `unity` CLI, or open `agent-context.md`. |
| `monocle.diagnoseUnityCliAndAgents` | `Monocle: Diagnose AI Agents, Unity CLI & Safe Mode` | Report health for `monocle-mcp`, MCP configs, UPM skills, `unity` CLI / Pipeline, worktrees, and Safe Mode `CS####` errors. |
| `monocle.openAgentContext` | `Monocle: Open AI Agent Project Context Map` | Open `Library/Monocle/agent-context.md` in the editor. |
| `monocle.initializeStyleGuide` | `Monocle: Initialize or Configure Unity Style Guide...` | Enable `unity-modern` or `minimal` presets, sync UPM `MonocleStyle~` packs, scaffold a Style Pack, edit `Monocle.json`, or remove managed blocks. |
| `monocle.syncStyleGuide` | `Monocle: Sync Unity Style Guide & Agent Rules` | Re-compile `.editorconfig`, `Monocle.globalconfig`, `AGENTS.md`, `CLAUDE.md`, Cursor/Windsurf/Copilot rules, `.gitignore`, and `.monocle/topology.json`. |
| `monocle.verifyStyle` | `Monocle: Verify Style, .meta GUIDs, Assemblies & Rigor Invariants` | Run `MONOCLE001`–`MONOCLE005` topology checks, optional [`rigor`](https://github.com/moritz-wundke/rigor) CLI rules, and Unity/Roslyn diagnostics. |

---

## `monocle-unity` MCP Server & CLI (`monocle-mcp.js`)

Staged to `Library/Monocle/mcp/monocle-mcp.js`. Runs as an MCP JSON-RPC 2.0 stdio server or a one-shot CLI:

```bash
node Library/Monocle/mcp/monocle-mcp.js                         # Start MCP stdio server
node Library/Monocle/mcp/monocle-mcp.js --list-tools            # Print available tools & schemas as JSON
node Library/Monocle/mcp/monocle-mcp.js --tool <name> [--args '{}']
node Library/Monocle/mcp/monocle-mcp.js --worktree-init [path] [--json] [--allow-shared-writes]
node Library/Monocle/mcp/monocle-mcp.js --worktree-doctor | --worktree-list | --worktree-seed
node Library/Monocle/mcp/monocle-mcp.js --worktree-create | --worktree-open | --worktree-remove | --worktree-install-skill
```

| Tool / Resource URI | Description |
| :--- | :--- |
| `unity_project_overview` | Unity version, render pipeline, `.slnx`/`.sln`, live Editor state, UPM summary, and Safe Mode / CLI status. |
| `unity_list_upm_packages` | Lists UPM packages with `resolvedPath`, read-only status, version, source, dependencies, assemblies, and `Samples~`. |
| `unity_search_upm_packages` | Searches Unity Registry (live) and OpenUPM (online or when Unity is offline). |
| `unity_manage_upm_packages` | Adds (`packagesToAdd`), removes (`packagesToRemove`), embeds (`embedPackageId`), or un-embeds (`unembedPackageId`) UPM packages, auto-wiring `package.openupm.com` `scopedRegistries`. |
| `unity_refresh_and_compile` | Runs `AssetDatabase.Refresh()` + `.csproj` sync and returns structured `CS####` compile errors. |
| `unity_get_console_logs` | Fetches filtered Unity Console logs (`level`, `search`, `sinceId`, `limit`), falling back to `Editor.log` offline. |
| `unity_set_play_mode` | Controls Play Mode (`play`, `stop`, `togglePlay`, `pause`, `unpause`, `togglePause`, `step`). |
| `unity_run_tests` | Discovers or executes EditMode and PlayMode NUnit tests with pass/fail diagnostics. |
| `unity_find_yaml_usages` | Finds Scene, Prefab, ScriptableObject, Animator, and `UnityEvent` usages with Hierarchy paths. |
| `unity_inspect_assemblies` | Lists `.asmdef` / `.asmref` assemblies and runs all 7 Monocle assembly/UPM dependency diagnostics. |
| `unity_move_or_delete_asset` | Moves, renames, or deletes Unity assets while preserving `.meta` GUIDs. |
| `unity_cli_doctor` | Diagnoses Node.js, `monocle-mcp`, official `unity` CLI, `com.unity.pipeline`, and `Editor.log` Safe Mode errors. |
| `unity_get_style_guide` | Returns active C# Style Guide rules, UPM `MonocleStyle~` packs, and the enclosing `.asmdef` (`rootNamespace`, `isEditorOnly`, read-only scope) for a path or assembly. |
| `unity_verify_style` | Runs `MONOCLE001`–`MONOCLE005` read-only, `.meta` GUID, `rootNamespace`, and `UnityEditor` checks, optional [`rigor check`](https://moritz-wundke.github.io/rigor/), and Unity/Roslyn diagnostics. |
| `monocle://project/agent-context` | Markdown UPM & Assembly context map (`Library/Monocle/agent-context.md`). |
| `monocle://project/upm-packages` | UPM & Assembly JSON index (`Library/Monocle/upm-packages.json` v2). |
| `monocle://project/style-guide` | Compiled Unity C# & multi-agent Markdown rules and `.editorconfig` preview. |
| `monocle://project/topology` | `.monocle/topology.json` snapshot (`editableRoots`, `readOnlyRoots`, worktree metadata, `.asmdef` DAG, Rigor rule packs). |
| `unity-style-guide` *(Prompt)* | MCP prompt returning pre-edit C# style rules and assembly `rootNamespace` context for an optional `filePath`. |

---

## Diagnostic Codes

| Code | Severity | Description |
| :--- | :--- | :--- |
| `monocle.asmdef.nameMismatch` | Warning | `.asmdef` `"name"` field does not match `<FileName>.asmdef`. |
| `monocle.asmdef.selfReference` | Error | Assembly references itself by name or GUID. |
| `monocle.asmdef.duplicateReference` | Warning | Duplicate reference entry (including mixed Name + GUID resolving to the same assembly). |
| `monocle.asmdef.circularDependency` | Error | Circular dependency cycle (`A → B → A`) across workspace `.asmdef` assemblies. |
| `monocle.asmdef.platformMismatch` | Warning | Non-Editor assembly references an Editor-only assembly (`includePlatforms: ["Editor"]`). |
| `monocle.asmdef.unresolvedReference` | Warning | Referenced assembly name or `"GUID:..."` was not found in `Assets/` or registered UPM packages. |
| `monocle.asmdef.missingPackageDependency` | Warning | Editable package `.asmdef` references an assembly from another UPM package missing from `package.json` `"dependencies"`. |
| `MONOCLE001` | Error | Write-scope violation targeting a read-only path (`Library/PackageCache`, `BuiltInPackages`, or a `[SHARED-WT 🔒]` `shared-worktree-package` root). |
| `MONOCLE002` | Error / Warning | Missing companion `.meta` file on a tracked Unity asset/folder, or orphaned `.meta` file with no matching asset. |
| `MONOCLE003` | Error | Duplicate `guid:` collision across two `.meta` files inside editable roots. |
| `MONOCLE004` | Warning | C# `namespace` does not match enclosing `.asmdef` `rootNamespace`. |
| `MONOCLE005` | Error | Unguarded `using UnityEditor;` inside a non-Editor (Runtime) `.asmdef` assembly. |
| `UWT001` | Warning / Info | `unity-worktree-cow` (`uwt`) script or compatible Bash runtime (Git Bash on Windows, excluding WSL `System32\bash.exe`) not found. |
| `UWT002` | Error / Warning | Target filesystem or `worktrees.defaultParentDir` volume does not support Copy-on-Write block cloning (`uwt doctor`). |
| `UWT003` | Warning / Info | `.git/uwt/golden` snapshot is missing or has drifted more than `worktrees.goldenDriftCommitThreshold` commits behind `HEAD`. |
| `UWT004` | Error | Nested worktree directory depth breaks relative `file:../` UPM dependencies declared in `Packages/manifest.json`. |

---

## On-Disk & Live IPC Schemas

### 1. UPM & Assembly Index (`Library/Monocle/upm-packages.json` — Schema `v2`)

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

### 2. Live IPC Bridge (`Library/Monocle/bridge.json` — Schema `v2`) & NDJSON Protocol

Written atomically by `MonocleBridgeServer` while the Unity Editor is running (updated to `"status": "domainReload"` or `"restart"` during reloads and deleted on Editor quit):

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

Clients verify `projectRootHash` (16-char SHA-256 over resolved physical `realpath` with `/` separators and platform case-folding on Windows/macOS) before connecting to `127.0.0.1:<port>` over newline-delimited JSON (`\n`):

- **Handshake:** Client sends `{ "type": "hello", "token": "<sessionToken>", "client": "monocle-vscode" }`; server replies `{ "type": "welcome", "state": { ... } }` (followed by `logHistory` if buffered logs exist).
- **RPC Methods (`{ "id", "method", "params" }` → `{ "id", "type": "response", "ok": true, "result" }`):**
  - `ping` / `getState` — Editor state snapshot (`unityVersion`, `isPlaying`, `isPaused`, `isCompiling`, `isUpdating`, `scriptCompilationFailed`, `hasTestFramework`).
  - `refresh` — Runs `AssetDatabase.Refresh()` and regenerates `.csproj` / `.sln` files (`{ "force": bool }`).
  - `setPlayMode` — Controls Play Mode (`{ "action": "play" | "stop" | "togglePlay" | "pause" | "unpause" | "togglePause" | "step" }`).
  - `getConsoleLogs` — Ring-buffer query (`{ "level", "search", "sinceId", "limit" }`).
  - `clearConsole` — Clears Unity's Console and broadcasts `logCleared`.
  - `getCompilationState` — Compilation status and structured `CS####` diagnostics.
  - `pingAsset` — Highlights an asset or Scene GameObject (`{ "assetPath": "Assets/...", "gameObjectName": "Canvas/HUD", "openScene": false }`).
  - `moveOrDeleteAsset` — GUID-safe `AssetDatabase.MoveAsset` / `MoveAssetToTrash`.
  - `upmSearch` — `UnityEditor.PackageManager.Client.SearchAll()` / `Search(packageId)`.
  - `upmAddAndRemove` — `PackageManager.Client.AddAndRemove(packagesToAdd, packagesToRemove)`.
  - `installAnalyzers` — Downloads `Microsoft.Unity.Analyzers` into `Library/Monocle/Analyzers/` and updates `.csproj` files.
  - `syncAgents` — Runs `MonocleAgentSync.SyncAgentEnvironment(...)`.
  - `syncStyleGuide` — Runs `MonocleStyleSync.SyncStyleGuide(...)`.
  - `verifyStyle` — Queries live Unity compilation and Roslyn (`CS####`/`UNT####`/`IDE####`) diagnostics.
  - `prepareForExternalShutdown` — Prompts to save modified scenes, flushes assets and workspace sync, removes `bridge.json`, and exits Unity cleanly before `uwt seed`.
  - `discoverTests` / `runTests` — Discovers or executes `EditMode` and `PlayMode` NUnit tests via `TestRunnerApi`.
- **Push Events (`{ "type": "event", "event", "data" }`):** `state`, `reloading`, `log`, `logHistory`, `logCleared`, `testsInvalidated`, `testRunStarted`, `testStarted`, `testFinished`, `testRunFinished`.

### 3. Project Topology Manifest (`.monocle/topology.json` — Schema `v1`)

Exported during Style Guide sync (`styleGuide.verifier.exportTopologyManifest: true`) for `unity_verify_style` and offline verifiers such as [Rigor](https://moritz-wundke.github.io/rigor/):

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
