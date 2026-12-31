import * as maplibregl from 'maplibre-gl';
import type { TransportMode, Trip } from '../types/timeline';
import { clamp, MODE_COLORS } from '../utils/geo';

export const SPACE_TIME_CUBE_LAYER_ID = 'chronomap-spacetime-cube';
export const SPACE_TIME_BASE_ALTITUDE_M = 35; // 35m base elevation at t = 0.0
export const SPACE_TIME_PEAK_ALTITUDE_M = 560; // 560m peak elevation at t = 1.0
export const SPACE_TIME_MIN_DWELL_MS = 3 * 60_000; // 3 min minimum dwell for 3D monolith
export const SPACE_TIME_CURTAIN_ALPHA = 0.08; // Translucent vertical ground curtain

const MODE_LIST: TransportMode[] = [
  'WALKING',
  'DRIVING',
  'CYCLING',
  'TRANSIT',
  'FLYING',
  'STILL',
];

const HEX_SIDES = 6;
const MAX_RIBBON_SAMPLES = 560;

/**
 * Maps normalized trip clock time (`0.0` at trip start -> `1.0` at trip end)
 * linearly to Z-altitude (`35m` base up to `560m` peak) so the journey rises
 * vertically through the sky over the course of the day.
 */
export function computeSpaceTimeAltitudeM(normalizedTime: number): number {
  const t = clamp(Number.isFinite(normalizedTime) ? normalizedTime : 0, 0, 1);
  return (
    SPACE_TIME_BASE_ALTITUDE_M +
    t * (SPACE_TIME_PEAK_ALTITUDE_M - SPACE_TIME_BASE_ALTITUDE_M)
  );
}

export interface SpaceTimeMonolithSpec {
  visitId: string;
  name: string;
  lat: number;
  lng: number;
  dwellDurationMs: number;
  arrivalTimeNorm: number;
  departureTimeNorm: number;
  baseAltitudeM: number; // 0m street level
  arrivalAltitudeM: number;
  topAltitudeM: number; // departure altitude (glass monolith top cap)
  dwellHeightDeltaM: number; // proportional to dwell duration
  radiusMeters: number;
}

/**
 * Computes 3D Glass Dwell Monolith specifications for every stationary stop
 * (`dwell >= 3 min`), extruding vertically from street level (`0m`) up to the
 * stop's departure altitude (height proportional to dwell duration).
 */
export function buildSpaceTimeMonolithSpecs(trip: Trip): SpaceTimeMonolithSpec[] {
  if (!trip || trip.visits.length === 0) return [];
  const totalSpanMs = Math.max(1, trip.endTimeMs - trip.startTimeMs);
  const specs: SpaceTimeMonolithSpec[] = [];

  for (let i = 0; i < trip.visits.length; i++) {
    const v = trip.visits[i];
    if (v.dwellDurationMs < SPACE_TIME_MIN_DWELL_MS) continue;

    const arrivalTimeNorm = clamp((v.startTimeMs - trip.startTimeMs) / totalSpanMs, 0, 1);
    const departureTimeNorm = clamp(
      (v.endTimeMs - trip.startTimeMs) / totalSpanMs,
      arrivalTimeNorm,
      1
    );
    const arrivalAltitudeM = computeSpaceTimeAltitudeM(arrivalTimeNorm);
    const topAltitudeM = computeSpaceTimeAltitudeM(departureTimeNorm);
    const dwellHeightDeltaM = Math.max(0, topAltitudeM - arrivalAltitudeM);
    const dwellMinutes = v.dwellDurationMs / 60_000;
    const radiusMeters = clamp(14 + Math.sqrt(dwellMinutes) * 2.1, 14, 34);

    specs.push({
      visitId: v.id,
      name: v.name,
      lat: v.lat,
      lng: v.lng,
      dwellDurationMs: v.dwellDurationMs,
      arrivalTimeNorm,
      departureTimeNorm,
      baseAltitudeM: 0,
      arrivalAltitudeM,
      topAltitudeM,
      dwellHeightDeltaM,
      radiusMeters,
    });
  }

  return specs;
}

export interface SpaceTimeCubeTimelineInput {
  trip: Trip;
  count: number;
  times: Float64Array;
  lats: Float64Array;
  lngs: Float64Array;
  modeIndices: Uint8Array;
}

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

