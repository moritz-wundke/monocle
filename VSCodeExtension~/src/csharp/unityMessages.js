const {
  parseCSharpUnityDocument,
  findEnclosingClassAtLine
} = require('./csharpAnalyzer');

/**
 * Official Unity Engine & Editor event function catalog grouped by Unity base class role.
 */
const UNITY_MESSAGES_BY_ROLE = {
  MonoBehaviour: [
    { name: 'Awake', signature: 'private void Awake()', summary: 'Called when the script instance is being loaded.' },
    { name: 'OnEnable', signature: 'private void OnEnable()', summary: 'Called when the object becomes enabled and active.' },
    { name: 'Start', signature: 'private void Start()', summary: 'Called on the frame when a script is enabled just before any Update methods.' },
    { name: 'Update', signature: 'private void Update()', summary: 'Called every frame, if the MonoBehaviour is enabled.' },
    { name: 'FixedUpdate', signature: 'private void FixedUpdate()', summary: 'Frame-rate independent physics update.' },
    { name: 'LateUpdate', signature: 'private void LateUpdate()', summary: 'Called every frame after all Update functions have been called.' },
    { name: 'OnDisable', signature: 'private void OnDisable()', summary: 'Called when the behaviour becomes disabled.' },
    { name: 'OnDestroy', signature: 'private void OnDestroy()', summary: 'Called when the MonoBehaviour will be destroyed.' },
    { name: 'OnValidate', signature: 'private void OnValidate()', summary: 'Editor-only: called when the script is loaded or a value is changed in the Inspector.' },
    { name: 'Reset', signature: 'private void Reset()', summary: 'Editor-only: reset component properties to default values.' },
    { name: 'OnTriggerEnter', signature: 'private void OnTriggerEnter(Collider other)', summary: '3D physics: called when a GameObject collides with another trigger Collider.' },
    { name: 'OnTriggerStay', signature: 'private void OnTriggerStay(Collider other)', summary: '3D physics: called almost all frames for every Collider touching the trigger.' },
    { name: 'OnTriggerExit', signature: 'private void OnTriggerExit(Collider other)', summary: '3D physics: called when the Collider other has stopped touching the trigger.' },
    { name: 'OnCollisionEnter', signature: 'private void OnCollisionEnter(Collision collision)', summary: '3D physics: called when this collider/rigidbody has begun touching another.' },
    { name: 'OnCollisionExit', signature: 'private void OnCollisionExit(Collision collision)', summary: '3D physics: called when this collider/rigidbody has stopped touching another.' },
    { name: 'OnTriggerEnter2D', signature: 'private void OnTriggerEnter2D(Collider2D other)', summary: '2D physics: sent when another object enters a trigger collider attached to this object.' },
    { name: 'OnTriggerExit2D', signature: 'private void OnTriggerExit2D(Collider2D other)', summary: '2D physics: sent when another object leaves a trigger collider attached to this object.' },
    { name: 'OnCollisionEnter2D', signature: 'private void OnCollisionEnter2D(Collision2D collision)', summary: '2D physics: sent when an incoming collider makes contact with this object\'s collider.' },
    { name: 'OnCollisionExit2D', signature: 'private void OnCollisionExit2D(Collision2D collision)', summary: '2D physics: sent when a collider on another object stops touching this object\'s collider.' },
    { name: 'OnDrawGizmos', signature: 'private void OnDrawGizmos()', summary: 'Implement OnDrawGizmos if you want to draw gizmos that are also pickable and always drawn.' },
    { name: 'OnDrawGizmosSelected', signature: 'private void OnDrawGizmosSelected()', summary: 'Implement OnDrawGizmosSelected to draw gizmos only if the object is selected.' },
    { name: 'OnApplicationPause', signature: 'private void OnApplicationPause(bool pauseStatus)', summary: 'Sent to all GameObjects when the application pauses or resumes.' },
    { name: 'OnApplicationFocus', signature: 'private void OnApplicationFocus(bool hasFocus)', summary: 'Sent to all GameObjects when the player gets or loses focus.' },
    { name: 'OnApplicationQuit', signature: 'private void OnApplicationQuit()', summary: 'Sent to all GameObjects before the application quits.' },
    { name: 'OnBecameVisible', signature: 'private void OnBecameVisible()', summary: 'Called when the renderer became visible by any camera.' },
    { name: 'OnBecameInvisible', signature: 'private void OnBecameInvisible()', summary: 'Called when the renderer is no longer visible by any camera.' },
    { name: 'OnAnimatorMove', signature: 'private void OnAnimatorMove()', summary: 'Callback for processing animation movements for modifying root motion.' },
    { name: 'OnAnimatorIK', signature: 'private void OnAnimatorIK(int layerIndex)', summary: 'Callback for setting up animation IK (inverse kinematics).' }
  ],

  ScriptableObject: [
    { name: 'Awake', signature: 'private void Awake()', summary: 'Called when the ScriptableObject script is started.' },
    { name: 'OnEnable', signature: 'private void OnEnable()', summary: 'Called when the ScriptableObject is loaded or created.' },
    { name: 'OnDisable', signature: 'private void OnDisable()', summary: 'Called when the ScriptableObject goes out of scope.' },
    { name: 'OnDestroy', signature: 'private void OnDestroy()', summary: 'Called when the ScriptableObject will be destroyed.' },
    { name: 'OnValidate', signature: 'private void OnValidate()', summary: 'Editor-only: called when the asset is loaded or modified in the Inspector.' },
    { name: 'Reset', signature: 'private void Reset()', summary: 'Editor-only: reset properties to default values.' }
  ],

  StateMachineBehaviour: [
    { name: 'OnStateEnter', signature: 'public override void OnStateEnter(Animator animator, AnimatorStateInfo stateInfo, int layerIndex)', summary: 'Called on the first Update frame when a state machine evaluate this state.' },
    { name: 'OnStateUpdate', signature: 'public override void OnStateUpdate(Animator animator, AnimatorStateInfo stateInfo, int layerIndex)', summary: 'Called on each Update frame except for the first and last frame.' },
    { name: 'OnStateExit', signature: 'public override void OnStateExit(Animator animator, AnimatorStateInfo stateInfo, int layerIndex)', summary: 'Called on the last Update frame when a state machine evaluate this state.' },
    { name: 'OnStateMove', signature: 'public override void OnStateMove(Animator animator, AnimatorStateInfo stateInfo, int layerIndex)', summary: 'Called right after MonoBehaviour.OnAnimatorMove.' },
    { name: 'OnStateIK', signature: 'public override void OnStateIK(Animator animator, AnimatorStateInfo stateInfo, int layerIndex)', summary: 'Called right after MonoBehaviour.OnAnimatorIK.' }
  ],

  Editor: [
    { name: 'OnEnable', signature: 'private void OnEnable()', summary: 'Called when the Inspector editor is enabled (bind SerializedProperties here).' },
    { name: 'OnDisable', signature: 'private void OnDisable()', summary: 'Called when the Inspector editor is disabled.' },
    { name: 'OnInspectorGUI', signature: 'public override void OnInspectorGUI()', summary: 'Implement this function to make a custom IMGUI Inspector.' },
    { name: 'CreateInspectorGUI', signature: 'public override UnityEngine.UIElements.VisualElement CreateInspectorGUI()', summary: 'Implement this method to make a custom UI Toolkit Inspector.' },
    { name: 'OnSceneGUI', signature: 'private void OnSceneGUI()', summary: 'Enables the Editor to handle an event in the Scene view.' },
    { name: 'HasPreviewGUI', signature: 'public override bool HasPreviewGUI()', summary: 'Override to display a custom preview area in the Inspector.' }
  ],

  EditorWindow: [
    { name: 'CreateGUI', signature: 'public void CreateGUI()', summary: 'Called when the EditorWindow\'s rootVisualElement is ready to be populated (UI Toolkit).' },
    { name: 'OnEnable', signature: 'private void OnEnable()', summary: 'Called when the window is loaded.' },
    { name: 'OnDisable', signature: 'private void OnDisable()', summary: 'Called when the window is closed or reloaded.' },
    { name: 'OnGUI', signature: 'private void OnGUI()', summary: 'Implement your own IMGUI editor controls here.' },
    { name: 'Update', signature: 'private void Update()', summary: 'Called multiple times per second on all visible windows.' },
    { name: 'OnInspectorUpdate', signature: 'private void OnInspectorUpdate()', summary: 'Called at 10 frames per second to give the inspector a chance to update.' },
    { name: 'OnSelectionChange', signature: 'private void OnSelectionChange()', summary: 'Called whenever the selection has changed.' },
    { name: 'OnFocus', signature: 'private void OnFocus()', summary: 'Called when the window gets keyboard focus.' },
    { name: 'OnLostFocus', signature: 'private void OnLostFocus()', summary: 'Called when the window loses keyboard focus.' },
    { name: 'OnDestroy', signature: 'private void OnDestroy()', summary: 'Called as the EditorWindow is closed.' }
  ],

  AssetPostprocessor: [
    { name: 'OnPreprocessTexture', signature: 'private void OnPreprocessTexture()', summary: 'Called just before the texture importer runs.' },
    { name: 'OnPostprocessTexture', signature: 'private void OnPostprocessTexture(UnityEngine.Texture2D texture)', summary: 'Called after a texture has completed importing.' },
    { name: 'OnPreprocessModel', signature: 'private void OnPreprocessModel()', summary: 'Called before a 3D model (.fbx/.obj) is imported.' },
    { name: 'OnPostprocessModel', signature: 'private void OnPostprocessModel(UnityEngine.GameObject root)', summary: 'Called after a 3D model has finished importing.' },
    { name: 'OnPreprocessAudio', signature: 'private void OnPreprocessAudio()', summary: 'Called before an audio clip is imported.' },
    {
      name: 'OnPostprocessAllAssets',
      signature: 'private static void OnPostprocessAllAssets(string[] importedAssets, string[] deletedAssets, string[] movedAssets, string[] movedFromAssetPaths)',
      summary: 'Called after any number of assets have finished importing, moving, or deleting.'
    }
  ]
};

