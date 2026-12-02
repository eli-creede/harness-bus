import { CLI_CFG } from '../config.mjs';
import { callDaemon, okText, projectProp, resolveProject } from '../context.mjs';

export const projectTools = [
  {
    name: 'agent_projects',
    description: 'List all configured projects, their root directories, active scene presets, executor counts, and process pool limits.',
    inputSchema: { type: 'object', properties: {} },
    async handler(_args, cfg = CLI_CFG) {
      const { projects, limits } = await callDaemon('projects');
      const visible = cfg.lockProject ? projects.filter((p) => p.id === cfg.defaultProject) : projects;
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
    async handler(args, cfg = CLI_CFG) {
      if (cfg.lockProject) throw new Error('cannot create a project while locked to a single project');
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
  {
    name: 'agent_project_stop',
    description:
      'Stop all resident processes of a project and clear queued tasks to immediately release OS directory/file locks (project config and session history are kept).',
    inputSchema: {
      type: 'object',
      properties: {
        project: projectProp,
        force: { type: 'boolean', description: 'Force-terminate in-flight tasks and clear waiting queues. Default true.' },
      },
    },
    async handler(args, cfg = CLI_CFG) {
      const project = await resolveProject(args.project, cfg);
      const r = await callDaemon('project.stop', { project, force: args.force !== false });
      return okText(`Stopped project "${project}" processes (stopped=${r.stopped ?? 0}, clearedQueue=${r.cleared ?? 0}).`);
    },
  },
];
