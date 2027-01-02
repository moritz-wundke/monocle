const fs = require('fs');
const path = require('path');
const { normalizeFsPath } = require('../upmIndexLoader');

/**
 * Lightweight C# NUnit source scanner & symbol locator.
 * Indexes `namespace`, `class`, and `[Test]` / `[TestCase]` / `[UnityTest]` method declarations
 * inside test assembly directories so VS Code's TestController can:
 *  1) Attach gutter Run/Debug icons to exact file + 0-based line numbers for live Unity TestRunnerApi trees.
 *  2) Populate offline EditMode & PlayMode test trees even before Unity Editor opens.
 */

const NAMESPACE_LINE_REGEX = /^\s*namespace\s+([A-Za-z_][A-Za-z0-9_.]*)/;
const CLASS_LINE_REGEX =
  /^\s*(?:public|internal)\s+(?:sealed\s+|abstract\s+|partial\s+)*class\s+([A-Za-z_][A-Za-z0-9_]*)/;
const TEST_ATTR_LINE_REGEX = /^\s*\[\s*(Test|TestCase|TestCaseSource|UnityTest)\b/;
const METHOD_DECL_LINE_REGEX =
  /^\s*(?:public|internal|protected|private)?\s*(?:async\s+)?(?:void|IEnumerator|Task)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/;

const MAX_CACHED_TEST_FILES = 12000;
/** @type {Map<string, { mtimeMs: number, size: number, fixtures: Array<any> }>} */
const _parsedTestFileCache = new Map();

function yieldToEventLoop() {
  return new Promise((resolve) => setImmediate(resolve));
}

function parseCSharpTestText(raw, normFsPath) {
  // Fast skip if file doesn't mention any NUnit/UnityTest attribute
  if (!raw || !/\b(Test|TestCase|TestCaseSource|UnityTest)\b/.test(raw)) {
    return [];
  }

  const lines = raw.split(/\r?\n/);
  let currentNamespace = '';
  let currentFixture = null;
  let pendingTestAttr = null;
  const fixtures = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('//')) continue;

    const nsMatch = NAMESPACE_LINE_REGEX.exec(line);
    if (nsMatch) {
      currentNamespace = nsMatch[1];
      continue;
    }

    const clsMatch = CLASS_LINE_REGEX.exec(line);
    if (clsMatch) {
      const className = clsMatch[1];
      const fullTypeName = currentNamespace ? `${currentNamespace}.${className}` : className;
      currentFixture = {
        fullTypeName,
        className,
        namespace: currentNamespace,
        fsPath: normFsPath,
        line: i,
        methods: []
      };
      fixtures.push(currentFixture);
      pendingTestAttr = null;
      continue;
    }

    const attrMatch = TEST_ATTR_LINE_REGEX.exec(line);
    if (attrMatch) {
      pendingTestAttr = attrMatch[1];
      continue;
    }

    if (pendingTestAttr && currentFixture) {
      // Allow stacked attributes like `[Category("Smoke")]` between `[Test]` and method signature
      if (trimmed.startsWith('[')) {
        continue;
      }
      const methodMatch = METHOD_DECL_LINE_REGEX.exec(line);
      if (methodMatch) {
        const methodName = methodMatch[1];
        // Avoid duplicate entry when multiple [TestCase(...)] attributes sit on one method
        if (!currentFixture.methods.some((m) => m.name === methodName)) {
          currentFixture.methods.push({
            name: methodName,
            fullName: `${currentFixture.fullTypeName}.${methodName}`,
            line: i,
            attr: pendingTestAttr
          });
        }
      }
      pendingTestAttr = null;
    }
  }

  return fixtures.filter((f) => f.methods.length > 0);
}

function storeParsedFileCache(normPath, mtimeMs, size, fixtures) {
  if (_parsedTestFileCache.size >= MAX_CACHED_TEST_FILES && !_parsedTestFileCache.has(normPath)) {
    const oldestKey = _parsedTestFileCache.keys().next().value;
    if (oldestKey !== undefined) {
      _parsedTestFileCache.delete(oldestKey);
    }
  }
  _parsedTestFileCache.set(normPath, { mtimeMs, size, fixtures });
}

function enumerateCSharpFiles(rootDir) {
  const results = [];
  if (!rootDir || !fs.existsSync(rootDir)) return results;

  const stack = [normalizeFsPath(rootDir)];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i];
      if (!e.name || e.name.startsWith('.') || e.name.endsWith('~')) continue;
      const full = path.join(current, e.name);
      if (e.isDirectory()) {
        const low = e.name.toLowerCase();
        if (low === 'obj' || low === 'bin' || low === 'node_modules') continue;
        stack.push(full);
      } else if (e.isFile() && e.name.toLowerCase().endsWith('.cs')) {
        results.push(normalizeFsPath(full));
      }
    }
  }
  return results;
}

