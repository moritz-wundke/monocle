---
id: style-guides-and-verification
title: Unity Style Guides, AGENTS.md Rules & Rigor Verification (Zed)
description: Enforce single-project presets or UPM MonocleStyle~ packs in Zed with managed AGENTS.md rules, editable-only Roslyn full-solution analysis, and .monocle/topology.json Rigor verification.
sidebar_label: Style Guides & Verification
sidebar_position: 9
---

# Unity Style Guides, `AGENTS.md` Rules & Rigor Verification in Zed

Enforcing C# architecture and formatting rules in Zed usually runs into three issues: Unity overwrites `.csproj` `<EditorConfigFiles>` and `<Analyzer>` nodes on regeneration, generic `.NET` Roslyn rules emit noisy `IDE*` hints on Unity scripts, and `Library/PackageCache` warnings clutter diagnostics. Monocle handles all three automatically.

![Zed showing non-destructive AGENTS.md MONOCLE:STYLE block, UPM Studio Coding Standards MonocleStyle~ pack, and Verify Unity Style Guide & .meta Pairing task with Rigor PITL](/img/screenshots/zed-style-guides-and-verification.png)

---

## 1. Quick Start: Project Preset or UPM `MonocleStyle~` Pack

### Single Project
- **In Unity:** Open **Edit > Project Settings > Monocle** and enable **Style Guide** (`unity-modern` or `minimal`), or run **Assets > Monocle > Initialize or Sync Style Guide**.
- **In Zed:** Edit `ProjectSettings/Monocle.json` (validated by `monocle-config.schema.json`), set `"styleGuide": { "enabled": true, "preset": "unity-modern" }`, and sync in Unity.

Shared files (`AGENTS.md`, `CLAUDE.md`, `.editorconfig`, `.gitignore`) are updated exclusively inside `<!-- BEGIN MONOCLE:STYLE --> ... <!-- END MONOCLE:STYLE -->` markers, preserving user-authored content outside the block.

