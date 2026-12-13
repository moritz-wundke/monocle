const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const { pathsEqual, isPathInside } = require('./upmIndexLoader');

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
      // Best-effort on Windows/filesystems without POSIX modes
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

async function findInPackage(node, projectRoot, showMetaFiles) {
  if (!node || !node.fsPath) return;
  const targetDir =
    node.kind === 'file' ? path.dirname(node.fsPath) : node.fsPath;

  const libraryDir = projectRoot ? path.join(projectRoot, 'Library') : '';
  const bypassExcludes =
    Boolean(node.pkg && node.pkg.isReadOnly) ||
    Boolean(libraryDir && isPathInside(targetDir, libraryDir));

  // Prefer workspace-relative path when inside a mounted workspace folder so Search resolves cleanly
  let filesToInclude = targetDir;
  const wsFolder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(targetDir));
  if (wsFolder) {
    const rel = path.relative(wsFolder.uri.fsPath, targetDir).replace(/\\/g, '/');
    if (!rel.startsWith('..')) {
      const multiRoot = (vscode.workspace.workspaceFolders || []).length > 1;
      if (multiRoot) {
        filesToInclude = rel ? `./${wsFolder.name}/${rel}` : `./${wsFolder.name}`;
      } else if (rel) {
        filesToInclude = `${rel}/**`;
      } else {
        filesToInclude = '';
      }
    }
  }

  await vscode.commands.executeCommand('workbench.action.findInFiles', {
    query: '',
    filesToInclude,
    filesToExclude: showMetaFiles ? '' : '**/*.meta',
    useExcludeSettingsAndIgnoreFiles: !bypassExcludes,
    triggerSearch: false
  });
}

async function openPackageJson(node) {
  const pkg = node && node.pkg;
  if (!pkg || !pkg.resolvedPath) return;
  const pkgJsonPath = path.join(pkg.resolvedPath, 'package.json');
  if (!fs.existsSync(pkgJsonPath)) {
    vscode.window.showWarningMessage(`Monocle: No package.json found at '${pkgJsonPath}'.`);
    return;
  }
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(pkgJsonPath));
  await vscode.window.showTextDocument(doc, { preview: false });
}

async function revealInOS(node) {
  if (!node || !node.fsPath) return;
  await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(node.fsPath));
}

function openTerminalAtPackage(node) {
  if (!node || !node.fsPath) return;
  const cwd = node.kind === 'file' ? path.dirname(node.fsPath) : node.fsPath;
  const label = node.pkg ? node.pkg.displayName : path.basename(cwd);
  const terminal = vscode.window.createTerminal({
    name: `UPM: ${label}`,
    cwd
  });
  terminal.show();
}

async function copyPackageName(node) {
  const name =
    (node && node.pkg && node.pkg.name) ||
    (node && node.dep && node.dep.name) ||
    '';
  if (!name) return;
  await vscode.env.clipboard.writeText(name);
  vscode.window.setStatusBarMessage(`Copied '${name}' to clipboard`, 2500);
}

async function copyPath(node) {
  if (!node || !node.fsPath) return;
  await vscode.env.clipboard.writeText(node.fsPath);
  vscode.window.setStatusBarMessage(`Copied path to clipboard`, 2500);
}

async function embedPackage(node, projectRoot, onReload) {
  const pkg = node && node.pkg;
  if (!pkg || !projectRoot) return;

  if (!pkg.isReadOnly) {
    vscode.window.showInformationMessage(`Monocle: '${pkg.displayName}' is already editable.`);
    return;
  }

  const destDir = path.join(projectRoot, 'Packages', pkg.name);
  if (fs.existsSync(destDir)) {
    vscode.window.showWarningMessage(
      `Monocle: 'Packages/${pkg.name}' already exists in this Unity project.`
    );
    return;
  }

  const confirm = await vscode.window.showWarningMessage(
    `Embed '${pkg.displayName}' (${pkg.name}@${pkg.version}) into 'Packages/${pkg.name}'?`,
    {
      modal: true,
      detail:
        'This copies the cached read-only package into your project Packages/ folder so you can edit it directly. Unity will re-resolve it as an Embedded package on next focus.'
    },
    'Embed Package'
  );

  if (confirm !== 'Embed Package') return;

  try {
    fs.cpSync(pkg.resolvedPath, destDir, { recursive: true });
    makeTreeWritableSync(destDir);
    if (typeof onReload === 'function') {
      await onReload();
    }

    const pkgJsonPath = path.join(destDir, 'package.json');
    if (fs.existsSync(pkgJsonPath)) {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(pkgJsonPath));
      await vscode.window.showTextDocument(doc, { preview: false });
    }

    vscode.window.showInformationMessage(
      `Monocle: Embedded '${pkg.displayName}' into Packages/${pkg.name}. Focus Unity to regenerate project files.`
    );
  } catch (err) {
    vscode.window.showErrorMessage(`Monocle: Failed to embed package: ${err.message}`);
  }
}

async function newFileInPackage(node, onRefresh) {
  if (!node || !node.pkg || node.pkg.isReadOnly) return;
  const baseDir = node.kind === 'file' ? path.dirname(node.fsPath) : node.fsPath;

  const relName = await vscode.window.showInputBox({
    title: `New File in ${node.pkg.displayName}`,
    prompt: 'Enter file name (relative paths like Runtime/MyScript.cs are supported)',
    placeHolder: 'NewScript.cs',
    validateInput: (val) => {
      if (!val || !val.trim()) return 'File name cannot be empty.';
      const candidate = path.resolve(baseDir, val.trim());
      if (!isPathInside(candidate, node.pkg.resolvedPath)) {
        return 'Path must stay inside the package directory.';
      }
      if (fs.existsSync(candidate)) {
        return 'A file or folder with that name already exists.';
      }
      return null;
    }
  });

  if (!relName) return;
  const targetPath = path.resolve(baseDir, relName.trim());

  try {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, '', 'utf8');
    if (typeof onRefresh === 'function') onRefresh();
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(targetPath));
    await vscode.window.showTextDocument(doc, { preview: false });
  } catch (err) {
    vscode.window.showErrorMessage(`Monocle: Failed to create file: ${err.message}`);
  }
}

