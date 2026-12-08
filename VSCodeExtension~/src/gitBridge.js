const vscode = require('vscode');
const path = require('path');
const { execFile } = require('child_process');
const { normalizeFsPath, pathsEqual, isPathInside } = require('./upmIndexLoader');

function execGit(repoRoot, args) {
  return new Promise((resolve, reject) => {
    execFile('git', ['-C', repoRoot, ...args], { maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error((stderr || err.message || 'Git command failed').trim()));
        return;
      }
      resolve(stdout);
    });
  });
}

class GitBridge {
  constructor() {
    this._onDidChangeStatus = new vscode.EventEmitter();
    this.onDidChangeStatus = this._onDidChangeStatus.event;

    /** @type {any | null} */
    this._gitApi = null;
    /** @type {Set<string>} */
    this._desiredRepoRoots = new Set();
    /** @type {Set<string>} */
    this._openingNow = new Set();
    /** @type {Map<string, vscode.Disposable>} */
    this._repoWatchers = new Map();
    /** @type {vscode.Disposable[]} */
    this._disposables = [];
    this._debounceTimer = null;
  }

  async initialize() {
    try {
      const gitExt = vscode.extensions.getExtension('vscode.git');
      if (!gitExt) return;
      const exportsObj = gitExt.isActive ? gitExt.exports : await gitExt.activate();
      if (!exportsObj || typeof exportsObj.getAPI !== 'function') return;

      this._gitApi = exportsObj.getAPI(1);
      if (!this._gitApi) return;

      this._disposables.push(
        this._gitApi.onDidOpenRepository((repo) => {
          this._watchRepository(repo);
          this._scheduleEmit();
        }),
        this._gitApi.onDidCloseRepository((repo) => {
          const key = normalizeFsPath(repo.rootUri.fsPath);
          const disp = this._repoWatchers.get(key);
          if (disp) {
            disp.dispose();
            this._repoWatchers.delete(key);
          }
          this._scheduleEmit();
        })
      );

      if (typeof this._gitApi.onDidChangeState === 'function') {
        this._disposables.push(
          this._gitApi.onDidChangeState((state) => {
            if (state === 'initialized') {
              this._openPendingRepositories();
            }
          })
        );
      }

      for (const repo of this._gitApi.repositories || []) {
        this._watchRepository(repo);
      }

      await this._openPendingRepositories();
    } catch {
      // Built-in vscode.git unavailable or disabled; continue gracefully
    }
  }

  /**
   * Register Git repository roots headless in VS Code's Git extension (no .code-workspace folder duplication).
   * @param {string[]} repoRoots
   */
  async syncRepositories(repoRoots) {
    this._desiredRepoRoots = new Set((repoRoots || []).filter(Boolean).map(normalizeFsPath));
    await this._openPendingRepositories();
  }

  async _openPendingRepositories() {
    if (!this._gitApi) return;

    const config = vscode.workspace.getConfiguration('monocle');
    if (!config.get('registerGitRepositories', true)) return;

    for (const repoRoot of this._desiredRepoRoots) {
      if (this._findRepository(repoRoot)) continue;
      if (this._openingNow.has(repoRoot)) continue;

      this._openingNow.add(repoRoot);
      try {
        const repo = await this._gitApi.openRepository(vscode.Uri.file(repoRoot));
        if (repo) {
          this._watchRepository(repo);
        }
      } catch {
        // Ignore non-git or inaccessible paths
      } finally {
        this._openingNow.delete(repoRoot);
      }
    }
    this._scheduleEmit();
  }

  _watchRepository(repo) {
    if (!repo || !repo.rootUri || !repo.state) return;
    const key = normalizeFsPath(repo.rootUri.fsPath);
    if (this._repoWatchers.has(key)) return;

    const sub = repo.state.onDidChange(() => this._scheduleEmit());
    this._repoWatchers.set(key, sub);
  }

