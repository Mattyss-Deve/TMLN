import { useRef } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Cpu,
  Download,
  FileArchive,
  Loader2,
  Sparkles,
  UploadCloud,
  X,
  Zap,
} from 'lucide-react';
import type {
  AccentThemeId,
  ChronoBakeCompileSummary,
  ChronoBakeProgress,
  ChronoBakeStageNumber,
} from '../types/timeline';
import { formatBytes } from '../utils/format';
import { ACCENT_THEMES } from '../utils/settings';

const COMPILER_STAGES: Array<{
  num: ChronoBakeStageNumber;
  shortLabel: string;
  fullLabel: string;
}> = [
  { num: 1, shortLabel: 'Ingest', fullLabel: '1/6 Ingesting' },
  { num: 2, shortLabel: 'Kalman', fullLabel: '2/6 Kalman Denoising' },
  { num: 3, shortLabel: 'Transit', fullLabel: '3/6 Transit Reconstruction' },
  { num: 4, shortLabel: 'Physics', fullLabel: '4/6 Arc-Length & Physics Baking' },
  { num: 5, shortLabel: 'Index', fullLabel: '5/6 Place & Ghost Indexing' },
  { num: 6, shortLabel: 'Pack', fullLabel: '6/6 Binary Packing' },
];

export interface OptimizerStudioCardProps {
  accentTheme: AccentThemeId;
  isCompiling: boolean;
  isBusyExternal: boolean;
  isDragging?: boolean;
  compileProgress: ChronoBakeProgress | null;
  compileSummary: ChronoBakeCompileSummary | null;
  hasLegacyCachedJson: boolean;
  legacyCachedFileName?: string | null;
  legacyCachedSizeBytes?: number | null;
  isExportingArchive?: boolean;
  onOptimizeRawFile: (file: File) => void;
  onLoadChronoMapFile: (file: File) => void;
  onUpgradeCachedTimeline: () => void;
  onCancelCompile: () => void;
  onSaveChronoMapFile: () => void;
  onOpenVisualizer: () => void;
  onResetStudio?: () => void;
}

