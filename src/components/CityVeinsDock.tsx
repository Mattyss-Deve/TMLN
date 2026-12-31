import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Car,
  ChevronDown,
  Clock,
  Footprints,
  Loader2,
  Pause,
  Play,
  TrainFront,
  X,
} from 'lucide-react';
import type {
  CityVeinsModeFilter,
  CityVeinsNetworkResult,
  CityVeinsPlaybackMode,
  CityVeinsTimeframe,
} from '../types/timeline';
import { clamp } from '../utils/geo';

interface CityVeinsDockProps {
  network: CityVeinsNetworkResult | null;
  isLoading: boolean;
  timeframe: CityVeinsTimeframe;
  onChangeTimeframe: (tf: CityVeinsTimeframe) => void;
  modeFilter: CityVeinsModeFilter;
  onChangeModeFilter: (mode: CityVeinsModeFilter) => void;
  playbackMode: CityVeinsPlaybackMode;
  onChangePlaybackMode: (mode: CityVeinsPlaybackMode) => void;
  isPlaying: boolean;
  onTogglePlay: () => void;
  heartbeatHour: number; // 0..24
  onScrubHeartbeatHour: (hour: number) => void;
  onExit: () => void;
  sidebarOpen?: boolean;
}

const MODE_FILTER_OPTIONS: ReadonlyArray<{
  id: CityVeinsModeFilter;
  label: string;
  shortLabel: string;
}> = [
  { id: 'all', label: 'All Modes', shortLabel: 'All Modes' },
  { id: 'transit', label: 'Transit', shortLabel: 'Transit' },
  { id: 'walk', label: 'Walk', shortLabel: 'Walk' },
  { id: 'drive', label: 'Drive', shortLabel: 'Drive' },
];

