import type {
  MetroCorridorTrack,
  MetroThemeId,
  PersonalMetroMapResult,
} from '../types/timeline';
import {
  METRO_MODE_LABELS,
  METRO_MODE_PALETTES,
} from '../workers/metroMapBuilder';
import {
  saveOrSharePosterPng,
  type PosterSaveOutcome,
} from './posterRenderer';

export const METRO_POSTER_WIDTH = 2400;
export const METRO_POSTER_HEIGHT = 1800;

export interface MetroPosterThemeSpec {
  id: MetroThemeId;
  canvasBg: string;
  frameStroke: string;
  outerRuleStroke: string;
  ringStroke: string;
  ringLabel: string;
  titleText: string;
  subtitleText: string;
  metaText: string;
  stationFill: string;
  stationStroke: string;
  stationCore: string;
  labelText: string;
  labelHalo: string;
}

export const METRO_POSTER_THEMES: Record<MetroThemeId, MetroPosterThemeSpec> = {
  obsidian: {
    id: 'obsidian',
    canvasBg: '#0B0D11',
    frameStroke: 'rgba(255, 255, 255, 0.12)',
    outerRuleStroke: 'rgba(255, 255, 255, 0.05)',
    ringStroke: 'rgba(255, 255, 255, 0.055)',
    ringLabel: 'rgba(244, 245, 247, 0.24)',
    titleText: '#F4F5F7',
    subtitleText: '#9CA3AF',
    metaText: '#6B7280',
    stationFill: '#0B0D11',
    stationStroke: '#F4F5F7',
    stationCore: '#F4F5F7',
    labelText: '#F4F5F7',
    labelHalo: '#0B0D11',
  },
  paper: {
    id: 'paper',
    canvasBg: '#F5F2EB',
    frameStroke: 'rgba(28, 25, 23, 0.20)',
    outerRuleStroke: 'rgba(28, 25, 23, 0.08)',
    ringStroke: 'rgba(44, 42, 38, 0.09)',
    ringLabel: 'rgba(68, 64, 60, 0.42)',
    titleText: '#111214',
    subtitleText: '#57534E',
    metaText: '#78716C',
    stationFill: '#F5F2EB',
    stationStroke: '#111214',
    stationCore: '#111214',
    labelText: '#111214',
    labelHalo: '#F5F2EB',
  },
};

function traceOctilinearTrackOnCanvas(
  ctx: CanvasRenderingContext2D,
  track: MetroCorridorTrack,
  mapX: (vx: number) => number,
  mapY: (vy: number) => number,
  scale: number
): void {
  const verts = track.vertices;
  if (verts.length < 2) return;

  ctx.beginPath();
  if (verts.length === 2 || track.filletRadius < 1) {
    ctx.moveTo(mapX(verts[0][0]), mapY(verts[0][1]));
    for (let i = 1; i < verts.length; i++) {
      ctx.lineTo(mapX(verts[i][0]), mapY(verts[i][1]));
    }
    return;
  }

  const p0x = mapX(verts[0][0]);
  const p0y = mapY(verts[0][1]);
  const ex = mapX(verts[1][0]);
  const ey = mapY(verts[1][1]);
  const p2x = mapX(verts[2][0]);
  const p2y = mapY(verts[2][1]);

  const v1x = ex - p0x;
  const v1y = ey - p0y;
  const len1 = Math.hypot(v1x, v1y) || 1;
  const v2x = p2x - ex;
  const v2y = p2y - ey;
  const len2 = Math.hypot(v2x, v2y) || 1;

  const r = Math.min(track.filletRadius * scale, len1 * 0.42, len2 * 0.42);
  const f1x = ex - (v1x / len1) * r;
  const f1y = ey - (v1y / len1) * r;
  const f2x = ex + (v2x / len2) * r;
  const f2y = ey + (v2y / len2) * r;

  ctx.moveTo(p0x, p0y);
  ctx.lineTo(f1x, f1y);
  ctx.quadraticCurveTo(ex, ey, f2x, f2y);
  ctx.lineTo(p2x, p2y);
}

/**
 * Renders the Personal Metro Map schematic cleanly onto a 2400x1800 offscreen
 * 2D canvas with Swiss grid margins, concentric zone rings, octilinear tracks,
 * interchange roundels, mode key legend, and engraved colophon totals.
 */
