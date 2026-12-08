import '../lib/isolate.mjs';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { formatAuthBrief, formatAuthReport, mergeAuthReport } = await import('../../cli/index.mjs');
const { check } = await import('../lib/scheduler.mjs');

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const HBUS_BIN = join(ROOT, 'cli', 'hbus.mjs');

console.log('\n=== hbus auth: is this CLI logged in, and how do I log it in ===\n');

const preflight = {
  node: 'N:/node.exe',
  results: [
    {
      type: 'stepcode',
      label: 'Step Code',
      installed: true,
      state: 'unauthenticated',
      source: 'cli',
      detail: '该 CLI 自报未登录',
      checks: [{ id: 'env', ok: true, keys: ['STEP_API_KEY'], detail: '已设置 STEP_API_KEY' }],
      guidance: [
        '在交互终端里运行 "step login" 完成官方登录（hbus 不会替你登录）',
        '或设置环境变量 STEP_API_KEY，再运行 "hbus stop" 让守护进程按新环境重拉',
        '或改用 hbus 渠道：运行 "hbus ui" 或 "hbus provider add" 录入后，用 "hbus run --provider <id> --cli <cli>" 派活',
      ],
      login: 'step login',
    },
    {
      type: 'pi',
      label: 'Pi',
      installed: true,
      state: 'authenticated',
      source: 'cli',
      detail: '该 CLI 列出了 16 个可用模型',
      checks: [{ id: 'env', ok: false, keys: [] }],
      guidance: [],
      login: 'pi auth login <provider>',
    },
    { type: 'codex', label: 'Codex', installed: false, state: 'not-installed', detail: '未安装', checks: [], guidance: [] },
  ],
};

// 1. merge: channels, the daemon's own environment, and what is usable
{
  const merged = mergeAuthReport({
    preflight,
    daemon: { pid: 42, startedAt: '2026-12-08T00:00:00.000Z', clis: [{ type: 'stepcode', envKeys: [] }, { type: 'pi', envKeys: [] }] },
    providers: [{ id: 'longcat', types: ['pi', 'stepcode'] }],
  });
  const row = (t) => merged.results.find((r) => r.type === t);
  check(
    'merge: a key this terminal has and the daemon lacks is reported as a gap for that CLI only',
    JSON.stringify(row('stepcode').daemonEnvGap) === JSON.stringify(['STEP_API_KEY']) && row('pi').daemonEnvGap === undefined,
    JSON.stringify({ step: row('stepcode').daemonEnvGap, pi: row('pi').daemonEnvGap }),
  );
  check(
    'merge: a bound channel makes an otherwise unusable CLI usable, and nothing else does',
    row('stepcode').channels.join() === 'longcat' && row('stepcode').usable === true && row('pi').usable === true && row('codex').usable === false && row('codex').channels.length === 0,
    JSON.stringify(merged.results.map((r) => ({ t: r.type, channels: r.channels, usable: r.usable }))),
  );
  check('merge: the daemon is described by pid and start time', merged.daemon?.pid === 42 && merged.daemon?.startedAt === '2026-12-08T00:00:00.000Z');

  const noDaemon = mergeAuthReport({ preflight });
  check(
    'merge: without a daemon nothing is claimed about its environment',
    noDaemon.daemon === null && noDaemon.results.every((r) => r.daemonEnvKeys === undefined && r.daemonEnvGap === undefined),
    JSON.stringify(noDaemon.results[0]),
  );

  const text = formatAuthReport(merged);
  check(
    'the report names the concrete channel route instead of the generic one',
    /--provider longcat --cli stepcode/.test(text) && !/hbus provider add/.test(text.split('stepcode')[1] ?? ''),
    text,
  );
  check(
    'the report says a dispatch would fail and how to fix it when the daemon lacks the key',
    /当前终端有 STEP_API_KEY，但守护进程的环境里没有/.test(text) && /hbus stop/.test(text),
    text,
  );
  check('the report never pretends hbus can log in for you', /hbus 不会替你登录任何 CLI/.test(text));

  const brief = formatAuthBrief(merged);
  check(
    'the doctor brief lists installed CLIs only, with the login command and the channel for the ones that need it',
    brief.length === 2 && /step login/.test(brief[0]) && /longcat/.test(brief[0]) && /已登录/.test(brief[1]) && !/codex/.test(brief.join('\n')),
    JSON.stringify(brief),
  );
  check('the doctor brief says so when nothing is installed', formatAuthBrief({ results: [] }).length === 1);
}

