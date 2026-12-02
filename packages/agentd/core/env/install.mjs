import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { binaryEnvKey, defaultBinDirs, findBinaryInDirs, getDriver } from '@harness-bus/drivers';
import { GLOBAL_DIR } from '../base/index.mjs';

export const CLIS_FILE = process.env.AGENTD_CLIS_FILE || join(GLOBAL_DIR, 'clis.json');

let cached = { mtime: -1, data: null };

export function readManifest() {
  try {
    const mtime = statSync(CLIS_FILE).mtimeMs;
    if (mtime !== cached.mtime) {
      const data = JSON.parse(readFileSync(CLIS_FILE, 'utf8'));
      cached = { mtime, data: data && typeof data === 'object' ? data : null };
    }
    return cached.data;
  } catch {
    return null;
  }
}

export function nodeBin() {
  return process.env.MCODE_NODE_BIN || readManifest()?.node || process.execPath;
}

const readVersion = (dir) => {
  try {
    return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version ?? null;
  } catch {
    return null;
  }
};

export function currentInstall() {
  const node = nodeBin();
  const manifest = readManifest();
  const fallbackRoot = process.env.AGENTD_NODE_MODULES || join(dirname(node), 'node_modules');
  const find = (name) => {
    const m = manifest?.packages?.[name];
    if (m?.dir && existsSync(join(m.dir, 'package.json'))) return m.dir;
    const dir = join(fallbackRoot, name);
    return existsSync(join(dir, 'package.json')) ? dir : null;
  };
  const findBin = (name) => {
    const override = process.env[binaryEnvKey(name)];
    if (override && existsSync(override)) return override;
    const m = manifest?.binaries?.[name];
    if (m?.path && existsSync(m.path)) return m.path;
    return findBinaryInDirs(name, defaultBinDirs());
  };
  return {
    node,
    dir: find,
    version: (name) => {
      const dir = find(name);
      return dir ? readVersion(dir) : null;
    },
    bin: findBin,
    binVersion: (name) => {
      const m = manifest?.binaries?.[name];
      return m?.path && existsSync(m.path) ? (m.version ?? null) : null;
    },
  };
}

export function piPaths() {
  return getDriver('pi').paths(currentInstall());
}
