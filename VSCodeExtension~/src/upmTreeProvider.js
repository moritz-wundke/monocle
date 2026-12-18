const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const {
  IS_CASE_INSENSITIVE_FS,
  normalizeFsPath,
  pathsEqual,
  isPathInside
} = require('./upmIndexLoader');
const {
  buildPackageDecorationUri,
  buildIgnoredFolderDecorationUri
} = require('./upmDecorations');

const IGNORED_ENTRIES = new Set(['.git', '.vs', '.DS_Store', 'Thumbs.db']);

function formatSourceLabel(source) {
  switch (source) {
    case 'Local':
      return 'local';
    case 'Embedded':
      return 'embedded';
    case 'Registry':
      return 'registry';
    case 'BuiltIn':
      return 'built-in';
    case 'Git':
      return 'git';
    case 'LocalTarball':
      return 'tarball';
    default:
      return String(source || 'unknown').toLowerCase();
  }
}

function formatAsmdefBadgeLabel(kind) {
  switch (kind) {
    case 'editor':
      return 'asmdef • editor';
    case 'test-editmode':
      return 'asmdef • editmode tests';
    case 'test-playmode':
      return 'asmdef • playmode tests';
    default:
      return 'asmdef • runtime';
  }
}

function sortPackagesPriorityOrder(packages) {
  return [...packages].sort((a, b) => {
    // Editable packages first, then alphabetical by displayName
    if (a.isReadOnly !== b.isReadOnly) {
      return a.isReadOnly ? 1 : -1;
    }
    const cmp = a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base' });
    return cmp !== 0 ? cmp : a.name.localeCompare(b.name);
  });
}

function sortPackagesAlphabetical(packages) {
  return [...packages].sort((a, b) => {
    const cmp = a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base' });
    return cmp !== 0 ? cmp : a.name.localeCompare(b.name);
  });
}

function packageHasImportableSamples(pkg) {
  if (!pkg || !pkg.resolvedPath || pkg.isProjectFolder || pkg.isModule) return false;
  const samplesDir = path.join(pkg.resolvedPath, 'Samples~');
  try {
    if (!fs.existsSync(samplesDir)) return false;
    return fs
      .readdirSync(samplesDir, { withFileTypes: true })
      .some((e) => e.isDirectory() && !e.name.startsWith('.'));
  } catch {
    return false;
  }
}

class UpmTreeProvider {
  /**
   * @param {import('./gitBridge').GitBridge} gitBridge
   * @param {import('./asmdef/asmdefIndex').AsmdefIndex | null} [asmdefIndex]
   */
  constructor(gitBridge, asmdefIndex = null) {
    this._gitBridge = gitBridge;
    this._asmdefIndex = asmdefIndex;
    this._onDidChangeTreeData = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._onDidChangeTreeData.event;

    /** @type {any | null} */
    this._index = null;
    /** @type {Map<string, any>} */
    this._packagesByName = new Map();

    this._editableOnly = false;
    /** @type {'hierarchy' | 'source'} */
    this._layoutMode = 'hierarchy';
    this._showMetaFiles = false;
    this._showProjectFolders = false;
  }

  /**
   * @param {any} indexData
   */
  setIndex(indexData) {
    this._index = indexData;
    this._packagesByName.clear();
    if (indexData && Array.isArray(indexData.packages)) {
      for (const pkg of indexData.packages) {
        this._packagesByName.set(pkg.name, pkg);
      }
    }
    this.refresh();
  }

  getPackagesMap() {
    return this._packagesByName;
  }

  getIndex() {
    return this._index;
  }

  setEditableOnly(val) {
    this._editableOnly = Boolean(val);
    this.refresh();
  }

  getEditableOnly() {
    return this._editableOnly;
  }

  /**
   * @param {'hierarchy' | 'source'} mode
   */
  setLayoutMode(mode) {
    this._layoutMode = mode === 'source' ? 'source' : 'hierarchy';
    this.refresh();
  }

  getLayoutMode() {
    return this._layoutMode;
  }

  setShowMetaFiles(val) {
    this._showMetaFiles = Boolean(val);
    this.refresh();
  }

  getShowMetaFiles() {
    return this._showMetaFiles;
  }

  setShowProjectFolders(val) {
    this._showProjectFolders = Boolean(val);
    this.refresh();
  }

