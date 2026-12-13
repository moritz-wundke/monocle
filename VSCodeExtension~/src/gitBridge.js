const vscode = require('vscode');
const path = require('path');
const { execFile } = require('child_process');
const {
  normalizeFsPath,
  toPathKey,
  pathsEqual,
  isPathInside,
  hasGitRemote
} = require('./upmIndexLoader');

function execGit(gitBinary, repoRoot, args) {
  return new Promise((resolve, reject) => {
    execFile(
      gitBinary || 'git',
      ['-c', 'core.quotepath=false', '-C', repoRoot, ...args],
      { maxBuffer: 4 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error((stderr || err.message || 'Git command failed').trim()));
          return;
        }
        resolve(stdout);
      }
    );
  });
}

function unquoteGitPath(raw) {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  return trimmed;
}

function parseBranchHeader(header) {
  let branch = 'HEAD';
  let ahead = 0;
  let behind = 0;

  const noCommitsMatch = /^No commits yet on (.+)$/.exec(header);
  if (noCommitsMatch) {
    return { branch: noCommitsMatch[1].trim(), ahead: 0, behind: 0 };
  }
  if (header.startsWith('HEAD ')) {
    return { branch: 'HEAD', ahead: 0, behind: 0 };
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

  return { branch, ahead, behind };
}

/**
 * Parse `git status --porcelain=v1 -b` output (supports both `-z` NUL-delimited and newline-delimited).
 * Cross-platform safe for spaces, Unicode (macOS NFD / UTF-8), and Windows drive paths.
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

  const text = String(stdout || '');
  const isNulDelimited = text.includes('\0');
  const tokens = isNulDelimited ? text.split('\0') : text.split(/\r?\n/);

  for (let i = 0; i < tokens.length; i++) {
    const line = tokens[i];
    if (!line) continue;

    if (line.startsWith('## ')) {
      const parsedHeader = parseBranchHeader(line.slice(3).trim());
      branch = parsedHeader.branch;
      ahead = parsedHeader.ahead;
      behind = parsedHeader.behind;
      continue;
    }

    if (line.length < 4) continue;
    const x = line[0];
    const y = line[1];
    let relPath = line.slice(3);

    if (isNulDelimited) {
      // In -z mode, rename/copy emits `XY dest\0orig\0`; skip the trailing orig token
      if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
        i++;
      }
    } else {
      const arrowIdx = relPath.indexOf(' -> ');
      if (arrowIdx >= 0) {
        relPath = relPath.slice(arrowIdx + 4);
      }
      relPath = unquoteGitPath(relPath);
    }

    // Git outputs forward slashes on all platforms; path.join converts to native OS separators
    const nativeRel = relPath.split('/').join(path.sep);
    const absPath = normalizeFsPath(path.join(repoRoot, nativeRel));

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
    /** @type {any | null} */
    this._unityMonocleConfig = null;
    /** @type {Map<string, { root: string, hasRemote: boolean, isHostProjectRepo: boolean }>} pathKey -> entry */
    this._knownRepoEntries = new Map();
    /** @type {Map<string, string>} pathKey -> normalized fsPath */
    this._desiredRepoRoots = new Map();
    /** @type {Map<string, string>} pathKey -> normalized fsPath */
    this._excludedRepoRoots = new Map();
    /** @type {Set<string>} pathKey */
    this._manuallyOpenedKeys = new Set();
    /** @type {Set<string>} pathKey */
    this._closedOnceByPolicy = new Set();
    /** @type {Set<string>} pathKey */
    this._openingNow = new Set();
    /** @type {Set<string>} pathKey */
    this._closingNow = new Set();
    /** @type {Map<string, vscode.Disposable>} pathKey -> disposable */
    this._repoWatchers = new Map();
    /** @type {Map<string, ReturnType<typeof parsePorcelainStatus>>} pathKey -> status */
    this._cliStatusCache = new Map();
    /** @type {Set<string>} pathKey */
    this._cliRefreshing = new Set();
    /** @type {vscode.Disposable[]} */
    this._disposables = [];
    this._debounceTimer = null;
  }

  _getGitExecutable() {
    if (this._gitApi && this._gitApi.git && typeof this._gitApi.git.path === 'string' && this._gitApi.git.path) {
      return this._gitApi.git.path;
    }
    return 'git';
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
            const normRoot = normalizeFsPath(repo.rootUri.fsPath);
            const key = toPathKey(normRoot);
            if (this._excludedRepoRoots.has(key) && !this._closedOnceByPolicy.has(key)) {
              this._closeExcludedRepositories();
            } else {
              this._refreshCliStatusForRepo(normRoot);
            }
          }
          this._scheduleEmit();
        }),
        this._gitApi.onDidCloseRepository((repo) => {
          const key = toPathKey(repo.rootUri.fsPath);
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
              this._applyRepositoryPolicy();
            }
          })
        );
      }

      for (const repo of this._gitApi.repositories || []) {
        this._watchRepository(repo);
      }

      await this._applyRepositoryPolicy();
    } catch {
      // Built-in vscode.git unavailable or disabled; direct CLI fallback still works
    }
  }

  /**
   * Reset one-shot close/manual-open tracking when Git registration settings are toggled.
   */
  resetPolicyState() {
    this._closedOnceByPolicy.clear();
    this._manuallyOpenedKeys.clear();
  }

  _getEffectiveGitSettings() {
    const config = vscode.workspace.getConfiguration('monocle');

    const regInspect = config.inspect('registerGitRepositories');
    const hasExplicitReg = Boolean(
      regInspect &&
        (regInspect.workspaceFolderValue !== undefined ||
          regInspect.workspaceValue !== undefined ||
          regInspect.globalValue !== undefined)
    );
    const registerGitRepositories = hasExplicitReg
      ? Boolean(config.get('registerGitRepositories', true))
      : this._unityMonocleConfig &&
          typeof this._unityMonocleConfig.registerGitRepositories === 'boolean'
        ? this._unityMonocleConfig.registerGitRepositories
        : Boolean(config.get('registerGitRepositories', true));

    const noRemoteInspect = config.inspect('registerGitRepositoriesWithoutRemotes');
    const hasExplicitNoRemote = Boolean(
      noRemoteInspect &&
        (noRemoteInspect.workspaceFolderValue !== undefined ||
          noRemoteInspect.workspaceValue !== undefined ||
          noRemoteInspect.globalValue !== undefined)
    );
    const registerGitRepositoriesWithoutRemotes = hasExplicitNoRemote
      ? Boolean(config.get('registerGitRepositoriesWithoutRemotes', false))
      : this._unityMonocleConfig &&
          typeof this._unityMonocleConfig.registerGitRepositoriesWithoutRemotes === 'boolean'
        ? this._unityMonocleConfig.registerGitRepositoriesWithoutRemotes
        : Boolean(config.get('registerGitRepositoriesWithoutRemotes', false));

    return {
      registerGitRepositories,
      registerGitRepositoriesWithoutRemotes
    };
  }

  _recomputeDesiredAndExcluded() {
    this._desiredRepoRoots.clear();
    this._excludedRepoRoots.clear();

    const {
      registerGitRepositories,
      registerGitRepositoriesWithoutRemotes
    } = this._getEffectiveGitSettings();

    for (const [key, entry] of this._knownRepoEntries.entries()) {
      const manuallyOpened = this._manuallyOpenedKeys.has(key);
      if (manuallyOpened) {
        this._desiredRepoRoots.set(key, entry.root);
        continue;
      }

      const eligibleByRemote =
        entry.hasRemote || registerGitRepositoriesWithoutRemotes || entry.isHostProjectRepo;

      if (registerGitRepositories && eligibleByRemote) {
        this._desiredRepoRoots.set(key, entry.root);
      } else if (!eligibleByRemote && !entry.isHostProjectRepo) {
        this._excludedRepoRoots.set(key, entry.root);
      }
    }
  }

  async _applyRepositoryPolicy() {
    this._recomputeDesiredAndExcluded();
    await Promise.all([this._openPendingRepositories(), this._closeExcludedRepositories()]);
  }

  /**
   * Synchronize writable UPM package Git repositories from the loaded UPM index,
   * opening eligible repositories and keeping remote-less package repositories out of Source Control when configured.
   * @param {any} indexData
   */
  async syncFromIndex(indexData) {
    const nextUnityCfg = (indexData && indexData.monocleConfig) || null;
    const prevReg =
      this._unityMonocleConfig && this._unityMonocleConfig.registerGitRepositories;
    const prevNoRemote =
      this._unityMonocleConfig && this._unityMonocleConfig.registerGitRepositoriesWithoutRemotes;
    const nextReg = nextUnityCfg && nextUnityCfg.registerGitRepositories;
    const nextNoRemote = nextUnityCfg && nextUnityCfg.registerGitRepositoriesWithoutRemotes;
    if (prevReg !== nextReg || prevNoRemote !== nextNoRemote) {
      this._closedOnceByPolicy.clear();
    }
    this._unityMonocleConfig = nextUnityCfg;

    this._knownRepoEntries.clear();
    const details = (indexData && indexData.gitRepositoryDetails) || null;
    if (Array.isArray(details)) {
      for (const item of details) {
        if (!item || !item.root) continue;
        const norm = normalizeFsPath(item.root);
        const key = toPathKey(norm);
        this._knownRepoEntries.set(key, {
          root: norm,
          hasRemote: Boolean(item.hasRemote),
          isHostProjectRepo: Boolean(item.isHostProjectRepo)
        });
      }
    } else if (indexData && Array.isArray(indexData.gitRepositories)) {
      const hostRoot = indexData.hostGitRepoRoot || null;
      for (const raw of indexData.gitRepositories) {
        if (!raw) continue;
        const norm = normalizeFsPath(raw);
        const key = toPathKey(norm);
        this._knownRepoEntries.set(key, {
          root: norm,
          hasRemote: hasGitRemote(norm),
          isHostProjectRepo: Boolean(hostRoot && pathsEqual(norm, hostRoot))
        });
      }
    }

    this._recomputeDesiredAndExcluded();
    await Promise.all([this._applyRepositoryPolicy(), this._refreshAllCliStatuses()]);
  }

  /**
   * Register Git repository roots headless in VS Code's Git extension (no .code-workspace folder duplication).
   * @param {string[]} repoRoots
   */
  async syncRepositories(repoRoots) {
    this._knownRepoEntries.clear();
    for (const raw of repoRoots || []) {
      if (!raw) continue;
      const norm = normalizeFsPath(raw);
      this._knownRepoEntries.set(toPathKey(norm), {
        root: norm,
        hasRemote: hasGitRemote(norm),
        isHostProjectRepo: false
      });
    }
    await Promise.all([this._applyRepositoryPolicy(), this._refreshAllCliStatuses()]);
  }

  /**
   * Explicitly open a specific package's Git repository on user request (e.g. "Git: Show in Source Control"),
   * even if remote-less repositories are hidden by default.
   * @param {string} repoRoot
   */
  async openRepositoryExplicit(repoRoot) {
    if (!repoRoot) return;
    const norm = normalizeFsPath(repoRoot);
    const key = toPathKey(norm);
    this._manuallyOpenedKeys.add(key);
    this._closedOnceByPolicy.delete(key);
    if (!this._knownRepoEntries.has(key)) {
      this._knownRepoEntries.set(key, {
        root: norm,
        hasRemote: hasGitRemote(norm),
        isHostProjectRepo: false
      });
    }
    this._recomputeDesiredAndExcluded();
    await Promise.all([
      this._openPendingRepositories(true),
      this._refreshCliStatusForRepo(norm)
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
    for (const entry of this._knownRepoEntries.values()) {
      if (isPathInside(normPath, entry.root) && entry.root.length > bestLen) {
        bestRoot = entry.root;
        bestLen = entry.root.length;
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
    for (const entry of this._knownRepoEntries.values()) {
      tasks.push(this._refreshCliStatusForRepo(entry.root));
    }
    await Promise.all(tasks);
  }

  async _verifyHasRemoteViaCli(repoRoot) {
    if (hasGitRemote(repoRoot)) {
      return true;
    }
    try {
      const stdout = await execGit(this._getGitExecutable(), repoRoot, ['remote']);
      return String(stdout || '').trim().length > 0;
    } catch {
      return false;
    }
  }

  async _refreshCliStatusForRepo(repoRoot) {
    if (!repoRoot) return;
    const key = toPathKey(repoRoot);
    if (this._cliRefreshing.has(key)) return;

    this._cliRefreshing.add(key);
    try {
      const [stdout, cliHasRemote] = await Promise.all([
        execGit(this._getGitExecutable(), repoRoot, [
          'status',
          '--porcelain=v1',
          '-b',
          '-z',
          '-uall'
        ]),
        this._verifyHasRemoteViaCli(repoRoot)
      ]);
      const parsed = parsePorcelainStatus(repoRoot, stdout);
      this._cliStatusCache.set(key, parsed);

      const entry = this._knownRepoEntries.get(key);
      if (entry && entry.hasRemote !== cliHasRemote) {
        entry.hasRemote = cliHasRemote;
        if (!cliHasRemote) {
          this._closedOnceByPolicy.delete(key);
        }
        this._applyRepositoryPolicy();
      }

      this._scheduleEmit();
    } catch {
      // Non-git path or git binary unavailable
    } finally {
      this._cliRefreshing.delete(key);
    }
  }

  async _openPendingRepositories(allowWhenRegisterDisabled = false) {
    if (!this._gitApi) return;

    const { registerGitRepositories } = this._getEffectiveGitSettings();
    if (!registerGitRepositories && !allowWhenRegisterDisabled) return;

    if (this._gitApi.state && this._gitApi.state !== 'initialized') {
      return;
    }

    for (const [key, repoRoot] of this._desiredRepoRoots.entries()) {
      if (!registerGitRepositories && !this._manuallyOpenedKeys.has(key)) continue;
      if (this._hasExactRepository(repoRoot)) continue;
      if (this._openingNow.has(key)) continue;

      this._openingNow.add(key);
      try {
        const repo = await this._gitApi.openRepository(vscode.Uri.file(repoRoot));
        if (repo) {
          this._watchRepository(repo);
        }
      } catch {
        // Ignore non-git or inaccessible paths
      } finally {
        this._openingNow.delete(key);
      }
    }
    this._scheduleEmit();
  }

  async _closeExcludedRepositories() {
    if (!this._gitApi) return;

    for (const [key, repoRoot] of this._excludedRepoRoots.entries()) {
      if (this._closedOnceByPolicy.has(key) || this._closingNow.has(key)) continue;
      if (!this._findExactRepository(repoRoot)) continue;

      const actuallyHasRemote = await this._verifyHasRemoteViaCli(repoRoot);
      if (actuallyHasRemote) {
        const entry = this._knownRepoEntries.get(key);
        if (entry) {
          entry.hasRemote = true;
          this._recomputeDesiredAndExcluded();
        }
        continue;
      }

      if (this._closedOnceByPolicy.has(key) || this._closingNow.has(key)) continue;
      const liveRepo = this._findExactRepository(repoRoot);
      if (!liveRepo || !liveRepo.rootUri) continue;

      this._closingNow.add(key);
      this._closedOnceByPolicy.add(key);
      try {
        await vscode.commands.executeCommand('git.close', liveRepo.rootUri);
      } catch {
        // Ignore if git.close fails
      } finally {
        this._closingNow.delete(key);
      }
    }
    this._scheduleEmit();
  }

  _watchRepository(repo) {
    if (!repo || !repo.rootUri || !repo.state) return;
    const normRoot = normalizeFsPath(repo.rootUri.fsPath);
    const key = toPathKey(normRoot);
    if (this._repoWatchers.has(key)) return;

    const sub = repo.state.onDidChange(() => {
      this._refreshCliStatusForRepo(normRoot);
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
    for (const repo of this._gitApi.repositories) {
      if (!repo || !repo.rootUri) continue;
      if (pathsEqual(repo.rootUri.fsPath, repoRootPath)) {
        return repo;
      }
    }
    return null;
  }

  _hasExactRepository(repoRootPath) {
    return Boolean(this._findExactRepository(repoRootPath));
  }

  /**
   * Compute Git branch and change counts scoped specifically to a UPM package's resolvedPath.
   * Uses case-aware path keys so Windows (C:\ vs c:\), macOS (APFS), and Linux all match reliably.
   * @param {any} pkg
   */
  getPackageGitStatus(pkg) {
    if (!pkg || pkg.isReadOnly || !pkg.gitRepoRoot) {
      return null;
    }

    const expectedRoot = normalizeFsPath(pkg.gitRepoRoot);
    const repoKey = toPathKey(expectedRoot);
    const knownEntry = this._knownRepoEntries.get(repoKey);
    const repo = this._findExactRepository(expectedRoot);
    const hasRemote = knownEntry
      ? knownEntry.hasRemote
      : Boolean(
          (repo && repo.state && Array.isArray(repo.state.remotes) && repo.state.remotes.length > 0) ||
            pkg.gitHasRemote
        );
    const cliStatus = this._cliStatusCache.get(repoKey) || null;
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

      const changedKeysInPkg = new Set();
      for (const c of workingTree) if (inPkg(c)) changedKeysInPkg.add(toPathKey(c.uri.fsPath));
      for (const c of indexChanges) if (inPkg(c)) changedKeysInPkg.add(toPathKey(c.uri.fsPath));
      for (const c of mergeChanges) if (inPkg(c)) changedKeysInPkg.add(toPathKey(c.uri.fsPath));

      if (cliStatus) {
        for (const f of cliStatus.workingFiles) if (isPathInside(f, pkg.resolvedPath)) changedKeysInPkg.add(toPathKey(f));
        for (const f of cliStatus.stagedFiles) if (isPathInside(f, pkg.resolvedPath)) changedKeysInPkg.add(toPathKey(f));
        for (const f of cliStatus.mergeFiles) if (isPathInside(f, pkg.resolvedPath)) changedKeysInPkg.add(toPathKey(f));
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
        hasRemote,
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
        totalPackageChanges: changedKeysInPkg.size,
        totalRepoChanges
      };
    }

    if (cliStatus) {
      const inPkgPath = (p) => isPathInside(p, pkg.resolvedPath);
      const workingInPkg = cliStatus.workingFiles.filter(inPkgPath);
      const stagedInPkg = cliStatus.stagedFiles.filter(inPkgPath);
      const mergeInPkg = cliStatus.mergeFiles.filter(inPkgPath);

      const uniqueKeys = new Set(
        [...workingInPkg, ...stagedInPkg, ...mergeInPkg].map(toPathKey)
      );
      const totalRepoChanges =
        cliStatus.workingFiles.length + cliStatus.stagedFiles.length + cliStatus.mergeFiles.length;

      return {
        hasRepo: true,
        hasRemote,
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
        totalPackageChanges: uniqueKeys.size,
        totalRepoChanges
      };
    }

    return {
      hasRepo: true,
      hasRemote,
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
      await this.openRepositoryExplicit(pkg.gitRepoRoot);
    }
    await vscode.commands.executeCommand('workbench.view.scm');
  }

  async stagePackageChanges(pkg) {
    if (!pkg || !pkg.gitRepoRoot) return;
    try {
      await execGit(this._getGitExecutable(), pkg.gitRepoRoot, ['add', '--', pkg.resolvedPath]);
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
      await execGit(this._getGitExecutable(), pkg.gitRepoRoot, ['reset', 'HEAD', '--', pkg.resolvedPath]);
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
    await this.openRepositoryExplicit(pkg.gitRepoRoot);
    const repo = this._findExactRepository(pkg.gitRepoRoot);
    if (repo) {
      await vscode.commands.executeCommand('git.checkout', repo.rootUri);
    } else {
      vscode.window.showWarningMessage('Monocle: Git repository is not yet loaded in VS Code Source Control.');
    }
  }

  async pullRepository(pkg) {
    if (!pkg || !pkg.gitRepoRoot) return;
    await this.openRepositoryExplicit(pkg.gitRepoRoot);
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
    await this.openRepositoryExplicit(pkg.gitRepoRoot);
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
