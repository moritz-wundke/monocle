/**
 * Fast, zero-dependency structural scanner for Unity C# scripts.
 * Extracts:
 *  - `usings` + `usingInsertLine`
 *  - `classes` / `structs` with base types, Unity role (`MonoBehaviour`, `ScriptableObject`, `Editor`, etc.),
 *    brace ranges, serialized fields (`[SerializeField]` / `public`), `[FormerlySerializedAs]`, and methods.
 */

const USING_REGEX = /^\s*using\s+(?:static\s+)?([A-Za-z_][A-Za-z0-9_.]*)\s*;/;
const FILE_SCOPED_NS_REGEX = /^\s*namespace\s+([A-Za-z_][A-Za-z0-9_.]*)\s*;/;
const BLOCK_NS_REGEX = /^\s*namespace\s+([A-Za-z_][A-Za-z0-9_.]*)\b/;
const TYPE_DECL_REGEX =
  /^(\s*)(?:(?:public|internal|private|protected|sealed|abstract|static|partial|new)\s+)*(class|struct)\s+([A-Za-z_][A-Za-z0-9_]*)(?:<[^>]+>)?(?:\s*:\s*([^{/\r\n]+))?/;

const FORMERLY_SERIALIZED_REGEX = /FormerlySerializedAs(?:Attribute)?\s*\(\s*"([^"]+)"\s*\)/g;
const ATTR_NAME_REGEX = /\[\s*([A-Za-z_][A-Za-z0-9_.]*)/g;

const METHOD_SIGNATURE_REGEX =
  /^(\s*)(?:(public|private|protected|internal)\s+)?(?:(static|virtual|override|abstract|sealed|async|extern|new)\s+)*([A-Za-z_][A-Za-z0-9_<>,.\[\]?]*)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)/;

const FIELD_DECL_REGEX =
  /^(\s*)(?:(public|private|protected|internal)\s+)?(?:(static|const|readonly|volatile|new)\s+)*([A-Za-z_][A-Za-z0-9_<>,.\[\]?]*)\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:=\s*[^;]+)?;\s*$/;

const CSHARP_CONTROL_KEYWORDS = new Set([
  'if', 'for', 'foreach', 'while', 'switch', 'catch', 'using', 'lock', 'return', 'throw', 'new'
]);

function classifyUnityRole(kind, baseTypes, attributes) {
  const simpleBases = baseTypes.map((b) => b.split('.').pop().replace(/<.*>$/, '').trim());
  for (const b of simpleBases) {
    if (b === 'MonoBehaviour' || b === 'NetworkBehaviour') return 'MonoBehaviour';
    if (b === 'ScriptableObject') return 'ScriptableObject';
    if (b === 'StateMachineBehaviour') return 'StateMachineBehaviour';
    if (b === 'EditorWindow' || b === 'ScriptableWizard') return 'EditorWindow';
    if (b === 'Editor') return 'Editor';
    if (b === 'AssetPostprocessor') return 'AssetPostprocessor';
    if (b === 'PropertyDrawer' || b === 'DecoratorDrawer') return 'PropertyDrawer';
    if (b === 'ScriptedImporter') return 'ScriptedImporter';
  }
  const hasSerializable = attributes.some((a) => {
    const s = a.split('.').pop();
    return s === 'Serializable' || s === 'SerializableAttribute';
  });
  if (hasSerializable) return 'Serializable';
  if (kind === 'struct') return 'Struct';
  return null;
}

function isSerializableHostRole(role) {
  return (
    role === 'MonoBehaviour' ||
    role === 'ScriptableObject' ||
    role === 'StateMachineBehaviour' ||
    role === 'Serializable'
  );
}

/**
 * Strip comments and string literal contents from a single line while preserving exact character column indices!
 */
function maskLineCommentsAndStrings(line, state) {
  let out = '';
  let i = 0;
  const len = line.length;

  while (i < len) {
    const ch = line[i];
    const next = i + 1 < len ? line[i + 1] : '';

    if (state.inBlockComment) {
      if (ch === '*' && next === '/') {
        state.inBlockComment = false;
        out += '  ';
        i += 2;
      } else {
        out += ' ';
        i++;
      }
      continue;
    }

    if (ch === '/' && next === '/') {
      out += ' '.repeat(len - i);
      break;
    }
    if (ch === '/' && next === '*') {
      state.inBlockComment = true;
      out += '  ';
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      out += quote;
      i++;
      while (i < len) {
        if (line[i] === '\\' && i + 1 < len) {
          out += '  ';
          i += 2;
          continue;
        }
        if (line[i] === quote) {
          out += quote;
          i++;
          break;
        }
        out += '_';
        i++;
      }
      continue;
    }

    out += ch;
    i++;
  }

  return out;
}

