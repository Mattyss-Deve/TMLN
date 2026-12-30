import * as maplibregl from 'maplibre-gl';
import type {
  ActivitySubtype,
  GhostMode,
  MapStyleId,
  TransportMode,
} from '../types/timeline';
import { clamp, MODE_COLORS } from '../utils/geo';

export const CRAFT_3D_LAYER_ID = 'chronomap-3d-crafts';

export type CraftArchetype =
  | 'BEACON'
  | 'TRANSIT'
  | 'RAIL'
  | 'SUBWAY'
  | 'AIRCRAFT';

export const ALL_CRAFT_ARCHETYPES: readonly CraftArchetype[] = [
  'BEACON',
  'TRANSIT',
  'RAIL',
  'SUBWAY',
  'AIRCRAFT',
] as const;

/** Interleaved floats per vertex: [px, py, pz, nx, ny, nz, partTag] */
export const CRAFT_VERTEX_STRIDE_FLOATS = 7;

export interface CraftMeshData {
  archetype: CraftArchetype;
  vertices: Float32Array;
  vertexCount: number;
}

export interface CraftPoseInput {
  visible: boolean;
  lng: number;
  lat: number;
  altitudeM: number;
  bearingDeg: number;
  rollDeg: number;
  pitchDeg: number;
  mode: TransportMode;
  subtype: ActivitySubtype;
  isSubway: boolean;
  brakeIntensity: number;
  speedKmh: number;
  enable3D: boolean;
  enabled3DCrafts: boolean;
  mapStyle: MapStyleId;
  solarDarkness: number;
  nowPerfMs: number;
  // Chrono-Ghost rival pose
  ghostVisible: boolean;
  ghostLng: number;
  ghostLat: number;
  ghostBearingDeg: number;
  ghostMode: TransportMode;
  ghostProfile: GhostMode;
  ghostOvertakeShimmer: number;
}

export interface CraftSunLightingInput {
  azimuthDeg: number;
  elevationDeg: number;
  lightColorHex: string;
  lightIntensity: number;
  darkness: number;
}

type Vec3Tuple = [number, number, number];

function hexToRgbNorm(hex: string, out: Float32Array): void {
  const clean = hex.replace('#', '');
  const n = parseInt(clean.length === 6 ? clean : '38bdf8', 16);
  out[0] = ((n >> 16) & 255) / 255;
  out[1] = ((n >> 8) & 255) / 255;
  out[2] = (n & 255) / 255;
}

/**
 * Maps ChronoMap transport mode + fine-grained activity subtype into one of
 * the 5 procedural 3D WebGL2 craft archetypes.
 */
export function resolveCraftArchetype(
  mode: TransportMode,
  subtype: ActivitySubtype,
  isSubway: boolean,
  enabled3DCrafts = true
): CraftArchetype {
  if (!enabled3DCrafts) return 'BEACON';
  if (isSubway || subtype === 'SUBWAY') return 'SUBWAY';
  if (mode === 'FLYING' || subtype === 'FLYING') return 'AIRCRAFT';
  if (subtype === 'TRAM' || subtype === 'TRAIN') return 'RAIL';
  if (
    mode === 'DRIVING' ||
    mode === 'CYCLING' ||
    subtype === 'DRIVING' ||
    subtype === 'BUS' ||
    subtype === 'CYCLING'
  ) {
    return 'TRANSIT';
  }
  if (mode === 'TRANSIT') return 'RAIL';
  return 'BEACON';
}

/**
 * Smooth zoom-adaptive physical scaling (in meters) so 3D crafts stay crisp
 * and well-proportioned from `z=12.5` regional views down to `z=16.5+` street
 * views without ever looking microscopic or cartoonishly oversized.
 */
export function computeCraftScaleMeters(
  zoom: number,
  archetype: CraftArchetype
): number {
  const z = clamp(Number.isFinite(zoom) ? zoom : 15.0, 10.5, 19.0);
  // Reference physical scale at z=15.5 is ~7.5m, smoothly adapting with 2^(15.5 - z) damped
  const rawMeters = 7.6 * Math.pow(2, (15.5 - z) * 0.72);
  const clampedBase = clamp(rawMeters, 4.2, 46.0);
  switch (archetype) {
    case 'AIRCRAFT':
      return clamp(clampedBase * 1.42, 6.2, 68.0);
    case 'RAIL':
      return clamp(clampedBase * 1.18, 5.2, 54.0);
    case 'SUBWAY':
      return clamp(clampedBase * 1.05, 4.6, 48.0);
    case 'BEACON':
      return clamp(clampedBase * 0.92, 3.8, 42.0);
    case 'TRANSIT':
    default:
      return clampedBase;
  }
}

/**
 * Computes unit sun direction vector in East-North-Up (ENU) coordinates from
 * true solar azimuth (`0=N, 90=E, 180=S, 270=W`) and elevation (`-90..+90`).
 * Writes into pre-allocated `out` (`Float32Array(3)`).
 */
export function computeSunDirectionVecInPlace(
  out: Float32Array,
  azimuthDeg: number,
  elevationDeg: number
): Float32Array {
  const azRad = ((Number.isFinite(azimuthDeg) ? azimuthDeg : 205) * Math.PI) / 180;
  // Keep a gentle minimum elevation so night/dusk facets retain soft moonlight sculpting
  const clampedElDeg = clamp(Number.isFinite(elevationDeg) ? elevationDeg : 32, 12, 84);
  const elRad = (clampedElDeg * Math.PI) / 180;
  const cosEl = Math.cos(elRad);
  const sx = Math.sin(azRad) * cosEl;
  const sy = Math.cos(azRad) * cosEl;
  const sz = Math.sin(elRad);
  const len = Math.hypot(sx, sy, sz) || 1;
  out[0] = sx / len;
  out[1] = sy / len;
  out[2] = sz / len;
  return out;
}

/**
 * Zero-allocation 4x4 column-major matrix multiplication (`out = a * b`).
 * `out` must not alias `a` or `b`.
 */
export function multiplyMat4InPlace(
  out: Float32Array,
  a: ArrayLike<number>,
  b: ArrayLike<number>
): Float32Array {
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4];
    const b1 = b[col * 4 + 1];
    const b2 = b[col * 4 + 2];
    const b3 = b[col * 4 + 3];
    out[col * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return out;
}

/**
 * Writes the Mercator-space model transform matrix into pre-allocated `outMat`
 * (`Float32Array(16)`) AND writes the orthonormal ENU lighting basis vectors
 * `(outBasisR, outBasisF, outBasisU)` for real-time sun shading.
 *
 * Local craft coordinates: `+X` Right, `+Y` Forward (nose), `+Z` Up.
 * MapLibre Mercator coordinates: `+X` East, `+Y` South, `+Z` Up.
 */
