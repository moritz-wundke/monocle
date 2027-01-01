'use strict';

const fs = require('fs');
const path = require('path');
const {
  MONOCLE_CONFIG_REL_PATH,
  readJsonSafe,
  normalizeFsPath,
  toPathKey,
  pathsEqual,
  isPathInside,
  loadMonocleConfig,
  loadUpmIndex
} = require('../upmIndexLoader');
const { AsmdefIndex } = require('../asmdef/asmdefIndex');
const { readProjectUnityVersion } = require('../agent/unityCliIntegration');
const {
  normalizeWorktreesConfig,
  inspectGitWorktreeState,
  classifyManifestFileDependencies
} = require('../worktree/worktreeUtils');
const {
  DEFAULT_CURSOR_GLOBS,
  normalizeStyleGuideConfig,
  buildPresetEditorConfigSections,
  compileGlobalAnalyzerConfig,
  buildCanonicalAgentRulesBody,
  buildCursorMdcContent,
  buildWindsurfRulesContent,
  buildExternalPackageAgentRulesBody,
  upsertHtmlCommentManagedBlock,
  removeHtmlCommentManagedBlock,
  upsertClaudeMdShim,
  upsertEditorConfigManagedBlock,
  upsertGitIgnoreAdapterBlock
} = require('./stylePresets');

const GLOBAL_ANALYZER_CONFIG_REL_PATH = 'Library/Monocle/Style/Monocle.globalconfig';
const BUNDLED_UNITY_ANALYZER_REL_PATH =
  'Library/Monocle/Analyzers/Microsoft.Unity.Analyzers.dll';
const PROJECT_OVERRIDE_EDITORCONFIG_REL_PATH =
  'ProjectSettings/MonocleStyle.editorconfig';
const PROJECT_OVERRIDE_MARKDOWN_REL_PATH =
  'ProjectSettings/MonocleStyle.override.md';

const RIGOR_RULE_EXTENSIONS = new Set([
  '.wasm',
  '.toml',
  '.json',
  '.yaml',
  '.yml',
  '.scm'
]);

function writeTextIfChanged(filePath, content) {
  if (fs.existsSync(filePath)) {
    try {
      if (fs.readFileSync(filePath, 'utf8') === content) return false;
    } catch {
      // Proceed to overwrite
    }
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
  return true;
}

function toPosixRelative(fromDir, targetPath) {
  const rel = path.relative(fromDir, targetPath).replace(/\\/g, '/');
  return rel || '.';
}

/**
 * Strip preamble `root = true` from an embedded/style-pack `.editorconfig` fragment so it can be
 * safely concatenated below top-level `[sections]` without invalid section keys.
 * @param {string} rawText
 * @returns {string}
 */
function stripEditorConfigRootPreamble(rawText) {
  if (!rawText) return '';
  const lines = String(rawText).replace(/\r\n/g, '\n').split('\n');
  const filtered = [];
  let seenSection = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!seenSection && trimmed.startsWith('[') && trimmed.endsWith(']')) {
      seenSection = true;
    }
    if (!seenSection && /^\s*root\s*=\s*(?:true|false)\s*$/i.test(trimmed)) {
      continue;
    }
    filtered.push(line);
  }
  return filtered.join('\n').trim();
}

/**
 * Discover all `MonocleStyle~/monocle.style.json` Style Packs shipped inside installed UPM packages.
 *
 * @param {string} projectRoot
 * @param {any[]} packages
 * @param {any} styleConfig
 * @returns {Array<{
 *   id: string,
 *   packageName: string,
 *   packageVersion: string,
 *   displayName: string,
 *   priority: number,
 *   basePreset: string,
 *   styleDir: string,
 *   manifestPath: string,
 *   editorConfigPath: string | null,
 *   editorConfigContent: string,
 *   analyzerPaths: string[],
 *   agentRulesPath: string | null,
 *   agentRulesMarkdown: string,
 *   cursorGlobs: string[],
 *   rigorRulePacks: string[],
 *   rigorConfigPath: string | null
 * }>}
 */
