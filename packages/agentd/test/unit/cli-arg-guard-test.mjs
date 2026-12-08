import '../lib/isolate.mjs';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { helpText, runCli } = await import('../../cli/index.mjs');
const { BOOL_FLAGS, KNOWN_FLAGS, POSITIONAL_LIMITS, QUEUE_SUBCOMMAND_LIMITS, SUBCOMMAND_LIMITS, VALUE_FLAGS, maxPositionals } =
  await import('../../cli/common.mjs');
const { check } = await import('../lib/scheduler.mjs');

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const CLI_DIR = join(ROOT, 'cli');

// Mirrors NO_POSITIONAL_COMMANDS in commands.mjs; used only to assert the two tables never overlap.
const NO_POSITIONAL = new Set(['list', 'ps', 'logs', 'restart', 'stop', 'uninstall', 'init', 'upgrade', 'ui', 'version']);

console.log('\n=== hbus CLI unknown-argument guards ===\n');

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
    name: 'doctor --probe still takes exactly one CLI name',
    argv: ['doctor', '--probe', 'codex', 'extra'],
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
    name: 'help reports an unknown topic but still prints the global help',
    argv: ['help', 'bogus'],
    code: 0,
    errHas: ['未知帮助主题'],
    outHas: ['hbus list'],
  },
  {
    name: 'doctor --help prints doctor-specific help instead of the global help',
    argv: ['doctor', '--help'],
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
    name: 'models rejects a second positional',
    argv: ['models', 'codex', 'extra'],
    code: 2,
    errHas: ['未知参数', '"extra"'],
  },
  {
    name: 'tail rejects a second positional',
    argv: ['tail', 'job-1', 'extra'],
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
    name: 'thread show rejects a third positional',
    argv: ['thread', 'show', 'topic', 'extra'],
    code: 2,
    errHas: ['未知参数'],
  },
  {
    name: 'thread queue promote allows topic + jobId but not a fifth positional',
    argv: ['thread', 'queue', 'promote', 'topic', 'job-1', 'extra'],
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

// 2. The global help must not present top-level lifecycle commands as doctor subcommands.
{
  const help = helpText();
  const doctorLine = help.split('\n').find((l) => l.includes('hbus doctor')) ?? '';
  check(
    'global help lists lifecycle commands as their own top-level entries',
    /^\s*hbus logs \[--lines <N>\]/m.test(help) && /^\s*hbus stop\b/m.test(help) && !/\|\s*logs/.test(doctorLine),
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
      maxPositionals('role', ['add', 'auditor', 'prompt', 'text']) === undefined,
    JSON.stringify({
      run: maxPositionals('run', ['a', 'b', 'c']),
      fanout: maxPositionals('fanout', ['a', 'b']),
      wait: maxPositionals('wait', ['job-1', 'job-2']),
      roleAdd: maxPositionals('role', ['add', 'auditor', 'prompt', 'text']),
    }),
  );
  check(
    'thread queue arity follows its subcommand',
    maxPositionals('thread', ['queue', 'topic']) === 2 &&
      maxPositionals('thread', ['queue', 'list', 'topic']) === 3 &&
      maxPositionals('thread', ['queue', 'promote', 'topic', 'job-1']) === 4,
    JSON.stringify({
      bare: maxPositionals('thread', ['queue', 'topic']),
      list: maxPositionals('thread', ['queue', 'list', 'topic']),
      promote: maxPositionals('thread', ['queue', 'promote', 'topic', 'job-1']),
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

// 4. Drift guard: every subcommand literal in the handlers must have a declared limit,
//    otherwise a new subcommand would silently accept extra positionals again.
{
  const subsOf = (file, name) => {
    const src = readFileSync(join(CLI_DIR, file), 'utf8');
    return new Set([...src.matchAll(new RegExp(`${name} === '([a-zA-Z-]+)'`, 'g'))].map((m) => m[1]));
  };

  const providerSubs = subsOf('provider.mjs', 'sub');
  const uncoveredProvider = [...providerSubs].filter((s) => !(s in SUBCOMMAND_LIMITS.provider)).sort();
  check('every provider subcommand has a positional limit', uncoveredProvider.length === 0, JSON.stringify(uncoveredProvider));

  // manage.mjs hosts both thread and role; role add/save/edit take prompt text and stay uncapped.
  const manageSubs = subsOf('manage.mjs', 'sub');
  const covered = new Set([...Object.keys(SUBCOMMAND_LIMITS.thread), ...Object.keys(SUBCOMMAND_LIMITS.role), 'add', 'save', 'edit']);
  const uncoveredManage = [...manageSubs].filter((s) => !covered.has(s)).sort();
  check('every thread/role subcommand has a positional limit or takes prompt text', uncoveredManage.length === 0, JSON.stringify(uncoveredManage));

  const queueSubs = subsOf('manage.mjs', 'qSub');
  const uncoveredQueue = [...queueSubs].filter((s) => !(s in QUEUE_SUBCOMMAND_LIMITS)).sort();
  check('every thread queue subcommand has a positional limit', uncoveredQueue.length === 0, JSON.stringify(uncoveredQueue));

  const unknownCommands = Object.keys(POSITIONAL_LIMITS).filter((c) => NO_POSITIONAL.has(c));
  check('no command is both positional-free and positional-limited', unknownCommands.length === 0, JSON.stringify(unknownCommands));
}

// 5. Every top-level command must answer --help with its own usage instead of the global help.
{
  const { subHelpText } = await import('../../cli/help.mjs');
  const listed = [...new Set([...helpText().matchAll(/^ {2}hbus ([a-z]+)/gm)].map((m) => m[1]))];
  const required = [...new Set([...listed, 'version', 'help'])];

  const missing = required.filter((c) => subHelpText(c) === null);
  check('every top-level command has its own help text', missing.length === 0, JSON.stringify({ required, missing }));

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

// 6. Drift guard: every flag the CLI reads must be declared, otherwise the unknown-flag
//    guard would start rejecting flags that actually work.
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

  const overlap = [...VALUE_FLAGS].filter((n) => BOOL_FLAGS.has(n)).sort();
  check('no flag is declared as both boolean and value-taking', overlap.length === 0, JSON.stringify(overlap));

  const unreadBools = [...BOOL_FLAGS].filter((n) => !read.has(n)).sort();
  check('every declared boolean flag is actually read somewhere', unreadBools.length === 0, JSON.stringify(unreadBools));
}
