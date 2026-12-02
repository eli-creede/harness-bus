import { relative, resolve, sep } from 'node:path';
import { AGENTS, cleanMcpServers, describeMcpServers, driverOf } from '../env/index.mjs';
import { buildInstance, pool, unmarkEphemeral } from '../pool/index.mjs';
import { cleanInstanceProvider } from '../providers/index.mjs';
import { executorRulesFor, getTemplate, resolveExecutorBaseRules } from '../prompts/index.mjs';
import { ensureInside, resolveInside } from './paths.mjs';
import { checkId, cleanCompactAt, findProject, keyOf, resolveSpecMcp, saveProject } from './store.mjs';

function cleanEffort(v) {
  const s = String(v ?? '').trim();
  return s && s !== 'default' ? s.slice(0, 40) : null;
}

function cleanSpec(v) {
  if (!v) return null;
  if (typeof v !== 'object' || typeof v.role !== 'string') throw new Error('spec must be { role, keyId, keyFile, mcp }');
  const [mcp] = cleanMcpServers([v.mcp]);
  return { role: v.role, keyId: v.keyId ?? null, keyFile: v.keyFile ?? null, mcp };
}

function busyOf(agents) {
  return agents.filter((a) => a.inUse).map((a) => a.shortId);
}

export function registerInstance(project, inst) {
  const key = keyOf(project.id, inst.id);
  if (pool.has(key)) return pool.get(key);
  const agent = buildInstance({
    id: key,
    type: inst.type,
    cwd: resolve(project.root, inst.dir || '.'),
    project: project.id,
    shortId: inst.id,
    role: inst.role ?? null,
    model: inst.model ?? null,
    effort: inst.effort ?? null,
    sessionId: inst.sessionId ?? null,
    compactAt: inst.compactAt ?? null,
    mcpServers: () => [...(inst.mcpServers ?? []), ...(inst.spec?.mcp ? [resolveSpecMcp(inst.spec.mcp)] : [])],
    provider: () => inst.provider ?? null,
    systemPrompt: () =>
      executorRulesFor(
        inst.template,
        inst.spec?.role,
        resolveExecutorBaseRules({ presetId: project.preset, prompts: project.prompts }),
      ) || null,
    onSession: (sid) => {
      inst.sessionId = sid;
      saveProject(project);
    },
  });
  pool.set(key, agent);
  return agent;
}

export function instancesOf(id) {
  return [...pool.values()].filter((a) => a.project === id);
}

export function addInstance(projectId, spec, { persist = true } = {}) {
  const project = findProject(projectId);
  const tpl = spec.template ? getTemplate(spec.template) : null;
  if (spec.template && !tpl) throw new Error(`unknown template "${spec.template}"`);
  const id = spec.id;
  const type = spec.type || tpl?.type;
  const dir = spec.dir || tpl?.dir || '.';
  const role = spec.role || tpl?.role || null;
  const model = spec.model || tpl?.model || null;
  const effort = cleanEffort(spec.effort);
  const { sessionId = null, compactAt = null } = spec;
  const specRecord = cleanSpec(spec.spec);
  const mcpServers = cleanMcpServers(spec.mcpServers);
  checkId('instance', id);
  const provider = AGENTS[type] ? cleanInstanceProvider(spec.provider, type) : null;
  if (!AGENTS[type]) throw new Error(`unknown type "${type}"; available: ${Object.keys(AGENTS).join(', ')}`);
  if (project.instances.some((i) => i.id === id)) throw new Error(`instance "${id}" already exists in project "${projectId}"`);
  const abs = ensureInside(project.root, dir);

  const rel = relative(project.root, abs).replace(/\\/g, '/') || '.';
  const inst = {
    id,
    type,
    dir: rel,
    role: role ? String(role).slice(0, 500) : null,
    model: model ? String(model).slice(0, 200) : null,
    ...(effort ? { effort } : {}),
    sessionId: sessionId && sessionId !== 'new' ? String(sessionId).slice(0, 200) : null,
    compactAt: cleanCompactAt(compactAt),
    template: tpl?.id ?? null,
    ...(mcpServers.length ? { mcpServers } : {}),
    ...(provider ? { provider } : {}),
    ...(specRecord ? { spec: specRecord } : {}),
  };
  project.instances.push(inst);
  const agent = registerInstance(project, inst);
  if (persist) saveProject(project);
  return {
    key: agent.name,
    id,
    type,
    dir: rel,
    cwd: abs,
    role: inst.role,
    model: inst.model,
    effort: inst.effort ?? null,
    sessionId: inst.sessionId,
    compactAt: inst.compactAt,
    template: inst.template,
    mcp: describeMcpServers(inst.mcpServers),
    provider: inst.provider ?? null,
    spec: inst.spec?.role ?? null,
  };
}

