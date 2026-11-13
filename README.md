# Monocle (`com.moritzwundke.monocle`)

**Unified VS Code Multi-Root Workspace & Git Sync for Unity Local Packages.**

When developing UPM packages linked via `file:` in `Packages/manifest.json`, VS Code's File Explorer and Source Control views only display the host Unity project folder—hiding local packages located outside the project root.

**Monocle** automatically bridges Unity's project generation (`com.unity.ide.visualstudio`) and VS Code Multi-Root Workspaces (`.code-workspace`):

- **Automatic Workspace Sync:** Hooks into Unity's `.slnx` / `.sln` and `.csproj` generation pipeline (`AssetPostprocessor`) to generate and update `<ProjectName>.code-workspace`.
- **External `file:` & Embedded UPM Packages:** Mounts every local UPM package into the VS Code File Explorer so you can browse, edit, and search across all package code seamlessly.
- **Git Monorepo & Subfolder Discovery:** Automatically detects if a local package lives inside a parent Git repository (or submodule/worktree) and mounts the `.git` root so VS Code's Source Control tab tracks branches, diffs, and commits for every package.
- **Non-Destructive Merging:** Preserves your custom `.code-workspace` settings, manual folders, and launch configurations across Unity project regenerations.
- **Unity 6 `.slnx` & C# Dev Kit Ready:** Automatically configures `"dotnet.defaultSolution"` (supporting both `.slnx` and `.sln`), injects the `"Attach to Unity Editor"` (`vstuc`) debug configuration, and includes a built-in diagnostic tool (**Assets > Monocle > Diagnose Solution & C# Dev Kit**).
- **Direct Workspace Launch:** Works seamlessly with Unity's **Assets > Open C# Project** to open the `.code-workspace` directly.

## Installation

### Via UPM Git URL
Add the following to your Unity project's `Packages/manifest.json`:

```json
"com.moritzwundke.monocle": "https://github.com/moritz-wundke/monocle.git"
```

### Configuration
Run **Assets > Monocle > Create or Edit Config** in Unity to customize `ProjectSettings/Monocle.json`:

```json
{
  "autoSyncOnSlnGeneration": true,
  "includeEmbeddedPackages": true,
  "mountParentGitRepos": true,
  "injectUnityAttachLaunchConfig": true,
  "excludedPackages": [
    "com.moritzwundke.monocle"
  ]
}
```