export function writeCraftModelMatrixInPlace(
  outMat: Float32Array,
  mercX: number,
  mercY: number,
  mercZ: number,
  meterScale: number,
  scaleMeters: number,
  bearingDeg: number,
  rollDeg: number,
  pitchDeg: number,
  outBasisR?: Float32Array,
  outBasisF?: Float32Array,
  outBasisU?: Float32Array
): Float32Array {
  const yaw = ((Number.isFinite(bearingDeg) ? bearingDeg : 0) * Math.PI) / 180;
  const roll = (clamp(Number.isFinite(rollDeg) ? rollDeg : 0, -24, 24) * Math.PI) / 180;
  const pitch = (clamp(Number.isFinite(pitchDeg) ? pitchDeg : 0, -22, 22) * Math.PI) / 180;

  const sinY = Math.sin(yaw);
  const cosY = Math.cos(yaw);
  const sinR = Math.sin(roll);
  const cosR = Math.cos(roll);
  const sinP = Math.sin(pitch);
  const cosP = Math.cos(pitch);

  // Base horizontal axes in Mercator (+X East, +Y South, +Z Up)
  // Forward (bearing 0° = North = (0, -1, 0)): F0 = (sinY, -cosY, 0)
  // Right   (90° CW from F0 = East = (1, 0, 0)): R0 = (cosY, sinY, 0)
  // Up: U0 = (0, 0, 1)
  const rx1 = cosY * cosR;
  const ry1 = sinY * cosR;
  const rz1 = -sinR;

  const ux1 = cosY * sinR;
  const uy1 = sinY * sinR;
  const uz1 = cosR;

  // Apply pitch around R1 (nose up tilts F toward U)
  const fx2 = sinY * cosP + ux1 * sinP;
  const fy2 = -cosY * cosP + uy1 * sinP;
  const fz2 = uz1 * sinP;

  const ux2 = -sinY * sinP + ux1 * cosP;
  const uy2 = cosY * sinP + uy1 * cosP;
  const uz2 = uz1 * cosP;

  const s = meterScale * scaleMeters;

  // Column 0 (Right * s)
  outMat[0] = rx1 * s;
  outMat[1] = ry1 * s;
  outMat[2] = rz1 * s;
  outMat[3] = 0;

  // Column 1 (Forward * s)
  outMat[4] = fx2 * s;
  outMat[5] = fy2 * s;
  outMat[6] = fz2 * s;
  outMat[7] = 0;

  // Column 2 (Up * s)
  outMat[8] = ux2 * s;
  outMat[9] = uy2 * s;
  outMat[10] = uz2 * s;
  outMat[11] = 0;

  // Column 3 (Translation in Mercator)
  outMat[12] = mercX;
  outMat[13] = mercY;
  outMat[14] = mercZ;
  outMat[15] = 1;

  // ENU basis for directional sunlight (North = -MercatorY)
  if (outBasisR) {
    outBasisR[0] = rx1;
    outBasisR[1] = -ry1;
    outBasisR[2] = rz1;
  }
  if (outBasisF) {
    outBasisF[0] = fx2;
    outBasisF[1] = -fy2;
    outBasisF[2] = fz2;
  }
  if (outBasisU) {
    outBasisU[0] = ux2;
    outBasisU[1] = -uy2;
    outBasisU[2] = uz2;
  }

  return outMat;
}

// ---------- Procedural Low-Poly Geometry Primitives (Built Once in onAdd) ----------

function pushTri(
  out: number[],
  a: Vec3Tuple,
  b: Vec3Tuple,
  c: Vec3Tuple,
  partTag: number
): void {
  const e1x = b[0] - a[0];
  const e1y = b[1] - a[1];
  const e1z = b[2] - a[2];
  const e2x = c[0] - a[0];
  const e2y = c[1] - a[1];
  const e2z = c[2] - a[2];

  let nx = e1y * e2z - e1z * e2y;
  let ny = e1z * e2x - e1x * e2z;
  let nz = e1x * e2y - e1y * e2x;
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-8) return;
  nx /= len;
  ny /= len;
  nz /= len;

  out.push(
    a[0], a[1], a[2], nx, ny, nz, partTag,
    b[0], b[1], b[2], nx, ny, nz, partTag,
    c[0], c[1], c[2], nx, ny, nz, partTag
  );
}

function pushQuad(
  out: number[],
  a: Vec3Tuple,
  b: Vec3Tuple,
  c: Vec3Tuple,
  d: Vec3Tuple,
  partTag: number
): void {
  pushTri(out, a, b, c, partTag);
  pushTri(out, a, c, d, partTag);
}

function pushTaperedBox(
  out: number[],
  bx0: number,
  bx1: number,
  by0: number,
  by1: number,
  bz: number,
  tx0: number,
  tx1: number,
  ty0: number,
  ty1: number,
  tz: number,
  partTag: number
): void {
  const b00: Vec3Tuple = [bx0, by0, bz];
  const b10: Vec3Tuple = [bx1, by0, bz];
  const b11: Vec3Tuple = [bx1, by1, bz];
  const b01: Vec3Tuple = [bx0, by1, bz];

  const t00: Vec3Tuple = [tx0, ty0, tz];
  const t10: Vec3Tuple = [tx1, ty0, tz];
  const t11: Vec3Tuple = [tx1, ty1, tz];
  const t01: Vec3Tuple = [tx0, ty1, tz];

  // Top (+Z)
  pushQuad(out, t00, t10, t11, t01, partTag);
  // Bottom (-Z)
  pushQuad(out, b01, b11, b10, b00, partTag);
  // Front (+Y)
  pushQuad(out, b11, b01, t01, t11, partTag);
  // Back (-Y)
  pushQuad(out, b00, b10, t10, t00, partTag);
  // Right (+X)
  pushQuad(out, b10, b11, t11, t10, partTag);
  // Left (-X)
  pushQuad(out, b01, b00, t00, t01, partTag);
}

function pushBox(
  out: number[],
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  z0: number,
  z1: number,
  partTag: number
): void {
  pushTaperedBox(out, x0, x1, y0, y1, z0, x0, x1, y0, y1, z1, partTag);
}

// Material part tags read by fragment shader:
// 0.0 = Primary architectural body (tinted by active mode/accent color)
// 1.0 = Dark smoked glass canopy / cockpit / roof hardware
// 2.0 = Front headlight / leading beacon emitter (cool white)
// 3.0 = Rear brake light bar (emissive crimson scaled by u_brakeIntensity)
// 4.0 = Warm illuminated side cabin window strips (rail/transit)

function buildBeaconChevronMesh(): Float32Array {
  const v: number[] = [];
  // Faceted precision 3D Beacon Chevron with beveled dorsal spine
  const noseBase: Vec3Tuple = [0, 1.05, 0.06];
  const noseTop: Vec3Tuple = [0, 0.88, 0.42];
  const spinePeak: Vec3Tuple = [0, 0.12, 0.66];
  const tailNotchBase: Vec3Tuple = [0, -0.42, 0.06];
  const tailNotchTop: Vec3Tuple = [0, -0.34, 0.36];

  const rWingBase: Vec3Tuple = [0.76, -0.78, 0.06];
  const rWingTop: Vec3Tuple = [0.62, -0.64, 0.24];
  const lWingBase: Vec3Tuple = [-0.76, -0.78, 0.06];
  const lWingTop: Vec3Tuple = [-0.62, -0.64, 0.24];

  // Upper beveled facets (right side)
  pushTri(v, noseTop, rWingTop, spinePeak, 0);
  pushTri(v, spinePeak, rWingTop, tailNotchTop, 0);
  // Upper beveled facets (left side)
  pushTri(v, noseTop, spinePeak, lWingTop, 0);
  pushTri(v, spinePeak, tailNotchTop, lWingTop, 0);

  // Leading chamfers (right & left)
  pushQuad(v, noseBase, rWingBase, rWingTop, noseTop, 0);
  pushQuad(v, lWingBase, noseBase, noseTop, lWingTop, 0);

  // Trailing inner V-notch walls
  pushQuad(v, rWingBase, tailNotchBase, tailNotchTop, rWingTop, 1);
  pushQuad(v, tailNotchBase, lWingBase, lWingTop, tailNotchTop, 1);

  // Bottom closure
  pushTri(v, noseBase, tailNotchBase, rWingBase, 1);
  pushTri(v, noseBase, lWingBase, tailNotchBase, 1);

  // Crisp luminous dorsal spine prism
  pushTaperedBox(v, -0.1, 0.1, -0.22, 0.65, 0.44, -0.04, 0.04, -0.14, 0.56, 0.72, 2);

  return new Float32Array(v);
}

