# Monocle Documentation (`Documentation~`)

Docusaurus 3 documentation site for **Monocle** (`com.moritzwundke.monocle`). Uses Unity's `Documentation~` folder convention so the Unity Asset Importer ignores it.

## Pages

- [Overview](./docs/index.md)
- [Installation](./docs/installation.md)
- [Supported IDEs & Setup](./docs/supported-ides.mdx)
- [Getting Started](./docs/getting-started.md)
- **VS Code & VSIX Editors (`VS Code, RSCode, Antigravity, Cursor, Windsurf, GrokCode, VSCodium`):**
  - [UPM Packages, Unity Explorer & `.meta` Sync](./docs/guides/vscode/upm-and-unity-explorer.md)
  - [Package Lifecycle, Read-Only Locks & `Samples~`](./docs/guides/vscode/package-lifecycle-and-samples.md)
  - [Multi-Repo Git & Parallel Worktrees (`uwt`)](./docs/guides/vscode/multi-repo-git.md)
  - [Scaffolding, Package Wizard & Templates](./docs/guides/vscode/scaffolding-and-templates.md)
  - [`.asmdef`, `.asmref` & `package.json` Tooling](./docs/guides/vscode/asmdef-intelligence.md)
  - [Live Bridge, Play Mode, Console & Test Runner](./docs/guides/vscode/live-bridge-console-and-tests.md)
  - [YAML Asset Usages & C# Tools](./docs/guides/vscode/yaml-usages-and-csharp-intelligence.md)
  - [AI Agents, MCP Server, `Skills~` & Unity CLI](./docs/guides/vscode/ai-agents-mcp-and-unity-cli.md)
  - [Style Guides, Agent Rules & Rigor Verification](./docs/guides/vscode/style-guides-and-verification.md)
- **Zed (`Zed, Zed Preview, Zed Nightly`):**
  - [UPM Worktree Hub, Project Panel & `.meta` Sync](./docs/guides/zed/upm-and-unity-explorer.md)
  - [Package Lifecycle, Read-Only Locks & `Samples~`](./docs/guides/zed/package-lifecycle-and-samples.md)
  - [Multi-Repo Git & Parallel Worktrees (`uwt`)](./docs/guides/zed/multi-repo-git.md)
  - [Snippets, Assembly Templates & Scaffolding](./docs/guides/zed/scaffolding-and-templates.md)
  - [`.asmdef`, `.asmref` & JSON Schemas](./docs/guides/zed/asmdef-intelligence.md)
  - [Live Bridge, Play Mode, Console, Tests & Debugging](./docs/guides/zed/live-bridge-console-and-tests.md)
  - [YAML Asset Usages, Roslyn & C# Tools](./docs/guides/zed/yaml-usages-and-csharp-intelligence.md)
  - [AI Agents, Zed Agent Panel MCP, `Skills~` & Unity CLI](./docs/guides/zed/ai-agents-mcp-and-unity-cli.md)
  - [Style Guides, `AGENTS.md` Rules & Rigor Verification](./docs/guides/zed/style-guides-and-verification.md)
- [Multi-IDE Architecture, Custom IDE Plugins & Neovim Sample](./docs/guides/multi-ide-and-plugins.md)
- [API, Settings & Commands Reference](./docs/api-reference.md)
- [Changelog](./docs/changelog.mdx)

## Local Development

Requires **Node.js 20+**:

```bash
cd Documentation~
npm install

# Start dev server at http://localhost:3000/monocle/
npm start

# Type-check and build static output into Documentation~/build/
npm run typecheck
npm run build
```