function extractAttributesFromLines(rawLines) {
  const names = [];
  const formerlyNames = [];
  const joined = rawLines.join('\n');

  ATTR_NAME_REGEX.lastIndex = 0;
  let m;
  while ((m = ATTR_NAME_REGEX.exec(joined)) !== null) {
    names.push(m[1]);
  }

  FORMERLY_SERIALIZED_REGEX.lastIndex = 0;
  while ((m = FORMERLY_SERIALIZED_REGEX.exec(joined)) !== null) {
    formerlyNames.push(m[1]);
  }

  return { names, formerlyNames };
}

/**
 * Parse a C# document into Unity-aware type, field, and method metadata with exact 0-based line/column spans.
 * @param {string} text
 */
function parseCSharpUnityDocument(text) {
  const rawLines = String(text || '').split(/\r?\n/);
  const maskState = { inBlockComment: false };
  const maskedLines = rawLines.map((l) => maskLineCommentsAndStrings(l, maskState));

  const usings = [];
  let lastUsingLine = -1;
  let currentNamespace = '';
  let pendingNamespaceName = null;
  let namespaceBraceDepth = -1;

  const classes = [];
  /** @type {Array<any>} */
  const openTypeStack = [];

  let braceDepth = 0;
  let pendingAttrStartLine = -1;
  let pendingAttrRawLines = [];
  let pendingTypeDecl = null;

  const resetPendingAttrs = () => {
    pendingAttrStartLine = -1;
    pendingAttrRawLines = [];
  };

  for (let lineIdx = 0; lineIdx < maskedLines.length; lineIdx++) {
    const rawLine = rawLines[lineIdx];
    let masked = maskedLines[lineIdx];
    let trimmed = masked.trim();
    const trueLeadingIndent = (/^(\s*)/.exec(rawLine) || ['', ''])[1];

    // 1. Top-level usings & namespace
    const uMatch = USING_REGEX.exec(masked);
    if (uMatch && braceDepth === 0) {
      usings.push(uMatch[1]);
      lastUsingLine = lineIdx;
    }

    const fsNs = FILE_SCOPED_NS_REGEX.exec(masked);
    if (fsNs) {
      currentNamespace = fsNs[1];
    } else {
      const blkNs = BLOCK_NS_REGEX.exec(masked);
      if (blkNs && !masked.includes(';')) {
        pendingNamespaceName = blkNs[1];
      }
    }

    // 2. Attribute lines — supports BOTH standalone `[SerializeField]` lines AND inline `[SerializeField] private int x;`!
    if (trimmed.startsWith('[') && !trimmed.startsWith('[assembly:')) {
      const leadingAttrsMatch = /^(\s*(?:\[[^\]]*\]\s*)+)(.*)$/.exec(masked);
      if (leadingAttrsMatch) {
        if (pendingAttrStartLine < 0) pendingAttrStartLine = lineIdx;
        const attrLen = leadingAttrsMatch[1].length;
        pendingAttrRawLines.push(rawLine.slice(0, attrLen));
        const remainder = leadingAttrsMatch[2];
        if (!remainder.trim()) {
          continue;
        }
        // Mask out the leading `[...]` prefix with spaces so exact column indices & brace positions are preserved!
        masked = ' '.repeat(attrLen) + remainder;
        trimmed = remainder.trim();
      } else if (trimmed.endsWith(']')) {
        if (pendingAttrStartLine < 0) pendingAttrStartLine = lineIdx;
        pendingAttrRawLines.push(rawLine);
        continue;
      }
    }

    // 3. Class / Struct declaration
    const typeMatch = TYPE_DECL_REGEX.exec(masked);
    if (typeMatch) {
      const indent = trueLeadingIndent;
      const kind = typeMatch[2];
      const name = typeMatch[3];
      const basesRaw = typeMatch[4] || '';
      const baseTypes = basesRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      const { names: attrNames } = extractAttributesFromLines(pendingAttrRawLines);
      const fullName = currentNamespace ? `${currentNamespace}.${name}` : name;
      const nameStartChar = rawLine.indexOf(name, indent.length);

      const typeEntry = {
        kind,
        name,
        fullName,
        namespace: currentNamespace,
        baseTypes,
        attributes: attrNames,
        unityRole: classifyUnityRole(kind, baseTypes, attrNames),
        declLine: lineIdx,
        attrStartLine: pendingAttrStartLine >= 0 ? pendingAttrStartLine : lineIdx,
        openBraceLine: -1,
        closeBraceLine: -1,
        memberBraceDepth: -1,
        indent,
        memberIndent: `${indent}    `,
        nameStartChar: nameStartChar >= 0 ? nameStartChar : indent.length,
        nameEndChar: (nameStartChar >= 0 ? nameStartChar : indent.length) + name.length,
        fields: [],
        methods: []
      };

      classes.push(typeEntry);
      pendingTypeDecl = typeEntry;
      resetPendingAttrs();
    } else {
      // 4. Member fields & methods inside the innermost open class/struct
      const activeType =
        openTypeStack.length > 0 ? openTypeStack[openTypeStack.length - 1] : null;

      if (activeType && braceDepth === activeType.memberBraceDepth && trimmed) {
        // Check Method signature first
        const mMatch = METHOD_SIGNATURE_REGEX.exec(masked);
        if (
          mMatch &&
          !CSHARP_CONTROL_KEYWORDS.has(mMatch[5]) &&
          mMatch[4] !== 'return' &&
          mMatch[4] !== 'new'
        ) {
          const indent = trueLeadingIndent || activeType.memberIndent;
          const visibility = mMatch[2] || 'private';
          const modifier = mMatch[3] || '';
          const returnType = mMatch[4];
          const methodName = mMatch[5];
          const { names: attrNames } = extractAttributesFromLines(pendingAttrRawLines);
          const nameCol = rawLine.indexOf(`${methodName}(`, indent.length);
          const resolvedCol =
            nameCol >= 0 ? nameCol : Math.max(0, rawLine.indexOf(methodName, indent.length));

          activeType.methods.push({
            name: methodName,
            returnType,
            visibility,
            isStatic: /\bstatic\b/.test(masked.slice(0, masked.indexOf('('))),
            isOverride: modifier === 'override' || /\boverride\b/.test(masked.slice(0, masked.indexOf('('))),
            attributes: attrNames,
            declLine: lineIdx,
            indent,
            nameStartChar: resolvedCol,
            nameEndChar: resolvedCol + methodName.length
          });
          resetPendingAttrs();
        } else if (!masked.includes('(') && !masked.includes('=>') && !/\bevent\b/.test(masked)) {
          // Check Field declaration
          const fMatch = FIELD_DECL_REGEX.exec(masked);
          if (
            fMatch &&
            !CSHARP_CONTROL_KEYWORDS.has(fMatch[4]) &&
            !CSHARP_CONTROL_KEYWORDS.has(fMatch[5]) &&
            fMatch[4] !== 'return'
          ) {
            const indent = trueLeadingIndent || activeType.memberIndent;
            const visibility = fMatch[2] || 'private';
            const preField = masked.slice(0, masked.indexOf(fMatch[5]));
            const isStatic = /\bstatic\b/.test(preField);
            const isConst = /\bconst\b/.test(preField);
            const isReadonly = /\breadonly\b/.test(preField);
            const fieldType = fMatch[4];
            const fieldName = fMatch[5];

            const { names: attrNames, formerlyNames } =
              extractAttributesFromLines(pendingAttrRawLines);

            const hasSerializeField = attrNames.some((a) => {
              const s = a.split('.').pop();
              return s === 'SerializeField' || s === 'SerializeReference';
            });
            const hasNonSerialized = attrNames.some((a) => {
              const s = a.split('.').pop();
              return s === 'NonSerialized' || s === 'NonSerializedAttribute';
            });

            const isUnitySerialized =
              isSerializableHostRole(activeType.unityRole) &&
              !isStatic &&
              !isConst &&
              !isReadonly &&
              (hasSerializeField || (visibility === 'public' && !hasNonSerialized));

            const searchFrom = indent.length + fieldType.length;
            let nameStartChar = rawLine.indexOf(fieldName, searchFrom);
            if (nameStartChar < 0) nameStartChar = rawLine.lastIndexOf(fieldName);

            activeType.fields.push({
              name: fieldName,
              type: fieldType,
              visibility,
              isStatic,
              isConst,
              isReadonly,
              attributes: attrNames,
              formerlySerializedAs: formerlyNames,
              hasSerializeField,
              hasNonSerialized,
              isUnitySerialized,
              declLine: lineIdx,
              attrInsertLine: pendingAttrStartLine >= 0 ? pendingAttrStartLine : lineIdx,
              indent,
              nameStartChar: Math.max(0, nameStartChar),
              nameEndChar: Math.max(0, nameStartChar) + fieldName.length
            });
            resetPendingAttrs();
          } else if (trimmed && !trimmed.startsWith('[')) {
            resetPendingAttrs();
          }
        } else if (trimmed && !trimmed.startsWith('[')) {
          resetPendingAttrs();
        }
      }
    }

    // 5. Advance brace depth character-by-character on the masked line
    for (let c = 0; c < masked.length; c++) {
      const ch = masked[c];
      if (ch === '{') {
        braceDepth++;
        if (pendingNamespaceName) {
          currentNamespace = pendingNamespaceName;
          namespaceBraceDepth = braceDepth;
          pendingNamespaceName = null;
        } else if (pendingTypeDecl) {
          pendingTypeDecl.openBraceLine = lineIdx;
          pendingTypeDecl.memberBraceDepth = braceDepth;
          openTypeStack.push(pendingTypeDecl);
          pendingTypeDecl = null;
        }
      } else if (ch === '}') {
        if (
          openTypeStack.length > 0 &&
          openTypeStack[openTypeStack.length - 1].memberBraceDepth === braceDepth
        ) {
          const closed = openTypeStack.pop();
          closed.closeBraceLine = lineIdx;
        }
        if (namespaceBraceDepth === braceDepth) {
          currentNamespace = '';
          namespaceBraceDepth = -1;
        }
        braceDepth = Math.max(0, braceDepth - 1);
      }
    }
  }

  return {
    usings,
    lastUsingLine,
    classes
  };
}