function buildAerodynamicTransitMesh(): Float32Array {
  const v: number[] = [];
  // 1. Lower sculpted chassis (sleek tapered body, grounded at z = 0.08m)
  pushTaperedBox(v, -0.52, 0.52, -1.02, 1.04, 0.08, -0.48, 0.48, -0.96, 0.96, 0.36, 0);
  // 2. Sculpted hood & upper beltline
  pushTaperedBox(v, -0.48, 0.48, -0.96, 0.96, 0.36, -0.44, 0.44, -0.90, 0.84, 0.50, 0);
  // 3. Tapered smoked-glass aerodynamic cabin canopy (partTag = 1)
  pushTaperedBox(v, -0.42, 0.42, -0.68, 0.46, 0.50, -0.32, 0.32, -0.48, 0.14, 0.80, 1);
  // 4. Roof crown cap (body color)
  pushTaperedBox(v, -0.31, 0.31, -0.46, 0.12, 0.80, -0.26, 0.26, -0.40, 0.06, 0.85, 0);
  // 5. Twin front LED headlight lenses (partTag = 2)
  pushBox(v, -0.42, -0.18, 0.90, 1.02, 0.26, 0.40, 2);
  pushBox(v, 0.18, 0.42, 0.90, 1.02, 0.26, 0.40, 2);
  // 6. Full-width emissive crimson rear brake light bar (partTag = 3)
  pushBox(v, -0.44, 0.44, -1.03, -0.93, 0.28, 0.42, 3);
  return new Float32Array(v);
}

function buildArticulatedRailMesh(): Float32Array {
  const v: number[] = [];
  // Section 1: Front sleek rail car
  pushTaperedBox(v, -0.42, 0.42, 0.10, 1.38, 0.08, -0.38, 0.38, 0.12, 1.24, 0.72, 0);
  // Front sloped cab windshield
  pushTaperedBox(v, -0.36, 0.36, 1.06, 1.32, 0.42, -0.32, 0.32, 0.96, 1.18, 0.72, 1);
  // Front headlamp strip
  pushBox(v, -0.28, 0.28, 1.30, 1.40, 0.18, 0.30, 2);
  // Warm illuminated side window strips (front section, partTag = 4)
  pushBox(v, 0.37, 0.42, 0.22, 1.02, 0.38, 0.58, 4);
  pushBox(v, -0.42, -0.37, 0.22, 1.02, 0.38, 0.58, 4);

  // Articulated flexible bellows coupling joint
  pushBox(v, -0.34, 0.34, -0.10, 0.10, 0.12, 0.66, 1);

  // Section 2: Rear articulated rail car
  pushTaperedBox(v, -0.42, 0.42, -1.36, -0.10, 0.08, -0.38, 0.38, -1.24, -0.12, 0.72, 0);
  // Warm illuminated side window strips (rear section, partTag = 4)
  pushBox(v, 0.37, 0.42, -1.08, -0.22, 0.38, 0.58, 4);
  pushBox(v, -0.42, -0.37, -1.08, -0.22, 0.38, 0.58, 4);
  // Rear crimson tail bar (partTag = 3)
  pushBox(v, -0.30, 0.30, -1.38, -1.28, 0.20, 0.34, 3);

  // Roof HVAC pod + pantograph assembly (partTag = 1)
  pushBox(v, -0.24, 0.24, 0.32, 0.88, 0.72, 0.82, 1);
  pushBox(v, -0.24, 0.24, -0.86, -0.30, 0.72, 0.82, 1);
  pushBox(v, -0.05, 0.05, 0.48, 0.74, 0.82, 0.96, 1);
  pushBox(v, -0.28, 0.28, 0.58, 0.64, 0.95, 1.00, 2);

  return new Float32Array(v);
}

function buildSubwayGhostBeaconMesh(): Float32Array {
  const v: number[] = [];
  // Faceted subterranean crystalline conduit pod (octahedral prism hovering above conduit)
  const nose: Vec3Tuple = [0, 1.15, 0.42];
  const tail: Vec3Tuple = [0, -1.05, 0.42];
  const top: Vec3Tuple = [0, 0.05, 0.86];
  const bot: Vec3Tuple = [0, 0.05, 0.04];
  const right: Vec3Tuple = [0.56, 0.02, 0.42];
  const left: Vec3Tuple = [-0.56, 0.02, 0.42];

  // Forward pyramid faces
  pushTri(v, nose, top, right, 0);
  pushTri(v, nose, left, top, 0);
  pushTri(v, nose, right, bot, 1);
  pushTri(v, nose, bot, left, 1);

  // Aft pyramid faces
  pushTri(v, tail, right, top, 0);
  pushTri(v, tail, top, left, 0);
  pushTri(v, tail, bot, right, 1);
  pushTri(v, tail, left, bot, 1);

  // Glowing core dorsal rib
  pushTaperedBox(v, -0.10, 0.10, -0.45, 0.62, 0.58, -0.05, 0.05, -0.32, 0.50, 0.94, 2);

  return new Float32Array(v);
}

function pushSweptWingSide(
  out: number[],
  sign: 1 | -1,
  rootX: number,
  rootY0: number,
  rootY1: number,
  tipX: number,
  tipY0: number,
  tipY1: number,
  zBot: number,
  zTop: number,
  partTag: number
): void {
  const rx = sign * rootX;
  const tx = sign * tipX;

  const rb0: Vec3Tuple = [rx, rootY0, zBot];
  const rb1: Vec3Tuple = [rx, rootY1, zBot];
  const tb0: Vec3Tuple = [tx, tipY0, zBot + 0.03];
  const tb1: Vec3Tuple = [tx, tipY1, zBot + 0.03];

  const rt0: Vec3Tuple = [rx, rootY0, zTop];
  const rt1: Vec3Tuple = [rx, rootY1, zTop];
  const tt0: Vec3Tuple = [tx, tipY0, zTop - 0.02];
  const tt1: Vec3Tuple = [tx, tipY1, zTop - 0.02];

  if (sign > 0) {
    // Top (+Z)
    pushQuad(out, rt0, tt0, tt1, rt1, partTag);
    // Bottom (-Z)
    pushQuad(out, rb1, tb1, tb0, rb0, partTag);
    // Leading edge (+Y)
    pushQuad(out, tb1, rb1, rt1, tt1, partTag);
    // Trailing edge (-Y)
    pushQuad(out, rb0, tb0, tt0, rt0, partTag);
    // Wingtip (+X)
    pushQuad(out, tb0, tb1, tt1, tt0, partTag);
  } else {
    // Mirror winding for left wing so all normals point outward CCW
    pushQuad(out, rt1, tt1, tt0, rt0, partTag);
    pushQuad(out, rb0, tb0, tb1, rb1, partTag);
    pushQuad(out, rb1, tb1, tt1, rt1, partTag);
    pushQuad(out, tb0, rb0, rt0, tt0, partTag);
    pushQuad(out, tb1, tb0, tt0, tt1, partTag);
  }
}

