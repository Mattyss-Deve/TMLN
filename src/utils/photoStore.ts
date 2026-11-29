import type {
  PhotoBurstStack,
  PhotoPin,
  PhotoPinStatus,
} from '../types/timeline';

export const PHOTO_DB_NAME = 'chronomap_photos_v1';
const PHOTO_DB_VERSION = 1;
const PINS_STORE = 'photo_pins';
const COVERS_STORE = 'day_covers';
const COVERS_MIRROR_KEY = 'chronomap_day_cover_photos_v1';

interface DayCoverRow {
  dayId: string;
  photoPinId: string;
  updatedAtMs: number;
}

function openPhotoDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(PHOTO_DB_NAME, PHOTO_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(PINS_STORE)) {
          const store = db.createObjectStore(PINS_STORE, { keyPath: 'id' });
          store.createIndex('by_dayId', 'dayId', { unique: false });
          store.createIndex('by_stackId', 'stackId', { unique: false });
        }
        if (!db.objectStoreNames.contains(COVERS_STORE)) {
          db.createObjectStore(COVERS_STORE, { keyPath: 'dayId' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Saves or updates a batch of PhotoPin records inside the dedicated
 * `chronomap_photos_v1` IndexedDB database (update-safe and isolated from
 * Timeline.json re-imports).
 */
export async function savePhotoPins(pins: PhotoPin[]): Promise<boolean> {
  if (pins.length === 0) return true;
  const db = await openPhotoDb();
  if (!db) return false;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(PINS_STORE, 'readwrite');
      const store = tx.objectStore(PINS_STORE);
      for (const pin of pins) {
        store.put(pin);
      }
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

export async function getAllPhotoPins(): Promise<PhotoPin[]> {
  const db = await openPhotoDb();
  if (!db) return [];

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(PINS_STORE, 'readonly');
      const req = tx.objectStore(PINS_STORE).getAll();
      req.onsuccess = () => {
        const rows = (req.result as PhotoPin[] | undefined) ?? [];
        db.close();
        rows.sort((a, b) => a.timestampMs - b.timestampMs);
        resolve(rows);
      };
      req.onerror = () => {
        db.close();
        resolve([]);
      };
    } catch {
      db.close();
      resolve([]);
    }
  });
}

export async function getPhotoPinsForDay(dayId: string): Promise<PhotoPin[]> {
  const db = await openPhotoDb();
  if (!db) return [];

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(PINS_STORE, 'readonly');
      const index = tx.objectStore(PINS_STORE).index('by_dayId');
      const req = index.getAll(dayId);
      req.onsuccess = () => {
        const rows = (req.result as PhotoPin[] | undefined) ?? [];
        db.close();
        rows.sort((a, b) => a.timestampMs - b.timestampMs);
        resolve(rows);
      };
      req.onerror = () => {
        db.close();
        resolve([]);
      };
    } catch {
      db.close();
      resolve([]);
    }
  });
}

export async function updatePhotoPinStatus(
  pinIds: string[],
  status: PhotoPinStatus
): Promise<boolean> {
  if (pinIds.length === 0) return true;
  const db = await openPhotoDb();
  if (!db) return false;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(PINS_STORE, 'readwrite');
      const store = tx.objectStore(PINS_STORE);
      for (const id of pinIds) {
        const getReq = store.get(id);
        getReq.onsuccess = () => {
          const existing = getReq.result as PhotoPin | undefined;
          if (existing) {
            store.put({ ...existing, status });
          }
        };
      }
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
    } catch {
      db.close();
      resolve(false);
    }
  });
}

export async function deletePhotoPinsForDay(dayId: string): Promise<boolean> {
  const db = await openPhotoDb();
  if (!db) return false;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction([PINS_STORE, COVERS_STORE], 'readwrite');
      const pinStore = tx.objectStore(PINS_STORE);
      const idx = pinStore.index('by_dayId');
      const cursorReq = idx.openKeyCursor(dayId);
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) {
          pinStore.delete(cursor.primaryKey);
          cursor.continue();
        }
      };
      tx.objectStore(COVERS_STORE).delete(dayId);
      tx.oncomplete = () => {
        db.close();
        const mirrored = loadMirroredDayCoverPhotoIds();
        if (dayId in mirrored) {
          delete mirrored[dayId];
          mirrorDayCoverPhotoIds(mirrored);
        }
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
    } catch {
      db.close();
      resolve(false);
    }
  });
}

export async function clearAllPhotoPins(): Promise<boolean> {
  const db = await openPhotoDb();
  if (!db) return false;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction([PINS_STORE, COVERS_STORE], 'readwrite');
      tx.objectStore(PINS_STORE).clear();
      tx.objectStore(COVERS_STORE).clear();
      tx.oncomplete = () => {
        db.close();
        mirrorDayCoverPhotoIds({});
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
    } catch {
      db.close();
      resolve(false);
    }
  });
}

