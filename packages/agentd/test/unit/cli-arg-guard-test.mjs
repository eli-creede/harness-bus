import '../lib/isolate.mjs';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { helpText, runCli } = await import('../../cli/index.mjs');
const { BOOL_FLAGS, COMMAND_SPECS, KNOWN_FLAGS, QUEUE_SUBCOMMAND_LIMITS, VALUE_FLAGS, maxPositionals, parseArgv } =
  await import('../../cli/common.mjs');
const { check } = await import('../lib/scheduler.mjs');

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const CLI_DIR = join(ROOT, 'cli');

console.log('\n=== hbus CLI unknown-argument & per-command guards ===\n');

async function capture(argv) {
  const out = [];
  const err = [];
  const io = { out: (s) => out.push(String(s)), err: (s) => err.push(String(s)) };
  const code = await runCli(argv, io);
  return { code, out: out.join('\n'), err: err.join('\n') };
}

// 1. Rejections must be loud, exit non-zero, and point at the right top-level command.
const cases = [
  {
    name: 'doctor rejects a stray positional and points at the top-level command',
    argv: ['doctor', 'stop'],
    code: 2,
    errHas: ['未知参数', '"stop"', 'hbus stop'],
  },
  {
    name: 'doctor rejects an unknown flag instead of reporting a missing value',
    argv: ['doctor', '--stop'],
    code: 2,
    errHas: ['未知参数', '--stop'],
    errNot: ['缺少取值'],
  },
  {
    name: 'doctor rejects an unknown flag that carries a value (used to be silently ignored)',
    argv: ['doctor', '--stop=1'],
    code: 2,
    errHas: ['未知参数', '--stop'],
  },
  {
    name: 'doctor rejects valid flags that belong to other commands (e.g. --reset, --wait)',
    argv: ['doctor', '--reset'],
    code: 2,
    errHas: ['不支持参数', '--reset'],
  },
  {
    name: 'doctor rejects value flags belonging to other commands instead of claiming missing value',
    argv: ['doctor', '--wait'],
    code: 2,
    errHas: ['不支持参数', '--wait'],
    errNot: ['缺少取值'],
  },
  {
    name: 'restart rejects --force / --json per its own help spec',
    argv: ['restart', '--force'],
    code: 2,
    errHas: ['不支持参数', '--force'],
  },
  {
    name: 'stop rejects --all belonging to ps/init',
    argv: ['stop', '--all'],
    code: 2,
    errHas: ['不支持参数', '--all'],
  },
  {
    name: 'list rejects --model belonging to run/models',
    argv: ['list', '--model', 'gpt-5'],
    code: 2,
    errHas: ['不支持参数', '--model'],
  },
  {
    name: 'update alias rejects stray positionals just like upgrade',
    argv: ['update', 'bogus'],
    code: 2,
    errHas: ['未知参数', '"bogus"'],
  },
  {
    name: 'unknown short flags (-m, -a, -t) are rejected instead of swallowed into prompt/positionals',
    argv: ['run', '-m', 'gpt-5', 'hello'],
    code: 2,
    errHas: ['未知短参数', '-m'],
  },
  {
    name: 'list rejects unknown short flag -a cleanly as short flag',
    argv: ['list', '-a'],
    code: 2,
    errHas: ['未知短参数', '-a'],
  },
  {
    name: 'doctor --probe still takes exactly one CLI name',
    argv: ['doctor', '--probe', 'codex', 'extra'],
    code: 2,
    errHas: ['未知参数', '"extra"'],
  },
  {
    name: 'doctor --probe --cli codex rejects an extra positional',
    argv: ['doctor', '--probe', '--cli', 'codex', 'extra'],
    code: 2,
    errHas: ['未知参数', '"extra"'],
  },
  {
    name: 'list rejects stray positionals',
    argv: ['list', 'bogus'],
    code: 2,
    errHas: ['未知参数', '"bogus"'],
  },
  {
    name: 'ps rejects unknown flags',
    argv: ['ps', '--bogusflag'],
    code: 2,
    errHas: ['未知参数', '--bogusflag'],
  },
  {
    name: 'version rejects stray positionals',
    argv: ['version', 'bogus'],
    code: 2,
    errHas: ['未知参数'],
  },
  {
    name: 'help reports an unknown topic with exit 2 and prints global help',
    argv: ['help', 'bogus'],
    code: 2,
    errHas: ['未知帮助主题'],
    outHas: ['hbus list'],
  },
  {
    name: 'doctor --help prints doctor-specific help even when extra args are present',
    argv: ['doctor', 'extra', '--help'],
    code: 0,
    outHas: ['hbus doctor', '--probe', 'hbus stop'],
  },
  {
    name: 'known subcommand help still works',
    argv: ['help', 'provider'],
    code: 0,
    outHas: ['hbus provider'],
  },
  {
    name: 'models rejects a second positional or extra positional when --cli is given',
    argv: ['models', '--cli', 'codex', 'extra'],
    code: 2,
    errHas: ['未知参数', '"extra"'],
  },
  {
    name: 'tail rejects an extra positional when --job is already provided',
    argv: ['tail', '--job', 'job-1', 'extra'],
    code: 2,
    errHas: ['未知参数', '"extra"'],
  },
  {
    name: 'cancel rejects a second positional',
    argv: ['cancel', 'job-1', 'extra'],
    code: 2,
    errHas: ['未知参数'],
  },
  {
    name: 'provider list rejects a second positional',
    argv: ['provider', 'list', 'extra'],
    code: 2,
    errHas: ['未知参数'],
  },
  {
    name: 'provider show rejects a third positional',
    argv: ['provider', 'show', 'someid', 'extra'],
    code: 2,
    errHas: ['未知参数', '"extra"'],
  },
  {
    name: 'role show rejects a third positional',
    argv: ['role', 'show', 'someid', 'extra'],
    code: 2,
    errHas: ['未知参数'],
  },
  {
    name: 'thread show rejects a third positional or extra positional with --topic',
    argv: ['thread', 'show', '--topic', 'api-fix', 'extra'],
    code: 2,
    errHas: ['未知参数', '"extra"'],
  },
  {
    name: 'thread queue promote allows topic + jobId but rejects extra positional even with --topic',
    argv: ['thread', 'queue', 'promote', '--topic', 'api-fix', 'job-1', 'extra'],
    code: 2,
    errHas: ['未知参数', '"extra"'],
  },
];

