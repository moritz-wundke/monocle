---
id: live-bridge-console-and-tests
title: Live Unity Bridge, Play Mode, Console & Test Runner (VS Code & VSIX)
description: Zero-switch background AssetDatabase.Refresh(), status bar Play/Pause/Step toolbar, interactive Unity Console with clickable stack traces, and EditMode/PlayMode NUnit testing in VS Code and VSIX editors.
sidebar_label: Live Bridge, Console & Tests
sidebar_position: 6
---

# Live Unity Bridge, Play Mode, Console & Test Runner

When your project is open in the Unity Editor, Monocle connects your VSIX editor directly to Unity over an authenticated, zero-dependency loopback IPC bridge (`MonocleBridgeServer`)—eliminating `Cmd+Tab` window-switching for asset refreshes, Play Mode control, console debugging, and EditMode/PlayMode NUnit testing.

![Interactive Unity Console streaming Play Mode logs with clickable UPM stack traces and status bar toolbar](/img/screenshots/unity-console-and-statusbar.png)

---

## How the Live Unity IPC Bridge Works

- **Authenticated Loopback Socket (`127.0.0.1`):** While `enableLiveBridge` is `true` in `ProjectSettings/Monocle.json`, Unity binds an ephemeral local TCP port on `127.0.0.1` and writes connection metadata + a random 64-character hex `sessionToken` to `Library/Monocle/bridge.json`.
- **Seamless Domain-Reload Survival:** Before Unity recompiles scripts or enters Play Mode (`AssemblyReloadEvents.beforeAssemblyReload`), `MonocleBridgeServer` marks `bridge.json` as `"domainReload"` (broadcasting a `reloading` event), buffers early startup logs in a 500-entry ring buffer, and automatically reconnects your IDE the instant the new AppDomain comes online.
- **Manual Controls:**
  - Click the status bar connection badge (or run **`Monocle: Refresh & Recompile Unity Editor`**) to force `AssetDatabase.Refresh()` and `.csproj` regeneration on demand.
  - Run **`Monocle: Reconnect to Unity Editor`** in your IDE or **Assets > Monocle > Restart Live IDE Bridge** in Unity if you ever need to rebind the socket.

---

## Zero-Switch Background Auto-Refresh

Normally, adding, renaming, or deleting a `.cs` script or `.asmdef` in an external editor leaves your C# language server blind until you `Cmd+Tab` to Unity, wait for Unity to focus-refresh, and return to your IDE.

With `monocle.bridge.autoRefreshOnStructuralChanges` (`true` by default):

1. Whenever structural Unity files (`.cs`, `.asmdef`, `.asmref`, `.shader`, `.compute`, `.hlsl`, `.cginc`, `.uxml`, `.uss`, `package.json`, or `manifest.json`) are **created, renamed, or deleted**, Monocle debounces a background `refresh` request to Unity.
2. Unity runs `AssetDatabase.Refresh()` and `CodeEditor.CurrentEditor.SyncAll()` silently in the background, regenerating `.csproj` and `.sln` / `.slnx` files while you stay focused in your IDE.
3. **Play Mode Protection:** By default (`monocle.bridge.autoRefreshDuringPlayMode: false`), background auto-refreshes are deferred while Unity is actively in **Play Mode** so live gameplay sessions are never interrupted by mid-session script reloads.

---

## Status Bar Toolbar & Highlight in Unity Editor

### Status Bar Play / Pause / Step Controls
Monocle adds a color-coded Unity toolbar on the left side of your IDE's status bar so Unity connection health and Play Mode controls stand out at a glance:

| Status Bar State | Indicator & Color | Click Action |
| :--- | :--- | :--- |
| **Offline** | `⊘ Unity Offline` *(muted)* | Retries connection to `Library/Monocle/bridge.json`. |
| **Compiling / Reloading** | `⟳ Unity Compiling...` / `Unity Reloading...` *(amber)* | Focuses the **Unity Console** panel so you can watch compiler diagnostics live. |
| **Compile Errors** | `⊗ Unity 6000.0 (Compile Errors)` *(red error badge)* | Focuses the **Unity Console** panel on blocking `CS####` script errors. |
| **Connected (Edit Mode)** | `✓ Unity 6000.0` *(green)* · `▶ Play` · `⏸` *(blue)* | Refresh Unity assets, enter **Play Mode**, or pre-pause before playing. |
| **Connected (Play Mode)** | `✓ Unity 6000.0` *(green)* · `■ Stop` *(warning badge)* · `⏸` / `▶ Paused` · `↷` *(blue)* | Highlighted Play Mode toolbar with **Stop**, **Pause / Unpause**, and **Step Single Frame** (`↷`). |

