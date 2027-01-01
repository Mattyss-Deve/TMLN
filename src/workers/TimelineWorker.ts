import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  CityVeinsModeFilter,
  CityVeinsNetworkResult,
  CityVeinsTimeframe,
  CorridorMatchResult,
  GlobeAtlasResult,
  MetroCustomPlacesInput,
  MetroDensity,
  MetroTimeframe,
  PersonalMetroMapResult,
  TimelineFusionDay,
  TimelineSummaryIndex,
  TimelineViewMode,
  Trip,
  TripPreviewData,
  WorkerRequest,
  WorkerResponse,
} from '../types/timeline';

export interface TimelineWorkerState {
  isParsing: boolean;
  progress: number;
  stage: string;
}

export interface WorkerParseResult {
  index: TimelineSummaryIndex;
  initialTrip: Trip | null;
  initialViewMode: TimelineViewMode;
}

interface PendingEntry {
  kind:
    | 'PARSE'
    | 'GET_TRIP'
    | 'GET_TRIP_PREVIEW'
    | 'GET_FUSION_INDEX'
    | 'GET_HEATMAP'
    | 'GET_CITY_VEINS'
    | 'GET_GLOBE_ATLAS'
    | 'GET_METRO_MAP'
    | 'MATCH_CORRIDORS';
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  onProgress?: (percent: number, stage: string) => void;
}

export class TimelineWorkerClient {
  private worker: Worker | null = null;
  private nextRequestId = 1;
  private activeParseId: number | null = null;
  private pending = new Map<number, PendingEntry>();

  private ensureWorker(): Worker {
    if (!this.worker) {
      const worker = new Worker(
        new URL('./timeline.worker.ts', import.meta.url),
        { type: 'module' }
      );

      worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        const msg = event.data;
        if (!msg) return;

        const entry = this.pending.get(msg.id);
        if (!entry) return;

        if (msg.type === 'PROGRESS') {
          entry.onProgress?.(msg.percent, msg.stage);
          return;
        }

        this.pending.delete(msg.id);
        if (this.activeParseId === msg.id) {
          this.activeParseId = null;
        }

        if (msg.type === 'INDEX_READY') {
          entry.resolve({
            index: msg.index,
            initialTrip: msg.initialTrip,
            initialViewMode: msg.initialViewMode,
          } satisfies WorkerParseResult);
        } else if (msg.type === 'TRIP_DATA') {
          entry.resolve(msg.trip);
        } else if (msg.type === 'TRIP_PREVIEW_DATA') {
          entry.resolve(msg.preview);
        } else if (msg.type === 'FUSION_INDEX_DATA') {
          entry.resolve(msg.days);
        } else if (msg.type === 'HEATMAP_DATA') {
          entry.resolve(msg.geojson);
        } else if (msg.type === 'CITY_VEINS_DATA') {
          entry.resolve(msg.network);
        } else if (msg.type === 'GLOBE_ATLAS_DATA') {
          entry.resolve(msg.atlas);
        } else if (msg.type === 'METRO_MAP_DATA') {
          entry.resolve(msg.metroMap);
        } else if (msg.type === 'CORRIDOR_MATCHES_DATA') {
          entry.resolve(msg.result);
        } else if (msg.type === 'ERROR') {
          entry.reject(new Error(msg.message));
        }
      };

      worker.onerror = (event) => {
        const err = new Error(event.message || 'Timeline parser worker crashed.');
        for (const [, entry] of this.pending) {
          entry.reject(err);
        }
        this.pending.clear();
        this.activeParseId = null;
      };

      this.worker = worker;
    }

