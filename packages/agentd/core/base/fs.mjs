import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

let seq = 0;

export function atomicWriteFile(file, content, { mode = null } = {}) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${++seq}`;
  try {
    writeFileSync(tmp, content, mode != null ? { encoding: 'utf8', mode } : 'utf8');
    renameSync(tmp, file);
    if (mode != null) {
      // Best-effort permission tightening (no-op on Windows).
      try {
        chmodSync(file, mode);
      } catch {
      }
    }
  } catch (err) {
    try {
      rmSync(tmp, { force: true });
    } catch {
    }
    throw err;
  }
}

export function atomicWriteJson(file, value, opts) {
  atomicWriteFile(file, JSON.stringify(value, null, 2) + '\n', opts);
}
