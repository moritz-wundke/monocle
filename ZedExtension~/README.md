# Monocle Unity — Companion Zed Extension (`monocle-unity`)

Companion [Zed](https://zed.dev) extension for **Monocle** (`com.moritzwundke.monocle`), attaching **`monocle-unity-lsp`** (`Library/Monocle/mcp/monocle-lsp.js`) alongside Zed's `roslyn` C# language server and `json-language-server`, plus bundling Unity C# & `.asmdef` snippets.

## What `monocle-unity` Adds to Zed

- **Inline NUnit Test Execution (`Cmd+.` Code Actions & CodeLens):** Run the `[Test]`, `[TestCase]`, `[UnityTest]` method or `[TestFixture]` class under your cursor directly inside the connected Unity Editor (with automatic `EditMode` / `PlayMode` `.asmdef` detection).
- **`.asmdef` & `.asmref` Intelligence:** Inline `/* Unity.TextMeshPro */` GUID Inlay Hints, 7-rule dependency/platform/cycle diagnostics, assembly completions, Hover details, and `Cmd+.` GUID ↔ Readable Name conversions.
- **Force-Text Scene, Prefab & `UnityEvent` YAML Usages:** Background `worker_threads` YAML usage inlay hints, Hover hierarchy breakdowns (`Canvas/HUD/PlayButton`), and `Cmd+.` **Highlight in Unity Editor** actions.
- **Unity C# Productivity:** Safe `[FormerlySerializedAs]` serialized field rename prep (`Cmd+.`), Unity lifecycle event function generator (`Awake`, `OnEnable`, `Start`, `Update`, `OnInspectorGUI`, etc.), Magic-String completions (Tags, Layers, Sorting Layers, Build Settings Scenes, Input Axes, Coroutines, `Invoke`), version-matched `docs.unity3d.com` hover links, and Unity C# / `.asmdef` snippets.
- **`.meta` Rename Sync & Live Refresh:** Automatically moves companion `.meta` files when renaming/moving assets in Zed (`workspace/didRenameFiles`) and triggers background Unity `AssetDatabase.Refresh()`.

## Local Dev Extension Installation

1. Ensure Rust is installed via **[rustup](https://rustup.rs/)** (`rustup target add wasm32-wasip2`), which Zed uses to compile local dev extensions.
2. In Unity, open **Edit > Project Settings > Monocle** and click **Reveal Zed Extension (`Library/Monocle/zed-extension`)** *(or run **Assets > Monocle > Install or Update IDE Extension**)*.
3. In Zed, open the Command Palette (`Cmd+Shift+P` / `Ctrl+Shift+P`), run **`zed: install dev extension`**, and select `<YourUnityProject>/Library/Monocle/zed-extension`.
4. Return to Unity (or click **Sync Workspace Now**) so Monocle sees `monocle-unity` in Zed's installed extensions and enables `"monocle-unity-lsp"` in `.zed/settings.json`.