for (const c of cases) {
  const r = await capture(c.argv);
  const ok =
    r.code === c.code &&
    (c.errHas ?? []).every((s) => r.err.includes(s)) &&
    (c.errNot ?? []).every((s) => !r.err.includes(s)) &&
    (c.outHas ?? []).every((s) => r.out.includes(s));
  check(c.name, ok, JSON.stringify({ argv: c.argv, code: r.code, err: r.err.slice(0, 240), out: r.out.slice(0, 160) }));
}

// 1b. `--` lets callers pass literal `-x` tokens as positionals without triggering short-flag rejection
{
  const parsed = parseArgv(['run', '--', '-m', 'literal']);
  check(
    'parseArgv preserves -m as positional after -- terminator',
    parsed.unknownShortFlags.length === 0 && parsed.positionals.join('|') === 'run|-m|literal',
    JSON.stringify(parsed),
  );
}

// 2. Global help lists lifecycle commands as top-level entries and accurately describes uninstall.
{
  const help = helpText();
  const doctorLine = help.split('\n').find((l) => l.includes('hbus doctor')) ?? '';
  check(
    'global help lists lifecycle commands as their own top-level entries',
    /^\s*hbus logs \[--lines <N>\]/m.test(help) &&
      /^\s*hbus stop\b/m.test(help) &&
      !/\|\s*logs/.test(doctorLine) &&
      !help.includes('卸载 hbus（'),
    JSON.stringify({ doctorLine }),
  );
}

// 3. Commands that legitimately take many positionals must stay uncapped.
{
  check(
    'prompt-taking and list-taking commands keep every positional',
    maxPositionals('run', ['a', 'b', 'c']) === undefined &&
      maxPositionals('fanout', ['a', 'b']) === undefined &&
      maxPositionals('wait', ['job-1', 'job-2']) === undefined &&
      maxPositionals('auth', ['claude', 'codex']) === undefined &&
      maxPositionals('role', ['add', 'auditor', 'prompt', 'text']) === undefined,
    JSON.stringify({
      run: maxPositionals('run', ['a', 'b', 'c']),
      fanout: maxPositionals('fanout', ['a', 'b']),
      wait: maxPositionals('wait', ['job-1', 'job-2']),
      auth: maxPositionals('auth', ['claude', 'codex']),
      roleAdd: maxPositionals('role', ['add', 'auditor', 'prompt', 'text']),
    }),
  );
  check(
    'thread queue arity follows its subcommand and adjusts for --topic/--job flags',
    maxPositionals('thread', ['queue', 'topic']) === 2 &&
      maxPositionals('thread', ['queue', 'list', 'topic']) === 3 &&
      maxPositionals('thread', ['queue', 'promote', 'topic', 'job-1']) === 4 &&
      maxPositionals('thread', ['queue', 'promote', 'job-1'], { topic: 'api-fix' }) === 3,
    JSON.stringify({
      bare: maxPositionals('thread', ['queue', 'topic']),
      list: maxPositionals('thread', ['queue', 'list', 'topic']),
      promote: maxPositionals('thread', ['queue', 'promote', 'topic', 'job-1']),
      promoteTopic: maxPositionals('thread', ['queue', 'promote', 'job-1'], { topic: 'api-fix' }),
    }),
  );
  check(
    'unknown subcommands are left to their handler',
    maxPositionals('provider', ['bogus', 'x']) === undefined &&
      maxPositionals('role', ['bogus', 'x']) === undefined &&
      maxPositionals('thread', ['bogus', 'x']) === undefined,
    'unknown sub must not be capped so the handler can report it',
  );
}

