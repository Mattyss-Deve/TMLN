import { describe, expect, it, vi } from 'vitest';
import { resolveEffectivePixelRatio } from '../../components/MapCanvas';
import {
  buildSignatureLookPatch,
  CURATED_SIGNATURE_LOOKS,
  isSignatureLookActive,
} from '../../components/MapVisualsSheet';
import {
  APP_VERSION,
  BUILDING_3D_GROWTH_SPAN,
  BUILDING_3D_SOLID_OPACITY,
  BUILDING_3D_SOURCE_MINZOOM,
  BUILDING_3D_ZOOM_PRESETS,
  BUILDING_FOOTPRINTS_MINZOOM,
  DEFAULT_BUILDING_3D_MIN_ZOOM,
  DEFAULT_SETTINGS,
  GRAPHICS_PRESETS,
  normalizeBuilding3DStartZoom,
} from '../../utils/settings';
import {
  CHRONOMAP_PROTOCOL_PREFIX,
  computeLookaheadZ14Tiles,
  createChronomapProtocolHandler,
  enforceOpenFreeMapVectorMaxZoom,
  getRamTile,
  MAX_RAM_TILE_ENTRIES,
  OPENFREEMAP_VECTOR_MAXZOOM,
  PROTOCOL_RETRY_BACKOFF_MS,
  setRamTile,
  TILE_CACHE_NAME,
} from '../../utils/tileCache';
import {
  applySolarAtmospherePaletteToMap,
  buildHeightGradedBuildingColorExpression,
  buildPreviewSunTimestampMs,
  buildSolid3DBuildingBaseExpression,
  buildSolid3DBuildingHeightExpression,
  computeDirectionalSunPosition,
  computeSolarAtmospherePalette,
  createSolarSchedulerState,
  quantizeSolarElevationDeg,
  shouldPushSolarUpdate,
  SOLAR_ELEVATION_QUANTIZE_STEP_DEG,
  SOLAR_UPDATE_MIN_INTERVAL_MS,
  type UnifiedBaseLayerRegistry,
} from '../solarAtmosphere';

function createMockCacheStorage() {
  const store = new Map<string, Response>();
  const cache: Cache = {
    match: vi.fn(async (req: RequestInfo | URL) => {
      const key =
        typeof req === 'string'
          ? req
          : req instanceof URL
            ? req.toString()
            : req.url;
      const found = store.get(key);
      return found ? found.clone() : undefined;
    }),
    put: vi.fn(async (req: RequestInfo | URL, res: Response) => {
      const key =
        typeof req === 'string'
          ? req
          : req instanceof URL
            ? req.toString()
            : req.url;
      store.set(key, res.clone());
    }),
    keys: vi.fn(async () => Array.from(store.keys()).map((u) => new Request(u))),
    delete: vi.fn(async (req: RequestInfo | URL) => {
      const key =
        typeof req === 'string'
          ? req
          : req instanceof URL
            ? req.toString()
            : req.url;
      return store.delete(key);
    }),
    add: vi.fn(async () => undefined),
    addAll: vi.fn(async () => undefined),
    matchAll: vi.fn(async () => []),
  };
  const storage: CacheStorage = {
    open: vi.fn(async (name: string) => {
      expect(name).toBe(TILE_CACHE_NAME);
      return cache;
    }),
    has: vi.fn(async () => true),
    delete: vi.fn(async () => true),
    keys: vi.fn(async () => [TILE_CACHE_NAME]),
    match: vi.fn(async () => undefined),
  };
  return { store, cache, storage };
}

