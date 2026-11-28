#!/usr/bin/env node
/**
 * Standard stdio MCP server for `agentd` — lets any external coding agent (Antigravity, Claude Code, Codex, Cursor,
 * OpenCode, pi, etc.) orchestrate the multi-CLI executor pool directly, while sharing the same live state and dashboard.
 *
 * Usage:
 *   node packages/agentd/mcp/server.mjs [--project <projectId>] [--lock-project]
 *
 * Framing:
 *   Accepts both newline-delimited JSON-RPC 2.0 (MCP 2024-11-05 / 2025-03-26 standard) and Content-Length headers,
 *   replying in whichever framing the client sent. Tool calls execute concurrently so parallel tool invocations run
 *   simultaneously across executors.
 */

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect } from '../client/index.mjs';
import { fitReply } from '../core/records/index.mjs';
import { executeDelegate } from './orchestrator.mjs';

const SERVER_INFO = { name: 'harness-bus', version: '1.1.0' };
const DEFAULT_PROTOCOL = '2024-11-05';
const SEP = '~';

// -- CLI flags, exposure mode & recursion guard -------------------------------

export function parseCliArgs(argv, env = process.env) {
  let defaultProject = env.AGENTD_PROJECT || null;
  let lockProject = env.AGENTD_LOCK_PROJECT === '1';
  let mode = (env.HARNESS_BUS_MCP_MODE || env.SPECLOCK_MCP_MODE || '').trim().toLowerCase() || null;
  let maxDepthRaw = env.HARNESS_BUS_MAX_DEPTH ?? env.SPECLOCK_MAX_DEPTH ?? null;
  let defaultCwd = env.HARNESS_BUS_DEFAULT_CWD || env.SPECLOCK_DEFAULT_CWD || null;

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--project' && argv[i + 1]) {
      defaultProject = argv[++i].trim() || null;
    } else if (a.startsWith('--project=')) {
      defaultProject = a.slice('--project='.length).trim() || null;
    } else if (a === '--lock-project') {
      lockProject = true;
    } else if (a === '--mode' && argv[i + 1]) {
      mode = argv[++i].trim().toLowerCase() || null;
    } else if (a.startsWith('--mode=')) {
      mode = a.slice('--mode='.length).trim().toLowerCase() || null;
    } else if (a === '--lite') {
      mode = 'lite';
    } else if (a === '--full') {
      mode = 'full';
    } else if (a === '--max-depth' && argv[i + 1]) {
      maxDepthRaw = argv[++i].trim();
    } else if (a.startsWith('--max-depth=')) {
      maxDepthRaw = a.slice('--max-depth='.length).trim();
    } else if (a === '--cwd' && argv[i + 1]) {
      defaultCwd = argv[++i].trim() || null;
    } else if (a.startsWith('--cwd=')) {
      defaultCwd = a.slice('--cwd='.length).trim() || null;
    }
  }

  const parsedDepth = Number(maxDepthRaw);
  const maxDepth = Number.isFinite(parsedDepth) && parsedDepth >= 0 ? Math.floor(parsedDepth) : 1;
  const rawCaller = env.HARNESS_BUS_MANAGED_AGENT || env.SPECLOCK_MANAGED_AGENT;
  const callerAgent = rawCaller ? String(rawCaller).trim() : null;
  // Default to 'lite' inside allowed nested children unless explicitly requested as 'full'; top-level defaults to 'full'
  const effectiveMode = mode === 'lite' || mode === 'full' ? mode : callerAgent ? 'lite' : 'full';
  return { defaultProject, lockProject, mode: effectiveMode, explicitMode: mode, maxDepth, defaultCwd, callerAgent };
}

const CLI_CFG = parseCliArgs(process.argv.slice(2));

// -- Shared lazy daemon connection (auto-reconnects if daemon restarted) ------

let clientPromise = null;

async function getDaemon() {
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

async function callDaemon(op, args = {}, opts) {
  const c = await getDaemon();
  return c.call(op, args, opts);
}

/** Resolve the target project: explicit `args.project`, else `--project` / `AGENTD_PROJECT`, else the sole project if only one exists. */
async function resolveProject(explicitProject) {
  if (CLI_CFG.lockProject) {
    if (!CLI_CFG.defaultProject) throw new Error('server started with --lock-project, but no --project was provided');
    if (explicitProject && explicitProject !== CLI_CFG.defaultProject) {
      throw new Error(`this MCP server is locked to project "${CLI_CFG.defaultProject}"`);
    }
    return CLI_CFG.defaultProject;
  }
  if (explicitProject && String(explicitProject).trim()) return String(explicitProject).trim();
  if (CLI_CFG.defaultProject) return CLI_CFG.defaultProject;
  const { projects } = await callDaemon('projects');
  if (projects.length === 1) return projects[0].id;
  if (projects.length === 0) throw new Error('no project exists yet; create one first with agent_project_create');
  throw new Error(`multiple projects exist (${projects.map((p) => p.id).join(', ')}); pass "project" to specify which one`);
}

/** Resolve an executor key (`<project>~<id>`). Accepts either short `id` + project or already-qualified `project~id`. */
async function resolveAgentKey(agentArg, projectArg) {
  const raw = String(agentArg ?? '').trim();
  if (!raw) throw new Error('agent is required');
  if (raw.includes(SEP)) {
    const [proj] = raw.split(SEP);
    if (CLI_CFG.lockProject && proj !== CLI_CFG.defaultProject) {
      throw new Error(`agent "${raw}" is outside locked project "${CLI_CFG.defaultProject}"`);
    }
    return raw;
  }
  const project = await resolveProject(projectArg);
  return `${project}${SEP}${raw}`;
}

function parseDuration(s, fallback = 240_000) {
  if (s == null || s === '') return fallback;
  if (typeof s === 'number' && Number.isFinite(s) && s > 0) return s;
  const m = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h)?$/i.exec(String(s).trim());
  if (!m) return fallback;
  const n = Number(m[1]);
  const unit = (m[2] ?? 'ms').toLowerCase();
  return Math.round(n * ({ ms: 1, s: 1000, m: 60_000, h: 3_600_000 }[unit] ?? 1));
}

