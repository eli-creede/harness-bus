import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from '@/components/ui/toast';
import { api, enc, pq } from '@/lib/api';
import { onLive } from '@/lib/events';
import type { Item, Member, Session, TranscriptEntry, Turn } from '@/lib/types';
import { DISPATCHER, useUi } from '@/store';

const textOf = (c: unknown): string =>
  typeof c === 'string' ? c : Array.isArray(c) ? (c as { type?: string; text?: string }[]).map((x) => (x.type === 'text' ? (x.text ?? '') : '')).filter(Boolean).join('\n') : '';

interface PiMessage {
  stopReason?: string;
  errorMessage?: string;
  role: string;
  content?: unknown;
  toolName?: string;
  toolCallId?: string;
  isError?: boolean;
  timestamp?: number;
  durationMs?: number;
  details?: { attempt?: number; maxAttempts?: number; durationMs?: number };
}

type Dispatch = Extract<Item, { kind: 'dispatch' }>;

const argOf = (a: unknown) => (a ?? {}) as { agent?: string; prompt?: string };

/** The task tag the dispatcher tool prints after every result and error: "[task t-1, attempt 2 of 3, job j]". */
const TAG = /\[task [^,\]]+, attempt (\d+) of (\d+)/;

/** The first line of the message that brings back the answers of tasks sent without waiting (agentd/daemon/reports.mjs). */
const REPORT_TAG = '【执行者回报】';

const tookOf = (s: string): number | undefined => {
  const m = /用时 (?:(\d+) 分 )?(\d+) 秒/.exec(s);
  return m ? (Number(m[1] ?? 0) * 60 + Number(m[2])) * 1000 : undefined;
};

/** The tasks a report message answers: which job, how it ended, what came back. */
function parseReport(text: string) {
  return text
    // only a heading that is a report's own head starts a section: the reply itself may contain "### " headings
    .split(/^### (?=[^\n]* · (?:完成|失败|被用户取消|被中断|已交接)(?: · |\n|$))/m)
    .slice(1)
    .map((sec) => {
      const lines = sec.split('\n');
      const head = lines[0] ?? '';
      const tagAt = lines.findIndex((l) => /^\[task [^\]]*job [^\]]+\]/.test(l));
      const job = /job ([^\],\s]+)\]/.exec(sec)?.[1];
      const state: 'done' | 'fail' = head.includes('· 完成') || head.includes('· 已交接') ? 'done' : 'fail';
      return { job, head, state, cancelled: head.includes('取消'), reply: lines.slice(2, tagAt > 1 ? tagAt : undefined).join('\n').trim(), tookMs: tookOf(head) };
    })
    .filter((r) => r.job);
}

/** A report message arrived: it settles the dispatch lines it answers, and is shown as a line of its own. */
function applyReport(out: Item[], said: string, at: number | undefined, next: () => string) {
  const rows = parseReport(said);
  for (const r of rows) {
    const i = out.findIndex((x) => x.kind === 'dispatch' && x.jobId === r.job);
    if (i >= 0) out[i] = { ...(out[i] as Dispatch), state: r.state, cancelled: r.cancelled, reply: r.reply.slice(0, 4000), tookMs: r.tookMs ?? (out[i] as Dispatch).tookMs };
  }
  out.push({ id: next(), kind: 'report', text: said.slice(REPORT_TAG.length).trim(), heads: rows.map((r) => r.head), at });
}

/** A dispatch line once its result is in. */
function settle(it: Dispatch, text: string, isError: boolean, details?: { attempt?: number; maxAttempts?: number; durationMs?: number; background?: boolean; jobId?: string; queued?: boolean; ahead?: number }, durationMs?: number): Dispatch {
  const tag = TAG.exec(text);
  // Sent without waiting: the tool only says it went. The line stays open until the answer comes (a live event or the report).
  if (details?.background && !isError) {
    return { ...it, bg: true, jobId: details.jobId, attempt: details.attempt ?? it.attempt, maxAttempts: details.maxAttempts ?? it.maxAttempts, queued: details.queued, ahead: details.ahead };
  }
  return {
    ...it,
    state: isError ? 'fail' : 'done',
    attempt: details?.attempt ?? (tag ? Number(tag[1]) : it.attempt),
    maxAttempts: details?.maxAttempts ?? (tag ? Number(tag[2]) : it.maxAttempts),
    reply: text.slice(0, 4000),
    tookMs: details?.durationMs ?? durationMs ?? (it.startedAt ? Date.now() - it.startedAt : undefined),
  };
}

