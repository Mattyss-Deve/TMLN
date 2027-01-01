import type {
  ActivitySubtype,
  FlightArcSegment,
  FrameRateCap,
  GhostPaceTable,
  PrebakedBinaryDay,
  PrebakedColorStop,
  PrebakedRoute,
  SpeedPreset,
  TelemetryFrame,
  TimelineScaleMode,
  TransportMode,
  Trip,
  TripSegment,
  Waypoint,
} from '../types/timeline';
import {
  buildStoryTimelineMap,
  type StoryTimelineMap,
} from './timelineMapper';
import { seedElevationBufferInPlace } from '../utils/elevationSampler';
import {
  clamp,
  computeBearing,
  haversineMeters,
  lerp,
  lerpAngle,
  MODE_COLORS,
} from '../utils/geo';
import { collapseStationaryClusters } from '../workers/timelineParser';
import {
  computeGhostSplitDeltaSeconds,
  queryGhostModeAtProgress,
  queryGhostProgressAtElapsedMs,
} from '../workers/corridorMatcher';
import {
  computeParabolicAltitudeM,
  computeParabolicClimbRateMs,
  detectFlightArcs,
  FLIGHT_LEAP_THRESHOLD_M,
} from './flightArcLayer';
export {
  applyRotationPitchRelief,
  CAMERA_BAND_HOLD_MS,
  CAMERA_MAX_BEARING_SLEW_DEG_PER_SEC,
  CAMERA_PITCH_SMOOTH_TIME_SEC,
  CAMERA_ZOOM_SMOOTH_TIME_SEC,
  CINEMA_MAX_ACCEL_LAG_M,
  CINEMA_MAX_CURVE_LEAD_DEG,
  computeCinemaAccelLagMeters,
  computeCinemaCurveLeadDeg,
  computeRotationPitchReliefFactor,
  computeRotationReliefPaddingRatio,
  computeTurnAwareForwardPaddingRatio,
  FAST_TRANSIT_THRESHOLD_MPS,
  FORWARD_PADDING_BOTTOM_PX,
  FORWARD_PADDING_TOP_RATIO,
  GROUND_SPEED_LPF_TAU_SEC,
  HERO_ORBIT_BEARING_DEG_PER_SEC,
  HERO_ORBIT_MIN_DWELL_MS,
  HERO_ORBIT_PITCH_DEG,
  REGIONAL_SPRINT_THRESHOLD_MPS,
  resolveStabilizedCameraTargets,
  resolveStabilizedCameraTargetsInPlace,
  ROTATION_PADDING_TOP_NORMAL_RATIO,
  ROTATION_PADDING_TOP_RELIEF_RATIO,
  ROTATION_PITCH_RELIEF_MAX_DEG_PER_SEC,
  ROTATION_PITCH_RELIEF_TARGET_PITCH_DEG,
  ROTATION_PITCH_RELIEF_THRESHOLD_DEG_PER_SEC,
  stepPhaseLockedCameraInPlace,
  UTURN_PADDING_TOP_RATIO,
  UTURN_ZOOM_PULLBACK,
  type CameraAltitudeBand,
  type PhaseLockedCameraOutput,
  type PhaseLockedCameraTarget,
  type StabilizedCameraParams,
  type StabilizedCameraTarget,
} from './springCamera';
import {
  computeCinemaCurveLeadDeg,
} from './springCamera';

export const UTURN_LOOKAHEAD_METERS = 300;
export const UTURN_HEADING_CHANGE_DEG = 100;
export const TANGENT_LOOKAHEAD_METERS = 140;
export const STATIONARY_BEARING_LOCK_SPEED_MPS = 1.5;

// Silky Play/Pause velocity ramp durations (v5.0.0)
export const PLAY_RAMP_IN_MS = 180;
export const PAUSE_RAMP_OUT_MS = 140;

/**
 * Pure cubic velocity ramp evaluator (`0..1`):
 * - `'in'` (`180ms`): smooth cubic ease from `0 -> 1` on Play
 * - `'out'` (`140ms`): smooth deceleration from `1 -> 0` on Pause
 */
export function computeVelocityRampScale(
  elapsedMs: number,
  durationMs: number,
  direction: 'in' | 'out'
): number {
  const safeDur = Math.max(1, Number.isFinite(durationMs) ? durationMs : 1);
  const t = clamp((Number.isFinite(elapsedMs) ? elapsedMs : 0) / safeDur, 0, 1);
  const eased =
    t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  return direction === 'in' ? eased : 1 - eased;
}

/**
 * Returns true when camera rotation must lock (zero spin) due to low speed
 * (`< 1.5 m/s` / `5.4 km/h`) or being inside a stationary stop.
 */
export function shouldLockCameraBearing(
  speedKmh: number,
  mode: TransportMode,
  hasActiveVisit = false
): boolean {
  if (hasActiveVisit || mode === 'STILL') return true;
  const speedMps = Number.isFinite(speedKmh) ? Math.max(0, speedKmh) / 3.6 : 0;
  return speedMps < STATIONARY_BEARING_LOCK_SPEED_MPS;
}

/**
 * Pre-computes a smoothed tangent bearing array (`Float64Array`) using a
 * `140m` forward chord vector along the route instead of noisy vertex-to-vertex
 * angles, eliminating GPS micro-zigzag camera jitter in O(N) time.
 */
export function computeLookaheadTangentBearings(
  lats: Float64Array,
  lngs: Float64Array,
  cumDistM: Float64Array,
  modeIndices: Uint8Array,
  fallbackBearings: Float64Array,
  stillModeIndex: number,
  lookaheadMeters = TANGENT_LOOKAHEAD_METERS
): Float64Array {
  const count = lats.length;
  const out = new Float64Array(count);
  if (count === 0) return out;

  const targetChordM = Math.max(20, Number.isFinite(lookaheadMeters) ? lookaheadMeters : TANGENT_LOOKAHEAD_METERS);
  let lastValidBearing = fallbackBearings[0] ?? 0;

  // Seed initial valid bearing from the first moving forward chord if starting stationary
  for (let k = 0; k < count; k++) {
    if (modeIndices[k] !== stillModeIndex) {
      let j = k;
      while (
        j + 1 < count &&
        cumDistM[j] - cumDistM[k] < targetChordM &&
        modeIndices[j + 1] !== stillModeIndex
      ) {
        j++;
      }
      if (j > k && haversineMeters(lats[k], lngs[k], lats[j], lngs[j]) >= 8) {
        lastValidBearing = computeBearing(lats[k], lngs[k], lats[j], lngs[j]);
      } else if (Number.isFinite(fallbackBearings[k])) {
        lastValidBearing = fallbackBearings[k];
      }
      break;
    }
  }

  let forwardIdx = 0;
  for (let i = 0; i < count; i++) {
    if (modeIndices[i] === stillModeIndex) {
      out[i] = lastValidBearing;
      continue;
    }

    if (forwardIdx < i) forwardIdx = i;
    while (
      forwardIdx + 1 < count &&
      cumDistM[forwardIdx] - cumDistM[i] < targetChordM &&
      modeIndices[forwardIdx + 1] !== stillModeIndex
    ) {
      forwardIdx++;
    }

    const fwdDistM =
      forwardIdx > i
        ? haversineMeters(lats[i], lngs[i], lats[forwardIdx], lngs[forwardIdx])
        : 0;
    if (fwdDistM >= 8) {
      const b = computeBearing(lats[i], lngs[i], lats[forwardIdx], lngs[forwardIdx]);
      out[i] = b;
      lastValidBearing = b;
    } else {
      out[i] = lastValidBearing;
    }
  }

  return out;
}

/**
 * Zero-allocation scan `300m` ahead (and `80m` behind for apex hold) in the
 * pre-allocated `bearings` and `cumDistM` buffers for sharp `> 100°` reversals.
 * Returns normalized U-turn proximity severity (`0..1`).
 */
export function scanAheadForSharpTurnSeverity(
  baked: BakedTimeline,
  startIdx: number,
  lookaheadMeters = UTURN_LOOKAHEAD_METERS,
  thresholdDeg = UTURN_HEADING_CHANGE_DEG
): number {
  const count = baked.count;
  if (count < 3) return 0;

  const idx = clamp(startIdx, 0, count - 1);
  const baseDist = baked.cumDistM[idx];
  const baseBearing = baked.bearings[idx];
  const maxAheadDist = baseDist + lookaheadMeters;
  const minBehindDist = baseDist - 80;

  let maxDeltaDeg = 0;

  // Scan forward 300m
  for (let j = idx + 1; j < count; j++) {
    const distM = baked.cumDistM[j];
    if (distM > maxAheadDist) break;
    // Skip stationary vertices (zero movement doesn't represent a turn)
    if (distM - baseDist < 12) continue;
    const diff = Math.abs(shortestAngleDiffDeg(baseBearing, baked.bearings[j]));
    if (diff > maxDeltaDeg) maxDeltaDeg = diff;
  }

  // Also scan 80m behind so camera holds relaxed framing smoothly through the apex
  for (let j = idx - 1; j >= 0; j--) {
    const distM = baked.cumDistM[j];
    if (distM < minBehindDist) break;
    if (baseDist - distM < 12) continue;
    const diff = Math.abs(shortestAngleDiffDeg(baked.bearings[j], baseBearing));
    if (diff > maxDeltaDeg) maxDeltaDeg = diff;
  }

  if (maxDeltaDeg <= thresholdDeg) return 0;
  return clamp((maxDeltaDeg - thresholdDeg) / 45, 0.35, 1);
}

/**
 * Computes effective screen-space ground traversal speed in meters/second
 * (`instantSpeedMps * effectiveTimeMultiplier`) for the camera zoom governor.
 */
export function computeEffectiveGroundSpeedMps(
  speedKmh: number,
  effectiveMultiplier: number,
  mode: TransportMode
): number {
  if (mode === 'STILL') return 0;
  const safeKmh = Math.max(0, Number.isFinite(speedKmh) ? speedKmh : 0);
  const safeMult = Math.max(1, Number.isFinite(effectiveMultiplier) ? effectiveMultiplier : 1);
  return (safeKmh / 3.6) * safeMult;
}

export const SPEED_PRESETS: SpeedPreset[] = [
  { kind: 'MULTIPLIER', multiplier: 1, label: '1x' },
  { kind: 'MULTIPLIER', multiplier: 10, label: '10x' },
  { kind: 'MULTIPLIER', multiplier: 60, label: '60x' },
  { kind: 'MULTIPLIER', multiplier: 300, label: '300x' },
  { kind: 'FIT_DURATION', seconds: 15, label: 'Fit 15s' },
  { kind: 'FIT_DURATION', seconds: 30, label: 'Fit 30s' },
  { kind: 'FIT_DURATION', seconds: 60, label: 'Fit 60s' },
];

export const DEFAULT_SPEED_PRESET: SpeedPreset = SPEED_PRESETS[5]; // Fit 30s

// Throttle React HUD & scrubber updates to 20Hz (50ms) while WebGL runs at native 120Hz
const HUD_THROTTLE_MS = 50;

// Anti-jitter uniform arc-length spline & angular velocity constants (v2.3.0)
const STATIONARY_COLLAPSE_RADIUS_M = 12;
const TARGET_ARC_STEP_M = 5;
const MAX_SPLINE_VERTICES_BUDGET = 4000;
const MAX_ANGULAR_VELOCITY_DEG_PER_SEC = 150;

// Logarithmic Smart Pacing constants
const SMART_DWELL_THRESHOLD_MS = 120_000; // > 2 min stationary dwell
const SMART_DWELL_PLAYBACK_MS = 1_200; // 1.2s scenic pause
const SMART_TURN_THRESHOLD_DEG = 35; // sharp turn threshold
const SMART_TURN_SPEED_FACTOR = 0.65; // -35% speed around sharp turns
const SMART_STRAIGHT_MAX_CURVATURE_DEG = 12;
const SMART_STRAIGHT_MIN_SPEED_KMH = 35;

