---
id: ai-agents-mcp-and-unity-cli
title: AI Agents, Zed Agent Panel MCP, UPM Skills~ & Unity CLI (Zed)
description: Zero-config monocle-unity context_servers integration for Zed's Agent Panel (14 Unity & UPM tools), agent-context.md project map, automatic UPM Skills~ harvesting, official Unity CLI, and Safe Mode diagnostics.
sidebar_label: AI Agents, MCP & Unity CLI
sidebar_position: 8
---

# AI Agents, Zed Agent Panel MCP, UPM `Skills~` & Unity CLI in Zed

Zed's built-in **Agent Panel** (`Cmd+?` / `Ctrl+?`) supports Model Context Protocol (MCP) tools via `context_servers` in `.zed/settings.json` and project rules via root `AGENTS.md`—plus external ACP/CLI agents like **Claude Code** and **Codex**. Monocle wires all of them automatically with **zero `npm install` steps**.

![Zed .zed/settings.json context_servers, harvested gameplay-combat & monocle-unity Skills~, agent-context.md, and Zed Agent Panel running unity_project_overview & unity_cli_doctor](/img/screenshots/zed-ai-agents-mcp-and-skills.png)

---

## 1. Zero-Config `context_servers` in Zed (`.zed/settings.json`)

Whenever `enableAgentIntegration` and `autoConfigureMcp` are `true` (default in `ProjectSettings/Monocle.json`), `ZedIdeBackend` stages Monocle's self-contained Node.js MCP server to `Library/Monocle/mcp/monocle-mcp.js` (`Node.js 18+`, pure standard library) and non-destructively upserts **`monocle-unity`** into `<ProjectRoot>/.zed/settings.json` (preserving all other `context_servers` you configure):

```json
{
  "context_servers": {
    "monocle-unity": {
      "command": "node",
      "args": [
        "Library/Monocle/mcp/monocle-mcp.js"
      ]
    }
  }
}
```

*(Monocle also maintains `.mcp.json` and `.agents/plugins/monocle-unity/` at the project root so running **Claude Code**, **Codex**, or ACP agents inside Zed uses the exact same 14 Unity tools seamlessly.)*

### All 14 `monocle-unity` MCP Tools, Resources & Prompts in Zed's Agent Panel

| MCP Tool / Resource | Purpose |
| :--- | :--- |
| `unity_project_overview` | Complete Unity version, render pipeline, `.sln`/`.slnx` path, live Editor bridge state (Play/Compile/Errors), UPM counts, and Unity CLI / Safe Mode health. |
| `unity_list_upm_packages` | Lists every installed UPM package with its exact disk `resolvedPath`, read-only status, source (`Local`, `Embedded`, `Registry`, `Git`, `BuiltIn`), dependencies, assemblies, and `Samples~`. |
| `unity_search_upm_packages` | Searches **Unity Registry** (via live `PackageManager.Client.SearchAll`) and **OpenUPM** (3,500+ community packages, even when Unity is offline). |
| `unity_manage_upm_packages` | Installs, updates, removes, embeds, un-embeds, or imports `Samples~` for UPM packages—automatically configuring `package.openupm.com` `scopedRegistries` when needed. |
| `unity_refresh_and_compile` | Triggers live `AssetDatabase.Refresh()` and `.csproj` regeneration and returns structured C# compilation diagnostics (`CS####`). |
| `unity_get_console_logs` | Queries recent Info, Warning, Error, and Exception logs from Unity's ring buffer with severity, text search, and `sinceId` cursor filtering. |
| `unity_set_play_mode` | Enters/exits Play Mode, pauses/unpauses, or steps a single frame inside the running Unity Editor. |
| `unity_run_tests` | Discovers or runs EditMode and PlayMode NUnit tests via Unity's `TestRunnerApi` with structured pass/fail stack locations. |
| `unity_find_yaml_usages` | Finds every `.unity` scene, `.prefab`, `.asset` ScriptableObject, or `.controller` referencing a C# script or `UnityEvent` callback method (with full Hierarchy paths). |
| `unity_inspect_assemblies` | Lists all `.asmdef` / `.asmref` assemblies and runs Monocle's 7 live diagnostics (cycles, platform leaks, unresolved GUIDs, missing cross-package `package.json` dependencies). |
| `unity_move_or_delete_asset` | Moves, renames, or deletes Unity assets/folders safely—using `AssetDatabase.MoveAsset` / `MoveAssetToTrash` when connected or syncing companion `.meta` files atomically offline so GUIDs never break! |
| `unity_cli_doctor` | Runs full health diagnostics on `monocle-mcp`, Node.js, official `unity` CLI, `com.unity.pipeline`, and scans `Editor.log` for blocking Safe Mode `CS####` errors. |
| `unity_get_style_guide` | Returns active C# Style Guide rules, UPM `MonocleStyle~` packs, and the exact enclosing `.asmdef` (`rootNamespace`, `isEditorOnly`, read-only scope) for any target path. See [Style Guides & Verification in Zed](./style-guides-and-verification.md). |
| `unity_verify_style` | Runs unified `.meta` GUID pairing, read-only boundary, `rootNamespace` / `UnityEditor` leak, optional `rigor` CLI (`.monocle/topology.json`), and live Unity/Roslyn (`CS####`/`UNT####`) verification. |
| `monocle://project/agent-context` | MCP resource serving `Library/Monocle/agent-context.md`. |
| `monocle://project/upm-packages` | MCP resource serving `Library/Monocle/upm-packages.json` (schema v2). |
| `monocle://project/style-guide` | MCP resource serving compiled canonical Unity C# & multi-agent rules + `.editorconfig`. |
| `monocle://project/topology` | MCP resource serving `.monocle/topology.json` (editable/read-only roots, `.asmdef` DAG, Rigor rule packs). |
| `unity-style-guide` *(Prompt)* | MCP prompt returning pre-edit C# conventions and assembly `rootNamespace` context for an optional `filePath`. |

