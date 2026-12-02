import { getAgent } from '../../core/pool/index.mjs';
import * as projects from '../../core/projects/index.mjs';
import { appendReceipt, clearInterrupted, endRun, fitReply, journalEnd, journalStart, planRun, recordRun } from '../../core/records/index.mjs';
import { noteRunOutcome } from '../dispatchers.mjs';
import { allocEvent, publish, subscribe } from '../events.mjs';
import { expectReport, settleReport } from '../reports.mjs';

export function runOps(ctx) {
  return {
    run: async (
      {
        agent,
        prompt,
        cwd,
        timeoutMs,
        reset,
        sessionId,
        model,
        async: isAsync,
        subscribe: wantSub,
        retryOf,
        caller,
        callerAgent,
        maxDepth,
        report,
      },
      sock,
    ) => {
      const a = getAgent(agent);
      // Cross-CLI delegation depth & cycle guard: prevent A -> B -> A deadlocks and runaway process spawning.
      let callDepth = 1;
      let callChain = [a.name];
      if (callerAgent) {
        let parent = null;
        try {
          parent = getAgent(callerAgent);
        } catch {
          parent = null;
        }
        const parentDepth = parent?.run ? (parent.run.callDepth ?? 1) : 1;
        const parentChain = parent?.run?.callChain?.length ? parent.run.callChain : [callerAgent];
        const limit = Number.isFinite(Number(maxDepth)) && Number(maxDepth) >= 1 ? Math.floor(Number(maxDepth)) : 1;
        if (parentDepth >= limit) {
          throw new Error(
            `cross-CLI delegation depth limit reached (caller "${callerAgent}" is at depth ${parentDepth}, maxDepth=${limit}); start MCP with --max-depth ${parentDepth + 1} to allow deeper nesting`,
          );
        }
        if (a.name === callerAgent || parentChain.includes(a.name)) {
          throw new Error(`circular cross-CLI delegation refused: ${[...parentChain, a.name].join(' -> ')}`);
        }
        callDepth = parentDepth + 1;
        callChain = [...parentChain, a.name];
      }
      const forModule = caller === 'dispatcher' ? /(?:待办|工作项)\s*\**\s*#\d+\s*[（(]\s*模块「([^」]+)」/.exec(String(prompt ?? ''))?.[1]?.trim() : null;
      if (forModule && !a.inUse && (a.currentSessionLabel() ?? '').trim() !== forModule) {
        throw new Error(
          `${a.name} is in the conversation "${a.currentSessionLabel() ?? '(no name)'}", but this task is for the module "${forModule}". ` +
            `One conversation is for one module: switch with agent_session_use "${forModule}" (or open it with agent_session_new, named "${forModule}"), then send the task again.`,
        );
      }
      const plan = planRun({ agent: a.name, prompt, retryOf, counted: caller === 'dispatcher' });
      const task = {
        taskId: plan.taskId,
        attempt: plan.attempt,
        retryOf: plan.retryOf,
        maxAttempts: plan.maxAttempts,
        caller: caller ?? (callerAgent ? `agent:${callerAgent}` : 'user'),
      };
      if (model) await a.setConfigOption('model', model, sessionId);
      const started = a.startPrompt(prompt, {
        timeoutMs,
        cwd,
        reset,
        sessionId,
        callDepth,
        callChain,
        meta: { taskId: task.taskId, attempt: task.attempt, retryOf: task.retryOf },
      });
      projects.clearSeatReservation(a.name);
      recordRun(plan, started.jobId);

      if (wantSub && sock) subscribe(sock, started.jobId);

      const reporting = Boolean(report) && caller === 'dispatcher' && Boolean(a.project);
      if (reporting) expectReport({ project: a.project, jobId: started.jobId, agent: a.name, prompt, ...task });

      task.queued = started.ahead > 0;
      task.ahead = started.ahead;
      journalStart({ jobId: started.jobId, agent: a.name, project: a.project, prompt, ...task });
      clearInterrupted(a.name);
      publish(
        allocEvent('job.started', {
          jobId: started.jobId,
          ...task,
          agent: a.name,
          sessionId: a.sessionId,
          prompt: typeof prompt === 'string' ? prompt.slice(0, 160) : null,
        }),
      );

      const finish = (result, error) => {
        journalEnd(started.jobId);
        endRun(started.jobId, error ? (error.metrics?.outcome ?? 'failed') : (result?.metrics?.outcome ?? 'done'));
        let payloadResult = result;
        if (!error && result) {
          const reply = fitReply(started.jobId, result.text ?? '');
          const rec = a.jobs.get(started.jobId);
          if (rec) rec.reply = reply;
          payloadResult = { ...result, reply };
        }
        const ev = allocEvent('job.done', {
          jobId: started.jobId,
          ...task,
          agent: a.name,
          ...(error
            ? { error: error.message, metrics: error.metrics ?? { error: error.message, attention: [], health: 'error' } }
            : { result: payloadResult }),
        });
        if (!error?.neverStarted) {
          ev.receipt = appendReceipt(
            a.name,
            error ? { metrics: ev.metrics, sessionId: error.sessionId ?? null } : payloadResult,
            prompt,
            ev.id,
            task,
          );
          const failed = (!!error || !!result?.metrics?.error) && error?.metrics?.outcome !== 'cancelled';
          noteRunOutcome(a, failed, error?.message ?? result?.metrics?.error ?? '');
        }
        publish(ev);
        if (reporting) {
          const m = error ? error.metrics : result?.metrics;
          const cancelled = m?.outcome === 'cancelled' || result?.stopReason === 'cancelled';
          const message = error?.message ?? result?.metrics?.error ?? null;
          settleReport({
            project: a.project,
            jobId: started.jobId,
            outcome: cancelled ? 'cancelled' : message ? 'failed' : 'done',
            text: m?.attention?.some((x) => x.code === 'no_stop_reason' || x.code === 'ended_without_result')
              ? `（注意：执行者这次运行没有正常收尾（CLI 没说为什么结束，或停在了一半、没给出结果），可能没做完。下面只是它中途说过的话，不是正式结论；是否完成请以文件和规格库里的实际结果为准，必要时让它接着做。）
${result?.text ?? ''}`
              : (result?.text ?? ''),
            error: message,
            source: m?.failureSource ?? null,
            tookMs: m?.durationMs ?? m?.totalMs ?? null,
            sessionId: result?.sessionId ?? error?.sessionId ?? null,
          });
        }
        return ev;
      };

      if (isAsync) {
        started.done.then((r) => finish(r)).catch((e) => finish(null, e));
        return { jobId: started.jobId, async: true, ...task };
      }

      try {
        const r = await started.done;
        const ev = finish(r);
        return { ...(ev.result ?? r), jobId: started.jobId, ...task, receipt: ev.receipt };
      } catch (e) {
        finish(null, e);
        throw e;
      }
    },
  };
}
