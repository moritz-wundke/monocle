const fs = require('fs');
const path = require('path');
const {
  readJsonSafe,
  normalizeFsPath,
  isPathInside
} = require('./upmIndexLoader');
const { isValidUpmPackageId } = require('./templates/packageWizard');
const {
  OPENUPM_REGISTRY_NAME,
  OPENUPM_REGISTRY_URL,
  searchOpenUpmPackages,
  lookupOpenUpmPackageMetadata,
  isPackageCoveredByScopedRegistry,
  mergeScopedRegistryOnDisk
} = require('./agent/openUpmRegistry');

function makeTreeWritableSync(targetPath) {
  let stat;
  try {
    stat = fs.lstatSync(targetPath);
  } catch {
    return;
  }
  if (stat.isSymbolicLink()) return;

  if (stat.isDirectory()) {
    try {
      fs.chmodSync(targetPath, stat.mode | 0o200);
    } catch {
      // Best-effort on Windows
    }
    let entries = [];
    try {
      entries = fs.readdirSync(targetPath);
    } catch {
      return;
    }
    for (const entry of entries) {
      makeTreeWritableSync(path.join(targetPath, entry));
    }
  } else {
    try {
      fs.chmodSync(targetPath, stat.mode | 0o200);
    } catch {
      // Best-effort
    }
  }
}

function getManifestPath(projectRoot) {
  return path.join(normalizeFsPath(projectRoot), 'Packages', 'manifest.json');
}

function readManifestObject(projectRoot) {
  const manifestPath = getManifestPath(projectRoot);
  const manifest = readJsonSafe(manifestPath) || { dependencies: {} };
  if (!manifest.dependencies || typeof manifest.dependencies !== 'object') {
    manifest.dependencies = {};
  }
  return { manifestPath, manifest };
}

function saveManifestObject(manifestPath, manifest) {
  const sortedDeps = {};
  for (const key of Object.keys(manifest.dependencies || {}).sort()) {
    sortedDeps[key] = manifest.dependencies[key];
  }
  manifest.dependencies = sortedDeps;
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
}

/**
 * Pure helper: add or update `"<packageId>": "<versionOrUrlSpec>"` inside `Packages/manifest.json`.
 */
function writeManifestDependency(projectRoot, packageId, versionOrUrlSpec) {
  const cleanId = String(packageId || '').trim();
  const cleanSpec = String(versionOrUrlSpec || '').trim();
  if (!cleanId || !cleanSpec) {
    throw new Error('Package identifier and version/source specification are required.');
  }

  const { manifestPath, manifest } = readManifestObject(projectRoot);
  const previousSpec = manifest.dependencies[cleanId] || null;
  manifest.dependencies[cleanId] = cleanSpec;
  saveManifestObject(manifestPath, manifest);
  return { manifestPath, previousSpec, newSpec: cleanSpec };
}

/**
 * Pure helper: remove `"<packageId>"` from `Packages/manifest.json` `"dependencies"`.
 */
function removeManifestDependency(projectRoot, packageId) {
  const cleanId = String(packageId || '').trim();
  const { manifestPath, manifest } = readManifestObject(projectRoot);
  if (!(cleanId in manifest.dependencies)) {
    return { manifestPath, removed: false, previousSpec: null };
  }
  const previousSpec = manifest.dependencies[cleanId];
  delete manifest.dependencies[cleanId];
  saveManifestObject(manifestPath, manifest);
  return { manifestPath, removed: true, previousSpec };
}

/**
 * Pure helper: determine the best managed version/Git URL to restore in `Packages/manifest.json`
 * when un-embedding `Packages/<pkgName>`.
 */
