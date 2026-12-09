import type { CameraKeyframe, Trip } from '../types/timeline';
import { clamp, computeBearing, haversineMeters, lerp } from '../utils/geo';

export const FREE_MAX_KEYFRAMES = 2;
export const DEFAULT_ORBIT_DEG_PER_SEC = 18;

export interface CompiledCameraSplineSegment {
  p0: number;
  p1: number;
  invSpan: number;
  lng0: number;
  lng1: number;
  mLng0: number;
  mLng1: number;
  lat0: number;
  lat1: number;
  mLat0: number;
  mLat1: number;
  zoom0: number;
  zoom1: number;
  mZoom0: number;
  mZoom1: number;
  pitch0: number;
  pitch1: number;
  mPitch0: number;
  mPitch1: number;
  bearing0: number;
  bearing1: number;
  mBearing0: number;
  mBearing1: number;
  speed0: number;
  speed1: number;
  mSpeed0: number;
  mSpeed1: number;
  orbit0: number;
  orbit1: number;
  mOrbit0: number;
  mOrbit1: number;
}

export interface CompiledCameraSpline {
  keyframes: CameraKeyframe[];
  unwrappedBearings: Float64Array;
  segments: CompiledCameraSplineSegment[];
}

export interface EvaluatedCameraPose {
  lng: number;
  lat: number;
  zoom: number;
  pitch: number;
  bearing: number; // wrapped cleanly to [0, 360)
  unwrappedBearing: number; // continuous unwrapped angle
  speedMultiplier: number;
  orbitDegPerSec: number;
}

export function createMutableCameraPose(): EvaluatedCameraPose {
  return {
    lng: 0,
    lat: 0,
    zoom: 14,
    pitch: 50,
    bearing: 0,
    unwrappedBearing: 0,
    speedMultiplier: 1,
    orbitDegPerSec: 0,
  };
}

export function normalizeBearingDeg(deg: number): number {
  const safe = Number.isFinite(deg) ? deg : 0;
  return ((safe % 360) + 360) % 360;
}

/**
 * Shortest-angle bearing unwrapping (`[-180°, +180°]`):
 * Ensures `350° -> 10°` rotates smoothly `+20°` (`350° -> 370°`) instead of
 * spinning backward `-340°`.
 */
export function unwrapBearings(bearings: number[]): Float64Array {
  const n = bearings.length;
  const unwrapped = new Float64Array(n);
  if (n === 0) return unwrapped;

  unwrapped[0] = normalizeBearingDeg(bearings[0]);
  for (let i = 1; i < n; i++) {
    const prev = unwrapped[i - 1];
    const target = normalizeBearingDeg(bearings[i]);
    const diff = (((target - prev) % 360) + 540) % 360 - 180;
    unwrapped[i] = prev + diff;
  }
  return unwrapped;
}

/**
 * Computes C1-continuous Catmull-Rom / Bessel nodal derivatives `m[i]` over
 * non-uniform progress knots `p[0..n-1]`. Guarantees matching first derivatives
 * from both left and right across every interior keyframe knot.
 */
function computeC1Tangents(knots: Float64Array, values: Float64Array): Float64Array {
  const n = knots.length;
  const m = new Float64Array(n);
  if (n < 2) return m;

  const secants = new Float64Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    const h = Math.max(1e-5, knots[i + 1] - knots[i]);
    secants[i] = (values[i + 1] - values[i]) / h;
  }

  if (n === 2) {
    // Smooth cinematic ease-in/out Hermite sweep across 2 keyframes
    m[0] = secants[0] * 0.5;
    m[1] = secants[0] * 0.5;
    return m;
  }

  m[0] = secants[0] * 0.5;
  m[n - 1] = secants[n - 2] * 0.5;

  for (let i = 1; i < n - 1; i++) {
    m[i] = 0.5 * (secants[i - 1] + secants[i]);
  }
  return m;
}

/**
 * Compiles an array of DJI-style `CameraKeyframe` objects into smooth
 * C1-continuous Cubic Hermite / Catmull-Rom spline segments across
 * `(lng, lat, zoom, pitch, unwrappedBearing, speedMultiplier, orbitDegPerSec)`.
 * Called ONLY when keyframes are added/edited—never inside `requestAnimationFrame`.
 */
