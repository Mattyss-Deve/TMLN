import type {
  ActivitySubtype,
  SoundSettings,
  TransportMode,
} from '../types/timeline';
import { clamp } from './geo';
import { DEFAULT_SOUNDS } from './settings';

export type FoleyModeCategory =
  | 'WALKING'
  | 'RAIL'
  | 'SUBWAY'
  | 'ROAD'
  | 'FLYING'
  | 'STILL';

export type SpatialCueKind =
  | 'diorama'
  | 'ghost_overtake'
  | 'subway_enter'
  | 'subway_exit';

export interface SlipstreamParams {
  frequencyHz: number;
  q: number;
  gain: number;
}

export interface FoleyVoiceMix {
  walking: number;
  rail: number;
  subway: number;
  road: number;
  flying: number;
}

export interface SpatialFoleyTelemetryInput {
  isPlaying: boolean;
  speedKmh: number;
  effectiveMultiplier?: number;
  mode: TransportMode;
  activitySubtype?: ActivitySubtype;
  isSubway?: boolean;
  signedCurvatureDeg?: number;
  accelMps2?: number;
  brakeIntensity?: number;
  solarElevationDeg?: number;
  /** Bypass 50ms control-rate throttle (e.g. deterministic render or unit tests) */
  force?: boolean;
  /** Route audio primarily to MediaStreamDestination during offline video capture */
  renderMonitorSilent?: boolean;
}

export const FOLEY_CONTROL_INTERVAL_MS = 50; // Strict 20Hz control rate
export const FOLEY_SMOOTH_TAU_SEC = 0.06; // 60ms AudioParam.setTargetAtTime smoothing
export const SLIPSTREAM_MIN_HZ = 140;
export const SLIPSTREAM_MAX_HZ = 920;

/**
 * Maps ChronoMap's transport mode and fine-grained activity subtype into the
 * five acoustic synthesis environments (plus STILL).
 */
export function resolveFoleyModeCategory(
  mode: TransportMode,
  subtype?: ActivitySubtype,
  isSubway?: boolean
): FoleyModeCategory {
  if (isSubway || subtype === 'SUBWAY') return 'SUBWAY';
  if (mode === 'STILL' || subtype === 'STILL') return 'STILL';
  if (mode === 'FLYING' || subtype === 'FLYING') return 'FLYING';
  if (subtype === 'TRAM' || subtype === 'TRAIN') return 'RAIL';
  if (mode === 'WALKING' || subtype === 'WALKING' || subtype === 'RUNNING') {
    return 'WALKING';
  }
  if (
    mode === 'DRIVING' ||
    mode === 'CYCLING' ||
    subtype === 'DRIVING' ||
    subtype === 'BUS' ||
    subtype === 'CYCLING'
  ) {
    return 'ROAD';
  }
  if (mode === 'TRANSIT') return 'RAIL';
  return 'STILL';
}

/**
 * Computes aerodynamic slipstream bandpass frequency (`140Hz -> 920Hz`) and gain
 * from effective ground speed (km/h). Pure & deterministic.
 */
export function computeSlipstreamParams(
  effectiveSpeedKmh: number
): SlipstreamParams {
  const safeSpeed = Number.isFinite(effectiveSpeedKmh)
    ? Math.max(0, effectiveSpeedKmh)
    : 0;
  // Logarithmic-ish response so city speeds (5..80 km/h) feel tactile while
  // flights/high-speed rail top out smoothly at 920 Hz.
  const norm = clamp(Math.pow(safeSpeed / 240, 0.65), 0, 1);
  const frequencyHz = Number(
    (
      SLIPSTREAM_MIN_HZ +
      norm * (SLIPSTREAM_MAX_HZ - SLIPSTREAM_MIN_HZ)
    ).toFixed(2)
  );
  const q = Number((0.85 + norm * 0.75).toFixed(3));
  const gain = Number((safeSpeed > 0.3 ? 0.015 + norm * 0.135 : 0).toFixed(4));
  return { frequencyHz, q, gain };
}

/**
 * Computes normalized `[0, 1]` crossfade target gains for the five procedural
 * mode voices. Mode transitions crossfade smoothly via `setTargetAtTime`.
 */
export function computeModeMixWeights(
  category: FoleyModeCategory,
  speedKmh: number
): FoleyVoiceMix {
  const safeSpeed = Number.isFinite(speedKmh) ? Math.max(0, speedKmh) : 0;
  const motionGate = clamp(safeSpeed / 3.5, 0, 1);

  return {
    walking: category === 'WALKING' ? motionGate : 0,
    rail: category === 'RAIL' ? Math.max(0.25, motionGate) : 0,
    subway: category === 'SUBWAY' ? 1 : 0,
    road: category === 'ROAD' ? motionGate : 0,
    flying: category === 'FLYING' ? 1 : 0,
  };
}

/**
 * Computes organic footstep or dual-axle rail-joint cadence rate (Hz).
 */
