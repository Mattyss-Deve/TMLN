import type { PrebakedColorStop } from '../types/timeline';
import { clamp } from './geo';

const TRANSPARENT = 'rgba(0, 0, 0, 0)';
const UPCOMING_PREVIEW_COLOR = 'rgba(255, 255, 255, 0.14)';
const MIN_STEP = 0.00001;
const CUTOFF_FEATHER = 0.0004;

export interface CometGradientOptions {
  progress: number;
  tailSpan?: number;
  colorStops: PrebakedColorStop[];
  layer: 'bloom' | 'mid' | 'core';
  themeColor: string;
  upcomingColor?: string;
}

/**
 * Builds a strictly ascending MapLibre `line-gradient` expression
 * (`['interpolate', ['linear'], ['line-progress'], ...]`) that reveals the
 * route color-coded by transport mode up to `cutoffProgress` and hides the
 * remainder cleanly with transparent stops.
 */
export function buildLineGradientExpression(
  colorStops: PrebakedColorStop[],
  cutoffProgress: number,
  overrideColor?: string
): unknown[] {
  const cutoff = clamp(cutoffProgress, 0, 1);

  if (cutoff <= 0.0002 || colorStops.length === 0) {
    return ['interpolate', ['linear'], ['line-progress'], 0, TRANSPARENT, 1, TRANSPARENT];
  }

  // Fast-path uniform glow color (4 stops max)
  if (overrideColor) {
    if (cutoff >= 0.9996) {
      return [
        'interpolate',
        ['linear'],
        ['line-progress'],
        0,
        overrideColor,
        1,
        overrideColor,
      ];
    }
    const fadeEnd = Math.min(1, cutoff + CUTOFF_FEATHER);
    const expr: unknown[] = [
      'interpolate',
      ['linear'],
      ['line-progress'],
      0,
      overrideColor,
      cutoff,
      overrideColor,
      fadeEnd,
      TRANSPARENT,
    ];
    if (fadeEnd < 1) {
      expr.push(1, TRANSPARENT);
    }
    return expr;
  }

  // Multi-modal color stops up to `cutoff`, strictly monotonic
  const stops: [number, string][] = [];
  let activeColor = colorStops[0].color;

  const pushStop = (p: number, color: string) => {
    const clampedP = clamp(p, 0, 1);
    if (stops.length === 0) {
      stops.push([clampedP, color]);
      return;
    }
    const prevP = stops[stops.length - 1][0];
    if (clampedP <= prevP + MIN_STEP) {
      return;
    }
    stops.push([clampedP, color]);
  };

  pushStop(0, activeColor);

  for (let i = 0; i < colorStops.length; i++) {
    const s = colorStops[i];
    if (s.progress <= cutoff - MIN_STEP * 2) {
      activeColor = s.color;
      pushStop(s.progress, s.color);
    } else {
      break;
    }
  }

  if (cutoff >= 0.9996) {
    if (stops[stops.length - 1][0] < 1 - MIN_STEP) {
      pushStop(1, activeColor);
    } else {
      stops[stops.length - 1] = [1, activeColor];
    }
  } else {
    pushStop(cutoff, activeColor);
    const tailP = stops[stops.length - 1][0];
    const fadeEnd = Math.min(1, Math.max(tailP + MIN_STEP * 2, cutoff + CUTOFF_FEATHER));
    pushStop(fadeEnd, TRANSPARENT);
    if (stops[stops.length - 1][0] < 1 - MIN_STEP) {
      pushStop(1, TRANSPARENT);
    }
  }

  // Guarantee at least 2 strictly increasing stops for MapLibre
  if (stops.length < 2) {
    return ['interpolate', ['linear'], ['line-progress'], 0, activeColor, 1, activeColor];
  }

  const expr: unknown[] = ['interpolate', ['linear'], ['line-progress']];
  for (const [p, color] of stops) {
    expr.push(p, color);
  }
  return expr;
}

/**
 * Computes physical meter-accurate comet tail length (`450m..3,200m` scaled by
 * instant speed) converted to normalized arc delta (`<= 0.25`) so the glowing
 * tail stays vibrant and proportional even on `80+ km` round-trips and U-turns.
 */
