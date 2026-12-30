import * as maplibregl from 'maplibre-gl';
import type { FlightArcSegment } from '../types/timeline';
import { clamp, haversineMeters, lerp } from '../utils/geo';

export const FLIGHT_ARC_LAYER_ID = 'chronomap-3d-flight-arc';
export const FLIGHT_LEAP_THRESHOLD_M = 20_000; // 20 km long aerial leap threshold
const ARC_SAMPLES = 96;

/**
 * Computes parabolic peak altitude (meters) proportional to flight distance,
 * clamped strictly to `1,200m` – `12,000m`.
 */
export function computeFlightPeakAltitudeM(distanceM: number): number {
  const km = Math.max(0, Number.isFinite(distanceM) ? distanceM / 1000 : 0);
  return clamp(1200 + km * 18, 1200, 12_000);
}

/**
 * Computes visual vertical perspective boost factor so even regional & long-haul
 * flights display a graceful, unmistakable 3D parabolic sky curve over the map.
 */
export function computeFlightVisualScale(distanceM: number): number {
  const km = Math.max(1, distanceM / 1000);
  return clamp(1.35 + Math.log10(km / 10 + 1) * 1.45, 1.35, 4.2);
}

/**
 * Exact parabolic sky altitude at normalized arc progress `u ∈ [0, 1]`:
 * `0m` at takeoff (`u = 0`) and landing (`u = 1`), `peakAltitudeM` at apex (`u = 0.5`).
 */
export function computeParabolicAltitudeM(
  u: number,
  peakAltitudeM: number
): number {
  const t = clamp(Number.isFinite(u) ? u : 0, 0, 1);
  return 4 * t * (1 - t) * Math.max(0, peakAltitudeM);
}

/**
 * Analytical vertical climb/descent rate (m/s) along a parabolic flight arc:
 * `dh/dt = (4 * peakAltitudeM * (1 - 2u)) / durationSec`.
 */
export function computeParabolicClimbRateMs(
  u: number,
  peakAltitudeM: number,
  durationMs: number
): number {
  const durSec = Math.max(1, durationMs / 1000);
  const t = clamp(Number.isFinite(u) ? u : 0, 0, 1);
  return (4 * peakAltitudeM * (1 - 2 * t)) / durSec;
}

/**
 * Detects `FLYING` segments AND long aerial leaps (`> 20 km`) along a pre-baked
 * timeline and generates pre-allocated parabolic 3D flight arc geometry tables.
 */
