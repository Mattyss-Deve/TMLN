import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSampleTimelineJson } from '../../data/sampleJourney';
import {
  MODE_COLORS,
  MODE_LABELS,
  MODE_ORDER,
  MOTION_TOKENS,
  resolveTransportSpec,
  SUBTYPE_COLORS,
  SUBTYPE_LABELS,
  SURFACE_TOKENS,
  TRANSPORT_MODE_REGISTRY,
  type RawGoogleActivityType,
} from '../../theme/designTokens';
import type { TelemetryFrame } from '../../types/timeline';
import { hasAccess, UNLOCKED_ENTITLEMENT } from '../../utils/entitlements';
import {
  MODE_COLORS as GEO_MODE_COLORS,
  MODE_LABELS as GEO_MODE_LABELS,
} from '../../utils/geo';
import { APP_VERSION } from '../../utils/settings';
import {
  clearRamTileLru,
  getRamTile,
  getRamTileCacheBytes,
  MAX_RAM_TILE_BYTES,
  MAX_RAM_TILE_ENTRIES,
  setRamTile,
} from '../../utils/tileCache';
import { parseTimelineText } from '../../workers/timelineParser';
import {
  AnimationController,
  computeVelocityRampScale,
  DEFAULT_SPEED_PRESET,
  PAUSE_RAMP_OUT_MS,
  PLAY_RAMP_IN_MS,
} from '../animationController';
import {
  resolveBackNavigationAction,
  type BackNavigationSnapshot,
} from '../backNavigation';
import { PlaybackStore } from '../playbackStore';

function makeDummyFrame(overrides: Partial<TelemetryFrame> = {}): TelemetryFrame {
  return {
    tripId: 'trip-1',
    isPlaying: true,
    loop: false,
    currentTimeMs: 1_700_000_000_000,
    startTimeMs: 1_700_000_000_000,
    endTimeMs: 1_700_003_600_000,
    progress: 0.25,
    storyProgress: 0.3,
    timelineScaleMode: 'story',
    lineProgress: 0.25,
    bakedIndex: 10,
    lat: 50.0875,
    lng: 14.4213,
    bearing: 90,
    cameraBearing: 90,
    isBearingLocked: false,
    speedKmh: 28,
    mode: 'TRANSIT',
    cumulativeDistanceM: 1400,
    totalDistanceM: 5600,
    activeSegmentIndex: 1,
    activeSegment: {
      id: 'seg-1',
      kind: 'ACTIVITY',
      mode: 'TRANSIT',
      subtype: 'TRAM',
      startTimeMs: 1_700_000_000_000,
      endTimeMs: 1_700_001_000_000,
      durationMs: 1_000_000,
      distanceM: 1400,
      avgSpeedKmh: 24,
      maxSpeedKmh: 38,
      startWaypointIndex: 0,
      endWaypointIndex: 10,
      label: 'Tram 22',
    },
    activeVisit: null,
    activeVisitProgress: 0,
    traveledWaypointIndex: 10,
    speedPreset: DEFAULT_SPEED_PRESET,
    effectiveMultiplier: 60,
    smartPacing: true,
    altitudeM: 210,
    groundElevationM: 210,
    flightAltitudeAglM: 0,
    climbRateMs: 0,
    lateralG: 0.1,
    isFlightArc: false,
    flightArcProgress: 0,
    flightArcIndex: -1,
    uTurnProximity: 0,
    activitySubtype: 'TRAM',
    signedCurvatureDeg: 4,
    craftRollDeg: 1,
    accelMps2: 0,
    brakeIntensity: 0,
    isSubway: false,
    cinemaAccelLagM: 0,
    cinemaCurveLeadDeg: 0,
    ghostActive: true,
    ghostProgress: 0.22,
    ghostLat: 50.086,
    ghostLng: 14.419,
    ghostBearing: 90,
    ghostMode: 'TRANSIT',
    ghostDeltaSeconds: -14,
    ghostOvertakeSeq: 0,
    ...overrides,
  };
}

function makeCleanBackState(
  overrides: Partial<BackNavigationSnapshot> = {}
): BackNavigationSnapshot {
  return {
    showLaunchHub: false,
    hasStopInspector: false,
    hasPlaybackPopover: false,
    hasSettingPreview: false,
    hasLightbox: false,
    hasCityVeinsHubChip: false,
    hasSelectedGlobePin: false,
    isSettingsOpen: false,
    isStatsOpen: false,
    metroMapOpen: false,
    printStudioOpen: false,
    yearInMotionOpen: false,
    renderStudioOpen: false,
    renderStudioRendering: false,
    isPhotoModalOpen: false,
    isImportingPhotos: false,
    sidebarOpen: false,
    visualsSheetOpen: false,
    toolsSheetOpen: false,
    cinemaMode: false,
    spatialMode: 'day',
    ...overrides,
  };
}

