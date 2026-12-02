import { MAX_PROCESSES, aliveCount, pool, probeEffort, probeModels } from '../../core/pool/index.mjs';
import { projectPath } from '../../core/base/index.mjs';
import { savedContext } from '../../core/dispatcher/index.mjs';
import * as projects from '../../core/projects/index.mjs';
import * as specs from '../../core/specs/index.mjs';
import {
  getTemplate,
  listPresets,
  listTemplates,
  removePreset,
  removeTemplate,
  resetPreset,
  savePreset,
  saveTemplate,
} from '../../core/prompts/index.mjs';
import { withInterrupted } from '../../core/records/index.mjs';
import { dispatchers, wireAgent } from '../dispatchers.mjs';

async function stopProjectProcesses(project, force) {
  const d = dispatchers.get(project);
  const busy = [
    ...projects.instancesOf(project).filter((a) => a.inUse).map((a) => a.shortId),
    ...(d?.busy || d?.queue?.length ? ['(dispatcher)'] : []),
  ];
  if (busy.length && !force) throw new Error(`still running: ${busy.join(', ')}`);
  d?.clearQueue?.();
  if (d?.busy) await d.abort().catch(() => {});
  await d?.shutdown();
}

async function refreshDispatcher(project) {
  const d = dispatchers.get(project);
  if (d?.child && !d.busy && !d.startedWithMcp && specs.dispatcherServer(project)) await d.restart();
}

async function reloadIdleProjectAgents(project) {
  const d = dispatchers.get(project);
  if (d?.child && !d.busy) await d.restart();
  for (const a of projects.instancesOf(project)) {
    if (a.child && !a.busy && !(a.inflight > 0)) await a.shutdown().catch(() => {});
  }
}

function normalizeProviderArg(provider, model) {
  if (typeof provider === 'string' && provider.trim()) {
    return { provider: { id: provider.trim(), model: model ?? '' }, model: undefined };
  }
  if (provider && typeof provider === 'object') {
    return { provider, model: undefined };
  }
  return { provider: undefined, model };
}

async function createProjectInstance({
  project,
  id,
  type,
  dir,
  cwd,
  role,
  model,
  effort,
  sessionId,
  compactAt,
  template,
  mcpServers,
  provider,
  spec,
}) {
  if (!project) throw new Error('a project is required: executors belong to a project (project.addInstance)');
  const norm = normalizeProviderArg(provider, model);
  const picked = specs.roleOf(spec !== undefined ? spec : template ? getTemplate(template)?.spec : null);
  let r = projects.addInstance(project, {
    id,
    type,
    dir: dir ?? cwd ?? '.',
    role,
    model: norm.model,
    effort,
    sessionId,
    compactAt,
    template,
    mcpServers,
    provider: norm.provider,
  });
  if (picked) {
    let issued = null;
    try {
      issued = await specs.issueExecutorKey({ project, projectName: projects.projectName(project), executor: id, role: picked });
      r = { ...r, ...(await projects.updateInstance(project, id, { spec: issued })) };
      await refreshDispatcher(project);
    } catch (err) {
      if (issued) await specs.revokeKey(issued.keyId).catch(() => {});
      await projects.removeInstance(project, id, { force: true }).catch(() => {});
      throw err;
    }
  }
  wireAgent(pool.get(r.key));
  return r;
}

