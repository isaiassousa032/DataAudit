import type { ReactNode } from 'react';

export function Kbd({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <kbd
      className={`inline-flex items-center justify-center min-w-[1.25rem] h-5 px-1.5 rounded border border-border-strong/80 bg-elevated/90 text-[10px] font-mono font-medium text-ink-secondary shadow-[inset_0_-1px_0_rgba(0,0,0,0.18)] select-none ${className}`}
    >
      {children}
    </kbd>
  );
}
