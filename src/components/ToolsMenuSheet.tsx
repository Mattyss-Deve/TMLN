import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Camera,
  ChevronRight,
  Clapperboard,
  Home,
  Image as ImageIcon,
  LayoutGrid,
  Loader2,
  Settings,
} from 'lucide-react';

import { ICON_STROKE_WIDTH } from '../theme/designTokens';
import type { SpatialViewMode, UnitSystem } from '../types/timeline';
import { formatDistance } from '../utils/format';
import { triggerCrownTick } from '../utils/haptics';
import { APP_VERSION } from '../utils/settings';
import { FeatureArtwork, type FeatureArtworkKey } from './hub/FeatureArtwork';
import { ModalHeader, SheetShell } from './ui/SurfacePrimitives';

export type ToolsMenuActionId =
  | 'EARTH_GLOBE'
  | 'CITY_VEINS'
  | 'TIME_SWARM'
  | 'SPLIT_WIPE'
  | 'LIFE_METRO_MAP'
  | 'RENDER_STUDIO'
  | 'YEAR_IN_MOTION'
  | 'PRINT_STUDIO'
  | 'STATS'
  | 'SETTINGS'
  | 'CINEMA_MODE'
  | 'PHOTOS'
  | 'POSTCARD'
  | 'LAUNCH_HUB';

export interface ToolsMenuItemMeta {
  id: ToolsMenuActionId;
  title: string;
  subtitle: string;
  requiresTrip?: boolean;
  requiresMultiDay?: boolean;
}

export type StudioHubChapterId = 'explore' | 'archive' | 'create';

export interface StudioHubCardMeta extends ToolsMenuItemMeta {
  artwork: FeatureArtworkKey;
  chapter: StudioHubChapterId;
  spatialMode?: Exclude<SpatialViewMode, 'day'>;
}

export interface StudioHubChapter {
  id: StudioHubChapterId;
  title: string;
  items: readonly StudioHubCardMeta[];
}

export const EXPLORE_MAP_ITEMS: readonly StudioHubCardMeta[] = [
  {
    id: 'EARTH_GLOBE',
    title: 'Earth Globe',
    subtitle: 'Spin your travels on a sunlit 3D planet',
    artwork: 'EARTH_GLOBE',
    chapter: 'explore',
    spatialMode: 'globe',
  },
  {
    id: 'CITY_VEINS',
    title: 'City Veins',
    subtitle: 'All routes glowing on a 24-hour clock',
    artwork: 'CITY_VEINS',
    chapter: 'explore',
    spatialMode: 'veins',
  },
  {
    id: 'TIME_SWARM',
    title: 'Time Swarm',
    subtitle: 'Watch 2–7 days move together live',
    artwork: 'TIME_SWARM',
    chapter: 'explore',
    spatialMode: 'swarm',
    requiresMultiDay: true,
  },
  {
    id: 'SPLIT_WIPE',
    title: 'Split Wipe',
    subtitle: 'Swipe between styles, years, or days',
    artwork: 'SPLIT_WIPE',
    chapter: 'explore',
    spatialMode: 'split',
  },
] as const;

export const ARCHIVE_ITEMS: readonly StudioHubCardMeta[] = [
  {
    id: 'LIFE_METRO_MAP',
    title: 'Life Metro Map',
    subtitle: 'Your top places as a transit map',
    artwork: 'LIFE_METRO_MAP',
    chapter: 'archive',
  },
  {
    id: 'STATS',
    title: 'Lifetime Stats',
    subtitle: 'Totals, records, and mode splits',
    artwork: 'STATS',
    chapter: 'archive',
  },
] as const;

export const CREATE_EXPORT_ITEMS: readonly StudioHubCardMeta[] = [
  {
    id: 'RENDER_STUDIO',
    title: 'Reel Studio',
    subtitle: 'Record a 9:16 or 16:9 video of this day',
    artwork: 'RENDER_STUDIO',
    chapter: 'create',
    requiresTrip: true,
  },
  {
    id: 'YEAR_IN_MOTION',
    title: 'Year in Motion',
    subtitle: '60-second highlight film of your year',
    artwork: 'YEAR_IN_MOTION',
    chapter: 'create',
    requiresMultiDay: true,
  },
  {
    id: 'PRINT_STUDIO',
    title: 'Print Studio',
    subtitle: 'Export a 4K framed map poster',
    artwork: 'PRINT_STUDIO',
    chapter: 'create',
  },
] as const;

