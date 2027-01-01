import { memo } from 'react';
import type { MapStyleId, SeasonOverride, TimelineScaleMode } from '../../types/timeline';
import type { PosterEditionId } from '../../utils/posterRenderer';

export type QualityTierArtId = 'Performance' | 'Balanced' | 'Ultra';
export type BuildingCutoffArtId = 'CLOSE' | 'BALANCED' | 'WIDE';
export type CameraRigArtId = 'CHASE' | 'FREE' | 'OVERVIEW';
export type AspectRatioIconId = '9:16' | '16:9' | '3:4' | '2:3' | '1:1';

export const MAP_STYLE_ART_IDS: readonly MapStyleId[] = [
  'DAYLIGHT',
  'DARK',
  'DYNAMIC',
  'SATELLITE',
  'clay',
  'lidar',
] as const;

export const QUALITY_TIER_IDS: readonly QualityTierArtId[] = [
  'Performance',
  'Balanced',
  'Ultra',
] as const;

export const PRINT_EDITION_ART_IDS: readonly PosterEditionId[] = [
  'ALABASTER_CLAY',
  'OBSIDIAN_GOLD',
  'BLUEPRINT_CYANOTYPE',
  'NORDIC_EDITORIAL',
] as const;

export const TIMELINE_MODE_ART_IDS: readonly TimelineScaleMode[] = [
  'story',
  'clock',
] as const;

export const CAMERA_RIG_ART_IDS: readonly CameraRigArtId[] = [
  'CHASE',
  'FREE',
  'OVERVIEW',
] as const;

export const ASPECT_RATIO_ICON_IDS: readonly AspectRatioIconId[] = [
  '9:16',
  '16:9',
  '3:4',
  '2:3',
  '1:1',
] as const;

export const SEASON_ART_IDS: readonly SeasonOverride[] = [
  'auto',
  'spring',
  'summer',
  'autumn',
  'winter',
] as const;

const FILL_CLASS = 'w-full h-full block';

/**
 * 1. 6 Authentic Mini-Map Style Tiles faithfully mirroring ChronoMap's palettes:
 *    Day, Night, Dynamic, Satellite, Clay, and LiDAR.
 */
