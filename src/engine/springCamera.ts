import { clamp } from '../utils/geo';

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
}

export function createSpringCameraState(): SpringCameraState {
  return {
    initialized: false,
    lng: { value: 0, velocity: 0 },
    lat: { value: 0, velocity: 0 },
    bearing: { value: 0, velocity: 0 },
    zoom: { value: 14, velocity: 0 },
    pitch: { value: 52, velocity: 0 },
    lastTimestampMs: 0,
    transitionUntilMs: 0,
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
 * Computes velocity-scaled look-ahead lead in meters (15m..65m) along the
 * smoothed tangent heading so the 3D chevron swings into turns before the
 * camera banks and settles behind it.
 */
export function computeLookAheadMeters(speedKmh: number, isMoving: boolean): number {
  if (!isMoving || speedKmh < 1.2) return 0;
  // Scale smoothly from 15m (walking ~5km/h) up to 65m (fast driving/transit >= 85km/h)
  const speedRatio = clamp((speedKmh - 3) / 82, 0, 1);
  return 15 + speedRatio * 50;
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
 * Speed-coupled zoom & pitch breathing for 3D Chase / Drone modes:
 * - Fast transit/highway (>= 70 km/h): pulls higher & flatter (pitch ~46°)
 * - Walking / approaching a stop (<= 6 km/h): swoops lower & steeper (pitch ~58°)
 * - Flat 2D mode (`enable3D === false`): pitch remains 0°
 */
export function computeSpeedBreathingTargets(
  speedKmh: number,
  mode: 'WALKING' | 'DRIVING' | 'CYCLING' | 'TRANSIT' | 'FLYING' | 'STILL',
  enable3D: boolean,
  isDrone: boolean
): { zoom: number; pitch: number } {
  if (mode === 'FLYING' || speedKmh > 220) {
    return {
      zoom: isDrone ? 8.6 : 7.8,
      pitch: enable3D ? 42 : 0,
    };
  }

  // Normalize ground speed from walking (~4km/h) to highway (~95km/h)
  const fastRatio = clamp((speedKmh - 4) / 86, 0, 1);
  const baseZoom = 16.3 - fastRatio * 3.1; // 16.3 (walk/stop) -> 13.2 (highway/rail)
  const zoom = clamp(isDrone ? baseZoom + 0.75 : baseZoom, 11.6, 17.8);

  if (!enable3D) {
    return { zoom, pitch: 0 };
  }

  // Pitch breathes smoothly from 58° (walk/stop) to 46° (fast transit/highway)
  const pitch = 58 - fastRatio * 12;
  return {
    zoom,
    pitch: isDrone ? clamp(pitch + 1.5, 46, 60) : pitch,
  };
}