export function computeCadenceHz(
  category: FoleyModeCategory,
  speedKmh: number,
  subtype?: ActivitySubtype
): number {
  const safeSpeed = Number.isFinite(speedKmh) ? Math.max(0, speedKmh) : 0;
  if (category === 'WALKING') {
    const isRunning = subtype === 'RUNNING' || safeSpeed >= 8.5;
    const base = isRunning ? 2.4 : 1.35;
    const scale = isRunning ? 0.09 : 0.14;
    return Number(clamp(base + safeSpeed * scale, 1.1, 3.8).toFixed(3));
  }
  if (category === 'RAIL') {
    // Dual-axle rail joint click-clack cadence scales with speed (~0.8Hz -> 6.5Hz)
    return Number(clamp(0.75 + (safeSpeed / 120) * 5.75, 0.75, 6.5).toFixed(3));
  }
  if (category === 'ROAD') {
    // Asphalt tire harmonic center frequency (Hz)
    return Number(clamp(62 + safeSpeed * 1.45, 62, 260).toFixed(2));
  }
  if (category === 'SUBWAY') {
    // Subterranean tunnel traction & resonance base frequency (Hz)
    return Number(clamp(72 + safeSpeed * 1.15, 72, 220).toFixed(2));
  }
  if (category === 'FLYING') {
    // Jet-stream high-altitude shimmer center frequency (Hz)
    return Number(clamp(760 + safeSpeed * 0.68, 760, 1480).toFixed(2));
  }
  return 0;
}

/**
 * Computes cornering/braking tire scrub intensity (`0..1`) modulated by route
 * curvature (`signedCurvatureDeg`) and longitudinal deceleration (`accelMps2 < 0`).
 */
export function computeCorneringScrub(
  signedCurvatureDeg: number,
  accelMps2: number,
  speedKmh: number
): number {
  const safeSpeed = Number.isFinite(speedKmh) ? Math.max(0, speedKmh) : 0;
  if (safeSpeed < 4) return 0;
  const speedScale = clamp(safeSpeed / 45, 0.15, 1);
  const curv = Number.isFinite(signedCurvatureDeg)
    ? Math.abs(signedCurvatureDeg)
    : 0;
  const curvFactor = clamp((curv - 6) / 38, 0, 1);
  const decel =
    Number.isFinite(accelMps2) && accelMps2 < -0.35
      ? clamp((-accelMps2 - 0.35) / 2.8, 0, 1)
      : 0;
  return Number(clamp((curvFactor * 0.65 + decel * 0.85) * speedScale, 0, 1).toFixed(4));
}

/**
 * Strictly clamps any stereo pan value into `[-1, +1]`, defaulting non-finite
 * inputs cleanly to center (`0`).
 */
export function clampStereoPan(pan: number): number {
  if (typeof pan !== 'number' || !Number.isFinite(pan)) return 0;
  return clamp(pan, -1, 1);
}

/**
 * Maps a screen-space horizontal pixel coordinate (`0..viewportWidth`) into a
 * clamped 3D stereo pan value in `[-1, +1]`.
 */
export function computeScreenSpacePan(
  screenX: number,
  viewportWidth: number
): number {
  if (
    !Number.isFinite(screenX) ||
    !Number.isFinite(viewportWidth) ||
    viewportWidth <= 0
  ) {
    return 0;
  }
  const normalized = (screenX / viewportWidth) * 2 - 1;
  return clampStereoPan(normalized);
}

interface PersistentFoleyGraph {
  masterGain: GainNode;
  speakerGain: GainNode;
  mediaStreamDest: MediaStreamAudioDestinationNode | null;
  // Reusable looped noise sources (single shared 2s procedural buffer)
  pinkNoiseSource: AudioBufferSourceNode;
  brownNoiseSource: AudioBufferSourceNode;
  // Layer 1: Aerodynamic slipstream
  slipstreamFilter: BiquadFilterNode;
  slipstreamGain: GainNode;
  // Layer 2a: Walking / Running footstep cadence
  footstepFilter: BiquadFilterNode;
  footstepVca: GainNode;
  footstepLfo: OscillatorNode;
  footstepLfoGain: GainNode;
  footstepMixGain: GainNode;
  // Layer 2b: Rail / Tram dual-axle click-clack + traction hum
  railFilter: BiquadFilterNode;
  railVca: GainNode;
  railLfo: OscillatorNode;
  railLfoGain: GainNode;
  tractionOsc: OscillatorNode;
  tractionFilter: BiquadFilterNode;
  tractionGain: GainNode;
  railMixGain: GainNode;
  // Layer 2c: Subterranean Subway Tunnel Resonator (LPF + stereo delay/comb echo)
  subwayLowpass: BiquadFilterNode;
  subwayDelayL: DelayNode;
  subwayDelayR: DelayNode;
  subwayFeedbackL: GainNode;
  subwayFeedbackR: GainNode;
  subwayPannerL: StereoPannerNode | null;
  subwayPannerR: StereoPannerNode | null;
  subwayMixGain: GainNode;
  // Layer 2d: Road / Bus / Cycling asphalt tire harmonic + cornering/braking scrub
  roadTireFilter: BiquadFilterNode;
  roadTireGain: GainNode;
  roadScrubFilter: BiquadFilterNode;
  roadScrubGain: GainNode;
  roadMixGain: GainNode;
  // Layer 2e: Flying cabin warmth + jet-stream shimmer
  cabinOsc: OscillatorNode;
  cabinGain: GainNode;
  jetFilter: BiquadFilterNode;
  jetGain: GainNode;
  flyingMixGain: GainNode;
  // Layer 3: Persistent 3D Stereo Cue voice (Diorama / Ghost Overtake / Subway Portal)
  cueOsc1: OscillatorNode;
  cueOsc2: OscillatorNode;
  cueGain: GainNode;
  cuePanner: StereoPannerNode | null;
}

