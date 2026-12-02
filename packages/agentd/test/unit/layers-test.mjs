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
  'core/pool': ['core/base', 'core/records'],
  'core/specs': ['core/base'],
  'core/dispatcher': ['core/base', 'core/pi', 'core/prompts', 'core/pool'],
  'core/projects': ['core/base', 'core/prompts', 'core/pool', 'core/records'],
};
const GROUPS = [...Object.keys(DEPS), 'core/pool/acp'];
const EXTENSION_MAY_REACH = ['core/records/reply.mjs'];

const groupOf = (f) => [...GROUPS].sort((a, b) => b.length - a.length).find((g) => f.startsWith(`${g}/`)) ?? null;
const topGroupOf = (f) => Object.keys(DEPS).find((g) => f.startsWith(`${g}/`)) ?? null;
const entryOf = (g) => `${g}/index.mjs`;

const missing = GROUPS.map(entryOf).filter((f) => !graph.has(f));
check('every group has its index.mjs', missing.length === 0, missing.join(', '));
const loose = [...graph.keys()].filter((f) => /^core\/[^/]+\.mjs$/.test(f));
check('nothing sits loose at the top of core/', loose.length === 0, loose.join(', '));

const violations = (rule, test) => {
  const bad = [];
  for (const [file, imports] of graph) for (const to of imports) if (test(file, to)) bad.push(`${file} -> ${to}`);
  return check(rule, bad.length === 0, bad.join('; '));
};

violations('outside a group, only its index.mjs is imported', (from, to) => {
  const g = groupOf(to);
  if (!g || from.startsWith(`${g}/`) || to === entryOf(g)) return false;
  return !(from.startsWith('extension/') && EXTENSION_MAY_REACH.includes(to));
});

violations('a group only reaches the groups listed for it', (from, to) => {
  const a = topGroupOf(from);
  const b = topGroupOf(to);
  return a && b && a !== b && !DEPS[a].includes(b);
});

violations('core imports nothing from the daemon, the client, the extension or the adapter', (from, to) => from.startsWith('core/') && !to.startsWith('core/'));
violations('nothing imports the daemon from outside it', (from, to) => !from.startsWith('daemon/') && to.startsWith('daemon/'));
violations('the operation files do not import each other', (from, to) => from.startsWith('daemon/ops/') && to.startsWith('daemon/ops/') && from !== 'daemon/ops/index.mjs');

const entryProblems = [];
for (const g of GROUPS) {
  const file = entryOf(g);
  if (!graph.has(file)) continue;
  const code = stripComments(readFileSync(join(ROOT, file), 'utf8')).trim();
  const statements = code.split(';').map((s) => s.trim()).filter(Boolean);
  for (const s of statements) if (!/^export\s+(\*|\{[^}]*\})\s+from\s+['"]\.\/[^'"]+['"]$/.test(s)) entryProblems.push(`${file}: ${s.slice(0, 60)}`);
  for (const to of graph.get(file)) if (!to.startsWith(`${g}/`)) entryProblems.push(`${file} -> ${to}`);
}
check('an index.mjs only re-exports files of its own group', entryProblems.length === 0, entryProblems.join('; '));

const usesDrivers = files.filter((f) => packagesOf(f).includes('@harness-bus/drivers')).map(rel);
check('only the pool uses the drivers package', usesDrivers.every((f) => f.startsWith('core/pool/')), usesDrivers.filter((f) => !f.startsWith('core/pool/')).join(', '));
function driverSources() {
  const dir = join(ROOT, '..', 'drivers');
  return sources(dir)
    .filter((f) => !/[\\/]test[\\/]/.test(f))
    .map((f) => stripComments(readFileSync(f, 'utf8')))
    .join('\n');
}
check('the drivers package imports nothing of the scaffold', !/@harness-bus|\.\.\/agentd/.test(driverSources()), 'a driver imports outside itself');

console.log(process.exitCode ? '\n=> ✗ LAYERS BROKEN' : '\n=> ✓ LAYERS OK');
process.exit(process.exitCode ?? 0);