  getShowProjectFolders() {
    return this._showProjectFolders;
  }

  refresh() {
    this._onDidChangeTreeData.fire(undefined);
  }

  // ---------------------------------------------------------------------------
  // Node Builders (deterministic IDs & parent links for TreeView.reveal)
  // ---------------------------------------------------------------------------

  _makeProjectRootFolderNode(folderKey, label, fullPath, expandedByDefault) {
    const pseudoPkg = {
      name: `__project_${folderKey.toLowerCase()}__`,
      displayName: label,
      resolvedPath: normalizeFsPath(fullPath),
      isReadOnly: false,
      isProjectFolder: true
    };
    return {
      kind: 'projectRootFolder',
      id: `projRoot:${folderKey}`,
      folderKey,
      label,
      pkg: pseudoPkg,
      fsPath: pseudoPkg.resolvedPath,
      expandedByDefault,
      parent: null
    };
  }

  _makePackagesContainerNode(description, childNodes) {
    const container = {
      kind: 'packagesContainer',
      id: `root:packages:${this._layoutMode}`,
      label: 'Packages',
      description,
      childrenNodes: childNodes,
      parent: null
    };
    for (const child of childNodes) {
      child.parent = container;
    }
    return container;
  }

  _makeGroupNode(groupKey, label, description, packages, expandedByDefault = false, parentNode = null) {
    return {
      kind: 'group',
      id: `group:${this._layoutMode}:${groupKey}`,
      groupKey,
      label,
      description,
      packages,
      expandedByDefault,
      parent: parentNode
    };
  }

  _makePackageNode(pkg, parentGroupNode) {
    return {
      kind: 'package',
      id: `pkg:${pkg.name}`,
      pkg,
      fsPath: pkg.resolvedPath,
      parent: parentGroupNode || null
    };
  }

  _makeDependenciesGroupNode(pkgNode) {
    return {
      kind: 'dependenciesGroup',
      id: `deps:${pkgNode.pkg.name}`,
      pkg: pkgNode.pkg,
      parent: pkgNode
    };
  }

  _makeDependencyRefNode(depsGroupNode, dep) {
    const resolvedTarget = this._packagesByName.get(dep.name) || null;
    return {
      kind: 'dependencyRef',
      id: `depRef:${depsGroupNode.pkg.name}->${dep.name}`,
      dep,
      targetPkg: resolvedTarget,
      parent: depsGroupNode
    };
  }

  _makeFolderNode(pkg, fullPath, parentNode) {
    const rel = path.relative(pkg.resolvedPath, fullPath).replace(/\\/g, '/');
    const name = path.basename(fullPath);
    const relSegments = rel.split('/').filter(Boolean);
    const isUnityIgnored = relSegments.some((s) => s.endsWith('~') || s.startsWith('.'));
    const isSampleItem =
      !pkg.isProjectFolder &&
      relSegments.length === 2 &&
      relSegments[0] === 'Samples~' &&
      !name.startsWith('.');

    return {
      kind: 'folder',
      id: `dir:${pkg.name}:${rel}`,
      pkg,
      fsPath: fullPath,
      name,
      isUnityIgnored,
      isSampleItem,
      parent: parentNode
    };
  }

  _makeFileNode(pkg, fullPath, parentNode) {
    const rel = path.relative(pkg.resolvedPath, fullPath).replace(/\\/g, '/');
    const name = path.basename(fullPath);
    return {
      kind: 'file',
      id: `file:${pkg.name}:${rel}`,
      pkg,
      fsPath: fullPath,
      name,
      parent: parentNode
    };
  }

  // ---------------------------------------------------------------------------
  // Root Grouping Logic (UPM-only vs Full Unity Explorer Mode)
  // ---------------------------------------------------------------------------

