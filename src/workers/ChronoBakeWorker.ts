import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ChronoBakeCompileSummary,
  ChronoBakeProgress,
} from '../types/timeline';
import type {
  ChronoBakeOutput,
  ChronoBakeWorkerRequest,
  ChronoBakeWorkerResponse,
} from './chronoBakeCompiler';

export interface ChronoBakeState {
  isCompiling: boolean;
  progress: ChronoBakeProgress | null;
  lastResult: ChronoBakeOutput | null;
  error: string | null;
}

interface PendingJob {
  resolve: (output: ChronoBakeOutput) => void;
  reject: (err: Error) => void;
  onProgress?: (progress: ChronoBakeProgress) => void;
}

export class ChronoBakeWorkerClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingJob>();

  private ensureWorker(): Worker {
    if (!this.worker) {
      const worker = new Worker(
        new URL('./chronoBakeCompiler.ts', import.meta.url),
        { type: 'module' }
      );

      worker.onmessage = (event: MessageEvent<ChronoBakeWorkerResponse>) => {
        const msg = event.data;
        if (!msg) return;
        const job = this.pending.get(msg.id);
        if (!job) return;

        if (msg.type === 'PROGRESS') {
          job.onProgress?.(msg.progress);
          return;
        }

        this.pending.delete(msg.id);
        if (msg.type === 'COMPLETE') {
          job.resolve({ buffer: msg.buffer, summary: msg.summary });
        } else if (msg.type === 'ERROR') {
          job.reject(new Error(msg.message));
        }
      };

      worker.onerror = (event) => {
        const err = new Error(event.message || 'ChronoBake compiler worker crashed.');
        for (const [, job] of this.pending) {
          job.reject(err);
        }
        this.pending.clear();
      };

      this.worker = worker;
    }
    return this.worker;
  }

  public compileFile(
    file: File | Blob,
    fileName: string,
    onProgress?: (progress: ChronoBakeProgress) => void,
    persistToIndexedDB = true
  ): Promise<ChronoBakeOutput> {
    this.cancel();
    const id = this.nextId++;
    const worker = this.ensureWorker();
    return new Promise<ChronoBakeOutput>((resolve, reject) => {
      this.pending.set(id, { resolve, reject, onProgress });
      const req: ChronoBakeWorkerRequest = {
        id,
        type: 'COMPILE_FILE',
        file,
        fileName,
        persistToIndexedDB,
      };
      worker.postMessage(req);
    });
  }

  public compileText(
    text: string,
    fileName: string,
    onProgress?: (progress: ChronoBakeProgress) => void,
    persistToIndexedDB = true
  ): Promise<ChronoBakeOutput> {
    this.cancel();
    const id = this.nextId++;
    const worker = this.ensureWorker();
    return new Promise<ChronoBakeOutput>((resolve, reject) => {
      this.pending.set(id, { resolve, reject, onProgress });
      const req: ChronoBakeWorkerRequest = {
        id,
        type: 'COMPILE_TEXT',
        text,
        fileName,
        persistToIndexedDB,
      };
      worker.postMessage(req);
    });
  }

  public cancel(): void {
    const cancelErr = new Error('Compilation cancelled.');
    for (const [, job] of this.pending) {
      job.reject(cancelErr);
    }
    this.pending.clear();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }

  public destroy(): void {
    this.cancel();
  }
}

export function useChronoBakeWorker() {
  const clientRef = useRef<ChronoBakeWorkerClient | null>(null);
  const [state, setState] = useState<ChronoBakeState>({
    isCompiling: false,
    progress: null,
    lastResult: null,
    error: null,
  });

  useEffect(() => {
    const client = new ChronoBakeWorkerClient();
    clientRef.current = client;
    return () => {
      client.destroy();
      clientRef.current = null;
    };
  }, []);

  const compileFile = useCallback(
    async (
      file: File | Blob,
      fileName?: string,
      persistToIndexedDB = true
    ): Promise<ChronoBakeOutput> => {
      if (!clientRef.current) {
        clientRef.current = new ChronoBakeWorkerClient();
      }
      const resolvedName =
        fileName || (file instanceof File ? file.name : 'Timeline.json');
      setState((prev) => ({
        ...prev,
        isCompiling: true,
        error: null,
        progress: {
          stage: 1,
          stageLabel: '1/6 Ingesting',
          detail: `Preparing ${resolvedName}...`,
          percent: 1,
          daysCompiled: 0,
          totalDays: 0,
          noisePointsRemoved: 0,
          gapsReconstructed: 0,
          rawBytes: file.size,
          compiledBytes: 0,
        },
      }));
      try {
        const result = await clientRef.current.compileFile(
          file,
          resolvedName,
          (progress) => {
            setState((prev) => ({
              ...prev,
              isCompiling: true,
              progress,
            }));
          },
          persistToIndexedDB
        );
        setState({
          isCompiling: false,
          progress: {
            stage: 6,
            stageLabel: '6/6 Binary Packing',
            detail: 'Compilation complete',
            percent: 100,
            daysCompiled: result.summary.daysCompiled,
            totalDays: result.summary.daysCompiled,
            noisePointsRemoved: result.summary.noisePointsRemoved,
            gapsReconstructed: result.summary.gapsReconstructed,
            rawBytes: result.summary.rawBytes,
            compiledBytes: result.summary.compiledBytes,
          },
          lastResult: result,
          error: null,
        });
        return result;
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'ChronoBake compilation failed.';
        setState((prev) => ({
          ...prev,
          isCompiling: false,
          progress: null,
          error: message === 'Compilation cancelled.' ? null : message,
        }));
        throw err;
      }
    },
    []
  );

  const cancelCompile = useCallback(() => {
    clientRef.current?.cancel();
    setState((prev) => ({
      ...prev,
      isCompiling: false,
      progress: null,
      error: null,
    }));
  }, []);

  const clearCompiledResult = useCallback(() => {
    setState((prev) => ({
      ...prev,
      lastResult: null,
      progress: null,
      error: null,
    }));
  }, []);

  const setLoadedArchiveResult = useCallback(
    (buffer: ArrayBuffer, summary: ChronoBakeCompileSummary) => {
      setState({
        isCompiling: false,
        progress: null,
        lastResult: { buffer, summary },
        error: null,
      });
    },
    []
  );

  return {
    ...state,
    compileFile,
    cancelCompile,
    clearCompiledResult,
    setLoadedArchiveResult,
  };
}