/** The dispatcher's history (pi's own message format) as view items. */
function fromPi(messages: PiMessage[], turns: { at: number; tookMs: number }[], next: () => string): Item[] {
  const out: Item[] = [];
  // How long a turn took goes under its last answer.
  let lastSay = -1;
  let turnTook: number | undefined;
  const closeTurn = () => {
    if (turnTook != null && lastSay >= 0) out[lastSay] = { ...(out[lastSay] as Extract<Item, { kind: 'user' | 'assistant' | 'error' }>), tookMs: turnTook, tookLabel: '本轮用时' };
    lastSay = -1;
    turnTook = undefined;
  };
  for (const msg of messages) {
    if (msg.role === 'user') {
      closeTurn();
      const said = textOf(msg.content);
      if (said.startsWith(REPORT_TAG)) {
        // Not something the person wrote: the answers of tasks sent earlier. They settle those lines; the dispatcher's turn on them is its own.
        applyReport(out, said, msg.timestamp, next);
        turnTook = turns.find((t) => t.at === msg.timestamp)?.tookMs;
        continue;
      }
      turnTook = turns.find((t) => t.at === msg.timestamp)?.tookMs;
      out.push({ id: next(), kind: 'user', text: said, at: msg.timestamp });
    } else if (msg.role === 'assistant') {
      // The model could not answer (wrong address, bad key, quota): say so, with where to look.
      if (msg.stopReason === 'error' && msg.errorMessage) {
        out.push({ id: next(), kind: 'error', text: `${msg.errorMessage}${/40[134]|404|not found|key|auth/i.test(msg.errorMessage) ? '\n检查「设置 → 供应商」里这个模型所在供应商的地址和 Key，点测试确认。' : ''}`, who: '模型出错', at: msg.timestamp });
        lastSay = out.length - 1;
      }
      for (const c of (msg.content ?? []) as { type: string; text?: string; name?: string; id?: string; arguments?: unknown }[]) {
        if (c.type === 'text' && c.text?.trim()) {
          out.push({ id: next(), kind: 'assistant', text: c.text, who: '调度器', at: msg.timestamp });
          lastSay = out.length - 1;
        } else if (c.type === 'toolCall' && c.name === 'agent_run') {
          const a = argOf(c.arguments);
          out.push({ id: next(), kind: 'dispatch', agent: a.agent ?? '（没写执行者）', prompt: a.prompt ?? '', state: 'run', toolCallId: c.id });
        } else if (c.type === 'toolCall') out.push({ id: next(), kind: 'tool', name: c.name ?? 'tool', detail: JSON.stringify(c.arguments ?? {}, null, 2), result: false });
      }
    } else if (msg.role === 'toolResult' && msg.toolName === 'agent_run') {
      const at = out.findIndex((i) => i.kind === 'dispatch' && i.toolCallId === msg.toolCallId);
      if (at >= 0) out[at] = settle(out[at] as Dispatch, textOf(msg.content), Boolean(msg.isError), msg.details, msg.durationMs);
    } else if (msg.role === 'toolResult') out.push({ id: next(), kind: 'tool', name: msg.toolName ?? 'tool', detail: textOf(msg.content).slice(0, 1500), result: true });
  }
  closeTurn();
  // A dispatch with no result that the conversation has moved past never came back (the daemon stopped meanwhile).
  out.forEach((it, i) => {
    if (it.kind === 'dispatch' && it.state === 'run' && !it.bg && out.slice(i + 1).some((x) => x.kind === 'user')) out[i] = { ...it, state: 'fail', reply: '没有收到结果：执行过程被中断了。' };
  });
  return out;
}

