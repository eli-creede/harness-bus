import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export function Checkbox({ checked, onChange, children, title, className }: { checked: boolean; onChange: (on: boolean) => void; children: ReactNode; title?: string; className?: string }) {
  return (
    <label className={cn('flex cursor-pointer items-center gap-2 text-[13px] text-ink', className)} title={title}>
      <input type="checkbox" className="size-3.5 shrink-0 accent-accent" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {children}
    </label>
  );
}
