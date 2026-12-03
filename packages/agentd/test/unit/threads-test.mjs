import '../lib/isolate.mjs';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { pool } = await import('../../core/pool/index.mjs');
const { initThreads, listWorkspaces, removeThread, resetThreadsForTest, resolveThread, sweepIdle, updateThread } = await import('../../core/threads/index.mjs');
const { runOps } = await import('../../daemon/ops/run.mjs');
const { check } = await import('../lib/scheduler.mjs');

console.log('\n=== core/threads & runOps ===\n');

const tmp = mkdtempSync(join(tmpdir(), 'hbus-threads-test-'));
const ws1 = join(tmp, 'app-alpha');
const ws2 = join(tmp, 'app-beta');
mkdirSync(ws1, { recursive: true });
mkdirSync(ws2, { recursive: true });

try {
  // 1. Named thread with Chinese topic creates stably & reuses across calls
  const r1 = await resolveThread({ cwd: ws1, topic: '鉴权模块', cli: 'codex', role: 'reviewer' });
  const r2 = await resolveThread({ cwd: ws1, topic: '鉴权模块' });
  check('Chinese topic creates a persistent named thread and reuses it on repeat calls', r1.created === true && r2.created === false && r1.key === r2.key && r2.thread.topic === '鉴权模块');

  // 2. Concurrent resolveThread for the same topic does not race or create duplicates
  const [c1, c2] = await Promise.all([
    resolveThread({ cwd: ws1, topic: 'payment-fix', cli: 'claude' }),
    resolveThread({ cwd: ws1, topic: 'payment-fix', cli: 'claude' }),
  ]);
  check('concurrent resolveThread calls serialize cleanly without duplicate threads', c1.key === c2.key && (c1.created !== c2.created));

  // 3. No topic creates distinct ephemeral threads for concurrent runs
  const [e1, e2] = await Promise.all([
    resolveThread({ cwd: ws1, cli: 'dsh' }),
    resolveThread({ cwd: ws1, cli: 'dsh' }),
  ]);
  check('omitting topic creates independent ephemeral threads', e1.key !== e2.key && e1.thread.ephemeral && e2.thread.ephemeral);

  // 4. Role preference picks default CLI when cli is omitted
  const byRole = await resolveThread({ cwd: ws2, topic: 'arch-review', role: 'architect' });
  check('role preferred CLI is used when cli is omitted', byRole.thread.type === 'claude' && byRole.thread.role === 'architect');

  // 5. Restart persistence: named threads AND recent ephemeral threads reload for dashboard inspection
  resetThreadsForTest();
  initThreads();
  const reloaded = listWorkspaces({ cwd: ws1 });
  const names = reloaded[0]?.threads.map((t) => t.topic) ?? [];
  const epCount = reloaded[0]?.threads.filter((t) => t.ephemeral).length ?? 0;
  check('initThreads restores named threads and keeps recent ephemeral review threads for dashboard review', names.includes('鉴权模块') && names.includes('payment-fix') && epCount === 2, JSON.stringify({ names, epCount }));

  // 6. Soft waitMs timeout transitions gracefully to async without cancelling background task
  const ops = runOps({});
  const stub = pool.get(r1.key);
  let resolveRun;
  let cancelCalled = false;
  stub.startPrompt = () => ({
    jobId: 'job-soft-1',
    ahead: 0,
    done: new Promise((resolve) => {
      resolveRun = resolve;
    }),
  });
  stub.cancel = () => {
    cancelCalled = true;
  };
  stub.tail = () => ({ jobId: 'job-soft-1', running: true, phase: 'tool', elapsedMs: 50, idleMs: 10, toolCalls: 1, openTools: 1, openToolMs: 10, openToolSummary: 'read', lastTool: 'read', recentTools: [] });

  const timed = await ops.run({ thread: r1.key, prompt: 'long task', waitMs: 40 });
  check('soft waitMs timeout returns running jobId without cancelling background run', timed.timedOut === true && timed.running === true && timed.jobId === 'job-soft-1' && !cancelCalled);

  // 7. wait() resolves immediately on job.done event
  const waiting = ops.wait({ jobIds: ['job-soft-1'], timeoutMs: 2000, stallWarnMs: 0 });
  await new Promise((r) => setTimeout(r, 15));
  resolveRun({ text: 'all done', sessionId: 's-new', metrics: { jobId: 'job-soft-1', outcome: 'done', durationMs: 60 } });
  const waited = await waiting;
  check('wait returns done immediately when background job finishes', waited.reason === 'done' && waited.jobId === 'job-soft-1');

  // 8. Cross-CLI delegation depth limit & cycle guard
  Object.defineProperty(stub, 'run', { value: { jobId: 'parent-job', callDepth: 1, callChain: [r1.key] }, configurable: true });
  let depthBlocked = false;
  try {
    await ops.run({ thread: c1.key, prompt: 'recurse', callerAgent: r1.key, maxDepth: 1 });
  } catch (err) {
    depthBlocked = /depth limit/.test(err.message);
  }
  check('cross-CLI depth limit blocks recursion when maxDepth=1', depthBlocked);

  let cycleBlocked = false;
  try {
    await ops.run({ thread: r1.key, prompt: 'cycle', callerAgent: r1.key, maxDepth: 3 });
  } catch (err) {
    cycleBlocked = /circular/.test(err.message);
  }
  check('cross-CLI cycle guard blocks self/ancestor delegation even with maxDepth>1', cycleBlocked);
  delete stub.run;

  // 9. Switch CLI on named thread clears session and updates type
  await updateThread(r1.key, { type: 'kimi' });
  check('updateThread switches CLI cleanly', pool.get(r1.key).type === 'kimi');

  // 10. Sweep idle removes expired ephemeral threads once past retention window
  const ep = await resolveThread({ cwd: ws1, cli: 'codex' });
  pool.get(ep.key).lastActive = Date.now() - 10_000;
  await sweepIdle(1000, { ephemeralKeepMs: 5000 });
  check('sweepIdle removes expired ephemeral threads past retention window', !pool.has(ep.key));

  await removeThread(e1.key);
  await removeThread(e2.key);
  await removeThread(r1.key);
  await removeThread(c1.key);
  await removeThread(byRole.key);
  check('removing all threads empties workspace list', listWorkspaces().length === 0);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log(process.exitCode ? '\n=> ✗ THREADS TESTS BROKEN' : '\n=> ✓ THREADS TESTS OK');
process.exit(process.exitCode ?? 0);
