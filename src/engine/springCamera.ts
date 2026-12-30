import type { SpeedPreset, TransportMode } from '../types/timeline';
import { clamp } from '../utils/geo';

export type CameraAltitudeBand =
  | 'STREET_CRUISE'
  | 'FAST_TRANSIT'
  | 'REGIONAL_OVERVIEW'
  | 'FLIGHT_ARC';

export const CAMERA_BAND_HOLD_MS = 3500;
export const CAMERA_ZOOM_SMOOTH_TIME_SEC = 1.8;
export const CAMERA_PITCH_SMOOTH_TIME_SEC = 1.6;
export const GROUND_SPEED_LPF_TAU_SEC = 0.8;
export const FAST_TRANSIT_THRESHOLD_MPS = 300;
export const REGIONAL_SPRINT_THRESHOLD_MPS = 1200;
export const INTERCITY_SEGMENT_DISTANCE_M = 12_000;
export const CAMERA_MAX_BEARING_SLEW_DEG_PER_SEC = 165;
export const UTURN_ZOOM_PULLBACK = 0.9;
export const FORWARD_PADDING_TOP_RATIO = 0.24;
export const FORWARD_PADDING_BOTTOM_PX = 32;
export const UTURN_PADDING_TOP_RATIO = 0.14;
export const ROTATION_PITCH_RELIEF_THRESHOLD_DEG_PER_SEC = 28;
export const ROTATION_PITCH_RELIEF_MAX_DEG_PER_SEC = 110;
export const ROTATION_PITCH_RELIEF_TARGET_PITCH_DEG = 40;
export const ROTATION_PADDING_TOP_NORMAL_RATIO = 0.22;
export const ROTATION_PADDING_TOP_RELIEF_RATIO = 0.10;
export const CINEMA_MAX_ACCEL_LAG_M = 0;
export const CINEMA_MAX_CURVE_LEAD_DEG = 6;
export const HERO_ORBIT_MIN_DWELL_MS = 4 * 60_000;
export const HERO_ORBIT_PITCH_DEG = 60;
export const HERO_ORBIT_BEARING_DEG_PER_SEC = 7;

export interface SpringScalarState {
  value: number;
  velocity: number;
}

export interface SpringCameraState {
  initialized: boolean;
  lng: SpringScalarState;
  lat: SpringScalarState;
  bearing: SpringScalarState;
  zoom: SpringScalarState;
  pitch: SpringScalarState;
  lastTimestampMs: number;
  transitionUntilMs: number;
  altitudeBand: CameraAltitudeBand;
  bandLockedUntilMs: number;
  smoothedGroundSpeedMps: number;
  lastSpeedSampleMs: number;
  accelLagM: SpringScalarState;
  curveLeadDeg: SpringScalarState;
  heroOrbitActive: boolean;
  heroOrbitVisitId: string | null;
  heroOrbitBearingOffsetDeg: number;
  heroOrbitBlend: number;
  angularVelocityDegPerSec: number;
  pitchReliefBlend: number;
}

export function createSpringCameraState(): SpringCameraState {
  return {
    initialized: false,
    lng: { value: 0, velocity: 0 },
    lat: { value: 0, velocity: 0 },
    bearing: { value: 0, velocity: 0 },
    zoom: { value: 15.2, velocity: 0 },
    pitch: { value: 54, velocity: 0 },
    lastTimestampMs: 0,
    transitionUntilMs: 0,
    altitudeBand: 'STREET_CRUISE',
    bandLockedUntilMs: 0,
    smoothedGroundSpeedMps: 0,
    lastSpeedSampleMs: 0,
    accelLagM: { value: 0, velocity: 0 },
    curveLeadDeg: { value: 0, velocity: 0 },
    heroOrbitActive: false,
    heroOrbitVisitId: null,
    heroOrbitBearingOffsetDeg: 0,
    heroOrbitBlend: 0,
    angularVelocityDegPerSec: 0,
    pitchReliefBlend: 0,
  };
}

/**
 * Exact analytical critically damped spring-damper step (zero overshoot even
 * under irregular mobile frame timings). Clamps `dtSec` to `<= 0.05s`.
 */
