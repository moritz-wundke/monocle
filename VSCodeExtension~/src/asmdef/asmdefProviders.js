const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const { normalizeFsPath } = require('../upmIndexLoader');
const {
  parseJsonAst,
  findProperty,
  astToPlainValue,
  findNodeAtOffset
} = require('./jsonAst');
const { parseReferenceToken } = require('./asmdefIndex');

function isAsmdefDoc(doc) {
  return Boolean(doc && doc.fileName.toLowerCase().endsWith('.asmdef'));
}

function isAsmrefDoc(doc) {
  return Boolean(doc && doc.fileName.toLowerCase().endsWith('.asmref'));
}

function isDocumentWritable(doc, asmdefIndex) {
  if (!doc || doc.uri.scheme !== 'file') return false;
  const norm = normalizeFsPath(doc.uri.fsPath);
  const rec = asmdefIndex.getAssemblyByPath(norm);
  if (rec) return !rec.isReadOnly;
  const scope = asmdefIndex.findOwningScope(norm);
  if (scope) {
    return scope.isAssets ? true : Boolean(scope.pkg && !scope.pkg.isReadOnly);
  }
  return !norm.includes(`${path.sep}Library${path.sep}PackageCache${path.sep}`);
}

/**
 * Check if `offset` lies on a string node inside `.asmdef` `"references"` or `.asmref` `"reference"`.
 */
function findReferenceStringNodeAtOffset(doc, root, offset) {
  const hit = findNodeAtOffset(root, offset);
  if (!hit || !hit.node || hit.node.type !== 'string') return null;

  const ancestors = hit.ancestors || [];
  if (isAsmdefDoc(doc)) {
    // Expect ancestors: [object(root), property("references"), array]
    const prop = ancestors.find((a) => a.type === 'property' && a.key === 'references');
    const arr = ancestors.find((a) => a.type === 'array');
    if (prop && arr && prop.valueNode === arr) {
      return hit.node;
    }
  } else if (isAsmrefDoc(doc)) {
    const prop = ancestors.find((a) => a.type === 'property' && a.key === 'reference');
    if (prop && prop.valueNode === hit.node) {
      return hit.node;
    }
  }

  return null;
}

class AsmdefIntelligenceProviders {
  /**
   * @param {import('./asmdefIndex').AsmdefIndex} asmdefIndex
   */
  constructor(asmdefIndex) {
    this._asmdefIndex = asmdefIndex;
    this._onDidChangeInlayHints = new vscode.EventEmitter();
    this.onDidChangeInlayHints = this._onDidChangeInlayHints.event;
    this._onDidChangeCodeLenses = new vscode.EventEmitter();
    this.onDidChangeCodeLenses = this._onDidChangeCodeLenses.event;

    this._sub = this._asmdefIndex.onDidChange(() => {
      this._onDidChangeInlayHints.fire();
      this._onDidChangeCodeLenses.fire();
    });
  }

  dispose() {
    this._sub.dispose();
    this._onDidChangeInlayHints.dispose();
    this._onDidChangeCodeLenses.dispose();
  }

  refreshHintsAndLenses() {
    this._onDidChangeInlayHints.fire();
    this._onDidChangeCodeLenses.fire();
  }

  // ---------------------------------------------------------------------------
  // 1. InlayHintsProvider — Shows resolved assembly names next to `"GUID:..."`
  // ---------------------------------------------------------------------------
  provideInlayHints(document) {
    const enabled = vscode.workspace
      .getConfiguration('monocle')
      .get('asmdef.inlayHints', true);
    if (!enabled) return [];

    const text = document.getText();
    const { root } = parseJsonAst(text);
    if (!root || root.type !== 'object') return [];

    const targetStringNodes = [];
    if (isAsmdefDoc(document)) {
      const refsProp = findProperty(root, 'references');
      if (refsProp && refsProp.valueNode && refsProp.valueNode.type === 'array') {
        for (const el of refsProp.valueNode.elements || []) {
          if (el && el.type === 'string') targetStringNodes.push(el);
        }
      }
    } else if (isAsmrefDoc(document)) {
      const refProp = findProperty(root, 'reference');
      if (refProp && refProp.valueNode && refProp.valueNode.type === 'string') {
        targetStringNodes.push(refProp.valueNode);
      }
    }

    const hints = [];
    for (const strNode of targetStringNodes) {
      const tok = parseReferenceToken(strNode.value);
      if (!tok.isGuid) continue;

      const resolved = this._asmdefIndex.resolveReference(strNode.value);
      const displayName = resolved.name || '[Unresolved GUID]';
      const part = new vscode.InlayHintLabelPart(` → ${displayName}`);

      if (resolved.target && resolved.target.fsPath && fs.existsSync(resolved.target.fsPath)) {
        part.location = new vscode.Location(
          vscode.Uri.file(resolved.target.fsPath),
          new vscode.Position(0, 0)
        );
        const srcLabel = resolved.target.isProjectAsset
          ? 'Assets'
          : resolved.target.packageName;
        part.tooltip = `${resolved.target.name} (${resolved.target.kind}) — ${srcLabel}`;
      } else if (resolved.knownFallback) {
        part.tooltip = `${resolved.knownFallback.name} (${resolved.knownFallback.packageName})`;
      } else {
        part.tooltip = `No .asmdef with GUID '${tok.guid}' found in workspace`;
      }

      const hintPos = new vscode.Position(strNode.endLine, strNode.endChar);
      const hint = new vscode.InlayHint(hintPos, [part]);
      hint.paddingLeft = true;
      hints.push(hint);
    }

    return hints;
  }

