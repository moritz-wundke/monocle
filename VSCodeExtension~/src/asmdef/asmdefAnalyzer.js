const fs = require('fs');
const path = require('path');
const { readJsonSafe, normalizeFsPath } = require('../upmIndexLoader');
const {
  parseJsonAst,
  findProperty,
  astToPlainValue
} = require('./jsonAst');
const { classifyAssemblyKind, parseReferenceToken } = require('./asmdefIndex');

const DIAGNOSTIC_CODES = {
  NAME_MISMATCH: 'monocle.asmdef.nameMismatch',
  SELF_REFERENCE: 'monocle.asmdef.selfReference',
  DUPLICATE_REFERENCE: 'monocle.asmdef.duplicateReference',
  CIRCULAR_DEPENDENCY: 'monocle.asmdef.circularDependency',
  PLATFORM_MISMATCH: 'monocle.asmdef.platformMismatch',
  UNRESOLVED_REFERENCE: 'monocle.asmdef.unresolvedReference',
  MISSING_PACKAGE_DEPENDENCY: 'monocle.asmdef.missingPackageDependency'
};

/**
 * Detect if adding/following edge `startName -> neighborName` leads back to `startName` in `asmdefIndex`.
 * Returns the cycle chain array `['A', 'B', 'A']` or `null`.
 */
function findDependencyCycle(selfIdentSet, selfNormPath, targetAsm, asmdefIndex) {
  if (!targetAsm || !asmdefIndex) return null;

  const visited = new Set();
  const stack = [{ asm: targetAsm, chain: [targetAsm.name] }];

  while (stack.length > 0) {
    const { asm, chain } = stack.pop();
    const key = asm.name.toLowerCase();
    if (selfIdentSet.has(key) || (selfNormPath && normalizeFsPath(asm.fsPath) === selfNormPath)) {
      return chain;
    }
    if (visited.has(key)) continue;
    visited.add(key);

    for (const rawRef of asm.references || []) {
      const resolved = asmdefIndex.resolveReference(rawRef);
      if (resolved && resolved.target) {
        stack.push({
          asm: resolved.target,
          chain: [...chain, resolved.target.name]
        });
      }
    }
  }

  return null;
}

/**
 * Pure analyzer for an `.asmdef` document.
 * Returns structured issue objects with exact AST line/char spans and machine-readable quick-fix metadata.
 *
 * @param {string} filePath
 * @param {string} text
 * @param {import('./asmdefIndex').AsmdefIndex} asmdefIndex
 */
