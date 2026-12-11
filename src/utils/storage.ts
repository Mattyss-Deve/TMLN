import type { ChronoBakeCompileSummary } from '../types/timeline';

const DB_NAME = 'chronomap-cache-v1';
const DB_VERSION = 1;
const STORE_NAME = 'timeline_files';
const LATEST_KEY = 'latest';

const STARRED_STORAGE_KEY = 'chronomap.starred.v1';

export type StoredTimelineFormat = 'json' | 'chronomap';

export interface StoredTimelineRecord {
  file: File;
  fileName: string;
  savedAtMs: number;
  fileSizeBytes: number;
  format: StoredTimelineFormat;
  compileSummary?: ChronoBakeCompileSummary;
}

export interface StoredTimelinePresence {
  fileName: string;
  savedAtMs: number;
  fileSizeBytes: number;
  format: StoredTimelineFormat;
  compileSummary?: ChronoBakeCompileSummary;
}

interface RawStoredRecord {
  id: string;
  blob: Blob;
  fileName: string;
  savedAtMs: number;
  fileSizeBytes: number;
  format?: StoredTimelineFormat;
  compileSummary?: ChronoBakeCompileSummary;
}

function inferStoredFormat(
  fileName: string,
  explicit?: StoredTimelineFormat
): StoredTimelineFormat {
  if (explicit === 'chronomap' || explicit === 'json') return explicit;
  return fileName.toLowerCase().endsWith('.chronomap') ? 'chronomap' : 'json';
}

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Persists an imported Google Timeline JSON File/Blob into IndexedDB so reopening
 * ChronoMap restores the user's multi-year timeline automatically without re-importing.
 */
