import '../lib/isolate.mjs';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { pool } = await import('../../core/pool/index.mjs');
const { removeProvider, saveProvider } = await import('../../core/providers/index.mjs');
const { initThreads, listThreads, listWorkspaces, removeThread, resetThreadsForTest, resolveThread, setThreadHooks, sweepIdle, updateThread } = await import('../../core/threads/index.mjs');
const { addClient, allocEvent, onEvent, publish, subscribe } = await import('../../daemon/events.mjs');
const { runOps } = await import('../../daemon/ops/run.mjs');
const { threadOps } = await import('../../daemon/ops/threads.mjs');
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

  // 11. allowMutateExisting: false blocks managed child agents from mutating existing named thread
  let mutateBlocked = false;
  try {
    await resolveThread({ cwd: ws1, topic: '鉴权模块', cli: 'dsh', role: 'coder', allowMutateExisting: false });
  } catch (err) {
    mutateBlocked = /not allowed to mutate/.test(err.message);
  }
  check('resolveThread refuses mutating existing named thread when allowMutateExisting=false', mutateBlocked && pool.get(r1.key).type === 'kimi');

  // 12. updateThread switching CLI clears incompatible inherited provider instead of throwing
  saveProvider({
    id: 'oai-retype-test',
    name: 'OAI Retype',
    endpoints: { openai: 'https://api.example.test/v1' },
    apiKey: 'sk-test-1234567890abcdef',
    models: ['oai-m1'],
    types: ['codex'],
  });
  const provTh = await resolveThread({ cwd: ws2, topic: 'prov-switch', cli: 'codex', provider: 'oai-retype-test', model: 'oai-m1' });
  const switchedView = await updateThread(provTh.key, { type: 'claude' });
  check('updateThread switching CLI gracefully clears incompatible inherited provider', switchedView.type === 'claude' && switchedView.provider === null);
  await removeThread(provTh.key);
  removeProvider('oai-retype-test');

  // 13. wait() reports already-failed job as reason:"error" instead of "done"
  const failAgent = pool.get(c1.key);
  const failedJobId = `${c1.key}-mx7fail-0001`;
  const failRec = failAgent.runs.begin(failedJobId, { sessionId: 'S-FAIL', model: 'm1' });
  failRec.error = 'Authentication required';
  failAgent.runs.finish(failRec, (r) => ({ outcome: 'failed', error: r.error, durationMs: 40 }));
  const waitedFail = await ops.wait({ jobIds: [failedJobId], timeoutMs: 1000 });
  check('wait() reports already-failed job as reason:"error"', waitedFail.reason === 'error' && /Authentication required/.test(waitedFail.error ?? ''), JSON.stringify(waitedFail));

  // 14. setThreadHooks wires live callbacks & queue.changed fires accurately
  let progressHookHit = false;
  setThreadHooks({
    onProgress: () => {
      progressHookHit = true;
    },
    onRunStart: () => {},
    onExit: () => {},
    onForcedStop: () => {},
    onCompact: () => {},
  });
  const hookedAgent = pool.get(c1.key);
  check('setThreadHooks attaches all live AcpClient callbacks', Boolean(hookedAgent.onRunStart && hookedAgent.onExit && hookedAgent.onForcedStop && hookedAgent.onCompact && hookedAgent.tracker.sink));
  hookedAgent.tracker.sink('j1', {});
  check('wired progress hook fires on tracker sink invocation', progressHookHit);
  setThreadHooks(null);

  const tOps = threadOps({ idleInstanceMs: 60_000 });
  const origClear = hookedAgent.clearQueue.bind(hookedAgent);
  const origPromote = hookedAgent.promote.bind(hookedAgent);
  hookedAgent.clearQueue = () => ({ agent: hookedAgent.name, cleared: 2 });
  hookedAgent.promote = () => ({ agent: hookedAgent.name, jobId: 'nope', promoted: false });
  const qEvents = [];
  const offQ = onEvent((ev) => qEvents.push(ev.event));
  tOps['thread.queue.clear']({ thread: c1.key });
  const clearFired = qEvents.includes('queue.changed');
  qEvents.length = 0;
  tOps['thread.promote']({ thread: c1.key, jobId: 'nope' });
  const promoteFalseFired = qEvents.includes('queue.changed');
  offQ();
  hookedAgent.clearQueue = origClear;
  hookedAgent.promote = origPromote;
  check('thread.queue.clear emits queue.changed when cleared>0 and promote suppresses when promoted=false', clearFired && !promoteFalseFired);

  // 15. events.mjs deduplicates '*' + jobId delivery and cleans up jobId subscription on job.done
  const evDelivered = [];
  const fakeSock = { destroyed: false, writableLength: 0, write: (line) => evDelivered.push(JSON.parse(line)) };
  addClient(fakeSock);
  subscribe(fakeSock, '*');
  subscribe(fakeSock, 'job-dedup-1');
  publish(allocEvent('job.done', { jobId: 'job-dedup-1', agent: c1.key }));
  check('events.mjs delivers once when socket subscribes to both * and jobId', evDelivered.length === 1, String(evDelivered.length));

  // 16. Pruning >20 ephemeral threads evicts dropped instances from pool (zero pool leak)
  const wsLeak = join(tmp, 'app-ephemeral-prune');
  mkdirSync(wsLeak, { recursive: true });
  const beforePool = pool.size;
  for (let i = 0; i < 24; i += 1) {
    await resolveThread({ cwd: wsLeak, cli: 'dsh' });
  }
  const leakThreads = listThreads({ cwd: wsLeak });
  check('pruning >20 ephemeral threads evicts dropped instances from pool', leakThreads.length === 20 && pool.size === beforePool + 20, `threads=${leakThreads.length}, poolDelta=${pool.size - beforePool}`);
  for (const t of [...leakThreads]) await removeThread(t.key);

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
