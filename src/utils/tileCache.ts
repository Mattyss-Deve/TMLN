import { addProtocol, type AddProtocolAction } from 'maplibre-gl';
import type { MapStyleId } from '../types/timeline';
import { clamp, computeBearing, haversineMeters } from './geo';

export const CHRONOMAP_PROTOCOL = 'chronomap';
export const CHRONOMAP_PROTOCOL_PREFIX = `${CHRONOMAP_PROTOCOL}://`;
export const TILE_CACHE_NAME = 'chronomap-tiles-v2';
export const MAX_CACHED_TILES = 6000;
export const MAX_RAM_TILE_ENTRIES = 2400;
export const MAX_RAM_TILE_BYTES = 96 * 1024 * 1024; // 96 MB hard RAM budget
export const PROTOCOL_RETRY_BACKOFF_MS = 180;
export const OPENFREEMAP_VECTOR_MAXZOOM = 14;
export const PRECACHE_CONCURRENCY = 16;
export const PRECACHE_TIMEOUT_MS = 7500;
export const CORRIDOR_DENSIFY_STEP_M = 180;
export const BASE_PYRAMID_MARGIN_TILES = 3;
export const DESTINATION_ANCHOR_BUFFER_TILES = 3;
export const TOP_STOPS_ANCHOR_COUNT = 3;
export const UTURN_ANGLE_THRESHOLD_DEG = 100;
export const UTURN_BUFFER_TILES = 3;

/**
 * L1 In-Memory Immutable `Uint8Array` LRU Cache (`RAM_TILE_LRU`, v3.6.0):
 * Holds up to 2,400 immutable `.pbf`/raster tile byte copies in JS memory so
 * `addProtocol('chronomap', ...)` ALWAYS returns a fresh transferable
 * `ArrayBuffer` slice (`< 0.05 ms`), preventing MapLibre Web Worker
 * `postMessage` transfers from neutering cached buffers into `0`-byte blanks.
 */
export type RamTileCache = Map<string, Uint8Array>;
export const RAM_TILE_LRU: RamTileCache = new Map<string, Uint8Array>();

const ramCacheByteTotals = new WeakMap<RamTileCache, number>();

/**
 * Returns the exact byte footprint currently held inside a `RamTileCache`.
 */
export function getRamTileCacheBytes(
  cache: RamTileCache = RAM_TILE_LRU
): number {
  const tracked = ramCacheByteTotals.get(cache);
  if (tracked !== undefined) return tracked;
  let sum = 0;
  for (const val of cache.values()) {
    sum += val.byteLength;
  }
  ramCacheByteTotals.set(cache, sum);
  return sum;
}

export interface RamCacheTelemetry {
  hits: number;
  lookups: number;
  hitRatePct: number;
  size: number;
  capacity: number;
  totalBytes: number;
  maxBytes: number;
}

const ramCacheStats = {
  hits: 0,
  lookups: 0,
};

export function getRamCacheTelemetry(): RamCacheTelemetry {
  const hitRatePct =
    ramCacheStats.lookups > 0
      ? Math.round((ramCacheStats.hits / ramCacheStats.lookups) * 100)
      : RAM_TILE_LRU.size > 0
        ? 100
        : 0;
  return {
    hits: ramCacheStats.hits,
    lookups: ramCacheStats.lookups,
    hitRatePct,
    size: RAM_TILE_LRU.size,
    capacity: MAX_RAM_TILE_ENTRIES,
    totalBytes: getRamTileCacheBytes(RAM_TILE_LRU),
    maxBytes: MAX_RAM_TILE_BYTES,
  };
}

export function resetRamCacheTelemetry(): void {
  ramCacheStats.hits = 0;
  ramCacheStats.lookups = 0;
}

/**
 * Reads a tile buffer from the L1 RAM LRU cache, refreshing its recency and
 * returning a fresh transferable `ArrayBuffer` slice so MapLibre Worker
 * `postMessage` transfers NEVER neuter the cached `Uint8Array`.
 */
export function getRamTile(
  url: string,
  cache: RamTileCache = RAM_TILE_LRU
): ArrayBuffer | null {
  const existing = cache.get(url);
  if (!existing) return null;
  if (existing.byteLength <= 0) {
    cache.delete(url);
    return null;
  }
  cache.delete(url);
  cache.set(url, existing);
  if (existing.buffer instanceof ArrayBuffer) {
    return existing.buffer.slice(
      existing.byteOffset,
      existing.byteOffset + existing.byteLength
    );
  }
  const copy = new Uint8Array(existing.byteLength);
  copy.set(existing);
  return copy.buffer;
}

/**
 * Inserts/promotes a non-empty tile payload into the L1 RAM LRU cache as an
 * immutable `Uint8Array` copy, rejecting empty (`0`-byte) buffers and evicting
 * least-recently-used entries whenever EITHER `maxEntries` (`2,400`) OR
 * `maxBytes` (`96 MB`) is exceeded.
 */
export function setRamTile(
  url: string,
  buffer: ArrayBuffer | Uint8Array,
  maxEntries = MAX_RAM_TILE_ENTRIES,
  cache: RamTileCache = RAM_TILE_LRU,
  maxBytes = MAX_RAM_TILE_BYTES
): boolean {
  if (!url || !buffer || maxEntries <= 0 || maxBytes <= 0) return false;
  const view =
    buffer instanceof Uint8Array
      ? buffer
      : new Uint8Array(buffer);
  if (view.byteLength <= 0 || view.byteLength > maxBytes) return false;

  const immutableCopy = new Uint8Array(view.byteLength);
  immutableCopy.set(view);

  let totalBytes = getRamTileCacheBytes(cache);
  const previous = cache.get(url);
  if (previous) {
    totalBytes = Math.max(0, totalBytes - previous.byteLength);
    cache.delete(url);
  }

  cache.set(url, immutableCopy);
  totalBytes += immutableCopy.byteLength;

  while (cache.size > maxEntries || totalBytes > maxBytes) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    const evicted = cache.get(oldestKey);
    cache.delete(oldestKey);
    if (evicted) {
      totalBytes = Math.max(0, totalBytes - evicted.byteLength);
    }
  }
  ramCacheByteTotals.set(cache, totalBytes);
  return true;
}