function resolveUnembedTargetSpec(projectRoot, pkg) {
  const normRoot = normalizeFsPath(projectRoot);
  const { manifest } = readManifestObject(normRoot);
  const currentManifestSpec = manifest.dependencies[pkg.name];

  if (
    typeof currentManifestSpec === 'string' &&
    currentManifestSpec.trim() &&
    !currentManifestSpec.trim().startsWith('file:')
  ) {
    return currentManifestSpec.trim();
  }

  const lockJson = readJsonSafe(path.join(normRoot, 'Packages', 'packages-lock.json'));
  const lockEntry = lockJson && lockJson.dependencies ? lockJson.dependencies[pkg.name] : null;
  if (lockEntry && typeof lockEntry.version === 'string') {
    const v = lockEntry.version.trim();
    if (v && !v.startsWith('file:')) {
      return v;
    }
  }

  if (pkg && typeof pkg.version === 'string' && pkg.version.trim()) {
    return pkg.version.trim();
  }

  const diskPkgJson =
    pkg && pkg.resolvedPath
      ? readJsonSafe(path.join(pkg.resolvedPath, 'package.json'))
      : null;
  if (diskPkgJson && typeof diskPkgJson.version === 'string' && diskPkgJson.version.trim()) {
    return diskPkgJson.version.trim();
  }

  return '';
}

function sanitizeSampleSegment(seg, fallback) {
  const cleaned = String(seg || '')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || fallback;
}

/**
 * Pure helper: discover all importable samples inside a UPM package (combining `package.json`
 * `"samples"` metadata with physical `Samples~/*` folders).
 *
 * @param {any} pkg
 * @returns {Array<{ displayName: string, description: string, sourceDir: string, folderName: string }>}
 */
function discoverPackageSamples(pkg) {
  if (!pkg || !pkg.resolvedPath || !fs.existsSync(pkg.resolvedPath)) return [];

  const pkgRoot = normalizeFsPath(pkg.resolvedPath);
  const pkgJson = readJsonSafe(path.join(pkgRoot, 'package.json')) || {};
  const results = [];
  const seenDirs = new Set();

  if (Array.isArray(pkgJson.samples)) {
    for (const s of pkgJson.samples) {
      if (!s || typeof s.path !== 'string') continue;
      const absDir = normalizeFsPath(path.resolve(pkgRoot, s.path));
      if (!isPathInside(absDir, pkgRoot) || !fs.existsSync(absDir)) continue;
      try {
        if (!fs.statSync(absDir).isDirectory()) continue;
      } catch {
        continue;
      }
      const key = absDir.toLowerCase();
      if (seenDirs.has(key)) continue;
      seenDirs.add(key);

      results.push({
        displayName:
          (typeof s.displayName === 'string' && s.displayName.trim()) ||
          path.basename(absDir),
        description: typeof s.description === 'string' ? s.description.trim() : '',
        sourceDir: absDir,
        folderName: path.basename(absDir)
      });
    }
  }

  const samplesDir = path.join(pkgRoot, 'Samples~');
  if (fs.existsSync(samplesDir)) {
    try {
      const entries = fs.readdirSync(samplesDir, { withFileTypes: true });
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
        const absDir = normalizeFsPath(path.join(samplesDir, entry.name));
        const key = absDir.toLowerCase();
        if (seenDirs.has(key)) continue;
        seenDirs.add(key);

        results.push({
          displayName: entry.name,
          description: '',
          sourceDir: absDir,
          folderName: entry.name
        });
      }
    } catch {
      // Ignore unreadable Samples~ directory
    }
  }

  return results;
}

/**
 * Pure helper: compute Unity Package Manager's standard sample destination path under `Assets/Samples/`
 * and copy the sample directory recursively, making all copied files writable.
 */
function computeSampleImportDestination(projectRoot, pkg, sampleDisplayName) {
  const pkgSegment = sanitizeSampleSegment(pkg.displayName || pkg.name, 'Package');
  const verSegment = sanitizeSampleSegment(pkg.version || '0.0.0', '0.0.0');
  const sampleSegment = sanitizeSampleSegment(sampleDisplayName, 'Sample');
  return path.join(
    normalizeFsPath(projectRoot),
    'Assets',
    'Samples',
    pkgSegment,
    verSegment,
    sampleSegment
  );
}

function copySampleToAssetsOnDisk(projectRoot, pkg, sample, overwrite = true) {
  const destDir = computeSampleImportDestination(projectRoot, pkg, sample.displayName);
  if (fs.existsSync(destDir)) {
    if (!overwrite) {
      throw new Error(`Sample destination '${destDir}' already exists.`);
    }
    fs.rmSync(destDir, { recursive: true, force: true });
  }

  fs.mkdirSync(path.dirname(destDir), { recursive: true });
  fs.cpSync(sample.sourceDir, destDir, { recursive: true });
  makeTreeWritableSync(destDir);
  return destDir;
}

