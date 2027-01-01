import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  ChevronDown,
  Loader2,
  SplitSquareHorizontal,
  X,
} from 'lucide-react';
import type {
  MapStyleId,
  SplitCompareMode,
  Trip,
  TripSummary,
  UnitSystem,
} from '../types/timeline';
import {
  getMapStyleDisplayName,
  SPLIT_LEFT_DAY_COLOR,
  SPLIT_RIGHT_DAY_COLOR,
  SPLIT_STYLE_ORDER,
  type SplitEraResolution,
} from '../engine/splitWipeEngine';
import { formatSwarmDayChip } from '../engine/timeSwarmEngine';
import { ICON_STROKE_WIDTH } from '../theme/designTokens';
import { formatDistance, formatDuration } from '../utils/format';
import { triggerCrownTick } from '../utils/haptics';
import { DockShell, SegmentedControl } from './ui/SurfacePrimitives';

interface SplitWipeDockProps {
  compareMode: SplitCompareMode;
  onChangeCompareMode: (mode: SplitCompareMode) => void;
  // Styles mode
  leftStyle: MapStyleId;
  rightStyle: MapStyleId;
  onChangeLeftStyle: (style: MapStyleId) => void;
  onChangeRightStyle: (style: MapStyleId) => void;
  onSwapStyles: () => void;
  // Eras mode
  eraResolution: SplitEraResolution | null;
  erasLoading: boolean;
  onSelectLeftYear: (year: string) => void;
  onSelectRightYear: (year: string) => void;
  // Days mode
  allDays: readonly TripSummary[];
  leftDay: Trip | null;
  rightDay: Trip | null;
  rightDayLoading: boolean;
  onSelectRightDayId: (dayId: string) => void;
  // Common controls
  onRecenterSplit: () => void;
  units: UnitSystem;
  onExit: () => void;
  sidebarOpen?: boolean;
}

const COMPARE_MODE_TABS: ReadonlyArray<{ id: SplitCompareMode; label: string }> = [
  { id: 'styles', label: 'Styles' },
  { id: 'eras', label: 'Eras' },
  { id: 'days', label: 'Days' },
];

