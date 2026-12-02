import '../lib/isolate.mjs';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

function walkMjs(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walkMjs(p));
    else if (name.endsWith('.mjs')) out.push(p);
  }
  return out;
}

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const { buildOps } = await import('../../daemon/ops/index.mjs');
const { DISPATCHER_ALLOWED, AGENT_ARG_OPS } = await import('../../daemon/guard.mjs');
const { check } = await import('../lib/scheduler.mjs');

console.log('\n=== operation table ===\n');

const ctx = { protocol: 3, startedAt: 'now', idleInstanceMs: 1000 };
const ops = buildOps(ctx);
const names = Object.keys(ops);

check('the table builds with operations in it', names.length > 50, String(names.length));
check('every operation is a function', names.every((n) => typeof ops[n] === 'function'));
const { executorOps } = await import('../../daemon/ops/executors.mjs');
const { systemOps } = await import('../../daemon/ops/system.mjs');
const { projectOps } = await import('../../daemon/ops/projects.mjs');
const { providerOps } = await import('../../daemon/ops/providers.mjs');
const { runOps } = await import('../../daemon/ops/run.mjs');
const { specOps } = await import('../../daemon/ops/specs.mjs');
const { dispatcherOps } = await import('../../daemon/ops/dispatcher.mjs');
const parts = { executors: executorOps(ctx), system: systemOps(ctx), projects: projectOps(ctx), providers: providerOps(ctx), run: runOps(ctx), dispatcher: dispatcherOps(ctx), specs: specOps(ctx) };

const owners = new Map();
for (const [file, part] of Object.entries(parts)) for (const n of Object.keys(part)) owners.set(n, [...(owners.get(n) ?? []), file]);
check('each file of daemon/ops/ contributes operations', Object.values(parts).every((p) => Object.keys(p).length > 0), Object.entries(parts).map(([f, p]) => `${f}:${Object.keys(p).length}`).join(' '));
check('a name appears in exactly one file', [...owners.values()].every((f) => f.length === 1));
check('the table is the sum of the files', names.length === owners.size);

const calledIn = (file) => {
  const text = readFileSync(file, 'utf8');
  return [...text.matchAll(/\b(?:call|callDaemon)\(\s*['"]([A-Za-z]+(?:\.[A-Za-z]+)?)['"]/g)].map((m) => m[1]);
};
const sources = [
  ...readdirSync(join(ROOT, '..', 'backend', 'src')).filter((f) => f.endsWith('.mjs')).map((f) => join(ROOT, '..', 'backend', 'src', f)),
  join(ROOT, 'extension', 'agent-router.ts'),
  ...readdirSync(join(ROOT, 'extension', 'router', 'tools')).filter((f) => f.endsWith('.ts')).map((f) => join(ROOT, 'extension', 'router', 'tools', f)),
  ...walkMjs(join(ROOT, 'mcp')),
];
for (const file of sources) {
  const missing = [...new Set(calledIn(file))].filter((n) => !(n in ops));
  check(`${file.split(/[\\/]/).slice(-2).join('/')} only calls operations that exist`, missing.length === 0, missing.join(', '));
}

const unknownAllowed = [...DISPATCHER_ALLOWED].filter((n) => !(n in ops));
check('every operation allowed for the dispatcher exists', unknownAllowed.length === 0, unknownAllowed.join(', '));
const unknownScoped = [...AGENT_ARG_OPS].filter((n) => !(n in ops));
check('every operation that names an agent exists', unknownScoped.length === 0, unknownScoped.join(', '));

console.log(process.exitCode ? '\n=> ✗ OPERATION TABLE BROKEN' : '\n=> ✓ OPERATION TABLE OK');
process.exit(process.exitCode ?? 0);