function discoverUpmStylePacks(projectRoot, packages, styleConfig) {
  if (!styleConfig || !styleConfig.discoverFromUpmPackages) {
    return [];
  }

  const candidatePackages = Array.isArray(packages) ? [...packages] : [];
  const seenPkgNames = new Set(candidatePackages.map((p) => p && p.name).filter(Boolean));

  // Also check direct embedded folders in Packages/* if upmIndex hasn't been regenerated yet
  const packagesDir = path.join(projectRoot, 'Packages');
  if (fs.existsSync(packagesDir)) {
    try {
      for (const entry of fs.readdirSync(packagesDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const pkgDir = normalizeFsPath(path.join(packagesDir, entry.name));
        const pkgJson = readJsonSafe(path.join(pkgDir, 'package.json'));
        const pkgName = (pkgJson && pkgJson.name) || entry.name;
        if (!seenPkgNames.has(pkgName)) {
          seenPkgNames.add(pkgName);
          candidatePackages.push({
            name: pkgName,
            displayName: (pkgJson && pkgJson.displayName) || pkgName,
            version: (pkgJson && pkgJson.version) || '',
            resolvedPath: pkgDir,
            isModule: false
          });
        }
      }
    } catch {
      // Ignore unreadable directory
    }
  }

  const explicitFilter = Array.isArray(styleConfig.stylePacks)
    ? styleConfig.stylePacks
    : [];
  const explicitIndexById = new Map();
  explicitFilter.forEach((id, idx) => {
    explicitIndexById.set(id.toLowerCase(), idx);
  });

  const discovered = [];
  const seenPackDirs = new Set();

  for (const pkg of candidatePackages) {
    if (!pkg || !pkg.resolvedPath || pkg.isModule) continue;
    if (String(pkg.name || '').toLowerCase().startsWith('com.unity.modules.')) continue;
    if (!fs.existsSync(pkg.resolvedPath)) continue;

    let styleDir = null;
    for (const candidateRel of ['MonocleStyle~', 'monoclestyle~', '.monocle-style']) {
      const candidateDir = path.join(pkg.resolvedPath, candidateRel);
      if (
        fs.existsSync(candidateDir) &&
        fs.existsSync(path.join(candidateDir, 'monocle.style.json'))
      ) {
        styleDir = normalizeFsPath(candidateDir);
        break;
      }
    }

    if (!styleDir && fs.existsSync(path.join(pkg.resolvedPath, 'monocle.style.json'))) {
      styleDir = normalizeFsPath(pkg.resolvedPath);
    }
    if (!styleDir) continue;

    const dirKey = toPathKey(styleDir);
    if (seenPackDirs.has(dirKey)) continue;
    seenPackDirs.add(dirKey);

    const manifestPath = path.join(styleDir, 'monocle.style.json');
    const manifest = readJsonSafe(manifestPath);
    if (!manifest || typeof manifest !== 'object') continue;

    const packId =
      typeof manifest.id === 'string' && manifest.id.trim()
        ? manifest.id.trim()
        : pkg.name;

    if (
      explicitFilter.length > 0 &&
      !explicitIndexById.has(packId.toLowerCase()) &&
      !explicitIndexById.has(String(pkg.name || '').toLowerCase())
    ) {
      continue;
    }

    const priority =
      typeof manifest.priority === 'number' && Number.isFinite(manifest.priority)
        ? Math.trunc(manifest.priority)
        : 100;

    const basePreset =
      typeof manifest.basePreset === 'string' ? manifest.basePreset.trim().toLowerCase() : 'inherit';

    const csharp = manifest.csharp && typeof manifest.csharp === 'object' ? manifest.csharp : {};
    let editorConfigPath = null;
    let editorConfigContent = '';
    if (typeof csharp.editorConfig === 'string' && csharp.editorConfig.trim()) {
      const candidateEc = normalizeFsPath(path.join(styleDir, csharp.editorConfig.trim()));
      if (isPathInside(candidateEc, styleDir) && fs.existsSync(candidateEc)) {
        editorConfigPath = candidateEc;
        editorConfigContent = stripEditorConfigRootPreamble(
          fs.readFileSync(candidateEc, 'utf8')
        );
      }
    }

    const analyzerPaths = [];
    if (Array.isArray(csharp.analyzers)) {
      for (const relDll of csharp.analyzers) {
        if (typeof relDll !== 'string' || !relDll.trim()) continue;
        const fullDll = normalizeFsPath(path.join(styleDir, relDll.trim()));
        if (
          isPathInside(fullDll, styleDir) &&
          fullDll.toLowerCase().endsWith('.dll') &&
          fs.existsSync(fullDll)
        ) {
          analyzerPaths.push(fullDll);
        }
      }
    } else {
      const defaultAnalyzersDir = path.join(styleDir, 'Analyzers');
      if (fs.existsSync(defaultAnalyzersDir)) {
        try {
          for (const entry of fs.readdirSync(defaultAnalyzersDir, { withFileTypes: true })) {
            if (entry.isFile() && entry.name.toLowerCase().endsWith('.dll')) {
              analyzerPaths.push(normalizeFsPath(path.join(defaultAnalyzersDir, entry.name)));
            }
          }
        } catch {
          // Ignore
        }
      }
    }

    const agentInstructions =
      manifest.agentInstructions && typeof manifest.agentInstructions === 'object'
        ? manifest.agentInstructions
        : {};
    let agentRulesPath = null;
    let agentRulesMarkdown = '';
    if (typeof agentInstructions.root === 'string' && agentInstructions.root.trim()) {
      const candidateMd = normalizeFsPath(
        path.join(styleDir, agentInstructions.root.trim())
      );
      if (isPathInside(candidateMd, styleDir) && fs.existsSync(candidateMd)) {
        agentRulesPath = candidateMd;
        agentRulesMarkdown = fs.readFileSync(candidateMd, 'utf8').trim();
      }
    }

    const cursorGlobs = Array.isArray(agentInstructions.cursorGlobs)
      ? agentInstructions.cursorGlobs
          .filter((g) => typeof g === 'string' && g.trim())
          .map((g) => g.trim())
      : [];

    const rigor = manifest.rigor && typeof manifest.rigor === 'object' ? manifest.rigor : {};
    const rigorRulePacks = [];
    const seenRigorPaths = new Set();

    const addRigorFile = (candidateFile) => {
      const norm = normalizeFsPath(candidateFile);
      if (!isPathInside(norm, styleDir) || !fs.existsSync(norm)) return;
      const ext = path.extname(norm).toLowerCase();
      if (!RIGOR_RULE_EXTENSIONS.has(ext)) return;
      const key = toPathKey(norm);
      if (!seenRigorPaths.has(key)) {
        seenRigorPaths.add(key);
        rigorRulePacks.push(norm);
      }
    };

    if (Array.isArray(rigor.rulePacks)) {
      for (const relPack of rigor.rulePacks) {
        if (typeof relPack === 'string' && relPack.trim()) {
          addRigorFile(path.join(styleDir, relPack.trim()));
        }
      }
    }

    if (typeof rigor.rulesDir === 'string' && rigor.rulesDir.trim()) {
      const rulesDirFull = normalizeFsPath(path.join(styleDir, rigor.rulesDir.trim()));
      if (isPathInside(rulesDirFull, styleDir) && fs.existsSync(rulesDirFull)) {
        try {
          const entries = fs
            .readdirSync(rulesDirFull, { withFileTypes: true })
            .sort((a, b) => a.name.localeCompare(b.name));
          for (const entry of entries) {
            if (entry.isFile()) {
              addRigorFile(path.join(rulesDirFull, entry.name));
            }
          }
        } catch {
          // Ignore unreadable directory
        }
      }
    }

    let rigorConfigPath = null;
    if (typeof rigor.config === 'string' && rigor.config.trim()) {
      const candidateCfg = normalizeFsPath(path.join(styleDir, rigor.config.trim()));
      if (isPathInside(candidateCfg, styleDir) && fs.existsSync(candidateCfg)) {
        rigorConfigPath = candidateCfg;
      }
    }

    discovered.push({
      id: packId,
      packageName: pkg.name || packId,
      packageVersion: pkg.version || '',
      displayName:
        (typeof manifest.displayName === 'string' && manifest.displayName.trim()) ||
        pkg.displayName ||
        packId,
      priority,
      basePreset,
      styleDir,
      manifestPath: normalizeFsPath(manifestPath),
      editorConfigPath,
      editorConfigContent,
      analyzerPaths,
      agentRulesPath,
      agentRulesMarkdown,
      cursorGlobs,
      rigorRulePacks,
      rigorConfigPath
    });
  }

  // Sort ascending by priority so higher-priority Style Packs appear later and override earlier ones
  discovered.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    const idxA = explicitIndexById.has(a.id.toLowerCase())
      ? explicitIndexById.get(a.id.toLowerCase())
      : Number.MAX_SAFE_INTEGER;
    const idxB = explicitIndexById.has(b.id.toLowerCase())
      ? explicitIndexById.get(b.id.toLowerCase())
      : Number.MAX_SAFE_INTEGER;
    if (idxA !== idxB) return idxA - idxB;
    return a.id.localeCompare(b.id);
  });

  return discovered;
}

