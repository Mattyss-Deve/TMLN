import type {
  TransportMode,
  Trip,
  UnitSystem,
} from '../types/timeline';
import { formatDistance } from './format';
import { clamp, MODE_COLORS } from './geo';
import { APP_VERSION } from './settings';
import { lngLatToTile, TILE_CACHE_NAME } from './tileCache';

export type PosterEditionId =
  | 'ALABASTER_CLAY'
  | 'OBSIDIAN_GOLD'
  | 'BLUEPRINT_CYANOTYPE'
  | 'NORDIC_EDITORIAL';

export type PosterAspectId = '3:4' | '2:3' | '1:1' | '16:9';
export type PosterScopeId = 'DAY' | 'MONTH' | 'YEAR' | 'ALL_TIME';

export interface PosterEditionSpec {
  id: PosterEditionId;
  name: string;
  tagline: string;
  paperBg: string;
  mapBg: string;
  frameStroke: string;
  gridColor: string;
  titleColor: string;
  subtitleColor: string;
  metaColor: string;
  accentColor: string;
  glowColor: string;
  stopFill: string;
  stopStroke: string;
  tileOverlayColor: string;
  tileOverlayAlpha: number;
  tileStyleHint: 'light' | 'dark';
  modePalette: Record<TransportMode, string>;
}

export const POSTER_EDITIONS: Record<PosterEditionId, PosterEditionSpec> = {
  ALABASTER_CLAY: {
    id: 'ALABASTER_CLAY',
    name: 'Alabaster Clay',
    tagline: 'Warm museum plaster · obsidian & terracotta ink',
    paperBg: '#F4EFE6',
    mapBg: '#EAE2D5',
    frameStroke: '#C8BDAE',
    gridColor: 'rgba(68, 57, 46, 0.14)',
    titleColor: '#1B1917',
    subtitleColor: '#5C5248',
    metaColor: '#6F6458',
    accentColor: '#C25234',
    glowColor: 'rgba(194, 82, 52, 0.32)',
    stopFill: '#C25234',
    stopStroke: '#F4EFE6',
    tileOverlayColor: '#E9DFCF',
    tileOverlayAlpha: 0.42,
    tileStyleHint: 'light',
    modePalette: {
      WALKING: '#2E2924',
      CYCLING: '#9E472A',
      DRIVING: '#1C1917',
      TRANSIT: '#C25234',
      FLYING: '#7C2D12',
      STILL: '#8C7E70',
    },
  },
  OBSIDIAN_GOLD: {
    id: 'OBSIDIAN_GOLD',
    name: 'Obsidian & 24K Gold',
    tagline: 'Midnight matte · luminous gold filaments',
    paperBg: '#090B10',
    mapBg: '#0E121B',
    frameStroke: 'rgba(232, 185, 73, 0.34)',
    gridColor: 'rgba(232, 185, 73, 0.12)',
    titleColor: '#F8EFE0',
    subtitleColor: '#D6B66C',
    metaColor: '#9C8A63',
    accentColor: '#E8B949',
    glowColor: 'rgba(247, 215, 116, 0.48)',
    stopFill: '#F7D774',
    stopStroke: '#090B10',
    tileOverlayColor: '#0A0E17',
    tileOverlayAlpha: 0.48,
    tileStyleHint: 'dark',
    modePalette: {
      WALKING: '#F7D774',
      CYCLING: '#E5B24C',
      DRIVING: '#E8B949',
      TRANSIT: '#FCE6A2',
      FLYING: '#C8922D',
      STILL: '#7A6740',
    },
  },
  BLUEPRINT_CYANOTYPE: {
    id: 'BLUEPRINT_CYANOTYPE',
    name: 'Blueprint Cyanotype',
    tagline: 'Prussian architectural grid · crisp cyan traces',
    paperBg: '#0A213D',
    mapBg: '#0E2C50',
    frameStroke: 'rgba(186, 230, 253, 0.38)',
    gridColor: 'rgba(186, 230, 253, 0.16)',
    titleColor: '#F0F9FF',
    subtitleColor: '#93C5FD',
    metaColor: '#7DD3FC',
    accentColor: '#38BDF8',
    glowColor: 'rgba(56, 189, 248, 0.46)',
    stopFill: '#FFFFFF',
    stopStroke: '#0A213D',
    tileOverlayColor: '#0C294D',
    tileOverlayAlpha: 0.62,
    tileStyleHint: 'dark',
    modePalette: {
      WALKING: '#E0F7FF',
      CYCLING: '#7DD3FC',
      DRIVING: '#FFFFFF',
      TRANSIT: '#38BDF8',
      FLYING: '#BAE6FD',
      STILL: '#60A5FA',
    },
  },
  NORDIC_EDITORIAL: {
    id: 'NORDIC_EDITORIAL',
    name: 'Nordic Editorial',
    tagline: 'Monochrome slate · emerald & crimson accents',
    paperBg: '#F4F6F8',
    mapBg: '#E7ECF0',
    frameStroke: '#CBD5E1',
    gridColor: 'rgba(30, 41, 59, 0.12)',
    titleColor: '#0F172A',
    subtitleColor: '#475569',
    metaColor: '#64748B',
    accentColor: '#059669',
    glowColor: 'rgba(5, 150, 105, 0.28)',
    stopFill: '#E11D48',
    stopStroke: '#F4F6F8',
    tileOverlayColor: '#E8EDF2',
    tileOverlayAlpha: 0.36,
    tileStyleHint: 'light',
    modePalette: {
      WALKING: '#059669',
      CYCLING: '#0D9488',
      DRIVING: '#1E293B',
      TRANSIT: '#E11D48',
      FLYING: '#9F1239',
      STILL: '#64748B',
    },
  },
};

