import type * as maplibregl from 'maplibre-gl';
import type { PlaceCategoryId, PlaceVisit, Trip } from '../types/timeline';
import { inferPlaceCategory } from '../components/StopDioramaOverlay';
import { getCoordKey, resolveVisitDisplayName } from '../utils/geocoder';
import { haversineMeters } from '../utils/geo';

export const STOP_LABELS_SOURCE_ID = 'chronomap-stop-3d-source';
export const STOP_LABELS_LAYER_ID = 'chronomap-stop-3d-labels';
export const STOP_ANCHORS_LAYER_ID = 'chronomap-stop-anchors';
export const STOP_ANCHOR_RINGS_LAYER_ID = 'chronomap-stop-anchor-rings';
export const STOP_SPRITE_PREFIX = 'chronomap-stop-pill:';
export const DEFAULT_STOP_ROOFTOP_HEIGHT_M = 26;
export const STOP_SPRITE_PIXEL_RATIO = 2;
export const STOP_APPROACH_RADIUS_M = 180;
const NO_ACTIVE_STOP_SENTINEL = '__none__';

/**
 * Resolves the SINGLE stop eligible to display a floating rooftop pill (v4.1.0):
 * 1) User-tapped/inspected stop (`inspectedVisitId`) takes top priority.
 * 2) Otherwise, the currently dwelled stop (`activeVisitId`).
 * 3) Otherwise, the single nearest stop within `180m` (`STOP_APPROACH_RADIUS_M`).
 * Returns `null` when cruising between stops so the skyline stays calm & uncluttered.
 */
export function resolveFocusedStopVisitId(
  visits: readonly PlaceVisit[],
  frameLat: number,
  frameLng: number,
  activeVisitId: string | null,
  inspectedVisitId: string | null,
  approachRadiusM = STOP_APPROACH_RADIUS_M
): string | null {
  if (inspectedVisitId) return inspectedVisitId;
  if (activeVisitId) return activeVisitId;
  if (!visits || visits.length === 0) return null;
  if (!Number.isFinite(frameLat) || !Number.isFinite(frameLng)) return null;

  let bestId: string | null = null;
  let bestDist = approachRadiusM;
  for (let i = 0; i < visits.length; i++) {
    const v = visits[i];
    if (!Number.isFinite(v.lat) || !Number.isFinite(v.lng)) continue;
    const d = haversineMeters(frameLat, frameLng, v.lat, v.lng);
    if (d <= bestDist) {
      bestDist = d;
      bestId = v.id;
    }
  }
  return bestId;
}

export function buildSingleFocusStopFilter(
  focusedVisitId: string | null
): maplibregl.FilterSpecification {
  return [
    '==',
    ['get', 'visitId'],
    focusedVisitId ?? NO_ACTIVE_STOP_SENTINEL,
  ] as maplibregl.FilterSpecification;
}

export interface StopPillSpec {
  spriteId: string;
  visitId: string;
  displayName: string;
  category: PlaceCategoryId;
  totalVisits: number;
  rooftopHeight: number;
}

export interface StopPillDimensions {
  logicalWidth: number;
  logicalHeight: number;
  pixelWidth: number;
  pixelHeight: number;
  pixelRatio: number;
  pillHeight: number;
  caretHeight: number;
  truncatedTitle: string;
  streakText: string | null;
}

export interface BakedStopSprite {
  width: number;
  height: number;
  data: Uint8Array | Uint8ClampedArray;
  pixelRatio: number;
}

/**
 * Pure MapLibre v6 layout expression for `symbol-height-offset`:
 * - In `3D City` mode: `['coalesce', ['get', 'rooftopHeight'], 26]` (elevated cleanly above roofs)
 * - In `2D Flat` mode: `0` (anchored flush at street level)
 */
