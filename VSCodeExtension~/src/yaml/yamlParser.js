const fs = require('fs');
const path = require('path');

const DOC_HEADER_REGEX = /^--- !u!(\d+)\s+&(-?\d+)/;
const SCRIPT_GUID_REGEX = /^\s*m_Script:\s*\{[^}]*\bguid:\s*([0-9a-fA-F]{32})\b/;
const GAMEOBJECT_REF_REGEX = /^\s*m_GameObject:\s*\{fileID:\s*(-?\d+)\}/;
const FATHER_REF_REGEX = /^\s*m_Father:\s*\{fileID:\s*(-?\d+)\}/;
const NAME_PROP_REGEX = /^\s*m_Name:\s*(.*)$/;
const TARGET_TYPE_REGEX = /^\s*m_TargetAssemblyTypeName:\s*([^,\r\n]+)/;
const METHOD_NAME_REGEX = /^\s*m_MethodName:\s*([A-Za-z_][A-Za-z0-9_]*)\s*$/;

// Cap individual YAML file parse size at 35 MB to stay fast on gigantic baked terrain scenes
const MAX_YAML_BYTES = 35 * 1024 * 1024;

function classifyYamlAssetKind(fsPath) {
  const ext = path.extname(fsPath).toLowerCase();
  switch (ext) {
    case '.unity':
      return 'scene';
    case '.prefab':
      return 'prefab';
    case '.controller':
    case '.overridecontroller':
      return 'animator';
    default:
      return 'asset';
  }
}

function unquoteYamlScalar(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * Parse a Unity Force-Text YAML text buffer (`.unity`, `.prefab`, `.asset`, `.controller`) and extract:
 *  1) All `m_Script` GUID usages with reconstructed GameObject hierarchy paths and 1-based YAML line numbers.
 *  2) All `UnityEvent` persistent callback method usages (`m_TargetAssemblyTypeName` + `m_MethodName`).
 *
 * @param {string} rawText
 * @param {string} fsPath
 */
