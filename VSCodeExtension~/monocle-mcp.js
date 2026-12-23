#!/usr/bin/env node
'use strict';

/**
 * Monocle Zero-Dependency MCP Server & Agent CLI (`monocle-mcp.js`)
 *
 * Speaks Model Context Protocol (MCP) JSON-RPC 2.0 over stdio (auto-detecting both
 * newline-delimited NDJSON framing and Content-Length LSP-style framing), and also
 * supports direct one-shot CLI invocations for terminal scripts/agents:
 *
 *   node Library/Monocle/mcp/monocle-mcp.js                         # Start MCP stdio server
 *   node Library/Monocle/mcp/monocle-mcp.js --list-tools            # Print available tools as JSON
 *   node Library/Monocle/mcp/monocle-mcp.js --tool <name> [--args '{}']
 */

const {
  resolveTargetUnityProjectRoot,
  MonocleMcpRuntime
} = require('./src/agent/mcpTools');

const SERVER_NAME = 'monocle-unity';
const SERVER_VERSION = '0.8.0';
const DEFAULT_PROTOCOL_VERSION = '2024-11-05';
const SUPPORTED_PROTOCOLS = new Set([
  '2025-06-18',
  '2025-03-26',
  '2024-11-05'
]);

function parseCliArgv(argv) {
  const opts = {
    projectPath: null,
    listTools: false,
    toolName: null,
    toolArgsJson: null,
    cliOverrides: {},
    fromZedCursor: false,
    fromZedFile: false,
    outputFormat: 'json'
  };

  const readVal = (idx, flag) => {
    const arg = argv[idx];
    if (arg === flag && idx + 1 < argv.length) {
      return { matched: true, value: argv[idx + 1], advance: 1 };
    }
    if (arg.startsWith(`${flag}=`)) {
      return { matched: true, value: arg.slice(flag.length + 1), advance: 0 };
    }
    return { matched: false, value: null, advance: 0 };
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    let hit;

    if ((hit = readVal(i, '--project-path')).matched) {
      opts.projectPath = hit.value;
      i += hit.advance;
    } else if (arg === '--list-tools') {
      opts.listTools = true;
    } else if ((hit = readVal(i, '--tool')).matched) {
      opts.toolName = hit.value;
      i += hit.advance;
    } else if ((hit = readVal(i, '--args')).matched) {
      opts.toolArgsJson = hit.value;
      i += hit.advance;
    } else if ((hit = readVal(i, '--format')).matched) {
      opts.outputFormat = String(hit.value || 'json').toLowerCase();
      i += hit.advance;
    } else if ((hit = readVal(i, '--test-mode')).matched) {
      opts.cliOverrides.testMode = hit.value;
      i += hit.advance;
    } else if ((hit = readVal(i, '--script-path')).matched) {
      opts.cliOverrides.scriptPath = hit.value;
      i += hit.advance;
    } else if ((hit = readVal(i, '--symbol')).matched) {
      opts.cliOverrides.symbolName = hit.value;
      i += hit.advance;
    } else if ((hit = readVal(i, '--line')).matched) {
      opts.cliOverrides.line = hit.value;
      i += hit.advance;
    } else if (arg === '--from-zed-cursor') {
      opts.fromZedCursor = true;
    } else if (arg === '--from-zed-file') {
      opts.fromZedFile = true;
    } else if ((hit = readVal(i, '--action')).matched) {
      opts.cliOverrides.action = hit.value;
      i += hit.advance;
    } else if ((hit = readVal(i, '--level')).matched) {
      opts.cliOverrides.level = hit.value;
      i += hit.advance;
    } else if ((hit = readVal(i, '--limit')).matched) {
      const n = Number(hit.value);
      if (!Number.isNaN(n)) opts.cliOverrides.limit = n;
      i += hit.advance;
    } else if ((hit = readVal(i, '--filter')).matched) {
      opts.cliOverrides.filter = hit.value;
      i += hit.advance;
    } else if ((hit = readVal(i, '--scope')).matched) {
      opts.cliOverrides.scope = hit.value;
      i += hit.advance;
    }
  }
  return opts;
}

