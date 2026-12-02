import { isAbsolute, resolve } from 'node:path';
import { createConnector, formatMetrics, parseDuration, waitForJob } from '../client/index.mjs';
import { CLI_CFG, SEP } from './config.mjs';

export { formatMetrics, parseDuration, waitForJob };

const connector = createConnector();

export function getDaemon() {
  return connector.get();
}

export function closeDaemon() {
  void connector.close();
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

export const okText = (text) => ({ content: [{ type: 'text', text: String(text) }] });

export const projectProp = {
  type: 'string',
  description: 'Project id. Optional when only one project exists or the MCP server was started with --project.',
};