// ---------------------------------------------------------------------------
// Interactive VS Code UI Commands
// ---------------------------------------------------------------------------

/**
 * Unified `+` UPM Package Launcher (`monocle.addUpmPackage`):
 *  1. Search Unity Registry & OpenUPM Catalog (Live Client.SearchAll + OpenUPM API)
 *  2. Add Registry Package by ID / Version
 *  3. Add Package from Git URL
 *  4. Link Existing Local Folder (`file:...`)
 *  5. Scaffold Brand-New UPM Package (delegates to Phase 1 wizard)
 */
async function addUpmPackageInteractive(
  vscode,
  projectRoot,
  onReload,
  onRunCreateWizard,
  unityBridge = null
) {
  if (!projectRoot) {
    vscode.window.showWarningMessage('Monocle: Open a Unity project workspace first.');
    return;
  }

  const bridgeConnected = Boolean(unityBridge && unityBridge.isConnected());

  const mode = await vscode.window.showQuickPick(
    [
      {
        label: '$(search) Search Unity Registry & OpenUPM...',
        description: bridgeConnected ? 'Live Unity + OpenUPM' : 'OpenUPM',
        detail: bridgeConnected
          ? 'Browse & install packages from the Unity Registry and OpenUPM via Unity Package Manager'
          : 'Search 3,500+ OpenUPM packages (connect Unity Editor to also browse the Unity Registry)',
        id: 'search'
      },
      {
        label: '$(cloud-download) Add Package by Exact ID / Version...',
        detail: 'Add a Unity or OpenUPM registry package (e.g. com.unity.addressables@1.22.2)',
        id: 'registry'
      },
      {
        label: '$(git-branch) Add Package from Git URL...',
        detail: 'Install a UPM package from an HTTPS or SSH Git URL (supports ?path= and #tag)',
        id: 'git'
      },
      {
        label: '$(folder-opened) Add Existing Local Package from Disk (file:...)...',
        detail: 'Link an existing folder containing a package.json into Packages/manifest.json',
        id: 'local'
      },
      {
        label: '$(new-folder) Scaffold Brand-New UPM Package...',
        detail: 'Generate a new Embedded or Local package with Runtime, Editor, and Test assemblies',
        id: 'scaffold'
      }
    ],
    {
      title: 'UPM Packages — Add or Create Package',
      placeHolder: 'Choose how to add a package to this Unity project'
    }
  );
  if (!mode) return;

  if (mode.id === 'scaffold') {
    if (typeof onRunCreateWizard === 'function') {
      await onRunCreateWizard();
    }
    return;
  }

  const installRegistryPackage = async (pkgId, version, { isOpenUpm = false } = {}) => {
    const cleanId = pkgId.trim();
    const cleanVer = version ? version.trim() : '';
    const spec = cleanVer ? `${cleanId}@${cleanVer}` : cleanId;

    let needsOpenUpmScope = isOpenUpm;
    if (
      !needsOpenUpmScope &&
      !cleanId.startsWith('com.unity.') &&
      !isPackageCoveredByScopedRegistry(projectRoot, cleanId)
    ) {
      const openMeta = await lookupOpenUpmPackageMetadata(cleanId);
      if (openMeta && openMeta.name) {
        needsOpenUpmScope = true;
      }
    }

    if (unityBridge && unityBridge.isConnected()) {
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Monocle: Resolving '${spec}' in Unity Package Manager...`
        },
        async () => {
          await unityBridge.upmAddAndRemove({
            packagesToAdd: [spec],
            scopedRegistries: needsOpenUpmScope
              ? [
                  {
                    name: OPENUPM_REGISTRY_NAME,
                    url: OPENUPM_REGISTRY_URL,
                    scopes: [cleanId]
                  }
                ]
              : undefined
          });
        }
      );
      if (typeof onReload === 'function') await onReload();
      vscode.window.showInformationMessage(
        `Monocle: Installed '${spec}' via Unity Package Manager.`
      );
      return;
    }

    if (!cleanVer) {
      throw new Error(
        `Specify an explicit version for '${cleanId}' when Unity Editor is offline.`
      );
    }

    if (needsOpenUpmScope) {
      mergeScopedRegistryOnDisk(projectRoot, {
        name: OPENUPM_REGISTRY_NAME,
        url: OPENUPM_REGISTRY_URL,
        scopes: [cleanId]
      });
    }
    writeManifestDependency(projectRoot, cleanId, cleanVer);
    if (typeof onReload === 'function') await onReload();
    vscode.window.showInformationMessage(
      `Monocle: Added '${cleanId}@${cleanVer}' to Packages/manifest.json. Focus Unity to resolve.`
    );
  };

  if (mode.id === 'search') {
    const query = await vscode.window.showInputBox({
      title: 'Search Unity Registry & OpenUPM',
      prompt: 'Enter keyword or package name (leave empty to browse popular packages)',
      placeHolder: 'e.g. cinemachine, addressables, unitask, dots, nakama'
    });
    if (query === undefined) return;

    const candidates = [];
    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: 'Monocle: Searching UPM registries...'
      },
      async () => {
        const seenIds = new Set();

        if (unityBridge && unityBridge.isConnected()) {
          try {
            const unityRes = await unityBridge.upmSearch({
              query: query.trim(),
              limit: 30
            });
            for (const p of (unityRes && unityRes.packages) || []) {
              if (!p || !p.name) continue;
              seenIds.add(p.name.toLowerCase());
              const ver = p.latestCompatibleVersion || p.latestVersion || p.version || '';
              candidates.push({
                label: `$(package) ${p.displayName || p.name}`,
                description: `${p.name}${ver ? ` @ ${ver}` : ''}  [Unity Registry]`,
                detail: p.description || undefined,
                pkgId: p.name,
                defaultVersion: ver,
                recentVersions: Array.isArray(p.recentVersions) ? p.recentVersions : [],
                isOpenUpm: false
              });
            }
          } catch {
            // Continue with OpenUPM results
          }
        }

        try {
          const openRes = await searchOpenUpmPackages(query.trim(), { limit: 30 });
          for (const p of (openRes && openRes.packages) || []) {
            if (!p || !p.name || seenIds.has(p.name.toLowerCase())) continue;
            seenIds.add(p.name.toLowerCase());
            const ver = p.latestVersion || '';
            candidates.push({
              label: `$(globe) ${p.displayName || p.name}`,
              description: `${p.name}${ver ? ` @ ${ver}` : ''}  [OpenUPM${p.stars ? ` ★${p.stars}` : ''}]`,
              detail: p.description || undefined,
              pkgId: p.name,
              defaultVersion: ver,
              recentVersions: [],
              isOpenUpm: true
            });
          }
        } catch {
          // Ignore network errors if offline
        }
      }
    );

    if (candidates.length === 0) {
      vscode.window.showInformationMessage(
        `Monocle: No packages matched '${query.trim()}' in reachable registries.`
      );
      return;
    }

    const chosen = await vscode.window.showQuickPick(candidates, {
      title: `UPM Search Results (${candidates.length})`,
      placeHolder: 'Select a package to install',
      matchOnDescription: true,
      matchOnDetail: true
    });
    if (!chosen) return;

    let versionList = chosen.recentVersions;
    if (chosen.isOpenUpm && versionList.length === 0) {
      const meta = await lookupOpenUpmPackageMetadata(chosen.pkgId);
      if (meta && Array.isArray(meta.recentVersions)) {
        versionList = meta.recentVersions;
        if (!chosen.defaultVersion && meta.latestVersion) {
          chosen.defaultVersion = meta.latestVersion;
        }
      }
    }

    let selectedVersion = chosen.defaultVersion;
    if (versionList.length > 1) {
      const verOptions = versionList.map((v, idx) => ({
        label: v,
        description:
          v === chosen.defaultVersion
            ? 'Recommended / Latest Compatible'
            : idx === 0
              ? 'Latest'
              : '',
        version: v
      }));
      verOptions.push({
        label: '$(edit) Enter custom version...',
        description: '',
        version: '__custom__'
      });

      const pickedVer = await vscode.window.showQuickPick(verOptions, {
        title: `Select Version for '${chosen.pkgId}'`,
        placeHolder: chosen.defaultVersion || 'Choose version'
      });
      if (!pickedVer) return;

      if (pickedVer.version === '__custom__') {
        const custom = await vscode.window.showInputBox({
          title: `Custom Version for '${chosen.pkgId}'`,
          value: chosen.defaultVersion || '1.0.0',
          validateInput: (v) => (!v || !v.trim() ? 'Version cannot be empty.' : null)
        });
        if (!custom) return;
        selectedVersion = custom.trim();
      } else {
        selectedVersion = pickedVer.version;
      }
    }

    try {
      await installRegistryPackage(chosen.pkgId, selectedVersion, {
        isOpenUpm: chosen.isOpenUpm
      });
    } catch (err) {
      vscode.window.showErrorMessage(`Monocle: Failed to install package: ${err.message}`);
    }
    return;
  }

  if (mode.id === 'registry') {
    const rawSpec = await vscode.window.showInputBox({
      title: 'Add Registry UPM Package',
      prompt: bridgeConnected
        ? 'Enter package ID (with optional @version, e.g. com.unity.cinemachine or com.unity.addressables@1.22.2)'
        : 'Enter package ID with @version (e.g. com.unity.addressables@1.22.2)',
      placeHolder: bridgeConnected
        ? 'com.unity.cinemachine'
        : 'com.unity.addressables@1.22.2',
      validateInput: (val) => {
        if (!val || !val.trim()) return 'Package identifier cannot be empty.';
        const [idPart, verPart] = val.trim().split('@');
        if (!isValidUpmPackageId(idPart)) {
          return 'Invalid UPM package ID (expected reverse-domain format like com.unity.addressables).';
        }
        if (val.includes('@') && (!verPart || !verPart.trim())) {
          return 'Enter a version after @ or omit @.';
        }
        return null;
      }
    });
    if (!rawSpec) return;

    let [pkgId, version] = rawSpec.trim().split('@');
    if (!version && !(unityBridge && unityBridge.isConnected())) {
      const openMeta = await lookupOpenUpmPackageMetadata(pkgId.trim());
      const defaultVer = (openMeta && openMeta.latestVersion) || '1.0.0';
      const inputVer = await vscode.window.showInputBox({
        title: `Version for '${pkgId}'`,
        prompt: 'Unity Editor is offline — enter SemVer package version',
        placeHolder: defaultVer,
        value: defaultVer,
        valueSelection: [0, defaultVer.length],
        validateInput: (v) => (!v || !v.trim() ? 'Version cannot be empty.' : null)
      });
      if (!inputVer) return;
      version = inputVer.trim();
    }

    try {
      await installRegistryPackage(pkgId, version || '');
    } catch (err) {
      vscode.window.showErrorMessage(`Monocle: Failed to add package: ${err.message}`);
    }
    return;
  }

  if (mode.id === 'git') {
    const gitUrl = await vscode.window.showInputBox({
      title: bridgeConnected
        ? 'Add UPM Package from Git URL'
        : 'Add UPM Package from Git URL (1/2)',
      prompt: 'Enter Git repository URL (HTTPS, SSH, or git+https; optional ?path=...#tag)',
      placeHolder: 'https://github.com/owner/repo.git#v1.0.0',
      validateInput: (val) => {
        if (!val || !val.trim()) return 'Git URL cannot be empty.';
        const v = val.trim();
        if (!/^(https?:\/\/|ssh:\/\/|git@|git\+https?:\/\/|git\+ssh:\/\/)/i.test(v)) {
          return 'Enter a valid Git URL starting with https://, git@, ssh://, or git+https://.';
        }
        return null;
      }
    });
    if (!gitUrl) return;

    if (unityBridge && unityBridge.isConnected()) {
      try {
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: 'Monocle: Installing Git package in Unity Package Manager...'
          },
          async () => {
            await unityBridge.upmAddAndRemove({
              packagesToAdd: [gitUrl.trim()]
            });
          }
        );
        if (typeof onReload === 'function') await onReload();
        vscode.window.showInformationMessage(
          `Monocle: Installed Git package '${gitUrl.trim()}' via Unity Package Manager.`
        );
      } catch (err) {
        vscode.window.showErrorMessage(`Monocle: Failed to install Git package: ${err.message}`);
      }
      return;
    }

    // Infer a helpful default package slug from the URL when Unity is offline
    const repoMatch = /[:/]([^/:]+)\/([^/?#]+?)(?:\.git)?(?:[?#]|$)/i.exec(gitUrl.trim());
    const suggestedId = repoMatch
      ? `com.${repoMatch[1].toLowerCase().replace(/[^a-z0-9-]/g, '')}.${repoMatch[2].toLowerCase().replace(/[^a-z0-9-]/g, '')}`
      : 'com.company.package';

    const pkgId = await vscode.window.showInputBox({
      title: 'Add UPM Package from Git URL (2/2)',
      prompt: 'Enter the exact UPM package "name" declared in that repository\'s package.json',
      value: suggestedId,
      valueSelection: [0, suggestedId.length],
      validateInput: (val) =>
        !isValidUpmPackageId(val)
          ? 'Enter a valid UPM package name (e.g. com.company.package).'
          : null
    });
    if (!pkgId) return;

    try {
      writeManifestDependency(projectRoot, pkgId.trim(), gitUrl.trim());
      if (typeof onReload === 'function') await onReload();
      vscode.window.showInformationMessage(
        `Monocle: Added Git package '${pkgId.trim()}' to Packages/manifest.json. Focus Unity to resolve.`
      );
    } catch (err) {
      vscode.window.showErrorMessage(`Monocle: Failed to add Git package: ${err.message}`);
    }
    return;
  }

  if (mode.id === 'local') {
    const pickedFolders = await vscode.window.showOpenDialog({
      title: 'Select Existing Local UPM Package Folder (containing package.json)',
      defaultUri: vscode.Uri.file(path.dirname(projectRoot)),
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: 'Link UPM Package'
    });
    if (!pickedFolders || pickedFolders.length === 0) return;

    const folderPath = normalizeFsPath(pickedFolders[0].fsPath);
    const pkgJson = readJsonSafe(path.join(folderPath, 'package.json'));
    if (!pkgJson || typeof pkgJson.name !== 'string' || !pkgJson.name.trim()) {
      vscode.window.showErrorMessage(
        `Monocle: Selected folder '${folderPath}' does not contain a valid UPM package.json with a "name" field.`
      );
      return;
    }

    const pkgId = pkgJson.name.trim();
    const packagesDir = path.join(normalizeFsPath(projectRoot), 'Packages');
    const relFromPackages = path.relative(packagesDir, folderPath).replace(/\\/g, '/');
    const fileSpec = `file:${relFromPackages}`;

    try {
      writeManifestDependency(projectRoot, pkgId, fileSpec);
      if (typeof onReload === 'function') await onReload();
      vscode.window.showInformationMessage(
        `Monocle: Linked local package '${pkgId}' (${fileSpec}) in Packages/manifest.json.`
      );
    } catch (err) {
      vscode.window.showErrorMessage(`Monocle: Failed to link local package: ${err.message}`);
    }
  }
}

/**
 * Remove a direct dependency from `Packages/manifest.json` (`monocle.removeUpmPackage`).
 */
async function removeUpmPackageInteractive(
  vscode,
  node,
  projectRoot,
  onReload,
  unityBridge = null
) {
  if (!projectRoot) return;

  const { manifest } = readManifestObject(projectRoot);
  let targetId = node && node.pkg ? node.pkg.name : null;
  let targetLabel = node && node.pkg ? node.pkg.displayName || node.pkg.name : null;

  if (!targetId) {
    const entries = Object.entries(manifest.dependencies || {});
    if (entries.length === 0) {
      vscode.window.showInformationMessage('Monocle: Packages/manifest.json has no dependencies.');
      return;
    }
    const picked = await vscode.window.showQuickPick(
      entries.map(([id, spec]) => ({
        label: id,
        description: String(spec),
        pkgId: id
      })),
      {
        title: 'Remove Direct Dependency from Packages/manifest.json',
        placeHolder: 'Select package to remove'
      }
    );
    if (!picked) return;
    targetId = picked.pkgId;
    targetLabel = picked.pkgId;
  }

  if (!(targetId in (manifest.dependencies || {}))) {
    vscode.window.showWarningMessage(
      `Monocle: '${targetId}' is not a direct entry in Packages/manifest.json (it may be an Embedded folder or transitive dependency).`
    );
    return;
  }

  const currentSpec = manifest.dependencies[targetId];
  const confirm = await vscode.window.showWarningMessage(
    `Remove '${targetLabel}' (${targetId}: "${currentSpec}") from Packages/manifest.json?`,
    { modal: true },
    'Remove Dependency'
  );
  if (confirm !== 'Remove Dependency') return;

  try {
    if (unityBridge && unityBridge.isConnected()) {
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Monocle: Removing '${targetId}' in Unity Package Manager...`
        },
        async () => {
          await unityBridge.upmAddAndRemove({
            packagesToRemove: [targetId]
          });
        }
      );
      if (typeof onReload === 'function') await onReload();
      vscode.window.showInformationMessage(
        `Monocle: Removed '${targetId}' via Unity Package Manager.`
      );
    } else {
      removeManifestDependency(projectRoot, targetId);
      if (typeof onReload === 'function') await onReload();
      vscode.window.showInformationMessage(
        `Monocle: Removed '${targetId}' from Packages/manifest.json. Focus Unity to update packages.`
      );
    }
  } catch (err) {
    vscode.window.showErrorMessage(`Monocle: Failed to remove dependency: ${err.message}`);
  }
}

