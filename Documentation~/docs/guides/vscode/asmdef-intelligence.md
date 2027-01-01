---
id: asmdef-intelligence
title: .asmdef, .asmref & package.json Tooling (VS Code & VSIX)
description: Clickable GUID-to-assembly inlay hints, Go-to-Definition, reference CodeLens picker, Name/GUID converters, and cross-package Quick Fixes in VS Code and VSIX editors.
sidebar_label: .asmdef & GUID Tooling
sidebar_position: 5
---

# `.asmdef`, `.asmref` & `package.json` Tooling

Unity `.asmdef` and `.asmref` files store assembly references as `"GUID:6055be8ebefd69e48b49212b09b47b2f"` strings that plain JSON editors cannot resolve. Monocle adds GUID inlay hints, navigation, reference management, JSON schemas, and cross-package diagnostics.

![.asmdef GUID inlay hints, visual reference CodeLens, cross-package warning, and one-click Quick Fix](/img/screenshots/asmdef-intelligence-and-quickfix.png)

---

## Inline GUID Inlay Hints

Monocle resolves `"GUID:<32-hex>"` tokens against `Assets/`, registered UPM packages, and built-in engine/TestRunner GUIDs, displaying the target assembly name inline:

```text
"GUID:75469ad4d38634e559750d17036d5f7c"  → Unity.InputSystem
```

- **Click to Open:** Click `→ AssemblyName` to open the target `.asmdef`.
- **Unresolved GUIDs:** Missing or uninstalled references render `→ [Unresolved GUID]`.
- **Setting:** Toggle with `"monocle.asmdef.inlayHints": true`.

---

## Navigation, Hover Cards & Autocomplete

- **Go-to-Definition (`Cmd+Click` / `Ctrl+Click` / `F12`):**
  - In **`.asmdef` `"references"`** and **`.asmref` `"reference"`** — Opens the target `.asmdef` whether written as a `"GUID:..."` token or an assembly name.
  - In **UPM `package.json` `"dependencies"`** — Clicking a dependency name or version (such as `"com.unity.inputsystem": "1.11.2"`) opens that package's resolved `package.json`.
- **Hover Cards:** Hovering a reference shows its assembly kind (`runtime`, `editor`, `test-editmode`, `test-playmode`), `rootNamespace`, `.meta` GUID, platform filters, `defineConstraints`, and owning UPM package.
- **Autocomplete & JSON Schemas:**
  - Typing `"` inside `"references"` or `"reference"` autocompletes project and UPM assemblies in your configured `"auto" | "name" | "guid"` format (`monocle.asmdef.referenceStyle`).
  - Bundled JSON schemas validate `*.asmdef`, `*.asmref`, `Packages/*/package.json`, `monocle.style.json`, and `ProjectSettings/Monocle.json`.

---

## Reference Manager & Name / GUID Conversion

### `+ Add / Manage Assembly References` CodeLens
In writable `.asmdef` files, click **`+ Add / Manage Assembly References (<count>)`** above `"references"` (or run **`Monocle: Manage Assembly References...`**):

1. Opens a multi-select QuickPick of project and UPM assemblies with current references pre-selected.
2. Toggle assemblies and press **`Enter`** to update `"references"` in place while preserving formatting and `monocle.asmdef.referenceStyle`.

Writable `.asmref` files show a matching **`Target Assembly: <Name> (Change...)`** CodeLens (`monocle.changeAsmrefTarget`).

### Batch Name ↔ GUID Conversion
Right-click inside a writable `.asmdef` (or press `Cmd+.` / `Ctrl+.`):

- **`Monocle: Convert Assembly References to Readable Names`** — Rewrites `"GUID:..."` tokens to assembly names (`"Unity.InputSystem"`).
- **`Monocle: Convert Assembly References to GUIDs`** — Rewrites assembly names to `"GUID:<meta-guid>"` wherever a `.asmdef.meta` GUID is available.

---

## Diagnostics & Quick Fixes

Monocle checks writable `.asmdef` and `.asmref` files across `Assets/` and editable packages and offers Quick Fixes (`Cmd+.` / `Ctrl+.`) in the **Problems** panel:

| Diagnostic Code | Severity | Condition | Quick Fix (`Cmd+.`) |
| :--- | :--- | :--- | :--- |
| `monocle.asmdef.nameMismatch` | Warning | `"name"` differs from `<FileName>.asmdef` | **Sync assembly name to `'<FileName>'`** |
| `monocle.asmdef.selfReference` | Error | Assembly references its own name or GUID | **Remove reference `'<ref>'`** |
| `monocle.asmdef.duplicateReference` | Warning | Duplicate reference (including mixed Name + GUID to the same assembly) | **Remove reference `'<ref>'`** |
| `monocle.asmdef.unresolvedReference` | Warning | Assembly name or GUID not found in `Assets/` or UPM packages | **Remove reference `'<ref>'`** |
| `monocle.asmdef.circularDependency` | Error | Dependency cycle (`A → B → C → A`) across workspace assemblies | Reports full cycle path |
| `monocle.asmdef.platformMismatch` | Warning | Runtime assembly references an Editor-only assembly | **Restrict assembly to `["Editor"]`** or **Remove reference** |
| `monocle.asmdef.missingPackageDependency` | Warning | Editable Package A's `.asmdef` references an assembly from Package B missing from `A/package.json` `"dependencies"` | **Add `'<pkgB>@<version>'` to `<pkgA>/package.json`** |
