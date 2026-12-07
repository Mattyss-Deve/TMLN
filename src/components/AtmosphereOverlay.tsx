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

/**
 * Pure GPU-composited (`will-change: transform`, `pointer-events: none`)
 * atmospheric overlay (v2.4.1):
 * - Zero `<canvas>` per-frame pixel work, zero `requestAnimationFrame` loops,
 *   and zero `mix-blend-mode` compositing stalls.
 * - Renders subtle drifting cloud-shadow gradients via CSS `translate3d` in
 *   `Day`, `Dynamic`, `Satellite`, and `Clay` 3D modes, plus soft dawn/autumn
 *   valley mist wisps near the horizon.
 */
export function AtmosphereOverlay({
  mapStyle,
  enable3D,
  season,
  solar,
  enabled,
  intensity,
}: AtmosphereOverlayProps) {
  if (!enabled || !enable3D || intensity <= 0) {
    return null;
  }

  const isCloudShadowStyle =
    mapStyle === 'DAYLIGHT' ||
    mapStyle === 'DYNAMIC' ||
    mapStyle === 'SATELLITE' ||
    mapStyle === 'clay';

  const isDaytimeCloudEligible =
    mapStyle !== 'DYNAMIC' || solar.elevationDeg > -4;

  const showCloudShadows = isCloudShadowStyle && isDaytimeCloudEligible;
  const valleyMistFactor = computeValleyMistFactor(
    solar,
    season,
    enabled,
    intensity
  );

  if (!showCloudShadows && valleyMistFactor <= 0.02) {
    return null;
  }

  const userScale = clamp(intensity / 100, 0, 1);
  const cloudOpacity = Number(
    clamp(userScale * (mapStyle === 'clay' ? 0.22 : 0.28), 0, 0.3).toFixed(3)
  );
  const mistOpacity = Number(
    clamp(valleyMistFactor * 0.52, 0, 0.48).toFixed(3)
  );

  const mistTintRgb =
    mapStyle === 'clay'
      ? '244, 238, 228'
      : season === 'autumn'
        ? '236, 226, 212'
        : '220, 234, 248';

  return (
    <div
      className="fixed inset-0 z-[6] pointer-events-none overflow-hidden"
      aria-hidden="true"
    >
      {/* 1. Pure GPU-composited drifting cloud-shadow gradients (translate3d only) */}
      {showCloudShadows && cloudOpacity > 0.01 && (
        <>
          <div
            className="atmo-cloud-layer-a absolute -inset-[18%]"
            style={{
              opacity: cloudOpacity,
              backgroundImage: [
                'radial-gradient(34% 22% at 22% 28%, rgba(15, 23, 42, 0.42) 0%, rgba(15, 23, 42, 0) 72%)',
                'radial-gradient(28% 20% at 74% 38%, rgba(15, 23, 42, 0.36) 0%, rgba(15, 23, 42, 0) 72%)',
                'radial-gradient(36% 24% at 48% 76%, rgba(15, 23, 42, 0.34) 0%, rgba(15, 23, 42, 0) 74%)',
              ].join(', '),
            }}
          />
          <div
            className="atmo-cloud-layer-b absolute -inset-[18%]"
            style={{
              opacity: Number((cloudOpacity * 0.72).toFixed(3)),
              backgroundImage: [
                'radial-gradient(30% 18% at 62% 22%, rgba(30, 41, 59, 0.38) 0%, rgba(30, 41, 59, 0) 70%)',
                'radial-gradient(32% 22% at 26% 68%, rgba(30, 41, 59, 0.35) 0%, rgba(30, 41, 59, 0) 72%)',
              ].join(', '),
            }}
          />
        </>
      )}

      {/* 2. Pure GPU-composited soft Dawn & Autumn valley mist wisps */}
      {valleyMistFactor > 0.02 && (
        <div
          className="atmo-mist-layer absolute -inset-x-[10%] inset-y-0 transition-opacity duration-500"
          style={{
            opacity: mistOpacity,
            backgroundImage: [
              `linear-gradient(to bottom, rgba(${mistTintRgb}, 0.55) 0%, rgba(${mistTintRgb}, 0.22) 24%, rgba(${mistTintRgb}, 0) 54%, rgba(${mistTintRgb}, 0.14) 100%)`,
              `radial-gradient(48% 24% at 32% 22%, rgba(${mistTintRgb}, 0.42) 0%, rgba(${mistTintRgb}, 0) 75%)`,
              `radial-gradient(44% 22% at 72% 28%, rgba(${mistTintRgb}, 0.36) 0%, rgba(${mistTintRgb}, 0) 75%)`,
            ].join(', '),
          }}
        />
      )}
    </div>
  );
}
