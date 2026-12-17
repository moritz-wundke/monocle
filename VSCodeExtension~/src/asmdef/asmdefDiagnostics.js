const vscode = require('vscode');
const fs = require('fs');
const { readJsonSafe, normalizeFsPath } = require('../upmIndexLoader');
const {
  parseJsonAst,
  findProperty,
  astToPlainValue,
  detectIndentUnit,
  detectEol
} = require('./jsonAst');
const {
  DIAGNOSTIC_CODES,
  analyzeAsmdefDocument,
  analyzeAsmrefDocument
} = require('./asmdefAnalyzer');
const { computeAsmdefReferencesEdit, formatStringArrayReplacement } = require('./asmdefActions');

function mapSeverity(sev) {
  switch (sev) {
    case 'error':
      return vscode.DiagnosticSeverity.Error;
    case 'info':
      return vscode.DiagnosticSeverity.Information;
    default:
      return vscode.DiagnosticSeverity.Warning;
  }
}

function isWritableAssemblyFile(fsPath, asmdefIndex) {
  const norm = normalizeFsPath(fsPath);
  const rec = asmdefIndex.getAssemblyByPath(norm);
  if (rec) return !rec.isReadOnly;
  const scope = asmdefIndex.findOwningScope(norm);
  if (scope) {
    return scope.isAssets ? true : Boolean(scope.pkg && !scope.pkg.isReadOnly);
  }
  return false;
}

class AsmdefDiagnosticsManager {
  /**
   * @param {import('./asmdefIndex').AsmdefIndex} asmdefIndex
   */
  constructor(asmdefIndex) {
    this._asmdefIndex = asmdefIndex;
    this._collection = vscode.languages.createDiagnosticCollection('monocle-asmdef');
    /** @type {Map<string, any[]>} */
    this._issuesByUri = new Map();

    this._indexSub = this._asmdefIndex.onDidChange(() => {
      this.validateAllWorkspaceAssemblies();
    });
  }

  dispose() {
    this._indexSub.dispose();
    this._collection.dispose();
    this._issuesByUri.clear();
  }

  getIssuesForUri(uri) {
    return this._issuesByUri.get(uri.toString()) || [];
  }

  validateDocument(document) {
    if (!document || document.uri.scheme !== 'file') return;
    const lower = document.fileName.toLowerCase();
    if (!lower.endsWith('.asmdef') && !lower.endsWith('.asmref')) return;

    if (!isWritableAssemblyFile(document.uri.fsPath, this._asmdefIndex)) {
      this._collection.delete(document.uri);
      this._issuesByUri.delete(document.uri.toString());
      return;
    }

    const text = document.getText();
    this._publishDiagnostics(document.uri, lower.endsWith('.asmdef'), text);
  }

  validateFileOnDisk(fsPath) {
    if (!fsPath || !fs.existsSync(fsPath)) return;
    const lower = fsPath.toLowerCase();
    if (!lower.endsWith('.asmdef') && !lower.endsWith('.asmref')) return;
    if (!isWritableAssemblyFile(fsPath, this._asmdefIndex)) return;

    try {
      const text = fs.readFileSync(fsPath, 'utf8');
      this._publishDiagnostics(vscode.Uri.file(fsPath), lower.endsWith('.asmdef'), text);
    } catch {
      // Ignore unreadable file
    }
  }

  clearUri(uri) {
    this._collection.delete(uri);
    this._issuesByUri.delete(uri.toString());
  }

  validateAllWorkspaceAssemblies() {
    this._collection.clear();
    this._issuesByUri.clear();

    // 1. Validate all indexed writable .asmdef files
    for (const asm of this._asmdefIndex.getAllAssemblies()) {
      if (!asm.isReadOnly) {
        this.validateFileOnDisk(asm.fsPath);
      }
    }

    // 2. Overlay any unsaved open text documents
    for (const doc of vscode.workspace.textDocuments) {
      this.validateDocument(doc);
    }
  }

  _publishDiagnostics(uri, isAsmdef, text) {
    const rawIssues = isAsmdef
      ? analyzeAsmdefDocument(uri.fsPath, text, this._asmdefIndex)
      : analyzeAsmrefDocument(uri.fsPath, text, this._asmdefIndex);

    const diagnostics = rawIssues.map((issue) => {
      const n = issue.rangeNode;
      const range = n
        ? new vscode.Range(
            new vscode.Position(n.startLine, n.startChar),
            new vscode.Position(n.endLine, n.endChar)
          )
        : new vscode.Range(new vscode.Position(0, 0), new vscode.Position(0, 1));
      const diag = new vscode.Diagnostic(range, issue.message, mapSeverity(issue.severity));
      diag.code = issue.code;
      diag.source = 'Monocle';
      issue.diagnostic = diag;
      return diag;
    });

    this._issuesByUri.set(uri.toString(), rawIssues);
    this._collection.set(uri, diagnostics);
  }