describe('ChronoMap v5.0.0 — 1. Zero-Re-Render PlaybackStore Subscriber Isolation', () => {
  it('notifies leaf telemetry listeners at 20Hz while keeping App-level isPlaying subscribers idle (0 calls) during continuous ticks', () => {
    const store = new PlaybackStore();
    const leafListener = vi.fn();
    const playingListener = vi.fn();

    const unsubLeaf = store.subscribe(leafListener);
    const unsubPlaying = store.subscribeIsPlaying(playingListener);

    // First playing frame flips isPlaying: false -> true (1 call each)
    const f1 = makeDummyFrame({ isPlaying: true, storyProgress: 0.1, speedKmh: 18 });
    store.publishFrame(f1);
    expect(leafListener).toHaveBeenCalledTimes(1);
    expect(playingListener).toHaveBeenCalledTimes(1);
    const snap1 = store.getState();
    expect(snap1.isPlaying).toBe(true);
    expect(snap1.storyProgress).toBe(0.1);
    expect(snap1.activeSegmentLabel).toBe('Tram 22');
    expect(snap1.ghostDeltaSec).toBe(-14);

    // 40 consecutive 20Hz playback ticks (2 seconds): leaf updates 40x, root isPlaying updates 0x!
    for (let i = 1; i <= 40; i++) {
      store.publishFrame(
        makeDummyFrame({
          isPlaying: true,
          storyProgress: 0.1 + i * 0.015,
          progress: 0.1 + i * 0.015,
          currentTimeMs: 1_700_000_000_000 + i * 50_000,
          speedKmh: 20 + i * 0.5,
        })
      );
    }
    expect(leafListener).toHaveBeenCalledTimes(41);
    expect(playingListener).toHaveBeenCalledTimes(1); // ZERO App-level re-renders!
    // Prior snapshot remains immutable
    expect(snap1.storyProgress).toBe(0.1);
    expect(store.getState().storyProgress).toBeCloseTo(0.7, 5);

    // Pausing flips isPlaying: true -> false (notifies playingListener once)
    store.publishFrame(makeDummyFrame({ isPlaying: false, speedKmh: 0 }));
    expect(playingListener).toHaveBeenCalledTimes(2);
    expect(store.getIsPlaying()).toBe(false);

    unsubLeaf();
    unsubPlaying();
    store.reset();
    expect(store.getFrame()).toBeNull();
  });
});

describe('ChronoMap v5.0.0 — 2. Byte-Budgeted 96 MB RAM_TILE_LRU Eviction', () => {
  it('enforces exact 96 MB byte-budget alongside 2,400 entry limit and preserves MRU tiles', () => {
    expect(MAX_RAM_TILE_ENTRIES).toBe(2400);
    expect(MAX_RAM_TILE_BYTES).toBe(96 * 1024 * 1024);

    const cache = new Map<string, Uint8Array>();
    const budgetBytes = 1024; // 1 KB synthetic budget for deterministic testing

    // Insert 3 x 400B tiles -> total 1200B exceeds 1024B -> oldest ('t1') evicted, leaving 800B
    expect(setRamTile('t1', new Uint8Array(400).fill(1), 100, cache, budgetBytes)).toBe(true);
    expect(getRamTileCacheBytes(cache)).toBe(400);

    expect(setRamTile('t2', new Uint8Array(400).fill(2), 100, cache, budgetBytes)).toBe(true);
    expect(getRamTileCacheBytes(cache)).toBe(800);

    // Promote t1 to MRU via getRamTile -> now t2 is oldest LRU
    const promoted = getRamTile('t1', cache);
    expect(promoted?.byteLength).toBe(400);

    expect(setRamTile('t3', new Uint8Array(400).fill(3), 100, cache, budgetBytes)).toBe(true);
    expect(cache.has('t2')).toBe(false); // LRU evicted
    expect(cache.has('t1')).toBe(true); // MRU retained
    expect(cache.has('t3')).toBe(true);
    expect(getRamTileCacheBytes(cache)).toBe(800);

    // Overwriting an existing key updates byte total accurately without double-counting
    expect(setRamTile('t1', new Uint8Array(600).fill(9), 100, cache, budgetBytes)).toBe(true);
    expect(getRamTileCacheBytes(cache)).toBe(1000);
    expect(cache.size).toBe(2);

    // Entry count cap still applies even when byte budget has plenty of headroom
    expect(setRamTile('t4', new Uint8Array(10).fill(4), 2, cache, budgetBytes)).toBe(true);
    expect(cache.size).toBe(2);
    expect(getRamTileCacheBytes(cache)).toBe(610);

    // Oversized single tile > maxBytes is rejected cleanly without corrupting cache
    expect(setRamTile('huge', new Uint8Array(2048), 100, cache, budgetBytes)).toBe(false);
    expect(getRamTileCacheBytes(cache)).toBe(610);

    clearRamTileLru(cache);
    expect(cache.size).toBe(0);
    expect(getRamTileCacheBytes(cache)).toBe(0);
  });
});