function loadMirroredDayCoverPhotoIds(): Record<string, string> {
  if (typeof window === 'undefined' || !window.localStorage) return {};
  try {
    const raw = window.localStorage.getItem(COVERS_MIRROR_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof k === 'string' && typeof v === 'string' && v) {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function mirrorDayCoverPhotoIds(map: Record<string, string>): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(COVERS_MIRROR_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

export async function getDayCoverPhotoIds(): Promise<Record<string, string>> {
  const mirrored = loadMirroredDayCoverPhotoIds();
  const db = await openPhotoDb();
  if (!db) return mirrored;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(COVERS_STORE, 'readonly');
      const req = tx.objectStore(COVERS_STORE).getAll();
      req.onsuccess = () => {
        const rows = (req.result as DayCoverRow[] | undefined) ?? [];
        db.close();
        const map: Record<string, string> = { ...mirrored };
        for (const row of rows) {
          if (row.dayId && row.photoPinId) {
            map[row.dayId] = row.photoPinId;
          }
        }
        mirrorDayCoverPhotoIds(map);
        resolve(map);
      };
      req.onerror = () => {
        db.close();
        resolve(mirrored);
      };
    } catch {
      db.close();
      resolve(mirrored);
    }
  });
}

export async function setDayCoverPhotoId(
  dayId: string,
  photoPinId: string | null
): Promise<Record<string, string>> {
  const current = await getDayCoverPhotoIds();
  const next = { ...current };
  if (photoPinId) {
    next[dayId] = photoPinId;
  } else {
    delete next[dayId];
  }
  mirrorDayCoverPhotoIds(next);

  const db = await openPhotoDb();
  if (!db) return next;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(COVERS_STORE, 'readwrite');
      const store = tx.objectStore(COVERS_STORE);
      if (photoPinId) {
        store.put({
          dayId,
          photoPinId,
          updatedAtMs: Date.now(),
        } satisfies DayCoverRow);
      } else {
        store.delete(dayId);
      }
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });

  return next;
}

/**
 * Pure helper grouping PhotoPins (typically confirmed pins for a day) into
 * chronologically ordered Burst-Moment stacks, selecting the highest-confidence
 * / cover pin as each stack's visual lead.
 */
export function groupPhotoPinsIntoStacks(pins: PhotoPin[]): PhotoBurstStack[] {
  const byStack = new Map<string, PhotoPin[]>();
  for (const pin of pins) {
    const key = pin.stackId || pin.id;
    const arr = byStack.get(key);
    if (arr) {
      arr.push(pin);
    } else {
      byStack.set(key, [pin]);
    }
  }

  const stacks: PhotoBurstStack[] = [];
  for (const [stackId, members] of byStack) {
    members.sort((a, b) => a.timestampMs - b.timestampMs);
    const cover =
      members.find((m) => m.isStackCover) ??
      [...members].sort((a, b) => {
        if (b.confidence !== a.confidence) return b.confidence - a.confidence;
        return (b.byteSize ?? 0) - (a.byteSize ?? 0);
      })[0];

    stacks.push({
      stackId,
      dayId: cover.dayId,
      cover,
      photos: members,
      timestampMs: cover.timestampMs,
      lat: cover.lat,
      lng: cover.lng,
      confidence: cover.confidence,
    });
  }

  stacks.sort((a, b) => a.timestampMs - b.timestampMs);
  return stacks;
}

/**
 * Resolves the active Day Cover PhotoPin for a given `dayId`:
 * honors explicit `dayCoverPhotoIds[dayId]` first, otherwise falls back to the
 * highest-confidence confirmed photo for that day.
 */
export function resolveDayCoverPin(
  dayId: string,
  pins: PhotoPin[],
  dayCoverPhotoIds: Record<string, string>
): PhotoPin | null {
  const dayPins = pins.filter(
    (p) => p.dayId === dayId && p.status !== 'discarded'
  );
  if (dayPins.length === 0) return null;

  const explicitId = dayCoverPhotoIds[dayId];
  if (explicitId) {
    const found = dayPins.find((p) => p.id === explicitId);
    if (found) return found;
  }

  const confirmed = dayPins.filter((p) => p.status === 'confirmed');
  const pool = confirmed.length > 0 ? confirmed : dayPins;
  return [...pool].sort((a, b) => {
    if (b.confidence !== a.confidence) return b.confidence - a.confidence;
    return (b.byteSize ?? 0) - (a.byteSize ?? 0);
  })[0];
}
