import type {
  MapStyleId,
  TransportMode,
  Trip,
  TripSummary,
} from '../types/timeline';
import { clamp } from '../utils/geo';
import {
  computeBoundsTileCoords,
  computeCorridorTileCoords,
  formatTileUrl,
  PRECACHE_CONCURRENCY,
  resolveStyleTileTemplates,
  TILE_CACHE_NAME,
  type TileCoord,
} from '../utils/tileCache';

export type MontageTimeframe =
  | { kind: 'ALL_TIME' }
  | { kind: 'YEAR'; year: string }
  | { kind: 'MONTH'; yearMonth: string };

export interface CuratedMontageChapter {
  tripId: string;
  dateKey: string;
  dateShort: string;
  title: string;
  caption: string;
  distanceM: number;
  durationMs: number;
  modes: TransportMode[];
  visitCount: number;
  isFavorite: boolean;
  score: number;
  signatureRank: number;
  startSec: number;
  endSec: number;
  durationSec: number;
  cumulativeDistanceStartM: number;
  cumulativeDistanceEndM: number;
}

export interface MontageTopModeItem {
  mode: TransportMode;
  dayCount: number;
  distanceM: number;
}

export interface MontagePlan {
  timeframe: MontageTimeframe;
  timeframeLabel: string;
  chapters: CuratedMontageChapter[];
  totalRuntimeSec: number;
  finaleStartSec: number;
  finaleDurationSec: number;
  dateRangeLabel: string;
  totalTimeframeDistanceM: number;
  totalActiveDurationMs: number;
  totalDaysInTimeframe: number;
  totalVisitedPlaces: number;
  topModes: MontageTopModeItem[];
}

export interface MontageCuratorOptions {
  minChapters?: number;
  maxChapters?: number;
  targetRuntimeSec?: number;
  finaleDurationSec?: number;
}

export interface MontageTilePrewarmResult {
  totalTiles: number;
  cachedHits: number;
  downloaded: number;
}

const MONTH_SHORT = [
  'JAN',
  'FEB',
  'MAR',
  'APR',
  'MAY',
  'JUN',
  'JUL',
  'AUG',
  'SEP',
  'OCT',
  'NOV',
  'DEC',
];

/**
 * Formats a `YYYY-MM-DD` date key as a crisp uppercase editorial token (`JAN 14`).
 */
export function formatDateKeyShort(dateKey: string): string {
  const parts = dateKey.split('-');
  if (parts.length !== 3) return dateKey.toUpperCase();
  const m = Number(parts[1]);
  const d = Number(parts[2]);
  const month = MONTH_SHORT[m - 1] ?? parts[1];
  const day = Number.isFinite(d) ? String(d).padStart(2, '0') : parts[2];
  return `${month} ${day}`;
}

export function formatMontageTimeframeLabel(tf: MontageTimeframe): string {
  if (tf.kind === 'ALL_TIME') return 'ALL-TIME';
  if (tf.kind === 'YEAR') return tf.year;
  const [y, m] = tf.yearMonth.split('-');
  const mIdx = Number(m) - 1;
  const monthName = MONTH_SHORT[mIdx] ?? m;
  return `${monthName} ${y}`;
}

/**
 * Lists all available timeframe choices (All-Time, every Year descending, and
 * every Year-Month descending) from the user's cached days index.
 */
export function listAvailableMontageTimeframes(
  days: TripSummary[]
): {
  years: string[];
  months: string[];
} {
  const yearSet = new Set<string>();
  const monthSet = new Set<string>();
  for (const d of days) {
    if (d.dateKey.length >= 4) {
      yearSet.add(d.dateKey.slice(0, 4));
    }
    if (d.yearMonth) {
      monthSet.add(d.yearMonth);
    } else if (d.dateKey.length >= 7) {
      monthSet.add(d.dateKey.slice(0, 7));
    }
  }
  const years = Array.from(yearSet).sort((a, b) => b.localeCompare(a));
  const months = Array.from(monthSet).sort((a, b) => b.localeCompare(a));
  return { years, months };
}

export function matchesMontageTimeframe(
  day: TripSummary,
  timeframe: MontageTimeframe
): boolean {
  if (timeframe.kind === 'ALL_TIME') return true;
  if (timeframe.kind === 'YEAR') {
    return day.dateKey.startsWith(`${timeframe.year}-`);
  }
  const ym = day.yearMonth || day.dateKey.slice(0, 7);
  return ym === timeframe.yearMonth;
}

/**
 * Deterministic signature chapter scoring combining:
 * 1. Total distance (log-scaled so rich urban days compete fairly with flights)
 * 2. Transport mode diversity (unique non-STILL modes)
 * 3. Unique stops / landmarks visited
 * 4. User Favorites boost
 */
