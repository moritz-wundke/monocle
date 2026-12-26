# Monocle Unity — Companion Zed Extension (`monocle-unity`)

Companion [Zed](https://zed.dev) extension for **Monocle** (`com.moritzwundke.monocle`), attaching **`monocle-unity-lsp`** (`Library/Monocle/mcp/monocle-lsp.js`) alongside Zed's `roslyn` C# language server and `json-language-server`, plus bundling Unity C# & `.asmdef` snippets.

## What `monocle-unity` Adds to Zed

- **Inline NUnit Test Execution (`Cmd+.` Code Actions):** Run the `[Test]`, `[TestCase]`, `[UnityTest]` method or `[TestFixture]` class under your cursor directly inside the connected Unity Editor (with automatic `EditMode` / `PlayMode` `.asmdef` detection).
- **`.asmdef` & `.asmref` Intelligence:** Inline `/* Unity.TextMeshPro */` GUID Inlay Hints, 7-rule dependency/platform/cycle diagnostics, assembly completions, Hover details, and `Cmd+.` GUID ↔ Readable Name conversions.
- **Force-Text Scene, Prefab & `UnityEvent` YAML Usages:** Background `worker_threads` YAML usage inlay hints, Hover hierarchy breakdowns (`Canvas/HUD/PlayButton`), and `Cmd+.` **Highlight in Unity Editor** actions.
- **Unity C# Productivity:** Safe `[FormerlySerializedAs]` serialized field rename prep (`Cmd+.`), Unity lifecycle event function generator (`Awake`, `OnEnable`, `Start`, `Update`, `OnInspectorGUI`, etc.), Magic-String completions (Tags, Layers, Sorting Layers, Build Settings Scenes, Input Axes, Coroutines, `Invoke`), version-matched `docs.unity3d.com` hover links, and Unity C# / `.asmdef` snippets.
- **`.meta` Rename Sync & Live Refresh:** Automatically moves companion `.meta` files when renaming/moving assets in Zed (`workspace/didRenameFiles`) and triggers background Unity `AssetDatabase.Refresh()`.

## One-Click Installation from Unity (Zero Rust Required)

Monocle ships `extension.wasm` precompiled for `wasm32-wasip2`, so end users do **not** need Rust or `rustup` installed:

1. Select **Zed** under **Unity > Edit > Preferences > External Tools**.
2. Open **Edit > Project Settings > Monocle** and click **Install Zed Extension** *(or run **Assets > Monocle > Install or Update IDE Extension**)*.
3. Monocle installs `monocle-unity` directly into Zed's local extensions directory, updates Zed's `index.json`, and automatically enables `"monocle-unity-lsp"` in `.zed/settings.json`.
4. If Zed is already running, open Zed's Command Palette (`Option+Shift+P` / `Ctrl+Shift+P`) and run **`zed: reload extensions`** (or restart Zed).

## Developing & Rebuilding `extension.wasm` From Source

If you modify `src/lib.rs`, rebuild the bundled `extension.wasm` with:

```bash
./build-wasm.sh
```

*(Requires `rustup target add wasm32-wasip2`. You can also click **Reveal Source** in Unity Project Settings and point Zed's **`zed: install dev extension`** at `Library/Monocle/zed-extension` during active Rust extension development.)*
