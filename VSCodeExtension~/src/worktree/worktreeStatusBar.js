'use strict';

const fs = require('fs');
const path = require('path');
const {
  loadWorktreesConfig,
  inspectGitWorktreeState
} = require('./worktreeUtils');
const {
  readGoldenMetaJson,
  countCommitsBetween,
  measureUwtDiskSavingsLazy
} = require('./uwtManager');

/**
 * Compute status bar visibility, label, commit-drift state, and tooltip builder for a Unity project root.
 * Pure Node.js helper (does not require `vscode` runtime) so tests and UI share one implementation.
 *
 * @param {string | null} projectRoot
 */
function computeWorktreeStatusSnapshot(projectRoot) {
  if (!projectRoot) {
    return { visible: false };
  }

  const wtConfig = loadWorktreesConfig(projectRoot);
  if (!wtConfig.enabled) {
    return { visible: false };
  }

  const wtState = inspectGitWorktreeState(projectRoot, { runGitCli: true });
  const nonBareWorktrees = wtState.worktrees.filter((w) => !w.bare);
  const goldenDir = wtState.gitCommonDir
    ? path.join(wtState.gitCommonDir, 'uwt', 'golden')
    : null;
  const goldenExists = Boolean(goldenDir && fs.existsSync(goldenDir));

  if (!goldenExists && nonBareWorktrees.length <= 1) {
    return { visible: false };
  }

  const branchLabel = wtState.branch || 'detached';
  const badge = wtState.isLinkedWorktree
    ? '[CoW]'
    : goldenExists
      ? '[MAIN • CoW]'
      : '[MAIN]';
  const text = `$(git-branch) WT: ${branchLabel} ${badge}`;

  const goldenMeta = wtState.gitCommonDir
    ? readGoldenMetaJson(wtState.gitCommonDir)
    : null;

  let commitsBehind = null;
  const driftThreshold = wtConfig.goldenDriftCommitThreshold;
  if (goldenExists && goldenMeta && goldenMeta.headSha) {
    const mainRoot = wtState.mainWorktreePath || projectRoot;
    commitsBehind =
      wtState.headSha && goldenMeta.headSha === wtState.headSha
        ? 0
        : countCommitsBetween(mainRoot, goldenMeta.headSha, 'HEAD');
  }
  const driftExceeded =
    typeof commitsBehind === 'number' && commitsBehind > driftThreshold;

  const buildTooltip = (measureSummary) => {
    const lines = [
      `Monocle Parallel Unity Worktrees (${nonBareWorktrees.length} active)`,
      `• Branch: ${branchLabel} (${wtState.isLinkedWorktree ? 'Linked Worktree' : 'Main Worktree'})`,
      `• Root Hash: ${wtState.projectRootHash}`
    ];
    if (goldenExists) {
      if (goldenMeta && goldenMeta.seededAtUtc) {
        const shortSha = goldenMeta.headSha
          ? ` @ ${String(goldenMeta.headSha).slice(0, 8)}`
          : '';
        lines.push(`• Golden Snapshot: Seeded ${goldenMeta.seededAtUtc}${shortSha}`);
      } else {
        lines.push('• Golden Snapshot: Present (.git/uwt/golden)');
      }
      if (typeof commitsBehind === 'number') {
        if (commitsBehind === 0) {
          lines.push('• Golden Drift: 0 commits behind HEAD (up to date)');
        } else if (driftExceeded) {
          lines.push(
            `• Golden Drift: ${commitsBehind} commit(s) behind HEAD (exceeds threshold ${driftThreshold} — run uwt seed)`
          );
        } else {
          lines.push(
            `• Golden Drift: ${commitsBehind} commit(s) behind HEAD (threshold: ${driftThreshold})`
          );
        }
      }
    } else {
      lines.push('• Golden Snapshot: Not seeded yet (run uwt seed)');
    }
    if (measureSummary) {
      lines.push(`• CoW Disk Savings: ${measureSummary}`);
    }
    lines.push('', 'Click to Switch, Create, Seed, or Remove Worktrees...');
    return lines.join('\n');
  };

  return {
    visible: true,
    text,
    branchLabel,
    badge,
    nonBareCount: nonBareWorktrees.length,
    isLinkedWorktree: wtState.isLinkedWorktree,
    projectRootHash: wtState.projectRootHash,
    goldenExists,
    goldenMeta,
    commitsBehind,
    driftThreshold,
    driftExceeded,
    buildTooltip
  };
}

/**
 * Conditional status bar pill (`$(git-branch) WT: feat/ai [CoW]`) displayed ONLY when
 * `.git/uwt/golden` exists or `git worktree list` has `> 1` entry.
 * Clicking opens `monocle.uwtOpenWorktree` (Worktree Switcher & Actions).
 */
class WorktreeStatusBarController {
  constructor() {
    const vscode = require('vscode');
    this._projectRoot = null;
    this._disposed = false;
    this._refreshSeq = 0;
    this._item = vscode.window.createStatusBarItem(
      vscode.StatusBarAlignment.Left,
      99
    );
    this._item.command = 'monocle.uwtOpenWorktree';
  }

  /**
   * Bind to current Unity project root and refresh visibility/state.
   * @param {string | null} projectRoot
   */
  setProjectRoot(projectRoot) {
    this._projectRoot = projectRoot || null;
    void this.refresh();
  }

  async refresh() {
    if (this._disposed) return;
    const root = this._projectRoot;
    const seq = ++this._refreshSeq;
    const snap = computeWorktreeStatusSnapshot(root);

    if (!snap.visible) {
      this._item.hide();
      return;
    }

    this._item.text = snap.text;
    this._item.tooltip = snap.buildTooltip(null);
    this._item.show();

    if (snap.goldenExists && root) {
      const savings = await measureUwtDiskSavingsLazy(root);
      if (!this._disposed && this._refreshSeq === seq && savings) {
        this._item.tooltip = snap.buildTooltip(savings);
      }
    }
  }

  dispose() {
    this._disposed = true;
    this._item.dispose();
  }
}

module.exports = {
  computeWorktreeStatusSnapshot,
  WorktreeStatusBarController
};