export const MapStyleTileArt = memo(function MapStyleTileArt({
  styleId,
  className = FILL_CLASS,
}: {
  styleId: MapStyleId;
  className?: string;
}) {
  switch (styleId) {
    case 'DAYLIGHT':
      return (
        <svg viewBox="0 0 120 64" preserveAspectRatio="xMidYMid slice" className={className} aria-hidden="true">
          <rect width="120" height="64" fill="#EAE6DD" />
          <path d="M 0 42 Q 36 34 72 48 T 120 38 L 120 64 L 0 64 Z" fill="#C4DCF0" />
          <path d="M 0 22 H 120 M 44 0 V 64 M 88 0 V 64" stroke="#FFFFFF" strokeWidth="2.4" />
          <rect x="12" y="8" width="22" height="10" rx="1.5" fill="#D5CFC3" />
          <rect x="52" y="8" width="28" height="10" rx="1.5" fill="#D5CFC3" />
          <rect x="14" y="27" width="20" height="11" rx="1.5" fill="#DCD6CB" />
          <rect x="94" y="10" width="18" height="18" rx="1.5" fill="#D5CFC3" />
          <path d="M 10 54 L 44 36 L 78 40 L 110 14" fill="none" stroke="#FFFFFF" strokeWidth="4.2" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M 10 54 L 44 36 L 78 40 L 110 14" fill="none" stroke="#0284C7" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="110" cy="14" r="2.8" fill="#0284C7" stroke="#FFFFFF" strokeWidth="1.2" />
        </svg>
      );
    case 'DARK':
      return (
        <svg viewBox="0 0 120 64" preserveAspectRatio="xMidYMid slice" className={className} aria-hidden="true">
          <rect width="120" height="64" fill="#0B0E14" />
          <path d="M 0 44 Q 40 34 76 48 T 120 38 L 120 64 L 0 64 Z" fill="#121D2E" />
          <path d="M 0 24 H 120 M 42 0 V 64 M 86 0 V 64" stroke="#1E2430" strokeWidth="2" />
          <rect x="12" y="8" width="22" height="12" rx="1.5" fill="#171C26" stroke="rgba(255,255,255,0.06)" strokeWidth="0.8" />
          <rect x="50" y="9" width="28" height="11" rx="1.5" fill="#1B212C" stroke="rgba(255,255,255,0.06)" strokeWidth="0.8" />
          <rect x="92" y="10" width="18" height="18" rx="1.5" fill="#171C26" />
          <path d="M 12 52 L 46 34 L 78 39 L 108 14" fill="none" stroke="#38BDF8" strokeOpacity="0.28" strokeWidth="5.5" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M 12 52 L 46 34 L 78 39 L 108 14" fill="none" stroke="#38BDF8" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="108" cy="14" r="2.6" fill="#F4F5F7" />
        </svg>
      );
    case 'DYNAMIC':
      return (
        <svg viewBox="0 0 120 64" preserveAspectRatio="xMidYMid slice" className={className} aria-hidden="true">
          <defs>
            <linearGradient id="cm-style-dyn" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#141E36" />
              <stop offset="48%" stopColor="#3B2E4E" />
              <stop offset="82%" stopColor="#B86B43" />
              <stop offset="100%" stopColor="#E4A362" />
            </linearGradient>
          </defs>
          <rect width="120" height="64" fill="url(#cm-style-dyn)" />
          <circle cx="96" cy="16" r="7" fill="#FDE68A" opacity="0.9" />
          <path d="M 0 38 H 120 M 44 0 V 64" stroke="rgba(255,255,255,0.10)" strokeWidth="1.2" />
          <rect x="12" y="12" width="22" height="14" rx="1.5" fill="rgba(12,17,29,0.52)" />
          <rect x="52" y="16" width="24" height="12" rx="1.5" fill="rgba(12,17,29,0.42)" />
          <rect x="20" y="42" width="20" height="12" rx="1.5" fill="rgba(12,17,29,0.45)" />
          <path d="M 10 52 L 48 34 L 82 40 L 110 22" fill="none" stroke="#FDE68A" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="110" cy="22" r="2.5" fill="#F4F5F7" />
        </svg>
      );
    case 'SATELLITE':
      return (
        <svg viewBox="0 0 120 64" preserveAspectRatio="xMidYMid slice" className={className} aria-hidden="true">
          <rect width="120" height="64" fill="#1C2922" />
          <path d="M 0 36 Q 36 26 70 42 T 120 32 L 120 64 L 0 64 Z" fill="#162A3B" />
          <rect x="10" y="6" width="28" height="18" rx="3" fill="#253629" />
          <rect x="46" y="8" width="32" height="16" rx="3" fill="#2E3B30" />
          <rect x="84" y="6" width="26" height="20" rx="3" fill="#223226" />
          <path d="M 0 26 L 120 22" stroke="rgba(244,245,247,0.22)" strokeWidth="1.4" />
          <path d="M 12 52 L 46 32 L 80 37 L 108 15" fill="none" stroke="#38BDF8" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="108" cy="15" r="2.5" fill="#F4F5F7" />
        </svg>
      );
    case 'clay':
      return (
        <svg viewBox="0 0 120 64" preserveAspectRatio="xMidYMid slice" className={className} aria-hidden="true">
          <rect width="120" height="64" fill="#DCD5C9" />
          {/* Soft architectural shadows + matte plaster blocks */}
          <rect x="16" y="13" width="22" height="15" rx="2" fill="#C6BEB0" />
          <rect x="14" y="10" width="22" height="15" rx="2" fill="#F4F0E9" stroke="#C7BFB2" strokeWidth="0.9" />
          <rect x="48" y="11" width="28" height="18" rx="2" fill="#C6BEB0" />
          <rect x="46" y="8" width="28" height="18" rx="2" fill="#F7F4EE" stroke="#C7BFB2" strokeWidth="0.9" />
          <rect x="86" y="15" width="22" height="14" rx="2" fill="#C6BEB0" />
          <rect x="84" y="12" width="22" height="14" rx="2" fill="#EFEAE1" stroke="#C7BFB2" strokeWidth="0.9" />
          <rect x="20" y="42" width="24" height="12" rx="2" fill="#F1ECE4" stroke="#C7BFB2" strokeWidth="0.9" />
          <path d="M 10 54 L 46 38 L 80 44 L 110 24" fill="none" stroke="#181B20" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="110" cy="24" r="2.6" fill="#C25234" stroke="#F4F0E9" strokeWidth="1.1" />
        </svg>
      );
    case 'lidar':
    default:
      return (
        <svg viewBox="0 0 120 64" preserveAspectRatio="xMidYMid slice" className={className} aria-hidden="true">
          <rect width="120" height="64" fill="#080C12" />
          <path d="M 0 16 H 120 M 0 32 H 120 M 0 48 H 120 M 24 0 V 64 M 48 0 V 64 M 72 0 V 64 M 96 0 V 64" stroke="rgba(56,189,248,0.14)" strokeWidth="0.7" />
          <circle cx="60" cy="34" r="22" fill="none" stroke="rgba(56,189,248,0.22)" strokeWidth="0.8" strokeDasharray="2.5 2.5" />
          <rect x="16" y="12" width="18" height="13" rx="1" fill="rgba(56,189,248,0.08)" stroke="rgba(56,189,248,0.62)" strokeWidth="0.9" />
          <rect x="54" y="10" width="24" height="14" rx="1" fill="rgba(56,189,248,0.08)" stroke="rgba(56,189,248,0.52)" strokeWidth="0.9" />
          <path d="M 12 52 L 46 34 L 78 39 L 108 15" fill="none" stroke="#38BDF8" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="108" cy="15" r="2.6" fill="#38BDF8" />
        </svg>
      );
  }
});

