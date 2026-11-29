import type {
  PhotoPinStatus,
  PhotoSourceType,
  TimelineFusionDay,
} from '../types/timeline';
import { detectIsScreenshot } from '../utils/exifParser';
import { clamp, haversineMeters, isValidCoordinate, lerp } from '../utils/geo';

export const BURST_MAX_GAP_MS = 3 * 60_000; // < 3 minutes
export const BURST_MAX_DIST_M = 40; // < 40 meters
export const STOP_SNAP_RADIUS_M = 30; // Snap noisy urban GPS within 30m of a visited stop

export interface RawPhotoCandidate {
  id: string;
  fileName: string;
  title: string;
  timestampMs: number;
  lat: number | null;
  lng: number | null;
  sourceType: PhotoSourceType;
  isScreenshot: boolean;
  cameraModel?: string;
  byteSize?: number;
}

export interface FusedPhotoMetadata {
  id: string;
  dayId: string;
  timestampMs: number;
  lat: number;
  lng: number;
  sourceType: PhotoSourceType;
  confidence: number;
  distanceToRouteMeters: number;
  status: PhotoPinStatus;
  isScreenshot: boolean;
  title: string;
  cameraModel?: string;
  stackId: string;
  isStackCover: boolean;
  byteSize?: number;
}

export interface TakeoutSidecarParsed {
  title: string;
  description?: string;
  timestampMs: number;
  lat: number | null;
  lng: number | null;
  isScreenshot: boolean;
  cameraModel?: string;
}

const IMAGE_EXT_RE = /\.(jpe?g|png|webp|heic|heif|avif)$/i;

export function isSupportedPhotoPath(path: string): boolean {
  const base = path.split('/').pop() ?? path;
  if (!base || base.startsWith('._') || path.includes('__MACOSX/')) {
    return false;
  }
  return IMAGE_EXT_RE.test(base);
}

export function isSidecarJsonPath(path: string): boolean {
  const lower = path.toLowerCase();
  if (!lower.endsWith('.json') || lower.includes('__macosx/')) return false;
  const base = lower.split('/').pop() ?? lower;
  if (
    base === 'metadata.json' ||
    base === 'print-subscriptions.json' ||
    base === 'shared_album_comments.json' ||
    base === 'user-generated-memory-titles.json'
  ) {
    return false;
  }
  return true;
}

/**
 * Parses a Google Takeout JSON sidecar (`*.supplemental-metadata.json` or `*.json`)
 * extracting `photoTakenTime.timestamp`, `geoData` / `geoDataExif`, `title`,
 * `description`, and `googlePhotosOrigin`.
 */
export function parseTakeoutSidecarJson(
  rawJson: unknown,
  fallbackFileName: string
): TakeoutSidecarParsed | null {
  if (!rawJson || typeof rawJson !== 'object') return null;
  const obj = rawJson as Record<string, unknown>;

  const takenObj =
    (obj.photoTakenTime as Record<string, unknown> | undefined) ??
    (obj.creationTime as Record<string, unknown> | undefined);
  const rawTs = takenObj?.timestamp;
  const sec =
    typeof rawTs === 'string'
      ? Number(rawTs)
      : typeof rawTs === 'number'
        ? rawTs
        : NaN;
  if (!Number.isFinite(sec) || sec <= 0) {
    return null;
  }
  const timestampMs = sec > 1e12 ? Math.round(sec) : Math.round(sec * 1000);

  const pickGeo = (g: unknown): { lat: number; lng: number } | null => {
    if (!g || typeof g !== 'object') return null;
    const rec = g as Record<string, unknown>;
    const lat = Number(rec.latitude);
    const lng = Number(rec.longitude);
    if (isValidCoordinate(lat, lng)) {
      return { lat, lng };
    }
    return null;
  };

  // Prefer user-edited `geoData`, then fallback to `geoDataExif`
  const geo = pickGeo(obj.geoData) ?? pickGeo(obj.geoDataExif);
  const title =
    typeof obj.title === 'string' && obj.title.trim()
      ? obj.title.trim()
      : fallbackFileName;
  const description =
    typeof obj.description === 'string' && obj.description.trim()
      ? obj.description.trim()
      : undefined;
  const isScreenshot = detectIsScreenshot(title, obj.googlePhotosOrigin);

  // Extract device / camera label if present in googlePhotosOrigin
  let cameraModel: string | undefined;
  const origin = obj.googlePhotosOrigin as Record<string, unknown> | undefined;
  const mobile = origin?.mobileUpload as Record<string, unknown> | undefined;
  if (typeof mobile?.deviceType === 'string' && mobile.deviceType.trim()) {
    cameraModel = mobile.deviceType
      .replace(/_/g, ' ')
      .toLowerCase()
      .replace(/\b\w/g, (c) => c.toUpperCase());
  }

  return {
    title,
    description,
    timestampMs,
    lat: geo ? geo.lat : null,
    lng: geo ? geo.lng : null,
    isScreenshot,
    cameraModel,
  };
}

