---
id: style-guides-and-verification
title: Unity Style Guides, Agent Rules & Rigor Verification (VS Code & VSIX)
description: Single-project presets and UPM MonocleStyle~ packs with managed AGENTS.md/CLAUDE.md/.mdc fan-out, editable-only Roslyn .csproj enforcement, and .monocle/topology.json Rigor verification in VS Code and VSIX editors.
sidebar_label: Style Guides & Verification
sidebar_position: 9
---

# Unity Style Guides, Agent Rules & Rigor Verification

Keeping C# style rules consistent across a Unity project, multiple AI coding agents, and shared UPM packages usually runs into three problems: each AI agent reads a different instruction file (`AGENTS.md`, `CLAUDE.md`, `.cursor/rules/*.mdc`, `.windsurf/rules/*.md`, `.github/copilot-instructions.md`), Unity overwrites `.csproj` analyzer settings on every regeneration, and global analyzers flood the Problems panel with warnings from `Library/PackageCache`.

Monocle manages style rules from a single preset or a shared UPM `MonocleStyle~/` package.

![Unity Style Guides, UPM MonocleStyle~ packs, non-destructive AGENTS.md managed block, and Style Guide QuickPick](/img/screenshots/style-guides-and-verification.png)

---

## 1. Quick Start: Project Preset or UPM `MonocleStyle~` Pack

### Single Project
- **In your IDE:** Run **`Monocle: Initialize or Configure Unity Style Guide...`** (`monocle.initializeStyleGuide`) and pick **`Unity Modern`** or **`Minimal Safety`**.
- **In Unity:** Run **`Assets > Monocle > Initialize or Sync Style Guide`**.

Monocle updates shared files (`AGENTS.md`, `CLAUDE.md`, `.editorconfig`, `.github/copilot-instructions.md`, `.gitignore`) strictly inside `<!-- BEGIN MONOCLE:STYLE --> ... <!-- END MONOCLE:STYLE -->` markers, preserving user-authored content outside the block.

### Cross-Project UPM `MonocleStyle~` Pack
Ship studio standards inside a UPM package (or scaffold one via **`Monocle: Create New UPM Package...`** → **`MonocleStyle~ Cross-Project Style Pack`** — see [Scaffolding & Templates](./scaffolding-and-templates.md)):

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

Because `MonocleStyle~` uses Unity's tilde convention, Unity's asset importer ignores its template files, while every project referencing `com.studio.coding-standards` inherits its `.editorconfig`, analyzers, agent rules, and Rigor packs automatically on sync.

### 4-Layer Merge Order (Lowest to Highest Priority)
1. **Built-in Preset** (`"unity-modern"`, `"minimal"`, or `"none"`).
2. **Discovered UPM Style Packs** (ordered by `priority` ascending so higher numbers win, tie-broken by `styleGuide.stylePacks`).
3. **Project Overrides** (`ProjectSettings/MonocleStyle.editorconfig` and `ProjectSettings/MonocleStyle.override.md`).
4. **Package-Local Overrides** (`.editorconfig` / `AGENTS.md` inside editable `Embedded` or `Local` `file:` packages).

---

## 2. Multi-Agent Rule Fan-Out

Mechanical formatting (`indent_size`, `_camelCase` private fields, brace style) stays in `.editorconfig` and Roslyn, while `AGENTS.md` receives a `< 250`-word architectural block covering UPM write boundaries, `.meta` GUID pairing, `UnityEngine.Object` lifetime checks, `.asmdef` `rootNamespace` alignment, and verification:

| Target | Managed File | Behavior |
| :--- | :--- | :--- |
| **Antigravity, RSCode, Cursor, Codex** | `AGENTS.md` | Upserts `<!-- BEGIN MONOCLE:STYLE -->` block; preserves surrounding notes. |
| **Claude Code** | `CLAUDE.md` | Adds `@AGENTS.md` import directive without duplicating prose. |
| **Cursor** | `.cursor/rules/monocle-unity-style.mdc` | Path-scoped YAML frontmatter (`globs`, `alwaysApply: false`) for C#/`.asmdef`/`package.json` files. |
| **Windsurf** | `.windsurf/rules/monocle-style.md` | Emitted when Windsurf is detected or enabled in `Monocle.json`. |
| **VS Code (Copilot)** | `.github/copilot-instructions.md` | Upserts `<!-- BEGIN MONOCLE:STYLE -->` block when VS Code / Copilot is active. |
| **External `file:` Packages** | `<ExternalPkgRoot>/AGENTS.md` | Links external writable `Local` packages back to the project's active rules. |
| **MCP Clients** | `unity_get_style_guide`, `monocle://project/style-guide`, `unity-style-guide` | Returns active rules plus the target file's `.asmdef` `rootNamespace` and `isEditorOnly` scope. |

