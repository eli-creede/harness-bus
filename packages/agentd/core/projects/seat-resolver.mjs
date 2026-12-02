import { createHash } from 'node:crypto';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { basename, relative, resolve } from 'node:path';
import { AGENTS } from '../env/index.mjs';
import { listInstances } from '../pool/index.mjs';
import { listProviders } from '../providers/index.mjs';
import { addInstance, updateInstance } from './instances.mjs';
import { createProject, listProjects } from './manager.mjs';
import { resolveInside } from './paths.mjs';
import { SEP, findProject, hasProject, projectRoot } from './store.mjs';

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

// Daemon-wide serialization lock so concurrent multi-client delegations never race on seats or workspaces.
let provisionTail = Promise.resolve();
function withProvisionLock(fn) {
  const next = provisionTail.then(fn, fn);
  provisionTail = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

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

function reserveSeat(key, ms = 60_000) {
  reservedUntil.set(key, Date.now() + ms);
}

export function clearSeatReservation(key) {
  if (key) reservedUntil.delete(key);
}

export function resolveLlmChoice({ cli, provider = null, model = null }) {
  const cleanProv = provider && String(provider).trim() ? String(provider).trim() : null;
  const cleanModel = model && String(model).trim() ? String(model).trim() : null;
  if (cleanProv) return { provider: cleanProv, model: cleanModel };
  if (!cleanModel) return { provider: null, model: null };

  const candidates = listProviders().filter((p) => Array.isArray(p.types) && p.types.includes(cli));
  const exact = candidates.find((p) => (p.models ?? []).includes(cleanModel));
  if (exact) return { provider: exact.id, model: cleanModel };
  const lower = cleanModel.toLowerCase();
  const ci = candidates.find((p) => (p.models ?? []).some((m) => String(m).toLowerCase() === lower));
  if (ci) {
    const matchedModel = ci.models.find((m) => String(m).toLowerCase() === lower);
    return { provider: ci.id, model: matchedModel };
  }
  return { provider: null, model: cleanModel };
}

function resolveWorkspaceUnlocked({ cwd, project = null, dir = null, lockedProject = null }) {
  const explicitProject = project && String(project).trim() ? String(project).trim() : null;
  const locked = lockedProject && String(lockedProject).trim() ? String(lockedProject).trim() : null;

  if (locked && explicitProject && explicitProject !== locked) {
    throw new Error(`workspace is locked to project "${locked}"`);
  }

  if (explicitProject) {
    if (!hasProject(explicitProject)) throw new Error(`unknown project "${explicitProject}"`);
    const root = projectRoot(explicitProject);
    const absCwd = resolveInside(root, dir || '.');
    const rel = relative(root, absCwd).replace(/\\/g, '/') || '.';
    return { projectId: explicitProject, dir: rel, absCwd, autoCreated: false };
  }

  const rawCwd = cwd && String(cwd).trim() ? String(cwd).trim() : null;
  if (!rawCwd) throw new Error('cwd is required to resolve workspace');
  const absCwd = resolve(rawCwd);
  if (!existsSync(absCwd) || !statSync(absCwd).isDirectory()) {
    throw new Error(`workspace directory does not exist: ${absCwd}`);
  }

  if (locked) {
    if (!hasProject(locked)) throw new Error(`locked project "${locked}" does not exist`);
    const root = projectRoot(locked);
    const checked = resolveInside(root, absCwd);
    const rel = relative(root, checked).replace(/\\/g, '/') || '.';
    return { projectId: locked, dir: rel, absCwd: checked, autoCreated: false };
  }

  const all = listProjects();
  const normTarget = normPath(absCwd);

  const exact = all.find((p) => normPath(p.root) === normTarget);
  if (exact) return { projectId: exact.id, dir: '.', absCwd, autoCreated: false };

  const parents = all
    .filter((p) => normTarget.startsWith(`${normPath(p.root)}/`))
    .sort((a, b) => normPath(b.root).length - normPath(a.root).length);
  if (parents.length > 0) {
    const best = parents[0];
    const rel = relative(best.root, absCwd).replace(/\\/g, '/') || '.';
    return { projectId: best.id, dir: rel, absCwd, autoCreated: false };
  }

  const base = sanitizeSlug(basename(absCwd), 'root', 18);
  const hash = createHash('sha1').update(normTarget).digest('hex').slice(0, 6);
  const projectId = `ws-${base}-${hash}`.slice(0, 31);
  const existingById = all.find((p) => p.id === projectId);
  if (existingById) return { projectId: existingById.id, dir: '.', absCwd, autoCreated: false };

  createProject({
    id: projectId,
    name: `${basename(absCwd) || 'workspace'} (auto)`,
    root: absCwd,
    preset: 'multi-agent-arena',
  });
  return { projectId, dir: '.', absCwd, autoCreated: true };
}

export async function resolveWorkspace(opts) {
  return withProvisionLock(() => resolveWorkspaceUnlocked(opts));
}

export async function provisionSeat({
  cli: rawCli,
  cwd = null,
  project = null,
  dir = null,
  lockedProject = null,
  provider = null,
  model = null,
  effort = null,
  template = null,
  role = null,
}) {
  const cli = rawCli ? String(rawCli).trim().toLowerCase() : '';
  if (!cli) throw new Error('cli is required');
  if (!AGENTS[cli]) {
    throw new Error(`unknown CLI "${cli}"; available: ${Object.keys(AGENTS).join(', ')}`);
  }

  return withProvisionLock(async () => {
    const ws = resolveWorkspaceUnlocked({ cwd, project, dir, lockedProject });
    const llm = resolveLlmChoice({ cli, provider, model });
    const savedById = new Map(findProject(ws.projectId).instances.map((i) => [i.id, i]));
    const instances = listInstances()
      .filter((r) => r.project === ws.projectId)
      .map((r) => {
        const cfg = savedById.get(r.shortId);
        return { ...r, template: cfg?.template ?? null, savedRole: cfg?.role ?? null };
      });
    const wantNormCwd = normPath(ws.absCwd);
    const wantEffort = effort && String(effort).trim() && effort !== 'default' ? String(effort).trim() : null;
    const wantTemplate = template && String(template).trim() ? String(template).trim() : null;
    const wantRole = role && String(role).trim() ? String(role).trim() : null;

    const sameProvider = (inst) => {
      const curProv = inst.provider?.id ?? null;
      const curProvModel = inst.provider?.model ?? null;
      if (llm.provider) return curProv === llm.provider && (!llm.model || curProvModel === llm.model);
      return !curProv;
    };

    const idleSame = instances.find((inst) => {
      const fullKey = `${ws.projectId}${SEP}${inst.shortId}`;
      if (inst.busy || (inst.waiting ?? 0) > 0 || inst.unstable || isReserved(fullKey)) return false;
      if (inst.type !== cli || normPath(inst.cwd ?? ws.absCwd) !== wantNormCwd) return false;
      if (!inst.shortId.startsWith('auto-') && (llm.provider || llm.model || wantEffort || wantTemplate || wantRole)) {
        return (
          sameProvider(inst) &&
          (!llm.model || llm.provider || inst.preferModel === llm.model) &&
          (!wantEffort || inst.preferEffort === wantEffort) &&
          (!wantTemplate || inst.template === wantTemplate) &&
          (!wantRole || inst.savedRole === wantRole)
        );
      }
      return true;
    });

    if (idleSame) {
      const fullKey = `${ws.projectId}${SEP}${idleSame.shortId}`;
      const wantModel = llm.provider ? null : (llm.model ?? null);
      const needsPatch =
        idleSame.shortId.startsWith('auto-') &&
        (!sameProvider(idleSame) ||
          (idleSame.preferModel ?? null) !== wantModel ||
          (idleSame.preferEffort ?? null) !== wantEffort ||
          (idleSame.template ?? null) !== wantTemplate ||
          (idleSame.savedRole ?? null) !== wantRole);

      if (needsPatch) {
        const providerPayload = llm.provider ? { id: llm.provider, model: llm.model ?? '' } : null;
        await updateInstance(ws.projectId, idleSame.shortId, {
          provider: providerPayload,
          ...(llm.provider ? {} : { model: wantModel }),
          effort: wantEffort,
          template: wantTemplate,
          role: wantRole,
        });
      }
      reserveSeat(fullKey);
      return {
        projectId: ws.projectId,
        dir: ws.dir,
        absCwd: ws.absCwd,
        workspaceAutoCreated: ws.autoCreated,
        cli,
        provider: llm.provider,
        model: llm.model,
        shortId: idleSame.shortId,
        agentKey: fullKey,
        seatCreated: false,
        seatUpdated: needsPatch,
      };
    }

    const modelTag = llm.model ? `-${sanitizeSlug(llm.model, 'm', 10)}` : '';
    const baseName = `auto-${sanitizeSlug(cli, 'cli', 8)}${modelTag}`.slice(0, 26);
    const taken = new Set(instances.map((i) => i.shortId));
    let candidate = baseName;
    let seq = 2;
    while (taken.has(candidate)) {
      candidate = `${baseName.slice(0, 24)}-${seq}`;
      seq += 1;
    }

    const providerPayload = llm.provider ? { id: llm.provider, model: llm.model ?? '' } : undefined;
    addInstance(ws.projectId, {
      id: candidate,
      type: cli,
      dir: ws.dir,
      role: role || undefined,
      template: template || undefined,
      provider: providerPayload,
      model: providerPayload ? undefined : llm.model || undefined,
      effort: effort || undefined,
    });
    const fullKey = `${ws.projectId}${SEP}${candidate}`;
    reserveSeat(fullKey);
    return {
      projectId: ws.projectId,
      dir: ws.dir,
      absCwd: ws.absCwd,
      workspaceAutoCreated: ws.autoCreated,
      cli,
      provider: llm.provider,
      model: llm.model,
      shortId: candidate,
      agentKey: fullKey,
      seatCreated: true,
      seatUpdated: false,
    };
  });
}
