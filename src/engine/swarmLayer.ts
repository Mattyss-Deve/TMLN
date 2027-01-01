import * as maplibregl from 'maplibre-gl';
import { clamp } from '../utils/geo';
import type { SwarmCraftPose } from './timeSwarmEngine';

const SWARM_MAX_DAYS = 7;
const SWARM_TAIL_SAMPLES = 16;

function lngToMercatorX(lng: number): number {
  return (lng + 180) / 360;
}

function latToMercatorY(lat: number): number {
  const c = clamp(lat, -85.05112878, 85.05112878);
  const sin = Math.sin((c * Math.PI) / 180);
  return 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI);
}

export const SWARM_ROUTES_SOURCE_ID = 'chronomap-swarm-routes';
export const SWARM_ROUTES_LAYER_ID = 'chronomap-swarm-routes-line';
export const SWARM_CRAFTS_LAYER_ID = 'chronomap-swarm-crafts';
export const SWARM_SPRITE_SIZE = 128;
export const SWARM_MAX_TAIL_POINTS = SWARM_MAX_DAYS * SWARM_TAIL_SAMPLES; // 7 * 16 = 112
export const SWARM_TAIL_STRIDE_FLOATS = 7; // x, y, r, g, b, alpha, size
export const SWARM_TAIL_VBO_BYTES =
  SWARM_MAX_TAIL_POINTS * SWARM_TAIL_STRIDE_FLOATS * 4; // 3,136 bytes (< 4 KB)
export const SWARM_MAX_CRAFT_VERTICES = SWARM_MAX_DAYS * 6; // 42 vertices
export const SWARM_CRAFT_STRIDE_FLOATS = 8; // x, y, u, v, r, g, b, alpha
export const SWARM_CRAFT_VBO_BYTES =
  SWARM_MAX_CRAFT_VERTICES * SWARM_CRAFT_STRIDE_FLOATS * 4; // 1,344 bytes

export interface BakedSwarmSprite {
  width: number;
  height: number;
  canvas: HTMLCanvasElement | null;
  data: Uint8Array | Uint8ClampedArray;
}

/**
 * Paints ONE crisp 128×128 monochrome alabaster sculpted chevron/beacon sprite
 * onto an offscreen `<canvas>` once in `onAdd(map, gl)`.
 */
export function bakeSwarmCraftSprite(
  size = SWARM_SPRITE_SIZE
): BakedSwarmSprite {
  if (typeof document === 'undefined') {
    return {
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
      width: size,
      height: size,
      canvas: null,
      data: new Uint8Array(size * size * 4),
    };
  }

  const cx = size * 0.5;
  const cy = size * 0.5;
  ctx.clearRect(0, 0, size, size);

  // Subtle grounded ambient halo
  const halo = ctx.createRadialGradient(cx, cy, size * 0.06, cx, cy, size * 0.45);
  halo.addColorStop(0, 'rgba(255, 255, 255, 0.34)');
  halo.addColorStop(0.55, 'rgba(255, 255, 255, 0.10)');
  halo.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.45, 0, Math.PI * 2);
  ctx.fill();

  // Soft contact shadow disc
  const shadow = ctx.createRadialGradient(
    cx,
    cy + size * 0.03,
    size * 0.04,
    cx,
    cy + size * 0.03,
    size * 0.31
  );
  shadow.addColorStop(0, 'rgba(9, 10, 12, 0.52)');
  shadow.addColorStop(0.65, 'rgba(9, 10, 12, 0.18)');
  shadow.addColorStop(1, 'rgba(9, 10, 12, 0)');
  ctx.fillStyle = shadow;
  ctx.beginPath();
  ctx.arc(cx, cy + size * 0.03, size * 0.31, 0, Math.PI * 2);
  ctx.fill();

  // Crisp monochrome alabaster sculpted chevron pointing UP (v = 0 nose)
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(cx, size * 0.14);
  ctx.bezierCurveTo(
    cx + size * 0.16,
    size * 0.32,
    cx + size * 0.27,
    size * 0.56,
    cx + size * 0.23,
    size * 0.78
  );
  ctx.quadraticCurveTo(cx + size * 0.10, size * 0.67, cx, size * 0.68);
  ctx.quadraticCurveTo(cx - size * 0.10, size * 0.67, cx - size * 0.23, size * 0.78);
  ctx.bezierCurveTo(
    cx - size * 0.27,
    size * 0.56,
    cx - size * 0.16,
    size * 0.32,
    cx,
    size * 0.14
  );
  ctx.closePath();

  const bodyGrad = ctx.createLinearGradient(cx, size * 0.14, cx, size * 0.78);
  bodyGrad.addColorStop(0, '#FFFFFF');
  bodyGrad.addColorStop(0.55, '#EEF2F7');
  bodyGrad.addColorStop(1, '#C5D0DF');
  ctx.fillStyle = bodyGrad;
  ctx.fill();

  ctx.lineWidth = size * 0.028;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.96)';
  ctx.lineJoin = 'round';
  ctx.stroke();

  // Crisp luminous center jewel
  ctx.beginPath();
  ctx.arc(cx, size * 0.49, size * 0.085, 0, Math.PI * 2);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.restore();

  const imageData = ctx.getImageData(0, 0, size, size);
  return {
    width: size,
    height: size,
    canvas,
    data: imageData.data,
  };
}