// Static geometry shader (curtain, elevated ribbon, glass monoliths)
const STATIC_VS_SRC = `
  attribute vec3 a_pos;
  attribute vec4 a_color;
  attribute float a_timeNorm;
  uniform mat4 u_matrix;
  varying vec4 v_color;
  varying float v_timeNorm;
  void main() {
    v_color = a_color;
    v_timeNorm = a_timeNorm;
    gl_Position = u_matrix * vec4(a_pos, 1.0);
  }
`;

const STATIC_FS_SRC = `
  precision mediump float;
  uniform float u_currentProgress;
  uniform float u_futureAlphaScale;
  varying vec4 v_color;
  varying float v_timeNorm;
  void main() {
    float ahead = v_timeNorm - u_currentProgress;
    if (ahead > 0.002) {
      gl_FragColor = vec4(v_color.rgb, v_color.a * u_futureAlphaScale);
    } else {
      float headGlow = smoothstep(-0.04, 0.0, ahead);
      vec3 col = mix(v_color.rgb, vec3(1.0, 1.0, 1.0), headGlow * 0.28);
      gl_FragColor = vec4(col, v_color.a);
    }
  }
`;

// Zero-allocation uniform-positioned shader for Live Sky-Beacon sphere & Laser Plumb-Line
const BEACON_VS_SRC = `
  attribute vec3 a_unitPos;
  uniform mat4 u_matrix;
  uniform vec3 u_origin;
  uniform vec3 u_scale;
  varying float v_zFactor;
  void main() {
    v_zFactor = a_unitPos.z;
    vec3 worldPos = u_origin + a_unitPos * u_scale;
    gl_Position = u_matrix * vec4(worldPos, 1.0);
  }
`;

const BEACON_FS_SRC = `
  precision mediump float;
  uniform vec4 u_color;
  void main() {
    float shade = 0.78 + 0.22 * clamp(v_zFactor, -1.0, 1.0);
    gl_FragColor = vec4(u_color.rgb * shade, u_color.a);
  }
`;

function buildUnitSphereTriangles(latBands = 8, lonBands = 12): Float32Array {
  const verts: number[] = [];
  for (let lat = 0; lat < latBands; lat++) {
    const theta0 = (lat * Math.PI) / latBands - Math.PI / 2;
    const theta1 = ((lat + 1) * Math.PI) / latBands - Math.PI / 2;
    const cosT0 = Math.cos(theta0);
    const sinT0 = Math.sin(theta0);
    const cosT1 = Math.cos(theta1);
    const sinT1 = Math.sin(theta1);

    for (let lon = 0; lon < lonBands; lon++) {
      const phi0 = (lon * 2 * Math.PI) / lonBands;
      const phi1 = ((lon + 1) * 2 * Math.PI) / lonBands;

      const x00 = cosT0 * Math.cos(phi0);
      const y00 = cosT0 * Math.sin(phi0);
      const z00 = sinT0;

      const x10 = cosT1 * Math.cos(phi0);
      const y10 = cosT1 * Math.sin(phi0);
      const z10 = sinT1;

      const x11 = cosT1 * Math.cos(phi1);
      const y11 = cosT1 * Math.sin(phi1);
      const z11 = sinT1;

      const x01 = cosT0 * Math.cos(phi1);
      const y01 = cosT0 * Math.sin(phi1);
      const z01 = sinT0;

      verts.push(x00, y00, z00, x10, y10, z10, x11, y11, z11);
      verts.push(x00, y00, z00, x11, y11, z11, x01, y01, z01);
    }
  }
  return new Float32Array(verts);
}

/**
 * Custom MapLibre GL 3D WebGL Layer (`id: 'chronomap-spacetime-cube'`) rendering:
 * 1. **Elevated Time-Ribbon & Ground Curtain** (35m -> 560m linear Z-extrusion colored by mode, translucent curtain alpha `0.08`)
 * 2. **3D Glass Dwell Monoliths** (hexagonal translucent glass pillars from street level to stop departure altitude + glowing top caps)
 * 3. **Live Sky-Beacon & Laser Plumb-Line** (glowing 3D sphere at current playback progress `p` + vertical hairline laser to street level)
 *
 * Activated ONLY when Space-Time Cube mode is toggled ON so normal playback
 * incurs strictly zero extra GPU passes. Per-frame updates perform zero heap allocations.
 */
export class SpaceTimeCubeWebGLLayer implements maplibregl.CustomLayerInterface {
  public readonly id = SPACE_TIME_CUBE_LAYER_ID;
  public readonly type = 'custom' as const;
  public readonly renderingMode = '3d' as const;

