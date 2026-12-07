import '../lib/isolate.mjs';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { AcpClient } = await import('../../core/pool/acp/client.mjs');
const { AcpTransport } = await import('../../core/pool/acp/transport.mjs');
const { PiRpc } = await import('../../core/pi/rpc.mjs');
const { startLifecycle } = await import('../../daemon/lifecycle.mjs');
const { check } = await import('../lib/scheduler.mjs');

console.log('\n=== batch-1 runtime hardening ===\n');

const dir = mkdtempSync(join(tmpdir(), 'agentd-hardening-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const settle = (p) => p.then((r) => ({ ok: true, r }), (e) => ({ ok: false, e }));

try {
  // 1. R-1: AcpTransport.request() fails immediately when child is null/dead (no 60s hang)
  {
    const t = new AcpTransport({ name: 'dead-transport' });
    const t0 = Date.now();
    const res = await settle(t.request('session/set_config_option', { sessionId: 's1' }, { timeoutMs: 60_000 }));
    check(
      'R-1a: AcpTransport.request fails immediately when no child process is running',
      !res.ok && /ACP process is not running/.test(res.e.message) && Date.now() - t0 < 500,
      `${res.e?.message} (${Date.now() - t0}ms)`,
    );
  }

  // 2. R-1: Sessions._setModelWithRetry aborts immediately on dead child & ensureReady preserves preferSession on crash
  {
    const agent = new AcpClient('r1-sessions', { type: 'codex', defaultCwd: dir, launch: () => ({ cmd: 'x', args: [], env: {} }) });
    agent.sessions.modelRetryDelaysMs = [500, 1500, 3000];
    agent.sessions.sessionId = 'sid-1';
    agent.sessions.configOptions = [{ id: 'model', currentValue: 'm-old' }];
    let attempts = 0;
    agent.sessions.request = async () => {
      attempts += 1;
      throw new Error('r1-sessions ACP exited');
    };
    const t0 = Date.now();
    const sw = await settle(agent.sessions._setModelWithRetry('m-new'));
    check(
      'R-1b: _setModelWithRetry does not retry when child is dead / ACP exited',
      !sw.ok && attempts === 1 && Date.now() - t0 < 500,
      JSON.stringify({ attempts, ms: Date.now() - t0, err: sw.e?.message }),
    );

    // ensureReady preserves preferSession when session/resume fails due to process crash/stop
    const agent2 = new AcpClient('r1-resume', { type: 'codex', defaultCwd: dir, launch: () => ({ cmd: 'x', args: [], env: {} }) });
    agent2.sessions.preferSession = 'keep-me-sid';
    agent2.sessions.init = async () => {};
    agent2.sessions.attach = async () => {
      throw new Error('r1-resume ACP exited');
    };
    let newCalls = 0;
    agent2.sessions.request = async (method) => {
      if (method === 'session/new') newCalls += 1;
      return { sessionId: 'unexpected-new' };
    };
    const res2 = await settle(agent2.sessions.ensureReady(dir));
    check(
      'R-1c: ensureReady rethrows and preserves preferSession when resume fails on dead process',
      !res2.ok && agent2.sessions.preferSession === 'keep-me-sid' && newCalls === 0,
      JSON.stringify({ prefer: agent2.sessions.preferSession, newCalls, err: res2.e?.message }),
    );
  }

  // 3. R-2: shutdownProcess while initProcess is waiting (child === null) prevents orphan spawn
  {
    let releaseLock;
    const lockGate = new Promise((r) => (releaseLock = r));
    let spawned = 0;
    const agent = new AcpClient(
      'r2-orphan',
      {
        type: 'codex',
        defaultCwd: dir,
        launch: () => ({ cmd: process.execPath, args: ['-e', 'setTimeout(()=>{}, 60000)'], env: {} }),
        withStartLock: async (_k, fn) => {
          await lockGate;
          return fn();
        },
      },
    );
    agent._spawn = () => {
      spawned += 1;
    };
    const initP = settle(agent._init());
    await sleep(20);
    await agent.shutdown({ clearQueue: true, dispose: true });
    releaseLock();
    const initRes = await initP;
    check(
      'R-2a: shutdown while initProcess is waiting (child === null) aborts before spawning any orphan',
      !initRes.ok && spawned === 0 && agent._disposed === true,
      JSON.stringify({ spawned, disposed: agent._disposed, err: initRes.e?.message }),
    );

    // Disposed agent refuses new queued runs immediately
    const qRes = await settle(agent.startPrompt('after-dispose', {}).done);
    check(
      'R-2b: disposed agent refuses queued runs cleanly without respawning',
      !qRes.ok && qRes.e.kind === 'cancelled' && spawned === 0,
      JSON.stringify({ spawned, err: qRes.e?.message, kind: qRes.e?.kind }),
    );
  }

  // 4. R-3: AcpTransport and PiRpc ignore primitive JSON lines ("null") and survive stdin EPIPE without uncaughtException
  {
    const uncaught = [];
    const onUncaught = (err) => uncaught.push(err);
    process.on('uncaughtException', onUncaught);
    try {
      const quickExit = join(dir, 'quick-exit.mjs');
      writeFileSync(quickExit, 'console.log("null"); console.log("42"); process.exit(0);\n', 'utf8');

      const t = new AcpTransport({ name: 'r3-acp', onNotification: () => {}, onClose: () => {} });
      t.spawn({ cmd: process.execPath, args: [quickExit], env: process.env });
      t.child.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
      t._onLine('null');
      t._onLine('[1,2,3]');
      await sleep(150);

      const rpc = new PiRpc({ label: 'r3-pi', log: () => {} });
      rpc.start({ cmd: process.execPath, args: [quickExit], cwd: dir, env: process.env });
      rpc.child.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
      rpc._onLine('null');
      rpc._onLine('"hello"');
      await sleep(150);

      check(
        'R-3: AcpTransport and PiRpc handle stdin EPIPE and non-object JSON lines with zero uncaught exceptions',
        uncaught.length === 0,
        uncaught.map((e) => e.message).join('; '),
      );
    } finally {
      process.off('uncaughtException', onUncaught);
    }
  }

  // 5. R-4: daemon lifecycle shutdown stops pool BEFORE closing server & removing endpoint file, and respects pid ownership
  {
    const epFile = join(dir, 'agentd.endpoint.json');
    writeFileSync(epFile, JSON.stringify({ pid: process.pid, endpoint: 'test' }), 'utf8');
    const order = [];
    let shutdownOpts = null;
    const fakePool = new Map([
      [
        'ws~a',
        {
          shutdown: async (opts) => {
            shutdownOpts = opts;
            await sleep(40);
            order.push(`agent-stopped:epExists=${existsSync(epFile)}`);
          },
        },
      ],
    ]);
    const fakeServer = {
      close: () => order.push('server-closed'),
    };
    const origExit = process.exit;
    let exitedCode = null;
    process.exit = (c) => {
      exitedCode = c;
      order.push('process-exit');
    };
    try {
      const lc = startLifecycle({
        endpointFile: epFile,
        server: fakeServer,
        setDraining: (v) => order.push(`draining:${v}`),
        ownsEndpoint: () => true,
        pool: fakePool,
        sweepIdle: async () => [],
        stats: { connections: 0, lastActivity: Date.now() },
        idleMs: 0,
        idleInstanceMs: 0,
        log: () => {},
      });
      await lc.shutdown(0);
    } finally {
      process.exit = origExit;
    }
    check(
      'R-4: lifecycle shutdown drains, stops pool with clearQueue+dispose BEFORE closing server and removing endpoint file',
      order[0] === 'draining:true' &&
        order[1] === 'agent-stopped:epExists=true' &&
        order[2] === 'server-closed' &&
        order[3] === 'process-exit' &&
        !existsSync(epFile) &&
        shutdownOpts?.clearQueue === true &&
        shutdownOpts?.dispose === true &&
        exitedCode === 0,
      JSON.stringify({ order, epExists: existsSync(epFile), shutdownOpts, exitedCode }),
    );
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(process.exitCode ? '\n=> ✗ BATCH-1 RUNTIME HARDENING FAILED' : '\n=> ✓ BATCH-1 RUNTIME HARDENING OK');
process.exit(process.exitCode ?? 0);
