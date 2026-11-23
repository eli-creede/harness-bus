/**
 * The daemon's agents seen from the outside: what each executor tells the front ends (progress, compaction, forced stop,
 * exit), one dispatcher per project (started on first use), and the handoffs they propose. The shared state of the
 * operations that touch more than one of these lives here, so the operations do not need to know about each other.
 */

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

// ---------------------------------------------------------------------------
// Progress sink: every agent forwards its stream updates to subscribers.
// ---------------------------------------------------------------------------

export function wireAgent(agent) {
  agent.setProgressSink((jobId, p) => publishEphemeral(jobId, p));
  // A prompt that waited behind another really starts now.
  agent.onRunStart = ({ jobId }) => publish(allocEvent('job.running', { jobId, agent: agent.name }));
  agent.onCompact = (info) => {
    publish(allocEvent('agent.compacted', info));
    suggestHandoff(agent, `这个会话已经压缩了 ${info.compactions} 次`, `压缩 ${info.compactions} 次；最近一次压缩前约 ${info.before?.used} token${info.after?.used != null ? `，压缩后约 ${info.after.used}` : ''}`, info.compactions >= COMPACTIONS_BEFORE_HANDOFF);
  };
  // Killed for ignoring a cancel: the person should know, and may need to recover it.
  agent.onForcedStop = (info) => publish(allocEvent('agent.forced-stop', { ...info }));
  // An unexpected exit is a health event even when no run is in flight.
  agent.onExit = (info) => {
    publish(allocEvent('agent.exit', { ...info }));
  };
}
for (const agent of pool.values()) wireAgent(agent);

// ---------------------------------------------------------------------------
// Dispatcher: the pi that picks the agent. Started on first use.
// ---------------------------------------------------------------------------

/** One dispatcher per project, by project id. There is none without a project. */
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
      if (ev.type === 'agent_settled') dispatcherSettled(project); // reports that ended meanwhile are delivered now
    },
    compactAt: projects.dispatcherCompactAt(project),
    provider: () => projects.dispatcherProvider(project),
    systemPrompt: () => projects.projectDispatcherRules(project),
    // SpecLock Core with the project admin key, once the project has a place there
    mcpServers: () => [specs.dispatcherServer(project)].filter(Boolean),
  });
  // Like an executor's: a compaction is announced, and a conversation compacted again and again is proposed for a handoff.
  d.onCompact = (info) => {
    publish(allocEvent('agent.compacted', { ...info, agent: DISPATCHER_ID }));
    if (info.compactions >= COMPACTIONS_BEFORE_HANDOFF) {
      try {
        handoffs.propose({
          project,
          agent: DISPATCHER_ID,
          reason: `这个会话已经压缩了 ${info.compactions} 次`,
          // right after a compaction pi may not know the new size yet: then only the size before is said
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

wireReports(getDispatcher);

export const anyDispatcherBusy = () => [...dispatchers.values()].some((d) => d.busy);

/** Dispatchers that are running now get a restart after models.json changed. */
export async function restartRunningDispatchers() {
  const out = [];
  for (const [key, d] of dispatchers) {
    if (!d.child) continue;
    out.push({ project: key, ...(await d.restart()) });
  }
  return out;
}

/** In a handoff, the project's dispatcher is addressed as `<project>~@dispatcher`, next to its executors. */
export const DISPATCHER_ID = '@dispatcher';

export const handoffs = createHandoffs({
  getAgent: (key) => {
    const tail = `${projects.SEP}${DISPATCHER_ID}`;
    if (key.endsWith(tail)) return getDispatcher(key.slice(0, -tail.length)).asHandoffTarget();
    return getAgent(key);
  },
  keyOf: (project, id) => `${project}${projects.SEP}${id}`,
  onChange: (p) => publishLive('handoff.changed', { project: p.project, data: p }),
  // An executor's handoff is done: the dispatcher is told, so it does not have to be told by hand.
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

/**
 * Objective drift signals. Crossing one only raises a proposal; a person still has to confirm it. Context size alone
 * is never a signal: compaction deals with that.
 */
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

/**
 * A run ended. A string of failures in a row (cancelled runs do not count) proposes a handoff: the conversation may be
 * what is wrong. The proposal only raises a flag; a person still has to confirm it.
 */
export function noteRunOutcome(agent, failed, message) {
  const streak = failed ? (failStreak.get(agent.name) ?? 0) + 1 : 0;
  failStreak.set(agent.name, streak);
  suggestHandoff(agent, `连续 ${streak} 次任务失败`, `最近 ${streak} 次运行都失败了：${message ?? ''}`, streak >= FAILURES_BEFORE_HANDOFF);
}

/** Starting a fresh session manually resets the consecutive failure streak and clears stale handoff banners for that member. */
export function resetSessionHealth(key) {
  failStreak.delete(key);
  handoffs.dismissFor(key);
}