function formatMetrics(m) {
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

/** Find a session on `agentKey` by exact `sessionId` or case-insensitive `label`. */
async function findSession(agentKey, ref) {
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

const okText = (text) => ({ content: [{ type: 'text', text: String(text) }] });

// -- MCP Tool Definitions -----------------------------------------------------

const projectProp = {
  type: 'string',
  description: 'Project id. Optional when only one project exists or the MCP server was started with --project.',
};

export const TOOLS = [
  // 1. Projects & Catalog
  {
    name: 'agent_projects',
    description: 'List all configured projects, their root directories, active scene presets, executor counts, and process pool limits.',
    inputSchema: { type: 'object', properties: {} },
    async handler() {
      const { projects, limits } = await callDaemon('projects');
      const visible = CLI_CFG.lockProject ? projects.filter((p) => p.id === CLI_CFG.defaultProject) : projects;
      if (!visible.length) return okText(`No projects configured. Pool: ${limits.alive}/${limits.maxProcesses} processes.`);
      const lines = visible.map((p) => {
        const inst = p.instances ?? [];
        const busy = inst.filter((i) => i.busy).length;
        const alive = inst.filter((i) => i.alive).length;
        return `- ${p.id} ("${p.name}")  preset=${p.preset ?? 'software-dev'}  root=${p.root}\n  executors: ${inst.length} (${alive} alive, ${busy} busy) [${inst.map((i) => `${i.id}:${i.type}`).join(', ')}]`;
      });
      return okText(`${lines.join('\n')}\n\nPool: ${limits.alive}/${limits.maxProcesses} processes (idle timeout ${limits.idleMinutes}m)`);
    },
  },
  {
    name: 'agent_project_create',
    description: 'Create a new project workspace pointing to an existing directory on disk.',
    inputSchema: {
      type: 'object',
      required: ['id', 'root'],
      properties: {
        id: { type: 'string', description: 'Project slug id (lowercase letters, digits, "-").' },
        name: { type: 'string', description: 'Display name of the project.' },
        root: { type: 'string', description: 'Absolute path of the project workspace directory.' },
        preset: {
          type: 'string',
          description: 'Scene preset id: software-dev, multi-agent-arena, media-studio, or benchmark-evolution. Default software-dev.',
        },
      },
    },
    async handler(args) {
      if (CLI_CFG.lockProject) throw new Error('cannot create a project while locked to a single project');
      const p = await callDaemon('project.create', {
        id: args.id,
        name: args.name || args.id,
        root: args.root,
        preset: args.preset || 'software-dev',
      });
      return okText(`Created project "${p.id}" (${p.name}) at ${p.root} [preset=${p.preset}]`);
    },
  },
  {
    name: 'agent_catalog',
    description:
      'List all available CLI types, configured global model providers (with model ids and supported CLIs; API keys are never exposed), scene presets, and executor role templates.',
    inputSchema: { type: 'object', properties: {} },
    async handler() {
      const [{ types }, { providers }, { templates }, { presets }] = await Promise.all([
        callDaemon('instances'),
        callDaemon('provider.list'),
        callDaemon('template.list'),
        callDaemon('preset.list'),
      ]);
      const provLines = (providers ?? []).map(
        (p) => `- ${p.id} ("${p.name}", key ${p.keyHint || 'set'}): models=[${(p.models ?? []).join(', ')}], enabled=[${(p.types ?? []).join(', ')}]`,
      );
      const presetLines = (presets ?? []).map((p) => `- ${p.id} (${p.name}): ${p.description}`);
      const tplLines = (templates ?? []).map(
        (t) => `- ${t.id} (${t.name})${t.preset ? ` [preset=${t.preset}]` : ''}: dir=${t.dir ?? '.'} — ${t.role ?? ''}`,
      );
      return okText(
        [
          `CLI types: ${(types ?? []).join(', ')}`,
          `\nGlobal providers (${provLines.length}):\n${provLines.join('\n') || '(none)'}`,
          `\nScene presets (${presetLines.length}):\n${presetLines.join('\n') || '(none)'}`,
          `\nExecutor templates (${tplLines.length}):\n${tplLines.join('\n') || '(none)'}`,
        ].join('\n'),
      );
    },
  },

  // 2. Executor Instances & Lifecycle
  {
    name: 'agent_overview',
    description:
      'One-shot project-wide live progress board: summarizes every executor in the project with its state, elapsed time, seconds since last activity (`silent`), current phase (`tool`/`thought`/`text`), tool call count, latest tool action, queue depth, and context usage.',
    inputSchema: {
      type: 'object',
      properties: { project: projectProp },
    },
    async handler(args) {
      const project = await resolveProject(args.project);
      const { instances } = await callDaemon('instances', { project, short: true });
      if (!instances.length) return okText(`Project "${project}" has no executors.`);
      const busyCount = instances.filter((i) => i.busy).length;
      const aliveCount = instances.filter((i) => i.alive).length;
      const waitingTotal = instances.reduce((n, i) => n + (i.waiting ?? 0), 0);
      const rows = instances.map((i) => {
        const llm = i.provider ? `${i.provider.id}/${i.provider.model}` : i.model || 'default';
        const ctx = i.context?.percent != null ? `ctx=${i.context.percent}%${i.compactions ? `(${i.compactions}c)` : ''}` : 'ctx=-';
        const sess = i.sessionLabel ? `session="${i.sessionLabel}"` : i.sessionId ? `session=${String(i.sessionId).slice(0, 8)}` : 'session=-';
        if (i.busy && i.activity) {
          const a = i.activity;
          const elapsed = `${((a.elapsedMs ?? Date.now() - a.startedAt) / 1000).toFixed(0)}s`;
          const silent = `${((a.idleMs ?? 0) / 1000).toFixed(0)}s`;
          const openNote =
            a.openTools > 0
              ? `${a.openTools} open for ${((a.openToolMs ?? 0) / 1000).toFixed(0)}s${a.openToolSummary ? ` [${a.openToolSummary}]` : ''}`
              : '0 open';
          const act = a.tool ? `${a.tool}${a.lastToolInput ? `: ${String(a.lastToolInput).slice(0, 70)}` : ''}` : '(none yet)';
          return (
            `- ${i.id} [${i.type} · ${llm}]  BUSY (${a.jobId})  elapsed=${elapsed}  silent=${silent}  phase=${a.phase ?? 'running'}\n` +
            `  tools=${a.toolCalls ?? 0} (${openNote})  chars=${a.chars ?? 0}  thought=${a.thinking ?? 0}  queue=${i.waiting ?? 0}  ${ctx}  ${sess}\n` +
            `  lastAction: ${act}`
          );
        }
        const state = i.unstable ? 'UNSTABLE' : i.alive ? 'IDLE(alive)' : 'STOPPED';
        const err = i.lastError ? `\n  lastError: ${String(i.lastError).slice(0, 120)}` : '';
        return `- ${i.id} [${i.type} · ${llm}]  ${state}  queue=${i.waiting ?? 0}  ${ctx}  ${sess}${err}`;
      });
      return okText(
        `Project "${project}" overview — ${instances.length} executor(s): ${busyCount} busy, ${aliveCount} alive, ${waitingTotal} queued\n\n${rows.join('\n')}`,
      );
    },
  },
  {
    name: 'agent_instances',
    description: 'List all executors in a project with their CLI type, runtime state, directory, bound provider/model, template, and named sessions.',
    inputSchema: {
      type: 'object',
      properties: { project: projectProp },
    },
    async handler(args) {
      const project = await resolveProject(args.project);
      const { instances, types } = await callDaemon('instances', { project, short: true });
      if (!instances.length) return okText(`Project "${project}" has no executors yet.\nAvailable CLI types: ${types.join(', ')}`);
      const rows = instances.map((i) => {
        const llm = i.provider ? `${i.provider.id}/${i.provider.model}` : i.model || 'default';
        const sessions = (i.sessionNames ?? []).map((s) => `"${s.label}"${s.active ? '*' : ''}`).join(', ');
        const ctx = i.context?.percent != null ? `, ctx=${i.context.percent}%` : '';
        const comp = i.compactions ? `, compactions=${i.compactions}` : '';
        const wait = i.waiting ? `, waiting=${i.waiting}` : '';
        return (
          `- ${i.id} [${i.type}] ${i.busy ? 'busy' : i.alive ? 'alive' : 'idle'}${wait}  llm=${llm}${i.template ? `  tpl=${i.template}` : ''}${ctx}${comp}\n` +
          `  cwd=${i.cwd ?? '.'}${sessions ? `  sessions=[${sessions}]` : i.sessionLabel ? `  session="${i.sessionLabel}"` : ''}${i.role ? `\n  role: ${i.role}` : ''}`
        );
      });
      return okText(`Executors in project "${project}":\n${rows.join('\n')}`);
    },
  },
  {
    name: 'agent_instance_create',
    description:
      'Create a new executor in a project, optionally binding it directly to a global provider, model, reasoning effort, and role template.',
    inputSchema: {
      type: 'object',
      required: ['id', 'type'],
      properties: {
        project: projectProp,
        id: { type: 'string', description: 'Executor instance name inside the project (e.g. codex-runner, judge-1).' },
        type: { type: 'string', description: 'CLI driver type: mcode, dsh, opencode, claude, codex, pi, kimi, or agy.' },
        dir: { type: 'string', description: 'Working directory relative to project root. Default ".".' },
        role: { type: 'string', description: 'Role description (defaults to template role when template is given).' },
        template: { type: 'string', description: 'Role template id from agent_catalog (e.g. benchmark-contestant, benchmark-judge).' },
        provider: { type: 'string', description: 'Global provider id from agent_catalog (e.g. opencode-go).' },
        model: { type: 'string', description: 'Model id on the chosen provider, or native CLI model id.' },
        effort: { type: 'string', description: 'Optional reasoning effort (e.g. low, medium, high, max).' },
        verify: {
          type: 'boolean',
          description: 'If true, immediately run a lightweight zero-tool connectivity & thinking-parameter preflight check on the new executor. Default false.',
        },
      },
    },
    async handler(args) {
      const project = await resolveProject(args.project);
      const provider = args.provider ? { id: String(args.provider).trim(), model: args.model ? String(args.model).trim() : '' } : undefined;
      const r = await callDaemon('project.addInstance', {
        project,
        id: args.id,
        type: args.type,
        dir: args.dir || '.',
        role: args.role,
        template: args.template,
        provider,
        model: provider ? undefined : args.model,
        effort: args.effort,
        spec: 'none',
      });
      const llm = r.provider ? `${r.provider.id}/${r.provider.model}` : r.model || 'default';
      let msg = `Created executor "${r.id}" [${r.type}] in project "${project}" (dir=${r.cwd}, llm=${llm}${r.template ? `, template=${r.template}` : ''})`;
      if (args.verify) {
        const probe = await callDaemon('instance.probe', { agent: r.key });
        if (!probe.ok) {
          throw new Error(`${msg}\nPreflight probe FAILED (${probe.ms}ms): ${probe.error}`);
        }
        msg += `\nPreflight probe OK (${probe.ms}ms, model=${probe.model ?? llm}): ${probe.reply || 'OK'}`;
      }
      return okText(msg);
    },
  },
  {
    name: 'agent_instance_update',
    description:
      'Update an existing executor in-place: switch its underlying CLI type (`type`), global provider, model, reasoning effort, role, or template without deleting and recreating it.',
    inputSchema: {
      type: 'object',
      required: ['agent'],
      properties: {
        project: projectProp,
        agent: { type: 'string', description: 'Executor id (e.g. codex-runner).' },
        type: { type: 'string', description: 'New CLI driver type to switch to in-place (mcode, dsh, opencode, claude, codex, pi, kimi, agy).' },
        provider: {
          type: 'string',
          description: 'Global provider id to bind, or empty string "" to clear custom provider and use native CLI login.',
        },
        model: { type: 'string', description: 'Model id on the provider (when provider is set) or native CLI model id.' },
        effort: { type: 'string', description: 'Reasoning effort level, or "" to clear.' },
        role: { type: 'string', description: 'Updated role description.' },
        template: { type: 'string', description: 'Updated template id, or "" to clear.' },
        dir: { type: 'string', description: 'Updated working directory relative to project root.' },
        verify: {
          type: 'boolean',
          description: 'If true, run a lightweight connectivity & thinking-parameter preflight check after updating. Default false.',
        },
      },
    },
    async handler(args) {
      const key = await resolveAgentKey(args.agent, args.project);
      const [project, id] = key.split(SEP);
      let providerPatch;
      if (args.provider !== undefined) {
        providerPatch = args.provider ? { id: String(args.provider).trim(), model: args.model ? String(args.model).trim() : '' } : null;
      }
      const r = await callDaemon('project.updateInstance', {
        project,
        id,
        type: args.type,
        provider: providerPatch,
        model: providerPatch !== undefined ? undefined : args.model,
        effort: args.effort,
        role: args.role,
        template: args.template,
        dir: args.dir,
      });
      const llm = r.provider ? `${r.provider.id}/${r.provider.model}` : r.model || 'default';
      let msg = `Updated executor "${r.id}" [${r.type ?? 'unchanged'}] in project "${project}" (dir=${r.dir}, llm=${llm}, effort=${r.effort ?? 'default'})`;
      if (args.verify) {
        const probe = await callDaemon('instance.probe', { agent: r.key });
        if (!probe.ok) {
          throw new Error(`${msg}\nPreflight probe FAILED (${probe.ms}ms): ${probe.error}`);
        }
        msg += `\nPreflight probe OK (${probe.ms}ms, model=${probe.model ?? llm}): ${probe.reply || 'OK'}`;
      }
      return okText(msg);
    },
  },
  {
    name: 'agent_instance_remove',
    description: 'Stop and remove an executor instance from a project.',
    inputSchema: {
      type: 'object',
      required: ['agent'],
      properties: {
        project: projectProp,
        agent: { type: 'string', description: 'Executor id to remove.' },
        force: { type: 'boolean', description: 'Force stop and drop queued tasks if currently busy. Default false.' },
      },
    },
    async handler(args) {
      const key = await resolveAgentKey(args.agent, args.project);
      const [project, id] = key.split(SEP);
      await callDaemon('project.removeInstance', { project, id, force: Boolean(args.force) });
      return okText(`Removed executor "${id}" from project "${project}".`);
    },
  },
  {
    name: 'agent_project_stop',
    description: 'Stop all resident processes of a project and clear queued tasks to immediately release OS directory/file locks (project config and session history are kept).',
    inputSchema: {
      type: 'object',
      properties: {
        project: projectProp,
        force: { type: 'boolean', description: 'Force-terminate in-flight tasks and clear waiting queues. Default true.' },
      },
    },
    async handler(args) {
      const project = await resolveProject(args.project);
      const r = await callDaemon('project.stop', { project, force: args.force !== false });
      return okText(`Stopped project "${project}" processes (stopped=${r.stopped ?? 0}, clearedQueue=${r.cleared ?? 0}).`);
    },
  },

  // 3. Session Lifecycle
  {
    name: 'agent_sessions',
    description: 'List stored conversations (sessions) for one executor or all executors in the project.',
    inputSchema: {
      type: 'object',
      properties: {
        project: projectProp,
        agent: { type: 'string', description: 'Optional executor id. Omit to list sessions across all executors in the project.' },
        limit: { type: 'number', description: 'Max sessions per executor. Default 20.' },
      },
    },
    async handler(args) {
      const limit = args.limit ?? 20;
      let keys;
      if (args.agent) {
        keys = [await resolveAgentKey(args.agent, args.project)];
      } else {
        const project = await resolveProject(args.project);
        const { agents } = await callDaemon('agents', { project });
        keys = agents.map((a) => a.name);
      }
      const blocks = [];
      for (const key of keys) {
        const shortName = key.split(SEP)[1] ?? key;
        const { sessions } = await callDaemon('sessions', { agent: key });
        const rows = sessions.slice(0, limit).map((s, i) => {
          const mark = s.active ? '*' : ' ';
          const when = s.updatedAt ? s.updatedAt.slice(0, 19).replace('T', ' ') : '-';
          return `${mark} ${String(i + 1).padStart(2)}. ${s.label || s.title || '(untitled)'}   ${s.sessionId}   (${when})`;
        });
        blocks.push(`### ${shortName} (${sessions.length} session(s))\n${rows.join('\n') || '(none)'}`);
      }
      return okText(blocks.join('\n\n') || 'No executors found.');
    },
  },
  {
    name: 'agent_session_new',
    description:
      'Start a brand-new, empty conversation on an executor and make it active. Optionally clean up previous non-active sessions at the same time (useful when advancing to a new benchmark generation).',
    inputSchema: {
      type: 'object',
      required: ['agent'],
      properties: {
        project: projectProp,
        agent: { type: 'string', description: 'Executor id.' },
        label: { type: 'string', description: 'Optional name for the new session (e.g. Gen-2).' },
        clearOld: { type: 'boolean', description: 'If true, automatically delete all previous non-active sessions on this executor after switching to the new one. Default false.' },
      },
    },
    async handler(args) {
      const key = await resolveAgentKey(args.agent, args.project);
      const label = args.label ? String(args.label).trim() : undefined;
      const r = await callDaemon('new', { agent: key, label });
      let deleted = 0;
      if (args.clearOld && r.sessionId && !r.queued) {
        const { sessions } = await callDaemon('sessions', { agent: key });
        for (const s of sessions) {
          if (s.sessionId !== r.sessionId && !s.active) {
            await callDaemon('deleteSession', { agent: key, sessionId: s.sessionId }).catch(() => {});
            deleted += 1;
          }
        }
      }
      if (r.queued) return okText(`${args.agent}: busy — queued opening new session${label ? ` "${label}"` : ''} after current task.`);
      return okText(`${args.agent}: opened new active session${label ? ` "${label}"` : ''} (${r.sessionId})${deleted ? `, cleaned up ${deleted} old session(s)` : ''}.`);
    },
  },
  {
    name: 'agent_session_use',
    description: 'Switch an executor to an existing conversation by its label or sessionId.',
    inputSchema: {
      type: 'object',
      required: ['agent', 'session'],
      properties: {
        project: projectProp,
        agent: { type: 'string', description: 'Executor id.' },
        session: { type: 'string', description: 'Session label or sessionId.' },
      },
    },
    async handler(args) {
      const key = await resolveAgentKey(args.agent, args.project);
      const target = await findSession(key, args.session);
      const r = await callDaemon('use', { agent: key, sessionId: target.sessionId });
      return okText(`${args.agent}: switched to "${target.label || target.title || target.sessionId}" (${target.sessionId})${r?.queued ? ' (queued behind running task)' : ''}.`);
    },
  },
  {
    name: 'agent_session_rename',
    description: 'Rename the active conversation (or a named conversation) of an executor.',
    inputSchema: {
      type: 'object',
      required: ['agent', 'label'],
      properties: {
        project: projectProp,
        agent: { type: 'string', description: 'Executor id.' },
        label: { type: 'string', description: 'New session label.' },
        session: { type: 'string', description: 'Optional session label or sessionId to rename (defaults to active session).' },
      },
    },
    async handler(args) {
      const key = await resolveAgentKey(args.agent, args.project);
      const sessionId = args.session ? (await findSession(key, args.session)).sessionId : undefined;
      const r = await callDaemon('rename', { agent: key, sessionId, label: String(args.label).trim() });
      return okText(`${args.agent}: session ${r.sessionId} renamed to "${r.label}".`);
    },
  },
  {
    name: 'agent_session_delete',
    description: 'Delete (hide) an unneeded non-active conversation of an executor by its label or sessionId.',
    inputSchema: {
      type: 'object',
      required: ['agent', 'session'],
      properties: {
        project: projectProp,
        agent: { type: 'string', description: 'Executor id.' },
        session: { type: 'string', description: 'Session label or sessionId to delete.' },
      },
    },
    async handler(args) {
      const key = await resolveAgentKey(args.agent, args.project);
      const target = await findSession(key, args.session);
      await callDaemon('deleteSession', { agent: key, sessionId: target.sessionId });
      return okText(`${args.agent}: deleted session "${target.label || target.title || target.sessionId}" (${target.sessionId}).`);
    },
  },

  // 4. High-Level Zero-Ceremony Cross-CLI Delegation & Task Execution
  {
    name: 'agent_delegate',
    description:
      'One-step cross-CLI delegation: send a task straight to ANY installed CLI (`codex`, `claude`, `dsh`, `kimi`, `mcode`, `opencode`, `pi`, or `agy`) without pre-creating a project or executor seat. Automatically maps `cwd` (defaults to current working directory) to a workspace, binds matching global provider/model, opens a clean session (or continues a named/`reuse` session), and returns the answer + `sessionId`.',
    inputSchema: {
      type: 'object',
      required: ['prompt'],
      properties: {
        cli: {
          type: 'string',
          description: 'Target CLI type: codex, claude, dsh, kimi, mcode, opencode, pi, or agy. Required unless `agent` is given.',
        },
        prompt: { type: 'string', description: 'Task instructions to send to the target CLI.' },
        cwd: {
          type: 'string',
          description: 'Workspace directory on disk (defaults to the caller process working directory).',
        },
        model: {
          type: 'string',
          description: 'Optional model id. Automatically binds a matching global provider if configured, else uses native CLI model.',
        },
        provider: { type: 'string', description: 'Optional explicit global provider id from agent_catalog.' },
        effort: { type: 'string', description: 'Optional reasoning effort (off, low, medium, high, max).' },
        template: { type: 'string', description: 'Optional role template id from agent_catalog.' },
        role: { type: 'string', description: 'Optional custom role instructions.' },
        session: {
          type: 'string',
          description: 'Session mode: "new" (default: fresh clean conversation), "reuse" (continue latest conversation on that seat), or an exact sessionId / label from a previous call.',
        },
        sessionLabel: { type: 'string', description: 'Optional label to assign when opening a new session.' },
        agent: { type: 'string', description: 'Optional existing executor id (or project~id) to reuse directly.' },
        project: projectProp,
        wait: { type: 'boolean', description: 'Wait for completion and return the full answer. Default true.' },
        timeout: { type: 'string', description: 'Idle silence timeout (e.g. "6m", "10m"). Default "6m".' },
      },
    },
    async handler(args) {
      const res = await executeDelegate(
        { getDaemon, callDaemon, cliCfg: CLI_CFG, findSession, parseDuration, formatMetrics },
        args,
      );
      if (res.async) {
        return okText(
          `Started async delegation ${res.jobId} on ${res.cli} (${res.agentKey})${res.queued ? ` [queued behind ${res.ahead}]` : ''}.\nUse agent_wait_any or agent_tail to collect results.`,
        );
      }
      return okText(
        `${res.text}\n\n---\n${formatMetrics(res.metrics)}\n[cli=${res.cli}, agent=${res.agentKey}, session=${res.sessionId ?? '-'}, job=${res.jobId}]`,
      );
    },
  },
  {
    name: 'agent_fanout',
    description:
      'One-step parallel multi-CLI / multi-model dispatch: run multiple target CLIs or models simultaneously on a shared prompt (e.g. cross-review, second opinion, benchmark arena) or per-target sub-tasks, automatically provisioning distinct seats so all targets execute concurrently.',
    inputSchema: {
      type: 'object',
      required: ['targets'],
      properties: {
        prompt: { type: 'string', description: 'Shared task prompt sent to every target that does not specify its own `prompt`.' },
        cwd: { type: 'string', description: 'Default workspace directory on disk (defaults to current working directory).' },
        targets: {
          type: 'array',
          description: 'List of 1-8 CLI targets to run in parallel.',
          items: {
            type: 'object',
            required: ['cli'],
            properties: {
              label: { type: 'string', description: 'Optional display label for this target in the combined report.' },
              cli: { type: 'string', description: 'CLI type: codex, claude, dsh, kimi, mcode, opencode, pi, or agy.' },
              model: { type: 'string', description: 'Optional model id.' },
              provider: { type: 'string', description: 'Optional global provider id.' },
              effort: { type: 'string', description: 'Optional reasoning effort.' },
              cwd: { type: 'string', description: 'Optional per-target directory override.' },
              template: { type: 'string', description: 'Optional role template id.' },
              role: { type: 'string', description: 'Optional custom role.' },
              prompt: { type: 'string', description: 'Optional per-target prompt override.' },
              session: { type: 'string', description: 'Optional session mode ("new", "reuse", or sessionId/label). Default "new".' },
            },
          },
        },
        wait: { type: 'boolean', description: 'Wait for all targets to finish and return a side-by-side summary. Default true.' },
        timeout: { type: 'string', description: 'Idle silence timeout per target (e.g. "6m"). Default "6m".' },
      },
    },
    async handler(args) {
      const targets = Array.isArray(args.targets) ? args.targets : [];
      if (!targets.length) throw new Error('targets must contain at least 1 target');
      if (targets.length > 8) throw new Error('targets supports at most 8 parallel entries per call');
      const wait = args.wait !== false;

      const settled = await Promise.allSettled(
        targets.map((t, idx) => {
          const itemPrompt = String(t.prompt ?? args.prompt ?? '').trim();
          if (!itemPrompt) throw new Error(`target #${idx + 1} (${t.cli}) has no prompt and no shared prompt was provided`);
          return executeDelegate(
            { getDaemon, callDaemon, cliCfg: CLI_CFG, findSession, parseDuration, formatMetrics },
            {
              cli: t.cli,
              prompt: itemPrompt,
              cwd: t.cwd || args.cwd,
              model: t.model,
              provider: t.provider,
              effort: t.effort,
              template: t.template,
              role: t.role,
              session: t.session || 'new',
              wait,
              timeout: args.timeout,
            },
          );
        }),
      );

      if (!wait) {
        const lines = settled.map((s, idx) => {
          const tag = targets[idx].label || `${targets[idx].cli}${targets[idx].model ? `:${targets[idx].model}` : ''}`;
          if (s.status === 'fulfilled') {
            return `- ${tag}: STARTED job=${s.value.jobId} (agent=${s.value.agentKey})`;
          }
          return `- ${tag}: FAILED to start — ${s.reason?.message ?? String(s.reason)}`;
        });
        const jobIds = settled.filter((s) => s.status === 'fulfilled').map((s) => s.value.jobId);
        return okText(
          `Dispatched ${jobIds.length}/${targets.length} parallel CLI task(s):\n${lines.join('\n')}${jobIds.length ? `\n\nWatch with agent_wait_any({ jobIds: ${JSON.stringify(jobIds)} })` : ''}`,
        );
      }

      const okCount = settled.filter((s) => s.status === 'fulfilled').length;
      const sections = settled.map((s, idx) => {
        const t = targets[idx];
        const tag = t.label || `${t.cli}${t.model ? ` (${t.model})` : ''}`;
        if (s.status === 'fulfilled') {
          const v = s.value;
          const dur = ((v.metrics?.durationMs ?? 0) / 1000).toFixed(1);
          const tools = v.metrics?.toolCalls ?? 0;
          return `### [${idx + 1}/${targets.length}] ${tag} — OK (${dur}s, tools=${tools}, agent=${v.agentKey}, session=${v.sessionId ?? '-'})\n${v.text}`;
        }
        return `### [${idx + 1}/${targets.length}] ${tag} — FAILED\n${s.reason?.message ?? String(s.reason)}`;
      });
      return okText(`Fan-out finished (${okCount}/${targets.length} succeeded):\n\n${sections.join('\n\n---\n\n')}`);
    },
  },
  {
    name: 'agent_run',
    description:
      'Send a task prompt to an executor. By default (`wait: true`), waits until the executor finishes and returns its reply and metrics — invoke multiple `agent_run` calls in parallel in the same turn to run several executors simultaneously! Set `wait: false` to return `jobId` immediately and inspect later with `agent_tail`.',
    inputSchema: {
      type: 'object',
      required: ['agent', 'prompt'],
      properties: {
        project: projectProp,
        agent: { type: 'string', description: 'Executor id (e.g. codex-runner, judge-1).' },
        prompt: { type: 'string', description: 'Task instructions to send to the executor.' },
        wait: { type: 'boolean', description: 'Wait for completion and return the full answer. Default true.' },
        timeout: {
          type: 'string',
          description: 'Idle silence timeout (e.g. "4m", "10m"). Active tool calls and thoughts reset silence. Default "4m".',
        },
        model: { type: 'string', description: 'Optional model option value to switch to before running.' },
      },
    },
    async handler(args) {
      const key = await resolveAgentKey(args.agent, args.project);
      const prompt = String(args.prompt ?? '').trim();
      if (!prompt) throw new Error('prompt is required');
      const timeoutMs = parseDuration(args.timeout, 240_000);
      const wait = args.wait !== false;

      const depthArgs = CLI_CFG.callerAgent
        ? { callerAgent: CLI_CFG.callerAgent, maxDepth: CLI_CFG.maxDepth }
        : { maxDepth: CLI_CFG.maxDepth };

      if (!wait) {
        const started = await callDaemon('run', { agent: key, prompt, model: args.model, timeoutMs, async: true, ...depthArgs });
        return okText(
          `Started async job ${started.jobId} on ${args.agent}${started.queued ? ` (queued behind ${started.ahead} task(s))` : ''}.\nCheck progress or result with agent_tail.`,
        );
      }

      const c = await getDaemon();
      const started = await c.call('run', { agent: key, prompt, model: args.model, timeoutMs, async: true, subscribe: true, ...depthArgs });
      try {
        const deadline = Date.now() + 3 * 60 * 60_000;
        let result = null;
        while (!result) {
          try {
            const ev = await c.waitFor('job.done', (e) => e.jobId === started.jobId, 15_000);
            if (ev.error) {
              throw new Error(`${ev.error}\n\n---\n${formatMetrics(ev.metrics)}\n[job ${started.jobId}]`);
            }
            result = ev.result;
          } catch (err) {
            if (!/timed out waiting for job\.done/.test(err.message)) throw err;
            const snap = await c.call('tail', { agent: key, jobId: started.jobId }).catch(() => null);
            if (snap && !snap.running) {
              if (snap.metrics?.error) {
                throw new Error(`${snap.metrics.error}\n\n---\n${formatMetrics(snap.metrics)}\n[job ${started.jobId}]`);
              }
              result = { text: snap.text ?? '', sessionId: snap.sessionId, stopReason: snap.metrics?.stopReason ?? 'end_turn', metrics: snap.metrics };
            } else if (Date.now() > deadline) {
              throw new Error(`agent_run exceeded 3h ceiling [job ${started.jobId}]`);
            }
          }
        }
        const fitted = fitReply(started.jobId, result.text ?? '');
        return okText(`${fitted.text || '(no text output)'}\n\n---\n${formatMetrics(result.metrics)}\n[session ${result.sessionId ?? '-'}, job ${started.jobId}]`);
      } finally {
        await c.call('unsubscribe', { jobId: started.jobId }).catch(() => {});
      }
    },
  },
  {
    name: 'agent_wait_any',
    description:
      'Block until ANY watched async task finishes, fails, or exceeds the silence warning threshold (`stallWarn`), then return immediately with zero polling delay. Ideal after dispatching multiple `agent_run(..., { wait: false })` tasks.',
    inputSchema: {
      type: 'object',
      properties: {
        project: projectProp,
        jobIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Task jobIds to watch (e.g. from agent_run with wait=false). Omit to watch all currently active/queued tasks in the project.',
        },
        timeout: { type: 'string', description: 'Max time to wait before returning a progress snapshot (e.g. "5m", "30s"). Default "5m".' },
        stallWarn: {
          type: 'string',
          description: 'Return early with STALL_WARNING if any running task has zero activity (no thought, text, or tool event) for this long (e.g. "2m", "0" to disable). Default "2m".',
        },
      },
    },
    async handler(args) {
      const c = await getDaemon();
      const timeoutMs = parseDuration(args.timeout, 300_000);
      const stallWarnMs = args.stallWarn === '0' || args.stallWarn === 0 ? 0 : parseDuration(args.stallWarn, 120_000);

      // Resolve watched jobIds -> executor keys
      let targets = [];
      if (Array.isArray(args.jobIds) && args.jobIds.length > 0) {
        for (const rawId of args.jobIds) {
          const jid = String(rawId ?? '').trim();
          if (!jid) continue;
          // jobId format is `<project>~<shortId>-<ts>-<rand>`
          const dashIdx = jid.lastIndexOf('-', jid.lastIndexOf('-') - 1);
          const agentKey = dashIdx > 0 ? jid.slice(0, dashIdx) : null;
          if (!agentKey) throw new Error(`invalid jobId "${jid}"`);
          if (CLI_CFG.lockProject && !agentKey.startsWith(`${CLI_CFG.defaultProject}${SEP}`)) {
            throw new Error(`jobId "${jid}" is outside locked project "${CLI_CFG.defaultProject}"`);
          }
          targets.push({ jobId: jid, agentKey, shortId: agentKey.split(SEP)[1] ?? agentKey });
        }
      } else {
        const project = await resolveProject(args.project);
        const { instances } = await c.call('instances', { project, short: true });
        for (const inst of instances) {
          const agentKey = `${project}${SEP}${inst.id}`;
          if (inst.activity?.jobId) targets.push({ jobId: inst.activity.jobId, agentKey, shortId: inst.id });
          for (const w of inst.waitingJobs ?? []) {
            targets.push({ jobId: w.jobId, agentKey, shortId: inst.id });
          }
        }
      }

      if (!targets.length) return okText('No active or queued jobs to wait on.');

      const watchedIds = new Set(targets.map((t) => t.jobId));
      for (const t of targets) await c.call('subscribe', { jobId: t.jobId }).catch(() => {});

      const summarizeRemaining = async (excludeJobId = null) => {
        const lines = [];
        for (const t of targets) {
          if (t.jobId === excludeJobId) continue;
          const snap = await c.call('tail', { agent: t.agentKey, jobId: t.jobId }).catch(() => null);
          if (!snap) {
            lines.push(`- ${t.shortId} [${t.jobId}]: queued / not started yet`);
          } else if (snap.running) {
            const openTag = snap.openTools ? `, open=${snap.openTools} (${((snap.openToolMs ?? 0) / 1000).toFixed(0)}s${snap.openToolSummary ? ` ${snap.openToolSummary}` : ''})` : '';
            lines.push(
              `- ${t.shortId} [${t.jobId}]: RUNNING (${(snap.elapsedMs / 1000).toFixed(0)}s, silent ${(snap.idleMs / 1000).toFixed(0)}s, phase=${snap.phase}, tools=${snap.toolCalls}${openTag}${!snap.openTools && snap.lastTool ? `, last=${snap.lastTool}` : ''})`,
            );
          } else {
            const st = snap.metrics?.error ? `FAILED (${snap.metrics.error.slice(0, 80)})` : 'FINISHED';
            lines.push(`- ${t.shortId} [${t.jobId}]: ${st} (${(snap.elapsedMs / 1000).toFixed(1)}s, tools=${snap.toolCalls})`);
          }
        }
        return lines.length ? `\n\nOther watched jobs:\n${lines.join('\n')}` : '';
      };

      const renderFinished = async (t, snap) => {
        const failed = Boolean(snap.metrics?.error);
        const fitted = fitReply(t.jobId, snap.text ?? '');
        const head = `EVENT: ${failed ? 'FAILED' : 'COMPLETED'} — ${t.shortId} [${t.jobId}] (${(snap.elapsedMs / 1000).toFixed(1)}s, tools=${snap.toolCalls})`;
        const body = failed ? `Error: ${snap.metrics.error}` : fitted.text || '(no text output)';
        const rest = await summarizeRemaining(t.jobId);
        return okText(`${head}\n\n${body}\n\n---\n${formatMetrics(snap.metrics)}${rest}`);
      };

      try {
        // Immediate check in case a job already completed in <10ms before subscribe
        for (const t of targets) {
          const snap = await c.call('tail', { agent: t.agentKey, jobId: t.jobId }).catch(() => null);
          if (snap && !snap.running) return await renderFinished(t, snap);
        }

        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          const sliceMs = Math.min(2000, Math.max(200, deadline - Date.now()));
          let doneEv = null;
          try {
            doneEv = await c.waitFor('job.done', (e) => watchedIds.has(e.jobId), sliceMs);
          } catch {
            /* slice elapsed: inspect tails & stall threshold */
          }
          if (doneEv) {
            const hit = targets.find((t) => t.jobId === doneEv.jobId) ?? targets[0];
            const snap = await c.call('tail', { agent: hit.agentKey, jobId: hit.jobId }).catch(() => null);
            if (snap) return await renderFinished(hit, snap);
            const rest = await summarizeRemaining(hit.jobId);
            return okText(
              `EVENT: ${doneEv.error ? 'FAILED' : 'COMPLETED'} — ${hit.shortId} [${hit.jobId}]\n\n${doneEv.error ?? doneEv.result?.text ?? '(done)'}${rest}`,
            );
          }
          for (const t of targets) {
            const snap = await c.call('tail', { agent: t.agentKey, jobId: t.jobId }).catch(() => null);
            if (!snap) continue;
            if (!snap.running) return await renderFinished(t, snap);
            if (stallWarnMs > 0 && snap.idleMs >= stallWarnMs) {
              const rest = await summarizeRemaining(t.jobId);
              const detail =
                snap.openTools > 0
                  ? `in-progress tool (${snap.openToolSummary || snap.lastTool || 'unknown'}) has been open for ${((snap.openToolMs ?? snap.idleMs) / 1000).toFixed(0)}s with no new events`
                  : `zero events for ${(snap.idleMs / 1000).toFixed(0)}s (phase=${snap.phase}, lastTool=${snap.lastTool ?? 'none'})`;
              return okText(
                `EVENT: STALL_WARNING — ${t.shortId} [${t.jobId}] ${detail} (elapsed ${(snap.elapsedMs / 1000).toFixed(0)}s, tools=${snap.toolCalls}).\nUse agent_tail (mode="tools") to inspect, pass a larger stallWarn if a long test/build is expected, or agent_queue (action="cancel") to abort if hung.${rest}`,
              );
            }
          }
        }
        const summary = await summarizeRemaining(null);
        return okText(`EVENT: TIMEOUT after ${(timeoutMs / 1000).toFixed(0)}s — no watched job finished yet.${summary}`);
      } finally {
        for (const t of targets) await c.call('unsubscribe', { jobId: t.jobId }).catch(() => {});
      }
    },
  },
  {
    name: 'agent_tail',
    description:
      'Inspect live progress or finished output of an executor. Supports `mode="tools"` (compact tool-call trajectory & errors only, zero thinking noise), `mode="summary"` (default: tool trace + answer text), or `mode="full"` (includes reasoning tail).',
    inputSchema: {
      type: 'object',
      required: ['agent'],
      properties: {
        project: projectProp,
        agent: { type: 'string', description: 'Executor id.' },
        jobId: { type: 'string', description: 'Optional jobId returned by agent_run.' },
        mode: {
          type: 'string',
          enum: ['tools', 'summary', 'full'],
          description: 'Output detail level: "tools" (tool trace & errors only), "summary" (default: tools + answer text), or "full" (adds reasoning tail).',
        },
      },
    },
    async handler(args) {
      const key = await resolveAgentKey(args.agent, args.project);
      const mode = args.mode || 'summary';
      const snap = await callDaemon('tail', { agent: key, jobId: args.jobId });
      if (!snap) return okText(`${args.agent}: no run recorded yet.`);
      const head =
        `${args.agent} [${snap.jobId}] — ${snap.running ? 'RUNNING' : 'FINISHED'} ` +
        `(elapsed ${(snap.elapsedMs / 1000).toFixed(1)}s${snap.running ? `, silent ${(snap.idleMs / 1000).toFixed(0)}s, phase=${snap.phase}` : ''}, ` +
        `tools=${snap.toolCalls ?? 0}${snap.openTools ? ` [${snap.openTools} open for ${((snap.openToolMs ?? 0) / 1000).toFixed(0)}s]` : ''}, chars=${snap.chars}, thinking=${snap.thinkingChars})`;

      const now = Date.now();
      const traceRows = (snap.recentTools ?? []).map((t, idx) => {
        const dur =
          t.endedAt && t.startedAt
            ? ` (${((t.endedAt - t.startedAt) / 1000).toFixed(1)}s)`
            : snap.running && t.startedAt
              ? ` (running ${Math.max(0, (now - t.startedAt) / 1000).toFixed(0)}s)`
              : '';
        return `  ${idx + 1}. [${t.status ?? 'started'}] ${t.title || t.kind || t.id}${dur}${t.input ? ` — ${t.input}` : ''}`;
      });
      const traceBlock = `Recent tools (${traceRows.length} shown of ${snap.toolCalls ?? 0}):\n${traceRows.join('\n') || '  (no tool calls yet)'}`;

      if (mode === 'tools') {
        const errLine = snap.metrics?.error ? `\nError: ${snap.metrics.error}` : '';
        return okText(`${head}\n\n${traceBlock}${errLine}\n\n---\n${formatMetrics(snap.metrics)}`);
      }

      const answerText = (snap.running ? snap.pendingText : snap.text) || '';
      const answerBlock = answerText.trim() ? `\n\nAssistant output:\n${answerText.slice(-3000)}` : '\n\nAssistant output: (none yet)';
      const thoughtBlock =
        mode === 'full' && snap.pendingThought?.trim() ? `\n\nRecent thinking tail:\n${snap.pendingThought.slice(-1500)}` : '';
      return okText(`${head}\n\n${traceBlock}${thoughtBlock}${answerBlock}\n\n---\n${formatMetrics(snap.metrics)}`);
    },
  },
  {
    name: 'agent_queue',
    description:
      'Inspect or manage an executor task queue: `list` (show running and waiting tasks), `cancel` (cancel running or queued job), `promote` (move waiting job to front), or `clear` (drop all waiting tasks).',
    inputSchema: {
      type: 'object',
      properties: {
        project: projectProp,
        agent: { type: 'string', description: 'Executor id (required for cancel, promote, clear; optional for list).' },
        action: {
          type: 'string',
          enum: ['list', 'cancel', 'promote', 'clear'],
          description: 'Queue operation to perform. Default "list".',
        },
        jobId: { type: 'string', description: 'Target jobId (required for promote; optional for cancel to cancel the active run).' },
      },
    },
    async handler(args) {
      const action = args.action || 'list';
      if (action === 'list') {
        let keys;
        if (args.agent) {
          keys = [await resolveAgentKey(args.agent, args.project)];
        } else {
          const project = await resolveProject(args.project);
          const { agents } = await callDaemon('agents', { project });
          keys = agents.map((a) => a.name);
        }
        const blocks = [];
        for (const key of keys) {
          const shortName = key.split(SEP)[1] ?? key;
          const q = await callDaemon('queue', { agent: key });
          if (!args.agent && !q.running && !q.waiting.length) continue;
          const waitingRows = q.waiting.map((j, i) => `  ${i + 1}. ${j.jobId}${j.priority ? ' [priority]' : ''}  ${String(j.text).replace(/\s+/g, ' ').slice(0, 80)}`);
          blocks.push(`### ${shortName}\nrunning: ${q.running ? q.running.jobId : 'none'}\nwaiting: ${waitingRows.length ? '\n' + waitingRows.join('\n') : 'none'}`);
        }
        return okText(blocks.join('\n\n') || 'Nothing running or waiting.');
      }
      if (!args.agent) throw new Error(`agent is required for action "${action}"`);
      const key = await resolveAgentKey(args.agent, args.project);
      if (action === 'clear') {
        const r = await callDaemon('queue.clear', { agent: key });
        return okText(`Cleared ${r.cleared ?? 0} waiting task(s) on ${args.agent}.`);
      }
      if (action === 'cancel') {
        const r = await callDaemon('cancel', { agent: key, jobId: args.jobId });
        return okText(r.cancelled ? `Cancelled ${r.jobId ?? 'active run'} on ${args.agent}${r.queued ? ' (was waiting in queue)' : ''}.` : `Nothing cancelled: ${r.reason ?? 'not running'}`);
      }
      if (action === 'promote') {
        if (!args.jobId) throw new Error('jobId is required for action "promote"');
        const r = await callDaemon('promote', { agent: key, jobId: args.jobId });
        return okText(r.promoted ? `Promoted ${args.jobId} on ${args.agent} to position ${r.position}.` : `Not promoted: ${r.reason}`);
      }
      throw new Error(`unknown queue action "${action}"`);
    },
  },
];