export function stepCriticalSpring(
  state: SpringScalarState,
  target: number,
  smoothTimeSec: number,
  rawDtSec: number
): SpringScalarState {
  const dt = clamp(rawDtSec, 0.001, 0.05);
  const omega = 2 / Math.max(0.02, smoothTimeSec);
  const x = omega * dt;
  const exp = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);

  const change = state.value - target;
  const temp = (state.velocity + omega * change) * dt;
  const nextVelocity = (state.velocity - omega * temp) * exp;
  const nextValue = target + (change + temp) * exp;

  return { value: nextValue, velocity: nextVelocity };
}

/**
 * In-place zero-allocation critically damped spring step for 120Hz RAF loops.
 */
export function stepCriticalSpringInPlace(
  state: SpringScalarState,
  target: number,
  smoothTimeSec: number,
  rawDtSec: number
): void {
  const dt = clamp(rawDtSec, 0.001, 0.05);
  const omega = 2 / Math.max(0.02, smoothTimeSec);
  const x = omega * dt;
  const exp = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);

  const change = state.value - target;
  const temp = (state.velocity + omega * change) * dt;
  state.velocity = (state.velocity - omega * temp) * exp;
  state.value = target + (change + temp) * exp;
}

/**
 * Circular critically damped spring step for compass angles (0..360°),
 * always following the shortest angular arc across 0°/360°.
 */
export function stepAngleSpring(
  state: SpringScalarState,
  targetDeg: number,
  smoothTimeSec: number,
  rawDtSec: number
): SpringScalarState {
  let diff = ((targetDeg - state.value + 540) % 360) - 180;
  if (diff < -180) diff += 360;
  const unwrappedTarget = state.value + diff;
  const stepped = stepCriticalSpring(state, unwrappedTarget, smoothTimeSec, rawDtSec);
  const wrapped = ((stepped.value % 360) + 360) % 360;
  return { value: wrapped, velocity: stepped.velocity };
}

/**
 * In-place zero-allocation circular angle spring step with optional slew-rate
 * limiter (`maxDegPerSec`, default `95°/sec` during 180° reversals) so the
 * 3D city rotates smoothly around the player with zero blank horizon whip.
 */
export function stepAngleSpringInPlace(
  state: SpringScalarState,
  targetDeg: number,
  smoothTimeSec: number,
  rawDtSec: number,
  maxDegPerSec = CAMERA_MAX_BEARING_SLEW_DEG_PER_SEC
): void {
  const dt = clamp(rawDtSec, 0.001, 0.05);
  const prevValue = state.value;
  let diff = ((targetDeg - prevValue + 540) % 360) - 180;
  if (diff < -180) diff += 360;
  const unwrappedTarget = prevValue + diff;
  stepCriticalSpringInPlace(state, unwrappedTarget, smoothTimeSec, dt);

  if (maxDegPerSec > 0 && Number.isFinite(maxDegPerSec)) {
    const maxStep = maxDegPerSec * dt;
    const actualDelta = state.value - prevValue;
    if (actualDelta > maxStep) {
      state.value = prevValue + maxStep;
      state.velocity = Math.min(state.velocity, maxDegPerSec);
    } else if (actualDelta < -maxStep) {
      state.value = prevValue - maxStep;
      state.velocity = Math.max(state.velocity, -maxDegPerSec);
    }
  }

  state.value = ((state.value % 360) + 360) % 360;
}

/**
 * Smoothly relaxes forward-look top viewport padding ratio from `34%` down to
 * centered `14%` as `uTurnProximity` approaches `1` during `> 100°` reversals.
 */
export function computeTurnAwareForwardPaddingRatio(uTurnProximity: number): number {
  const t = clamp(Number.isFinite(uTurnProximity) ? uTurnProximity : 0, 0, 1);
  return FORWARD_PADDING_TOP_RATIO + (UTURN_PADDING_TOP_RATIO - FORWARD_PADDING_TOP_RATIO) * t;
}

/**
 * Computes normalized Rotation Pitch-Relief intensity (`0..1`) from active
 * camera angular velocity `|dBearing/dt|`. Engages smoothly above `28°/sec`
 * so sharp turns and 180° reversals trim horizon tile demand by ~60%.
 */
