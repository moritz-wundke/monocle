# Monocle Documentation (`Documentation~`)

This folder follows the Unity Package Manager (UPM) `Documentation~` convention (ignored by the Unity Asset Importer) and houses the **Docusaurus 3** documentation site and landing page for **Monocle** (`com.moritzwundke.monocle`).

## Documentation Pages

- [Overview](./docs/index.md)
- [Installation](./docs/installation.md)
- [Supported IDEs, Feature Matrix & Setup](./docs/supported-ides.mdx)
- [Getting Started](./docs/getting-started.md)
- **Usage Guides — VS Code & VSIX Editors (`VS Code, RSCode, Antigravity, Cursor, Windsurf, GrokCode, VSCodium`):**
  - [UPM Packages, Unity Explorer & `.meta` Guardian](./docs/guides/vscode/upm-and-unity-explorer.md)
  - [Package Lifecycle, Read-Only Protection & `Samples~`](./docs/guides/vscode/package-lifecycle-and-samples.md)
  - [Multi-Repo Git Integration](./docs/guides/vscode/multi-repo-git.md)
  - [Unity Scaffolding, Package Wizard & Templates](./docs/guides/vscode/scaffolding-and-templates.md)
  - [`.asmdef`, `.asmref` & `package.json` Intelligence](./docs/guides/vscode/asmdef-intelligence.md)
  - [Live Unity Bridge, Play Mode, Console & Test Runner](./docs/guides/vscode/live-bridge-console-and-tests.md)
  - [Scene & Prefab YAML Usages & Unity C# Intelligence](./docs/guides/vscode/yaml-usages-and-csharp-intelligence.md)
  - [AI Agents, Built-in MCP Server, UPM `Skills~` & Unity CLI](./docs/guides/vscode/ai-agents-mcp-and-unity-cli.md)
  - [Unity Style Guides, Multi-Agent Rules & Rigor Verification](./docs/guides/vscode/style-guides-and-verification.md)
- **Usage Guides — Zed (`Zed, Zed Preview, Zed Nightly`):**
  - [UPM Worktree Hub, Project Panel & `.meta` Sync](./docs/guides/zed/upm-and-unity-explorer.md)
  - [Package Lifecycle, Read-Only Protection & `Samples~`](./docs/guides/zed/package-lifecycle-and-samples.md)
  - [Multi-Repo Worktree Git Integration](./docs/guides/zed/multi-repo-git.md)
  - [Unity Snippets, Assembly Templates & Scaffolding](./docs/guides/zed/scaffolding-and-templates.md)
  - [`.asmdef`, `.asmref` & JSON Schema Intelligence](./docs/guides/zed/asmdef-intelligence.md)
  - [Live Unity Bridge, Play Mode, Console, Tests & Debugging](./docs/guides/zed/live-bridge-console-and-tests.md)
  - [YAML Asset Usages, Unity-Faithful Roslyn & C# Intelligence](./docs/guides/zed/yaml-usages-and-csharp-intelligence.md)
  - [AI Agents, Zed Agent Panel MCP, UPM `Skills~` & Unity CLI](./docs/guides/zed/ai-agents-mcp-and-unity-cli.md)
  - [Unity Style Guides, `AGENTS.md` Rules & Rigor Verification](./docs/guides/zed/style-guides-and-verification.md)
- [Multi-IDE Architecture, Custom IDE Plugins & Neovim Sample](./docs/guides/multi-ide-and-plugins.md)
- [API, Settings & Commands Reference](./docs/api-reference.md)
- [Changelog](./docs/changelog.mdx)

## Local Development

Requires **Node.js 20+**:

```bash
cd Documentation~
npm install

# Start hot-reloading dev server at http://localhost:3000/monocle/
npm start

# Type-check & build static site into Documentation~/build/
npm run typecheck
npm run build
```
