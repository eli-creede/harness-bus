import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteJson, projectDir, projectIdsOnDisk } from '../base/index.mjs';

const log = (...a) => process.stderr.write(`[reports] ${a.join(' ')}\n`);
const fileOf = (project) => join(projectDir(project), 'reports.json');
const store = new Map();

function load(project) {
  let list = [];
  try {
    list = JSON.parse(readFileSync(fileOf(project), 'utf8'))?.pending ?? [];
  } catch {
  }
  store.set(project, list);
  return list;
}

function save(project) {
  try {
    atomicWriteJson(fileOf(project), { schema: 1, pending: pendingReportsOf(project) });
  } catch (err) {
    log('could not save the pending reports:', err.message);
  }
}

export function pendingReportsOf(project) {
  return store.has(project) ? store.get(project) : load(project);
}

export function reloadPendingReports() {
  store.clear();
}

export function addPendingReport(project, entry) {
  pendingReportsOf(project).push(entry);
  save(project);
}

export function updatePendingReport(project, jobId, patch) {
  const e = pendingReportsOf(project).find((x) => x.jobId === jobId);
  if (!e) return false;
  const next = typeof patch === 'function' ? patch(e) : patch;
  if (next === false) return false;
  if (next && typeof next === 'object') Object.assign(e, next);
  save(project);
  return true;
}

export function removePendingReports(project, jobIds) {
  const sent = jobIds instanceof Set ? jobIds : new Set(jobIds);
  store.set(
    project,
    pendingReportsOf(project).filter((e) => !sent.has(e.jobId)),
  );
  save(project);
}

export function projectsWithReadyReports() {
  return projectIdsOnDisk().filter((project) => pendingReportsOf(project).some((e) => e.state !== 'running'));
}

export function forgetReports(project) {
  store.delete(project);
}
