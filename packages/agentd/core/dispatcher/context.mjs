import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteJson } from '../base/index.mjs';
import { compactIfNeeded, saved } from '../pool/index.mjs';
import { PiRpc } from '../pi/index.mjs';

export function savedContext(sessionDir) {
  try {
    return JSON.parse(readFileSync(join(sessionDir, 'context.json'), 'utf8'));
  } catch {
    return null;
  }
}

export class ContextTracker {
  constructor(deps) {
    this.deps = deps;
    this.value = null;
    this._compacting = false;
  }

  compactions() {
    return saved(this.deps.name, this.deps.sessionFile.get())?.compactions ?? 0;
  }

  _save() {
    if (this.value) atomicWriteJson(join(this.deps.sessionDir, 'context.json'), this.value);
  }

  refresh() {
    this.deps
      .command('get_session_stats', {}, 30_000)
      .then((stats) => {
        this.value = PiRpc.contextOf(stats);
        this._save();
        void this.maybeCompact();
      })
      .catch(() => {});
  }

  async maybeCompact() {
    const { turns, running, command, name, sessionDir, sessionFile } = this.deps;
    const compactAt = this.deps.compactAt();
    if (!compactAt || turns.busy || !running()) return;
    let sessionKey = null;
    try {
      const st = await command('get_state');
      sessionKey = st?.sessionFile ?? null;
      if (sessionKey) sessionFile.set(sessionKey);
    } catch {
      return;
    }
    await compactIfNeeded({
      name,
      owner: this,
      compactAt,
      busy: turns.busy,
      sessionKey,
      context: () => this.value,
      compact: () => turns.hold(() => command('compact', {}, 600_000)),
      contextAfter: async () => {
        try {
          this.value = PiRpc.contextOf(await command('get_session_stats', {}, 30_000));
          this._save();
        } catch {
        }
        return this.value;
      },
      onCompact: (info) => this.deps.onCompact(info),
    });
  }
}