function buildAircraftMesh(): Float32Array {
  const v: number[] = [];
  // Slender fuselage body
  pushTaperedBox(v, -0.22, 0.22, -1.12, 1.02, 0.16, -0.18, 0.18, -1.06, 0.90, 0.50, 0);
  // Pointed aerodynamic nose cone
  pushTaperedBox(v, -0.18, 0.18, 0.90, 1.32, 0.22, -0.06, 0.06, 0.98, 1.36, 0.36, 0);
  // Cockpit glass visor
  pushTaperedBox(v, -0.15, 0.15, 0.62, 1.06, 0.44, -0.11, 0.11, 0.58, 0.92, 0.56, 1);

  // Swept main wings (right & left)
  pushSweptWingSide(v, 1, 0.18, -0.26, 0.32, 1.38, -0.64, -0.34, 0.24, 0.34, 0);
  pushSweptWingSide(v, -1, 0.18, -0.26, 0.32, 1.38, -0.64, -0.34, 0.24, 0.34, 0);

  // Swept horizontal tail stabilizers
  pushSweptWingSide(v, 1, 0.12, -1.10, -0.78, 0.58, -1.24, -1.04, 0.28, 0.34, 0);
  pushSweptWingSide(v, -1, 0.12, -1.10, -0.78, 0.58, -1.24, -1.04, 0.28, 0.34, 0);

  // Vertical tail fin stabilizer
  pushTaperedBox(v, -0.05, 0.05, -1.14, -0.66, 0.46, -0.03, 0.03, -1.24, -0.94, 0.98, 0);

  // Navigation wingtip & tail strobes (partTag = 2)
  pushBox(v, 1.34, 1.42, -0.58, -0.40, 0.27, 0.34, 2);
  pushBox(v, -1.42, -1.34, -0.58, -0.40, 0.27, 0.34, 2);

  return new Float32Array(v);
}

/**
 * Builds static interleaved vertex buffers (`[px, py, pz, nx, ny, nz, partTag]`)
 * for any of the 5 sculpted architectural 3D crafts.
 */
export function buildCraftMeshData(archetype: CraftArchetype): CraftMeshData {
  let vertices: Float32Array;
  switch (archetype) {
    case 'BEACON':
      vertices = buildBeaconChevronMesh();
      break;
    case 'TRANSIT':
      vertices = buildAerodynamicTransitMesh();
      break;
    case 'RAIL':
      vertices = buildArticulatedRailMesh();
      break;
    case 'SUBWAY':
      vertices = buildSubwayGhostBeaconMesh();
      break;
    case 'AIRCRAFT':
      vertices = buildAircraftMesh();
      break;
  }
  return {
    archetype,
    vertices,
    vertexCount: vertices.length / CRAFT_VERTEX_STRIDE_FLOATS,
  };
}

// ---------- WebGL2 Shaders (GLSL ES 3.00, Premultiplied Alpha) ----------

const CRAFT_VS_SRC = `#version 300 es
layout(location = 0) in vec3 a_pos;
layout(location = 1) in vec3 a_normal;
layout(location = 2) in float a_part;

uniform mat4 u_mvp;
uniform vec3 u_basisR;
uniform vec3 u_basisF;
uniform vec3 u_basisU;

out vec3 v_worldNormal;
out vec3 v_localNormal;
out float v_part;

void main() {
  v_worldNormal = normalize(
    a_normal.x * u_basisR +
    a_normal.y * u_basisF +
    a_normal.z * u_basisU
  );
  v_localNormal = a_normal;
  v_part = a_part;
  gl_Position = u_mvp * vec4(a_pos, 1.0);
}
`;

const CRAFT_FS_SRC = `#version 300 es
precision highp float;

in vec3 v_worldNormal;
in vec3 v_localNormal;
in float v_part;

uniform vec3 u_sunDir;
uniform vec3 u_sunColor;
uniform vec3 u_ambientColor;
uniform vec3 u_baseColor;
uniform float u_alpha;
uniform float u_brakeIntensity;
uniform float u_nightFactor;
uniform float u_passMode; // 0.0 = standard lit craft, 1.0 = occluded X-Ray rim

out vec4 fragColor;

void main() {
  vec3 N = normalize(v_worldNormal);

  if (u_passMode > 0.5) {
    // Pass 3: Subtle occluded X-Ray beacon silhouette when hidden behind tall 3D buildings
    float rim = 1.0 - abs(N.z) * 0.55;
    vec3 xrayCol = mix(u_baseColor, vec3(0.92, 0.97, 1.0), 0.35) * (0.75 + 0.35 * rim);
    float a = u_alpha;
    fragColor = vec4(xrayCol * a, a);
    return;
  }

  vec3 L = normalize(u_sunDir);
  float ndotl = max(dot(N, L), 0.0);
  // Subtle sky-to-ground hemisphere fill so shaded side reads crisp & architectural
  float hemi = 0.5 + 0.5 * clamp(N.z, -1.0, 1.0);
  vec3 lighting = u_ambientColor * (0.58 + 0.42 * hemi) + u_sunColor * (ndotl * 0.92);

  vec3 col;
  float alpha = u_alpha;

  if (v_part < 0.5) {
    // Primary architectural craft body
    col = u_baseColor * lighting;
    // Crisp specular ridge highlight on beveled top faces
    float topSheen = pow(max(N.z, 0.0), 5.0) * 0.16;
    col += u_sunColor * topSheen;
  } else if (v_part < 1.5) {
    // Dark smoked architectural glass canopy / hardware
    vec3 glassBase = vec3(0.08, 0.11, 0.16);
    float skyReflect = pow(max(N.z * 0.7 + ndotl * 0.3, 0.0), 3.0) * 0.34;
    col = glassBase * lighting + mix(vec3(0.42, 0.66, 0.92), u_sunColor, 0.5) * skyReflect;
  } else if (v_part < 2.5) {
    // Front headlight / dorsal beacon emitter (emissive cool white)
    col = mix(vec3(0.88, 0.95, 1.0), vec3(1.0, 0.99, 0.95), 0.5) * (0.95 + 0.25 * u_nightFactor);
  } else if (v_part < 3.5) {
    // Emissive crimson rear brake bar driven by real deceleration (dv/dt)
    vec3 tailIdle = vec3(0.48, 0.08, 0.11) * (0.7 + 0.35 * u_nightFactor);
    vec3 tailFlare = vec3(1.0, 0.18, 0.24) * 1.25;
    col = mix(tailIdle, tailFlare, clamp(u_brakeIntensity, 0.0, 1.0));
  } else {
    // Warm illuminated side window strips (tram / train rail pods)
    vec3 winDay = vec3(0.18, 0.24, 0.32) * lighting;
    vec3 winNight = vec3(1.0, 0.84, 0.56) * 1.05;
    col = mix(winDay, winNight, 0.32 + 0.68 * u_nightFactor);
  }

  col = clamp(col, 0.0, 1.0);
  // Premultiplied alpha output matching MapLibre's gl.ONE, gl.ONE_MINUS_SRC_ALPHA
  fragColor = vec4(col * alpha, alpha);
}
`;

const GROUND_FX_VS_SRC = `#version 300 es
layout(location = 0) in vec2 a_uv;

uniform mat4 u_mvp;
uniform vec2 u_quadHalfExtent;
uniform float u_quadOffsetY;
uniform float u_quadZ;

out vec2 v_uv;

void main() {
  v_uv = a_uv;
  vec3 pos = vec3(
    a_uv.x * u_quadHalfExtent.x,
    a_uv.y * u_quadHalfExtent.y + u_quadOffsetY,
    u_quadZ
  );
  gl_Position = u_mvp * vec4(pos, 1.0);
}
`;

