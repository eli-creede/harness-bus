import { ChevronRight } from 'lucide-react';
import type { Item } from '@/lib/types';

type Thought = Extract<Item, { kind: 'thought' }>;

export function ThoughtBlock({ item }: { item: Thought }) {
  return (
    <details className="group -my-1 text-[12.5px] text-muted">
      <summary className="trace-summary flex w-fit max-w-full items-center gap-1.5">
        <ChevronRight className="size-3 shrink-0 transition-transform group-open:rotate-90" />
        <span className="whitespace-nowrap">{item.live ? '思考中…' : '思考过程'}{item.chars ? ` · ${item.chars} 字` : item.live ? ` · ${item.text.length} 字` : ''}</span>
      </summary>
      <pre className="trace-panel m-0 max-h-72 overflow-auto py-2 pr-3 pl-3 font-sans text-[12.5px] leading-[1.6] wrap-anywhere whitespace-pre-wrap">{item.text}</pre>
    </details>
  );
}
