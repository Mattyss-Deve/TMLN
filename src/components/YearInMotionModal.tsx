import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Download,
  Film,
  Loader2,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RotateCcw,
  Star,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type {
  AccentThemeId,
  MapStyleId,
  TimelineSummaryIndex,
  TimelineViewMode,
  Trip,
  UnitSystem,
} from '../types/timeline';
import { ICON_STROKE_WIDTH } from '../theme/designTokens';
import { formatDistance, formatHours } from '../utils/format';
import { clamp, MODE_COLORS, MODE_LABELS } from '../utils/geo';
import { triggerCrownTick } from '../utils/haptics';
import { ACCENT_THEMES } from '../utils/settings';
import { AspectRatioIcon } from './hub/VisualArtwork';
import { SectionHeading } from './ui/SurfacePrimitives';
import {
  getAudioStream,
  spatialFoleyEngine,
  updateSpatialFoleyTelemetry,
} from '../utils/spatialFoleyEngine';
import { TILE_CACHE_NAME, lngLatToTile } from '../utils/tileCache';
import {
  curateMontagePlan,
  listAvailableMontageTimeframes,
  prewarmMontageChapterTiles,
  sampleRollingOdometerMeters,
  type CuratedMontageChapter,
  type MontagePlan,
  type MontageTimeframe,
} from '../workers/montageCurator';

interface YearInMotionModalProps {
  isOpen: boolean;
  onClose: () => void;
  index: TimelineSummaryIndex | null;
  favoriteDayIds: string[];
  units: UnitSystem;
  accentTheme: AccentThemeId;
  mapStyle: MapStyleId;
  getTrip: (tripId: string, viewMode: TimelineViewMode) => Promise<Trip | null>;
  onNotify: (kind: 'success' | 'info' | 'error', title: string, desc?: string) => void;
}

type MontageAspect = '9:16' | '16:9';

interface LoadedChapterData {
  chapter: CuratedMontageChapter;
  trip: Trip;
  bounds: { minX: number; maxX: number; minY: number; maxY: number };
}

function lngToMercX(lng: number): number {
  return (lng + 180) / 360;
}

function latToMercY(lat: number): number {
  const c = clamp(lat, -85.05112878, 85.05112878);
  const sin = Math.sin((c * Math.PI) / 180);
  return 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI);
}

