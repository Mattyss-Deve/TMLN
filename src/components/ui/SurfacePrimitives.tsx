import {
  useEffect,
  useState,
  type HTMLAttributes,
  type ReactNode,
} from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, Info, X } from 'lucide-react';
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
            className="w-11 h-11 -mr-2 rounded-[10px] flex items-center justify-center text-[#9CA3AF] hover:text-[#F4F5F7] hover:bg-[#20242C] transition-all duration-100 active:scale-[0.97]"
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
      className={`${fullWidth ? 'grid w-full' : 'inline-grid'} gap-0.5 p-0.5 rounded-[11px] bg-[#171A20] border border-white/[0.08] ${className}`}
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
          className="shrink-0 w-7 h-7 -mr-1 -mt-0.5 rounded-[8px] flex items-center justify-center text-[#8B92A0] hover:text-[#F4F5F7] hover:bg-[#20242C] active:scale-[0.97] transition-all"
        >
          <X className="w-3.5 h-3.5" strokeWidth={ICON_STROKE_WIDTH} />
        </button>
      )}
    </div>
  );
}

export interface SectionHeadingProps {
  title: string;
  meta?: ReactNode;
  id?: string;
  className?: string;
}

/**
 * Quiet, consistent editorial section label (`12px font-medium text-[#8B92A0]`)
 * with optional right-aligned `tabular-nums` metadata.
 */
export function SectionHeading({
  title,
  meta,
  id,
  className = '',
}: SectionHeadingProps) {
  return (
    <div className={`flex items-center justify-between gap-2 ${className}`}>
      <h3
        id={id}
        className="text-[12px] font-medium text-[#8B92A0] tracking-[0.01em] leading-snug"
      >
        {title}
      </h3>
      {meta !== undefined && (
        <span className="text-[11px] font-mono tabular-nums text-[#6B7280] shrink-0">
          {meta}
        </span>
      )}
    </div>
  );
}

export interface SwitchControlProps {
  checked: boolean;
  onChange: () => void;
  ariaLabel: string;
  disabled?: boolean;
}

/**
 * Tactile hardware-grade obsidian toggle switch (`#38BDF8` active fill,
 * crisp alabaster thumb, `44px` minimum accessible hit target wrapper).
 */
export function SwitchControl({
  checked,
  onChange,
  ariaLabel,
  disabled = false,
}: SwitchControlProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => {
        if (disabled) return;
        triggerCrownTick(0.45);
        onChange();
      }}
      className="relative inline-flex h-11 w-12 -my-2.5 -mr-1 items-center justify-end shrink-0 focus:outline-none disabled:opacity-45"
    >
      <span
        className="relative inline-flex h-6 w-11 items-center rounded-full transition-colors duration-150 border"
        style={{
          backgroundColor: checked ? '#38BDF8' : '#20242C',
          borderColor: checked
            ? 'rgba(56, 189, 248, 0.55)'
            : 'rgba(255, 255, 255, 0.12)',
        }}
      >
        <span
          className={`inline-block h-4 w-4 rounded-full bg-[#F4F5F7] transition-transform duration-150 ${
            checked ? 'translate-x-[22px]' : 'translate-x-[3px]'
          }`}
        />
      </span>
    </button>
  );
}

export interface VisualToggleCardProps {
  title: string;
  subtitle: string;
  checked: boolean;
  onToggle: () => void;
  artwork: ReactNode;
  ariaLabel?: string;
  className?: string;
}

/**
 * Sleek obsidian visual toggle card (`rounded-[14px]`, `#171A20` -> `#20242C`
 * when ON) combining a top miniature SVG visual preview, concise `13px`
 * semibold title, plain subtitle, and integrated tactile `On` / `Off` pill.
 */
