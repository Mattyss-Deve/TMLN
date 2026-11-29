import { useEffect, useState } from 'react';
import {
  Camera,
  ChevronLeft,
  ChevronRight,
  Clock,
  MapPin,
  Navigation,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AccentThemeId,
  PhotoBurstStack,
  PhotoPin,
  PhotoPinStatus,
} from '../types/timeline';
import { formatClock, formatDateKeyLabel } from '../utils/format';
import { ACCENT_THEMES } from '../utils/settings';

interface PhotoMemoryLightboxProps {
  stack: PhotoBurstStack | null;
  accentTheme: AccentThemeId;
  dayCoverPhotoIds: Record<string, string>;
  onClose: () => void;
  onSetDayCover: (dayId: string, photoPinId: string) => void;
  onUpdateStatus: (pinIds: string[], status: PhotoPinStatus) => void;
  onSeekToPhoto: (pin: PhotoPin) => void;
}

export function PhotoMemoryLightbox({
  stack,
  accentTheme,
  dayCoverPhotoIds,
  onClose,
  onSetDayCover,
  onUpdateStatus,
  onSeekToPhoto,
}: PhotoMemoryLightboxProps) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [imageUrl, setImageUrl] = useState<string | null>(null);

  const accent = ACCENT_THEMES[accentTheme];

  useEffect(() => {
    setActiveIndex(0);
  }, [stack?.stackId]);

  const currentPin =
    stack && stack.photos.length > 0
      ? stack.photos[Math.min(activeIndex, stack.photos.length - 1)]
      : null;

  useEffect(() => {
    if (!currentPin) {
      setImageUrl(null);
      return;
    }
    const url = URL.createObjectURL(currentPin.thumbnailBlob);
    setImageUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [currentPin]);

  if (!stack || !currentPin) return null;

  const isCover = dayCoverPhotoIds[currentPin.dayId] === currentPin.id;
  const count = stack.photos.length;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Photo Memory Lightbox"
    >
      <div
        className="w-full max-w-md rounded-2xl instrument-surface-strong overflow-hidden text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Bar */}
        <div className="px-3.5 py-2.5 border-b border-white/[0.08] flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-xs font-semibold text-white truncate">
              {currentPin.title}
            </div>
            <div className="text-[10px] font-mono text-slate-400 tabular-nums flex items-center gap-1.5">
              <span>{formatDateKeyLabel(currentPin.dayId)}</span>
              <span>·</span>
              <Clock className="w-2.5 h-2.5" />
              <span>{formatClock(currentPin.timestampMs)}</span>
              {count > 1 && (
                <>
                  <span>·</span>
                  <span style={{ color: accent.text }}>
                    {activeIndex + 1} / {count}
                  </span>
                </>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.07]"
            aria-label="Close memory viewer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Main Framed Photo with Burst Prev/Next Controls */}
        <div className="relative bg-[#050810] flex items-center justify-center max-h-[52vh] min-h-[240px]">
          {imageUrl && (
            <img
              src={imageUrl}
              alt={currentPin.title}
              className="w-full max-h-[52vh] object-contain"
            />
          )}

          {count > 1 && (
            <>
              <button
                type="button"
                disabled={activeIndex <= 0}
                onClick={() => setActiveIndex((i) => Math.max(0, i - 1))}
                className="absolute left-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-black/65 border border-white/15 flex items-center justify-center text-white disabled:opacity-30"
                aria-label="Previous burst photo"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                disabled={activeIndex >= count - 1}
                onClick={() => setActiveIndex((i) => Math.min(count - 1, i + 1))}
                className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-black/65 border border-white/15 flex items-center justify-center text-white disabled:opacity-30"
                aria-label="Next burst photo"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </>
          )}
        </div>

        {/* Metadata + Actions */}
        <div className="p-3.5 space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap text-[10px] font-mono">
            <span
              className="px-2 py-0.5 rounded-md border"
              style={{
                color:
                  currentPin.sourceType === 'timeline-inferred'
                    ? '#fbbf24'
                    : '#34d399',
                borderColor:
                  currentPin.sourceType === 'timeline-inferred'
                    ? 'rgba(251,191,36,0.4)'
                    : 'rgba(52,211,153,0.4)',
                backgroundColor:
                  currentPin.sourceType === 'timeline-inferred'
                    ? 'rgba(251,191,36,0.12)'
                    : 'rgba(52,211,153,0.12)',
              }}
            >
              {currentPin.sourceType === 'timeline-inferred'
                ? `Timeline-Inferred · ${currentPin.confidence}%`
                : `${currentPin.confidence}% GPS Match · ${currentPin.distanceToRouteMeters}m`}
            </span>

            <div className="flex items-center gap-2 text-slate-400">
              {currentPin.cameraModel && (
                <span className="inline-flex items-center gap-1">
                  <Camera className="w-3 h-3" />
                  {currentPin.cameraModel}
                </span>
              )}
              <span className="inline-flex items-center gap-0.5">
                <MapPin className="w-3 h-3" />
                {currentPin.lat.toFixed(4)}, {currentPin.lng.toFixed(4)}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            <button
              type="button"
              onClick={() => onSetDayCover(currentPin.dayId, currentPin.id)}
              className={`flex items-center justify-center gap-1.5 py-2 px-2 rounded-xl border text-[11px] font-semibold active:scale-[0.97] transition-all ${
                isCover
                  ? 'bg-amber-400/20 border-amber-400/50 text-amber-200'
                  : 'instrument-inset text-slate-200 hover:text-amber-200'
              }`}
            >
              <Star className={`w-3.5 h-3.5 ${isCover ? 'fill-current' : ''}`} />
              <span>{isCover ? 'Day Cover' : 'Set Cover'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                onSeekToPhoto(currentPin);
                onClose();
              }}
              className="flex items-center justify-center gap-1.5 py-2 px-2 rounded-xl text-[11px] font-semibold active:scale-[0.97] transition-all"
              style={{
                backgroundColor: accent.buttonBg,
                color: accent.buttonText,
              }}
            >
              <Navigation className="w-3.5 h-3.5" />
              <span>Jump Here</span>
            </button>

            <button
              type="button"
              onClick={() => {
                onUpdateStatus([currentPin.id], 'discarded');
                if (count <= 1) onClose();
              }}
              className="flex items-center justify-center gap-1.5 py-2 px-2 rounded-xl bg-rose-500/12 border border-rose-400/30 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/22 active:scale-[0.97]"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Discard</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
