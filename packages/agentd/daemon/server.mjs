import { existsSync, mkdirSync, unlinkSync } from 'node:fs';
import net from 'node:net';
import { dirname } from 'node:path';
import { atomicWriteJson } from '../core/base/index.mjs';
import { addClient, dropClient } from './events.mjs';

const MAX_LINE = 32 * 1024 * 1024;

function safeWrite(sock, payload) {
  if (!sock || sock.destroyed || !sock.writable) return;
  try {
    sock.write(JSON.stringify(payload) + '\n');
  } catch {
  }
}

function probeUnixSocket(pipe, timeoutMs = 500) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ path: pipe });
    let settled = false;
    const finish = (alive) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.destroy();
      resolve(alive);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    sock.once('connect', () => finish(true));
    sock.once('error', () => finish(false));
  });
}

export function startServer({ ops, scopeArgs, pipe, port, endpointFile, info, onListening, log }) {
  const stats = { connections: 0, lastActivity: Date.now() };

  const server = net.createServer((sock) => {
    stats.connections += 1;
    addClient(sock);
    stats.lastActivity = Date.now();
    let buf = '';
    sock.setEncoding('utf8');

    sock.on('data', (chunk) => {
      buf += chunk;
      // a client that never ends a line would grow this without limit
      if (buf.length > MAX_LINE) {
        sock.destroy();
        return;
      }
      let i;
      while ((i = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          safeWrite(sock, { ok: false, error: 'invalid json' });
          continue;
        }
        stats.lastActivity = Date.now();
        const op = ops[msg.op];
        if (!op) {
          safeWrite(sock, { id: msg.id, ok: false, error: `unknown op: ${msg.op}` });
          continue;
        }
        Promise.resolve()
          .then(() => op(scopeArgs(msg.op, msg.args ?? {}), sock))
          .then((result) => safeWrite(sock, { id: msg.id, ok: true, result }))
          .catch((err) => safeWrite(sock, { id: msg.id, ok: false, error: err?.message ?? String(err) }));
      }
    });

    let gone = false;
    const cleanup = () => {
      if (gone) return;
      gone = true;
      stats.connections = Math.max(0, stats.connections - 1);
      dropClient(sock);
    };
    sock.on('close', cleanup);
    sock.on('error', cleanup);
  });

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      log('another agentd is already listening; exiting');
      process.exit(0);
    }
    log('server error:', err.message);
    process.exit(1);
  });

  const endpoint = port ? `127.0.0.1:${port}` : pipe;
  const listen = () => {
    server.listen(port ?? pipe, () => {
      try {
        atomicWriteJson(endpointFile, { ...info, transport: port ? 'tcp' : 'pipe', path: port ? undefined : pipe, port: port ?? undefined, pid: process.pid, endpoint });
      } catch (err) {
        log('could not publish endpoint file:', err.message);
      }
      onListening(endpoint);
    });
  };

  if (!port && process.platform !== 'win32') {
    mkdirSync(dirname(pipe), { recursive: true });
    if (existsSync(pipe)) {
      probeUnixSocket(pipe).then((alive) => {
        if (alive) {
          log('another agentd is already listening; exiting');
          process.exit(0);
        }
        try {
          unlinkSync(pipe);
        } catch {
        }
        listen();
      });
    } else {
      listen();
    }
  } else {
    listen();
  }

  return { stats };
}