// ---------- Draw Call 1: Tapered Comet Trails (gl.POINTS) ----------

const TAIL_VS_SRC = `#version 300 es
layout(location = 0) in vec2 a_merc;
layout(location = 1) in vec3 a_color;
layout(location = 2) in float a_alpha;
layout(location = 3) in float a_size;

uniform mat4 u_matrix;
uniform float u_dpr;

out vec3 v_color;
out float v_alpha;

void main() {
  gl_Position = u_matrix * vec4(a_merc, 0.0, 1.0);
  gl_PointSize = clamp(a_size * u_dpr, 2.0, 24.0);
  v_color = a_color;
  v_alpha = a_alpha;
}
`;

const TAIL_FS_SRC = `#version 300 es
precision mediump float;

in vec3 v_color;
in float v_alpha;

out vec4 fragColor;

void main() {
  vec2 c = gl_PointCoord - vec2(0.5);
  float r2 = dot(c, c);
  if (r2 > 0.25) discard;
  float dist = sqrt(r2) * 2.0;
  float core = exp(-dist * dist * 5.4);
  float halo = smoothstep(1.0, 0.0, dist) * 0.55;
  float a = clamp((core + halo) * v_alpha, 0.0, 1.0);
  vec3 rgb = mix(v_color, vec3(1.0), core * 0.38);
  fragColor = vec4(rgb * a, a);
}
`;

// ---------- Draw Call 2: Crisp HiDPI Sculpted Crafts (Textured Quads) ----------

const CRAFT_VS_SRC = `#version 300 es
layout(location = 0) in vec2 a_merc;
layout(location = 1) in vec2 a_uv;
layout(location = 2) in vec3 a_color;
layout(location = 3) in float a_alpha;

uniform mat4 u_matrix;

out vec2 v_uv;
out vec3 v_color;
out float v_alpha;

void main() {
  gl_Position = u_matrix * vec4(a_merc, 0.0, 1.0);
  v_uv = a_uv;
  v_color = a_color;
  v_alpha = a_alpha;
}
`;

const CRAFT_FS_SRC = `#version 300 es
precision highp float;

in vec2 v_uv;
in vec3 v_color;
in float v_alpha;

uniform sampler2D u_tex;

out vec4 fragColor;

void main() {
  vec4 tex = texture(u_tex, v_uv);
  if (tex.a < 0.006) discard;
  // Preserve crisp alabaster highlight on bright sprite core while cleanly tinting body
  float lum = dot(tex.rgb, vec3(0.299, 0.587, 0.114));
  vec3 tinted = mix(tex.rgb * v_color, mix(v_color, vec3(1.0), 0.36), smoothstep(0.82, 0.99, lum));
  float a = tex.a * v_alpha;
  fragColor = vec4(tinted * a, a);
}
`;

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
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

