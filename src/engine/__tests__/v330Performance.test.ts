import { describe, expect, it, vi } from 'vitest';
import {
  isCameraProjectionDirty,
  selectVisibleStopDioramas,
  STOP_DIORAMA_CAMERA_EPSILON,
  STOP_DIORAMA_DECLUTTER_RADIUS_M,
  STOP_DIORAMA_MAX_VISIBLE,
} from '../../components/StopDioramaOverlay';
import type { PlaceVisit } from '../../types/timeline';
import { createPragueDemoTimelineJson } from '../../data/pragueDemo';
import { APP_VERSION } from '../../utils/settings';
import {
  CHRONOMAP_PROTOCOL_PREFIX,
  computeAdaptivePrecacheTimeoutMs,
  computeCorridorTileCoords,
  computePyramidCorridorTiles,
  CORRIDOR_DENSIFY_STEP_M,
  createChronomapProtocolHandler,
  getRamTile,
  lngLatToTile,
  MAX_RAM_TILE_ENTRIES,
  PRECACHE_CONCURRENCY,
  PRECACHE_TIMEOUT_MS,
  setRamTile,
  TILE_CACHE_NAME,
  waitForResolvedStyleTileTemplates,
} from '../../utils/tileCache';
import { parseTimelineText } from '../../workers/timelineParser';
import { AnimationController } from '../animationController';
import {
  CAMERA_MAX_BEARING_SLEW_DEG_PER_SEC,
  computeCinemaAccelLagMeters,
  createSpringCameraState,
  FORWARD_PADDING_BOTTOM_PX,
  FORWARD_PADDING_TOP_RATIO,
  stepPhaseLockedCameraInPlace,
} from '../springCamera';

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

function makeVisit(id: string, lat: number, lng: number): PlaceVisit {
  return {
    id,
    name: `Stop ${id}`,
    lat,
    lng,
    startTimeMs: 1_700_000_000_000,
    endTimeMs: 1_700_000_600_000,
    dwellDurationMs: 600_000,
  };
}

