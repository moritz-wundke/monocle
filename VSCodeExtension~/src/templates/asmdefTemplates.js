/**
 * Pure builders for Unity .asmdef and .asmref JSON files.
 * Follows exact property order produced by Unity's Assembly Definition Inspector.
 */

const ASMDEF_KINDS = [
  {
    id: 'runtime',
    label: 'Runtime Assembly (.asmdef)',
    detail: 'Compiled for all player platforms and the Unity Editor'
  },
  {
    id: 'editor',
    label: 'Editor Assembly (.asmdef)',
    detail: 'Restricted to includePlatforms: ["Editor"], auto-referencing sibling Runtime assembly'
  },
  {
    id: 'test-editmode',
    label: 'EditMode Test Assembly (.asmdef)',
    detail: 'Editor-only NUnit test assembly with TestRunner, nunit.framework.dll & UNITY_INCLUDE_TESTS'
  },
  {
    id: 'test-playmode',
    label: 'PlayMode Test Assembly (.asmdef)',
    detail: 'Player + Editor NUnit test assembly with TestRunner, nunit.framework.dll & UNITY_INCLUDE_TESTS'
  }
];

/**
 * Build a Unity-standard `.asmdef` JSON object.
 * @param {{
 *   name: string,
 *   rootNamespace?: string,
 *   kind?: 'runtime' | 'editor' | 'test-editmode' | 'test-playmode',
 *   references?: string[],
 *   allowUnsafeCode?: boolean,
 *   noEngineReferences?: boolean
 * }} options
 */
function buildAsmdefObject(options) {
  const kind = options.kind || 'runtime';
  const name = String(options.name || 'NewAssembly').trim();
  const rootNamespace =
    typeof options.rootNamespace === 'string' ? options.rootNamespace.trim() : name;
  const references = Array.isArray(options.references) ? [...options.references] : [];

  const isEditorOnly = kind === 'editor' || kind === 'test-editmode';
  const isTest = kind === 'test-editmode' || kind === 'test-playmode';

  return {
    name,
    rootNamespace,
    references,
    includePlatforms: isEditorOnly ? ['Editor'] : [],
    excludePlatforms: [],
    allowUnsafeCode: Boolean(options.allowUnsafeCode),
    overrideReferences: isTest,
    precompiledReferences: isTest ? ['nunit.framework.dll'] : [],
    autoReferenced: !isTest,
    defineConstraints: isTest ? ['UNITY_INCLUDE_TESTS'] : [],
    versionDefines: [],
    noEngineReferences: Boolean(options.noEngineReferences)
  };
}

function serializeAsmdef(options) {
  return JSON.stringify(buildAsmdefObject(options), null, 4) + '\n';
}

function buildAsmrefObject(reference) {
  return {
    reference: String(reference || '').trim()
  };
}

function serializeAsmref(reference) {
  return JSON.stringify(buildAsmrefObject(reference), null, 4) + '\n';
}

module.exports = {
  ASMDEF_KINDS,
  buildAsmdefObject,
  serializeAsmdef,
  buildAsmrefObject,
  serializeAsmref
};