/**
 * Clears the L1 RAM tile LRU cache (primarily for tests or memory pressure cleanup).
 */
export function clearRamTileLru(
  cache: RamTileCache = RAM_TILE_LRU
): void {
  cache.clear();
  ramCacheByteTotals.set(cache, 0);
}

/**
 * Computes an adaptive precache timeout up to `7.5s` for busy multi-trip days.
 */
export function computeAdaptivePrecacheTimeoutMs(
  totalTiles: number,
  maxTimeoutMs = PRECACHE_TIMEOUT_MS
): number {
  const safeMax = Math.max(1000, maxTimeoutMs);
  const scaled = Math.round(3200 + Math.max(0, totalTiles) * 8);
  return clamp(scaled, Math.min(3500, safeMax), safeMax);
}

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
  destinationTotal?: number;
  tier2Total?: number;
  uTurnCount?: number;
}

export interface StyleInspectableMap {
  getStyle?: () => { sources?: Record<string, unknown> } | undefined;
  getSource?: (id: string) => unknown;
  on?: (event: string, listener: (...args: unknown[]) => void) => unknown;
  off?: (event: string, listener: (...args: unknown[]) => void) => unknown;
}

export interface PrecacheVisitAnchor {
  lat: number;
  lng: number;
  dwellDurationMs?: number;
}

