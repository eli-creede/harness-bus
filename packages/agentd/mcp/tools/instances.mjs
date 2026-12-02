import { CLI_CFG, SEP } from '../config.mjs';
import { callDaemon, okText, projectProp, resolveAgentKey, resolveProject } from '../context.mjs';

export const instanceTools = [
  {
    name: 'agent_overview',
    description:
      'One-shot project-wide live progress board: summarizes every executor in the project with its state, elapsed time, seconds since last activity (`silent`), current phase (`tool`/`thought`/`text`), tool call count, latest tool action, queue depth, and context usage.',
    inputSchema: {
      type: 'object',
      properties: { project: projectProp },
    },
    async handler(args, cfg = CLI_CFG) {
      const project = await resolveProject(args.project, cfg);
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
    async handler(args, cfg = CLI_CFG) {
      const project = await resolveProject(args.project, cfg);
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
    async handler(args, cfg = CLI_CFG) {
      const project = await resolveProject(args.project, cfg);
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
    async handler(args, cfg = CLI_CFG) {
      const key = await resolveAgentKey(args.agent, args.project, cfg);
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
    async handler(args, cfg = CLI_CFG) {
      const key = await resolveAgentKey(args.agent, args.project, cfg);
      const [project, id] = key.split(SEP);
      await callDaemon('project.removeInstance', { project, id, force: Boolean(args.force) });
      return okText(`Removed executor "${id}" from project "${project}".`);
    },
  },
];
