import { type MutableRefObject, useCallback, useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import type { AnimationController } from '../engine/animationController';
import {
  FLIGHT_ARC_LAYER_ID,
  FlightArcWebGLLayer,
} from '../engine/flightArcLayer';
import {
  CAMERA_PITCH_SMOOTH_TIME_SEC,
  CAMERA_ZOOM_SMOOTH_TIME_SEC,
  computeLookAheadMeters,
  computeSpeedBreathingTargets,
  createSpringCameraState,
  offsetLatLngMeters,
  resolveStabilizedCameraTargetsInPlace,
  stepAngleSpringInPlace,
  stepCriticalSpringInPlace,
  type FlightCameraContext,
  type StabilizedCameraTarget,
} from '../engine/springCamera';
import type {
  AppSettings,
  CameraMode,
  CorridorStagingState,
  DeterministicCameraConfig,
  GraphicsSettings,
  MapCanvasRenderHandle,
  MapStyleId,
  PhotoBurstStack,
  PlaceVisit,
  RenderAspectRatio,
  RenderResolutionTier,
  SeasonId,
  SeasonOverride,
  TelemetryFrame,
  TransportMode,
  Trip,
} from '../types/timeline';
import { sanitizeSettingsForEntitlement } from '../utils/entitlements';
import { formatClock, formatDuration } from '../utils/format';
import { resolveVisitDisplayName } from '../utils/geocoder';
import { clamp, haversineMeters, MODE_COLORS } from '../utils/geo';
import { triggerSegmentPulse, triggerSuccessPulse } from '../utils/haptics';
import { buildCometGradientExpression } from '../utils/lineGradient';
import {
  blendHexColor,
  buildSeasonalMicroPropsGeoJson,
  computeSeasonState,
  SEASON_PALETTES,
  type SeasonState,
} from '../utils/seasons';
import { ACCENT_THEMES } from '../utils/settings';
import { playArrivalChime } from '../utils/soundEngine';
import {
  computeSolarAtmosphere,
  computeSolarState,
  computeValleyMistFactor,
  resolveEffectiveMapStyle,
  type SolarAtmosphere,
} from '../utils/solar';

const CARTO_DARK_STYLE =
  'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json';

const DAYLIGHT_3D_STYLE = 'https://tiles.openfreemap.org/styles/liberty';

const SATELLITE_HYBRID_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {
    'esri-world-imagery': {
      type: 'raster',
      tiles: [
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      ],
      tileSize: 256,
      maxzoom: 17,
      attribution: 'Esri, Maxar, Earthstar Geographics',
    },
    'carto-voyager-labels': {
      type: 'raster',
      tiles: [
        'https://basemaps.cartocdn.com/rastertiles/voyager_only_labels/{z}/{x}/{y}@2x.png',
      ],
      tileSize: 256,
      maxzoom: 18,
      attribution: '© CARTO, © OpenStreetMap contributors',
    },
  },
  layers: [
    {
      id: 'satellite-ocean-bg',
      type: 'background',
      paint: {
        'background-color': '#0B1320',
      },
    },
    {
      id: 'esri-world-imagery-layer',
      type: 'raster',
      source: 'esri-world-imagery',
    },
    {
      id: 'carto-voyager-labels-layer',
      type: 'raster',
      source: 'carto-voyager-labels',
      paint: {
        'raster-opacity': 0.88,
      },
    },
  ],
};

const EMPTY_FC: GeoJSON.FeatureCollection = {
  type: 'FeatureCollection',
  features: [],
};

const STAGING_TIMEOUT_MS = 1500;
const CORRIDOR_PREWARM_CAP_MS = 2400;
const CORRIDOR_PREWARM_ZOOM = 14.5;
const CORRIDOR_PREWARM_CHECKPOINTS = 6;

function build3DBuildingOpacityRamp(
  peakOpacity: number
): maplibregl.ExpressionSpecification {
  return [
    'interpolate',
    ['linear'],
    ['zoom'],
    12.2,
    0,
    13.0,
    Number(clamp(peakOpacity, 0, 1).toFixed(3)),
  ] as maplibregl.ExpressionSpecification;
}

function waitForMapEventOrTimeout(
  map: maplibregl.Map,
  eventName: 'idle' | 'style.load',
  timeoutMs: number
): Promise<void> {
  if (eventName === 'style.load' && map.isStyleLoaded()) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timerId);
      map.off(eventName, done);
      resolve();
    };
    const timerId = window.setTimeout(done, timeoutMs);
    map.once(eventName, done);
  });
}

function getMapStyleSource(
  styleId: MapStyleId
): string | maplibregl.StyleSpecification {
  switch (styleId) {
    case 'SATELLITE':
      return SATELLITE_HYBRID_STYLE;
    case 'DAYLIGHT':
    case 'DYNAMIC':
    case 'clay':
      return DAYLIGHT_3D_STYLE;
    case 'lidar':
    case 'DARK':
    default:
      return CARTO_DARK_STYLE;
  }
}

function ensureFlatTerrain(map: maplibregl.Map): void {
  try {
    if (typeof map.setTerrain === 'function') {
      map.setTerrain(null);
    }
  } catch {
    // Ignore transient terrain reset errors
  }
}

function syncFlightArcLayer(
  map: maplibregl.Map,
  trip: Trip | null,
  controller: AnimationController,
  flightArcLayer: FlightArcWebGLLayer
): void {
  const arcs = controller.getFlightArcs();
  const hasFlyingSegment =
    Boolean(trip && trip.modes.includes('FLYING')) && arcs.length > 0;

  if (hasFlyingSegment) {
    if (!map.getLayer(FLIGHT_ARC_LAYER_ID)) {
      try {
        map.addLayer(flightArcLayer);
      } catch {
        // Ignore headless WebGL context errors
      }
    }
    flightArcLayer.setArcs(arcs, controller.getElevationProfile());
  } else {
    flightArcLayer.setArcs([]);
    if (map.getLayer(FLIGHT_ARC_LAYER_ID)) {
      try {
        map.removeLayer(FLIGHT_ARC_LAYER_ID);
      } catch {
        // Ignore transient style removal errors
      }
    }
  }
}

const SPECIAL_3D_SCENERY_IDS = new Set([
  'chronomap-3d-parks',
  'chronomap-3d-foliage',
  'chronomap-3d-snow-roofs',
  'chronomap-3d-seasonal-props',
  'chronomap-3d-window-lights',
]);

/**
 * Toggles visibility on EVERY 3D fill-extrusion, seasonal decoration, & scenery
 * layer AND every 2D Swiss cartographic layer in the current map style.
 */
function applySceneryAndBuildingVisibility(
  map: maplibregl.Map,
  enable3D: boolean,
  graphics: GraphicsSettings,
  seasonalDecorations = true,
  activeSeason: SeasonId = 'summer',
  mapStyle: MapStyleId = 'DARK'
): void {
  const layers = map.getStyle()?.layers;
  if (!layers) return;

  const isClay = mapStyle === 'clay';
  const isLidar = mapStyle === 'lidar';
  const showSeasonal = seasonalDecorations && !isClay && !isLidar;

  ensureFlatTerrain(map);

  const setVis = (id: string, visible: boolean) => {
    try {
      map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none');
    } catch {
      // Ignore transient style layer errors
    }
  };

  for (const layer of layers) {
    const id = layer.id;
    if (id === 'chronomap-lidar-road-centerlines') {
      setVis(id, isLidar);
    } else if (id === 'chronomap-3d-building-shadows') {
      setVis(id, enable3D && (graphics.buildingShadows || isClay));
    } else if (id === 'chronomap-3d-snow-roofs') {
      setVis(id, enable3D && showSeasonal && activeSeason === 'winter');
    } else if (
      id === 'chronomap-3d-foliage' ||
      id === 'chronomap-3d-parks' ||
      id === 'chronomap-3d-seasonal-props'
    ) {
      setVis(id, enable3D && graphics.scenery3D && showSeasonal);
    } else if (id === 'chronomap-3d-roof-rim') {
      setVis(id, enable3D && (graphics.scenery3D || isLidar || isClay));
    } else if (id === 'chronomap-3d-window-lights') {
      setVis(id, enable3D && graphics.scenery3D && !isClay && !isLidar);
    } else if (id === 'chronomap-2d-building-shadows') {
      setVis(id, !enable3D && graphics.cartographic2D && (graphics.buildingShadows || isClay));
    } else if (
      id === 'chronomap-2d-building-footprints' ||
      id === 'chronomap-2d-building-outlines' ||
      id === 'chronomap-2d-road-casings' ||
      id === 'chronomap-2d-rail-lines'
    ) {
      setVis(id, !enable3D && graphics.cartographic2D);
    } else if (layer.type === 'fill-extrusion') {
      setVis(id, enable3D);
    }
  }
}

/**
 * Transforms base map layers, 3D buildings, ground shadows, roof rims, and
 * street networks into unmistakable museum/telemetry city modes at zoom 12–17:
 * - `'clay'`: Architectural plaster model (`#EDE8DF` ground, `#DFD8CC` parks,
 *   `#CBD5E1` water, `#E2DBD0`/`#CFC6B8` roads, matte warm alabaster `#FAF7F2`
 *   3D buildings with crisp rims and deep `#1C1917` AO shadows at `0.42`)
 * - `'lidar'`: Obsidian telemetry grid (`#03060C` ground, `#06101F` water,
 *   `#0E293D` roads + `#06B6D4` centerlines, translucent dark-glass `#081826`
 *   3D buildings at `0.72` with neon `#22D3EE` `1.5px` roof-rim outlines)
 */
function applyArchitecturalStyleTransform(
  map: maplibregl.Map,
  styleId: MapStyleId,
  roads: CachedRoadLayer[],
  water: CachedWaterLayer[],
  labels: CachedLabelLayer[]
): void {
  if (styleId !== 'clay' && styleId !== 'lidar') return;
  const layers = map.getStyle()?.layers ?? [];
  const isClay = styleId === 'clay';

  for (const layer of layers) {
    const id = layer.id;
    if (
      id.startsWith('chronomap-route-') ||
      id.startsWith('ghost-') ||
      id.startsWith('alltime-') ||
      id === FLIGHT_ARC_LAYER_ID ||
      id === 'chronomap-solar-veil' ||
      id === 'chronomap-lidar-road-centerlines'
    ) {
      continue;
    }

    const lower = id.toLowerCase();
    try {
      if (layer.type === 'background') {
        map.setPaintProperty(id, 'background-color', isClay ? '#EDE8DF' : '#03060C');
      } else if (layer.type === 'fill') {
        if (id === 'chronomap-3d-building-shadows') {
          map.setPaintProperty(id, 'fill-color', isClay ? '#1C1917' : '#020617');
          map.setPaintProperty(
            id,
            'fill-opacity',
            build3DBuildingOpacityRamp(isClay ? 0.42 : 0.48)
          );
          map.setPaintProperty(id, 'fill-translate', isClay ? [5, 6] : [3, 4]);
        } else if (id === 'chronomap-2d-building-shadows') {
          map.setPaintProperty(id, 'fill-color', isClay ? '#1C1917' : '#020617');
          map.setPaintProperty(id, 'fill-opacity', isClay ? 0.36 : 0.4);
        } else if (id === 'chronomap-2d-building-footprints') {
          map.setPaintProperty(id, 'fill-color', isClay ? '#FAF7F2' : '#081826');
          map.setPaintProperty(id, 'fill-opacity', isClay ? 0.94 : 0.72);
        } else if (lower.includes('water') || lower.includes('ocean') || lower.includes('river')) {
          map.setPaintProperty(id, 'fill-color', isClay ? '#CBD5E1' : '#06101F');
        } else if (
          lower.includes('park') ||
          lower.includes('wood') ||
          lower.includes('forest') ||
          lower.includes('grass') ||
          lower.includes('landcover') ||
          lower.includes('landuse') ||
          lower.includes('green')
        ) {
          map.setPaintProperty(id, 'fill-color', isClay ? '#DFD8CC' : '#050B16');
          map.setPaintProperty(id, 'fill-opacity', isClay ? 0.9 : 0.88);
        } else if (lower.includes('building')) {
          map.setPaintProperty(id, 'fill-color', isClay ? '#F4EFE6' : '#081826');
        } else {
          map.setPaintProperty(id, 'fill-color', isClay ? '#EDE8DF' : '#03060C');
        }
      } else if (layer.type === 'fill-extrusion' && !SPECIAL_3D_SCENERY_IDS.has(id)) {
        map.setPaintProperty(id, 'fill-extrusion-color', isClay ? '#FAF7F2' : '#081826');
        map.setPaintProperty(
          id,
          'fill-extrusion-opacity',
          build3DBuildingOpacityRamp(isClay ? 0.96 : 0.72)
        );
        map.setPaintProperty(id, 'fill-extrusion-vertical-gradient', true);
      } else if (id === 'chronomap-3d-roof-rim') {
        map.setPaintProperty(id, 'line-color', isClay ? '#D6CEC0' : '#22D3EE');
        map.setPaintProperty(id, 'line-width', isClay ? 1.15 : 1.5);
        map.setPaintProperty(
          id,
          'line-opacity',
          build3DBuildingOpacityRamp(isClay ? 0.68 : 0.92)
        );
      } else if (id === 'chronomap-2d-building-outlines') {
        map.setPaintProperty(id, 'line-color', isClay ? '#CFC6B8' : '#22D3EE');
        map.setPaintProperty(id, 'line-width', isClay ? 0.85 : 1.2);
        map.setPaintProperty(id, 'line-opacity', isClay ? 0.72 : 0.78);
      } else if (layer.type === 'line' && (lower.includes('casing') || lower.includes('outline'))) {
        map.setPaintProperty(id, 'line-color', isClay ? '#CFC6B8' : '#0A2233');
        map.setPaintProperty(id, 'line-opacity', isClay ? 0.78 : 0.65);
      } else if (layer.type === 'line' && (lower.includes('waterway') || lower.includes('river'))) {
        map.setPaintProperty(id, 'line-color', isClay ? '#CBD5E1' : '#06101F');
      } else if (layer.type === 'line' && (lower.includes('boundary') || lower.includes('contour'))) {
        map.setPaintProperty(id, 'line-color', isClay ? '#CFC6B8' : '#06B6D4');
        map.setPaintProperty(id, 'line-opacity', isClay ? 0.42 : 0.45);
      }
    } catch {
      // Skip incompatible paint properties
    }
  }

  for (const w of water) {
    if (!map.getLayer(w.id)) continue;
    try {
      map.setPaintProperty(w.id, 'fill-color', isClay ? '#CBD5E1' : '#06101F');
    } catch {
      // Ignore
    }
  }

  for (const road of roads) {
    if (!map.getLayer(road.id)) continue;
    try {
      map.setPaintProperty(
        road.id,
        'line-color',
        isClay ? '#E2DBD0' : '#0E293D'
      );
      map.setPaintProperty(
        road.id,
        'line-opacity',
        isClay ? (road.isArterial ? 0.94 : 0.78) : road.isArterial ? 0.88 : 0.68
      );
    } catch {
      // Ignore
    }
  }

  for (const lbl of labels) {
    if (!map.getLayer(lbl.id)) continue;
    try {
      map.setPaintProperty(lbl.id, 'text-color', isClay ? '#78716C' : '#67E8F9');
      map.setPaintProperty(lbl.id, 'text-halo-color', isClay ? '#F7F3EC' : '#03060C');
    } catch {
      // Ignore
    }
  }

  try {
    if (isClay) {
      map.setLight({
        anchor: 'map',
        color: '#FFFDF8',
        intensity: 0.76,
        position: [1.4, 215, 36],
      });
      if (typeof map.setSky === 'function') {
        map.setSky({
          'sky-color': '#EDE8DF',
          'sky-horizon-blend': 0.55,
          'horizon-color': '#F6F2EA',
          'horizon-fog-blend': 0.48,
          'fog-color': '#EDE8DF',
          'fog-ground-blend': 0.36,
          'atmosphere-blend': 0.55,
        });
      }
    } else {
      map.setLight({
        anchor: 'viewport',
        color: '#22D3EE',
        intensity: 0.48,
        position: [1.2, 200, 32],
      });
      if (typeof map.setSky === 'function') {
        map.setSky({
          'sky-color': '#03060C',
          'sky-horizon-blend': 0.52,
          'horizon-color': '#083344',
          'horizon-fog-blend': 0.48,
          'fog-color': '#03060C',
          'fog-ground-blend': 0.42,
          'atmosphere-blend': 0.65,
        });
      }
    }
  } catch {
    // Ignore transient sky/light errors
  }
}

/**
 * Applies cohesive hemisphere-aware seasonal palette grading across 3D foliage
 * canopies, snow-capped winter roofs, buildings, ground veil, water, and window
 * glow blended cleanly with solar day/night darkness.
 */
