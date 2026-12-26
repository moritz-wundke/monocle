---
id: installation
title: Installation
sidebar_label: Installation
sidebar_position: 2
---

# Installation

Monocle ships everything you need inside a single Unity UPM repository:

1. **`com.moritzwundke.monocle`** — Unity Editor UPM package with modular `TypeCache`-discovered IDE backends (`Editor/` core, `Editor/Ide.VsCode/` for VS Code forks & **RSCode**, `Editor/Ide.Zed/` for **Zed**, and conditional `Editor/Testing/` NUnit adapter)
2. **Companion IDE Extensions & Built-in Servers (`VSCodeExtension~/` + `ZedExtension~/`)** — Ships `monocle-vscode` (built automatically into a `.vsix` for **VS Code, RSCode, Antigravity, GrokCode, Cursor, Windsurf, and VSCodium**), **`monocle-unity`** (`ZedExtension~/` + `monocle-lsp.js` Unity Language Server for **Zed**), and the zero-dependency **`monocle-unity` MCP server & CLI** (`monocle-mcp.js`)

![Unity Editor Assets > Monocle menu and Solution / IDE installation report](/img/screenshots/unity-monocle-menu.png)

---

## Requirements

- **Unity:** `2021.3` LTS or newer (including **Unity 6** `.slnx` and legacy `.sln` projects)
- **Unity Project Generator Package:** `com.unity.ide.visualstudio` (`2.0.22+` recommended for modern SDK-style `.csproj` generation; remove the deprecated `com.unity.ide.vscode` package if installed)
- **Unity Test Framework *(Optional)*:** `com.unity.test-framework` (when installed, Monocle automatically activates its EditMode & PlayMode test runner adapter via `versionDefines`)
- **Node.js *(Optional, Recommended)*:** Node.js `18+` for the `monocle-unity` MCP server (`monocle-mcp.js`), Zed's 13 `[Monocle]` tasks, and Zed's `monocle-unity-lsp`
- **Code Editor / IDE:**
  - **Full VSIX + `.code-workspace` Parity:** Any VSIX-compatible editor supporting API `^1.85.0` (**VS Code**, **RSCode**, **Antigravity**, **GrokCode**, **Cursor**, **Windsurf**, **VSCodium**, etc.)
  - **First-Class Zed Support:** **Zed** (`Zed`, `Zed Preview`, `Zed Nightly`, `zeditor`) with Zed's official **C#** (`roslyn`) extension, optional **Unity Debugger** DAP extension, and optional companion **`monocle-unity`** dev extension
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

## Step 2: Set Up Your Code Editor Integration

### Option A — VS Code, RSCode, Antigravity, Cursor, Windsurf & VSCodium (`.vsix`)

You do not need Node.js or external build tools to build the VSIX—the Unity package packages a compliant `.vsix` archive directly from `VSCodeExtension~/` and installs it into your detected editors:

1. In Unity Editor, open **Edit > Project Settings > Monocle** and click **Install / Update Extension (.vsix)** (or select **Assets > Monocle > Install or Update IDE Extension**).
2. Monocle builds `Temp/monocle-vscode-<version>.vsix` and installs it via CLI into your active **External Script Editor** plus any detected installations of **RSCode**, **Antigravity**, **GrokCode**, **Cursor**, **Windsurf**, **VSCodium**, and **VS Code** on Windows, macOS, or Linux.
3. In your code editor, open the Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`) and run **`Developer: Reload Window`**. *(For portable forks without a CLI binary on `PATH`, run **`Extensions: Install from VSIX...`** and select `Temp/monocle-vscode-<version>.vsix`.)*

### Option B — Zed (`Zed`, `Zed Preview`, `Zed Nightly`)

1. Select **Zed** under **Unity > Edit > Preferences > External Tools**. Monocle immediately syncs `.zed/settings.json` (`roslyn` LSP, `.asmdef` JSON schemas, `.meta` exclusions, `read_only_files` locks, and `monocle-unity` MCP `context_servers`), `.zed/debug.json` (Unity DAP), `.zed/tasks.json` (13 `[Monocle]` tasks), and the multi-root **`UPM Packages`** Zed worktree hub.
2. In Zed (`Cmd+Shift+X` / `Ctrl+Shift+X`), install Zed's **C#** (`roslyn`) extension (and optionally **Unity Debugger**), and ensure **Node.js `18+`** is on `PATH`.
3. *(Optional, Recommended — Zero Rust Required)* To enable inline NUnit test `Cmd+.` Code Actions, `.asmdef` GUID inlay hints & diagnostics, Scene/Prefab YAML usage hints, safe `[FormerlySerializedAs]` refactors, Magic-String completions, `.meta` rename sync, and Unity snippets:
   - In Unity, open **Edit > Project Settings > Monocle** and click **Install Zed Extension** (or run **Assets > Monocle > Install or Update IDE Extension**).
   - Monocle installs the precompiled `monocle-unity` (`wasm32-wasip2`) extension directly into Zed's local extensions directory and automatically activates `monocle-unity-lsp` in `.zed/settings.json`. If Zed is already running, open Zed's Command Palette (`Option+Shift+P` / `Ctrl+Shift+P`) and run **`zed: reload extensions`** (or restart Zed).

*(Using the **Neovim** plugin sample? See **[Supported IDEs & Setup](./supported-ides.mdx?monocle-ide=neovim)**.)*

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

To get Unity-specific performance and best-practice warnings + Quick Fixes (`UNT0001`–`UNT0039`, such as `CompareTag`, `GetComponent` / `Camera.main` checks, `UnityEngine.Object` null-coalescing lifetime bugs, and empty `Update()` methods) in **every** Roslyn-based editor (VS Code, RSCode, Cursor, Antigravity, Windsurf, VSCodium, Zed, and Neovim):

- **From Unity:** Run **Assets > Monocle > Install or Update Unity Roslyn Analyzers**, *or*
- **From a VSIX IDE (when connected to Unity):** Run **`Monocle: Install or Update Microsoft.Unity.Analyzers (Roslyn)`** from the Command Palette.

Monocle downloads the latest stable `Microsoft.Unity.Analyzers.dll` from NuGet into `Library/Monocle/Analyzers/` (keeping your repository free of committed binaries) and automatically wires `<Analyzer Include="..." />` strictly into editable Unity `.csproj` files (`Assets/` and writable `Embedded` / `Local` UPM packages, skipping `Library/PackageCache`) whenever `enableUnityRoslynAnalyzers` is `true` in `ProjectSettings/Monocle.json`.

---

## Next Steps

- Check **[Supported IDEs, Feature Matrix & Setup](./supported-ides.mdx)** to compare features and set up C#, Unity debugging, and MCP for your editor.
- Continue to **[Getting Started](./getting-started.md)** to see how `.code-workspace` & `.zed/` syncing, `.slnx` / `.sln` solutions, and Unity debugging work.
- Dive straight into your editor's feature guides: **[VS Code & VSIX Editors Usage Guides](/docs/guides/vscode)** or **[Zed Usage Guides](/docs/guides/zed)**.
