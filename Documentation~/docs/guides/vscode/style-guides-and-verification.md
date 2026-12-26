---
id: style-guides-and-verification
title: Unity Style Guides, Multi-Agent Rules & Rigor Verification (VS Code & VSIX)
description: Single-project presets and UPM-distributed MonocleStyle~ packs with non-destructive AGENTS.md/CLAUDE.md/.mdc fan-out, editable-only Roslyn .csproj enforcement, and .monocle/topology.json Rigor PITL verification in VS Code and VSIX editors.
sidebar_label: Style Guides & Verification
sidebar_position: 9
---

# Unity Style Guides, Multi-Agent Rules & Rigor Verification

Sharing a single coding style across a Unity project—or across 10 studio games and shared UPM packages—traditionally breaks down for three reasons:

1. **Prompt fragmentation across AI agents:** Claude Code reads `CLAUDE.md` (not `AGENTS.md` unless imported via `@AGENTS.md`), Cursor looks for `.cursor/rules/*.mdc` frontmatter or `AGENTS.md`, Windsurf reads `.windsurf/rules/*.md`, GitHub Copilot reads `.github/copilot-instructions.md`, and Antigravity / Codex follow their own discovery chains.
2. **Unity wipes `.csproj` customizations:** Whenever Unity regenerates project files, custom `<EditorConfigFiles>`, `<EnforceCodeStyleInBuild>`, or `<Analyzer>` nodes get overwritten—and applying analyzers globally floods agents with thousands of warnings from third-party `Library/PackageCache` code.
3. **Prose rules alone are advisory:** Long agent sessions drift from Markdown advice unless backed by deterministic compiler/LSP diagnostics and structural pre-completion gates.

Monocle turns style setup into a **one-click preset** for a single project—or a **zero-touch UPM dependency** (`MonocleStyle~/`) across every repository in your studio.

![Unity Style Guides, UPM MonocleStyle~ packs, non-destructive AGENTS.md managed block, and Style Guide QuickPick](/img/screenshots/style-guides-and-verification.png)

---

## 1. Quick Start: Single Project vs. Cross-Project Studio Packs

### Single Project (One Click)
- **In your IDE:** Run **`Monocle: Initialize or Configure Unity Style Guide...`** (`monocle.initializeStyleGuide`) from the Command Palette or the UPM Packages `•••` menu and choose **`Unity Modern` (Recommended)** or **`Minimal Safety`**.
- **In Unity Editor:** Run **`Assets > Monocle > Initialize or Sync Style Guide`**.

> **Safe Upgrade Guarantee:** Monocle never overwrites or deletes user-authored notes. Shared files (`AGENTS.md`, `CLAUDE.md`, `.editorconfig`, `.github/copilot-instructions.md`, `.gitignore`) are updated exclusively inside explicit managed markers (`<!-- BEGIN MONOCLE:STYLE --> ... <!-- END MONOCLE:STYLE -->`), leaving your custom project documentation untouched.

### Across Multiple Projects (Zero-Touch UPM `MonocleStyle~` Pack)
Publish a lightweight UPM package (via Git URL, OpenUPM, or a private Verdaccio/Nexus registry—or scaffold one directly using **`Monocle: Create New UPM Package...`** and checking **`MonocleStyle~ Cross-Project Style Pack`** — see [Scaffolding & Templates](./scaffolding-and-templates.md)):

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

Because `MonocleStyle~` uses Unity's tilde-folder convention, Unity's asset importer never compiles or indexes raw template files as game assets. Every Unity project that adds `com.studio.coding-standards` to `Packages/manifest.json` **automatically inherits** its `.editorconfig`, Roslyn analyzers, multi-agent rules, and Rigor rule packs on workspace sync—updating standards across 20 repositories becomes a single UPM version bump.

