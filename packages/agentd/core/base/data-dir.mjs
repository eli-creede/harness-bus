import { mkdirSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export const DATA_DIR = process.env.AGENTD_DATA_DIR ? resolve(process.env.AGENTD_DATA_DIR) : join(homedir(), '.harness-bus');
export const GLOBAL_DIR = join(DATA_DIR, 'global');
export const PROJECTS_DIR = join(DATA_DIR, 'projects');
export const WORKSPACES_DIR = join(DATA_DIR, 'workspaces');

export const PROJECT_SEP = '~';

const safe = (s) => {
  const t = String(s).replace(/[^\w.@-]/g, '_');
  return t === '.' || t === '..' || t === '' ? '_' : t;
};

export const projectIdOf = (name) => String(name).split(PROJECT_SEP)[0];

export const instanceIdOf = (name) => {
  const s = String(name);
  const i = s.indexOf(PROJECT_SEP);
  return i < 0 ? s : s.slice(i + PROJECT_SEP.length);
};

export const projectDir = (project) => join(PROJECTS_DIR, safe(project));

export function projectPath(name, ...parts) {
  return join(projectDir(projectIdOf(name)), ...parts);
}

export function projectIdsOnDisk() {
  try {
    return readdirSync(PROJECTS_DIR).filter((n) => statSync(join(PROJECTS_DIR, n)).isDirectory());
  } catch {
    return [];
  }
}

export const ensureDir = (dir) => mkdirSync(dir, { recursive: true });
