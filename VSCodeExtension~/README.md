# Monocle

**Super-powered Unity integration for modern code editors. Gives you a complete vision over your project.**

Monocle works alongside the `com.moritzwundke.monocle` Unity package to give you full visibility and control over your Unity project, packages, dependencies, and Git repositories directly inside your favorite IDE (Antigravity, GrokCode, Cursor, Windsurf, VSCodium, Visual Studio Code, and other `.code-workspace`-compatible editors).

## Features

- **Complete Package & Unity Explorer:** Browse all direct, transitive, and built-in Unity packages in the **UPM Packages** sidebar view—or toggle **Unity Explorer Mode** to view `Assets/`, `Packages`, and `ProjectSettings/` together with `.asmdef` / `.asmref` folder boundary badges, dependency trees, in-package search, `.meta` hiding, and workspace-wide `.meta` rename/delete protection + orphan `.meta` auditing.
- **Read-Only Protection & Full UPM Lifecycle:** Clear lock indicators and editor read-only protection keep cached and built-in packages safe from accidental edits, paired with **Embed Copy into `Packages/`**, **Un-Embed Package**, **Add / Remove UPM Packages** (Registry, Git URL, or Local `file:`), and one-click **Import Sample from `Samples~`**.
- **Clean Multi-Repo Git Integration:** Automatically connects editable package Git repositories to Source Control without adding duplicate workspace folders, surfacing branch status and package-scoped Git actions right on each package.
- **Unity Scaffolding & Package Wizard (`New Unity`):** Create Runtime, Editor, EditMode Test, and PlayMode Test `.asmdef` assemblies, `.asmref` references, complete Embedded or Local UPM packages, and namespace-accurate Unity C#, Shader, and UI Toolkit files directly from the Explorer or UPM Packages tree.
- **`.asmdef` / `.asmref` Intelligence:** Inline GUID-to-assembly-name inlay hints, `Cmd+Click` navigation, hover cards, CodeLens reference picker, JSON schema validation, and cross-package `.asmdef` <-> `package.json` dependency diagnostics with Quick Fixes.
- **Live Unity Editor Bridge, Console & Test Runner:** Automatically triggers background Unity `AssetDatabase.Refresh()` and `.csproj` updates without window-switching, controls **Play / Pause / Step** from the status bar, streams logs into an interactive **Unity Console** panel with clickable stack traces, highlights assets inside Unity, and runs/debugs **EditMode & PlayMode NUnit tests** via the IDE's native Testing sidebar and C# gutter icons.
- **YAML Scene/Prefab Usages & Unity C# Intelligence:** Live CodeLens counts for Scene, Prefab, ScriptableObject, and `UnityEvent` usages (click to ping Hierarchy GameObjects in Unity or jump to YAML), `[FormerlySerializedAs]` safe serialized field renaming, Unity Event Function generator, implicit `Unity event` hints, `TagManager` / `EditorBuildSettings` / `InputManager` / Coroutine magic-string completions, version-matched Unity Docs lookup, and one-click `Microsoft.Unity.Analyzers` Roslyn integration.
- **Automatic Workspace Sync:** Seamlessly opens and stays in sync with your Unity project's `.code-workspace`, external local packages, C# solution, and Unity debugger configuration.
