import { useEffect, useRef } from 'react';
import * as maplibregl from 'maplibre-gl';
import { GripVertical } from 'lucide-react';
import type { MapStyleId, SplitCompareMode } from '../types/timeline';
import {
  buildCityVeinsLineColorExpression,
  isCityVeinsLightStyle,
} from '../engine/cityVeinsPulseLayer';
import {
  applySolarAtmospherePaletteToMap,
  buildHeightGradedBuildingColorExpression,
  buildSolid3DBuildingBaseExpression,
  buildSolid3DBuildingHeightExpression,
  computeSolarAtmospherePalette,
  inspectUnifiedStyleLayers,
  type UnifiedBaseLayerRegistry,
} from '../engine/solarAtmosphere';
import {
  clampSplitPct,
  SPLIT_DEFAULT_PCT,
  SPLIT_RIGHT_ROUTE_LAYER_ID,
  SPLIT_RIGHT_ROUTE_SOURCE_ID,
} from '../engine/splitWipeEngine';
import { triggerOvertakePulse } from '../utils/haptics';
import {
  BUILDING_3D_SOLID_OPACITY,
  BUILDING_3D_SOURCE_MINZOOM,
  DEFAULT_BUILDING_3D_MIN_ZOOM,
} from '../utils/settings';
import {
  CHRONOMAP_PROTOCOL_PREFIX,
  enforceOpenFreeMapVectorMaxZoom,
  isCacheableTileUrl,
  OPENFREEMAP_VECTOR_MAXZOOM,
  rewriteStyleSourcesToChronomapProtocol,
  toChronomapProtocolUrl,
} from '../utils/tileCache';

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
      paint: { 'background-color': '#0B1320' },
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
      paint: { 'raster-opacity': 0.88 },
    },
  ],
};

const EMPTY_FC: GeoJSON.FeatureCollection = {
  type: 'FeatureCollection',
  features: [],
};

function getSecondaryStyleSource(
  mapStyle: MapStyleId
): string | maplibregl.StyleSpecification {
  return mapStyle === 'SATELLITE'
    ? SATELLITE_HYBRID_STYLE
    : UNIFIED_OPENFREEMAP_STYLE;
}

/**
 * Lean mobile GPU options builder for the secondary Split-Screen Wipe map:
 * - `pixelRatio: Math.min(dpr, 1.35)`
 * - `antialias: false`
 * - `maxTileCacheSize: 2000`
 * - `fadeDuration: 0`
 * - `interactive: false`
 * - Rewrites cacheable tile URLs to `chronomap://` (shares global `RAM_TILE_LRU`).
 */
export function buildSecondarySplitMapOptions(
  container: HTMLElement,
  rightStyle: MapStyleId,
  initialCamera: {
    center: [number, number];
    zoom: number;
    bearing: number;
    pitch: number;
  },
  devicePixelRatio = 1.5
): maplibregl.MapOptions {
  const safeDpr =
    Number.isFinite(devicePixelRatio) && devicePixelRatio > 0
      ? devicePixelRatio
      : 1;
  return {
    container,
    style: getSecondaryStyleSource(rightStyle),
    center: initialCamera.center,
    zoom: initialCamera.zoom,
    bearing: initialCamera.bearing,
    pitch: initialCamera.pitch,
    maxPitch: 68,
    fadeDuration: 0,
    interactive: false,
    pixelRatio: Math.min(safeDpr, 1.35),
    antialias: false,
    canvasContextAttributes: {
      antialias: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    },
    cancelPendingTileRequestsWhileZooming: false,
    refreshExpiredTiles: false,
    renderWorldCopies: false,
    maxTileCacheSize: 2000,
    maxTileCacheZoomLevels: 15,
    attributionControl: false,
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
  } as maplibregl.MapOptions;
}

/**
 * Guaranteed WebGL cleanup helper: unregisters primary map `'move'` listener
 * and invokes `compareMap.remove()`.
 */
