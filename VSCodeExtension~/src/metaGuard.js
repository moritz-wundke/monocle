const fs = require('fs');
const path = require('path');
const {
  normalizeFsPath,
  toPathKey,
  pathsEqual,
  isPathInside
} = require('./upmIndexLoader');

/**
 * Determine whether `targetPath` lies strictly inside a writable Unity asset root
 * (`<ProjectRoot>/Assets/...` or `<EditablePackageRoot>/...`) where Unity tracks `.meta` files.
 *
 * Excludes:
 *  - The root folder itself (`Assets` or package root)
 *  - `.meta` files themselves
 *  - Entries inside Unity-ignored `*~` or `.*` folders (e.g. `Documentation~/`, `Samples~/`, `.git/`)
 *
 * @param {string} targetPath
 * @param {string | null} projectRoot
 * @param {Map<string, any> | null} packagesMap
 * @returns {{ rootDir: string, isTracked: boolean }}
 */
function classifyUnityAssetPath(targetPath, projectRoot, packagesMap) {
  if (!targetPath || !projectRoot) {
    return { rootDir: '', isTracked: false };
  }

  const normTarget = normalizeFsPath(targetPath);
  if (normTarget.toLowerCase().endsWith('.meta')) {
    return { rootDir: '', isTracked: false };
  }

  const candidateRoots = [];
  const assetsRoot = normalizeFsPath(path.join(projectRoot, 'Assets'));
  candidateRoots.push(assetsRoot);

  if (packagesMap) {
    for (const pkg of packagesMap.values()) {
      if (pkg && !pkg.isReadOnly && pkg.resolvedPath) {
        candidateRoots.push(normalizeFsPath(pkg.resolvedPath));
      }
    }
  } else {
    // Fallback: embedded packages under Packages/<dir>
    const packagesDir = path.join(projectRoot, 'Packages');
    if (fs.existsSync(packagesDir)) {
      try {
        for (const entry of fs.readdirSync(packagesDir, { withFileTypes: true })) {
          if (entry.isDirectory()) {
            candidateRoots.push(normalizeFsPath(path.join(packagesDir, entry.name)));
          }
        }
      } catch {
        // Ignore unreadable directory
      }
    }
  }

  let matchedRoot = null;
  let bestLen = -1;
  for (const root of candidateRoots) {
    if (!pathsEqual(normTarget, root) && isPathInside(normTarget, root)) {
      if (root.length > bestLen) {
        matchedRoot = root;
        bestLen = root.length;
      }
    }
  }

  if (!matchedRoot) {
    return { rootDir: '', isTracked: false };
  }

  // Check relative segments for Unity-ignored folders (*~ or .*)
  const rel = path.relative(matchedRoot, normTarget);
  const segments = rel.split(/[\\/]+/).filter(Boolean);
  for (const seg of segments) {
    if (seg.startsWith('.') || seg.endsWith('~')) {
      return { rootDir: matchedRoot, isTracked: false };
    }
  }

  return { rootDir: matchedRoot, isTracked: true };
}

/**
 * Pure planner for companion `.meta` rename operations given a batch of `{ oldPath, newPath }` renames.
 * Skips any `.meta` that is already explicitly part of the batch or does not exist on disk.
 *
 * @param {Array<{ oldPath: string, newPath: string }>} filePairs
 * @param {string | null} projectRoot
 * @param {Map<string, any> | null} packagesMap
 * @returns {Array<{ oldMetaPath: string, newMetaPath: string, overwrite: boolean, deleteMetaOnly: boolean }>}
 */
function planCompanionMetaRenames(filePairs, projectRoot, packagesMap) {
  if (!Array.isArray(filePairs) || !projectRoot) return [];

  const explicitOldKeys = new Set(filePairs.map((p) => toPathKey(p.oldPath)));
  const planned = [];

  for (const pair of filePairs) {
    if (!pair || !pair.oldPath || !pair.newPath) continue;
    const oldNorm = normalizeFsPath(pair.oldPath);
    const newNorm = normalizeFsPath(pair.newPath);

    const oldClass = classifyUnityAssetPath(oldNorm, projectRoot, packagesMap);
    if (!oldClass.isTracked) continue;

    const oldMetaPath = `${oldNorm}.meta`;
    if (explicitOldKeys.has(toPathKey(oldMetaPath))) continue;
    if (!fs.existsSync(oldMetaPath)) continue;

    const newClass = classifyUnityAssetPath(newNorm, projectRoot, packagesMap);
    if (!newClass.isTracked) {
      // Moved out of a Unity-tracked folder (e.g. into Documentation~/ or outside Assets/): delete orphaned old .meta
      planned.push({
        oldMetaPath,
        newMetaPath: '',
        overwrite: false,
        deleteMetaOnly: true
      });
      continue;
    }

    const newMetaPath = `${newNorm}.meta`;
    const isCaseOnlyRename = pathsEqual(oldMetaPath, newMetaPath);
    if (!isCaseOnlyRename && fs.existsSync(newMetaPath)) {
      continue;
    }

    planned.push({
      oldMetaPath,
      newMetaPath,
      overwrite: isCaseOnlyRename,
      deleteMetaOnly: false
    });
  }

  return planned;
}