When `styleGuide.agents.gitIgnoreGeneratedAdapters` is `true` (default), Monocle adds `.monocle/` and generated adapter shims to a `# BEGIN MONOCLE:STYLE-ADAPTERS` block in `.gitignore` (never ignoring pre-existing user-authored `AGENTS.md` or `CLAUDE.md` files).

---

## 3. Roslyn & Compiler Enforcement

1. **Editable-Only `.csproj` Injection (`OnGeneratedCSProject`):** Injects `<EditorConfigFiles>`, `<Analyzer Include="..." />` (`Microsoft.Unity.Analyzers.dll` + `MonocleStyle~/Analyzers/*.dll`), and optional `<EnforceCodeStyleInBuild>` only into editable `.csproj` files (`Assets/` and writable `Embedded` / `Local` packages), skipping `Library/PackageCache`.
2. **`Microsoft.Unity.Analyzers` Defaults (`unity-modern` & `minimal`):**
   - **Errors (`UNT0006`, `UNT0007`, `UNT0008`, `UNT0013`, `UNT0023`, `UNT0029`):** Block `?.`, `??`, `??=`, and `is null` lifetime bugs on `UnityEngine.Object`, invalid `[SerializeField]` attributes, and malformed Unity event signatures.
   - **Warnings (`UNT0001`, `UNT0002`, `UNT0004`, `UNT0026`):** Flag empty `Update()`/`Start()` methods, `tag ==` string allocations, `Time.deltaTime` misuse, and `GetComponent` checks.
3. **Unity Internal Compiler Config:** Emits `Library/Monocle/Style/Monocle.globalconfig` (`is_global = true`), compatible with Unity 2021.3, Unity 6, and Unity 7000.x without triggering `CS8700` `.editorconfig` errors.

---

## 4. `.monocle/topology.json` & Rigor Verification (`unity_verify_style`)

Monocle exports `.monocle/topology.json` (`editableRoots`, `readOnlyRoots`, worktree metadata, `.asmdef` DAG, and `MonocleStyle~/Rigor/` rule packs) on sync and pairs built-in structural checks with optional **[Rigor](https://moritz-wundke.github.io/rigor/)** ([GitHub](https://github.com/moritz-wundke/rigor)) verification.

:::tip Optional Rigor CLI
Monocle runs standalone with no external binaries required. Install `rigor` on `PATH` (or set `styleGuide.verifier.rigorBinaryPath`) to evaluate custom Tree-sitter/Wasm architectural rules during `unity_verify_style`.
:::

Run **`Monocle: Verify Style, .meta GUIDs, Assemblies & Rigor Invariants`** (`monocle.verifyStyle`), enable `"monocle.styleGuide.autoVerifyOnSave": true`, or invoke `unity_verify_style` via MCP:

1. **Built-in Topology Checks (`MONOCLE001`–`MONOCLE005`):** Checks read-only `Library/PackageCache` and `[SHARED-WT 🔒]` shared worktree package boundaries (`MONOCLE001`), missing or orphaned `.meta` files (`MONOCLE002`), duplicate `.meta` GUIDs (`MONOCLE003`), C# `namespace` vs `.asmdef` `rootNamespace` mismatches (`MONOCLE004`), and unguarded `using UnityEditor;` statements in Runtime assemblies (`MONOCLE005`), publishing results to the **Problems** panel.
2. **Optional Rigor CLI (`rigor check --topology .monocle/topology.json --format json`):** Runs discovered Wasm/AST rule packs (accepting Rigor JSON and SARIF v2.1.0), skipping cleanly if `rigor` is not installed.
3. **Unity & Roslyn Diagnostics:** Collects `CS####`, `UNT####`, and `IDE####` diagnostics from the live Unity Editor (or `Editor.log` when offline).
