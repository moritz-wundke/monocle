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
        type: 'generated-index',
        slug: '/guides',
        title: 'Monocle Usage Guides',
        description:
          'Step-by-step visual guides with screenshots for every Monocle feature across Unity and your code editor.',
      },
      items: [
        'guides/upm-and-unity-explorer',
        'guides/package-lifecycle-and-samples',
        'guides/multi-repo-git',
        'guides/scaffolding-and-templates',
        'guides/asmdef-intelligence',
        'guides/live-bridge-console-and-tests',
        'guides/yaml-usages-and-csharp-intelligence',
        'guides/ai-agents-mcp-and-unity-cli',
        'guides/style-guides-and-verification',
        'guides/multi-ide-and-plugins',
      ],
    },
    'api-reference',
    'changelog',
  ],
};

export default sidebars;