/**
 * Determine which agent adapters should be projected on disk given `agents` config and workspace state.
 *
 * @param {string} projectRoot
 * @param {any} agentsConfig
 * @param {{ appName?: string, forceAllTargets?: boolean }} [opts]
 * @returns {Set<string>}
 */
function resolveActiveAgentTargets(projectRoot, agentsConfig, opts = {}) {
  if (!agentsConfig || agentsConfig.mode === 'off') {
    return new Set();
  }

  const configuredTargets = new Set(
    Array.isArray(agentsConfig.targets) ? agentsConfig.targets : []
  );

  if (opts.forceAllTargets || agentsConfig.mode === 'all') {
    return new Set([
      'agents-md',
      'claude',
      'cursor',
      'windsurf',
      'copilot',
      'antigravity'
    ]);
  }

  if (agentsConfig.mode === 'explicit') {
    return configuredTargets;
  }

  // Default: 'detected'
  const appLower = String(opts.appName || '').toLowerCase();
  const active = new Set();

  if (configuredTargets.has('agents-md')) active.add('agents-md');
  if (configuredTargets.has('claude')) active.add('claude');
  if (
    configuredTargets.has('antigravity') &&
    (fs.existsSync(path.join(projectRoot, '.agents')) || appLower.includes('antigravity'))
  ) {
    active.add('antigravity');
  }
  if (
    configuredTargets.has('cursor') &&
    (fs.existsSync(path.join(projectRoot, '.cursor')) || appLower.includes('cursor'))
  ) {
    active.add('cursor');
  }
  if (
    configuredTargets.has('windsurf') &&
    (fs.existsSync(path.join(projectRoot, '.windsurf')) || appLower.includes('windsurf'))
  ) {
    active.add('windsurf');
  }
  if (
    configuredTargets.has('copilot') &&
    (fs.existsSync(path.join(projectRoot, '.github', 'copilot-instructions.md')) ||
      fs.existsSync(path.join(projectRoot, '.vscode')) ||
      appLower.includes('visual studio code') ||
      appLower.includes('vscode'))
  ) {
    active.add('copilot');
  }

  return active;
}

/**
 * Resolve the complete 4-layer style guide state for a Unity project without mutating disk.
 *
 * @param {string} projectRoot
 * @param {{
 *   upmIndex?: any,
 *   asmdefIndex?: AsmdefIndex,
 *   monocleConfig?: any,
 *   forceActive?: boolean
 * }} [options]
 */
function resolveEffectiveStyleGuide(projectRoot, options = {}) {
  const normRoot = normalizeFsPath(projectRoot);
  const rawConfig =
    options.monocleConfig !== undefined
      ? options.monocleConfig || {}
      : loadMonocleConfig(normRoot) || {};
  const styleConfig = normalizeStyleGuideConfig(rawConfig);

  const upm = options.upmIndex || loadUpmIndex(normRoot);
  const packages = Array.isArray(upm.packages) ? upm.packages : [];

  let asmIdx = options.asmdefIndex;
  if (!asmIdx) {
    asmIdx = new AsmdefIndex();
    asmIdx.rebuild(normRoot, upm);
  } else if (!asmIdx.getProjectRoot() || !pathsEqual(asmIdx.getProjectRoot(), normRoot)) {
    asmIdx.rebuild(normRoot, upm);
  }

  const stylePacks = discoverUpmStylePacks(normRoot, packages, styleConfig);
  const autoActivatedByPack =
    !styleConfig.enabled &&
    styleConfig.autoActivateOnStylePack &&
    styleConfig.discoverFromUpmPackages &&
    stylePacks.length > 0;

  const isActive = Boolean(options.forceActive || styleConfig.enabled || autoActivatedByPack);
  const activationReason = styleConfig.enabled
    ? 'monocle-config'
    : autoActivatedByPack
      ? 'upm-style-pack'
      : options.forceActive
        ? 'forced'
        : 'disabled';

  // Layer 1: Built-in Preset (allow highest-priority Style Pack to suggest basePreset if user didn't explicitly set one)
  const rawHasExplicitPreset =
    rawConfig.styleGuide &&
    typeof rawConfig.styleGuide.preset === 'string' &&
    rawConfig.styleGuide.preset.trim().length > 0;
  let effectivePreset = styleConfig.preset;
  if (!rawHasExplicitPreset && stylePacks.length > 0) {
    for (let i = stylePacks.length - 1; i >= 0; i--) {
      const bp = stylePacks[i].basePreset;
      if (bp && bp !== 'inherit' && ['unity-modern', 'minimal', 'none'].includes(bp)) {
        effectivePreset = bp;
        break;
      }
    }
  }

  // Layer 1..3 EditorConfig compilation
  const editorConfigFragments = [];
  const presetEc = buildPresetEditorConfigSections(
    effectivePreset,
    styleConfig.scope.excludedPaths
  );
  if (presetEc) {
    editorConfigFragments.push(presetEc);
  }
  for (const pack of stylePacks) {
    if (pack.editorConfigContent) {
      editorConfigFragments.push(
        `# --- UPM Style Pack: ${pack.id} (priority ${pack.priority}) ---\n${pack.editorConfigContent}`
      );
    }
  }
  const projectOverrideEcPath = path.join(normRoot, PROJECT_OVERRIDE_EDITORCONFIG_REL_PATH);
  if (fs.existsSync(projectOverrideEcPath)) {
    const localEc = stripEditorConfigRootPreamble(
      fs.readFileSync(projectOverrideEcPath, 'utf8')
    );
    if (localEc) {
      editorConfigFragments.push(
        `# --- Project Override (${PROJECT_OVERRIDE_EDITORCONFIG_REL_PATH}) ---\n${localEc}`
      );
    }
  }
  const resolvedEditorConfigSections = editorConfigFragments.join('\n\n').trim();
  const globalAnalyzerConfigText = compileGlobalAnalyzerConfig(resolvedEditorConfigSections);

  // Layer 1..3 Agent Instructions compilation
  const projectOverrideMdPath = path.join(normRoot, PROJECT_OVERRIDE_MARKDOWN_REL_PATH);
  const projectOverrideMarkdown = fs.existsSync(projectOverrideMdPath)
    ? fs.readFileSync(projectOverrideMdPath, 'utf8').trim()
    : '';

  const canonicalAgentRulesBody = buildCanonicalAgentRulesBody({
    preset: effectivePreset,
    runOnPreCheck: styleConfig.verifier.runOnPreCheck,
    stylePackRules: stylePacks
      .filter((p) => Boolean(p.agentRulesMarkdown))
      .map((p) => ({ id: p.id, markdown: p.agentRulesMarkdown })),
    projectOverrideMarkdown
  });

  // Cursor globs (merge custom pack globs if provided, else default)
  let cursorGlobs = [...DEFAULT_CURSOR_GLOBS];
  const packGlobs = stylePacks.flatMap((p) => p.cursorGlobs || []);
  if (packGlobs.length > 0) {
    cursorGlobs = Array.from(new Set([...DEFAULT_CURSOR_GLOBS, ...packGlobs]));
  }

  // Analyzer DLLs (bundled Microsoft.Unity.Analyzers + Style Pack analyzers, deduplicated by filename)
  const analyzerByFileName = new Map();
  const bundledAnalyzerFull = normalizeFsPath(
    path.join(normRoot, BUNDLED_UNITY_ANALYZER_REL_PATH)
  );
  if (styleConfig.roslyn.bundleUnityAnalyzers && fs.existsSync(bundledAnalyzerFull)) {
    analyzerByFileName.set(
      path.basename(bundledAnalyzerFull).toLowerCase(),
      bundledAnalyzerFull
    );
  }
  for (const pack of stylePacks) {
    for (const dllPath of pack.analyzerPaths) {
      // Higher-priority pack overrides earlier analyzer DLL with same filename
      analyzerByFileName.set(path.basename(dllPath).toLowerCase(), dllPath);
    }
  }
  const analyzerPaths = Array.from(analyzerByFileName.values());

  // Rigor rule packs in priority order
  const rigorRulePacks = [];
  const seenRigorKeys = new Set();
  for (const pack of stylePacks) {
    for (const rp of pack.rigorRulePacks) {
      const k = toPathKey(rp);
      if (!seenRigorKeys.has(k)) {
        seenRigorKeys.add(k);
        rigorRulePacks.push(rp);
      }
    }
  }

  const resolved = {
    projectRoot: normRoot,
    isActive,
    activationReason,
    styleConfig,
    rawMonocleConfig: rawConfig,
    worktreeOverride: options.worktreeOverride || null,
    effectivePreset,
    stylePacks,
    resolvedEditorConfigSections,
    globalAnalyzerConfigText,
    canonicalAgentRulesBody,
    cursorGlobs,
    analyzerPaths,
    rigorRulePacks,
    upmIndex: upm,
    asmdefIndex: asmIdx
  };

  resolved.topology = buildTopologyManifest(normRoot, upm, asmIdx, resolved);
  return resolved;
}

