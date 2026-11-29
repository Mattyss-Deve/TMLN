import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPragueDemoTimelineJson } from '../../data/pragueDemo';
import { parseTimelineText } from '../../workers/timelineParser';
import { AnimationController } from '../animationController';
import {
  applyMotionCurve,
  buildTimelineRemapper,
  computePreFlightMetrics,
  computeRenderDimensions,
  computeTrimWindow,
  createDefaultRenderConfig,
  selectHardwareMimeType,
} from '../renderEngine';

describe('Render Studio Pre-Flight Dimensions, Metrics & Codec Selection', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('computes exact target pixel dimensions for all 720p/1080p aspect ratios', () => {
    expect(computeRenderDimensions('9:16', '720p')).toEqual({
      width: 720,
      height: 1280,
    });
    expect(computeRenderDimensions('16:9', '720p')).toEqual({
      width: 1280,
      height: 720,
    });
    expect(computeRenderDimensions('1:1', '720p')).toEqual({
      width: 720,
      height: 720,
    });
    expect(computeRenderDimensions('9:16', '1080p')).toEqual({
      width: 1080,
      height: 1920,
    });
    expect(computeRenderDimensions('16:9', '1080p')).toEqual({
      width: 1920,
      height: 1080,
    });
    expect(computeRenderDimensions('1:1', '1080p')).toEqual({
      width: 1080,
      height: 1080,
    });
  });

  it('computes exact total frames and realistic bitrate-scaled file sizes', () => {
    const cfg = {
      ...createDefaultRenderConfig(true),
      durationSeconds: 30,
      fps: 30 as const,
      bitrateBps: 12_000_000 as const,
      aspectRatio: '9:16' as const,
      resolution: '1080p' as const,
    };
    const m = computePreFlightMetrics(cfg);
    expect(m.width).toBe(1080);
    expect(m.height).toBe(1920);
    expect(m.totalFrames).toBe(900);
    // 12 Mbps * 30s = 45 MB (+4% mux overhead)
    expect(m.estimatedSizeBytes).toBeGreaterThan(44_000_000);
    expect(m.estimatedSizeBytes).toBeLessThan(50_000_000);
    expect(m.estimatedRenderTimeMs).toBeGreaterThan(10_000);
  });

  it('prefers hardware H.264 MP4 when supported and falls back to VP9 WebM cleanly', () => {
    vi.stubGlobal('MediaRecorder', {
      isTypeSupported: (mime: string) => mime === 'video/mp4;codecs=avc1',
    });
    const mp4 = selectHardwareMimeType();
    expect(mp4?.extension).toBe('mp4');
    expect(mp4?.mimeType).toBe('video/mp4;codecs=avc1');

    vi.stubGlobal('MediaRecorder', {
      isTypeSupported: (mime: string) => mime === 'video/webm;codecs=vp9',
    });
    const vp9 = selectHardwareMimeType();
    expect(vp9?.extension).toBe('webm');
    expect(vp9?.mimeType).toBe('video/webm;codecs=vp9');
  });
});

describe('Deterministic Trim, Dwell Compression, Motion Curves & Zero-React Stepping', () => {
  it('trims leading/trailing idle visits in ACTIVE_JOURNEY mode while preserving FULL_DAY', () => {
    const parsed = parseTimelineText(createPragueDemoTimelineJson());
    const day = parsed.dayTrips[0];

    const fullTrim = computeTrimWindow(day, 'FULL_DAY');
    expect(fullTrim.startProgress).toBe(0);
    expect(fullTrim.endProgress).toBe(1);

    const activeTrim = computeTrimWindow(day, 'ACTIVE_JOURNEY');
    expect(activeTrim.startProgress).toBeGreaterThan(0);
    expect(activeTrim.endProgress).toBeLessThan(1);
    expect(activeTrim.endProgress).toBeGreaterThan(activeTrim.startProgress);
  });

  it('compresses long stationary visits (> 3 min) and stays strictly monotonic across all motion curves', () => {
    const parsed = parseTimelineText(createPragueDemoTimelineJson());
    const day = parsed.dayTrips[0];
    const fullTrim = computeTrimWindow(day, 'FULL_DAY');

    // Verify smooth ease endpoints & midpoint
    expect(applyMotionCurve(0, 'SMOOTH_EASE')).toBe(0);
    expect(applyMotionCurve(0.5, 'SMOOTH_EASE')).toBeCloseTo(0.5, 5);
    expect(applyMotionCurve(1, 'SMOOTH_EASE')).toBe(1);

    for (const curve of ['LINEAR', 'SMOOTH_EASE', 'SPEED_ADAPTIVE'] as const) {
      const remap = buildTimelineRemapper(day, fullTrim, {
        motionCurve: curve,
        compressLongStops: true,
        durationSeconds: 30,
      });

      let prev = -1;
      for (let i = 0; i <= 60; i++) {
        const u = i / 60;
        const p = remap(u);
        expect(p).toBeGreaterThanOrEqual(prev - 1e-9);
        expect(p).toBeGreaterThanOrEqual(0);
        expect(p).toBeLessThanOrEqual(1);
        prev = p;
      }
      expect(remap(0)).toBeCloseTo(0, 6);
      expect(remap(1)).toBeCloseTo(1, 6);
    }

    // With dwell compression ON, frames spend dramatically less output time inside long visits
    const compressed = buildTimelineRemapper(day, fullTrim, {
      motionCurve: 'LINEAR',
      compressLongStops: true,
      durationSeconds: 30,
    });
    const uncompressed = buildTimelineRemapper(day, fullTrim, {
      motionCurve: 'LINEAR',
      compressLongStops: false,
      durationSeconds: 30,
    });

    const totalSpan = day.endTimeMs - day.startTimeMs;
    const isInLongVisit = (p: number) => {
      const t = day.startTimeMs + p * totalSpan;
      return day.segments.some(
        (s) => s.kind === 'VISIT' && s.durationMs > 3 * 60_000 && t >= s.startTimeMs && t <= s.endTimeMs
      );
    };

    let visitFramesCompressed = 0;
    let visitFramesUncompressed = 0;
    for (let i = 0; i < 100; i++) {
      const u = (i + 0.5) / 100;
      if (isInLongVisit(compressed(u))) visitFramesCompressed++;
      if (isInLongVisit(uncompressed(u))) visitFramesUncompressed++;
    }
    expect(visitFramesCompressed).toBeLessThan(visitFramesUncompressed);
  });

  it('steps AnimationController deterministically without emitting React HUD updates', () => {
    const parsed = parseTimelineText(createPragueDemoTimelineJson());
    const day = parsed.dayTrips[0];
    const controller = new AnimationController();
    controller.loadTrip(day, false);

    let hudCalls = 0;
    controller.subscribeHud(() => {
      hudCalls++;
    });
    const baselineCalls = hudCalls; // initial snapshot on subscribe

    const mid = controller.seekDeterministicProgress(0.5);
    const end = controller.seekDeterministicProgress(1);

    expect(mid).not.toBeNull();
    expect(mid!.progress).toBeCloseTo(0.5, 4);
    expect(end).not.toBeNull();
    expect(end!.progress).toBeCloseTo(1, 4);
    expect(hudCalls).toBe(baselineCalls); // zero React HUD emissions during deterministic render!

    controller.destroy();
  });
});