const MODE_LIST: TransportMode[] = [
  'WALKING',
  'DRIVING',
  'CYCLING',
  'TRANSIT',
  'FLYING',
  'STILL',
];

const MODE_TO_INDEX: Record<TransportMode, number> = {
  WALKING: 0,
  DRIVING: 1,
  CYCLING: 2,
  TRANSIT: 3,
  FLYING: 4,
  STILL: 5,
};

export type FrameListener = (frame: TelemetryFrame) => void;

/**
 * Swiss cartographic velocity palette for 2D speed-graded route coloring.
 */
export function getSpeedGradeColor(
  speedKmh: number,
  mode: TransportMode
): string {
  if (mode === 'STILL' || speedKmh < 2) return '#64748b'; // slate-500 (dwell/stop)
  if (speedKmh < 7) return '#10b981'; // emerald-500 (walking pace)
  if (speedKmh < 22) return '#06b6d4'; // cyan-500 (cycling / urban tram)
  if (speedKmh < 52) return '#38bdf8'; // sky-400 (arterial / metro)
  if (speedKmh < 95) return '#f59e0b'; // amber-500 (express / highway)
  return '#f43f5e'; // rose-500 (high-speed rail / flight)
}

function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

function shortestAngleDiffDeg(fromDeg: number, toDeg: number): number {
  return ((toDeg - fromDeg + 540) % 360) - 180;
}

/**
 * Web Mercator projection helpers matching MapLibre's internal `line-progress`
 * geometric distance metric so shader gradient cutoff aligns to the exact pixel
 * under the moving location puck across all latitudes.
 */
function mercatorX(lng: number): number {
  return (lng + 180) / 360;
}

function mercatorY(lat: number): number {
  const clamped = clamp(lat, -85.051129, 85.051129);
  const sin = Math.sin((clamped * Math.PI) / 180);
  return 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI);
}

function buildStrictColorStops(
  coordCount: number,
  coordMercDist: number[],
  totalMercLen: number,
  colors: string[]
): PrebakedColorStop[] {
  const stops: PrebakedColorStop[] = [];
  if (coordCount < 2 || totalMercLen <= 0 || colors.length === 0) {
    return stops;
  }

  const firstColor = colors[0];
  stops.push({ progress: 0, color: firstColor });
  let prevColor = firstColor;
  let lastStopP = 0;

  for (let i = 1; i < coordCount; i++) {
    const col = colors[i];
    if (col !== prevColor) {
      const p = coordMercDist[i - 1] / totalMercLen;
      const holdP = Math.max(lastStopP + 0.00002, p);
      const stepP = Math.min(1, holdP + 0.00005);
      if (holdP < 0.9999) {
        stops.push({ progress: holdP, color: prevColor });
        stops.push({ progress: stepP, color: col });
        lastStopP = stepP;
        prevColor = col;
      }
    }
  }

  if (lastStopP < 1) {
    stops.push({ progress: 1, color: prevColor });
  }
  return stops;
}

export const CRAFT_MAX_ROLL_DEG = 18;

/**
 * Computes physical cornering roll/bank angle (`±18°` max for Car/Bus/Cycling)
 * directly from pre-allocated curvature buffer and real speed so roundabouts
 * and highway curves visibly bank the 3D craft.
 */
export function computeCraftRollFromCurvature(
  signedCurvatureDeg: number,
  speedKmh: number,
  mode: TransportMode,
  subtype: ActivitySubtype
): number {
  if (mode === 'STILL' || speedKmh < 2.0) return 0;
  const speedScale = clamp((speedKmh - 2) / 48, 0.12, 1);
  if (mode === 'FLYING' || subtype === 'FLYING') {
    return clamp((signedCurvatureDeg / 32) * CRAFT_MAX_ROLL_DEG * speedScale, -CRAFT_MAX_ROLL_DEG, CRAFT_MAX_ROLL_DEG);
  }
  if (mode === 'DRIVING' || mode === 'CYCLING' || subtype === 'BUS') {
    // Full ±18° physical banking on roundabouts and highway curves
    return clamp((signedCurvatureDeg / 28) * CRAFT_MAX_ROLL_DEG * speedScale, -CRAFT_MAX_ROLL_DEG, CRAFT_MAX_ROLL_DEG);
  }
  if (subtype === 'TRAM' || subtype === 'TRAIN' || mode === 'TRANSIT') {
    // Subtle rail cant tilt (±7°)
    return clamp((signedCurvatureDeg / 36) * 7 * speedScale, -7, 7);
  }
  // Subtle lean for walking/running (±5°)
  return clamp((signedCurvatureDeg / 40) * 5 * speedScale, -5, 5);
}

/**
 * Computes deceleration brake flare intensity (`0..1`) from instantaneous `dv/dt`
 * inside the 120Hz frame loop, boosted when braking into sharp turns or stops.
 */
export function computeDecelerationBrakeFlare(
  accelMps2: number,
  curvatureDeg: number,
  speedKmh: number,
  approachingStop: boolean
): number {
  if (speedKmh < 1.2) {
    return approachingStop ? 0.45 : 0;
  }
  let intensity = 0;
  if (accelMps2 < -0.45) {
    intensity = clamp((-accelMps2 - 0.45) / 2.2, 0, 1);
  }
  if (curvatureDeg > 32 && speedKmh > 14 && accelMps2 < 0.05) {
    const turnBrake = clamp((curvatureDeg - 32) / 45, 0, 0.72);
    if (turnBrake > intensity) intensity = turnBrake;
  }
  if (approachingStop && speedKmh > 3 && accelMps2 <= 0.1) {
    intensity = Math.max(intensity, 0.78);
  }
  return clamp(intensity, 0, 1);
}

function defaultSubtypeForMode(mode: TransportMode): ActivitySubtype {
  switch (mode) {
    case 'WALKING':
      return 'WALKING';
    case 'DRIVING':
      return 'DRIVING';
    case 'CYCLING':
      return 'CYCLING';
    case 'FLYING':
      return 'FLYING';
    case 'TRANSIT':
      return 'TRAIN';
    case 'STILL':
    default:
      return 'STILL';
  }
}

export interface BakedTimeline {
  count: number;
  times: Float64Array;
  lats: Float64Array;
  lngs: Float64Array;
  coordPairs: [number, number][]; // Pre-allocated [lng, lat] pairs
  bearings: Float64Array;
  smoothedBearings: Float64Array; // Pre-computed 140m lookahead forward-chord tangent bearings
  curvatures: Float64Array; // Local unsigned turn angle (0..180 deg) for Smart Pacing
  signedCurvatures: Float64Array; // Signed turn angle (-180..+180 deg) for 3D roll & curve lead
  speeds: Float64Array;
  cumDistM: Float64Array;
  lineProgress: Float64Array;
  elevations: Float32Array; // Pre-sampled ground elevation (meters, zero-alloc RAF reads)
  flightArcs: FlightArcSegment[]; // Detected 3D parabolic flight & long-leap arcs
  dwellTotalMs: Float64Array; // > 120_000 for vertices inside long stationary dwells
  smartVirtualMs: Float64Array; // Monotonic piecewise time-warp lookup table
  smartPaceFactors: Float64Array; // Per-vertex active travel pacing multiplier
  smartTotalActiveWeightedMs: number;
  smartLongDwellCount: number;
  arcStepM: number;
  modeIndices: Uint8Array;
  sourceWpIndices: Int32Array;
  route: PrebakedRoute;
}

/**
 * Zero-Overhead Visualizer Fast-Path for `.chronomap` pre-baked days:
 * Directly binds pre-compiled uniform `5m` arc-length typed arrays (`lats`, `lngs`,
 * `cumDist`, `dampedBearing`, `signedCurvature`, `smartPaceLut`, `modeIds`) straight
 * into `BakedTimeline` — skipping runtime jitter clustering, Catmull-Rom spline
 * oversampling, curvature scanning, and dwell detection completely.
 */
export function hydrateBakedTimelineFromBinary(
  trip: Trip,
  prebaked: PrebakedBinaryDay
): BakedTimeline {
  const count = prebaked.sampleCount;
  const times = new Float64Array(count);
  const lats = prebaked.lats;
  const lngs = prebaked.lngs;
  const coordPairs: [number, number][] = new Array(count);
  const bearings = new Float64Array(count);
  const signedCurvatures = new Float64Array(count);
  const curvatures = new Float64Array(count);
  const speeds = new Float64Array(count);
  const cumDistM = new Float64Array(count);
  const modeIndices = prebaked.modeIds;
  const aerialFlags = new Uint8Array(count);
  const sourceWpIndices = new Int32Array(count);
  const dwellTotalMs = new Float64Array(count);
  const smartVirtualMs = new Float64Array(count);
  const smartPaceFactors = new Float64Array(count);

  const t0 = trip.startTimeMs;
  for (let i = 0; i < prebaked.dwellRanges.length; i++) {
    const r = prebaked.dwellRanges[i];
    const s = clamp(r.startIdx, 0, Math.max(0, count - 1));
    const e = clamp(r.endIdx, s, count);
    for (let k = s; k < e; k++) {
      dwellTotalMs[k] = r.durationMs;
    }
  }

  for (let i = 0; i < count; i++) {
    times[i] = t0 + prebaked.timestampsOffsetSec[i] * 1000;
    coordPairs[i] = [lngs[i], lats[i]];
    bearings[i] = prebaked.dampedBearing[i];
    const sc = prebaked.signedCurvature[i];
    signedCurvatures[i] = sc;
    const absCurv = Math.abs(sc);
    curvatures[i] = absCurv;
    const spd = prebaked.speedsKmh[i];
    speeds[i] = spd;
    cumDistM[i] = prebaked.cumDist[i];
    aerialFlags[i] = modeIndices[i] === MODE_TO_INDEX.FLYING ? 1 : 0;
    sourceWpIndices[i] = i;
    smartVirtualMs[i] = prebaked.smartPaceLut[i] * 1000;

    if (dwellTotalMs[i] > SMART_DWELL_THRESHOLD_MS) {
      smartPaceFactors[i] = 1;
    } else if (absCurv > SMART_TURN_THRESHOLD_DEG) {
      smartPaceFactors[i] = SMART_TURN_SPEED_FACTOR;
    } else if (
      absCurv < SMART_STRAIGHT_MAX_CURVATURE_DEG &&
      spd >= SMART_STRAIGHT_MIN_SPEED_KMH
    ) {
      const boost = Math.min(0.45, 0.18 * Math.log2(spd / 25));
      smartPaceFactors[i] = 1 + Math.max(0.08, boost);
    } else {
      smartPaceFactors[i] = 1;
    }
  }

  // Single linear pass for static GeoJSON LineString & Mercator line-progress table
  const lineProgress = new Float64Array(count);
  const mercCum = new Float64Array(count);
  const coords: [number, number][] = [];
  const coordModeColors: string[] = [];
  const coordSpeedColors: string[] = [];
  const coordMercDist: number[] = [];

  let totalMercLen = 0;
  let prevMx = count > 0 ? mercatorX(lngs[0]) : 0;
  let prevMy = count > 0 ? mercatorY(lats[0]) : 0;

  if (count > 0) {
    const mode0 = MODE_LIST[modeIndices[0]] ?? 'STILL';
    coords.push(coordPairs[0]);
    coordModeColors.push(MODE_COLORS[mode0]);
    coordSpeedColors.push(getSpeedGradeColor(speeds[0], mode0));
    coordMercDist.push(0);
  }

  for (let i = 1; i < count; i++) {
    const mx = mercatorX(lngs[i]);
    const my = mercatorY(lats[i]);
    const segLen = Math.hypot(mx - prevMx, my - prevMy);
    totalMercLen += segLen;
    mercCum[i] = totalMercLen;

    if (segLen > 1e-10) {
      const modeI = MODE_LIST[modeIndices[i]] ?? 'STILL';
      coords.push(coordPairs[i]);
      coordModeColors.push(MODE_COLORS[modeI]);
      coordSpeedColors.push(getSpeedGradeColor(speeds[i], modeI));
      coordMercDist.push(totalMercLen);
      prevMx = mx;
      prevMy = my;
    }
  }

  if (totalMercLen > 0) {
    for (let i = 0; i < count; i++) {
      lineProgress[i] = mercCum[i] / totalMercLen;
    }
  }

  const colorStops = buildStrictColorStops(
    coords.length,
    coordMercDist,
    totalMercLen,
    coordModeColors
  );
  const speedColorStops = buildStrictColorStops(
    coords.length,
    coordMercDist,
    totalMercLen,
    coordSpeedColors
  );

  const elevations = new Float32Array(count);
  seedElevationBufferInPlace(lats, lngs, elevations);
  const flightArcs = detectFlightArcs(
    lats,
    lngs,
    times,
    modeIndices,
    lineProgress,
    count,
    MODE_TO_INDEX.FLYING,
    aerialFlags
  );

  const hasGeometry = coords.length >= 2 && totalMercLen > 0;
  const geojson: GeoJSON.FeatureCollection = hasGeometry
    ? {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: {},
            geometry: {
              type: 'LineString',
              coordinates: coords,
            },
          },
        ],
      }
    : { type: 'FeatureCollection', features: [] };

  const smoothedBearings = computeLookaheadTangentBearings(
    lats,
    lngs,
    cumDistM,
    modeIndices,
    bearings,
    MODE_TO_INDEX.STILL,
    TANGENT_LOOKAHEAD_METERS
  );

  return {
    count,
    times,
    lats,
    lngs,
    coordPairs,
    bearings,
    smoothedBearings,
    curvatures,
    signedCurvatures,
    speeds,
    cumDistM,
    lineProgress,
    elevations,
    flightArcs,
    dwellTotalMs,
    smartVirtualMs,
    smartPaceFactors,
    smartTotalActiveWeightedMs: prebaked.smartTotalActiveWeightedMs,
    smartLongDwellCount: prebaked.smartLongDwellCount,
    arcStepM: prebaked.arcStepM,
    modeIndices,
    sourceWpIndices,
    route: {
      tripId: trip.id,
      geojson,
      colorStops,
      speedColorStops,
      pointCount: coords.length,
      hasGeometry,
    },
  };
}

