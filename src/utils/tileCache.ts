import type { MapStyleId } from '../types/timeline';
import { clamp, haversineMeters } from './geo';

export const TILE_CACHE_NAME = 'chronomap-tiles-v1';
export const MAX_CACHED_TILES = 2500;
export const PRECACHE_CONCURRENCY = 8;
export const PRECACHE_TIMEOUT_MS = 3000;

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
}

export interface PrecacheCorridorOptions {
  styleSources?: Record<string, unknown>;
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
 * Computes all unique Slippy Map `(z, x, y)` tile coordinates covering a route
 * corridor with a `bufferTiles` surrounding halo (default `1-tile` = 3×3 block
 * around every traversed tile) at `z = 14` (full-detail 3D buildings) and
 * `z = 12` (regional overview). Interpolates gaps > 300m so fast transit legs
 * never miss intermediate tiles.
 */
export function computeCorridorTileCoords(
  coords: Array<{ lat: number; lng: number }>,
  zoomLevels: number[] = [14, 12],
  bufferTiles = 1,
  maxTiles = 220
): TileCoord[] {
  if (coords.length === 0) return [];

  // Densify sparse GPS hops (> 300m) so fast bus/train legs cover every tile
  const dense: Array<{ lat: number; lng: number }> = [coords[0]];
  for (let i = 1; i < coords.length; i++) {
    const prev = coords[i - 1];
    const curr = coords[i];
    const distM = haversineMeters(prev.lat, prev.lng, curr.lat, curr.lng);
    if (distM > 320 && distM < 800_000) {
      const steps = Math.min(40, Math.ceil(distM / 320));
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

  const seen = new Set<string>();
  const ordered: TileCoord[] = [];
  const safeBuffer = Math.max(0, Math.min(2, Math.floor(bufferTiles)));

  for (const z of zoomLevels) {
    const n = Math.pow(2, z);
    // Pass 1: direct route spine tiles (highest priority for instant playback)
    for (let i = 0; i < dense.length; i++) {
      const center = lngLatToTile(dense[i].lng, dense[i].lat, z);
      const key = `${center.z}/${center.x}/${center.y}`;
      if (!seen.has(key)) {
        seen.add(key);
        ordered.push(center);
        if (ordered.length >= maxTiles) return ordered;
      }
    }

    // Pass 2: 1-tile surrounding buffer around each route tile
    if (safeBuffer > 0) {
      const spineSnapshot = ordered.filter((t) => t.z === z);
      for (let i = 0; i < spineSnapshot.length; i++) {
        const base = spineSnapshot[i];
        for (let dx = -safeBuffer; dx <= safeBuffer; dx++) {
          for (let dy = -safeBuffer; dy <= safeBuffer; dy++) {
            if (dx === 0 && dy === 0) continue;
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
 * Expands a `{z}/{x}/{y}` (or Esri `{z}/{y}/{x}`) tile URL template.
 */
export function formatTileUrl(template: string, tile: TileCoord): string {
  return template
    .replace('{z}', String(tile.z))
    .replace('{x}', String(tile.x))
    .replace('{y}', String(tile.y));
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
 * precached responses in `chronomap-tiles-v1` match MapLibre requests byte-for-byte.
 */
export async function resolveStyleTileTemplates(
  mapStyle: MapStyleId,
  styleSources?: Record<string, unknown>,
  fetchFn: typeof fetch = fetch,
  signal?: AbortSignal
): Promise<string[]> {
  const templates = new Set<string>();
  const tileJsonUrls = new Set<string>();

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
  if (templates.size === 0 || !Array.from(templates).some((t) => t.includes('openfreemap'))) {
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
 * - Enforces an LRU/FIFO cap of `maxEntries` (~2,500 tiles).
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
 * 8-Worker Concurrent Corridor Tile Pre-Downloader:
 * Computes Slippy Map tiles covering the staged route (with 1-tile buffer at
 * `z = 14` and `z = 12`), checks `chronomap-tiles-v1` to skip already-cached
 * tiles, and pre-downloads missing tiles across 8 workers with a hard `3.0s` cap.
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

  try {
    const templates = await resolveStyleTileTemplates(
      mapStyle,
      options.styleSources,
      fetchFn,
      abortCtrl.signal
    );
    if (templates.length === 0 || timedOut || abortCtrl.signal.aborted) {
      onProgress?.(empty);
      return empty;
    }

    const tileCoords = computeCorridorTileCoords(coords, [14, 12], 1, 180);
    const urls: string[] = [];
    for (let t = 0; t < tileCoords.length; t++) {
      for (let s = 0; s < templates.length; s++) {
        urls.push(formatTileUrl(templates[s], tileCoords[t]));
      }
    }

    total = urls.length;
    if (total === 0) {
      onProgress?.(empty);
      return empty;
    }

    const cache = cacheStorage
      ? await cacheStorage.open(TILE_CACHE_NAME).catch(() => null)
      : null;

    let cursor = 0;
    const emit = () => {
      onProgress?.({
        completed,
        total,
        cachedHits,
        downloaded,
        percent: total > 0 ? Math.min(100, Math.round((completed / total) * 100)) : 100,
      });
    };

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
          if (completed % 6 === 0 || completed === total) emit();
        }
      }
    };

    const workerCount = Math.min(concurrency, urls.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    if (cache && downloaded > 0) {
      void pruneCacheEntries(cache, MAX_CACHED_TILES);
    }

    const finalProgress: TilePrecacheProgress = {
      completed,
      total,
      cachedHits,
      downloaded,
      percent: total > 0 ? Math.min(100, Math.round((completed / total) * 100)) : 100,
    };
    onProgress?.(finalProgress);
    return finalProgress;
  } finally {
    clearTimeout(timerId);
    options.signal?.removeEventListener('abort', onParentAbort);
  }
}
