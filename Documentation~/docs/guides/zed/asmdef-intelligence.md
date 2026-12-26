---
id: asmdef-intelligence
title: .asmdef, .asmref & JSON Schema Intelligence (Zed)
description: Automatic JSON schema validation for .asmdef/.asmref/package.json, inline GUID-to-assembly inlay hints, reference autocomplete, hover cards, GUID/Name Code Actions, and 7-rule assembly diagnostics in Zed.
sidebar_label: .asmdef & GUID Intelligence
sidebar_position: 5
---

# `.asmdef`, `.asmref` & JSON Schema Intelligence in Zed

Out of the box, Zed treats `.asmdef` and `.asmref` files as plain unhighlighted text—and Unity's `"GUID:6055be8ebefd69e48b49212b09b47b2f"` assembly references are unreadable hex strings. Monocle upgrades `.asmdef`, `.asmref`, and UPM `package.json` files in Zed across two layers: **zero-extension JSON schemas** synced automatically by Unity, plus **live GUID intelligence & diagnostics** via `monocle-unity-lsp`.

![Studio.Gameplay.asmdef in Zed showing inline GUID inlay hints, missingPackageDependency warning on com.unity.ugui, and Cmd+. GUID/Name Code Actions](/img/screenshots/zed-asmdef-intelligence.png)

---

## 1. Zero-Extension JSON Highlighting & 5 Bundled Schemas

As soon as **Zed** is selected as your External Script Editor in Unity, `ZedIdeBackend` stages Monocle's JSON schemas into `Library/Monocle/schemas/` and non-destructively configures `<ProjectRoot>/.zed/settings.json` (and the `UPM Packages` worktree hub):

- **Automatic JSON Grammar Association:** Maps `"file_types": { "JSON": ["*.asmdef", "*.asmref"] }` so Zed highlights syntax, folds blocks, and runs `json-language-server` on every assembly definition.
- **5 Pre-Wired JSON Schemas (`lsp.json-language-server`):**
  - `*.asmdef` → `./Library/Monocle/schemas/asmdef.schema.json` (autocompletes `includePlatforms`, `excludePlatforms`, `versionDefines`, `precompiledReferences`, `noEngineReferences`, etc.)
  - `*.asmref` → `./Library/Monocle/schemas/asmref.schema.json`
  - `**/Packages/*/package.json` → `./Library/Monocle/schemas/upm-package.schema.json`
  - `**/monocle.style.json` → `./Library/Monocle/schemas/monocle-style.schema.json`
  - `ProjectSettings/Monocle.json` → `./Library/Monocle/schemas/monocle-config.schema.json`

*(Any custom `json.schemas` entries you add to `.zed/settings.json` are preserved intact across Unity syncs.)*

---

## 2. Inline GUID Inlay Hints, Completions & Hovers (`monocle-unity-lsp`)

When the companion **`monocle-unity`** Zed extension is installed (see **[Supported IDEs & Setup](../../supported-ides.mdx?monocle-ide=zed)**), `ZedIdeBackend` automatically attaches `"monocle-unity-lsp"` alongside `"json-language-server"` and enables `"inlay_hints": { "enabled": true }` under `languages.JSON`:

### Inline GUID Inlay Hints
Every `"GUID:<32-hex>"` reference in an `.asmdef` `"references"` array (such as `Studio.Gameplay.asmdef`) or `.asmref` `"reference"` field is resolved live against `Assets/` and all registered UPM packages (including built-in engine/TestRunner GUIDs):

```json
"references": [
  "GUID:75469ad4d38634e559750d17036d5f7c" /* Unity.InputSystem */,
  "GUID:e0cd26848372d4e5c891c569017e11f1" /* Studio.SharedUI */,
  "GUID:6055be8ebefd69e48b49212b09b47b2f" /* Unity.TextMeshPro */
]
```

Hovering the inlay hint shows the owning UPM package (e.g. `Package: com.unity.inputsystem`, `Package: com.studio.ui`, or `Project Assembly`).

