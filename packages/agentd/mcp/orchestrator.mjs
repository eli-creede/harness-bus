/**
 * High-level orchestration layer for the thick MCP hub (`agent_delegate` & `agent_fanout`):
 *   - Zero-ceremony workspace auto-discovery / auto-creation from any local directory (`cwd`)
 *   - Automatic global-provider & model matching across all 8 CLI drivers
 *   - Dynamic idle-seat reuse and concurrent sibling-seat provisioning
 *   - Clean-session or continuation execution with event-stream waiting
 */

import { createHash } from 'node:crypto';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { basename, isAbsolute, relative, resolve } from 'node:path';
import { fitReply } from '../core/records/index.mjs';

const SEP = '~';

const normPath = (p) => {
  try {
    return realpathSync(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  } catch {
    return resolve(String(p ?? '.')).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  }
};

const sanitizeSlug = (raw, fallback = 'work', maxLen = 18) => {
  const cleaned = String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLen);
  if (!cleaned) return fallback;
  return /^[a-z]/.test(cleaned) ? cleaned : `s-${cleaned}`.slice(0, maxLen);
};

// Serialize workspace/seat provisioning inside this MCP process so parallel tool calls in one turn never race.
let provisionTail = Promise.resolve();
function withProvisionLock(fn) {
  const next = provisionTail.then(fn, fn);
  provisionTail = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

/**
 * Resolve a directory on disk to `{ projectId, dir, absCwd, autoCreated }`.
 * Reuses an existing project whose root equals or contains `absCwd`; otherwise auto-creates a `ws-*` project.
 */
export async function ensureWorkspace(callDaemon, rawCwd, cliCfg = {}) {
  const fallbackCwd = cliCfg.defaultCwd || process.cwd();
  const targetRaw = rawCwd && String(rawCwd).trim() ? String(rawCwd).trim() : fallbackCwd;
  const absCwd = isAbsolute(targetRaw) ? resolve(targetRaw) : resolve(fallbackCwd, targetRaw);
  if (!existsSync(absCwd) || !statSync(absCwd).isDirectory()) {
    throw new Error(`workspace directory does not exist: ${absCwd}`);
  }

  return withProvisionLock(async () => {
    const { projects } = await callDaemon('projects');
    if (cliCfg.lockProject) {
      const locked = projects.find((p) => p.id === cliCfg.defaultProject);
      if (!locked) throw new Error(`locked project "${cliCfg.defaultProject}" does not exist`);
      const rel = relative(locked.root, absCwd);
      if (rel.startsWith('..') || isAbsolute(rel)) {
        throw new Error(`cwd "${absCwd}" is outside locked project "${locked.id}" (${locked.root})`);
      }
      return { projectId: locked.id, dir: rel ? rel.replace(/\\/g, '/') : '.', absCwd, autoCreated: false };
    }

    const normTarget = normPath(absCwd);
    // 1. Exact project root match
    const exact = projects.find((p) => normPath(p.root) === normTarget);
    if (exact) {
      return { projectId: exact.id, dir: '.', absCwd, autoCreated: false };
    }

    // 2. Subdirectory inside an existing project (pick deepest root)
    const parents = projects
      .filter((p) => {
        const nr = normPath(p.root);
        return normTarget.startsWith(`${nr}/`);
      })
      .sort((a, b) => normPath(b.root).length - normPath(a.root).length);
    if (parents.length > 0) {
      const best = parents[0];
      const rel = relative(best.root, absCwd).replace(/\\/g, '/') || '.';
      return { projectId: best.id, dir: rel, absCwd, autoCreated: false };
    }

    // 3. Auto-create a workspace project rooted at `absCwd`
    const base = sanitizeSlug(basename(absCwd), 'root', 18);
    const hash = createHash('sha1').update(normTarget).digest('hex').slice(0, 6);
    const projectId = `ws-${base}-${hash}`.slice(0, 31);
    const existingById = projects.find((p) => p.id === projectId);
    if (existingById) {
      return { projectId: existingById.id, dir: '.', absCwd, autoCreated: false };
    }
    await callDaemon('project.create', {
      id: projectId,
      name: `${basename(absCwd) || 'workspace'} (auto)`,
      root: absCwd,
      preset: 'multi-agent-arena',
    });
    return { projectId, dir: '.', absCwd, autoCreated: true };
  });
}

/**
 * Resolve `{ provider, model }` for a target `cli`. When `provider` is omitted and `model` matches a configured global
 * provider that supports `cli`, automatically bind that global provider so callers only need to name `cli` + `model`.
 */
export async function resolveLlmChoice(callDaemon, { cli, provider, model }) {
  const cleanProv = provider && String(provider).trim() ? String(provider).trim() : null;
  const cleanModel = model && String(model).trim() ? String(model).trim() : null;
  if (cleanProv) {
    return { provider: cleanProv, model: cleanModel };
  }
  if (!cleanModel) {
    return { provider: null, model: null };
  }
  const { providers } = await callDaemon('provider.list');
  const candidates = (providers ?? []).filter((p) => Array.isArray(p.types) && p.types.includes(cli));
  const exact = candidates.find((p) => (p.models ?? []).includes(cleanModel));
  if (exact) return { provider: exact.id, model: cleanModel };
  const ci = candidates.find((p) => (p.models ?? []).some((m) => String(m).toLowerCase() === cleanModel.toLowerCase()));
  if (ci) {
    const matchedModel = ci.models.find((m) => String(m).toLowerCase() === cleanModel.toLowerCase());
    return { provider: ci.id, model: matchedModel };
  }
  return { provider: null, model: cleanModel };
}

// Track seats reserved within the current tick before daemon marks `busy = true`
const reservedUntil = new Map();

function isReserved(key) {
  const exp = reservedUntil.get(key);
  if (!exp) return false;
  if (Date.now() > exp) {
    reservedUntil.delete(key);
    return false;
  }
  return true;
}

function reserveTemporarily(key, ms = 4000) {
  reservedUntil.set(key, Date.now() + ms);
}

/**
 * Find an idle compatible seat in `projectId` or create a new `auto-*` seat on demand.
 */
export async function ensureExecutorSeat(
  callDaemon,
  { projectId, absCwd, dir, cli, provider = null, model = null, effort = null, template = null, role = null },
) {
  return withProvisionLock(async () => {
    const { instances, types } = await callDaemon('instances', { project: projectId, short: true });
    if (!types.includes(cli)) {
      throw new Error(`unknown CLI "${cli}"; available: ${types.join(', ')}`);
    }
    const wantNormCwd = normPath(absCwd);
    const sameProvider = (inst) => {
      const curProv = inst.provider?.id ?? null;
      const curProvModel = inst.provider?.model ?? null;
      if (provider) return curProv === provider && (!model || curProvModel === model);
      return !curProv;
    };

    // 1. Prefer an idle seat in the exact same directory & CLI & compatible provider
    const idleSame = instances.find((inst) => {
      const fullKey = `${projectId}${SEP}${inst.id}`;
      if (inst.busy || (inst.waiting ?? 0) > 0 || inst.unstable || isReserved(fullKey)) return false;
      if (inst.type !== cli || normPath(inst.cwd ?? absCwd) !== wantNormCwd) return false;
      if (!inst.id.startsWith('auto-') && (provider || model || template || role)) {
        // Do not overwrite user-configured named seats when custom overrides were requested unless they already match
        return sameProvider(inst) && (!model || provider || inst.preferModel === model) && (!template || inst.template === template);
      }
      return true;
    });

    if (idleSame) {
      const fullKey = `${projectId}${SEP}${idleSame.id}`;
      const needsPatch =
        idleSame.id.startsWith('auto-') &&
        (!sameProvider(idleSame) ||
          (!provider && model && idleSame.preferModel !== model) ||
          (effort !== null && idleSame.preferEffort !== effort) ||
          (template && idleSame.template !== template) ||
          (role && idleSame.role !== role));

      if (needsPatch) {
        const providerPayload = provider ? { id: provider, model: model ?? '' } : null;
        await callDaemon('project.updateInstance', {
          project: projectId,
          id: idleSame.id,
          provider: providerPayload,
          ...(provider ? {} : { model: model ?? null }),
          ...(effort !== null ? { effort: effort || null } : {}),
          ...(template ? { template } : {}),
          ...(role ? { role } : {}),
        });
      }
      reserveTemporarily(fullKey);
      return { shortId: idleSame.id, agentKey: fullKey, created: false };
    }

    // 2. Create a new seat (`auto-<cli>[-<model>][-<n>]`)
    const modelTag = model ? `-${sanitizeSlug(model, 'm', 10)}` : '';
    const baseName = `auto-${sanitizeSlug(cli, 'cli', 8)}${modelTag}`.slice(0, 26);
    const taken = new Set(instances.map((i) => i.id));
    let candidate = baseName;
    let seq = 2;
    while (taken.has(candidate)) {
      candidate = `${baseName.slice(0, 24)}-${seq}`;
      seq += 1;
    }

    await callDaemon('instance.create', {
      project: projectId,
      id: candidate,
      type: cli,
      dir,
      role: role || undefined,
      template: template || undefined,
      provider: provider || undefined,
      model: model || undefined,
      effort: effort || undefined,
    });
    const fullKey = `${projectId}${SEP}${candidate}`;
    reserveTemporarily(fullKey);
    return { shortId: candidate, agentKey: fullKey, created: true };
  });
}

/**
 * Execute a high-level cross-CLI delegation (`agent_delegate`), handling workspace setup, seat selection, session mode,
 * depth/cycle metadata, and streaming completion wait.
 */
export async function executeDelegate(
  { getDaemon, callDaemon, cliCfg, findSession, parseDuration, formatMetrics },
  args,
) {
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
    // Explicit executor specified: reuse it directly (or resolves project~id)
    const rawAgent = String(args.agent).trim();
    if (rawAgent.includes(SEP)) {
      const [p, s] = rawAgent.split(SEP);
      if (cliCfg.lockProject && p !== cliCfg.defaultProject) {
        throw new Error(`agent "${rawAgent}" is outside locked project "${cliCfg.defaultProject}"`);
      }
      projectId = p;
      shortId = s;
      agentKey = rawAgent;
    } else {
      const ws = await ensureWorkspace(callDaemon, args.cwd, cliCfg);
      projectId = args.project ? String(args.project).trim() : ws.projectId;
      shortId = rawAgent;
      agentKey = `${projectId}${SEP}${shortId}`;
    }
    const status = await callDaemon('status', { agent: agentKey });
    cli = cli || status.type;
  } else {
    if (!cli) throw new Error('either "cli" (e.g. codex, claude, dsh, kimi, mcode, opencode, pi, agy) or "agent" is required');
    const ws = args.project
      ? { projectId: String(args.project).trim(), dir: args.dir || '.', absCwd: args.cwd ? resolve(args.cwd) : cliCfg.defaultCwd || process.cwd(), autoCreated: false }
      : await ensureWorkspace(callDaemon, args.cwd, cliCfg);
    projectId = ws.projectId;
    workspaceAutoCreated = ws.autoCreated;

    const llm = await resolveLlmChoice(callDaemon, { cli, provider: args.provider, model: args.model });
    resolvedProvider = llm.provider;
    resolvedModel = llm.model;

    const seat = await ensureExecutorSeat(callDaemon, {
      projectId,
      absCwd: ws.absCwd,
      dir: ws.dir,
      cli,
      provider: llm.provider,
      model: llm.model,
      effort: args.effort ?? null,
      template: args.template ?? null,
      role: args.role ?? null,
    });
    agentKey = seat.agentKey;
    shortId = seat.shortId;
    seatCreated = seat.created;
  }

  // Handle session selection:
  //   - 'new' (default): start a fresh session so independent delegations never contaminate each other
  //   - 'reuse': keep the executor's current/preferred session
  //   - '<sessionId or label>': attach to that specific stored session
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
    ...(cliCfg.callerAgent ? { callerAgent: cliCfg.callerAgent, maxDepth: cliCfg.maxDepth } : { maxDepth: cliCfg.maxDepth }),
    async: true,
    subscribe: wait,
  };

  if (!wait) {
    const started = await callDaemon('run', runPayload);
    reservedUntil.delete(agentKey);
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

  const c = await getDaemon();
  const started = await c.call('run', runPayload);
  reservedUntil.delete(agentKey);
  try {
    const deadline = Date.now() + 3 * 60 * 60_000;
    let result = null;
    while (!result) {
      try {
        const ev = await c.waitFor('job.done', (e) => e.jobId === started.jobId, 15_000);
        if (ev.error) {
          const err = new Error(`${ev.error}\n\n---\n${formatMetrics(ev.metrics)}\n[cli=${cli}, agent=${agentKey}, job=${started.jobId}]`);
          err.jobId = started.jobId;
          err.agentKey = agentKey;
          err.metrics = ev.metrics;
          throw err;
        }
        result = ev.result;
      } catch (err) {
        if (!/timed out waiting for job\.done/.test(err.message)) throw err;
        const snap = await c.call('tail', { agent: agentKey, jobId: started.jobId }).catch(() => null);
        if (snap && !snap.running) {
          if (snap.metrics?.error) {
            const failErr = new Error(`${snap.metrics.error}\n\n---\n${formatMetrics(snap.metrics)}\n[cli=${cli}, agent=${agentKey}, job=${started.jobId}]`);
            failErr.jobId = started.jobId;
            failErr.agentKey = agentKey;
            failErr.metrics = snap.metrics;
            throw failErr;
          }
          result = {
            text: snap.text ?? '',
            sessionId: snap.sessionId,
            stopReason: snap.metrics?.stopReason ?? 'end_turn',
            metrics: snap.metrics,
          };
        } else if (Date.now() > deadline) {
          throw new Error(`agent_delegate exceeded 3h ceiling [agent=${agentKey}, job=${started.jobId}]`);
        }
      }
    }
    const fitted = fitReply(started.jobId, result.text ?? '');
    return {
      async: false,
      jobId: started.jobId,
      cli,
      projectId,
      shortId,
      agentKey,
      sessionId: result.sessionId ?? null,
      text: fitted.text || '(no text output)',
      metrics: result.metrics,
      workspaceAutoCreated,
      seatCreated,
    };
  } finally {
    await c.call('unsubscribe', { jobId: started.jobId }).catch(() => {});
  }
}