export const POSTER_EDITION_LIST: PosterEditionSpec[] = [
  POSTER_EDITIONS.ALABASTER_CLAY,
  POSTER_EDITIONS.OBSIDIAN_GOLD,
  POSTER_EDITIONS.BLUEPRINT_CYANOTYPE,
  POSTER_EDITIONS.NORDIC_EDITORIAL,
];

export interface PosterAspectSpec {
  id: PosterAspectId;
  label: string;
  sub: string;
  proWidth: number;
  proHeight: number;
  freeWidth: number;
  freeHeight: number;
}

export const POSTER_ASPECTS: Record<PosterAspectId, PosterAspectSpec> = {
  '3:4': {
    id: '3:4',
    label: 'Portrait 3:4',
    sub: 'Gallery Frame',
    proWidth: 2880,
    proHeight: 3840,
    freeWidth: 1440,
    freeHeight: 1920,
  },
  '2:3': {
    id: '2:3',
    label: 'Poster 2:3',
    sub: 'ISO / Archival',
    proWidth: 2560,
    proHeight: 3840,
    freeWidth: 1280,
    freeHeight: 1920,
  },
  '1:1': {
    id: '1:1',
    label: 'Square 1:1',
    sub: 'Album Print',
    proWidth: 3200,
    proHeight: 3200,
    freeWidth: 1600,
    freeHeight: 1600,
  },
  '16:9': {
    id: '16:9',
    label: 'Widescreen 16:9',
    sub: '4K Display',
    proWidth: 3840,
    proHeight: 2160,
    freeWidth: 1920,
    freeHeight: 1080,
  },
};

export interface PosterRoutePoint {
  lat: number;
  lng: number;
  mode: TransportMode;
}

export interface PosterRouteInput {
  id: string;
  points: PosterRoutePoint[];
}

export interface PosterStopMarker {
  name: string;
  lat: number;
  lng: number;
  visitCount: number;
}

export interface PosterBounds {
  west: number;
  south: number;
  east: number;
  north: number;
  centerLat: number;
  centerLng: number;
  mercMinX: number;
  mercMaxX: number;
  mercMinY: number;
  mercMaxY: number;
}

export interface PosterDimensions {
  width: number;
  height: number;
  tierLabel: '4K' | 'HD';
  clampedByGpu: boolean;
}

export interface PosterRenderOptions {
  edition: PosterEditionId;
  aspect: PosterAspectId;
  title: string;
  subtitle: string;
  routes: PosterRouteInput[];
  stops: PosterStopMarker[];
  totalDistanceM: number;
  journeyCount: number;
  units: UnitSystem;
  isPro: boolean;
  showRouteGlow: boolean;
  showStopMarkers: boolean;
  showGridCoordinates: boolean;
  /** Optional downscaled width for fast interactive studio previews */
  previewMaxDim?: number;
  /** Skip network tile fetch in pure preview/offline mode if desired */
  loadMapTiles?: boolean;
}

export interface PosterRenderMetrics {
  width: number;
  height: number;
  bounds: PosterBounds;
  tilesComposited: number;
  renderedSegments: number;
  maxCorridorFrequency: number;
}

export type PosterSaveOutcome =
  | 'filesystem'
  | 'shared'
  | 'downloaded'
  | 'cancelled';

let cachedGpuMaxDim: number | null = null;

/**
 * Safely resolves the museum edition palette for any edition ID (defaulting
 * cleanly to `OBSIDIAN_GOLD` if an unknown ID is passed).
 */
export function resolvePosterEdition(
  editionId: PosterEditionId | string
): PosterEditionSpec {
  if (editionId in POSTER_EDITIONS) {
    return POSTER_EDITIONS[editionId as PosterEditionId];
  }
  return POSTER_EDITIONS.OBSIDIAN_GOLD;
}

/**
 * Safely queries WebGL `MAX_VIEWPORT_DIMS` and `MAX_TEXTURE_SIZE` so Android
 * canvas allocation never exceeds device GPU limits.
 */
export function querySafeWebGLMaxDimension(): number {
  if (cachedGpuMaxDim !== null) return cachedGpuMaxDim;
  if (typeof document === 'undefined') {
    return 4096;
  }
  try {
    const probe = document.createElement('canvas');
    probe.width = 2;
    probe.height = 2;
    const gl =
      (probe.getContext('webgl2') as WebGL2RenderingContext | null) ??
      (probe.getContext('webgl') as WebGLRenderingContext | null);
    if (!gl) {
      cachedGpuMaxDim = 4096;
      return cachedGpuMaxDim;
    }
    const vpDims = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as
      | Int32Array
      | number[]
      | null;
    const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number | null;
    const vpCap =
      vpDims && vpDims.length >= 2
        ? Math.min(Number(vpDims[0]) || 4096, Number(vpDims[1]) || 4096)
        : 4096;
    const texCap = Number.isFinite(maxTex) && (maxTex ?? 0) > 0 ? Number(maxTex) : 4096;
    const safeCap = clamp(Math.min(vpCap, texCap, 4096), 1024, 4096);
    // Explicitly release WebGL probe context
    const loseExt = gl.getExtension('WEBGL_lose_context');
    loseExt?.loseContext();
    cachedGpuMaxDim = safeCap;
    return safeCap;
  } catch {
    cachedGpuMaxDim = 4096;
    return cachedGpuMaxDim;
  }
}