  _scheduleEmit() {
    if (this._debounceTimer) clearTimeout(this._debounceTimer);
    this._debounceTimer = setTimeout(() => {
      this._onDidChangeStatus.fire();
    }, 150);
  }

  /**
   * Find an active vscode.git Repository matching exact root or closest ancestor of targetPath.
   * @param {string} targetPath
   */
  _findRepository(targetPath) {
    if (!this._gitApi || !Array.isArray(this._gitApi.repositories) || !targetPath) {
      return null;
    }

    const normTarget = normalizeFsPath(targetPath);
    let bestRepo = null;
    let bestLen = -1;

    for (const repo of this._gitApi.repositories) {
      if (!repo || !repo.rootUri) continue;
      const repoRoot = normalizeFsPath(repo.rootUri.fsPath);
      if (pathsEqual(repoRoot, normTarget)) {
        return repo;
      }
      if (isPathInside(normTarget, repoRoot) && repoRoot.length > bestLen) {
        bestRepo = repo;
        bestLen = repoRoot.length;
      }
    }
    return bestRepo;
  }

  /**
   * Compute Git branch and change counts scoped specifically to a UPM package's resolvedPath.
   * @param {any} pkg
   */
  getPackageGitStatus(pkg) {
    if (!pkg || pkg.isReadOnly || !pkg.gitRepoRoot) {
      return null;
    }

    const repo = this._findRepository(pkg.gitRepoRoot) || this._findRepository(pkg.resolvedPath);
    const repoRoot = repo ? normalizeFsPath(repo.rootUri.fsPath) : normalizeFsPath(pkg.gitRepoRoot);
    const isMonorepoSubfolder = !pathsEqual(repoRoot, pkg.resolvedPath);

    if (!repo || !repo.state) {
      return {
        hasRepo: true,
        isLoaded: false,
        repoRoot,
        isMonorepoSubfolder,
        branch: null,
        ahead: 0,
        behind: 0,
        workingCount: 0,
        stagedCount: 0,
        mergeCount: 0,
        totalPackageChanges: 0,
        totalRepoChanges: 0
      };
    }

    const head = repo.state.HEAD || null;
    const branch = head ? head.name || (head.commit ? head.commit.slice(0, 7) : 'HEAD') : 'HEAD';
    const ahead = (head && head.ahead) || 0;
    const behind = (head && head.behind) || 0;

    const workingTree = Array.isArray(repo.state.workingTreeChanges) ? repo.state.workingTreeChanges : [];
    const indexChanges = Array.isArray(repo.state.indexChanges) ? repo.state.indexChanges : [];
    const mergeChanges = Array.isArray(repo.state.mergeChanges) ? repo.state.mergeChanges : [];

    const inPkg = (change) => change && change.uri && isPathInside(change.uri.fsPath, pkg.resolvedPath);

    const workingCount = workingTree.filter(inPkg).length;
    const stagedCount = indexChanges.filter(inPkg).length;
    const mergeCount = mergeChanges.filter(inPkg).length;

    // Deduplicate file paths modified in both index and working tree for clean badge count
    const changedFilesInPkg = new Set();
    for (const c of workingTree) if (inPkg(c)) changedFilesInPkg.add(normalizeFsPath(c.uri.fsPath));
    for (const c of indexChanges) if (inPkg(c)) changedFilesInPkg.add(normalizeFsPath(c.uri.fsPath));
    for (const c of mergeChanges) if (inPkg(c)) changedFilesInPkg.add(normalizeFsPath(c.uri.fsPath));

    const totalRepoChanges = workingTree.length + indexChanges.length + mergeChanges.length;

    return {
      hasRepo: true,
      isLoaded: true,
      repo,
      repoRoot,
      isMonorepoSubfolder,
      branch,
      ahead,
      behind,
      workingCount,
      stagedCount,
      mergeCount,
      totalPackageChanges: changedFilesInPkg.size,
      totalRepoChanges
    };
  }

