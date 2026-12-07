import type maplibregl from 'maplibre-gl';
import { clamp } from './geo';

export const TERRARIUM_TILE_URL =
  'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';

const DEFAULT_SAMPLE_ZOOM = 11;
const TILE_SIZE = 256;
const MAX_TILES_PER_ROUTE = 12;

// In-memory LRU tile pixel cache so switching days in the same region is instant
const decodedTileCache = new Map<string, Uint8ClampedArray>();
const MAX_CACHED_TILES = 36;

/**
 * Decodes AWS/Mapzen Terrarium RGB elevation pixels into meters above sea level:
 * `elevationMeters = (R * 256 + G + B / 256) - 32768`.
 */
export function decodeTerrariumRgb(r: number, g: number, b: number): number {
  return r * 256 + g + b / 256 - 32768;
}

/**
 * Converts a WGS84 `(lng, lat)` coordinate into slippy tile `(z, x, y)` and
 * pixel offset `(px, py)` inside a 256×256 Terrarium PNG tile.
 */
export function lngLatToTerrariumTilePixel(
  lng: number,
  lat: number,
  zoom = DEFAULT_SAMPLE_ZOOM
): { z: number; x: number; y: number; px: number; py: number } {
  const safeLat = clamp(lat, -85.051129, 85.051129);
  const safeLng = ((lng + 180) % 360 + 360) % 360 - 180;
  const n = Math.pow(2, zoom);

  const xExact = ((safeLng + 180) / 360) * n;
  const latRad = (safeLat * Math.PI) / 180;
  const yExact =
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;

  const x = clamp(Math.floor(xExact), 0, n - 1);
  const y = clamp(Math.floor(yExact), 0, n - 1);
  const px = clamp(Math.floor((xExact - x) * TILE_SIZE), 0, TILE_SIZE - 1);
  const py = clamp(Math.floor((yExact - y) * TILE_SIZE), 0, TILE_SIZE - 1);

  return { z: zoom, x, y, px, py };
}

/**
 * Deterministic, smooth synthetic topographic fallback elevation (meters) used
 * immediately during trip staging and in offline/headless environments before
 * Terrarium RGB tiles resolve.
 */
export function estimateFallbackElevationM(lat: number, lng: number): number {
  const latR = lat * 0.95;
  const lngR = lng * 0.95;
  const macro =
    190 +
    95 * Math.sin(latR * 2.1 + lngR * 1.4) +
    62 * Math.cos(latR * 4.7 - lngR * 3.8);
  const hills =
    48 * Math.sin(lat * 38.0 + lng * 24.0) +
    28 * Math.cos(lat * 74.0 - lng * 62.0) +
    14 * Math.sin(lat * 145.0 + lng * 118.0);
  return Math.max(4, Math.round((macro + hills) * 10) / 10);
}

/**
 * Synchronously seeds a pre-allocated `Float32Array` elevation buffer during
 * trip staging with smooth deterministic terrain elevations (zero RAF work).
 */
export function seedElevationBufferInPlace(
  lats: Float64Array,
  lngs: Float64Array,
  target: Float32Array
): void {
  const count = Math.min(lats.length, lngs.length, target.length);
  for (let i = 0; i < count; i++) {
    target[i] = estimateFallbackElevationM(lats[i], lngs[i]);
  }
}

async function fetchTerrariumTilePixels(
  z: number,
  x: number,
  y: number,
  signal?: AbortSignal
): Promise<Uint8ClampedArray | null> {
  const key = `${z}/${x}/${y}`;
  const cached = decodedTileCache.get(key);
  if (cached) return cached;

  if (
    typeof fetch !== 'function' ||
    typeof createImageBitmap !== 'function' ||
    (typeof OffscreenCanvas === 'undefined' && typeof document === 'undefined')
  ) {
    return null;
  }

  const url = TERRARIUM_TILE_URL.replace('{z}', String(z))
    .replace('{x}', String(x))
    .replace('{y}', String(y));

  try {
    const res = await fetch(url, { mode: 'cors', signal });
    if (!res.ok) return null;
    const blob = await res.blob();
    if (signal?.aborted) return null;

    const bitmap = await createImageBitmap(blob);
    try {
      let imageData: ImageData | null = null;
      if (typeof OffscreenCanvas !== 'undefined') {
        const canvas = new OffscreenCanvas(TILE_SIZE, TILE_SIZE);
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(bitmap, 0, 0, TILE_SIZE, TILE_SIZE);
          imageData = ctx.getImageData(0, 0, TILE_SIZE, TILE_SIZE);
        }
      } else if (typeof document !== 'undefined') {
        const canvas = document.createElement('canvas');
        canvas.width = TILE_SIZE;
        canvas.height = TILE_SIZE;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(bitmap, 0, 0, TILE_SIZE, TILE_SIZE);
          imageData = ctx.getImageData(0, 0, TILE_SIZE, TILE_SIZE);
        }
      }

      if (!imageData) return null;
      if (decodedTileCache.size >= MAX_CACHED_TILES) {
        const firstKey = decodedTileCache.keys().next().value;
        if (firstKey !== undefined) {
          decodedTileCache.delete(firstKey);
        }
      }
      decodedTileCache.set(key, imageData.data);
      return imageData.data;
    } finally {
      bitmap.close();
    }
  } catch {
    return null;
  }
}

