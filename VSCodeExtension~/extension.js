const vscode = require('vscode');
const fs = require('fs');
const path = require('path');

/**
 * @param {vscode.ExtensionContext} context
 */
async function activate(context) {
  context.subscriptions.push(
    vscode.commands.registerCommand('monocle.switchNow', () =>
      trySwitchToWorkspace(true)
    ),
    vscode.commands.registerCommand('monocle.resetCSharpCache', () =>
      resetCSharpDevKitCache()
    )
  );

  const config = vscode.workspace.getConfiguration('monocle');

  if (config.get('autoSwitch', true)) {
    await trySwitchToWorkspace(false);
  }

  if (config.get('watchManifest', true)) {
    setupManifestWatcher(context);
  }
}

async function trySwitchToWorkspace(manualTrigger) {
  if (vscode.workspace.workspaceFile) {
    if (manualTrigger) {
      vscode.window.showInformationMessage('Monocle: Already inside a .code-workspace session.');
    }
    return;
  }

  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length !== 1) {
    return;
  }

  const rootPath = folders[0].uri.fsPath;
  const unityVersionFile = path.join(rootPath, 'ProjectSettings', 'ProjectVersion.txt');
  if (!fs.existsSync(unityVersionFile)) {
    return;
  }

  const folderName = path.basename(rootPath);
  const preferredWorkspace = path.join(rootPath, `${folderName}.code-workspace`);
  let targetWorkspacePath = null;

  if (fs.existsSync(preferredWorkspace)) {
    targetWorkspacePath = preferredWorkspace;
  } else {
    const entries = fs.readdirSync(rootPath);
    const match = entries.find((f) => f.endsWith('.code-workspace'));
    if (match) {
      targetWorkspacePath = path.join(rootPath, match);
    }
  }

  if (!targetWorkspacePath) {
    if (manualTrigger) {
      vscode.window.showWarningMessage('Monocle: No .code-workspace file found in the Unity project root.');
    }
    return;
  }

  const workspaceUri = vscode.Uri.file(targetWorkspacePath);
  await vscode.commands.executeCommand('vscode.openFolder', workspaceUri, {
    forceReuseWindow: true
  });
}

function setupManifestWatcher(context) {
  const watcher = vscode.workspace.createFileSystemWatcher('**/Packages/manifest.json');
  let debounceTimer = null;

  const onManifestChanged = (uri) => {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
    }
    debounceTimer = setTimeout(async () => {
      const choice = await vscode.window.showInformationMessage(
        'Monocle: Packages/manifest.json changed. Focus Unity to resolve packages and regenerate .slnx / .code-workspace.',
        'Open manifest.json',
        'Dismiss'
      );
      if (choice === 'Open manifest.json') {
        const doc = await vscode.workspace.openTextDocument(uri);
        await vscode.window.showTextDocument(doc);
      }
    }, 600);
  };

  watcher.onDidChange(onManifestChanged, null, context.subscriptions);
  watcher.onDidCreate(onManifestChanged, null, context.subscriptions);
  context.subscriptions.push(watcher);
}

async function resetCSharpDevKitCache() {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) {
    return;
  }

  // Locate the Unity host folder (contains ProjectSettings/ProjectVersion.txt)
  const unityFolder = folders.find((f) =>
    fs.existsSync(path.join(f.uri.fsPath, 'ProjectSettings', 'ProjectVersion.txt'))
  );

  if (!unityFolder) {
    vscode.window.showWarningMessage('Monocle: Could not locate a Unity project root in this workspace.');
    return;
  }

  const rootPath = unityFolder.uri.fsPath;
  const vsDir = path.join(rootPath, '.vs');

  try {
    if (fs.existsSync(vsDir)) {
      fs.rmSync(vsDir, { recursive: true, force: true });
    }
    await vscode.commands.executeCommand('dotnet.restartServer');
    vscode.window.showInformationMessage(
      'Monocle: Cleared .vs cache and restarted C# Dev Kit / Roslyn server.'
    );
  } catch (err) {
    vscode.window.showErrorMessage(`Monocle: Failed to clear C# cache: ${err.message}`);
  }
}

function deactivate() {}

module.exports = {
  activate,
  deactivate
};
