import type { SoundSettings } from '../types/timeline';
import { clamp } from './geo';
import { DEFAULT_SOUNDS } from './settings';
import {
  getAudioStream as getSpatialFoleyAudioStream,
  spatialFoleyEngine,
} from './spatialFoleyEngine';

export { getSpatialFoleyAudioStream as getAudioStream };

export type UiFeedbackSoundKind = 'play' | 'pause' | 'cinema' | 'success' | 'tap';

export interface AmbientAudioParams {
  filterCutoffHz: number;
  windGain: number;
  droneFreqHz: number;
  droneGain: number;
}

const TICK_MIN_INTERVAL_MS = 24;

let currentSounds: SoundSettings = { ...DEFAULT_SOUNDS };
let audioCtx: AudioContext | null = null;
let noiseBuffer: AudioBuffer | null = null;
let lastTickMs = 0;

// Procedural continuous ambient soundscape nodes
let ambientRunning = false;
let ambientWindSource: AudioBufferSourceNode | null = null;
let ambientWindFilter: BiquadFilterNode | null = null;
let ambientWindGain: GainNode | null = null;
let ambientDroneOsc: OscillatorNode | null = null;
let ambientDroneGain: GainNode | null = null;
let ambientMasterGain: GainNode | null = null;
let lastAmbientState = {
  isPlaying: false,
  speedKmh: 0,
  solarElevationDeg: 25,
};

function getAudioContextConstructor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

function getMasterGainScalar(): number {
  if (!currentSounds.masterEnabled) return 0;
  return clamp(currentSounds.masterVolume / 100, 0, 1);
}

function ensureAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!audioCtx) {
    const Ctor = getAudioContextConstructor();
    if (!Ctor) return null;
    try {
      audioCtx = new Ctor();
    } catch {
      return null;
    }
  }
  if (audioCtx.state === 'suspended') {
    void audioCtx.resume().catch(() => {
      // Waiting for user gesture unlock
    });
  }
  return audioCtx;
}

function getNoiseBuffer(ctx: AudioContext): AudioBuffer {
  if (noiseBuffer && noiseBuffer.sampleRate === ctx.sampleRate) {
    return noiseBuffer;
  }
  const length = Math.floor(ctx.sampleRate * 2);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  // Soft pink-weighted procedural noise (warm wind/escapement texture)
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  for (let i = 0; i < length; i++) {
    const white = Math.random() * 2 - 1;
    b0 = 0.997 * b0 + white * 0.029;
    b1 = 0.985 * b1 + white * 0.032;
    b2 = 0.95 * b2 + white * 0.048;
    data[i] = clamp((b0 + b1 + b2 + white * 0.05) * 1.4, -1, 1);
  }
  noiseBuffer = buffer;
  return buffer;
}

/**
 * Computes deterministic Web Audio ambient soundscape parameters from live
 * playback speed and solar elevation.
 */
export function computeAmbientParams(
  speedKmh: number,
  solarElevationDeg: number
): AmbientAudioParams {
  const speedNorm = clamp((Number.isFinite(speedKmh) ? speedKmh : 0) / 110, 0, 1);
  const nightMix = clamp((4 - (Number.isFinite(solarElevationDeg) ? solarElevationDeg : 20)) / 14, 0, 1);

  // Wind filter opens gently with velocity; evening/night deepens the tone
  const filterCutoffHz = Math.round(
    240 + speedNorm * 620 - nightMix * 95
  );
  const windGain = Number((0.028 + speedNorm * 0.048).toFixed(4));
  // Subtle harmonic drone: warm A2 (110Hz) at night, airy D3 (146.8Hz) in daylight
  const droneFreqHz = Number((146.83 - nightMix * 36.83 + speedNorm * 8).toFixed(2));
  const droneGain = Number((0.014 + nightMix * 0.012).toFixed(4));

  return {
    filterCutoffHz: Math.max(140, filterCutoffHz),
    windGain,
    droneFreqHz,
    droneGain,
  };
}

/**
 * Unlocks Web Audio on the first user gesture cleanly (no external files).
 */
export function unlockAudioContext(): void {
  const ctx = ensureAudioContext();
  if (ctx && ctx.state === 'suspended') {
    void ctx.resume().catch(() => {
      // Ignore autoplay lock errors
    });
  }
  spatialFoleyEngine.unlock();
}

