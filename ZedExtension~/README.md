# Monocle Unity — Zed Extension (`monocle-unity`)

Companion [Zed](https://zed.dev) extension for **Monocle** (`com.moritzwundke.monocle`). Attaches `monocle-unity-lsp` (`Library/Monocle/mcp/monocle-lsp.js`) alongside Zed's `roslyn` C# server and `json-language-server`, and bundles Unity C# and `.asmdef` snippets.

## Features

- **Inline NUnit Test Actions (`Cmd+.`):** Run the `[Test]`, `[TestCase]`, or `[UnityTest]` method or `[TestFixture]` class under the cursor in the connected Unity Editor, auto-detecting `EditMode` vs `PlayMode`.
- **`.asmdef` & `.asmref` Tooling:** Inline `/* AssemblyName */` GUID inlay hints, 7-rule dependency and platform diagnostics, reference completions, hover cards, and `Cmd+.` GUID/Name conversions.
- **Scene, Prefab & `UnityEvent` YAML Usages:** Background worker-thread YAML usage inlay hints, hover hierarchy paths (`Canvas/HUD/PlayButton`), and `Cmd+.` **Highlight in Unity Editor** actions.
- **Unity C# Helpers:** `[FormerlySerializedAs]` rename preparation (`Cmd+.`), Unity lifecycle method generator, string completions for Tags, Layers, Sorting Layers, Scenes, Input Axes, Coroutines, and `Invoke`, version-matched `docs.unity3d.com` hover links, and C#/`.asmdef` snippets.
- **`.meta` Rename Sync & Auto-Refresh:** Moves companion `.meta` files when renaming or moving assets in Zed (`workspace/didRenameFiles`) and triggers background `AssetDatabase.Refresh()` in Unity.

## Install from Unity

`extension.wasm` is precompiled for `wasm32-wasip2`, so Rust is not required:

1. Select **Zed** under **Unity > Edit > Preferences > External Tools**.
2. Open **Edit > Project Settings > Monocle** and click **Install Zed Extension** (or run **Assets > Monocle > Install or Update IDE Extension**).
3. Monocle installs `monocle-unity` into Zed's local extensions directory, updates `index.json`, and enables `"monocle-unity-lsp"` in `.zed/settings.json`.
4. If Zed is already running, run **`zed: reload extensions`** from Zed's Command Palette (`Option+Shift+P` / `Ctrl+Shift+P`) or restart Zed.

## Build from Source

After editing `src/lib.rs`, rebuild `extension.wasm`:

```bash
./build-wasm.sh
```

Requires `rustup target add wasm32-wasip2`. For local Rust development, click **Reveal Source** in Unity Project Settings and point **`zed: install dev extension`** at `Library/Monocle/zed-extension`.
