/**
 * Instances. One is a resident process of a CLI type, pinned to one directory. Every instance belongs to a project
 * (core/projects/manager.mjs creates them, keeps the list and puts them in the pool); nothing exists outside a project, and
 * nothing is created on its own when the daemon starts.
 */

import { AcpClient } from './acp/index.mjs';
import { canCompact, contextOf } from './compaction.mjs';
import { instanceIdOf, projectPath } from '../base/index.mjs';
import { AGENTS } from './config.mjs';
import { pool } from './registry.mjs';
import { saved, savedAll } from './store.mjs';

export function buildInstance({ id, type, cwd, project = null, shortId = id, role = null, model = null, effort = null, sessionId = null, onSession = null, compactAt = null, systemPrompt = null, mcpServers = [], provider = null }) {
  const base = AGENTS[type];
  if (!base) throw new Error(`unknown type "${type}"; available: ${Object.keys(AGENTS).join(', ')}`);
  if (!cwd || typeof cwd !== 'string') throw new Error('an instance needs a directory (cwd)');
  const spec = {
    ...base,
    type,
    model,
    effort,
    sessionId,
    onSession,
    compactAt,
    systemPrompt,
    // MCP servers handed to the CLI whenever a session starts or resumes (see pool/mcp.mjs). A list, or a function giving it.
    mcpServers,
    // { id, model } of a provider kept on this device (pool/providers.mjs), or a function giving it
    provider,
    project,
    shortId,
    role,
    label: `${base.label} (${shortId})`,
    defaultCwd: cwd,
    // What the driver needs fixed for this instance (pi: its own session folder). The rest of the environment is worked out at each start.
    env: base.driver.instanceEnv?.({ id, sessionsDir: projectPath(id, 'pi-sessions', instanceIdOf(id)) }) ?? {},
  };
  return new AcpClient(id, spec);
}

/** One row per instance, for dashboards and the `instances` op. */
export function listInstances() {
  return [...pool.values()].map((a) => ({
    id: a.name,
    project: a.project,
    shortId: a.shortId,
    role: a.role,
    preferModel: a.preferModel,
    preferEffort: a.preferEffort,
    preferSession: a.preferSession,
    lastActive: a.lastActive,
    type: a.type,
    label: a.spec.label,
    cwd: a.spec.defaultCwd ?? null,
    alive: Boolean(a.child),
    busy: a.busy,
    /** What the running task is doing now, so a page or controller opened mid-run can tell progress from a silent stall at once. */
    activity: a.run
      ? (() => {
          const now = Date.now();
          const oldestOpen = a.openTools.size ? (a.run.toolTrace ?? []).find((t) => !t.endedAt) : null;
          return {
            jobId: a.run.jobId,
            startedAt: a.run.startedAt,
            elapsedMs: now - a.run.startedAt,
            idleMs: Math.max(0, now - (a.run.lastSignalAt ?? a.run.startedAt)),
            phase: a.openTools.size ? 'tool' : (a.tracker.lastKind ?? 'starting'),
            tool: a.run.lastTool ?? null,
            lastToolInput: a.run.lastToolInput ?? null,
            toolCalls: a.run.toolCalls ?? 0,
            openTools: a.openTools.size,
            openToolMs: oldestOpen?.startedAt ? Math.max(0, now - oldestOpen.startedAt) : a.quietMs,
            openToolSummary: oldestOpen
              ? `${oldestOpen.title || oldestOpen.kind || oldestOpen.id}${oldestOpen.input ? `: ${String(oldestOpen.input).slice(0, 80)}` : ''}`
              : null,
            quietSince: a.openTools.size ? now - a.quietMs : null,
            thinking: a.run.thoughtChars,
            chars: a.run.text.length,
          };
        })()
      : null,
    /** Prompts waiting behind the one that runs, so a page opened mid-run can tell which task is queued. */
    waiting: a.waitingJobs().length,
    /** The same prompts one by one, so each can be cancelled: [{ jobId, text, at }]. */
    waitingJobs: a.waitingJobs(),
    unstable: a.unstable,
    lastError: a.child ? null : (a.lastError ?? null),
    context: contextOf(a),
    compactAt: a.compactAt,
    canCompact: canCompact(a.type),
    compactions: saved(a.name, a.sessionId ?? a.preferSession)?.compactions ?? 0,
    sessionId: a.sessionId,
    /** The name given to the conversation it is in now (a block, when the dispatcher opened it for one). */
    provider: typeof a.spec.provider === 'function' ? a.spec.provider() : (a.spec.provider ?? null),
    // also while the process is not running: the conversation it will be in when it starts again
    sessionLabel: a.sessionId || a.preferSession ? (saved(a.name, a.sessionId ?? a.preferSession)?.label ?? null) : null,
    /** Every conversation that has a name, newest first, read from agentd's own records (no CLI is started for it): the dispatcher's roster lists them. */
    sessionNames: Object.entries(savedAll(a.name))
      .filter(([, m]) => m.label && !m.hidden)
      .sort(([, x], [, y]) => String(y.updatedAt ?? '').localeCompare(String(x.updatedAt ?? '')))
      .slice(0, 40)
      .map(([id, m]) => ({ label: m.label, active: id === a.sessionId })),
    model: a.currentModel(),
  }));
}
