import { useMemo } from 'react';
import type { AnimationController } from '../engine/animationController';
import { usePlaybackFrame } from '../engine/playbackStore';
import type {
  AccentThemeId,
  FlightArcSegment,
  TelemetryFrame,
  Trip,
  UnitSystem,
} from '../types/timeline';
import { clamp, MODE_COLORS } from '../utils/geo';
import { ACCENT_THEMES } from '../utils/settings';

interface CockpitHUDProps {
  controller: AnimationController;
  trip: Trip | null;
  frame?: TelemetryFrame | null;
  units: UnitSystem;
  accentTheme: AccentThemeId;
  sidebarOpen: boolean;
  visible: boolean;
}

const TAPE_PX_PER_DEG = 2.6;
const TAPE_VIEW_W = 220;
const PROFILE_W = 480;
const PROFILE_H = 38;
const PROFILE_SAMPLES = 96;

const CARDINAL_LABELS: Record<number, string> = {
  0: 'N',
  45: 'NE',
  90: 'E',
  135: 'SE',
  180: 'S',
  225: 'SW',
  270: 'W',
  315: 'NW',
};

interface CompassTick {
  key: string;
  x: number;
  isMajor: boolean;
  label: string | null;
  isCardinal: boolean;
}

// Precompute 3 full rotations (-360°..+720°) once so wraparound across 0°/360° is seamless
const COMPASS_TICKS: CompassTick[] = (() => {
  const ticks: CompassTick[] = [];
  for (let deg = -360; deg <= 720; deg += 5) {
    const norm = ((deg % 360) + 360) % 360;
    const isMajor = norm % 15 === 0;
    const cardinal = CARDINAL_LABELS[norm] ?? null;
    const label = isMajor
      ? cardinal ?? String(norm).padStart(3, '0')
      : null;
    ticks.push({
      key: `${deg}`,
      x: (deg + 360) * TAPE_PX_PER_DEG,
      isMajor,
      label,
      isCardinal: cardinal !== null,
    });
  }
  return ticks;
})();

function formatAltitude(meters: number, units: UnitSystem): {
  value: string;
  unit: string;
} {
  if (units === 'IMPERIAL') {
    const feet = Math.round(meters * 3.28084);
    return { value: feet.toLocaleString(), unit: 'ft' };
  }
  return { value: Math.round(meters).toLocaleString(), unit: 'm' };
}

function formatClimbRate(climbMs: number, units: UnitSystem): {
  text: string;
  trend: 'up' | 'down' | 'flat';
} {
  const trend: 'up' | 'down' | 'flat' =
    climbMs > 0.25 ? 'up' : climbMs < -0.25 ? 'down' : 'flat';
  const sign = climbMs >= 0.05 ? '+' : climbMs <= -0.05 ? '-' : '';
  if (units === 'IMPERIAL') {
    const fpm = Math.round(Math.abs(climbMs) * 196.8504);
    return { text: `${sign}${fpm} fpm`, trend };
  }
  return { text: `${sign}${Math.abs(climbMs).toFixed(1)} m/s`, trend };
}

interface TerrainCrossSectionGeometry {
  groundLinePath: string;
  groundAreaPath: string;
  flightPath: string | null;
  minElevM: number;
  maxElevM: number;
  peakTotalAltM: number;
  samples: Float32Array;
}