// 4. Drift guard: every subcommand literal in handlers and every flag in COMMAND_SPECS must stay aligned.
{
  const subsOf = (file, name) => {
    const src = readFileSync(join(CLI_DIR, file), 'utf8');
    return new Set([...src.matchAll(new RegExp(`${name} === '([a-zA-Z][a-zA-Z0-9-]*)'`, 'g'))].map((m) => m[1]));
  };

  const providerSubs = subsOf('provider.mjs', 'sub');
  const uncoveredProvider = [...providerSubs].filter((s) => !(s in COMMAND_SPECS.provider.subcommands)).sort();
  check('every provider subcommand has a positional limit', uncoveredProvider.length === 0, JSON.stringify(uncoveredProvider));

  const manageSubs = subsOf('manage.mjs', 'sub');
  const covered = new Set([...Object.keys(COMMAND_SPECS.thread.subcommands), ...Object.keys(COMMAND_SPECS.role.subcommands), 'add', 'save', 'edit']);
  const uncoveredManage = [...manageSubs].filter((s) => !covered.has(s)).sort();
  check('every thread/role subcommand has a positional limit or takes prompt text', uncoveredManage.length === 0, JSON.stringify(uncoveredManage));

  const queueSubs = subsOf('manage.mjs', 'qSub');
  const uncoveredQueue = [...queueSubs].filter((s) => !(s in QUEUE_SUBCOMMAND_LIMITS)).sort();
  check('every thread queue subcommand has a positional limit', uncoveredQueue.length === 0, JSON.stringify(uncoveredQueue));

  const badSpecFlags = [];
  for (const [cmd, spec] of Object.entries(COMMAND_SPECS)) {
    for (const f of spec.flags) {
      if (!KNOWN_FLAGS.has(f)) badSpecFlags.push(`${cmd}:${f}`);
    }
  }
  check('every flag declared in COMMAND_SPECS exists in KNOWN_FLAGS', badSpecFlags.length === 0, JSON.stringify(badSpecFlags));
}

// 5. Every top-level command must answer --help with its own usage instead of the global help.
{
  const { subHelpText } = await import('../../cli/help.mjs');
  const listed = [...new Set([...helpText().matchAll(/^ {2}hbus ([a-z]+)/gm)].map((m) => m[1]))];
  const required = [...new Set([...listed, 'version', 'help'])];

  const missing = required.filter((c) => subHelpText(c) === null);
  check('every top-level command has its own help text', missing.length === 0, JSON.stringify({ required, missing }));

  const missingSpec = required.filter((c) => !(c in COMMAND_SPECS));
  check('every help-listed top-level command is declared in COMMAND_SPECS', missingSpec.length === 0, JSON.stringify({ required, missingSpec }));

  const notOwnHelp = [];
  for (const c of required) {
    const r = await capture([c, '--help']);
    if (r.code !== 0 || !r.out.includes(`hbus ${c}`)) notOwnHelp.push(c);
  }
  check('hbus <command> --help prints that command usage', notOwnHelp.length === 0, JSON.stringify(notOwnHelp));

  const viaTopic = [];
  for (const c of required) {
    const r = await capture(['help', c]);
    if (r.code !== 0 || !r.out.includes(`hbus ${c}`)) viaTopic.push(c);
  }
  check('hbus help <command> prints that command usage', viaTopic.length === 0, JSON.stringify(viaTopic));
}

// 6. Drift guard: every flag the CLI reads must be declared in KNOWN_FLAGS and at least one command spec.
{
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith('.mjs')) files.push(p);
    }
  };
  walk(CLI_DIR);

  const read = new Set();
  for (const file of files) {
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(/flags\.([A-Za-z_][A-Za-z0-9_]*)/g)) read.add(m[1]);
    for (const m of src.matchAll(/flags\['([a-zA-Z0-9_-]+)'\]/g)) read.add(m[1]);
  }

  const undeclared = [...read].filter((n) => !KNOWN_FLAGS.has(n)).sort();
  check(
    'every flag read by the CLI is declared in BOOL_FLAGS or VALUE_FLAGS',
    undeclared.length === 0,
    JSON.stringify({ undeclared, readCount: read.size }),
  );

  const specFlagUnion = new Set(['help', 'version']);
  for (const spec of Object.values(COMMAND_SPECS)) {
    for (const f of spec.flags) specFlagUnion.add(f);
  }
  const missingFromSpecs = [...read].filter((n) => !specFlagUnion.has(n)).sort();
  check('every flag read by the CLI is allowed by at least one command in COMMAND_SPECS', missingFromSpecs.length === 0, JSON.stringify(missingFromSpecs));

  const overlap = [...VALUE_FLAGS].filter((n) => BOOL_FLAGS.has(n)).sort();
  check('no flag is declared as both boolean and value-taking', overlap.length === 0, JSON.stringify(overlap));

  const unreadBools = [...BOOL_FLAGS].filter((n) => !read.has(n)).sort();
  check('every declared boolean flag is actually read somewhere', unreadBools.length === 0, JSON.stringify(unreadBools));
}
