---
id: asmdef-intelligence
title: .asmdef, .asmref & package.json Intelligence (VS Code & VSIX)
description: Clickable GUID-to-assembly inlay hints, Cmd+Click navigation, visual reference CodeLens picker, Name/GUID converters, and cross-package Quick Fixes in VS Code and VSIX editors.
sidebar_label: .asmdef & GUID Intelligence
sidebar_position: 5
---

# `.asmdef`, `.asmref` & `package.json` Intelligence

Unity Assembly Definition (`.asmdef`) and Assembly Definition Reference (`.asmref`) files are plain JSON files—often filled with opaque `"GUID:6055be8ebefd69e48b49212b09b47b2f"` strings that standard JSON editors cannot resolve or validate. Monocle turns `.asmdef`, `.asmref`, and `package.json` into first-class, navigable, live-validated project files.

![.asmdef GUID inlay hints, visual reference CodeLens, cross-package warning, and one-click Quick Fix](/img/screenshots/asmdef-intelligence-and-quickfix.png)

---

## Clickable Inline GUID Inlay Hints

When Unity serializes assembly references as `"GUID:<32-hex>"`, Monocle resolves each GUID against `Assets/` and every registered UPM package (including built-in engine/TestRunner fallbacks) and displays an inline hint right next to the string:

```text
"GUID:75469ad4d38634e559750d17036d5f7c"  → Unity.InputSystem
```

- **Click to Jump:** Clicking the `→ AssemblyName` inlay hint opens the target `.asmdef` directly.
- **Unresolved Detection:** If a GUID belongs to a deleted or uninstalled package, the hint immediately reads `→ [Unresolved GUID]`.
- **Configurable:** Toggle via `"monocle.asmdef.inlayHints": true`.

---

## `Cmd+Click` Navigation, Hover Cards & Autocomplete

- **`Cmd+Click` / `Ctrl+Click` / `F12` Go-to-Definition:**
  - Inside **`.asmdef` `"references"`** and **`.asmref` `"reference"`** — Jumps to the target `.asmdef` whether referenced by `"GUID:..."` or by readable assembly name.
  - Inside **UPM `package.json` `"dependencies"`** — `Cmd+Click` any dependency package key or version string (e.g. `"com.unity.inputsystem": "1.11.2"`) to jump straight to that dependency's resolved `package.json`!
- **Rich Assembly Hover Cards:** Hover any reference in `.asmdef` or `.asmref` to inspect its assembly kind (`runtime`, `editor`, `test-editmode`, `test-playmode`), `rootNamespace`, `.meta` GUID, platform constraints, `defineConstraints`, and owning UPM package.
- **Reference String Autocomplete & JSON Schemas:**
  - Type `"` inside `"references"` (or `"reference"` in `.asmref`) to autocomplete every assembly in your project and UPM graph, inserted automatically in your preferred `"auto" | "name" | "guid"` format (`monocle.asmdef.referenceStyle`).
  - Bundled JSON schemas automatically validate all fields of `*.asmdef`, `*.asmref`, `Packages/*/package.json`, `monocle.style.json`, and `ProjectSettings/Monocle.json`.

---

## Visual Reference Manager & Name ↔ GUID Converters

### `+ Add / Manage Assembly References` CodeLens
In any writable `.asmdef`, click the **`+ Add / Manage Assembly References (<count>)`** CodeLens directly above `"references"` (or right-click inside the file / tree item → **`Manage Assembly References...`**):

1. Opens a searchable **multi-select QuickPick** of all project and UPM assemblies (excluding self-references), with currently referenced assemblies pre-checked at the top.
2. Check or uncheck any assemblies and press **`Enter`**.
3. Monocle updates the `"references"` array cleanly in-place, preserving your file's indentation and line endings while respecting `monocle.asmdef.referenceStyle`.

*(For writable `.asmref` files, a matching **`Target Assembly: <Name> (Change...)`** CodeLens and **`Change Target Assembly...`** context command lets you retarget the `.asmref` in one step.)*

### Batch Name ↔ GUID Conversion
Right-click inside any writable `.asmdef` (or press `Cmd+.` / `Ctrl+.` for Refactor actions) to convert all resolvable references in the file at once:

- **`Monocle: Convert Assembly References to Readable Names`** — Rewrites `"GUID:..."` tokens to `"Unity.InputSystem"`, `"Studio.Core"`, etc.
- **`Monocle: Convert Assembly References to GUIDs`** — Rewrites assembly names to `"GUID:<meta-guid>"` wherever a `.asmdef.meta` GUID exists.

---

## Live Assembly & Cross-Package Diagnostics + Quick Fixes

Monocle continuously validates all writable `.asmdef` and `.asmref` files across `Assets/` and editable UPM packages, surfacing issues in the **Problems** panel with one-click Quick Fixes (`Cmd+.` / `Ctrl+.`):

| Diagnostic Code | Severity | What It Catches | One-Click Quick Fix (`Cmd+.`) |
| :--- | :--- | :--- | :--- |
| `monocle.asmdef.nameMismatch` | Warning | `"name"` property differs from `<FileName>.asmdef` | **Sync assembly name to `'<FileName>'`** |
| `monocle.asmdef.selfReference` | Error | Assembly lists its own name or GUID in `"references"` | **Remove reference `'<ref>'`** |
| `monocle.asmdef.duplicateReference` | Warning | Duplicate reference—including **mixed Name + GUID** pointing to the *same* target assembly! | **Remove reference `'<ref>'`** |
| `monocle.asmdef.unresolvedReference` | Warning | Assembly name or GUID does not exist in `Assets/` or any registered UPM package | **Remove reference `'<ref>'`** |
| `monocle.asmdef.circularDependency` | Error | Multi-hop cycle across workspace assemblies (`A → B → C → A`) | Reports full cycle path in editor & Problems panel |
| `monocle.asmdef.platformMismatch` | Warning | Non-Editor runtime assembly references an Editor-only assembly (which breaks Player builds) | **Restrict assembly to Editor platform (`includePlatforms: ["Editor"]`)** *or* **Remove Editor-only reference `'<name>'`** |
| `monocle.asmdef.missingPackageDependency` | Warning | Editable UPM Package A's `.asmdef` references an assembly from UPM Package B, but `A/package.json` is missing Package B in `"dependencies"` | **Add `'<pkgB>@<version>'` to `<pkgA>/package.json`** *(updates & sorts `package.json` automatically!)* |
