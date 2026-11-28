/**
 * What an agent's `session/update` messages add up to, for the run that is going on: the text it says, its reasoning, the
 * tool calls (each followed from start to end), the context it uses. It writes the transcript in the order things
 * happened and tells the front ends the run is alive. It knows nothing about processes or JSON-RPC: it is fed updates.
 */

import { appendLog } from './log-writer.mjs';
import { TOOL_CALL_AS_TEXT } from '../../base/index.mjs';
import { appendEntry } from '../../records/index.mjs';
import { inputText, outputText } from '../tool-text.mjs';
import { entry, noteSession, saved } from '../store.mjs';

const finished = (status) =>
  status === 'completed' || status === 'failed' || status === 'cancelled' || status === 'canceled' || status === 'error' || status === 'done';

export class RunTracker {
  /** `getRun()` is the run that is going on (or null). */
  constructor({ name, getRun, getContextSize = null, isCompacting = null, onAutoCompact = null }) {
    this.name = name;
    this.getRun = getRun;
    this.getContextSize = getContextSize;
    this.isCompacting = isCompacting;
    this.onAutoCompact = onAutoCompact;
    /** Set by the front end: receives (jobId, progressPayload). */
    this.sink = null;
    /** Any update is a sign of life; open tool calls mean the agent is waiting on something. */
    this.lastSignal = Date.now();
    this.openTools = new Set();
    this.lastProgressAt = 0;
    /** What the agent said in the current prompt, as the caller gets it back. */
    this.streamedText = '';
    /** What the agent did last in this prompt: 'text' (it said something), 'thought', or 'tool'. A turn that ends on a thought or a tool result never gave its answer. */
    this.lastKind = null;
    /** Where in the text the last request for it to go on was made: what it said before is not judged again. */
    this.textMark = 0;
    /** The latest context figures the agent reported, and the conversation they are for. */
    this.lastUsage = null;
  }

  /** A prompt begins: silence is counted from now, nothing is open. */
  begin() {
    this.lastSignal = Date.now();
    this.openTools.clear();
  }

  /** How long the agent has said nothing, and whether it is waiting on a tool (which is not silence). */
  quiet() {
    return { forMs: Date.now() - this.lastSignal, waitingOnTool: this.openTools.size > 0 };
  }

  /** The tool calls that are open, for a message: the command or title of each, shortened. */
  openToolText() {
    const run = this.getRun();
    return [...this.openTools]
      .map((id) => {
        const t = run?.tools?.get(id);
        return String(t?.input || t?.title || id).replace(/\s+/g, ' ').slice(0, 160);
      })
      .join('; ');
  }

  /** Record an auto-answered `session/request_permission` so activity timestamps and traces stay fresh. */
  onPermission({ toolCallId = null, optionId = null, outcome = 'selected' } = {}) {
    this.lastSignal = Date.now();
    const run = this.getRun();
    if (!run) return;
    run.lastSignalAt = this.lastSignal;
    run.permissionsGranted = (run.permissionsGranted ?? 0) + (outcome === 'selected' ? 1 : 0);
    if (toolCallId) {
      const rec = run.tools?.get(toolCallId);
      if (rec) {
        rec.permission = optionId ?? outcome;
        rec.approvedAt = this.lastSignal;
      }
    }
  }

  /**
   * Whether the turn that just ended is really over: null when it is, else why not. `no_final`: it ended on a thought or a tool
   * result, with no message after it (some models answer with nothing at all after a tool, or after thinking). `tool_as_text`: its
   * last message is a tool call written out as text, which runs nothing.
   */
  unfinished() {
    if (this.lastKind === 'text') return TOOL_CALL_AS_TEXT.test(this.streamedText.slice(Math.max(this.textMark, this.streamedText.length - 600))) ? 'tool_as_text' : null;
    return 'no_final';
  }