/**
 * Lightly smooths a `Float32Array` elevation buffer in-place using a 3-tap
 * `[0.25, 0.5, 0.25]` binomial filter to remove 1-pixel DEM stair-stepping.
 */
function smoothElevationsInPlace(target: Float32Array, count: number): void {
  if (count < 3) return;
  let prev = target[0];
  for (let i = 1; i < count - 1; i++) {
    const cur = target[i];
    const next = target[i + 1];
    target[i] = prev * 0.25 + cur * 0.5 + next * 0.25;
    prev = cur;
  }
}

/**
 * Asynchronously hydrates a pre-allocated `Float32Array` elevation buffer for
 * the staged route using MapLibre loaded terrain queries and/or Terrarium RGB
 * DEM tiles. Mutates `target` strictly in-place so the 120Hz animation loop
 * never allocates heap memory.
 */
export async function hydrateElevationsFromTerrarium(
  lats: Float64Array,
  lngs: Float64Array,
  target: Float32Array,
  options?: {
    map?: maplibregl.Map | null;
    signal?: AbortSignal;
    zoom?: number;
    onUpdated?: () => void;
  }
): Promise<boolean> {
  const count = Math.min(lats.length, lngs.length, target.length);
  if (count === 0 || options?.signal?.aborted) return false;

  const map = options?.map ?? null;
  const zoom = options?.zoom ?? DEFAULT_SAMPLE_ZOOM;
  let updatedCount = 0;

  // 1. Fast path: sample already-loaded MapLibre 3D terrain DEM if active
  if (map && typeof map.queryTerrainElevation === 'function' && map.getTerrain()) {
    for (let i = 0; i < count; i++) {
      try {
        const elev = map.queryTerrainElevation([lngs[i], lats[i]]);
        if (typeof elev === 'number' && Number.isFinite(elev) && elev > -500 && elev < 9000) {
          target[i] = elev;
          updatedCount++;
        }
      } catch {
        // Ignore unavailable terrain tile queries
      }
    }
    if (updatedCount > count * 0.65) {
      smoothElevationsInPlace(target, count);
      options?.onUpdated?.();
      return true;
    }
  }

  // 2. Collect unique Terrarium RGB tiles touched by the route (capped to keep mobile light)
  const stride = Math.max(1, Math.floor(count / 240));
  const uniqueTiles = new Map<string, { z: number; x: number; y: number }>();
  for (let i = 0; i < count; i += stride) {
    const tp = lngLatToTerrariumTilePixel(lngs[i], lats[i], zoom);
    const key = `${tp.z}/${tp.x}/${tp.y}`;
    if (!uniqueTiles.has(key) && uniqueTiles.size < MAX_TILES_PER_ROUTE) {
      uniqueTiles.set(key, { z: tp.z, x: tp.x, y: tp.y });
    }
  }

  const tileEntries = Array.from(uniqueTiles.entries());
  const pixelMap = new Map<string, Uint8ClampedArray>();

  await Promise.all(
    tileEntries.map(async ([key, t]) => {
      const pixels = await fetchTerrariumTilePixels(
        t.z,
        t.x,
        t.y,
        options?.signal
      );
      if (pixels) {
        pixelMap.set(key, pixels);
      }
    })
  );

  if (options?.signal?.aborted || pixelMap.size === 0) {
    return updatedCount > 0;
  }

  // Decode exact pixel elevation for every baked vertex into the pre-allocated Float32Array
  let terrariumHits = 0;
  for (let i = 0; i < count; i++) {
    const tp = lngLatToTerrariumTilePixel(lngs[i], lats[i], zoom);
    const key = `${tp.z}/${tp.x}/${tp.y}`;
    const pixels = pixelMap.get(key);
    if (!pixels) continue;
    const offset = (tp.py * TILE_SIZE + tp.px) * 4;
    const elev = decodeTerrariumRgb(
      pixels[offset],
      pixels[offset + 1],
      pixels[offset + 2]
    );
    if (Number.isFinite(elev) && elev > -500 && elev < 9000) {
      target[i] = elev;
      terrariumHits++;
    }
  }

  if (terrariumHits > 0) {
    smoothElevationsInPlace(target, count);
    options?.onUpdated?.();
    return true;
  }

  return updatedCount > 0;
}
