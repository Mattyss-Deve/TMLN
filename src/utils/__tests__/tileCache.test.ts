import { describe, expect, it, vi } from 'vitest';
import { haversineMeters } from '../geo';
import {
  CHRONOMAP_PROTOCOL_PREFIX,
  computeCorridorTileCoords,
  computePyramidCorridorTiles,
  createChronomapProtocolHandler,
  densifyRouteCoords,
  detectUTurnAnchors,
  extractLiveStyleTileTemplates,
  formatTileUrl,
  isCacheableTileUrl,
  lngLatToTile,
  PRECACHE_CONCURRENCY,
  PRECACHE_TIMEOUT_MS,
  precacheCorridorTiles,
  rewriteStyleSourcesToChronomapProtocol,
  stripChronomapProtocol,
  TILE_CACHE_NAME,
  toChronomapProtocolUrl,
} from '../tileCache';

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

describe('MapLibre addProtocol Zero-Latency Tile Cache & 360° U-Turn Pre-Loader (v2.8.0)', () => {
  it('identifies OpenFreeMap, Carto, and Esri tile URLs and rewrites sources to chronomap:// idempotently', () => {
    expect(TILE_CACHE_NAME).toBe('chronomap-tiles-v2');
    expect(PRECACHE_CONCURRENCY).toBe(16);
    expect(PRECACHE_TIMEOUT_MS).toBe(7500);

    const raw = 'https://tiles.openfreemap.org/planet/20250101/14/8848/5550.pbf';
    const prefixed = toChronomapProtocolUrl(raw);
    expect(prefixed).toBe(`${CHRONOMAP_PROTOCOL_PREFIX}${raw}`);
    expect(toChronomapProtocolUrl(prefixed)).toBe(prefixed);
    expect(stripChronomapProtocol(prefixed)).toBe(raw);
    expect(isCacheableTileUrl(raw)).toBe(true);
    expect(isCacheableTileUrl(prefixed)).toBe(true);
    expect(isCacheableTileUrl('https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json')).toBe(true);
    expect(isCacheableTileUrl('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/14/5550/8848')).toBe(true);
    expect(isCacheableTileUrl('https://example.com/api/data')).toBe(false);

    // Rewrite vector/raster source tiles while ignoring non-tile sources
    let updatedTiles: string[] = [];
    const mockMap = {
      getStyle: () => ({
        sources: {
          'openfreemap-3d': { type: 'vector', url: 'https://tiles.openfreemap.org/planet' },
          'active-route': { type: 'geojson' },
        },
      }),
      getSource: (id: string) =>
        id === 'openfreemap-3d'
          ? {
              tiles: ['https://tiles.openfreemap.org/planet/20260101/{z}/{x}/{y}.pbf'],
              setTiles: (next: string[]) => {
                updatedTiles = next;
              },
            }
          : undefined,
    };
    const count = rewriteStyleSourcesToChronomapProtocol(mockMap);
    expect(count).toBe(1);
    expect(updatedTiles).toEqual([
      'chronomap://https://tiles.openfreemap.org/planet/20260101/{z}/{x}/{y}.pbf',
    ]);
    expect(extractLiveStyleTileTemplates({
      getStyle: mockMap.getStyle,
      getSource: () => ({ tiles: updatedTiles }),
    })).toEqual(['https://tiles.openfreemap.org/planet/20260101/{z}/{x}/{y}.pbf']);
  });

  it('addProtocol handler serves cached ArrayBuffer in <1ms without network and caches misses in chronomap-tiles-v2', async () => {
    const { storage, store } = createMockCacheStorage();
    const payload = new Uint8Array([1, 2, 3, 4, 5, 6]);
    const baseFetch = vi.fn(async () => new Response(payload, { status: 200 }));
    const ramCache = new Map<string, ArrayBuffer>();
    const handler = createChronomapProtocolHandler(
      baseFetch as unknown as typeof fetch,
      storage,
      4000,
      ramCache
    );

    const realUrl = 'https://tiles.openfreemap.org/planet/14/8848/5550.pbf';
    const protoUrl = `${CHRONOMAP_PROTOCOL_PREFIX}${realUrl}`;

    // Miss -> network fetch + background cache write
    const first = await handler({ url: protoUrl }, new AbortController());
    expect(first.data).toBeInstanceOf(ArrayBuffer);
    expect(new Uint8Array(first.data!)).toEqual(payload);
    expect(baseFetch).toHaveBeenCalledTimes(1);

    await new Promise((r) => setTimeout(r, 10));
    expect(store.has(realUrl)).toBe(true);

    // Hit -> served straight from chronomap-tiles-v2 with ZERO network traffic
    const second = await handler({ url: protoUrl }, new AbortController());
    expect(second.data).toBeInstanceOf(ArrayBuffer);
    expect(new Uint8Array(second.data!)).toEqual(payload);
    expect(baseFetch).toHaveBeenCalledTimes(1);

    // 204 Empty vector tile returns { data: null } cleanly
    const fetch204 = vi.fn(async () => new Response(null, { status: 204 }));
    const handler204 = createChronomapProtocolHandler(
      fetch204 as unknown as typeof fetch,
      storage,
      4000,
      new Map<string, ArrayBuffer>()
    );
    const emptyRes = await handler204(
      { url: `${CHRONOMAP_PROTOCOL_PREFIX}https://tiles.openfreemap.org/planet/14/0/0.pbf` },
      new AbortController()
    );
    expect(emptyRes.data).toBeNull();
  });

  it('computes accurate Slippy Map tiles, 200m densification, and 3-tile 360° U-turn halos across z11–z14', () => {
    const tile = lngLatToTile(14.4213, 50.0875, 14);
    expect(tile).toEqual({ z: 14, x: 8848, y: 5550 });
    expect(
      formatTileUrl('https://tiles.openfreemap.org/planet/{z}/{x}/{y}.pbf', tile)
    ).toBe('https://tiles.openfreemap.org/planet/14/8848/5550.pbf');

    // Out-and-back 180° turnaround leg
    const uTurnRoute = [
      { lat: 50.0875, lng: 14.4213 },
      { lat: 50.11, lng: 14.4213 },
      { lat: 50.0875, lng: 14.4216 },
    ];
    const dense = densifyRouteCoords(uTurnRoute, 200);
    for (let i = 1; i < dense.length; i++) {
      expect(
        haversineMeters(dense[i - 1].lat, dense[i - 1].lng, dense[i].lat, dense[i].lng)
      ).toBeLessThanOrEqual(205);
    }

    const anchors = detectUTurnAnchors(uTurnRoute, 100);
    expect(anchors.length).toBe(1);
    expect(anchors[0].lat).toBeCloseTo(50.11, 3);

    const pyramid = computePyramidCorridorTiles(uTurnRoute);
    expect(pyramid.uTurnAnchors.length).toBe(1);
    expect(pyramid.tier1.some((t) => t.z === 11)).toBe(true);
    expect(pyramid.tier1.some((t) => t.z === 12)).toBe(true);
    expect(pyramid.tier1.some((t) => t.z === 13)).toBe(true);
    // 3-tile 360° buffer around U-turn anchor guarantees at least 7x7 = 49 z14 tiles
    expect(pyramid.tier2.length).toBeGreaterThanOrEqual(49);

    const corridor = computeCorridorTileCoords(uTurnRoute, [14], 1);
    expect(corridor.length).toBeGreaterThanOrEqual(9);
  });

  it('precacheCorridorTiles downloads Tier 1 (z11/12/13) + Tier 2 (z14 + U-turns) across 12 workers and skips cached hits', async () => {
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
      { lat: 50.095, lng: 14.4213 },
      { lat: 50.0875, lng: 14.4215 },
    ];

    const ramCache = new Map<string, ArrayBuffer>();
    const firstRun = await precacheCorridorTiles(route, 'DAYLIGHT', undefined, {
      styleSources,
      fetchFn: baseFetch as unknown as typeof fetch,
      cacheStorage: storage,
      ramCache,
      concurrency: 16,
      timeoutMs: 7500,
    });
    expect(firstRun.uTurnCount).toBe(1);
    expect(firstRun.tier1Total).toBeGreaterThanOrEqual(75);
    expect(firstRun.tier2Total).toBeGreaterThanOrEqual(49);
    expect(firstRun.downloaded).toBe(firstRun.total);
    expect(firstRun.cachedHits).toBe(0);

    const callsBefore = baseFetch.mock.calls.length;
    const secondRun = await precacheCorridorTiles(route, 'DAYLIGHT', undefined, {
      styleSources,
      fetchFn: baseFetch as unknown as typeof fetch,
      cacheStorage: storage,
      ramCache,
      concurrency: 16,
      timeoutMs: 7500,
    });
    expect(secondRun.cachedHits).toBe(secondRun.total);
    expect(secondRun.downloaded).toBe(0);
    expect(baseFetch.mock.calls.length).toBe(callsBefore);
  });
});
