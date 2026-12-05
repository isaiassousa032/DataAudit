import {
  Children,
  Fragment,
  isValidElement,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';

export interface SelectOptionItem {
  value: string;
  label: string;
  disabled?: boolean;
  group?: string;
}

export interface SelectChangeEvent {
  target: {
    value: string;
    name?: string;
  };
}

export interface SelectProps {
  value?: string | number | readonly string[];
  onChange?: (event: SelectChangeEvent) => void;
  children?: ReactNode;
  options?: SelectOptionItem[];
  placeholder?: string;
  className?: string;
  disabled?: boolean;
  name?: string;
  id?: string;
  title?: string;
  'aria-label'?: string;
}

function extractText(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractText).join('');
  if (isValidElement(node)) {
    const props = node.props as { children?: ReactNode };
    return extractText(props.children);
  }
  return '';
}

function parseOptionsFromChildren(
  children: ReactNode,
  groupLabel?: string
): SelectOptionItem[] {
  const result: SelectOptionItem[] = [];

  Children.forEach(children, (child) => {
    if (!isValidElement(child)) return;

    if (child.type === Fragment) {
      const fragProps = child.props as { children?: ReactNode };
      result.push(...parseOptionsFromChildren(fragProps.children, groupLabel));
      return;
    }

    if (child.type === 'optgroup') {
      const ogProps = child.props as { label?: string; children?: ReactNode };
      result.push(...parseOptionsFromChildren(ogProps.children, ogProps.label));
      return;
    }

    if (child.type === 'option') {
      const optProps = child.props as {
        value?: string | number;
        disabled?: boolean;
        children?: ReactNode;
      };
      const label = extractText(optProps.children).trim();
      const rawValue =
        optProps.value !== undefined && optProps.value !== null
          ? String(optProps.value)
          : label;
      result.push({
        value: rawValue,
        label: label || rawValue,
        disabled: Boolean(optProps.disabled),
        group: groupLabel,
      });
      return;
    }

    // Fallback para elementos React encapsulados retornando options
    const el = child as ReactElement<{ children?: ReactNode }>;
    if (el.props?.children) {
      result.push(...parseOptionsFromChildren(el.props.children, groupLabel));
    }
  });

  return result;
}

interface MenuCoords {
  top: number;
  left: number;
  minWidth: number;
  maxWidth: number;
  maxHeight: number;
  openUpward: boolean;
}

/**
 * Dropdown Precision Studio customizado (substitui <select> nativo para garantir
 * centralização vertical exata, 1 linha com reticências, chevron único e popover Dark/Light).
 * Mantém assinatura compatível com `<select value={...} onChange={(e) => ...}><option .../></select>`.
 */