    return this.worker;
  }

  public parseFile(
    file: File,
    onProgress?: (percent: number, stage: string) => void
  ): Promise<WorkerParseResult> {
    if (this.activeParseId !== null) {
      this.cancel();
    }
    const id = this.nextRequestId++;
    this.activeParseId = id;
    return this.dispatch<WorkerParseResult>(
      { id, type: 'PARSE_FILE', file },
      'PARSE',
      onProgress
    );
  }

  public parseText(
    text: string,
    onProgress?: (percent: number, stage: string) => void
  ): Promise<WorkerParseResult> {
    if (this.activeParseId !== null) {
      this.cancel();
    }
    const id = this.nextRequestId++;
    this.activeParseId = id;
    return this.dispatch<WorkerParseResult>(
      { id, type: 'PARSE_TEXT', text },
      'PARSE',
      onProgress
    );
  }

  public loadChronoMapArchive(
    buffer: ArrayBuffer,
    fileName: string,
    onProgress?: (percent: number, stage: string) => void
  ): Promise<WorkerParseResult> {
    if (this.activeParseId !== null) {
      this.cancel();
    }
    const id = this.nextRequestId++;
    this.activeParseId = id;
    const worker = this.ensureWorker();
    // Pass a clean transferable clone so caller retains its buffer for optional export
    const copy = buffer.slice(0);
    return new Promise<WorkerParseResult>((resolve, reject) => {
      this.pending.set(id, {
        kind: 'PARSE',
        resolve: resolve as (v: unknown) => void,
        reject,
        onProgress,
      });
      const req: WorkerRequest = {
        id,
        type: 'LOAD_CHRONOMAP_ARCHIVE',
        buffer: copy,
        fileName,
      };
      worker.postMessage(req, [copy]);
    });
  }

  public getTrip(tripId: string, viewMode: TimelineViewMode): Promise<Trip | null> {
    const id = this.nextRequestId++;
    return this.dispatch<Trip | null>(
      { id, type: 'GET_TRIP', tripId, viewMode },
      'GET_TRIP'
    );
  }

  public getTripPreview(
    tripId: string,
    viewMode: TimelineViewMode
  ): Promise<TripPreviewData | null> {
    const id = this.nextRequestId++;
    return this.dispatch<TripPreviewData | null>(
      { id, type: 'GET_TRIP_PREVIEW', tripId, viewMode },
      'GET_TRIP_PREVIEW'
    );
  }

  public getFusionIndex(): Promise<TimelineFusionDay[]> {
    const id = this.nextRequestId++;
    return this.dispatch<TimelineFusionDay[]>(
      { id, type: 'GET_FUSION_INDEX' },
      'GET_FUSION_INDEX'
    );
  }

  public getHeatmap(): Promise<GeoJSON.FeatureCollection> {
    const id = this.nextRequestId++;
    return this.dispatch<GeoJSON.FeatureCollection>(
      { id, type: 'GET_HEATMAP' },
      'GET_HEATMAP'
    );
  }

  public getCityVeins(
    timeframe: CityVeinsTimeframe,
    modeFilter: CityVeinsModeFilter,
    dateRange?: [string, string]
  ): Promise<CityVeinsNetworkResult> {
    const id = this.nextRequestId++;
    return this.dispatch<CityVeinsNetworkResult>(
      { id, type: 'GET_CITY_VEINS', timeframe, modeFilter, dateRange },
      'GET_CITY_VEINS'
    );
  }

  public getGlobeAtlas(
    placeNicknames?: Record<string, string>
  ): Promise<GlobeAtlasResult> {
    const id = this.nextRequestId++;
    return this.dispatch<GlobeAtlasResult>(
      { id, type: 'GET_GLOBE_ATLAS', placeNicknames },
      'GET_GLOBE_ATLAS'
    );
  }

  public getMetroMap(
    timeframe: MetroTimeframe,
    density: MetroDensity,
    customPlaces?: MetroCustomPlacesInput
  ): Promise<PersonalMetroMapResult> {
    const id = this.nextRequestId++;
    return this.dispatch<PersonalMetroMapResult>(
      { id, type: 'GET_METRO_MAP', timeframe, density, customPlaces },
      'GET_METRO_MAP'
    );
  }

  public matchCorridors(
    tripId: string,
    viewMode: TimelineViewMode
  ): Promise<CorridorMatchResult> {
    const id = this.nextRequestId++;
    return this.dispatch<CorridorMatchResult>(
      { id, type: 'MATCH_CORRIDORS', tripId, viewMode },
      'MATCH_CORRIDORS'
    );
  }

  private dispatch<T>(
    request: WorkerRequest,
    kind: PendingEntry['kind'],
    onProgress?: (percent: number, stage: string) => void
  ): Promise<T> {
    const worker = this.ensureWorker();
    return new Promise<T>((resolve, reject) => {
      this.pending.set(request.id, {
        kind,
        resolve: resolve as (v: unknown) => void,
        reject,
        onProgress,
      });
      worker.postMessage(request);
    });
  }

  public cancel(): void {
    const cancelErr = new Error('Parsing cancelled.');
    for (const [, entry] of this.pending) {
      entry.reject(cancelErr);
    }
    this.pending.clear();
    this.activeParseId = null;

    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }

  public destroy(): void {
    this.cancel();
  }
}