/**
 * Parse a single C# test file for test fixtures and `[Test]` / `[UnityTest]` methods with 0-based line numbers.
 * @param {string} fsPath
 * @returns {Array<{
 *   fullTypeName: string,
 *   className: string,
 *   namespace: string,
 *   fsPath: string,
 *   line: number,
 *   methods: Array<{ name: string, fullName: string, line: number, attr: string }>
 * }>}
 */
function parseCSharpTestFile(fsPath) {
  if (!fsPath) return [];
  const normPath = normalizeFsPath(fsPath);
  let stat = null;
  try {
    stat = fs.statSync(normPath);
    const cached = _parsedTestFileCache.get(normPath);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return cached.fixtures;
    }
  } catch {
    return [];
  }

  let raw;
  try {
    raw = fs.readFileSync(normPath, 'utf8');
  } catch {
    return [];
  }

  const fixtures = parseCSharpTestText(raw, normPath);
  if (stat) {
    storeParsedFileCache(normPath, stat.mtimeMs, stat.size, fixtures);
  }
  return fixtures;
}

async function enumerateCSharpFilesAsync(rootDir, yieldCounter = { ops: 0 }) {
  const results = [];
  if (!rootDir) return results;

  const stack = [normalizeFsPath(rootDir)];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = await fs.promises.readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i];
      if (!e.name || e.name.startsWith('.') || e.name.endsWith('~')) continue;
      const full = path.join(current, e.name);
      if (e.isDirectory()) {
        const low = e.name.toLowerCase();
        if (low === 'obj' || low === 'bin' || low === 'node_modules') continue;
        stack.push(full);
      } else if (e.isFile() && e.name.toLowerCase().endsWith('.cs')) {
        results.push(normalizeFsPath(full));
      }
    }

    yieldCounter.ops++;
    if (yieldCounter.ops % 40 === 0) {
      await yieldToEventLoop();
    }
  }
  return results;
}

async function parseCSharpTestFileAsync(fsPath) {
  if (!fsPath) return [];
  const normPath = normalizeFsPath(fsPath);
  let stat;
  try {
    stat = await fs.promises.stat(normPath);
    const cached = _parsedTestFileCache.get(normPath);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return cached.fixtures;
    }
  } catch {
    return [];
  }

  let raw;
  try {
    raw = await fs.promises.readFile(normPath, 'utf8');
  } catch {
    return [];
  }

  const fixtures = parseCSharpTestText(raw, normPath);
  storeParsedFileCache(normPath, stat.mtimeMs, stat.size, fixtures);
  return fixtures;
}

function buildTestSourceLookupIndex(assembliesWithTests, fixturesByFullType, fixturesBySimpleName) {
  const locateType = (typeName) => {
    if (!typeName) return null;
    const cleanType = String(typeName).split('+')[0].replace(/\(.*\)$/, '');
    if (fixturesByFullType.has(cleanType)) return fixturesByFullType.get(cleanType);
    const simple = cleanType.split('.').pop();
    return simple && fixturesBySimpleName.has(simple)
      ? fixturesBySimpleName.get(simple)
      : null;
  };

  const locateMethod = (typeName, methodName, fullNameFallback) => {
    let typeEntry = locateType(typeName);
    let cleanMethod = methodName ? String(methodName).replace(/\(.*\)$/, '') : '';

    if (!typeEntry && fullNameFallback) {
      const withoutArgs = String(fullNameFallback).replace(/\(.*\)$/, '');
      const lastDot = withoutArgs.lastIndexOf('.');
      if (lastDot > 0) {
        typeEntry = locateType(withoutArgs.slice(0, lastDot));
        if (!cleanMethod) cleanMethod = withoutArgs.slice(lastDot + 1);
      }
    }

    if (!typeEntry) return null;
    if (cleanMethod && typeEntry.methodsByName.has(cleanMethod)) {
      return typeEntry.methodsByName.get(cleanMethod);
    }
    return { fsPath: typeEntry.fsPath, line: typeEntry.line };
  };

  return {
    fixturesByFullType,
    fixturesBySimpleName,
    assembliesWithTests,
    locateType,
    locateMethod
  };
}

/**
 * Build a workspace lookup index of C# test classes & methods across all writable test assemblies
 * (`test-editmode` and `test-playmode`) in `asmdefIndex`.
 *
 * @param {import('../asmdef/asmdefIndex').AsmdefIndex} asmdefIndex
 */