export async function updateInstance(projectId, id, { type, role, model, effort, name, dir, compactAt, template, mcpServers, provider, spec }) {
  const project = findProject(projectId);
  const inst = project.instances.find((i) => i.id === id);
  if (!inst) throw new Error(`unknown instance "${id}" in project "${projectId}"`);
  let agent = pool.get(keyOf(projectId, id));
  const rename = name !== undefined && name !== id;
  const retype = type !== undefined && type !== inst.type;
  if (dir !== undefined) {
    const next = relative(project.root, resolve(project.root, dir || '.')).split(sep).join('/') || '.';
    if (next !== inst.dir) throw new Error("an executor's directory cannot be changed after it is created; create a new executor in that directory instead");
  }
  if (retype) {
    if (!AGENTS[type]) throw new Error(`unknown type "${type}"; available: ${Object.keys(AGENTS).join(', ')}`);
    if (agent.inUse) throw new Error(`instance "${id}" is running a prompt; cancel it first`);
    const targetProv = provider !== undefined ? provider : inst.provider;
    if (targetProv) cleanInstanceProvider(targetProv, type);
  }
  if (rename) {
    checkId('instance', name);
    if (project.instances.some((i) => i.id === name)) throw new Error(`instance "${name}" already exists in project "${projectId}"`);
    if (agent.inUse) throw new Error(`instance "${id}" is running a prompt; cancel it first`);
  }
  if (rename || retype) {
    await agent.shutdown({ clearQueue: true });
    pool.delete(agent.name);
    if (rename) {
      inst.id = name;
      id = inst.id;
    }
    if (retype) {
      inst.type = type;
      delete inst.sessionId;
      if (model === undefined) inst.model = null;
      if (effort === undefined) delete inst.effort;
    }
    agent = registerInstance(project, inst);
  }
  if (role !== undefined) {
    inst.role = role ? String(role).slice(0, 500) : null;
    agent.role = inst.role;
  }
  if (template !== undefined) {
    if (template && !getTemplate(template)) throw new Error(`unknown template "${template}"`);
    inst.template = template || null;
  }
  if (mcpServers !== undefined) {
    const clean = cleanMcpServers(mcpServers);
    if (clean.length) inst.mcpServers = clean;
    else delete inst.mcpServers;
  }
  if (spec !== undefined) {
    const next = cleanSpec(spec);
    if (agent.inUse) throw new Error(`instance "${id}" is running a prompt; cancel it first`);
    if (next) inst.spec = next;
    else delete inst.spec;
    if (agent.child) await agent.shutdown();
  }
  if (provider !== undefined) {
    const next = cleanInstanceProvider(provider, inst.type);
    if (agent.inUse) throw new Error(`instance "${id}" is running a prompt; cancel it first`);
    if (next) {
      inst.provider = next;
      if (model === undefined) {
        inst.model = null;
        agent.spec.model = null;
        await agent.chooseModel(null);
      }
    } else delete inst.provider;
    if (agent.child) await agent.shutdown();
  }
  if (compactAt !== undefined) {
    inst.compactAt = cleanCompactAt(compactAt);
    agent.compactAt = inst.compactAt;
  }
  if (model !== undefined) {
    inst.model = model ? String(model).slice(0, 200) : null;
    await agent.chooseModel(inst.model);
  }
  if (effort !== undefined) {
    const next = cleanEffort(effort);
    if (next) inst.effort = next;
    else delete inst.effort;
    await agent.chooseEffort(next);
  }
  saveProject(project);
  return {
    key: agent.name,
    id,
    type: inst.type,
    role: inst.role,
    model: inst.model,
    effort: inst.effort ?? null,
    dir: inst.dir,
    compactAt: inst.compactAt,
    template: inst.template ?? null,
    provider: inst.provider ?? null,
    spec: inst.spec?.role ?? null,
  };
}