function buildTerrainCrossSection(
  elevations: Float32Array | null,
  flightArcs: FlightArcSegment[]
): TerrainCrossSectionGeometry | null {
  if (!elevations || elevations.length < 2) return null;

  const n = elevations.length;
  const samples = new Float32Array(PROFILE_SAMPLES);
  let minElevM = Infinity;
  let maxElevM = -Infinity;

  for (let i = 0; i < PROFILE_SAMPLES; i++) {
    const frac = i / (PROFILE_SAMPLES - 1);
    const idx = Math.min(n - 1, Math.round(frac * (n - 1)));
    const e = Number.isFinite(elevations[idx]) ? elevations[idx] : 0;
    samples[i] = e;
    if (e < minElevM) minElevM = e;
    if (e > maxElevM) maxElevM = e;
  }

  let peakFlightAltM = maxElevM;
  for (const arc of flightArcs) {
    const arcTop = maxElevM + arc.peakAltitudeM;
    if (arcTop > peakFlightAltM) peakFlightAltM = arcTop;
  }

  const elevSpan = Math.max(25, peakFlightAltM - minElevM);
  const padTop = 5;
  const padBottom = 4;
  const usableH = PROFILE_H - padTop - padBottom;

  const mapY = (altM: number): number => {
    const norm = clamp((altM - minElevM) / elevSpan, 0, 1);
    return Number((PROFILE_H - padBottom - norm * usableH).toFixed(1));
  };

  let groundLinePath = '';
  for (let i = 0; i < PROFILE_SAMPLES; i++) {
    const x = Number(((i / (PROFILE_SAMPLES - 1)) * PROFILE_W).toFixed(1));
    const y = mapY(samples[i]);
    groundLinePath += i === 0 ? `M ${x} ${y}` : ` L ${x} ${y}`;
  }
  const groundAreaPath = `${groundLinePath} L ${PROFILE_W} ${PROFILE_H} L 0 ${PROFILE_H} Z`;

  let flightPath: string | null = null;
  if (flightArcs.length > 0) {
    const segments: string[] = [];
    for (const arc of flightArcs) {
      let seg = '';
      for (let k = 0; k < arc.sampleCount; k += 3) {
        const p = clamp(arc.sampleProgresses[k], 0, 1);
        const x = Number((p * PROFILE_W).toFixed(1));
        const gIdx = clamp(
          Math.round(p * (PROFILE_SAMPLES - 1)),
          0,
          PROFILE_SAMPLES - 1
        );
        const y = mapY(samples[gIdx] + arc.sampleAltitudesM[k]);
        seg += k === 0 ? `M ${x} ${y}` : ` L ${x} ${y}`;
      }
      if (seg) segments.push(seg);
    }
    flightPath = segments.join(' ');
  }

  return {
    groundLinePath,
    groundAreaPath,
    flightPath,
    minElevM,
    maxElevM,
    peakTotalAltM: peakFlightAltM,
    samples,
  };
}

