import '../lib/isolate.mjs';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const {
  PLAYBOOKS_SOURCE,
  ROUTING_SOURCE,
  SKILL_SOURCE,
  authFixHint,
  checkForUpdate,
  compareSemver,
  displayWidth,
  formatModels,
  formatPs,
  formatRunResult,
  installSkills,
  maybeNotifyUpdate,
  padDisplay,
  parseArgv,
  statusSkills,
  uninstallSkills,
} = await import('../../cli/index.mjs');
const { check } = await import('../lib/scheduler.mjs');

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const HBUS_BIN = join(ROOT, 'cli', 'hbus.mjs');

console.log('\n=== hbus CLI & skill distributor ===\n');

// 1. parseArgv
{
  const parsed = parseArgv(['run', '--cli', 'codex', '--topic=auth', '--async', '--', '--literal', 'hello world']);
  check(
    'parseArgv handles flags, =value, booleans, and -- separator',
    parsed.positionals.join('|') === 'run|--literal|hello world' &&
      parsed.flags.cli === 'codex' &&
      parsed.flags.topic === 'auth' &&
      parsed.flags.async === true,
    JSON.stringify(parsed),
  );
  const boolPos = parseArgv(['run', '--cli', 'codex', '--async', 'inspect auth flow']);
  check(
    'parseArgv boolean flags do not swallow following positional prompt',
    boolPos.flags.async === true && boolPos.positionals.join('|') === 'run|inspect auth flow',
    JSON.stringify(boolPos),
  );
}

// 2. Skill distribution: idempotent install, selective client detection, spotless uninstall
const fakeHome = mkdtempSync(join(tmpdir(), 'hbus-home-'));
try {
  mkdirSync(join(fakeHome, '.claude'), { recursive: true });
  mkdirSync(join(fakeHome, '.codex'), { recursive: true });

  const first = installSkills({ homeDir: fakeHome });
  const installedIds = first.filter((r) => r.installed).map((r) => r.id).sort();
  check('installSkills installs shared (.agents) plus detected clients only', installedIds.join(',') === 'claude,codex,shared', installedIds.join(','));
  check('installed SKILL.md matches official source', readFileSync(join(fakeHome, '.claude', 'skills', 'harness-bus', 'SKILL.md'), 'utf8') === readFileSync(SKILL_SOURCE, 'utf8'));
  const claudeRouting = join(fakeHome, '.claude', 'skills', 'harness-bus', 'references', 'routing.md');
  const claudePlaybooks = join(fakeHome, '.claude', 'skills', 'harness-bus', 'references', 'playbooks.md');
  check('installSkills deploys default references/routing.md alongside SKILL.md', existsSync(claudeRouting) && readFileSync(claudeRouting, 'utf8') === readFileSync(ROUTING_SOURCE, 'utf8'));
  check('installSkills deploys official references/playbooks.md alongside SKILL.md', existsSync(claudePlaybooks) && readFileSync(claudePlaybooks, 'utf8') === readFileSync(PLAYBOOKS_SOURCE, 'utf8'));

  // Customize both reference files: re-running installSkills preserves routing.md while refreshing official playbooks.md
  writeFileSync(claudeRouting, '# My Custom Routing\n', 'utf8');
  writeFileSync(claudePlaybooks, '# Stale Playbooks\n', 'utf8');
  const second = installSkills({ homeDir: fakeHome });
  check(
    'installSkills refreshes SKILL.md & playbooks.md while preserving customized references/routing.md',
    second.filter((r) => r.action === 'updated').length === 3 &&
      second.filter((r) => r.playbooksAction === 'updated').length === 3 &&
      second.filter((r) => r.routingAction === 'kept').length === 3 &&
      readFileSync(claudeRouting, 'utf8') === '# My Custom Routing\n' &&
      readFileSync(claudePlaybooks, 'utf8') === readFileSync(PLAYBOOKS_SOURCE, 'utf8'),
  );

  const resetRes = installSkills({ homeDir: fakeHome, resetRouting: true });
  check(
    'installSkills with resetRouting restores default references/routing.md',
    resetRes.filter((r) => r.routingAction === 'reset').length === 3 &&
      readFileSync(claudeRouting, 'utf8') === readFileSync(ROUTING_SOURCE, 'utf8'),
  );

  const st = statusSkills({ homeDir: fakeHome });
  check('statusSkills reports mounted clients, playbooks, and routing guide accurately', st.filter((r) => r.installed && r.routingInstalled && r.playbooksInstalled).length === 3);

  const removed = uninstallSkills({ homeDir: fakeHome });
  check(
    'uninstallSkills removes every installed skill folder without leaving remnants',
    removed.filter((r) => r.removed).length === 3 &&
      !existsSync(join(fakeHome, '.claude', 'skills', 'harness-bus')) &&
      !existsSync(join(fakeHome, '.codex', 'skills', 'harness-bus')) &&
      !existsSync(join(fakeHome, '.agents', 'skills', 'harness-bus')),
  );
} finally {
  rmSync(fakeHome, { recursive: true, force: true });
}

