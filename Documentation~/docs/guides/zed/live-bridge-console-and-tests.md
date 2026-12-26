---
id: live-bridge-console-and-tests
title: Live Unity Bridge, Play Mode, Console, Tests & Debugging (Zed)
description: Control Play/Pause/Step, trigger background AssetDatabase.Refresh(), inspect clickable Unity Console logs, run cursor/script/suite EditMode & PlayMode NUnit tests, and attach Zed's Unity DAP debugger.
sidebar_label: Live Bridge, Console & Tests
sidebar_position: 6
---

# Live Unity Bridge, Play Mode, Console, Tests & Debugging in Zed

When your project is open in the Unity Editor, `MonocleBridgeServer` runs an authenticated, domain-reload-resilient loopback IPC bridge (`127.0.0.1` + `Library/Monocle/bridge.json`) that connects **Zed** directly to Unity—letting you recompile scripts, drive Play Mode, inspect Unity Console errors with clickable stack traces, run targeted EditMode/PlayMode NUnit tests under your cursor, and attach Zed's debugger without `Cmd+Tab`.

![Zed task: spawn running Show Unity Console Errors & Warnings with clickable UPM stack traces into CombatDirector.cs:84 and BossTurretController.cs:47](/img/screenshots/zed-console-and-tasks.png)

---

## 1. Zero-Extension `[Monocle]` Zed Tasks (`.zed/tasks.json`)

As soon as **Zed** is selected in Unity External Tools, `ZedIdeBackend` non-destructively syncs **13 shell-safe `[Monocle]` tasks** into `<ProjectRoot>/.zed/tasks.json` (preserving any custom tasks you define).

Press **`Option+Shift+R`** on macOS / **`Alt+Shift+T`** on Windows & Linux to open Zed's **`Run`** modal (or open the Command Palette with **`Option+Shift+P`** / **`Ctrl+Shift+P`** → **`task: spawn`**, and run **`task: rerun`** to repeat the last task):

| Zed Task Label | What It Does |
| :--- | :--- |
| **`[Monocle] Run Unity Test Under Cursor`** | Runs the specific `[Test]`, `[TestCase]`, or `[UnityTest]` method (or `[TestFixture]` class) at your cursor (`$ZED_FILE`, `$ZED_SYMBOL`, `$ZED_ROW`), auto-detecting `EditMode` vs `PlayMode` from the governing `.asmdef` or `[UnityTest]` attribute! |
| **`[Monocle] Run Unity Tests in Current Script`** | Executes all NUnit tests declared in the active C# file (`$ZED_FILE`). |
| **`[Monocle] Run Unity EditMode Tests`** | Runs the project's full `EditMode` NUnit test suite with live per-test `✓`/`✗` millisecond streaming. |
| **`[Monocle] Run Unity PlayMode Tests`** | Runs the project's full `PlayMode` NUnit test suite. |
| **`[Monocle] Unity: Play / Stop`** | Toggles Play Mode inside Unity silently (`"reveal": "never"` so no terminal drawer steals focus). |
| **`[Monocle] Unity: Pause / Unpause`** | Pauses or unpauses Unity silently (`"reveal": "never"`). |
| **`[Monocle] Unity: Step Single Frame`** | Advances one frame while paused in Unity (`"reveal": "never"`). |
| **`[Monocle] Refresh & Compile Unity Editor`** | Triggers `AssetDatabase.Refresh()` + `.csproj`/`.slnx` regeneration in Unity and prints structured `CS####` compiler diagnostics. |
| **`[Monocle] Show Unity Console Errors & Warnings`** | Prints recent Errors, Exceptions (e.g. `NullReferenceException: TargetArmor profile missing on BossTurret!`), and Warnings from Unity's 500-entry ring buffer with resolved `path:line` links across `Assets/` (`Assets/Scripts/Combat/BossTurretController.cs:47`) and virtual `Packages/<id>/...` UPM paths (`Packages/com.studio.gameplay/Runtime/CombatDirector.cs:84`)—`Cmd+Click` any path in Zed's task terminal to jump straight to the exact line! |
| **`[Monocle] Find Scene & Prefab YAML Usages (Current Script)`** | Lists every `.unity` scene, `.prefab`, `.asset`, and `.controller` referencing the active C# script with full GameObject Hierarchy paths. |
| **`[Monocle] List UPM Packages & Dependency Tree`** | Outputs structured JSON (`unity_list_upm_packages`) listing all installed UPM packages, versions, disk paths, read-only flags, and dependencies. |
| **`[Monocle] Inspect .asmdef Assembly Graph`** | Outputs structured JSON (`unity_inspect_assemblies`) auditing all workspace `.asmdef` / `.asmref` assemblies for cycles, platform leaks, and missing UPM dependencies. |
| **`[Monocle] Verify Unity Style Guide & .meta Pairing`** | Outputs structured JSON (`unity_verify_style`) running unified `MONOCLE001`–`MONOCLE005` topology/`.meta`/`rootNamespace`, optional Rigor CLI, and Unity compiler checks. |

