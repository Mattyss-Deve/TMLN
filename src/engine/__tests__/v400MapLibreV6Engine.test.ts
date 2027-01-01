import { describe, expect, it, vi } from 'vitest';
import type { PlaceVisit, Trip } from '../../types/timeline';
import { APP_VERSION } from '../../utils/settings';
import {
  CHRONOMAP_PROTOCOL_PREFIX,
  createChronomapProtocolHandler,
  enforceOpenFreeMapVectorMaxZoom,
  OPENFREEMAP_VECTOR_MAXZOOM,
} from '../../utils/tileCache';
import {
  ALL_CRAFT_ARCHETYPES,
  bakeCraftSpritePixels,
  computeCraftScaleMeters,
  computeSunDirectionVecInPlace,
  CRAFT_3D_LAYER_ID,
  CRAFT_SPRITE_SIZE,
  Craft3DWebGLLayer,
  multiplyMat4InPlace,
  resolveCraftArchetype,
  writeCraftModelMatrixInPlace,
} from '../craft3dLayer';
import {
  bakeStopPillSprite,
  buildStopHeightOffsetExpression,
  buildStopsGeoJsonAndSpecs,
  DEFAULT_STOP_ROOFTOP_HEIGHT_M,
  estimateStopPillDimensions,
  parseFeaturePropertySafe,
  STOP_ANCHORS_LAYER_ID,
  STOP_LABELS_LAYER_ID,
  STOP_LABELS_SOURCE_ID,
  STOP_SPRITE_PIXEL_RATIO,
  StopLabelsManager,
} from '../stopLabelsLayer';

function makeSyntheticTrip(id: string, visits: PlaceVisit[]): Trip {
  return {
    id,
    dateKey: '2026-06-15',
    title: 'Prague Metro & River Loop',
    startTimeMs: 1781510400000,
    endTimeMs: 1781524800000,
    durationMs: 14_400_000,
    distanceM: 12_400,
    modes: ['WALKING', 'TRANSIT', 'DRIVING'],
    waypoints: [
      {
        lat: 50.0875,
        lng: 14.4213,
        timestampMs: 1781510400000,
        mode: 'WALKING',
        speedKmh: 4.5,
        bearing: 90,
        cumulativeDistanceM: 0,
      },
      {
        lat: 50.0912,
        lng: 14.4321,
        timestampMs: 1781524800000,
        mode: 'DRIVING',
        speedKmh: 38,
        bearing: 90,
        cumulativeDistanceM: 12_400,
      },
    ],
    segments: [],
    visits,
    bounds: [
      [14.41, 50.08],
      [14.45, 50.10],
    ],
  };
}

