---
id: ai-agents-mcp-and-unity-cli
title: AI Agents, MCP Server, UPM Skills~ & Unity CLI (VS Code & VSIX)
description: Standalone monocle-unity MCP server (14 tools, Unity 2021.3–6), Agent Project & UPM Context Map, UPM Skills~ harvesting, worktree hooks, Unity CLI, and Safe Mode diagnostics in VS Code, Antigravity, Cursor, Windsurf, and RSCode.
sidebar_label: AI Agents, MCP & Unity CLI
sidebar_position: 8
---

# AI Agents, MCP Server, UPM `Skills~` & Unity CLI

Monocle configures MCP tools, project context maps, harvested UPM skills, Copy-on-Write worktree hooks, and official Unity CLI integration for AI agents across **Antigravity, Cursor, Windsurf, VS Code (Copilot), RSCode, GrokCode, VSCodium, Claude Code, and Codex**.

![AI Agent workspace artifacts, agent-context.md, harvested Skills~, and Configure AI Agents & Unity CLI QuickPick](/img/screenshots/ai-agents-mcp-and-skills.png)

---

## 1. Built-In `monocle-unity` MCP Server (`Unity 2021.3+` – `Unity 6`)

When `enableAgentIntegration` / `monocle.agents.autoSync` is enabled, Monocle stages a self-contained Node.js MCP server to:

```text
Library/Monocle/mcp/monocle-mcp.js
```

- **No External Packages:** Uses only the Node.js standard library (`Node.js 18+`) and supports both NDJSON and `Content-Length` stdio framing (`2024-11-05`, `2025-03-26`, `2025-06-18`).
- **Workspace MCP Configs (`autoConfigureMcp: true`):** Non-destructively registers `monocle-unity` alongside existing MCP servers in:
  - `.agents/plugins/monocle-unity/mcp_config.json` (Antigravity)
  - `.mcp.json` (Claude Code, RSCode, GrokCode, standard MCP clients)
  - `.cursor/mcp.json` (Cursor)
  - `.vscode/mcp.json` (VS Code Copilot, VSCodium, Continue, Cline)
  - *(For Windsurf, add `Library/Monocle/mcp/monocle-mcp.js` to `~/.codeium/windsurf/mcp_config.json` — see [Supported IDEs & Setup](../../supported-ides.mdx).)*

### MCP Tools, Resources & Prompts

| Tool / Resource | Purpose |
| :--- | :--- |
| `unity_project_overview` | Unity version, render pipeline, `.sln`/`.slnx` path, live Editor state, UPM summary, and Unity CLI / Safe Mode status. |
| `unity_list_upm_packages` | Lists UPM packages with `resolvedPath`, read-only status, source, dependencies, assemblies, and `Samples~`. |
| `unity_search_upm_packages` | Searches Unity Registry (live via `PackageManager.Client`) and OpenUPM (works offline from Unity). |
| `unity_manage_upm_packages` | Adds, upgrades, removes, embeds, or un-embeds UPM packages (auto-configuring `package.openupm.com` `scopedRegistries`). |
| `unity_refresh_and_compile` | Runs `AssetDatabase.Refresh()` and `.csproj` sync and returns `CS####` compiler diagnostics. |
| `unity_get_console_logs` | Reads Info, Warning, Error, and Exception entries from Unity's Console buffer (or `Editor.log` fallback). |
| `unity_set_play_mode` | Controls Play, Stop, Pause, Unpause, or Step Frame in the connected Editor. |
| `unity_run_tests` | Discovers or runs EditMode and PlayMode NUnit tests with failure stack locations. |
| `unity_find_yaml_usages` | Finds `.unity`, `.prefab`, `.asset`, and `.controller` usages of scripts and `UnityEvent` methods with Hierarchy paths. |
| `unity_inspect_assemblies` | Lists `.asmdef` / `.asmref` assemblies and runs all 7 dependency, cycle, and platform checks. |
| `unity_move_or_delete_asset` | Moves, renames, or deletes assets safely via `AssetDatabase` (live) or paired `.meta` updates (offline). |
| `unity_cli_doctor` | Checks Node.js, `monocle-mcp`, official `unity` CLI, `com.unity.pipeline`, and `Editor.log` Safe Mode errors. |
| `unity_get_style_guide` | Returns active C# Style Guide rules, UPM `MonocleStyle~` packs, and enclosing `.asmdef` metadata (`rootNamespace`, `isEditorOnly`, read-only status). |
| `unity_verify_style` | Runs `MONOCLE001`–`MONOCLE005` topology/`.meta`/`rootNamespace` checks, optional `rigor` CLI checks, and Unity/Roslyn diagnostics. |
| `monocle://project/agent-context` | Serves `Library/Monocle/agent-context.md`. |
| `monocle://project/upm-packages` | Serves `Library/Monocle/upm-packages.json` (schema v2). |
| `monocle://project/style-guide` | Serves compiled C# & multi-agent Markdown rules and `.editorconfig`. |
| `monocle://project/topology` | Serves `.monocle/topology.json` (`editableRoots`, `readOnlyRoots`, `.asmdef` DAG, worktree state, Rigor packs). |
| `unity-style-guide` *(Prompt)* | Injects pre-edit C# rules and assembly `rootNamespace` context for an optional `filePath`. |

