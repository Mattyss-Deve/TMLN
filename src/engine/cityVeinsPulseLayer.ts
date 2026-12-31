import type * as maplibregl from 'maplibre-gl';
import type { MapStyleId } from '../types/timeline';
import { clamp } from '../utils/geo';
import { VEINS_PULSE_STRIDE_FLOATS } from '../workers/cityVeinsBuilder';

export const CITY_VEINS_EDGES_SOURCE_ID = 'chronomap-veins-edges';
export const CITY_VEINS_GLOW_LAYER_ID = 'chronomap-veins-glow';
export const CITY_VEINS_CORE_LAYER_ID = 'chronomap-veins-core';
export const CITY_VEINS_HUBS_SOURCE_ID = 'chronomap-veins-hubs';
export const CITY_VEINS_HUB_RINGS_LAYER_ID = 'chronomap-veins-hub-rings';
export const CITY_VEINS_PULSE_LAYER_ID = 'chronomap-veins-pulses';
export const CITY_VEINS_PULSE_STRIDE_FLOATS = VEINS_PULSE_STRIDE_FLOATS;

/**
 * Determines whether the active map style uses the light architectural City Veins
 * palette (`Day`, `Clay`, `Satellite`, or bright `Dynamic` daytime) vs the luminous
 * dark obsidian palette (`Night`, `Dynamic` dusk/night, `LiDAR`).
 */
export function isCityVeinsLightStyle(
  mapStyle: MapStyleId,
  solarDarkness = 0.85
): boolean {
  if (mapStyle === 'DAYLIGHT' || mapStyle === 'clay' || mapStyle === 'SATELLITE') {
    return true;
  }
  if (mapStyle === 'DYNAMIC') {
    return solarDarkness < 0.45;
  }
  return false;
}

/**
 * Builds standard MapLibre v6 `line-color` expression (ZERO offscreen FBO blend/opacity).
 */
export function buildCityVeinsLineColorExpression(
  isLightStyle: boolean
): maplibregl.ExpressionSpecification {
  if (isLightStyle) {
    // Refined high-contrast Swiss architectural ink / terracotta / mode palette
    return [
      'case',
      ['>=', ['get', 'weight'], 0.84],
      '#C2410C', // Terracotta primary artery
      [
        'match',
        ['get', 'colorKey'],
        'walk',
        '#047857', // Architectural emerald
        'drive',
        '#0369A1', // Deep cobalt ink
        'rail',
        '#B45309', // Warm ochre
        'subway',
        '#6D28D9', // Deep architectural violet
        '#1E293B', // Ink fallback
      ],
    ] as maplibregl.ExpressionSpecification;
  }

  // Luminous dark obsidian palette with warm champagne-white on primary arteries
  return [
    'case',
    ['>=', ['get', 'weight'], 0.84],
    '#FDEFD4', // Warm champagne-white high-frequency artery
    [
      'match',
      ['get', 'colorKey'],
      'walk',
      '#34D399', // Luminous emerald
      'drive',
      '#38BDF8', // Luminous cyan
      'rail',
      '#FBBF24', // Luminous amber
      'subway',
      '#A78BFA', // Luminous violet
      '#38BDF8',
    ],
  ] as maplibregl.ExpressionSpecification;
}

