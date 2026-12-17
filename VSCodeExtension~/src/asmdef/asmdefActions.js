const vscode = require('vscode');
const path = require('path');
const { normalizeFsPath } = require('../upmIndexLoader');
const {
  parseJsonAst,
  findProperty,
  astToPlainValue,
  detectIndentUnit,
  detectEol
} = require('./jsonAst');
const { parseReferenceToken } = require('./asmdefIndex');

/**
 * Format a JSON string array node replacement preserving the document's indentation and line endings.
 */
function formatStringArrayReplacement(items, indentUnit = '    ', eol = '\n', propDepth = 1) {
  if (!Array.isArray(items) || items.length === 0) {
    return '[]';
  }
  const outerIndent = indentUnit.repeat(propDepth);
  const innerIndent = indentUnit.repeat(propDepth + 1);
  const lines = items.map((s) => `${innerIndent}${JSON.stringify(s)}`);
  return `[${eol}${lines.join(`,${eol}`)}${eol}${outerIndent}]`;
}

/**
 * Build a surgical text replacement `{ startOffset, endOffset, newText }` updating `"references"` inside an `.asmdef`.
 * Adds `"references": [...]` after `"rootNamespace"` or `"name"` if missing!
 */
function computeAsmdefReferencesEdit(text, nextReferences) {
  const { root } = parseJsonAst(text);
  if (!root || root.type !== 'object') return null;

  const indentUnit = detectIndentUnit(text);
  const eol = detectEol(text);
  const refsProp = findProperty(root, 'references');

  if (refsProp && refsProp.valueNode) {
    return {
      startOffset: refsProp.valueNode.startOffset,
      endOffset: refsProp.valueNode.endOffset,
      newText: formatStringArrayReplacement(nextReferences, indentUnit, eol, 1)
    };
  }

  // Insert a new "references" property after rootNamespace or name
  const anchor = findProperty(root, 'rootNamespace') || findProperty(root, 'name');
  const formattedArr = formatStringArrayReplacement(nextReferences, indentUnit, eol, 1);
  if (anchor) {
    const hasMoreProps = root.properties[root.properties.length - 1] !== anchor;
    const prefix = `,${eol}${indentUnit}"references": ${formattedArr}`;
    return {
      startOffset: anchor.endOffset,
      endOffset: anchor.endOffset,
      newText: hasMoreProps ? prefix : prefix
    };
  }

  return null;
}

async function applyOffsetEditToDocument(doc, offsetEdit) {
  if (!doc || !offsetEdit) return false;
  const range = new vscode.Range(
    doc.positionAt(offsetEdit.startOffset),
    doc.positionAt(offsetEdit.endOffset)
  );
  const wsEdit = new vscode.WorkspaceEdit();
  wsEdit.replace(doc.uri, range, offsetEdit.newText);
  const ok = await vscode.workspace.applyEdit(wsEdit);
  if (ok) {
    await doc.save();
  }
  return ok;
}

async function resolveTargetAsmDocument(arg, expectedExt) {
  if (arg instanceof vscode.Uri) {
    return vscode.workspace.openTextDocument(arg);
  }
  if (arg && arg.fsPath) {
    return vscode.workspace.openTextDocument(vscode.Uri.file(arg.fsPath));
  }
  const active = vscode.window.activeTextEditor;
  if (
    active &&
    active.document &&
    active.document.fileName.toLowerCase().endsWith(expectedExt)
  ) {
    return active.document;
  }
  vscode.window.showWarningMessage(`Monocle: Open a ${expectedExt} file in the editor first.`);
  return null;
}

/**
 * Interactive multi-select Reference Manager for any writable `.asmdef` file (`monocle.manageAsmdefReferences`).
 */
