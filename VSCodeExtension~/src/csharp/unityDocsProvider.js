const fs = require('fs');
const path = require('path');
const { readUnityMajorMinorVersion } = require('../templates/unityContext');
const { isKnownUnityEventMethod } = require('./unityMessages');
const {
  parseCSharpUnityDocument,
  findEnclosingClassAtLine
} = require('./csharpAnalyzer');

const COMMON_UNITY_TYPES = new Set([
  'MonoBehaviour', 'ScriptableObject', 'GameObject', 'Transform', 'RectTransform',
  'Component', 'Object', 'Vector2', 'Vector3', 'Vector4', 'Vector2Int', 'Vector3Int',
  'Quaternion', 'Matrix4x4', 'Color', 'Color32', 'Bounds', 'Ray', 'RaycastHit', 'Physics',
  'Physics2D', 'Rigidbody', 'Rigidbody2D', 'Collider', 'Collider2D', 'Animator', 'Animation',
  'Camera', 'Light', 'Mesh', 'MeshRenderer', 'SkinnedMeshRenderer', 'SpriteRenderer',
  'Material', 'Shader', 'Texture2D', 'RenderTexture', 'AudioSource', 'AudioClip',
  'Coroutine', 'WaitForSeconds', 'WaitForEndOfFrame', 'Time', 'Input', 'Mathf', 'Random',
  'Debug', 'Application', 'SceneManager', 'LayerMask', 'SortingLayer', 'SerializeField',
  'FormerlySerializedAs', 'CreateAssetMenu', 'RequireComponent', 'Header', 'Tooltip',
  'Range', 'ContextMenu', 'RuntimeInitializeOnLoadMethod', 'InitializeOnLoad',
  'Editor', 'EditorWindow', 'PropertyDrawer', 'SerializedObject', 'SerializedProperty',
  'AssetDatabase', 'EditorApplication', 'EditorUtility', 'EditorGUI', 'EditorGUILayout',
  'GUILayout', 'Selection', 'AssetPostprocessor', 'ScriptedImporter', 'VisualElement'
]);

/**
 * Pure resolver computing the best offline or version-matched web Unity Scripting Reference URL
 * for a given C# symbol (`MonoBehaviour`, `MonoBehaviour.OnTriggerEnter`, `AssetDatabase.Refresh`, etc.).
 */
function resolveUnityDocumentationUrl({
  symbol,
  unityVersion,
  projectRoot,
  editorContentsPath
}) {
  const cleanSymbol = String(symbol || '')
    .trim()
    .replace(/^(UnityEngine|UnityEditor)(\.[A-Za-z0-9_]+)*\./, (prefix) => {
      // Keep Type.Member if 2 segments, strip namespace prefix
      return '';
    });

  const queryTerm = cleanSymbol || String(symbol || '').trim() || 'MonoBehaviour';

  let majorMinor = '';
  if (unityVersion) {
    const m = /^(\d+\.\d+)/.exec(String(unityVersion).trim());
    if (m) majorMinor = m[1];
  }
  if (!majorMinor && projectRoot) {
    majorMinor = readUnityMajorMinorVersion(projectRoot);
  }
  if (!majorMinor) {
    majorMinor = '6000.0';
  }

  // 1. Check offline local Unity Documentation installation first if editorContentsPath is available
  if (editorContentsPath) {
    const candidateDocDirs = [
      path.join(editorContentsPath, 'Documentation', 'en', 'ScriptReference'),
      // macOS Hub layout: Unity.app/Contents -> ../../Documentation/en/ScriptReference
      path.resolve(editorContentsPath, '..', '..', 'Documentation', 'en', 'ScriptReference')
    ];

    const htmlCandidates = [
      `${queryTerm}.html`,
      `${queryTerm.replace('.', '-')}.html`
    ];

    for (const docDir of candidateDocDirs) {
      if (!fs.existsSync(docDir)) continue;
      for (const htmlFile of htmlCandidates) {
        const fullHtml = path.join(docDir, htmlFile);
        if (fs.existsSync(fullHtml)) {
          return {
            isOfflineFile: true,
            fsPath: fullHtml,
            version: majorMinor,
            url: null
          };
        }
      }
    }
  }

  // 2. Version-matched docs.unity3d.com Scripting Reference URL
  const encoded = encodeURIComponent(queryTerm);
  const url = `https://docs.unity3d.com/${majorMinor}/Documentation/ScriptReference/30_search.html?q=${encoded}`;
  return {
    isOfflineFile: false,
    fsPath: null,
    version: majorMinor,
    url
  };
}