export function detectFlightArcs(
  lats: Float64Array,
  lngs: Float64Array,
  times: Float64Array,
  modeIndices: Uint8Array,
  lineProgress: Float64Array,
  count: number,
  flyingModeIndex: number,
  aerialFlags?: Uint8Array
): FlightArcSegment[] {
  if (count < 2) return [];

  const spans: Array<{ startIdx: number; endIdx: number }> = [];
  let i = 0;

  while (i < count - 1) {
    const isFlying =
      modeIndices[i] === flyingModeIndex ||
      Boolean(aerialFlags && aerialFlags[i] === 1);
    const stepDistM = haversineMeters(lats[i], lngs[i], lats[i + 1], lngs[i + 1]);
    const isLongLeap = stepDistM > FLIGHT_LEAP_THRESHOLD_M;

    if (isFlying || isLongLeap) {
      const startIdx = i;
      if (isFlying) {
        while (
          i < count - 1 &&
          (modeIndices[i] === flyingModeIndex ||
            Boolean(aerialFlags && aerialFlags[i] === 1))
        ) {
          i++;
        }
      } else {
        i++;
      }
      const endIdx = Math.min(count - 1, i);
      const totalDistM = haversineMeters(
        lats[startIdx],
        lngs[startIdx],
        lats[endIdx],
        lngs[endIdx]
      );
      if (totalDistM >= 500) {
        // Merge contiguous or adjacent aerial spans cleanly
        const prev = spans[spans.length - 1];
        if (prev && startIdx <= prev.endIdx + 1) {
          prev.endIdx = endIdx;
        } else {
          spans.push({ startIdx, endIdx });
        }
      }
    } else {
      i++;
    }
  }

  const arcs: FlightArcSegment[] = [];
  for (let s = 0; s < spans.length; s++) {
    const { startIdx, endIdx } = spans[s];
    const startLat = lats[startIdx];
    const startLng = lngs[startIdx];
    const endLat = lats[endIdx];
    const endLng = lngs[endIdx];
    const distanceM = haversineMeters(startLat, startLng, endLat, endLng);
    if (distanceM < 500) continue;

    const peakAltitudeM = computeFlightPeakAltitudeM(distanceM);
    const visualScale = computeFlightVisualScale(distanceM);
    const startP = lineProgress[startIdx];
    const endP = Math.max(startP + 0.0002, lineProgress[endIdx]);

    const sampleLngs = new Float64Array(ARC_SAMPLES);
    const sampleLats = new Float64Array(ARC_SAMPLES);
    const sampleAltitudesM = new Float32Array(ARC_SAMPLES);
    const sampleProgresses = new Float32Array(ARC_SAMPLES);

    for (let k = 0; k < ARC_SAMPLES; k++) {
      const u = k / (ARC_SAMPLES - 1);
      // Sample along baked polyline when multi-point, or direct interpolation on 2-point leap
      const exactIdx = startIdx + u * (endIdx - startIdx);
      const idx0 = clamp(Math.floor(exactIdx), startIdx, endIdx);
      const idx1 = clamp(idx0 + 1, startIdx, endIdx);
      const frac = exactIdx - idx0;

      sampleLats[k] = lerp(lats[idx0], lats[idx1], frac);
      sampleLngs[k] = lerp(lngs[idx0], lngs[idx1], frac);
      sampleAltitudesM[k] = computeParabolicAltitudeM(u, peakAltitudeM);
      sampleProgresses[k] = lerp(startP, endP, u);
    }

    arcs.push({
      id: `flight-arc-${s}`,
      startBakedIndex: startIdx,
      endBakedIndex: endIdx,
      startTimeMs: times[startIdx],
      endTimeMs: times[endIdx],
      startLineProgress: startP,
      endLineProgress: endP,
      startLat,
      startLng,
      endLat,
      endLng,
      distanceM,
      peakAltitudeM,
      visualScale,
      sampleCount: ARC_SAMPLES,
      sampleLngs,
      sampleLats,
      sampleAltitudesM,
      sampleProgresses,
    });
  }

  return arcs;
}

interface CompiledArcBuffers {
  curtainBuffer: WebGLBuffer;
  curtainVertexCount: number;
  skyLineBuffer: WebGLBuffer;
  skyLineVertexCount: number;
  groundLineBuffer: WebGLBuffer;
  groundLineVertexCount: number;
}

const VERTEX_SHADER_SRC = `
  attribute vec3 a_pos;
  attribute float a_progress;
  attribute float a_heightNorm;
  uniform mat4 u_matrix;
  varying float v_progress;
  varying float v_heightNorm;
  void main() {
    v_progress = a_progress;
    v_heightNorm = a_heightNorm;
    gl_Position = u_matrix * vec4(a_pos, 1.0);
  }
`;

const FRAGMENT_SHADER_SRC = `
  precision mediump float;
  uniform float u_currentProgress;
  uniform vec3 u_color;
  uniform float u_baseAlpha;
  uniform float u_mode; // 0 = curtain, 1 = sky arc, 2 = ground shadow
  varying float v_progress;
  varying float v_heightNorm;

  void main() {
    float ahead = v_progress - u_currentProgress;
    if (u_mode < 0.5) {
      // Translucent vertical altitude curtain (alpha ~0.14) dropping to terrain
      if (ahead > 0.002) discard;
      float tailFade = smoothstep(-0.22, 0.0, ahead);
      float verticalFade = 0.25 + 0.75 * v_heightNorm;
      float alpha = u_baseAlpha * verticalFade * (0.45 + 0.55 * tailFade);
      vec3 col = mix(u_color, vec3(1.0), v_heightNorm * 0.28);
      gl_FragColor = vec4(col, alpha);
    } else if (u_mode < 1.5) {
      // Elevated luminous 3D sky arc with white-hot comet head
      if (ahead > 0.002) {
        // Subtle translucent upcoming sky preview
        gl_FragColor = vec4(1.0, 1.0, 1.0, 0.14);
      } else {
        float comet = smoothstep(-0.06, 0.0, ahead);
        vec3 col = mix(u_color, vec3(1.0, 1.0, 1.0), comet * 0.85);
        gl_FragColor = vec4(col, u_baseAlpha);
      }
    } else {
      // Ground-track shadow polyline directly beneath the flight path
      if (ahead > 0.002) {
        gl_FragColor = vec4(0.05, 0.09, 0.16, 0.18);
      } else {
        gl_FragColor = vec4(0.04, 0.08, 0.14, u_baseAlpha);
      }
    }
  }
`;

