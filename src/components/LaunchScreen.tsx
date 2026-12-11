import { useState } from 'react';
import {
  ArrowRight,
  Crown,
  Database,
  Loader2,
  Sparkles,
  X,
  Zap,
} from 'lucide-react';
import type {
  AccentThemeId,
  CachedTimelineSummary,
  ChronoBakeCompileSummary,
  ChronoBakeProgress,
  UnitSystem,
} from '../types/timeline';
import type { EntitlementState, ProFeatureId } from '../utils/entitlements';
import { formatDistance } from '../utils/format';
import { ACCENT_THEMES, APP_VERSION } from '../utils/settings';
import type { StoredTimelineFormat } from '../utils/storage';
import { OptimizerStudioCard } from './OptimizerStudioCard';

interface LaunchScreenProps {
  accentTheme: AccentThemeId;
  units: UnitSystem;
  entitlement?: EntitlementState;
  hasSavedTimeline: boolean;
  savedFormat: StoredTimelineFormat | null;
  savedFileName: string | null;
  savedSummary: CachedTimelineSummary | null;
  savedFileSizeBytes: number | null;
  hasActiveSession: boolean;
  isParsing: boolean;
  isRestoringCache: boolean;
  parseProgress: number;
  parseStage: string;
  isCompiling: boolean;
  compileProgress: ChronoBakeProgress | null;
  compileSummary: ChronoBakeCompileSummary | null;
  isExportingArchive: boolean;
  onResumeSaved: () => void;
  onOptimizeRawFile: (file: File) => void;
  onLoadChronoMapFile: (file: File) => void;
  onUpgradeCachedTimeline: () => void;
  onCancelCompile: () => void;
  onSaveChronoMapFile: () => void;
  onOpenCompiledVisualizer: () => void;
  onResetStudio: () => void;
  onLaunchPragueDemo: () => void;
  onCancelParse: () => void;
  onReturnToMap?: () => void;
  onOpenPaywall?: (feature?: ProFeatureId | null) => void;
}

/**
 * Custom ChronoMap Emblem SVG matching the adaptive Android launcher icon.
 */
function ChronoMapEmblem() {
  return (
    <svg
      viewBox="0 0 64 64"
      className="w-16 h-16 shrink-0 drop-shadow-[0_12px_30px_rgba(34,211,238,0.24)]"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="cm-bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#121826" />
          <stop offset="100%" stopColor="#070a11" />
        </linearGradient>
        <linearGradient id="cm-arc" x1="0" y1="100%" x2="100%" y2="0%">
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
      <circle
        cx="14"
        cy="45"
        r="2.7"
        fill="#fbbf24"
        stroke="#070a11"
        strokeWidth="1.2"
      />
      <circle cx="48" cy="23" r="6.5" fill="rgba(34,211,238,0.22)" />
      <circle
        cx="48"
        cy="23"
        r="3.4"
        fill="#22d3ee"
        stroke="#ffffff"
        strokeWidth="1.4"
      />
    </svg>
  );
}