/**
 * Build the Seam 1 `.monocle/topology.json` machine-readable Unity topology snapshot for Rigor & offline verifiers.
 *
 * @param {string} projectRoot
 * @param {any} upmIndex
 * @param {AsmdefIndex} asmdefIndex
 * @param {any} resolvedStyle
 */
function buildTopologyManifest(projectRoot, upmIndex, asmdefIndex, resolvedStyle) {
  const normRoot = normalizeFsPath(projectRoot);
  const styleConfig = resolvedStyle.styleConfig;
  const unityVersion =
    (upmIndex && upmIndex.unityVersion) || readProjectUnityVersion(normRoot) || '';
  const projectName = (upmIndex && upmIndex.projectName) || path.basename(normRoot);
  const solutionFile = (upmIndex && upmIndex.solutionFile) || `${projectName}.sln`;

  const wtConfig = normalizeWorktreesConfig(resolvedStyle.rawMonocleConfig || {});
  const wtState =
    (resolvedStyle.worktreeOverride && resolvedStyle.worktreeOverride.wtState) ||
    inspectGitWorktreeState(normRoot, { runGitCli: false, inferFromClonedMetadata: false });
  const wtClassification =
    (resolvedStyle.worktreeOverride && resolvedStyle.worktreeOverride.classification) ||
    classifyManifestFileDependencies(normRoot, {
      mainWorktreePath: wtState.mainWorktreePath,
      isLinkedWorktree: wtState.isLinkedWorktree,
      sharedLocalPackagesPolicy: wtConfig.sharedLocalPackagesPolicy,
      branch: wtState.branch
    });

  const lockedSharedPkgNames = new Set(
    wtClassification.externalShared
      .filter((item) => item.isReadOnly)
      .map((item) => item.packageName)
  );

  const editableRoots = [];
  if (styleConfig.scope.applyToAssets) {
    editableRoots.push({
      id: 'project.assets',
      path: 'Assets',
      source: 'Assets',
      isExternalToProjectRoot: false,
      requiresMeta: true
    });
  }

  const packages = Array.isArray(upmIndex && upmIndex.packages) ? upmIndex.packages : [];
  if (styleConfig.scope.applyToEditablePackages) {
    for (const pkg of packages) {
      if (!pkg || pkg.isReadOnly || pkg.isModule || !pkg.resolvedPath) continue;
      if (lockedSharedPkgNames.has(pkg.name)) continue;
      const resolvedPkgPath = normalizeFsPath(pkg.resolvedPath);
      const isExternal = !isPathInside(resolvedPkgPath, normRoot);
      editableRoots.push({
        id: pkg.name,
        path: toPosixRelative(normRoot, resolvedPkgPath),
        source: pkg.source || 'Local',
        isExternalToProjectRoot: isExternal,
        requiresMeta: true
      });
    }
  }

  const readOnlyRoots = [
    { path: 'Library/PackageCache', reason: 'upm-cache' },
    { path: 'ProjectSettings/Packages', reason: 'unity-package-settings' }
  ];
  if (upmIndex && upmIndex.editorBuiltInPackagesPath) {
    readOnlyRoots.push({
      path: toPosixRelative(normRoot, upmIndex.editorBuiltInPackagesPath),
      reason: 'unity-builtin-packages'
    });
  }
  for (const sharedPkg of wtClassification.externalShared) {
    if (!sharedPkg.isReadOnly) continue;
    readOnlyRoots.push({
      path: sharedPkg.relativePath,
      packageName: sharedPkg.packageName,
      reason: 'shared-worktree-package',
      sharedAcrossWorktrees: true
    });
  }

  const worktreeBlock = {
    isLinkedWorktree: Boolean(wtState.isLinkedWorktree),
    projectRootHash: wtState.projectRootHash,
    mainWorktreePath: wtState.mainWorktreePath,
    branch: wtState.branch || null,
    sharedLocalPackagesPolicy: wtClassification.policy,
    brokenFileDependencies: wtClassification.brokenDepth.map((b) => ({
      packageName: b.packageName,
      spec: b.spec,
      attemptedPath: b.attemptedPath,
      mainResolvedPath: b.mainResolvedPath,
      recommendedSiblingPath: b.recommendedSiblingPath,
      message: b.message
    }))
  };

  const allAssemblies = asmdefIndex ? asmdefIndex.getAllAssemblies() : [];
  const writableAssemblies = allAssemblies.filter((a) => !a.isReadOnly);

  const serializedAssemblies = writableAssemblies.map((asm) => {
    const resolvedRefs = [];
    for (const rawRef of asm.references || []) {
      const refInfo = asmdefIndex.resolveReference(rawRef);
      resolvedRefs.push(refInfo.name || rawRef);
    }

    const isEditorOnly = asm.kind === 'editor' || asm.kind === 'test-editmode';
    const isTestAssembly = asm.kind === 'test-editmode' || asm.kind === 'test-playmode';

    return {
      name: asm.name,
      guid: asm.guid || null,
      asmdefPath: toPosixRelative(normRoot, asm.fsPath),
      asmdefDir: toPosixRelative(normRoot, asm.dirPath),
      packageId: asm.packageName || null,
      rootNamespace: asm.rootNamespace || '',
      kind: asm.kind,
      isEditorOnly,
      isTestAssembly,
      noEngineReferences: Boolean(asm.noEngineReferences),
      includePlatforms: asm.includePlatforms || [],
      excludePlatforms: asm.excludePlatforms || [],
      defineConstraints: asm.defineConstraints || [],
      references: resolvedRefs
    };
  });

  return {
    schemaVersion: 1,
    unityVersion,
    projectName,
    projectRoot: '.',
    solutionFile,
    worktree: worktreeBlock,
    editableRoots,
    readOnlyRoots,
    assemblies: serializedAssemblies,
    styleGuide: {
      active: resolvedStyle.isActive,
      activationReason: resolvedStyle.activationReason,
      preset: resolvedStyle.effectivePreset,
      editorConfigPath: '.editorconfig',
      globalConfigPath: styleConfig.roslyn.syncUnityEditorCompilerConfig
        ? GLOBAL_ANALYZER_CONFIG_REL_PATH
        : null,
      excludedPaths: styleConfig.scope.excludedPaths,
      analyzers: resolvedStyle.analyzerPaths.map((p) => toPosixRelative(normRoot, p)),
      stylePacks: resolvedStyle.stylePacks.map((p) => ({
        id: p.id,
        packageName: p.packageName,
        packageVersion: p.packageVersion,
        priority: p.priority,
        styleDir: toPosixRelative(normRoot, p.styleDir)
      }))
    },
    rigorRulePacks: resolvedStyle.rigorRulePacks.map((rp) => toPosixRelative(normRoot, rp))
  };
}

