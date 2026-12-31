import type * as maplibregl from 'maplibre-gl';
import { clamp } from '../utils/geo';

export const TERMINATOR_SOURCE_ID = 'chronomap-solar-terminator';
export const TERMINATOR_CIVIL_VEIL_LAYER_ID = 'chronomap-terminator-civil-veil';
export const TERMINATOR_NAUTICAL_VEIL_LAYER_ID = 'chronomap-terminator-nautical-veil';
export const TERMINATOR_NIGHT_CORE_LAYER_ID = 'chronomap-terminator-night-core';
export const TERMINATOR_RIM_LAYER_ID = 'chronomap-terminator-rim';
export const TERMINATOR_MIN_SUBSOLAR_DELTA_DEG = 0.5;
export const TERMINATOR_SWEEP_STEP_DEG = 3;
export const TERMINATOR_POLE_CLAMP_DEG = 89.5;
export const TERMINATOR_EQUINOX_MIN_DECL_DEG = 0.05;

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const DAY_MS = 86_400_000;
const J2000_MS = 946_728_000_000; // 2000-01-01T12:00:00Z

export interface SubsolarPoint {
  /** Clamped away from 0° by ±0.05° near equinoxes so tan(delta) never divides by zero */
  declinationDeg: number;
  /** Exact astronomical solar declination (-23.44°..+23.44°) */
  rawDeclinationDeg: number;
  /** Subsolar longitude in [-180°, +180°] incorporating UTC time + Equation of Time */
  subsolarLngDeg: number;
  /** Equation of Time in minutes (-15..+17) */
  equationOfTimeMin: number;
  timestampMs: number;
}

function normalizeDeg(deg: number): number {
  const m = deg % 360;
  return m < 0 ? m + 360 : m;
}

function normalizeSignedDeg(deg: number): number {
  let d = normalizeDeg(deg);
  if (d > 180) d -= 360;
  return d;
}

/**
 * Computes exact subsolar declination (`-23.44°..+23.44°`, clamped away from `0°`
 * by `±0.05°` near equinoxes) and subsolar longitude (`[-180°, +180°]`) using
 * J2000.0 solar ephemeris + Equation of Time.
 */
export function computeSubsolarPoint(dateOrMs: Date | number): SubsolarPoint {
  const rawMs = dateOrMs instanceof Date ? dateOrMs.getTime() : dateOrMs;
  const timestampMs = Number.isFinite(rawMs) ? rawMs : Date.now();

  const d = (timestampMs - J2000_MS) / DAY_MS;

  // Mean longitude & mean anomaly of the Sun
  const L = normalizeDeg(280.460 + 0.9856474 * d);
  const g = normalizeDeg(357.528 + 0.9856003 * d);
  const gRad = g * DEG2RAD;

  // Ecliptic longitude & obliquity of the ecliptic
  const lambdaDeg = normalizeDeg(
    L + 1.915 * Math.sin(gRad) + 0.020 * Math.sin(2 * gRad)
  );
  const lambdaRad = lambdaDeg * DEG2RAD;
  const epsilonRad = (23.439 - 0.0000004 * d) * DEG2RAD;

  const sinLambda = Math.sin(lambdaRad);
  const cosLambda = Math.cos(lambdaRad);

  const raDeg = normalizeDeg(
    Math.atan2(Math.cos(epsilonRad) * sinLambda, cosLambda) * RAD2DEG
  );
  const rawDeclinationDeg = clamp(
    Math.asin(clamp(Math.sin(epsilonRad) * sinLambda, -1, 1)) * RAD2DEG,
    -23.44,
    23.44
  );

  // Clamp away from 0° by ±0.05° near equinoxes so tan(delta) never divides by zero
  const declinationDeg =
    Math.abs(rawDeclinationDeg) < TERMINATOR_EQUINOX_MIN_DECL_DEG
      ? rawDeclinationDeg >= 0
        ? TERMINATOR_EQUINOX_MIN_DECL_DEG
        : -TERMINATOR_EQUINOX_MIN_DECL_DEG
      : rawDeclinationDeg;

  // Equation of Time (minutes) = 4 * (L - RA) normalized to [-20, +20] min
  const equationOfTimeMin = clamp(normalizeSignedDeg(L - raDeg) * 4, -20, 20);

  // Subsolar longitude from UTC hours + Equation of Time:
  // At 12:00 UTC + 0 EoT -> subsolarLng = 0°; at 06:00 UTC -> +90°E; at 18:00 UTC -> -90°W
  const utcDayMs = ((timestampMs % DAY_MS) + DAY_MS) % DAY_MS;
  const utcHours = utcDayMs / 3_600_000;
  const trueSolarUtcHours = utcHours + equationOfTimeMin / 60;
  const subsolarLngDeg = normalizeSignedDeg((12 - trueSolarUtcHours) * 15);

  return {
    declinationDeg,
    rawDeclinationDeg,
    subsolarLngDeg,
    equationOfTimeMin,
    timestampMs,
  };
}