function getAudioContextCtor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

function createStereoPannerSafe(ctx: AudioContext): StereoPannerNode | null {
  if (typeof ctx.createStereoPanner === 'function') {
    try {
      return ctx.createStereoPanner();
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Velocity-Reactive 3D Spatial Foley & Acoustic Environments Engine.
 * Maintains a single lazy `AudioContext`, pre-built reusable `2s` noise buffers,
 * and persistent DSP nodes modulated strictly at 20Hz (`50ms`) with zero per-frame
 * allocations.
 */
export class SpatialFoleyEngine {
  private ctx: AudioContext | null = null;
  private graph: PersistentFoleyGraph | null = null;
  private pinkBuffer: AudioBuffer | null = null;
  private brownBuffer: AudioBuffer | null = null;
  private settings: SoundSettings = { ...DEFAULT_SOUNDS };
  private isPro = true;
  private lastControlUpdateMs = -Infinity;
  private lastCategory: FoleyModeCategory = 'STILL';
  private wasPlaying = false;
  private suspendTimer: ReturnType<typeof setTimeout> | null = null;
  private visibilityListenerAttached = false;
  private previewActive = false;

  private readonly handleVisibilityChange = (): void => {
    if (typeof document === 'undefined' || !this.ctx) return;
    if (document.visibilityState === 'hidden') {
      this.cancelSuspendTimer();
      if (this.ctx.state === 'running') {
        void this.ctx.suspend().catch(() => {
          // Ignore suspend errors
        });
      }
    } else if (
      document.visibilityState === 'visible' &&
      (this.wasPlaying || this.previewActive) &&
      this.isFoleyActive()
    ) {
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {
          // Waiting for gesture unlock
        });
      }
    }
  };

  private attachVisibilityListener(): void {
    if (this.visibilityListenerAttached || typeof document === 'undefined') {
      return;
    }
    document.addEventListener('visibilitychange', this.handleVisibilityChange);
    this.visibilityListenerAttached = true;
  }

  private cancelSuspendTimer(): void {
    if (this.suspendTimer !== null) {
      clearTimeout(this.suspendTimer);
      this.suspendTimer = null;
    }
  }

  private scheduleSuspendAfterFade(): void {
    this.cancelSuspendTimer();
    if (!this.ctx || typeof setTimeout === 'undefined') return;
    this.suspendTimer = setTimeout(() => {
      this.suspendTimer = null;
      if (
        this.ctx &&
        this.ctx.state === 'running' &&
        !this.wasPlaying &&
        !this.previewActive
      ) {
        void this.ctx.suspend().catch(() => {
          // Ignore suspend errors
        });
      }
    }, 240);
  }

  public setSettings(next: SoundSettings, isPro?: boolean): void {
    this.settings = { ...next };
    if (typeof isPro === 'boolean') {
      this.isPro = isPro;
    }
    if (!this.isFoleyActive() && this.graph && this.ctx) {
      const now = this.ctx.currentTime;
      this.graph.masterGain.gain.setTargetAtTime(0.0001, now, FOLEY_SMOOTH_TAU_SEC);
      if (!this.previewActive) {
        this.scheduleSuspendAfterFade();
      }
    }
  }

  public setEntitlement(isPro: boolean): void {
    this.isPro = isPro;
    if (!this.isFoleyActive() && this.graph && this.ctx) {
      const now = this.ctx.currentTime;
      this.graph.masterGain.gain.setTargetAtTime(0.0001, now, FOLEY_SMOOTH_TAU_SEC);
    }
  }

  public isFoleyActive(): boolean {
    return (
      this.isPro &&
      this.settings.masterEnabled &&
      this.settings.masterVolume > 0 &&
      this.settings.spatialFoley &&
      this.settings.foleyIntensity > 0
    );
  }

  private getEffectiveGainScalar(): number {
    if (!this.settings.masterEnabled) return 0;
    const master = clamp(this.settings.masterVolume / 100, 0, 1);
    const intensity = clamp(this.settings.foleyIntensity / 100, 0, 1);
    return master * intensity;
  }

  public unlock(): AudioContext | null {
    const ctx = this.ensureContext();
    if (ctx && ctx.state === 'suspended') {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
        void ctx.resume().catch(() => {
          // Autoplay lock until direct gesture
        });
      }
    }
    return ctx;
  }

  private ensureContext(): AudioContext | null {
    if (this.ctx) return this.ctx;
    const Ctor = getAudioContextCtor();
    if (!Ctor) return null;
    try {
      this.ctx = new Ctor();
      this.attachVisibilityListener();
      return this.ctx;
    } catch {
      return null;
    }
  }

  private ensureNoiseBuffers(ctx: AudioContext): {
    pink: AudioBuffer;
    brown: AudioBuffer;
  } {
    if (
      this.pinkBuffer &&
      this.brownBuffer &&
      this.pinkBuffer.sampleRate === ctx.sampleRate
    ) {
      return { pink: this.pinkBuffer, brown: this.brownBuffer };
    }

    const length = Math.max(1024, Math.floor(ctx.sampleRate * 2));
    const pink = ctx.createBuffer(1, length, ctx.sampleRate);
    const brown = ctx.createBuffer(1, length, ctx.sampleRate);
    const pinkData = pink.getChannelData(0);
    const brownData = brown.getChannelData(0);

    // Deterministic LCG seed so procedural noise is reproducible & warm
    let seed = 0x51a7f01e;
    const nextRand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed / 0xffffffff) * 2 - 1;
    };

    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let brownLast = 0;
    for (let i = 0; i < length; i++) {
      const white = nextRand();
      b0 = 0.997 * b0 + white * 0.029;
      b1 = 0.985 * b1 + white * 0.032;
      b2 = 0.95 * b2 + white * 0.048;
      pinkData[i] = clamp((b0 + b1 + b2 + white * 0.06) * 1.35, -1, 1);

      brownLast = (brownLast + 0.024 * white) / 1.024;
      brownData[i] = clamp(brownLast * 3.1, -1, 1);
    }

    // Apply tiny crossfade at buffer seam (128 samples) so 2s loop is click-free
    const seam = Math.min(128, Math.floor(length / 8));
    for (let i = 0; i < seam; i++) {
      const t = i / seam;
      const tailIdx = length - seam + i;
      pinkData[tailIdx] = pinkData[tailIdx] * (1 - t) + pinkData[i] * t;
      brownData[tailIdx] = brownData[tailIdx] * (1 - t) + brownData[i] * t;
    }

    this.pinkBuffer = pink;
    this.brownBuffer = brown;
    return { pink, brown };
  }

  private ensureGraph(): PersistentFoleyGraph | null {
    const ctx = this.ensureContext();
    if (!ctx) return null;
    if (this.graph) return this.graph;

    try {
      const now = ctx.currentTime;
      const { pink, brown } = this.ensureNoiseBuffers(ctx);

      const masterGain = ctx.createGain();
      masterGain.gain.setValueAtTime(0.0001, now);

      const speakerGain = ctx.createGain();
      speakerGain.gain.setValueAtTime(1, now);
      masterGain.connect(speakerGain);
      speakerGain.connect(ctx.destination);

      let mediaStreamDest: MediaStreamAudioDestinationNode | null = null;
      if (typeof ctx.createMediaStreamDestination === 'function') {
        try {
          mediaStreamDest = ctx.createMediaStreamDestination();
          masterGain.connect(mediaStreamDest);
        } catch {
          mediaStreamDest = null;
        }
      }

      // Reusable looped noise generators
      const pinkNoiseSource = ctx.createBufferSource();
      pinkNoiseSource.buffer = pink;
      pinkNoiseSource.loop = true;

      const brownNoiseSource = ctx.createBufferSource();
      brownNoiseSource.buffer = brown;
      brownNoiseSource.loop = true;

      // 1. Aerodynamic Slipstream Bed (140Hz -> 920Hz)
      const slipstreamFilter = ctx.createBiquadFilter();
      slipstreamFilter.type = 'bandpass';
      slipstreamFilter.frequency.setValueAtTime(SLIPSTREAM_MIN_HZ, now);
      slipstreamFilter.Q.setValueAtTime(1.0, now);

      const slipstreamGain = ctx.createGain();
      slipstreamGain.gain.setValueAtTime(0.0001, now);

      pinkNoiseSource.connect(slipstreamFilter);
      slipstreamFilter.connect(slipstreamGain);
      slipstreamGain.connect(masterGain);

      // 2a. Walking / Running: Soft organic low-pass footstep cadence pulse
      const footstepFilter = ctx.createBiquadFilter();
      footstepFilter.type = 'lowpass';
      footstepFilter.frequency.setValueAtTime(240, now);
      footstepFilter.Q.setValueAtTime(1.2, now);

      const footstepVca = ctx.createGain();
      footstepVca.gain.setValueAtTime(0.45, now);

      const footstepLfo = ctx.createOscillator();
      footstepLfo.type = 'sine';
      footstepLfo.frequency.setValueAtTime(1.8, now);

      const footstepLfoGain = ctx.createGain();
      footstepLfoGain.gain.setValueAtTime(0.42, now);
      footstepLfo.connect(footstepLfoGain);
      footstepLfoGain.connect(footstepVca.gain);

      const footstepMixGain = ctx.createGain();
      footstepMixGain.gain.setValueAtTime(0.0001, now);

      brownNoiseSource.connect(footstepFilter);
      footstepFilter.connect(footstepVca);
      footstepVca.connect(footstepMixGain);
      footstepMixGain.connect(masterGain);

      // 2b. Tram / Train: Dual-axle metallic rail-joint click-clack + traction hum
      const railFilter = ctx.createBiquadFilter();
      railFilter.type = 'bandpass';
      railFilter.frequency.setValueAtTime(1420, now);
      railFilter.Q.setValueAtTime(3.2, now);

      const railVca = ctx.createGain();
      railVca.gain.setValueAtTime(0.35, now);

      const railLfo = ctx.createOscillator();
      railLfo.type = 'sawtooth';
      railLfo.frequency.setValueAtTime(2.0, now);

      const railLfoGain = ctx.createGain();
      railLfoGain.gain.setValueAtTime(0.32, now);
      railLfo.connect(railLfoGain);
      railLfoGain.connect(railVca.gain);

      const tractionOsc = ctx.createOscillator();
      tractionOsc.type = 'triangle';
      tractionOsc.frequency.setValueAtTime(125, now);

      const tractionFilter = ctx.createBiquadFilter();
      tractionFilter.type = 'lowpass';
      tractionFilter.frequency.setValueAtTime(420, now);

      const tractionGain = ctx.createGain();
      tractionGain.gain.setValueAtTime(0.032, now);

      const railMixGain = ctx.createGain();
      railMixGain.gain.setValueAtTime(0.0001, now);

      pinkNoiseSource.connect(railFilter);
      railFilter.connect(railVca);
      railVca.connect(railMixGain);

      tractionOsc.connect(tractionFilter);
      tractionFilter.connect(tractionGain);
      tractionGain.connect(railMixGain);
      railMixGain.connect(masterGain);

      // 2c. Subterranean Subway Tunnel Resonator (LPF + stereo delay/comb echo)
      const subwayLowpass = ctx.createBiquadFilter();
      subwayLowpass.type = 'lowpass';
      subwayLowpass.frequency.setValueAtTime(185, now);
      subwayLowpass.Q.setValueAtTime(2.6, now);

      const subwayDelayL = ctx.createDelay(0.15);
      subwayDelayL.delayTime.setValueAtTime(0.023, now);
      const subwayDelayR = ctx.createDelay(0.15);
      subwayDelayR.delayTime.setValueAtTime(0.037, now);

      const subwayFeedbackL = ctx.createGain();
      subwayFeedbackL.gain.setValueAtTime(0.42, now);
      const subwayFeedbackR = ctx.createGain();
      subwayFeedbackR.gain.setValueAtTime(0.42, now);

      const subwayPannerL = createStereoPannerSafe(ctx);
      const subwayPannerR = createStereoPannerSafe(ctx);
      if (subwayPannerL) subwayPannerL.pan.setValueAtTime(-0.65, now);
      if (subwayPannerR) subwayPannerR.pan.setValueAtTime(0.65, now);

      const subwayMixGain = ctx.createGain();
      subwayMixGain.gain.setValueAtTime(0.0001, now);

      brownNoiseSource.connect(subwayLowpass);
      subwayLowpass.connect(subwayMixGain);
      subwayLowpass.connect(subwayDelayL);
      subwayLowpass.connect(subwayDelayR);

      subwayDelayL.connect(subwayFeedbackL);
      subwayFeedbackL.connect(subwayDelayL);
      subwayDelayR.connect(subwayFeedbackR);
      subwayFeedbackR.connect(subwayDelayR);

      if (subwayPannerL && subwayPannerR) {
        subwayDelayL.connect(subwayPannerL);
        subwayPannerL.connect(subwayMixGain);
        subwayDelayR.connect(subwayPannerR);
        subwayPannerR.connect(subwayMixGain);
      } else {
        subwayDelayL.connect(subwayMixGain);
        subwayDelayR.connect(subwayMixGain);
      }
      subwayMixGain.connect(masterGain);

      // 2d. Road / Bus / Cycling: Asphalt tire harmonic + cornering/braking scrub
      const roadTireFilter = ctx.createBiquadFilter();
      roadTireFilter.type = 'bandpass';
      roadTireFilter.frequency.setValueAtTime(110, now);
      roadTireFilter.Q.setValueAtTime(1.4, now);

      const roadTireGain = ctx.createGain();
      roadTireGain.gain.setValueAtTime(0.075, now);

      const roadScrubFilter = ctx.createBiquadFilter();
      roadScrubFilter.type = 'bandpass';
      roadScrubFilter.frequency.setValueAtTime(840, now);
      roadScrubFilter.Q.setValueAtTime(2.5, now);

      const roadScrubGain = ctx.createGain();
      roadScrubGain.gain.setValueAtTime(0.0001, now);

      const roadMixGain = ctx.createGain();
      roadMixGain.gain.setValueAtTime(0.0001, now);

      brownNoiseSource.connect(roadTireFilter);
      roadTireFilter.connect(roadTireGain);
      roadTireGain.connect(roadMixGain);

      pinkNoiseSource.connect(roadScrubFilter);
      roadScrubFilter.connect(roadScrubGain);
      roadScrubGain.connect(roadMixGain);
      roadMixGain.connect(masterGain);

      // 2e. Flying: Cabin pressurization warmth + airy jet-stream shimmer
      const cabinOsc = ctx.createOscillator();
      cabinOsc.type = 'sine';
      cabinOsc.frequency.setValueAtTime(88, now);

      const cabinGain = ctx.createGain();
      cabinGain.gain.setValueAtTime(0.045, now);

      const jetFilter = ctx.createBiquadFilter();
      jetFilter.type = 'bandpass';
      jetFilter.frequency.setValueAtTime(1020, now);
      jetFilter.Q.setValueAtTime(0.85, now);

      const jetGain = ctx.createGain();
      jetGain.gain.setValueAtTime(0.068, now);

      const flyingMixGain = ctx.createGain();
      flyingMixGain.gain.setValueAtTime(0.0001, now);

      cabinOsc.connect(cabinGain);
      cabinGain.connect(flyingMixGain);

      pinkNoiseSource.connect(jetFilter);
      jetFilter.connect(jetGain);
      jetGain.connect(flyingMixGain);
      flyingMixGain.connect(masterGain);

      // 3. Persistent 3D Stereo Cue voice (Diorama / Ghost Overtake / Subway Portal)
      const cueOsc1 = ctx.createOscillator();
      cueOsc1.type = 'sine';
      cueOsc1.frequency.setValueAtTime(587.33, now);

      const cueOsc2 = ctx.createOscillator();
      cueOsc2.type = 'triangle';
      cueOsc2.frequency.setValueAtTime(880, now);

      const cueGain = ctx.createGain();
      cueGain.gain.setValueAtTime(0.0001, now);

      const cuePanner = createStereoPannerSafe(ctx);
      cueOsc1.connect(cueGain);
      cueOsc2.connect(cueGain);
      if (cuePanner) {
        cueGain.connect(cuePanner);
        cuePanner.connect(masterGain);
      } else {
        cueGain.connect(masterGain);
      }

      // Start all persistent sources once
      pinkNoiseSource.start(now);
      brownNoiseSource.start(now);
      footstepLfo.start(now);
      railLfo.start(now);
      tractionOsc.start(now);
      cabinOsc.start(now);
      cueOsc1.start(now);
      cueOsc2.start(now);

      this.graph = {
        masterGain,
        speakerGain,
        mediaStreamDest,
        pinkNoiseSource,
        brownNoiseSource,
        slipstreamFilter,
        slipstreamGain,
        footstepFilter,
        footstepVca,
        footstepLfo,
        footstepLfoGain,
        footstepMixGain,
        railFilter,
        railVca,
        railLfo,
        railLfoGain,
        tractionOsc,
        tractionFilter,
        tractionGain,
        railMixGain,
        subwayLowpass,
        subwayDelayL,
        subwayDelayR,
        subwayFeedbackL,
        subwayFeedbackR,
        subwayPannerL,
        subwayPannerR,
        subwayMixGain,
        roadTireFilter,
        roadTireGain,
        roadScrubFilter,
        roadScrubGain,
        roadMixGain,
        cabinOsc,
        cabinGain,
        jetFilter,
        jetGain,
        flyingMixGain,
        cueOsc1,
        cueOsc2,
        cueGain,
        cuePanner,
      };
      return this.graph;
    } catch {
      return null;
    }
  }

  /**
   * 20Hz (`50ms`) Control-Rate DSP modulation. Zero object/AudioNode allocations
   * per frame; all parameter transitions use `AudioParam.setTargetAtTime`.
   */
  public updateTelemetry(input: SpatialFoleyTelemetryInput): void {
    const nowPerf =
      typeof performance !== 'undefined' ? performance.now() : Date.now();
    const stateChanged = input.isPlaying !== this.wasPlaying;
    if (
      !input.force &&
      !stateChanged &&
      nowPerf - this.lastControlUpdateMs < FOLEY_CONTROL_INTERVAL_MS
    ) {
      return;
    }
    this.lastControlUpdateMs = nowPerf;
    this.wasPlaying = input.isPlaying;

    const allowActive =
      (this.isFoleyActive() || this.previewActive) &&
      input.isPlaying &&
      (typeof document === 'undefined' || document.visibilityState !== 'hidden');

    if (!allowActive) {
      if (this.graph && this.ctx) {
        const now = this.ctx.currentTime;
        this.graph.masterGain.gain.setTargetAtTime(
          0.0001,
          now,
          FOLEY_SMOOTH_TAU_SEC
        );
        this.scheduleSuspendAfterFade();
      }
      return;
    }

    this.cancelSuspendTimer();
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {
        // Waiting for gesture unlock
      });
    }
    const graph = this.ensureGraph();
    if (!graph) return;

    const now = ctx.currentTime;
    const category = resolveFoleyModeCategory(
      input.mode,
      input.activitySubtype,
      input.isSubway
    );

    // Subtle subterranean portal entry / exit chime on subway boundary crossings
    if (category === 'SUBWAY' && this.lastCategory !== 'SUBWAY') {
      this.triggerStereoCue('subway_enter', 0);
    } else if (this.lastCategory === 'SUBWAY' && category !== 'SUBWAY') {
      this.triggerStereoCue('subway_exit', 0);
    }
    this.lastCategory = category;

    const effectiveSpeedKmh =
      input.mode === 'STILL'
        ? 0
        : Math.max(0, input.speedKmh) *
          clamp(Math.sqrt(Math.max(1, input.effectiveMultiplier ?? 1)), 1, 3.2);

    const slip = computeSlipstreamParams(effectiveSpeedKmh);
    const mix = computeModeMixWeights(category, input.speedKmh);
    const cadenceHz = computeCadenceHz(
      category,
      input.speedKmh,
      input.activitySubtype
    );
    const scrub = computeCorneringScrub(
      input.signedCurvatureDeg ?? 0,
      input.accelMps2 ?? 0,
      input.speedKmh
    );

    const masterTarget = this.previewActive
      ? Math.max(0.45, this.getEffectiveGainScalar())
      : this.getEffectiveGainScalar();

    // Monitor speaker routing (mute live speakers optionally during silent render capture)
    graph.speakerGain.gain.setTargetAtTime(
      input.renderMonitorSilent ? 0.0001 : 1,
      now,
      0.04
    );

    // Master envelope
    graph.masterGain.gain.setTargetAtTime(
      Math.max(0.0001, masterTarget),
      now,
      FOLEY_SMOOTH_TAU_SEC
    );

    // Layer 1: Aerodynamic Slipstream Bed
    const slipDamp = category === 'SUBWAY' ? 0.35 : 1.0;
    graph.slipstreamFilter.frequency.setTargetAtTime(
      slip.frequencyHz,
      now,
      FOLEY_SMOOTH_TAU_SEC
    );
    graph.slipstreamFilter.Q.setTargetAtTime(slip.q, now, FOLEY_SMOOTH_TAU_SEC);
    graph.slipstreamGain.gain.setTargetAtTime(
      Math.max(0.0001, slip.gain * slipDamp),
      now,
      FOLEY_SMOOTH_TAU_SEC
    );

    // Layer 2a: Walking / Running Footstep Cadence
    graph.footstepLfo.frequency.setTargetAtTime(
      Math.max(0.8, cadenceHz || 1.6),
      now,
      FOLEY_SMOOTH_TAU_SEC
    );
    graph.footstepFilter.frequency.setTargetAtTime(
      input.activitySubtype === 'RUNNING' ? 320 : 220,
      now,
      FOLEY_SMOOTH_TAU_SEC
    );
    graph.footstepMixGain.gain.setTargetAtTime(
      Math.max(0.0001, mix.walking * 0.14),
      now,
      FOLEY_SMOOTH_TAU_SEC
    );

    // Layer 2b: Rail / Tram Click-Clack + Electric Traction Hum
    graph.railLfo.frequency.setTargetAtTime(
      Math.max(0.75, cadenceHz || 1.8),
      now,
      FOLEY_SMOOTH_TAU_SEC
    );
    graph.tractionOsc.frequency.setTargetAtTime(
      95 + clamp(input.speedKmh / 140, 0, 1) * 210,
      now,
      FOLEY_SMOOTH_TAU_SEC
    );
    graph.railMixGain.gain.setTargetAtTime(
      Math.max(0.0001, mix.rail * 0.16),
      now,
      FOLEY_SMOOTH_TAU_SEC
    );

    // Layer 2c: Subterranean Subway Tunnel Resonator
    const subCutoff = 160 + clamp(input.speedKmh / 80, 0, 1) * 95;
    graph.subwayLowpass.frequency.setTargetAtTime(
      subCutoff,
      now,
      FOLEY_SMOOTH_TAU_SEC
    );
    graph.subwayMixGain.gain.setTargetAtTime(
      Math.max(0.0001, mix.subway * 0.24),
      now,
      0.045
    );

    // Layer 2d: Road / Bus / Cycling Asphalt Tire + Cornering/Braking Scrub
    graph.roadTireFilter.frequency.setTargetAtTime(
      Math.max(62, cadenceHz || 105),
      now,
      FOLEY_SMOOTH_TAU_SEC
    );
    graph.roadScrubFilter.frequency.setTargetAtTime(
      640 + scrub * 620,
      now,
      FOLEY_SMOOTH_TAU_SEC
    );
    const brakeBoost = clamp(input.brakeIntensity ?? 0, 0, 1);
    graph.roadScrubGain.gain.setTargetAtTime(
      Math.max(0.0001, (scrub * 0.08 + brakeBoost * 0.06) * mix.road),
      now,
      FOLEY_SMOOTH_TAU_SEC
    );
    graph.roadMixGain.gain.setTargetAtTime(
      Math.max(0.0001, mix.road * 0.17),
      now,
      FOLEY_SMOOTH_TAU_SEC
    );

    // Layer 2e: Flying Cabin Warmth + Jet-Stream Shimmer
    graph.jetFilter.frequency.setTargetAtTime(
      Math.max(760, cadenceHz || 1050),
      now,
      FOLEY_SMOOTH_TAU_SEC
    );
    graph.flyingMixGain.gain.setTargetAtTime(
      Math.max(0.0001, mix.flying * 0.19),
      now,
      FOLEY_SMOOTH_TAU_SEC
    );
  }

  /**
   * Triggers a stereo-panned harmonic cue on the persistent cue voice
   * (zero AudioNode allocation) for Stop Diorama orbits, Chrono-Ghost overtakes,
   * and Subway tunnel portal transitions.
   */
  public triggerStereoCue(kind: SpatialCueKind, pan = 0): void {
    if (!this.isFoleyActive() && !this.previewActive) return;
    const ctx = this.ensureContext();
    if (!ctx || ctx.state !== 'running') return;
    const graph = this.ensureGraph();
    if (!graph) return;

    const clampedPan = clampStereoPan(pan);
    const now = ctx.currentTime;

    if (graph.cuePanner) {
      graph.cuePanner.pan.setTargetAtTime(clampedPan, now, 0.015);
    }

    let f1 = 587.33; // D5
    let f2 = 880.0; // A5
    let peak = 0.095;
    let decaySec = 0.28;

    if (kind === 'ghost_overtake') {
      // Bright upward crystalline fifth sweep
      f1 = 659.25; // E5
      f2 = 987.77; // B5
      peak = 0.12;
      decaySec = 0.34;
    } else if (kind === 'subway_enter') {
      // Deep descending portal resonance
      f1 = 293.66; // D4
      f2 = 220.0; // A3
      peak = 0.085;
      decaySec = 0.36;
    } else if (kind === 'subway_exit') {
      // Airy ascending daylight release
      f1 = 392.0; // G4
      f2 = 587.33; // D5
      peak = 0.085;
      decaySec = 0.32;
    }

    graph.cueOsc1.frequency.setValueAtTime(f1, now);
    graph.cueOsc2.frequency.setValueAtTime(f2, now);
    if (kind === 'ghost_overtake') {
      graph.cueOsc1.frequency.exponentialRampToValueAtTime(f1 * 1.25, now + 0.14);
      graph.cueOsc2.frequency.exponentialRampToValueAtTime(f2 * 1.25, now + 0.14);
    }

    graph.cueGain.gain.cancelScheduledValues(now);
    graph.cueGain.gain.setValueAtTime(0.0001, now);
    graph.cueGain.gain.linearRampToValueAtTime(peak, now + 0.014);
    graph.cueGain.gain.exponentialRampToValueAtTime(0.0001, now + decaySec);
  }

  /**
   * Exposes the synchronized `MediaStreamAudioDestinationNode` audio bus so
   * `RenderStudioModal` and `YearInMotionModal` can record spatial foley audio
   * alongside video frames.
   */
  public getAudioStream(): MediaStream | null {
    const graph = this.ensureGraph();
    return graph?.mediaStreamDest?.stream ?? null;
  }

  public startPreview(
    mode: TransportMode,
    subtype: ActivitySubtype,
    speedKmh: number
  ): void {
    this.previewActive = true;
    this.unlock();
    this.updateTelemetry({
      isPlaying: true,
      mode,
      activitySubtype: subtype,
      isSubway: subtype === 'SUBWAY',
      speedKmh,
      signedCurvatureDeg: mode === 'DRIVING' ? 18 : 0,
      accelMps2: 0,
      force: true,
    });
  }

  public stopPreview(): void {
    if (!this.previewActive) return;
    this.previewActive = false;
    this.updateTelemetry({
      isPlaying: false,
      mode: 'STILL',
      speedKmh: 0,
      force: true,
    });
  }

  public destroy(): void {
    this.cancelSuspendTimer();
    this.previewActive = false;
    this.wasPlaying = false;
    if (this.visibilityListenerAttached && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
      this.visibilityListenerAttached = false;
    }
    if (this.graph) {
      const g = this.graph;
      const stoppers: Array<AudioScheduledSourceNode> = [
        g.pinkNoiseSource,
        g.brownNoiseSource,
        g.footstepLfo,
        g.railLfo,
        g.tractionOsc,
        g.cabinOsc,
        g.cueOsc1,
        g.cueOsc2,
      ];
      for (const node of stoppers) {
        try {
          node.stop();
        } catch {
          // Ignore already stopped sources
        }
      }
      this.graph = null;
    }
    this.pinkBuffer = null;
    this.brownBuffer = null;
    if (this.ctx) {
      void this.ctx.close().catch(() => {
        // Ignore close errors
      });
      this.ctx = null;
    }
  }
}

export const spatialFoleyEngine = new SpatialFoleyEngine();

export function getAudioStream(): MediaStream | null {
  return spatialFoleyEngine.getAudioStream();
}

export function updateSpatialFoleyTelemetry(
  input: SpatialFoleyTelemetryInput
): void {
  spatialFoleyEngine.updateTelemetry(input);
}

export function triggerSpatialCue(kind: SpatialCueKind, pan = 0): void {
  spatialFoleyEngine.triggerStereoCue(kind, pan);
}
