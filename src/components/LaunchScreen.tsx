import { useState } from 'react';
import {
  ArrowRight,
  Database,
  Loader2,
  MapPin,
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
import { formatDistance } from '../utils/format';
import { APP_VERSION } from '../utils/settings';
import type { StoredTimelineFormat } from '../utils/storage';
import { OptimizerStudioCard } from './OptimizerStudioCard';

interface LaunchScreenProps {
  accentTheme: AccentThemeId;
  units: UnitSystem;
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
}

/**
 * Restrained ChronoMap Emblem SVG matching the adaptive Android launcher icon.
 */
function ChronoMapEmblem() {
  return (
    <svg
      viewBox="0 0 64 64"
      className="w-14 h-14 shrink-0"
      aria-hidden="true"
    >
      <rect
        x="2"
        y="2"
        width="60"
        height="60"
        rx="16"
        fill="#111317"
        stroke="rgba(255,255,255,0.12)"
        strokeWidth="1.25"
      />
      <circle
        cx="32"
        cy="34"
        r="21"
        fill="none"
        stroke="rgba(255,255,255,0.06)"
        strokeWidth="1"
      />
      <circle
        cx="32"
        cy="34"
        r="13.5"
        fill="none"
        stroke="rgba(255,255,255,0.08)"
        strokeWidth="1"
        strokeDasharray="3 2.5"
      />
      <path
        d="M 14 45 C 18 24, 34 15, 48 23"
        fill="none"
        stroke="#38BDF8"
        strokeWidth="3"
        strokeLinecap="round"
      />
      <circle
        cx="14"
        cy="45"
        r="2.8"
        fill="#F4F5F7"
        stroke="#111317"
        strokeWidth="1.2"
      />
      <circle
        cx="48"
        cy="23"
        r="3.2"
        fill="#38BDF8"
        stroke="#F4F5F7"
        strokeWidth="1.2"
      />
    </svg>
  );
}

export function LaunchScreen({
  accentTheme,
  units,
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
}: LaunchScreenProps) {
  const [isDragging, setIsDragging] = useState(false);

  const busy = isParsing || isRestoringCache;
  const anyBusy = busy || isCompiling;
  const isSavedOptimized = savedFormat === 'chronomap';
  const hasLegacyCachedJson = hasSavedTimeline && savedFormat !== 'chronomap';

  const savedLine = savedSummary
    ? `${savedSummary.totalDays.toLocaleString()} ${
        savedSummary.totalDays === 1 ? 'day' : 'days'
      } · ${formatDistance(savedSummary.totalDistanceM, units)}`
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
      className="fixed inset-0 z-40 overflow-y-auto obsidian-scroll bg-[#090A0C] text-[#F4F5F7] select-none"
      aria-label="ChronoMap Launch Hub"
    >
      {/* Subtle Cartographic Grid Background */}
      <div
        className="fixed inset-0 overflow-hidden pointer-events-none"
        aria-hidden="true"
      >
        <div
          className="absolute -inset-10 launch-grid-bg opacity-65"
          style={{
            maskImage:
              'radial-gradient(ellipse 74% 66% at 50% 38%, black 16%, transparent 100%)',
            WebkitMaskImage:
              'radial-gradient(ellipse 74% 66% at 50% 38%, black 16%, transparent 100%)',
          }}
        />
      </div>

      {/* Centered Editorial Content */}
      <div className="relative z-10 min-h-full flex flex-col items-center justify-center p-5 sm:p-6 safe-top-hud safe-bottom-dock">
        <div className="w-full max-w-md flex flex-col gap-6">
          {/* Return to Active Map Button */}
          {hasActiveSession && onReturnToMap && !busy && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={onReturnToMap}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-[10px] bg-[#181B20] hover:bg-[#21252C] border border-white/[0.10] text-[13px] font-medium text-[#F4F5F7] transition-colors"
              >
                <span>Return to Map</span>
                <ArrowRight className="w-4 h-4 text-[#9CA3AF]" strokeWidth={1.5} />
              </button>
            </div>
          )}

          {/* Clean Editorial Header */}
          <header className="flex flex-col items-center text-center gap-3">
            <ChronoMapEmblem />

            <div className="flex flex-col items-center gap-1.5">
              <div className="inline-flex items-baseline gap-2.5">
                <h1 className="text-[28px] leading-tight font-semibold tracking-tight text-[#F4F5F7]">
                  ChronoMap
                </h1>
                <span className="text-[12px] font-mono tabular-nums text-[#6B7280]">
                  {APP_VERSION}
                </span>
              </div>
              <p className="text-[14px] text-[#8B92A0] leading-relaxed">
                Your journeys, mapped.
              </p>
            </div>
          </header>

          {/* Active Parsing / Restore Progress Banner */}
          {busy && (
            <div className="rounded-[14px] bg-[#111317] p-4 space-y-3 border border-white/[0.08]">
              <div className="flex items-center justify-between gap-3 text-[13px]">
                <span className="flex items-center gap-2 font-medium text-[#F4F5F7] truncate">
                  <Loader2
                    className="w-4 h-4 animate-spin text-[#38BDF8] shrink-0"
                    strokeWidth={1.5}
                  />
                  <span className="truncate">
                    {isRestoringCache
                      ? 'Loading saved timeline...'
                      : parseStage || 'Importing timeline...'}
                  </span>
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="font-mono text-[13px] tabular-nums text-[#9CA3AF]">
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
                      className="p-1 rounded-[6px] text-[#9CA3AF] hover:text-[#F4F5F7]"
                      aria-label="Cancel import"
                    >
                      <X className="w-4 h-4" strokeWidth={1.5} />
                    </button>
                  )}
                </div>
              </div>
              <div className="h-1.5 w-full rounded-full bg-[#181B20] overflow-hidden">
                <div
                  className="h-full rounded-full bg-[#38BDF8] transition-all duration-150"
                  style={{
                    width: `${Math.max(
                      8,
                      isRestoringCache
                        ? Math.max(35, parseProgress)
                        : parseProgress
                    )}%`,
                  }}
                />
              </div>
            </div>
          )}

          {/* Main Action Stack */}
          <div className="flex flex-col gap-3">
            {/* Continue Cached Timeline */}
            {hasSavedTimeline && !isCompiling && !compileSummary && (
              <button
                type="button"
                disabled={anyBusy}
                onClick={onResumeSaved}
                className="w-full text-left group rounded-[16px] bg-[#111317] hover:bg-[#181B20] p-4 border border-white/[0.10] transition-all duration-100 active:scale-[0.98] disabled:opacity-50"
              >
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="w-10 h-10 rounded-[10px] bg-[#181B20] border border-white/[0.08] flex items-center justify-center shrink-0">
                      {isSavedOptimized ? (
                        <Zap className="w-4 h-4 text-[#38BDF8]" strokeWidth={1.5} />
                      ) : (
                        <Database className="w-4 h-4 text-[#9CA3AF]" strokeWidth={1.5} />
                      )}
                    </div>
                    <div className="min-w-0 space-y-0.5">
                      <div className="text-[15px] font-semibold text-[#F4F5F7] leading-snug">
                        Continue Timeline
                      </div>
                      <div className="text-[12px] text-[#9CA3AF] tabular-nums truncate">
                        {savedLine}
                      </div>
                    </div>
                  </div>
                  <div className="w-9 h-9 rounded-[10px] btn-primary-alabaster flex items-center justify-center shrink-0">
                    <ArrowRight className="w-4 h-4" strokeWidth={1.5} />
                  </div>
                </div>
              </button>
            )}

            {/* ChronoBake Timeline Optimizer Studio */}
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
                className="w-full text-left group rounded-[16px] bg-[#111317] hover:bg-[#181B20] p-4 border border-white/[0.08] transition-all duration-100 active:scale-[0.98] disabled:opacity-50"
              >
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="w-10 h-10 rounded-[10px] bg-[#181B20] border border-white/[0.07] flex items-center justify-center shrink-0">
                      <MapPin className="w-4 h-4 text-[#8B92A0]" strokeWidth={1.6} />
                    </div>
                    <div className="min-w-0 space-y-0.5">
                      <div className="text-[14px] font-medium text-[#F4F5F7] leading-snug">
                        Explore Demo
                      </div>
                      <div className="text-[12px] text-[#8B92A0] truncate">
                        Sample Prague day in 3D
                      </div>
                    </div>
                  </div>
                  <ArrowRight
                    className="w-4 h-4 text-[#6B7280] group-hover:text-[#F4F5F7] shrink-0 transition-colors"
                    strokeWidth={1.6}
                  />
                </div>
              </button>
            )}
          </div>

          {/* Quiet Privacy Footer */}
          <footer className="pt-2 text-center">
            <p className="text-[12px] text-[#6B7280]">
              Private by design · Runs offline on device
            </p>
          </footer>
        </div>
      </div>
    </section>
  );
}
