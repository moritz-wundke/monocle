const fs = require('fs');
const path = require('path');
const { normalizeFsPath, pathsEqual, isPathInside } = require('../upmIndexLoader');

const STRUCTURAL_FOLDER_NAMES = new Set([
  'runtime',
  'scripts',
  'script',
  'src',
  'source',
  'code'
]);

const CSHARP_KEYWORDS = new Set([
  'abstract', 'as', 'base', 'bool', 'break', 'byte', 'case', 'catch', 'char', 'checked',
  'class', 'const', 'continue', 'decimal', 'default', 'delegate', 'do', 'double', 'else',
  'enum', 'event', 'explicit', 'extern', 'false', 'finally', 'fixed', 'float', 'for',
  'foreach', 'goto', 'if', 'implicit', 'in', 'int', 'interface', 'internal', 'is', 'lock',
  'long', 'namespace', 'new', 'null', 'object', 'operator', 'out', 'override', 'params',
  'private', 'protected', 'public', 'readonly', 'ref', 'return', 'sbyte', 'sealed', 'short',
  'sizeof', 'stackalloc', 'static', 'string', 'struct', 'switch', 'this', 'throw', 'true',
  'try', 'typeof', 'uint', 'ulong', 'unchecked', 'unsafe', 'ushort', 'using', 'virtual',
  'void', 'volatile', 'while'
]);

/**
 * Convert an arbitrary folder/package token (e.g. "my-cool_feature" or "2d-sprites") into a valid C# PascalCase identifier.
 */
function toPascalIdentifier(raw) {
  if (!raw) return '';
  const cleaned = String(raw)
    .replace(/~$/, '')
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim();
  if (!cleaned) return '';

  const joined = cleaned
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');

  if (!joined) return '';
  let ident = /^[0-9]/.test(joined) ? `_${joined}` : joined;
  if (CSHARP_KEYWORDS.has(ident.toLowerCase())) {
    ident = `@${ident}`;
  }
  return ident;
}

/**
 * Sanitize a dotted namespace string (`Foo.Bar-Baz.123` -> `Foo.BarBaz._123`).
 */
function sanitizeNamespace(rawNs) {
  if (!rawNs) return '';
  return String(rawNs)
    .split('.')
    .map((seg) => {
      const trimmed = seg.trim();
      if (!trimmed) return '';
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(trimmed)) return trimmed;
      return toPascalIdentifier(trimmed);
    })
    .filter(Boolean)
    .join('.');
}

/**
 * Read Unity's configured `m_ProjectGenerationRootNamespace` from `ProjectSettings/EditorSettings.asset`.
 */