  _computeUpmNodes() {
    const visiblePackages = this._editableOnly
      ? this._index.packages.filter((p) => !p.isReadOnly)
      : this._index.packages;

    const groupByPkgName = new Map();
    const upmRootNodes = [];

    if (this._layoutMode === 'source') {
      const buckets = [
        {
          key: 'editable',
          label: 'Editable (Local & Embedded)',
          expanded: true,
          items: sortPackagesAlphabetical(visiblePackages.filter((p) => !p.isReadOnly))
        },
        {
          key: 'registry',
          label: 'Registry Packages',
          expanded: false,
          items: sortPackagesAlphabetical(
            visiblePackages.filter((p) => p.isReadOnly && p.source === 'Registry' && !p.isModule)
          )
        },
        {
          key: 'gitTarball',
          label: 'Git & Tarball Packages',
          expanded: false,
          items: sortPackagesAlphabetical(
            visiblePackages.filter(
              (p) =>
                p.isReadOnly &&
                (p.source === 'Git' || p.source === 'LocalTarball') &&
                !p.isModule
            )
          )
        },
        {
          key: 'builtin',
          label: 'Built-in Packages',
          expanded: false,
          items: sortPackagesAlphabetical(
            visiblePackages.filter((p) => p.isReadOnly && p.source === 'BuiltIn' && !p.isModule)
          )
        },
        {
          key: 'modules',
          label: 'Modules',
          expanded: false,
          items: sortPackagesAlphabetical(visiblePackages.filter((p) => p.isModule))
        }
      ];

      for (const b of buckets) {
        if (b.items.length === 0) continue;
        const isReadOnlyBucket = b.key !== 'editable';
        const desc = isReadOnlyBucket
          ? `${b.items.length} • read-only`
          : `${b.items.length} • writable`;
        const grp = this._makeGroupNode(b.key, b.label, desc, b.items, b.expanded);
        upmRootNodes.push(grp);
        for (const p of b.items) groupByPkgName.set(p.name, grp);
      }

      return { upmRootNodes, groupByPkgName };
    }

    // Default: Hierarchy Layout
    const directPkgs = sortPackagesPriorityOrder(
      visiblePackages.filter((p) => !p.isModule && (p.isDirectDependency || !p.isReadOnly))
    );
    const implicitPkgs = sortPackagesAlphabetical(
      visiblePackages.filter((p) => !p.isModule && !p.isDirectDependency && p.isReadOnly)
    );
    const modulePkgs = sortPackagesAlphabetical(visiblePackages.filter((p) => p.isModule));

    for (const pkg of directPkgs) {
      upmRootNodes.push(this._makePackageNode(pkg, null));
      groupByPkgName.set(pkg.name, null);
    }

    if (implicitPkgs.length > 0) {
      const implicitGrp = this._makeGroupNode(
        'implicit',
        'Implicit Packages',
        `${implicitPkgs.length} • transitive • read-only`,
        implicitPkgs,
        false
      );
      upmRootNodes.push(implicitGrp);
      for (const p of implicitPkgs) groupByPkgName.set(p.name, implicitGrp);
    }

    if (modulePkgs.length > 0) {
      const modulesGrp = this._makeGroupNode(
        'modules',
        'Modules',
        `${modulePkgs.length} • built-in • read-only`,
        modulePkgs,
        false
      );
      upmRootNodes.push(modulesGrp);
      for (const p of modulePkgs) groupByPkgName.set(p.name, modulesGrp);
    }

    return { upmRootNodes, groupByPkgName };
  }

  _computeRootModel() {
    if (!this._index || !Array.isArray(this._index.packages)) {
      return {
        rootNodes: [],
        groupByPkgName: new Map(),
        packagesContainer: null,
        assetsRootNode: null,
        settingsRootNode: null
      };
    }

    const { upmRootNodes, groupByPkgName } = this._computeUpmNodes();
    if (!this._showProjectFolders || !this._index.projectRoot) {
      return {
        rootNodes: upmRootNodes,
        groupByPkgName,
        packagesContainer: null,
        assetsRootNode: null,
        settingsRootNode: null
      };
    }

    // Full Unity Explorer layout: Assets + Packages + ProjectSettings
    const rootNodes = [];
    let assetsRootNode = null;
    let settingsRootNode = null;

    const assetsDir = path.join(this._index.projectRoot, 'Assets');
    if (fs.existsSync(assetsDir)) {
      assetsRootNode = this._makeProjectRootFolderNode('Assets', 'Assets', assetsDir, true);
      rootNodes.push(assetsRootNode);
    }

    const total = this._index.packages.length;
    const editableCount = this._index.packages.filter((p) => !p.isReadOnly).length;
    const pkgSummary = this._editableOnly
      ? `${editableCount} editable`
      : `${total} (${editableCount} editable)`;
    const packagesContainer = this._makePackagesContainerNode(pkgSummary, upmRootNodes);
    rootNodes.push(packagesContainer);

    // For top-level packages that had parent=null, their parent is now packagesContainer
    for (const [pkgName, grp] of groupByPkgName.entries()) {
      if (!grp) {
        groupByPkgName.set(pkgName, packagesContainer);
      }
    }

    const settingsDir = path.join(this._index.projectRoot, 'ProjectSettings');
    if (fs.existsSync(settingsDir)) {
      settingsRootNode = this._makeProjectRootFolderNode(
        'ProjectSettings',
        'ProjectSettings',
        settingsDir,
        false
      );
      rootNodes.push(settingsRootNode);
    }

    return {
      rootNodes,
      groupByPkgName,
      packagesContainer,
      assetsRootNode,
      settingsRootNode
    };
  }