/**
 * Computes GPU-safe poster dimensions for the requested aspect ratio and Pro/Free
 * tier, clamping proportionally against `MAX_VIEWPORT_DIMS` so aspect ratio is
 * preserved and Android WebView GPUs never OOM.
 */
export function computeSafePosterDimensions(
  aspect: PosterAspectId,
  isPro: boolean,
  maxGpuDim = querySafeWebGLMaxDimension()
): PosterDimensions {
  const spec = POSTER_ASPECTS[aspect] ?? POSTER_ASPECTS['3:4'];
  const targetW = isPro ? spec.proWidth : spec.freeWidth;
  const targetH = isPro ? spec.proHeight : spec.freeHeight;
  const safeLimit = clamp(
    Number.isFinite(maxGpuDim) ? Math.floor(maxGpuDim) : 4096,
    512,
    8192
  );

  const maxTarget = Math.max(targetW, targetH);
  if (maxTarget <= safeLimit) {
    return {
      width: targetW,
      height: targetH,
      tierLabel: isPro ? '4K' : 'HD',
      clampedByGpu: false,
    };
  }

  const scale = safeLimit / maxTarget;
  const width = Math.max(256, Math.round((targetW * scale) / 2) * 2);
  const height = Math.max(256, Math.round((targetH * scale) / 2) * 2);
  return {
    width,
    height,
    tierLabel: isPro ? '4K' : 'HD',
    clampedByGpu: true,
  };
}

function lngToMercX(lng: number): number {
  return (lng + 180) / 360;
}

function latToMercY(lat: number): number {
  const clamped = clamp(lat, -85.05112878, 85.05112878);
  const sin = Math.sin((clamped * Math.PI) / 180);
  return 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI);
}

function mercXToLng(mx: number): number {
  return mx * 360 - 180;
}

function mercYToLat(my: number): number {
  const n = Math.PI - 2 * Math.PI * clamp(my, 0, 1);
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}

/**
 * Computes a padded Web Mercator bounding box matching `mapAspectRatio` (`w/h`)
 * cleanly so trajectories sit framed inside the poster window with zero stretch.
 */
export function computePosterBoundingBox(
  routes: PosterRouteInput[],
  mapAspectRatio = 1,
  paddingRatio = 0.12
): PosterBounds {
  let west = Infinity;
  let east = -Infinity;
  let south = Infinity;
  let north = -Infinity;
  let count = 0;

  for (const r of routes) {
    for (const pt of r.points) {
      if (!Number.isFinite(pt.lat) || !Number.isFinite(pt.lng)) continue;
      if (pt.lng < west) west = pt.lng;
      if (pt.lng > east) east = pt.lng;
      if (pt.lat < south) south = pt.lat;
      if (pt.lat > north) north = pt.lat;
      count += 1;
    }
  }

  if (count === 0) {
    // Fallback: Prague Old Town
    west = 14.38;
    east = 14.48;
    south = 50.06;
    north = 50.11;
  }

  // Enforce a minimum geographic span (~1.2 km) for single-point / tight days
  const minSpanDeg = 0.012;
  if (east - west < minSpanDeg) {
    const mid = (west + east) / 2;
    west = mid - minSpanDeg / 2;
    east = mid + minSpanDeg / 2;
  }
  if (north - south < minSpanDeg * 0.7) {
    const mid = (south + north) / 2;
    south = mid - (minSpanDeg * 0.7) / 2;
    north = mid + (minSpanDeg * 0.7) / 2;
  }

  let minX = lngToMercX(west);
  let maxX = lngToMercX(east);
  let minY = latToMercY(north); // Web Mercator Y grows southward
  let maxY = latToMercY(south);

  const safePad = clamp(paddingRatio, 0.02, 0.45);
  const padX = (maxX - minX) * safePad;
  const padY = (maxY - minY) * safePad;
  minX -= padX;
  maxX += padX;
  minY -= padY;
  maxY += padY;

  const spanX = Math.max(1e-7, maxX - minX);
  const spanY = Math.max(1e-7, maxY - minY);
  const safeAspect = clamp(
    Number.isFinite(mapAspectRatio) && mapAspectRatio > 0 ? mapAspectRatio : 1,
    0.25,
    4
  );

  const currentAspect = spanX / spanY;
  if (currentAspect < safeAspect) {
    const targetSpanX = spanY * safeAspect;
    const extra = (targetSpanX - spanX) / 2;
    minX -= extra;
    maxX += extra;
  } else {
    const targetSpanY = spanX / safeAspect;
    const extra = (targetSpanY - spanY) / 2;
    minY -= extra;
    maxY += extra;
  }

  const finalWest = clamp(mercXToLng(minX), -180, 180);
  const finalEast = clamp(mercXToLng(maxX), -180, 180);
  const finalNorth = clamp(mercYToLat(minY), -85, 85);
  const finalSouth = clamp(mercYToLat(maxY), -85, 85);

  return {
    west: finalWest,
    south: finalSouth,
    east: finalEast,
    north: finalNorth,
    centerLat: (finalSouth + finalNorth) / 2,
    centerLng: (finalWest + finalEast) / 2,
    mercMinX: minX,
    mercMaxX: maxX,
    mercMinY: minY,
    mercMaxY: maxY,
  };
}

