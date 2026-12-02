import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync, unlinkSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { atomicWriteJson } from '../base/index.mjs';

function head(file, bytes = 65536) {
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(bytes);
    const n = readSync(fd, buf, 0, buf.length, 0);
    return buf.toString('utf8', 0, n);
  } finally {
    closeSync(fd);
  }
}

const turnsCache = new Map();

export function firstUserText(file) {
  try {
    const fd = openSync(file, 'r');
    const buf = Buffer.alloc(65536);
    const n = readSync(fd, buf, 0, buf.length, 0);
    closeSync(fd);
    for (const line of buf.toString('utf8', 0, n).split('\n')) {
      let o;
      try {
        o = JSON.parse(line);
      } catch {
        continue;
      }
      const m = o?.message;
      if (m?.role !== 'user') continue;
      const t = typeof m.content === 'string' ? m.content : (m.content ?? []).map((c) => c.text ?? '').join(' ');
      if (t.trim()) return t.trim().replace(/\s+/g, ' ').slice(0, 60);
    }
  } catch {
  }
  return null;
}

export class SessionStore {
  constructor(dir) {
    this.dir = dir;
  }

  contains(file) {
    const norm = (p) => String(p).replace(/\\/g, '/').toLowerCase();
    return typeof file === 'string' && norm(file).startsWith(norm(this.dir).replace(/\/+$/, '') + '/');
  }

  labels() {
    try {
      return JSON.parse(readFileSync(join(this.dir, 'labels.json'), 'utf8'));
    } catch {
      return {};
    }
  }

  _saveLabels(labels) {
    atomicWriteJson(join(this.dir, 'labels.json'), labels);
  }

  list(activeFile = null) {
    const labels = this.labels();
    const rows = [];
    const walk = (dir) => {
      let entries = [];
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith('.jsonl')) {
          let header = null;
          try {
            header = JSON.parse(head(p).split('\n', 1)[0]);
          } catch {
          }
          const st = statSync(p);
          rows.push({
            file: p,
            title: firstUserText(p),
            label: labels[basename(p)] ?? null,
            sessionId: header?.id ?? null,
            cwd: header?.cwd ?? null,
            updatedAt: st.mtime.toISOString(),
            size: st.size,
            active: Boolean(activeFile) && resolve(p) === resolve(activeFile),
          });
        }
      }
    };
    walk(this.dir);
    rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return { sessions: rows };
  }

  rename(file, label, { mustExist = true } = {}) {
    const p = resolve(String(file ?? ''));
    if ((mustExist && !existsSync(p)) || !p.endsWith('.jsonl') || !p.startsWith(resolve(this.dir))) throw new Error('unknown session');
    const labels = this.labels();
    const text = String(label ?? '').trim().slice(0, 120);
    if (text) labels[basename(p)] = text;
    else delete labels[basename(p)];
    this._saveLabels(labels);
    return { file: p, label: text || null };
  }

  remove(file, activeFile = null) {
    const p = resolve(String(file ?? ''));
    if (!existsSync(p) || !p.endsWith('.jsonl') || !p.startsWith(resolve(this.dir))) throw new Error('unknown session');
    if (activeFile && resolve(activeFile) === p) throw new Error('cannot delete the active session; switch to another first');
    unlinkSync(p);
    const labels = this.labels();
    if (basename(p) in labels) {
      delete labels[basename(p)];
      this._saveLabels(labels);
    }
    return { file: p, deleted: true };
  }

  turns(file, { running = false } = {}) {
    try {
      if (!file) return [];
      const st = statSync(file);
      const key = `${st.size}:${st.mtimeMs}:${running}`;
      const cached = turnsCache.get(file);
      if (cached?.key === key) return cached.turns;
      const turns = [];
      let cur = null;
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        let rec;
        try {
          rec = JSON.parse(line);
        } catch {
          continue;
        }
        if (rec.type !== 'message' || !rec.message) continue;
        const end = Date.parse(rec.timestamp);
        if (rec.message.role === 'user') {
          cur = { at: rec.message.timestamp, tookMs: 0, start: end };
          turns.push(cur);
        } else if (cur && Number.isFinite(end)) cur.tookMs = end - cur.start;
      }
      if (running) turns.pop();
      const result = turns.filter((t) => t.tookMs > 0).map(({ at, tookMs }) => ({ at, tookMs }));
      turnsCache.set(file, { key, turns: result });
      if (turnsCache.size > 50) turnsCache.delete(turnsCache.keys().next().value);
      return result;
    } catch {
      return [];
    }
  }
}