  // ---------------------------------------------------------------------------
  // 2. DefinitionProvider — Cmd+Click references in .asmdef, .asmref, and package.json
  // ---------------------------------------------------------------------------
  provideDefinition(document, position) {
    const text = document.getText();
    const { root } = parseJsonAst(text);
    if (!root || root.type !== 'object') return null;

    const offset = document.offsetAt(position);

    if (isAsmdefDoc(document) || isAsmrefDoc(document)) {
      const refNode = findReferenceStringNodeAtOffset(document, root, offset);
      if (!refNode) return null;

      const resolved = this._asmdefIndex.resolveReference(refNode.value);
      if (resolved.target && resolved.target.fsPath && fs.existsSync(resolved.target.fsPath)) {
        return new vscode.Location(
          vscode.Uri.file(resolved.target.fsPath),
          new vscode.Position(0, 0)
        );
      }
      return null;
    }

    // UPM package.json "dependencies" click-through -> target package's package.json!
    if (path.basename(document.fileName).toLowerCase() === 'package.json') {
      const hit = findNodeAtOffset(root, offset);
      if (!hit) return null;
      const depsProp = (hit.ancestors || []).find(
        (a) => a.type === 'property' && a.key === 'dependencies'
      );
      if (!depsProp) return null;

      const entryProp =
        hit.node.type === 'property'
          ? hit.node
          : (hit.ancestors || []).find(
              (a) => a.type === 'property' && a !== depsProp
            );
      if (!entryProp || !entryProp.key) return null;

      const targetPkg = this._asmdefIndex.getPackagesMap().get(entryProp.key);
      if (targetPkg && targetPkg.resolvedPath) {
        const pkgJsonPath = path.join(targetPkg.resolvedPath, 'package.json');
        if (fs.existsSync(pkgJsonPath)) {
          return new vscode.Location(
            vscode.Uri.file(pkgJsonPath),
            new vscode.Position(0, 0)
          );
        }
      }
    }

    return null;
  }

  // ---------------------------------------------------------------------------
  // 3. HoverProvider — Rich assembly card on hover in .asmdef / .asmref
  // ---------------------------------------------------------------------------
  provideHover(document, position) {
    if (!isAsmdefDoc(document) && !isAsmrefDoc(document)) return null;

    const text = document.getText();
    const { root } = parseJsonAst(text);
    if (!root || root.type !== 'object') return null;

    const offset = document.offsetAt(position);
    const refNode = findReferenceStringNodeAtOffset(document, root, offset);
    if (!refNode) return null;

    const resolved = this._asmdefIndex.resolveReference(refNode.value);
    const range = new vscode.Range(
      new vscode.Position(refNode.startLine, refNode.startChar),
      new vscode.Position(refNode.endLine, refNode.endChar)
    );

    const md = new vscode.MarkdownString();
    md.isTrusted = true;

    if (resolved.target) {
      const t = resolved.target;
      const sourceText = t.isProjectAsset
        ? 'Project (`Assets/`)'
        : `UPM Package \`${t.packageName}\`${t.packageVersion ? ` (\`v${t.packageVersion}\`)` : ''}${t.isReadOnly ? ' *(Read-Only)*' : ' *(Editable)*'}`;

      md.appendMarkdown(`**Unity Assembly:** \`${t.name}\` *(${t.kind})*\n\n`);
      md.appendMarkdown(`- **Source:** ${sourceText}\n`);
      if (t.rootNamespace) {
        md.appendMarkdown(`- **Root Namespace:** \`${t.rootNamespace}\`\n`);
      }
      if (t.guid) {
        md.appendMarkdown(`- **GUID:** \`${t.guid}\`\n`);
      }
      if (t.includePlatforms && t.includePlatforms.length > 0) {
        md.appendMarkdown(`- **Platforms:** \`${t.includePlatforms.join(', ')}\`\n`);
      }
      if (fs.existsSync(t.fsPath)) {
        const uriStr = vscode.Uri.file(t.fsPath).toString();
        md.appendMarkdown(`\n[Open ${path.basename(t.fsPath)}](${uriStr})`);
      }
      return new vscode.Hover(md, range);
    }

    if (resolved.knownFallback) {
      const kf = resolved.knownFallback;
      md.appendMarkdown(`**Unity Built-in / Test Assembly:** \`${kf.name}\`\n\n`);
      md.appendMarkdown(`- **Package:** \`${kf.packageName}\`\n`);
      md.appendMarkdown(`- **GUID:** \`${kf.guid}\`\n`);
      return new vscode.Hover(md, range);
    }