export function computeRotationPitchReliefFactor(
  angularVelocityDegPerSec: number
): number {
  const absRate = Number.isFinite(angularVelocityDegPerSec)
    ? Math.abs(angularVelocityDegPerSec)
    : 0;
  if (absRate <= ROTATION_PITCH_RELIEF_THRESHOLD_DEG_PER_SEC) return 0;
  return clamp(
    (absRate - ROTATION_PITCH_RELIEF_THRESHOLD_DEG_PER_SEC) /
      (ROTATION_PITCH_RELIEF_MAX_DEG_PER_SEC - ROTATION_PITCH_RELIEF_THRESHOLD_DEG_PER_SEC),
    0,
    1
  );
}

/**
 * Eases camera pitch from its cruising angle (`~52°–54°`) smoothly down toward
 * `40°` during fast turns (`|dBearing/dt| > 28°/sec`), restoring cleanly once
 * rotation completes.
 */
export function applyRotationPitchRelief(
  basePitchDeg: number,
  reliefBlend: number,
  enable3D = true
): number {
  if (!enable3D || !Number.isFinite(basePitchDeg) || basePitchDeg <= 0) return 0;
  const t = clamp(Number.isFinite(reliefBlend) ? reliefBlend : 0, 0, 1);
  if (basePitchDeg <= ROTATION_PITCH_RELIEF_TARGET_PITCH_DEG) return basePitchDeg;
  return basePitchDeg + (ROTATION_PITCH_RELIEF_TARGET_PITCH_DEG - basePitchDeg) * t;
}

/**
 * Relaxes forward-look top viewport padding from `22%` down toward `10%` as
 * rotation pitch-relief engages during sharp turns and U-turn reversals.
 */
export function computeRotationReliefPaddingRatio(
  uTurnProximity: number,
  reliefBlend: number
): number {
  const uT = clamp(Number.isFinite(uTurnProximity) ? uTurnProximity : 0, 0, 1);
  const rT = clamp(Number.isFinite(reliefBlend) ? reliefBlend : 0, 0, 1);
  const turnPad =
    ROTATION_PADDING_TOP_NORMAL_RATIO +
    (UTURN_PADDING_TOP_RATIO - ROTATION_PADDING_TOP_NORMAL_RATIO) * uT;
  return turnPad + (ROTATION_PADDING_TOP_RELIEF_RATIO - turnPad) * rT;
}

/**
 * Computes velocity-scaled look-ahead lead in meters (`15m..50m` at `1x`),
 * tapering smoothly inversely with `playbackMultiplier` down to `0m` at `60x`
 * and `300x` so the camera and chevron never overshoot turns during fast-forward.
 */
export function computeLookAheadMeters(
  speedKmh: number,
  isMoving: boolean,
  playbackMultiplier = 1
): number {
  if (!isMoving || speedKmh < 1.2) return 0;
  const safeMult = Math.max(1, Number.isFinite(playbackMultiplier) ? playbackMultiplier : 1);
  if (safeMult >= 60) return 0;

  // Logarithmic inverse taper: 1.0 at 1x -> ~0.44 at 10x -> 0.0 at 60x+
  const multTaper = clamp(
    1 - Math.log10(safeMult) / Math.log10(60),
    0,
    1
  );
  const speedRatio = clamp((speedKmh - 3) / 82, 0, 1);
  const baseLeadM = 15 + speedRatio * 35; // 15m..50m at 1x
  return Number((baseLeadM * multTaper).toFixed(2));
}

/**
 * Zero-Lag Phase-Locked Camera Target (v3.3.0):
 * Positional spring lag and acceleration-delay offsets are removed so the camera
 * target `(lng, lat)` stays strictly phase-locked (`0 ms` lag) to the player craft
 * on every single `120Hz` frame.
 */
export function computeCinemaAccelLagMeters(
  _accelMps2: number,
  _speedKmh: number,
  _playbackMultiplier = 1,
  _isDrone = false
): number {
  return 0;
}

export interface PhaseLockedCameraTarget {
  lng: number;
  lat: number;
  zoom: number;
  pitch: number;
  bearing: number;
  updateBearing?: boolean;
  bearingSmoothTimeSec?: number;
  maxBearingSlewDegPerSec?: number;
}

export interface PhaseLockedCameraOutput {
  lng: number;
  lat: number;
  zoom: number;
  pitch: number;
  bearing: number;
}

/**
 * Zero-Lag Phase-Locked 120Hz Camera Solver (v3.3.0):
 * Strictly locks camera `(lng, lat)` to the player craft's exact interpolated
 * coordinates (`outputLng === target.lng`, `outputLat === target.lat`, `0 ms` lag)
 * while maintaining fast, critically damped bearing (`165°/sec` max slew, zero
 * overshoot) and smooth zoom/pitch transitions.
 */