export function compileCameraSpline(
  rawKeyframes: CameraKeyframe[]
): CompiledCameraSpline {
  if (rawKeyframes.length === 0) {
    return {
      keyframes: [],
      unwrappedBearings: new Float64Array(0),
      segments: [],
    };
  }

  // Sort ascending by normalized progress and separate coincident knots slightly
  const sorted = [...rawKeyframes]
    .map((kf) => ({
      ...kf,
      progress: clamp(Number.isFinite(kf.progress) ? kf.progress : 0, 0, 1),
      zoom: clamp(Number.isFinite(kf.zoom) ? kf.zoom : 14.5, 2, 19.5),
      pitch: clamp(Number.isFinite(kf.pitch) ? kf.pitch : 50, 0, 68),
      bearing: normalizeBearingDeg(kf.bearing),
      speedMultiplier: clamp(
        Number.isFinite(kf.speedMultiplier) ? kf.speedMultiplier : 1,
        0.25,
        4.0
      ),
      orbitDegPerSec: Number.isFinite(kf.orbitDegPerSec) ? kf.orbitDegPerSec : 0,
    }))
    .sort((a, b) => a.progress - b.progress);

  const n = sorted.length;
  const knots = new Float64Array(n);
  const lngs = new Float64Array(n);
  const lats = new Float64Array(n);
  const zooms = new Float64Array(n);
  const pitches = new Float64Array(n);
  const speeds = new Float64Array(n);
  const orbits = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    let p = sorted[i].progress;
    if (i > 0 && p <= knots[i - 1] + 0.0002) {
      p = Math.min(1, knots[i - 1] + 0.0005);
    }
    knots[i] = p;
    lngs[i] = sorted[i].lng;
    lats[i] = sorted[i].lat;
    zooms[i] = sorted[i].zoom;
    pitches[i] = sorted[i].pitch;
    speeds[i] = sorted[i].speedMultiplier;
    orbits[i] = sorted[i].orbitDegPerSec;
  }

  const unwrappedBearings = unwrapBearings(sorted.map((k) => k.bearing));

  if (n < 2) {
    return {
      keyframes: sorted,
      unwrappedBearings,
      segments: [],
    };
  }

  const mLng = computeC1Tangents(knots, lngs);
  const mLat = computeC1Tangents(knots, lats);
  const mZoom = computeC1Tangents(knots, zooms);
  const mPitch = computeC1Tangents(knots, pitches);
  const mBearing = computeC1Tangents(knots, unwrappedBearings);
  const mSpeed = computeC1Tangents(knots, speeds);
  const mOrbit = computeC1Tangents(knots, orbits);

  const segments: CompiledCameraSplineSegment[] = new Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    const p0 = knots[i];
    const p1 = knots[i + 1];
    const h = Math.max(1e-5, p1 - p0);

    segments[i] = {
      p0,
      p1,
      invSpan: 1 / h,
      lng0: lngs[i],
      lng1: lngs[i + 1],
      mLng0: mLng[i] * h,
      mLng1: mLng[i + 1] * h,
      lat0: lats[i],
      lat1: lats[i + 1],
      mLat0: mLat[i] * h,
      mLat1: mLat[i + 1] * h,
      zoom0: zooms[i],
      zoom1: zooms[i + 1],
      mZoom0: mZoom[i] * h,
      mZoom1: mZoom[i + 1] * h,
      pitch0: pitches[i],
      pitch1: pitches[i + 1],
      mPitch0: mPitch[i] * h,
      mPitch1: mPitch[i + 1] * h,
      bearing0: unwrappedBearings[i],
      bearing1: unwrappedBearings[i + 1],
      mBearing0: mBearing[i] * h,
      mBearing1: mBearing[i + 1] * h,
      speed0: speeds[i],
      speed1: speeds[i + 1],
      mSpeed0: mSpeed[i] * h,
      mSpeed1: mSpeed[i + 1] * h,
      orbit0: orbits[i],
      orbit1: orbits[i + 1],
      mOrbit0: mOrbit[i] * h,
      mOrbit1: mOrbit[i + 1] * h,
    };
  }

  return {
    keyframes: sorted,
    unwrappedBearings,
    segments,
  };
}

/**
 * Zero-allocation 120Hz Cubic Hermite evaluation mutating `outPose` in-place.
 * Returns `true` if a valid pose was written, `false` when spline has no keyframes.
 */