const LITE_TOOL_NAMES = new Set([
  'agent_catalog',
  'agent_delegate',
  'agent_fanout',
  'agent_overview',
  'agent_wait_any',
  'agent_tail',
  'agent_queue',
]);

export function activeTools(cfg = CLI_CFG) {
  // Child executor spawned by agentd with default single-hop limit: expose zero tools so child CLIs spend zero
  // prompt tokens on MCP schemas and cannot recursively delegate or deadlock the pool.
  if (cfg.callerAgent && cfg.maxDepth <= 1) return [];
  if (cfg.mode === 'lite') return TOOLS.filter((t) => LITE_TOOL_NAMES.has(t.name));
  return TOOLS;
}

// -- JSON-RPC 2.0 Dispatcher & Dual-Framing Stdio Loop ------------------------

export async function handleRpcMessage(msg, cfg = CLI_CFG) {
  if (!msg || typeof msg !== 'object') return null;
  // Notifications (no id) get no response
  if (msg.id === undefined || msg.id === null) return null;

  try {
    if (msg.method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion: msg.params?.protocolVersion || DEFAULT_PROTOCOL,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      };
    }
    if (msg.method === 'ping') {
      return { jsonrpc: '2.0', id: msg.id, result: {} };
    }
    if (msg.method === 'tools/list') {
      const visible = activeTools(cfg);
      return {
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          tools: visible.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
        },
      };
    }
    if (msg.method === 'tools/call') {
      if (cfg.callerAgent && cfg.maxDepth <= 1) {
        return {
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            isError: true,
            content: [
              {
                type: 'text',
                text: `Nested cross-CLI delegation is disabled inside executor "${cfg.callerAgent}" (maxDepth=${cfg.maxDepth}). Complete the task directly or configure --max-depth 2 on harness-bus.`,
              },
            ],
          },
        };
      }
      const name = msg.params?.name;
      const visible = activeTools(cfg);
      const tool = visible.find((t) => t.name === name);
      if (!tool) {
        return { jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: `unknown or unexposed tool "${name}" (mode=${cfg.mode})` } };
      }
      try {
        const res = await tool.handler(msg.params?.arguments ?? {});
        return { jsonrpc: '2.0', id: msg.id, result: res };
      } catch (err) {
        return {
          jsonrpc: '2.0',
          id: msg.id,
          result: { isError: true, content: [{ type: 'text', text: err?.message ?? String(err) }] },
        };
      }
    }
    return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `method not found: ${msg.method}` } };
  } catch (err) {
    return { jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: err?.message ?? String(err) } };
  }
}

