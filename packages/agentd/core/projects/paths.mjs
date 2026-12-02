import { existsSync, mkdirSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'target', '__pycache__']);

export function isDir(p) {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export function resolveInside(root, dir) {
  const target = resolve(root, String(dir ?? '.') || '.');
  const rel = relative(root, target);
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`directory "${dir}" is outside the project root`);
  }
  if (!isDir(target)) throw new Error(`directory does not exist: ${target}`);
  // Reject symlinks inside the root whose real target escapes it.
  const real = realpathSync(target);
  const realRoot = realpathSync(root);
  const rel2 = relative(realRoot, real);
  if (rel2.startsWith('..') || isAbsolute(rel2)) throw new Error(`directory "${dir}" resolves outside the project root`);
  return target;
}

export function ensureInside(root, dir) {
  const target = resolve(root, String(dir ?? '.') || '.');
  const rel = relative(root, target);
  if (rel.startsWith('..') || isAbsolute(rel)) throw new Error(`directory "${dir}" is outside the project root`);
  // Validate the deepest existing ancestor before creating directories so symlinks cannot escape root.
  const realRoot = realpathSync(root);
  let probe = target;
  while (!existsSync(probe)) {
    const parent = dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  if (existsSync(probe)) {
    const realAncestor = realpathSync(probe);
    const relAncestor = relative(realRoot, realAncestor);
    if (relAncestor.startsWith('..') || isAbsolute(relAncestor)) {
      throw new Error(`directory "${dir}" resolves outside the project root`);
    }
  }
  if (!existsSync(target)) mkdirSync(target, { recursive: true });
  return resolveInside(root, dir);
}

export function scanProjectDirs(root) {
  const out = [];
  const walk = (abs, rel, depth) => {
    let names = [];
    try {
      names = readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of names) {
      if (!e.isDirectory() || e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
      const r = `${rel}/${e.name}`;
      out.push(r);
      if (depth > 1) walk(join(abs, e.name), r, depth - 1);
    }
  };
  walk(root, '.', 2);
  return { root, dirs: out.sort() };
}
