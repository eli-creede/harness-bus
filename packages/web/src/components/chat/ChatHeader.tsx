import { useQueryClient } from '@tanstack/react-query';
import { BookMarked, SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { ContextRing } from '@/components/ui/context-ring';
import { IconButton } from '@/components/ui/icon-button';
import { Spinner } from '@/components/ui/spinner';
import { Tag } from '@/components/ui/tag';
import { toast } from '@/components/ui/toast';
import { useCatalog, useDispatcherModels, useExecutorSessions, useProviderName, useSelectedMember } from '@/hooks/queries';
import { useActivity } from '@/hooks/useActivity';
import { api, enc, pq } from '@/lib/api';
import { memberLlm, modelLabel, took } from '@/lib/format';
import { DISPATCHER, useUi } from '@/store';

/** The two drawers' buttons, at the right end of the header. */
function PanelButtons() {
  const drawer = useUi((s) => s.drawer);
  const setDrawer = useUi((s) => s.setDrawer);
  const core = useUi((s) => s.core);
  const setCore = useUi((s) => s.setCore);
  return (
    <>
      <IconButton label="规格库" size="icon" aria-pressed={core} className={core ? 'bg-hover text-ink' : undefined} onClick={() => setCore(!core)}>
        <BookMarked className="size-4" />
      </IconButton>
      <IconButton label="设置" size="icon" aria-pressed={drawer} className={drawer ? 'bg-hover text-ink' : undefined} onClick={() => setDrawer(!drawer)}>
        <SlidersHorizontal className="size-4" />
      </IconButton>
    </>
  );
}

export function ChatHeader() {
  const qc = useQueryClient();
  const { project, member, isDispatcher } = useSelectedMember();
  const { data: models } = useDispatcherModels(project?.id ?? '', isDispatcher);
  const { data: catalog } = useCatalog(member?.type);
  const providerName = useProviderName();
  const [starting, setStarting] = useState(false);
  const [clearingQueue, setClearingQueue] = useState(false);
  const creating = useUi((s) => Boolean(s.creatingSession[isDispatcher ? DISPATCHER : (member?.key ?? '')]));
  const live = useActivity(!isDispatcher && member?.busy ? member.key : undefined);
  // The conversation on screen: the executor's own, or one being looked at while it works in another.
  const viewingId = useUi((s) => (member ? s.viewing[member.key] : undefined));
  const looking = Boolean(member && viewingId && viewingId !== member.preferSession);
  const { data: sessions } = useExecutorSessions(member?.key ?? '', looking);
  const sessionName = !member
    ? null
    : looking
      ? (() => {
          const s = sessions?.find((x) => x.sessionId === viewingId);
          return s?.label || s?.title || `未命名 ${viewingId!.slice(0, 8)}`;
        })()
      : member.sessionLabel || (member.preferSession ? `未命名 ${member.preferSession.slice(0, 8)}` : null);

  if (!project) {
    return (
      <header className="flex min-h-[52px] items-center justify-between px-6 py-2.5">
        <h1 className="m-0 text-[15px] font-semibold">agentd</h1>
        <div className="flex items-center gap-1">
          <PanelButtons />
        </div>
      </header>
    );
  }

  const d = project.dispatcher;
  const busy = isDispatcher ? d?.busy : member?.busy;
  const alive = isDispatcher ? d?.alive : member?.alive;
  const context = isDispatcher ? d?.context : member?.context;
  const waitingCount = isDispatcher ? (d?.queued?.length ?? 0) : (member?.waiting ?? 0);
  const llm = isDispatcher && d?.provider
    ? { text: `${providerName(d.provider.id)} · ${d.provider.model}`, faint: false }
    : isDispatcher
    ? { text: (() => { const x = models?.models.find((y) => y.value === models.current); return x ? modelLabel(x.value, x.name) : (models?.current ?? null); })(), faint: !models?.current }
    : member
      ? memberLlm(member, catalog, providerName)
      : { text: null, faint: true };

  let state = creating ? '初始化新会话中…' : member?.unstable ? '不稳定：最近多次被强制结束，已暂停派活' : busy ? (live ? `工作中 · 已用时 ${took(live.elapsedMs)}` : '工作中') : member?.interrupted ? '上次任务因服务重启被中断，可能只做了一半，请先检查文件' : alive ? '待命' : member?.lastError ? `启动失败：${member.lastError.slice(0, 80)}` : '未启动，发消息时才会启动';

  const clearQueue = async () => {
    setClearingQueue(true);
    try {
      if (isDispatcher) await api('POST', `/api/dispatcher/queue/clear${pq(project.id)}`);
      else if (member) await api('POST', `/api/agents/${enc(member.key)}/queue/clear`);
      toast('已清空排队任务');
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setClearingQueue(false);
      await qc.invalidateQueries({ queryKey: ['projects'] });
    }
  };

  const retry = async () => {
    if (!member) return;
    setStarting(true);
    try {
      await api('POST', `/api/agents/${enc(member.key)}/start`);
    } catch (e) {
      toast((e as Error).message);
    }
    setStarting(false);
    await qc.invalidateQueries({ queryKey: ['projects'] });
  };

  const recover = async () => {
    if (!member) return;
    try {
      await api('POST', `/api/agents/${enc(member.key)}/recover`);
    } catch (e) {
      toast((e as Error).message);
    }
    await qc.invalidateQueries({ queryKey: ['projects'] });
  };

  return (
    <header className="flex min-h-[52px] items-center justify-between gap-4 px-6 py-2.5">
      <div className="flex min-w-0 items-center gap-2.5">
        <h1 className="m-0 text-[15px] font-semibold whitespace-nowrap">{isDispatcher ? '调度器' : (member?.id ?? '')}</h1>
        <Tag type={isDispatcher ? 'pi' : (member?.type ?? '')} llm={llm.text} faint={llm.faint} />
        {!isDispatcher && sessionName ? (
          <span className={`min-w-0 truncate rounded-md border px-2 py-0.5 text-[12.5px] ${looking ? 'border-accent text-accent' : 'border-line text-ink-2'}`} title={`会话：${sessionName}${looking ? '（查看中，执行者不在这个会话里）' : ''}`}>
            会话：{sessionName}
            {looking ? '（查看中）' : ''}
          </span>
        ) : null}
      </div>
      <div className="flex min-w-0 items-center gap-2.5">
        <ContextRing c={context} />
        <span className="inline-flex min-w-0 items-center gap-1.5 truncate text-[12.5px] text-muted">
          {creating || starting ? <Spinner /> : null}
          {starting ? '正在启动…' : state}
        </span>
        {waitingCount > 0 ? (
          <Button size="sm" disabled={clearingQueue} onClick={() => void clearQueue()}>
            清空排队（{waitingCount}）
          </Button>
        ) : null}
        {member?.unstable ? <Button onClick={() => void recover()}>恢复</Button> : null}
        {member && !alive && member.lastError ? (
          <Button disabled={starting} onClick={() => void retry()}>
            重试启动
          </Button>
        ) : null}
        <div className="flex items-center gap-1">
          <PanelButtons />
        </div>
      </div>
    </header>
  );
}