### Highlight in Unity Editor (`monocle.pingInUnity`)
Right-click any asset, folder, script, or UPM package item in either the native Explorer or **UPM Packages / Unity Explorer** and select **`Highlight in Unity Editor`**. Unity selects and yellow-pings the target asset in the Project window—even for assets inside `Packages/<package-id>/...`!

---

## Interactive Unity Console Panel

Open the bottom panel (`Cmd+J` / `Ctrl+J`) and select the **`UNITY CONSOLE`** tab (or run **`Monocle: Focus Unity Console`**):

- **Real-Time Log Streaming & History Replay:** Streams `Debug.Log`, `LogWarning`, `LogError`, `LogException`, and C# compiler messages (`CS...`) in real time, replaying up to 500 buffered startup/reload entries from Unity and retaining up to 2,000 entries in the IDE panel.
- **Familiar Unity Toolbar Controls:**
  - **`Clear`** — Clears both the IDE panel and Unity Editor's internal Console window.
  - **`Collapse`** — Deduplicates identical messages and displays live repeat-count badges.
  - **`Clear on Play`** — Automatically clears previous logs whenever Unity transitions into Play Mode.
  - **Instant Search & Severity Pills:** Filter across both message headers and full stack traces, and toggle Info, Warning, and Error/Exception pills with live counters.
- **Severity-Colored Detail Pane & Clickable Stack Traces Across `Assets/` and External `Local` Packages:**
  - Click any log row to inspect its full multi-line message (with Error/Exception/Warning headlines color-coded by severity and stack frames separated cleanly below) and one-click **`Copy`**, or **double-click** any row to jump immediately to its primary source line.
  - Every `Assets/...:line` frame, `(at Packages/<id>/...:line)` stack frame, and `(line,col): error CS...` compiler diagnostic is turned into a clickable hyperlink—automatically resolving virtual `Packages/<id>/...` UPM paths to their real disk locations (including external `file:../../monorepo/...` folders!).

---

## EditMode & PlayMode Unity Test Runner

When `com.unity.test-framework` is installed in your Unity project, Unity automatically compiles Monocle's optional `MoritzWundke.Monocle.Editor.Testing` sub-assembly (via `versionDefines`) and pairs it with your IDE's native **Testing** view (`Unity Tests`).

![Unity Tests sidebar, inline C# gutter Run/Debug icons, and assertion failure peek view](/img/screenshots/unity-test-runner.png)

### Key Capabilities

1. **Instant Offline Discovery + Live `TestRunnerApi` Sync:**
   - Even **before Unity Editor is opened**, Monocle scans your project and editable UPM test assemblies (`.asmdef`s referencing `TestRunner` / `UNITY_INCLUDE_TESTS`) to populate **`EditMode Tests`** and **`PlayMode Tests`** in the Testing sidebar and render inline ▶ **Run** / 🐞 **Debug** gutter icons next to `[Test]` and `[UnityTest]` methods.
   - As soon as Unity connects, Monocle queries `TestRunnerApi` for the authoritative NUnit hierarchy (including `[TestCase]` parameterized cases) while automatically filtering out read-only third-party package test suites.
2. **Real-Time Execution & Inline Failure Diffs:**
   - Run individual `[Test]` / `[UnityTest]` methods from the C# editor gutter, or run an entire fixture, assembly, or mode (`EditMode` / `PlayMode`) from the Testing sidebar.
   - Watch tests transition live (`started` → `passed` / `failed` / `skipped`) with millisecond durations and inline red assertion failure peek callouts mapped to the exact failing file and line.
3. **One-Click Debug Test in Unity Editor (`vstuc` & Open VSX DotRush):**
   - Click the **Debug Test** icon (`Debug in Unity Editor` profile) on any test or fixture.
   - If no Unity debugger session is currently attached, Monocle **automatically attaches your editor's Unity debugger**—prioritizing `"type": "vstuc"` in VS Code (`visualstudiotoolsforunity.vstuc`) and `"type": "unity"` in Open VSX editors (**RSCode, Antigravity, Cursor, Windsurf, GrokCode, VSCodium** with **DotRush**)—and then launches the NUnit test run in Unity so your C# breakpoints hit immediately.
