const fs = require('fs');
const path = require('path');

/**
 * Built-in Unity C#, Shader, and UI Toolkit templates with Rider-compatible variable substitution:
 *   $HEADER$      Optional file header comment
 *   $NAMESPACE$   Effective namespace (omits `namespace { ... }` wrapper cleanly when empty!)
 *   $CLASS$       Sanitized C# type / shader / asset name
 *   $TARGET_TYPE$ Target component/attribute type for CustomEditor & PropertyDrawer
 *   $MENU_PATH$   Menu path for ScriptableObject / EditorWindow
 *   $END$         Cursor landing position after file creation
 */

const SCRIPT_TEMPLATES = [
  // --- Runtime C# ---
  {
    id: 'monobehaviour',
    category: 'Runtime C#',
    roles: ['runtime'],
    label: 'MonoBehaviour',
    detail: 'Unity component script deriving from MonoBehaviour',
    extension: '.cs',
    defaultName: 'NewBehaviourScript',
    usings: ['UnityEngine'],
    typeBlock: [
      'public class $CLASS$ : MonoBehaviour',
      '{',
      '    private void Awake()',
      '    {',
      '        $END$',
      '    }',
      '}'
    ]
  },
  {
    id: 'scriptableobject',
    category: 'Runtime C#',
    roles: ['runtime'],
    label: 'ScriptableObject',
    detail: 'Data asset script with [CreateAssetMenu]',
    extension: '.cs',
    defaultName: 'NewDataAsset',
    usings: ['UnityEngine'],
    typeBlock: [
      '[CreateAssetMenu(fileName = "$CLASS$", menuName = "$MENU_PATH$")]',
      'public class $CLASS$ : ScriptableObject',
      '{',
      '    $END$',
      '}'
    ]
  },
  {
    id: 'statemachinebehaviour',
    category: 'Runtime C#',
    roles: ['runtime'],
    label: 'StateMachineBehaviour',
    detail: 'Animator state callback script deriving from StateMachineBehaviour',
    extension: '.cs',
    defaultName: 'NewStateBehaviour',
    usings: ['UnityEngine'],
    typeBlock: [
      'public class $CLASS$ : StateMachineBehaviour',
      '{',
      '    public override void OnStateEnter(Animator animator, AnimatorStateInfo stateInfo, int layerIndex)',
      '    {',
      '        $END$',
      '    }',
      '}'
    ]
  },
  {
    id: 'class',
    category: 'Runtime C#',
    roles: ['runtime', 'editor', 'test-editmode', 'test-playmode'],
    label: 'C# Class',
    detail: 'Plain C# class inside the resolved assembly namespace',
    extension: '.cs',
    defaultName: 'NewClass',
    usings: [],
    typeBlock: [
      'public class $CLASS$',
      '{',
      '    $END$',
      '}'
    ]
  },
  {
    id: 'interface',
    category: 'Runtime C#',
    roles: ['runtime', 'editor'],
    label: 'C# Interface',
    detail: 'C# interface inside the resolved assembly namespace',
    extension: '.cs',
    defaultName: 'INewService',
    usings: [],
    typeBlock: [
      'public interface $CLASS$',
      '{',
      '    $END$',
      '}'
    ]
  },
  {
    id: 'struct',
    category: 'Runtime C#',
    roles: ['runtime', 'editor'],
    label: 'C# Struct',
    detail: 'Serializable C# value struct',
    extension: '.cs',
    defaultName: 'NewStruct',
    usings: ['System'],
    typeBlock: [
      '[Serializable]',
      'public struct $CLASS$',
      '{',
      '    $END$',
      '}'
    ]
  },
  {
    id: 'enum',
    category: 'Runtime C#',
    roles: ['runtime', 'editor'],
    label: 'C# Enum',
    detail: 'C# enumeration inside the resolved assembly namespace',
    extension: '.cs',
    defaultName: 'NewEnum',
    usings: [],
    typeBlock: [
      'public enum $CLASS$',
      '{',
      '    None = 0,',
      '    $END$',
      '}'
    ]
  },

  // --- Editor C# ---
  {
    id: 'editorwindow',
    category: 'Editor C#',
    roles: ['editor'],
    label: 'EditorWindow',
    detail: 'Custom Unity Editor window with [MenuItem] and UI Toolkit CreateGUI',
    extension: '.cs',
    defaultName: 'NewEditorWindow',
    usings: ['UnityEditor', 'UnityEngine', 'UnityEngine.UIElements'],
    typeBlock: [
      'public sealed class $CLASS$ : EditorWindow',
      '{',
      '    [MenuItem("Window/$MENU_PATH$")]',
      '    public static void ShowWindow()',
      '    {',
      '        var window = GetWindow<$CLASS$>();',
      '        window.titleContent = new GUIContent("$CLASS$");',
      '        window.Show();',
      '    }',
      '',
      '    public void CreateGUI()',
      '    {',
      '        VisualElement root = rootVisualElement;',
      '        root.Add(new Label("$CLASS$"));',
      '        $END$',
      '    }',
      '}'
    ]
  },
  {
    id: 'customeditor',
    category: 'Editor C#',
    roles: ['editor'],
    label: 'CustomEditor (Inspector)',
    detail: 'Custom Inspector deriving from UnityEditor.Editor with [CustomEditor]',
    extension: '.cs',
    defaultName: 'NewComponentEditor',
    promptsTargetType: {
      prompt: 'Target UnityEngine.Object / MonoBehaviour type to inspect',
      placeHolder: 'MyComponent'
    },
    usings: ['UnityEditor', 'UnityEngine'],
    typeBlock: [
      '[CustomEditor(typeof($TARGET_TYPE$))]',
      'public sealed class $CLASS$ : UnityEditor.Editor',
      '{',
      '    public override void OnInspectorGUI()',
      '    {',
      '        serializedObject.Update();',
      '        DrawDefaultInspector();',
      '        $END$',
      '        serializedObject.ApplyModifiedProperties();',
      '    }',
      '}'
    ]
  },
  {
    id: 'propertydrawer',
    category: 'Editor C#',
    roles: ['editor'],
    label: 'PropertyDrawer',
    detail: 'Custom PropertyDrawer with [CustomPropertyDrawer]',
    extension: '.cs',
    defaultName: 'NewPropertyDrawer',
    promptsTargetType: {
      prompt: 'Target PropertyAttribute or serializable type',
      placeHolder: 'MyAttribute'
    },
    usings: ['UnityEditor', 'UnityEngine'],
    typeBlock: [
      '[CustomPropertyDrawer(typeof($TARGET_TYPE$))]',
      'public sealed class $CLASS$ : PropertyDrawer',
      '{',
      '    public override void OnGUI(Rect position, SerializedProperty property, GUIContent label)',
      '    {',
      '        EditorGUI.BeginProperty(position, label, property);',
      '        EditorGUI.PropertyField(position, property, label, includeChildren: true);',
      '        $END$',
      '        EditorGUI.EndProperty();',
      '    }',
      '}'
    ]
  },
  {
    id: 'assetpostprocessor',
    category: 'Editor C#',
    roles: ['editor'],
    label: 'AssetPostprocessor',
    detail: 'Unity asset import pipeline hook deriving from AssetPostprocessor',
    extension: '.cs',
    defaultName: 'NewAssetPostprocessor',
    usings: ['UnityEditor'],
    typeBlock: [
      'public sealed class $CLASS$ : AssetPostprocessor',
      '{',
      '    private static void OnPostprocessAllAssets(',
      '        string[] importedAssets,',
      '        string[] deletedAssets,',
      '        string[] movedAssets,',
      '        string[] movedFromAssetPaths)',
      '    {',
      '        $END$',
      '    }',
      '}'
    ]
  },
  {
    id: 'scriptedimporter',
    category: 'Editor C#',
    roles: ['editor'],
    label: 'ScriptedImporter',
    detail: 'Custom file extension importer using [ScriptedImporter]',
    extension: '.cs',
    defaultName: 'NewScriptedImporter',
    usings: ['UnityEditor.AssetImporters', 'UnityEngine'],
    typeBlock: [
      '[ScriptedImporter(version: 1, ext: "custom")]',
      'public sealed class $CLASS$ : ScriptedImporter',
      '{',
      '    public override void OnImportAsset(AssetImportContext ctx)',
      '    {',
      '        $END$',
      '    }',
      '}'
    ]
  },

  // --- Testing C# ---
  {
    id: 'editmodetest',
    category: 'Tests C#',
    roles: ['test-editmode'],
    label: 'EditMode Test Fixture',
    detail: 'NUnit test fixture for Unity EditMode tests ([Test] & [UnityTest])',
    extension: '.cs',
    defaultName: 'NewEditModeTests',
    usings: ['System.Collections', 'NUnit.Framework', 'UnityEngine', 'UnityEngine.TestTools'],
    typeBlock: [
      'public class $CLASS$',
      '{',
      '    [Test]',
      '    public void $CLASS$_SimplePasses()',
      '    {',
      '        $END$Assert.Pass();',
      '    }',
      '',
      '    [UnityTest]',
      '    public IEnumerator $CLASS$_WithEnumeratorPasses()',
      '    {',
      '        yield return null;',
      '        Assert.Pass();',
      '    }',
      '}'
    ]
  },
  {
    id: 'playmodetest',
    category: 'Tests C#',
    roles: ['test-playmode'],
    label: 'PlayMode Test Fixture',
    detail: 'NUnit test fixture for Unity PlayMode runtime tests ([UnityTest])',
    extension: '.cs',
    defaultName: 'NewPlayModeTests',
    usings: ['System.Collections', 'NUnit.Framework', 'UnityEngine', 'UnityEngine.TestTools'],
    typeBlock: [
      'public class $CLASS$',
      '{',
      '    [UnityTest]',
      '    public IEnumerator $CLASS$_RunsInPlayMode()',
      '    {',
      '        $END$yield return null;',
      '        Assert.IsTrue(Application.isPlaying);',
      '    }',
      '}'
    ]
  },

  // --- Shaders & UI Toolkit ---
  {
    id: 'shader-urp-unlit',
    category: 'Shaders & UI',
    roles: ['runtime'],
    label: 'URP Unlit Shader (.shader)',
    detail: 'Universal Render Pipeline HLSL Unlit shader',
    extension: '.shader',
    defaultName: 'NewUrpUnlit',
    rawTemplate: [
      'Shader "Custom/$CLASS$"',
      '{',
      '    Properties',
      '    {',
      '        [MainColor] _BaseColor("Base Color", Color) = (1, 1, 1, 1)',
      '    }',
      '    SubShader',
      '    {',
      '        Tags { "RenderType" = "Opaque" "RenderPipeline" = "UniversalPipeline" }',
      '        Pass',
      '        {',
      '            HLSLPROGRAM',
      '            #pragma vertex vert',
      '            #pragma fragment frag',
      '            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"',
      '',
      '            struct Attributes { float4 positionOS : POSITION; };',
      '            struct Varyings { float4 positionHCS : SV_POSITION; };',
      '',
      '            CBUFFER_START(UnityPerMaterial)',
      '                half4 _BaseColor;',
      '            CBUFFER_END',
      '',
      '            Varyings vert(Attributes IN)',
      '            {',
      '                Varyings OUT;',
      '                OUT.positionHCS = TransformObjectToHClip(IN.positionOS.xyz);',
      '                return OUT;',
      '            }',
      '',
      '            half4 frag() : SV_Target',
      '            {',
      '                $END$return _BaseColor;',
      '            }',
      '            ENDHLSL',
      '        }',
      '    }',
      '}'
    ].join('\n')
  },
  {
    id: 'shader-unlit',
    category: 'Shaders & UI',
    roles: ['runtime'],
    label: 'Built-in Unlit Shader (.shader)',
    detail: 'Classic ShaderLab / CGPROGRAM Unlit shader',
    extension: '.shader',
    defaultName: 'NewUnlitShader',
    rawTemplate: [
      'Shader "Unlit/$CLASS$"',
      '{',
      '    Properties',
      '    {',
      '        _Color ("Color", Color) = (1,1,1,1)',
      '    }',
      '    SubShader',
      '    {',
      '        Tags { "RenderType"="Opaque" }',
      '        LOD 100',
      '',
      '        Pass',
      '        {',
      '            CGPROGRAM',
      '            #pragma vertex vert',
      '            #pragma fragment frag',
      '            #include "UnityCG.cginc"',
      '',
      '            struct appdata { float4 vertex : POSITION; };',
      '            struct v2f { float4 vertex : SV_POSITION; };',
      '            fixed4 _Color;',
      '',
      '            v2f vert (appdata v)',
      '            {',
      '                v2f o;',
      '                o.vertex = UnityObjectToClipPos(v.vertex);',
      '                return o;',
      '            }',
      '',
      '            fixed4 frag (v2f i) : SV_Target',
      '            {',
      '                $END$return _Color;',
      '            }',
      '            ENDCG',
      '        }',
      '    }',
      '}'
    ].join('\n')
  },
  {
    id: 'compute-shader',
    category: 'Shaders & UI',
    roles: ['runtime'],
    label: 'Compute Shader (.compute)',
    detail: 'HLSL GPU compute shader with CSMain kernel',
    extension: '.compute',
    defaultName: 'NewComputeShader',
    rawTemplate: [
      '#pragma kernel CSMain',
      '',
      'RWTexture2D<float4> Result;',
      '',
      '[numthreads(8,8,1)]',
      'void CSMain (uint3 id : SV_DispatchThreadID)',
      '{',
      '    $END$Result[id.xy] = float4(id.x & id.y, (id.x & 15) / 15.0, (id.y & 15) / 15.0, 0.0);',
      '}'
    ].join('\n')
  },
  {
    id: 'hlsl-include',
    category: 'Shaders & UI',
    roles: ['runtime'],
    label: 'HLSL Include (.hlsl)',
    detail: 'Header-guarded HLSL shader include file',
    extension: '.hlsl',
    defaultName: 'NewShaderInclude',
    rawTemplate: [
      '#ifndef $GUARD$_INCLUDED',
      '#define $GUARD$_INCLUDED',
      '',
      '$END$',
      '',
      '#endif // $GUARD$_INCLUDED'
    ].join('\n')
  },
  {
    id: 'uitoolkit-uxml',
    category: 'Shaders & UI',
    roles: ['runtime', 'editor'],
    label: 'UI Toolkit Document (.uxml)',
    detail: 'UIElements UXML visual tree document',
    extension: '.uxml',
    defaultName: 'NewUIDocument',
    rawTemplate: [
      '<ui:UXML xmlns:ui="UnityEngine.UIElements" xmlns:uie="UnityEditor.UIElements" editor-extension-mode="False">',
      '    <ui:VisualElement name="root">',
      '        $END$<ui:Label text="$CLASS$" />',
      '    </ui:VisualElement>',
      '</ui:UXML>'
    ].join('\n')
  },
  {
    id: 'uitoolkit-uss',
    category: 'Shaders & UI',
    roles: ['runtime', 'editor'],
    label: 'UI Toolkit Stylesheet (.uss)',
    detail: 'UIElements USS stylesheet',
    extension: '.uss',
    defaultName: 'NewStylesheet',
    rawTemplate: [
      '#root {',
      '    flex-grow: 1;',
      '    $END$',
      '}'
    ].join('\n')
  }
];