export interface PrecacheCorridorOptions {
  bounds?: [[number, number], [number, number]];
  visits?: PrecacheVisitAnchor[];
  styleSources?: Record<string, unknown>;
  liveTemplates?: string[];
  map?: StyleInspectableMap;
  keyframeViewpoints?: Array<{ lat: number; lng: number; zoom?: number }>;
  timeoutMs?: number;
  concurrency?: number;
  signal?: AbortSignal;
  fetchFn?: typeof fetch;
  cacheStorage?: CacheStorage;
  ramCache?: RamTileCache;
  maxRamEntries?: number;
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
 * `180m`-densified route corridor with a `bufferTiles` surrounding halo,
 * ordered strictly **chronologically from trip start to trip end** so every
 * tile along the beginning of the journey is cached before mid/end tiles.
 */
export function computeCorridorTileCoords(
  coords: Array<{ lat: number; lng: number }>,
  zoomLevels: number[] = [14, 12],
  bufferTiles = 2,
  maxTiles = 600
): TileCoord[] {
  if (coords.length === 0) return [];

  const dense = densifyRouteCoords(coords, CORRIDOR_DENSIFY_STEP_M);
  const seen = new Set<string>();
  const ordered: TileCoord[] = [];
  const safeBuffer = Math.max(0, Math.min(4, Math.floor(bufferTiles)));

  for (const z of zoomLevels) {
    const n = Math.pow(2, z);
    const expandedCenters = new Set<string>();

    for (let i = 0; i < dense.length; i++) {
      const base = lngLatToTile(dense[i].lng, dense[i].lat, z);
      const centerKey = `${base.x}/${base.y}`;
      if (expandedCenters.has(centerKey)) continue;
      expandedCenters.add(centerKey);

      for (let ring = 0; ring <= safeBuffer; ring++) {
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

function appendTileRadiusBlock(
  center: { lat: number; lng: number },
  z: number,
  radiusTiles: number,
  seen: Set<string>,
  out: TileCoord[],
  maxTotal: number
): void {
  const n = Math.pow(2, z);
  const base = lngLatToTile(center.lng, center.lat, z);
  const safeRadius = Math.max(0, Math.min(4, Math.floor(radiusTiles)));
  for (let ring = 0; ring <= safeRadius; ring++) {
    for (let dx = -ring; dx <= ring; dx++) {
      for (let dy = -ring; dy <= ring; dy++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
        const nx = ((base.x + dx) % n + n) % n;
        const ny = base.y + dy;
        if (ny < 0 || ny >= n) continue;
        const key = `${z}/${nx}/${ny}`;
        if (!seen.has(key)) {
          seen.add(key);
          out.push({ z, x: nx, y: ny });
          if (out.length >= maxTotal) return;
        }
      }
    }
  }
}

/**
 * Two-Stage Priority Pyramid + Destination Pinning Tile Plan (v3.5.0):
 * 1. Base Pyramid (`tier1`, `z = 11, 12, 13`): 100% of tiles covering the full
 *    day bounding box + `3-tile` wide rotation margin so MapLibre always has an
 *    instant parent tile to overzoom in `0 ms` during any 360° swing.
 * 2. Start & End Destination Anchors (`destinationTiles`, `z = 14`): Immediate
 *    `3-tile` radius 360° block (`7×7`) around Trip Start, Trip End Destination,
 *    and the top 3 longest stops BEFORE streaming mid-corridor tiles.
 * 3. Chronological Mid-Corridor (`corridorTiles`, `z = 14`): Densified every
 *    `180m` with a `2-tile` buffer plus `3-tile` 360° U-turn turnaround halos.
 */
export function computePyramidCorridorTiles(
  coords: Array<{ lat: number; lng: number }>,
  bounds?: [[number, number], [number, number]],
  visits?: PrecacheVisitAnchor[]
): {
  tier1: TileCoord[];
  destinationTiles: TileCoord[];
  corridorTiles: TileCoord[];
  tier2: TileCoord[];
  uTurnAnchors: Array<{ lat: number; lng: number }>;
} {
  if (coords.length === 0) {
    return {
      tier1: [],
      destinationTiles: [],
      corridorTiles: [],
      tier2: [],
      uTurnAnchors: [],
    };
  }
  const resolvedBounds = bounds ?? inferBoundsFromCoords(coords);

  // Stage 1: Base Pyramid (z = 11, 12, 13) covering full day bounding box + 3-tile wide rotation margin
  const bboxTier1 = computeBoundsTileCoords(
    resolvedBounds,
    [11, 12, 13],
    BASE_PYRAMID_MARGIN_TILES,
    324
  );
  const fallbackZooms: number[] = [];
  for (const z of [11, 12, 13]) {
    if (!bboxTier1.some((t) => t.z === z)) fallbackZooms.push(z);
  }
  const tier1 =
    fallbackZooms.length > 0
      ? [
          ...bboxTier1,
          ...computeCorridorTileCoords(coords, fallbackZooms, BASE_PYRAMID_MARGIN_TILES, 260),
        ]
      : bboxTier1;

  // Stage 2: Start & End Destination Anchors (z = 14, 3-tile radius 360° block) + Top 3 longest stops
  const seenZ14 = new Set<string>();
  const destinationTiles: TileCoord[] = [];
  const MAX_DESTINATION_TILES = 360;

  const startAnchor = coords[0];
  const endAnchor = coords[coords.length - 1];
  const anchorPoints: Array<{ lat: number; lng: number }> = [startAnchor];
  if (
    coords.length > 1 &&
    haversineMeters(startAnchor.lat, startAnchor.lng, endAnchor.lat, endAnchor.lng) > 120
  ) {
    anchorPoints.push(endAnchor);
  }

  if (visits && visits.length > 0) {
    const longestStops = [...visits]
      .filter((v) => Number.isFinite(v.lat) && Number.isFinite(v.lng))
      .sort((a, b) => (b.dwellDurationMs ?? 0) - (a.dwellDurationMs ?? 0));

    let addedStops = 0;
    for (let i = 0; i < longestStops.length && addedStops < TOP_STOPS_ANCHOR_COUNT; i++) {
      const stop = longestStops[i];
      const tooClose = anchorPoints.some(
        (existing) => haversineMeters(existing.lat, existing.lng, stop.lat, stop.lng) <= 150
      );
      if (!tooClose) {
        anchorPoints.push({ lat: stop.lat, lng: stop.lng });
        addedStops += 1;
      }
    }
  }

  for (let i = 0; i < anchorPoints.length; i++) {
    appendTileRadiusBlock(
      anchorPoints[i],
      14,
      DESTINATION_ANCHOR_BUFFER_TILES,
      seenZ14,
      destinationTiles,
      MAX_DESTINATION_TILES
    );
  }

  // Stage 3: Chronological Mid-Corridor (z = 14, 180m densified + 2-tile halo) + 3-tile U-turn halos
  const uTurnAnchors = detectUTurnAnchors(coords, UTURN_ANGLE_THRESHOLD_DEG);
  const baseZ14 = computeCorridorTileCoords(coords, [14], 2, 750);
  const corridorTiles: TileCoord[] = [];
  const MAX_TOTAL_TIER2 = 1100;

  for (let i = 0; i < baseZ14.length; i++) {
    const t = baseZ14[i];
    const key = `${t.z}/${t.x}/${t.y}`;
    if (!seenZ14.has(key)) {
      seenZ14.add(key);
      corridorTiles.push(t);
      if (destinationTiles.length + corridorTiles.length >= MAX_TOTAL_TIER2) {
        break;
      }
    }
  }

  if (
    uTurnAnchors.length > 0 &&
    destinationTiles.length + corridorTiles.length < MAX_TOTAL_TIER2
  ) {
    const remainingBudget = MAX_TOTAL_TIER2 - destinationTiles.length;
    for (let a = 0; a < uTurnAnchors.length; a++) {
      appendTileRadiusBlock(
        uTurnAnchors[a],
        14,
        UTURN_BUFFER_TILES,
        seenZ14,
        corridorTiles,
        remainingBudget
      );
      if (corridorTiles.length >= remainingBudget) break;
    }
  }

  const tier2: TileCoord[] = [...destinationTiles, ...corridorTiles];
  return { tier1, destinationTiles, corridorTiles, tier2, uTurnAnchors };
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
 * Returns true if all cacheable vector/raster sources in the MapLibre style
 * have resolved concrete `{z}` tile URL templates (e.g. OpenFreeMap's
 * `/planet/<version>/{z}/{x}/{y}.pbf`).
 */
export function areStyleTileSourcesResolved(map: StyleInspectableMap): boolean {
  const sources = map.getStyle?.()?.sources;
  if (!sources) return false;

  let cacheableCount = 0;
  let resolvedCount = 0;

  for (const [id, rawSpec] of Object.entries(sources)) {
    const spec = rawSpec as { type?: string; tiles?: unknown; url?: unknown } | undefined;
    if (!spec || (spec.type !== 'vector' && spec.type !== 'raster')) continue;

    const liveSource = map.getSource?.(id) as { tiles?: unknown } | undefined;
    const liveTiles = Array.isArray(liveSource?.tiles) ? liveSource.tiles : null;
    const specTiles = Array.isArray(spec.tiles) ? spec.tiles : null;

    const hasCacheableUrl =
      typeof spec.url === 'string' && isCacheableTileUrl(spec.url);
    const hasCacheableTiles =
      (liveTiles?.some((t) => typeof t === 'string' && isCacheableTileUrl(t)) ?? false) ||
      (specTiles?.some((t) => typeof t === 'string' && isCacheableTileUrl(t)) ?? false);

    if (!hasCacheableUrl && !hasCacheableTiles) continue;
    cacheableCount += 1;

    const resolvedTemplate =
      liveTiles?.some(
        (t) =>
          typeof t === 'string' &&
          stripChronomapProtocol(t).includes('{z}') &&
          isCacheableTileUrl(t)
      ) ||
      specTiles?.some(
        (t) =>
          typeof t === 'string' &&
          stripChronomapProtocol(t).includes('{z}') &&
          isCacheableTileUrl(t)
      );

    if (resolvedTemplate) {
      resolvedCount += 1;
    }
  }

  return cacheableCount > 0 && resolvedCount === cacheableCount;
}

/**
 * Waits until `map.getStyle().sources` has resolved concrete `tiles` URL
 * templates (e.g., OpenFreeMap's `/planet/.../{z}/{x}/{y}.pbf`) and rewrites
 * them to `chronomap://` so zero preload requests miss the cache key.
 */
export async function waitForResolvedStyleTileTemplates(
  map: StyleInspectableMap,
  timeoutMs = 1800,
  signal?: AbortSignal
): Promise<string[]> {
  if (signal?.aborted) return extractLiveStyleTileTemplates(map);

  if (areStyleTileSourcesResolved(map)) {
    rewriteStyleSourcesToChronomapProtocol(map);
    return extractLiveStyleTileTemplates(map);
  }

  return new Promise<string[]>((resolve) => {
    let settled = false;
    let pollId: ReturnType<typeof setInterval> | null = null;
    let timerId: ReturnType<typeof setTimeout> | null = null;

    const finish = () => {
      if (settled) return;
      settled = true;
      if (pollId !== null) clearInterval(pollId);
      if (timerId !== null) clearTimeout(timerId);
      map.off?.('sourcedata', check);
      map.off?.('styledata', check);
      signal?.removeEventListener('abort', finish);
      rewriteStyleSourcesToChronomapProtocol(map);
      resolve(extractLiveStyleTileTemplates(map));
    };

    const check = () => {
      if (settled) return;
      if (areStyleTileSourcesResolved(map)) {
        finish();
      }
    };

    map.on?.('sourcedata', check);
    map.on?.('styledata', check);
    signal?.addEventListener('abort', finish, { once: true });
    pollId = setInterval(check, 50);
    timerId = setTimeout(finish, Math.max(100, timeoutMs));
  });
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

/**
 * Enforces `maxzoom: 14` and `sparse: true` on OpenFreeMap vector sources after
 * `style.load` so MapLibre v6 immediately GPU-overzooms cached `z=14` tiles at
 * `z=15–18` and slices cached `z=11–13` ancestor tiles whenever a `z=14` tile
 * is unavailable offline or returns 404.
 */
export function enforceOpenFreeMapVectorMaxZoom(
  map: {
    getStyle?: () => { sources?: Record<string, unknown> } | undefined;
    getSource?: (id: string) => unknown;
  },
  maxZoom = OPENFREEMAP_VECTOR_MAXZOOM
): number {
  const sources = map.getStyle?.()?.sources;
  if (!sources) return 0;

  let lockedCount = 0;
  for (const [id, rawSpec] of Object.entries(sources)) {
    const spec = rawSpec as
      | { type?: string; url?: unknown; tiles?: unknown; maxzoom?: number; sparse?: boolean }
      | undefined;
    if (!spec || spec.type !== 'vector') continue;

    const liveSource = map.getSource?.(id) as
      | { url?: unknown; tiles?: unknown; maxzoom?: number; sparse?: boolean }
      | undefined;
    const isOpenFreeMap =
      (typeof spec.url === 'string' && spec.url.includes('openfreemap')) ||
      (typeof liveSource?.url === 'string' && liveSource.url.includes('openfreemap')) ||
      (Array.isArray(spec.tiles) &&
        spec.tiles.some((u) => typeof u === 'string' && u.includes('openfreemap'))) ||
      (Array.isArray(liveSource?.tiles) &&
        liveSource.tiles.some((u) => typeof u === 'string' && u.includes('openfreemap'))) ||
      id === 'openmaptiles' ||
      id === 'openfreemap-3d';

    if (!isOpenFreeMap) continue;

    let changed = false;
    if (liveSource && (typeof liveSource.maxzoom !== 'number' || liveSource.maxzoom > maxZoom)) {
      try {
        liveSource.maxzoom = maxZoom;
        changed = true;
      } catch {
        // Ignore read-only source instances
      }
    }
    if (liveSource && liveSource.sparse !== true) {
      try {
        liveSource.sparse = true;
        changed = true;
      } catch {
        // Ignore read-only source instances
      }
    }
    if (typeof spec.maxzoom !== 'number' || spec.maxzoom > maxZoom) {
      try {
        spec.maxzoom = maxZoom;
        changed = true;
      } catch {
        // Ignore frozen style spec
      }
    }
    if (spec.sparse !== true) {
      try {
        spec.sparse = true;
        changed = true;
      } catch {
        // Ignore frozen style spec
      }
    }
    if (changed) lockedCount += 1;
  }

  return lockedCount;
}

/**
 * Computes the next `count` (default `3`) unique `z=14` corridor tiles
 * `2–4 seconds` ahead of the craft's current position along `bearingDeg`.
 */
export function computeLookaheadZ14Tiles(
  lat: number,
  lng: number,
  bearingDeg: number,
  effectiveGroundSpeedMps: number,
  count = 3
): TileCoord[] {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || count <= 0) return [];
  const safeBearing = Number.isFinite(bearingDeg) ? bearingDeg : 0;
  const speedMps = Math.max(8, Number.isFinite(effectiveGroundSpeedMps) ? effectiveGroundSpeedMps : 20);
  const rad = (safeBearing * Math.PI) / 180;
  const cosLat = Math.max(0.15, Math.cos((lat * Math.PI) / 180));

  const out: TileCoord[] = [];
  const seen = new Set<string>();
  const currentTile = lngLatToTile(lng, lat, OPENFREEMAP_VECTOR_MAXZOOM);
  seen.add(`${currentTile.z}/${currentTile.x}/${currentTile.y}`);

  // Sample 2.0s, 3.0s, 4.0s (+ slightly farther steps if slow) ahead
  const baseLeadSec = [2.0, 3.0, 4.0, 5.2, 6.5];
  for (let i = 0; i < baseLeadSec.length && out.length < count; i++) {
    const distM = clamp(speedMps * baseLeadSec[i], 380 * (i + 1), 6500);
    const dLat = (Math.cos(rad) * distM) / 111_320;
    const dLng = (Math.sin(rad) * distM) / (111_320 * cosLat);
    const tile = lngLatToTile(lng + dLng, lat + dLat, OPENFREEMAP_VECTOR_MAXZOOM);
    const key = `${tile.z}/${tile.x}/${tile.y}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(tile);
    }
  }
  return out;
}

const activeLookaheadInFlight = new Set<string>();

/**
 * Schedules asynchronous idle-time warming of upcoming `z=14` corridor tiles
 * into L1 `RAM_TILE_LRU` + L2 `CacheStorage` using `requestIdleCallback` (with
 * `setTimeout` fallback) so long 100 km days never encounter cold tiles.
 */
export function scheduleLookaheadTileWarmup(
  urls: string[],
  options: {
    fetchFn?: typeof fetch;
    cacheStorage?: CacheStorage;
    ramCache?: RamTileCache;
    maxRamEntries?: number;
    signal?: AbortSignal;
  } = {}
): void {
  if (urls.length === 0 || options.signal?.aborted) return;
  const ramCache = options.ramCache ?? RAM_TILE_LRU;
  const maxRamEntries = options.maxRamEntries ?? MAX_RAM_TILE_ENTRIES;
  const signal = options.signal;
  const pending = urls.filter(
    (u) => u && !ramCache.has(u) && !activeLookaheadInFlight.has(u)
  );
  if (pending.length === 0) return;

  const runWarmup = () => {
    if (signal?.aborted) return;
    const fetchFn =
      options.fetchFn ??
      (typeof window !== 'undefined' && typeof window.fetch === 'function'
        ? window.fetch.bind(window)
        : fetch);
    const cacheStorage =
      options.cacheStorage ??
      (typeof window !== 'undefined' && 'caches' in window ? window.caches : undefined);

    void (async () => {
      const cache = cacheStorage
        ? await cacheStorage.open(TILE_CACHE_NAME).catch(() => null)
        : null;

      for (const url of pending) {
        if (signal?.aborted) break;
        if (ramCache.has(url) || activeLookaheadInFlight.has(url)) continue;
        activeLookaheadInFlight.add(url);
        try {
          if (cache) {
            const hit = await cache.match(url).catch(() => undefined);
            if (signal?.aborted) break;
            if (hit) {
              const buf = await hit.arrayBuffer();
              if (buf.byteLength > 0) {
                setRamTile(url, buf, maxRamEntries, ramCache);
                continue;
              }
            }
          }
          const res = await fetchFn(url, signal ? { signal } : undefined);
          if (signal?.aborted) break;
          if (res && res.ok && res.status !== 204) {
            const buf = await res.arrayBuffer();
            if (buf.byteLength > 0) {
              setRamTile(url, buf, maxRamEntries, ramCache);
              if (cache) {
                const headers = new Headers();
                const cc = res.headers?.get?.('cache-control');
                if (cc) headers.set('cache-control', cc);
                void cache
                  .put(url, new Response(buf.slice(0), { status: 200, headers }))
                  .catch(() => {});
              }
            }
          }
        } catch {
          // Non-critical background prefetch error or abort
        } finally {
          activeLookaheadInFlight.delete(url);
        }
      }
    })();
  };

  const ric =
    typeof window !== 'undefined'
      ? (window as unknown as {
          requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
        }).requestIdleCallback
      : undefined;

  if (typeof ric === 'function') {
    ric(runWarmup, { timeout: 600 });
  } else {
    setTimeout(runWarmup, 40);
  }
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

function extractZoomFromTileUrl(urlStr: string): number | null {
  const match = /\/(\d{1,2})\/\d+\/\d+(?:[.?@#]|$)/.exec(urlStr);
  if (!match) return null;
  const z = Number(match[1]);
  return Number.isFinite(z) ? z : null;
}

function createSparseTileError(message: string, status: number): Error & { status: number } {
  return Object.assign(new Error(message), { status });
}

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = (err as { name?: string }).name;
  return name === 'AbortError';
}

function waitAbortable(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Creates MapLibre's native `addProtocol('chronomap', ...)` handler (v3.6.0):
 * - Strips the `'chronomap://'` prefix to recover the real `https://` tile URL.
 * - Step 1 (L1 Immutable `Uint8Array` RAM LRU, `< 0.05 ms`): Checks `RAM_TILE_LRU`
 *   (capacity `2,400`) and ALWAYS returns a fresh transferable `ArrayBuffer` slice
 *   so Worker transfers NEVER neuter cached tiles into `0`-byte blanks.
 * - Step 2 (L2 `CacheStorage`): Falls back to `caches.open('chronomap-tiles-v2')`,
 *   rejecting/evicting empty corrupt hits and promoting valid hits into L1 RAM.
 * - Step 3 (Network + 1-Retry `180ms` abort-aware backoff): Validates
 *   `response.ok && buffer.byteLength > 0` BEFORE persisting into L1 or L2, and
 *   handles `AbortError` cleanly without unhandled rejections.
 */
export function createChronomapProtocolHandler(
  baseFetch: typeof fetch = fetch,
  cacheStorage?: CacheStorage,
  maxEntries = MAX_CACHED_TILES,
  ramCache: RamTileCache = RAM_TILE_LRU,
  maxRamEntries = MAX_RAM_TILE_ENTRIES,
  retryBackoffMs = PROTOCOL_RETRY_BACKOFF_MS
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
    const signal = abortController?.signal;
    const realUrl = stripChronomapProtocol(params.url);
    const trackGlobalStats = ramCache === RAM_TILE_LRU;
    if (trackGlobalStats) {
      ramCacheStats.lookups += 1;
    }

    // 1. L1 RAM LRU hit (< 0.05 ms, fresh transferable ArrayBuffer slice)
    const ramHit = getRamTile(realUrl, ramCache);
    if (ramHit && ramHit.byteLength > 0) {
      if (trackGlobalStats) {
        ramCacheStats.hits += 1;
      }
      return { data: ramHit };
    }

    if (signal?.aborted) {
      const abortErr = new Error('Tile request aborted');
      abortErr.name = 'AbortError';
      throw abortErr;
    }

    const cache = await getCache();

    // 2. L2 CacheStorage hit (zero network; validate byteLength > 0 & promote into L1 RAM)
    if (cache) {
      try {
        const hit = await cache.match(realUrl);
        if (hit) {
          const data = await hit.arrayBuffer();
          if (data.byteLength > 0) {
            setRamTile(realUrl, data, maxRamEntries, ramCache);
            return {
              data: data.slice(0),
              cacheControl: hit.headers?.get?.('cache-control') ?? null,
              expires: hit.headers?.get?.('expires') ?? null,
            };
          }
          // Evict corrupted 0-byte cached response so network fetch can heal it
          void cache.delete(realUrl).catch(() => {});
        }
      } catch {
        // Fall through to network
      }
    }

    // 3. Network fetch with 1 automatic retry (180ms abort-aware backoff) on transient errors
    let response: Response | null = null;
    let lastError: unknown = null;

    for (let attempt = 0; attempt < 2; attempt++) {
      if (signal?.aborted) {
        const abortErr = new Error('Tile request aborted');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      try {
        const res = await baseFetch(realUrl, { signal });
        if (res.status === 204) {
          return { data: null };
        }
        // Retry once on transient 5xx / 429 server responses
        if (!res.ok && attempt === 0 && (res.status >= 500 || res.status === 429)) {
          const canContinue = await waitAbortable(retryBackoffMs, signal);
          if (!canContinue) {
            const abortErr = new Error('Tile request aborted');
            abortErr.name = 'AbortError';
            throw abortErr;
          }
          continue;
        }
        response = res;
        break;
      } catch (err) {
        if (signal?.aborted || isAbortError(err)) {
          throw err;
        }
        lastError = err;
        if (attempt === 0) {
          const canContinue = await waitAbortable(retryBackoffMs, signal);
          if (!canContinue) {
            const abortErr = new Error('Tile request aborted');
            abortErr.name = 'AbortError';
            throw abortErr;
          }
          continue;
        }
      }
    }

    if (!response) {
      const tileZ = extractZoomFromTileUrl(realUrl);
      if (tileZ !== null && tileZ >= OPENFREEMAP_VECTOR_MAXZOOM) {
        const detail =
          lastError instanceof Error ? lastError.message : 'Network unavailable';
        throw createSparseTileError(
          `Tile z=${tileZ} unavailable (404 sparse ancestor fallback): ${detail}`,
          404
        );
      }
      throw lastError ?? new Error('Tile fetch failed after retry');
    }

    if (!response.ok) {
      const tileZ = extractZoomFromTileUrl(realUrl);
      const sparseStatus =
        response.status === 404 ||
        (tileZ !== null && tileZ >= OPENFREEMAP_VECTOR_MAXZOOM)
          ? 404
          : response.status;
      throw createSparseTileError(
        `Tile fetch error ${response.status}: ${response.statusText || 'Failed'}`,
        sparseStatus
      );
    }

    const data = await response.arrayBuffer();
    // Strictly reject empty (0-byte) payloads from L1 RAM and L2 CacheStorage
    if (data.byteLength <= 0) {
      return { data: null };
    }

    // Valid non-empty response -> persist immutable copy into L1 RAM + background L2 CacheStorage
    setRamTile(realUrl, data, maxRamEntries, ramCache);

    if (cache) {
      try {
        const headers = new Headers();
        const cc = response.headers?.get?.('cache-control');
        const exp = response.headers?.get?.('expires');
        const ct = response.headers?.get?.('content-type');
        if (cc) headers.set('cache-control', cc);
        if (exp) headers.set('expires', exp);
        if (ct) headers.set('content-type', ct);
        const cacheResponse = new Response(data.slice(0), {
          status: response.status,
          headers,
        });
        void cache
          .put(realUrl, cacheResponse)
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
        // Ignore cache persistence errors
      }
    }

    return {
      data: data.slice(0),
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
  if (typeof addProtocol !== 'function') return false;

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
  addProtocol(CHRONOMAP_PROTOCOL, handler as unknown as AddProtocolAction);
  protocolRegistered = true;
  return true;
}

/**
 * 16-Worker L1 RAM + L2 CacheStorage Chronological Pre-Downloader (v3.3.0):
 * - Waits for resolved style TileJSON templates if a live `map` is provided so
 *   zero preload requests miss the cache key.
 * - Phase 1 (`< 350ms`): Pre-fetches 100% of `z = 11, 12, 13` covering the full
 *   day bounding box + 2-tile margin into L1 RAM + L2 CacheStorage.
 * - Phase 2 (Chronological `z = 14` Corridor): Densifies every `180m`, builds
 *   `z = 14` + 2-tile surrounding buffer strictly chronologically from trip start
 *   to trip end (plus 3-tile 360° U-turn halos), and downloads across 16 workers
 *   with an adaptive timeout up to `7.5s` for busy multi-trip days.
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

  const maxTimeoutMs = options.timeoutMs ?? PRECACHE_TIMEOUT_MS;
  const concurrency = Math.max(1, options.concurrency ?? PRECACHE_CONCURRENCY);
  const ramCache = options.ramCache ?? RAM_TILE_LRU;
  const maxRamEntries = options.maxRamEntries ?? MAX_RAM_TILE_ENTRIES;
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
  let timerId = setTimeout(() => {
    timedOut = true;
    abortCtrl.abort();
  }, maxTimeoutMs);

  let completed = 0;
  let cachedHits = 0;
  let downloaded = 0;
  let total = 0;
  let tier1Total = 0;
  let destinationTotal = 0;
  let tier2Total = 0;
  let uTurnCount = 0;

  try {
    // Ensure style TileJSON sources have resolved concrete `{z}` templates before preloading
    let resolvedLiveTemplates = options.liveTemplates;
    if (options.map && (!resolvedLiveTemplates || !areStyleTileSourcesResolved(options.map))) {
      resolvedLiveTemplates = await waitForResolvedStyleTileTemplates(
        options.map,
        Math.min(1800, maxTimeoutMs),
        abortCtrl.signal
      );
    }
    const styleSources =
      options.styleSources ??
      (options.map?.getStyle?.()?.sources as Record<string, unknown> | undefined);

    const templates = await resolveStyleTileTemplates(
      mapStyle,
      styleSources,
      fetchFn,
      abortCtrl.signal,
      resolvedLiveTemplates
    );
    if (templates.length === 0 || timedOut || abortCtrl.signal.aborted) {
      onProgress?.(empty);
      return empty;
    }

    const { tier1, destinationTiles, corridorTiles, uTurnAnchors } =
      computePyramidCorridorTiles(coords, options.bounds, options.visits);
    uTurnCount = uTurnAnchors.length;

    const tier1Urls: string[] = [];
    const destinationUrls: string[] = [];
    const corridorUrls: string[] = [];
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
    for (let t = 0; t < destinationTiles.length; t++) {
      for (let s = 0; s < templates.length; s++) {
        const u = formatTileUrl(templates[s], destinationTiles[t]);
        if (!seenUrls.has(u)) {
          seenUrls.add(u);
          destinationUrls.push(u);
        }
      }
    }
    for (let t = 0; t < corridorTiles.length; t++) {
      for (let s = 0; s < templates.length; s++) {
        const u = formatTileUrl(templates[s], corridorTiles[t]);
        if (!seenUrls.has(u)) {
          seenUrls.add(u);
          corridorUrls.push(u);
        }
      }
    }

    // Feed DJI Director Camera Keyframe (lng, lat, zoom) viewpoints into L1 RAM + L2 CacheStorage pre-staging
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
                corridorUrls.push(u);
              }
            }
          }
        }
      }
    }

    tier1Total = tier1Urls.length;
    destinationTotal = destinationUrls.length;
    tier2Total = destinationTotal + corridorUrls.length;
    total = tier1Total + tier2Total;
    if (total === 0) {
      onProgress?.(empty);
      return empty;
    }

    // Apply adaptive timeout (up to 7.5s on busy multi-trip days) when caller didn't force a smaller cap
    if (options.timeoutMs === undefined) {
      const adaptiveMs = computeAdaptivePrecacheTimeoutMs(total, PRECACHE_TIMEOUT_MS);
      clearTimeout(timerId);
      timerId = setTimeout(() => {
        timedOut = true;
        abortCtrl.abort();
      }, adaptiveMs);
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
        destinationTotal,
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
            // 1. L1 RAM hit (already hot in memory)
            if (ramCache.has(url)) {
              getRamTile(url, ramCache);
              cachedHits += 1;
              continue;
            }

            // 2. L2 CacheStorage hit -> promote into L1 RAM for <0.05ms playback serving
            if (cache) {
              const hit = await cache.match(url);
              if (hit) {
                try {
                  const buf = await hit.arrayBuffer();
                  if (buf.byteLength > 0) {
                    setRamTile(url, buf, maxRamEntries, ramCache);
                  }
                } catch {
                  // Ignore arrayBuffer decode errors on opaque responses
                }
                cachedHits += 1;
                continue;
              }
            }

            // 3. Network fetch -> validate response.ok && byteLength > 0 before persisting to L1 & L2
            const res = await fetchFn(url, { signal: abortCtrl.signal });
            if (res && res.ok && res.status !== 204) {
              try {
                const buf = await res.arrayBuffer();
                if (buf.byteLength > 0) {
                  setRamTile(url, buf, maxRamEntries, ramCache);
                  if (cache) {
                    try {
                      const headers = new Headers();
                      const cc = res.headers?.get?.('cache-control');
                      if (cc) headers.set('cache-control', cc);
                      await cache.put(
                        url,
                        new Response(buf.slice(0), { status: res.status, headers })
                      );
                    } catch {
                      // Ignore storage quota error
                    }
                  }
                  downloaded += 1;
                }
              } catch {
                // Ignore response decode errors
              }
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
    };

    // Priority 1: Base Pyramid (z11/z12/z13 full-day bbox + 3-tile rotation margin) -> L1 RAM + L2 CacheStorage
    await downloadBatch(tier1Urls);
    emit();
    // Priority 2: Start & End Destination + Top 3 Longest Stops (z14 3-tile 360° blocks)
    await downloadBatch(destinationUrls);
    emit();
    // Priority 3: Strictly chronological mid-corridor (z14 180m-densified + 2-tile halo) + U-turn halos
    await downloadBatch(corridorUrls);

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
      destinationTotal,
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

export const GLOBE_OVERVIEW_ZOOMS: readonly number[] = [0, 1, 2] as const;

/**
 * Computes all 21 global overview tiles (`z = 0`: 1, `z = 1`: 4, `z = 2`: 16)
 * covering 100% of the 3D Earth sphere so orbital globe rotation never flashes
 * blank oceans or continents.
 */
export function computeGlobeOverviewTileCoords(): TileCoord[] {
  const coords: TileCoord[] = [];
  for (const z of GLOBE_OVERVIEW_ZOOMS) {
    const n = 1 << z;
    for (let x = 0; x < n; x++) {
      for (let y = 0; y < n; y++) {
        coords.push({ z, x, y });
      }
    }
  }
  return coords;
}

const warmedGlobeOverviewKeys = new Set<string>();

export function resetGlobeOverviewWarmupCache(): void {
  warmedGlobeOverviewKeys.clear();
}

export interface PrecacheGlobeOverviewOptions {
  mapStyle?: MapStyleId;
  map?: StyleInspectableMap;
  liveTemplates?: string[];
  fetchFn?: typeof fetch;
  cacheStorage?: CacheStorage;
  ramCache?: RamTileCache;
  maxRamEntries?: number;
  concurrency?: number;
  signal?: AbortSignal;
  force?: boolean;
}

/**
 * Pre-warms all `z = 0`, `z = 1`, and `z = 2` global overview tiles (`21` tiny
 * tiles per source) into L1 `RAM_TILE_LRU` + L2 `CacheStorage` once when
 * entering Orbital Globe mode so spinning the 3D Earth is 100% instant.
 */
export async function precacheGlobeOverviewTiles(
  styleSources?: Record<string, unknown>,
  options: PrecacheGlobeOverviewOptions = {}
): Promise<{
  total: number;
  cachedHits: number;
  downloaded: number;
  skipped: boolean;
}> {
  const fetchFn =
    options.fetchFn ??
    (typeof window !== 'undefined' && typeof window.fetch === 'function'
      ? window.fetch.bind(window)
      : fetch);
  const cacheStorage =
    options.cacheStorage ??
    (typeof window !== 'undefined' && 'caches' in window ? window.caches : undefined);
  const ramCache = options.ramCache ?? RAM_TILE_LRU;
  const maxRamEntries = options.maxRamEntries ?? MAX_RAM_TILE_ENTRIES;
  const mapStyle = options.mapStyle ?? 'DARK';

  if (options.signal?.aborted) {
    return { total: 0, cachedHits: 0, downloaded: 0, skipped: true };
  }

  let resolvedLiveTemplates = options.liveTemplates;
  if (options.map && (!resolvedLiveTemplates || resolvedLiveTemplates.length === 0)) {
    resolvedLiveTemplates = extractLiveStyleTileTemplates(options.map);
  }

  const effectiveSources =
    styleSources ??
    (options.map?.getStyle?.()?.sources as Record<string, unknown> | undefined);

  const templates = await resolveStyleTileTemplates(
    mapStyle,
    effectiveSources,
    fetchFn,
    options.signal,
    resolvedLiveTemplates
  );

  if (templates.length === 0 || options.signal?.aborted) {
    return { total: 0, cachedHits: 0, downloaded: 0, skipped: true };
  }

  const warmKey = templates.slice().sort().join('|');
  const isDefaultRam = ramCache === RAM_TILE_LRU;
  if (!options.force && isDefaultRam && warmedGlobeOverviewKeys.has(warmKey)) {
    return {
      total: templates.length * 21,
      cachedHits: templates.length * 21,
      downloaded: 0,
      skipped: true,
    };
  }

  const coords = computeGlobeOverviewTileCoords();
  const urls: string[] = [];
  const seen = new Set<string>();
  for (let t = 0; t < coords.length; t++) {
    for (let s = 0; s < templates.length; s++) {
      const u = formatTileUrl(templates[s], coords[t]);
      if (!seen.has(u)) {
        seen.add(u);
        urls.push(u);
      }
    }
  }

  const cache = cacheStorage
    ? await cacheStorage.open(TILE_CACHE_NAME).catch(() => null)
    : null;

  let cachedHits = 0;
  let downloaded = 0;
  let cursor = 0;
  const workerCount = Math.min(Math.max(1, options.concurrency ?? 8), urls.length);

  const worker = async () => {
    while (!options.signal?.aborted) {
      const idx = cursor++;
      if (idx >= urls.length) return;
      const url = urls[idx];
      try {
        if (ramCache.has(url)) {
          getRamTile(url, ramCache);
          cachedHits += 1;
          continue;
        }
        if (cache) {
          const hit = await cache.match(url).catch(() => undefined);
          if (hit) {
            const buf = await hit.arrayBuffer();
            if (buf.byteLength > 0) {
              setRamTile(url, buf, maxRamEntries, ramCache);
              cachedHits += 1;
              continue;
            }
          }
        }
        const res = await fetchFn(url, { signal: options.signal });
        if (res && res.ok && res.status !== 204) {
          const buf = await res.arrayBuffer();
          if (buf.byteLength > 0) {
            setRamTile(url, buf, maxRamEntries, ramCache);
            if (cache) {
              const headers = new Headers();
              const cc = res.headers?.get?.('cache-control');
              if (cc) headers.set('cache-control', cc);
              void cache
                .put(url, new Response(buf.slice(0), { status: res.status, headers }))
                .catch(() => {});
            }
            downloaded += 1;
          }
        }
      } catch {
        // Non-critical globe tile pre-warm error
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  if (isDefaultRam && cachedHits + downloaded >= urls.length) {
    warmedGlobeOverviewKeys.add(warmKey);
  }

  return {
    total: urls.length,
    cachedHits,
    downloaded,
    skipped: false,
  };
}

/**
 * Pre-warms `z = 11..13` overview tiles covering `bounds` into L1 `RAM_TILE_LRU`
 * + L2 `CacheStorage` for instant zero-pop-in city overview framing (e.g. Time Swarm).
 */
export async function precacheBoundsOverviewTiles(
  bounds: [[number, number], [number, number]],
  options: PrecacheGlobeOverviewOptions & {
    zoomLevels?: number[];
    marginTiles?: number;
  } = {}
): Promise<{
  total: number;
  cachedHits: number;
  downloaded: number;
}> {
  const fetchFn =
    options.fetchFn ??
    (typeof window !== 'undefined' && typeof window.fetch === 'function'
      ? window.fetch.bind(window)
      : fetch);
  const cacheStorage =
    options.cacheStorage ??
    (typeof window !== 'undefined' && 'caches' in window ? window.caches : undefined);
  const ramCache = options.ramCache ?? RAM_TILE_LRU;
  const maxRamEntries = options.maxRamEntries ?? MAX_RAM_TILE_ENTRIES;
  const mapStyle = options.mapStyle ?? 'DARK';

  if (options.signal?.aborted) {
    return { total: 0, cachedHits: 0, downloaded: 0 };
  }

  let resolvedLiveTemplates = options.liveTemplates;
  if (options.map && (!resolvedLiveTemplates || resolvedLiveTemplates.length === 0)) {
    resolvedLiveTemplates = extractLiveStyleTileTemplates(options.map);
  }

  const effectiveSources =
    options.map?.getStyle?.()?.sources as Record<string, unknown> | undefined;

  const templates = await resolveStyleTileTemplates(
    mapStyle,
    effectiveSources,
    fetchFn,
    options.signal,
    resolvedLiveTemplates
  );

  if (templates.length === 0 || options.signal?.aborted) {
    return { total: 0, cachedHits: 0, downloaded: 0 };
  }

  const coords = computeBoundsTileCoords(
    bounds,
    options.zoomLevels ?? [11, 12, 13],
    options.marginTiles ?? 1,
    120
  );
  const urls: string[] = [];
  const seen = new Set<string>();
  for (let t = 0; t < coords.length; t++) {
    for (let s = 0; s < templates.length; s++) {
      const u = formatTileUrl(templates[s], coords[t]);
      if (!seen.has(u)) {
        seen.add(u);
        urls.push(u);
      }
    }
  }

  if (urls.length === 0) {
    return { total: 0, cachedHits: 0, downloaded: 0 };
  }

  const cache = cacheStorage
    ? await cacheStorage.open(TILE_CACHE_NAME).catch(() => null)
    : null;

  let cachedHits = 0;
  let downloaded = 0;
  let cursor = 0;
  const workerCount = Math.min(Math.max(1, options.concurrency ?? 8), urls.length);

  const worker = async () => {
    while (!options.signal?.aborted) {
      const idx = cursor++;
      if (idx >= urls.length) return;
      const url = urls[idx];
      try {
        if (ramCache.has(url)) {
          getRamTile(url, ramCache);
          cachedHits += 1;
          continue;
        }
        if (cache) {
          const hit = await cache.match(url).catch(() => undefined);
          if (hit) {
            const buf = await hit.arrayBuffer();
            if (buf.byteLength > 0) {
              setRamTile(url, buf, maxRamEntries, ramCache);
              cachedHits += 1;
              continue;
            }
          }
        }
        const res = await fetchFn(url, { signal: options.signal });
        if (res && res.ok && res.status !== 204) {
          const buf = await res.arrayBuffer();
          if (buf.byteLength > 0) {
            setRamTile(url, buf, maxRamEntries, ramCache);
            if (cache) {
              const headers = new Headers();
              const cc = res.headers?.get?.('cache-control');
              if (cc) headers.set('cache-control', cc);
              void cache
                .put(url, new Response(buf.slice(0), { status: res.status, headers }))
                .catch(() => {});
            }
            downloaded += 1;
          }
        }
      } catch {
        // Non-critical overview tile pre-warm error
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  return {
    total: urls.length,
    cachedHits,
    downloaded,
  };
}
