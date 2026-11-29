import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  PhotoImportProgress,
  PhotoImportSummary,
  TimelineFusionDay,
} from '../types/timeline';
import type {
  PhotoWorkerRequest,
  PhotoWorkerResponse,
} from './photoImport.worker';

export class PhotoImportWorkerClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending: {
    id: number;
    resolve: (summary: PhotoImportSummary) => void;
    reject: (err: Error) => void;
    onProgress?: (progress: PhotoImportProgress) => void;
  } | null = null;

  private ensureWorker(): Worker {
    if (!this.worker) {
      const worker = new Worker(
        new URL('./photoImport.worker.ts', import.meta.url),
        { type: 'module' }
      );
      worker.onmessage = (event: MessageEvent<PhotoWorkerResponse>) => {
        const msg = event.data;
        if (!msg || !this.pending || this.pending.id !== msg.id) return;

        if (msg.type === 'PROGRESS') {
          this.pending.onProgress?.(msg.progress);
          return;
        }

        const current = this.pending;
        this.pending = null;
        if (msg.type === 'COMPLETE') {
          current.resolve(msg.summary);
        } else if (msg.type === 'ERROR') {
          current.reject(new Error(msg.message));
        }
      };
      worker.onerror = (event) => {
        const err = new Error(event.message || 'Photo import worker crashed.');
        if (this.pending) {
          this.pending.reject(err);
          this.pending = null;
        }
      };
      this.worker = worker;
    }
    return this.worker;
  }

  public importTakeoutZip(
    file: File,
    fusionDays: TimelineFusionDay[],
    includeScreenshots: boolean,
    onProgress?: (progress: PhotoImportProgress) => void
  ): Promise<PhotoImportSummary> {
    if (this.pending) this.cancel();
    const id = this.nextId++;
    const worker = this.ensureWorker();
    return new Promise<PhotoImportSummary>((resolve, reject) => {
      this.pending = { id, resolve, reject, onProgress };
      const req: PhotoWorkerRequest = {
        id,
        type: 'IMPORT_TAKEOUT_ZIP',
        file,
        fusionDays,
        includeScreenshots,
      };
      worker.postMessage(req);
    });
  }

  public importPhotoFiles(
    files: File[],
    fusionDays: TimelineFusionDay[],
    includeScreenshots: boolean,
    onProgress?: (progress: PhotoImportProgress) => void
  ): Promise<PhotoImportSummary> {
    if (this.pending) this.cancel();
    const id = this.nextId++;
    const worker = this.ensureWorker();
    return new Promise<PhotoImportSummary>((resolve, reject) => {
      this.pending = { id, resolve, reject, onProgress };
      const req: PhotoWorkerRequest = {
        id,
        type: 'IMPORT_PHOTO_FILES',
        files,
        fusionDays,
        includeScreenshots,
      };
      worker.postMessage(req);
    });
  }

  public cancel(): void {
    if (this.pending) {
      this.pending.reject(new Error('Photo import cancelled.'));
      this.pending = null;
    }
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }

  public destroy(): void {
    this.cancel();
  }
}

export function usePhotoImportWorker() {
  const clientRef = useRef<PhotoImportWorkerClient | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  const [progress, setProgress] = useState<PhotoImportProgress | null>(null);

  useEffect(() => {
    const client = new PhotoImportWorkerClient();
    clientRef.current = client;
    return () => {
      client.destroy();
      clientRef.current = null;
    };
  }, []);

  const importTakeoutZip = useCallback(
    async (
      file: File,
      fusionDays: TimelineFusionDay[],
      includeScreenshots: boolean
    ): Promise<PhotoImportSummary> => {
      if (!clientRef.current) {
        clientRef.current = new PhotoImportWorkerClient();
      }
      setIsImporting(true);
      setProgress({
        phase: 'SCANNING',
        stage: `Opening ${file.name}...`,
        percent: 2,
        scannedEntries: 0,
        sidecarCount: 0,
        matchedCount: 0,
        processedCount: 0,
        totalMatched: 0,
        screenshotSkippedCount: 0,
      });
      try {
        return await clientRef.current.importTakeoutZip(
          file,
          fusionDays,
          includeScreenshots,
          (p) => setProgress(p)
        );
      } finally {
        setIsImporting(false);
      }
    },
    []
  );

  const importPhotoFiles = useCallback(
    async (
      files: File[],
      fusionDays: TimelineFusionDay[],
      includeScreenshots: boolean
    ): Promise<PhotoImportSummary> => {
      if (!clientRef.current) {
        clientRef.current = new PhotoImportWorkerClient();
      }
      setIsImporting(true);
      setProgress({
        phase: 'SCANNING',
        stage: `Scanning ${files.length} selected photo${files.length === 1 ? '' : 's'}...`,
        percent: 2,
        scannedEntries: files.length,
        sidecarCount: 0,
        matchedCount: 0,
        processedCount: 0,
        totalMatched: 0,
        screenshotSkippedCount: 0,
      });
      try {
        return await clientRef.current.importPhotoFiles(
          files,
          fusionDays,
          includeScreenshots,
          (p) => setProgress(p)
        );
      } finally {
        setIsImporting(false);
      }
    },
    []
  );

  const cancelImport = useCallback(() => {
    clientRef.current?.cancel();
    setIsImporting(false);
    setProgress(null);
  }, []);

  return {
    isImporting,
    progress,
    importTakeoutZip,
    importPhotoFiles,
    cancelImport,
  };
}
