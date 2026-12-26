---
id: ai-agents-mcp-and-unity-cli
title: AI Agents, Built-in MCP Server, UPM Skills~ & Unity CLI (VS Code & VSIX)
description: Zero-config monocle-unity MCP server (14 tools, Unity 2021.3–6), Agent Project & UPM Context Map, automatic UPM Skills~ harvesting, official Unity CLI, and Safe Mode CS#### compiler diagnostics in VS Code, Antigravity, Cursor, Windsurf, and RSCode.
sidebar_label: AI Agents, MCP & Unity CLI
sidebar_position: 8
---

# AI Agents, Built-in MCP Server, UPM `Skills~` & Unity CLI

AI coding agents inside **Antigravity, Cursor, Windsurf, VS Code (Copilot Agent Mode), RSCode, GrokCode, VSCodium, Claude Code, and Codex** often struggle with modular Unity repositories: external `file:` packages live outside the Unity project root, files inside `Library/PackageCache/` are accidentally edited, raw shell `mv`/`rm` commands break `.meta` GUIDs, and MCP servers or CLI tools normally require tedious manual setup.

Monocle configures the entire AI agent and CLI workflow **automatically with zero npm install steps**.

![AI Agent workspace artifacts, agent-context.md, harvested Skills~, and Configure AI Agents & Unity CLI QuickPick](/img/screenshots/ai-agents-mcp-and-skills.png)

---

## 1. Zero-Dependency `monocle-unity` MCP Server (`Unity 2021.3+` – `Unity 6`)

Whenever Unity or the Monocle IDE extension syncs your project (`enableAgentIntegration: true` / `monocle.agents.autoSync: true`), Monocle copies a self-contained Node.js Model Context Protocol (MCP) server into:

```text
Library/Monocle/mcp/monocle-mcp.js
```

- **Zero External Dependencies:** Pure Node.js standard library (`Node.js 18+`)—no `npm install`, no global binaries, and no binary blobs committed to Git.
- **Universal MCP Protocol Framing:** Automatically detects both newline-delimited JSON (`NDJSON`) and `Content-Length` stdio framing across MCP protocol versions `2024-11-05`, `2025-03-26`, and `2025-06-18`.
- **Non-Destructive Multi-Client Registration (`autoConfigureMcp: true`):** Automatically registers `monocle-unity` (preserving any other MCP servers you already use) in:
  - **`.agents/plugins/monocle-unity/mcp_config.json`** *(Antigravity workspace plugin)*
  - **`.mcp.json`** *(Claude Code, RSCode, GrokCode & standard workspace MCP clients)*
  - **`.cursor/mcp.json`** *(Cursor MCP config)*
  - **`.vscode/mcp.json`** *(VS Code Copilot Agent Mode, VSCodium & Continue/Cline extensions)*
  - *(For **Windsurf**, add `Library/Monocle/mcp/monocle-mcp.js` to `~/.codeium/windsurf/mcp_config.json` — see [Supported IDEs & Setup](../../supported-ides.mdx).)*

### All 14 `monocle-unity` MCP Tools, Resources & Prompts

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
| `unity_get_style_guide` | Returns active C# Style Guide rules, UPM `MonocleStyle~` packs, and the exact enclosing `.asmdef` (`rootNamespace`, `isEditorOnly`, read-only scope) for any target path. See [Style Guides & Verification](./style-guides-and-verification.md). |
| `unity_verify_style` | Runs unified `.meta` GUID pairing, read-only boundary, `rootNamespace` / `UnityEditor` leak, optional `rigor` CLI (`.monocle/topology.json`), and live Unity/Roslyn (`CS####`/`UNT####`) verification. |
| `monocle://project/agent-context` | MCP resource serving `Library/Monocle/agent-context.md`. |
| `monocle://project/upm-packages` | MCP resource serving `Library/Monocle/upm-packages.json` (schema v2). |
| `monocle://project/style-guide` | MCP resource serving compiled canonical Unity C# & multi-agent rules + `.editorconfig`. |
| `monocle://project/topology` | MCP resource serving `.monocle/topology.json` (editable/read-only roots, `.asmdef` DAG, Rigor rule packs). |
| `unity-style-guide` *(Prompt)* | MCP prompt returning pre-edit C# conventions and assembly `rootNamespace` context for an optional `filePath`. |

### One-Shot Terminal CLI Mode
Terminal scripts and shell-based coding agents can also invoke `monocle-mcp.js` directly without an MCP client:

```bash
# List all available tools and schemas as JSON
node Library/Monocle/mcp/monocle-mcp.js --list-tools

# Run any tool directly from the terminal
node Library/Monocle/mcp/monocle-mcp.js --tool unity_project_overview
node Library/Monocle/mcp/monocle-mcp.js --tool unity_get_console_logs --args '{"level":"error","limit":20}'
```

---

## 2. Authoritative AI Agent Context Map (`agent-context.md`)

Monocle keeps **`Library/Monocle/agent-context.md`** (alongside `.agents/skills/monocle-unity/SKILL.md`) automatically updated whenever packages or assemblies change:

- Maps your Unity version, render pipeline (URP / HDRP / Built-in), active `.slnx` / `.sln` solution, and Force-Text YAML serialization mode.
- Lists every **writable** `Local` (`file:...`) and `Embedded` (`Packages/<id>`) UPM package with its exact filesystem path and governing `.asmdef` root namespaces.
- Explicitly flags **read-only** `Library/PackageCache` paths and instructs AI agents to use `unity_move_or_delete_asset` instead of raw shell `mv`/`rm` so `.meta` GUIDs stay intact.
- **View Anytime:** Run **`Monocle: Open AI Agent Project Context Map`** (`monocle.openAgentContext`) from the Command Palette or the UPM Packages `•••` menu.

---

## 3. Automatic UPM Package `Skills~` Harvester

Package authors can ship domain-specific AI agent instructions (`SKILL.md` plus supporting scripts/references) right inside their UPM packages!

Whenever `harvestPackageSkills` is `true`, Monocle scans every installed UPM package for skills in:
- `Skills~/<skill-name>/SKILL.md` *(recommended Unity-ignored UPM convention; also matches lowercase `skills~/`)*
- `.agents/skills/<skill-name>/SKILL.md` & `.agent/skills/<skill-name>/SKILL.md`
- `.claude/skills/<skill-name>/SKILL.md`
- Package-root `SKILL.md`

Monocle harvests discovered skills into **`<UnityProject>/.agents/skills/`**:
- **Never Overwrites Hand-Authored Project Skills:** Harvested skill folders carry a `.monocle-harvested.json` marker; any custom skill your team created directly in `.agents/skills/` is untouched, and naming collisions are automatically namespaced by package slug.
- **Automatic Cleanup:** Uninstalling a UPM package automatically prunes its harvested skills from `.agents/skills/`.

---

## 4. Official Unity CLI (`unity`), `com.unity.pipeline` & Safe Mode Doctor

Monocle complements Unity's official `unity` CLI seamlessly:

1. Open the Command Palette (`Cmd+Shift+P` / `Ctrl+Shift+P`) and run **`Monocle: Configure AI Agents, MCP & Unity CLI...`** (`monocle.configureAgents`), or in Unity run **Assets > Monocle > Configure AI Agents & Unity CLI**.
2. Choose from interactive setup actions:
   - **Sync Workspace AI Agents, MCP & UPM Package Skills Now**
   - **Open AI Agent Project Context Map (`agent-context.md`)**
   - **Initialize or Configure Unity Style Guide & Multi-Agent Rules...**
   - **Install Unity Pipeline (`com.unity.pipeline`)** *(shown on Unity 6+ projects when not yet installed, enabling live Scene, Hierarchy, and GameObject manipulation via `unity command` and `unity mcp` alongside `monocle-unity`)*
   - **Register Official Unity CLI MCP & Skills in Global AI Clients...** *(shown when `unity` CLI is detected; runs `unity mcp configure` and `unity skill install` / `refresh` for Antigravity, Claude Code, Cursor, Windsurf, VS Code, Claude Desktop, or Codex)*
   - **Run AI Agent, Unity CLI & Safe Mode Doctor**
3. **Diagnosing Safe Mode Deadlocks (`monocle.diagnoseUnityCliAndAgents`):**
   - If Unity launches into **Safe Mode** due to startup C# compile errors (before `MonocleBridgeServer` or `com.unity.pipeline` can boot), run **`Monocle: Diagnose AI Agents, Unity CLI & Safe Mode`**.
   - Monocle scans Unity's `Editor.log` on disk, writes a full health report to the **`Monocle AI & Unity CLI`** Output channel, and displays an **`Open First Compile Error`** action to jump straight to the broken `.cs` file and line!