describe('ChronoMap v3.6.0 — Bulletproof Zero-Neuter Tile Cache & Retry Stability', () => {
  it('stores immutable Uint8Array copies (capacity 2400) and keeps cached buffer intact after transferring returned ArrayBuffer', async () => {
    expect(APP_VERSION).toBe('v4.3.0');
    expect(MAX_RAM_TILE_ENTRIES).toBe(2400);
    expect(PROTOCOL_RETRY_BACKOFF_MS).toBe(180);
    expect(OPENFREEMAP_VECTOR_MAXZOOM).toBe(14);

    const ramCache = new Map<string, Uint8Array>();
    const payload = new Uint8Array([10, 22, 34, 46, 58, 70, 82, 94]);
    const url = 'https://tiles.openfreemap.org/planet/20260401/14/8848/5550.pbf';

    expect(setRamTile(url, payload.buffer, MAX_RAM_TILE_ENTRIES, ramCache)).toBe(true);
    expect(ramCache.get(url)).toBeInstanceOf(Uint8Array);

    // Mutate original source payload — cached copy MUST stay immutable
    payload[0] = 255;

    const { storage } = createMockCacheStorage();
    const baseFetch = vi.fn(async () => new Response(new Uint8Array([1]), { status: 200 }));
    const handler = createChronomapProtocolHandler(
      baseFetch as unknown as typeof fetch,
      storage,
      6000,
      ramCache
    );

    const res1 = await handler(
      { url: `${CHRONOMAP_PROTOCOL_PREFIX}${url}` },
      new AbortController()
    );
    expect(res1.data).toBeInstanceOf(ArrayBuffer);
    expect(new Uint8Array(res1.data!)).toEqual(
      new Uint8Array([10, 22, 34, 46, 58, 70, 82, 94])
    );

    // Simulate MapLibre Web Worker `postMessage(..., [res1.data])` transfer which detaches/neuters `res1.data`
    const transferred = structuredClone(res1.data!, { transfer: [res1.data!] });
    expect(res1.data!.byteLength).toBe(0); // Returned buffer is now detached/neutered!
    expect(new Uint8Array(transferred)).toEqual(
      new Uint8Array([10, 22, 34, 46, 58, 70, 82, 94])
    );

    // Cached entry in RAM_TILE_LRU MUST remain completely intact (non-neutered) on subsequent reads
    const storedBytes = ramCache.get(url)!;
    expect(storedBytes.byteLength).toBe(8);
    expect(storedBytes[0]).toBe(10);

    const res2 = await handler(
      { url: `${CHRONOMAP_PROTOCOL_PREFIX}${url}` },
      new AbortController()
    );
    expect(res2.data).toBeInstanceOf(ArrayBuffer);
    expect(res2.data!.byteLength).toBe(8);
    expect(new Uint8Array(res2.data!)).toEqual(
      new Uint8Array([10, 22, 34, 46, 58, 70, 82, 94])
    );
    expect(baseFetch).not.toHaveBeenCalled();

    // Direct getRamTile also rejects empty inputs in setRamTile
    expect(setRamTile('https://tiles.openfreemap.org/empty.pbf', new ArrayBuffer(0), 10, ramCache)).toBe(false);
    expect(getRamTile('https://tiles.openfreemap.org/empty.pbf', ramCache)).toBeNull();
  });

  it('rejects empty 0-byte and HTTP error responses from both L1 RAM and L2 CacheStorage, retries once on transient failure, and handles AbortError cleanly', async () => {
    const { storage, store } = createMockCacheStorage();
    const ramCache = new Map<string, Uint8Array>();

    // 1. Empty 200 response (0 bytes) MUST NOT be cached in L1 or L2
    const emptyFetch = vi.fn(async () => new Response(new Uint8Array(0), { status: 200 }));
    const emptyHandler = createChronomapProtocolHandler(
      emptyFetch as unknown as typeof fetch,
      storage,
      6000,
      ramCache,
      MAX_RAM_TILE_ENTRIES,
      10
    );
    const emptyUrl = 'https://tiles.openfreemap.org/planet/14/1/1.pbf';
    const emptyRes = await emptyHandler(
      { url: `${CHRONOMAP_PROTOCOL_PREFIX}${emptyUrl}` },
      new AbortController()
    );
    expect(emptyRes.data).toBeNull();
    expect(ramCache.has(emptyUrl)).toBe(false);
    expect(store.has(emptyUrl)).toBe(false);

    // 2. HTTP 404 error MUST throw and MUST NOT be cached in L1 or L2
    const errFetch = vi.fn(async () => new Response('Not Found', { status: 404 }));
    const errHandler = createChronomapProtocolHandler(
      errFetch as unknown as typeof fetch,
      storage,
      6000,
      ramCache,
      MAX_RAM_TILE_ENTRIES,
      10
    );
    const errUrl = 'https://tiles.openfreemap.org/planet/14/2/2.pbf';
    await expect(
      errHandler({ url: `${CHRONOMAP_PROTOCOL_PREFIX}${errUrl}` }, new AbortController())
    ).rejects.toThrow(/404/);
    expect(ramCache.has(errUrl)).toBe(false);
    expect(store.has(errUrl)).toBe(false);

    // 3. Transient network error retries once and succeeds on attempt 2
    let attempts = 0;
    const flakyFetch = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new TypeError('Network dropped');
      }
      return new Response(new Uint8Array([7, 8, 9]), { status: 200 });
    });
    const retryHandler = createChronomapProtocolHandler(
      flakyFetch as unknown as typeof fetch,
      storage,
      6000,
      ramCache,
      MAX_RAM_TILE_ENTRIES,
      10
    );
    const retryUrl = 'https://tiles.openfreemap.org/planet/14/3/3.pbf';
    const recovered = await retryHandler(
      { url: `${CHRONOMAP_PROTOCOL_PREFIX}${retryUrl}` },
      new AbortController()
    );
    expect(attempts).toBe(2);
    expect(new Uint8Array(recovered.data!)).toEqual(new Uint8Array([7, 8, 9]));
    expect(ramCache.has(retryUrl)).toBe(true);

    // 4. Aborted controller rejects cleanly with AbortError and performs zero retries
    const abortCtrl = new AbortController();
    abortCtrl.abort();
    const abortFetch = vi.fn(async () => new Response(new Uint8Array([1]), { status: 200 }));
    const abortHandler = createChronomapProtocolHandler(
      abortFetch as unknown as typeof fetch,
      storage,
      6000,
      ramCache,
      MAX_RAM_TILE_ENTRIES,
      10
    );
    await expect(
      abortHandler(
        { url: `${CHRONOMAP_PROTOCOL_PREFIX}https://tiles.openfreemap.org/planet/14/4/4.pbf` },
        abortCtrl
      )
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(abortFetch).not.toHaveBeenCalled();

    // 5. enforceOpenFreeMapVectorMaxZoom locks OpenFreeMap vector source maxzoom to 14
    const liveSrc: { url: string; maxzoom?: number } = {
      url: 'https://tiles.openfreemap.org/planet',
      maxzoom: 16,
    };
    const styleSpec: { type: string; url: string; maxzoom?: number } = {
      type: 'vector',
      url: 'https://tiles.openfreemap.org/planet',
      maxzoom: 16,
    };
    const locked = enforceOpenFreeMapVectorMaxZoom({
      getStyle: () => ({ sources: { openmaptiles: styleSpec } }),
      getSource: () => liveSrc,
    });
    expect(locked).toBe(1);
    expect(liveSrc.maxzoom).toBe(14);
    expect(styleSpec.maxzoom).toBe(14);
  });
});