export function scoreChapterCandidate(
  day: TripSummary,
  isFavorite: boolean
): number {
  const distKm = Math.max(
    0,
    Number.isFinite(day.distanceM) ? day.distanceM / 1000 : day.totalDistanceKm || 0
  );
  // Distance contribution (0..52 pts, smooth log curve)
  const distanceScore = distKm > 0 ? Math.min(52, Math.log1p(distKm) * 11.5) : 0;

  // Transport mode diversity (0..32 pts)
  const activeModes = new Set(day.modes.filter((m) => m !== 'STILL'));
  const modeScore = Math.min(32, activeModes.size * 9.5);

  // Unique stops visited (0..28 pts)
  const uniqueVisitNames = new Set(
    (day.visitNames || [])
      .map((n) => n.trim().toLowerCase())
      .filter((n) => n.length > 0 && n !== 'visited place')
  );
  const effectiveVisits = Math.max(day.visitCount || 0, uniqueVisitNames.size);
  const visitScore = Math.min(28, effectiveVisits * 5.2);

  // Active segment richness (0..10 pts)
  const segmentScore = Math.min(10, (day.segmentCount || 0) * 1.1);

  // User Favorites boost (+45 pts)
  const favoriteBoost = isFavorite ? 45 : 0;

  return Number(
    (distanceScore + modeScore + visitScore + segmentScore + favoriteBoost).toFixed(3)
  );
}

/**
 * Offline Chapter Curator:
 * Analyzes all cached days in the selected timeframe, selects the Top 12–16
 * Signature Chapters (or all available days if fewer), sorts them chronologically,
 * assigns exact montage timing (`~3.5s/chapter` + `6s` Woven Skyline Finale = `60s`),
 * and computes exact cumulative rolling odometer spans.
 */
