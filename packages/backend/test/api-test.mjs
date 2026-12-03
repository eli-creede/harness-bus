import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = 18000 + Math.floor(Math.random() * 1000);
const BASE = `http://127.0.0.1:${PORT}`;
let failed = false;
const check = (label, ok, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? `  (${detail})` : ''}`);
  if (!ok) failed = true;
};

console.log('\n=== backend API ===\n');

const server = spawn(process.execPath, [fileURLToPath(new URL('../src/server.mjs', import.meta.url))], {
  env: { ...process.env, BACKEND_PORT: String(PORT) },
  stdio: ['ignore', 'ignore', 'inherit'],
});

const api = async (method, path, body, headers = {}) => {
  const r = await fetch(BASE + path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json().catch(() => null) };
};

const wsRoot = mkdtempSync(join(tmpdir(), 'backend-ws-'));

try {
  for (let i = 0; i < 40; i++) {
    try {
      await fetch(BASE + '/api/health');
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 150));
    }
  }

  const health = await api('GET', '/api/health');
  check('GET /api/health answers', health.status === 200 && health.body?.ok === true);

  const list0 = await api('GET', '/api/threads');
  check('GET /api/threads returns workspaces, threads, types, limits', list0.status === 200 && Array.isArray(list0.body.workspaces) && list0.body.limits?.maxProcesses > 0);

  const unknown = await api('GET', '/api/nope');
  check('unknown route is 404', unknown.status === 404);

  const badHost = await new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port: PORT, path: '/api/threads', headers: { host: 'evil.example.com' } }, (r) => {
      r.resume();
      resolve(r.statusCode);
    });
  });
  check('non-local Host is refused', badHost === 403);

  const badOrigin = await api('POST', '/api/threads', { cwd: wsRoot, topic: 'csrf' }, { origin: 'https://evil.example.com' });
  check('cross-site POST is refused', badOrigin.status === 403);

  const created = await api('POST', '/api/threads', { cwd: wsRoot, topic: 'api-check', cli: 'codex', role: 'reviewer' });
  check('POST /api/threads creates named thread on demand', created.status === 200 && created.body?.created === true && created.body?.thread?.topic === 'api-check');
  const key = created.body.key;

  const esc = await api('POST', '/api/threads', { cwd: wsRoot, topic: 'esc', dir: '..', cli: 'codex' });
  check('dir escaping workspace root is refused (4xx)', esc.status === 400 && /escapes/.test(esc.body.error));

  const noPrompt = await api('POST', `/api/threads/${encodeURIComponent(key)}/run`, {});
  check('run without prompt is 400', noPrompt.status === 400);

  const patched = await api('PATCH', `/api/threads/${encodeURIComponent(key)}`, { role: 'coder', type: 'dsh' });
  check('PATCH /api/threads/:key updates role and switches CLI', patched.status === 200 && patched.body?.role === 'coder' && patched.body?.type === 'dsh');

  const ac = new AbortController();
  const sse = await fetch(BASE + '/api/events', { signal: ac.signal });
  check('GET /api/events opens an SSE event stream', sse.status === 200 && /event-stream/.test(sse.headers.get('content-type')));
  ac.abort();

  const rolesRes = await api('GET', '/api/roles');
  check('GET /api/roles returns built-in roles', rolesRes.status === 200 && rolesRes.body.roles.some((r) => r.id === 'reviewer'));

  const saveRole = await api('PUT', '/api/roles/custom-gw', { name: 'Custom GW', role: 'test role', prompt: 'rules' });
  check('PUT /api/roles/:id saves custom role', saveRole.status === 200 && saveRole.body?.id === 'custom-gw');
  const delRole = await api('DELETE', '/api/roles/custom-gw');
  check('DELETE /api/roles/:id removes custom role', delRole.status === 200);

  const KEY = 'sk-test-api-0123456789';
  const provId = `api${Date.now().toString(36)}`;
  const saved = await api('POST', '/api/providers', { id: provId, name: 'api test', apiKey: KEY, endpoints: { openai: 'https://api.example.test/v1' }, models: ['m1'] });
  check('POST /api/providers saves one without echoing key', saved.status === 200 && saved.body?.id === provId && saved.body?.keyHint === '…6789');

  const plist = await api('GET', '/api/providers');
  check('GET /api/providers omits literal key', plist.status === 200 && !JSON.stringify(plist.body).includes(KEY));

  const badKey = await api('POST', '/api/providers', { id: provId, apiKey: '!rm -rf', endpoints: { openai: 'https://x.test/v1' }, models: ['m1'] });
  check('apiKey starting with ! is refused', badKey.status === 400);

  const delp = await api('DELETE', `/api/providers/${provId}`);
  check('DELETE /api/providers/:id removes it', delp.status === 200);

  const delTh = await api('DELETE', `/api/threads/${encodeURIComponent(key)}`);
  check('DELETE /api/threads/:key removes thread', delTh.status === 200);
} finally {
  server.kill();
  rmSync(wsRoot, { recursive: true, force: true });
}

console.log(failed ? '\n=> ✗ BACKEND BROKEN' : '\n=> ✓ BACKEND OK');
process.exit(failed ? 1 : 0);
