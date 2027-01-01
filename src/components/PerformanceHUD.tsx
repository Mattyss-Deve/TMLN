import { type MutableRefObject, useEffect, useState } from 'react';
import { Activity } from 'lucide-react';
import type * as maplibregl from 'maplibre-gl';
import {
  computeBuilding3DTransitionProgress,
  DEFAULT_BUILDING_3D_MIN_ZOOM,
} from '../utils/settings';
import { getRamCacheTelemetry } from '../utils/tileCache';

const FPS_WINDOW_MS = 500;
const HUD_UPDATE_INTERVAL_MS = 250; // Strict 4Hz update cadence

interface PerformanceHUDProps {
  enabled: boolean;
  mapInstanceRef: MutableRefObject<maplibregl.Map | null>;
  enable3D: boolean;
  building3dMinZoom: number;
}

interface TelemetrySample {
  fps: number;
  zoom: number;
  buildings3DActive: boolean;
  ramHitRatePct: number;
}

/**
 * Optional Live Performance Telemetry Pill (v3.5.0):
 * - Renders unobtrusively beneath the top-left Journey Pill ONLY when enabled
 *   in Settings -> Graphics -> Performance Overlay.
 * - Measures FPS via a rolling 500ms RAF frame counter and updates React state
 *   strictly at 4Hz (250ms) with zero `backdrop-filter` overhead.
 */
export function PerformanceHUD({
  enabled,
  mapInstanceRef,
  enable3D,
  building3dMinZoom,
}: PerformanceHUDProps) {
  const [sample, setSample] = useState<TelemetrySample>({
    fps: 60,
    zoom: 14.0,
    buildings3DActive: false,
    ramHitRatePct: 0,
  });

  useEffect(() => {
    if (!enabled) return;

    let rafId: number | null = null;
    const frameTimes: number[] = [];
    let lastEmitMs = 0;

    const tick = (nowMs: number) => {
      if (document.visibilityState === 'hidden') {
        rafId = requestAnimationFrame(tick);
        return;
      }
      frameTimes.push(nowMs);
      const cutoff = nowMs - FPS_WINDOW_MS;
      while (frameTimes.length > 0 && frameTimes[0] < cutoff) {
        frameTimes.shift();
      }

      if (nowMs - lastEmitMs >= HUD_UPDATE_INTERVAL_MS) {
        lastEmitMs = nowMs;
        const spanMs =
          frameTimes.length >= 2
            ? Math.max(16, nowMs - frameTimes[0])
            : FPS_WINDOW_MS;
        const measuredFps =
          frameTimes.length >= 2
            ? Math.min(240, Math.round(((frameTimes.length - 1) * 1000) / spanMs))
            : 0;

        const map = mapInstanceRef.current;
        const rawZoom =
          map && typeof map.getZoom === 'function' ? map.getZoom() : 0;
        const zoom = Number.isFinite(rawZoom) ? rawZoom : 0;
        const threshold = Number.isFinite(building3dMinZoom)
          ? building3dMinZoom
          : DEFAULT_BUILDING_3D_MIN_ZOOM;
        const buildings3DActive =
          enable3D && computeBuilding3DTransitionProgress(zoom, threshold) > 0;
        const ramStats = getRamCacheTelemetry();

        setSample({
          fps: measuredFps,
          zoom,
          buildings3DActive,
          ramHitRatePct: ramStats.hitRatePct,
        });
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
      }
    };
  }, [enabled, mapInstanceRef, enable3D, building3dMinZoom]);

  if (!enabled) return null;

  return (
    <div
      className="mt-1.5 inline-flex items-center gap-1.5 h-7 px-2.5 rounded-[8px] font-mono text-[11px] tabular-nums text-[#D1D5DB] pointer-events-none select-none"
      style={{
        backgroundColor: 'rgba(17, 19, 23, 0.88)',
        border: '1px solid rgba(255, 255, 255, 0.10)',
      }}
      aria-label="Performance Telemetry"
    >
      <Activity className="w-3 h-3 text-[#38BDF8] shrink-0" strokeWidth={1.5} />
      <span className="text-[#38BDF8] font-medium">v6 · WebGL2 3D</span>
      <span className="text-[#6B7280]">·</span>
      <span className="text-[#F4F5F7] font-medium">{sample.fps} FPS</span>
      <span className="text-[#6B7280]">·</span>
      <span>z{sample.zoom.toFixed(1)}</span>
      <span
        className={
          sample.buildings3DActive ? 'text-emerald-400' : 'text-[#9CA3AF]'
        }
      >
        3D {sample.buildings3DActive ? 'ON' : 'OFF'}
      </span>
      <span className="text-[#6B7280]">·</span>
      <span>RAM {sample.ramHitRatePct}%</span>
    </div>
  );
}