export function disposeSplitCompareMap(
  primaryMap: Pick<maplibregl.Map, 'off'> | null | undefined,
  moveHandler: (() => void) | null | undefined,
  compareMap: Pick<maplibregl.Map, 'remove'> | null | undefined
): void {
  if (primaryMap && moveHandler) {
    try {
      primaryMap.off('move', moveHandler);
    } catch {
      // Ignore already-disposed primary map
    }
  }
  if (compareMap) {
    try {
      compareMap.remove();
    } catch {
      // Ignore WebGL removal errors in headless environments
    }
  }
}

export interface SplitWipeOverlayProps {
  primaryMap: maplibregl.Map | null;
  compareMode: SplitCompareMode;
  rightStyle: MapStyleId;
  rightGeoJson: GeoJSON.FeatureCollection;
  enable3D: boolean;
  building3dMinZoom?: number;
  solarElevationDeg: number;
  solarAzimuthDeg: number;
  nightIntensity: number;
  splitPct: number;
  onCommitSplitPct: (pct: number) => void;
  leftBadgeLabel: string;
  rightBadgeLabel: string;
  leftDotColor?: string;
  rightDotColor?: string;
}

/**
 * Live 120fps Split-Screen Wipe Overlay:
 * - Strictly lazy-mounted ONLY while `spatialMode === 'split'`.
 * - Secondary map uses `pointer-events: none` so 100% of pan/zoom/rotate/pitch
 *   gestures go directly to the primary map, mirrored via `primaryMap.on('move')`
 *   -> `compareMap.jumpTo(...)` with 0ms offset.
 * - Draggable divider updates `clipPath` and `translate3d(...)` directly on DOM
 *   refs with zero React re-renders during drag.
 */