/**
 * Pure planner for companion `.meta` delete operations given a batch of `deletedPaths`.
 *
 * @param {string[]} deletedPaths
 * @param {string | null} projectRoot
 * @param {Map<string, any> | null} packagesMap
 * @returns {string[]}
 */
function planCompanionMetaDeletes(deletedPaths, projectRoot, packagesMap) {
  if (!Array.isArray(deletedPaths) || !projectRoot) return [];

  const explicitKeys = new Set(deletedPaths.map((p) => toPathKey(p)));
  const metaToDelete = [];

  for (const rawPath of deletedPaths) {
    if (!rawPath) continue;
    const norm = normalizeFsPath(rawPath);
    const cls = classifyUnityAssetPath(norm, projectRoot, packagesMap);
    if (!cls.isTracked) continue;

    const metaPath = `${norm}.meta`;
    if (explicitKeys.has(toPathKey(metaPath))) continue;
    if (fs.existsSync(metaPath)) {
      metaToDelete.push(metaPath);
    }
  }

  return metaToDelete;
}

/**
 * Scan `Assets/` and all writable UPM packages for orphaned `.meta` files whose companion asset
 * file or folder no longer exists on disk.
 *
 * @param {string | null} projectRoot
 * @param {Map<string, any> | null} packagesMap
 * @returns {Array<{ metaPath: string, missingAssetPath: string, scopeLabel: string }>}
 */
function findOrphanMetaFiles(projectRoot, packagesMap) {
  const orphans = [];
  if (!projectRoot) return orphans;

  const roots = [];
  const assetsDir = path.join(projectRoot, 'Assets');
  if (fs.existsSync(assetsDir)) {
    roots.push({ dir: normalizeFsPath(assetsDir), label: 'Assets' });
  }

  if (packagesMap) {
    for (const pkg of packagesMap.values()) {
      if (pkg && !pkg.isReadOnly && pkg.resolvedPath && fs.existsSync(pkg.resolvedPath)) {
        roots.push({
          dir: normalizeFsPath(pkg.resolvedPath),
          label: pkg.displayName || pkg.name
        });
      }
    }
  }

  const seenMetaKeys = new Set();

  for (const root of roots) {
    const stack = [root.dir];
    while (stack.length > 0) {
      const current = stack.pop();
      let entries;
      try {
        entries = fs.readdirSync(current, { withFileTypes: true });
      } catch {
        continue;
      }

      const entryNamesLower = new Set();
      const exactNames = new Set();
      for (const e of entries) {
        exactNames.add(e.name);
        entryNamesLower.add(e.name.toLowerCase());
      }

      for (const entry of entries) {
        const name = entry.name;
        if (!name || name.startsWith('.') || name.endsWith('~')) {
          continue;
        }

        const fullPath = path.join(current, name);
        if (entry.isDirectory()) {
          const low = name.toLowerCase();
          if (low === 'node_modules' || low === 'obj' || low === 'bin') continue;
          stack.push(fullPath);
          continue;
        }

        if (entry.isFile() && name.toLowerCase().endsWith('.meta')) {
          const companionName = name.slice(0, -'.meta'.length);
          const hasCompanion =
            exactNames.has(companionName) || entryNamesLower.has(companionName.toLowerCase());
          if (!hasCompanion) {
            const normMeta = normalizeFsPath(fullPath);
            const key = toPathKey(normMeta);
            if (!seenMetaKeys.has(key)) {
              seenMetaKeys.add(key);
              orphans.push({
                metaPath: normMeta,
                missingAssetPath: path.join(current, companionName),
                scopeLabel: root.label
              });
            }
          }
        }
      }
    }
  }

  orphans.sort((a, b) => a.metaPath.localeCompare(b.metaPath));
  return orphans;
}