function applySeasonalMapGrading(
  map: maplibregl.Map,
  seasonState: SeasonState,
  mapStyle: MapStyleId,
  enable3D: boolean,
  seasonalDecorations: boolean,
  graphics: GraphicsSettings,
  solarDarkness: number,
  water: CachedWaterLayer[],
  atmo?: SolarAtmosphere
): void {
  const { season, palette } = seasonState;
  const isSat = mapStyle === 'SATELLITE';
  const isDark = mapStyle === 'DARK';
  const isDynamic = mapStyle === 'DYNAMIC';
  const isArchitectural = mapStyle === 'clay' || mapStyle === 'lidar';
  const darkness = isDynamic ? solarDarkness : isDark ? 0.85 : 0.08;

  applySceneryAndBuildingVisibility(
    map,
    enable3D,
    graphics,
    seasonalDecorations,
    season,
    mapStyle
  );

  if (!seasonalDecorations || isArchitectural) {
    return;
  }

  // 1. Seasonal 3D Foliage Canopies (Spring sakura/chartreuse 3-6m, Summer emerald 5-9m,
  //    Autumn amber/crimson/gold 4-8m, Winter frosted evergreen/silver 2-4m)
  const nightShadeTarget = '#0a1622';
  const shadeAmt = clamp(darkness * 0.62, 0, 0.65);
  const c0 = blendHexColor(palette.foliageColors[0], nightShadeTarget, shadeAmt);
  const c1 = blendHexColor(palette.foliageColors[1], nightShadeTarget, shadeAmt);
  const c2 = blendHexColor(palette.foliageColors[2], nightShadeTarget, shadeAmt);

  const heightProfile =
    season === 'spring'
      ? { wood: 5.8, forest: 6.2, grass: 3.1, park: 3.8 }
      : season === 'summer'
        ? { wood: 8.6, forest: 9.2, grass: 5.0, park: 5.6 }
        : season === 'autumn'
          ? { wood: 7.4, forest: 8.0, grass: 4.1, park: 4.8 }
          : { wood: 3.6, forest: 4.0, grass: 2.0, park: 2.4 };

  if (map.getLayer('chronomap-3d-foliage')) {
    try {
      map.setPaintProperty('chronomap-3d-foliage', 'fill-extrusion-color', [
        'match',
        ['get', 'class'],
        'wood',
        c0,
        'forest',
        c1,
        c2,
      ]);
      map.setPaintProperty('chronomap-3d-foliage', 'fill-extrusion-height', [
        'interpolate',
        ['linear'],
        ['zoom'],
        13.5,
        0,
        14.6,
        [
          'match',
          ['get', 'class'],
          'wood',
          heightProfile.wood,
          'forest',
          heightProfile.forest,
          heightProfile.grass,
        ],
      ]);
      map.setPaintProperty(
        'chronomap-3d-foliage',
        'fill-extrusion-opacity',
        isSat ? 0.34 : 0.64
      );
    } catch {
      // Ignore transient style errors
    }
  }

  if (map.getLayer('chronomap-3d-parks')) {
    try {
      map.setPaintProperty('chronomap-3d-parks', 'fill-extrusion-color', c1);
      map.setPaintProperty('chronomap-3d-parks', 'fill-extrusion-height', [
        'interpolate',
        ['linear'],
        ['zoom'],
        13.5,
        0,
        14.6,
        heightProfile.park,
      ]);
      map.setPaintProperty(
        'chronomap-3d-parks',
        'fill-extrusion-opacity',
        isSat ? 0.28 : 0.52
      );
    } catch {
      // Ignore transient style errors
    }
  }

  // 2. Seasonal Window Glow color on tall 3D buildings
  if (map.getLayer('chronomap-3d-window-lights')) {
    try {
      map.setPaintProperty('chronomap-3d-window-lights', 'fill-extrusion-color', [
        'interpolate',
        ['linear'],
        ['coalesce', ['get', 'render_height'], ['get', 'height'], 20],
        18,
        palette.windowGlowColor,
        55,
        blendHexColor(palette.windowGlowColor, '#fffbeb', 0.45),
      ]);
    } catch {
      // Ignore transient style errors
    }
  }

  // 3. Winter 3D Snow-Capped Roofs subtle tinting (crisp #F1F5F9 by day, moonlit frost at night)
  if (map.getLayer('chronomap-3d-snow-roofs') && season === 'winter') {
    const snowColor = blendHexColor('#F1F5F9', '#cbd5e1', darkness * 0.55);
    try {
      map.setPaintProperty(
        'chronomap-3d-snow-roofs',
        'fill-extrusion-color',
        snowColor
      );
    } catch {
      // Ignore transient style errors
    }
  }

  // Satellite keeps clean photorealistic imagery with subtle 3D snow/foliage accents only
  if (isSat) return;

  // 4. Seasonal Ground Veil, Water & Building Wall/Roof Grading (Dynamic, Day, Night)
  const wallColor = blendHexColor(
    palette.buildingWallColor,
    palette.buildingWallColorNight,
    darkness
  );
  const roofColor = blendHexColor(
    palette.buildingRoofColor,
    palette.buildingRoofColorNight,
    darkness
  );
  const midColor = blendHexColor(wallColor, roofColor, 0.5);

  const buildingColorExpr = [
    'interpolate',
    ['linear'],
    ['coalesce', ['get', 'render_height'], ['get', 'height'], 12],
    0,
    atmo ? blendHexColor(atmo.city.buildingBaseColor, wallColor, 0.48) : wallColor,
    24,
    atmo ? blendHexColor(atmo.city.buildingMidColor, midColor, 0.45) : midColor,
    60,
    atmo ? blendHexColor(atmo.city.buildingRoofColor, roofColor, 0.48) : roofColor,
  ] as maplibregl.ExpressionSpecification;

  const styleLayers = map.getStyle()?.layers ?? [];
  for (const layer of styleLayers) {
    if (layer.type === 'fill-extrusion' && !SPECIAL_3D_SCENERY_IDS.has(layer.id)) {
      try {
        map.setPaintProperty(layer.id, 'fill-extrusion-color', buildingColorExpr);
      } catch {
        // Ignore transient style errors
      }
    }
  }

  if (map.getLayer('chronomap-2d-building-footprints')) {
    try {
      map.setPaintProperty(
        'chronomap-2d-building-footprints',
        'fill-color',
        atmo ? blendHexColor(atmo.city.buildingBaseColor, wallColor, 0.5) : wallColor
      );
    } catch {
      // Ignore transient style errors
    }
  }

  // Seasonal Water Grading blended with solar reflection
  const seasonalWater = blendHexColor(
    palette.waterColor,
    palette.waterColorNight,
    darkness
  );
  const targetWater = atmo
    ? blendHexColor(atmo.city.waterColor, seasonalWater, 0.42)
    : seasonalWater;
  for (const w of water) {
    if (!map.getLayer(w.id)) continue;
    try {
      map.setPaintProperty(w.id, 'fill-color', targetWater);
    } catch {
      // Ignore incompatible water layers
    }
  }

  // Seasonal Ground Veil Tint (subtle in Day/Night; blended cleanly into Dynamic solar veil)
  if (map.getLayer('chronomap-solar-veil')) {
    try {
      if (isDynamic && atmo) {
        const blendedVeilColor =
          atmo.veil.opacity > 0.08
            ? blendHexColor(atmo.veil.color, palette.groundTint, 0.16)
            : palette.groundTint;
        const blendedVeilOpacity = Math.max(
          atmo.veil.opacity,
          palette.groundTintOpacityDay * (1 - darkness)
        );
        map.setPaintProperty(
          'chronomap-solar-veil',
          'background-color',
          blendedVeilColor
        );
        map.setPaintProperty(
          'chronomap-solar-veil',
          'background-opacity',
          Number(clamp(blendedVeilOpacity, 0, 0.88).toFixed(3))
        );
      } else {
        map.setPaintProperty(
          'chronomap-solar-veil',
          'background-color',
          palette.groundTint
        );
        map.setPaintProperty(
          'chronomap-solar-veil',
          'background-opacity',
          isDark ? palette.groundTintOpacityNight * 0.65 : palette.groundTintOpacityDay
        );
      }
    } catch {
      // Ignore transient style errors
    }
  }
}

interface CachedRoadLayer {
  id: string;
  isArterial: boolean;
  originalColor: unknown;
}

interface CachedLabelLayer {
  id: string;
  originalColor: unknown;
  originalHalo: unknown;
}

interface CachedWaterLayer {
  id: string;
  originalColor: unknown;
}

/**
 * Inspects the loaded base style once on `style.load` to:
 * 1) Locate the first road/bridge/building/label layer so `chronomap-solar-veil`
 *    can be inserted directly beneath them (tinting 100% of land, water & parks).
 * 2) Cache base road `line` layers, `water` fill layers (for sunrise/sunset specular
 *    sheen), and `symbol` layers with their original daytime colors.
 */
function inspectDynamicBaseLayers(map: maplibregl.Map): {
  firstOverlayLayerId?: string;
  roads: CachedRoadLayer[];
  water: CachedWaterLayer[];
  labels: CachedLabelLayer[];
} {
  const layers = map.getStyle()?.layers ?? [];
  let firstOverlayLayerId: string | undefined;
  const roads: CachedRoadLayer[] = [];
  const water: CachedWaterLayer[] = [];
  const labels: CachedLabelLayer[] = [];

  for (const layer of layers) {
    const id = layer.id;
    if (
      id.startsWith('chronomap-') ||
      id.startsWith('ghost-') ||
      id.startsWith('active-') ||
      id.startsWith('alltime-')
    ) {
      continue;
    }

    const lower = id.toLowerCase();
    const isRoadLike =
      layer.type === 'line' &&
      (lower.includes('road') ||
        lower.includes('highway') ||
        lower.includes('street') ||
        lower.includes('motorway') ||
        lower.includes('trunk') ||
        lower.includes('primary') ||
        lower.includes('secondary') ||
        lower.includes('tertiary') ||
        lower.includes('bridge') ||
        lower.includes('tunnel') ||
        lower.includes('link') ||
        lower.includes('minor') ||
        lower.includes('service'));

    const isWaterFill =
      layer.type === 'fill' &&
      (lower.includes('water') || lower.includes('ocean') || lower.includes('river'));

    const isBuildingOrLabel =
      layer.type === 'fill-extrusion' ||
      layer.type === 'symbol' ||
      lower.includes('building') ||
      lower.includes('bridge') ||
      lower.includes('tunnel');

    if (!firstOverlayLayerId && (isRoadLike || isBuildingOrLabel)) {
      firstOverlayLayerId = id;
    }

    if (isWaterFill) {
      let originalColor: unknown;
      try {
        originalColor = map.getPaintProperty(id, 'fill-color');
      } catch {
        originalColor = undefined;
      }
      water.push({ id, originalColor });
    } else if (isRoadLike && !lower.includes('casing') && !lower.includes('outline')) {
      const isArterial =
        lower.includes('motorway') ||
        lower.includes('trunk') ||
        lower.includes('primary') ||
        lower.includes('secondary') ||
        lower.includes('highway') ||
        lower.includes('major');
      let originalColor: unknown;
      try {
        originalColor = map.getPaintProperty(id, 'line-color');
      } catch {
        originalColor = undefined;
      }
      roads.push({ id, isArterial, originalColor });
    } else if (layer.type === 'symbol') {
      let originalColor: unknown;
      let originalHalo: unknown;
      try {
        originalColor = map.getPaintProperty(id, 'text-color');
        originalHalo = map.getPaintProperty(id, 'text-halo-color');
      } catch {
        originalColor = undefined;
        originalHalo = undefined;
      }
      labels.push({ id, originalColor, originalHalo });
    }
  }

  return { firstOverlayLayerId, roads, water, labels };
}

/**
 * Applies full-scene Dynamic Day/Night lighting:
 * - Updates `chronomap-solar-veil` background layer beneath roads/buildings/labels
 * - Grades water fill layers with golden sunrise/sunset specular sheen -> azure -> moonlit navy
 * - Lights up cached arterial & minor city roads with golden streetlamp glow below 4°
 * - Shifts 3D building extrusions from sunlit warm stone (#E5DEC9) to dark slate (#0F172A)
 *   with subtle warm/cyan architectural accents at night
 */
function applyDynamicCityLighting(
  map: maplibregl.Map,
  atmo: SolarAtmosphere,
  roads: CachedRoadLayer[],
  water: CachedWaterLayer[],
  labels: CachedLabelLayer[],
  graphics: GraphicsSettings
): void {
  const { veil, city } = atmo;
  const nightScale = clamp((graphics.nightIntensity ?? 100) / 100, 0.5, 1.3);

  // 1. Full-world atmosphere veil beneath roads, buildings, labels & routes
  if (map.getLayer('chronomap-solar-veil')) {
    try {
      const scaledVeilOpacity = Number(
        clamp(veil.opacity * nightScale, 0, 0.96).toFixed(3)
      );
      map.setPaintProperty('chronomap-solar-veil', 'background-color', veil.color);
      map.setPaintProperty(
        'chronomap-solar-veil',
        'background-opacity',
        scaledVeilOpacity
      );
    } catch {
      // Ignore transient style errors
    }
  }

  // 2. River & Water Specular Sheen (controlled by Water Reflections & Sun Sheen toggle)
  for (const w of water) {
    if (!map.getLayer(w.id)) continue;
    try {
      if (graphics.waterReflections) {
        map.setPaintProperty(w.id, 'fill-color', city.waterColor);
      } else if (w.originalColor !== undefined) {
        map.setPaintProperty(
          w.id,
          'fill-color',
          w.originalColor as maplibregl.ExpressionSpecification | string
        );
      }
    } catch {
      // Skip incompatible water layers
    }
  }

  // 3. Lit city streets (golden streetlamp glow as elevation drops below 4°, scaled by Night Intensity)
  const lightUpStreets = city.roadNightMix * nightScale > 0.02;
  const boostedArterial =
    nightScale > 1.05
      ? blendHexColor(city.arterialRoadColor, '#fef08a', clamp((nightScale - 1) * 0.9, 0, 0.35))
      : nightScale < 0.95
        ? blendHexColor(city.arterialRoadColor, '#334155', clamp((1 - nightScale) * 0.85, 0, 0.45))
        : city.arterialRoadColor;
  for (const road of roads) {
    if (!map.getLayer(road.id)) continue;
    try {
      if (lightUpStreets) {
        map.setPaintProperty(
          road.id,
          'line-color',
          road.isArterial ? boostedArterial : city.minorRoadColor
        );
      } else if (road.originalColor !== undefined) {
        map.setPaintProperty(
          road.id,
          'line-color',
          road.originalColor as maplibregl.ExpressionSpecification | string
        );
      }
    } catch {
      // Skip layers with incompatible paint specs
    }
  }

  // 4. Legible labels in twilight & midnight
  const tintLabels = atmo.darkness > 0.28;
  for (const lbl of labels) {
    if (!map.getLayer(lbl.id)) continue;
    try {
      if (tintLabels) {
        map.setPaintProperty(lbl.id, 'text-color', city.labelColor);
        map.setPaintProperty(lbl.id, 'text-halo-color', city.labelHaloColor);
      } else {
        if (lbl.originalColor !== undefined) {
          map.setPaintProperty(
            lbl.id,
            'text-color',
            lbl.originalColor as maplibregl.ExpressionSpecification | string
          );
        }
        if (lbl.originalHalo !== undefined) {
          map.setPaintProperty(
            lbl.id,
            'text-halo-color',
            lbl.originalHalo as maplibregl.ExpressionSpecification | string
          );
        }
      }
    } catch {
      // Skip symbol layers without text properties
    }
  }

  // 5. 3D building extrusions: sunlit warm stone by day -> dark slate + architectural accents at night
  const buildingColorExpr = [
    'interpolate',
    ['linear'],
    ['coalesce', ['get', 'render_height'], ['get', 'height'], 12],
    0,
    city.buildingBaseColor,
    22,
    city.buildingMidColor,
    60,
    city.buildingRoofColor,
  ] as maplibregl.ExpressionSpecification;

  const layers = map.getStyle()?.layers ?? [];
  for (const layer of layers) {
    if (layer.type === 'fill-extrusion' && !SPECIAL_3D_SCENERY_IDS.has(layer.id)) {
      try {
        map.setPaintProperty(layer.id, 'fill-extrusion-color', buildingColorExpr);
        map.setPaintProperty(
          layer.id,
          'fill-extrusion-opacity',
          build3DBuildingOpacityRamp(Math.max(atmo.buildingOpacity, 0.92))
        );
      } catch {
        // Ignore transient style errors
      }
    }
  }

  // 6. Rooftop Rim-Lights & 2D Architectural Footprints solar grading
  if (map.getLayer('chronomap-3d-roof-rim')) {
    const rimColor =
      atmo.darkness > 0.65
        ? '#38bdf8'
        : atmo.darkness > 0.22
          ? '#fbbf24'
          : '#f8fafc';
    const rimOpacity = atmo.darkness > 0.65 ? 0.44 : atmo.darkness > 0.22 ? 0.5 : 0.28;
    try {
      map.setPaintProperty('chronomap-3d-roof-rim', 'line-color', rimColor);
      map.setPaintProperty(
        'chronomap-3d-roof-rim',
        'line-opacity',
        build3DBuildingOpacityRamp(rimOpacity)
      );
    } catch {
      // Ignore transient style errors
    }
  }
  if (map.getLayer('chronomap-2d-building-footprints')) {
    try {
      map.setPaintProperty(
        'chronomap-2d-building-footprints',
        'fill-color',
        city.buildingBaseColor
      );
    } catch {
      // Ignore transient style errors
    }
  }
}

interface MapCanvasProps {
  controller: AnimationController;
  trip: Trip | null;
  autoPlayOnReady: boolean;
  cameraMode: CameraMode;
  recenterNonce: number;
  onCameraModeChange: (mode: CameraMode) => void;
  sidebarOpen: boolean;
  settings: AppSettings;
  isPro?: boolean;
  showHeatmap: boolean;
  heatmapGeoJson: GeoJSON.FeatureCollection | null;
  nicknames: Record<string, string>;
  geocodeCache: Record<string, string>;
  photoStacks?: PhotoBurstStack[];
  onSelectPhotoStack?: (stack: PhotoBurstStack) => void;
  cinemaMode: boolean;
  mapInstanceRef?: MutableRefObject<maplibregl.Map | null>;
  renderHandleRef?: MutableRefObject<MapCanvasRenderHandle | null>;
  cropGuide?: {
    aspectRatio: RenderAspectRatio;
    resolution: RenderResolutionTier;
  } | null;
  onMapSingleTap?: () => void;
  onMapDoubleTap?: () => void;
  onStagingChange?: (state: CorridorStagingState) => void;
  onMapError?: (message: string) => void;
}

interface VisitMarkerHandle {
  visit: PlaceVisit;
  marker: maplibregl.Marker;
  rootEl: HTMLButtonElement;
  ringEl: HTMLDivElement;
  pillarEl: HTMLDivElement;
  crownEl: HTMLDivElement;
  labelEl: HTMLDivElement;
  litState: 'idle' | 'near' | 'docked';
}

interface PhotoMarkerHandle {
  stack: PhotoBurstStack;
  marker: maplibregl.Marker;
  objectUrl: string;
  rootEl: HTMLButtonElement;
  cardEl: HTMLDivElement;
  stemEl: HTMLDivElement;
  captionEl: HTMLDivElement;
  focusState: 'idle' | 'near' | 'focused';
}

function getCameraPitchForMode(mode: CameraMode, enable3D: boolean): number {
  if (!enable3D) return 0;
  if (mode === 'DRONE') return 58;
  if (mode === 'CHASE') return 54;
  if (mode === 'OVERVIEW') return 40;
  return 54;
}

