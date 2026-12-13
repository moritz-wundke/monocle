---
id: api-reference
title: API, Settings & Commands Reference
sidebar_label: API & Config Reference
sidebar_position: 4
---

# API, Settings & Commands Reference

Complete reference for Monocle's Unity project configuration, Unity Editor menus and C# API, generated UPM index schema, and companion IDE extension settings and commands.

---

## Unity Project Configuration (`ProjectSettings/Monocle.json`)

Run **Assets > Monocle > Create or Edit Config** in Unity Editor to generate and open `ProjectSettings/Monocle.json` (supports standard JSON as well as `//` and `/* */` JSONC comments and trailing commas).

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
  "excludedPackages": [
    "com.moritzwundke.monocle"
  ]
}
```

| Field | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `autoSyncOnSlnGeneration` | `bool` | `true` | Automatically sync `.code-workspace` and `Library/Monocle/upm-packages.json` on editor load, UPM package registration changes, and `.sln` / `.csproj` generation. |
| `includeEmbeddedPackages` | `bool` | `true` | Mount writable `Embedded` packages (`Packages/<pkg>`) as `[UPM]` top-level workspace folders alongside external `Local` packages. |
| `includeReadOnlyPackages` | `bool` | `true` | Mount cached and built-in read-only UPM packages (`Library/PackageCache` & `BuiltInPackages`) as `[UPM] 🔒` workspace folders so they appear in Workspace Explorer and are indexed by Quick Open (`Ctrl+P`) and Find in Files (`Ctrl+Shift+F`). |
| `includeTransitivePackages` | `bool` | `true` | When `includeReadOnlyPackages` is enabled, also mount transitive UPM dependencies (such as `ResourceManager` or `Scriptable Render Pipeline Core`) alongside direct `manifest.json` dependencies. |
| `includeUnityModules` | `bool` | `false` | Include built-in engine module marker folders (`com.unity.modules.*`) in `.code-workspace`. Disabled by default because module folders contain no C# source files. |
| `registerGitRepositories` | `bool` | `true` | Discover enclosing Git repositories of writable UPM packages and configure `git.openRepositoryInParentFolders` + headless Source Control registration. |
| `registerGitRepositoriesWithoutRemotes` | `bool` | `false` | Include writable package Git repositories that have **no** configured Git remote in Source Control. When `false`, local-only repos without remotes are omitted from Source Control unless explicitly opened. |
| `enforceReadOnlyPackages` | `bool` | `true` | Inject `files.readonlyInclude` (`**/Library/PackageCache/**`, `**/Resources/PackageManager/BuiltInPackages/**`) and `files.readonlyExclude` (`**/Packages/**`) into `.code-workspace`. |
| `injectUnityAttachLaunchConfig` | `bool` | `true` | Ensure a `vstuc` `"Attach to Unity Editor"` launch configuration exists in `.code-workspace`. |
| `excludedPackages` | `string[]` | `["com.moritzwundke.monocle"]` | Package names or trailing-wildcard prefixes (e.g. `"com.mycompany.internal.*"`) excluded from being mounted as `[UPM]` folders in `.code-workspace` and from missing-`.csproj` warnings. Excluded packages still appear in **UPM Packages**. |

---

## Unity Editor Menu Commands

All Unity menu items live under **`Assets > Monocle`**:

| Menu Path | Action |
| :--- | :--- |
| `Assets/Monocle/Sync Workspace Now` | Immediately syncs `<ProjectName>.code-workspace` and `Library/Monocle/upm-packages.json` and logs a summary to the Unity Console. |
| `Assets/Monocle/Create or Edit Config` | Creates `ProjectSettings/Monocle.json` with default values if missing and opens it in the OS default editor. |
| `Assets/Monocle/Diagnose Solution & C# Dev Kit` | Inspects `com.unity.ide.visualstudio`, warns if deprecated `com.unity.ide.vscode` is present, checks `.slnx` / `.sln`, and verifies that every `.asmdef` inside `Local` and `Embedded` packages is linked in the solution. |
| `Assets/Monocle/Install or Update IDE Extension` | Packages `VSCodeExtension~/` into `Temp/monocle-vscode-<version>.vsix` and installs it into Unity's configured External Script Editor as well as detected Antigravity, GrokCode, Cursor, Windsurf, VSCodium, and VS Code installations. |

---

## Unity C# Editor API

Namespace: **`MoritzWundke.Monocle.Editor`**  
Assembly Definition: **`MoritzWundke.Monocle.Editor`** (Editor-only)

### `MonocleWorkspaceSync`

```csharp
namespace MoritzWundke.Monocle.Editor
{
    [InitializeOnLoad]
    public sealed class MonocleWorkspaceSync : AssetPostprocessor
    {
        public static void SyncWorkspace(
            bool silent,
            string slnPathOverride,
            string slnContentOverride);

        public static void SyncWorkspaceMenu();
        public static void CreateOrEditConfigMenu();
        public static void DiagnoseSlnMenu();
        public static void InstallVsCodeExtensionMenu();

        // Unity AssetPostprocessor callbacks
        public static string OnGeneratedSlnSolution(string path, string content);
        public static void OnGeneratedCSProjectFiles();
    }
}
```

| Method | Description |
| :--- | :--- |
| `SyncWorkspace(bool silent, string slnPathOverride, string slnContentOverride)` | Programmatically runs a full workspace and UPM index sync. Pass `silent: true` in automated build/editor pipelines to suppress informational console logs when nothing requires user attention, and `null` for `slnPathOverride` / `slnContentOverride` to auto-detect `<ProjectName>.slnx` or `<ProjectName>.sln` on disk. |
| `SyncWorkspaceMenu()` | Menu handler equivalent to `SyncWorkspace(silent: false, null, null)`. |
| `CreateOrEditConfigMenu()` | Ensures `ProjectSettings/Monocle.json` exists on disk and opens it. |
| `DiagnoseSlnMenu()` | Runs C# solution diagnostics and writes the report to `Debug.Log`. |
| `InstallVsCodeExtensionMenu()` | Builds the `.vsix` bundle from `VSCodeExtension~/` and installs it into detected editors (or reveals the `.vsix` in Finder/Explorer if no CLI is found). |

---

## IDE Extension Settings (`monocle.*`)

Configure these in your editor's User Settings or `<ProjectName>.code-workspace` under `"settings"`:

| Setting | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `monocle.autoSwitch` | `boolean` | `true` | Automatically switch a single-folder Unity window into its matching `<ProjectName>.code-workspace` session on startup. |
| `monocle.watchManifest` | `boolean` | `true` | Watch `Packages/manifest.json` and notify when dependencies are edited outside Unity so you know to focus Unity to re-resolve packages. |
| `monocle.registerGitRepositories` | `boolean` | `true` | Headlessly open parent Git repositories of writable UPM packages in Source Control. Overrides `ProjectSettings/Monocle.json` when explicitly set in editor settings. |
| `monocle.registerGitRepositoriesWithoutRemotes` | `boolean` | `false` | Include writable UPM package Git repositories without a configured Git remote in Source Control. Overrides `ProjectSettings/Monocle.json` when explicitly set. |
| `monocle.upmView.defaultLayout` | `"hierarchy" \| "source"` | `"hierarchy"` | Default grouping mode for **UPM Packages** (`"hierarchy"` shows Direct / Implicit / Modules; `"source"` groups by Editable / Registry / Git & Tarball / Built-in / Modules). |
| `monocle.upmView.showMetaFiles` | `boolean` | `false` | Display Unity `.meta` files inside the **UPM Packages** tree view. |
| `monocle.upmView.autoRevealActiveFile` | `boolean` | `true` | Automatically select and reveal the active editor tab inside **UPM Packages** whenever the view is visible. |

---

## IDE Commands

### Command Palette & View Toolbar Commands

| Command ID | Title | Description |
| :--- | :--- | :--- |
| `monocle.switchNow` | `Monocle: Switch to Unity .code-workspace` | Manually switch from a single-folder Unity project root to its `.code-workspace` file. |
| `monocle.resetCSharpCache` | `Monocle: Reset C# Dev Kit & Roslyn Workspace Cache` | Deletes the `.vs` cache folder in the Unity root and runs `dotnet.restartServer`. |
| `monocle.refreshUpmPackages` | `Monocle: Refresh UPM Packages` | Reloads `Library/Monocle/upm-packages.json` (or disk fallback) and refreshes Git statuses. |
| `monocle.revealActiveFileInUpm` | `Monocle: Reveal Active File in UPM Packages` | Expands and focuses the currently active editor file inside **UPM Packages** (clearing the editable-only filter if needed). |
| `monocle.toggleShowMetaFiles` | `Monocle: Toggle Unity .meta Files in UPM View` | Toggles `.meta` file visibility in the **UPM Packages** tree. |
| `monocle.filterEditableOnlyOn` / `Off` | `Filter: Show Editable Packages Only` / `Show All` | Toggles the **UPM Packages** view between editable-only and all packages. |
| `monocle.switchLayoutHierarchy` / `BySource` | `Layout: Dependency Hierarchy` / `Group Packages by Source` | Switches the **UPM Packages** grouping layout. |

### Context-Menu Actions in `UPM Packages`

| Command ID | Context | Description |
| :--- | :--- | :--- |
| `monocle.findInPackage` | Any package or folder | Opens Find in Files scoped to the selected package or folder (bypassing `Library/` excludes for read-only packages). |
| `monocle.openPackageJson` | Any package | Opens the package's `package.json` in the editor. |
| `monocle.embedPackage` | Cached read-only package in `Library/PackageCache/` | Copies the cached package from `Library/PackageCache/` into `<UnityProject>/Packages/<name>` and marks all files writable (not shown on engine `Modules`). |
| `monocle.navigateToDependency` | Dependency item under `Dependencies` | Reveals and focuses the target dependency package in **UPM Packages**. |
| `monocle.newFileInPackage` / `newFolderInPackage` | Writable package or folder | Creates a new file (supporting relative subpaths) or folder inside the package. |
| `monocle.renameInPackage` / `deleteInPackage` | Writable folder or file | Renames or deletes the item **and** its companion `.meta` file together. |
| `monocle.gitFocusScm` | Package with Git repo | Explicitly opens the package's Git repository in Source Control and focuses the SCM view. |
| `monocle.gitStagePackage` / `gitUnstagePackage` | Package with Git repo | Stages (`git add`) or unstages (`git reset HEAD`) changes strictly inside that package's directory. |
| `monocle.gitCheckoutBranch` | Package with Git repo | Opens branch checkout for the package's Git repository. |
| `monocle.gitPullRepo` / `gitPushRepo` | Package with Git repo + remote | Pulls or pushes the package's Git repository. |
| `monocle.gitOpenTerminalAtRepoRoot` | Package with Git repo | Opens an integrated terminal at the package's enclosing Git repository root. |
| `monocle.openTerminalAtPackage` | Any package, folder, or file | Opens an integrated terminal at the selected package or folder path. |
| `monocle.revealInOS` | Any package, folder, or file | Reveals the path in Explorer / Finder / Linux file manager. |
| `monocle.copyPackageName` / `copyPath` | Package, dependency, folder, or file | Copies the UPM package identifier or filesystem path to the clipboard. |

---

## Authoritative UPM Index Schema (`Library/Monocle/upm-packages.json`)

Generated automatically by `MonocleWorkspaceSync.SyncWorkspace` (schema version `1`):

```json
{
  "schemaVersion": 1,
  "projectName": "MyUnityGame",
  "projectRoot": "/path/to/MyUnityGame",
  "unityVersion": "6000.0.28f1",
  "solutionFile": "MyUnityGame.slnx",
  "editorBuiltInPackagesPath": "/path/to/Unity/Hub/Editor/6000.0.28f1/Editor/Data/Resources/PackageManager/BuiltInPackages",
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
      ]
    }
  ]
}
```