/**
 * Pre-bakes a Trip into flat, zero-allocation Float64Array buffers with:
 * 1. 12m stationary GPS jitter collapse into rock-solid centroids
 * 2. Uniform 5m arc-length Catmull-Rom spline resampling (bounded cleanly on mega-trips)
 * 3. Per-vertex curvature and monotonic Smart Pacing time-warp lookup tables
 * 4. Single static GeoJSON LineString + strictly ascending mode & speed color stops
 *
 * When `trip.prebakedBinary` is present (`.chronomap` archive), bypasses all
 * runtime preprocessing via `hydrateBakedTimelineFromBinary`.
 */
export function prebakeTripTimeline(trip: Trip): BakedTimeline {
  if (trip.prebakedBinary && trip.prebakedBinary.sampleCount > 0) {
    return hydrateBakedTimelineFromBinary(trip, trip.prebakedBinary);
  }
  const rawWaypoints = trip.waypoints;
  const cleanedWaypoints: Waypoint[] = collapseStationaryClusters(
    rawWaypoints,
    STATIONARY_COLLAPSE_RADIUS_M
  );
  const n = cleanedWaypoints.length;

  // Map each cleaned waypoint back to the nearest original waypoint index
  const cleanedToRawIdx = new Int32Array(n);
  let rawCursor = 0;
  for (let i = 0; i < n; i++) {
    const ts = cleanedWaypoints[i].timestampMs;
    while (
      rawCursor + 1 < rawWaypoints.length &&
      rawWaypoints[rawCursor + 1].timestampMs <= ts
    ) {
      rawCursor++;
    }
    cleanedToRawIdx[i] = rawCursor;
  }

  // Compute total moving distance to keep vertex budget smooth on mobile GPUs
  // while using exact 5m uniform arc-length steps on city/day trips (<= 20 km).
  let totalMovingDistM = 0;
  for (let i = 0; i + 1 < n; i++) {
    const w0 = cleanedWaypoints[i];
    const w1 = cleanedWaypoints[i + 1];
    if (w0.mode !== 'STILL') {
      totalMovingDistM += haversineMeters(w0.lat, w0.lng, w1.lat, w1.lng);
    }
  }
  const arcStepM =
    totalMovingDistM > TARGET_ARC_STEP_M * MAX_SPLINE_VERTICES_BUDGET
      ? totalMovingDistM / MAX_SPLINE_VERTICES_BUDGET
      : TARGET_ARC_STEP_M;

  const timesList: number[] = [];
  const latsList: number[] = [];
  const lngsList: number[] = [];
  const bearingsList: number[] = [];
  const speedsList: number[] = [];
  const cumDistList: number[] = [];
  const modeList: number[] = [];
  const aerialList: number[] = [];
  const srcWpList: number[] = [];

  for (let i = 0; i < n; i++) {
    const w0 = cleanedWaypoints[i];

    if (i === n - 1) {
      timesList.push(w0.timestampMs);
      latsList.push(w0.lat);
      lngsList.push(w0.lng);
      bearingsList.push(w0.bearing);
      speedsList.push(w0.mode === 'STILL' ? 0 : w0.speedKmh);
      cumDistList.push(w0.cumulativeDistanceM);
      modeList.push(MODE_TO_INDEX[w0.mode]);
      aerialList.push(w0.mode === 'FLYING' ? 1 : 0);
      srcWpList.push(cleanedToRawIdx[i]);
      break;
    }

    const w1 = cleanedWaypoints[i + 1];
    const spanMs = Math.max(0, w1.timestampMs - w0.timestampMs);
    const segDistM = haversineMeters(w0.lat, w0.lng, w1.lat, w1.lng);
    const dLat = Math.abs(w1.lat - w0.lat);
    const dLng = Math.abs(w1.lng - w0.lng);

    // Stationary / zero-distance span: emit clean anchor without spline substeps
    if (segDistM < 0.25 || (w0.mode === 'STILL' && w1.mode === 'STILL')) {
      timesList.push(w0.timestampMs);
      latsList.push(w0.lat);
      lngsList.push(w0.lng);
      bearingsList.push(w0.bearing);
      speedsList.push(0);
      cumDistList.push(w0.cumulativeDistanceM);
      modeList.push(MODE_TO_INDEX[w0.mode]);
      aerialList.push(0);
      srcWpList.push(cleanedToRawIdx[i]);
      continue;
    }

    const spanMode = w0.mode === 'STILL' ? w1.mode : w0.mode;
    const spanIsAerial =
      spanMode === 'FLYING' || segDistM > FLIGHT_LEAP_THRESHOLD_M ? 1 : 0;
    const spanStartSpeed = w0.mode === 'STILL' ? w1.speedKmh : w0.speedKmh;

    const canSpline =
      w0.mode === w1.mode &&
      spanMs > 0 &&
      spanMs <= 5 * 60_000 &&
      dLat < 0.15 &&
      dLng < 0.15 &&
      segDistM >= arcStepM * 0.6;

    const wPrev =
      canSpline &&
      i > 0 &&
      cleanedWaypoints[i - 1].mode === w0.mode &&
      haversineMeters(cleanedWaypoints[i - 1].lat, cleanedWaypoints[i - 1].lng, w0.lat, w0.lng) >= 0.5
        ? cleanedWaypoints[i - 1]
        : w0;
    const wNext =
      canSpline &&
      i + 2 < n &&
      cleanedWaypoints[i + 2].mode === w1.mode &&
      haversineMeters(w1.lat, w1.lng, cleanedWaypoints[i + 2].lat, cleanedWaypoints[i + 2].lng) >= 0.5
        ? cleanedWaypoints[i + 2]
        : w1;

    const padLat = Math.max(0.00008, dLat * 0.25);
    const padLng = Math.max(0.00008, dLng * 0.25);
    const minLat = Math.min(w0.lat, w1.lat) - padLat;
    const maxLat = Math.max(w0.lat, w1.lat) + padLat;
    const minLng = Math.min(w0.lng, w1.lng) - padLng;
    const maxLng = Math.max(w0.lng, w1.lng) + padLng;

    // Oversample the spline chord to build an accurate arc-length table s(t)
    const desiredSteps = Math.max(1, Math.round(segDistM / arcStepM));
    const fineSamples = canSpline
      ? clamp(desiredSteps * 2, 4, 48)
      : 1;

    const fineLats = new Float64Array(fineSamples + 1);
    const fineLngs = new Float64Array(fineSamples + 1);
    const fineArc = new Float64Array(fineSamples + 1);

    fineLats[0] = w0.lat;
    fineLngs[0] = w0.lng;
    fineArc[0] = 0;

    for (let f = 1; f <= fineSamples; f++) {
      const t = f / fineSamples;
      const lat =
        canSpline && f < fineSamples
          ? clamp(catmullRom(wPrev.lat, w0.lat, w1.lat, wNext.lat, t), minLat, maxLat)
          : lerp(w0.lat, w1.lat, t);
      const lng =
        canSpline && f < fineSamples
          ? clamp(catmullRom(wPrev.lng, w0.lng, w1.lng, wNext.lng, t), minLng, maxLng)
          : lerp(w0.lng, w1.lng, t);
      fineLats[f] = lat;
      fineLngs[f] = lng;
      fineArc[f] =
        fineArc[f - 1] +
        haversineMeters(fineLats[f - 1], fineLngs[f - 1], lat, lng);
    }

    const totalCurveLen = fineArc[fineSamples];
    const uniformSteps = Math.max(1, Math.round(totalCurveLen / arcStepM));
    let fineCursor = 0;

    for (let s = 0; s < uniformSteps; s++) {
      const frac = s / uniformSteps;
      const targetS = frac * totalCurveLen;

      while (
        fineCursor + 1 < fineSamples &&
        fineArc[fineCursor + 1] < targetS
      ) {
        fineCursor++;
      }

      let lat: number;
      let lng: number;
      if (s === 0 || totalCurveLen <= 1e-6) {
        lat = w0.lat;
        lng = w0.lng;
      } else {
        const arcSpan = fineArc[fineCursor + 1] - fineArc[fineCursor];
        const alpha = arcSpan > 1e-6 ? clamp((targetS - fineArc[fineCursor]) / arcSpan, 0, 1) : 0;
        lat = lerp(fineLats[fineCursor], fineLats[fineCursor + 1], alpha);
        lng = lerp(fineLngs[fineCursor], fineLngs[fineCursor + 1], alpha);
      }

      timesList.push(lerp(w0.timestampMs, w1.timestampMs, frac));
      latsList.push(lat);
      lngsList.push(lng);
      bearingsList.push(lerpAngle(w0.bearing, w1.bearing, frac));
      speedsList.push(lerp(spanStartSpeed, w1.speedKmh, frac));
      cumDistList.push(lerp(w0.cumulativeDistanceM, w1.cumulativeDistanceM, frac));
      modeList.push(MODE_TO_INDEX[spanMode]);
      aerialList.push(spanIsAerial);
      srcWpList.push(cleanedToRawIdx[i]);
    }
  }

  const count = timesList.length;
  const times = new Float64Array(timesList);
  const lats = new Float64Array(latsList);
  const lngs = new Float64Array(lngsList);
  const coordPairs: [number, number][] = new Array(count);
  for (let i = 0; i < count; i++) {
    coordPairs[i] = [lngs[i], lats[i]];
  }
  const bearings = new Float64Array(bearingsList);
  const curvatures = new Float64Array(count);
  const signedCurvatures = new Float64Array(count);
  const speeds = new Float64Array(speedsList);
  const cumDistM = new Float64Array(cumDistList);
  const modeIndices = new Uint8Array(modeList);
  const aerialFlags = new Uint8Array(aerialList);
  const sourceWpIndices = new Int32Array(srcWpList);

  // Recompute clean tangent bearings along resampled moving vertices
  let lastValidBearing = count > 0 ? bearings[0] : 0;
  for (let i = 0; i < count; i++) {
    if (modeIndices[i] === MODE_TO_INDEX.STILL) {
      bearings[i] = lastValidBearing;
      continue;
    }
    if (i + 1 < count) {
      const d = haversineMeters(lats[i], lngs[i], lats[i + 1], lngs[i + 1]);
      if (d >= 0.5) {
        const b = computeBearing(lats[i], lngs[i], lats[i + 1], lngs[i + 1]);
        bearings[i] = b;
        lastValidBearing = b;
        continue;
      }
    }
    bearings[i] = lastValidBearing;
  }

  const smoothedBearings = computeLookaheadTangentBearings(
    lats,
    lngs,
    cumDistM,
    modeIndices,
    bearings,
    MODE_TO_INDEX.STILL,
    TANGENT_LOOKAHEAD_METERS
  );

  // Compute local unsigned & signed curvature (turn angle) for Smart Pacing, craft banking & curve lead
  for (let i = 1; i + 1 < count; i++) {
    if (modeIndices[i] === MODE_TO_INDEX.STILL) {
      curvatures[i] = 0;
      signedCurvatures[i] = 0;
      continue;
    }
    // Look ~10-15m backward and forward along the same mode to measure clean turn angle
    let p = i - 1;
    while (
      p > 0 &&
      modeIndices[p] === modeIndices[i] &&
      haversineMeters(lats[p], lngs[p], lats[i], lngs[i]) < 12
    ) {
      p--;
    }
    let q = i + 1;
    while (
      q + 1 < count &&
      modeIndices[q] === modeIndices[i] &&
      haversineMeters(lats[i], lngs[i], lats[q], lngs[q]) < 12
    ) {
      q++;
    }

    const dIn = haversineMeters(lats[p], lngs[p], lats[i], lngs[i]);
    const dOut = haversineMeters(lats[i], lngs[i], lats[q], lngs[q]);
    if (dIn >= 1 && dOut >= 1) {
      const bIn = computeBearing(lats[p], lngs[p], lats[i], lngs[i]);
      const bOut = computeBearing(lats[i], lngs[i], lats[q], lngs[q]);
      const signed = shortestAngleDiffDeg(bIn, bOut);
      signedCurvatures[i] = signed;
      curvatures[i] = Math.abs(signed);
    }
  }

  // Detect contiguous stationary dwells (> 2 min) & build monotonic Smart Pacing lookup table
  const dwellTotalMs = new Float64Array(count);
  const smartPaceFactors = new Float64Array(count);
  const smartVirtualMs = new Float64Array(count);
  let smartLongDwellCount = 0;
  let smartTotalActiveWeightedMs = 0;

  let idx = 0;
  while (idx + 1 < count) {
    const isStaticStep = (k: number) =>
      haversineMeters(lats[k], lngs[k], lats[k + 1], lngs[k + 1]) < 1.0;

    if (isStaticStep(idx)) {
      const runStart = idx;
      while (idx + 1 < count && isStaticStep(idx)) {
        idx++;
      }
      const runDurationMs = Math.max(0, times[idx] - times[runStart]);
      if (runDurationMs > SMART_DWELL_THRESHOLD_MS) {
        smartLongDwellCount++;
        for (let k = runStart; k < idx; k++) {
          dwellTotalMs[k] = runDurationMs;
        }
      }
    } else {
      idx++;
    }
  }

  for (let i = 0; i < count; i++) {
    if (dwellTotalMs[i] > SMART_DWELL_THRESHOLD_MS) {
      smartPaceFactors[i] = 1;
    } else if (curvatures[i] > SMART_TURN_THRESHOLD_DEG) {
      // Gently ease playback speed down by 35% around sharp turns (> 35 deg)
      smartPaceFactors[i] = SMART_TURN_SPEED_FACTOR;
    } else if (
      curvatures[i] < SMART_STRAIGHT_MAX_CURVATURE_DEG &&
      speeds[i] >= SMART_STRAIGHT_MIN_SPEED_KMH
    ) {
      // Logarithmic acceleration on straight highway/rail segments
      const boost = Math.min(0.45, 0.18 * Math.log2(speeds[i] / 25));
      smartPaceFactors[i] = 1 + Math.max(0.08, boost);
    } else {
      smartPaceFactors[i] = 1;
    }
  }

  if (count > 0) {
    smartVirtualMs[0] = 0;
    for (let i = 0; i + 1 < count; i++) {
      const dt = Math.max(0, times[i + 1] - times[i]);
      if (dwellTotalMs[i] > SMART_DWELL_THRESHOLD_MS) {
        const dwellSlice =
          dwellTotalMs[i] > 0 ? (dt / dwellTotalMs[i]) * SMART_DWELL_PLAYBACK_MS : 0;
        smartVirtualMs[i + 1] = smartVirtualMs[i] + dwellSlice;
      } else {
        const weighted = dt / Math.max(0.25, smartPaceFactors[i]);
        smartTotalActiveWeightedMs += weighted;
        smartVirtualMs[i + 1] = smartVirtualMs[i] + weighted;
      }
    }
  }

  // Build deduplicated static GeoJSON coordinates + Mercator line-progress table
  const lineProgress = new Float64Array(count);
  const mercCum = new Float64Array(count);
  const coords: [number, number][] = [];
  const coordModeColors: string[] = [];
  const coordSpeedColors: string[] = [];
  const coordMercDist: number[] = [];

  let totalMercLen = 0;
  let prevMx = count > 0 ? mercatorX(lngs[0]) : 0;
  let prevMy = count > 0 ? mercatorY(lats[0]) : 0;

  if (count > 0) {
    const mode0 = MODE_LIST[modeIndices[0]];
    coords.push([lngs[0], lats[0]]);
    coordModeColors.push(MODE_COLORS[mode0]);
    coordSpeedColors.push(getSpeedGradeColor(speeds[0], mode0));
    coordMercDist.push(0);
  }

  for (let i = 1; i < count; i++) {
    const mx = mercatorX(lngs[i]);
    const my = mercatorY(lats[i]);
    const segLen = Math.hypot(mx - prevMx, my - prevMy);
    totalMercLen += segLen;
    mercCum[i] = totalMercLen;

    if (segLen > 1e-10) {
      const modeI = MODE_LIST[modeIndices[i]];
      coords.push([lngs[i], lats[i]]);
      coordModeColors.push(MODE_COLORS[modeI]);
      coordSpeedColors.push(getSpeedGradeColor(speeds[i], modeI));
      coordMercDist.push(totalMercLen);
      prevMx = mx;
      prevMy = my;
    }
  }

  if (totalMercLen > 0) {
    for (let i = 0; i < count; i++) {
      lineProgress[i] = mercCum[i] / totalMercLen;
    }
  }

  const colorStops = buildStrictColorStops(
    coords.length,
    coordMercDist,
    totalMercLen,
    coordModeColors
  );
  const speedColorStops = buildStrictColorStops(
    coords.length,
    coordMercDist,
    totalMercLen,
    coordSpeedColors
  );

  // Pre-allocate Float32Array ground elevations & detect 3D parabolic flight arcs
  const elevations = new Float32Array(count);
  seedElevationBufferInPlace(lats, lngs, elevations);
  const flightArcs = detectFlightArcs(
    lats,
    lngs,
    times,
    modeIndices,
    lineProgress,
    count,
    MODE_TO_INDEX.FLYING,
    aerialFlags
  );

  const hasGeometry = coords.length >= 2 && totalMercLen > 0;
  const geojson: GeoJSON.FeatureCollection = hasGeometry
    ? {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: {},
            geometry: {
              type: 'LineString',
              coordinates: coords,
            },
          },
        ],
      }
    : { type: 'FeatureCollection', features: [] };

  return {
    count,
    times,
    lats,
    lngs,
    coordPairs,
    bearings,
    smoothedBearings,
    curvatures,
    signedCurvatures,
    speeds,
    cumDistM,
    lineProgress,
    elevations,
    flightArcs,
    dwellTotalMs,
    smartVirtualMs,
    smartPaceFactors,
    smartTotalActiveWeightedMs,
    smartLongDwellCount,
    arcStepM,
    modeIndices,
    sourceWpIndices,
    route: {
      tripId: trip.id,
      geojson,
      colorStops,
      speedColorStops,
      pointCount: coords.length,
      hasGeometry,
    },
  };
}

