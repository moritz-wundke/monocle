const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const { isPathInside } = require('../upmIndexLoader');
const {
  toPascalIdentifier,
  sanitizeNamespace,
  resolveTargetContext,
  suggestAssemblyDefaults
} = require('./unityContext');
const { ASMDEF_KINDS, serializeAsmdef, serializeAsmref } = require('./asmdefTemplates');
const {
  getTemplateById,
  getTemplatesForRole,
  renderScriptTemplate
} = require('./scriptTemplates');
const {
  isValidUpmPackageId,
  suggestDisplayNameFromPackageId,
  suggestNamespaceFromPackageId,
  scaffoldUpmPackageOnDisk
} = require('./packageWizard');

function getConfiguredRefStyle() {
  return vscode.workspace
    .getConfiguration('monocle')
    .get('asmdef.referenceStyle', 'auto');
}

function getConfiguredFileHeader() {
  return vscode.workspace
    .getConfiguration('monocle')
    .get('templates.fileHeader', '');
}

/**
 * Resolve target filesystem path from:
 *  - a VS Code `Uri` (from standard Explorer context menu)
 *  - a Monocle UPM tree node (`{ fsPath, pkg, kind }`)
 *  - the active text editor's directory
 *  - a quick-pick of writable roots (`Assets/` + editable UPM packages) when invoked from Command Palette!
 */
async function resolveInvocationTargetContext(arg, asmdefIndex, projectRoot) {
  if (!projectRoot) {
    vscode.window.showWarningMessage('Monocle: Open a Unity project workspace first.');
    return null;
  }

  let candidatePath = null;
  if (arg instanceof vscode.Uri) {
    candidatePath = arg.fsPath;
  } else if (arg && typeof arg.fsPath === 'string') {
    candidatePath = arg.fsPath;
  } else if (
    vscode.window.activeTextEditor &&
    vscode.window.activeTextEditor.document &&
    vscode.window.activeTextEditor.document.uri.scheme === 'file'
  ) {
    const activeCtx = resolveTargetContext(
      vscode.window.activeTextEditor.document.uri.fsPath,
      asmdefIndex,
      projectRoot
    );
    if (activeCtx && activeCtx.isWritable && !activeCtx.isPackagesRoot) {
      return activeCtx;
    }
  }

  if (candidatePath) {
    const ctx = resolveTargetContext(candidatePath, asmdefIndex, projectRoot);
    if (!ctx || !ctx.isWritable) {
      if (ctx && ctx.pkg && ctx.pkg.isReadOnly) {
        vscode.window.showWarningMessage(
          `Monocle: '${ctx.pkg.displayName}' is a read-only UPM package. Embed it into Packages/ first to add files.`
        );
      } else {
        vscode.window.showWarningMessage(
          'Monocle: Select a folder inside Assets/ or an editable UPM package.'
        );
      }
      return null;
    }
    return ctx;
  }

  // Invoked via Command Palette without an active writable file: offer quick-pick of Assets/ + editable packages
  const roots = [];
  const assetsDir = path.join(projectRoot, 'Assets');
  if (fs.existsSync(assetsDir)) {
    roots.push({
      label: '$(folder) Assets',
      description: 'Host Unity project Assets/',
      targetDir: assetsDir
    });
  }
  if (asmdefIndex) {
    for (const pkg of asmdefIndex.getPackagesMap().values()) {
      if (pkg && !pkg.isReadOnly && pkg.resolvedPath && fs.existsSync(pkg.resolvedPath)) {
        roots.push({
          label: `$(package) ${pkg.displayName || pkg.name}`,
          description: pkg.name,
          targetDir: pkg.resolvedPath
        });
      }
    }
  }

  if (roots.length === 0) {
    vscode.window.showWarningMessage('Monocle: No writable Assets/ or editable UPM packages found.');
    return null;
  }
  if (roots.length === 1) {
    return resolveTargetContext(roots[0].targetDir, asmdefIndex, projectRoot);
  }

  const picked = await vscode.window.showQuickPick(roots, {
    title: 'Select Target Unity Folder or Editable Package',
    placeHolder: 'Choose where to create the new Unity asset'
  });
  if (!picked) return null;
  return resolveTargetContext(picked.targetDir, asmdefIndex, projectRoot);
}

