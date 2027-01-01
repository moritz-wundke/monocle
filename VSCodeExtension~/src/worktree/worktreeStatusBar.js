'use strict';

const fs = require('fs');
const path = require('path');
const vscode = require('vscode');
const {
  loadWorktreesConfig,
  inspectGitWorktreeState
} = require('./worktreeUtils');
const {
  readGoldenMetaJson,
  measureUwtDiskSavingsLazy
} = require('./uwtManager');

/**
 * Conditional status bar pill (`$(git-branch) WT: feat/ai [CoW]`) displayed ONLY when
 * `.git/uwt/golden` exists or `git worktree list` has `> 1` entry.
 * Clicking opens `monocle.uwtOpenWorktree` (Worktree Switcher & Actions).
 */
class WorktreeStatusBarController {
  constructor() {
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
    if (!root) {
      this._item.hide();
      return;
    }

    const wtConfig = loadWorktreesConfig(root);
    if (!wtConfig.enabled) {
      this._item.hide();
      return;
    }

    const seq = ++this._refreshSeq;
    const wtState = inspectGitWorktreeState(root, { runGitCli: true });
    const nonBareWorktrees = wtState.worktrees.filter((w) => !w.bare);
    const goldenDir = wtState.gitCommonDir
      ? path.join(wtState.gitCommonDir, 'uwt', 'golden')
      : null;
    const goldenExists = Boolean(goldenDir && fs.existsSync(goldenDir));

    if (!goldenExists && nonBareWorktrees.length <= 1) {
      this._item.hide();
      return;
    }

    const branchLabel = wtState.branch || 'detached';
    const badge = wtState.isLinkedWorktree
      ? '[CoW]'
      : goldenExists
        ? '[MAIN • CoW]'
        : '[MAIN]';

    this._item.text = `$(git-branch) WT: ${branchLabel} ${badge}`;

    const goldenMeta = wtState.gitCommonDir
      ? readGoldenMetaJson(wtState.gitCommonDir)
      : null;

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
      } else {
        lines.push('• Golden Snapshot: Not seeded yet (run uwt seed)');
      }
      if (measureSummary) {
        lines.push(`• CoW Disk Savings: ${measureSummary}`);
      }
      lines.push('', 'Click to Switch, Create, Seed, or Remove Worktrees...');
      return lines.join('\n');
    };

    this._item.tooltip = buildTooltip(null);
    this._item.show();

    if (goldenExists) {
      const savings = await measureUwtDiskSavingsLazy(root);
      if (!this._disposed && this._refreshSeq === seq && savings) {
        this._item.tooltip = buildTooltip(savings);
      }
    }
  }

  dispose() {
    this._disposed = true;
    this._item.dispose();
  }
}

module.exports = {
  WorktreeStatusBarController
};
