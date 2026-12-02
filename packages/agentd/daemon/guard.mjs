import * as projects from '../core/projects/index.mjs';
import { appendAudit } from '../core/records/index.mjs';

export const AGENT_ARG_OPS = new Set([
  'start', 'status', 'sessions', 'use', 'new', 'rename', 'deleteSession', 'models', 'setModel', 'run', 'tail', 'cancel', 'queue', 'queue.clear', 'promote', 'transcript', 'instance.probe',
]);

// Fail-closed allowlist for `caller: "dispatcher"`: any newly added daemon op is denied unless explicitly allowed here.
export const DISPATCHER_ALLOWED = new Set([
  'hello',
  'subscribe',
  'unsubscribe',
  'agents',
  'instances',
  'instance.create',
  'status',
  'sessions',
  'use',
  'new',
  'rename',
  'deleteSession',
  'models',
  'setModel',
  'run',
  'tail',
  'cancel',
  'queue',
  'promote',
  'transcript',
  'handoff.propose',
  'handoff.list',
  'provider.list',
  'template.list',
  'preset.list',
  'project.dirs',
  'project.models',
  'project.effort',
  'project.sessions',
  'receipts',
]);

function checkCaller(op, args) {
  if (args?.caller !== 'dispatcher') return;
  const sessionArgs = op === 'run' && (args.reset || args.sessionId || args.cwd);
  if (!DISPATCHER_ALLOWED.has(op) || sessionArgs) {
    const msg = `the dispatcher cannot do "${op}": resetting a session and changing an executor's directory are done by a person. Send the task with agent_run, or ask the user.`;
    appendAudit({ actor: 'dispatcher', project: args?.project ?? null, op, target: args?.agent ?? null, status: 'denied', detail: msg });
    throw new Error(msg);
  }
}

export function scopeArgs(op, args) {
  checkCaller(op, args);
  const project = args?.project;
  if (!project || !AGENT_ARG_OPS.has(op)) return args;
  if (!projects.hasProject(project)) {
    const msg = `unknown project "${project}"`;
    appendAudit({ actor: args?.caller ?? 'user', project, op, target: args?.agent ?? null, status: 'denied', detail: msg });
    throw new Error(msg);
  }
  const agent = args.agent;
  if (!agent) {
    if (op === 'tail' && args.jobId) return args;
    throw new Error('agent is required inside a project');
  }
  if (String(agent).includes(projects.SEP)) {
    const msg = `agent "${agent}" is outside project "${project}"`;
    appendAudit({ actor: args?.caller ?? 'user', project, op, target: String(agent), status: 'denied', detail: msg });
    throw new Error(msg);
  }
  const scoped = { ...args, agent: `${project}${projects.SEP}${agent}` };
  // A directory the dispatcher names must stay inside the project root.
  if (args.cwd) {
    try {
      scoped.cwd = projects.resolveInside(projects.projectRoot(project), args.cwd);
    } catch (err) {
      appendAudit({ actor: args?.caller ?? 'user', project, op, target: String(args.cwd), status: 'denied', detail: err?.message ?? String(err) });
      throw err;
    }
  }
  return scoped;
}

export function viewRows(rows, project, short) {
  const mine = rows.filter((r) => (project ? r.project === project : true));
  if (!short) return mine;
  return mine.map((r) => ({ ...r, key: r.id ?? r.name, ...(r.id ? { id: r.shortId } : { name: r.shortId }) }));
}
