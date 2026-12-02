import { CLI_CFG, SEP } from '../config.mjs';
import {
  callDaemon,
  formatMetrics,
  getDaemon,
  okText,
  parseDuration,
  projectProp,
  resolveAgentKey,
  resolveProject,
  waitForJob,
} from '../context.mjs';

export const runTools = [
  {
    name: 'agent_run',
    description:
      'Send a task prompt to an executor. By default (`wait: true`), waits until the executor finishes and returns its reply and metrics — invoke multiple `agent_run` calls in parallel in the same turn to run several executors simultaneously! Set `wait: false` to return `jobId` immediately and inspect later with `agent_tail`.',
    inputSchema: {
      type: 'object',
      required: ['agent', 'prompt'],
      properties: {
        project: projectProp,
        agent: { type: 'string', description: 'Executor id (e.g. codex-runner, judge-1).' },
        prompt: { type: 'string', description: 'Task instructions to send to the executor.' },
        wait: { type: 'boolean', description: 'Wait for completion and return the full answer. Default true.' },
        timeout: {
          type: 'string',
          description: 'Idle silence timeout (e.g. "4m", "10m"). Active tool calls and thoughts reset silence. Default "4m".',
        },
        model: { type: 'string', description: 'Optional model option value to switch to before running.' },
      },
    },
    async handler(args, cfg = CLI_CFG) {
      const key = await resolveAgentKey(args.agent, args.project, cfg);
      const prompt = String(args.prompt ?? '').trim();
      if (!prompt) throw new Error('prompt is required');
      const timeoutMs = parseDuration(args.timeout, 240_000);
      const wait = args.wait !== false;

      const depthArgs = cfg.callerAgent
        ? { callerAgent: cfg.callerAgent, maxDepth: cfg.maxDepth }
        : { maxDepth: cfg.maxDepth };

      if (!wait) {
        const started = await callDaemon('run', { agent: key, prompt, model: args.model, timeoutMs, async: true, ...depthArgs });
        return okText(
          `Started async job ${started.jobId} on ${args.agent}${started.queued ? ` (queued behind ${started.ahead} task(s))` : ''}.\nCheck progress or result with agent_tail.`,
        );
      }

      const client = await getDaemon();
      const started = await client.call('run', { agent: key, prompt, model: args.model, timeoutMs, async: true, subscribe: true, ...depthArgs });
      const result = await waitForJob({
        client,
        agentKey: key,
        jobId: started.jobId,
        errorTag: `job ${started.jobId}`,
        ceilingLabel: 'agent_run',
      });
      return okText(`${result.text}\n\n---\n${formatMetrics(result.metrics)}\n[session ${result.sessionId ?? '-'}, job ${started.jobId}]`);
    },
  },
  {
    name: 'agent_wait_any',
    description:
      'Block until ANY watched async task finishes, fails, or exceeds the silence warning threshold (`stallWarn`), then return immediately with zero polling delay. Ideal after dispatching multiple `agent_run(..., { wait: false })` tasks.',
    inputSchema: {
      type: 'object',
      properties: {
        project: projectProp,
        jobIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Task jobIds to watch (e.g. from agent_run with wait=false). Omit to watch all currently active/queued tasks in the project.',
        },
        timeout: { type: 'string', description: 'Max time to wait before returning a progress snapshot (e.g. "5m", "30s"). Default "5m".' },
        stallWarn: {
          type: 'string',
          description:
            'Return early with STALL_WARNING if any running task has zero activity (no thought, text, or tool event) for this long (e.g. "2m", "0" to disable). Default "2m".',
        },
      },
    },
    async handler(args, cfg = CLI_CFG) {
      const c = await getDaemon();
      const timeoutMs = parseDuration(args.timeout, 300_000);
      const stallWarnMs = args.stallWarn === '0' || args.stallWarn === 0 ? 0 : parseDuration(args.stallWarn, 120_000);

      let targets = [];
      const lockScope = cfg.lockProject ? { project: cfg.defaultProject } : {};
      const tailTarget = async (t) => {
        const snap = await c.call('tail', { ...(t.agentKey ? { agent: t.agentKey } : {}), jobId: t.jobId, ...lockScope }).catch(() => null);
        if (snap?.agent && !t.agentKey) {
          t.agentKey = snap.agent;
          t.shortId = snap.agent.split(SEP)[1] ?? snap.agent;
        }
        return snap;
      };

      if (Array.isArray(args.jobIds) && args.jobIds.length > 0) {
        let cachedInstances = null;
        for (const rawId of args.jobIds) {
          const jid = String(rawId ?? '').trim();
          if (!jid) continue;
          const snap = await c.call('tail', { jobId: jid, ...lockScope });
          let agentKey = snap?.agent ?? null;
          if (!agentKey) {
            cachedInstances ??= (await c.call('instances', lockScope)).instances ?? [];
            const queuedOwner = cachedInstances.find((inst) => (inst.waitingJobs ?? []).some((w) => w.jobId === jid));
            if (queuedOwner) agentKey = queuedOwner.key ?? queuedOwner.id;
          }
          if (agentKey && cfg.lockProject && !agentKey.startsWith(`${cfg.defaultProject}${SEP}`)) {
            throw new Error(`jobId "${jid}" is outside locked project "${cfg.defaultProject}"`);
          }
          targets.push({ jobId: jid, agentKey, shortId: agentKey ? (agentKey.split(SEP)[1] ?? agentKey) : jid });
        }
      } else {
        const project = await resolveProject(args.project, cfg);
        const { instances } = await c.call('instances', { project, short: true });
        for (const inst of instances) {
          const agentKey = `${project}${SEP}${inst.id}`;
          if (inst.activity?.jobId) targets.push({ jobId: inst.activity.jobId, agentKey, shortId: inst.id });
          for (const w of inst.waitingJobs ?? []) {
            targets.push({ jobId: w.jobId, agentKey, shortId: inst.id });
          }
        }
      }

      if (!targets.length) return okText('No active or queued jobs to wait on.');

      const watchedIds = new Set(targets.map((t) => t.jobId));
      for (const t of targets) await c.call('subscribe', { jobId: t.jobId }).catch(() => {});

      const summarizeRemaining = async (excludeJobId = null) => {
        const lines = [];
        for (const t of targets) {
          if (t.jobId === excludeJobId) continue;
          const snap = await tailTarget(t);
          if (!snap) {
            lines.push(`- ${t.shortId} [${t.jobId}]: queued / not started yet`);
          } else if (snap.running) {
            const openTag = snap.openTools
              ? `, open=${snap.openTools} (${((snap.openToolMs ?? 0) / 1000).toFixed(0)}s${snap.openToolSummary ? ` ${snap.openToolSummary}` : ''})`
              : '';
            lines.push(
              `- ${t.shortId} [${t.jobId}]: RUNNING (${(snap.elapsedMs / 1000).toFixed(0)}s, silent ${(snap.idleMs / 1000).toFixed(0)}s, phase=${snap.phase}, tools=${snap.toolCalls}${openTag}${!snap.openTools && snap.lastTool ? `, last=${snap.lastTool}` : ''})`,
            );
          } else {
            const st = snap.metrics?.error ? `FAILED (${snap.metrics.error.slice(0, 80)})` : 'FINISHED';
            lines.push(`- ${t.shortId} [${t.jobId}]: ${st} (${(snap.elapsedMs / 1000).toFixed(1)}s, tools=${snap.toolCalls})`);
          }
        }
        return lines.length ? `\n\nOther watched jobs:\n${lines.join('\n')}` : '';
      };

      const renderFinished = async (t, snap) => {
        const failed = Boolean(snap.metrics?.error);
        const text = snap.reply?.text ?? snap.text ?? '';
        const head = `EVENT: ${failed ? 'FAILED' : 'COMPLETED'} — ${t.shortId} [${t.jobId}] (${(snap.elapsedMs / 1000).toFixed(1)}s, tools=${snap.toolCalls})`;
        const body = failed ? `Error: ${snap.metrics.error}` : text || '(no text output)';
        const rest = await summarizeRemaining(t.jobId);
        return okText(`${head}\n\n${body}\n\n---\n${formatMetrics(snap.metrics)}${rest}`);
      };

      try {
        for (const t of targets) {
          const snap = await tailTarget(t);
          if (snap && !snap.running) return await renderFinished(t, snap);
        }

        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          const sliceMs = Math.min(2000, Math.max(200, deadline - Date.now()));
          let doneEv = null;
          try {
            doneEv = await c.waitFor('job.done', (e) => watchedIds.has(e.jobId), sliceMs);
          } catch {
          }
          if (doneEv) {
            const hit = targets.find((t) => t.jobId === doneEv.jobId) ?? targets[0];
            const snap = await tailTarget(hit);
            if (snap) return await renderFinished(hit, snap);
            const rest = await summarizeRemaining(hit.jobId);
            return okText(
              `EVENT: ${doneEv.error ? 'FAILED' : 'COMPLETED'} — ${hit.shortId} [${hit.jobId}]\n\n${doneEv.error ?? doneEv.result?.reply?.text ?? doneEv.result?.text ?? '(done)'}${rest}`,
            );
          }
          for (const t of targets) {
            const snap = await tailTarget(t);
            if (!snap) continue;
            if (!snap.running) return await renderFinished(t, snap);
            if (stallWarnMs > 0 && snap.idleMs >= stallWarnMs) {
              const rest = await summarizeRemaining(t.jobId);
              const detail =
                snap.openTools > 0
                  ? `in-progress tool (${snap.openToolSummary || snap.lastTool || 'unknown'}) has been open for ${((snap.openToolMs ?? snap.idleMs) / 1000).toFixed(0)}s with no new events`
                  : `zero events for ${(snap.idleMs / 1000).toFixed(0)}s (phase=${snap.phase}, lastTool=${snap.lastTool ?? 'none'})`;
              return okText(
                `EVENT: STALL_WARNING — ${t.shortId} [${t.jobId}] ${detail} (elapsed ${(snap.elapsedMs / 1000).toFixed(0)}s, tools=${snap.toolCalls}).\nUse agent_tail (mode="tools") to inspect, pass a larger stallWarn if a long test/build is expected, or agent_queue (action="cancel") to abort if hung.${rest}`,
              );
            }
          }
        }
        const summary = await summarizeRemaining(null);
        return okText(`EVENT: TIMEOUT after ${(timeoutMs / 1000).toFixed(0)}s — no watched job finished yet.${summary}`);
      } finally {
        for (const t of targets) await c.call('unsubscribe', { jobId: t.jobId }).catch(() => {});
      }
    },
  },
  {
    name: 'agent_tail',
    description:
      'Inspect live progress or finished output of an executor. Supports `mode="tools"` (compact tool-call trajectory & errors only, zero thinking noise), `mode="summary"` (default: tool trace + answer text), or `mode="full"` (includes reasoning tail).',
    inputSchema: {
      type: 'object',
      required: ['agent'],
      properties: {
        project: projectProp,
        agent: { type: 'string', description: 'Executor id.' },
        jobId: { type: 'string', description: 'Optional jobId returned by agent_run.' },
        mode: {
          type: 'string',
          enum: ['tools', 'summary', 'full'],
          description: 'Output detail level: "tools" (tool trace & errors only), "summary" (default: tools + answer text), or "full" (adds reasoning tail).',
        },
      },
    },
    async handler(args, cfg = CLI_CFG) {
      const key = await resolveAgentKey(args.agent, args.project, cfg);
      const mode = args.mode || 'summary';
      const snap = await callDaemon('tail', { agent: key, jobId: args.jobId });
      if (!snap) return okText(`${args.agent}: no run recorded yet.`);
      const head =
        `${args.agent} [${snap.jobId}] — ${snap.running ? 'RUNNING' : 'FINISHED'} ` +
        `(elapsed ${(snap.elapsedMs / 1000).toFixed(1)}s${snap.running ? `, silent ${(snap.idleMs / 1000).toFixed(0)}s, phase=${snap.phase}` : ''}, ` +
        `tools=${snap.toolCalls ?? 0}${snap.openTools ? ` [${snap.openTools} open for ${((snap.openToolMs ?? 0) / 1000).toFixed(0)}s]` : ''}, chars=${snap.chars}, thinking=${snap.thinkingChars})`;

      const now = Date.now();
      const traceRows = (snap.recentTools ?? []).map((t, idx) => {
        const dur =
          t.endedAt && t.startedAt
            ? ` (${((t.endedAt - t.startedAt) / 1000).toFixed(1)}s)`
            : snap.running && t.startedAt
              ? ` (running ${Math.max(0, (now - t.startedAt) / 1000).toFixed(0)}s)`
              : '';
        return `  ${idx + 1}. [${t.status ?? 'started'}] ${t.title || t.kind || t.id}${dur}${t.input ? ` — ${t.input}` : ''}`;
      });
      const traceBlock = `Recent tools (${traceRows.length} shown of ${snap.toolCalls ?? 0}):\n${traceRows.join('\n') || '  (no tool calls yet)'}`;

      if (mode === 'tools') {
        const errLine = snap.metrics?.error ? `\nError: ${snap.metrics.error}` : '';
        return okText(`${head}\n\n${traceBlock}${errLine}\n\n---\n${formatMetrics(snap.metrics)}`);
      }

      const answerText = snap.running ? (snap.pendingText || '').slice(-3000) : (snap.reply?.text ?? (snap.text || '').slice(-3000));
      const answerBlock = answerText.trim() ? `\n\nAssistant output:\n${answerText}` : '\n\nAssistant output: (none yet)';
      const thoughtBlock =
        mode === 'full' && snap.pendingThought?.trim() ? `\n\nRecent thinking tail:\n${snap.pendingThought.slice(-1500)}` : '';
      return okText(`${head}\n\n${traceBlock}${thoughtBlock}${answerBlock}\n\n---\n${formatMetrics(snap.metrics)}`);
    },
  },
  {
    name: 'agent_queue',
    description:
      'Inspect or manage an executor task queue: `list` (show running and waiting tasks), `cancel` (cancel running or queued job), `promote` (move waiting job to front), or `clear` (drop all waiting tasks).',
    inputSchema: {
      type: 'object',
      properties: {
        project: projectProp,
        agent: { type: 'string', description: 'Executor id (required for cancel, promote, clear; optional for list).' },
        action: {
          type: 'string',
          enum: ['list', 'cancel', 'promote', 'clear'],
          description: 'Queue operation to perform. Default "list".',
        },
        jobId: { type: 'string', description: 'Target jobId (required for promote; optional for cancel to cancel the active run).' },
      },
    },
    async handler(args, cfg = CLI_CFG) {
      const action = args.action || 'list';
      if (action === 'list') {
        let keys;
        if (args.agent) {
          keys = [await resolveAgentKey(args.agent, args.project, cfg)];
        } else {
          const project = await resolveProject(args.project, cfg);
          const { agents } = await callDaemon('agents', { project });
          keys = agents.map((a) => a.name);
        }
        const blocks = [];
        for (const key of keys) {
          const shortName = key.split(SEP)[1] ?? key;
          const q = await callDaemon('queue', { agent: key });
          if (!args.agent && !q.running && !q.waiting.length) continue;
          const waitingRows = q.waiting.map(
            (j, i) => `  ${i + 1}. ${j.jobId}${j.priority ? ' [priority]' : ''}  ${String(j.text).replace(/\s+/g, ' ').slice(0, 80)}`,
          );
          blocks.push(`### ${shortName}\nrunning: ${q.running ? q.running.jobId : 'none'}\nwaiting: ${waitingRows.length ? '\n' + waitingRows.join('\n') : 'none'}`);
        }
        return okText(blocks.join('\n\n') || 'Nothing running or waiting.');
      }
      if (!args.agent) throw new Error(`agent is required for action "${action}"`);
      const key = await resolveAgentKey(args.agent, args.project, cfg);
      if (action === 'clear') {
        const r = await callDaemon('queue.clear', { agent: key });
        return okText(`Cleared ${r.cleared ?? 0} waiting task(s) on ${args.agent}.`);
      }
      if (action === 'cancel') {
        const r = await callDaemon('cancel', { agent: key, jobId: args.jobId });
        return okText(
          r.cancelled
            ? `Cancelled ${r.jobId ?? 'active run'} on ${args.agent}${r.queued ? ' (was waiting in queue)' : ''}.`
            : `Nothing cancelled: ${r.reason ?? 'not running'}`,
        );
      }
      if (action === 'promote') {
        if (!args.jobId) throw new Error('jobId is required for action "promote"');
        const r = await callDaemon('promote', { agent: key, jobId: args.jobId });
        return okText(r.promoted ? `Promoted ${args.jobId} on ${args.agent} to position ${r.position}.` : `Not promoted: ${r.reason}`);
      }
      throw new Error(`unknown queue action "${action}"`);
    },
  },
];