export class AnimationController {
  private trip: Trip | null = null;
  private baked: BakedTimeline | null = null;
  private storyMap: StoryTimelineMap | null = null;
  private timelineScaleMode: TimelineScaleMode = 'story';
  private isPlaying = false;
  private loop = false;
  private smartPacing = true;
  private currentTimeMs = 0;
  private storyProgress = 0;
  private speedPreset: SpeedPreset = DEFAULT_SPEED_PRESET;

  private rafId: number | null = null;
  private lastRafTimeMs: number | null = null;
  private lastRenderEmitTimeMs: number | null = null;
  private lastHudEmitTimeMs = 0;
  private targetFps: FrameRateCap = 60;

  private smoothedBearing = 0;
  private smoothedCameraBearing = 0;
  private smoothedSpeedKmh = 0;
  private smoothedClimbRateMs = 0;
  private smoothedLateralG = 0;
  private smoothedUTurnProximity = 0;
  private smoothedCraftRollDeg = 0;
  private smoothedAccelMps2 = 0;
  private smoothedBrakeIntensity = 0;
  private smoothedCinemaCurveLeadDeg = 0;
  private prevRawSpeedKmh = 0;
  private prevSampleTimeMs = 0;
  private hasSmoothed = false;
  private lastEffectiveMultiplier = 1;
  private activeGhostTable: GhostPaceTable | null = null;
  private lastGhostDeltaSeconds: number | null = null;
  private ghostOvertakeSeq = 0;
  private externalSpeedScale = 1;
  private playRampElapsedMs = PLAY_RAMP_IN_MS;
  private pauseCoastActive = false;
  private pauseCoastElapsedMs = 0;
  private pauseCoastStartScale = 1;

  // Pre-allocated mutable frame state reused in-place on every 120Hz RAF tick (zero GC churn)
  private readonly frameState: TelemetryFrame = {
    tripId: '',
    isPlaying: false,
    loop: false,
    currentTimeMs: 0,
    startTimeMs: 0,
    endTimeMs: 0,
    progress: 0,
    storyProgress: 0,
    timelineScaleMode: 'story',
    lineProgress: 0,
    bakedIndex: 0,
    lat: 0,
    lng: 0,
    bearing: 0,
    cameraBearing: 0,
    isBearingLocked: true,
    speedKmh: 0,
    mode: 'STILL',
    cumulativeDistanceM: 0,
    totalDistanceM: 0,
    activeSegmentIndex: -1,
    activeSegment: null,
    activeVisit: null,
    activeVisitProgress: 0,
    traveledWaypointIndex: 0,
    speedPreset: DEFAULT_SPEED_PRESET,
    effectiveMultiplier: 1,
    smartPacing: true,
    altitudeM: 0,
    groundElevationM: 0,
    flightAltitudeAglM: 0,
    climbRateMs: 0,
    lateralG: 0,
    isFlightArc: false,
    flightArcProgress: 0,
    flightArcIndex: -1,
    uTurnProximity: 0,
    activitySubtype: 'STILL',
    signedCurvatureDeg: 0,
    craftRollDeg: 0,
    accelMps2: 0,
    brakeIntensity: 0,
    isSubway: false,
    cinemaAccelLagM: 0,
    cinemaCurveLeadDeg: 0,
    ghostActive: false,
    ghostProgress: 0,
    ghostLat: 0,
    ghostLng: 0,
    ghostBearing: 0,
    ghostMode: 'WALKING',
    ghostDeltaSeconds: 0,
    ghostOvertakeSeq: 0,
  };

