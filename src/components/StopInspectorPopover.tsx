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
import { inferPlaceCategory } from './StopDioramaOverlay';
import { formatClock, formatDuration } from '../utils/format';
import { getCoordKey, resolveVisitDisplayName } from '../utils/geocoder';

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
 * 1-Tap Native Stop Inspector Bottom Card (v4.0.0):
 * Opens when tapping any GPU-rendered 3D rooftop stop pill on the map.
 * Follows ChronoMap's Senior Obsidian design system (zero backdrop-filter blur
 * over WebGL, zero neon glow, hairline borders, 1.5px Lucide strokes, alabaster
 * primary action).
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
    onSavePlaceCustomization(visit.lat, visit.lng, draftName.trim(), draftCategory);
    onClose();
  };

  return (
    <div
      className="fixed inset-x-0 bottom-24 z-40 px-3 sm:px-0 flex justify-center pointer-events-none"
      role="dialog"
      aria-label="Inspect Stop"
    >
      <div
        className="w-full max-w-[380px] rounded-[16px] bg-[#111317] border border-white/[0.10] shadow-2xl overflow-hidden pointer-events-auto"
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-white/[0.08] flex items-center justify-between gap-2">
          <div className="min-w-0 flex items-center gap-2">
            <span className="text-[13px] font-semibold text-[#F4F5F7] truncate">
              Stop Details
            </span>
            {roleLabel && (
              <span className="px-1.5 py-0.5 rounded-[6px] bg-[#181B20] border border-white/[0.10] text-[10px] font-mono uppercase tracking-wider text-[#9CA3AF] shrink-0">
                {roleLabel}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                onSeekToVisit(visit);
                onClose();
              }}
              className="h-7 px-2.5 rounded-[8px] bg-[#181B20] border border-white/[0.10] hover:bg-[#21252C] text-[11px] font-medium text-[#F4F5F7] inline-flex items-center gap-1 transition-colors"
            >
              <Navigation className="w-3 h-3 text-[#38BDF8]" strokeWidth={1.5} />
              <span>Jump</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="w-7 h-7 rounded-[8px] flex items-center justify-center text-[#9CA3AF] hover:text-[#F4F5F7] hover:bg-[#21252C] transition-colors"
              aria-label="Close Stop Inspector"
            >
              <X className="w-4 h-4" strokeWidth={1.5} />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="px-4 py-3.5 space-y-3">
          {/* Telemetry Meta Row: Arrival – Departure, Dwell, Visit Streak */}
          <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-[#9CA3AF] bg-[#181B20] border border-white/[0.08] rounded-[10px] px-3 py-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <Clock className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" strokeWidth={1.5} />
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
              <Repeat className="w-3 h-3 text-[#9CA3AF]" strokeWidth={1.5} />
              <span>{totalVisits}×</span>
            </div>
          </div>

          {/* Inline Rename Input */}
          <div className="space-y-1.5">
            <label
              htmlFor="stop-inspector-name"
              className="block text-[11px] font-medium text-[#9CA3AF]"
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
              className="w-full h-9 px-3 rounded-[10px] bg-[#090A0C] border border-white/[0.12] focus:border-[#38BDF8] text-[13px] text-[#F4F5F7] placeholder-[#6B7280] focus:outline-none transition-colors"
            />
          </div>

          {/* 5-Icon Category Selector */}
          <div className="grid grid-cols-5 gap-1.5">
            {CATEGORY_OPTIONS.map((opt) => {
              const Icon = opt.icon;
              const active = draftCategory === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setDraftCategory(opt.id)}
                  className={`py-2 px-1 rounded-[9px] border flex flex-col items-center justify-center gap-1 text-[10px] font-medium transition-colors ${
                    active
                      ? 'bg-[#21252C] border-[#38BDF8] text-[#F4F5F7]'
                      : 'bg-[#181B20] border-white/[0.08] text-[#9CA3AF] hover:text-[#F4F5F7]'
                  }`}
                >
                  <Icon
                    className={`w-3.5 h-3.5 ${active ? 'text-[#38BDF8]' : 'text-[#9CA3AF]'}`}
                    strokeWidth={1.5}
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
            className="w-full h-9 rounded-[10px] btn-primary-alabaster text-[13px] font-semibold flex items-center justify-center gap-1.5 transition-colors"
          >
            <Check className="w-4 h-4" strokeWidth={1.8} />
            <span>Save Place</span>
          </button>
        </div>
      </div>
    </div>
  );
}