/**
 * Register VS Code workspace hooks (`onWillRenameFiles`, `onWillDeleteFiles`) and the
 * `monocle.auditOrphanMetaFiles` command.
 *
 * @param {typeof import('vscode')} vscode
 * @param {() => string | null} getProjectRoot
 * @param {() => Map<string, any>} getPackagesMap
 * @param {() => void} onRefresh
 */
function registerMetaFileGuardian(vscode, getProjectRoot, getPackagesMap, onRefresh) {
  const isEnabled = () =>
    vscode.workspace.getConfiguration('monocle').get('metaSync.enabled', true);

  const willRenameSub = vscode.workspace.onWillRenameFiles((event) => {
    if (!isEnabled()) return;
    const projectRoot = getProjectRoot();
    if (!projectRoot) return;

    const pairs = (event.files || [])
      .filter((f) => f.oldUri.scheme === 'file' && f.newUri.scheme === 'file')
      .map((f) => ({ oldPath: f.oldUri.fsPath, newPath: f.newUri.fsPath }));

    const planned = planCompanionMetaRenames(pairs, projectRoot, getPackagesMap());
    if (planned.length === 0) return;

    const edit = new vscode.WorkspaceEdit();
    for (const op of planned) {
      if (op.deleteMetaOnly) {
        edit.deleteFile(vscode.Uri.file(op.oldMetaPath), { ignoreIfNotExists: true });
      } else {
        edit.renameFile(
          vscode.Uri.file(op.oldMetaPath),
          vscode.Uri.file(op.newMetaPath),
          { overwrite: op.overwrite, ignoreIfExists: !op.overwrite }
        );
      }
    }
    event.waitUntil(Promise.resolve(edit));
  });

  const willDeleteSub = vscode.workspace.onWillDeleteFiles((event) => {
    if (!isEnabled()) return;
    const projectRoot = getProjectRoot();
    if (!projectRoot) return;

    const deletedPaths = (event.files || [])
      .filter((u) => u.scheme === 'file')
      .map((u) => u.fsPath);

    const metaPaths = planCompanionMetaDeletes(deletedPaths, projectRoot, getPackagesMap());
    if (metaPaths.length === 0) return;

    const edit = new vscode.WorkspaceEdit();
    for (const mp of metaPaths) {
      edit.deleteFile(vscode.Uri.file(mp), { ignoreIfNotExists: true });
    }
    event.waitUntil(Promise.resolve(edit));
  });

  const auditCommandSub = vscode.commands.registerCommand(
    'monocle.auditOrphanMetaFiles',
    async () => {
      const projectRoot = getProjectRoot();
      if (!projectRoot) {
        vscode.window.showWarningMessage('Monocle: Open a Unity project workspace first.');
        return;
      }

      const orphans = findOrphanMetaFiles(projectRoot, getPackagesMap());
      if (orphans.length === 0) {
        vscode.window.showInformationMessage(
          'Monocle: No orphaned .meta files found across Assets/ and editable UPM packages.'
        );
        return;
      }

      const items = orphans.map((o) => ({
        label: `$(trash) ${path.basename(o.metaPath)}`,
        description: o.scopeLabel,
        detail: path.relative(projectRoot, o.metaPath),
        picked: true,
        orphan: o
      }));

      const selected = await vscode.window.showQuickPick(items, {
        title: `Clean Up Orphaned Unity .meta Files (${orphans.length} found)`,
        placeHolder: 'Select orphaned .meta files whose companion asset no longer exists',
        canPickMany: true,
        matchOnDescription: true,
        matchOnDetail: true
      });

      if (!selected || selected.length === 0) return;

      let removed = 0;
      for (const item of selected) {
        const uri = vscode.Uri.file(item.orphan.metaPath);
        try {
          await vscode.workspace.fs.delete(uri, { useTrash: true });
          removed++;
        } catch {
          try {
            await vscode.workspace.fs.delete(uri, { useTrash: false });
            removed++;
          } catch {
            // Skip undeletable file
          }
        }
      }

      if (typeof onRefresh === 'function') onRefresh();
      vscode.window.showInformationMessage(
        `Monocle: Removed ${removed} orphaned .meta file(s).`
      );
    }
  );

  return {
    dispose() {
      willRenameSub.dispose();
      willDeleteSub.dispose();
      auditCommandSub.dispose();
    }
  };
}

module.exports = {
  classifyUnityAssetPath,
  planCompanionMetaRenames,
  planCompanionMetaDeletes,
  findOrphanMetaFiles,
  registerMetaFileGuardian
};
