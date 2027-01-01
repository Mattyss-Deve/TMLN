/// <reference lib="webworker" />
import type {
  ActivitySubtype,
  ModeBreakdownItem,
  TimelineFusionDay,
  TimelineViewMode,
  TransportMode,
  Trip,
  TripPreviewData,
  TripPreviewPolyline,
  WorkerRequest,
  WorkerResponse,
} from '../types/timeline';
import {
  ChronoMapBinaryArchive,
  MODE_INDEX_TO_MODE,
} from '../utils/chronomapFormat';
import { MODE_COLORS } from '../utils/geo';
import { matchRecurringCorridors } from './corridorMatcher';
import { parseTimelineText } from './timelineParser';

// Lazy on-demand spatial builders (only loaded when the user invokes that mode)
type CityVeinsMod = typeof import('./cityVeinsBuilder');
type GlobeAtlasMod = typeof import('./globeAtlasBuilder');
type MetroMapMod = typeof import('./metroMapBuilder');

let cityVeinsModPromise: Promise<CityVeinsMod> | null = null;
let globeAtlasModPromise: Promise<GlobeAtlasMod> | null = null;
let metroMapModPromise: Promise<MetroMapMod> | null = null;

function loadCityVeinsBuilder(): Promise<CityVeinsMod> {
  if (!cityVeinsModPromise) {
    cityVeinsModPromise = import('./cityVeinsBuilder');
  }
  return cityVeinsModPromise;
}

function loadGlobeAtlasBuilder(): Promise<GlobeAtlasMod> {
  if (!globeAtlasModPromise) {
    globeAtlasModPromise = import('./globeAtlasBuilder');
  }
  return globeAtlasModPromise;
}

function loadMetroMapBuilder(): Promise<MetroMapMod> {
  if (!metroMapModPromise) {
    metroMapModPromise = import('./metroMapBuilder');
  }
  return metroMapModPromise;
}

function clearLoadedSpatialBuilderCaches(): void {
  if (cityVeinsModPromise) {
    void cityVeinsModPromise.then((m) => m.clearCityVeinsCache());
  }
  if (globeAtlasModPromise) {
    void globeAtlasModPromise.then((m) => m.clearGlobeAtlasCache());
  }
  if (metroMapModPromise) {
    void metroMapModPromise.then((m) => m.clearMetroMapCache());
  }
}

declare const self: DedicatedWorkerGlobalScope;

const BINARY_DAY_LRU_MAX = 16;

let dayTripCache = new Map<string, Trip>();
let journeyTripCache = new Map<string, Trip>();
let activeBinaryArchive: ChronoMapBinaryArchive | null = null;
let binaryDayLru = new Map<string, Trip>();
let cachedHeatmapGeoJson: GeoJSON.FeatureCollection = {
  type: 'FeatureCollection',
  features: [],
};
let datasetRevision = 0;

function getBinaryDayTrip(tripId: string): Trip | null {
  if (!activeBinaryArchive) return null;
  const cached = binaryDayLru.get(tripId);
  if (cached) {
    // Refresh LRU recency
    binaryDayLru.delete(tripId);
    binaryDayLru.set(tripId, cached);
    return cached;
  }
  const decoded = activeBinaryArchive.decodeDayAsTrip(tripId);
  if (!decoded) return null;
  binaryDayLru.set(decoded.id, decoded);
  if (tripId !== decoded.id) {
    binaryDayLru.set(tripId, decoded);
  }
  if (binaryDayLru.size > BINARY_DAY_LRU_MAX) {
    const oldestKey = binaryDayLru.keys().next().value;
    if (oldestKey !== undefined) {
      binaryDayLru.delete(oldestKey);
    }
  }
  return decoded;
}