/**
 * Extracts compact poster route inputs & aggregated top stops from an array of
 * `Trip` records.
 */
export function buildPosterDatasetFromTrips(trips: Trip[]): {
  routes: PosterRouteInput[];
  stops: PosterStopMarker[];
  totalDistanceM: number;
  journeyCount: number;
} {
  const routes: PosterRouteInput[] = [];
  const stopMap = new Map<string, PosterStopMarker>();
  let totalDistanceM = 0;

  for (const trip of trips) {
    totalDistanceM += Math.max(0, trip.distanceM || 0);
    const wps = trip.waypoints;
    if (wps.length >= 2) {
      // Keep trajectories crisp while capping huge multi-year arrays gracefully
      const stride = Math.max(1, Math.floor(wps.length / 420));
      const pts: PosterRoutePoint[] = [];
      for (let i = 0; i < wps.length; i++) {
        if (i % stride === 0 || i === wps.length - 1) {
          pts.push({ lat: wps[i].lat, lng: wps[i].lng, mode: wps[i].mode });
        }
      }
      routes.push({ id: trip.id, points: pts });
    }

    for (const v of trip.visits) {
      const key = `${v.lat.toFixed(3)},${v.lng.toFixed(3)}`;
      const existing = stopMap.get(key);
      if (existing) {
        existing.visitCount += 1;
        if (
          existing.name === 'Visited Place' &&
          v.name &&
          v.name !== 'Visited Place'
        ) {
          existing.name = v.name;
        }
      } else {
        stopMap.set(key, {
          name: v.name || 'Visited Place',
          lat: v.lat,
          lng: v.lng,
          visitCount: 1,
        });
      }
    }
  }

  const stops = Array.from(stopMap.values())
    .sort((a, b) => b.visitCount - a.visitCount)
    .slice(0, 18);

  return {
    routes,
    stops,
    totalDistanceM,
    journeyCount: trips.length,
  };
}

