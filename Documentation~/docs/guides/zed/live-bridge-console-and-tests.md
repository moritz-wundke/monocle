---
id: live-bridge-console-and-tests
title: Live Unity Bridge, Play Mode, Console, Tests & Debugging (Zed)
description: Control Play/Pause/Step, trigger background AssetDatabase.Refresh(), inspect clickable Unity Console logs, run cursor/script/suite EditMode & PlayMode NUnit tests, and attach Zed's Unity DAP debugger.
sidebar_label: Live Bridge, Console & Tests
sidebar_position: 6
---

# Live Unity Bridge, Play Mode, Console, Tests & Debugging in Zed

While your project is open in the Unity Editor, `MonocleBridgeServer` runs an authenticated loopback IPC bridge (`127.0.0.1` + `Library/Monocle/bridge.json` schema v2, isolated per Git worktree via `projectRootHash`) that connects **Zed** to Unity for script refreshes, Play Mode control, clickable Console logs, EditMode/PlayMode NUnit test runs, and DAP debugging.

![Zed task: spawn running Show Unity Console Errors & Warnings with clickable UPM stack traces into CombatDirector.cs:84 and BossTurretController.cs:47](/img/screenshots/zed-console-and-tasks.png)

---

## 1. `[Monocle]` Zed Tasks (`.zed/tasks.json`)

When **Zed** is selected in Unity External Tools, `ZedIdeBackend` merges **21 shell-safe `[Monocle]` tasks** into `<ProjectRoot>/.zed/tasks.json` while preserving custom user tasks (13 Editor, test, UPM, and style tasks below, plus 8 `[Monocle] Worktrees:` tasks covered in **[Multi-Repo Git & Parallel Worktrees](./multi-repo-git.md)**).

Press **`Option+Shift+R`** on macOS / **`Alt+Shift+T`** on Windows & Linux (`task: spawn`, or `task: rerun` to repeat the last task):

| Zed Task Label | Behavior |
| :--- | :--- |
| **`[Monocle] Run Unity Test Under Cursor`** | Runs the `[Test]`, `[TestCase]`, or `[UnityTest]` method (or `[TestFixture]` class) at the cursor (`$ZED_FILE`, `$ZED_SYMBOL`, `$ZED_ROW`), auto-detecting `EditMode` vs `PlayMode`. |
| **`[Monocle] Run Unity Tests in Current Script`** | Runs all NUnit tests in the active C# file (`$ZED_FILE`). |
| **`[Monocle] Run Unity EditMode Tests`** | Runs the full `EditMode` NUnit suite with per-test `✓`/`✗` timings. |
| **`[Monocle] Run Unity PlayMode Tests`** | Runs the full `PlayMode` NUnit suite. |
| **`[Monocle] Unity: Play / Stop`** | Toggles Play Mode silently (`"reveal": "never"`). |
| **`[Monocle] Unity: Pause / Unpause`** | Pauses or unpauses Unity silently (`"reveal": "never"`). |
| **`[Monocle] Unity: Step Single Frame`** | Steps one frame while paused (`"reveal": "never"`). |
| **`[Monocle] Refresh & Compile Unity Editor`** | Runs `AssetDatabase.Refresh()` + `.csproj`/`.slnx` sync and prints `CS####` compiler diagnostics. |
| **`[Monocle] Show Unity Console Errors & Warnings`** | Prints recent Errors, Exceptions, and Warnings from Unity's Console buffer with resolved `path:line` links across `Assets/` and `Packages/<id>/...` (`Cmd+Click` to jump to the line). |
| **`[Monocle] Find Scene & Prefab YAML Usages (Current Script)`** | Lists `.unity`, `.prefab`, `.asset`, and `.controller` references to `$ZED_FILE` with GameObject Hierarchy paths. |
| **`[Monocle] List UPM Packages & Dependency Tree`** | Prints installed UPM packages, versions, resolved paths, read-only status, and dependencies as JSON. |
| **`[Monocle] Inspect .asmdef Assembly Graph`** | Audits workspace `.asmdef` / `.asmref` assemblies for cycles, platform leaks, and missing UPM dependencies. |
| **`[Monocle] Verify Unity Style Guide & .meta Pairing`** | Runs `MONOCLE001`–`MONOCLE005` topology/`.meta`/`rootNamespace` checks, optional Rigor CLI rules, and Unity compiler checks. |

`ZedIdeBackend` invokes `monocle-mcp.js` with shell-safe flags (`--from-zed-cursor`, `--from-zed-file`, `--test-mode`, `--action`, `--format human`) so `ZED_FILE`, `ZED_SYMBOL`, and `ZED_ROW` are read directly from `process.env` without `[UPM]` glob expansion.

### Optional Keybindings (`keymap.json`)
Bind task labels directly in Zed's `keymap.json` (`zed: open keymap`):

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

## 2. Auto-Refresh & Inline NUnit Test Runner

When `com.unity.test-framework` is installed, Unity compiles `MoritzWundke.Monocle.Editor.Testing` (`versionDefines`) to serve Zed's `[Monocle] Run Unity Test*` tasks, gutter runnable icons, and `monocle-unity-lsp` Code Actions.

![CombatDamageTests.cs in Zed showing gutter test runners, Cmd+. Code Action for ArmorShield_ClampsOverflowToZero, and live NUnit task output](/img/screenshots/zed-unity-test-runner.png)

- **Auto-Refresh on Structural Changes (`monocle-unity-lsp`):** Saving `.asmdef`, `.asmref`, or `Packages/manifest.json` files—or renaming files in Zed's Project Panel—schedules a debounced background `AssetDatabase.Refresh()` in Unity.
- **Inline `Cmd+.` Test Execution:** Place the cursor inside a `[Test]`, `[TestCase]`, or `[UnityTest]` method and press **`Cmd+.`** / **`Ctrl+.`**:
  - **`▶ Run Unity Test '<MethodName>' (EditMode)`**
  - **`▶ Run All Unity Tests in '<ClassName>' (EditMode)`**
  - Zed also renders gutter `▶` runnable icons on `[TestFixture]`, `[Test]`, `[TestCase]`, and `[UnityTest]` declarations.
- **Clickable Failure Output:** Test runs stream per-test `✓`/`✗` timings and clickable `path:line` assertion failures to Zed's task dock.

---

## 3. Attaching Zed's Unity Debugger (`.zed/debug.json`)

When `injectUnityAttachLaunchConfig` is `true` (default in `ProjectSettings/Monocle.json`), `ZedIdeBackend` merges `"Attach to Unity Editor"` into `<ProjectRoot>/.zed/debug.json`:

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

*(If `unity-dap` is found on `PATH`, Monocle populates `"adapterPath"` automatically.)*

1. Install Zed's **Unity Debugger** extension (`Cmd+Shift+X` / `Ctrl+Shift+X`).
2. Set breakpoints in C# scripts across `Assets/`, `Embedded` packages, external `Local` worktrees, or `[UPM] 🔒` cached packages.
3. Run **`debugger: start`** (`F4` / `F5`) and choose **`Attach to Unity Editor`**.
