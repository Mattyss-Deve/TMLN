import type {
  CachedTimelineSummary,
  PlaceCategoryId,
  TimelineSummaryIndex,
  TimelineViewMode,
  UserDaysMetadata,
} from '../types/timeline';
import { getCoordKey } from './geocoder';

export const USER_DAYS_STORAGE_KEY = 'chronomap_user_days_v1';
const CACHED_SUMMARY_STORAGE_KEY = 'chronomap_cached_summary_v1';

// Legacy v1.2–v1.7 keys migrated seamlessly on first load
const LEGACY_STARRED_KEY = 'chronomap.starred.v1';
const LEGACY_NICKNAMES_KEY = 'chronomap.nicknames.v1';

// Version-stable IndexedDB mirror surviving APK updates and Timeline re-imports
const META_DB_NAME = 'chronomap_user_metadata_v1';
const META_DB_VERSION = 1;
const META_STORE_NAME = 'kv_store';

export function createEmptyUserDaysMetadata(): UserDaysMetadata {
  return {
    favoriteDayIds: [],
    customDayTitles: {},
    deletedDayIds: [],
    placeNicknames: {},
    placeCategories: {},
    updatedAtMs: 0,
  };
}

/**
 * Computes the update-safe canonical key for a Day or Journey entry.
 * Days are keyed by local calendar date (`YYYY-MM-DD`) so re-importing a
 * Google `Timeline.json` or upgrading the APK never orphans user edits.
 */
export function getDayMetaKey(item: {
  id: string;
  dateKey: string;
  viewMode?: TimelineViewMode;
}): string {
  if (item.viewMode === 'DAY' || item.id.startsWith('day-')) {
    return item.dateKey || item.id;
  }
  return item.id;
}

function normalizeLegacyFavoriteId(id: string): string {
  if (id.startsWith('day-') && id.length >= 14) {
    return id.slice(4);
  }
  return id;
}

function sanitizeStringArray(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of val) {
    if (typeof item === 'string' && item.trim() && !seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

function sanitizeStringRecord(val: unknown): Record<string, string> {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    if (typeof k === 'string' && typeof v === 'string' && v.trim()) {
      out[k] = v.trim();
    }
  }
  return out;
}

const VALID_PLACE_CATEGORIES = new Set<PlaceCategoryId>([
  'home',
  'work',
  'cafe',
  'transit',
  'landmark',
]);

function sanitizeCategoryRecord(val: unknown): Record<string, PlaceCategoryId> {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return {};
  const out: Record<string, PlaceCategoryId> = {};
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    if (
      typeof k === 'string' &&
      typeof v === 'string' &&
      VALID_PLACE_CATEGORIES.has(v as PlaceCategoryId)
    ) {
      out[k] = v as PlaceCategoryId;
    }
  }
  return out;
}

function normalizeMetadata(raw: unknown): UserDaysMetadata {
  if (!raw || typeof raw !== 'object') {
    return createEmptyUserDaysMetadata();
  }
  const obj = raw as Partial<UserDaysMetadata>;
  return {
    favoriteDayIds: sanitizeStringArray(obj.favoriteDayIds),
    customDayTitles: sanitizeStringRecord(obj.customDayTitles),
    deletedDayIds: sanitizeStringArray(obj.deletedDayIds),
    placeNicknames: sanitizeStringRecord(obj.placeNicknames),
    placeCategories: sanitizeCategoryRecord(obj.placeCategories),
    updatedAtMs:
      typeof obj.updatedAtMs === 'number' && Number.isFinite(obj.updatedAtMs)
        ? obj.updatedAtMs
        : 0,
  };
}

function openMetadataDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(META_DB_NAME, META_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(META_STORE_NAME)) {
          db.createObjectStore(META_STORE_NAME, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function mirrorUserDaysMetadataToIndexedDB(
  meta: UserDaysMetadata
): Promise<boolean> {
  const db = await openMetadataDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(META_STORE_NAME, 'readwrite');
      tx.objectStore(META_STORE_NAME).put({
        key: USER_DAYS_STORAGE_KEY,
        value: meta,
      });
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
      tx.onabort = () => {
        db.close();
        resolve(false);
      };
    } catch {
      db.close();
      resolve(false);
    }
  });
}

