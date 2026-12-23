#!/usr/bin/env node
'use strict';

/**
 * Monocle Zero-Dependency Unity Language Server (`monocle-lsp.js`)
 *
 * Companion Language Server Protocol (LSP 3.17) server for Zed (and other multi-LSP editors)
 * running alongside Roslyn (`CSharp`) and `json-language-server` (`JSON`):
 *   - Inline `.asmdef` / `.asmref` GUID -> Assembly Name inlay hints, 7-rule diagnostics, completions & GUID <-> Name code actions
 *   - C# NUnit `[Test]` / `[TestCase]` / `[UnityTest]` / `[TestFixture]` Code Actions & CodeLens live test runner
 *   - Force-Text `.unity` Scene / `.prefab` / `UnityEvent` YAML usage inlay hints, hover breakdowns & Unity Editor highlight actions
 *   - Safe `[FormerlySerializedAs]` serialized field rename prep & Unity lifecycle event function generator
 *   - C# Magic-String completions (Tags, Layers, Sorting Layers, Build Settings Scenes, Input Axes, Coroutines & Invoke)
 *   - Version-matched Unity Scripting Reference (`docs.unity3d.com`) hover links
 *   - Companion `.meta` file move/rename sync (`workspace/didRenameFiles`) + live background Unity `AssetDatabase.Refresh()`
 */

const {
  SERVER_NAME,
  SERVER_VERSION,
  MonocleLanguageServer
} = require('./src/lsp/monocleLanguageServer');

function parseLspCliArgs(argv) {
  const opts = {
    projectPath: null,
    version: false
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--project-path' && i + 1 < argv.length) {
      opts.projectPath = argv[++i];
    } else if (arg.startsWith('--project-path=')) {
      opts.projectPath = arg.slice('--project-path='.length);
    } else if (arg === '--version' || arg === '-v') {
      opts.version = true;
    }
  }
  return opts;
}

function startLspStdioServer(opts = {}) {
  const writeLspFrame = (payload) => {
    const json = JSON.stringify(payload);
    const byteLen = Buffer.byteLength(json, 'utf8');
    process.stdout.write(`Content-Length: ${byteLen}\r\n\r\n${json}`, 'utf8');
  };

  const server = new MonocleLanguageServer({
    projectRoot: opts.projectPath || null,
    sendNotification: (method, params) => {
      writeLspFrame({
        jsonrpc: '2.0',
        method,
        params
      });
    }
  });

  let buffer = Buffer.alloc(0);

  const drainFrames = () => {
    while (buffer.length > 0) {
      const crlfSep = buffer.indexOf('\r\n\r\n');
      const lfSep = crlfSep < 0 ? buffer.indexOf('\n\n') : -1;
      const headerEnd = crlfSep >= 0 ? crlfSep : lfSep;
      const sepLen = crlfSep >= 0 ? 4 : 2;
      if (headerEnd < 0) return;

      const headerStr = buffer.subarray(0, headerEnd).toString('ascii');
      const m = /Content-Length:\s*(\d+)/i.exec(headerStr);
      if (!m) {
        buffer = buffer.subarray(headerEnd + sepLen);
        continue;
      }

      const bodyLen = Number(m[1]);
      const frameEnd = headerEnd + sepLen + bodyLen;
      if (buffer.length < frameEnd) return;

      const bodyStr = buffer.subarray(headerEnd + sepLen, frameEnd).toString('utf8');
      buffer = buffer.subarray(frameEnd);

      try {
        const msg = JSON.parse(bodyStr);
        const isExit = msg && msg.method === 'exit';
        Promise.resolve(server.handleMessage(msg)).then((response) => {
          if (response) {
            writeLspFrame(response);
          }
          if (isExit) {
            process.exit(0);
          }
        });
      } catch {
        // Ignore malformed JSON-RPC frame
      }
    }
  };

  process.stdin.on('data', (chunk) => {
    buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
    drainFrames();
  });

  const shutdown = () => {
    server.dispose();
    process.exit(0);
  };

  process.stdin.on('end', shutdown);
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (require.main === module) {
  const opts = parseLspCliArgs(process.argv.slice(2));
  if (opts.version) {
    process.stdout.write(`${SERVER_NAME} v${SERVER_VERSION}\n`);
    process.exit(0);
  }
  startLspStdioServer(opts);
}

module.exports = {
  SERVER_NAME,
  SERVER_VERSION,
  parseLspCliArgs,
  startLspStdioServer
};