/**
 * Update `ProjectSettings/Monocle.json` with partial `styleGuide` overrides while preserving all other fields.
 *
 * @param {string} projectRoot
 * @param {any} styleGuidePatch
 */
function updateMonocleStyleConfigOnDisk(projectRoot, styleGuidePatch) {
  const normRoot = normalizeFsPath(projectRoot);
  const configPath = path.join(normRoot, MONOCLE_CONFIG_REL_PATH);
  const existing = readJsonSafe(configPath) || {
    autoSyncOnSlnGeneration: true,
    includeEmbeddedPackages: true,
    includeReadOnlyPackages: true,
    includeTransitivePackages: true,
    includeUnityModules: false,
    registerGitRepositories: true,
    registerGitRepositoriesWithoutRemotes: false,
    enforceReadOnlyPackages: true,
    injectUnityAttachLaunchConfig: true,
    enableLiveBridge: true,
    enableUnityRoslynAnalyzers: true,
    enableAgentIntegration: true,
    autoConfigureMcp: true,
    harvestPackageSkills: true,
    autoConfigureUnityCli: true,
    excludedPackages: ['com.moritzwundke.monocle']
  };

  const mergedStyle = normalizeStyleGuideConfig({
    ...existing,
    styleGuide: {
      ...(existing.styleGuide || {}),
      ...(styleGuidePatch || {}),
      scope: {
        ...((existing.styleGuide && existing.styleGuide.scope) || {}),
        ...((styleGuidePatch && styleGuidePatch.scope) || {})
      },
      roslyn: {
        ...((existing.styleGuide && existing.styleGuide.roslyn) || {}),
        ...((styleGuidePatch && styleGuidePatch.roslyn) || {})
      },
      agents: {
        ...((existing.styleGuide && existing.styleGuide.agents) || {}),
        ...((styleGuidePatch && styleGuidePatch.agents) || {})
      },
      verifier: {
        ...((existing.styleGuide && existing.styleGuide.verifier) || {}),
        ...((styleGuidePatch && styleGuidePatch.verifier) || {})
      }
    }
  });

  existing.styleGuide = mergedStyle;
  writeTextIfChanged(configPath, `${JSON.stringify(existing, null, 2)}\n`);
  return existing;
}

/**
 * Project `.editorconfig`, `Monocle.globalconfig`, multi-agent rule adapters (`AGENTS.md`, `CLAUDE.md`,
 * `.cursor/rules/monocle-unity-style.mdc`, `.windsurf/rules/monocle-style.md`, `.github/copilot-instructions.md`),
 * `.gitignore` adapter shims, and `.monocle/topology.json` onto disk.
 *
 * Never destroys user-authored content outside Monocle's managed comment blocks.
 *
 * @param {string} projectRoot
 * @param {{
 *   upmIndex?: any,
 *   asmdefIndex?: AsmdefIndex,
 *   appName?: string,
 *   forceActive?: boolean,
 *   forceAllTargets?: boolean,
 *   persistStylePatch?: any
 * }} [options]
 */