/**
 * Un-Embed an `Embedded` package (`Packages/<dir>`) back to a managed registry/Git entry in `Packages/manifest.json`
 * (or delete the embedded folder altogether).
 */
async function unembedPackageInteractive(vscode, node, projectRoot, gitBridge, onReload) {
  const pkg = node && node.pkg;
  if (!pkg || !projectRoot) return;

  const packagesDir = path.join(normalizeFsPath(projectRoot), 'Packages');
  if (pkg.source !== 'Embedded' || !isPathInside(pkg.resolvedPath, packagesDir)) {
    vscode.window.showWarningMessage(
      `Monocle: '${pkg.displayName}' is not an Embedded package inside Packages/.`
    );
    return;
  }

  const suggestedSpec = resolveUnembedTargetSpec(projectRoot, pkg);
  const gitStatus = gitBridge ? gitBridge.getPackageGitStatus(pkg) : null;
  const dirtyWarning =
    gitStatus && gitStatus.totalPackageChanges > 0
      ? `\n\nWARNING: This embedded package has ${gitStatus.totalPackageChanges} uncommitted Git change(s)!`
      : '';

  const targetSpec = await vscode.window.showInputBox({
    title: `Un-Embed '${pkg.displayName}' (${pkg.name})`,
    prompt:
      'Version or Git URL to restore in Packages/manifest.json (leave empty to remove without re-adding to manifest.json)',
    value: suggestedSpec,
    valueSelection: [0, suggestedSpec.length]
  });
  if (targetSpec === undefined) return;

  const cleanSpec = targetSpec.trim();
  const actionDetail = cleanSpec
    ? `This moves '${pkg.resolvedPath}' to Trash and sets "${pkg.name}": "${cleanSpec}" in Packages/manifest.json.${dirtyWarning}`
    : `This moves '${pkg.resolvedPath}' to Trash and removes '${pkg.name}' from Packages/manifest.json.${dirtyWarning}`;

  const confirm = await vscode.window.showWarningMessage(
    `Un-Embed '${pkg.displayName}'?`,
    {
      modal: true,
      detail: actionDetail
    },
    'Un-Embed Package'
  );
  if (confirm !== 'Un-Embed Package') return;

  try {
    const uri = vscode.Uri.file(pkg.resolvedPath);
    try {
      await vscode.workspace.fs.delete(uri, { recursive: true, useTrash: true });
    } catch {
      await vscode.workspace.fs.delete(uri, { recursive: true, useTrash: false });
    }
    // Also clean up companion .meta if Unity created one on the Embedded folder
    const metaPath = `${pkg.resolvedPath}.meta`;
    if (fs.existsSync(metaPath)) {
      try {
        await vscode.workspace.fs.delete(vscode.Uri.file(metaPath), { useTrash: true });
      } catch {
        fs.rmSync(metaPath, { force: true });
      }
    }

    if (cleanSpec) {
      writeManifestDependency(projectRoot, pkg.name, cleanSpec);
    } else {
      removeManifestDependency(projectRoot, pkg.name);
    }

    if (typeof onReload === 'function') await onReload();
    vscode.window.showInformationMessage(
      cleanSpec
        ? `Monocle: Un-embedded '${pkg.displayName}' and restored '${pkg.name}@${cleanSpec}' in manifest.json. Focus Unity to re-resolve.`
        : `Monocle: Removed embedded package '${pkg.displayName}'.`
    );
  } catch (err) {
    vscode.window.showErrorMessage(`Monocle: Failed to un-embed package: ${err.message}`);
  }
}