const GROUND_FX_FS_SRC = `#version 300 es
precision highp float;

in vec2 v_uv;

uniform float u_fxMode; // 0 = contact shadow, 1 = twin headlight cones, 2 = cadence ring
uniform vec3 u_color;
uniform float u_alpha;
uniform float u_phase;

out vec4 fragColor;

void main() {
  if (u_fxMode < 0.5) {
    // Soft radial elliptical ground contact shadow
    float d2 = dot(v_uv, v_uv);
    if (d2 > 1.0) discard;
    float a = exp(-d2 * 3.4) * (1.0 - d2) * u_alpha;
    fragColor = vec4(u_color * a, a);
    return;
  }

  if (u_fxMode < 1.5) {
    // Twin volumetric translucent headlight cones projecting forward on the street
    // v_uv.y in [-1..1] -> forward t in [0..1]
    float t = clamp(v_uv.y * 0.5 + 0.5, 0.0, 1.0);
    if (t <= 0.001) discard;
    float spread = 0.24 + t * 0.56;
    float leftDist = abs(v_uv.x + (0.20 + t * 0.14)) / spread;
    float rightDist = abs(v_uv.x - (0.20 + t * 0.14)) / spread;
    float beamL = exp(-leftDist * leftDist * 2.8);
    float beamR = exp(-rightDist * rightDist * 2.8);
    float beam = clamp(beamL + beamR, 0.0, 1.25);
    float longitudinal = smoothstep(0.0, 0.08, t) * pow(1.0 - t, 1.55);
    float a = clamp(beam * longitudinal * u_alpha, 0.0, 0.65);
    vec3 col = mix(u_color, vec3(1.0, 0.98, 0.92), 0.55);
    fragColor = vec4(col * a, a);
    return;
  }

  // Animated walking/running ground cadence ring
  float r = length(v_uv);
  if (r > 1.0) discard;
  float ringRadius = 0.32 + u_phase * 0.62;
  float band = exp(-pow((r - ringRadius) * 14.0, 2.0));
  float inner = exp(-pow((r - 0.38) * 16.0, 2.0)) * 0.45;
  float fade = (1.0 - u_phase) * 0.85;
  float a = clamp((band * fade + inner) * u_alpha, 0.0, 0.85);
  fragColor = vec4(u_color * a, a);
}
`;

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  src: string
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function linkProgram(
  gl: WebGL2RenderingContext,
  vsSrc: string,
  fsSrc: string
): WebGLProgram | null {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    return null;
  }
  const prog = gl.createProgram();
  if (!prog) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return null;
  }
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteProgram(prog);
    return null;
  }
  return prog;
}

interface GpuMeshHandle {
  buffer: WebGLBuffer;
  vao: WebGLVertexArrayObject | null;
  vertexCount: number;
}

/**
 * Pure WebGL2 Depth-Tested 3D Craft Layer (`id: 'chronomap-3d-crafts'`,
 * `renderingMode: '3d'`) — Zero Three.js Bloat, Zero Per-Frame Allocations:
 * - Renders all 5 sculpted architectural crafts + Chrono-Ghost rival in a single
 *   MapLibre WebGL2 render pass sharing the hardware depth buffer with 3D buildings.
 * - Pass 1: Ground contact shadow, cadence ring & night volumetric headlight cones.
 * - Pass 2: Solid depth-tested 3D craft with real-time directional sun lighting.
 * - Pass 3: Subtle occluded X-Ray rim (`gl.GREATER`, `alpha: 0.22`) behind blocks.
 */
export class Craft3DWebGLLayer implements maplibregl.CustomLayerInterface {
  public readonly id = CRAFT_3D_LAYER_ID;
  public readonly type = 'custom' as const;
  public readonly renderingMode = '3d' as const;

  private map: maplibregl.Map | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private contextLost = false;
  private onContextLostBound: ((e: Event) => void) | null = null;
  private onContextRestoredBound: (() => void) | null = null;

  // Programs & uniform locations
  private craftProgram: WebGLProgram | null = null;
  private uMvpLoc: WebGLUniformLocation | null = null;
  private uBasisRLoc: WebGLUniformLocation | null = null;
  private uBasisFLoc: WebGLUniformLocation | null = null;
  private uBasisULoc: WebGLUniformLocation | null = null;
  private uSunDirLoc: WebGLUniformLocation | null = null;
  private uSunColorLoc: WebGLUniformLocation | null = null;
  private uAmbientColorLoc: WebGLUniformLocation | null = null;
  private uBaseColorLoc: WebGLUniformLocation | null = null;
  private uAlphaLoc: WebGLUniformLocation | null = null;
  private uBrakeLoc: WebGLUniformLocation | null = null;
  private uNightLoc: WebGLUniformLocation | null = null;
  private uPassModeLoc: WebGLUniformLocation | null = null;

  private fxProgram: WebGLProgram | null = null;
  private uFxMvpLoc: WebGLUniformLocation | null = null;
  private uFxHalfExtentLoc: WebGLUniformLocation | null = null;
  private uFxOffsetYLoc: WebGLUniformLocation | null = null;
  private uFxZLoc: WebGLUniformLocation | null = null;
  private uFxModeLoc: WebGLUniformLocation | null = null;
  private uFxColorLoc: WebGLUniformLocation | null = null;
  private uFxAlphaLoc: WebGLUniformLocation | null = null;
  private uFxPhaseLoc: WebGLUniformLocation | null = null;

  // Static GPU mesh registry (uploaded ONCE in onAdd)
  private meshes = new Map<CraftArchetype, GpuMeshHandle>();
  private quadBuffer: WebGLBuffer | null = null;
  private quadVao: WebGLVertexArrayObject | null = null;

  // Pre-allocated mutable state structs (strictly ZERO allocations inside RAF / render)
  private readonly pose: CraftPoseInput = {
    visible: false,
    lng: 0,
    lat: 0,
    altitudeM: 0,
    bearingDeg: 0,
    rollDeg: 0,
    pitchDeg: 0,
    mode: 'WALKING',
    subtype: 'WALKING',
    isSubway: false,
    brakeIntensity: 0,
    speedKmh: 0,
    enable3D: true,
    enabled3DCrafts: true,
    mapStyle: 'DARK',
    solarDarkness: 0.85,
    nowPerfMs: 0,
    ghostVisible: false,
    ghostLng: 0,
    ghostLat: 0,
    ghostBearingDeg: 0,
    ghostMode: 'WALKING',
    ghostProfile: 'OFF',
    ghostOvertakeShimmer: 0,
  };

  private ghostOvertakeStartMs = -10_000;

  // Pre-allocated typed-array math scratchpad (ZERO allocations per frame)
  private readonly modelMat = new Float32Array(16);
  private readonly mvpMat = new Float32Array(16);
  private readonly basisR = new Float32Array(3);
  private readonly basisF = new Float32Array(3);
  private readonly basisU = new Float32Array(3);
  private readonly sunDir = new Float32Array([0.45, -0.55, 0.70]);
  private readonly sunColor = new Float32Array([0.96, 0.95, 0.92]);
  private readonly ambientColor = new Float32Array([0.36, 0.42, 0.54]);
  private readonly bodyColor = new Float32Array([0.22, 0.74, 0.97]);
  private readonly ghostColor = new Float32Array([0.96, 0.62, 0.04]);

  /**
   * Updates live player + Chrono-Ghost pose in-place (zero allocations).
   */
  public updatePose(
    next: CraftPoseInput,
    triggerRepaint = false
  ): void {
    const p = this.pose;
    p.visible = next.visible;
    p.lng = next.lng;
    p.lat = next.lat;
    p.altitudeM = next.altitudeM;
    p.bearingDeg = next.bearingDeg;
    p.rollDeg = next.rollDeg;
    p.pitchDeg = next.pitchDeg;
    p.mode = next.mode;
    p.subtype = next.subtype;
    p.isSubway = next.isSubway;
    p.brakeIntensity = clamp(next.brakeIntensity, 0, 1);
    p.speedKmh = next.speedKmh;
    p.enable3D = next.enable3D;
    p.enabled3DCrafts = next.enabled3DCrafts;
    p.mapStyle = next.mapStyle;
    p.solarDarkness = clamp(next.solarDarkness, 0, 1);
    p.nowPerfMs = next.nowPerfMs;

    p.ghostVisible = next.ghostVisible;
    p.ghostLng = next.ghostLng;
    p.ghostLat = next.ghostLat;
    p.ghostBearingDeg = next.ghostBearingDeg;
    p.ghostMode = next.ghostMode;
    p.ghostProfile = next.ghostProfile;
    p.ghostOvertakeShimmer = clamp(next.ghostOvertakeShimmer, 0, 1);

    if (triggerRepaint && (p.visible || p.ghostVisible)) {
      this.map?.triggerRepaint();
    }
  }

