import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIG, atomicWriteJson, projectDir, projectIdOf, projectIdsOnDisk } from '../base/index.mjs';

const log = (...a) => process.stderr.write(`[tasks] ${a.join(' ')}\n`);

const fileOf = (project) => join(projectDir(project), 'tasks.json');
const RESEND_WINDOW_MS = 30 * 60_000;
const KEEP_TASKS = 300;
const FAILED = new Set(['failed', 'timeout', 'interrupted']);

export const maxAttempts = () => Number(CONFIG?.limits?.maxAttempts) || 3;

let tasks = {};
const byJob = new Map();
let loaded = false;

export function initTasks() {
  tasks = {};
  byJob.clear();
  for (const project of projectIdsOnDisk()) {
    try {
      const mine = JSON.parse(readFileSync(fileOf(project), 'utf8')) ?? {};
      for (const t of Object.values(mine)) {
        tasks[t.id] = t;
        for (const a of t.attempts) byJob.set(a.jobId, t.id);
      }
    } catch {
    }
  }
  loaded = true;
}

function ensureLoaded() {
  if (!loaded) initTasks();
}

function save(project) {
  const ids = Object.keys(tasks).filter((id) => projectIdOf(tasks[id].agent) === project);
  if (ids.length > KEEP_TASKS) {
    ids.sort((x, y) => tasks[x].createdAt - tasks[y].createdAt);
    for (const id of ids.splice(0, ids.length - KEEP_TASKS)) {
      for (const a of tasks[id].attempts) byJob.delete(a.jobId);
      delete tasks[id];
    }
  }
  try {
    atomicWriteJson(fileOf(project), Object.fromEntries(ids.map((id) => [id, tasks[id]])));
  } catch (err) {
    log('could not save tasks:', err.message);
  }
}

export function forgetProject(project) {
  ensureLoaded();
  for (const id of Object.keys(tasks)) {
    if (projectIdOf(tasks[id].agent) !== project) continue;
    for (const a of tasks[id].attempts) byJob.delete(a.jobId);
    delete tasks[id];
  }
}

export const hashOf = (prompt) => createHash('sha1').update(String(prompt ?? '').split(/\s+/).join(' ').trim()).digest('hex');
const failedCount = (t) => t.attempts.filter((a) => FAILED.has(a.outcome)).length;
const lastOf = (t) => t.attempts.at(-1);

export function planRun({ agent, prompt, retryOf = null, counted = true }) {
  ensureLoaded();
  const hash = hashOf(prompt);
  const limit = maxAttempts();
  let task = null;

  if (retryOf) {
    const id = byJob.get(retryOf) ?? (tasks[retryOf] ? retryOf : null);
    if (id && !tasks[id].closed) task = tasks[id];
  }
  if (!task) {
    const now = Date.now();
    task =
      Object.values(tasks)
        .filter((t) => !t.closed && t.agent === agent && t.hash === hash && FAILED.has(lastOf(t)?.outcome) && now - lastOf(t).at < RESEND_WINDOW_MS)
        .sort((a, b) => lastOf(b).at - lastOf(a).at)[0] ?? null;
  }

  if (task && !counted) {
    task.closed = true;
    save(projectIdOf(task.agent));
    task = null;
  }

  if (task) {
    if (failedCount(task) >= limit) {
      const ids = task.attempts.map((a) => a.jobId).join(', ');
      const err = new Error(
        `This task has already failed ${failedCount(task)} times (${ids}), so it is not sent again. ` +
          'Do not retry it. Tell the user what happened and let them decide.',
      );
      err.kind = 'retry-limit';
      throw err;
    }
    return { taskId: task.id, attempt: task.attempts.length + 1, retryOf: lastOf(task)?.jobId ?? null, maxAttempts: limit, hash, agent, isNew: false };
  }
  return { taskId: `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, attempt: 1, retryOf: null, maxAttempts: limit, hash, agent, isNew: true };
}

export function recordRun(plan, jobId) {
  ensureLoaded();
  const task = (tasks[plan.taskId] ??= { id: plan.taskId, agent: plan.agent, hash: plan.hash, closed: false, createdAt: Date.now(), attempts: [] });
  task.attempts.push({ jobId, agent: plan.agent, outcome: null, at: Date.now() });
  byJob.set(jobId, plan.taskId);
  save(projectIdOf(plan.agent));
}

export function endRun(jobId, outcome) {
  ensureLoaded();
  const task = tasks[byJob.get(jobId)];
  const attempt = task?.attempts.find((a) => a.jobId === jobId);
  if (!attempt) return;
  attempt.outcome = outcome;
  attempt.at = Date.now();
  if (!FAILED.has(outcome) && outcome !== 'unstable') task.closed = true;
  save(projectIdOf(task.agent));
}

export const taskOf = (jobId) => {
  ensureLoaded();
  return tasks[byJob.get(jobId)] ?? null;
};