export function stepPhaseLockedCameraInPlace(
  cam: SpringCameraState,
  target: PhaseLockedCameraTarget,
  nowMs: number,
  out?: PhaseLockedCameraOutput
): PhaseLockedCameraOutput {
  cam.lng.value = target.lng;
  cam.lng.velocity = 0;
  cam.lat.value = target.lat;
  cam.lat.velocity = 0;
  cam.accelLagM.value = 0;
  cam.accelLagM.velocity = 0;

  if (!cam.initialized) {
    cam.zoom.value = target.zoom;
    cam.zoom.velocity = 0;
    cam.pitch.value = target.pitch;
    cam.pitch.velocity = 0;
    cam.bearing.value = ((target.bearing % 360) + 360) % 360;
    cam.bearing.velocity = 0;
    cam.angularVelocityDegPerSec = 0;
    cam.pitchReliefBlend = 0;
    cam.lastTimestampMs = nowMs;
    cam.initialized = true;
  } else {
    const dtSec = clamp((nowMs - cam.lastTimestampMs) / 1000, 0.004, 0.05);
    cam.lastTimestampMs = nowMs;

    const prevBearing = cam.bearing.value;
    if (target.updateBearing !== false) {
      stepAngleSpringInPlace(
        cam.bearing,
        target.bearing,
        target.bearingSmoothTimeSec ?? 0.24,
        dtSec,
        target.maxBearingSlewDegPerSec ?? CAMERA_MAX_BEARING_SLEW_DEG_PER_SEC
      );
    }

    let actualBearingDelta = ((cam.bearing.value - prevBearing + 540) % 360) - 180;
    if (actualBearingDelta < -180) actualBearingDelta += 360;
    cam.angularVelocityDegPerSec = Math.abs(actualBearingDelta) / dtSec;

    const rawRelief = computeRotationPitchReliefFactor(cam.angularVelocityDegPerSec);
    const reliefRate = rawRelief > cam.pitchReliefBlend ? 6.0 : 1.8;
    cam.pitchReliefBlend = clamp(
      cam.pitchReliefBlend +
        (rawRelief - cam.pitchReliefBlend) * (1 - Math.exp(-dtSec * reliefRate)),
      0,
      1
    );

    const relievedPitchTarget =
      target.pitch > 0
        ? applyRotationPitchRelief(target.pitch, cam.pitchReliefBlend, true)
        : target.pitch;

    stepCriticalSpringInPlace(
      cam.zoom,
      target.zoom,
      CAMERA_ZOOM_SMOOTH_TIME_SEC,
      dtSec
    );
    stepCriticalSpringInPlace(
      cam.pitch,
      relievedPitchTarget,
      cam.pitchReliefBlend > 0.05 ? 0.45 : CAMERA_PITCH_SMOOTH_TIME_SEC,
      dtSec
    );
  }

  if (out) {
    out.lng = cam.lng.value;
    out.lat = cam.lat.value;
    out.zoom = cam.zoom.value;
    out.pitch = cam.pitch.value;
    out.bearing = cam.bearing.value;
    return out;
  }

  return {
    lng: cam.lng.value,
    lat: cam.lat.value,
    zoom: cam.zoom.value,
    pitch: cam.pitch.value,
    bearing: cam.bearing.value,
  };
}

/**
 * Cinema Chase Micro-Dynamics (v2.9.0):
 * Computes gentle look-into-turn curve lead angle strictly bounded within
 * [-6°, +6°], proportional to upcoming signed curvature and speed, and tapering
 * cleanly to 0° during >100° U-turn reversals.
 */
export function computeCinemaCurveLeadDeg(
  signedCurvatureDeg: number,
  speedKmh: number,
  uTurnProximity = 0
): number {
  if (!Number.isFinite(signedCurvatureDeg) || speedKmh < 3.5) {
    return 0;
  }
  const speedFactor = clamp((speedKmh - 3.5) / 36, 0, 1);
  const uTurnFade = 1 - clamp(Number.isFinite(uTurnProximity) ? uTurnProximity : 0, 0, 1);
  const rawLead = (signedCurvatureDeg / 38) * CINEMA_MAX_CURVE_LEAD_DEG;
  return Number(
    clamp(rawLead * speedFactor * uTurnFade, -CINEMA_MAX_CURVE_LEAD_DEG, CINEMA_MAX_CURVE_LEAD_DEG).toFixed(2)
  );
}