const PULSE_VS_SRC = `#version 300 es
layout(location = 0) in vec2 a_start;
layout(location = 1) in vec2 a_end;
layout(location = 2) in vec2 a_phaseSpeed;
layout(location = 3) in vec3 a_color;
layout(location = 4) in vec3 a_hourSize;

uniform mat4 u_matrix;
uniform float u_time;
uniform float u_dpr;
uniform float u_heartbeatEnabled;
uniform float u_heartbeatHour;
uniform float u_isLightStyle;

out vec3 v_color;
out float v_alpha;

void main() {
  float t = fract(u_time * a_phaseSpeed.y + a_phaseSpeed.x);
  vec2 merc = mix(a_start, a_end, t);

  float rawDiff = abs(u_heartbeatHour - a_hourSize.x);
  float hDist = min(rawDiff, 24.0 - rawDiff);
  float hGain = mix(1.0, 0.08 + 0.92 * exp(-(hDist * hDist) / 4.5), u_heartbeatEnabled);

  // Smooth fade at sub-segment endpoints so pulses glide continuously along arteries
  float edgeEnv = smoothstep(0.0, 0.12, t) * (1.0 - smoothstep(0.88, 1.0, t));

  gl_Position = u_matrix * vec4(merc, 0.0, 1.0);
  gl_PointSize = clamp(a_hourSize.z * u_dpr * (0.65 + 0.55 * hGain), 3.0, 20.0);

  vec3 darkRgb = mix(a_color, vec3(1.0, 0.97, 0.90), 0.28 * hGain);
  vec3 lightRgb = a_color * 0.58;
  v_color = mix(darkRgb, lightRgb, u_isLightStyle);
  v_alpha = clamp(edgeEnv * hGain * mix(0.95, 0.86, u_isLightStyle), 0.0, 1.0);
}
`;