Zed executes tasks through your interactive shell (e.g. `/bin/zsh -i -c`), which normally glob-expands `[UPM]` or `(...)` in file paths and strips unescaped JSON quotes. `ZedIdeBackend` invokes `monocle-mcp.js` with pure shell-safe flags (`--from-zed-cursor`, `--from-zed-file`, `--test-mode`, `--action`, `--format human`) so `monocle-mcp.js` reads `ZED_FILE`, `ZED_SYMBOL`, and `ZED_ROW` directly from `process.env` without shell corruption.

### Optional Keybindings in Zed (`keymap.json`)
Because `[Monocle] Unity: Play / Stop` and `[Monocle] Run Unity Test Under Cursor` have stable labels, you can bind single-key shortcuts in your Zed `keymap.json` (`zed: open keymap`):

```json
[
  {
    "context": "Workspace",
    "bindings": {
      "ctrl-shift-p": ["task::Spawn", { "task_name": "[Monocle] Unity: Play / Stop" }],
      "ctrl-shift-r": ["task::Spawn", { "task_name": "[Monocle] Refresh & Compile Unity Editor" }]
    }
  },
  {
    "context": "Editor",
    "bindings": {
      "ctrl-shift-t": ["task::Spawn", { "task_name": "[Monocle] Run Unity Test Under Cursor" }]
    }
  }
]
```

---

## 2. Background Auto-Refresh & EditMode / PlayMode NUnit Test Runner

When `com.unity.test-framework` is installed in your Unity project, Unity compiles Monocle's optional `MoritzWundke.Monocle.Editor.Testing` sub-assembly (`versionDefines`) and pairs it with Zed's `[Monocle] Run Unity Test*` tasks, gutter runnable icons, and `monocle-unity-lsp` `Cmd+.` Code Actions.

![CombatDamageTests.cs in Zed showing gutter test runners, Cmd+. Code Action for ArmorShield_ClampsOverflowToZero, and live NUnit task output](/img/screenshots/zed-unity-test-runner.png)

- **Auto-Refresh on Structural Saves & Renames (`monocle-unity-lsp`):** Saving an `.asmdef`, `.asmref`, or `Packages/manifest.json` file—or renaming/moving files in Zed's Project Panel—automatically triggers a debounced background `AssetDatabase.Refresh()` over `MonocleBridgeServer`.
- **Inline `Cmd+.` Test Execution (Works Even on Unsaved Edits):**
  Place your cursor anywhere inside a `[Test]`, `[TestCase]`, or `[UnityTest]` method (such as `ArmorShield_ClampsOverflowToZero` or `WaveRoutine_AdvancesCounter` in `CombatDamageTests.cs`) and press **`Cmd+.`** / **`Ctrl+.`** (`editor: toggle code actions`):
  - **`▶ Run Unity Test 'ArmorShield_ClampsOverflowToZero' (EditMode)`**
  - **`▶ Run All Unity Tests in 'CombatDamageTests' (EditMode)`**
  - *(Zed also surfaces gutter `▶` runnable triggers on `[TestFixture]`, `[Test]`, `[TestCase]`, and `[UnityTest]` declarations matched to `[Monocle] Run Unity Test Under Cursor`.)*
- **Live Streaming & Clickable Failure Stack Traces:** Running **`[Monocle] Run Unity Test Under Cursor`** or **`[Monocle] Run Unity Tests in Current Script`** streams per-test `✓`/`✗` millisecond timings (`CriticalHit_DoublesBaseDamage (4ms)`, `ArmorShield_ClampsOverflowToZero (9ms) — Expected: 0 / But was: -15`) and clickable `Packages/com.studio.gameplay/Tests/Editor/CombatDamageTests.cs:9` failure locations directly in Zed's task dock.

---

## 3. Attaching Zed's Unity Debugger (`.zed/debug.json`)

When `injectUnityAttachLaunchConfig` is `true` (default in `ProjectSettings/Monocle.json`), `ZedIdeBackend` non-destructively upserts `"Attach to Unity Editor"` into `<ProjectRoot>/.zed/debug.json`:

```json
[
  {
    "label": "Attach to Unity Editor",
    "adapter": "unity",
    "request": "attach",
    "projectPath": "${ZED_WORKTREE_ROOT}"
  }
]
```

*(If a `unity-dap` binary is detected on your `PATH`, Monocle also populates `"adapterPath"` automatically.)*

1. In Zed Extensions (`Cmd+Shift+X` / `Ctrl+Shift+X`), install Zed's **Unity Debugger** DAP extension.
2. Set breakpoints in any C# script across `Assets/`, `Embedded` packages (`com.studio.ui`), external `Local` worktrees (`com.studio.gameplay`), or `[UPM] 🔒` cached packages.
3. Run **`debugger: start`** (`F4` / `F5` depending on your Zed keymap) and choose **`Attach to Unity Editor`**, then trigger Play Mode or run an NUnit test task to hit breakpoints live.