function createPuckElement() {
  const root = document.createElement('div');
  root.className = 'relative w-24 h-24 pointer-events-none select-none';

  // Ambient Night Ground Light Pool around puck (crossfades in at night)
  const groundPool = document.createElement('div');
  groundPool.style.position = 'absolute';
  groundPool.style.left = '50%';
  groundPool.style.top = '50%';
  groundPool.style.width = '82px';
  groundPool.style.height = '82px';
  groundPool.style.transform = 'translate(-50%, -50%)';
  groundPool.style.borderRadius = '9999px';
  groundPool.style.pointerEvents = 'none';
  groundPool.style.background =
    'radial-gradient(circle, rgba(254, 243, 199, 0.46) 0%, rgba(251, 191, 36, 0.18) 44%, rgba(251, 191, 36, 0) 76%)';
  groundPool.style.opacity = '0';
  groundPool.style.transition = 'opacity 260ms ease';

  // Night Headlamp Cone (bright forward-facing conic beam, crossfades in below 2° solar elevation)
  const headlamp = document.createElement('div');
  headlamp.style.position = 'absolute';
  headlamp.style.left = '50%';
  headlamp.style.top = '50%';
  headlamp.style.width = '148px';
  headlamp.style.height = '148px';
  headlamp.style.transform = 'translate(-50%, -50%)';
  headlamp.style.borderRadius = '9999px';
  headlamp.style.pointerEvents = 'none';
  headlamp.style.background =
    'conic-gradient(from -34deg at 50% 50%, rgba(254, 249, 195, 0) 0deg, rgba(254, 240, 138, 0.48) 18deg, rgba(255, 255, 255, 0.85) 34deg, rgba(254, 240, 138, 0.48) 50deg, rgba(254, 249, 195, 0) 68deg, transparent 69deg)';
  headlamp.style.maskImage =
    'radial-gradient(circle at 50% 50%, rgba(0,0,0,0.98) 6%, rgba(0,0,0,0.62) 48%, rgba(0,0,0,0) 78%)';
  headlamp.style.webkitMaskImage =
    'radial-gradient(circle at 50% 50%, rgba(0,0,0,0.98) 6%, rgba(0,0,0,0.62) 48%, rgba(0,0,0,0) 78%)';
  headlamp.style.opacity = '0';
  headlamp.style.transition = 'opacity 260ms ease';

  // Daytime Directional Sun Shadow (offset opposite solar azimuth)
  const shadow = document.createElement('div');
  shadow.style.position = 'absolute';
  shadow.style.left = '50%';
  shadow.style.top = '50%';
  shadow.style.width = '22px';
  shadow.style.height = '22px';
  shadow.style.borderRadius = '9999px';
  shadow.style.background =
    'radial-gradient(circle, rgba(2, 6, 23, 0.78) 0%, rgba(2, 6, 23, 0) 72%)';
  shadow.style.filter = 'blur(2.5px)';
  shadow.style.transform = 'translate(-50%, -50%)';
  shadow.style.opacity = '0';
  shadow.style.pointerEvents = 'none';
  shadow.style.transition = 'opacity 240ms ease';

  // Stationary Sonar Stop Rings (emitted smoothly when speed < 1.5 km/h at visits)
  const sonarWrap = document.createElement('div');
  sonarWrap.style.position = 'absolute';
  sonarWrap.style.inset = '0';
  sonarWrap.style.pointerEvents = 'none';
  sonarWrap.style.opacity = '0';
  sonarWrap.style.transition = 'opacity 240ms ease';

  const sonar = document.createElement('div');
  sonar.className =
    'puck-sonar-ring absolute left-1/2 top-1/2 w-10 h-10 rounded-full border';
  sonar.style.borderColor = '#22d3ee';
  sonar.style.backgroundColor = 'rgba(34, 211, 238, 0.22)';

  const sonar2 = document.createElement('div');
  sonar2.className =
    'puck-sonar-ring-delay absolute left-1/2 top-1/2 w-10 h-10 rounded-full border';
  sonar2.style.borderColor = '#22d3ee';
  sonar2.style.backgroundColor = 'rgba(34, 211, 238, 0.14)';

  sonarWrap.appendChild(sonar);
  sonarWrap.appendChild(sonar2);

  // Continuous LiDAR Scan expanding cyan ground telemetry rings (active in `'lidar'` mode)
  const lidarScanWrap = document.createElement('div');
  lidarScanWrap.style.position = 'absolute';
  lidarScanWrap.style.inset = '0';
  lidarScanWrap.style.pointerEvents = 'none';
  lidarScanWrap.style.opacity = '0';
  lidarScanWrap.style.transition = 'opacity 280ms ease';

  const lidarRing1 = document.createElement('div');
  lidarRing1.className =
    'lidar-scan-ring absolute left-1/2 top-1/2 w-14 h-14 rounded-full border-2';
  lidarRing1.style.borderColor = '#22d3ee';
  lidarRing1.style.backgroundColor = 'rgba(6, 182, 212, 0.14)';
  lidarRing1.style.boxShadow = '0 0 18px rgba(34, 211, 238, 0.55)';

  const lidarRing2 = document.createElement('div');
  lidarRing2.className =
    'lidar-scan-ring-delay absolute left-1/2 top-1/2 w-14 h-14 rounded-full border';
  lidarRing2.style.borderColor = '#06b6d4';
  lidarRing2.style.backgroundColor = 'rgba(34, 211, 238, 0.08)';

  lidarScanWrap.appendChild(lidarRing1);
  lidarScanWrap.appendChild(lidarRing2);

  // 3D Perspective-Tilted Aerodynamic Directional Chevron (banks ±14° into turns)
  const chevronWrap = document.createElement('div');
  chevronWrap.style.position = 'absolute';
  chevronWrap.style.left = '50%';
  chevronWrap.style.top = '50%';
  chevronWrap.style.width = '34px';
  chevronWrap.style.height = '34px';
  chevronWrap.style.marginLeft = '-17px';
  chevronWrap.style.marginTop = '-17px';
  chevronWrap.style.transform = 'perspective(220px) rotateX(18deg) rotateZ(0deg)';
  chevronWrap.style.transformStyle = 'preserve-3d';
  chevronWrap.style.willChange = 'transform';

  const ns = 'http://www.w3.org/2000/svg';
  const chevronSvg = document.createElementNS(ns, 'svg');
  chevronSvg.setAttribute('viewBox', '0 0 36 36');
  chevronSvg.setAttribute('width', '34');
  chevronSvg.setAttribute('height', '34');
  chevronSvg.style.filter = 'drop-shadow(0 3px 8px rgba(34, 211, 238, 0.72))';

  // Left wing (luminous mode color)
  const leftWing = document.createElementNS(ns, 'path');
  leftWing.setAttribute('d', 'M18 3 L6 29 L18 22.5 Z');
  leftWing.setAttribute('fill', '#22d3ee');
  leftWing.setAttribute('stroke', '#ffffff');
  leftWing.setAttribute('stroke-width', '1.25');
  leftWing.setAttribute('stroke-linejoin', 'round');

  // Right wing (slightly deeper faceted shade for true 3D origami ridge)
  const rightWing = document.createElementNS(ns, 'path');
  rightWing.setAttribute('d', 'M18 3 L30 29 L18 22.5 Z');
  rightWing.setAttribute('fill', '#0ea5e9');
  rightWing.setAttribute('stroke', '#ffffff');
  rightWing.setAttribute('stroke-width', '1.25');
  rightWing.setAttribute('stroke-linejoin', 'round');

  // Crisp center spine specular glint
  const spine = document.createElementNS(ns, 'path');
  spine.setAttribute('d', 'M18 4.5 L18 22');
  spine.setAttribute('stroke', 'rgba(255,255,255,0.92)');
  spine.setAttribute('stroke-width', '1.4');
  spine.setAttribute('stroke-linecap', 'round');

  chevronSvg.appendChild(leftWing);
  chevronSvg.appendChild(rightWing);
  chevronSvg.appendChild(spine);
  chevronWrap.appendChild(chevronSvg);

  root.appendChild(groundPool);
  root.appendChild(headlamp);
  root.appendChild(shadow);
  root.appendChild(lidarScanWrap);
  root.appendChild(sonarWrap);
  root.appendChild(chevronWrap);

  return {
    root,
    groundPool,
    headlamp,
    shadow,
    lidarScanWrap,
    sonarWrap,
    sonar,
    sonar2,
    chevronWrap,
    chevronSvg,
    leftWing,
    rightWing,
  };
}