describe('ChronoMap v4.0.0+ — WebGL2 Craft Renderer (`craft3dLayer`)', () => {
  it('bakes valid 256x256 HiDPI sculpted craft sprites and maps all 5 transport archetypes', () => {
    expect(APP_VERSION).toBe('v5.0.0');
    expect(CRAFT_3D_LAYER_ID).toBe('chronomap-3d-crafts');
    expect(ALL_CRAFT_ARCHETYPES).toEqual([
      'BEACON',
      'TRANSIT',
      'RAIL',
      'SUBWAY',
      'AIRCRAFT',
    ]);

    for (const archetype of ALL_CRAFT_ARCHETYPES) {
      const sprite = bakeCraftSpritePixels(archetype);
      expect(sprite.kind).toBe(archetype);
      expect(sprite.width).toBe(CRAFT_SPRITE_SIZE);
      expect(sprite.height).toBe(CRAFT_SPRITE_SIZE);
      expect(sprite.data.length).toBe(CRAFT_SPRITE_SIZE * CRAFT_SPRITE_SIZE * 4);
    }

    // Mode + subtype archetype mapping
    expect(resolveCraftArchetype('WALKING', 'WALKING', false, true)).toBe('BEACON');
    expect(resolveCraftArchetype('WALKING', 'RUNNING', false, true)).toBe('BEACON');
    expect(resolveCraftArchetype('DRIVING', 'DRIVING', false, true)).toBe('TRANSIT');
    expect(resolveCraftArchetype('TRANSIT', 'BUS', false, true)).toBe('TRANSIT');
    expect(resolveCraftArchetype('CYCLING', 'CYCLING', false, true)).toBe('TRANSIT');
    expect(resolveCraftArchetype('TRANSIT', 'TRAM', false, true)).toBe('RAIL');
    expect(resolveCraftArchetype('TRANSIT', 'TRAIN', false, true)).toBe('RAIL');
    expect(resolveCraftArchetype('TRANSIT', 'SUBWAY', true, true)).toBe('SUBWAY');
    expect(resolveCraftArchetype('FLYING', 'FLYING', false, true)).toBe('AIRCRAFT');
    // Fallback to minimalist BEACON when 3D transport crafts toggle is off
    expect(resolveCraftArchetype('DRIVING', 'DRIVING', false, false)).toBe('BEACON');
  });

  it('clamps zoom-adaptive physical scaling smoothly across regional (z12.5) to street (z16.5) views', () => {
    const z125 = computeCraftScaleMeters(12.5, 'TRANSIT');
    const z145 = computeCraftScaleMeters(14.5, 'TRANSIT');
    const z165 = computeCraftScaleMeters(16.5, 'TRANSIT');
    const zExtremeLow = computeCraftScaleMeters(8.0, 'TRANSIT');
    const zExtremeHigh = computeCraftScaleMeters(21.0, 'TRANSIT');

    // Larger in world meters when zoomed out so craft stays readable, tighter when zoomed in
    expect(z125).toBeGreaterThan(z145);
    expect(z145).toBeGreaterThan(z165);
    expect(z125).toBeLessThanOrEqual(52);
    expect(z165).toBeGreaterThanOrEqual(5.4);
    expect(zExtremeLow).toBeLessThanOrEqual(52);
    expect(zExtremeHigh).toBeGreaterThanOrEqual(5.4);

    // Aircraft & rail pods scale proportionally larger than pedestrian beacon
    expect(computeCraftScaleMeters(15.0, 'AIRCRAFT')).toBeGreaterThan(
      computeCraftScaleMeters(15.0, 'RAIL')
    );
    expect(computeCraftScaleMeters(15.0, 'RAIL')).toBeGreaterThan(
      computeCraftScaleMeters(15.0, 'BEACON')
    );
  });

  it('updates craft pose state (bank/brake/ghost) in-place and computes zero-allocation model & MVP matrices accurately', () => {
    const layer = new Craft3DWebGLLayer();
    expect(layer.id).toBe(CRAFT_3D_LAYER_ID);
    expect(layer.type).toBe('custom');
    expect(layer.renderingMode).toBe('3d');

    layer.updatePose({
      visible: true,
      lng: 14.4213,
      lat: 50.0875,
      altitudeM: 0,
      bearingDeg: 90,
      rollDeg: 14.5,
      pitchDeg: 0,
      mode: 'DRIVING',
      subtype: 'DRIVING',
      isSubway: false,
      brakeIntensity: 0.85,
      speedKmh: 42,
      enable3D: true,
      enabled3DCrafts: true,
      mapStyle: 'DARK',
      solarDarkness: 0.9,
      nowPerfMs: 1200,
      ghostVisible: true,
      ghostLng: 14.422,
      ghostLat: 50.088,
      ghostBearingDeg: 88,
      ghostMode: 'DRIVING',
      ghostProfile: 'BEST',
      ghostOvertakeShimmer: 0.5,
    });

    const pose = layer.getCurrentPose();
    expect(pose.visible).toBe(true);
    expect(pose.rollDeg).toBeCloseTo(14.5, 4);
    expect(pose.brakeIntensity).toBeCloseTo(0.85, 4);
    expect(pose.ghostVisible).toBe(true);
    expect(pose.ghostProfile).toBe('BEST');

    // Zero-allocation in-place model matrix & ENU basis verification
    const modelMat = new Float32Array(16);
    const basisR = new Float32Array(3);
    const basisF = new Float32Array(3);
    const basisU = new Float32Array(3);

    // Facing North (bearing=0, roll=0, pitch=0):
    // Local +X (Right) -> Mercator +X (East), Local +Y (Forward) -> Mercator -Y (North), Local +Z -> +Z
    const ret = writeCraftModelMatrixInPlace(
      modelMat,
      0.54,
      0.34,
      0.0001,
      1e-6,
      10,
      0,
      0,
      0,
      basisR,
      basisF,
      basisU
    );
    expect(ret).toBe(modelMat); // Same pre-allocated Float32Array reference
    expect(modelMat[0]).toBeCloseTo(1e-5, 9);
    expect(modelMat[5]).toBeCloseTo(-1e-5, 9);
    expect(modelMat[10]).toBeCloseTo(1e-5, 9);
    expect(modelMat[12]).toBeCloseTo(0.54, 6);
    expect(modelMat[13]).toBeCloseTo(0.34, 6);
    expect(modelMat[15]).toBe(1);
    // ENU basis orthonormal check
    expect(Math.hypot(basisR[0], basisR[1], basisR[2])).toBeCloseTo(1, 5);
    expect(Math.hypot(basisF[0], basisF[1], basisF[2])).toBeCloseTo(1, 5);
    expect(Math.hypot(basisU[0], basisU[1], basisU[2])).toBeCloseTo(1, 5);

    // Matrix multiplication with identity leaves modelMat intact in-place
    const identity = new Float32Array([
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1,
    ]);
    const outMvp = new Float32Array(16);
    const mvpRet = multiplyMat4InPlace(outMvp, identity, modelMat);
    expect(mvpRet).toBe(outMvp);
    for (let i = 0; i < 16; i++) {
      expect(outMvp[i]).toBeCloseTo(modelMat[i], 7);
    }

    // Directional sun vector in ENU is unit-length and points East at azimuth=90°
    const sunDir = new Float32Array(3);
    computeSunDirectionVecInPlace(sunDir, 90, 30);
    expect(Math.hypot(sunDir[0], sunDir[1], sunDir[2])).toBeCloseTo(1, 5);
    expect(sunDir[0]).toBeGreaterThan(0.8);
    expect(sunDir[2]).toBeCloseTo(0.5, 3);
  });
});