/**
 * Import a UPM sample from `Samples~` into `Assets/Samples/<DisplayName>/<Version>/<SampleName>/`.
 */
async function importUpmSampleInteractive(vscode, node, projectRoot, onAfterImport) {
  if (!node || !node.pkg || !projectRoot) return;
  const pkg = node.pkg;
  const allSamples = discoverPackageSamples(pkg);

  let targetSample = null;
  if (node.kind === 'folder' && node.isSampleItem) {
    targetSample =
      allSamples.find(
        (s) => normalizeFsPath(s.sourceDir).toLowerCase() === normalizeFsPath(node.fsPath).toLowerCase()
      ) || {
        displayName: node.name,
        description: '',
        sourceDir: node.fsPath,
        folderName: node.name
      };
  } else {
    if (allSamples.length === 0) {
      vscode.window.showInformationMessage(
        `Monocle: Package '${pkg.displayName}' has no importable samples in Samples~.`
      );
      return;
    }
    if (allSamples.length === 1) {
      targetSample = allSamples[0];
    } else {
      const picked = await vscode.window.showQuickPick(
        allSamples.map((s) => ({
          label: `$(beaker) ${s.displayName}`,
          description: s.folderName !== s.displayName ? `Samples~/${s.folderName}` : '',
          detail: s.description || undefined,
          sample: s
        })),
        {
          title: `Import Sample from '${pkg.displayName}'`,
          placeHolder: 'Select sample to copy into Assets/Samples/'
        }
      );
      if (!picked) return;
      targetSample = picked.sample;
    }
  }

  const destDir = computeSampleImportDestination(projectRoot, pkg, targetSample.displayName);
  const relDest = path.relative(projectRoot, destDir).replace(/\\/g, '/');

  if (fs.existsSync(destDir)) {
    const overwrite = await vscode.window.showWarningMessage(
      `Sample '${targetSample.displayName}' already exists at '${relDest}'. Overwrite it?`,
      { modal: true },
      'Overwrite Sample'
    );
    if (overwrite !== 'Overwrite Sample') return;
  }

  try {
    copySampleToAssetsOnDisk(projectRoot, pkg, targetSample, true);
    if (typeof onAfterImport === 'function') {
      await onAfterImport(destDir);
    }
    vscode.window.showInformationMessage(
      `Monocle: Imported sample '${targetSample.displayName}' into '${relDest}'. Focus Unity to import assets.`
    );
  } catch (err) {
    vscode.window.showErrorMessage(`Monocle: Failed to import sample: ${err.message}`);
  }
}

module.exports = {
  makeTreeWritableSync,
  writeManifestDependency,
  removeManifestDependency,
  resolveUnembedTargetSpec,
  discoverPackageSamples,
  computeSampleImportDestination,
  copySampleToAssetsOnDisk,
  addUpmPackageInteractive,
  removeUpmPackageInteractive,
  unembedPackageInteractive,
  importUpmSampleInteractive
};
