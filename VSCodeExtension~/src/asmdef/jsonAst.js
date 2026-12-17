/**
 * Fault-tolerant JSON / JSONC tokenizer & AST parser with exact line/character spans.
 * Pure Node/JS (no vscode import) so it can be unit-tested directly.
 */

function parseJsonAst(text) {
  const src = String(text || '');
  const len = src.length;
  let pos = 0;
  let line = 0;
  let col = 0;
  const errors = [];

  function snapshotPos() {
    return { offset: pos, line, char: col };
  }

  function advance(count = 1) {
    for (let k = 0; k < count && pos < len; k++) {
      const ch = src[pos++];
      if (ch === '\n') {
        line++;
        col = 0;
      } else if (ch === '\r') {
        if (pos < len && src[pos] === '\n') {
          pos++;
        }
        line++;
        col = 0;
      } else {
        col++;
      }
    }
  }

  function skipWhitespaceAndComments() {
    while (pos < len) {
      const ch = src[pos];
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
        advance(1);
        continue;
      }
      if (ch === '/' && pos + 1 < len) {
        const next = src[pos + 1];
        if (next === '/') {
          advance(2);
          while (pos < len && src[pos] !== '\n' && src[pos] !== '\r') {
            advance(1);
          }
          continue;
        }
        if (next === '*') {
          advance(2);
          while (pos < len && !(src[pos] === '*' && pos + 1 < len && src[pos + 1] === '/')) {
            advance(1);
          }
          if (pos < len) advance(2);
          continue;
        }
      }
      break;
    }
  }

  function makeRange(start, end) {
    return {
      startOffset: start.offset,
      endOffset: end.offset,
      startLine: start.line,
      startChar: start.char,
      endLine: end.line,
      endChar: end.char
    };
  }

  function parseString() {
    const start = snapshotPos();
    advance(1); // opening quote
    let value = '';
    while (pos < len) {
      const ch = src[pos];
      if (ch === '"') {
        advance(1);
        return {
          type: 'string',
          value,
          ...makeRange(start, snapshotPos())
        };
      }
      if (ch === '\n' || ch === '\r') {
        errors.push({ message: 'Unterminated string literal', ...snapshotPos() });
        break;
      }
      if (ch === '\\') {
        advance(1);
        if (pos >= len) break;
        const esc = src[pos];
        advance(1);
        switch (esc) {
          case '"':
          case '\\':
          case '/':
            value += esc;
            break;
          case 'b':
            value += '\b';
            break;
          case 'f':
            value += '\f';
            break;
          case 'n':
            value += '\n';
            break;
          case 'r':
            value += '\r';
            break;
          case 't':
            value += '\t';
            break;
          case 'u': {
            const hex = src.slice(pos, pos + 4);
            if (/^[0-9a-fA-F]{4}$/.test(hex)) {
              value += String.fromCharCode(parseInt(hex, 16));
              advance(4);
            }
            break;
          }
          default:
            value += esc;
            break;
        }
      } else {
        value += ch;
        advance(1);
      }
    }
    return {
      type: 'string',
      value,
      ...makeRange(start, snapshotPos())
    };
  }

  function parseLiteralOrNumber() {
    const start = snapshotPos();
    while (
      pos < len &&
      !/[\s,\]:{}]/.test(src[pos]) &&
      !(src[pos] === '/' && (src[pos + 1] === '/' || src[pos + 1] === '*'))
    ) {
      advance(1);
    }
    const raw = src.slice(start.offset, pos);
    const end = snapshotPos();
    if (raw === 'true') return { type: 'boolean', value: true, raw, ...makeRange(start, end) };
    if (raw === 'false') return { type: 'boolean', value: false, raw, ...makeRange(start, end) };
    if (raw === 'null') return { type: 'null', value: null, raw, ...makeRange(start, end) };
    const num = Number(raw);
    if (raw.length > 0 && !Number.isNaN(num)) {
      return { type: 'number', value: num, raw, ...makeRange(start, end) };
    }
    errors.push({ message: `Unexpected token '${raw}'`, ...start });
    return { type: 'unknown', value: raw, raw, ...makeRange(start, end) };
  }

  function parseArray() {
    const start = snapshotPos();
    advance(1); // '['
    const elements = [];
    while (pos < len) {
      skipWhitespaceAndComments();
      if (pos >= len) break;
      if (src[pos] === ']') {
        advance(1);
        return {
          type: 'array',
          elements,
          ...makeRange(start, snapshotPos())
        };
      }
      if (src[pos] === ',') {
        advance(1);
        continue;
      }
      const el = parseValue();
      if (!el) break;
      elements.push(el);
      skipWhitespaceAndComments();
      if (pos < len && src[pos] === ',') {
        advance(1);
      }
    }
    return {
      type: 'array',
      elements,
      ...makeRange(start, snapshotPos())
    };
  }

  function parseObject() {
    const start = snapshotPos();
    advance(1); // '{'
    const properties = [];
    while (pos < len) {
      skipWhitespaceAndComments();
      if (pos >= len) break;
      if (src[pos] === '}') {
        advance(1);
        return {
          type: 'object',
          properties,
          ...makeRange(start, snapshotPos())
        };
      }
      if (src[pos] === ',') {
        advance(1);
        continue;
      }
      if (src[pos] !== '"') {
        // Recover by skipping unexpected char
        errors.push({ message: `Expected property name, found '${src[pos]}'`, ...snapshotPos() });
        advance(1);
        continue;
      }
      const keyNode = parseString();
      skipWhitespaceAndComments();
      if (pos < len && src[pos] === ':') {
        advance(1);
      } else {
        errors.push({ message: `Expected ':' after property '${keyNode.value}'`, ...snapshotPos() });
      }
      skipWhitespaceAndComments();
      const valueNode = parseValue();
      const propEnd = valueNode
        ? { offset: valueNode.endOffset, line: valueNode.endLine, char: valueNode.endChar }
        : snapshotPos();
      properties.push({
        type: 'property',
        key: keyNode.value,
        keyNode,
        valueNode,
        ...makeRange(
          { offset: keyNode.startOffset, line: keyNode.startLine, char: keyNode.startChar },
          propEnd
        )
      });
      skipWhitespaceAndComments();
      if (pos < len && src[pos] === ',') {
        advance(1);
      }
    }
    return {
      type: 'object',
      properties,
      ...makeRange(start, snapshotPos())
    };
  }

  function parseValue() {
    skipWhitespaceAndComments();
    if (pos >= len) return null;
    const ch = src[pos];
    if (ch === '{') return parseObject();
    if (ch === '[') return parseArray();
    if (ch === '"') return parseString();
    if (ch === '}' || ch === ']') return null;
    return parseLiteralOrNumber();
  }

  const root = parseValue();
  return { root, errors };
}