describe('ChronoMap v5.0.0 — 3. Single-Source Design Tokens & Zero Vibe-Code Audit', () => {
  it('covers every Google Timeline transport mode in designTokens and stays identical to geo.ts re-exports', () => {
    const requiredRawModes: RawGoogleActivityType[] = [
      'WALKING',
      'RUNNING',
      'CYCLING',
      'IN_PASSENGER_VEHICLE',
      'IN_BUS',
      'IN_TRAM',
      'IN_TRAIN',
      'IN_SUBWAY',
      'FLYING',
      'STILL',
    ];

    for (const rawMode of requiredRawModes) {
      const spec = resolveTransportSpec(rawMode);
      expect(spec).toEqual(TRANSPORT_MODE_REGISTRY[rawMode]);
      expect(spec.color).toMatch(/^#[0-9a-fA-F]{6}$/);
      expect(spec.label.length).toBeGreaterThan(0);
      expect(spec.icon.length).toBeGreaterThan(0);
    }

    for (const mode of MODE_ORDER) {
      expect(MODE_COLORS[mode]).toBe(GEO_MODE_COLORS[mode]);
      expect(MODE_LABELS[mode]).toBe(GEO_MODE_LABELS[mode]);
    }
    expect(Object.keys(SUBTYPE_COLORS).length).toBe(10);
    expect(Object.keys(SUBTYPE_LABELS).length).toBe(10);
    expect(SURFACE_TOKENS.dock).toBe('rgba(15, 17, 21, 0.94)');
    expect(MOTION_TOKENS.easeOut).toBe('cubic-bezier(0.22, 1, 0.36, 1)');
    expect(MOTION_TOKENS.recenterMs).toBe(450);
  });

  it('enforces zero raw emojis, zero neon glow slop, zero backdrop-filter blur, zero FBO props, and v5.0.0 build invariants', () => {
    expect(APP_VERSION).toBe('v5.1.0');
    expect(UNLOCKED_ENTITLEMENT.isPro).toBe(true);
    expect(hasAccess('render_studio')).toBe(true);

    const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/u;
    const slopRe =
      /(shadow-(cyan|sky|purple|amber|emerald|rose|violet|indigo|fuchsia)-|drop-shadow-\[0_0_|bg-clip-text|backdrop-blur|backdrop-filter\s*:|animate-pulse)/;

    const componentsDir = resolve(process.cwd(), 'src/components');
    const walkTsx = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          out.push(...walkTsx(full));
        } else if (entry.name.endsWith('.tsx')) {
          out.push(full);
        }
      }
      return out;
    };

    const tsxFiles = walkTsx(componentsDir);
    expect(tsxFiles.length).toBeGreaterThan(15);

    for (const file of tsxFiles) {
      const src = readFileSync(file, 'utf8');
      expect(emojiRe.test(src), `Emoji found in ${file}`).toBe(false);
      // Strip comments before checking CSS utility slop
      const codeOnly = src
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      expect(slopRe.test(codeOnly), `Neon/glow/blur/pulse slop found in ${file}`).toBe(
        false
      );
    }

    const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8');
    const cssCode = css.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(cssCode).not.toContain('backdrop-filter');
    expect(cssCode).toContain('prefers-reduced-motion: reduce');
    expect(cssCode).toContain('cubic-bezier(0.22, 1, 0.36, 1)');
  });
});

