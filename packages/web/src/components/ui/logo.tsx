import { cn } from '@/lib/utils';

export type LogoState = 'on' | 'connecting' | 'off';

/**
 * The Harness Bus mark: two pillars (the native harnesses) with the bus passing between them.
 * The bar is the only coloured part, so it doubles as the connection light: terracotta when
 * connected, grey otherwise, pulsing while the connection is being established.
 */
export function Logo({ state = 'on', className }: { state?: LogoState; className?: string }) {
  return (
    <svg viewBox="0 0 64 64" aria-hidden="true" className={cn('size-5 shrink-0', className)}>
      <g className="fill-ink">
        <path d="M11 25V10a4 4 0 0 1 4-4h3a4 4 0 0 1 4 4V25Z" />
        <path d="M11 39h11v15a4 4 0 0 1-4 4h-3a4 4 0 0 1-4-4Z" />
        <path d="M42 25V10a4 4 0 0 1 4-4h3a4 4 0 0 1 4 4V25Z" />
        <path d="M42 39h11v15a4 4 0 0 1-4 4h-3a4 4 0 0 1-4-4Z" />
      </g>
      <rect
        className={cn(
          state === 'on' && 'fill-accent',
          state === 'connecting' && 'animate-pulse fill-muted motion-reduce:animate-none',
          state === 'off' && 'fill-muted',
        )}
        x="3"
        y="28.5"
        width="58"
        height="7"
        rx="3.5"
      />
    </svg>
  );
}
