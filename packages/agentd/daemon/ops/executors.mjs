import { AGENTS } from '../../core/env/index.mjs';
import { getAgent, listInstances, pool } from '../../core/pool/index.mjs';
import { readTranscript } from '../../core/records/index.mjs';
import * as projects from '../../core/projects/index.mjs';
import { resetSessionHealth, wireAgent } from '../dispatchers.mjs';
import { allocEvent, publish } from '../events.mjs';
import { viewRows } from '../guard.mjs';
import { withInterrupted } from '../startup.mjs';

const inUse = (a) => a.inUse;

export function executorOps(ctx) {
  return {
    agents: ({ project, short } = {}) => ({
      agents: viewRows([...pool.entries()].map(([name, a]) => ({
        name,
        project: a.project,
        shortId: a.shortId,
        role: a.role,
        type: a.type,
        label: a.spec.label,
        description: a.spec.description,
        cwd: a.spec.defaultCwd ?? null,
        alive: Boolean(a.child),
        spawns: a.spawnCount,
        sessionId: a.sessionId,
        busy: a.busy,
      })), project, short),
    }),

    instances: ({ project, short } = {}) => ({
      instances: viewRows(withInterrupted(listInstances()).map((r) => ({ ...r, spec: r.project ? (projects.specOf(r.project, r.shortId)?.role ?? null) : null })), project, short),
      types: Object.keys(AGENTS),
    }),

    'instance.create': ({ id, type, cwd, dir, role, model, effort, template, provider, project }) => {
      if (!project) throw new Error('a project is required: executors belong to a project (project.addInstance)');
      const normalizedProvider =
        typeof provider === 'string' && provider.trim()
          ? { id: provider.trim(), model: model ?? '' }
          : provider && typeof provider === 'object'
            ? provider
            : undefined;
      const r = projects.addInstance(project, {
        id,
        type,
        dir: dir ?? cwd ?? '.',
        role,
        model: normalizedProvider ? undefined : model,
        effort,
        template,
        provider: normalizedProvider,
      });
      wireAgent(pool.get(r.key));
      return {
        id: r.id,
        type: r.type,
        cwd: r.cwd,
        key: r.key,
        role: r.role,
        model: r.model ?? null,
        effort: r.effort ?? null,
        template: r.template ?? null,
        provider: r.provider ?? null,
      };
    },

    transcript: ({ agent, sessionId, afterSeq, limit, tail }) => {
      const a = getAgent(agent);
      const sid = sessionId || a.sessionId;
      if (!sid) throw new Error(`${a.name} has no active session; pass sessionId`);
      return readTranscript(a.name, sid, { afterSeq, limit, tail });
    },

    status: ({ agent }) => getAgent(agent).status(),

    // Not in line behind the running task: listing only reads, and a person (or the dispatcher) must be able to see
    // the conversations while one is working. While it works the CLI is asked with a short deadline and the rest comes from what agentd knows.
    sessions: async ({ agent }) => getAgent(agent).listSessions(),

    start: async ({ agent }) => {
      const a = getAgent(agent);
      await a.serialized(() => a.ensureReady());
      return a.status();
    },

    'instance.probe': async ({ agent, timeoutMs = 45_000 }) => {
      const a = getAgent(agent);
      if (a.inUse) throw new Error(`${a.name} is busy; wait for it to finish before probing`);
      const prevSession = a.sessionId ?? a.preferSession ?? null;
      const savedOnSession = a.onSession;
      a.onSession = null;
      const t0 = Date.now();
      let probeSid = null;
      try {
        probeSid = await a.newSession();
        const res = await a.startPrompt('【连通性预检】请勿调用任何工具、请勿读写任何文件，直接仅回复 OK 两个字母即可。', { timeoutMs }).done;
        return {
          ok: true,
          agent: a.name,
          type: a.type,
          ms: Date.now() - t0,
          model: res.metrics?.modelName ?? res.metrics?.model ?? a.currentModel(),
          reply: String(res.text ?? '').trim().slice(0, 80),
        };
      } catch (err) {
        return {
          ok: false,
          agent: a.name,
          type: a.type,
          ms: Date.now() - t0,
          model: a.currentModel(),
          error: err?.message ?? String(err),
        };
      } finally {
        a.onSession = savedOnSession;
        if (prevSession && prevSession !== probeSid) {
          await a.useSession(prevSession).catch(() => {});
        } else if (!prevSession) {
          a.sessionId = null;
          a.preferSession = null;
        }
        if (probeSid && probeSid !== a.sessionId) {
          try {
            a.deleteSession(probeSid);
          } catch {
          }
        }
      }
    },

    use: async ({ agent, sessionId, cwd }) => {
      const a = getAgent(agent);
      if (!inUse(a)) return a.useSession(sessionId, cwd);
      a.useSession(sessionId, cwd).catch((err) => process.stderr.write(`[${a.name}] queued switch to ${sessionId} failed: ${err.message}
`));
      return { agent: a.name, sessionId, queued: true };
    },

    new: async ({ agent, cwd, label }) => {
      const a = getAgent(agent);
      const make = async () => {
        const sessionId = await a.newSession(cwd);
        if (label) a.renameSession(sessionId, label);
        resetSessionHealth(a.name);
        return sessionId;
      };
      if (!inUse(a)) return { agent: a.name, sessionId: await make(), cwd: a.cwd, label: label ?? null };
      make().catch((err) => process.stderr.write(`[${a.name}] queued new conversation failed: ${err.message}
`));
      return { agent: a.name, queued: true, label: label ?? null };
    },

    deleteSession: ({ agent, sessionId }) => getAgent(agent).deleteSession(sessionId),

    rename: ({ agent, sessionId, label }) => getAgent(agent).renameSession(sessionId, label),

    models: async ({ agent, sessionId }) => getAgent(agent).describeModels(sessionId),

    setModel: async ({ agent, value, configId, sessionId }) => {
      const a = getAgent(agent);
      return a.setConfigOption(configId || 'model', value, sessionId);
    },

    tail: ({ agent, jobId }) => getAgent(agent).tail(jobId),

    wait: ({ agent, jobId }) => getAgent(agent).tail(jobId),

    cancel: ({ agent, jobId }) => getAgent(agent).cancel(jobId),

    queue: ({ agent }) => {
      const a = getAgent(agent);
      return { agent, running: a.run ? { jobId: a.run.jobId } : null, waiting: a.waitingJobs() };
    },

    'queue.clear': ({ agent }) => getAgent(agent).clearQueue(),

    promote: ({ agent, jobId }) => getAgent(agent).promote(jobId),

    'agent.recover': ({ agent }) => {
      const r = getAgent(agent).recover();
      publish(allocEvent('agent.recovered', { agent }));
      return r;
    },
  };
}