export async function saveTimelineToIndexedDB(
  file: File | Blob,
  fileName: string,
  options?: {
    format?: StoredTimelineFormat;
    compileSummary?: ChronoBakeCompileSummary;
  }
): Promise<boolean> {
  const db = await openCacheDb();
  if (!db) return false;

  const resolvedName = fileName || 'Timeline.json';
  const format = inferStoredFormat(resolvedName, options?.format);

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const record: RawStoredRecord = {
        id: LATEST_KEY,
        blob: file,
        fileName: resolvedName,
        savedAtMs: Date.now(),
        fileSizeBytes: file.size,
        format,
        compileSummary: options?.compileSummary,
      };
      store.put(record);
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

/**
 * Persists a compiled `.chronomap` binary `ArrayBuffer` into IndexedDB so
 * subsequent launches open in `< 200 ms` with zero JSON parsing.
 */
export async function saveChronoMapArchiveToIndexedDB(
  buffer: ArrayBuffer,
  fileName: string,
  compileSummary?: ChronoBakeCompileSummary
): Promise<boolean> {
  const blob = new Blob([buffer], { type: 'application/octet-stream' });
  const normalizedName = fileName.toLowerCase().endsWith('.chronomap')
    ? fileName
    : `${fileName.replace(/\.(json|zip)$/i, '') || 'Timeline'}.chronomap`;
  return saveTimelineToIndexedDB(blob, normalizedName, {
    format: 'chronomap',
    compileSummary,
  });
}

/**
 * Loads the last imported Google Timeline JSON file from IndexedDB, if present.
 */
export async function loadTimelineFromIndexedDB(): Promise<StoredTimelineRecord | null> {
  const db = await openCacheDb();
  if (!db) return null;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(LATEST_KEY);
      req.onsuccess = () => {
        const raw = req.result as RawStoredRecord | undefined;
        db.close();
        if (!raw || !raw.blob) {
          resolve(null);
          return;
        }
        const fileName = raw.fileName || 'Timeline.json';
        const format = inferStoredFormat(fileName, raw.format);
        const restoredFile = new File([raw.blob], fileName, {
          type:
            raw.blob.type ||
            (format === 'chronomap'
              ? 'application/octet-stream'
              : 'application/json'),
          lastModified: raw.savedAtMs || Date.now(),
        });
        resolve({
          file: restoredFile,
          fileName,
          savedAtMs: raw.savedAtMs || Date.now(),
          fileSizeBytes: raw.fileSizeBytes ?? raw.blob.size,
          format,
          compileSummary: raw.compileSummary,
        });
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
 * Checks whether a cached Timeline.json exists in IndexedDB and returns its
 * lightweight metadata (filename, size, timestamp) for the Launch Hub card.
 */
export async function getSavedTimelinePresenceFromIndexedDB(): Promise<StoredTimelinePresence | null> {
  const db = await openCacheDb();
  if (!db) return null;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(LATEST_KEY);
      req.onsuccess = () => {
        const raw = req.result as RawStoredRecord | undefined;
        db.close();
        if (!raw || !raw.blob) {
          resolve(null);
          return;
        }
        const fileName = raw.fileName || 'Timeline.json';
        resolve({
          fileName,
          savedAtMs: raw.savedAtMs || Date.now(),
          fileSizeBytes: raw.fileSizeBytes ?? raw.blob.size,
          format: inferStoredFormat(fileName, raw.format),
          compileSummary: raw.compileSummary,
        });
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
 * Clears the cached timeline file from IndexedDB.
 */
export async function clearTimelineFromIndexedDB(): Promise<void> {
  const db = await openCacheDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(LATEST_KEY);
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
}

/**
 * Loads bookmarked / starred trip or day IDs from localStorage.
 */
export function loadStarredTripIds(): string[] {
  if (typeof window === 'undefined' || !window.localStorage) {
    return [];
  }
  try {
    const raw = window.localStorage.getItem(STARRED_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v): v is string => typeof v === 'string');
  } catch {
    return [];
  }
}

/**
 * Saves bookmarked / starred trip or day IDs to localStorage.
 */
export function saveStarredTripIds(ids: string[]): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(STARRED_STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // Ignore storage quota errors
  }
}

/**
 * Pure helper to toggle a trip/day ID in the starred list.
 */
export function toggleStarredTripId(ids: string[], id: string): string[] {
  if (ids.includes(id)) {
    return ids.filter((item) => item !== id);
  }
  return [id, ...ids];
}

export type ChronoMapExportOutcome =
  | 'filesystem'
  | 'shared'
  | 'downloaded'
  | 'cancelled';

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(bytes.length, i + chunkSize));
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

/**
 * Exports a compiled `.chronomap` binary archive to device storage:
 * 1. Capacitor Filesystem plugin (if available in native runtime) -> Documents/Downloads
 * 2. Native OS Share Sheet (`navigator.share` with File) on mobile browsers/WebViews
 * 3. Direct browser Blob `<a download>` fallback
 */
export async function exportChronoMapBinaryFile(
  buffer: ArrayBuffer,
  fileName: string
): Promise<ChronoMapExportOutcome> {
  const safeName = fileName.toLowerCase().endsWith('.chronomap')
    ? fileName
    : `${fileName.replace(/\.(json|zip)$/i, '') || 'Timeline'}.chronomap`;

  // 1. Optional Capacitor Filesystem plugin bridge (if present in native shell)
  const capPlugins = (
    globalThis as unknown as {
      Capacitor?: {
        isNativePlatform?: () => boolean;
        Plugins?: {
          Filesystem?: {
            writeFile?: (opts: {
              path: string;
              data: string;
              directory?: string;
              recursive?: boolean;
            }) => Promise<unknown>;
          };
        };
      };
    }
  ).Capacitor;

  if (
    capPlugins?.isNativePlatform?.() &&
    typeof capPlugins.Plugins?.Filesystem?.writeFile === 'function'
  ) {
    try {
      await capPlugins.Plugins.Filesystem.writeFile({
        path: `Download/${safeName}`,
        data: arrayBufferToBase64(buffer),
        directory: 'EXTERNAL_STORAGE',
        recursive: true,
      });
      return 'filesystem';
    } catch {
      try {
        await capPlugins.Plugins.Filesystem.writeFile({
          path: safeName,
          data: arrayBufferToBase64(buffer),
          directory: 'DOCUMENTS',
          recursive: true,
        });
        return 'filesystem';
      } catch {
        // Fall through to native share / download
      }
    }
  }

  const blob = new Blob([buffer], { type: 'application/octet-stream' });

  // 2. Native Share Sheet (Android / iOS WebView)
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      const shareFile = new File([blob], safeName, {
        type: 'application/octet-stream',
      });
      const canShare =
        typeof navigator.canShare === 'function'
          ? navigator.canShare({ files: [shareFile] })
          : false;
      if (canShare) {
        await navigator.share({
          title: safeName,
          text: 'Pre-optimized ChronoMap .chronomap timeline archive',
          files: [shareFile],
        });
        return 'shared';
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return 'cancelled';
      }
      // Fall through to direct browser download
    }
  }

  // 3. Direct browser download fallback
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = safeName;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
  return 'downloaded';
}
