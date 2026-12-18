const fs = require('fs');
const path = require('path');

const BUILTIN_UNITY_TAGS = [
  'Untagged',
  'Respawn',
  'Finish',
  'EditorOnly',
  'MainCamera',
  'Player',
  'GameController'
];

function unquoteYaml(val) {
  const t = String(val || '').trim();
  if (!t || t === '""' || t === "''") return '';
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1);
  }
  return t;
}

/**
 * Parse `ProjectSettings/TagManager.asset` YAML text into `{ tags, layers, sortingLayers }`.
 */
function parseTagManagerYaml(rawText) {
  const customTags = [];
  const layers = [];
  const sortingLayers = [];

  if (!rawText) {
    return {
      tags: [...BUILTIN_UNITY_TAGS],
      layers: [],
      sortingLayers: ['Default']
    };
  }

  const lines = String(rawText).split(/\r?\n/);
  let section = '';
  let layerIdx = 0;

  for (const line of lines) {
    if (/^\s{2}tags:\s*(\[\])?$/.test(line)) {
      section = line.includes('[]') ? '' : 'tags';
      continue;
    }
    if (/^\s{2}layers:\s*(\[\])?$/.test(line)) {
      section = line.includes('[]') ? '' : 'layers';
      layerIdx = 0;
      continue;
    }
    if (/^\s{2}m_SortingLayers:\s*(\[\])?$/.test(line)) {
      section = line.includes('[]') ? '' : 'sortingLayers';
      continue;
    }
    if (/^\s{2}[A-Za-z_][A-Za-z0-9_]*:/.test(line)) {
      section = '';
      continue;
    }

    if (section === 'tags') {
      const m = /^\s*-\s*(.*)$/.exec(line);
      if (m) {
        const val = unquoteYaml(m[1]);
        if (val && !BUILTIN_UNITY_TAGS.includes(val) && !customTags.includes(val)) {
          customTags.push(val);
        }
      }
    } else if (section === 'layers') {
      const m = /^\s*-\s*(.*)$/.exec(line);
      if (m) {
        const val = unquoteYaml(m[1]);
        if (val) {
          layers.push({ index: layerIdx, name: val });
        }
        layerIdx++;
      }
    } else if (section === 'sortingLayers') {
      const m = /^\s*(?:-\s*)?name:\s*(.*)$/.exec(line);
      if (m) {
        const val = unquoteYaml(m[1]);
        if (val && !sortingLayers.includes(val)) {
          sortingLayers.push(val);
        }
      }
    }
  }

  if (sortingLayers.length === 0) {
    sortingLayers.push('Default');
  }

  return {
    tags: [...BUILTIN_UNITY_TAGS, ...customTags],
    layers,
    sortingLayers
  };
}

/**
 * Parse `ProjectSettings/EditorBuildSettings.asset` YAML text into `{ scenes }`.
 */
function parseEditorBuildSettingsYaml(rawText) {
  const scenes = [];
  if (!rawText) return { scenes };

  const lines = String(rawText).split(/\r?\n/);
  let inScenes = false;
  let currentEnabled = true;
  let buildIdx = 0;

  for (const line of lines) {
    if (/^\s{2}m_Scenes:\s*(\[\])?$/.test(line)) {
      inScenes = !line.includes('[]');
      continue;
    }
    if (inScenes && /^\s{2}[A-Za-z_][A-Za-z0-9_]*:/.test(line)) {
      inScenes = false;
      continue;
    }
    if (!inScenes) continue;

    const enMatch = /^\s*(?:-\s*)?enabled:\s*(\d+)/.exec(line);
    if (enMatch) {
      currentEnabled = enMatch[1] === '1';
      continue;
    }

    const pathMatch = /^\s*(?:-\s*)?path:\s*(.+)$/.exec(line);
    if (pathMatch) {
      const scenePath = unquoteYaml(pathMatch[1]).replace(/\\/g, '/');
      if (scenePath) {
        const sceneName = path.basename(scenePath, path.extname(scenePath));
        scenes.push({
          name: sceneName,
          path: scenePath,
          enabled: currentEnabled,
          buildIndex: currentEnabled ? buildIdx++ : -1
        });
      }
    }
  }

  return { scenes };
}

/**
 * Parse `ProjectSettings/InputManager.asset` YAML text into deduplicated `{ axes }`.
 */
function parseInputManagerYaml(rawText) {
  const axes = [];
  if (!rawText) return { axes };

  const seen = new Set();
  const lines = String(rawText).split(/\r?\n/);
  let inAxes = false;

  for (const line of lines) {
    if (/^\s{2}m_Axes:\s*(\[\])?$/.test(line)) {
      inAxes = !line.includes('[]');
      continue;
    }
    if (inAxes && /^\s{2}[A-Za-z_][A-Za-z0-9_]*:/.test(line) && !/^\s{2,4}-\s/.test(line)) {
      inAxes = false;
      continue;
    }
    if (!inAxes) continue;

    const nameMatch = /^\s{4,8}m_Name:\s*(.+)$/.exec(line);
    if (nameMatch) {
      const axisName = unquoteYaml(nameMatch[1]);
      if (axisName && !seen.has(axisName)) {
        seen.add(axisName);
        axes.push(axisName);
      }
    }
  }

  return { axes };
}

/**
 * mtime-cached loader for `TagManager.asset`, `EditorBuildSettings.asset`, and `InputManager.asset`.
 */
class ProjectSettingsCache {
  constructor() {
    this._cache = new Map();
  }

  _loadCached(filePath, parserFn, defaultVal) {
    if (!filePath || !fs.existsSync(filePath)) return defaultVal;
    try {
      const st = fs.statSync(filePath);
      const sig = `${Math.trunc(st.mtimeMs)}:${st.size}`;
      const existing = this._cache.get(filePath);
      if (existing && existing.sig === sig) {
        return existing.data;
      }
      const raw = fs.readFileSync(filePath, 'utf8');
      const data = parserFn(raw);
      this._cache.set(filePath, { sig, data });
      return data;
    } catch {
      return defaultVal;
    }
  }

  getTagManager(projectRoot) {
    if (!projectRoot) return parseTagManagerYaml('');
    return this._loadCached(
      path.join(projectRoot, 'ProjectSettings', 'TagManager.asset'),
      parseTagManagerYaml,
      parseTagManagerYaml('')
    );
  }

  getBuildSettings(projectRoot) {
    if (!projectRoot) return { scenes: [] };
    return this._loadCached(
      path.join(projectRoot, 'ProjectSettings', 'EditorBuildSettings.asset'),
      parseEditorBuildSettingsYaml,
      { scenes: [] }
    );
  }

  getInputAxes(projectRoot) {
    if (!projectRoot) return { axes: [] };
    return this._loadCached(
      path.join(projectRoot, 'ProjectSettings', 'InputManager.asset'),
      parseInputManagerYaml,
      { axes: [] }
    );
  }
}

module.exports = {
  BUILTIN_UNITY_TAGS,
  parseTagManagerYaml,
  parseEditorBuildSettingsYaml,
  parseInputManagerYaml,
  ProjectSettingsCache
};
