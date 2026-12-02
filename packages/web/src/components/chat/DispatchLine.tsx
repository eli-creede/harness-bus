import { ArrowUpToLine, ChevronRight, X } from 'lucide-react';
import { CopyButton } from '@/components/ui/copy-button';
import { toast } from '@/components/ui/toast';
import { api, enc } from '@/lib/api';
import { useProject } from '@/hooks/queries';
import { runLabel, useActivity } from '@/hooks/useActivity';
import { useUi } from '@/store';
import { oneLine, took } from '@/lib/format';
import type { Item } from '@/lib/types';
import { cn } from '@/lib/utils';

type Dispatch = Extract<Item, { kind: 'dispatch' }>;

export function DispatchLine({ item, queued = false, ahead, onCancel, onPromote }: { item: Dispatch; queued?: boolean;  ahead?: number; onCancel?: () => void; onPromote?: () => void }) {
  const retry = (item.attempt ?? 1) > 1;
  const project = useUi((s) => s.project);
  const dispatcher = useProject()?.dispatcher;
  const executor = useProject()?.instances.find((m) => m.id === item.agent);
  const bg = Boolean(item.bg);
  const lost = !bg && item.state === 'run' && dispatcher != null && !dispatcher.busy;
  const waiting = item.state === 'run' && (queued || Boolean(item.queued)) && !lost;
  const live = useActivity(item.state === 'run' && !lost && !waiting ? `${project}~${item.agent}` : undefined);
  const finished = bg && item.state === 'run' && executor != null && !executor.busy && !(executor.waiting ?? 0);
  const status = finished ? '已结束，等调度器接收' : live ? runLabel(live) : '进行中…';
  const stop = async (e: { preventDefault: () => void }) => {
    e.preventDefault();
    try {
      await api('POST', `/api/agents/${enc(`${project}~${item.agent}`)}/cancel`, { jobId: item.jobId });
    } catch (err) {
      toast((err as Error).message);
    }
  };
  return (
    <details className="group -my-1 text-[12.5px] text-muted">
      <summary className="flex w-full min-w-0 cursor-pointer list-none items-center gap-1.5 py-0.5 hover:text-ink [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-3 shrink-0 transition-transform group-open:rotate-90" />
        <span className="shrink-0">派发给</span>
        <b className="shrink-0 font-mono text-xs font-semibold text-ink-2">{item.agent}</b>
        <span className="min-w-0 max-w-[40%] shrink truncate">{oneLine(item.prompt, 40)}</span>
        {retry ? (
          <span className={cn('shrink-0 rounded-sm border px-1.5 text-[11px] leading-[18px]', item.attempt === item.maxAttempts ? 'border-danger text-danger' : 'border-warn text-warn')}>
            第 {item.attempt} 次尝试{item.maxAttempts ? `（共 ${item.maxAttempts} 次）` : ''}
          </span>
        ) : null}
        {lost ? (
          <span className="shrink-0 text-danger">已中断：没有收到结果</span>
        ) : waiting ? (
          <>
            <span className="shrink-0">排队中{(ahead ?? item.ahead) ? `（前面还有 ${ahead ?? item.ahead} 个）` : ''}</span>
            {onPromote ? (
              <button
                type="button"
                aria-label="插队"
                title="插队：排到下一个"
                className="shrink-0 rounded p-0.5 hover:bg-hover hover:text-ink"
                onClick={(e) => {
                  e.preventDefault();
                  onPromote();
                }}
              >
                <ArrowUpToLine className="size-3" />
              </button>
            ) : null}
            {onCancel ? (
              <button
                type="button"
                aria-label="取消排队"
                title="取消排队"
                className="shrink-0 rounded p-0.5 hover:bg-hover hover:text-ink"
                onClick={(e) => {
                  e.preventDefault();
                  onCancel();
                }}
              >
                <X className="size-3" />
              </button>
            ) : null}
          </>
        ) : item.state === 'run' ? (
          <>
            <span className="shrink-0 text-accent">{status}</span>
            {bg && item.jobId && !finished ? (
              <button type="button" aria-label="取消这个任务" title="取消这个任务" className="shrink-0 rounded p-0.5 hover:bg-hover hover:text-ink" onClick={(e) => void stop(e)}>
                <X className="size-3" />
              </button>
            ) : null}
          </>
        ) : item.cancelled ? (
          <span className="shrink-0">已取消</span>
        ) : item.state === 'fail' ? (
          <span className="shrink-0 text-danger">失败{item.tookMs != null ? ` · 用时 ${took(item.tookMs)}` : ''}</span>
        ) : item.tookMs != null ? (
          <span className="shrink-0">用时 {took(item.tookMs)}</span>
        ) : null}
      </summary>
      <div className="mt-0.5 ml-4 grid gap-1.5 border-l border-line-2 pl-2.5">
        <div>
          <div className="flex items-center gap-1 text-[11.5px]">
            任务
            <CopyButton text={item.prompt} label="复制任务" />
          </div>
          <pre className="tint-block max-h-40">{item.prompt}</pre>
        </div>
        {lost ? (
          <div className="text-danger">服务中途停止了，这个任务没有返回结果。执行者可能已经做了一部分，请先检查文件，再决定要不要重发。</div>
        ) : null}
        {item.reply ? (
          <div>
            <div className="flex items-center gap-1 text-[11.5px]">
              {item.state === 'fail' ? '失败原因' : '回复'}
              <CopyButton text={item.reply} label="复制回复" />
            </div>
            <pre className={cn('tint-block', item.state === 'fail' ? 'bad' : 'ok')}>{item.reply}</pre>
          </div>
        ) : null}
      </div>
    </details>
  );
}
