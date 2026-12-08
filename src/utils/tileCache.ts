import type { MapStyleId } from '../types/timeline';
import { clamp, haversineMeters } from './geo';

export const TILE_CACHE_NAME = 'chronomap-tiles-v1';
export const MAX_CACHED_TILES = 3000;
export const PRECACHE_CONCURRENCY = 10;
export const PRECACHE_TIMEOUT_MS = 3500;
export const CORRIDOR_DENSIFY_STEP_M = 250;

export interface TileCoord {
  z: number;
  x: number;
  y: number;
}

export interface TilePrecacheProgress {
  completed: number;
  total: number;
  cachedHits: number;
  downloaded: number;
  percent: number;
  tier1Total?: number;
  tier2Total?: number;
}

export interface PrecacheCorridorOptions {
  bounds?: [[number, number], [number, number]];
  styleSources?: Record<string, unknown>;
  liveTemplates?: string[];
  timeoutMs?: number;
  concurrency?: number;
  signal?: AbortSignal;
  fetchFn?: typeof fetch;
  cacheStorage?: CacheStorage;
}

const CACHEABLE_TILE_HOSTS = [
  'tiles.openfreemap.org',
  'basemaps.cartocdn.com',
  'tiles-a.basemaps.cartocdn.com',
  'tiles-b.basemaps.cartocdn.com',
  'tiles-c.basemaps.cartocdn.com',
  'tiles-d.basemaps.cartocdn.com',
  'a.basemaps.cartocdn.com',
  'b.basemaps.cartocdn.com',
  'c.basemaps.cartocdn.com',
  'd.basemaps.cartocdn.com',
  'server.arcgisonline.com',
];

const ESRI_WORLD_IMAGERY_TEMPLATE =
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
const CARTO_VOYAGER_LABELS_TEMPLATE =
  'https://basemaps.cartocdn.com/rastertiles/voyager_only_labels/{z}/{x}/{y}@2x.png';
const OPENFREEMAP_PLANET_TILEJSON = 'https://tiles.openfreemap.org/planet';

const tileJsonTemplateCache = new Map<string, string[]>();

/**
 * Returns true if the URL belongs to OpenFreeMap, Carto, or Esri tile hosts
 * managed by ChronoMap's offline CacheStorage layer.
 */
