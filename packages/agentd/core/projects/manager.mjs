import { rmSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { projectDir } from '../base/index.mjs';
import { describeMcpServers } from '../env/index.mjs';
import { forgetProject as forgetSessions, listInstances, pool } from '../pool/index.mjs';
import { cleanInstanceProvider } from '../providers/index.mjs';
import { DEFAULT_PRESET_ID, cleanProjectPrompts, hasPreset, resolveDispatcherRules, viewProjectPrompts } from '../prompts/index.mjs';
import { forgetProject as forgetRecords } from '../records/index.mjs';
import { addInstance, instancesOf, registerInstance, stopInstances } from './instances.mjs';
import { isDir, scanProjectDirs } from './paths.mjs';
import {
  allProjects,
  checkId,
  cleanCompactAt,
  findProject,
  loadProjectsFromDisk,
  pushProject,
  removeProjectRecord,
  saveProject,
} from './store.mjs';

let initialized = false;

export function initProjects() {
  if (initialized) return allProjects();
  initialized = true;
  for (const p of loadProjectsFromDisk()) {
    for (const inst of p.instances) registerInstance(p, inst);
  }
  return allProjects();
}

export function listDirs(projectId) {
  return scanProjectDirs(findProject(projectId).root);
}

export function listProjects() {
  return allProjects().map((p) => {
    const rows = listInstances().filter((r) => r.project === p.id);
    return {
      id: p.id,
      name: p.name,
      root: p.root,
      preset: p.preset || DEFAULT_PRESET_ID,
      prompts: viewProjectPrompts(p.prompts),
      createdAt: p.createdAt,
      instances: rows.map((r) => ({
        ...r,
        id: r.shortId,
        key: r.id,
        dir: p.instances.find((i) => i.id === r.shortId)?.dir ?? '.',
        template: p.instances.find((i) => i.id === r.shortId)?.template ?? null,
        mcp: describeMcpServers(p.instances.find((i) => i.id === r.shortId)?.mcpServers),
        spec: p.instances.find((i) => i.id === r.shortId)?.spec?.role ?? null,
      })),
      alive: rows.filter((r) => r.alive).length,
      busy: rows.filter((r) => r.busy).length,
    };
  });
}

export function createProject({ id, name, root, preset, prompts, instances = [] }) {
  checkId('project', id);
  if (allProjects().some((p) => p.id === id)) throw new Error(`project "${id}" already exists`);
  if (!root || typeof root !== 'string' || !isAbsolute(root)) throw new Error('root must be an absolute path');
  if (!isDir(root)) throw new Error(`root does not exist: ${root}`);
  const presetId = preset ? String(preset).trim() : DEFAULT_PRESET_ID;
  if (!hasPreset(presetId)) throw new Error(`unknown preset "${presetId}"`);
  const cleanedPrompts = cleanProjectPrompts(prompts);

  const project = {
    id,
    name: String(name || id),
    root: resolve(root),
    ...(presetId !== DEFAULT_PRESET_ID ? { preset: presetId } : {}),
    ...(cleanedPrompts ? { prompts: cleanedPrompts } : {}),
    createdAt: new Date().toISOString(),
    instances: [],
  };
  pushProject(project);
  try {
    for (const inst of instances) addInstance(id, inst, { persist: false });
    saveProject(project);
  } catch (err) {
    // Roll back partially created project state atomically.
    for (const a of instancesOf(id)) pool.delete(a.name);
    removeProjectRecord(id);
    rmSync(projectDir(id), { recursive: true, force: true });
    throw err;
  }
  return listProjects().find((p) => p.id === id);
}

export function templateUsers(templateId) {
  return allProjects().flatMap((p) => p.instances.filter((i) => i.template === templateId).map((i) => ({ project: p.id, id: i.id })));
}

export function presetUsers(presetId) {
  return allProjects()
    .filter((p) => (p.preset || DEFAULT_PRESET_ID) === presetId)
    .map((p) => ({ id: p.id, name: p.name }));
}

export function projectPreset(projectId) {
  return findProject(projectId).preset || DEFAULT_PRESET_ID;
}

export function projectPrompts(projectId) {
  return viewProjectPrompts(findProject(projectId).prompts);
}

export function projectDispatcherRules(projectId) {
  const p = findProject(projectId);
  return resolveDispatcherRules({ presetId: p.preset, prompts: p.prompts });
}

export function setProjectPrompts(projectId, { preset, prompts }) {
  const project = findProject(projectId);
  if (preset !== undefined) {
    const next = String(preset ?? '').trim() || DEFAULT_PRESET_ID;
    if (!hasPreset(next)) throw new Error(`unknown preset "${next}"`);
    if (next === DEFAULT_PRESET_ID) delete project.preset;
    else project.preset = next;
  }
  if (prompts !== undefined) {
    const next = cleanProjectPrompts(prompts);
    if (next) project.prompts = next;
    else delete project.prompts;
  }
  saveProject(project);
  return { preset: project.preset || DEFAULT_PRESET_ID, prompts: viewProjectPrompts(project.prompts) };
}

export function dispatcherCompactAt(projectId) {
  return findProject(projectId).dispatcherCompactAt ?? null;
}

export function dispatcherProvider(projectId) {
  return findProject(projectId).dispatcherProvider ?? null;
}

export function dispatcherProviders() {
  return allProjects()
    .filter((p) => p.dispatcherProvider)
    .map((p) => ({ project: p.id, provider: p.dispatcherProvider }));
}

export const checkDispatcherProvider = (value) => cleanInstanceProvider(value, 'pi');

export function setDispatcherProvider(projectId, value) {
  const project = findProject(projectId);
  const next = checkDispatcherProvider(value);
  if (next) project.dispatcherProvider = next;
  else delete project.dispatcherProvider;
  saveProject(project);
  return next;
}

export function setDispatcherCompactAt(projectId, value) {
  const project = findProject(projectId);
  project.dispatcherCompactAt = cleanCompactAt(value);
  saveProject(project);
  return project.dispatcherCompactAt;
}

export async function removeProject(projectId, { force = false } = {}) {
  findProject(projectId);
  await stopInstances(projectId, { force });
  for (const a of instancesOf(projectId)) pool.delete(a.name);
  removeProjectRecord(projectId);
  forgetRecords(projectId);
  forgetSessions(projectId);
  rmSync(projectDir(projectId), { recursive: true, force: true });
  return { id: projectId, removed: true };
}