export function useTimelineWorker() {
  const clientRef = useRef<TimelineWorkerClient | null>(null);
  const [state, setState] = useState<TimelineWorkerState>({
    isParsing: false,
    progress: 0,
    stage: '',
  });

  useEffect(() => {
    const client = new TimelineWorkerClient();
    clientRef.current = client;
    return () => {
      client.destroy();
      clientRef.current = null;
    };
  }, []);

  const parseFile = useCallback(async (file: File): Promise<WorkerParseResult> => {
    if (!clientRef.current) {
      clientRef.current = new TimelineWorkerClient();
    }
    setState({ isParsing: true, progress: 2, stage: `Opening ${file.name}...` });
    try {
      const result = await clientRef.current.parseFile(file, (percent, stage) => {
        setState({ isParsing: true, progress: percent, stage });
      });
      setState({ isParsing: false, progress: 100, stage: 'Complete' });
      return result;
    } catch (err) {
      setState({ isParsing: false, progress: 0, stage: '' });
      throw err;
    }
  }, []);

  const parseText = useCallback(async (text: string): Promise<WorkerParseResult> => {
    if (!clientRef.current) {
      clientRef.current = new TimelineWorkerClient();
    }
    setState({ isParsing: true, progress: 5, stage: 'Parsing timeline data...' });
    try {
      const result = await clientRef.current.parseText(text, (percent, stage) => {
        setState({ isParsing: true, progress: percent, stage });
      });
      setState({ isParsing: false, progress: 100, stage: 'Complete' });
      return result;
    } catch (err) {
      setState({ isParsing: false, progress: 0, stage: '' });
      throw err;
    }
  }, []);

  const loadChronoMapArchive = useCallback(
    async (buffer: ArrayBuffer, fileName: string): Promise<WorkerParseResult> => {
      if (!clientRef.current) {
        clientRef.current = new TimelineWorkerClient();
      }
      setState({
        isParsing: true,
        progress: 15,
        stage: `Opening ${fileName}...`,
      });
      try {
        const result = await clientRef.current.loadChronoMapArchive(
          buffer,
          fileName,
          (percent, stage) => {
            setState({ isParsing: true, progress: percent, stage });
          }
        );
        setState({ isParsing: false, progress: 100, stage: 'Complete' });
        return result;
      } catch (err) {
        setState({ isParsing: false, progress: 0, stage: '' });
        throw err;
      }
    },
    []
  );

  const getTrip = useCallback(
    async (tripId: string, viewMode: TimelineViewMode): Promise<Trip | null> => {
      if (!clientRef.current) return null;
      return clientRef.current.getTrip(tripId, viewMode);
    },
    []
  );

  const getTripPreview = useCallback(
    async (
      tripId: string,
      viewMode: TimelineViewMode
    ): Promise<TripPreviewData | null> => {
      if (!clientRef.current) return null;
      return clientRef.current.getTripPreview(tripId, viewMode);
    },
    []
  );

  const getFusionIndex = useCallback(async (): Promise<TimelineFusionDay[]> => {
    if (!clientRef.current) return [];
    return clientRef.current.getFusionIndex();
  }, []);

  const getHeatmap = useCallback(async (): Promise<GeoJSON.FeatureCollection> => {
    if (!clientRef.current) {
      return { type: 'FeatureCollection', features: [] };
    }
    return clientRef.current.getHeatmap();
  }, []);

  const getCityVeins = useCallback(
    async (
      timeframe: CityVeinsTimeframe,
      modeFilter: CityVeinsModeFilter,
      dateRange?: [string, string]
    ): Promise<CityVeinsNetworkResult | null> => {
      if (!clientRef.current) return null;
      return clientRef.current.getCityVeins(timeframe, modeFilter, dateRange);
    },
    []
  );

  const getGlobeAtlas = useCallback(
    async (
      placeNicknames?: Record<string, string>
    ): Promise<GlobeAtlasResult | null> => {
      if (!clientRef.current) return null;
      return clientRef.current.getGlobeAtlas(placeNicknames);
    },
    []
  );

  const getMetroMap = useCallback(
    async (
      timeframe: MetroTimeframe,
      density: MetroDensity,
      customPlaces?: MetroCustomPlacesInput
    ): Promise<PersonalMetroMapResult | null> => {
      if (!clientRef.current) return null;
      return clientRef.current.getMetroMap(timeframe, density, customPlaces);
    },
    []
  );

  const matchCorridors = useCallback(
    async (
      tripId: string,
      viewMode: TimelineViewMode
    ): Promise<CorridorMatchResult> => {
      if (!clientRef.current) {
        return {
          targetTripId: tripId,
          matchCount: 0,
          matches: [],
          avgGhost: null,
          bestGhost: null,
          prevGhost: null,
        };
      }
      return clientRef.current.matchCorridors(tripId, viewMode);
    },
    []
  );

  const cancel = useCallback(() => {
    clientRef.current?.cancel();
    setState({ isParsing: false, progress: 0, stage: '' });
  }, []);

  return {
    ...state,
    parseFile,
    parseText,
    loadChronoMapArchive,
    getTrip,
    getTripPreview,
    getFusionIndex,
    getHeatmap,
    getCityVeins,
    getGlobeAtlas,
    getMetroMap,
    matchCorridors,
    cancel,
  };
}