  // ---------------------------------------------------------------------------
  // TreeDataProvider Implementation
  // ---------------------------------------------------------------------------

  getParent(element) {
    return element ? element.parent || null : null;
  }

  getChildren(element) {
    if (!this._index) {
      return [];
    }

    if (!element) {
      return this._computeRootModel().rootNodes;
    }

    switch (element.kind) {
      case 'projectRootFolder':
        return this._readDirectoryNodes(element.pkg, element.fsPath, element);

      case 'packagesContainer':
        return element.childrenNodes || [];

      case 'group':
        return element.packages.map((pkg) => this._makePackageNode(pkg, element));

      case 'package':
        return this._getPackageChildren(element);

      case 'dependenciesGroup':
        return (element.pkg.dependencies || []).map((dep) =>
          this._makeDependencyRefNode(element, dep)
        );

      case 'folder':
        return this._readDirectoryNodes(element.pkg, element.fsPath, element);

      default:
        return [];
    }
  }

  _getPackageChildren(pkgNode) {
    const children = [];
    const pkg = pkgNode.pkg;

    if (Array.isArray(pkg.dependencies) && pkg.dependencies.length > 0) {
      children.push(this._makeDependenciesGroupNode(pkgNode));
    }

    const fsNodes = this._readDirectoryNodes(pkg, pkg.resolvedPath, pkgNode);
    children.push(...fsNodes);
    return children;
  }

  _readDirectoryNodes(pkg, dirPath, parentNode) {
    if (!dirPath || !fs.existsSync(dirPath)) return [];

    let entries = [];
    try {
      entries = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch {
      return [];
    }

    const dirs = [];
    const files = [];

    for (const entry of entries) {
      if (IGNORED_ENTRIES.has(entry.name)) continue;
      if (!this._showMetaFiles && entry.name.endsWith('.meta')) continue;

      const fullPath = path.join(dirPath, entry.name);
      let isDir = entry.isDirectory();
      if (entry.isSymbolicLink()) {
        try {
          isDir = fs.statSync(fullPath).isDirectory();
        } catch {
          continue;
        }
      }

      if (isDir) {
        dirs.push(this._makeFolderNode(pkg, fullPath, parentNode));
      } else {
        files.push(this._makeFileNode(pkg, fullPath, parentNode));
      }
    }

    dirs.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    files.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

    return [...dirs, ...files];
  }

  getTreeItem(element) {
    switch (element.kind) {
      case 'projectRootFolder':
        return this._buildProjectRootFolderTreeItem(element);
      case 'packagesContainer':
        return this._buildPackagesContainerTreeItem(element);
      case 'group':
        return this._buildGroupTreeItem(element);
      case 'package':
        return this._buildPackageTreeItem(element);
      case 'dependenciesGroup':
        return this._buildDependenciesGroupTreeItem(element);
      case 'dependencyRef':
        return this._buildDependencyRefTreeItem(element);
      case 'folder':
        return this._buildFolderTreeItem(element);
      case 'file':
        return this._buildFileTreeItem(element);
      default:
        return new vscode.TreeItem('Unknown');
    }
  }

  _buildProjectRootFolderTreeItem(node) {
    const state = node.expandedByDefault
      ? vscode.TreeItemCollapsibleState.Expanded
      : vscode.TreeItemCollapsibleState.Collapsed;
    const item = new vscode.TreeItem(node.label, state);
    item.id = node.id;
    item.resourceUri = vscode.Uri.file(node.fsPath);
    if (node.folderKey === 'Assets') {
      item.iconPath = new vscode.ThemeIcon(
        'symbol-folder',
        new vscode.ThemeColor('charts.orange')
      );
      item.description = 'project assets';
      item.contextValue = 'upmProjectAssets.writable.root';
      item.tooltip = `Unity Project Assets (${node.fsPath})`;
    } else {
      item.iconPath = new vscode.ThemeIcon('gear');
      item.description = 'unity settings';
      item.contextValue = 'upmProjectSettingsRoot';
      item.tooltip = `Unity ProjectSettings (${node.fsPath})`;
    }
    return item;
  }

  _buildPackagesContainerTreeItem(node) {
    const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.Expanded);
    item.id = node.id;
    item.description = node.description;
    item.contextValue = 'upmPackagesContainer';
    item.iconPath = new vscode.ThemeIcon(
      'package',
      new vscode.ThemeColor('charts.blue')
    );
    item.tooltip = 'Unity Package Manager (UPM) Packages';
    return item;
  }

