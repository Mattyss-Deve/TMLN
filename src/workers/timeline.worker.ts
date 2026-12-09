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
import { matchRecurringCorridors } from './corridorMatcher';
import { parseTimelineText } from './timelineParser';

declare const self: DedicatedWorkerGlobalScope;

let dayTripCache = new Map<string, Trip>();
let journeyTripCache = new Map<string, Trip>();
let cachedHeatmapGeoJson: GeoJSON.FeatureCollection = {
  type: 'FeatureCollection',
  features: [],
};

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

  if (req.type === 'GET_TRIP') {
    const store = req.viewMode === 'DAY' ? dayTripCache : journeyTripCache;
    const trip = store.get(req.tripId) ?? null;
    const response: WorkerResponse = {
      id: req.id,
      type: 'TRIP_DATA',
      trip,
    };
    self.postMessage(response);
    return;
  }

  if (req.type === 'GET_TRIP_PREVIEW') {
    const store = req.viewMode === 'DAY' ? dayTripCache : journeyTripCache;
    const trip = store.get(req.tripId) ?? null;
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
    const response: WorkerResponse = {
      id: req.id,
      type: 'FUSION_INDEX_DATA',
      days,
    };
    self.postMessage(response);
    return;
  }

  if (req.type === 'GET_HEATMAP') {
    const response: WorkerResponse = {
      id: req.id,
      type: 'HEATMAP_DATA',
      geojson: cachedHeatmapGeoJson,
    };
    self.postMessage(response);
    return;
  }

  if (req.type === 'MATCH_CORRIDORS') {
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
      reportProgress(2, `Reading ${req.file.name}...`);
      text = await req.file.text();
    } else {
      text = req.text;
    }

    const result = parseTimelineText(text, reportProgress);

    dayTripCache = new Map(result.dayTrips.map((t) => [t.id, t]));
    journeyTripCache = new Map(result.trips.map((t) => [t.id, t]));
    cachedHeatmapGeoJson = result.heatmapGeoJson;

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
