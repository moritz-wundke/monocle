# Monocle Documentation (`Documentation~`)

This folder follows the Unity Package Manager (UPM) `Documentation~` convention (ignored by the Unity Asset Importer) and houses the **Docusaurus 3** documentation site and landing page for **Monocle** (`com.moritzwundke.monocle`).

## Documentation Pages

- [Overview](./docs/index.md)
- [Installation](./docs/installation.md)
- [Getting Started](./docs/getting-started.md)
- **Usage Guides (with Screenshots):**
  - [UPM Packages, Unity Explorer & `.meta` Guardian](./docs/guides/upm-and-unity-explorer.md)
  - [Package Lifecycle, Read-Only Protection & `Samples~`](./docs/guides/package-lifecycle-and-samples.md)
  - [Multi-Repo Git Integration](./docs/guides/multi-repo-git.md)
  - [Unity Scaffolding, Package Wizard & Templates](./docs/guides/scaffolding-and-templates.md)
  - [`.asmdef`, `.asmref` & `package.json` Intelligence](./docs/guides/asmdef-intelligence.md)
  - [Live Unity Bridge, Play Mode, Console & Test Runner](./docs/guides/live-bridge-console-and-tests.md)
  - [Scene & Prefab YAML Usages & Unity C# Intelligence](./docs/guides/yaml-usages-and-csharp-intelligence.md)
  - [AI Agents, Built-in MCP Server, UPM `Skills~` & Unity CLI](./docs/guides/ai-agents-mcp-and-unity-cli.md)
  - [Unity Style Guides, Multi-Agent Rules & Rigor Verification](./docs/guides/style-guides-and-verification.md)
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