function syncStyleGuideOnDisk(projectRoot, options = {}) {
  const normRoot = normalizeFsPath(projectRoot);
  let monocleConfig = loadMonocleConfig(normRoot);

  if (options.persistStylePatch) {
    monocleConfig = updateMonocleStyleConfigOnDisk(normRoot, options.persistStylePatch);
  }

  const resolved = resolveEffectiveStyleGuide(normRoot, {
    upmIndex: options.upmIndex,
    asmdefIndex: options.asmdefIndex,
    monocleConfig,
    forceActive: Boolean(options.forceActive)
  });

  const { styleConfig } = resolved;
  const writtenFiles = [];
  const generatedShimRelPaths = [];

  // Always export .monocle/topology.json when styleGuide is active & exportTopologyManifest is true,
  // OR when explicitly enabled in raw Monocle.json styleGuide.verifier.exportTopologyManifest.
  const rawExplicitTopology =
    monocleConfig &&
    monocleConfig.styleGuide &&
    monocleConfig.styleGuide.verifier &&
    monocleConfig.styleGuide.verifier.exportTopologyManifest === true;

  const topologyRelPath = styleConfig.verifier.topologyPath || '.monocle/topology.json';
  const topologyFullPath = normalizeFsPath(path.join(normRoot, topologyRelPath));

  if (
    (resolved.isActive && styleConfig.verifier.exportTopologyManifest) ||
    rawExplicitTopology
  ) {
    if (isPathInside(topologyFullPath, normRoot)) {
      writeTextIfChanged(
        topologyFullPath,
        `${JSON.stringify(resolved.topology, null, 2)}\n`
      );
      writtenFiles.push(toPosixRelative(normRoot, topologyFullPath));

      const topDirSeg = topologyRelPath.split('/')[0];
      if (topDirSeg === '.monocle') {
        generatedShimRelPaths.push('.monocle/');
      } else {
        generatedShimRelPaths.push(topologyRelPath);
      }
    }
  }

  if (!resolved.isActive) {
    return {
      active: false,
      activationReason: resolved.activationReason,
      preset: resolved.effectivePreset,
      stylePackCount: resolved.stylePacks.length,
      stylePacks: resolved.stylePacks.map((p) => p.id),
      writtenFiles,
      topologyPath: fs.existsSync(topologyFullPath)
        ? toPosixRelative(normRoot, topologyFullPath)
        : null,
      analyzerPaths: resolved.analyzerPaths,
      rigorRulePacks: resolved.rigorRulePacks
    };
  }

  // 1. Root .editorconfig (non-destructive managed block)
  if (resolved.resolvedEditorConfigSections) {
    const ecPath = path.join(normRoot, '.editorconfig');
    const existingEc = fs.existsSync(ecPath) ? fs.readFileSync(ecPath, 'utf8') : null;
    const nextEc = upsertEditorConfigManagedBlock(
      existingEc,
      resolved.resolvedEditorConfigSections
    );
    writeTextIfChanged(ecPath, nextEc);
    writtenFiles.push('.editorconfig');
  }

  // 2. Unity internal compiler Monocle.globalconfig (is_global = true)
  if (styleConfig.roslyn.syncUnityEditorCompilerConfig && resolved.globalAnalyzerConfigText) {
    const globalCfgPath = path.join(normRoot, GLOBAL_ANALYZER_CONFIG_REL_PATH);
    writeTextIfChanged(globalCfgPath, resolved.globalAnalyzerConfigText);
    writtenFiles.push(GLOBAL_ANALYZER_CONFIG_REL_PATH);
  }

  // 3. Multi-agent rule fan-out
  const activeTargets = resolveActiveAgentTargets(normRoot, styleConfig.agents, {
    appName: options.appName,
    forceAllTargets: options.forceAllTargets
  });

  if (activeTargets.size > 0 && resolved.canonicalAgentRulesBody) {
    if (activeTargets.has('agents-md') || activeTargets.has('claude') || activeTargets.has('cursor')) {
      const agentsMdPath = path.join(normRoot, 'AGENTS.md');
      const existingAgents = fs.existsSync(agentsMdPath)
        ? fs.readFileSync(agentsMdPath, 'utf8')
        : null;
      const nextAgents = upsertHtmlCommentManagedBlock(
        existingAgents,
        resolved.canonicalAgentRulesBody
      );
      writeTextIfChanged(agentsMdPath, nextAgents);
      writtenFiles.push('AGENTS.md');
    }

    if (activeTargets.has('claude')) {
      const claudeMdPath = path.join(normRoot, 'CLAUDE.md');
      const existingClaude = fs.existsSync(claudeMdPath)
        ? fs.readFileSync(claudeMdPath, 'utf8')
        : null;
      const { content: nextClaude, isPureMonocleShim } = upsertClaudeMdShim(existingClaude);
      writeTextIfChanged(claudeMdPath, nextClaude);
      writtenFiles.push('CLAUDE.md');
      if (isPureMonocleShim) {
        generatedShimRelPaths.push('CLAUDE.md');
      }
    }

    if (activeTargets.has('cursor')) {
      const cursorMdcRel = '.cursor/rules/monocle-unity-style.mdc';
      const cursorMdcPath = path.join(normRoot, cursorMdcRel);
      const mdcText = buildCursorMdcContent({
        globs: resolved.cursorGlobs,
        runOnPreCheck: styleConfig.verifier.runOnPreCheck,
        stylePackIds: resolved.stylePacks.map((p) => p.id)
      });
      writeTextIfChanged(cursorMdcPath, mdcText);
      writtenFiles.push(cursorMdcRel);
      generatedShimRelPaths.push(cursorMdcRel);
    }

    if (activeTargets.has('windsurf')) {
      const windsurfRel = '.windsurf/rules/monocle-style.md';
      const windsurfPath = path.join(normRoot, windsurfRel);
      const windsurfText = buildWindsurfRulesContent(resolved.canonicalAgentRulesBody);
      writeTextIfChanged(windsurfPath, windsurfText);
      writtenFiles.push(windsurfRel);
      generatedShimRelPaths.push(windsurfRel);
    }

    if (activeTargets.has('copilot')) {
      const copilotRel = '.github/copilot-instructions.md';
      const copilotPath = path.join(normRoot, copilotRel);
      const existedBefore = fs.existsSync(copilotPath);
      const existingCopilot = existedBefore ? fs.readFileSync(copilotPath, 'utf8') : null;
      const strippedCopilot = removeHtmlCommentManagedBlock(existingCopilot);
      const isPureCopilotShim = !existedBefore || strippedCopilot.isEmpty;
      const nextCopilot = upsertHtmlCommentManagedBlock(
        existingCopilot,
        resolved.canonicalAgentRulesBody
      );
      writeTextIfChanged(copilotPath, nextCopilot);
      writtenFiles.push(copilotRel);
      if (isPureCopilotShim) {
        generatedShimRelPaths.push(copilotRel);
      }
    }

    // 4. Optional external Local (`file:`) UPM package rule linkage for packages outside projectRoot
    if (styleConfig.agents.emitPackageScopedRules && styleConfig.scope.applyToEditablePackages) {
      const packages = Array.isArray(resolved.upmIndex.packages)
        ? resolved.upmIndex.packages
        : [];
      for (const pkg of packages) {
        if (!pkg || pkg.isReadOnly || pkg.isModule || !pkg.resolvedPath) continue;
        const pkgRoot = normalizeFsPath(pkg.resolvedPath);
        if (isPathInside(pkgRoot, normRoot) || !fs.existsSync(pkgRoot)) continue;

        const pkgAgentsPath = path.join(pkgRoot, 'AGENTS.md');
        const existingPkgAgents = fs.existsSync(pkgAgentsPath)
          ? fs.readFileSync(pkgAgentsPath, 'utf8')
          : null;
        const pkgRulesBody = buildExternalPackageAgentRulesBody({
          packageName: pkg.name,
          unityProjectRootRelToPkg: toPosixRelative(pkgRoot, normRoot),
          canonicalBody: resolved.canonicalAgentRulesBody
        });
        writeTextIfChanged(
          pkgAgentsPath,
          upsertHtmlCommentManagedBlock(existingPkgAgents, pkgRulesBody)
        );
        writtenFiles.push(toPosixRelative(normRoot, pkgAgentsPath));
      }
    }
  }

  // 5. Optional .gitignore managed block for generated tool adapters & .monocle/
  const gitIgnorePath = path.join(normRoot, '.gitignore');
  if (styleConfig.agents.gitIgnoreGeneratedAdapters) {
    if (
      fs.existsSync(path.join(normRoot, '.monocle')) &&
      !generatedShimRelPaths.includes('.monocle/')
    ) {
      generatedShimRelPaths.unshift('.monocle/');
    }
    const existingGi = fs.existsSync(gitIgnorePath)
      ? fs.readFileSync(gitIgnorePath, 'utf8')
      : null;
    const nextGi = upsertGitIgnoreAdapterBlock(existingGi, generatedShimRelPaths);
    if (nextGi) {
      writeTextIfChanged(gitIgnorePath, nextGi);
      writtenFiles.push('.gitignore');
    }
  } else if (fs.existsSync(gitIgnorePath)) {
    const existingGi = fs.readFileSync(gitIgnorePath, 'utf8');
    const cleanedGi = upsertGitIgnoreAdapterBlock(existingGi, []);
    if (cleanedGi !== existingGi.replace(/\r\n/g, '\n')) {
      writeTextIfChanged(gitIgnorePath, cleanedGi);
      writtenFiles.push('.gitignore');
    }
  }

  return {
    active: true,
    activationReason: resolved.activationReason,
    preset: resolved.effectivePreset,
    stylePackCount: resolved.stylePacks.length,
    stylePacks: resolved.stylePacks.map((p) => ({
      id: p.id,
      packageName: p.packageName,
      version: p.packageVersion,
      priority: p.priority
    })),
    activeAgentTargets: Array.from(activeTargets),
    writtenFiles,
    topologyPath: fs.existsSync(topologyFullPath)
      ? toPosixRelative(normRoot, topologyFullPath)
      : null,
    analyzerPaths: resolved.analyzerPaths.map((p) => toPosixRelative(normRoot, p)),
    rigorRulePacks: resolved.rigorRulePacks.map((p) => toPosixRelative(normRoot, p))
  };
}