  // ---------------------------------------------------------------------------
  // CodeActionProvider — Quick Fixes + Reference Refactorings
  // ---------------------------------------------------------------------------
  provideCodeActions(document, range) {
    const lower = document.fileName.toLowerCase();
    if (!lower.endsWith('.asmdef') && !lower.endsWith('.asmref')) return [];
    if (!isWritableAssemblyFile(document.uri.fsPath, this._asmdefIndex)) return [];

    const actions = [];
    const issues = this.getIssuesForUri(document.uri);
    const text = document.getText();
    const { root } = parseJsonAst(text);
    const plain = (root && astToPlainValue(root)) || {};

    for (const issue of issues) {
      if (!issue.diagnostic || !issue.diagnostic.range.intersection(range)) {
        continue;
      }

      if (issue.code === DIAGNOSTIC_CODES.NAME_MISMATCH && root) {
        const nameProp = findProperty(root, 'name');
        if (nameProp && nameProp.valueNode) {
          const fix = new vscode.CodeAction(
            `Sync assembly name to '${issue.data.expectedName}'`,
            vscode.CodeActionKind.QuickFix
          );
          fix.diagnostics = [issue.diagnostic];
          fix.isPreferred = true;
          const edit = new vscode.WorkspaceEdit();
          edit.replace(
            document.uri,
            new vscode.Range(
              document.positionAt(nameProp.valueNode.startOffset),
              document.positionAt(nameProp.valueNode.endOffset)
            ),
            JSON.stringify(issue.data.expectedName)
          );
          fix.edit = edit;
          actions.push(fix);
        }
      }

      if (
        (issue.code === DIAGNOSTIC_CODES.SELF_REFERENCE ||
          issue.code === DIAGNOSTIC_CODES.DUPLICATE_REFERENCE ||
          issue.code === DIAGNOSTIC_CODES.UNRESOLVED_REFERENCE) &&
        lower.endsWith('.asmdef') &&
        typeof issue.data.refIndex === 'number'
      ) {
        const nextRefs = (Array.isArray(plain.references) ? plain.references : []).filter(
          (_r, idx) => idx !== issue.data.refIndex
        );
        const offsetEdit = computeAsmdefReferencesEdit(text, nextRefs);
        if (offsetEdit) {
          const fix = new vscode.CodeAction(
            `Remove reference '${issue.data.rawRef}'`,
            vscode.CodeActionKind.QuickFix
          );
          fix.diagnostics = [issue.diagnostic];
          fix.isPreferred = issue.code !== DIAGNOSTIC_CODES.UNRESOLVED_REFERENCE;
          const edit = new vscode.WorkspaceEdit();
          edit.replace(
            document.uri,
            new vscode.Range(
              document.positionAt(offsetEdit.startOffset),
              document.positionAt(offsetEdit.endOffset)
            ),
            offsetEdit.newText
          );
          fix.edit = edit;
          actions.push(fix);
        }
      }

      if (issue.code === DIAGNOSTIC_CODES.PLATFORM_MISMATCH && root) {
        // Option 1: Restrict assembly to Editor platform
        const incProp = findProperty(root, 'includePlatforms');
        if (incProp && incProp.valueNode) {
          const indentUnit = detectIndentUnit(text);
          const eol = detectEol(text);
          const restrictFix = new vscode.CodeAction(
            `Restrict assembly to Editor platform (includePlatforms: ["Editor"])`,
            vscode.CodeActionKind.QuickFix
          );
          restrictFix.diagnostics = [issue.diagnostic];
          const edit = new vscode.WorkspaceEdit();
          edit.replace(
            document.uri,
            new vscode.Range(
              document.positionAt(incProp.valueNode.startOffset),
              document.positionAt(incProp.valueNode.endOffset)
            ),
            formatStringArrayReplacement(['Editor'], indentUnit, eol, 1)
          );
          restrictFix.edit = edit;
          actions.push(restrictFix);
        }

        // Option 2: Remove the Editor-only reference
        if (typeof issue.data.refIndex === 'number') {
          const nextRefs = (Array.isArray(plain.references) ? plain.references : []).filter(
            (_r, idx) => idx !== issue.data.refIndex
          );
          const offsetEdit = computeAsmdefReferencesEdit(text, nextRefs);
          if (offsetEdit) {
            const removeFix = new vscode.CodeAction(
              `Remove Editor-only reference '${issue.data.targetName}'`,
              vscode.CodeActionKind.QuickFix
            );
            removeFix.diagnostics = [issue.diagnostic];
            const edit = new vscode.WorkspaceEdit();
            edit.replace(
              document.uri,
              new vscode.Range(
                document.positionAt(offsetEdit.startOffset),
                document.positionAt(offsetEdit.endOffset)
              ),
              offsetEdit.newText
            );
            removeFix.edit = edit;
            actions.push(removeFix);
          }
        }
      }

      if (issue.code === DIAGNOSTIC_CODES.MISSING_PACKAGE_DEPENDENCY) {
        const depPkg = issue.data.dependencyPackageName;
        const depVer = issue.data.dependencyVersion;
        const addDepFix = new vscode.CodeAction(
          `Add '${depPkg}@${depVer}' to ${issue.data.owningPackageName}/package.json`,
          vscode.CodeActionKind.QuickFix
        );
        addDepFix.diagnostics = [issue.diagnostic];
        addDepFix.isPreferred = true;
        addDepFix.command = {
          title: 'Add UPM Dependency to package.json',
          command: 'monocle.addDependencyToPackageJson',
          arguments: [
            issue.data.owningPackageJsonPath,
            depPkg,
            depVer
          ]
        };
        actions.push(addDepFix);
      }
    }

    // Source / Refactor actions always available on writable .asmdef files
    if (lower.endsWith('.asmdef')) {
      const manageAction = new vscode.CodeAction(
        'Monocle: Manage Assembly References...',
        vscode.CodeActionKind.RefactorRewrite
      );
      manageAction.command = {
        title: 'Manage Assembly References',
        command: 'monocle.manageAsmdefReferences',
        arguments: [document.uri]
      };
      actions.push(manageAction);

      if (Array.isArray(plain.references) && plain.references.length > 0) {
        const toNames = new vscode.CodeAction(
          'Monocle: Convert Assembly References to Readable Names',
          vscode.CodeActionKind.RefactorRewrite
        );
        toNames.command = {
          title: 'Convert References to Names',
          command: 'monocle.convertAsmdefRefsToNames',
          arguments: [document.uri]
        };
        actions.push(toNames);

        const toGuids = new vscode.CodeAction(
          'Monocle: Convert Assembly References to GUIDs',
          vscode.CodeActionKind.RefactorRewrite
        );
        toGuids.command = {
          title: 'Convert References to GUIDs',
          command: 'monocle.convertAsmdefRefsToGuids',
          arguments: [document.uri]
        };
        actions.push(toGuids);
      }
    }

    return actions;
  }
}