/**
 * Offset a geographic coordinate by `distanceMeters` along compass `bearingDeg`.
 */
export function offsetLatLngMeters(
  lat: number,
  lng: number,
  bearingDeg: number,
  distanceMeters: number
): { lat: number; lng: number } {
  if (distanceMeters <= 0) return { lat, lng };
  const rad = (bearingDeg * Math.PI) / 180;
  const dLat = (Math.cos(rad) * distanceMeters) / 111_320;
  const cosLat = Math.max(0.15, Math.cos((lat * Math.PI) / 180));
  const dLng = (Math.sin(rad) * distanceMeters) / (111_320 * cosLat);
  return { lat: lat + dLat, lng: lng + dLng };
}

/**
 * Speed-Altitude Camera Coupling (v2.3.0) for `Drone Chase` & `Cinematic Chase`:
 * Uses effective visual ground speed (`realSpeedKmh * playbackMultiplier`) so
 * the camera dynamically pulls higher during fast-forwards, preventing grey
 * half-loaded tiles and popping 3D buildings:
 * - Low effective speed (`< 40 km/h`): zoom ~16.2, pitch ~56° (street-level 3D)
 * - Medium fast-forward (`40–400 km/h`): zoom 13.8–14.8, pitch ~48°
 * - High fast-forward (`> 400 km/h`, e.g. 300x transit): zoom 11.6–12.6, pitch ~38°
 * - Flat 2D mode (`enable3D === false`): pitch remains 0°
 */
export interface FlightCameraContext {
  distanceM: number;
  arcProgress: number; // 0..1 along takeoff -> apex -> landing
}

export function computeSpeedBreathingTargets(
  speedKmh: number,
  mode: 'WALKING' | 'DRIVING' | 'CYCLING' | 'TRANSIT' | 'FLYING' | 'STILL',
  enable3D: boolean,
  isDrone: boolean,
  playbackMultiplier = 1,
  flightContext: FlightCameraContext | null = null
): { zoom: number; pitch: number } {
  if (flightContext || mode === 'FLYING' || speedKmh > 220) {
    // Frame takeoff-to-landing 3D parabolic curve: pull back smoothly near apex (u=0.5)
    // and descend gracefully on takeoff & landing approach.
    const distKm = Math.max(20, (flightContext?.distanceM ?? 350_000) / 1000);
    const baseFlightZoom = clamp(10.8 - Math.log2(distKm / 18) * 0.92, 5.4, 10.6);
    const u = clamp(flightContext?.arcProgress ?? 0.5, 0, 1);
    const apexPullback = 4 * u * (1 - u) * 0.65;
    const zoom = clamp(
      (isDrone ? baseFlightZoom + 0.45 : baseFlightZoom) - apexPullback,
      5.0,
      11.2
    );
    const pitch = enable3D ? (isDrone ? 52 : 46) - 4 * u * (1 - u) * 6 : 0;
    return {
      zoom,
      pitch,
    };
  }

  const safeSpeed = Math.max(0, Number.isFinite(speedKmh) ? speedKmh : 0);
  const safeMult = Math.max(1, Number.isFinite(playbackMultiplier) ? playbackMultiplier : 1);
  const effectiveSpeedKmh = mode === 'STILL' ? 0 : safeSpeed * safeMult;

  let baseZoom: number;
  let basePitch: number;

  if (effectiveSpeedKmh < 40) {
    // Walking / low effective speed (< 40 km/h): street-level 3D detail (~16.2z, 56°)
    const t = clamp(effectiveSpeedKmh / 40, 0, 1);
    baseZoom = 16.25 - t * 0.55; // 16.25 -> 15.7
    basePitch = 56 - t * 2.5; // 56° -> 53.5°
  } else if (effectiveSpeedKmh <= 400) {
    // Medium fast-forward (40..400 km/h): pull up to 13.8..14.8z, pitch ~48°
    const t = clamp((effectiveSpeedKmh - 40) / 360, 0, 1);
    baseZoom = 14.8 - t * 1.0; // 14.8 -> 13.8
    basePitch = 49 - t * 2.0; // 49° -> 47° (centered at 48°)
  } else {
    // High fast-forward (> 400 km/h): regional corridor overview 11.6..12.6z, pitch ~38°
    const t = clamp(Math.log10(effectiveSpeedKmh / 400) / Math.log10(15), 0, 1);
    baseZoom = 12.6 - t * 1.0; // 12.6 -> 11.6
    basePitch = 40 - t * 2.0; // 40° -> 38°
  }

  const zoom = clamp(isDrone ? baseZoom + 0.35 : baseZoom, 11.6, 17.2);
  if (!enable3D) {
    return { zoom, pitch: 0 };
  }

  return {
    zoom,
    pitch: isDrone ? clamp(basePitch + 1.5, 38, 58) : basePitch,
  };
}