### Terminal CLI & Worktree Sanitizer Mode

Shell scripts and CLI agents can invoke `monocle-mcp.js` directly:

```bash
# List tools and schemas
node Library/Monocle/mcp/monocle-mcp.js --list-tools

# Execute a tool directly
node Library/Monocle/mcp/monocle-mcp.js --tool unity_project_overview
node Library/Monocle/mcp/monocle-mcp.js --tool unity_get_console_logs --args '{"level":"error","limit":20}'

# Sanitize a freshly cloned Copy-on-Write Git worktree (< 200 ms, no Unity boot)
node Library/Monocle/mcp/monocle-mcp.js --worktree-init
```

When [`unity-worktree-cow`](https://github.com/Unity-Technologies/unity-worktree-cow) (`uwt`) is installed and `worktrees.autoConfigureAgentHooks` is `true`, Monocle also wires `.cursor/worktrees.json` and `.claude/settings.json` (`WorktreeCreate`) so parallel Cursor and Claude Code worktrees run `uwt` + `--worktree-init` automatically — see **[Multi-Repo Git & Parallel Worktrees](./multi-repo-git.md)**.

---

## 2. AI Agent Project Context Map (`agent-context.md`)

Monocle regenerates **`Library/Monocle/agent-context.md`** (and `.agents/skills/monocle-unity/SKILL.md`) whenever packages or assemblies change:

- Records Unity version, render pipeline (URP / HDRP / Built-in), `.slnx` / `.sln` path, and YAML serialization mode.
- Lists writable `Local` (`file:...`) and `Embedded` (`Packages/<id>`) packages with resolved disk paths and `.asmdef` `rootNamespace` values.
- Flags read-only `Library/PackageCache` and shared `[SHARED-WT 🔒]` worktree package paths, and directs agents to `unity_move_or_delete_asset` instead of raw `mv`/`rm`.
- Open it anytime with **`Monocle: Open AI Agent Project Context Map`** (`monocle.openAgentContext`).

---

## 3. UPM Package `Skills~` Harvester

When `harvestPackageSkills` is `true`, Monocle scans installed UPM packages for:
- `Skills~/<skill-name>/SKILL.md` (or lowercase `skills~/`)
- `.agents/skills/<skill-name>/SKILL.md` and `.agent/skills/<skill-name>/SKILL.md`
- `.claude/skills/<skill-name>/SKILL.md`
- Package-root `SKILL.md`

Discovered skills are copied into **`<UnityProject>/.agents/skills/`** with a `.monocle-harvested.json` marker:
- User-authored skills in `.agents/skills/` are never overwritten, and package naming collisions are namespaced automatically.
- Removing a UPM package cleans up its harvested skills on the next sync.

---

## 4. Official Unity CLI (`unity`), `com.unity.pipeline` & Safe Mode Doctor

Run **`Monocle: Configure AI Agents, MCP & Unity CLI...`** (`monocle.configureAgents`) or **Assets > Monocle > Configure AI Agents & Unity CLI** in Unity to:

- Sync workspace MCP configs, `agent-context.md`, and harvested UPM skills.
- Install **`com.unity.pipeline`** on Unity 6+ projects to enable live Scene/Hierarchy commands via `unity command` and `unity mcp` alongside `monocle-unity`.
- Run `unity mcp configure` and `unity skill install` for global AI clients when the `unity` CLI binary is installed.
- **Diagnose Safe Mode Compile Errors (`monocle.diagnoseUnityCliAndAgents`):** If startup C# errors force Unity into Safe Mode before `MonocleBridgeServer` can start, Monocle parses `Editor.log` on disk and provides an **`Open First Compile Error`** button to jump straight to the failing `.cs` file and line.
