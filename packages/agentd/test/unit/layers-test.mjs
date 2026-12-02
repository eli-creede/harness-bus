import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { check } from '../lib/scheduler.mjs';

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const rel = (f) => relative(ROOT, f).replace(/\\/g, '/');

function sources(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (name === 'node_modules' || name === 'data') continue;
    if (statSync(p).isDirectory()) out.push(...sources(p));
    else if (/\.(mjs|ts)$/.test(name)) out.push(p);
  }
  return out;
}

const stripComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

function packagesOf(file) {
  const text = stripComments(readFileSync(file, 'utf8'));
  return [...text.matchAll(/\b(?:from|import)\s*\(?\s*['"](@harness-bus\/[^'"]+)['"]/g)].map((m) => m[1]);
}

function importsOf(file) {
  const text = stripComments(readFileSync(file, 'utf8'));
  const specs = [...text.matchAll(/\b(?:from|import)\s*\(?\s*['"](\.[^'"]+)['"]/g)].map((m) => m[1]);
  return specs.map((s) => rel(resolve(dirname(file), s)));
}

console.log('\n=== layers ===\n');

const files = ['core', 'daemon', 'client', 'extension', 'pi-adapter', 'mcp'].flatMap((d) => sources(join(ROOT, d)));
const graph = new Map(files.map((f) => [rel(f), importsOf(f)]));

const DEPS = {
  'core/base': [],
  'core/records': ['core/base'],
  'core/prompts': ['core/base'],
  'core/pi': ['core/base'],
  'core/specs': ['core/base'],
  'core/env': ['core/base'],
  'core/providers': ['core/base', 'core/env'],
  'core/pool': ['core/base', 'core/records', 'core/env', 'core/providers'],
  'core/dispatcher': ['core/base', 'core/pi', 'core/prompts', 'core/env', 'core/providers', 'core/pool'],
  'core/projects': ['core/base', 'core/prompts', 'core/records', 'core/env', 'core/providers', 'core/pool'],
};
const GROUPS = [
  ...Object.keys(DEPS),
  'core/pool/support',
  'core/pool/acp',
  'pi-adapter',
  'client',
  'mcp',
  'mcp/tools',
  'extension',
  'extension/tools',
];
const EXTRA_ENTRIES = new Set(['mcp/server.mjs', 'extension/agent-router.ts']);
const DRIVERS_ALLOWED = ['core/env/', 'core/providers/', 'core/pool/'];
const DAEMON_FS_ALLOWED = new Set(['daemon/server.mjs', 'daemon/lifecycle.mjs']);

const groupOf = (f) => [...GROUPS].sort((a, b) => b.length - a.length).find((g) => f.startsWith(`${g}/`)) ?? null;
const topGroupOf = (f) => Object.keys(DEPS).find((g) => f.startsWith(`${g}/`)) ?? null;
const entryOf = (g) => (g.startsWith('extension') ? `${g}/index.ts` : `${g}/index.mjs`);

const missing = GROUPS.map(entryOf).filter((f) => !graph.has(f));
check('every group has its index barrel', missing.length === 0, missing.join(', '));
const loose = [...graph.keys()].filter((f) => /^core\/[^/]+\.mjs$/.test(f));
check('nothing sits loose at the top of core/', loose.length === 0, loose.join(', '));

const violations = (rule, test) => {
  const bad = [];
  for (const [file, imports] of graph) for (const to of imports) if (test(file, to)) bad.push(`${file} -> ${to}`);
  return check(rule, bad.length === 0, bad.join('; '));
};

violations('outside a group, only its barrel index is imported', (from, to) => {
  const g = groupOf(to);
  return Boolean(g && !from.startsWith(`${g}/`) && to !== entryOf(g) && !EXTRA_ENTRIES.has(to));
});

violations('a group only reaches the groups listed for it', (from, to) => {
  const a = topGroupOf(from);
  const b = topGroupOf(to);
  return a && b && a !== b && !DEPS[a].includes(b);
});

violations('core/pool/support does not reach acp or top-level pool', (from, to) =>
  from.startsWith('core/pool/support/') && to.startsWith('core/pool/') && !to.startsWith('core/pool/support/'),
);
violations('core/pool/support only reaches base and env outside pool', (from, to) => {
  if (!from.startsWith('core/pool/support/')) return false;
  const b = topGroupOf(to);
  return b && b !== 'core/pool' && !['core/base', 'core/env'].includes(b);
});
violations('core/pool/acp does not reach top-level pool', (from, to) =>
  from.startsWith('core/pool/acp/') && to.startsWith('core/pool/') && !to.startsWith('core/pool/acp/') && !to.startsWith('core/pool/support/'),
);
violations('pi-adapter only reaches core/pi', (from, to) =>
  from.startsWith('pi-adapter/') && !to.startsWith('pi-adapter/') && to !== 'core/pi/index.mjs',
);
violations('client only reaches core/base outside itself', (from, to) =>
  from.startsWith('client/') && !to.startsWith('client/') && to !== 'core/base/index.mjs',
);
violations('mcp only reaches client/index.mjs outside itself', (from, to) =>
  from.startsWith('mcp/') && !to.startsWith('mcp/') && to !== 'client/index.mjs',
);
violations('extension only reaches client/index.mjs outside itself', (from, to) =>
  from.startsWith('extension/') && !to.startsWith('extension/') && to !== 'client/index.mjs',
);

violations('core imports nothing from the daemon, the client, the extension or the adapter', (from, to) => from.startsWith('core/') && !to.startsWith('core/'));
violations('mcp and extension import nothing from core', (from, to) => (from.startsWith('mcp/') || from.startsWith('extension/')) && to.startsWith('core/'));
violations('nothing imports the daemon from outside it', (from, to) => !from.startsWith('daemon/') && to.startsWith('daemon/'));
violations('the operation files do not import each other', (from, to) => from.startsWith('daemon/ops/') && to.startsWith('daemon/ops/') && from !== 'daemon/ops/index.mjs');

const daemonFs = files
  .map(rel)
  .filter((f) => f.startsWith('daemon/') && !DAEMON_FS_ALLOWED.has(f))
  .filter((f) => /\b(?:from|import)\s*\(?\s*['"](?:node:)?fs(?:\/promises)?['"]/.test(stripComments(readFileSync(join(ROOT, f), 'utf8'))));
check('daemon has no direct fs imports outside endpoint discovery files', daemonFs.length === 0, daemonFs.join(', '));

const entryProblems = [];
for (const g of GROUPS) {
  const file = entryOf(g);
  if (!graph.has(file)) continue;
  const code = stripComments(readFileSync(join(ROOT, file), 'utf8')).trim();
  const statements = code.split(';').map((s) => s.trim()).filter(Boolean);
  for (const s of statements) if (!/^export\s+(\*|\{[^}]*\})\s+from\s+['"]\.\/[^'"]+['"]$/.test(s)) entryProblems.push(`${file}: ${s.slice(0, 60)}`);
  for (const to of graph.get(file)) if (!to.startsWith(`${g}/`)) entryProblems.push(`${file} -> ${to}`);
}
check('an index barrel only re-exports files of its own group', entryProblems.length === 0, entryProblems.join('; '));

const usesDrivers = files.filter((f) => packagesOf(f).includes('@harness-bus/drivers')).map(rel);
check(
  'only env, providers, and pool use the drivers package',
  usesDrivers.every((f) => DRIVERS_ALLOWED.some((p) => f.startsWith(p))),
  usesDrivers.filter((f) => !DRIVERS_ALLOWED.some((p) => f.startsWith(p))).join(', '),
);
function driverSources() {
  const dir = join(ROOT, '..', 'drivers');
  return sources(dir)
    .filter((f) => !/[\\/]test[\\/]/.test(f))
    .map((f) => stripComments(readFileSync(f, 'utf8')))
    .join('\n');
}
check('the drivers package imports nothing of the scaffold', !/@harness-bus|\.\.\/agentd/.test(driverSources()), 'a driver imports outside itself');

function resolveNode(spec) {
  if (graph.has(spec)) return spec;
  if (spec.endsWith('.js') && graph.has(`${spec.slice(0, -3)}.ts`)) return `${spec.slice(0, -3)}.ts`;
  if (graph.has(`${spec}.ts`)) return `${spec}.ts`;
  if (graph.has(`${spec}.mjs`)) return `${spec}.mjs`;
  return null;
}

const cycles = [];
const state = new Map();
const stack = [];
function dfs(node) {
  state.set(node, 1);
  stack.push(node);
  for (const raw of graph.get(node) ?? []) {
    const next = resolveNode(raw);
    if (!next) continue;
    const st = state.get(next) ?? 0;
    if (st === 1) cycles.push([...stack.slice(stack.indexOf(next)), next].join(' -> '));
    else if (st === 0) dfs(next);
  }
  stack.pop();
  state.set(node, 2);
}
for (const node of graph.keys()) if ((state.get(node) ?? 0) === 0) dfs(node);
check('the agentd import graph has zero static cycles', cycles.length === 0, cycles.join('; '));

console.log(process.exitCode ? '\n=> ✗ LAYERS BROKEN' : '\n=> ✓ LAYERS OK');
process.exit(process.exitCode ?? 0);
