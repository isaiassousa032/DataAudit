import type { ButtonHTMLAttributes, ReactNode } from 'react';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md';

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'bg-btn-primary hover:bg-btn-primary-hover text-btn-primary-ink border-transparent font-semibold shadow-[var(--da-shadow-card)] disabled:bg-elevated disabled:text-ink-muted disabled:border-border-subtle disabled:opacity-100 disabled:shadow-none',
  secondary:
    'bg-elevated hover:bg-border-subtle text-ink-primary border-border-subtle font-medium shadow-[var(--da-shadow-card)]',
  ghost:
    'bg-transparent hover:bg-elevated text-ink-secondary hover:text-ink-primary border-transparent',
  danger:
    'bg-btn-danger hover:bg-btn-danger-hover text-btn-danger-ink border-transparent font-medium shadow-[var(--da-shadow-card)]',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: 'h-7 px-2.5 text-xs gap-1.5',
  md: 'h-8 px-3.5 text-xs gap-2',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: ReactNode;
}

export function Button({
  variant = 'secondary',
  size = 'md',
  icon,
  children,
  className = '',
  disabled,
  ...rest
}: ButtonProps) {
  return (
    <button
      type="button"
      disabled={disabled}
      className={`inline-flex items-center justify-center whitespace-nowrap shrink-0 leading-none rounded-lg border transition-all duration-150 active:scale-[0.98] cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed disabled:active:scale-100 ${VARIANT_CLASSES[variant]} ${SIZE_CLASSES[size]} ${className}`}
      {...rest}
    >
      {icon && <span className="shrink-0 flex items-center">{icon}</span>}
      {children && <span className="leading-none">{children}</span>}
    </button>
  );
}
