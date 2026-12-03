import { appendAudit } from '../core/records/index.mjs';
import * as threads from '../core/threads/index.mjs';

export const THREAD_ARG_OPS = new Set([
  'thread.get',
  'thread.update',
  'thread.remove',
  'thread.start',
  'thread.probe',
  'thread.sessions',
  'thread.use',
  'thread.new',
  'thread.deleteSession',
  'thread.models',
  'thread.setModel',
  'thread.transcript',
  'thread.queue',
  'thread.queue.clear',
  'thread.promote',
  'thread.cancel',
  'run',
  'tail',
]);

// Fail-closed allowlist for managed child agents (`callerAgent` present via HARNESS_BUS_MANAGED_AGENT).
// Child executors cannot touch provider secrets, delete/mutate threads, edit roles, inspect audits, or shut down the daemon.
export const MANAGED_AGENT_ALLOWED = new Set([
  'hello',
  'subscribe',
  'unsubscribe',
  'thread.list',
  'thread.get',
  'thread.resolve',
  'thread.transcript',
  'thread.queue',
  'thread.cancel',
  'run',
  'fanout',
  'tail',
  'wait',
  'role.list',
  'role.get',
  'provider.list',
  'cli.models',
  'cli.effort',
  'health',
  'receipts',
]);

function checkManagedCaller(op, args) {
  const callerAgent = args?.callerAgent ? String(args.callerAgent).trim() : '';
  const isManaged = Boolean(callerAgent) || args?.caller === 'managed';
  if (!isManaged) return;
  if (!MANAGED_AGENT_ALLOWED.has(op)) {
    const actor = callerAgent ? `agent:${callerAgent}` : 'managed';
    const msg = `managed child agent "${actor}" is not allowed to call "${op}"`;
    appendAudit({ actor, project: null, op, target: args?.thread ?? args?.agent ?? args?.id ?? null, status: 'denied', detail: msg });
    throw new Error(msg);
  }
}

export function scopeArgs(op, args) {
  checkManagedCaller(op, args);
  const threadKey = args?.thread ?? args?.agent ?? null;
  if (!threadKey || !THREAD_ARG_OPS.has(op)) return args;

  const found = threads.findThreadByKey(threadKey);
  if (found && args?.cwd) {
    try {
      const safeCwd = threads.resolveInside(found.ws.root, args.cwd);
      return { ...args, thread: found.key, agent: found.key, cwd: safeCwd };
    } catch (err) {
      appendAudit({
        actor: args?.callerAgent ? `agent:${args.callerAgent}` : (args?.caller ?? 'user'),
        project: found.ws.id,
        op,
        target: String(args.cwd),
        status: 'denied',
        detail: err?.message ?? String(err),
      });
      throw err;
    }
  }
  return args;
}