describe('ChronoMap v3.6.0 — Quantized Solar Atmosphere, Directional Sun & Native GPU Sky', () => {
  it('enforces >= 1.0° solar elevation quantization and max 1Hz (1000ms) scheduler gating', () => {
    expect(SOLAR_ELEVATION_QUANTIZE_STEP_DEG).toBe(1.0);
    expect(SOLAR_UPDATE_MIN_INTERVAL_MS).toBe(1000);

    expect(quantizeSolarElevationDeg(12.4)).toBe(12.0);
    expect(quantizeSolarElevationDeg(12.6)).toBe(13.0);
    expect(quantizeSolarElevationDeg(-6.76)).toBe(-7.0);

    const state = createSolarSchedulerState();
    // Initial push always allowed
    expect(shouldPushSolarUpdate(state, 'DYNAMIC', 10.0, 140, 1000)).toBe(true);
    state.lastStyle = 'DYNAMIC';
    state.lastElevDeg = 10.0;
    state.lastAzDeg = 140;
    state.lastPushMs = 1000;

    // Blocked when < 1000ms elapsed even if elevation moved by 2°
    expect(shouldPushSolarUpdate(state, 'DYNAMIC', 12.0, 142, 1600)).toBe(false);

    // Blocked after 1000ms if elevation changed by < 1.0°
    expect(shouldPushSolarUpdate(state, 'DYNAMIC', 10.7, 141, 2200)).toBe(false);

    // Allowed once >= 1000ms elapsed AND elevation delta >= 1.0°
    expect(shouldPushSolarUpdate(state, 'DYNAMIC', 11.0, 141, 2000)).toBe(true);

    // Mode change always pushes immediately
    expect(shouldPushSolarUpdate(state, 'clay', 10.0, 140, 1050)).toBe(true);
  });

  it('interpolates Dawn, Midday, Dusk, Night & Clay palettes smoothly with directional sun geometry and never invokes setFog', () => {
    const night = computeSolarAtmospherePalette({
      mapStyle: 'DYNAMIC',
      solarElevationDeg: -14,
      solarAzimuthDeg: 350,
    });
    const dawn = computeSolarAtmospherePalette({
      mapStyle: 'DYNAMIC',
      solarElevationDeg: 2.0,
      solarAzimuthDeg: 95,
    });
    const noon = computeSolarAtmospherePalette({
      mapStyle: 'DYNAMIC',
      solarElevationDeg: 48,
      solarAzimuthDeg: 180,
    });
    const clay = computeSolarAtmospherePalette({
      mapStyle: 'clay',
      solarElevationDeg: 40,
      solarAzimuthDeg: 215,
    });

    // Smooth darkness progression
    expect(night.darkness).toBe(1);
    expect(dawn.darkness).toBeGreaterThan(0);
    expect(dawn.darkness).toBeLessThan(0.5);
    expect(noon.darkness).toBe(0);

    // Horizon fog-ground-blend presets match flagship targets
    expect(dawn.sky['fog-ground-blend']).toBeCloseTo(0.78, 2);
    expect(noon.sky['fog-ground-blend']).toBeCloseTo(0.55, 2);
    expect(night.sky['fog-ground-blend']).toBeCloseTo(0.85, 2);
    expect(clay.sky['fog-ground-blend']).toBeCloseTo(0.75, 2);
    expect(clay.sky['fog-color'].toUpperCase()).toBe('#EAE4DA');

    // Directional sun position geometry `[1.35, azimuth, polar]`
    const dawnPos = computeDirectionalSunPosition(95, 8);
    const noonPos = computeDirectionalSunPosition(180, 62);
    expect(dawnPos[0]).toBe(1.35);
    expect(dawnPos[1]).toBe(95);
    expect(dawnPos[2]).toBeGreaterThan(noonPos[2]); // Lower sun -> larger polar angle from zenith
    expect(noonPos[1]).toBe(180);
    expect(noonPos[2]).toBeCloseTo(28, 1);

    // applySolarAtmospherePaletteToMap uses setLight + setSky ONLY, NEVER setFog, and NEVER mutates fill-extrusion-height
    const paintCalls: Array<[string, string, unknown]> = [];
    const setLight = vi.fn();
    const setSky = vi.fn();
    const setFog = vi.fn();
    const setLayoutProperty = vi.fn();
    const existingLayers = new Set([
      'bg',
      'water',
      'chronomap-3d-buildings',
      'chronomap-building-footprints',
      'poi_label',
    ]);
    const mockMap = {
      getLayer: (id: string) => (existingLayers.has(id) ? { id } : undefined),
      setPaintProperty: (id: string, prop: string, val: unknown) => {
        paintCalls.push([id, prop, val]);
      },
      setLayoutProperty,
      setLight,
      setSky,
      setFog,
    };
    const reg: UnifiedBaseLayerRegistry = {
      backgroundIds: ['bg'],
      landFillIds: [],
      parkFillIds: [],
      waterFillIds: ['water'],
      waterLineIds: [],
      arterialRoadIds: [],
      secondaryRoadIds: [],
      minorRoadIds: [],
      roadCasingIds: [],
      baseBuildingFillIds: [],
      labelIds: [],
      minorPoiLayerIds: ['poi_label'],
    };

    applySolarAtmospherePaletteToMap(mockMap as never, dawn, reg, {
      waterReflections: true,
      enable3D: true,
      applyPoiVisibility: true,
    });

    expect(setLight).toHaveBeenCalledWith(dawn.light);
    expect(setSky).toHaveBeenCalledWith(dawn.sky);
    expect(setFog).not.toHaveBeenCalled();
    // Minor POIs suppressed when 3D City is active
    expect(setLayoutProperty).toHaveBeenCalledWith('poi_label', 'visibility', 'none');
    // Never mutates fill-extrusion-height or fill-extrusion-base on solar ticks
    expect(paintCalls.some(([, prop]) => prop === 'fill-extrusion-height')).toBe(false);
    expect(paintCalls.some(([, prop]) => prop === 'fill-extrusion-base')).toBe(false);

    // Preview sun hour converter shifts local solar hour monotonically across 05:00..23:00
    const baseMs = Date.UTC(2026, 5, 21, 12, 0, 0);
    const tDawn = buildPreviewSunTimestampMs(baseMs, 14.4, 6.0);
    const tNoon = buildPreviewSunTimestampMs(baseMs, 14.4, 12.0);
    const tNight = buildPreviewSunTimestampMs(baseMs, 14.4, 22.0);
    expect(tNoon - tDawn).toBe(6 * 3_600_000);
    expect(tNight - tNoon).toBe(10 * 3_600_000);
  });
});

