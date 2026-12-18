const vscode = require('vscode');
const path = require('path');
const {
  parseCSharpUnityDocument,
  findEnclosingClassAtLine,
  findSerializedFieldAtLine,
  planFormerlySerializedAsEdits
} = require('./csharpAnalyzer');
const { isKnownUnityEventMethod } = require('./unityMessages');

function formatAssetUsageSummary(usages, prefixLabel = 'asset usage') {
  const count = usages.length;
  if (count === 0) {
    return `0 ${prefixLabel}s`;
  }

  let scenes = 0;
  let prefabs = 0;
  let assets = 0;
  for (const u of usages) {
    if (u.assetKind === 'scene') scenes++;
    else if (u.assetKind === 'prefab') prefabs++;
    else assets++;
  }

  const breakdown = [];
  if (scenes > 0) breakdown.push(`${scenes} Scene${scenes === 1 ? '' : 's'}`);
  if (prefabs > 0) breakdown.push(`${prefabs} Prefab${prefabs === 1 ? '' : 's'}`);
  if (assets > 0) breakdown.push(`${assets} Asset${assets === 1 ? '' : 's'}`);

  return `${count} ${prefixLabel}${count === 1 ? '' : 's'} (${breakdown.join(', ')})`;
}

/**
 * Provides:
 *  1) Scene / Prefab / Asset YAML Usage CodeLens on `MonoBehaviour`, `ScriptableObject`, `StateMachineBehaviour`,
 *     and `UnityEvent`-bound callback methods (Phase 6.2).
 *  2) Implicit Unity usage CodeLens indicators on Unity event functions & `[RuntimeInitializeOnLoadMethod]` (Phase 7.3).
 *  3) `CodeActionProvider` offering:
 *     - `Rename Serialized Field Safely (Add [FormerlySerializedAs])...` (Phase 6.3)
 *     - `Generate Unity Event Functions...` (Phase 7.2)
 */
class UnityCSharpCodeLensAndActionsProvider {
  /**
   * @param {import('../yaml/yamlUsageIndex').YamlUsageIndex} yamlUsageIndex
   */
  constructor(yamlUsageIndex) {
    this._yamlIndex = yamlUsageIndex;
    this._onDidChangeCodeLenses = new vscode.EventEmitter();
    this.onDidChangeCodeLenses = this._onDidChangeCodeLenses.event;

    this._yamlSub = () => this._onDidChangeCodeLenses.fire();
    this._yamlIndex.on('didChange', this._yamlSub);
  }

  refreshCodeLenses() {
    this._onDidChangeCodeLenses.fire();
  }

  dispose() {
    this._yamlIndex.removeListener('didChange', this._yamlSub);
    this._onDidChangeCodeLenses.dispose();
  }