function getTemplateById(id) {
  return SCRIPT_TEMPLATES.find((t) => t.id === id) || null;
}

/**
 * Return templates ordered with context-matching templates first (e.g. Editor templates at top inside Editor/ folders,
 * Test fixtures at top inside Tests/ folders).
 */
function getTemplatesForRole(role = 'runtime') {
  const matching = [];
  const rest = [];
  for (const tmpl of SCRIPT_TEMPLATES) {
    if (Array.isArray(tmpl.roles) && tmpl.roles.includes(role)) {
      matching.push(tmpl);
    } else {
      rest.push(tmpl);
    }
  }
  return [...matching, ...rest];
}

function loadCustomOverrideText(projectRoot, templateId) {
  if (!projectRoot) return null;
  const customPath = path.join(projectRoot, '.monocle', 'templates', `${templateId}.txt`);
  try {
    if (fs.existsSync(customPath)) {
      return fs.readFileSync(customPath, 'utf8');
    }
  } catch {
    // Fall back to built-in template
  }
  return null;
}

function substituteVariables(rawText, vars) {
  return rawText
    .replace(/\$HEADER\$/g, vars.header || '')
    .replace(/\$NAMESPACE\$/g, vars.namespace || '')
    .replace(/\$CLASS\$/g, vars.className || '')
    .replace(/\$TARGET_TYPE\$/g, vars.targetType || 'MonoBehaviour')
    .replace(/\$MENU_PATH\$/g, vars.menuPath || vars.className || 'NewItem')
    .replace(/\$GUARD\$/g, vars.includeGuard || 'SHADER_INCLUDE');
}