function buildHeatmapFromBinaryArchive(
  archive: ChronoMapBinaryArchive
): GeoJSON.FeatureCollection {
  const features: GeoJSON.Feature[] = [];
  const totalSamples = Math.max(1, archive.globalMeta.stats.totalWaypoints);
  const heatStride = Math.max(1, Math.ceil(totalSamples / 5000));
  let globalCounter = 0;

  for (let dIdx = 0; dIdx < archive.toc.length; dIdx++) {
    const day = archive.decodeDaySlice(archive.toc[dIdx]);
    if (!day || day.sampleCount < 2) continue;

    const lineStride = Math.max(1, Math.floor(day.sampleCount / 28));
    let activeMode = MODE_INDEX_TO_MODE[day.modeIds[0]] ?? 'STILL';
    let coords: [number, number][] = [[day.lngs[0], day.lats[0]]];

    for (let i = 1; i < day.sampleCount; i++) {
      const m = MODE_INDEX_TO_MODE[day.modeIds[i]] ?? 'STILL';
      const isLast = i === day.sampleCount - 1;
      if (m !== activeMode) {
        if (activeMode !== 'STILL' && coords.length >= 2) {
          features.push({
            type: 'Feature',
            properties: {
              kind: 'route',
              mode: activeMode,
              color: MODE_COLORS[activeMode],
            },
            geometry: { type: 'LineString', coordinates: coords },
          });
        }
        activeMode = m;
        coords = [[day.lngs[i], day.lats[i]]];
      } else if (i % lineStride === 0 || isLast) {
        coords.push([day.lngs[i], day.lats[i]]);
      }

      if (m !== 'STILL' && globalCounter % heatStride === 0) {
        features.push({
          type: 'Feature',
          properties: { kind: 'heat', weight: m === 'FLYING' ? 0.35 : 0.85 },
          geometry: { type: 'Point', coordinates: [day.lngs[i], day.lats[i]] },
        });
      }
      globalCounter++;
    }

    if (activeMode !== 'STILL' && coords.length >= 2) {
      features.push({
        type: 'Feature',
        properties: {
          kind: 'route',
          mode: activeMode,
          color: MODE_COLORS[activeMode],
        },
        geometry: { type: 'LineString', coordinates: coords },
      });
    }

    for (const v of day.stops) {
      features.push({
        type: 'Feature',
        properties: { kind: 'heat', weight: 1.0 },
        geometry: { type: 'Point', coordinates: [v.lng, v.lat] },
      });
    }
  }

  return { type: 'FeatureCollection', features };
}

const SUBTYPE_LABELS: Record<ActivitySubtype, string> = {
  SUBWAY: 'Subway',
  TRAM: 'Tram',
  BUS: 'Bus',
  TRAIN: 'Train',
  WALKING: 'Walk',
  RUNNING: 'Run',
  DRIVING: 'Car',
  CYCLING: 'Cycling',
  FLYING: 'Flight',
  STILL: 'Stationary',
};

function defaultSubtypeForMode(mode: TransportMode): ActivitySubtype {
  switch (mode) {
    case 'WALKING':
      return 'WALKING';
    case 'DRIVING':
      return 'DRIVING';
    case 'CYCLING':
      return 'CYCLING';
    case 'FLYING':
      return 'FLYING';
    case 'TRANSIT':
      return 'TRAIN';
    case 'STILL':
    default:
      return 'STILL';
  }
}

