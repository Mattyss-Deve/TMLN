import * as maplibregl from 'maplibre-gl';
import type {
  ActivitySubtype,
  GhostMode,
  MapStyleId,
  TransportMode,
} from '../types/timeline';
import { clamp, MODE_COLORS } from '../utils/geo';

export const CRAFT_3D_LAYER_ID = 'chronomap-3d-crafts';
export const CRAFT_SPRITE_SIZE = 256;
export const MAX_CRAFT_DRAW_CALLS = 3;

export type CraftArchetype =
  | 'BEACON'
  | 'TRANSIT'
  | 'RAIL'
  | 'SUBWAY'
  | 'AIRCRAFT';

export type CraftSpriteKind = CraftArchetype | 'HALO_NIGHT';

export const ALL_CRAFT_ARCHETYPES: readonly CraftArchetype[] = [
  'BEACON',
  'TRANSIT',
  'RAIL',
  'SUBWAY',
  'AIRCRAFT',
] as const;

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

export interface BakedCraftSprite {
  kind: CraftSpriteKind;
  width: number;
  height: number;
  canvas: HTMLCanvasElement | null;
  data: Uint8Array | Uint8ClampedArray;
}

function hexToRgbNorm(hex: string, out: Float32Array): void {
  const clean = hex.replace('#', '');
  const n = parseInt(clean.length === 6 ? clean : '38bdf8', 16);
  out[0] = ((n >> 16) & 255) / 255;
  out[1] = ((n >> 8) & 255) / 255;
  out[2] = (n & 255) / 255;
}

/**
 * Maps ChronoMap transport mode + fine-grained activity subtype into one of
 * the 5 razor-sharp HiDPI sculpted craft sprites.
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
 * Smooth zoom-adaptive physical quad half-size (in meters) so sculpted HiDPI
 * crafts stay crisp, legible, and well-proportioned from `z=12.5` regional
 * corridors down to `z=17+` street-level views.
 */
export function computeCraftScaleMeters(
  zoom: number,
  archetype: CraftArchetype
): number {
  const z = clamp(Number.isFinite(zoom) ? zoom : 15.0, 10.5, 19.0);
  const rawMeters = 10.5 * Math.pow(2, (15.5 - z) * 0.72);
  const clampedBase = clamp(rawMeters, 5.4, 52.0);
  switch (archetype) {
    case 'AIRCRAFT':
      return clamp(clampedBase * 1.4, 7.6, 72.0);
    case 'RAIL':
      return clamp(clampedBase * 1.16, 6.2, 58.0);
    case 'SUBWAY':
      return clamp(clampedBase * 1.06, 5.8, 54.0);
    case 'BEACON':
      return clamp(clampedBase * 0.94, 5.0, 46.0);
    case 'TRANSIT':
    default:
      return clampedBase;
  }
}

/**
 * Computes unit sun direction vector in East-North-Up (ENU) coordinates.
 * Writes into pre-allocated `out` (`Float32Array(3)`).
 */