/**
 * Render a template into `{ content, cursorOffset, cursorLine, cursorChar }`, stripping the `$END$` marker
 * while recording the exact landing coordinates for the editor cursor.
 *
 * @param {string} templateId
 * @param {{
 *   className: string,
 *   namespace?: string,
 *   targetType?: string,
 *   menuPath?: string,
 *   header?: string,
 *   projectRoot?: string
 * }} options
 */
function renderScriptTemplate(templateId, options) {
  const tmpl = getTemplateById(templateId);
  if (!tmpl) {
    throw new Error(`Unknown Monocle template '${templateId}'.`);
  }

  const className = String(options.className || tmpl.defaultName).trim();
  const namespace = String(options.namespace || '').trim();
  const menuPrefix = namespace ? namespace.split('.')[0] : 'Game';
  const menuPath = options.menuPath || `${menuPrefix}/${className}`;
  const includeGuard = className
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .toUpperCase();

  const vars = {
    header: options.header ? `${String(options.header).trim()}\n\n` : '',
    namespace,
    className,
    targetType: options.targetType || className.replace(/(Editor|Drawer)$/, '') || 'MonoBehaviour',
    menuPath,
    includeGuard
  };

  let rawWithMarker;
  const customRaw = loadCustomOverrideText(options.projectRoot, templateId);

  if (customRaw !== null) {
    rawWithMarker = substituteVariables(customRaw, vars);
  } else if (tmpl.rawTemplate) {
    rawWithMarker = vars.header + substituteVariables(tmpl.rawTemplate, vars) + '\n';
  } else {
    const lines = [];
    if (vars.header) {
      lines.push(vars.header.trimEnd(), '');
    }
    if (Array.isArray(tmpl.usings) && tmpl.usings.length > 0) {
      for (const u of tmpl.usings) {
        lines.push(`using ${u};`);
      }
      lines.push('');
    }

    const renderedBodyLines = tmpl.typeBlock.map((line) => substituteVariables(line, vars));
    if (namespace) {
      lines.push(`namespace ${namespace}`);
      lines.push('{');
      for (const bLine of renderedBodyLines) {
        lines.push(bLine.length > 0 ? `    ${bLine}` : '');
      }
      lines.push('}');
    } else {
      lines.push(...renderedBodyLines);
    }
    rawWithMarker = lines.join('\n') + '\n';
  }

  const markerIdx = rawWithMarker.indexOf('$END$');
  let content = rawWithMarker;
  let cursorOffset = content.length;
  let cursorLine = 0;
  let cursorChar = 0;

  if (markerIdx >= 0) {
    content =
      rawWithMarker.slice(0, markerIdx) + rawWithMarker.slice(markerIdx + '$END$'.length);
    cursorOffset = markerIdx;
    const before = content.slice(0, markerIdx);
    const splitLines = before.split('\n');
    cursorLine = splitLines.length - 1;
    cursorChar = splitLines[splitLines.length - 1].length;
  }

  return {
    template: tmpl,
    content,
    cursorOffset,
    cursorLine,
    cursorChar
  };
}

module.exports = {
  SCRIPT_TEMPLATES,
  getTemplateById,
  getTemplatesForRole,
  renderScriptTemplate
};
