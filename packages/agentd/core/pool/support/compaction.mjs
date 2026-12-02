import { driverTypes, getDriver } from '@harness-bus/drivers';
import { log } from '../../env/index.mjs';
import { entry, noteSession, saved } from './store.mjs';

export const COMPACT_PROMPT = Object.fromEntries(driverTypes.map((t) => [t, getDriver(t).capabilities.compact]).filter(([, c]) => c));
export const canCompact = (type) => Boolean(COMPACT_PROMPT[type]);

export function contextOf(a) {
  const now = a.sessionId ?? a.preferSession;
  const live = a.child && a.lastUsage?.percent != null && (!a.lastUsage.sessionId || a.lastUsage.sessionId === now) ? a.lastUsage : null;
  const c = live ?? saved(a.name, now)?.context ?? null;
  if (!c || c.percent == null) return null;
  const configuredSize = a.configuredContextSize?.() ?? null;
  const size = configuredSize ?? c.size ?? null;
  const percent = c.used != null && size ? +((c.used / size) * 100).toFixed(1) : c.percent;
  return { used: c.used, size, percent };
}

export async function compactIfNeeded(t) {
  const ctx = t.context();
  if (!t.compactAt || t.owner._compacting || t.busy || !t.sessionKey || ctx?.used == null) return;
  const limit = ctx.size ? Math.min(t.compactAt, Math.floor(ctx.size * 0.9)) : t.compactAt;
  if (ctx.used < limit) return;
  const e = entry(t.name, t.sessionKey);
  if (e.lastCompactUsed != null && ctx.used >= e.lastCompactUsed * 0.9 && e.compactedAt && Date.now() - e.compactedAt < 30 * 60_000) return;
  t.owner._compacting = true;
  const sessionKey = t.sessionKey;
  try {
    await t.compact();
    const after = (await t.contextAfter?.()) ?? t.context();
    const compactions = (e.compactions ?? 0) + 1;
    noteSession(t.name, sessionKey, { compactions, compactedAt: Date.now(), lastCompactUsed: ctx.used });
    t.onCompact?.({ agent: t.name, sessionId: sessionKey, before: ctx, after, threshold: limit, compactions });
  } catch (err) {
    log(`[${t.name}] compaction failed: ${err.message}`);
  } finally {
    t.owner._compacting = false;
  }
}

export function maybeCompact(agent) {
  const cmd = COMPACT_PROMPT[agent.type];
  if (!cmd) return Promise.resolve();
  const sessionId = agent.sessionId;
  return compactIfNeeded({
    name: agent.name,
    owner: agent,
    compactAt: agent.compactAt,
    busy: agent.busy,
    sessionKey: sessionId,
    context: () => contextOf(agent),
    compact: async () => {
      await agent.startPrompt(cmd, { timeoutMs: 600_000 }).done;
      agent.primed.delete(sessionId);
    },
    onCompact: (info) => agent.onCompact?.(info),
  });
}