async function manageAsmdefReferences(arg, asmdefIndex, onAfterChange) {
  const doc = await resolveTargetAsmDocument(arg, '.asmdef');
  if (!doc) return;

  const normPath = normalizeFsPath(doc.uri.fsPath);
  const selfRec = asmdefIndex.getAssemblyByPath(normPath);
  if (selfRec && selfRec.isReadOnly) {
    vscode.window.showWarningMessage(
      'Monocle: This .asmdef belongs to a read-only UPM package. Embed the package into Packages/ first.'
    );
    return;
  }

  const text = doc.getText();
  const { root } = parseJsonAst(text);
  const plain = (root && astToPlainValue(root)) || {};
  const existingRefs = Array.isArray(plain.references) ? plain.references : [];
  const selfName =
    (typeof plain.name === 'string' && plain.name.trim()) ||
    path.basename(normPath, '.asmdef');

  const configuredMode = vscode.workspace
    .getConfiguration('monocle')
    .get('asmdef.referenceStyle', 'auto');
  const preferredStyle = asmdefIndex.detectFileReferenceStyle(
    existingRefs,
    normPath,
    configuredMode
  );

  // Map currently referenced assemblies -> their exact existing string token so untouched selections keep their representation
  const existingTokenByNameLower = new Map();
  const preservedUnresolvedRefs = [];

  for (const rawRef of existingRefs) {
    const resolved = asmdefIndex.resolveReference(rawRef);
    const resolvedName =
      (resolved.target && resolved.target.name) ||
      (resolved.knownFallback && resolved.knownFallback.name) ||
      null;
    if (resolvedName) {
      existingTokenByNameLower.set(resolvedName.toLowerCase(), rawRef);
    } else if (String(rawRef).trim()) {
      preservedUnresolvedRefs.push(rawRef);
    }
  }

  // Build candidate assembly list (all indexed assemblies + built-in TestRunner assemblies if not already indexed)
  const candidatesByNameLower = new Map();
  for (const asm of asmdefIndex.getAllAssemblies()) {
    if (normalizeFsPath(asm.fsPath) === normPath) continue;
    if (asm.name.toLowerCase() === selfName.toLowerCase()) continue;
    candidatesByNameLower.set(asm.name.toLowerCase(), asm);
  }

  for (const builtin of [
    {
      name: 'UnityEngine.TestRunner',
      guid: '27619889b8ba8c24d80f49ee34dbb44a',
      kind: 'runtime',
      packageName: 'com.unity.test-framework',
      isReadOnly: true,
      isProjectAsset: false
    },
    {
      name: 'UnityEditor.TestRunner',
      guid: '0acc523941302664db1f4e527237feb3',
      kind: 'editor',
      packageName: 'com.unity.test-framework',
      isReadOnly: true,
      isProjectAsset: false
    }
  ]) {
    if (!candidatesByNameLower.has(builtin.name.toLowerCase())) {
      candidatesByNameLower.set(builtin.name.toLowerCase(), builtin);
    }
  }

  const pickItems = Array.from(candidatesByNameLower.values()).map((asm) => {
    const nameKey = asm.name.toLowerCase();
    const isSelected = existingTokenByNameLower.has(nameKey);
    const sourceBadge = asm.isProjectAsset
      ? 'Assets'
      : asm.isReadOnly
        ? `${asm.packageName} (RO)`
        : `${asm.packageName} (Editable)`;
    return {
      label: asm.name,
      description: `[${asm.kind}] — ${sourceBadge}`,
      detail: asm.guid ? `GUID:${asm.guid}` : undefined,
      picked: isSelected,
      asm
    };
  });

  // Sort currently picked items to the top for rapid editing, then Assets > Editable > RO
  pickItems.sort((a, b) => {
    if (a.picked !== b.picked) return a.picked ? -1 : 1;
    const rank = (x) => (x.asm.isProjectAsset ? 0 : !x.asm.isReadOnly ? 1 : 2);
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra - rb;
    return a.label.localeCompare(b.label, undefined, { sensitivity: 'base' });
  });

  const selected = await vscode.window.showQuickPick(pickItems, {
    title: `Manage References for '${selfName}' (${preferredStyle === 'guid' ? 'GUID' : 'Name'} mode)`,
    placeHolder: 'Check or uncheck assemblies to reference in this .asmdef',
    canPickMany: true,
    matchOnDescription: true,
    matchOnDetail: true
  });

  if (!selected) return;

  const nextRefs = [];
  for (const item of selected) {
    const key = item.asm.name.toLowerCase();
    if (existingTokenByNameLower.has(key)) {
      nextRefs.push(existingTokenByNameLower.get(key));
    } else {
      nextRefs.push(asmdefIndex.formatReference(item.asm, preferredStyle));
    }
  }

  // Keep any unindexed custom references if user didn't explicitly remove them via text
  for (const raw of preservedUnresolvedRefs) {
    if (!nextRefs.includes(raw)) {
      nextRefs.push(raw);
    }
  }

  const edit = computeAsmdefReferencesEdit(text, nextRefs);
  if (!edit) return;

  const applied = await applyOffsetEditToDocument(doc, edit);
  if (applied && typeof onAfterChange === 'function') {
    await onAfterChange(doc.uri.fsPath);
  }
}

