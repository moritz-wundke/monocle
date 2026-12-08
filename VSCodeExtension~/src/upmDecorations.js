const vscode = require('vscode');

const UPM_PACKAGE_SCHEME = 'monocle-upm';
const UPM_IGNORED_FOLDER_SCHEME = 'monocle-upm-ignored';

function buildPackageDecorationUri(pkg) {
  return vscode.Uri.from({
    scheme: UPM_PACKAGE_SCHEME,
    authority: pkg.isReadOnly ? 'readonly' : 'writable',
    path: `/${encodeURIComponent(pkg.name)}`
  });
}

function buildIgnoredFolderDecorationUri(folderPath) {
  const normalized = folderPath.startsWith('/') ? folderPath : `/${folderPath.replace(/\\/g, '/')}`;
  return vscode.Uri.from({
    scheme: UPM_IGNORED_FOLDER_SCHEME,
    path: normalized
  });
}

class UpmDecorationProvider {
  /**
   * @param {() => Map<string, any>} getPackagesMap
   * @param {import('./gitBridge').GitBridge} gitBridge
   */
  constructor(getPackagesMap, gitBridge) {
    this._getPackagesMap = getPackagesMap;
    this._gitBridge = gitBridge;
    this._onDidChangeFileDecorations = new vscode.EventEmitter();
    this.onDidChangeFileDecorations = this._onDidChangeFileDecorations.event;
  }

  refreshAll() {
    this._onDidChangeFileDecorations.fire(undefined);
  }

  /**
   * @param {vscode.Uri} uri
   * @returns {vscode.FileDecoration | undefined}
   */
  provideFileDecoration(uri) {
    if (!uri) return undefined;

    if (uri.scheme === UPM_IGNORED_FOLDER_SCHEME) {
      return {
        badge: '~',
        color: new vscode.ThemeColor('disabledForeground'),
        tooltip: 'Ignored by Unity Asset Database (~ suffix)',
        propagate: false
      };
    }

    if (uri.scheme !== UPM_PACKAGE_SCHEME) {
      return undefined;
    }

    const pkgName = decodeURIComponent(uri.path.replace(/^\//, ''));
    const pkgMap = this._getPackagesMap();
    const pkg = pkgMap ? pkgMap.get(pkgName) : null;

    if (uri.authority === 'readonly' || (pkg && pkg.isReadOnly)) {
      return {
        badge: 'RO',
        color: new vscode.ThemeColor('descriptionForeground'),
        tooltip: 'Read-only UPM package (managed by Unity Package Manager)',
        propagate: false
      };
    }

    if (!pkg) return undefined;

    if (pkg.hasAsmdef && !pkg.isInSolution) {
      return {
        badge: '!',
        color: new vscode.ThemeColor('list.warningForeground'),
        tooltip: 'Missing .csproj in Unity solution — enable Local/Embedded packages in External Tools',
        propagate: false
      };
    }

    const gitStatus = this._gitBridge ? this._gitBridge.getPackageGitStatus(pkg) : null;
    if (gitStatus && gitStatus.totalPackageChanges > 0) {
      const count = gitStatus.totalPackageChanges;
      return {
        badge: count > 9 ? '9+' : String(count),
        color: new vscode.ThemeColor('gitDecoration.modifiedResourceForeground'),
        tooltip: `${count} uncommitted change(s) in ${pkg.displayName}`,
        propagate: false
      };
    }

    return undefined;
  }

  dispose() {
    this._onDidChangeFileDecorations.dispose();
  }
}

module.exports = {
  UPM_PACKAGE_SCHEME,
  UPM_IGNORED_FOLDER_SCHEME,
  buildPackageDecorationUri,
  buildIgnoredFolderDecorationUri,
  UpmDecorationProvider
};