/**
 * 2. 3 Graphics Quality Cards: Performance, Balanced, Ultra.
 */
export const QualityTierArt = memo(function QualityTierArt({
  tier,
  className = FILL_CLASS,
}: {
  tier: QualityTierArtId;
  className?: string;
}) {
  if (tier === 'Performance') {
    return (
      <svg viewBox="0 0 120 60" preserveAspectRatio="xMidYMid slice" className={className} aria-hidden="true">
        <rect width="120" height="60" fill="#0D0F14" />
        <line x1="12" y1="46" x2="108" y2="46" stroke="rgba(255,255,255,0.10)" strokeWidth="1" />
        <rect x="20" y="26" width="20" height="20" rx="2" fill="none" stroke="#8B92A0" strokeWidth="1.2" />
        <rect x="48" y="16" width="24" height="30" rx="2" fill="none" stroke="#D1D5DB" strokeWidth="1.3" />
        <rect x="80" y="28" width="20" height="18" rx="2" fill="none" stroke="#8B92A0" strokeWidth="1.2" />
        <path d="M 16 52 H 104" stroke="#38BDF8" strokeWidth="1.8" strokeLinecap="round" strokeDasharray="12 4" />
      </svg>
    );
  }
  if (tier === 'Balanced') {
    return (
      <svg viewBox="0 0 120 60" preserveAspectRatio="xMidYMid slice" className={className} aria-hidden="true">
        <rect width="120" height="60" fill="#0D0F14" />
        <line x1="10" y1="46" x2="110" y2="46" stroke="rgba(255,255,255,0.10)" strokeWidth="1" />
        <rect x="18" y="24" width="20" height="22" rx="2" fill="#1B2029" stroke="rgba(255,255,255,0.16)" strokeWidth="1" />
        <rect x="44" y="14" width="28" height="32" rx="2" fill="#232936" stroke="rgba(255,255,255,0.22)" strokeWidth="1" />
        <rect x="78" y="22" width="22" height="24" rx="2" fill="#1B2029" stroke="rgba(255,255,255,0.16)" strokeWidth="1" />
        <path d="M 14 52 Q 60 44 106 50" fill="none" stroke="#38BDF8" strokeWidth="2.1" strokeLinecap="round" />
        <circle cx="106" cy="50" r="2.2" fill="#F4F5F7" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 120 60" preserveAspectRatio="xMidYMid slice" className={className} aria-hidden="true">
      <rect width="120" height="60" fill="#0D0F14" />
      <line x1="8" y1="46" x2="112" y2="46" stroke="rgba(255,255,255,0.12)" strokeWidth="1" />
      <rect x="12" y="28" width="14" height="18" rx="1.5" fill="#1A1F29" stroke="rgba(255,255,255,0.16)" strokeWidth="0.9" />
      <rect x="30" y="18" width="18" height="28" rx="1.5" fill="#232A38" stroke="rgba(255,255,255,0.24)" strokeWidth="1" />
      <rect x="52" y="10" width="20" height="36" rx="1.5" fill="#2B3344" stroke="rgba(244,245,247,0.34)" strokeWidth="1" />
      <rect x="76" y="20" width="16" height="26" rx="1.5" fill="#212734" stroke="rgba(255,255,255,0.22)" strokeWidth="1" />
      <rect x="96" y="26" width="12" height="20" rx="1.5" fill="#1A1F29" stroke="rgba(255,255,255,0.16)" strokeWidth="0.9" />
      {/* High-DPI facade detail lines */}
      <path d="M 56 16 H 68 M 56 22 H 68 M 56 28 H 68 M 34 24 H 44 M 34 30 H 44" stroke="rgba(56,189,248,0.45)" strokeWidth="1" strokeLinecap="round" />
      <path d="M 12 52 Q 60 44 108 50" fill="none" stroke="#38BDF8" strokeWidth="2.2" strokeLinecap="round" />
      <circle cx="108" cy="50" r="2.4" fill="#F4F5F7" />
    </svg>
  );
});

/**
 * 3a. 3D Buildings visual preview (reflecting active cutoff preset).
 */
export const Buildings3DArt = memo(function Buildings3DArt({
  cutoff = 'BALANCED',
  className = FILL_CLASS,
}: {
  cutoff?: BuildingCutoffArtId;
  className?: string;
}) {
  const heightScale = cutoff === 'WIDE' ? 1.12 : cutoff === 'CLOSE' ? 0.78 : 0.96;
  const h1 = Math.round(22 * heightScale);
  const h2 = Math.round(32 * heightScale);
  const h3 = Math.round(18 * heightScale);

  return (
    <svg viewBox="0 0 140 68" preserveAspectRatio="xMidYMid slice" className={className} aria-hidden="true">
      <rect width="140" height="68" fill="#0D0F14" />
      {/* Isometric ground footprints */}
      <polygon points="14,54 70,36 126,54 70,66" fill="#141821" stroke="rgba(255,255,255,0.06)" strokeWidth="0.9" />
      {/* Left extruded block */}
      <g transform={`translate(0, ${22 - h1})`}>
        <polygon points="28,34 46,28 60,34 42,40" fill="#2A3140" />
        <polygon points="28,34 42,40 42,56 28,50" fill="#1C212C" />
        <polygon points="42,40 60,34 60,50 42,56" fill="#222836" />
      </g>
      {/* Center tall landmark block */}
      <g transform={`translate(0, ${32 - h2})`}>
        <polygon points="56,22 76,15 92,22 72,29" fill="#343D50" />
        <polygon points="56,22 72,29 72,56 56,49" fill="#1F2532" />
        <polygon points="72,29 92,22 92,49 72,56" fill="#293040" />
        <line x1="76" y1="33" x2="88" y2="29" stroke="#38BDF8" strokeOpacity="0.65" strokeWidth="1.2" />
        <line x1="76" y1="39" x2="88" y2="35" stroke="#F4F5F7" strokeOpacity="0.3" strokeWidth="1.1" />
      </g>
      {/* Right extruded block */}
      <g transform={`translate(0, ${18 - h3})`}>
        <polygon points="94,38 108,33 120,38 106,43" fill="#28303E" />
        <polygon points="94,38 106,43 106,56 94,51" fill="#1B202A" />
        <polygon points="106,43 120,38 120,51 106,56" fill="#212734" />
      </g>
    </svg>
  );
});

/**
 * 3b. 3D Crafts & Lights visual preview.
 */
export const Crafts3DArt = memo(function Crafts3DArt({
  className = FILL_CLASS,
}: {
  className?: string;
}) {
  return (
    <svg viewBox="0 0 140 68" preserveAspectRatio="xMidYMid slice" className={className} aria-hidden="true">
      <defs>
        <linearGradient id="cm-craft-beam" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.48" />
          <stop offset="100%" stopColor="#38BDF8" stopOpacity="0" />
        </linearGradient>
      </defs>
      <rect width="140" height="68" fill="#0D0F14" />
      {/* Route filament */}
      <path d="M 10 46 Q 68 38 130 28" fill="none" stroke="#38BDF8" strokeOpacity="0.45" strokeWidth="2.4" strokeLinecap="round" />
      {/* Soft night headlight cone */}
      <polygon points="74,34 128,16 132,40" fill="url(#cm-craft-beam)" />
      {/* Grounded shadow */}
      <ellipse cx="64" cy="43" rx="18" ry="5" fill="#05070A" opacity="0.8" />
      {/* Sculpted beacon craft body */}
      <polygon points="48,37 64,29 80,33 66,41" fill="#F4F5F7" />
      <polygon points="55,34 65,30 73,32 64,36" fill="#38BDF8" />
      {/* Subtle brake flare tail */}
      <circle cx="48" cy="37" r="2.2" fill="#FB7185" />
    </svg>
  );
});

/**
 * 3c. Stop Callouts visual preview (ground anchor ring + single floating obsidian pill).
 */
export const StopRingsArt = memo(function StopRingsArt({
  className = FILL_CLASS,
}: {
  className?: string;
}) {
  return (
    <svg viewBox="0 0 140 68" preserveAspectRatio="xMidYMid slice" className={className} aria-hidden="true">
      <rect width="140" height="68" fill="#0D0F14" />
      <path d="M 12 52 Q 52 46 70 48 T 128 42" fill="none" stroke="rgba(255,255,255,0.16)" strokeWidth="1.8" strokeLinecap="round" />
      {/* Ground anchor ring */}
      <ellipse cx="70" cy="48" rx="15" ry="6" fill="rgba(56,189,248,0.14)" stroke="#38BDF8" strokeWidth="1.3" />
      <circle cx="70" cy="48" r="2.6" fill="#F4F5F7" />
      {/* Tether hairline */}
      <line x1="70" y1="45" x2="70" y2="29" stroke="rgba(244,245,247,0.45)" strokeWidth="1" />
      {/* Floating obsidian arrival pill */}
      <rect x="34" y="12" width="72" height="18" rx="9" fill="#171A20" stroke="rgba(255,255,255,0.18)" strokeWidth="1" />
      <circle cx="44" cy="21" r="2.4" fill="#34D399" />
      <rect x="51" y="18.5" width="32" height="2.4" rx="1.2" fill="#F4F5F7" opacity="0.88" />
      <rect x="51" y="23" width="20" height="1.8" rx="0.9" fill="#8B92A0" opacity="0.7" />
    </svg>
  );
});

/**
 * 3d. Earth Globe mini preview for Settings Visuals 2x2 card grid.
 */
export const EarthGlobeMiniArt = memo(function EarthGlobeMiniArt({
  className = FILL_CLASS,
}: {
  className?: string;
}) {
  return (
    <svg viewBox="0 0 140 68" preserveAspectRatio="xMidYMid slice" className={className} aria-hidden="true">
      <rect width="140" height="68" fill="#0D0F14" />
      <circle cx="24" cy="14" r="0.9" fill="#F4F5F7" opacity="0.35" />
      <circle cx="114" cy="12" r="0.9" fill="#38BDF8" opacity="0.45" />
      <circle cx="70" cy="84" r="64" fill="#121C2E" stroke="#38BDF8" strokeOpacity="0.48" strokeWidth="1.2" />
      <path d="M 24 52 Q 70 36 116 52" fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth="0.9" />
      <path d="M 42 50 Q 70 22 98 46" fill="none" stroke="#38BDF8" strokeWidth="1.6" strokeDasharray="3 2" strokeLinecap="round" />
      <circle cx="42" cy="50" r="2.2" fill="#FDE68A" />
      <circle cx="98" cy="46" r="2.2" fill="#F4F5F7" />
    </svg>
  );
});

/**
 * 3e. Minimal geometric seasonal marks (Auto, Spring, Summer, Autumn, Winter — zero emojis).
 */
export const SeasonsArt = memo(function SeasonsArt({
  season,
  className = 'w-5 h-5 block',
}: {
  season: SeasonOverride;
  className?: string;
}) {
  switch (season) {
    case 'spring':
      return (
        <svg viewBox="0 0 32 32" className={className} aria-hidden="true">
          <circle cx="16" cy="10" r="4" fill="#F472B6" opacity="0.82" />
          <circle cx="22" cy="16" r="4" fill="#F9A8D4" opacity="0.72" />
          <circle cx="16" cy="22" r="4" fill="#34D399" opacity="0.78" />
          <circle cx="10" cy="16" r="4" fill="#F9A8D4" opacity="0.72" />
          <circle cx="16" cy="16" r="2.6" fill="#F4F5F7" />
        </svg>
      );
    case 'summer':
      return (
        <svg viewBox="0 0 32 32" className={className} aria-hidden="true">
          <circle cx="16" cy="16" r="5.5" fill="#FBBF24" />
          <path d="M16 5 V8 M16 24 V27 M5 16 H8 M24 16 H27 M8.5 8.5 L10.7 10.7 M21.3 21.3 L23.5 23.5 M23.5 8.5 L21.3 10.7 M10.7 21.3 L8.5 23.5" stroke="#FDE68A" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );
    case 'autumn':
      return (
        <svg viewBox="0 0 32 32" className={className} aria-hidden="true">
          <path d="M16 6 C22 10 24 18 16 25 C8 18 10 10 16 6 Z" fill="#F97316" opacity="0.85" />
          <line x1="16" y1="10" x2="16" y2="27" stroke="#FDEFD4" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      );
    case 'winter':
      return (
        <svg viewBox="0 0 32 32" className={className} aria-hidden="true">
          <path d="M16 6 V26 M6 16 H26 M9 9 L23 23 M23 9 L9 23" stroke="#93C5FD" strokeWidth="1.6" strokeLinecap="round" />
          <circle cx="16" cy="16" r="2.5" fill="#E0F2FE" />
        </svg>
      );
    case 'auto':
    default:
      return (
        <svg viewBox="0 0 32 32" className={className} aria-hidden="true">
          <circle cx="16" cy="16" r="9.5" fill="none" stroke="rgba(255,255,255,0.22)" strokeWidth="1.4" />
          <path d="M16 6.5 A9.5 9.5 0 0 1 25.5 16" fill="none" stroke="#FBBF24" strokeWidth="2.2" strokeLinecap="round" />
          <path d="M25.5 16 A9.5 9.5 0 0 1 16 25.5" fill="none" stroke="#F97316" strokeWidth="2.2" strokeLinecap="round" />
          <path d="M16 25.5 A9.5 9.5 0 0 1 6.5 16" fill="none" stroke="#38BDF8" strokeWidth="2.2" strokeLinecap="round" />
          <path d="M6.5 16 A9.5 9.5 0 0 1 16 6.5" fill="none" stroke="#34D399" strokeWidth="2.2" strokeLinecap="round" />
        </svg>
      );
  }
});

/**
 * 3f. Timeline Mode diagrams: Story-Time vs 24h Clock.
 */
export const TimelineModeArt = memo(function TimelineModeArt({
  mode,
  className = FILL_CLASS,
}: {
  mode: TimelineScaleMode;
  className?: string;
}) {
  if (mode === 'story') {
    return (
      <svg viewBox="0 0 140 54" preserveAspectRatio="xMidYMid slice" className={className} aria-hidden="true">
        <rect width="140" height="54" fill="#0D0F14" />
        <line x1="12" y1="27" x2="128" y2="27" stroke="rgba(255,255,255,0.10)" strokeWidth="1.2" />
        <rect x="14" y="22" width="28" height="10" rx="5" fill="#34D399" />
        <circle cx="50" cy="27" r="3" fill="#F4F5F7" />
        <rect x="58" y="22" width="34" height="10" rx="5" fill="#38BDF8" />
        <circle cx="100" cy="27" r="3" fill="#F4F5F7" />
        <rect x="108" y="22" width="20" height="10" rx="5" fill="#FBBF24" />
        <line x1="50" y1="12" x2="50" y2="42" stroke="rgba(244,245,247,0.22)" strokeWidth="1" strokeDasharray="2 2" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 140 54" preserveAspectRatio="xMidYMid slice" className={className} aria-hidden="true">
      <rect width="140" height="54" fill="#0D0F14" />
      <rect x="12" y="23" width="116" height="8" rx="4" fill="#1D222C" />
      {/* Sparse real-clock travel ticks amidst long overnight/home spans */}
      <rect x="44" y="23" width="10" height="8" rx="2" fill="#38BDF8" />
      <rect x="86" y="23" width="14" height="8" rx="2" fill="#34D399" />
      {/* Evenly spaced 24h ruler ticks */}
      {[12, 41, 70, 99, 128].map((x) => (
        <line key={x} x1={x} y1="36" x2={x} y2="42" stroke="rgba(255,255,255,0.22)" strokeWidth="1" />
      ))}
    </svg>
  );
});

/**
 * 3g. Camera Rig diagrams: Chase, Free, Overview.
 */
export const CameraRigArt = memo(function CameraRigArt({
  mode,
  className = FILL_CLASS,
}: {
  mode: CameraRigArtId;
  className?: string;
}) {
  if (mode === 'CHASE') {
    return (
      <svg viewBox="0 0 96 56" preserveAspectRatio="xMidYMid slice" className={className} aria-hidden="true">
        <rect width="96" height="56" fill="#0D0F14" />
        <path d="M 18 46 Q 48 34 78 14" fill="none" stroke="rgba(255,255,255,0.16)" strokeWidth="1.8" strokeLinecap="round" />
        {/* Angled following frustum */}
        <polygon points="32,40 70,12 78,28" fill="rgba(56,189,248,0.18)" stroke="rgba(56,189,248,0.55)" strokeWidth="1" />
        <circle cx="56" cy="26" r="3.4" fill="#38BDF8" stroke="#F4F5F7" strokeWidth="1.2" />
      </svg>
    );
  }
  if (mode === 'FREE') {
    return (
      <svg viewBox="0 0 96 56" preserveAspectRatio="xMidYMid slice" className={className} aria-hidden="true">
        <rect width="96" height="56" fill="#0D0F14" />
        <circle cx="48" cy="28" r="17" fill="none" stroke="rgba(255,255,255,0.22)" strokeWidth="1.2" strokeDasharray="3 3" />
        <path d="M 48 8 V 13 M 48 43 V 48 M 28 28 H 33 M 63 28 H 68" stroke="#8B92A0" strokeWidth="1.3" strokeLinecap="round" />
        <polygon points="48,18 52,28 48,25 44,28" fill="#38BDF8" />
        <polygon points="48,38 52,28 48,31 44,28" fill="#6B7280" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 96 56" preserveAspectRatio="xMidYMid slice" className={className} aria-hidden="true">
      <rect width="96" height="56" fill="#0D0F14" />
      {/* High framing brackets */}
      <path d="M 22 18 V 11 H 30 M 66 11 H 74 V 18 M 22 38 V 45 H 30 M 66 45 H 74 V 38" fill="none" stroke="#F4F5F7" strokeOpacity="0.65" strokeWidth="1.4" strokeLinecap="round" />
      <path d="M 28 36 L 44 22 L 58 30 L 68 18" fill="none" stroke="#38BDF8" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="28" cy="36" r="2.2" fill="#34D399" />
      <circle cx="68" cy="18" r="2.2" fill="#38BDF8" />
    </svg>
  );
});

/**
 * 3h. Precision minimalist multi-bar frequency spectrum SVG that responds
 *     cleanly to Foley intensity (zero JS animation loops, reduced-motion safe).
 */
export const AcousticWaveArt = memo(function AcousticWaveArt({
  intensity,
  active = true,
  className = 'w-full h-12 block',
}: {
  intensity: number;
  active?: boolean;
  className?: string;
}) {
  const norm = active ? Math.min(1, Math.max(0.08, intensity / 100)) : 0.08;
  const profile = [
    0.22, 0.36, 0.54, 0.42, 0.78, 0.94, 0.64, 0.86, 1.0, 0.72, 0.88, 0.6,
    0.92, 0.74, 0.46, 0.62, 0.38, 0.24,
  ];
  return (
    <svg viewBox="0 0 180 48" preserveAspectRatio="xMidYMid meet" className={className} aria-hidden="true">
      <line x1="6" y1="24" x2="174" y2="24" stroke="rgba(255,255,255,0.08)" strokeWidth="1" />
      {profile.map((amp, i) => {
        const barH = Math.max(3, Math.round(amp * norm * 36));
        const x = 10 + i * 9.2;
        const y = 24 - barH / 2;
        const isPeak = i >= 5 && i <= 12;
        return (
          <rect
            key={i}
            x={x}
            y={y}
            width="4.2"
            height={barH}
            rx="2.1"
            fill={active && isPeak ? '#38BDF8' : active ? '#9CA3AF' : '#374151'}
            opacity={active ? (isPeak ? 0.92 : 0.65) : 0.45}
          />
        );
      })}
    </svg>
  );
});

/**
 * 3i. 4 Authentic Miniature Framed Poster Previews for Print Studio.
 */
export const PrintEditionArt = memo(function PrintEditionArt({
  edition,
  className = FILL_CLASS,
}: {
  edition: PosterEditionId;
  className?: string;
}) {
  const palette: Record<
    PosterEditionId,
    {
      paper: string;
      map: string;
      frame: string;
      primary: string;
      secondary: string;
      ink: string;
      muted: string;
    }
  > = {
    ALABASTER_CLAY: {
      paper: '#F4EFE6',
      map: '#EAE2D5',
      frame: '#C8BDAE',
      primary: '#C25234',
      secondary: '#2E2924',
      ink: '#1B1917',
      muted: '#6F6458',
    },
    OBSIDIAN_GOLD: {
      paper: '#090B10',
      map: '#0E121B',
      frame: 'rgba(232,185,73,0.45)',
      primary: '#E8B949',
      secondary: '#F7D774',
      ink: '#F8EFE0',
      muted: '#9C8A63',
    },
    BLUEPRINT_CYANOTYPE: {
      paper: '#0A213D',
      map: '#0E2C50',
      frame: 'rgba(186,230,253,0.42)',
      primary: '#38BDF8',
      secondary: '#E0F7FF',
      ink: '#F0F9FF',
      muted: '#7DD3FC',
    },
    NORDIC_EDITORIAL: {
      paper: '#F4F6F8',
      map: '#E7ECF0',
      frame: '#CBD5E1',
      primary: '#059669',
      secondary: '#E11D48',
      ink: '#0F172A',
      muted: '#64748B',
    },
  };

  const p = palette[edition];
  return (
    <svg viewBox="0 0 100 124" preserveAspectRatio="xMidYMid slice" className={className} aria-hidden="true">
      <rect width="100" height="124" fill="#0D0F14" />
      <rect x="14" y="8" width="72" height="108" rx="2.5" fill={p.paper} stroke="rgba(255,255,255,0.16)" strokeWidth="1" />
      <rect x="21" y="15" width="58" height="72" fill={p.map} stroke={p.frame} strokeWidth="0.9" />
      {/* Subtle coordinate hairlines */}
      <path d="M 21 39 H 79 M 21 63 H 79 M 40 15 V 87 M 60 15 V 87" stroke={p.frame} strokeOpacity="0.45" strokeWidth="0.6" />
      {/* Woven route strokes */}
      <path d="M 26 76 L 44 54 L 58 60 L 73 28" fill="none" stroke={p.primary} strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M 28 38 L 52 50 L 71 72" fill="none" stroke={p.secondary} strokeOpacity="0.72" strokeWidth="1.4" strokeLinecap="round" />
      <circle cx="44" cy="54" r="2.2" fill={p.primary} />
      <circle cx="58" cy="60" r="1.8" fill={p.secondary} />
      {/* Poster typographic footer */}
      <rect x="21" y="93" width="12" height="1.8" rx="0.9" fill={p.primary} />
      <rect x="21" y="98" width="38" height="2.6" rx="1" fill={p.ink} opacity="0.88" />
      <rect x="21" y="104" width="24" height="1.8" rx="0.9" fill={p.muted} opacity="0.75" />
    </svg>
  );
});

/**
 * 3j. Proportional geometric frame silhouettes for Aspect Ratios.
 */
export const AspectRatioIcon = memo(function AspectRatioIcon({
  aspect,
  className = 'w-5 h-5 block',
}: {
  aspect: AspectRatioIconId;
  className?: string;
}) {
  const dims: Record<AspectRatioIconId, { x: number; y: number; w: number; h: number }> = {
    '9:16': { x: 6.5, y: 2.5, w: 11, h: 19 },
    '16:9': { x: 2.5, y: 6.5, w: 19, h: 11 },
    '3:4': { x: 5.5, y: 3.5, w: 13, h: 17 },
    '2:3': { x: 6, y: 3, w: 12, h: 18 },
    '1:1': { x: 4.5, y: 4.5, w: 15, h: 15 },
  };
  const d = dims[aspect];
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <rect
        x={d.x}
        y={d.y}
        width={d.w}
        height={d.h}
        rx="2"
        fill="currentColor"
        fillOpacity="0.10"
        stroke="currentColor"
        strokeWidth="1.6"
      />
    </svg>
  );
});