async function openFileAtCursor(filePath, cursorLine = 0, cursorChar = 0) {
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(filePath));
  const pos = new vscode.Position(
    Math.max(0, Math.min(cursorLine, Math.max(0, doc.lineCount - 1))),
    Math.max(0, cursorChar)
  );
  const editor = await vscode.window.showTextDocument(doc, { preview: false });
  editor.selection = new vscode.Selection(pos, pos);
  editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  return editor;
}

/**
 * Create a new Unity `.asmdef` of `kind` ('runtime' | 'editor' | 'test-editmode' | 'test-playmode').
 */
async function createAssemblyDefinition(arg, kind, asmdefIndex, projectRoot, onAfterCreate) {
  const ctx = await resolveInvocationTargetContext(arg, asmdefIndex, projectRoot);
  if (!ctx) return;

  const defaults = suggestAssemblyDefaults(
    ctx.targetDir,
    kind,
    asmdefIndex,
    projectRoot,
    getConfiguredRefStyle()
  );
  const kindMeta = ASMDEF_KINDS.find((k) => k.id === kind) || ASMDEF_KINDS[0];

  const rawInput = await vscode.window.showInputBox({
    title: `New ${kindMeta.label}`,
    prompt:
      'Enter assembly name (optional subfolder prefix supported, e.g. Editor/MyPkg.Editor)',
    value: defaults.name,
    valueSelection: [0, defaults.name.length],
    validateInput: (val) => {
      if (!val || !val.trim()) return 'Assembly name cannot be empty.';
      const cleaned = val.trim().replace(/\.asmdef$/i, '');
      const baseName = path.basename(cleaned);
      if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(baseName)) {
        return 'Assembly name must start with a letter/underscore and contain only letters, digits, dots, underscores, or hyphens.';
      }
      const targetFile = path.resolve(ctx.targetDir, `${cleaned}.asmdef`);
      if (ctx.scopeRoot && !isPathInside(targetFile, ctx.scopeRoot)) {
        return 'Target path must remain inside the current package or Assets/ directory.';
      }
      if (fs.existsSync(targetFile)) {
        return `File '${path.basename(targetFile)}' already exists.`;
      }
      return null;
    }
  });

  if (!rawInput) return;

  const cleanedRel = rawInput.trim().replace(/\.asmdef$/i, '');
  const targetPath = path.resolve(ctx.targetDir, `${cleanedRel}.asmdef`);
  const asmName = path.basename(cleanedRel);

  // Re-evaluate defaults if user typed a relative subfolder like `Tests/Editor/Foo.Editor.Tests`
  const finalDir = path.dirname(targetPath);
  const finalDefaults =
    finalDir !== ctx.targetDir
      ? suggestAssemblyDefaults(finalDir, kind, asmdefIndex, projectRoot, getConfiguredRefStyle())
      : defaults;

  const rootNamespace = sanitizeNamespace(asmName);
  const content = serializeAsmdef({
    name: asmName,
    rootNamespace,
    kind,
    references: finalDefaults.references.filter(
      (r) => r.toLowerCase() !== asmName.toLowerCase()
    )
  });

  try {
    fs.mkdirSync(finalDir, { recursive: true });
    fs.writeFileSync(targetPath, content, 'utf8');
    if (typeof onAfterCreate === 'function') await onAfterCreate(targetPath);
    await openFileAtCursor(targetPath, 1, 4);
  } catch (err) {
    vscode.window.showErrorMessage(`Monocle: Failed to create .asmdef: ${err.message}`);
  }
}

/**
 * Create a new Unity `.asmref` pointing to an existing project or UPM `.asmdef`.
 */
