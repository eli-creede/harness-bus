import '../lib/isolate.mjs';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { resolveThread } = await import('../../core/threads/index.mjs');
const { saveProvider } = await import('../../core/providers/index.mjs');
const { appendReceipt, readAudits } = await import('../../core/records/index.mjs');
const { scopeArgs } = await import('../../daemon/guard.mjs');
const { systemOps } = await import('../../daemon/ops/system.mjs');
const { check } = await import('../lib/scheduler.mjs');

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const MONO_ROOT = dirname(dirname(ROOT));

console.log('\n=== security & audit ===\n');

const port = 19000 + Math.floor(Math.random() * 900);
const gw = spawn(process.execPath, [join(MONO_ROOT, 'packages', 'backend', 'src', 'server.mjs')], {
  env: { ...process.env, BACKEND_PORT: String(port) },
  stdio: ['ignore', 'ignore', 'ignore'],
});

try {
  for (let i = 0; i < 30; i++) {
    try {
      await fetch(`http://127.0.0.1:${port}/api/nope`);
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  const protectedPaths = ['/api/threads', '/api/providers', '/api/roles', '/api/receipts', '/api/audits'];
  let hostRejectedAll = true;
  for (const p of protectedPaths) {
    const code = await new Promise((resolve) => {
      http.get({ host: '127.0.0.1', port, path: p, headers: { host: 'external.example.test' } }, (r) => {
        r.resume();
        resolve(r.statusCode);
      });
    });
    if (code !== 403) hostRejectedAll = false;
  }
  check('SEC-01 non-local Host is refused with 403 across all 5 protected endpoints', hostRejectedAll);

  const csrfRes = await fetch(`http://127.0.0.1:${port}/api/providers`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://external.example.test' },
    body: JSON.stringify({ id: 'csrf' }),
  });
  check('CSRF cross-site Origin write is refused with 403', csrfRes.status === 403);
  check('gateway responses enforce application/json; charset=utf-8', /application\/json;\s*charset=utf-8/i.test(csrfRes.headers.get('content-type') ?? ''));
} finally {
  gw.kill();
  await new Promise((r) => gw.once('exit', r));
}

const rootA = mkdtempSync(join(tmpdir(), 'sec-wsA-'));
const rootB = mkdtempSync(join(tmpdir(), 'sec-wsB-'));
const resA = await resolveThread({ cwd: rootA, topic: 'coder', cli: 'codex' });
const resB = await resolveThread({ cwd: rootB, topic: 'coder', cli: 'codex' });
const wsA = resA.thread.workspaceId;

appendReceipt(
  resA.key,
  { sessionId: 'sA', metrics: { jobId: 'jA', outcome: 'done', durationMs: 420, tokens: { input: 100, output: 50 } } },
  'implement feature A',
  'ev-1',
  { taskId: 'tA', attempt: 1, caller: 'user' },
);
appendReceipt(
  resB.key,
  { sessionId: 'sB', metrics: { jobId: 'jB', outcome: 'done', durationMs: 310, tokens: { input: 80, output: 40 } } },
  'internal prompt of workspace B',
  'ev-2',
  { taskId: 'tB', attempt: 1, caller: 'user' },
);

const sys = systemOps({ protocol: 3, startedAt: 'now', idleInstanceMs: 1000, shutdown: async () => {} });
const scopedA = sys.receipts({ limit: 50, workspace: wsA }).receipts;
check('SEC-02 receipts query scoped by workspace returns only that workspace records (0 cross-workspace leak)', scopedA.length === 1 && scopedA[0].agent === resA.key);

const deniedOps = ['provider.save', 'provider.remove', 'role.save', 'thread.remove', 'daemon.shutdown', 'audits'];
const allDeniedBlocked = deniedOps.every((op) => {
  try {
    scopeArgs(op, { callerAgent: resA.key, thread: resA.key });
    return false;
  } catch {
    return true;
  }
});
check('SEC-03 & SEC-08 managed child agent is blocked from provider/role/thread-delete/shutdown/audits ops', allDeniedBlocked);

let cmdInjBlocked = false;
try {
  saveProvider({ id: 'bad-cmd', name: 'Bad', endpoints: { openai: 'https://api.example.test/v1' }, apiKey: '!echo key', models: ['m1'] });
} catch (err) {
  cmdInjBlocked = /must not start with "!"/.test(err.message);
}
check('Injection-1: apiKey starting with "!" (command prefix) is refused', cmdInjBlocked);

let pathEscBlocked = false;
try {
  scopeArgs('run', { caller: 'user', thread: resA.key, cwd: '../outside-dir', prompt: 'hi' });
} catch (err) {
  pathEscBlocked = /escapes workspace root/.test(err.message);
}
check('Injection-2: cwd escaping workspace root ("../outside-dir") is refused', pathEscBlocked);

let childOutsideBlocked = false;
try {
  scopeArgs('thread.resolve', { callerAgent: resA.key, cwd: rootB, topic: 'escape-ws' });
} catch (err) {
  childOutsideBlocked = /escapes workspace root/.test(err.message);
}
let childCrossCancelBlocked = false;
try {
  scopeArgs('thread.cancel', { callerAgent: resA.key, thread: resB.key });
} catch (err) {
  childCrossCancelBlocked = /outside its workspace/.test(err.message);
}
check('SEC-03b: managed child agent cannot create threads or cancel tasks outside its own workspace', childOutsideBlocked && childCrossCancelBlocked);

function collectFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...collectFiles(p));
    else if (/\.(ts|tsx|js|jsx|html)$/.test(name)) out.push(p);
  }
  return out;
}
const webFiles = collectFiles(join(MONO_ROOT, 'packages', 'web', 'src'));
const rawHtmlHits = webFiles.filter((f) => /dangerouslySetInnerHTML|\.innerHTML\s*=/.test(readFileSync(f, 'utf8')));
check('Injection-3 (XSS): web frontend source contains zero raw HTML injection sinks', rawHtmlHits.length === 0);

const recA = scopedA[0];
check(
  'SEC-07 receipt preserves caller, agent, status, durationMs and token usage',
  recA.caller === 'user' && recA.agent === resA.key && recA.status === 'done' && recA.durationMs === 420 && recA.tokens?.input === 100,
);

const audits = readAudits(50);
check(
  'SEC-07 rejected unauthorized calls are recorded in audit.jsonl with actor, op and denied status',
  audits.length >= 6 &&
    audits.every((a) => a.status === 'denied' && Boolean(a.ts) && Boolean(a.actor) && Boolean(a.op)) &&
    audits.some((a) => a.op === 'provider.save' && a.actor === `agent:${resA.key}`),
);

const m = sys.metrics({ windowSec: 300 });
check(
  'Observability: metrics expose invocation counters by agent/status, P95 duration and Prometheus format',
  m.invocations[`${resA.key}|done`] === 1 && m.p95DurationMs >= 310 && new RegExp(`agent_invocations_total\\{agent="${resA.key}",status="done"\\} 1`).test(m.prometheus),
);
check(
  'Alerting: repeated unauthorized calls trigger 3-part alert into FIRING state with action',
  m.alert.state === 'FIRING' && m.alert.recentDenied >= 6 && /notify-maintainer/.test(m.alert.action) && /system_alert_firing 1/.test(m.prometheus),
);

console.log(process.exitCode ? '\n=> ✗ SECURITY & AUDIT BROKEN' : '\n=> ✓ SECURITY & AUDIT OK');
process.exitCode = process.exitCode ?? 0;
