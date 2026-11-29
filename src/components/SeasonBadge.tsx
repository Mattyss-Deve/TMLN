import type { SeasonId } from '../types/timeline';
import { SEASON_PALETTES } from '../utils/seasons';

interface SeasonIconProps {
  season: SeasonId;
  className?: string;
}

/**
 * Custom crisp SVG season emblems (Spring cherry blossom, Summer radiant sun,
 * Autumn maple leaf, Winter 6-point snow crystal).
 */
export function SeasonIcon({ season, className = 'w-3.5 h-3.5' }: SeasonIconProps) {
  switch (season) {
    case 'spring':
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <path
            d="M10 2.2C11.4 4.1 12.2 6.1 10 8.2C7.8 6.1 8.6 4.1 10 2.2Z"
            fill="currentColor"
          />
          <path
            d="M17.4 7.6C15.1 8.3 13 8.5 11.7 9.8C13.6 11.4 15.8 11.3 17.4 7.6Z"
            fill="currentColor"
          />
          <path
            d="M14.6 16.4C13.4 14.3 12.1 12.7 10.6 11.9C10.5 14.3 11.5 16.1 14.6 16.4Z"
            fill="currentColor"
          />
          <path
            d="M5.4 16.4C8.5 16.1 9.5 14.3 9.4 11.9C7.9 12.7 6.6 14.3 5.4 16.4Z"
            fill="currentColor"
          />
          <path
            d="M2.6 7.6C4.2 11.3 6.4 11.4 8.3 9.8C7 8.5 4.9 8.3 2.6 7.6Z"
            fill="currentColor"
          />
          <circle cx="10" cy="10" r="1.7" fill="#fef08a" />
        </svg>
      );
    case 'summer':
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <circle cx="10" cy="10" r="3.8" fill="currentColor" />
          <path
            d="M10 2.2V4.4M10 15.6V17.8M2.2 10H4.4M15.6 10H17.8M4.5 4.5L6.1 6.1M13.9 13.9L15.5 15.5M15.5 4.5L13.9 6.1M6.1 13.9L4.5 15.5"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
      );
    case 'autumn':
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <path
            d="M10 2L12.1 6.8L17.2 6.2L13.6 10.2L15.4 14.8L10.8 13.1V17.8H9.2V13.1L4.6 14.8L6.4 10.2L2.8 6.2L7.9 6.8L10 2Z"
            fill="currentColor"
          />
        </svg>
      );
    case 'winter':
    default:
      return (
        <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
          <path
            d="M10 2.2V17.8M3.2 6.1L16.8 13.9M16.8 6.1L3.2 13.9"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          <path
            d="M8.1 4.1L10 5.6L11.9 4.1M8.1 15.9L10 14.4L11.9 15.9M4.2 8.7L6.2 7.8L5.9 5.6M15.8 11.3L13.8 12.2L14.1 14.4"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
  }
}

interface SeasonBadgeProps {
  season: SeasonId;
  compact?: boolean;
  className?: string;
}

export function SeasonBadge({
  season,
  compact = false,
  className = '',
}: SeasonBadgeProps) {
  const palette = SEASON_PALETTES[season];
  return (
    <span
      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border text-[10px] font-medium shrink-0 ${className}`}
      style={{
        color: palette.accentColor,
        borderColor: `${palette.accentColor}44`,
        backgroundColor: `${palette.accentColor}16`,
      }}
      title={`Season: ${palette.label}`}
    >
      <SeasonIcon season={season} className="w-3 h-3 shrink-0" />
      <span className={compact ? 'hidden md:inline' : ''}>{palette.label}</span>
    </span>
  );
}
