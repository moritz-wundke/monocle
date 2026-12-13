# Monocle (`com.moritzwundke.monocle`)

**Super-powered Unity extension for Visual Studio Code. Gives you a complete vision over your project.**

Monocle connects Unity and Visual Studio Code with two lightweight companion pieces—a Unity Editor package (`com.moritzwundke.monocle`) and a VS Code extension (`monocle-vscode`)—so you can see, navigate, search, and manage your entire Unity project without blind spots.

## Features

- **Complete Project & Package Explorer:** Browse *every* package in your Unity project from a dedicated **UPM Packages** view in VS Code—local, embedded, registry, Git, tarball, transitive dependencies, and built-in Unity modules. Inspect dependency trees, search within any package, hide `.meta` noise, spot ignored folders (`Samples~`, `Documentation~`), and rename or delete files with automatic `.meta` file syncing.
- **Read-Only Protection & One-Click Embed:** Instantly see which packages are editable and which are managed by Unity. Cached and built-in packages are marked with lock badges and protected from accidental edits in VS Code, with a one-click **Embed Copy into `Packages/`** action whenever you want to customize a package locally.
- **Clean Multi-Repo Git Integration:** Develop local packages and Git monorepos without duplicate workspace folders cluttering your sidebar. Monocle automatically connects your editable packages' Git repositories to VS Code Source Control so diffs, blame, branch status, and package-level Git actions (*Stage Package Changes*, *Checkout Branch*, *Open Terminal at Repository Root*) just work.
- **Automatic Workspace, C# & Debugger Sync:** Keeps your `.code-workspace`, C# solution (`.sln` and Unity 6 `.slnx`), Quick Open (`Ctrl+P`) search paths, and **"Attach to Unity Editor"** debugger setup automatically in sync whenever packages or scripts change—plus built-in diagnostics for C# Dev Kit.

## Installation

### 1. Unity Package (via UPM Git URL)
Add to your Unity project's `Packages/manifest.json`:

```json
"com.moritzwundke.monocle": "https://github.com/moritz-wundke/monocle.git"
```

### 2. Companion VS Code Extension
In Unity, run **Assets > Monocle > Install or Update VS Code Extension** (automatically packages `VSCodeExtension~` into a `.vsix` and installs it into VS Code / Antigravity / Cursor).

### Configuration
Run **Assets > Monocle > Create or Edit Config** in Unity to customize `ProjectSettings/Monocle.json`:

```json
{
  "autoSyncOnSlnGeneration": true,
  "includeEmbeddedPackages": true,
  "registerGitRepositories": true,
  "registerGitRepositoriesWithoutRemotes": false,
  "enforceReadOnlyPackages": true,
  "injectUnityAttachLaunchConfig": true,
  "excludedPackages": [
    "com.moritzwundke.monocle"
  ]
}
```