  // ---------------------------------------------------------------------------
  // CodeLensProvider (YAML Asset Usages + Implicit Unity Usage Indicators)
  // ---------------------------------------------------------------------------
  provideCodeLenses(document) {
    if (!document || document.uri.scheme !== 'file') return [];
    const cfg = vscode.workspace.getConfiguration('monocle');
    const showAssetUsages = cfg.get('yaml.assetUsageCodeLens', true);
    const showImplicitHints = cfg.get('csharp.implicitUsageHints', true);
    if (!showAssetUsages && !showImplicitHints) return [];

    const parsed = parseCSharpUnityDocument(document.getText());
    if (!parsed.classes || parsed.classes.length === 0) return [];

    const lenses = [];
    const scriptGuid = showAssetUsages
      ? this._yamlIndex.getScriptGuid(document.uri.fsPath)
      : null;

    for (const cls of parsed.classes) {
      // 1. Class-level Scene/Prefab/Asset YAML usages
      if (
        showAssetUsages &&
        scriptGuid &&
        (cls.unityRole === 'MonoBehaviour' ||
          cls.unityRole === 'ScriptableObject' ||
          cls.unityRole === 'StateMachineBehaviour')
      ) {
        const usages = this._yamlIndex.getScriptUsagesByGuid(scriptGuid);
        const range = new vscode.Range(
          new vscode.Position(cls.declLine, cls.nameStartChar),
          new vscode.Position(cls.declLine, cls.nameEndChar)
        );
        lenses.push(
          new vscode.CodeLens(range, {
            title: `$(references) ${formatAssetUsageSummary(usages, 'asset usage')}`,
            command: usages.length > 0 ? 'monocle.showYamlUsages' : '',
            arguments:
              usages.length > 0
                ? [
                    {
                      title: `Asset Usages of '${cls.name}'`,
                      usages
                    }
                  ]
                : []
          })
        );
      }

      // 2. Method-level UnityEvent YAML usages & Implicit Unity Event Function hints
      for (const method of cls.methods) {
        const methodRange = new vscode.Range(
          new vscode.Position(method.declLine, method.nameStartChar),
          new vscode.Position(method.declLine, method.nameEndChar)
        );

        if (showAssetUsages && !method.isStatic) {
          const eventUsages = this._yamlIndex.getUnityEventUsages(
            cls.fullName,
            cls.name,
            method.name
          );
          if (eventUsages.length > 0) {
            lenses.push(
              new vscode.CodeLens(methodRange, {
                title: `$(zap) ${formatAssetUsageSummary(eventUsages, 'UnityEvent usage')}`,
                command: 'monocle.showYamlUsages',
                arguments: [
                  {
                    title: `UnityEvent Usages of '${cls.name}.${method.name}()'`,
                    usages: eventUsages
                  }
                ]
              })
            );
          }
        }

        if (showImplicitHints) {
          const isEngineEvent = isKnownUnityEventMethod(cls.unityRole, method.name);
          const hasRuntimeInitAttr = method.attributes.some((a) => {
            const s = a.split('.').pop();
            return (
              s === 'RuntimeInitializeOnLoadMethod' ||
              s === 'InitializeOnLoadMethod' ||
              s === 'MenuItem' ||
              s === 'ContextMenu'
            );
          });

          if (isEngineEvent || hasRuntimeInitAttr) {
            lenses.push(
              new vscode.CodeLens(methodRange, {
                title: isEngineEvent
                  ? '$(symbol-event) Unity event'
                  : '$(symbol-event) Unity callback',
                command: ''
              })
            );
          }
        }
      }
    }

    return lenses;
  }

  // ---------------------------------------------------------------------------
  // CodeActionProvider ([FormerlySerializedAs] Safe Rename + Generate Unity Events)
  // ---------------------------------------------------------------------------
  provideCodeActions(document, range) {
    if (!document || document.uri.scheme !== 'file') return [];
    const parsed = parseCSharpUnityDocument(document.getText());
    const line = range.start.line;
    const actions = [];

    // 1. Safe Serialized Field Rename (`[FormerlySerializedAs]`)
    const hitField = findSerializedFieldAtLine(parsed, line);
    if (hitField) {
      const renameAction = new vscode.CodeAction(
        `Monocle: Rename Serialized Field '${hitField.field.name}' Safely (Add [FormerlySerializedAs])...`,
        vscode.CodeActionKind.RefactorRewrite
      );
      renameAction.command = {
        title: 'Rename Serialized Field Safely',
        command: 'monocle.renameSerializedField',
        arguments: [document.uri, hitField.field.declLine]
      };
      actions.push(renameAction);
    }

    // 2. Generate Unity Event Functions inside any Unity class
    const cls = findEnclosingClassAtLine(parsed, line);
    if (
      cls &&
      (cls.unityRole === 'MonoBehaviour' ||
        cls.unityRole === 'ScriptableObject' ||
        cls.unityRole === 'StateMachineBehaviour' ||
        cls.unityRole === 'Editor' ||
        cls.unityRole === 'EditorWindow' ||
        cls.unityRole === 'AssetPostprocessor')
    ) {
      const genAction = new vscode.CodeAction(
        `Monocle: Generate Unity Event Functions for '${cls.name}'...`,
        vscode.CodeActionKind.Source
      );
      genAction.command = {
        title: 'Generate Unity Event Functions',
        command: 'monocle.generateUnityEventFunctions',
        arguments: [document.uri, cls.declLine]
      };
      actions.push(genAction);
    }

    return actions;
  }
}

