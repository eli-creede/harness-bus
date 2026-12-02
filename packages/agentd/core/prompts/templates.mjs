import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteFile } from '../base/index.mjs';
import { CONTEXTS, executorRules, isSpecRole, specRules, stripComments } from './rules.mjs';

const DIR = process.env.AGENTD_TEMPLATES_DIR || join(CONTEXTS, 'templates');
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
const KEYS = ['name', 'role', 'dir', 'type', 'model', 'spec'];
const ALL_KEYS = [...KEYS, 'preset'];

function checkId(id) {
  if (!ID.test(String(id ?? ''))) throw new Error('a template id is letters, digits, "-" and "_", at most 40, starting with a letter or digit');
}

function parse(id, raw) {
  const text = String(raw).replace(/\r\n/g, '\n');
  const out = { id, name: id, role: '', dir: '.', type: '', model: '', spec: '', preset: '', prompt: text.trim() };
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text);
  if (!m) return out;
  for (const line of m[1].split('\n')) {
    const at = line.indexOf(':');
    if (at < 0) continue;
    const key = line.slice(0, at).trim();
    if (ALL_KEYS.includes(key)) out[key] = line.slice(at + 1).trim();
  }
  out.prompt = m[2].trim();
  if (!out.name) out.name = id;
  if (!out.dir) out.dir = '.';
  if (!isSpecRole(out.spec)) out.spec = '';
  return out;
}

const oneLine = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();

function render(t) {
  const lines = KEYS.map((k) => `${k}: ${oneLine(t[k])}`);
  if (oneLine(t.preset)) lines.push(`preset: ${oneLine(t.preset)}`);
  return `---\n${lines.join('\n')}\n---\n\n${String(t.prompt ?? '').trim()}\n`;
}

function read(id) {
  try {
    return parse(id, readFileSync(join(DIR, `${id}.md`), 'utf8'));
  } catch {
    return null;
  }
}

export function listTemplates() {
  if (!existsSync(DIR)) return [];
  return readdirSync(DIR)
    .filter((f) => f.endsWith('.md'))
    .map((f) => read(f.slice(0, -3)))
    .filter(Boolean)
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function getTemplate(id) {
  if (!ID.test(String(id ?? ''))) return null;
  return read(id);
}

export function saveTemplate({ id, name, role, dir, type, model, spec, preset, prompt }) {
  checkId(id);
  if (spec && !isSpecRole(spec)) throw new Error(`unknown spec role "${spec}"; use requirements, executor, tester, scanner, or leave it empty`);
  const t = { id, name: oneLine(name) || id, role: oneLine(role).slice(0, 500), dir: oneLine(dir) || '.', type: oneLine(type), model: oneLine(model).slice(0, 200), spec: oneLine(spec), preset: oneLine(preset).slice(0, 40), prompt: String(prompt ?? '') };
  if (/^(\/|[A-Za-z]:|\\)/.test(t.dir) || t.dir.split(/[\\/]/).includes('..')) throw new Error('a template directory is inside the project: "." or a relative path');
  const file = join(DIR, `${id}.md`);
  atomicWriteFile(file, render(t));
  return read(id);
}

export function removeTemplate(id) {
  checkId(id);
  const file = join(DIR, `${id}.md`);
  if (!existsSync(file)) throw new Error(`unknown template "${id}"`);
  rmSync(file);
  return { removed: id };
}

export function executorRulesFor(templateId, specRole = null, baseRules = null) {
  const base = baseRules !== null ? baseRules : executorRules();
  const t = templateId ? getTemplate(templateId) : null;
  const extra = t ? stripComments(t.prompt) : '';
  return [base, extra, specRules(specRole)].filter(Boolean).join('\n\n---\n\n');
}
