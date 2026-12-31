import { useEffect, useState } from 'react';
import {
  Compass,
  Globe,
  Loader2,
  MapPin,
  Pause,
  Play,
  RotateCcw,
  Sun,
  X,
} from 'lucide-react';
import type {
  GlobeAtlasPin,
  GlobeAtlasResult,
  UnitSystem,
} from '../types/timeline';
import { formatDistance } from '../utils/format';

interface GlobeAtlasDockProps {
  atlas: GlobeAtlasResult | null;
  isLoading: boolean;
  units: UnitSystem;
  autoSpin: boolean;
  onToggleAutoSpin: () => void;
  /** `null` = live UTC clock; `0..24` = scrubbed UTC solar hour */
  solarUtcHour: number | null;
  liveUtcHour: number;
  onChangeSolarUtcHour: (hour: number | null) => void;
  selectedPin: GlobeAtlasPin | null;
  onClearSelectedPin: () => void;
  hasActiveTrip: boolean;
  currentDayLabel?: string;
  onDiveToCurrentDay: () => void;
  onDiveToDay: (dayId: string, autoPlay: boolean) => void;
  onExit: () => void;
  sidebarOpen?: boolean;
}

export function formatUtcHourLabel(hour: number): string {
  const norm = ((Number.isFinite(hour) ? hour : 12) % 24 + 24) % 24;
  const totalMin = Math.round(norm * 60) % 1440;
  const hh = Math.floor(totalMin / 60);
  const mm = totalMin % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')} UTC`;
}

