/// <reference lib="webworker" />
import type {
  PhotoImportProgress,
  PhotoImportSummary,
  PhotoPin,
  TimelineFusionDay,
} from '../types/timeline';
import {
  detectIsScreenshot,
  parseExifFromBuffer,
  parseTimestampFromFilename,
} from '../utils/exifParser';
import { savePhotoPins } from '../utils/photoStore';
import {
  extractZipEntryBytes,
  extractZipEntryText,
  readZipCentralDirectory,
  type StreamingZipEntry,
} from '../utils/streamingZip';
import {
  fuseAndClusterPhotos,
  isSidecarJsonPath,
  isSupportedPhotoPath,
  matchSidecarToMediaPath,
  parseTakeoutSidecarJson,
  type RawPhotoCandidate,
} from './photoFusion';

declare const self: DedicatedWorkerGlobalScope;

export type PhotoWorkerRequest =
  | {
      id: number;
      type: 'IMPORT_TAKEOUT_ZIP';
      file: File;
      fusionDays: TimelineFusionDay[];
      includeScreenshots: boolean;
    }
  | {
      id: number;
      type: 'IMPORT_PHOTO_FILES';
      files: File[];
      fusionDays: TimelineFusionDay[];
      includeScreenshots: boolean;
    };

export type PhotoWorkerResponse =
  | { id: number; type: 'PROGRESS'; progress: PhotoImportProgress }
  | { id: number; type: 'COMPLETE'; summary: PhotoImportSummary }
  | { id: number; type: 'ERROR'; message: string };

const MAX_THUMB_DIM = 480;
const THUMB_QUALITY = 0.82;

function getDirectoryKey(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx >= 0 ? path.slice(0, idx) : '';
}

function guessImageMime(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}

/**
 * Resizes a decoded image blob to max 480px via `OffscreenCanvas` (WebP 0.82
 * with JPEG 0.82 fallback) so photo thumbnails stay razor-sharp & lightweight.
 */
async function bakeThumbnailBlob(rawBlob: Blob): Promise<Blob> {
  if (
    typeof createImageBitmap !== 'function' ||
    typeof OffscreenCanvas === 'undefined'
  ) {
    return rawBlob;
  }

  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(rawBlob);
    const maxSide = Math.max(bitmap.width, bitmap.height);
    const scale = maxSide > MAX_THUMB_DIM ? MAX_THUMB_DIM / maxSide : 1;
    const targetW = Math.max(1, Math.round(bitmap.width * scale));
    const targetH = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = new OffscreenCanvas(targetW, targetH);
    const ctx = canvas.getContext('2d');
    if (!ctx) return rawBlob;

    ctx.drawImage(bitmap, 0, 0, targetW, targetH);

    // Prefer WebP 0.82, gracefully fallback to JPEG 0.82
    try {
      const webp = await canvas.convertToBlob({
        type: 'image/webp',
        quality: THUMB_QUALITY,
      });
      if (webp && webp.size > 0 && webp.type === 'image/webp') {
        return webp;
      }
    } catch {
      // Fallback to JPEG below
    }

    const jpeg = await canvas.convertToBlob({
      type: 'image/jpeg',
      quality: THUMB_QUALITY,
    });
    return jpeg && jpeg.size > 0 ? jpeg : rawBlob;
  } catch {
    return rawBlob;
  } finally {
    bitmap?.close();
  }
}

function makeStablePhotoId(seedStr: string, timestampMs: number): string {
  let h = 2166136261;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `photo-${timestampMs}-${(h >>> 0).toString(36)}`;
}

