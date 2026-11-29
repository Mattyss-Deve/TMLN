import { useRef, useState } from 'react';
import {
  ArrowRight,
  Crown,
  Database,
  Loader2,
  MapPin,
  ShieldCheck,
  Sparkles,
  UploadCloud,
  X,
} from 'lucide-react';
import type {
  AccentThemeId,
  CachedTimelineSummary,
  UnitSystem,
} from '../types/timeline';
import type { EntitlementState, ProFeatureId } from '../utils/entitlements';
import { formatDistance } from '../utils/format';
import { ACCENT_THEMES, APP_VERSION } from '../utils/settings';

interface LaunchScreenProps {
  accentTheme: AccentThemeId;
  units: UnitSystem;
  entitlement?: EntitlementState;
  hasSavedTimeline: boolean;
  savedSummary: CachedTimelineSummary | null;
  savedFileSizeBytes: number | null;
  hasActiveSession: boolean;
  isParsing: boolean;
  isRestoringCache: boolean;
  parseProgress: number;
  parseStage: string;
  onResumeSaved: () => void;
  onImportFile: (file: File) => void;
  onLaunchPragueDemo: () => void;
  onCancelParse: () => void;
  onReturnToMap?: () => void;
  onOpenPaywall?: (feature?: ProFeatureId | null) => void;
}

function formatDateRangeShort(
  earliest: string | null,
  latest: string | null
): string {
  if (!earliest && !latest) return '';
  const fmt = (iso: string) => {
    const parts = iso.split('-');
    if (parts.length !== 3) return iso;
    const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    return d.toLocaleDateString(undefined, {
      month: 'short',
      year: 'numeric',
    });
  };
  if (earliest && latest && earliest !== latest) {
    return `${fmt(earliest)} – ${fmt(latest)}`;
  }
  return fmt(latest || earliest || '');
}

function formatFileSize(bytes: number | null): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Custom ChronoMap Hardware-Instrument Emblem SVG matching the adaptive Android icon:
 * Matte obsidian badge, concentric topographic contour rings, glowing amber/cyan GPS arc,
 * and precision waypoint beacon at the apex.
 */
function ChronoMapEmblem() {
  return (
    <svg
      viewBox="0 0 64 64"
      className="w-14 h-14 sm:w-16 sm:h-16 shrink-0 drop-shadow-[0_10px_28px_rgba(34,211,238,0.22)]"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="cm-bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#121826" />
          <stop offset="100%" stopColor="#070a11" />
        </linearGradient>
        <linearGradient id="cm-arc" x1="0%" y1="100%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#f59e0b" />
          <stop offset="55%" stopColor="#38bdf8" />
          <stop offset="100%" stopColor="#22d3ee" />
        </linearGradient>
        <filter id="cm-glow" x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="2.4" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>
      <rect
        x="2"
        y="2"
        width="60"
        height="60"
        rx="16"
        fill="url(#cm-bg)"
        stroke="rgba(255,255,255,0.14)"
        strokeWidth="1.25"
      />
      {/* Topographic contour rings */}
      <circle
        cx="32"
        cy="34"
        r="22"
        fill="none"
        stroke="rgba(148,163,184,0.12)"
        strokeWidth="0.9"
      />
      <circle
        cx="32"
        cy="34"
        r="15"
        fill="none"
        stroke="rgba(148,163,184,0.15)"
        strokeWidth="0.9"
        strokeDasharray="3 2.5"
      />
      <circle
        cx="32"
        cy="34"
        r="8.5"
        fill="none"
        stroke="rgba(148,163,184,0.16)"
        strokeWidth="0.8"
      />
      {/* Glowing amber-to-cyan trajectory arc */}
      <path
        d="M 14 45 C 18 24, 34 15, 48 23"
        fill="none"
        stroke="url(#cm-arc)"
        strokeWidth="3.6"
        strokeLinecap="round"
        filter="url(#cm-glow)"
      />
      <path
        d="M 14 45 C 18 24, 34 15, 48 23"
        fill="none"
        stroke="#ffffff"
        strokeOpacity="0.65"
        strokeWidth="1.1"
        strokeLinecap="round"
      />
      {/* Start amber dot */}
      <circle cx="14" cy="45" r="2.7" fill="#fbbf24" stroke="#070a11" strokeWidth="1.2" />
      {/* Precision apex waypoint beacon */}
      <circle cx="48" cy="23" r="6.5" fill="rgba(34,211,238,0.22)" />
      <circle cx="48" cy="23" r="3.4" fill="#22d3ee" stroke="#ffffff" strokeWidth="1.4" />
    </svg>
  );
}