export function SplitWipeOverlay({
  primaryMap,
  compareMode,
  rightStyle,
  rightGeoJson,
  enable3D,
  building3dMinZoom = DEFAULT_BUILDING_3D_MIN_ZOOM,
  solarElevationDeg,
  solarAzimuthDeg,
  nightIntensity,
  splitPct,
  onCommitSplitPct,
  leftBadgeLabel,
  rightBadgeLabel,
  leftDotColor,
  rightDotColor,
}: SplitWipeOverlayProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const overlayClipRef = useRef<HTMLDivElement>(null);
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const dividerRef = useRef<HTMLDivElement>(null);
  const leftBadgeRef = useRef<HTMLDivElement>(null);
  const rightBadgeRef = useRef<HTMLDivElement>(null);

  const compareMapRef = useRef<maplibregl.Map | null>(null);
  const styleLoadedRef = useRef(false);
  const appliedBaseGroupRef = useRef<'SAT' | 'VEC' | null>(null);
  const unifiedRegRef = useRef<UnifiedBaseLayerRegistry | null>(null);

  const livePctRef = useRef<number>(clampSplitPct(splitPct));
  const draggingPointerIdRef = useRef<number | null>(null);
  const prevSideOfCenterRef = useRef<number>(
    livePctRef.current < 50 ? -1 : livePctRef.current > 50 ? 1 : 0
  );

  // Latest props refs for style.load setup without remounting secondary map
  const rightStyleRef = useRef(rightStyle);
  rightStyleRef.current = rightStyle;
  const compareModeRef = useRef(compareMode);
  compareModeRef.current = compareMode;
  const rightGeoJsonRef = useRef(rightGeoJson);
  rightGeoJsonRef.current = rightGeoJson;
  const enable3DRef = useRef(enable3D);
  enable3DRef.current = enable3D;
  const building3dMinZoomRef = useRef(building3dMinZoom);
  building3dMinZoomRef.current = building3dMinZoom;
  const solarElevRef = useRef(solarElevationDeg);
  solarElevRef.current = solarElevationDeg;
  const solarAzRef = useRef(solarAzimuthDeg);
  solarAzRef.current = solarAzimuthDeg;
  const nightIntensityRef = useRef(nightIntensity);
  nightIntensityRef.current = nightIntensity;

  // Apply clip-path & translate3d directly to DOM refs (zero React re-renders)
  const applyDividerPositionDom = (pct: number) => {
    const clamped = clampSplitPct(pct);
    livePctRef.current = clamped;

    if (overlayClipRef.current) {
      overlayClipRef.current.style.clipPath = `inset(0 0 0 ${clamped.toFixed(3)}%)`;
    }
    if (dividerRef.current) {
      const width =
        rootRef.current?.clientWidth ||
        (typeof window !== 'undefined' ? window.innerWidth : 390);
      const xPx = (clamped / 100) * width;
      dividerRef.current.style.transform = `translate3d(${xPx.toFixed(2)}px, 0, 0)`;
    }
    if (leftBadgeRef.current) {
      leftBadgeRef.current.style.opacity = clamped < 18 ? '0.28' : '1';
    }
    if (rightBadgeRef.current) {
      rightBadgeRef.current.style.opacity = clamped > 82 ? '0.28' : '1';
    }
  };

  // Sync external splitPct updates (e.g. 50/50 recenter) & viewport resize
  useEffect(() => {
    applyDividerPositionDom(splitPct);
    prevSideOfCenterRef.current =
      splitPct < 50 ? -1 : splitPct > 50 ? 1 : 0;

    const onResize = () => applyDividerPositionDom(livePctRef.current);
    window.addEventListener('resize', onResize, { passive: true });
    return () => window.removeEventListener('resize', onResize);
  }, [splitPct]);

  // Configure secondary map layers & visual palette (ZERO offscreen FBOs, sharp solid 3D buildings)
  const applySecondaryVisualsAndData = (map: maplibregl.Map) => {
    if (!styleLoadedRef.current) return;
    const styleId = rightStyleRef.current;
    const mode = compareModeRef.current;
    const is3D = enable3DRef.current;
    const minZ = building3dMinZoomRef.current;
    const reg = unifiedRegRef.current ?? inspectUnifiedStyleLayers(map);
    unifiedRegRef.current = reg;

    // Ensure chronomap:// tile protocol & OpenFreeMap maxzoom: 14 + sparse: true
    rewriteStyleSourcesToChronomapProtocol(map);
    enforceOpenFreeMapVectorMaxZoom(map, OPENFREEMAP_VECTOR_MAXZOOM);

    const hasOpenMapTiles = Boolean(map.getSource('openmaptiles'));
    const vectorSourceId = hasOpenMapTiles ? 'openmaptiles' : 'openfreemap-3d';
    if (!hasOpenMapTiles && !map.getSource('openfreemap-3d')) {
      try {
        map.addSource('openfreemap-3d', {
          type: 'vector',
          url: 'https://tiles.openfreemap.org/planet',
          maxzoom: OPENFREEMAP_VECTOR_MAXZOOM,
          sparse: true,
        });
      } catch {
        // Ignore if source already exists
      }
    }

    const palette = computeSolarAtmospherePalette({
      mapStyle: styleId,
      solarElevationDeg: solarElevRef.current,
      solarAzimuthDeg: solarAzRef.current,
      nightIntensity: nightIntensityRef.current,
    });

    if (!map.getLayer('chronomap-solar-veil')) {
      try {
        map.addLayer(
          {
            id: 'chronomap-solar-veil',
            type: 'background',
            paint: { 'background-color': '#040711', 'background-opacity': 0 },
          },
          reg.firstOverlayLayerId
        );
      } catch {
        // Ignore layer ordering fallback
      }
    }

    // Sharp solid 3D buildings (zero rounded corners, zero FBOs)
    if (!map.getLayer('chronomap-3d-buildings')) {
      try {
        map.addLayer({
          id: 'chronomap-3d-buildings',
          type: 'fill-extrusion',
          source: vectorSourceId,
          'source-layer': 'building',
          minzoom: BUILDING_3D_SOURCE_MINZOOM,
          layout: { visibility: is3D ? 'visible' : 'none' },
          paint: {
            'fill-extrusion-color': buildHeightGradedBuildingColorExpression(
              palette.buildingColors
            ),
            'fill-extrusion-height': buildSolid3DBuildingHeightExpression(minZ),
            'fill-extrusion-base': buildSolid3DBuildingBaseExpression(minZ),
            'fill-extrusion-opacity': BUILDING_3D_SOLID_OPACITY,
          },
        });
      } catch {
        // Ignore if building source-layer is unavailable
      }
    } else {
      try {
        map.setLayoutProperty(
          'chronomap-3d-buildings',
          'visibility',
          is3D ? 'visible' : 'none'
        );
      } catch {
        // Ignore
      }
    }

    applySolarAtmospherePaletteToMap(map, palette, reg, {
      waterReflections: false,
      enable3D: is3D,
      applyPoiVisibility: true,
      globeProjection: false,
    });

    // Static Right Route / Era Arterial Layer (standard line layer, ZERO FBO blend/opacity)
    const data = rightGeoJsonRef.current ?? EMPTY_FC;
    const existingSrc = map.getSource(SPLIT_RIGHT_ROUTE_SOURCE_ID) as
      | maplibregl.GeoJSONSource
      | undefined;
    if (!existingSrc) {
      map.addSource(SPLIT_RIGHT_ROUTE_SOURCE_ID, {
        type: 'geojson',
        data,
      });
    } else {
      existingSrc.setData(data);
    }

    const isLight = isCityVeinsLightStyle(styleId, palette.darkness);
    const lineColorExpr: maplibregl.ExpressionSpecification | string =
      mode === 'eras'
        ? buildCityVeinsLineColorExpression(isLight)
        : (['coalesce', ['get', 'routeColor'], '#F59E0B'] as maplibregl.ExpressionSpecification);

    const lineWidthExpr: maplibregl.ExpressionSpecification | number =
      mode === 'eras'
        ? ([
            'interpolate',
            ['linear'],
            ['coalesce', ['get', 'weight'], 0.4],
            0.08,
            1.4,
            1.0,
            4.2,
          ] as maplibregl.ExpressionSpecification)
        : 4.2;

    const lineOpacityExpr: maplibregl.ExpressionSpecification | number =
      mode === 'eras'
        ? ([
            'interpolate',
            ['linear'],
            ['coalesce', ['get', 'weight'], 0.4],
            0.08,
            0.42,
            1.0,
            0.94,
          ] as maplibregl.ExpressionSpecification)
        : 0.94;

    if (!map.getLayer(SPLIT_RIGHT_ROUTE_LAYER_ID)) {
      map.addLayer({
        id: SPLIT_RIGHT_ROUTE_LAYER_ID,
        type: 'line',
        source: SPLIT_RIGHT_ROUTE_SOURCE_ID,
        layout: {
          'line-cap': 'round',
          'line-join': 'round',
        },
        paint: {
          'line-color': lineColorExpr,
          'line-width': lineWidthExpr,
          'line-opacity': lineOpacityExpr,
        },
      });
    } else {
      map.setPaintProperty(SPLIT_RIGHT_ROUTE_LAYER_ID, 'line-color', lineColorExpr);
      map.setPaintProperty(SPLIT_RIGHT_ROUTE_LAYER_ID, 'line-width', lineWidthExpr);
      map.setPaintProperty(SPLIT_RIGHT_ROUTE_LAYER_ID, 'line-opacity', lineOpacityExpr);
    }
  };

  // Lazy-mount secondary MapLibre GL JS v6 instance & lock camera to primary map
  useEffect(() => {
    const container = mapContainerRef.current;
    if (!container || !primaryMap) return;

    const center = primaryMap.getCenter();
    const initialCamera = {
      center: [center.lng, center.lat] as [number, number],
      zoom: primaryMap.getZoom(),
      bearing: primaryMap.getBearing(),
      pitch: primaryMap.getPitch(),
    };

    const rawDpr =
      typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio)
        ? window.devicePixelRatio
        : 1.35;

    const compareMap = new maplibregl.Map(
      buildSecondarySplitMapOptions(
        container,
        rightStyleRef.current,
        initialCamera,
        rawDpr
      )
    );
    compareMapRef.current = compareMap;
    styleLoadedRef.current = false;
    appliedBaseGroupRef.current =
      rightStyleRef.current === 'SATELLITE' ? 'SAT' : 'VEC';

    const onStyleLoad = () => {
      styleLoadedRef.current = true;
      unifiedRegRef.current = inspectUnifiedStyleLayers(compareMap);
      applySecondaryVisualsAndData(compareMap);
      // Re-sync camera immediately after style loads
      const c = primaryMap.getCenter();
      compareMap.jumpTo({
        center: [c.lng, c.lat],
        zoom: primaryMap.getZoom(),
        bearing: primaryMap.getBearing(),
        pitch: primaryMap.getPitch(),
      });
    };

    compareMap.on('style.load', onStyleLoad);

    const syncCamera = () => {
      const c = primaryMap.getCenter();
      compareMap.jumpTo({
        center: [c.lng, c.lat],
        zoom: primaryMap.getZoom(),
        bearing: primaryMap.getBearing(),
        pitch: primaryMap.getPitch(),
      });
    };
    const syncResize = () => {
      try {
        compareMap.resize();
        syncCamera();
      } catch {
        // Ignore disposed map resize
      }
    };
    primaryMap.on('move', syncCamera);
    primaryMap.on('resize', syncResize);

    return () => {
      styleLoadedRef.current = false;
      compareMap.off('style.load', onStyleLoad);
      try {
        primaryMap.off('resize', syncResize);
      } catch {
        // Ignore already-disposed primary map
      }
      disposeSplitCompareMap(primaryMap, syncCamera, compareMap);
      compareMapRef.current = null;
      unifiedRegRef.current = null;
    };
  }, [primaryMap]);

  // Update secondary map style / palette / static GeoJSON when compare props change
  useEffect(() => {
    const compareMap = compareMapRef.current;
    if (!compareMap) return;

    const nextGroup: 'SAT' | 'VEC' = rightStyle === 'SATELLITE' ? 'SAT' : 'VEC';
    if (appliedBaseGroupRef.current !== nextGroup) {
      appliedBaseGroupRef.current = nextGroup;
      styleLoadedRef.current = false;
      unifiedRegRef.current = null;
      compareMap.setStyle(getSecondaryStyleSource(rightStyle));
      return;
    }

    if (styleLoadedRef.current) {
      applySecondaryVisualsAndData(compareMap);
    }
  }, [
    rightStyle,
    compareMode,
    rightGeoJson,
    enable3D,
    building3dMinZoom,
    solarElevationDeg,
    solarAzimuthDeg,
    nightIntensity,
  ]);

  // 120fps ref-driven pointer drag handlers (ZERO React state updates while dragging)
  const updateFromClientX = (clientX: number) => {
    const root = rootRef.current;
    const width = root?.clientWidth || window.innerWidth || 1;
    const left = root?.getBoundingClientRect().left ?? 0;
    const rawPct = ((clientX - left) / Math.max(1, width)) * 100;
    const clamped = clampSplitPct(rawPct);

    // Subtle haptic detent as divider crosses 50%
    const nextSide = clamped < 50 ? -1 : clamped > 50 ? 1 : 0;
    if (
      prevSideOfCenterRef.current !== 0 &&
      nextSide !== 0 &&
      prevSideOfCenterRef.current !== nextSide
    ) {
      triggerOvertakePulse();
    }
    if (nextSide !== 0) {
      prevSideOfCenterRef.current = nextSide;
    }

    applyDividerPositionDom(clamped);
  };

  const handleDividerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    draggingPointerIdRef.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events
    }
    updateFromClientX(e.clientX);
  };

  const handleDividerPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingPointerIdRef.current !== e.pointerId) return;
    e.stopPropagation();
    updateFromClientX(e.clientX);
  };

  const handleDividerPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingPointerIdRef.current !== e.pointerId) return;
    e.stopPropagation();
    draggingPointerIdRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events
    }
    onCommitSplitPct(livePctRef.current);
  };

  const initialClip = `inset(0 0 0 ${clampSplitPct(splitPct ?? SPLIT_DEFAULT_PCT)}%)`;

  return (
    <div
      ref={rootRef}
      className="fixed inset-0 z-10 pointer-events-none select-none overflow-hidden"
      aria-label="Live Split-Screen Comparison Overlay"
    >
      {/* Clipped Secondary Map Pane (pointer-events: none -> 100% gestures go to primary map) */}
      <div
        ref={overlayClipRef}
        className="absolute inset-0 pointer-events-none"
        style={{ clipPath: initialClip, willChange: 'clip-path' }}
      >
        <div
          ref={mapContainerRef}
          className="w-full h-full pointer-events-none"
        />
      </div>

      {/* Minimal Floating Left / Right Side Badges (Solid obsidian surface, safe below top HUD) */}
      <div
        className="fixed left-3 right-3 sm:left-4 sm:right-4 flex items-center justify-between gap-2 pointer-events-none"
        style={{ top: 'calc(env(safe-area-inset-top, 28px) + 60px)' }}
      >
        <div
          ref={leftBadgeRef}
          className="h-7 px-2.5 rounded-[9px] flex items-center gap-1.5 text-[11px] font-medium text-[#F4F5F7] tabular-nums max-w-[44vw] transition-opacity duration-150"
          style={{
            backgroundColor: 'rgba(17, 19, 23, 0.90)',
            border: '1px solid rgba(255, 255, 255, 0.10)',
          }}
        >
          {leftDotColor && (
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{ backgroundColor: leftDotColor }}
              aria-hidden="true"
            />
          )}
          <span className="truncate">{leftBadgeLabel}</span>
        </div>

        <div
          ref={rightBadgeRef}
          className="h-7 px-2.5 rounded-[9px] flex items-center gap-1.5 text-[11px] font-medium text-[#F4F5F7] tabular-nums max-w-[44vw] transition-opacity duration-150"
          style={{
            backgroundColor: 'rgba(17, 19, 23, 0.90)',
            border: '1px solid rgba(255, 255, 255, 0.10)',
          }}
        >
          {rightDotColor && (
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{ backgroundColor: rightDotColor }}
              aria-hidden="true"
            />
          )}
          <span className="truncate">{rightBadgeLabel}</span>
        </div>
      </div>

      {/* 120fps Ref-Driven Vertical Hairline & 44px Tactile Obsidian Handle */}
      <div
        ref={dividerRef}
        className="absolute top-0 bottom-0 left-0 pointer-events-none"
        style={{
          willChange: 'transform',
        }}
      >
        {/* 1.5px Alabaster Vertical Hairline */}
        <div
          className="absolute top-0 bottom-0 -left-[0.75px] w-[1.5px] pointer-events-none"
          style={{ backgroundColor: 'rgba(244, 245, 247, 0.72)' }}
          aria-hidden="true"
        />

        {/* Centered 44px Tactile Obsidian Circular Handle */}
        <div
          onPointerDown={handleDividerPointerDown}
          onPointerMove={handleDividerPointerMove}
          onPointerUp={handleDividerPointerUp}
          onPointerCancel={handleDividerPointerUp}
          onDoubleClick={(e) => {
            e.stopPropagation();
            applyDividerPositionDom(SPLIT_DEFAULT_PCT);
            onCommitSplitPct(SPLIT_DEFAULT_PCT);
          }}
          role="slider"
          aria-label="Split-Screen Wipe Divider"
          aria-valuemin={6}
          aria-valuemax={94}
          aria-valuenow={Math.round(splitPct)}
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft') {
              e.preventDefault();
              const next = clampSplitPct(livePctRef.current - 4);
              applyDividerPositionDom(next);
              onCommitSplitPct(next);
            } else if (e.key === 'ArrowRight') {
              e.preventDefault();
              const next = clampSplitPct(livePctRef.current + 4);
              applyDividerPositionDom(next);
              onCommitSplitPct(next);
            }
          }}
          className="pointer-events-auto touch-none cursor-ew-resize absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-[44px] h-[44px] rounded-full flex items-center justify-center active:scale-[0.94] transition-transform"
          style={{
            backgroundColor: '#111317',
            border: '1.5px solid rgba(244, 245, 247, 0.78)',
            boxShadow: '0 8px 24px rgba(0, 0, 0, 0.56)',
          }}
          title="Drag to wipe left or right"
        >
          <GripVertical
            className="w-4 h-4 text-[#F4F5F7]"
            strokeWidth={1.5}
          />
        </div>
      </div>
    </div>
  );
}