### Deterministic 4-Layer Precedence
Whenever workspace sync runs, Monocle merges style layers from lowest to highest priority:
1. **Built-in Monocle Preset** (`"unity-modern"`, `"minimal"`, or `"none"`).
2. **Discovered UPM Style Packs** (ordered by `priority` ascending so higher numbers override lower numbers, tie-broken by `styleGuide.stylePacks`).
3. **Project-Local Overrides** (`ProjectSettings/MonocleStyle.editorconfig` and `ProjectSettings/MonocleStyle.override.md`).
4. **Editable Package-Local Overrides** (local `.editorconfig` / `AGENTS.md` inside editable `Embedded` or external `Local` `file:` UPM packages).

---

## 2. Single-Source Multi-Agent Rule Fan-Out

Monocle keeps mechanical formatting (`indent_size`, `_camelCase` naming, braces) inside `.editorconfig` / Roslyn rather than wasting LLM context tokens, reserving `AGENTS.md` for a `<250`-word high-signal block covering package boundaries, `.meta` GUID safety, `UnityEngine.Object` fake-null lifecycle traps, `.asmdef` `rootNamespace` alignment, hot-loop allocation bans, and pre-completion verification:

| Target Editor / Agent | Managed Output | Behavior |
| :--- | :--- | :--- |
| **Antigravity, RSCode, Cursor, Codex** | Root `AGENTS.md` | Upserts `<!-- BEGIN MONOCLE:STYLE -->` block; preserves all developer notes above/below. |
| **Claude Code** | Root `CLAUDE.md` | Injects `@AGENTS.md` import directive so Claude Code loads the shared baseline without duplicating text. |
| **Cursor (Path-Scoped)** | `.cursor/rules/monocle-unity-style.mdc` | YAML frontmatter (`globs: ["**/*.cs", "**/*.asmdef", "**/*.asmref", "**/package.json"]`, `alwaysApply: false`) attaching C# reminders only when relevant files enter context. |
| **Windsurf** | `.windsurf/rules/monocle-style.md` | Emitted automatically when Windsurf is detected or enabled in `Monocle.json`. |
| **VS Code (GitHub Copilot)** | `.github/copilot-instructions.md` | Upserts `<!-- BEGIN MONOCLE:STYLE -->` block when VS Code / Copilot is detected or enabled. |
| **External `file:` UPM Packages** | `<ExternalPkgRoot>/AGENTS.md` | Links external `Local` (`file:../../...`) packages sitting outside the Unity project directory back to your active style rules. |
| **MCP-Connected Agents** | `unity_get_style_guide` tool, `monocle://project/style-guide` resource & `unity-style-guide` prompt | Gives MCP clients the active assembly's exact `rootNamespace`, `isEditorOnly` flag, and serialization rules on demand. |

When `styleGuide.agents.gitIgnoreGeneratedAdapters` is `true` (default), Monocle maintains a small `# BEGIN MONOCLE:STYLE-ADAPTERS` block in `.gitignore` for `.monocle/` and purely Monocle-generated adapter shims (never gitignoring pre-existing user-authored `CLAUDE.md` or `AGENTS.md` files), eliminating PR noise on mixed-editor teams.

---

## 3. Turning Soft Advice into Hard Compiler & LSP Diagnostics

1. **Editable-Only `.csproj` Injection (`OnGeneratedCSProject`):** Monocle injects `<EditorConfigFiles>`, `<Analyzer Include="..." />` (bundled `Microsoft.Unity.Analyzers.dll` + any `MonocleStyle~/Analyzers/*.dll`), and optional `<EnforceCodeStyleInBuild>` **only** into editable `.csproj` assemblies (`Assets/` and writable `Embedded` / `Local` `file:` UPM packages)—explicitly skipping `Library/PackageCache` so third-party code never floods the Problems panel.
2. **High-Signal `Microsoft.Unity.Analyzers` Guardrails (`unity-modern` & `minimal`):**
   - **Errors (`UNT0006`, `UNT0007`, `UNT0008`, `UNT0013`, `UNT0023`, `UNT0029`):** Catches `?.`, `??`, `??=`, and `is null` fake-null lifecycle bugs on `UnityEngine.Object`, invalid `[SerializeField]` targets, and broken Unity message signatures at compile time.
   - **Warnings (`UNT0001`, `UNT0002`, `UNT0004`, `UNT0026`):** Flags empty `Update()`/`Start()` runtime overhead, `tag ==` string allocations, `Time.deltaTime` mismatches, and `TryGetComponent` opportunities.