describe('ChronoMap v5.0.0 — 4. 180ms Play/Pause Velocity Ramp & Layered Back Navigation', () => {
  let rafQueue: Array<{ id: number; cb: FrameRequestCallback }> = [];
  let nextRafId = 1;

  beforeEach(() => {
    rafQueue = [];
    nextRafId = 1;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafQueue.push({ id, cb });
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      rafQueue = rafQueue.filter((entry) => entry.id !== id);
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stepRaf(ts: number) {
    const cur = [...rafQueue];
    rafQueue = [];
    for (const item of cur) item.cb(ts);
  }

  it('eases smoothly 0 -> 1 over 180ms on Play, decelerates 1 -> 0 over 140ms on Pause, and bypasses instantly on scrub', () => {
    expect(PLAY_RAMP_IN_MS).toBe(180);
    expect(PAUSE_RAMP_OUT_MS).toBe(140);

    // Pure curve bounds
    expect(computeVelocityRampScale(0, PLAY_RAMP_IN_MS, 'in')).toBe(0);
    expect(computeVelocityRampScale(90, PLAY_RAMP_IN_MS, 'in')).toBeCloseTo(0.5, 4);
    expect(computeVelocityRampScale(180, PLAY_RAMP_IN_MS, 'in')).toBe(1);
    expect(computeVelocityRampScale(300, PLAY_RAMP_IN_MS, 'in')).toBe(1);

    expect(computeVelocityRampScale(0, PAUSE_RAMP_OUT_MS, 'out')).toBe(1);
    expect(computeVelocityRampScale(70, PAUSE_RAMP_OUT_MS, 'out')).toBeCloseTo(0.5, 4);
    expect(computeVelocityRampScale(140, PAUSE_RAMP_OUT_MS, 'out')).toBe(0);

    const parsed = parseTimelineText(createSampleTimelineJson());
    const controller = new AnimationController();
    controller.setFrameRateCap('UNLIMITED');
    controller.setSmartPacing(false);
    controller.loadTrip(parsed.trips[0], false);

    // Play starts at scale 0 and ramps smoothly up to 1 after 180ms
    controller.play();
    expect(controller.getVelocityRampScale()).toBe(0);

    stepRaf(1000); // dt = 16.67ms
    const earlyScale = controller.getVelocityRampScale();
    expect(earlyScale).toBeGreaterThan(0);
    expect(earlyScale).toBeLessThan(0.2);

    stepRaf(1090); // dt = 90ms -> total ~106.67ms
    const midScale = controller.getVelocityRampScale();
    expect(midScale).toBeGreaterThan(earlyScale);
    expect(midScale).toBeLessThan(1);

    stepRaf(1180); // dt = 90ms -> total >= 180ms
    expect(controller.getVelocityRampScale()).toBe(1);

    // Pause marks isPlaying = false immediately while smoothly decelerating to 0 over 140ms
    controller.pause();
    expect(controller.getSnapshot()!.isPlaying).toBe(false);
    const coastStart = controller.getVelocityRampScale();
    expect(coastStart).toBeCloseTo(1, 3);

    stepRaf(1250); // +70ms -> mid deceleration
    const coastMid = controller.getVelocityRampScale();
    expect(coastMid).toBeGreaterThan(0);
    expect(coastMid).toBeLessThan(coastStart);

    stepRaf(1330); // +80ms -> total 150ms >= 140ms -> complete stop
    expect(controller.getVelocityRampScale()).toBe(0);
    expect(rafQueue.length).toBe(0);

    // Manual scrub immediately bypasses ramp for 100% instant seeking
    controller.play();
    expect(controller.getVelocityRampScale()).toBe(0);
    controller.seekToProgress(0.5);
    expect(controller.getVelocityRampScale()).toBe(1);
    expect(controller.getSnapshot()!.progress).toBeCloseTo(0.5, 5);

    controller.destroy();
  });

  it('resolves native Android back navigation in exact 4-tier priority order', () => {
    // Tier 1 (inspectors/popovers) beats Tier 2 (modals/sheets) and Tier 3 (spatial modes)
    expect(
      resolveBackNavigationAction(
        makeCleanBackState({
          hasStopInspector: true,
          isSettingsOpen: true,
          spatialMode: 'veins',
        })
      )
    ).toBe('CLOSE_STOP_INSPECTOR');

    expect(
      resolveBackNavigationAction(
        makeCleanBackState({
          hasPlaybackPopover: true,
          toolsSheetOpen: true,
          spatialMode: 'globe',
        })
      )
    ).toBe('CLOSE_PLAYBACK_POPOVER');

    expect(
      resolveBackNavigationAction(
        makeCleanBackState({
          hasSettingPreview: true,
          isSettingsOpen: true,
        })
      )
    ).toBe('CLOSE_SETTING_PREVIEW');

    // Tier 2 (modals/sheets) beats Tier 3 (spatial modes)
    expect(
      resolveBackNavigationAction(
        makeCleanBackState({
          isSettingsOpen: true,
          spatialMode: 'split',
        })
      )
    ).toBe('CLOSE_SETTINGS');

    expect(
      resolveBackNavigationAction(
        makeCleanBackState({
          metroMapOpen: true,
          spatialMode: 'swarm',
        })
      )
    ).toBe('CLOSE_METRO_MAP');

    expect(
      resolveBackNavigationAction(
        makeCleanBackState({
          sidebarOpen: true,
        })
      )
    ).toBe('CLOSE_SIDEBAR');

    // Tier 3 (special spatial modes return to 'day')
    for (const mode of ['veins', 'globe', 'swarm', 'split'] as const) {
      expect(
        resolveBackNavigationAction(makeCleanBackState({ spatialMode: mode }))
      ).toBe('EXIT_SPATIAL_MODE');
    }

    // Tier 4 (root 'day' view with nothing open allows default OS exit)
    expect(resolveBackNavigationAction(makeCleanBackState())).toBe('ALLOW_EXIT');
  });
});
