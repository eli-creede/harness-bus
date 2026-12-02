import { CLI_CFG, DEFAULT_PROTOCOL, SERVER_INFO } from './config.mjs';
import { closeDaemon } from './context.mjs';
import { activeTools } from './tools/index.mjs';

export async function handleRpcMessage(msg, cfg = CLI_CFG) {
  if (!msg || typeof msg !== 'object') return null;
  if (msg.id === undefined || msg.id === null) return null;

  try {
    if (msg.method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion: msg.params?.protocolVersion || DEFAULT_PROTOCOL,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      };
    }
    if (msg.method === 'ping') {
      return { jsonrpc: '2.0', id: msg.id, result: {} };
    }
    if (msg.method === 'tools/list') {
      const visible = activeTools(cfg);
      return {
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          tools: visible.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
        },
      };
    }
    if (msg.method === 'tools/call') {
      if (cfg.callerAgent && cfg.maxDepth <= 1) {
        return {
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            isError: true,
            content: [
              {
                type: 'text',
                text: `Nested cross-CLI delegation is disabled inside executor "${cfg.callerAgent}" (maxDepth=${cfg.maxDepth}). Complete the task directly or configure --max-depth 2 on harness-bus.`,
              },
            ],
          },
        };
      }
      const name = msg.params?.name;
      const visible = activeTools(cfg);
      const tool = visible.find((t) => t.name === name);
      if (!tool) {
        return { jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: `unknown or unexposed tool "${name}" (mode=${cfg.mode})` } };
      }
      try {
        const res = await tool.handler(msg.params?.arguments ?? {}, cfg);
        return { jsonrpc: '2.0', id: msg.id, result: res };
      } catch (err) {
        return {
          jsonrpc: '2.0',
          id: msg.id,
          result: { isError: true, content: [{ type: 'text', text: err?.message ?? String(err) }] },
        };
      }
    }
    return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `method not found: ${msg.method}` } };
  } catch (err) {
    return { jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: err?.message ?? String(err) } };
  }
}

export function startStdioServer(input = process.stdin, output = process.stdout) {
  let raw = Buffer.alloc(0);
  let inflight = 0;
  let ended = false;

  const maybeExit = () => {
    if (!ended || inflight > 0) return;
    closeDaemon();
    process.exit(0);
  };

  const writeReply = (payload, mode) => {
    if (!payload) return;
    const body = JSON.stringify(payload);
    if (mode === 'header') {
      const bytes = Buffer.byteLength(body, 'utf8');
      output.write(`Content-Length: ${bytes}\r\n\r\n${body}`);
    } else {
      output.write(`${body}\n`);
    }
  };

  const dispatchOne = (text, mode) => {
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    inflight += 1;
    Promise.resolve(handleRpcMessage(msg))
      .then((reply) => writeReply(reply, mode))
      .finally(() => {
        inflight -= 1;
        maybeExit();
      });
  };

  input.on('data', (chunk) => {
    raw = Buffer.concat([raw, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8')]);
    while (raw.length > 0) {
      let trimStart = 0;
      while (trimStart < raw.length && (raw[trimStart] === 0x0d || raw[trimStart] === 0x0a || raw[trimStart] === 0x20 || raw[trimStart] === 0x09)) {
        trimStart += 1;
      }
      if (trimStart > 0) raw = raw.subarray(trimStart);
      if (!raw.length) break;

      if (raw.subarray(0, 15).toString('ascii').toLowerCase() === 'content-length:') {
        const sepIdx = raw.indexOf('\r\n\r\n');
        const altIdx = sepIdx < 0 ? raw.indexOf('\n\n') : -1;
        const headerEnd = sepIdx >= 0 ? sepIdx : altIdx;
        const delimLen = sepIdx >= 0 ? 4 : 2;
        if (headerEnd < 0) break;
        const header = raw.subarray(0, headerEnd).toString('ascii');
        const m = /content-length:\s*(\d+)/i.exec(header);
        if (!m) {
          raw = raw.subarray(headerEnd + delimLen);
          continue;
        }
        const byteLen = Number(m[1]);
        const frameEnd = headerEnd + delimLen + byteLen;
        if (raw.length < frameEnd) break;
        const bodyText = raw.subarray(headerEnd + delimLen, frameEnd).toString('utf8');
        raw = raw.subarray(frameEnd);
        dispatchOne(bodyText, 'header');
        continue;
      }

      const nl = raw.indexOf(0x0a);
      if (nl < 0) break;
      const line = raw.subarray(0, nl).toString('utf8').trim();
      raw = raw.subarray(nl + 1);
      if (line) dispatchOne(line, 'line');
    }
  });

  input.on('end', () => {
    ended = true;
    maybeExit();
  });
}