export async function loadUserDaysMetadataFromIndexedDB(): Promise<UserDaysMetadata | null> {
  const db = await openMetadataDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(META_STORE_NAME, 'readonly');
      const req = tx.objectStore(META_STORE_NAME).get(USER_DAYS_STORAGE_KEY);
      req.onsuccess = () => {
        const row = req.result as { key: string; value?: unknown } | undefined;
        db.close();
        if (!row || !row.value) {
          resolve(null);
          return;
        }
        resolve(normalizeMetadata(row.value));
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

/**
 * Synchronously loads `chronomap_user_days_v1` from `localStorage`, automatically
 * migrating any legacy v1.2–v1.7 starred IDs (`chronomap.starred.v1`) and place
 * nicknames (`chronomap.nicknames.v1`) so zero prior user customizations are lost.
 */
export function loadUserDaysMetadata(): UserDaysMetadata {
  if (typeof window === 'undefined' || !window.localStorage) {
    return createEmptyUserDaysMetadata();
  }

  try {
    const raw = window.localStorage.getItem(USER_DAYS_STORAGE_KEY);
    if (raw) {
      return normalizeMetadata(JSON.parse(raw));
    }

    // First run on v1.8.0: migrate legacy starred + nicknames seamlessly
    const migrated = createEmptyUserDaysMetadata();
    let didMigrate = false;

    const legacyStarredRaw = window.localStorage.getItem(LEGACY_STARRED_KEY);
    if (legacyStarredRaw) {
      try {
        const parsed = JSON.parse(legacyStarredRaw);
        if (Array.isArray(parsed)) {
          const normalized = sanitizeStringArray(
            parsed.map((id) =>
              typeof id === 'string' ? normalizeLegacyFavoriteId(id) : ''
            )
          );
          if (normalized.length > 0) {
            migrated.favoriteDayIds = normalized;
            didMigrate = true;
          }
        }
      } catch {
        // Ignore corrupt legacy data
      }
    }

    const legacyNickRaw = window.localStorage.getItem(LEGACY_NICKNAMES_KEY);
    if (legacyNickRaw) {
      try {
        const parsed = JSON.parse(legacyNickRaw);
        const sanitized = sanitizeStringRecord(parsed);
        if (Object.keys(sanitized).length > 0) {
          migrated.placeNicknames = sanitized;
          didMigrate = true;
        }
      } catch {
        // Ignore corrupt legacy data
      }
    }

    if (didMigrate) {
      migrated.updatedAtMs = Date.now();
      saveUserDaysMetadata(migrated);
    }

    return migrated;
  } catch {
    return createEmptyUserDaysMetadata();
  }
}

/**
 * Saves `chronomap_user_days_v1` synchronously to `localStorage` AND mirrors it
 * asynchronously into IndexedDB so APK updates or cache clears never wipe edits.
 */
export function saveUserDaysMetadata(meta: UserDaysMetadata): void {
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(USER_DAYS_STORAGE_KEY, JSON.stringify(meta));
      // Keep legacy nickname key mirrored for seamless compatibility
      window.localStorage.setItem(
        LEGACY_NICKNAMES_KEY,
        JSON.stringify(meta.placeNicknames)
      );
    } catch {
      // Ignore storage quota errors
    }
  }
  void mirrorUserDaysMetadataToIndexedDB(meta);
}

/**
 * Reconciles `localStorage` with the IndexedDB mirror on startup so if Android
 * WebView clears `localStorage` or migrates across APK builds, IndexedDB restores it.
 */
export async function hydrateUserDaysMetadata(): Promise<UserDaysMetadata> {
  const local = loadUserDaysMetadata();
  const idb = await loadUserDaysMetadataFromIndexedDB();
  if (!idb) {
    if (local.updatedAtMs > 0) {
      void mirrorUserDaysMetadataToIndexedDB(local);
    }
    return local;
  }

  if (idb.updatedAtMs > local.updatedAtMs) {
    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        window.localStorage.setItem(USER_DAYS_STORAGE_KEY, JSON.stringify(idb));
        window.localStorage.setItem(
          LEGACY_NICKNAMES_KEY,
          JSON.stringify(idb.placeNicknames)
        );
      } catch {
        // Ignore quota errors
      }
    }
    return idb;
  }

  if (local.updatedAtMs > idb.updatedAtMs) {
    void mirrorUserDaysMetadataToIndexedDB(local);
  }
  return local;
}

// --- Pure query helpers ---

export function isDayFavorite(
  meta: UserDaysMetadata,
  item: { id: string; dateKey: string; viewMode?: TimelineViewMode }
): boolean {
  const key = getDayMetaKey(item);
  return (
    meta.favoriteDayIds.includes(key) || meta.favoriteDayIds.includes(item.id)
  );
}

export function isDayDeleted(
  meta: UserDaysMetadata,
  item: { id: string; dateKey: string; viewMode?: TimelineViewMode }
): boolean {
  const key = getDayMetaKey(item);
  return (
    meta.deletedDayIds.includes(key) || meta.deletedDayIds.includes(item.id)
  );
}

export function resolveDayTitle(
  meta: UserDaysMetadata,
  item: { id: string; dateKey: string; title: string; viewMode?: TimelineViewMode }
): string {
  const key = getDayMetaKey(item);
  return meta.customDayTitles[key] || meta.customDayTitles[item.id] || item.title;
}

// --- Pure immutable mutators ---

