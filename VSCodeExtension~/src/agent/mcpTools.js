const fs = require('fs');
const path = require('path');
const {
  readJsonSafe,
  normalizeFsPath,
  isPathInside,
  locateUnityProjectRoot,
  loadUpmIndex
} = require('../upmIndexLoader');
const { UnityBridgeClient } = require('../bridge/unityBridgeClient');
const {
  classifyUnityAssetPath,
  planCompanionMetaRenames,
  planCompanionMetaDeletes,
  findOrphanMetaFiles
} = require('../metaGuard');
const {
  makeTreeWritableSync,
  writeManifestDependency,
  removeManifestDependency,
  resolveUnembedTargetSpec,
  discoverPackageSamples
} = require('../upmLifecycleActions');
const { AsmdefIndex } = require('../asmdef/asmdefIndex');
const {
  analyzeAsmdefDocument,
  analyzeAsmrefDocument
} = require('../asmdef/asmdefAnalyzer');
const { YamlUsageIndex } = require('../yaml/yamlUsageIndex');
const { parseCSharpUnityDocument } = require('../csharp/csharpAnalyzer');
const { resolveUnityPathToFsPath } = require('../console/stackTraceParser');
const {
  parseCSharpTestFile,
  indexWorkspaceTestSources
} = require('../testing/testSourceLocator');
const {
  OPENUPM_REGISTRY_NAME,
  OPENUPM_REGISTRY_URL,
  searchOpenUpmPackages,
  lookupOpenUpmPackageMetadata,
  isPackageCoveredByScopedRegistry,
  mergeScopedRegistryOnDisk
} = require('./openUpmRegistry');
const {
  detectUnityCli,
  runUnityCli,
  readProjectUnityVersion,
  scanEditorLogForCompileErrors,
  diagnoseUnityCliAndSafeMode
} = require('./unityCliIntegration');
const {
  AGENT_CONTEXT_REL_PATH,
  syncAgentEnvironmentOnDisk
} = require('./agentSync');
const {
  resolveEffectiveStyleGuide,
  syncStyleGuideOnDisk,
  getStyleGuideContext
} = require('../style/styleSync');
const {
  detectRigorCli,
  verifyProjectStyle
} = require('../style/styleVerifier');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Resolve the target Unity project root from explicit options, environment variables,
 * `process.cwd()`, or `<projectRoot>/Library/Monocle/mcp` script ancestry.
 * @param {string | null} [explicitPath]
 * @param {string | null} [scriptDir]
 * @returns {string | null}
 */
function resolveTargetUnityProjectRoot(explicitPath = null, scriptDir = null) {
  const candidates = [];
  if (explicitPath) candidates.push(explicitPath);
  if (process.env.MONOCLE_PROJECT_PATH) candidates.push(process.env.MONOCLE_PROJECT_PATH);
  if (process.env.UNITY_PROJECT_PATH) candidates.push(process.env.UNITY_PROJECT_PATH);

  // Walk upward from cwd
  let curr = normalizeFsPath(process.cwd());
  while (curr) {
    candidates.push(curr);
    const parent = path.dirname(curr);
    if (parent === curr) break;
    curr = parent;
  }

  // Check if running from <projectRoot>/Library/Monocle/mcp
  if (scriptDir) {
    candidates.push(path.resolve(scriptDir, '..', '..', '..'));
  }

  return locateUnityProjectRoot(candidates);
}

/**
 * Stateful Monocle Unity MCP runtime holding lazy-warmed `UnityBridgeClient`,
 * `AsmdefIndex`, and `YamlUsageIndex` for fast (<50ms) repeated agent tool calls.
 */
class MonocleMcpRuntime {
  /**
   * @param {{ projectRoot: string | null, bridgeClient?: UnityBridgeClient }} options
   */
  constructor(options = {}) {
    this._projectRoot = options.projectRoot
      ? normalizeFsPath(options.projectRoot)
      : null;
    this._ownBridge = !options.bridgeClient;
    this._bridge =
      options.bridgeClient ||
      new UnityBridgeClient({ pollIntervalMs: 1200, reloadRetryMs: 200 });
    this._asmdefIndex = new AsmdefIndex();
    this._yamlIndex = new YamlUsageIndex();
    this._yamlBuiltOnce = false;

    if (this._projectRoot && this._ownBridge) {
      this._bridge.setProjectRoot(this._projectRoot);
    }
  }

  getProjectRoot() {
    if (!this._projectRoot) {
      this._projectRoot = resolveTargetUnityProjectRoot();
      if (this._projectRoot && this._ownBridge) {
        this._bridge.setProjectRoot(this._projectRoot);
      }
    }
    return this._projectRoot;
  }

  requireProjectRoot() {
    const root = this.getProjectRoot();
    if (!root) {
      throw new Error(
        'Could not locate a Unity project root (expected ProjectSettings/ProjectVersion.txt or Packages/manifest.json). Pass --project-path or set UNITY_PROJECT_PATH.'
      );
    }
    return root;
  }