  _buildGroupTreeItem(node) {
    const state = node.expandedByDefault
      ? vscode.TreeItemCollapsibleState.Expanded
      : vscode.TreeItemCollapsibleState.Collapsed;
    const item = new vscode.TreeItem(node.label, state);
    item.id = node.id;
    item.description = node.description;
    item.contextValue = 'upmGroup';
    item.iconPath =
      node.groupKey === 'modules'
        ? new vscode.ThemeIcon('library')
        : node.groupKey === 'editable'
          ? new vscode.ThemeIcon('package', new vscode.ThemeColor('charts.blue'))
          : new vscode.ThemeIcon('layers');
    return item;
  }

  _buildPackageTreeItem(node) {
    const pkg = node.pkg;
    const item = new vscode.TreeItem(pkg.displayName, vscode.TreeItemCollapsibleState.Collapsed);
    item.id = node.id;
    item.resourceUri = buildPackageDecorationUri(pkg);

    const sourceLabel = formatSourceLabel(pkg.source);
    const parts = [];
    if (pkg.version) parts.push(pkg.version);
    parts.push(sourceLabel);

    const gitStatus =
      !pkg.isReadOnly && this._gitBridge ? this._gitBridge.getPackageGitStatus(pkg) : null;
    if (gitStatus && gitStatus.branch) {
      let branchPart = `⎇ ${gitStatus.branch}`;
      if (gitStatus.ahead > 0) branchPart += ` ↑${gitStatus.ahead}`;
      if (gitStatus.behind > 0) branchPart += ` ↓${gitStatus.behind}`;
      parts.push(branchPart);
    }

    if (!pkg.isReadOnly && pkg.hasAsmdef && !pkg.isInSolution) {
      parts.push('no .csproj');
    }

    item.description = parts.join(' • ');

    if (pkg.isReadOnly) {
      item.iconPath = new vscode.ThemeIcon(
        'lock',
        new vscode.ThemeColor('descriptionForeground')
      );
    } else if (pkg.source === 'Local') {
      item.iconPath = new vscode.ThemeIcon('package', new vscode.ThemeColor('charts.blue'));
    } else {
      item.iconPath = new vscode.ThemeIcon('package', new vscode.ThemeColor('charts.green'));
    }

    const packageCacheRoot = this._index
      ? path.join(this._index.projectRoot, 'Library', 'PackageCache')
      : '';
    const isEmbeddable =
      pkg.isReadOnly &&
      !pkg.isModule &&
      Boolean(packageCacheRoot && isPathInside(pkg.resolvedPath, packageCacheRoot));

    const isEmbeddedSource = pkg.source === 'Embedded';
    const isRemovableManifestDep =
      Boolean(pkg.isDirectDependency) && pkg.source !== 'Embedded' && !pkg.isModule;
    const hasSamples = packageHasImportableSamples(pkg);

    const rwTag = pkg.isReadOnly ? 'readonly' : 'writable';
    const embedTag = isEmbeddable ? 'embeddable' : 'nonEmbeddable';
    const hasRemote = gitStatus ? Boolean(gitStatus.hasRemote) : Boolean(pkg.gitHasRemote);
    const gitTag =
      !pkg.isReadOnly && pkg.gitRepoRoot
        ? hasRemote
          ? 'hasGit.hasRemote'
          : 'hasGit.noRemote'
        : 'noGit';

    const extraTags = [];
    if (isEmbeddedSource) extraTags.push('embeddedPkg');
    if (isRemovableManifestDep) extraTags.push('removableDep');
    if (hasSamples) extraTags.push('hasSamples');

    item.contextValue = [
      `upmPackage.${rwTag}.${embedTag}.${gitTag}`,
      ...extraTags
    ].join('.');

    item.tooltip = this._buildPackageTooltip(pkg, gitStatus, isEmbeddable, hasSamples);
    return item;
  }

