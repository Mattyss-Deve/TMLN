import {
  createSeasonalParticlePool,
  renderSeasonalParticlesFrame,
  type SeasonalParticle,
} from '../components/SeasonalParticles';
import type {
  AccentThemeId,
  CameraKeyframe,
  DeterministicCameraConfig,
  MapCanvasRenderHandle,
  MapStyleId,
  PhotoBurstStack,
  RenderAspectRatio,
  RenderDiagnostics,
  RenderExportResult,
  RenderMotionCurve,
  RenderResolutionTier,
  RenderStudioConfig,
  RenderTrimRange,
  SeasonOverride,
  TelemetryFrame,
  Trip,
  UnitSystem,
} from '../types/timeline';
import { extractKeyframeViewpoints } from './keyframeSpline';
import {
  formatClock,
  formatDate,
  formatDistance,
  formatSpeed,
  getSpeedUnitLabel,
} from '../utils/format';
import { clamp, computeBounds, lerp, MODE_COLORS, MODE_LABELS } from '../utils/geo';
import { computeSeasonState } from '../utils/seasons';
import { ACCENT_THEMES, APP_VERSION } from '../utils/settings';
import { computeSolarState, getSolarPhaseAccent } from '../utils/solar';
import {
  getAudioStream,
  spatialFoleyEngine,
  updateSpatialFoleyTelemetry,
} from '../utils/spatialFoleyEngine';

const LONG_STOP_THRESHOLD_MS = 3 * 60_000; // > 3 min visits compressed when enabled
const COMPRESSED_STOP_SEC = 0.8; // brisk 0.8s pulse per long visit

export interface RenderCodecSelection {
  mimeType: string;
  extension: 'mp4' | 'webm';
  codecLabel: string;
}

export interface RenderPreFlightMetrics {
  width: number;
  height: number;
  totalFrames: number;
  estimatedSizeBytes: number;
  estimatedRenderTimeMs: number;
}

export interface TrimWindowResult {
  startProgress: number;
  endProgress: number;
  bounds: [[number, number], [number, number]];
}

export function createDefaultRenderConfig(
  currentEnable3D: boolean,
  seasonOverride: SeasonOverride = 'auto',
  seasonalDecorations = true
): RenderStudioConfig {
  return {
    durationSeconds: 15,
    trimRange: 'FULL_DAY',
    compressLongStops: true,
    aspectRatio: '9:16',
    resolution: '1080p',
    bitrateBps: 12_000_000,
    mapStyle: 'CURRENT',
    enable3D: currentEnable3D,
    bloomMultiplier: 1.0,
    seasonOverride,
    seasonalDecorations,
    cameraRig: 'DRONE_CHASE',
    animationScale: 1.0,
    cameraPitch: 'AUTO',
    motionCurve: 'SMOOTH_EASE',
    fps: 30,
    overlays: {
      title: true,
      clock: true,
      speed: true,
      distance: true,
      modeBadge: true,
      watermark: false,
      photos: true,
    },
  };
}

export function computeRenderDimensions(
  aspectRatio: RenderAspectRatio,
  resolution: RenderResolutionTier
): { width: number; height: number } {
  const shortSide = resolution === '1080p' ? 1080 : 720;
  const longSide = resolution === '1080p' ? 1920 : 1280;
  switch (aspectRatio) {
    case '16:9':
      return { width: longSide, height: shortSide };
    case '1:1':
      return { width: shortSide, height: shortSide };
    case '9:16':
    default:
      return { width: shortSide, height: longSide };
  }
}

export function computePreFlightMetrics(
  config: RenderStudioConfig
): RenderPreFlightMetrics {
  const { width, height } = computeRenderDimensions(
    config.aspectRatio,
    config.resolution
  );
  const safeDuration = clamp(config.durationSeconds, 5, 120);
  const totalFrames = Math.max(2, Math.round(safeDuration * config.fps));
  // Bitrate bytes + ~4% container mux overhead
  const estimatedSizeBytes = Math.round(
    (config.bitrateBps / 8) * safeDuration * 1.04
  );

  // Realistic client-side deterministic frame cost (paint + composite + 16ms yield)
  const resFactor = config.resolution === '1080p' ? 1.38 : 1.0;
  const sceneryFactor = config.enable3D ? 1.22 : 1.0;
  const msPerFrame = Math.round(34 * resFactor * sceneryFactor);
  const estimatedRenderTimeMs = 1400 + totalFrames * msPerFrame;

  return {
    width,
    height,
    totalFrames,
    estimatedSizeBytes,
    estimatedRenderTimeMs,
  };
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb < 1) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  if (mb < 100) {
    return `${mb.toFixed(1)} MB`;
  }
  return `${Math.round(mb)} MB`;
}