// 2. the command itself
{
  const hbus = (args, env = {}) => spawnSync(process.execPath, [HBUS_BIN, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });

  const json = hbus(['auth', '--json']);
  let parsed = null;
  try {
    parsed = JSON.parse(json.stdout);
  } catch {
  }
  check(
    'hbus auth --json reports every CLI with a state, an installed flag and its checks',
    json.status === 0 &&
      Array.isArray(parsed?.results) &&
      parsed.results.length >= 6 &&
      parsed.results.every((r) => typeof r.type === 'string' && typeof r.state === 'string' && typeof r.installed === 'boolean' && Array.isArray(r.checks)) &&
      'daemon' in parsed,
    JSON.stringify({ status: json.status, stderr: json.stderr, first: parsed?.results?.[0] }),
  );

  const unknown = hbus(['auth', 'nosuchcli']);
  check(
    'hbus auth refuses an unknown CLI by name instead of probing everything',
    unknown.status === 2 && /unknown CLI "nosuchcli"/.test(unknown.stderr),
    JSON.stringify({ status: unknown.status, stderr: unknown.stderr }),
  );

  check('hbus --help lists the command', /hbus auth/.test(hbus(['--help']).stdout));
  const help = hbus(['auth', '--help']);
  check('hbus auth --help explains that hbus does not log in for you', help.status === 0 && /不会替你登录/.test(help.stdout));

  // A fake step that answers "not logged in", so --strict has something definite to fail on.
  const tmp = mkdtempSync(join(tmpdir(), 'auth-probe-'));
  const fakeStep = join(tmp, 'step');
  writeFileSync(
    fakeStep,
    [
      '#!/usr/bin/env node',
      'const a = process.argv.slice(2);',
      "if (a.includes('--version')) { console.log('step 0.1.9'); process.exit(0); }",
      "if (a[0] === 'login' && a[1] === 'status') { console.log(JSON.stringify({ loggedIn: false, loginMethod: null, validity: 'missing' })); process.exit(0); }",
      'process.exit(1);',
      '',
    ].join('\n'),
  );
  chmodSync(fakeStep, 0o755);
  const isolated = { STEP_BIN: fakeStep, STEP_CODING_AGENT_DIR: join(tmp, 'sc', 'agent') };
  mkdirSync(join(tmp, 'sc', 'agent'), { recursive: true });

  const strict = hbus(['auth', '--strict', '--json', 'stepcode'], isolated);
  let strictData = null;
  try {
    strictData = JSON.parse(strict.stdout);
  } catch {
  }
  const stepRow = strictData?.results?.find((r) => r.type === 'stepcode');
  check(
    'hbus auth asks the CLI itself, and --strict exits 1 when an installed CLI is not logged in',
    strict.status === 1 && stepRow?.installed === true && stepRow?.state === 'unauthenticated' && stepRow?.source === 'cli',
    JSON.stringify({ status: strict.status, stderr: strict.stderr, row: stepRow }),
  );
  check(
    'the guidance for a CLI that is not logged in names its login command and says hbus will not do it',
    Array.isArray(stepRow?.guidance) && stepRow.guidance.some((g) => /step login/.test(g) && /不会替你登录/.test(g)),
    JSON.stringify(stepRow?.guidance),
  );
}

console.log(process.exitCode ? '\n=> ✗ AUTH PROBE FAILED' : '\n=> ✓ AUTH PROBE OK');
process.exit(process.exitCode ?? 0);
