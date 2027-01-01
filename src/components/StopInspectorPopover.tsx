import { useEffect, useState } from 'react';
import {
  Briefcase,
  Check,
  Clock,
  Coffee,
  Home,
  Landmark,
  Navigation,
  Repeat,
  TrainFront,
  X,
} from 'lucide-react';
import type { PlaceCategoryId, PlaceVisit } from '../types/timeline';
import { ICON_STROKE_WIDTH } from '../theme/designTokens';
import { formatClock, formatDuration } from '../utils/format';
import { getCoordKey, resolveVisitDisplayName } from '../utils/geocoder';
import { triggerCrownTick } from '../utils/haptics';
import { inferPlaceCategory } from './StopDioramaOverlay';

interface StopInspectorPopoverProps {
  visit: PlaceVisit | null;
  nicknames: Record<string, string>;
  placeCategories: Record<string, PlaceCategoryId>;
  geocodeCache: Record<string, string>;
  onClose: () => void;
  onSavePlaceCustomization: (
    lat: number,
    lng: number,
    nickname: string,
    category: PlaceCategoryId
  ) => void;
  onSeekToVisit: (visit: PlaceVisit) => void;
}

const CATEGORY_OPTIONS: ReadonlyArray<{
  id: PlaceCategoryId;
  label: string;
  icon: typeof Home;
}> = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'work', label: 'Work', icon: Briefcase },
  { id: 'cafe', label: 'Café', icon: Coffee },
  { id: 'transit', label: 'Transit', icon: TrainFront },
  { id: 'landmark', label: 'Landmark', icon: Landmark },
];

/**
 * 1-Tap Native Stop Inspector Sheet Card:
 * Follows ChronoMap's Obsidian design tokens (`#111317` sheet, `#171A20` cards,
 * `1px` hairlines, Lucide icons, `>= 44px` touch targets, zero backdrop-filter).
 */