/**
 * Interactive QuickPick displaying all Scene / Prefab / ScriptableObject usages of a script or `UnityEvent` method.
 * Selecting an item pings/highlights the exact asset or Hierarchy GameObject inside Unity when connected,
 * or jumps straight to the YAML line in the IDE!
 */
async function showYamlUsagesQuickPick(payload, bridgeClient) {
  if (!payload || !Array.isArray(payload.usages) || payload.usages.length === 0) {
    vscode.window.showInformationMessage('Monocle: No scene or prefab usages found.');
    return;
  }

  const isConnected = Boolean(bridgeClient && bridgeClient.isConnected());

  const items = payload.usages.map((u) => {
    const icon =
      u.assetKind === 'scene'
        ? '$(globe)'
        : u.assetKind === 'prefab'
          ? '$(package)'
          : '$(symbol-file)';
    return {
      label: `${icon} ${u.hierarchyPath}`,
      description: `${u.assetUnityPath}:${u.line}`,
      detail: isConnected
        ? 'Press Enter to highlight in Unity Editor (click file button on right to open YAML)'
        : 'Press Enter to open YAML asset at usage line',
      buttons: isConnected
        ? [
            {
              iconPath: new vscode.ThemeIcon('go-to-file'),
              tooltip: 'Open YAML File in Editor'
            }
          ]
        : [],
      usage: u
    };
  });

  const openYamlAtLine = async (u) => {
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(u.assetFsPath));
    const zeroLine = Math.max(0, Math.min((u.line || 1) - 1, Math.max(0, doc.lineCount - 1)));
    const pos = new vscode.Position(zeroLine, 0);
    const ed = await vscode.window.showTextDocument(doc, { preview: false });
    ed.selection = new vscode.Selection(pos, pos);
    ed.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  };

  const qp = vscode.window.createQuickPick();
  qp.title = payload.title || 'Unity Asset Usages';
  qp.placeholder = 'Filter scenes, prefabs, and GameObject hierarchy paths...';
  qp.matchOnDescription = true;
  qp.items = items;

  qp.onDidTriggerItemButton(async (ev) => {
    qp.hide();
    if (ev.item && ev.item.usage) {
      await openYamlAtLine(ev.item.usage);
    }
  });

  qp.onDidAccept(async () => {
    const picked = qp.selectedItems[0];
    qp.hide();
    if (!picked || !picked.usage) return;
    const u = picked.usage;

    if (isConnected) {
      try {
        await bridgeClient.pingAsset(u.assetUnityPath, {
          gameObjectName: u.assetKind === 'scene' ? u.hierarchyPath : undefined,
          openScene: false
        });
        vscode.window.setStatusBarMessage(
          `Monocle: Highlighted '${u.hierarchyPath}' (${path.basename(u.assetUnityPath)}) in Unity Editor`,
          3000
        );
        return;
      } catch {
        // Fall back to opening YAML file
      }
    }

    await openYamlAtLine(u);
  });

  qp.onDidHide(() => qp.dispose());
  qp.show();
}

/**
 * Interactive `[FormerlySerializedAs]` safe serialized field rename (`monocle.renameSerializedField`).
 */