async function newFolderInPackage(node, onRefresh) {
  if (!node || !node.pkg || node.pkg.isReadOnly) return;
  const baseDir = node.kind === 'file' ? path.dirname(node.fsPath) : node.fsPath;

  const relName = await vscode.window.showInputBox({
    title: `New Folder in ${node.pkg.displayName}`,
    prompt: 'Enter folder name',
    placeHolder: 'Runtime',
    validateInput: (val) => {
      if (!val || !val.trim()) return 'Folder name cannot be empty.';
      const candidate = path.resolve(baseDir, val.trim());
      if (!isPathInside(candidate, node.pkg.resolvedPath)) {
        return 'Path must stay inside the package directory.';
      }
      if (fs.existsSync(candidate)) {
        return 'A file or folder with that name already exists.';
      }
      return null;
    }
  });

  if (!relName) return;
  const targetPath = path.resolve(baseDir, relName.trim());

  try {
    fs.mkdirSync(targetPath, { recursive: true });
    if (typeof onRefresh === 'function') onRefresh();
  } catch (err) {
    vscode.window.showErrorMessage(`Monocle: Failed to create folder: ${err.message}`);
  }
}

/**
 * Unity-aware rename: moves both the file/folder and its companion .meta file so Unity GUIDs stay intact.
 */
async function renameInPackage(node, onRefresh) {
  if (!node || !node.pkg || node.pkg.isReadOnly) return;
  if (node.kind !== 'file' && node.kind !== 'folder') return;

  const parentDir = path.dirname(node.fsPath);
  const oldName = path.basename(node.fsPath);

  const newName = await vscode.window.showInputBox({
    title: `Rename '${oldName}'`,
    value: oldName,
    valueSelection: [0, oldName.lastIndexOf('.') > 0 ? oldName.lastIndexOf('.') : oldName.length],
    validateInput: (val) => {
      if (!val || !val.trim()) return 'Name cannot be empty.';
      if (val.includes('/') || val.includes('\\')) return 'Enter a name without path separators.';
      const candidate = path.join(parentDir, val.trim());
      if (!pathsEqual(candidate, node.fsPath) && fs.existsSync(candidate)) {
        return 'A file or folder with that name already exists.';
      }
      return null;
    }
  });

  if (!newName || newName.trim() === oldName) return;
  const newPath = path.join(parentDir, newName.trim());
  const isCaseOnlyRename = pathsEqual(newPath, node.fsPath);

  try {
    await vscode.workspace.fs.rename(vscode.Uri.file(node.fsPath), vscode.Uri.file(newPath), {
      overwrite: isCaseOnlyRename
    });

    // Move companion Unity .meta file if present so asset GUID references don't break
    if (!oldName.toLowerCase().endsWith('.meta')) {
      const oldMeta = `${node.fsPath}.meta`;
      const newMeta = `${newPath}.meta`;
      if (fs.existsSync(oldMeta) && (isCaseOnlyRename || !fs.existsSync(newMeta))) {
        await vscode.workspace.fs.rename(vscode.Uri.file(oldMeta), vscode.Uri.file(newMeta), {
          overwrite: isCaseOnlyRename
        });
      }
    }

    if (typeof onRefresh === 'function') onRefresh();
  } catch (err) {
    vscode.window.showErrorMessage(`Monocle: Rename failed: ${err.message}`);
  }
}

/**
 * Unity-aware delete: deletes both the target file/folder and its companion .meta file.
 */
async function deleteInPackage(node, onRefresh) {
  if (!node || !node.pkg || node.pkg.isReadOnly) return;
  if (node.kind !== 'file' && node.kind !== 'folder') return;

  const name = path.basename(node.fsPath);
  const confirm = await vscode.window.showWarningMessage(
    `Delete '${name}' from '${node.pkg.displayName}'?`,
    {
      modal: true,
      detail: !name.endsWith('.meta') && fs.existsSync(`${node.fsPath}.meta`)
        ? `Its companion '${name}.meta' file will also be removed.`
        : undefined
    },
    'Delete'
  );

  if (confirm !== 'Delete') return;

  const deleteWithFallback = async (targetFsPath) => {
    const uri = vscode.Uri.file(targetFsPath);
    try {
      await vscode.workspace.fs.delete(uri, { recursive: true, useTrash: true });
    } catch {
      await vscode.workspace.fs.delete(uri, { recursive: true, useTrash: false });
    }
  };

  try {
    await deleteWithFallback(node.fsPath);
    if (!name.endsWith('.meta')) {
      const metaPath = `${node.fsPath}.meta`;
      if (fs.existsSync(metaPath)) {
        await deleteWithFallback(metaPath);
      }
    }
    if (typeof onRefresh === 'function') onRefresh();
  } catch (err) {
    vscode.window.showErrorMessage(`Monocle: Delete failed: ${err.message}`);
  }
}

module.exports = {
  findInPackage,
  openPackageJson,
  revealInOS,
  openTerminalAtPackage,
  copyPackageName,
  copyPath,
  embedPackage,
  newFileInPackage,
  newFolderInPackage,
  renameInPackage,
  deleteInPackage
};
