import {
  useEffect,
  useState,
  type HTMLAttributes,
  type ReactNode,
} from 'react';
import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import { ICON_STROKE_WIDTH, SURFACE_TOKENS } from '../../theme/designTokens';
import { triggerCrownTick } from '../../utils/haptics';

export interface DockShellProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
  sidebarOpen?: boolean;
  /** Optional width constraint override; defaults to `max-w-md` (448px) or `max-w-[560px]` on wider viewports. */
  maxWidthClass?: string;
  /** Optional outer slot rendered directly above the dock card (e.g., inline picker sheet). */
  topSlot?: ReactNode;
  innerRef?: React.Ref<HTMLDivElement>;
  innerClassName?: string;
}

/**
 * Unified floating Obsidian dock primitive shared by all 5 spatial modes
 * (`PlaybackDock`, `CityVeinsDock`, `GlobeAtlasDock`, `TimeSwarmDock`, `SplitWipeDock`).
 * Zero `backdrop-filter` over WebGL, crisp 1px hairline border, safe-area inset bottom padding,
 * and smooth GPU-only handoff entrance (`animate-dock-in`).
 */
export function DockShell({
  children,
  sidebarOpen = false,
  maxWidthClass = 'max-w-md sm:max-w-[540px]',
  topSlot,
  innerRef,
  innerClassName = 'px-3.5 pt-2.5 pb-2.5',
  className = '',
  ...rest
}: DockShellProps) {
  return (
    <div
      className={`fixed bottom-0 left-0 right-0 z-20 pointer-events-none px-3 sm:px-4 pb-[max(12px,env(safe-area-inset-bottom))] transition-[padding] duration-200 ${
        sidebarOpen ? 'lg:pl-[348px]' : ''
      } ${className}`}
    >
      {topSlot}
      <div
        ref={innerRef}
        className={`pointer-events-auto relative mx-auto w-full ${maxWidthClass} rounded-[20px] select-none animate-dock-in ${innerClassName}`}
        style={{
          backgroundColor: SURFACE_TOKENS.dock,
          border: `1px solid ${SURFACE_TOKENS.borderSubtle}`,
          boxShadow: SURFACE_TOKENS.dockShadow,
        }}
        {...rest}
      >
        {children}
      </div>
    </div>
  );
}

export interface ModalHeaderProps {
  title: string;
  icon?: ReactNode;
  subtitle?: string;
  onClose: () => void;
  closeLabel?: string;
  rightSlot?: ReactNode;
  showDragHandle?: boolean;
}

/**
 * Unified sheet/modal header with optional mobile drag handle, 15px semibold
 * tight-tracked title, hairline divider, and generous 44px touch-area close button.
 */