/** @type {Map<string, Set<string>>} */
const KNOWN_EVENT_SETS = new Map();
for (const [role, list] of Object.entries(UNITY_MESSAGES_BY_ROLE)) {
  KNOWN_EVENT_SETS.set(role, new Set(list.map((m) => m.name)));
}

function getUnityMessagesForRole(unityRole) {
  return UNITY_MESSAGES_BY_ROLE[unityRole] || [];
}

function isKnownUnityEventMethod(unityRole, methodName) {
  if (!unityRole || !methodName) return false;
  const set = KNOWN_EVENT_SETS.get(unityRole);
  return Boolean(set && set.has(methodName));
}

/**
 * Pure formatter generating C# method stub block for selected Unity event definitions.
 */
function formatUnityMessageStubs(selectedMessages, memberIndent = '        ', includeXmlDoc = false, eol = '\n') {
  if (!Array.isArray(selectedMessages) || selectedMessages.length === 0) {
    return { text: '', firstBodyLineOffset: 0, bodyColumn: memberIndent.length + 4 };
  }

  const blocks = [];
  let firstBodyLineOffset = -1;
  let lineCounter = 1; // leading blank line

  for (const msg of selectedMessages) {
    const lines = [];
    if (includeXmlDoc && msg.summary) {
      lines.push(`${memberIndent}/// <summary>${msg.summary}</summary>`);
    }
    lines.push(`${memberIndent}${msg.signature}`);
    lines.push(`${memberIndent}{`);
    if (firstBodyLineOffset < 0) {
      firstBodyLineOffset = lineCounter + lines.length;
    }
    if (msg.signature.includes('bool ')) {
      lines.push(`${memberIndent}    return false;`);
    } else if (msg.signature.includes('VisualElement ')) {
      lines.push(`${memberIndent}    return new UnityEngine.UIElements.VisualElement();`);
    } else {
      lines.push(`${memberIndent}    `);
    }
    lines.push(`${memberIndent}}`);
    blocks.push(lines.join(eol));
    lineCounter += lines.length + 1;
  }

  return {
    text: `${eol}${blocks.join(`${eol}${eol}`)}${eol}`,
    firstBodyLineOffset: Math.max(1, firstBodyLineOffset),
    bodyColumn: memberIndent.length + 4
  };
}

