const {
  parseCSharpUnityDocument,
  findEnclosingClassAtLine
} = require('./csharpAnalyzer');
const { ProjectSettingsCache } = require('./projectSettingsParser');

/**
 * Determine if the cursor sits inside a string literal passed to a known Unity magic-string API,
 * returning `{ kind, stringInnerStartCol, stringInnerEndCol } | null`.
 *
 * Supported kinds:
 *  - `'tag'`: `CompareTag("|")`, `FindWithTag("|")`, `FindGameObjectsWithTag("|")`, `.tag == "|"` / `.tag = "|"`
 *  - `'layer'`: `LayerMask.NameToLayer("|")`, `LayerMask.GetMask("|", "|")`
 *  - `'sortingLayer'`: `SortingLayer.NameToID("|")`, `.sortingLayerName = "|"`
 *  - `'scene'`: `SceneManager.LoadScene("|")`, `LoadSceneAsync("|")`, `UnloadSceneAsync("|")`, `GetSceneByName("|")`
 *  - `'inputAxis'`: `Input.GetAxis("|")`, `GetAxisRaw("|")`, `GetButton("|")`, `GetButtonDown("|")`, `GetButtonUp("|")`
 *  - `'coroutine'`: `StartCoroutine("|")`, `StopCoroutine("|")`
 *  - `'invoke'`: `Invoke("|")`, `InvokeRepeating("|")`, `CancelInvoke("|")`, `IsInvoking("|")`
 */
function detectMagicStringAtColumn(lineText, cursorCol) {
  if (!lineText || cursorCol <= 0) return null;

  // Locate enclosing string literal `"..."` on this line
  let inStr = false;
  let strOpenIdx = -1;
  for (let i = 0; i < lineText.length; i++) {
    const ch = lineText[i];
    if (ch === '\\' && inStr) {
      i++;
      continue;
    }
    if (ch === '"') {
      if (!inStr) {
        inStr = true;
        strOpenIdx = i;
      } else {
        if (cursorCol > strOpenIdx && cursorCol <= i) {
          return classifyPrefixBeforeQuote(lineText.slice(0, strOpenIdx), strOpenIdx + 1, i);
        }
        inStr = false;
        strOpenIdx = -1;
      }
    }
  }

  // Handle unclosed string literal while user is actively typing `"|`
  if (inStr && strOpenIdx >= 0 && cursorCol > strOpenIdx) {
    return classifyPrefixBeforeQuote(
      lineText.slice(0, strOpenIdx),
      strOpenIdx + 1,
      cursorCol
    );
  }

  return null;
}