function findProperty(objectNode, propName) {
  if (!objectNode || objectNode.type !== 'object' || !Array.isArray(objectNode.properties)) {
    return null;
  }
  return objectNode.properties.find((p) => p.key === propName) || null;
}

function getPropertyValue(objectNode, propName) {
  const prop = findProperty(objectNode, propName);
  return prop ? prop.valueNode : null;
}

function astToPlainValue(node) {
  if (!node) return undefined;
  switch (node.type) {
    case 'string':
    case 'number':
    case 'boolean':
    case 'null':
      return node.value;
    case 'array':
      return (node.elements || []).map(astToPlainValue);
    case 'object': {
      const out = {};
      for (const prop of node.properties || []) {
        out[prop.key] = astToPlainValue(prop.valueNode);
      }
      return out;
    }
    default:
      return undefined;
  }
}

/**
 * Find the innermost AST node covering `offset` together with its ancestor chain.
 * @param {any} rootNode
 * @param {number} offset
 * @returns {{ node: any, ancestors: any[] } | null}
 */
function findNodeAtOffset(rootNode, offset) {
  if (!rootNode || offset < rootNode.startOffset || offset > rootNode.endOffset) {
    return null;
  }

  const ancestors = [];
  let current = rootNode;

  while (current) {
    let matchedChild = null;
    if (current.type === 'object') {
      for (const prop of current.properties || []) {
        if (offset >= prop.startOffset && offset <= prop.endOffset) {
          matchedChild = prop;
          break;
        }
      }
    } else if (current.type === 'property') {
      if (
        current.keyNode &&
        offset >= current.keyNode.startOffset &&
        offset <= current.keyNode.endOffset
      ) {
        matchedChild = current.keyNode;
      } else if (
        current.valueNode &&
        offset >= current.valueNode.startOffset &&
        offset <= current.valueNode.endOffset
      ) {
        matchedChild = current.valueNode;
      }
    } else if (current.type === 'array') {
      for (const el of current.elements || []) {
        if (offset >= el.startOffset && offset <= el.endOffset) {
          matchedChild = el;
          break;
        }
      }
    }

    if (!matchedChild) {
      return { node: current, ancestors };
    }
    ancestors.push(current);
    current = matchedChild;
  }

  return null;
}

function detectIndentUnit(text) {
  const lines = String(text || '').split(/\r?\n/);
  for (const line of lines) {
    const m = /^(\s+)\S/.exec(line);
    if (m) {
      return m[1];
    }
  }
  return '    ';
}

function detectEol(text) {
  return String(text || '').includes('\r\n') ? '\r\n' : '\n';
}

module.exports = {
  parseJsonAst,
  findProperty,
  getPropertyValue,
  astToPlainValue,
  findNodeAtOffset,
  detectIndentUnit,
  detectEol
};