function computeMercBoundsFromTrips(trips: Trip[]): {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
} {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const trip of trips) {
    for (const wp of trip.waypoints) {
      const mx = lngToMercX(wp.lng);
      const my = latToMercY(wp.lat);
      if (mx < minX) minX = mx;
      if (mx > maxX) maxX = mx;
      if (my < minY) minY = my;
      if (my > maxY) maxY = my;
    }
  }

  if (!Number.isFinite(minX)) {
    return { minX: 0.538, maxX: 0.542, minY: 0.337, maxY: 0.341 };
  }
  const minSpan = 0.00018;
  if (maxX - minX < minSpan) {
    const mid = (minX + maxX) / 2;
    minX = mid - minSpan / 2;
    maxX = mid + minSpan / 2;
  }
  if (maxY - minY < minSpan) {
    const mid = (minY + maxY) / 2;
    minY = mid - minSpan / 2;
    maxY = mid + minSpan / 2;
  }
  const padX = (maxX - minX) * 0.16;
  const padY = (maxY - minY) * 0.18;
  return {
    minX: minX - padX,
    maxX: maxX + padX,
    minY: minY - padY,
    maxY: maxY + padY,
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

function easeInOutCubic(t: number): number {
  const u = clamp(t, 0, 1);
  return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
}

function renderMontageCanvasFrame(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  plan: MontagePlan,
  chapters: LoadedChapterData[],
  combinedBounds: { minX: number; maxX: number; minY: number; maxY: number },
  tileBitmapCache: Map<string, ImageBitmap>,
  elapsedSec: number,
  units: UnitSystem,
  accentPrimary: string
): { activeChapter: LoadedChapterData | null; isFinale: boolean } {
  const s = Math.min(w, h) / 720;
  const isFinale = elapsedSec >= plan.finaleStartSec || chapters.length === 0;

  // Deep obsidian editorial sky canvas
  const bgGrad = ctx.createLinearGradient(0, 0, 0, h);
  bgGrad.addColorStop(0, '#050810');
  bgGrad.addColorStop(0.5, '#09101E');
  bgGrad.addColorStop(1, '#05070D');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, w, h);

  // Subtle architectural cartographic grid backdrop
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.06)';
  ctx.lineWidth = Math.max(1, s);
  const gridStep = Math.round(64 * s);
  ctx.beginPath();
  for (let gx = gridStep; gx < w; gx += gridStep) {
    ctx.moveTo(gx, 0);
    ctx.lineTo(gx, h);
  }
  for (let gy = gridStep; gy < h; gy += gridStep) {
    ctx.moveTo(0, gy);
    ctx.lineTo(w, gy);
  }
  ctx.stroke();

  let activeChapter: LoadedChapterData | null = null;
  let chapterLocalT = 0;

  if (!isFinale) {
    for (let i = 0; i < chapters.length; i++) {
      const c = chapters[i];
      if (elapsedSec <= c.chapter.endSec || i === chapters.length - 1) {
        activeChapter = c;
        const span = Math.max(0.05, c.chapter.endSec - c.chapter.startSec);
        chapterLocalT = clamp((elapsedSec - c.chapter.startSec) / span, 0, 1);
        break;
      }
    }
  }

  const targetBounds = isFinale
    ? combinedBounds
    : activeChapter?.bounds ?? combinedBounds;

  // Fit Web Mercator bounds into viewport preserving exact aspect ratio
  const rawSpanX = Math.max(1e-7, targetBounds.maxX - targetBounds.minX);
  const rawSpanY = Math.max(1e-7, targetBounds.maxY - targetBounds.minY);
  const viewportAspect = w / Math.max(1, h);
  const boundsAspect = rawSpanX / rawSpanY;

  let fitMinX = targetBounds.minX;
  let fitMaxX = targetBounds.maxX;
  let fitMinY = targetBounds.minY;
  let fitMaxY = targetBounds.maxY;
  if (boundsAspect < viewportAspect) {
    const newSpanX = rawSpanY * viewportAspect;
    const extra = (newSpanX - rawSpanX) / 2;
    fitMinX -= extra;
    fitMaxX += extra;
  } else {
    const newSpanY = rawSpanX / viewportAspect;
    const extra = (newSpanY - rawSpanY) / 2;
    fitMinY -= extra;
    fitMaxY += extra;
  }

  const spanX = Math.max(1e-7, fitMaxX - fitMinX);
  const spanY = Math.max(1e-7, fitMaxY - fitMinY);
  const project = (lng: number, lat: number): [number, number] => [
    ((lngToMercX(lng) - fitMinX) / spanX) * w,
    ((latToMercY(lat) - fitMinY) / spanY) * h,
  ];

  // Camera choreography: eased zoom + gentle bearing sweep per chapter, smooth pull-out on Finale
  const finaleT = isFinale
    ? clamp((elapsedSec - plan.finaleStartSec) / Math.max(0.1, plan.finaleDurationSec), 0, 1)
    : 0;
  const camZoom = isFinale
    ? 1.12 - easeInOutCubic(finaleT) * 0.16
    : 0.92 + easeInOutCubic(chapterLocalT) * 0.14;
  const chapterIndex = activeChapter ? chapters.indexOf(activeChapter) : 0;
  const sweepDir = chapterIndex % 2 === 0 ? 1 : -1;
  const camAngleRad = isFinale
    ? ((1 - easeInOutCubic(finaleT)) * 0.04)
    : ((easeInOutCubic(chapterLocalT) - 0.5) * 0.12 * sweepDir);

  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.rotate(camAngleRad);
  ctx.scale(camZoom, camZoom);
  ctx.translate(-w / 2, -h / 2);

  // Composite any pre-warmed cached dark map tiles beneath the glowing routes
  if (tileBitmapCache.size > 0) {
    const z = 12;
    const n = Math.pow(2, z);
    ctx.save();
    ctx.globalAlpha = 0.42;
    for (const [key, bmp] of tileBitmapCache.entries()) {
      const [tzStr, txStr, tyStr] = key.split('/');
      const tz = Number(tzStr);
      const tx = Number(txStr);
      const ty = Number(tyStr);
      if (tz !== z) continue;
      const tMinX = tx / n;
      const tMaxX = (tx + 1) / n;
      const tMinY = ty / n;
      const tMaxY = (ty + 1) / n;
      if (tMaxX < fitMinX || tMinX > fitMaxX || tMaxY < fitMinY || tMinY > fitMaxY) {
        continue;
      }
      const dx = ((tMinX - fitMinX) / spanX) * w;
      const dy = ((tMinY - fitMinY) / spanY) * h;
      const dw = ((tMaxX - tMinX) / spanX) * w;
      const dh = ((tMaxY - tMinY) / spanY) * h;
      ctx.drawImage(bmp, dx, dy, dw + 1, dh + 1);
    }
    ctx.restore();
  }

  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (isFinale) {
    // 6-second Woven Skyline Finale: render ALL curated chapter routes glowing simultaneously
    const reveal = easeInOutCubic(clamp(finaleT * 1.6, 0, 1));
    for (let cIdx = 0; cIdx < chapters.length; cIdx++) {
      const ch = chapters[cIdx];
      const wps = ch.trip.waypoints;
      if (wps.length < 2) continue;
      const stride = Math.max(1, Math.floor(wps.length / 180));
      const maxI = Math.max(2, Math.floor(wps.length * reveal));

      // Ambient woven bloom pass
      ctx.save();
      ctx.globalAlpha = 0.24;
      ctx.lineWidth = 7.5 * s;
      for (let i = 0; i < maxI - stride; i += stride) {
        const a = wps[i];
        const b = wps[Math.min(maxI - 1, i + stride)];
        if (a.mode === 'STILL') continue;
        const [x0, y0] = project(a.lng, a.lat);
        const [x1, y1] = project(b.lng, b.lat);
        ctx.strokeStyle = MODE_COLORS[a.mode];
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
      }
      ctx.restore();

      // Core glowing silk thread pass
      ctx.save();
      ctx.globalAlpha = 0.88;
      ctx.lineWidth = 2.4 * s;
      for (let i = 0; i < maxI - stride; i += stride) {
        const a = wps[i];
        const b = wps[Math.min(maxI - 1, i + stride)];
        if (a.mode === 'STILL') continue;
        const [x0, y0] = project(a.lng, a.lat);
        const [x1, y1] = project(b.lng, b.lat);
        ctx.strokeStyle = MODE_COLORS[a.mode];
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
      }
      ctx.restore();
    }
  } else if (activeChapter) {
    // Active 3.5s hyperlapse chapter fly-through
    const wps = activeChapter.trip.waypoints;
    if (wps.length >= 2) {
      const stride = Math.max(1, Math.floor(wps.length / 260));
      // Subtle full-day ghost corridor preview
      ctx.save();
      ctx.strokeStyle = 'rgba(226, 232, 240, 0.14)';
      ctx.lineWidth = 2.5 * s;
      ctx.beginPath();
      for (let i = 0; i < wps.length; i += stride) {
        const [px, py] = project(wps[i].lng, wps[i].lat);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
      ctx.restore();

      // Progressive hyperlapse ribbon reveal
      const travelU = easeInOutCubic(clamp(chapterLocalT * 1.06, 0, 1));
      const headFloat = travelU * (wps.length - 1);
      const headIdx = Math.min(wps.length - 1, Math.floor(headFloat));

      // Glow pass
      ctx.save();
      ctx.globalAlpha = 0.34;
      ctx.lineWidth = 11 * s;
      for (let i = 0; i < headIdx; i += stride) {
        const a = wps[i];
        const b = wps[Math.min(headIdx, i + stride)];
        const [x0, y0] = project(a.lng, a.lat);
        const [x1, y1] = project(b.lng, b.lat);
        ctx.strokeStyle = MODE_COLORS[a.mode];
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
      }
      ctx.restore();

      // Core vivid mode-colored ribbon
      ctx.save();
      ctx.globalAlpha = 0.96;
      ctx.lineWidth = 4 * s;
      for (let i = 0; i < headIdx; i += stride) {
        const a = wps[i];
        const b = wps[Math.min(headIdx, i + stride)];
        const [x0, y0] = project(a.lng, a.lat);
        const [x1, y1] = project(b.lng, b.lat);
        ctx.strokeStyle = MODE_COLORS[a.mode];
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
      }
      ctx.restore();

      // Glowing comet head puck
      const headWp = wps[headIdx];
      const [hx, hy] = project(headWp.lng, headWp.lat);
      ctx.fillStyle = `${accentPrimary}44`;
      ctx.beginPath();
      ctx.arc(hx, hy, 16 * s, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(hx, hy, 6 * s, 0, Math.PI * 2);
      ctx.fill();

      // Stop beacons for visited landmarks
      for (const v of activeChapter.trip.visits.slice(0, 6)) {
        const [vx, vy] = project(v.lng, v.lat);
        ctx.fillStyle = 'rgba(16, 185, 129, 0.25)';
        ctx.beginPath();
        ctx.arc(vx, vy, 9 * s, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#34d399';
        ctx.beginPath();
        ctx.arc(vx, vy, 3.5 * s, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  ctx.restore(); // End camera transform

  // Top & Bottom Cinematic Editorial Vignettes
  const topVig = ctx.createLinearGradient(0, 0, 0, 220 * s);
  topVig.addColorStop(0, 'rgba(5, 8, 16, 0.92)');
  topVig.addColorStop(0.6, 'rgba(5, 8, 16, 0.48)');
  topVig.addColorStop(1, 'rgba(5, 8, 16, 0)');
  ctx.fillStyle = topVig;
  ctx.fillRect(0, 0, w, 220 * s);

  const botVig = ctx.createLinearGradient(0, h - 280 * s, 0, h);
  botVig.addColorStop(0, 'rgba(5, 8, 16, 0)');
  botVig.addColorStop(0.45, 'rgba(5, 8, 16, 0.65)');
  botVig.addColorStop(1, 'rgba(5, 8, 16, 0.96)');
  ctx.fillStyle = botVig;
  ctx.fillRect(0, h - 280 * s, w, 280 * s);

  const padX = Math.round(36 * s);

  // Kinetic Date Flip Header (`JAN 14 → OCT 26` + live chapter date flip)
  const topY = Math.round(42 * s);
  ctx.fillStyle = accentPrimary;
  drawRoundedRect(ctx, padX, topY + 6 * s, 24 * s, 4 * s, 2 * s);
  ctx.fill();

  ctx.font = `600 ${Math.round(15 * s)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  ctx.fillStyle = '#94a3b8';
  ctx.textBaseline = 'middle';
  ctx.fillText(
    `YEAR IN MOTION · ${plan.timeframeLabel}  (${plan.dateRangeLabel})`,
    padX + 34 * s,
    topY + 8 * s
  );

  // Live Kinetic Date Flip Badge & Destination Caption
  if (!isFinale && activeChapter) {
    const flipIn = easeInOutCubic(clamp(chapterLocalT / 0.16, 0, 1));
    const liftY = (1 - flipIn) * 18 * s;

    ctx.save();
    ctx.globalAlpha = flipIn;
    ctx.font = `700 ${Math.round(44 * s)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    ctx.fillStyle = '#f8fafc';
    ctx.textBaseline = 'top';
    ctx.fillText(activeChapter.chapter.dateShort, padX, topY + 26 * s + liftY);

    const dateW = ctx.measureText(activeChapter.chapter.dateShort).width;
    const tagTxt = `CH ${String(chapterIndex + 1).padStart(2, '0')}/${String(chapters.length).padStart(2, '0')}`;
    ctx.font = `600 ${Math.round(14 * s)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    const tagW = ctx.measureText(tagTxt).width + 18 * s;
    drawRoundedRect(ctx, padX + dateW + 14 * s, topY + 34 * s + liftY, tagW, 26 * s, 7 * s);
    ctx.fillStyle = `${accentPrimary}26`;
    ctx.fill();
    ctx.strokeStyle = `${accentPrimary}77`;
    ctx.lineWidth = Math.max(1, s);
    ctx.stroke();
    ctx.fillStyle = accentPrimary;
    ctx.textBaseline = 'middle';
    ctx.fillText(tagTxt, padX + dateW + 23 * s, topY + 47 * s + liftY);

    ctx.font = `600 ${Math.round(22 * s)}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
    ctx.fillStyle = '#e2e8f0';
    ctx.textBaseline = 'top';
    const rawCap = activeChapter.chapter.caption || activeChapter.chapter.title;
    const cap = rawCap.length > 42 ? `${rawCap.slice(0, 41)}…` : rawCap;
    ctx.fillText(cap, padX, topY + 78 * s + liftY);
    ctx.restore();
  }

  // Rolling Odometer & Finale Architectural Summary Card
  const odoMeters = sampleRollingOdometerMeters(plan, elapsedSec);

  if (isFinale) {
    const cardReveal = easeInOutCubic(clamp(finaleT * 2.1, 0, 1));
    ctx.save();
    ctx.globalAlpha = cardReveal;
    const cardW = Math.min(w - padX * 2, Math.round(620 * s));
    const cardH = Math.round(230 * s);
    const cardX = (w - cardW) / 2;
    const cardY = h - cardH - Math.round(64 * s) + (1 - cardReveal) * 24 * s;

    drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 20 * s);
    ctx.fillStyle = 'rgba(8, 12, 22, 0.90)';
    ctx.fill();
    ctx.strokeStyle = `${accentPrimary}66`;
    ctx.lineWidth = Math.max(1.2, 1.6 * s);
    ctx.stroke();

    const ix = cardX + 26 * s;
    ctx.font = `600 ${Math.round(13 * s)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    ctx.fillStyle = accentPrimary;
    ctx.textBaseline = 'top';
    ctx.fillText(`WOVEN SKYLINE ARCHIVE · ${plan.timeframeLabel}`, ix, cardY + 22 * s);

    ctx.font = `700 ${Math.round(34 * s)}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
    ctx.fillStyle = '#ffffff';
    ctx.fillText(plan.dateRangeLabel, ix, cardY + 42 * s);

    // 4 Architectural Summary KPIs
    const colW = (cardW - 52 * s) / 4;
    const kpiY = cardY + 104 * s;
    const topModeName = plan.topModes[0] ? MODE_LABELS[plan.topModes[0].mode] : 'Mixed';
    const kpis = [
      { label: 'TOTAL DISTANCE', value: formatDistance(plan.totalTimeframeDistanceM, units) },
      { label: 'ACTIVE HOURS', value: formatHours(plan.totalActiveDurationMs) },
      { label: 'TOP MODE', value: topModeName },
      { label: 'PLACES VISITED', value: String(plan.totalVisitedPlaces) },
    ];
    for (let i = 0; i < kpis.length; i++) {
      const kx = ix + i * colW;
      ctx.font = `600 ${Math.round(10.5 * s)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.fillStyle = '#94a3b8';
      ctx.fillText(kpis[i].label, kx, kpiY);
      ctx.font = `700 ${Math.round(20 * s)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.fillStyle = '#f8fafc';
      ctx.fillText(kpis[i].value, kx, kpiY + 20 * s);
    }

    // Top mode color spectrum bar
    const barY = cardY + cardH - 34 * s;
    const barW = cardW - 52 * s;
    drawRoundedRect(ctx, ix, barY, barW, 8 * s, 4 * s);
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.fill();
    const totalTopM = Math.max(
      1,
      plan.topModes.slice(0, 4).reduce((sum, m) => sum + m.distanceM, 0)
    );
    let segX = ix;
    for (const m of plan.topModes.slice(0, 4)) {
      const sw = Math.max(6 * s, (m.distanceM / totalTopM) * barW);
      ctx.fillStyle = MODE_COLORS[m.mode];
      ctx.fillRect(segX, barY, Math.min(sw, ix + barW - segX), 8 * s);
      segX += sw;
    }

    ctx.restore();
  } else {
    // Live Rolling Odometer Card during active chapter fly-throughs
    const barW = Math.min(w - padX * 2, Math.round(560 * s));
    const barH = Math.round(108 * s);
    const barX = padX;
    const barY = h - barH - Math.round(52 * s);

    drawRoundedRect(ctx, barX, barY, barW, barH, 16 * s);
    ctx.fillStyle = 'rgba(8, 12, 22, 0.86)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
    ctx.lineWidth = Math.max(1, 1.3 * s);
    ctx.stroke();

    ctx.font = `600 ${Math.round(11 * s)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    ctx.fillStyle = '#94a3b8';
    ctx.textBaseline = 'top';
    ctx.fillText('ROLLING ODOMETER', barX + 20 * s, barY + 16 * s);

    ctx.font = `700 ${Math.round(34 * s)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    ctx.fillStyle = '#ffffff';
    ctx.fillText(formatDistance(odoMeters, units), barX + 20 * s, barY + 34 * s);

    if (activeChapter) {
      ctx.textAlign = 'right';
      ctx.font = `600 ${Math.round(13 * s)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.fillStyle = accentPrimary;
      ctx.fillText(
        `+${formatDistance(activeChapter.chapter.distanceM, units)}`,
        barX + barW - 20 * s,
        barY + 20 * s
      );
      ctx.font = `500 ${Math.round(12 * s)}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
      ctx.fillStyle = '#cbd5e1';
      const modesTxt = activeChapter.chapter.modes
        .filter((m) => m !== 'STILL')
        .slice(0, 3)
        .map((m) => MODE_LABELS[m])
        .join(' · ');
      ctx.fillText(modesTxt || 'Journey', barX + barW - 20 * s, barY + 46 * s);
      ctx.textAlign = 'left';
    }

    // 60s master timeline progress strip
    const trackX = barX + 20 * s;
    const trackY = barY + barH - 18 * s;
    const trackW = barW - 40 * s;
    drawRoundedRect(ctx, trackX, trackY, trackW, 5 * s, 2.5 * s);
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.fill();
    drawRoundedRect(
      ctx,
      trackX,
      trackY,
      Math.max(6 * s, trackW * clamp(elapsedSec / plan.totalRuntimeSec, 0, 1)),
      5 * s,
      2.5 * s
    );
    ctx.fillStyle = accentPrimary;
    ctx.fill();
  }

  // v3.4.0: All Year-in-Motion montages are 100% watermark-free.
  return { activeChapter, isFinale };
}

export function YearInMotionModal({
  isOpen,
  onClose,
  index,
  favoriteDayIds,
  units,
  accentTheme,
  mapStyle,
  getTrip,
  onNotify,
}: YearInMotionModalProps) {
  const accent = ACCENT_THEMES[accentTheme];
  const days = useMemo(() => index?.days ?? [], [index]);
  const timeframes = useMemo(() => listAvailableMontageTimeframes(days), [days]);

  const [selectedTimeframe, setSelectedTimeframe] = useState<MontageTimeframe>(() =>
    timeframes.years[0]
      ? { kind: 'YEAR', year: timeframes.years[0] }
      : { kind: 'ALL_TIME' }
  );
  const [aspect, setAspect] = useState<MontageAspect>('9:16');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [audioMuted, setAudioMuted] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [stageLabel, setStageLabel] = useState('Select a timeframe to curate');
  const [stagePercent, setStagePercent] = useState(0);
  const [isPreparing, setIsPreparing] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [exportPercent, setExportPercent] = useState(0);
  const [loadedChapters, setLoadedChapters] = useState<LoadedChapterData[]>([]);
  const [combinedBounds, setCombinedBounds] = useState({
    minX: 0.538,
    maxX: 0.542,
    minY: 0.337,
    maxY: 0.341,
  });

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const tileBitmapsRef = useRef<Map<string, ImageBitmap>>(new Map());
  const exportAbortRef = useRef<AbortController | null>(null);
  const elapsedRef = useRef(0);

  const favoriteSet = useMemo(() => new Set(favoriteDayIds), [favoriteDayIds]);

  const plan = useMemo(
    () => curateMontagePlan(days, selectedTimeframe, favoriteSet),
    [days, selectedTimeframe, favoriteSet]
  );

  // Sync selectedTimeframe cleanly whenever loaded timeline years/months change
  useEffect(() => {
    if (
      selectedTimeframe.kind === 'YEAR' &&
      !timeframes.years.includes(selectedTimeframe.year)
    ) {
      setSelectedTimeframe(
        timeframes.years[0]
          ? { kind: 'YEAR', year: timeframes.years[0] }
          : { kind: 'ALL_TIME' }
      );
    } else if (
      selectedTimeframe.kind === 'MONTH' &&
      !timeframes.months.includes(selectedTimeframe.yearMonth)
    ) {
      setSelectedTimeframe(
        timeframes.years[0]
          ? { kind: 'YEAR', year: timeframes.years[0] }
          : { kind: 'ALL_TIME' }
      );
    }
  }, [timeframes, selectedTimeframe]);

  // Cleanup tiles & audio when modal closes
  useEffect(() => {
    if (!isOpen) {
      setIsPlaying(false);
      setIsFullscreen(false);
      exportAbortRef.current?.abort();
      updateSpatialFoleyTelemetry({
        isPlaying: false,
        speedKmh: 0,
        mode: 'STILL',
        force: true,
      });
      return;
    }
    return () => {
      exportAbortRef.current?.abort();
      updateSpatialFoleyTelemetry({
        isPlaying: false,
        speedKmh: 0,
        mode: 'STILL',
        force: true,
      });
    };
  }, [isOpen]);

  // Dispose cached ImageBitmaps on unmount
  useEffect(() => {
    const bitmaps = tileBitmapsRef.current;
    return () => {
      for (const bmp of bitmaps.values()) {
        bmp.close();
      }
      bitmaps.clear();
    };
  }, []);

  // Load full Trip geometries + pre-warm z=11, 12, 13 tiles whenever plan changes
  useEffect(() => {
    if (!isOpen || plan.chapters.length === 0) {
      setLoadedChapters([]);
      return;
    }

    const abort = new AbortController();
    let cancelled = false;

    const prepare = async () => {
      setIsPreparing(true);
      setIsPlaying(false);
      setElapsedSec(0);
      elapsedRef.current = 0;
      setStagePercent(6);
      setStageLabel(`Loading ${plan.chapters.length} signature chapters...`);

      const loaded: LoadedChapterData[] = [];
      for (let i = 0; i < plan.chapters.length; i++) {
        if (cancelled) return;
        const ch = plan.chapters[i];
        const trip = await getTrip(ch.tripId, 'DAY');
        if (trip && trip.waypoints.length >= 2) {
          loaded.push({
            chapter: ch,
            trip,
            bounds: computeMercBoundsFromTrips([trip]),
          });
        }
        setStagePercent(Math.round(8 + ((i + 1) / plan.chapters.length) * 32));
      }

      if (cancelled) return;
      const trips = loaded.map((l) => l.trip);
      setCombinedBounds(computeMercBoundsFromTrips(trips));
      setLoadedChapters(loaded);

      // Pre-warm z=11, 12, 13 corridor tiles into chronomap-tiles-v2
      await prewarmMontageChapterTiles(
        trips,
        mapStyle,
        (pct, label) => {
          if (!cancelled) {
            setStagePercent(40 + Math.round(pct * 0.52));
            setStageLabel(label);
          }
        },
        { signal: abort.signal, timeoutMs: 4500 }
      );

      // Hydrate a lightweight set of z=12 dark basemap bitmaps from CacheStorage for backdrop
      if (!cancelled && typeof window !== 'undefined' && 'caches' in window && typeof createImageBitmap === 'function') {
        try {
          const cache = await window.caches.open(TILE_CACHE_NAME);
          const wanted = new Set<string>();
          for (const item of loaded) {
            const [[wLng, sLat], [eLng, nLat]] = item.trip.bounds;
            const cLat = (sLat + nLat) / 2;
            const cLng = (wLng + eLng) / 2;
            const t = lngLatToTile(cLng, cLat, 12);
            for (let dx = -1; dx <= 1; dx++) {
              for (let dy = -1; dy <= 1; dy++) {
                wanted.add(`12/${t.x + dx}/${t.y + dy}`);
              }
            }
          }
          let count = 0;
          for (const key of wanted) {
            if (cancelled || count >= 24) break;
            if (tileBitmapsRef.current.has(key)) continue;
            const [z, x, y] = key.split('/');
            const url = `https://basemaps.cartocdn.com/dark_nolabels/${z}/${x}/${y}@2x.png`;
            const hit = await cache.match(url);
            if (hit) {
              const blob = await hit.blob();
              const bmp = await createImageBitmap(blob);
              tileBitmapsRef.current.set(key, bmp);
              count += 1;
            }
          }
        } catch {
          // Vector grid backdrop remains razor-sharp if offline
        }
      }

      if (!cancelled) {
        setStagePercent(100);
        setStageLabel(`${loaded.length} chapters staged · 60s ready`);
        setIsPreparing(false);
      }
    };

    void prepare();

    return () => {
      cancelled = true;
      abort.abort();
    };
  }, [isOpen, plan, getTrip, mapStyle]);

  // 60fps interactive preview playback loop
  useEffect(() => {
    if (!isOpen || isExporting) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const previewW = aspect === '9:16' ? 540 : 960;
    const previewH = aspect === '9:16' ? 960 : 540;
    if (canvas.width !== previewW || canvas.height !== previewH) {
      canvas.width = previewW;
      canvas.height = previewH;
    }

    let rafId: number | null = null;
    let lastTs = performance.now();

    const drawOnce = (tSec: number) => {
      const { activeChapter, isFinale } = renderMontageCanvasFrame(
        ctx,
        previewW,
        previewH,
        plan,
        loadedChapters,
        combinedBounds,
        tileBitmapsRef.current,
        tSec,
        units,
        accent.primary
      );
      if (isPlaying && !audioMuted) {
        const mode = isFinale
          ? 'FLYING'
          : activeChapter?.chapter.modes.find((m) => m !== 'STILL') ?? 'TRANSIT';
        updateSpatialFoleyTelemetry({
          isPlaying: true,
          mode,
          speedKmh: isFinale ? 180 : 68,
          effectiveMultiplier: 4,
        });
      }
    };

    drawOnce(elapsedRef.current);

    if (!isPlaying) {
      updateSpatialFoleyTelemetry({
        isPlaying: false,
        speedKmh: 0,
        mode: 'STILL',
        force: true,
      });
      return;
    }

    const tick = (now: number) => {
      if (document.visibilityState === 'hidden') {
        lastTs = now;
        rafId = window.requestAnimationFrame(tick);
        return;
      }
      const dtSec = clamp((now - lastTs) / 1000, 0, 0.1);
      lastTs = now;
      let next = elapsedRef.current + dtSec;
      if (next >= plan.totalRuntimeSec) {
        next = plan.totalRuntimeSec;
        elapsedRef.current = next;
        setElapsedSec(next);
        drawOnce(next);
        setIsPlaying(false);
        return;
      }
      elapsedRef.current = next;
      setElapsedSec(next);
      drawOnce(next);
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [
    isOpen,
    isPlaying,
    isExporting,
    aspect,
    plan,
    loadedChapters,
    combinedBounds,
    units,
    accent.primary,
    audioMuted,
  ]);

  // Instant canvas redraw when user scrubs slider or clicks a chapter while paused
  useEffect(() => {
    if (!isOpen || isPlaying || isExporting) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const previewW = aspect === '9:16' ? 540 : 960;
    const previewH = aspect === '9:16' ? 960 : 540;
    if (canvas.width !== previewW || canvas.height !== previewH) {
      canvas.width = previewW;
      canvas.height = previewH;
    }
    renderMontageCanvasFrame(
      ctx,
      previewW,
      previewH,
      plan,
      loadedChapters,
      combinedBounds,
      tileBitmapsRef.current,
      elapsedSec,
      units,
      accent.primary
    );
  }, [
    isOpen,
    isPlaying,
    isExporting,
    elapsedSec,
    aspect,
    plan,
    loadedChapters,
    combinedBounds,
    units,
    accent.primary,
  ]);

  // Export 9:16 or 16:9 60s Montage Reel (with synchronized Spatial Foley audio bus)
  const handleExportMontage = useCallback(async () => {
    if (isExporting || loadedChapters.length === 0) return;
    if (typeof MediaRecorder === 'undefined') {
      onNotify('error', 'Export unavailable', 'MediaRecorder is not supported on this device.');
      return;
    }

    const abort = new AbortController();
    exportAbortRef.current = abort;
    setIsPlaying(false);
    setIsExporting(true);
    setExportPercent(1);

    const outW = aspect === '9:16' ? 720 : 1280;
    const outH = aspect === '9:16' ? 1280 : 720;
    const fps = 30;
    const totalFrames = Math.round(plan.totalRuntimeSec * fps);

    const outCanvas = document.createElement('canvas');
    outCanvas.width = outW;
    outCanvas.height = outH;
    const ctx = outCanvas.getContext('2d', { alpha: false });
    if (!ctx || typeof outCanvas.captureStream !== 'function') {
      setIsExporting(false);
      onNotify('error', 'Canvas capture unavailable', 'Unable to initialize montage encoder.');
      return;
    }

    const mimeCandidates = [
      'video/mp4;codecs=avc1',
      'video/webm;codecs=vp9',
      'video/webm;codecs=vp8',
      'video/webm',
    ];
    const mimeType =
      mimeCandidates.find(
        (m) => typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(m)
      ) ?? '';
    const isMp4 = mimeType.includes('mp4');

    const canvasStream = outCanvas.captureStream(0);
    const videoTrack = canvasStream.getVideoTracks()[0] as
      | (MediaStreamTrack & { requestFrame?: () => void })
      | undefined;

    const foleyAudio =
      !audioMuted && spatialFoleyEngine.isFoleyActive()
        ? getAudioStream()
        : null;
    const audioTracks = foleyAudio?.getAudioTracks() ?? [];
    let stream: MediaStream =
      audioTracks.length > 0 && typeof MediaStream !== 'undefined'
        ? new MediaStream([...canvasStream.getTracks(), ...audioTracks])
        : canvasStream;

    const recOptions: MediaRecorderOptions = mimeType
      ? { mimeType, videoBitsPerSecond: 6_000_000 }
      : { videoBitsPerSecond: 6_000_000 };

    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(stream, recOptions);
    } catch {
      stream = canvasStream;
      try {
        recorder = new MediaRecorder(stream, recOptions);
      } catch {
        recorder = new MediaRecorder(stream);
      }
    }

    const chunks: BlobPart[] = [];
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };
    const stoppedPromise = new Promise<Blob>((resolve, reject) => {
      let settled = false;
      const done = (fn: () => void) => {
        if (settled) return;
        settled = true;
        fn();
      };
      recorder.onstop = () =>
        done(() =>
          resolve(
            new Blob(chunks, {
              type: recorder.mimeType || mimeType || (isMp4 ? 'video/mp4' : 'video/webm'),
            })
          )
        );
      recorder.onerror = () =>
        done(() => reject(new Error('Montage video encoder failed.')));
    });

    recorder.start(250);

    try {
      for (let i = 0; i < totalFrames; i++) {
        if (abort.signal.aborted) break;
        const tSec = (i / Math.max(1, totalFrames - 1)) * plan.totalRuntimeSec;
        const { activeChapter, isFinale } = renderMontageCanvasFrame(
          ctx,
          outW,
          outH,
          plan,
          loadedChapters,
          combinedBounds,
          tileBitmapsRef.current,
          tSec,
          units,
          accent.primary
        );
        if (audioTracks.length > 0) {
          const mode = isFinale
            ? 'FLYING'
            : activeChapter?.chapter.modes.find((m) => m !== 'STILL') ?? 'TRANSIT';
          updateSpatialFoleyTelemetry({
            isPlaying: true,
            mode,
            speedKmh: isFinale ? 180 : 68,
            effectiveMultiplier: 4,
            renderMonitorSilent: true,
          });
        }
        videoTrack?.requestFrame?.();

        if (i % 15 === 0 || i === totalFrames - 1) {
          setExportPercent(Math.round(((i + 1) / totalFrames) * 98));
          await new Promise<void>((r) => window.setTimeout(r, 8));
        }
      }

      if (recorder.state !== 'inactive') recorder.stop();
      const blob = await Promise.race([
        stoppedPromise,
        new Promise<never>((_, reject) =>
          window.setTimeout(
            () => reject(new Error('Montage encoder timed out while finalizing.')),
            8000
          )
        ),
      ]);

      if (abort.signal.aborted) {
        onNotify('info', 'Export cancelled', 'Year-in-Motion export was stopped.');
        return;
      }

      if (!blob || blob.size === 0) {
        throw new Error('Encoded montage was empty (0 bytes). Try again or switch aspect ratio.');
      }

      const ext = isMp4 ? 'mp4' : 'webm';
      const slug = plan.timeframeLabel.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      const fileName = `chronomap-year-in-motion-${slug}-${aspect.replace(':', 'x')}.${ext}`;

      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        const file = new File([blob], fileName, { type: blob.type });
        if (typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })) {
          try {
            await navigator.share({
              title: `ChronoMap Year-in-Motion · ${plan.timeframeLabel}`,
              text: `${plan.timeframeLabel} (${formatDistance(plan.totalTimeframeDistanceM, units)})`,
              files: [file],
            });
            onNotify('success', 'Montage reel shared', fileName);
            return;
          } catch (err) {
            if (err instanceof Error && err.name === 'AbortError') return;
          }
        }
      }

      const url = URL.createObjectURL(blob);
      try {
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(url), 5000);
      }
      onNotify('success', 'Year-in-Motion exported', `${fileName} (${aspect})`);
    } catch (err) {
      onNotify(
        'error',
        'Montage export failed',
        err instanceof Error ? err.message : 'Unable to encode montage video.'
      );
    } finally {
      for (const track of canvasStream.getVideoTracks()) {
        track.stop();
      }
      updateSpatialFoleyTelemetry({
        isPlaying: false,
        speedKmh: 0,
        mode: 'STILL',
        force: true,
        renderMonitorSilent: false,
      });
      setIsExporting(false);
      setExportPercent(0);
      exportAbortRef.current = null;
    }
  }, [
    isExporting,
    loadedChapters,
    aspect,
    plan,
    combinedBounds,
    units,
    accent.primary,
    audioMuted,
    onNotify,
  ]);

  if (!isOpen) return null;

  return (
    <div
      className={`fixed inset-0 z-50 flex items-center justify-center bg-black/80 animate-scrim-in ${
        isFullscreen ? 'p-0' : 'p-2.5 sm:p-5'
      }`}
      onClick={isExporting ? undefined : onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Year-in-Motion 60s Hyperlapse Montage"
    >
      <div
        className={`flex flex-col obsidian-sheet overflow-hidden animate-sheet-up ${
          isFullscreen
            ? 'w-full h-full rounded-none'
            : 'w-full max-w-4xl max-h-[92vh] rounded-[20px]'
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className={`px-4 py-3 border-b border-white/[0.08] flex items-center justify-between gap-2 ${
            isFullscreen ? 'safe-top-hud' : ''
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <Film className="w-4 h-4 text-[#8B92A0] shrink-0" strokeWidth={ICON_STROKE_WIDTH} />
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-[#F4F5F7] truncate">
                Year in Motion
              </h2>
              <p className="text-[11px] font-mono tabular-nums text-[#8B92A0] truncate">
                {plan.chapters.length} chapters · {plan.dateRangeLabel} ·{' '}
                {formatDistance(plan.totalTimeframeDistanceM, units)}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => setIsFullscreen((v) => !v)}
              className="w-9 h-9 rounded-[10px] flex items-center justify-center text-[#9CA3AF] hover:text-[#F4F5F7] hover:bg-[#21252C] transition-colors"
              title={isFullscreen ? 'Exit fullscreen' : 'Play fullscreen'}
              aria-label={isFullscreen ? 'Exit fullscreen' : 'Play fullscreen'}
            >
              {isFullscreen ? (
                <Minimize2 className="w-4 h-4" strokeWidth={ICON_STROKE_WIDTH} />
              ) : (
                <Maximize2 className="w-4 h-4" strokeWidth={ICON_STROKE_WIDTH} />
              )}
            </button>
            <button
              type="button"
              disabled={isExporting}
              onClick={onClose}
              className="w-9 h-9 -mr-1 rounded-[10px] flex items-center justify-center text-[#9CA3AF] hover:text-[#F4F5F7] hover:bg-[#21252C] transition-colors disabled:opacity-40"
              aria-label="Close Year-in-Motion modal"
            >
              <X className="w-4 h-4" strokeWidth={ICON_STROKE_WIDTH} />
            </button>
          </div>
        </div>

        {/* Body */}
        <div
          className={`flex-1 overflow-y-auto obsidian-scroll p-3.5 sm:p-4 grid grid-cols-1 lg:grid-cols-[1fr_290px] gap-4 ${
            isFullscreen ? 'safe-bottom-dock' : ''
          }`}
        >
          {/* Left: Live Kinetic Montage Player */}
          <div className="flex flex-col gap-3 min-w-0">
            <div className="relative rounded-xl overflow-hidden border border-white/[0.1] bg-[#050810] flex items-center justify-center min-h-[300px] max-h-[60vh]">
              <canvas
                ref={canvasRef}
                className={`${
                  aspect === '9:16'
                    ? 'h-[52vh] max-h-[480px] w-auto'
                    : 'w-full h-auto max-h-[480px]'
                } block object-contain`}
              />

              {isPreparing && (
                <div className="absolute inset-0 bg-[#090A0C]/85 flex flex-col items-center justify-center gap-2.5 p-4 text-center">
                  <Loader2
                    className="w-6 h-6 animate-spin"
                    style={{ color: accent.primary }}
                  />
                  <div className="text-xs font-medium text-white">{stageLabel}</div>
                  <div className="w-48 h-1.5 rounded-full bg-white/10 overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-200"
                      style={{
                        width: `${stagePercent}%`,
                        backgroundColor: accent.primary,
                      }}
                    />
                  </div>
                </div>
              )}

              {isExporting && (
                <div className="absolute inset-0 bg-[#090A0C]/92 flex flex-col items-center justify-center gap-3 p-4 text-center">
                  <Loader2 className="w-6 h-6 animate-spin text-[#38BDF8]" strokeWidth={1.6} />
                  <div className="text-xs font-medium text-[#F4F5F7] tabular-nums">
                    Encoding {aspect} montage ({exportPercent}%)
                  </div>
                  <div className="w-56 h-2 rounded-full bg-white/10 overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all"
                      style={{
                        width: `${exportPercent}%`,
                        backgroundColor: accent.primary,
                      }}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => exportAbortRef.current?.abort()}
                    className="px-3 py-1 rounded-lg bg-white/10 hover:bg-white/15 text-xs text-slate-200"
                  >
                    Cancel export
                  </button>
                </div>
              )}
            </div>

            {/* Playback Transport & Scrubber */}
            <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.07] space-y-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={isPreparing || isExporting || loadedChapters.length === 0}
                  onClick={() => {
                    if (elapsedRef.current >= plan.totalRuntimeSec - 0.1) {
                      elapsedRef.current = 0;
                      setElapsedSec(0);
                    }
                    spatialFoleyEngine.unlock();
                    setIsPlaying((p) => !p);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold active:scale-[0.98] transition-all disabled:opacity-40"
                  style={{
                    backgroundColor: accent.buttonBg,
                    color: accent.buttonText,
                  }}
                >
                  {isPlaying ? (
                    <>
                      <Pause className="w-3.5 h-3.5" />
                      <span>Pause</span>
                    </>
                  ) : (
                    <>
                      <Play className="w-3.5 h-3.5 fill-current" />
                      <span>Play 60s</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  disabled={isPreparing || isExporting}
                  onClick={() => {
                    elapsedRef.current = 0;
                    setElapsedSec(0);
                  }}
                  className="p-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-slate-300 hover:text-white disabled:opacity-40"
                  title="Restart montage"
                  aria-label="Restart montage"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>

                <button
                  type="button"
                  onClick={() => setAudioMuted((m) => !m)}
                  className="p-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-slate-300 hover:text-white"
                  title={audioMuted ? 'Unmute spatial foley' : 'Mute spatial foley'}
                  aria-label={audioMuted ? 'Unmute spatial foley' : 'Mute spatial foley'}
                >
                  {audioMuted ? (
                    <VolumeX className="w-3.5 h-3.5" />
                  ) : (
                    <Volume2 className="w-3.5 h-3.5" />
                  )}
                </button>

                <div className="flex-1 flex items-center gap-2 min-w-0">
                  <input
                    type="range"
                    min={0}
                    max={plan.totalRuntimeSec}
                    step={0.1}
                    value={elapsedSec}
                    disabled={isPreparing || isExporting}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      elapsedRef.current = val;
                      setElapsedSec(val);
                    }}
                    className="w-full cursor-pointer"
                    style={{ accentColor: accent.primary }}
                  />
                  <span className="font-mono text-[11px] text-slate-300 tabular-nums shrink-0">
                    {elapsedSec.toFixed(1)}s / {plan.totalRuntimeSec}s
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Right: Timeframe Curator, Export Controls & Signature Chapters */}
          <div className="flex flex-col gap-3 min-w-0">
            {/* Timeframe Selector — Open Hairline Section */}
            <div className="pb-3 border-b border-white/[0.07] space-y-2">
              <div className="text-[12px] font-medium text-[#8B92A0]">
                Timeframe
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => setSelectedTimeframe({ kind: 'ALL_TIME' })}
                  className="px-2.5 py-1 rounded-lg text-xs font-medium border transition-all"
                  style={
                    selectedTimeframe.kind === 'ALL_TIME'
                      ? {
                          backgroundColor: accent.softBg,
                          borderColor: accent.border,
                          color: accent.text,
                        }
                      : {
                          backgroundColor: 'rgba(255,255,255,0.03)',
                          borderColor: 'rgba(255,255,255,0.08)',
                          color: '#cbd5e1',
                        }
                  }
                >
                  All-Time
                </button>
                {timeframes.years.slice(0, 5).map((yr) => {
                  const active =
                    selectedTimeframe.kind === 'YEAR' && selectedTimeframe.year === yr;
                  return (
                    <button
                      key={yr}
                      type="button"
                      onClick={() => setSelectedTimeframe({ kind: 'YEAR', year: yr })}
                      className="px-2.5 py-1 rounded-lg text-xs font-mono font-medium border transition-all"
                      style={
                        active
                          ? {
                              backgroundColor: accent.softBg,
                              borderColor: accent.border,
                              color: accent.text,
                            }
                          : {
                              backgroundColor: 'rgba(255,255,255,0.03)',
                              borderColor: 'rgba(255,255,255,0.08)',
                              color: '#cbd5e1',
                            }
                      }
                    >
                      {yr}
                    </button>
                  );
                })}
              </div>
              {timeframes.months.length > 0 && (
                <select
                  aria-label="Select specific month"
                  value={
                    selectedTimeframe.kind === 'MONTH' ? selectedTimeframe.yearMonth : ''
                  }
                  onChange={(e) => {
                    if (e.target.value) {
                      setSelectedTimeframe({ kind: 'MONTH', yearMonth: e.target.value });
                    }
                  }}
                  className="w-full px-2.5 py-2 rounded-[9px] bg-[#181B20] border border-white/[0.08] text-xs text-[#F4F5F7] focus:outline-none focus:border-[#38BDF8]"
                >
                  <option value="">Or pick a specific month...</option>
                  {timeframes.months.slice(0, 24).map((ym) => (
                    <option key={ym} value={ym}>
                      {ym}
                    </option>
                  ))}
                </select>
              )}
            </div>

            {/* Export Aspect Cards with AspectRatioIcon & Action */}
            <div className="pb-3 border-b border-white/[0.07] space-y-2.5">
              <SectionHeading title="Format & aspect" />

              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    { id: '9:16' as MontageAspect, label: '9:16 Reel', sub: 'Vertical' },
                    { id: '16:9' as MontageAspect, label: '16:9 Film', sub: 'Widescreen' },
                  ] as const
                ).map((item) => {
                  const active = aspect === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-pressed={active}
                      disabled={isExporting}
                      onClick={() => {
                        triggerCrownTick(0.45);
                        setAspect(item.id);
                      }}
                      className={`min-h-[54px] px-3 py-2 rounded-[12px] border text-left flex items-center gap-2.5 transition-all active:scale-[0.98] disabled:opacity-50 ${
                        active
                          ? 'bg-[#20242C] border-[#38BDF8] text-[#F4F5F7]'
                          : 'bg-[#171A20] border-white/[0.08] text-[#D1D5DB] hover:border-white/[0.16]'
                      }`}
                    >
                      <AspectRatioIcon
                        aspect={item.id}
                        className={`w-5 h-5 shrink-0 ${
                          active ? 'text-[#38BDF8]' : 'text-[#8B92A0]'
                        }`}
                      />
                      <div className="min-w-0">
                        <div className="text-[12px] font-mono font-semibold truncate">
                          {item.label}
                        </div>
                        <div className="text-[10.5px] text-[#8B92A0] truncate">
                          {item.sub}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                disabled={isPreparing || isExporting || loadedChapters.length === 0}
                onClick={() => void handleExportMontage()}
                className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 px-4 py-3 rounded-[12px] btn-primary-alabaster text-[13.5px] font-semibold active:scale-[0.98] transition-all disabled:opacity-45"
              >
                <Download className="w-4 h-4" strokeWidth={ICON_STROKE_WIDTH} />
                <span>Export {aspect} Montage</span>
              </button>
            </div>

            {/* Curated Chronological Chapters List */}
            <div className="flex-1 min-h-[150px] max-h-[240px] overflow-y-auto obsidian-scroll rounded-xl bg-white/[0.02] border border-white/[0.07] divide-y divide-white/[0.05]">
              {plan.chapters.map((ch, idx) => {
                const isCurrent =
                  elapsedSec >= ch.startSec && elapsedSec < ch.endSec;
                return (
                  <button
                    key={ch.tripId}
                    type="button"
                    onClick={() => {
                      elapsedRef.current = ch.startSec + 0.05;
                      setElapsedSec(ch.startSec + 0.05);
                    }}
                    className="w-full px-3 py-2 text-left flex items-center justify-between gap-2 hover:bg-white/[0.05] transition-colors"
                    style={isCurrent ? { backgroundColor: accent.softBg } : undefined}
                  >
                    <div className="min-w-0 flex items-center gap-2">
                      <span className="font-mono text-[10px] text-slate-500 w-4 shrink-0">
                        {String(idx + 1).padStart(2, '0')}
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1 text-xs font-medium text-slate-100 truncate">
                          <span className="font-mono text-[11px]" style={{ color: accent.text }}>
                            {ch.dateShort}
                          </span>
                          <span className="truncate">{ch.caption}</span>
                          {ch.isFavorite && (
                            <Star className="w-3 h-3 text-amber-400 fill-amber-400 shrink-0" />
                          )}
                        </div>
                        <div className="text-[10px] text-slate-500 font-mono tabular-nums">
                          {formatDistance(ch.distanceM, units)} · {ch.visitCount} stops
                        </div>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