export function curateMontagePlan(
  allDays: TripSummary[],
  timeframe: MontageTimeframe,
  favoriteDayKeys: Set<string> = new Set(),
  options: MontageCuratorOptions = {}
): MontagePlan {
  const maxChapters = clamp(options.maxChapters ?? 15, 1, 16);
  const targetRuntimeSec = clamp(options.targetRuntimeSec ?? 60, 12, 120);
  const finaleDurationSec = clamp(options.finaleDurationSec ?? 6, 3, 12);

  const matching = allDays.filter((d) => matchesMontageTimeframe(d, timeframe));
  const nonEmpty = matching.filter((d) => d.distanceM > 50 || d.visitCount > 0);
  const pool = nonEmpty.length > 0 ? nonEmpty : matching;

  const totalTimeframeDistanceM = matching.reduce(
    (sum, d) => sum + Math.max(0, d.distanceM || 0),
    0
  );
  const totalActiveDurationMs = matching.reduce(
    (sum, d) => sum + Math.max(0, d.durationMs || 0),
    0
  );

  // Aggregate top modes & unique visited places across the full timeframe
  const modeAgg = new Map<TransportMode, { dayCount: number; distanceM: number }>();
  const uniquePlaceKeys = new Set<string>();
  let visitCountFallback = 0;

  for (const d of matching) {
    visitCountFallback += d.visitCount || 0;
    for (const vName of d.visitNames || []) {
      const cleaned = vName.trim().toLowerCase();
      if (cleaned && cleaned !== 'visited place') {
        uniquePlaceKeys.add(cleaned);
      }
    }
    const activeModes = d.modes.filter((m) => m !== 'STILL');
    const shareM =
      activeModes.length > 0 ? (d.distanceM || 0) / activeModes.length : 0;
    for (const m of activeModes) {
      const prev = modeAgg.get(m);
      if (prev) {
        prev.dayCount += 1;
        prev.distanceM += shareM;
      } else {
        modeAgg.set(m, { dayCount: 1, distanceM: shareM });
      }
    }
  }

  const topModes: MontageTopModeItem[] = Array.from(modeAgg.entries())
    .map(([mode, stats]) => ({
      mode,
      dayCount: stats.dayCount,
      distanceM: Math.round(stats.distanceM),
    }))
    .sort((a, b) => b.distanceM - a.distanceM);

  const totalVisitedPlaces = Math.max(uniquePlaceKeys.size, visitCountFallback);

  if (pool.length === 0) {
    return {
      timeframe,
      timeframeLabel: formatMontageTimeframeLabel(timeframe),
      chapters: [],
      totalRuntimeSec: targetRuntimeSec,
      finaleStartSec: targetRuntimeSec - finaleDurationSec,
      finaleDurationSec,
      dateRangeLabel: formatMontageTimeframeLabel(timeframe),
      totalTimeframeDistanceM: 0,
      totalActiveDurationMs: 0,
      totalDaysInTimeframe: 0,
      totalVisitedPlaces: 0,
      topModes: [],
    };
  }

  // Score every day and pick Top 12–16 signature chapters
  const scored = pool
    .map((day) => {
      const isFav =
        favoriteDayKeys.has(day.dateKey) || favoriteDayKeys.has(day.id);
      return {
        day,
        isFav,
        score: scoreChapterCandidate(day, isFav),
      };
    })
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return b.day.distanceM - a.day.distanceM;
    });

  // Target 15 chapters (strictly within Top 12–16 when >=12 days exist)
  const pickCount = Math.min(pool.length, maxChapters);
  const picked = scored.slice(0, pickCount).map((entry, idx) => ({
    ...entry,
    signatureRank: idx + 1,
  }));

  // Sort chronologically (`dateKey` ascending)
  picked.sort((a, b) => a.day.dateKey.localeCompare(b.day.dateKey));

  // Compute exact timing so chapters (~3.5s each) + 6s Woven Skyline Finale = 60s
  const activeBudgetSec = Math.max(6, targetRuntimeSec - finaleDurationSec);
  const perChapterSec = activeBudgetSec / picked.length;

  // Compute chronological rolling odometer spans across the full timeframe
  const chronologicalAll = [...matching].sort((a, b) =>
    a.dateKey.localeCompare(b.dateKey)
  );
  const chapters: CuratedMontageChapter[] = [];
  let allIdx = 0;
  let runningTotalM = 0;

  for (let i = 0; i < picked.length; i++) {
    const item = picked[i];
    const startSec = Number((i * perChapterSec).toFixed(4));
    const endSec = Number(((i + 1) * perChapterSec).toFixed(4));

    // Accumulate all days up to (and including) this chapter's dateKey so the
    // rolling odometer reflects true cumulative km across the year
    const prevCumM = runningTotalM;
    while (
      allIdx < chronologicalAll.length &&
      chronologicalAll[allIdx].dateKey <= item.day.dateKey
    ) {
      runningTotalM += Math.max(0, chronologicalAll[allIdx].distanceM || 0);
      allIdx += 1;
    }

    // If last chapter, include any remaining days after it so odometer reaches 100%
    if (i === picked.length - 1) {
      while (allIdx < chronologicalAll.length) {
        runningTotalM += Math.max(0, chronologicalAll[allIdx].distanceM || 0);
        allIdx += 1;
      }
    }

    const startOdo = prevCumM;
    const endOdo = Math.max(startOdo, runningTotalM);
    const caption =
      item.day.visitNames?.find(
        (n) => n.trim().length > 0 && n.trim().toLowerCase() !== 'visited place'
      ) ?? item.day.title;

    chapters.push({
      tripId: item.day.id,
      dateKey: item.day.dateKey,
      dateShort: formatDateKeyShort(item.day.dateKey),
      title: item.day.title,
      caption,
      distanceM: Math.max(0, item.day.distanceM || 0),
      durationMs: Math.max(0, item.day.durationMs || 0),
      modes: item.day.modes,
      visitCount: item.day.visitCount,
      isFavorite: item.isFav,
      score: item.score,
      signatureRank: item.signatureRank,
      startSec,
      endSec,
      durationSec: Number(perChapterSec.toFixed(4)),
      cumulativeDistanceStartM: startOdo,
      cumulativeDistanceEndM: endOdo,
    });
  }

  const firstShort = chapters[0].dateShort;
  const lastShort = chapters[chapters.length - 1].dateShort;
  const dateRangeLabel =
    firstShort === lastShort ? firstShort : `${firstShort} → ${lastShort}`;

  return {
    timeframe,
    timeframeLabel: formatMontageTimeframeLabel(timeframe),
    chapters,
    totalRuntimeSec: targetRuntimeSec,
    finaleStartSec: activeBudgetSec,
    finaleDurationSec,
    dateRangeLabel,
    totalTimeframeDistanceM,
    totalActiveDurationMs,
    totalDaysInTimeframe: matching.length,
    totalVisitedPlaces,
    topModes,
  };
}

/**
 * Samples the live rolling odometer distance (meters) at any montage timestamp
 * `elapsedSec` in `[0, totalRuntimeSec]`, progressing smoothly and monotonically
 * from `0` to `plan.totalTimeframeDistanceM`.
 */
export function sampleRollingOdometerMeters(
  plan: MontagePlan,
  elapsedSec: number
): number {
  if (plan.chapters.length === 0 || !Number.isFinite(elapsedSec) || elapsedSec <= 0) {
    return 0;
  }
  if (elapsedSec >= plan.finaleStartSec) {
    return plan.totalTimeframeDistanceM;
  }

  for (let i = 0; i < plan.chapters.length; i++) {
    const ch = plan.chapters[i];
    if (elapsedSec <= ch.endSec || i === plan.chapters.length - 1) {
      const span = Math.max(1e-6, ch.endSec - ch.startSec);
      const t = clamp((elapsedSec - ch.startSec) / span, 0, 1);
      // Smooth ease-in-out curve for tactile rolling odometer feel
      const eased = t * t * (3 - 2 * t);
      return (
        ch.cumulativeDistanceStartM +
        (ch.cumulativeDistanceEndM - ch.cumulativeDistanceStartM) * eased
      );
    }
  }
  return plan.totalTimeframeDistanceM;
}

