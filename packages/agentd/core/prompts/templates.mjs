import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { GLOBAL_DIR, atomicWriteFile, atomicWriteJson } from '../base/index.mjs';
import { CONTEXTS, executorRules, stripComments } from './rules.mjs';

const BUILTIN_DIR = join(CONTEXTS, 'templates');
const userDir = () => process.env.AGENTD_TEMPLATES_DIR || join(GLOBAL_DIR, 'templates');
const userRolesDir = () => join(GLOBAL_DIR, 'roles');
const workspaceRolesDir = (cwd) => (cwd ? join(cwd, '.harness-bus', 'roles') : null);
const deletedFile = () => join(userDir(), '.deleted.json');
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
const KEYS = ['name', 'role', 'dir', 'type', 'model'];

function checkId(id) {
  if (!ID.test(String(id ?? ''))) {
    throw new Error('a role/template id is letters, digits, "-" and "_", at most 40, starting with a letter or digit');
  }
}

function parse(id, raw, source) {
  const text = String(raw).replace(/\r\n/g, '\n');
  const out = { id, name: id, role: '', dir: '.', type: '', model: '', prompt: text.trim(), source };
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text);
  if (!m) return out;
  for (const line of m[1].split('\n')) {
    const at = line.indexOf(':');
    if (at < 0) continue;
    const key = line.slice(0, at).trim();
    if (KEYS.includes(key)) out[key] = line.slice(at + 1).trim();
  }
  out.prompt = m[2].trim();
  if (!out.name) out.name = id;
  if (!out.dir) out.dir = '.';
  return out;
}

const oneLine = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();

function render(t) {
  const lines = KEYS.map((k) => `${k}: ${oneLine(t[k])}`).filter((l) => !l.endsWith(':'));
  return `---\n${lines.join('\n')}\n---\n\n${String(t.prompt ?? '').trim()}\n`;
}

function readDeleted() {
  try {
    const data = JSON.parse(readFileSync(deletedFile(), 'utf8'));
    return new Set(Array.isArray(data) ? data.map(String) : []);
  } catch {
    return new Set();
  }
}

function writeDeleted(set) {
  const file = deletedFile();
  if (set.size === 0) {
    try {
      rmSync(file, { force: true });
    } catch {
    }
    return;
  }
  atomicWriteJson(file, [...set].sort());
}

function readFrom(dir, id, source) {
  if (!dir) return null;
  try {
    return parse(id, readFileSync(join(dir, `${id}.md`), 'utf8'), source);
  } catch {
    return null;
  }
}

const hasBuiltIn = (id) => existsSync(join(BUILTIN_DIR, `${id}.md`));

function read(id, { cwd = null, deleted = readDeleted() } = {}) {
  const ws = readFrom(workspaceRolesDir(cwd), id, 'workspace');
  if (ws) return ws;
  const userRole = readFrom(userRolesDir(), id, 'user');
  if (userRole) return userRole;
  const user = readFrom(userDir(), id, 'user');
  if (user) return user;
  if (deleted.has(id)) return null;
  return readFrom(BUILTIN_DIR, id, 'builtin');
}

function collectIds(dir, out, skip = null) {
  if (!dir || !existsSync(dir)) return;
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.md')) continue;
    const id = f.slice(0, -3);
    if (!ID.test(id)) continue;
    if (skip?.has(id)) continue;
    out.add(id);
  }
}

export function listRoles({ cwd = null } = {}) {
  const deleted = readDeleted();
  const ids = new Set();
  collectIds(BUILTIN_DIR, ids, deleted);
  collectIds(userDir(), ids);
  collectIds(userRolesDir(), ids);
  collectIds(workspaceRolesDir(cwd), ids);
  return [...ids]
    .map((id) => read(id, { cwd, deleted }))
    .filter(Boolean)
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function getRole(id, { cwd = null } = {}) {
  if (!ID.test(String(id ?? ''))) return null;
  return read(id, { cwd });
}

export function saveRole({ id, name, role, dir, type, model, prompt }) {
  checkId(id);
  const t = {
    id,
    name: oneLine(name) || id,
    role: oneLine(role).slice(0, 500),
    dir: oneLine(dir) || '.',
    type: oneLine(type),
    model: oneLine(model).slice(0, 200),
    prompt: String(prompt ?? ''),
  };
  if (/^(\/|[A-Za-z]:|\\)/.test(t.dir) || t.dir.split(/[\\/]/).includes('..')) {
    throw new Error('a role directory must stay inside the workspace: "." or a relative path');
  }
  const file = join(userDir(), `${id}.md`);
  atomicWriteFile(file, render(t));
  // Clear any legacy global/roles/<id>.md shadow file so the newly saved role takes effect immediately.
  const altRoleFile = join(userRolesDir(), `${id}.md`);
  if (altRoleFile !== file && existsSync(altRoleFile)) {
    try {
      rmSync(altRoleFile, { force: true });
    } catch {
    }
  }
  const deleted = readDeleted();
  if (deleted.delete(id)) writeDeleted(deleted);
  return read(id, { deleted });
}

export function removeRole(id) {
  checkId(id);
  const userFile = join(userDir(), `${id}.md`);
  const altRoleFile = join(userRolesDir(), `${id}.md`);
  const hasUser = existsSync(userFile) || existsSync(altRoleFile);
  const builtIn = hasBuiltIn(id);
  const deleted = readDeleted();
  if (!hasUser && (!builtIn || deleted.has(id))) throw new Error(`unknown role "${id}"`);
  if (existsSync(userFile)) rmSync(userFile, { force: true });
  if (existsSync(altRoleFile)) rmSync(altRoleFile, { force: true });
  if (builtIn) {
    deleted.add(id);
    writeDeleted(deleted);
  }
  return { removed: id };
}

export function executorRulesFor(roleId, { cwd = null, baseRules = null } = {}) {
  const base = baseRules !== null ? baseRules : executorRules();
  const r = roleId ? getRole(roleId, { cwd }) : null;
  const extra = r ? stripComments(r.prompt) : '';
  return [base, extra].filter(Boolean).join('\n\n---\n\n');
}

export const listTemplates = listRoles;
export const getTemplate = getRole;
export const saveTemplate = saveRole;
export const removeTemplate = removeRole;
