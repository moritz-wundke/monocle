---
id: style-guides-and-verification
title: Unity Style Guides, AGENTS.md Rules & Rigor Verification (Zed)
description: Enforce single-project presets or UPM MonocleStyle~ packs in Zed with non-destructive AGENTS.md rules, editable-only Roslyn full-solution analysis, and one-task .monocle/topology.json Rigor PITL verification.
sidebar_label: Style Guides & Verification
sidebar_position: 9
---

# Unity Style Guides, `AGENTS.md` Rules & Rigor Verification in Zed

Enforcing consistent Unity C# architecture and formatting in Zed—across both human developers and Zed's AI Agent Panel—normally hits three roadblocks: Unity overwrites `.csproj` `<EditorConfigFiles>` and `<Analyzer>` nodes on every sync, generic `.NET` Roslyn style rules spam Unity scripts with irrelevant `IDE*` hints, and third-party `Library/PackageCache` warnings drown out real project issues. Monocle automates all three cleanly.

![Zed showing non-destructive AGENTS.md MONOCLE:STYLE block, UPM Studio Coding Standards MonocleStyle~ pack, and Verify Unity Style Guide & .meta Pairing task with Rigor PITL](/img/screenshots/zed-style-guides-and-verification.png)

---

## 1. Quick Start: Single Project vs. Cross-Project Studio Packs