export function formatHeartbeatHour(hour: number): string {
  const norm = ((Number.isFinite(hour) ? hour : 0) % 24 + 24) % 24;
  const totalMinutes = Math.floor(norm * 60);
  const hh = Math.floor(totalMinutes / 60) % 24;
  const mm = totalMinutes % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export function resolveHeartbeatPhaseLabel(hour: number): string {
  const h = ((Number.isFinite(hour) ? hour : 0) % 24 + 24) % 24;
  if (h < 5) return 'Quiet Hours';
  if (h < 7) return 'Early Dawn';
  if (h < 10) return 'Morning Rush';
  if (h < 12) return 'Late Morning';
  if (h < 14.5) return 'Midday Pulse';
  if (h < 17) return 'Afternoon';
  if (h < 20) return 'Evening Flow';
  if (h < 22.5) return 'Night Transit';
  return 'Late Night';
}

function buildSparklinePaths(hourlyActivity: Float32Array | null): {
  areaPath: string;
  linePath: string;
} {
  if (!hourlyActivity || hourlyActivity.length < 24) {
    return {
      areaPath: 'M 0 28 L 240 28 L 240 30 L 0 30 Z',
      linePath: 'M 0 28 L 240 28',
    };
  }

  const W = 240;
  const H = 30;
  const topPad = 4;
  const baseline = H - 2;
  const usableH = baseline - topPad;

  const pts: Array<[number, number]> = [];
  for (let h = 0; h < 24; h++) {
    const x = (h / 23) * W;
    const v = clamp(hourlyActivity[h] ?? 0, 0, 1);
    const y = baseline - v * usableH;
    pts.push([x, y]);
  }

  // Smooth quadratic midpoint path for minimalist architectural sparkline
  let linePath = `M ${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  for (let i = 1; i < pts.length; i++) {
    const prev = pts[i - 1];
    const curr = pts[i];
    const midX = ((prev[0] + curr[0]) * 0.5).toFixed(1);
    const midY = ((prev[1] + curr[1]) * 0.5).toFixed(1);
    linePath += ` Q ${prev[0].toFixed(1)} ${prev[1].toFixed(1)} ${midX} ${midY}`;
  }
  const last = pts[pts.length - 1];
  linePath += ` L ${last[0].toFixed(1)} ${last[1].toFixed(1)}`;

  const areaPath = `${linePath} L ${W} ${H} L 0 ${H} Z`;
  return { areaPath, linePath };
}

function ModeFilterIcon({ filter }: { filter: CityVeinsModeFilter }) {
  const cls = 'w-3 h-3 shrink-0';
  switch (filter) {
    case 'transit':
      return <TrainFront className={cls} strokeWidth={1.5} />;
    case 'walk':
      return <Footprints className={cls} strokeWidth={1.5} />;
    case 'drive':
      return <Car className={cls} strokeWidth={1.5} />;
    case 'all':
    default:
      return <Activity className={cls} strokeWidth={1.5} />;
  }
}

export function CityVeinsDock({
  network,
  isLoading,
  timeframe,
  onChangeTimeframe,
  modeFilter,
  onChangeModeFilter,
  playbackMode,
  onChangePlaybackMode,
  isPlaying,
  onTogglePlay,
  heartbeatHour,
  onScrubHeartbeatHour,
  onExit,
  sidebarOpen = false,
}: CityVeinsDockProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const modePickerRef = useRef<HTMLDivElement>(null);
  const draggingPointerIdRef = useRef<number | null>(null);
  const [modeMenuOpen, setModeMenuOpen] = useState(false);

  useEffect(() => {
    if (!modeMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (
        modePickerRef.current &&
        !modePickerRef.current.contains(e.target as Node)
      ) {
        setModeMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [modeMenuOpen]);

  const years = useMemo(() => {
    const avail = network?.availableYears ?? [];
    return ['all', ...avail.slice(0, 4)];
  }, [network?.availableYears]);

  const { areaPath, linePath } = useMemo(
    () => buildSparklinePaths(network?.hourlyActivity ?? null),
    [network?.hourlyActivity]
  );

  const scrubFromClientX = (clientX: number) => {
    const el = trackRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const ratio = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    const nextHour = ratio * 23.98;
    if (playbackMode !== 'heartbeat_24h') {
      onChangePlaybackMode('heartbeat_24h');
    }
    onScrubHeartbeatHour(nextHour);
  };

  const handleTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    draggingPointerIdRef.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events
    }
    scrubFromClientX(e.clientX);
  };

  const handleTrackPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingPointerIdRef.current !== e.pointerId) return;
    scrubFromClientX(e.clientX);
  };

  const handleTrackPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingPointerIdRef.current !== e.pointerId) return;
    draggingPointerIdRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events
    }
  };

  const normalizedProgress = clamp(heartbeatHour / 24, 0, 1);
  const currentModeMeta =
    MODE_FILTER_OPTIONS.find((m) => m.id === modeFilter) ?? MODE_FILTER_OPTIONS[0];
  const dayCount = network?.dayCount ?? 0;
  const hubCount = network?.hubs.length ?? 0;

  return (
    <div
      className={`fixed bottom-0 left-0 right-0 z-20 pointer-events-none px-3 sm:px-4 safe-bottom-dock transition-[padding] duration-300 ${
        sidebarOpen ? 'lg:pl-[348px]' : ''
      }`}
    >
      <div
        className="pointer-events-auto mx-auto w-full max-w-[600px] rounded-[18px] px-3.5 pt-2.5 pb-2.5 select-none"
        style={{
          backgroundColor: 'rgba(17, 19, 23, 0.92)',
          border: '1px solid rgba(255, 255, 255, 0.08)',
          boxShadow: '0 16px 40px rgba(0, 0, 0, 0.52)',
        }}
        role="region"
        aria-label="City Veins Arterial Flow Controls"
      >
        {/* 1. Top Micro-Bar: Timeframe Switcher + Mode Filter Pill + Live Stat Readout */}
        <div className="flex items-center justify-between gap-2 min-w-0">
          {/* Compact Segmented Timeframe Switcher */}
          <div className="flex items-center gap-0.5 p-0.5 rounded-[9px] bg-[#181B20] border border-white/[0.08] overflow-x-auto no-scrollbar max-w-[52%]">
            {years.map((tf) => {
              const active = timeframe === tf;
              return (
                <button
                  key={tf}
                  type="button"
                  onClick={() => onChangeTimeframe(tf)}
                  className={`px-2 py-1 rounded-[7px] text-[11px] font-medium tabular-nums whitespace-nowrap transition-colors ${
                    active
                      ? 'bg-[#21252C] text-[#F4F5F7] border border-white/[0.12]'
                      : 'text-[#9CA3AF] hover:text-[#F4F5F7] border border-transparent'
                  }`}
                >
                  {tf === 'all' ? 'All' : tf}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {/* Concise Live Stat Readout */}
            <div className="hidden xs:flex sm:flex items-center gap-1 text-[11px] font-mono tabular-nums text-[#9CA3AF]">
              {isLoading ? (
                <>
                  <Loader2
                    className="w-3 h-3 animate-spin text-[#38BDF8]"
                    strokeWidth={1.5}
                  />
                  <span>Weaving...</span>
                </>
              ) : (
                <span>
                  {dayCount} {dayCount === 1 ? 'day' : 'days'} · {hubCount}{' '}
                  {hubCount === 1 ? 'hub' : 'hubs'}
                </span>
              )}
            </div>

            {/* Subtle Mode Filter Pill with Compact Inline Picker */}
            <div className="relative" ref={modePickerRef}>
              <button
                type="button"
                onClick={() => setModeMenuOpen((v) => !v)}
                className="h-7 px-2.5 rounded-[8px] bg-[#181B20] hover:bg-[#21252C] border border-white/[0.08] flex items-center gap-1.5 text-[11px] font-medium text-[#D1D5DB] hover:text-[#F4F5F7] transition-colors"
                aria-expanded={modeMenuOpen}
                aria-label="Filter transport mode"
              >
                <ModeFilterIcon filter={modeFilter} />
                <span>{currentModeMeta.shortLabel}</span>
                <ChevronDown className="w-3 h-3 text-[#6B7280]" strokeWidth={1.5} />
              </button>

              {modeMenuOpen && (
                <div
                  className="absolute right-0 bottom-full mb-1.5 p-1 rounded-[10px] min-w-[122px] z-30"
                  style={{
                    backgroundColor: '#111317',
                    border: '1px solid rgba(255, 255, 255, 0.12)',
                    boxShadow: '0 12px 28px rgba(0, 0, 0, 0.6)',
                  }}
                >
                  {MODE_FILTER_OPTIONS.map((opt) => {
                    const active = modeFilter === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          onChangeModeFilter(opt.id);
                          setModeMenuOpen(false);
                        }}
                        className={`w-full px-2.5 py-1.5 rounded-[7px] flex items-center gap-2 text-[12px] font-medium transition-colors ${
                          active
                            ? 'bg-[#21252C] text-[#F4F5F7]'
                            : 'text-[#9CA3AF] hover:text-[#F4F5F7] hover:bg-[#181B20]'
                        }`}
                      >
                        <ModeFilterIcon filter={opt.id} />
                        <span>{opt.label}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 2. 24-Hour Heartbeat Scrubber (`px-5` gesture-safe `44px` hit area + SVG Sparkline) */}
        <div className="mt-2">
          <div className="px-5 flex items-center justify-between text-[11px] leading-none mb-0.5">
            <span className="font-mono tabular-nums text-[#F4F5F7] font-medium">
              {playbackMode === 'heartbeat_24h'
                ? `${formatHeartbeatHour(heartbeatHour)} · ${resolveHeartbeatPhaseLabel(heartbeatHour)}`
                : 'All Hours · Steady Arterial Flow'}
            </span>
            <span className="sm:hidden text-[10px] font-mono tabular-nums text-[#9CA3AF]">
              {isLoading ? 'Weaving...' : `${dayCount}d · ${hubCount} hubs`}
            </span>
            <span className="hidden sm:inline text-[10px] font-mono tabular-nums text-[#6B7280]">
              00:00 — 24:00
            </span>
          </div>

          <div className="px-5">
            <div
              ref={trackRef}
              onPointerDown={handleTrackPointerDown}
              onPointerMove={handleTrackPointerMove}
              onPointerUp={handleTrackPointerUp}
              onPointerCancel={handleTrackPointerUp}
              role="slider"
              aria-label="24-Hour Life Heartbeat Scrubber"
              aria-valuemin={0}
              aria-valuemax={24}
              aria-valuenow={Number(heartbeatHour.toFixed(2))}
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'ArrowRight') {
                  e.preventDefault();
                  onChangePlaybackMode('heartbeat_24h');
                  onScrubHeartbeatHour((heartbeatHour + 0.5) % 24);
                } else if (e.key === 'ArrowLeft') {
                  e.preventDefault();
                  onChangePlaybackMode('heartbeat_24h');
                  onScrubHeartbeatHour((heartbeatHour + 23.5) % 24);
                }
              }}
              className="relative h-[44px] w-full flex items-center cursor-pointer touch-none"
            >
              {/* Minimalist 24-Hour SVG Activity Sparkline behind horizontal track */}
              <svg
                viewBox="0 0 240 30"
                preserveAspectRatio="none"
                className="absolute inset-x-0 top-1/2 -translate-y-1/2 w-full h-[26px] pointer-events-none"
                aria-hidden="true"
              >
                <defs>
                  <linearGradient id="veinsSparkFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.30" />
                    <stop offset="100%" stopColor="#38BDF8" stopOpacity="0.02" />
                  </linearGradient>
                </defs>
                <path d={areaPath} fill="url(#veinsSparkFill)" />
                <path
                  d={linePath}
                  fill="none"
                  stroke={
                    playbackMode === 'heartbeat_24h'
                      ? 'rgba(56, 189, 248, 0.70)'
                      : 'rgba(244, 245, 247, 0.34)'
                  }
                  strokeWidth="1.25"
                  vectorEffect="non-scaling-stroke"
                />
              </svg>

              {/* Base Track Rail */}
              <div className="relative w-full h-[3px] rounded-full bg-white/[0.10] pointer-events-none">
                {playbackMode === 'heartbeat_24h' && (
                  <div
                    className="absolute left-0 top-0 bottom-0 rounded-full bg-[#38BDF8]"
                    style={{ width: `${(normalizedProgress * 100).toFixed(2)}%` }}
                  />
                )}
              </div>

              {/* Crisp Alabaster Scrubber Thumb */}
              <div
                className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 pointer-events-none transition-opacity"
                style={{
                  left: `${(normalizedProgress * 100).toFixed(2)}%`,
                  opacity: playbackMode === 'heartbeat_24h' ? 1 : 0.45,
                }}
              >
                <div className="w-3.5 h-3.5 rounded-full bg-[#F4F5F7] border-2 border-[#090A0C] shadow-[0_0_0_2px_rgba(56,189,248,0.45)]" />
              </div>

              {/* Subtle 6h Horizon Ticks */}
              <div className="absolute inset-x-0 bottom-0 flex items-center justify-between text-[9px] font-mono tabular-nums text-[#6B7280] pointer-events-none">
                <span>00</span>
                <span>06</span>
                <span>12</span>
                <span>18</span>
                <span>24</span>
              </div>
            </div>
          </div>
        </div>

        {/* 3. Bottom Control Row: All Flow | 24h Segmented Toggle · Alabaster Play/Pause · Exit */}
        <div className="mt-2 pt-2 border-t border-white/[0.08] flex items-center justify-between gap-3">
          {/* Left: Clean Segmented Toggle (`All Flow` | `24h`) */}
          <div className="grid grid-cols-2 gap-0.5 p-0.5 rounded-[10px] bg-[#181B20] border border-white/[0.08]">
            <button
              type="button"
              onClick={() => onChangePlaybackMode('all_flow')}
              className={`px-2.5 py-1.5 rounded-[8px] flex items-center justify-center gap-1.5 text-[12px] font-medium transition-colors ${
                playbackMode === 'all_flow'
                  ? 'bg-[#21252C] text-[#F4F5F7] border border-white/[0.12]'
                  : 'text-[#9CA3AF] hover:text-[#F4F5F7] border border-transparent'
              }`}
            >
              <Activity className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
              <span>All Flow</span>
            </button>
            <button
              type="button"
              onClick={() => onChangePlaybackMode('heartbeat_24h')}
              className={`px-2.5 py-1.5 rounded-[8px] flex items-center justify-center gap-1.5 text-[12px] font-medium transition-colors ${
                playbackMode === 'heartbeat_24h'
                  ? 'bg-[#21252C] text-[#F4F5F7] border border-white/[0.12]'
                  : 'text-[#9CA3AF] hover:text-[#F4F5F7] border border-transparent'
              }`}
            >
              <Clock className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
              <span>24h</span>
            </button>
          </div>

          {/* Center: Crisp Alabaster Play / Pause Button */}
          <button
            type="button"
            onClick={onTogglePlay}
            className="w-10 h-10 rounded-full btn-primary-alabaster flex items-center justify-center shadow-[0_6px_18px_rgba(0,0,0,0.45)] active:scale-[0.95] transition-transform shrink-0"
            aria-label={isPlaying ? 'Pause City Veins' : 'Play City Veins'}
            title={isPlaying ? 'Pause animation' : 'Resume animation'}
          >
            {isPlaying ? (
              <Pause className="w-4 h-4 fill-current" strokeWidth={1.5} />
            ) : (
              <Play className="w-4 h-4 fill-current translate-x-[1px]" strokeWidth={1.5} />
            )}
          </button>

          {/* Right: Clean Exit / Done Button */}
          <button
            type="button"
            onClick={onExit}
            className="h-9 px-3 rounded-[10px] bg-[#181B20] hover:bg-[#21252C] border border-white/[0.10] flex items-center gap-1.5 text-[12px] font-medium text-[#F4F5F7] transition-colors shrink-0"
            aria-label="Exit City Veins and return to day replay"
          >
            <X className="w-3.5 h-3.5 text-[#9CA3AF]" strokeWidth={1.5} />
            <span>Done</span>
          </button>
        </div>
      </div>
    </div>
  );
}
