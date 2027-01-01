import { useSyncExternalStore } from 'react';
import type {
  SpeedPreset,
  TelemetryFrame,
  TransportMode,
} from '../types/timeline';
import { DEFAULT_SPEED_PRESET } from './animationController';

/**
 * Zero-Re-Render 20Hz Live Playback Telemetry Store (v5.0.0):
 * Decouples 20Hz (`50ms`) live playback ticks from `App.tsx` and `MapCanvas.tsx`
 * so root orchestration performs 0 React re-renders/sec during active playback.
 * Only subscribed leaf components (`TelemetryHUD`, `PlaybackDock`, `CinemaOverlay`,
 * `CockpitHUD`) re-render on tick updates.
 */
export interface PlaybackTelemetryState {
  frame: TelemetryFrame | null;
  storyProgress: number;
  routeProgress: number;
  wallTimeMs: number;
  speedKmh: number;
  activeMode: TransportMode;
  activeSegmentLabel: string;
  ghostDeltaSec: number;
  isPlaying: boolean;
  loop: boolean;
  speedPreset: SpeedPreset;
}

export type PlaybackStoreListener = () => void;

const INITIAL_STATE: PlaybackTelemetryState = {
  frame: null,
  storyProgress: 0,
  routeProgress: 0,
  wallTimeMs: 0,
  speedKmh: 0,
  activeMode: 'STILL',
  activeSegmentLabel: '',
  ghostDeltaSec: 0,
  isPlaying: false,
  loop: false,
  speedPreset: DEFAULT_SPEED_PRESET,
};

export class PlaybackStore {
  private state: PlaybackTelemetryState = INITIAL_STATE;
  private readonly tickListeners = new Set<PlaybackStoreListener>();
  private readonly playingListeners = new Set<PlaybackStoreListener>();

  public getState = (): PlaybackTelemetryState => this.state;

  public getFrame = (): TelemetryFrame | null => this.state.frame;

  public getIsPlaying = (): boolean => this.state.isPlaying;

  public subscribe = (listener: PlaybackStoreListener): (() => void) => {
    this.tickListeners.add(listener);
    return () => {
      this.tickListeners.delete(listener);
    };
  };

  /**
   * Isolated subscription that fires ONLY when `isPlaying` flips (`false <-> true`),
   * ensuring `App.tsx` never reconciles on 20Hz telemetry ticks.
   */
  public subscribeIsPlaying = (listener: PlaybackStoreListener): (() => void) => {
    this.playingListeners.add(listener);
    return () => {
      this.playingListeners.delete(listener);
    };
  };

  public publishFrame(frame: TelemetryFrame | null): void {
    const prevPlaying = this.state.isPlaying;
    if (!frame) {
      if (this.state === INITIAL_STATE) return;
      this.state = INITIAL_STATE;
      for (const listener of this.tickListeners) listener();
      if (prevPlaying !== false) {
        for (const listener of this.playingListeners) listener();
      }
      return;
    }

    const nextPlaying = Boolean(frame.isPlaying);
    this.state = {
      frame,
      storyProgress: frame.storyProgress,
      routeProgress: frame.progress,
      wallTimeMs: frame.currentTimeMs,
      speedKmh: frame.speedKmh,
      activeMode: frame.mode,
      activeSegmentLabel:
        frame.activeVisit?.name ?? frame.activeSegment?.label ?? '',
      ghostDeltaSec: frame.ghostDeltaSeconds,
      isPlaying: nextPlaying,
      loop: frame.loop,
      speedPreset: frame.speedPreset,
    };

    for (const listener of this.tickListeners) {
      listener();
    }
    if (prevPlaying !== nextPlaying) {
      for (const listener of this.playingListeners) {
        listener();
      }
    }
  }

  public reset(): void {
    this.publishFrame(null);
  }
}

export const playbackStore = new PlaybackStore();

export function usePlaybackTelemetry(
  store: PlaybackStore = playbackStore
): PlaybackTelemetryState {
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}

export function usePlaybackFrame(
  store: PlaybackStore = playbackStore
): TelemetryFrame | null {
  return useSyncExternalStore(store.subscribe, store.getFrame, store.getFrame);
}

export function usePlaybackIsPlaying(
  store: PlaybackStore = playbackStore
): boolean {
  return useSyncExternalStore(
    store.subscribeIsPlaying,
    store.getIsPlaying,
    store.getIsPlaying
  );
}
