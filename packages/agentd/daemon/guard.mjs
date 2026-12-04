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

function deny(actor, project, op, target, detail) {
  appendAudit({ actor, project: project ?? null, op, target: target ?? null, status: 'denied', detail });
  throw new Error(detail);
}

function resolveCallerWorkspace(callerAgent) {
  if (!callerAgent) return null;
  const found = threads.findThreadByKey(callerAgent);
  if (found) return found.ws;
  const sepAt = callerAgent.indexOf(threads.SEP);
  if (sepAt > 0) return threads.getWorkspace(callerAgent.slice(0, sepAt));
  return null;
}

function checkManagedCaller(op, args) {
  const callerAgent = args?.callerAgent ? String(args.callerAgent).trim() : '';
  const isManaged = Boolean(callerAgent) || args?.caller === 'managed';
  if (!isManaged) return { isManaged: false, actor: args?.caller ?? 'user', callerWs: null };

  const actor = callerAgent ? `agent:${callerAgent}` : 'managed';
  if (!MANAGED_AGENT_ALLOWED.has(op)) {
    deny(actor, null, op, args?.thread ?? args?.agent ?? args?.id ?? null, `managed child agent "${actor}" is not allowed to call "${op}"`);
  }

  const callerWs = resolveCallerWorkspace(callerAgent);
  const needsWorkspaceScope = op === 'thread.resolve' || op === 'run' || op === 'fanout' || op === 'thread.cancel';

  if (needsWorkspaceScope) {
    const targetKey = args?.thread ?? args?.agent ?? null;
    if (targetKey) {
      const targetFound = threads.findThreadByKey(targetKey);
      if (targetFound && (!callerWs || targetFound.ws.id !== callerWs.id)) {
        deny(actor, callerWs?.id ?? null, op, targetKey, `managed child agent "${actor}" cannot access thread outside its workspace`);
      }
    }
    const checkDirInsideCaller = (rawPath, label) => {
      if (!rawPath) return null;
      if (!callerWs) {
        deny(actor, null, op, String(rawPath), `managed child agent "${actor}" has no registered workspace scope for ${label}`);
      }
      try {
        return threads.resolveInside(callerWs.root, rawPath);
      } catch (err) {
        deny(actor, callerWs.id, op, String(rawPath), err?.message ?? String(err));
      }
    };
    if (args?.cwd) {
      const safeCwd = checkDirInsideCaller(args.cwd, 'cwd');
      if (args?.dir && safeCwd) checkDirInsideCaller(threads.resolveInside(safeCwd, args.dir), 'dir');
    }
    if (op === 'fanout' && Array.isArray(args?.targets)) {
      for (const item of args.targets) {
        if (item && typeof item === 'object' && item.cwd) {
          checkDirInsideCaller(item.cwd, 'fanout target cwd');
        }
      }
    }
  }

  return { isManaged: true, actor, callerWs };
}

export function scopeArgs(op, args) {
  const { actor } = checkManagedCaller(op, args);
  const threadKey = args?.thread ?? args?.agent ?? null;
  if (!threadKey || !THREAD_ARG_OPS.has(op)) return args;

  const found = threads.findThreadByKey(threadKey);
  if (found && args?.cwd) {
    try {
      const safeCwd = threads.resolveInside(found.ws.root, args.cwd);
      return { ...args, thread: found.key, agent: found.key, cwd: safeCwd };
    } catch (err) {
      deny(actor, found.ws.id, op, String(args.cwd), err?.message ?? String(err));
    }
  }
  return args;
}
