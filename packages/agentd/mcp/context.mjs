import { isAbsolute, resolve } from 'node:path';
import { connect } from '../client/index.mjs';
import { fitReply } from '../core/records/index.mjs';
import { CLI_CFG, SEP } from './config.mjs';

export { fitReply };

let clientPromise = null;

export async function getDaemon() {
  if (clientPromise) {
    const c = await clientPromise.catch(() => null);
    if (c && !c.closed) return c;
    clientPromise = null;
  }
  clientPromise = connect().catch((err) => {
    clientPromise = null;
    throw err;
  });
  return clientPromise;
}

export function closeDaemon() {
  if (!clientPromise) return;
  clientPromise.then((c) => c.close()).catch(() => {});
  clientPromise = null;
}

export async function callDaemon(op, args = {}, opts) {
  const c = await getDaemon();
  return c.call(op, args, opts);
}

export function resolveLocalCwd(rawCwd, cfg = CLI_CFG) {
  const fallback = cfg.defaultCwd || process.cwd();
  const trimmed = rawCwd && String(rawCwd).trim() ? String(rawCwd).trim() : fallback;
  return isAbsolute(trimmed) ? resolve(trimmed) : resolve(fallback, trimmed);
}

export async function resolveProject(explicitProject, cfg = CLI_CFG) {
  if (cfg.lockProject) {
    if (!cfg.defaultProject) throw new Error('server started with --lock-project, but no --project was provided');
    if (explicitProject && explicitProject !== cfg.defaultProject) {
      throw new Error(`this MCP server is locked to project "${cfg.defaultProject}"`);
    }
    return cfg.defaultProject;
  }
  if (explicitProject && String(explicitProject).trim()) return String(explicitProject).trim();
  if (cfg.defaultProject) return cfg.defaultProject;
  const { projects } = await callDaemon('projects');
  if (projects.length === 1) return projects[0].id;
  if (projects.length === 0) throw new Error('no project exists yet; create one first with agent_project_create');
  throw new Error(`multiple projects exist (${projects.map((p) => p.id).join(', ')}); pass "project" to specify which one`);
}

export async function resolveAgentKey(agentArg, projectArg, cfg = CLI_CFG) {
  const raw = String(agentArg ?? '').trim();
  if (!raw) throw new Error('agent is required');
  if (raw.includes(SEP)) {
    const [proj] = raw.split(SEP);
    if (cfg.lockProject && proj !== cfg.defaultProject) {
      throw new Error(`agent "${raw}" is outside locked project "${cfg.defaultProject}"`);
    }
    return raw;
  }
  const project = await resolveProject(projectArg, cfg);
  return `${project}${SEP}${raw}`;
}

export async function findSession(agentKey, ref) {
  const { sessions } = await callDaemon('sessions', { agent: agentKey });
  const trimmed = String(ref ?? '').trim();
  const byId = sessions.find((s) => s.sessionId === trimmed);
  if (byId) return byId;
  const lower = trimmed.toLowerCase();
  const hits = sessions.filter((s) => String(s.label ?? '').trim().toLowerCase() === lower);
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) throw new Error(`${hits.length} sessions match label "${trimmed}"; pass the exact sessionId from agent_sessions`);
  throw new Error(`no session matching "${trimmed}" on ${agentKey}`);
}

export function parseDuration(s, fallback = 240_000) {
  if (s == null || s === '') return fallback;
  if (typeof s === 'number' && Number.isFinite(s) && s > 0) return s;
  const m = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h)?$/i.exec(String(s).trim());
  if (!m) return fallback;
  const n = Number(m[1]);
  const unit = (m[2] ?? 'ms').toLowerCase();
  return Math.round(n * ({ ms: 1, s: 1000, m: 60_000, h: 3_600_000 }[unit] ?? 1));
}

export function formatMetrics(m) {
  if (!m) return '';
  const lines = [
    `outcome:    ${m.outcome ?? 'done'} (stopReason: ${m.stopReason ?? 'end_turn'}, toolCalls: ${m.toolCalls ?? 0})`,
    `model:      ${m.modelName ?? m.model ?? '(unknown)'}`,
    `duration:   ${m.durationMs ?? 0}ms${m.timeToFirstTokenMs != null ? `   first token: ${m.timeToFirstTokenMs}ms` : ''}`,
  ];
  if (m.tokens) {
    const t = m.tokens;
    lines.push(
      `tokens:     in ${t.input ?? '?'} / out ${t.output ?? '?'}` +
        (t.cacheRead != null ? ` / cache-read ${t.cacheRead}` : '') +
        (t.total != null ? ` / total ${t.total}` : ''),
    );
  }
  if (m.context?.used != null) {
    lines.push(`context:    ${m.context.used} / ${m.context.size ?? '?'}${m.context.percent != null ? ` (${m.context.percent}%)` : ''}`);
  }
  if (Array.isArray(m.attention) && m.attention.length) {
    for (const a of m.attention) lines.push(`attention:  [${a.severity}/${a.code}] ${a.text}`);
  }
  return lines.join('\n');
}

export const okText = (text) => ({ content: [{ type: 'text', text: String(text) }] });

export const projectProp = {
  type: 'string',
  description: 'Project id. Optional when only one project exists or the MCP server was started with --project.',
};

export async function waitForJob({ client, agentKey, jobId, errorTag = `job ${jobId}`, ceilingLabel = 'job', ceilingMs = 3 * 60 * 60_000 }) {
  const buildFailure = (message, metrics) => {
    const err = new Error(`${message}\n\n---\n${formatMetrics(metrics)}\n[${errorTag}]`);
    err.jobId = jobId;
    err.agentKey = agentKey;
    err.metrics = metrics;
    return err;
  };

  try {
    const deadline = Date.now() + ceilingMs;
    let result = null;
    while (!result) {
      try {
        const ev = await client.waitFor('job.done', (e) => e.jobId === jobId, 15_000);
        if (ev.error) throw buildFailure(ev.error, ev.metrics);
        result = ev.result;
      } catch (err) {
        if (!/timed out waiting for job\.done/.test(err.message)) throw err;
        const snap = await client.call('tail', { agent: agentKey, jobId }).catch(() => null);
        if (snap && !snap.running) {
          if (snap.metrics?.error) throw buildFailure(snap.metrics.error, snap.metrics);
          result = {
            text: snap.text ?? '',
            sessionId: snap.sessionId,
            stopReason: snap.metrics?.stopReason ?? 'end_turn',
            metrics: snap.metrics,
          };
        } else if (Date.now() > deadline) {
          throw new Error(`${ceilingLabel} exceeded 3h ceiling [${errorTag}]`);
        }
      }
    }
    const fitted = fitReply(jobId, result.text ?? '');
    return {
      ...result,
      text: fitted.text || '(no text output)',
    };
  } finally {
    await client.call('unsubscribe', { jobId }).catch(() => {});
  }
}
