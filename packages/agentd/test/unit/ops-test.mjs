import '../lib/isolate.mjs';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

function walkSources(dir, extRe) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (name === 'node_modules' || name === 'dist' || name === 'data') continue;
    if (statSync(p).isDirectory()) out.push(...walkSources(p, extRe));
    else if (extRe.test(name)) out.push(p);
  }
  return out;
}

const stripComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const MONO_ROOT = dirname(dirname(ROOT));
const { buildOps } = await import('../../daemon/ops/index.mjs');
const { DISPATCHER_ALLOWED, AGENT_ARG_OPS } = await import('../../daemon/guard.mjs');
const { check } = await import('../lib/scheduler.mjs');

console.log('\n=== operation table & full-chain contracts ===\n');

const ctx = { protocol: 3, startedAt: 'now', idleInstanceMs: 1000 };
const ops = buildOps(ctx);
const names = Object.keys(ops);

check('the table builds with operations in it', names.length > 50, String(names.length));
check('every operation is a function', names.every((n) => typeof ops[n] === 'function'));
check('redundant wait op alias is removed', !('wait' in ops));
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
  const text = stripComments(readFileSync(file, 'utf8'));
  return [...text.matchAll(/\b(?:call|callDaemon)\(\s*['"]([A-Za-z]+(?:\.[A-Za-z]+)?)['"]/g)].map((m) => m[1]);
};
const opCallSources = [
  ...walkSources(join(MONO_ROOT, 'packages', 'backend', 'src'), /\.(mjs|ts)$/),
  ...walkSources(join(ROOT, 'extension'), /\.(mjs|ts)$/),
  ...walkSources(join(ROOT, 'mcp'), /\.(mjs|ts)$/),
];
for (const file of opCallSources) {
  const missing = [...new Set(calledIn(file))].filter((n) => !(n in ops));
  const label = relative(join(MONO_ROOT, 'packages'), file).replace(/\\/g, '/');
  check(`${label} only calls operations that exist`, missing.length === 0, missing.join(', '));
}

const unknownAllowed = [...DISPATCHER_ALLOWED].filter((n) => !(n in ops));
check('every operation allowed for the dispatcher exists', unknownAllowed.length === 0, unknownAllowed.join(', '));
const unknownScoped = [...AGENT_ARG_OPS].filter((n) => !(n in ops));
check('every operation that names an agent exists', unknownScoped.length === 0, unknownScoped.join(', '));

// Automatic Web Frontend <-> Backend HTTP/SSE route parity check (zero hand-maintained tables).
function readQuoted(text, start) {
  const quote = text[start];
  let i = start + 1;
  let out = '';
  let depth = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\') {
      out += text.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (quote === '`' && ch === '$' && text[i + 1] === '{') {
      depth += 1;
      out += '${';
      i += 2;
      continue;
    }
    if (depth > 0) {
      if (ch === '{') depth += 1;
      else if (ch === '}') depth -= 1;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === quote) return { value: out, end: i + 1 };
    out += ch;
    i += 1;
  }
  return null;
}

function replaceTemplateExprs(raw) {
  let out = '';
  let i = 0;
  while (i < raw.length) {
    if (raw[i] === '$' && raw[i + 1] === '{') {
      let depth = 1;
      let j = i + 2;
      while (j < raw.length && depth > 0) {
        if (raw[j] === '{') depth += 1;
        else if (raw[j] === '}') depth -= 1;
        j += 1;
      }
      const expr = raw.slice(i + 2, j - 1);
      if (/^pq\(|\?\s*['"`]\?/.test(expr.trim())) {
        // Query-string helper or conditional query string: ends the path portion.
        break;
      }
      out += ':p';
      i = j;
      continue;
    }
    out += raw[i];
    i += 1;
  }
  return out;
}

const normalizeRoute = (p) =>
  replaceTemplateExprs(p)
    .replace(/\?.*$/, '')
    .replace(/:[A-Za-z0-9_]+/g, ':p')
    .replace(/\/+$/, '');

const serverText = stripComments(readFileSync(join(MONO_ROOT, 'packages', 'backend', 'src', 'server.mjs'), 'utf8'));
const backendRoutes = new Set();
for (const m of serverText.matchAll(/\[\s*'(GET|POST|PUT|PATCH|DELETE)'\s*,\s*'(\/api\/[^']+)'/g)) {
  backendRoutes.add(`${m[1]} ${normalizeRoute(m[2])}`);
}
for (const m of serverText.matchAll(/req\.method\s*===\s*'([A-Z]+)'\s*&&\s*url\.pathname\s*===\s*'(\/api\/[^']+)'/g)) {
  backendRoutes.add(`${m[1]} ${normalizeRoute(m[2])}`);
}
check('backend server defines /api routes', backendRoutes.size > 40, String(backendRoutes.size));

function extractFrontendCalls(file) {
  const text = stripComments(readFileSync(file, 'utf8'));
  const vars = new Map();
  for (const m of text.matchAll(/\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*(?=['"`])/g)) {
    const q = readQuoted(text, m.index + m[0].length);
    if (q && q.value.startsWith('/api/')) vars.set(m[1], q.value);
  }
  const unions = new Map();
  for (const m of text.matchAll(/\b([A-Za-z_$][\w$]*)\s*:\s*((?:'[^']+'\s*\|\s*)+'[^']+')/g)) {
    unions.set(
      m[1],
      [...m[2].matchAll(/'([^']+)'/g)].map((x) => x[1]),
    );
  }
  const expand = (raw) => {
    let paths = [raw.replace(/^\$\{([A-Za-z_$][\w$]*)\}/, (full, v) => vars.get(v) ?? full)];
    for (const [ident, literals] of unions) {
      const token = `\${${ident}}`;
      paths = paths.flatMap((p) => (p.includes(token) ? literals.map((lit) => p.split(token).join(lit)) : [p]));
    }
    return paths;
  };

  const calls = [];
  for (const m of text.matchAll(/\bapi(?:<[^>\n]*>)?\(\s*['"]([A-Z]+)['"]\s*,\s*(?=['"`])/g)) {
    const q = readQuoted(text, m.index + m[0].length);
    if (!q) continue;
    for (const p of expand(q.value)) {
      if (p.startsWith('/api/')) calls.push(`${m[1]} ${normalizeRoute(p)}`);
    }
  }
  for (const m of text.matchAll(/\bnew\s+EventSource\(\s*(['"`])(\/api\/[^'"`]+)\1/g)) {
    calls.push(`GET ${normalizeRoute(m[2])}`);
  }
  return calls;
}

const webFiles = walkSources(join(MONO_ROOT, 'packages', 'web', 'src'), /\.(ts|tsx)$/);
const webCalls = [];
for (const f of webFiles) {
  const relFile = relative(join(MONO_ROOT, 'packages', 'web', 'src'), f).replace(/\\/g, '/');
  for (const sig of extractFrontendCalls(f)) webCalls.push({ file: relFile, sig });
}
check('web frontend makes /api calls', webCalls.length > 40, String(webCalls.length));
const missingWebRoutes = webCalls.filter((c) => !backendRoutes.has(c.sig));
check(
  'every web frontend /api call matches a real backend route',
  missingWebRoutes.length === 0,
  missingWebRoutes.map((c) => `${c.file}: ${c.sig}`).join('; '),
);

console.log(process.exitCode ? '\n=> ✗ OPERATION TABLE BROKEN' : '\n=> ✓ OPERATION TABLE OK');
process.exit(process.exitCode ?? 0);
