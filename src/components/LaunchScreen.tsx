import { useRef, useState } from 'react';
import {
  ArrowRight,
  Database,
  FileArchive,
  Loader2,
  MapPin,
  Sparkles,
  Upload,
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
import { ICON_STROKE_WIDTH } from '../theme/designTokens';
import { formatBytes, formatDistance } from '../utils/format';
import { triggerCrownTick } from '../utils/haptics';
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
 * Minimalist geometric ChronoMap Emblem (pure crisp SVG, zero neon glow).
 */
function ChronoMapEmblem() {
  return (
    <svg
      viewBox="0 0 64 64"
      className="w-16 h-16 shrink-0"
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
        strokeWidth="1.2"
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
        strokeWidth="2.8"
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
        r="3.1"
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
  const rawFileInputRef = useRef<HTMLInputElement>(null);
  const binFileInputRef = useRef<HTMLInputElement>(null);

  const busy = isParsing || isRestoringCache;
  const anyBusy = busy || isCompiling;
  const isSavedOptimized = savedFormat === 'chronomap';
  const hasLegacyCachedJson = hasSavedTimeline && savedFormat !== 'chronomap';
  const showCompilerCard = isCompiling || Boolean(compileSummary);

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
      <input
        ref={rawFileInputRef}
        type="file"
        accept=".json,.zip,application/json,application/zip"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) {
            onOptimizeRawFile(file);
            e.target.value = '';
          }
        }}
        className="hidden"
      />
      <input
        ref={binFileInputRef}
        type="file"
        accept=".chronomap,application/octet-stream"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) {
            onLoadChronoMapFile(file);
            e.target.value = '';
          }
        }}
        className="hidden"
      />

      {/* Subtle Cartographic Grid Background */}
      <div
        className="fixed inset-0 overflow-hidden pointer-events-none"
        aria-hidden="true"
      >
        <div
          className="absolute -inset-10 launch-grid-bg opacity-55"
          style={{
            maskImage:
              'radial-gradient(ellipse 70% 62% at 50% 36%, black 14%, transparent 100%)',
            WebkitMaskImage:
              'radial-gradient(ellipse 70% 62% at 50% 36%, black 14%, transparent 100%)',
          }}
        />
      </div>

      {/* Centered Editorial Content */}
      <div className="relative z-10 min-h-full flex flex-col items-center justify-center p-5 sm:p-6 safe-top-hud safe-bottom-dock">
        <div className="w-full max-w-[400px] flex flex-col gap-7">
          {/* Return to Active Map Button */}
          {hasActiveSession && onReturnToMap && !busy && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={onReturnToMap}
                className="min-h-[44px] inline-flex items-center gap-2 px-3.5 py-2 rounded-[11px] bg-[#171A20] hover:bg-[#20242C] border border-white/[0.10] text-[13px] font-medium text-[#F4F5F7] transition-colors active:scale-[0.98]"
              >
                <span>Return to Map</span>
                <ArrowRight className="w-4 h-4 text-[#8B92A0]" strokeWidth={ICON_STROKE_WIDTH} />
              </button>
            </div>
          )}

          {/* Understated Editorial Brand Header */}
          <header className="flex flex-col items-center text-center gap-3.5">
            <ChronoMapEmblem />

            <div className="flex flex-col items-center gap-1.5">
              <h1 className="text-[30px] leading-tight font-semibold tracking-[-0.02em] text-[#F4F5F7]">
                ChronoMap
              </h1>
              <p className="text-[14.5px] text-[#8B92A0] leading-relaxed">
                Your journeys, sculpted in 3D.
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
                    strokeWidth={ICON_STROKE_WIDTH}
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
                      className="w-8 h-8 rounded-[8px] flex items-center justify-center text-[#9CA3AF] hover:text-[#F4F5F7]"
                      aria-label="Cancel import"
                    >
                      <X className="w-4 h-4" strokeWidth={ICON_STROKE_WIDTH} />
                    </button>
                  )}
                </div>
              </div>
              <div className="h-1.5 w-full rounded-full bg-[#171A20] overflow-hidden">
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

          {/* Active Compilation / Summary Card OR Clean Primary Action Stack */}
          {showCompilerCard ? (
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
          ) : (
            <div className="flex flex-col gap-3">
              {/* Continue Saved Archive (when present) */}
              {hasSavedTimeline && (
                <button
                  type="button"
                  disabled={anyBusy}
                  onClick={() => {
                    triggerCrownTick(0.5);
                    onResumeSaved();
                  }}
                  className="w-full min-h-[64px] text-left group rounded-[14px] bg-[#171A20] hover:bg-[#20242C] px-4 py-3.5 border border-white/[0.10] hover:border-white/[0.16] transition-all duration-100 active:scale-[0.98] disabled:opacity-50"
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-10 h-10 rounded-[10px] bg-[#111317] border border-white/[0.08] flex items-center justify-center shrink-0">
                        {isSavedOptimized ? (
                          <Zap className="w-4 h-4 text-[#38BDF8]" strokeWidth={ICON_STROKE_WIDTH} />
                        ) : (
                          <Database className="w-4 h-4 text-[#9CA3AF]" strokeWidth={ICON_STROKE_WIDTH} />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="text-[14.5px] font-semibold text-[#F4F5F7] leading-snug">
                          Continue Timeline
                        </div>
                        <div className="text-[12px] font-mono text-[#8B92A0] tabular-nums truncate">
                          {savedLine}
                        </div>
                      </div>
                    </div>
                    <ArrowRight
                      className="w-4 h-4 text-[#8B92A0] group-hover:text-[#F4F5F7] shrink-0 transition-colors"
                      strokeWidth={ICON_STROKE_WIDTH}
                    />
                  </div>
                </button>
              )}

              {/* Primary Alabaster CTA: Import Timeline.json */}
              <button
                type="button"
                disabled={anyBusy}
                onClick={() => {
                  triggerCrownTick(0.5);
                  rawFileInputRef.current?.click();
                }}
                className={`w-full min-h-[52px] px-5 py-3.5 rounded-[14px] btn-primary-alabaster text-[14.5px] font-semibold flex items-center justify-center gap-2.5 transition-all duration-100 active:scale-[0.98] disabled:opacity-50 ${
                  isDragging ? 'ring-2 ring-[#38BDF8]' : ''
                }`}
              >
                <Upload className="w-4 h-4" strokeWidth={1.8} />
                <span>Import Timeline.json</span>
              </button>

              {/* Subtle Secondary Options: .chronomap & Prague Sample */}
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={anyBusy}
                  onClick={() => {
                    triggerCrownTick(0.45);
                    binFileInputRef.current?.click();
                  }}
                  className="min-h-[48px] px-3.5 py-2.5 rounded-[12px] bg-[#171A20] hover:bg-[#20242C] border border-white/[0.08] hover:border-white/[0.16] flex items-center justify-center gap-2 text-[12.5px] font-medium text-[#D1D5DB] hover:text-[#F4F5F7] transition-all active:scale-[0.98] disabled:opacity-50"
                >
                  <FileArchive className="w-4 h-4 text-[#8B92A0] shrink-0" strokeWidth={ICON_STROKE_WIDTH} />
                  <span className="truncate">Open .chronomap</span>
                </button>

                <button
                  type="button"
                  disabled={anyBusy}
                  onClick={() => {
                    triggerCrownTick(0.45);
                    onLaunchPragueDemo();
                  }}
                  className="min-h-[48px] px-3.5 py-2.5 rounded-[12px] bg-[#171A20] hover:bg-[#20242C] border border-white/[0.08] hover:border-white/[0.16] flex items-center justify-center gap-2 text-[12.5px] font-medium text-[#D1D5DB] hover:text-[#F4F5F7] transition-all active:scale-[0.98] disabled:opacity-50"
                >
                  <MapPin className="w-4 h-4 text-[#8B92A0] shrink-0" strokeWidth={ICON_STROKE_WIDTH} />
                  <span className="truncate">Explore Demo</span>
                </button>
              </div>

              {/* Optional 1-Tap Upgrade Row for legacy cached JSON */}
              {hasLegacyCachedJson && (
                <button
                  type="button"
                  disabled={anyBusy}
                  onClick={onUpgradeCachedTimeline}
                  className="w-full min-h-[44px] flex items-center justify-between gap-3 px-4 py-2.5 rounded-[12px] bg-[#171A20] hover:bg-[#20242C] border border-white/[0.08] text-left transition-colors disabled:opacity-50"
                >
                  <span className="inline-flex items-center gap-2 min-w-0">
                    <Sparkles className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" strokeWidth={ICON_STROKE_WIDTH} />
                    <span className="text-[12px] font-medium text-[#D1D5DB] truncate">
                      Optimize cached archive
                    </span>
                  </span>
                  {savedFileSizeBytes ? (
                    <span className="text-[11px] font-mono tabular-nums text-[#8B92A0] shrink-0">
                      {formatBytes(savedFileSizeBytes)}
                    </span>
                  ) : null}
                </button>
              )}
            </div>
          )}

          {/* Quiet Privacy Footer */}
          <footer className="pt-1 text-center">
            <p className="text-[11.5px] font-mono tabular-nums text-[#6B7280]">
              ChronoMap {APP_VERSION} · 100% Offline
            </p>
          </footer>
        </div>
      </div>
    </section>
  );
}