export function toggleFavoriteDayMetadata(
  meta: UserDaysMetadata,
  dayKey: string,
  legacyId?: string
): UserDaysMetadata {
  const isFav =
    meta.favoriteDayIds.includes(dayKey) ||
    (legacyId ? meta.favoriteDayIds.includes(legacyId) : false);
  const nextFavorites = isFav
    ? meta.favoriteDayIds.filter((id) => id !== dayKey && id !== legacyId)
    : [dayKey, ...meta.favoriteDayIds.filter((id) => id !== dayKey && id !== legacyId)];
  return {
    ...meta,
    favoriteDayIds: nextFavorites,
    updatedAtMs: Date.now(),
  };
}

export function setCustomDayTitleMetadata(
  meta: UserDaysMetadata,
  dayKey: string,
  title: string,
  legacyId?: string
): UserDaysMetadata {
  const trimmed = title.trim();
  const nextTitles = { ...meta.customDayTitles };
  if (legacyId && legacyId !== dayKey) {
    delete nextTitles[legacyId];
  }
  if (trimmed) {
    nextTitles[dayKey] = trimmed;
  } else {
    delete nextTitles[dayKey];
  }
  return {
    ...meta,
    customDayTitles: nextTitles,
    updatedAtMs: Date.now(),
  };
}

export function deleteDayMetadata(
  meta: UserDaysMetadata,
  dayKey: string
): UserDaysMetadata {
  if (meta.deletedDayIds.includes(dayKey)) return meta;
  return {
    ...meta,
    deletedDayIds: [dayKey, ...meta.deletedDayIds],
    updatedAtMs: Date.now(),
  };
}

export function restoreAllDeletedDaysMetadata(
  meta: UserDaysMetadata
): UserDaysMetadata {
  if (meta.deletedDayIds.length === 0) return meta;
  return {
    ...meta,
    deletedDayIds: [],
    updatedAtMs: Date.now(),
  };
}

export function setPlaceNicknameMetadata(
  meta: UserDaysMetadata,
  lat: number,
  lng: number,
  nickname: string,
  category?: PlaceCategoryId | null
): UserDaysMetadata {
  const coordKey = getCoordKey(lat, lng);
  const trimmed = nickname.trim();
  const nextNicknames = { ...meta.placeNicknames };
  if (trimmed) {
    nextNicknames[coordKey] = trimmed;
  } else {
    delete nextNicknames[coordKey];
  }

  let nextCategories = meta.placeCategories ? { ...meta.placeCategories } : {};
  if (category !== undefined) {
    if (category === null) {
      delete nextCategories[coordKey];
    } else if (VALID_PLACE_CATEGORIES.has(category)) {
      nextCategories[coordKey] = category;
    }
  }

  return {
    ...meta,
    placeNicknames: nextNicknames,
    placeCategories: nextCategories,
    updatedAtMs: Date.now(),
  };
}

// --- Cached Timeline Summary for Launch Hub "Resume Saved Timeline" Card ---

export function buildCachedTimelineSummary(
  fileName: string,
  index: TimelineSummaryIndex
): CachedTimelineSummary {
  const days = index.days;
  let earliestDateKey: string | null = null;
  let latestDateKey: string | null = null;
  for (const d of days) {
    if (!earliestDateKey || d.dateKey < earliestDateKey) {
      earliestDateKey = d.dateKey;
    }
    if (!latestDateKey || d.dateKey > latestDateKey) {
      latestDateKey = d.dateKey;
    }
  }
  return {
    fileName: fileName || 'Timeline.json',
    totalDays: index.stats.totalDays,
    totalJourneys: index.stats.totalTrips,
    totalDistanceM: index.stats.totalDistanceM,
    earliestDateKey,
    latestDateKey,
    savedAtMs: Date.now(),
  };
}

export function loadCachedTimelineSummary(): CachedTimelineSummary | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(CACHED_SUMMARY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedTimelineSummary>;
    if (
      typeof parsed.fileName !== 'string' ||
      typeof parsed.totalDays !== 'number' ||
      typeof parsed.totalDistanceM !== 'number'
    ) {
      return null;
    }
    return {
      fileName: parsed.fileName,
      totalDays: parsed.totalDays,
      totalJourneys: typeof parsed.totalJourneys === 'number' ? parsed.totalJourneys : 0,
      totalDistanceM: parsed.totalDistanceM,
      earliestDateKey:
        typeof parsed.earliestDateKey === 'string' ? parsed.earliestDateKey : null,
      latestDateKey:
        typeof parsed.latestDateKey === 'string' ? parsed.latestDateKey : null,
      savedAtMs: typeof parsed.savedAtMs === 'number' ? parsed.savedAtMs : 0,
    };
  } catch {
    return null;
  }
}

export function saveCachedTimelineSummary(summary: CachedTimelineSummary): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(CACHED_SUMMARY_STORAGE_KEY, JSON.stringify(summary));
  } catch {
    // Ignore storage quota errors
  }
}
