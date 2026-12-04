import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { PROJECT_SEP, WORKSPACES_DIR, atomicWriteJson, ensureDir } from '../base/index.mjs';

export const SEP = PROJECT_SEP;
export const keyOf = (workspaceId, threadId) => `${workspaceId}${SEP}${threadId}`;
export const EPHEMERAL_KEEP_MAX = 20;
export const EPHEMERAL_KEEP_MS = 24 * 3600 * 1000;

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function checkId(kind, id) {
  if (!ID_RE.test(String(id ?? ''))) {
    throw new Error(`${kind} id must be 1-64 safe characters starting with a letter or digit`);
  }
}

export const workspaceFile = (workspaceId) => join(WORKSPACES_DIR, workspaceId, 'threads.json');

const workspaces = new Map();

export function allWorkspaces() {
  return [...workspaces.values()];
}

export function getWorkspace(id) {
  return workspaces.get(id) ?? null;
}

export function findWorkspaceByRoot(root) {
  const cmp = process.platform === 'win32' ? root.toLowerCase() : root;
  for (const ws of workspaces.values()) {
    const wCmp = process.platform === 'win32' ? ws.root.toLowerCase() : ws.root;
    if (wCmp === cmp) return ws;
  }
  return null;
}

export function pruneEphemeralList(list, { now = Date.now(), keepMax = EPHEMERAL_KEEP_MAX, keepMs = EPHEMERAL_KEEP_MS, busyIds = null } = {}) {
  const persistent = [];
  const ephemeral = [];
  for (const t of list ?? []) {
    if (!t.ephemeral) {
      persistent.push(t);
      continue;
    }
    const ts = Date.parse(t.lastActiveAt || t.createdAt || '') || now;
    if (busyIds?.has(t.id) || now - ts <= keepMs) ephemeral.push(t);
  }
  ephemeral.sort((a, b) => Number(Boolean(busyIds?.has(b.id))) - Number(Boolean(busyIds?.has(a.id))) || String(b.lastActiveAt || b.createdAt || '').localeCompare(String(a.lastActiveAt || a.createdAt || '')));
  const busyCount = busyIds ? ephemeral.filter((t) => busyIds.has(t.id)).length : 0;
  return [...persistent, ...ephemeral.slice(0, Math.max(keepMax, busyCount))];
}

export function saveWorkspace(ws, { busyIds = null } = {}) {
  const before = Array.isArray(ws.threads) ? ws.threads : [];
  const trimmed = pruneEphemeralList(before, { busyIds });
  const keptIds = new Set(trimmed.map((t) => t.id));
  const dropped = before.filter((t) => !keptIds.has(t.id));
  ws.threads = trimmed;
  const payload = {
    id: ws.id,
    root: ws.root,
    label: ws.label || basename(ws.root) || ws.id,
    updatedAt: ws.updatedAt || new Date().toISOString(),
    threads: trimmed,
  };
  ensureDir(join(WORKSPACES_DIR, ws.id));
  atomicWriteJson(workspaceFile(ws.id), payload);
  return { dropped };
}

export function upsertWorkspace({ id, root, label }) {
  let ws = workspaces.get(id);
  if (!ws) {
    ws = {
      id,
      root,
      label: label || basename(root) || id,
      updatedAt: new Date().toISOString(),
      threads: [],
    };
    workspaces.set(id, ws);
    saveWorkspace(ws);
  }
  return ws;
}

export function deleteWorkspace(id) {
  workspaces.delete(id);
  try {
    rmSync(join(WORKSPACES_DIR, id), { recursive: true, force: true });
  } catch {
  }
}

export function loadWorkspacesFromDisk() {
  workspaces.clear();
  if (!existsSync(WORKSPACES_DIR)) return [];
  for (const name of readdirSync(WORKSPACES_DIR)) {
    const dir = join(WORKSPACES_DIR, name);
    try {
      if (!statSync(dir).isDirectory()) continue;
      const file = workspaceFile(name);
      if (!existsSync(file)) continue;
      const raw = JSON.parse(readFileSync(file, 'utf8'));
      if (!raw || typeof raw !== 'object' || !raw.root) continue;
      const loaded = Array.isArray(raw.threads) ? raw.threads.map((t) => ({ ...t, ephemeral: Boolean(t.ephemeral) })) : [];
      const ws = {
        id: String(raw.id || name),
        root: String(raw.root),
        label: String(raw.label || basename(String(raw.root)) || name),
        updatedAt: raw.updatedAt || new Date().toISOString(),
        threads: pruneEphemeralList(loaded),
      };
      workspaces.set(ws.id, ws);
    } catch {
    }
  }
  return [...workspaces.values()];
}

export function clearMemoryStore() {
  workspaces.clear();
}