export function VisualToggleCard({
  title,
  subtitle,
  checked,
  onToggle,
  artwork,
  ariaLabel,
  className = '',
}: VisualToggleCardProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel ?? title}
      onClick={() => {
        triggerCrownTick(0.45);
        onToggle();
      }}
      className={`group rounded-[14px] overflow-hidden text-left border transition-all duration-150 active:scale-[0.98] flex flex-col ${
        checked
          ? 'bg-[#20242C] border-[#38BDF8]/55 ring-1 ring-[#38BDF8]/25'
          : 'bg-[#171A20] border-white/[0.08] hover:border-white/[0.16] hover:bg-[#1C2028]'
      } ${className}`}
    >
      <div className="relative aspect-[140/68] w-full bg-[#0D0F14] border-b border-white/[0.07] overflow-hidden">
        <div
          className={`w-full h-full transition-opacity duration-150 ${
            checked ? 'opacity-100' : 'opacity-65'
          }`}
        >
          {artwork}
        </div>
        <span
          className={`absolute top-2 right-2 px-1.5 py-0.5 rounded-[6px] text-[10px] font-medium border transition-colors ${
            checked
              ? 'bg-[#111317]/90 border-[#38BDF8]/50 text-[#38BDF8]'
              : 'bg-[#111317]/85 border-white/[0.10] text-[#8B92A0]'
          }`}
        >
          {checked ? 'On' : 'Off'}
        </span>
      </div>
      <div className="px-3 py-2.5 flex-1 flex flex-col justify-start">
        <div className="text-[13px] font-semibold text-[#F4F5F7] leading-snug truncate">
          {title}
        </div>
        <div className="mt-0.5 text-[11px] text-[#8B92A0] leading-snug line-clamp-2">
          {subtitle}
        </div>
      </div>
    </button>
  );
}

export interface TactileSliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  displayValue: string;
  onChange: (nextValue: number) => void;
  disabled?: boolean;
  ariaLabel?: string;
  trackBackground?: string;
  ticks?: readonly string[];
  className?: string;
}

/**
 * Precision horizontal slider (`44px` touch hit area, clean `4px` graphite
 * track with cyan active fill, crisp circular thumb, and right-aligned
 * `tabular-nums` live readout).
 */
export function TactileSlider({
  label,
  value,
  min,
  max,
  step = 1,
  displayValue,
  onChange,
  disabled = false,
  ariaLabel,
  trackBackground,
  ticks,
  className = '',
}: TactileSliderProps) {
  const span = Math.max(1e-6, max - min);
  const pct = Math.min(100, Math.max(0, ((value - min) / span) * 100));
  const bg =
    trackBackground ??
    `linear-gradient(90deg, #38BDF8 0%, #38BDF8 ${pct}%, #272B33 ${pct}%, #272B33 100%)`;

  return (
    <div className={`space-y-1 ${disabled ? 'opacity-45' : ''} ${className}`}>
      <div className="flex items-center justify-between gap-2 text-[12px]">
        <span className="font-medium text-[#D1D5DB]">{label}</span>
        <span className="font-mono font-semibold tabular-nums text-[#F4F5F7]">
          {displayValue}
        </span>
      </div>
      <div className="min-h-[44px] flex items-center touch-none">
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          disabled={disabled}
          value={value}
          aria-label={ariaLabel ?? label}
          onChange={(e) => {
            const next = Number(e.target.value);
            if (Number.isFinite(next)) onChange(next);
          }}
          className="tactile-range cursor-pointer disabled:cursor-not-allowed"
          style={{ background: bg }}
        />
      </div>
      {ticks && ticks.length > 0 && (
        <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-[#6B7280] -mt-1.5">
          {ticks.map((tick) => (
            <span key={tick}>{tick}</span>
          ))}
        </div>
      )}
    </div>
  );
}

export interface DisclosureSectionProps {
  title: string;
  subtitle?: string;
  defaultOpen?: boolean;
  children: ReactNode;
  className?: string;
}

/**
 * Calm progressive-disclosure accordion (`1px` hairline header, subtle chevron
 * rotation, GPU opacity/transform reveal) keeping diagnostics & secondary
 * controls neatly tucked away until needed.
 */
export function DisclosureSection({
  title,
  subtitle,
  defaultOpen = false,
  children,
  className = '',
}: DisclosureSectionProps) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <div
      className={`rounded-[14px] bg-[#171A20] border border-white/[0.08] overflow-hidden ${className}`}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          triggerCrownTick(0.35);
          setOpen((v) => !v);
        }}
        className="w-full min-h-[48px] px-3.5 py-2.5 flex items-center justify-between gap-3 text-left hover:bg-[#20242C] transition-colors"
      >
        <div className="min-w-0">
          <div className="text-[13px] font-medium text-[#F4F5F7] leading-snug">
            {title}
          </div>
          {subtitle && (
            <div className="text-[11px] text-[#8B92A0] truncate mt-0.5">
              {subtitle}
            </div>
          )}
        </div>
        <ChevronDown
          className={`w-4 h-4 text-[#8B92A0] shrink-0 transition-transform duration-200 ${
            open ? 'rotate-180 text-[#F4F5F7]' : ''
          }`}
          strokeWidth={ICON_STROKE_WIDTH}
        />
      </button>
      {open && (
        <div className="px-3.5 pb-3.5 pt-2 border-t border-white/[0.07] animate-scrim-in">
          {children}
        </div>
      )}
    </div>
  );
}