function readUnityEditorRootNamespace(projectRoot) {
  if (!projectRoot) return '';
  try {
    const editorSettingsPath = path.join(projectRoot, 'ProjectSettings', 'EditorSettings.asset');
    if (!fs.existsSync(editorSettingsPath)) return '';
    const content = fs.readFileSync(editorSettingsPath, 'utf8');
    const match = /^\s*m_ProjectGenerationRootNamespace:\s*(.*)$/m.exec(content);
    if (!match || !match[1]) return '';
    const val = match[1].trim().replace(/^['"]|['"]$/g, '');
    return sanitizeNamespace(val);
  } catch {
    return '';
  }
}

/**
 * Read Unity's major.minor version (e.g. "6000.0" or "2022.3") from `ProjectSettings/ProjectVersion.txt`.
 */
function readUnityMajorMinorVersion(projectRoot) {
  if (!projectRoot) return '2022.3';
  try {
    const verPath = path.join(projectRoot, 'ProjectSettings', 'ProjectVersion.txt');
    if (!fs.existsSync(verPath)) return '2022.3';
    const content = fs.readFileSync(verPath, 'utf8');
    const match = /m_EditorVersion:\s*([0-9]+\.[0-9]+)/.exec(content);
    return match && match[1] ? match[1] : '2022.3';
  } catch {
    return '2022.3';
  }
}

/**
 * Derive a clean PascalCase assembly/namespace prefix from a UPM package name (e.g. `com.moritzwundke.my-pkg` -> `Moritzwundke.MyPkg`).
 * If the package already contains an existing `.asmdef`, derives the prefix from that assembly's naming convention!
 */
function inferPackagePrefix(pkg, asmdefIndex) {
  if (!pkg) return '';

  if (asmdefIndex && pkg.name) {
    const existing = asmdefIndex.getAssembliesInPackage(pkg.name);
    if (existing.length > 0) {
      const runtimeAsm = existing.find((a) => a.kind === 'runtime');
      if (runtimeAsm) {
        return runtimeAsm.rootNamespace || runtimeAsm.name;
      }
      // Strip .Editor / .Tests suffixes from an existing Editor/Test assembly
      const sample = existing[0].rootNamespace || existing[0].name;
      const stripped = sample
        .replace(/\.(Editor\.Tests|Tests\.Editor|Editor|Tests)$/i, '')
        .trim();
      if (stripped) return stripped;
    }
  }

  const parts = String(pkg.name || '')
    .split('.')
    .filter(Boolean);
  if (parts.length >= 3 && /^(com|io|org|net|dev|app|gg)$/i.test(parts[0])) {
    parts.shift();
  }
  if (parts.length > 0 && /^unity$/i.test(parts[0]) && parts.length >= 2) {
    return ['Unity', ...parts.slice(1).map(toPascalIdentifier)].join('.');
  }
  return parts.map(toPascalIdentifier).filter(Boolean).join('.');
}

function getRelativeSegments(fromDir, toDir) {
  if (!fromDir || !toDir || pathsEqual(fromDir, toDir)) return [];
  if (!isPathInside(toDir, fromDir)) return [];
  const rel = path.relative(fromDir, toDir);
  if (!rel || rel === '.') return [];
  return rel.split(/[\\/]+/).filter(Boolean);
}

/**
 * Resolve full Unity context for a target directory or file path:
 * - Writability (`Assets/`, `Packages/<embedded>`, or writable `Local` UPM package)
 * - Owning package or `Assets/`
 * - Nearest governing `.asmdef` (including via `.asmref`)
 * - Folder role (`runtime`, `editor`, `test-editmode`, `test-playmode`)
 * - Effective C# `$NAMESPACE$` (Rider-compatible `.asmdef`-relative namespace calculation)
 */
function resolveTargetContext(rawTargetPath, asmdefIndex, projectRoot) {
  if (!rawTargetPath) return null;
  const normTarget = normalizeFsPath(rawTargetPath);
  let targetDir = normTarget;
  try {
    if (fs.existsSync(normTarget) && fs.statSync(normTarget).isFile()) {
      targetDir = path.dirname(normTarget);
    }
  } catch {
    if (path.extname(normTarget)) {
      targetDir = path.dirname(normTarget);
    }
  }

  const normProjectRoot = projectRoot ? normalizeFsPath(projectRoot) : asmdefIndex?.getProjectRoot();
  const scope = asmdefIndex ? asmdefIndex.findOwningScope(targetDir) : null;

  let isAssets = false;
  let isPackagesRoot = false;
  let pkg = null;
  let scopeRoot = null;
  let isWritable = false;

  if (scope) {
    isAssets = scope.isAssets;
    pkg = scope.pkg;
    scopeRoot = scope.scopeRoot;
    isWritable = isAssets ? true : Boolean(pkg && !pkg.isReadOnly);
  } else if (normProjectRoot) {
    const assetsRoot = path.join(normProjectRoot, 'Assets');
    const packagesDir = path.join(normProjectRoot, 'Packages');
    if (isPathInside(targetDir, assetsRoot)) {
      isAssets = true;
      scopeRoot = assetsRoot;
      isWritable = true;
    } else if (pathsEqual(targetDir, packagesDir)) {
      isPackagesRoot = true;
      scopeRoot = packagesDir;
      isWritable = true;
    } else if (isPathInside(targetDir, packagesDir)) {
      // Unindexed embedded package directory under Packages/<folder>
      scopeRoot = targetDir;
      isWritable = true;
    }
  }

  const governing = asmdefIndex ? asmdefIndex.findGoverningAssembly(targetDir) : null;
  const relFromScope = scopeRoot ? getRelativeSegments(scopeRoot, targetDir) : [];

  const hasEditorAncestor = relFromScope.some((s) => s.toLowerCase() === 'editor');
  const hasTestsAncestor = relFromScope.some(
    (s) => s.toLowerCase() === 'tests' || s.toLowerCase() === 'test'
  );

  let role = 'runtime';
  if (governing && governing.assembly) {
    if (governing.assembly.kind === 'runtime' && hasEditorAncestor) {
      role = 'editor';
    } else {
      role = governing.assembly.kind;
    }
  } else if (hasTestsAncestor && hasEditorAncestor) {
    role = 'test-editmode';
  } else if (hasTestsAncestor) {
    role = 'test-playmode';
  } else if (hasEditorAncestor) {
    role = 'editor';
  }

  // Calculate effective C# namespace (Rider's "Use assembly definition folder as namespace root")
  let baseNamespace = '';
  let subSegments = [];

  if (governing && governing.assembly) {
    baseNamespace =
      governing.assembly.rootNamespace ||
      (pkg ? sanitizeNamespace(governing.assembly.name) : readUnityEditorRootNamespace(normProjectRoot));
    subSegments = getRelativeSegments(governing.asmdefDir, targetDir);
  } else if (pkg) {
    baseNamespace = inferPackagePrefix(pkg, asmdefIndex);
    subSegments = [...relFromScope];
  } else if (isAssets) {
    baseNamespace = readUnityEditorRootNamespace(normProjectRoot);
    subSegments = [...relFromScope];
  }

  // Strip structural prefix segments (Runtime, Scripts, Src) and avoid duplicate .Editor.Editor or .Tests.Tests
  const cleanedSubSegments = [];
  for (let i = 0; i < subSegments.length; i++) {
    const seg = subSegments[i];
    const lower = seg.toLowerCase();
    if (cleanedSubSegments.length === 0 && STRUCTURAL_FOLDER_NAMES.has(lower)) {
      continue;
    }
    const pascal = toPascalIdentifier(seg);
    if (!pascal) continue;

    const currentFull = [baseNamespace, ...cleanedSubSegments].filter(Boolean).join('.');
    if (
      currentFull &&
      currentFull.toLowerCase().endsWith(`.${pascal.toLowerCase()}`) ||
      currentFull.toLowerCase() === pascal.toLowerCase()
    ) {
      continue;
    }
    cleanedSubSegments.push(pascal);
  }

  const effectiveNamespace = [baseNamespace, ...cleanedSubSegments]
    .filter(Boolean)
    .join('.');

  return {
    targetDir,
    projectRoot: normProjectRoot,
    scopeRoot,
    isAssets,
    isPackagesRoot,
    pkg,
    isWritable,
    governingAssembly: governing ? governing.assembly : null,
    governingAsmdefDir: governing ? governing.asmdefDir : null,
    viaAsmref: governing ? governing.viaAsmref : null,
    role,
    effectiveNamespace
  };
}

/**
 * Compute smart defaults (`name`, `rootNamespace`, and pre-wired `references`) when creating a new
 * Runtime, Editor, EditMode Test, or PlayMode Test `.asmdef` inside `targetDir`.
 */
function suggestAssemblyDefaults(targetDir, kind, asmdefIndex, projectRoot, configuredRefStyle = 'auto') {
  const ctx = resolveTargetContext(targetDir, asmdefIndex, projectRoot);
  const style = asmdefIndex
    ? asmdefIndex.detectPreferredReferenceStyle(targetDir, configuredRefStyle)
    : 'name';

  let basePrefix = '';
  let candidateSiblingAssemblies = [];

  if (ctx && ctx.pkg) {
    basePrefix = inferPackagePrefix(ctx.pkg, asmdefIndex);
    candidateSiblingAssemblies = asmdefIndex
      ? asmdefIndex.getAssembliesInPackage(ctx.pkg.name)
      : [];
  } else if (ctx && ctx.isAssets) {
    const editorRootNs = readUnityEditorRootNamespace(ctx.projectRoot);
    const projectPrefix =
      editorRootNs || toPascalIdentifier(path.basename(ctx.projectRoot || 'Project'));
    const relSegs = getRelativeSegments(ctx.scopeRoot, ctx.targetDir)
      .filter((s) => !STRUCTURAL_FOLDER_NAMES.has(s.toLowerCase()))
      .filter((s) => !/^(editor|tests|test|playmode|editmode)$/i.test(s))
      .map(toPascalIdentifier)
      .filter(Boolean);

    basePrefix = [projectPrefix, ...relSegs].filter(Boolean).join('.');

    // Discover sibling assemblies under the same Assets feature parent folder
    if (asmdefIndex) {
      const featureRoot =
        relSegs.length > 0
          ? path.join(ctx.scopeRoot, getRelativeSegments(ctx.scopeRoot, ctx.targetDir)[0])
          : ctx.scopeRoot;
      candidateSiblingAssemblies = asmdefIndex
        .getProjectAssemblies()
        .filter((a) => isPathInside(a.dirPath, featureRoot));
    }
  } else {
    basePrefix = toPascalIdentifier(path.basename(targetDir)) || 'NewAssembly';
  }

  let suggestedName = basePrefix;
  if (kind === 'editor') {
    suggestedName = basePrefix.endsWith('.Editor') ? basePrefix : `${basePrefix}.Editor`;
  } else if (kind === 'test-editmode') {
    const clean = basePrefix.replace(/\.(Editor|Tests)$/i, '');
    suggestedName = `${clean}.Editor.Tests`;
  } else if (kind === 'test-playmode') {
    const clean = basePrefix.replace(/\.(Editor|Tests)$/i, '');
    suggestedName = `${clean}.Tests`;
  }

  // Pre-wire sibling & TestRunner references automatically!
  const refs = [];
  const seenTargets = new Set();

  const pushAsmRef = (asmRecordOrBuiltinName, builtinGuid = null) => {
    if (!asmRecordOrBuiltinName) return;
    if (typeof asmRecordOrBuiltinName === 'string') {
      const key = asmRecordOrBuiltinName.toLowerCase();
      if (seenTargets.has(key)) return;
      seenTargets.add(key);

      // Try resolving from indexed packages first (e.g. com.unity.test-framework)
      const indexed = asmdefIndex ? asmdefIndex.getPrimaryAssemblyByName(asmRecordOrBuiltinName) : null;
      if (indexed) {
        refs.push(asmdefIndex.formatReference(indexed, style));
      } else if (style === 'guid' && builtinGuid) {
        refs.push(`GUID:${builtinGuid}`);
      } else {
        refs.push(asmRecordOrBuiltinName);
      }
      return;
    }

    const key = asmRecordOrBuiltinName.name.toLowerCase();
    if (key === suggestedName.toLowerCase() || seenTargets.has(key)) return;
    seenTargets.add(key);
    refs.push(
      asmdefIndex
        ? asmdefIndex.formatReference(asmRecordOrBuiltinName, style)
        : asmRecordOrBuiltinName.name
    );
  };

  const siblingRuntime = candidateSiblingAssemblies.find((a) => a.kind === 'runtime');
  const siblingEditor = candidateSiblingAssemblies.find((a) => a.kind === 'editor');

  if (kind === 'editor') {
    if (siblingRuntime) pushAsmRef(siblingRuntime);
  } else if (kind === 'test-editmode') {
    pushAsmRef('UnityEngine.TestRunner', '27619889b8ba8c24d80f49ee34dbb44a');
    pushAsmRef('UnityEditor.TestRunner', '0acc523941302664db1f4e527237feb3');
    if (siblingRuntime) pushAsmRef(siblingRuntime);
    if (siblingEditor) pushAsmRef(siblingEditor);
  } else if (kind === 'test-playmode') {
    pushAsmRef('UnityEngine.TestRunner', '27619889b8ba8c24d80f49ee34dbb44a');
    if (siblingRuntime) pushAsmRef(siblingRuntime);
  }

  return {
    name: suggestedName,
    rootNamespace: sanitizeNamespace(suggestedName),
    references: refs,
    referenceStyle: style
  };
}

module.exports = {
  STRUCTURAL_FOLDER_NAMES,
  toPascalIdentifier,
  sanitizeNamespace,
  readUnityEditorRootNamespace,
  readUnityMajorMinorVersion,
  inferPackagePrefix,
  resolveTargetContext,
  suggestAssemblyDefaults
};