export function Select({
  value,
  onChange,
  children,
  options: optionsProp,
  placeholder,
  className = '',
  disabled = false,
  name,
  id,
  title,
  'aria-label': ariaLabel,
}: SelectProps) {
  const [open, setOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const [coords, setCoords] = useState<MenuCoords | null>(null);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const options = useMemo(
    () => optionsProp ?? parseOptionsFromChildren(children),
    [optionsProp, children]
  );

  const normalizedValue =
    value === undefined || value === null
      ? ''
      : Array.isArray(value)
        ? String(value[0] ?? '')
        : String(value);

  const selectedIndex = useMemo(
    () => options.findIndex((opt) => opt.value === normalizedValue),
    [options, normalizedValue]
  );

  const selectedOption = selectedIndex >= 0 ? options[selectedIndex] : options[0];
  const displayLabel = selectedOption?.label ?? placeholder ?? 'Selecionar...';

  const updatePosition = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;
    const gap = 4;
    const spaceBelow = viewportH - rect.bottom - gap - 8;
    const spaceAbove = rect.top - gap - 8;
    const openUpward = spaceBelow < 180 && spaceAbove > spaceBelow;
    const maxHeight = Math.max(120, Math.min(280, openUpward ? spaceAbove : spaceBelow));
    const minWidth = Math.max(rect.width, 150);
    const maxWidth = Math.min(viewportW - 16, Math.max(rect.width + 110, 340));
    const left = Math.max(8, Math.min(rect.left, viewportW - minWidth - 8));

    setCoords({
      top: openUpward ? rect.top - gap : rect.bottom + gap,
      left,
      minWidth,
      maxWidth,
      maxHeight,
      openUpward,
    });
  };

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    setHighlightedIndex(selectedIndex >= 0 ? selectedIndex : 0);
  }, [open, selectedIndex]);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        (triggerRef.current && target && triggerRef.current.contains(target)) ||
        (menuRef.current && target && menuRef.current.contains(target))
      ) {
        return;
      }
      setOpen(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setHighlightedIndex((prev) => {
          for (let i = 1; i <= options.length; i++) {
            const idx = (prev + i + options.length) % options.length;
            if (!options[idx]?.disabled) return idx;
          }
          return prev;
        });
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setHighlightedIndex((prev) => {
          for (let i = 1; i <= options.length; i++) {
            const idx = (prev - i + options.length) % options.length;
            if (!options[idx]?.disabled) return idx;
          }
          return prev;
        });
      } else if (e.key === 'Enter' || e.key === ' ') {
        if (highlightedIndex >= 0 && options[highlightedIndex] && !options[highlightedIndex].disabled) {
          e.preventDefault();
          const chosen = options[highlightedIndex];
          setOpen(false);
          if (chosen.value !== normalizedValue) {
            onChange?.({ target: { value: chosen.value, name } });
          }
          triggerRef.current?.focus();
        }
      }
    };

    const handleReposition = (e: Event) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) {
        return;
      }
      updatePosition();
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, true);

    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('scroll', handleReposition, true);
    };
  }, [open, highlightedIndex, options, normalizedValue, onChange, name]);

  const handleSelectOption = (opt: SelectOptionItem) => {
    if (opt.disabled) return;
    setOpen(false);
    if (opt.value !== normalizedValue) {
      onChange?.({ target: { value: opt.value, name } });
    }
    triggerRef.current?.focus();
  };

  // Detecta se className pede font-mono para replicar no menu popover
  const isMono = /\bfont-mono\b/.test(className);

  const menuPortal =
    open && coords && typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={menuRef}
            role="listbox"
            style={{
              position: 'fixed',
              left: `${coords.left}px`,
              top: coords.openUpward ? undefined : `${coords.top}px`,
              bottom: coords.openUpward ? `${window.innerHeight - coords.top}px` : undefined,
              minWidth: `${coords.minWidth}px`,
              maxWidth: `${coords.maxWidth}px`,
              maxHeight: `${coords.maxHeight}px`,
            }}
            className={`z-[95] overflow-y-auto rounded-lg border border-border-strong bg-surface p-1 studio-popover ${
              isMono ? 'font-mono text-xs' : 'font-sans text-xs'
            }`}
          >
            {options.length === 0 ? (
              <div className="px-2.5 py-2 text-[11px] text-ink-muted">Nenhuma opção</div>
            ) : (
              options.map((opt, idx) => {
                const isSelected = opt.value === normalizedValue;
                const isHighlighted = idx === highlightedIndex;
                const prevGroup = idx > 0 ? options[idx - 1]?.group : undefined;
                const showGroupHeader = opt.group && opt.group !== prevGroup;

                return (
                  <Fragment key={`${opt.group ?? ''}:${opt.value}:${idx}`}>
                    {showGroupHeader && (
                      <div className="px-2 pt-1.5 pb-0.5 text-[10px] font-mono uppercase tracking-wider text-ink-muted">
                        {opt.group}
                      </div>
                    )}
                    <button
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      disabled={opt.disabled}
                      onMouseEnter={() => setHighlightedIndex(idx)}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleSelectOption(opt);
                      }}
                      className={`w-full px-2.5 py-1.5 rounded-md flex items-center justify-between gap-2 text-left transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                        isSelected
                          ? 'bg-elevated text-ink-primary font-medium'
                          : isHighlighted
                            ? 'bg-elevated/70 text-ink-primary'
                            : 'text-ink-secondary hover:bg-elevated/60 hover:text-ink-primary'
                      }`}
                    >
                      <span className="truncate">{opt.label}</span>
                      {isSelected && <Check className="w-3.5 h-3.5 text-ok shrink-0" />}
                    </button>
                  </Fragment>
                );
              })
            )}
          </div>,
          document.body
        )
      : null;

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label={ariaLabel}
        disabled={disabled}
        title={title ?? displayLabel}
        onClick={() => {
          if (!disabled) setOpen((prev) => !prev);
        }}
        onKeyDown={(e) => {
          if (disabled) return;
          if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            setOpen(true);
          }
        }}
        className={`inline-flex items-center justify-between gap-2 overflow-hidden text-left transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed hover:border-ink-muted/60 ${className}`}
      >
        <span className="truncate flex-1 min-w-0 leading-none">{displayLabel}</span>
        <ChevronDown
          className={`w-3.5 h-3.5 shrink-0 text-ink-muted transition-transform duration-150 ${
            open ? 'rotate-180 text-ink-primary' : ''
          }`}
        />
      </button>
      {menuPortal}
    </>
  );
}