const PULSE_FS_SRC = `#version 300 es
precision mediump float;

in vec3 v_color;
in float v_alpha;

out vec4 fragColor;

void main() {
  vec2 c = gl_PointCoord - vec2(0.5);
  float r2 = dot(c, c);
  if (r2 > 0.25) discard;

  float dist = sqrt(r2) * 2.0;
  float core = exp(-dist * dist * 7.2);
  float halo = smoothstep(1.0, 0.0, dist) * 0.52;
  float alpha = clamp((core + halo) * v_alpha, 0.0, 1.0);
  vec3 rgb = mix(v_color, vec3(1.0), core * 0.48);

  fragColor = vec4(rgb * alpha, alpha);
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

/**
 * Single-draw-call GPU vertex-shader pulse renderer for City Veins.
 * - Completely dormant (`0` draw calls, `0` repaints) when inactive.
 * - Uploads pre-packed `Float32Array` (`12` floats/pulse) ONCE per dataset change via `gl.STATIC_DRAW`.
 * - Renders up to 420 animated arterial pulses in strictly 1 `gl.drawArrays(gl.POINTS, 0, pulseCount)` call.
 */
export class CityVeinsPulseWebGLLayer implements maplibregl.CustomLayerInterface {
  public readonly id = CITY_VEINS_PULSE_LAYER_ID;
  public readonly type = 'custom' as const;
  public readonly renderingMode = '2d' as const;

  private map: maplibregl.Map | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  private contextLost = false;

  private uMatrixLoc: WebGLUniformLocation | null = null;
  private uTimeLoc: WebGLUniformLocation | null = null;
  private uDprLoc: WebGLUniformLocation | null = null;
  private uHeartbeatEnabledLoc: WebGLUniformLocation | null = null;
  private uHeartbeatHourLoc: WebGLUniformLocation | null = null;
  private uIsLightStyleLoc: WebGLUniformLocation | null = null;

  private pulseBuffer: Float32Array = new Float32Array(0);
  private pulseCount = 0;
  private bufferDirty = false;

  private active = false;
  private playing = true;
  private heartbeatEnabled = false;
  private heartbeatHour = 8.5;
  private isLightStyle = false;
  private dpr = 1.5;

  private simTimeSec = 0;
  private lastRenderPerfMs = 0;
  private lastFrameDrawCallCount = 0;

  private onContextLostBound: ((e: Event) => void) | null = null;
  private onContextRestoredBound: (() => void) | null = null;
  private onVisibilityChangeBound: (() => void) | null = null;

  public setPulseData(buffer: Float32Array, pulseCount: number): void {
    this.pulseBuffer = buffer;
    this.pulseCount = Math.max(
      0,
      Math.min(pulseCount, Math.floor(buffer.length / CITY_VEINS_PULSE_STRIDE_FLOATS))
    );
    this.bufferDirty = true;
    if (this.active) {
      this.map?.triggerRepaint();
    }
  }

  public setActive(active: boolean): void {
    const changed = this.active !== active;
    this.active = active;
    if (active) {
      this.lastRenderPerfMs =
        typeof performance !== 'undefined' ? performance.now() : 0;
      this.map?.triggerRepaint();
    } else if (changed) {
      this.map?.triggerRepaint();
    }
  }

  public setPlaying(playing: boolean): void {
    const changed = this.playing !== playing;
    this.playing = playing;
    if (playing) {
      this.lastRenderPerfMs =
        typeof performance !== 'undefined' ? performance.now() : 0;
    }
    if (this.active && changed) {
      this.map?.triggerRepaint();
    }
  }

  public setHeartbeat(enabled: boolean, hour: number, triggerRepaint = true): void {
    const normalizedHour = ((hour % 24) + 24) % 24;
    const changed =
      this.heartbeatEnabled !== enabled ||
      Math.abs(this.heartbeatHour - normalizedHour) > 0.002;
    this.heartbeatEnabled = enabled;
    this.heartbeatHour = normalizedHour;
    if (triggerRepaint && this.active && changed) {
      this.map?.triggerRepaint();
    }
  }

  public setIsLightStyle(isLight: boolean): void {
    if (this.isLightStyle === isLight) return;
    this.isLightStyle = isLight;
    if (this.active) {
      this.map?.triggerRepaint();
    }
  }

  public setDpr(dpr: number): void {
    this.dpr = clamp(Number.isFinite(dpr) ? dpr : 1.5, 1.0, 2.5);
  }

  public getLastFrameDrawCallCount(): number {
    return this.lastFrameDrawCallCount;
  }

  public getPulseCount(): number {
    return this.pulseCount;
  }

  public isActive(): boolean {
    return this.active;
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
        this.vbo = null;
        this.vao = null;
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

    if (typeof document !== 'undefined' && !this.onVisibilityChangeBound) {
      this.onVisibilityChangeBound = () => {
        if (
          document.visibilityState === 'visible' &&
          this.active &&
          this.playing
        ) {
          this.lastRenderPerfMs = performance.now();
          this.map?.triggerRepaint();
        }
      };
      document.addEventListener(
        'visibilitychange',
        this.onVisibilityChangeBound,
        false
      );
    }

    this.initGpuResources(gl);
  }

  private initGpuResources(gl: WebGL2RenderingContext): void {
    this.disposeGpuResources(gl);

    const prog = linkProgram(gl, PULSE_VS_SRC, PULSE_FS_SRC);
    if (!prog) return;

    this.program = prog;
    this.uMatrixLoc = gl.getUniformLocation(prog, 'u_matrix');
    this.uTimeLoc = gl.getUniformLocation(prog, 'u_time');
    this.uDprLoc = gl.getUniformLocation(prog, 'u_dpr');
    this.uHeartbeatEnabledLoc = gl.getUniformLocation(prog, 'u_heartbeatEnabled');
    this.uHeartbeatHourLoc = gl.getUniformLocation(prog, 'u_heartbeatHour');
    this.uIsLightStyleLoc = gl.getUniformLocation(prog, 'u_isLightStyle');

    const hasVao = typeof gl.createVertexArray === 'function';
    this.vao = hasVao ? gl.createVertexArray() : null;
    this.vbo = gl.createBuffer();
    this.bufferDirty = true;

    if (this.pulseCount > 0) {
      this.uploadStaticBuffer(gl);
    }
  }

  private configureVertexAttributes(gl: WebGL2RenderingContext): void {
    const strideBytes = CITY_VEINS_PULSE_STRIDE_FLOATS * 4;
    // location 0: a_start (vec2)
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, strideBytes, 0);
    // location 1: a_end (vec2)
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, strideBytes, 2 * 4);
    // location 2: a_phaseSpeed (vec2)
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, strideBytes, 4 * 4);
    // location 3: a_color (vec3)
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 3, gl.FLOAT, false, strideBytes, 6 * 4);
    // location 4: a_hourSize (vec3)
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 3, gl.FLOAT, false, strideBytes, 9 * 4);
  }

  private uploadStaticBuffer(gl: WebGL2RenderingContext): void {
    if (!this.vbo) return;
    if (this.vao && typeof gl.bindVertexArray === 'function') {
      gl.bindVertexArray(this.vao);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.pulseBuffer, gl.STATIC_DRAW);
    this.configureVertexAttributes(gl);
    if (this.vao && typeof gl.bindVertexArray === 'function') {
      gl.bindVertexArray(null);
    }
    this.bufferDirty = false;
  }

  private disposeGpuResources(gl: WebGL2RenderingContext): void {
    if (this.vbo) {
      gl.deleteBuffer(this.vbo);
      this.vbo = null;
    }
    if (this.vao && typeof gl.deleteVertexArray === 'function') {
      gl.deleteVertexArray(this.vao);
      this.vao = null;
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
        canvas.removeEventListener(
          'webglcontextrestored',
          this.onContextRestoredBound
        );
      }
    }
    if (typeof document !== 'undefined' && this.onVisibilityChangeBound) {
      document.removeEventListener(
        'visibilitychange',
        this.onVisibilityChangeBound
      );
    }
    this.onContextLostBound = null;
    this.onContextRestoredBound = null;
    this.onVisibilityChangeBound = null;

    this.disposeGpuResources(gl);
    this.gl = null;
    this.map = null;
  }

  public render(
    gl: WebGL2RenderingContext,
    options: maplibregl.CustomRenderMethodInput
  ): void {
    this.lastFrameDrawCallCount = 0;
    if (!this.active || this.contextLost || !this.program || this.pulseCount <= 0) {
      return;
    }
    // Street-level Mercator custom WebGL guard: never draw distorted artifacts on curved 3D Earth
    if (this.map && typeof this.map.getZoom === 'function' && this.map.getZoom() < 7.2) {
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

    if (this.bufferDirty) {
      this.uploadStaticBuffer(gl);
    }

    const nowPerf = typeof performance !== 'undefined' ? performance.now() : 0;
    if (this.playing) {
      if (this.lastRenderPerfMs > 0 && nowPerf > this.lastRenderPerfMs) {
        const dtSec = Math.min(0.1, (nowPerf - this.lastRenderPerfMs) * 0.001);
        this.simTimeSec += dtSec;
      }
      this.lastRenderPerfMs = nowPerf;
    } else {
      this.lastRenderPerfMs = nowPerf;
    }

    gl.useProgram(this.program);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);

    if (this.vao && typeof gl.bindVertexArray === 'function') {
      gl.bindVertexArray(this.vao);
    } else if (this.vbo) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
      this.configureVertexAttributes(gl);
    }

    gl.uniformMatrix4fv(this.uMatrixLoc, false, mainMatrix);
    gl.uniform1f(this.uTimeLoc, this.simTimeSec);
    gl.uniform1f(this.uDprLoc, this.dpr);
    gl.uniform1f(this.uHeartbeatEnabledLoc, this.heartbeatEnabled ? 1.0 : 0.0);
    gl.uniform1f(this.uHeartbeatHourLoc, this.heartbeatHour);
    gl.uniform1f(this.uIsLightStyleLoc, this.isLightStyle ? 1.0 : 0.0);

    // Strictly 1 draw call for all animated arterial pulses
    gl.drawArrays(gl.POINTS, 0, this.pulseCount);
    this.lastFrameDrawCallCount = 1;

    if (typeof gl.bindVertexArray === 'function') {
      gl.bindVertexArray(null);
    }
    gl.depthMask(true);

    // Battery-smart repaint: ONLY request next frame while active, playing, and visible
    const isVisible =
      typeof document === 'undefined' || document.visibilityState === 'visible';
    if (this.active && this.playing && isVisible) {
      this.map?.triggerRepaint();
    }
  }
}
