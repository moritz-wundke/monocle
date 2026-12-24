import type {Config} from '@docusaurus/types';
import type * as Preset from '@docusaurus/preset-classic';
import {themes as prismThemes} from 'prism-react-renderer';

const config: Config = {
  title: 'Monocle',
  tagline:
    'Super-powered Unity integration for modern code editors. Complete vision over your UPM packages, .asmdef assemblies, live Editor bridge, style guides, AI agents, multi-repo Git, and debugger.',
  favicon: 'img/logo.svg',

  url: process.env.DOCS_URL || 'https://moritz-wundke.github.io',
  baseUrl: process.env.DOCS_BASE_URL || '/monocle/',

  organizationName: 'moritz-wundke',
  projectName: 'monocle',
  trailingSlash: true,

  onBrokenLinks: 'throw',

  i18n: {
    defaultLocale: 'en',
    locales: ['en'],
  },

  clientModules: ['./src/clientModules/mermaidD3Transition.ts'],

  markdown: {
    mermaid: true,
    format: 'detect',
    hooks: {
      onBrokenMarkdownLinks: 'throw',
    },
  },

  themes: [
    '@docusaurus/theme-mermaid',
    [
      '@easyops-cn/docusaurus-search-local',
      {
        hashed: true,
        docsDir: 'docs',
        docsRouteBasePath: '/docs',
        indexDocs: true,
        indexBlog: false,
        indexPages: true,
        highlightSearchTermsOnTargetPage: true,
        explicitSearchResultPath: true,
        searchBarShortcutHint: true,
        searchBarShortcutKeymap: 'mod+k',
      },
    ],
  ],

  presets: [
    [
      'classic',
      {
        docs: {
          path: 'docs',
          routeBasePath: 'docs',
          sidebarPath: './sidebars.ts',
          editUrl: ({docPath}) =>
            `https://github.com/moritz-wundke/monocle/tree/main/Documentation~/docs/${docPath}`,
        },
        blog: false,
        theme: {
          customCss: './src/css/custom.css',
        },
      } satisfies Preset.Options,
    ],
  ],

  themeConfig: {
    image: 'img/social-card.jpg',
    colorMode: {
      defaultMode: 'dark',
      respectPrefersColorScheme: true,
    },
    navbar: {
      title: 'Monocle',
      logo: {
        alt: 'Monocle Logo',
        src: 'img/logo.svg',
      },
      items: [
        {
          type: 'docSidebar',
          sidebarId: 'docsSidebar',
          position: 'left',
          label: 'Docs',
        },
        {
          to: '/docs/supported-ides',
          label: 'Supported IDEs',
          position: 'left',
        },
        {
          to: '/docs/getting-started',
          label: 'Getting Started',
          position: 'left',
        },
        {
          type: 'dropdown',
          label: 'Usage Guides',
          to: '/docs/guides',
          position: 'left',
          items: [
            {
              label: 'All Usage Guides',
              to: '/docs/guides',
            },
            {
              label: 'VS Code & VSIX Editors',
              to: '/docs/guides/vscode',
            },
            {
              label: 'Zed',
              to: '/docs/guides/zed',
            },
            {
              label: 'Custom IDE Plugins & Neovim',
              to: '/docs/guides/multi-ide-and-plugins',
            },
          ],
        },
        {
          to: '/docs/api-reference',
          label: 'API & Config',
          position: 'left',
        },
        {
          to: '/docs/changelog',
          label: 'Changelog',
          position: 'left',
        },
        {
          href: 'https://openupm.com/packages/com.moritzwundke.monocle/',
          label: 'OpenUPM',
          position: 'right',
        },
        {
          href: 'https://github.com/moritz-wundke/monocle/releases',
          label: 'Releases',
          position: 'right',
        },
        {
          href: 'https://github.com/moritz-wundke/monocle',
          label: '★ Star',
          position: 'right',
          className: 'navbar-github-star',
          'aria-label': 'Star Monocle on GitHub',
        },
        {
          type: 'search',
          position: 'right',
        },
      ],
    },
    footer: {
      style: 'dark',
      links: [
        {
          title: 'Documentation',
          items: [
            {label: 'Overview', to: '/docs'},
            {label: 'Installation', to: '/docs/installation'},
            {label: 'Supported IDEs & Setup', to: '/docs/supported-ides'},
            {label: 'Getting Started', to: '/docs/getting-started'},
            {label: 'VS Code & VSIX Guides', to: '/docs/guides/vscode'},
            {label: 'Zed Guides', to: '/docs/guides/zed'},
          ],
        },
        {
          title: 'Reference',
          items: [
            {label: 'API, Settings & Commands', to: '/docs/api-reference'},
            {label: 'Changelog', to: '/docs/changelog'},
          ],
        },
        {
          title: 'Project',
          items: [
            {label: 'OpenUPM Package', href: 'https://openupm.com/packages/com.moritzwundke.monocle/'},
            {label: 'GitHub Repository', href: 'https://github.com/moritz-wundke/monocle'},
            {label: 'Releases', href: 'https://github.com/moritz-wundke/monocle/releases'},
            {label: 'Issues', href: 'https://github.com/moritz-wundke/monocle/issues'},
          ],
        },
      ],
      copyright: `Copyright © ${new Date().getFullYear()} Moritz Wundke · Released under the MIT License`,
    },
    prism: {
      theme: prismThemes.github,
      darkTheme: prismThemes.dracula,
      additionalLanguages: ['bash', 'json', 'csharp', 'javascript', 'typescript'],
    },
  } satisfies Preset.ThemeConfig,
};

export default config;