export function projectOps(ctx) {
  return {
    'project.dirs': ({ project }) => projects.listDirs(project),

    projects: () => ({
      projects: projects.listProjects().map((p) => ({
        ...p,
        instances: withInterrupted(p.instances, (i) => i.key),
        dispatcher: { provider: projects.dispatcherProvider(p.id), alive: Boolean(dispatchers.get(p.id)?.child), busy: Boolean(dispatchers.get(p.id)?.busy), compactAt: projects.dispatcherCompactAt(p.id), compactions: dispatchers.get(p.id)?.compactions() ?? 0, queued: (dispatchers.get(p.id)?.queue ?? []).map((m) => m.slice(0, 300)), context: (dispatchers.get(p.id)?.child ? dispatchers.get(p.id)?.context : null) ?? savedContext(projectPath(p.id, 'dispatcher-sessions')) },
      })),
      limits: { maxProcesses: MAX_PROCESSES, alive: aliveCount(), idleMinutes: ctx.idleInstanceMs / 60_000 },
    }),

    'project.updateDispatcher': async ({ project, compactAt, provider, preset, prompts }) => {
      const d = dispatchers.get(project);
      const out = { project };
      let needRestart = false;
      if (compactAt !== undefined) {
        out.compactAt = projects.setDispatcherCompactAt(project, compactAt);
        if (d) d.compactAt = out.compactAt;
      }
      if (provider !== undefined) {
        const next = projects.checkDispatcherProvider(provider);
        if (d?.busy) throw new Error('the dispatcher is working on a prompt; abort it first');
        out.provider = projects.setDispatcherProvider(project, next);
        needRestart = true;
      }
      if (preset !== undefined || prompts !== undefined) {
        if (d?.busy) throw new Error('the dispatcher is working on a prompt; abort it first');
        const nextPrompts = projects.setProjectPrompts(project, { preset, prompts });
        out.preset = nextPrompts.preset;
        out.prompts = nextPrompts.prompts;
        await reloadIdleProjectAgents(project);
        needRestart = false;
      }
      if (needRestart && d?.child) await d.restart();
      return out;
    },

    'project.create': (args) => {
      const p = projects.createProject(args);
      for (const a of projects.instancesOf(p.id)) wireAgent(a);
      return p;
    },

    'project.resolveWorkspace': (args) => projects.resolveWorkspace(args),

    'project.provisionSeat': async (args) => {
      const res = await projects.provisionSeat(args);
      if (res.seatCreated || res.seatUpdated) {
        const agent = pool.get(res.agentKey);
        if (agent) wireAgent(agent);
      }
      return res;
    },

    'project.addInstance': (args) => createProjectInstance(args),

    'instance.create': ({ project, id, type, cwd, dir, role, model, effort, template, provider }) =>
      createProjectInstance({ project, id, type, cwd, dir, role, model, effort, template, provider }),

    'project.effort': ({ type, model, refresh, provider }) => probeEffort(type, model, { refresh: refresh === true, provider: provider ?? null }),

    'project.models': ({ type, refresh }) => probeModels(type, { refresh: refresh === true }),

    'project.sessions': ({ project, type, dir }) => projects.probeSessions(project, type, dir),

    'project.updateInstance': async ({ project, id, type, role, model, effort, name, dir, compactAt, template, mcpServers, provider, spec }) => {
      let nextSpec;
      if (spec !== undefined) {
        const picked = specs.roleOf(spec);
        const now = projects.specOf(project, id);
        if ((now?.role ?? null) !== picked) {
          if (projects.instancesOf(project).find((a) => a.shortId === id)?.busy) throw new Error(`instance "${id}" is running a prompt; cancel it first`);
          if (now) await specs.revokeKey(now.keyId);
          try {
            nextSpec = picked ? await specs.issueExecutorKey({ project, projectName: projects.projectName(project), executor: id, role: picked }) : null;
          } catch (err) {
            await projects.updateInstance(project, id, { spec: null });
            throw err;
          }
        }
      }
      const r = await projects.updateInstance(project, id, { type, role, model, effort, name, dir, compactAt, template, mcpServers, provider, spec: nextSpec });
      if (nextSpec) await refreshDispatcher(project);
      const agent = pool.get(r.key);
      wireAgent(agent);
      return r;
    },

    'template.list': () => ({ templates: listTemplates().map((t) => ({ ...t, usedBy: projects.templateUsers(t.id) })) }),

    'template.save': (args) => {
      const t = saveTemplate(args);
      return { ...t, usedBy: projects.templateUsers(t.id) };
    },

    'template.remove': ({ id }) => {
      const users = projects.templateUsers(id);
      return { ...removeTemplate(id), usedBy: users };
    },

    'preset.list': () => ({ presets: listPresets().map((p) => ({ ...p, usedBy: projects.presetUsers(p.id) })) }),

    'preset.save': async (args) => {
      const p = savePreset(args);
      const users = projects.presetUsers(p.id);
      for (const u of users) await reloadIdleProjectAgents(u.id);
      return { ...p, usedBy: users };
    },

    'preset.reset': async ({ id }) => {
      const p = resetPreset(id);
      const users = projects.presetUsers(p.id);
      for (const u of users) await reloadIdleProjectAgents(u.id);
      return { ...p, usedBy: users };
    },

    'preset.remove': ({ id }) => {
      const users = projects.presetUsers(id);
      if (users.length) {
        throw new Error(`cannot remove preset "${id}": still used by ${users.map((u) => u.name).join(', ')}`);
      }
      return { ...removePreset(id), usedBy: [] };
    },

    'project.removeInstance': async ({ project, id, force }) => {
      const had = projects.specOf(project, id);
      const r = await projects.removeInstance(project, id, { force });
      if (had) await specs.revokeKey(had.keyId).catch((err) => process.stderr.write(`[specs] could not revoke the key of ${project}/${id}: ${err.message}\n`));
      return r;
    },

    'project.stop': async ({ project, force }) => {
      await stopProjectProcesses(project, force);
      return projects.stopInstances(project, { force: true });
    },

    'project.remove': async ({ project, force }) => {
      await stopProjectProcesses(project, force);
      dispatchers.delete(project);
      const keys = projects.instancesOf(project).map((a) => projects.specOf(project, a.shortId)?.keyId).filter(Boolean);
      const r = await projects.removeProject(project, { force: true });
      for (const k of keys) await specs.revokeKey(k).catch((err) => process.stderr.write(`[specs] could not revoke a key of ${project}: ${err.message}\n`));
      return r;
    },
  };
}