/**
 * Locate the innermost parsed class covering 0-based `lineNumber`.
 */
function findEnclosingClassAtLine(parsedDoc, lineNumber) {
  if (!parsedDoc || !Array.isArray(parsedDoc.classes)) return null;
  let best = null;
  for (const cls of parsedDoc.classes) {
    const start = cls.attrStartLine >= 0 ? cls.attrStartLine : cls.declLine;
    const end = cls.closeBraceLine >= 0 ? cls.closeBraceLine : cls.declLine + 1;
    if (lineNumber >= start && lineNumber <= end) {
      if (!best || cls.declLine >= best.declLine) {
        best = cls;
      }
    }
  }
  return best;
}

/**
 * Locate a Unity-serialized field covering 0-based `lineNumber` (either on the field declaration line or its attributes).
 */
function findSerializedFieldAtLine(parsedDoc, lineNumber) {
  const cls = findEnclosingClassAtLine(parsedDoc, lineNumber);
  if (!cls) return null;
  for (const field of cls.fields) {
    if (!field.isUnitySerialized) continue;
    if (lineNumber >= field.attrInsertLine && lineNumber <= field.declLine) {
      return { cls, field };
    }
  }
  return null;
}

/**
 * Pure text edit planner for adding `using UnityEngine.Serialization;` (if missing) and
 * `[FormerlySerializedAs("<oldFieldName>")]` above `field` (if not already present).
 */
function planFormerlySerializedAsEdits(text, parsedDoc, field, oldFieldName) {
  const eol = String(text || '').includes('\r\n') ? '\r\n' : '\n';
  const edits = [];

  if (!field.formerlySerializedAs.includes(oldFieldName)) {
    edits.push({
      line: field.declLine,
      char: 0,
      insertText: `${field.indent}[FormerlySerializedAs("${oldFieldName}")]${eol}`
    });
  }

  const hasSerializationUsing = (parsedDoc.usings || []).includes(
    'UnityEngine.Serialization'
  );
  if (!hasSerializationUsing) {
    if (parsedDoc.lastUsingLine >= 0) {
      edits.push({
        line: parsedDoc.lastUsingLine + 1,
        char: 0,
        insertText: `using UnityEngine.Serialization;${eol}`
      });
    } else {
      edits.push({
        line: 0,
        char: 0,
        insertText: `using UnityEngine.Serialization;${eol}${eol}`
      });
    }
  }

  return edits;
}

module.exports = {
  classifyUnityRole,
  isSerializableHostRole,
  parseCSharpUnityDocument,
  findEnclosingClassAtLine,
  findSerializedFieldAtLine,
  planFormerlySerializedAsEdits
};