export const STUDIO_HUB_CHAPTERS: readonly StudioHubChapter[] = [
  { id: 'explore', title: 'Explore the Map', items: EXPLORE_MAP_ITEMS },
  { id: 'archive', title: 'Your Archive', items: ARCHIVE_ITEMS },
  { id: 'create', title: 'Create & Export', items: CREATE_EXPORT_ITEMS },
] as const;

/**
 * Preserved flat capability list for backwards compatibility across selectors & tests.
 */
export const PRIMARY_TOOLS_ITEMS: readonly ToolsMenuItemMeta[] = [
  EXPLORE_MAP_ITEMS[0],
  EXPLORE_MAP_ITEMS[1],
  EXPLORE_MAP_ITEMS[2],
  EXPLORE_MAP_ITEMS[3],
  ARCHIVE_ITEMS[0],
  CREATE_EXPORT_ITEMS[0],
  CREATE_EXPORT_ITEMS[1],
  CREATE_EXPORT_ITEMS[2],
  ARCHIVE_ITEMS[1],
  {
    id: 'SETTINGS',
    title: 'Settings',
    subtitle: 'Graphics, audio & cached data',
  },
] as const;

export const SPATIAL_MODE_DISPLAY_NAMES: Record<
  Exclude<SpatialViewMode, 'day'>,
  string
> = {
  globe: 'Earth Globe',
  veins: 'City Veins',
  swarm: 'Time Swarm',
  split: 'Split Wipe',
};

export function getEnabledToolActions(hasActiveTrip: boolean): ToolsMenuActionId[] {
  return PRIMARY_TOOLS_ITEMS.filter(
    (item) => !item.requiresTrip || hasActiveTrip
  ).map((item) => item.id);
}

/**
 * Formats live timeline metadata for the Studio Hub header & Lifetime Stats card
 * (e.g., `616 days · 14,820 km`) without NaN or awkward `0.0 km` edge cases.
 */
export function formatHubTimelineStats(
  dayCount: number,
  totalDistanceM: number,
  units: UnitSystem = 'METRIC'
): string | null {
  const safeDays = Number.isFinite(dayCount) && dayCount > 0 ? Math.round(dayCount) : 0;
  const safeDist =
    Number.isFinite(totalDistanceM) && totalDistanceM > 0 ? totalDistanceM : 0;
  if (safeDays === 0) return null;
  const dayPart = `${safeDays.toLocaleString()} ${safeDays === 1 ? 'day' : 'days'}`;
  if (safeDist <= 0) return dayPart;
  return `${dayPart} · ${formatDistance(safeDist, units)}`;
}

export interface SparseDataHint {
  badge: string;
  message: string;
}

/**
 * Data-aware guard for multi-day or trip-dependent studio cards so users never
 * tap into an empty or broken view on a 1-day or unloaded timeline.
 */
export function getToolSparseDataHint(
  actionId: ToolsMenuActionId,
  ctx: { dayCount: number; hasActiveTrip: boolean }
): SparseDataHint | null {
  const safeDays = Number.isFinite(ctx.dayCount) ? Math.max(0, ctx.dayCount) : 0;
  if (actionId === 'TIME_SWARM' && safeDays < 2) {
    return {
      badge: 'Needs 2+ days',
      message:
        'Time Swarm replays 2 to 7 days together. Import a multi-day timeline to compare days live.',
    };
  }
  if (actionId === 'YEAR_IN_MOTION' && safeDays < 2) {
    return {
      badge: 'Needs 2+ days',
      message:
        'Year in Motion curates highlights across multiple days. Load at least 2 days to build a montage.',
    };
  }
  if (actionId === 'RENDER_STUDIO' && !ctx.hasActiveTrip) {
    return {
      badge: 'Select a day',
      message: 'Choose any recorded day on the map first to record a video reel.',
    };
  }
  return null;
}

export function shouldShowActiveModeBanner(
  activeSpatialMode: SpatialViewMode
): boolean {
  return activeSpatialMode !== 'day';
}

interface ToolsMenuSheetProps {
  isOpen: boolean;
  onClose: () => void;
  hasActiveTrip: boolean;
  pendingPhotoCount: number;
  isExportingPostcard: boolean;
  onSelectAction: (action: ToolsMenuActionId) => void;
  activeSpatialMode?: SpatialViewMode;
  onExitSpatialMode?: () => void;
  dayCount?: number;
  totalDistanceM?: number;
  units?: UnitSystem;
}