describe('ChronoMap v4.0.0 — Native GPU 3D Rooftop Stop Labels (`stopLabelsLayer`)', () => {
  it('builds `symbol-height-offset` expression in 3D and drops cleanly to 0 in 2D Flat mode', () => {
    const expr3D = buildStopHeightOffsetExpression(true);
    expect(expr3D).toEqual(['coalesce', ['get', 'rooftopHeight'], DEFAULT_STOP_ROOFTOP_HEIGHT_M]);
    expect(DEFAULT_STOP_ROOFTOP_HEIGHT_M).toBe(26);

    const expr2D = buildStopHeightOffsetExpression(false);
    expect(expr2D).toBe(0);
  });

  it('estimates HiDPI obsidian pill dimensions, registers sprites via MapLibre v6 resolver, and cleans up stale sprites on day switch', () => {
    const dimsShort = estimateStopPillDimensions('Café Savoy', 14);
    const dimsLong = estimateStopPillDimensions(
      'Prague Main Railway Station Hlavní nádraží',
      1
    );
    expect(dimsShort.pixelRatio).toBe(STOP_SPRITE_PIXEL_RATIO);
    expect(dimsShort.streakText).toBe('14×');
    expect(dimsShort.pixelWidth).toBe(Math.round(dimsShort.logicalWidth * 2));
    expect(dimsShort.pixelHeight).toBe(Math.round(dimsShort.logicalHeight * 2));
    expect(dimsLong.truncatedTitle.endsWith('…')).toBe(true);
    expect(dimsLong.streakText).toBeNull();
    expect(dimsLong.logicalWidth).toBeLessThanOrEqual(228);

    const visit1: PlaceVisit = {
      id: 'v1',
      name: 'Café Savoy',
      lat: 50.0812,
      lng: 14.4076,
      startTimeMs: 1781510400000,
      endTimeMs: 1781514000000,
      dwellDurationMs: 3_600_000,
      intelligence: {
        clusterId: 'c1',
        totalVisits: 14,
        totalDwellMs: 50_000_000,
        overnightCount: 0,
        weekdayVisitCount: 10,
        roleBadge: null,
      },
    };
    const visit2: PlaceVisit = {
      id: 'v2',
      name: 'Old Town Square',
      lat: 50.0875,
      lng: 14.4213,
      startTimeMs: 1781516000000,
      endTimeMs: 1781517200000,
      dwellDurationMs: 1_200_000,
    };

    const { geojson, specs } = buildStopsGeoJsonAndSpecs([visit1, visit2], {
      tripId: 'day-1',
      nicknames: {},
      placeCategories: {},
      geocodeCache: {},
    });
    expect(geojson.features).toHaveLength(2);
    expect(specs).toHaveLength(2);
    expect(specs[0].category).toBe('cafe');
    expect(specs[0].rooftopHeight).toBeGreaterThanOrEqual(26);

    const baked = bakeStopPillSprite(specs[0]);
    expect(baked.pixelRatio).toBe(2);
    expect(baked.width).toBeGreaterThan(0);
    expect(baked.height).toBeGreaterThan(0);
    expect(baked.data.length).toBe(baked.width * baked.height * 4);

    // Mock MapLibre v6 map to verify setMissingStyleImageResolver, static source updates & cleanup
    const images = new Map<string, unknown>();
    const layers = new Map<string, unknown>();
    const sources = new Map<string, { setData: ReturnType<typeof vi.fn> }>();
    const layoutProps: Array<[string, string, unknown]> = [];
    let missingResolver: ((id: string) => void | Promise<void>) | null = null;

    const mockMap = {
      setMissingStyleImageResolver: vi.fn((fn: (id: string) => void | Promise<void>) => {
        missingResolver = fn;
      }),
      hasImage: (id: string) => images.has(id),
      addImage: vi.fn((id: string, img: unknown) => {
        images.set(id, img);
      }),
      removeImage: vi.fn((id: string) => {
        images.delete(id);
      }),
      getSource: (id: string) => sources.get(id),
      addSource: vi.fn((id: string) => {
        sources.set(id, { setData: vi.fn() });
      }),
      getLayer: (id: string) => layers.get(id),
      addLayer: vi.fn((layer: { id: string }) => {
        layers.set(layer.id, layer);
      }),
      setLayoutProperty: vi.fn((id: string, prop: string, val: unknown) => {
        layoutProps.push([id, prop, val]);
      }),
    };

    const manager = new StopLabelsManager();
    manager.attachResolver(mockMap as never);
    expect(mockMap.setMissingStyleImageResolver).toHaveBeenCalledTimes(1);
    expect(missingResolver).toBeTypeOf('function');

    const day1 = makeSyntheticTrip('day-1', [visit1, visit2]);
    const synced1 = manager.syncTripStops(mockMap as never, day1, {
      nicknames: {},
      placeCategories: {},
      geocodeCache: {},
      enable3D: true,
      showLabels: true,
      showAnchors: true,
    });
    expect(synced1).toBe(2);
    expect(layers.has(STOP_ANCHORS_LAYER_ID)).toBe(true);
    expect(layers.has(STOP_LABELS_LAYER_ID)).toBe(true);
    expect(sources.has(STOP_LABELS_SOURCE_ID)).toBe(true);
    expect(manager.getRegisteredSpriteCount()).toBe(2);
    expect(images.size).toBe(2);

    // Switch to 2D Flat -> updates symbol-height-offset to 0
    manager.updateModeAndVisibility(mockMap as never, {
      enable3D: false,
      showLabels: true,
      showAnchors: true,
    });
    expect(
      layoutProps.some(
        ([id, prop, val]) =>
          id === STOP_LABELS_LAYER_ID && prop === 'symbol-height-offset' && val === 0
      )
    ).toBe(true);

    // Switch to day-2 with a single different stop -> prunes both day-1 sprites cleanly!
    const day2Visit: PlaceVisit = {
      id: 'v3',
      name: 'Prague Castle',
      lat: 50.0909,
      lng: 14.4005,
      startTimeMs: 1781600000000,
      endTimeMs: 1781603600000,
      dwellDurationMs: 3_600_000,
    };
    const day2 = makeSyntheticTrip('day-2', [day2Visit]);
    manager.syncTripStops(mockMap as never, day2, {
      nicknames: {},
      placeCategories: {},
      geocodeCache: {},
      enable3D: true,
      showLabels: true,
      showAnchors: true,
    });
    expect(manager.getRegisteredSpriteCount()).toBe(1);
    expect(images.size).toBe(1);

    // Direct v6 property reader handles both native objects and stringified values safely
    expect(parseFeaturePropertySafe<{ a: number }>({ a: 1 })).toEqual({ a: 1 });
    expect(parseFeaturePropertySafe<{ a: number }>('{"a":2}')).toEqual({ a: 2 });
    expect(parseFeaturePropertySafe<string>('v1')).toBe('v1');
  });
});