### One-Shot Terminal CLI Mode (`Ctrl+~`)
Terminal scripts and shell-based coding agents can invoke `monocle-mcp.js` directly without an MCP client:

```bash
# List all available tools and schemas as JSON
node Library/Monocle/mcp/monocle-mcp.js --list-tools

# Run any tool directly from Zed's terminal
node Library/Monocle/mcp/monocle-mcp.js --tool unity_project_overview
node Library/Monocle/mcp/monocle-mcp.js --tool unity_get_console_logs --args '{"level":"error","limit":20}'
```

---

## 2. Project Context Map (`agent-context.md`) & `AGENTS.md` in Zed

- **Automatic `AGENTS.md` Loading in Zed:** Zed's Agent Panel automatically loads root `AGENTS.md` rules into assistant threads. When a [Unity Style Guide](./style-guides-and-verification.md) or UPM `MonocleStyle~` pack is active, Monocle maintains a concise `<250`-word managed block inside `AGENTS.md` (and `<ExternalPkgRoot>/AGENTS.md` for external `Local` package worktrees like `com.studio.gameplay`) teaching Zed's agent about `.meta` GUID safety, `Library/PackageCache` read-only boundaries, `UnityEngine.Object` fake-null traps, and `.asmdef` `rootNamespace` rules.
- **Authoritative UPM & Assembly Map (`Library/Monocle/agent-context.md`):** Maps your Unity version (`6000.0.28f1`), render pipeline (`URP` / `HDRP` / `Built-in`), `.slnx` / `.sln` solution (`ApexArena.slnx`), every writable `Local` (`com.studio.gameplay`) and `Embedded` (`com.studio.ui`) package's disk path, and read-only cache paths. Because `showLibraryFolder` is `true` by default, you can open `Library/Monocle/agent-context.md` directly in Zed via `Cmd+P` (`agent-context.md`) or attach it with `/file` in Zed's Agent Panel.

---

## 3. Automatic UPM Package `Skills~` Harvester

Package authors can ship domain-specific AI agent instructions (`SKILL.md` plus supporting scripts/references, such as `gameplay-combat/SKILL.md`) right inside their UPM packages. Whenever `harvestPackageSkills` is `true`, Monocle scans installed UPM packages for skills in:
- `Skills~/<skill-name>/SKILL.md` *(recommended Unity-ignored UPM convention; also matches lowercase `skills~/`)*
- `.agents/skills/<skill-name>/SKILL.md` & `.agent/skills/<skill-name>/SKILL.md`
- `.claude/skills/<skill-name>/SKILL.md`
- Package-root `SKILL.md`

Monocle harvests discovered skills into **`<UnityProject>/.agents/skills/`** (alongside `.agents/skills/monocle-unity/SKILL.md`):
- **Never Overwrites Hand-Authored Project Skills:** Harvested skill folders carry a `.monocle-harvested.json` marker; custom skills authored directly in `.agents/skills/` stay untouched, naming collisions are namespaced by package slug, and uninstalled packages prune their harvested skills automatically.

---

## 4. Official Unity CLI (`unity`), `com.unity.pipeline` & Safe Mode Doctor

- **Automatic `unity-cli` `context_servers` Wiring:** When `autoConfigureUnityCli` is `true` and Unity's official `unity` CLI + `com.unity.pipeline` (Unity 6+) are installed, `ZedIdeBackend` automatically registers `unity-cli` (`unity mcp`) alongside `monocle-unity` inside `.zed/settings.json` `context_servers` for live Scene, Hierarchy, and GameObject manipulation!
- **One-Click Configuration in Unity:** Open **Edit > Project Settings > Monocle** (or run **Assets > Monocle > Configure AI Agents & Unity CLI**) to install `com.unity.pipeline` on Unity 6+ or re-sync MCP & skills.
- **Diagnosing Safe Mode Compile Deadlocks:** If Unity boots into **Safe Mode** due to startup `CS####` compiler errors (before `MonocleBridgeServer` can start), run **`unity_cli_doctor`** from Zed's Agent Panel or terminal:
  ```bash
  node Library/Monocle/mcp/monocle-mcp.js --tool unity_cli_doctor
  ```
  Monocle inspects Node.js, `.zed/settings.json` MCP status, `unity` CLI health, and scans Unity's `Editor.log` on disk to pinpoint the exact blocking `.cs` file and line number so you can fix it right inside Zed.