/**
 * Add `"<depName>": "<depVersion>"` cleanly into a UPM `package.json`'s `"dependencies"` block.
 */
async function addDependencyToPackageJson(packageJsonPath, depName, depVersion, onAfterSave) {
  if (!packageJsonPath || !fs.existsSync(packageJsonPath)) {
    vscode.window.showErrorMessage(`Monocle: Could not find '${packageJsonPath}'.`);
    return;
  }

  try {
    const pkgObj = readJsonSafe(packageJsonPath);
    if (!pkgObj || typeof pkgObj !== 'object') {
      vscode.window.showErrorMessage(`Monocle: Failed to parse '${packageJsonPath}'.`);
      return;
    }

    if (!pkgObj.dependencies || typeof pkgObj.dependencies !== 'object') {
      pkgObj.dependencies = {};
    }
    pkgObj.dependencies[depName] = depVersion || '1.0.0';

    const sortedDeps = {};
    for (const k of Object.keys(pkgObj.dependencies).sort()) {
      sortedDeps[k] = pkgObj.dependencies[k];
    }
    pkgObj.dependencies = sortedDeps;

    const raw = fs.readFileSync(packageJsonPath, 'utf8');
    const indent = detectIndentUnit(raw) || '  ';
    const eol = detectEol(raw);
    const serialized = JSON.stringify(pkgObj, null, indent).replace(/\n/g, eol) + eol;

    fs.writeFileSync(packageJsonPath, serialized, 'utf8');
    if (typeof onAfterSave === 'function') {
      await onAfterSave(packageJsonPath);
    }
    vscode.window.setStatusBarMessage(
      `Monocle: Added '${depName}@${depVersion}' to package.json`,
      3500
    );
  } catch (err) {
    vscode.window.showErrorMessage(`Monocle: Failed to update package.json: ${err.message}`);
  }
}

module.exports = {
  AsmdefDiagnosticsManager,
  addDependencyToPackageJson
};