async function createAssemblyReference(arg, asmdefIndex, projectRoot, onAfterCreate) {
  const ctx = await resolveInvocationTargetContext(arg, asmdefIndex, projectRoot);
  if (!ctx) return;

  const assemblies = asmdefIndex ? asmdefIndex.getAllAssemblies() : [];
  if (assemblies.length === 0) {
    vscode.window.showWarningMessage(
      'Monocle: No .asmdef assemblies found in this workspace to reference.'
    );
    return;
  }

  const items = assemblies.map((asm) => {
    const scopeBadge = asm.isProjectAsset
      ? 'Assets'
      : asm.isReadOnly
        ? `${asm.packageName} (RO)`
        : `${asm.packageName}`;
    return {
      label: `$(symbol-namespace) ${asm.name}`,
      description: `[${asm.kind}] — ${scopeBadge}`,
      detail: asm.guid ? `GUID:${asm.guid} • ${asm.fsPath}` : asm.fsPath,
      asm
    };
  });

  const picked = await vscode.window.showQuickPick(items, {
    title: 'New Assembly Definition Reference (.asmref)',
    placeHolder: 'Select the target assembly definition to extend into this folder',
    matchOnDescription: true,
    matchOnDetail: true
  });
  if (!picked) return;

  const style = asmdefIndex.detectPreferredReferenceStyle(
    ctx.targetDir,
    getConfiguredRefStyle()
  );
  const formattedRef = asmdefIndex.formatReference(picked.asm, style);
  const suggestedFileStem = picked.asm.name;

  const rawFileName = await vscode.window.showInputBox({
    title: `Save .asmref for '${picked.asm.name}'`,
    prompt: 'Enter .asmref file name',
    value: suggestedFileStem,
    valueSelection: [0, suggestedFileStem.length],
    validateInput: (val) => {
      if (!val || !val.trim()) return 'File name cannot be empty.';
      const cleaned = val.trim().replace(/\.asmref$/i, '');
      const candidate = path.resolve(ctx.targetDir, `${cleaned}.asmref`);
      if (ctx.scopeRoot && !isPathInside(candidate, ctx.scopeRoot)) {
        return 'Path must stay inside the current package or Assets/ directory.';
      }
      if (fs.existsSync(candidate)) {
        return `'${path.basename(candidate)}' already exists.`;
      }
      return null;
    }
  });
  if (!rawFileName) return;

  const cleanedStem = rawFileName.trim().replace(/\.asmref$/i, '');
  const targetPath = path.resolve(ctx.targetDir, `${cleanedStem}.asmref`);

  try {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, serializeAsmref(formattedRef), 'utf8');
    if (typeof onAfterCreate === 'function') await onAfterCreate(targetPath);
    await openFileAtCursor(targetPath, 1, 4);
  } catch (err) {
    vscode.window.showErrorMessage(`Monocle: Failed to create .asmref: ${err.message}`);
  }
}

/**
 * Create a file from a specific Unity C#, Shader, or UI Toolkit template (`templateId`).
 */
async function createFromScriptTemplate(arg, templateId, asmdefIndex, projectRoot, onAfterCreate) {
  const ctx = await resolveInvocationTargetContext(arg, asmdefIndex, projectRoot);
  if (!ctx) return;

  const tmpl = getTemplateById(templateId);
  if (!tmpl) return;

  const nsHint = ctx.effectiveNamespace
    ? `namespace ${ctx.effectiveNamespace}`
    : 'global namespace';

  const rawInput = await vscode.window.showInputBox({
    title: `New ${tmpl.label}`,
    prompt: `Enter ${tmpl.label} name (${nsHint}; relative paths like Subfolder/${tmpl.defaultName} supported)`,
    value: tmpl.defaultName,
    valueSelection: [0, tmpl.defaultName.length],
    validateInput: (val) => {
      if (!val || !val.trim()) return 'Name cannot be empty.';
      const stripped = stripMatchingExtension(val.trim(), tmpl.extension);
      const base = path.basename(stripped);
      if (tmpl.extension === '.cs' && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(base)) {
        return 'C# script name must be a valid C# identifier (letters, digits, underscore; cannot start with a digit).';
      }
      const candidate = path.resolve(ctx.targetDir, `${stripped}${tmpl.extension}`);
      if (ctx.scopeRoot && !isPathInside(candidate, ctx.scopeRoot)) {
        return 'Path must stay inside the current package or Assets/ directory.';
      }
      if (fs.existsSync(candidate)) {
        return `'${path.basename(candidate)}' already exists.`;
      }
      return null;
    }
  });
  if (!rawInput) return;

  const strippedRel = stripMatchingExtension(rawInput.trim(), tmpl.extension);
  const targetPath = path.resolve(ctx.targetDir, `${strippedRel}${tmpl.extension}`);
  const finalDir = path.dirname(targetPath);
  const finalCtx =
    finalDir !== ctx.targetDir
      ? resolveTargetContext(finalDir, asmdefIndex, projectRoot) || ctx
      : ctx;

  const rawBaseName = path.basename(strippedRel);
  const className = tmpl.extension === '.cs' ? rawBaseName : toPascalIdentifier(rawBaseName) || rawBaseName;

  let targetType;
  if (tmpl.promptsTargetType) {
    const inferredTarget =
      className.replace(/(Editor|Inspector|Drawer|PropertyDrawer)$/, '') ||
      tmpl.promptsTargetType.placeHolder;
    const pickedTarget = await vscode.window.showInputBox({
      title: `${tmpl.label} — Target Type`,
      prompt: tmpl.promptsTargetType.prompt,
      value: inferredTarget,
      valueSelection: [0, inferredTarget.length]
    });
    if (pickedTarget === undefined) return;
    targetType = pickedTarget.trim() || inferredTarget;
  }

  const rendered = renderScriptTemplate(templateId, {
    className,
    namespace: finalCtx.effectiveNamespace,
    targetType,
    header: getConfiguredFileHeader(),
    projectRoot
  });

  try {
    fs.mkdirSync(finalDir, { recursive: true });
    fs.writeFileSync(targetPath, rendered.content, 'utf8');
    if (typeof onAfterCreate === 'function') await onAfterCreate(targetPath);
    await openFileAtCursor(targetPath, rendered.cursorLine, rendered.cursorChar);
  } catch (err) {
    vscode.window.showErrorMessage(`Monocle: Failed to create ${tmpl.label}: ${err.message}`);
  }
}

