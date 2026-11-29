import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  Camera,
  Check,
  CheckCheck,
  Clock,
  FolderOpen,
  Image as ImageIcon,
  Layers,
  Loader2,
  MapPin,
  Navigation,
  ShieldCheck,
  Sparkles,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AccentThemeId,
  PhotoImportProgress,
  PhotoImportSummary,
  PhotoPin,
  PhotoPinStatus,
} from '../types/timeline';
import { formatClock, formatDateKeyLabel } from '../utils/format';
import { groupPhotoPinsIntoStacks } from '../utils/photoStore';
import { ACCENT_THEMES, APP_VERSION } from '../utils/settings';

type ModalTab = 'IMPORT' | 'TRIAGE';
type TriageFilter = 'PENDING' | 'CONFIRMED' | 'THIS_DAY' | 'DISCARDED';

interface PhotoImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  accentTheme: AccentThemeId;
  hasTimelineLoaded: boolean;
  activeDayId: string | null;
  allPins: PhotoPin[];
  dayCoverPhotoIds: Record<string, string>;
  isImporting: boolean;
  importProgress: PhotoImportProgress | null;
  lastSummary: PhotoImportSummary | null;
  onImportTakeoutZip: (file: File, includeScreenshots: boolean) => void;
  onImportPhotoFiles: (files: File[], includeScreenshots: boolean) => void;
  onCancelImport: () => void;
  onUpdateStatus: (pinIds: string[], status: PhotoPinStatus) => void;
  onSetDayCover: (dayId: string, photoPinId: string) => void;
  onJumpToPhoto: (pin: PhotoPin) => void;
}

function ThumbnailImage({
  blob,
  alt,
  className = '',
}: {
  blob: Blob;
  alt: string;
  className?: string;
}) {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    const objUrl = URL.createObjectURL(blob);
    setUrl(objUrl);
    return () => {
      URL.revokeObjectURL(objUrl);
    };
  }, [blob]);

  if (!url) {
    return (
      <div
        className={`bg-slate-900/90 flex items-center justify-center ${className}`}
      >
        <ImageIcon className="w-4 h-4 text-slate-600" />
      </div>
    );
  }

  return <img src={url} alt={alt} className={className} loading="lazy" />;
}

function getSourceBadge(pin: PhotoPin): { label: string; color: string } {
  if (pin.sourceType === 'timeline-inferred') {
    return { label: `Timeline-Inferred · ${pin.confidence}%`, color: '#fbbf24' };
  }
  if (pin.sourceType === 'takeout-sidecar') {
    return { label: `Takeout GPS · ${pin.confidence}%`, color: '#34d399' };
  }
  return { label: `EXIF GPS · ${pin.confidence}%`, color: '#38bdf8' };
}