  /** One `session/update`; `sessionId` is the conversation it belongs to. */
  onUpdate(u, sessionId = null) {
    this._noteSignal(u);
    if (u.sessionUpdate === 'agent_message_chunk' && u.content?.text) this.lastKind = 'text';
    else if (u.sessionUpdate === 'agent_thought_chunk' && u.content?.text) this.lastKind = 'thought';
    else if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') this.lastKind = 'tool';
    const run = this.getRun();
    if (run) {
      run.lastSignalAt = this.lastSignal;
      run.lastKind = this.lastKind;
      run.openToolCount = this.openTools.size;
    }
    const isTool = u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update';
    if (run && isTool) {
      const done = finished(u.status);
      const shortIn = inputText(u.rawInput);
      const clippedIn = shortIn ? String(shortIn).replace(/\s+/g, ' ').trim().slice(0, 160) : null;
      if (u.toolCallId) {
        let rec = run.tools.get(u.toolCallId);
        if (!rec) {
          rec = { id: u.toolCallId, title: u.title ?? u.kind ?? null, kind: u.kind ?? null, status: u.status ?? 'in_progress', input: clippedIn, startedAt: Date.now(), endedAt: null };
          run.tools.set(u.toolCallId, rec);
          run.toolTrace ??= [];
          run.toolTrace.push(rec);
          if (run.toolTrace.length > 40) run.toolTrace.shift();
        } else {
          if (u.title && !done && !u.title.endsWith('…')) rec.title = u.title;
          else if (!rec.title && u.title) rec.title = u.title;
          if (u.kind && !rec.kind) rec.kind = u.kind;
          if (clippedIn && !rec.input) rec.input = clippedIn;
          if (u.status) rec.status = u.status;
          if (done && !rec.endedAt) rec.endedAt = Date.now();
        }
        if (rec.input) run.lastToolInput = rec.input;
      } else if (u.sessionUpdate === 'tool_call') {
        run.anonToolCalls = (run.anonToolCalls ?? 0) + 1;
        const rec = { id: `anon-${run.anonToolCalls}`, title: u.title ?? u.kind ?? null, kind: u.kind ?? null, status: u.status ?? 'started', input: clippedIn, startedAt: Date.now(), endedAt: done ? Date.now() : null };
        run.toolTrace ??= [];
        run.toolTrace.push(rec);
        if (run.toolTrace.length > 40) run.toolTrace.shift();
        if (clippedIn) run.lastToolInput = clippedIn;
      }
      run.toolCalls = run.tools.size + (run.anonToolCalls ?? 0);
      if (u.sessionUpdate === 'tool_call' || (!run.lastTool && (u.title || u.kind))) {
        run.lastTool = u.title ?? u.kind ?? null;
      }
      this.progress(run, u.sessionUpdate === 'tool_call');
    }

    if (u.sessionUpdate === 'agent_message_chunk' && u.content?.text) {
      this.streamedText += u.content.text;
      this._text(u.content.text);
      return;
    }
    // Reasoning is not answer text, but it is the only sign of life some agents give during long think phases.
    if (u.sessionUpdate === 'agent_thought_chunk' && u.content?.text) {
      this._thought(u.content.text);
      return;
    }
    if (u.sessionUpdate === 'usage_update') {
      const sid = sessionId ?? run?.sessionId ?? null;
      const configuredSize = this.getContextSize?.() ?? null;
      const prev =
        (sid && this.lastUsage?.sessionId === sid ? this.lastUsage : null) ??
        (sid ? saved(this.name, sid)?.context : null) ??
        (!sid ? run?.context : null);
      if (run) {
        if (u.cost) run.cost = u.cost;
        if (u.tokens) run.tokens = u.tokens;
      }
      const rawUsed = u.used != null ? Number(u.used) : null;
      const hasPositiveUsed = Number.isFinite(rawUsed) && rawUsed > 0;
      // Ignore transient 0 / null usage reports when a positive context figure already exists for this session
      // (e.g. Claude emitting intermediate 0-usage updates between sub-steps), or before any tokens are used.
      if (!hasPositiveUsed) {
        if (prev?.used > 0) {
          const size = configuredSize ?? u.size ?? prev.size ?? null;
          const ctx = {
            used: prev.used,
            size,
            percent: size ? +((prev.used / size) * 100).toFixed(1) : prev.percent ?? null,
          };
          if (run) run.context = ctx;
          this.lastUsage = { ...ctx, cost: u.cost ?? this.lastUsage?.cost ?? null, tokens: u.tokens ?? this.lastUsage?.tokens ?? null, sessionId: sid };
        }
        return;
      }
      const size = configuredSize ?? u.size ?? prev?.size ?? null;
      const ctx = {
        used: rawUsed,
        size,
        percent: size ? +((rawUsed / size) * 100).toFixed(1) : null,
      };
      // Detect internal CLI auto-compaction within the same session (e.g. Codex 220K -> 43K, DSH 125K -> 57K)
      // when agentd itself is not running an explicit compaction command.
      if (
        sid &&
        !this.isCompacting?.() &&
        prev?.used >= 40_000 &&
        rawUsed <= prev.used * 0.65 &&
        prev.used - rawUsed >= 25_000
      ) {
        const e = entry(this.name, sid);
        if (!(e.compactedAt && Date.now() - e.compactedAt < 10_000)) {
          const compactions = (e.compactions ?? 0) + 1;
          noteSession(this.name, sid, { compactions, compactedAt: Date.now(), lastCompactUsed: prev.used });
          this.onAutoCompact?.({ agent: this.name, sessionId: sid, before: prev, after: ctx, threshold: null, compactions });
        }
      }
      if (run) run.context = ctx;
      // Kept with its conversation: the process serves several, and a figure from one is not how full another is.
      this.lastUsage = { ...ctx, cost: u.cost ?? null, tokens: u.tokens ?? null, sessionId: sid };
      // Kept at once, not only when a run ends: a run that never ends well (stopped, failed) would leave an idle executor with no figure.
      if (sid && ctx.percent != null) noteSession(this.name, sid, { context: ctx });
      return;
    }
    if (run?.sessionId && isTool) this._tool(run, u);
  }