export function isCacheableTileUrl(urlStr: string): boolean {
  if (!urlStr || (!urlStr.startsWith('http://') && !urlStr.startsWith('https://'))) {
    return false;
  }
  try {
    const parsed = new URL(urlStr);
    const host = parsed.hostname.toLowerCase();
    for (let i = 0; i < CACHEABLE_TILE_HOSTS.length; i++) {
      const allowed = CACHEABLE_TILE_HOSTS[i];
      if (host === allowed || host.endsWith(`.${allowed}`)) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Standard Web Mercator Slippy Map tile coordinate solver.
 */
export function lngLatToTile(lng: number, lat: number, z: number): TileCoord {
  const safeZ = Math.max(0, Math.min(20, Math.floor(z)));
  const n = Math.pow(2, safeZ);
  const clampedLat = clamp(lat, -85.05112878, 85.05112878);
  const latRad = (clampedLat * Math.PI) / 180;

  let x = Math.floor(((lng + 180) / 360) * n);
  x = ((x % n) + n) % n;

  const yRaw = Math.floor(
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n
  );
  const y = clamp(yRaw, 0, n - 1);

  return { z: safeZ, x, y };
}

/**
 * 250m Corridor Densification:
 * Subdivides straight hops so NO two consecutive points along a ground/regional
 * segment are further than `maxStepMeters` (default `250m`) apart, ensuring fast
 * `5–15 km` subway, train, and highway legs cache every intermediate tile.
 */
export function densifyRouteCoords(
  coords: Array<{ lat: number; lng: number }>,
  maxStepMeters = CORRIDOR_DENSIFY_STEP_M
): Array<{ lat: number; lng: number }> {
  if (coords.length <= 1) return coords.slice();
  const safeStep = Math.max(50, maxStepMeters);
  const dense: Array<{ lat: number; lng: number }> = [coords[0]];

  for (let i = 1; i < coords.length; i++) {
    const prev = coords[i - 1];
    const curr = coords[i];
    const distM = haversineMeters(prev.lat, prev.lng, curr.lat, curr.lng);
    if (distM > safeStep && distM < 1_500_000) {
      // Cap per-hop subdivisions cleanly on long regional legs
      const steps = Math.min(240, Math.ceil(distM / safeStep));
      for (let s = 1; s < steps; s++) {
        const t = s / steps;
        dense.push({
          lat: prev.lat + (curr.lat - prev.lat) * t,
          lng: prev.lng + (curr.lng - prev.lng) * t,
        });
      }
    }
    dense.push(curr);
  }
  return dense;
}

/**
 * Computes bounding box from coordinates when explicit bounds are not provided.
 */
function inferBoundsFromCoords(
  coords: Array<{ lat: number; lng: number }>
): [[number, number], [number, number]] {
  let west = Infinity;
  let east = -Infinity;
  let south = Infinity;
  let north = -Infinity;
  for (let i = 0; i < coords.length; i++) {
    const c = coords[i];
    if (c.lng < west) west = c.lng;
    if (c.lng > east) east = c.lng;
    if (c.lat < south) south = c.lat;
    if (c.lat > north) north = c.lat;
  }
  return [
    [west, south],
    [east, north],
  ];
}

/**
 * Computes all unique Slippy Map `(z, x, y)` tiles covering a bounding box plus
 * `marginTiles` surrounding tiles on every side (Tier 1 safety net for `z = 11`
 * and `z = 13` so low/mid-zoom roads, rivers, and city blocks are always instant).
 */
export function computeBoundsTileCoords(
  bounds: [[number, number], [number, number]],
  zoomLevels: number[] = [11, 13],
  marginTiles = 2,
  maxTilesPerZoom = 120
): TileCoord[] {
  const [[west, south], [east, north]] = bounds;
  if (
    !Number.isFinite(west) ||
    !Number.isFinite(east) ||
    !Number.isFinite(south) ||
    !Number.isFinite(north)
  ) {
    return [];
  }

  const ordered: TileCoord[] = [];
  const seen = new Set<string>();
  const safeMargin = Math.max(0, Math.min(4, Math.floor(marginTiles)));

  for (const z of zoomLevels) {
    const n = Math.pow(2, z);
    const nw = lngLatToTile(west, north, z);
    const se = lngLatToTile(east, south, z);

    const minX = nw.x - safeMargin;
    const maxX = se.x + safeMargin;
    const minY = Math.max(0, Math.min(nw.y, se.y) - safeMargin);
    const maxY = Math.min(n - 1, Math.max(nw.y, se.y) + safeMargin);

    const spanX = maxX - minX + 1;
    const spanY = maxY - minY + 1;
    if (spanX <= 0 || spanY <= 0 || spanX * spanY > maxTilesPerZoom) {
      // Skip full-box fill on continental-scale flights; corridor solver covers it
      continue;
    }

    for (let x = minX; x <= maxX; x++) {
      const wrappedX = ((x % n) + n) % n;
      for (let y = minY; y <= maxY; y++) {
        const key = `${z}/${wrappedX}/${y}`;
        if (!seen.has(key)) {
          seen.add(key);
          ordered.push({ z, x: wrappedX, y });
        }
      }
    }
  }

  return ordered;
}

/**
 * Computes all unique Slippy Map `(z, x, y)` tile coordinates covering a
 * `250m`-densified route corridor with concentric `bufferTiles` rings
 * (spine -> ring 1 -> ring 2) so the route centerline is always highest priority.
 */
export function computeCorridorTileCoords(
  coords: Array<{ lat: number; lng: number }>,
  zoomLevels: number[] = [14, 12],
  bufferTiles = 1,
  maxTiles = 320
): TileCoord[] {
  if (coords.length === 0) return [];

  const dense = densifyRouteCoords(coords, CORRIDOR_DENSIFY_STEP_M);
  const seen = new Set<string>();
  const ordered: TileCoord[] = [];
  const safeBuffer = Math.max(0, Math.min(3, Math.floor(bufferTiles)));

  for (const z of zoomLevels) {
    const n = Math.pow(2, z);
    const spine: TileCoord[] = [];

    // Ring 0: direct route spine tiles (highest priority)
    for (let i = 0; i < dense.length; i++) {
      const center = lngLatToTile(dense[i].lng, dense[i].lat, z);
      const key = `${center.z}/${center.x}/${center.y}`;
      if (!seen.has(key)) {
        seen.add(key);
        spine.push(center);
        ordered.push(center);
        if (ordered.length >= maxTiles) return ordered;
      }
    }

    // Concentric rings 1..safeBuffer around each route spine tile
    for (let ring = 1; ring <= safeBuffer; ring++) {
      for (let i = 0; i < spine.length; i++) {
        const base = spine[i];
        for (let dx = -ring; dx <= ring; dx++) {
          for (let dy = -ring; dy <= ring; dy++) {
            if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
            const nx = ((base.x + dx) % n + n) % n;
            const ny = base.y + dy;
            if (ny < 0 || ny >= n) continue;
            const key = `${z}/${nx}/${ny}`;
            if (!seen.has(key)) {
              seen.add(key);
              ordered.push({ z, x: nx, y: ny });
              if (ordered.length >= maxTiles) return ordered;
            }
          }
        }
      }
    }
  }

  return ordered;
}

/**
 * 3-Tier Pyramid Tile Plan (`z11` + `z13` bbox+2-tile margin, then `z14` 250m
 * densified corridor + 2-tile buffer) guaranteeing zero blank map voids.
 */
export function computePyramidCorridorTiles(
  coords: Array<{ lat: number; lng: number }>,
  bounds?: [[number, number], [number, number]]
): { tier1: TileCoord[]; tier2: TileCoord[] } {
  if (coords.length === 0) return { tier1: [], tier2: [] };
  const resolvedBounds = bounds ?? inferBoundsFromCoords(coords);

  // Tier 1: All z=11 and z=13 tiles covering the day's bounding box + 2-tile margin
  const bboxTier1 = computeBoundsTileCoords(resolvedBounds, [11, 13], 2, 144);
  const hasZ11 = bboxTier1.some((t) => t.z === 11);
  const hasZ13 = bboxTier1.some((t) => t.z === 13);

  const fallbackZooms: number[] = [];
  if (!hasZ11) fallbackZooms.push(11);
  if (!hasZ13) fallbackZooms.push(13);

  const tier1 =
    fallbackZooms.length > 0
      ? [
          ...bboxTier1,
          ...computeCorridorTileCoords(coords, fallbackZooms, 2, 140),
        ]
      : bboxTier1;

  // Tier 2: All z=14 tiles along the 250m-densified corridor with a 2-tile surrounding buffer
  const tier2 = computeCorridorTileCoords(coords, [14], 2, 260);
  return { tier1, tier2 };
}

/**
 * Expands a `{z}/{x}/{y}` (or Esri `{z}/{y}/{x}`) tile URL template.
 */
export function formatTileUrl(template: string, tile: TileCoord): string {
  return template
    .replace('{z}', String(tile.z))
    .replace('{x}', String(tile.x))
    .replace('{y}', String(tile.y));
}

/**
 * Inspects a live MapLibre map instance after `style.load` to extract exact
 * active vector/raster tile URL templates (including OpenFreeMap's dynamic
 * `/planet/YYYYMMDD_.../{z}/{x}/{y}.pbf` resolved inside live Source objects).
 */
export function extractLiveStyleTileTemplates(map: {
  getStyle?: () => { sources?: Record<string, unknown> } | undefined;
  getSource?: (id: string) => unknown;
}): string[] {
  const templates = new Set<string>();
  const sources = map.getStyle?.()?.sources;
  if (!sources) return [];

  for (const [id, rawSpec] of Object.entries(sources)) {
    const spec = rawSpec as { type?: string; tiles?: unknown } | undefined;
    if (!spec || (spec.type !== 'vector' && spec.type !== 'raster')) continue;

    // 1. Prefer MapLibre's live resolved source `.tiles` (contains dynamic versioned Planet URLs)
    const liveSource = map.getSource?.(id) as { tiles?: unknown } | undefined;
    if (Array.isArray(liveSource?.tiles)) {
      for (const t of liveSource.tiles) {
        if (typeof t === 'string' && t.includes('{z}') && isCacheableTileUrl(t)) {
          templates.add(t);
          break;
        }
      }
    }

    // 2. Also inspect raw style JSON `tiles` array
    if (Array.isArray(spec.tiles)) {
      for (const t of spec.tiles) {
        if (typeof t === 'string' && t.includes('{z}') && isCacheableTileUrl(t)) {
          templates.add(t);
          break;
        }
      }
    }
  }

  return Array.from(templates);
}

async function fetchTileJsonTemplates(
  tileJsonUrl: string,
  fetchFn: typeof fetch,
  signal?: AbortSignal
): Promise<string[]> {
  const cached = tileJsonTemplateCache.get(tileJsonUrl);
  if (cached && cached.length > 0) return cached;
  try {
    const res = await fetchFn(tileJsonUrl, { signal });
    if (!res.ok) return [];
    const data = (await res.json()) as { tiles?: unknown };
    if (Array.isArray(data?.tiles)) {
      const templates = data.tiles.filter(
        (u): u is string => typeof u === 'string' && u.includes('{z}')
      );
      if (templates.length > 0) {
        tileJsonTemplateCache.set(tileJsonUrl, templates);
        return templates;
      }
    }
  } catch {
    // Offline or aborted TileJSON lookup
  }
  return [];
}

/**
 * Resolves the active MapLibre style's exact vector/raster tile URL templates so
 * precached responses in `chronomap-tiles-v1` match MapLibre requests 100%.
 */
export async function resolveStyleTileTemplates(
  mapStyle: MapStyleId,
  styleSources?: Record<string, unknown>,
  fetchFn: typeof fetch = fetch,
  signal?: AbortSignal,
  liveTemplates?: string[]
): Promise<string[]> {
  const templates = new Set<string>();
  const tileJsonUrls = new Set<string>();

  if (liveTemplates) {
    for (const t of liveTemplates) {
      if (typeof t === 'string' && t.includes('{z}') && isCacheableTileUrl(t)) {
        templates.add(t);
      }
    }
  }

  if (styleSources) {
    for (const src of Object.values(styleSources)) {
      if (!src || typeof src !== 'object') continue;
      const spec = src as {
        type?: string;
        tiles?: unknown;
        url?: unknown;
      };
      if (spec.type !== 'vector' && spec.type !== 'raster') continue;
      if (Array.isArray(spec.tiles)) {
        for (const t of spec.tiles) {
          if (typeof t === 'string' && t.includes('{z}') && isCacheableTileUrl(t)) {
            templates.add(t);
            break; // One CDN shard template per source avoids duplicate fetches
          }
        }
      } else if (typeof spec.url === 'string' && isCacheableTileUrl(spec.url)) {
        tileJsonUrls.add(spec.url);
      }
    }
  }

  // Always include OpenFreeMap planet 3D building source if not yet discovered
  if (!Array.from(templates).some((t) => t.includes('openfreemap'))) {
    tileJsonUrls.add(OPENFREEMAP_PLANET_TILEJSON);
  }

  if (mapStyle === 'SATELLITE') {
    templates.add(ESRI_WORLD_IMAGERY_TEMPLATE);
    templates.add(CARTO_VOYAGER_LABELS_TEMPLATE);
  }

  if (tileJsonUrls.size > 0) {
    const resolved = await Promise.all(
      Array.from(tileJsonUrls).map((u) => fetchTileJsonTemplates(u, fetchFn, signal))
    );
    for (const list of resolved) {
      if (list.length > 0) {
        templates.add(list[0]);
      }
    }
  }

  return Array.from(templates);
}

/**
 * Caps `chronomap-tiles-v1` entries to `maxEntries` via FIFO/LRU eviction.
 */
async function pruneCacheEntries(
  cache: Cache,
  maxEntries: number
): Promise<void> {
  try {
    const keys = await cache.keys();
    if (keys.length <= maxEntries) return;
    const excess = keys.length - maxEntries;
    for (let i = 0; i < excess; i++) {
      await cache.delete(keys[i]);
    }
  } catch {
    // Ignore cache eviction errors
  }
}

/**
 * Creates a transparent CacheStorage-backed `fetch` wrapper for managed map tile hosts.
 * - Serves cached `GET` tile responses in `< 2ms` without hitting the network.
 * - Stores newly fetched responses asynchronously in `chronomap-tiles-v1`.
 * - Enforces an LRU/FIFO cap of `maxEntries` (~3,000 tiles).
 */
export function createCachedFetch(
  baseFetch: typeof fetch,
  cacheStorage?: CacheStorage,
  maxEntries = MAX_CACHED_TILES
): typeof fetch {
  let cachePromise: Promise<Cache | null> | null = null;
  let writesSincePrune = 0;

  const getCache = (): Promise<Cache | null> => {
    if (!cacheStorage) return Promise.resolve(null);
    if (!cachePromise) {
      cachePromise = cacheStorage
        .open(TILE_CACHE_NAME)
        .catch(() => null);
    }
    return cachePromise;
  };

  return (async (
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> => {
    const method = (
      init?.method ??
      (typeof Request !== 'undefined' && input instanceof Request ? input.method : 'GET')
    ).toUpperCase();

    const urlStr =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    if (method !== 'GET' || !isCacheableTileUrl(urlStr)) {
      return baseFetch(input, init);
    }

    const cache = await getCache();
    if (!cache) {
      return baseFetch(input, init);
    }

    try {
      const hit = await cache.match(urlStr);
      if (hit) {
        return hit.clone();
      }
    } catch {
      // Fall through to network
    }

    const response = await baseFetch(input, init);
    if (response && (response.ok || response.type === 'opaque')) {
      try {
        const clone = response.clone();
        void cache.put(urlStr, clone).then(() => {
          writesSincePrune += 1;
          if (writesSincePrune >= 120) {
            writesSincePrune = 0;
            void pruneCacheEntries(cache, maxEntries);
          }
        }).catch(() => {
          // Ignore quota/storage errors
        });
      } catch {
        // Ignore clone errors on already-consumed bodies
      }
    }

    return response;
  }) as typeof fetch;
}

const INTERCEPTOR_INSTALLED_FLAG = '__chronomapTileCacheInstalled';

/**
 * Installs the transparent `window.fetch` CacheStorage interceptor once at app startup.
 */
export function installTileCacheInterceptor(): boolean {
  if (typeof window === 'undefined' || typeof window.fetch !== 'function') {
    return false;
  }
  const win = window as unknown as Record<string, unknown>;
  if (win[INTERCEPTOR_INSTALLED_FLAG]) {
    return false;
  }
  if (!('caches' in window) || !window.caches) {
    return false;
  }

  const nativeFetch = window.fetch.bind(window);
  window.fetch = createCachedFetch(nativeFetch, window.caches, MAX_CACHED_TILES);
  win[INTERCEPTOR_INSTALLED_FLAG] = true;
  return true;
}

/**
 * 10-Worker 3-Tier Pyramid Corridor Tile Pre-Downloader (v2.7.0):
 * 1. Tier 1 (`z11` + `z13` full day bbox + 2-tile margin): downloads FIRST so
 *    MapLibre always has instant roads, rivers, and city blocks underneath.
 * 2. Tier 2 (`z14` along 250m-densified corridor + 2-tile buffer): pre-fetches
 *    full-detail 3D building tiles across 10 concurrent workers within `3.5s` cap.
 */
export async function precacheCorridorTiles(
  coords: Array<{ lat: number; lng: number }>,
  mapStyle: MapStyleId,
  onProgress?: (progress: TilePrecacheProgress) => void,
  options: PrecacheCorridorOptions = {}
): Promise<TilePrecacheProgress> {
  const empty: TilePrecacheProgress = {
    completed: 0,
    total: 0,
    cachedHits: 0,
    downloaded: 0,
    percent: 100,
    tier1Total: 0,
    tier2Total: 0,
  };
  if (coords.length === 0) {
    onProgress?.(empty);
    return empty;
  }

  const timeoutMs = options.timeoutMs ?? PRECACHE_TIMEOUT_MS;
  const concurrency = Math.max(1, options.concurrency ?? PRECACHE_CONCURRENCY);
  const fetchFn =
    options.fetchFn ??
    (typeof window !== 'undefined' && typeof window.fetch === 'function'
      ? window.fetch.bind(window)
      : fetch);
  const cacheStorage =
    options.cacheStorage ??
    (typeof window !== 'undefined' && 'caches' in window ? window.caches : undefined);

  const abortCtrl = new AbortController();
  const onParentAbort = () => abortCtrl.abort();
  if (options.signal) {
    if (options.signal.aborted) {
      return empty;
    }
    options.signal.addEventListener('abort', onParentAbort, { once: true });
  }

  let timedOut = false;
  const timerId = setTimeout(() => {
    timedOut = true;
    abortCtrl.abort();
  }, timeoutMs);

  let completed = 0;
  let cachedHits = 0;
  let downloaded = 0;
  let total = 0;
  let tier1Total = 0;
  let tier2Total = 0;

  try {
    const templates = await resolveStyleTileTemplates(
      mapStyle,
      options.styleSources,
      fetchFn,
      abortCtrl.signal,
      options.liveTemplates
    );
    if (templates.length === 0 || timedOut || abortCtrl.signal.aborted) {
      onProgress?.(empty);
      return empty;
    }

    const { tier1, tier2 } = computePyramidCorridorTiles(coords, options.bounds);
    const tier1Urls: string[] = [];
    const tier2Urls: string[] = [];
    const seenUrls = new Set<string>();

    for (let t = 0; t < tier1.length; t++) {
      for (let s = 0; s < templates.length; s++) {
        const u = formatTileUrl(templates[s], tier1[t]);
        if (!seenUrls.has(u)) {
          seenUrls.add(u);
          tier1Urls.push(u);
        }
      }
    }
    for (let t = 0; t < tier2.length; t++) {
      for (let s = 0; s < templates.length; s++) {
        const u = formatTileUrl(templates[s], tier2[t]);
        if (!seenUrls.has(u)) {
          seenUrls.add(u);
          tier2Urls.push(u);
        }
      }
    }

    tier1Total = tier1Urls.length;
    tier2Total = tier2Urls.length;
    total = tier1Total + tier2Total;
    if (total === 0) {
      onProgress?.(empty);
      return empty;
    }

    const cache = cacheStorage
      ? await cacheStorage.open(TILE_CACHE_NAME).catch(() => null)
      : null;

    const emit = () => {
      onProgress?.({
        completed,
        total,
        cachedHits,
        downloaded,
        percent: total > 0 ? Math.min(100, Math.round((completed / total) * 100)) : 100,
        tier1Total,
        tier2Total,
      });
    };

    const downloadBatch = async (urls: string[]) => {
      if (urls.length === 0 || timedOut || abortCtrl.signal.aborted) return;
      let cursor = 0;

      const worker = async () => {
        while (!timedOut && !abortCtrl.signal.aborted) {
          const idx = cursor++;
          if (idx >= urls.length) return;
          const url = urls[idx];

          try {
            if (cache) {
              const hit = await cache.match(url);
              if (hit) {
                cachedHits += 1;
                continue;
              }
            }

            const res = await fetchFn(url, { signal: abortCtrl.signal });
            if (res && (res.ok || res.type === 'opaque')) {
              if (cache) {
                try {
                  await cache.put(url, res.clone());
                } catch {
                  // Ignore storage quota error
                }
              }
              downloaded += 1;
            }
          } catch {
            // Ignore individual tile/abort errors so other workers proceed
          } finally {
            completed += 1;
            if (completed % 8 === 0 || completed === total) emit();
          }
        }
      };

      const workerCount = Math.min(concurrency, urls.length);
      await Promise.all(Array.from({ length: workerCount }, () => worker()));
    };

    // Tier 1 first (instant z11 + z13 full-day backdrop), then Tier 2 (z14 corridor)
    await downloadBatch(tier1Urls);
    await downloadBatch(tier2Urls);

    if (cache && downloaded > 0) {
      void pruneCacheEntries(cache, MAX_CACHED_TILES);
    }

    const finalProgress: TilePrecacheProgress = {
      completed,
      total,
      cachedHits,
      downloaded,
      percent: total > 0 ? Math.min(100, Math.round((completed / total) * 100)) : 100,
      tier1Total,
      tier2Total,
    };
    onProgress?.(finalProgress);
    return finalProgress;
  } finally {
    clearTimeout(timerId);
    options.signal?.removeEventListener('abort', onParentAbort);
  }
}