/**
 * Matches a Google Takeout sidecar path (including `.supplemental-metadata.json`,
 * truncated 46-char stems, and numbered duplicates `IMG(1).jpg` <-> `IMG.jpg(1).json`)
 * to its corresponding image entry path in the same folder.
 */
export function matchSidecarToMediaPath(
  sidecarPath: string,
  sidecarTitle: string,
  mediaPathsInDir: string[]
): string | null {
  if (mediaPathsInDir.length === 0) return null;

  const byBaseLower = new Map<string, string>();
  for (const p of mediaPathsInDir) {
    const base = (p.split('/').pop() ?? p).toLowerCase();
    byBaseLower.set(base, p);
  }

  // 1. Direct exact title match inside the same directory (most reliable in Takeout!)
  const titleLower = sidecarTitle.toLowerCase();
  if (byBaseLower.has(titleLower)) {
    return byBaseLower.get(titleLower)!;
  }

  // 2. Strip Takeout suffix variations: `.supplemental-metadata.json`, `.supplemental-*.json`, `.json`
  const sidecarBase = (sidecarPath.split('/').pop() ?? sidecarPath).toLowerCase();
  const stripped = sidecarBase
    .replace(/\.supplemental[^.]*\.json$/i, '')
    .replace(/\.json$/i, '');

  if (byBaseLower.has(stripped)) {
    return byBaseLower.get(stripped)!;
  }

  // 3. Handle Google Takeout duplicate numbering: `photo.jpg(1)` -> `photo(1).jpg`
  const dupMatch = stripped.match(/^(.+)(\.[a-z0-9]{2,5})(\(\d+\))$/i);
  if (dupMatch) {
    const reordered = `${dupMatch[1]}${dupMatch[3]}${dupMatch[2]}`;
    if (byBaseLower.has(reordered)) {
      return byBaseLower.get(reordered)!;
    }
  }

  // 4. Handle 46-character Takeout filename truncation prefix match
  if (stripped.length >= 20) {
    for (const [baseLower, fullPath] of byBaseLower) {
      if (baseLower.startsWith(stripped.slice(0, Math.min(36, stripped.length)))) {
        return fullPath;
      }
    }
  }

  return null;
}

/**
 * Linearly interpolates `[lat, lng]` on a `TimelineFusionDay` at `timestampMs`
 * via O(log N) binary search.
 */
export function interpolateTimelinePosition(
  day: TimelineFusionDay,
  timestampMs: number
): { lat: number; lng: number } | null {
  const wps = day.waypoints;
  if (wps.length === 0) return null;
  if (wps.length === 1 || timestampMs <= wps[0].t) {
    return { lat: wps[0].lat, lng: wps[0].lng };
  }
  const last = wps[wps.length - 1];
  if (timestampMs >= last.t) {
    return { lat: last.lat, lng: last.lng };
  }

  let lo = 0;
  let hi = wps.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (wps[mid].t <= timestampMs) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }

  const w0 = wps[lo];
  const w1 = wps[Math.min(wps.length - 1, lo + 1)];
  const span = w1.t - w0.t;
  const t = span > 0 ? clamp((timestampMs - w0.t) / span, 0, 1) : 0;
  return {
    lat: lerp(w0.lat, w1.lat, t),
    lng: lerp(w0.lng, w1.lng, t),
  };
}

/**
 * Matches a photo timestamp to a loaded `TimelineFusionDay`, checking exact
 * local calendar span first with a ±25 min boundary tolerance.
 */
export function findMatchingTimelineDay(
  timestampMs: number,
  days: TimelineFusionDay[]
): TimelineFusionDay | null {
  const MARGIN_MS = 25 * 60_000;
  let bestDay: TimelineFusionDay | null = null;
  let bestDistMs = Infinity;

  for (const day of days) {
    if (
      timestampMs >= day.startTimeMs - MARGIN_MS &&
      timestampMs <= day.endTimeMs + MARGIN_MS
    ) {
      const dist =
        timestampMs < day.startTimeMs
          ? day.startTimeMs - timestampMs
          : timestampMs > day.endTimeMs
            ? timestampMs - day.endTimeMs
            : 0;
      if (dist < bestDistMs) {
        bestDistMs = dist;
        bestDay = day;
        if (dist === 0) break;
      }
    }
  }

  return bestDay;
}

/**
 * Computes sensor-fusion confidence score (`0..100`) from distance between photo
 * GPS and timeline interpolated position: `100%` when `<= 35m`, smooth decay
 * down to `20%` for distant outliers.
 */
export function computeGpsConfidence(distanceMeters: number): number {
  if (!Number.isFinite(distanceMeters) || distanceMeters <= 35) return 100;
  if (distanceMeters <= 150) {
    return Math.round(100 - ((distanceMeters - 35) / 115) * 18); // 100 -> 82
  }
  if (distanceMeters <= 500) {
    return Math.round(82 - ((distanceMeters - 150) / 350) * 37); // 82 -> 45
  }
  return Math.max(15, Math.round(45 - Math.min(30, (distanceMeters - 500) / 100)));
}

