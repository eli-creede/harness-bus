import { CoreError, call } from './client.mjs';
import { HOME_DIR, coreDir, adminKeyFile, hasAdminKeyFile, readGlobal, readProject, venvPython, writeAdminKeyFile, writeProject } from './config.mjs';
import { baseUrl, ensureRunning, health, installState, isSetUp, stop } from './service.mjs';

export const ROLES = {
  requirements: 'requirements-agent',
  executor: 'executor-agent',
  tester: 'tester-agent',
  scanner: 'scanner-agent',
};

export function roleOf(value) {
  if (value == null || value === '' || value === 'none') return null;
  if (!Object.hasOwn(ROLES, value)) throw new Error(`unknown SpecLock role "${value}"; use one of: ${Object.keys(ROLES).join(', ')}, or none`);
  return value;
}

function acpServer(config) {
  const [[name, s]] = Object.entries(config?.mcpServers ?? {});
  return { name, command: s.command, args: s.args ?? [], env: Object.entries(s.env ?? {}).map(([k, v]) => ({ name: k, value: String(v) })) };
}

async function asAdmin() {
  const base = await ensureRunning();
  return { base, key: readGlobal().adminKey };
}

const building = new Map();
export function ensureProject(projectId, name) {
  // Two executors made at once must not each make the project.
  if (!building.has(projectId)) building.set(projectId, makeProject(projectId, name).finally(() => building.delete(projectId)));
  return building.get(projectId);
}

async function makeProject(projectId, name) {
  const { base, key } = await asAdmin();
  const have = readProject(projectId);
  if (have.coreProjectId && have.adminKey) return { base, ...have };
  let coreProjectId = have.coreProjectId;
  if (!coreProjectId) {
    const existing = await call(base, 'GET', '/projects', { key });
    const taken = new Set(existing.map((p) => p.name));
    const wanted = taken.has(name) ? `${name} (${projectId})` : name;
    coreProjectId = (await call(base, 'POST', '/projects', { key, body: { name: wanted } })).id;
    writeProject(projectId, { ...have, coreProjectId });
  }
  const made = await call(base, 'POST', '/keys', { key, body: { role: 'project-admin', label: `dispatcher-${projectId}`, project_id: coreProjectId } });
  const next = { ...readProject(projectId), coreProjectId, adminKey: made.key, adminKeyId: made.id };
  writeProject(projectId, next);
  writeAdminKeyFile(projectId, made.key);
  return { base, ...next };
}

export function dispatcherServer(projectId) {
  const p = readProject(projectId);
  if (!p.coreProjectId || !p.adminKey) return null;
  if (!hasAdminKeyFile(projectId)) writeAdminKeyFile(projectId, p.adminKey);
  return { name: 'speclock', command: venvPython(), args: ['-m', 'speclock', 'mcp', '--key-file', adminKeyFile(projectId)], env: [{ name: 'SPECLOCK_HOME', value: HOME_DIR }] };
}

export async function projectAdmin(projectId, name) {
  const p = await ensureProject(projectId, name);
  return { base: p.base, key: p.adminKey, coreProjectId: p.coreProjectId };
}

export async function issueExecutorKey({ project, projectName, executor, role }) {
  const picked = roleOf(role);
  if (!picked) return null;
  const { base, key } = await asAdmin();
  const p = await ensureProject(project, projectName ?? project);
  const made = await call(base, 'POST', '/keys', { key, body: { role: ROLES[picked], label: `${project}-${executor}`, project_id: p.coreProjectId } });
  return { role: picked, keyId: made.id, keyFile: made.key_file, mcp: acpServer(made.mcp_config) };
}

export async function revokeKey(keyId) {
  if (!keyId) return;
  const { base, key } = await asAdmin();
  try {
    await call(base, 'DELETE', `/keys/${keyId}`, { key });
  } catch (err) {
    if (!(err instanceof CoreError) || err.status !== 404) throw err;
  }
}

export async function workLabels(projectId, ids) {
  const key = readProject(projectId).adminKey;
  if (!key || !ids?.length) return [];
  const base = baseUrl();
  const out = [];
  for (const id of [...new Set(ids)].slice(0, 6)) {
    try {
      const w = await call(base, 'GET', `/work/${id}`, { key, timeoutMs: 3000 });
      out.push({ id, title: w.block_title, version: w.version });
    } catch {
    }
  }
  return out;
}

export const coreProjectId = (projectId) => readProject(projectId).coreProjectId ?? null;

export async function status() {
  const s = installState();
  const up = await health();
  return { found: s.found, built: s.built, python: s.python, setUp: isSetUp(), running: Boolean(up), version: up?.version ?? null, url: baseUrl(), dir: coreDir(), home: HOME_DIR };
}