function analyzeAsmdefDocument(filePath, text, asmdefIndex) {
  const issues = [];
  const normPath = normalizeFsPath(filePath);
  const fileStem = path.basename(normPath, path.extname(normPath));
  const { root } = parseJsonAst(text);
  if (!root || root.type !== 'object') return issues;

  const plain = astToPlainValue(root) || {};
  const nameProp = findProperty(root, 'name');
  const rawName =
    nameProp && nameProp.valueNode && nameProp.valueNode.type === 'string'
      ? nameProp.valueNode.value.trim()
      : '';
  const effectiveName = rawName || fileStem;
  const selfNameLower = effectiveName.toLowerCase();

  const indexedSelf = asmdefIndex ? asmdefIndex.getAssemblyByPath(normPath) : null;
  const selfGuid = indexedSelf && indexedSelf.guid ? indexedSelf.guid.toLowerCase() : null;
  const selfIdentSet = new Set([selfNameLower, fileStem.toLowerCase()]);
  if (indexedSelf && indexedSelf.name) {
    selfIdentSet.add(indexedSelf.name.toLowerCase());
  }

  // 1. Filename vs "name" mismatch
  if (nameProp && nameProp.valueNode && rawName && rawName !== fileStem) {
    issues.push({
      code: DIAGNOSTIC_CODES.NAME_MISMATCH,
      severity: 'warning',
      message: `Assembly name '${rawName}' does not match file name '${fileStem}.asmdef'. Unity recommends keeping them identical.`,
      rangeNode: nameProp.valueNode,
      data: {
        expectedName: fileStem,
        actualName: rawName
      }
    });
  }

  const localKind = classifyAssemblyKind({
    includePlatforms: Array.isArray(plain.includePlatforms) ? plain.includePlatforms : [],
    defineConstraints: Array.isArray(plain.defineConstraints) ? plain.defineConstraints : [],
    references: Array.isArray(plain.references) ? plain.references : [],
    precompiledReferences: Array.isArray(plain.precompiledReferences)
      ? plain.precompiledReferences
      : [],
    optionalUnityReferences: Array.isArray(plain.optionalUnityReferences)
      ? plain.optionalUnityReferences
      : []
  });

  const isLocalEditorRestricted =
    localKind === 'editor' || localKind === 'test-editmode';
  const isLocalTestAssembly =
    localKind === 'test-editmode' || localKind === 'test-playmode';

  // Determine owning UPM package (if inside a writable package) for cross-package dependency validation
  const scope = asmdefIndex ? asmdefIndex.findOwningScope(normPath) : null;
  const owningPkg = scope && !scope.isAssets ? scope.pkg : null;
  let owningPkgJson = null;
  let owningPkgJsonPath = null;
  let declaredPkgDeps = null;

  if (owningPkg && !owningPkg.isReadOnly && owningPkg.resolvedPath) {
    owningPkgJsonPath = path.join(owningPkg.resolvedPath, 'package.json');
    owningPkgJson = readJsonSafe(owningPkgJsonPath);
    if (owningPkgJson && typeof owningPkgJson === 'object') {
      const deps = owningPkgJson.dependencies || {};
      declaredPkgDeps = new Set(Object.keys(deps));
      declaredPkgDeps.add(owningPkg.name);
    }
  }

  const refsProp = findProperty(root, 'references');
  if (!refsProp || !refsProp.valueNode || refsProp.valueNode.type !== 'array') {
    return issues;
  }

  const refElements = refsProp.valueNode.elements || [];
  const seenResolvedKeys = new Map(); // canonicalKey -> firstIndex

  for (let idx = 0; idx < refElements.length; idx++) {
    const el = refElements[idx];
    if (!el || el.type !== 'string') continue;

    const rawVal = el.value.trim();
    if (!rawVal) continue;

    const tok = parseReferenceToken(rawVal);
    const resolved = asmdefIndex ? asmdefIndex.resolveReference(rawVal) : null;
    const target = resolved ? resolved.target : null;
    const knownFallback = resolved ? resolved.knownFallback : null;

    // 2. Self-reference check
    const isSelfByName = !tok.isGuid && tok.name && tok.name.toLowerCase() === selfNameLower;
    const isSelfByGuid = Boolean(tok.isGuid && selfGuid && tok.guid === selfGuid);
    const isSelfByTarget = Boolean(
      target && normalizeFsPath(target.fsPath) === normPath
    );

    if (isSelfByName || isSelfByGuid || isSelfByTarget) {
      issues.push({
        code: DIAGNOSTIC_CODES.SELF_REFERENCE,
        severity: 'error',
        message: `Assembly '${effectiveName}' cannot reference itself.`,
        rangeNode: el,
        data: { refIndex: idx, rawRef: rawVal }
      });
      continue;
    }

    // 3. Duplicate reference check (catches duplicate strings AND mixed Name + GUID pointing to same assembly!)
    const canonicalKey = target
      ? `target:${target.name.toLowerCase()}`
      : knownFallback
        ? `known:${knownFallback.name.toLowerCase()}`
        : tok.isGuid
          ? `guid:${tok.guid}`
          : `name:${(tok.name || '').toLowerCase()}`;

    if (seenResolvedKeys.has(canonicalKey)) {
      const displayTarget = (target && target.name) || (knownFallback && knownFallback.name) || rawVal;
      issues.push({
        code: DIAGNOSTIC_CODES.DUPLICATE_REFERENCE,
        severity: 'warning',
        message: `Duplicate reference to '${displayTarget}'.`,
        rangeNode: el,
        data: { refIndex: idx, rawRef: rawVal }
      });
      continue;
    }
    seenResolvedKeys.set(canonicalKey, idx);

    // 4. Unresolved reference check
    if (!target && !knownFallback) {
      issues.push({
        code: DIAGNOSTIC_CODES.UNRESOLVED_REFERENCE,
        severity: 'warning',
        message: tok.isGuid
          ? `Cannot resolve assembly GUID '${tok.guid}' in project or registered UPM packages.`
          : `Cannot find assembly definition '${rawVal}' in project or registered UPM packages.`,
        rangeNode: el,
        data: { refIndex: idx, rawRef: rawVal }
      });
      continue;
    }

    if (!target) continue;

    // 5. Circular dependency check (A -> B -> ... -> A)
    const cycle = findDependencyCycle(selfIdentSet, normPath, target, asmdefIndex);
    if (cycle) {
      const cycleDisplay = [effectiveName, ...cycle].join(' → ');
      issues.push({
        code: DIAGNOSTIC_CODES.CIRCULAR_DEPENDENCY,
        severity: 'error',
        message: `Circular assembly dependency detected: ${cycleDisplay}.`,
        rangeNode: el,
        data: { refIndex: idx, rawRef: rawVal, cycle: [effectiveName, ...cycle] }
      });
    }

    // 6. Platform compatibility check (Runtime assembly referencing Editor-only assembly)
    const isTargetEditorRestricted =
      target.kind === 'editor' || target.kind === 'test-editmode';
    if (!isLocalEditorRestricted && isTargetEditorRestricted) {
      issues.push({
        code: DIAGNOSTIC_CODES.PLATFORM_MISMATCH,
        severity: 'warning',
        message: `Non-Editor assembly '${effectiveName}' references Editor-only assembly '${target.name}'. Player builds will fail unless '${effectiveName}' is restricted to Editor.`,
        rangeNode: el,
        data: {
          refIndex: idx,
          rawRef: rawVal,
          targetName: target.name
        }
      });
    }

    // 7. Cross-package UPM dependency check (.asmdef <-> package.json)
    if (
      owningPkg &&
      declaredPkgDeps &&
      !isLocalTestAssembly &&
      target.packageName &&
      target.packageName !== owningPkg.name
    ) {
      const targetPkg = asmdefIndex.getPackagesMap().get(target.packageName);
      const isBuiltInModule = Boolean(targetPkg && targetPkg.isModule);
      if (!isBuiltInModule && !declaredPkgDeps.has(target.packageName)) {
        const targetVer = (targetPkg && targetPkg.version) || '1.0.0';
        issues.push({
          code: DIAGNOSTIC_CODES.MISSING_PACKAGE_DEPENDENCY,
          severity: 'warning',
          message: `Assembly '${target.name}' belongs to UPM package '${target.packageName}', which is not listed in '${owningPkg.name}/package.json' dependencies.`,
          rangeNode: el,
          data: {
            owningPackageName: owningPkg.name,
            owningPackageJsonPath: owningPkgJsonPath,
            dependencyPackageName: target.packageName,
            dependencyVersion: targetVer
          }
        });
      }
    }
  }

  return issues;
}