  /**
   * Attempt to ensure the live loopback bridge socket is connected if Unity is running.
   * @param {number} [waitMs]
   */
  async ensureBridgeConnected(waitMs = 1200) {
    const root = this.getProjectRoot();
    if (!root) return false;
    if (this._bridge.isConnected()) return true;

    this._bridge.tryConnect();
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      if (this._bridge.isConnected()) return true;
      if (this._bridge.getStatus() === 'offline') break;
      await sleep(80);
    }
    return this._bridge.isConnected();
  }

  loadIndexes(projectRoot) {
    const upmIndex = loadUpmIndex(projectRoot);
    this._asmdefIndex.rebuild(projectRoot, upmIndex);
    const packagesMap = new Map();
    for (const pkg of upmIndex.packages || []) {
      packagesMap.set(pkg.name, pkg);
    }
    return { upmIndex, packagesMap };
  }

  getToolDefinitions() {
    return [
      {
        name: 'unity_project_overview',
        description:
          'Get complete Unity project status: Unity version, live Editor bridge state (Play/Compile/Errors), solution file, render pipeline, UPM package counts (editable vs read-only), assembly summary, and Unity CLI / Safe Mode health.',
        inputSchema: {
          type: 'object',
          properties: {
            resyncAgentFiles: {
              type: 'boolean',
              description:
                'When true, refreshes Library/Monocle/agent-context.md, harvested UPM package skills, and MCP configs on disk.'
            }
          }
        }
      },
      {
        name: 'unity_list_upm_packages',
        description:
          'List UPM packages in the Unity project with their exact disk paths (resolvedPath), read-only status, version, source (Embedded, Local file:, Registry, Git, BuiltIn), dependencies, assemblies, and Samples~.',
        inputSchema: {
          type: 'object',
          properties: {
            filter: {
              type: 'string',
              enum: ['all', 'editable', 'direct', 'readonly'],
              description: "Filter packages (default: 'all', excluding built-in Unity modules unless includeModules is true)."
            },
            query: {
              type: 'string',
              description: 'Optional substring filter matching package name, displayName, or description.'
            },
            includeModules: {
              type: 'boolean',
              description: 'Include com.unity.modules.* built-in engine modules (default: false).'
            }
          }
        }
      },
      {
        name: 'unity_search_upm_packages',
        description:
          'Search Unity Registry (via live Unity Editor when connected) and OpenUPM for UPM packages and compatible versions before installing.',
        inputSchema: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: 'Search keyword or package ID (e.g. "cinemachine", "addressables", "cysharp.unitask").'
            },
            registry: {
              type: 'string',
              enum: ['all', 'unity', 'openupm'],
              description: "Which registries to search (default: 'all')."
            },
            limit: {
              type: 'number',
              description: 'Maximum results per registry (default: 20).'
            }
          },
          required: ['query']
        }
      },
      {
        name: 'unity_manage_upm_packages',
        description:
          'Add, upgrade, remove, or embed UPM packages. Uses UnityEditor.PackageManager.Client.AddAndRemove live when Unity is running (automatically wiring OpenUPM scopedRegistries when needed), or updates Packages/manifest.json offline.',
        inputSchema: {
          type: 'object',
          properties: {
            packagesToAdd: {
              type: 'array',
              items: { type: 'string' },
              description:
                'Packages to add or upgrade (e.g. ["com.unity.cinemachine", "com.unity.addressables@1.22.2", "https://github.com/owner/repo.git#v1.0.0"]).'
            },
            packagesToRemove: {
              type: 'array',
              items: { type: 'string' },
              description: 'Direct UPM package IDs to remove (e.g. ["com.unity.timeline"]).'
            },
            embedPackageId: {
              type: 'string',
              description:
                'Optional read-only installed package ID to copy into Packages/<id> so it becomes editable.'
            },
            unembedPackageId: {
              type: 'string',
              description:
                'Optional embedded package ID (Packages/<id>) to remove from disk and restore as a managed version in Packages/manifest.json.'
            },
            autoConfigureOpenUpm: {
              type: 'boolean',
              description:
                'Automatically add package.openupm.com scopedRegistries entry when adding a package hosted on OpenUPM (default: true).'
            }
          }
        }
      },
      {
        name: 'unity_refresh_and_compile',
        description:
          'Trigger AssetDatabase.Refresh() and .csproj regeneration in the live Unity Editor, wait across script compilation and Domain Reload, and return structured C# compiler errors and warnings.',
        inputSchema: {
          type: 'object',
          properties: {
            force: {
              type: 'boolean',
              description: 'Use ImportAssetOptions.ForceUpdate (default: false).'
            },
            timeoutMs: {
              type: 'number',
              description: 'Maximum milliseconds to wait for compilation & domain reload to settle (default: 45000).'
            }
          }
        }
      },
      {
        name: 'unity_get_console_logs',
        description:
          'Read Unity Console errors, exceptions, warnings, and logs with resolved disk paths across Assets/ and UPM packages. Automatically falls back to Editor.log compiler errors when Unity is offline or in Safe Mode.',
        inputSchema: {
          type: 'object',
          properties: {
            level: {
              type: 'string',
              enum: ['all', 'error', 'warning', 'info', 'exception'],
              description: "Severity filter ('error' includes both errors and exceptions; default: 'all')."
            },
            search: {
              type: 'string',
              description: 'Optional case-insensitive substring filter on log message or stack trace.'
            },
            limit: {
              type: 'number',
              description: 'Maximum number of recent log entries to return (default: 80, max: 500).'
            },
            clear: {
              type: 'boolean',
              description: 'Clear the Unity Console after reading (or immediately if true with limit=0).'
            }
          }
        }
      },
      {
        name: 'unity_set_play_mode',
        description: 'Control Play, Stop, Pause, Unpause, or Step Frame in the connected Unity Editor.',
        inputSchema: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: ['play', 'stop', 'togglePlay', 'pause', 'unpause', 'togglePause', 'step'],
              description: 'Play Mode control action.'
            }
          },
          required: ['action']
        }
      },
      {
        name: 'unity_run_tests',
        description:
          'Discover or execute Unity NUnit tests (EditMode or PlayMode) in the live Unity Editor and return pass/fail results with failure stack traces. Falls back to static C# [Test]/[UnityTest] discovery when Unity is offline.',
        inputSchema: {
          type: 'object',
          properties: {
            discoverOnly: {
              type: 'boolean',
              description: 'Only list discovered EditMode & PlayMode tests without executing them (default: false).'
            },
            testMode: {
              type: 'string',
              enum: ['EditMode', 'PlayMode'],
              description: "Test mode to run (default: 'EditMode')."
            },
            testNames: {
              type: 'array',
              items: { type: 'string' },
              description: 'Exact full test names to execute (e.g. ["MyNamespace.PlayerTests.Jump_AppliesForce"]).'
            },
            groupNames: {
              type: 'array',
              items: { type: 'string' },
              description: 'Regex/class filters for test groups or fixtures.'
            },
            assemblyNames: {
              type: 'array',
              items: { type: 'string' },
              description: 'Filter execution to specific test assembly names.'
            },
            categoryNames: {
              type: 'array',
              items: { type: 'string' },
              description: 'Filter execution to NUnit [Category] names.'
            },
            scriptPath: {
              type: 'string',
              description:
                'Optional C# test script path (relative to project root or absolute, e.g. $ZED_FILE). Automatically detects EditMode vs PlayMode from the enclosing .asmdef and scopes execution to test fixtures/methods in that script.'
            },
            symbolName: {
              type: 'string',
              description:
                'Optional C# test method or fixture class name under cursor (e.g. $ZED_SYMBOL) to run a single test or fixture.'
            },
            line: {
              type: ['number', 'string'],
              description:
                'Optional 1-based cursor line number (e.g. $ZED_ROW) used to resolve the enclosing [Test]/[UnityTest] method or [TestFixture] class when symbolName is inside a method body.'
            },
            timeoutMs: {
              type: 'number',
              description: 'Maximum milliseconds to wait for test run completion (default: 120000).'
            }
          }
        }
      },
      {
        name: 'unity_find_yaml_usages',
        description:
          'Search Force-Text .unity scenes, .prefabs, .asset ScriptableObjects, and .controller animators for usages of a C# script (by file path, class name, or GUID) and/or persistent UnityEvent callback methods.',
        inputSchema: {
          type: 'object',
          properties: {
            scriptPath: {
              type: 'string',
              description: 'Path to a C# script file (relative to project root or absolute) to find all Scene/Prefab usages.'
            },
            guid: {
              type: 'string',
              description: 'Optional 32-character hex Unity .meta GUID to look up directly.'
            },
            methodName: {
              type: 'string',
              description: 'Optional C# method name to find wired persistent UnityEvent callbacks in Scenes/Prefabs.'
            },
            className: {
              type: 'string',
              description: 'Optional class name filter when searching UnityEvent callbacks by methodName.'
            }
          }
        }
      },
      {
        name: 'unity_inspect_assemblies',
        description:
          'Inspect .asmdef and .asmref assemblies across Assets/ and UPM packages, and run static validation for circular dependencies, Editor/Runtime platform leaks, unresolved GUIDs, and missing cross-package package.json dependencies.',
        inputSchema: {
          type: 'object',
          properties: {
            scope: {
              type: 'string',
              enum: ['writable', 'all'],
              description: "Include only writable project/local/embedded assemblies or all UPM assemblies (default: 'writable')."
            },
            query: {
              type: 'string',
              description: 'Optional filter by assembly name, package ID, or rootNamespace.'
            },
            includeDiagnostics: {
              type: 'boolean',
              description: 'Run .asmdef / .asmref dependency & platform validation (default: true).'
            }
          }
        }
      },
      {
        name: 'unity_move_or_delete_asset',
        description:
          'Safely move, rename, or delete a file or folder inside Assets/ or an editable UPM package while preserving companion Unity .meta files and GUID references (uses AssetDatabase when Unity is connected, or Monocle .meta guardian on disk when offline).',
        inputSchema: {
          type: 'object',
          properties: {
            operation: {
              type: 'string',
              enum: ['move', 'delete'],
              description: "'move' (move or rename) or 'delete'."
            },
            sourcePath: {
              type: 'string',
              description: 'Source asset or folder path (project-relative or absolute).'
            },
            destinationPath: {
              type: 'string',
              description: "Destination path (required when operation is 'move')."
            }
          },
          required: ['operation', 'sourcePath']
        }
      },
      {
        name: 'unity_cli_doctor',
        description:
          'Diagnose official Unity CLI (`unity`), Unity Pipeline (`com.unity.pipeline`), Safe Mode blocks, and blocking CS#### compiler errors from Editor.log, or list live commands exposed by a connected Unity 6+ Pipeline Editor.',
        inputSchema: {
          type: 'object',
          properties: {
            listLiveCommands: {
              type: 'boolean',
              description: 'When true and com.unity.pipeline is reachable, query `unity list --format json` for live Editor commands.'
            },
            installPipeline: {
              type: 'boolean',
              description: 'When true on Unity 6+, install `com.unity.pipeline` into the project.'
            }
          }
        }
      },
      {
        name: 'unity_get_style_guide',
        description:
          'Get the active Unity C# Style Guide, UPM Style Packs, serialization & lifetime conventions, and the exact enclosing .asmdef assembly (rootNamespace, Editor vs Runtime scope, read-only status) for a target file or assembly before editing code.',
        inputSchema: {
          type: 'object',
          properties: {
            filePath: {
              type: 'string',
              description:
                'Optional target C# script, .asmdef, or folder path (project-relative or absolute) to resolve exact assembly rootNamespace and scope.'
            },
            assemblyName: {
              type: 'string',
              description: 'Optional .asmdef assembly name to query.'
            },
            syncOnDisk: {
              type: 'boolean',
              description:
                'When true, refreshes .editorconfig, AGENTS.md/CLAUDE.md/.mdc rules, and .monocle/topology.json on disk.'
            }
          }
        }
      },
      {
        name: 'unity_verify_style',
        description:
          'Run unified Unity style & structural verification across modified files or all editable roots: checks read-only UPM write boundaries, companion .meta pairing & duplicate GUIDs, C# assembly rootNamespace & UnityEditor leaks, optional Rigor CLI AST/Wasm rules (.monocle/topology.json), and live Unity/Roslyn compiler diagnostics (CS#### / UNT#### / IDE####).',
        inputSchema: {
          type: 'object',
          properties: {
            files: {
              type: 'array',
              items: { type: 'string' },
              description:
                'Optional list of modified file paths (project-relative or absolute) to scope verification. Omit to verify all editable roots.'
            },
            refreshUnity: {
              type: 'boolean',
              description:
                'Trigger live Unity AssetDatabase.Refresh() and wait for script compilation before collecting diagnostics (default: false).'
            },
            includeWarnings: {
              type: 'boolean',
              description: 'Include warnings in addition to errors (default: true).'
            },
            runRigor: {
              type: 'boolean',
              description:
                'Invoke external `rigor check --topology .monocle/topology.json` when rigor is installed on PATH (default: true).'
            }
          }
        }
      }
    ];
  }

  getResourceDefinitions() {
    const root = this.getProjectRoot();
    if (!root) return [];
    return [
      {
        uri: 'monocle://project/agent-context',
        name: 'Unity Project & UPM Agent Context Map',
        description:
          'Markdown summary of Unity version, render pipeline, editable & read-only UPM package paths, assembly graph, and package docs/skills.',
        mimeType: 'text/markdown'
      },
      {
        uri: 'monocle://project/upm-packages',
        name: 'Authoritative UPM & Assembly Index',
        description: 'Structured JSON index of all UPM packages, resolved paths, Git repositories, and .asmdef metadata.',
        mimeType: 'application/json'
      },
      {
        uri: 'monocle://project/style-guide',
        name: 'Canonical Unity C# Style Guide & Agent Rules',
        description:
          'Compiled Unity C# & multi-agent architecture rules (built-in preset + UPM MonocleStyle~ packs + project overrides).',
        mimeType: 'text/markdown'
      },
      {
        uri: 'monocle://project/topology',
        name: 'Unity Editable Topology & Assembly DAG (.monocle/topology.json)',
        description:
          'Machine-readable snapshot of editable roots, read-only UPM roots, .asmdef dependency graph, and UPM Rigor rule packs.',
        mimeType: 'application/json'
      }
    ];
  }

  getPromptDefinitions() {
    const root = this.getProjectRoot();
    if (!root) return [];
    return [
      {
        name: 'unity-style-guide',
        description:
          'Load Monocle Unity C# coding standards, .meta GUID rules, and exact assembly rootNamespace context before editing scripts.',
        arguments: [
          {
            name: 'filePath',
            description: 'Optional target file or folder path being created or edited.',
            required: false
          }
        ]
      }
    ];
  }

  getPrompt(name, promptArgs = {}) {
    const root = this.requireProjectRoot();
    if (name !== 'unity-style-guide') {
      throw new Error(`Unknown MCP prompt '${name}'.`);
    }
    const { upmIndex } = this.loadIndexes(root);
    const ctx = getStyleGuideContext(root, {
      filePath: promptArgs.filePath,
      upmIndex,
      asmdefIndex: this._asmdefIndex
    });

    const lines = [
      `# Unity Style Guide Context (Preset: ${ctx.preset})`,
      ''
    ];
    if (ctx.targetFile) {
      lines.push(`- **Target Path:** \`${ctx.targetFile}\``);
      lines.push(`- **Read-Only Scope:** \`${ctx.isReadOnlyTarget}\``);
    }
    if (ctx.assemblyContext) {
      lines.push(
        `- **Enclosing Assembly:** \`${ctx.assemblyContext.name}\` (Editor-only: \`${ctx.assemblyContext.isEditorOnly}\`, rootNamespace: \`${ctx.assemblyContext.rootNamespace || '(none)'}\`)`
      );
    }
    lines.push('', ctx.canonicalRulesMarkdown || '');

    return {
      description: 'Unity C# Style Guide & Assembly Context',
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: lines.join('\n').trim()
          }
        }
      ]
    };
  }

  readResource(uri) {
    const root = this.requireProjectRoot();
    if (uri === 'monocle://project/agent-context') {
      const ctxPath = path.join(root, AGENT_CONTEXT_REL_PATH);
      if (!fs.existsSync(ctxPath)) {
        syncAgentEnvironmentOnDisk(root);
      }
      const text = fs.existsSync(ctxPath)
        ? fs.readFileSync(ctxPath, 'utf8')
        : '# Agent Context Not Generated Yet\n';
      return {
        contents: [
          {
            uri,
            mimeType: 'text/markdown',
            text
          }
        ]
      };
    }

    if (uri === 'monocle://project/upm-packages') {
      const { upmIndex } = this.loadIndexes(root);
      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(upmIndex, null, 2)
          }
        ]
      };
    }

    if (uri === 'monocle://project/style-guide') {
      const { upmIndex } = this.loadIndexes(root);
      const resolved = resolveEffectiveStyleGuide(root, {
        upmIndex,
        asmdefIndex: this._asmdefIndex
      });
      const md = [
        `# Monocle Unity Style Guide (${resolved.isActive ? `Active — ${resolved.effectivePreset}` : `Preset Preview — ${resolved.effectivePreset}`})`,
        '',
        resolved.canonicalAgentRulesBody || '',
        '',
        '## Resolved `.editorconfig` Rules',
        '```ini',
        resolved.resolvedEditorConfigSections || '',
        '```'
      ].join('\n');
      return {
        contents: [
          {
            uri,
            mimeType: 'text/markdown',
            text: md
          }
        ]
      };
    }

    if (uri === 'monocle://project/topology') {
      const { upmIndex } = this.loadIndexes(root);
      const resolved = resolveEffectiveStyleGuide(root, {
        upmIndex,
        asmdefIndex: this._asmdefIndex
      });
      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(resolved.topology, null, 2)
          }
        ]
      };
    }

    throw new Error(`Unknown MCP resource URI '${uri}'.`);
  }

  /**
   * Dispatch an MCP tool call and return a structured object result.
   * @param {string} name
   * @param {Record<string, any>} args
   */
  async callTool(name, args = {}) {
    switch (name) {
      case 'unity_project_overview':
        return this._toolProjectOverview(args);
      case 'unity_list_upm_packages':
        return this._toolListUpmPackages(args);
      case 'unity_search_upm_packages':
        return this._toolSearchUpmPackages(args);
      case 'unity_manage_upm_packages':
        return this._toolManageUpmPackages(args);
      case 'unity_refresh_and_compile':
        return this._toolRefreshAndCompile(args);
      case 'unity_get_console_logs':
        return this._toolGetConsoleLogs(args);
      case 'unity_set_play_mode':
        return this._toolSetPlayMode(args);
      case 'unity_run_tests':
        return this._toolRunTests(args);
      case 'unity_find_yaml_usages':
        return this._toolFindYamlUsages(args);
      case 'unity_inspect_assemblies':
        return this._toolInspectAssemblies(args);
      case 'unity_move_or_delete_asset':
        return this._toolMoveOrDeleteAsset(args);
      case 'unity_cli_doctor':
        return this._toolCliDoctor(args);
      case 'unity_get_style_guide':
        return this._toolGetStyleGuide(args);
      case 'unity_verify_style':
        return this._toolVerifyStyle(args);
      default:
        throw new Error(`Unknown tool '${name}'.`);
    }
  }

  async _toolProjectOverview(args) {
    const root = this.requireProjectRoot();
    const { upmIndex, packagesMap } = this.loadIndexes(root);

    let agentSyncSummary = null;
    if (args.resyncAgentFiles) {
      agentSyncSummary = syncAgentEnvironmentOnDisk(root, {
        upmIndex,
        asmdefIndex: this._asmdefIndex,
        forceConfigure: true
      });
    }

    const connected = await this.ensureBridgeConnected();
    const bridgeState = this._bridge.getUnityState();
    const packages = upmIndex.packages || [];
    const nonModulePkgs = packages.filter((p) => !p.isModule);
    const editablePkgs = nonModulePkgs.filter((p) => !p.isReadOnly);
    const directReadOnlyPkgs = nonModulePkgs.filter((p) => p.isReadOnly && p.isDirectDependency);

    const manifest =
      readJsonSafe(path.join(root, 'Packages', 'manifest.json')) || {};
    const manifestDeps = manifest.dependencies || {};
    const hasPkg = (id) =>
      packagesMap.has(id) || Object.prototype.hasOwnProperty.call(manifestDeps, id);

    const hasUrp = hasPkg('com.unity.render-pipelines.universal');
    const hasHdrp = hasPkg('com.unity.render-pipelines.high-definition');
    const renderPipeline = hasHdrp ? 'HDRP' : hasUrp ? 'URP' : 'BuiltIn';

    const cli = detectUnityCli();
    const orphanMetas = findOrphanMetaFiles(root, packagesMap);
    const logScan = !connected ? scanEditorLogForCompileErrors(root) : null;
    const styleResolved = resolveEffectiveStyleGuide(root, {
      upmIndex,
      asmdefIndex: this._asmdefIndex
    });

    return {
      projectName: upmIndex.projectName,
      projectRoot: root,
      unityVersion:
        bridgeState.unityVersion ||
        upmIndex.unityVersion ||
        readProjectUnityVersion(root) ||
        'Unknown',
      solutionFile: upmIndex.solutionFile,
      renderPipeline,
      hasInputSystem: hasPkg('com.unity.inputsystem'),
      hasTestFramework:
        bridgeState.hasTestFramework || hasPkg('com.unity.test-framework'),
      hasUnityPipeline: hasPkg('com.unity.pipeline'),
      hasRoslynAnalyzers: Boolean(upmIndex.hasUnityAnalyzers),
      liveEditorBridge: {
        status: this._bridge.getStatus(),
        connected,
        isPlaying: bridgeState.isPlaying,
        isPaused: bridgeState.isPaused,
        isCompiling: bridgeState.isCompiling,
        scriptCompilationFailed: bridgeState.scriptCompilationFailed
      },
      offlineDiagnostics: logScan
        ? {
            safeModeLikely:
              logScan.safeModeDetectedInLog && logScan.compilerErrors.length > 0,
            compilerErrorCount: logScan.compilerErrors.length,
            recentCompilerErrors: logScan.compilerErrors.slice(0, 10)
          }
        : null,
      unityCli: cli,
      packagesSummary: {
        editableCount: editablePkgs.length,
        directReadOnlyCount: directReadOnlyPkgs.length,
        totalNonModuleCount: nonModulePkgs.length,
        editablePackages: editablePkgs.map((p) => ({
          name: p.name,
          version: p.version,
          source: p.source,
          resolvedPath: p.resolvedPath
        }))
      },
      assembliesSummary: {
        writableCount: this._asmdefIndex.getAllAssemblies().filter((a) => !a.isReadOnly).length,
        totalIndexedCount: this._asmdefIndex.getAllAssemblies().length
      },
      orphanMetaFileCount: orphanMetas.length,
      styleGuide: {
        active: styleResolved.isActive,
        activationReason: styleResolved.activationReason,
        preset: styleResolved.effectivePreset,
        stylePacks: styleResolved.stylePacks.map((p) => p.id),
        rigorRulePackCount: styleResolved.rigorRulePacks.length
      },
      agentContextFile: path.join(root, AGENT_CONTEXT_REL_PATH),
      agentSyncSummary
    };
  }

  async _toolListUpmPackages(args) {
    const root = this.requireProjectRoot();
    const { upmIndex } = this.loadIndexes(root);
    const filter = args.filter || 'all';
    const includeModules = Boolean(args.includeModules);
    const query = args.query ? String(args.query).trim().toLowerCase() : '';

    const results = [];
    for (const pkg of upmIndex.packages || []) {
      if (!includeModules && pkg.isModule) continue;
      if (filter === 'editable' && pkg.isReadOnly) continue;
      if (filter === 'readonly' && !pkg.isReadOnly) continue;
      if (filter === 'direct' && !pkg.isDirectDependency) continue;

      if (query) {
        const hay = `${pkg.name} ${pkg.displayName || ''} ${pkg.description || ''}`.toLowerCase();
        if (!hay.includes(query)) continue;
      }

      const samples = discoverPackageSamples(pkg).map((s) => s.displayName);
      results.push({
        name: pkg.name,
        displayName: pkg.displayName,
        version: pkg.version,
        source: pkg.source,
        resolvedPath: pkg.resolvedPath,
        assetPath: pkg.assetPath,
        isReadOnly: pkg.isReadOnly,
        isDirectDependency: pkg.isDirectDependency,
        gitRepoRoot: pkg.gitRepoRoot || null,
        dependencies: pkg.dependencies || [],
        samples
      });
    }

    return {
      count: results.length,
      fromAuthoritativeUnityIndex: Boolean(upmIndex.fromUnityIndex),
      packages: results
    };
  }

  async _toolSearchUpmPackages(args) {
    const root = this.getProjectRoot();
    const query = String(args.query || '').trim();
    const registry = args.registry || 'all';
    const limit = Math.max(1, Math.min(50, Number(args.limit) || 20));

    let unityRegistryResults = [];
    let unityRegistryError = null;
    let openUpmResults = [];
    let openUpmError = null;

    if (registry === 'all' || registry === 'unity') {
      if (root && (await this.ensureBridgeConnected())) {
        try {
          const res = await this._bridge.upmSearch({ query, limit });
          unityRegistryResults = (res && res.packages) || [];
        } catch (err) {
          unityRegistryError = err.message;
        }
      } else {
        unityRegistryError =
          'Unity Editor is not connected (connect Unity for Unity Registry search; OpenUPM search remains available offline).';
      }
    }

    if (registry === 'all' || registry === 'openupm') {
      try {
        const res = await searchOpenUpmPackages(query, { limit });
        openUpmResults = res.packages || [];
      } catch (err) {
        openUpmError = err.message;
      }
    }

    return {
      query,
      unityRegistry: {
        count: unityRegistryResults.length,
        error: unityRegistryError,
        packages: unityRegistryResults
      },
      openUpm: {
        count: openUpmResults.length,
        error: openUpmError,
        packages: openUpmResults
      }
    };
  }

  async _toolManageUpmPackages(args) {
    const root = this.requireProjectRoot();
    const toAdd = Array.isArray(args.packagesToAdd)
      ? args.packagesToAdd.map((s) => String(s || '').trim()).filter(Boolean)
      : [];
    const toRemove = Array.isArray(args.packagesToRemove)
      ? args.packagesToRemove.map((s) => String(s || '').trim()).filter(Boolean)
      : [];
    const embedId = args.embedPackageId ? String(args.embedPackageId).trim() : '';
    const unembedId = args.unembedPackageId ? String(args.unembedPackageId).trim() : '';
    const autoOpenUpm = args.autoConfigureOpenUpm !== false;

    if (toAdd.length === 0 && toRemove.length === 0 && !embedId && !unembedId) {
      throw new Error(
        'Provide at least one of packagesToAdd, packagesToRemove, embedPackageId, or unembedPackageId.'
      );
    }
    if (embedId && unembedId && embedId === unembedId) {
      throw new Error(`Cannot embed and un-embed '${embedId}' in the same call.`);
    }

    const { packagesMap } = this.loadIndexes(root);

    // 1. Optional Embed read-only package into Packages/<id>
    let embeddedDest = null;
    if (embedId) {
      const targetPkg = packagesMap.get(embedId);
      if (!targetPkg || !targetPkg.resolvedPath || !fs.existsSync(targetPkg.resolvedPath)) {
        throw new Error(`Installed package '${embedId}' was not found on disk.`);
      }
      if (!targetPkg.isReadOnly) {
        throw new Error(`Package '${embedId}' is already editable at '${targetPkg.resolvedPath}'.`);
      }

      embeddedDest = path.join(root, 'Packages', targetPkg.name);
      if (fs.existsSync(embeddedDest)) {
        throw new Error(`Destination '${embeddedDest}' already exists.`);
      }
      fs.cpSync(targetPkg.resolvedPath, embeddedDest, { recursive: true });
      makeTreeWritableSync(embeddedDest);
    }

    // 1b. Optional Un-Embed package from Packages/<id> and restore managed dependency spec
    let unembeddedInfo = null;
    if (unembedId) {
      const embeddedDir = path.join(root, 'Packages', unembedId);
      if (!fs.existsSync(embeddedDir)) {
        throw new Error(`Embedded package directory '${embeddedDir}' does not exist.`);
      }
      const pkgRecord = packagesMap.get(unembedId) || {
        name: unembedId,
        resolvedPath: embeddedDir
      };
      const restoredSpec = resolveUnembedTargetSpec(root, pkgRecord);
      if (!restoredSpec) {
        throw new Error(
          `Could not determine a managed version to restore for '${unembedId}'. Pass '${unembedId}@<version>' in packagesToAdd first.`
        );
      }
      writeManifestDependency(root, unembedId, restoredSpec);
      fs.rmSync(embeddedDir, { recursive: true, force: true });
      unembeddedInfo = {
        packageId: unembedId,
        removedEmbeddedPath: embeddedDir,
        restoredSpec
      };
    }

    // 2. Auto-detect non-com.unity.* registry specs hosted on OpenUPM so scopedRegistries is wired automatically
    const openUpmScopes = [];
    const normalizedAdds = [];
    for (const rawSpec of toAdd) {
      if (
        /^(https?:\/\/|ssh:\/\/|git@|git\+|file:)/i.test(rawSpec)
      ) {
        normalizedAdds.push(rawSpec);
        continue;
      }

      const atIdx = rawSpec.indexOf('@');
      const pkgId = atIdx > 0 ? rawSpec.slice(0, atIdx).trim() : rawSpec.trim();
      let ver = atIdx > 0 ? rawSpec.slice(atIdx + 1).trim() : '';

      if (
        autoOpenUpm &&
        !pkgId.startsWith('com.unity.') &&
        !isPackageCoveredByScopedRegistry(root, pkgId)
      ) {
        const openMeta = await lookupOpenUpmPackageMetadata(pkgId);
        if (openMeta && openMeta.name) {
          openUpmScopes.push(openMeta.name);
          if (!ver && openMeta.latestVersion) {
            ver = openMeta.latestVersion;
          }
        }
      }

      normalizedAdds.push(ver ? `${pkgId}@${ver}` : pkgId);
    }

    const connected = await this.ensureBridgeConnected();

    if (connected) {
      if ((embeddedDest || unembeddedInfo) && normalizedAdds.length === 0 && toRemove.length === 0) {
        await this._bridge.refreshAssets(false);
        syncAgentEnvironmentOnDisk(root, { forceConfigure: true });
        return {
          ok: true,
          mode: 'LiveUnityEditor',
          embeddedPath: embeddedDest,
          unembedded: unembeddedInfo
        };
      }

      const scopedRegistries =
        openUpmScopes.length > 0
          ? [
              {
                name: OPENUPM_REGISTRY_NAME,
                url: OPENUPM_REGISTRY_URL,
                scopes: openUpmScopes
              }
            ]
          : undefined;

      const rpcRes = await this._bridge.upmAddAndRemove({
        packagesToAdd: normalizedAdds,
        packagesToRemove: toRemove,
        scopedRegistries
      });

      syncAgentEnvironmentOnDisk(root, { forceConfigure: true });
      return {
        ...rpcRes,
        mode: 'LiveUnityEditor',
        embeddedPath: embeddedDest,
        unembedded: unembeddedInfo,
        openUpmScopesAdded: openUpmScopes
      };
    }

    // Offline fallback: update Packages/manifest.json cleanly
    if (openUpmScopes.length > 0) {
      mergeScopedRegistryOnDisk(root, {
        name: OPENUPM_REGISTRY_NAME,
        url: OPENUPM_REGISTRY_URL,
        scopes: openUpmScopes
      });
    }

    const addedOffline = [];
    for (const spec of normalizedAdds) {
      if (/^(https?:\/\/|ssh:\/\/|git@|git\+)/i.test(spec)) {
        throw new Error(
          `Unity Editor is offline: adding bare Git URL '${spec}' offline requires package ID. Open Unity or specify package ID@version.`
        );
      }
      const atIdx = spec.indexOf('@');
      if (atIdx <= 0) {
        throw new Error(
          `Unity Editor is offline: specify an explicit version '${spec}@<version>' when editing manifest.json offline, or open Unity first so Client.AddAndRemove resolves the latest compatible version.`
        );
      }
      const pkgId = spec.slice(0, atIdx).trim();
      const ver = spec.slice(atIdx + 1).trim();
      writeManifestDependency(root, pkgId, ver);
      addedOffline.push(`${pkgId}@${ver}`);
    }

    const removedOffline = [];
    for (const pkgId of toRemove) {
      const res = removeManifestDependency(root, pkgId);
      if (res.removed) removedOffline.push(pkgId);
    }

    return {
      ok: true,
      mode: 'OfflineManifestEdit',
      note: 'Unity Editor is currently offline; Packages/manifest.json was updated. Open or focus Unity to resolve packages and regenerate .csproj files.',
      added: addedOffline,
      removed: removedOffline,
      embeddedPath: embeddedDest,
      unembedded: unembeddedInfo,
      openUpmScopesAdded: openUpmScopes
    };
  }

  async _toolRefreshAndCompile(args) {
    const root = this.requireProjectRoot();
    const timeoutMs = Math.max(5000, Math.min(180000, Number(args.timeoutMs) || 45000));
    const connected = await this.ensureBridgeConnected();

    if (!connected) {
      const logScan = scanEditorLogForCompileErrors(root);
      return {
        connected: false,
        safeModeLikely:
          logScan.safeModeDetectedInLog && logScan.compilerErrors.length > 0,
        message:
          logScan.compilerErrors.length > 0
            ? 'Unity Editor is offline or stuck in Safe Mode due to C# compilation errors. Fix the errors below and reopen/focus Unity.'
            : 'Unity Editor is not currently running with Monocle Live Bridge.',
        compilerErrors: logScan.compilerErrors
      };
    }

    const refreshRes = await this._bridge.refreshAssets(Boolean(args.force));
    const deadline = Date.now() + timeoutMs;

    // Give Unity 350ms to kick off compilation / domain reload if changes were detected
    await sleep(350);

    while (Date.now() < deadline) {
      const status = this._bridge.getStatus();
      const st = this._bridge.getUnityState();

      if (status === 'connected' && !st.isCompiling && !st.isUpdating) {
        break;
      }
      if (status === 'offline') {
        this._bridge.tryConnect();
      }
      await sleep(220);
    }

    // Re-verify connection after Domain Reload
    await this.ensureBridgeConnected(4000);

    if (this._bridge.isConnected()) {
      const compState = await this._bridge.getCompilationState();
      return {
        connected: true,
        refreshTriggered: Boolean(refreshRes && refreshRes.ok),
        ...compState
      };
    }

    const fallbackScan = scanEditorLogForCompileErrors(root);
    return {
      connected: false,
      refreshTriggered: true,
      message: 'Unity Editor disconnected during compilation/reload.',
      compilerErrors: fallbackScan.compilerErrors
    };
  }

  async _toolGetConsoleLogs(args) {
    const root = this.requireProjectRoot();
    const { packagesMap } = this.loadIndexes(root);
    const connected = await this.ensureBridgeConnected();

    if (!connected) {
      const logScan = scanEditorLogForCompileErrors(root);
      return {
        connected: false,
        source: logScan.logPath || 'offline',
        safeModeLikely:
          logScan.safeModeDetectedInLog && logScan.compilerErrors.length > 0,
        compilerErrors: logScan.compilerErrors.map((e) => ({
          ...e,
          resolvedFsPath: resolveUnityPathToFsPath(e.file, root, packagesMap)
        }))
      };
    }

    const limit = Math.max(0, Math.min(500, args.limit !== undefined ? Number(args.limit) : 80));
    let logData = { entries: [], returnedCount: 0, totalBuffered: 0, scriptCompilationFailed: false };

    if (limit > 0) {
      logData = await this._bridge.getConsoleLogs({
        level: args.level || 'all',
        search: args.search || undefined,
        limit
      });
    }

    if (args.clear) {
      await this._bridge.clearConsole();
    }

    const enrichedEntries = (logData.entries || []).map((entry) => {
      const msg = String(entry.message || '');
      const diagMatch = /^([^()\r\n]+?\.(?:cs|shader|compute|hlsl|cginc|asmdef|asmref))\((\d+)(?:,(\d+))?\)/.exec(
        msg
      );
      let resolvedFile = null;
      let line = null;
      if (diagMatch) {
        resolvedFile = resolveUnityPathToFsPath(diagMatch[1], root, packagesMap);
        line = Number(diagMatch[2]);
      }
      return {
        ...entry,
        ...(resolvedFile ? { resolvedFsPath: resolvedFile, line } : {})
      };
    });

    return {
      connected: true,
      cleared: Boolean(args.clear),
      returnedCount: enrichedEntries.length,
      totalBuffered: logData.totalBuffered,
      isCompiling: logData.isCompiling,
      scriptCompilationFailed: logData.scriptCompilationFailed,
      entries: enrichedEntries
    };
  }

  async _toolSetPlayMode(args) {
    this.requireProjectRoot();
    const connected = await this.ensureBridgeConnected();
    if (!connected) {
      throw new Error('Unity Editor is not connected. Open the project in Unity first.');
    }
    const state = await this._bridge.setPlayMode(args.action);
    return {
      ok: true,
      action: args.action,
      state
    };
  }

  async _toolRunTests(args) {
    const root = this.requireProjectRoot();
    this.loadIndexes(root);

    const targeted = resolveTargetedTestFilter({
      root,
      asmdefIndex: this._asmdefIndex,
      scriptPath: args.scriptPath,
      symbolName: args.symbolName,
      line: args.line,
      explicitTestMode: args.testMode
    });

    const effectiveTestMode =
      args.testMode || (targeted && targeted.testMode) || 'EditMode';
    const effectiveTestNames = Array.isArray(args.testNames)
      ? args.testNames
      : targeted && targeted.testNames
        ? targeted.testNames
        : undefined;
    const effectiveGroupNames = Array.isArray(args.groupNames)
      ? args.groupNames
      : targeted && targeted.groupNames
        ? targeted.groupNames
        : undefined;
    const effectiveAssemblyNames = Array.isArray(args.assemblyNames)
      ? args.assemblyNames
      : targeted && targeted.assemblyNames
        ? targeted.assemblyNames
        : undefined;

    const connected = await this.ensureBridgeConnected();

    if (!connected) {
      const sourceIndex = indexWorkspaceTestSources(this._asmdefIndex);
      const fixtures = [];
      for (const [fullTypeName, fixture] of sourceIndex.fixturesByFullType.entries()) {
        fixtures.push({
          fullTypeName,
          fsPath: fixture.fsPath,
          methods: Array.from(fixture.methodsByName.keys())
        });
      }
      return {
        connected: false,
        mode: 'OfflineStaticDiscovery',
        resolvedTarget: targeted || null,
        resolvedFilter: {
          testMode: effectiveTestMode,
          testNames: effectiveTestNames,
          groupNames: effectiveGroupNames,
          assemblyNames: effectiveAssemblyNames
        },
        note: args.discoverOnly
          ? 'Unity Editor is offline; returning static C# [Test]/[UnityTest] source discovery.'
          : 'Unity Editor is offline; open Unity (or run `unity test` via Unity CLI) to execute NUnit tests.',
        fixtureCount: fixtures.length,
        fixtures
      };
    }

    if (args.discoverOnly) {
      return this._bridge.discoverTests();
    }

    const maxDurationMs = Math.max(5000, Math.min(3600000, Number(args.timeoutMs) || 1800000));
    const filterParams = {
      testMode: effectiveTestMode,
      testNames: effectiveTestNames,
      groupNames: effectiveGroupNames,
      assemblyNames: effectiveAssemblyNames,
      categoryNames: Array.isArray(args.categoryNames) ? args.categoryNames : undefined
    };

    return new Promise((resolve, reject) => {
      const failures = [];
      const startedAt = Date.now();
      let lastAliveAt = startedAt;
      let targetRunId = null;
      let heartbeatTimer = null;

      const cleanup = () => {
        if (heartbeatTimer) clearInterval(heartbeatTimer);
        this._bridge.removeListener('log', onActivity);
        this._bridge.removeListener('testRunStarted', onActivity);
        this._bridge.removeListener('testStarted', onActivity);
        this._bridge.removeListener('testFinished', onTestFinished);
        this._bridge.removeListener('testRunFinished', onRunFinished);
      };

      const onActivity = () => {
        lastAliveAt = Date.now();
      };

      const onTestFinished = (data) => {
        lastAliveAt = Date.now();
        if (targetRunId && data.runId && data.runId !== targetRunId) return;
        const status = String(data.status || '');
        if (status === 'Failed') {
          failures.push({
            fullName: data.fullName || data.name,
            durationMs: data.durationMs,
            message: data.message || '',
            stackTrace: data.stackTrace || ''
          });
        }
      };

      const onRunFinished = (data) => {
        if (targetRunId && data.runId && data.runId !== targetRunId) return;
        cleanup();
        resolve({
          connected: true,
          runId: data.runId || targetRunId,
          testMode: data.testMode || filterParams.testMode,
          resultStatus: data.status,
          passed: data.passed,
          failed: data.failed,
          skipped: data.skipped,
          inconclusive: data.inconclusive,
          durationMs: data.durationMs,
          failures
        });
      };

      this._bridge.on('log', onActivity);
      this._bridge.on('testRunStarted', onActivity);
      this._bridge.on('testStarted', onActivity);
      this._bridge.on('testFinished', onTestFinished);
      this._bridge.on('testRunFinished', onRunFinished);

      heartbeatTimer = setInterval(async () => {
        const now = Date.now();
        if (now - startedAt > maxDurationMs) {
          cleanup();
          reject(new Error(`Unity test run timed out after ${maxDurationMs}ms.`));
          return;
        }
        const st = this._bridge.getStatus();
        if (st === 'reloading' || st === 'connecting') {
          lastAliveAt = now;
          return;
        }
        if (this._bridge.isConnected()) {
          try {
            await this._bridge.ping(5000);
            lastAliveAt = Date.now();
            return;
          } catch {
            // Fall through to silence check
          }
        }
        if (Date.now() - lastAliveAt >= 45000) {
          cleanup();
          reject(new Error('Lost connection to Unity Editor during test execution.'));
        }
      }, 10000);

      this._bridge
        .runTests(filterParams)
        .then((startRes) => {
          targetRunId = startRes && startRes.runId ? startRes.runId : null;
        })
        .catch((err) => {
          cleanup();
          reject(err);
        });
    });
  }

  async _toolFindYamlUsages(args) {
    const root = this.requireProjectRoot();
    const { packagesMap } = this.loadIndexes(root);

    await this._yamlIndex.rebuild(root, packagesMap, {
      useWorker: !this._yamlBuiltOnce
    });
    this._yamlBuiltOnce = true;

    let resolvedScriptPath = null;
    let guid = args.guid ? String(args.guid).trim().toLowerCase() : null;
    let detectedClasses = [];

    if (args.scriptPath) {
      resolvedScriptPath = path.isAbsolute(args.scriptPath)
        ? normalizeFsPath(args.scriptPath)
        : resolveUnityPathToFsPath(args.scriptPath, root, packagesMap) ||
          normalizeFsPath(path.resolve(root, args.scriptPath));

      if (!fs.existsSync(resolvedScriptPath)) {
        throw new Error(`Script file not found: '${args.scriptPath}'.`);
      }

      if (!guid) {
        guid = this._yamlIndex.getScriptGuid(resolvedScriptPath);
      }

      try {
        const parsedCs = parseCSharpUnityDocument(
          fs.readFileSync(resolvedScriptPath, 'utf8')
        );
        detectedClasses = parsedCs.classes || [];
      } catch {
        detectedClasses = [];
      }
    }

    const scriptUsages = guid ? this._yamlIndex.getScriptUsagesByGuid(guid) : [];
    const eventUsages = [];

    if (args.methodName) {
      const simpleClass = args.className || (detectedClasses[0] && detectedClasses[0].name) || '';
      const fullClass =
        detectedClasses[0] && detectedClasses[0].fullName
          ? detectedClasses[0].fullName
          : simpleClass;
      eventUsages.push(
        ...this._yamlIndex.getUnityEventUsages(fullClass, simpleClass, args.methodName)
      );
    } else if (detectedClasses.length > 0) {
      for (const cls of detectedClasses) {
        for (const m of cls.methods || []) {
          const matches = this._yamlIndex.getUnityEventUsages(
            cls.fullName,
            cls.name,
            m.name
          );
          for (const ev of matches) {
            eventUsages.push(ev);
          }
        }
      }
    }

    return {
      serializationMode:
        this._yamlIndex.getSerializationMode() === 2 ? 'ForceText' : 'NonForceTextWarning',
      scriptPath: resolvedScriptPath,
      guid,
      scriptUsageCount: scriptUsages.length,
      scriptUsages,
      unityEventUsageCount: eventUsages.length,
      unityEventUsages: eventUsages
    };
  }

  async _toolInspectAssemblies(args) {
    const root = this.requireProjectRoot();
    this.loadIndexes(root);

    const scope = args.scope || 'writable';
    const includeDiagnostics = args.includeDiagnostics !== false;
    const query = args.query ? String(args.query).trim().toLowerCase() : '';

    const allAssemblies = this._asmdefIndex.getAllAssemblies();
    const filtered = allAssemblies.filter((asm) => {
      if (scope === 'writable' && asm.isReadOnly) return false;
      if (query) {
        const hay = `${asm.name} ${asm.packageName || 'Assets'} ${asm.rootNamespace || ''}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });

    const diagnostics = [];
    if (includeDiagnostics) {
      for (const asm of filtered) {
        if (asm.isReadOnly || !fs.existsSync(asm.fsPath)) continue;
        try {
          const raw = fs.readFileSync(asm.fsPath, 'utf8');
          const issues = analyzeAsmdefDocument(asm.fsPath, raw, this._asmdefIndex);
          for (const issue of issues) {
            diagnostics.push({
              assemblyName: asm.name,
              file: path.relative(root, asm.fsPath).replace(/\\/g, '/'),
              code: issue.code,
              severity: issue.severity,
              message: issue.message
            });
          }
        } catch {
          // Skip unreadable file
        }
      }

      for (const asmref of this._asmdefIndex.getAllAsmrefs()) {
        if (asmref.isReadOnly || !fs.existsSync(asmref.fsPath)) continue;
        try {
          const raw = fs.readFileSync(asmref.fsPath, 'utf8');
          const issues = analyzeAsmrefDocument(asmref.fsPath, raw, this._asmdefIndex);
          for (const issue of issues) {
            diagnostics.push({
              assemblyName: path.basename(asmref.fsPath),
              file: path.relative(root, asmref.fsPath).replace(/\\/g, '/'),
              code: issue.code,
              severity: issue.severity,
              message: issue.message
            });
          }
        } catch {
          // Skip
        }
      }
    }

    return {
      count: filtered.length,
      diagnosticCount: diagnostics.length,
      diagnostics,
      assemblies: filtered.map((asm) => ({
        name: asm.name,
        kind: asm.kind,
        guid: asm.guid,
        rootNamespace: asm.rootNamespace,
        packageName: asm.packageName || 'Assets',
        isReadOnly: asm.isReadOnly,
        path: isPathInside(asm.fsPath, root)
          ? path.relative(root, asm.fsPath).replace(/\\/g, '/')
          : asm.fsPath,
        references: (asm.references || []).map((rawRef) => {
          const resolved = this._asmdefIndex.resolveReference(rawRef);
          return (
            (resolved && resolved.target && resolved.target.name) ||
            (resolved && resolved.knownFallback && resolved.knownFallback.name) ||
            rawRef
          );
        })
      }))
    };
  }

  async _toolMoveOrDeleteAsset(args) {
    const root = this.requireProjectRoot();
    const { packagesMap } = this.loadIndexes(root);

    const op = String(args.operation || '').trim().toLowerCase();
    const absSource = path.isAbsolute(args.sourcePath)
      ? normalizeFsPath(args.sourcePath)
      : normalizeFsPath(path.resolve(root, args.sourcePath));

    // Refuse mutating read-only PackageCache or Editor installation files
    const packageCacheDir = path.join(root, 'Library', 'PackageCache');
    if (isPathInside(absSource, packageCacheDir)) {
      throw new Error(
        `Refusing to ${op} read-only UPM cache path '${absSource}'. Embed the package into Packages/ first.`
      );
    }
    for (const pkg of packagesMap.values()) {
      if (pkg.isReadOnly && pkg.resolvedPath && isPathInside(absSource, pkg.resolvedPath)) {
        throw new Error(
          `Refusing to ${op} inside read-only UPM package '${pkg.name}' ('${pkg.resolvedPath}').`
        );
      }
    }

    const connected = await this.ensureBridgeConnected();
    if (connected) {
      return this._bridge.moveOrDeleteAsset({
        operation: op,
        sourcePath: absSource,
        destinationPath: args.destinationPath
          ? path.isAbsolute(args.destinationPath)
            ? normalizeFsPath(args.destinationPath)
            : normalizeFsPath(path.resolve(root, args.destinationPath))
          : undefined
      });
    }

    // Offline .meta-safe fallback via metaGuard planners
    if (!fs.existsSync(absSource)) {
      throw new Error(`Target path does not exist: '${absSource}'.`);
    }

    const cls = classifyUnityAssetPath(absSource, root, packagesMap);
    if (!cls.rootDir && !isPathInside(absSource, root)) {
      throw new Error(
        `Refusing to ${op} path '${absSource}' outside Unity project and editable UPM packages.`
      );
    }

    if (op === 'delete') {
      const metaDeletes = planCompanionMetaDeletes([absSource], root, packagesMap);
      fs.rmSync(absSource, { recursive: true, force: true });
      for (const mp of metaDeletes) {
        fs.rmSync(mp, { force: true });
      }
      return {
        ok: true,
        mode: 'OfflineMetaGuardian',
        deletedPath: absSource,
        deletedMetaPaths: metaDeletes
      };
    }

    if (op === 'move') {
      if (!args.destinationPath) {
        throw new Error("Parameter 'destinationPath' is required when operation is 'move'.");
      }
      const absDest = path.isAbsolute(args.destinationPath)
        ? normalizeFsPath(args.destinationPath)
        : normalizeFsPath(path.resolve(root, args.destinationPath));

      if (isPathInside(absDest, packageCacheDir)) {
        throw new Error(`Refusing to move into read-only UPM cache '${absDest}'.`);
      }

      const metaOps = planCompanionMetaRenames(
        [{ oldPath: absSource, newPath: absDest }],
        root,
        packagesMap
      );

      fs.mkdirSync(path.dirname(absDest), { recursive: true });
      fs.renameSync(absSource, absDest);

      const movedMetas = [];
      for (const mop of metaOps) {
        if (mop.deleteMetaOnly) {
          fs.rmSync(mop.oldMetaPath, { force: true });
        } else if (fs.existsSync(mop.oldMetaPath)) {
          fs.renameSync(mop.oldMetaPath, mop.newMetaPath);
          movedMetas.push({ from: mop.oldMetaPath, to: mop.newMetaPath });
        }
      }

      return {
        ok: true,
        mode: 'OfflineMetaGuardian',
        fromPath: absSource,
        toPath: absDest,
        movedMetas
      };
    }

    throw new Error(`Unsupported operation '${op}'. Expected 'move' or 'delete'.`);
  }

  async _toolCliDoctor(args) {
    const root = this.requireProjectRoot();
    const diag = await diagnoseUnityCliAndSafeMode(root);

    let pipelineInstallResult = null;
    if (args.installPipeline) {
      if (!diag.supportsPipeline) {
        pipelineInstallResult = {
          ok: false,
          error: `com.unity.pipeline requires Unity 6.0+ (current project is ${diag.unityVersion || 'pre-Unity 6'}).`
        };
      } else if (diag.unityCli.installed && diag.unityCli.binaryPath) {
        const res = await runUnityCli(
          ['pipeline', 'install', '--project-path', root, '--format', 'json'],
          { cwd: root, binaryPath: diag.unityCli.binaryPath, timeoutMs: 45000 }
        );
        pipelineInstallResult = {
          ok: res.exitCode === 0,
          exitCode: res.exitCode,
          output: res.json || res.stdout.trim() || res.stderr.trim()
        };
        syncAgentEnvironmentOnDisk(root, { forceConfigure: true });
      } else {
        // Fallback: install com.unity.pipeline via Monocle's UPM manager
        pipelineInstallResult = await this._toolManageUpmPackages({
          packagesToAdd: ['com.unity.pipeline'],
          autoConfigureOpenUpm: false
        });
      }
    }

    let liveCommands = null;
    if (args.listLiveCommands && diag.unityCli.installed && diag.unityCli.binaryPath) {
      const cmdRes = await runUnityCli(
        ['list', '--project-path', root, '--format', 'json'],
        { cwd: root, binaryPath: diag.unityCli.binaryPath, timeoutMs: 12000 }
      );
      liveCommands = cmdRes.json || cmdRes.stdout.trim() || cmdRes.stderr.trim();
    }

    return {
      ...diag,
      pipelineInstallResult,
      liveCommands
    };
  }

  async _toolGetStyleGuide(args = {}) {
    const root = this.requireProjectRoot();
    const { upmIndex } = this.loadIndexes(root);

    let syncSummary = null;
    if (args.syncOnDisk) {
      syncSummary = syncStyleGuideOnDisk(root, {
        upmIndex,
        asmdefIndex: this._asmdefIndex
      });
    }

    const context = getStyleGuideContext(root, {
      filePath: args.filePath,
      assemblyName: args.assemblyName,
      upmIndex,
      asmdefIndex: this._asmdefIndex
    });

    const rigor = await detectRigorCli();
    return {
      ...context,
      rigorCli: rigor,
      syncSummary
    };
  }

  async _toolVerifyStyle(args = {}) {
    const root = this.requireProjectRoot();
    const { upmIndex } = this.loadIndexes(root);
    await this.ensureBridgeConnected();

    return verifyProjectStyle(root, {
      files: Array.isArray(args.files) ? args.files : [],
      refreshUnity: Boolean(args.refreshUnity),
      includeWarnings: args.includeWarnings !== false,
      runRigor: args.runRigor !== false,
      unityBridge: this._bridge,
      upmIndex,
      asmdefIndex: this._asmdefIndex
    });
  }

  dispose() {
    this._yamlIndex.dispose();
    if (this._ownBridge) {
      this._bridge.dispose();
    }
  }
}

function escapeNUnitFilterRegex(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function inferTestModeFromEnclosingAsmdef(absScriptPath, asmdefIndex, fixtures) {
  if (asmdefIndex) {
    let bestAsm = null;
    for (const asm of asmdefIndex.getAllAssemblies()) {
      if (!asm || !asm.dirPath) continue;
      if (isPathInside(absScriptPath, asm.dirPath)) {
        if (!bestAsm || asm.dirPath.length > bestAsm.dirPath.length) {
          bestAsm = asm;
        }
      }
    }
    if (bestAsm) {
      if (bestAsm.kind === 'test-playmode') return 'PlayMode';
      if (bestAsm.kind === 'test-editmode' || bestAsm.kind === 'editor') return 'EditMode';
    }
  }

  // Fallback: walk up parent directories on disk for an enclosing *.asmdef
  let currentDir = path.dirname(absScriptPath);
  for (let depth = 0; depth < 8 && currentDir; depth++) {
    let entries = [];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      break;
    }
    const asmFile = entries.find(
      (e) => e.isFile() && e.name.toLowerCase().endsWith('.asmdef')
    );
    if (asmFile) {
      const asmJson = readJsonSafe(path.join(currentDir, asmFile.name)) || {};
      const platforms = Array.isArray(asmJson.includePlatforms)
        ? asmJson.includePlatforms
        : [];
      const isEditorOnly =
        platforms.length === 1 && String(platforms[0]).toLowerCase() === 'editor';
      return isEditorOnly ? 'EditMode' : 'PlayMode';
    }
    const parent = path.dirname(currentDir);
    if (!parent || parent === currentDir) break;
    currentDir = parent;
  }

  if (
    Array.isArray(fixtures) &&
    fixtures.some((f) => (f.methods || []).some((m) => m.attr === 'UnityTest'))
  ) {
    return 'PlayMode';
  }

  return 'EditMode';
}

/**
 * Resolve `scriptPath`, `symbolName` (e.g. `$ZED_SYMBOL`), and optional 1-based `line` (e.g. `$ZED_ROW`)
 * into an exact Unity TestRunnerApi `testMode` + `testNames` / `groupNames` filter.
 */
function resolveTargetedTestFilter({
  root,
  asmdefIndex,
  scriptPath,
  symbolName,
  line,
  explicitTestMode
}) {
  const rawScript = typeof scriptPath === 'string' ? scriptPath.trim() : '';
  const rawSymbol = typeof symbolName === 'string' ? symbolName.trim() : '';
  const parsedLine1Based =
    line !== undefined && line !== null && String(line).trim() !== '' && !Number.isNaN(Number(line))
      ? Math.max(1, Math.trunc(Number(line)))
      : null;

  if (!rawScript && !rawSymbol) {
    return null;
  }

  // Ignore unexpanded editor placeholder strings like "$ZED_SYMBOL" or "$ZED_FILE"
  const cleanScript = rawScript.startsWith('$ZED_') ? '' : rawScript;
  const cleanSymbol = rawSymbol.startsWith('$ZED_')
    ? ''
    : rawSymbol.replace(/\(.*\)$/, '').trim();

  let absScript = '';
  if (cleanScript) {
    const candidate = path.isAbsolute(cleanScript)
      ? cleanScript
      : path.resolve(root, cleanScript);
    if (fs.existsSync(candidate)) {
      try {
        // Resolve symlinks (e.g. files opened through Zed's `UPM Packages` hub) back to canonical UPM path
        absScript = normalizeFsPath(fs.realpathSync(candidate));
      } catch {
        absScript = normalizeFsPath(candidate);
      }
    }
  }

  if (!absScript) {
    if (!cleanSymbol) return null;
    const sourceIndex = indexWorkspaceTestSources(asmdefIndex);
    for (const group of sourceIndex.assembliesWithTests) {
      for (const fix of group.fixtures) {
        if (fix.className === cleanSymbol || fix.fullTypeName === cleanSymbol) {
          return {
            scope: 'fixture',
            targetName: fix.fullTypeName,
            testMode: explicitTestMode || group.testMode,
            groupNames: [`^${escapeNUnitFilterRegex(fix.fullTypeName)}(\\.|\\+|$)`]
          };
        }
        const matchedMethod = fix.methods.find(
          (m) =>
            m.name === cleanSymbol ||
            m.fullName === cleanSymbol ||
            `${fix.className}.${m.name}` === cleanSymbol
        );
        if (matchedMethod) {
          const isParameterized =
            matchedMethod.attr === 'TestCase' || matchedMethod.attr === 'TestCaseSource';
          return {
            scope: 'method',
            targetName: matchedMethod.fullName,
            testMode: explicitTestMode || group.testMode,
            ...(isParameterized
              ? { groupNames: [`^${escapeNUnitFilterRegex(matchedMethod.fullName)}(\\(.*\\))?$`] }
              : { testNames: [matchedMethod.fullName] })
          };
        }
      }
    }
    return null;
  }

  const fixtures = parseCSharpTestFile(absScript);
  const detectedMode =
    explicitTestMode || inferTestModeFromEnclosingAsmdef(absScript, asmdefIndex, fixtures);

  if (fixtures.length === 0) {
    return {
      scope: 'empty-script',
      scriptPath: absScript,
      testMode: detectedMode
    };
  }

  const simpleSymbol = cleanSymbol ? cleanSymbol.split('.').pop() : '';

  // 1. Direct symbol match against a [Test] / [TestCase] / [UnityTest] method
  if (cleanSymbol) {
    for (const fix of fixtures) {
      const m = fix.methods.find(
        (item) =>
          item.name === simpleSymbol ||
          item.fullName === cleanSymbol ||
          `${fix.className}.${item.name}` === cleanSymbol
      );
      if (m) {
        const isParameterized = m.attr === 'TestCase' || m.attr === 'TestCaseSource';
        return {
          scope: 'method',
          scriptPath: absScript,
          targetName: m.fullName,
          testMode: detectedMode,
          ...(isParameterized
            ? { groupNames: [`^${escapeNUnitFilterRegex(m.fullName)}(\\(.*\\))?$`] }
            : { testNames: [m.fullName] })
        };
      }
    }

    // 2. Direct symbol match against a [TestFixture] class
    for (const fix of fixtures) {
      if (fix.className === simpleSymbol || fix.fullTypeName === cleanSymbol) {
        return {
          scope: 'fixture',
          scriptPath: absScript,
          targetName: fix.fullTypeName,
          testMode: detectedMode,
          groupNames: [`^${escapeNUnitFilterRegex(fix.fullTypeName)}(\\.|\\+|$)`]
        };
      }
    }
  }

  // 3. Cursor line containment fallback (when cursor is inside a test method body, e.g. on an Assert statement)
  if (parsedLine1Based !== null) {
    const line0 = parsedLine1Based - 1;
    let rawText = '';
    try {
      rawText = fs.readFileSync(absScript, 'utf8');
    } catch {
      rawText = '';
    }
    const parsedDoc = rawText ? parseCSharpUnityDocument(rawText) : null;

    let bestFixture = null;
    for (let i = 0; i < fixtures.length; i++) {
      const fix = fixtures[i];
      const nextFixLine = i + 1 < fixtures.length ? fixtures[i + 1].line : Number.MAX_SAFE_INTEGER;
      const clsAst = parsedDoc
        ? parsedDoc.classes.find((c) => c.fullName === fix.fullTypeName || c.name === fix.className)
        : null;
      const clsStart = clsAst && clsAst.attrStartLine >= 0 ? clsAst.attrStartLine : Math.max(0, fix.line - 2);
      const clsEnd =
        clsAst && clsAst.closeBraceLine >= 0 ? clsAst.closeBraceLine : nextFixLine - 1;
      if (line0 >= clsStart && line0 <= clsEnd) {
        bestFixture = fix;
      }
    }

    if (bestFixture) {
      // Find the test method in bestFixture whose declaration precedes or equals line0
      let enclosingMethod = null;
      for (let i = 0; i < bestFixture.methods.length; i++) {
        const m = bestFixture.methods[i];
        const methodStart = Math.max(0, m.line - 3);
        const nextMethodStart =
          i + 1 < bestFixture.methods.length
            ? Math.max(m.line + 1, bestFixture.methods[i + 1].line - 2)
            : Number.MAX_SAFE_INTEGER;
        if (line0 >= methodStart && line0 < nextMethodStart && line0 >= m.line - 2) {
          enclosingMethod = m;
        }
      }

      if (enclosingMethod) {
        const isParameterized =
          enclosingMethod.attr === 'TestCase' || enclosingMethod.attr === 'TestCaseSource';
        return {
          scope: 'method',
          scriptPath: absScript,
          targetName: enclosingMethod.fullName,
          testMode: detectedMode,
          ...(isParameterized
            ? { groupNames: [`^${escapeNUnitFilterRegex(enclosingMethod.fullName)}(\\(.*\\))?$`] }
            : { testNames: [enclosingMethod.fullName] })
        };
      }

      return {
        scope: 'fixture',
        scriptPath: absScript,
        targetName: bestFixture.fullTypeName,
        testMode: detectedMode,
        groupNames: [`^${escapeNUnitFilterRegex(bestFixture.fullTypeName)}(\\.|\\+|$)`]
      };
    }
  }

  // 4. Whole-script execution: run all test fixtures declared in `absScript`
  return {
    scope: 'script',
    scriptPath: absScript,
    targetName: fixtures.map((f) => f.fullTypeName).join(', '),
    testMode: detectedMode,
    groupNames: fixtures.map(
      (f) => `^${escapeNUnitFilterRegex(f.fullTypeName)}(\\.|\\+|$)`
    )
  };
}

module.exports = {
  resolveTargetUnityProjectRoot,
  resolveTargetedTestFilter,
  MonocleMcpRuntime
};
