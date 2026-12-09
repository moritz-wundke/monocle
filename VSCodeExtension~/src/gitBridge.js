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

function unquoteGitPath(raw) {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  return trimmed;
}

/**
 * Parse `git status --porcelain=v1 -b -uall` output into branch + file change lists.
 * @param {string} repoRoot
 * @param {string} stdout
 */
function parsePorcelainStatus(repoRoot, stdout) {
  let branch = 'HEAD';
  let ahead = 0;
  let behind = 0;
  const workingFiles = [];
  const stagedFiles = [];
  const mergeFiles = [];

  const lines = String(stdout || '').split(/\r?\n/);
  for (const line of lines) {
    if (!line) continue;

    if (line.startsWith('## ')) {
      const header = line.slice(3).trim();
      const noCommitsMatch = /^No commits yet on (.+)$/.exec(header);
      if (noCommitsMatch) {
        branch = noCommitsMatch[1].trim();
        continue;
      }
      if (header.startsWith('HEAD ')) {
        branch = 'HEAD';
        continue;
      }

      const bracketIdx = header.indexOf(' [');
      const branchPart = bracketIdx >= 0 ? header.slice(0, bracketIdx) : header;
      const dotsIdx = branchPart.indexOf('...');
      branch = (dotsIdx >= 0 ? branchPart.slice(0, dotsIdx) : branchPart).trim() || 'HEAD';

      if (bracketIdx >= 0) {
        const meta = header.slice(bracketIdx);
        const aheadMatch = /ahead (\d+)/.exec(meta);
        const behindMatch = /behind (\d+)/.exec(meta);
        if (aheadMatch) ahead = Number(aheadMatch[1]) || 0;
        if (behindMatch) behind = Number(behindMatch[1]) || 0;
      }
      continue;
    }

    if (line.length < 4) continue;
    const x = line[0];
    const y = line[1];
    let relPath = line.slice(3);
    const arrowIdx = relPath.indexOf(' -> ');
    if (arrowIdx >= 0) {
      relPath = relPath.slice(arrowIdx + 4);
    }
    relPath = unquoteGitPath(relPath);
    const absPath = normalizeFsPath(path.join(repoRoot, relPath));

    const isUnmerged =
      x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D');
    if (isUnmerged) {
      mergeFiles.push(absPath);
      continue;
    }

    if (x === '?' && y === '?') {
      workingFiles.push(absPath);
      continue;
    }

    if (x !== ' ' && x !== '?') {
      stagedFiles.push(absPath);
    }
    if (y !== ' ' && y !== '?') {
      workingFiles.push(absPath);
    }
  }

  return {
    branch,
    ahead,
    behind,
    workingFiles,
    stagedFiles,
    mergeFiles
  };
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
    /** @type {Map<string, ReturnType<typeof parsePorcelainStatus>>} */
    this._cliStatusCache = new Map();
    /** @type {Set<string>} */
    this._cliRefreshing = new Set();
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
          if (repo && repo.rootUri) {
            this._refreshCliStatusForRepo(normalizeFsPath(repo.rootUri.fsPath));
          }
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
      // Built-in vscode.git unavailable or disabled; direct CLI fallback still works
    }
  }

  /**
   * Register Git repository roots headless in VS Code's Git extension (no .code-workspace folder duplication).
   * @param {string[]} repoRoots
   */
  async syncRepositories(repoRoots) {
    this._desiredRepoRoots = new Set((repoRoots || []).filter(Boolean).map(normalizeFsPath));
    await Promise.all([
      this._openPendingRepositories(),
      this._refreshAllCliStatuses()
    ]);
  }

  /**
   * Called when a file is saved or modified on disk so both vscode.git and CLI status update immediately.
   * @param {string} changedFsPath
   */
  async notifyFileActivity(changedFsPath) {
    if (!changedFsPath) return;
    const normPath = normalizeFsPath(changedFsPath);

    let bestRoot = null;
    let bestLen = -1;
    for (const repoRoot of this._desiredRepoRoots) {
      if (isPathInside(normPath, repoRoot) && repoRoot.length > bestLen) {
        bestRoot = repoRoot;
        bestLen = repoRoot.length;
      }
    }

    if (!bestRoot) return;

    await this._refreshCliStatusForRepo(bestRoot);
    const repo = this._findExactRepository(bestRoot);
    if (repo && typeof repo.status === 'function') {
      try {
        await repo.status();
      } catch {
        // Ignore transient git lock contention
      }
    }
    this._scheduleEmit();
  }

  async _refreshAllCliStatuses() {
    const tasks = [];
    for (const repoRoot of this._desiredRepoRoots) {
      tasks.push(this._refreshCliStatusForRepo(repoRoot));
    }
    await Promise.all(tasks);
  }

  async _refreshCliStatusForRepo(repoRoot) {
    if (!repoRoot || this._cliRefreshing.has(repoRoot)) return;
    this._cliRefreshing.add(repoRoot);
    try {
      const stdout = await execGit(repoRoot, ['status', '--porcelain=v1', '-b', '-uall']);
      const parsed = parsePorcelainStatus(repoRoot, stdout);
      this._cliStatusCache.set(repoRoot, parsed);
      this._scheduleEmit();
    } catch {
      // Non-git path or git binary unavailable
    } finally {
      this._cliRefreshing.delete(repoRoot);
    }
  }

  async _openPendingRepositories() {
    if (!this._gitApi) return;

    const config = vscode.workspace.getConfiguration('monocle');
    if (!config.get('registerGitRepositories', true)) return;

    // Wait for vscode.git initial scan so openRepository calls are not dropped during uninitialized startup
    if (this._gitApi.state && this._gitApi.state !== 'initialized') {
      return;
    }

    for (const repoRoot of this._desiredRepoRoots) {
      // IMPORTANT: Use exact match so nested/submodule repos inside a parent git repo are still opened!
      if (this._hasExactRepository(repoRoot)) continue;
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

    const sub = repo.state.onDidChange(() => {
      this._refreshCliStatusForRepo(key);
      this._scheduleEmit();
    });
    this._repoWatchers.set(key, sub);
  }

  _scheduleEmit() {
    if (this._debounceTimer) clearTimeout(this._debounceTimer);
    this._debounceTimer = setTimeout(() => {
      this._onDidChangeStatus.fire();
    }, 120);
  }

  _findExactRepository(repoRootPath) {
    if (!this._gitApi || !Array.isArray(this._gitApi.repositories) || !repoRootPath) {
      return null;
    }
    const normTarget = normalizeFsPath(repoRootPath);
    for (const repo of this._gitApi.repositories) {
      if (!repo || !repo.rootUri) continue;
      if (pathsEqual(repo.rootUri.fsPath, normTarget)) {
        return repo;
      }
    }
    return null;
  }

  _hasExactRepository(repoRootPath) {
    return Boolean(this._findExactRepository(repoRootPath));
  }

  /**
   * Find an active vscode.git Repository matching exact root or closest ancestor of targetPath.
   * @param {string} targetPath
   */
  _findRepository(targetPath) {
    if (!this._gitApi || !Array.isArray(this._gitApi.repositories) || !targetPath) {
      return null;
    }

    const exact = this._findExactRepository(targetPath);
    if (exact) return exact;

    const normTarget = normalizeFsPath(targetPath);
    let bestRepo = null;
    let bestLen = -1;

    for (const repo of this._gitApi.repositories) {
      if (!repo || !repo.rootUri) continue;
      const repoRoot = normalizeFsPath(repo.rootUri.fsPath);
      if (isPathInside(normTarget, repoRoot) && repoRoot.length > bestLen) {
        bestRepo = repo;
        bestLen = repoRoot.length;
      }
    }
    return bestRepo;
  }

  /**
   * Compute Git branch and change counts scoped specifically to a UPM package's resolvedPath.
   * Uses vscode.git when loaded for the exact repo root, and falls back to direct CLI status otherwise.
   * @param {any} pkg
   */
  getPackageGitStatus(pkg) {
    if (!pkg || pkg.isReadOnly || !pkg.gitRepoRoot) {
      return null;
    }

    const expectedRoot = normalizeFsPath(pkg.gitRepoRoot);
    const repo = this._findExactRepository(expectedRoot);
    const cliStatus = this._cliStatusCache.get(expectedRoot) || null;
    const isMonorepoSubfolder = !pathsEqual(expectedRoot, pkg.resolvedPath);

    if (repo && repo.state && repo.state.HEAD) {
      const head = repo.state.HEAD;
      const branch = head.name || (head.commit ? head.commit.slice(0, 7) : 'HEAD');
      const ahead = head.ahead || 0;
      const behind = head.behind || 0;

      const workingTree = Array.isArray(repo.state.workingTreeChanges) ? repo.state.workingTreeChanges : [];
      const indexChanges = Array.isArray(repo.state.indexChanges) ? repo.state.indexChanges : [];
      const mergeChanges = Array.isArray(repo.state.mergeChanges) ? repo.state.mergeChanges : [];

      const inPkg = (change) => change && change.uri && isPathInside(change.uri.fsPath, pkg.resolvedPath);

      const changedFilesInPkg = new Set();
      for (const c of workingTree) if (inPkg(c)) changedFilesInPkg.add(normalizeFsPath(c.uri.fsPath));
      for (const c of indexChanges) if (inPkg(c)) changedFilesInPkg.add(normalizeFsPath(c.uri.fsPath));
      for (const c of mergeChanges) if (inPkg(c)) changedFilesInPkg.add(normalizeFsPath(c.uri.fsPath));

      // Also union any newly detected CLI changes if vscode.git's watcher hasn't caught up yet
      if (cliStatus) {
        for (const f of cliStatus.workingFiles) if (isPathInside(f, pkg.resolvedPath)) changedFilesInPkg.add(f);
        for (const f of cliStatus.stagedFiles) if (isPathInside(f, pkg.resolvedPath)) changedFilesInPkg.add(f);
        for (const f of cliStatus.mergeFiles) if (isPathInside(f, pkg.resolvedPath)) changedFilesInPkg.add(f);
      }

      const workingCount = workingTree.filter(inPkg).length;
      const stagedCount = indexChanges.filter(inPkg).length;
      const mergeCount = mergeChanges.filter(inPkg).length;
      const totalRepoChanges = Math.max(
        workingTree.length + indexChanges.length + mergeChanges.length,
        cliStatus
          ? cliStatus.workingFiles.length + cliStatus.stagedFiles.length + cliStatus.mergeFiles.length
          : 0
      );

      return {
        hasRepo: true,
        isLoaded: true,
        repo,
        repoRoot: expectedRoot,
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

    if (cliStatus) {
      const inPkgPath = (p) => isPathInside(p, pkg.resolvedPath);
      const workingInPkg = cliStatus.workingFiles.filter(inPkgPath);
      const stagedInPkg = cliStatus.stagedFiles.filter(inPkgPath);
      const mergeInPkg = cliStatus.mergeFiles.filter(inPkgPath);

      const uniqueFiles = new Set([...workingInPkg, ...stagedInPkg, ...mergeInPkg]);
      const totalRepoChanges =
        cliStatus.workingFiles.length + cliStatus.stagedFiles.length + cliStatus.mergeFiles.length;

      return {
        hasRepo: true,
        isLoaded: true,
        repo: repo || null,
        repoRoot: expectedRoot,
        isMonorepoSubfolder,
        branch: cliStatus.branch,
        ahead: cliStatus.ahead,
        behind: cliStatus.behind,
        workingCount: workingInPkg.length,
        stagedCount: stagedInPkg.length,
        mergeCount: mergeInPkg.length,
        totalPackageChanges: uniqueFiles.size,
        totalRepoChanges
      };
    }

    return {
      hasRepo: true,
      isLoaded: false,
      repoRoot: expectedRoot,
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
      await this._refreshCliStatusForRepo(normalizeFsPath(pkg.gitRepoRoot));
      const repo = this._findExactRepository(pkg.gitRepoRoot);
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
      await this._refreshCliStatusForRepo(normalizeFsPath(pkg.gitRepoRoot));
      const repo = this._findExactRepository(pkg.gitRepoRoot);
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
    await this.syncRepositories([pkg.gitRepoRoot]);
    const repo = this._findExactRepository(pkg.gitRepoRoot);
    if (repo) {
      await vscode.commands.executeCommand('git.checkout', repo.rootUri);
    } else {
      vscode.window.showWarningMessage('Monocle: Git repository is not yet loaded in VS Code Source Control.');
    }
  }

  async pullRepository(pkg) {
    if (!pkg || !pkg.gitRepoRoot) return;
    await this.syncRepositories([pkg.gitRepoRoot]);
    const repo = this._findExactRepository(pkg.gitRepoRoot);
    if (repo && typeof repo.pull === 'function') {
      try {
        await repo.pull();
        await this._refreshCliStatusForRepo(normalizeFsPath(pkg.gitRepoRoot));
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
    await this.syncRepositories([pkg.gitRepoRoot]);
    const repo = this._findExactRepository(pkg.gitRepoRoot);
    if (repo && typeof repo.push === 'function') {
      try {
        await repo.push();
        await this._refreshCliStatusForRepo(normalizeFsPath(pkg.gitRepoRoot));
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
  GitBridge,
  parsePorcelainStatus
};
