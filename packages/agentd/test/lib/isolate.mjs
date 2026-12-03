import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'agentd-test-'));
const tmp = join(root, 'tmp');
mkdirSync(tmp);
process.env.AGENTD_DATA_DIR = join(root, 'data');
process.env.HBUS_NO_UPDATE_CHECK = '1';
process.env.TEMP = process.env.TMP = process.env.TMPDIR = tmp;

process.on('exit', () => {
  try {
    rmSync(root, { recursive: true, force: true });
  } catch {
  }
});