export function ModalHeader({
  title,
  icon,
  subtitle,
  onClose,
  closeLabel = 'Close',
  rightSlot,
  showDragHandle = false,
}: ModalHeaderProps) {
  return (
    <div
      className="shrink-0"
      style={{ borderBottom: `1px solid ${SURFACE_TOKENS.hairline}` }}
    >
      {showDragHandle && (
        <div className="sm:hidden pt-2.5 pb-0.5 flex justify-center">
          <div className="w-9 h-1 rounded-full bg-white/15" />
        </div>
      )}
      <div className="px-5 py-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          {icon && <span className="shrink-0 flex items-center">{icon}</span>}
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-[#F4F5F7] truncate leading-snug">
              {title}
            </h2>
            {subtitle && (
              <p className="text-[12px] text-[#8B92A0] truncate leading-snug">
                {subtitle}
              </p>
            )}
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {rightSlot}
          <button
            type="button"
            onClick={onClose}
            className="w-9 h-9 -mr-1.5 rounded-[10px] flex items-center justify-center text-[#9CA3AF] hover:text-[#F4F5F7] hover:bg-[#21252C] transition-all duration-100 active:scale-[0.97]"
            aria-label={closeLabel}
          >
            <X className="w-4 h-4" strokeWidth={ICON_STROKE_WIDTH} />
          </button>
        </div>
      </div>
    </div>
  );
}

export interface SheetShellProps {
  isOpen: boolean;
  onClose: () => void;
  ariaLabel: string;
  children: ReactNode;
  /** Bottom sheet on mobile (`end`) or centered dialog (`center`). */
  align?: 'bottom' | 'center';
  maxWidthClass?: string;
  maxHeightClass?: string;
  zIndexClass?: string;
}

/**
 * Unified modal / half-sheet container with GPU-composited scrim & slide-up motion.
 */
export function SheetShell({
  isOpen,
  onClose,
  ariaLabel,
  children,
  align = 'bottom',
  maxWidthClass = 'sm:max-w-[440px]',
  maxHeightClass = 'max-h-[86vh]',
  zIndexClass = 'z-50',
}: SheetShellProps) {
  if (!isOpen) return null;

  const isBottom = align === 'bottom';
  return (
    <div
      className={`fixed inset-0 ${zIndexClass} flex ${
        isBottom
          ? 'items-end sm:items-center justify-center'
          : 'items-center justify-center p-3 sm:p-5'
      } bg-black/62 animate-scrim-in`}
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
    >
      <div
        className={`w-full ${maxWidthClass} ${maxHeightClass} flex flex-col ${
          isBottom ? 'rounded-t-[20px] sm:rounded-[20px]' : 'rounded-[20px]'
        } obsidian-sheet overflow-hidden animate-sheet-up`}
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}

export interface SegmentedOption<T extends string> {
  id: T;
  label: string;
  icon?: ReactNode;
  mono?: boolean;
  badge?: string | number;
}

export interface SegmentedControlProps<T extends string> {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (next: T) => void;
  ariaLabel?: string;
  size?: 'sm' | 'md';
  fullWidth?: boolean;
  className?: string;
}

/**
 * Unified neutral-graphite segmented control (`#181B20` track, `#272B33` elevated active thumb,
 * `#F4F5F7` crisp alabaster label) with GPU transition and tactile haptic click.
 */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  size = 'md',
  fullWidth = false,
  className = '',
}: SegmentedControlProps<T>) {
  const padCls = size === 'sm' ? 'px-2.5 py-1 text-[11px]' : 'px-3 py-1.5 text-[12px]';
  const minHCls = size === 'sm' ? 'min-h-[30px]' : 'min-h-[36px]';

  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={`${fullWidth ? 'grid w-full' : 'inline-grid'} gap-0.5 p-0.5 rounded-[11px] bg-[#181B20] border border-white/[0.07] ${className}`}
      style={{
        gridTemplateColumns: `repeat(${Math.max(1, options.length)}, minmax(0, 1fr))`,
      }}
    >
      {options.map((opt) => {
        const active = value === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            aria-pressed={active}
            onClick={() => {
              if (!active) {
                triggerCrownTick(0.5);
                onChange(opt.id);
              }
            }}
            className={`${padCls} ${minHCls} rounded-[9px] flex items-center justify-center gap-1.5 font-medium whitespace-nowrap transition-all duration-150 active:scale-[0.97] ${
              opt.mono ? 'font-mono tabular-nums' : ''
            } ${
              active
                ? 'bg-[#272B33] text-[#F4F5F7] shadow-[0_1px_2px_rgba(0,0,0,0.35)]'
                : 'text-[#8B92A0] hover:text-[#D1D5DB]'
            }`}
          >
            {opt.icon}
            <span className="truncate">{opt.label}</span>
            {opt.badge !== undefined && (
              <span className="text-[10px] font-mono tabular-nums text-[#8B92A0]">
                {opt.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Invisible-for-150ms Suspense fallback for lazy chunks:
 * Local Android WebView chunks resolve in <40ms, so zero spinner flicker ever occurs.
 * If a chunk takes >150ms, reveals only a hairline top progress bar.
 */
export function DelayedChunkFallback({ delayMs = 150 }: { delayMs?: number }) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const id = window.setTimeout(() => setVisible(true), delayMs);
    return () => window.clearTimeout(id);
  }, [delayMs]);

  if (!visible) return null;

  return (
    <div
      className="fixed top-0 left-0 right-0 z-[60] h-[2px] pointer-events-none overflow-hidden bg-transparent"
      role="progressbar"
      aria-label="Loading module"
    >
      <div className="h-full w-1/3 bg-[#38BDF8] animate-hairline-slide" />
    </div>
  );
}

export interface StatusToastPillProps {
  kind: 'success' | 'info' | 'error';
  title: string;
  description?: string;
  onDismiss?: () => void;
}

/**
 * Lightweight, non-intrusive obsidian confirmation/status pill (`#181B20`,
 * `1px solid rgba(255,255,255,0.10)`, zero `backdrop-filter`) for export,
 * save, share, and copy feedback across all ChronoMap studios.
 */
export function StatusToastPill({
  kind,
  title,
  description,
  onDismiss,
}: StatusToastPillProps) {
  const isError = kind === 'error';
  const isSuccess = kind === 'success';

  return (
    <div
      className="pointer-events-auto flex items-start gap-2.5 px-3.5 py-2.5 rounded-[14px] animate-dock-in"
      style={{
        backgroundColor: SURFACE_TOKENS.card,
        border: isError
          ? '1px solid rgba(244, 63, 94, 0.35)'
          : isSuccess
            ? '1px solid rgba(52, 211, 153, 0.28)'
            : '1px solid rgba(255, 255, 255, 0.10)',
        boxShadow: '0 14px 32px rgba(0, 0, 0, 0.52)',
      }}
    >
      <div className="mt-0.5 shrink-0">
        {isError ? (
          <AlertTriangle
            className="w-4 h-4 text-rose-400"
            strokeWidth={ICON_STROKE_WIDTH}
          />
        ) : isSuccess ? (
          <CheckCircle2
            className="w-4 h-4 text-emerald-400"
            strokeWidth={ICON_STROKE_WIDTH}
          />
        ) : (
          <Info
            className="w-4 h-4 text-[#38BDF8]"
            strokeWidth={ICON_STROKE_WIDTH}
          />
        )}
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-[12px] font-medium text-[#F4F5F7] leading-snug">
          {title}
        </p>
        {description && (
          <p className="mt-0.5 text-[11px] leading-relaxed text-[#8B92A0] break-words tabular-nums">
            {description}
          </p>
        )}
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss notification"
          className="shrink-0 w-7 h-7 -mr-1 -mt-0.5 rounded-[8px] flex items-center justify-center text-[#8B92A0] hover:text-[#F4F5F7] hover:bg-[#21252C] active:scale-[0.97] transition-all"
        >
          <X className="w-3.5 h-3.5" strokeWidth={ICON_STROKE_WIDTH} />
        </button>
      )}
    </div>
  );
}
