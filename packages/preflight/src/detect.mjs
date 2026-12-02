import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { binaryEnvKey, defaultBinDirs, findBinary } from '@harness-bus/drivers';
import { compareVersions } from './version.mjs';

export { binaryEnvKey, defaultBinDirs, findBinary };

export function dataDir() {
  if (process.env.AGENTD_DATA_DIR) return resolve(process.env.AGENTD_DATA_DIR);
  return join(homedir(), '.harness-bus');
}

export const manifestPath = () => process.env.AGENTD_CLIS_FILE || join(dataDir(), 'global', 'clis.json');

export const ownPrefix = () => join(dataDir(), 'global', 'tools');

export function globalRoot(node = process.execPath) {
  if (process.env.AGENTD_NODE_MODULES) return process.env.AGENTD_NODE_MODULES;
  try {
    // On Windows npm is npm.cmd, which only a shell can start; one command string, so no argument is passed through the shell.
    const r = process.platform === 'win32'
      ? spawnSync('npm.cmd root -g', [], { encoding: 'utf8', timeout: 20_000, shell: true, windowsHide: true })
      : spawnSync('npm', ['root', '-g'], { encoding: 'utf8', timeout: 20_000, windowsHide: true });
    const out = String(r.stdout ?? '').trim().split(/\r?\n/).pop();
    if (r.status === 0 && out && existsSync(out)) return out;
  } catch {
  }
  // Windows puts global packages next to node.exe.
  const beside = join(dirname(node), 'node_modules');
  return existsSync(beside) ? beside : null;
}

export function defaultRoots(node = process.execPath) {
  const roots = [{ label: 'scaffold', path: join(ownPrefix(), 'node_modules') }];
  const g = globalRoot(node);
  if (g) roots.push({ label: 'global', path: g });
  return roots;
}

export function readPackage(root, name) {
  const dir = join(root, name);
  try {
    const json = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    return { dir, version: typeof json.version === 'string' ? json.version : null };
  } catch {
    return null;
  }
}

export function detectPackages(wanted, roots) {
  const out = {};
  for (const w of wanted) {
    const found = roots.map((r) => ({ ...readPackage(r.path, w.name), source: r.label })).filter((f) => f.dir);
    const exact = found.find((f) => f.version === w.version);
    const pick = exact ?? found[0] ?? null;
    let status = 'missing';
    if (pick) {
      const c = compareVersions(pick.version, w.version);
      status = c === 0 ? 'ok' : c === 1 ? 'newer' : c === -1 ? 'older' : 'unknown';
    }
    out[w.name] = {
      name: w.name,
      wanted: w.version,
      types: w.types,
      status,
      dir: pick?.dir ?? null,
      version: pick?.version ?? null,
      source: pick?.source ?? null,
      others: found.filter((f) => f !== pick).map((f) => ({ dir: f.dir, version: f.version, source: f.source })),
    };
  }
  return out;
}

export function readBinaryVersion(file, spawn = spawnSync) {
  try {
    const r = spawn(file, ['--version'], { encoding: 'utf8', timeout: 10_000, windowsHide: true, shell: /\.cmd$/i.test(file) });
    const text = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
    const m = text.match(/\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

export function detectBinaries(wanted, dirs, { env = process.env, readVersion = readBinaryVersion, platform = process.platform } = {}) {
  const out = {};
  const keyOf = (p) => (platform === 'win32' ? resolve(p).toLowerCase() : resolve(p));
  for (const w of wanted) {
    const seen = new Set();
    const found = [];
    const push = (file, source) => {
      const k = keyOf(file);
      if (seen.has(k)) return;
      seen.add(k);
      found.push({ dir: file, version: readVersion(file), source });
    };
    const envKey = binaryEnvKey(w.name);
    if (env[envKey] && existsSync(env[envKey])) push(env[envKey], envKey);
    for (const d of dirs) {
      const file = findBinary(d.path, w.name, platform);
      if (file) push(file, d.label);
    }
    const exact = found.find((f) => f.version === w.version);
    const pick = exact ?? found[0] ?? null;
    let status = 'missing';
    if (pick) {
      const c = compareVersions(pick.version, w.version);
      status = c === 0 ? 'ok' : c === 1 ? 'newer' : c === -1 ? 'older' : 'unknown';
    }
    out[w.name] = {
      name: w.name,
      wanted: w.version,
      types: w.types,
      status,
      dir: pick?.dir ?? null,
      version: pick?.version ?? null,
      source: pick?.source ?? null,
      others: found.filter((f) => f !== pick).map((f) => ({ dir: f.dir, version: f.version, source: f.source })),
    };
  }
  return out;
}