function stripMatchingExtension(input, ext) {
  if (input.toLowerCase().endsWith(ext.toLowerCase())) {
    return input.slice(0, -ext.length);
  }
  return input;
}

/**
 * Unified "New Unity..." QuickPick launcher (`monocle.newUnityItem`) presenting context-prioritized
 * Assemblies, C# Scripts, Tests, Shaders, UI Toolkit files, and the UPM Package Wizard.
 */
async function showNewUnityItemPicker(arg, asmdefIndex, projectRoot, onAfterCreate) {
  const ctx = await resolveInvocationTargetContext(arg, asmdefIndex, projectRoot);
  if (!ctx) return;

  const items = [];

  // 1. Assemblies section
  items.push({
    label: 'Assemblies & Modularization',
    kind: vscode.QuickPickItemKind.Separator
  });

  const orderedAsmKinds = [...ASMDEF_KINDS].sort((a, b) => {
    const aMatch = a.id === ctx.role ? 0 : 1;
    const bMatch = b.id === ctx.role ? 0 : 1;
    return aMatch - bMatch;
  });

  for (const k of orderedAsmKinds) {
    items.push({
      label: `$(file-code) ${k.label}`,
      description: k.id === ctx.role ? '(Recommended for folder)' : '',
      detail: k.detail,
      actionType: 'asmdef',
      asmKind: k.id
    });
  }
  items.push({
    label: '$(references) Assembly Definition Reference (.asmref)',
    detail: 'Extend an existing .asmdef assembly into this subfolder',
    actionType: 'asmref'
  });

  // 2. Context-ranked C#, Shader & UI Toolkit templates
  const orderedTemplates = getTemplatesForRole(ctx.role);
  let currentCategory = null;
  const seenCategories = new Set();

  // Group cleanly while keeping role-matched category at the very top!
  const categoryOrder = [];
  for (const t of orderedTemplates) {
    if (!seenCategories.has(t.category)) {
      seenCategories.add(t.category);
      categoryOrder.push(t.category);
    }
  }

  for (const cat of categoryOrder) {
    if (cat !== currentCategory) {
      currentCategory = cat;
      items.push({
        label: cat,
        kind: vscode.QuickPickItemKind.Separator
      });
    }
    for (const tmpl of orderedTemplates.filter((t) => t.category === cat)) {
      const icon =
        tmpl.extension === '.cs'
          ? '$(symbol-class)'
          : tmpl.extension === '.uxml' || tmpl.extension === '.uss'
            ? '$(layout)'
            : '$(symbol-color)';
      items.push({
        label: `${icon} ${tmpl.label}`,
        description: ctx.effectiveNamespace && tmpl.extension === '.cs' ? ctx.effectiveNamespace : tmpl.extension,
        detail: tmpl.detail,
        actionType: 'template',
        templateId: tmpl.id
      });
    }
  }

  // 3. UPM Package Wizard
  items.push({
    label: 'Packages',
    kind: vscode.QuickPickItemKind.Separator
  });
  items.push({
    label: '$(package) New UPM Package (Embedded or Local)...',
    detail: 'Scaffold package.json + Runtime / Editor / Test assemblies and folders',
    actionType: 'packageWizard'
  });

  const folderLabel = path.basename(ctx.targetDir);
  const picked = await vscode.window.showQuickPick(items, {
    title: `New Unity Item in '${folderLabel}'`,
    placeHolder: ctx.effectiveNamespace
      ? `Resolved namespace: ${ctx.effectiveNamespace} — Search templates or assemblies...`
      : 'Search Unity assemblies, C# scripts, tests, shaders, or UI Toolkit templates...',
    matchOnDescription: true,
    matchOnDetail: true
  });

  if (!picked) return;

  if (picked.actionType === 'asmdef') {
    await createAssemblyDefinition(
      vscode.Uri.file(ctx.targetDir),
      picked.asmKind,
      asmdefIndex,
      projectRoot,
      onAfterCreate
    );
  } else if (picked.actionType === 'asmref') {
    await createAssemblyReference(
      vscode.Uri.file(ctx.targetDir),
      asmdefIndex,
      projectRoot,
      onAfterCreate
    );
  } else if (picked.actionType === 'template') {
    await createFromScriptTemplate(
      vscode.Uri.file(ctx.targetDir),
      picked.templateId,
      asmdefIndex,
      projectRoot,
      onAfterCreate
    );
  } else if (picked.actionType === 'packageWizard') {
    await runCreateUpmPackageWizard(asmdefIndex, projectRoot, onAfterCreate);
  }
}