export function evaluateCameraSplineInPlace(
  spline: CompiledCameraSpline | null,
  progress: number,
  orbitAccumulatedDeg: number,
  outPose: EvaluatedCameraPose
): boolean {
  if (!spline || spline.keyframes.length === 0) return false;

  const kfs = spline.keyframes;
  const p = clamp(Number.isFinite(progress) ? progress : 0, 0, 1);

  if (kfs.length === 1 || spline.segments.length === 0 || p <= spline.segments[0].p0) {
    const k = kfs[0];
    const unwrapped = spline.unwrappedBearings[0] + orbitAccumulatedDeg;
    outPose.lng = k.lng;
    outPose.lat = k.lat;
    outPose.zoom = k.zoom;
    outPose.pitch = k.pitch;
    outPose.unwrappedBearing = unwrapped;
    outPose.bearing = normalizeBearingDeg(unwrapped);
    outPose.speedMultiplier = k.speedMultiplier;
    outPose.orbitDegPerSec = k.orbitDegPerSec;
    return true;
  }

  const segs = spline.segments;
  const lastSeg = segs[segs.length - 1];
  if (p >= lastSeg.p1) {
    const k = kfs[kfs.length - 1];
    const unwrapped =
      spline.unwrappedBearings[kfs.length - 1] + orbitAccumulatedDeg;
    outPose.lng = k.lng;
    outPose.lat = k.lat;
    outPose.zoom = k.zoom;
    outPose.pitch = k.pitch;
    outPose.unwrappedBearing = unwrapped;
    outPose.bearing = normalizeBearingDeg(unwrapped);
    outPose.speedMultiplier = k.speedMultiplier;
    outPose.orbitDegPerSec = k.orbitDegPerSec;
    return true;
  }

  // Locate active segment
  let segIdx = 0;
  for (let i = 0; i < segs.length; i++) {
    if (p <= segs[i].p1) {
      segIdx = i;
      break;
    }
  }
  const s = segs[segIdx];
  const t = clamp((p - s.p0) * s.invSpan, 0, 1);
  const t2 = t * t;
  const t3 = t2 * t;

  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;

  const lng = h00 * s.lng0 + h10 * s.mLng0 + h01 * s.lng1 + h11 * s.mLng1;
  const lat = h00 * s.lat0 + h10 * s.mLat0 + h01 * s.lat1 + h11 * s.mLat1;
  const zoom = clamp(
    h00 * s.zoom0 + h10 * s.mZoom0 + h01 * s.zoom1 + h11 * s.mZoom1,
    2,
    19.5
  );
  const pitch = clamp(
    h00 * s.pitch0 + h10 * s.mPitch0 + h01 * s.pitch1 + h11 * s.mPitch1,
    0,
    68
  );
  const rawBearing =
    h00 * s.bearing0 + h10 * s.mBearing0 + h01 * s.bearing1 + h11 * s.mBearing1;
  const unwrapped = rawBearing + orbitAccumulatedDeg;
  const speedMultiplier = clamp(
    h00 * s.speed0 + h10 * s.mSpeed0 + h01 * s.speed1 + h11 * s.mSpeed1,
    0.25,
    4.0
  );
  const orbitDegPerSec =
    h00 * s.orbit0 + h10 * s.mOrbit0 + h01 * s.orbit1 + h11 * s.mOrbit1;

  outPose.lng = lng;
  outPose.lat = lat;
  outPose.zoom = zoom;
  outPose.pitch = pitch;
  outPose.unwrappedBearing = unwrapped;
  outPose.bearing = normalizeBearingDeg(unwrapped);
  outPose.speedMultiplier = speedMultiplier;
  outPose.orbitDegPerSec = orbitDegPerSec;
  return true;
}

/**
 * 1-Tap Auto-Director (Pro / 7-Day Trial):
 * Generates a 4-keyframe DJI cinema sequence tailored to the active trip:
 * 1. Low-angle street launch (0%)
 * 2. Sweeping mid-corridor side-track (36%)
 * 3. Hero stop 360° orbit (~65% or longest visit)
 * 4. High-altitude finale reveal (100%)
 */