export function renderMetroMapPosterCanvas(
  canvas: HTMLCanvasElement,
  metroMap: PersonalMetroMapResult,
  themeId: MetroThemeId
): void {
  const width = METRO_POSTER_WIDTH;
  const height = METRO_POSTER_HEIGHT;
  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const theme = METRO_POSTER_THEMES[themeId];
  const palette = METRO_MODE_PALETTES[themeId];

  // 1. Matte Swiss background
  ctx.fillStyle = theme.canvasBg;
  ctx.fillRect(0, 0, width, height);

  // Subtle architectural outer trim & inner Swiss margin frame
  const outerMargin = 64;
  const frameX = 112;
  const headerH = 116;
  const footerH = 128;
  const frameY = 166;
  const frameW = width - frameX * 2;
  const frameH = height - frameY - footerH - 42;

  ctx.strokeStyle = theme.outerRuleStroke;
  ctx.lineWidth = 2;
  ctx.strokeRect(
    outerMargin,
    outerMargin,
    width - outerMargin * 2,
    height - outerMargin * 2
  );

  // 2. Crisp Swiss Title Header
  const timeframeLabel =
    metroMap.timeframe === 'all' ? 'ALL TIME' : metroMap.timeframe.toUpperCase();
  const densityLabel =
    metroMap.density === 'compact' ? 'COMPACT · 10 HUBS' : 'STANDARD · 15 HUBS';

  ctx.fillStyle = theme.titleText;
  ctx.font =
    '700 30px -apple-system, BlinkMacSystemFont, "Helvetica Neue", "Segoe UI", sans-serif';
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillText('CHRONOMAP · PERSONAL TRANSIT DIAGRAM', frameX, 92);

  ctx.fillStyle = theme.subtitleText;
  ctx.font = '500 18px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(`${timeframeLabel}  ·  ${densityLabel}`, frameX, 132);

  // Right-aligned subtle North compass glyph in header
  ctx.textAlign = 'right';
  ctx.fillStyle = theme.metaText;
  ctx.font = '600 16px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText('N ↑  OCTILINEAR SCHEMATIC', frameX + frameW, 100);
  ctx.fillText(
    themeId === 'paper' ? 'SWISS PAPER EDITION' : 'OBSIDIAN TRANSIT EDITION',
    frameX + frameW,
    128
  );
  ctx.textAlign = 'left';

  // Inner schematic diagram border
  ctx.strokeStyle = theme.frameStroke;
  ctx.lineWidth = 2;
  ctx.strokeRect(frameX, frameY, frameW, frameH);

  // Compute isotropic mapping from virtual SVG (1000x720) into framed viewport
  const scale = Math.min(
    frameW / metroMap.viewBoxWidth,
    frameH / metroMap.viewBoxHeight
  );
  const offsetX = frameX + (frameW - metroMap.viewBoxWidth * scale) * 0.5;
  const offsetY = frameY + (frameH - metroMap.viewBoxHeight * scale) * 0.5;
  const mapX = (vx: number) => offsetX + vx * scale;
  const mapY = (vy: number) => offsetY + vy * scale;

  // Clip schematic interior
  ctx.save();
  ctx.beginPath();
  ctx.rect(frameX + 1, frameY + 1, frameW - 2, frameH - 2);
  ctx.clip();

  // 3. Concentric Zone 1 & Zone 2 rings
  const rcx = mapX(metroMap.ringCenter[0]);
  const rcy = mapY(metroMap.ringCenter[1]);
  const z1R = metroMap.zone1Radius * scale;
  const z2R = metroMap.zone2Radius * scale;

  ctx.save();
  ctx.strokeStyle = theme.ringStroke;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(rcx, rcy, z1R, 0, Math.PI * 2);
  ctx.stroke();

  ctx.setLineDash([8, 10]);
  ctx.beginPath();
  ctx.arc(rcx, rcy, z2R, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.fillStyle = theme.ringLabel;
  ctx.font = '600 18px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.fillText('ZONE 1', rcx, rcy - z1R - 10);
  ctx.fillText('ZONE 2', rcx, rcy - z2R - 10);
  ctx.restore();

  // 4. Octilinear corridor tracks (crisp rounded caps & quadratic fillets)
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const corridor of metroMap.corridors) {
    const isParallel = corridor.tracks.length > 1;
    const strokeW = (isParallel ? 5.2 : 6.4) * scale;
    for (const track of corridor.tracks) {
      traceOctilinearTrackOnCanvas(ctx, track, mapX, mapY, scale);
      ctx.strokeStyle = palette[track.mode];
      ctx.lineWidth = strokeW;
      ctx.stroke();
    }
  }
  ctx.restore();

  // 5. Station Roundels (regular vs interchange double-ring)
  for (const station of metroMap.stations) {
    const sx = mapX(station.x);
    const sy = mapY(station.y);
    if (station.isInterchange) {
      ctx.beginPath();
      ctx.arc(sx, sy, 12.2 * scale, 0, Math.PI * 2);
      ctx.fillStyle = theme.stationFill;
      ctx.fill();
      ctx.strokeStyle = theme.stationStroke;
      ctx.lineWidth = 3.6 * scale;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(sx, sy, 3.8 * scale, 0, Math.PI * 2);
      ctx.fillStyle = theme.stationCore;
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.arc(sx, sy, 7.6 * scale, 0, Math.PI * 2);
      ctx.fillStyle = theme.stationFill;
      ctx.fill();
      ctx.strokeStyle = theme.stationStroke;
      ctx.lineWidth = 3.0 * scale;
      ctx.stroke();
    }
  }

  // 6. Collision-resolved Swiss station typography
  ctx.save();
  ctx.lineJoin = 'round';
  for (const station of metroMap.stations) {
    const lx = mapX(station.labelX);
    const ly = mapY(station.labelY);
    const alignRight =
      station.labelAnchor === 'top-left' ||
      station.labelAnchor === 'bottom-left';
    ctx.textAlign = alignRight ? 'right' : 'left';
    ctx.textBaseline = 'alphabetic';
    const fontSize = Math.round((station.isInterchange ? 13.5 : 12.2) * scale);
    ctx.font = `${station.isInterchange ? '700' : '500'} ${fontSize}px -apple-system, BlinkMacSystemFont, "Helvetica Neue", "Segoe UI", sans-serif`;
    ctx.strokeStyle = theme.labelHalo;
    ctx.lineWidth = Math.max(4, 4.5 * scale);
    ctx.strokeText(station.name, lx, ly);
    ctx.fillStyle = theme.labelText;
    ctx.fillText(station.name, lx, ly);
  }
  ctx.restore();

  ctx.restore(); // End clipped schematic frame

  // 7. Engraved Footer Colophon: Mode Key Legend (Left) & Station/Trip Totals (Right)
  const footerY = frameY + frameH + 38;
  let legendX = frameX;
  const legendModes =
    metroMap.activeModes.length > 0
      ? metroMap.activeModes
      : (['WALK', 'BUS', 'TRAM', 'SUBWAY'] as const);

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.font = '600 18px ui-monospace, SFMono-Regular, Menlo, monospace';

  for (const mode of legendModes) {
    const label = METRO_MODE_LABELS[mode].toUpperCase();
    const swatchW = 34;
    ctx.strokeStyle = palette[mode];
    ctx.lineWidth = 7;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(legendX, footerY + 18);
    ctx.lineTo(legendX + swatchW, footerY + 18);
    ctx.stroke();

    ctx.fillStyle = theme.subtitleText;
    ctx.fillText(label, legendX + swatchW + 14, footerY + 18);
    const labelW = ctx.measureText(label).width;
    legendX += swatchW + 14 + labelW + 34;
  }

  // Right-aligned engraved totals
  ctx.textAlign = 'right';
  ctx.fillStyle = theme.titleText;
  ctx.font = '600 22px ui-monospace, SFMono-Regular, Menlo, monospace';
  const summaryStats = `${metroMap.stations.length} STATIONS  ·  ${metroMap.corridors.length} CORRIDORS  ·  ${metroMap.totalCorridorTrips.toLocaleString()} TRIPS`;
  ctx.fillText(summaryStats, frameX + frameW, footerY + 12);

  ctx.fillStyle = theme.metaText;
  ctx.font = '500 16px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(
    `${metroMap.dayCount.toLocaleString()} ACTIVE DAYS  ·  ${width}×${height} PNG`,
    frameX + frameW,
    footerY + 46
  );

  void headerH;
}

export async function exportMetroMapPosterPng(
  metroMap: PersonalMetroMapResult,
  themeId: MetroThemeId
): Promise<PosterSaveOutcome> {
  const canvas = document.createElement('canvas');
  renderMetroMapPosterCanvas(canvas, metroMap, themeId);
  const tfSlug = metroMap.timeframe === 'all' ? 'all-time' : metroMap.timeframe;
  const fileName = `chronomap-metro-${tfSlug}-${themeId}.png`;
  const title = `ChronoMap Personal Transit Diagram (${
    metroMap.timeframe === 'all' ? 'All Time' : metroMap.timeframe
  })`;
  return saveOrSharePosterPng(canvas, fileName, title);
}