// 3. Formatters & auth error hint
{
  const psText = formatPs({
    workspaces: [
      {
        id: 'ws-demo',
        label: 'demo',
        threads: [{ id: 'auth', topic: 'auth', type: 'codex', busy: true, waiting: 0, activity: { phase: 'tool', elapsedMs: 12_400, idleMs: 400, openToolSummary: 'read src/auth.ts' } }],
      },
    ],
  });
  check('formatPs renders clear non-blocking summary table with counts and active phase', psText.includes('1 个运行/排队中') && psText.includes('RUNNING') && psText.includes('read src/auth.ts'));

  const timedText = formatRunResult({
    cli: 'codex',
    topic: 'auth',
    jobId: 'job-99',
    thread: 'ws-demo~auth',
    timedOut: true,
    running: true,
    tail: { phase: 'tool', elapsedMs: 90_000, toolCalls: 4, openToolSummary: 'npm test' },
  });
  check('formatRunResult reports graceful async transition with follow-up wait/tail commands', timedText.includes('job-99') && timedText.includes('hbus wait job-99') && timedText.includes('hbus tail job-99'));

  const hint = authFixHint('codex', 'Error: Authentication required');
  check('authFixHint produces clear human-friendly guidance on auth failures', Boolean(hint && hint.includes('codex') && hint.includes('hbus ui')));
  check('padDisplay aligns CJK wide characters to exact terminal column width', displayWidth(padDisplay('算术引擎', 20)) === 20 && displayWidth(padDisplay('run-agy-ea6b8e', 20)) === 20);

  const modelsText = formatModels({
    cli: 'codex',
    catalog: {
      default: 'gpt-5.4',
      models: [
        { value: 'gpt-5.4', name: 'GPT-5.4' },
        { value: 'gpt-5.4-mini', name: 'gpt-5.4-mini' },
      ],
      effort: {
        current: 'high',
        options: [{ value: 'medium' }, { value: 'high' }],
      },
    },
    providers: [{ id: 'my-gw', name: 'My GW', types: ['codex', 'dsh'], models: ['custom-1'] }],
  });
  check(
    'formatModels renders native models, default tag, effort options, and compatible providers',
    modelsText.includes('gpt-5.4 (GPT-5.4) [默认]') &&
      modelsText.includes('high[当前]') &&
      modelsText.includes('--provider my-gw'),
    modelsText,
  );
}

// 3b. Daily cached version check & update notice
{
  check(
    'compareSemver orders versions and prereleases accurately',
    compareSemver('2.0.1', '2.0.0') > 0 &&
      compareSemver('2.1.0', '2.0.9') > 0 &&
      compareSemver('2.0.0', '2.0.0-rc.1') > 0 &&
      compareSemver('2.0.0', '2.0.0') === 0,
  );

  const updDir = mkdtempSync(join(tmpdir(), 'hbus-upd-'));
  try {
    let fetchCalls = 0;
    const mockFetch = async () => {
      fetchCalls += 1;
      return { ok: true, json: async () => ({ version: '2.1.0' }) };
    };
    const t0 = 1_700_000_000_000;
    const firstCheck = await checkForUpdate({ currentVersion: '2.0.0', dataDir: updDir, now: t0, fetchImpl: mockFetch });
    check('checkForUpdate detects newer version and caches it', firstCheck.ok && firstCheck.hasUpdate && firstCheck.latest === '2.1.0' && fetchCalls === 1);

    const secondCheck = await checkForUpdate({ currentVersion: '2.0.0', dataDir: updDir, now: t0 + 60_000, fetchImpl: mockFetch });
    check('checkForUpdate uses 24h cache without hitting network again', secondCheck.ok && secondCheck.fromCache && secondCheck.hasUpdate && fetchCalls === 1);

    const notice = maybeNotifyUpdate({ currentVersion: '2.0.0', dataDir: updDir, command: 'list', asJson: false, now: t0 + 60_000, spawnBg: false });
    check('maybeNotifyUpdate emits friendly notice for human output when update is cached', Boolean(notice && notice.includes('2.1.0') && notice.includes('hbus upgrade')), String(notice));

    const jsonNotice = maybeNotifyUpdate({ currentVersion: '2.0.0', dataDir: updDir, command: 'list', asJson: true, now: t0 + 60_000, spawnBg: false });
    const upgradeNotice = maybeNotifyUpdate({ currentVersion: '2.0.0', dataDir: updDir, command: 'upgrade', asJson: false, now: t0 + 60_000, spawnBg: false });
    check('maybeNotifyUpdate suppresses notice on --json and upgrade commands', jsonNotice === null && upgradeNotice === null);

    const failCheck = await checkForUpdate({
      currentVersion: '2.0.0',
      dataDir: updDir,
      force: true,
      fetchImpl: async () => {
        throw new Error('offline');
      },
    });
    check('checkForUpdate degrades gracefully offline without throwing', failCheck.ok === false && /offline/.test(failCheck.error));
  } finally {
    rmSync(updDir, { recursive: true, force: true });
  }
}

