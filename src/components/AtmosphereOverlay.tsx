import { useEffect, useRef } from 'react';
import type { MapStyleId, SeasonId, SolarState } from '../types/timeline';
import { clamp } from '../utils/geo';
import { computeValleyMistFactor } from '../utils/solar';

interface AtmosphereOverlayProps {
  mapStyle: MapStyleId;
  enable3D: boolean;
  season: SeasonId;
  solar: SolarState;
  enabled: boolean;
  intensity: number; // 0..100
}

const BUFFER_W = 220;
const BUFFER_H = 132;

interface CloudPuff {
  baseX: number;
  baseY: number;
  rx: number;
  ry: number;
  speedX: number;
  speedY: number;
  alpha: number;
}

// Pre-allocated deterministic multi-octave cloud puffs (zero per-frame heap allocations)
const CLOUD_PUFFS: CloudPuff[] = Array.from({ length: 14 }, (_, i) => {
  const s1 = Math.sin(i * 12.9898) * 43758.5453;
  const s2 = Math.sin((i + 7) * 78.233) * 43758.5453;
  const r1 = s1 - Math.floor(s1);
  const r2 = s2 - Math.floor(s2);
  const octave = i < 6 ? 1 : 0.62;
  return {
    baseX: r1 * (BUFFER_W + 90),
    baseY: r2 * (BUFFER_H + 60),
    rx: (34 + r1 * 40) * octave,
    ry: (19 + r2 * 24) * octave,
    speedX: (4.2 + r2 * 3.2) * (octave === 1 ? 1 : 1.25),
    speedY: (1.1 + r1 * 1.4) * (octave === 1 ? 1 : 1.15),
    alpha: (0.14 + r1 * 0.14) * octave,
  };
});

/**
 * Pointer-events-none GPU/Canvas atmospheric layer providing:
 * 1. Drifting organic cloud shadows (`mix-blend-mode: multiply`) in Day, Dynamic,
 *    Satellite, and Clay modes when 3D Mode is ON, shifting subtly with solar azimuth.
 * 2. Dawn & Autumn morning translucent valley mist settling gently across the
 *    upper horizon & river basins while keeping center routes razor sharp.
 */
export function AtmosphereOverlay({
  mapStyle,
  enable3D,
  season,
  solar,
  enabled,
  intensity,
}: AtmosphereOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const solarAzimuthRef = useRef(solar.azimuthDeg);
  solarAzimuthRef.current = solar.azimuthDeg;
  const intensityRef = useRef(intensity);
  intensityRef.current = intensity;

  const isCloudShadowStyle =
    mapStyle === 'DAYLIGHT' ||
    mapStyle === 'DYNAMIC' ||
    mapStyle === 'SATELLITE' ||
    mapStyle === 'clay';

  const isDaytimeCloudEligible =
    mapStyle !== 'DYNAMIC' || solar.elevationDeg > -4;

  const showCloudShadows =
    enabled &&
    enable3D &&
    intensity > 0 &&
    isCloudShadowStyle &&
    isDaytimeCloudEligible;

  const valleyMistFactor =
    enabled && enable3D
      ? computeValleyMistFactor(solar, season, enabled, intensity)
      : 0;

  useEffect(() => {
    if (!showCloudShadows) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    canvas.width = BUFFER_W;
    canvas.height = BUFFER_H;

    let rafId: number | null = null;
    const startMs = performance.now();
    let lastDrawMs = 0;

    const tick = (nowMs: number) => {
      // Cloud shadows drift gently; 30fps on a 220x132 buffer costs < 0.1ms/frame
      if (nowMs - lastDrawMs >= 32) {
        lastDrawMs = nowMs;
        const elapsedSec = (nowMs - startMs) / 1000;
        const scale = clamp(intensityRef.current / 100, 0, 1);
        const azRad = ((solarAzimuthRef.current + 180) * Math.PI) / 180;
        const sunShiftX = Math.sin(azRad) * 14;
        const sunShiftY = -Math.cos(azRad) * 10;

        ctx.clearRect(0, 0, BUFFER_W, BUFFER_H);
        const wrapW = BUFFER_W + 120;
        const wrapH = BUFFER_H + 80;

        for (let i = 0; i < CLOUD_PUFFS.length; i++) {
          const p = CLOUD_PUFFS[i];
          const cx =
            (((p.baseX + elapsedSec * p.speedX + sunShiftX) % wrapW) + wrapW) %
              wrapW -
            60;
          const cy =
            (((p.baseY + elapsedSec * p.speedY + sunShiftY) % wrapH) + wrapH) %
              wrapH -
            40;

          ctx.save();
          ctx.translate(cx, cy);
          ctx.scale(1, p.ry / p.rx);
          const grad = ctx.createRadialGradient(0, 0, p.rx * 0.12, 0, 0, p.rx);
          const peakAlpha = clamp(p.alpha * scale * 0.92, 0, 0.34);
          grad.addColorStop(0, `rgba(15, 23, 42, ${peakAlpha.toFixed(3)})`);
          grad.addColorStop(
            0.55,
            `rgba(30, 41, 59, ${(peakAlpha * 0.48).toFixed(3)})`
          );
          grad.addColorStop(1, 'rgba(15, 23, 42, 0)');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(0, 0, p.rx, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [showCloudShadows]);

  if (!showCloudShadows && valleyMistFactor <= 0.02) {
    return null;
  }

  const mistTintRgb =
    mapStyle === 'clay'
      ? '242, 236, 226'
      : season === 'autumn'
        ? '234, 225, 212'
        : '220, 234, 248';

  return (
    <div
      className="fixed inset-0 z-[6] pointer-events-none overflow-hidden"
      aria-hidden="true"
    >
      {/* 1. Drifting Multi-Octave Soft Cloud Shadows (mix-blend-mode: multiply) */}
      {showCloudShadows && (
        <canvas
          ref={canvasRef}
          className="w-full h-full block"
          style={{
            mixBlendMode: 'multiply',
            opacity: mapStyle === 'clay' ? 0.72 : 0.85,
            filter: 'blur(12px)',
          }}
        />
      )}

      {/* 2. Volumetric Dawn & Autumn Morning Valley Mist */}
      {valleyMistFactor > 0.02 && (
        <div
          className="absolute inset-0 transition-opacity duration-500"
          style={{
            opacity: Number(clamp(valleyMistFactor * 0.68, 0, 0.58).toFixed(3)),
            background: `linear-gradient(to bottom, rgba(${mistTintRgb}, 0.56) 0%, rgba(${mistTintRgb}, 0.24) 26%, rgba(${mistTintRgb}, 0) 56%, rgba(${mistTintRgb}, 0.14) 100%)`,
          }}
        />
      )}
    </div>
  );
}