/**
 * Solves `sin(alpha) = sin(phi)*sin(delta) + cos(phi)*cos(delta)*cos(lng - subsolarLng)`
 * for the exact boundary latitude `phi(lng)` in `[-89.5°, +89.5°]` for any
 * solar depression angle `alphaDeg <= 0` (`0°` sunset/sunrise, `-6°` civil twilight,
 * `-12°` nautical twilight).
 *
 * Exploits exact N/S hemisphere symmetry (`phi(H, -delta, alpha) = -phi(H, +delta, alpha)`)
 * so polar midnight-sun and polar-night caps clamp monotonically without NaNs or flips.
 */
export function solveTerminatorLatitudeDeg(
  lngDeg: number,
  subsolarLngDeg: number,
  declinationDeg: number,
  depressionAlphaDeg: number
): number {
  const safeDecl =
    Math.abs(declinationDeg) < TERMINATOR_EQUINOX_MIN_DECL_DEG
      ? declinationDeg >= 0
        ? TERMINATOR_EQUINOX_MIN_DECL_DEG
        : -TERMINATOR_EQUINOX_MIN_DECL_DEG
      : clamp(declinationDeg, -23.44, 23.44);

  const sign = safeDecl >= 0 ? 1 : -1;
  const absDeclRad = Math.abs(safeDecl) * DEG2RAD;
  const hourAngleRad = normalizeSignedDeg(lngDeg - subsolarLngDeg) * DEG2RAD;
  const alphaRad = clamp(depressionAlphaDeg, -30, 0) * DEG2RAD;

  // A*sin(phi) + B*cos(phi) = C with A = sin(|delta|) > 0
  const A = Math.sin(absDeclRad);
  const B = Math.cos(absDeclRad) * Math.cos(hourAngleRad);
  const C = Math.sin(alphaRad); // <= 0
  const R = Math.hypot(A, B);

  let phiPosDeg: number;
  if (R <= 1e-9 || Math.abs(C) >= R) {
    // Entire meridian stays above solar depression alpha (polar midnight twilight):
    // collapse night boundary cleanly onto the dark pole (-89.5° for +delta)
    phiPosDeg = -TERMINATOR_POLE_CLAMP_DEG;
  } else {
    const gamma = Math.atan2(B, A); // in (-pi/2, +pi/2) since A > 0
    const theta = Math.asin(clamp(C / R, -1, 1)); // in [-pi/2, 0]
    const phiRad = theta - gamma; // in (-pi, +pi/2)
    phiPosDeg = clamp(
      phiRad * RAD2DEG,
      -TERMINATOR_POLE_CLAMP_DEG,
      TERMINATOR_POLE_CLAMP_DEG
    );
  }

  return Number((sign * phiPosDeg).toFixed(4));
}

/**
 * Generates a strictly monotonic `-180° -> +180°` sweep (`3°` steps, `121` vertices)
 * along a solar depression contour (`alphaDeg` = `0`, `-6`, `-12`).
 */
export function buildTerminatorContourLine(
  subsolar: SubsolarPoint,
  depressionAlphaDeg: number,
  stepDeg = TERMINATOR_SWEEP_STEP_DEG
): [number, number][] {
  const safeStep = Math.max(1, Math.min(15, Math.round(stepDeg)));
  const coords: [number, number][] = [];
  for (let lng = -180; lng <= 180; lng += safeStep) {
    const lat = solveTerminatorLatitudeDeg(
      lng,
      subsolar.subsolarLngDeg,
      subsolar.declinationDeg,
      depressionAlphaDeg
    );
    coords.push([lng, lat]);
  }
  if (coords.length === 0 || coords[coords.length - 1][0] !== 180) {
    coords.push([
      180,
      solveTerminatorLatitudeDeg(
        180,
        subsolar.subsolarLngDeg,
        subsolar.declinationDeg,
        depressionAlphaDeg
      ),
    ]);
  }
  return coords;
}

/**
 * Closes a monotonic `-180° -> +180°` terminator contour cleanly along the dark
 * pole (`-89.5°` when `delta >= 0`, `+89.5°` when `delta < 0`) so the night
 * hemisphere polygon NEVER tears or self-intersects across the `±180°` antimeridian.
 */
function buildNightHemisphereRing(
  contour: readonly [number, number][],
  declinationDeg: number
): [number, number][] {
  const darkPoleLat =
    declinationDeg >= 0 ? -TERMINATOR_POLE_CLAMP_DEG : TERMINATOR_POLE_CLAMP_DEG;

  const ring: [number, number][] = [];
  for (let i = 0; i < contour.length; i++) {
    ring.push([contour[i][0], contour[i][1]]);
  }
  // Step along the dark pole from +180° back to -180° in 30° segments so spherical
  // globe tessellation wraps the polar cap without chord clipping
  for (let lng = 180; lng >= -180; lng -= 30) {
    ring.push([lng, darkPoleLat]);
  }
  // Close ring explicitly on the starting vertex
  ring.push([contour[0][0], contour[0][1]]);
  return ring;
}

