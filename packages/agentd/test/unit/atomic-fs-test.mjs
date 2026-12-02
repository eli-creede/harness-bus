import '../lib/isolate.mjs';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atomicWriteFile, atomicWriteJson } from '../../core/base/index.mjs';
import { check } from '../lib/scheduler.mjs';

console.log('\n=== atomic fs ===\n');

const dir = mkdtempSync(join(tmpdir(), 'agentd-atomic-fs-'));
try {
  const nested = join(dir, 'a', 'b', 'cfg.json');
  atomicWriteJson(nested, { ok: true, n: 1 });
  check('atomicWriteJson creates parent dirs and writes formatted JSON', JSON.parse(readFileSync(nested, 'utf8')).n === 1);

  for (let i = 0; i < 20; i += 1) {
    atomicWriteJson(nested, { ok: true, n: i + 2 });
  }
  const leftovers = readdirSync(join(dir, 'a', 'b')).filter((f) => f.includes('.tmp-'));
  check('repeated atomic overwrites keep latest value and leave zero temp files', JSON.parse(readFileSync(nested, 'utf8')).n === 21 && leftovers.length === 0, leftovers.join(','));

  const secret = join(dir, 'secret.txt');
  atomicWriteFile(secret, 'token\n', { mode: 0o600 });
  check('atomicWriteFile supports mode option and preserves text content', readFileSync(secret, 'utf8') === 'token\n');

  const dirTarget = join(dir, 'is-a-dir');
  mkdirSync(dirTarget);
  let threw = false;
  try {
    atomicWriteFile(dirTarget, 'bad');
  } catch {
    threw = true;
  }
  const errLeftovers = readdirSync(dir).filter((f) => f.includes('.tmp-'));
  check('failed atomic rename throws and cleans up its temp file', threw && errLeftovers.length === 0 && existsSync(dirTarget), errLeftovers.join(','));
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(process.exitCode ? '\n=> ✗ ATOMIC FS BROKEN' : '\n=> ✓ ATOMIC FS OK');
process.exit(process.exitCode ?? 0);
