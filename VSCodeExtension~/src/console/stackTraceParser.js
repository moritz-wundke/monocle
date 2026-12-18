const fs = require('fs');
const path = require('path');
const { normalizeFsPath } = require('../upmIndexLoader');

/**
 * Resolve a Unity asset path, virtual UPM `Packages/<pkgId>/...` path, relative path, or absolute path
 * to an existing filesystem path on disk.
 *
 * Crucially maps virtual `Packages/<packageName>/Runtime/Foo.cs` paths through `packagesMap` so
 * external `Local` (`file:`), `Registry` (`Library/PackageCache`), and `BuiltIn` packages all resolve cleanly!
 *
 * @param {string} rawUnityPath
 * @param {string | null} projectRoot
 * @param {Map<string, any> | null} packagesMap
 * @returns {string | null}
 */
function resolveUnityPathToFsPath(rawUnityPath, projectRoot, packagesMap) {
  if (!rawUnityPath || typeof rawUnityPath !== 'string') return null;
  const trimmed = rawUnityPath.trim().replace(/^\.[\\/]/, '');
  if (!trimmed) return null;

  const posix = trimmed.replace(/\\/g, '/');

  // 1. Virtual UPM path: `Packages/<pkgName>/<subPath>`
  if (posix.startsWith('Packages/')) {
    const rest = posix.slice('Packages/'.length);
    const slashIdx = rest.indexOf('/');
    const pkgId = slashIdx >= 0 ? rest.slice(0, slashIdx) : rest;
    const subRel = slashIdx >= 0 ? rest.slice(slashIdx + 1) : '';

    if (packagesMap && packagesMap.has(pkgId)) {
      const pkg = packagesMap.get(pkgId);
      if (pkg && pkg.resolvedPath) {
        const candidate = subRel
          ? path.join(pkg.resolvedPath, subRel)
          : pkg.resolvedPath;
        if (fs.existsSync(candidate)) {
          return normalizeFsPath(candidate);
        }
      }
    }

    if (projectRoot) {
      const directEmbedded = path.join(projectRoot, trimmed);
      if (fs.existsSync(directEmbedded)) {
        return normalizeFsPath(directEmbedded);
      }
    }
  }

  // 2. Project-relative path (`Assets/...`, `Library/PackageCache/...`, etc.)
  if (projectRoot && !path.isAbsolute(trimmed)) {
    const relCandidate = path.resolve(projectRoot, trimmed);
    if (fs.existsSync(relCandidate)) {
      return normalizeFsPath(relCandidate);
    }
  }

  // 3. Direct absolute path
  if (path.isAbsolute(trimmed) && fs.existsSync(trimmed)) {
    return normalizeFsPath(trimmed);
  }

  return null;
}

/**
 * Regex patterns matching Unity runtime stack frames & C# compiler diagnostic headers:
 *  A) `(at Assets/Scripts/Foo.cs:42)` or `(at Packages/com.foo.bar/Runtime/Baz.cs:19)`
 *  B) ` in /abs/or/rel/path/Foo.cs:42`
 *  C) `Assets/Scripts/Foo.cs(27,15): error CS...` or `Packages/com.foo/Bar.cs(12,4): warning ...`
 */
const COMPILER_DIAG_REGEX =
  /((?:Assets|Packages|Library)[\\/][^\s():]+\.(?:cs|shader|compute|hlsl|cginc|uxml|uss|asmdef|asmref))\((\d+)(?:,(\d+))?\)/g;

const AT_PAREN_FRAME_REGEX =
  /\(at\s+([^()\r\n]+?\.(?:cs|shader|compute|hlsl|cginc)):(\d+)\)/g;

const IN_COLON_FRAME_REGEX =
  /\bin\s+([^\r\n]+?\.(?:cs|shader|compute|hlsl|cginc)):(\d+)\b/g;

/**
 * Parse a single text line (from a Unity log message or stack trace) into an array of
 * text/link segments `{ type: 'text', text } | { type: 'link', text, rawPath, line, column }`.
 *
 * @param {string} lineText
 * @returns {Array<{ type: 'text' | 'link', text: string, rawPath?: string, line?: number, column?: number }>}
 */