function formatCoordEngraved(lat: number, lng: number): string {
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lng >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(4)}°${ns} · ${Math.abs(lng).toFixed(4)}°${ew}`;
}

async function loadCachedRasterTileImage(
  url: string
): Promise<ImageBitmap | HTMLImageElement | null> {
  if (typeof window === 'undefined') return null;
  try {
    let response: Response | undefined;
    if ('caches' in window) {
      const cache = await window.caches.open(TILE_CACHE_NAME);
      response = (await cache.match(url)) ?? undefined;
      if (!response) {
        const fetched = await fetch(url, { mode: 'cors' });
        if (fetched.ok) {
          void cache.put(url, fetched.clone()).catch(() => {});
          response = fetched;
        }
      }
    } else {
      const fetched = await fetch(url, { mode: 'cors' });
      if (fetched.ok) response = fetched;
    }
    if (!response) return null;
    const blob = await response.blob();
    if (typeof createImageBitmap === 'function') {
      return await createImageBitmap(blob);
    }
    return await new Promise<HTMLImageElement | null>((resolve) => {
      const img = new Image();
      const objUrl = URL.createObjectURL(blob);
      img.onload = () => {
        URL.revokeObjectURL(objUrl);
        resolve(img);
      };
      img.onerror = () => {
        URL.revokeObjectURL(objUrl);
        resolve(null);
      };
      img.src = objUrl;
    });
  } catch {
    return null;
  }
}

/**
 * Composites cached high-DPI raster map tiles into the poster map frame, then
 * applies the edition's architectural color grading veil.
 */
async function drawPosterMapTiles(
  ctx: CanvasRenderingContext2D,
  mapX: number,
  mapY: number,
  mapW: number,
  mapH: number,
  bounds: PosterBounds,
  edition: PosterEditionSpec
): Promise<number> {
  const spanX = Math.max(1e-7, bounds.mercMaxX - bounds.mercMinX);
  // Pick zoom so tiles render crisp at poster resolution without exceeding ~36 tiles
  const idealZoom = Math.log2(mapW / (spanX * 256));
  const z = clamp(Math.round(idealZoom), 4, 15);
  const n = Math.pow(2, z);

  const nw = lngLatToTile(bounds.west, bounds.north, z);
  const se = lngLatToTile(bounds.east, bounds.south, z);
  const minTx = Math.min(nw.x, se.x);
  const maxTx = Math.max(nw.x, se.x);
  const minTy = Math.max(0, Math.min(nw.y, se.y));
  const maxTy = Math.min(n - 1, Math.max(nw.y, se.y));

  // Cap total tile count for fast rendering on mobile
  const tileCount = (maxTx - minTx + 1) * (maxTy - minTy + 1);
  const effectiveZ = tileCount > 49 ? Math.max(4, z - 1) : z;
  const effN = Math.pow(2, effectiveZ);
  const effNw = lngLatToTile(bounds.west, bounds.north, effectiveZ);
  const effSe = lngLatToTile(bounds.east, bounds.south, effectiveZ);
  const eMinX = Math.min(effNw.x, effSe.x);
  const eMaxX = Math.max(effNw.x, effSe.x);
  const eMinY = Math.max(0, Math.min(effNw.y, effSe.y));
  const eMaxY = Math.min(effN - 1, Math.max(effNw.y, effSe.y));

  const template =
    edition.tileStyleHint === 'light'
      ? 'https://basemaps.cartocdn.com/light_nolabels/{z}/{x}/{y}@2x.png'
      : 'https://basemaps.cartocdn.com/dark_nolabels/{z}/{x}/{y}@2x.png';

  const jobs: Array<{ tx: number; ty: number; url: string }> = [];
  for (let tx = eMinX; tx <= eMaxX; tx++) {
    const wrappedX = ((tx % effN) + effN) % effN;
    for (let ty = eMinY; ty <= eMaxY; ty++) {
      const url = template
        .replace('{z}', String(effectiveZ))
        .replace('{x}', String(wrappedX))
        .replace('{y}', String(ty));
      jobs.push({ tx, ty, url });
    }
  }

  const images = await Promise.all(
    jobs.slice(0, 49).map(async (job) => ({
      ...job,
      img: await loadCachedRasterTileImage(job.url),
    }))
  );

  let composited = 0;
  const spanMercX = Math.max(1e-7, bounds.mercMaxX - bounds.mercMinX);
  const spanMercY = Math.max(1e-7, bounds.mercMaxY - bounds.mercMinY);

  for (const item of images) {
    if (!item.img) continue;
    const tMinX = item.tx / effN;
    const tMaxX = (item.tx + 1) / effN;
    const tMinY = item.ty / effN;
    const tMaxY = (item.ty + 1) / effN;

    const dx = mapX + ((tMinX - bounds.mercMinX) / spanMercX) * mapW;
    const dy = mapY + ((tMinY - bounds.mercMinY) / spanMercY) * mapH;
    const dw = ((tMaxX - tMinX) / spanMercX) * mapW;
    const dh = ((tMaxY - tMinY) / spanMercY) * mapH;

    ctx.drawImage(item.img, dx, dy, dw + 0.75, dh + 0.75);
    if ('close' in item.img && typeof item.img.close === 'function') {
      item.img.close();
    }
    composited += 1;
  }

  // Edition-matched architectural tint veil so tiles fuse into the museum paper
  ctx.fillStyle = edition.tileOverlayColor;
  ctx.globalAlpha = composited > 0 ? edition.tileOverlayAlpha : 0.15;
  ctx.fillRect(mapX, mapY, mapW, mapH);
  ctx.globalAlpha = 1;

  return composited;
}

/**
 * Museum-Grade High-Resolution Cartographic Poster Compositor.
 * Renders cached map tiles, frequency-weighted multi-pass vector trajectories
 * (ambient glow + crisp core ink), optional Stop Diorama markers, coordinate
 * graticules, and Swiss/architectural border framing.
 */
export async function renderCartographicPoster(
  canvas: HTMLCanvasElement,
  options: PosterRenderOptions
): Promise<PosterRenderMetrics> {
  const edition = resolvePosterEdition(options.edition);
  const safeDims = computeSafePosterDimensions(options.aspect, options.isPro);
  let width = safeDims.width;
  let height = safeDims.height;

  if (options.previewMaxDim && Math.max(width, height) > options.previewMaxDim) {
    const scale = options.previewMaxDim / Math.max(width, height);
    width = Math.max(240, Math.round(width * scale));
    height = Math.max(240, Math.round(height * scale));
  }

  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) {
    throw new Error('Unable to acquire 2D canvas context for Print Studio.');
  }

  const s = Math.min(width, height) / 1440; // High-DPI scale unit (1.0 @ HD, 2.0 @ 4K)

  // 1. Museum Archival Paper Background & Passe-Partout Border Matting
  ctx.fillStyle = edition.paperBg;
  ctx.fillRect(0, 0, width, height);

  const isWide = options.aspect === '16:9';
  const outerMargin = Math.round((isWide ? 64 : 84) * s);
  const footerHeight = Math.round((isWide ? 188 : 292) * s);
  const mapX = outerMargin;
  const mapY = outerMargin;
  const mapW = width - outerMargin * 2;
  const mapH = height - outerMargin * 2 - footerHeight;

  const bounds = computePosterBoundingBox(
    options.routes,
    mapW / Math.max(1, mapH),
    0.13
  );

  // Project lng/lat -> poster map pixel coordinates
  const spanMercX = Math.max(1e-7, bounds.mercMaxX - bounds.mercMinX);
  const spanMercY = Math.max(1e-7, bounds.mercMaxY - bounds.mercMinY);
  const project = (lng: number, lat: number): [number, number] => [
    mapX + ((lngToMercX(lng) - bounds.mercMinX) / spanMercX) * mapW,
    mapY + ((latToMercY(lat) - bounds.mercMinY) / spanMercY) * mapH,
  ];

  // 2. Clipped Map Window (Cached Tiles + Graticule + Multi-Pass Trajectories + Stops)
  ctx.save();
  ctx.beginPath();
  ctx.rect(mapX, mapY, mapW, mapH);
  ctx.clip();

  ctx.fillStyle = edition.mapBg;
  ctx.fillRect(mapX, mapY, mapW, mapH);

  let tilesComposited = 0;
  if (options.loadMapTiles !== false) {
    tilesComposited = await drawPosterMapTiles(
      ctx,
      mapX,
      mapY,
      mapW,
      mapH,
      bounds,
      edition
    );
  }

  // Optional Architectural Coordinate Grid
  if (options.showGridCoordinates) {
    const cols = isWide ? 8 : 6;
    const rows = isWide ? 5 : 7;
    ctx.strokeStyle = edition.gridColor;
    ctx.lineWidth = Math.max(1, 1.1 * s);
    ctx.beginPath();
    for (let c = 1; c < cols; c++) {
      const gx = mapX + (mapW * c) / cols;
      ctx.moveTo(gx, mapY);
      ctx.lineTo(gx, mapY + mapH);
    }
    for (let r = 1; r < rows; r++) {
      const gy = mapY + (mapH * r) / rows;
      ctx.moveTo(mapX, gy);
      ctx.lineTo(mapX + mapW, gy);
    }
    ctx.stroke();

    // Subtle drafting registration crosshairs at grid intersections
    const cross = 6 * s;
    ctx.beginPath();
    for (let c = 1; c < cols; c++) {
      const gx = mapX + (mapW * c) / cols;
      for (let r = 1; r < rows; r++) {
        const gy = mapY + (mapH * r) / rows;
        ctx.moveTo(gx - cross, gy);
        ctx.lineTo(gx + cross, gy);
        ctx.moveTo(gx, gy - cross);
        ctx.lineTo(gx, gy + cross);
      }
    }
    ctx.stroke();
  }

  // 3. Frequency-Weighted Spatial Binning (daily commute corridors shine brightest)
  const cellPx = Math.max(10, Math.round(20 * s));
  const cellCounts = new Map<string, number>();
  let maxFreq = 1;

  interface ProjectedSegment {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    mode: TransportMode;
    cellKey: string;
  }

  const segments: ProjectedSegment[] = [];
  for (const route of options.routes) {
    const pts = route.points;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      if (a.mode === 'STILL' && b.mode === 'STILL') continue;
      const [x0, y0] = project(a.lng, a.lat);
      const [x1, y1] = project(b.lng, b.lat);
      const dx = x1 - x0;
      const dy = y1 - y0;
      if (dx * dx + dy * dy < 0.25) continue;
      const cx = Math.floor(((x0 + x1) * 0.5) / cellPx);
      const cy = Math.floor(((y0 + y1) * 0.5) / cellPx);
      const cellKey = `${cx}:${cy}`;
      const nextCount = (cellCounts.get(cellKey) ?? 0) + 1;
      cellCounts.set(cellKey, nextCount);
      if (nextCount > maxFreq) maxFreq = nextCount;
      segments.push({ x0, y0, x1, y1, mode: a.mode, cellKey });
    }
  }

  const logMaxFreq = Math.log1p(maxFreq);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Pass 1: Optional Ambient Corridor Glow (weighted by visit frequency)
  if (options.showRouteGlow && segments.length > 0) {
    ctx.save();
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      const freq = cellCounts.get(seg.cellKey) ?? 1;
      const freqNorm = logMaxFreq > 0 ? Math.log1p(freq) / logMaxFreq : 0;
      const col = edition.modePalette[seg.mode] ?? MODE_COLORS[seg.mode];
      ctx.strokeStyle = col;
      ctx.globalAlpha = 0.1 + freqNorm * 0.22;
      ctx.lineWidth = (5.5 + freqNorm * 9.5) * s;
      ctx.beginPath();
      ctx.moveTo(seg.x0, seg.y0);
      ctx.lineTo(seg.x1, seg.y1);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Pass 2: Crisp Core Ink Strokes (weighted by visit frequency)
  if (segments.length > 0) {
    ctx.save();
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      const freq = cellCounts.get(seg.cellKey) ?? 1;
      const freqNorm = logMaxFreq > 0 ? Math.log1p(freq) / logMaxFreq : 0;
      const col = edition.modePalette[seg.mode] ?? MODE_COLORS[seg.mode];
      ctx.strokeStyle = col;
      ctx.globalAlpha = 0.52 + freqNorm * 0.48;
      ctx.lineWidth = (1.6 + freqNorm * 3.1) * s;
      ctx.beginPath();
      ctx.moveTo(seg.x0, seg.y0);
      ctx.lineTo(seg.x1, seg.y1);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Pass 3: Optional Stop Diorama Markers
  if (options.showStopMarkers && options.stops.length > 0) {
    ctx.save();
    const maxStops = Math.min(12, options.stops.length);
    for (let i = 0; i < maxStops; i++) {
      const stop = options.stops[i];
      const [sx, sy] = project(stop.lng, stop.lat);
      if (sx < mapX + 16 * s || sx > mapX + mapW - 16 * s) continue;
      if (sy < mapY + 16 * s || sy > mapY + mapH - 16 * s) continue;

      const isTop = i < 4;
      const outerR = (isTop ? 10.5 : 6.5) * s;
      const innerR = (isTop ? 4.6 : 3.2) * s;

      // Halo ring
      ctx.beginPath();
      ctx.arc(sx, sy, outerR, 0, Math.PI * 2);
      ctx.fillStyle = edition.glowColor;
      ctx.fill();

      // Core pin
      ctx.beginPath();
      ctx.arc(sx, sy, innerR, 0, Math.PI * 2);
      ctx.fillStyle = edition.stopFill;
      ctx.fill();
      ctx.strokeStyle = edition.stopStroke;
      ctx.lineWidth = Math.max(1, 1.6 * s);
      ctx.stroke();

      // Clean Swiss label for top 4 landmarks
      if (isTop && stop.name && stop.name !== 'Visited Place') {
        const label =
          stop.name.length > 22 ? `${stop.name.slice(0, 21)}…` : stop.name;
        ctx.font = `600 ${Math.round(15 * s)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        const tw = ctx.measureText(label).width;
        const padX = 8 * s;
        const boxH = 24 * s;
        const bx = clamp(
          sx + outerR + 6 * s,
          mapX + 12 * s,
          mapX + mapW - tw - padX * 2 - 12 * s
        );
        const by = clamp(
          sy - boxH / 2,
          mapY + 12 * s,
          mapY + mapH - boxH - 12 * s
        );
        ctx.fillStyle = edition.paperBg;
        ctx.globalAlpha = 0.86;
        ctx.fillRect(bx, by, tw + padX * 2, boxH);
        ctx.globalAlpha = 1;
        ctx.strokeStyle = edition.frameStroke;
        ctx.lineWidth = Math.max(1, s);
        ctx.strokeRect(bx, by, tw + padX * 2, boxH);
        ctx.fillStyle = edition.titleColor;
        ctx.textBaseline = 'middle';
        ctx.fillText(label, bx + padX, by + boxH / 2);
      }
    }
    ctx.restore();
  }

  ctx.restore(); // End clipped map window

  // 4. Crisp Architectural Double-Hairline Frame & Edge Coordinate Ticks
  ctx.strokeStyle = edition.frameStroke;
  ctx.lineWidth = Math.max(1.2, 2 * s);
  ctx.strokeRect(mapX, mapY, mapW, mapH);

  // Subtle outer archival trim rule
  const outerRuleInset = Math.round(outerMargin * 0.45);
  ctx.strokeStyle = edition.frameStroke;
  ctx.globalAlpha = 0.42;
  ctx.lineWidth = Math.max(1, 1.2 * s);
  ctx.strokeRect(
    outerRuleInset,
    outerRuleInset,
    width - outerRuleInset * 2,
    height - outerRuleInset * 2
  );
  ctx.globalAlpha = 1;

  if (options.showGridCoordinates) {
    ctx.font = `500 ${Math.round(13 * s)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    ctx.fillStyle = edition.metaColor;
    ctx.textBaseline = 'bottom';
    ctx.fillText(
      `${bounds.north.toFixed(3)}°N`,
      mapX,
      mapY - 10 * s
    );
    const eastLabel = `${bounds.east.toFixed(3)}°E`;
    const eastW = ctx.measureText(eastLabel).width;
    ctx.fillText(eastLabel, mapX + mapW - eastW, mapY - 10 * s);
  }

  // 5. Swiss / Architectural Engraved Typography Footer
  const footerTop = mapY + mapH + Math.round((isWide ? 36 : 54) * s);
  const titleText = (options.title || 'CHRONOMAP ARCHIVE').trim().toUpperCase();
  const subtitleText = (options.subtitle || edition.name).trim().toUpperCase();

  ctx.fillStyle = edition.accentColor;
  ctx.fillRect(mapX, footerTop, Math.round(44 * s), Math.round(4 * s));

  ctx.font = `700 ${Math.round((isWide ? 48 : 62) * s)}px -apple-system, BlinkMacSystemFont, "Helvetica Neue", "Segoe UI", sans-serif`;
  ctx.fillStyle = edition.titleColor;
  ctx.textBaseline = 'top';
  ctx.fillText(titleText, mapX, footerTop + Math.round(16 * s));

  ctx.font = `500 ${Math.round((isWide ? 18 : 22) * s)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  ctx.fillStyle = edition.subtitleColor;
  ctx.fillText(
    subtitleText,
    mapX,
    footerTop + Math.round((isWide ? 76 : 92) * s)
  );

  // Right-aligned live engraved museum colophon stats
  const statBlockY = footerTop + Math.round((isWide ? 16 : 24) * s);
  const distStr = formatDistance(options.totalDistanceM, options.units).toUpperCase();
  const journeysStr = `${options.journeyCount} ${options.journeyCount === 1 ? 'JOURNEY' : 'JOURNEYS'}`;
  const coordsStr = formatCoordEngraved(bounds.centerLat, bounds.centerLng);

  ctx.textAlign = 'right';
  ctx.font = `600 ${Math.round((isWide ? 24 : 30) * s)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  ctx.fillStyle = edition.titleColor;
  ctx.fillText(distStr, mapX + mapW, statBlockY);

  ctx.font = `500 ${Math.round((isWide ? 16 : 19) * s)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  ctx.fillStyle = edition.subtitleColor;
  ctx.fillText(
    `${journeysStr}  ·  ${edition.name.toUpperCase()}`,
    mapX + mapW,
    statBlockY + Math.round((isWide ? 34 : 42) * s)
  );

  ctx.font = `500 ${Math.round((isWide ? 14 : 17) * s)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  ctx.fillStyle = edition.metaColor;
  ctx.fillText(
    coordsStr,
    mapX + mapW,
    statBlockY + Math.round((isWide ? 60 : 74) * s)
  );
  ctx.textAlign = 'left';

  // Bottom engraved hairline & subtle imprint on Free tier
  const ruleY = height - outerMargin - Math.round(10 * s);
  ctx.strokeStyle = edition.frameStroke;
  ctx.globalAlpha = 0.55;
  ctx.lineWidth = Math.max(1, 1.2 * s);
  ctx.beginPath();
  ctx.moveTo(mapX, ruleY - Math.round(24 * s));
  ctx.lineTo(mapX + mapW, ruleY - Math.round(24 * s));
  ctx.stroke();
  ctx.globalAlpha = 1;

  ctx.font = `500 ${Math.round(14 * s)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  ctx.fillStyle = edition.metaColor;
  ctx.textBaseline = 'middle';
  ctx.fillText(
    `${width}×${height} ${safeDims.tierLabel} · ARCHIVAL PRINT`,
    mapX,
    ruleY - Math.round(6 * s)
  );

  if (!options.isPro) {
    const imprint = `CHRONOMAP ${APP_VERSION}`;
    ctx.textAlign = 'right';
    ctx.fillText(imprint, mapX + mapW, ruleY - Math.round(6 * s));
    ctx.textAlign = 'left';
  }

  return {
    width,
    height,
    bounds,
    tilesComposited,
    renderedSegments: segments.length,
    maxCorridorFrequency: maxFreq,
  };
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Failed to encode high-resolution PNG poster.'));
    }, 'image/png');
  });
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const res = typeof reader.result === 'string' ? reader.result : '';
      const idx = res.indexOf(',');
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = () => reject(new Error('Failed to encode PNG as base64.'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Native Android Save & Share:
 * 1. Capacitor Filesystem (`Pictures/ChronoMap/` or `Download/`) + Capacitor Share
 * 2. Web Share API (`navigator.share` with PNG file)
 * 3. Direct browser `<a download>` fallback
 */
export async function saveOrSharePosterPng(
  canvas: HTMLCanvasElement,
  fileName: string,
  title: string
): Promise<PosterSaveOutcome> {
  const safeFileName = fileName.toLowerCase().endsWith('.png')
    ? fileName
    : `${fileName}.png`;
  const blob = await canvasToPngBlob(canvas);

  const capPlugins = (
    globalThis as unknown as {
      Capacitor?: {
        isNativePlatform?: () => boolean;
        Plugins?: {
          Filesystem?: {
            writeFile?: (opts: {
              path: string;
              data: string;
              directory?: string;
              recursive?: boolean;
            }) => Promise<{ uri?: string }>;
          };
          Share?: {
            share?: (opts: {
              title?: string;
              text?: string;
              url?: string;
              files?: string[];
            }) => Promise<unknown>;
          };
        };
      };
    }
  ).Capacitor;

  if (
    capPlugins?.isNativePlatform?.() &&
    typeof capPlugins.Plugins?.Filesystem?.writeFile === 'function'
  ) {
    try {
      const b64 = await blobToBase64(blob);
      let savedUri: string | undefined;
      try {
        const res = await capPlugins.Plugins.Filesystem.writeFile({
          path: `Pictures/ChronoMap/${safeFileName}`,
          data: b64,
          directory: 'EXTERNAL_STORAGE',
          recursive: true,
        });
        savedUri = res?.uri;
      } catch {
        const res = await capPlugins.Plugins.Filesystem.writeFile({
          path: `ChronoMap/${safeFileName}`,
          data: b64,
          directory: 'DOCUMENTS',
          recursive: true,
        });
        savedUri = res?.uri;
      }

      if (savedUri && typeof capPlugins.Plugins?.Share?.share === 'function') {
        try {
          await capPlugins.Plugins.Share.share({
            title: `ChronoMap Print · ${title}`,
            text: title,
            url: savedUri,
            files: [savedUri],
          });
          return 'shared';
        } catch {
          return 'filesystem';
        }
      }
      return 'filesystem';
    } catch {
      // Fall through to Web Share / browser download
    }
  }

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      const file = new File([blob], safeFileName, { type: 'image/png' });
      const canShare =
        typeof navigator.canShare === 'function'
          ? navigator.canShare({ files: [file] })
          : false;
      if (canShare) {
        await navigator.share({
          title: `ChronoMap Print · ${title}`,
          text: `${title} — Archival Cartographic Print`,
          files: [file],
        });
        return 'shared';
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return 'cancelled';
      }
    }
  }

  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = safeFileName;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
  return 'downloaded';
}