/**
 * Interactive UPM Package Scaffolding Wizard (`monocle.createUpmPackage`).
 */
async function runCreateUpmPackageWizard(asmdefIndex, projectRoot, onAfterCreate) {
  if (!projectRoot) {
    vscode.window.showWarningMessage('Monocle: Open a Unity project workspace first.');
    return;
  }

  const locationChoice = await vscode.window.showQuickPick(
    [
      {
        label: '$(package) Embedded Package (Packages/<package-id>)',
        detail: 'Created inside this Unity project under Packages/. Immediately discovered by Unity.',
        mode: 'embedded'
      },
      {
        label: '$(folder-library) Local External Package (file:...)',
        detail: 'Created in any folder/monorepo on disk and linked into Packages/manifest.json.',
        mode: 'local'
      }
    ],
    {
      title: 'Create New UPM Package (1/4) — Package Location',
      placeHolder: 'Choose whether to embed inside Packages/ or link an external folder'
    }
  );
  if (!locationChoice) return;

  let parentDir = path.join(projectRoot, 'Packages');
  if (locationChoice.mode === 'local') {
    const selectedDirs = await vscode.window.showOpenDialog({
      title: 'Select Parent Folder for New Local UPM Package',
      defaultUri: vscode.Uri.file(path.dirname(projectRoot)),
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: 'Select Parent Folder'
    });
    if (!selectedDirs || selectedDirs.length === 0) return;
    parentDir = selectedDirs[0].fsPath;
  }

  const defaultCompany = sanitizeNamespace(path.basename(projectRoot))
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '') || 'company';

  const packageId = await vscode.window.showInputBox({
    title: 'Create New UPM Package (2/4) — Package Identifier',
    prompt: 'Reverse-domain UPM package name (lowercase letters, digits, hyphens, dots)',
    value: `com.${defaultCompany}.new-package`,
    valueSelection: [`com.${defaultCompany}.`.length, `com.${defaultCompany}.new-package`.length],
    validateInput: (val) => {
      if (!isValidUpmPackageId(val)) {
        return 'Package ID must match UPM reverse-domain format (e.g. com.company.my-feature).';
      }
      const candidateDir = path.join(parentDir, val.trim());
      if (fs.existsSync(candidateDir)) {
        return `Directory '${candidateDir}' already exists.`;
      }
      return null;
    }
  });
  if (!packageId) return;

  const cleanId = packageId.trim();
  const suggestedDisplay = suggestDisplayNameFromPackageId(cleanId);
  const displayName = await vscode.window.showInputBox({
    title: 'Create New UPM Package (3/4) — Display Name',
    prompt: 'Human-readable package display name',
    value: suggestedDisplay
  });
  if (displayName === undefined) return;

  const suggestedPrefix = suggestNamespaceFromPackageId(cleanId);
  const assemblyPrefix = await vscode.window.showInputBox({
    title: 'Create New UPM Package (3/4) — Root Namespace & Assembly Prefix',
    prompt: 'Base C# rootNamespace and .asmdef prefix (e.g. Company.MyFeature)',
    value: suggestedPrefix,
    validateInput: (val) => {
      if (!val || !sanitizeNamespace(val)) {
        return 'Root namespace cannot be empty.';
      }
      return null;
    }
  });
  if (!assemblyPrefix) return;

  const moduleOptions = [
    {
      label: 'Runtime Assembly',
      description: `Runtime/${sanitizeNamespace(assemblyPrefix)}.asmdef`,
      key: 'runtime',
      picked: true
    },
    {
      label: 'Editor Assembly',
      description: `Editor/${sanitizeNamespace(assemblyPrefix)}.Editor.asmdef`,
      key: 'editor',
      picked: true
    },
    {
      label: 'EditMode Tests Assembly',
      description: `Tests/Editor/${sanitizeNamespace(assemblyPrefix)}.Editor.Tests.asmdef`,
      key: 'editmodeTests',
      picked: true
    },
    {
      label: 'PlayMode Tests Assembly',
      description: `Tests/Runtime/${sanitizeNamespace(assemblyPrefix)}.Tests.asmdef`,
      key: 'playmodeTests',
      picked: false
    },
    {
      label: 'Documentation~ Folder',
      description: 'Documentation~/index.md (ignored by Unity asset importer)',
      key: 'documentation',
      picked: false
    },
    {
      label: 'Samples~ Starter',
      description: 'Samples~/BasicSample + samples entry in package.json',
      key: 'samples',
      picked: false
    },
    {
      label: 'MonocleStyle~ Cross-Project Style Pack',
      description: 'MonocleStyle~/monocle.style.json + base.editorconfig + agents.rules.md',
      key: 'stylePack',
      picked: false
    }
  ];

  const pickedModules = await vscode.window.showQuickPick(moduleOptions, {
    title: 'Create New UPM Package (4/4) — Modules & Assemblies',
    placeHolder: 'Choose which folders and assemblies to scaffold',
    canPickMany: true
  });
  if (!pickedModules) return;

  const selectedKeys = new Set(pickedModules.map((m) => m.key));
  const modules = {
    runtime: selectedKeys.has('runtime'),
    editor: selectedKeys.has('editor'),
    editmodeTests: selectedKeys.has('editmodeTests'),
    playmodeTests: selectedKeys.has('playmodeTests'),
    documentation: selectedKeys.has('documentation'),
    samples: selectedKeys.has('samples'),
    stylePack: selectedKeys.has('stylePack')
  };

  const packageDir = path.join(parentDir, cleanId);
  const refStyle = asmdefIndex
    ? asmdefIndex.detectPreferredReferenceStyle(projectRoot, getConfiguredRefStyle())
    : 'name';

  try {
    const result = scaffoldUpmPackageOnDisk({
      projectRoot,
      packageDir,
      packageId: cleanId,
      displayName: displayName.trim() || suggestedDisplay,
      assemblyPrefix: sanitizeNamespace(assemblyPrefix),
      isLocalExternal: locationChoice.mode === 'local',
      modules,
      referenceStyle: refStyle
    });

    if (typeof onAfterCreate === 'function') {
      await onAfterCreate(result.packageJsonPath);
    }

    await openFileAtCursor(result.packageJsonPath, 0, 0);
    vscode.window.showInformationMessage(
      `Monocle: Created UPM package '${cleanId}' (${result.createdFiles.length} files). Focus Unity to generate .csproj project files.`
    );
  } catch (err) {
    vscode.window.showErrorMessage(`Monocle: Failed to scaffold UPM package: ${err.message}`);
  }
}

module.exports = {
  resolveInvocationTargetContext,
  createAssemblyDefinition,
  createAssemblyReference,
  createFromScriptTemplate,
  showNewUnityItemPicker,
  runCreateUpmPackageWizard
};