/**
 * Interactive VS Code command `monocle.generateUnityEventFunctions`:
 * Multi-select QuickPick of unimplemented Unity event functions for the enclosing Unity class.
 */
async function generateUnityEventFunctionsInteractive(vscode, uriArg, lineArg) {
  let editor = vscode.window.activeTextEditor;
  if (uriArg instanceof vscode.Uri) {
    const doc = await vscode.workspace.openTextDocument(uriArg);
    editor = await vscode.window.showTextDocument(doc);
  }
  if (!editor || !editor.document) {
    vscode.window.showWarningMessage('Monocle: Open a Unity C# script first.');
    return;
  }

  const doc = editor.document;
  const text = doc.getText();
  const parsed = parseCSharpUnityDocument(text);
  const targetLine = typeof lineArg === 'number' ? lineArg : editor.selection.active.line;
  const cls =
    findEnclosingClassAtLine(parsed, targetLine) ||
    parsed.classes.find((c) => Boolean(UNITY_MESSAGES_BY_ROLE[c.unityRole]));

  if (!cls || !UNITY_MESSAGES_BY_ROLE[cls.unityRole]) {
    vscode.window.showWarningMessage(
      'Monocle: Place the cursor inside a Unity class (MonoBehaviour, ScriptableObject, Editor, EditorWindow, StateMachineBehaviour, or AssetPostprocessor).'
    );
    return;
  }

  if (cls.closeBraceLine < 0) {
    vscode.window.showWarningMessage(`Monocle: Could not locate closing brace of '${cls.name}'.`);
    return;
  }

  const declaredMethods = new Set(cls.methods.map((m) => m.name));
  const available = getUnityMessagesForRole(cls.unityRole).filter(
    (m) => !declaredMethods.has(m.name)
  );

  if (available.length === 0) {
    vscode.window.showInformationMessage(
      `Monocle: All standard ${cls.unityRole} event functions are already implemented in '${cls.name}'.`
    );
    return;
  }

  const items = available.map((m) => ({
    label: `$(symbol-method) ${m.name}`,
    description: m.signature,
    detail: m.summary,
    msg: m
  }));

  const picked = await vscode.window.showQuickPick(items, {
    title: `Generate Unity Event Functions in '${cls.name}' (${cls.unityRole})`,
    placeHolder: 'Select one or more Unity event functions to insert',
    canPickMany: true,
    matchOnDescription: true,
    matchOnDetail: true
  });

  if (!picked || picked.length === 0) return;

  const includeXmlDoc = vscode.workspace
    .getConfiguration('monocle')
    .get('csharp.includeEventXmlDocs', false);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const formatted = formatUnityMessageStubs(
    picked.map((p) => p.msg),
    cls.memberIndent,
    includeXmlDoc,
    eol
  );

  const insertPos = new vscode.Position(cls.closeBraceLine, 0);
  const wsEdit = new vscode.WorkspaceEdit();
  wsEdit.insert(doc.uri, insertPos, formatted.text);
  const ok = await vscode.workspace.applyEdit(wsEdit);

  if (ok) {
    const landLine = Math.min(
      doc.lineCount - 1,
      cls.closeBraceLine + formatted.firstBodyLineOffset
    );
    const landPos = new vscode.Position(landLine, formatted.bodyColumn);
    editor.selection = new vscode.Selection(landPos, landPos);
    editor.revealRange(
      new vscode.Range(landPos, landPos),
      vscode.TextEditorRevealType.InCenterIfOutsideViewport
    );
  }
}

module.exports = {
  UNITY_MESSAGES_BY_ROLE,
  getUnityMessagesForRole,
  isKnownUnityEventMethod,
  formatUnityMessageStubs,
  generateUnityEventFunctionsInteractive
};
