import { CLI_CFG, SEP } from '../config.mjs';
import {
  callDaemon,
  findSession,
  formatMetrics,
  getDaemon,
  okText,
  parseDuration,
  projectProp,
  resolveLocalCwd,
  waitForJob,
} from '../context.mjs';

async function executeDelegate(args, cfg = CLI_CFG) {
  const prompt = String(args.prompt ?? '').trim();
  if (!prompt) throw new Error('prompt is required');

  const timeoutMs = parseDuration(args.timeout, 360_000);
  const wait = args.wait !== false;
  const sessionMode = args.session ? String(args.session).trim() : 'new';

  let agentKey;
  let shortId;
  let projectId;
  let cli = args.cli ? String(args.cli).trim().toLowerCase() : null;
  let workspaceAutoCreated = false;
  let seatCreated = false;
  let resolvedProvider = null;
  let resolvedModel = null;

  if (args.agent && String(args.agent).trim()) {
    const rawAgent = String(args.agent).trim();
    if (rawAgent.includes(SEP)) {
      const [p, s] = rawAgent.split(SEP);
      if (cfg.lockProject && p !== cfg.defaultProject) {
        throw new Error(`agent "${rawAgent}" is outside locked project "${cfg.defaultProject}"`);
      }
      projectId = p;
      shortId = s;
      agentKey = rawAgent;
    } else if (args.project && String(args.project).trim()) {
      projectId = String(args.project).trim();
      if (cfg.lockProject && projectId !== cfg.defaultProject) {
        throw new Error(`agent "${rawAgent}" is outside locked project "${cfg.defaultProject}"`);
      }
      shortId = rawAgent;
      agentKey = `${projectId}${SEP}${shortId}`;
    } else {
      const ws = await callDaemon('project.resolveWorkspace', {
        cwd: resolveLocalCwd(args.cwd, cfg),
        lockedProject: cfg.lockProject ? cfg.defaultProject : null,
      });
      projectId = ws.projectId;
      shortId = rawAgent;
      agentKey = `${projectId}${SEP}${shortId}`;
    }
    const status = await callDaemon('status', { agent: agentKey });
    cli = cli || status.type;
  } else {
    if (!cli) throw new Error('either "cli" (e.g. codex, claude, dsh, kimi, mcode, opencode, pi, agy) or "agent" is required');
    const seat = await callDaemon('project.provisionSeat', {
      cli,
      cwd: args.project ? null : resolveLocalCwd(args.cwd, cfg),
      project: args.project ? String(args.project).trim() : null,
      dir: args.dir ?? null,
      lockedProject: cfg.lockProject ? cfg.defaultProject : null,
      provider: args.provider ?? null,
      model: args.model ?? null,
      effort: args.effort ?? null,
      template: args.template ?? null,
      role: args.role ?? null,
    });
    projectId = seat.projectId;
    shortId = seat.shortId;
    agentKey = seat.agentKey;
    workspaceAutoCreated = seat.workspaceAutoCreated;
    seatCreated = seat.seatCreated;
    resolvedProvider = seat.provider;
    resolvedModel = seat.model;
  }

  let targetSessionId;
  let resetFlag = false;
  if (sessionMode === 'new') {
    if (args.sessionLabel) {
      const opened = await callDaemon('new', { agent: agentKey, label: String(args.sessionLabel).trim() });
      if (opened?.sessionId) targetSessionId = opened.sessionId;
    } else {
      resetFlag = true;
    }
  } else if (sessionMode !== 'reuse') {
    const target = await findSession(agentKey, sessionMode);
    targetSessionId = target.sessionId;
  }

  const runPayload = {
    agent: agentKey,
    prompt,
    timeoutMs,
    ...(resetFlag ? { reset: true } : {}),
    ...(targetSessionId ? { sessionId: targetSessionId } : {}),
    ...(cfg.callerAgent ? { callerAgent: cfg.callerAgent, maxDepth: cfg.maxDepth } : { maxDepth: cfg.maxDepth }),
    async: true,
    subscribe: wait,
  };

  if (!wait) {
    const started = await callDaemon('run', runPayload);
    return {
      async: true,
      jobId: started.jobId,
      cli,
      projectId,
      shortId,
      agentKey,
      provider: resolvedProvider,
      model: resolvedModel,
      queued: Boolean(started.queued),
      ahead: started.ahead ?? 0,
      workspaceAutoCreated,
      seatCreated,
    };
  }

  const client = await getDaemon();
  const started = await client.call('run', runPayload);
  const result = await waitForJob({
    client,
    agentKey,
    jobId: started.jobId,
    errorTag: `cli=${cli}, agent=${agentKey}, job=${started.jobId}`,
    ceilingLabel: 'agent_delegate',
  });
  return {
    async: false,
    jobId: started.jobId,
    cli,
    projectId,
    shortId,
    agentKey,
    sessionId: result.sessionId ?? null,
    text: result.text,
    metrics: result.metrics,
    workspaceAutoCreated,
    seatCreated,
  };
}

export const delegateTools = [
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
    async handler(args, cfg = CLI_CFG) {
      const res = await executeDelegate(args, cfg);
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
    async handler(args, cfg = CLI_CFG) {
      const targets = Array.isArray(args.targets) ? args.targets : [];
      if (!targets.length) throw new Error('targets must contain at least 1 target');
      if (targets.length > 8) throw new Error('targets supports at most 8 parallel entries per call');
      const wait = args.wait !== false;

      const settled = await Promise.allSettled(
        targets.map((t, idx) => {
          const itemPrompt = String(t.prompt ?? args.prompt ?? '').trim();
          if (!itemPrompt) throw new Error(`target #${idx + 1} (${t.cli}) has no prompt and no shared prompt was provided`);
          return executeDelegate(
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
            cfg,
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
];
