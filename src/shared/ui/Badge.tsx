import type { ReactNode } from 'react';

export type BadgeTone = 'neutral' | 'cyan' | 'violet' | 'green' | 'amber' | 'red';

const TONE_CLASSES: Record<BadgeTone, string> = {
  neutral: 'bg-elevated/90 text-ink-secondary border-border-strong/70',
  cyan: 'bg-info/10 text-info border-info/30',
  violet: 'bg-accent-violet/15 text-accent-violet border-accent-violet/35',
  green: 'bg-ok/10 text-ok border-ok/30',
  amber: 'bg-warn/10 text-warn border-warn/30',
  red: 'bg-danger/10 text-danger border-danger/35',
};

export function Badge({
  tone = 'neutral',
  children,
  className = '',
}: {
  tone?: BadgeTone;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-mono leading-tight whitespace-nowrap ${TONE_CLASSES[tone]} ${className}`}
    >
      {children}
    </span>
  );
}