export function MapCanvas({
  controller,
  trip,
  autoPlayOnReady,
  cameraMode,
  recenterNonce,
  onCameraModeChange,
  sidebarOpen,
  settings: rawSettings,
  isPro = true,
  showHeatmap: rawShowHeatmap,
  heatmapGeoJson,
  nicknames,
  geocodeCache,
  photoStacks,
  onSelectPhotoStack,
  cinemaMode,
  mapInstanceRef,
  renderHandleRef,
  cropGuide,
  onMapSingleTap,
  onMapDoubleTap,
  onStagingChange,
  onMapError,
}: MapCanvasProps) {
  // Engine-level Free vs Pro enforcement: even if raw settings hold Pro values,
  // MapCanvas automatically downgrades Satellite/Dynamic -> Daylight, disables
  // 4-Season scenery/AO shadows/2.0x DPR/bloom>100%, blocks Drone FPV & Heatmap.
  const settings = sanitizeSettingsForEntitlement(rawSettings, isPro);
  const effectiveCameraMode: CameraMode =
    !isPro && cameraMode === 'DRONE' ? 'CHASE' : cameraMode;
  const showHeatmap = rawShowHeatmap && isPro;
  const isProRef = useRef<boolean>(isPro);
  isProRef.current = isPro;

  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const externalMapRef = useRef<MutableRefObject<maplibregl.Map | null> | undefined>(
    mapInstanceRef
  );
  externalMapRef.current = mapInstanceRef;
  const externalRenderHandleRef = useRef<
    MutableRefObject<MapCanvasRenderHandle | null> | undefined
  >(renderHandleRef);
  externalRenderHandleRef.current = renderHandleRef;
  const isDeterministicRenderRef = useRef(false);
  const renderStyleOverrideRef = useRef<MapStyleId | null>(null);
  const render3DOverrideRef = useRef<boolean | null>(null);
  const renderBloomOverrideRef = useRef<number | null>(null);
  const renderSeasonOverrideRef = useRef<SeasonOverride | null>(null);
  const renderSeasonalDecorationsRef = useRef<boolean | null>(null);
  const lastAppliedSeasonPropsKeyRef = useRef<string>('');
  const lastAppliedSeasonPaintKeyRef = useRef<string>('');
  const cinemaModeRef = useRef<boolean>(cinemaMode);
  cinemaModeRef.current = cinemaMode;
  const onMapSingleTapRef = useRef(onMapSingleTap);
  onMapSingleTapRef.current = onMapSingleTap;
  const onMapDoubleTapRef = useRef(onMapDoubleTap);
  onMapDoubleTapRef.current = onMapDoubleTap;
  const styleLoadedRef = useRef(false);
  const appliedStyleIdRef = useRef<MapStyleId>(settings.mapStyle);
  const [styleRevision, setStyleRevision] = useState(0);

  const tripRef = useRef<Trip | null>(trip);
  tripRef.current = trip;

  const autoPlayRef = useRef<boolean>(autoPlayOnReady);
  autoPlayRef.current = autoPlayOnReady;

  const cameraModeRef = useRef<CameraMode>(effectiveCameraMode);
  cameraModeRef.current = effectiveCameraMode;

  const sidebarOpenRef = useRef(sidebarOpen);
  sidebarOpenRef.current = sidebarOpen;

  const settingsRef = useRef<AppSettings>(settings);
  settingsRef.current = settings;

  const showHeatmapRef = useRef<boolean>(showHeatmap);
  showHeatmapRef.current = showHeatmap;

  const heatmapGeoJsonRef = useRef<GeoJSON.FeatureCollection | null>(heatmapGeoJson);
  heatmapGeoJsonRef.current = heatmapGeoJson;

  const nicknamesRef = useRef<Record<string, string>>(nicknames);
  nicknamesRef.current = nicknames;

  const geocodeCacheRef = useRef<Record<string, string>>(geocodeCache);
  geocodeCacheRef.current = geocodeCache;

  const onCameraModeChangeRef = useRef(onCameraModeChange);
  onCameraModeChangeRef.current = onCameraModeChange;

  const onStagingChangeRef = useRef(onStagingChange);
  onStagingChangeRef.current = onStagingChange;

  const onMapErrorRef = useRef(onMapError);
  onMapErrorRef.current = onMapError;

  const isStagingRef = useRef(false);
  const stagingCleanupRef = useRef<(() => void) | null>(null);
  const stagingSeqRef = useRef(0);
  const lastStagedTripIdRef = useRef<string | null>(null);
  const styleSwitchSeqRef = useRef(0);

  const lastTrailProgressRef = useRef<number>(-1);
  const lastTrailMetaRef = useRef<string>('');
  const lastWindowShimmerMsRef = useRef<number>(0);
  const cachedRoadLayersRef = useRef<CachedRoadLayer[]>([]);
  const cachedWaterLayersRef = useRef<CachedWaterLayer[]>([]);
  const cachedLabelLayersRef = useRef<CachedLabelLayer[]>([]);

  const lastSolarUpdateRef = useRef<{
    tsMs: number;
    elev: number;
    az: number;
    enabled: boolean;
    style: MapStyleId;
  } | null>(null);

  const lastHapticRef = useRef<{
    tripId: string;
    mode: TransportMode;
    visitId: string | null;
  } | null>(null);

  const puckRef = useRef<{
    marker: maplibregl.Marker;
    groundPool: HTMLDivElement;
    headlamp: HTMLDivElement;
    shadow: HTMLDivElement;
    lidarScanWrap: HTMLDivElement;
    sonarWrap: HTMLDivElement;
    sonar: HTMLDivElement;
    sonar2: HTMLDivElement;
    chevronWrap: HTMLDivElement;
    chevronSvg: SVGSVGElement;
    leftWing: SVGPathElement;
    rightWing: SVGPathElement;
    lastMode?: TransportMode;
    lastBearing?: number;
    bankDeg: number;
    lastMotionTsMs: number;
  } | null>(null);

  const flightArcLayerRef = useRef<FlightArcWebGLLayer>(new FlightArcWebGLLayer());

  const visitHandlesRef = useRef<VisitMarkerHandle[]>([]);
  const photoHandlesRef = useRef<PhotoMarkerHandle[]>([]);
  const onSelectPhotoStackRef = useRef(onSelectPhotoStack);
  onSelectPhotoStackRef.current = onSelectPhotoStack;
  const springCamRef = useRef(createSpringCameraState());
  const stabilizedTargetRef = useRef<StabilizedCameraTarget>({
    zoom: 15.3,
    pitch: 55,
    band: 'STREET_CRUISE',
  });

  /**
   * Choreographed 3D Memory Focus: smoothly elevates and blooms confirmed
   * Burst-Moment photo pins as playback crosses their capture timestamp.
   */
  const updatePhotoMemoryFocus = useCallback(
    (frame: TelemetryFrame, tripDurationMs: number) => {
      const handles = photoHandlesRef.current;
      if (handles.length === 0) return;

      const accentColor = ACCENT_THEMES[settingsRef.current.accentTheme].primary;
      const focusWindowMs = clamp(tripDurationMs * 0.025, 45_000, 210_000);
      const nearWindowMs = focusWindowMs * 2.8;

      let closestFocusIdx = -1;
      let closestDelta = Infinity;
      for (let i = 0; i < handles.length; i++) {
        const dt = Math.abs(frame.currentTimeMs - handles[i].stack.timestampMs);
        if (dt <= focusWindowMs && dt < closestDelta) {
          closestDelta = dt;
          closestFocusIdx = i;
        }
      }

      for (let i = 0; i < handles.length; i++) {
        const h = handles[i];
        const dt = Math.abs(frame.currentTimeMs - h.stack.timestampMs);
        const distM = haversineMeters(
          frame.lat,
          frame.lng,
          h.stack.lat,
          h.stack.lng
        );
        const nextState: 'idle' | 'near' | 'focused' =
          i === closestFocusIdx
            ? 'focused'
            : dt <= nearWindowMs || distM <= 130
              ? 'near'
              : 'idle';

        if (h.focusState === nextState) continue;
        h.focusState = nextState;

        if (nextState === 'focused') {
          h.rootEl.style.zIndex = '28';
          h.cardEl.style.transform =
            'translateX(-50%) translateY(-14px) scale(1.95) perspective(280px) rotateX(6deg)';
          h.cardEl.style.borderColor = accentColor;
          h.cardEl.style.boxShadow = `0 14px 34px rgba(0,0,0,0.65), 0 0 22px ${accentColor}77`;
          h.stemEl.style.height = '34px';
          h.stemEl.style.opacity = '1';
          h.captionEl.style.opacity = '1';
          h.captionEl.style.transform = 'translateX(-50%) translateY(0)';
        } else if (nextState === 'near') {
          h.rootEl.style.zIndex = '16';
          h.cardEl.style.transform = 'translateX(-50%) translateY(-4px) scale(1.16)';
          h.cardEl.style.borderColor = 'rgba(255,255,255,0.45)';
          h.cardEl.style.boxShadow = '0 8px 20px rgba(0,0,0,0.52)';
          h.stemEl.style.height = '22px';
          h.stemEl.style.opacity = '0.88';
          h.captionEl.style.opacity = '0';
          h.captionEl.style.transform = 'translateX(-50%) translateY(4px)';
        } else {
          h.rootEl.style.zIndex = '8';
          h.cardEl.style.transform = 'translateX(-50%) translateY(0) scale(1)';
          h.cardEl.style.borderColor = 'rgba(255,255,255,0.22)';
          h.cardEl.style.boxShadow = '0 6px 14px rgba(0,0,0,0.45)';
          h.stemEl.style.height = '16px';
          h.stemEl.style.opacity = '0.62';
          h.captionEl.style.opacity = '0';
          h.captionEl.style.transform = 'translateX(-50%) translateY(4px)';
        }
      }
    },
    []
  );

  /**
   * Illuminates vertical light-pillar beacons whenever the puck docks at a visit
   * or approaches within 120m.
   */
  const updateVisitBeacons = useCallback(
    (activeVisitId: string | null, puckLat: number, puckLng: number) => {
      for (const handle of visitHandlesRef.current) {
        const isDocked = handle.visit.id === activeVisitId;
        const distM = isDocked
          ? 0
          : haversineMeters(puckLat, puckLng, handle.visit.lat, handle.visit.lng);
        const nextState: 'idle' | 'near' | 'docked' = isDocked
          ? 'docked'
          : distM <= 120
            ? 'near'
            : 'idle';

        if (handle.litState === nextState) continue;
        handle.litState = nextState;

        if (nextState === 'docked') {
          handle.ringEl.style.opacity = '1';
          handle.pillarEl.style.height = '44px';
          handle.pillarEl.style.opacity = '1';
          handle.pillarEl.style.boxShadow = '0 0 14px rgba(52, 211, 153, 0.95)';
          handle.crownEl.style.transform = 'translateX(-50%) scale(1.45)';
          handle.crownEl.style.backgroundColor = '#34d399';
          handle.crownEl.style.boxShadow = '0 0 14px #34d399';
          handle.labelEl.style.opacity = '1';
          handle.labelEl.style.borderColor = 'rgba(52, 211, 153, 0.72)';
        } else if (nextState === 'near') {
          handle.ringEl.style.opacity = '0.72';
          handle.pillarEl.style.height = '34px';
          handle.pillarEl.style.opacity = '0.92';
          handle.pillarEl.style.boxShadow = '0 0 10px rgba(34, 211, 238, 0.75)';
          handle.crownEl.style.transform = 'translateX(-50%) scale(1.2)';
          handle.crownEl.style.backgroundColor = '#22d3ee';
          handle.crownEl.style.boxShadow = '0 0 10px #22d3ee';
          handle.labelEl.style.opacity = '0.95';
          handle.labelEl.style.borderColor = 'rgba(34, 211, 238, 0.55)';
        } else {
          handle.ringEl.style.opacity = '0';
          handle.pillarEl.style.height = '24px';
          handle.pillarEl.style.opacity = '0.62';
          handle.pillarEl.style.boxShadow = 'none';
          handle.crownEl.style.transform = 'translateX(-50%) scale(1)';
          handle.crownEl.style.backgroundColor = '#e2e8f0';
          handle.crownEl.style.boxShadow = '0 0 6px rgba(255, 255, 255, 0.55)';
          handle.labelEl.style.opacity = '';
          handle.labelEl.style.borderColor = 'rgba(255, 255, 255, 0.14)';
        }
      }
    },
    []
  );

  /**
   * Zero-Worker GPU `line-gradient` Tail Shader (v2.3.0):
   * Runs at native 120Hz with ZERO `GeoJSONSource.setData()` calls during playback.
   * Modulates `line-gradient` directly on `chronomap-route-bloom`, `chronomap-route-mid`,
   * and `chronomap-route-core` using normalized `frame.lineProgress` with strictly
   * ascending stops `0 < tailStart < p < p + 0.001 < 1`.
   */
  const updateActiveRouteTrail = useCallback(
    (map: maplibregl.Map, frame: TelemetryFrame, force = false) => {
      const prebaked = controller.getPrebakedRoute();
      if (!prebaked || !prebaked.hasGeometry || prebaked.tripId !== frame.tripId) {
        return;
      }

      const curSettings = settingsRef.current;
      const effectiveEnable3D = render3DOverrideRef.current ?? curSettings.enable3D;
      const speedGraded = !effectiveEnable3D && curSettings.graphics.cartographic2D;
      const baseGlowScale = clamp(curSettings.graphics.routeGlowIntensity / 100, 0, 1.5);
      const glowScale = clamp(
        renderBloomOverrideRef.current !== null
          ? renderBloomOverrideRef.current
          : baseGlowScale,
        0,
        2.0
      );

      const effectiveStyle = renderStyleOverrideRef.current ?? curSettings.mapStyle;
      const isClayRibbon = effectiveStyle === 'clay';
      const metaKey = `${frame.tripId}:${effectiveStyle}:${speedGraded ? '2' : 'm'}:${curSettings.accentTheme}:${glowScale.toFixed(2)}:${curSettings.routeWidth}`;
      if (
        !force &&
        metaKey === lastTrailMetaRef.current &&
        Math.abs(frame.lineProgress - lastTrailProgressRef.current) < 0.00004
      ) {
        return;
      }

      lastTrailProgressRef.current = frame.lineProgress;
      lastTrailMetaRef.current = metaKey;

      const accent = ACCENT_THEMES[curSettings.accentTheme];
      const activeModeColor =
        MODE_COLORS[frame.mode === 'STILL' ? 'WALKING' : frame.mode];
      const themeColor =
        curSettings.accentTheme === 'CYAN' ? activeModeColor : accent.primary;
      const colorStops = speedGraded
        ? prebaked.speedColorStops
        : prebaked.colorStops;

      const speedNorm = clamp(frame.speedKmh / 110, 0, 1);
      const tailSpan = clamp(0.038 + speedNorm * 0.082, 0.038, 0.12);

      // Zero-worker custom layer guard: only update WebGL flight arc layer when actually attached
      if (map.getLayer(FLIGHT_ARC_LAYER_ID)) {
        flightArcLayerRef.current.setProgress(
          frame.lineProgress,
          themeColor,
          effectiveEnable3D || frame.isFlightArc
        );
      }

      try {
        if (map.getLayer('chronomap-route-bloom')) {
          map.setPaintProperty(
            'chronomap-route-bloom',
            'line-gradient',
            buildCometGradientExpression({
              progress: frame.lineProgress,
              tailSpan,
              colorStops,
              layer: 'bloom',
              themeColor,
            }) as maplibregl.ExpressionSpecification
          );
          map.setPaintProperty(
            'chronomap-route-bloom',
            'line-width',
            curSettings.routeWidth * (isClayRibbon ? 3.2 + speedNorm * 1.6 : 2.8 + speedNorm * 1.6)
          );
          map.setPaintProperty(
            'chronomap-route-bloom',
            'line-blur',
            glowScale > 0 ? Number((9 * Math.max(0.45, glowScale)).toFixed(1)) : 0
          );
          map.setPaintProperty(
            'chronomap-route-bloom',
            'line-opacity',
            glowScale > 0
              ? Math.min(
                  0.98,
                  Number(
                    (((isClayRibbon ? 0.62 : 0.44) + speedNorm * 0.24) * glowScale).toFixed(2)
                  )
                )
              : 0
          );
        }

        if (map.getLayer('chronomap-route-mid')) {
          map.setPaintProperty(
            'chronomap-route-mid',
            'line-gradient',
            buildCometGradientExpression({
              progress: frame.lineProgress,
              tailSpan,
              colorStops,
              layer: 'mid',
              themeColor,
              upcomingColor: isClayRibbon
                ? 'rgba(28, 25, 23, 0.22)'
                : 'rgba(255, 255, 255, 0.14)',
            }) as maplibregl.ExpressionSpecification
          );
          map.setPaintProperty(
            'chronomap-route-mid',
            'line-width',
            curSettings.routeWidth * (isClayRibbon ? 1.28 : 1.12)
          );
        }

        if (map.getLayer('chronomap-route-core')) {
          map.setPaintProperty(
            'chronomap-route-core',
            'line-gradient',
            buildCometGradientExpression({
              progress: frame.lineProgress,
              tailSpan: tailSpan * 0.85,
              colorStops,
              layer: 'core',
              themeColor,
            }) as maplibregl.ExpressionSpecification
          );
          map.setPaintProperty(
            'chronomap-route-core',
            'line-width',
            Math.max(1.4, curSettings.routeWidth * (0.38 + speedNorm * 0.28))
          );
          map.setPaintProperty(
            'chronomap-route-core',
            'line-opacity',
            Number((0.78 + speedNorm * 0.22).toFixed(2))
          );
        }
      } catch {
        // Ignore transient style-not-ready errors during style transitions
      }
    },
    [controller]
  );

  /**
   * Uncapped 120Hz animation frame handler: updates GPU line-gradient tail shader,
   * hardware-composited 3D banking chevron puck & sonar rings, Dynamic lighting,
   * proximity beacons, and zero-allocation critically damped spring-damper camera.
   */
  const applyFrameToMap = useCallback(
    (frame: TelemetryFrame) => {
      const map = mapRef.current;
      if (!map || !styleLoadedRef.current) return;

      const currentTrip = tripRef.current;
      if (!currentTrip || currentTrip.id !== frame.tripId) return;

      const curSettings = settingsRef.current;
      const nowPerf = performance.now();

      // 1. Zero-worker GPU line-gradient comet-tail update (full uncapped refresh rate)
      updateActiveRouteTrail(map, frame, !frame.isPlaying);

      // 2. Direct 120Hz 3D perspective chevron positioning, turn banking (±14°) & stop sonar
      const puck = puckRef.current;
      if (puck) {
        puck.marker.setLngLat([frame.lng, frame.lat]);
        puck.marker.setRotation(frame.bearing);

        const dtPuckSec = clamp((nowPerf - puck.lastMotionTsMs) / 1000, 0.004, 0.05);
        puck.lastMotionTsMs = nowPerf;
        let targetBank = 0;
        if (puck.lastBearing !== undefined && frame.speedKmh >= 1.5) {
          let deltaDeg = ((frame.bearing - puck.lastBearing + 540) % 360) - 180;
          if (deltaDeg < -180) deltaDeg += 360;
          const turnRate = deltaDeg / dtPuckSec; // deg/sec
          targetBank = clamp(turnRate * 0.16, -14, 14);
        }
        puck.lastBearing = frame.bearing;
        puck.bankDeg += (targetBank - puck.bankDeg) * Math.min(1, dtPuckSec * 12);

        const tiltX = curSettings.enable3D ? 24 : 8;
        puck.chevronWrap.style.transform = `translate3d(0, 0, 0) perspective(220px) rotateX(${tiltX}deg) rotateY(${(
          puck.bankDeg * 1.15
        ).toFixed(1)}deg) rotateZ(${(puck.bankDeg * 0.45).toFixed(1)}deg)`;

        // Smoothly emit expanding sonar rings whenever stationary (speed < 1.5 km/h)
        const isStationary = frame.speedKmh < 1.5 || frame.mode === 'STILL';
        puck.sonarWrap.style.opacity = isStationary ? '1' : '0';

        if (puck.lastMode !== frame.mode) {
          puck.lastMode = frame.mode;
          const color = MODE_COLORS[frame.mode];
          puck.leftWing.setAttribute('fill', color);
          puck.rightWing.setAttribute('fill', color);
          puck.rightWing.setAttribute('fill-opacity', '0.72');
          puck.chevronSvg.style.filter = `drop-shadow(0 3px 9px ${color})`;
          puck.sonar.style.borderColor = color;
          puck.sonar.style.backgroundColor = `${color}36`;
          puck.sonar2.style.borderColor = color;
          puck.sonar2.style.backgroundColor = `${color}22`;
        }
      }

      // 3. Illuminate Vertical Light Beacons within 120m or docked + 3D Photo Memory Focus
      updateVisitBeacons(
        frame.activeVisit ? frame.activeVisit.id : null,
        frame.lat,
        frame.lng
      );
      updatePhotoMemoryFocus(frame, currentTrip.durationMs);

      // 3b. Mechanical segment / visit arrival haptic pulse during active playback
      const curVisitId = frame.activeVisit ? frame.activeVisit.id : null;
      const prevHaptic = lastHapticRef.current;
      if (prevHaptic && prevHaptic.tripId === frame.tripId && frame.isPlaying) {
        const modeChanged = prevHaptic.mode !== frame.mode;
        const arrivedAtVisit = curVisitId !== null && curVisitId !== prevHaptic.visitId;
        if (modeChanged || arrivedAtVisit) {
          triggerSegmentPulse();
          playArrivalChime(arrivedAtVisit ? 'visit' : 'mode');
        }
      }
      lastHapticRef.current = {
        tripId: frame.tripId,
        mode: frame.mode,
        visitId: curVisitId,
      };

      // 3c. Dedicated Dynamic Day/Night Full-Scene Lighting, 4-Season Grading & Puck Lighting
      const prevSolar = lastSolarUpdateRef.current;
      const proActive = isProRef.current;
      const effectiveStyle = resolveEffectiveMapStyle(
        renderStyleOverrideRef.current ?? curSettings.mapStyle,
        proActive
      );
      const effectiveEnable3D = render3DOverrideRef.current ?? curSettings.enable3D;
      const effectiveSeasonOverride = proActive
        ? renderSeasonOverrideRef.current ?? curSettings.seasonOverride
        : 'summer';
      const effectiveSeasonalDecorations =
        proActive &&
        (renderSeasonalDecorationsRef.current ?? curSettings.seasonalDecorations);
      const seasonState = computeSeasonState(
        frame.currentTimeMs,
        frame.lat,
        effectiveSeasonOverride
      );

      // Update corridor-scoped 3D seasonal micro-props GeoJSON whenever trip or season changes
      const propsKey = `${frame.tripId}:${seasonState.season}:${effectiveSeasonalDecorations}`;
      if (propsKey !== lastAppliedSeasonPropsKeyRef.current) {
        lastAppliedSeasonPropsKeyRef.current = propsKey;
        const propsSource = map.getSource('chronomap-seasonal-props') as
          | maplibregl.GeoJSONSource
          | undefined;
        if (propsSource) {
          propsSource.setData(
            effectiveSeasonalDecorations
              ? buildSeasonalMicroPropsGeoJson(currentTrip, seasonState.season)
              : EMPTY_FC
          );
        }
      }

      const effectiveGlowScale = clamp(
        renderBloomOverrideRef.current !== null
          ? renderBloomOverrideRef.current
          : curSettings.graphics.routeGlowIntensity / 100,
        0,
        2.0
      );
      const isDeterministic = isDeterministicRenderRef.current;
      const isDynamicMode = effectiveStyle === 'DYNAMIC';
      const solar = computeSolarState(frame.lat, frame.lng, frame.currentTimeMs);
      const valleyMist = computeValleyMistFactor(
        solar,
        seasonState.season,
        proActive && curSettings.graphics.volumetricMist && effectiveEnable3D,
        curSettings.graphics.mistIntensity
      );

      // Toggle continuous expanding LiDAR ground sonar scan ring around moving chevron
      if (puckRef.current) {
        puckRef.current.lidarScanWrap.style.opacity =
          effectiveStyle === 'lidar' ? '1' : '0';
      }

      if (isDynamicMode) {
        const atmo = computeSolarAtmosphere(solar, effectiveStyle, proActive);

        if (puckRef.current) {
          const rad = (-frame.bearing * Math.PI) / 180;
          const localDx =
            atmo.puck.shadowDxPx * Math.cos(rad) - atmo.puck.shadowDyPx * Math.sin(rad);
          const localDy =
            atmo.puck.shadowDxPx * Math.sin(rad) + atmo.puck.shadowDyPx * Math.cos(rad);
          puckRef.current.shadow.style.transform = `translate(calc(-50% + ${localDx.toFixed(
            1
          )}px), calc(-50% + ${localDy.toFixed(1)}px))`;
          puckRef.current.shadow.style.opacity = String(atmo.puck.shadowOpacity);
          puckRef.current.headlamp.style.opacity = String(atmo.puck.headlampOpacity);
          puckRef.current.groundPool.style.opacity = String(atmo.puck.groundPoolOpacity);
        }

        const seasonPaintKey = `${seasonState.season}:${effectiveSeasonalDecorations}:${effectiveEnable3D}:${effectiveStyle}`;
        const seasonChanged = seasonPaintKey !== lastAppliedSeasonPaintKeyRef.current;

        const needsSolarUpdate =
          isDeterministic ||
          seasonChanged ||
          !prevSolar ||
          !prevSolar.enabled ||
          prevSolar.style !== effectiveStyle ||
          (nowPerf - prevSolar.tsMs >= 180 &&
            (Math.abs(solar.elevationDeg - prevSolar.elev) >= 0.35 ||
              Math.abs(solar.azimuthDeg - prevSolar.az) >= 1.1));

        if (needsSolarUpdate) {
          lastAppliedSeasonPaintKeyRef.current = seasonPaintKey;
          lastSolarUpdateRef.current = {
            tsMs: nowPerf,
            elev: solar.elevationDeg,
            az: solar.azimuthDeg,
            enabled: true,
            style: effectiveStyle,
          };
          try {
            map.setLight(atmo.light);
            if (typeof map.setSky === 'function') {
              const baseHorizon = effectiveSeasonalDecorations
                ? blendHexColor(
                    atmo.sky['horizon-color'],
                    seasonState.palette.fogHorizonColor,
                    0.22 * (1 - atmo.darkness)
                  )
                : atmo.sky['horizon-color'];
              const mistColor =
                seasonState.season === 'autumn' ? '#E8E0D5' : '#E3ECF5';
              const horizonColor =
                valleyMist > 0.02
                  ? blendHexColor(baseHorizon, mistColor, valleyMist * 0.48)
                  : baseHorizon;
              const fogColor =
                valleyMist > 0.02
                  ? blendHexColor(atmo.sky['fog-color'], mistColor, valleyMist * 0.62)
                  : atmo.sky['fog-color'];
              map.setSky({
                ...atmo.sky,
                'horizon-color': horizonColor,
                'fog-color': fogColor,
                'horizon-fog-blend': clamp(
                  atmo.sky['horizon-fog-blend'] + valleyMist * 0.32,
                  0,
                  0.94
                ),
                'fog-ground-blend': clamp(
                  atmo.sky['fog-ground-blend'] + valleyMist * 0.36,
                  0,
                  0.88
                ),
              });
            }
            const mapWithFog = map as unknown as {
              setFog?: (fog: unknown) => void;
            };
            if (typeof mapWithFog.setFog === 'function') {
              const mistFogColor =
                valleyMist > 0.02
                  ? blendHexColor(
                      atmo.fog.color,
                      seasonState.season === 'autumn' ? '#E8E0D5' : '#E4EEF7',
                      valleyMist * 0.58
                    )
                  : atmo.fog.color;
              mapWithFog.setFog({
                ...atmo.fog,
                color: mistFogColor,
              });
            }

            applyDynamicCityLighting(
              map,
              atmo,
              cachedRoadLayersRef.current,
              cachedWaterLayersRef.current,
              cachedLabelLayersRef.current,
              curSettings.graphics
            );

            applySeasonalMapGrading(
              map,
              seasonState,
              effectiveStyle,
              effectiveEnable3D,
              effectiveSeasonalDecorations,
              curSettings.graphics,
              atmo.darkness,
              cachedWaterLayersRef.current,
              atmo
            );

            if (map.getLayer('chronomap-route-bloom')) {
              map.setPaintProperty(
                'chronomap-route-bloom',
                'line-opacity',
                effectiveGlowScale > 0
                  ? Math.min(
                      0.96,
                      Number(
                        (0.46 * effectiveGlowScale * atmo.routeGlowOpacityBoost).toFixed(
                          2
                        )
                      )
                    )
                  : 0
              );
            }
          } catch {
            // Ignore transient style-not-ready errors
          }
        }

        // Warm architectural window-light shimmer on tall 3D buildings in dusk/night
        if (
          effectiveEnable3D &&
          curSettings.graphics.scenery3D &&
          map.getLayer('chronomap-3d-window-lights') &&
          (isDeterministic || nowPerf - lastWindowShimmerMsRef.current >= 240)
        ) {
          lastWindowShimmerMsRef.current = nowPerf;
          const duskFactor = clamp((6 - solar.elevationDeg) / 14, 0, 1);
          const nightScale = clamp(curSettings.graphics.nightIntensity / 100, 0.5, 1.3);
          const shimmerPhase = isDeterministic
            ? frame.progress * Math.PI * 10
            : nowPerf * 0.0022;
          const shimmer = 0.86 + 0.14 * Math.sin(shimmerPhase);
          const windowOpacity = Number(
            clamp(duskFactor * 0.44 * nightScale * shimmer, 0, 0.72).toFixed(3)
          );
          try {
            map.setPaintProperty(
              'chronomap-3d-window-lights',
              'fill-extrusion-opacity',
              windowOpacity
            );
          } catch {
            // Ignore transient style errors
          }
        }
      } else {
        if (puckRef.current) {
          puckRef.current.shadow.style.opacity = '0';
          puckRef.current.headlamp.style.opacity =
            effectiveStyle === 'DARK' ? '0.65' : '0';
          puckRef.current.groundPool.style.opacity =
            effectiveStyle === 'DARK' ? '0.5' : '0';
        }
        const seasonPaintKey = `${seasonState.season}:${effectiveSeasonalDecorations}:${effectiveEnable3D}:${effectiveStyle}:${Math.round(valleyMist * 10)}`;
        if (
          isDeterministic ||
          seasonPaintKey !== lastAppliedSeasonPaintKeyRef.current ||
          prevSolar?.enabled
        ) {
          lastAppliedSeasonPaintKeyRef.current = seasonPaintKey;
          applySeasonalMapGrading(
            map,
            seasonState,
            effectiveStyle,
            effectiveEnable3D,
            effectiveSeasonalDecorations,
            curSettings.graphics,
            effectiveStyle === 'DARK' || effectiveStyle === 'lidar' ? 0.85 : 0.08,
            cachedWaterLayersRef.current
          );

          // Apply Dawn & Autumn Valley Mist to MapLibre sky/fog in Day/Sat/Clay 3D modes
          if (
            effectiveEnable3D &&
            (effectiveStyle === 'DAYLIGHT' ||
              effectiveStyle === 'SATELLITE' ||
              effectiveStyle === 'clay')
          ) {
            const mistTint =
              effectiveStyle === 'clay'
                ? '#F0EAE0'
                : seasonState.season === 'autumn'
                  ? '#E8DFD3'
                  : '#DCE8F5';
            try {
              if (typeof map.setSky === 'function' && valleyMist > 0.02) {
                map.setSky({
                  'sky-color': effectiveStyle === 'clay' ? '#EAE5DC' : '#85B6EC',
                  'sky-horizon-blend': 0.58,
                  'horizon-color': mistTint,
                  'horizon-fog-blend': clamp(0.45 + valleyMist * 0.42, 0.45, 0.92),
                  'fog-color': mistTint,
                  'fog-ground-blend': clamp(0.28 + valleyMist * 0.48, 0.28, 0.84),
                  'atmosphere-blend': 0.65,
                });
              }
              const mapWithFog = map as unknown as {
                setFog?: (fog: unknown) => void;
              };
              if (typeof mapWithFog.setFog === 'function' && valleyMist > 0.02) {
                mapWithFog.setFog({
                  color: mistTint,
                  'high-color': effectiveStyle === 'clay' ? '#F5F1E8' : '#A9CCF2',
                  'space-color': '#1E3A5F',
                  'star-intensity': 0,
                });
              }
            } catch {
              // Ignore transient sky/fog errors
            }
          }
        }
        // Subtle architectural window shimmer in static DARK mode when 3D Scenery is enabled
        if (
          effectiveEnable3D &&
          curSettings.graphics.scenery3D &&
          map.getLayer('chronomap-3d-window-lights') &&
          (isDeterministic || nowPerf - lastWindowShimmerMsRef.current >= 280)
        ) {
          lastWindowShimmerMsRef.current = nowPerf;
          const darkBase =
            effectiveStyle === 'DARK'
              ? 0.28
              : effectiveStyle === 'SATELLITE'
                ? 0.12
                : 0;
          const shimmerPhase = isDeterministic
            ? frame.progress * Math.PI * 8
            : nowPerf * 0.002;
          const shimmer = 0.88 + 0.12 * Math.sin(shimmerPhase);
          try {
            map.setPaintProperty(
              'chronomap-3d-window-lights',
              'fill-extrusion-opacity',
              Number((darkBase * shimmer).toFixed(3))
            );
          } catch {
            // Ignore transient style errors
          }
        }
        if (prevSolar?.enabled) {
          lastSolarUpdateRef.current = {
            tsMs: nowPerf,
            elev: 0,
            az: 0,
            enabled: false,
            style: effectiveStyle,
          };
          try {
            map.setLight({
              anchor: 'viewport',
              color: '#ffffff',
              intensity: 0.5,
              position: [1.15, 210, 30],
            });
            if (map.getLayer('chronomap-solar-veil') && !effectiveSeasonalDecorations) {
              map.setPaintProperty('chronomap-solar-veil', 'background-opacity', 0);
            }
            if (map.getLayer('chronomap-route-bloom')) {
              map.setPaintProperty(
                'chronomap-route-bloom',
                'line-opacity',
                effectiveGlowScale > 0
                  ? Math.min(0.95, Number((0.46 * effectiveGlowScale).toFixed(2)))
                  : 0
              );
            }
          } catch {
            // Ignore transient style errors
          }
        }
      }

      // 4. Critically Damped Spring-Damper Camera Physics with Look-Ahead & Speed Breathing
      if (isStagingRef.current || isDeterministicRenderRef.current) return;

      const mode = cameraModeRef.current;
      const inCinemaDirector = cinemaModeRef.current && mode !== 'FREE';
      if (mode === 'CHASE' || mode === 'DRONE' || inCinemaDirector) {
        const cam = springCamRef.current;
        if (nowPerf < cam.transitionUntilMs) {
          cam.lastTimestampMs = nowPerf;
          return;
        }

        const isDrone = mode === 'DRONE' || inCinemaDirector;
        const flightArcs = controller.getFlightArcs();
        const activeArc =
          frame.isFlightArc &&
          frame.flightArcIndex >= 0 &&
          frame.flightArcIndex < flightArcs.length
            ? flightArcs[frame.flightArcIndex]
            : null;
        const flightContext: FlightCameraContext | null = activeArc
          ? {
              distanceM: activeArc.distanceM,
              arcProgress: frame.flightArcProgress,
            }
          : null;
        const stabilized = resolveStabilizedCameraTargetsInPlace(
          cam,
          {
            speedKmh: frame.speedKmh,
            mode: frame.mode,
            enable3D: curSettings.enable3D,
            isDrone,
            speedPreset: frame.speedPreset,
            activeSegmentKind: frame.activeSegment?.kind ?? null,
            activeSegmentDistanceM: frame.activeSegment?.distanceM ?? 0,
            flightContext,
          },
          nowPerf,
          stabilizedTargetRef.current
        );

        let targetZoom = stabilized.zoom;
        let targetPitch = stabilized.pitch;
        let targetBearing =
          frame.mode === 'STILL' ? cam.bearing.value : frame.bearing;

        if (inCinemaDirector) {
          const driftDeg = Math.sin((nowPerf / 25000) * Math.PI * 2) * 18;
          const baseHeading =
            frame.mode === 'STILL' ? cam.bearing.value : frame.bearing;
          targetBearing = (baseHeading + driftDeg + 360) % 360;
          if (!curSettings.enable3D) {
            targetPitch = 0;
          }
        }

        // Velocity-scaled look-ahead lead inversely scaled by playback multiplier (15m..50m at 1x -> 0m at 60x/300x)
        const leadMeters = computeLookAheadMeters(
          frame.speedKmh,
          frame.mode !== 'STILL' && frame.mode !== 'FLYING',
          frame.effectiveMultiplier
        );
        const leadCenter = offsetLatLngMeters(
          frame.lat,
          frame.lng,
          frame.bearing,
          isDrone ? leadMeters * 1.15 : leadMeters
        );

        if (!cam.initialized) {
          cam.lng.value = leadCenter.lng;
          cam.lng.velocity = 0;
          cam.lat.value = leadCenter.lat;
          cam.lat.velocity = 0;
          cam.bearing.value = targetBearing;
          cam.bearing.velocity = 0;
          cam.zoom.value = targetZoom;
          cam.zoom.velocity = 0;
          cam.pitch.value = targetPitch;
          cam.pitch.velocity = 0;
          cam.lastTimestampMs = nowPerf;
          cam.initialized = true;
        } else {
          // Clamped dt <= 0.05s guarantees zero overshoot on frame spikes (zero heap allocations)
          const dtSec = clamp((nowPerf - cam.lastTimestampMs) / 1000, 0.004, 0.05);
          cam.lastTimestampMs = nowPerf;

          stepCriticalSpringInPlace(cam.lng, leadCenter.lng, 0.24, dtSec);
          stepCriticalSpringInPlace(cam.lat, leadCenter.lat, 0.24, dtSec);
          stepCriticalSpringInPlace(
            cam.zoom,
            targetZoom,
            CAMERA_ZOOM_SMOOTH_TIME_SEC,
            dtSec
          );
          stepCriticalSpringInPlace(
            cam.pitch,
            targetPitch,
            CAMERA_PITCH_SMOOTH_TIME_SEC,
            dtSec
          );
          if (frame.mode !== 'STILL' || inCinemaDirector) {
            stepAngleSpringInPlace(
              cam.bearing,
              targetBearing,
              inCinemaDirector ? 0.65 : isDrone ? 0.38 : 0.45,
              dtSec
            );
          }
        }

        map.jumpTo({
          center: [cam.lng.value, cam.lat.value],
          zoom: cam.zoom.value,
          pitch: cam.pitch.value,
          bearing: cam.bearing.value,
        });
      }
    },
    [updateVisitBeacons, updatePhotoMemoryFocus, updateActiveRouteTrail]
  );

  /**
   * Re-attaches all custom ChronoMap sources & layers (3D buildings without DEM
   * terrain draping, heatmap, static pre-baked ghost & active lineMetrics routes)
   * idempotently on every style.load.
   */
  const syncCustomSourcesAndLayers = useCallback(
    (map: maplibregl.Map) => {
      const curSettings = settingsRef.current;
      const accent = ACCENT_THEMES[curSettings.accentTheme];
      const prebaked = controller.getPrebakedRoute();
      const snap = controller.getSnapshot();

      // 0. Inspect base style layers once & insert full-world `chronomap-solar-veil`
      const { firstOverlayLayerId, roads, water, labels } =
        inspectDynamicBaseLayers(map);
      cachedRoadLayersRef.current = roads;
      cachedWaterLayersRef.current = water;
      cachedLabelLayersRef.current = labels;

      if (!map.getLayer('chronomap-solar-veil')) {
        try {
          map.addLayer(
            {
              id: 'chronomap-solar-veil',
              type: 'background',
              paint: {
                'background-color': '#040711',
                'background-opacity': 0,
              },
            },
            firstOverlayLayerId
          );
        } catch {
          // Fallback without beforeId if style layer ordering changed
          map.addLayer({
            id: 'chronomap-solar-veil',
            type: 'background',
            paint: {
              'background-color': '#040711',
              'background-opacity': 0,
            },
          });
        }
      }

      // Always keep terrain flat (`null`) to reserve 100% of GPU & network sockets for fast tiles
      ensureFlatTerrain(map);

      const effectiveStyle = renderStyleOverrideRef.current ?? curSettings.mapStyle;
      const effectiveEnable3D = render3DOverrideRef.current ?? curSettings.enable3D;
      const gfx = curSettings.graphics;
      const isLidarMap = effectiveStyle === 'lidar';

      // 1. OpenFreeMap Planet vector source: 3D Canopy, Shadows, Architectural Buildings,
      //    Rooftop Rim-Lights, LiDAR Centerlines, Dusk/Night Window Shimmer + 2D Swiss Layers
      if (!map.getSource('openfreemap-3d')) {
        map.addSource('openfreemap-3d', {
          type: 'vector',
          url: 'https://tiles.openfreemap.org/planet',
        });
      }

      const isLightMap =
        effectiveStyle === 'DAYLIGHT' ||
        effectiveStyle === 'DYNAMIC' ||
        effectiveStyle === 'clay';
      const isDarkMap = effectiveStyle === 'DARK' || isLidarMap;
      const isSatMap = effectiveStyle === 'SATELLITE';

      // 1a-0. LiDAR Scan Crisp Cyan Street Centerlines (visible exclusively in `'lidar'` mode)
      if (!map.getLayer('chronomap-lidar-road-centerlines')) {
        map.addLayer({
          id: 'chronomap-lidar-road-centerlines',
          type: 'line',
          source: 'openfreemap-3d',
          'source-layer': 'transportation',
          minzoom: 11,
          filter: [
            'in',
            ['get', 'class'],
            ['literal', ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'service']],
          ],
          layout: {
            visibility: isLidarMap ? 'visible' : 'none',
            'line-cap': 'round',
            'line-join': 'round',
          },
          paint: {
            'line-color': '#06B6D4',
            'line-width': [
              'interpolate',
              ['linear'],
              ['zoom'],
              11,
              0.45,
              14,
              0.85,
              17,
              1.35,
            ],
            'line-opacity': 0.34,
          },
        });
      }

      // 1a. 2D Swiss Cartographic Road/Bridge Hierarchy Casings & Dashed Rail Lines
      if (!map.getLayer('chronomap-2d-road-casings')) {
        map.addLayer({
          id: 'chronomap-2d-road-casings',
          type: 'line',
          source: 'openfreemap-3d',
          'source-layer': 'transportation',
          minzoom: 11,
          filter: [
            'in',
            ['get', 'class'],
            ['literal', ['motorway', 'trunk', 'primary', 'secondary', 'tertiary']],
          ],
          layout: {
            visibility:
              !curSettings.enable3D && gfx.cartographic2D ? 'visible' : 'none',
            'line-cap': 'round',
            'line-join': 'round',
          },
          paint: {
            'line-color': isLightMap
              ? '#94a3b8'
              : isSatMap
                ? 'rgba(15, 23, 42, 0.72)'
                : '#1e293b',
            'line-width': [
              'interpolate',
              ['linear'],
              ['zoom'],
              11,
              1.4,
              14,
              4.2,
              17,
              9.5,
            ],
            'line-opacity': isLightMap ? 0.36 : 0.44,
          },
        });
      }

      if (!map.getLayer('chronomap-2d-rail-lines')) {
        map.addLayer({
          id: 'chronomap-2d-rail-lines',
          type: 'line',
          source: 'openfreemap-3d',
          'source-layer': 'transportation',
          minzoom: 11.5,
          filter: ['in', ['get', 'class'], ['literal', ['rail', 'transit']]],
          layout: {
            visibility:
              !curSettings.enable3D && gfx.cartographic2D ? 'visible' : 'none',
            'line-cap': 'butt',
            'line-join': 'round',
          },
          paint: {
            'line-color': isLightMap ? '#475569' : '#94a3b8',
            'line-width': ['interpolate', ['linear'], ['zoom'], 11.5, 1.1, 16, 2.4],
            'line-dasharray': [3, 2.5],
            'line-opacity': 0.56,
          },
        });
      }

      // 1b. 2D Architectural Building Footprint Shadows, Fills & Swiss Hairline Outlines
      if (!map.getLayer('chronomap-2d-building-shadows')) {
        map.addLayer({
          id: 'chronomap-2d-building-shadows',
          type: 'fill',
          source: 'openfreemap-3d',
          'source-layer': 'building',
          minzoom: 13.5,
          layout: {
            visibility:
              !curSettings.enable3D && gfx.cartographic2D && gfx.buildingShadows
                ? 'visible'
                : 'none',
          },
          paint: {
            'fill-color': '#020409',
            'fill-opacity': isLightMap ? 0.16 : 0.3,
            'fill-translate': [2.5, 3],
          },
        });
      }

      if (!map.getLayer('chronomap-2d-building-footprints')) {
        map.addLayer({
          id: 'chronomap-2d-building-footprints',
          type: 'fill',
          source: 'openfreemap-3d',
          'source-layer': 'building',
          minzoom: 13.5,
          layout: {
            visibility:
              !curSettings.enable3D && gfx.cartographic2D ? 'visible' : 'none',
          },
          paint: {
            'fill-color': isLightMap
              ? '#dfd9c9'
              : isSatMap
                ? '#1e293b'
                : '#152033',
            'fill-opacity': isSatMap ? 0.42 : 0.72,
          },
        });
      }

      if (!map.getLayer('chronomap-2d-building-outlines')) {
        map.addLayer({
          id: 'chronomap-2d-building-outlines',
          type: 'line',
          source: 'openfreemap-3d',
          'source-layer': 'building',
          minzoom: 14,
          layout: {
            visibility:
              !curSettings.enable3D && gfx.cartographic2D ? 'visible' : 'none',
          },
          paint: {
            'line-color': isLightMap ? '#a8a08e' : '#334866',
            'line-width': 0.75,
            'line-opacity': isSatMap ? 0.52 : 0.72,
          },
        });
      }

      const effectiveSeasonOverride =
        renderSeasonOverrideRef.current ?? curSettings.seasonOverride;
      const effectiveSeasonalDecorations =
        renderSeasonalDecorationsRef.current ?? curSettings.seasonalDecorations;
      const initialSeasonState = computeSeasonState(
        snap?.currentTimeMs ?? tripRef.current?.startTimeMs ?? Date.now(),
        snap?.lat ?? tripRef.current?.waypoints[0]?.lat ?? 50,
        effectiveSeasonOverride
      );
      const initialSeasonPalette = SEASON_PALETTES[initialSeasonState.season];

      // 1c. 3D Seasonal Foliage Canopies (Park & Landcover Relief Extrusions)
      if (!map.getLayer('chronomap-3d-parks')) {
        map.addLayer({
          id: 'chronomap-3d-parks',
          type: 'fill-extrusion',
          source: 'openfreemap-3d',
          'source-layer': 'park',
          minzoom: 13.5,
          layout: {
            visibility:
              effectiveEnable3D && gfx.scenery3D && effectiveSeasonalDecorations
                ? 'visible'
                : 'none',
          },
          paint: {
            'fill-extrusion-color': initialSeasonPalette.foliageColors[1],
            'fill-extrusion-vertical-gradient': true,
            'fill-extrusion-height': [
              'interpolate',
              ['linear'],
              ['zoom'],
              13.5,
              0,
              14.6,
              4.2,
            ],
            'fill-extrusion-base': 0,
            'fill-extrusion-opacity': isSatMap ? 0.28 : 0.52,
          },
        });
      }

      if (!map.getLayer('chronomap-3d-foliage')) {
        map.addLayer({
          id: 'chronomap-3d-foliage',
          type: 'fill-extrusion',
          source: 'openfreemap-3d',
          'source-layer': 'landcover',
          filter: [
            'in',
            ['get', 'class'],
            ['literal', ['wood', 'forest', 'grass']],
          ],
          minzoom: 13.5,
          layout: {
            visibility:
              effectiveEnable3D && gfx.scenery3D && effectiveSeasonalDecorations
                ? 'visible'
                : 'none',
          },
          paint: {
            'fill-extrusion-color': [
              'match',
              ['get', 'class'],
              'wood',
              initialSeasonPalette.foliageColors[0],
              'forest',
              initialSeasonPalette.foliageColors[1],
              initialSeasonPalette.foliageColors[2],
            ],
            'fill-extrusion-vertical-gradient': true,
            'fill-extrusion-height': [
              'interpolate',
              ['linear'],
              ['zoom'],
              13.5,
              0,
              14.6,
              [
                'match',
                ['get', 'class'],
                'wood',
                7.2,
                'forest',
                8.2,
                3.6,
              ],
            ],
            'fill-extrusion-base': 0,
            'fill-extrusion-opacity': isSatMap ? 0.34 : 0.64,
          },
        });
      }

      // 1c-2. Corridor-Scoped 3D Seasonal Micro-Props (Blossoms, Crowns, Maples, Ice Spires & Lanterns)
      if (!map.getSource('chronomap-seasonal-props')) {
        map.addSource('chronomap-seasonal-props', {
          type: 'geojson',
          data: effectiveSeasonalDecorations
            ? buildSeasonalMicroPropsGeoJson(tripRef.current, initialSeasonState.season)
            : EMPTY_FC,
        });
      }

      if (!map.getLayer('chronomap-3d-seasonal-props')) {
        map.addLayer({
          id: 'chronomap-3d-seasonal-props',
          type: 'fill-extrusion',
          source: 'chronomap-seasonal-props',
          minzoom: 14,
          layout: {
            visibility:
              effectiveEnable3D && gfx.scenery3D && effectiveSeasonalDecorations
                ? 'visible'
                : 'none',
          },
          paint: {
            'fill-extrusion-color': ['coalesce', ['get', 'color'], '#34d399'],
            'fill-extrusion-base': ['coalesce', ['get', 'base'], 0],
            'fill-extrusion-height': ['coalesce', ['get', 'height'], 5],
            'fill-extrusion-vertical-gradient': true,
            'fill-extrusion-opacity': isSatMap ? 0.72 : 0.92,
          },
        });
      }

      // 1d. 3D Building Ground-Contact AO Shadows + Architectural 3D Extrusions + Winter Snow Roofs
      if (!map.getLayer('chronomap-3d-building-shadows')) {
        map.addLayer({
          id: 'chronomap-3d-building-shadows',
          type: 'fill',
          source: 'openfreemap-3d',
          'source-layer': 'building',
          minzoom: 12.2,
          layout: {
            visibility:
              effectiveEnable3D && (gfx.buildingShadows || effectiveStyle === 'clay')
                ? 'visible'
                : 'none',
          },
          paint: {
            'fill-color': effectiveStyle === 'clay' ? '#1C1917' : '#020409',
            'fill-opacity': build3DBuildingOpacityRamp(
              effectiveStyle === 'clay' ? 0.42 : 0.32
            ),
            'fill-translate': effectiveStyle === 'clay' ? [5, 6] : [4, 5],
          },
        });
      }

      if (!map.getLayer('chronomap-3d-buildings')) {
        const buildingColor =
          effectiveStyle === 'clay'
            ? '#FAF7F2'
            : isLidarMap
              ? '#081826'
              : isLightMap
                ? '#E5DEC9'
                : isSatMap
                  ? '#1e293b'
                  : '#162235';
        const buildingPeakOpacity =
          effectiveStyle === 'clay'
            ? 0.96
            : isLidarMap
              ? 0.72
              : isSatMap
                ? 0.62
                : 0.92;
        map.addLayer({
          id: 'chronomap-3d-buildings',
          type: 'fill-extrusion',
          source: 'openfreemap-3d',
          'source-layer': 'building',
          minzoom: 12.2,
          layout: {
            visibility: effectiveEnable3D ? 'visible' : 'none',
          },
          paint: {
            'fill-extrusion-color': buildingColor,
            'fill-extrusion-vertical-gradient': true,
            'fill-extrusion-height': [
              'interpolate',
              ['linear'],
              ['zoom'],
              12.2,
              0,
              13.0,
              ['coalesce', ['get', 'render_height'], ['get', 'height'], 12],
            ],
            'fill-extrusion-base': [
              'interpolate',
              ['linear'],
              ['zoom'],
              12.2,
              0,
              13.0,
              ['coalesce', ['get', 'render_min_height'], ['get', 'min_height'], 0],
            ],
            'fill-extrusion-opacity': build3DBuildingOpacityRamp(buildingPeakOpacity),
          },
        });
      }

      // 1d-2. 3D Snow-Capped Roofs (Winter + 3D Mode)
      if (!map.getLayer('chronomap-3d-snow-roofs')) {
        map.addLayer({
          id: 'chronomap-3d-snow-roofs',
          type: 'fill-extrusion',
          source: 'openfreemap-3d',
          'source-layer': 'building',
          minzoom: 13.5,
          layout: {
            visibility:
              effectiveEnable3D &&
              effectiveSeasonalDecorations &&
              initialSeasonState.season === 'winter'
                ? 'visible'
                : 'none',
          },
          paint: {
            'fill-extrusion-color': '#F1F5F9',
            'fill-extrusion-base': [
              'coalesce',
              ['get', 'render_height'],
              ['get', 'height'],
              12,
            ],
            'fill-extrusion-height': [
              '+',
              ['coalesce', ['get', 'render_height'], ['get', 'height'], 12],
              0.65,
            ],
            'fill-extrusion-opacity': [
              'interpolate',
              ['linear'],
              ['zoom'],
              13.5,
              0,
              14.5,
              isSatMap ? 0.74 : 0.94,
            ],
          },
        });
      }

      // 1e. 3D Warm Architectural Window-Light Shimmer on Tall Buildings (Dusk/Night)
      if (!map.getLayer('chronomap-3d-window-lights')) {
        map.addLayer({
          id: 'chronomap-3d-window-lights',
          type: 'fill-extrusion',
          source: 'openfreemap-3d',
          'source-layer': 'building',
          minzoom: 13.8,
          filter: [
            '>=',
            ['coalesce', ['get', 'render_height'], ['get', 'height'], 0],
            18,
          ],
          layout: {
            visibility:
              curSettings.enable3D && gfx.scenery3D ? 'visible' : 'none',
          },
          paint: {
            'fill-extrusion-color': [
              'interpolate',
              ['linear'],
              ['coalesce', ['get', 'render_height'], ['get', 'height'], 20],
              18,
              '#f59e0b',
              42,
              '#fbbf24',
              80,
              '#fde68a',
            ],
            'fill-extrusion-vertical-gradient': true,
            'fill-extrusion-base': [
              'interpolate',
              ['linear'],
              ['zoom'],
              13.8,
              0,
              14.8,
              [
                '*',
                ['coalesce', ['get', 'render_height'], ['get', 'height'], 20],
                0.34,
              ],
            ],
            'fill-extrusion-height': [
              'interpolate',
              ['linear'],
              ['zoom'],
              13.8,
              0,
              14.8,
              [
                '*',
                ['coalesce', ['get', 'render_height'], ['get', 'height'], 20],
                0.92,
              ],
            ],
            'fill-extrusion-opacity': isDarkMap ? 0.26 : 0,
          },
        });
      }

      // 1f. 3D Rooftop Rim-Light Outlines (offset toward roof contour; smooth ramp 12.2–13.0)
      if (!map.getLayer('chronomap-3d-roof-rim')) {
        map.addLayer({
          id: 'chronomap-3d-roof-rim',
          type: 'line',
          source: 'openfreemap-3d',
          'source-layer': 'building',
          minzoom: 12.2,
          layout: {
            visibility:
              effectiveEnable3D &&
              (gfx.scenery3D || isLidarMap || effectiveStyle === 'clay')
                ? 'visible'
                : 'none',
          },
          paint: {
            'line-color': isLidarMap
              ? '#22D3EE'
              : effectiveStyle === 'clay'
                ? '#D6CEC0'
                : isDarkMap
                  ? '#38bdf8'
                  : isLightMap
                    ? '#f8fafc'
                    : '#94a3b8',
            'line-width': isLidarMap ? 1.5 : effectiveStyle === 'clay' ? 1.15 : 0.95,
            'line-opacity': build3DBuildingOpacityRamp(
              isLidarMap
                ? 0.92
                : effectiveStyle === 'clay'
                  ? 0.68
                  : isDarkMap
                    ? 0.36
                    : 0.28
            ),
            'line-translate': [0, -4],
          },
        });
      }

      // 2. All-Time Heatmap source & layers
      if (!map.getSource('alltime-heatmap')) {
        map.addSource('alltime-heatmap', {
          type: 'geojson',
          data: heatmapGeoJsonRef.current ?? EMPTY_FC,
        });
      }

      if (!map.getLayer('alltime-heatmap-routes')) {
        map.addLayer({
          id: 'alltime-heatmap-routes',
          type: 'line',
          source: 'alltime-heatmap',
          filter: ['==', ['get', 'kind'], 'route'],
          layout: {
            visibility: showHeatmapRef.current ? 'visible' : 'none',
            'line-cap': 'round',
            'line-join': 'round',
          },
          paint: {
            'line-color': accent.primary,
            'line-width': 2.2,
            'line-opacity': 0.28,
          },
        });
      }

      if (!map.getLayer('alltime-heatmap-density')) {
        map.addLayer({
          id: 'alltime-heatmap-density',
          type: 'heatmap',
          source: 'alltime-heatmap',
          filter: ['==', ['get', 'kind'], 'heat'],
          layout: {
            visibility: showHeatmapRef.current ? 'visible' : 'none',
          },
          paint: {
            'heatmap-weight': ['coalesce', ['get', 'weight'], 0.8],
            'heatmap-intensity': ['interpolate', ['linear'], ['zoom'], 4, 0.8, 14, 2.2],
            'heatmap-radius': ['interpolate', ['linear'], ['zoom'], 4, 10, 14, 26],
            'heatmap-opacity': 0.72,
            'heatmap-color': [
              'interpolate',
              ['linear'],
              ['heatmap-density'],
              0,
              'rgba(0,0,0,0)',
              0.2,
              'rgba(34,211,238,0.45)',
              0.45,
              'rgba(52,211,153,0.68)',
              0.7,
              'rgba(251,191,36,0.82)',
              1,
              'rgba(244,63,94,0.95)',
            ],
          },
        });
      }

      // 3. Static Ghost Route source & layer (uploaded once per trip)
      if (!map.getSource('ghost-route')) {
        map.addSource('ghost-route', {
          type: 'geojson',
          data: prebaked?.geojson ?? EMPTY_FC,
        });
      }

      if (!map.getLayer('ghost-route-line')) {
        map.addLayer({
          id: 'ghost-route-line',
          type: 'line',
          source: 'ghost-route',
          layout: {
            'line-cap': 'round',
            'line-join': 'round',
          },
          paint: {
            'line-color': curSettings.mapStyle === 'DAYLIGHT' ? '#475569' : '#94a3b8',
            'line-width': Math.max(2, curSettings.routeWidth * 0.75),
            'line-opacity': curSettings.mapStyle === 'SATELLITE' ? 0.38 : 0.25,
          },
        });
      }

      // 4. Zero-Worker GPU `line-gradient` Comet-Tail Energy Ribbon (Bloom + Mid + Core)
      // Full trip LineString is uploaded ONCE with `lineMetrics: true` (zero per-frame setData!).
      const speedGraded = !curSettings.enable3D && curSettings.graphics.cartographic2D;
      const glowScale = clamp(curSettings.graphics.routeGlowIntensity / 100, 0, 1.5);
      if (!map.getSource('active-route')) {
        map.addSource('active-route', {
          type: 'geojson',
          lineMetrics: true,
          data: prebaked?.geojson ?? EMPTY_FC,
        });
      }

      const initialProgress = snap ? snap.lineProgress : 0.002;
      const initialStops = prebaked
        ? speedGraded
          ? prebaked.speedColorStops
          : prebaked.colorStops
        : [];
      const initialThemeColor =
        curSettings.accentTheme === 'CYAN'
          ? MODE_COLORS[snap && snap.mode !== 'STILL' ? snap.mode : 'WALKING']
          : accent.primary;

      if (!map.getLayer('chronomap-route-bloom')) {
        map.addLayer({
          id: 'chronomap-route-bloom',
          type: 'line',
          source: 'active-route',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: {
            'line-gradient': buildCometGradientExpression({
              progress: initialProgress,
              colorStops: initialStops,
              layer: 'bloom',
              themeColor: initialThemeColor,
            }) as maplibregl.ExpressionSpecification,
            'line-width': curSettings.routeWidth * 3.0,
            'line-blur': glowScale > 0 ? Number((9 * Math.max(0.5, glowScale)).toFixed(1)) : 0,
            'line-opacity': glowScale > 0 ? Math.min(0.92, Number((0.46 * glowScale).toFixed(2))) : 0,
          },
        });
      }

      if (!map.getLayer('chronomap-route-mid')) {
        map.addLayer({
          id: 'chronomap-route-mid',
          type: 'line',
          source: 'active-route',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: {
            'line-gradient': buildCometGradientExpression({
              progress: initialProgress,
              colorStops: initialStops,
              layer: 'mid',
              themeColor: initialThemeColor,
              upcomingColor: 'rgba(255, 255, 255, 0.14)',
            }) as maplibregl.ExpressionSpecification,
            'line-width': curSettings.routeWidth * 1.12,
            'line-opacity': 0.96,
          },
        });
      }

      if (!map.getLayer('chronomap-route-core')) {
        map.addLayer({
          id: 'chronomap-route-core',
          type: 'line',
          source: 'active-route',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: {
            'line-gradient': buildCometGradientExpression({
              progress: initialProgress,
              colorStops: initialStops,
              layer: 'core',
              themeColor: initialThemeColor,
            }) as maplibregl.ExpressionSpecification,
            'line-width': Math.max(1.4, curSettings.routeWidth * 0.42),
            'line-opacity': 0.86,
          },
        });
      }

      // 5. Conditional Custom 3D Parabolic Flight Arc WebGL Layer (ONLY on trips with FLYING segments)
      syncFlightArcLayer(map, tripRef.current, controller, flightArcLayerRef.current);
      if (map.getLayer(FLIGHT_ARC_LAYER_ID)) {
        flightArcLayerRef.current.setProgress(
          initialProgress,
          initialThemeColor,
          effectiveEnable3D || Boolean(snap?.isFlightArc)
        );
      }

      // Apply curated architectural style transforms for Clay Maquette & LiDAR Scan
      applyArchitecturalStyleTransform(map, effectiveStyle, roads, water, labels);

      // Enforce true 2D vs 3D + terrain + custom graphics + seasonal visibility across ALL layers
      applySceneryAndBuildingVisibility(
        map,
        effectiveEnable3D,
        curSettings.graphics,
        effectiveSeasonalDecorations,
        initialSeasonState.season,
        effectiveStyle
      );

      lastAppliedSeasonPropsKeyRef.current = '';
      lastAppliedSeasonPaintKeyRef.current = '';

      if (!puckRef.current) {
        const puckEl = createPuckElement();
        const puckMarker = new maplibregl.Marker({
          element: puckEl.root,
          anchor: 'center',
          pitchAlignment: 'map',
          rotationAlignment: 'map',
        })
          .setLngLat([-122.42, 37.79])
          .addTo(map);

        if (!tripRef.current) {
          puckEl.root.style.display = 'none';
        }

        puckRef.current = {
          marker: puckMarker,
          groundPool: puckEl.groundPool,
          headlamp: puckEl.headlamp,
          shadow: puckEl.shadow,
          lidarScanWrap: puckEl.lidarScanWrap,
          sonarWrap: puckEl.sonarWrap,
          sonar: puckEl.sonar,
          sonar2: puckEl.sonar2,
          chevronWrap: puckEl.chevronWrap,
          chevronSvg: puckEl.chevronSvg,
          leftWing: puckEl.leftWing,
          rightWing: puckEl.rightWing,
          bankDeg: 0,
          lastMotionTsMs: performance.now(),
        };
      }

      lastTrailProgressRef.current = -1;
      lastTrailMetaRef.current = '';
      lastSolarUpdateRef.current = null;
      styleLoadedRef.current = true;
      setStyleRevision((r) => r + 1);
    },
    [controller]
  );

  /**
   * Snap camera cleanly to current/starting trip viewpoint (zero-stutter transition).
   */
  const snapToActiveViewpoint = useCallback(
    (map: maplibregl.Map, targetTrip: Trip, animate = false) => {
      const mode = cameraModeRef.current;
      const snap = controller.getSnapshot();

      if (mode === 'OVERVIEW') {
        map.fitBounds(targetTrip.bounds, {
          padding: {
            top: 100,
            bottom: 145,
            left: sidebarOpenRef.current ? 360 : 56,
            right: 260,
          },
          pitch: getCameraPitchForMode('OVERVIEW', settingsRef.current.enable3D),
          bearing: 0,
          duration: animate ? 650 : 0,
          maxZoom: 15.5,
        });
        return;
      }

      if (snap) {
        const isDrone = mode === 'DRONE';
        const cam = springCamRef.current;
        const nowPerf = performance.now();
        cam.initialized = false;
        cam.bandLockedUntilMs = 0;
        const stabilized = resolveStabilizedCameraTargetsInPlace(
          cam,
          {
            speedKmh: snap.speedKmh,
            mode: snap.mode,
            enable3D: settingsRef.current.enable3D,
            isDrone,
            speedPreset: snap.speedPreset,
            activeSegmentKind: snap.activeSegment?.kind ?? null,
            activeSegmentDistanceM: snap.activeSegment?.distanceM ?? 0,
          },
          nowPerf,
          stabilizedTargetRef.current
        );
        const targetZoom = stabilized.zoom;
        const targetPitch = stabilized.pitch;
        cam.lng = { value: snap.lng, velocity: 0 };
        cam.lat = { value: snap.lat, velocity: 0 };
        cam.zoom = { value: targetZoom, velocity: 0 };
        cam.bearing = { value: snap.bearing, velocity: 0 };
        cam.pitch = { value: targetPitch, velocity: 0 };
        cam.lastTimestampMs = nowPerf;
        cam.initialized = true;

        if (animate) {
          cam.transitionUntilMs = performance.now() + 560;
          map.easeTo({
            center: [snap.lng, snap.lat],
            zoom: targetZoom,
            pitch: targetPitch,
            bearing: snap.bearing,
            duration: 540,
          });
        } else {
          cam.transitionUntilMs = 0;
          map.jumpTo({
            center: [snap.lng, snap.lat],
            zoom: targetZoom,
            pitch: targetPitch,
            bearing: snap.bearing,
          });
        }
      }
    },
    [controller]
  );

  /**
   * Corridor Pre-Staging Pipeline (only runs when loading a new trip/day):
   * Uses Promise.race + hard 1500ms cap + try/finally cleanup so it can NEVER hang.
   */
  const runCorridorPreStaging = useCallback(
    (
      map: maplibregl.Map,
      targetTrip: Trip,
      shouldAutoPlay: boolean,
      stageLabel = 'Staging 3D Corridor...'
    ) => {
      stagingCleanupRef.current?.();
      stagingCleanupRef.current = null;

      const seq = ++stagingSeqRef.current;
      isStagingRef.current = true;
      lastStagedTripIdRef.current = targetTrip.id;

      const wasPlaying = controller.getSnapshot()?.isPlaying ?? false;
      if (wasPlaying) {
        controller.pause();
      }
      const resumePlayback = shouldAutoPlay || wasPlaying;

      let cancelled = false;
      let dismissTimerId: number | null = null;
      let flyInDoneTimerId: number | null = null;
      let pulseRafId: number | null = null;

      const restoreGhostRoutePaint = () => {
        const cur = settingsRef.current;
        if (!map.getLayer('ghost-route-line')) return;
        try {
          map.setPaintProperty(
            'ghost-route-line',
            'line-color',
            cur.mapStyle === 'DAYLIGHT' ? '#475569' : '#94a3b8'
          );
          map.setPaintProperty(
            'ghost-route-line',
            'line-width',
            Math.max(2, cur.routeWidth * 0.75)
          );
          map.setPaintProperty(
            'ghost-route-line',
            'line-opacity',
            cur.mapStyle === 'SATELLITE' ? 0.38 : 0.25
          );
        } catch {
          // Ignore if style swapped mid-pulse
        }
      };

      stagingCleanupRef.current = () => {
        cancelled = true;
        isStagingRef.current = false;
        if (dismissTimerId !== null) {
          window.clearTimeout(dismissTimerId);
          dismissTimerId = null;
        }
        if (flyInDoneTimerId !== null) {
          window.clearTimeout(flyInDoneTimerId);
          flyInDoneTimerId = null;
        }
        if (pulseRafId !== null) {
          cancelAnimationFrame(pulseRafId);
          pulseRafId = null;
        }
        restoreGhostRoutePaint();
      };

      const execute = async () => {
        try {
          onStagingChangeRef.current?.({
            active: true,
            percent: 15,
            label: stageLabel,
          });

          // Stage 1: Upload full pre-baked spline GeoJSON ONCE to ghost & active-route (0% -> 30%)
          const prebaked = controller.getPrebakedRoute();
          const routeGeoJson = prebaked?.geojson ?? EMPTY_FC;

          const ghostSource = map.getSource('ghost-route') as
            | maplibregl.GeoJSONSource
            | undefined;
          ghostSource?.setData(routeGeoJson);

          const activeSource = map.getSource('active-route') as
            | maplibregl.GeoJSONSource
            | undefined;
          activeSource?.setData(routeGeoJson);

          const snap = controller.getSnapshot();
          if (snap) {
            updateActiveRouteTrail(map, snap, true);
          }

          onStagingChangeRef.current?.({
            active: true,
            percent: 32,
            label: 'Pre-warming corridor tiles...',
          });

          // Stage 2: High-Detail z14.5 Corridor Pre-Warming (6 evenly spaced checkpoints, hard 2.4s cap)
          // Pre-fetches OpenFreeMap's full-detail z14+ 3D building height tiles into GPU memory
          const prewarmStartMs = performance.now();
          const prewarmDeadlineMs = prewarmStartMs + CORRIDOR_PREWARM_CAP_MS;
          const checkpoints: [number, number][] = [];
          const wps = targetTrip.waypoints;
          const cpCount = CORRIDOR_PREWARM_CHECKPOINTS;
          if (wps.length >= 2) {
            for (let k = 0; k < cpCount; k++) {
              const wIdx = Math.min(
                wps.length - 1,
                Math.round((k / (cpCount - 1)) * (wps.length - 1))
              );
              checkpoints.push([wps[wIdx].lng, wps[wIdx].lat]);
            }
          } else {
            const [[west, south], [east, north]] = targetTrip.bounds;
            for (let k = 0; k < cpCount; k++) {
              const t = k / (cpCount - 1);
              checkpoints.push([west + (east - west) * t, south + (north - south) * t]);
            }
          }

          const prewarmPitch = settingsRef.current.enable3D ? 48 : 0;
          for (let c = 0; c < checkpoints.length; c++) {
            if (cancelled || seq !== stagingSeqRef.current) return;
            const remainingMs = prewarmDeadlineMs - performance.now();
            if (remainingMs <= 40) break;

            const pct = Math.min(92, 34 + Math.round(((c + 1) / checkpoints.length) * 58));
            onStagingChangeRef.current?.({
              active: true,
              percent: pct,
              label: `Preloading 3D skyline (${c + 1}/${checkpoints.length})...`,
            });

            map.jumpTo({
              center: checkpoints[c],
              zoom: CORRIDOR_PREWARM_ZOOM,
              pitch: prewarmPitch,
              bearing: 0,
            });

            const perCheckpointBudget = Math.min(
              380,
              Math.max(40, Math.floor(remainingMs / (checkpoints.length - c)))
            );
            await waitForMapEventOrTimeout(map, 'idle', perCheckpointBudget);
          }

          if (cancelled || seq !== stagingSeqRef.current) return;

          // Final overview pass if budget remains inside the 2.2s hard cap
          const tailRemainingMs = prewarmDeadlineMs - performance.now();
          if (tailRemainingMs > 80) {
            map.fitBounds(targetTrip.bounds, {
              duration: 0,
              maxZoom: 14.5,
              padding: {
                top: 84,
                bottom: 132,
                left: sidebarOpenRef.current ? 350 : 48,
                right: 240,
              },
              pitch: prewarmPitch,
              bearing: 0,
            });
            await waitForMapEventOrTimeout(
              map,
              'idle',
              Math.min(350, tailRemainingMs)
            );
          }

          if (cancelled || seq !== stagingSeqRef.current) return;

          onStagingChangeRef.current?.({
            active: true,
            percent: 100,
            label: 'Corridor ready',
          });

          isStagingRef.current = false;

          const latestSnap = controller.getSnapshot();
          if (latestSnap) {
            applyFrameToMap(latestSnap);
          }
        } finally {
          isStagingRef.current = false;

          if (!cancelled && seq === stagingSeqRef.current) {
            dismissTimerId = window.setTimeout(() => {
              if (cancelled || seq !== stagingSeqRef.current) return;
              onStagingChangeRef.current?.({
                active: false,
                percent: 100,
                label: '',
              });

              // Stage 3: Choreographed 1.1s Ease-Out Route Intro Fly-In + Route Pulse Ahead
              const snap = controller.getSnapshot();
              const curSettings = settingsRef.current;
              const accentColor = ACCENT_THEMES[curSettings.accentTheme].primary;
              const FLY_IN_MS = 1100;

              if (snap && cameraModeRef.current !== 'OVERVIEW') {
                const isDrone = cameraModeRef.current === 'DRONE';
                const cam = springCamRef.current;
                const nowPerf = performance.now();
                cam.initialized = false;
                cam.altitudeBand = 'STREET_CRUISE';
                cam.bandLockedUntilMs = 0;
                const stabilized = resolveStabilizedCameraTargetsInPlace(
                  cam,
                  {
                    speedKmh: snap.speedKmh,
                    mode: snap.mode,
                    enable3D: curSettings.enable3D,
                    isDrone,
                    speedPreset: snap.speedPreset,
                    activeSegmentKind: snap.activeSegment?.kind ?? null,
                    activeSegmentDistanceM: snap.activeSegment?.distanceM ?? 0,
                  },
                  nowPerf,
                  stabilizedTargetRef.current
                );
                const targetZoom = stabilized.zoom;
                const targetPitch = stabilized.pitch;
                const targetBearing = snap.bearing;

                // Elevated overview offset slightly ahead of the starting puck
                const elevatedLead = offsetLatLngMeters(
                  snap.lat,
                  snap.lng,
                  targetBearing,
                  140
                );
                const introZoom = Math.max(12.6, targetZoom - 2.1);
                const introPitch = curSettings.enable3D ? 34 : 0;
                const introBearing = (targetBearing - 16 + 360) % 360;

                // Seed spring camera cleanly at final landing state and hold during glide
                cam.lng = { value: snap.lng, velocity: 0 };
                cam.lat = { value: snap.lat, velocity: 0 };
                cam.zoom = { value: targetZoom, velocity: 0 };
                cam.bearing = { value: targetBearing, velocity: 0 };
                cam.pitch = { value: targetPitch, velocity: 0 };
                cam.lastTimestampMs = nowPerf;
                cam.initialized = true;
                cam.transitionUntilMs = nowPerf + FLY_IN_MS + 60;

                map.jumpTo({
                  center: [elevatedLead.lng, elevatedLead.lat],
                  zoom: introZoom,
                  pitch: introPitch,
                  bearing: introBearing,
                });

                map.easeTo({
                  center: [snap.lng, snap.lat],
                  zoom: targetZoom,
                  pitch: targetPitch,
                  bearing: targetBearing,
                  duration: FLY_IN_MS,
                  easing: (t) => 1 - Math.pow(1 - t, 3),
                });

                // Pulse ghost route ahead brightly during the 1.1s intro glide
                const pulseStartMs = performance.now();
                const baseWidth = Math.max(2, curSettings.routeWidth * 0.75);
                const baseOpacity = curSettings.mapStyle === 'SATELLITE' ? 0.38 : 0.25;
                if (map.getLayer('ghost-route-line')) {
                  try {
                    map.setPaintProperty('ghost-route-line', 'line-color', accentColor);
                  } catch {
                    // Ignore transient style errors
                  }
                }
                const animatePulse = (nowTs: number) => {
                  if (cancelled || seq !== stagingSeqRef.current) {
                    restoreGhostRoutePaint();
                    return;
                  }
                  const p = clamp((nowTs - pulseStartMs) / FLY_IN_MS, 0, 1);
                  const wave = Math.sin(p * Math.PI);
                  if (map.getLayer('ghost-route-line')) {
                    try {
                      map.setPaintProperty(
                        'ghost-route-line',
                        'line-opacity',
                        Number((baseOpacity + wave * 0.56).toFixed(2))
                      );
                      map.setPaintProperty(
                        'ghost-route-line',
                        'line-width',
                        Number((baseWidth * (1 + wave * 0.48)).toFixed(2))
                      );
                    } catch {
                      // Ignore transient style errors
                    }
                  }
                  if (p < 1) {
                    pulseRafId = requestAnimationFrame(animatePulse);
                  } else {
                    pulseRafId = null;
                    restoreGhostRoutePaint();
                  }
                };
                pulseRafId = requestAnimationFrame(animatePulse);

                flyInDoneTimerId = window.setTimeout(() => {
                  flyInDoneTimerId = null;
                  if (cancelled || seq !== stagingSeqRef.current) return;
                  restoreGhostRoutePaint();
                  triggerSuccessPulse();
                  if (resumePlayback) {
                    controller.play();
                  }
                }, FLY_IN_MS + 30);
              } else {
                snapToActiveViewpoint(map, targetTrip, true);
                triggerSuccessPulse();
                if (resumePlayback) {
                  controller.play();
                }
              }
            }, 90);
          } else if (seq === stagingSeqRef.current) {
            onStagingChangeRef.current?.({
              active: false,
              percent: 0,
              label: '',
            });
          }
        }
      };

      void execute();
    },
    [controller, applyFrameToMap, snapToActiveViewpoint, updateActiveRouteTrail]
  );

  // Initialize MapLibre GL once with mobile GPU optimizations
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let errorReported = false;
    appliedStyleIdRef.current = settingsRef.current.mapStyle;

    const map = new maplibregl.Map({
      container,
      style: getMapStyleSource(settingsRef.current.mapStyle),
      center: [-122.42, 37.79],
      zoom: 2.3,
      pitch: settingsRef.current.enable3D ? 52 : 0,
      bearing: 0,
      maxPitch: 68,
      fadeDuration: 120,
      pixelRatio: Math.min(
        window.devicePixelRatio || 1,
        settingsRef.current.graphics.pixelRatioCap
      ),
      cancelPendingTileRequestsWhileZooming: false,
      maxTileCacheSize: 800,
      preserveDrawingBuffer: true,
      attributionControl: false,
    });

    map.addControl(
      new maplibregl.AttributionControl({ compact: true }),
      'bottom-right'
    );
    mapRef.current = map;
    if (externalMapRef.current) {
      externalMapRef.current.current = map;
    }

    const unlockToFreeMode = (ev: { originalEvent?: unknown }) => {
      if (!ev.originalEvent || isStagingRef.current) return;
      if (cameraModeRef.current === 'CHASE' || cameraModeRef.current === 'DRONE') {
        onCameraModeChangeRef.current('FREE');
      }
    };

    map.on('dragstart', unlockToFreeMode);
    map.on('wheel', unlockToFreeMode);
    map.on('rotatestart', unlockToFreeMode);
    map.on('pitchstart', unlockToFreeMode);

    map.on('error', (ev) => {
      const errObj = ev?.error as { message?: string; status?: number } | undefined;
      const msg = errObj?.message || '';
      const status = errObj?.status;
      const hasTileSource = Boolean((ev as { sourceId?: string } | undefined)?.sourceId);
      const isTransientTileError =
        hasTileSource ||
        status === 404 ||
        status === 0 ||
        /404|failed to fetch|networkerror|load failed|aborterror|ajaxerror/i.test(msg);

      if (isTransientTileError) {
        return;
      }
      if (!errorReported && msg) {
        errorReported = true;
        onMapErrorRef.current?.(`Map style notice: ${msg}`);
      }
    });

    map.on('style.load', () => {
      syncCustomSourcesAndLayers(map);
    });

    return () => {
      stagingCleanupRef.current?.();
      stagingCleanupRef.current = null;
      styleLoadedRef.current = false;
      for (const h of visitHandlesRef.current) {
        h.marker.remove();
      }
      visitHandlesRef.current = [];
      for (const ph of photoHandlesRef.current) {
        ph.marker.remove();
        URL.revokeObjectURL(ph.objectUrl);
      }
      photoHandlesRef.current = [];
      puckRef.current?.marker.remove();
      puckRef.current = null;
      map.remove();
      mapRef.current = null;
      if (externalMapRef.current) {
        externalMapRef.current.current = null;
      }
    };
  }, [syncCustomSourcesAndLayers]);

  // Switch Map Style non-blockingly with bulletproof Promise.race + isStyleLoaded failsafe
  useEffect(() => {
    const map = mapRef.current;
    if (!map || appliedStyleIdRef.current === settings.mapStyle) return;
    appliedStyleIdRef.current = settings.mapStyle;
    styleLoadedRef.current = false;
    const switchSeq = ++styleSwitchSeqRef.current;

    // Never block screen with Corridor Pre-Staging modal on style swaps
    stagingCleanupRef.current?.();
    stagingCleanupRef.current = null;
    onStagingChangeRef.current?.({ active: false, percent: 0, label: '' });

    let cancelled = false;
    const applyStyleSwap = async () => {
      try {
        map.setStyle(getMapStyleSource(settings.mapStyle), { diff: false });
        if (map.isStyleLoaded()) {
          if (!cancelled && switchSeq === styleSwitchSeqRef.current) {
            syncCustomSourcesAndLayers(map);
          }
          return;
        }
        await Promise.race([
          waitForMapEventOrTimeout(map, 'style.load', STAGING_TIMEOUT_MS),
          waitForMapEventOrTimeout(map, 'idle', STAGING_TIMEOUT_MS),
        ]);
      } finally {
        if (!cancelled && switchSeq === styleSwitchSeqRef.current && !styleLoadedRef.current) {
          try {
            syncCustomSourcesAndLayers(map);
          } catch {
            // MapLibre may still be finalizing style JSON; style.load listener will catch it
          }
        }
      }
    };

    void applyStyleSwap();
    return () => {
      cancelled = true;
    };
  }, [settings.mapStyle, syncCustomSourcesAndLayers]);

  // Apply Render Resolution Cap (1.0x / 1.5x / 2.0x DPR) live to WebGL canvas
  useEffect(() => {
    const map = mapRef.current;
    if (!map || typeof map.setPixelRatio !== 'function') return;
    const cap = settings.graphics.pixelRatioCap;
    const targetDpr = Math.min(window.devicePixelRatio || 1, cap);
    try {
      map.setPixelRatio(targetDpr);
    } catch {
      // Ignore transient canvas resize errors
    }
  }, [settings.graphics.pixelRatioCap]);

  // Toggle True Flat 2D (0° + Swiss Cartographic) vs Extruded 3D Scenery, Seasons & Buildings
  const prevEnable3DRef = useRef<boolean>(settings.enable3D);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleLoadedRef.current) return;

    const snap = controller.getSnapshot();
    const curSeason = computeSeasonState(
      snap?.currentTimeMs ?? tripRef.current?.startTimeMs ?? Date.now(),
      snap?.lat ?? tripRef.current?.waypoints[0]?.lat ?? 50,
      settings.seasonOverride
    );

    applySceneryAndBuildingVisibility(
      map,
      settings.enable3D,
      settings.graphics,
      settings.seasonalDecorations,
      curSeason.season,
      settings.mapStyle
    );

    lastAppliedSeasonPropsKeyRef.current = '';
    lastAppliedSeasonPaintKeyRef.current = '';
    lastSolarUpdateRef.current = null;

    // Refresh trail colors & seasonal grading immediately
    if (snap) {
      updateActiveRouteTrail(map, snap, true);
      applyFrameToMap(snap);
    }

    if (prevEnable3DRef.current !== settings.enable3D) {
      prevEnable3DRef.current = settings.enable3D;
      const targetPitch = getCameraPitchForMode(cameraModeRef.current, settings.enable3D);
      springCamRef.current.pitch = { value: targetPitch, velocity: 0 };
      springCamRef.current.transitionUntilMs = performance.now() + 560;
      map.easeTo({
        pitch: targetPitch,
        duration: 500,
      });
    }
  }, [
    settings.enable3D,
    settings.seasonOverride,
    settings.seasonalDecorations,
    settings.graphics.scenery3D,
    settings.graphics.buildingShadows,
    settings.graphics.waterReflections,
    settings.graphics.cartographic2D,
    settings.graphics.nightIntensity,
    settings.graphics.preset,
    settings.graphics.volumetricMist,
    settings.graphics.mistIntensity,
    settings.mapStyle,
    styleRevision,
    controller,
    updateActiveRouteTrail,
    applyFrameToMap,
  ]);

  // Update Route Thickness, Glow Intensity (0..150%), and Accent Theme live on GPU
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleLoadedRef.current) return;
    const accent = ACCENT_THEMES[settings.accentTheme];
    const glowScale = clamp(settings.graphics.routeGlowIntensity / 100, 0, 1.5);

    if (map.getLayer('chronomap-route-mid')) {
      map.setPaintProperty('chronomap-route-mid', 'line-width', settings.routeWidth * 1.12);
    }
    if (map.getLayer('chronomap-route-core')) {
      map.setPaintProperty(
        'chronomap-route-core',
        'line-width',
        Math.max(1.4, settings.routeWidth * 0.42)
      );
    }
    if (map.getLayer('chronomap-route-bloom')) {
      map.setPaintProperty(
        'chronomap-route-bloom',
        'line-width',
        settings.routeWidth * 3.0
      );
      map.setPaintProperty(
        'chronomap-route-bloom',
        'line-blur',
        glowScale > 0 ? Number((9 * Math.max(0.5, glowScale)).toFixed(1)) : 0
      );
      map.setPaintProperty(
        'chronomap-route-bloom',
        'line-opacity',
        glowScale > 0 ? Math.min(0.92, Number((0.46 * glowScale).toFixed(2))) : 0
      );
    }
    if (map.getLayer('ghost-route-line')) {
      map.setPaintProperty(
        'ghost-route-line',
        'line-width',
        Math.max(2, settings.routeWidth * 0.75)
      );
    }
    if (map.getLayer('alltime-heatmap-routes')) {
      map.setPaintProperty('alltime-heatmap-routes', 'line-color', accent.primary);
    }

    lastSolarUpdateRef.current = null;
    const snap = controller.getSnapshot();
    if (snap) {
      updateActiveRouteTrail(map, snap, true);
      applyFrameToMap(snap);
    }
  }, [
    settings.routeWidth,
    settings.routeGlow,
    settings.graphics.routeGlowIntensity,
    settings.accentTheme,
    settings.solarSync,
    styleRevision,
    controller,
    applyFrameToMap,
    updateActiveRouteTrail,
  ]);

  // Update All-Time Heatmap source & visibility dynamically
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleLoadedRef.current) return;

    const heatSource = map.getSource('alltime-heatmap') as
      | maplibregl.GeoJSONSource
      | undefined;
    if (heatSource && heatmapGeoJson) {
      heatSource.setData(heatmapGeoJson);
    }

    const vis = showHeatmap ? 'visible' : 'none';
    if (map.getLayer('alltime-heatmap-routes')) {
      map.setLayoutProperty('alltime-heatmap-routes', 'visibility', vis);
    }
    if (map.getLayer('alltime-heatmap-density')) {
      map.setLayoutProperty('alltime-heatmap-density', 'visibility', vis);
    }
  }, [showHeatmap, heatmapGeoJson, styleRevision]);

  // Subscribe directly to 60fps RAF frames (zero React state re-renders)
  useEffect(() => {
    return controller.subscribeFrame((frame) => {
      applyFrameToMap(frame);
    });
  }, [controller, applyFrameToMap]);

  // Sync visit markers & trigger Corridor Pre-Staging when Trip or Style loads
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleLoadedRef.current || styleRevision === 0) return;

    for (const h of visitHandlesRef.current) {
      h.marker.remove();
    }
    visitHandlesRef.current = [];

    if (!trip) {
      syncFlightArcLayer(map, null, controller, flightArcLayerRef.current);
      lastStagedTripIdRef.current = null;
      stagingCleanupRef.current?.();
      stagingCleanupRef.current = null;
      onStagingChangeRef.current?.({ active: false, percent: 0, label: '' });

      const ghostSource = map.getSource('ghost-route') as
        | maplibregl.GeoJSONSource
        | undefined;
      ghostSource?.setData(EMPTY_FC);

      const activeSource = map.getSource('active-route') as
        | maplibregl.GeoJSONSource
        | undefined;
      activeSource?.setData(EMPTY_FC);

      if (puckRef.current) {
        puckRef.current.marker.getElement().style.display = 'none';
      }
      return;
    }

    if (puckRef.current) {
      puckRef.current.marker.getElement().style.display = 'block';
    }

    const newHandles: VisitMarkerHandle[] = trip.visits.map((visit) => {
      const displayName = resolveVisitDisplayName(
        visit,
        nicknamesRef.current,
        geocodeCacheRef.current
      );

      const rootEl = document.createElement('button');
      rootEl.type = 'button';
      rootEl.className =
        'group relative flex items-center justify-center cursor-pointer focus:outline-none';
      rootEl.style.width = '20px';
      rootEl.style.height = '20px';
      rootEl.title = `${displayName} (${formatDuration(visit.dwellDurationMs)})`;

      // Grounded halo ring
      const ringEl = document.createElement('div');
      ringEl.className =
        'visit-pulse-ring absolute w-8 h-8 rounded-full bg-emerald-400/25 border border-emerald-400/55 pointer-events-none transition-opacity duration-200';
      ringEl.style.opacity = '0';

      // Grounded base disc
      const baseDisc = document.createElement('div');
      baseDisc.className =
        'w-2.5 h-2.5 rounded-full bg-white/80 border border-slate-950 shadow-sm pointer-events-none';

      // Rising 2px vertical light-pillar stem
      const pillarEl = document.createElement('div');
      pillarEl.className =
        'absolute bottom-1/2 left-1/2 -translate-x-1/2 pointer-events-none transition-all duration-300';
      pillarEl.style.width = '2px';
      pillarEl.style.height = '24px';
      pillarEl.style.opacity = '0.62';
      pillarEl.style.background =
        'linear-gradient(to top, rgba(255,255,255,0.92) 0%, rgba(52, 211, 153, 0.85) 55%, rgba(52, 211, 153, 0) 100%)';

      // Luminous top beacon crown
      const crownEl = document.createElement('div');
      crownEl.className =
        'absolute -top-1 left-1/2 -translate-x-1/2 w-2 h-2 rounded-full pointer-events-none transition-all duration-300';
      crownEl.style.backgroundColor = '#e2e8f0';
      crownEl.style.boxShadow = '0 0 6px rgba(255, 255, 255, 0.55)';
      pillarEl.appendChild(crownEl);

      const labelEl = document.createElement('div');
      labelEl.className =
        'absolute bottom-9 left-1/2 px-2 py-1 rounded-lg bg-slate-950/85 border border-white/15 backdrop-blur-md text-[10px] font-medium text-slate-100 whitespace-nowrap shadow-xl pointer-events-none opacity-0 group-hover:opacity-100 transition-all duration-150';
      labelEl.style.transform = 'translate(-50%, 0)';
      labelEl.innerHTML = `<span class="font-semibold">${escapeHtml(
        displayName
      )}</span> <span class="text-emerald-300 ml-1">${escapeHtml(
        formatDuration(visit.dwellDurationMs)
      )}</span>`;

      rootEl.appendChild(ringEl);
      rootEl.appendChild(baseDisc);
      rootEl.appendChild(pillarEl);
      rootEl.appendChild(labelEl);

      rootEl.addEventListener('click', (e) => {
        e.stopPropagation();
        controller.seekToTime(visit.startTimeMs);
      });

      const marker = new maplibregl.Marker({
        element: rootEl,
        anchor: 'center',
      })
        .setLngLat([visit.lng, visit.lat])
        .addTo(map);

      return {
        visit,
        marker,
        rootEl,
        ringEl,
        pillarEl,
        crownEl,
        labelEl,
        litState: 'idle',
      };
    });

    visitHandlesRef.current = newHandles;

    // Register custom 3D flight arc WebGL layer ONLY if active trip contains a FLYING segment
    syncFlightArcLayer(map, trip, controller, flightArcLayerRef.current);

    // Only run blocking Corridor Pre-Staging when loading a genuinely NEW trip/day;
    // style switches on the active trip re-attach sources & solar lighting instantaneously.
    if (lastStagedTripIdRef.current !== trip.id) {
      runCorridorPreStaging(
        map,
        trip,
        autoPlayRef.current,
        settingsRef.current.enable3D
          ? 'Staging 3D Corridor...'
          : 'Staging Route Corridor...'
      );
    } else {
      const prebaked = controller.getPrebakedRoute();
      const routeGeoJson = prebaked?.geojson ?? EMPTY_FC;
      const ghostSource = map.getSource('ghost-route') as
        | maplibregl.GeoJSONSource
        | undefined;
      ghostSource?.setData(routeGeoJson);

      const activeSource = map.getSource('active-route') as
        | maplibregl.GeoJSONSource
        | undefined;
      activeSource?.setData(routeGeoJson);

      lastSolarUpdateRef.current = null;
      const latestSnap = controller.getSnapshot();
      if (latestSnap) {
        updateActiveRouteTrail(map, latestSnap, true);
        applyFrameToMap(latestSnap);
      }
    }
  }, [trip, styleRevision, controller, runCorridorPreStaging, updateActiveRouteTrail, applyFrameToMap]);

  // Sync confirmed 3D Photo Memory Burst-Stack markers on the map
  useEffect(() => {
    const map = mapRef.current;
    for (const ph of photoHandlesRef.current) {
      ph.marker.remove();
      URL.revokeObjectURL(ph.objectUrl);
    }
    photoHandlesRef.current = [];

    if (
      !map ||
      !styleLoadedRef.current ||
      styleRevision === 0 ||
      !trip ||
      !photoStacks ||
      photoStacks.length === 0
    ) {
      return;
    }

    const accentColor = ACCENT_THEMES[settingsRef.current.accentTheme].primary;

    const created: PhotoMarkerHandle[] = photoStacks.map((stack) => {
      const objectUrl = URL.createObjectURL(stack.cover.thumbnailBlob);

      const rootEl = document.createElement('button');
      rootEl.type = 'button';
      rootEl.className =
        'relative flex items-center justify-center cursor-pointer focus:outline-none';
      rootEl.style.width = '18px';
      rootEl.style.height = '18px';
      rootEl.style.zIndex = '8';
      rootEl.title = `${stack.cover.title} · ${formatClock(stack.timestampMs)}`;

      // Grounded anchor dot
      const dot = document.createElement('div');
      dot.className =
        'w-2.5 h-2.5 rounded-full border border-white/80 shadow-md pointer-events-none';
      dot.style.backgroundColor = accentColor;

      // Vertical glowing tether stem
      const stemEl = document.createElement('div');
      stemEl.className =
        'absolute bottom-1/2 left-1/2 -translate-x-1/2 pointer-events-none transition-all duration-300';
      stemEl.style.width = '2px';
      stemEl.style.height = '16px';
      stemEl.style.opacity = '0.62';
      stemEl.style.background = `linear-gradient(to top, ${accentColor} 0%, rgba(255,255,255,0.85) 100%)`;

      // Floating glass polaroid photo card
      const cardEl = document.createElement('div');
      cardEl.className =
        'absolute bottom-[22px] left-1/2 w-11 h-11 rounded-lg overflow-hidden border-[1.5px] bg-[#0a0d14] transition-all duration-300 ease-out pointer-events-auto';
      cardEl.style.transform = 'translateX(-50%) translateY(0) scale(1)';
      cardEl.style.borderColor = 'rgba(255,255,255,0.22)';
      cardEl.style.boxShadow = '0 6px 14px rgba(0,0,0,0.45)';
      cardEl.style.transformOrigin = 'bottom center';

      const img = document.createElement('img');
      img.src = objectUrl;
      img.alt = stack.cover.title;
      img.className = 'w-full h-full object-cover block pointer-events-none';
      cardEl.appendChild(img);

      if (stack.photos.length > 1) {
        const badge = document.createElement('span');
        badge.className =
          'absolute top-0.5 right-0.5 px-1 rounded bg-black/80 text-[8px] font-mono font-semibold text-white leading-tight pointer-events-none';
        badge.textContent = `+${stack.photos.length - 1}`;
        cardEl.appendChild(badge);
      }

      // Floating Memory Focus caption pill (reveals smoothly on focus)
      const captionEl = document.createElement('div');
      captionEl.className =
        'absolute bottom-[118px] left-1/2 px-2 py-0.5 rounded-md bg-[#070a11]/90 border border-white/15 backdrop-blur-md text-[9px] font-mono text-slate-100 whitespace-nowrap shadow-xl pointer-events-none transition-all duration-300';
      captionEl.style.opacity = '0';
      captionEl.style.transform = 'translateX(-50%) translateY(4px)';
      captionEl.textContent = `${formatClock(stack.timestampMs).slice(0, 5)} · ${
        stack.photos.length > 1 ? `${stack.photos.length} shots` : stack.cover.title.slice(0, 18)
      }`;

      rootEl.appendChild(dot);
      rootEl.appendChild(stemEl);
      rootEl.appendChild(cardEl);
      rootEl.appendChild(captionEl);

      rootEl.addEventListener('click', (e) => {
        e.stopPropagation();
        onSelectPhotoStackRef.current?.(stack);
      });

      const marker = new maplibregl.Marker({
        element: rootEl,
        anchor: 'center',
      })
        .setLngLat([stack.lng, stack.lat])
        .addTo(map);

      return {
        stack,
        marker,
        objectUrl,
        rootEl,
        cardEl,
        stemEl,
        captionEl,
        focusState: 'idle',
      };
    });

    photoHandlesRef.current = created;

    const snap = controller.getSnapshot();
    if (snap) {
      updatePhotoMemoryFocus(snap, trip.durationMs);
    }

    return () => {
      for (const ph of created) {
        ph.marker.remove();
        URL.revokeObjectURL(ph.objectUrl);
      }
      if (photoHandlesRef.current === created) {
        photoHandlesRef.current = [];
      }
    };
  }, [photoStacks, trip, styleRevision, controller, updatePhotoMemoryFocus]);

  // Live-update visit marker labels whenever geocoder resolves or user edits a nickname
  useEffect(() => {
    for (const handle of visitHandlesRef.current) {
      const displayName = resolveVisitDisplayName(
        handle.visit,
        nicknames,
        geocodeCache
      );
      handle.rootEl.title = `${displayName} (${formatDuration(
        handle.visit.dwellDurationMs
      )})`;
      handle.labelEl.innerHTML = `<span class="font-semibold">${escapeHtml(
        displayName
      )}</span> <span class="text-emerald-300 ml-1">${escapeHtml(
        formatDuration(handle.visit.dwellDurationMs)
      )}</span>`;
    }
  }, [nicknames, geocodeCache]);

  const prevCameraModeRef = useRef<CameraMode>(cameraMode);
  const prevRecenterNonceRef = useRef<number>(recenterNonce);
  useEffect(() => {
    const map = mapRef.current;
    const currentTrip = tripRef.current;
    const modeChanged = prevCameraModeRef.current !== cameraMode;
    const recenterTriggered = prevRecenterNonceRef.current !== recenterNonce;
    if ((modeChanged || recenterTriggered) && map && styleLoadedRef.current && currentTrip) {
      prevCameraModeRef.current = cameraMode;
      prevRecenterNonceRef.current = recenterNonce;
      if (!isStagingRef.current) {
        snapToActiveViewpoint(map, currentTrip, true);
      }
    }
  }, [cameraMode, recenterNonce, snapToActiveViewpoint]);

  // Gesture-safe single-tap & double-tap detection on empty map space
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const activePointers = new Set<number>();
    let maxPointers = 0;
    let downX = 0;
    let downY = 0;
    let downTime = 0;
    let ignoredTarget = false;
    let lastTapTime = 0;
    let pendingSingleTapTimer: number | null = null;

    const onPointerDown = (e: PointerEvent) => {
      activePointers.add(e.pointerId);
      maxPointers = Math.max(maxPointers, activePointers.size);
      if (activePointers.size === 1) {
        const targetEl = e.target as HTMLElement | null;
        ignoredTarget = Boolean(
          targetEl?.closest('button, a, input, .maplibregl-ctrl-attrib')
        );
        downX = e.clientX;
        downY = e.clientY;
        downTime = performance.now();
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      activePointers.delete(e.pointerId);
      if (activePointers.size > 0) return;

      const dist = Math.hypot(e.clientX - downX, e.clientY - downY);
      const dur = performance.now() - downTime;
      const wasSingleCleanTap =
        !ignoredTarget && maxPointers === 1 && dist < 6 && dur < 260;

      maxPointers = 0;
      if (!wasSingleCleanTap || !tripRef.current) return;

      if (!cinemaModeRef.current) {
        onMapSingleTapRef.current?.();
        return;
      }

      // Inside Cinema Mode: distinguish double-tap (Play/Pause) vs single-tap (Exit)
      const now = performance.now();
      if (now - lastTapTime < 260) {
        if (pendingSingleTapTimer !== null) {
          window.clearTimeout(pendingSingleTapTimer);
          pendingSingleTapTimer = null;
        }
        lastTapTime = 0;
        onMapDoubleTapRef.current?.();
      } else {
        lastTapTime = now;
        pendingSingleTapTimer = window.setTimeout(() => {
          pendingSingleTapTimer = null;
          onMapSingleTapRef.current?.();
        }, 250);
      }
    };

    const onPointerCancel = (e: PointerEvent) => {
      activePointers.delete(e.pointerId);
      if (activePointers.size === 0) {
        maxPointers = 0;
      }
    };

    container.addEventListener('pointerdown', onPointerDown, { passive: true });
    container.addEventListener('pointerup', onPointerUp, { passive: true });
    container.addEventListener('pointercancel', onPointerCancel, { passive: true });

    return () => {
      if (pendingSingleTapTimer !== null) {
        window.clearTimeout(pendingSingleTapTimer);
      }
      container.removeEventListener('pointerdown', onPointerDown);
      container.removeEventListener('pointerup', onPointerUp);
      container.removeEventListener('pointercancel', onPointerCancel);
    };
  }, []);

  // Expose imperative deterministic frame-stepping handle for Render Studio Engine
  useEffect(() => {
    const waitForWebGLPaintFlush = (
      map: maplibregl.Map,
      timeoutMs = 110
    ): Promise<void> =>
      new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timerId);
          map.off('render', onRender);
          resolve();
        };
        const onRender = () => {
          window.requestAnimationFrame(finish);
        };
        const timerId = window.setTimeout(finish, timeoutMs);
        map.once('render', onRender);
        map.triggerRepaint();
      });

    const switchStyleIfNeeded = async (
      map: maplibregl.Map,
      targetStyle: MapStyleId
    ): Promise<void> => {
      if (appliedStyleIdRef.current === targetStyle && styleLoadedRef.current) {
        return;
      }
      appliedStyleIdRef.current = targetStyle;
      styleLoadedRef.current = false;
      map.setStyle(getMapStyleSource(targetStyle), { diff: false });
      await Promise.race([
        waitForMapEventOrTimeout(map, 'style.load', 2200),
        waitForMapEventOrTimeout(map, 'idle', 2200),
      ]);
      if (!styleLoadedRef.current) {
        try {
          syncCustomSourcesAndLayers(map);
        } catch {
          // Ignore transient style state
        }
      }
    };

    const handle: MapCanvasRenderHandle = {
      getCanvas: () => mapRef.current?.getCanvas() ?? null,

      prestageCorridor: async (bounds, options, signal) => {
        const map = mapRef.current;
        if (!map) return;

        stagingCleanupRef.current?.();
        stagingCleanupRef.current = null;
        isDeterministicRenderRef.current = true;
        renderStyleOverrideRef.current = options.styleOverride ?? null;
        render3DOverrideRef.current = options.enable3D;
        renderBloomOverrideRef.current = options.bloomMultiplier;
        renderSeasonOverrideRef.current = options.seasonOverride ?? null;
        renderSeasonalDecorationsRef.current =
          typeof options.seasonalDecorations === 'boolean'
            ? options.seasonalDecorations
            : null;
        lastAppliedSeasonPropsKeyRef.current = '';
        lastAppliedSeasonPaintKeyRef.current = '';

        const targetStyle = options.styleOverride ?? settingsRef.current.mapStyle;
        await switchStyleIfNeeded(map, targetStyle);
        if (signal?.aborted) return;

        const prestageSeason = computeSeasonState(
          tripRef.current?.startTimeMs ?? Date.now(),
          tripRef.current?.waypoints[0]?.lat ?? 50,
          options.seasonOverride ?? settingsRef.current.seasonOverride
        );

        applySceneryAndBuildingVisibility(
          map,
          options.enable3D,
          settingsRef.current.graphics,
          options.seasonalDecorations ?? settingsRef.current.seasonalDecorations,
          prestageSeason.season,
          targetStyle
        );

        map.fitBounds(bounds, {
          duration: 0,
          maxZoom: 15,
          padding: 36,
          pitch: options.enable3D ? 42 : 0,
          bearing: 0,
        });

        const timeoutMs = options.timeoutMs ?? 2500;
        await new Promise<void>((resolve) => {
          let settled = false;
          const done = () => {
            if (settled) return;
            settled = true;
            window.clearTimeout(timerId);
            map.off('idle', done);
            signal?.removeEventListener('abort', done);
            resolve();
          };
          const timerId = window.setTimeout(done, timeoutMs);
          map.once('idle', done);
          signal?.addEventListener('abort', done, { once: true });
        });
      },

      seekDeterministicFrame: async (
        progress: number,
        cameraConfig: DeterministicCameraConfig,
        styleOverride?: MapStyleId,
        bloomMultiplier?: number
      ): Promise<TelemetryFrame | null> => {
        const map = mapRef.current;
        if (!map) return null;

        isDeterministicRenderRef.current = true;
        renderStyleOverrideRef.current = styleOverride ?? null;
        render3DOverrideRef.current = cameraConfig.enable3D;
        renderBloomOverrideRef.current =
          typeof bloomMultiplier === 'number' ? bloomMultiplier : null;
        renderSeasonOverrideRef.current = cameraConfig.seasonOverride ?? null;
        renderSeasonalDecorationsRef.current =
          typeof cameraConfig.seasonalDecorations === 'boolean'
            ? cameraConfig.seasonalDecorations
            : null;

        const targetStyle = styleOverride ?? settingsRef.current.mapStyle;
        if (appliedStyleIdRef.current !== targetStyle) {
          await switchStyleIfNeeded(map, targetStyle);
        }

        const frame = controller.seekDeterministicProgress(progress);
        if (!frame) return null;

        const frameSeason = computeSeasonState(
          frame.currentTimeMs,
          frame.lat,
          cameraConfig.seasonOverride ?? settingsRef.current.seasonOverride
        );

        applySceneryAndBuildingVisibility(
          map,
          cameraConfig.enable3D,
          settingsRef.current.graphics,
          cameraConfig.seasonalDecorations ?? settingsRef.current.seasonalDecorations,
          frameSeason.season,
          targetStyle
        );

        // Synchronously update route tail, comet head, puck, beacons & solar lighting
        applyFrameToMap(frame);

        // Deterministic Camera Rig positioning (zero spring inertia drift)
        const u =
          cameraConfig.totalFrames > 1
            ? clamp(cameraConfig.frameIndex / (cameraConfig.totalFrames - 1), 0, 1)
            : 1;
        const breathing = computeSpeedBreathingTargets(
          frame.speedKmh,
          frame.mode,
          cameraConfig.enable3D,
          true
        );
        const scaleZoomDelta = (cameraConfig.animationScale - 1) * 4.0;
        const leadScale = clamp(1 / Math.max(0.65, cameraConfig.animationScale), 0.7, 1.4);

        let targetCenter: [number, number] = [frame.lng, frame.lat];
        let targetZoom = clamp(breathing.zoom + scaleZoomDelta, 10.5, 18.8);
        let targetBearing = frame.bearing;
        let targetPitch: number;

        if (!cameraConfig.enable3D) {
          targetPitch = 0;
        } else if (cameraConfig.pitch !== 'AUTO') {
          targetPitch = cameraConfig.pitch;
        } else if (cameraConfig.rig === 'TOP_DOWN') {
          targetPitch = 0;
        } else if (cameraConfig.rig === 'DIRECTOR_ORBIT') {
          targetPitch = 58;
        } else if (cameraConfig.rig === 'CINEMATIC_SWEEP') {
          const arc = Math.sin(u * Math.PI);
          targetPitch = 34 + arc * 24;
        } else {
          targetPitch = clamp(breathing.pitch, 46, 58);
        }

        if (cameraConfig.rig === 'DRONE_CHASE') {
          const leadM =
            computeLookAheadMeters(
              frame.speedKmh,
              frame.mode !== 'STILL' && frame.mode !== 'FLYING'
            ) *
            1.1 *
            leadScale;
          const leadPos = offsetLatLngMeters(frame.lat, frame.lng, frame.bearing, leadM);
          targetCenter = [leadPos.lng, leadPos.lat];
          targetBearing = frame.bearing;
        } else if (cameraConfig.rig === 'DIRECTOR_ORBIT') {
          targetCenter = [frame.lng, frame.lat];
          targetBearing = (frame.bearing + u * 240 + 20) % 360;
          targetZoom = clamp(breathing.zoom - 0.35 + scaleZoomDelta, 10.5, 18.5);
        } else if (cameraConfig.rig === 'TOP_DOWN') {
          const leadM =
            computeLookAheadMeters(
              frame.speedKmh,
              frame.mode !== 'STILL' && frame.mode !== 'FLYING'
            ) *
            0.45 *
            leadScale;
          const leadPos = offsetLatLngMeters(frame.lat, frame.lng, frame.bearing, leadM);
          targetCenter = [leadPos.lng, leadPos.lat];
          targetBearing = 0;
          targetZoom = clamp(breathing.zoom - 0.65 + scaleZoomDelta, 10.0, 18.4);
        } else {
          // CINEMATIC_SWEEP: elevated vista entry -> close sweeping chase -> graceful pull-out
          const craneDip = Math.sin(u * Math.PI); // 0 at ends, 1 in middle
          const craneDriftDeg = Math.sin(u * Math.PI * 2.5) * 22;
          const leadM =
            computeLookAheadMeters(
              frame.speedKmh,
              frame.mode !== 'STILL' && frame.mode !== 'FLYING'
            ) *
            (0.6 + craneDip * 0.65) *
            leadScale;
          const leadPos = offsetLatLngMeters(frame.lat, frame.lng, frame.bearing, leadM);
          targetCenter = [leadPos.lng, leadPos.lat];
          targetBearing = (frame.bearing + craneDriftDeg + 360) % 360;
          targetZoom = clamp(
            breathing.zoom - 1.7 + craneDip * 1.85 + scaleZoomDelta,
            10.2,
            18.6
          );
        }

        map.jumpTo({
          center: targetCenter,
          zoom: targetZoom,
          pitch: targetPitch,
          bearing: targetBearing,
        });

        await waitForWebGLPaintFlush(map, 110);
        return frame;
      },

      restoreInteractiveState: async (restoreProgress: number) => {
        isDeterministicRenderRef.current = false;
        renderStyleOverrideRef.current = null;
        render3DOverrideRef.current = null;
        renderBloomOverrideRef.current = null;
        renderSeasonOverrideRef.current = null;
        renderSeasonalDecorationsRef.current = null;
        lastAppliedSeasonPropsKeyRef.current = '';
        lastAppliedSeasonPaintKeyRef.current = '';

        const map = mapRef.current;
        if (!map) return;

        const curSettings = settingsRef.current;
        if (appliedStyleIdRef.current !== curSettings.mapStyle) {
          await switchStyleIfNeeded(map, curSettings.mapStyle);
        }

        const restoredSeason = computeSeasonState(
          tripRef.current?.startTimeMs ?? Date.now(),
          tripRef.current?.waypoints[0]?.lat ?? 50,
          curSettings.seasonOverride
        );

        applySceneryAndBuildingVisibility(
          map,
          curSettings.enable3D,
          curSettings.graphics,
          curSettings.seasonalDecorations,
          restoredSeason.season,
          curSettings.mapStyle
        );

        lastSolarUpdateRef.current = null;
        lastTrailProgressRef.current = -1;
        lastTrailMetaRef.current = '';
        controller.seekToProgress(restoreProgress);
        const restoredSnap = controller.getSnapshot();
        if (restoredSnap) {
          updateActiveRouteTrail(map, restoredSnap, true);
          applyFrameToMap(restoredSnap);
        }
        if (tripRef.current) {
          snapToActiveViewpoint(map, tripRef.current, false);
        }
      },
    };

    if (externalRenderHandleRef.current) {
      externalRenderHandleRef.current.current = handle;
    }

    return () => {
      if (externalRenderHandleRef.current?.current === handle) {
        externalRenderHandleRef.current.current = null;
      }
    };
  }, [
    controller,
    applyFrameToMap,
    syncCustomSourcesAndLayers,
    updateActiveRouteTrail,
    snapToActiveViewpoint,
  ]);

  const cropDimensionsLabel = cropGuide
    ? cropGuide.resolution === '1080p'
      ? cropGuide.aspectRatio === '9:16'
        ? '1080×1920'
        : cropGuide.aspectRatio === '16:9'
          ? '1920×1080'
          : '1080×1080'
      : cropGuide.aspectRatio === '9:16'
        ? '720×1280'
        : cropGuide.aspectRatio === '16:9'
          ? '1280×720'
          : '720×720'
    : '';

  const cropFrameStyle = cropGuide
    ? cropGuide.aspectRatio === '9:16'
      ? {
          width: 'min(calc(82vh * 9 / 16), 86vw)',
          height: 'min(82vh, calc(86vw * 16 / 9))',
        }
      : cropGuide.aspectRatio === '16:9'
        ? {
            width: 'min(calc(76vh * 16 / 9), 92vw)',
            height: 'min(76vh, calc(92vw * 9 / 16))',
          }
        : {
            width: 'min(76vh, 86vw)',
            height: 'min(76vh, 86vw)',
          }
    : undefined;

  return (
    <div className="relative w-full h-full bg-[#080B12]">
      <div
        ref={containerRef}
        className="w-full h-full"
        style={{ backgroundColor: '#080B12' }}
      />

      {/* Live Safe-Zone Crop Frame Overlay when Render Studio configuration is open */}
      {cropGuide && cropFrameStyle && (
        <div
          className="absolute inset-0 z-[15] pointer-events-none flex items-center justify-center overflow-hidden"
          aria-hidden="true"
        >
          <div
            className="relative rounded-lg border border-white/35 transition-all duration-300"
            style={{
              ...cropFrameStyle,
              boxShadow: '0 0 0 9999px rgba(4, 7, 13, 0.56)',
            }}
          >
            {/* Subtle Rule-of-Thirds Viewfinder Hairlines */}
            <div className="absolute inset-y-0 left-1/3 w-px bg-white/[0.11]" />
            <div className="absolute inset-y-0 left-2/3 w-px bg-white/[0.11]" />
            <div className="absolute inset-x-0 top-1/3 h-px bg-white/[0.11]" />
            <div className="absolute inset-x-0 top-2/3 h-px bg-white/[0.11]" />

            {/* Crisp Corner L-Brackets */}
            <span className="absolute -top-[1px] -left-[1px] w-4 h-4 border-t-2 border-l-2 border-white/90 rounded-tl-sm" />
            <span className="absolute -top-[1px] -right-[1px] w-4 h-4 border-t-2 border-r-2 border-white/90 rounded-tr-sm" />
            <span className="absolute -bottom-[1px] -left-[1px] w-4 h-4 border-b-2 border-l-2 border-white/90 rounded-bl-sm" />
            <span className="absolute -bottom-[1px] -right-[1px] w-4 h-4 border-b-2 border-r-2 border-white/90 rounded-br-sm" />

            {/* Safe-Zone Framing Badge */}
            <div className="absolute top-2.5 left-1/2 -translate-x-1/2 px-2.5 py-0.5 rounded-full bg-[#070a11]/80 border border-white/15 backdrop-blur-md text-[10px] font-mono tabular-nums text-slate-200 whitespace-nowrap flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-rose-400 animate-pulse" />
              <span>
                SAFE ZONE · {cropGuide.aspectRatio} · {cropDimensionsLabel}
              </span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