### Assembly Reference Autocomplete
Type **`"`** inside `"references": [ "" ]` in an `.asmdef` (or `"reference": ""` in an `.asmref`) to autocomplete every assembly across `Assets/` and your UPM dependency graph:
- Searchable by assembly name, GUID, or owning package ID.
- **Format-Preserving Insertion:** If the `.asmdef` already uses `"GUID:..."` tokens, selecting an assembly inserts `"GUID:<guid>"`; otherwise it inserts the readable assembly name (`"Unity.InputSystem"`).

### Rich Assembly Hover Cards
Hover any `"GUID:..."` token or assembly name string inside `.asmdef` or `.asmref` to inspect a Markdown card displaying:
- **Unity Assembly Name** (`Studio.Gameplay`, `Studio.SharedUI`, `Unity.InputSystem`)
- **Scope** (`Assets/ (Project)` or `UPM com.studio.gameplay`)
- **Assembly Kind** (`runtime`, `editor`, `test-editmode`, `test-playmode`)
- **Root Namespace** & **`.asmdef.meta` GUID**

---

## 3. `Cmd+.` GUID ↔ Readable Name Code Actions

Place your cursor inside any writable `.asmdef` or `.asmref` (read-only `Library/PackageCache` files are automatically skipped) and press **`Cmd+.`** / **`Ctrl+.`** (`editor: toggle code actions`):

- **Single Reference Toggle (Under Cursor):**
  - `Convert GUID Reference to Readable Name ('Unity.TextMeshPro')`
  - `Convert Assembly Reference to GUID ('GUID:6055be8ebefd69e48b49212b09b47b2f')`
- **Whole-File Batch Conversion:**
  - `Convert All Assembly References to Readable Names (3)`
  - `Convert All Assembly References to GUIDs (3)`

---

## 4. Live 7-Rule Diagnostics & Project-Wide Assembly Audit

`monocle-unity-lsp` validates open `.asmdef` and `.asmref` buffers on every edit and save, displaying inline diagnostic rows directly beneath offending lines in the editor and publishing them to Zed's **Project Diagnostics** multibuffer (`Cmd+Shift+M` / `Ctrl+Shift+M`):

| Diagnostic Code | Severity | What It Catches | Zed Action / Fix |
| :--- | :--- | :--- | :--- |
| `monocle.asmdef.nameMismatch` | Warning | `"name"` property differs from `<FileName>.asmdef` | **`Cmd+.` Quick Fix:** `Rename Assembly 'name' to '<FileName>'` |
| `monocle.asmdef.selfReference` | Error | Assembly lists its own name or GUID in `"references"` | Remove self-reference entry |
| `monocle.asmdef.duplicateReference` | Warning | Duplicate reference—including mixed **Name + GUID** resolving to the same assembly | Remove duplicate entry |
| `monocle.asmdef.unresolvedReference` | Warning | Referenced assembly name or GUID does not exist in `Assets/` or registered UPM packages | Fix typo or add missing UPM package |
| `monocle.asmdef.circularDependency` | Error | Multi-hop dependency cycle (`A → B → C → A`) across workspace assemblies | Full cycle path shown inline in Zed |
| `monocle.asmdef.platformMismatch` | Warning | Runtime assembly references an Editor-only (`"includePlatforms": ["Editor"]`) assembly | Restrict assembly to `["Editor"]` or remove reference |
| `monocle.asmdef.missingPackageDependency` | Warning | Editable UPM Package A's `.asmdef` (`Studio.Gameplay.asmdef`) references an assembly (`Unity.TextMeshPro`) from Package B (`com.unity.ugui`) missing from `com.studio.gameplay/package.json` `"dependencies"` | Add `"com.unity.ugui"` to `com.studio.gameplay/package.json` `"dependencies"` |

### Auditing Every Assembly Across the Entire Project (Zero Extension Required)
To validate **all** `.asmdef` and `.asmref` files across `Assets/` and editable packages at once—even without opening them or installing `monocle-unity`—open **`Run`** / **`task: spawn`** (`Option+Shift+R` / `Alt+Shift+T`) → **`[Monocle] Inspect .asmdef Assembly Graph`** (powered by `unity_inspect_assemblies`).