/**
 * Parse JSON `--args` while gracefully recovering if an interactive shell (e.g. `zsh -i -c` in Zed tasks)
 * stripped unescaped double-quotes from a flat JSON object such as `{testMode:EditMode}` or `{level:warning,limit:80}`.
 */
function parseToolArgsFlexible(rawJson, env = process.env) {
  if (!rawJson || !String(rawJson).trim()) return {};
  const trimmed = String(rawJson).trim();
  try {
    return JSON.parse(trimmed);
  } catch (primaryErr) {
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      const inner = trimmed.slice(1, -1).trim();
      if (!inner) return {};
      const recovered = {};
      let ok = true;
      for (const part of inner.split(',')) {
        const colonIdx = part.indexOf(':');
        if (colonIdx <= 0) {
          ok = false;
          break;
        }
        const key = part.slice(0, colonIdx).trim().replace(/^['"]|['"]$/g, '');
        let rawVal = part.slice(colonIdx + 1).trim().replace(/^['"]|['"]$/g, '');
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
          ok = false;
          break;
        }
        if (rawVal.startsWith('$') && env && Object.prototype.hasOwnProperty.call(env, rawVal.slice(1))) {
          rawVal = env[rawVal.slice(1)] || '';
        }
        if (rawVal === 'true') recovered[key] = true;
        else if (rawVal === 'false') recovered[key] = false;
        else if (rawVal === 'null') recovered[key] = null;
        else if (rawVal !== '' && !Number.isNaN(Number(rawVal))) recovered[key] = Number(rawVal);
        else recovered[key] = rawVal;
      }
      if (ok) return recovered;
    }
    throw primaryErr;
  }
}

function buildEffectiveToolArgs(opts, env = process.env) {
  const base = opts.toolArgsJson ? parseToolArgsFlexible(opts.toolArgsJson, env) : {};
  const merged = { ...base, ...(opts.cliOverrides || {}) };

  if (opts.fromZedFile || opts.fromZedCursor) {
    if (!merged.scriptPath && env && typeof env.ZED_FILE === 'string' && env.ZED_FILE.trim()) {
      merged.scriptPath = env.ZED_FILE.trim();
    }
  }
  if (opts.fromZedCursor) {
    if (!merged.symbolName && env && typeof env.ZED_SYMBOL === 'string' && env.ZED_SYMBOL.trim()) {
      merged.symbolName = env.ZED_SYMBOL.trim();
    }
    if (merged.line === undefined && env && typeof env.ZED_ROW === 'string' && env.ZED_ROW.trim()) {
      merged.line = env.ZED_ROW.trim();
    }
  }

  return merged;
}

function formatUnityStackTraceClickable(stackTrace) {
  if (!stackTrace) return '';
  // Convert ` in /path/to/File.cs:42` or ` (at Assets/Foo.cs:42)` into clean clickable lines
  return String(stackTrace)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => `    ${line}`)
    .join('\n');
}

function printHumanResult(toolName, result) {
  if (toolName === 'unity_run_tests' && result && typeof result === 'object') {
    if (!result.connected) {
      process.stdout.write(
        `[Monocle] ${result.note || 'Unity Editor is offline.'} (${result.fixtureCount || 0} test fixture(s) discovered statically)\n`
      );
      return;
    }
    const passed = Number(result.passed || 0);
    const failed = Number(result.failed || 0);
    const skipped = Number(result.skipped || 0);
    const dur =
      typeof result.durationSeconds === 'number'
        ? ` in ${(result.durationSeconds >= 10 ? result.durationSeconds.toFixed(1) + 's' : Math.round(result.durationSeconds * 1000) + 'ms')}`
        : '';
    const icon = failed > 0 ? '✗' : '✓';
    process.stdout.write(
      `\n${icon} [Monocle] Unity ${result.testMode || 'EditMode'} Tests ${failed > 0 ? 'FAILED' : 'PASSED'}: ${passed} passed, ${failed} failed${skipped > 0 ? `, ${skipped} skipped` : ''}${dur}\n`
    );
    if (Array.isArray(result.failures) && result.failures.length > 0) {
      process.stdout.write('\nFailures:\n');
      for (const fail of result.failures) {
        process.stdout.write(`  ✗ ${fail.fullName}\n`);
        if (fail.message) {
          for (const msgLine of String(fail.message).trim().split(/\r?\n/)) {
            process.stdout.write(`    ${msgLine}\n`);
          }
        }
        if (fail.stackTrace) {
          process.stdout.write(`${formatUnityStackTraceClickable(fail.stackTrace)}\n`);
        }
      }
    }
    return;
  }

  if (toolName === 'unity_set_play_mode' && result && result.state) {
    const st = result.state;
    const modeLabel = st.isPlaying
      ? st.isPaused
        ? 'Playing (Paused)'
        : 'Playing'
      : 'Stopped (Edit Mode)';
    process.stdout.write(`[Monocle] Unity Play Mode -> ${modeLabel}\n`);
    return;
  }

  if (toolName === 'unity_get_console_logs' && result && Array.isArray(result.entries)) {
    process.stdout.write(
      `[Monocle] Unity Console (${result.returnedCount} of ${result.totalBuffered} buffered entries):\n`
    );
    for (const entry of result.entries) {
      const loc =
        entry.resolvedFsPath && entry.line
          ? ` (${entry.resolvedFsPath}:${entry.line})`
          : '';
      process.stdout.write(`  [${String(entry.level || 'info').toUpperCase()}] ${entry.message}${loc}\n`);
    }
    return;
  }

  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

async function runOneShotCli(opts, env = process.env) {
  const projectRoot = resolveTargetUnityProjectRoot(opts.projectPath, __dirname);
  const runtime = new MonocleMcpRuntime({ projectRoot });
  const isHuman = opts.outputFormat === 'human';

  try {
    if (opts.listTools) {
      process.stdout.write(
        `${JSON.stringify({ server: SERVER_NAME, version: SERVER_VERSION, projectRoot, tools: runtime.getToolDefinitions() }, null, 2)}\n`
      );
      return 0;
    }

    const parsedArgs = buildEffectiveToolArgs(opts, env);

    if (isHuman && opts.toolName === 'unity_run_tests') {
      const targetHint = parsedArgs.symbolName
        ? ` (${parsedArgs.symbolName})`
        : parsedArgs.scriptPath
          ? ` (${parsedArgs.scriptPath})`
          : parsedArgs.testMode
            ? ` (${parsedArgs.testMode})`
            : '';
      process.stdout.write(`▶ [Monocle] Running Unity tests${targetHint}...\n`);
      runtime._bridge.on('testFinished', (ev) => {
        if (!ev || !ev.fullName) return;
        const status = String(ev.status || '');
        const sym = status === 'Failed' ? '✗' : status === 'Skipped' ? '○' : '✓';
        const ms = typeof ev.durationMs === 'number' ? ` (${ev.durationMs}ms)` : '';
        process.stdout.write(`  ${sym} ${ev.fullName}${ms}\n`);
      });
    }

    const result = await runtime.callTool(opts.toolName, parsedArgs);
    if (isHuman) {
      printHumanResult(opts.toolName, result);
    } else {
      process.stdout.write(`${JSON.stringify({ success: true, tool: opts.toolName, data: result }, null, 2)}\n`);
    }
    if (
      isHuman &&
      opts.toolName === 'unity_run_tests' &&
      result &&
      Number(result.failed || 0) > 0
    ) {
      return 1;
    }
    return 0;
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    if (isHuman) {
      process.stderr.write(`✗ [Monocle] ${opts.toolName} failed: ${msg}\n`);
    } else {
      process.stdout.write(
        `${JSON.stringify({ success: false, tool: opts.toolName, error: msg }, null, 2)}\n`
      );
    }
    return 1;
  } finally {
    runtime.dispose();
  }
}

function startMcpStdioServer(opts) {
  const projectRoot = resolveTargetUnityProjectRoot(opts.projectPath, __dirname);
  const runtime = new MonocleMcpRuntime({ projectRoot });

  /** @type {'ndjson' | 'content-length' | null} */
  let framingMode = null;
  let buffer = Buffer.alloc(0);

  const sendFrame = (payload) => {
    const json = JSON.stringify(payload);
    if (framingMode === 'content-length') {
      const byteLen = Buffer.byteLength(json, 'utf8');
      process.stdout.write(`Content-Length: ${byteLen}\r\n\r\n${json}`, 'utf8');
    } else {
      process.stdout.write(`${json}\n`, 'utf8');
    }
  };

  const sendResult = (id, result) => {
    sendFrame({
      jsonrpc: '2.0',
      id,
      result
    });
  };

  const sendError = (id, code, message, data) => {
    const errorObj = { code, message };
    if (data !== undefined) errorObj.data = data;
    sendFrame({
      jsonrpc: '2.0',
      id,
      error: errorObj
    });
  };

  const handleRpcMessage = async (msg) => {
    if (!msg || typeof msg !== 'object') return;
    const hasId = Object.prototype.hasOwnProperty.call(msg, 'id');
    const id = msg.id;
    const method = msg.method;
    const params = msg.params || {};

    // Notifications have no `id` and expect no response
    if (!hasId) {
      if (method === 'notifications/cancelled' || method === 'notifications/initialized') {
        return;
      }
      return;
    }

    try {
      switch (method) {
        case 'initialize': {
          const clientProto =
            typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
          const negotiatedProto = SUPPORTED_PROTOCOLS.has(clientProto)
            ? clientProto
            : DEFAULT_PROTOCOL_VERSION;

          sendResult(id, {
            protocolVersion: negotiatedProto,
            capabilities: {
              tools: {},
              resources: {},
              prompts: {}
            },
            serverInfo: {
              name: SERVER_NAME,
              version: SERVER_VERSION
            },
            instructions:
              'Monocle Unity MCP server: provides live Unity Editor refresh/compilation diagnostics, Console logs, NUnit EditMode/PlayMode test execution, UPM & OpenUPM package search/management, Force-Text Scene/Prefab YAML usage queries, .asmdef dependency validation, .meta-safe asset moves/deletes, Unity C# Style Guide & assembly namespace context (unity_get_style_guide), unified Roslyn/topology/Rigor verification (unity_verify_style), and Unity CLI Safe Mode diagnostics.'
          });
          return;
        }

        case 'ping': {
          sendResult(id, {});
          return;
        }

        case 'tools/list': {
          sendResult(id, {
            tools: runtime.getToolDefinitions()
          });
          return;
        }

        case 'tools/call': {
          const toolName = params.name;
          const toolArgs = params.arguments || {};
          if (!toolName || typeof toolName !== 'string') {
            sendError(id, -32602, "Missing 'name' in tools/call.");
            return;
          }

          try {
            const data = await runtime.callTool(toolName, toolArgs);
            sendResult(id, {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify(data, null, 2)
                }
              ],
              isError: false
            });
          } catch (toolErr) {
            sendResult(id, {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify(
                    {
                      error:
                        toolErr && toolErr.message
                          ? toolErr.message
                          : String(toolErr)
                    },
                    null,
                    2
                  )
                }
              ],
              isError: true
            });
          }
          return;
        }

        case 'resources/list': {
          sendResult(id, {
            resources: runtime.getResourceDefinitions()
          });
          return;
        }

        case 'resources/read': {
          const uri = params.uri;
          if (!uri || typeof uri !== 'string') {
            sendError(id, -32602, "Missing 'uri' in resources/read.");
            return;
          }
          sendResult(id, runtime.readResource(uri));
          return;
        }

        case 'prompts/list': {
          sendResult(id, { prompts: runtime.getPromptDefinitions() });
          return;
        }

        case 'prompts/get': {
          const promptName = params.name;
          if (!promptName || typeof promptName !== 'string') {
            sendError(id, -32602, "Missing 'name' in prompts/get.");
            return;
          }
          sendResult(id, runtime.getPrompt(promptName, params.arguments || {}));
          return;
        }

        default: {
          sendError(id, -32601, `Method not found: '${method}'.`);
          return;
        }
      }
    } catch (err) {
      sendError(
        id,
        -32603,
        err && err.message ? err.message : 'Internal MCP server error.'
      );
    }
  };

  const drainBuffer = () => {
    while (buffer.length > 0) {
      // Auto-detect framing on first non-whitespace byte if not yet locked
      if (!framingMode) {
        let idx = 0;
        while (idx < buffer.length && (buffer[idx] === 0x20 || buffer[idx] === 0x09 || buffer[idx] === 0x0d || buffer[idx] === 0x0a)) {
          idx++;
        }
        if (idx >= buffer.length) {
          buffer = Buffer.alloc(0);
          return;
        }
        if (idx > 0) {
          buffer = buffer.subarray(idx);
        }

        const headStr = buffer.subarray(0, Math.min(20, buffer.length)).toString('ascii');
        if (/^Content-Length:/i.test(headStr)) {
          framingMode = 'content-length';
        } else if (headStr.startsWith('{') || headStr.startsWith('[')) {
          framingMode = 'ndjson';
        } else if (buffer.length < 15 && 'content-length:'.startsWith(headStr.toLowerCase())) {
          // Wait for more header bytes
          return;
        } else {
          framingMode = 'ndjson';
        }
      }

      if (framingMode === 'content-length') {
        const sepIdx = buffer.indexOf('\r\n\r\n');
        const altSepIdx = sepIdx < 0 ? buffer.indexOf('\n\n') : -1;
        const headerEnd = sepIdx >= 0 ? sepIdx : altSepIdx;
        const sepLen = sepIdx >= 0 ? 4 : 2;
        if (headerEnd < 0) return;

        const headerText = buffer.subarray(0, headerEnd).toString('ascii');
        const m = /Content-Length:\s*(\d+)/i.exec(headerText);
        if (!m) {
          // Malformed frame header; drop past separator
          buffer = buffer.subarray(headerEnd + sepLen);
          continue;
        }

        const bodyBytes = Number(m[1]);
        const totalFrameLen = headerEnd + sepLen + bodyBytes;
        if (buffer.length < totalFrameLen) return;

        const jsonStr = buffer
          .subarray(headerEnd + sepLen, totalFrameLen)
          .toString('utf8');
        buffer = buffer.subarray(totalFrameLen);

        try {
          const parsed = JSON.parse(jsonStr);
          if (Array.isArray(parsed)) {
            for (const item of parsed) void handleRpcMessage(item);
          } else {
            void handleRpcMessage(parsed);
          }
        } catch (err) {
          sendError(null, -32700, `JSON parse error: ${err.message}`);
        }
      } else {
        const nlIdx = buffer.indexOf(0x0a); // '\n'
        if (nlIdx < 0) return;

        const lineStr = buffer.subarray(0, nlIdx).toString('utf8').trim();
        buffer = buffer.subarray(nlIdx + 1);
        if (!lineStr) continue;

        try {
          const parsed = JSON.parse(lineStr);
          if (Array.isArray(parsed)) {
            for (const item of parsed) void handleRpcMessage(item);
          } else {
            void handleRpcMessage(parsed);
          }
        } catch (err) {
          sendError(null, -32700, `JSON parse error: ${err.message}`);
        }
      }
    }
  };

  process.stdin.on('data', (chunk) => {
    buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
    drainBuffer();
  });

  const shutdown = () => {
    runtime.dispose();
    process.exit(0);
  };

  process.stdin.on('end', shutdown);
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (require.main === module) {
  const opts = parseCliArgv(process.argv.slice(2));
  if (opts.listTools || opts.toolName) {
    runOneShotCli(opts).then((code) => process.exit(code));
  } else {
    startMcpStdioServer(opts);
  }
}

module.exports = {
  SERVER_NAME,
  SERVER_VERSION,
  parseCliArgv,
  parseToolArgsFlexible,
  buildEffectiveToolArgs,
  runOneShotCli,
  startMcpStdioServer
};