/**
 * The conversation with the selected member: the dispatcher's history plus its live stream, or an executor's
 * transcript (pulled while it works, since its tool calls and text only reach the disk).
 * Items are kept in a ref and copied to state on every change, so async callbacks never see a stale list.
 */
export function useConversation(project: string, sel: string, member: Member | undefined, dispatcherBusy = false) {
  const qc = useQueryClient();
  const version = useUi((s) => s.conversationVersion);
  const [items, setItems] = useState<Item[]>([]);
  const [loading, setLoading] = useState(true);
  /** What is going on right now (shown under the conversation): since when, and what it is doing. */
  const [turn, setTurn] = useState<Turn | null>(null);
  const turnRef = useRef<Turn | null>(null);
  const putTurn = (t: Turn | null) => {
    turnRef.current = t;
    setTurn(t);
  };
  const phaseOf = (phase: string) => {
    if (turnRef.current && turnRef.current.phase !== phase) putTurn({ ...turnRef.current, phase });
  };
  const busyRef = useRef(dispatcherBusy);
  busyRef.current = dispatcherBusy;
  const settledAt = useRef(0);
  /** `refreshLive` is a new function every render; `load` must not depend on it, or it would be re-created (and re-run) every time. */
  const refreshLiveRef = useRef<() => Promise<void>>(async () => {});
  const liveAt = useRef<number | null>(null); // when the live text began, kept across refreshes

  const itemsRef = useRef<Item[]>([]);
  const gen = useRef(0); // bumped on every reload; a late answer for an older one is dropped
  const counter = useRef(0);
  const lastSeq = useRef(0);
  const sessionId = useRef<string | null>(null);
  const echoed = useRef<string[]>([]);
  const starts = useRef(new Map<string, number>()); // job id -> when its prompt was recorded
  const memberRef = useRef(member);
  memberRef.current = member;

  const next = () => `i${++counter.current}`;
  const commit = () => setItems([...itemsRef.current]);
  const isDispatcher = sel === DISPATCHER;
  const memberKey = member?.key;

  const dropLive = () => {
    itemsRef.current = itemsRef.current.filter((i) => !((i.kind === 'assistant' || i.kind === 'thought') && i.live));
  };

  /** One page of the transcript after what is shown. True when there is more behind it. */
  const pullPage = useCallback(async (): Promise<boolean> => {
    const m = memberRef.current;
    const g = gen.current;
    if (!m || !sessionId.current) return false;
    // A page is at most 1000 entries (the server's own limit; without one it gives 200)
    const r = await api<{ entries: TranscriptEntry[]; hasMore?: boolean }>('GET', `/api/agents/${enc(m.key)}/sessions/${enc(sessionId.current)}/transcript?limit=1000${lastSeq.current ? `&afterSeq=${lastSeq.current}` : ''}`);
    if (g !== gen.current) return false;
    // What the live end of the conversation showed is now in the transcript: it is drawn again after this.
    if (r.entries.some((e) => e.role === 'assistant' || e.role === 'thought' || e.role === 'error')) dropLive();
    for (const e of r.entries) {
      if (e.seq <= lastSeq.current) continue; // an overlapping pull already took it
      lastSeq.current = e.seq;
      const at0 = e.ts ? Date.parse(e.ts) : NaN;
      if (e.role === 'user' && e.jobId && Number.isFinite(at0)) starts.current.set(e.jobId, at0);
      const tookMs = e.jobId && starts.current.has(e.jobId) && Number.isFinite(at0) ? at0 - (starts.current.get(e.jobId) as number) : undefined;
      if (e.role === 'user') {
        const at = echoed.current.indexOf((e.text ?? '').trim());
        if (at >= 0) echoed.current.splice(at, 1); // typed here and already on screen
        else itemsRef.current.push({ id: next(), kind: 'user', text: e.text ?? '', at: at0, note: (e.attempt ?? 1) > 1 ? `第 ${e.attempt} 次尝试` : undefined });
      } else if (e.role === 'tool') {
        // A tool call is recorded when it starts and again when it ends; it is drawn once and marked when the end arrives.
        const done = e.status === 'completed' || e.status === 'failed';
        const state: 'run' | 'done' | 'fail' = !done ? 'run' : e.status === 'failed' ? 'fail' : 'done';
        const at = itemsRef.current.findIndex((i) => i.kind === 'tool' && i.toolCallId === e.toolCallId);
        // What the tool was given comes with its start, what it returned with its end.
        const output = e.output ? `${e.output}` : '';
        if (at >= 0) {
          const old = itemsRef.current[at] as Extract<Item, { kind: 'tool' }>;
          // The end carries the readable title and the arguments too, for agents that only know them by then.
          const base = e.input && (!old.detail || old.detail === '{}') ? e.input : old.detail;
          itemsRef.current[at] = { ...old, state, endedAt: done && Number.isFinite(at0) ? at0 : old.endedAt, name: e.title || old.name, detail: output ? `${base}${base ? '\n\n' : ''}— 输出 —\n${output}` : base };
        } else if (e.title || !done) itemsRef.current.push({ id: next(), kind: 'tool', name: e.title || e.kind || '工具', detail: e.input ?? output, result: false, toolCallId: e.toolCallId, state, startedAt: !done && Number.isFinite(at0) ? at0 : undefined });
      } else if (e.role === 'thought') itemsRef.current.push({ id: next(), kind: 'thought', text: e.text ?? '', chars: e.chars });
      else if (e.role === 'error') itemsRef.current.push({ id: next(), kind: 'error', text: e.error || e.text || '出错了', who: e.interrupted ? '被中断' : '出错', tookMs: e.interrupted ? undefined : tookMs });
      else if (!(e.text ?? '').trim() && itemsRef.current.some((i) => i.kind === 'assistant')) {
        // The run ended on a tool call: no text of its own, but it says how long the run took.
        const idx = itemsRef.current.map((i) => i.kind).lastIndexOf('assistant');
        const was = itemsRef.current[idx] as Extract<Item, { kind: 'user' | 'assistant' | 'error' }>;
        itemsRef.current[idx] = { ...was, tookMs: was.tookMs ?? tookMs };
      } else {
        const began = e.startedAt ? Date.parse(e.startedAt) : NaN;
        // Older entries have no start of their own: the run's start is the nearest thing.
        const startAt = Number.isFinite(began) ? began : e.jobId ? starts.current.get(e.jobId) : undefined;
        itemsRef.current.push({ id: next(), kind: 'assistant', text: e.text ?? '', who: m.id, tookMs: e.piece ? undefined : tookMs, at: startAt ?? at0 });
      }
    }
    commit();
    return Boolean(r.hasMore) && r.entries.length > 0;
  }, []);

  /**
   * The whole transcript after what is shown, page by page. A conversation of hundreds of entries used to show only its first
   * 200: it ended on a tool call that had begun and whose end was on the next page, shown as running for hours.
   */
  const pull = useCallback(async () => {
    const g = gen.current;
    while (await pullPage()) if (g !== gen.current) return;
  }, [pullPage]);

  const load = useCallback(async () => {
    const g = ++gen.current;
    lastSeq.current = 0;
    sessionId.current = null;
    itemsRef.current = [];
    starts.current.clear();
    putTurn(null);
    setLoading(true);
    try {
      if (!project) return commit();
      if (sel === DISPATCHER) {
        const r = await api<{ messages: PiMessage[]; turns?: { at: number; tookMs: number }[] }>('GET', `/api/dispatcher/messages${pq(project)}`);
        if (g !== gen.current) return;
        itemsRef.current = fromPi(r.messages, r.turns ?? [], next);
        // A turn that is running now (the page was opened or reloaded in the middle of it): its clock starts at the message.
        if (busyRef.current && Date.now() - settledAt.current > 3000) {
          const lastUser = [...r.messages].reverse().find((m) => m.role === 'user');
          if (!turnRef.current) putTurn({ startedAt: lastUser?.timestamp ?? Date.now(), phase: '处理中' });
        }
        return commit();
      }
      const m = memberRef.current;
      if (!m) return commit();
      // The transcript is on disk, so showing it must not start the process: use the remembered session.
      sessionId.current = useUi.getState().viewing[m.key] ?? m.preferSession;
      if (!sessionId.current && m.alive) {
        const { sessions } = await api<{ sessions: Session[] }>('GET', `/api/agents/${enc(m.key)}/sessions`);
        if (g !== gen.current) return;
        sessionId.current = sessions.find((s) => s.active)?.sessionId ?? sessions[0]?.sessionId ?? null;
      }
      if (!sessionId.current) return commit();
      await pull();
      // Working now: show what it has said and thought so far at once, not after the first tick.
      if (useUi.getState().viewing[m.key]) putTurn(null); // another conversation than the one that is working: nothing here is "in progress"
      else if (m.busy) {
        if (!turnRef.current) putTurn({ startedAt: m.activity?.startedAt ?? Date.now(), phase: '处理中' });
        await refreshLiveRef.current();
      }
    } finally {
      if (g === gen.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, sel, pull]);

  // Reload when the member changes, the project changes, or a session was switched somewhere else.
  useEffect(() => {
    load().catch(() => setLoading(false));
  }, [load, version, memberKey]);

  // While an executor works: its transcript, and the live end of the conversation (what it has said and thought that
  // is not in the transcript yet). The live end is ONE place that is replaced every time: it used to be added again
  // whenever a tool call had been put after it, which showed the whole text over and over.
  const busy = Boolean(member?.busy);
  // Looking at another conversation than the executor's own: what it says live is not this one's, so nothing live is drawn.
  const viewingOther = useUi((s) => (member ? s.viewing[member.key] : undefined)) != null;
  async function refreshLive() {
    const key = memberRef.current?.key;
    if (!key || viewingOther) return;
    const g = gen.current;
    await pull();
    const tail = await api<{ running?: boolean; pendingText?: string; text?: string; pendingThought?: string }>('GET', `/api/agents/${enc(key)}/tail`);
    if (g !== gen.current) return;
    dropLive();
    const thought = (tail.pendingThought ?? '').trim();
    // `pendingText` is only what is not in the transcript yet; an older daemon has just `text`, the whole run.
    const text = (tail.running ? (tail.pendingText ?? tail.text ?? '') : '').trim();
    if (tail.running && thought) itemsRef.current.push({ id: next(), kind: 'thought', text: thought, live: true });
    if (text) {
      liveAt.current ??= Date.now();
      itemsRef.current.push({ id: next(), kind: 'assistant', text, who: memberRef.current?.id, live: true, at: liveAt.current });
    } else liveAt.current = null;
    commit();
  }
  refreshLiveRef.current = refreshLive;
  useEffect(() => {
    if (isDispatcher || !busy || !memberKey || viewingOther) return;
    void refreshLive().catch(() => {});
    const t = setInterval(() => void refreshLive().catch(() => {}), 1500);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDispatcher, busy, memberKey, pull, viewingOther]);

  // The turn is over when the server says nobody is working any more (the events normally say so first).
  useEffect(() => {
    const t = turnRef.current;
    if (!t || t.phase === '正在发送' || Date.now() - t.startedAt < 3000) return;
    if (isDispatcher ? !dispatcherBusy : !busy) putTurn(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dispatcherBusy, busy, isDispatcher]);

  // Live events: the dispatcher's stream, and "an executor's job finished".
  useEffect(
    () =>
      onLive((ev) => {
        if ((ev.name === 'job.started') && ev.agent === sel && !isDispatcher) return phaseOf('处理中');
        if ((ev.name === 'job.done' || ev.name === 'job.interrupted') && ev.agent === sel && !isDispatcher) {
          putTurn(null);
          return void pull().catch(() => {});
        }
        if (ev.name === 'job.done' && isDispatcher && ev.jobId) {
          // A task sent without waiting came back: its line settles now, before the dispatcher has taken the report.
          const at = itemsRef.current.findIndex((i) => i.kind === 'dispatch' && i.bg && i.jobId === ev.jobId);
          if (at >= 0) {
            const was = itemsRef.current[at] as Dispatch;
            const outcome = ev.metrics?.outcome ?? ev.result?.metrics?.outcome;
            itemsRef.current[at] = { ...was, state: ev.error ? 'fail' : 'done', cancelled: outcome === 'cancelled', reply: (ev.error ?? ev.result?.text ?? '').slice(0, 4000), tookMs: ev.result?.metrics?.durationMs ?? ev.metrics?.durationMs ?? was.tookMs, queued: false };
            commit();
          }
          return;
        }
        if (ev.name === 'job.started' && isDispatcher && ev.attempt && ev.agent?.startsWith(`${project}~`)) {
          // The attempt number is known as soon as the run starts: put it on the line that is waiting for it.
          const short = ev.agent.slice(project.length + 1);
          const at = itemsRef.current.findIndex((i) => i.kind === 'dispatch' && i.state === 'run' && i.attempt === undefined && i.agent === short);
          if (at >= 0) {
            itemsRef.current[at] = { ...(itemsRef.current[at] as Dispatch), attempt: ev.attempt, maxAttempts: ev.maxAttempts, queued: ev.queued, ahead: ev.ahead };
            commit();
          }
          return;
        }
        if (ev.name === 'job.running' && isDispatcher && ev.agent?.startsWith(`${project}~`)) {
          // A task that waited behind another has really started: the oldest waiting line of that executor.
          const short = ev.agent.slice(project.length + 1);
          const at = itemsRef.current.findIndex((i) => i.kind === 'dispatch' && i.state === 'run' && i.queued && i.agent === short);
          if (at >= 0) {
            itemsRef.current[at] = { ...(itemsRef.current[at] as Dispatch), queued: false };
            commit();
          }
          return;
        }
        if (ev.name !== 'dispatcher.event' || !isDispatcher || ev.project !== project) return;
        const d = ev.data ?? {};
        if (d.type === 'dispatcher_notice') {
          toast(d.kind === 'tool_call_as_text' ? '调度器的模型把工具调用写成了普通文字（没有执行），已中断这一轮并让它重发' : '调度器的模型连续把工具调用写成文字，不再自动重试：换个模型试试');
          return;
        }
        // What the dispatcher is doing, from what it reports: shown under the conversation with the time since the message.
        if (d.type === 'agent_start' && !turnRef.current) putTurn({ startedAt: Date.now(), phase: '思考中' });
        else if (d.type === 'agent_start' || d.type === 'turn_start' || d.type === 'message_start') phaseOf('思考中');
        // A report (or a notice) starts a turn of the dispatcher without this page having sent anything: show it now, not after a reload.
        if (d.type === 'message_start' && d.message?.role === 'user') {
          const said = textOf(d.message.content);
          if (said.startsWith(REPORT_TAG)) {
            const text = said.slice(REPORT_TAG.length).trim();
            if (!itemsRef.current.some((i) => i.kind === 'report' && i.text === text)) {
              applyReport(itemsRef.current, said, d.message.timestamp ?? Date.now(), next);
              commit();
            }
            return;
          }
        } else if (d.type === 'message_start' && d.truncated) {
          // too big to carry (a long report): read the conversation again
          void load();
          return;
        }
        else if (d.type === 'message_update') phaseOf(d.kind === 'text_delta' ? '正在回复' : d.kind === 'thinking_delta' ? '思考中' : (turnRef.current?.phase ?? ''));
        else if (d.type === 'tool_execution_start') phaseOf(d.toolName === 'agent_run' ? `等待 ${argOf(d.args).agent ?? '执行者'} 的结果` : `正在使用 ${d.toolName ?? '工具'}`);
        else if (d.type === 'tool_execution_end') phaseOf('思考中');
        else if (d.type === 'agent_settled' || d.type === 'dispatcher_exit') {
          settledAt.current = Date.now();
          putTurn(null);
        }
        const last = itemsRef.current.at(-1);
        if (d.type === 'message_update' && d.kind === 'text_delta') {
          if (last?.kind === 'assistant' && last.live) itemsRef.current[itemsRef.current.length - 1] = { ...last, text: last.text + (d.delta ?? '') };
          else itemsRef.current.push({ id: next(), kind: 'assistant', text: d.delta ?? '', who: '调度器', live: true, at: Date.now() });
        } else if (d.type === 'tool_execution_start') {
          if (last?.kind === 'assistant') itemsRef.current[itemsRef.current.length - 1] = { ...last, live: false };
          if (d.toolName === 'agent_run') {
            const a = argOf(d.args);
            itemsRef.current.push({ id: next(), kind: 'dispatch', agent: a.agent ?? '（没写执行者）', prompt: a.prompt ?? '', state: 'run', toolCallId: d.toolCallId, startedAt: Date.now() });
          } else itemsRef.current.push({ id: next(), kind: 'tool', name: d.toolName ?? 'tool', detail: JSON.stringify(d.args ?? {}, null, 2), result: false });
        } else if (d.type === 'tool_execution_end' && d.result && d.toolName === 'agent_run') {
          const text = textOf(d.result.content ?? d.result);
          let at = itemsRef.current.findIndex((i) => i.kind === 'dispatch' && d.toolCallId && i.toolCallId === d.toolCallId);
          if (at < 0) at = itemsRef.current.findIndex((i) => i.kind === 'dispatch' && i.state === 'run');
          if (at >= 0) itemsRef.current[at] = settle(itemsRef.current[at] as Dispatch, text, Boolean(d.isError), d.result.details);
        } else if (d.type === 'tool_execution_end' && d.result) {
          itemsRef.current.push({ id: next(), kind: 'tool', name: d.toolName ?? 'tool', detail: textOf(d.result.content ?? d.result).slice(0, 1500), result: true });
        } else if (d.type === 'agent_settled') {
          void load(); // settle on the canonical history
          return;
        } else if (d.type === 'dispatcher_exit') {
          toast(`调度器进程退出（code ${d.code}）`);
          return;
        } else return;
        commit();
      }),
    [sel, isDispatcher, project, pull, load],
  );

  const send = useCallback(
    async (text: string) => {
      const mine = next();
      itemsRef.current.push({ id: mine, kind: 'user', text, at: Date.now() });
      commit();
      const mark = (patch: Partial<Extract<Item, { kind: 'user' | 'assistant' | 'error' }>>) => {
        itemsRef.current = itemsRef.current.map((i) => (i.id === mine ? ({ ...i, ...patch } as Item) : i));
        commit();
      };
      // The clock starts when the message is sent; a turn that is already running keeps its own.
      const startedHere = !turnRef.current;
      if (startedHere) putTurn({ startedAt: Date.now(), phase: '正在发送' });
      try {
        if (sel === DISPATCHER) {
          const r = await api<{ disposition?: string }>('POST', `/api/dispatcher/prompt${pq(project)}`, { message: text });
          if (r?.disposition === 'queued') {
            // It waits behind the turn that is running: shown in the queue under the conversation, and in the
            // conversation itself once its turn comes.
            itemsRef.current = itemsRef.current.filter((i) => i.id !== mine);
            commit();
          } else {
            mark({ ack: true });
            if (startedHere) phaseOf('已收到，开始处理');
          }
        } else {
          echoed.current.push(text);
          const targetSession = useUi.getState().viewing[sel] || undefined;
          await api('POST', `/api/agents/${enc(sel)}/run`, { prompt: text, sessionId: targetSession });
          mark({ ack: true });
          if (startedHere) phaseOf('已收到，开始处理');
        }
      } catch (e) {
        if (startedHere) putTurn(null);
        throw e;
      }
      await qc.invalidateQueries({ queryKey: ['projects'] });
    },
    [sel, project, qc],
  );

  return { items, loading, send, turn };
}