export function computeMeterAccurateTailDelta(
  speedKmh: number,
  totalRouteMeters: number,
  isStill = false
): number {
  const safeSpeedKmh = isStill ? 0 : Math.max(0, Number.isFinite(speedKmh) ? speedKmh : 0);
  const instantSpeedMps = safeSpeedKmh / 3.6;
  const tailMeters = Math.min(3200, Math.max(450, instantSpeedMps * 22));
  return Math.min(0.25, tailMeters / Math.max(1, totalRouteMeters));
}

/**
 * Builds a razor-sharp dark obsidian under-casing `line-gradient` expression
 * (`#04070F` up to `p`, transparent beyond `p + 0.0005`) so the casing frames
 * the traveled colored ribbon without drawing black lines over unvisited routes.
 */
export function buildCasingGradientExpression(progress: number): unknown[] {
  const p = clamp(Number.isFinite(progress) ? progress : 0, 0.001, 0.999);
  const headEnd = Math.min(0.9997, p + 0.0005);
  return [
    'interpolate',
    ['linear'],
    ['line-progress'],
    0,
    '#04070F',
    p,
    '#04070F',
    headEnd,
    TRANSPARENT,
    1,
    TRANSPARENT,
  ];
}

/**
 * Zero-Worker GPU `line-gradient` Tail Shader expression builder (v2.8.0):
 * Drives `chronomap-route-glow` and `chronomap-route-core` directly on the GPU
 * at 120Hz without ever invoking `GeoJSONSource.setData()` during playback.
 *
 * Strictly enforces `0 < tailStart < p < p + 0.0005 < 1` with `p` clamped to
 * `[0.001, 0.999]` and `tailSpan` up to `0.25` so MapLibre GL JS never hits
 * duplicate or out-of-order gradient stops.
 */
export function buildCometGradientExpression({
  progress,
  tailSpan = 0.065,
  colorStops,
  layer,
  themeColor,
  upcomingColor = UPCOMING_PREVIEW_COLOR,
}: CometGradientOptions): unknown[] {
  const p = clamp(Number.isFinite(progress) ? progress : 0, 0.001, 0.999);
  const clampedSpan = clamp(tailSpan, 0.004, 0.25);
  const tailStart = clamp(p - clampedSpan, 0.0004, p - 0.0003);
  const headEnd = Math.min(0.9997, p + 0.0005);

  if (layer === 'core') {
    return [
      'interpolate',
      ['linear'],
      ['line-progress'],
      0,
      'rgba(255, 255, 255, 0.42)',
      tailStart,
      'rgba(255, 255, 255, 0.56)',
      p,
      'rgba(255, 255, 255, 1)',
      headEnd,
      TRANSPARENT,
      1,
      TRANSPARENT,
    ];
  }

  if (layer === 'bloom') {
    return [
      'interpolate',
      ['linear'],
      ['line-progress'],
      0,
      themeColor,
      tailStart,
      themeColor,
      p,
      '#ffffff',
      headEnd,
      TRANSPARENT,
      1,
      TRANSPARENT,
    ];
  }

  // layer === 'mid': multi-modal / themed traveled ribbon -> white-hot comet head -> faint upcoming preview
  const stops: [number, string][] = [];
  const pushStop = (pos: number, color: string) => {
    const safePos = clamp(pos, 0, 1);
    if (stops.length === 0) {
      stops.push([safePos, color]);
      return;
    }
    const prev = stops[stops.length - 1][0];
    if (safePos <= prev + MIN_STEP) return;
    stops.push([safePos, color]);
  };

  let activeColor = colorStops.length > 0 ? colorStops[0].color : themeColor;
  pushStop(0, activeColor);

  const maxModeStop = tailStart - 0.0002;
  for (let i = 0; i < colorStops.length; i++) {
    const s = colorStops[i];
    if (s.progress <= maxModeStop) {
      activeColor = s.color;
      pushStop(s.progress, s.color);
    } else {
      break;
    }
  }

  pushStop(tailStart, activeColor);
  pushStop(p, '#ffffff');
  pushStop(headEnd, upcomingColor);
  pushStop(1, upcomingColor);

  const expr: unknown[] = ['interpolate', ['linear'], ['line-progress']];
  for (const [pos, col] of stops) {
    expr.push(pos, col);
  }
  return expr;
}