describe('v3.3.0 120Hz Silky Performance, L1 RAM Tile Engine & Phase-Locked Camera', () => {
  it('preserves v3.3.0 120Hz performance tuning in v3.4.0 (16 workers, 180m densification, 7.5s adaptive timeout, 1500 L1 RAM slots)', () => {
    expect(APP_VERSION).toBe('v3.4.0');
    expect(MAX_RAM_TILE_ENTRIES).toBe(1500);
    expect(CORRIDOR_DENSIFY_STEP_M).toBe(180);
    expect(PRECACHE_CONCURRENCY).toBe(16);
    expect(PRECACHE_TIMEOUT_MS).toBe(7500);
    expect(computeAdaptivePrecacheTimeoutMs(50)).toBeGreaterThanOrEqual(3500);
    expect(computeAdaptivePrecacheTimeoutMs(900)).toBe(7500);
  });

  it('enforces L1 RAM LRU hit cloning, recency promotion, eviction ordering, and L2 CacheStorage promotion', async () => {
    const lru = new Map<string, ArrayBuffer>();
    const bufA = new Uint8Array([10, 20, 30]).buffer;
    const bufB = new Uint8Array([40, 50, 60]).buffer;
    const bufC = new Uint8Array([70, 80, 90]).buffer;
    const bufD = new Uint8Array([11, 22, 33]).buffer;

    setRamTile('tile://a', bufA, 3, lru);
    setRamTile('tile://b', bufB, 3, lru);
    setRamTile('tile://c', bufC, 3, lru);
    expect(Array.from(lru.keys())).toEqual(['tile://a', 'tile://b', 'tile://c']);

    // Touch 'tile://a' -> promotes to MRU tail, returns a fresh cloned ArrayBuffer
    const hitA = getRamTile('tile://a', lru);
    expect(hitA).toBeInstanceOf(ArrayBuffer);
    expect(new Uint8Array(hitA!)).toEqual(new Uint8Array([10, 20, 30]));
    // Mutating returned clone must NOT corrupt cached buffer
    new Uint8Array(hitA!)[0] = 255;
    expect(new Uint8Array(getRamTile('tile://a', lru)!)[0]).toBe(10);
    expect(Array.from(lru.keys())).toEqual(['tile://b', 'tile://c', 'tile://a']);

    // Inserting 4th tile with maxEntries = 3 evicts LRU ('tile://b')
    setRamTile('tile://d', bufD, 3, lru);
    expect(lru.has('tile://b')).toBe(false);
    expect(Array.from(lru.keys())).toEqual(['tile://c', 'tile://a', 'tile://d']);

    // Protocol handler checks L1 RAM first (<0.05ms, zero CacheStorage IPC), then promotes L2 hits into L1
    const { storage, cache } = createMockCacheStorage();
    const l2Url = 'https://tiles.openfreemap.org/planet/20260101/14/8848/5550.pbf';
    await cache.put(l2Url, new Response(new Uint8Array([9, 8, 7]), { status: 200 }));

    const baseFetch = vi.fn(async () => new Response(new Uint8Array([1, 1, 1]), { status: 200 }));
    const protocolLru = new Map<string, ArrayBuffer>();
    const handler = createChronomapProtocolHandler(
      baseFetch as unknown as typeof fetch,
      storage,
      5000,
      protocolLru,
      1500
    );

    // First read: L1 miss -> L2 hit -> promoted into L1 RAM
    const fromL2 = await handler(
      { url: `${CHRONOMAP_PROTOCOL_PREFIX}${l2Url}` },
      new AbortController()
    );
    expect(new Uint8Array(fromL2.data!)).toEqual(new Uint8Array([9, 8, 7]));
    expect(protocolLru.has(l2Url)).toBe(true);
    expect(baseFetch).not.toHaveBeenCalled();

    const matchCallsBeforeL1Hit = (cache.match as ReturnType<typeof vi.fn>).mock.calls.length;

    // Second read: served straight from L1 RAM with ZERO L2 CacheStorage IPC
    const fromL1 = await handler(
      { url: `${CHRONOMAP_PROTOCOL_PREFIX}${l2Url}` },
      new AbortController()
    );
    expect(new Uint8Array(fromL1.data!)).toEqual(new Uint8Array([9, 8, 7]));
    expect((cache.match as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
      matchCallsBeforeL1Hit
    );
  });

  it('orders z14 corridor tiles strictly chronologically (start -> end) with 2-tile buffers and waits for resolved style TileJSON', async () => {
    // 10 km west-to-east journey across distinct z14 tile columns
    const start = { lat: 50.0875, lng: 14.35 };
    const mid = { lat: 50.0875, lng: 14.43 };
    const end = { lat: 50.0875, lng: 14.51 };

    const z14Tiles = computeCorridorTileCoords([start, mid, end], [14], 2, 600);
    const startTile = lngLatToTile(start.lng, start.lat, 14);
    const midTile = lngLatToTile(mid.lng, mid.lat, 14);
    const endTile = lngLatToTile(end.lng, end.lat, 14);

    const keyOf = (t: { z: number; x: number; y: number }) => `${t.z}/${t.x}/${t.y}`;
    const keys = z14Tiles.map(keyOf);

    const startIdx = keys.indexOf(keyOf(startTile));
    const midIdx = keys.indexOf(keyOf(midTile));
    const endIdx = keys.indexOf(keyOf(endTile));

    expect(startIdx).toBe(0);
    expect(midIdx).toBeGreaterThan(startIdx);
    expect(endIdx).toBeGreaterThan(midIdx);

    // Every tile in start's 2-tile surrounding buffer (5x5 = 25 tiles) precedes end's center tile
    for (let dx = -2; dx <= 2; dx++) {
      for (let dy = -2; dy <= 2; dy++) {
        const bufIdx = keys.indexOf(`14/${startTile.x + dx}/${startTile.y + dy}`);
        expect(bufIdx).toBeGreaterThanOrEqual(0);
        expect(bufIdx).toBeLessThan(endIdx);
      }
    }

    // Pyramid guarantees 100% of z11, z12, z13 base pyramid in Phase 1 + chronological z14 in Phase 2
    const pyramid = computePyramidCorridorTiles([start, mid, end]);
    expect(pyramid.tier1.some((t) => t.z === 11)).toBe(true);
    expect(pyramid.tier1.some((t) => t.z === 12)).toBe(true);
    expect(pyramid.tier1.some((t) => t.z === 13)).toBe(true);
    expect(pyramid.tier2[0]).toEqual(startTile);

    // waitForResolvedStyleTileTemplates waits until TileJSON source resolves concrete `{z}` URLs
    let resolvedTiles: string[] | undefined;
    const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
    const mockMap = {
      getStyle: () => ({
        sources: {
          'openfreemap-3d': {
            type: 'vector',
            url: 'https://tiles.openfreemap.org/planet',
          },
        },
      }),
      getSource: () => ({
        tiles: resolvedTiles,
        setTiles: (next: string[]) => {
          resolvedTiles = next;
        },
      }),
      on: (ev: string, fn: (...args: unknown[]) => void) => {
        if (!listeners.has(ev)) listeners.set(ev, new Set());
        listeners.get(ev)!.add(fn);
      },
      off: (ev: string, fn: (...args: unknown[]) => void) => {
        listeners.get(ev)?.delete(fn);
      },
    };

    setTimeout(() => {
      resolvedTiles = ['https://tiles.openfreemap.org/planet/20260401/{z}/{x}/{y}.pbf'];
      listeners.get('sourcedata')?.forEach((fn) => fn());
    }, 30);

    const templates = await waitForResolvedStyleTileTemplates(mockMap, 500);
    expect(templates).toEqual([
      'https://tiles.openfreemap.org/planet/20260401/{z}/{x}/{y}.pbf',
    ]);
    expect(resolvedTiles).toEqual([
      `${CHRONOMAP_PROTOCOL_PREFIX}https://tiles.openfreemap.org/planet/20260401/{z}/{x}/{y}.pbf`,
    ]);
  });

  it('phase-locks springCamera & AnimationController position with 0 ms lag (outputLng === targetLng, outputLat === targetLat)', () => {
    expect(CAMERA_MAX_BEARING_SLEW_DEG_PER_SEC).toBe(165);
    expect(FORWARD_PADDING_TOP_RATIO).toBe(0.24);
    expect(FORWARD_PADDING_BOTTOM_PX).toBe(32);
    expect(computeCinemaAccelLagMeters(3.5, 65, 1, true)).toBe(0);

    const cam = createSpringCameraState();
    const waypoints = [
      { lng: 14.4213, lat: 50.0875, bearing: 10 },
      { lng: 14.4235, lat: 50.0891, bearing: 45 },
      { lng: 14.4289, lat: 50.0924, bearing: 175 },
      { lng: 14.4192, lat: 50.0842, bearing: 260 },
    ];

    let nowMs = 1000;
    for (const wp of waypoints) {
      const out = stepPhaseLockedCameraInPlace(
        cam,
        {
          lng: wp.lng,
          lat: wp.lat,
          zoom: 15.2,
          pitch: 54,
          bearing: wp.bearing,
        },
        nowMs
      );
      // Strictly zero positional spring lag on every single 120Hz frame
      expect(out.lng).toBe(wp.lng);
      expect(out.lat).toBe(wp.lat);
      expect(cam.lng.value).toBe(wp.lng);
      expect(cam.lat.value).toBe(wp.lat);
      expect(cam.lng.velocity).toBe(0);
      expect(cam.lat.velocity).toBe(0);
      nowMs += 8.33; // 120Hz frame step
    }

    // Verify AnimationController emits zero acceleration-lag offset and exact coordinates
    const parsed = parseTimelineText(createPragueDemoTimelineJson());
    const controller = new AnimationController();
    controller.loadTrip(parsed.dayTrips[0], false);
    const frame = controller.seekDeterministicProgress(0.35);
    expect(frame).not.toBeNull();
    expect(frame!.cinemaAccelLagM).toBe(0);

    const locked = stepPhaseLockedCameraInPlace(
      createSpringCameraState(),
      {
        lng: frame!.lng,
        lat: frame!.lat,
        zoom: 15.2,
        pitch: 54,
        bearing: frame!.bearing,
      },
      2000
    );
    expect(locked.lng).toBe(frame!.lng);
    expect(locked.lat).toBe(frame!.lat);
    controller.destroy();
  });

  it('culls StopDioramaOverlay to at most the 5 nearest stops within 1.2 km and skips projection when camera delta < 1e-6', () => {
    expect(STOP_DIORAMA_MAX_VISIBLE).toBe(5);
    expect(STOP_DIORAMA_DECLUTTER_RADIUS_M).toBe(1200);
    expect(STOP_DIORAMA_CAMERA_EPSILON).toBe(1e-6);

    const originLat = 50.0875;
    const originLng = 14.4213;

    // Create 20 stops: 10 inside 1.2km (100m..1000m) and 10 outside 1.2km (1300m..4000m)
    const visits: PlaceVisit[] = [];
    for (let i = 1; i <= 20; i++) {
      const distMeters = i <= 10 ? i * 100 : 1200 + (i - 10) * 280;
      const dLat = distMeters / 111_320;
      visits.push(makeVisit(`v-${i}`, originLat + dLat, originLng));
    }
    // Shuffle order to verify sorting
    const shuffled = [...visits].reverse();

    const visible = selectVisibleStopDioramas(shuffled, originLat, originLng, null, null);
    expect(visible).toHaveLength(5);
    expect(visible.map((e) => e.visit.id)).toEqual(['v-1', 'v-2', 'v-3', 'v-4', 'v-5']);
    for (const entry of visible) {
      expect(entry.distanceM).toBeLessThanOrEqual(1200);
    }

    // Distant stops (> 1.2km) are excluded unless actively docked/edited
    const farOnly = visits.slice(10); // all >= 1480m
    expect(selectVisibleStopDioramas(farOnly, originLat, originLng, null, null)).toHaveLength(0);
    const withDocked = selectVisibleStopDioramas(
      farOnly,
      originLat,
      originLng,
      'v-15',
      null
    );
    expect(withDocked).toHaveLength(1);
    expect(withDocked[0].visit.id).toBe('v-15');

    // Camera-dirty guard: < 1e-6 delta across all 5 parameters -> false (skip map.project)
    const baseCam = {
      lng: 14.4213,
      lat: 50.0875,
      zoom: 15.2,
      pitch: 54,
      bearing: 120,
    };
    expect(isCameraProjectionDirty(null, baseCam)).toBe(true);
    expect(
      isCameraProjectionDirty(baseCam, {
        lng: baseCam.lng + 5e-7,
        lat: baseCam.lat - 5e-7,
        zoom: baseCam.zoom + 1e-7,
        pitch: baseCam.pitch,
        bearing: baseCam.bearing + 2e-7,
      })
    ).toBe(false);
    expect(
      isCameraProjectionDirty(baseCam, {
        ...baseCam,
        bearing: baseCam.bearing + 2e-6,
      })
    ).toBe(true);
  });
});
