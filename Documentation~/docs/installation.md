---
id: installation
title: Installation
sidebar_label: Installation
sidebar_position: 2
---

# Installation

Monocle consists of two companion pieces that ship together in the same repository:

1. **`com.moritzwundke.monocle`** — Unity Editor UPM package with modular `TypeCache`-discovered IDE backends (`Editor/` core, `Editor/Ide.VsCode/` for VS Code forks & **RSCode**, `Editor/Ide.Zed/` for **Zed**, and conditional `Editor/Testing/` NUnit adapter)
2. **`monocle-vscode`** — Companion IDE extension & built-in `monocle-unity` MCP server for any VSIX / `.code-workspace`-compatible editor, including **RSCode**, **Antigravity**, **GrokCode**, **Cursor**, **Windsurf**, **VSCodium**, and **Visual Studio Code** (bundled inside `VSCodeExtension~/`; also powers **Zed**'s `monocle-unity` MCP `context_servers` and `.zed/tasks.json` workflows)

![Unity Editor Assets > Monocle menu and Solution / IDE installation report](/img/screenshots/unity-monocle-menu.png)

---

## Requirements

- **Unity:** `2021.3` LTS or newer (including **Unity 6** `.slnx` and legacy `.sln` projects)
- **Unity Project Generator Package:** `com.unity.ide.visualstudio` (`2.0.22+` recommended for modern SDK-style `.csproj` generation; remove the deprecated `com.unity.ide.vscode` package if installed)
- **Unity Test Framework *(Optional)*:** `com.unity.test-framework` (when installed, Monocle automatically activates its EditMode & PlayMode test runner adapter via `versionDefines`)
- **Node.js *(Optional, for `monocle-unity` MCP Server)*:** Node.js `18+` when using AI coding agents via `Library/Monocle/mcp/monocle-mcp.js`
- **Code Editor / IDE:**
  - **Full VSIX + `.code-workspace` Parity:** Any VSIX-compatible editor supporting API `^1.85.0` (**RSCode**, **Antigravity**, **GrokCode**, **Cursor**, **Windsurf**, **VSCodium**, **VS Code**, etc.)
  - **Native / Headless Zed Support:** **Zed** (`zed`, `Zed.app`, `zeditor`) with Zed's official **C#** (`roslyn`) extension and optional **Unity Debugger** DAP extension
  - **Graceful Dormant Coexistence:** Selecting Rider, Visual Studio, Vim, or Unity's internal opener automatically pauses Monocle without touching existing IDE files
- **Recommended C# & Debugger Extensions in Your IDE:**
  - Any Roslyn-based C# language server (**C#** / **C# Dev Kit**, **DotRush** on Open VSX / RSCode, **OmniSharp**, or Zed's built-in **C# `roslyn`** extension)
  - A Unity debugger extension (`visualstudiotoolsforunity.vstuc`, Open VSX DotRush `"type": "unity"`, or Zed's `unity-debugger` DAP extension) if you want `F5` / Debug Test breakpoint attachment

---

## Step 1: Install the Unity Package

### Option A — Via OpenUPM (Recommended)

Install in one command with [`openupm-cli`](https://github.com/openupm/openupm-cli) from your Unity project root:

```bash
openupm add com.moritzwundke.monocle
```

Or configure the **OpenUPM** scoped registry directly in Unity (**Edit > Project Settings > Package Manager**) or in `Packages/manifest.json`:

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

### Option B — Via UPM Git URL

Add `com.moritzwundke.monocle` to your Unity project's `Packages/manifest.json`:

```json
{
  "dependencies": {
    "com.moritzwundke.monocle": "https://github.com/moritz-wundke/monocle.git#v0.8.0"
  }
}
```

Or inside Unity Editor:

1. Open **Window > Package Manager**.
2. Click **`+` > Add package from git URL...**.
3. Paste `https://github.com/moritz-wundke/monocle.git#v0.8.0` (or omit `#v0.8.0` to track `main`) and click **Add**.

### Option C — Local or Embedded Package

For local development or monorepos:

- **Embedded:** Clone or copy the repository into `<UnityProject>/Packages/com.moritzwundke.monocle`.
- **Local Disk Path:** Reference a relative or absolute `file:` path in `Packages/manifest.json`:
  ```json
  "com.moritzwundke.monocle": "file:../../packages/com.moritzwundke.monocle"
  ```

---

## Step 2: Install the Companion IDE Extension

You do not need Node.js or external build tools to install the extension—the Unity package builds a compliant `.vsix` archive directly from `VSCodeExtension~/` and installs it into your detected editors.

1. In Unity Editor, open **Edit > Project Settings > Monocle** and click **Install / Update Extension (.vsix)** (or select **Assets > Monocle > Install or Update IDE Extension**). Project Settings also shows whether `monocle-vscode` is already installed and up to date in your active IDE.
2. Monocle packages `Temp/monocle-vscode-<version>.vsix` and automatically installs it via CLI into:
   - Your active **External Script Editor** configured in Unity (`Edit > Preferences > External Tools`), and
   - Any detected installations of **RSCode**, **Antigravity**, **GrokCode**, **Cursor**, **Windsurf**, **VSCodium**, and **VS Code** on Windows, macOS, or Linux.
3. In your code editor, open the Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`) and run **`Developer: Reload Window`**.

*(Using **Zed** or the **Neovim** plugin sample? Skip `.vsix` installation and jump straight to **[Supported IDEs, Feature Matrix & Setup](./supported-ides.mdx)**.)*

### Manual `.vsix` Installation (Works in Any Compatible Fork)

If you use a custom fork or portable editor whose CLI binary is not in a standard path:

1. Running **Assets > Monocle > Install or Update IDE Extension** builds `Temp/monocle-vscode-<version>.vsix` (and reveals it in your OS file manager if no CLI binary was auto-detected).
2. In your IDE, open the Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`) and run **`Extensions: Install from VSIX...`** (or drag the `.vsix` onto the Extensions sidebar).
3. Select `Temp/monocle-vscode-<version>.vsix` and reload the window.

---

## Step 3: Verify Unity External Tools Preferences

To ensure C# IntelliSense, Go to Definition, and debugging work across your local and embedded UPM packages:

1. In Unity Editor, open **Edit > Preferences > External Tools** (or **Edit > Project Settings > Monocle** to view the live project health dashboard, installed tools, and `.csproj` package target toggles in one place).
2. Set **External Script Editor** to your preferred IDE (**RSCode** and **Zed** are auto-discovered directly in Unity's dropdown alongside **Antigravity**, **GrokCode**, **Cursor**, **Windsurf**, **VSCodium**, **Visual Studio Code**, etc.).
3. Under **Generate .csproj files for**, enable:
   - **Embedded packages**
   - **Local packages**
4. Click **Regenerate project files**.

You can verify everything at any time by running **Assets > Monocle > Diagnose Solution & IDE Integration** and checking the Unity Console report.

---

## Step 4: Enable `Microsoft.Unity.Analyzers` *(Optional, Recommended)*

To get Unity-specific performance and best-practice warnings + Quick Fixes (`UNT0001`–`UNT0039`, such as `CompareTag`, `GetComponent` / `Camera.main` checks, `UnityEngine.Object` null-coalescing lifetime bugs, and empty `Update()` methods) in **every** Roslyn-based editor without proprietary plugins:

- **From Unity:** Run **Assets > Monocle > Install or Update Unity Roslyn Analyzers**, *or*
- **From Your IDE (when connected to Unity):** Run **`Monocle: Install or Update Microsoft.Unity.Analyzers (Roslyn)`** from the Command Palette.

Monocle downloads the latest stable `Microsoft.Unity.Analyzers.dll` from NuGet into `Library/Monocle/Analyzers/` (keeping your repository free of committed binaries) and automatically wires `<Analyzer Include="..." />` strictly into editable Unity `.csproj` files (`Assets/` and writable `Embedded` / `Local` UPM packages, skipping `Library/PackageCache`) whenever `enableUnityRoslynAnalyzers` is `true` in `ProjectSettings/Monocle.json`.

---

## Next Steps

- Check **[Supported IDEs, Feature Matrix & Setup](./supported-ides.mdx)** to compare features and set up C#, Unity debugging, and MCP for **VS Code**, **RSCode**, **Antigravity**, **Cursor**, **Windsurf**, **GrokCode**, **VSCodium**, **Zed**, or **Neovim**.
- Continue to **[Getting Started](./getting-started.md)** to see how `.code-workspace` & `.zed/` syncing, `.slnx` / `.sln` solutions, and `F5` Unity debugging work.
- Dive straight into the **[Visual Usage Guides](./guides/upm-and-unity-explorer.md)**.
