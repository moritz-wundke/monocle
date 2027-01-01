---
id: installation
title: Installation
sidebar_label: Installation
sidebar_position: 2
---

# Installation

Monocle ships both the Unity package and its companion editor integrations in one UPM repository:

1. **`com.moritzwundke.monocle`** — Unity Editor package with `TypeCache`-discovered IDE backends (`Editor/` core, `Editor/Ide.VsCode/`, `Editor/Ide.Zed/`, and conditional `Editor/Testing/` NUnit adapter).
2. **IDE Extensions & Servers (`VSCodeExtension~/` + `ZedExtension~/`)** — `monocle-vscode` (packaged into a `.vsix` by Unity), `monocle-unity` (`ZedExtension~/` + `monocle-lsp.js` for Zed), and `monocle-mcp.js` (Node.js MCP server and CLI).

![Unity Editor Assets > Monocle menu and Solution / IDE installation report](/img/screenshots/unity-monocle-menu.png)

---

## Requirements

- **Unity:** `2021.3` LTS or newer (supports Unity 6 `.slnx` and `.sln` solutions).
- **C# Project Generator:** `com.unity.ide.visualstudio` (`2.0.22+` recommended for SDK-style `.csproj` output; remove the deprecated `com.unity.ide.vscode` package if present).
- **Unity Test Framework *(Optional)*:** `com.unity.test-framework` (activates Monocle's EditMode & PlayMode test adapter via `versionDefines`).
- **Node.js *(Recommended)*:** Node.js `18+` for `monocle-mcp.js`, Zed's `[Monocle]` tasks and `monocle-unity-lsp`, and `--worktree-init` CLI operations.
- **Code Editor:**
  - **VSIX Editors (`^1.85.0`):** VS Code, RSCode, Antigravity, GrokCode, Cursor, Windsurf, VSCodium, or compatible forks.
  - **Zed:** Zed, Zed Preview, or Zed Nightly with Zed's **C#** (`roslyn`) extension, optional **Unity Debugger** extension, and optional **`monocle-unity`** extension.
  - **Other Editors:** Selecting Rider, Visual Studio, or Unity's internal opener puts Monocle into Dormant Mode without modifying existing workspace files.
- **C# & Debugger Extensions:**
  - A Roslyn C# language server (**C# Dev Kit**, **DotRush** on Open VSX / RSCode, **OmniSharp**, or Zed's **C#** extension).
  - A Unity debugger (`visualstudiotoolsforunity.vstuc`, DotRush `"type": "unity"`, or Zed's `unity-debugger`) for `F5` and Debug Test attachment.

---

## Step 1: Install the Unity Package

### Option A — OpenUPM (Recommended)

Run from your Unity project root with [`openupm-cli`](https://github.com/openupm/openupm-cli):

```bash
openupm add com.moritzwundke.monocle
```

Or add the OpenUPM scoped registry under **Edit > Project Settings > Package Manager** or in `Packages/manifest.json`:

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

### Option B — UPM Git URL

Add to `Packages/manifest.json`:

```json
{
  "dependencies": {
    "com.moritzwundke.monocle": "https://github.com/moritz-wundke/monocle.git#v0.8.0"
  }
}
```

Or in Unity: open **Window > Package Manager**, click **`+` > Add package from git URL...**, and enter `https://github.com/moritz-wundke/monocle.git#v0.8.0` (omit `#v0.8.0` to track `main`).

### Option C — Local or Embedded Package

- **Embedded:** Clone or copy into `<UnityProject>/Packages/com.moritzwundke.monocle`.
- **Local `file:` Path:** Reference a relative path in `Packages/manifest.json`:
  ```json
  "com.moritzwundke.monocle": "file:../../packages/com.moritzwundke.monocle"
  ```

---

## Step 2: Install Your Editor Integration

### Option A — VS Code, RSCode, Antigravity, Cursor, Windsurf & VSCodium (`.vsix`)

Unity builds the `.vsix` directly from `VSCodeExtension~/` without requiring npm or external build tools:

1. In Unity, open **Edit > Project Settings > Monocle** and click **Install / Update Extension (.vsix)** (or select **Assets > Monocle > Install or Update IDE Extension**).
2. Monocle creates `Temp/monocle-vscode-<version>.vsix` and installs it via CLI into your active External Script Editor and detected VSIX editors.
3. In your editor, run **`Developer: Reload Window`** from the Command Palette (`Cmd+Shift+P` / `Ctrl+Shift+P`). For portable editors without a CLI on `PATH`, run **`Extensions: Install from VSIX...`** and pick `Temp/monocle-vscode-<version>.vsix`.

### Option B — Zed (`Zed`, `Zed Preview`, `Zed Nightly`)

1. Select **Zed** under **Edit > Preferences > External Tools**. Monocle syncs `.zed/settings.json` (`roslyn` LSP, JSON schemas, `.meta` exclusions, `read_only_files`, and `monocle-unity` MCP `context_servers`), `.zed/debug.json`, `.zed/tasks.json` (21 `[Monocle]` tasks), and the **`UPM Packages`** multi-root worktree hub.
2. In Zed (`Cmd+Shift+X` / `Ctrl+Shift+X`), install the **C#** (`roslyn`) extension (and optionally **Unity Debugger**), and ensure **Node.js `18+`** is on `PATH`.
3. *(Recommended)* In Unity, open **Edit > Project Settings > Monocle** and click **Install Zed Extension** (or run **Assets > Monocle > Install or Update IDE Extension**). This installs the precompiled `monocle-unity` (`wasm32-wasip2`) extension into Zed (no Rust toolchain needed) and enables `monocle-unity-lsp` for test Code Actions, `.asmdef` GUID inlay hints, YAML usage hints, `[FormerlySerializedAs]` refactors, string completions, `.meta` rename sync, and snippets. Run **`zed: reload extensions`** in Zed if it is already open.

*(For the **Neovim** plugin sample, see **[Supported IDEs & Setup](./supported-ides.mdx?monocle-ide=neovim)**.)*

---

## Step 3: Check Unity External Tools

1. Open **Edit > Preferences > External Tools** (or **Edit > Project Settings > Monocle**).
2. Set **External Script Editor** to your IDE.
3. Under **Generate .csproj files for**, enable **Embedded packages** and **Local packages**.
4. Click **Regenerate project files**.

Run **Assets > Monocle > Diagnose Solution & IDE Integration** at any time to verify `.csproj` and IDE setup.

---

## Step 4: Install `Microsoft.Unity.Analyzers` *(Optional)*

To enable Unity Roslyn diagnostics and Quick Fixes (`UNT0001`–`UNT0039`, such as `UnityEngine.Object` null-coalescing checks, `CompareTag`, and empty `Update()` warnings):

- **From Unity:** Run **Assets > Monocle > Install or Update Unity Roslyn Analyzers**.
- **From a VSIX Editor (connected to Unity):** Run **`Monocle: Install or Update Microsoft.Unity.Analyzers (Roslyn)`**.

Monocle downloads `Microsoft.Unity.Analyzers.dll` from NuGet into `Library/Monocle/Analyzers/` and injects `<Analyzer Include="..." />` into editable `.csproj` files (`Assets/` and writable `Embedded` / `Local` packages, skipping `Library/PackageCache`) when `enableUnityRoslynAnalyzers` is `true`.

---

## Next Steps

- **[Supported IDEs & Setup](./supported-ides.mdx)** — Compare editor capabilities and configure C#, debugging, and MCP.
- **[Getting Started](./getting-started.md)** — Workspace sync, multi-root mounting, and Unity debugging.
- **Usage Guides:** **[VS Code & VSIX Editors](/docs/guides/vscode)** · **[Zed](/docs/guides/zed)**.