export function setSoundSettings(next: SoundSettings, isPro?: boolean): void {
  currentSounds = { ...next };
  spatialFoleyEngine.setSettings(next, isPro);
  applyAmbientState(lastAmbientState);
}

export function getSoundSettings(): SoundSettings {
  return currentSounds;
}

/**
 * Crisp mechanical watch-escapement micro-click for the iPhone wheel date
 * selector and Vernier timeline scrub ruler.
 */
export function playScrubberTick(progress?: number): void {
  const master = getMasterGainScalar();
  if (master <= 0 || !currentSounds.scrubberTicks) return;

  const nowPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
  if (nowPerf - lastTickMs < TICK_MIN_INTERVAL_MS) return;
  lastTickMs = nowPerf;

  const ctx = ensureAudioContext();
  if (!ctx || ctx.state !== 'running') return;

  const now = ctx.currentTime;
  const pitchShift =
    typeof progress === 'number' && Number.isFinite(progress)
      ? 1 + (clamp(progress, 0, 1) - 0.5) * 0.14
      : 1;

  // Short high-Q metallic watch detent transient (~11ms)
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(2950 * pitchShift, now);
  osc.frequency.exponentialRampToValueAtTime(1150 * pitchShift, now + 0.011);

  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.linearRampToValueAtTime(0.065 * master, now + 0.0015);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.013);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + 0.015);
}

/**
 * Soft harmonic glass/marimba two-note chime when arriving at a visited stop
 * or transitioning between transport modes.
 */
export function playArrivalChime(kind: 'visit' | 'mode'): void {
  const master = getMasterGainScalar();
  if (master <= 0 || !currentSounds.arrivalChimes) return;

  const ctx = ensureAudioContext();
  if (!ctx || ctx.state !== 'running') return;

  const now = ctx.currentTime;
  const notes = kind === 'visit' ? [587.33, 880.0] : [523.25, 659.25]; // D5->A5 (visit) / C5->E5 (mode)
  const spacing = kind === 'visit' ? 0.085 : 0.065;
  const decay = kind === 'visit' ? 0.42 : 0.26;
  const peak = (kind === 'visit' ? 0.085 : 0.055) * master;

  notes.forEach((freq, idx) => {
    const start = now + idx * spacing;
    const osc = ctx.createOscillator();
    const harmonic = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, start);
    harmonic.type = 'sine';
    harmonic.frequency.setValueAtTime(freq * 2, start);

    const harmGain = ctx.createGain();
    harmGain.gain.setValueAtTime(0.18, start);

    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.linearRampToValueAtTime(peak, start + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + decay);

    osc.connect(gain);
    harmonic.connect(harmGain);
    harmGain.connect(gain);
    gain.connect(ctx.destination);

    osc.start(start);
    harmonic.start(start);
    osc.stop(start + decay + 0.02);
    harmonic.stop(start + decay + 0.02);
  });
}

/**
 * Subtle tactile feedback sound on Play/Pause, Cinema Mode toggle, and Render
 * / Postcard completion.
 */
export function playUiFeedback(kind: UiFeedbackSoundKind): void {
  const master = getMasterGainScalar();
  if (master <= 0 || !currentSounds.uiFeedback) return;

  const ctx = ensureAudioContext();
  if (!ctx || ctx.state !== 'running') return;

  const now = ctx.currentTime;

  if (kind === 'success') {
    const triad = [523.25, 659.25, 783.99]; // C5 - E5 - G5 crisp confirmation
    triad.forEach((freq, idx) => {
      const start = now + idx * 0.065;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(0.075 * master, start + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.34);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.36);
    });
    return;
  }

  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';

  if (kind === 'play') {
    osc.frequency.setValueAtTime(420, now);
    osc.frequency.exponentialRampToValueAtTime(640, now + 0.055);
  } else if (kind === 'pause') {
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(340, now + 0.055);
  } else if (kind === 'cinema') {
    osc.frequency.setValueAtTime(280, now);
    osc.frequency.exponentialRampToValueAtTime(460, now + 0.11);
  } else {
    osc.frequency.setValueAtTime(680, now);
    osc.frequency.exponentialRampToValueAtTime(480, now + 0.03);
  }

  const dur = kind === 'cinema' ? 0.13 : kind === 'tap' ? 0.038 : 0.068;
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.linearRampToValueAtTime(0.06 * master, now + 0.005);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + dur + 0.015);
}

