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
const SERVER_VERSION = '0.7.0';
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
    toolArgsJson: '{}'
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--project-path' && i + 1 < argv.length) {
      opts.projectPath = argv[++i];
    } else if (arg.startsWith('--project-path=')) {
      opts.projectPath = arg.slice('--project-path='.length);
    } else if (arg === '--list-tools') {
      opts.listTools = true;
    } else if (arg === '--tool' && i + 1 < argv.length) {
      opts.toolName = argv[++i];
    } else if (arg.startsWith('--tool=')) {
      opts.toolName = arg.slice('--tool='.length);
    } else if (arg === '--args' && i + 1 < argv.length) {
      opts.toolArgsJson = argv[++i];
    } else if (arg.startsWith('--args=')) {
      opts.toolArgsJson = arg.slice('--args='.length);
    }
  }
  return opts;
}

async function runOneShotCli(opts) {
  const projectRoot = resolveTargetUnityProjectRoot(opts.projectPath, __dirname);
  const runtime = new MonocleMcpRuntime({ projectRoot });

  try {
    if (opts.listTools) {
      process.stdout.write(
        `${JSON.stringify({ server: SERVER_NAME, version: SERVER_VERSION, projectRoot, tools: runtime.getToolDefinitions() }, null, 2)}\n`
      );
      return 0;
    }

    let parsedArgs = {};
    if (opts.toolArgsJson) {
      parsedArgs = JSON.parse(opts.toolArgsJson);
    }

    const result = await runtime.callTool(opts.toolName, parsedArgs);
    process.stdout.write(`${JSON.stringify({ success: true, tool: opts.toolName, data: result }, null, 2)}\n`);
    return 0;
  } catch (err) {
    process.stdout.write(
      `${JSON.stringify({ success: false, tool: opts.toolName, error: err && err.message ? err.message : String(err) }, null, 2)}\n`
    );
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
  runOneShotCli,
  startMcpStdioServer
};