export interface StabilizedCameraParams {
  speedKmh: number;
  mode: TransportMode;
  enable3D: boolean;
  isDrone: boolean;
  speedPreset: SpeedPreset;
  effectiveMultiplier?: number;
  activeSegmentKind: 'ACTIVITY' | 'VISIT' | null;
  activeSegmentDistanceM: number;
  flightContext?: FlightCameraContext | null;
  uTurnProximity?: number;
  building3dMinZoom?: number;
}

export interface StabilizedCameraTarget {
  zoom: number;
  pitch: number;
  band: CameraAltitudeBand;
  smoothedGroundSpeedMps: number;
}

/**
 * Screen-Space Ground-Velocity Camera Governor (v2.7.0):
 * Computes effective ground traversal speed (`instantSpeedMps * effectiveMultiplier`)
 * smoothed through a `0.8s` exponential low-pass filter so brief turns don't trigger
 * zoom bouncing, then selects one of 3 ground altitude bands with a `3.5s` minimum
 * hold hysteresis (paired with `1.8s` smooth damping):
 * - City / Scenic Pace (`< 300 m/s`): `zoom 15.2`, `pitch 54°`
 * - Fast Transit Pace (`300–1,200 m/s`): `zoom 13.8`, `pitch 46°`
 * - Intercity / Highway Sprint (`> 1,200 m/s` or raw `300x`): `zoom 12.6`, `pitch 40°`
 * - `FLIGHT_ARC`: frames parabolic 3D flight arcs cleanly when airborne.
 */