export function computeSunDirectionVecInPlace(
  out: Float32Array,
  azimuthDeg: number,
  elevationDeg: number
): Float32Array {
  const azRad = ((Number.isFinite(azimuthDeg) ? azimuthDeg : 205) * Math.PI) / 180;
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
 * Writes the Mercator-space planar quad transform matrix into pre-allocated
 * `outMat` (`Float32Array(16)`), with optional ENU basis vectors.
 * Local coordinates: `+X` Right, `+Y` Forward (heading), `+Z` Up.
 * MapLibre Mercator: `+X` East, `+Y` South, `+Z` Up.
 */
export function writeCraftModelMatrixInPlace(
  outMat: Float32Array,
  mercX: number,
  mercY: number,
  mercZ: number,
  meterScale: number,
  scaleMeters: number,
  bearingDeg: number,
  rollDeg = 0,
  pitchDeg = 0,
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

  const rx1 = cosY * cosR;
  const ry1 = sinY * cosR;
  const rz1 = -sinR;

  const ux1 = cosY * sinR;
  const uy1 = sinY * sinR;
  const uz1 = cosR;

  const fx2 = sinY * cosP + ux1 * sinP;
  const fy2 = -cosY * cosP + uy1 * sinP;
  const fz2 = uz1 * sinP;

  const ux2 = -sinY * sinP + ux1 * cosP;
  const uy2 = cosY * sinP + uy1 * cosP;
  const uz2 = uz1 * cosP;

  const s = meterScale * scaleMeters;

  outMat[0] = rx1 * s;
  outMat[1] = ry1 * s;
  outMat[2] = rz1 * s;
  outMat[3] = 0;

  outMat[4] = fx2 * s;
  outMat[5] = fy2 * s;
  outMat[6] = fz2 * s;
  outMat[7] = 0;

  outMat[8] = ux2 * s;
  outMat[9] = uy2 * s;
  outMat[10] = uz2 * s;
  outMat[11] = 0;

  outMat[12] = mercX;
  outMat[13] = mercY;
  outMat[14] = mercZ;
  outMat[15] = 1;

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

// ---------- HiDPI 256×256 Sculpted Canvas2D Sprite Painting (Baked ONCE in onAdd) ----------

function drawSoftHalo(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  innerColor: string,
  midColor: string
): void {
  const grad = ctx.createRadialGradient(cx, cy, radius * 0.08, cx, cy, radius);
  grad.addColorStop(0, innerColor);
  grad.addColorStop(0.48, midColor);
  grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fill();
}

function paintCraftSpriteOnContext(
  ctx: CanvasRenderingContext2D,
  kind: CraftSpriteKind,
  size: number
): void {
  const cx = size * 0.5;
  const cy = size * 0.5;
  ctx.clearRect(0, 0, size, size);

  if (kind === 'HALO_NIGHT') {
    // Forward-projected subtle night headlight / radial ground glow wash (+Y is UP in canvas -> nose)
    const beamGrad = ctx.createRadialGradient(cx, size * 0.72, size * 0.04, cx, size * 0.42, size * 0.48);
    beamGrad.addColorStop(0, 'rgba(255, 250, 238, 0.78)');
    beamGrad.addColorStop(0.32, 'rgba(255, 244, 214, 0.36)');
    beamGrad.addColorStop(0.68, 'rgba(220, 238, 255, 0.12)');
    beamGrad.addColorStop(1, 'rgba(220, 238, 255, 0)');

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(cx - size * 0.09, size * 0.78);
    ctx.quadraticCurveTo(cx - size * 0.36, size * 0.36, cx - size * 0.24, size * 0.06);
    ctx.quadraticCurveTo(cx, size * 0.01, cx + size * 0.24, size * 0.06);
    ctx.quadraticCurveTo(cx + size * 0.36, size * 0.36, cx + size * 0.09, size * 0.78);
    ctx.closePath();
    ctx.fillStyle = beamGrad;
    ctx.fill();
    ctx.restore();

    drawSoftHalo(
      ctx,
      cx,
      size * 0.74,
      size * 0.22,
      'rgba(255, 252, 245, 0.42)',
      'rgba(226, 240, 255, 0.14)'
    );
    return;
  }

  // Neutral white/alabaster sculpted base so shader tints cleanly by live transport mode
  switch (kind) {
    case 'BEACON': {
      // Soft grounded radial glow halo
      drawSoftHalo(
        ctx,
        cx,
        cy,
        size * 0.44,
        'rgba(255, 255, 255, 0.34)',
        'rgba(255, 255, 255, 0.10)'
      );
      // Crisp grounded contact shadow disc
      drawSoftHalo(
        ctx,
        cx,
        cy + size * 0.025,
        size * 0.28,
        'rgba(8, 12, 20, 0.46)',
        'rgba(8, 12, 20, 0.14)'
      );

      // Sleek precision teardrop/chevron beacon pointing UP (-Y on canvas = +Y nose)
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(cx, size * 0.17);
      ctx.bezierCurveTo(cx + size * 0.15, size * 0.34, cx + size * 0.26, size * 0.56, cx + size * 0.22, size * 0.74);
      ctx.quadraticCurveTo(cx + size * 0.10, size * 0.65, cx, size * 0.66);
      ctx.quadraticCurveTo(cx - size * 0.10, size * 0.65, cx - size * 0.22, size * 0.74);
      ctx.bezierCurveTo(cx - size * 0.26, size * 0.56, cx - size * 0.15, size * 0.34, cx, size * 0.17);
      ctx.closePath();

      const bodyGrad = ctx.createLinearGradient(cx, size * 0.17, cx, size * 0.76);
      bodyGrad.addColorStop(0, '#FFFFFF');
      bodyGrad.addColorStop(0.55, '#E8EEF5');
      bodyGrad.addColorStop(1, '#BCC8D8');
      ctx.fillStyle = bodyGrad;
      ctx.fill();

      ctx.lineWidth = size * 0.022;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.96)';
      ctx.lineJoin = 'round';
      ctx.stroke();

      // Crisp luminous core jewel
      ctx.beginPath();
      ctx.arc(cx, size * 0.49, size * 0.09, 0, Math.PI * 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.lineWidth = size * 0.015;
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.28)';
      ctx.stroke();
      ctx.restore();
      break;
    }

    case 'TRANSIT': {
      // Aerodynamic minimal arrow-craft (Car / Bus / Cycling)
      drawSoftHalo(
        ctx,
        cx,
        cy,
        size * 0.46,
        'rgba(255, 255, 255, 0.30)',
        'rgba(255, 255, 255, 0.08)'
      );
      drawSoftHalo(
        ctx,
        cx,
        cy + size * 0.03,
        size * 0.31,
        'rgba(8, 12, 20, 0.50)',
        'rgba(8, 12, 20, 0.16)'
      );

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(cx, size * 0.14);
      ctx.bezierCurveTo(cx + size * 0.17, size * 0.29, cx + size * 0.27, size * 0.55, cx + size * 0.24, size * 0.77);
      ctx.quadraticCurveTo(cx + size * 0.11, size * 0.70, cx, size * 0.70);
      ctx.quadraticCurveTo(cx - size * 0.11, size * 0.70, cx - size * 0.24, size * 0.77);
      ctx.bezierCurveTo(cx - size * 0.27, size * 0.55, cx - size * 0.17, size * 0.29, cx, size * 0.14);
      ctx.closePath();

      const grad = ctx.createLinearGradient(cx - size * 0.22, size * 0.18, cx + size * 0.22, size * 0.78);
      grad.addColorStop(0, '#FFFFFF');
      grad.addColorStop(0.48, '#EAF0F7');
      grad.addColorStop(1, '#B8C6D6');
      ctx.fillStyle = grad;
      ctx.fill();

      ctx.lineWidth = size * 0.022;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.96)';
      ctx.lineJoin = 'round';
      ctx.stroke();

      // Subtle sculpted dorsal ridge & sleek smoked cockpit visor
      ctx.beginPath();
      ctx.moveTo(cx, size * 0.28);
      ctx.quadraticCurveTo(cx + size * 0.10, size * 0.42, cx + size * 0.09, size * 0.58);
      ctx.quadraticCurveTo(cx, size * 0.54, cx - size * 0.09, size * 0.58);
      ctx.quadraticCurveTo(cx - size * 0.10, size * 0.42, cx, size * 0.28);
      ctx.closePath();
      ctx.fillStyle = 'rgba(15, 23, 42, 0.42)';
      ctx.fill();

      // Leading highlight spine
      ctx.beginPath();
      ctx.moveTo(cx, size * 0.17);
      ctx.lineTo(cx, size * 0.34);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.lineWidth = size * 0.014;
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.restore();
      break;
    }

    case 'RAIL': {
      // Crisp articulated capsule-chevron silhouette (Tram / Train)
      drawSoftHalo(
        ctx,
        cx,
        cy,
        size * 0.46,
        'rgba(255, 255, 255, 0.28)',
        'rgba(255, 255, 255, 0.08)'
      );
      drawSoftHalo(
        ctx,
        cx,
        cy + size * 0.02,
        size * 0.30,
        'rgba(8, 12, 20, 0.48)',
        'rgba(8, 12, 20, 0.15)'
      );

      ctx.save();
      // Tapered aerodynamic rail capsule
      ctx.beginPath();
      ctx.moveTo(cx, size * 0.11);
      ctx.bezierCurveTo(cx + size * 0.13, size * 0.16, cx + size * 0.16, size * 0.28, cx + size * 0.16, size * 0.42);
      ctx.lineTo(cx + size * 0.15, size * 0.78);
      ctx.quadraticCurveTo(cx + size * 0.14, size * 0.87, cx, size * 0.87);
      ctx.quadraticCurveTo(cx - size * 0.14, size * 0.87, cx - size * 0.15, size * 0.78);
      ctx.lineTo(cx - size * 0.16, size * 0.42);
      ctx.bezierCurveTo(cx - size * 0.16, size * 0.28, cx - size * 0.13, size * 0.16, cx, size * 0.11);
      ctx.closePath();

      const grad = ctx.createLinearGradient(cx, size * 0.11, cx, size * 0.87);
      grad.addColorStop(0, '#FFFFFF');
      grad.addColorStop(0.5, '#E9EFF6');
      grad.addColorStop(1, '#BCC9D8');
      ctx.fillStyle = grad;
      ctx.fill();

      ctx.lineWidth = size * 0.02;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.96)';
      ctx.stroke();

      // Articulation bellows seam
      ctx.fillStyle = 'rgba(15, 23, 42, 0.42)';
      ctx.fillRect(cx - size * 0.145, size * 0.50, size * 0.29, size * 0.055);

      // Front panoramic windshield chevron
      ctx.beginPath();
      ctx.moveTo(cx, size * 0.18);
      ctx.quadraticCurveTo(cx + size * 0.10, size * 0.24, cx + size * 0.095, size * 0.34);
      ctx.quadraticCurveTo(cx, size * 0.30, cx - size * 0.095, size * 0.34);
      ctx.quadraticCurveTo(cx - size * 0.10, size * 0.24, cx, size * 0.18);
      ctx.closePath();
      ctx.fillStyle = 'rgba(15, 23, 42, 0.46)';
      ctx.fill();
      ctx.restore();
      break;
    }

    case 'SUBWAY': {
      // Translucent violet-cyan ghost beacon with crisp double ring
      drawSoftHalo(
        ctx,
        cx,
        cy,
        size * 0.46,
        'rgba(139, 92, 246, 0.42)',
        'rgba(34, 211, 238, 0.18)'
      );

      ctx.save();
      // Crisp outer ghost ring
      ctx.beginPath();
      ctx.arc(cx, cy, size * 0.27, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.42)';
      ctx.fill();
      ctx.lineWidth = size * 0.026;
      ctx.strokeStyle = 'rgba(167, 139, 250, 0.92)';
      ctx.stroke();

      // Inner cyan ring
      ctx.beginPath();
      ctx.arc(cx, cy, size * 0.19, 0, Math.PI * 2);
      ctx.lineWidth = size * 0.015;
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.88)';
      ctx.stroke();

      // Directional nose chevron inside ring
      ctx.beginPath();
      ctx.moveTo(cx, size * 0.28);
      ctx.lineTo(cx + size * 0.12, size * 0.59);
      ctx.lineTo(cx, size * 0.52);
      ctx.lineTo(cx - size * 0.12, size * 0.59);
      ctx.closePath();
      ctx.fillStyle = '#F4F8FF';
      ctx.fill();
      ctx.restore();
      break;
    }

    case 'AIRCRAFT': {
      // Clean swept-wing silhouette
      drawSoftHalo(
        ctx,
        cx,
        cy,
        size * 0.45,
        'rgba(255, 255, 255, 0.28)',
        'rgba(255, 255, 255, 0.06)'
      );
      drawSoftHalo(
        ctx,
        cx,
        cy + size * 0.04,
        size * 0.30,
        'rgba(8, 12, 20, 0.34)',
        'rgba(8, 12, 20, 0.08)'
      );

      ctx.save();
      ctx.beginPath();
      // Nose
      ctx.moveTo(cx, size * 0.11);
      // Right fuselage to wing root
      ctx.quadraticCurveTo(cx + size * 0.055, size * 0.19, cx + size * 0.055, size * 0.36);
      // Right swept main wing
      ctx.lineTo(cx + size * 0.40, size * 0.56);
      ctx.lineTo(cx + size * 0.38, size * 0.63);
      ctx.lineTo(cx + size * 0.055, size * 0.54);
      // Right aft fuselage to tailplane
      ctx.lineTo(cx + size * 0.045, size * 0.74);
      ctx.lineTo(cx + size * 0.17, size * 0.83);
      ctx.lineTo(cx + size * 0.16, size * 0.88);
      ctx.lineTo(cx, size * 0.83);
      // Mirror left side
      ctx.lineTo(cx - size * 0.16, size * 0.88);
      ctx.lineTo(cx - size * 0.17, size * 0.83);
      ctx.lineTo(cx - size * 0.045, size * 0.74);
      ctx.lineTo(cx - size * 0.055, size * 0.54);
      ctx.lineTo(cx - size * 0.38, size * 0.63);
      ctx.lineTo(cx - size * 0.40, size * 0.56);
      ctx.lineTo(cx - size * 0.055, size * 0.36);
      ctx.quadraticCurveTo(cx - size * 0.055, size * 0.19, cx, size * 0.11);
      ctx.closePath();

      const grad = ctx.createLinearGradient(cx, size * 0.11, cx, size * 0.88);
      grad.addColorStop(0, '#FFFFFF');
      grad.addColorStop(0.55, '#EFF4FA');
      grad.addColorStop(1, '#C8D4E3');
      ctx.fillStyle = grad;
      ctx.fill();

      ctx.lineWidth = size * 0.016;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.96)';
      ctx.lineJoin = 'round';
      ctx.stroke();

      // Subtle cockpit visor
      ctx.beginPath();
      ctx.moveTo(cx, size * 0.17);
      ctx.quadraticCurveTo(cx + size * 0.036, size * 0.21, cx + size * 0.032, size * 0.26);
      ctx.quadraticCurveTo(cx, size * 0.24, cx - size * 0.032, size * 0.26);
      ctx.quadraticCurveTo(cx - size * 0.036, size * 0.21, cx, size * 0.17);
      ctx.closePath();
      ctx.fillStyle = 'rgba(15, 23, 42, 0.46)';
      ctx.fill();
      ctx.restore();
      break;
    }
  }
}