function projectToMercator(
  lng: number,
  lat: number,
  out: { x: number; y: number; meterScale: number }
): void {
  if (
    typeof maplibregl?.MercatorCoordinate?.fromLngLat === 'function'
  ) {
    const mc = maplibregl.MercatorCoordinate.fromLngLat([lng, lat], 0);
    out.x = mc.x;
    out.y = mc.y;
    out.meterScale = mc.meterInMercatorCoordinateUnits();
    return;
  }
  out.x = lngToMercatorX(lng);
  out.y = latToMercatorY(lat);
  const cosLat = Math.max(0.15, Math.cos((lat * Math.PI) / 180));
  out.meterScale = 1 / (40_075_016.686 * cosLat);
}

/**
 * 2-Draw-Call WebGL2 Multi-Day Swarm Layer (`id: 'chronomap-swarm-crafts'`):
 * - Zero FBOs, zero GeoJSON updates per frame, strictly `0` draw calls when
 *   inactive or `map.getZoom() < 7.2`.
 * - Draw Call 1: Tapered comet trails (`gl.POINTS`) uploaded via `< 4 KB`
 *   `gl.bufferSubData` into a pre-allocated dynamic VBO.
 * - Draw Call 2: Up to `7` rotated, zoom-scaled, color-tinted HiDPI sculpted
 *   chevron quads (`<= 42` vertices) textured from ONE `128×128` sprite baked
 *   once in `onAdd`.
 */
export class SwarmCraftsWebGLLayer implements maplibregl.CustomLayerInterface {
  public readonly id = SWARM_CRAFTS_LAYER_ID;
  public readonly type = 'custom' as const;
  public readonly renderingMode = '2d' as const;

  private map: maplibregl.Map | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private contextLost = false;

  // Draw Call 1 resources (Tapered Comet Trails)
  private tailProgram: WebGLProgram | null = null;
  private tailVao: WebGLVertexArrayObject | null = null;
  private tailVbo: WebGLBuffer | null = null;
  private uTailMatrixLoc: WebGLUniformLocation | null = null;
  private uTailDprLoc: WebGLUniformLocation | null = null;

  // Draw Call 2 resources (Sculpted Crafts)
  private craftProgram: WebGLProgram | null = null;
  private craftVao: WebGLVertexArrayObject | null = null;
  private craftVbo: WebGLBuffer | null = null;
  private craftTexture: WebGLTexture | null = null;
  private uCraftMatrixLoc: WebGLUniformLocation | null = null;
  private uCraftTexLoc: WebGLUniformLocation | null = null;

  // Pre-allocated dynamic CPU staging buffers (ZERO allocations inside render)
  private readonly tailData = new Float32Array(
    SWARM_MAX_TAIL_POINTS * SWARM_TAIL_STRIDE_FLOATS
  );
  private readonly craftData = new Float32Array(
    SWARM_MAX_CRAFT_VERTICES * SWARM_CRAFT_STRIDE_FLOATS
  );
  private readonly mercScratch = { x: 0, y: 0, meterScale: 0 };

  private active = false;
  private dpr = 1.5;
  private posesRef: readonly SwarmCraftPose[] = [];
  private activePoseCount = 0;
  private focusedDayId: string | null = null;
  private lastFrameDrawCallCount = 0;

  private onContextLostBound: ((e: Event) => void) | null = null;
  private onContextRestoredBound: (() => void) | null = null;

  public setActive(active: boolean): void {
    const changed = this.active !== active;
    this.active = active;
    if (changed) {
      this.map?.triggerRepaint();
    }
  }

  public isActive(): boolean {
    return this.active;
  }

  public setDpr(dpr: number): void {
    this.dpr = clamp(Number.isFinite(dpr) ? dpr : 1.5, 1.0, 2.5);
  }

  public setFocusedDayId(dayId: string | null): void {
    if (this.focusedDayId === dayId) return;
    this.focusedDayId = dayId;
    if (this.active) {
      this.map?.triggerRepaint();
    }
  }

  /**
   * Binds pre-allocated pose pool without copying or allocating.
   */
  public setPoses(
    poses: readonly SwarmCraftPose[],
    count: number,
    triggerRepaint = true
  ): void {
    this.posesRef = poses;
    this.activePoseCount = clamp(count, 0, Math.min(SWARM_MAX_DAYS, poses.length));
    if (triggerRepaint && this.active) {
      this.map?.triggerRepaint();
    }
  }