/**
 * Remove Monocle's managed style blocks from `.editorconfig`, `AGENTS.md`, `CLAUDE.md`,
 * `.github/copilot-instructions.md`, and `.gitignore`, delete dedicated `monocle-*` adapter files,
 * and mark `styleGuide.enabled = false` + `styleGuide.autoActivateOnStylePack = false` in `Monocle.json`.
 *
 * Never deletes user-authored prose outside Monocle's markers.
 *
 * @param {string} projectRoot
 */
function disableAndCleanStyleGuideOnDisk(projectRoot) {
  const normRoot = normalizeFsPath(projectRoot);
  updateMonocleStyleConfigOnDisk(normRoot, {
    enabled: false,
    autoActivateOnStylePack: false
  });

  const cleanedFiles = [];

  for (const relMd of ['AGENTS.md', 'CLAUDE.md', '.github/copilot-instructions.md']) {
    const full = path.join(normRoot, relMd);
    if (!fs.existsSync(full)) continue;
    const raw = fs.readFileSync(full, 'utf8');
    const stripped = removeHtmlCommentManagedBlock(raw);
    if (!stripped.hadBlock) continue;
    if (stripped.isEmpty) {
      try {
        fs.unlinkSync(full);
        cleanedFiles.push(relMd);
      } catch {
        // Ignore
      }
    } else {
      writeTextIfChanged(full, stripped.content);
      cleanedFiles.push(relMd);
    }
  }

  for (const dedicatedRel of [
    '.cursor/rules/monocle-unity-style.mdc',
    '.windsurf/rules/monocle-style.md',
    GLOBAL_ANALYZER_CONFIG_REL_PATH
  ]) {
    const full = path.join(normRoot, dedicatedRel);
    if (fs.existsSync(full)) {
      try {
        fs.unlinkSync(full);
        cleanedFiles.push(dedicatedRel);
      } catch {
        // Ignore
      }
    }
  }

  const giPath = path.join(normRoot, '.gitignore');
  if (fs.existsSync(giPath)) {
    const currentCfg = normalizeStyleGuideConfig(loadMonocleConfig(normRoot) || {});
    const preservedDotMonocle =
      currentCfg.agents.gitIgnoreGeneratedAdapters &&
      fs.existsSync(path.join(normRoot, '.monocle', 'hooks'))
        ? ['.monocle/']
        : [];
    const rawGi = fs.readFileSync(giPath, 'utf8');
    const nextGi = upsertGitIgnoreAdapterBlock(rawGi, preservedDotMonocle);
    if (nextGi !== rawGi.replace(/\r\n/g, '\n')) {
      if (nextGi.trim()) {
        writeTextIfChanged(giPath, nextGi);
      } else {
        try {
          fs.unlinkSync(giPath);
        } catch {
          // Ignore
        }
      }
      cleanedFiles.push('.gitignore');
    }
  }

  return { disabled: true, cleanedFiles };
}

/**
 * Find the nearest enclosing `.asmdef` (or `.asmref` target assembly) for a disk path.
 *
 * @param {string} targetFsPath
 * @param {AsmdefIndex} asmdefIndex
 * @param {string} projectRoot
 */
