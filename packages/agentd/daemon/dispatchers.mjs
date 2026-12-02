import { join } from 'node:path';
import { getAgent, pool } from '../core/pool/index.mjs';
import { projectPath } from '../core/base/index.mjs';
import { Dispatcher } from '../core/dispatcher/index.mjs';
import { createHandoffs } from '../core/projects/index.mjs';
import * as projects from '../core/projects/index.mjs';
import * as specs from '../core/specs/index.mjs';
import { allocEvent, publish, publishEphemeral, publishLive } from './events.mjs';
import { dispatcherSettled, noteNotice, wireReports } from './reports.mjs';

const log = (...a) => process.stderr.write(`[agentd] ${a.join(' ')}\n`);

export function wireAgent(agent) {
  agent.setProgressSink((jobId, p) => publishEphemeral(jobId, p));
  agent.onRunStart = ({ jobId }) => publish(allocEvent('job.running', { jobId, agent: agent.name }));
  agent.onCompact = (info) => {
    publish(allocEvent('agent.compacted', info));
    suggestHandoff(agent, `这个会话已经压缩了 ${info.compactions} 次`, `压缩 ${info.compactions} 次；最近一次压缩前约 ${info.before?.used} token${info.after?.used != null ? `，压缩后约 ${info.after.used}` : ''}`, info.compactions >= COMPACTIONS_BEFORE_HANDOFF);
  };
  agent.onForcedStop = (info) => publish(allocEvent('agent.forced-stop', { ...info }));
  agent.onExit = (info) => {
    publish(allocEvent('agent.exit', { ...info }));
  };
}

export const dispatchers = new Map();

export function getDispatcher(project) {
  if (!project) throw new Error('a project is required: a dispatcher belongs to a project, and nothing works outside one');
  let d = dispatchers.get(project);
  if (d) return d;
  d = new Dispatcher({
    cwd: projects.projectRoot(project),
    project,
    sessionDir: projectPath(project, 'dispatcher-sessions'),
    onEvent: (ev) => {
      publishLive('dispatcher.event', { project, data: ev });
      if (ev.type === 'agent_settled') dispatcherSettled(project);
    },
    compactAt: projects.dispatcherCompactAt(project),
    provider: () => projects.dispatcherProvider(project),
    systemPrompt: () => projects.projectDispatcherRules(project),
    mcpServers: () => [specs.dispatcherServer(project)].filter(Boolean),
  });
  d.onCompact = (info) => {
    publish(allocEvent('agent.compacted', { ...info, agent: DISPATCHER_ID }));
    if (info.compactions >= COMPACTIONS_BEFORE_HANDOFF) {
      try {
        handoffs.propose({
          project,
          agent: DISPATCHER_ID,
          reason: `这个会话已经压缩了 ${info.compactions} 次`,
          evidence: `压缩 ${info.compactions} 次；最近一次压缩前约 ${info.before?.used} token${info.after?.used != null ? `，压缩后约 ${info.after.used}` : ''}`,
        });
      } catch (err) {
        log('handoff proposal skipped:', err.message);
      }
    }
  };
  dispatchers.set(project, d);
  return d;
}

export function initDispatchers() {
  wireReports(getDispatcher);
  for (const agent of pool.values()) wireAgent(agent);
}

export const anyDispatcherBusy = () => [...dispatchers.values()].some((d) => d.busy);

export async function restartRunningDispatchers() {
  const out = [];
  for (const [key, d] of dispatchers) {
    if (!d.child) continue;
    out.push({ project: key, ...(await d.restart()) });
  }
  return out;
}

export const DISPATCHER_ID = '@dispatcher';

export const handoffs = createHandoffs({
  getAgent: (key) => {
    const tail = `${projects.SEP}${DISPATCHER_ID}`;
    if (key.endsWith(tail)) return getDispatcher(key.slice(0, -tail.length)).asHandoffTarget();
    return getAgent(key);
  },
  keyOf: (project, id) => `${project}${projects.SEP}${id}`,
  onChange: (p) => publishLive('handoff.changed', { project: p.project, data: p }),
  onApplied: (p) => {
    if (p.agent === DISPATCHER_ID) return;
    const name = p.label ? `「${p.label}」` : '那个会话';
    noteNotice({
      project: p.project,
      agent: `${p.project}${projects.SEP}${p.agent}`,
      title: p.label ? name : null,
      text:
        `${p.agent} 的会话${name}已经交接完成：换成了新会话，新会话收到了交接文档，${p.label ? `沿用原名${name}，` : ''}之后发给它的任务继续在新会话里做。` +
        (p.label ? `旧会话已改名为「（已交接）${p.label}」，不再使用：请用 agent_session_delete 把它删掉。` : '旧会话不再使用，可以用 agent_session_delete 删掉。') +
        '这是交接带来的变化，不是用户发的消息。如果它之前的任务因为卡住而中断了，是否需要接着做，按规格和现状判断。',
    });
  },
});

const COMPACTIONS_BEFORE_HANDOFF = 3;
const FAILURES_BEFORE_HANDOFF = 3;
const failStreak = new Map();
export function suggestHandoff(agent, reason, evidence, when = true) {
  if (!when || !agent.project) return;
  try {
    handoffs.propose({ project: agent.project, agent: agent.shortId, reason, evidence });
  } catch (err) {
    log('handoff proposal skipped:', err.message);
  }
}

export function noteRunOutcome(agent, failed, message) {
  const streak = failed ? (failStreak.get(agent.name) ?? 0) + 1 : 0;
  failStreak.set(agent.name, streak);
  suggestHandoff(agent, `连续 ${streak} 次任务失败`, `最近 ${streak} 次运行都失败了：${message ?? ''}`, streak >= FAILURES_BEFORE_HANDOFF);
}

export function resetSessionHealth(key) {
  failStreak.delete(key);
  handoffs.dismissFor(key);
}
