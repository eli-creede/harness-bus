import { ChevronRight } from 'lucide-react';
import { CopyButton } from '@/components/ui/copy-button';
import { clock } from '@/lib/format';
import type { Item } from '@/lib/types';

type Report = Extract<Item, { kind: 'report' }>;

const chipOf = (head: string) =>
  head.includes('· 完成') || head.includes('· 已交接') ? 'border-ok-line bg-ok-bg text-ok' : head.includes('取消') ? 'border-line bg-code text-muted' : 'border-bad-line bg-bad-bg text-danger';

export function ReportLine({ item }: { item: Report }) {
  return (
    <details className="group -my-1 text-[12.5px] text-muted">
      <summary className="flex w-full min-w-0 cursor-pointer list-none items-center gap-1.5 py-0.5 hover:text-ink [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-3 shrink-0 transition-transform group-open:rotate-90" />
        <span className="shrink-0">执行者回报</span>
        <span className="flex min-w-0 flex-wrap items-center gap-1">
          {item.heads.map((h, i) => (
            <span key={i} className={`truncate rounded-md border px-1.5 py-px font-medium ${chipOf(h)}`}>
              {h.replace(/ · 用时.*$/, '')}
            </span>
          ))}
        </span>
        {item.at ? <span className="shrink-0">{clock(item.at)}</span> : null}
      </summary>
      <div className="mt-0.5 ml-4 grid gap-0.5">
        <CopyButton text={item.text} label="复制回报" />
        <pre className="tint-block">{item.text}</pre>
      </div>
    </details>
  );
}