  private map: maplibregl.Map | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private contextLost = false;
  private onContextLostBound: ((e: Event) => void) | null = null;
  private onContextRestoredBound: (() => void) | null = null;
  private staticProgram: WebGLProgram | null = null;
  private beaconProgram: WebGLProgram | null = null;

  // Static shader locations
  private aPosLoc = -1;
  private aColorLoc = -1;
  private aTimeLoc = -1;
  private uMatrixLoc: WebGLUniformLocation | null = null;
  private uCurrentProgressLoc: WebGLUniformLocation | null = null;
  private uFutureAlphaLoc: WebGLUniformLocation | null = null;

  // Beacon shader locations
  private aUnitPosLoc = -1;
  private uBeaconMatrixLoc: WebGLUniformLocation | null = null;
  private uBeaconOriginLoc: WebGLUniformLocation | null = null;
  private uBeaconScaleLoc: WebGLUniformLocation | null = null;
  private uBeaconColorLoc: WebGLUniformLocation | null = null;

  // Static GPU buffers uploaded once per trip
  private curtainBuffer: WebGLBuffer | null = null;
  private curtainVertexCount = 0;
  private ribbonMeshBuffer: WebGLBuffer | null = null;
  private ribbonMeshVertexCount = 0;
  private ribbonLineBuffer: WebGLBuffer | null = null;
  private ribbonLineVertexCount = 0;
  private monolithWallsBuffer: WebGLBuffer | null = null;
  private monolithWallsVertexCount = 0;
  private monolithCapsBuffer: WebGLBuffer | null = null;
  private monolithCapsVertexCount = 0;
  private monolithEdgesBuffer: WebGLBuffer | null = null;
  private monolithEdgesVertexCount = 0;

  // Static unit primitives for zero-allocation Sky-Beacon & Laser Plumb-Line
  private sphereBuffer: WebGLBuffer | null = null;
  private sphereVertexCount = 0;
  private plumbLineBuffer: WebGLBuffer | null = null;

  private inputData: SpaceTimeCubeTimelineInput | null = null;
  private buffersDirty = false;
  private visible = false;

  // Mutable live beacon state (zero allocation on 120Hz updates)
  private currentProgress = 0;
  private beaconLng = 0;
  private beaconLat = 0;
  private beaconAltM = SPACE_TIME_BASE_ALTITUDE_M;
  private beaconRgb: [number, number, number] = [0.133, 0.827, 0.933];
  private hasBeacon = false;

  public setTimelineData(data: SpaceTimeCubeTimelineInput | null): void {
    this.inputData = data;
    this.buffersDirty = true;
    this.hasBeacon = false;
    this.map?.triggerRepaint();
  }