export function LaunchScreen({
  accentTheme,
  units,
  entitlement,
  hasSavedTimeline,
  savedFormat,
  savedFileName,
  savedSummary,
  savedFileSizeBytes,
  hasActiveSession,
  isParsing,
  isRestoringCache,
  parseProgress,
  parseStage,
  isCompiling,
  compileProgress,
  compileSummary,
  isExportingArchive,
  onResumeSaved,
  onOptimizeRawFile,
  onLoadChronoMapFile,
  onUpgradeCachedTimeline,
  onCancelCompile,
  onSaveChronoMapFile,
  onOpenCompiledVisualizer,
  onResetStudio,
  onLaunchPragueDemo,
  onCancelParse,
  onReturnToMap,
  onOpenPaywall,
}: LaunchScreenProps) {
  const [isDragging, setIsDragging] = useState(false);

  const accent = ACCENT_THEMES[accentTheme];
  const busy = isParsing || isRestoringCache;
  const anyBusy = busy || isCompiling;
  const isSavedOptimized = savedFormat === 'chronomap';
  const hasLegacyCachedJson = hasSavedTimeline && savedFormat !== 'chronomap';

  const savedLine = savedSummary
    ? `${savedSummary.totalDays.toLocaleString()} ${
        savedSummary.totalDays === 1 ? 'day' : 'days'
      } • ${formatDistance(savedSummary.totalDistanceM, units)}`
    : 'Resume your saved timeline';

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    if (anyBusy) return;
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    if (file.name.toLowerCase().endsWith('.chronomap')) {
      onLoadChronoMapFile(file);
    } else {
      onOptimizeRawFile(file);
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

      {/* Subtle Ambient Cartographic Background */}
      <div
        className="fixed inset-0 overflow-hidden pointer-events-none"
        aria-hidden="true"
      >
        <div
          className="absolute -inset-10 launch-grid-bg opacity-70"
          style={{
            maskImage:
              'radial-gradient(ellipse 78% 70% at 50% 40%, black 18%, transparent 100%)',
            WebkitMaskImage:
              'radial-gradient(ellipse 78% 70% at 50% 40%, black 18%, transparent 100%)',
          }}
        />

        <div
          className="absolute -top-28 left-1/2 -translate-x-1/2 w-[540px] h-[320px] rounded-full blur-3xl opacity-25"
          style={{
            background:
              'radial-gradient(circle, rgba(34,211,238,0.45) 0%, rgba(245,158,11,0.18) 54%, transparent 78%)',
          }}
        />

        <svg
          viewBox="0 0 1200 800"
          preserveAspectRatio="xMidYMid slice"
          className="absolute inset-0 w-full h-full opacity-60"
        >
          <defs>
            <linearGradient
              id="launch-cyan-grad"
              x1="0%"
              y1="0%"
              x2="100%"
              y2="0%"
            >
              <stop offset="0%" stopColor="#22d3ee" stopOpacity="0" />
              <stop offset="50%" stopColor="#22d3ee" stopOpacity="0.88" />
              <stop offset="100%" stopColor="#38bdf8" stopOpacity="0" />
            </linearGradient>
            <linearGradient
              id="launch-amber-grad"
              x1="0%"
              y1="100%"
              x2="100%"
              y2="0%"
            >
              <stop offset="0%" stopColor="#f59e0b" stopOpacity="0" />
              <stop offset="50%" stopColor="#fbbf24" stopOpacity="0.82" />
              <stop offset="100%" stopColor="#fb923c" stopOpacity="0" />
            </linearGradient>
          </defs>

          <path
            d="M -60 640 C 210 470, 420 210, 720 270 C 930 310, 1080 180, 1270 110"
            fill="none"
            stroke="url(#launch-cyan-grad)"
            strokeWidth="2.4"
            strokeLinecap="round"
            className="launch-arc-cyan"
          />
          <path
            d="M -40 220 C 260 280, 460 570, 810 490 C 990 450, 1110 580, 1260 660"
            fill="none"
            stroke="url(#launch-amber-grad)"
            strokeWidth="2.2"
            strokeLinecap="round"
            className="launch-arc-amber"
          />
        </svg>
      </div>

      {/* Spacious Centered Editorial Content */}
      <div className="relative z-10 min-h-full flex flex-col items-center justify-center p-6 safe-top-hud safe-bottom-dock">
        <div className="w-full max-w-md flex flex-col gap-6">
          {/* Return to Active Map Pill */}
          {hasActiveSession && onReturnToMap && !busy && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={onReturnToMap}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-full instrument-surface text-[14px] font-medium text-slate-200 hover:text-white hover:bg-white/[0.08] active:scale-[0.98] transition-all"
              >
                <span>Return to Map</span>
                <ArrowRight
                  className="w-4 h-4"
                  style={{ color: accent.primary }}
                />
              </button>
            </div>
          )}

          {/* Clean Editorial Header */}
          <header className="flex flex-col items-center text-center gap-3.5">
            <ChronoMapEmblem />

            <div className="flex flex-col items-center gap-2">
              <div className="inline-flex items-center gap-2.5">
                <h1 className="text-[30px] leading-tight font-bold tracking-tight text-white">
                  ChronoMap
                </h1>
                <span
                  className="px-2.5 py-0.5 rounded-full text-[13px] font-mono font-semibold tabular-nums border"
                  style={{
                    backgroundColor: accent.softBg,
                    borderColor: accent.border,
                    color: accent.text,
                  }}
                >
                  {APP_VERSION}
                </span>
              </div>
              <p className="text-[15px] text-slate-300 leading-relaxed">
                Your Google Timeline, reimagined in 3D.
              </p>
            </div>
          </header>

          {/* Active Parsing / Restore Progress Banner */}
          {busy && (
            <div className="rounded-2xl instrument-surface-strong p-5 space-y-3 border border-white/10">
              <div className="flex items-center justify-between gap-3 text-[14px]">
                <span
                  className="flex items-center gap-2.5 font-medium truncate"
                  style={{ color: accent.text }}
                >
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                  <span className="truncate">
                    {isRestoringCache
                      ? 'Loading saved timeline...'
                      : parseStage || 'Importing timeline...'}
                  </span>
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="font-mono text-[14px] tabular-nums text-slate-200">
                    {Math.round(
                      isRestoringCache
                        ? Math.max(25, parseProgress)
                        : parseProgress
                    )}
                    %
                  </span>
                  {!isRestoringCache && (
                    <button
                      type="button"
                      onClick={onCancelParse}
                      className="p-1 rounded-lg text-slate-400 hover:text-rose-300 hover:bg-white/[0.06]"
                      aria-label="Cancel import"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>
              <div className="h-1.5 w-full rounded-full bg-white/[0.08] overflow-hidden">
                <div
                  className="h-full rounded-full transition-all duration-150"
                  style={{
                    width: `${Math.max(
                      8,
                      isRestoringCache
                        ? Math.max(35, parseProgress)
                        : parseProgress
                    )}%`,
                    backgroundColor: accent.primary,
                  }}
                />
              </div>
            </div>
          )}

          {/* Spacious First-Menu Architecture: Timeline Optimizer Studio Centerpiece */}
          <div className="flex flex-col gap-3.5">
            {/* Continue Cached Timeline (when not showing fresh compile summary) */}
            {hasSavedTimeline && !isCompiling && !compileSummary && (
              <button
                type="button"
                disabled={anyBusy}
                onClick={onResumeSaved}
                className="w-full text-left group relative rounded-2xl instrument-surface-strong p-4 border transition-all active:scale-[0.985] hover:brightness-110 disabled:opacity-50 overflow-hidden"
                style={{
                  borderColor: isSavedOptimized
                    ? 'rgba(52, 211, 153, 0.45)'
                    : accent.border,
                  boxShadow:
                    '0 10px 28px rgba(0,0,0,0.42), inset 0 1px 0 rgba(255,255,255,0.08)',
                }}
              >
                <div
                  className="absolute inset-0 opacity-15 pointer-events-none"
                  style={{
                    background: isSavedOptimized
                      ? 'linear-gradient(125deg, rgba(16,185,129,0.38) 0%, transparent 60%)'
                      : `linear-gradient(125deg, ${accent.primary}44 0%, transparent 60%)`,
                  }}
                />
                <div className="relative flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div
                      className="w-11 h-11 rounded-xl border flex items-center justify-center shrink-0"
                      style={{
                        backgroundColor: isSavedOptimized
                          ? 'rgba(16, 185, 129, 0.14)'
                          : accent.softBg,
                        borderColor: isSavedOptimized
                          ? 'rgba(52, 211, 153, 0.4)'
                          : accent.border,
                      }}
                    >
                      {isSavedOptimized ? (
                        <Zap className="w-5 h-5 text-emerald-300" />
                      ) : (
                        <Database
                          className="w-5 h-5"
                          style={{ color: accent.primary }}
                        />
                      )}
                    </div>
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className="text-[16px] font-semibold text-white leading-snug">
                          Continue Timeline
                        </span>
                        {isSavedOptimized && (
                          <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-400/35 text-[10px] font-mono font-semibold text-emerald-200 shrink-0">
                            ChronoBake
                          </span>
                        )}
                      </div>
                      <div className="text-[13px] text-slate-300 tabular-nums truncate">
                        {savedLine}
                      </div>
                    </div>
                  </div>
                  <div
                    className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 transition-transform group-hover:translate-x-0.5"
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

            {/* Centerpiece: ChronoBake Timeline Optimizer Studio */}
            <OptimizerStudioCard
              accentTheme={accentTheme}
              isCompiling={isCompiling}
              isBusyExternal={busy}
              isDragging={isDragging}
              compileProgress={compileProgress}
              compileSummary={compileSummary}
              hasLegacyCachedJson={hasLegacyCachedJson}
              legacyCachedFileName={savedFileName}
              legacyCachedSizeBytes={savedFileSizeBytes}
              isExportingArchive={isExportingArchive}
              onOptimizeRawFile={onOptimizeRawFile}
              onLoadChronoMapFile={onLoadChronoMapFile}
              onUpgradeCachedTimeline={onUpgradeCachedTimeline}
              onCancelCompile={onCancelCompile}
              onSaveChronoMapFile={onSaveChronoMapFile}
              onOpenVisualizer={onOpenCompiledVisualizer}
              onResetStudio={onResetStudio}
            />

            {/* Explore Demo */}
            {!isCompiling && !compileSummary && (
              <button
                type="button"
                disabled={anyBusy}
                onClick={onLaunchPragueDemo}
                className="w-full text-left group rounded-2xl instrument-surface p-4 border border-amber-400/22 hover:border-amber-400/45 hover:bg-amber-500/[0.04] transition-all active:scale-[0.985] disabled:opacity-50"
              >
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="w-11 h-11 rounded-xl bg-amber-500/12 border border-amber-400/30 flex items-center justify-center shrink-0">
                      <Sparkles className="w-5 h-5 text-amber-400" />
                    </div>
                    <div className="min-w-0 space-y-0.5">
                      <div className="text-[15px] font-semibold text-white leading-snug">
                        Explore Demo
                      </div>
                      <div className="text-[13px] text-slate-400 truncate">
                        Preview sample 3D Prague journey
                      </div>
                    </div>
                  </div>
                  <ArrowRight className="w-5 h-5 text-amber-400/75 group-hover:text-amber-300 shrink-0 transition-transform group-hover:translate-x-0.5" />
                </div>
              </button>
            )}
          </div>

          {/* Clean Single-Line Privacy Footer + Subtle Trial/Pro Pill */}
          <footer className="pt-2 flex flex-col items-center gap-3 text-center">
            <p className="text-[13px] text-slate-400">
              100% private • Runs offline on your device
            </p>

            {entitlement && (
              <div>
                {entitlement.status === 'trial' ? (
                  <button
                    type="button"
                    onClick={() => onOpenPaywall?.(null)}
                    className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-amber-500/12 border border-amber-400/35 text-[13px] font-medium text-amber-200 hover:bg-amber-500/20 active:scale-[0.98] transition-all tabular-nums"
                  >
                    <Crown className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                    <span>
                      Pro Trial: {entitlement.trialDaysRemaining}{' '}
                      {entitlement.trialDaysRemaining === 1 ? 'day' : 'days'} left
                    </span>
                  </button>
                ) : entitlement.status === 'subscribed' ? (
                  <button
                    type="button"
                    onClick={() => onOpenPaywall?.(null)}
                    className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-emerald-500/12 border border-emerald-400/30 text-[13px] font-medium text-emerald-200 hover:bg-emerald-500/20 active:scale-[0.98] transition-all"
                  >
                    <Crown className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
                    <span>ChronoMap Pro</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => onOpenPaywall?.(null)}
                    className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-white/[0.04] border border-white/[0.12] text-[13px] font-medium text-slate-300 hover:text-white hover:border-amber-400/40 active:scale-[0.98] transition-all"
                  >
                    <Crown className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                    <span>Upgrade to Pro</span>
                  </button>
                )}
              </div>
            )}
          </footer>
        </div>
      </div>
    </section>
  );
}