export function LaunchScreen({
  accentTheme,
  units,
  entitlement,
  hasSavedTimeline,
  savedSummary,
  savedFileSizeBytes,
  hasActiveSession,
  isParsing,
  isRestoringCache,
  parseProgress,
  parseStage,
  onResumeSaved,
  onImportFile,
  onLaunchPragueDemo,
  onCancelParse,
  onReturnToMap,
  onOpenPaywall,
}: LaunchScreenProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);

  const accent = ACCENT_THEMES[accentTheme];
  const busy = isParsing || isRestoringCache;
  const dateRange = savedSummary
    ? formatDateRangeShort(
        savedSummary.earliestDateKey,
        savedSummary.latestDateKey
      )
    : '';

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      onImportFile(file);
      e.target.value = '';
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    if (busy) return;
    const file = e.dataTransfer.files?.[0];
    if (file) {
      onImportFile(file);
    }
  };

  return (
    <section
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDragging(false);
      }}
      onDrop={handleDrop}
      className="fixed inset-0 z-40 overflow-y-auto obsidian-scroll bg-[#070a11] text-slate-100 select-none"
      aria-label="ChronoMap Launch Hub"
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".json,application/json"
        onChange={handleFileChange}
        className="hidden"
      />

      {/* Animated Dark Cartographic Grid + Glowing Amber/Cyan Trajectory Arcs */}
      <div className="fixed inset-0 overflow-hidden pointer-events-none" aria-hidden="true">
        <div
          className="absolute -inset-10 launch-grid-bg opacity-85"
          style={{
            maskImage:
              'radial-gradient(ellipse 80% 72% at 50% 42%, black 20%, transparent 100%)',
            WebkitMaskImage:
              'radial-gradient(ellipse 80% 72% at 50% 42%, black 20%, transparent 100%)',
          }}
        />

        {/* Ambient radial instrument illumination */}
        <div
          className="absolute -top-28 left-1/2 -translate-x-1/2 w-[560px] h-[340px] rounded-full blur-3xl opacity-25"
          style={{
            background:
              'radial-gradient(circle, rgba(34,211,238,0.45) 0%, rgba(245,158,11,0.18) 52%, transparent 78%)',
          }}
        />

        {/* Animated Vector Trajectory Arcs & Topographic Contours */}
        <svg
          viewBox="0 0 1200 800"
          preserveAspectRatio="xMidYMid slice"
          className="absolute inset-0 w-full h-full opacity-75"
        >
          <defs>
            <linearGradient id="launch-cyan-grad" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#22d3ee" stopOpacity="0" />
              <stop offset="50%" stopColor="#22d3ee" stopOpacity="0.92" />
              <stop offset="100%" stopColor="#38bdf8" stopOpacity="0" />
            </linearGradient>
            <linearGradient id="launch-amber-grad" x1="0%" y1="100%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#f59e0b" stopOpacity="0" />
              <stop offset="50%" stopColor="#fbbf24" stopOpacity="0.88" />
              <stop offset="100%" stopColor="#fb923c" stopOpacity="0" />
            </linearGradient>
          </defs>

          {/* Subtle static topographic contour lines */}
          <ellipse
            cx="600"
            cy="390"
            rx="470"
            ry="230"
            fill="none"
            stroke="rgba(148,163,184,0.07)"
            strokeWidth="1"
          />
          <ellipse
            cx="600"
            cy="390"
            rx="340"
            ry="165"
            fill="none"
            stroke="rgba(148,163,184,0.08)"
            strokeWidth="1"
            strokeDasharray="6 6"
          />
          <ellipse
            cx="600"
            cy="390"
            rx="200"
            ry="96"
            fill="none"
            stroke="rgba(148,163,184,0.07)"
            strokeWidth="1"
          />

          {/* Faint base tracks */}
          <path
            d="M -60 640 C 210 470, 420 210, 720 270 C 930 310, 1080 180, 1270 110"
            fill="none"
            stroke="rgba(34,211,238,0.12)"
            strokeWidth="1.5"
          />
          <path
            d="M -40 220 C 260 280, 460 570, 810 490 C 990 450, 1110 580, 1260 660"
            fill="none"
            stroke="rgba(245,158,11,0.11)"
            strokeWidth="1.5"
          />

          {/* Animated glowing cyan trajectory arc */}
          <path
            d="M -60 640 C 210 470, 420 210, 720 270 C 930 310, 1080 180, 1270 110"
            fill="none"
            stroke="url(#launch-cyan-grad)"
            strokeWidth="2.6"
            strokeLinecap="round"
            className="launch-arc-cyan"
          />

          {/* Animated glowing amber trajectory arc */}
          <path
            d="M -40 220 C 260 280, 460 570, 810 490 C 990 450, 1110 580, 1260 660"
            fill="none"
            stroke="url(#launch-amber-grad)"
            strokeWidth="2.4"
            strokeLinecap="round"
            className="launch-arc-amber"
          />

          {/* Ambient coordinate waypoints */}
          <circle cx="420" cy="300" r="3" fill="#22d3ee" opacity="0.65" />
          <circle cx="720" cy="270" r="3.5" fill="#38bdf8" opacity="0.7" />
          <circle cx="810" cy="490" r="3.2" fill="#fbbf24" opacity="0.65" />
          <circle cx="290" cy="390" r="2.6" fill="#f59e0b" opacity="0.55" />
        </svg>
      </div>

      {/* Main Centered Editorial Content */}
      <div className="relative z-10 min-h-full flex flex-col items-center justify-center px-4 py-8 safe-top-hud safe-bottom-dock">
        <div className="w-full max-w-lg space-y-5">
          {/* Top Return Pill (when user tapped Home from an active session) */}
          {hasActiveSession && onReturnToMap && !busy && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={onReturnToMap}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full instrument-surface text-[11px] font-medium text-slate-200 hover:text-white hover:bg-white/[0.08] active:scale-[0.98] transition-all"
              >
                <span>Return to Active Map</span>
                <ArrowRight className="w-3.5 h-3.5" style={{ color: accent.primary }} />
              </button>
            </div>
          )}

          {/* Editorial Instrument Header */}
          <div className="flex flex-col items-center text-center space-y-3">
            <ChronoMapEmblem />

            <div className="space-y-1.5">
              <div className="inline-flex items-center gap-2">
                <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-white">
                  ChronoMap
                </h1>
                <span
                  className="px-2 py-0.5 rounded-md text-[11px] font-mono font-semibold tabular-nums border"
                  style={{
                    backgroundColor: accent.softBg,
                    borderColor: accent.border,
                    color: accent.text,
                  }}
                >
                  {APP_VERSION}
                </span>
              </div>

              {/* Subtle Trial / Pro Status Pill */}
              {entitlement && (
                <div className="flex justify-center pt-0.5">
                  {entitlement.status === 'trial' ? (
                    <button
                      type="button"
                      onClick={() => onOpenPaywall?.(null)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-500/12 border border-amber-400/35 text-[11px] font-medium text-amber-200 hover:bg-amber-500/20 active:scale-[0.98] transition-all tabular-nums"
                    >
                      <Crown className="w-3 h-3 text-amber-300 shrink-0" />
                      <span>
                        Pro Trial: {entitlement.trialDaysRemaining}{' '}
                        {entitlement.trialDaysRemaining === 1 ? 'day' : 'days'} left
                      </span>
                    </button>
                  ) : entitlement.status === 'subscribed' ? (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/12 border border-emerald-400/30 text-[11px] font-medium text-emerald-200">
                      <Crown className="w-3 h-3 text-emerald-300 shrink-0" />
                      <span>ChronoMap Pro</span>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onOpenPaywall?.(null)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/[0.04] border border-white/[0.12] text-[11px] font-medium text-slate-300 hover:text-white hover:border-amber-400/40 active:scale-[0.98] transition-all"
                    >
                      <Crown className="w-3 h-3 text-amber-300 shrink-0" />
                      <span>Free Tier · Upgrade to Pro</span>
                    </button>
                  )}
                </div>
              )}

              <p className="text-xs sm:text-[13px] text-slate-400 max-w-sm mx-auto leading-relaxed">
                Hardware-grade spatial timeline replay. Explore years of Google Location
                History in 60fps 3D &amp; Swiss 2D cartography.
              </p>
            </div>
          </div>

          {/* Live Worker Parsing / Restore Progress Banner */}
          {busy && (
            <div className="rounded-2xl instrument-surface-strong p-4 space-y-2.5 border border-white/10">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span
                  className="flex items-center gap-2 font-medium truncate"
                  style={{ color: accent.text }}
                >
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                  <span className="truncate">
                    {isRestoringCache
                      ? 'Restoring saved timeline from IndexedDB...'
                      : parseStage || 'Indexing Google Timeline...'}
                  </span>
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="font-mono text-xs tabular-nums text-slate-200">
                    {Math.round(isRestoringCache ? Math.max(25, parseProgress) : parseProgress)}%
                  </span>
                  {!isRestoringCache && (
                    <button
                      type="button"
                      onClick={onCancelParse}
                      className="p-1 rounded-md text-slate-400 hover:text-rose-300 hover:bg-white/[0.06]"
                      aria-label="Cancel parsing"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
              <div className="h-1.5 w-full rounded-full bg-white/[0.08] overflow-hidden">
                <div
                  className="h-full rounded-full transition-all duration-150"
                  style={{
                    width: `${Math.max(8, isRestoringCache ? Math.max(35, parseProgress) : parseProgress)}%`,
                    backgroundColor: accent.primary,
                  }}
                />
              </div>
            </div>
          )}

          {/* Three Tactile Action Cards */}
          <div className="space-y-3">
            {/* Card 1: Resume Saved Timeline (auto-shown when IndexedDB has cached data) */}
            {hasSavedTimeline && (
              <button
                type="button"
                disabled={busy}
                onClick={onResumeSaved}
                className="w-full text-left group relative rounded-2xl instrument-surface-strong p-4 border transition-all active:scale-[0.985] hover:brightness-110 disabled:opacity-50 overflow-hidden"
                style={{
                  borderColor: accent.border,
                  boxShadow: `0 12px 34px rgba(0,0,0,0.45), inset 0 1px 0 rgba(255,255,255,0.08)`,
                }}
              >
                <div
                  className="absolute inset-0 opacity-15 pointer-events-none"
                  style={{
                    background: `linear-gradient(125deg, ${accent.primary}44 0%, transparent 58%)`,
                  }}
                />
                <div className="relative flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0">
                    <div
                      className="w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 mt-0.5"
                      style={{
                        backgroundColor: accent.softBg,
                        borderColor: accent.border,
                      }}
                    >
                      <Database
                        className="w-5 h-5"
                        style={{ color: accent.primary }}
                      />
                    </div>
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-semibold text-white">
                          Resume Saved Timeline
                        </span>
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-400/30 text-[10px] font-medium text-emerald-300">
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                          Cached
                        </span>
                      </div>

                      {savedSummary ? (
                        <div className="flex items-center gap-1.5 flex-wrap text-[11px] font-mono tabular-nums text-slate-300">
                          <span>
                            {savedSummary.totalDays.toLocaleString()}{' '}
                            {savedSummary.totalDays === 1 ? 'day' : 'days'}
                          </span>
                          <span className="text-slate-600">·</span>
                          <span>
                            {formatDistance(savedSummary.totalDistanceM, units)}
                          </span>
                          {dateRange && (
                            <>
                              <span className="text-slate-600">·</span>
                              <span className="text-slate-400 font-sans">
                                {dateRange}
                              </span>
                            </>
                          )}
                        </div>
                      ) : (
                        <div className="text-[11px] text-slate-400 truncate">
                          Stored locally in IndexedDB
                          {savedFileSizeBytes
                            ? ` · ${formatFileSize(savedFileSizeBytes)}`
                            : ''}
                        </div>
                      )}

                      {savedSummary?.fileName && (
                        <div className="text-[10px] text-slate-500 font-mono truncate">
                          {savedSummary.fileName}
                        </div>
                      )}
                    </div>
                  </div>

                  <div
                    className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 self-center transition-transform group-hover:translate-x-0.5"
                    style={{
                      backgroundColor: accent.buttonBg,
                      color: accent.buttonText,
                    }}
                  >
                    <ArrowRight className="w-4 h-4" />
                  </div>
                </div>
              </button>
            )}

            {/* Card 2: Import Google Timeline.json */}
            <button
              type="button"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
              className={`w-full text-left group rounded-2xl instrument-surface-strong p-4 border transition-all active:scale-[0.985] hover:bg-white/[0.04] disabled:opacity-50 ${
                isDragging
                  ? 'border-cyan-400/70 ring-1 ring-cyan-400/40'
                  : 'border-white/[0.1] hover:border-white/[0.2]'
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-xl instrument-inset flex items-center justify-center shrink-0 mt-0.5">
                    <UploadCloud
                      className="w-5 h-5"
                      style={{ color: accent.primary }}
                    />
                  </div>
                  <div className="min-w-0 space-y-1.5">
                    <div className="text-sm font-semibold text-white">
                      Import Google{' '}
                      <code
                        className="font-mono text-[13px]"
                        style={{ color: accent.primary }}
                      >
                        Timeline.json
                      </code>
                    </div>
                    <p className="text-[11px] text-slate-400 leading-relaxed">
                      Tap or drop On-Device <code className="text-slate-300">Timeline.json</code>,{' '}
                      Semantic History, or <code className="text-slate-300">Records.json</code>.
                    </p>
                    <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-400/25 text-[10px] font-medium text-emerald-300">
                      <ShieldCheck className="w-3 h-3 shrink-0" />
                      <span>100% On-Device • Offline Private</span>
                    </div>
                  </div>
                </div>

                <ArrowRight className="w-4 h-4 text-slate-500 group-hover:text-slate-200 shrink-0 self-center transition-transform group-hover:translate-x-0.5" />
              </div>
            </button>

            {/* Card 3: Interactive Prague / Demo Preview */}
            <button
              type="button"
              disabled={busy}
              onClick={onLaunchPragueDemo}
              className="w-full text-left group rounded-2xl instrument-surface p-4 border border-amber-400/20 hover:border-amber-400/40 hover:bg-amber-500/[0.04] transition-all active:scale-[0.985] disabled:opacity-50"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-xl bg-amber-500/12 border border-amber-400/30 flex items-center justify-center shrink-0 mt-0.5">
                    <Sparkles className="w-5 h-5 text-amber-400" />
                  </div>
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-semibold text-white">
                        Interactive Prague Preview
                      </span>
                      <span className="px-1.5 py-0.5 rounded-md bg-amber-500/15 border border-amber-400/25 text-[10px] font-mono text-amber-200">
                        3-Day Demo
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-400 leading-relaxed flex items-center gap-1 flex-wrap">
                      <MapPin className="w-3 h-3 text-amber-400/80 shrink-0" />
                      <span>
                        Prague Castle → Charles Bridge → Tram 22 → Náplavka → Vyšehrad
                        (Golden Hour to City Lights)
                      </span>
                    </p>
                  </div>
                </div>

                <ArrowRight className="w-4 h-4 text-amber-400/70 group-hover:text-amber-300 shrink-0 self-center transition-transform group-hover:translate-x-0.5" />
              </div>
            </button>
          </div>

          {/* Subtle Hardware Spec Footer */}
          <div className="pt-1 flex items-center justify-center gap-3 text-[10px] font-mono text-slate-500">
            <span>ZERO CLOUD UPLOAD</span>
            <span>·</span>
            <span>60FPS WEBGL</span>
            <span>·</span>
            <span>UPDATE-SAFE STORAGE</span>
          </div>
        </div>
      </div>
    </section>
  );
}