  public setLiveState(
    progress: number,
    lng: number,
    lat: number,
    mode: TransportMode,
    visible: boolean
  ): void {
    this.currentProgress = clamp(progress, 0, 1);
    this.beaconLng = lng;
    this.beaconLat = lat;
    this.beaconAltM = computeSpaceTimeAltitudeM(this.currentProgress);
    const rgb = hexToRgbNorm(MODE_COLORS[mode] ?? '#22d3ee');
    this.beaconRgb[0] = rgb[0];
    this.beaconRgb[1] = rgb[1];
    this.beaconRgb[2] = rgb[2];
    this.visible = visible;
    this.hasBeacon = Number.isFinite(lng) && Number.isFinite(lat);
    if (visible && this.inputData) {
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
        this.staticProgram = null;
        this.beaconProgram = null;
        this.curtainBuffer = null;
        this.ribbonMeshBuffer = null;
        this.ribbonLineBuffer = null;
        this.monolithWallsBuffer = null;
        this.monolithCapsBuffer = null;
        this.monolithEdgesBuffer = null;
        this.sphereBuffer = null;
        this.plumbLineBuffer = null;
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
    const svs = compileShader(gl, gl.VERTEX_SHADER, STATIC_VS_SRC);
    const sfs = compileShader(gl, gl.FRAGMENT_SHADER, STATIC_FS_SRC);
    if (svs && sfs) {
      const prog = gl.createProgram();
      if (prog) {
        gl.attachShader(prog, svs);
        gl.attachShader(prog, sfs);
        gl.linkProgram(prog);
        gl.deleteShader(svs);
        gl.deleteShader(sfs);
        if (gl.getProgramParameter(prog, gl.LINK_STATUS)) {
          this.staticProgram = prog;
          this.aPosLoc = gl.getAttribLocation(prog, 'a_pos');
          this.aColorLoc = gl.getAttribLocation(prog, 'a_color');
          this.aTimeLoc = gl.getAttribLocation(prog, 'a_timeNorm');
          this.uMatrixLoc = gl.getUniformLocation(prog, 'u_matrix');
          this.uCurrentProgressLoc = gl.getUniformLocation(prog, 'u_currentProgress');
          this.uFutureAlphaLoc = gl.getUniformLocation(prog, 'u_futureAlphaScale');
        } else {
          gl.deleteProgram(prog);
        }
      }
    }

    const bvs = compileShader(gl, gl.VERTEX_SHADER, BEACON_VS_SRC);
    const bfs = compileShader(gl, gl.FRAGMENT_SHADER, BEACON_FS_SRC);
    if (bvs && bfs) {
      const prog = gl.createProgram();
      if (prog) {
        gl.attachShader(prog, bvs);
        gl.attachShader(prog, bfs);
        gl.linkProgram(prog);
        gl.deleteShader(bvs);
        gl.deleteShader(bfs);
        if (gl.getProgramParameter(prog, gl.LINK_STATUS)) {
          this.beaconProgram = prog;
          this.aUnitPosLoc = gl.getAttribLocation(prog, 'a_unitPos');
          this.uBeaconMatrixLoc = gl.getUniformLocation(prog, 'u_matrix');
          this.uBeaconOriginLoc = gl.getUniformLocation(prog, 'u_origin');
          this.uBeaconScaleLoc = gl.getUniformLocation(prog, 'u_scale');
          this.uBeaconColorLoc = gl.getUniformLocation(prog, 'u_color');
        } else {
          gl.deleteProgram(prog);
        }
      }
    }

    // Upload reusable unit sphere & unit vertical plumb-line VBOs once
    const sphereVerts = buildUnitSphereTriangles(8, 12);
    this.sphereBuffer = gl.createBuffer();
    if (this.sphereBuffer) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.sphereBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, sphereVerts, gl.STATIC_DRAW);
      this.sphereVertexCount = sphereVerts.length / 3;
    }