describe('ChronoMap v3.6.0 — Solid Architectural 3D Building Growth, Signature Looks & Optimizations', () => {
  it('builds pure GPU height-growth stops (0 at startZoom -> 1.0*render_height at startZoom + 1.0) with solid >= 0.95 opacity', () => {
    expect(BUILDING_FOOTPRINTS_MINZOOM).toBe(12.2);
    expect(BUILDING_3D_SOURCE_MINZOOM).toBe(13.0);
    expect(DEFAULT_BUILDING_3D_MIN_ZOOM).toBe(13.4);
    expect(BUILDING_3D_GROWTH_SPAN).toBeCloseTo(1.0, 4);
    expect(BUILDING_3D_SOLID_OPACITY).toBeGreaterThanOrEqual(0.95);
    expect(BUILDING_3D_SOLID_OPACITY).toBe(0.98);
    expect(BUILDING_3D_ZOOM_PRESETS.map((p) => p.zoom)).toEqual([13.8, 13.4, 13.0]);

    // Legacy v3.5.0 settings migrate cleanly to v3.6.0 presets
    expect(normalizeBuilding3DStartZoom(14.8)).toBe(13.8);
    expect(normalizeBuilding3DStartZoom(14.4)).toBe(13.4);
    expect(normalizeBuilding3DStartZoom(14.0)).toBe(13.0);

    for (const startZoom of [13.0, 13.4, 13.8]) {
      const heightExpr = buildSolid3DBuildingHeightExpression(startZoom) as unknown[];
      const baseExpr = buildSolid3DBuildingBaseExpression(startZoom) as unknown[];

      // ['interpolate', ['linear'], ['zoom'], startZoom, 0, startZoom + 1.0, ['coalesce', ...]]
      expect(heightExpr[0]).toBe('interpolate');
      expect(heightExpr[2]).toEqual(['zoom']);
      expect(heightExpr[3]).toBeCloseTo(startZoom, 2);
      expect(heightExpr[4]).toBe(0);
      expect(heightExpr[5]).toBeCloseTo(startZoom + 1.0, 2);
      expect(heightExpr[6]).toEqual(['coalesce', ['get', 'render_height'], ['get', 'height'], 12]);

      // Matching base growth stops so multi-part roofs never float
      expect(baseExpr[3]).toBeCloseTo(startZoom, 2);
      expect(baseExpr[4]).toBe(0);
      expect(baseExpr[5]).toBeCloseTo(startZoom + 1.0, 2);
      expect(baseExpr[6]).toEqual([
        'coalesce',
        ['get', 'render_min_height'],
        ['get', 'min_height'],
        0,
      ]);
    }

    // 4-stop height-graded architectural material shading (0m, 14m, 35m, 80m+)
    const colorExpr = buildHeightGradedBuildingColorExpression([
      '#DCD6CA',
      '#E6E1D7',
      '#F0ECE4',
      '#F9F7F2',
    ]) as unknown[];
    expect(colorExpr[0]).toBe('interpolate');
    expect(colorExpr[3]).toBe(0);
    expect(colorExpr[5]).toBe(14);
    expect(colorExpr[7]).toBe(35);
    expect(colorExpr[9]).toBe(80);
  });

  it('provides 4 curated one-tap Signature Looks, adaptive lookahead z14 tiles, and DPR thermal ceiling guards', () => {
    expect(CURATED_SIGNATURE_LOOKS.map((l) => l.id)).toEqual([
      'DYNAMIC_CINEMA',
      'MIDNIGHT_FLIGHT',
      'MUSEUM_CLAY',
      'TELEMETRY',
    ]);

    for (const look of CURATED_SIGNATURE_LOOKS) {
      const next = {
        ...DEFAULT_SETTINGS,
        ...buildSignatureLookPatch(DEFAULT_SETTINGS, look.id),
      };
      expect(next.enable3D).toBe(true);
      expect(next.graphics.spaceTimeCube).toBe(false);
      expect(isSignatureLookActive(next, look.id)).toBe(true);
    }

    // Adaptive lookahead computes up to 3 upcoming z=14 tiles ahead of craft
    const ahead = computeLookaheadZ14Tiles(50.0875, 14.4213, 90, 450, 3);
    expect(ahead.length).toBeGreaterThanOrEqual(2);
    expect(ahead.length).toBeLessThanOrEqual(3);
    expect(ahead.every((t) => t.z === 14)).toBe(true);

    // Realistic mobile DPR ceilings: <= 1.35 Performance (LOW/MEDIUM), <= 1.75 Balanced (HIGH), <= 2.15 Ultra (VERY_HIGH/CUSTOM)
    expect(
      resolveEffectivePixelRatio(3.5, {
        preset: 'HIGH',
        pixelRatioCap: GRAPHICS_PRESETS.HIGH.values.pixelRatioCap,
      })
    ).toBe(1.75);
    expect(
      resolveEffectivePixelRatio(3.5, {
        preset: 'MEDIUM',
        pixelRatioCap: 2,
      })
    ).toBe(1.35);
    expect(
      resolveEffectivePixelRatio(3.5, {
        preset: 'CUSTOM',
        pixelRatioCap: 2,
      })
    ).toBeLessThanOrEqual(2.15);
    expect(
      resolveEffectivePixelRatio(3.5, {
        preset: 'LOW',
        pixelRatioCap: GRAPHICS_PRESETS.LOW.values.pixelRatioCap,
      })
    ).toBe(1.35);
  });
});