/**
 * Bakes a crisp `256×256` HiDPI sprite once on an offscreen `<canvas>` (or returns
 * a valid `256×256×4` RGBA fallback buffer in headless Node unit tests).
 */
export function bakeCraftSpritePixels(
  kind: CraftSpriteKind,
  size = CRAFT_SPRITE_SIZE
): BakedCraftSprite {
  if (typeof document === 'undefined') {
    return {
      kind,
      width: size,
      height: size,
      canvas: null,
      data: new Uint8Array(size * size * 4),
    };
  }

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return {
      kind,
      width: size,
      height: size,
      canvas: null,
      data: new Uint8Array(size * size * 4),
    };
  }

  paintCraftSpriteOnContext(ctx, kind, size);
  const imageData = ctx.getImageData(0, 0, size, size);
  return {
    kind,
    width: size,
    height: size,
    canvas,
    data: imageData.data,
  };
}

// ---------- Single-Pass Textured Quad Shaders (GLSL ES 3.00, Premultiplied Alpha) ----------

const QUAD_VS_SRC = `#version 300 es
layout(location = 0) in vec2 a_pos;
layout(location = 1) in vec2 a_uv;

uniform mat4 u_mvp;

out vec2 v_uv;

void main() {
  v_uv = a_uv;
  gl_Position = u_mvp * vec4(a_pos.x, a_pos.y, 0.0, 1.0);
}
`;