export interface SolarTerminatorBuildResult {
  subsolar: SubsolarPoint;
  geojson: GeoJSON.FeatureCollection;
}

/**
 * Builds the lightweight 4-feature Antimeridian-Proof Solar Terminator GeoJSON:
 * 1. `civil-veil` (`alpha = 0°`): subtle dusk/twilight veil
 * 2. `nautical-veil` (`alpha = -6°`): deeper nautical dusk shadow
 * 3. `night-core` (`alpha = -12°`): velvet night hemisphere
 * 4. `terminator-rim` (`alpha = 0°` LineString): delicate golden twilight horizon filament
 */
export function buildSolarTerminatorGeoJson(
  dateOrMs: Date | number
): SolarTerminatorBuildResult {
  const subsolar = computeSubsolarPoint(dateOrMs);

  const contour0 = buildTerminatorContourLine(subsolar, 0);
  const contour6 = buildTerminatorContourLine(subsolar, -6);
  const contour12 = buildTerminatorContourLine(subsolar, -12);

  const features: GeoJSON.Feature[] = [
    {
      type: 'Feature',
      id: 'civil-veil',
      properties: { kind: 'civil-veil', alphaDeg: 0 },
      geometry: {
        type: 'Polygon',
        coordinates: [buildNightHemisphereRing(contour0, subsolar.declinationDeg)],
      },
    },
    {
      type: 'Feature',
      id: 'nautical-veil',
      properties: { kind: 'nautical-veil', alphaDeg: -6 },
      geometry: {
        type: 'Polygon',
        coordinates: [buildNightHemisphereRing(contour6, subsolar.declinationDeg)],
      },
    },
    {
      type: 'Feature',
      id: 'night-core',
      properties: { kind: 'night-core', alphaDeg: -12 },
      geometry: {
        type: 'Polygon',
        coordinates: [buildNightHemisphereRing(contour12, subsolar.declinationDeg)],
      },
    },
    {
      type: 'Feature',
      id: 'terminator-rim',
      properties: { kind: 'terminator-rim', alphaDeg: 0 },
      geometry: {
        type: 'LineString',
        coordinates: contour0,
      },
    },
  ];

  return {
    subsolar,
    geojson: {
      type: 'FeatureCollection',
      features,
    },
  };
}

/**
 * Computes angular shift (degrees) between two subsolar points to gate
 * GeoJSON source updates strictly to `>= 0.5°` changes.
 */
export function computeSubsolarAngularDeltaDeg(
  prev: SubsolarPoint | null,
  next: SubsolarPoint
): number {
  if (!prev) return Infinity;
  const dLng = Math.abs(normalizeSignedDeg(next.subsolarLngDeg - prev.subsolarLngDeg));
  const dDecl = Math.abs(next.declinationDeg - prev.declinationDeg);
  return Math.hypot(dLng, dDecl);
}

/**
 * Converts a UTC scrub hour (`0.0 .. 24.0`) onto the base date's UTC calendar day
 * for smooth Solar Terminator scrubbing around the 3D Earth.
 */
export function buildSolarDateForUtcHour(
  baseDateOrMs: Date | number,
  utcHour: number
): Date {
  const baseMs = baseDateOrMs instanceof Date ? baseDateOrMs.getTime() : baseDateOrMs;
  const safeBase = Number.isFinite(baseMs) ? baseMs : Date.now();
  const d = new Date(safeBase);
  const utcMidnight = Date.UTC(
    d.getUTCFullYear(),
    d.getUTCMonth(),
    d.getUTCDate(),
    0,
    0,
    0
  );
  const normHour = ((Number.isFinite(utcHour) ? utcHour : 12) % 24 + 24) % 24;
  return new Date(utcMidnight + Math.round(normHour * 3_600_000));
}

/**
 * Pure GPU zoom-fade opacity expression (`1.0` at `z <= 5.2`, melting invisibly
 * to `0.0` by `z = 7.2`) using standard `fill-opacity` / `line-opacity` (ZERO FBOs).
 */
export function buildTerminatorZoomOpacityExpression(
  peakOpacity: number
): maplibregl.ExpressionSpecification {
  const safePeak = Number(clamp(peakOpacity, 0, 1).toFixed(3));
  return [
    'interpolate',
    ['linear'],
    ['zoom'],
    0,
    safePeak,
    5.2,
    safePeak,
    7.2,
    0,
  ] as maplibregl.ExpressionSpecification;
}