  public getLastFrameDrawCallCount(): number {
    return this.lastFrameDrawCallCount;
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
        this.tailProgram = null;
        this.tailVao = null;
        this.tailVbo = null;
        this.craftProgram = null;
        this.craftVao = null;
        this.craftVbo = null;
        this.craftTexture = null;
      };
      this.onContextRestoredBound = () => {
        this.contextLost = false;
        if (this.gl) {
          this.initGpuResources(this.gl);
          if (this.active) {
            this.map?.triggerRepaint();
          }
        }
      };
      canvas.addEventListener('webglcontextlost', this.onContextLostBound, false);
      canvas.addEventListener(
        'webglcontextrestored',
        this.onContextRestoredBound,
        false
      );
    }

    this.initGpuResources(gl);
  }

  private initGpuResources(gl: WebGL2RenderingContext): void {
    this.disposeGpuResources(gl);

    const hasVao = typeof gl.createVertexArray === 'function';

    // 1. Tail program & pre-allocated < 4 KB dynamic VBO
    const tailProg = linkProgram(gl, TAIL_VS_SRC, TAIL_FS_SRC);
    if (tailProg) {
      this.tailProgram = tailProg;
      this.uTailMatrixLoc = gl.getUniformLocation(tailProg, 'u_matrix');
      this.uTailDprLoc = gl.getUniformLocation(tailProg, 'u_dpr');
      this.tailVao = hasVao ? gl.createVertexArray() : null;
      this.tailVbo = gl.createBuffer();

      if (this.tailVao && typeof gl.bindVertexArray === 'function') {
        gl.bindVertexArray(this.tailVao);
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.tailVbo);
      gl.bufferData(gl.ARRAY_BUFFER, SWARM_TAIL_VBO_BYTES, gl.DYNAMIC_DRAW);
      this.configureTailAttributes(gl);
      if (this.tailVao && typeof gl.bindVertexArray === 'function') {
        gl.bindVertexArray(null);
      }
    }

    // 2. Craft program, dynamic quad VBO (<= 42 vertices), & single 128x128 sprite texture
    const craftProg = linkProgram(gl, CRAFT_VS_SRC, CRAFT_FS_SRC);
    if (craftProg) {
      this.craftProgram = craftProg;
      this.uCraftMatrixLoc = gl.getUniformLocation(craftProg, 'u_matrix');
      this.uCraftTexLoc = gl.getUniformLocation(craftProg, 'u_tex');
      this.craftVao = hasVao ? gl.createVertexArray() : null;
      this.craftVbo = gl.createBuffer();

      if (this.craftVao && typeof gl.bindVertexArray === 'function') {
        gl.bindVertexArray(this.craftVao);
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.craftVbo);
      gl.bufferData(gl.ARRAY_BUFFER, SWARM_CRAFT_VBO_BYTES, gl.DYNAMIC_DRAW);
      this.configureCraftAttributes(gl);
      if (this.craftVao && typeof gl.bindVertexArray === 'function') {
        gl.bindVertexArray(null);
      }

      const sprite = bakeSwarmCraftSprite(SWARM_SPRITE_SIZE);
      const tex = gl.createTexture();
      if (tex) {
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
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.bindTexture(gl.TEXTURE_2D, null);
        this.craftTexture = tex;
      }
    }
  }

  private configureTailAttributes(gl: WebGL2RenderingContext): void {
    const stride = SWARM_TAIL_STRIDE_FLOATS * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 2 * 4);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, stride, 5 * 4);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, stride, 6 * 4);
  }

  private configureCraftAttributes(gl: WebGL2RenderingContext): void {
    const stride = SWARM_CRAFT_STRIDE_FLOATS * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stride, 2 * 4);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, stride, 4 * 4);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, stride, 7 * 4);
  }

  private disposeGpuResources(gl: WebGL2RenderingContext): void {
    if (this.tailVbo) {
      gl.deleteBuffer(this.tailVbo);
      this.tailVbo = null;
    }
    if (this.tailVao && typeof gl.deleteVertexArray === 'function') {
      gl.deleteVertexArray(this.tailVao);
      this.tailVao = null;
    }
    if (this.tailProgram) {
      gl.deleteProgram(this.tailProgram);
      this.tailProgram = null;
    }
    if (this.craftVbo) {
      gl.deleteBuffer(this.craftVbo);
      this.craftVbo = null;
    }
    if (this.craftVao && typeof gl.deleteVertexArray === 'function') {
      gl.deleteVertexArray(this.craftVao);
      this.craftVao = null;
    }
    if (this.craftTexture) {
      gl.deleteTexture(this.craftTexture);
      this.craftTexture = null;
    }
    if (this.craftProgram) {
      gl.deleteProgram(this.craftProgram);
      this.craftProgram = null;
    }
  }

  public onRemove(map: maplibregl.Map, gl: WebGL2RenderingContext): void {
    const canvas = typeof map?.getCanvas === 'function' ? map.getCanvas() : null;
    if (canvas) {
      if (this.onContextLostBound) {
        canvas.removeEventListener('webglcontextlost', this.onContextLostBound);
      }
      if (this.onContextRestoredBound) {
        canvas.removeEventListener(
          'webglcontextrestored',
          this.onContextRestoredBound
        );
      }
    }
    this.onContextLostBound = null;
    this.onContextRestoredBound = null;

    this.disposeGpuResources(gl);
    this.gl = null;
    this.map = null;
  }

  public render(
    gl: WebGL2RenderingContext,
    options: maplibregl.CustomRenderMethodInput
  ): void {
    this.lastFrameDrawCallCount = 0;

    if (
      !this.active ||
      this.contextLost ||
      this.activePoseCount <= 0 ||
      (!this.tailProgram && !this.craftProgram)
    ) {
      return;
    }

    const zoom =
      this.map && typeof this.map.getZoom === 'function'
        ? this.map.getZoom()
        : 13.0;
    if (zoom < 7.2) {
      return;
    }

    const mainMatrix =
      options &&
      typeof options === 'object' &&
      'defaultProjectionData' in options &&
      options.defaultProjectionData?.mainMatrix
        ? options.defaultProjectionData.mainMatrix
        : (options as unknown as Float32Array | number[]);
    if (!mainMatrix) return;

    // Pack Draw Call 1 (Tapered Comet Trails) & Draw Call 2 (Sculpted Crafts) with ZERO allocations
    let tailPointCount = 0;
    let craftVertexCount = 0;

    // Zoom-adaptive physical craft half-size in meters
    const zClamped = clamp(zoom, 7.2, 18.5);
    const baseCraftMeters = clamp(
      14.5 * Math.pow(2, (15.0 - zClamped) * 0.78),
      7.0,
      360.0
    );

    for (let i = 0; i < this.activePoseCount; i++) {
      const pose = this.posesRef[i];
      if (!pose || !pose.visible) continue;

      const isFocused =
        this.focusedDayId !== null && pose.dayId === this.focusedDayId;
      const craftAlpha = pose.isMoving ? 1.0 : 0.45;

      // Pack trailing comet points (skip stacked tail dots if completely stationary at head)
      const tailN = Math.min(pose.tailCount, SWARM_TAIL_SAMPLES);
      if (tailN > 0) {
        const tailBaseAlpha = pose.isMoving ? 0.78 : 0.22;
        const denom = Math.max(1, tailN - 1);
        for (let k = 0; k < tailN; k++) {
          const frac = k / denom; // 0 = oldest tail tip, 1 = head
          const tLng = pose.tailLngs[k];
          const tLat = pose.tailLats[k];
          // Skip overlapping stationary dots except closest couple points
          if (
            !pose.isMoving &&
            k < tailN - 2 &&
            Math.abs(tLng - pose.lng) < 1e-6 &&
            Math.abs(tLat - pose.lat) < 1e-6
          ) {
            continue;
          }
          const mx = lngToMercatorX(tLng);
          const my = latToMercatorY(tLat);
          const base = tailPointCount * SWARM_TAIL_STRIDE_FLOATS;
          this.tailData[base + 0] = mx;
          this.tailData[base + 1] = my;
          this.tailData[base + 2] = pose.r;
          this.tailData[base + 3] = pose.g;
          this.tailData[base + 4] = pose.b;
          this.tailData[base + 5] = tailBaseAlpha * (0.08 + 0.92 * frac * frac);
          this.tailData[base + 6] = (3.4 + 8.6 * frac) * (isFocused ? 1.15 : 1.0);
          tailPointCount += 1;
        }
      }

      // Pack rotated textured craft quad (6 vertices = 2 triangles)
      projectToMercator(pose.lng, pose.lat, this.mercScratch);
      const halfMerc =
        this.mercScratch.meterScale *
        baseCraftMeters *
        (isFocused ? 1.24 : 1.0);
      const yawRad = ((Number.isFinite(pose.bearing) ? pose.bearing : 0) * Math.PI) / 180;
      const sinY = Math.sin(yawRad);
      const cosY = Math.cos(yawRad);
      // MapLibre Mercator: +X East, +Y South => Forward = (sinY, -cosY), Right = (cosY, sinY)
      const fx = sinY * halfMerc;
      const fy = -cosY * halfMerc;
      const rx = cosY * halfMerc;
      const ry = sinY * halfMerc;

      const cx = this.mercScratch.x;
      const cy = this.mercScratch.y;

      const tlx = cx - rx + fx;
      const tly = cy - ry + fy;
      const trx = cx + rx + fx;
      const try_ = cy + ry + fy;
      const brx = cx + rx - fx;
      const bry = cy + ry - fy;
      const blx = cx - rx - fx;
      const bly = cy - ry - fy;

      const writeVert = (
        vx: number,
        vy: number,
        u: number,
        v: number
      ) => {
        const b = craftVertexCount * SWARM_CRAFT_STRIDE_FLOATS;
        this.craftData[b + 0] = vx;
        this.craftData[b + 1] = vy;
        this.craftData[b + 2] = u;
        this.craftData[b + 3] = v;
        this.craftData[b + 4] = pose.r;
        this.craftData[b + 5] = pose.g;
        this.craftData[b + 6] = pose.b;
        this.craftData[b + 7] = craftAlpha;
        craftVertexCount += 1;
      };

      // Triangle 1: TL -> BL -> BR
      writeVert(tlx, tly, 0, 0);
      writeVert(blx, bly, 0, 1);
      writeVert(brx, bry, 1, 1);
      // Triangle 2: TL -> BR -> TR
      writeVert(tlx, tly, 0, 0);
      writeVert(brx, bry, 1, 1);
      writeVert(trx, try_, 1, 0);
    }

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);

    // Draw Call 1 — Tapered Comet Trails (gl.POINTS)
    if (tailPointCount > 0 && this.tailProgram && this.tailVbo) {
      gl.useProgram(this.tailProgram);
      if (this.tailVao && typeof gl.bindVertexArray === 'function') {
        gl.bindVertexArray(this.tailVao);
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.tailVbo);
      gl.bufferSubData(
        gl.ARRAY_BUFFER,
        0,
        this.tailData.subarray(0, tailPointCount * SWARM_TAIL_STRIDE_FLOATS)
      );
      if (!this.tailVao) {
        this.configureTailAttributes(gl);
      }
      gl.uniformMatrix4fv(this.uTailMatrixLoc, false, mainMatrix);
      gl.uniform1f(this.uTailDprLoc, this.dpr);
      gl.drawArrays(gl.POINTS, 0, tailPointCount);
      this.lastFrameDrawCallCount += 1;
    }

    // Draw Call 2 — Crisp HiDPI Sculpted Crafts (Textured Quads, <= 42 vertices)
    if (
      craftVertexCount > 0 &&
      this.craftProgram &&
      this.craftVbo &&
      this.craftTexture
    ) {
      gl.useProgram(this.craftProgram);
      if (this.craftVao && typeof gl.bindVertexArray === 'function') {
        gl.bindVertexArray(this.craftVao);
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.craftVbo);
      gl.bufferSubData(
        gl.ARRAY_BUFFER,
        0,
        this.craftData.subarray(0, craftVertexCount * SWARM_CRAFT_STRIDE_FLOATS)
      );
      if (!this.craftVao) {
        this.configureCraftAttributes(gl);
      }
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.craftTexture);
      gl.uniformMatrix4fv(this.uCraftMatrixLoc, false, mainMatrix);
      gl.uniform1i(this.uCraftTexLoc, 0);
      gl.drawArrays(gl.TRIANGLES, 0, craftVertexCount);
      this.lastFrameDrawCallCount += 1;
    }

    if (typeof gl.bindVertexArray === 'function') {
      gl.bindVertexArray(null);
    }
    gl.depthMask(true);
  }
}
