import {
  lazy,
  Suspense,
  type MutableRefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import * as maplibregl from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { X } from 'lucide-react';
import type { AnimationController } from '../engine/animationController';
import {
  buildCityVeinsLineColorExpression,
  CITY_VEINS_CORE_LAYER_ID,
  CITY_VEINS_EDGES_SOURCE_ID,
  CITY_VEINS_GLOW_LAYER_ID,
  CITY_VEINS_HUB_RINGS_LAYER_ID,
  CITY_VEINS_HUBS_SOURCE_ID,
  CITY_VEINS_PULSE_LAYER_ID,
  CityVeinsPulseWebGLLayer,
  isCityVeinsLightStyle,
} from '../engine/cityVeinsPulseLayer';
import {
  CRAFT_3D_LAYER_ID,
  Craft3DWebGLLayer,
  type CraftPoseInput,
} from '../engine/craft3dLayer';
import {
  FLIGHT_ARC_LAYER_ID,
  FlightArcWebGLLayer,
} from '../engine/flightArcLayer';
import {
  compileCameraSpline,
  createMutableCameraPose,
  evaluateCameraSplineInPlace,
  extractKeyframeViewpoints,
  type CompiledCameraSpline,
  type EvaluatedCameraPose,
} from '../engine/keyframeSpline';
import {
  executeOrbitalDive,
  type OrbitalDiveHandle,
} from '../engine/orbitalDiveController';
import {
  buildSolarDateForUtcHour,
  buildSolarTerminatorGeoJson,
  buildTerminatorZoomOpacityExpression,
  computeSubsolarAngularDeltaDeg,
  computeSubsolarPoint,
  TERMINATOR_CIVIL_VEIL_LAYER_ID,
  TERMINATOR_MIN_SUBSOLAR_DELTA_DEG,
  TERMINATOR_NAUTICAL_VEIL_LAYER_ID,
  TERMINATOR_NIGHT_CORE_LAYER_ID,
  TERMINATOR_RIM_LAYER_ID,
  TERMINATOR_SOURCE_ID,
  type SubsolarPoint,
} from '../engine/solarTerminator';
import {
  SPACE_TIME_CUBE_LAYER_ID,
  SpaceTimeCubeWebGLLayer,
} from '../engine/spaceTimeCubeLayer';
import {
  SWARM_CRAFTS_LAYER_ID,
  SWARM_ROUTES_LAYER_ID,
  SWARM_ROUTES_SOURCE_ID,
  SwarmCraftsWebGLLayer,
} from '../engine/swarmLayer';
import type {
  StagedTimeSwarm,
  SwarmCraftPose,
} from '../engine/timeSwarmEngine';
import {
  SPLIT_LEFT_ROUTE_LAYER_ID,
  SPLIT_LEFT_ROUTE_SOURCE_ID,
} from '../engine/splitWipeEngine';

// MapLibre layer/source IDs for 3D Earth Globe constellation (kept inline so globeAtlasBuilder stays lazy)
const GLOBE_ARCS_SOURCE_ID = 'chronomap-globe-arcs';
const GLOBE_ARCS_GLOW_LAYER_ID = 'chronomap-globe-arcs-glow';
const GLOBE_ARCS_CORE_LAYER_ID = 'chronomap-globe-arcs-core';
const GLOBE_PINS_SOURCE_ID = 'chronomap-globe-pins';
const GLOBE_PINS_HALO_LAYER_ID = 'chronomap-globe-pins-halo';
const GLOBE_PINS_CORE_LAYER_ID = 'chronomap-globe-pins-core';
const GLOBE_PIN_LABELS_LAYER_ID = 'chronomap-globe-pin-labels';
import {
  STOP_ANCHOR_RINGS_LAYER_ID,
  STOP_ANCHORS_LAYER_ID,
  STOP_LABELS_LAYER_ID,
  StopLabelsManager,
  parseFeaturePropertySafe,
  resolveFocusedStopVisitId,
} from '../engine/stopLabelsLayer';
import {
  CAMERA_MAX_BEARING_SLEW_DEG_PER_SEC,
  CINEMA_MAX_CURVE_LEAD_DEG,
  computeLookAheadMeters,
  computeRotationReliefPaddingRatio,
  computeSpeedBreathingTargets,
  createSpringCameraState,
  FORWARD_PADDING_BOTTOM_PX,
  FORWARD_PADDING_TOP_RATIO,
  HERO_ORBIT_BEARING_DEG_PER_SEC,
  HERO_ORBIT_MIN_DWELL_MS,
  HERO_ORBIT_PITCH_DEG,
  offsetLatLngMeters,
  resolveStabilizedCameraTargetsInPlace,
  stepCriticalSpringInPlace,
  stepPhaseLockedCameraInPlace,
  type FlightCameraContext,
  type StabilizedCameraTarget,
} from '../engine/springCamera';
import type {
  AppSettings,
  CameraKeyframe,
  CameraMode,
  CityVeinsHub,
  CityVeinsNetworkResult,
  CityVeinsPlaybackMode,
  CorridorStagingState,
  DeterministicCameraConfig,
  GhostMode,
  GlobeAtlasPin,
  GlobeAtlasResult,
  GraphicsSettings,
  MapCanvasRenderHandle,
  MapStyleId,
  PhotoBurstStack,
  PlaceCategoryId,
  PlaceVisit,
  RenderAspectRatio,
  RenderResolutionTier,
  SeasonId,
  SeasonOverride,
  SplitCompareMode,
  SwarmSpeedPresetId,
  TelemetryFrame,
  TransportMode,
  Trip,
} from '../types/timeline';
import { buildSubwayPortalsGeoJson } from './PlayerCraft';

const StopInspectorPopover = lazy(() =>
  import('./StopInspectorPopover').then((m) => ({
    default: m.StopInspectorPopover,
  }))
);
import { sanitizeSettingsForEntitlement } from '../utils/entitlements';
import { formatClock } from '../utils/format';
import { clamp, haversineMeters, MODE_COLORS } from '../utils/geo';
import {
  triggerOvertakePulse,
  triggerSegmentPulse,
  triggerSuccessPulse,
} from '../utils/haptics';
import {
  buildCasingGradientExpression,
  buildCometGradientExpression,
  computeMeterAccurateTailDelta,
} from '../utils/lineGradient';
import {
  blendHexColor,
  buildSeasonalMicroPropsGeoJson,
  computeSeasonState,
  SEASON_PALETTES,
  type SeasonState,
} from '../utils/seasons';
import {
  ACCENT_THEMES,
  BUILDING_3D_SOLID_OPACITY,
  BUILDING_3D_SOURCE_MINZOOM,
  BUILDING_FOOTPRINTS_MINZOOM,
  DEFAULT_BUILDING_3D_MIN_ZOOM,
  resolveMobilePixelRatio,
} from '../utils/settings';
import { playArrivalChime } from '../utils/soundEngine';
import {
  computeScreenSpacePan,
  triggerSpatialCue,
} from '../utils/spatialFoleyEngine';
import {
  computeSolarState,
  computeValleyMistFactor,
  resolveEffectiveMapStyle,
} from '../utils/solar';
import {
  applyPoiDeclutterToMap,
  applySolarAtmospherePaletteToMap,
  buildGlobeAwareSkySpec,
  buildHeightGradedBuildingColorExpression,
  buildPreviewSunTimestampMs,
  buildSolid3DBuildingBaseExpression,
  buildSolid3DBuildingHeightExpression,
  buildSolid3DSnowRoofHeightExpression,
  computeSolarAtmospherePalette,
  configureSmoothAtmosphereTransitions,
  createSolarSchedulerState,
  getGlobeAtmosphereSpec,
  inspectUnifiedStyleLayers,
  shouldPushSolarUpdate,
  type SolarAtmospherePalette,
  type UnifiedBaseLayerRegistry,
} from '../engine/solarAtmosphere';
import {
  CHRONOMAP_PROTOCOL_PREFIX,
  computeLookaheadZ14Tiles,
  enforceOpenFreeMapVectorMaxZoom,
  extractLiveStyleTileTemplates,
  formatTileUrl,
  isCacheableTileUrl,
  OPENFREEMAP_VECTOR_MAXZOOM,
  precacheBoundsOverviewTiles,
  precacheCorridorTiles,
  precacheGlobeOverviewTiles,
  registerChronomapTileProtocol,
  rewriteStyleSourcesToChronomapProtocol,
  scheduleLookaheadTileWarmup,
  toChronomapProtocolUrl,
  waitForResolvedStyleTileTemplates,
} from '../utils/tileCache';

export const LINE_GRADIENT_MIN_PROGRESS_DELTA = 0.0015;
export const LINE_GRADIENT_MIN_INTERVAL_MS = 42; // Strict <= 24Hz main-thread line-gradient paint throttle

/**
 * Smart Mobile MSAA Guard (v4.1.0):
 * Disables 4x MSAA on high-DPI displays (`dpr >= 1.5`) where native OLED pixel
 * density already anti-aliases edges, saving 30–40% tile-based GPU memory bandwidth.
 */
export function shouldEnableWebGLAntialias(devicePixelRatio: number): boolean {
  const safeDpr =
    Number.isFinite(devicePixelRatio) && devicePixelRatio > 0
      ? devicePixelRatio
      : 1;
  return safeDpr < 1.5;
}

// Configure MapLibre GL JS v6 ESM worker URL, multi-core pool & parallel tile requests before any Map instantiates
if (
  typeof maplibregl?.setWorkerUrl === 'function' &&
  typeof maplibreWorkerUrl === 'string' &&
  maplibreWorkerUrl.length > 0
) {
  maplibregl.setWorkerUrl(maplibreWorkerUrl);
}
if (typeof maplibregl?.setWorkerCount === 'function') {
  const hwCores =
    typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number'
      ? navigator.hardwareConcurrency
      : 4;
  maplibregl.setWorkerCount(Math.min(4, Math.max(2, hwCores - 2)));
}
if (typeof maplibregl?.setMaxParallelImageRequests === 'function') {
  maplibregl.setMaxParallelImageRequests(16);
}

// Ensure MapLibre native `chronomap://` tile cache protocol is registered before any map mounts
registerChronomapTileProtocol();

const UNIFIED_OPENFREEMAP_STYLE = 'https://tiles.openfreemap.org/styles/liberty';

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
const GPU_PREBAKE_BBOX_WAIT_MS = 450;
const GPU_PREBAKE_DEST_WAIT_MS = 350;
const GPU_PREBAKE_START_WAIT_MS = 350;
const WORLD_AWAKENING_SWEEP_MS = 850;
const LOOKAHEAD_PREFETCH_INTERVAL_MS = 900;

/**
 * Mobile Fill-Rate Pixel Ratio Guard (v4.1.0):
 * Maps Graphics Quality presets to realistic mobile DPR ceilings:
 * - Performance (`LOW`/`MEDIUM`): `Math.min(dpr, 1.35)`
 * - Balanced Default (`HIGH`):    `Math.min(dpr, 1.75)`
 * - Ultra (`VERY_HIGH`):          `Math.min(dpr, 2.15)`
 */
export function resolveEffectivePixelRatio(
  devicePixelRatio: number,
  graphics: Pick<GraphicsSettings, 'preset' | 'pixelRatioCap'>
): number {
  return resolveMobilePixelRatio(
    devicePixelRatio,
    graphics.preset,
    graphics.pixelRatioCap
  );
}

function isSameBaseStyleGroup(a: MapStyleId, b: MapStyleId): boolean {
  return (a === 'SATELLITE') === (b === 'SATELLITE');
}

function buildZoomScaledCoreWidthExpression(
  baseWidth: number,
  isClayRibbon: boolean
): maplibregl.ExpressionSpecification {
  const scale = isClayRibbon ? 1.22 : 1.1;
  return [
    'interpolate',
    ['linear'],
    ['zoom'],
    10,
    Number((baseWidth * 0.78 * scale).toFixed(2)),
    14,
    Number((baseWidth * 1.12 * scale).toFixed(2)),
    17,
    Number((baseWidth * 1.48 * scale).toFixed(2)),
  ] as maplibregl.ExpressionSpecification;
}

function buildZoomScaledCasingWidthExpression(
  baseWidth: number
): maplibregl.ExpressionSpecification {
  return [
    'interpolate',
    ['linear'],
    ['zoom'],
    10,
    Number((baseWidth * 1.75).toFixed(2)),
    14,
    Number((baseWidth * 2.45).toFixed(2)),
    17,
    Number((baseWidth * 3.1).toFixed(2)),
  ] as maplibregl.ExpressionSpecification;
}

function apply3DBuildingCutoffToMap(
  map: maplibregl.Map,
  threshold: number,
  _effectiveStyle: MapStyleId
): void {
  try {
    if (map.getLayer('chronomap-3d-buildings')) {
      map.setPaintProperty(
        'chronomap-3d-buildings',
        'fill-extrusion-opacity',
        BUILDING_3D_SOLID_OPACITY
      );
      map.setPaintProperty(
        'chronomap-3d-buildings',
        'fill-extrusion-height',
        buildSolid3DBuildingHeightExpression(threshold)
      );
      map.setPaintProperty(
        'chronomap-3d-buildings',
        'fill-extrusion-base',
        buildSolid3DBuildingBaseExpression(threshold)
      );
    }
    if (map.getLayer('chronomap-3d-snow-roofs')) {
      map.setPaintProperty('chronomap-3d-snow-roofs', 'fill-extrusion-opacity', 0.96);
      map.setPaintProperty(
        'chronomap-3d-snow-roofs',
        'fill-extrusion-base',
        buildSolid3DBuildingHeightExpression(threshold)
      );
      map.setPaintProperty(
        'chronomap-3d-snow-roofs',
        'fill-extrusion-height',
        buildSolid3DSnowRoofHeightExpression(threshold)
      );
    }
  } catch {
    // Ignore transient style layer updates
  }
}

function waitForSourceReadyOrTimeout(
  map: maplibregl.Map,
  timeoutMs: number
): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timerId);
      map.off('sourcedata', onSourceData);
      map.off('idle', done);
      resolve();
    };
    const onSourceData = () => {
      try {
        if (typeof map.areTilesLoaded === 'function' && map.areTilesLoaded()) {
          done();
        }
      } catch {
        // Ignore transient tile check errors
      }
    };
    const timerId = window.setTimeout(done, Math.max(40, timeoutMs));
    map.on('sourcedata', onSourceData);
    map.once('idle', done);
  });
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
  if (styleId === 'SATELLITE') {
    return SATELLITE_HYBRID_STYLE;
  }
  // Single Unified OpenFreeMap Style for Dynamic, Day, Night, Clay & LiDAR
  // (NEVER tears down SourceCache or reloads tiles when toggling between modes)
  return UNIFIED_OPENFREEMAP_STYLE;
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

function syncSpaceTimeCubeLayer(
  map: maplibregl.Map,
  trip: Trip | null,
  controller: AnimationController,
  cubeLayer: SpaceTimeCubeWebGLLayer,
  enabled: boolean
): void {
  const baked = controller.getBakedTimeline();
  const active = Boolean(enabled && trip && baked && baked.count >= 2);

  if (active && trip && baked) {
    if (!map.getLayer(SPACE_TIME_CUBE_LAYER_ID)) {
      try {
        map.addLayer(cubeLayer);
      } catch {
        // Ignore headless WebGL context errors
      }
    }
    cubeLayer.setTimelineData({
      trip,
      count: baked.count,
      times: baked.times,
      lats: baked.lats,
      lngs: baked.lngs,
      modeIndices: baked.modeIndices,
    });
  } else {
    cubeLayer.setTimelineData(null);
    if (map.getLayer(SPACE_TIME_CUBE_LAYER_ID)) {
      try {
        map.removeLayer(SPACE_TIME_CUBE_LAYER_ID);
      } catch {
        // Ignore transient style removal errors
      }
    }
  }
}

/**
 * Toggles visibility on EVERY 3D fill-extrusion, seasonal decoration, & scenery
 * layer AND every 2D Swiss cartographic layer in the current map style.
 * Consolidates all full-city 3D buildings onto `chronomap-3d-buildings` + optional
 * winter-only `chronomap-3d-snow-roofs` (zero secondary building line outlines).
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
    } else if (id === 'chronomap-water-bank') {
      setVis(id, mapStyle !== 'SATELLITE');
    } else if (id === 'chronomap-building-footprints') {
      setVis(id, mapStyle !== 'SATELLITE');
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
      // Single-pass GPU consolidation: only `chronomap-3d-buildings` renders city extrusions
      setVis(id, enable3D && id === 'chronomap-3d-buildings');
    }
  }
}

/**
 * Applies cohesive hemisphere-aware seasonal palette grading across 3D foliage
 * canopies and winter snow-capped roofs blended cleanly with solar darkness.
 */