  public triggerGhostOvertakeShimmer(nowPerfMs: number): void {
    this.ghostOvertakeStartMs = nowPerfMs;
  }

  /**
   * Updates real-time directional sunlight vector & sky tint from `solarAtmosphere.ts`
   * so every 3D craft facet matches the surrounding 3D buildings' exact lighting angle.
   */
  public setSunLighting(input: CraftSunLightingInput): void {
    computeSunDirectionVecInPlace(
      this.sunDir,
      input.azimuthDeg,
      input.elevationDeg
    );
    hexToRgbNorm(input.lightColorHex, this.sunColor);
    const intensity = clamp(
      Number.isFinite(input.lightIntensity) ? input.lightIntensity : 0.72,
      0.28,
      1.15
    );
    this.sunColor[0] *= intensity;
    this.sunColor[1] *= intensity;
    this.sunColor[2] *= intensity;

    const d = clamp(Number.isFinite(input.darkness) ? input.darkness : 0, 0, 1);
    // Cool slate moonlight ambient at night, crisp warm sky fill by day
    this.ambientColor[0] = 0.44 * (1 - d) + 0.24 * d;
    this.ambientColor[1] = 0.47 * (1 - d) + 0.28 * d;
    this.ambientColor[2] = 0.52 * (1 - d) + 0.40 * d;
  }

  public getCurrentPose(): Readonly<CraftPoseInput> {
    return this.pose;
  }

  public onAdd(map: maplibregl.Map, gl: WebGL2RenderingContext): void {
    this.map = map;
    this.gl = gl;
    this.contextLost = false;

    const canvas = typeof map.getCanvas === 'function' ? map.getCanvas() : null;
    if (canvas && !this.onContextLostBound) {
      this.onContextLostBound = (e: Event) => {
        e.preventDefault?.();
        this.contextLost = true;
        this.craftProgram = null;
        this.fxProgram = null;
        this.meshes.clear();
        this.quadBuffer = null;
        this.quadVao = null;
      };
      this.onContextRestoredBound = () => {
        this.contextLost = false;
        if (this.gl) {
          this.initGpuResources(this.gl);
          this.map?.triggerRepaint();
        }
      };
      canvas.addEventListener('webglcontextlost', this.onContextLostBound, false);
      canvas.addEventListener('webglcontextrestored', this.onContextRestoredBound, false);
    }

    this.initGpuResources(gl);
  }

