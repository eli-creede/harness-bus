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

const TAG = /\[task [^,\]]+, attempt (\d+) of (\d+)/;

const REPORT_TAG = '【执行者回报】';

const tookOf = (s: string): number | undefined => {
  const m = /用时 (?:(\d+) 分 )?(\d+) 秒/.exec(s);
  return m ? (Number(m[1] ?? 0) * 60 + Number(m[2])) * 1000 : undefined;
};

function parseReport(text: string) {
  return text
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

function applyReport(out: Item[], said: string, at: number | undefined, next: () => string) {
  const rows = parseReport(said);
  for (const r of rows) {
    const i = out.findIndex((x) => x.kind === 'dispatch' && x.jobId === r.job);
    if (i >= 0) out[i] = { ...(out[i] as Dispatch), state: r.state, cancelled: r.cancelled, reply: r.reply.slice(0, 4000), tookMs: r.tookMs ?? (out[i] as Dispatch).tookMs };
  }
  out.push({ id: next(), kind: 'report', text: said.slice(REPORT_TAG.length).trim(), heads: rows.map((r) => r.head), at });
}

function settle(it: Dispatch, text: string, isError: boolean, details?: { attempt?: number; maxAttempts?: number; durationMs?: number; background?: boolean; jobId?: string; queued?: boolean; ahead?: number }, durationMs?: number): Dispatch {
  const tag = TAG.exec(text);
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

function fromPi(messages: PiMessage[], turns: { at: number; tookMs: number }[], next: () => string): Item[] {
  const out: Item[] = [];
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
        applyReport(out, said, msg.timestamp, next);
        turnTook = turns.find((t) => t.at === msg.timestamp)?.tookMs;
        continue;
      }
      turnTook = turns.find((t) => t.at === msg.timestamp)?.tookMs;
      out.push({ id: next(), kind: 'user', text: said, at: msg.timestamp });
    } else if (msg.role === 'assistant') {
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

export function useConversation(project: string, sel: string, member: Member | undefined, dispatcherBusy = false) {
  const qc = useQueryClient();
  const version = useUi((s) => s.conversationVersion);
  const [items, setItems] = useState<Item[]>([]);
  const [loading, setLoading] = useState(true);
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
  const refreshLiveRef = useRef<() => Promise<void>>(async () => {});
  const liveAt = useRef<number | null>(null);

  const itemsRef = useRef<Item[]>([]);
  const gen = useRef(0);
  const counter = useRef(0);
  const lastSeq = useRef(0);
  const sessionId = useRef<string | null>(null);
  const echoed = useRef<string[]>([]);
  const starts = useRef(new Map<string, number>());
  const memberRef = useRef(member);
  memberRef.current = member;

  const next = () => `i${++counter.current}`;
  const commit = () => setItems([...itemsRef.current]);
  const isDispatcher = sel === DISPATCHER;
  const memberKey = member?.key;

  const dropLive = () => {
    itemsRef.current = itemsRef.current.filter((i) => !((i.kind === 'assistant' || i.kind === 'thought') && i.live));
  };

  const pullPage = useCallback(async (): Promise<boolean> => {
    const m = memberRef.current;
    const g = gen.current;
    if (!m || !sessionId.current) return false;
    const r = await api<{ entries: TranscriptEntry[]; hasMore?: boolean }>('GET', `/api/agents/${enc(m.key)}/sessions/${enc(sessionId.current)}/transcript?limit=1000${lastSeq.current ? `&afterSeq=${lastSeq.current}` : ''}`);
    if (g !== gen.current) return false;
    if (r.entries.some((e) => e.role === 'assistant' || e.role === 'thought' || e.role === 'error')) dropLive();
    for (const e of r.entries) {
      if (e.seq <= lastSeq.current) continue;
      lastSeq.current = e.seq;
      const at0 = e.ts ? Date.parse(e.ts) : NaN;
      if (e.role === 'user' && e.jobId && Number.isFinite(at0)) starts.current.set(e.jobId, at0);
      const tookMs = e.jobId && starts.current.has(e.jobId) && Number.isFinite(at0) ? at0 - (starts.current.get(e.jobId) as number) : undefined;
      if (e.role === 'user') {
        const at = echoed.current.indexOf((e.text ?? '').trim());
        if (at >= 0) echoed.current.splice(at, 1);
        else itemsRef.current.push({ id: next(), kind: 'user', text: e.text ?? '', at: at0, note: (e.attempt ?? 1) > 1 ? `第 ${e.attempt} 次尝试` : undefined });
      } else if (e.role === 'tool') {
        const done = e.status === 'completed' || e.status === 'failed';
        const state: 'run' | 'done' | 'fail' = !done ? 'run' : e.status === 'failed' ? 'fail' : 'done';
        const at = itemsRef.current.findIndex((i) => i.kind === 'tool' && i.toolCallId === e.toolCallId);
        const output = e.output ? `${e.output}` : '';
        if (at >= 0) {
          const old = itemsRef.current[at] as Extract<Item, { kind: 'tool' }>;
          const base = e.input && (!old.detail || old.detail === '{}') ? e.input : old.detail;
          itemsRef.current[at] = { ...old, state, endedAt: done && Number.isFinite(at0) ? at0 : old.endedAt, name: e.title || old.name, detail: output ? `${base}${base ? '\n\n' : ''}— 输出 —\n${output}` : base };
        } else if (e.title || !done) itemsRef.current.push({ id: next(), kind: 'tool', name: e.title || e.kind || '工具', detail: e.input ?? output, result: false, toolCallId: e.toolCallId, state, startedAt: !done && Number.isFinite(at0) ? at0 : undefined });
      } else if (e.role === 'thought') itemsRef.current.push({ id: next(), kind: 'thought', text: e.text ?? '', chars: e.chars });
      else if (e.role === 'error') itemsRef.current.push({ id: next(), kind: 'error', text: e.error || e.text || '出错了', who: e.interrupted ? '被中断' : '出错', tookMs: e.interrupted ? undefined : tookMs });
      else if (!(e.text ?? '').trim() && itemsRef.current.some((i) => i.kind === 'assistant')) {
        const idx = itemsRef.current.map((i) => i.kind).lastIndexOf('assistant');
        const was = itemsRef.current[idx] as Extract<Item, { kind: 'user' | 'assistant' | 'error' }>;
        itemsRef.current[idx] = { ...was, tookMs: was.tookMs ?? tookMs };
      } else {
        const began = e.startedAt ? Date.parse(e.startedAt) : NaN;
        const startAt = Number.isFinite(began) ? began : e.jobId ? starts.current.get(e.jobId) : undefined;
        itemsRef.current.push({ id: next(), kind: 'assistant', text: e.text ?? '', who: m.id, tookMs: e.piece ? undefined : tookMs, at: startAt ?? at0 });
      }
    }
    commit();
    return Boolean(r.hasMore) && r.entries.length > 0;
  }, []);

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
      if (useUi.getState().viewing[m.key]) putTurn(null);
      else if (m.busy) {
        if (!turnRef.current) putTurn({ startedAt: m.activity?.startedAt ?? Date.now(), phase: '处理中' });
        await refreshLiveRef.current();
      }
    } finally {
      if (g === gen.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, sel, pull]);

  useEffect(() => {
    load().catch(() => setLoading(false));
  }, [load, version, memberKey]);

  const busy = Boolean(member?.busy);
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

  useEffect(() => {
    const t = turnRef.current;
    if (!t || t.phase === '正在发送' || Date.now() - t.startedAt < 3000) return;
    if (isDispatcher ? !dispatcherBusy : !busy) putTurn(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dispatcherBusy, busy, isDispatcher]);

  useEffect(
    () =>
      onLive((ev) => {
        if ((ev.name === 'job.started') && ev.agent === sel && !isDispatcher) return phaseOf('处理中');
        if ((ev.name === 'job.done' || ev.name === 'job.interrupted') && ev.agent === sel && !isDispatcher) {
          putTurn(null);
          return void pull().catch(() => {});
        }
        if (ev.name === 'job.done' && isDispatcher && ev.jobId) {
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
          const short = ev.agent.slice(project.length + 1);
          const at = itemsRef.current.findIndex((i) => i.kind === 'dispatch' && i.state === 'run' && i.attempt === undefined && i.agent === short);
          if (at >= 0) {
            itemsRef.current[at] = { ...(itemsRef.current[at] as Dispatch), attempt: ev.attempt, maxAttempts: ev.maxAttempts, queued: ev.queued, ahead: ev.ahead };
            commit();
          }
          return;
        }
        if (ev.name === 'job.running' && isDispatcher && ev.agent?.startsWith(`${project}~`)) {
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
          void load();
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
      const startedHere = !turnRef.current;
      if (startedHere) putTurn({ startedAt: Date.now(), phase: '正在发送' });
      try {
        if (sel === DISPATCHER) {
          const r = await api<{ disposition?: string }>('POST', `/api/dispatcher/prompt${pq(project)}`, { message: text });
          if (r?.disposition === 'queued') {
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
