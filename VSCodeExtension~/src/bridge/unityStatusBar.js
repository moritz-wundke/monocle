const vscode = require('vscode');

/**
 * Rider-style color-coded Unity connection indicator + Play / Pause / Step toolbar in the status bar.
 */
class UnityStatusBarController {
  /**
   * @param {import('./unityBridgeClient').UnityBridgeClient} bridgeClient
   */
  constructor(bridgeClient) {
    this._bridge = bridgeClient;
    this._isVisible = false;

    this._connItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 98);
    this._playItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 97);
    this._pauseItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 96);
    this._stepItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 95);

    this._onConnChanged = () => this.render();
    this._bridge.on('connectionChanged', this._onConnChanged);
  }

  setWorkspaceActive(isUnityWorkspace) {
    this._isVisible = Boolean(isUnityWorkspace);
    this.render();
  }

  render() {
    if (!this._isVisible) {
      this._connItem.hide();
      this._playItem.hide();
      this._pauseItem.hide();
      this._stepItem.hide();
      return;
    }

    const status = this._bridge.getStatus();
    const state = this._bridge.getUnityState();
    const shortVer = state.unityVersion
      ? state.unityVersion.split('.').slice(0, 2).join('.')
      : '';

    if (status === 'offline') {
      this._connItem.text = '$(circle-slash) Unity Offline';
      this._connItem.tooltip =
        'Unity Editor is not connected. Open this project in Unity (or click to retry connection).';
      this._connItem.command = 'monocle.unityReconnect';
      this._connItem.color = new vscode.ThemeColor('descriptionForeground');
      this._connItem.backgroundColor = undefined;
      this._connItem.show();

      this._playItem.hide();
      this._pauseItem.hide();
      this._stepItem.hide();
      return;
    }

    if (status === 'connecting' || status === 'reloading' || state.isCompiling || state.isUpdating) {
      const label = state.isCompiling
        ? 'Unity Compiling...'
        : status === 'reloading'
          ? 'Unity Reloading...'
          : 'Unity Connecting...';
      this._connItem.text = `$(sync~spin) ${label}`;
      this._connItem.tooltip = 'Unity Editor is compiling scripts or reloading domain';
      this._connItem.command = 'monocle.focusUnityConsole';
      this._connItem.color = new vscode.ThemeColor('charts.yellow');
      this._connItem.backgroundColor = undefined;
      this._connItem.show();

      this._playItem.hide();
      this._pauseItem.hide();
      this._stepItem.hide();
      return;
    }

    // Connected & idle/playing
    if (state.scriptCompilationFailed) {
      this._connItem.text = `$(error) Unity${shortVer ? ` ${shortVer}` : ''} (Compile Errors)`;
      this._connItem.tooltip =
        'Unity Editor has C# script compilation errors — Click to view Unity Console';
      this._connItem.command = 'monocle.focusUnityConsole';
      this._connItem.color = new vscode.ThemeColor('statusBarItem.errorForeground');
      this._connItem.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
    } else {
      this._connItem.text = `$(pass-filled) Unity${shortVer ? ` ${shortVer}` : ''}`;
      this._connItem.tooltip =
        'Connected to Unity Editor — Click to Refresh Assets & Regenerate .csproj Files';
      this._connItem.command = 'monocle.unityRefresh';
      this._connItem.color = new vscode.ThemeColor('testing.iconPassed');
      this._connItem.backgroundColor = undefined;
    }
    this._connItem.show();

    if (state.isPlaying) {
      this._playItem.text = '$(debug-stop) Stop';
      this._playItem.tooltip = 'Exit Unity Play Mode';
      this._playItem.color = new vscode.ThemeColor('statusBarItem.warningForeground');
      this._playItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    } else {
      this._playItem.text = '$(play) Play';
      this._playItem.tooltip = 'Enter Unity Play Mode';
      this._playItem.color = new vscode.ThemeColor('charts.blue');
      this._playItem.backgroundColor = undefined;
    }
    this._playItem.command = 'monocle.unityTogglePlay';
    this._playItem.show();

    if (state.isPaused) {
      this._pauseItem.text = '$(debug-continue) Paused';
      this._pauseItem.tooltip = 'Unpause Unity Editor';
      this._pauseItem.color = new vscode.ThemeColor('statusBarItem.warningForeground');
      this._pauseItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    } else {
      this._pauseItem.text = '$(debug-pause)';
      this._pauseItem.tooltip = 'Pause Unity Editor';
      this._pauseItem.color = new vscode.ThemeColor('charts.blue');
      this._pauseItem.backgroundColor = undefined;
    }
    this._pauseItem.command = 'monocle.unityTogglePause';
    this._pauseItem.show();

    if (state.isPlaying) {
      this._stepItem.text = '$(debug-step-over)';
      this._stepItem.tooltip = 'Step Single Frame in Unity Editor';
      this._stepItem.command = 'monocle.unityStep';
      this._stepItem.color = new vscode.ThemeColor('charts.blue');
      this._stepItem.backgroundColor = undefined;
      this._stepItem.show();
    } else {
      this._stepItem.hide();
    }
  }

  dispose() {
    this._bridge.removeListener('connectionChanged', this._onConnChanged);
    this._connItem.dispose();
    this._playItem.dispose();
    this._pauseItem.dispose();
    this._stepItem.dispose();
  }
}

module.exports = {
  UnityStatusBarController
};
