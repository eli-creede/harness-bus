import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { instanceIdOf, projectPath } from '../base/index.mjs';
import { handoffStartPrompt, handoffWritePrompt } from '../prompts/index.mjs';

const OPEN = ['pending', 'generating', 'review', 'applying'];

const shortSession = (id) => {
  const base = String(id ?? '').split(/[\\/]/).pop().replace(/\.jsonl$/, '');
  return (base.includes('_') ? base.slice(base.lastIndexOf('_') + 1) : base).slice(0, 8);
};

const SHOWN_WRITE = '（交接）请写出这个会话的交接文档';
const SHOWN_START = '（交接）新会话开始，已收到上一个会话的交接文档';

export function createHandoffs({ getAgent, keyOf, onChange, onApplied }) {
  const proposals = new Map();
  let seq = 0;

  const view = (p) => ({
    id: p.id, project: p.project, agent: p.agent, reason: p.reason, evidence: p.evidence, status: p.status,
    doc: p.doc ?? null, error: p.error ?? null, oldSession: p.oldSession ?? null, newSession: p.newSession ?? null,
    createdAt: p.createdAt, label: p.label ?? null,
  });
  const touch = (p, patch) => {
    Object.assign(p, patch);
    onChange(view(p));
    return view(p);
  };
  const get = (id) => {
    const p = proposals.get(id);
    if (!p) throw new Error(`unknown handoff "${id}"`);
    return p;
  };

  function propose({ project, agent, reason, evidence }) {
    const key = keyOf(project, agent);
    getAgent(key);
    const open = [...proposals.values()].find((p) => p.key === key && OPEN.includes(p.status));
    if (open) return view(open);
    const p = {
      id: `h${++seq}-${Date.now().toString(36)}`, project, agent, key,
      reason: String(reason ?? '').slice(0, 1000), evidence: String(evidence ?? '').slice(0, 2000),
      status: 'pending', createdAt: new Date().toISOString(),
    };
    proposals.set(p.id, p);
    return touch(p, {});
  }

  const list = ({ project } = {}) => ({
    handoffs: [...proposals.values()].filter((p) => OPEN.includes(p.status) && (project ? p.project === project : true)).map(view),
  });

  function generate({ id }) {
    const p = get(id);
    if (p.status !== 'pending') throw new Error(`handoff is ${p.status}, not pending`);
    const a = getAgent(p.key);
    if (a.busy) throw new Error(`${p.agent} is working; try again when it is idle`);
    const prompt = handoffWritePrompt();
    touch(p, { status: 'generating', error: null, oldSession: a.sessionId ?? a.preferSession ?? null });
    a.startPrompt(prompt, { timeoutMs: 300_000, display: SHOWN_WRITE })
      .done.then((r) => {
        const doc = String(r?.text ?? '').trim();
        if (!doc) throw new Error('the executor returned an empty handoff document');
        touch(p, { status: 'review', doc });
      })
      .catch((err) => touch(p, { status: 'pending', error: err.message }));
    return view(p);
  }

  function apply({ id, text }) {
    const p = get(id);
    if (p.status !== 'review') throw new Error(`handoff is ${p.status}, not ready to apply`);
    const a = getAgent(p.key);
    if (a.busy) throw new Error(`${p.agent} is working; try again when it is idle`);
    const doc = typeof text === 'string' && text.trim() ? text : p.doc;
    const startText = handoffStartPrompt(doc);
    try {
      const dir = projectPath(p.key, 'handoffs', String(instanceIdOf(p.key)).replace(/[^A-Za-z0-9._~-]/g, '_'));
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}.md`), doc, 'utf8');
    } catch {
    }
    touch(p, { status: 'applying', error: null });
    const oldLabel = (() => {
      try {
        return String(a.status?.()?.sessionLabel ?? '').trim() || null;
      } catch {
        return null;
      }
    })();
    (async () => {
      const sessionId = await a.newSession();
      await Promise.resolve(a.renameSession(sessionId, oldLabel ?? `交接自 ${shortSession(p.oldSession)}`)).catch(() => {});
      if (oldLabel && p.oldSession) await Promise.resolve(a.renameSession(p.oldSession, `（已交接）${oldLabel}`)).catch(() => {});
      touch(p, { newSession: sessionId, label: oldLabel });
      await a.startPrompt(startText, { timeoutMs: 300_000, display: SHOWN_START }).done;
      touch(p, { status: 'done' });
      try {
        onApplied?.(view(p));
      } catch {
      }
    })().catch((err) => touch(p, { status: 'review', error: err.message }));
    return view(p);
  }

  function cancel({ id }) {
    const p = get(id);
    if (['generating', 'applying'].includes(p.status)) throw new Error(`handoff is ${p.status}; wait for it to finish`);
    return touch(p, { status: 'cancelled' });
  }

  function dismissFor(key) {
    let dismissed = 0;
    for (const p of proposals.values()) {
      if (p.key === key && ['pending', 'review'].includes(p.status)) {
        touch(p, { status: 'cancelled' });
        dismissed += 1;
      }
    }
    return dismissed;
  }

  return { propose, list, generate, apply, cancel, dismissFor };
}
