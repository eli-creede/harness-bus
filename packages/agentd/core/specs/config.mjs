import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG, GLOBAL_DIR, atomicWriteFile, atomicWriteJson, projectPath } from '../base/index.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const section = () => CONFIG.speclock ?? {};

const isCore = (dir) => existsSync(join(dir, 'pyproject.toml')) && existsSync(join(dir, 'packages', 'config'));
export const OWN_CORE_DIR = join(GLOBAL_DIR, 'tools', 'speclock-core');
const SIBLING_CORE_DIR = join(ROOT, '..', '..', '..', 'speclock-core');
export function coreDir() {
  const configured = process.env.AGENTD_SPECLOCK_DIR || section().dir;
  if (configured) return configured;
  return [OWN_CORE_DIR, SIBLING_CORE_DIR].find(isCore) ?? OWN_CORE_DIR;
}
export const corePort = () => Number(process.env.AGENTD_SPECLOCK_PORT || section().port || 47821);
export const coreUrl = () => `http://127.0.0.1:${corePort()}`;

export const HOME_DIR = join(GLOBAL_DIR, '.speclock');
const GLOBAL_FILE = join(GLOBAL_DIR, 'specs.json');

export const venvPython = () => join(coreDir(), '.venv', process.platform === 'win32' ? join('Scripts', 'python.exe') : join('bin', 'python'));

function read(file) {
  try {
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) ?? {}) : {};
  } catch {
    return {};
  }
}

function write(file, value) {
  atomicWriteJson(file, value, { mode: 0o600 });
}

export const readGlobal = () => read(GLOBAL_FILE);
export const writeGlobal = (value) => write(GLOBAL_FILE, value);

export const readProject = (id) => read(projectPath(id, 'specs.json'));
export const writeProject = (id, value) => write(projectPath(id, 'specs.json'), value);

export const adminKeyFile = (id) => projectPath(id, 'specs-admin.key');
export function writeAdminKeyFile(id, key) {
  const file = adminKeyFile(id);
  atomicWriteFile(file, `${key}\n`, { mode: 0o600 });
  return file;
}
export const hasAdminKeyFile = (id) => existsSync(adminKeyFile(id));