export function generateAutoDirectorKeyframes(
  trip: Trip,
  enable3D: boolean
): CameraKeyframe[] {
  const wps = trip.waypoints;
  if (wps.length === 0) return [];

  const totalSpanMs = Math.max(1, trip.endTimeMs - trip.startTimeMs);
  const sampleAtProgress = (p: number) => {
    const targetMs = lerp(trip.startTimeMs, trip.endTimeMs, clamp(p, 0, 1));
    let bestIdx = 0;
    for (let i = 0; i < wps.length; i++) {
      if (wps[i].timestampMs <= targetMs) {
        bestIdx = i;
      } else {
        break;
      }
    }
    const wp = wps[bestIdx];
    const nextWp = wps[Math.min(wps.length - 1, bestIdx + 3)];
    const b =
      haversineMeters(wp.lat, wp.lng, nextWp.lat, nextWp.lng) > 5
        ? computeBearing(wp.lat, wp.lng, nextWp.lat, nextWp.lng)
        : wp.bearing;
    return { lat: wp.lat, lng: wp.lng, bearing: normalizeBearingDeg(b) };
  };

  const launch = sampleAtProgress(0.0);
  const mid = sampleAtProgress(0.36);

  // Locate hero stop (longest visit inside 15%..88% of trip)
  let heroProgress = 0.68;
  let heroLat = sampleAtProgress(0.68).lat;
  let heroLng = sampleAtProgress(0.68).lng;
  let heroBearing = sampleAtProgress(0.68).bearing;

  let bestVisitDwell = -1;
  for (const visit of trip.visits) {
    const midVisitMs = (visit.startTimeMs + visit.endTimeMs) * 0.5;
    const vp = clamp((midVisitMs - trip.startTimeMs) / totalSpanMs, 0, 1);
    if (vp >= 0.14 && vp <= 0.88 && visit.dwellDurationMs > bestVisitDwell) {
      bestVisitDwell = visit.dwellDurationMs;
      heroProgress = Number(vp.toFixed(3));
      heroLat = visit.lat;
      heroLng = visit.lng;
      heroBearing = sampleAtProgress(vp).bearing;
    }
  }

  // High-altitude finale reveal centered over trip bounding box
  const [[west, south], [east, north]] = trip.bounds;
  const centerLng = (west + east) * 0.5;
  const centerLat = (south + north) * 0.5;
  const spanM = Math.max(400, haversineMeters(south, west, north, east));
  const revealZoom = clamp(15.2 - Math.log2(spanM / 650), 11.2, 14.4);
  const endSample = sampleAtProgress(1.0);

  return [
    {
      id: `kf-auto-launch-${Date.now()}-1`,
      progress: 0,
      lng: launch.lng,
      lat: launch.lat,
      zoom: 16.4,
      pitch: enable3D ? 64 : 0,
      bearing: launch.bearing,
      speedMultiplier: 0.85,
      orbitDegPerSec: 0,
    },
    {
      id: `kf-auto-mid-${Date.now()}-2`,
      progress: 0.36,
      lng: mid.lng,
      lat: mid.lat,
      zoom: 15.0,
      pitch: enable3D ? 56 : 0,
      bearing: normalizeBearingDeg(mid.bearing + 36),
      speedMultiplier: 1.25,
      orbitDegPerSec: 0,
    },
    {
      id: `kf-auto-hero-${Date.now()}-3`,
      progress: heroProgress,
      lng: heroLng,
      lat: heroLat,
      zoom: 16.0,
      pitch: enable3D ? 60 : 0,
      bearing: normalizeBearingDeg(heroBearing + 92),
      speedMultiplier: 0.65,
      orbitDegPerSec: DEFAULT_ORBIT_DEG_PER_SEC,
    },
    {
      id: `kf-auto-finale-${Date.now()}-4`,
      progress: 1.0,
      lng: centerLng,
      lat: centerLat,
      zoom: Number(revealZoom.toFixed(2)),
      pitch: enable3D ? 42 : 0,
      bearing: normalizeBearingDeg(endSample.bearing + 150),
      speedMultiplier: 0.9,
      orbitDegPerSec: 0,
    },
  ];
}

/**
 * Extracts keyframe `(lat, lng, zoom)` viewpoints for pre-staging in `tileCache.ts`.
 */
export function extractKeyframeViewpoints(
  keyframes: CameraKeyframe[]
): Array<{ lat: number; lng: number; zoom: number }> {
  return keyframes.map((kf) => ({
    lat: kf.lat,
    lng: kf.lng,
    zoom: kf.zoom,
  }));
}