  private frameListeners = new Set<FrameListener>();
  private hudListeners = new Set<FrameListener>();
  private controlListeners = new Set<FrameListener>();

  public subscribeFrame(listener: FrameListener): () => void {
    this.frameListeners.add(listener);
    const snap = this.getSnapshot();
    if (snap) listener(snap);
    return () => {
      this.frameListeners.delete(listener);
    };
  }

  public subscribeHud(listener: FrameListener): () => void {
    this.hudListeners.add(listener);
    const snap = this.getSnapshot();
    if (snap) listener(snap);
    return () => {
      this.hudListeners.delete(listener);
    };
  }

  /**
   * Zero-allocation 20Hz (`50ms`) control-rate telemetry subscription used by
   * the persistent Web Audio Spatial Foley DSP graph (receives pre-allocated frameState).
   */
  public subscribeControlRate(listener: FrameListener): () => void {
    this.controlListeners.add(listener);
    if (this.trip && this.baked) {
      listener(this.frameState);
    }
    return () => {
      this.controlListeners.delete(listener);
    };
  }

  public loadTrip(trip: Trip | null, autoPlay = false): PrebakedRoute | null {
    this.stopRaf();
    this.trip = trip;
    this.baked = trip ? prebakeTripTimeline(trip) : null;
    this.storyMap =
      trip && this.baked
        ? buildStoryTimelineMap(trip, this.timelineScaleMode, {
            times: this.baked.times,
            lineProgress: this.baked.lineProgress,
          })
        : null;
    this.isPlaying = false;
    this.hasSmoothed = false;
    this.activeGhostTable = null;
    this.lastGhostDeltaSeconds = null;
    this.externalSpeedScale = 1;
    this.playRampElapsedMs = PLAY_RAMP_IN_MS;
    this.pauseCoastActive = false;
    this.pauseCoastElapsedMs = 0;

    if (trip) {
      const startAt =
        this.timelineScaleMode === 'story' && this.smartPacing && this.storyMap
          ? this.storyMap.activeStartTimeMs
          : trip.startTimeMs;
      this.currentTimeMs = clamp(startAt, trip.startTimeMs, trip.endTimeMs);
      this.storyProgress = this.storyMap
        ? this.storyMap.wallTimeMsToStoryProgress(this.currentTimeMs)
        : 0;
      const frame = this.computeFrameInPlace(true, 0);
      if (frame) {
        this.emitAll(frame, true);
      }
      if (autoPlay) {
        this.play();
      }
    }

    return this.baked?.route ?? null;
  }

  public setTimelineScaleMode(mode: TimelineScaleMode): void {
    if (this.timelineScaleMode === mode) return;
    this.timelineScaleMode = mode;
    if (this.trip && this.baked) {
      this.storyMap = buildStoryTimelineMap(this.trip, mode, {
        times: this.baked.times,
        lineProgress: this.baked.lineProgress,
      });
      this.storyProgress = this.storyMap.wallTimeMsToStoryProgress(this.currentTimeMs);
      this.emitCurrent(false, true);
    }
  }

  public getTimelineScaleMode(): TimelineScaleMode {
    return this.timelineScaleMode;
  }

  public getStoryTimelineMap(): StoryTimelineMap | null {
    return this.storyMap;
  }

  public seekToStoryProgress(storyU: number): void {
    if (!this.trip) return;
    // Manual scrubbing bypasses play/pause velocity ramps immediately for 100% instant feel
    this.cancelPauseCoast();
    this.playRampElapsedMs = PLAY_RAMP_IN_MS;
    const u = clamp(Number.isFinite(storyU) ? storyU : 0, 0, 1);
    if (this.storyMap) {
      this.storyProgress = u;
      this.currentTimeMs = clamp(
        this.storyMap.storyProgressToWallTimeMs(u),
        this.trip.startTimeMs,
        this.trip.endTimeMs
      );
      this.hasSmoothed = false;
      this.emitCurrent(true, true);
      return;
    }
    this.seekToProgress(u);
  }

  public getPrebakedRoute(): PrebakedRoute | null {
    return this.baked?.route ?? null;
  }

  public getBakedTimeline(): BakedTimeline | null {
    return this.baked;
  }

  public getElevationProfile(): Float32Array | null {
    return this.baked?.elevations ?? null;
  }

  public getFlightArcs(): FlightArcSegment[] {
    return this.baked?.flightArcs ?? [];
  }

  public notifyElevationsUpdated(): void {
    this.emitCurrent(false, true);
  }

  public setGhostTable(table: GhostPaceTable | null): void {
    this.activeGhostTable = table;
    this.lastGhostDeltaSeconds = null;
    this.emitCurrent(false, true);
  }

  public getGhostTable(): GhostPaceTable | null {
    return this.activeGhostTable;
  }

  public setExternalSpeedScale(scale: number): void {
    this.externalSpeedScale = clamp(Number.isFinite(scale) ? scale : 1, 0.25, 4.0);
  }

  /**
   * Builds a multi-colored GeoJSON FeatureCollection of the exact traveled route
   * from vertex 0 up to `frame.bakedIndex` plus the exact current interpolated
   * `[frame.lng, frame.lat]` tip. Retained for backward compatibility and tests.
   */
  public buildTraveledGeoJson(
    frame: TelemetryFrame,
    options?: { speedGraded?: boolean }
  ): GeoJSON.FeatureCollection {
    const b = this.baked;
    if (!b || b.count === 0 || b.route.tripId !== frame.tripId) {
      return { type: 'FeatureCollection', features: [] };
    }

    const speedGraded = Boolean(options?.speedGraded);
    const endIdx = clamp(frame.bakedIndex, 0, b.count - 1);
    const features: GeoJSON.Feature<GeoJSON.LineString>[] = [];

    const colorAt = (idx: number): { color: string; mode: TransportMode } => {
      const mode = MODE_LIST[b.modeIndices[idx]];
      return {
        color: speedGraded
          ? getSpeedGradeColor(b.speeds[idx], mode)
          : MODE_COLORS[mode],
        mode,
      };
    };

    let runStyle = colorAt(0);
    let runCoords: [number, number][] = [b.coordPairs[0]];

    for (let i = 1; i <= endIdx; i++) {
      const nextStyle = colorAt(i);
      const pt = b.coordPairs[i];

      if (nextStyle.color !== runStyle.color) {
        const prevPt = runCoords[runCoords.length - 1];
        if (prevPt[0] !== pt[0] || prevPt[1] !== pt[1]) {
          runCoords.push(pt);
        }
        if (runCoords.length >= 2) {
          features.push({
            type: 'Feature',
            properties: { color: runStyle.color, mode: runStyle.mode },
            geometry: { type: 'LineString', coordinates: runCoords },
          });
        }
        runStyle = nextStyle;
        runCoords = [pt];
      } else {
        const prevPt = runCoords[runCoords.length - 1];
        if (
          Math.abs(prevPt[0] - pt[0]) > 1e-7 ||
          Math.abs(prevPt[1] - pt[1]) > 1e-7
        ) {
          runCoords.push(pt);
        }
      }
    }

    const tip: [number, number] = [frame.lng, frame.lat];
    const lastPt = runCoords[runCoords.length - 1];
    if (
      Math.abs(lastPt[0] - tip[0]) > 1e-8 ||
      Math.abs(lastPt[1] - tip[1]) > 1e-8
    ) {
      runCoords.push(tip);
    }

    if (runCoords.length >= 2) {
      features.push({
        type: 'Feature',
        properties: { color: runStyle.color, mode: runStyle.mode },
        geometry: { type: 'LineString', coordinates: runCoords },
      });
    }

    return {
      type: 'FeatureCollection',
      features,
    };
  }