  _buildPackageTooltip(pkg, gitStatus, isEmbeddable, hasSamples) {
    const md = new vscode.MarkdownString('', true);
    md.isTrusted = false;

    const lockIcon = pkg.isReadOnly ? '$(lock)' : '$(edit)';
    const accessText = pkg.isReadOnly
      ? '**Read-Only** *(managed by Unity Package Manager)*'
      : '**Editable** *(local working source)*';

    md.appendMarkdown(`### ${lockIcon} ${pkg.displayName}\n\n`);
    md.appendMarkdown(`- **Package:** \`${pkg.name}\`${pkg.version ? ` \`v${pkg.version}\`` : ''}\n`);
    md.appendMarkdown(`- **Source:** ${pkg.source} — ${accessText}\n`);
    md.appendMarkdown(`- **Path:** \`${pkg.resolvedPath}\`\n`);

    if (pkg.upmGitHash) {
      md.appendMarkdown(
        `- **UPM Git Commit:** \`${pkg.upmGitHash.slice(0, 12)}\`${pkg.upmGitRevision ? ` (${pkg.upmGitRevision})` : ''}\n`
      );
    }

    if (gitStatus && gitStatus.hasRepo) {
      const branchLabel = gitStatus.branch ? `\`${gitStatus.branch}\`` : '*(loading...)*';
      const remoteNote = gitStatus.hasRemote === false ? ' *(local-only, no remote)*' : '';
      md.appendMarkdown(`- **Git Branch:** $(git-branch) ${branchLabel}${remoteNote}\n`);
      if (gitStatus.isLoaded) {
        const pkgChanges = gitStatus.totalPackageChanges;
        const repoExtra =
          gitStatus.isMonorepoSubfolder && gitStatus.totalRepoChanges !== pkgChanges
            ? ` *(${gitStatus.totalRepoChanges} total across monorepo)*`
            : '';
        md.appendMarkdown(`- **Package Changes:** ${pkgChanges} modified/staged${repoExtra}\n`);
      }
      md.appendMarkdown(
        `- **Git Root:** \`${gitStatus.repoRoot}\`${gitStatus.isMonorepoSubfolder ? ' *(parent monorepo)*' : ''}\n`
      );
    }

    if (!pkg.isReadOnly && pkg.hasAsmdef && !pkg.isInSolution) {
      md.appendMarkdown(
        `\n$(warning) **Missing from Unity Solution:** Enable *Local packages* / *Embedded packages* in **Unity > Preferences > External Tools** and click *Regenerate project files*.\n`
      );
    }

    if (isEmbeddable) {
      md.appendMarkdown(
        `\n$(info) *Right-click and choose **Embed Copy into Packages/** to make an editable project copy.*\n`
      );
    }

    if (hasSamples) {
      md.appendMarkdown(
        `\n$(beaker) *Contains importable \`Samples~\` — right-click to import into \`Assets/Samples/\`.*\n`
      );
    }

    if (pkg.description) {
      md.appendMarkdown(`\n---\n${pkg.description}\n`);
    }

