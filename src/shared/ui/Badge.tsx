import type { ReactNode } from 'react';

export type BadgeTone = 'neutral' | 'cyan' | 'violet' | 'green' | 'amber' | 'red';

const DOT_CLASSES: Record<Exclude<BadgeTone, 'neutral'>, string> = {
  cyan: 'bg-info',
  violet: 'bg-accent-violet',
  green: 'bg-ok',
  amber: 'bg-warn',
  red: 'bg-danger',
};

export function Badge({
  tone = 'neutral',
  dot,
  children,
  className = '',
}: {
  tone?: BadgeTone;
  dot?: boolean;
  children: ReactNode;
  className?: string;
}) {
  const showDot = dot ?? tone !== 'neutral';

  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border border-border-subtle bg-elevated text-[11px] font-mono font-medium leading-tight whitespace-nowrap ${
        tone === 'neutral' ? 'text-ink-secondary' : 'text-ink-primary'
      } ${className}`}
    >
      {showDot && tone !== 'neutral' && (
        <span
          className={`w-1.5 h-1.5 rounded-full shrink-0 ${DOT_CLASSES[tone]}`}
          aria-hidden="true"
        />
      )}
      {children}
    </span>
  );
}