  /**
   * Builds a trailing comet head GeoJSON covering the last ~120 pre-baked spline
   * points behind the puck up to `[frame.lng, frame.lat]`.
   */
  public buildCometHeadGeoJson(
    frame: TelemetryFrame,
    tailPoints = 120
  ): GeoJSON.FeatureCollection {
    const b = this.baked;
    if (!b || b.count === 0 || b.route.tripId !== frame.tripId) {
      return { type: 'FeatureCollection', features: [] };
    }

    const endIdx = clamp(frame.bakedIndex, 0, b.count - 1);
    const startIdx = Math.max(0, endIdx - Math.max(4, tailPoints));
    const coords: [number, number][] = [b.coordPairs[startIdx]];

    for (let i = startIdx + 1; i <= endIdx; i++) {
      const pt = b.coordPairs[i];
      const prev = coords[coords.length - 1];
      if (Math.abs(prev[0] - pt[0]) > 1e-7 || Math.abs(prev[1] - pt[1]) > 1e-7) {
        coords.push(pt);
      }
    }

    const tip: [number, number] = [frame.lng, frame.lat];
    const last = coords[coords.length - 1];
    if (Math.abs(last[0] - tip[0]) > 1e-8 || Math.abs(last[1] - tip[1]) > 1e-8) {
      coords.push(tip);
    }

    if (coords.length < 2) {
      return { type: 'FeatureCollection', features: [] };
    }

    const mode = frame.mode === 'STILL' ? MODE_LIST[b.modeIndices[endIdx]] : frame.mode;
    return {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { color: MODE_COLORS[mode], mode },
          geometry: { type: 'LineString', coordinates: coords },
        },
      ],
    };
  }

  private cancelPauseCoast(): void {
    if (this.pauseCoastActive) {
      this.pauseCoastActive = false;
      this.pauseCoastElapsedMs = 0;
      if (!this.isPlaying) {
        this.stopRaf();
      }
    }
  }

  public getVelocityRampScale(): number {
    if (this.isPlaying) {
      return computeVelocityRampScale(
        this.playRampElapsedMs,
        PLAY_RAMP_IN_MS,
        'in'
      );
    }
    if (this.pauseCoastActive) {
      return (
        this.pauseCoastStartScale *
        computeVelocityRampScale(
          this.pauseCoastElapsedMs,
          PAUSE_RAMP_OUT_MS,
          'out'
        )
      );
    }
    return 0;
  }

  public play(): void {
    if (!this.trip || this.isPlaying) return;
    const useStoryBounds =
      this.timelineScaleMode === 'story' && this.smartPacing && Boolean(this.storyMap);
    const activeStart =
      useStoryBounds && this.storyMap
        ? this.storyMap.activeStartTimeMs
        : this.trip.startTimeMs;
    const activeEnd =
      useStoryBounds && this.storyMap
        ? this.storyMap.activeEndTimeMs
        : this.trip.endTimeMs;

    if (this.currentTimeMs >= activeEnd || this.currentTimeMs < activeStart) {
      this.currentTimeMs = activeStart;
      this.storyProgress = 0;
      this.hasSmoothed = false;
    }
    this.pauseCoastActive = false;
    this.pauseCoastElapsedMs = 0;
    this.playRampElapsedMs = 0;
    this.isPlaying = true;
    this.lastRafTimeMs = null;
    this.emitCurrent(true, true);
    this.startRaf();
  }

  public pause(): void {
    if (!this.isPlaying) {
      this.cancelPauseCoast();
      return;
    }
    const startScale = computeVelocityRampScale(
      this.playRampElapsedMs,
      PLAY_RAMP_IN_MS,
      'in'
    );
    this.isPlaying = false;
    const canCoast =
      Boolean(this.trip) &&
      startScale > 0.05 &&
      this.currentTimeMs < (this.trip?.endTimeMs ?? 0) &&
      (typeof document === 'undefined' || document.visibilityState !== 'hidden');
    if (canCoast && this.rafId !== null) {
      this.pauseCoastActive = true;
      this.pauseCoastElapsedMs = 0;
      this.pauseCoastStartScale = startScale;
      this.emitCurrent(false, true);
    } else {
      this.pauseCoastActive = false;
      this.pauseCoastElapsedMs = 0;
      this.stopRaf();
      this.emitCurrent(false, true);
    }
  }

  public togglePlay(): void {
    if (this.isPlaying) {
      this.pause();
    } else {
      this.play();
    }
  }

  public seekToTime(timestampMs: number): void {
    if (!this.trip) return;
    // Bypass ramp completely during manual scrubbing for instant tactile seeking
    this.cancelPauseCoast();
    this.playRampElapsedMs = PLAY_RAMP_IN_MS;
    this.currentTimeMs = clamp(
      timestampMs,
      this.trip.startTimeMs,
      this.trip.endTimeMs
    );
    this.storyProgress = this.storyMap
      ? this.storyMap.wallTimeMsToStoryProgress(this.currentTimeMs)
      : clamp(
          (this.currentTimeMs - this.trip.startTimeMs) /
            Math.max(1, this.trip.endTimeMs - this.trip.startTimeMs),
          0,
          1
        );
    this.hasSmoothed = false;
    this.emitCurrent(true, true);
  }

  public seekToProgress(progress: number): void {
    if (!this.trip) return;
    const p = clamp(progress, 0, 1);
    const target = lerp(this.trip.startTimeMs, this.trip.endTimeMs, p);
    this.seekToTime(target);
  }

  /**
   * Synchronously steps internal timeline cursor to normalized progress `0..1`
   * and returns an immutable TelemetryFrame snapshot WITHOUT emitting to React
   * HUD listeners.
   */
  public seekDeterministicProgress(progress: number): TelemetryFrame | null {
    if (!this.trip) return null;
    this.pauseCoastActive = false;
    this.pauseCoastElapsedMs = 0;
    this.playRampElapsedMs = PLAY_RAMP_IN_MS;
    if (this.isPlaying) {
      this.isPlaying = false;
      this.stopRaf();
    }
    const p = clamp(progress, 0, 1);
    this.currentTimeMs = clamp(
      lerp(this.trip.startTimeMs, this.trip.endTimeMs, p),
      this.trip.startTimeMs,
      this.trip.endTimeMs
    );
    this.hasSmoothed = false;
    const frame = this.computeFrameInPlace(true, 0);
    return frame ? { ...frame } : null;
  }

  public stepSegment(delta: -1 | 1): void {
    if (!this.trip || this.trip.segments.length === 0) return;
    const segments = this.trip.segments;
    const currentIdx = this.findSegmentIndex(this.currentTimeMs);

    if (delta === -1) {
      const seg = segments[currentIdx];
      const segDur = Math.max(1, seg.endTimeMs - seg.startTimeMs);
      const elapsedRatio = (this.currentTimeMs - seg.startTimeMs) / segDur;
      if (elapsedRatio > 0.15 || currentIdx === 0) {
        this.seekToTime(seg.startTimeMs);
      } else {
        this.seekToTime(segments[currentIdx - 1].startTimeMs);
      }
      return;
    }

    if (currentIdx + 1 < segments.length) {
      this.seekToTime(segments[currentIdx + 1].startTimeMs);
    } else {
      this.seekToTime(this.trip.endTimeMs);
    }
  }

  public setSpeedPreset(preset: SpeedPreset): void {
    this.speedPreset = preset;
    this.emitCurrent(false, true);
  }

  public setLoop(enabled: boolean): void {
    this.loop = enabled;
    this.emitCurrent(false, true);
  }

  public setSmartPacing(enabled: boolean): void {
    if (this.smartPacing === enabled) return;
    this.smartPacing = enabled;
    this.emitCurrent(false, true);
  }

  public isSmartPacing(): boolean {
    return this.smartPacing;
  }

  public setFrameRateCap(cap: FrameRateCap): void {
    this.targetFps = cap;
    this.lastRenderEmitTimeMs = null;
  }

  public getFrameRateCap(): FrameRateCap {
    return this.targetFps;
  }

  private getBaseMultiplier(): number {
    if (this.speedPreset.kind === 'MULTIPLIER') {
      return this.speedPreset.multiplier;
    }
    if (!this.trip) return 60;
    return Math.max(1, this.trip.durationMs / (this.speedPreset.seconds * 1000));
  }

  private computePacedMultiplierAt(bakedIdx: number): number {
    const extScale = this.externalSpeedScale;
    if (!this.smartPacing || !this.baked || this.baked.count === 0) {
      return this.getBaseMultiplier() * extScale;
    }

    const b = this.baked;
    const i = clamp(bakedIdx, 0, b.count - 1);
    const dwellMs = b.dwellTotalMs[i];

    if (this.speedPreset.kind === 'FIT_DURATION') {
      const targetMs = this.speedPreset.seconds * 1000;
      const dwellBudget =
        b.smartLongDwellCount > 0
          ? Math.min(targetMs * 0.35, b.smartLongDwellCount * SMART_DWELL_PLAYBACK_MS)
          : 0;
      const perDwellMs =
        b.smartLongDwellCount > 0
          ? dwellBudget / b.smartLongDwellCount
          : SMART_DWELL_PLAYBACK_MS;

      if (dwellMs > SMART_DWELL_THRESHOLD_MS) {
        return Math.max(1, dwellMs / Math.max(250, perDwellMs)) * extScale;
      }

      const activeBudget = Math.max(1000, targetMs - dwellBudget);
      const activeBase =
        b.smartTotalActiveWeightedMs > 0
          ? Math.max(1, b.smartTotalActiveWeightedMs / activeBudget)
          : this.getBaseMultiplier();
      return activeBase * b.smartPaceFactors[i] * extScale;
    }

    const base = this.speedPreset.multiplier;
    if (dwellMs > SMART_DWELL_THRESHOLD_MS) {
      return Math.max(base, dwellMs / SMART_DWELL_PLAYBACK_MS) * extScale;
    }
    return base * b.smartPaceFactors[i] * extScale;
  }

  public getEffectiveMultiplier(): number {
    if (!this.baked || this.baked.count === 0) {
      return this.getBaseMultiplier();
    }
    const idx = this.findBakedIndex(this.currentTimeMs);
    return this.computePacedMultiplierAt(idx);
  }

  public getSnapshot(): TelemetryFrame | null {
    const frame = this.computeFrameInPlace(true, 0);
    return frame ? { ...frame } : null;
  }

  public destroy(): void {
    this.pauseCoastActive = false;
    this.pauseCoastElapsedMs = 0;
    this.stopRaf();
    this.frameListeners.clear();
    this.hudListeners.clear();
    this.controlListeners.clear();
    this.trip = null;
    this.baked = null;
    this.storyMap = null;
  }

  private findBakedIndex(tMs: number): number {
    const b = this.baked;
    if (!b || b.count === 0) return 0;
    let lo = 0;
    let hi = b.count - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if (b.times[mid] <= tMs) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    return lo;
  }

  private startRaf(): void {
    if (this.rafId !== null) return;
    const tick = (nowMs: number) => {
      if ((!this.isPlaying && !this.pauseCoastActive) || !this.trip) {
        this.pauseCoastActive = false;
        this.rafId = null;
        return;
      }

      // Background visibility guard: 0% CPU/GPU drain while screen is locked or app is backgrounded
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        if (this.pauseCoastActive) {
          this.pauseCoastActive = false;
          this.rafId = null;
          return;
        }
        this.lastRafTimeMs = null;
        this.rafId = requestAnimationFrame(tick);
        return;
      }

      // Frame rate governor:
      // - 'UNLIMITED': zero throttle — renders at display native max refresh (e.g. 120Hz/144Hz)
      // - 30 / 60: skips intermediate RAF callbacks on high-refresh displays cleanly
      if (this.targetFps !== 'UNLIMITED' && this.lastRenderEmitTimeMs !== null) {
        const minIntervalMs = 1000 / this.targetFps - 1.5;
        if (nowMs - this.lastRenderEmitTimeMs < minIntervalMs) {
          this.rafId = requestAnimationFrame(tick);
          return;
        }
      }
      this.lastRenderEmitTimeMs = nowMs;

      const dtRealMs =
        this.lastRafTimeMs === null ? 16.67 : clamp(nowMs - this.lastRafTimeMs, 0, 100);
      this.lastRafTimeMs = nowMs;

      // Apply silky 180ms Play ease-in or 140ms Pause deceleration envelope
      let rampScale = 1;
      if (this.isPlaying) {
        if (this.playRampElapsedMs < PLAY_RAMP_IN_MS) {
          this.playRampElapsedMs = Math.min(
            PLAY_RAMP_IN_MS,
            this.playRampElapsedMs + dtRealMs
          );
          rampScale = computeVelocityRampScale(
            this.playRampElapsedMs,
            PLAY_RAMP_IN_MS,
            'in'
          );
        }
      } else if (this.pauseCoastActive) {
        this.pauseCoastElapsedMs += dtRealMs;
        if (this.pauseCoastElapsedMs >= PAUSE_RAMP_OUT_MS) {
          this.pauseCoastActive = false;
          this.rafId = null;
          this.emitCurrent(false, true);
          return;
        }
        rampScale =
          this.pauseCoastStartScale *
          computeVelocityRampScale(
            this.pauseCoastElapsedMs,
            PAUSE_RAMP_OUT_MS,
            'out'
          );
      }

      const dtEffectiveMs = dtRealMs * rampScale;

      const b = this.baked;
      const sm = this.storyMap;
      const driveByStory =
        this.timelineScaleMode === 'story' &&
        this.smartPacing &&
        Boolean(sm && sm.segments.length > 0 && sm.movingCount > 0);

      let reachedEnd = false;

      if (driveByStory && sm) {
        const curU = clamp(this.storyProgress, 0, 1);
        const seg = sm.getSegmentAtProgress(curU);
        let nextU = curU;

        if (this.speedPreset.kind === 'FIT_DURATION') {
          const totalTargetMs = Math.max(4_000, this.speedPreset.seconds * 1000);
          let baseDu = (dtEffectiveMs / totalTargetMs) * this.externalSpeedScale;
          // Gentle ~1.4s dwell beat on mid-day stop nodes regardless of total fit duration
          if (seg && seg.kind === 'STOP' && seg.widthU > 0) {
            const dwellBeatMs = clamp(totalTargetMs * 0.045, 1200, 1800);
            baseDu = (seg.widthU * (dtEffectiveMs / dwellBeatMs)) * this.externalSpeedScale;
          }
          nextU = curU + baseDu;
          const prevT = this.currentTimeMs;
          const nextT = sm.storyProgressToWallTimeMs(Math.min(1, nextU));
          this.lastEffectiveMultiplier = Math.max(
            1,
            Math.abs(nextT - prevT) / Math.max(1, dtRealMs)
          );
        } else {
          // MULTIPLIER preset in Story-Time mode: real paced motion on legs, 1.4s gentle beat on mid-day stops
          if (seg && seg.kind === 'STOP' && seg.widthU > 0) {
            const stopDu = (seg.widthU * (dtEffectiveMs / 1400)) * this.externalSpeedScale;
            nextU = curU + stopDu;
            const segDurMs = Math.max(1, seg.endTimeMs - seg.startTimeMs);
            this.lastEffectiveMultiplier = Math.max(1, segDurMs / 1400) * this.externalSpeedScale;
          } else {
            const curIdx = b ? this.findBakedIndex(this.currentTimeMs) : 0;
            const paceFactor = b && b.count > 0 ? b.smartPaceFactors[curIdx] : 1;
            const mult = this.speedPreset.multiplier * paceFactor * this.externalSpeedScale;
            this.lastEffectiveMultiplier = mult;
            const nextT = this.currentTimeMs + dtEffectiveMs * mult;
            nextU = sm.wallTimeMsToStoryProgress(nextT);
          }
        }

        if (nextU >= 1) {
          if (this.loop && this.isPlaying) {
            nextU = nextU % 1;
            this.hasSmoothed = false;
          } else {
            nextU = 1;
            this.isPlaying = false;
            this.pauseCoastActive = false;
            reachedEnd = true;
          }
        }

        this.storyProgress = clamp(nextU, 0, 1);
        this.currentTimeMs = clamp(
          sm.storyProgressToWallTimeMs(this.storyProgress),
          this.trip.startTimeMs,
          this.trip.endTimeMs
        );
      } else if (b && b.count > 1 && this.smartPacing) {
        // Sub-step cleanly at dwell boundaries so a compressed 1.2s pause never overshoots into active travel
        let remainingRealMs = dtEffectiveMs;
        let lastMult = this.lastEffectiveMultiplier;
        for (let step = 0; step < 3 && remainingRealMs > 0.01; step++) {
          const curIdx = this.findBakedIndex(this.currentTimeMs);
          const mult = this.computePacedMultiplierAt(curIdx);
          lastMult = mult;
          const stepAdvanceMs = remainingRealMs * mult;
          const inDwell = b.dwellTotalMs[curIdx] > SMART_DWELL_THRESHOLD_MS;

          if (inDwell && curIdx + 1 < b.count) {
            const nextBoundaryMs = b.times[curIdx + 1];
            const distToBoundary = Math.max(0, nextBoundaryMs - this.currentTimeMs);
            if (stepAdvanceMs > distToBoundary && distToBoundary > 0) {
              this.currentTimeMs = nextBoundaryMs;
              remainingRealMs -= distToBoundary / Math.max(1e-6, mult);
              continue;
            }
          }

          this.currentTimeMs += stepAdvanceMs;
          remainingRealMs = 0;
        }
        this.lastEffectiveMultiplier = lastMult;
      } else {
        const multiplier = this.getBaseMultiplier() * this.externalSpeedScale;
        this.lastEffectiveMultiplier = multiplier;
        this.currentTimeMs += dtEffectiveMs * multiplier;
      }

      if (!driveByStory) {
        if (this.currentTimeMs >= this.trip.endTimeMs) {
          if (this.loop && this.isPlaying) {
            const overflow = this.currentTimeMs - this.trip.endTimeMs;
            this.currentTimeMs =
              this.trip.startTimeMs + (overflow % Math.max(1, this.trip.durationMs));
            this.hasSmoothed = false;
          } else {
            this.currentTimeMs = this.trip.endTimeMs;
            this.isPlaying = false;
            this.pauseCoastActive = false;
            reachedEnd = true;
          }
        }
        this.storyProgress = sm
          ? sm.wallTimeMsToStoryProgress(this.currentTimeMs)
          : clamp(
              (this.currentTimeMs - this.trip.startTimeMs) /
                Math.max(1, this.trip.endTimeMs - this.trip.startTimeMs),
              0,
              1
            );
      }

      const frame = this.computeFrameInPlace(false, dtRealMs / 1000);
      if (frame) {
        const shouldEmitHud =
          reachedEnd || nowMs - this.lastHudEmitTimeMs >= HUD_THROTTLE_MS;
        if (shouldEmitHud) {
          this.lastHudEmitTimeMs = nowMs;
        }
        this.emitAll(frame, shouldEmitHud);
      }

      if (this.isPlaying || this.pauseCoastActive) {
        this.rafId = requestAnimationFrame(tick);
      } else {
        this.rafId = null;
      }
    };

    this.rafId = requestAnimationFrame(tick);
  }

  private stopRaf(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.lastRafTimeMs = null;
    this.lastRenderEmitTimeMs = null;
  }

  private emitCurrent(snapSmoothing: boolean, emitHud: boolean): void {
    const frame = this.computeFrameInPlace(snapSmoothing, 0);
    if (frame) {
      this.emitAll(frame, emitHud);
    }
  }

  private emitAll(frame: TelemetryFrame, emitHud: boolean): void {
    // Zero-allocation hot path for 120Hz WebGL & camera listeners
    for (const listener of this.frameListeners) {
      listener(frame);
    }
    // 20Hz zero-allocation control-rate tick (Spatial Foley DSP graph)
    if (emitHud && this.controlListeners.size > 0) {
      for (const listener of this.controlListeners) {
        listener(frame);
      }
    }
    // 20Hz throttled shallow copy so React HUD & PlaybackDock re-render cleanly
    if (emitHud && this.hudListeners.size > 0) {
      const hudSnapshot: TelemetryFrame = { ...frame };
      for (const listener of this.hudListeners) {
        listener(hudSnapshot);
      }
    }
  }

  private findSegmentIndex(timeMs: number): number {
    if (!this.trip || this.trip.segments.length === 0) return -1;
    const segments = this.trip.segments;
    for (let i = 0; i < segments.length; i++) {
      if (timeMs >= segments[i].startTimeMs && timeMs <= segments[i].endTimeMs) {
        return i;
      }
    }
    for (let i = segments.length - 1; i >= 0; i--) {
      if (timeMs >= segments[i].startTimeMs) {
        return i;
      }
    }
    return 0;
  }

  private updateActiveVisitInPlace(timeMs: number): void {
    const f = this.frameState;
    if (!this.trip || this.trip.visits.length === 0) {
      f.activeVisit = null;
      f.activeVisitProgress = 0;
      return;
    }
    const visits = this.trip.visits;
    for (let i = 0; i < visits.length; i++) {
      const visit = visits[i];
      if (timeMs >= visit.startTimeMs && timeMs <= visit.endTimeMs) {
        const dur = Math.max(1, visit.endTimeMs - visit.startTimeMs);
        f.activeVisit = visit;
        f.activeVisitProgress = clamp((timeMs - visit.startTimeMs) / dur, 0, 1);
        return;
      }
    }
    f.activeVisit = null;
    f.activeVisitProgress = 0;
  }

  private computeFrameInPlace(
    snapSmoothing: boolean,
    dtRealSec: number
  ): TelemetryFrame | null {
    if (!this.trip || !this.baked || this.baked.count === 0) return null;

    const b = this.baked;
    const totalDuration = Math.max(1, this.trip.endTimeMs - this.trip.startTimeMs);
    const tMs = clamp(this.currentTimeMs, this.trip.startTimeMs, this.trip.endTimeMs);
    const progress = clamp((tMs - this.trip.startTimeMs) / totalDuration, 0, 1);

    const i0 = this.findBakedIndex(tMs);
    const i1 = i0 + 1 < b.count ? i0 + 1 : i0;
    const spanMs = b.times[i1] - b.times[i0];
    const localT = spanMs > 0 ? clamp((tMs - b.times[i0]) / spanMs, 0, 1) : 0;

    const lat = lerp(b.lats[i0], b.lats[i1], localT);
    const lng = lerp(b.lngs[i0], b.lngs[i1], localT);
    const cumulativeDistanceM = lerp(b.cumDistM[i0], b.cumDistM[i1], localT);
    const lineProgress = clamp(
      lerp(b.lineProgress[i0], b.lineProgress[i1], localT),
      0,
      1
    );

    const activeSegmentIndex = this.findSegmentIndex(tMs);
    const activeSegment: TripSegment | null =
      activeSegmentIndex >= 0 ? this.trip.segments[activeSegmentIndex] : null;
    this.updateActiveVisitInPlace(tMs);

    const mode: TransportMode = this.frameState.activeVisit
      ? 'STILL'
      : activeSegment?.mode ?? MODE_LIST[b.modeIndices[i0]];

    const activitySubtype: ActivitySubtype =
      mode !== 'STILL'
        ? activeSegment?.subtype ?? defaultSubtypeForMode(mode)
        : 'STILL';
    const isSubway =
      !this.frameState.activeVisit && activitySubtype === 'SUBWAY';

    const rawBearing =
      mode === 'STILL'
        ? b.bearings[i0]
        : lerpAngle(b.bearings[i0], b.bearings[i1], localT);
    const rawSpeedKmh =
      mode === 'STILL' ? 0 : lerp(b.speeds[i0], b.speeds[i1], localT);
    const isBearingLocked = shouldLockCameraBearing(
      rawSpeedKmh,
      mode,
      Boolean(this.frameState.activeVisit)
    );
    const rawCameraBearing =
      mode === 'STILL'
        ? b.smoothedBearings[i0]
        : lerpAngle(b.smoothedBearings[i0], b.smoothedBearings[i1], localT);
    const rawSignedCurvatureDeg =
      mode === 'STILL'
        ? 0
        : lerp(b.signedCurvatures[i0], b.signedCurvatures[i1], localT);
    const rawUnsignedCurvatureDeg = Math.abs(rawSignedCurvatureDeg);

    // O(1) check if approaching a scheduled VISIT stop within ~14s of timeline time
    let approachingStop = false;
    if (
      activeSegment &&
      activeSegment.kind === 'ACTIVITY' &&
      activeSegmentIndex + 1 < this.trip.segments.length
    ) {
      const nextSeg = this.trip.segments[activeSegmentIndex + 1];
      if (nextSeg.kind === 'VISIT' && nextSeg.startTimeMs - tMs <= 14_000) {
        approachingStop = true;
      }
    }

    // Zero-allocation ground elevation & 3D parabolic flight arc altitude lookup
    const groundElevationM = lerp(b.elevations[i0], b.elevations[i1], localT);
    let flightArcIndex = -1;
    let isFlightArc = false;
    let flightArcProgress = 0;
    let flightAltitudeAglM = 0;
    let rawClimbRateMs = 0;

    const arcs = b.flightArcs;
    for (let k = 0; k < arcs.length; k++) {
      const arc = arcs[k];
      if (tMs >= arc.startTimeMs && tMs <= arc.endTimeMs) {
        flightArcIndex = k;
        isFlightArc = true;
        const arcSpan = Math.max(1, arc.endTimeMs - arc.startTimeMs);
        flightArcProgress = clamp((tMs - arc.startTimeMs) / arcSpan, 0, 1);
        flightAltitudeAglM = computeParabolicAltitudeM(
          flightArcProgress,
          arc.peakAltitudeM
        );
        rawClimbRateMs = computeParabolicClimbRateMs(
          flightArcProgress,
          arc.peakAltitudeM,
          arcSpan
        );
        break;
      }
    }

    if (!isFlightArc && mode !== 'STILL' && spanMs > 0) {
      const dElevM = b.elevations[i1] - b.elevations[i0];
      rawClimbRateMs = clamp(dElevM / (spanMs / 1000), -18, 18);
    }

    const altitudeM = groundElevationM + flightAltitudeAglM;
    const prevBearingForG = this.smoothedBearing;
    const rawUTurnSeverity = isFlightArc
      ? 0
      : scanAheadForSharpTurnSeverity(b, i0, UTURN_LOOKAHEAD_METERS, UTURN_HEADING_CHANGE_DEG);

    const effectiveMultiplier = this.computePacedMultiplierAt(i0);
    this.lastEffectiveMultiplier = effectiveMultiplier;

    const resolvedMode: TransportMode = isFlightArc ? 'FLYING' : mode;
    const resolvedSubtype: ActivitySubtype = isFlightArc
      ? 'FLYING'
      : activitySubtype;

    // Instantaneous longitudinal acceleration dv/dt (m/s²) inside 120Hz frame loop
    let rawAccelMps2 = 0;
    if (!snapSmoothing && this.hasSmoothed && dtRealSec > 0) {
      const simDtSec = Math.max(
        0.05,
        Math.abs(tMs - this.prevSampleTimeMs) / 1000
      );
      const dvMps = (rawSpeedKmh - this.prevRawSpeedKmh) / 3.6;
      // Combine simulated dv/dt and pre-baked forward vertex velocity gradient for responsive braking
      let lookaheadDvDt = 0;
      if (i1 > i0 && spanMs > 0) {
        lookaheadDvDt = ((b.speeds[i1] - b.speeds[i0]) / 3.6) / Math.max(0.25, spanMs / 1000);
      }
      rawAccelMps2 = clamp(
        (dvMps / simDtSec) * 0.65 + lookaheadDvDt * 0.35,
        -6.0,
        6.0
      );
    }
    this.prevRawSpeedKmh = rawSpeedKmh;
    this.prevSampleTimeMs = tMs;

    const rawCraftRollDeg = computeCraftRollFromCurvature(
      rawSignedCurvatureDeg,
      rawSpeedKmh,
      resolvedMode,
      resolvedSubtype
    );
    const rawBrakeIntensity = computeDecelerationBrakeFlare(
      rawAccelMps2,
      rawUnsignedCurvatureDeg,
      rawSpeedKmh,
      approachingStop
    );
    const rawCinemaCurveLeadDeg = computeCinemaCurveLeadDeg(
      rawSignedCurvatureDeg,
      rawSpeedKmh,
      isFlightArc ? 0 : this.smoothedUTurnProximity
    );

    if (snapSmoothing || !this.hasSmoothed || dtRealSec <= 0) {
      this.smoothedBearing = rawBearing;
      this.smoothedCameraBearing = rawCameraBearing;
      this.smoothedSpeedKmh = rawSpeedKmh;
      this.smoothedClimbRateMs = rawClimbRateMs;
      this.smoothedLateralG = 0;
      this.smoothedUTurnProximity = rawUTurnSeverity;
      this.smoothedCraftRollDeg = rawCraftRollDeg;
      this.smoothedAccelMps2 = 0;
      this.smoothedBrakeIntensity = rawBrakeIntensity;
      this.smoothedCinemaCurveLeadDeg = rawCinemaCurveLeadDeg;
      this.hasSmoothed = true;
    } else {
      // Fast-attack / gentle-release envelope for smooth 180° U-turn camera choreography
      const uTurnRate = rawUTurnSeverity > this.smoothedUTurnProximity ? 5.5 : 1.6;
      this.smoothedUTurnProximity = lerp(
        this.smoothedUTurnProximity,
        rawUTurnSeverity,
        1 - Math.exp(-dtRealSec * uTurnRate)
      );
      // Shortest-angle wraparound [-180°, +180°] with strict 150°/sec real-time turn-rate clamp
      if (mode !== 'STILL') {
        const diff = shortestAngleDiffDeg(this.smoothedBearing, rawBearing);
        const alphaBearing = 1 - Math.exp(-dtRealSec * 10);
        const maxTurnDeg = MAX_ANGULAR_VELOCITY_DEG_PER_SEC * dtRealSec;
        const stepDeg = clamp(diff * alphaBearing, -maxTurnDeg, maxTurnDeg);
        this.smoothedBearing = (this.smoothedBearing + stepDeg + 360) % 360;
      }
      // 140m lookahead tangent camera bearing: strictly locked (zero spin) when speed < 1.5 m/s or stationary
      if (!isBearingLocked) {
        const camDiff = shortestAngleDiffDeg(
          this.smoothedCameraBearing,
          rawCameraBearing
        );
        const alphaCam = 1 - Math.exp(-dtRealSec * 7.5);
        const maxCamTurnDeg = MAX_ANGULAR_VELOCITY_DEG_PER_SEC * dtRealSec;
        const camStepDeg = clamp(camDiff * alphaCam, -maxCamTurnDeg, maxCamTurnDeg);
        this.smoothedCameraBearing =
          (this.smoothedCameraBearing + camStepDeg + 360) % 360;
      }
      const alphaSpeed = 1 - Math.exp(-dtRealSec * 7);
      this.smoothedSpeedKmh = lerp(
        this.smoothedSpeedKmh,
        rawSpeedKmh,
        alphaSpeed
      );
      this.smoothedClimbRateMs = lerp(
        this.smoothedClimbRateMs,
        rawClimbRateMs,
        1 - Math.exp(-dtRealSec * 6)
      );

      // Smooth physical craft roll (±18°), dv/dt acceleration, brake flares, and Cinema Chase micro-dynamics
      this.smoothedCraftRollDeg = lerp(
        this.smoothedCraftRollDeg,
        rawCraftRollDeg,
        1 - Math.exp(-dtRealSec * 11)
      );
      this.smoothedAccelMps2 = lerp(
        this.smoothedAccelMps2,
        rawAccelMps2,
        1 - Math.exp(-dtRealSec * 8)
      );
      const brakeRate = rawBrakeIntensity > this.smoothedBrakeIntensity ? 14 : 6;
      this.smoothedBrakeIntensity = lerp(
        this.smoothedBrakeIntensity,
        rawBrakeIntensity,
        1 - Math.exp(-dtRealSec * brakeRate)
      );
      this.smoothedCinemaCurveLeadDeg = lerp(
        this.smoothedCinemaCurveLeadDeg,
        rawCinemaCurveLeadDeg,
        1 - Math.exp(-dtRealSec * 5.2)
      );

      // Centripetal lateral cornering G: a_c = v * omega / g (using curvature + live turn rate)
      let rawLateralG = 0;
      if (mode !== 'STILL' && this.smoothedSpeedKmh > 2) {
        const speedMs = this.smoothedSpeedKmh / 3.6;
        const deltaHeadingDeg = Math.abs(
          shortestAngleDiffDeg(prevBearingForG, this.smoothedBearing)
        );
        const simDtSec = Math.max(
          0.016,
          dtRealSec * Math.max(1, this.lastEffectiveMultiplier)
        );
        const omegaFromMotion = (deltaHeadingDeg * Math.PI) / 180 / simDtSec;
        const curvDeg = b.curvatures[i0];
        const omegaFromCurvature =
          curvDeg > 3
            ? ((curvDeg * Math.PI) / 180) * (speedMs / Math.max(12, b.arcStepM * 2.4))
            : 0;
        const omegaRadSec = Math.max(omegaFromMotion, omegaFromCurvature);
        rawLateralG = clamp((speedMs * omegaRadSec) / 9.80665, 0, 2.2);
      }
      this.smoothedLateralG = lerp(
        this.smoothedLateralG,
        rawLateralG,
        1 - Math.exp(-dtRealSec * 8)
      );
    }

    // Mutate pre-allocated frameState in-place (zero per-frame heap allocations)
    const f = this.frameState;
    f.tripId = this.trip.id;
    f.isPlaying = this.isPlaying;
    f.loop = this.loop;
    f.currentTimeMs = tMs;
    f.startTimeMs = this.trip.startTimeMs;
    f.endTimeMs = this.trip.endTimeMs;
    f.progress = progress;
    f.storyProgress = this.storyMap
      ? this.storyMap.wallTimeMsToStoryProgress(tMs)
      : progress;
    f.timelineScaleMode = this.timelineScaleMode;
    f.lineProgress = lineProgress;
    f.bakedIndex = i0;
    f.lat = lat;
    f.lng = lng;
    f.bearing = this.smoothedBearing;
    f.cameraBearing = this.smoothedCameraBearing;
    f.isBearingLocked = isBearingLocked;
    f.speedKmh = mode === 'STILL' ? 0 : this.smoothedSpeedKmh;
    f.mode = resolvedMode;
    f.cumulativeDistanceM = cumulativeDistanceM;
    f.totalDistanceM = this.trip.distanceM;
    f.activeSegmentIndex = activeSegmentIndex;
    f.activeSegment = activeSegment;
    f.traveledWaypointIndex = b.sourceWpIndices[i0];
    f.speedPreset = this.speedPreset;
    f.effectiveMultiplier = effectiveMultiplier;
    f.smartPacing = this.smartPacing;
    f.altitudeM = altitudeM;
    f.groundElevationM = groundElevationM;
    f.flightAltitudeAglM = flightAltitudeAglM;
    f.climbRateMs = mode === 'STILL' && !isFlightArc ? 0 : this.smoothedClimbRateMs;
    f.lateralG = mode === 'STILL' ? 0 : this.smoothedLateralG;
    f.isFlightArc = isFlightArc;
    f.flightArcProgress = flightArcProgress;
    f.flightArcIndex = flightArcIndex;
    f.uTurnProximity = isFlightArc ? 0 : this.smoothedUTurnProximity;
    f.activitySubtype = resolvedSubtype;
    f.signedCurvatureDeg = rawSignedCurvatureDeg;
    f.craftRollDeg = mode === 'STILL' ? 0 : this.smoothedCraftRollDeg;
    f.accelMps2 = mode === 'STILL' ? 0 : this.smoothedAccelMps2;
    f.brakeIntensity = isFlightArc ? 0 : this.smoothedBrakeIntensity;
    f.isSubway = isSubway;
    f.cinemaAccelLagM = 0;
    f.cinemaCurveLeadDeg = mode === 'STILL' || isFlightArc ? 0 : this.smoothedCinemaCurveLeadDeg;

    // Zero-allocation O(1) Chrono-Ghost pace duel evaluation
    const ghostTable = this.activeGhostTable;
    if (ghostTable && b.count >= 2) {
      const activeElapsedMs = Math.max(0, tMs - ghostTable.targetStartTimeMs);
      const pGhost = queryGhostProgressAtElapsedMs(ghostTable, activeElapsedMs);
      const deltaSeconds = computeGhostSplitDeltaSeconds(
        activeElapsedMs,
        ghostTable,
        lineProgress
      );

      // Binary search baked lineProgress for exact ghost geographic coordinates (zero alloc)
      let gLo = 0;
      let gHi = b.count - 1;
      while (gLo < gHi) {
        const gMid = (gLo + gHi + 1) >>> 1;
        if (b.lineProgress[gMid] <= pGhost) {
          gLo = gMid;
        } else {
          gHi = gMid - 1;
        }
      }
      const gIdx0 = gLo;
      const gIdx1 = gIdx0 + 1 < b.count ? gIdx0 + 1 : gIdx0;
      const gSpan = b.lineProgress[gIdx1] - b.lineProgress[gIdx0];
      const gAlpha = gSpan > 1e-7 ? clamp((pGhost - b.lineProgress[gIdx0]) / gSpan, 0, 1) : 0;

      if (
        !snapSmoothing &&
        this.lastGhostDeltaSeconds !== null &&
        this.lastGhostDeltaSeconds > 0 &&
        deltaSeconds <= 0
      ) {
        this.ghostOvertakeSeq += 1;
      }
      this.lastGhostDeltaSeconds = deltaSeconds;

      f.ghostActive = true;
      f.ghostProgress = pGhost;
      f.ghostLat = lerp(b.lats[gIdx0], b.lats[gIdx1], gAlpha);
      f.ghostLng = lerp(b.lngs[gIdx0], b.lngs[gIdx1], gAlpha);
      f.ghostBearing = lerpAngle(b.bearings[gIdx0], b.bearings[gIdx1], gAlpha);
      f.ghostMode = queryGhostModeAtProgress(ghostTable, pGhost);
      f.ghostDeltaSeconds = deltaSeconds;
      f.ghostOvertakeSeq = this.ghostOvertakeSeq;
    } else {
      f.ghostActive = false;
      f.ghostProgress = 0;
      f.ghostLat = lat;
      f.ghostLng = lng;
      f.ghostBearing = this.smoothedBearing;
      f.ghostMode = 'STILL';
      f.ghostDeltaSeconds = 0;
      f.ghostOvertakeSeq = this.ghostOvertakeSeq;
    }

    return f;
  }
}