function findEnclosingAssemblyForPath(targetFsPath, asmdefIndex, projectRoot) {
  if (!targetFsPath || !asmdefIndex) return null;
  let curr = normalizeFsPath(targetFsPath);
  try {
    if (fs.existsSync(curr) && fs.statSync(curr).isFile()) {
      curr = path.dirname(curr);
    } else if (path.extname(curr)) {
      curr = path.dirname(curr);
    }
  } catch {
    curr = path.dirname(curr);
  }

  const scope = asmdefIndex.findOwningScope(curr);
  const stopDir = scope ? normalizeFsPath(scope.scopeRoot) : normalizeFsPath(projectRoot);

  while (curr) {
    const directAsm = asmdefIndex.getDirectAssemblyInDir(curr);
    if (directAsm) return directAsm;

    const directRef = asmdefIndex.getDirectAsmrefInDir(curr);
    if (directRef) {
      const resolved = asmdefIndex.resolveReference(directRef.reference);
      if (resolved && resolved.target) return resolved.target;
    }

    if (pathsEqual(curr, stopDir)) break;
    const parent = path.dirname(curr);
    if (parent === curr) break;
    if (stopDir && !isPathInside(parent, stopDir)) break;
    curr = parent;
  }

  return null;
}

/**
 * Query resolved style rules + exact assembly context (`rootNamespace`, `isEditorOnly`, read-only boundaries)
 * for MCP agents (`unity_get_style_guide`, `monocle://project/style-guide`, and `unity-style-guide` prompt).
 *
 * @param {string} projectRoot
 * @param {{
 *   filePath?: string,
 *   assemblyName?: string,
 *   upmIndex?: any,
 *   asmdefIndex?: AsmdefIndex
 * }} [query]
 */
function getStyleGuideContext(projectRoot, query = {}) {
  const normRoot = normalizeFsPath(projectRoot);
  const resolved = resolveEffectiveStyleGuide(normRoot, {
    upmIndex: query.upmIndex,
    asmdefIndex: query.asmdefIndex
  });

  let targetAssembly = null;
  let targetFsPath = null;
  let owningScope = null;
  let isReadOnlyTarget = false;

  if (query.assemblyName && typeof query.assemblyName === 'string') {
    targetAssembly = resolved.asmdefIndex.getPrimaryAssemblyByName(
      query.assemblyName.trim()
    );
  }

  if (query.filePath && typeof query.filePath === 'string' && query.filePath.trim()) {
    const rawP = query.filePath.trim();
    targetFsPath = path.isAbsolute(rawP)
      ? normalizeFsPath(rawP)
      : normalizeFsPath(path.resolve(normRoot, rawP));
    owningScope = resolved.asmdefIndex.findOwningScope(targetFsPath);
    if (!targetAssembly) {
      targetAssembly = findEnclosingAssemblyForPath(
        targetFsPath,
        resolved.asmdefIndex,
        normRoot
      );
    }

    const pkgCacheDir = normalizeFsPath(path.join(normRoot, 'Library', 'PackageCache'));
    isReadOnlyTarget =
      isPathInside(targetFsPath, pkgCacheDir) ||
      Boolean(owningScope && owningScope.pkg && owningScope.pkg.isReadOnly) ||
      Boolean(targetAssembly && targetAssembly.isReadOnly);
  } else if (targetAssembly) {
    isReadOnlyTarget = Boolean(targetAssembly.isReadOnly);
  }

  const assemblyContext = targetAssembly
    ? {
        name: targetAssembly.name,
        asmdefPath: toPosixRelative(normRoot, targetAssembly.fsPath),
        rootNamespace: targetAssembly.rootNamespace || '',
        kind: targetAssembly.kind,
        isEditorOnly:
          targetAssembly.kind === 'editor' || targetAssembly.kind === 'test-editmode',
        isTestAssembly:
          targetAssembly.kind === 'test-editmode' ||
          targetAssembly.kind === 'test-playmode',
        noEngineReferences: Boolean(targetAssembly.noEngineReferences),
        packageName: targetAssembly.packageName || null,
        isReadOnly: Boolean(targetAssembly.isReadOnly)
      }
    : targetFsPath
      ? {
          name: 'Assembly-CSharp (default — consider placing inside an .asmdef directory)',
          asmdefPath: null,
          rootNamespace: '',
          kind: 'default',
          isEditorOnly: /[\\/]Editor(?:[\\/]|$)/.test(targetFsPath),
          isTestAssembly: false,
          noEngineReferences: false,
          packageName: (owningScope && owningScope.pkg && owningScope.pkg.name) || null,
          isReadOnly: isReadOnlyTarget
        }
      : null;

  return {
    active: resolved.isActive,
    activationReason: resolved.activationReason,
    preset: resolved.effectivePreset,
    targetFile: targetFsPath ? toPosixRelative(normRoot, targetFsPath) : null,
    isReadOnlyTarget,
    assemblyContext,
    conventions: {
      privateAndSerializedFields:
        resolved.effectivePreset === 'unity-modern' ? '_camelCase' : 'per .editorconfig',
      constants: 'PascalCase',
      namespaces:
        resolved.effectivePreset === 'unity-modern'
          ? 'file-scoped (`namespace Foo.Bar;`)'
          : 'per .editorconfig',
      unityObjectNullChecks:
        'Explicit `obj == null` / `obj != null` only (never `?.`, `??`, `??=`, or `is null` on UnityEngine.Object)',
      serialization:
        '`[SerializeField] private T _field;` (never public mutable Inspector fields)',
      requireMetaPairing: true,
      verifyTool: 'unity_verify_style'
    },
    stylePacks: resolved.stylePacks.map((p) => ({
      id: p.id,
      packageName: p.packageName,
      version: p.packageVersion,
      priority: p.priority
    })),
    analyzers: resolved.analyzerPaths.map((p) => toPosixRelative(normRoot, p)),
    rigorRulePacks: resolved.rigorRulePacks.map((p) => toPosixRelative(normRoot, p)),
    canonicalRulesMarkdown: resolved.canonicalAgentRulesBody,
    editorConfigPreview: resolved.resolvedEditorConfigSections
  };
}

module.exports = {
  GLOBAL_ANALYZER_CONFIG_REL_PATH,
  BUNDLED_UNITY_ANALYZER_REL_PATH,
  PROJECT_OVERRIDE_EDITORCONFIG_REL_PATH,
  PROJECT_OVERRIDE_MARKDOWN_REL_PATH,
  stripEditorConfigRootPreamble,
  discoverUpmStylePacks,
  resolveActiveAgentTargets,
  resolveEffectiveStyleGuide,
  buildTopologyManifest,
  updateMonocleStyleConfigOnDisk,
  syncStyleGuideOnDisk,
  disableAndCleanStyleGuideOnDisk,
  findEnclosingAssemblyForPath,
  getStyleGuideContext
};