export function ToolsMenuSheet({
  isOpen,
  onClose,
  hasActiveTrip,
  pendingPhotoCount,
  isExportingPostcard,
  onSelectAction,
  activeSpatialMode = 'day',
  onExitSpatialMode,
  dayCount = 0,
  totalDistanceM = 0,
  units = 'METRIC',
}: ToolsMenuSheetProps) {
  const [inlineNotice, setInlineNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setInlineNotice(null);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const liveStatsLine = formatHubTimelineStats(dayCount, totalDistanceM, units);
  const showActiveBanner = shouldShowActiveModeBanner(activeSpatialMode);
  const activeModeLabel =
    activeSpatialMode !== 'day'
      ? SPATIAL_MODE_DISPLAY_NAMES[activeSpatialMode]
      : null;

  const handleCardSelect = (item: StudioHubCardMeta) => {
    const hint = getToolSparseDataHint(item.id, { dayCount, hasActiveTrip });
    if (hint) {
      triggerCrownTick(0.3);
      setInlineNotice(hint.message);
      return;
    }
    triggerCrownTick(0.5);
    setInlineNotice(null);
    onClose();
    onSelectAction(item.id);
  };

  const triggerUtility = (action: ToolsMenuActionId) => {
    triggerCrownTick(0.4);
    setInlineNotice(null);
    onClose();
    onSelectAction(action);
  };

  return (
    <SheetShell
      isOpen={isOpen}
      onClose={onClose}
      ariaLabel="ChronoMap Studio Gallery Hub"
      align="bottom"
      maxWidthClass="sm:max-w-[520px]"
      maxHeightClass="max-h-[88vh]"
    >
      <ModalHeader
        title="Studio"
        subtitle={liveStatsLine ?? 'Explore, review, and export your timeline'}
        icon={
          <LayoutGrid
            className="w-4 h-4 text-[#8B92A0]"
            strokeWidth={ICON_STROKE_WIDTH}
          />
        }
        onClose={onClose}
        closeLabel="Close Studio Hub"
        showDragHandle
      />

      {/* Context-Aware Active Spatial Mode Banner */}
      {showActiveBanner && activeModeLabel && onExitSpatialMode && (
        <div className="shrink-0 px-5 py-2.5 bg-[#181B20] border-b border-white/[0.08] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className="w-2 h-2 rounded-full bg-[#38BDF8] shrink-0"
              aria-hidden="true"
            />
            <span className="text-[12px] font-medium text-[#D1D5DB] truncate">
              Active:{' '}
              <span className="text-[#F4F5F7] font-semibold">
                {activeModeLabel}
              </span>
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              triggerCrownTick(0.5);
              onExitSpatialMode();
              onClose();
            }}
            className="min-h-[36px] px-3 py-1.5 rounded-[10px] btn-primary-alabaster text-[12px] font-semibold inline-flex items-center gap-1.5 shrink-0 transition-transform duration-100 active:scale-[0.97]"
          >
            <ArrowLeft className="w-3.5 h-3.5" strokeWidth={1.7} />
            <span>Back to Day</span>
          </button>
        </div>
      )}

      {/* Scrollable 3-Chapter Visual Gallery Body */}
      <div className="flex-1 overflow-y-auto obsidian-scroll px-5 py-4 space-y-5">
        {/* Calm Inline Sparse-Data Notice (appears only when user taps a gated card) */}
        {inlineNotice && (
          <div
            role="status"
            aria-live="polite"
            className="px-3.5 py-2.5 rounded-[12px] bg-[#181B20] border border-white/[0.10] text-[12px] text-[#D1D5DB] leading-relaxed"
          >
            {inlineNotice}
          </div>
        )}

        {/* Section 1 — Explore the Map (2x2 Visual Card Grid) */}
        <section className="space-y-2.5" aria-labelledby="hub-section-explore">
          <h3
            id="hub-section-explore"
            className="text-[12px] font-medium text-[#8B92A0] tracking-[0.01em]"
          >
            Explore the Map
          </h3>
          <div className="grid grid-cols-2 gap-2.5">
            {EXPLORE_MAP_ITEMS.map((item) => {
              const isActive =
                item.spatialMode !== undefined &&
                activeSpatialMode === item.spatialMode;
              const hint = getToolSparseDataHint(item.id, {
                dayCount,
                hasActiveTrip,
              });
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleCardSelect(item)}
                  aria-disabled={Boolean(hint)}
                  className={`group rounded-[14px] overflow-hidden text-left bg-[#181B20] border transition-all duration-100 active:scale-[0.98] flex flex-col ${
                    isActive
                      ? 'border-[#38BDF8] ring-1 ring-[#38BDF8]/40'
                      : 'border-white/[0.08] hover:border-white/[0.16] hover:bg-[#1E2229]'
                  } ${hint ? 'opacity-65' : ''}`}
                >
                  <div className="relative aspect-[15/8] w-full bg-[#0D0F14] border-b border-white/[0.06] overflow-hidden">
                    <FeatureArtwork artwork={item.artwork} />
                    {isActive && (
                      <span className="absolute top-2 right-2 px-1.5 py-0.5 rounded-[6px] bg-[#111317]/90 border border-[#38BDF8]/50 text-[10px] font-medium text-[#38BDF8]">
                        Active
                      </span>
                    )}
                    {!isActive && hint && (
                      <span className="absolute top-2 right-2 px-1.5 py-0.5 rounded-[6px] bg-[#111317]/90 border border-white/[0.10] text-[10px] font-medium text-[#9CA3AF]">
                        {hint.badge}
                      </span>
                    )}
                  </div>
                  <div className="px-3 py-2.5 flex-1 flex flex-col justify-start">
                    <div className="text-[14px] font-semibold text-[#F4F5F7] leading-snug">
                      {item.title}
                    </div>
                    <div className="mt-0.5 text-[11.5px] text-[#8B92A0] leading-snug line-clamp-2">
                      {item.subtitle}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* Section 2 — Your Archive (2-Column Visual Cards) */}
        <section className="space-y-2.5" aria-labelledby="hub-section-archive">
          <h3
            id="hub-section-archive"
            className="text-[12px] font-medium text-[#8B92A0] tracking-[0.01em]"
          >
            Your Archive
          </h3>
          <div className="grid grid-cols-2 gap-2.5">
            {ARCHIVE_ITEMS.map((item) => {
              const subtitle =
                item.id === 'STATS' && liveStatsLine
                  ? liveStatsLine
                  : item.subtitle;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleCardSelect(item)}
                  className="group rounded-[14px] overflow-hidden text-left bg-[#181B20] hover:bg-[#1E2229] border border-white/[0.08] hover:border-white/[0.16] transition-all duration-100 active:scale-[0.98] flex flex-col"
                >
                  <div className="relative aspect-[15/8] w-full bg-[#0D0F14] border-b border-white/[0.06] overflow-hidden">
                    <FeatureArtwork artwork={item.artwork} />
                  </div>
                  <div className="px-3 py-2.5 flex-1 flex flex-col justify-start">
                    <div className="text-[14px] font-semibold text-[#F4F5F7] leading-snug">
                      {item.title}
                    </div>
                    <div
                      className={`mt-0.5 text-[11.5px] text-[#8B92A0] leading-snug line-clamp-2 ${
                        item.id === 'STATS' && liveStatsLine
                          ? 'font-mono tabular-nums text-[#9CA3AF]'
                          : ''
                      }`}
                    >
                      {subtitle}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* Section 3 — Create & Export (3 Horizontal Visual Cards for Portrait Readability) */}
        <section className="space-y-2.5" aria-labelledby="hub-section-create">
          <h3
            id="hub-section-create"
            className="text-[12px] font-medium text-[#8B92A0] tracking-[0.01em]"
          >
            Create &amp; Export
          </h3>
          <div className="space-y-2">
            {CREATE_EXPORT_ITEMS.map((item) => {
              const hint = getToolSparseDataHint(item.id, {
                dayCount,
                hasActiveTrip,
              });
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleCardSelect(item)}
                  aria-disabled={Boolean(hint)}
                  className={`w-full min-h-[72px] p-2 pr-3 rounded-[14px] bg-[#181B20] hover:bg-[#1E2229] border border-white/[0.08] hover:border-white/[0.16] flex items-center gap-3 text-left group transition-all duration-100 active:scale-[0.985] ${
                    hint ? 'opacity-65' : ''
                  }`}
                >
                  <div className="w-[88px] h-[54px] rounded-[10px] overflow-hidden bg-[#0D0F14] border border-white/[0.07] shrink-0">
                    <FeatureArtwork artwork={item.artwork} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-[14px] font-semibold text-[#F4F5F7] leading-snug truncate">
                        {item.title}
                      </span>
                      {hint && (
                        <span className="px-1.5 py-0.5 rounded-[6px] bg-[#111317] border border-white/[0.08] text-[10px] font-medium text-[#8B92A0] shrink-0">
                          {hint.badge}
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 text-[12px] text-[#8B92A0] leading-snug truncate">
                      {item.subtitle}
                    </div>
                  </div>
                  <ChevronRight
                    className="w-4 h-4 text-[#6B7280] group-hover:text-[#F4F5F7] shrink-0 transition-colors"
                    strokeWidth={ICON_STROKE_WIDTH}
                  />
                </button>
              );
            })}
          </div>
        </section>

        {/* Quiet Quick Utilities Strip (Cinema, Photos, Postcard, Timeline Hub) */}
        <div className="pt-1 grid grid-cols-2 gap-2">
          {hasActiveTrip && (
            <button
              type="button"
              onClick={() => triggerUtility('CINEMA_MODE')}
              className="min-h-[44px] px-3 py-2 rounded-[11px] bg-[#181B20] hover:bg-[#21252C] border border-white/[0.07] flex items-center gap-2 text-[12px] font-medium text-[#D1D5DB] hover:text-[#F4F5F7] transition-all duration-100 active:scale-[0.97]"
            >
              <Clapperboard
                className="w-4 h-4 text-[#8B92A0] shrink-0"
                strokeWidth={ICON_STROKE_WIDTH}
              />
              <span className="truncate">Cinema Mode</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => triggerUtility('PHOTOS')}
            className="min-h-[44px] px-3 py-2 rounded-[11px] bg-[#181B20] hover:bg-[#21252C] border border-white/[0.07] flex items-center gap-2 text-[12px] font-medium text-[#D1D5DB] hover:text-[#F4F5F7] transition-all duration-100 active:scale-[0.97]"
          >
            <ImageIcon
              className="w-4 h-4 text-[#8B92A0] shrink-0"
              strokeWidth={ICON_STROKE_WIDTH}
            />
            <span className="truncate">Photos</span>
            {pendingPhotoCount > 0 && (
              <span className="ml-auto text-[11px] font-mono tabular-nums text-[#38BDF8]">
                {pendingPhotoCount}
              </span>
            )}
          </button>

          {hasActiveTrip && (
            <button
              type="button"
              disabled={isExportingPostcard}
              onClick={() => triggerUtility('POSTCARD')}
              className="min-h-[44px] px-3 py-2 rounded-[11px] bg-[#181B20] hover:bg-[#21252C] border border-white/[0.07] flex items-center gap-2 text-[12px] font-medium text-[#D1D5DB] hover:text-[#F4F5F7] transition-all duration-100 active:scale-[0.97] disabled:opacity-50"
            >
              {isExportingPostcard ? (
                <Loader2
                  className="w-4 h-4 text-[#38BDF8] animate-spin shrink-0"
                  strokeWidth={ICON_STROKE_WIDTH}
                />
              ) : (
                <Camera
                  className="w-4 h-4 text-[#8B92A0] shrink-0"
                  strokeWidth={ICON_STROKE_WIDTH}
                />
              )}
              <span className="truncate">Postcard</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => triggerUtility('LAUNCH_HUB')}
            className="min-h-[44px] px-3 py-2 rounded-[11px] bg-[#181B20] hover:bg-[#21252C] border border-white/[0.07] flex items-center gap-2 text-[12px] font-medium text-[#D1D5DB] hover:text-[#F4F5F7] transition-all duration-100 active:scale-[0.97]"
          >
            <Home
              className="w-4 h-4 text-[#8B92A0] shrink-0"
              strokeWidth={ICON_STROKE_WIDTH}
            />
            <span className="truncate">Timeline Hub</span>
          </button>
        </div>
      </div>

      {/* Separated Calm Settings Utility Footer */}
      <div
        className="shrink-0 px-5 pt-2 bg-[#111317]"
        style={{
          borderTop: '1px solid rgba(255, 255, 255, 0.08)',
          paddingBottom: 'max(12px, env(safe-area-inset-bottom))',
        }}
      >
        <button
          type="button"
          onClick={() => triggerUtility('SETTINGS')}
          className="w-full min-h-[48px] px-1 flex items-center justify-between gap-3 text-left group transition-all duration-100 active:scale-[0.985]"
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-[10px] bg-[#181B20] border border-white/[0.08] flex items-center justify-center shrink-0 group-hover:bg-[#21252C] transition-colors">
              <Settings
                className="w-4 h-4 text-[#D1D5DB]"
                strokeWidth={1.5}
              />
            </div>
            <span className="text-[14px] font-medium text-[#F4F5F7]">
              Settings
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span className="text-[11px] font-mono tabular-nums text-[#8B92A0]">
              {dayCount > 0
                ? `${APP_VERSION} · ${dayCount.toLocaleString()} ${dayCount === 1 ? 'day' : 'days'}`
                : APP_VERSION}
            </span>
            <ChevronRight
              className="w-4 h-4 text-[#6B7280] group-hover:text-[#F4F5F7] transition-colors"
              strokeWidth={ICON_STROKE_WIDTH}
            />
          </div>
        </button>
      </div>
    </SheetShell>
  );
}
