---
id: live-bridge-console-and-tests
title: Live Unity Bridge, Play Mode, Console & Test Runner (VS Code & VSIX)
description: Background AssetDatabase.Refresh(), status bar Play/Pause/Step controls, Unity Console with clickable stack traces, and EditMode/PlayMode NUnit test runner in VS Code and VSIX editors.
sidebar_label: Live Bridge, Console & Tests
sidebar_position: 6
---

# Live Unity Bridge, Play Mode, Console & Test Runner

While your project is open in the Unity Editor, Monocle connects your VSIX editor to Unity over a local loopback IPC bridge (`MonocleBridgeServer`) for background asset refreshes, Play Mode controls, Console streaming, and EditMode/PlayMode NUnit test execution.

![Interactive Unity Console streaming Play Mode logs with clickable UPM stack traces and status bar toolbar](/img/screenshots/unity-console-and-statusbar.png)

---

## Live IPC Bridge (`Library/Monocle/bridge.json`)

- **Authenticated Loopback Socket (`127.0.0.1`):** When `enableLiveBridge` is `true` in `ProjectSettings/Monocle.json`, Unity binds a local TCP port on `127.0.0.1` and writes the port, 64-character `sessionToken`, and canonical `projectRootHash` to `Library/Monocle/bridge.json` (schema v2).
- **Per-Worktree Isolation:** Bridge clients verify `projectRootHash` against the open workspace's physical `realpath` and automatically ignore or unlink stale `bridge.json` files cloned from a Copy-on-Write golden `Library/` snapshot.
- **Domain-Reload Reconnection:** Before script compilation or Play Mode domain reloads, Unity marks `bridge.json` as `"domainReload"`, buffers up to 500 early startup logs, and reconnects your IDE as soon as the new AppDomain starts.
- **Manual Actions:** Click the status bar badge (or run **`Monocle: Refresh & Recompile Unity Editor`**) to force an immediate refresh, or run **`Monocle: Reconnect to Unity Editor`** / **Assets > Monocle > Restart Live IDE Bridge** to rebind the socket.

---

## Background Auto-Refresh

Adding, renaming, or deleting scripts or `.asmdef` files outside Unity normally leaves `.csproj` files outdated until you switch windows back to Unity.

With `monocle.bridge.autoRefreshOnStructuralChanges` (`true` by default):

1. Creating, renaming, or deleting `.cs`, `.asmdef`, `.asmref`, `.shader`, `.compute`, `.hlsl`, `.cginc`, `.uxml`, `.uss`, `package.json`, or `manifest.json` sends a debounced `refresh` request to Unity.
2. Unity runs `AssetDatabase.Refresh()` and `CodeEditor.CurrentEditor.SyncAll()` in the background to update `.csproj` and `.sln` / `.slnx` files.
3. **Play Mode Deferral:** By default (`monocle.bridge.autoRefreshDuringPlayMode: false`), auto-refreshes wait until Play Mode exits so active gameplay sessions are not interrupted.

---

## Status Bar Controls & Asset Highlighting

### Status Bar Indicators

| State | Indicator | Click Action |
| :--- | :--- | :--- |
| **Offline** | `⊘ Unity Offline` | Retries connection to `Library/Monocle/bridge.json`. |
| **Compiling / Reloading** | `⟳ Unity Compiling...` / `Unity Reloading...` | Focuses the **Unity Console** panel. |
| **Compile Errors** | `⊗ Unity 6000.0 (Compile Errors)` | Focuses **Unity Console** on blocking `CS####` errors. |
| **Connected (Edit Mode)** | `✓ Unity 6000.0` · `▶ Play` · `⏸` | Refreshes Unity assets, enters Play Mode, or pre-pauses. |
| **Connected (Play Mode)** | `✓ Unity 6000.0` · `■ Stop` · `⏸` / `▶ Paused` · `↷` | Stops Play Mode, toggles Pause, or steps a single frame (`↷`). |

### Highlight in Unity Editor (`monocle.pingInUnity`)
Right-click any asset, folder, or script in Explorer or **UPM Packages / Unity Explorer** and select **`Highlight in Unity Editor`** to select and ping it in Unity's Project window (including assets inside `Packages/<package-id>/...`).

---

## Unity Console Panel

Open the bottom panel (`Cmd+J` / `Ctrl+J`) and select **`UNITY CONSOLE`** (or run **`Monocle: Focus Unity Console`**):

- **Live Streaming & History:** Streams `Debug.Log`, `LogWarning`, `LogError`, `LogException`, and `CS####` compiler diagnostics, replaying up to 500 buffered reload logs and retaining up to 2,000 entries in the IDE.
- **Toolbar Filters:** Includes **`Clear`** (clears both the IDE panel and Unity's Console), **`Collapse`** (deduplicates repeated messages with count badges), **`Clear on Play`**, text search across messages and stack traces, and Info / Warning / Error severity toggles.
- **Clickable Stack Traces:** Click a row to view the full message and stack frames (or double-click to open the primary source line). Virtual `Packages/<id>/...` UPM paths resolve automatically to their disk paths, including external `file:` packages.

---

## EditMode & PlayMode Test Runner

When `com.unity.test-framework` is installed, Unity compiles `MoritzWundke.Monocle.Editor.Testing` (via `versionDefines`) and connects it to your editor's native **Testing** sidebar (`Unity Tests`).

![Unity Tests sidebar, inline C# gutter Run/Debug icons, and assertion failure peek view](/img/screenshots/unity-test-runner.png)

1. **Offline Discovery & Live `TestRunnerApi` Sync:** Scans project and editable UPM test assemblies offline so **`EditMode Tests`**, **`PlayMode Tests`**, and C# gutter ▶ **Run** / 🐞 **Debug** icons appear before Unity opens. Once connected, queries `TestRunnerApi` for the full NUnit tree (including `[TestCase]` parameters) while excluding read-only third-party package tests.
2. **Live Results & Failure Diffs:** Run single methods, fixtures, assemblies, or full EditMode/PlayMode suites with millisecond timings and inline failure callouts on the failing line.
3. **One-Click Debug Test:** Clicking **Debug Test** automatically attaches `"type": "vstuc"` (`visualstudiotoolsforunity.vstuc` in VS Code) or `"type": "unity"` (**DotRush** in Open VSX forks) if no debugger is attached, then starts the NUnit run so breakpoints trigger immediately.