class UnityDocsHoverProvider {
  /**
   * @param {typeof import('vscode')} vscode
   * @param {() => any | null} getUpmIndex
   * @param {() => string | null} getProjectRoot
   */
  constructor(vscode, getUpmIndex, getProjectRoot) {
    this._vscode = vscode;
    this._getUpmIndex = getUpmIndex;
    this._getProjectRoot = getProjectRoot;
  }

  provideHover(document, position) {
    const enabled = this._vscode.workspace
      .getConfiguration('monocle')
      .get('csharp.unityDocsHoverLink', true);
    if (!enabled) return null;

    const wordRange = document.getWordRangeAtPosition(position, /[A-Za-z_][A-Za-z0-9_]*/);
    if (!wordRange) return null;
    const word = document.getText(wordRange);
    if (!word) return null;

    const lineText = document.lineAt(position.line).text;
    let docSymbol = null;

    if (COMMON_UNITY_TYPES.has(word)) {
      docSymbol = word;
    } else if (new RegExp(`\\b(?:UnityEngine|UnityEditor)(?:\\.[A-Za-z0-9_]+)*\\.${word}\\b`).test(lineText)) {
      docSymbol = word;
    } else {
      // Check if hovering a Unity event method like `OnTriggerEnter` inside a `MonoBehaviour`
      const parsed = parseCSharpUnityDocument(document.getText());
      const cls = findEnclosingClassAtLine(parsed, position.line);
      if (cls && isKnownUnityEventMethod(cls.unityRole, word)) {
        docSymbol = `${cls.unityRole}.${word}`;
      }
    }

    if (!docSymbol) return null;

    const idx = this._getUpmIndex();
    const target = resolveUnityDocumentationUrl({
      symbol: docSymbol,
      unityVersion: idx && idx.unityVersion,
      projectRoot: this._getProjectRoot(),
      editorContentsPath: idx && idx.editorContentsPath
    });

    const md = new this._vscode.MarkdownString();
    md.isTrusted = true;
    const cmdArgs = encodeURIComponent(JSON.stringify([docSymbol]));
    md.appendMarkdown(
      `$(book) [Open \`${docSymbol}\` in Unity ${target.version} Scripting Reference ↗](command:monocle.openUnityDocs?${cmdArgs})`
    );
    return new this._vscode.Hover(md, wordRange);
  }
}

async function openUnityDocsInteractive(vscode, explicitSymbol, getUpmIndex, getProjectRoot) {
  let symbol = typeof explicitSymbol === 'string' ? explicitSymbol.trim() : '';

  if (!symbol) {
    const editor = vscode.window.activeTextEditor;
    if (editor && editor.document) {
      if (!editor.selection.isEmpty) {
        symbol = editor.document.getText(editor.selection).trim();
      } else {
        const range = editor.document.getWordRangeAtPosition(
          editor.selection.active,
          /[A-Za-z_][A-Za-z0-9_.]*/
        );
        if (range) {
          symbol = editor.document.getText(range).trim();
        }
      }
    }
  }

  if (!symbol) {
    const input = await vscode.window.showInputBox({
      title: 'Open Unity Scripting Reference',
      prompt: 'Enter Unity API type or member (e.g. MonoBehaviour.OnTriggerEnter, AssetDatabase.Refresh)',
      placeHolder: 'MonoBehaviour'
    });
    if (!input || !input.trim()) return;
    symbol = input.trim();
  }

  const idx = getUpmIndex();
  const resolved = resolveUnityDocumentationUrl({
    symbol,
    unityVersion: idx && idx.unityVersion,
    projectRoot: getProjectRoot(),
    editorContentsPath: idx && idx.editorContentsPath
  });

  const targetUri = resolved.isOfflineFile
    ? vscode.Uri.file(resolved.fsPath)
    : vscode.Uri.parse(resolved.url);
  await vscode.env.openExternal(targetUri);
}

module.exports = {
  COMMON_UNITY_TYPES,
  resolveUnityDocumentationUrl,
  UnityDocsHoverProvider,
  openUnityDocsInteractive
};