export async function probeSessions(projectId, type, dir = '.') {
  const project = findProject(projectId);
  if (!AGENTS[type]) throw new Error(`unknown type "${type}"; available: ${Object.keys(AGENTS).join(', ')}`);
  const abs = resolveInside(project.root, dir);
  const taken0 = new Set(project.instances.map((i) => i.sessionId).filter(Boolean));
  const disk = driverOf(type)?.diskSessions?.(abs) ?? null;
  if (disk) return { sessions: disk.sessions.filter((x) => !taken0.has(x.sessionId)), remoteError: null };
  const tmp = buildInstance({ id: `probe-${type}-s`, type, cwd: abs, ephemeral: true });
  try {
    const r = await tmp.listSessions({ remote: true });
    const taken = new Set(project.instances.map((i) => i.sessionId).filter(Boolean));
    return {
      sessions: r.sessions.filter((s) => s.source === 'agent' && !taken.has(s.sessionId)),
      remoteError: r.remoteError,
    };
  } finally {
    await tmp.shutdown().catch(() => {});
    unmarkEphemeral(tmp.name);
  }
}

export async function stopInstances(projectId, { force = false } = {}) {
  findProject(projectId);
  const agents = instancesOf(projectId);
  const busy = busyOf(agents);
  if (busy.length && !force) throw new Error(`running: ${busy.join(', ')}`);
  const aliveBefore = agents.filter((a) => Boolean(a.child)).length;
  let cleared = 0;
  for (const a of agents) {
    cleared += a.clearQueue().cleared;
    if (a.busy) await Promise.resolve(a.cancel()).catch(() => {});
  }
  await Promise.all(agents.map((a) => a.shutdown({ clearQueue: true })));
  // Allow taskkill to release Windows directory handles before callers inspect or remove files.
  if (aliveBefore > 0 && process.platform === 'win32') {
    await new Promise((r) => setTimeout(r, 250));
  }
  return { project: projectId, stopped: aliveBefore, cleared, busy };
}

export async function removeInstance(projectId, id, { force = false } = {}) {
  const project = findProject(projectId);
  const agent = pool.get(keyOf(projectId, id));
  if (!agent || !project.instances.some((i) => i.id === id)) throw new Error(`unknown instance "${id}" in project "${projectId}"`);
  if (agent.inUse && !force) throw new Error(`instance "${id}" is running a prompt; cancel it first`);
  agent.clearQueue();
  if (agent.busy) await Promise.resolve(agent.cancel()).catch(() => {});
  await agent.shutdown({ clearQueue: true });
  pool.delete(agent.name);
  project.instances = project.instances.filter((i) => i.id !== id);
  saveProject(project);
  return { project: projectId, id, removed: true };
}

export async function sweepIdle(ms) {
  const now = Date.now();
  const stopped = [];
  for (const a of pool.values()) {
    if (!a.child || a.busy || now - a.lastActive < ms) continue;
    await a.shutdown();
    stopped.push(a.name);
  }
  return stopped;
}