function hexToRgbNorm(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const n = parseInt(clean.length === 6 ? clean : '22d3ee', 16);
  return [
    ((n >> 16) & 255) / 255,
    ((n >> 8) & 255) / 255,
    (n & 255) / 255,
  ];
}

function compileShader(
  gl: WebGLRenderingContext,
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

/**
 * Custom MapLibre GL 3D WebGL Layer (`id: 'chronomap-3d-flight-arc'`) rendering:
 * 1. Luminous elevated 3D parabolic sky arc up to normalized progress `p`
 * 2. Translucent vertical altitude curtain (`alpha: 0.14`) dropping to ground
 * 3. Crisp ground-track shadow polyline directly beneath the flight path
 *
 * All vertex buffers are uploaded ONCE when a trip stages; per-frame rendering
 * performs strictly zero heap allocations.
 */
export class FlightArcWebGLLayer implements maplibregl.CustomLayerInterface {
  public readonly id = FLIGHT_ARC_LAYER_ID;
  public readonly type = 'custom' as const;
  public readonly renderingMode = '3d' as const;

  private map: maplibregl.Map | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private contextLost = false;
  private onContextLostBound: ((e: Event) => void) | null = null;
  private onContextRestoredBound: (() => void) | null = null;
  private program: WebGLProgram | null = null;
  private aPosLoc = -1;
  private aProgressLoc = -1;
  private aHeightLoc = -1;
  private uMatrixLoc: WebGLUniformLocation | null = null;
  private uCurrentProgressLoc: WebGLUniformLocation | null = null;
  private uColorLoc: WebGLUniformLocation | null = null;
  private uBaseAlphaLoc: WebGLUniformLocation | null = null;
  private uModeLoc: WebGLUniformLocation | null = null;

  private arcs: FlightArcSegment[] = [];
  private groundElevations: Float32Array | null = null;
  private compiled: CompiledArcBuffers[] = [];
  private buffersDirty = false;

  private currentProgress = 0;
  private colorRgb: [number, number, number] = [0.133, 0.827, 0.933];
  private visible = true;

  public setArcs(
    arcs: FlightArcSegment[],
    groundElevations: Float32Array | null = null
  ): void {
    this.arcs = arcs;
    this.groundElevations = groundElevations;
    this.buffersDirty = true;
    this.map?.triggerRepaint();
  }

  public setProgress(
    lineProgress: number,
    colorHex?: string,
    visible = true
  ): void {
    this.currentProgress = clamp(lineProgress, 0, 1);
    this.visible = visible;
    if (colorHex) {
      const rgb = hexToRgbNorm(colorHex);
      this.colorRgb[0] = rgb[0];
      this.colorRgb[1] = rgb[1];
      this.colorRgb[2] = rgb[2];
    }
    if (this.arcs.length > 0 && visible) {
      this.map?.triggerRepaint();
    }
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
        this.compiled = [];
      };
      this.onContextRestoredBound = () => {
        this.contextLost = false;
        if (this.gl) {
          this.initResources(this.gl);
          this.map?.triggerRepaint();
        }
      };
      canvas.addEventListener('webglcontextlost', this.onContextLostBound, false);
      canvas.addEventListener('webglcontextrestored', this.onContextRestoredBound, false);
    }

    this.initResources(gl);
  }

  private initResources(gl: WebGL2RenderingContext): void {
    const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);
    if (!vs || !fs) return;

    const program = gl.createProgram();
    if (!program) return;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);

    gl.deleteShader(vs);
    gl.deleteShader(fs);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return;
    }

    this.program = program;
    this.aPosLoc = gl.getAttribLocation(program, 'a_pos');
    this.aProgressLoc = gl.getAttribLocation(program, 'a_progress');
    this.aHeightLoc = gl.getAttribLocation(program, 'a_heightNorm');
    this.uMatrixLoc = gl.getUniformLocation(program, 'u_matrix');
    this.uCurrentProgressLoc = gl.getUniformLocation(program, 'u_currentProgress');
    this.uColorLoc = gl.getUniformLocation(program, 'u_color');
    this.uBaseAlphaLoc = gl.getUniformLocation(program, 'u_baseAlpha');
    this.uModeLoc = gl.getUniformLocation(program, 'u_mode');
    this.buffersDirty = true;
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
    this.gl = null;
    this.disposeBuffers(gl);
    if (this.program) {
      gl.deleteProgram(this.program);
      this.program = null;
    }
    this.map = null;
  }

  private disposeBuffers(gl: WebGLRenderingContext): void {
    for (const item of this.compiled) {
      gl.deleteBuffer(item.curtainBuffer);
      gl.deleteBuffer(item.skyLineBuffer);
      gl.deleteBuffer(item.groundLineBuffer);
    }
    this.compiled = [];
  }

  private rebuildBuffers(gl: WebGLRenderingContext): void {
    this.disposeBuffers(gl);
    this.buffersDirty = false;
    if (this.arcs.length === 0) return;

    for (const arc of this.arcs) {
      const n = arc.sampleCount;
      if (n < 2) continue;

      // Each vertex: [x, y, z, progress, heightNorm] = 5 floats
      const curtainData = new Float32Array(n * 2 * 5);
      const skyLineData = new Float32Array(n * 5);
      const groundLineData = new Float32Array(n * 5);

      for (let k = 0; k < n; k++) {
        const lng = arc.sampleLngs[k];
        const lat = arc.sampleLats[k];
        const u = k / (n - 1);
        const bakedIdx = Math.min(
          (this.groundElevations?.length ?? 1) - 1,
          Math.max(
            0,
            Math.round(lerp(arc.startBakedIndex, arc.endBakedIndex, u))
          )
        );
        const groundM =
          this.groundElevations && this.groundElevations.length > bakedIdx
            ? this.groundElevations[bakedIdx]
            : 0;
        const skyAltM = groundM + arc.sampleAltitudesM[k] * arc.visualScale;
        const p = arc.sampleProgresses[k];

        const mcSky = maplibregl.MercatorCoordinate.fromLngLat([lng, lat], skyAltM);
        const mcGround = maplibregl.MercatorCoordinate.fromLngLat([lng, lat], groundM);

        // Curtain triangle strip: alternating top (sky) & bottom (ground)
        const cTop = k * 10;
        curtainData[cTop] = mcSky.x;
        curtainData[cTop + 1] = mcSky.y;
        curtainData[cTop + 2] = mcSky.z;
        curtainData[cTop + 3] = p;
        curtainData[cTop + 4] = 1.0;

        curtainData[cTop + 5] = mcGround.x;
        curtainData[cTop + 6] = mcGround.y;
        curtainData[cTop + 7] = mcGround.z;
        curtainData[cTop + 8] = p;
        curtainData[cTop + 9] = 0.0;

        // Sky line strip
        const sOff = k * 5;
        skyLineData[sOff] = mcSky.x;
        skyLineData[sOff + 1] = mcSky.y;
        skyLineData[sOff + 2] = mcSky.z;
        skyLineData[sOff + 3] = p;
        skyLineData[sOff + 4] = 1.0;

        // Ground shadow track strip
        groundLineData[sOff] = mcGround.x;
        groundLineData[sOff + 1] = mcGround.y;
        groundLineData[sOff + 2] = mcGround.z;
        groundLineData[sOff + 3] = p;
        groundLineData[sOff + 4] = 0.0;
      }

      const curtainBuffer = gl.createBuffer();
      const skyLineBuffer = gl.createBuffer();
      const groundLineBuffer = gl.createBuffer();
      if (!curtainBuffer || !skyLineBuffer || !groundLineBuffer) continue;

      gl.bindBuffer(gl.ARRAY_BUFFER, curtainBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, curtainData, gl.STATIC_DRAW);

      gl.bindBuffer(gl.ARRAY_BUFFER, skyLineBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, skyLineData, gl.STATIC_DRAW);

      gl.bindBuffer(gl.ARRAY_BUFFER, groundLineBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, groundLineData, gl.STATIC_DRAW);

      this.compiled.push({
        curtainBuffer,
        curtainVertexCount: n * 2,
        skyLineBuffer,
        skyLineVertexCount: n,
        groundLineBuffer,
        groundLineVertexCount: n,
      });
    }
  }

  private bindAttributes(gl: WebGLRenderingContext, buffer: WebGLBuffer): void {
    const stride = 5 * 4;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    if (this.aPosLoc >= 0) {
      gl.enableVertexAttribArray(this.aPosLoc);
      gl.vertexAttribPointer(this.aPosLoc, 3, gl.FLOAT, false, stride, 0);
    }
    if (this.aProgressLoc >= 0) {
      gl.enableVertexAttribArray(this.aProgressLoc);
      gl.vertexAttribPointer(this.aProgressLoc, 1, gl.FLOAT, false, stride, 3 * 4);
    }
    if (this.aHeightLoc >= 0) {
      gl.enableVertexAttribArray(this.aHeightLoc);
      gl.vertexAttribPointer(this.aHeightLoc, 1, gl.FLOAT, false, stride, 4 * 4);
    }
  }

  public render(
    gl: WebGL2RenderingContext,
    options: maplibregl.CustomRenderMethodInput
  ): void {
    if (this.contextLost || !this.visible || !this.program || this.arcs.length === 0) return;

    if (this.buffersDirty) {
      this.rebuildBuffers(gl);
    }
    if (this.compiled.length === 0) return;

    const rawMatrix =
      options &&
      typeof options === 'object' &&
      'defaultProjectionData' in options &&
      options.defaultProjectionData?.mainMatrix
        ? options.defaultProjectionData.mainMatrix
        : (options as unknown as Float32Array | number[]);
    if (!rawMatrix) return;

    gl.useProgram(this.program);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(false);

    gl.uniformMatrix4fv(this.uMatrixLoc, false, rawMatrix as Float32Array);
    gl.uniform1f(this.uCurrentProgressLoc, this.currentProgress);
    gl.uniform3f(
      this.uColorLoc,
      this.colorRgb[0],
      this.colorRgb[1],
      this.colorRgb[2]
    );

    for (let i = 0; i < this.compiled.length; i++) {
      const item = this.compiled[i];

      // 1. Ground-track shadow polyline directly beneath flight path
      gl.uniform1f(this.uModeLoc, 2.0);
      gl.uniform1f(this.uBaseAlphaLoc, 0.56);
      this.bindAttributes(gl, item.groundLineBuffer);
      gl.drawArrays(gl.LINE_STRIP, 0, item.groundLineVertexCount);

      // 2. Translucent vertical altitude curtain (alpha: 0.14) dropping to terrain
      gl.uniform1f(this.uModeLoc, 0.0);
      gl.uniform1f(this.uBaseAlphaLoc, 0.14);
      this.bindAttributes(gl, item.curtainBuffer);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, item.curtainVertexCount);

      // 3. Elevated luminous 3D sky arc from takeoff up to normalized progress `p`
      gl.uniform1f(this.uModeLoc, 1.0);
      gl.uniform1f(this.uBaseAlphaLoc, 0.96);
      this.bindAttributes(gl, item.skyLineBuffer);
      gl.drawArrays(gl.LINE_STRIP, 0, item.skyLineVertexCount);
    }

    gl.depthMask(true);
  }
}