function indexWorkspaceTestSources(asmdefIndex) {
  /** @type {Map<string, { fsPath: string, line: number, methodsByName: Map<string, { line: number, fsPath: string }> }>} */
  const fixturesByFullType = new Map();
  /** @type {Map<string, { fsPath: string, line: number, methodsByName: Map<string, { line: number, fsPath: string }> }>} */
  const fixturesBySimpleName = new Map();
  /** @type {Array<{ assembly: any, testMode: 'EditMode' | 'PlayMode', fixtures: any[] }>} */
  const assembliesWithTests = [];

  if (!asmdefIndex) {
    return {
      fixturesByFullType,
      fixturesBySimpleName,
      assembliesWithTests,
      locateType: () => null,
      locateMethod: () => null
    };
  }

  const testAssemblies = asmdefIndex
    .getAllAssemblies()
    .filter(
      (a) =>
        !a.isReadOnly &&
        (a.kind === 'test-editmode' || a.kind === 'test-playmode')
    );

  for (const asm of testAssemblies) {
    const csFiles = enumerateCSharpFiles(asm.dirPath);
    const asmFixtures = [];

    for (const file of csFiles) {
      const parsedFixtures = parseCSharpTestFile(file);
      for (const fix of parsedFixtures) {
        asmFixtures.push(fix);

        const methodsByName = new Map();
        for (const m of fix.methods) {
          methodsByName.set(m.name, { fsPath: fix.fsPath, line: m.line });
        }

        const entry = {
          fsPath: fix.fsPath,
          line: fix.line,
          methodsByName
        };
        fixturesByFullType.set(fix.fullTypeName, entry);
        if (!fixturesBySimpleName.has(fix.className)) {
          fixturesBySimpleName.set(fix.className, entry);
        }
      }
    }

    if (asmFixtures.length > 0) {
      assembliesWithTests.push({
        assembly: asm,
        testMode: asm.kind === 'test-playmode' ? 'PlayMode' : 'EditMode',
        fixtures: asmFixtures
      });
    }
  }

  return buildTestSourceLookupIndex(assembliesWithTests, fixturesByFullType, fixturesBySimpleName);
}

/**
 * Non-blocking async variant of `indexWorkspaceTestSources` that yields periodically to the
 * JS/Bun event loop and leverages `(mtimeMs, size)` caching so indexing thousands of C# test
 * files in large Unity repositories never stalls IDE UI responsiveness.
 *
 * @param {import('../asmdef/asmdefIndex').AsmdefIndex} asmdefIndex
 */
async function indexWorkspaceTestSourcesAsync(asmdefIndex) {
  const fixturesByFullType = new Map();
  const fixturesBySimpleName = new Map();
  const assembliesWithTests = [];

  if (!asmdefIndex) {
    return buildTestSourceLookupIndex(
      assembliesWithTests,
      fixturesByFullType,
      fixturesBySimpleName
    );
  }

  const testAssemblies = asmdefIndex
    .getAllAssemblies()
    .filter(
      (a) =>
        !a.isReadOnly &&
        (a.kind === 'test-editmode' || a.kind === 'test-playmode')
    );

  const yieldCounter = { ops: 0 };

  for (const asm of testAssemblies) {
    const csFiles = await enumerateCSharpFilesAsync(asm.dirPath, yieldCounter);
    const asmFixtures = [];

    for (const file of csFiles) {
      const parsedFixtures = await parseCSharpTestFileAsync(file);
      for (const fix of parsedFixtures) {
        asmFixtures.push(fix);

        const methodsByName = new Map();
        for (const m of fix.methods) {
          methodsByName.set(m.name, { fsPath: fix.fsPath, line: m.line });
        }

        const entry = {
          fsPath: fix.fsPath,
          line: fix.line,
          methodsByName
        };
        fixturesByFullType.set(fix.fullTypeName, entry);
        if (!fixturesBySimpleName.has(fix.className)) {
          fixturesBySimpleName.set(fix.className, entry);
        }
      }

      yieldCounter.ops++;
      if (yieldCounter.ops % 40 === 0) {
        await yieldToEventLoop();
      }
    }

    if (asmFixtures.length > 0) {
      assembliesWithTests.push({
        assembly: asm,
        testMode: asm.kind === 'test-playmode' ? 'PlayMode' : 'EditMode',
        fixtures: asmFixtures
      });
    }
  }

  return buildTestSourceLookupIndex(assembliesWithTests, fixturesByFullType, fixturesBySimpleName);
}

module.exports = {
  enumerateCSharpFiles,
  parseCSharpTestFile,
  indexWorkspaceTestSources,
  indexWorkspaceTestSourcesAsync
};