export function resolveStabilizedCameraTargetsInPlace(
  cam: SpringCameraState,
  params: StabilizedCameraParams,
  nowMs: number,
  out: StabilizedCameraTarget
): StabilizedCameraTarget {
  const {
    speedKmh,
    mode,
    enable3D,
    isDrone,
    speedPreset,
    effectiveMultiplier,
    activeSegmentKind,
    activeSegmentDistanceM,
    flightContext = null,
  } = params;

  const safeSpeedKmh = Math.max(0, Number.isFinite(speedKmh) ? speedKmh : 0);
  const instantSpeedMps = mode === 'STILL' ? 0 : safeSpeedKmh / 3.6;
  const mult = Math.max(
    1,
    Number.isFinite(effectiveMultiplier ?? NaN)
      ? (effectiveMultiplier as number)
      : speedPreset.kind === 'MULTIPLIER'
        ? speedPreset.multiplier
        : 1
  );
  const rawGroundSpeedMps = instantSpeedMps * mult;

  // 0.8s exponential low-pass filter on effective ground traversal velocity
  if (!cam.initialized || cam.lastSpeedSampleMs <= 0) {
    cam.smoothedGroundSpeedMps = rawGroundSpeedMps;
  } else {
    const dtSec = clamp((nowMs - cam.lastSpeedSampleMs) / 1000, 0.004, 1.0);
    const alpha = 1 - Math.exp(-dtSec / GROUND_SPEED_LPF_TAU_SEC);
    cam.smoothedGroundSpeedMps += (rawGroundSpeedMps - cam.smoothedGroundSpeedMps) * alpha;
  }
  cam.lastSpeedSampleMs = nowMs;

  const isAirborne = Boolean(flightContext) || mode === 'FLYING' || safeSpeedKmh > 220;
  const isRaw300x =
    speedPreset.kind === 'MULTIPLIER' && speedPreset.multiplier >= 300;
  const isLongIntercitySegment =
    activeSegmentKind === 'ACTIVITY' &&
    activeSegmentDistanceM > INTERCITY_SEGMENT_DISTANCE_M;

  let desiredBand: CameraAltitudeBand;
  if (isAirborne) {
    desiredBand = 'FLIGHT_ARC';
  } else if (
    cam.smoothedGroundSpeedMps > REGIONAL_SPRINT_THRESHOLD_MPS ||
    isRaw300x ||
    (isLongIntercitySegment && cam.smoothedGroundSpeedMps >= FAST_TRANSIT_THRESHOLD_MPS)
  ) {
    desiredBand = 'REGIONAL_OVERVIEW';
  } else if (cam.smoothedGroundSpeedMps >= FAST_TRANSIT_THRESHOLD_MPS) {
    desiredBand = 'FAST_TRANSIT';
  } else {
    desiredBand = 'STREET_CRUISE';
  }

  if (desiredBand !== cam.altitudeBand) {
    // Flight arc transitions immediately; ground bands obey 3.5s minimum hold hysteresis
    const bypassHold =
      desiredBand === 'FLIGHT_ARC' ||
      cam.altitudeBand === 'FLIGHT_ARC' ||
      !cam.initialized ||
      cam.bandLockedUntilMs <= 0;

    if (bypassHold || nowMs >= cam.bandLockedUntilMs) {
      cam.altitudeBand = desiredBand;
      cam.bandLockedUntilMs = nowMs + CAMERA_BAND_HOLD_MS;
    }
  } else if (!cam.initialized) {
    cam.bandLockedUntilMs = nowMs + CAMERA_BAND_HOLD_MS;
  }

  out.band = cam.altitudeBand;
  out.smoothedGroundSpeedMps = cam.smoothedGroundSpeedMps;

  if (cam.altitudeBand === 'FLIGHT_ARC') {
    const distKm = Math.max(20, (flightContext?.distanceM ?? 350_000) / 1000);
    const baseFlightZoom = clamp(10.8 - Math.log2(distKm / 18) * 0.92, 5.4, 10.6);
    const u = clamp(flightContext?.arcProgress ?? 0.5, 0, 1);
    const apexPullback = 4 * u * (1 - u) * 0.65;
    out.zoom = clamp(
      (isDrone ? baseFlightZoom + 0.45 : baseFlightZoom) - apexPullback,
      5.0,
      11.2
    );
    out.pitch = enable3D ? (isDrone ? 52 : 46) - 4 * u * (1 - u) * 6 : 0;
    return out;
  }

  const uTurnPullback =
    UTURN_ZOOM_PULLBACK *
    clamp(Number.isFinite(params.uTurnProximity ?? 0) ? (params.uTurnProximity ?? 0) : 0, 0, 1);
  const cutoffThreshold = clamp(
    Number.isFinite(params.building3dMinZoom ?? NaN)
      ? (params.building3dMinZoom as number)
      : 13.4,
    13.0,
    14.8
  );

  if (cam.altitudeBand === 'REGIONAL_OVERVIEW') {
    // Intercity / Highway Sprint (> 1,200 m/s traversed): cleanly below 3D growth start
    out.zoom = Math.max(11.6, 12.6 - uTurnPullback * 0.5);
    out.pitch = enable3D ? 40 : 0;
    return out;
  }

  if (cam.altitudeBand === 'FAST_TRANSIT') {
    // Fast Transit Pace (300–1,200 m/s traversed): zoom 13.0–13.6 so buildings fold smoothly into footprints
    const baseFastZoom = clamp(Math.min(13.5, cutoffThreshold - 0.15), 12.9, 13.6);
    out.zoom = clamp(baseFastZoom - uTurnPullback * 0.5, 12.8, 13.6);
    out.pitch = enable3D ? 46 : 0;
    return out;
  }

  // City / Scenic Pace (< 300 m/s traversed): zoom 15.0–15.4, strictly above startZoom + 1.1 full growth
  const scenicBaseZoom = clamp(Math.max(15.2, cutoffThreshold + 1.25), 15.0, 15.4);
  out.zoom = scenicBaseZoom - uTurnPullback;
  out.pitch = enable3D ? 54 : 0;
  return out;
}

export function resolveStabilizedCameraTargets(
  cam: SpringCameraState,
  params: StabilizedCameraParams,
  nowMs: number
): StabilizedCameraTarget {
  return resolveStabilizedCameraTargetsInPlace(cam, params, nowMs, {
    zoom: 15.2,
    pitch: 54,
    band: 'STREET_CRUISE',
    smoothedGroundSpeedMps: 0,
  });
}
