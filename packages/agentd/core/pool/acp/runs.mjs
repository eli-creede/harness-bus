/**
 * The record of an executor's runs: the one going on, the last thirty, and how long finished runs took (so an
 * abnormally slow one can be told from the usual). It does not run anything; the client starts a run here, the run
 * tracker fills it while it goes on, and the client ends it here.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { projectPath } from '../../base/index.mjs';
import { flushLogs } from './log-writer.mjs';

const KEEP_RUNS = 30;
const KEEP_DURATIONS = 20;

/**
 * An error for a run that was refused before it reached the CLI, with the metrics its receipt will carry.
 * `kind`: 'cancelled' (a person stopped it while it waited) or 'unstable' (the process was killed too often).
 */
export function refusedRun(jobId, kind, message, { health, text, neverStarted = false }) {
  const err = new Error(message);
  err.kind = kind;
  err.neverStarted = Boolean(neverStarted);
  err.metrics = {
    jobId,
    error: message,
    outcome: kind,
    stopReason: kind === 'cancelled' ? 'cancelled' : 'error',
    toolCalls: 0,
    forced: false,
    failureSource: 'agentd',
    health,
    attention: [{ code: kind, severity: health === 'error' ? 'error' : 'warn', source: 'system', text }],
  };
  return err;
}

export class RunLog {
  constructor({ name }) {
    this.name = name;
    /** The run going on now: { jobId, startedAt, text, thought, tools, … } or null. */
    this.run = null;
    /** Finished runs, newest last. Bounded. */
    this.jobs = new Map();
    /** Rolling run durations, used to flag abnormally slow runs. */
    this.durationHistory = [];
  }

  /** A run starts. Its output is also written to a log file of its own, so it can be tailed from outside. */
  begin(jobId, { sessionId, model, callDepth = 1, callChain = null }) {
    const run = {
      jobId,
      agent: this.name,
      callDepth,
      callChain: Array.isArray(callChain) && callChain.length ? callChain : [this.name],
      startedAt: Date.now(),
      firstChunkAt: null,
      endedAt: null,
      text: '',
      chunks: 0,
      thoughtChars: 0,
      thought: '',
      tools: new Map(),
      toolTrace: [],
      toolCalls: 0,
      anonToolCalls: 0,
      lastSignalAt: Date.now(),
      lastKind: null,
      openToolCount: 0,
      lastTool: null,
      lastToolInput: null,
      // How much of the text and reasoning already went into the transcript as pieces, and when the current piece began.
      flushed: 0,
      flushedThought: 0,
      segAt: null,
      thoughtAt: null,
      sessionId,
      model,
      context: null,
      cost: null,
      tokens: null,
      stopReason: null,
      error: null,
      spawnsAtStart: null, // set after the agent is ready
      // One log file per run, so output can be tailed externally while it streams: projects/<project>/runs/
      logFile: join(projectPath(this.name, 'runs'), `${jobId}.log`),
    };
    try {
      mkdirSync(projectPath(this.name, 'runs'), { recursive: true });
      writeFileSync(run.logFile, '', 'utf8');
    } catch {
      run.logFile = null;
    }
    this.run = run;
    this.jobs.set(jobId, run);
    while (this.jobs.size > KEEP_RUNS) this.jobs.delete(this.jobs.keys().next().value);
    return run;
  }

  /** The run ends. `metricsOf(run)` works out its figures; a run that did not fail also feeds the rolling window. */
  finish(run, metricsOf) {
    run.endedAt = Date.now();
    this.run = null;
    if (run.logFile) flushLogs(run.logFile); // the log is complete when the run is over
    const metrics = metricsOf(run);
    // Fed only once per finished run, so a run is never its own baseline and repeated metric reads do not skew it.
    if (!run.error) {
      this.durationHistory.push(metrics.durationMs);
      while (this.durationHistory.length > KEEP_DURATIONS) this.durationHistory.shift();
    }
    return metrics;
  }

  /** Snapshot of a run, going on or finished (the newest one without a `jobId`), or null. */
  tail(jobId, metricsOf) {
    const run = jobId ? this.jobs.get(jobId) : this.run ?? [...this.jobs.values()].pop();
    if (!run) return null;
    const now = Date.now();
    const openRecs = !run.endedAt ? (run.toolTrace ?? []).filter((t) => !t.endedAt) : [];
    const oldestOpen = openRecs[0] ?? null;
    const openToolMs = oldestOpen?.startedAt ? Math.max(0, now - oldestOpen.startedAt) : 0;
    const openToolSummary = oldestOpen
      ? `${oldestOpen.title || oldestOpen.kind || oldestOpen.id}${oldestOpen.input ? `: ${String(oldestOpen.input).slice(0, 80)}` : ''}`
      : null;
    return {
      jobId: run.jobId,
      agent: run.agent,
      running: !run.endedAt,
      elapsedMs: (run.endedAt ?? now) - run.startedAt,
      idleMs: !run.endedAt ? Math.max(0, now - (run.lastSignalAt ?? run.startedAt)) : 0,
      phase: !run.endedAt ? (run.openToolCount > 0 ? 'tool' : run.lastKind || 'starting') : 'finished',
      lastTool: run.lastTool ?? null,
      lastToolInput: run.lastToolInput ?? null,
      toolCalls: run.toolCalls ?? 0,
      openTools: !run.endedAt ? (run.openToolCount ?? 0) : 0,
      openToolMs,
      openToolSummary,
      permissionsGranted: run.permissionsGranted ?? 0,
      recentTools: (run.toolTrace ?? []).slice(-15),
      chars: run.text.length,
      chunks: run.chunks,
      thinkingChars: run.thoughtChars,
      // the whole text only once the run is over: while it runs the page takes `pendingText`, and a long run's text, sent with every poll, would be megabytes
      ...(run.endedAt ? { text: run.text } : {}),
      // What is not in the transcript yet: the page shows it as the live end of the conversation.
      pendingText: run.text.slice(run.flushed),
      pendingThought: run.thought.slice(run.flushedThought).slice(-3000),
      sessionId: run.sessionId,
      logFile: run.logFile,
      metrics: metricsOf(run),
    };
  }
}
