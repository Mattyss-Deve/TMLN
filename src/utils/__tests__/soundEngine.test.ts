import { describe, expect, it } from 'vitest';
import { AnimationController } from '../../engine/animationController';
import { GRAPHICS_PREVIEW_META } from '../../components/SettingPreviewModal';
import { DEFAULT_SOUNDS } from '../settings';
import {
  computeAmbientParams,
  destroySoundEngine,
  getSoundSettings,
  playArrivalChime,
  playScrubberTick,
  playUiFeedback,
  setSoundSettings,
  updateAmbientSoundscape,
} from '../soundEngine';

describe('Procedural Web Audio Sound Engine & Frame Rate Governor (v2.2.0)', () => {
  it('adapts ambient soundscape filter cutoff and harmonic tone to speed and solar elevation', () => {
    const walkingDay = computeAmbientParams(4, 42);
    const highwayDay = computeAmbientParams(100, 42);
    const walkingNight = computeAmbientParams(4, -12);

    expect(highwayDay.filterCutoffHz).toBeGreaterThan(walkingDay.filterCutoffHz);
    expect(highwayDay.windGain).toBeGreaterThan(walkingDay.windGain);
    expect(walkingNight.droneFreqHz).toBeLessThan(walkingDay.droneFreqHz);
    expect(walkingNight.droneGain).toBeGreaterThan(walkingDay.droneGain);
  });

  it('safely updates sound settings and no-ops audio playback without Web Audio in Node', () => {
    setSoundSettings({
      ...DEFAULT_SOUNDS,
      masterEnabled: true,
      masterVolume: 85,
    });
    expect(getSoundSettings().masterVolume).toBe(85);

    expect(() => playScrubberTick(0.5)).not.toThrow();
    expect(() => playArrivalChime('visit')).not.toThrow();
    expect(() => playArrivalChime('mode')).not.toThrow();
    expect(() => playUiFeedback('play')).not.toThrow();
    expect(() => playUiFeedback('success')).not.toThrow();
    expect(() =>
      updateAmbientSoundscape({
        isPlaying: true,
        speedKmh: 45,
        solarElevationDeg: -4,
      })
    ).not.toThrow();
    expect(() => destroySoundEngine()).not.toThrow();
  });

  it('configures 30 fps, 60 fps, and Unlimited native refresh rate on AnimationController', () => {
    const ctrl = new AnimationController();
    expect(ctrl.getFrameRateCap()).toBe(60);

    ctrl.setFrameRateCap(30);
    expect(ctrl.getFrameRateCap()).toBe(30);

    ctrl.setFrameRateCap('UNLIMITED');
    expect(ctrl.getFrameRateCap()).toBe('UNLIMITED');
    ctrl.destroy();
  });

  it('provides animated looping preview metadata for every Graphics toggle and slider', () => {
    const keys = Object.keys(GRAPHICS_PREVIEW_META);
    expect(keys).toEqual(
      expect.arrayContaining([
        'scenery3D',
        'buildingShadows',
        'seasonalDecorations',
        'waterReflections',
        'cartographic2D',
        'tiltShiftVignette',
        'solarSync',
        'routeWidth',
        'routeGlowIntensity',
        'particleDensity',
        'nightIntensity',
        'cockpitHud',
        'volumetricMist',
        'transportCrafts3D',
        'stopDioramas3D',
        'spaceTimeCube',
      ])
    );
    expect(keys).toHaveLength(16);
  });
});
