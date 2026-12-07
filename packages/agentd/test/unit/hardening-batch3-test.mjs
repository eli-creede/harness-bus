import '../lib/isolate.mjs';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const { AgentdClient } = await import('../../client/connection.mjs');
const { pool } = await import('../../core/pool/index.mjs');
const { runOps } = await import('../../daemon/ops/run.mjs');
const { parseArgv, targetSpecOf } = await import('../../cli/common.mjs');
const { runCli } = await import('../../cli/index.mjs');
const { parseRoleMarkdown } = await import('../../cli/manage.mjs');
const { check } = await import('../lib/scheduler.mjs');

const HERE = dirname(fileURLToPath(import.meta.url));
const HBUS_BIN = resolve(HERE, '..', '..', 'cli', 'hbus.mjs');

console.log('\n=== batch-3 disconnect, CLI UX & exit-code hardening ===\n');

const dir = mkdtempSync(join(tmpdir(), 'agentd-b3-'));

function runHbus(args, { env = {}, input } = {}) {
  return spawnSync(process.execPath, [HBUS_BIN, ...args], {
    encoding: 'utf8',
    env: { ...process.env, AGENTD_DATA_DIR: join(dir, 'iso-data'), HBUS_NO_UPDATE_CHECK: '1', ...env },
    ...(input !== undefined ? { input } : {}),
    timeout: 15_000,
  });
}