function classifyPrefixBeforeQuote(prefix, innerStartCol, innerEndCol) {
  const span = { stringInnerStartCol: innerStartCol, stringInnerEndCol: innerEndCol };

  if (
    /\b(?:CompareTag|FindWithTag|FindGameObjectsWithTag)\s*\(\s*$/.test(prefix) ||
    /\.tag\s*(?:==|!=|=)\s*$/.test(prefix)
  ) {
    return { kind: 'tag', ...span };
  }

  if (
    /\bLayerMask\s*\.\s*NameToLayer\s*\(\s*$/.test(prefix) ||
    /\bLayerMask\s*\.\s*GetMask\s*\([^)]*$/.test(prefix)
  ) {
    return { kind: 'layer', ...span };
  }

  if (
    /\bSortingLayer\s*\.\s*NameToID\s*\(\s*$/.test(prefix) ||
    /\.sortingLayerName\s*(?:==|!=|=)\s*$/.test(prefix)
  ) {
    return { kind: 'sortingLayer', ...span };
  }

  if (
    /\bSceneManager\s*\.\s*(?:LoadScene|LoadSceneAsync|UnloadSceneAsync|GetSceneByName)\s*\(\s*$/.test(
      prefix
    )
  ) {
    return { kind: 'scene', ...span };
  }

  if (
    /\bInput\s*\.\s*(?:GetAxis|GetAxisRaw|GetButton|GetButtonDown|GetButtonUp)\s*\(\s*$/.test(
      prefix
    )
  ) {
    return { kind: 'inputAxis', ...span };
  }

  if (/\b(?:StartCoroutine|StopCoroutine)\s*\(\s*$/.test(prefix)) {
    return { kind: 'coroutine', ...span };
  }

  if (/\b(?:Invoke|InvokeRepeating|CancelInvoke|IsInvoking)\s*\(\s*$/.test(prefix)) {
    return { kind: 'invoke', ...span };
  }

  return null;
}

class UnityMagicStringsCompletionProvider {
  /**
   * @param {() => string | null} getProjectRoot
   */
  constructor(getProjectRoot) {
    this._getProjectRoot = getProjectRoot;
    this._settingsCache = new ProjectSettingsCache();
  }

  provideCompletionItems(document, position) {
    const vscode = require('vscode');
    const enabled = vscode.workspace
      .getConfiguration('monocle')
      .get('csharp.magicStringCompletions', true);
    if (!enabled) return null;

    const lineText = document.lineAt(position.line).text;
    const ctx = detectMagicStringAtColumn(lineText, position.character);
    if (!ctx) return null;

    const replaceRange = new vscode.Range(
      new vscode.Position(position.line, ctx.stringInnerStartCol),
      new vscode.Position(position.line, ctx.stringInnerEndCol)
    );

    const projectRoot = this._getProjectRoot();

    switch (ctx.kind) {
      case 'tag': {
        const { tags } = this._settingsCache.getTagManager(projectRoot);
        return tags.map((tag, idx) => {
          const item = new vscode.CompletionItem(tag, vscode.CompletionItemKind.Constant);
          item.range = replaceRange;
          item.detail = idx < 7 ? 'Unity Built-in Tag' : 'Project Tag (TagManager.asset)';
          item.sortText = String(idx).padStart(3, '0');
          return item;
        });
      }

      case 'layer': {
        const { layers } = this._settingsCache.getTagManager(projectRoot);
        return layers.map((layer) => {
          const item = new vscode.CompletionItem(layer.name, vscode.CompletionItemKind.Constant);
          item.range = replaceRange;
          item.detail = `Layer ${layer.index} (TagManager.asset)`;
          item.sortText = String(layer.index).padStart(2, '0');
          return item;
        });
      }

      case 'sortingLayer': {
        const { sortingLayers } = this._settingsCache.getTagManager(projectRoot);
        return sortingLayers.map((sl, idx) => {
          const item = new vscode.CompletionItem(sl, vscode.CompletionItemKind.Constant);
          item.range = replaceRange;
          item.detail = 'Sorting Layer (TagManager.asset)';
          item.sortText = String(idx).padStart(2, '0');
          return item;
        });
      }

      case 'scene': {
        const { scenes } = this._settingsCache.getBuildSettings(projectRoot);
        return scenes.map((sc, idx) => {
          const item = new vscode.CompletionItem(sc.name, vscode.CompletionItemKind.File);
          item.range = replaceRange;
          item.detail = sc.enabled
            ? `Build Index ${sc.buildIndex} • ${sc.path}`
            : `(Disabled in Build Settings) • ${sc.path}`;
          item.sortText = `${sc.enabled ? '0' : '1'}_${String(idx).padStart(3, '0')}`;
          return item;
        });
      }

      case 'inputAxis': {
        const { axes } = this._settingsCache.getInputAxes(projectRoot);
        return axes.map((ax, idx) => {
          const item = new vscode.CompletionItem(ax, vscode.CompletionItemKind.Constant);
          item.range = replaceRange;
          item.detail = 'Input Axis (InputManager.asset)';
          item.sortText = String(idx).padStart(3, '0');
          return item;
        });
      }

      case 'coroutine': {
        const parsed = parseCSharpUnityDocument(document.getText());
        const cls = findEnclosingClassAtLine(parsed, position.line);
        if (!cls) return [];
        return cls.methods
          .filter((m) => !m.isStatic && /IEnumerator$/i.test(m.returnType))
          .map((m) => {
            const item = new vscode.CompletionItem(m.name, vscode.CompletionItemKind.Method);
            item.range = replaceRange;
            item.detail = `Coroutine (${m.returnType} ${cls.name}.${m.name})`;
            return item;
          });
      }

      case 'invoke': {
        const parsed = parseCSharpUnityDocument(document.getText());
        const cls = findEnclosingClassAtLine(parsed, position.line);
        if (!cls) return [];
        return cls.methods
          .filter((m) => !m.isStatic && m.returnType === 'void')
          .map((m) => {
            const item = new vscode.CompletionItem(m.name, vscode.CompletionItemKind.Method);
            item.range = replaceRange;
            item.detail = `Method (void ${cls.name}.${m.name})`;
            return item;
          });
      }

      default:
        return null;
    }
  }
}

module.exports = {
  detectMagicStringAtColumn,
  UnityMagicStringsCompletionProvider
};