### Cross-Project UPM `MonocleStyle~` Pack
Any UPM dependency in `Packages/manifest.json` can distribute a `MonocleStyle~/` directory (ignored by Unity's asset importer and validated in Zed by `monocle-style.schema.json`):

```text
com.studio.coding-standards/
├── package.json
└── MonocleStyle~/
    ├── monocle.style.json       # Pack ID, priority, and file paths
    ├── base.editorconfig        # C# formatting, naming & diagnostic severities
    ├── agents.rules.md          # Studio architecture & Unity constraints
    ├── Analyzers/               # Optional custom Roslyn analyzer DLLs
    └── Rigor/                   # Optional Wasm/AST structural rule packs
```

Example `MonocleStyle~/monocle.style.json`:

```json
{
  "schemaVersion": 1,
  "id": "com.studio.coding-standards",
  "priority": 100,
  "csharp": {
    "editorConfig": "base.editorconfig",
    "analyzers": [
      "Analyzers/Studio.Custom.Analyzers.dll"
    ]
  },
  "agentInstructions": {
    "root": "agents.rules.md",
    "cursorGlobs": ["**/*.cs", "**/*.asmdef", "**/*.asmref", "**/package.json"]
  },
  "rigor": {
    "rulesDir": "Rigor/"
  }
}
```

### 4-Layer Merge Order (Lowest to Highest Priority)
1. **Built-in Preset** (`"unity-modern"`, `"minimal"`, or `"none"`).
2. **Discovered UPM Style Packs** (ordered by `priority` ascending so higher numbers win).
3. **Project Overrides** (`ProjectSettings/MonocleStyle.editorconfig` and `ProjectSettings/MonocleStyle.override.md`).
4. **Package-Local Overrides** (`.editorconfig` / `AGENTS.md` inside writable `Embedded` or external `Local` worktrees).

---

## 2. How Style Guides Configure Zed & Roslyn

### Managed `AGENTS.md` Rules
Zed's Agent Panel reads root `AGENTS.md` automatically. Monocle writes mechanical formatting rules (`indent_size`, `_camelCase` private fields, braces) to `.editorconfig` and places a `< 250`-word architectural block in `AGENTS.md` covering package boundaries, `.meta` GUID safety, `UnityEngine.Object` lifetime checks, `.asmdef` `rootNamespace` alignment, and pre-completion verification:

- **External `Local` Worktree Linkage:** Links external `Local` (`file:../../packages/com.studio.gameplay`) UPM worktrees via `<ExternalPkgRoot>/AGENTS.md` so Zed's Agent Panel loads the rules regardless of which worktree is focused.
- **`.gitignore` Hygiene:** Maintains `# BEGIN MONOCLE:STYLE-ADAPTERS` in `.gitignore` for `.monocle/` and generated adapter shims so mixed-editor teams avoid dotfile churn.

### Editable-Only Roslyn Enforcement & `fullSolution` Scope
1. **Editable-Only `.csproj` Injection (`OnGeneratedCSProject`):** Attaches `<EditorConfigFiles>`, `Microsoft.Unity.Analyzers.dll`, and `MonocleStyle~/Analyzers/*.dll` only to editable `Assets/` and writable `Embedded` / `Local` `.csproj` assemblies, skipping `Library/PackageCache`.
2. **Automatic `fullSolution` Analysis:** When a Style Guide is active, `ZedIdeBackend` sets `lsp.roslyn.settings["csharp|background_analysis"]["dotnet_analyzer_diagnostics_scope"]` in `.zed/settings.json` to **`"fullSolution"`**, surfacing errors (`UNT0006`, `UNT0007`, `UNT0008`, `UNT0013`, `UNT0023`, `UNT0029`) and warnings (`UNT0001`, `UNT0002`, `UNT0004`, `UNT0026`) across all editable assemblies in **Project Diagnostics** (`Cmd+Shift+M`).
3. **Muted Default `.NET` `IDE*` Noise:** Pairs `Library/Monocle/Style/Monocle.globalconfig` (`is_global = true`) with `UnityCompilerBaseline.globalconfig` so Roslyn reports only rules enabled by your Style Guide.

---

## 3. `.monocle/topology.json` & Rigor Verification in Zed

Monocle exports `.monocle/topology.json` (`editableRoots`, `readOnlyRoots`, worktree metadata, `.asmdef` DAG, and `MonocleStyle~/Rigor/` Wasm rule packs) and pairs built-in checks with optional **[Rigor](https://moritz-wundke.github.io/rigor/)** ([GitHub](https://github.com/moritz-wundke/rigor)) verification.

:::tip Optional Rigor CLI
Monocle runs standalone without external binaries. Install `rigor` on `PATH` (or configure `styleGuide.verifier.rigorBinaryPath`) to evaluate custom Tree-sitter/Wasm architectural rules during `unity_verify_style`.
:::

Run verification in Zed via:

1. **Zed Task (`Option+Shift+R` / `Alt+Shift+T`):** Spawn **`[Monocle] Verify Unity Style Guide & .meta Pairing`**.
2. **Zed Agent Panel (`Cmd+?` / `Ctrl+?`):** Call `unity_verify_style`.
3. **Terminal or Git Hook:**
   ```bash
   node Library/Monocle/mcp/monocle-mcp.js --tool unity_verify_style
   ```

### Checks Executed by `unity_verify_style`
- **Built-in Topology Checks (`MONOCLE001`–`MONOCLE005`):**
  - `MONOCLE001` — Read-only `Library/PackageCache`, `BuiltInPackages`, and `[SHARED-WT 🔒]` shared worktree package write-boundary violations
  - `MONOCLE002` — Missing or orphaned `.meta` files across `Assets/` and editable packages
  - `MONOCLE003` — Duplicate `.meta` `guid:` collisions
  - `MONOCLE004` — C# `namespace` mismatch against enclosing `.asmdef` `rootNamespace`
  - `MONOCLE005` — Unguarded `using UnityEditor;` inside non-Editor Runtime `.asmdef` assemblies
- **Optional Rigor CLI (`rigor check --topology .monocle/topology.json --format json`):** Runs discovered Wasm/AST rules (accepting Rigor JSON and SARIF v2.1.0), skipping cleanly if `rigor` is not installed.
- **Unity & Roslyn Compiler Diagnostics:** Collects `CS####`, `UNT####`, and `IDE####` diagnostics from the connected Unity Editor (or `Editor.log` offline).