self.onmessage = async (event: MessageEvent<PhotoWorkerRequest>) => {
  const req = event.data;
  if (!req) return;

  const emitProgress = (progress: PhotoImportProgress) => {
    const msg: PhotoWorkerResponse = {
      id: req.id,
      type: 'PROGRESS',
      progress,
    };
    self.postMessage(msg);
  };

  try {
    if (req.fusionDays.length === 0) {
      throw new Error(
        'Load a Google Timeline first so ChronoMap can sensor-fuse your photos to your days.'
      );
    }

    if (req.type === 'IMPORT_TAKEOUT_ZIP') {
      // PASS 0: Zero-RAM Streaming ZIP Central Directory Scan
      emitProgress({
        phase: 'SCANNING',
        stage: `Scanning ZIP directory (${req.file.name})...`,
        percent: 4,
        scannedEntries: 0,
        sidecarCount: 0,
        matchedCount: 0,
        processedCount: 0,
        totalMatched: 0,
        screenshotSkippedCount: 0,
      });

      const entries = await readZipCentralDirectory(req.file);

      const mediaByDir = new Map<string, string[]>();
      const mediaEntryByPath = new Map<string, StreamingZipEntry>();
      const sidecarEntries: StreamingZipEntry[] = [];

      for (const entry of entries) {
        if (entry.isDirectory) continue;
        if (isSupportedPhotoPath(entry.name)) {
          mediaEntryByPath.set(entry.name, entry);
          const dir = getDirectoryKey(entry.name);
          const list = mediaByDir.get(dir);
          if (list) list.push(entry.name);
          else mediaByDir.set(dir, [entry.name]);
        } else if (isSidecarJsonPath(entry.name)) {
          sidecarEntries.push(entry);
        }
      }

      // PASS 1: Extract & parse ONLY `.json` sidecars via streaming slice + deflate-raw
      const candidates: RawPhotoCandidate[] = [];
      const mediaPathByCandidateId = new Map<string, string>();
      const matchedMediaPaths = new Set<string>();

      for (let i = 0; i < sidecarEntries.length; i++) {
        const scEntry = sidecarEntries[i];
        try {
          const text = await extractZipEntryText(req.file, scEntry);
          const json = JSON.parse(text);
          const fallbackName = scEntry.name.split('/').pop() ?? scEntry.name;
          const parsed = parseTakeoutSidecarJson(json, fallbackName);
          if (!parsed) continue;

          const dir = getDirectoryKey(scEntry.name);
          const dirMedia = mediaByDir.get(dir) ?? [];
          const mediaPath = matchSidecarToMediaPath(
            scEntry.name,
            parsed.title,
            dirMedia
          );
          if (!mediaPath) continue;

          const mediaEntry = mediaEntryByPath.get(mediaPath);
          if (!mediaEntry) continue;

          const id = makeStablePhotoId(mediaPath, parsed.timestampMs);
          matchedMediaPaths.add(mediaPath);
          mediaPathByCandidateId.set(id, mediaPath);
          candidates.push({
            id,
            fileName: mediaPath.split('/').pop() ?? mediaPath,
            title: parsed.title,
            timestampMs: parsed.timestampMs,
            lat: parsed.lat,
            lng: parsed.lng,
            sourceType: 'takeout-sidecar',
            isScreenshot: parsed.isScreenshot,
            cameraModel: parsed.cameraModel,
            byteSize: mediaEntry.uncompressedSize,
          });
        } catch {
          // Skip malformed/non-photo JSON files silently
        }

        if (i % 25 === 0 || i === sidecarEntries.length - 1) {
          const pct =
            8 + Math.round(((i + 1) / Math.max(1, sidecarEntries.length)) * 28);
          emitProgress({
            phase: 'SCANNING',
            stage: `Reading sidecar metadata (${i + 1}/${sidecarEntries.length})...`,
            percent: pct,
            scannedEntries: entries.length,
            sidecarCount: sidecarEntries.length,
            matchedCount: candidates.length,
            processedCount: 0,
            totalMatched: 0,
            screenshotSkippedCount: 0,
          });
        }
      }

      // Fallback for media inside ZIP without sidecars: use filename timestamp if present
      for (const [mediaPath, mediaEntry] of mediaEntryByPath) {
        if (matchedMediaPaths.has(mediaPath)) continue;
        const base = mediaPath.split('/').pop() ?? mediaPath;
        const fnTs = parseTimestampFromFilename(base);
        if (!fnTs) continue;
        const id = makeStablePhotoId(mediaPath, fnTs);
        mediaPathByCandidateId.set(id, mediaPath);
        candidates.push({
          id,
          fileName: base,
          title: base,
          timestampMs: fnTs,
          lat: null,
          lng: null,
          sourceType: 'timeline-inferred',
          isScreenshot: detectIsScreenshot(base),
          byteSize: mediaEntry.uncompressedSize,
        });
      }

      // PASS 2: Sensor-Fusion & Burst-Moment Clustering
      emitProgress({
        phase: 'FUSING',
        stage: `Sensor-fusing ${candidates.length} photos to timeline...`,
        percent: 40,
        scannedEntries: entries.length,
        sidecarCount: sidecarEntries.length,
        matchedCount: candidates.length,
        processedCount: 0,
        totalMatched: 0,
        screenshotSkippedCount: 0,
      });

      const { fused, screenshotSkippedCount } = fuseAndClusterPhotos(
        candidates,
        req.fusionDays,
        { includeScreenshots: req.includeScreenshots }
      );

      // PASS 3: Selective Decompression & 480px Thumbnail Baking ONLY for matched photos
      const totalMatched = fused.length;
      const batch: PhotoPin[] = [];
      let processedCount = 0;
      let confirmedCount = 0;
      let pendingCount = 0;
      const matchedDaySet = new Set<string>();
      const stackSet = new Set<string>();

      for (let i = 0; i < fused.length; i++) {
        const meta = fused[i];
        const mediaPath = mediaPathByCandidateId.get(meta.id);
        const mediaEntry = mediaPath ? mediaEntryByPath.get(mediaPath) : undefined;
        if (!mediaEntry) continue;

        try {
          const bytes = await extractZipEntryBytes(req.file, mediaEntry);
          const safeCopy = new Uint8Array(bytes.byteLength);
          safeCopy.set(bytes);
          const rawBlob = new Blob([safeCopy], {
            type: guessImageMime(mediaEntry.name),
          });
          const thumbnailBlob = await bakeThumbnailBlob(rawBlob);

          const pin: PhotoPin = {
            id: meta.id,
            dayId: meta.dayId,
            timestampMs: meta.timestampMs,
            lat: meta.lat,
            lng: meta.lng,
            sourceType: meta.sourceType,
            confidence: meta.confidence,
            distanceToRouteMeters: meta.distanceToRouteMeters,
            status: meta.status,
            isScreenshot: meta.isScreenshot,
            title: meta.title,
            cameraModel: meta.cameraModel,
            thumbnailBlob,
            stackId: meta.stackId,
            isStackCover: meta.isStackCover,
            byteSize: meta.byteSize,
          };

          batch.push(pin);
          processedCount++;
          matchedDaySet.add(pin.dayId);
          stackSet.add(pin.stackId);
          if (pin.status === 'confirmed') confirmedCount++;
          else pendingCount++;

          if (batch.length >= 12) {
            await savePhotoPins(batch.splice(0, batch.length));
          }
        } catch {
          // Skip unreadable/corrupt image entries cleanly
        }

        const pct = 42 + Math.round(((i + 1) / Math.max(1, totalMatched)) * 56);
        emitProgress({
          phase: 'BAKING',
          stage: `Baking thumbnails (${processedCount}/${totalMatched})...`,
          percent: pct,
          scannedEntries: entries.length,
          sidecarCount: sidecarEntries.length,
          matchedCount: totalMatched,
          processedCount,
          totalMatched,
          screenshotSkippedCount,
        });
      }

      if (batch.length > 0) {
        await savePhotoPins(batch);
      }

      const summary: PhotoImportSummary = {
        importedCount: processedCount,
        confirmedCount,
        pendingCount,
        stackCount: stackSet.size,
        screenshotSkippedCount,
        matchedDayIds: Array.from(matchedDaySet).sort(),
      };

      emitProgress({
        phase: 'COMPLETE',
        stage: `Imported ${processedCount} photo${processedCount === 1 ? '' : 's'}`,
        percent: 100,
        scannedEntries: entries.length,
        sidecarCount: sidecarEntries.length,
        matchedCount: totalMatched,
        processedCount,
        totalMatched,
        screenshotSkippedCount,
      });

      const doneMsg: PhotoWorkerResponse = {
        id: req.id,
        type: 'COMPLETE',
        summary,
      };
      self.postMessage(doneMsg);
      return;
    }

    // =========================================================================
    // DIRECT MULTI-PHOTO / FOLDER IMPORT (EXIF + Filename Timestamp Fallback)
    // =========================================================================
    const files = req.files;
    const candidates: RawPhotoCandidate[] = [];
    const fileByCandidateId = new Map<string, File>();

    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      if (!isSupportedPhotoPath(f.name) && !f.type.startsWith('image/')) continue;

      // Read first 128 KB only for fast zero-RAM EXIF parsing
      const headBuf = await f.slice(0, Math.min(f.size, 131_072)).arrayBuffer();
      const exif = parseExifFromBuffer(headBuf);
      const timestampMs =
        exif.timestampMs ??
        parseTimestampFromFilename(f.name) ??
        (f.lastModified > 0 ? f.lastModified : null);

      if (!timestampMs) continue;

      const id = makeStablePhotoId(`${f.name}:${f.size}`, timestampMs);
      fileByCandidateId.set(id, f);
      candidates.push({
        id,
        fileName: f.name,
        title: f.name.replace(/\.[^.]+$/, ''),
        timestampMs,
        lat: exif.lat,
        lng: exif.lng,
        sourceType: exif.lat !== null && exif.lng !== null ? 'exif' : 'timeline-inferred',
        isScreenshot: detectIsScreenshot(f.name),
        cameraModel: exif.cameraModel,
        byteSize: f.size,
      });

      if (i % 10 === 0 || i === files.length - 1) {
        const pct = Math.round(((i + 1) / Math.max(1, files.length)) * 38);
        emitProgress({
          phase: 'SCANNING',
          stage: `Reading EXIF metadata (${i + 1}/${files.length})...`,
          percent: pct,
          scannedEntries: files.length,
          sidecarCount: 0,
          matchedCount: candidates.length,
          processedCount: 0,
          totalMatched: 0,
          screenshotSkippedCount: 0,
        });
      }
    }

    const { fused, screenshotSkippedCount } = fuseAndClusterPhotos(
      candidates,
      req.fusionDays,
      { includeScreenshots: req.includeScreenshots }
    );

    const totalMatched = fused.length;
    const batch: PhotoPin[] = [];
    let processedCount = 0;
    let confirmedCount = 0;
    let pendingCount = 0;
    const matchedDaySet = new Set<string>();
    const stackSet = new Set<string>();

    for (let i = 0; i < fused.length; i++) {
      const meta = fused[i];
      const f = fileByCandidateId.get(meta.id);
      if (!f) continue;

      try {
        const thumbnailBlob = await bakeThumbnailBlob(f);
        const pin: PhotoPin = {
          id: meta.id,
          dayId: meta.dayId,
          timestampMs: meta.timestampMs,
          lat: meta.lat,
          lng: meta.lng,
          sourceType: meta.sourceType,
          confidence: meta.confidence,
          distanceToRouteMeters: meta.distanceToRouteMeters,
          status: meta.status,
          isScreenshot: meta.isScreenshot,
          title: meta.title,
          cameraModel: meta.cameraModel,
          thumbnailBlob,
          stackId: meta.stackId,
          isStackCover: meta.isStackCover,
          byteSize: meta.byteSize,
        };
        batch.push(pin);
        processedCount++;
        matchedDaySet.add(pin.dayId);
        stackSet.add(pin.stackId);
        if (pin.status === 'confirmed') confirmedCount++;
        else pendingCount++;

        if (batch.length >= 12) {
          await savePhotoPins(batch.splice(0, batch.length));
        }
      } catch {
        // Skip unreadable image file
      }

      const pct = 42 + Math.round(((i + 1) / Math.max(1, totalMatched)) * 56);
      emitProgress({
        phase: 'BAKING',
        stage: `Baking thumbnails (${processedCount}/${totalMatched})...`,
        percent: pct,
        scannedEntries: files.length,
        sidecarCount: 0,
        matchedCount: totalMatched,
        processedCount,
        totalMatched,
        screenshotSkippedCount,
      });
    }

    if (batch.length > 0) {
      await savePhotoPins(batch);
    }

    const summary: PhotoImportSummary = {
      importedCount: processedCount,
      confirmedCount,
      pendingCount,
      stackCount: stackSet.size,
      screenshotSkippedCount,
      matchedDayIds: Array.from(matchedDaySet).sort(),
    };

    emitProgress({
      phase: 'COMPLETE',
      stage: `Imported ${processedCount} photo${processedCount === 1 ? '' : 's'}`,
      percent: 100,
      scannedEntries: files.length,
      sidecarCount: 0,
      matchedCount: totalMatched,
      processedCount,
      totalMatched,
      screenshotSkippedCount,
    });

    const doneMsg: PhotoWorkerResponse = {
      id: req.id,
      type: 'COMPLETE',
      summary,
    };
    self.postMessage(doneMsg);
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : 'Unexpected error during Google Takeout photo co-import.';
    const errMsg: PhotoWorkerResponse = {
      id: req.id,
      type: 'ERROR',
      message,
    };
    self.postMessage(errMsg);
  }
};
