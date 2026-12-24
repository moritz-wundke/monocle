import type {SidebarsConfig} from '@docusaurus/plugin-content-docs';

const sidebars: SidebarsConfig = {
  docsSidebar: [
    'index',
    'installation',
    'supported-ides',
    'getting-started',
    {
      type: 'category',
      label: 'Usage Guides',
      collapsed: false,
      link: {
        type: 'doc',
        id: 'guides/index',
      },
      items: [
        {
          type: 'category',
          label: 'VS Code & VSIX Editors',
          collapsed: false,
          link: {
            type: 'generated-index',
            slug: '/guides/vscode',
            title: 'VS Code & VSIX Editors Usage Guides',
            description:
              'Step-by-step visual feature guides for VS Code, RSCode, Antigravity, Cursor, Windsurf, GrokCode, VSCodium, and VSIX-compatible editors.',
          },
          items: [
            'guides/vscode/upm-and-unity-explorer',
            'guides/vscode/package-lifecycle-and-samples',
            'guides/vscode/multi-repo-git',
            'guides/vscode/scaffolding-and-templates',
            'guides/vscode/asmdef-intelligence',
            'guides/vscode/live-bridge-console-and-tests',
            'guides/vscode/yaml-usages-and-csharp-intelligence',
            'guides/vscode/ai-agents-mcp-and-unity-cli',
            'guides/vscode/style-guides-and-verification',
          ],
        },
        {
          type: 'category',
          label: 'Zed',
          collapsed: false,
          link: {
            type: 'generated-index',
            slug: '/guides/zed',
            title: 'Zed Usage Guides',
            description:
              'Step-by-step feature guides for Zed, Zed Preview, and Zed Nightly: multi-root UPM worktrees, .zed/ settings & tasks, Unity-faithful Roslyn, monocle-unity-lsp, and Zed Agent Panel MCP.',
          },
          items: [
            'guides/zed/upm-and-unity-explorer',
            'guides/zed/package-lifecycle-and-samples',
            'guides/zed/multi-repo-git',
            'guides/zed/scaffolding-and-templates',
            'guides/zed/asmdef-intelligence',
            'guides/zed/live-bridge-console-and-tests',
            'guides/zed/yaml-usages-and-csharp-intelligence',
            'guides/zed/ai-agents-mcp-and-unity-cli',
            'guides/zed/style-guides-and-verification',
          ],
        },
        'guides/multi-ide-and-plugins',
      ],
    },
    'api-reference',
    'changelog',
  ],
};

export default sidebars;