export function StopInspectorPopover({
  visit,
  nicknames,
  placeCategories,
  geocodeCache,
  onClose,
  onSavePlaceCustomization,
  onSeekToVisit,
}: StopInspectorPopoverProps) {
  const [draftName, setDraftName] = useState('');
  const [draftCategory, setDraftCategory] = useState<PlaceCategoryId>('landmark');

  useEffect(() => {
    if (!visit) return;
    const coordKey = getCoordKey(visit.lat, visit.lng);
    setDraftName(resolveVisitDisplayName(visit, nicknames, geocodeCache));
    setDraftCategory(inferPlaceCategory(visit, placeCategories[coordKey]));
  }, [visit, nicknames, placeCategories, geocodeCache]);

  useEffect(() => {
    if (!visit) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [visit, onClose]);

  if (!visit) return null;

  const totalVisits = visit.intelligence?.totalVisits ?? 1;
  const roleBadge = visit.intelligence?.roleBadge ?? null;
  const roleLabel =
    roleBadge === 'HOME'
      ? 'Home'
      : roleBadge === 'BASE'
        ? 'Base'
        : roleBadge === 'TRANSFER'
          ? 'Transfer'
          : null;

  const handleSave = () => {
    triggerCrownTick(0.5);
    onSavePlaceCustomization(visit.lat, visit.lng, draftName.trim(), draftCategory);
    onClose();
  };

  return (
    <div
      className="fixed inset-x-0 bottom-0 sm:bottom-24 z-40 px-0 sm:px-4 flex justify-center pointer-events-none"
      role="dialog"
      aria-label="Inspect Stop"
    >
      <div
        className="w-full sm:max-w-[400px] rounded-t-[20px] sm:rounded-[20px] obsidian-sheet overflow-hidden pointer-events-auto animate-sheet-up"
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
      >
        {/* Subtle Mobile Drag Handle */}
        <div className="sm:hidden pt-2.5 pb-0.5 flex justify-center">
          <div className="w-9 h-1 rounded-full bg-white/15" />
        </div>

        {/* Header */}
        <div className="px-5 py-3 border-b border-white/[0.08] flex items-center justify-between gap-2">
          <div className="min-w-0 flex items-center gap-2">
            <span className="text-[15px] font-semibold tracking-[-0.01em] text-[#F4F5F7] truncate">
              Stop Details
            </span>
            {roleLabel && (
              <span className="px-2 py-0.5 rounded-[6px] bg-[#171A20] border border-white/[0.08] text-[11px] font-medium text-[#8B92A0] shrink-0">
                {roleLabel}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                triggerCrownTick(0.45);
                onSeekToVisit(visit);
                onClose();
              }}
              className="min-h-[38px] px-3 rounded-[10px] bg-[#171A20] border border-white/[0.10] hover:bg-[#20242C] text-[12px] font-medium text-[#F4F5F7] inline-flex items-center gap-1.5 transition-colors active:scale-[0.97]"
            >
              <Navigation className="w-3.5 h-3.5 text-[#38BDF8]" strokeWidth={ICON_STROKE_WIDTH} />
              <span>Jump</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="w-11 h-11 -mr-2 rounded-[10px] flex items-center justify-center text-[#9CA3AF] hover:text-[#F4F5F7] hover:bg-[#20242C] transition-colors active:scale-[0.97]"
              aria-label="Close Stop Inspector"
            >
              <X className="w-4 h-4" strokeWidth={ICON_STROKE_WIDTH} />
            </button>
          </div>
        </div>

        {/* Body */}
        <div
          className="px-5 pt-4 space-y-4"
          style={{ paddingBottom: 'max(16px, env(safe-area-inset-bottom))' }}
        >
          {/* Telemetry Meta Row: Arrival – Departure, Dwell, Visit Streak */}
          <div className="flex items-center justify-between gap-2 text-[12px] font-mono tabular-nums text-[#9CA3AF] bg-[#171A20] border border-white/[0.08] rounded-[12px] px-3.5 py-2.5">
            <div className="flex items-center gap-1.5 min-w-0">
              <Clock className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" strokeWidth={ICON_STROKE_WIDTH} />
              <span className="text-[#F4F5F7]">
                {formatClock(visit.startTimeMs).slice(0, 5)} –{' '}
                {formatClock(visit.endTimeMs).slice(0, 5)}
              </span>
              <span className="text-[#6B7280]">·</span>
              <span className="text-emerald-400">
                {formatDuration(visit.dwellDurationMs)}
              </span>
            </div>
            <div className="flex items-center gap-1 shrink-0 text-[#D1D5DB]">
              <Repeat className="w-3.5 h-3.5 text-[#8B92A0]" strokeWidth={ICON_STROKE_WIDTH} />
              <span>{totalVisits}×</span>
            </div>
          </div>

          {/* Generous Inline Rename Input (>= 44px height) */}
          <div className="space-y-1.5">
            <label
              htmlFor="stop-inspector-name"
              className="block text-[12px] font-medium text-[#8B92A0]"
            >
              Place name
            </label>
            <input
              id="stop-inspector-name"
              type="text"
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleSave();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  onClose();
                }
              }}
              placeholder="Custom place name..."
              className="w-full h-11 px-3.5 rounded-[12px] bg-[#090A0C] border border-white/[0.12] focus:border-[#38BDF8] text-[14px] text-[#F4F5F7] placeholder-[#6B7280] focus:outline-none transition-colors"
            />
          </div>

          {/* 5-Icon Lucide Category Selector */}
          <div className="grid grid-cols-5 gap-2">
            {CATEGORY_OPTIONS.map((opt) => {
              const Icon = opt.icon;
              const active = draftCategory === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    triggerCrownTick(0.4);
                    setDraftCategory(opt.id);
                  }}
                  className={`min-h-[52px] py-2 px-1 rounded-[11px] border flex flex-col items-center justify-center gap-1 text-[10.5px] font-medium transition-all active:scale-[0.97] ${
                    active
                      ? 'bg-[#20242C] border-[#38BDF8] text-[#F4F5F7]'
                      : 'bg-[#171A20] border-white/[0.08] text-[#9CA3AF] hover:border-white/[0.16] hover:text-[#F4F5F7]'
                  }`}
                >
                  <Icon
                    className={`w-4 h-4 ${active ? 'text-[#38BDF8]' : 'text-[#8B92A0]'}`}
                    strokeWidth={ICON_STROKE_WIDTH}
                  />
                  <span className="truncate max-w-full">{opt.label}</span>
                </button>
              );
            })}
          </div>

          {/* Alabaster Primary Save Button */}
          <button
            type="button"
            onClick={handleSave}
            className="w-full min-h-[48px] rounded-[12px] btn-primary-alabaster text-[14px] font-semibold flex items-center justify-center gap-2 transition-transform duration-100 active:scale-[0.98]"
          >
            <Check className="w-4 h-4" strokeWidth={1.8} />
            <span>Save Place</span>
          </button>
        </div>
      </div>
    </div>
  );
}