function formatCompactMonthDay(dateKey: string): string {
  const parts = dateKey.split('-');
  if (parts.length !== 3) return dateKey;
  const local = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  if (Number.isNaN(local.getTime())) return dateKey;
  return local.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function GlobeAtlasDock({
  atlas,
  isLoading,
  units,
  autoSpin,
  onToggleAutoSpin,
  solarUtcHour,
  liveUtcHour,
  onChangeSolarUtcHour,
  selectedPin,
  onClearSelectedPin,
  hasActiveTrip,
  currentDayLabel,
  onDiveToCurrentDay,
  onDiveToDay,
  onExit,
  sidebarOpen = false,
}: GlobeAtlasDockProps) {
  const [chosenDayId, setChosenDayId] = useState<string | null>(null);

  useEffect(() => {
    if (selectedPin && selectedPin.days.length > 0) {
      setChosenDayId(selectedPin.days[0].id);
    } else {
      setChosenDayId(null);
    }
  }, [selectedPin]);

  const effectiveUtcHour = solarUtcHour ?? liveUtcHour;
  const totalPlaces = atlas?.totalPlaces ?? 0;
  const totalDays = atlas?.totalDays ?? 0;
  const totalDistLabel = formatDistance((atlas?.totalKm ?? 0) * 1000, units);

  const activeDayRef =
    selectedPin?.days.find((d) => d.id === chosenDayId) ??
    selectedPin?.days[0] ??
    null;

  return (
    <div
      className={`fixed bottom-0 left-0 right-0 z-20 pointer-events-none px-3 sm:px-4 safe-bottom-dock transition-[padding] duration-300 ${
        sidebarOpen ? 'lg:pl-[348px]' : ''
      }`}
    >
      <div
        className="pointer-events-auto mx-auto w-full max-w-[560px] rounded-[18px] px-3.5 pt-2.5 pb-2.5 select-none"
        style={{
          backgroundColor: 'rgba(17, 19, 23, 0.92)',
          border: '1px solid rgba(255, 255, 255, 0.08)',
          boxShadow: '0 16px 40px rgba(0, 0, 0, 0.52)',
        }}
        role="region"
        aria-label="3D Earth Globe and Life Constellation Controls"
      >
        {selectedPin ? (
          /* Pin-Selected State: Crisp Location Card + Horizontal Day Picker + Dive Into Day */
          <div className="space-y-2.5">
            <div className="flex items-start justify-between gap-2.5 min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <div className="w-8 h-8 rounded-[10px] bg-[#181B20] border border-white/[0.08] flex items-center justify-center shrink-0">
                  <MapPin className="w-4 h-4 text-[#F4A261]" strokeWidth={1.5} />
                </div>
                <div className="min-w-0">
                  <div className="text-[14px] font-semibold text-[#F4F5F7] truncate leading-tight">
                    {selectedPin.name}
                  </div>
                  <div className="text-[11px] font-mono tabular-nums text-[#9CA3AF] mt-0.5 truncate">
                    {selectedPin.dayCount}{' '}
                    {selectedPin.dayCount === 1 ? 'day' : 'days'} ·{' '}
                    {formatDistance(selectedPin.totalKm * 1000, units)}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={onClearSelectedPin}
                className="w-7 h-7 rounded-[8px] bg-[#181B20] hover:bg-[#21252C] border border-white/[0.08] flex items-center justify-center text-[#9CA3AF] hover:text-[#F4F5F7] transition-colors shrink-0"
                aria-label="Close location details"
              >
                <X className="w-3.5 h-3.5" strokeWidth={1.5} />
              </button>
            </div>

            {/* Compact Horizontal Scrollable List of Recorded Days */}
            {selectedPin.days.length > 0 && (
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
                {selectedPin.days.map((day) => {
                  const isSelected = activeDayRef?.id === day.id;
                  return (
                    <button
                      key={day.id}
                      type="button"
                      onClick={() => setChosenDayId(day.id)}
                      className={`px-2.5 py-1.5 rounded-[9px] text-[11px] font-medium tabular-nums whitespace-nowrap transition-colors border shrink-0 ${
                        isSelected
                          ? 'bg-[#21252C] border-[#38BDF8] text-[#F4F5F7]'
                          : 'bg-[#181B20] border-white/[0.08] text-[#9CA3AF] hover:text-[#F4F5F7] hover:border-white/[0.16]'
                      }`}
                    >
                      <span>{formatCompactMonthDay(day.dateKey)}</span>
                      <span className="text-[#6B7280] mx-1">·</span>
                      <span className="font-mono">
                        {formatDistance(day.distanceM, units)}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Full-Width Alabaster Dive Into Day + Dive & Play */}
            <div className="flex items-center gap-2 pt-0.5">
              <button
                type="button"
                disabled={!activeDayRef}
                onClick={() => {
                  if (activeDayRef) {
                    onDiveToDay(activeDayRef.id, false);
                  }
                }}
                className="flex-1 h-10 px-4 rounded-[11px] btn-primary-alabaster flex items-center justify-center gap-2 text-[13px] font-semibold transition-transform active:scale-[0.98] disabled:opacity-45"
              >
                <Compass className="w-4 h-4 shrink-0" strokeWidth={1.5} />
                <span className="truncate">
                  {activeDayRef
                    ? `Dive Into ${formatCompactMonthDay(activeDayRef.dateKey)}`
                    : 'Dive Into Day'}
                </span>
              </button>
              <button
                type="button"
                disabled={!activeDayRef}
                onClick={() => {
                  if (activeDayRef) {
                    onDiveToDay(activeDayRef.id, true);
                  }
                }}
                className="h-10 px-3 rounded-[11px] bg-[#181B20] hover:bg-[#21252C] border border-white/[0.10] flex items-center justify-center gap-1.5 text-[12px] font-medium text-[#F4F5F7] transition-colors shrink-0 disabled:opacity-45"
                title="Orbital Dive & Auto-Play"
                aria-label="Dive and Play"
              >
                <Play className="w-3.5 h-3.5 fill-current" strokeWidth={1.5} />
                <span>Dive &amp; Play</span>
              </button>
            </div>
          </div>
        ) : (
          /* Default Atlas State: Telemetry + Spin · Solar Terminator Scrubber · Dive & Exit */
          <div>
            {/* 1. Top Line: Quiet Lifetime Footprint Telemetry + Subtle Spin Toggle */}
            <div className="flex items-center justify-between gap-2 min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <Globe className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" strokeWidth={1.5} />
                <div className="text-[12px] font-mono tabular-nums text-[#D1D5DB] truncate">
                  {isLoading ? (
                    <span className="inline-flex items-center gap-1.5 text-[#9CA3AF]">
                      <Loader2 className="w-3 h-3 animate-spin text-[#38BDF8]" strokeWidth={1.5} />
                      <span>Charting constellation...</span>
                    </span>
                  ) : (
                    <span>
                      {totalPlaces} {totalPlaces === 1 ? 'region' : 'regions'} ·{' '}
                      {totalDays} {totalDays === 1 ? 'day' : 'days'} · {totalDistLabel}
                    </span>
                  )}
                </div>
              </div>

              <button
                type="button"
                onClick={onToggleAutoSpin}
                className={`h-7 px-2.5 rounded-[8px] border flex items-center gap-1.5 text-[11px] font-medium transition-colors shrink-0 ${
                  autoSpin
                    ? 'bg-[#21252C] border-[#38BDF8]/60 text-[#F4F5F7]'
                    : 'bg-[#181B20] border-white/[0.08] text-[#9CA3AF] hover:text-[#F4F5F7]'
                }`}
                aria-pressed={autoSpin}
                aria-label={autoSpin ? 'Pause Earth rotation' : 'Spin Earth'}
              >
                {autoSpin ? (
                  <Pause className="w-3 h-3 text-[#38BDF8]" strokeWidth={1.5} />
                ) : (
                  <Play className="w-3 h-3" strokeWidth={1.5} />
                )}
                <span>Spin</span>
              </button>
            </div>

            {/* 2. Middle Micro-Control: Real-Time Solar Terminator Scrubber (00:00 — 24:00 UTC) */}
            <div className="mt-2.5 px-1">
              <div className="flex items-center justify-between gap-2 mb-1">
                <div className="flex items-center gap-1.5 min-w-0">
                  <Sun className="w-3.5 h-3.5 text-[#F4A261] shrink-0" strokeWidth={1.5} />
                  <span className="text-[11px] font-medium text-[#D1D5DB]">
                    Solar Terminator
                  </span>
                  <span className="text-[11px] font-mono tabular-nums text-[#9CA3AF]">
                    {formatUtcHourLabel(effectiveUtcHour)}
                  </span>
                </div>
                {solarUtcHour !== null ? (
                  <button
                    type="button"
                    onClick={() => onChangeSolarUtcHour(null)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[6px] bg-[#21252C] border border-white/[0.12] text-[10px] font-medium text-[#F4F5F7] hover:bg-[#2A2F38] transition-colors shrink-0"
                    aria-label="Reset solar terminator to live UTC"
                  >
                    <RotateCcw className="w-2.5 h-2.5" strokeWidth={1.5} />
                    <span>Live</span>
                  </button>
                ) : (
                  <span className="text-[10px] font-mono uppercase tracking-wider text-[#6B7280] shrink-0">
                    Live UTC
                  </span>
                )}
              </div>
              <input
                type="range"
                min={0}
                max={24}
                step={0.1}
                value={effectiveUtcHour}
                onChange={(e) => {
                  const val = parseFloat(e.target.value);
                  if (Number.isFinite(val)) {
                    onChangeSolarUtcHour(Number(val.toFixed(1)));
                  }
                }}
                aria-label="Solar Terminator UTC Hour"
                className="w-full h-1.5 rounded-full appearance-none cursor-pointer accent-[#F4A261]"
                style={{
                  background:
                    'linear-gradient(90deg, #0A1328 0%, #1F3B6D 22%, #F4A261 48%, #7AB8F5 68%, #0A1328 100%)',
                }}
              />
              <div className="mt-0.5 flex items-center justify-between text-[9px] font-mono tabular-nums text-[#6B7280]">
                <span>00:00</span>
                <span>06:00</span>
                <span>12:00</span>
                <span>18:00</span>
                <span>24:00</span>
              </div>
            </div>

            {/* 3. Bottom Row: Dive Into Current Day (Alabaster Primary) + Subtle Exit */}
            <div className="mt-2.5 pt-2 border-t border-white/[0.08] flex items-center gap-2">
              <button
                type="button"
                disabled={!hasActiveTrip}
                onClick={onDiveToCurrentDay}
                className="flex-1 h-9 px-3.5 rounded-[10px] btn-primary-alabaster flex items-center justify-center gap-2 text-[12px] font-semibold transition-transform active:scale-[0.98] disabled:opacity-45"
              >
                <Compass className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
                <span className="truncate">
                  {currentDayLabel
                    ? `Dive Into ${currentDayLabel}`
                    : 'Dive Into Current Day'}
                </span>
              </button>

              <button
                type="button"
                onClick={onExit}
                className="h-9 px-3 rounded-[10px] bg-[#181B20] hover:bg-[#21252C] border border-white/[0.10] flex items-center gap-1.5 text-[12px] font-medium text-[#F4F5F7] transition-colors shrink-0"
                aria-label="Exit 3D Earth Globe"
              >
                <X className="w-3.5 h-3.5 text-[#9CA3AF]" strokeWidth={1.5} />
                <span>Exit</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
