import { appendFileSync } from 'node:fs';

const FLUSH_MS = 250;
const pending = new Map();
let timer = null;

export function flushLogs(file = null) {
  if (file) {
    const text = pending.get(file);
    if (text == null) return;
    pending.delete(file);
    write(file, text);
  } else {
    clearTimeout(timer);
    timer = null;
    for (const [f, text] of [...pending]) {
      pending.delete(f);
      write(f, text);
    }
  }
}

function write(file, text) {
  try {
    appendFileSync(file, text, 'utf8');
  } catch {
  }
}

let exitHooked = false;
function ensureExitHook() {
  if (exitHooked) return;
  exitHooked = true;
  process.on('exit', () => flushLogs());
}

export function appendLog(file, text) {
  ensureExitHook();
  pending.set(file, (pending.get(file) ?? '') + text);
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    flushLogs();
  }, FLUSH_MS);
  timer.unref?.();
}