// 4. End-to-end isolated CLI invocations against live isolated agentd
const isoEnv = { ...process.env };
delete isoEnv.HARNESS_BUS_MANAGED_AGENT;
const runHbus = (args, extraEnv = {}) =>
  spawnSync(process.execPath, [HBUS_BIN, ...args], {
    encoding: 'utf8',
    env: { ...isoEnv, ...extraEnv },
    timeout: 20_000,
  });

try {
  const helpRes = runHbus(['--help']);
  check(
    'hbus --help exits 0 with subcommand reference including models and upgrade',
    helpRes.status === 0 &&
      helpRes.stdout.includes('hbus run') &&
      helpRes.stdout.includes('hbus models') &&
      helpRes.stdout.includes('hbus upgrade') &&
      helpRes.stdout.includes('hbus init'),
  );

  const srcUpgrade = runHbus(['upgrade', '--json']);
  const srcUpgradeJson = srcUpgrade.status === 0 ? JSON.parse(srcUpgrade.stdout) : null;
  check('hbus upgrade safely skips npm overwrite when running inside source checkout', Boolean(srcUpgradeJson && srcUpgradeJson.skipped === 'source-checkout'), srcUpgrade.stdout + srcUpgrade.stderr);

  const blockedUpgrade = runHbus(['upgrade'], { HARNESS_BUS_MANAGED_AGENT: 'ws-x~child-1' });
  check('managed child agent cannot invoke hbus upgrade', blockedUpgrade.status !== 0 && /受管子代理不允许/.test(blockedUpgrade.stderr + blockedUpgrade.stdout));

  const listRes = runHbus(['list', '--json']);
  const listJson = listRes.status === 0 ? JSON.parse(listRes.stdout) : null;
  check('hbus list --json auto-starts isolated daemon and returns clis + 6 built-in roles', Boolean(listJson && listJson.clis?.length >= 6 && listJson.roles?.length >= 6), listRes.stderr);

  const modelsOverview = runHbus(['models', '--json']);
  const modelsJson = modelsOverview.status === 0 ? JSON.parse(modelsOverview.stdout) : null;
  check('hbus models --json lists available CLIs and configured providers', Boolean(modelsJson && Array.isArray(modelsJson.clis) && modelsJson.clis.length >= 6 && Array.isArray(modelsJson.providers)), modelsOverview.stderr);

  const psRes = runHbus(['ps']);
  check('hbus ps exits 0 immediately with snapshot table', psRes.status === 0 && psRes.stdout.includes('Harness Bus 状态'));

  // Provider add via CLI (dialogue-direct capability) never echoes raw secret
  const addProv = runHbus([
    'provider',
    'add',
    '--id',
    'cli-test-gw',
    '--name',
    'CLI GW',
    '--openai',
    'https://api.example.test/v1',
    '--api-key',
    'sk-test-1234567890abcdef',
    '--models',
    'gpt-test',
    '--types',
    'codex',
  ]);
  check(
    'hbus provider add saves provider cleanly without echoing raw API key',
    addProv.status === 0 && !addProv.stdout.includes('sk-test-1234567890abcdef') && addProv.stdout.includes('hbus ui'),
    `${addProv.stdout}\n${addProv.stderr}`,
  );

  // Managed child agent is blocked from mutating providers or stopping daemon
  const blockedProv = runHbus(
    ['provider', 'remove', 'cli-test-gw'],
    { HARNESS_BUS_MANAGED_AGENT: 'ws-x~child-1' },
  );
  check('managed child agent cannot mutate providers via hbus CLI', blockedProv.status !== 0 && /not allowed/.test(blockedProv.stderr + blockedProv.stdout));

  const rmProv = runHbus(['provider', 'remove', 'cli-test-gw']);
  check('user/host agent can remove provider via hbus CLI', rmProv.status === 0);
} finally {
  runHbus(['stop']);
}

console.log(process.exitCode ? '\n=> ✗ CLI TESTS BROKEN' : '\n=> ✓ CLI TESTS OK');
process.exit(process.exitCode ?? 0);