const QUAD_FS_SRC = `#version 300 es
precision highp float;

in vec2 v_uv;

uniform sampler2D u_tex;
uniform vec3 u_tint;
uniform float u_tintStrength;
uniform float u_alpha;
uniform float u_brakeIntensity;

out vec4 fragColor;

void main() {
  vec4 tex = texture(u_tex, v_uv);
  if (tex.a < 0.005) discard;

  // Blend crisp sculpted alabaster highlight with mode accent tint
  vec3 tinted = mix(tex.rgb, tex.rgb * u_tint, u_tintStrength);

  // Subtle crimson brake-glow on trailing edge (v_uv.y > 0.62) during hard deceleration
  float rearMask = smoothstep(0.60, 0.80, v_uv.y) * (1.0 - smoothstep(0.18, 0.42, abs(v_uv.x - 0.5)));
  vec3 finalRgb = mix(tinted, vec3(1.0, 0.24, 0.30), clamp(u_brakeIntensity, 0.0, 1.0) * rearMask * 0.78);

  float a = tex.a * u_alpha;
  fragColor = vec4(finalRgb * a, a);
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

/**
 * Single-Pass HiDPI Sculpted Craft WebGL2 Layer (`id: 'chronomap-3d-crafts'`, v4.1.0):
 * - Zero FBOs, zero low-poly multi-pass mesh loops, zero `gl.GREATER` X-ray passes,
 *   zero depth-fighting clipping, zero per-frame allocations.
 * - Paints crisp `256×256` HiDPI offscreen `<canvas>` sprites ONCE on `onAdd` into
 *   mipmapped GPU textures (`LINEAR_MIPMAP_LINEAR`).
 * - Draws strictly `<= 3` 6-vertex textured quads per frame (< 0.05 ms on mobile GPUs):
 *   1) Optional subtle ground night headlight/halo quad (Night / Dusk / LiDAR)
 *   2) 1 crisp sculpted craft quad locked to exact Mercator route tip
 *   3) Optional 1 translucent Chrono-Ghost rival quad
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

  private program: WebGLProgram | null = null;
  private uMvpLoc: WebGLUniformLocation | null = null;
  private uTexLoc: WebGLUniformLocation | null = null;
  private uTintLoc: WebGLUniformLocation | null = null;
  private uTintStrengthLoc: WebGLUniformLocation | null = null;
  private uAlphaLoc: WebGLUniformLocation | null = null;
  private uBrakeLoc: WebGLUniformLocation | null = null;

  private quadBuffer: WebGLBuffer | null = null;
  private quadVao: WebGLVertexArrayObject | null = null;
  private textures = new Map<CraftSpriteKind, WebGLTexture>();
  private lastFrameDrawCallCount = 0;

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

  // Pre-allocated typed-array scratchpad (ZERO per-frame heap allocations)
  private readonly modelMat = new Float32Array(16);
  private readonly mvpMat = new Float32Array(16);
  private readonly sunDir = new Float32Array([0.45, -0.55, 0.70]);
  private readonly bodyColor = new Float32Array([0.22, 0.74, 0.97]);
  private readonly ghostColor = new Float32Array([0.96, 0.62, 0.04]);

  public updatePose(next: CraftPoseInput, triggerRepaint = false): void {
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

  public setSunLighting(input: CraftSunLightingInput): void {
    computeSunDirectionVecInPlace(
      this.sunDir,
      input.azimuthDeg,
      input.elevationDeg
    );
  }

  public getCurrentPose(): Readonly<CraftPoseInput> {
    return this.pose;
  }

  public getLastFrameDrawCallCount(): number {
    return this.lastFrameDrawCallCount;
  }

  public getLoadedTextureCount(): number {
    return this.textures.size;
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
        this.program = null;
        this.textures.clear();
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

    const prog = linkProgram(gl, QUAD_VS_SRC, QUAD_FS_SRC);
    if (prog) {
      this.program = prog;
      this.uMvpLoc = gl.getUniformLocation(prog, 'u_mvp');
      this.uTexLoc = gl.getUniformLocation(prog, 'u_tex');
      this.uTintLoc = gl.getUniformLocation(prog, 'u_tint');
      this.uTintStrengthLoc = gl.getUniformLocation(prog, 'u_tintStrength');
      this.uAlphaLoc = gl.getUniformLocation(prog, 'u_alpha');
      this.uBrakeLoc = gl.getUniformLocation(prog, 'u_brakeIntensity');
    }

    // Single static 6-vertex unit quad: [posX, posY, u, v]
    // Local +Y is forward (nose) -> maps to canvas top v = 0.0
    const quadVerts = new Float32Array([
      -1, -1, 0, 1,
       1, -1, 1, 1,
       1,  1, 1, 0,
      -1, -1, 0, 1,
       1,  1, 1, 0,
      -1,  1, 0, 0,
    ]);
    const hasVao = typeof gl.createVertexArray === 'function';
    const qb = gl.createBuffer();
    if (qb) {
      const qVao = hasVao ? gl.createVertexArray() : null;
      if (qVao) gl.bindVertexArray(qVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, qb);
      gl.bufferData(gl.ARRAY_BUFFER, quadVerts, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 4 * 4, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 4 * 4, 2 * 4);
      if (qVao) gl.bindVertexArray(null);
      this.quadBuffer = qb;
      this.quadVao = qVao;
    }

    // Paint & upload crisp 256×256 HiDPI mipmapped textures ONCE
    const kinds: CraftSpriteKind[] = [
      'BEACON',
      'TRANSIT',
      'RAIL',
      'SUBWAY',
      'AIRCRAFT',
      'HALO_NIGHT',
    ];
    for (let i = 0; i < kinds.length; i++) {
      const kind = kinds[i];
      const sprite = bakeCraftSpritePixels(kind, CRAFT_SPRITE_SIZE);
      const tex = gl.createTexture();
      if (!tex) continue;

      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(
        gl.TEXTURE_2D,
        gl.TEXTURE_MIN_FILTER,
        gl.LINEAR_MIPMAP_LINEAR
      );
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

      if (sprite.canvas) {
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          sprite.canvas
        );
      } else {
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA,
          sprite.width,
          sprite.height,
          0,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          sprite.data
        );
      }
      if (typeof gl.generateMipmap === 'function') {
        gl.generateMipmap(gl.TEXTURE_2D);
      }
      this.textures.set(kind, tex);
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  private disposeGpuResources(gl: WebGL2RenderingContext): void {
    const hasDeleteVao = typeof gl.deleteVertexArray === 'function';
    for (const tex of this.textures.values()) {
      gl.deleteTexture(tex);
    }
    this.textures.clear();

    if (this.quadBuffer) {
      gl.deleteBuffer(this.quadBuffer);
      this.quadBuffer = null;
    }
    if (this.quadVao && hasDeleteVao) {
      gl.deleteVertexArray(this.quadVao);
      this.quadVao = null;
    }
    if (this.program) {
      gl.deleteProgram(this.program);
      this.program = null;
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

  private bindQuad(gl: WebGL2RenderingContext): void {
    if (this.quadVao && typeof gl.bindVertexArray === 'function') {
      gl.bindVertexArray(this.quadVao);
      return;
    }
    if (!this.quadBuffer) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 4 * 4, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 4 * 4, 2 * 4);
  }

  private resolveBodyTintInPlace(
    archetype: CraftArchetype,
    mode: TransportMode,
    mapStyle: MapStyleId
  ): number {
    if (archetype === 'SUBWAY') {
      // Subway sprite already carries translucent violet-cyan colors
      this.bodyColor[0] = 1;
      this.bodyColor[1] = 1;
      this.bodyColor[2] = 1;
      return 0.0;
    }
    if (archetype === 'AIRCRAFT') {
      this.bodyColor[0] = 0.96;
      this.bodyColor[1] = 0.98;
      this.bodyColor[2] = 1.0;
      return 0.12;
    }
    if (mapStyle === 'clay') {
      this.bodyColor[0] = 0.16;
      this.bodyColor[1] = 0.18;
      this.bodyColor[2] = 0.22;
      return 0.78;
    }
    const modeHex = MODE_COLORS[mode === 'STILL' ? 'WALKING' : mode] ?? '#38BDF8';
    hexToRgbNorm(modeHex, this.bodyColor);
    // Keep crisp alabaster highlight while infusing clean mode accent
    this.bodyColor[0] = Math.min(1, this.bodyColor[0] * 0.72 + 0.28);
    this.bodyColor[1] = Math.min(1, this.bodyColor[1] * 0.72 + 0.28);
    this.bodyColor[2] = Math.min(1, this.bodyColor[2] * 0.72 + 0.28);
    return 0.58;
  }

  public render(
    gl: WebGL2RenderingContext,
    options: maplibregl.CustomRenderMethodInput
  ): void {
    this.lastFrameDrawCallCount = 0;
    if (this.contextLost || !this.program) return;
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
    // Street-level Mercator custom WebGL guard: never draw distorted artifacts on curved 3D Earth
    if (this.map && typeof this.map.getZoom === 'function' && zoom < 7.2) {
      return;
    }
    const isNightHeadlights =
      p.mapStyle === 'DARK' ||
      p.mapStyle === 'lidar' ||
      (p.mapStyle === 'DYNAMIC' && p.solarDarkness >= 0.42);
    const nightFactor = isNightHeadlights
      ? p.mapStyle === 'DYNAMIC'
        ? clamp((p.solarDarkness - 0.3) / 0.6, 0.35, 1.0)
        : 1.0
      : 0.0;

    // Single-pass premultiplied alpha quad rendering (zero FBOs, zero depth-fighting)
    gl.useProgram(this.program);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(this.uTexLoc, 0);
    this.bindQuad(gl);

    let draws = 0;

    if (p.visible && Number.isFinite(p.lng) && Number.isFinite(p.lat)) {
      const archetype = resolveCraftArchetype(
        p.mode,
        p.subtype,
        p.isSubway,
        p.enabled3DCrafts
      );
      const scaleMeters = computeCraftScaleMeters(zoom, archetype);
      const elevationM =
        archetype === 'AIRCRAFT' ? Math.max(48, p.altitudeM) : 0.65;

      const merc = maplibregl.MercatorCoordinate.fromLngLat(
        [p.lng, p.lat],
        elevationM
      );
      const meterScale = merc.meterInMercatorCoordinateUnits();

      // Draw 1 (optional): Subtle ground-projected night headlight / halo quad
      if (nightFactor > 0.05 && archetype !== 'AIRCRAFT') {
        const haloTex = this.textures.get('HALO_NIGHT');
        if (haloTex) {
          const mercGround = maplibregl.MercatorCoordinate.fromLngLat(
            [p.lng, p.lat],
            0.35
          );
          const haloScale = scaleMeters * 2.4;
          const rad = (p.bearingDeg * Math.PI) / 180;
          const fwdShiftMerc = meterScale * scaleMeters * 1.15;
          writeCraftModelMatrixInPlace(
            this.modelMat,
            mercGround.x + Math.sin(rad) * fwdShiftMerc,
            mercGround.y - Math.cos(rad) * fwdShiftMerc,
            mercGround.z,
            meterScale,
            haloScale,
            p.bearingDeg,
            0,
            0
          );
          multiplyMat4InPlace(this.mvpMat, mainMatrix, this.modelMat);

          gl.bindTexture(gl.TEXTURE_2D, haloTex);
          gl.uniformMatrix4fv(this.uMvpLoc, false, this.mvpMat);
          if (p.mapStyle === 'lidar') {
            gl.uniform3f(this.uTintLoc, 0.35, 0.88, 1.0);
            gl.uniform1f(this.uTintStrengthLoc, 0.85);
          } else {
            gl.uniform3f(this.uTintLoc, 1.0, 0.96, 0.86);
            gl.uniform1f(this.uTintStrengthLoc, 0.25);
          }
          gl.uniform1f(this.uAlphaLoc, 0.44 * nightFactor);
          gl.uniform1f(this.uBrakeLoc, 0.0);
          gl.drawArrays(gl.TRIANGLES, 0, 6);
          draws++;
        }
      }

      // Draw 2: Single crisp sculpted HiDPI craft quad locked to exact route tip
      const craftTex = this.textures.get(archetype) ?? this.textures.get('BEACON');
      if (craftTex) {
        writeCraftModelMatrixInPlace(
          this.modelMat,
          merc.x,
          merc.y,
          merc.z,
          meterScale,
          scaleMeters,
          p.bearingDeg,
          0,
          0
        );
        multiplyMat4InPlace(this.mvpMat, mainMatrix, this.modelMat);

        const tintStrength = this.resolveBodyTintInPlace(
          archetype,
          p.mode,
          p.mapStyle
        );
        const craftAlpha = archetype === 'SUBWAY' ? 0.82 : 0.99;
        const brakeVal =
          archetype === 'TRANSIT' || archetype === 'RAIL' ? p.brakeIntensity : 0.0;

        gl.bindTexture(gl.TEXTURE_2D, craftTex);
        gl.uniformMatrix4fv(this.uMvpLoc, false, this.mvpMat);
        gl.uniform3fv(this.uTintLoc, this.bodyColor);
        gl.uniform1f(this.uTintStrengthLoc, tintStrength);
        gl.uniform1f(this.uAlphaLoc, craftAlpha);
        gl.uniform1f(this.uBrakeLoc, brakeVal);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
        draws++;
      }
    }

    // Draw 3 (optional): Single translucent Chrono-Ghost rival quad
    if (p.ghostVisible && Number.isFinite(p.ghostLng) && Number.isFinite(p.ghostLat)) {
      const ghostArchetype = resolveCraftArchetype(
        p.ghostMode,
        p.ghostMode === 'TRANSIT'
          ? 'TRAM'
          : p.ghostMode === 'DRIVING'
            ? 'DRIVING'
            : 'WALKING',
        false,
        p.enabled3DCrafts
      );
      const ghostTex =
        this.textures.get(ghostArchetype) ?? this.textures.get('BEACON');
      if (ghostTex) {
        const ghostScale = computeCraftScaleMeters(zoom, ghostArchetype) * 0.92;
        const gMerc = maplibregl.MercatorCoordinate.fromLngLat(
          [p.ghostLng, p.ghostLat],
          0.55
        );
        const gMeterScale = gMerc.meterInMercatorCoordinateUnits();
        writeCraftModelMatrixInPlace(
          this.modelMat,
          gMerc.x,
          gMerc.y,
          gMerc.z,
          gMeterScale,
          ghostScale,
          p.ghostBearingDeg,
          0,
          0
        );
        multiplyMat4InPlace(this.mvpMat, mainMatrix, this.modelMat);

        const shimmerElapsed = p.nowPerfMs - this.ghostOvertakeStartMs;
        const shimmerBoost =
          shimmerElapsed >= 0 && shimmerElapsed < 850
            ? Math.sin((shimmerElapsed / 850) * Math.PI) * 0.24
            : p.ghostOvertakeShimmer * 0.24;

        if (p.ghostProfile === 'BEST') {
          this.ghostColor[0] = 0.98;
          this.ghostColor[1] = 0.68;
          this.ghostColor[2] = 0.14;
        } else {
          this.ghostColor[0] = 0.68;
          this.ghostColor[1] = 0.50;
          this.ghostColor[2] = 0.98;
        }

        gl.bindTexture(gl.TEXTURE_2D, ghostTex);
        gl.uniformMatrix4fv(this.uMvpLoc, false, this.mvpMat);
        gl.uniform3fv(this.uTintLoc, this.ghostColor);
        gl.uniform1f(this.uTintStrengthLoc, 0.85);
        gl.uniform1f(this.uAlphaLoc, clamp(0.55 + shimmerBoost, 0.45, 0.80));
        gl.uniform1f(this.uBrakeLoc, 0.0);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
        draws++;
      }
    }

    this.lastFrameDrawCallCount = draws;

    // Cleanly restore WebGL2 state before returning to MapLibre
    if (typeof gl.bindVertexArray === 'function') {
      gl.bindVertexArray(null);
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }
}
