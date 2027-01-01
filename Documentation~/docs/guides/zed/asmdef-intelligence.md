---
id: asmdef-intelligence
title: .asmdef, .asmref & JSON Schemas (Zed)
description: JSON schema validation for .asmdef/.asmref/package.json, inline GUID-to-assembly inlay hints, reference autocomplete, hover cards, GUID/Name Code Actions, and 7-rule assembly diagnostics in Zed.
sidebar_label: .asmdef & JSON Schemas
sidebar_position: 5
---

# `.asmdef`, `.asmref` & JSON Schemas in Zed

By default, Zed opens `.asmdef` and `.asmref` files as plain text and leaves `"GUID:6055be8ebefd69e48b49212b09b47b2f"` references unresolved. Monocle adds JSON grammar mapping and 5 schemas via `.zed/settings.json`, plus GUID inlay hints, completions, hover cards, and 7-rule assembly validation via `monocle-unity-lsp`.

![Studio.Gameplay.asmdef in Zed showing inline GUID inlay hints, missingPackageDependency warning on com.unity.ugui, and Cmd+. GUID/Name Code Actions](/img/screenshots/zed-asmdef-intelligence.png)

---

## 1. JSON Highlighting & Bundled Schemas

When **Zed** is selected in Unity External Tools, `ZedIdeBackend` writes schemas to `Library/Monocle/schemas/` and merges settings into `<ProjectRoot>/.zed/settings.json` (and the `UPM Packages` hub):

- **JSON File Association:** Sets `"file_types": { "JSON": ["*.asmdef", "*.asmref"] }` so Zed highlights syntax and attaches `json-language-server`.
- **5 Pre-Configured Schemas (`lsp.json-language-server`):**
  - `*.asmdef` → `./Library/Monocle/schemas/asmdef.schema.json`
  - `*.asmref` → `./Library/Monocle/schemas/asmref.schema.json`
  - `**/Packages/*/package.json` → `./Library/Monocle/schemas/upm-package.schema.json`
  - `**/monocle.style.json` → `./Library/Monocle/schemas/monocle-style.schema.json`
  - `ProjectSettings/Monocle.json` → `./Library/Monocle/schemas/monocle-config.schema.json`

Custom `json.schemas` entries in `.zed/settings.json` are preserved across syncs.

---

## 2. GUID Inlay Hints, Completions & Hovers (`monocle-unity-lsp`)

With the **`monocle-unity`** Zed extension installed (see **[Supported IDEs & Setup](../../supported-ides.mdx?monocle-ide=zed)**), `ZedIdeBackend` enables `"monocle-unity-lsp"` and `"inlay_hints": { "enabled": true }` under `languages.JSON`:

- **Inline GUID Inlay Hints:** Resolves `"GUID:<32-hex>"` entries across `Assets/`, UPM packages, and built-in engine/TestRunner GUIDs:
  ```json
  "references": [
    "GUID:75469ad4d38634e559750d17036d5f7c" /* Unity.InputSystem */,
    "GUID:e0cd26848372d4e5c891c569017e11f1" /* Studio.SharedUI */,
    "GUID:6055be8ebefd69e48b49212b09b47b2f" /* Unity.TextMeshPro */
  ]
  ```
- **Reference Autocomplete:** Typing **`"`** inside `"references"` or `"reference"` autocompletes project and UPM assemblies (preserving existing `"GUID:..."` or readable-name formatting in the file).
- **Hover Cards:** Hovering any reference displays the assembly name, owning package (`Assets/` or `UPM <id>`), kind (`runtime`, `editor`, `test-editmode`, `test-playmode`), `rootNamespace`, and `.asmdef.meta` GUID.

---

## 3. `Cmd+.` GUID ↔ Readable Name Code Actions

Place the cursor inside a writable `.asmdef` or `.asmref` and press **`Cmd+.`** / **`Ctrl+.`** (`editor: toggle code actions`):

- **Single Reference:** `Convert GUID Reference to Readable Name ('Unity.TextMeshPro')` or `Convert Assembly Reference to GUID ('GUID:...')`
- **Whole File:** `Convert All Assembly References to Readable Names (<count>)` or `Convert All Assembly References to GUIDs (<count>)`

---

## 4. Assembly Diagnostics & Full-Project Audit

`monocle-unity-lsp` validates open `.asmdef` and `.asmref` buffers on edit and save, publishing diagnostics inline and to Zed's **Project Diagnostics** view (`Cmd+Shift+M` / `Ctrl+Shift+M`):

| Diagnostic Code | Severity | Condition | Fix in Zed |
| :--- | :--- | :--- | :--- |
| `monocle.asmdef.nameMismatch` | Warning | `"name"` differs from `<FileName>.asmdef` | **`Cmd+.`:** `Rename Assembly 'name' to '<FileName>'` |
| `monocle.asmdef.selfReference` | Error | Assembly lists its own name or GUID in `"references"` | Remove self-reference |
| `monocle.asmdef.duplicateReference` | Warning | Duplicate reference (including mixed Name + GUID to the same assembly) | Remove duplicate entry |
| `monocle.asmdef.unresolvedReference` | Warning | Assembly name or GUID not found in `Assets/` or UPM packages | Fix typo or install missing UPM package |
| `monocle.asmdef.circularDependency` | Error | Dependency cycle (`A → B → C → A`) across workspace assemblies | Full cycle path reported inline |
| `monocle.asmdef.platformMismatch` | Warning | Runtime assembly references an Editor-only (`["Editor"]`) assembly | Restrict assembly to `["Editor"]` or remove reference |
| `monocle.asmdef.missingPackageDependency` | Warning | Editable Package A's `.asmdef` references an assembly from Package B missing from `A/package.json` `"dependencies"` | Add Package B to `package.json` `"dependencies"` |

### Project-Wide Assembly Audit Task
To check every `.asmdef` and `.asmref` across `Assets/` and editable packages at once (even without `monocle-unity` installed), spawn **`[Monocle] Inspect .asmdef Assembly Graph`** (`Option+Shift+R` / `Alt+Shift+T`).