function ensureAmbientGraph(ctx: AudioContext): boolean {
  if (ambientRunning && ambientMasterGain && ambientWindFilter && ambientDroneOsc) {
    return true;
  }
  try {
    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(0.0001, ctx.currentTime);
    masterGain.connect(ctx.destination);

    // Filtered wind / soft city bed
    const windSrc = ctx.createBufferSource();
    windSrc.buffer = getNoiseBuffer(ctx);
    windSrc.loop = true;

    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'lowpass';
    windFilter.frequency.setValueAtTime(340, ctx.currentTime);
    windFilter.Q.setValueAtTime(0.7, ctx.currentTime);

    const windGain = ctx.createGain();
    windGain.gain.setValueAtTime(0.03, ctx.currentTime);

    windSrc.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(masterGain);
    windSrc.start();

    // Gentle warm harmonic drone
    const droneOsc = ctx.createOscillator();
    droneOsc.type = 'sine';
    droneOsc.frequency.setValueAtTime(130.81, ctx.currentTime);

    const droneGain = ctx.createGain();
    droneGain.gain.setValueAtTime(0.015, ctx.currentTime);

    droneOsc.connect(droneGain);
    droneGain.connect(masterGain);
    droneOsc.start();

    ambientMasterGain = masterGain;
    ambientWindSource = windSrc;
    ambientWindFilter = windFilter;
    ambientWindGain = windGain;
    ambientDroneOsc = droneOsc;
    ambientDroneGain = droneGain;
    ambientRunning = true;
    return true;
  } catch {
    return false;
  }
}

function applyAmbientState(state: {
  isPlaying: boolean;
  speedKmh: number;
  solarElevationDeg: number;
}): void {
  const master = getMasterGainScalar();
  // When full 3D Spatial Foley is active, let the procedural foley graph own the
  // continuous slipstream & acoustic bed to avoid low-mid muddiness.
  const foleyOwnsBed = spatialFoleyEngine.isFoleyActive();
  const shouldPlay =
    state.isPlaying &&
    master > 0 &&
    currentSounds.ambientSoundscape &&
    !foleyOwnsBed;

  if (!shouldPlay) {
    if (ambientRunning && audioCtx && ambientMasterGain) {
      const now = audioCtx.currentTime;
      ambientMasterGain.gain.cancelScheduledValues(now);
      ambientMasterGain.gain.setTargetAtTime(0.0001, now, 0.14);
    }
    return;
  }

  const ctx = ensureAudioContext();
  if (!ctx || ctx.state !== 'running') return;
  if (!ensureAmbientGraph(ctx)) return;

  const params = computeAmbientParams(state.speedKmh, state.solarElevationDeg);
  const now = ctx.currentTime;

  ambientWindFilter?.frequency.setTargetAtTime(params.filterCutoffHz, now, 0.25);
  ambientWindGain?.gain.setTargetAtTime(params.windGain, now, 0.25);
  ambientDroneOsc?.frequency.setTargetAtTime(params.droneFreqHz, now, 0.35);
  ambientDroneGain?.gain.setTargetAtTime(params.droneGain, now, 0.35);
  ambientMasterGain?.gain.setTargetAtTime(master, now, 0.18);
}

/**
 * Updates the procedural wind/city/evening ambient soundscape during playback
 * and fades out smoothly when paused or disabled.
 */
export function updateAmbientSoundscape(state: {
  isPlaying: boolean;
  speedKmh: number;
  solarElevationDeg: number;
}): void {
  lastAmbientState = state;
  applyAmbientState(state);
}

export function destroySoundEngine(): void {
  try {
    ambientWindSource?.stop();
    ambientDroneOsc?.stop();
  } catch {
    // Ignore already stopped sources
  }
  ambientWindSource = null;
  ambientWindFilter = null;
  ambientWindGain = null;
  ambientDroneOsc = null;
  ambientDroneGain = null;
  ambientMasterGain = null;
  ambientRunning = false;
  noiseBuffer = null;

  if (audioCtx) {
    void audioCtx.close().catch(() => {
      // Ignore close errors
    });
    audioCtx = null;
  }
  spatialFoleyEngine.destroy();
}
