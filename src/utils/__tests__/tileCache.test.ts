import { describe, expect, it, vi } from 'vitest';
import {
  computeCorridorTileCoords,
  computePyramidCorridorTiles,
  createCachedFetch,
  densifyRouteCoords,
  extractLiveStyleTileTemplates,
  formatTileUrl,
  isCacheableTileUrl,
  lngLatToTile,
  PRECACHE_CONCURRENCY,
  PRECACHE_TIMEOUT_MS,
  precacheCorridorTiles,
  TILE_CACHE_NAME,
} from '../tileCache';
import { haversineMeters } from '../geo';

function createMockCacheStorage() {
  const store = new Map<string, Response>();
  const cache: Cache = {
    match: vi.fn(async (req: RequestInfo | URL) => {
      const key = typeof req === 'string' ? req : req instanceof URL ? req.toString() : req.url;
      const found = store.get(key);
      return found ? found.clone() : undefined;
    }),
    put: vi.fn(async (req: RequestInfo | URL, res: Response) => {
      const key = typeof req === 'string' ? req : req instanceof URL ? req.toString() : req.url;
      store.set(key, res.clone());
    }),
    keys: vi.fn(async () => Array.from(store.keys()).map((u) => new Request(u))),
    delete: vi.fn(async (req: RequestInfo | URL) => {
      const key = typeof req === 'string' ? req : req instanceof URL ? req.toString() : req.url;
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

describe('CacheStorage Tile Interceptor & 8-Worker Corridor Pre-Downloader (v2.6.0)', () => {
  it('identifies OpenFreeMap, Carto, and Esri tile URLs while ignoring non-tile hosts', () => {
    expect(isCacheableTileUrl('https://tiles.openfreemap.org/planet/20250101/14/8849/5556.pbf')).toBe(true);
    expect(isCacheableTileUrl('https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json')).toBe(true);
    expect(isCacheableTileUrl('https://tiles-a.basemaps.cartocdn.com/vectortiles/carto.streets/14/8849/5556.mvt')).toBe(true);
    expect(isCacheableTileUrl('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/14/5556/8849')).toBe(true);
    expect(isCacheableTileUrl('https://example.com/api/data')).toBe(false);
    expect(isCacheableTileUrl('/local/asset.js')).toBe(false);
  });

  it('computes accurate Slippy Map tile coordinates and 1-tile corridor buffer at z14 & z12', () => {
    // Prague Old Town (50.0875°N, 14.4213°E) at z=14
    const tile = lngLatToTile(14.4213, 50.0875, 14);
    expect(tile.z).toBe(14);
    expect(tile.x).toBe(8848);
    expect(tile.y).toBe(5550);

    const corridor = computeCorridorTileCoords(
      [
        { lat: 50.0875, lng: 14.4213 },
        { lat: 50.095, lng: 14.445 },
      ],
      [14, 12],
      1
    );

    const z14 = corridor.filter((t) => t.z === 14);
    const z12 = corridor.filter((t) => t.z === 12);
    // Single tile with 1-tile buffer produces at least 9 unique tiles
    expect(z14.length).toBeGreaterThanOrEqual(9);
    expect(z12.length).toBeGreaterThanOrEqual(9);
    // Deduplicated strictly
    const keys = new Set(corridor.map((t) => `${t.z}/${t.x}/${t.y}`));
    expect(keys.size).toBe(corridor.length);

    expect(
      formatTileUrl('https://tiles.openfreemap.org/planet/{z}/{x}/{y}.pbf', tile)
    ).toBe('https://tiles.openfreemap.org/planet/14/8848/5550.pbf');
  });

  it('transparently caches GET tile responses and serves repeat hits from CacheStorage without network', async () => {
    const { storage, store } = createMockCacheStorage();
    const baseFetch = vi.fn(async () => new Response('tile-bytes', { status: 200 }));
    const cachedFetch = createCachedFetch(baseFetch as unknown as typeof fetch, storage, 2500);

    const url = 'https://tiles.openfreemap.org/planet/14/8848/5556.pbf';
    const first = await cachedFetch(url);
    expect(await first.text()).toBe('tile-bytes');
    expect(baseFetch).toHaveBeenCalledTimes(1);

    // Wait a microtask for background cache.put
    await new Promise((r) => setTimeout(r, 10));
    expect(store.has(url)).toBe(true);

    // Second request hits CacheStorage directly with zero network calls
    const second = await cachedFetch(url);
    expect(await second.text()).toBe('tile-bytes');
    expect(baseFetch).toHaveBeenCalledTimes(1);

    // Non-GET requests bypass CacheStorage
    await cachedFetch(url, { method: 'POST' });
    expect(baseFetch).toHaveBeenCalledTimes(2);
  });

  it('densifies 10km straight transit legs to <= 250m spacing and builds 3-tier pyramid (z11/z13 bbox+2, z14 corridor+2)', () => {
    // ~9.8 km straight segment across Prague -> Brandýs direction
    const longLeg = [
      { lat: 50.0875, lng: 14.4213 },
      { lat: 50.155, lng: 14.51 },
    ];
    const dense = densifyRouteCoords(longLeg, 250);
    expect(dense.length).toBeGreaterThanOrEqual(35);
    for (let i = 1; i < dense.length; i++) {
      const gap = haversineMeters(
        dense[i - 1].lat,
        dense[i - 1].lng,
        dense[i].lat,
        dense[i].lng
      );
      expect(gap).toBeLessThanOrEqual(255);
    }

    const pyramid = computePyramidCorridorTiles(longLeg);
    const z11 = pyramid.tier1.filter((t) => t.z === 11);
    const z13 = pyramid.tier1.filter((t) => t.z === 13);
    const z14 = pyramid.tier2.filter((t) => t.z === 14);
    expect(z11.length).toBeGreaterThanOrEqual(25); // 2-tile margin => at least 5x5
    expect(z13.length).toBeGreaterThanOrEqual(25);
    expect(z14.length).toBeGreaterThanOrEqual(30);
    expect(PRECACHE_CONCURRENCY).toBe(10);
    expect(PRECACHE_TIMEOUT_MS).toBe(3500);

    // Live style source template extraction picks up dynamic OpenFreeMap versioned Planet URLs
    const mockMap = {
      getStyle: () => ({
        sources: {
          'openfreemap-3d': { type: 'vector', url: 'https://tiles.openfreemap.org/planet' },
        },
      }),
      getSource: (id: string) =>
        id === 'openfreemap-3d'
          ? {
              tiles: [
                'https://tiles.openfreemap.org/planet/20260101_001001_pt/{z}/{x}/{y}.pbf',
              ],
            }
          : undefined,
    };
    expect(extractLiveStyleTileTemplates(mockMap)).toEqual([
      'https://tiles.openfreemap.org/planet/20260101_001001_pt/{z}/{x}/{y}.pbf',
    ]);
  });

  it('precacheCorridorTiles downloads Tier 1 (z11/z13) + Tier 2 (z14) across 10 workers and skips cached tiles on replay', async () => {
    const { storage } = createMockCacheStorage();
    const baseFetch = vi.fn(async () => new Response('pbf', { status: 200 }));
    const styleSources = {
      'openfreemap-3d': {
        type: 'vector',
        tiles: ['https://tiles.openfreemap.org/planet/test/{z}/{x}/{y}.pbf'],
      },
    };
    const route = [
      { lat: 50.0875, lng: 14.4213 },
      { lat: 50.09, lng: 14.425 },
    ];

    const firstRun = await precacheCorridorTiles(route, 'DAYLIGHT', undefined, {
      styleSources,
      fetchFn: baseFetch as unknown as typeof fetch,
      cacheStorage: storage,
      concurrency: 10,
      timeoutMs: 3500,
    });
    expect(firstRun.tier1Total).toBeGreaterThanOrEqual(50);
    expect(firstRun.tier2Total).toBeGreaterThanOrEqual(25);
    expect(firstRun.downloaded).toBe(firstRun.total);
    expect(firstRun.cachedHits).toBe(0);
    expect(firstRun.percent).toBe(100);

    // Second run on same route skips all network downloads via CacheStorage hits
    const callsBefore = baseFetch.mock.calls.length;
    const secondRun = await precacheCorridorTiles(route, 'DAYLIGHT', undefined, {
      styleSources,
      fetchFn: baseFetch as unknown as typeof fetch,
      cacheStorage: storage,
      concurrency: 10,
      timeoutMs: 3500,
    });
    expect(secondRun.cachedHits).toBe(secondRun.total);
    expect(secondRun.downloaded).toBe(0);
    expect(baseFetch.mock.calls.length).toBe(callsBefore);
  });
});