async function renameSerializedFieldInteractive(uriArg, lineArg) {
  let editor = vscode.window.activeTextEditor;
  if (uriArg instanceof vscode.Uri) {
    const doc = await vscode.workspace.openTextDocument(uriArg);
    editor = await vscode.window.showTextDocument(doc);
  }
  if (!editor || !editor.document) return;

  const doc = editor.document;
  const targetLine = typeof lineArg === 'number' ? lineArg : editor.selection.active.line;
  const parsedBefore = parseCSharpUnityDocument(doc.getText());
  const hit = findSerializedFieldAtLine(parsedBefore, targetLine);

  if (!hit) {
    vscode.window.showWarningMessage(
      'Monocle: Place the cursor on a Unity-serialized field ([SerializeField] or public field inside a MonoBehaviour, ScriptableObject, or [Serializable] type).'
    );
    return;
  }

  const oldName = hit.field.name;
  const newName = await vscode.window.showInputBox({
    title: `Safe Unity Serialized Field Rename — '${oldName}'`,
    prompt: `Renames '${oldName}' and adds [FormerlySerializedAs("${oldName}")] so Scene & Prefab Inspector values are preserved`,
    value: oldName,
    valueSelection: [0, oldName.length],
    validateInput: (val) => {
      if (!val || !val.trim()) return 'Field name cannot be empty.';
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(val.trim())) {
        return 'Enter a valid C# identifier.';
      }
      if (val.trim() === oldName) return 'Enter a different field name.';
      return null;
    }
  });

  if (!newName) return;
  const cleanNewName = newName.trim();

  // 1. Try full C# language-server rename first (`vscode.executeDocumentRenameProvider`)
  let renamedViaLanguageServer = false;
  const fieldPos = new vscode.Position(hit.field.declLine, hit.field.nameStartChar + 1);
  try {
    const lsEdit = await vscode.commands.executeCommand(
      'vscode.executeDocumentRenameProvider',
      doc.uri,
      fieldPos,
      cleanNewName
    );
    if (lsEdit && lsEdit.size > 0) {
      renamedViaLanguageServer = await vscode.workspace.applyEdit(lsEdit);
    }
  } catch {
    renamedViaLanguageServer = false;
  }

  // Fallback when no C# language server is running: rename identifier occurrences inside the enclosing class
  if (!renamedViaLanguageServer) {
    const fallbackEdit = new vscode.WorkspaceEdit();
    const startLine = hit.cls.declLine;
    const endLine = hit.cls.closeBraceLine >= 0 ? hit.cls.closeBraceLine : doc.lineCount - 1;
    const wordRegex = new RegExp(`\\b${oldName}\\b`, 'g');

    for (let ln = startLine; ln <= endLine; ln++) {
      const lineText = doc.lineAt(ln).text;
      wordRegex.lastIndex = 0;
      let m;
      while ((m = wordRegex.exec(lineText)) !== null) {
        fallbackEdit.replace(
          doc.uri,
          new vscode.Range(new vscode.Position(ln, m.index), new vscode.Position(ln, m.index + oldName.length)),
          cleanNewName
        );
      }
    }
    await vscode.workspace.applyEdit(fallbackEdit);
  }

  // 2. Re-parse updated document and attach `[FormerlySerializedAs("<oldName>")]` + `using UnityEngine.Serialization;`
  const updatedText = doc.getText();
  const parsedAfter = parseCSharpUnityDocument(updatedText);
  let updatedField = null;
  for (const c of parsedAfter.classes) {
    const f = c.fields.find((item) => item.name === cleanNewName);
    if (f) {
      updatedField = f;
      break;
    }
  }

  if (updatedField) {
    const attrEdits = planFormerlySerializedAsEdits(
      updatedText,
      parsedAfter,
      updatedField,
      oldName
    );
    if (attrEdits.length > 0) {
      // Apply from bottom to top so line indices don't shift
      attrEdits.sort((a, b) => b.line - a.line);
      const wsEdit = new vscode.WorkspaceEdit();
      for (const e of attrEdits) {
        wsEdit.insert(doc.uri, new vscode.Position(e.line, e.char), e.insertText);
      }
      await vscode.workspace.applyEdit(wsEdit);
    }
  }
}

module.exports = {
  formatAssetUsageSummary,
  UnityCSharpCodeLensAndActionsProvider,
  showYamlUsagesQuickPick,
  renameSerializedFieldInteractive
};