export function OptimizerStudioCard({
  accentTheme,
  isCompiling,
  isBusyExternal,
  isDragging = false,
  compileProgress,
  compileSummary,
  hasLegacyCachedJson,
  legacyCachedFileName,
  legacyCachedSizeBytes,
  isExportingArchive = false,
  onOptimizeRawFile,
  onLoadChronoMapFile,
  onUpgradeCachedTimeline,
  onCancelCompile,
  onSaveChronoMapFile,
  onOpenVisualizer,
  onResetStudio,
}: OptimizerStudioCardProps) {
  const rawInputRef = useRef<HTMLInputElement>(null);
  const binInputRef = useRef<HTMLInputElement>(null);

  const accent = ACCENT_THEMES[accentTheme];
  const disabled = isCompiling || isBusyExternal;

  const handleRawFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      onOptimizeRawFile(file);
      e.target.value = '';
    }
  };

  const handleBinFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      onLoadChronoMapFile(file);
      e.target.value = '';
    }
  };

  // 1. Active Compilation Telemetry Deck
  if (isCompiling && compileProgress) {
    const scaleX = Math.max(0.03, Math.min(1, compileProgress.percent / 100));
    return (
      <div
        className="rounded-2xl instrument-surface-strong p-5 border space-y-4 overflow-hidden"
        style={{
          borderColor: accent.border,
          boxShadow:
            '0 14px 36px rgba(0,0,0,0.48), inset 0 1px 0 rgba(255,255,255,0.08)',
        }}
        aria-live="polite"
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className="w-9 h-9 rounded-xl border flex items-center justify-center shrink-0"
              style={{
                backgroundColor: accent.softBg,
                borderColor: accent.border,
              }}
            >
              <Cpu className="w-4 h-4 animate-pulse" style={{ color: accent.primary }} />
            </div>
            <div className="min-w-0">
              <div className="text-[13px] font-mono font-semibold uppercase tracking-wider text-cyan-200 truncate">
                {compileProgress.stageLabel}
              </div>
              <div className="text-[12px] text-slate-400 truncate">
                {compileProgress.detail}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className="font-mono text-[15px] font-semibold tabular-nums text-white">
              {compileProgress.percent}%
            </span>
            <button
              type="button"
              onClick={onCancelCompile}
              className="p-1.5 rounded-lg text-slate-400 hover:text-rose-300 hover:bg-white/[0.06] active:scale-[0.95] transition-all"
              aria-label="Cancel ChronoBake compilation"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* GPU-composited scaleX progress bar (zero layout thrash) */}
        <div className="h-2 w-full rounded-full bg-white/[0.07] overflow-hidden">
          <div
            className="h-full w-full rounded-full origin-left transition-transform duration-150 ease-out will-change-transform"
            style={{
              transform: `scaleX(${scaleX})`,
              background: `linear-gradient(90deg, ${accent.primary} 0%, #38bdf8 55%, #fbbf24 100%)`,
            }}
          />
        </div>

        {/* 6-Stage Pipeline Indicator */}
        <div className="grid grid-cols-6 gap-1">
          {COMPILER_STAGES.map((st) => {
            const done = compileProgress.stage > st.num;
            const active = compileProgress.stage === st.num;
            return (
              <div
                key={st.num}
                className="flex flex-col items-center gap-1 text-center"
                title={st.fullLabel}
              >
                <div
                  className="h-1 w-full rounded-full transition-colors duration-200"
                  style={{
                    backgroundColor: done
                      ? '#34d399'
                      : active
                        ? accent.primary
                        : 'rgba(255,255,255,0.1)',
                  }}
                />
                <span
                  className={`text-[10px] font-mono leading-none truncate max-w-full ${
                    active
                      ? 'text-cyan-200 font-semibold'
                      : done
                        ? 'text-emerald-300/90'
                        : 'text-slate-500'
                  }`}
                >
                  {st.shortLabel}
                </span>
              </div>
            );
          })}
        </div>

        {/* Live Telemetry Counters */}
        <div className="grid grid-cols-3 gap-2 pt-1">
          <div className="rounded-xl instrument-inset px-2.5 py-2 text-center">
            <div className="text-[15px] font-mono font-semibold tabular-nums text-white">
              {compileProgress.daysCompiled.toLocaleString()}
              {compileProgress.totalDays > 0 && (
                <span className="text-[11px] text-slate-400">
                  /{compileProgress.totalDays.toLocaleString()}
                </span>
              )}
            </div>
            <div className="text-[10px] text-slate-400 mt-0.5 truncate">
              Days Compiled
            </div>
          </div>

          <div className="rounded-xl instrument-inset px-2.5 py-2 text-center">
            <div className="text-[15px] font-mono font-semibold tabular-nums text-emerald-300">
              {compileProgress.noisePointsRemoved.toLocaleString()}
            </div>
            <div className="text-[10px] text-slate-400 mt-0.5 truncate">
              GPS Drift Stripped
            </div>
          </div>

          <div className="rounded-xl instrument-inset px-2.5 py-2 text-center">
            <div className="text-[15px] font-mono font-semibold tabular-nums text-amber-300">
              {compileProgress.gapsReconstructed.toLocaleString()}
            </div>
            <div className="text-[10px] text-slate-400 mt-0.5 truncate">
              Transit Smoothed
            </div>
          </div>
        </div>
      </div>
    );
  }

  // 2. Post-Compile Compression & Export Deck
  if (compileSummary) {
    const showPercent = compileSummary.percentSmaller > 0;
    const rawLabel = formatBytes(compileSummary.rawBytes);
    const compiledLabel = formatBytes(compileSummary.compiledBytes);
    const sourceExt = compileSummary.sourceFileName.toLowerCase().endsWith('.zip')
      ? 'ZIP'
      : 'JSON';

    return (
      <div
        className="rounded-2xl instrument-surface-strong p-5 border space-y-4 overflow-hidden"
        style={{
          borderColor: 'rgba(52, 211, 153, 0.42)',
          boxShadow:
            '0 14px 36px rgba(0,0,0,0.48), inset 0 1px 0 rgba(255,255,255,0.08)',
        }}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-400/35 flex items-center justify-center shrink-0">
              <CheckCircle2 className="w-5 h-5 text-emerald-300" />
            </div>
            <div className="min-w-0">
              <div className="text-[15px] font-semibold text-white leading-tight">
                ChronoBake Archive Ready
              </div>
              <div className="text-[12px] text-slate-400 font-mono truncate mt-0.5">
                {compileSummary.fileName}
              </div>
            </div>
          </div>
          {onResetStudio && (
            <button
              type="button"
              onClick={onResetStudio}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.06] transition-all shrink-0"
              aria-label="Dismiss compilation summary"
              title="Compile another file"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Tabular Compression Ratio Banner */}
        <div className="rounded-xl instrument-inset px-3.5 py-2.5 flex items-center justify-between gap-2 flex-wrap">
          <div className="text-[13px] font-mono tabular-nums text-slate-200">
            <span className="text-slate-400">
              {rawLabel} {sourceExt}
            </span>
            <span className="mx-1.5 text-slate-500">→</span>
            <span className="text-cyan-200 font-semibold">
              {compiledLabel} .chronomap
            </span>
          </div>
          {showPercent && (
            <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/35 text-[11px] font-mono font-semibold tabular-nums text-emerald-200">
              {Math.round(compileSummary.percentSmaller)}% smaller
            </span>
          )}
        </div>

        {/* Telemetry Readout Grid */}
        <div className="grid grid-cols-3 gap-2">
          <div className="rounded-xl bg-white/[0.025] border border-white/[0.06] px-2.5 py-2 text-center">
            <div className="text-[14px] font-mono font-semibold tabular-nums text-white">
              {compileSummary.daysCompiled.toLocaleString()}
            </div>
            <div className="text-[10px] text-slate-400 mt-0.5">Days Baked</div>
          </div>
          <div className="rounded-xl bg-white/[0.025] border border-white/[0.06] px-2.5 py-2 text-center">
            <div className="text-[14px] font-mono font-semibold tabular-nums text-emerald-300">
              {compileSummary.noisePointsRemoved.toLocaleString()}
            </div>
            <div className="text-[10px] text-slate-400 mt-0.5">Drift Stripped</div>
          </div>
          <div className="rounded-xl bg-white/[0.025] border border-white/[0.06] px-2.5 py-2 text-center">
            <div className="text-[14px] font-mono font-semibold tabular-nums text-amber-300">
              {compileSummary.gapsReconstructed.toLocaleString()}
            </div>
            <div className="text-[10px] text-slate-400 mt-0.5">Gaps Smoothed</div>
          </div>
        </div>

        {/* Two Clear Action Buttons */}
        <div className="grid grid-cols-2 gap-2.5 pt-0.5">
          <button
            type="button"
            disabled={isExportingArchive || isBusyExternal}
            onClick={onSaveChronoMapFile}
            className="inline-flex items-center justify-center gap-2 py-3 px-3 rounded-xl instrument-inset hover:bg-white/[0.08] border border-white/[0.12] text-[13px] font-semibold text-slate-100 active:scale-[0.98] transition-all disabled:opacity-50"
          >
            {isExportingArchive ? (
              <Loader2 className="w-4 h-4 animate-spin shrink-0" />
            ) : (
              <Download className="w-4 h-4 text-cyan-300 shrink-0" />
            )}
            <span className="truncate">Save .chronomap</span>
          </button>

          <button
            type="button"
            disabled={isBusyExternal}
            onClick={onOpenVisualizer}
            className="inline-flex items-center justify-center gap-2 py-3 px-3 rounded-xl text-[13px] font-semibold active:scale-[0.98] hover:brightness-110 transition-all disabled:opacity-50"
            style={{
              backgroundColor: accent.buttonBg,
              color: accent.buttonText,
            }}
          >
            <span>Open Visualizer</span>
            <ArrowRight className="w-4 h-4 shrink-0" />
          </button>
        </div>
      </div>
    );
  }

  // 3. Clean, Spacious First-Menu Optimizer Studio Action Cards
  return (
    <div className="flex flex-col gap-3">
      <input
        ref={rawInputRef}
        type="file"
        accept=".json,.zip,application/json,application/zip"
        onChange={handleRawFileChange}
        className="hidden"
      />
      <input
        ref={binInputRef}
        type="file"
        accept=".chronomap,application/octet-stream"
        onChange={handleBinFileChange}
        className="hidden"
      />

      {/* Primary Action Card: Optimize Raw Timeline (.json / .zip) */}
      <button
        type="button"
        disabled={disabled}
        onClick={() => rawInputRef.current?.click()}
        className={`w-full text-left group relative rounded-2xl instrument-surface-strong p-5 border transition-all active:scale-[0.985] hover:brightness-110 disabled:opacity-50 overflow-hidden ${
          isDragging
            ? 'border-cyan-400/80 ring-1 ring-cyan-400/45'
            : 'border-cyan-400/35 hover:border-cyan-400/60'
        }`}
        style={{
          boxShadow:
            '0 12px 30px rgba(0,0,0,0.42), inset 0 1px 0 rgba(255,255,255,0.08)',
        }}
      >
        <div
          className="absolute inset-0 opacity-15 pointer-events-none"
          style={{
            background: `linear-gradient(130deg, ${accent.primary}44 0%, transparent 62%)`,
          }}
        />
        <div className="relative flex items-center justify-between gap-4">
          <div className="flex items-center gap-4 min-w-0">
            <div
              className="w-12 h-12 rounded-xl border flex items-center justify-center shrink-0"
              style={{
                backgroundColor: accent.softBg,
                borderColor: accent.border,
              }}
            >
              <UploadCloud
                className="w-5 h-5"
                style={{ color: accent.primary }}
              />
            </div>
            <div className="min-w-0 space-y-0.5">
              <div className="flex items-center gap-2">
                <span className="text-[16px] font-semibold text-white leading-snug truncate">
                  Optimize Raw Timeline
                </span>
                <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-400/35 text-[10px] font-mono font-semibold text-cyan-200 shrink-0">
                  .json / .zip
                </span>
              </div>
              <div className="text-[13px] text-slate-300/90 truncate">
                6-stage ChronoBake denoising &amp; 120Hz binary compiler
              </div>
            </div>
          </div>
          <ArrowRight className="w-5 h-5 text-cyan-300/80 group-hover:text-cyan-200 shrink-0 transition-transform group-hover:translate-x-0.5" />
        </div>
      </button>

      {/* Secondary Action Card: Load Pre-Optimized .chronomap (< 200 ms) */}
      <button
        type="button"
        disabled={disabled}
        onClick={() => binInputRef.current?.click()}
        className="w-full text-left group rounded-2xl instrument-surface-strong p-4 border border-white/[0.11] hover:border-white/[0.24] hover:bg-white/[0.04] transition-all active:scale-[0.985] disabled:opacity-50"
      >
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="w-11 h-11 rounded-xl instrument-inset flex items-center justify-center shrink-0">
              <FileArchive className="w-5 h-5 text-emerald-300" />
            </div>
            <div className="min-w-0 space-y-0.5">
              <div className="flex items-center gap-2">
                <span className="text-[15px] font-semibold text-white leading-snug truncate">
                  Load Pre-Optimized .chronomap
                </span>
              </div>
              <div className="text-[13px] text-slate-400 truncate flex items-center gap-1.5">
                <Zap className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span>Instant binary open in &lt; 200 ms</span>
              </div>
            </div>
          </div>
          <ArrowRight className="w-5 h-5 text-slate-500 group-hover:text-slate-200 shrink-0 transition-transform group-hover:translate-x-0.5" />
        </div>
      </button>

      {/* 1-Tap Upgrade Pill when an older un-optimized JSON timeline is cached */}
      {hasLegacyCachedJson && (
        <button
          type="button"
          disabled={disabled}
          onClick={onUpgradeCachedTimeline}
          className="w-full flex items-center justify-between gap-3 px-4 py-2.5 rounded-full bg-gradient-to-r from-cyan-500/15 via-sky-500/12 to-amber-500/15 border border-cyan-400/35 hover:border-cyan-300/60 text-left active:scale-[0.985] transition-all disabled:opacity-50"
        >
          <span className="inline-flex items-center gap-2 min-w-0">
            <Sparkles className="w-3.5 h-3.5 text-amber-300 shrink-0" />
            <span className="text-[12px] font-semibold text-cyan-100 truncate">
              Upgrade Cached Timeline With ChronoBake Engine
            </span>
          </span>
          {legacyCachedSizeBytes ? (
            <span className="text-[11px] font-mono tabular-nums text-slate-300 shrink-0">
              {formatBytes(legacyCachedSizeBytes)}
            </span>
          ) : legacyCachedFileName ? (
            <span className="text-[11px] font-mono text-slate-300 truncate max-w-[90px] shrink-0">
              {legacyCachedFileName}
            </span>
          ) : null}
        </button>
      )}
    </div>
  );
}