export function CockpitHUD({
  controller,
  trip,
  frame: frameProp,
  units,
  accentTheme,
  sidebarOpen,
  visible,
}: CockpitHUDProps) {
  const storeFrame = usePlaybackFrame();
  const frame = frameProp !== undefined ? frameProp : storeFrame;
  const elevations = controller.getElevationProfile();
  const flightArcs = controller.getFlightArcs();

  // Recompute terrain cross-section SVG once per trip or elevation hydration
  const elevationChecksum =
    elevations && elevations.length > 0
      ? Math.round(
          elevations[0] +
            elevations[Math.floor(elevations.length * 0.5)] +
            elevations[elevations.length - 1]
        )
      : 0;

  const profile = useMemo(
    () => buildTerrainCrossSection(elevations, flightArcs),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [trip?.id, elevations, flightArcs.length, elevationChecksum]
  );

  if (!visible || !trip || !frame) return null;

  const accent = ACCENT_THEMES[accentTheme];
  const modeColor = MODE_COLORS[frame.mode] ?? accent.primary;
  const headingDeg = ((Math.round(frame.bearing) % 360) + 360) % 360;
  const headingNorm = ((frame.bearing % 360) + 360) % 360;
  // Translate tape so current `headingNorm` aligns dead-center under the cyan lubber triangle
  const tapeOffsetPx =
    TAPE_VIEW_W / 2 - (headingNorm + 360) * TAPE_PX_PER_DEG;

  const altFmt = formatAltitude(frame.altitudeM, units);
  const climbFmt = formatClimbRate(frame.climbRateMs, units);
  const lateralGText = `${clamp(frame.lateralG, 0, 2.5).toFixed(2)} G`;

  const dotProgress = clamp(frame.lineProgress, 0, 1);
  const dotX = Number((dotProgress * PROFILE_W).toFixed(1));
  const dotY = (() => {
    if (!profile) return PROFILE_H - 8;
    const span = Math.max(25, profile.peakTotalAltM - profile.minElevM);
    const usableH = PROFILE_H - 9;
    const norm = clamp((frame.altitudeM - profile.minElevM) / span, 0, 1);
    return Number((PROFILE_H - 4 - norm * usableH).toFixed(1));
  })();

  const minLabel = formatAltitude(profile?.minElevM ?? 0, units);
  const maxLabel = formatAltitude(profile?.peakTotalAltM ?? 0, units);

  // Sit cleanly above PlaybackDock whether expanded (paused) or auto-compact (playing)
  const dockClearanceBottom = frame.isPlaying
    ? 'calc(max(env(safe-area-inset-bottom, 0px), 12px) + 64px)'
    : 'calc(max(env(safe-area-inset-bottom, 0px), 12px) + 124px)';

  return (
    <>
      {/* 1. Top Avionics Heading Tape (Altitude • Compass Ribbon • Climb Rate • Lateral G) */}
      <div
        style={{ top: 'calc(env(safe-area-inset-top, 28px) + 52px)' }}
        className={`fixed right-3 z-[18] flex justify-center pointer-events-none transition-all duration-300 ${
          sidebarOpen ? 'left-3 md:left-[356px]' : 'left-3'
        }`}
        aria-label="Glass-Cockpit Avionics HUD"
      >
        <div className="instrument-surface rounded-xl px-2.5 py-1.5 flex items-center gap-2 sm:gap-3 max-w-[490px] w-full border border-cyan-400/20">
          {/* Left Readout: Altitude & Climb/Descent Rate */}
          <div className="flex flex-col justify-center min-w-[76px] sm:min-w-[88px] shrink-0">
            <div className="flex items-baseline gap-1 font-mono tabular-nums">
              <span className="text-[12px] font-semibold text-white leading-none">
                {altFmt.value}
              </span>
              <span className="text-[9px] text-cyan-300/90 uppercase leading-none">
                {altFmt.unit}
              </span>
              {frame.isFlightArc && (
                <span className="px-1 py-0.2 rounded bg-cyan-500/20 text-[8px] text-cyan-200 font-semibold leading-none">
                  AIR
                </span>
              )}
            </div>
            <div
              className={`text-[10px] font-mono tabular-nums leading-tight mt-0.5 ${
                climbFmt.trend === 'up'
                  ? 'text-emerald-300'
                  : climbFmt.trend === 'down'
                    ? 'text-rose-300'
                    : 'text-slate-400'
              }`}
            >
              {climbFmt.text}
            </div>
          </div>

          {/* Center: Scrolling Compass Heading Ribbon */}
          <div className="relative flex-1 h-8 overflow-hidden rounded-lg bg-black/35 border border-white/[0.08]">
            <div
              className="absolute top-0 bottom-0 left-0 will-change-transform"
              style={{
                transform: `translate3d(${tapeOffsetPx.toFixed(1)}px, 0, 0)`,
              }}
            >
              {COMPASS_TICKS.map((tick) => (
                <div
                  key={tick.key}
                  className="absolute top-0 flex flex-col items-center -translate-x-1/2"
                  style={{ left: `${tick.x}px` }}
                >
                  <span
                    className="block w-px"
                    style={{
                      height: tick.isCardinal
                        ? '9px'
                        : tick.isMajor
                          ? '7px'
                          : '4px',
                      backgroundColor: tick.isCardinal
                        ? accent.primary
                        : tick.isMajor
                          ? 'rgba(226, 232, 240, 0.55)'
                          : 'rgba(148, 163, 184, 0.25)',
                    }}
                  />
                  {tick.label && (
                    <span
                      className={`mt-0.5 font-mono text-[9px] leading-none tracking-tight ${
                        tick.isCardinal
                          ? 'font-bold text-cyan-200'
                          : 'text-slate-400'
                      }`}
                    >
                      {tick.label}
                    </span>
                  )}
                </div>
              ))}
            </div>

            {/* Edge optical fades */}
            <div
              className="absolute inset-y-0 left-0 w-7 pointer-events-none"
              style={{
                background:
                  'linear-gradient(to right, rgba(6,9,16,0.92), rgba(6,9,16,0))',
              }}
            />
            <div
              className="absolute inset-y-0 right-0 w-7 pointer-events-none"
              style={{
                background:
                  'linear-gradient(to left, rgba(6,9,16,0.92), rgba(6,9,16,0))',
              }}
            />

            {/* Center Lubber Index & Digital Heading Bug */}
            <div className="absolute top-0 bottom-0 left-1/2 -translate-x-1/2 flex flex-col items-center pointer-events-none">
              <div
                className="w-0 h-0 border-l-[4px] border-r-[4px] border-t-[5px] border-l-transparent border-r-transparent"
                style={{ borderTopColor: accent.primary }}
              />
              <div className="mt-auto mb-0.5 px-1.5 py-[1px] rounded bg-[#050811]/95 border border-cyan-400/45 font-mono text-[9px] font-bold text-cyan-100 tabular-nums leading-none">
                {String(headingDeg).padStart(3, '0')}°
              </div>
            </div>
          </div>

          {/* Right Readout: Lateral Cornering G */}
          <div className="flex flex-col items-end justify-center min-w-[60px] sm:min-w-[68px] shrink-0">
            <div className="text-[9px] font-mono uppercase tracking-wider text-slate-400 leading-none">
              LAT G
            </div>
            <div
              className="text-[12px] font-mono font-semibold tabular-nums leading-tight mt-0.5"
              style={{
                color: frame.lateralG >= 0.35 ? '#fbbf24' : '#e2e8f0',
              }}
            >
              {lateralGText}
            </div>
          </div>
        </div>
      </div>

      {/* 2. Bottom Live Terrain Cross-Section Profile Strip (directly above PlaybackDock) */}
      {profile && (
        <div
          style={{ bottom: dockClearanceBottom }}
          className={`fixed right-3 z-[18] flex justify-center pointer-events-none transition-all duration-300 ${
            sidebarOpen ? 'left-3 md:left-[356px]' : 'left-3'
          }`}
          aria-label="Live Terrain Elevation Cross-Section"
        >
          <div className="instrument-surface rounded-xl px-2.5 py-1.5 w-full max-w-[560px] border border-white/[0.09]">
            <div className="flex items-center justify-between text-[9px] font-mono text-slate-400 mb-0.5 tabular-nums">
              <span className="flex items-center gap-1.5">
                <span
                  className="inline-block w-1.5 h-1.5 rounded-full"
                  style={{ backgroundColor: modeColor }}
                />
                <span className="uppercase tracking-wider text-slate-300">
                  Terrain Profile
                </span>
              </span>
              <span>
                {minLabel.value}–{maxLabel.value} {maxLabel.unit}
              </span>
            </div>

            <div className="relative h-[38px] w-full overflow-hidden rounded-md bg-black/25">
              <svg
                viewBox={`0 0 ${PROFILE_W} ${PROFILE_H}`}
                preserveAspectRatio="none"
                className="w-full h-full block"
              >
                <defs>
                  <linearGradient
                    id="cockpit-terrain-traveled"
                    x1="0"
                    y1="0"
                    x2="0"
                    y2="1"
                  >
                    <stop offset="0%" stopColor={accent.primary} stopOpacity="0.45" />
                    <stop offset="100%" stopColor={accent.primary} stopOpacity="0.04" />
                  </linearGradient>
                  <linearGradient
                    id="cockpit-terrain-ahead"
                    x1="0"
                    y1="0"
                    x2="0"
                    y2="1"
                  >
                    <stop offset="0%" stopColor="#94a3b8" stopOpacity="0.22" />
                    <stop offset="100%" stopColor="#94a3b8" stopOpacity="0.02" />
                  </linearGradient>
                  <clipPath id="cockpit-traveled-clip">
                    <rect x="0" y="0" width={dotX} height={PROFILE_H} />
                  </clipPath>
                </defs>

                {/* Upcoming terrain ridge silhouette */}
                <path d={profile.groundAreaPath} fill="url(#cockpit-terrain-ahead)" />
                <path
                  d={profile.groundLinePath}
                  fill="none"
                  stroke="rgba(148, 163, 184, 0.42)"
                  strokeWidth="1.2"
                />

                {/* Illuminated traveled terrain ridge */}
                <g clipPath="url(#cockpit-traveled-clip)">
                  <path
                    d={profile.groundAreaPath}
                    fill="url(#cockpit-terrain-traveled)"
                  />
                  <path
                    d={profile.groundLinePath}
                    fill="none"
                    stroke={accent.primary}
                    strokeWidth="1.6"
                  />
                </g>

                {/* Parabolic 3D Flight Arc overlay above terrain when trip includes flights */}
                {profile.flightPath && (
                  <path
                    d={profile.flightPath}
                    fill="none"
                    stroke="#38bdf8"
                    strokeWidth="1.3"
                    strokeDasharray="3 2.5"
                    opacity="0.88"
                  />
                )}

                {/* Vertical hairline drop & glowing live altitude dot */}
                <line
                  x1={dotX}
                  y1={dotY}
                  x2={dotX}
                  y2={PROFILE_H}
                  stroke={modeColor}
                  strokeOpacity="0.45"
                  strokeWidth="1"
                />
                <circle
                  cx={dotX}
                  cy={dotY}
                  r="5.5"
                  fill={modeColor}
                  opacity="0.28"
                />
                <circle
                  cx={dotX}
                  cy={dotY}
                  r="2.6"
                  fill="#ffffff"
                  stroke={modeColor}
                  strokeWidth="1.3"
                />
              </svg>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