try {
  // #2a: runOps.wait cleans up listeners/timers immediately when client socket closes
  {
    const fakeName = 'ws-b3~wait-close';
    const fakeAgent = {
      name: fakeName,
      type: 'codex',
      run: { jobId: 'job-b3-wait-1', startedAt: Date.now(), lastActivityAt: Date.now(), text: '', tools: [], toolTrace: [], openToolCount: 0, waiting: false },
      waitingJobs: () => [],
      tail: () => ({ running: true, jobId: 'job-b3-wait-1', idleMs: 0, openToolMs: 0 }),
    };
    pool.set(fakeName, fakeAgent);
    try {
      const sock = new EventEmitter();
      sock.destroyed = false;
      const t0 = Date.now();
      const waitP = runOps().wait({ jobIds: ['job-b3-wait-1'], timeoutMs: 60_000 }, sock);
      setTimeout(() => sock.emit('close'), 25);
      const res = await waitP;
      const elapsed = Date.now() - t0;
      check(
        '#2a: daemon wait aborts immediately on client socket disconnect and detaches close listener',
        res?.reason === 'disconnected' && elapsed < 1000 && sock.listenerCount('close') === 0,
        JSON.stringify({ res, elapsed, closeListeners: sock.listenerCount('close') }),
      );

      // #6c: wait with timeoutMs: 0 returns immediate timeout snapshot instead of waiting 60s
      const tZero = Date.now();
      const zeroRes = await runOps().wait({ jobIds: ['job-b3-wait-1'], timeoutMs: 0 });
      const zeroElapsed = Date.now() - tZero;
      check(
        '#6c: daemon wait with timeoutMs=0 returns immediately without defaulting to 60s',
        zeroRes?.reason === 'timeout' && zeroElapsed < 500 && Array.isArray(zeroRes.active) && zeroRes.active.length === 1,
        JSON.stringify({ zeroRes, zeroElapsed }),
      );
    } finally {
      pool.delete(fakeName);
    }
  }

  // #2b: AgentdClient.close() rejects pending calls, clears timers, and destroys socket when pending calls existed
  {
    const fakeSock = new EventEmitter();
    let destroyed = false;
    let ended = false;
    let unrefCount = 0;
    fakeSock.setEncoding = () => {};
    fakeSock.write = () => {};
    fakeSock.ref = () => {};
    fakeSock.unref = () => {
      unrefCount += 1;
    };
    fakeSock.end = () => {
      ended = true;
    };
    fakeSock.destroy = () => {
      destroyed = true;
    };
    const client = new AgentdClient(fakeSock);
    const callP = client.call('status', {}, { timeoutMs: 60_000 });
    client.close();
    const settled = await callP.then(
      (v) => ({ ok: true, v }),
      (e) => ({ ok: false, msg: e.message }),
    );
    check(
      '#2b: AgentdClient.close() rejects pending RPCs, clears pending map, unrefs and destroys socket',
      !settled.ok && /closed/.test(settled.msg) && client.pending.size === 0 && destroyed && !ended && unrefCount > 0,
      JSON.stringify({ settled, pending: client.pending.size, destroyed, ended, unrefCount }),
    );
  }

  // #3: hbus ui does not claim success when port is occupied by a foreign HTTP server
  {
    const foreign = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('foreign app');
    });
    await new Promise((r) => foreign.listen(0, '127.0.0.1', r));
    const port = foreign.address().port;
    try {
      const uiRes = runHbus(['ui', '--port', String(port), '--no-open']);
      check(
        '#3: hbus ui fails non-zero instead of reporting startup success when port is occupied by foreign service',
        uiRes.status !== 0 && !uiRes.stdout.includes('本地仪表盘已启动'),
        JSON.stringify({ status: uiRes.status, stdout: uiRes.stdout, stderr: uiRes.stderr }),
      );
    } finally {
      await new Promise((r) => foreign.close(r));
    }
  }

  // #4: hbus fanout --spec-file does not hang waiting for non-TTY open stdin when targets carry prompts
  {
    const specPath = join(dir, 'fanout-spec.json');
    writeFileSync(
      specPath,
      JSON.stringify([
        { cli: 'nonexistent-cli-b3', prompt: 'check security' },
      ]),
      'utf8',
    );
    const fanRes = await new Promise((resolveDone) => {
      const child = spawn(process.execPath, [HBUS_BIN, 'fanout', '--spec-file', specPath, '--native', '--json'], {
        stdio: ['pipe', 'pipe', 'pipe'], // keep stdin open (non-TTY pipe) intentionally!
        env: { ...process.env, AGENTD_DATA_DIR: join(dir, 'fanout-data'), HBUS_NO_UPDATE_CHECK: '1' },
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => (stdout += d));
      child.stderr.on('data', (d) => (stderr += d));
      const killTimer = setTimeout(() => {
        try {
          child.kill();
        } catch {
        }
        resolveDone({ timedOut: true, code: null, stdout, stderr });
      }, 10_000);
      child.once('close', (code) => {
        clearTimeout(killTimer);
        resolveDone({ timedOut: false, code, stdout, stderr });
      });
    });
    // Shut down isolated daemon started by fanout test
    runHbus(['stop'], { env: { AGENTD_DATA_DIR: join(dir, 'fanout-data') } });
    check(
      '#4: hbus fanout --spec-file completes without blocking on open non-TTY stdin pipe',
      !fanRes.timedOut && fanRes.stdout.includes('"results"'),
      JSON.stringify({ timedOut: fanRes.timedOut, code: fanRes.code, stdout: fanRes.stdout.slice(0, 200), stderr: fanRes.stderr.slice(0, 200) }),
    );
  }

  // #5a: parseArgv does not swallow short flags (-h/-v/-C/-n) as flag values, and runCli rejects missing values
  {
    const pHelp = parseArgv(['run', '--cli', '-h']);
    const pCwd = parseArgv(['run', '-C', '--cli', 'codex', 'hello']);
    const out1 = [];
    const err1 = [];
    const codeHelp = await runCli(['run', '--cli', '-h'], { out: (s) => out1.push(s), err: (s) => err1.push(s) });
    const err2 = [];
    const codeMissingTimeout = await runCli(['wait', '--timeout'], { out: () => {}, err: (s) => err2.push(s) });
    const err3 = [];
    const codeMissingFile = await runCli(['run', '--file', '--async', 'hi'], { out: () => {}, err: (s) => err3.push(s) });
    check(
      '#5a: parseArgv preserves short flags (-h) and runCli rejects value-taking flags missing a value',
      pHelp.flags.help === true &&
        pHelp.flags.cli === true &&
        pCwd.flags.cwd === true &&
        pCwd.flags.cli === 'codex' &&
        codeHelp === 0 &&
        out1.join('\n').includes('hbus run') &&
        codeMissingTimeout === 2 &&
        err2.join('\n').includes('--timeout') &&
        codeMissingFile === 2 &&
        err3.join('\n').includes('--file'),
      JSON.stringify({ pHelp, pCwd, codeHelp, codeMissingTimeout, err2, codeMissingFile, err3 }),
    );
  }

  // #5b: explicit --topic containing '~' stays topic lookup (not thread key) + queue promote argument order
  {
    const specExplicit = targetSpecOf('v1~v2', { topic: 'v1~v2', cwd: dir });
    const specRawKey = targetSpecOf('ws123~topic1', { cwd: dir });
    const promoDataDir = join(dir, 'promo-data');
    const promoRes = runHbus(['thread', 'queue', 'promote', '--topic', 'v1~v2', 'job-999', '-C', dir], {
      env: { AGENTD_DATA_DIR: promoDataDir },
    });
    runHbus(['stop'], { env: { AGENTD_DATA_DIR: promoDataDir } });
    check(
      '#5b: targetSpecOf keeps explicit --topic containing "~" as topic and queue promote accepts --topic <name> <jobId>',
      specExplicit.topic === 'v1~v2' &&
        !specExplicit.thread &&
        specRawKey.thread === 'ws123~topic1' &&
        promoRes.status !== 2 &&
        !/请指定要置顶的排队 jobId/.test(promoRes.stderr),
      JSON.stringify({ specExplicit, specRawKey, promoStatus: promoRes.status, promoErr: promoRes.stderr }),
    );
  }

  // #5c: parseRoleMarkdown strips UTF-8 BOM + trailing spaces on '---' and hbus role add accepts piped stdin without --stdin
  {
    const bomParsed = parseRoleMarkdown('\uFEFF---  \r\nname: BOM 审查员\r\nrole: 处理编码头\r\n--- \r\n\r\n只读检查。\r\n', {
      filePath: '/tmp/bom-check.md',
    });
    const pipeDataDir = join(dir, 'role-pipe-data');
    const pipeAdd = runHbus(['role', 'add', 'piped-auditor', '--json'], {
      env: { AGENTD_DATA_DIR: pipeDataDir },
      input: '\uFEFF--- \nname: 管道角色\nrole: 自动读取管道\n---\n\n请只读审查。\n',
    });
    runHbus(['stop'], { env: { AGENTD_DATA_DIR: pipeDataDir } });
    let pipeJson = null;
    try {
      pipeJson = JSON.parse(pipeAdd.stdout);
    } catch {
    }
    check(
      '#5c: parseRoleMarkdown handles UTF-8 BOM + trailing spaces on --- and hbus role add accepts piped stdin without --stdin',
      bomParsed.name === 'BOM 审查员' &&
        bomParsed.role === '处理编码头' &&
        bomParsed.prompt === '只读检查。' &&
        pipeAdd.status === 0 &&
        pipeJson?.id === 'piped-auditor' &&
        pipeJson?.name === '管道角色' &&
        pipeJson?.prompt === '请只读审查。',
      JSON.stringify({ bomParsed, status: pipeAdd.status, stdout: pipeAdd.stdout, stderr: pipeAdd.stderr }),
    );
  }

  // #6b: hbus stop --json returns valid JSON when daemon is not running
  {
    const stoppedRes = runHbus(['stop', '--json'], { env: { AGENTD_DATA_DIR: join(dir, 'stopped-data') } });
    let parsed = null;
    try {
      parsed = JSON.parse(stoppedRes.stdout);
    } catch {
    }
    check(
      '#6b: hbus stop --json emits structured JSON when daemon is already stopped',
      stoppedRes.status === 0 && parsed?.running === false && parsed?.stopping === false,
      JSON.stringify({ status: stoppedRes.status, stdout: stoppedRes.stdout, stderr: stoppedRes.stderr }),
    );
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(process.exitCode ? '\n=> ✗ BATCH-3 HARDENING FAILED' : '\n=> ✓ BATCH-3 HARDENING OK');
process.exit(process.exitCode ?? 0);