3. **Unity 2021.3 / Unity 6 / Unity 7000.x Safe Internal Compiler Sync:** Compiles global C# severities into `Library/Monocle/Style/Monocle.globalconfig` (`is_global = true`), sidestepping Unity 7000.x `CS8700` `.editorconfig` errors cleanly.

---

## 4. `.monocle/topology.json` & Rigor PITL Verification (`unity_verify_style`)

Monocle and deterministic AST/Wasm rule engines like **[Rigor](https://moritz-wundke.github.io/rigor/)** ([GitHub](https://github.com/moritz-wundke/rigor)) integrate via two zero-coupling seams—working completely standalone out of the box and upgrading to sub-second Process-in-the-Loop (PITL) enforcement whenever `rigor` is installed on `PATH`:

:::tip Installing Rigor (Optional PITL Upgrade)
Monocle requires zero external binaries out of the box. When your team is ready to enforce custom Tree-sitter/Wasm architectural, layer-DAG, or deterministic simulation rules across CLI hooks, IDEs, and CI, see the **[Rigor Documentation](https://moritz-wundke.github.io/rigor/)** and **[`moritz-wundke/rigor` on GitHub](https://github.com/moritz-wundke/rigor)**. Once `rigor` is on your `PATH` (or configured via `styleGuide.verifier.rigorBinaryPath`), Monocle invokes it automatically during `unity_verify_style`.
:::

### Seam 1: `.monocle/topology.json`
Exported automatically during sync (`styleGuide.verifier.exportTopologyManifest: true`), providing ground-truth Unity project facts without booting Unity in batchmode:
- `editableRoots` (`Assets/` and writable `Embedded` / external `Local` `file:` packages with `requiresMeta: true`)
- `readOnlyRoots` (`Library/PackageCache`, `ProjectSettings/Packages`, `BuiltInPackages`)
- `assemblies` (complete writable `.asmdef` DAG with resolved assembly names, `rootNamespace`, and `isEditorOnly` flags)
- `rigorRulePacks` (all `.wasm` / rule packs discovered across installed UPM `MonocleStyle~/Rigor/` directories)

### Seam 2: Unified `unity_verify_style`, Save Hook & IDE Problems Panel
Run **`Monocle: Verify Style, .meta GUIDs, Assemblies & Rigor Invariants`** (`monocle.verifyStyle`), enable `"monocle.styleGuide.autoVerifyOnSave": true`, or call the `unity_verify_style` MCP tool:
1. **Built-in Monocle Topology Checks (`MONOCLE001`–`MONOCLE005`, zero external dependencies):** Verifies read-only `Library/PackageCache` write boundaries, missing/orphaned `.meta` files, duplicate `.meta` GUID collisions, C# `namespace` vs `.asmdef` `rootNamespace` alignment, unguarded `using UnityEditor;` leaks inside Runtime assemblies, and `.asmdef` dependency rules—publishing violations directly to your IDE's **Problems** panel.
2. **Optional [Rigor](https://moritz-wundke.github.io/rigor/) CLI (`rigor check --topology .monocle/topology.json --format json`):** Evaluates custom Tree-sitter/Wasm architectural and determinism rules in milliseconds (accepting both Rigor JSON and SARIF v2.1.0 output), gracefully skipping if `rigor` is not installed.
3. **Live Unity & Roslyn Diagnostics:** Collects `CS####`, `UNT####`, and `IDE####` diagnostics from the connected Unity Editor (or offline `Editor.log` fallback) and returns a single unified pass/fail report.
