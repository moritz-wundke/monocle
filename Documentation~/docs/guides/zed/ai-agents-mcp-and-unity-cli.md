---
id: ai-agents-mcp-and-unity-cli
title: AI Agents, Zed Agent Panel MCP, UPM Skills~ & Unity CLI (Zed)
description: Standalone monocle-unity context_servers integration for Zed's Agent Panel (14 Unity & UPM tools), agent-context.md project map, UPM Skills~ harvesting, worktree hooks, Unity CLI, and Safe Mode diagnostics.
sidebar_label: AI Agents, MCP & Unity CLI
sidebar_position: 8
---

# AI Agents, Zed Agent Panel MCP, UPM `Skills~` & Unity CLI in Zed

Zed's **Agent Panel** (`Cmd+?` / `Ctrl+?`) loads Model Context Protocol (MCP) tools from `context_servers` in `.zed/settings.json` and project instructions from root `AGENTS.md`, alongside ACP/CLI agents such as **Claude Code** and **Codex**. Monocle configures all of them automatically without requiring `npm install`.

![Zed .zed/settings.json context_servers, harvested gameplay-combat & monocle-unity Skills~, agent-context.md, and Zed Agent Panel running unity_project_overview & unity_cli_doctor](/img/screenshots/zed-ai-agents-mcp-and-skills.png)

---

## 1. `context_servers` in Zed (`.zed/settings.json`)

When `enableAgentIntegration` and `autoConfigureMcp` are `true` (default in `ProjectSettings/Monocle.json`), `ZedIdeBackend` stages `Library/Monocle/mcp/monocle-mcp.js` (`Node.js 18+`, standard library only) and merges **`monocle-unity`** into `<ProjectRoot>/.zed/settings.json`:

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

Monocle also writes `.mcp.json` and `.agents/plugins/monocle-unity/` at the project root so Claude Code, Codex, and ACP agents running inside Zed share the same 14 Unity tools.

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

### Terminal CLI & Worktree Sanitizer (`Ctrl+~`)

```bash
# List tools and schemas
node Library/Monocle/mcp/monocle-mcp.js --list-tools

# Execute a tool directly
node Library/Monocle/mcp/monocle-mcp.js --tool unity_project_overview
node Library/Monocle/mcp/monocle-mcp.js --tool unity_get_console_logs --args '{"level":"error","limit":20}'

# Sanitize a freshly cloned Copy-on-Write Git worktree (< 200 ms, no Unity boot)
node Library/Monocle/mcp/monocle-mcp.js --worktree-init
```

See **[Multi-Repo Git & Parallel Worktrees in Zed](./multi-repo-git.md)** for the 8 `[Monocle] Worktrees:` Zed tasks and Claude Code `WorktreeCreate` hook integration.

---

## 2. Project Context Map (`agent-context.md`) & `AGENTS.md`

- **`AGENTS.md` in Zed's Agent Panel:** Zed loads root `AGENTS.md` automatically. When a [Style Guide](./style-guides-and-verification.md) or UPM `MonocleStyle~` pack is active, Monocle maintains a `< 250`-word managed block in `AGENTS.md` (and `<ExternalPkgRoot>/AGENTS.md` for external `Local` worktrees) covering `.meta` GUID safety, `Library/PackageCache` and `[SHARED-WT 🔒]` write boundaries, `UnityEngine.Object` lifetime checks, and `.asmdef` `rootNamespace` rules.
- **UPM & Assembly Map (`Library/Monocle/agent-context.md`):** Documents Unity version, render pipeline, `.slnx` / `.sln` path, writable `Local` and `Embedded` package paths, and read-only cache directories. Open it in Zed with `Cmd+P` (`agent-context.md`) or attach it via `/file` in Zed's Agent Panel.

---

## 3. UPM Package `Skills~` Harvester

When `harvestPackageSkills` is `true`, Monocle scans installed UPM packages for:
- `Skills~/<skill-name>/SKILL.md` (or lowercase `skills~/`)
- `.agents/skills/<skill-name>/SKILL.md` and `.agent/skills/<skill-name>/SKILL.md`
- `.claude/skills/<skill-name>/SKILL.md`
- Package-root `SKILL.md`

Skills are synced into **`<UnityProject>/.agents/skills/`** with a `.monocle-harvested.json` marker so custom project skills are never overwritten and uninstalled packages clean up their harvested skills automatically.

---

## 4. Official Unity CLI (`unity`), `com.unity.pipeline` & Safe Mode Doctor

- **`unity-cli` in `context_servers`:** When `autoConfigureUnityCli` is `true` and Unity's `unity` CLI + `com.unity.pipeline` (Unity 6+) are installed, `ZedIdeBackend` registers `unity-cli` (`unity mcp`) alongside `monocle-unity` in `.zed/settings.json` for Scene and Hierarchy commands.
- **Safe Mode Diagnosis:** If startup `CS####` compile errors send Unity into Safe Mode before `MonocleBridgeServer` starts, run `unity_cli_doctor` from Zed's Agent Panel or terminal:
  ```bash
  node Library/Monocle/mcp/monocle-mcp.js --tool unity_cli_doctor
  ```
  Monocle reads `Editor.log` on disk and reports the exact blocking `.cs` file and line number.