export function startStdioServer(input = process.stdin, output = process.stdout) {
  let raw = Buffer.alloc(0);

  const writeReply = (payload, mode) => {
    if (!payload) return;
    const body = JSON.stringify(payload);
    if (mode === 'header') {
      const bytes = Buffer.byteLength(body, 'utf8');
      output.write(`Content-Length: ${bytes}\r\n\r\n${body}`);
    } else {
      output.write(`${body}\n`);
    }
  };

  const dispatchOne = (text, mode) => {
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    Promise.resolve(handleRpcMessage(msg)).then((reply) => writeReply(reply, mode));
  };

  input.on('data', (chunk) => {
    raw = Buffer.concat([raw, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8')]);
    while (raw.length > 0) {
      // Skip leading CR/LF whitespace between frames
      let trimStart = 0;
      while (trimStart < raw.length && (raw[trimStart] === 0x0d || raw[trimStart] === 0x0a || raw[trimStart] === 0x20 || raw[trimStart] === 0x09)) {
        trimStart += 1;
      }
      if (trimStart > 0) raw = raw.subarray(trimStart);
      if (!raw.length) break;

      // Content-Length header framing
      if (raw.subarray(0, 15).toString('ascii').toLowerCase() === 'content-length:') {
        const sepIdx = raw.indexOf('\r\n\r\n');
        const altIdx = sepIdx < 0 ? raw.indexOf('\n\n') : -1;
        const headerEnd = sepIdx >= 0 ? sepIdx : altIdx;
        const delimLen = sepIdx >= 0 ? 4 : 2;
        if (headerEnd < 0) break; // wait for complete header
        const header = raw.subarray(0, headerEnd).toString('ascii');
        const m = /content-length:\s*(\d+)/i.exec(header);
        if (!m) {
          raw = raw.subarray(headerEnd + delimLen);
          continue;
        }
        const byteLen = Number(m[1]);
        const frameEnd = headerEnd + delimLen + byteLen;
        if (raw.length < frameEnd) break; // wait for full body
        const bodyText = raw.subarray(headerEnd + delimLen, frameEnd).toString('utf8');
        raw = raw.subarray(frameEnd);
        dispatchOne(bodyText, 'header');
        continue;
      }

      // Standard newline-delimited JSON-RPC framing
      const nl = raw.indexOf(0x0a);
      if (nl < 0) break;
      const line = raw.subarray(0, nl).toString('utf8').trim();
      raw = raw.subarray(nl + 1);
      if (line) dispatchOne(line, 'line');
    }
  });

  input.on('end', () => {
    if (clientPromise) {
      clientPromise.then((c) => c.close()).catch(() => {});
    }
    process.exit(0);
  });
}

// Run when executed directly from CLI
const isMain = Boolean(process.argv[1]) && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);
if (isMain) startStdioServer();