/**
 * Interactive target picker to update `"reference"` inside an `.asmref` file (`monocle.changeAsmrefTarget`).
 */
async function changeAsmrefTarget(arg, asmdefIndex, onAfterChange) {
  const doc = await resolveTargetAsmDocument(arg, '.asmref');
  if (!doc) return;

  const text = doc.getText();
  const { root } = parseJsonAst(text);
  if (!root || root.type !== 'object') return;

  const refProp = findProperty(root, 'reference');
  const currentRaw =
    refProp && refProp.valueNode && refProp.valueNode.type === 'string'
      ? refProp.valueNode.value.trim()
      : '';

  const configuredMode = vscode.workspace
    .getConfiguration('monocle')
    .get('asmdef.referenceStyle', 'auto');
  const style = currentRaw
    ? parseReferenceToken(currentRaw).isGuid
      ? 'guid'
      : 'name'
    : asmdefIndex.detectPreferredReferenceStyle(doc.uri.fsPath, configuredMode);

  const items = asmdefIndex.getAllAssemblies().map((asm) => ({
    label: `$(symbol-namespace) ${asm.name}`,
    description: asm.isProjectAsset ? 'Assets' : asm.packageName,
    detail: asm.guid ? `GUID:${asm.guid}` : asm.fsPath,
    asm
  }));

  const picked = await vscode.window.showQuickPick(items, {
    title: `Select Target Assembly for '${path.basename(doc.uri.fsPath)}'`,
    placeHolder: 'Choose an assembly definition (.asmdef)',
    matchOnDescription: true,
    matchOnDetail: true
  });
  if (!picked) return;

  const formatted = asmdefIndex.formatReference(picked.asm, style);
  if (refProp && refProp.valueNode) {
    const applied = await applyOffsetEditToDocument(doc, {
      startOffset: refProp.valueNode.startOffset,
      endOffset: refProp.valueNode.endOffset,
      newText: JSON.stringify(formatted)
    });
    if (applied && typeof onAfterChange === 'function') {
      await onAfterChange(doc.uri.fsPath);
    }
  }
}

/**
 * Convert all resolvable `"references"` in an `.asmdef` to `'name'` or `'guid'`.
 */
async function convertAsmdefReferencesStyle(arg, targetStyle, asmdefIndex, onAfterChange) {
  const doc = await resolveTargetAsmDocument(arg, '.asmdef');
  if (!doc) return;

  const text = doc.getText();
  const { root } = parseJsonAst(text);
  const plain = (root && astToPlainValue(root)) || {};
  const existingRefs = Array.isArray(plain.references) ? plain.references : [];
  if (existingRefs.length === 0) {
    vscode.window.showInformationMessage('Monocle: This .asmdef has no references to convert.');
    return;
  }

  let changedCount = 0;
  let skippedMissingGuid = 0;

  const converted = existingRefs.map((rawRef) => {
    const resolved = asmdefIndex.resolveReference(rawRef);
    const name =
      (resolved.target && resolved.target.name) ||
      (resolved.knownFallback && resolved.knownFallback.name) ||
      null;
    const guid =
      (resolved.target && resolved.target.guid) ||
      (resolved.knownFallback && resolved.knownFallback.guid) ||
      null;

    if (targetStyle === 'name' && name) {
      if (rawRef !== name) changedCount++;
      return name;
    }
    if (targetStyle === 'guid') {
      if (guid) {
        const next = `GUID:${guid}`;
        if (rawRef !== next) changedCount++;
        return next;
      }
      skippedMissingGuid++;
    }
    return rawRef;
  });

  if (changedCount === 0) {
    const msg =
      skippedMissingGuid > 0
        ? `Monocle: References could not be converted to GUIDs yet because ${skippedMissingGuid} assembly .meta file(s) haven't been generated by Unity.`
        : `Monocle: All references already use ${targetStyle === 'guid' ? 'GUID' : 'assembly name'} format.`;
    vscode.window.showInformationMessage(msg);
    return;
  }

  const edit = computeAsmdefReferencesEdit(text, converted);
  if (!edit) return;

  const applied = await applyOffsetEditToDocument(doc, edit);
  if (applied && typeof onAfterChange === 'function') {
    await onAfterChange(doc.uri.fsPath);
  }
}

module.exports = {
  formatStringArrayReplacement,
  computeAsmdefReferencesEdit,
  applyOffsetEditToDocument,
  manageAsmdefReferences,
  changeAsmrefTarget,
  convertAsmdefReferencesStyle
};