/**
 * Sensor-fuses a batch of photo candidates against the loaded Timeline days:
 * - Filters out screenshots/memes unless `includeScreenshots === true`
 * - Snaps noisy GPS points within 30m of a visited stop to the stop coordinate
 * - Places GPS-less indoor/Metro photos at the exact spline-interpolated position
 *   with `sourceType: 'timeline-inferred'` and `confidence: 78`
 * - Clusters same-day burst shots (`< 3 min` & `< 40m`) into shared `stackId`s.
 */
export function fuseAndClusterPhotos(
  candidates: RawPhotoCandidate[],
  fusionDays: TimelineFusionDay[],
  options: { includeScreenshots?: boolean } = {}
): {
  fused: FusedPhotoMetadata[];
  screenshotSkippedCount: number;
} {
  const includeScreenshots = Boolean(options.includeScreenshots);
  let screenshotSkippedCount = 0;

  const matched: Omit<FusedPhotoMetadata, 'stackId' | 'isStackCover'>[] = [];

  for (const cand of candidates) {
    if (cand.isScreenshot && !includeScreenshots) {
      screenshotSkippedCount++;
      continue;
    }

    const day = findMatchingTimelineDay(cand.timestampMs, fusionDays);
    if (!day) continue;

    const interp = interpolateTimelinePosition(day, cand.timestampMs);
    if (!interp) continue;

    let finalLat: number;
    let finalLng: number;
    let sourceType: PhotoSourceType = cand.sourceType;
    let distanceToRouteMeters = 0;
    let confidence = 78;

    const hasValidGps =
      cand.lat !== null &&
      cand.lng !== null &&
      isValidCoordinate(cand.lat, cand.lng);

    if (hasValidGps) {
      finalLat = cand.lat!;
      finalLng = cand.lng!;
      distanceToRouteMeters = Math.round(
        haversineMeters(finalLat, finalLng, interp.lat, interp.lng)
      );

      // Snap noisy points within 30m of any visited stop on that day
      for (const visit of day.visits) {
        const dStop = haversineMeters(finalLat, finalLng, visit.lat, visit.lng);
        if (dStop <= STOP_SNAP_RADIUS_M) {
          finalLat = visit.lat;
          finalLng = visit.lng;
          distanceToRouteMeters = Math.min(distanceToRouteMeters, Math.round(dStop));
          break;
        }
      }

      confidence = computeGpsConfidence(distanceToRouteMeters);
    } else {
      // Missing/zero GPS (indoor / Metro shots): exact timeline interpolation
      finalLat = interp.lat;
      finalLng = interp.lng;
      sourceType = 'timeline-inferred';
      distanceToRouteMeters = 0;
      confidence = 78;
    }

    const status: PhotoPinStatus =
      !cand.isScreenshot && confidence >= 85 ? 'confirmed' : 'pending';

    matched.push({
      id: cand.id,
      dayId: day.dayId,
      timestampMs: cand.timestampMs,
      lat: finalLat,
      lng: finalLng,
      sourceType,
      confidence,
      distanceToRouteMeters,
      status,
      isScreenshot: cand.isScreenshot,
      title: cand.title,
      cameraModel: cand.cameraModel,
      byteSize: cand.byteSize,
    });
  }

  // Burst-Moment Clustering: group photos on the same day within < 3 min & < 40m
  matched.sort((a, b) => {
    if (a.dayId !== b.dayId) return a.dayId.localeCompare(b.dayId);
    return a.timestampMs - b.timestampMs;
  });

  const groups: Array<typeof matched> = [];
  for (const item of matched) {
    const prevGroup = groups[groups.length - 1];
    if (prevGroup && prevGroup.length > 0) {
      const anchor = prevGroup[prevGroup.length - 1];
      const sameDay = anchor.dayId === item.dayId;
      const timeGapMs = Math.abs(item.timestampMs - anchor.timestampMs);
      const distM = haversineMeters(anchor.lat, anchor.lng, item.lat, item.lng);
      if (sameDay && timeGapMs < BURST_MAX_GAP_MS && distM < BURST_MAX_DIST_M) {
        prevGroup.push(item);
        continue;
      }
    }
    groups.push([item]);
  }

  const fused: FusedPhotoMetadata[] = [];
  let stackCounter = 0;
  for (const group of groups) {
    stackCounter++;
    const stackId = `stack-${group[0].dayId}-${stackCounter}`;
    // Choose highest-confidence (tie-break: largest file size) photo as stack cover
    let bestIdx = 0;
    for (let i = 1; i < group.length; i++) {
      const cur = group[i];
      const best = group[bestIdx];
      if (
        cur.confidence > best.confidence ||
        (cur.confidence === best.confidence &&
          (cur.byteSize ?? 0) > (best.byteSize ?? 0))
      ) {
        bestIdx = i;
      }
    }

    for (let i = 0; i < group.length; i++) {
      fused.push({
        ...group[i],
        stackId,
        isStackCover: i === bestIdx,
      });
    }
  }

  return { fused, screenshotSkippedCount };
}
