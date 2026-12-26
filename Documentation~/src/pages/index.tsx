import React, {useEffect, useState} from 'react';
import clsx from 'clsx';
import Link from '@docusaurus/Link';
import useDocusaurusContext from '@docusaurus/useDocusaurusContext';
import Layout from '@theme/Layout';
import CodeBlock from '@theme/CodeBlock';
import Heading from '@theme/Heading';

import styles from './index.module.css';

const GITHUB_REPO = 'moritz-wundke/monocle';
const GITHUB_URL = `https://github.com/${GITHUB_REPO}`;

function GitHubStarButton(): React.ReactElement {
  const [stars, setStars] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`https://api.github.com/repos/${GITHUB_REPO}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data && typeof data.stargazers_count === 'number') {
          setStars(data.stargazers_count);
        }
      })
      .catch(() => {
        // Offline or private repo: render clean Star button without count
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <a
      className={styles.githubStarBtn}
      href={GITHUB_URL}
      target="_blank"
      rel="noopener noreferrer"
      aria-label="Star moritz-wundke/monocle on GitHub">
      <span className={styles.githubStarMain}>
        <svg
          viewBox="0 0 16 16"
          width="16"
          height="16"
          aria-hidden="true"
          className={styles.githubIcon}>
          <path
            fill="currentColor"
            d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38
            0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01
            1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95
            0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68
            0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15
            0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013
            8.013 0 0 0 16 8c0-4.42-3.58-8-8-8Z"
          />
        </svg>
        <span>Star</span>
      </span>
      <span className={styles.githubStarCount}>
        {stars !== null ? stars.toLocaleString() : '★'}
      </span>
    </a>
  );
}

function HeroSection(): React.ReactElement {
  return (
    <header className={styles.heroBanner}>
      <div className={styles.heroGlow} aria-hidden="true" />
      <div className="container">
        <div className={styles.heroGrid}>
          <div className={styles.heroCopy}>
            <div className={styles.eyebrow}>
              <span className={styles.eyebrowDot} />
              Unity 2021.3+ &amp; Unity 6 · VS Code, RSCode, Zed, Antigravity, Cursor, Windsurf &amp; Custom IDE Plugins
            </div>
            <Heading as="h1" className={styles.heroTitle}>
              Zero blind spots across{' '}
              <span className={styles.heroAccent}>
                your entire Unity project.
              </span>
            </Heading>
            <p className={styles.heroSubtitle}>
              Monocle connects Unity with your favorite code editor through a
              lightweight <strong>UPM Editor package</strong> and companion{' '}
              <strong>IDE extension</strong>—giving you a complete UPM &amp;
              Unity Explorer, assembly &amp; script scaffolding,{' '}
              <code>.asmdef</code> GUID intelligence, live Play Mode, Unity
              Console &amp; Test Runner, Scene/Prefab YAML usage CodeLenses,
              cross-project Style Guides, zero-config AI agent MCP tools, and
              duplicate-free multi-repo Git across <strong>VS Code forks</strong>,{' '}
              <strong>RSCode</strong>, <strong>Zed</strong>, and custom IDE plugins.
            </p>

            <div className={styles.ctaRow}>
              <Link
                className={clsx('button button--primary button--lg', styles.primaryCta)}
                to="/docs/getting-started">
                Get Started — 2 min ⏱️
              </Link>
              <Link
                className={clsx('button button--secondary button--lg', styles.secondaryCta)}
                to="/docs">
                Explore Docs
              </Link>
              <GitHubStarButton />
            </div>

            <div className={styles.statRow}>
              <div className={styles.statItem}>
                <strong>100% UPM</strong>
                <span>Direct, transitive &amp; built-in vision</span>
              </div>
              <div className={styles.statDivider} />
              <div className={styles.statItem}>
                <strong>0 Duplicates</strong>
                <span>Headless multi-repo Git sync</span>
              </div>
              <div className={styles.statDivider} />
              <div className={styles.statItem}>
                <strong>Live Bridge</strong>
                <span>Play, Console &amp; NUnit Tests</span>
              </div>
            </div>
          </div>

          <div className={styles.heroTerminal} aria-label="Monocle UPM Packages explorer preview">
            <div className={styles.terminalHeader}>
              <span className={clsx(styles.dot, styles.dotRed)} />
              <span className={clsx(styles.dot, styles.dotYellow)} />
              <span className={clsx(styles.dot, styles.dotGreen)} />
              <span className={styles.terminalTitle}>EXPLORER — UPM PACKAGES · 42 (3 editable)</span>
            </div>
            <pre className={styles.terminalBody}>
              <code>
                <span className={styles.termDim}>▾ UPM PACKAGES</span>{'\n'}
                {'  '}<span className={styles.termAccent}>📦</span> <strong>Core Gameplay</strong>{' '}
                <span className={styles.termDim}>1.4.0 • local •</span>{' '}
                <span className={styles.termOk}>⎇ feat/combat ↑1</span>{' '}
                <span className={styles.termWarn}>2</span>{'\n'}
                {'    '}<span className={styles.termDim}>▸ Dependencies 4</span>{'\n'}
                {'    '}<span className={styles.termDim}>▾ Runtime</span>{' '}
                <span className={styles.termDim}>asmdef • runtime</span>{'\n'}
                {'      '}<span className={styles.termAccent}>C#</span> CombatDirector.cs{' '}
                <span className={styles.termWarn}>M</span>{'\n'}
                {'    '}<span className={styles.termDim}>▸ Samples~</span>{' '}
                <span className={styles.termDim}>unindexed  ~</span>{'\n'}
                {'  '}<span className={styles.termOk}>📦</span> <strong>Shared UI Kit</strong>{' '}
                <span className={styles.termDim}>0.9.2 • embedded •</span>{' '}
                <span className={styles.termOk}>⎇ main</span>{'\n'}
                {'  '}<span className={styles.termDim}>🔒</span> Addressables{' '}
                <span className={styles.termDim}>2.3.1 • registry  RO</span>{'\n'}
                {'  '}<span className={styles.termDim}>🔒</span> Input System{' '}
                <span className={styles.termDim}>1.11.2 • registry  RO</span>{'\n'}
                {'  '}<span className={styles.termDim}>▸ Implicit Packages 18 • transitive • read-only</span>{'\n'}
                {'  '}<span className={styles.termDim}>▸ Modules 20 • built-in • read-only</span>{'\n\n'}
                <span className={styles.termOk}>✓ Unity 6000.0</span>{' '}
                <span className={styles.termAccent}>▶ Play  ⏸</span> · Console · 24 Tests Passed · 4 Asset Usages
              </code>
            </pre>
          </div>
        </div>
      </div>
    </header>
  );
}

type FeatureItem = {
  badge: string;
  title: string;
  description: string;
  vscodeGuideUrl: string;
  zedGuideUrl: string;
};

const FEATURES: FeatureItem[] = [
  {
    badge: 'UPM & Unity Explorer',
    title: 'Complete Package Vision & .meta Protection',
    description:
      'Browse every local, embedded, registry, Git, transitive, and built-in package via the UPM / Unity Explorer tree in VSIX editors or the multi-root UPM Packages worktree hub in Zed—paired with automatic companion .meta rename syncing.',
    vscodeGuideUrl: '/docs/guides/vscode/upm-and-unity-explorer',
    zedGuideUrl: '/docs/guides/zed/upm-and-unity-explorer',
  },
  {
    badge: 'Scaffolding & .asmdef',
    title: 'Assemblies, Templates, Snippets & GUID Intelligence',
    description:
      'Scaffold Runtime, Editor, and Test .asmdefs, UPM packages, and C#/Shader/UI templates or Zed snippets—paired with pre-wired JSON schemas, inline GUID inlay hints, assembly hover cards, Name/GUID converters, and 7-rule diagnostics.',
    vscodeGuideUrl: '/docs/guides/vscode/scaffolding-and-templates',
    zedGuideUrl: '/docs/guides/zed/scaffolding-and-templates',
  },
  {
    badge: 'Live Unity Bridge',
    title: 'Auto-Refresh, Play Mode, Console & Test Runner',
    description:
      'Eliminate Cmd+Tab: background AssetDatabase.Refresh() and .csproj updates run automatically, with Play/Pause/Step controls, clickable Unity Console stack traces, and EditMode & PlayMode NUnit test execution in VSIX editors and Zed.',
    vscodeGuideUrl: '/docs/guides/vscode/live-bridge-console-and-tests',
    zedGuideUrl: '/docs/guides/zed/live-bridge-console-and-tests',
  },
  {
    badge: 'YAML & C# Intelligence',
    title: 'Scene/Prefab Usages, Safe Renames & Unity-Faithful Roslyn',
    description:
      'Worker-thread YAML indexing surfaces Scene, Prefab, and UnityEvent usages (click to highlight GameObjects in Unity), safe [FormerlySerializedAs] field renames, Unity event generators, TagManager magic-string completions, and Microsoft.Unity.Analyzers.',
    vscodeGuideUrl: '/docs/guides/vscode/yaml-usages-and-csharp-intelligence',
    zedGuideUrl: '/docs/guides/zed/yaml-usages-and-csharp-intelligence',
  },
  {
    badge: 'Safe Customization & OpenUPM',
    title: 'Read-Only Protection, Live Registry Search & Samples~',
    description:
      'Search Unity Registry & OpenUPM live with automatic scopedRegistries wiring, lock cached packages via files.readonlyInclude and Zed read_only_files, Embed or Un-Embed copies, or import Samples~ directly into Assets/Samples/.',
    vscodeGuideUrl: '/docs/guides/vscode/package-lifecycle-and-samples',
    zedGuideUrl: '/docs/guides/zed/package-lifecycle-and-samples',
  },
  {
    badge: 'AI Agents, Style Guides & MCP',
    title: 'Zero-Config MCP Server, MonocleStyle~ Packs & Rigor',
    description:
      'Syncs a zero-dependency monocle-unity MCP server (14 tools for VSIX editors & Zed Agent Panel), UPM MonocleStyle~ style packs & multi-agent rule fan-out (AGENTS.md, CLAUDE.md, .mdc), .monocle/topology.json Rigor verification, and harvested UPM Skills~.',
    vscodeGuideUrl: '/docs/guides/vscode/style-guides-and-verification',
    zedGuideUrl: '/docs/guides/zed/style-guides-and-verification',
  },
];

function FeaturesSection(): React.ReactElement {
  return (
    <section className={styles.featuresSection}>
      <div className="container">
        <div className={styles.sectionHeader}>
          <Heading as="h2" className={styles.sectionTitle}>
            Built for modular Unity teams—whatever code editor you run
          </Heading>
          <p className={styles.sectionSubtitle}>
            First-class documentation and workflows across VS Code &amp; VSIX editors, Zed, and custom IDE plugins.
          </p>
        </div>
        <div className={styles.featureGrid}>
          {FEATURES.map((item) => (
            <div key={item.title} className={styles.featureCard}>
              <span className={styles.featureBadge}>{item.badge}</span>
              <Heading as="h3" className={styles.featureTitle}>
                {item.title}
              </Heading>
              <p className={styles.featureDesc}>{item.description}</p>
              <div className={styles.featureLinksRow}>
                <Link className={styles.featureLink} to={item.vscodeGuideUrl}>
                  VS Code &amp; VSIX Guide →
                </Link>
                <span className={styles.featureLinkDivider} aria-hidden="true">
                  ·
                </span>
                <Link className={styles.featureLink} to={item.zedGuideUrl}>
                  Zed Guide →
                </Link>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

const QUICK_INSTALL_SNIPPET = `# 1. Install the Unity package via OpenUPM (or UPM Git URL):
openupm add com.moritzwundke.monocle
#    or in Packages/manifest.json:
#    "com.moritzwundke.monocle": "https://github.com/moritz-wundke/monocle.git#v0.8.0"

# 2. In Unity Editor, install the companion IDE extension in one click:
#    Assets > Monocle > Install or Update IDE Extension

# 3. Reload your editor (VS Code, RSCode, Antigravity, GrokCode, Cursor,
#    Windsurf, VSCodium) — or select Zed in Unity External Tools for
#    automatic .zed/ Roslyn, MCP & multi-root worktree sync!`;

function QuickInstallSection(): React.ReactElement {
  return (
    <section className={styles.quickSection}>
      <div className="container">
        <div className={styles.quickCard}>
          <div className={styles.quickCopy}>
            <Heading as="h2" className={styles.quickTitle}>
              Ready in under two minutes
            </Heading>
            <p className={styles.quickDesc}>
              Install the Unity package via OpenUPM or Git, trigger the built-in VSIX installer from Unity&apos;s{' '}
              <code>Assets &gt; Monocle</code> menu, and get instant visibility in your configured External Script Editor and any VSIX-compatible IDE.
            </p>
            <div className={styles.quickActions}>
              <Link className="button button--primary button--lg" to="/docs/installation">
                Installation Guide →
              </Link>
              <Link
                className="button button--outline button--secondary button--lg"
                to="/docs/api-reference">
                Config &amp; Commands
              </Link>
            </div>
          </div>
          <div className={styles.quickCode}>
            <CodeBlock language="bash">{QUICK_INSTALL_SNIPPET}</CodeBlock>
          </div>
        </div>
      </div>
    </section>
  );
}

export default function Home(): React.ReactElement {
  const {siteConfig} = useDocusaurusContext();
  return (
    <Layout
      title="Super-Powered Unity Integration for Modern Code Editors"
      description={siteConfig.tagline}>
      <HeroSection />
      <main>
        <FeaturesSection />
        <QuickInstallSection />
      </main>
    </Layout>
  );
}