  private initGpuResources(gl: WebGL2RenderingContext): void {
    this.disposeGpuResources(gl);

    const craftProg = linkProgram(gl, CRAFT_VS_SRC, CRAFT_FS_SRC);
    if (craftProg) {
      this.craftProgram = craftProg;
      this.uMvpLoc = gl.getUniformLocation(craftProg, 'u_mvp');
      this.uBasisRLoc = gl.getUniformLocation(craftProg, 'u_basisR');
      this.uBasisFLoc = gl.getUniformLocation(craftProg, 'u_basisF');
      this.uBasisULoc = gl.getUniformLocation(craftProg, 'u_basisU');
      this.uSunDirLoc = gl.getUniformLocation(craftProg, 'u_sunDir');
      this.uSunColorLoc = gl.getUniformLocation(craftProg, 'u_sunColor');
      this.uAmbientColorLoc = gl.getUniformLocation(craftProg, 'u_ambientColor');
      this.uBaseColorLoc = gl.getUniformLocation(craftProg, 'u_baseColor');
      this.uAlphaLoc = gl.getUniformLocation(craftProg, 'u_alpha');
      this.uBrakeLoc = gl.getUniformLocation(craftProg, 'u_brakeIntensity');
      this.uNightLoc = gl.getUniformLocation(craftProg, 'u_nightFactor');
      this.uPassModeLoc = gl.getUniformLocation(craftProg, 'u_passMode');
    }

    const fxProg = linkProgram(gl, GROUND_FX_VS_SRC, GROUND_FX_FS_SRC);
    if (fxProg) {
      this.fxProgram = fxProg;
      this.uFxMvpLoc = gl.getUniformLocation(fxProg, 'u_mvp');
      this.uFxHalfExtentLoc = gl.getUniformLocation(fxProg, 'u_quadHalfExtent');
      this.uFxOffsetYLoc = gl.getUniformLocation(fxProg, 'u_quadOffsetY');
      this.uFxZLoc = gl.getUniformLocation(fxProg, 'u_quadZ');
      this.uFxModeLoc = gl.getUniformLocation(fxProg, 'u_fxMode');
      this.uFxColorLoc = gl.getUniformLocation(fxProg, 'u_color');
      this.uFxAlphaLoc = gl.getUniformLocation(fxProg, 'u_alpha');
      this.uFxPhaseLoc = gl.getUniformLocation(fxProg, 'u_phase');
    }

    const strideBytes = CRAFT_VERTEX_STRIDE_FLOATS * 4;
    const hasVao = typeof gl.createVertexArray === 'function';

    // Pre-build and upload all 5 procedural craft VBOs ONCE
    for (let i = 0; i < ALL_CRAFT_ARCHETYPES.length; i++) {
      const archetype = ALL_CRAFT_ARCHETYPES[i];
      const mesh = buildCraftMeshData(archetype);
      const buffer = gl.createBuffer();
      if (!buffer) continue;

      const vao = hasVao ? gl.createVertexArray() : null;
      if (vao) gl.bindVertexArray(vao);

      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.STATIC_DRAW);

      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, strideBytes, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 3, gl.FLOAT, false, strideBytes, 3 * 4);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 1, gl.FLOAT, false, strideBytes, 6 * 4);

      if (vao) gl.bindVertexArray(null);
      this.meshes.set(archetype, {
        buffer,
        vao,
        vertexCount: mesh.vertexCount,
      });
    }

    // Static unit quad for ground contact shadows, cadence rings & headlight cones
    const quadVerts = new Float32Array([
      -1, -1, 1, -1, 1, 1,
      -1, -1, 1, 1, -1, 1,
    ]);
    const qb = gl.createBuffer();
    if (qb) {
      const qVao = hasVao ? gl.createVertexArray() : null;
      if (qVao) gl.bindVertexArray(qVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, qb);
      gl.bufferData(gl.ARRAY_BUFFER, quadVerts, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      if (qVao) gl.bindVertexArray(null);
      this.quadBuffer = qb;
      this.quadVao = qVao;
    }
  }

  private disposeGpuResources(gl: WebGL2RenderingContext): void {
    const hasDeleteVao = typeof gl.deleteVertexArray === 'function';
    for (const handle of this.meshes.values()) {
      gl.deleteBuffer(handle.buffer);
      if (handle.vao && hasDeleteVao) gl.deleteVertexArray(handle.vao);
    }
    this.meshes.clear();

    if (this.quadBuffer) {
      gl.deleteBuffer(this.quadBuffer);
      this.quadBuffer = null;
    }
    if (this.quadVao && hasDeleteVao) {
      gl.deleteVertexArray(this.quadVao);
      this.quadVao = null;
    }
    if (this.craftProgram) {
      gl.deleteProgram(this.craftProgram);
      this.craftProgram = null;
    }
    if (this.fxProgram) {
      gl.deleteProgram(this.fxProgram);
      this.fxProgram = null;
    }
  }

  public onRemove(map: maplibregl.Map, gl: WebGL2RenderingContext): void {
    const canvas = typeof map?.getCanvas === 'function' ? map.getCanvas() : null;
    if (canvas) {
      if (this.onContextLostBound) {
        canvas.removeEventListener('webglcontextlost', this.onContextLostBound);
      }
      if (this.onContextRestoredBound) {
        canvas.removeEventListener('webglcontextrestored', this.onContextRestoredBound);
      }
    }
    this.onContextLostBound = null;
    this.onContextRestoredBound = null;
    this.disposeGpuResources(gl);
    this.gl = null;
    this.map = null;
  }

  private bindMesh(gl: WebGL2RenderingContext, handle: GpuMeshHandle): void {
    if (handle.vao && typeof gl.bindVertexArray === 'function') {
      gl.bindVertexArray(handle.vao);
      return;
    }
    const strideBytes = CRAFT_VERTEX_STRIDE_FLOATS * 4;
    gl.bindBuffer(gl.ARRAY_BUFFER, handle.buffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, strideBytes, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, strideBytes, 3 * 4);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, strideBytes, 6 * 4);
  }

  private bindQuad(gl: WebGL2RenderingContext): void {
    if (this.quadVao && typeof gl.bindVertexArray === 'function') {
      gl.bindVertexArray(this.quadVao);
      return;
    }
    if (!this.quadBuffer) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  }

  private resolveBodyColorInPlace(
    archetype: CraftArchetype,
    mode: TransportMode,
    mapStyle: MapStyleId
  ): void {
    if (archetype === 'SUBWAY') {
      // Translucent cyan/violet subterranean beacon
      this.bodyColor[0] = 0.24;
      this.bodyColor[1] = 0.78;
      this.bodyColor[2] = 0.96;
      return;
    }
    if (archetype === 'AIRCRAFT') {
      this.bodyColor[0] = 0.93;
      this.bodyColor[1] = 0.96;
      this.bodyColor[2] = 0.99;
      return;
    }
    if (mapStyle === 'clay') {
      this.bodyColor[0] = 0.14;
      this.bodyColor[1] = 0.16;
      this.bodyColor[2] = 0.20;
      return;
    }
    const modeHex = MODE_COLORS[mode === 'STILL' ? 'WALKING' : mode] ?? '#38BDF8';
    hexToRgbNorm(modeHex, this.bodyColor);
    // Keep architectural body slightly brighter/crisper under directional light
    this.bodyColor[0] = Math.min(1, this.bodyColor[0] * 0.75 + 0.24);
    this.bodyColor[1] = Math.min(1, this.bodyColor[1] * 0.75 + 0.24);
    this.bodyColor[2] = Math.min(1, this.bodyColor[2] * 0.75 + 0.24);
  }

  public render(
    gl: WebGL2RenderingContext,
    options: maplibregl.CustomRenderMethodInput
  ): void {
    if (this.contextLost || !this.craftProgram || !this.fxProgram) return;
    const p = this.pose;
    if (!p.visible && !p.ghostVisible) return;

    const mainMatrix =
      options &&
      typeof options === 'object' &&
      'defaultProjectionData' in options &&
      options.defaultProjectionData?.mainMatrix
        ? options.defaultProjectionData.mainMatrix
        : (options as unknown as Float32Array | number[]);
    if (!mainMatrix) return;

    const zoom =
      this.map && typeof this.map.getZoom === 'function' ? this.map.getZoom() : 15.0;
    const isNightHeadlights =
      p.mapStyle === 'DARK' ||
      p.mapStyle === 'lidar' ||
      (p.mapStyle === 'DYNAMIC' && p.solarDarkness >= 0.42);
    const nightFactor = isNightHeadlights
      ? p.mapStyle === 'DYNAMIC'
        ? clamp((p.solarDarkness - 0.3) / 0.6, 0.35, 1.0)
        : 1.0
      : 0.0;

    // Premultiplied alpha blending matching MapLibre's pipeline
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);

    // 1. Render Active Player Craft (Pass 1: Ground FX, Pass 2: Solid 3D, Pass 3: X-Ray Rim)
    if (p.visible && Number.isFinite(p.lng) && Number.isFinite(p.lat)) {
      const archetype = resolveCraftArchetype(
        p.mode,
        p.subtype,
        p.isSubway,
        p.enabled3DCrafts
      );
      const mesh = this.meshes.get(archetype);
      if (mesh) {
        const scaleMeters = computeCraftScaleMeters(zoom, archetype);
        const elevationM =
          archetype === 'AIRCRAFT'
            ? Math.max(48, p.altitudeM)
            : archetype === 'SUBWAY'
              ? 6.0
              : 0.3;

        const merc = maplibregl.MercatorCoordinate.fromLngLat(
          [p.lng, p.lat],
          elevationM
        );
        const mercGround = maplibregl.MercatorCoordinate.fromLngLat(
          [p.lng, p.lat],
          0.25
        );
        const meterScale = merc.meterInMercatorCoordinateUnits();

        // ----- Pass 1: Ground Contact Shadow, Cadence Ring & Night Headlight Cones -----
        gl.useProgram(this.fxProgram);
        gl.depthMask(false);
        gl.disable(gl.CULL_FACE);
        this.bindQuad(gl);

        // Ground matrix (flat on street, zero roll/pitch)
        writeCraftModelMatrixInPlace(
          this.modelMat,
          mercGround.x,
          mercGround.y,
          mercGround.z,
          meterScale,
          scaleMeters,
          p.bearingDeg,
          0,
          0
        );
        multiplyMat4InPlace(this.mvpMat, mainMatrix, this.modelMat);
        gl.uniformMatrix4fv(this.uFxMvpLoc, false, this.mvpMat);

        // 1a. Soft radial ground contact shadow quad (z = 0.25m)
        const shadowSpread = archetype === 'AIRCRAFT' ? 1.85 : archetype === 'RAIL' ? 1.65 : 1.35;
        gl.uniform2f(this.uFxHalfExtentLoc, shadowSpread, shadowSpread * 1.25);
        gl.uniform1f(this.uFxOffsetYLoc, 0.0);
        gl.uniform1f(this.uFxZLoc, 0.0);
        gl.uniform1f(this.uFxModeLoc, 0.0);
        gl.uniform3f(this.uFxColorLoc, 0.02, 0.03, 0.05);
        gl.uniform1f(
          this.uFxAlphaLoc,
          archetype === 'AIRCRAFT' ? 0.26 : archetype === 'SUBWAY' ? 0.22 : 0.48
        );
        gl.uniform1f(this.uFxPhaseLoc, 0.0);
        gl.drawArrays(gl.TRIANGLES, 0, 6);

        // 1b. Walking / Running animated ground cadence ring
        if (archetype === 'BEACON' && p.mode !== 'STILL') {
          const cadenceSpeed = p.subtype === 'RUNNING' ? 0.0022 : 0.0014;
          const phase = (p.nowPerfMs * cadenceSpeed) % 1.0;
          this.resolveBodyColorInPlace(archetype, p.mode, p.mapStyle);
          gl.uniform2f(this.uFxHalfExtentLoc, 1.85, 1.85);
          gl.uniform1f(this.uFxOffsetYLoc, 0.0);
          gl.uniform1f(this.uFxZLoc, 0.04);
          gl.uniform1f(this.uFxModeLoc, 2.0);
          gl.uniform3f(
            this.uFxColorLoc,
            this.bodyColor[0],
            this.bodyColor[1],
            this.bodyColor[2]
          );
          gl.uniform1f(this.uFxAlphaLoc, 0.62);
          gl.uniform1f(this.uFxPhaseLoc, phase);
          gl.drawArrays(gl.TRIANGLES, 0, 6);
        }

        // 1c. Twin volumetric translucent headlight cones in Night / Dynamic dusk-night / LiDAR
        if (
          nightFactor > 0.05 &&
          (archetype === 'TRANSIT' || archetype === 'RAIL')
        ) {
          gl.uniform2f(this.uFxHalfExtentLoc, 1.55, 2.65);
          gl.uniform1f(this.uFxOffsetYLoc, 3.4);
          gl.uniform1f(this.uFxZLoc, 0.08);
          gl.uniform1f(this.uFxModeLoc, 1.0);
          if (p.mapStyle === 'lidar') {
            gl.uniform3f(this.uFxColorLoc, 0.22, 0.85, 0.98);
          } else {
            gl.uniform3f(this.uFxColorLoc, 0.98, 0.94, 0.82);
          }
          gl.uniform1f(this.uFxAlphaLoc, 0.42 * nightFactor);
          gl.uniform1f(this.uFxPhaseLoc, 0.0);
          gl.drawArrays(gl.TRIANGLES, 0, 6);
        }

        // ----- Pass 2: Solid Depth-Tested 3D Craft (True Building Occlusion) -----
        const appliedRoll =
          archetype === 'TRANSIT' || archetype === 'AIRCRAFT' ? p.rollDeg : 0;
        const appliedPitch = archetype === 'AIRCRAFT' ? p.pitchDeg : 0;

        writeCraftModelMatrixInPlace(
          this.modelMat,
          merc.x,
          merc.y,
          merc.z,
          meterScale,
          scaleMeters,
          p.bearingDeg,
          appliedRoll,
          appliedPitch,
          this.basisR,
          this.basisF,
          this.basisU
        );
        multiplyMat4InPlace(this.mvpMat, mainMatrix, this.modelMat);

        this.resolveBodyColorInPlace(archetype, p.mode, p.mapStyle);
        const craftAlpha = archetype === 'SUBWAY' ? 0.58 : 0.99;

        gl.useProgram(this.craftProgram);
        gl.uniformMatrix4fv(this.uMvpLoc, false, this.mvpMat);
        gl.uniform3fv(this.uBasisRLoc, this.basisR);
        gl.uniform3fv(this.uBasisFLoc, this.basisF);
        gl.uniform3fv(this.uBasisULoc, this.basisU);
        gl.uniform3fv(this.uSunDirLoc, this.sunDir);
        gl.uniform3fv(this.uSunColorLoc, this.sunColor);
        gl.uniform3fv(this.uAmbientColorLoc, this.ambientColor);
        gl.uniform3fv(this.uBaseColorLoc, this.bodyColor);
        gl.uniform1f(this.uAlphaLoc, craftAlpha);
        gl.uniform1f(this.uBrakeLoc, p.brakeIntensity);
        gl.uniform1f(this.uNightLoc, nightFactor);
        gl.uniform1f(this.uPassModeLoc, 0.0);

        gl.enable(gl.CULL_FACE);
        gl.cullFace(gl.BACK);
        gl.depthFunc(gl.LEQUAL);
        gl.depthMask(archetype !== 'SUBWAY');
        this.bindMesh(gl, mesh);
        gl.drawArrays(gl.TRIANGLES, 0, mesh.vertexCount);

        // ----- Pass 3: Subtle Occluded X-Ray Rim Behind 3D Buildings (alpha: 0.22) -----
        if (p.enable3D && archetype !== 'AIRCRAFT') {
          gl.depthFunc(gl.GREATER);
          gl.depthMask(false);
          gl.uniform1f(this.uPassModeLoc, 1.0);
          gl.uniform1f(this.uAlphaLoc, 0.22);
          gl.drawArrays(gl.TRIANGLES, 0, mesh.vertexCount);
        }
      }
    }

    // 2. Render Active Chrono-Ghost Rival Craft (Same Single WebGL2 Pass, Translucent Amber/Violet)
    if (p.ghostVisible && Number.isFinite(p.ghostLng) && Number.isFinite(p.ghostLat)) {
      const ghostArchetype = resolveCraftArchetype(
        p.ghostMode,
        p.ghostMode === 'TRANSIT' ? 'TRAM' : p.ghostMode === 'DRIVING' ? 'DRIVING' : 'WALKING',
        false,
        p.enabled3DCrafts
      );
      const ghostMesh = this.meshes.get(ghostArchetype) ?? this.meshes.get('BEACON');
      if (ghostMesh) {
        const ghostScaleM = computeCraftScaleMeters(zoom, ghostArchetype) * 0.96;
        const gMerc = maplibregl.MercatorCoordinate.fromLngLat(
          [p.ghostLng, p.ghostLat],
          0.45
        );
        const gMeterScale = gMerc.meterInMercatorCoordinateUnits();

        writeCraftModelMatrixInPlace(
          this.modelMat,
          gMerc.x,
          gMerc.y,
          gMerc.z,
          gMeterScale,
          ghostScaleM,
          p.ghostBearingDeg,
          0,
          0,
          this.basisR,
          this.basisF,
          this.basisU
        );
        multiplyMat4InPlace(this.mvpMat, mainMatrix, this.modelMat);

        const shimmerElapsed = p.nowPerfMs - this.ghostOvertakeStartMs;
        const shimmerBoost =
          shimmerElapsed >= 0 && shimmerElapsed < 850
            ? Math.sin((shimmerElapsed / 850) * Math.PI) * 0.24
            : p.ghostOvertakeShimmer * 0.24;

        if (p.ghostProfile === 'BEST') {
          // Translucent amber rival glass tint
          this.ghostColor[0] = 0.98;
          this.ghostColor[1] = 0.68;
          this.ghostColor[2] = 0.14;
        } else {
          // Translucent violet glass tint for AVG / PREV rival
          this.ghostColor[0] = 0.68;
          this.ghostColor[1] = 0.50;
          this.ghostColor[2] = 0.98;
        }

        gl.useProgram(this.craftProgram);
        gl.uniformMatrix4fv(this.uMvpLoc, false, this.mvpMat);
        gl.uniform3fv(this.uBasisRLoc, this.basisR);
        gl.uniform3fv(this.uBasisFLoc, this.basisF);
        gl.uniform3fv(this.uBasisULoc, this.basisU);
        gl.uniform3fv(this.uSunDirLoc, this.sunDir);
        gl.uniform3fv(this.uSunColorLoc, this.sunColor);
        gl.uniform3fv(this.uAmbientColorLoc, this.ambientColor);
        gl.uniform3fv(this.uBaseColorLoc, this.ghostColor);
        gl.uniform1f(this.uAlphaLoc, clamp(0.52 + shimmerBoost, 0.45, 0.78));
        gl.uniform1f(this.uBrakeLoc, 0.0);
        gl.uniform1f(this.uNightLoc, nightFactor);
        gl.uniform1f(this.uPassModeLoc, 0.0);

        gl.enable(gl.CULL_FACE);
        gl.cullFace(gl.BACK);
        gl.depthFunc(gl.LEQUAL);
        gl.depthMask(false);
        this.bindMesh(gl, ghostMesh);
        gl.drawArrays(gl.TRIANGLES, 0, ghostMesh.vertexCount);
      }
    }

    // Cleanly restore WebGL2 state before returning to MapLibre
    if (typeof gl.bindVertexArray === 'function') {
      gl.bindVertexArray(null);
    }
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.disable(gl.CULL_FACE);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }
}