describe('ChronoMap v4.0.0+ — MapLibre v6 Sparse Tiles & Offline Ancestor Slicing', () => {
  it('enforces `sparse: true` + `maxzoom: 14` and rejects permanent offline z=14 fetches with 404 status', async () => {
    // Sparse vector source slicing: enforces BOTH `maxzoom: 14` and `sparse: true`
    const liveSrc: { url: string; maxzoom?: number; sparse?: boolean } = {
      url: 'https://tiles.openfreemap.org/planet',
      maxzoom: 16,
    };
    const styleSpec: { type: string; url: string; maxzoom?: number; sparse?: boolean } = {
      type: 'vector',
      url: 'https://tiles.openfreemap.org/planet',
      maxzoom: 16,
    };
    const locked = enforceOpenFreeMapVectorMaxZoom(
      {
        getStyle: () => ({ sources: { openmaptiles: styleSpec } }),
        getSource: () => liveSrc,
      },
      OPENFREEMAP_VECTOR_MAXZOOM
    );
    expect(locked).toBe(1);
    expect(liveSrc.maxzoom).toBe(14);
    expect(liveSrc.sparse).toBe(true);
    expect(styleSpec.maxzoom).toBe(14);
    expect(styleSpec.sparse).toBe(true);

    // Permanent z=14 offline failure rejects with 404 status so MapLibre v6 sparse engine slices z=11-13 ancestor
    const offlineFetch = vi.fn(async () => {
      throw new TypeError('Offline');
    });
    const handler = createChronomapProtocolHandler(
      offlineFetch as unknown as typeof fetch,
      undefined,
      6000,
      new Map<string, Uint8Array>(),
      2400,
      5
    );
    await expect(
      handler(
        {
          url: `${CHRONOMAP_PROTOCOL_PREFIX}https://tiles.openfreemap.org/planet/14/8848/5550.pbf`,
        },
        new AbortController()
      )
    ).rejects.toMatchObject({ status: 404 });
  });
});