function parseUnityYamlContent(rawText, fsPath) {
  if (!rawText || !rawText.startsWith('%YAML')) {
    return { scriptUsages: [], eventUsages: [] };
  }

  const assetKind = classifyYamlAssetKind(fsPath);
  const fallbackAssetName = path.basename(fsPath, path.extname(fsPath));

  /** @type {Map<string, string>} goId -> name */
  const goNameById = new Map();
  /** @type {Map<string, string>} trId -> goId */
  const trToGo = new Map();
  /** @type {Map<string, string>} goId -> trId */
  const goToTr = new Map();
  /** @type {Map<string, string>} trId -> parentTrId */
  const trParent = new Map();

  /** @type {Array<{ guid: string, goId: string | null, selfName: string, line: number }>} */
  const rawScripts = [];
  /** @type {Array<{ targetTypeName: string, methodName: string, goId: string | null, selfName: string, line: number }>} */
  const rawEvents = [];

  const lines = rawText.split(/\r?\n/);

  let currentClassId = 0;
  let currentFileId = '';
  let currentGoId = null;
  let currentSelfName = '';
  let pendingEventTargetType = '';

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;

    if (line.charCodeAt(0) === 45 && line.startsWith('--- !u!')) {
      const hdr = DOC_HEADER_REGEX.exec(line);
      if (hdr) {
        currentClassId = Number(hdr[1]);
        currentFileId = hdr[2];
        currentGoId = null;
        currentSelfName = '';
        pendingEventTargetType = '';
      }
      continue;
    }

    // Class 1: GameObject
    if (currentClassId === 1) {
      if (line.includes('m_Name:')) {
        const nm = NAME_PROP_REGEX.exec(line);
        if (nm) {
          goNameById.set(currentFileId, unquoteYamlScalar(nm[1]) || 'GameObject');
        }
      }
      continue;
    }

    // Class 4 (Transform) & Class 224 (RectTransform)
    if (currentClassId === 4 || currentClassId === 224) {
      if (line.includes('m_GameObject:')) {
        const gm = GAMEOBJECT_REF_REGEX.exec(line);
        if (gm && gm[1] !== '0') {
          trToGo.set(currentFileId, gm[1]);
          goToTr.set(gm[1], currentFileId);
        }
      } else if (line.includes('m_Father:')) {
        const fm = FATHER_REF_REGEX.exec(line);
        if (fm && fm[1] !== '0') {
          trParent.set(currentFileId, fm[1]);
        }
      }
      continue;
    }

    // Class 114: MonoBehaviour / ScriptableObject / StateMachineBehaviour
    if (currentClassId === 114) {
      if (!currentGoId && line.includes('m_GameObject:')) {
        const gm = GAMEOBJECT_REF_REGEX.exec(line);
        if (gm && gm[1] !== '0') {
          currentGoId = gm[1];
        }
      } else if (!currentSelfName && line.includes('m_Name:')) {
        const nm = NAME_PROP_REGEX.exec(line);
        if (nm) {
          currentSelfName = unquoteYamlScalar(nm[1]);
        }
      } else if (line.includes('m_Script:')) {
        const sm = SCRIPT_GUID_REGEX.exec(line);
        if (sm && sm[1]) {
          rawScripts.push({
            guid: sm[1].toLowerCase(),
            goId: currentGoId,
            selfName: currentSelfName,
            line: i + 1
          });
        }
      } else if (line.includes('m_TargetAssemblyTypeName:')) {
        const tm = TARGET_TYPE_REGEX.exec(line);
        if (tm && tm[1]) {
          pendingEventTargetType = unquoteYamlScalar(tm[1]);
        }
      } else if (line.includes('m_MethodName:')) {
        const mm = METHOD_NAME_REGEX.exec(line);
        if (mm && mm[1]) {
          rawEvents.push({
            targetTypeName: pendingEventTargetType,
            methodName: mm[1],
            goId: currentGoId,
            selfName: currentSelfName,
            line: i + 1
          });
        }
        pendingEventTargetType = '';
      }
    }
  }

  const hierarchyCache = new Map();
  const resolveHierarchyPath = (goId, selfName) => {
    if (!goId) {
      return selfName || fallbackAssetName;
    }
    if (hierarchyCache.has(goId)) {
      return hierarchyCache.get(goId);
    }

    const parts = [];
    const visited = new Set();
    let curGo = goId;

    while (curGo && !visited.has(curGo)) {
      visited.add(curGo);
      const name = goNameById.get(curGo) || `GameObject (${curGo})`;
      parts.unshift(name);
      const trId = goToTr.get(curGo);
      const parentTrId = trId ? trParent.get(trId) : null;
      curGo = parentTrId ? trToGo.get(parentTrId) || null : null;
    }

    const joined = parts.join('/') || selfName || fallbackAssetName;
    hierarchyCache.set(goId, joined);
    return joined;
  };

  const scriptUsages = rawScripts.map((s) => ({
    guid: s.guid,
    assetKind,
    hierarchyPath: resolveHierarchyPath(s.goId, s.selfName),
    line: s.line
  }));

  const eventUsages = rawEvents.map((ev) => {
    const cleanType = String(ev.targetTypeName || '').trim();
    const simpleType = cleanType ? cleanType.split('.').pop().split('+').pop() : '';
    return {
      targetFullType: cleanType,
      targetSimpleType: simpleType,
      methodName: ev.methodName,
      assetKind,
      hierarchyPath: resolveHierarchyPath(ev.goId, ev.selfName),
      line: ev.line
    };
  });

  return { scriptUsages, eventUsages };
}

/**
 * Parse a single Unity YAML file from disk if it starts with `%YAML` and is within size limits.
 */
function parseUnityYamlFile(fsPath) {
  try {
    const st = fs.statSync(fsPath);
    if (!st.isFile() || st.size === 0 || st.size > MAX_YAML_BYTES) {
      return null;
    }

    // Read small 16-byte prefix first to skip binary assets without reading megabytes into memory!
    const fd = fs.openSync(fsPath, 'r');
    let headerStr = '';
    try {
      const hdrBuf = Buffer.alloc(16);
      const bytesRead = fs.readSync(fd, hdrBuf, 0, 16, 0);
      headerStr = hdrBuf.subarray(0, bytesRead).toString('utf8');
    } finally {
      fs.closeSync(fd);
    }

    if (!headerStr.startsWith('%YAML')) {
      return null;
    }

    const rawText = fs.readFileSync(fsPath, 'utf8');
    const parsed = parseUnityYamlContent(rawText, fsPath);
    return {
      fsPath,
      signature: `${Math.trunc(st.mtimeMs)}:${st.size}`,
      ...parsed
    };
  } catch {
    return null;
  }
}

module.exports = {
  MAX_YAML_BYTES,
  classifyYamlAssetKind,
  parseUnityYamlContent,
  parseUnityYamlFile
};