### Single Project (Unity Project Settings or `Monocle.json`)
- **In Unity Editor:** Open **Edit > Project Settings > Monocle** and enable **Style Guide** (`unity-modern` or `minimal`), or run **Assets > Monocle > Initialize or Sync Style Guide**.
- **Directly in Zed:** Open `ProjectSettings/Monocle.json` in Zed (validated with autocomplete by Monocle's pre-wired `monocle-config.schema.json`), set `"styleGuide": { "enabled": true, "preset": "unity-modern" }`, and sync in Unity.

> **Safe Upgrade Guarantee:** Monocle never overwrites or deletes user-authored notes (such as `# ApexArena — Team Notes`). Shared files (`AGENTS.md`, `CLAUDE.md`, `.editorconfig`, `.gitignore`) are updated exclusively inside explicit managed markers (`<!-- BEGIN MONOCLE:STYLE --> ... <!-- END MONOCLE:STYLE -->`), leaving your custom project documentation untouched.

### Across Multiple Projects (Zero-Touch UPM `MonocleStyle~` Pack)
Any UPM package in `Packages/manifest.json` can ship a `MonocleStyle~/` folder (ignored by Unity's asset importer and validated in Zed by `monocle-style.schema.json`):

```text
com.studio.coding-standards/
├── package.json
└── MonocleStyle~/
    ├── monocle.style.json       # Pack metadata, priority, and merge paths
    ├── base.editorconfig        # Studio C# formatting, naming & diagnostic severities
    ├── agents.rules.md          # Canonical studio architecture & Unity constraints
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

### Deterministic 4-Layer Precedence
Whenever workspace sync runs (`autoActivateOnStylePack: true`), Monocle merges style layers from lowest to highest priority:
1. **Built-in Monocle Preset** (`"unity-modern"`, `"minimal"`, or `"none"`).
2. **Discovered UPM Style Packs** (such as `com.studio.coding-standards`, ordered by `priority` ascending so higher numbers override lower numbers).
3. **Project-Local Overrides** (`ProjectSettings/MonocleStyle.editorconfig` and `ProjectSettings/MonocleStyle.override.md`).
4. **Editable Package-Local Overrides** (local `.editorconfig` / `AGENTS.md` inside writable `Embedded` or external `Local` worktrees like `com.studio.gameplay`).

---

## 2. How Style Guides Configure Zed & Roslyn

### Non-Destructive `AGENTS.md` Rules for Zed's Agent Panel
Zed's Agent Panel reads root `AGENTS.md` instructions natively. Monocle compiles mechanical formatting (`indent_size`, `_camelCase` private fields, braces) into `.editorconfig` and reserves `AGENTS.md` for a `<250`-word high-signal architectural block covering package boundaries, `.meta` GUID safety, `UnityEngine.Object` fake-null lifecycle traps, `.asmdef` `rootNamespace` alignment, and pre-completion verification:

- **External `Local` Worktree Linkage:** Automatically links external `Local` (`file:../../packages/com.studio.gameplay`) UPM package worktrees mounted in Zed via `<ExternalPkgRoot>/AGENTS.md` so Zed's Agent Panel receives your studio rules regardless of which worktree is active.
- **Clean `.gitignore` Hygiene:** Maintains `# BEGIN MONOCLE:STYLE-ADAPTERS` in `.gitignore` for `.monocle/` and generated shims (`CLAUDE.md` `@AGENTS.md`, etc.) so mixed-IDE teams (Zed + Cursor + Claude Code + VS Code) generate zero PR dotfile noise.

### Editable-Only Roslyn Enforcement & `fullSolution` Diagnostics in Zed
1. **Editable-Only `.csproj` Injection (`OnGeneratedCSProject`):** Injects `<EditorConfigFiles>`, `Microsoft.Unity.Analyzers.dll`, and any `MonocleStyle~/Analyzers/*.dll` **strictly** into editable `Assets/` and writable `Embedded` / `Local` `.csproj` assemblies—skipping `Library/PackageCache` so cached packages never pollute Zed's **Project Diagnostics** (`Cmd+Shift+M`).
2. **Automatic Zed `roslyn` Scope Upgrade:** When a Style Guide is active, `ZedIdeBackend` automatically upgrades `lsp.roslyn.settings["csharp|background_analysis"]["dotnet_analyzer_diagnostics_scope"]` in `.zed/settings.json` from `"openFiles"` to **`"fullSolution"`**—surfacing errors (`UNT0006`, `UNT0007`, `UNT0008`, `UNT0013`, `UNT0023`, `UNT0029`) and warnings (`UNT0001`, `UNT0002`, `UNT0004`, `UNT0026`) across your entire editable codebase immediately.
3. **Zero False `.NET` `IDE*` Noise:** Pairs `Library/Monocle/Style/Monocle.globalconfig` (`is_global = true`, compatible with Unity 2021.3, Unity 6, and Unity 7000.x internal compilers) with `UnityCompilerBaseline.globalconfig` so Zed's Roslyn server only reports style rules your Unity Style Guide actually enables.

---

## 3. Running `.monocle/topology.json` & Rigor Verification in Zed

Monocle exports `.monocle/topology.json` (`editableRoots`, `readOnlyRoots`, resolved `.asmdef` DAG, and discovered `MonocleStyle~/Rigor/` Wasm rule packs) and pairs built-in structural checks with optional **[Rigor](https://moritz-wundke.github.io/rigor/)** ([GitHub](https://github.com/moritz-wundke/rigor)) Process-in-the-Loop (PITL) verification.

:::tip Installing Rigor (Optional PITL Upgrade)
Monocle requires zero external binaries out of the box. When your team is ready to enforce custom Tree-sitter/Wasm architectural, layer-DAG, or deterministic simulation rules across CLI hooks, IDEs, and CI, see the **[Rigor Documentation](https://moritz-wundke.github.io/rigor/)** and **[`moritz-wundke/rigor` on GitHub](https://github.com/moritz-wundke/rigor)**. Once `rigor` is on your `PATH` (or configured via `styleGuide.verifier.rigorBinaryPath`), Monocle invokes it automatically during `unity_verify_style`.
:::

Run verification anytime in Zed in one of three ways:

1. **Zed Task (`Option+Shift+R` / `Alt+Shift+T` → `Run` / `task: spawn`):**
   Select **`[Monocle] Verify Unity Style Guide & .meta Pairing`**.
2. **Zed Agent Panel (`Cmd+?` / `Ctrl+?`):**
   Ask the agent to run `unity_verify_style` before completing edits.
3. **Zed Terminal / Git Pre-Commit Hook:**
   ```bash
   node Library/Monocle/mcp/monocle-mcp.js --tool unity_verify_style
   ```

### What `unity_verify_style` Verifies
- **Built-in Monocle Topology Checks (`MONOCLE001`–`MONOCLE005`, zero external binaries):**
  - `MONOCLE001` — Read-only `Library/PackageCache` / `BuiltInPackages` write-boundary violations
  - `MONOCLE002` — Missing companion `.meta` files or orphaned `.meta` files across `Assets/` and editable packages
  - `MONOCLE003` — Duplicate `.meta` `guid:` collisions
  - `MONOCLE004` — C# `namespace` mismatch against enclosing `.asmdef` `rootNamespace`
  - `MONOCLE005` — Unguarded `using UnityEditor;` inside non-Editor Runtime `.asmdef` assemblies
- **Optional [Rigor](https://moritz-wundke.github.io/rigor/) CLI (`rigor check --topology .monocle/topology.json --format json`):** Evaluates custom Tree-sitter/Wasm architectural and determinism rules in milliseconds (accepting both Rigor JSON and SARIF v2.1.0 output), gracefully skipping if `rigor` is not installed.
- **Live Unity & Roslyn Compiler Diagnostics:** Queries connected Unity Editor `CS####` / `UNT####` / `IDE####` diagnostics (or falls back to `Editor.log` offline) for a single pass/fail gate.