function applySeasonalMapGrading(
  map: maplibregl.Map,
  seasonState: SeasonState,
  mapStyle: MapStyleId,
  enable3D: boolean,
  seasonalDecorations: boolean,
  graphics: GraphicsSettings,
  solarDarkness: number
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

  // 1. Seasonal 3D Foliage Canopies (Spring sakura/chartreuse, Summer emerald, Autumn amber, Winter frost)
  const nightShadeTarget = '#0a1622';
  const shadeAmt = clamp(darkness * 0.62, 0, 0.65);
  const c0 = blendHexColor(palette.foliageColors[0], nightShadeTarget, shadeAmt);
  const c1 = blendHexColor(palette.foliageColors[1], nightShadeTarget, shadeAmt);
  const c2 = blendHexColor(palette.foliageColors[2], nightShadeTarget, shadeAmt);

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
      map.setPaintProperty(
        'chronomap-3d-parks',
        'fill-extrusion-opacity',
        isSat ? 0.28 : 0.52
      );
    } catch {
      // Ignore transient style errors
    }
  }

  // Winter 3D Snow-Capped Roofs subtle tinting (crisp #F1F5F9 by day, moonlit frost at night)
  if (map.getLayer('chronomap-3d-snow-roofs') && season === 'winter') {
    const snowColor = blendHexColor('#F1F5F9', '#cbd5e1', darkness * 0.55);
    try {
      map.setPaintProperty('chronomap-3d-snow-roofs', 'fill-extrusion-color', snowColor);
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
  placeCategories?: Record<string, PlaceCategoryId>;
  geocodeCache: Record<string, string>;
  onSavePlaceCustomization?: (
    lat: number,
    lng: number,
    nickname: string,
    category: PlaceCategoryId
  ) => void;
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
  ghostMode?: GhostMode;
  directorEnabled?: boolean;
  directorKeyframes?: CameraKeyframe[];
  onDirectorManualOverride?: () => void;
  solarPreviewHour?: number | null;
  cityVeinsActive?: boolean;
  cityVeinsNetwork?: CityVeinsNetworkResult | null;
  cityVeinsPlaybackMode?: CityVeinsPlaybackMode;
  cityVeinsPlaying?: boolean;
  cityVeinsHeartbeatHour?: number;
  globeModeActive?: boolean;
  globeAtlas?: GlobeAtlasResult | null;
  globeAutoSpin?: boolean;
  onPauseGlobeAutoSpin?: () => void;
  globeSolarUtcHour?: number | null;
  selectedGlobePin?: GlobeAtlasPin | null;
  onSelectGlobePin?: (pin: GlobeAtlasPin | null) => void;
  onRequestGlobeAtlas?: () => void;
  orbitalDiveRequest?: { seq: number; trip: Trip; autoPlay: boolean } | null;
  onOrbitalDiveComplete?: (info: { tripId: string; autoPlay: boolean }) => void;
  onOrbitalDiveCancel?: () => void;
  swarmActive?: boolean;
  stagedSwarm?: StagedTimeSwarm | null;
  swarmPlaying?: boolean;
  swarmSpeedPreset?: SwarmSpeedPresetId;
  swarmSeekRequest?: { seq: number; clockSec: number } | null;
  swarmFocusedDayId?: string | null;
  onClearSwarmFocus?: () => void;
  onSwarmClockTick?: (clockSec: number, movingDayIds: string[]) => void;
  splitActive?: boolean;
  splitCompareMode?: SplitCompareMode;
  splitLeftStyleOverride?: MapStyleId | null;
  splitLeftGeoJson?: GeoJSON.FeatureCollection | null;
  splitFitBounds?: [[number, number], [number, number]] | null;
  splitFitSeq?: number;
  onInspectorStateChange?: (state: {
    stopInspectorOpen: boolean;
    veinsHubOpen: boolean;
  }) => void;
  closeInspectorNonce?: number;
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
  placeCategories,
  geocodeCache,
  onSavePlaceCustomization,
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
  ghostMode = 'OFF',
  directorEnabled = false,
  directorKeyframes = [],
  onDirectorManualOverride,
  solarPreviewHour = null,
  cityVeinsActive = false,
  cityVeinsNetwork = null,
  cityVeinsPlaybackMode = 'all_flow',
  cityVeinsPlaying = true,
  cityVeinsHeartbeatHour = 8.5,
  globeModeActive = false,
  globeAtlas = null,
  globeAutoSpin = true,
  onPauseGlobeAutoSpin,
  globeSolarUtcHour = null,
  selectedGlobePin = null,
  onSelectGlobePin,
  onRequestGlobeAtlas,
  orbitalDiveRequest = null,
  onOrbitalDiveComplete,
  onOrbitalDiveCancel,
  swarmActive = false,
  stagedSwarm = null,
  swarmPlaying = true,
  swarmSpeedPreset = 'fit30s',
  swarmSeekRequest = null,
  swarmFocusedDayId = null,
  onClearSwarmFocus,
  onSwarmClockTick,
  splitActive = false,
  splitCompareMode = 'styles',
  splitLeftStyleOverride = null,
  splitLeftGeoJson = null,
  splitFitBounds = null,
  splitFitSeq = 0,
  onInspectorStateChange,
  closeInspectorNonce = 0,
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

  const placeCategoriesRef = useRef<Record<string, PlaceCategoryId>>(placeCategories ?? {});
  placeCategoriesRef.current = placeCategories ?? {};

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
  const lastTrailPaintTimeMsRef = useRef<number>(0);
  const lastTrailMetaRef = useRef<string>('');
  const lastTrailGradientKeyRef = useRef<string>('');
  const lastTrailSpeedNormRef = useRef<number>(-1);
  const lastPaletteGlowBoostRef = useRef<number>(1.0);
  const lastSolarDarknessRef = useRef<number>(0.85);
  const isApplyingFrameRef = useRef<boolean>(false);
  const unifiedLayersRef = useRef<UnifiedBaseLayerRegistry>({
    firstOverlayLayerId: undefined,
    backgroundIds: [],
    landFillIds: [],
    parkFillIds: [],
    waterFillIds: [],
    waterLineIds: [],
    arterialRoadIds: [],
    secondaryRoadIds: [],
    minorRoadIds: [],
    roadCasingIds: [],
    baseBuildingFillIds: [],
    labelIds: [],
    minorPoiLayerIds: [],
  });
  const solarSchedulerRef = useRef(createSolarSchedulerState());
  const solarPreviewHourRef = useRef<number | null>(solarPreviewHour);
  solarPreviewHourRef.current = solarPreviewHour;
  const liveTileTemplatesRef = useRef<string[]>([]);
  const lastLookaheadPrefetchMsRef = useRef<number>(0);
  const entrySweepCancelRef = useRef<(() => void) | null>(null);
  const entrySweepProgressRef = useRef<number | null>(null);

  const lastHapticRef = useRef<{
    tripId: string;
    mode: TransportMode;
    visitId: string | null;
  } | null>(null);

  // Pure WebGL2 3D Craft Layer (Player + Chrono-Ghost) & Native GPU 3D Stop Labels (v4.0.0)
  const craft3dLayerRef = useRef<Craft3DWebGLLayer>(new Craft3DWebGLLayer());
  const craftPoseScratchRef = useRef<CraftPoseInput>({
    visible: false,
    lng: 0,
    lat: 0,
    altitudeM: 0,
    bearingDeg: 0,
    rollDeg: 0,
    pitchDeg: 0,
    mode: 'WALKING',
    subtype: 'WALKING',
    isSubway: false,
    brakeIntensity: 0,
    speedKmh: 0,
    enable3D: true,
    enabled3DCrafts: true,
    mapStyle: 'DARK',
    solarDarkness: 0.85,
    nowPerfMs: 0,
    ghostVisible: false,
    ghostLng: 0,
    ghostLat: 0,
    ghostBearingDeg: 0,
    ghostMode: 'WALKING',
    ghostProfile: 'OFF',
    ghostOvertakeShimmer: 0,
  });
  const stopLabelsManagerRef = useRef<StopLabelsManager>(new StopLabelsManager());
  const [inspectedVisit, setInspectedVisit] = useState<PlaceVisit | null>(null);
  const inspectedVisitRef = useRef<PlaceVisit | null>(null);
  inspectedVisitRef.current = inspectedVisit;
  const stopClickTimestampRef = useRef<number>(0);

  // v4.2.0 City Veins Arterial Flow & 24h GPU Pulse Layer
  const cityVeinsPulseLayerRef = useRef<CityVeinsPulseWebGLLayer>(
    new CityVeinsPulseWebGLLayer()
  );
  const cityVeinsActiveRef = useRef<boolean>(cityVeinsActive);
  cityVeinsActiveRef.current = cityVeinsActive;
  const cityVeinsNetworkRef = useRef<CityVeinsNetworkResult | null>(cityVeinsNetwork);
  cityVeinsNetworkRef.current = cityVeinsNetwork;
  const wasCityVeinsActiveRef = useRef<boolean>(false);
  const lastFittedVeinsSessionRef = useRef<string | null>(null);
  const lastUploadedVeinsKeyRef = useRef<string | null>(null);
  const [inspectedHub, setInspectedHub] = useState<Pick<
    CityVeinsHub,
    'id' | 'name' | 'visits' | 'peakHour'
  > | null>(null);

  // v4.3.0 3D Solar-Lit Earth Globe, Life Constellation Atlas & Orbital Dive refs
  const globeModeActiveRef = useRef<boolean>(globeModeActive);
  globeModeActiveRef.current = globeModeActive;
  const globeAtlasRef = useRef<GlobeAtlasResult | null>(globeAtlas);
  globeAtlasRef.current = globeAtlas;
  const globeAutoSpinRef = useRef<boolean>(globeAutoSpin);
  globeAutoSpinRef.current = globeAutoSpin;
  const onPauseGlobeAutoSpinRef = useRef(onPauseGlobeAutoSpin);
  onPauseGlobeAutoSpinRef.current = onPauseGlobeAutoSpin;
  const globeSolarUtcHourRef = useRef<number | null>(globeSolarUtcHour);
  globeSolarUtcHourRef.current = globeSolarUtcHour;
  const selectedGlobePinRef = useRef<GlobeAtlasPin | null>(selectedGlobePin);
  selectedGlobePinRef.current = selectedGlobePin;
  const onSelectGlobePinRef = useRef(onSelectGlobePin);
  onSelectGlobePinRef.current = onSelectGlobePin;
  const onRequestGlobeAtlasRef = useRef(onRequestGlobeAtlas);
  onRequestGlobeAtlasRef.current = onRequestGlobeAtlas;
  const onOrbitalDiveCompleteRef = useRef(onOrbitalDiveComplete);
  onOrbitalDiveCompleteRef.current = onOrbitalDiveComplete;
  const onOrbitalDiveCancelRef = useRef(onOrbitalDiveCancel);
  onOrbitalDiveCancelRef.current = onOrbitalDiveCancel;
  const wasGlobeModeActiveRef = useRef<boolean>(false);
  const lastUploadedGlobeAtlasKeyRef = useRef<string | null>(null);
  const lastTerminatorSubsolarRef = useRef<SubsolarPoint | null>(null);
  const activeDiveRef = useRef<OrbitalDiveHandle | null>(null);
  const lastDiveSeqRef = useRef<number>(0);
  const skipPreStagingForTripIdRef = useRef<string | null>(null);
  const exitedGlobeViaDiveRef = useRef<boolean>(false);
  const requestedZoomOutAtlasRef = useRef<boolean>(false);

  // v4.5.0 Multi-Day Time Swarm & Live Split-Screen Wipe refs (timeSwarmEngine loaded lazily on first Swarm entry)
  const swarmLayerRef = useRef<SwarmCraftsWebGLLayer>(
    new SwarmCraftsWebGLLayer()
  );
  const swarmEngineModRef = useRef<typeof import('../engine/timeSwarmEngine') | null>(
    null
  );
  const [swarmEngineReady, setSwarmEngineReady] = useState(false);
  const swarmPosePoolRef = useRef<SwarmCraftPose[]>([]);

  useEffect(() => {
    if (!swarmActive || swarmEngineModRef.current) return;
    let cancelled = false;
    void import('../engine/timeSwarmEngine').then((mod) => {
      if (cancelled) return;
      swarmEngineModRef.current = mod;
      swarmPosePoolRef.current = mod.createSwarmPosePool();
      setSwarmEngineReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [swarmActive]);
  const swarmActiveRef = useRef<boolean>(swarmActive);
  swarmActiveRef.current = swarmActive;
  const stagedSwarmRef = useRef<StagedTimeSwarm | null>(stagedSwarm);
  stagedSwarmRef.current = stagedSwarm;
  const swarmPlayingRef = useRef<boolean>(swarmPlaying);
  swarmPlayingRef.current = swarmPlaying;
  const swarmSpeedPresetRef = useRef<SwarmSpeedPresetId>(swarmSpeedPreset);
  swarmSpeedPresetRef.current = swarmSpeedPreset;
  const swarmFocusedDayIdRef = useRef<string | null>(swarmFocusedDayId);
  swarmFocusedDayIdRef.current = swarmFocusedDayId;
  const onClearSwarmFocusRef = useRef(onClearSwarmFocus);
  onClearSwarmFocusRef.current = onClearSwarmFocus;
  const onSwarmClockTickRef = useRef(onSwarmClockTick);
  onSwarmClockTickRef.current = onSwarmClockTick;
  const swarmClockSecRef = useRef<number>(7 * 3600);
  const lastSwarmSeekSeqRef = useRef<number>(0);
  const lastUploadedSwarmKeyRef = useRef<string | null>(null);
  const wasSwarmActiveRef = useRef<boolean>(false);
  const swarmFocusEaseUntilRef = useRef<number>(0);

  const splitActiveRef = useRef<boolean>(splitActive);
  splitActiveRef.current = splitActive;
  const splitCompareModeRef = useRef<SplitCompareMode>(splitCompareMode);
  splitCompareModeRef.current = splitCompareMode;
  const splitLeftStyleOverrideRef = useRef<MapStyleId | null>(splitLeftStyleOverride);
  splitLeftStyleOverrideRef.current = splitLeftStyleOverride;
  const splitLeftGeoJsonRef = useRef<GeoJSON.FeatureCollection | null>(splitLeftGeoJson);
  splitLeftGeoJsonRef.current = splitLeftGeoJson;
  const wasSplitActiveRef = useRef<boolean>(false);
  const lastSplitFitSeqRef = useRef<number>(-1);

  const effectiveBaseMapStyle: MapStyleId =
    splitActive && splitLeftStyleOverride
      ? splitLeftStyleOverride
      : settings.mapStyle;

  const ghostModeRef = useRef<GhostMode>(ghostMode);
  ghostModeRef.current = ghostMode;
  const lastGhostOvertakeSeqRef = useRef(0);

  const directorEnabledRef = useRef<boolean>(directorEnabled);
  directorEnabledRef.current = directorEnabled;
  const directorKeyframesRef = useRef<CameraKeyframe[]>(directorKeyframes);
  directorKeyframesRef.current = directorKeyframes;
  const onDirectorManualOverrideRef = useRef(onDirectorManualOverride);
  onDirectorManualOverrideRef.current = onDirectorManualOverride;
  const compiledSplineRef = useRef<CompiledCameraSpline | null>(null);
  const directorPoseRef = useRef<EvaluatedCameraPose>(createMutableCameraPose());
  const directorOrbitAccumRef = useRef(0);
  const directorLastPerfMsRef = useRef<number | null>(null);
  const zeroPaddingRef = useRef({ top: 0, bottom: 0, left: 0, right: 0 });
  const renderSplineCacheRef = useRef<{
    keyframes: CameraKeyframe[];
    spline: CompiledCameraSpline;
  } | null>(null);

  const lastSubwayPortalsKeyRef = useRef<string>('');

  const flightArcLayerRef = useRef<FlightArcWebGLLayer>(new FlightArcWebGLLayer());
  const spaceTimeCubeLayerRef = useRef<SpaceTimeCubeWebGLLayer>(
    new SpaceTimeCubeWebGLLayer()
  );

  const photoHandlesRef = useRef<PhotoMarkerHandle[]>([]);
  const onSelectPhotoStackRef = useRef(onSelectPhotoStack);
  onSelectPhotoStackRef.current = onSelectPhotoStack;
  const springCamRef = useRef(createSpringCameraState());
  const stabilizedTargetRef = useRef<StabilizedCameraTarget>({
    zoom: 15.2,
    pitch: 54,
    band: 'STREET_CRUISE',
    smoothedGroundSpeedMps: 0,
  });
  // Pre-allocated mutable forward-look padding object (zero per-frame allocations at 120Hz)
  const forwardPaddingRef = useRef<{
    top: number;
    bottom: number;
    left: number;
    right: number;
  }>({ top: 0, bottom: FORWARD_PADDING_BOTTOM_PX, left: 0, right: 0 });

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
   * Consolidated 2-Layer GPU `line-gradient` Tail Shader (v2.6.0–v4.0.0):
   * Uses ONLY 2 GPU route layers (`chronomap-route-glow` + `chronomap-route-core`)
   * with ZERO `GeoJSONSource.setData()` calls during playback, and thresholds
   * `line-gradient` expression updates to `>= 0.0008` arc-progress delta to slash
   * main-thread style recompilations by ~70% while chevron & camera stay 120Hz.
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

      const effectiveStyle =
        renderStyleOverrideRef.current ??
        (splitActiveRef.current && splitLeftStyleOverrideRef.current
          ? splitLeftStyleOverrideRef.current
          : curSettings.mapStyle);
      const isClayRibbon = effectiveStyle === 'clay';
      const isPlayingNow = frame.isPlaying;
      const subwayConduitActive = isProRef.current && frame.isSubway;
      const metaKey = `${frame.tripId}:${effectiveStyle}:${speedGraded ? '2' : 'm'}:${curSettings.accentTheme}:${glowScale.toFixed(2)}:${curSettings.routeWidth}:${isPlayingNow ? 'p' : 's'}:${subwayConduitActive ? 'sub' : 'surf'}`;
      const metaChanged = metaKey !== lastTrailMetaRef.current;
      const nowTrailPerf = performance.now();
      const progressDelta = Math.abs(frame.lineProgress - lastTrailProgressRef.current);
      const elapsedTrailMs = nowTrailPerf - lastTrailPaintTimeMsRef.current;
      const isEndpointSnap =
        (frame.lineProgress <= 0 || frame.lineProgress >= 1) && progressDelta > 0;
      // Zero paused-frame thrashing: skip setPaintProperty completely on stationary paused frames
      if (
        !force &&
        !metaChanged &&
        !isDeterministicRenderRef.current &&
        !isPlayingNow &&
        !isEndpointSnap &&
        progressDelta < LINE_GRADIENT_MIN_PROGRESS_DELTA
      ) {
        return;
      }
      if (
        !force &&
        !metaChanged &&
        !isDeterministicRenderRef.current &&
        !isEndpointSnap &&
        (progressDelta < LINE_GRADIENT_MIN_PROGRESS_DELTA ||
          elapsedTrailMs < LINE_GRADIENT_MIN_INTERVAL_MS)
      ) {
        return;
      }

      lastTrailProgressRef.current = frame.lineProgress;
      lastTrailPaintTimeMsRef.current = nowTrailPerf;
      lastTrailMetaRef.current = metaKey;

      const accent = ACCENT_THEMES[curSettings.accentTheme];
      const activeModeColor = subwayConduitActive
        ? '#8b5cf6'
        : MODE_COLORS[frame.mode === 'STILL' ? 'WALKING' : frame.mode];
      const themeColor = subwayConduitActive
        ? '#22d3ee'
        : curSettings.accentTheme === 'CYAN'
          ? activeModeColor
          : accent.primary;
      const colorStops = subwayConduitActive
        ? [
            { progress: 0, color: '#8b5cf6' },
            { progress: 1, color: '#22d3ee' },
          ]
        : speedGraded
          ? prebaked.speedColorStops
          : prebaked.colorStops;

      const speedNorm = clamp(frame.speedKmh / 110, 0, 1);
      // Physical meter-accurate tail length (450m..3200m) converted to exact arc delta (<= 0.25)
      const tailSpan = computeMeterAccurateTailDelta(
        frame.speedKmh,
        frame.totalDistanceM,
        frame.mode === 'STILL'
      );
      const glowBoost = lastPaletteGlowBoostRef.current;
      // Zero-Redundancy Paint Caching: skip identical quantized gradient stop sets
      const quantizedProgressKey = Math.round(frame.lineProgress * 600);
      const quantizedSpanKey = Math.round(tailSpan * 200);
      const quantizedBoostKey = Math.round(glowBoost * 20);
      const gradientCacheKey = `${metaKey}:${quantizedProgressKey}:${quantizedSpanKey}:${quantizedBoostKey}`;
      if (
        !force &&
        !isDeterministicRenderRef.current &&
        gradientCacheKey === lastTrailGradientKeyRef.current
      ) {
        return;
      }
      lastTrailGradientKeyRef.current = gradientCacheKey;

      const needsScalarPaint =
        force ||
        metaChanged ||
        Math.abs(speedNorm - lastTrailSpeedNormRef.current) >= 0.08;
      if (needsScalarPaint) {
        lastTrailSpeedNormRef.current = speedNorm;
      }

      // Zero-worker custom layer guard: only update WebGL flight arc layer when actually attached
      if (map.getLayer(FLIGHT_ARC_LAYER_ID)) {
        flightArcLayerRef.current.setProgress(
          frame.lineProgress,
          themeColor,
          effectiveEnable3D || frame.isFlightArc
        );
      }

      try {
        // Tier 1: Zero-FBO Asphalt Contact Shadow using clean standard `line-opacity`
        if (map.getLayer('chronomap-route-casing')) {
          map.setPaintProperty(
            'chronomap-route-casing',
            'line-gradient',
            buildCasingGradientExpression(
              frame.lineProgress
            ) as maplibregl.ExpressionSpecification
          );
          if (needsScalarPaint) {
            map.setPaintProperty(
              'chronomap-route-casing',
              'line-width',
              buildZoomScaledCasingWidthExpression(curSettings.routeWidth)
            );
            map.setPaintProperty('chronomap-route-casing', 'line-blur', 2.5);
            map.setPaintProperty(
              'chronomap-route-casing',
              'line-opacity',
              subwayConduitActive ? 0.36 : 0.52
            );
          }
        }

        // Tier 2: Ambient Light Bleed (`line-blur: 9`, boosted gently at dusk/night)
        if (map.getLayer('chronomap-route-glow')) {
          map.setPaintProperty(
            'chronomap-route-glow',
            'line-gradient',
            buildCometGradientExpression({
              progress: frame.lineProgress,
              tailSpan,
              colorStops,
              layer: 'bloom',
              themeColor: subwayConduitActive ? '#8b5cf6' : themeColor,
            }) as maplibregl.ExpressionSpecification
          );
          if (needsScalarPaint) {
            map.setPaintProperty(
              'chronomap-route-glow',
              'line-width',
              curSettings.routeWidth *
                (subwayConduitActive
                  ? 3.6 + speedNorm * 1.2
                  : isClayRibbon
                    ? 3.1 + speedNorm * 1.2
                    : 2.9 + speedNorm * 1.2)
            );
            map.setPaintProperty(
              'chronomap-route-glow',
              'line-blur',
              glowScale > 0 ? 9 : 0
            );
            map.setPaintProperty(
              'chronomap-route-glow',
              'line-opacity',
              glowScale > 0
                ? Math.min(
                    0.96,
                    Number(
                      (
                        ((subwayConduitActive ? 0.68 : isClayRibbon ? 0.54 : 0.44) +
                          speedNorm * 0.16) *
                        glowScale *
                        glowBoost
                      ).toFixed(2)
                    )
                  )
                : 0
            );
          }
        }

        // Tier 3: Incandescent Core (zoom-scaled high-luminance filament + white-hot leading tip)
        if (map.getLayer('chronomap-route-core')) {
          const upcomingColor = isClayRibbon
            ? isPlayingNow
              ? 'rgba(28, 25, 23, 0.06)'
              : 'rgba(28, 25, 23, 0.16)'
            : isPlayingNow
              ? 'rgba(255, 255, 255, 0.04)'
              : 'rgba(255, 255, 255, 0.12)';
          map.setPaintProperty(
            'chronomap-route-core',
            'line-gradient',
            buildCometGradientExpression({
              progress: frame.lineProgress,
              tailSpan,
              colorStops,
              layer: 'mid',
              themeColor,
              upcomingColor,
            }) as maplibregl.ExpressionSpecification
          );
          if (needsScalarPaint) {
            map.setPaintProperty(
              'chronomap-route-core',
              'line-width',
              buildZoomScaledCoreWidthExpression(curSettings.routeWidth, isClayRibbon)
            );
          }
        }

        // Zero-FBO static ghost preview using clean standard `line-opacity`
        if ((force || metaChanged) && map.getLayer('ghost-route-line')) {
          const ghostAlpha = isPlayingNow ? 0.06 : 0.14;
          map.setPaintProperty('ghost-route-line', 'line-opacity', ghostAlpha);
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
      if (
        cityVeinsActiveRef.current ||
        globeModeActiveRef.current ||
        swarmActiveRef.current ||
        splitActiveRef.current ||
        activeDiveRef.current
      ) {
        return;
      }

      const currentTrip = tripRef.current;
      if (!currentTrip || currentTrip.id !== frame.tripId) return;

      const curSettings = settingsRef.current;
      const nowPerf = performance.now();

      // 1. Thresholded 2-layer GPU line-gradient comet-tail update (no redundant recompiles when paused)
      updateActiveRouteTrail(map, frame, false);

      // 2. Choreographed 3D Photo Memory Focus (early-returns immediately when no photo stacks)
      updatePhotoMemoryFocus(frame, currentTrip.durationMs);

      // 2b. Mechanical segment / visit arrival haptic pulse during active playback
      const curVisitId = frame.activeVisit ? frame.activeVisit.id : null;
      const prevHaptic = lastHapticRef.current;
      if (prevHaptic && prevHaptic.tripId === frame.tripId && frame.isPlaying) {
        const modeChanged = prevHaptic.mode !== frame.mode;
        const arrivedAtVisit = curVisitId !== null && curVisitId !== prevHaptic.visitId;
        if (modeChanged || arrivedAtVisit) {
          triggerSegmentPulse();
          playArrivalChime(arrivedAtVisit ? 'visit' : 'mode');
          if (arrivedAtVisit && frame.activeVisit && isProRef.current) {
            const pt = map.project([frame.activeVisit.lng, frame.activeVisit.lat]);
            const vw = map.getCanvas()?.clientWidth || window.innerWidth || 1;
            triggerSpatialCue('diorama', computeScreenSpacePan(pt.x, vw));
          }
        }
      }
      lastHapticRef.current = {
        tripId: frame.tripId,
        mode: frame.mode,
        visitId: curVisitId,
      };

      // Cancel the 0.85s World Awakening entry sweep cleanly if user scrubs timeline
      if (
        entrySweepCancelRef.current &&
        entrySweepProgressRef.current !== null &&
        Math.abs(frame.progress - entrySweepProgressRef.current) > 0.004
      ) {
        entrySweepCancelRef.current();
      }

      // 3. Quantized Zero-Stall Dynamic Lighting Scheduler, GPU Sky/Sun & 4-Season Scenery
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

      // Sync Subway Station Portal Rings GeoJSON once per trip/entitlement
      const portalsKey = `${frame.tripId}:${proActive ? 'pro' : 'free'}`;
      if (portalsKey !== lastSubwayPortalsKeyRef.current) {
        lastSubwayPortalsKeyRef.current = portalsKey;
        const portalSource = map.getSource('chronomap-subway-portals') as
          | maplibregl.GeoJSONSource
          | undefined;
        if (portalSource) {
          portalSource.setData(
            proActive ? buildSubwayPortalsGeoJson(currentTrip) : EMPTY_FC
          );
        }
      }

      const isDeterministic = isDeterministicRenderRef.current;
      const isDynamicMode = effectiveStyle === 'DYNAMIC';
      const previewHour = isDynamicMode ? solarPreviewHourRef.current : null;
      const solarTsMs =
        previewHour !== null
          ? buildPreviewSunTimestampMs(frame.currentTimeMs, frame.lng, previewHour)
          : frame.currentTimeMs;
      const solar = computeSolarState(frame.lat, frame.lng, solarTsMs);
      const valleyMist = computeValleyMistFactor(
        solar,
        seasonState.season,
        proActive && curSettings.graphics.volumetricMist && effectiveEnable3D,
        curSettings.graphics.mistIntensity
      );

      const scheduler = solarSchedulerRef.current;
      const seasonPaintKey = `${seasonState.season}:${effectiveSeasonalDecorations}:${effectiveEnable3D}:${effectiveStyle}:${curSettings.graphics.waterReflections}:${curSettings.graphics.nightIntensity}`;
      const seasonOrModeChanged = seasonPaintKey !== lastAppliedSeasonPaintKeyRef.current;

      const shouldUpdateAtmosphere =
        isDeterministic ||
        seasonOrModeChanged ||
        shouldPushSolarUpdate(
          scheduler,
          effectiveStyle,
          solar.elevationDeg,
          solar.azimuthDeg,
          nowPerf,
          false
        );

      if (shouldUpdateAtmosphere) {
        const palette: SolarAtmospherePalette = computeSolarAtmospherePalette({
          mapStyle: effectiveStyle,
          solarElevationDeg: solar.elevationDeg,
          solarAzimuthDeg: solar.azimuthDeg,
          valleyMist,
          nightIntensity: curSettings.graphics.nightIntensity,
          season: seasonState.season,
        });

        const bucketChanged =
          palette.bucketKey !== scheduler.lastBucketKey ||
          scheduler.lastStyle !== effectiveStyle ||
          seasonOrModeChanged;

        scheduler.lastPushMs = nowPerf;
        scheduler.lastElevDeg = solar.elevationDeg;
        scheduler.lastAzDeg = solar.azimuthDeg;
        scheduler.lastStyle = effectiveStyle;

        if (bucketChanged) {
          scheduler.lastBucketKey = palette.bucketKey;
          lastAppliedSeasonPaintKeyRef.current = seasonPaintKey;
          lastPaletteGlowBoostRef.current = palette.routeGlowBoost;
          lastSolarDarknessRef.current = palette.darkness;

          applySolarAtmospherePaletteToMap(map, palette, unifiedLayersRef.current, {
            waterReflections: curSettings.graphics.waterReflections,
            enable3D: effectiveEnable3D,
            applyPoiVisibility: false,
            globeProjection: Boolean(curSettings.globeProjection ?? true) || globeModeActiveRef.current,
          });

          craft3dLayerRef.current.setSunLighting({
            azimuthDeg: palette.azimuthDeg,
            elevationDeg: palette.elevationDeg,
            lightColorHex: palette.light.color,
            lightIntensity: palette.light.intensity,
            darkness: palette.darkness,
          });

          applySeasonalMapGrading(
            map,
            seasonState,
            effectiveStyle,
            effectiveEnable3D,
            effectiveSeasonalDecorations,
            curSettings.graphics,
            palette.darkness
          );
        }
      }

      // 3b. Adaptive Prefetch Lookahead While Playing (warm next 3 z=14 tiles 2–4s ahead on idle)
      if (
        frame.isPlaying &&
        !isStagingRef.current &&
        !isDeterministic &&
        nowPerf - lastLookaheadPrefetchMsRef.current >= LOOKAHEAD_PREFETCH_INTERVAL_MS &&
        liveTileTemplatesRef.current.length > 0
      ) {
        lastLookaheadPrefetchMsRef.current = nowPerf;
        const effectiveGroundMps = Math.max(
          8,
          (frame.speedKmh / 3.6) * Math.max(1, frame.effectiveMultiplier)
        );
        const upcoming = computeLookaheadZ14Tiles(
          frame.lat,
          frame.lng,
          frame.cameraBearing,
          effectiveGroundMps,
          3
        );
        if (upcoming.length > 0) {
          const urls: string[] = [];
          const templates = liveTileTemplatesRef.current;
          for (let i = 0; i < upcoming.length; i++) {
            for (let s = 0; s < templates.length; s++) {
              urls.push(formatTileUrl(templates[s], upcoming[i]));
            }
          }
          scheduleLookaheadTileWarmup(urls, {
            signal: prefetchAbortRef.current?.signal,
          });
        }
      }

      // 3d. Conditional 3D Space-Time Cube WebGL Sky-Beacon & Laser Plumb-Line (ZERO GPU cost when OFF)
      const cubeActive = proActive && curSettings.graphics.spaceTimeCube;
      if (cubeActive && map.getLayer(SPACE_TIME_CUBE_LAYER_ID)) {
        spaceTimeCubeLayerRef.current.setLiveState(
          frame.progress,
          frame.lng,
          frame.lat,
          frame.mode,
          true
        );
      }

      // 3e. Decluttered Single-Active-Focus Stop Pill (approached <= 180m, active dwell, or user-tapped)
      // Lightweight MapLibre filter change ONLY when focused stop changes — ZERO `setData()` in RAF!
      const focusedStopId = resolveFocusedStopVisitId(
        currentTrip.visits,
        frame.lat,
        frame.lng,
        frame.activeVisit?.id ?? null,
        inspectedVisitRef.current?.id ?? null
      );
      stopLabelsManagerRef.current.setFocusedStopId(map, focusedStopId);

      // 4. Mutate Pre-Allocated Single-Pass HiDPI Craft Pose Struct (ZERO DOM mutations, ZERO allocations)
      // Written BEFORE `map.jumpTo(...)` so the single unified WebGL2 render pass draws tiles,
      // rounded 3D buildings, route ribbon, depth-tested 3D crafts, and 3D stop labels in 1 frame.
      const showGhost = frame.ghostActive && ghostModeRef.current !== 'OFF';
      if (showGhost && frame.ghostOvertakeSeq > lastGhostOvertakeSeqRef.current) {
        lastGhostOvertakeSeqRef.current = frame.ghostOvertakeSeq;
        craft3dLayerRef.current.triggerGhostOvertakeShimmer(nowPerf);
        if (!isDeterministicRenderRef.current) {
          triggerOvertakePulse();
          if (proActive) {
            const gpt = map.project([frame.ghostLng, frame.ghostLat]);
            const vw = map.getCanvas()?.clientWidth || window.innerWidth || 1;
            triggerSpatialCue('ghost_overtake', computeScreenSpacePan(gpt.x, vw));
          }
        }
      }

      const craftPose = craftPoseScratchRef.current;
      craftPose.visible = true;
      craftPose.lng = frame.lng;
      craftPose.lat = frame.lat;
      craftPose.altitudeM = frame.isFlightArc ? frame.flightAltitudeAglM : 0;
      craftPose.bearingDeg = frame.bearing;
      craftPose.rollDeg = frame.craftRollDeg;
      craftPose.pitchDeg = frame.isFlightArc ? clamp(frame.climbRateMs * 0.45, -18, 18) : 0;
      craftPose.mode = frame.mode;
      craftPose.subtype = frame.activitySubtype;
      craftPose.isSubway = frame.isSubway;
      craftPose.brakeIntensity = frame.brakeIntensity;
      craftPose.speedKmh = frame.speedKmh;
      craftPose.enable3D = effectiveEnable3D;
      craftPose.enabled3DCrafts = curSettings.graphics.transportCrafts3D;
      craftPose.mapStyle = effectiveStyle;
      craftPose.solarDarkness = lastSolarDarknessRef.current;
      craftPose.nowPerfMs = nowPerf;
      craftPose.ghostVisible = showGhost;
      craftPose.ghostLng = frame.ghostLng;
      craftPose.ghostLat = frame.ghostLat;
      craftPose.ghostBearingDeg = frame.ghostBearing;
      craftPose.ghostMode = frame.ghostMode;
      craftPose.ghostProfile = ghostModeRef.current;
      craftPose.ghostOvertakeShimmer = 0;

      // 4b. Single-Tick Phase-Locked 120Hz Camera (`map.jumpTo`) — 0-Frame Craft Desync
      let cameraJumped = false;
      if (!isStagingRef.current && !isDeterministicRenderRef.current) {
        const mode = cameraModeRef.current;
        const activeSpline = compiledSplineRef.current;
        const useDirectorSpline =
          directorEnabledRef.current &&
          Boolean(activeSpline && activeSpline.keyframes.length >= 2) &&
          mode !== 'FREE';

        if (useDirectorSpline && activeSpline) {
          const dtSec =
            directorLastPerfMsRef.current !== null
              ? clamp((nowPerf - directorLastPerfMsRef.current) / 1000, 0, 0.05)
              : 0;
          directorLastPerfMsRef.current = nowPerf;
          if (!frame.isPlaying) {
            directorOrbitAccumRef.current = 0;
          }
          const pose = directorPoseRef.current;
          if (
            evaluateCameraSplineInPlace(
              activeSpline,
              frame.progress,
              directorOrbitAccumRef.current,
              pose
            )
          ) {
            if (frame.isPlaying && pose.orbitDegPerSec !== 0) {
              directorOrbitAccumRef.current += pose.orbitDegPerSec * dtSec;
            }
            controller.setExternalSpeedScale(pose.speedMultiplier);
            isApplyingFrameRef.current = true;
            try {
              craft3dLayerRef.current.updatePose(craftPose, false);
              map.jumpTo({
                center: [pose.lng, pose.lat],
                zoom: pose.zoom,
                pitch: curSettings.enable3D ? pose.pitch : 0,
                bearing: pose.bearing,
                padding: zeroPaddingRef.current,
              });
              cameraJumped = true;
            } finally {
              isApplyingFrameRef.current = false;
            }
          }
        } else {
          controller.setExternalSpeedScale(1);
          directorLastPerfMsRef.current = null;
          directorOrbitAccumRef.current = 0;

          const inCinemaDirector = cinemaModeRef.current && mode !== 'FREE';
          if (mode === 'CHASE' || mode === 'DRONE' || inCinemaDirector) {
            const cam = springCamRef.current;
            if (nowPerf < cam.transitionUntilMs) {
              cam.lastTimestampMs = nowPerf;
            } else {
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
                  effectiveMultiplier: frame.effectiveMultiplier,
                  activeSegmentKind: frame.activeSegment?.kind ?? null,
                  activeSegmentDistanceM: frame.activeSegment?.distanceM ?? 0,
                  flightContext,
                  uTurnProximity: frame.uTurnProximity,
                  building3dMinZoom: curSettings.building3dMinZoom,
                },
                nowPerf,
                stabilizedTargetRef.current
              );

              // Arrival Hero Orbit: smoothly ease into 60° pitch + gentle 7°/sec orbit at major stops (dwell > 4 min)
              const majorStopActive =
                frame.isPlaying &&
                !inCinemaDirector &&
                curSettings.enable3D &&
                proActive &&
                curSettings.graphics.stopDioramas3D &&
                Boolean(
                  frame.activeVisit &&
                    frame.activeVisit.dwellDurationMs > HERO_ORBIT_MIN_DWELL_MS
                );

              const dtSec = cam.initialized
                ? clamp((nowPerf - cam.lastTimestampMs) / 1000, 0.004, 0.05)
                : 0.016;

              if (majorStopActive && frame.activeVisit) {
                if (cam.heroOrbitVisitId !== frame.activeVisit.id) {
                  cam.heroOrbitVisitId = frame.activeVisit.id;
                  cam.heroOrbitBearingOffsetDeg = 0;
                }
                cam.heroOrbitActive = true;
                cam.heroOrbitBlend = clamp(cam.heroOrbitBlend + dtSec * 1.4, 0, 1);
                cam.heroOrbitBearingOffsetDeg =
                  (cam.heroOrbitBearingOffsetDeg + HERO_ORBIT_BEARING_DEG_PER_SEC * dtSec) % 360;
              } else {
                cam.heroOrbitActive = false;
                cam.heroOrbitBlend = clamp(cam.heroOrbitBlend - dtSec * 1.8, 0, 1);
                if (cam.heroOrbitBlend <= 0.01) {
                  cam.heroOrbitVisitId = null;
                  cam.heroOrbitBearingOffsetDeg = 0;
                }
              }

              const heroBlend = cam.heroOrbitBlend;
              const targetZoom =
                heroBlend > 0.01
                  ? stabilized.zoom + (15.5 - stabilized.zoom) * heroBlend
                  : stabilized.zoom;
              let targetPitch =
                heroBlend > 0.01 && curSettings.enable3D
                  ? stabilized.pitch + (HERO_ORBIT_PITCH_DEG - stabilized.pitch) * heroBlend
                  : stabilized.pitch;

              // Subtle ±6° look-into-turn curve lead on bearing (zero positional lag)
              const rawLeadDeg =
                heroBlend > 0.05 || frame.mode === 'STILL' || frame.isFlightArc
                  ? 0
                  : clamp(
                      frame.cinemaCurveLeadDeg,
                      -CINEMA_MAX_CURVE_LEAD_DEG,
                      CINEMA_MAX_CURVE_LEAD_DEG
                    );

              if (cam.initialized) {
                stepCriticalSpringInPlace(cam.curveLeadDeg, rawLeadDeg, 0.24, dtSec);
              } else {
                cam.curveLeadDeg.value = rawLeadDeg;
                cam.curveLeadDeg.velocity = 0;
              }

              const bearingLocked = frame.isBearingLocked;
              let targetBearing = bearingLocked
                ? cam.bearing.value
                : (frame.cameraBearing + cam.curveLeadDeg.value + 360) % 360;

              if (heroBlend > 0.01) {
                targetBearing =
                  (frame.cameraBearing + cam.heroOrbitBearingOffsetDeg + 360) % 360;
              } else if (inCinemaDirector) {
                const driftDeg = Math.sin((nowPerf / 25000) * Math.PI * 2) * 18;
                const baseHeading = bearingLocked
                  ? cam.bearing.value
                  : frame.cameraBearing;
                targetBearing = (baseHeading + driftDeg + 360) % 360;
                if (!curSettings.enable3D) {
                  targetPitch = 0;
                }
              }

              // Strictly phase-locked (0 ms positional lag) to player craft's exact interpolated (lng, lat)
              const anchorLat =
                heroBlend > 0.1 && frame.activeVisit ? frame.activeVisit.lat : frame.lat;
              const anchorLng =
                heroBlend > 0.1 && frame.activeVisit ? frame.activeVisit.lng : frame.lng;

              stepPhaseLockedCameraInPlace(
                cam,
                {
                  lng: anchorLng,
                  lat: anchorLat,
                  zoom: targetZoom,
                  pitch: targetPitch,
                  bearing: targetBearing,
                  updateBearing:
                    !bearingLocked || inCinemaDirector || heroBlend > 0.01,
                  bearingSmoothTimeSec:
                    heroBlend > 0.01
                      ? 0.42
                      : inCinemaDirector
                        ? 0.48
                        : isDrone
                          ? 0.22
                          : 0.24,
                  maxBearingSlewDegPerSec: CAMERA_MAX_BEARING_SLEW_DEG_PER_SEC,
                },
                nowPerf
              );

              // Rotation pitch-relief aware forward viewport padding (22% -> 10% during sharp turns)
              const vh = map.getCanvas().clientHeight || window.innerHeight || 720;
              const pad = forwardPaddingRef.current;
              const baseTopRatio = computeRotationReliefPaddingRatio(
                frame.uTurnProximity,
                cam.pitchReliefBlend
              );
              const topRatio =
                heroBlend > 0.01
                  ? baseTopRatio + (0.18 - baseTopRatio) * heroBlend
                  : baseTopRatio;
              pad.top = Math.round(vh * topRatio);
              pad.bottom = FORWARD_PADDING_BOTTOM_PX;
              pad.left = 0;
              pad.right = 0;

              isApplyingFrameRef.current = true;
              try {
                craft3dLayerRef.current.updatePose(craftPose, false);
                map.jumpTo({
                  center: [cam.lng.value, cam.lat.value],
                  zoom: cam.zoom.value,
                  pitch: cam.pitch.value,
                  bearing: cam.bearing.value,
                  padding: pad,
                });
                cameraJumped = true;
              } finally {
                isApplyingFrameRef.current = false;
              }
            }
          }
        }
      }

      // If camera did not jump (e.g., FREE or OVERVIEW mode), update 3D craft pose & request 1 WebGL2 repaint
      if (!cameraJumped) {
        craft3dLayerRef.current.updatePose(craftPose, true);
      }
    },
    [controller, updatePhotoMemoryFocus, updateActiveRouteTrail]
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

      // 0. Inspect unified base style layers once & insert subtle `chronomap-solar-veil`
      const unifiedLayers = inspectUnifiedStyleLayers(map);
      unifiedLayersRef.current = unifiedLayers;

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
            unifiedLayers.firstOverlayLayerId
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

      // Apply native MapLibre v6 3D Globe projection safely (seamless sphere z<=5.5 <-> flat Mercator z>=7.5)
      const useGlobeProj =
        Boolean(curSettings.globeProjection ?? true) || globeModeActiveRef.current;
      try {
        if (typeof map.setProjection === 'function') {
          map.setProjection({ type: useGlobeProj ? 'globe' : 'mercator' });
        }
      } catch {
        // Ignore environments without projection support
      }

      const effectiveStyle =
        renderStyleOverrideRef.current ??
        (splitActiveRef.current && splitLeftStyleOverrideRef.current
          ? splitLeftStyleOverrideRef.current
          : curSettings.mapStyle);
      const effectiveEnable3D = render3DOverrideRef.current ?? curSettings.enable3D;
      const gfx = curSettings.graphics;
      const isLidarMap = effectiveStyle === 'lidar';

      // 1. Reuse OpenFreeMap's existing `openmaptiles` source when present (halves tile parsing & memory);
      //    only mount fallback `openfreemap-3d` (strictly locked to `maxzoom: 14`) in Satellite mode.
      const hasOpenMapTiles = Boolean(map.getSource('openmaptiles'));
      const vectorSourceId = hasOpenMapTiles ? 'openmaptiles' : 'openfreemap-3d';
      if (!hasOpenMapTiles && !map.getSource('openfreemap-3d')) {
        map.addSource('openfreemap-3d', {
          type: 'vector',
          url: 'https://tiles.openfreemap.org/planet',
          maxzoom: OPENFREEMAP_VECTOR_MAXZOOM,
          sparse: true,
        });
      }
      enforceOpenFreeMapVectorMaxZoom(map, OPENFREEMAP_VECTOR_MAXZOOM);

      const isLightMap =
        effectiveStyle === 'DAYLIGHT' ||
        effectiveStyle === 'DYNAMIC' ||
        effectiveStyle === 'clay';
      const isSatMap = effectiveStyle === 'SATELLITE';

      // Compute initial solar/mode atmosphere palette for crisp first-frame presentation
      const initialSolarTs =
        effectiveStyle === 'DYNAMIC' && solarPreviewHourRef.current !== null
          ? buildPreviewSunTimestampMs(
              snap?.currentTimeMs ?? tripRef.current?.startTimeMs ?? Date.now(),
              snap?.lng ?? tripRef.current?.waypoints[0]?.lng ?? 14.4,
              solarPreviewHourRef.current
            )
          : snap?.currentTimeMs ?? tripRef.current?.startTimeMs ?? Date.now();
      const initialSolar = computeSolarState(
        snap?.lat ?? tripRef.current?.waypoints[0]?.lat ?? 50,
        snap?.lng ?? tripRef.current?.waypoints[0]?.lng ?? 14.4,
        initialSolarTs
      );
      const initialPalette = computeSolarAtmospherePalette({
        mapStyle: effectiveStyle,
        solarElevationDeg: initialSolar.elevationDeg,
        solarAzimuthDeg: initialSolar.azimuthDeg,
        nightIntensity: gfx.nightIntensity,
      });

      // 1a-00. Living Water Hairline Bank Contours (`chronomap-water-bank`)
      if (!map.getLayer('chronomap-water-bank')) {
        try {
          map.addLayer(
            {
              id: 'chronomap-water-bank',
              type: 'line',
              source: vectorSourceId,
              'source-layer': 'water',
              minzoom: 11,
              layout: {
                visibility: isSatMap ? 'none' : 'visible',
                'line-cap': 'round',
                'line-join': 'round',
              },
              paint: {
                'line-color': initialPalette.waterBankColor,
                'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.5, 14, 0.9, 17, 1.35],
                'line-opacity': gfx.waterReflections ? initialPalette.waterBankOpacity : 0.18,
              },
            },
            unifiedLayers.firstOverlayLayerId
          );
        } catch {
          // Ignore if layer ordering changed
        }
      }

      // 1a-0. LiDAR Scan Crisp Cyan Street Centerlines (visible exclusively in `'lidar'` mode)
      if (!map.getLayer('chronomap-lidar-road-centerlines')) {
        map.addLayer({
          id: 'chronomap-lidar-road-centerlines',
          type: 'line',
          source: vectorSourceId,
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
          source: vectorSourceId,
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
          source: vectorSourceId,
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
          source: vectorSourceId,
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
          source: vectorSourceId,
          'source-layer': 'building',
          minzoom: 13.5,
          layout: {
            visibility:
              !curSettings.enable3D && gfx.cartographic2D ? 'visible' : 'none',
          },
          paint: {
            'fill-color': initialPalette.footprintFillColor,
            'fill-opacity': isSatMap ? 0.42 : 0.72,
          },
        });
      }

      if (!map.getLayer('chronomap-2d-building-outlines')) {
        map.addLayer({
          id: 'chronomap-2d-building-outlines',
          type: 'line',
          source: vectorSourceId,
          'source-layer': 'building',
          minzoom: 14,
          layout: {
            visibility:
              !curSettings.enable3D && gfx.cartographic2D ? 'visible' : 'none',
          },
          paint: {
            'line-color': initialPalette.footprintOutlineColor,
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
          source: vectorSourceId,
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
          source: vectorSourceId,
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

      // 1d-0. Crisp Sharp-Corner 2D Architectural Footprints Layer (`chronomap-building-footprints`, minzoom 12.2)
      // Directly beneath `chronomap-3d-buildings` so zoomed-out cities always read as crisp architectural plans
      const buildingCutoffZoom = curSettings.building3dMinZoom ?? DEFAULT_BUILDING_3D_MIN_ZOOM;
      if (!map.getLayer('chronomap-building-footprints')) {
        map.addLayer({
          id: 'chronomap-building-footprints',
          type: 'fill',
          source: vectorSourceId,
          'source-layer': 'building',
          minzoom: BUILDING_FOOTPRINTS_MINZOOM,
          layout: {
            visibility: isSatMap ? 'none' : 'visible',
          },
          paint: {
            'fill-color': initialPalette.footprintFillColor,
            'fill-outline-color': initialPalette.footprintOutlineColor,
            'fill-opacity': [
              'interpolate',
              ['linear'],
              ['zoom'],
              BUILDING_FOOTPRINTS_MINZOOM,
              0,
              13.0,
              0.88,
            ],
          },
        });
      }

      // 1d. Solid Architectural 3D Building Shadows, 100% Solid Sharp-Corner Height-Growth 3D Buildings & Winter Snow Roofs (v4.1.0)
      if (!map.getLayer('chronomap-3d-building-shadows')) {
        map.addLayer({
          id: 'chronomap-3d-building-shadows',
          type: 'fill',
          source: vectorSourceId,
          'source-layer': 'building',
          minzoom: BUILDING_3D_SOURCE_MINZOOM,
          layout: {
            visibility:
              effectiveEnable3D && (gfx.buildingShadows || effectiveStyle === 'clay')
                ? 'visible'
                : 'none',
          },
          paint: {
            'fill-color': initialPalette.shadowColor,
            'fill-opacity': initialPalette.shadowOpacity,
            'fill-translate': effectiveStyle === 'clay' ? [4.5, 5.5] : [3.5, 4.5],
          },
        });
      }

      if (!map.getLayer('chronomap-3d-buildings')) {
        map.addLayer({
          id: 'chronomap-3d-buildings',
          type: 'fill-extrusion',
          source: vectorSourceId,
          'source-layer': 'building',
          minzoom: BUILDING_3D_SOURCE_MINZOOM,
          layout: {
            visibility: effectiveEnable3D ? 'visible' : 'none',
          },
          paint: {
            'fill-extrusion-color': buildHeightGradedBuildingColorExpression(
              initialPalette.buildingColors
            ),
            'fill-extrusion-vertical-gradient': true,
            'fill-extrusion-height': buildSolid3DBuildingHeightExpression(buildingCutoffZoom),
            'fill-extrusion-base': buildSolid3DBuildingBaseExpression(buildingCutoffZoom),
            'fill-extrusion-opacity': BUILDING_3D_SOLID_OPACITY,
          },
        });
      }

      // 1e. Winter-Only 3D Snow-Capped Roofs (sharp corners, synchronized with solid 3D building height growth)
      if (!map.getLayer('chronomap-3d-snow-roofs')) {
        map.addLayer({
          id: 'chronomap-3d-snow-roofs',
          type: 'fill-extrusion',
          source: vectorSourceId,
          'source-layer': 'building',
          minzoom: BUILDING_3D_SOURCE_MINZOOM,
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
            'fill-extrusion-base': buildSolid3DBuildingHeightExpression(buildingCutoffZoom),
            'fill-extrusion-height': buildSolid3DSnowRoofHeightExpression(buildingCutoffZoom),
            'fill-extrusion-opacity': 0.96,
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

      // 2b. City Veins Static Arterial GeoJSON Layers (v4.2.0 — zero FBOs, dormant when OFF)
      const veinsActiveNow = cityVeinsActiveRef.current;
      const veinsVis = veinsActiveNow ? 'visible' : 'none';
      const veinsIsLight = isCityVeinsLightStyle(effectiveStyle, initialPalette.darkness);
      const veinsLineColor = buildCityVeinsLineColorExpression(veinsIsLight);
      const veinsNetNow = cityVeinsNetworkRef.current;
      const beforeBuildingsId = map.getLayer('chronomap-3d-buildings')
        ? 'chronomap-3d-buildings'
        : undefined;

      if (!map.getSource(CITY_VEINS_EDGES_SOURCE_ID)) {
        map.addSource(CITY_VEINS_EDGES_SOURCE_ID, {
          type: 'geojson',
          data: veinsNetNow?.edgesGeoJson ?? EMPTY_FC,
        });
      }

      if (!map.getLayer(CITY_VEINS_GLOW_LAYER_ID)) {
        map.addLayer(
          {
            id: CITY_VEINS_GLOW_LAYER_ID,
            type: 'line',
            source: CITY_VEINS_EDGES_SOURCE_ID,
            layout: {
              visibility: veinsVis,
              'line-cap': 'round',
              'line-join': 'round',
            },
            paint: {
              'line-color': veinsLineColor,
              'line-blur': 4,
              'line-width': [
                'interpolate',
                ['linear'],
                ['get', 'weight'],
                0.08,
                2.5,
                1.0,
                8.0,
              ],
              'line-opacity': veinsIsLight ? 0.18 : 0.24,
            },
          },
          beforeBuildingsId
        );
      }

      if (!map.getLayer(CITY_VEINS_CORE_LAYER_ID)) {
        map.addLayer(
          {
            id: CITY_VEINS_CORE_LAYER_ID,
            type: 'line',
            source: CITY_VEINS_EDGES_SOURCE_ID,
            layout: {
              visibility: veinsVis,
              'line-cap': 'round',
              'line-join': 'round',
            },
            paint: {
              'line-color': veinsLineColor,
              'line-width': [
                'interpolate',
                ['linear'],
                ['get', 'weight'],
                0.08,
                1.0,
                1.0,
                3.6,
              ],
              'line-opacity': [
                'interpolate',
                ['linear'],
                ['get', 'weight'],
                0.08,
                0.35,
                1.0,
                0.92,
              ],
            },
          },
          beforeBuildingsId
        );
      }

      if (!map.getSource(CITY_VEINS_HUBS_SOURCE_ID)) {
        map.addSource(CITY_VEINS_HUBS_SOURCE_ID, {
          type: 'geojson',
          data: veinsNetNow?.hubsGeoJson ?? EMPTY_FC,
        });
      }

      if (!map.getLayer(CITY_VEINS_HUB_RINGS_LAYER_ID)) {
        map.addLayer({
          id: CITY_VEINS_HUB_RINGS_LAYER_ID,
          type: 'circle',
          source: CITY_VEINS_HUBS_SOURCE_ID,
          layout: {
            visibility: veinsVis,
          },
          paint: {
            'circle-radius': [
              'interpolate',
              ['linear'],
              ['get', 'weight'],
              0.25,
              5.5,
              1.0,
              11.0,
            ],
            'circle-color': veinsIsLight
              ? 'rgba(194, 65, 12, 0.14)'
              : 'rgba(253, 239, 212, 0.14)',
            'circle-stroke-color': veinsIsLight ? '#C2410C' : '#FDEFD4',
            'circle-stroke-width': 1.8,
            'circle-stroke-opacity': 0.88,
            'circle-pitch-alignment': 'map',
          },
        });
      }

      if (!map.getLayer(CITY_VEINS_PULSE_LAYER_ID)) {
        try {
          map.addLayer(cityVeinsPulseLayerRef.current);
        } catch {
          // Ignore headless WebGL context errors
        }
      }
      cityVeinsPulseLayerRef.current.setIsLightStyle(veinsIsLight);
      lastUploadedVeinsKeyRef.current = veinsNetNow?.cacheKey ?? null;

      // 2b-2. Multi-Day Time Swarm Static Routes & 2-Draw-Call WebGL2 Layer (v4.5.0 — zero FBOs)
      const swarmActiveNow = swarmActiveRef.current;
      const swarmVis = swarmActiveNow ? 'visible' : 'none';
      const stagedSwarmNow = stagedSwarmRef.current;

      if (!map.getSource(SWARM_ROUTES_SOURCE_ID)) {
        map.addSource(SWARM_ROUTES_SOURCE_ID, {
          type: 'geojson',
          data: stagedSwarmNow?.staticRoutesGeoJSON ?? EMPTY_FC,
        });
      }
      if (!map.getLayer(SWARM_ROUTES_LAYER_ID)) {
        map.addLayer(
          {
            id: SWARM_ROUTES_LAYER_ID,
            type: 'line',
            source: SWARM_ROUTES_SOURCE_ID,
            layout: {
              visibility: swarmVis,
              'line-cap': 'round',
              'line-join': 'round',
            },
            paint: {
              'line-color': ['coalesce', ['get', 'swarmColor'], '#38BDF8'],
              'line-width': 2.2,
              'line-opacity': 0.24,
            },
          },
          beforeBuildingsId
        );
      }
      if (!map.getLayer(SWARM_CRAFTS_LAYER_ID)) {
        try {
          map.addLayer(swarmLayerRef.current);
        } catch {
          // Ignore headless WebGL context errors
        }
      }
      lastUploadedSwarmKeyRef.current = stagedSwarmNow?.cacheKey ?? null;

      // 2b-3. Live Split-Screen Wipe Static Left Comparison Layer (v4.5.0 — zero FBOs)
      const splitActiveNow = splitActiveRef.current;
      const splitVis = splitActiveNow ? 'visible' : 'none';
      const splitModeNow = splitCompareModeRef.current;
      const splitIsLight = isCityVeinsLightStyle(effectiveStyle, initialPalette.darkness);

      if (!map.getSource(SPLIT_LEFT_ROUTE_SOURCE_ID)) {
        map.addSource(SPLIT_LEFT_ROUTE_SOURCE_ID, {
          type: 'geojson',
          data: splitLeftGeoJsonRef.current ?? EMPTY_FC,
        });
      }
      if (!map.getLayer(SPLIT_LEFT_ROUTE_LAYER_ID)) {
        map.addLayer({
          id: SPLIT_LEFT_ROUTE_LAYER_ID,
          type: 'line',
          source: SPLIT_LEFT_ROUTE_SOURCE_ID,
          layout: {
            visibility: splitVis,
            'line-cap': 'round',
            'line-join': 'round',
          },
          paint: {
            'line-color':
              splitModeNow === 'eras'
                ? buildCityVeinsLineColorExpression(splitIsLight)
                : ['coalesce', ['get', 'routeColor'], '#38BDF8'],
            'line-width':
              splitModeNow === 'eras'
                ? [
                    'interpolate',
                    ['linear'],
                    ['coalesce', ['get', 'weight'], 0.4],
                    0.08,
                    1.4,
                    1.0,
                    4.2,
                  ]
                : 4.2,
            'line-opacity':
              splitModeNow === 'eras'
                ? [
                    'interpolate',
                    ['linear'],
                    ['coalesce', ['get', 'weight'], 0.4],
                    0.08,
                    0.42,
                    1.0,
                    0.94,
                  ]
                : 0.94,
          },
        });
      }

      // 2c. Antimeridian-Proof Real-Time Solar Terminator (v4.3.0 — zero FBOs, GPU zoom-faded 5.2->7.2)
      const terminatorDate =
        globeSolarUtcHourRef.current !== null
          ? buildSolarDateForUtcHour(Date.now(), globeSolarUtcHourRef.current)
          : new Date();
      const initialTerminator = buildSolarTerminatorGeoJson(terminatorDate);
      lastTerminatorSubsolarRef.current = initialTerminator.subsolar;
      const showTerminator = useGlobeProj && effectiveStyle !== 'clay';
      const terminatorVis = showTerminator ? 'visible' : 'none';

      if (!map.getSource(TERMINATOR_SOURCE_ID)) {
        map.addSource(TERMINATOR_SOURCE_ID, {
          type: 'geojson',
          data: initialTerminator.geojson,
        });
      }

      if (!map.getLayer(TERMINATOR_CIVIL_VEIL_LAYER_ID)) {
        map.addLayer({
          id: TERMINATOR_CIVIL_VEIL_LAYER_ID,
          type: 'fill',
          source: TERMINATOR_SOURCE_ID,
          filter: ['==', ['get', 'kind'], 'civil-veil'],
          layout: { visibility: terminatorVis },
          paint: {
            'fill-color': '#081024',
            'fill-opacity': buildTerminatorZoomOpacityExpression(0.16),
          },
        });
      }

      if (!map.getLayer(TERMINATOR_NAUTICAL_VEIL_LAYER_ID)) {
        map.addLayer({
          id: TERMINATOR_NAUTICAL_VEIL_LAYER_ID,
          type: 'fill',
          source: TERMINATOR_SOURCE_ID,
          filter: ['==', ['get', 'kind'], 'nautical-veil'],
          layout: { visibility: terminatorVis },
          paint: {
            'fill-color': '#050A18',
            'fill-opacity': buildTerminatorZoomOpacityExpression(0.24),
          },
        });
      }

      if (!map.getLayer(TERMINATOR_NIGHT_CORE_LAYER_ID)) {
        map.addLayer({
          id: TERMINATOR_NIGHT_CORE_LAYER_ID,
          type: 'fill',
          source: TERMINATOR_SOURCE_ID,
          filter: ['==', ['get', 'kind'], 'night-core'],
          layout: { visibility: terminatorVis },
          paint: {
            'fill-color': '#02050C',
            'fill-opacity': buildTerminatorZoomOpacityExpression(0.34),
          },
        });
      }

      if (!map.getLayer(TERMINATOR_RIM_LAYER_ID)) {
        map.addLayer({
          id: TERMINATOR_RIM_LAYER_ID,
          type: 'line',
          source: TERMINATOR_SOURCE_ID,
          filter: ['==', ['get', 'kind'], 'terminator-rim'],
          layout: {
            visibility: terminatorVis,
            'line-cap': 'round',
            'line-join': 'round',
          },
          paint: {
            'line-color': '#F4A261',
            'line-width': 3,
            'line-blur': 4,
            'line-opacity': buildTerminatorZoomOpacityExpression(0.34),
          },
        });
      }

      // 2d. Offline Life Constellation & Geodesic Arc Atlas (v4.3.0 — zero FBOs, zero DOM nodes)
      const atlasNow = globeAtlasRef.current;
      const showConstellation =
        globeModeActiveRef.current || (useGlobeProj && !cityVeinsActiveRef.current);
      const constellationVis = showConstellation ? 'visible' : 'none';

      if (!map.getSource(GLOBE_ARCS_SOURCE_ID)) {
        map.addSource(GLOBE_ARCS_SOURCE_ID, {
          type: 'geojson',
          data: atlasNow?.arcsGeoJson ?? EMPTY_FC,
        });
      }
      if (!map.getSource(GLOBE_PINS_SOURCE_ID)) {
        map.addSource(GLOBE_PINS_SOURCE_ID, {
          type: 'geojson',
          data: atlasNow?.pinsGeoJson ?? EMPTY_FC,
        });
      }
      lastUploadedGlobeAtlasKeyRef.current = atlasNow?.datasetKey ?? null;

      if (!map.getLayer(GLOBE_ARCS_GLOW_LAYER_ID)) {
        map.addLayer({
          id: GLOBE_ARCS_GLOW_LAYER_ID,
          type: 'line',
          source: GLOBE_ARCS_SOURCE_ID,
          layout: {
            visibility: constellationVis,
            'line-cap': 'round',
            'line-join': 'round',
          },
          paint: {
            'line-color': [
              'case',
              ['==', ['get', 'isFlight'], true],
              '#F4A261',
              '#38BDF8',
            ],
            'line-width': [
              'interpolate',
              ['linear'],
              ['get', 'weight'],
              0.2,
              4.2,
              1.0,
              7.5,
            ],
            'line-blur': 5,
            'line-opacity': [
              'interpolate',
              ['linear'],
              ['zoom'],
              0,
              0.28,
              5.6,
              0.24,
              6.8,
              0,
            ],
          },
        });
      }

      if (!map.getLayer(GLOBE_ARCS_CORE_LAYER_ID)) {
        map.addLayer({
          id: GLOBE_ARCS_CORE_LAYER_ID,
          type: 'line',
          source: GLOBE_ARCS_SOURCE_ID,
          layout: {
            visibility: constellationVis,
            'line-cap': 'round',
            'line-join': 'round',
          },
          paint: {
            'line-color': [
              'case',
              ['==', ['get', 'isFlight'], true],
              '#F5C97B',
              '#7DD3FC',
            ],
            'line-width': [
              'interpolate',
              ['linear'],
              ['get', 'weight'],
              0.2,
              1.3,
              1.0,
              2.6,
            ],
            'line-opacity': [
              'interpolate',
              ['linear'],
              ['zoom'],
              0,
              0.88,
              5.6,
              0.80,
              6.8,
              0,
            ],
          },
        });
      }

      if (!map.getLayer(GLOBE_PINS_HALO_LAYER_ID)) {
        map.addLayer({
          id: GLOBE_PINS_HALO_LAYER_ID,
          type: 'circle',
          source: GLOBE_PINS_SOURCE_ID,
          layout: { visibility: constellationVis },
          paint: {
            'circle-radius': [
              'interpolate',
              ['linear'],
              ['get', 'weight'],
              0.2,
              9.5,
              1.0,
              20.0,
            ],
            'circle-color': [
              'interpolate',
              ['linear'],
              ['get', 'weight'],
              0.2,
              '#7DD3FC',
              0.7,
              '#FDE68A',
              1.0,
              '#F4A261',
            ],
            'circle-blur': 0.85,
            'circle-opacity': [
              'interpolate',
              ['linear'],
              ['zoom'],
              0,
              0.52,
              5.8,
              0.45,
              6.8,
              0,
            ],
          },
        });
      }

      if (!map.getLayer(GLOBE_PINS_CORE_LAYER_ID)) {
        map.addLayer({
          id: GLOBE_PINS_CORE_LAYER_ID,
          type: 'circle',
          source: GLOBE_PINS_SOURCE_ID,
          layout: { visibility: constellationVis },
          paint: {
            'circle-radius': [
              'interpolate',
              ['linear'],
              ['get', 'weight'],
              0.2,
              3.2,
              1.0,
              6.2,
            ],
            'circle-color': [
              'interpolate',
              ['linear'],
              ['get', 'weight'],
              0.2,
              '#F4F5F7',
              0.8,
              '#FFFBEB',
              1.0,
              '#FDE68A',
            ],
            'circle-stroke-color': '#090A0C',
            'circle-stroke-width': 1.2,
            'circle-opacity': [
              'interpolate',
              ['linear'],
              ['zoom'],
              0,
              0.96,
              5.8,
              0.90,
              6.8,
              0,
            ],
            'circle-stroke-opacity': [
              'interpolate',
              ['linear'],
              ['zoom'],
              0,
              0.85,
              5.8,
              0.75,
              6.8,
              0,
            ],
          },
        });
      }

      if (Boolean(map.getStyle()?.glyphs) && !map.getLayer(GLOBE_PIN_LABELS_LAYER_ID)) {
        map.addLayer({
          id: GLOBE_PIN_LABELS_LAYER_ID,
          type: 'symbol',
          source: GLOBE_PINS_SOURCE_ID,
          filter: ['==', ['get', 'isTopHub'], true],
          layout: {
            visibility: constellationVis,
            'text-field': ['get', 'name'],
            'text-size': [
              'interpolate',
              ['linear'],
              ['zoom'],
              1.5,
              10.5,
              4.5,
              12.5,
            ],
            'text-offset': [0, 1.25],
            'text-anchor': 'top',
            'text-allow-overlap': false,
            'text-padding': 4,
            'symbol-sort-key': ['*', -1, ['get', 'dayCount']],
          },
          paint: {
            'text-color': '#F4F5F7',
            'text-halo-color': '#090A0C',
            'text-halo-width': 1.5,
            'text-opacity': [
              'interpolate',
              ['linear'],
              ['zoom'],
              0,
              0.92,
              5.6,
              0.86,
              6.8,
              0,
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
            'line-opacity': snap?.isPlaying ? 0.06 : 0.14,
          },
        });
      }

      // 4. Consolidated 2-Layer GPU `line-gradient` Comet-Tail Energy Ribbon (Glow + Core)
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

      if (!map.getLayer('chronomap-route-casing')) {
        map.addLayer({
          id: 'chronomap-route-casing',
          type: 'line',
          source: 'active-route',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: {
            'line-gradient': buildCasingGradientExpression(
              initialProgress
            ) as maplibregl.ExpressionSpecification,
            'line-width': buildZoomScaledCasingWidthExpression(curSettings.routeWidth),
            'line-blur': 2.5,
            'line-opacity': 0.52,
          },
        });
      }

      if (!map.getLayer('chronomap-route-glow')) {
        map.addLayer({
          id: 'chronomap-route-glow',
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
            'line-width': curSettings.routeWidth * 2.9,
            'line-blur': glowScale > 0 ? 9 : 0,
            'line-opacity':
              glowScale > 0
                ? Math.min(0.92, Number((0.44 * glowScale * initialPalette.routeGlowBoost).toFixed(2)))
                : 0,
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
              layer: 'mid',
              themeColor: initialThemeColor,
              upcomingColor: snap?.isPlaying
                ? 'rgba(255, 255, 255, 0.04)'
                : 'rgba(255, 255, 255, 0.12)',
            }) as maplibregl.ExpressionSpecification,
            'line-width': buildZoomScaledCoreWidthExpression(
              curSettings.routeWidth,
              effectiveStyle === 'clay'
            ),
            'line-opacity': 0.98,
          },
        });
      }

      // 5. Glowing Subterranean Subway Station Portal Rings (`chronomap-subway-portals` — Pro / 7-Day Trial)
      if (!map.getSource('chronomap-subway-portals')) {
        map.addSource('chronomap-subway-portals', {
          type: 'geojson',
          data: isProRef.current ? buildSubwayPortalsGeoJson(tripRef.current) : EMPTY_FC,
        });
      }

      if (!map.getLayer('chronomap-subway-portals')) {
        map.addLayer({
          id: 'chronomap-subway-portals',
          type: 'circle',
          source: 'chronomap-subway-portals',
          paint: {
            'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 6, 14, 12, 17, 18],
            'circle-color': 'rgba(34, 211, 238, 0.22)',
            'circle-stroke-color': '#a78bfa',
            'circle-stroke-width': 2.5,
            'circle-blur': 0.28,
            'circle-pitch-alignment': 'map',
          },
        });
      }

      if (!map.getLayer('chronomap-subway-portals-core')) {
        map.addLayer({
          id: 'chronomap-subway-portals-core',
          type: 'circle',
          source: 'chronomap-subway-portals',
          paint: {
            'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 3, 14, 5.5, 17, 8],
            'circle-color': '#090d1a',
            'circle-stroke-color': '#22d3ee',
            'circle-stroke-width': 1.8,
            'circle-pitch-alignment': 'map',
          },
        });
      }

      // 5b. Pure WebGL2 Depth-Tested 3D Craft Renderer (`chronomap-3d-crafts`, Player + Chrono-Ghost)
      // Mounted AFTER `chronomap-3d-buildings` + route layers and BEFORE symbol layers so crafts
      // share MapLibre's hardware depth buffer with 3D buildings and sit cleanly beneath rooftop labels.
      if (!map.getLayer(CRAFT_3D_LAYER_ID)) {
        try {
          const beforeSymbolId = map.getLayer(STOP_LABELS_LAYER_ID)
            ? STOP_LABELS_LAYER_ID
            : undefined;
          map.addLayer(craft3dLayerRef.current, beforeSymbolId);
        } catch {
          // Ignore headless WebGL context errors
        }
      }

      // 5c. Native GPU 3D Rooftop-Anchored Stop Labels (`chronomap-stop-3d-labels` + `chronomap-stop-anchors`)
      // Registers MapLibre v6 `setMissingStyleImageResolver` and uploads static GeoJSON once per day.
      const stopManager = stopLabelsManagerRef.current;
      stopManager.attachResolver(map);
      stopManager.syncTripStops(map, tripRef.current, {
        nicknames: nicknamesRef.current,
        placeCategories: placeCategoriesRef.current,
        geocodeCache: geocodeCacheRef.current,
        enable3D: effectiveEnable3D,
        showLabels:
          isProRef.current &&
          curSettings.graphics.stopDioramas3D &&
          !cinemaModeRef.current &&
          Boolean(tripRef.current),
        showAnchors: Boolean(tripRef.current),
      });

      // 6. Conditional Custom 3D Parabolic Flight Arc WebGL Layer (ONLY on trips with FLYING segments)
      syncFlightArcLayer(map, tripRef.current, controller, flightArcLayerRef.current);
      if (map.getLayer(FLIGHT_ARC_LAYER_ID)) {
        flightArcLayerRef.current.setProgress(
          initialProgress,
          initialThemeColor,
          effectiveEnable3D || Boolean(snap?.isFlightArc)
        );
      }

      // 6b. Conditional Custom 3D Space-Time Cube WebGL Layer (ONLY when Space-Time Cube mode is ON)
      const cubeEnabled = isProRef.current && curSettings.graphics.spaceTimeCube;
      syncSpaceTimeCubeLayer(
        map,
        tripRef.current,
        controller,
        spaceTimeCubeLayerRef.current,
        cubeEnabled
      );
      if (cubeEnabled && snap && map.getLayer(SPACE_TIME_CUBE_LAYER_ID)) {
        spaceTimeCubeLayerRef.current.setLiveState(
          snap.progress,
          snap.lng,
          snap.lat,
          snap.mode,
          true
        );
      }

      // Rewrite every vector & raster source's tiles to `chronomap://https://` (excluding glyphs & sprite)
      rewriteStyleSourcesToChronomapProtocol(map);
      enforceOpenFreeMapVectorMaxZoom(map, OPENFREEMAP_VECTOR_MAXZOOM);
      const templates = extractLiveStyleTileTemplates(map);
      if (templates.length > 0) {
        liveTileTemplatesRef.current = templates;
      }

      // Configure smooth 450ms GPU paint transitions & apply initial quantized Solar/Mode Palette
      configureSmoothAtmosphereTransitions(map, unifiedLayers);
      lastPaletteGlowBoostRef.current = initialPalette.routeGlowBoost;
      lastSolarDarknessRef.current = initialPalette.darkness;
      applySolarAtmospherePaletteToMap(map, initialPalette, unifiedLayers, {
        waterReflections: gfx.waterReflections,
        enable3D: effectiveEnable3D,
        applyPoiVisibility: true,
        globeProjection: useGlobeProj,
      });
      craft3dLayerRef.current.setSunLighting({
        azimuthDeg: initialPalette.azimuthDeg,
        elevationDeg: initialPalette.elevationDeg,
        lightColorHex: initialPalette.light.color,
        lightIntensity: initialPalette.light.intensity,
        darkness: initialPalette.darkness,
      });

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
      lastSubwayPortalsKeyRef.current = '';
      lastTrailGradientKeyRef.current = '';
      solarSchedulerRef.current = createSolarSchedulerState();
      solarSchedulerRef.current.lastStyle = effectiveStyle;
      solarSchedulerRef.current.lastBucketKey = initialPalette.bucketKey;
      solarSchedulerRef.current.lastElevDeg = initialSolar.elevationDeg;
      solarSchedulerRef.current.lastAzDeg = initialSolar.azimuthDeg;
      solarSchedulerRef.current.lastPushMs = performance.now();

      if (!tripRef.current) {
        craftPoseScratchRef.current.visible = false;
        craftPoseScratchRef.current.ghostVisible = false;
        craft3dLayerRef.current.updatePose(craftPoseScratchRef.current, false);
      }

      lastTrailProgressRef.current = -1;
      lastTrailPaintTimeMsRef.current = 0;
      lastTrailMetaRef.current = '';
      lastTrailGradientKeyRef.current = '';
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
        cam.smoothedGroundSpeedMps = 0;
        cam.lastSpeedSampleMs = 0;
        const stabilized = resolveStabilizedCameraTargetsInPlace(
          cam,
          {
            speedKmh: snap.speedKmh,
            mode: snap.mode,
            enable3D: settingsRef.current.enable3D,
            isDrone,
            speedPreset: snap.speedPreset,
            effectiveMultiplier: snap.effectiveMultiplier,
            activeSegmentKind: snap.activeSegment?.kind ?? null,
            activeSegmentDistanceM: snap.activeSegment?.distanceM ?? 0,
            building3dMinZoom: settingsRef.current.building3dMinZoom,
          },
          nowPerf,
          stabilizedTargetRef.current
        );
        const targetZoom = stabilized.zoom;
        const targetPitch = stabilized.pitch;
        cam.lng = { value: snap.lng, velocity: 0 };
        cam.lat = { value: snap.lat, velocity: 0 };
        cam.zoom = { value: targetZoom, velocity: 0 };
        cam.bearing = { value: snap.cameraBearing, velocity: 0 };
        cam.pitch = { value: targetPitch, velocity: 0 };
        cam.angularVelocityDegPerSec = 0;
        cam.pitchReliefBlend = 0;
        cam.lastTimestampMs = nowPerf;
        cam.initialized = true;

        const vh = map.getCanvas().clientHeight || window.innerHeight || 720;
        const pad = forwardPaddingRef.current;
        pad.top = Math.round(vh * FORWARD_PADDING_TOP_RATIO);
        pad.bottom = FORWARD_PADDING_BOTTOM_PX;
        pad.left = 0;
        pad.right = 0;

        if (animate) {
          cam.transitionUntilMs = performance.now() + 470;
          map.easeTo({
            center: [snap.lng, snap.lat],
            zoom: targetZoom,
            pitch: targetPitch,
            bearing: snap.cameraBearing,
            padding: pad,
            duration: 450,
          });
        } else {
          cam.transitionUntilMs = 0;
          map.jumpTo({
            center: [snap.lng, snap.lat],
            zoom: targetZoom,
            pitch: targetPitch,
            bearing: snap.cameraBearing,
            padding: pad,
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
      const stagingAbortCtrl = new AbortController();
      let dismissTimerId: number | null = null;
      let flyInDoneTimerId: number | null = null;
      let pulseRafId: number | null = null;

      const restoreGhostRoutePaint = () => {
        const cur = settingsRef.current;
        if (!map.getLayer('ghost-route-line')) return;
        const isCurrentlyPlaying = controller.getSnapshot()?.isPlaying ?? false;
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
            isCurrentlyPlaying ? 0.06 : 0.14
          );
        } catch {
          // Ignore if style swapped mid-pulse
        }
      };

      stagingCleanupRef.current = () => {
        cancelled = true;
        stagingAbortCtrl.abort();
        isStagingRef.current = false;
        entrySweepCancelRef.current = null;
        entrySweepProgressRef.current = null;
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
            percent: 12,
            label: stageLabel,
          });

          // Stage 1: Upload full pre-baked spline GeoJSON ONCE to ghost & active-route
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
            percent: 20,
            label: 'Caching corridor map tiles...',
          });

          // Stage 2a: 16-Worker L1 RAM + L2 CacheStorage Chronological Pre-Loader (v3.6.0)
          // Waits for resolved style TileJSON templates first so zero preload requests miss cache keys.
          const liveTemplates = await waitForResolvedStyleTileTemplates(
            map,
            1800,
            stagingAbortCtrl.signal
          );
          if (liveTemplates.length > 0) {
            liveTileTemplatesRef.current = liveTemplates;
          }
          enforceOpenFreeMapVectorMaxZoom(map, OPENFREEMAP_VECTOR_MAXZOOM);
          if (cancelled || seq !== stagingSeqRef.current) return;

          await precacheCorridorTiles(
            targetTrip.waypoints,
            settingsRef.current.mapStyle,
            (prog) => {
              if (cancelled || seq !== stagingSeqRef.current) return;
              const pct = Math.min(68, 20 + Math.round(prog.percent * 0.48));
              onStagingChangeRef.current?.({
                active: true,
                percent: pct,
                label:
                  prog.total > 0
                    ? `Caching corridor tiles (${prog.completed}/${prog.total})...`
                    : 'Caching corridor tiles...',
              });
            },
            {
              bounds: targetTrip.bounds,
              visits: targetTrip.visits,
              map,
              styleSources: map.getStyle()?.sources as
                | Record<string, unknown>
                | undefined,
              liveTemplates,
              keyframeViewpoints: extractKeyframeViewpoints(directorKeyframesRef.current),
              signal: stagingAbortCtrl.signal,
            }
          );

          if (cancelled || seq !== stagingSeqRef.current) return;

          // Stage 2b: Silent GPU SourceCache Pre-Baking Pass (v3.5.0)
          // 1) Decode full day z=12/13 parent pyramid directly into WebGL SourceCache (<= 450ms)
          // 2) Pre-compile End Destination 3D building VBOs (z=14.6, pitch=0, <= 350ms)
          // 3) Settle onto Start Position 3D building VBOs (z=15.0, pitch=50°, <= 350ms)
          onStagingChangeRef.current?.({
            active: true,
            percent: 76,
            label: 'Pre-baking base pyramid on GPU...',
          });

          map.fitBounds(targetTrip.bounds, {
            duration: 0,
            maxZoom: 12.8,
            padding: {
              top: 64,
              bottom: 112,
              left: sidebarOpenRef.current ? 350 : 40,
              right: 40,
            },
            pitch: 0,
            bearing: 0,
          });
          await waitForSourceReadyOrTimeout(map, GPU_PREBAKE_BBOX_WAIT_MS);
          if (cancelled || seq !== stagingSeqRef.current) return;

          const wps = targetTrip.waypoints;
          const startWp = wps[0];
          const endWp = wps[wps.length - 1];

          if (endWp) {
            onStagingChangeRef.current?.({
              active: true,
              percent: 86,
              label: 'Pre-baking destination geometry...',
            });
            map.jumpTo({
              center: [endWp.lng, endWp.lat],
              zoom: 14.6,
              pitch: 0,
              bearing: 0,
            });
            await waitForSourceReadyOrTimeout(map, GPU_PREBAKE_DEST_WAIT_MS);
            if (cancelled || seq !== stagingSeqRef.current) return;
          }

          if (startWp) {
            onStagingChangeRef.current?.({
              active: true,
              percent: 94,
              label: 'Compiling start position VBOs...',
            });
            const startSnap = controller.getSnapshot();
            map.jumpTo({
              center: [startWp.lng, startWp.lat],
              zoom: 15.0,
              pitch: settingsRef.current.enable3D ? 50 : 0,
              bearing: startSnap?.cameraBearing ?? startWp.bearing ?? 0,
            });
            await waitForSourceReadyOrTimeout(map, GPU_PREBAKE_START_WAIT_MS);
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

              // Stage 3: 0.85s "World Awakening" Entry Sweep (v3.6.0)
              // Eases pitch 32° -> 50° and zoom (startZoom - 0.55) -> cruiseZoom so 3D
              // architecture rises solidly out of footprints before playback starts.
              const snap = controller.getSnapshot();
              const curSettings = settingsRef.current;
              const accentColor = ACCENT_THEMES[curSettings.accentTheme].primary;
              const AWAKEN_MS = WORLD_AWAKENING_SWEEP_MS;

              if (snap && cameraModeRef.current !== 'OVERVIEW') {
                const isDrone = cameraModeRef.current === 'DRONE';
                const cam = springCamRef.current;
                const nowPerf = performance.now();
                cam.initialized = false;
                cam.altitudeBand = 'STREET_CRUISE';
                cam.bandLockedUntilMs = 0;
                cam.smoothedGroundSpeedMps = 0;
                cam.lastSpeedSampleMs = 0;
                const stabilized = resolveStabilizedCameraTargetsInPlace(
                  cam,
                  {
                    speedKmh: snap.speedKmh,
                    mode: snap.mode,
                    enable3D: curSettings.enable3D,
                    isDrone,
                    speedPreset: snap.speedPreset,
                    effectiveMultiplier: snap.effectiveMultiplier,
                    activeSegmentKind: snap.activeSegment?.kind ?? null,
                    activeSegmentDistanceM: snap.activeSegment?.distanceM ?? 0,
                    building3dMinZoom: curSettings.building3dMinZoom,
                  },
                  nowPerf,
                  stabilizedTargetRef.current
                );
                const cruiseZoom = stabilized.zoom;
                const targetPitch = curSettings.enable3D ? 50 : 0;
                const targetBearing = snap.cameraBearing;
                const buildingStartZoom =
                  curSettings.building3dMinZoom ?? DEFAULT_BUILDING_3D_MIN_ZOOM;

                // Start just below building growth startZoom at 32° pitch so city visibly awakens
                const introZoom = Math.max(12.2, Number((buildingStartZoom - 0.55).toFixed(2)));
                const introPitch = curSettings.enable3D ? 32 : 0;
                const introBearing = (targetBearing - 8 + 360) % 360;

                // Seed spring camera cleanly at landing state and hold during 850ms ease
                cam.lng = { value: snap.lng, velocity: 0 };
                cam.lat = { value: snap.lat, velocity: 0 };
                cam.zoom = { value: cruiseZoom, velocity: 0 };
                cam.bearing = { value: targetBearing, velocity: 0 };
                cam.pitch = { value: targetPitch, velocity: 0 };
                cam.lastTimestampMs = nowPerf;
                cam.initialized = true;
                cam.transitionUntilMs = nowPerf + AWAKEN_MS + 40;

                const vh = map.getCanvas().clientHeight || window.innerHeight || 720;
                const pad = forwardPaddingRef.current;
                pad.top = Math.round(vh * FORWARD_PADDING_TOP_RATIO);
                pad.bottom = FORWARD_PADDING_BOTTOM_PX;
                pad.left = 0;
                pad.right = 0;

                entrySweepProgressRef.current = snap.progress;
                entrySweepCancelRef.current = () => {
                  entrySweepCancelRef.current = null;
                  entrySweepProgressRef.current = null;
                  cam.transitionUntilMs = 0;
                  if (flyInDoneTimerId !== null) {
                    window.clearTimeout(flyInDoneTimerId);
                    flyInDoneTimerId = null;
                  }
                  if (pulseRafId !== null) {
                    cancelAnimationFrame(pulseRafId);
                    pulseRafId = null;
                  }
                  restoreGhostRoutePaint();
                  try {
                    map.stop();
                  } catch {
                    // Ignore
                  }
                };

                map.jumpTo({
                  center: [snap.lng, snap.lat],
                  zoom: introZoom,
                  pitch: introPitch,
                  bearing: introBearing,
                  padding: pad,
                });

                map.easeTo({
                  center: [snap.lng, snap.lat],
                  zoom: cruiseZoom,
                  pitch: targetPitch,
                  bearing: targetBearing,
                  padding: pad,
                  duration: AWAKEN_MS,
                  easing: (t) => 1 - Math.pow(1 - t, 3),
                });

                // Subtle pulse on ghost route ahead during the 0.85s World Awakening sweep
                const pulseStartMs = performance.now();
                const baseWidth = Math.max(2, curSettings.routeWidth * 0.75);
                const baseOpacity = 0.08;
                if (map.getLayer('ghost-route-line')) {
                  try {
                    map.setPaintProperty('ghost-route-line', 'line-color', accentColor);
                  } catch {
                    // Ignore transient style errors
                  }
                }
                const animatePulse = (nowTs: number) => {
                  if (cancelled || seq !== stagingSeqRef.current || !entrySweepCancelRef.current) {
                    restoreGhostRoutePaint();
                    return;
                  }
                  const p = clamp((nowTs - pulseStartMs) / AWAKEN_MS, 0, 1);
                  const wave = Math.sin(p * Math.PI);
                  if (map.getLayer('ghost-route-line')) {
                    try {
                      const pulseAlpha = Number((baseOpacity + wave * 0.52).toFixed(2));
                      map.setPaintProperty('ghost-route-line', 'line-opacity', pulseAlpha);
                      map.setPaintProperty(
                        'ghost-route-line',
                        'line-width',
                        Number((baseWidth * (1 + wave * 0.42)).toFixed(2))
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
                  entrySweepCancelRef.current = null;
                  entrySweepProgressRef.current = null;
                  if (cancelled || seq !== stagingSeqRef.current) return;
                  restoreGhostRoutePaint();
                  triggerSuccessPulse();
                  if (resumePlayback) {
                    controller.play();
                  }
                }, AWAKEN_MS + 25);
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

    const rawDpr = window.devicePixelRatio || 1;
    const enableAntialias = shouldEnableWebGLAntialias(rawDpr);
    const map = new maplibregl.Map({
      container,
      style: getMapStyleSource(settingsRef.current.mapStyle),
      center: [-122.42, 37.79],
      zoom: 2.3,
      pitch: settingsRef.current.enable3D ? 52 : 0,
      bearing: 0,
      maxPitch: 68,
      fadeDuration: 0,
      pixelRatio: resolveEffectivePixelRatio(
        rawDpr,
        settingsRef.current.graphics
      ),
      antialias: enableAntialias,
      canvasContextAttributes: {
        antialias: enableAntialias,
        preserveDrawingBuffer: true,
        powerPreference: 'high-performance',
      },
      cancelPendingTileRequestsWhileZooming: false,
      refreshExpiredTiles: false,
      renderWorldCopies: false,
      maxTileCacheSize: 6000,
      maxTileCacheZoomLevels: 15,
      transformRequest: (url: string, resourceType?: string) => {
        if (
          resourceType === 'Tile' &&
          !url.startsWith(CHRONOMAP_PROTOCOL_PREFIX) &&
          isCacheableTileUrl(url)
        ) {
          return { url: toChronomapProtocolUrl(url) };
        }
        return { url };
      },
      preserveDrawingBuffer: true,
      attributionControl: false,
    } as maplibregl.MapOptions);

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
      // Pause gentle Earth rotation immediately on any user touch/drag/scroll
      if (globeModeActiveRef.current && globeAutoSpinRef.current) {
        onPauseGlobeAutoSpinRef.current?.();
      }
      // Release Time Swarm craft focus back to free overview without fighting user drag
      if (swarmActiveRef.current && swarmFocusedDayIdRef.current !== null) {
        onClearSwarmFocusRef.current?.();
      }
      // Immediately yield the 0.85s World Awakening entry sweep if the user touches the map
      entrySweepCancelRef.current?.();
      if (directorEnabledRef.current) {
        onDirectorManualOverrideRef.current?.();
      }
      if (cameraModeRef.current === 'CHASE' || cameraModeRef.current === 'DRONE') {
        onCameraModeChangeRef.current('FREE');
      }
    };

    map.on('dragstart', unlockToFreeMode);
    map.on('wheel', unlockToFreeMode);
    map.on('zoomstart', unlockToFreeMode);
    map.on('rotatestart', unlockToFreeMode);
    map.on('pitchstart', unlockToFreeMode);

    // Lazy zoom-out Life Constellation loading & zero-waste terminator refresh
    const handleZoomEndGlobeSync = () => {
      if (!styleLoadedRef.current) return;
      const z = map.getZoom();
      const projOn =
        Boolean(settingsRef.current.globeProjection ?? true) ||
        globeModeActiveRef.current;

      if (projOn && z < 6.4 && !cityVeinsActiveRef.current) {
        if (!globeAtlasRef.current && !requestedZoomOutAtlasRef.current) {
          requestedZoomOutAtlasRef.current = true;
          onRequestGlobeAtlasRef.current?.();
        }
      }

      if (projOn && z < 7.8 && settingsRef.current.mapStyle !== 'clay') {
        const date =
          globeSolarUtcHourRef.current !== null
            ? buildSolarDateForUtcHour(Date.now(), globeSolarUtcHourRef.current)
            : new Date();
        const nextSub = computeSubsolarPoint(date);
        if (
          computeSubsolarAngularDeltaDeg(lastTerminatorSubsolarRef.current, nextSub) >=
          TERMINATOR_MIN_SUBSOLAR_DELTA_DEG
        ) {
          const built = buildSolarTerminatorGeoJson(date);
          lastTerminatorSubsolarRef.current = built.subsolar;
          const src = map.getSource(TERMINATOR_SOURCE_ID) as
            | maplibregl.GeoJSONSource
            | undefined;
          src?.setData(built.geojson);
        }
      }
    };
    map.on('zoomend', handleZoomEndGlobeSync);

    const setPointerCursor = () => {
      map.getCanvas().style.cursor = 'pointer';
    };
    const resetPointerCursor = () => {
      map.getCanvas().style.cursor = '';
    };

    // 1-Tap City Veins Recurring Hub Ring Inspection (`chronomap-veins-hub-rings`)
    const selectVeinsHubFeature = (feature: maplibregl.MapGeoJSONFeature | undefined): boolean => {
      if (!cityVeinsActiveRef.current || !feature) return false;
      const props = feature.properties as Record<string, unknown> | undefined;
      const id = parseFeaturePropertySafe<string>(props?.id);
      const name = parseFeaturePropertySafe<string>(props?.name);
      const visits = Number(props?.visits ?? 0);
      const peakHour = Number(props?.peakHour ?? 12);
      if (!id || !name) return false;
      stopClickTimestampRef.current = performance.now();
      setInspectedHub({
        id,
        name,
        visits: Number.isFinite(visits) ? visits : 0,
        peakHour: Number.isFinite(peakHour) ? peakHour : 12,
      });
      return true;
    };
    const handleVeinsHubClick = (e: maplibregl.MapLayerMouseEvent) => {
      selectVeinsHubFeature(e.features?.[0]);
    };
    map.on('click', CITY_VEINS_HUB_RINGS_LAYER_ID, handleVeinsHubClick);
    map.on('mouseenter', CITY_VEINS_HUB_RINGS_LAYER_ID, setPointerCursor);
    map.on('mouseleave', CITY_VEINS_HUB_RINGS_LAYER_ID, resetPointerCursor);

    // 1-Tap 3D Globe Life Constellation Star-Pin Selection
    const selectGlobePinFeature = (feature: maplibregl.MapGeoJSONFeature | undefined): boolean => {
      if (!feature) return false;
      const atlas = globeAtlasRef.current;
      if (!atlas) return false;
      const props = feature.properties as Record<string, unknown> | undefined;
      const pinId = parseFeaturePropertySafe<string>(props?.id);
      if (!pinId) return false;
      const matched = atlas.pins.find((p) => p.id === pinId);
      if (!matched) return false;
      stopClickTimestampRef.current = performance.now();
      onPauseGlobeAutoSpinRef.current?.();
      onSelectGlobePinRef.current?.(matched);
      map.easeTo({
        center: [matched.lng, matched.lat],
        zoom: Math.max(map.getZoom(), 4.4),
        duration: 550,
      });
      return true;
    };
    const handleGlobePinClick = (e: maplibregl.MapLayerMouseEvent) => {
      selectGlobePinFeature(e.features?.[0]);
    };
    map.on('click', GLOBE_PINS_CORE_LAYER_ID, handleGlobePinClick);
    map.on('click', GLOBE_PINS_HALO_LAYER_ID, handleGlobePinClick);
    map.on('click', GLOBE_PIN_LABELS_LAYER_ID, handleGlobePinClick);
    map.on('mouseenter', GLOBE_PINS_CORE_LAYER_ID, setPointerCursor);
    map.on('mouseleave', GLOBE_PINS_CORE_LAYER_ID, resetPointerCursor);
    map.on('mouseenter', GLOBE_PINS_HALO_LAYER_ID, setPointerCursor);
    map.on('mouseleave', GLOBE_PINS_HALO_LAYER_ID, resetPointerCursor);
    map.on('mouseenter', GLOBE_PIN_LABELS_LAYER_ID, setPointerCursor);
    map.on('mouseleave', GLOBE_PIN_LABELS_LAYER_ID, resetPointerCursor);

    // Generous mobile finger-tolerance fallback (±16px City Veins hubs, ±18px Globe pins)
    const handleSpatialTouchToleranceClick = (e: maplibregl.MapMouseEvent) => {
      if (performance.now() - stopClickTimestampRef.current < 120) return;
      const pt = e.point;
      if (!pt) return;

      if (cityVeinsActiveRef.current && map.getLayer(CITY_VEINS_HUB_RINGS_LAYER_ID)) {
        const pad = 16;
        const hits = map.queryRenderedFeatures(
          [
            [pt.x - pad, pt.y - pad],
            [pt.x + pad, pt.y + pad],
          ],
          { layers: [CITY_VEINS_HUB_RINGS_LAYER_ID] }
        );
        if (hits.length > 0 && selectVeinsHubFeature(hits[0])) {
          return;
        }
      }

      const globeLayers = [
        GLOBE_PINS_CORE_LAYER_ID,
        GLOBE_PINS_HALO_LAYER_ID,
        GLOBE_PIN_LABELS_LAYER_ID,
      ].filter((id) => Boolean(map.getLayer(id)));
      if (
        globeLayers.length > 0 &&
        (globeModeActiveRef.current || map.getZoom() < 6.4) &&
        !cityVeinsActiveRef.current &&
        !swarmActiveRef.current &&
        !splitActiveRef.current
      ) {
        const pad = 18;
        const hits = map.queryRenderedFeatures(
          [
            [pt.x - pad, pt.y - pad],
            [pt.x + pad, pt.y + pad],
          ],
          { layers: globeLayers }
        );
        if (hits.length > 0) {
          selectGlobePinFeature(hits[0]);
        }
      }
    };
    map.on('click', handleSpatialTouchToleranceClick);

    // 1-Tap Native GPU Stop Label Inspection (`chronomap-stop-3d-labels` & `chronomap-stop-anchors`)
    const handleStopFeatureClick = (e: maplibregl.MapLayerMouseEvent) => {
      const activeTrip = tripRef.current;
      if (!activeTrip || !e.features || e.features.length === 0) return;
      const props = e.features[0].properties as Record<string, unknown> | undefined;
      const visitId = parseFeaturePropertySafe<string>(props?.visitId);
      if (!visitId) return;
      const matched = activeTrip.visits.find((v) => v.id === visitId);
      if (!matched) return;
      stopClickTimestampRef.current = performance.now();
      controller.pause();
      setInspectedVisit(matched);
    };
    map.on('click', STOP_LABELS_LAYER_ID, handleStopFeatureClick);
    map.on('click', STOP_ANCHORS_LAYER_ID, handleStopFeatureClick);
    map.on('click', STOP_ANCHOR_RINGS_LAYER_ID, handleStopFeatureClick);
    map.on('mouseenter', STOP_LABELS_LAYER_ID, setPointerCursor);
    map.on('mouseleave', STOP_LABELS_LAYER_ID, resetPointerCursor);
    map.on('mouseenter', STOP_ANCHORS_LAYER_ID, setPointerCursor);
    map.on('mouseleave', STOP_ANCHORS_LAYER_ID, resetPointerCursor);
    map.on('mouseenter', STOP_ANCHOR_RINGS_LAYER_ID, setPointerCursor);
    map.on('mouseleave', STOP_ANCHOR_RINGS_LAYER_ID, resetPointerCursor);

    // Rewrite vector/raster TileJSON sources to `chronomap://` & lock OpenFreeMap `maxzoom: 14`
    const syncResolvedTileProtocol = () => {
      if (!styleLoadedRef.current) return;
      rewriteStyleSourcesToChronomapProtocol(map);
      enforceOpenFreeMapVectorMaxZoom(map, OPENFREEMAP_VECTOR_MAXZOOM);
      if (liveTileTemplatesRef.current.length === 0) {
        const templates = extractLiveStyleTileTemplates(map);
        if (templates.length > 0) {
          liveTileTemplatesRef.current = templates;
        }
      }
    };
    map.on('sourcedata', syncResolvedTileProtocol);

    const handleMapErrorEvent = (ev: maplibregl.ErrorEvent) => {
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
    };
    map.on('error', handleMapErrorEvent);

    const handleStyleLoadEvent = () => {
      syncCustomSourcesAndLayers(map);
    };
    map.on('style.load', handleStyleLoadEvent);

    return () => {
      activeDiveRef.current?.cancel();
      activeDiveRef.current = null;
      stagingCleanupRef.current?.();
      stagingCleanupRef.current = null;
      prefetchAbortRef.current?.abort();
      prefetchAbortRef.current = null;
      styleLoadedRef.current = false;
      stopLabelsManagerRef.current.cleanupSprites(map);
      for (const ph of photoHandlesRef.current) {
        ph.marker.remove();
        URL.revokeObjectURL(ph.objectUrl);
      }
      photoHandlesRef.current = [];
      map.off('dragstart', unlockToFreeMode);
      map.off('wheel', unlockToFreeMode);
      map.off('zoomstart', unlockToFreeMode);
      map.off('rotatestart', unlockToFreeMode);
      map.off('pitchstart', unlockToFreeMode);
      map.off('zoomend', handleZoomEndGlobeSync);
      map.off('error', handleMapErrorEvent);
      map.off('style.load', handleStyleLoadEvent);
      map.off('click', handleSpatialTouchToleranceClick);
      map.off('click', GLOBE_PINS_CORE_LAYER_ID, handleGlobePinClick);
      map.off('click', GLOBE_PINS_HALO_LAYER_ID, handleGlobePinClick);
      map.off('click', GLOBE_PIN_LABELS_LAYER_ID, handleGlobePinClick);
      map.off('mouseenter', GLOBE_PINS_CORE_LAYER_ID, setPointerCursor);
      map.off('mouseleave', GLOBE_PINS_CORE_LAYER_ID, resetPointerCursor);
      map.off('mouseenter', GLOBE_PINS_HALO_LAYER_ID, setPointerCursor);
      map.off('mouseleave', GLOBE_PINS_HALO_LAYER_ID, resetPointerCursor);
      map.off('mouseenter', GLOBE_PIN_LABELS_LAYER_ID, setPointerCursor);
      map.off('mouseleave', GLOBE_PIN_LABELS_LAYER_ID, resetPointerCursor);
      map.off('click', CITY_VEINS_HUB_RINGS_LAYER_ID, handleVeinsHubClick);
      map.off('mouseenter', CITY_VEINS_HUB_RINGS_LAYER_ID, setPointerCursor);
      map.off('mouseleave', CITY_VEINS_HUB_RINGS_LAYER_ID, resetPointerCursor);
      map.off('click', STOP_LABELS_LAYER_ID, handleStopFeatureClick);
      map.off('click', STOP_ANCHORS_LAYER_ID, handleStopFeatureClick);
      map.off('click', STOP_ANCHOR_RINGS_LAYER_ID, handleStopFeatureClick);
      map.off('mouseenter', STOP_LABELS_LAYER_ID, setPointerCursor);
      map.off('mouseleave', STOP_LABELS_LAYER_ID, resetPointerCursor);
      map.off('mouseenter', STOP_ANCHORS_LAYER_ID, setPointerCursor);
      map.off('mouseleave', STOP_ANCHORS_LAYER_ID, resetPointerCursor);
      map.off('mouseenter', STOP_ANCHOR_RINGS_LAYER_ID, setPointerCursor);
      map.off('mouseleave', STOP_ANCHOR_RINGS_LAYER_ID, resetPointerCursor);
      map.off('sourcedata', syncResolvedTileProtocol);
      map.remove();
      mapRef.current = null;
      if (externalMapRef.current) {
        externalMapRef.current.current = null;
      }
    };
  }, [controller, syncCustomSourcesAndLayers]);

  // Switch Map Style seamlessly:
  // - Between Day, Night, Dynamic, Clay & LiDAR: NEVER call `map.setStyle()` (zero SourceCache teardown!)
  // - Only call `map.setStyle()` when transitioning to/from Satellite raster imagery.
  useEffect(() => {
    const map = mapRef.current;
    const prevStyle = appliedStyleIdRef.current;
    const nextStyle = effectiveBaseMapStyle;
    if (!map || prevStyle === nextStyle) return;
    appliedStyleIdRef.current = nextStyle;

    // Fast Zero-Teardown Uniform Paint Transition across unified OpenFreeMap vector modes
    if (styleLoadedRef.current && isSameBaseStyleGroup(prevStyle, nextStyle)) {
      solarSchedulerRef.current = createSolarSchedulerState();
      lastAppliedSeasonPaintKeyRef.current = '';
      lastTrailGradientKeyRef.current = '';

      const snap = controller.getSnapshot();
      const baseTs = snap?.currentTimeMs ?? tripRef.current?.startTimeMs ?? Date.now();
      const lat = snap?.lat ?? tripRef.current?.waypoints[0]?.lat ?? 50;
      const lng = snap?.lng ?? tripRef.current?.waypoints[0]?.lng ?? 14.4;
      const solarTs =
        nextStyle === 'DYNAMIC' && solarPreviewHourRef.current !== null
          ? buildPreviewSunTimestampMs(baseTs, lng, solarPreviewHourRef.current)
          : baseTs;
      const solar = computeSolarState(lat, lng, solarTs);
      const curSeason = computeSeasonState(baseTs, lat, settingsRef.current.seasonOverride);
      const valleyMist = computeValleyMistFactor(
        solar,
        curSeason.season,
        isProRef.current && settingsRef.current.graphics.volumetricMist && settingsRef.current.enable3D,
        settingsRef.current.graphics.mistIntensity
      );
      const palette = computeSolarAtmospherePalette({
        mapStyle: nextStyle,
        solarElevationDeg: solar.elevationDeg,
        solarAzimuthDeg: solar.azimuthDeg,
        valleyMist,
        nightIntensity: settingsRef.current.graphics.nightIntensity,
        season: curSeason.season,
      });

      lastPaletteGlowBoostRef.current = palette.routeGlowBoost;
      lastSolarDarknessRef.current = palette.darkness;
      applySolarAtmospherePaletteToMap(map, palette, unifiedLayersRef.current, {
        waterReflections: settingsRef.current.graphics.waterReflections,
        enable3D: settingsRef.current.enable3D,
        globeProjection: Boolean(settingsRef.current.globeProjection ?? true) || globeModeActiveRef.current,
      });
      // Hide Solar Terminator automatically in Clay mode (preserve pure gallery lighting)
      const nextTerminatorVis =
        (Boolean(settingsRef.current.globeProjection ?? true) || globeModeActiveRef.current) &&
        nextStyle !== 'clay'
          ? 'visible'
          : 'none';
      for (const tid of [
        TERMINATOR_CIVIL_VEIL_LAYER_ID,
        TERMINATOR_NAUTICAL_VEIL_LAYER_ID,
        TERMINATOR_NIGHT_CORE_LAYER_ID,
        TERMINATOR_RIM_LAYER_ID,
      ]) {
        if (map.getLayer(tid)) {
          map.setLayoutProperty(tid, 'visibility', nextTerminatorVis);
        }
      }
      craft3dLayerRef.current.setSunLighting({
        azimuthDeg: palette.azimuthDeg,
        elevationDeg: palette.elevationDeg,
        lightColorHex: palette.light.color,
        lightIntensity: palette.light.intensity,
        darkness: palette.darkness,
      });
      applySeasonalMapGrading(
        map,
        curSeason,
        nextStyle,
        settingsRef.current.enable3D,
        settingsRef.current.seasonalDecorations,
        settingsRef.current.graphics,
        palette.darkness
      );
      solarSchedulerRef.current.lastStyle = nextStyle;
      solarSchedulerRef.current.lastBucketKey = palette.bucketKey;
      solarSchedulerRef.current.lastElevDeg = solar.elevationDeg;
      solarSchedulerRef.current.lastAzDeg = solar.azimuthDeg;
      solarSchedulerRef.current.lastPushMs = performance.now();

      // Harmonize City Veins colors immediately on zero-teardown style switch
      const veinsLight = isCityVeinsLightStyle(nextStyle, palette.darkness);
      const veinsColor = buildCityVeinsLineColorExpression(veinsLight);
      if (map.getLayer(CITY_VEINS_GLOW_LAYER_ID)) {
        map.setPaintProperty(CITY_VEINS_GLOW_LAYER_ID, 'line-color', veinsColor);
        map.setPaintProperty(CITY_VEINS_GLOW_LAYER_ID, 'line-opacity', veinsLight ? 0.18 : 0.24);
      }
      if (map.getLayer(CITY_VEINS_CORE_LAYER_ID)) {
        map.setPaintProperty(CITY_VEINS_CORE_LAYER_ID, 'line-color', veinsColor);
      }
      if (map.getLayer(CITY_VEINS_HUB_RINGS_LAYER_ID)) {
        map.setPaintProperty(
          CITY_VEINS_HUB_RINGS_LAYER_ID,
          'circle-color',
          veinsLight ? 'rgba(194, 65, 12, 0.14)' : 'rgba(253, 239, 212, 0.14)'
        );
        map.setPaintProperty(
          CITY_VEINS_HUB_RINGS_LAYER_ID,
          'circle-stroke-color',
          veinsLight ? '#C2410C' : '#FDEFD4'
        );
      }
      cityVeinsPulseLayerRef.current.setIsLightStyle(veinsLight);

      if (
        snap &&
        !cityVeinsActiveRef.current &&
        !swarmActiveRef.current &&
        !splitActiveRef.current
      ) {
        updateActiveRouteTrail(map, snap, true);
      }
      return;
    }

    styleLoadedRef.current = false;
    const switchSeq = ++styleSwitchSeqRef.current;

    // Never block screen with Corridor Pre-Staging modal on style swaps
    stagingCleanupRef.current?.();
    stagingCleanupRef.current = null;
    onStagingChangeRef.current?.({ active: false, percent: 0, label: '' });

    let cancelled = false;
    const applyStyleSwap = async () => {
      try {
        map.setStyle(getMapStyleSource(nextStyle), { diff: false });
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
  }, [effectiveBaseMapStyle, controller, syncCustomSourcesAndLayers, updateActiveRouteTrail]);

  // Apply Render Resolution Cap with Thermal DPR Ceiling Guard (`<= 2.25` High, `<= 1.75` Medium)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || typeof map.setPixelRatio !== 'function') return;
    const targetDpr = resolveEffectivePixelRatio(
      window.devicePixelRatio || 1,
      settings.graphics
    );
    try {
      map.setPixelRatio(targetDpr);
    } catch {
      // Ignore transient canvas resize errors
    }
  }, [settings.graphics.pixelRatioCap, settings.graphics.preset]);

  // Live Interactive Solar Preview Scrubber (`Preview Sun Time` in MapVisualsSheet)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleLoadedRef.current || settings.mapStyle !== 'DYNAMIC') return;
    const snap = controller.getSnapshot();
    const baseTs = snap?.currentTimeMs ?? tripRef.current?.startTimeMs ?? Date.now();
    const lat = snap?.lat ?? tripRef.current?.waypoints[0]?.lat ?? 50;
    const lng = snap?.lng ?? tripRef.current?.waypoints[0]?.lng ?? 14.4;
    const solarTs =
      solarPreviewHour !== null
        ? buildPreviewSunTimestampMs(baseTs, lng, solarPreviewHour)
        : baseTs;
    const solar = computeSolarState(lat, lng, solarTs);
    const curSeason = computeSeasonState(baseTs, lat, settings.seasonOverride);
    const valleyMist = computeValleyMistFactor(
      solar,
      curSeason.season,
      isProRef.current && settings.graphics.volumetricMist && settings.enable3D,
      settings.graphics.mistIntensity
    );
    const palette = computeSolarAtmospherePalette({
      mapStyle: 'DYNAMIC',
      solarElevationDeg: solar.elevationDeg,
      solarAzimuthDeg: solar.azimuthDeg,
      valleyMist,
      nightIntensity: settings.graphics.nightIntensity,
      season: curSeason.season,
    });

    const scheduler = solarSchedulerRef.current;
    if (palette.bucketKey === scheduler.lastBucketKey && scheduler.lastStyle === 'DYNAMIC') {
      return;
    }

    scheduler.lastPushMs = performance.now();
    scheduler.lastElevDeg = solar.elevationDeg;
    scheduler.lastAzDeg = solar.azimuthDeg;
    scheduler.lastStyle = 'DYNAMIC';
    scheduler.lastBucketKey = palette.bucketKey;
    lastPaletteGlowBoostRef.current = palette.routeGlowBoost;
    lastSolarDarknessRef.current = palette.darkness;

    applySolarAtmospherePaletteToMap(map, palette, unifiedLayersRef.current, {
      waterReflections: settings.graphics.waterReflections,
      enable3D: settings.enable3D,
      globeProjection: Boolean(settings.globeProjection ?? true) || globeModeActiveRef.current,
    });
    craft3dLayerRef.current.setSunLighting({
      azimuthDeg: palette.azimuthDeg,
      elevationDeg: palette.elevationDeg,
      lightColorHex: palette.light.color,
      lightIntensity: palette.light.intensity,
      darkness: palette.darkness,
    });
    if (snap) {
      updateActiveRouteTrail(map, snap, true);
    }
  }, [
    solarPreviewHour,
    settings.mapStyle,
    settings.enable3D,
    settings.seasonOverride,
    settings.graphics.volumetricMist,
    settings.graphics.mistIntensity,
    settings.graphics.nightIntensity,
    settings.graphics.waterReflections,
    controller,
    updateActiveRouteTrail,
  ]);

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
    apply3DBuildingCutoffToMap(
      map,
      settings.building3dMinZoom,
      settings.mapStyle
    );
    applyPoiDeclutterToMap(map, unifiedLayersRef.current, settings.enable3D);

    lastAppliedSeasonPropsKeyRef.current = '';
    lastAppliedSeasonPaintKeyRef.current = '';
    lastTrailGradientKeyRef.current = '';
    solarSchedulerRef.current = createSolarSchedulerState();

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
    settings.building3dMinZoom,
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
    settings.graphics.transportCrafts3D,
    settings.graphics.stopDioramas3D,
    settings.graphics.spaceTimeCube,
    settings.mapStyle,
    styleRevision,
    controller,
    updateActiveRouteTrail,
    applyFrameToMap,
  ]);

  // Compile DJI Camera Keyframe Spline ONLY when keyframes are added/edited (never in RAF)
  // and pre-cache keyframe viewpoints into CacheStorage (`chronomap-tiles-v2`)
  useEffect(() => {
    compiledSplineRef.current =
      directorKeyframes.length > 0 ? compileCameraSpline(directorKeyframes) : null;
    directorOrbitAccumRef.current = 0;
    directorLastPerfMsRef.current = null;

    const map = mapRef.current;
    const activeTrip = tripRef.current;
    if (
      map &&
      styleLoadedRef.current &&
      activeTrip &&
      directorKeyframes.length > 0
    ) {
      const viewpoints = extractKeyframeViewpoints(directorKeyframes);
      const liveTemplates = extractLiveStyleTileTemplates(map);
      const keyframeAbort = new AbortController();
      void precacheCorridorTiles(
        viewpoints.map((v) => ({ lat: v.lat, lng: v.lng })),
        settingsRef.current.mapStyle,
        undefined,
        {
          map,
          styleSources: map.getStyle()?.sources as
            | Record<string, unknown>
            | undefined,
          liveTemplates,
          keyframeViewpoints: viewpoints,
          timeoutMs: 2500,
          signal: keyframeAbort.signal,
        }
      );
      return () => {
        keyframeAbort.abort();
      };
    }
  }, [directorKeyframes]);

  // Activate / deactivate 3D Space-Time Cube WebGL layer dynamically (ZERO GPU cost when OFF)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleLoadedRef.current || styleRevision === 0) return;
    const active = isPro && settings.graphics.spaceTimeCube && Boolean(trip);
    syncSpaceTimeCubeLayer(
      map,
      trip,
      controller,
      spaceTimeCubeLayerRef.current,
      active
    );
    const snap = controller.getSnapshot();
    if (active && snap && map.getLayer(SPACE_TIME_CUBE_LAYER_ID)) {
      spaceTimeCubeLayerRef.current.setLiveState(
        snap.progress,
        snap.lng,
        snap.lat,
        snap.mode,
        true
      );
    }
  }, [isPro, settings.graphics.spaceTimeCube, trip, styleRevision, controller]);

  // Update Route Thickness, Glow Intensity (0..150%), and Accent Theme live on GPU
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleLoadedRef.current) return;
    const accent = ACCENT_THEMES[settings.accentTheme];
    const glowScale = clamp(settings.graphics.routeGlowIntensity / 100, 0, 1.5);

    if (map.getLayer('chronomap-route-core')) {
      map.setPaintProperty(
        'chronomap-route-core',
        'line-width',
        buildZoomScaledCoreWidthExpression(settings.routeWidth, settings.mapStyle === 'clay')
      );
    }
    if (map.getLayer('chronomap-route-casing')) {
      map.setPaintProperty(
        'chronomap-route-casing',
        'line-width',
        buildZoomScaledCasingWidthExpression(settings.routeWidth)
      );
    }
    if (map.getLayer('chronomap-route-glow')) {
      map.setPaintProperty(
        'chronomap-route-glow',
        'line-width',
        settings.routeWidth * 2.9
      );
      map.setPaintProperty(
        'chronomap-route-glow',
        'line-blur',
        glowScale > 0 ? 9 : 0
      );
      map.setPaintProperty(
        'chronomap-route-glow',
        'line-opacity',
        glowScale > 0
          ? Math.min(0.94, Number((0.44 * glowScale * lastPaletteGlowBoostRef.current).toFixed(2)))
          : 0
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

    lastTrailGradientKeyRef.current = '';
    solarSchedulerRef.current = createSolarSchedulerState();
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

  // Sync City Veins static arterial GeoJSON, layer visibility, single-day isolation & coreBounds framing (v4.2.0)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleLoadedRef.current) return;

    const veinsVis = cityVeinsActive ? 'visible' : 'none';

    // Update static GeoJSON & static WebGL2 pulse VBO ONLY when dataset changes (NEVER per frame)
    if (cityVeinsNetwork && lastUploadedVeinsKeyRef.current !== cityVeinsNetwork.cacheKey) {
      const edgesSrc = map.getSource(CITY_VEINS_EDGES_SOURCE_ID) as
        | maplibregl.GeoJSONSource
        | undefined;
      edgesSrc?.setData(cityVeinsNetwork.edgesGeoJson);

      const hubsSrc = map.getSource(CITY_VEINS_HUBS_SOURCE_ID) as
        | maplibregl.GeoJSONSource
        | undefined;
      hubsSrc?.setData(cityVeinsNetwork.hubsGeoJson);

      cityVeinsPulseLayerRef.current.setPulseData(
        cityVeinsNetwork.pulseBuffer,
        cityVeinsNetwork.pulseCount
      );
      lastUploadedVeinsKeyRef.current = cityVeinsNetwork.cacheKey;
    }

    // Toggle City Veins layers
    for (const id of [
      CITY_VEINS_GLOW_LAYER_ID,
      CITY_VEINS_CORE_LAYER_ID,
      CITY_VEINS_HUB_RINGS_LAYER_ID,
    ]) {
      if (map.getLayer(id)) {
        map.setLayoutProperty(id, 'visibility', veinsVis);
      }
    }

    // Cleanly hide single-day route/craft/stop layers while City Veins, Globe, Swarm, or Split mode is active
    const hideSingleDay =
      cityVeinsActive ||
      globeModeActiveRef.current ||
      swarmActiveRef.current ||
      splitActiveRef.current;
    const resolvedSingleDayVis = hideSingleDay ? 'none' : 'visible';
    for (const id of [
      'ghost-route-line',
      'chronomap-route-casing',
      'chronomap-route-glow',
      'chronomap-route-core',
      'chronomap-subway-portals',
      'chronomap-subway-portals-core',
      STOP_ANCHORS_LAYER_ID,
      STOP_ANCHOR_RINGS_LAYER_ID,
    ]) {
      if (map.getLayer(id)) {
        map.setLayoutProperty(id, 'visibility', resolvedSingleDayVis);
      }
    }
    if (map.getLayer(STOP_LABELS_LAYER_ID)) {
      const showStopLabels =
        !hideSingleDay &&
        isProRef.current &&
        settingsRef.current.graphics.stopDioramas3D &&
        !cinemaModeRef.current &&
        Boolean(tripRef.current);
      map.setLayoutProperty(
        STOP_LABELS_LAYER_ID,
        'visibility',
        showStopLabels ? 'visible' : 'none'
      );
    }

    const effectiveStyle = resolveEffectiveMapStyle(
      settingsRef.current.mapStyle,
      isProRef.current
    );
    const veinsLight = isCityVeinsLightStyle(
      effectiveStyle,
      lastSolarDarknessRef.current
    );
    // Keep arterial veins vivid & legible over Satellite imagery as well as Day/Clay/Dark
    const useDarkLuminousPalette = !veinsLight || effectiveStyle === 'SATELLITE';
    const veinsColor = buildCityVeinsLineColorExpression(!useDarkLuminousPalette);
    if (map.getLayer(CITY_VEINS_GLOW_LAYER_ID)) {
      map.setPaintProperty(CITY_VEINS_GLOW_LAYER_ID, 'line-color', veinsColor);
      map.setPaintProperty(
        CITY_VEINS_GLOW_LAYER_ID,
        'line-opacity',
        effectiveStyle === 'SATELLITE' ? 0.30 : veinsLight ? 0.22 : 0.24
      );
    }
    if (map.getLayer(CITY_VEINS_CORE_LAYER_ID)) {
      map.setPaintProperty(CITY_VEINS_CORE_LAYER_ID, 'line-color', veinsColor);
    }
    if (map.getLayer(CITY_VEINS_HUB_RINGS_LAYER_ID)) {
      map.setPaintProperty(
        CITY_VEINS_HUB_RINGS_LAYER_ID,
        'circle-color',
        !useDarkLuminousPalette ? 'rgba(194, 65, 12, 0.16)' : 'rgba(253, 239, 212, 0.16)'
      );
      map.setPaintProperty(
        CITY_VEINS_HUB_RINGS_LAYER_ID,
        'circle-stroke-color',
        !useDarkLuminousPalette ? '#C2410C' : '#FDEFD4'
      );
    }
    cityVeinsPulseLayerRef.current.setIsLightStyle(!useDarkLuminousPalette);

    if (cityVeinsActive) {
      setInspectedVisit(null);
      entrySweepCancelRef.current?.();
      craftPoseScratchRef.current.visible = false;
      craftPoseScratchRef.current.ghostVisible = false;
      craft3dLayerRef.current.updatePose(craftPoseScratchRef.current, false);
      if (map.getLayer(FLIGHT_ARC_LAYER_ID)) {
        flightArcLayerRef.current.setProgress(0, '#38BDF8', false);
      }
      if (map.getLayer(SPACE_TIME_CUBE_LAYER_ID)) {
        spaceTimeCubeLayerRef.current.setLiveState(0, 0, 0, 'STILL', false);
      }

      // Smooth 750ms ease onto coreBounds (pitch: 42°) on entry or timeframe change
      if (cityVeinsNetwork) {
        const fitKey = `${cityVeinsNetwork.timeframe}`;
        if (
          !wasCityVeinsActiveRef.current ||
          lastFittedVeinsSessionRef.current !== fitKey
        ) {
          lastFittedVeinsSessionRef.current = fitKey;
          map.fitBounds(cityVeinsNetwork.coreBounds, {
            duration: 750,
            pitch: 42,
            bearing: 0,
            maxZoom: 14.4,
            padding: {
              top: 88,
              bottom: 205,
              left: 32,
              right: 32,
            },
          });
        }
      }
      wasCityVeinsActiveRef.current = true;
    } else {
      setInspectedHub(null);
      lastFittedVeinsSessionRef.current = null;
      if (wasCityVeinsActiveRef.current) {
        wasCityVeinsActiveRef.current = false;
        const snap = controller.getSnapshot();
        if (
          snap &&
          tripRef.current &&
          !globeModeActiveRef.current &&
          !swarmActiveRef.current &&
          !splitActiveRef.current
        ) {
          updateActiveRouteTrail(map, snap, true);
          applyFrameToMap(snap);
          snapToActiveViewpoint(map, tripRef.current, true);
        }
      }
    }
  }, [
    cityVeinsActive,
    cityVeinsNetwork,
    styleRevision,
    controller,
    updateActiveRouteTrail,
    applyFrameToMap,
    snapToActiveViewpoint,
  ]);

  // Update City Veins GPU pulse layer scalar uniforms (zero GeoJSON mutations, dormant when OFF)
  useEffect(() => {
    const pulseLayer = cityVeinsPulseLayerRef.current;
    const rawDpr =
      typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio)
        ? window.devicePixelRatio
        : 1.5;
    pulseLayer.setDpr(resolveEffectivePixelRatio(rawDpr, settings.graphics));
    pulseLayer.setHeartbeat(
      cityVeinsPlaybackMode === 'heartbeat_24h',
      cityVeinsHeartbeatHour,
      true
    );
    pulseLayer.setPlaying(cityVeinsPlaying);
    pulseLayer.setActive(cityVeinsActive);
  }, [
    cityVeinsActive,
    cityVeinsPlaybackMode,
    cityVeinsPlaying,
    cityVeinsHeartbeatHour,
    settings.graphics,
  ]);

  // v4.3.0: Sync MapLibre v6 3D Globe Projection, Atmospheric Rim, Solar Terminator & Life Constellation
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleLoadedRef.current) return;

    const useGlobeProj =
      !splitActive && (Boolean(settings.globeProjection ?? true) || globeModeActive);
    try {
      if (typeof map.setProjection === 'function') {
        map.setProjection({ type: useGlobeProj ? 'globe' : 'mercator' });
      }
    } catch {
      // Ignore projection errors in environments without globe support
    }

    // Re-apply globe-aware sky & Rayleigh atmospheric rim immediately
    const snap = controller.getSnapshot();
    const baseTs = snap?.currentTimeMs ?? tripRef.current?.startTimeMs ?? Date.now();
    const lat = snap?.lat ?? tripRef.current?.waypoints[0]?.lat ?? 50;
    const lng = snap?.lng ?? tripRef.current?.waypoints[0]?.lng ?? 14.4;
    const solar = computeSolarState(lat, lng, baseTs);
    const palette = computeSolarAtmospherePalette({
      mapStyle: settings.mapStyle,
      solarElevationDeg: solar.elevationDeg,
      solarAzimuthDeg: solar.azimuthDeg,
      nightIntensity: settings.graphics.nightIntensity,
    });
    try {
      if (typeof map.setSky === 'function') {
        map.setSky(buildGlobeAwareSkySpec(palette, useGlobeProj));
      }
    } catch {
      // Ignore sky update errors
    }

    const terminatorVis =
      useGlobeProj && settings.mapStyle !== 'clay' ? 'visible' : 'none';
    for (const id of [
      TERMINATOR_CIVIL_VEIL_LAYER_ID,
      TERMINATOR_NAUTICAL_VEIL_LAYER_ID,
      TERMINATOR_NIGHT_CORE_LAYER_ID,
      TERMINATOR_RIM_LAYER_ID,
    ]) {
      if (map.getLayer(id)) {
        map.setLayoutProperty(id, 'visibility', terminatorVis);
      }
    }

    const constellationVis =
      !splitActive &&
      !swarmActive &&
      (globeModeActive || (useGlobeProj && !cityVeinsActive))
        ? 'visible'
        : 'none';
    for (const id of [
      GLOBE_ARCS_GLOW_LAYER_ID,
      GLOBE_ARCS_CORE_LAYER_ID,
      GLOBE_PINS_HALO_LAYER_ID,
      GLOBE_PINS_CORE_LAYER_ID,
      GLOBE_PIN_LABELS_LAYER_ID,
    ]) {
      if (map.getLayer(id)) {
        map.setLayoutProperty(id, 'visibility', constellationVis);
      }
    }
  }, [
    settings.globeProjection,
    settings.mapStyle,
    settings.graphics.nightIntensity,
    globeModeActive,
    cityVeinsActive,
    swarmActive,
    splitActive,
    styleRevision,
    controller,
  ]);

  // v4.3.0: Upload Life Constellation & Geodesic Arc Atlas GeoJSON ONCE per dataset key
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleLoadedRef.current) return;
    if (!globeAtlas) {
      requestedZoomOutAtlasRef.current = false;
      lastUploadedGlobeAtlasKeyRef.current = null;
      return;
    }
    if (lastUploadedGlobeAtlasKeyRef.current === globeAtlas.datasetKey) return;

    const arcsSrc = map.getSource(GLOBE_ARCS_SOURCE_ID) as
      | maplibregl.GeoJSONSource
      | undefined;
    arcsSrc?.setData(globeAtlas.arcsGeoJson);

    const pinsSrc = map.getSource(GLOBE_PINS_SOURCE_ID) as
      | maplibregl.GeoJSONSource
      | undefined;
    pinsSrc?.setData(globeAtlas.pinsGeoJson);

    lastUploadedGlobeAtlasKeyRef.current = globeAtlas.datasetKey;
  }, [globeAtlas, styleRevision]);

  // v4.3.0: Zero-Waste Solar Terminator Updater (only when globeProjection ON, zoom < 7.8, delta >= 0.5°)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleLoadedRef.current) return;
    const useGlobeProj =
      !splitActive && (Boolean(settings.globeProjection ?? true) || globeModeActive);
    if (!useGlobeProj || settings.mapStyle === 'clay') return;

    const pushIfNeeded = (force = false) => {
      if (!styleLoadedRef.current) return;
      if (!force && map.getZoom() >= 7.8) return;
      const targetDate =
        globeSolarUtcHour !== null
          ? buildSolarDateForUtcHour(Date.now(), globeSolarUtcHour)
          : new Date();
      const nextSub = computeSubsolarPoint(targetDate);
      if (
        !force &&
        computeSubsolarAngularDeltaDeg(lastTerminatorSubsolarRef.current, nextSub) <
          TERMINATOR_MIN_SUBSOLAR_DELTA_DEG
      ) {
        return;
      }
      const built = buildSolarTerminatorGeoJson(targetDate);
      lastTerminatorSubsolarRef.current = built.subsolar;
      const src = map.getSource(TERMINATOR_SOURCE_ID) as
        | maplibregl.GeoJSONSource
        | undefined;
      src?.setData(built.geojson);
    };

    pushIfNeeded(globeModeActive);

    // Refresh live UTC terminator lazily once per minute ONLY while in Globe mode on live UTC
    if (!globeModeActive || globeSolarUtcHour !== null) return;
    const intervalId = window.setInterval(() => pushIfNeeded(false), 60_000);
    return () => window.clearInterval(intervalId);
  }, [
    globeModeActive,
    globeSolarUtcHour,
    settings.globeProjection,
    settings.mapStyle,
    styleRevision,
  ]);

  // v4.3.0: Orbital Entry & Exit Choreography (21-tile z0–z2 pre-warm, z=2.45 ease, single-day isolation)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleLoadedRef.current) return;

    const hideSingleDay =
      globeModeActive ||
      cityVeinsActiveRef.current ||
      swarmActiveRef.current ||
      splitActiveRef.current;
    const singleDayVis = hideSingleDay ? 'none' : 'visible';

    for (const id of [
      'ghost-route-line',
      'chronomap-route-casing',
      'chronomap-route-glow',
      'chronomap-route-core',
      'chronomap-subway-portals',
      'chronomap-subway-portals-core',
      STOP_ANCHORS_LAYER_ID,
      STOP_ANCHOR_RINGS_LAYER_ID,
    ]) {
      if (map.getLayer(id)) {
        map.setLayoutProperty(id, 'visibility', singleDayVis);
      }
    }
    if (map.getLayer(STOP_LABELS_LAYER_ID)) {
      const showStopLabels =
        !hideSingleDay &&
        isProRef.current &&
        settingsRef.current.graphics.stopDioramas3D &&
        !cinemaModeRef.current &&
        Boolean(tripRef.current);
      map.setLayoutProperty(
        STOP_LABELS_LAYER_ID,
        'visibility',
        showStopLabels ? 'visible' : 'none'
      );
    }

    if (globeModeActive) {
      setInspectedVisit(null);
      setInspectedHub(null);
      entrySweepCancelRef.current?.();
      activeDiveRef.current?.cancel();
      activeDiveRef.current = null;
      exitedGlobeViaDiveRef.current = false;

      craftPoseScratchRef.current.visible = false;
      craftPoseScratchRef.current.ghostVisible = false;
      craft3dLayerRef.current.updatePose(craftPoseScratchRef.current, false);
      if (map.getLayer(FLIGHT_ARC_LAYER_ID)) {
        flightArcLayerRef.current.setProgress(0, '#38BDF8', false);
      }
      if (map.getLayer(SPACE_TIME_CUBE_LAYER_ID)) {
        spaceTimeCubeLayerRef.current.setLiveState(0, 0, 0, 'STILL', false);
      }

      if (!wasGlobeModeActiveRef.current) {
        wasGlobeModeActiveRef.current = true;

        // Pre-warm all 21 global overview tiles (z=0, z=1, z=2) into L1 RAM + L2 CacheStorage
        void precacheGlobeOverviewTiles(
          map.getStyle()?.sources as Record<string, unknown> | undefined,
          {
            mapStyle: settingsRef.current.mapStyle,
            map,
            liveTemplates: liveTileTemplatesRef.current,
            signal: prefetchAbortRef.current?.signal,
          }
        );

        const home =
          globeAtlasRef.current?.homeCentroid ??
          (tripRef.current?.waypoints[0]
            ? ([tripRef.current.waypoints[0].lng, tripRef.current.waypoints[0].lat] as [
                number,
                number,
              ])
            : ([14.4208, 50.0875] as [number, number]));

        const isSingleCity = (globeAtlasRef.current?.pins.length ?? 0) === 1;
        map.easeTo({
          center: home,
          zoom: isSingleCity ? 3.1 : 2.45,
          pitch: 12,
          bearing: 0,
          padding: zeroPaddingRef.current,
          duration: 950,
        });
      }
    } else if (wasGlobeModeActiveRef.current) {
      wasGlobeModeActiveRef.current = false;
      const exitedViaDive = exitedGlobeViaDiveRef.current;
      exitedGlobeViaDiveRef.current = false;
      if (
        !exitedViaDive &&
        !cityVeinsActiveRef.current &&
        !swarmActiveRef.current &&
        !splitActiveRef.current
      ) {
        const snap = controller.getSnapshot();
        if (snap && tripRef.current) {
          updateActiveRouteTrail(map, snap, true);
          applyFrameToMap(snap);
          snapToActiveViewpoint(map, tripRef.current, true);
        }
      }
    }
  }, [
    globeModeActive,
    styleRevision,
    controller,
    updateActiveRouteTrail,
    applyFrameToMap,
    snapToActiveViewpoint,
  ]);

  // v4.5.0: Multi-Day Time Swarm static routes upload, tile pre-warm, overview framing & single-day isolation
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleLoadedRef.current) return;

    const swarmVis = swarmActive ? 'visible' : 'none';
    if (map.getLayer(SWARM_ROUTES_LAYER_ID)) {
      map.setLayoutProperty(SWARM_ROUTES_LAYER_ID, 'visibility', swarmVis);
    }

    const hideSingleDay =
      swarmActive ||
      splitActiveRef.current ||
      cityVeinsActiveRef.current ||
      globeModeActiveRef.current;
    const singleDayVis = hideSingleDay ? 'none' : 'visible';
    for (const id of [
      'ghost-route-line',
      'chronomap-route-casing',
      'chronomap-route-glow',
      'chronomap-route-core',
      'chronomap-subway-portals',
      'chronomap-subway-portals-core',
      STOP_ANCHORS_LAYER_ID,
      STOP_ANCHOR_RINGS_LAYER_ID,
    ]) {
      if (map.getLayer(id)) {
        map.setLayoutProperty(id, 'visibility', singleDayVis);
      }
    }
    if (map.getLayer(STOP_LABELS_LAYER_ID)) {
      const showStopLabels =
        !hideSingleDay &&
        isProRef.current &&
        settingsRef.current.graphics.stopDioramas3D &&
        !cinemaModeRef.current &&
        Boolean(tripRef.current);
      map.setLayoutProperty(
        STOP_LABELS_LAYER_ID,
        'visibility',
        showStopLabels ? 'visible' : 'none'
      );
    }

    const swarmLayer = swarmLayerRef.current;
    const rawDpr =
      typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio)
        ? window.devicePixelRatio
        : 1.5;
    swarmLayer.setDpr(resolveEffectivePixelRatio(rawDpr, settings.graphics));
    swarmLayer.setFocusedDayId(swarmFocusedDayId);

    if (swarmActive) {
      setInspectedVisit(null);
      setInspectedHub(null);
      entrySweepCancelRef.current?.();
      craftPoseScratchRef.current.visible = false;
      craftPoseScratchRef.current.ghostVisible = false;
      craft3dLayerRef.current.updatePose(craftPoseScratchRef.current, false);
      if (map.getLayer(FLIGHT_ARC_LAYER_ID)) {
        flightArcLayerRef.current.setProgress(0, '#38BDF8', false);
      }
      if (map.getLayer(SPACE_TIME_CUBE_LAYER_ID)) {
        spaceTimeCubeLayerRef.current.setLiveState(0, 0, 0, 'STILL', false);
      }

      if (stagedSwarm) {
        const datasetChanged =
          lastUploadedSwarmKeyRef.current !== stagedSwarm.cacheKey;
        if (datasetChanged || !wasSwarmActiveRef.current) {
          const src = map.getSource(SWARM_ROUTES_SOURCE_ID) as
            | maplibregl.GeoJSONSource
            | undefined;
          src?.setData(stagedSwarm.staticRoutesGeoJSON);
          lastUploadedSwarmKeyRef.current = stagedSwarm.cacheKey;

          // Pre-warm z=11..13 overview tiles across coreBounds into RAM_TILE_LRU
          void precacheBoundsOverviewTiles(stagedSwarm.coreBounds, {
            mapStyle: effectiveBaseMapStyle,
            map,
            zoomLevels: [11, 12, 13],
            marginTiles: 1,
            signal: prefetchAbortRef.current?.signal,
          });

          // Smooth 700ms ease onto coreBounds (pitch: 44°)
          map.fitBounds(stagedSwarm.coreBounds, {
            duration: 700,
            pitch: 44,
            bearing: 0,
            maxZoom: 14.4,
            padding: { top: 84, bottom: 215, left: 32, right: 32 },
          });

          swarmClockSecRef.current = stagedSwarm.activeStartSec;
        }

        const swarmMod = swarmEngineModRef.current;
        if (swarmMod) {
          const pool = swarmPosePoolRef.current;
          swarmMod.evaluateSwarmAtTime(stagedSwarm, swarmClockSecRef.current, pool);
          swarmLayer.setPoses(pool, stagedSwarm.members.length, false);
          swarmLayer.setActive(true);
          map.triggerRepaint();

          const movingIds: string[] = [];
          for (let i = 0; i < stagedSwarm.members.length; i++) {
            if (pool[i]?.isMoving) movingIds.push(pool[i].dayId);
          }
          onSwarmClockTickRef.current?.(swarmClockSecRef.current, movingIds);
        }
      } else {
        swarmLayer.setActive(false);
      }
      wasSwarmActiveRef.current = true;
    } else {
      swarmLayer.setActive(false);
      if (wasSwarmActiveRef.current) {
        wasSwarmActiveRef.current = false;
        const snap = controller.getSnapshot();
        if (
          snap &&
          tripRef.current &&
          !cityVeinsActiveRef.current &&
          !globeModeActiveRef.current &&
          !splitActiveRef.current
        ) {
          updateActiveRouteTrail(map, snap, true);
          applyFrameToMap(snap);
          snapToActiveViewpoint(map, tripRef.current, true);
        }
      }
    }
  }, [
    swarmActive,
    stagedSwarm,
    swarmFocusedDayId,
    swarmEngineReady,
    settings.graphics,
    effectiveBaseMapStyle,
    styleRevision,
    controller,
    updateActiveRouteTrail,
    applyFrameToMap,
    snapToActiveViewpoint,
  ]);

  // v4.5.0: Time Swarm 1-Tap Focus Camera Ease (zoom: 14.8, pitch: 48°)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleLoadedRef.current || !swarmActive || !stagedSwarm) return;
    swarmLayerRef.current.setFocusedDayId(swarmFocusedDayId);
    if (!swarmFocusedDayId) return;

    const swarmMod = swarmEngineModRef.current;
    if (!swarmMod) return;
    const pool = swarmPosePoolRef.current;
    swarmMod.evaluateSwarmAtTime(stagedSwarm, swarmClockSecRef.current, pool);
    const targetPose = pool.find(
      (p) => p.visible && p.dayId === swarmFocusedDayId
    );
    if (targetPose) {
      swarmFocusEaseUntilRef.current = performance.now() + 580;
      map.easeTo({
        center: [targetPose.lng, targetPose.lat],
        zoom: 14.8,
        pitch: 48,
        duration: 550,
      });
    }
  }, [swarmActive, stagedSwarm, swarmFocusedDayId]);

  // v4.5.0: Time Swarm Explicit Scrubber Seek Handler
  useEffect(() => {
    const map = mapRef.current;
    if (
      !map ||
      !styleLoadedRef.current ||
      !swarmActive ||
      !stagedSwarm ||
      !swarmSeekRequest ||
      swarmSeekRequest.seq === lastSwarmSeekSeqRef.current
    ) {
      return;
    }
    lastSwarmSeekSeqRef.current = swarmSeekRequest.seq;
    swarmClockSecRef.current = swarmSeekRequest.clockSec;

    const swarmMod = swarmEngineModRef.current;
    if (!swarmMod) return;
    const pool = swarmPosePoolRef.current;
    swarmMod.evaluateSwarmAtTime(stagedSwarm, swarmClockSecRef.current, pool);
    swarmLayerRef.current.setPoses(pool, stagedSwarm.members.length, true);

    if (swarmFocusedDayIdRef.current) {
      const target = pool.find(
        (p) => p.visible && p.dayId === swarmFocusedDayIdRef.current
      );
      if (target) {
        map.jumpTo({ center: [target.lng, target.lat] });
      }
    }

    const movingIds: string[] = [];
    for (let i = 0; i < stagedSwarm.members.length; i++) {
      if (pool[i]?.isMoving) movingIds.push(pool[i].dayId);
    }
    onSwarmClockTickRef.current?.(swarmClockSecRef.current, movingIds);
  }, [swarmActive, stagedSwarm, swarmSeekRequest]);

  // v4.5.0: 120Hz Zero-Allocation Multi-Day Time Swarm Playback Loop
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleLoadedRef.current || !swarmActive || !stagedSwarm || !swarmPlaying) {
      return;
    }

    let rafId: number | null = null;
    let lastPerf = performance.now();
    let lastHudCommit = lastPerf;

    const tick = (now: number) => {
      if (
        !swarmActiveRef.current ||
        !swarmPlayingRef.current ||
        !stagedSwarmRef.current
      ) {
        return;
      }
      const swarm = stagedSwarmRef.current;
      const dtSec = Math.min(0.1, Math.max(0, (now - lastPerf) * 0.001));
      lastPerf = now;

      if (document.visibilityState === 'visible') {
        const swarmMod = swarmEngineModRef.current;
        if (!swarmMod) {
          rafId = window.requestAnimationFrame(tick);
          return;
        }
        const rate = swarmMod.resolveSwarmClockRateSecPerRealSec(
          swarmSpeedPresetRef.current,
          swarm.activeStartSec,
          swarm.activeEndSec
        );
        let nextClock = swarmClockSecRef.current + dtSec * rate;
        if (nextClock > swarm.activeEndSec) {
          nextClock = swarm.activeStartSec;
        }
        swarmClockSecRef.current = nextClock;

        const pool = swarmPosePoolRef.current;
        swarmMod.evaluateSwarmAtTime(swarm, nextClock, pool);
        swarmLayerRef.current.setPoses(pool, swarm.members.length, true);

        // Smoothly follow focused craft without fighting user drag
        const focusedId = swarmFocusedDayIdRef.current;
        if (focusedId && now >= swarmFocusEaseUntilRef.current) {
          for (let i = 0; i < swarm.members.length; i++) {
            const p = pool[i];
            if (p.visible && p.dayId === focusedId) {
              map.jumpTo({
                center: [p.lng, p.lat],
                zoom: Math.max(13.5, Math.min(16.2, map.getZoom())),
              });
              break;
            }
          }
        }

        // Throttle React HUD readout updates to ~15Hz
        if (now - lastHudCommit >= 65) {
          lastHudCommit = now;
          const movingIds: string[] = [];
          for (let i = 0; i < swarm.members.length; i++) {
            if (pool[i]?.isMoving) movingIds.push(pool[i].dayId);
          }
          onSwarmClockTickRef.current?.(nextClock, movingIds);
        }
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [swarmActive, stagedSwarm, swarmPlaying, swarmEngineReady]);

  // v4.5.0: Live Split-Screen Wipe Left Static Layer, Single-Day Isolation & Combined Bounds Framing
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleLoadedRef.current) return;

    const splitVis = splitActive ? 'visible' : 'none';
    if (map.getLayer(SPLIT_LEFT_ROUTE_LAYER_ID)) {
      map.setLayoutProperty(SPLIT_LEFT_ROUTE_LAYER_ID, 'visibility', splitVis);
    }

    const hideSingleDay =
      splitActive ||
      swarmActiveRef.current ||
      cityVeinsActiveRef.current ||
      globeModeActiveRef.current;
    const singleDayVis = hideSingleDay ? 'none' : 'visible';
    for (const id of [
      'ghost-route-line',
      'chronomap-route-casing',
      'chronomap-route-glow',
      'chronomap-route-core',
      'chronomap-subway-portals',
      'chronomap-subway-portals-core',
      STOP_ANCHORS_LAYER_ID,
      STOP_ANCHOR_RINGS_LAYER_ID,
    ]) {
      if (map.getLayer(id)) {
        map.setLayoutProperty(id, 'visibility', singleDayVis);
      }
    }
    if (map.getLayer(STOP_LABELS_LAYER_ID)) {
      const showStopLabels =
        !hideSingleDay &&
        isProRef.current &&
        settingsRef.current.graphics.stopDioramas3D &&
        !cinemaModeRef.current &&
        Boolean(tripRef.current);
      map.setLayoutProperty(
        STOP_LABELS_LAYER_ID,
        'visibility',
        showStopLabels ? 'visible' : 'none'
      );
    }

    if (splitActive) {
      setInspectedVisit(null);
      setInspectedHub(null);
      entrySweepCancelRef.current?.();
      craftPoseScratchRef.current.visible = false;
      craftPoseScratchRef.current.ghostVisible = false;
      craft3dLayerRef.current.updatePose(craftPoseScratchRef.current, false);
      if (map.getLayer(FLIGHT_ARC_LAYER_ID)) {
        flightArcLayerRef.current.setProgress(0, '#38BDF8', false);
      }
      if (map.getLayer(SPACE_TIME_CUBE_LAYER_ID)) {
        spaceTimeCubeLayerRef.current.setLiveState(0, 0, 0, 'STILL', false);
      }

      const src = map.getSource(SPLIT_LEFT_ROUTE_SOURCE_ID) as
        | maplibregl.GeoJSONSource
        | undefined;
      src?.setData(splitLeftGeoJson ?? EMPTY_FC);

      const isLight = isCityVeinsLightStyle(
        effectiveBaseMapStyle,
        lastSolarDarknessRef.current
      );
      if (map.getLayer(SPLIT_LEFT_ROUTE_LAYER_ID)) {
        map.setPaintProperty(
          SPLIT_LEFT_ROUTE_LAYER_ID,
          'line-color',
          splitCompareMode === 'eras'
            ? buildCityVeinsLineColorExpression(isLight)
            : ['coalesce', ['get', 'routeColor'], '#38BDF8']
        );
        map.setPaintProperty(
          SPLIT_LEFT_ROUTE_LAYER_ID,
          'line-width',
          splitCompareMode === 'eras'
            ? [
                'interpolate',
                ['linear'],
                ['coalesce', ['get', 'weight'], 0.4],
                0.08,
                1.4,
                1.0,
                4.2,
              ]
            : 4.2
        );
        map.setPaintProperty(
          SPLIT_LEFT_ROUTE_LAYER_ID,
          'line-opacity',
          splitCompareMode === 'eras'
            ? [
                'interpolate',
                ['linear'],
                ['coalesce', ['get', 'weight'], 0.4],
                0.08,
                0.42,
                1.0,
                0.94,
              ]
            : 0.94
        );
      }

      if (splitFitBounds && lastSplitFitSeqRef.current !== splitFitSeq) {
        lastSplitFitSeqRef.current = splitFitSeq;
        map.fitBounds(splitFitBounds, {
          duration: 700,
          pitch: settingsRef.current.enable3D ? 42 : 0,
          bearing: 0,
          maxZoom: 14.5,
          padding: { top: 96, bottom: 200, left: 32, right: 32 },
        });
      }
      wasSplitActiveRef.current = true;
    } else {
      lastSplitFitSeqRef.current = -1;
      if (wasSplitActiveRef.current) {
        wasSplitActiveRef.current = false;
        const snap = controller.getSnapshot();
        if (
          snap &&
          tripRef.current &&
          !cityVeinsActiveRef.current &&
          !globeModeActiveRef.current &&
          !swarmActiveRef.current
        ) {
          updateActiveRouteTrail(map, snap, true);
          applyFrameToMap(snap);
          snapToActiveViewpoint(map, tripRef.current, true);
        }
      }
    }
  }, [
    splitActive,
    splitCompareMode,
    splitLeftGeoJson,
    splitFitBounds,
    splitFitSeq,
    effectiveBaseMapStyle,
    styleRevision,
    controller,
    updateActiveRouteTrail,
    applyFrameToMap,
    snapToActiveViewpoint,
  ]);

  // v4.3.0: Gentle Optional Orbital Auto-Rotation (`1.8°/sec` slow drift, pauses immediately on touch)
  useEffect(() => {
    const map = mapRef.current;
    if (
      !map ||
      !styleLoadedRef.current ||
      !globeModeActive ||
      !globeAutoSpin ||
      selectedGlobePin !== null ||
      activeDiveRef.current !== null
    ) {
      return;
    }

    let rafId: number | null = null;
    let lastPerf = performance.now();
    // Wait briefly for the 950ms entry easeTo before starting steady drift
    const spinStartAt = lastPerf + 980;

    const tick = (now: number) => {
      if (
        !globeModeActiveRef.current ||
        !globeAutoSpinRef.current ||
        selectedGlobePinRef.current !== null ||
        activeDiveRef.current !== null
      ) {
        return;
      }
      if (
        now >= spinStartAt &&
        document.visibilityState === 'visible' &&
        !map.isMoving()
      ) {
        const dtSec = Math.min(0.08, Math.max(0, (now - lastPerf) * 0.001));
        const cur = map.getCenter();
        let nextLng = cur.lng + 1.8 * dtSec;
        if (nextLng > 180) nextLng -= 360;
        if (nextLng < -180) nextLng += 360;
        map.jumpTo({ center: [nextLng, cur.lat] });
      }
      lastPerf = now;
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [globeModeActive, globeAutoSpin, selectedGlobePin, styleRevision]);

  // v4.3.0: Seamless 2-Phase Space-to-Street Orbital Dive (`executeOrbitalDive`)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleLoadedRef.current || !orbitalDiveRequest) return;
    if (orbitalDiveRequest.seq === lastDiveSeqRef.current) return;
    lastDiveSeqRef.current = orbitalDiveRequest.seq;

    const { trip: diveTrip, autoPlay } = orbitalDiveRequest;
    activeDiveRef.current?.cancel();
    activeDiveRef.current = null;
    entrySweepCancelRef.current?.();
    stagingCleanupRef.current?.();
    stagingCleanupRef.current = null;

    // Stage route GeoJSON immediately so street-level geometry & 3D buildings are ready at landing
    skipPreStagingForTripIdRef.current = diveTrip.id;
    lastStagedTripIdRef.current = diveTrip.id;
    exitedGlobeViaDiveRef.current = true;

    const prebaked = controller.getPrebakedRoute();
    const routeGeoJson =
      prebaked && prebaked.tripId === diveTrip.id ? prebaked.geojson : EMPTY_FC;
    const ghostSource = map.getSource('ghost-route') as
      | maplibregl.GeoJSONSource
      | undefined;
    ghostSource?.setData(routeGeoJson);
    const activeSource = map.getSource('active-route') as
      | maplibregl.GeoJSONSource
      | undefined;
    activeSource?.setData(routeGeoJson);

    for (const id of [
      'ghost-route-line',
      'chronomap-route-casing',
      'chronomap-route-glow',
      'chronomap-route-core',
      'chronomap-subway-portals',
      'chronomap-subway-portals-core',
      STOP_ANCHORS_LAYER_ID,
      STOP_ANCHOR_RINGS_LAYER_ID,
    ]) {
      if (map.getLayer(id)) {
        map.setLayoutProperty(id, 'visibility', 'visible');
      }
    }

    const diveHandle = executeOrbitalDive({
      map,
      trip: diveTrip,
      mapStyle: settingsRef.current.mapStyle,
      enable3D: settingsRef.current.enable3D,
      autoPlay,
      liveTemplates: liveTileTemplatesRef.current,
      onComplete: (info) => {
        activeDiveRef.current = null;
        const latestSnap = controller.getSnapshot();
        if (latestSnap) {
          const cam = springCamRef.current;
          cam.initialized = false;
          cam.transitionUntilMs = 0;
          updateActiveRouteTrail(map, latestSnap, true);
          applyFrameToMap(latestSnap);
        }
        onOrbitalDiveCompleteRef.current?.(info);
      },
      onCancel: () => {
        activeDiveRef.current = null;
        onOrbitalDiveCancelRef.current?.();
      },
    });
    activeDiveRef.current = diveHandle;
  }, [orbitalDiveRequest, controller, updateActiveRouteTrail, applyFrameToMap]);

  // Subscribe directly to 60fps RAF frames (zero React state re-renders)
  useEffect(() => {
    return controller.subscribeFrame((frame) => {
      applyFrameToMap(frame);
    });
  }, [controller, applyFrameToMap]);

  // Sync trip sources, custom WebGL2 layers & trigger Corridor Pre-Staging when Trip or Style loads
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleLoadedRef.current || styleRevision === 0) return;

    setInspectedVisit(null);

    if (!trip) {
      syncFlightArcLayer(map, null, controller, flightArcLayerRef.current);
      syncSpaceTimeCubeLayer(map, null, controller, spaceTimeCubeLayerRef.current, false);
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

      const portalSource = map.getSource('chronomap-subway-portals') as
        | maplibregl.GeoJSONSource
        | undefined;
      portalSource?.setData(EMPTY_FC);
      lastSubwayPortalsKeyRef.current = '';

      craftPoseScratchRef.current.visible = false;
      craftPoseScratchRef.current.ghostVisible = false;
      craft3dLayerRef.current.updatePose(craftPoseScratchRef.current, true);
      return;
    }

    // Register custom 3D flight arc WebGL layer ONLY if active trip contains a FLYING segment
    syncFlightArcLayer(map, trip, controller, flightArcLayerRef.current);
    syncSpaceTimeCubeLayer(
      map,
      trip,
      controller,
      spaceTimeCubeLayerRef.current,
      isProRef.current && settingsRef.current.graphics.spaceTimeCube
    );

    // Only run blocking Corridor Pre-Staging when loading a genuinely NEW trip/day
    // (skip blocking staging when trip is actively landing via 2-phase Orbital Dive).
    if (
      lastStagedTripIdRef.current !== trip.id &&
      skipPreStagingForTripIdRef.current !== trip.id &&
      !globeModeActiveRef.current
    ) {
      runCorridorPreStaging(
        map,
        trip,
        autoPlayRef.current,
        settingsRef.current.enable3D
          ? 'Staging 3D Corridor...'
          : 'Staging Route Corridor...'
      );
    } else {
      if (skipPreStagingForTripIdRef.current === trip.id) {
        skipPreStagingForTripIdRef.current = null;
      }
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

      lastTrailGradientKeyRef.current = '';
      solarSchedulerRef.current = createSolarSchedulerState();
      const latestSnap = controller.getSnapshot();
      if (latestSnap && !globeModeActiveRef.current && !activeDiveRef.current) {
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

      // Floating Memory Focus caption pill (reveals smoothly on focus, zero backdrop-filter overdraw)
      const captionEl = document.createElement('div');
      captionEl.className =
        'absolute bottom-[118px] left-1/2 px-2 py-0.5 rounded-md bg-[#090e18]/90 border border-white/[0.14] text-[9px] font-mono text-slate-100 whitespace-nowrap shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_8px_22px_rgba(0,0,0,0.48)] pointer-events-none transition-all duration-300';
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

  // Sync Native GPU 3D Rooftop Stop Labels (ONLY on day load, rename, category edit, or 2D/3D toggle — NEVER in RAF)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleLoadedRef.current || styleRevision === 0) return;

    const showLabels =
      isPro &&
      settings.graphics.stopDioramas3D &&
      !cinemaMode &&
      !cropGuide &&
      Boolean(trip);

    stopLabelsManagerRef.current.syncTripStops(map, trip, {
      nicknames,
      placeCategories: placeCategories ?? {},
      geocodeCache,
      enable3D: settings.enable3D,
      showLabels,
      showAnchors: Boolean(trip) && !cinemaMode && !cropGuide,
    });
    const snap = controller.getSnapshot();
    const initialFocusedId =
      trip && snap
        ? resolveFocusedStopVisitId(
            trip.visits,
            snap.lat,
            snap.lng,
            snap.activeVisit?.id ?? null,
            inspectedVisitRef.current?.id ?? null
          )
        : inspectedVisitRef.current?.id ?? null;
    stopLabelsManagerRef.current.setFocusedStopId(map, initialFocusedId, true);
  }, [
    trip,
    nicknames,
    placeCategories,
    geocodeCache,
    isPro,
    settings.graphics.stopDioramas3D,
    settings.enable3D,
    cinemaMode,
    cropGuide,
    styleRevision,
    controller,
  ]);

  const prefetchAbortRef = useRef<AbortController | null>(null);

  const renewPrefetchAbortSignal = useCallback((): AbortSignal => {
    prefetchAbortRef.current?.abort();
    const next = new AbortController();
    prefetchAbortRef.current = next;
    return next.signal;
  }, []);

  // Abort stale lookahead/mode tile prefetches immediately on day or spatial-mode switch
  useEffect(() => {
    renewPrefetchAbortSignal();
    return () => {
      prefetchAbortRef.current?.abort();
      prefetchAbortRef.current = null;
    };
  }, [
    trip?.id,
    cityVeinsActive,
    globeModeActive,
    swarmActive,
    splitActive,
    renewPrefetchAbortSignal,
  ]);

  // Report StopInspectorPopover & City Veins hub chip open state to App back-navigation stack
  useEffect(() => {
    onInspectorStateChange?.({
      stopInspectorOpen: inspectedVisit !== null,
      veinsHubOpen: inspectedHub !== null,
    });
  }, [inspectedVisit, inspectedHub, onInspectorStateChange]);

  const prevCloseInspectorNonceRef = useRef(closeInspectorNonce);
  useEffect(() => {
    if (prevCloseInspectorNonceRef.current !== closeInspectorNonce) {
      prevCloseInspectorNonceRef.current = closeInspectorNonce;
      if (inspectedVisit !== null) {
        setInspectedVisit(null);
      } else if (inspectedHub !== null) {
        setInspectedHub(null);
      }
    }
  }, [closeInspectorNonce, inspectedVisit, inspectedHub]);

  // Immediately focus/unfocus the single floating stop pill when user taps/closes StopInspectorPopover
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleLoadedRef.current) return;
    const activeTrip = tripRef.current;
    const snap = controller.getSnapshot();
    const nextFocused = inspectedVisit
      ? inspectedVisit.id
      : activeTrip && snap
        ? resolveFocusedStopVisitId(
            activeTrip.visits,
            snap.lat,
            snap.lng,
            snap.activeVisit?.id ?? null,
            null
          )
        : null;
    stopLabelsManagerRef.current.setFocusedStopId(map, nextFocused);
  }, [inspectedVisit, controller]);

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
      // Ignore taps that hit a GPU 3D stop badge (opened StopInspectorPopover)
      if (performance.now() - stopClickTimestampRef.current < 160) return;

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
      const prevStyle = appliedStyleIdRef.current;
      if (prevStyle === targetStyle && styleLoadedRef.current) {
        return;
      }
      appliedStyleIdRef.current = targetStyle;
      // Avoid tearing down WebGL SourceCache when switching between unified OpenFreeMap modes
      if (styleLoadedRef.current && isSameBaseStyleGroup(prevStyle, targetStyle)) {
        solarSchedulerRef.current = createSolarSchedulerState();
        lastAppliedSeasonPaintKeyRef.current = '';
        lastTrailGradientKeyRef.current = '';
        return;
      }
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

        // Pre-cache all Director camera keyframe viewpoints before reel recording starts
        if (options.keyframeViewpoints && options.keyframeViewpoints.length > 0) {
          const liveTemplates = await waitForResolvedStyleTileTemplates(map, 1200, signal);
          await precacheCorridorTiles(
            options.keyframeViewpoints.map((v) => ({ lat: v.lat, lng: v.lng })),
            targetStyle,
            undefined,
            {
              bounds,
              map,
              styleSources: map.getStyle()?.sources as
                | Record<string, unknown>
                | undefined,
              liveTemplates,
              keyframeViewpoints: options.keyframeViewpoints,
              timeoutMs: Math.min(2000, options.timeoutMs ?? 2500),
              signal,
            }
          );
          if (signal?.aborted) return;
        }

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

        // DJI Bezier Director Path: exported 9:16 / 16:9 reels follow the exact same spline
        if (
          (cameraConfig.useDirectorPath || cameraConfig.rig === 'DIRECTOR_SPLINE') &&
          cameraConfig.directorKeyframes &&
          cameraConfig.directorKeyframes.length >= 2
        ) {
          let cached = renderSplineCacheRef.current;
          if (!cached || cached.keyframes !== cameraConfig.directorKeyframes) {
            cached = {
              keyframes: cameraConfig.directorKeyframes,
              spline: compileCameraSpline(cameraConfig.directorKeyframes),
            };
            renderSplineCacheRef.current = cached;
          }
          const pose = directorPoseRef.current;
          const videoSec = u * (cameraConfig.durationSeconds ?? 15);
          // First evaluate base orbit rate, then apply deterministic cumulative orbit spin
          evaluateCameraSplineInPlace(cached.spline, progress, 0, pose);
          const orbitSpinDeg = pose.orbitDegPerSec * videoSec;
          evaluateCameraSplineInPlace(cached.spline, progress, orbitSpinDeg, pose);

          map.jumpTo({
            center: [pose.lng, pose.lat],
            zoom: pose.zoom,
            pitch: cameraConfig.enable3D ? pose.pitch : 0,
            bearing: pose.bearing,
          });
          await waitForWebGLPaintFlush(map, 110);
          return frame;
        }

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

        solarSchedulerRef.current = createSolarSchedulerState();
        lastTrailProgressRef.current = -1;
        lastTrailPaintTimeMsRef.current = 0;
        lastTrailMetaRef.current = '';
        lastTrailGradientKeyRef.current = '';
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

  const spaceBg =
    Boolean(settings.globeProjection ?? true) || globeModeActive
      ? getGlobeAtmosphereSpec(settings.mapStyle).spaceColor
      : '#080B12';

  return (
    <div className="relative w-full h-full" style={{ backgroundColor: spaceBg }}>
      <div
        ref={containerRef}
        className="w-full h-full"
        style={{ backgroundColor: spaceBg }}
      />

      {/* 1-Tap City Veins Hub Info Chip (compact, calm obsidian, safe below top HUD) */}
      {cityVeinsActive && inspectedHub && (
        <div
          className="fixed left-1/2 -translate-x-1/2 z-20 pointer-events-auto max-w-[90vw] px-3.5 py-2 rounded-[12px] flex items-center gap-2.5 animate-sheet-up"
          style={{
            top: 'calc(env(safe-area-inset-top, 28px) + 60px)',
            backgroundColor: 'rgba(17, 19, 23, 0.94)',
            border: '1px solid rgba(255, 255, 255, 0.12)',
            boxShadow: '0 12px 28px rgba(0, 0, 0, 0.52)',
          }}
          role="status"
          aria-live="polite"
        >
          <span
            className="w-2 h-2 rounded-full bg-[#FDEFD4] shrink-0"
            aria-hidden="true"
          />
          <div className="text-[12px] text-[#F4F5F7] truncate tabular-nums">
            <span className="font-medium">{inspectedHub.name}</span>
            <span className="text-[#6B7280] mx-1.5">·</span>
            <span className="text-[#D1D5DB]">
              {inspectedHub.visits}{' '}
              {inspectedHub.visits === 1 ? 'visit' : 'visits'}
            </span>
            <span className="text-[#6B7280] mx-1.5">·</span>
            <span className="font-mono text-[#9CA3AF]">
              Peak {String(inspectedHub.peakHour).padStart(2, '0')}:00
            </span>
          </div>
          <button
            type="button"
            onClick={() => setInspectedHub(null)}
            className="w-8 h-8 -mr-1 rounded-[8px] flex items-center justify-center text-[#9CA3AF] hover:text-[#F4F5F7] hover:bg-[#21252C] transition-colors shrink-0"
            aria-label="Close hub details"
          >
            <X className="w-3.5 h-3.5" strokeWidth={1.5} />
          </button>
        </div>
      )}

      {/* 1-Tap Native Stop Inspector Popover (lazy-loaded ONLY when a stop is tapped) */}
      {inspectedVisit && (
        <Suspense fallback={null}>
          <StopInspectorPopover
            visit={inspectedVisit}
            nicknames={nicknames}
            placeCategories={placeCategories ?? {}}
            geocodeCache={geocodeCache}
            onClose={() => setInspectedVisit(null)}
            onSavePlaceCustomization={(lat, lng, nickname, category) => {
              onSavePlaceCustomization?.(lat, lng, nickname, category);
            }}
            onSeekToVisit={(visit) => {
              controller.seekToTime(visit.startTimeMs);
            }}
          />
        </Suspense>
      )}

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
            <div className="absolute top-2.5 left-1/2 -translate-x-1/2 px-2.5 py-0.5 rounded-full bg-[#0F1115]/92 border border-white/[0.12] text-[10px] font-mono tabular-nums text-[#D1D5DB] whitespace-nowrap flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-rose-400" />
              <span>
                Safe Zone · {cropGuide.aspectRatio} · {cropDimensionsLabel}
              </span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