/**
 * Pure analyzer for an `.asmref` document.
 */
function analyzeAsmrefDocument(filePath, text, asmdefIndex) {
  const issues = [];
  const { root } = parseJsonAst(text);
  if (!root || root.type !== 'object') return issues;

  const refProp = findProperty(root, 'reference');
  if (!refProp || !refProp.valueNode || refProp.valueNode.type !== 'string') {
    return issues;
  }

  const rawVal = refProp.valueNode.value.trim();
  if (!rawVal) {
    issues.push({
      code: DIAGNOSTIC_CODES.UNRESOLVED_REFERENCE,
      severity: 'warning',
      message: `Assembly Definition Reference 'reference' cannot be empty.`,
      rangeNode: refProp.valueNode,
      data: { rawRef: '' }
    });
    return issues;
  }

  const resolved = asmdefIndex ? asmdefIndex.resolveReference(rawVal) : null;
  if (resolved && !resolved.target && !resolved.knownFallback) {
    issues.push({
      code: DIAGNOSTIC_CODES.UNRESOLVED_REFERENCE,
      severity: 'warning',
      message: resolved.isGuid
        ? `Cannot resolve target assembly GUID '${resolved.guid}'.`
        : `Cannot find target assembly '${rawVal}'.`,
      rangeNode: refProp.valueNode,
      data: { rawRef: rawVal }
    });
  }

  return issues;
}

module.exports = {
  DIAGNOSTIC_CODES,
  findDependencyCycle,
  analyzeAsmdefDocument,
  analyzeAsmrefDocument
};