    md.appendMarkdown(`$(warning) **Unresolved Assembly Reference:** \`${refNode.value}\``);
    return new vscode.Hover(md, range);
  }

  // ---------------------------------------------------------------------------
  // 4. CodeLensProvider — "+ Add / Manage Assembly References" button
  // ---------------------------------------------------------------------------
  provideCodeLenses(document) {
    const enabled = vscode.workspace
      .getConfiguration('monocle')
      .get('asmdef.codeLens', true);
    if (!enabled) return [];
    if (!isDocumentWritable(document, this._asmdefIndex)) return [];

    const text = document.getText();
    const { root } = parseJsonAst(text);
    if (!root || root.type !== 'object') return [];

    if (isAsmdefDoc(document)) {
      const refsProp = findProperty(root, 'references');
      const anchor = refsProp || findProperty(root, 'name');
      if (!anchor) return [];

      const count =
        refsProp && refsProp.valueNode && refsProp.valueNode.type === 'array'
          ? (refsProp.valueNode.elements || []).length
          : 0;

      const lensRange = new vscode.Range(
        new vscode.Position(anchor.startLine, anchor.startChar),
        new vscode.Position(anchor.startLine, anchor.startChar)
      );

      return [
        new vscode.CodeLens(lensRange, {
          title: `$(add) Add / Manage Assembly References (${count})`,
          command: 'monocle.manageAsmdefReferences',
          arguments: [document.uri]
        })
      ];
    }

    if (isAsmrefDoc(document)) {
      const refProp = findProperty(root, 'reference');
      if (!refProp) return [];
      const rawVal =
        refProp.valueNode && refProp.valueNode.type === 'string'
          ? refProp.valueNode.value.trim()
          : '';
      const resolved = rawVal ? this._asmdefIndex.resolveReference(rawVal) : null;
      const targetLabel = (resolved && resolved.name) || rawVal || 'None';

      const lensRange = new vscode.Range(
        new vscode.Position(refProp.startLine, refProp.startChar),
        new vscode.Position(refProp.startLine, refProp.startChar)
      );

      return [
        new vscode.CodeLens(lensRange, {
          title: `$(references) Target Assembly: ${targetLabel} (Change...)`,
          command: 'monocle.changeAsmrefTarget',
          arguments: [document.uri]
        })
      ];
    }

    return [];
  }

  // ---------------------------------------------------------------------------
  // 5. CompletionItemProvider — Autocomplete assemblies inside "references" / "reference"
  // ---------------------------------------------------------------------------
  provideCompletionItems(document, position) {
    if (!isAsmdefDoc(document) && !isAsmrefDoc(document)) return null;

    const text = document.getText();
    const { root } = parseJsonAst(text);
    if (!root || root.type !== 'object') return null;

    const offset = document.offsetAt(position);
    const refNode = findReferenceStringNodeAtOffset(document, root, offset);
    if (!refNode) return null;

    // Replace strictly inside the string quotes: [startOffset + 1, endOffset - 1]
    const innerStart = document.positionAt(refNode.startOffset + 1);
    const innerEnd = document.positionAt(Math.max(refNode.startOffset + 1, refNode.endOffset - 1));
    const replaceRange = new vscode.Range(innerStart, innerEnd);

    const plain = astToPlainValue(root) || {};
    const existingRefs = isAsmdefDoc(document) && Array.isArray(plain.references)
      ? plain.references
      : [];
    const normSelfPath = normalizeFsPath(document.uri.fsPath);

    const configuredMode = vscode.workspace
      .getConfiguration('monocle')
      .get('asmdef.referenceStyle', 'auto');
    const preferredStyle = this._asmdefIndex.detectFileReferenceStyle(
      existingRefs,
      normSelfPath,
      configuredMode
    );

    const alreadyReferencedNames = new Set();
    if (isAsmdefDoc(document)) {
      for (const r of existingRefs) {
        if (r === refNode.value) continue;
        const res = this._asmdefIndex.resolveReference(r);
        if (res.name) alreadyReferencedNames.add(res.name.toLowerCase());
      }
    }

    const items = [];
    for (const asm of this._asmdefIndex.getAllAssemblies()) {
      if (normalizeFsPath(asm.fsPath) === normSelfPath) continue;
      if (alreadyReferencedNames.has(asm.name.toLowerCase())) continue;

      const insertValue = this._asmdefIndex.formatReference(asm, preferredStyle);
      const item = new vscode.CompletionItem(
        asm.name,
        vscode.CompletionItemKind.Module
      );
      item.insertText = insertValue;
      item.range = replaceRange;
      item.filterText = `${asm.name} ${asm.guid || ''} ${asm.packageName || ''}`;
      item.detail = `[${asm.kind}] — ${asm.isProjectAsset ? 'Assets' : asm.packageName}`;
      item.documentation = new vscode.MarkdownString(
        `Inserts \`"${insertValue}"\`${asm.rootNamespace ? `\n\nRoot Namespace: \`${asm.rootNamespace}\`` : ''}`
      );
      item.sortText = `${asm.isProjectAsset ? '0' : !asm.isReadOnly ? '1' : '2'}_${asm.name}`;
      items.push(item);
    }

    return items;
  }
}

module.exports = {
  AsmdefIntelligenceProviders
};