export function SplitWipeDock({
  compareMode,
  onChangeCompareMode,
  leftStyle,
  rightStyle,
  onChangeLeftStyle,
  onChangeRightStyle,
  onSwapStyles,
  eraResolution,
  erasLoading,
  onSelectLeftYear,
  onSelectRightYear,
  allDays,
  leftDay,
  rightDay,
  rightDayLoading,
  onSelectRightDayId,
  onRecenterSplit,
  units,
  onExit,
  sidebarOpen = false,
}: SplitWipeDockProps) {
  const [openMenu, setOpenMenu] = useState<
    null | 'leftStyle' | 'rightStyle' | 'leftYear' | 'rightYear' | 'rightDay'
  >(null);
  const dockRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!openMenu) return;
    const onDown = (e: PointerEvent) => {
      if (dockRef.current && !dockRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpenMenu(null);
      }
    };
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [openMenu]);

  useEffect(() => {
    setOpenMenu(null);
  }, [compareMode]);

  const sortedDays = useMemo(
    () => allDays.slice().sort((a, b) => b.dateKey.localeCompare(a.dateKey)),
    [allDays]
  );

  const canPickYears =
    eraResolution?.kind === 'years' && eraResolution.availableYears.length >= 2;

  return (
    <DockShell
      sidebarOpen={sidebarOpen}
      innerRef={dockRef}
      role="region"
      aria-label="Live Split-Screen Wipe Controls"
    >
        {/* Popover Picker Panel (anchored cleanly above dock) */}
        {openMenu === 'leftStyle' || openMenu === 'rightStyle' ? (
          <div
            className="absolute left-3.5 right-3.5 bottom-full mb-2 p-2 rounded-[14px] z-30"
            style={{
              backgroundColor: '#111317',
              border: '1px solid rgba(255, 255, 255, 0.12)',
              boxShadow: '0 14px 32px rgba(0, 0, 0, 0.62)',
            }}
          >
            <div className="px-1.5 pb-1.5 text-[11px] font-medium text-[#9CA3AF]">
              {openMenu === 'leftStyle' ? 'Left Pane Style' : 'Right Pane Style'}
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {SPLIT_STYLE_ORDER.map((styleId) => {
                const active =
                  (openMenu === 'leftStyle' ? leftStyle : rightStyle) === styleId;
                return (
                  <button
                    key={styleId}
                    type="button"
                    onClick={() => {
                      if (openMenu === 'leftStyle') {
                        onChangeLeftStyle(styleId);
                      } else {
                        onChangeRightStyle(styleId);
                      }
                      setOpenMenu(null);
                    }}
                    className={`py-2 px-2 rounded-[9px] text-[12px] font-medium transition-colors border ${
                      active
                        ? 'bg-[#21252C] border-[#38BDF8] text-[#F4F5F7]'
                        : 'bg-[#181B20] border-white/[0.08] text-[#D1D5DB] hover:bg-[#21252C]'
                    }`}
                  >
                    {getMapStyleDisplayName(styleId)}
                  </button>
                );
              })}
            </div>
          </div>
        ) : openMenu === 'leftYear' || openMenu === 'rightYear' ? (
          <div
            className="absolute left-3.5 right-3.5 bottom-full mb-2 p-2 rounded-[14px] z-30"
            style={{
              backgroundColor: '#111317',
              border: '1px solid rgba(255, 255, 255, 0.12)',
              boxShadow: '0 14px 32px rgba(0, 0, 0, 0.62)',
            }}
          >
            <div className="px-1.5 pb-1.5 text-[11px] font-medium text-[#9CA3AF]">
              {openMenu === 'leftYear' ? 'Left Era Year' : 'Right Era Year'}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(eraResolution?.availableYears ?? []).map((yr) => {
                const active =
                  (openMenu === 'leftYear'
                    ? eraResolution?.leftEra.label
                    : eraResolution?.rightEra.label) === yr;
                return (
                  <button
                    key={yr}
                    type="button"
                    onClick={() => {
                      if (openMenu === 'leftYear') {
                        onSelectLeftYear(yr);
                      } else {
                        onSelectRightYear(yr);
                      }
                      setOpenMenu(null);
                    }}
                    className={`px-3 py-1.5 rounded-[9px] text-[12px] font-mono tabular-nums font-medium border transition-colors ${
                      active
                        ? 'bg-[#21252C] border-[#38BDF8] text-[#F4F5F7]'
                        : 'bg-[#181B20] border-white/[0.08] text-[#D1D5DB] hover:bg-[#21252C]'
                    }`}
                  >
                    {yr}
                  </button>
                );
              })}
            </div>
          </div>
        ) : openMenu === 'rightDay' ? (
          <div
            className="absolute left-3.5 right-3.5 bottom-full mb-2 rounded-[14px] overflow-hidden z-30"
            style={{
              backgroundColor: '#111317',
              border: '1px solid rgba(255, 255, 255, 0.12)',
              boxShadow: '0 14px 32px rgba(0, 0, 0, 0.62)',
            }}
          >
            <div className="px-3.5 py-2 border-b border-white/[0.08] flex items-center justify-between">
              <span className="text-[12px] font-medium text-[#F4F5F7]">
                Select Right Comparison Day
              </span>
              <button
                type="button"
                onClick={() => setOpenMenu(null)}
                className="w-9 h-9 -mr-1.5 rounded-[8px] flex items-center justify-center text-[#9CA3AF] hover:text-[#F4F5F7] hover:bg-[#21252C] transition-colors"
                aria-label="Close day picker"
              >
                <X className="w-4 h-4" strokeWidth={1.5} />
              </button>
            </div>
            <div className="max-h-[210px] overflow-y-auto obsidian-scroll divide-y divide-white/[0.06] px-3.5">
              {sortedDays.slice(0, 60).map((d) => {
                const active = rightDay?.id === d.id;
                return (
                  <button
                    key={d.id}
                    type="button"
                    onClick={() => {
                      onSelectRightDayId(d.id);
                      setOpenMenu(null);
                    }}
                    className={`w-full py-2 flex items-center justify-between gap-2 text-left transition-colors ${
                      active ? 'text-[#F59E0B]' : 'text-[#F4F5F7] hover:text-[#38BDF8]'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{
                          backgroundColor: active
                            ? SPLIT_RIGHT_DAY_COLOR
                            : 'rgba(255,255,255,0.18)',
                        }}
                      />
                      <span className="text-[12px] font-medium tabular-nums">
                        {formatSwarmDayChip(d.dateKey)}
                      </span>
                      <span className="text-[11px] font-mono tabular-nums text-[#6B7280]">
                        {d.dateKey}
                      </span>
                    </div>
                    <span className="text-[11px] font-mono tabular-nums text-[#9CA3AF] shrink-0">
                      {formatDistance(d.distanceM, units)}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}

        {/* 1. Contextual Comparison Selector Strip */}
        {compareMode === 'styles' && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() =>
                setOpenMenu((m) => (m === 'leftStyle' ? null : 'leftStyle'))
              }
              className={`flex-1 h-9 px-3 rounded-[10px] flex items-center justify-between gap-2 text-[12px] font-medium border transition-colors ${
                openMenu === 'leftStyle'
                  ? 'bg-[#21252C] border-[#38BDF8] text-[#F4F5F7]'
                  : 'bg-[#181B20] hover:bg-[#21252C] border-white/[0.08] text-[#F4F5F7]'
              }`}
            >
              <span className="text-[#9CA3AF] text-[11px]">L</span>
              <span className="truncate">{getMapStyleDisplayName(leftStyle)}</span>
              <ChevronDown className="w-3.5 h-3.5 text-[#6B7280] shrink-0" strokeWidth={1.5} />
            </button>

            <button
              type="button"
              onClick={onSwapStyles}
              className="w-9 h-9 rounded-[10px] bg-[#181B20] hover:bg-[#21252C] border border-white/[0.10] flex items-center justify-center text-[#D1D5DB] hover:text-[#F4F5F7] transition-colors shrink-0"
              title="Swap Left and Right map styles"
              aria-label="Swap Left and Right map styles"
            >
              <ArrowLeftRight className="w-3.5 h-3.5" strokeWidth={1.5} />
            </button>

            <button
              type="button"
              onClick={() =>
                setOpenMenu((m) => (m === 'rightStyle' ? null : 'rightStyle'))
              }
              className={`flex-1 h-9 px-3 rounded-[10px] flex items-center justify-between gap-2 text-[12px] font-medium border transition-colors ${
                openMenu === 'rightStyle'
                  ? 'bg-[#21252C] border-[#38BDF8] text-[#F4F5F7]'
                  : 'bg-[#181B20] hover:bg-[#21252C] border-white/[0.08] text-[#F4F5F7]'
              }`}
            >
              <span className="text-[#9CA3AF] text-[11px]">R</span>
              <span className="truncate">{getMapStyleDisplayName(rightStyle)}</span>
              <ChevronDown className="w-3.5 h-3.5 text-[#6B7280] shrink-0" strokeWidth={1.5} />
            </button>
          </div>
        )}

        {compareMode === 'eras' && (
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={!canPickYears}
                onClick={() =>
                  canPickYears &&
                  setOpenMenu((m) => (m === 'leftYear' ? null : 'leftYear'))
                }
                className="flex-1 min-h-[42px] px-3 py-1 rounded-[10px] bg-[#181B20] border border-white/[0.08] flex items-center justify-between gap-2 text-left disabled:opacity-90"
              >
                <div className="min-w-0">
                  <div className="text-[12px] font-medium text-[#F4F5F7] tabular-nums truncate">
                    {eraResolution?.leftEra.rangeLabel
                      ? `${eraResolution.leftEra.label} (${eraResolution.leftEra.rangeLabel})`
                      : eraResolution?.leftEra.label ?? 'Era A'}
                  </div>
                  <div className="text-[10px] font-mono tabular-nums text-[#9CA3AF] truncate">
                    {eraResolution
                      ? `${eraResolution.leftEra.dayCount}d · ${formatDistance(
                          eraResolution.leftEra.totalDistanceM,
                          units
                        )}`
                      : '—'}
                  </div>
                </div>
                {canPickYears && (
                  <ChevronDown className="w-3.5 h-3.5 text-[#6B7280] shrink-0" strokeWidth={1.5} />
                )}
              </button>

              {erasLoading ? (
                <Loader2 className="w-4 h-4 animate-spin text-[#38BDF8] shrink-0" strokeWidth={ICON_STROKE_WIDTH} />
              ) : (
                <span className="text-[11px] font-mono text-[#6B7280] shrink-0">
                  vs
                </span>
              )}

              <button
                type="button"
                disabled={!canPickYears}
                onClick={() =>
                  canPickYears &&
                  setOpenMenu((m) => (m === 'rightYear' ? null : 'rightYear'))
                }
                className="flex-1 min-h-[42px] px-3 py-1 rounded-[10px] bg-[#181B20] border border-white/[0.08] flex items-center justify-between gap-2 text-left disabled:opacity-90"
              >
                <div className="min-w-0">
                  <div className="text-[12px] font-medium text-[#F4F5F7] tabular-nums truncate">
                    {eraResolution?.rightEra.rangeLabel
                      ? `${eraResolution.rightEra.label} (${eraResolution.rightEra.rangeLabel})`
                      : eraResolution?.rightEra.label ?? 'Era B'}
                  </div>
                  <div className="text-[10px] font-mono tabular-nums text-[#9CA3AF] truncate">
                    {eraResolution
                      ? `${eraResolution.rightEra.dayCount}d · ${formatDistance(
                          eraResolution.rightEra.totalDistanceM,
                          units
                        )}`
                      : '—'}
                  </div>
                </div>
                {canPickYears && (
                  <ChevronDown className="w-3.5 h-3.5 text-[#6B7280] shrink-0" strokeWidth={1.5} />
                )}
              </button>
            </div>
            {eraResolution?.kind === 'halves' && (
              <div className="px-0.5 text-[10.5px] text-[#8B92A0] truncate">
                Single-year archive · comparing chronological halves
              </div>
            )}
          </div>
        )}

        {compareMode === 'days' && (
          <div className="flex items-center gap-2">
            {/* Left Active Day Summary */}
            <div className="flex-1 h-10 px-3 rounded-[10px] bg-[#181B20] border border-white/[0.08] flex items-center gap-2 min-w-0">
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: SPLIT_LEFT_DAY_COLOR }}
                aria-hidden="true"
              />
              <div className="min-w-0">
                <div className="text-[12px] font-medium text-[#F4F5F7] tabular-nums truncate">
                  {leftDay ? formatSwarmDayChip(leftDay.dateKey) : 'Active Day'}
                </div>
                <div className="text-[10px] font-mono tabular-nums text-[#9CA3AF] truncate">
                  {leftDay
                    ? `${formatDistance(leftDay.distanceM, units)} · ${formatDuration(
                        leftDay.durationMs
                      )}`
                    : '—'}
                </div>
              </div>
            </div>

            {rightDayLoading ? (
              <Loader2 className="w-4 h-4 animate-spin text-[#F59E0B] shrink-0" strokeWidth={ICON_STROKE_WIDTH} />
            ) : (
              <span className="text-[11px] font-mono text-[#6B7280] shrink-0">
                vs
              </span>
            )}

            {/* Right Selectable Day Chip */}
            <button
              type="button"
              onClick={() =>
                setOpenMenu((m) => (m === 'rightDay' ? null : 'rightDay'))
              }
              className={`flex-1 h-10 px-3 rounded-[10px] flex items-center justify-between gap-2 text-left border transition-colors min-w-0 ${
                openMenu === 'rightDay'
                  ? 'bg-[#21252C] border-[#F59E0B]'
                  : 'bg-[#181B20] hover:bg-[#21252C] border-white/[0.08]'
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: SPLIT_RIGHT_DAY_COLOR }}
                  aria-hidden="true"
                />
                <div className="min-w-0">
                  <div className="text-[12px] font-medium text-[#F4F5F7] tabular-nums truncate">
                    {rightDay ? formatSwarmDayChip(rightDay.dateKey) : 'Pick Day'}
                  </div>
                  <div className="text-[10px] font-mono tabular-nums text-[#9CA3AF] truncate">
                    {rightDay
                      ? `${formatDistance(rightDay.distanceM, units)} · ${formatDuration(
                          rightDay.durationMs
                        )}`
                      : 'Select day'}
                  </div>
                </div>
              </div>
              <ChevronDown className="w-3.5 h-3.5 text-[#6B7280] shrink-0" strokeWidth={1.5} />
            </button>
          </div>
        )}

        {/* 2. Bottom Control Row: Segmented Mode Switcher (`Styles` | `Eras` | `Days`), `50/50`, `Exit` */}
        <div className="mt-2.5 pt-2.5 border-t border-white/[0.07] flex items-center justify-between gap-2">
          <SegmentedControl<SplitCompareMode>
            value={compareMode}
            onChange={onChangeCompareMode}
            ariaLabel="Split comparison mode"
            options={COMPARE_MODE_TABS}
            fullWidth
            className="flex-1 max-w-[260px]"
          />

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                triggerCrownTick(0.5);
                onRecenterSplit();
              }}
              className="h-10 px-2.5 rounded-[11px] bg-[#181B20] hover:bg-[#21252C] border border-white/[0.08] flex items-center gap-1.5 text-[11px] font-mono tabular-nums font-medium text-[#D1D5DB] hover:text-[#F4F5F7] transition-all duration-100 active:scale-[0.97]"
              title="Recenter wipe divider to 50/50"
              aria-label="Recenter divider to 50/50"
            >
              <SplitSquareHorizontal className="w-3.5 h-3.5 text-[#8B92A0]" strokeWidth={ICON_STROKE_WIDTH} />
              <span>50/50</span>
            </button>

            <button
              type="button"
              onClick={onExit}
              className="h-10 px-3 rounded-[11px] bg-[#181B20] hover:bg-[#21252C] border border-white/[0.08] flex items-center gap-1.5 text-[12px] font-medium text-[#F4F5F7] transition-all duration-100 active:scale-[0.97]"
              aria-label="Exit Split-Screen Wipe"
            >
              <X className="w-3.5 h-3.5 text-[#8B92A0]" strokeWidth={ICON_STROKE_WIDTH} />
              <span>Exit</span>
            </button>
          </div>
        </div>
    </DockShell>
  );
}