    const plumbVerts = new Float32Array([0, 0, 0, 0, 0, 1]);
    this.plumbLineBuffer = gl.createBuffer();
    if (this.plumbLineBuffer) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.plumbLineBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, plumbVerts, gl.STATIC_DRAW);
    }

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
    this.disposeTripBuffers(gl);
    if (this.sphereBuffer) {
      gl.deleteBuffer(this.sphereBuffer);
      this.sphereBuffer = null;
    }
    if (this.plumbLineBuffer) {
      gl.deleteBuffer(this.plumbLineBuffer);
      this.plumbLineBuffer = null;
    }
    if (this.staticProgram) {
      gl.deleteProgram(this.staticProgram);
      this.staticProgram = null;
    }
    if (this.beaconProgram) {
      gl.deleteProgram(this.beaconProgram);
      this.beaconProgram = null;
    }
    this.map = null;
  }

  private disposeTripBuffers(gl: WebGLRenderingContext): void {
    const bufs = [
      this.curtainBuffer,
      this.ribbonMeshBuffer,
      this.ribbonLineBuffer,
      this.monolithWallsBuffer,
      this.monolithCapsBuffer,
      this.monolithEdgesBuffer,
    ];
    for (const b of bufs) {
      if (b) gl.deleteBuffer(b);
    }
    this.curtainBuffer = null;
    this.ribbonMeshBuffer = null;
    this.ribbonLineBuffer = null;
    this.monolithWallsBuffer = null;
    this.monolithCapsBuffer = null;
    this.monolithEdgesBuffer = null;
    this.curtainVertexCount = 0;
    this.ribbonMeshVertexCount = 0;
    this.ribbonLineVertexCount = 0;
    this.monolithWallsVertexCount = 0;
    this.monolithCapsVertexCount = 0;
    this.monolithEdgesVertexCount = 0;
  }

  private uploadStaticBuffer(
    gl: WebGLRenderingContext,
    data: Float32Array
  ): WebGLBuffer | null {
    if (data.length === 0) return null;
    const buf = gl.createBuffer();
    if (!buf) return null;
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    return buf;
  }

  private rebuildBuffers(gl: WebGLRenderingContext): void {
    this.disposeTripBuffers(gl);
    this.buffersDirty = false;
    const data = this.inputData;
    if (!data || data.count < 2) return;

    const { trip, count, times, lats, lngs, modeIndices } = data;
    const totalSpanMs = Math.max(1, trip.endTimeMs - trip.startTimeMs);

    // 1. Sample timeline vertices (bounded to MAX_RIBBON_SAMPLES for crisp 120Hz mobile GPU perf)
    const stride = Math.max(1, Math.ceil(count / MAX_RIBBON_SAMPLES));
    const sampleIndices: number[] = [];
    for (let i = 0; i < count; i += stride) {
      sampleIndices.push(i);
    }
    if (sampleIndices[sampleIndices.length - 1] !== count - 1) {
      sampleIndices.push(count - 1);
    }
    const n = sampleIndices.length;

    // Vertex layout: [x, y, z, r, g, b, a, timeNorm] = 8 floats
    const curtainArr = new Float32Array(n * 2 * 8);
    const ribbonMeshArr = new Float32Array(n * 2 * 8);
    const ribbonLineArr = new Float32Array(n * 8);

    const skyCoords = new Array<{ x: number; y: number; z: number; mScale: number }>(n);
    const sampleColors = new Array<[number, number, number]>(n);
    const sampleTimes = new Float32Array(n);

    for (let k = 0; k < n; k++) {
      const idx = sampleIndices[k];
      const timeNorm = clamp((times[idx] - trip.startTimeMs) / totalSpanMs, 0, 1);
      const altM = computeSpaceTimeAltitudeM(timeNorm);
      const mcSky = maplibregl.MercatorCoordinate.fromLngLat(
        [lngs[idx], lats[idx]],
        altM
      );
      const mcGround = maplibregl.MercatorCoordinate.fromLngLat(
        [lngs[idx], lats[idx]],
        0
      );
      const mScale = mcSky.meterInMercatorCoordinateUnits();
      const mode = MODE_LIST[modeIndices[idx]] ?? 'WALKING';
      const rgb = hexToRgbNorm(MODE_COLORS[mode] ?? '#22d3ee');

      skyCoords[k] = { x: mcSky.x, y: mcSky.y, z: mcSky.z, mScale };
      sampleColors[k] = rgb;
      sampleTimes[k] = timeNorm;

      // Ground Curtain strip (translucent vertical alpha 0.08 dropping to street level)
      const cOff = k * 16;
      curtainArr[cOff] = mcSky.x;
      curtainArr[cOff + 1] = mcSky.y;
      curtainArr[cOff + 2] = mcSky.z;
      curtainArr[cOff + 3] = rgb[0];
      curtainArr[cOff + 4] = rgb[1];
      curtainArr[cOff + 5] = rgb[2];
      curtainArr[cOff + 6] = SPACE_TIME_CURTAIN_ALPHA;
      curtainArr[cOff + 7] = timeNorm;

      curtainArr[cOff + 8] = mcGround.x;
      curtainArr[cOff + 9] = mcGround.y;
      curtainArr[cOff + 10] = mcGround.z;
      curtainArr[cOff + 11] = rgb[0];
      curtainArr[cOff + 12] = rgb[1];
      curtainArr[cOff + 13] = rgb[2];
      curtainArr[cOff + 14] = SPACE_TIME_CURTAIN_ALPHA * 0.35;
      curtainArr[cOff + 15] = timeNorm;

      // Crisp core centerline along elevated sky curve
      const lOff = k * 8;
      ribbonLineArr[lOff] = mcSky.x;
      ribbonLineArr[lOff + 1] = mcSky.y;
      ribbonLineArr[lOff + 2] = mcSky.z;
      ribbonLineArr[lOff + 3] = Math.min(1, rgb[0] + 0.25);
      ribbonLineArr[lOff + 4] = Math.min(1, rgb[1] + 0.25);
      ribbonLineArr[lOff + 5] = Math.min(1, rgb[2] + 0.25);
      ribbonLineArr[lOff + 6] = 0.98;
      ribbonLineArr[lOff + 7] = timeNorm;
    }

    // Build bold 3D architectural elevated ribbon mesh (~9m half-width perpendicular to path)
    for (let k = 0; k < n; k++) {
      const cur = skyCoords[k];
      const prev = skyCoords[Math.max(0, k - 1)];
      const next = skyCoords[Math.min(n - 1, k + 1)];
      let dx = next.x - prev.x;
      let dy = next.y - prev.y;
      const len = Math.hypot(dx, dy);
      if (len > 1e-12) {
        dx /= len;
        dy /= len;
      } else {
        dx = 1;
        dy = 0;
      }
      const nx = -dy * cur.mScale * 9.5;
      const ny = dx * cur.mScale * 9.5;
      const rgb = sampleColors[k];
      const tNorm = sampleTimes[k];

      const rOff = k * 16;
      ribbonMeshArr[rOff] = cur.x + nx;
      ribbonMeshArr[rOff + 1] = cur.y + ny;
      ribbonMeshArr[rOff + 2] = cur.z;
      ribbonMeshArr[rOff + 3] = rgb[0];
      ribbonMeshArr[rOff + 4] = rgb[1];
      ribbonMeshArr[rOff + 5] = rgb[2];
      ribbonMeshArr[rOff + 6] = 0.88;
      ribbonMeshArr[rOff + 7] = tNorm;

      ribbonMeshArr[rOff + 8] = cur.x - nx;
      ribbonMeshArr[rOff + 9] = cur.y - ny;
      ribbonMeshArr[rOff + 10] = cur.z;
      ribbonMeshArr[rOff + 11] = rgb[0];
      ribbonMeshArr[rOff + 12] = rgb[1];
      ribbonMeshArr[rOff + 13] = rgb[2];
      ribbonMeshArr[rOff + 14] = 0.88;
      ribbonMeshArr[rOff + 15] = tNorm;
    }

    this.curtainBuffer = this.uploadStaticBuffer(gl, curtainArr);
    this.curtainVertexCount = n * 2;
    this.ribbonMeshBuffer = this.uploadStaticBuffer(gl, ribbonMeshArr);
    this.ribbonMeshVertexCount = n * 2;
    this.ribbonLineBuffer = this.uploadStaticBuffer(gl, ribbonLineArr);
    this.ribbonLineVertexCount = n;

    // 2. 3D Glass Dwell Monoliths (hexagonal glass time-pillars for stops >= 3 min)
    const monoliths = buildSpaceTimeMonolithSpecs(trip);
    if (monoliths.length > 0) {
      const wallVerts: number[] = [];
      const capVerts: number[] = [];
      const edgeVerts: number[] = [];

      const pushV = (
        arr: number[],
        x: number,
        y: number,
        z: number,
        r: number,
        g: number,
        b: number,
        a: number,
        t: number
      ) => {
        arr.push(x, y, z, r, g, b, a, t);
      };

      for (let m = 0; m < monoliths.length; m++) {
        const spec = monoliths[m];
        const mcBase = maplibregl.MercatorCoordinate.fromLngLat(
          [spec.lng, spec.lat],
          spec.baseAltitudeM
        );
        const mcTop = maplibregl.MercatorCoordinate.fromLngLat(
          [spec.lng, spec.lat],
          spec.topAltitudeM
        );
        const rMerc = spec.radiusMeters * mcBase.meterInMercatorCoordinateUnits();

        const ringX = new Float64Array(HEX_SIDES);
        const ringY = new Float64Array(HEX_SIDES);
        for (let s = 0; s < HEX_SIDES; s++) {
          const ang = (s * Math.PI * 2) / HEX_SIDES + Math.PI / 6;
          ringX[s] = mcBase.x + Math.cos(ang) * rMerc;
          ringY[s] = mcBase.y + Math.sin(ang) * rMerc;
        }

        // Translucent emerald/cyan architectural glass palette
        const wallR = 0.14;
        const wallG = 0.82;
        const wallB = 0.90;
        const capR = 0.42;
        const capG = 0.98;
        const capB = 0.82;

        for (let s = 0; s < HEX_SIDES; s++) {
          const next = (s + 1) % HEX_SIDES;
          const x0 = ringX[s];
          const y0 = ringY[s];
          const x1 = ringX[next];
          const y1 = ringY[next];
          const z0 = mcBase.z;
          const z1 = mcTop.z;

          // Two triangles per hexagonal glass wall face
          pushV(wallVerts, x0, y0, z0, wallR, wallG, wallB, 0.12, spec.arrivalTimeNorm);
          pushV(wallVerts, x1, y1, z0, wallR, wallG, wallB, 0.12, spec.arrivalTimeNorm);
          pushV(wallVerts, x1, y1, z1, wallR, wallG, wallB, 0.28, spec.departureTimeNorm);

          pushV(wallVerts, x0, y0, z0, wallR, wallG, wallB, 0.12, spec.arrivalTimeNorm);
          pushV(wallVerts, x1, y1, z1, wallR, wallG, wallB, 0.28, spec.departureTimeNorm);
          pushV(wallVerts, x0, y0, z1, wallR, wallG, wallB, 0.28, spec.departureTimeNorm);

          // Glowing hexagonal top cap fan triangle
          pushV(capVerts, mcTop.x, mcTop.y, z1, 0.9, 1.0, 0.98, 0.86, spec.departureTimeNorm);
          pushV(capVerts, x0, y0, z1, capR, capG, capB, 0.72, spec.departureTimeNorm);
          pushV(capVerts, x1, y1, z1, capR, capG, capB, 0.72, spec.departureTimeNorm);

          // Crisp vertical glass ribs + top rim wireframe edges
          pushV(edgeVerts, x0, y0, z0, capR, capG, capB, 0.32, spec.arrivalTimeNorm);
          pushV(edgeVerts, x0, y0, z1, capR, capG, capB, 0.78, spec.departureTimeNorm);
          pushV(edgeVerts, x0, y0, z1, 0.95, 1.0, 1.0, 0.94, spec.departureTimeNorm);
          pushV(edgeVerts, x1, y1, z1, 0.95, 1.0, 1.0, 0.94, spec.departureTimeNorm);
        }
      }

      this.monolithWallsBuffer = this.uploadStaticBuffer(gl, new Float32Array(wallVerts));
      this.monolithWallsVertexCount = wallVerts.length / 8;
      this.monolithCapsBuffer = this.uploadStaticBuffer(gl, new Float32Array(capVerts));
      this.monolithCapsVertexCount = capVerts.length / 8;
      this.monolithEdgesBuffer = this.uploadStaticBuffer(gl, new Float32Array(edgeVerts));
      this.monolithEdgesVertexCount = edgeVerts.length / 8;
    }
  }

  private bindStaticAttributes(gl: WebGLRenderingContext, buffer: WebGLBuffer): void {
    const stride = 8 * 4;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    if (this.aPosLoc >= 0) {
      gl.enableVertexAttribArray(this.aPosLoc);
      gl.vertexAttribPointer(this.aPosLoc, 3, gl.FLOAT, false, stride, 0);
    }
    if (this.aColorLoc >= 0) {
      gl.enableVertexAttribArray(this.aColorLoc);
      gl.vertexAttribPointer(this.aColorLoc, 4, gl.FLOAT, false, stride, 3 * 4);
    }
    if (this.aTimeLoc >= 0) {
      gl.enableVertexAttribArray(this.aTimeLoc);
      gl.vertexAttribPointer(this.aTimeLoc, 1, gl.FLOAT, false, stride, 7 * 4);
    }
  }

  public render(
    gl: WebGL2RenderingContext,
    options: maplibregl.CustomRenderMethodInput
  ): void {
    if (this.contextLost || !this.visible || !this.staticProgram || !this.inputData) return;
    // Street-level Mercator custom WebGL guard: never draw distorted artifacts on curved 3D Earth
    if (this.map && typeof this.map.getZoom === 'function' && this.map.getZoom() < 7.2) {
      return;
    }

    if (this.buffersDirty) {
      this.rebuildBuffers(gl);
    }
    if (!this.curtainBuffer && !this.ribbonMeshBuffer) return;

    const rawMatrix =
      options &&
      typeof options === 'object' &&
      'defaultProjectionData' in options &&
      options.defaultProjectionData?.mainMatrix
        ? options.defaultProjectionData.mainMatrix
        : (options as unknown as Float32Array | number[]);
    if (!rawMatrix) return;

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(false);

    // Pass 1: Static Elevated Time-Ribbon, Ground Curtain & 3D Glass Dwell Monoliths
    gl.useProgram(this.staticProgram);
    gl.uniformMatrix4fv(this.uMatrixLoc, false, rawMatrix as Float32Array);
    gl.uniform1f(this.uCurrentProgressLoc, this.currentProgress);

    // 1a. Vertical Translucent Ground Curtain (alpha: 0.08)
    if (this.curtainBuffer && this.curtainVertexCount > 0) {
      gl.uniform1f(this.uFutureAlphaLoc, 0.35);
      this.bindStaticAttributes(gl, this.curtainBuffer);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, this.curtainVertexCount);
    }

    // 1b. 3D Glass Dwell Monolith walls, glowing caps & crisp vertical ribs
    if (this.monolithWallsBuffer && this.monolithWallsVertexCount > 0) {
      gl.uniform1f(this.uFutureAlphaLoc, 0.42);
      this.bindStaticAttributes(gl, this.monolithWallsBuffer);
      gl.drawArrays(gl.TRIANGLES, 0, this.monolithWallsVertexCount);
    }
    if (this.monolithCapsBuffer && this.monolithCapsVertexCount > 0) {
      gl.uniform1f(this.uFutureAlphaLoc, 0.48);
      this.bindStaticAttributes(gl, this.monolithCapsBuffer);
      gl.drawArrays(gl.TRIANGLES, 0, this.monolithCapsVertexCount);
    }
    if (this.monolithEdgesBuffer && this.monolithEdgesVertexCount > 0) {
      gl.uniform1f(this.uFutureAlphaLoc, 0.45);
      this.bindStaticAttributes(gl, this.monolithEdgesBuffer);
      gl.drawArrays(gl.LINES, 0, this.monolithEdgesVertexCount);
    }

    // 1c. Elevated 3D Time-Ribbon mesh + white-hot core line
    if (this.ribbonMeshBuffer && this.ribbonMeshVertexCount > 0) {
      gl.uniform1f(this.uFutureAlphaLoc, 0.22);
      this.bindStaticAttributes(gl, this.ribbonMeshBuffer);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, this.ribbonMeshVertexCount);
    }
    if (this.ribbonLineBuffer && this.ribbonLineVertexCount > 0) {
      gl.uniform1f(this.uFutureAlphaLoc, 0.25);
      this.bindStaticAttributes(gl, this.ribbonLineBuffer);
      gl.drawArrays(gl.LINE_STRIP, 0, this.ribbonLineVertexCount);
    }

    // Pass 2: Live Sky-Beacon 3D Sphere & Vertical Laser Plumb-Line (zero allocations)
    if (
      this.hasBeacon &&
      this.beaconProgram &&
      this.sphereBuffer &&
      this.plumbLineBuffer
    ) {
      const mcSky = maplibregl.MercatorCoordinate.fromLngLat(
        [this.beaconLng, this.beaconLat],
        this.beaconAltM
      );
      const mcGround = maplibregl.MercatorCoordinate.fromLngLat(
        [this.beaconLng, this.beaconLat],
        0
      );
      const mScale = mcSky.meterInMercatorCoordinateUnits();

      gl.useProgram(this.beaconProgram);
      gl.uniformMatrix4fv(this.uBeaconMatrixLoc, false, rawMatrix as Float32Array);

      // 2a. Vertical hairline laser plumb-line dropping straight down to street level
      gl.bindBuffer(gl.ARRAY_BUFFER, this.plumbLineBuffer);
      if (this.aUnitPosLoc >= 0) {
        gl.enableVertexAttribArray(this.aUnitPosLoc);
        gl.vertexAttribPointer(this.aUnitPosLoc, 3, gl.FLOAT, false, 0, 0);
      }
      gl.uniform3f(this.uBeaconOriginLoc, mcGround.x, mcGround.y, mcGround.z);
      gl.uniform3f(this.uBeaconScaleLoc, 1.0, 1.0, mcSky.z - mcGround.z);
      gl.uniform4f(
        this.uBeaconColorLoc,
        Math.min(1, this.beaconRgb[0] + 0.35),
        Math.min(1, this.beaconRgb[1] + 0.35),
        Math.min(1, this.beaconRgb[2] + 0.35),
        0.92
      );
      gl.drawArrays(gl.LINES, 0, 2);

      // 2b. Glowing outer halo + crisp inner 3D Sky-Beacon sphere riding the elevated curve
      gl.bindBuffer(gl.ARRAY_BUFFER, this.sphereBuffer);
      if (this.aUnitPosLoc >= 0) {
        gl.enableVertexAttribArray(this.aUnitPosLoc);
        gl.vertexAttribPointer(this.aUnitPosLoc, 3, gl.FLOAT, false, 0, 0);
      }
      const outerR = mScale * 26;
      gl.uniform3f(this.uBeaconOriginLoc, mcSky.x, mcSky.y, mcSky.z);
      gl.uniform3f(this.uBeaconScaleLoc, outerR, outerR, outerR);
      gl.uniform4f(
        this.uBeaconColorLoc,
        this.beaconRgb[0],
        this.beaconRgb[1],
        this.beaconRgb[2],
        0.34
      );
      gl.drawArrays(gl.TRIANGLES, 0, this.sphereVertexCount);

      const coreR = mScale * 13;
      gl.uniform3f(this.uBeaconScaleLoc, coreR, coreR, coreR);
      gl.uniform4f(this.uBeaconColorLoc, 1.0, 1.0, 1.0, 0.96);
      gl.drawArrays(gl.TRIANGLES, 0, this.sphereVertexCount);
    }

    gl.depthMask(true);
  }
}