  async focusScm(pkg) {
    if (pkg && pkg.gitRepoRoot) {
      await this.syncRepositories([pkg.gitRepoRoot]);
    }
    await vscode.commands.executeCommand('workbench.view.scm');
  }

  async stagePackageChanges(pkg) {
    if (!pkg || !pkg.gitRepoRoot) return;
    try {
      await execGit(pkg.gitRepoRoot, ['add', '--', pkg.resolvedPath]);
      const repo = this._findRepository(pkg.gitRepoRoot);
      if (repo && typeof repo.status === 'function') {
        await repo.status();
      }
      this._scheduleEmit();
      vscode.window.showInformationMessage(`Monocle: Staged changes in '${pkg.displayName}'.`);
    } catch (err) {
      vscode.window.showErrorMessage(`Monocle: Failed to stage package changes: ${err.message}`);
    }
  }

  async unstagePackageChanges(pkg) {
    if (!pkg || !pkg.gitRepoRoot) return;
    try {
      await execGit(pkg.gitRepoRoot, ['reset', 'HEAD', '--', pkg.resolvedPath]);
      const repo = this._findRepository(pkg.gitRepoRoot);
      if (repo && typeof repo.status === 'function') {
        await repo.status();
      }
      this._scheduleEmit();
      vscode.window.showInformationMessage(`Monocle: Unstaged changes in '${pkg.displayName}'.`);
    } catch (err) {
      vscode.window.showErrorMessage(`Monocle: Failed to unstage package changes: ${err.message}`);
    }
  }

  openTerminalAtRepoRoot(pkg) {
    if (!pkg || !pkg.gitRepoRoot) return;
    const repoName = path.basename(pkg.gitRepoRoot);
    const terminal = vscode.window.createTerminal({
      name: `Git: ${repoName}`,
      cwd: pkg.gitRepoRoot
    });
    terminal.show();
  }

  async checkoutBranch(pkg) {
    if (!pkg || !pkg.gitRepoRoot) return;
    const repo = this._findRepository(pkg.gitRepoRoot);
    if (repo) {
      await vscode.commands.executeCommand('git.checkout', repo.rootUri);
    } else {
      vscode.window.showWarningMessage('Monocle: Git repository is not yet loaded in VS Code Source Control.');
    }
  }

  async pullRepository(pkg) {
    if (!pkg || !pkg.gitRepoRoot) return;
    const repo = this._findRepository(pkg.gitRepoRoot);
    if (repo && typeof repo.pull === 'function') {
      try {
        await repo.pull();
        vscode.window.showInformationMessage(`Monocle: Pulled latest changes for '${path.basename(pkg.gitRepoRoot)}'.`);
      } catch (err) {
        vscode.window.showErrorMessage(`Monocle: Git pull failed: ${err.message}`);
      }
    } else if (repo) {
      await vscode.commands.executeCommand('git.pull', repo.rootUri);
    }
  }

  async pushRepository(pkg) {
    if (!pkg || !pkg.gitRepoRoot) return;
    const repo = this._findRepository(pkg.gitRepoRoot);
    if (repo && typeof repo.push === 'function') {
      try {
        await repo.push();
        vscode.window.showInformationMessage(`Monocle: Pushed '${path.basename(pkg.gitRepoRoot)}'.`);
      } catch (err) {
        vscode.window.showErrorMessage(`Monocle: Git push failed: ${err.message}`);
      }
    } else if (repo) {
      await vscode.commands.executeCommand('git.push', repo.rootUri);
    }
  }

  dispose() {
    if (this._debounceTimer) clearTimeout(this._debounceTimer);
    for (const d of this._repoWatchers.values()) d.dispose();
    this._repoWatchers.clear();
    for (const d of this._disposables) d.dispose();
    this._disposables = [];
    this._onDidChangeStatus.dispose();
  }
}

module.exports = {
  GitBridge
};
