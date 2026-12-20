const fs = require('fs');
const path = require('path');
const { readJsonSafe, normalizeFsPath } = require('../upmIndexLoader');
const {
  toPascalIdentifier,
  sanitizeNamespace,
  readUnityMajorMinorVersion
} = require('./unityContext');
const { serializeAsmdef } = require('./asmdefTemplates');
const { buildStarterStylePackFiles } = require('../style/stylePresets');

const UPM_PACKAGE_ID_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)+$/;

function isValidUpmPackageId(pkgId) {
  if (!pkgId || typeof pkgId !== 'string') return false;
  return UPM_PACKAGE_ID_REGEX.test(pkgId.trim());
}

function suggestDisplayNameFromPackageId(pkgId) {
  const parts = String(pkgId || '')
    .trim()
    .split('.')
    .filter(Boolean);
  const tail = parts[parts.length - 1] || 'New Package';
  return tail
    .split(/[-_]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

function suggestNamespaceFromPackageId(pkgId) {
  const parts = String(pkgId || '')
    .trim()
    .split('.')
    .filter(Boolean);
  if (parts.length >= 3 && /^(com|io|org|net|dev|app|gg)$/i.test(parts[0])) {
    parts.shift();
  }
  return sanitizeNamespace(parts.map(toPascalIdentifier).filter(Boolean).join('.'));
}

/**
 * Pure filesystem generator for a new Embedded or Local UPM package.
 *
 * @param {{
 *   projectRoot: string,
 *   packageDir: string,
 *   packageId: string,
 *   displayName: string,
 *   assemblyPrefix: string,
 *   version?: string,
 *   description?: string,
 *   unityVersion?: string,
 *   isLocalExternal?: boolean,
 *   modules?: {
 *     runtime?: boolean,
 *     editor?: boolean,
 *     editmodeTests?: boolean,
 *     playmodeTests?: boolean,
 *     documentation?: boolean,
 *     samples?: boolean
 *   },
 *   referenceStyle?: 'name' | 'guid'
 * }} spec
 */
function scaffoldUpmPackageOnDisk(spec) {
  const projectRoot = normalizeFsPath(spec.projectRoot);
  const packageDir = normalizeFsPath(spec.packageDir);
  const packageId = String(spec.packageId).trim();
  const displayName = String(spec.displayName || suggestDisplayNameFromPackageId(packageId)).trim();
  const prefix =
    sanitizeNamespace(spec.assemblyPrefix) || suggestNamespaceFromPackageId(packageId);
  const version = String(spec.version || '0.1.0').trim();
  const unityVersion =
    String(spec.unityVersion || '').trim() || readUnityMajorMinorVersion(projectRoot);
  const description = String(
    spec.description || `${displayName} package for Unity.`
  ).trim();

  const mods = {
    runtime: true,
    editor: true,
    editmodeTests: true,
    playmodeTests: false,
    documentation: false,
    samples: false,
    stylePack: false,
    ...(spec.modules || {})
  };

  if (fs.existsSync(packageDir) && fs.readdirSync(packageDir).length > 0) {
    throw new Error(`Target directory '${packageDir}' already exists and is not empty.`);
  }

  fs.mkdirSync(packageDir, { recursive: true });
  const createdFiles = [];

  const writeRel = (relPath, content) => {
    const abs = path.join(packageDir, relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
    createdFiles.push(abs);
    return abs;
  };

  // 1. package.json
  const pkgJsonObj = {
    name: packageId,
    version,
    displayName,
    description,
    unity: unityVersion,
    dependencies: {}
  };

  if (mods.samples) {
    pkgJsonObj.samples = [
      {
        displayName: 'Basic Sample',
        description: `Starter sample for ${displayName}.`,
        path: 'Samples~/BasicSample'
      }
    ];
  }

  const packageJsonPath = writeRel('package.json', JSON.stringify(pkgJsonObj, null, 2) + '\n');

  // 2. README.md & CHANGELOG.md
  writeRel(
    'README.md',
    `# ${displayName} (\`${packageId}\`)\n\n${description}\n`
  );
  const today = new Date().toISOString().slice(0, 10);
  writeRel(
    'CHANGELOG.md',
    `# Changelog\n\n## [${version}] - ${today}\n- Initial package scaffolding.\n`
  );

  // 3. Assemblies (new sibling .asmdefs don't have Unity .meta GUIDs yet, so reference siblings by assembly name)
  const runtimeAsmName = prefix;
  const editorAsmName = `${prefix}.Editor`;
  const editTestsAsmName = `${prefix}.Editor.Tests`;
  const playTestsAsmName = `${prefix}.Tests`;

  const useGuidForBuiltins = spec.referenceStyle === 'guid';
  const engineTestRunnerRef = useGuidForBuiltins
    ? 'GUID:27619889b8ba8c24d80f49ee34dbb44a'
    : 'UnityEngine.TestRunner';
  const editorTestRunnerRef = useGuidForBuiltins
    ? 'GUID:0acc523941302664db1f4e527237feb3'
    : 'UnityEditor.TestRunner';

  if (mods.runtime) {
    writeRel(
      path.join('Runtime', `${runtimeAsmName}.asmdef`),
      serializeAsmdef({
        name: runtimeAsmName,
        rootNamespace: runtimeAsmName,
        kind: 'runtime',
        references: []
      })
    );
  }

  if (mods.editor) {
    const editorRefs = mods.runtime ? [runtimeAsmName] : [];
    writeRel(
      path.join('Editor', `${editorAsmName}.asmdef`),
      serializeAsmdef({
        name: editorAsmName,
        rootNamespace: editorAsmName,
        kind: 'editor',
        references: editorRefs
      })
    );
  }

  if (mods.editmodeTests) {
    const testRefs = [engineTestRunnerRef, editorTestRunnerRef];
    if (mods.runtime) testRefs.push(runtimeAsmName);
    if (mods.editor) testRefs.push(editorAsmName);
    writeRel(
      path.join('Tests', 'Editor', `${editTestsAsmName}.asmdef`),
      serializeAsmdef({
        name: editTestsAsmName,
        rootNamespace: editTestsAsmName,
        kind: 'test-editmode',
        references: testRefs
      })
    );
  }

  if (mods.playmodeTests) {
    const playRefs = [engineTestRunnerRef];
    if (mods.runtime) playRefs.push(runtimeAsmName);
    writeRel(
      path.join('Tests', 'Runtime', `${playTestsAsmName}.asmdef`),
      serializeAsmdef({
        name: playTestsAsmName,
        rootNamespace: playTestsAsmName,
        kind: 'test-playmode',
        references: playRefs
      })
    );
  }

  if (mods.documentation) {
    writeRel(
      path.join('Documentation~', 'index.md'),
      `# ${displayName}\n\nDocumentation for \`${packageId}\`.\n`
    );
  }

  if (mods.samples) {
    writeRel(
      path.join('Samples~', 'BasicSample', 'README.md'),
      `# ${displayName} — Basic Sample\n`
    );
  }

  if (mods.stylePack) {
    const starter = buildStarterStylePackFiles(packageId, displayName);
    writeRel(path.join('MonocleStyle~', 'monocle.style.json'), starter.manifestJson);
    writeRel(path.join('MonocleStyle~', 'base.editorconfig'), starter.baseEditorConfig);
    writeRel(path.join('MonocleStyle~', 'agents.rules.md'), starter.agentsRulesMd);
  }

  // 4. Register external Local package in Packages/manifest.json using a portable relative `file:` path
  let manifestUpdated = false;
  if (spec.isLocalExternal) {
    const packagesDir = path.join(projectRoot, 'Packages');
    const manifestPath = path.join(packagesDir, 'manifest.json');
    const manifest = readJsonSafe(manifestPath) || { dependencies: {} };
    if (!manifest.dependencies || typeof manifest.dependencies !== 'object') {
      manifest.dependencies = {};
    }

    const relFromPackages = path.relative(packagesDir, packageDir).replace(/\\/g, '/');
    manifest.dependencies[packageId] = `file:${relFromPackages}`;

    // Keep manifest dependencies sorted alphabetically like Unity Package Manager
    const sortedDeps = {};
    for (const key of Object.keys(manifest.dependencies).sort()) {
      sortedDeps[key] = manifest.dependencies[key];
    }
    manifest.dependencies = sortedDeps;

    fs.mkdirSync(packagesDir, { recursive: true });
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    manifestUpdated = true;
  }

  return {
    packageDir,
    packageJsonPath,
    createdFiles,
    manifestUpdated
  };
}

module.exports = {
  UPM_PACKAGE_ID_REGEX,
  isValidUpmPackageId,
  suggestDisplayNameFromPackageId,
  suggestNamespaceFromPackageId,
  scaffoldUpmPackageOnDisk
};
