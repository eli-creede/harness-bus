/**
 * End-to-end test of the standalone stdio MCP server (`mcp/server.mjs`) and the upgraded `instance.create` /
 * `provider.list` dispatcher flow, isolated in a private temp data directory and private daemon pipe.
 */

import '../lib/isolate.mjs';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { check } from '../lib/scheduler.mjs';

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const tmp = mkdtempSync(join(tmpdir(), 'agentd-mcp-srv-'));
const dataDir = join(tmp, 'data');
const workDir = join(tmp, 'bench-repo');
mkdirSync(workDir, { recursive: true });

const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\agentd-mcp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}` : join(tmp, 'agentd.sock');
const env = {
  ...process.env,
  AGENTD_DATA_DIR: dataDir,
  AGENTD_PROVIDERS_FILE: join(dataDir, 'global', 'providers.json'),
  AGENTD_PRESETS_FILE: join(dataDir, 'global', 'presets.json'),
  ...(process.platform === 'win32' ? { AGENTD_PIPE: pipe } : { AGENTD_PIPE: pipe }),
};

console.log('\n=== MCP orchestration server ===\n');

// Seed a global provider inside the isolated data dir to verify secret scrubbing + instance binding
process.env.AGENTD_DATA_DIR = dataDir;
process.env.AGENTD_PROVIDERS_FILE = env.AGENTD_PROVIDERS_FILE;
const { saveProvider } = await import('../../core/pool/providers.mjs');
const { scopeArgs } = await import('../../daemon/guard.mjs');
const SECRET_KEY = 'sk-test-benchmark-key-998877';
saveProvider({
  id: 'bench-gw',
  name: 'Benchmark Gateway',
  apiKey: SECRET_KEY,
  endpoints: { openai: 'https://api.bench.test/v1', anthropic: 'https://api.bench.test/anthropic' },
  models: ['model-alpha', 'model-beta'],
});

// Verify guard rules for built-in dispatcher: provider.list is allowed, provider.save remains denied
let listAllowed = true;
try {
  scopeArgs('provider.list', { caller: 'dispatcher', project: 'p1' });
} catch {
  listAllowed = false;
}
check('built-in dispatcher may read desensitized provider.list', listAllowed);

let saveBlocked = false;
try {
  scopeArgs('provider.save', { caller: 'dispatcher', project: 'p1' });
} catch {
  saveBlocked = true;
}
check('built-in dispatcher is still denied provider.save', saveBlocked);

// Spawn MCP server over stdio
function startMcp(extraArgs = []) {
  const child = spawn(process.execPath, [join(ROOT, 'mcp', 'server.mjs'), ...extraArgs], {
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let buf = Buffer.alloc(0);
  const waiters = new Map();
  let nextId = 1;

  child.stdout.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length > 0) {
      let s = 0;
      while (s < buf.length && (buf[s] === 0x0d || buf[s] === 0x0a || buf[s] === 0x20)) s += 1;
      if (s > 0) buf = buf.subarray(s);
      if (!buf.length) break;

      if (buf.subarray(0, 15).toString('ascii').toLowerCase() === 'content-length:') {
        const idx = buf.indexOf('\r\n\r\n');
        if (idx < 0) break;
        const m = /content-length:\s*(\d+)/i.exec(buf.subarray(0, idx).toString('ascii'));
        const len = Number(m[1]);
        if (buf.length < idx + 4 + len) break;
        const msg = JSON.parse(buf.subarray(idx + 4, idx + 4 + len).toString('utf8'));
        buf = buf.subarray(idx + 4 + len);
        waiters.get(msg.id)?.({ msg, framing: 'header' });
        waiters.delete(msg.id);
        continue;
      }
      const nl = buf.indexOf(0x0a);
      if (nl < 0) break;
      const line = buf.subarray(0, nl).toString('utf8').trim();
      buf = buf.subarray(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      waiters.get(msg.id)?.({ msg, framing: 'line' });
      waiters.delete(msg.id);
    }
  });

  const rpc = (method, params = {}, framing = 'line') => {
    const id = nextId++;
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params });
    const p = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`MCP ${method} timed out`)), 20_000);
      waiters.set(id, (res) => {
        clearTimeout(t);
        resolve(res);
      });
    });
    if (framing === 'header') {
      child.stdin.write(`Content-Length: ${Buffer.byteLength(payload, 'utf8')}\r\n\r\n${payload}`);
    } else {
      child.stdin.write(`${payload}\n`);
    }
    return p;
  };

  return { child, rpc };
}

const mcp = startMcp();
try {
  // 1. Handshake (line framing) & Content-Length framing compatibility
  const initRes = await mcp.rpc('initialize', { protocolVersion: '2025-03-26', clientInfo: { name: 'test', version: '1.0' } }, 'line');
  check('initialize answers in matching line framing', initRes.framing === 'line' && initRes.msg.result?.serverInfo?.name === 'speclock-agentd');

  const listHeader = await mcp.rpc('tools/list', {}, 'header');
  const toolNames = (listHeader.msg.result?.tools ?? []).map((t) => t.name);
  check('Content-Length framing works and tools/list exposes all 18 orchestration tools', listHeader.framing === 'header' && toolNames.length === 18 && toolNames.includes('agent_overview') && toolNames.includes('agent_wait_any') && toolNames.includes('agent_run'), toolNames.join(','));

  // 2. Catalog inspection & zero secret leakage
  const cat = await mcp.rpc('tools/call', { name: 'agent_catalog', arguments: {} });
  const catText = cat.msg.result?.content?.[0]?.text ?? '';
  check('agent_catalog lists provider models, benchmark-evolution preset and templates without leaking API key', catText.includes('bench-gw') && catText.includes('model-alpha') && catText.includes('benchmark-evolution') && catText.includes('benchmark-contestant') && !catText.includes(SECRET_KEY), catText.slice(0, 200));

  // 3. Create benchmark project & configured executors (including mcode with global provider!)
  const projCreated = await mcp.rpc('tools/call', {
    name: 'agent_project_create',
    arguments: { id: 'xiaonuo-bench', name: 'Xiaonuo Benchmark', root: workDir, preset: 'benchmark-evolution' },
  });
  check('agent_project_create creates benchmark-evolution project', /Created project "xiaonuo-bench"/.test(projCreated.msg.result?.content?.[0]?.text ?? ''), JSON.stringify(projCreated.msg));

  // Parallel tool calls in the same turn (simulating master agent creating 3 seats concurrently)
  const [c1, c2, c3] = await Promise.all([
    mcp.rpc('tools/call', {
      name: 'agent_instance_create',
      arguments: { id: 'runner-codex', type: 'codex', template: 'benchmark-contestant', provider: 'bench-gw', model: 'model-alpha' },
    }),
    mcp.rpc('tools/call', {
      name: 'agent_instance_create',
      arguments: { id: 'runner-mcode', type: 'mcode', template: 'benchmark-contestant', provider: 'bench-gw', model: 'model-beta' },
    }),
    mcp.rpc('tools/call', {
      name: 'agent_instance_create',
      arguments: { id: 'judge-1', type: 'claude', template: 'benchmark-judge', provider: 'bench-gw', model: 'model-alpha' },
    }),
  ]);
  check('parallel agent_instance_create binds global provider, model and template (mcode included)', [c1, c2, c3].every((r) => !r.msg.result?.isError && /bench-gw\/model-/.test(r.msg.result?.content?.[0]?.text ?? '')), JSON.stringify([c1.msg.result, c2.msg.result, c3.msg.result]));

  // Path escape is refused
  const escaped = await mcp.rpc('tools/call', {
    name: 'agent_instance_create',
    arguments: { id: 'bad', type: 'dsh', dir: '../outside' },
  });
  check('agent_instance_create refuses directory traversal outside project root', escaped.msg.result?.isError === true && /outside/.test(escaped.msg.result?.content?.[0]?.text ?? ''));

  // Update (including in-place CLI type switch!), overview, wait_any, queue clear, stop project, remove instance
  const upd = await mcp.rpc('tools/call', {
    name: 'agent_instance_update',
    arguments: { agent: 'runner-codex', type: 'dsh', provider: 'bench-gw', model: 'model-beta' },
  });
  check('agent_instance_update switches CLI type in-place (codex -> dsh) and bound provider model', !upd.msg.result?.isError && /\[dsh\].*bench-gw\/model-beta/.test(upd.msg.result?.content?.[0]?.text ?? ''), upd.msg.result?.content?.[0]?.text);

  const badRetype = await mcp.rpc('tools/call', {
    name: 'agent_instance_update',
    arguments: { agent: 'runner-codex', type: 'agy' },
  });
  check('agent_instance_update refuses switching to a CLI incompatible with the bound custom provider', badRetype.msg.result?.isError === true && /cannot use another provider/.test(badRetype.msg.result?.content?.[0]?.text ?? ''));

  const overview = await mcp.rpc('tools/call', { name: 'agent_overview', arguments: {} });
  const ovText = overview.msg.result?.content?.[0]?.text ?? '';
  check('agent_overview summarizes all project seats in one view', !overview.msg.result?.isError && ovText.includes('runner-codex [dsh · bench-gw/model-beta]') && ovText.includes('judge-1 [claude · bench-gw/model-alpha]'), ovText);

  const idleWait = await mcp.rpc('tools/call', { name: 'agent_wait_any', arguments: { timeout: '1s' } });
  check('agent_wait_any returns immediately when no jobs are active', /No active or queued jobs/.test(idleWait.msg.result?.content?.[0]?.text ?? ''));

  const instList = await mcp.rpc('tools/call', { name: 'agent_instances', arguments: {} });
  const instText = instList.msg.result?.content?.[0]?.text ?? '';
  check('agent_instances auto-selects sole project and shows all 3 configured seats', instText.includes('runner-codex') && instText.includes('runner-mcode') && instText.includes('judge-1'));

  const qClear = await mcp.rpc('tools/call', { name: 'agent_queue', arguments: { agent: 'runner-codex', action: 'clear' } });
  check('agent_queue clear succeeds cleanly', !qClear.msg.result?.isError && /Cleared 0/.test(qClear.msg.result?.content?.[0]?.text ?? ''));

  const stopped = await mcp.rpc('tools/call', { name: 'agent_project_stop', arguments: {} });
  check('agent_project_stop stops project processes cleanly', !stopped.msg.result?.isError && /Stopped project/.test(stopped.msg.result?.content?.[0]?.text ?? ''));

  const removed = await mcp.rpc('tools/call', { name: 'agent_instance_remove', arguments: { agent: 'runner-mcode' } });
  check('agent_instance_remove removes executor cleanly', !removed.msg.result?.isError && /Removed executor/.test(removed.msg.result?.content?.[0]?.text ?? ''));

  // Verify --lock-project enforcement
  const locked = startMcp(['--project', 'xiaonuo-bench', '--lock-project']);
  try {
    const cross = await locked.rpc('tools/call', { name: 'agent_instances', arguments: { project: 'other-proj' } });
    check('--lock-project refuses cross-project access', cross.msg.result?.isError === true && /locked to project/.test(cross.msg.result?.content?.[0]?.text ?? ''));
  } finally {
    locked.child.stdin.end();
  }
} finally {
  mcp.child.stdin.end();
  // Shut down the isolated daemon cleanly
  const { connect } = await import('../../client/index.mjs');
  const c = await connect({ spawnOnDemand: false }).catch(() => null);
  if (c) {
    await c.call('daemon.shutdown', { force: true }).catch(() => {});
    c.close();
  }
  await new Promise((r) => setTimeout(r, 250));
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {}
}

console.log(process.exitCode ? '\n=> ✗ MCP SERVER BROKEN' : '\n=> ✓ MCP SERVER OK');
process.exit(process.exitCode ?? 0);