    return md;
  }

  _buildDependenciesGroupTreeItem(node) {
    const count = (node.pkg.dependencies || []).length;
    const item = new vscode.TreeItem(
      'Dependencies',
      vscode.TreeItemCollapsibleState.Collapsed
    );
    item.id = node.id;
    item.description = String(count);
    item.contextValue = 'upmDependenciesGroup';
    item.iconPath = new vscode.ThemeIcon('references');
    item.tooltip = `Declared UPM dependencies in ${node.pkg.name}/package.json`;
    return item;
  }

  _buildDependencyRefTreeItem(node) {
    const dep = node.dep;
    const target = node.targetPkg;
    const label = target ? target.displayName : dep.name;
    const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
    item.id = node.id;

    const descParts = [];
    if (target && target.version && dep.version && target.version !== dep.version) {
      descParts.push(`${dep.version} → ${target.version}`);
    } else if (target && target.version) {
      descParts.push(target.version);
    } else if (dep.version) {
      descParts.push(dep.version);
    }

    if (target) {
      descParts.push(formatSourceLabel(target.source));
      item.iconPath = target.isReadOnly
        ? new vscode.ThemeIcon('lock', new vscode.ThemeColor('descriptionForeground'))
        : new vscode.ThemeIcon('package', new vscode.ThemeColor('charts.blue'));
      item.command = {
        command: 'monocle.navigateToDependency',
        title: 'Reveal Dependency Package',
        arguments: [node]
      };
    } else {
      descParts.push('unresolved');
      item.iconPath = new vscode.ThemeIcon('question');
    }

    item.description = descParts.join(' • ');
    item.contextValue = 'upmDependencyRef';
    item.tooltip = target
      ? `${target.displayName} (${target.name}@${target.version})\nClick to jump to package in UPM Packages`
      : `${dep.name}@${dep.version}`;
    return item;
  }

  _buildFolderTreeItem(node) {
    const item = new vscode.TreeItem(node.name, vscode.TreeItemCollapsibleState.Collapsed);
    item.id = node.id;

    const rwTag = node.pkg.isReadOnly ? 'readonly' : 'writable';
    if (node.isUnityIgnored) {
      item.resourceUri = buildIgnoredFolderDecorationUri(node.fsPath);
      item.iconPath = new vscode.ThemeIcon(
        node.isSampleItem ? 'beaker' : 'folder-library',
        new vscode.ThemeColor('disabledForeground')
      );
      item.description = node.isSampleItem ? 'sample • unindexed' : 'unindexed';
      item.contextValue = node.isSampleItem
        ? `upmFolder.${rwTag}.ignored.sampleItem`
        : `upmFolder.${rwTag}.ignored`;
      if (node.isSampleItem) {
        item.tooltip = `UPM Sample '${node.name}' — Right-click to import into Assets/Samples/`;
      }
      return item;
    }

    item.resourceUri = vscode.Uri.file(node.fsPath);
    item.iconPath = vscode.ThemeIcon.Folder;
    item.contextValue = `upmFolder.${rwTag}.normal`;

    // Surface .asmdef / .asmref assembly boundary badges right on folders!
    if (this._asmdefIndex) {
      const directAsm = this._asmdefIndex.getDirectAssemblyInDir(node.fsPath);
      if (directAsm) {
        item.description = formatAsmdefBadgeLabel(directAsm.kind);
        const iconColor =
          directAsm.kind === 'test-editmode' || directAsm.kind === 'test-playmode'
            ? new vscode.ThemeColor('charts.purple')
            : directAsm.kind === 'editor'
              ? new vscode.ThemeColor('charts.yellow')
              : new vscode.ThemeColor('charts.green');
        item.iconPath = new vscode.ThemeIcon(
          directAsm.kind.startsWith('test-') ? 'beaker' : 'symbol-namespace',
          iconColor
        );
        item.tooltip = `Assembly Boundary: ${directAsm.name} (${directAsm.kind})${
          directAsm.rootNamespace ? `\nRoot Namespace: ${directAsm.rootNamespace}` : ''
        }`;
      } else {
        const directAsmref = this._asmdefIndex.getDirectAsmrefInDir(node.fsPath);
        if (directAsmref) {
          const resolved = this._asmdefIndex.resolveReference(directAsmref.reference);
          const targetName = (resolved && resolved.name) || directAsmref.reference;
          item.description = `asmref → ${targetName}`;
          item.iconPath = new vscode.ThemeIcon(
            'references',
            new vscode.ThemeColor('charts.blue')
          );
          item.tooltip = `Assembly Reference Folder → ${targetName}`;
        }
      }
    }

    return item;
  }

  _buildFileTreeItem(node) {
    const uri = vscode.Uri.file(node.fsPath);
    const item = new vscode.TreeItem(uri, vscode.TreeItemCollapsibleState.None);
    item.id = node.id;
    item.label = node.name;
    const rwTag = node.pkg.isReadOnly ? 'readonly' : 'writable';
    item.contextValue = `upmFile.${rwTag}`;
    item.command = {
      command: 'vscode.open',
      title: 'Open File',
      arguments: [uri]
    };
    return item;
  }

  // ---------------------------------------------------------------------------
  // Lookup & Reveal Support (Package Jump & Active Editor Sync)
  // ---------------------------------------------------------------------------

  /**
   * Build a package node (with proper parent group/container link) for TreeView.reveal().
   * @param {string} packageName
   */
  findPackageNode(packageName) {
    const pkg = this._packagesByName.get(packageName);
    if (!pkg) return null;

    if (this._editableOnly && pkg.isReadOnly) {
      return null;
    }

    const { groupByPkgName } = this._computeRootModel();
    if (!groupByPkgName.has(packageName)) return null;
    const parentGroup = groupByPkgName.get(packageName) || null;
    return this._makePackageNode(pkg, parentGroup);
  }

  _walkPathFromRootNode(rootNode, rootFsPath, normTarget) {
    if (pathsEqual(normTarget, rootFsPath)) {
      return rootNode;
    }

    const rel = path.relative(rootFsPath, normTarget);
    const segments = rel.split(path.sep).filter(Boolean);

    let currentParent = rootNode;
    let currentPath = rootFsPath;

    for (let i = 0; i < segments.length; i++) {
      let seg = segments[i];
      if (!this._showMetaFiles && seg.toLowerCase().endsWith('.meta')) {
        return null;
      }

      if (IS_CASE_INSENSITIVE_FS) {
        try {
          const entries = fs.readdirSync(currentPath);
          const match = entries.find((e) => e.toLowerCase() === seg.toLowerCase());
          if (!match) return null;
          seg = match;
        } catch {
          return null;
        }
      }

      currentPath = path.join(currentPath, seg);
      if (!fs.existsSync(currentPath)) return null;

      const isLast = i === segments.length - 1;
      let isDir = false;
      try {
        isDir = fs.statSync(currentPath).isDirectory();
      } catch {
        return null;
      }

      if (isDir) {
        currentParent = this._makeFolderNode(rootNode.pkg, currentPath, currentParent);
      } else if (isLast) {
        return this._makeFileNode(rootNode.pkg, currentPath, currentParent);
      } else {
        return null;
      }
    }

    return currentParent;
  }

  /**
   * Build the exact node chain from root -> (Assets / ProjectSettings / UPM package) -> folders... -> file for TreeView.reveal().
   * @param {string} targetFsPath
   */
  findNodeForFsPath(targetFsPath) {
    if (!this._index || !targetFsPath) return null;
    const normTarget = normalizeFsPath(targetFsPath);

    // 1. Check UPM packages first (longest matching resolvedPath wins)
    let owningPkg = null;
    let bestLen = -1;
    for (const pkg of this._index.packages) {
      if (isPathInside(normTarget, pkg.resolvedPath) && pkg.resolvedPath.length > bestLen) {
        owningPkg = pkg;
        bestLen = pkg.resolvedPath.length;
      }
    }

    if (owningPkg) {
      const pkgNode = this.findPackageNode(owningPkg.name);
      if (!pkgNode) return null;
      return this._walkPathFromRootNode(pkgNode, owningPkg.resolvedPath, normTarget);
    }

    // 2. When Unity Explorer project folders (Assets / ProjectSettings) are enabled, reveal inside them too!
    if (this._showProjectFolders && this._index.projectRoot) {
      const { assetsRootNode, settingsRootNode } = this._computeRootModel();
      if (assetsRootNode && isPathInside(normTarget, assetsRootNode.fsPath)) {
        return this._walkPathFromRootNode(assetsRootNode, assetsRootNode.fsPath, normTarget);
      }
      if (settingsRootNode && isPathInside(normTarget, settingsRootNode.fsPath)) {
        return this._walkPathFromRootNode(settingsRootNode, settingsRootNode.fsPath, normTarget);
      }
    }

    return null;
  }

  dispose() {
    this._onDidChangeTreeData.dispose();
  }
}

module.exports = {
  UpmTreeProvider,
  formatSourceLabel,
  formatAsmdefBadgeLabel,
  packageHasImportableSamples
};
