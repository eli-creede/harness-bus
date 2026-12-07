import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// `hbus ui` opens the dashboard with xdg-open/open. When that opener is not installed,
// spawn reports ENOENT as an async 'error' event; unhandled, it kills the CLI.
const common = fileURLToPath(new URL('../../cli/common.mjs', import.meta.url));
const emptyPath = mkdtempSync(join(tmpdir(), 'hbus-no-opener-'));
try {
  const script = `import(${JSON.stringify(common)}).then(({ openBrowser }) => {
    openBrowser('http://127.0.0.1:1/');
    setTimeout(() => process.exit(0), 300);
  });`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    env: { ...process.env, PATH: emptyPath, Path: emptyPath },
  });
  assert.equal(r.status, 0, `openBrowser crashed without an opener: ${r.stderr}`);
  console.log('open-browser test passed');
} finally {
  rmSync(emptyPath, { recursive: true, force: true });
}