export function PhotoImportModal({
  isOpen,
  onClose,
  accentTheme,
  hasTimelineLoaded,
  activeDayId,
  allPins,
  dayCoverPhotoIds,
  isImporting,
  importProgress,
  lastSummary,
  onImportTakeoutZip,
  onImportPhotoFiles,
  onCancelImport,
  onUpdateStatus,
  onSetDayCover,
  onJumpToPhoto,
}: PhotoImportModalProps) {
  const zipInputRef = useRef<HTMLInputElement>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);

  const [activeTab, setActiveTab] = useState<ModalTab>('IMPORT');
  const [triageFilter, setTriageFilter] = useState<TriageFilter>('PENDING');
  const [includeScreenshots, setIncludeScreenshots] = useState(false);
  const [expandedStackId, setExpandedStackId] = useState<string | null>(null);

  const accent = ACCENT_THEMES[accentTheme];

  const counts = useMemo(() => {
    let pending = 0;
    let confirmed = 0;
    let discarded = 0;
    let thisDay = 0;
    for (const p of allPins) {
      if (p.status === 'pending') pending++;
      else if (p.status === 'confirmed') confirmed++;
      else if (p.status === 'discarded') discarded++;
      if (activeDayId && p.dayId === activeDayId && p.status !== 'discarded') {
        thisDay++;
      }
    }
    return { pending, confirmed, discarded, thisDay };
  }, [allPins, activeDayId]);

  // Switch cleanly to Triage tab right after an import finishes with matched photos
  useEffect(() => {
    if (lastSummary && lastSummary.importedCount > 0 && !isImporting) {
      setActiveTab('TRIAGE');
      setTriageFilter(lastSummary.pendingCount > 0 ? 'PENDING' : 'CONFIRMED');
    }
  }, [lastSummary, isImporting]);

  const filteredPins = useMemo(() => {
    return allPins.filter((p) => {
      if (triageFilter === 'PENDING') return p.status === 'pending';
      if (triageFilter === 'CONFIRMED') return p.status === 'confirmed';
      if (triageFilter === 'DISCARDED') return p.status === 'discarded';
      return Boolean(activeDayId && p.dayId === activeDayId && p.status !== 'discarded');
    });
  }, [allPins, triageFilter, activeDayId]);

  const stacks = useMemo(
    () => groupPhotoPinsIntoStacks(filteredPins),
    [filteredPins]
  );

  const highConfPendingIds = useMemo(
    () =>
      allPins
        .filter((p) => p.status === 'pending' && p.confidence >= 75)
        .map((p) => p.id),
    [allPins]
  );

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/65 backdrop-blur-sm"
      onClick={isImporting ? undefined : onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Photo Memories Co-Import and Triage"
    >
      <input
        ref={zipInputRef}
        type="file"
        accept=".zip,application/zip,application/x-zip-compressed"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) {
            onImportTakeoutZip(f, includeScreenshots);
            e.target.value = '';
          }
        }}
      />
      <input
        ref={photoInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => {
          const list = e.target.files ? Array.from(e.target.files) : [];
          if (list.length > 0) {
            onImportPhotoFiles(list, includeScreenshots);
            e.target.value = '';
          }
        }}
      />

      <div
        className="w-full max-w-lg rounded-2xl instrument-surface-strong overflow-hidden flex flex-col max-h-[86vh] text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-white/[0.08] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className="w-7 h-7 rounded-lg border flex items-center justify-center shrink-0"
              style={{
                backgroundColor: accent.softBg,
                borderColor: accent.border,
              }}
            >
              <ImageIcon className="w-4 h-4" style={{ color: accent.primary }} />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-white truncate">
                Photo Memories &amp; Sensor Fusion
              </h2>
              <p className="text-[10px] text-slate-400 truncate">
                Google Takeout streaming ZIP &amp; EXIF co-import
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={isImporting}
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.07] disabled:opacity-40"
            aria-label="Close photo co-import"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Segmented Import / Triage Top Tab Bar */}
        <div className="px-4 pt-3 pb-1 shrink-0">
          <div className="grid grid-cols-2 gap-1 p-1 rounded-xl instrument-inset">
            <button
              type="button"
              onClick={() => setActiveTab('IMPORT')}
              className="flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-lg text-xs font-semibold border transition-all"
              style={{
                backgroundColor:
                  activeTab === 'IMPORT' ? accent.softBg : 'transparent',
                borderColor:
                  activeTab === 'IMPORT' ? accent.border : 'transparent',
                color: activeTab === 'IMPORT' ? accent.text : '#94a3b8',
              }}
            >
              <Archive className="w-3.5 h-3.5" />
              <span>Co-Import</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('TRIAGE')}
              className="flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-lg text-xs font-semibold border transition-all"
              style={{
                backgroundColor:
                  activeTab === 'TRIAGE' ? accent.softBg : 'transparent',
                borderColor:
                  activeTab === 'TRIAGE' ? accent.border : 'transparent',
                color: activeTab === 'TRIAGE' ? accent.text : '#94a3b8',
              }}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>Triage &amp; Covers</span>
              {counts.pending > 0 && (
                <span className="px-1.5 py-0.5 rounded-md bg-amber-500/20 text-amber-300 font-mono text-[10px] tabular-nums">
                  {counts.pending}
                </span>
              )}
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto obsidian-scroll p-4 space-y-3">
          {activeTab === 'IMPORT' ? (
            <>
              {!hasTimelineLoaded && (
                <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-400/30 text-xs text-amber-200 leading-relaxed">
                  Import or resume a Google Timeline first so ChronoMap can match
                  and sensor-fuse your photos to your recorded routes.
                </div>
              )}

              {/* Live Streaming Progress Card */}
              {isImporting && importProgress && (
                <div className="p-3.5 rounded-xl instrument-inset border border-white/10 space-y-2.5">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span
                      className="flex items-center gap-2 font-medium truncate"
                      style={{ color: accent.text }}
                    >
                      <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                      <span className="truncate">{importProgress.stage}</span>
                    </span>
                    <span className="font-mono font-semibold tabular-nums text-white shrink-0">
                      {importProgress.percent}%
                    </span>
                  </div>

                  <div className="h-1.5 w-full rounded-full bg-white/[0.08] overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-150"
                      style={{
                        width: `${Math.max(4, importProgress.percent)}%`,
                        backgroundColor: accent.primary,
                      }}
                    />
                  </div>

                  <div className="grid grid-cols-3 gap-1.5 text-[10px] font-mono tabular-nums text-slate-400">
                    <div className="px-2 py-1 rounded bg-white/[0.03]">
                      Matched: <span className="text-slate-100">{importProgress.matchedCount}</span>
                    </div>
                    <div className="px-2 py-1 rounded bg-white/[0.03]">
                      Baked:{' '}
                      <span className="text-slate-100">
                        {importProgress.processedCount}/{importProgress.totalMatched}
                      </span>
                    </div>
                    <div className="px-2 py-1 rounded bg-white/[0.03]">
                      Skipped:{' '}
                      <span className="text-slate-100">
                        {importProgress.screenshotSkippedCount}
                      </span>
                    </div>
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={onCancelImport}
                      className="px-3 py-1 rounded-lg bg-rose-500/15 border border-rose-400/35 text-[11px] font-medium text-rose-200 hover:bg-rose-500/25"
                    >
                      Cancel Import
                    </button>
                  </div>
                </div>
              )}

              {/* Option 1: Google Takeout .zip (Zero-RAM Streaming) */}
              <button
                type="button"
                disabled={!hasTimelineLoaded || isImporting}
                onClick={() => zipInputRef.current?.click()}
                className="w-full text-left p-4 rounded-xl instrument-inset hover:bg-white/[0.06] border border-white/[0.09] active:scale-[0.985] transition-all disabled:opacity-45"
              >
                <div className="flex items-start gap-3">
                  <div
                    className="w-10 h-10 rounded-xl border flex items-center justify-center shrink-0"
                    style={{
                      backgroundColor: accent.softBg,
                      borderColor: accent.border,
                    }}
                  >
                    <Archive className="w-5 h-5" style={{ color: accent.primary }} />
                  </div>
                  <div className="min-w-0 space-y-1">
                    <div className="text-xs sm:text-sm font-semibold text-white">
                      Import Google Takeout <code style={{ color: accent.primary }}>.zip</code>
                    </div>
                    <p className="text-[11px] text-slate-400 leading-relaxed">
                      Zero-RAM streaming ZIP64 reader scans sidecar JSON metadata first
                      and selectively decompresses only matched trip photos into 480px
                      thumbnails.
                    </p>
                    <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-400/25 text-[10px] font-medium text-emerald-300">
                      <ShieldCheck className="w-3 h-3" />
                      <span>Multi-GB Safe · 100% On-Device</span>
                    </div>
                  </div>
                </div>
              </button>

              {/* Option 2: Multi-Select Photos / Unzipped Folder */}
              <button
                type="button"
                disabled={!hasTimelineLoaded || isImporting}
                onClick={() => photoInputRef.current?.click()}
                className="w-full text-left p-4 rounded-xl instrument-inset hover:bg-white/[0.06] border border-white/[0.09] active:scale-[0.985] transition-all disabled:opacity-45"
              >
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-amber-500/12 border border-amber-400/30 flex items-center justify-center shrink-0">
                    <FolderOpen className="w-5 h-5 text-amber-400" />
                  </div>
                  <div className="min-w-0 space-y-1">
                    <div className="text-xs sm:text-sm font-semibold text-white">
                      Select Photos from Device / Folder
                    </div>
                    <p className="text-[11px] text-slate-400 leading-relaxed">
                      Reads native EXIF GPS &amp; camera dates with filename timestamp
                      fallback. Indoor / Metro shots without GPS auto-fuse onto your
                      route spline.
                    </p>
                  </div>
                </div>
              </button>

              {/* Screenshot Exclusion Toggle */}
              <div className="p-3 rounded-xl instrument-inset flex items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-medium text-slate-200">
                    Include Screenshots &amp; Memes
                  </div>
                  <div className="text-[11px] text-slate-400">
                    Off by default — excludes screen captures &amp; forwarded images
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={includeScreenshots}
                  onClick={() => setIncludeScreenshots((v) => !v)}
                  className="relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors border"
                  style={{
                    backgroundColor: includeScreenshots
                      ? accent.primary
                      : 'rgba(30, 41, 59, 0.8)',
                    borderColor: includeScreenshots
                      ? accent.border
                      : 'rgba(255,255,255,0.12)',
                  }}
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                      includeScreenshots ? 'translate-x-5' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>

              {/* Last Import Summary */}
              {lastSummary && !isImporting && (
                <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-400/30 flex items-center justify-between gap-3">
                  <div className="text-xs text-emerald-100 space-y-0.5">
                    <div className="font-semibold flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
                      <span>
                        Fused {lastSummary.importedCount} photos into{' '}
                        {lastSummary.stackCount} burst{' '}
                        {lastSummary.stackCount === 1 ? 'moment' : 'moments'}
                      </span>
                    </div>
                    <div className="text-[11px] text-emerald-200/80 font-mono tabular-nums">
                      {lastSummary.confirmedCount} confirmed · {lastSummary.pendingCount} pending ·{' '}
                      {lastSummary.screenshotSkippedCount} screenshots filtered
                    </div>
                  </div>
                  {lastSummary.importedCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setActiveTab('TRIAGE')}
                      className="px-2.5 py-1.5 rounded-lg text-[11px] font-semibold shrink-0"
                      style={{
                        backgroundColor: accent.buttonBg,
                        color: accent.buttonText,
                      }}
                    >
                      Triage
                    </button>
                  )}
                </div>
              )}
            </>
          ) : (
            <>
              {/* Triage Filter Strip */}
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
                  {(
                    [
                      { id: 'PENDING', label: 'Pending', count: counts.pending },
                      { id: 'CONFIRMED', label: 'Confirmed', count: counts.confirmed },
                      { id: 'THIS_DAY', label: 'Active Day', count: counts.thisDay },
                      { id: 'DISCARDED', label: 'Discarded', count: counts.discarded },
                    ] as { id: TriageFilter; label: string; count: number }[]
                  ).map((f) => {
                    const active = triageFilter === f.id;
                    return (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setTriageFilter(f.id)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium border whitespace-nowrap transition-all"
                        style={{
                          backgroundColor: active
                            ? accent.softBg
                            : 'rgba(255,255,255,0.03)',
                          borderColor: active
                            ? accent.border
                            : 'rgba(255,255,255,0.07)',
                          color: active ? accent.text : '#94a3b8',
                        }}
                      >
                        <span>{f.label}</span>
                        <span className="font-mono text-[10px] opacity-80 tabular-nums">
                          {f.count}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {highConfPendingIds.length > 0 && triageFilter === 'PENDING' && (
                  <button
                    type="button"
                    onClick={() => onUpdateStatus(highConfPendingIds, 'confirmed')}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-400/35 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/25 active:scale-[0.97]"
                  >
                    <CheckCheck className="w-3.5 h-3.5" />
                    <span>Confirm ≥75% ({highConfPendingIds.length})</span>
                  </button>
                )}
              </div>

              {/* Burst-Moment Stack Cards */}
              {stacks.length === 0 ? (
                <div className="py-10 text-center space-y-2">
                  <ImageIcon className="w-7 h-7 text-slate-600 mx-auto" />
                  <p className="text-xs font-medium text-slate-300">
                    {allPins.length === 0
                      ? 'No photo memories imported yet'
                      : `No photos in "${triageFilter.toLowerCase().replace('_', ' ')}"`}
                  </p>
                  {allPins.length === 0 && (
                    <button
                      type="button"
                      onClick={() => setActiveTab('IMPORT')}
                      className="px-3 py-1.5 rounded-lg text-xs font-semibold"
                      style={{
                        backgroundColor: accent.buttonBg,
                        color: accent.buttonText,
                      }}
                    >
                      Co-Import Photos
                    </button>
                  )}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {stacks.map((stack) => {
                    const cover = stack.cover;
                    const badge = getSourceBadge(cover);
                    const isDayCover = dayCoverPhotoIds[stack.dayId] === cover.id;
                    const isExpanded = expandedStackId === stack.stackId;
                    const stackPinIds = stack.photos.map((p) => p.id);

                    return (
                      <div
                        key={stack.stackId}
                        className="rounded-xl instrument-inset border border-white/[0.08] overflow-hidden"
                      >
                        <div className="p-2.5 flex items-start gap-3">
                          {/* Cover Thumb with Burst Count Pip */}
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedStackId(isExpanded ? null : stack.stackId)
                            }
                            className="relative w-20 h-20 rounded-lg overflow-hidden border border-white/15 shrink-0 bg-slate-900"
                            title={
                              stack.photos.length > 1
                                ? 'Tap to expand burst stack'
                                : cover.title
                            }
                          >
                            <ThumbnailImage
                              blob={cover.thumbnailBlob}
                              alt={cover.title}
                              className="w-full h-full object-cover"
                            />
                            {stack.photos.length > 1 && (
                              <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded bg-black/80 border border-white/20 text-[9px] font-mono font-semibold text-white">
                                +{stack.photos.length - 1}
                              </span>
                            )}
                            {isDayCover && (
                              <span className="absolute top-1 left-1 p-0.5 rounded bg-amber-400 text-slate-950">
                                <Star className="w-2.5 h-2.5 fill-current" />
                              </span>
                            )}
                          </button>

                          {/* Metadata & Triage Actions */}
                          <div className="flex-1 min-w-0 space-y-1.5">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="text-xs font-semibold text-white truncate">
                                  {cover.title}
                                </div>
                                <div className="flex items-center gap-1.5 text-[10px] font-mono text-slate-400 tabular-nums">
                                  <span>{formatDateKeyLabel(stack.dayId)}</span>
                                  <span>·</span>
                                  <Clock className="w-2.5 h-2.5 inline" />
                                  <span>{formatClock(cover.timestampMs)}</span>
                                </div>
                              </div>
                            </div>

                            <div className="flex items-center gap-1.5 flex-wrap text-[10px]">
                              <span
                                className="px-1.5 py-0.5 rounded border font-mono"
                                style={{
                                  color: badge.color,
                                  borderColor: `${badge.color}44`,
                                  backgroundColor: `${badge.color}16`,
                                }}
                              >
                                {badge.label}
                              </span>
                              {cover.sourceType !== 'timeline-inferred' && (
                                <span className="inline-flex items-center gap-0.5 text-slate-400 font-mono">
                                  <MapPin className="w-2.5 h-2.5" />
                                  {cover.distanceToRouteMeters}m
                                </span>
                              )}
                              {cover.cameraModel && (
                                <span className="inline-flex items-center gap-0.5 text-slate-500 truncate max-w-[120px]">
                                  <Camera className="w-2.5 h-2.5 shrink-0" />
                                  <span className="truncate">{cover.cameraModel}</span>
                                </span>
                              )}
                            </div>

                            {/* Action Buttons: Confirm / Discard / Set Day Cover / Jump */}
                            <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                              {cover.status !== 'confirmed' && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onUpdateStatus(stackPinIds, 'confirmed')
                                  }
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-500/18 border border-emerald-400/40 text-[10px] font-semibold text-emerald-200 hover:bg-emerald-500/28 active:scale-[0.96]"
                                >
                                  <Check className="w-3 h-3" />
                                  <span>
                                    Confirm
                                    {stack.photos.length > 1
                                      ? ` (${stack.photos.length})`
                                      : ''}
                                  </span>
                                </button>
                              )}

                              {cover.status !== 'discarded' && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onUpdateStatus(stackPinIds, 'discarded')
                                  }
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-rose-500/12 border border-rose-400/30 text-[10px] font-semibold text-rose-200 hover:bg-rose-500/22 active:scale-[0.96]"
                                >
                                  <Trash2 className="w-3 h-3" />
                                  <span>Discard</span>
                                </button>
                              )}

                              {cover.status !== 'discarded' && (
                                <button
                                  type="button"
                                  onClick={() => onSetDayCover(stack.dayId, cover.id)}
                                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[10px] font-medium active:scale-[0.96] transition-all ${
                                    isDayCover
                                      ? 'bg-amber-400/20 border-amber-400/50 text-amber-200'
                                      : 'instrument-inset text-slate-300 hover:text-amber-200'
                                  }`}
                                  title="Set as Day Cover photo"
                                >
                                  <Star
                                    className={`w-3 h-3 ${isDayCover ? 'fill-current' : ''}`}
                                  />
                                  <span>{isDayCover ? 'Day Cover' : 'Set Cover'}</span>
                                </button>
                              )}

                              {cover.status === 'confirmed' && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    onJumpToPhoto(cover);
                                    onClose();
                                  }}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg instrument-inset hover:bg-white/[0.08] text-[10px] font-medium text-slate-200 active:scale-[0.96]"
                                >
                                  <Navigation className="w-3 h-3" style={{ color: accent.primary }} />
                                  <span>Focus</span>
                                </button>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Expandable Burst Filmstrip for Individual Photo Control */}
                        {isExpanded && stack.photos.length > 1 && (
                          <div className="px-2.5 pb-2.5 pt-1.5 border-t border-white/[0.06] flex items-center gap-2 overflow-x-auto obsidian-scroll">
                            {stack.photos.map((member) => {
                              const memberIsCover =
                                dayCoverPhotoIds[member.dayId] === member.id;
                              return (
                                <div
                                  key={member.id}
                                  className="shrink-0 w-24 rounded-lg bg-black/40 border border-white/[0.08] p-1.5 space-y-1"
                                >
                                  <div className="relative w-full h-14 rounded overflow-hidden">
                                    <ThumbnailImage
                                      blob={member.thumbnailBlob}
                                      alt={member.title}
                                      className="w-full h-full object-cover"
                                    />
                                    <span className="absolute bottom-0.5 right-0.5 px-1 rounded bg-black/75 text-[8px] font-mono text-slate-200">
                                      {formatClock(member.timestampMs).slice(0, 5)}
                                    </span>
                                  </div>
                                  <div className="flex items-center justify-between gap-1">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        onSetDayCover(member.dayId, member.id)
                                      }
                                      className={`p-1 rounded ${
                                        memberIsCover
                                          ? 'text-amber-300 bg-amber-400/15'
                                          : 'text-slate-400 hover:text-amber-200'
                                      }`}
                                      title="Set as Day Cover"
                                    >
                                      <Star
                                        className={`w-3 h-3 ${
                                          memberIsCover ? 'fill-current' : ''
                                        }`}
                                      />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        onUpdateStatus(
                                          [member.id],
                                          member.status === 'confirmed'
                                            ? 'discarded'
                                            : 'confirmed'
                                        )
                                      }
                                      className="text-[9px] font-medium px-1.5 py-0.5 rounded bg-white/[0.06] text-slate-200 hover:bg-white/[0.12]"
                                    >
                                      {member.status === 'confirmed'
                                        ? 'Discard'
                                        : 'Confirm'}
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-2.5 border-t border-white/[0.08] flex items-center justify-between text-[10px] text-slate-500 shrink-0">
          <span>Stored in chronomap_photos_v1 · Update-safe</span>
          <span className="font-mono text-slate-400">ChronoMap {APP_VERSION}</span>
        </div>
      </div>
    </div>
  );
}
