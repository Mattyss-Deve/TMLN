import maplibregl from 'maplibre-gl';
import type { MapStyleId } from '../types/timeline';
import { clamp, computeBearing, haversineMeters } from './geo';

export const CHRONOMAP_PROTOCOL = 'chronomap';
export const CHRONOMAP_PROTOCOL_PREFIX = `${CHRONOMAP_PROTOCOL}://`;
export const TILE_CACHE_NAME = 'chronomap-tiles-v2';
export const MAX_CACHED_TILES = 4000;
export const PRECACHE_CONCURRENCY = 12;
export const PRECACHE_TIMEOUT_MS = 4000;
export const CORRIDOR_DENSIFY_STEP_M = 200;
export const UTURN_ANGLE_THRESHOLD_DEG = 100;
export const UTURN_BUFFER_TILES = 3;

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
  uTurnCount?: number;
}

export interface PrecacheCorridorOptions {
  bounds?: [[number, number], [number, number]];
  styleSources?: Record<string, unknown>;
  liveTemplates?: string[];
  keyframeViewpoints?: Array<{ lat: number; lng: number; zoom?: number }>;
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
 * Strips the `chronomap://` protocol prefix if present, returning the underlying URL.
 */
export function stripChronomapProtocol(urlStr: string): string {
  if (urlStr.startsWith(CHRONOMAP_PROTOCOL_PREFIX)) {
    return urlStr.slice(CHRONOMAP_PROTOCOL_PREFIX.length);
  }
  return urlStr;
}

/**
 * Adds the `chronomap://` protocol prefix to an `https://` tile URL once (idempotent).
 */
export function toChronomapProtocolUrl(urlStr: string): string {
  if (!urlStr) return urlStr;
  if (urlStr.startsWith(CHRONOMAP_PROTOCOL_PREFIX)) return urlStr;
  if (urlStr.startsWith('https://') || urlStr.startsWith('http://')) {
    return `${CHRONOMAP_PROTOCOL_PREFIX}${urlStr}`;
  }
  return urlStr;
}

/**
 * Returns true if the URL belongs to OpenFreeMap, Carto, or Esri tile hosts
 * managed by ChronoMap's offline CacheStorage layer.
 */
export function isCacheableTileUrl(urlStr: string): boolean {
  const clean = stripChronomapProtocol(urlStr);
  if (!clean || (!clean.startsWith('http://') && !clean.startsWith('https://'))) {
    return false;
  }
  try {
    const parsed = new URL(clean);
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
 * 200m Corridor Densification:
 * Subdivides straight hops so NO two consecutive points along a ground/regional
 * segment are further than `maxStepMeters` (default `200m`) apart, ensuring fast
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
      const steps = Math.min(280, Math.ceil(distM / safeStep));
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
 * Detects sharp heading reversals (`|deltaBearing| > 100°`) along a route so
 * the pre-downloader expands turnaround anchors to a full 3-tile (~4 km) 360° halo.
 */
export function detectUTurnAnchors(
  coords: Array<{ lat: number; lng: number }>,
  angleThresholdDeg = UTURN_ANGLE_THRESHOLD_DEG
): Array<{ lat: number; lng: number }> {
  if (coords.length < 3) return [];

  // Filter out micro-jitter (< 35m) before computing segment bearings
  const filtered: Array<{ lat: number; lng: number }> = [coords[0]];
  for (let i = 1; i < coords.length; i++) {
    const prev = filtered[filtered.length - 1];
    const curr = coords[i];
    if (haversineMeters(prev.lat, prev.lng, curr.lat, curr.lng) >= 35) {
      filtered.push(curr);
    }
  }
  if (filtered.length < 3) return [];

  const anchors: Array<{ lat: number; lng: number }> = [];
  let prevBearing = computeBearing(
    filtered[0].lat,
    filtered[0].lng,
    filtered[1].lat,
    filtered[1].lng
  );

  for (let i = 1; i < filtered.length - 1; i++) {
    const nextBearing = computeBearing(
      filtered[i].lat,
      filtered[i].lng,
      filtered[i + 1].lat,
      filtered[i + 1].lng
    );
    const diff = Math.abs(((nextBearing - prevBearing + 540) % 360) - 180);
    if (diff > angleThresholdDeg) {
      // Deduplicate anchors within 300m of an existing turnaround
      const last = anchors[anchors.length - 1];
      if (
        !last ||
        haversineMeters(last.lat, last.lng, filtered[i].lat, filtered[i].lng) > 300
      ) {
        anchors.push(filtered[i]);
      }
    }
    prevBearing = nextBearing;
  }

  return anchors;
}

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
 * `marginTiles` surrounding tiles on every side (`z = 11, 12, 13` backdrop).
 */
export function computeBoundsTileCoords(
  bounds: [[number, number], [number, number]],
  zoomLevels: number[] = [11, 12, 13],
  marginTiles = 2,
  maxTilesPerZoom = 144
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
 * `200m`-densified route corridor with concentric `bufferTiles` rings
 * (spine -> ring 1 -> ring 2 -> ...).
 */
export function computeCorridorTileCoords(
  coords: Array<{ lat: number; lng: number }>,
  zoomLevels: number[] = [14, 12],
  bufferTiles = 1,
  maxTiles = 360
): TileCoord[] {
  if (coords.length === 0) return [];

  const dense = densifyRouteCoords(coords, CORRIDOR_DENSIFY_STEP_M);
  const seen = new Set<string>();
  const ordered: TileCoord[] = [];
  const safeBuffer = Math.max(0, Math.min(4, Math.floor(bufferTiles)));

  for (const z of zoomLevels) {
    const n = Math.pow(2, z);
    const spine: TileCoord[] = [];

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
 * 360° U-Turn & 4-Zoom Pyramid Tile Plan (v2.8.0):
 * - Tier 1: `z = 11, 12, 13` covering the full day bounding box + 2-tile margin.
 * - Tier 2: `z = 14` along the `200m`-densified corridor (+ 2-tile buffer) PLUS
 *   a **3-tile (`~4 km`) 360° buffer** around every sharp `> 100°` reversal anchor.
 */
export function computePyramidCorridorTiles(
  coords: Array<{ lat: number; lng: number }>,
  bounds?: [[number, number], [number, number]]
): { tier1: TileCoord[]; tier2: TileCoord[]; uTurnAnchors: Array<{ lat: number; lng: number }> } {
  if (coords.length === 0) return { tier1: [], tier2: [], uTurnAnchors: [] };
  const resolvedBounds = bounds ?? inferBoundsFromCoords(coords);

  // Tier 1: z = 11, 12, 13 across full day bounding box + 2-tile margin
  const bboxTier1 = computeBoundsTileCoords(resolvedBounds, [11, 12, 13], 2, 144);
  const fallbackZooms: number[] = [];
  for (const z of [11, 12, 13]) {
    if (!bboxTier1.some((t) => t.z === z)) fallbackZooms.push(z);
  }
  const tier1 =
    fallbackZooms.length > 0
      ? [
          ...bboxTier1,
          ...computeCorridorTileCoords(coords, fallbackZooms, 2, 160),
        ]
      : bboxTier1;

  // Tier 2: z = 14 along 200m-densified corridor + 2-tile halo + 3-tile 360° U-turn rings
  const uTurnAnchors = detectUTurnAnchors(coords, UTURN_ANGLE_THRESHOLD_DEG);
  const baseZ14 = computeCorridorTileCoords(coords, [14], 2, 280);
  const seenZ14 = new Set(baseZ14.map((t) => `${t.z}/${t.x}/${t.y}`));
  const tier2: TileCoord[] = [...baseZ14];

  if (uTurnAnchors.length > 0) {
    const z = 14;
    const n = Math.pow(2, z);
    const MAX_TIER2_WITH_UTURNS = 380;
    for (let a = 0; a < uTurnAnchors.length; a++) {
      const center = lngLatToTile(uTurnAnchors[a].lng, uTurnAnchors[a].lat, z);
      for (let ring = 0; ring <= UTURN_BUFFER_TILES; ring++) {
        for (let dx = -ring; dx <= ring; dx++) {
          for (let dy = -ring; dy <= ring; dy++) {
            if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
            const nx = ((center.x + dx) % n + n) % n;
            const ny = center.y + dy;
            if (ny < 0 || ny >= n) continue;
            const key = `${z}/${nx}/${ny}`;
            if (!seenZ14.has(key)) {
              seenZ14.add(key);
              tier2.push({ z, x: nx, y: ny });
              if (tier2.length >= MAX_TIER2_WITH_UTURNS) {
                return { tier1, tier2, uTurnAnchors };
              }
            }
          }
        }
      }
    }
  }

  return { tier1, tier2, uTurnAnchors };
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
 * active vector/raster tile URL templates (stripped of `chronomap://` prefix so
 * pre-downloader keys match `chronomap-tiles-v2` 100%).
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

    const liveSource = map.getSource?.(id) as { tiles?: unknown } | undefined;
    if (Array.isArray(liveSource?.tiles)) {
      for (const raw of liveSource.tiles) {
        if (typeof raw !== 'string') continue;
        const clean = stripChronomapProtocol(raw);
        if (clean.includes('{z}') && isCacheableTileUrl(clean)) {
          templates.add(clean);
          break;
        }
      }
    }

    if (Array.isArray(spec.tiles)) {
      for (const raw of spec.tiles) {
        if (typeof raw !== 'string') continue;
        const clean = stripChronomapProtocol(raw);
        if (clean.includes('{z}') && isCacheableTileUrl(clean)) {
          templates.add(clean);
          break;
        }
      }
    }
  }

  return Array.from(templates);
}

/**
 * Rewrites every vector and raster source's `tiles` URLs in a loaded MapLibre
 * style from `https://` to `chronomap://https://` (never touching `glyphs` or
 * `sprite`) so 100% of map and 3D building tiles flow through MapLibre's native
 * `addProtocol('chronomap', ...)` zero-latency cache.
 */
export function rewriteStyleSourcesToChronomapProtocol(map: {
  getStyle?: () => { sources?: Record<string, unknown> } | undefined;
  getSource?: (id: string) => unknown;
}): number {
  const sources = map.getStyle?.()?.sources;
  if (!sources) return 0;

  let rewrittenCount = 0;
  for (const [id, rawSpec] of Object.entries(sources)) {
    const spec = rawSpec as { type?: string; tiles?: unknown } | undefined;
    if (!spec || (spec.type !== 'vector' && spec.type !== 'raster')) continue;

    const liveSource = map.getSource?.(id) as
      | { tiles?: unknown; setTiles?: (tiles: string[]) => void }
      | undefined;
    const rawTiles = Array.isArray(liveSource?.tiles)
      ? liveSource.tiles
      : Array.isArray(spec.tiles)
        ? spec.tiles
        : null;

    if (!rawTiles || rawTiles.length === 0 || typeof liveSource?.setTiles !== 'function') {
      continue;
    }

    let needsUpdate = false;
    const nextTiles: string[] = [];
    for (const entry of rawTiles) {
      if (typeof entry !== 'string') continue;
      if (
        !entry.startsWith(CHRONOMAP_PROTOCOL_PREFIX) &&
        isCacheableTileUrl(entry)
      ) {
        nextTiles.push(toChronomapProtocolUrl(entry));
        needsUpdate = true;
      } else {
        nextTiles.push(entry);
      }
    }

    if (needsUpdate && nextTiles.length > 0) {
      try {
        liveSource.setTiles(nextTiles);
        rewrittenCount += 1;
      } catch {
        // Ignore transient source update errors during style swap
      }
    }
  }

  return rewrittenCount;
}

async function fetchTileJsonTemplates(
  tileJsonUrl: string,
  fetchFn: typeof fetch,
  signal?: AbortSignal
): Promise<string[]> {
  const cleanUrl = stripChronomapProtocol(tileJsonUrl);
  const cached = tileJsonTemplateCache.get(cleanUrl);
  if (cached && cached.length > 0) return cached;
  try {
    const res = await fetchFn(cleanUrl, { signal });
    if (!res.ok) return [];
    const data = (await res.json()) as { tiles?: unknown };
    if (Array.isArray(data?.tiles)) {
      const templates = data.tiles
        .filter((u): u is string => typeof u === 'string' && u.includes('{z}'))
        .map(stripChronomapProtocol);
      if (templates.length > 0) {
        tileJsonTemplateCache.set(cleanUrl, templates);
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
 * precached responses in `chronomap-tiles-v2` match `addProtocol` lookups 100%.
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
    for (const raw of liveTemplates) {
      const clean = stripChronomapProtocol(raw);
      if (clean.includes('{z}') && isCacheableTileUrl(clean)) {
        templates.add(clean);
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
        for (const raw of spec.tiles) {
          if (typeof raw !== 'string') continue;
          const clean = stripChronomapProtocol(raw);
          if (clean.includes('{z}') && isCacheableTileUrl(clean)) {
            templates.add(clean);
            break;
          }
        }
      } else if (typeof spec.url === 'string' && isCacheableTileUrl(spec.url)) {
        tileJsonUrls.add(stripChronomapProtocol(spec.url));
      }
    }
  }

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
 * Caps `chronomap-tiles-v2` entries to `maxEntries` via FIFO/LRU eviction.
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

export interface ChronomapProtocolResult {
  data: ArrayBuffer | null;
  cacheControl?: string | null;
  expires?: string | null;
}

/**
 * Creates MapLibre's native `addProtocol('chronomap', ...)` handler:
 * - Strips the `'chronomap://'` prefix to recover the real `https://` tile URL.
 * - Checks `caches.open('chronomap-tiles-v2')` first and returns `{ data: arrayBuffer }`
 *   in `< 1 ms` with zero network traffic when cached.
 * - On miss, fetches with `abortController.signal`, stores a background clone in
 *   `chronomap-tiles-v2` (capped at `maxEntries`), and returns `{ data: arrayBuffer }`.
 */
export function createChronomapProtocolHandler(
  baseFetch: typeof fetch = fetch,
  cacheStorage?: CacheStorage,
  maxEntries = MAX_CACHED_TILES
): (
  params: { url: string },
  abortController: AbortController
) => Promise<ChronomapProtocolResult> {
  let cachePromise: Promise<Cache | null> | null = null;
  let writesSincePrune = 0;

  const getCache = (): Promise<Cache | null> => {
    if (!cacheStorage) return Promise.resolve(null);
    if (!cachePromise) {
      cachePromise = cacheStorage.open(TILE_CACHE_NAME).catch(() => null);
    }
    return cachePromise;
  };

  return async (
    params: { url: string },
    abortController: AbortController
  ): Promise<ChronomapProtocolResult> => {
    const realUrl = stripChronomapProtocol(params.url);
    const cache = await getCache();

    // 1. Sub-millisecond CacheStorage hit (zero network)
    if (cache) {
      try {
        const hit = await cache.match(realUrl);
        if (hit) {
          const data = await hit.arrayBuffer();
          return {
            data,
            cacheControl: hit.headers?.get?.('cache-control') ?? null,
            expires: hit.headers?.get?.('expires') ?? null,
          };
        }
      } catch {
        // Fall through to network
      }
    }

    // 2. Network fetch respecting MapLibre's AbortController
    const response = await baseFetch(realUrl, {
      signal: abortController?.signal,
    });

    if (response.status === 204) {
      return { data: null };
    }
    if (!response.ok) {
      throw new Error(
        `Tile fetch error ${response.status}: ${response.statusText || 'Failed'}`
      );
    }

    if (cache) {
      try {
        const clone = response.clone();
        void cache
          .put(realUrl, clone)
          .then(() => {
            writesSincePrune += 1;
            if (writesSincePrune >= 160) {
              writesSincePrune = 0;
              void pruneCacheEntries(cache, maxEntries);
            }
          })
          .catch(() => {
            // Ignore quota/storage errors
          });
      } catch {
        // Ignore clone errors
      }
    }

    const data = await response.arrayBuffer();
    return {
      data,
      cacheControl: response.headers?.get?.('cache-control') ?? null,
      expires: response.headers?.get?.('expires') ?? null,
    };
  };
}

let protocolRegistered = false;

/**
 * Registers MapLibre's native `chronomap://` protocol handler once at startup.
 */
export function registerChronomapTileProtocol(): boolean {
  if (protocolRegistered) return false;
  if (typeof maplibregl?.addProtocol !== 'function') return false;

  const nativeFetch =
    typeof window !== 'undefined' && typeof window.fetch === 'function'
      ? window.fetch.bind(window)
      : fetch;
  const cacheStorage =
    typeof window !== 'undefined' && 'caches' in window ? window.caches : undefined;

  const handler = createChronomapProtocolHandler(
    nativeFetch,
    cacheStorage,
    MAX_CACHED_TILES
  );
  maplibregl.addProtocol(CHRONOMAP_PROTOCOL, handler);
  protocolRegistered = true;
  return true;
}

/**
 * 12-Worker 360° U-Turn & Multi-Zoom Corridor Tile Pre-Downloader (v2.8.0):
 * - Tier 1: `z = 11, 12, 13` covering the full day bounding box + 2-tile margin.
 * - Tier 2: `z = 14` along the `200m`-densified corridor (+ 2-tile halo) plus
 *   3-tile (~4 km) 360° buffers around every `> 100°` reversal anchor.
 * Runs across 12 concurrent workers with a hard `4.0s` timeout cap.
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
    uTurnCount: 0,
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
  let uTurnCount = 0;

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

    const { tier1, tier2, uTurnAnchors } = computePyramidCorridorTiles(
      coords,
      options.bounds
    );
    uTurnCount = uTurnAnchors.length;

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

    // Feed DJI Director Camera Keyframe (lng, lat, zoom) viewpoints into CacheStorage pre-staging
    if (options.keyframeViewpoints && options.keyframeViewpoints.length > 0) {
      for (let k = 0; k < options.keyframeViewpoints.length; k++) {
        const vp = options.keyframeViewpoints[k];
        if (!Number.isFinite(vp.lat) || !Number.isFinite(vp.lng)) continue;
        const vpZoom = clamp(Math.round(vp.zoom ?? 14), 11, 14);
        const n = Math.pow(2, vpZoom);
        const centerTile = lngLatToTile(vp.lng, vp.lat, vpZoom);
        for (let dx = -1; dx <= 1; dx++) {
          for (let dy = -1; dy <= 1; dy++) {
            const nx = ((centerTile.x + dx) % n + n) % n;
            const ny = centerTile.y + dy;
            if (ny < 0 || ny >= n) continue;
            const tile: TileCoord = { z: vpZoom, x: nx, y: ny };
            for (let s = 0; s < templates.length; s++) {
              const u = formatTileUrl(templates[s], tile);
              if (!seenUrls.has(u)) {
                seenUrls.add(u);
                tier2Urls.push(u);
              }
            }
          }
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
        uTurnCount,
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
            if (completed % 10 === 0 || completed === total) emit();
          }
        }
      };

      const workerCount = Math.min(concurrency, urls.length);
      await Promise.all(Array.from({ length: workerCount }, () => worker()));
    };

    // Tier 1 first (z11/z12/z13 full-day backdrop), then Tier 2 (z14 corridor + 360° U-turn halos)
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
      uTurnCount,
    };
    onProgress?.(finalProgress);
    return finalProgress;
  } finally {
    clearTimeout(timerId);
    options.signal?.removeEventListener('abort', onParentAbort);
  }
}