  _noteSignal(u) {
    this.lastSignal = Date.now();
    const id = u.toolCallId ?? null;
    if (u.sessionUpdate === 'tool_call' && id && !finished(u.status)) this.openTools.add(id);
    else if (u.sessionUpdate === 'tool_call_update' && id) {
      if (finished(u.status)) this.openTools.delete(id);
      else if (u.status === 'in_progress' || u.status === 'pending') this.openTools.add(id);
    }
  }

  /**
   * A tool call goes into the transcript when it starts and again when it ends. Some agents send the arguments and a
   * readable title only in later updates, so each call is followed from its start: the latest title (not a
   * placeholder) and the first arguments that are not empty.
   */
  _tool(run, u) {
    const done = finished(u.status);
    let tool = null;
    if (u.toolCallId) {
      tool = run.tools.get(u.toolCallId) ?? {};
      if (u.title && !done && !u.title.endsWith('…')) tool.title = u.title;
      else if (!tool.title && u.title && u.sessionUpdate === 'tool_call') tool.title = u.title;
      const input = inputText(u.rawInput);
      if (input) tool.input = input;
      run.tools.set(u.toolCallId, tool);
    }
    if (u.sessionUpdate === 'tool_call') {
      this.flushPieces(run);
      appendEntry(this.name, run.sessionId, {
        role: 'tool',
        jobId: run.jobId,
        toolCallId: u.toolCallId ?? null,
        title: tool?.title ?? u.title ?? null,
        kind: u.kind ?? null,
        status: u.status ?? 'started',
        input: tool?.input ?? null,
      });
    } else if (done) {
      appendEntry(this.name, run.sessionId, {
        role: 'tool',
        jobId: run.jobId,
        toolCallId: u.toolCallId ?? null,
        title: tool?.title ?? null,
        kind: u.kind ?? null,
        status: u.status,
        input: tool?.input ?? null,
        output: outputText(u),
      });
    }
  }

  /** Append a streamed chunk to the run and push progress upstream. */
  _text(text) {
    const run = this.getRun();
    if (!run) return;
    if (run.firstChunkAt == null) run.firstChunkAt = Date.now();
    if (run.segAt == null) run.segAt = Date.now();
    run.text += text;
    run.chunks += 1;
    if (run.logFile) appendLog(run.logFile, text);
    this.progress(run);
  }

  /** Reasoning text: counted for progress and kept (shortened) for the transcript, never returned as output. */
  _thought(text) {
    const run = this.getRun();
    if (!run) return;
    if (run.firstChunkAt == null) run.firstChunkAt = Date.now();
    if (run.thoughtAt == null) run.thoughtAt = Date.now();
    run.thoughtChars += text.length;
    if (run.thought.length < 20_000) run.thought += text;
    this.progress(run);
  }

  /**
   * Tell the front ends the run is alive: at most twice a second, or at once with `force`. Besides the sizes it says
   * which tool is running, so a long task with no text yet does not look hung.
   */
  progress(run, force = false) {
    const now = Date.now();
    if (!this.sink || (!force && now - this.lastProgressAt < 500)) return;
    this.lastProgressAt = now;
    this.sink(run.jobId, {
      agent: this.name,
      chars: run.text.length,
      thinkingChars: run.thoughtChars,
      elapsedMs: now - run.startedAt,
      tool: run.lastTool ?? null,
      toolCalls: run.toolCalls ?? 0,
      openTools: this.openTools.size,
    });
  }

  /**
   * Write what the agent has said and thought since the last piece into the transcript, as pieces of their own. Done when
   * a tool call starts and when the run ends, so text, reasoning and tool calls come out in the order they happened.
   */
  flushPieces(run, extra = {}) {
    if (!run?.sessionId) return;
    const iso = (ms) => (ms ? new Date(ms).toISOString() : undefined);
    const thought = run.thought.slice(run.flushedThought).trim();
    if (thought) {
      appendEntry(this.name, run.sessionId, { role: 'thought', jobId: run.jobId, text: thought.slice(0, 12_000), chars: thought.length, startedAt: iso(run.thoughtAt) });
    }
    run.flushedThought = run.thought.length;
    run.thoughtAt = null;
    const text = run.text.slice(run.flushed).trim();
    if (text) {
      appendEntry(this.name, run.sessionId, { role: 'assistant', jobId: run.jobId, piece: true, text, startedAt: iso(run.segAt), ...extra });
    }
    run.flushed = run.text.length;
    run.segAt = null;
  }

  /** Close any tool calls left open when a run fails or aborts, so the transcript never shows a forever-running tool. */
  closeOpenTools(run, detail = null) {
    if (!run?.sessionId || !this.openTools.size) return;
    for (const toolCallId of [...this.openTools]) {
      const tool = run.tools?.get(toolCallId);
      appendEntry(this.name, run.sessionId, {
        role: 'tool',
        jobId: run.jobId,
        toolCallId,
        title: tool?.title ?? null,
        kind: null,
        status: 'failed',
        input: tool?.input ?? null,
        output: detail ? `中断：${String(detail).slice(0, 240)}` : '中断',
      });
    }
    this.openTools.clear();
  }
}