export function formatEtaCompact(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0s';
  const totalSec = Math.max(1, Math.round(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins === 0) return `${secs}s`;
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

/**
 * Selects the best hardware-supported MediaRecorder codec:
 * prefers H.264 MP4 (`video/mp4;codecs=avc1`) when available, falling back
 * gracefully to VP9/VP8 WebM.
 */
export function selectHardwareMimeType(): RenderCodecSelection | null {
  if (typeof MediaRecorder === 'undefined') return null;

  const isSupported = (mime: string) =>
    typeof MediaRecorder.isTypeSupported === 'function' &&
    MediaRecorder.isTypeSupported(mime);

  const candidates: RenderCodecSelection[] = [
    {
      mimeType: 'video/mp4;codecs=avc1.42E01E',
      extension: 'mp4',
      codecLabel: 'H.264 MP4',
    },
    {
      mimeType: 'video/mp4;codecs=avc1',
      extension: 'mp4',
      codecLabel: 'H.264 MP4',
    },
    {
      mimeType: 'video/mp4',
      extension: 'mp4',
      codecLabel: 'MP4',
    },
    {
      mimeType: 'video/webm;codecs=vp9',
      extension: 'webm',
      codecLabel: 'VP9 WebM',
    },
    {
      mimeType: 'video/webm;codecs=vp8',
      extension: 'webm',
      codecLabel: 'VP8 WebM',
    },
    {
      mimeType: 'video/webm',
      extension: 'webm',
      codecLabel: 'WebM',
    },
  ];

  for (const cand of candidates) {
    if (isSupported(cand.mimeType)) {
      return cand;
    }
  }

  return {
    mimeType: '',
    extension: 'webm',
    codecLabel: 'WebM',
  };
}

/**
 * Computes exact normalized trim progress `[startProgress, endProgress]` and
 * tight corridor bounds for `FULL_DAY` vs `ACTIVE_JOURNEY`.
 */
export function computeTrimWindow(
  trip: Trip,
  trimRange: RenderTrimRange
): TrimWindowResult {
  if (trimRange === 'FULL_DAY' || trip.segments.length === 0) {
    return {
      startProgress: 0,
      endProgress: 1,
      bounds: trip.bounds,
    };
  }

  const activeSegments = trip.segments.filter(
    (s) => s.kind === 'ACTIVITY' && s.mode !== 'STILL'
  );
  if (activeSegments.length === 0) {
    return {
      startProgress: 0,
      endProgress: 1,
      bounds: trip.bounds,
    };
  }

  const totalSpan = Math.max(1, trip.endTimeMs - trip.startTimeMs);
  const firstActive = activeSegments[0];
  const lastActive = activeSegments[activeSegments.length - 1];

  const startMs = firstActive.startTimeMs;
  const endMs = lastActive.endTimeMs;
  const startProgress = clamp((startMs - trip.startTimeMs) / totalSpan, 0, 0.98);
  const endProgress = clamp((endMs - trip.startTimeMs) / totalSpan, startProgress + 0.01, 1);

  const trimmedWaypoints = trip.waypoints.filter(
    (wp) => wp.timestampMs >= startMs && wp.timestampMs <= endMs
  );
  const bounds =
    trimmedWaypoints.length >= 2 ? computeBounds(trimmedWaypoints) : trip.bounds;

  return {
    startProgress,
    endProgress,
    bounds,
  };
}

/**
 * Applies the selected Motion Curve to a normalized progress value `u` in `0..1`.
 */
export function applyMotionCurve(u: number, curve: RenderMotionCurve): number {
  const t = clamp(u, 0, 1);
  if (curve === 'SMOOTH_EASE') {
    // Cinematic S-curve blended with linear so mid-journey pace stays energetic
    const smoothstep = t * t * (3 - 2 * t);
    return clamp(0.55 * t + 0.45 * smoothstep, 0, 1);
  }
  return t;
}

/**
 * Builds a deterministic, strictly monotonic timeline remapper `u (0..1) -> tripProgress`
 * incorporating Trim Range, optional Dwell Compression (compressing visits > 3 min into
 * brisk 0.8s pulses), and Motion Curve (`Linear`, `Smooth Ease`, or `Speed-Adaptive`).
 */
export function buildTimelineRemapper(
  trip: Trip,
  trim: TrimWindowResult,
  options: {
    motionCurve: RenderMotionCurve;
    compressLongStops: boolean;
    durationSeconds: number;
  }
): (rawU: number) => number {
  const totalSpan = Math.max(1, trip.endTimeMs - trip.startTimeMs);
  const trimStartMs = lerp(trip.startTimeMs, trip.endTimeMs, trim.startProgress);
  const trimEndMs = lerp(trip.startTimeMs, trip.endTimeMs, trim.endProgress);
  const trimSpanMs = Math.max(1, trimEndMs - trimStartMs);

  // Sample N=200 evenly-spaced slices across the trimmed time window and assign
  // output-time weights according to dwell compression & speed-adaptive pacing.
  const N = 200;
  const sliceMs = trimSpanMs / N;

  // Identify long visits (> 3 min) overlapping the trim window
  const longVisits = options.compressLongStops
    ? trip.segments.filter(
        (s) =>
          s.kind === 'VISIT' &&
          s.durationMs > LONG_STOP_THRESHOLD_MS &&
          s.endTimeMs > trimStartMs &&
          s.startTimeMs < trimEndMs
      )
    : [];

  // Target fractional output budget per compressed long visit (~0.8s / durationSeconds,
  // capped so all compressed stops combined never exceed 35% of the video)
  const rawStopBudget =
    longVisits.length > 0
      ? Math.min(
          0.35 / longVisits.length,
          COMPRESSED_STOP_SEC / Math.max(5, options.durationSeconds)
        )
      : 0;

  const visitSliceCounts = new Map<string, number>();
  const sliceVisitId: (string | null)[] = new Array(N).fill(null);
  const sliceSpeedKmh = new Float32Array(N);

  // Fast pointer scan over segments for speed & long-visit membership
  for (let i = 0; i < N; i++) {
    const midMs = trimStartMs + (i + 0.5) * sliceMs;

    for (const v of longVisits) {
      if (midMs >= v.startTimeMs && midMs <= v.endTimeMs) {
        sliceVisitId[i] = v.id;
        visitSliceCounts.set(v.id, (visitSliceCounts.get(v.id) ?? 0) + 1);
        break;
      }
    }

    if (!sliceVisitId[i]) {
      let spd = 12;
      for (const seg of trip.segments) {
        if (midMs >= seg.startTimeMs && midMs <= seg.endTimeMs) {
          spd = seg.kind === 'VISIT' ? 0 : Math.max(2, seg.avgSpeedKmh);
          break;
        }
      }
      sliceSpeedKmh[i] = spd;
    }
  }

  // Compute raw output weights for active slices & allocate exact compressed stop share
  const activeRawWeights = new Float64Array(N);
  let totalActiveWeight = 0;
  for (let i = 0; i < N; i++) {
    if (sliceVisitId[i] !== null) continue;
    let w = 1.0;
    if (options.motionCurve === 'SPEED_ADAPTIVE') {
      // Give scenic slow segments slightly more screen time; glide briskly over fast spans
      w = 1 / (1 + sliceSpeedKmh[i] / 38);
    }
    activeRawWeights[i] = w;
    totalActiveWeight += w;
  }

  const totalCompressedStopBudget =
    Array.from(visitSliceCounts.keys()).length * rawStopBudget;
  const activeBudget = Math.max(0.05, 1 - totalCompressedStopBudget);

  // Build cumulative output-time table `outCum[0..N]` in [0, 1]
  const outCum = new Float64Array(N + 1);
  outCum[0] = 0;
  for (let i = 0; i < N; i++) {
    const vid = sliceVisitId[i];
    let deltaOut: number;
    if (vid !== null) {
      const slicesInVisit = Math.max(1, visitSliceCounts.get(vid) ?? 1);
      deltaOut = rawStopBudget / slicesInVisit;
    } else if (totalActiveWeight > 0) {
      deltaOut = (activeRawWeights[i] / totalActiveWeight) * activeBudget;
    } else {
      deltaOut = activeBudget / N;
    }
    outCum[i + 1] = outCum[i] + deltaOut;
  }

  const normTotal = outCum[N] > 0 ? outCum[N] : 1;
  for (let i = 0; i <= N; i++) {
    outCum[i] /= normTotal;
  }
  outCum[N] = 1;

  return (rawU: number): number => {
    const curvedU = applyMotionCurve(rawU, options.motionCurve);
    if (curvedU <= 0) return trim.startProgress;
    if (curvedU >= 1) return trim.endProgress;

    // Binary search in monotonic `outCum`
    let lo = 0;
    let hi = N;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if (outCum[mid] <= curvedU) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }

    const i0 = Math.min(lo, N - 1);
    const spanOut = outCum[i0 + 1] - outCum[i0];
    const frac = spanOut > 1e-9 ? clamp((curvedU - outCum[i0]) / spanOut, 0, 1) : 0;
    const localProgress = (i0 + frac) / N;
    const targetMs = trimStartMs + localProgress * trimSpanMs;
    return clamp((targetMs - trip.startTimeMs) / totalSpan, trim.startProgress, trim.endProgress);
  };
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function wrapTitle(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return ['ChronoMap Journey'];
  const lines: string[] = [];
  let line = words[0];

  for (let i = 1; i < words.length; i++) {
    const candidate = `${line} ${words[i]}`;
    if (ctx.measureText(candidate).width <= maxWidth) {
      line = candidate;
    } else {
      lines.push(line);
      line = words[i];
      if (lines.length === 1) {
        const rest = [line, ...words.slice(i + 1)].join(' ');
        let clipped = rest;
        while (
          clipped.length > 3 &&
          ctx.measureText(`${clipped}…`).width > maxWidth
        ) {
          clipped = clipped.slice(0, -1);
        }
        lines.push(clipped === rest ? rest : `${clipped.trimEnd()}…`);
        return lines;
      }
    }
  }
  lines.push(line);
  return lines.slice(0, 2);
}

interface PreloadedRenderPhoto {
  stack: PhotoBurstStack;
  bitmap: ImageBitmap;
}

/**
 * Draws a choreographed Floating Memory Focus Card onto the Render Studio
 * master canvas whenever playback passes a confirmed photo burst moment.
 */
function drawMemoryFocusOverlay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  s: number,
  trip: Trip,
  frame: TelemetryFrame,
  preloadedPhotos: PreloadedRenderPhoto[],
  accentPrimary: string
): void {
  if (preloadedPhotos.length === 0) return;

  const focusWindowMs = clamp(trip.durationMs * 0.032, 55_000, 240_000);
  let activePhoto: PreloadedRenderPhoto | null = null;
  let minDt = Infinity;

  for (const item of preloadedPhotos) {
    const dt = Math.abs(frame.currentTimeMs - item.stack.timestampMs);
    if (dt <= focusWindowMs && dt < minDt) {
      minDt = dt;
      activePhoto = item;
    }
  }

  if (!activePhoto) return;

  // Smooth ease-in -> hold -> ease-out envelope
  const norm = clamp(1 - minDt / focusWindowMs, 0, 1);
  const alpha = clamp(Math.sin(norm * Math.PI * 0.5) * 1.4, 0, 1);
  if (alpha < 0.03) return;

  const isPortrait = height >= width;
  const cardW = Math.round((isPortrait ? 248 : 272) * s);
  const imgH = Math.round((isPortrait ? 186 : 168) * s);
  const captionH = Math.round(40 * s);
  const pad = Math.round(8 * s);
  const cardH = imgH + captionH + pad * 2;

  const marginX = Math.round(36 * s);
  const targetX = width - marginX - cardW;
  const targetY = isPortrait
    ? Math.round(188 * s)
    : Math.round(124 * s);
  const liftY = (1 - alpha) * 18 * s;
  const scaleAmt = 0.88 + alpha * 0.12;

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(targetX + cardW / 2, targetY + cardH / 2 + liftY);
  ctx.scale(scaleAmt, scaleAmt);
  ctx.translate(-cardW / 2, -cardH / 2);

  // Subtle burst stack back-card layers when multiple photos share this moment
  const burstCount = activePhoto.stack.photos.length;
  if (burstCount > 1) {
    ctx.save();
    ctx.rotate(0.045);
    drawRoundedRect(ctx, 6 * s, 4 * s, cardW, cardH, 16 * s);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
    ctx.lineWidth = Math.max(1, s);
    ctx.stroke();
    ctx.restore();
  }

  // Main Frosted Obsidian Memory Frame
  ctx.shadowColor = 'rgba(0, 0, 0, 0.58)';
  ctx.shadowBlur = 24 * s;
  ctx.shadowOffsetY = 10 * s;
  drawRoundedRect(ctx, 0, 0, cardW, cardH, 16 * s);
  ctx.fillStyle = 'rgba(10, 13, 20, 0.90)';
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.strokeStyle = `${accentPrimary}88`;
  ctx.lineWidth = Math.max(1.2, 1.5 * s);
  ctx.stroke();

  // Aspect-fill cover crop of photo thumbnail inside rounded inset
  const imgX = pad;
  const imgY = pad;
  const imgW = cardW - pad * 2;
  ctx.save();
  drawRoundedRect(ctx, imgX, imgY, imgW, imgH, 10 * s);
  ctx.clip();

  const bmp = activePhoto.bitmap;
  const srcRatio = bmp.width / Math.max(1, bmp.height);
  const dstRatio = imgW / Math.max(1, imgH);
  let sx = 0;
  let sy = 0;
  let sw = bmp.width;
  let sh = bmp.height;
  if (srcRatio > dstRatio) {
    sw = bmp.height * dstRatio;
    sx = (bmp.width - sw) / 2;
  } else {
    sh = bmp.width / dstRatio;
    sy = (bmp.height - sh) / 2;
  }
  ctx.drawImage(bmp, sx, sy, sw, sh, imgX, imgY, imgW, imgH);
  ctx.restore();

  // Burst count badge in top-right of photo
  if (burstCount > 1) {
    const tag = `${burstCount} SHOTS`;
    ctx.font = `600 ${Math.round(10 * s)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    const tagW = ctx.measureText(tag).width + 12 * s;
    const tagH = 18 * s;
    drawRoundedRect(ctx, imgX + imgW - tagW - 6 * s, imgY + 6 * s, tagW, tagH, 6 * s);
    ctx.fillStyle = 'rgba(6, 9, 17, 0.82)';
    ctx.fill();
    ctx.fillStyle = '#F8FAFC';
    ctx.textBaseline = 'middle';
    ctx.fillText(tag, imgX + imgW - tagW, imgY + 6 * s + tagH / 2);
  }

  // Caption Footer inside Memory Card
  const capY = imgY + imgH + captionH / 2;
  ctx.font = `600 ${Math.round(13 * s)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  ctx.fillStyle = accentPrimary;
  ctx.textBaseline = 'middle';
  const timeTxt = formatClock(activePhoto.stack.timestampMs).slice(0, 5);
  ctx.fillText(timeTxt, pad + 4 * s, capY);

  const timeW = ctx.measureText(timeTxt).width;
  ctx.font = `500 ${Math.round(12 * s)}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
  ctx.fillStyle = '#E2E8F0';
  const maxCapW = cardW - pad * 2 - timeW - 18 * s;
  let titleTxt = activePhoto.stack.cover.title;
  while (titleTxt.length > 3 && ctx.measureText(`${titleTxt}…`).width > maxCapW) {
    titleTxt = titleTxt.slice(0, -1);
  }
  if (titleTxt !== activePhoto.stack.cover.title) {
    titleTxt = `${titleTxt.trimEnd()}…`;
  }
  ctx.fillText(titleTxt, pad + timeW + 12 * s, capY);

  ctx.restore();
}

/**
 * Center-crops the live WebGL MapCanvas into the master offscreen canvas and
 * composites high-DPI studio HUD overlays respecting every user toggle.
 */
function compositeStudioFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  mapCanvas: HTMLCanvasElement,
  trip: Trip,
  frame: TelemetryFrame,
  outputProgress: number,
  outputTimeSec: number,
  particlePool: SeasonalParticle[],
  preloadedPhotos: PreloadedRenderPhoto[],
  config: RenderStudioConfig,
  units: UnitSystem,
  accentTheme: AccentThemeId,
  solarSync: boolean
): void {
  const accent = ACCENT_THEMES[accentTheme];
  const s = Math.min(width, height) / 720; // Responsive high-DPI scale factor (1.0 at 720p, 1.5 at 1080p)

  // 1. Matte obsidian base + center-cropped WebGL canvas
  ctx.fillStyle = '#080B12';
  ctx.fillRect(0, 0, width, height);

  const srcW = Math.max(1, mapCanvas.width);
  const srcH = Math.max(1, mapCanvas.height);
  const srcAspect = srcW / srcH;
  const dstAspect = width / height;

  let sx = 0;
  let sy = 0;
  let sw = srcW;
  let sh = srcH;
  if (srcAspect > dstAspect) {
    sw = srcH * dstAspect;
    sx = (srcW - sw) / 2;
  } else {
    sh = srcW / dstAspect;
    sy = (srcH - sh) / 2;
  }
  ctx.drawImage(mapCanvas, sx, sy, sw, sh, 0, 0, width, height);

  // 1b. Deterministic Seasonal Atmospheric Particles (composited cleanly beneath HUD)
  if (config.seasonalDecorations) {
    const seasonState = computeSeasonState(
      frame.currentTimeMs,
      frame.lat,
      config.seasonOverride
    );
    const solar = computeSolarState(frame.lat, frame.lng, frame.currentTimeMs);
    renderSeasonalParticlesFrame(
      ctx,
      width,
      height,
      seasonState.season,
      outputTimeSec,
      solar.elevationDeg,
      particlePool
    );
  }

  // 1c. Choreographed Memory Focus Photo Card (when confirmed photos exist & Photos HUD enabled)
  if (config.overlays.photos && preloadedPhotos.length > 0) {
    drawMemoryFocusOverlay(
      ctx,
      width,
      height,
      s,
      trip,
      frame,
      preloadedPhotos,
      accent.primary
    );
  }

  const { overlays } = config;
  const hasTelemetry =
    overlays.clock || overlays.speed || overlays.distance || overlays.modeBadge;

  // 2. Subtle Editorial Top & Bottom Vignettes
  if (overlays.title) {
    const topH = Math.round(210 * s);
    const topVig = ctx.createLinearGradient(0, 0, 0, topH);
    topVig.addColorStop(0, 'rgba(7, 10, 16, 0.84)');
    topVig.addColorStop(0.58, 'rgba(7, 10, 16, 0.36)');
    topVig.addColorStop(1, 'rgba(7, 10, 16, 0)');
    ctx.fillStyle = topVig;
    ctx.fillRect(0, 0, width, topH);
  }

  if (hasTelemetry) {
    const botH = Math.round(270 * s);
    const botVig = ctx.createLinearGradient(0, height - botH, 0, height);
    botVig.addColorStop(0, 'rgba(7, 10, 16, 0)');
    botVig.addColorStop(0.45, 'rgba(7, 10, 16, 0.56)');
    botVig.addColorStop(1, 'rgba(7, 10, 16, 0.90)');
    ctx.fillStyle = botVig;
    ctx.fillRect(0, height - botH, width, botH);
  }

  const padX = Math.round(36 * s);

  // 3. Top Editorial Date, Solar Phase & Route Title Block
  if (overlays.title) {
    const topY = Math.round(46 * s);
    ctx.fillStyle = accent.primary;
    drawRoundedRect(ctx, padX, topY + 6 * s, 22 * s, 4 * s, 2 * s);
    ctx.fill();

    ctx.font = `500 ${Math.round(17 * s)}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
    ctx.fillStyle = '#CBD5E1';
    ctx.textBaseline = 'middle';
    ctx.fillText(formatDate(frame.currentTimeMs), padX + 32 * s, topY + 8 * s);

    if (solarSync) {
      const solar = computeSolarState(frame.lat, frame.lng, frame.currentTimeMs);
      const phaseColor = getSolarPhaseAccent(solar.phase);
      ctx.font = `500 ${Math.round(14 * s)}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
      const pillW = ctx.measureText(solar.phase).width + 30 * s;
      const pillH = 26 * s;
      const pillX = width - padX - pillW;
      const pillY = topY - 5 * s;

      drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 8 * s);
      ctx.fillStyle = 'rgba(10, 13, 20, 0.78)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
      ctx.lineWidth = Math.max(1, s);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(pillX + 12 * s, pillY + pillH / 2, 3.8 * s, 0, Math.PI * 2);
      ctx.fillStyle = phaseColor;
      ctx.fill();

      ctx.fillStyle = '#E2E8F0';
      ctx.fillText(solar.phase, pillX + 22 * s, pillY + pillH / 2 + 0.5 * s);
    }

    ctx.font = `600 ${Math.round(30 * s)}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
    ctx.fillStyle = '#F8FAFC';
    ctx.textBaseline = 'top';
    const maxTitleW = width - padX * 2;
    const lines = wrapTitle(ctx, trip.title, maxTitleW);
    let titleY = topY + 28 * s;
    for (const line of lines) {
      ctx.fillText(line, padX, titleY);
      titleY += Math.round(36 * s);
    }
  }

  // 4. Bottom Live Telemetry Instrument Card (adapts cleanly to 9:16, 16:9, 1:1)
  if (hasTelemetry) {
    const maxCardW = Math.min(width - padX * 2, Math.round(680 * s));
    const barW = config.aspectRatio === '16:9' ? maxCardW : width - padX * 2;
    const barX = config.aspectRatio === '16:9' ? padX : (width - barW) / 2;
    const hasTopRow = overlays.clock || overlays.modeBadge;
    const hasMetricRow = overlays.speed || overlays.distance;
    const barH = Math.round(
      (hasTopRow && hasMetricRow ? 116 : 74) * s
    );
    const bottomGap = Math.round(32 * s);
    const barY = height - barH - bottomGap;

    drawRoundedRect(ctx, barX, barY, barW, barH, 16 * s);
    ctx.fillStyle = 'rgba(10, 13, 20, 0.86)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.11)';
    ctx.lineWidth = Math.max(1, 1.3 * s);
    ctx.stroke();

    const innerX = barX + 22 * s;
    const innerRight = barX + barW - 22 * s;

    if (hasTopRow) {
      const row1Y = barY + 30 * s;
      if (overlays.clock) {
        ctx.font = `600 ${Math.round(28 * s)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        ctx.fillStyle = '#FFFFFF';
        ctx.textBaseline = 'middle';
        ctx.fillText(formatClock(frame.currentTimeMs), innerX, row1Y);
      }

      if (overlays.modeBadge) {
        const modeColor = MODE_COLORS[frame.mode];
        const modeText = MODE_LABELS[frame.mode];
        ctx.font = `600 ${Math.round(15 * s)}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
        const modeW = ctx.measureText(modeText).width + 32 * s;
        const modeH = 30 * s;
        const modeX = overlays.clock ? innerRight - modeW : innerX;
        const modeY = row1Y - modeH / 2;

        drawRoundedRect(ctx, modeX, modeY, modeW, modeH, 8 * s);
        ctx.fillStyle = `${modeColor}22`;
        ctx.fill();
        ctx.strokeStyle = `${modeColor}66`;
        ctx.lineWidth = Math.max(1, 1.1 * s);
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(modeX + 13 * s, row1Y, 4.2 * s, 0, Math.PI * 2);
        ctx.fillStyle = modeColor;
        ctx.fill();

        ctx.fillStyle = modeColor;
        ctx.textBaseline = 'middle';
        ctx.fillText(modeText, modeX + 24 * s, row1Y + 0.5 * s);
      }
    }

    if (hasMetricRow) {
      const row2Y = barY + (hasTopRow ? 70 : 28) * s;
      ctx.font = `600 ${Math.round(21 * s)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.textBaseline = 'middle';

      if (overlays.speed) {
        const speedStr = `${formatSpeed(frame.speedKmh, units)} ${getSpeedUnitLabel(units)}`;
        ctx.fillStyle = '#E2E8F0';
        ctx.fillText(speedStr, innerX, row2Y);
      }

      if (overlays.distance) {
        const distStr = formatDistance(frame.cumulativeDistanceM, units);
        const distW = ctx.measureText(distStr).width;
        ctx.fillStyle = '#CBD5E1';
        ctx.fillText(
          distStr,
          overlays.speed ? innerRight - distW : innerX,
          row2Y
        );
      }
    }

    // Crisp bottom progress track inside card
    const trackX = innerX;
    const trackY = barY + barH - 18 * s;
    const trackW = barW - 44 * s;
    const trackH = Math.max(3, 4.5 * s);
    drawRoundedRect(ctx, trackX, trackY, trackW, trackH, trackH / 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
    ctx.fill();

    const fillW = Math.max(trackH * 1.5, trackW * clamp(outputProgress, 0, 1));
    drawRoundedRect(ctx, trackX, trackY, fillW, trackH, trackH / 2);
    ctx.fillStyle = accent.primary;
    ctx.fill();
  }

  // v3.4.0: All Render Studio reels are 100% watermark-free.
  void APP_VERSION;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

export interface DeterministicRenderRequest {
  trip: Trip;
  config: RenderStudioConfig;
  renderHandle: MapCanvasRenderHandle;
  currentMapStyle: MapStyleId;
  initialProgress: number;
  units: UnitSystem;
  accentTheme: AccentThemeId;
  solarSync: boolean;
  isPro?: boolean;
  photoStacks?: PhotoBurstStack[];
  directorKeyframes?: CameraKeyframe[];
  useDirectorPath?: boolean;
  signal: AbortSignal;
  onDiagnostics: (diag: RenderDiagnostics) => void;
}

/**
 * Deterministic client-side Render Studio Engine:
 * - Pre-stages corridor tiles with 2.5s cap (0% -> 10%)
 * - Manually steps each frame via `captureStream(0)` + `videoTrack.requestFrame()`
 *   so output video is stutter-free at 24/30/60fps regardless of mobile GPU load
 * - Restores MapCanvas interactive state cleanly in `finally` on completion or cancel.
 */
export async function runDeterministicRender({
  trip,
  config,
  renderHandle,
  currentMapStyle,
  initialProgress,
  units,
  accentTheme,
  solarSync,
  isPro = true,
  photoStacks,
  directorKeyframes,
  useDirectorPath = false,
  signal,
  onDiagnostics,
}: DeterministicRenderRequest): Promise<RenderExportResult | null> {
  void isPro;

  const codec = selectHardwareMimeType();
  if (!codec) {
    throw new Error(
      'MediaRecorder video encoding is not supported on this browser or WebView.'
    );
  }

  const { width, height, totalFrames } = computePreFlightMetrics(config);
  const outCanvas = document.createElement('canvas');
  outCanvas.width = width;
  outCanvas.height = height;
  const ctx = outCanvas.getContext('2d', { alpha: false });
  if (!ctx) {
    throw new Error('Unable to initialize 2D master canvas for Render Studio.');
  }

  if (typeof outCanvas.captureStream !== 'function') {
    throw new Error('Canvas captureStream(0) is not supported on this device.');
  }

  // Tiny thumbnail canvas for low-overhead live frame previews every 15 frames
  const thumbW = 240;
  const thumbH = Math.max(90, Math.round((thumbW * height) / width));
  const thumbCanvas = document.createElement('canvas');
  thumbCanvas.width = thumbW;
  thumbCanvas.height = thumbH;
  const thumbCtx = thumbCanvas.getContext('2d');

  const resolvedStyle: MapStyleId =
    config.mapStyle === 'CURRENT' ? currentMapStyle : config.mapStyle;

  const trim = computeTrimWindow(trip, config.trimRange);
  const remapProgress = buildTimelineRemapper(trip, trim, {
    motionCurve: config.motionCurve,
    compressLongStops: config.compressLongStops,
    durationSeconds: config.durationSeconds,
  });

  const startedAtMs = performance.now();
  const particlePool = createSeasonalParticlePool(56);
  let lastThumbDataUrl: string | null = null;

  const emitDiag = (
    stage: string,
    currentFrame: number,
    percent: number,
    includeThumb = false
  ) => {
    const elapsedMs = Math.max(1, performance.now() - startedAtMs);
    const effectiveFps =
      currentFrame > 0 ? Number(((currentFrame / elapsedMs) * 1000).toFixed(1)) : 0;
    const remainingFrames = Math.max(0, totalFrames - currentFrame);
    const etaMs =
      currentFrame >= 2 && effectiveFps > 0
        ? Math.round((remainingFrames / effectiveFps) * 1000)
        : Math.round(
            computePreFlightMetrics(config).estimatedRenderTimeMs *
              (1 - clamp(percent / 100, 0, 1))
          );

    if (includeThumb && thumbCtx) {
      try {
        thumbCtx.drawImage(outCanvas, 0, 0, thumbW, thumbH);
        lastThumbDataUrl = thumbCanvas.toDataURL('image/jpeg', 0.68);
      } catch {
        // Keep last valid thumbnail on transient canvas security error
      }
    }

    onDiagnostics({
      stage,
      currentFrame,
      totalFrames,
      percent: clamp(Math.round(percent), 0, 100),
      elapsedMs,
      etaMs,
      effectiveFps,
      codecLabel: codec.codecLabel,
      bitrateBps: config.bitrateBps,
      thumbnailDataUrl: lastThumbDataUrl,
    });
  };

  let stream: MediaStream | null = null;
  let recorder: MediaRecorder | null = null;
  const preloadedPhotos: PreloadedRenderPhoto[] = [];

  try {
    // Stage 0: Preload confirmed photo stack bitmaps for zero-stall Memory Focus compositing
    if (
      config.overlays.photos &&
      photoStacks &&
      photoStacks.length > 0 &&
      typeof createImageBitmap === 'function'
    ) {
      for (const stack of photoStacks) {
        if (signal.aborted) return null;
        try {
          const bmp = await createImageBitmap(stack.cover.thumbnailBlob);
          preloadedPhotos.push({ stack, bitmap: bmp });
        } catch {
          // Skip unreadable photo blobs cleanly
        }
      }
    }

    const activeDirectorKeyframes =
      directorKeyframes && directorKeyframes.length >= 2 && (useDirectorPath || config.cameraRig === 'DIRECTOR_SPLINE')
        ? directorKeyframes
        : undefined;

    // Stage 1: Corridor Pre-Staging Pass (0% -> 10%, 2.5s timeout cap)
    emitDiag('Pre-staging corridor tiles...', 0, 3, false);
    await renderHandle.prestageCorridor(
      trim.bounds,
      {
        styleOverride: resolvedStyle,
        enable3D: config.enable3D,
        bloomMultiplier: config.bloomMultiplier,
        seasonOverride: config.seasonOverride,
        seasonalDecorations: config.seasonalDecorations,
        keyframeViewpoints: activeDirectorKeyframes
          ? extractKeyframeViewpoints(activeDirectorKeyframes)
          : undefined,
        timeoutMs: 2500,
      },
      signal
    );

    if (signal.aborted) {
      return null;
    }

    emitDiag('Initializing hardware encoder...', 0, 10, false);

    // Stage 2: Manual Frame-Stepping Capture (`captureStream(0)` + `requestFrame()`)
    const canvasStream = outCanvas.captureStream(0);
    const videoTrack = canvasStream.getVideoTracks()[0] as
      | (MediaStreamTrack & { requestFrame?: () => void })
      | undefined;

    // Attach synchronized 3D Spatial Foley audio bus when active & supported
    const foleyAudioStream =
      spatialFoleyEngine.isFoleyActive() ? getAudioStream() : null;
    const foleyAudioTracks = foleyAudioStream?.getAudioTracks() ?? [];
    const combinedTracks: MediaStreamTrack[] = [...canvasStream.getTracks()];
    let audioAttached = false;
    if (foleyAudioTracks.length > 0 && typeof MediaStream !== 'undefined') {
      stream = new MediaStream([...combinedTracks, ...foleyAudioTracks]);
      audioAttached = true;
    } else {
      stream = canvasStream;
    }

    const recorderOptions: MediaRecorderOptions = codec.mimeType
      ? { mimeType: codec.mimeType, videoBitsPerSecond: config.bitrateBps }
      : { videoBitsPerSecond: config.bitrateBps };

    try {
      recorder = new MediaRecorder(stream, recorderOptions);
    } catch {
      // Fallback cleanly to video-only capture if codec rejects muxed audio track
      stream = canvasStream;
      audioAttached = false;
      try {
        recorder = new MediaRecorder(stream, recorderOptions);
      } catch {
        // Final Android WebView fallback: let MediaRecorder pick its native default container
        recorder = new MediaRecorder(stream);
      }
    }
    const chunks: BlobPart[] = [];

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        chunks.push(ev.data);
      }
    };

    const stoppedPromise = new Promise<Blob>((resolve, reject) => {
      if (!recorder) {
        reject(new Error('MediaRecorder unavailable.'));
        return;
      }
      let settled = false;
      const onDone = (fn: () => void) => {
        if (settled) return;
        settled = true;
        fn();
      };
      recorder.onstop = () => {
        onDone(() =>
          resolve(
            new Blob(chunks, {
              type:
                recorder?.mimeType ||
                codec.mimeType ||
                (codec.extension === 'mp4' ? 'video/mp4' : 'video/webm'),
            })
          )
        );
      };
      recorder.onerror = () => {
        onDone(() =>
          reject(
            new Error(
              'Hardware video encoder encountered a recording error. Try 720p or a shorter duration.'
            )
          )
        );
      };
    });

    recorder.start(250);

    // Stage 3: Deterministic Frame Loop (`0 .. totalFrames - 1`)
    for (let frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
      if (signal.aborted) {
        return null;
      }

      const rawU = totalFrames > 1 ? frameIdx / (totalFrames - 1) : 1;
      const tripProgress = remapProgress(rawU);

      const cameraConfig: DeterministicCameraConfig = {
        rig: config.cameraRig,
        animationScale: config.animationScale,
        pitch: config.cameraPitch,
        enable3D: config.enable3D,
        seasonOverride: config.seasonOverride,
        seasonalDecorations: config.seasonalDecorations,
        frameIndex: frameIdx,
        totalFrames,
        bounds: trim.bounds,
        directorKeyframes: activeDirectorKeyframes,
        useDirectorPath: Boolean(activeDirectorKeyframes),
        durationSeconds: config.durationSeconds,
      };

      const telemetry = await renderHandle.seekDeterministicFrame(
        tripProgress,
        cameraConfig,
        resolvedStyle,
        config.bloomMultiplier
      );

      if (signal.aborted) {
        return null;
      }

      const mapCanvas = renderHandle.getCanvas();
      if (mapCanvas && telemetry) {
        if (audioAttached) {
          updateSpatialFoleyTelemetry({
            isPlaying: true,
            speedKmh: telemetry.speedKmh,
            effectiveMultiplier: telemetry.effectiveMultiplier,
            mode: telemetry.mode,
            activitySubtype: telemetry.activitySubtype,
            isSubway: telemetry.isSubway,
            signedCurvatureDeg: telemetry.signedCurvatureDeg,
            accelMps2: telemetry.accelMps2,
            brakeIntensity: telemetry.brakeIntensity,
            renderMonitorSilent: true,
          });
        }
        compositeStudioFrame(
          ctx,
          width,
          height,
          mapCanvas,
          trip,
          telemetry,
          rawU,
          frameIdx / Math.max(1, config.fps),
          particlePool,
          preloadedPhotos,
          config,
          units,
          accentTheme,
          solarSync
        );
      }

      // Commit exact deterministic frame to encoder
      if (videoTrack && typeof videoTrack.requestFrame === 'function') {
        videoTrack.requestFrame();
      }

      const isThumbFrame = frameIdx === 0 || frameIdx % 15 === 0 || frameIdx === totalFrames - 1;
      const shouldEmit = isThumbFrame || frameIdx % 3 === 0;
      if (shouldEmit) {
        const pct = 10 + ((frameIdx + 1) / totalFrames) * 87;
        emitDiag(
          `Encoding frame ${frameIdx + 1} / ${totalFrames}`,
          frameIdx + 1,
          pct,
          isThumbFrame
        );
      }

      // Yield 16ms so the UI stays smooth & cancel stays instant
      await sleepMs(16);
    }

    if (signal.aborted) {
      return null;
    }

    emitDiag(`Finalizing ${codec.codecLabel} container...`, totalFrames, 99, false);

    if (recorder.state !== 'inactive') {
      recorder.stop();
    }
    const blob = await Promise.race([
      stoppedPromise,
      new Promise<never>((_, reject) =>
        window.setTimeout(
          () =>
            reject(
              new Error(
                'Video encoder timed out while finalizing. Try 720p or a shorter duration.'
              )
            ),
          8000
        )
      ),
    ]);
    if (!blob || blob.size === 0) {
      throw new Error(
        'Encoded video was empty (0 bytes). This device WebView may not support the chosen resolution—try 720p.'
      );
    }
    const elapsedMs = Math.round(performance.now() - startedAtMs);
    const safeDate = trip.dateKey || 'journey';
    const fileName = `chronomap-studio-${safeDate}-${width}x${height}-${config.fps}fps.${codec.extension}`;
    const objectUrl = URL.createObjectURL(blob);

    emitDiag('Render complete', totalFrames, 100, true);

    return {
      blob,
      objectUrl,
      fileName,
      mimeType: blob.type || codec.mimeType || `video/${codec.extension}`,
      extension: codec.extension,
      codecLabel: codec.codecLabel,
      sizeBytes: blob.size,
      width,
      height,
      totalFrames,
      durationSeconds: config.durationSeconds,
      fps: config.fps,
      elapsedMs,
    };
  } finally {
    for (const item of preloadedPhotos) {
      item.bitmap.close();
    }
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // Ignore already-stopped recorder
      }
    }
    if (stream) {
      for (const track of stream.getVideoTracks()) {
        track.stop();
      }
    }
    updateSpatialFoleyTelemetry({
      isPlaying: false,
      speedKmh: 0,
      mode: 'STILL',
      force: true,
      renderMonitorSilent: false,
    });
    // Always unlock and restore MapLibre interactive state cleanly
    await renderHandle.restoreInteractiveState(initialProgress);
  }
}

export function downloadRenderedVideo(result: RenderExportResult): void {
  const link = document.createElement('a');
  link.href = result.objectUrl;
  link.download = result.fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

export async function shareRenderedVideo(
  result: RenderExportResult,
  tripTitle: string
): Promise<'shared' | 'unsupported' | 'cancelled'> {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') {
    return 'unsupported';
  }
  const file = new File([result.blob], result.fileName, {
    type: result.mimeType,
  });
  const canShare =
    typeof navigator.canShare === 'function'
      ? navigator.canShare({ files: [file] })
      : false;
  if (!canShare) {
    return 'unsupported';
  }
  try {
    await navigator.share({
      title: `ChronoMap Render · ${tripTitle}`,
      text: `${tripTitle} (${result.width}×${result.height} · ${result.fps}fps)`,
      files: [file],
    });
    return 'shared';
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return 'cancelled';
    }
    throw err;
  }
}
