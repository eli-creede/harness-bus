import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteJson, projectDir, projectIdsOnDisk } from '../core/base/index.mjs';
import { fitReply } from '../core/records/index.mjs';
import * as specs from '../core/specs/index.mjs';

const log = (...a) => process.stderr.write(`[reports] ${a.join(' ')}\n`);

export const REPORT_TAG = '【执行者回报】';
const GATHER_MS = 1500;

const fileOf = (project) => join(projectDir(project), 'reports.json');

const store = new Map();

function entriesOf(project) {
  if (!store.has(project)) {
    let list = [];
    try {
      list = JSON.parse(readFileSync(fileOf(project), 'utf8'))?.pending ?? [];
    } catch {
    }
    store.set(project, list);
  }
  return store.get(project);
}

function save(project) {
  try {
    atomicWriteJson(fileOf(project), { schema: 1, pending: entriesOf(project) });
  } catch (err) {
    log('could not save the pending reports:', err.message);
  }
}

let dispatcherOf = null;
export const wireReports = (fn) => {
  dispatcherOf = fn;
};

export function expectReport({ project, jobId, agent, prompt, taskId = null, attempt = null, maxAttempts = null }) {
  entriesOf(project).push({
    jobId,
    agent,
    prompt: typeof prompt === 'string' ? prompt.slice(0, 400) : '',
    taskId,
    attempt,
    maxAttempts,
    startedAt: Date.now(),
    state: 'running',
  });
  save(project);
  void labelWork(project, jobId, prompt);
}

async function labelWork(project, jobId, prompt) {
  const text = typeof prompt === 'string' ? prompt : '';
  const ids = [...text.matchAll(/(?:待办|工作项|任务)\s*\**\s*#(\d+)/g)].map((m) => Number(m[1]));
  const names = [...text.matchAll(/模块\s*[「“"]([^」”"]+)[」”"]/g)].map((m) => `「${m[1].trim()}」`).filter((v, i, a) => a.indexOf(v) === i);
  if (!ids.length && !names.length) return;
  const found = ids.length ? await specs.workLabels(project, ids).catch(() => []) : [];
  const e = entriesOf(project).find((x) => x.jobId === jobId);
  if (!e) return;
  e.work = found.length ? found.map((w) => `「${w.title}」@${w.version}`).join('、') : names.join('、') || null;
  save(project);
}

export function noteNotice({ project, agent, title = null, text }) {
  entriesOf(project).push({ jobId: `notice-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, agent, state: 'notice', work: title, text, endedAt: Date.now() });
  save(project);
  schedule(project, GATHER_MS);
}

export const pendingReports = (project) => entriesOf(project).map(({ jobId, agent, state }) => ({ jobId, agent, state }));

export function settleReport({ project, jobId, outcome, text = '', error = null, source = null, tookMs = null, sessionId = null }) {
  const e = entriesOf(project).find((x) => x.jobId === jobId);
  if (!e || e.state !== 'running') return false;
  Object.assign(e, { state: outcome, text: String(text ?? ''), error, source, tookMs, sessionId, endedAt: Date.now() });
  save(project);
  schedule(project, outcome === 'cancelled' ? 0 : GATHER_MS);
  return true;
}

export function interruptReports(lostJobs) {
  const touched = new Set();
  for (const j of lostJobs) {
    const project = j.project ?? String(j.agent).split('~')[0];
    const e = entriesOf(project).find((x) => x.jobId === j.jobId);
    if (!e || e.state !== 'running') continue;
    Object.assign(e, { state: 'interrupted', error: 'the daemon stopped while this task was running; the executor may have done part of it', source: 'agentd', endedAt: Date.now() });
    touched.add(project);
  }
  for (const p of touched) save(p);
}

export function resumeReports() {
  for (const project of projectIdsOnDisk()) if (entriesOf(project).some((e) => e.state !== 'running')) schedule(project, 0);
}

const timers = new Map();
function schedule(project, ms) {
  clearTimeout(timers.get(project));
  const t = setTimeout(() => {
    timers.delete(project);
    void flush(project);
  }, ms);
  t.unref?.();
  timers.set(project, t);
}

const took = (ms) => (ms == null ? '' : ms < 60_000 ? `${Math.round(ms / 1000)} 秒` : `${Math.floor(ms / 60_000)} 分 ${Math.round((ms % 60_000) / 1000)} 秒`);

function describe(e) {
  const short = String(e.agent).split('~').slice(1).join('~') || e.agent;
  if (e.state === 'notice') return `### ${short} · 已交接${e.work ? ` · ${e.work}` : ''}\n${e.text}\n[task -, attempt 1 of 1, job ${e.jobId}]`;
  const tag = `[task ${e.taskId ?? '-'}, attempt ${e.attempt ?? 1} of ${e.maxAttempts ?? 3}, job ${e.jobId}]`;
  const head = `${short} · ${{ done: '完成', failed: '失败', cancelled: '被用户取消', interrupted: '被中断' }[e.state] ?? e.state}${e.work ? ` · ${e.work}` : ''}${e.tookMs != null ? ` · 用时 ${took(e.tookMs)}` : ''}`;
  const task = `任务：${e.prompt.replace(/\s+/g, ' ').slice(0, 120)}`;
  if (e.state === 'done') return `### ${head}\n${task}\n${fitReply(e.jobId, e.text).text || '(没有文字输出)'}\n${tag}`;
  if (e.state === 'cancelled') return `### ${head}\n${task}\n用户取消了这个任务，不用再处理。\n${tag}`;
  const from = e.source === 'cli' ? '执行者自己的 CLI 报的错（原样转述）：\n' : e.source === 'agentd' ? 'agentd 报的错（不是 CLI 的报错）：\n' : '';
  return `### ${head}\n${task}\n${from}${e.error ?? '未知原因'}\n${tag}\n告诉用户，等用户决定；不要自己重试，也不要换别的执行者重做。`;
}

export function reportMessage(list) {
  const head = list.every((e) => e.state === 'notice')
    ? '以下是系统通知，不是用户发的消息。按通知里说的处理，一句话告诉用户就行。'
    : '以下是你之前不等结果就派出去的任务的结果，不是用户发的消息。核对结果后再向用户汇报；任务还没全部回来时，只汇报已经回来的。';
  return `${REPORT_TAG}${head}\n\n${list.map(describe).join('\n\n')}`;
}

async function flush(project) {
  const list = entriesOf(project).filter((e) => e.state !== 'running');
  if (!list.length || !list.some((e) => e.state !== 'cancelled')) return;
  let d;
  try {
    d = dispatcherOf(project);
  } catch (err) {
    log(`no dispatcher for ${project}: ${err.message}`);
    return;
  }
  if (d.busy) return;
  try {
    await d.prompt(reportMessage(list));
  } catch (err) {
    log(`could not deliver the reports of ${project}: ${err.message}; trying again in a minute`);
    schedule(project, 60_000);
    return;
  }
  const sent = new Set(list.map((e) => e.jobId));
  store.set(project, entriesOf(project).filter((e) => !sent.has(e.jobId)));
  save(project);
}

export const dispatcherSettled = (project) => {
  if (entriesOf(project).some((e) => e.state !== 'running')) schedule(project, 300);
};