/**
 * Pre-warms `z = 11`, `z = 12`, and `z = 13` corridor tiles for every curated
 * montage chapter directly into `CacheStorage` (`chronomap-tiles-v2`) so rapid
 * 3.5s hyperlapse cuts never display unloaded tiles.
 */
export async function prewarmMontageChapterTiles(
  trips: Trip[],
  mapStyle: MapStyleId,
  onProgress?: (percent: number, stage: string) => void,
  options: {
    signal?: AbortSignal;
    liveTemplates?: string[];
    fetchFn?: typeof fetch;
    cacheStorage?: CacheStorage;
    timeoutMs?: number;
  } = {}
): Promise<MontageTilePrewarmResult> {
  if (trips.length === 0) {
    onProgress?.(100, 'Ready');
    return { totalTiles: 0, cachedHits: 0, downloaded: 0 };
  }

  const fetchFn =
    options.fetchFn ??
    (typeof window !== 'undefined' && typeof window.fetch === 'function'
      ? window.fetch.bind(window)
      : fetch);
  const cacheStorage =
    options.cacheStorage ??
    (typeof window !== 'undefined' && 'caches' in window
      ? window.caches
      : undefined);

  onProgress?.(5, 'Resolving tile corridor pyramid...');

  const templates = await resolveStyleTileTemplates(
    mapStyle,
    undefined,
    fetchFn,
    options.signal,
    options.liveTemplates
  );

  // Deduplicate z=11, z=12, z=13 tiles across all curated chapters
  const seen = new Set<string>();
  const uniqueTiles: TileCoord[] = [];
  const MAX_TOTAL_MONTAGE_TILES = 360;

  for (const trip of trips) {
    const bboxTiles = computeBoundsTileCoords(trip.bounds, [11, 12, 13], 1, 48);
    const corridorTiles =
      bboxTiles.length > 0
        ? bboxTiles
        : computeCorridorTileCoords(
            trip.waypoints.map((w) => ({ lat: w.lat, lng: w.lng })),
            [11, 12, 13],
            1,
            48
          );
    for (const tile of corridorTiles) {
      const key = `${tile.z}/${tile.x}/${tile.y}`;
      if (!seen.has(key)) {
        seen.add(key);
        uniqueTiles.push(tile);
        if (uniqueTiles.length >= MAX_TOTAL_MONTAGE_TILES) break;
      }
    }
    if (uniqueTiles.length >= MAX_TOTAL_MONTAGE_TILES) break;
  }

  const urls: string[] = [];
  for (const tpl of templates) {
    for (const tile of uniqueTiles) {
      urls.push(formatTileUrl(tpl, tile));
    }
  }

  if (urls.length === 0 || !cacheStorage) {
    onProgress?.(100, 'Chapters staged');
    return { totalTiles: urls.length, cachedHits: 0, downloaded: 0 };
  }

  let cache: Cache | null = null;
  try {
    cache = await cacheStorage.open(TILE_CACHE_NAME);
  } catch {
    cache = null;
  }

  if (!cache) {
    onProgress?.(100, 'Chapters staged');
    return { totalTiles: urls.length, cachedHits: 0, downloaded: 0 };
  }

  const timeoutMs = options.timeoutMs ?? 6000;
  const deadline = Date.now() + timeoutMs;
  let cursor = 0;
  let completed = 0;
  let cachedHits = 0;
  let downloaded = 0;
  const total = urls.length;

  const worker = async () => {
    while (cursor < total) {
      if (options.signal?.aborted || Date.now() > deadline) return;
      const idx = cursor++;
      const url = urls[idx];
      try {
        const hit = await cache!.match(url);
        if (hit) {
          cachedHits += 1;
        } else {
          const res = await fetchFn(url, { signal: options.signal });
          if (res.ok) {
            await cache!.put(url, res.clone());
            downloaded += 1;
          }
        }
      } catch {
        // Offline or aborted tile fetch
      }
      completed += 1;
      if (completed % 6 === 0 || completed === total) {
        const pct = Math.min(99, Math.round(10 + (completed / total) * 88));
        onProgress?.(pct, `Pre-warming z11–z13 tiles (${completed}/${total})...`);
      }
    }
  };

  const workers = Array.from(
    { length: Math.min(PRECACHE_CONCURRENCY, total) },
    () => worker()
  );
  await Promise.all(workers);

  onProgress?.(100, `Pre-warmed ${total} corridor tiles`);
  return { totalTiles: total, cachedHits, downloaded };
}