function tokenizeLineForStackLinks(lineText) {
  const str = String(lineText || '');
  if (!str) return [{ type: 'text', text: '' }];

  /** @type {Array<{ start: number, end: number, linkText: string, rawPath: string, line: number, column: number }>} */
  const matches = [];

  const collect = (regex, extractFn) => {
    regex.lastIndex = 0;
    let m;
    while ((m = regex.exec(str)) !== null) {
      const info = extractFn(m);
      if (!info) continue;
      // Avoid overlapping matches
      const overlaps = matches.some(
        (existing) => !(info.end <= existing.start || info.start >= existing.end)
      );
      if (!overlaps) {
        matches.push(info);
      }
    }
  };

  // 1. Compiler diagnostics: `Assets/Foo.cs(27,15)`
  collect(COMPILER_DIAG_REGEX, (m) => ({
    start: m.index,
    end: m.index + m[0].length,
    linkText: m[0],
    rawPath: m[1],
    line: Number(m[2]) || 1,
    column: Number(m[3]) || 1
  }));

  // 2. Unity `(at Assets/Foo.cs:42)` — link the `Assets/Foo.cs:42` inner span
  collect(AT_PAREN_FRAME_REGEX, (m) => {
    const innerText = `${m[1]}:${m[2]}`;
    const innerOffset = m[0].indexOf(innerText);
    const start = m.index + (innerOffset >= 0 ? innerOffset : 0);
    return {
      start,
      end: start + innerText.length,
      linkText: innerText,
      rawPath: m[1],
      line: Number(m[2]) || 1,
      column: 1
    };
  });

  // 3. Mono/CoreCLR `in /path/to/Foo.cs:42`
  collect(IN_COLON_FRAME_REGEX, (m) => {
    const innerText = `${m[1]}:${m[2]}`;
    const innerOffset = m[0].indexOf(innerText);
    const start = m.index + (innerOffset >= 0 ? innerOffset : 0);
    return {
      start,
      end: start + innerText.length,
      linkText: innerText,
      rawPath: m[1].trim(),
      line: Number(m[2]) || 1,
      column: 1
    };
  });

  if (matches.length === 0) {
    return [{ type: 'text', text: str }];
  }

  matches.sort((a, b) => a.start - b.start);
  const segments = [];
  let cursor = 0;

  for (const hit of matches) {
    if (hit.start > cursor) {
      segments.push({ type: 'text', text: str.slice(cursor, hit.start) });
    }
    segments.push({
      type: 'link',
      text: hit.linkText,
      rawPath: hit.rawPath,
      line: hit.line,
      column: hit.column
    });
    cursor = hit.end;
  }

  if (cursor < str.length) {
    segments.push({ type: 'text', text: str.slice(cursor) });
  }

  return segments;
}

/**
 * Extract the primary jump target `{ rawPath, line, column }` from a log entry's message + stackTrace
 * (preferring `Assets/` or editable `Packages/` frames over internal `UnityEngine.Debug:Log` wrappers).
 */
function extractPrimaryLogLocation(message, stackTrace) {
  const allLinks = [];
  for (const block of [message, stackTrace]) {
    if (!block) continue;
    for (const line of String(block).split(/\r?\n/)) {
      if (/UnityEngine\.Debug:Log/i.test(line)) continue;
      for (const seg of tokenizeLineForStackLinks(line)) {
        if (seg.type === 'link' && seg.rawPath) {
          allLinks.push({
            rawPath: seg.rawPath,
            line: seg.line || 1,
            column: seg.column || 1
          });
        }
      }
    }
  }

  if (allLinks.length === 0) return null;
  const preferred = allLinks.find((l) => /^(Assets|Packages)[\\/]/i.test(l.rawPath));
  return preferred || allLinks[0];
}

module.exports = {
  resolveUnityPathToFsPath,
  tokenizeLineForStackLinks,
  extractPrimaryLogLocation
};
