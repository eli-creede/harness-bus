import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PROJECT_SEP, atomicWriteJson, projectDir, projectIdsOnDisk } from '../base/index.mjs';
import { AGENTS } from '../env/index.mjs';

export const SEP = PROJECT_SEP;
export const keyOf = (project, id) => `${project}${SEP}${id}`;

const ID_RE = /^\p{L}[\p{L}\p{N}_-]{0,31}$/u;
const fileOf = (id) => join(projectDir(id), 'project.json');
const log = (...a) => process.stderr.write(`[projects] ${a.join(' ')}\n`);

let projects = [];
let specMcp = (entry) => entry;

export function setSpecMcpResolver(fn) {
  specMcp = typeof fn === 'function' ? fn : (entry) => entry;
}

export function resolveSpecMcp(entry) {
  return specMcp(entry);
}

export function checkId(kind, id) {
  if (!ID_RE.test(String(id ?? ''))) {
    throw new Error(`${kind} name must start with a letter and use only letters, digits, "-" or "_" (max 32)`);
  }
}

export function cleanCompactAt(v) {
  if (v == null || v === '' || v === 0) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 10_000) throw new Error('compactAt must be a token count of at least 10000, or empty for never');
  return Math.round(n);
}

export function saveProject(project) {
  atomicWriteJson(fileOf(project.id), project);
}

export function loadProjectsFromDisk() {
  const loaded = [];
  for (const id of projectIdsOnDisk()) {
    try {
      if (!existsSync(fileOf(id))) continue;
      const p = JSON.parse(readFileSync(fileOf(id), 'utf8'));
      if (!p?.id || p.id !== id || !p.root) continue;
      if (projects.some((x) => x.id === p.id)) continue;
      p.instances = (p.instances ?? []).filter((i) => i?.id && AGENTS[i.type]);
      projects.push(p);
      loaded.push(p);
    } catch (err) {
      log(`project "${id}" unreadable, ignoring:`, err.message);
    }
  }
  return loaded;
}

export function allProjects() {
  return projects;
}

export function pushProject(project) {
  projects.push(project);
}

export function removeProjectRecord(id) {
  projects = projects.filter((p) => p.id !== id);
}

export function findProject(id) {
  const p = projects.find((x) => x.id === id);
  if (!p) throw new Error(`unknown project "${id}"`);
  return p;
}

export function projectRoot(id) {
  return findProject(id).root;
}

export function projectName(id) {
  return findProject(id).name;
}

export function hasProject(id) {
  return projects.some((p) => p.id === id);
}

export function specOf(projectId, id) {
  return findProject(projectId).instances.find((i) => i.id === id)?.spec ?? null;
}