export function buildStopHeightOffsetExpression(
  enable3D: boolean
): number | maplibregl.ExpressionSpecification {
  if (!enable3D) return 0;
  return [
    'coalesce',
    ['get', 'rooftopHeight'],
    DEFAULT_STOP_ROOFTOP_HEIGHT_M,
  ] as maplibregl.ExpressionSpecification;
}

/**
 * Builds a deterministic, collision-free style image ID for a stop pill sprite.
 */
export function buildStopSpriteId(
  tripId: string,
  visitId: string,
  displayName: string,
  category: PlaceCategoryId,
  totalVisits: number
): string {
  const sig = `${displayName}|${category}|${totalVisits}`;
  let hash = 2166136261;
  for (let i = 0; i < sig.length; i++) {
    hash ^= sig.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${STOP_SPRITE_PREFIX}${tripId}:${visitId}:${(hash >>> 0).toString(36)}`;
}

/**
 * Estimates crisp obsidian pill logical & HiDPI pixel dimensions cleanly in
 * both browser Canvas2D and headless Node test environments.
 */
export function estimateStopPillDimensions(
  displayName: string,
  totalVisits: number,
  pixelRatio = STOP_SPRITE_PIXEL_RATIO
): StopPillDimensions {
  const raw = (displayName || 'Stop').trim() || 'Stop';
  const truncatedTitle = raw.length > 22 ? `${raw.slice(0, 21).trimEnd()}…` : raw;
  const streakText = totalVisits > 1 ? `${totalVisits}×` : null;

  const leftPad = 10;
  const iconBox = 18;
  const iconGap = 7;
  const approxTitleW = Math.ceil(truncatedTitle.length * 6.8);
  const streakW = streakText ? 8 + Math.ceil(streakText.length * 6.2) + 10 : 0;
  const rightPad = 10;

  const logicalWidth = Math.min(
    228,
    Math.max(84, leftPad + iconBox + iconGap + approxTitleW + streakW + rightPad)
  );
  const pillHeight = 30;
  const caretHeight = 5;
  const logicalHeight = pillHeight + caretHeight + 2;

  return {
    logicalWidth,
    logicalHeight,
    pixelWidth: Math.round(logicalWidth * pixelRatio),
    pixelHeight: Math.round(logicalHeight * pixelRatio),
    pixelRatio,
    pillHeight,
    caretHeight,
    truncatedTitle,
    streakText,
  };
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

/**
 * Draws clean 1.5px-stroke Lucide-style vector category glyphs directly onto
 * the offscreen canvas (zero emojis, crisp HiDPI geometry).
 */
function drawCategoryGlyphOnCanvas(
  ctx: CanvasRenderingContext2D,
  category: PlaceCategoryId,
  cx: number,
  cy: number
): void {
  ctx.save();
  ctx.strokeStyle = '#38BDF8';
  ctx.lineWidth = 1.45;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  switch (category) {
    case 'home': {
      ctx.beginPath();
      ctx.moveTo(cx - 5.2, cy - 0.5);
      ctx.lineTo(cx, cy - 5.0);
      ctx.lineTo(cx + 5.2, cy - 0.5);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx - 3.8, cy - 1.2);
      ctx.lineTo(cx - 3.8, cy + 4.4);
      ctx.lineTo(cx + 3.8, cy + 4.4);
      ctx.lineTo(cx + 3.8, cy - 1.2);
      ctx.stroke();
      break;
    }
    case 'work': {
      ctx.strokeRect(cx - 4.8, cy - 2.4, 9.6, 6.8);
      ctx.beginPath();
      ctx.moveTo(cx - 2.2, cy - 2.4);
      ctx.lineTo(cx - 2.2, cy - 4.4);
      ctx.lineTo(cx + 2.2, cy - 4.4);
      ctx.lineTo(cx + 2.2, cy - 2.4);
      ctx.stroke();
      break;
    }
    case 'cafe': {
      ctx.beginPath();
      ctx.moveTo(cx - 4.4, cy - 2.0);
      ctx.lineTo(cx + 2.6, cy - 2.0);
      ctx.lineTo(cx + 2.6, cy + 2.4);
      ctx.arc(cx - 0.9, cy + 2.4, 3.5, 0, Math.PI, false);
      ctx.closePath();
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx + 2.8, cy + 0.2, 2.0, -Math.PI / 2, Math.PI / 2, false);
      ctx.stroke();
      break;
    }
    case 'transit': {
      drawRoundedRectPath(ctx, cx - 3.8, cy - 4.6, 7.6, 8.2, 2.0);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx - 3.6, cy - 0.6);
      ctx.lineTo(cx + 3.6, cy - 0.6);
      ctx.moveTo(cx - 2.2, cy + 3.6);
      ctx.lineTo(cx - 3.4, cy + 5.2);
      ctx.moveTo(cx + 2.2, cy + 3.6);
      ctx.lineTo(cx + 3.4, cy + 5.2);
      ctx.stroke();
      break;
    }
    case 'landmark':
    default: {
      ctx.beginPath();
      ctx.moveTo(cx - 5.0, cy - 1.6);
      ctx.lineTo(cx, cy - 5.0);
      ctx.lineTo(cx + 5.0, cy - 1.6);
      ctx.closePath();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx - 3.4, cy - 1.6);
      ctx.lineTo(cx - 3.4, cy + 3.6);
      ctx.moveTo(cx, cy - 1.6);
      ctx.lineTo(cx, cy + 3.6);
      ctx.moveTo(cx + 3.4, cy - 1.6);
      ctx.lineTo(cx + 3.4, cy + 3.6);
      ctx.moveTo(cx - 5.0, cy + 3.8);
      ctx.lineTo(cx + 5.0, cy + 3.8);
      ctx.stroke();
      break;
    }
  }
  ctx.restore();
}

/**
 * Renders a crisp HiDPI (`pixelRatio: 2`) Senior-Obsidian pill sprite on an
 * offscreen `<canvas>` for GPU MapLibre symbol rendering (zero emojis, zero
 * neon glow, hairline `1px` border). Falls back to a valid RGBA buffer in
 * headless Node test environments without Canvas2D.
 */
export function bakeStopPillSprite(spec: StopPillSpec): BakedStopSprite {
  const dims = estimateStopPillDimensions(
    spec.displayName,
    spec.totalVisits,
    STOP_SPRITE_PIXEL_RATIO
  );

  if (typeof document === 'undefined') {
    return {
      width: dims.pixelWidth,
      height: dims.pixelHeight,
      data: new Uint8Array(dims.pixelWidth * dims.pixelHeight * 4),
      pixelRatio: dims.pixelRatio,
    };
  }

  const canvas = document.createElement('canvas');
  canvas.width = dims.pixelWidth;
  canvas.height = dims.pixelHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return {
      width: dims.pixelWidth,
      height: dims.pixelHeight,
      data: new Uint8Array(dims.pixelWidth * dims.pixelHeight * 4),
      pixelRatio: dims.pixelRatio,
    };
  }

  const dpr = dims.pixelRatio;
  ctx.scale(dpr, dpr);

  // Measure real text width to fit pill tightly without clipping
  ctx.font = '600 12px -apple-system, BlinkMacSystemFont, "Inter", system-ui, sans-serif';
  const titleMetrics = ctx.measureText(dims.truncatedTitle);
  const actualTitleW = Math.ceil(titleMetrics.width);

  let streakChipW = 0;
  if (dims.streakText) {
    ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    streakChipW = Math.ceil(ctx.measureText(dims.streakText).width) + 10;
  }

  const pillW = Math.min(
    dims.logicalWidth - 2,
    Math.max(76, 10 + 18 + 7 + actualTitleW + (streakChipW > 0 ? 7 + streakChipW : 0) + 10)
  );
  const pillX = Math.round((dims.logicalWidth - pillW) / 2);
  const pillY = 1;
  const pillH = dims.pillHeight;
  const radius = 9;

  // Obsidian card surface (#111317 @ 94%) + subtle hairline border
  drawRoundedRectPath(ctx, pillX, pillY, pillW, pillH, radius);
  ctx.fillStyle = 'rgba(17, 19, 23, 0.94)';
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.stroke();

  // Subtle downward pointer caret toward street ground-anchor dot
  const midX = dims.logicalWidth / 2;
  const caretTopY = pillY + pillH - 0.5;
  ctx.beginPath();
  ctx.moveTo(midX - 4.5, caretTopY);
  ctx.lineTo(midX, caretTopY + dims.caretHeight);
  ctx.lineTo(midX + 4.5, caretTopY);
  ctx.closePath();
  ctx.fillStyle = 'rgba(17, 19, 23, 0.94)';
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(midX - 4.5, caretTopY);
  ctx.lineTo(midX, caretTopY + dims.caretHeight);
  ctx.lineTo(midX + 4.5, caretTopY);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Category glyph badge container
  const iconX = pillX + 9;
  const iconY = pillY + 6;
  drawRoundedRectPath(ctx, iconX, iconY, 18, 18, 5);
  ctx.fillStyle = '#181B20';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.lineWidth = 0.8;
  ctx.stroke();
  drawCategoryGlyphOnCanvas(ctx, spec.category, iconX + 9, iconY + 9);

  // Crisp alabaster place title
  const textX = iconX + 18 + 7;
  const maxTextW = pillW - (textX - pillX) - (streakChipW > 0 ? streakChipW + 14 : 9);
  ctx.font = '600 12px -apple-system, BlinkMacSystemFont, "Inter", system-ui, sans-serif';
  ctx.fillStyle = '#F4F5F7';
  ctx.textBaseline = 'middle';
  ctx.fillText(dims.truncatedTitle, textX, pillY + pillH / 2 + 0.5, Math.max(24, maxTextW));

  // Optional visit-streak count pill (e.g., 14×)
  if (dims.streakText && streakChipW > 0) {
    const chipX = pillX + pillW - streakChipW - 7;
    const chipY = pillY + 7;
    const chipH = 16;
    drawRoundedRectPath(ctx, chipX, chipY, streakChipW, chipH, 4.5);
    ctx.fillStyle = '#181B20';
    ctx.fill();
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.28)';
    ctx.lineWidth = 0.8;
    ctx.stroke();

    ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = '#38BDF8';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(dims.streakText, chipX + streakChipW / 2, chipY + chipH / 2 + 0.5);
  }

  const imageData = ctx.getImageData(0, 0, dims.pixelWidth, dims.pixelHeight);
  return {
    width: imageData.width,
    height: imageData.height,
    data: imageData.data,
    pixelRatio: dims.pixelRatio,
  };
}

export interface BuildStopsGeoJsonOptions {
  tripId: string;
  nicknames: Record<string, string>;
  placeCategories: Record<string, PlaceCategoryId>;
  geocodeCache: Record<string, string>;
}

/**
 * Builds the static GeoJSON FeatureCollection and matching `StopPillSpec` list
 * for a day's stops. Updated ONLY when a trip loads or a stop is renamed —
 * NEVER inside `requestAnimationFrame`.
 */
export function buildStopsGeoJsonAndSpecs(
  visits: PlaceVisit[],
  options: BuildStopsGeoJsonOptions
): {
  geojson: GeoJSON.FeatureCollection;
  specs: StopPillSpec[];
} {
  const specs: StopPillSpec[] = [];
  const features: GeoJSON.Feature[] = [];

  for (let i = 0; i < visits.length; i++) {
    const visit = visits[i];
    if (!Number.isFinite(visit.lat) || !Number.isFinite(visit.lng)) continue;

    const coordKey = getCoordKey(visit.lat, visit.lng);
    const displayName = resolveVisitDisplayName(
      visit,
      options.nicknames,
      options.geocodeCache
    );
    const category = inferPlaceCategory(visit, options.placeCategories[coordKey]);
    const totalVisits = visit.intelligence?.totalVisits ?? 1;
    // Slightly stagger taller elevation for major hubs so rooftop pills sit cleanly above buildings
    const rooftopHeight =
      visit.dwellDurationMs >= 30 * 60_000 || totalVisits >= 5
        ? 30
        : DEFAULT_STOP_ROOFTOP_HEIGHT_M;
    const spriteId = buildStopSpriteId(
      options.tripId,
      visit.id,
      displayName,
      category,
      totalVisits
    );

    specs.push({
      spriteId,
      visitId: visit.id,
      displayName,
      category,
      totalVisits,
      rooftopHeight,
    });

    features.push({
      type: 'Feature',
      id: i,
      geometry: {
        type: 'Point',
        coordinates: [visit.lng, visit.lat],
      },
      properties: {
        visitId: visit.id,
        spriteId,
        displayName,
        category,
        rooftopHeight,
        totalVisits,
        dwellDurationMs: visit.dwellDurationMs,
        startTimeMs: visit.startTimeMs,
        endTimeMs: visit.endTimeMs,
        lat: visit.lat,
        lng: visit.lng,
        roleBadge: visit.intelligence?.roleBadge ?? '',
      },
    });
  }

  return {
    geojson: {
      type: 'FeatureCollection',
      features,
    },
    specs,
  };
}

/**
 * Safely reads a GeoJSON feature property that in MapLibre v6 is returned
 * directly as a JS value/object (or stringified in legacy mocks).
 */
export function parseFeaturePropertySafe<T>(val: unknown): T | null {
  if (val === undefined || val === null) return null;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        return JSON.parse(trimmed) as T;
      } catch {
        return val as unknown as T;
      }
    }
    return val as unknown as T;
  }
  return val as T;
}

/**
 * Stateful lifecycle controller for native GPU 3D rooftop stop labels
 * (`chronomap-stop-3d-labels` + `chronomap-stop-anchors`), canvas-baked sprite
 * registration, MapLibre v6 `setMissingStyleImageResolver`, and stale sprite cleanup.
 */
export class StopLabelsManager {
  private registeredSpriteIds = new Set<string>();
  private specBySpriteId = new Map<string, StopPillSpec>();
  private currentTripId: string | null = null;
  private focusedVisitId: string | null = null;
  private filterInitialized = false;

  /**
   * Registers MapLibre v6's `setMissingStyleImageResolver` so any stop pill
   * sprite requested by the style is baked on-demand with zero `styleimagemissing`
   * event listeners.
   */
  public attachResolver(map: maplibregl.Map): void {
    if (typeof map.setMissingStyleImageResolver !== 'function') return;
    map.setMissingStyleImageResolver((id: string) => {
      if (!id.startsWith(STOP_SPRITE_PREFIX)) return;
      const spec = this.specBySpriteId.get(id);
      if (!spec) return;
      this.registerSprite(map, spec);
    });
  }

  private registerSprite(map: maplibregl.Map, spec: StopPillSpec): void {
    if (typeof map.hasImage === 'function' && map.hasImage(spec.spriteId)) {
      this.registeredSpriteIds.add(spec.spriteId);
      return;
    }
    if (typeof map.addImage !== 'function') return;
    const baked = bakeStopPillSprite(spec);
    try {
      map.addImage(
        spec.spriteId,
        {
          width: baked.width,
          height: baked.height,
          data: baked.data,
        },
        { pixelRatio: baked.pixelRatio }
      );
      this.registeredSpriteIds.add(spec.spriteId);
    } catch {
      // Ignore duplicate or style-transition image registration errors
    }
  }

  /**
   * Ensures the static GeoJSON source, ground-anchor dot layer, and native GPU
   * 3D rooftop `symbol` layer exist in the active MapLibre v6 style.
   */
  public ensureLayers(
    map: maplibregl.Map,
    options: { enable3D: boolean; showLabels: boolean; showAnchors: boolean }
  ): void {
    if (!map.getSource(STOP_LABELS_SOURCE_ID)) {
      map.addSource(STOP_LABELS_SOURCE_ID, {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
    }

    if (!map.getLayer(STOP_ANCHOR_RINGS_LAYER_ID)) {
      map.addLayer({
        id: STOP_ANCHOR_RINGS_LAYER_ID,
        type: 'circle',
        source: STOP_LABELS_SOURCE_ID,
        layout: {
          visibility: options.showAnchors ? 'visible' : 'none',
        },
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 5.0, 14, 7.5, 17, 10.0],
          'circle-color': 'rgba(56, 189, 248, 0.12)',
          'circle-stroke-color': 'rgba(244, 245, 247, 0.55)',
          'circle-stroke-width': 1.1,
          'circle-opacity': 0.9,
          'circle-pitch-alignment': 'map',
        },
      });
    }

    if (!map.getLayer(STOP_ANCHORS_LAYER_ID)) {
      map.addLayer({
        id: STOP_ANCHORS_LAYER_ID,
        type: 'circle',
        source: STOP_LABELS_SOURCE_ID,
        layout: {
          visibility: options.showAnchors ? 'visible' : 'none',
        },
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 2.2, 14, 3.2, 17, 4.2],
          'circle-color': '#F4F5F7',
          'circle-stroke-color': '#38BDF8',
          'circle-stroke-width': 1.4,
          'circle-opacity': 0.95,
          'circle-pitch-alignment': 'map',
        },
      });
    }

    if (!map.getLayer(STOP_LABELS_LAYER_ID)) {
      const symbolLayerSpec = {
        id: STOP_LABELS_LAYER_ID,
        type: 'symbol' as const,
        source: STOP_LABELS_SOURCE_ID,
        filter: buildSingleFocusStopFilter(this.focusedVisitId),
        layout: {
          visibility: options.showLabels ? 'visible' : 'none',
          'icon-image': ['get', 'spriteId'],
          'icon-anchor': 'bottom',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          'icon-padding': 4,
          'icon-size': 1,
          'symbol-height-offset': buildStopHeightOffsetExpression(options.enable3D),
          'symbol-height-anchor': 'ground',
        },
        paint: {
          'icon-opacity': 0.98,
        },
      };
      map.addLayer(symbolLayerSpec as unknown as maplibregl.AddLayerObject);
      this.filterInitialized = true;
    }
  }

  /**
   * Syncs a day's stops onto the static GeoJSON source and bakes/prunes sprites.
   * Called ONLY on day load, style reload, or stop rename (NEVER in RAF).
   */
  public syncTripStops(
    map: maplibregl.Map,
    trip: Trip | null,
    options: {
      nicknames: Record<string, string>;
      placeCategories: Record<string, PlaceCategoryId>;
      geocodeCache: Record<string, string>;
      enable3D: boolean;
      showLabels: boolean;
      showAnchors: boolean;
    }
  ): number {
    this.ensureLayers(map, {
      enable3D: options.enable3D,
      showLabels: options.showLabels,
      showAnchors: options.showAnchors,
    });

    const source = map.getSource(STOP_LABELS_SOURCE_ID) as
      | maplibregl.GeoJSONSource
      | undefined;

    if (!trip || trip.visits.length === 0) {
      this.cleanupSprites(map);
      this.currentTripId = null;
      source?.setData({ type: 'FeatureCollection', features: [] });
      return 0;
    }

    const { geojson, specs } = buildStopsGeoJsonAndSpecs(trip.visits, {
      tripId: trip.id,
      nicknames: options.nicknames,
      placeCategories: options.placeCategories,
      geocodeCache: options.geocodeCache,
    });

    const nextIds = new Set<string>();
    this.specBySpriteId.clear();
    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i];
      nextIds.add(spec.spriteId);
      this.specBySpriteId.set(spec.spriteId, spec);
      this.registerSprite(map, spec);
    }

    // Remove stale sprites from previous day or renamed stop
    for (const oldId of Array.from(this.registeredSpriteIds)) {
      if (!nextIds.has(oldId)) {
        this.removeSpriteSafe(map, oldId);
      }
    }

    this.currentTripId = trip.id;
    source?.setData(geojson);
    this.updateModeAndVisibility(map, {
      enable3D: options.enable3D,
      showLabels: options.showLabels,
      showAnchors: options.showAnchors,
    });
    this.setFocusedStopId(map, this.focusedVisitId, true);
    return specs.length;
  }

  /**
   * Shows at most ONE floating stop label pill (for the currently approached/dwelled
   * or user-tapped stop) using a lightweight MapLibre filter — ZERO `setData()` calls!
   */
  public setFocusedStopId(
    map: maplibregl.Map,
    visitId: string | null,
    force = false
  ): void {
    const normalized = visitId && visitId.length > 0 ? visitId : null;
    if (!force && this.filterInitialized && this.focusedVisitId === normalized) {
      return;
    }
    this.focusedVisitId = normalized;
    this.filterInitialized = true;
    if (!map.getLayer(STOP_LABELS_LAYER_ID) || typeof map.setFilter !== 'function') {
      return;
    }
    try {
      map.setFilter(
        STOP_LABELS_LAYER_ID,
        buildSingleFocusStopFilter(normalized)
      );
    } catch {
      // Ignore transient style errors
    }
  }

  public getFocusedStopId(): string | null {
    return this.focusedVisitId;
  }

  /**
   * Updates `symbol-height-offset` (`26m+` in 3D vs `0` in 2D Flat) and layer
   * visibility cleanly without re-baking any sprites.
   */
  public updateModeAndVisibility(
    map: maplibregl.Map,
    options: { enable3D: boolean; showLabels: boolean; showAnchors: boolean }
  ): void {
    for (const anchorId of [STOP_ANCHOR_RINGS_LAYER_ID, STOP_ANCHORS_LAYER_ID]) {
      if (map.getLayer(anchorId)) {
        try {
          map.setLayoutProperty(
            anchorId,
            'visibility',
            options.showAnchors ? 'visible' : 'none'
          );
        } catch {
          // Ignore transient style errors
        }
      }
    }
    if (map.getLayer(STOP_LABELS_LAYER_ID)) {
      try {
        map.setLayoutProperty(
          STOP_LABELS_LAYER_ID,
          'visibility',
          options.showLabels ? 'visible' : 'none'
        );
        map.setLayoutProperty(
          STOP_LABELS_LAYER_ID,
          'symbol-height-offset' as never,
          buildStopHeightOffsetExpression(options.enable3D) as never
        );
      } catch {
        // Ignore environments without symbol-height-offset
      }
    }
  }

  /**
   * Clears all tracked stop sprites from the MapLibre style atlas cleanly.
   */
  public cleanupSprites(map: maplibregl.Map): void {
    for (const id of Array.from(this.registeredSpriteIds)) {
      this.removeSpriteSafe(map, id);
    }
    this.specBySpriteId.clear();
  }

  public getRegisteredSpriteCount(): number {
    return this.registeredSpriteIds.size;
  }

  public getCurrentTripId(): string | null {
    return this.currentTripId;
  }

  private removeSpriteSafe(map: maplibregl.Map, id: string): void {
    this.registeredSpriteIds.delete(id);
    try {
      if (typeof map.hasImage === 'function' && map.hasImage(id)) {
        map.removeImage(id);
      }
    } catch {
      // Ignore if map/style is already torn down
    }
  }
}