function buildTripPreview(
  trip: Trip,
  viewMode: TimelineViewMode
): TripPreviewData {
  const waypoints = trip.waypoints;
  const maxPoints = 140;
  const step = Math.max(1, Math.ceil(waypoints.length / maxPoints));

  const polylines: TripPreviewPolyline[] = [];
  let activeMode: TransportMode | null = null;
  let activeCoords: [number, number][] = [];

  for (let i = 0; i < waypoints.length; i++) {
    const isLast = i === waypoints.length - 1;
    const prevMode = i > 0 ? waypoints[i - 1].mode : waypoints[i].mode;
    const modeChanged = waypoints[i].mode !== prevMode;

    if (i % step !== 0 && !isLast && !modeChanged) {
      continue;
    }

    const wp = waypoints[i];
    const pt: [number, number] = [wp.lng, wp.lat];

    if (activeMode === null) {
      activeMode = wp.mode;
      activeCoords = [pt];
    } else if (wp.mode !== activeMode) {
      const prevPt = activeCoords[activeCoords.length - 1];
      if (!prevPt || prevPt[0] !== pt[0] || prevPt[1] !== pt[1]) {
        activeCoords.push(pt);
      }
      if (activeCoords.length >= 2) {
        polylines.push({ mode: activeMode, coords: activeCoords });
      }
      activeMode = wp.mode;
      activeCoords = [pt];
    } else {
      const prevPt = activeCoords[activeCoords.length - 1];
      if (
        !prevPt ||
        Math.abs(prevPt[0] - pt[0]) > 1e-6 ||
        Math.abs(prevPt[1] - pt[1]) > 1e-6
      ) {
        activeCoords.push(pt);
      }
    }
  }

  if (activeMode !== null && activeCoords.length >= 2) {
    polylines.push({ mode: activeMode, coords: activeCoords });
  }

  // Build subtype mode breakdown & active travel duration from trip segments
  const breakdownMap = new Map<ActivitySubtype, ModeBreakdownItem>();
  let activeDurationMs = 0;

  for (const seg of trip.segments) {
    if (seg.kind !== 'ACTIVITY' || seg.mode === 'STILL') continue;
    activeDurationMs += seg.durationMs;
    const subtype: ActivitySubtype =
      seg.subtype ?? defaultSubtypeForMode(seg.mode);
    const existing = breakdownMap.get(subtype);
    if (existing) {
      existing.distanceM += seg.distanceM;
      existing.durationMs += seg.durationMs;
      existing.segmentCount += 1;
    } else {
      breakdownMap.set(subtype, {
        subtype,
        label: SUBTYPE_LABELS[subtype],
        mode: seg.mode,
        distanceM: seg.distanceM,
        durationMs: seg.durationMs,
        segmentCount: 1,
      });
    }
  }

  const modeBreakdown = Array.from(breakdownMap.values()).sort(
    (a, b) => b.distanceM - a.distanceM
  );

  const firstWp = waypoints[0] ?? null;
  const lastWp = waypoints.length > 0 ? waypoints[waypoints.length - 1] : null;

  return {
    tripId: trip.id,
    viewMode,
    bounds: trip.bounds,
    polylines,
    startCoord: firstWp ? [firstWp.lng, firstWp.lat] : null,
    endCoord: lastWp ? [lastWp.lng, lastWp.lat] : null,
    visits: trip.visits.slice(0, 12).map((v) => ({
      id: v.id,
      name: v.name,
      lat: v.lat,
      lng: v.lng,
      dwellDurationMs: v.dwellDurationMs,
    })),
    modeBreakdown,
    activeDurationMs: activeDurationMs > 0 ? activeDurationMs : trip.durationMs,
  };
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;
  if (!req) return;

  if (req.type === 'LOAD_CHRONOMAP_ARCHIVE') {
    try {
      const archive = ChronoMapBinaryArchive.fromBuffer(req.buffer);
      activeBinaryArchive = archive;
      binaryDayLru = new Map();
      dayTripCache = new Map();
      journeyTripCache = new Map();
      cachedHeatmapGeoJson = { type: 'FeatureCollection', features: [] };
      datasetRevision++;
      clearLoadedSpatialBuilderCaches();

      const index = archive.buildSummaryIndex();
      const firstDateKey = archive.toc[0]?.dateKey ?? null;
      const initialTrip = firstDateKey ? getBinaryDayTrip(`day-${firstDateKey}`) : null;

      const ready: WorkerResponse = {
        id: req.id,
        type: 'INDEX_READY',
        index,
        initialTrip,
        initialViewMode: 'DAY',
      };
      self.postMessage(ready);
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'Failed to open .chronomap binary archive.';
      const failure: WorkerResponse = {
        id: req.id,
        type: 'ERROR',
        message,
      };
      self.postMessage(failure);
    }
    return;
  }

  if (req.type === 'GET_TRIP') {
    const trip = activeBinaryArchive
      ? getBinaryDayTrip(req.tripId)
      : (req.viewMode === 'DAY' ? dayTripCache : journeyTripCache).get(req.tripId) ??
        null;
    const response: WorkerResponse = {
      id: req.id,
      type: 'TRIP_DATA',
      trip,
    };
    self.postMessage(response);
    return;
  }

  if (req.type === 'GET_TRIP_PREVIEW') {
    const trip = activeBinaryArchive
      ? getBinaryDayTrip(req.tripId)
      : (req.viewMode === 'DAY' ? dayTripCache : journeyTripCache).get(req.tripId) ??
        null;
    const preview = trip ? buildTripPreview(trip, req.viewMode) : null;
    const response: WorkerResponse = {
      id: req.id,
      type: 'TRIP_PREVIEW_DATA',
      preview,
    };
    self.postMessage(response);
    return;
  }

  if (req.type === 'GET_FUSION_INDEX') {
    const days: TimelineFusionDay[] = [];
    if (activeBinaryArchive) {
      for (let tIdx = 0; tIdx < activeBinaryArchive.toc.length; tIdx++) {
        const day = activeBinaryArchive.decodeDaySlice(activeBinaryArchive.toc[tIdx]);
        if (!day) continue;
        const maxPts = 180;
        const stride = Math.max(1, Math.ceil(day.sampleCount / maxPts));
        const compactWps: TimelineFusionDay['waypoints'] = [];
        for (let i = 0; i < day.sampleCount; i += stride) {
          compactWps.push({
            t: day.dayStartMs + Math.round(day.timestampsOffsetSec[i] * 1000),
            lat: day.lats[i],
            lng: day.lngs[i],
          });
        }
        if (day.sampleCount > 0) {
          const lastIdx = day.sampleCount - 1;
          const lastT =
            day.dayStartMs + Math.round(day.timestampsOffsetSec[lastIdx] * 1000);
          const prev = compactWps[compactWps.length - 1];
          if (!prev || prev.t !== lastT) {
            compactWps.push({
              t: lastT,
              lat: day.lats[lastIdx],
              lng: day.lngs[lastIdx],
            });
          }
        }
        days.push({
          dayId: day.dateKey,
          startTimeMs: day.dayStartMs,
          endTimeMs: day.dayEndMs,
          waypoints: compactWps,
          visits: day.stops.map((v) => ({
            lat: v.lat,
            lng: v.lng,
            name: v.name,
            startTimeMs: v.startTimeMs,
            endTimeMs: v.endTimeMs,
          })),
        });
      }
    } else {
      for (const day of dayTripCache.values()) {
        const wps = day.waypoints;
        const maxPts = 180;
        const stride = Math.max(1, Math.ceil(wps.length / maxPts));
        const compactWps: TimelineFusionDay['waypoints'] = [];
        for (let i = 0; i < wps.length; i += stride) {
          const w = wps[i];
          compactWps.push({ t: w.timestampMs, lat: w.lat, lng: w.lng });
        }
        if (wps.length > 0) {
          const last = wps[wps.length - 1];
          const prev = compactWps[compactWps.length - 1];
          if (!prev || prev.t !== last.timestampMs) {
            compactWps.push({ t: last.timestampMs, lat: last.lat, lng: last.lng });
          }
        }
        days.push({
          dayId: day.dateKey,
          startTimeMs: day.startTimeMs,
          endTimeMs: day.endTimeMs,
          waypoints: compactWps,
          visits: day.visits.map((v) => ({
            lat: v.lat,
            lng: v.lng,
            name: v.name,
            startTimeMs: v.startTimeMs,
            endTimeMs: v.endTimeMs,
          })),
        });
      }
    }
    const response: WorkerResponse = {
      id: req.id,
      type: 'FUSION_INDEX_DATA',
      days,
    };
    self.postMessage(response);
    return;
  }

  if (req.type === 'GET_HEATMAP') {
    if (activeBinaryArchive && cachedHeatmapGeoJson.features.length === 0) {
      cachedHeatmapGeoJson = buildHeatmapFromBinaryArchive(activeBinaryArchive);
    }
    const response: WorkerResponse = {
      id: req.id,
      type: 'HEATMAP_DATA',
      geojson: cachedHeatmapGeoJson,
    };
    self.postMessage(response);
    return;
  }

  if (req.type === 'GET_CITY_VEINS') {
    const datasetKey = `ds-${datasetRevision}`;
    const { buildCityVeinsFromBinaryArchive, buildCityVeinsFromTrips } =
      await loadCityVeinsBuilder();
    const network = activeBinaryArchive
      ? buildCityVeinsFromBinaryArchive(activeBinaryArchive, {
          datasetKey,
          timeframe: req.timeframe,
          modeFilter: req.modeFilter,
          dateRange: req.dateRange,
        })
      : buildCityVeinsFromTrips(dayTripCache.values(), {
          datasetKey,
          timeframe: req.timeframe,
          modeFilter: req.modeFilter,
          dateRange: req.dateRange,
        });
    const response: WorkerResponse = {
      id: req.id,
      type: 'CITY_VEINS_DATA',
      network,
    };
    self.postMessage(response);
    return;
  }

  if (req.type === 'GET_GLOBE_ATLAS') {
    const datasetKey = `ds-${datasetRevision}`;
    const { buildGlobeAtlasFromBinaryArchive, buildGlobeAtlasFromTrips } =
      await loadGlobeAtlasBuilder();
    const atlas = activeBinaryArchive
      ? buildGlobeAtlasFromBinaryArchive(activeBinaryArchive, {
          datasetKey,
          placeNicknames: req.placeNicknames,
        })
      : buildGlobeAtlasFromTrips(dayTripCache.values(), {
          datasetKey,
          placeNicknames: req.placeNicknames,
        });
    const response: WorkerResponse = {
      id: req.id,
      type: 'GLOBE_ATLAS_DATA',
      atlas,
    };
    self.postMessage(response);
    return;
  }

  if (req.type === 'GET_METRO_MAP') {
    const datasetKey = `ds-${datasetRevision}`;
    const { buildPersonalMetroMap, buildPersonalMetroMapFromBinaryArchive } =
      await loadMetroMapBuilder();
    const metroMap = activeBinaryArchive
      ? buildPersonalMetroMapFromBinaryArchive(
          activeBinaryArchive,
          req.customPlaces,
          {
            datasetKey,
            timeframe: req.timeframe,
            density: req.density,
          }
        )
      : buildPersonalMetroMap(dayTripCache.values(), req.customPlaces, {
          datasetKey,
          timeframe: req.timeframe,
          density: req.density,
        });
    const response: WorkerResponse = {
      id: req.id,
      type: 'METRO_MAP_DATA',
      metroMap,
    };
    self.postMessage(response);
    return;
  }

  if (req.type === 'MATCH_CORRIDORS') {
    if (activeBinaryArchive) {
      const targetTrip = getBinaryDayTrip(req.tripId);
      if (!targetTrip) {
        const response: WorkerResponse = {
          id: req.id,
          type: 'CORRIDOR_MATCHES_DATA',
          result: {
            targetTripId: req.tripId,
            matchCount: 0,
            matches: [],
            avgGhost: null,
            bestGhost: null,
            prevGhost: null,
          },
        };
        self.postMessage(response);
        return;
      }

      // Zero-overhead fast-path: decode ONLY pre-indexed Stage 5 corridor neighbor slices
      const neighborKeys =
        targetTrip.prebakedBinary?.corridorNeighborDayKeys ??
        activeBinaryArchive.globalMeta.corridorIndex?.[targetTrip.dateKey] ??
        [];

      if (neighborKeys.length === 0) {
        const response: WorkerResponse = {
          id: req.id,
          type: 'CORRIDOR_MATCHES_DATA',
          result: {
            targetTripId: targetTrip.id,
            matchCount: 0,
            matches: [],
            avgGhost: null,
            bestGhost: null,
            prevGhost: null,
          },
        };
        self.postMessage(response);
        return;
      }

      const neighborTrips: Trip[] = [];
      for (const nk of neighborKeys) {
        const nt = activeBinaryArchive.decodeDayAsTrip(nk);
        if (nt) neighborTrips.push(nt);
      }
      const result = matchRecurringCorridors(targetTrip, neighborTrips);
      const response: WorkerResponse = {
        id: req.id,
        type: 'CORRIDOR_MATCHES_DATA',
        result,
      };
      self.postMessage(response);
      return;
    }

    const store = req.viewMode === 'DAY' ? dayTripCache : journeyTripCache;
    const targetTrip = store.get(req.tripId) ?? null;
    const result = targetTrip
      ? matchRecurringCorridors(targetTrip, store.values())
      : {
          targetTripId: req.tripId,
          matchCount: 0,
          matches: [],
          avgGhost: null,
          bestGhost: null,
          prevGhost: null,
        };
    const response: WorkerResponse = {
      id: req.id,
      type: 'CORRIDOR_MATCHES_DATA',
      result,
    };
    self.postMessage(response);
    return;
  }

  let lastProgressAt = 0;

  const reportProgress = (percent: number, stage: string) => {
    const now = performance.now();
    if (now - lastProgressAt >= 45 || percent >= 100 || percent <= 5) {
      lastProgressAt = now;
      const msg: WorkerResponse = {
        id: req.id,
        type: 'PROGRESS',
        percent,
        stage,
      };
      self.postMessage(msg);
    }
  };

  try {
    let text: string;
    if (req.type === 'PARSE_FILE') {
      // Auto-detect pre-compiled .chronomap binary archives via CHRM magic bytes
      if (req.file.size >= 24) {
        const headBuf = await req.file.slice(0, 24).arrayBuffer();
        if (ChronoMapBinaryArchive.isChronoMapBuffer(headBuf)) {
          reportProgress(15, `Opening ${req.file.name}...`);
          const fullBuf = await req.file.arrayBuffer();
          const archive = ChronoMapBinaryArchive.fromBuffer(fullBuf);
          activeBinaryArchive = archive;
          binaryDayLru = new Map();
          dayTripCache = new Map();
          journeyTripCache = new Map();
          cachedHeatmapGeoJson = { type: 'FeatureCollection', features: [] };
          datasetRevision++;
          clearLoadedSpatialBuilderCaches();

          const index = archive.buildSummaryIndex();
          const firstDateKey = archive.toc[0]?.dateKey ?? null;
          const initialTrip = firstDateKey
            ? getBinaryDayTrip(`day-${firstDateKey}`)
            : null;

          reportProgress(100, 'Archive ready');
          const ready: WorkerResponse = {
            id: req.id,
            type: 'INDEX_READY',
            index,
            initialTrip,
            initialViewMode: 'DAY',
          };
          self.postMessage(ready);
          return;
        }
      }
      reportProgress(2, `Reading ${req.file.name}...`);
      text = await req.file.text();
    } else {
      text = req.text;
    }

    const result = parseTimelineText(text, reportProgress);

    activeBinaryArchive = null;
    binaryDayLru = new Map();
    dayTripCache = new Map(result.dayTrips.map((t) => [t.id, t]));
    journeyTripCache = new Map(result.trips.map((t) => [t.id, t]));
    cachedHeatmapGeoJson = result.heatmapGeoJson;
    datasetRevision++;
    clearLoadedSpatialBuilderCaches();

    const initialViewMode: TimelineViewMode =
      result.dayTrips.length > 0 ? 'DAY' : 'JOURNEY';
    const initialTrip =
      initialViewMode === 'DAY'
        ? result.dayTrips[0] ?? null
        : result.trips[0] ?? null;

    const ready: WorkerResponse = {
      id: req.id,
      type: 'INDEX_READY',
      index: result.index,
      initialTrip,
      initialViewMode,
    };
    self.postMessage(ready);
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : 'Unexpected error while parsing Google Timeline JSON.';
    const failure: WorkerResponse = {
      id: req.id,
      type: 'ERROR',
      message,
    };
    self.postMessage(failure);
  }
};
