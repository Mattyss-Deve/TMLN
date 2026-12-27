import { useEffect, useRef, useState } from 'react';
import { Play, Volume2, VolumeX, X } from 'lucide-react';
import type { ActivitySubtype, TransportMode } from '../types/timeline';
import {
  computeSlipstreamParams,
  spatialFoleyEngine,
} from '../utils/spatialFoleyEngine';

export type GraphicsPreviewId =
  | 'scenery3D'
  | 'buildingShadows'
  | 'seasonalDecorations'
  | 'waterReflections'
  | 'cartographic2D'
  | 'tiltShiftVignette'
  | 'solarSync'
  | 'routeWidth'
  | 'routeGlowIntensity'
  | 'particleDensity'
  | 'nightIntensity'
  | 'cockpitHud'
  | 'volumetricMist'
  | 'transportCrafts3D'
  | 'stopDioramas3D'
  | 'spaceTimeCube';

export type SoundPreviewId = 'spatialFoley';
export type SettingPreviewId = GraphicsPreviewId | SoundPreviewId;

interface PreviewMeta {
  title: string;
  caption: string;
  badge: string;
}

export const SOUND_PREVIEW_META: Record<SoundPreviewId, PreviewMeta> = {
  spatialFoley: {
    title: '3D Spatial Foley & Acoustics',
    caption:
      'Physics-driven procedural slipstream, mode-specific rail/footstep/subway tunnel resonance, and stereo-panned 3D diorama & ghost overtake cues.',
    badge: '3D Spatial DSP',
  },
};

interface FoleyPreviewModeSpec {
  id: string;
  label: string;
  mode: TransportMode;
  subtype: ActivitySubtype;
  defaultSpeedKmh: number;
  color: string;
}

const FOLEY_PREVIEW_MODES: FoleyPreviewModeSpec[] = [
  { id: 'walk', label: 'Walk', mode: 'WALKING', subtype: 'WALKING', defaultSpeedKmh: 6, color: '#10b981' },
  { id: 'tram', label: 'Tram', mode: 'TRANSIT', subtype: 'TRAM', defaultSpeedKmh: 38, color: '#22d3ee' },
  { id: 'subway', label: 'Subway', mode: 'TRANSIT', subtype: 'SUBWAY', defaultSpeedKmh: 58, color: '#a78bfa' },
  { id: 'drive', label: 'Road', mode: 'DRIVING', subtype: 'DRIVING', defaultSpeedKmh: 76, color: '#f59e0b' },
  { id: 'fly', label: 'Flight', mode: 'FLYING', subtype: 'FLYING', defaultSpeedKmh: 220, color: '#f43f5e' },
];

export const GRAPHICS_PREVIEW_META: Record<GraphicsPreviewId, PreviewMeta> = {
  scenery3D: {
    title: '3D Buildings & Night Windows',
    caption:
      'City blocks extrude smoothly into 3D architecture with warm lit windows shimmering at dusk.',
    badge: '3D Cityscape',
  },
  buildingShadows: {
    title: 'Building Ground Shadows',
    caption:
      'Soft ground-contact ambient occlusion shadows anchor buildings and rotate with the sun.',
    badge: 'Ground AO',
  },
  seasonalDecorations: {
    title: 'Seasonal Weather & Foliage',
    caption:
      'Hemisphere-aware snow roofs, blossom canopies, autumn leaves, and falling weather particles.',
    badge: '4-Season Engine',
  },
  waterReflections: {
    title: 'Water Reflections & Sun Sheen',
    caption:
      'Rivers and lakes shimmer with animated solar highlights from golden sunrise to moonlit night.',
    badge: 'Solar Sheen',
  },
  cartographic2D: {
    title: '2D Map Detail & Speed Colors',
    caption:
      'Flat 2D mode renders crisp building footprints, rail dashes, and velocity-graded route colors.',
    badge: 'Swiss 2D',
  },
  tiltShiftVignette: {
    title: 'Tilt-Shift Miniature Lens',
    caption:
      'Soft optical depth blur at the top and bottom frames transforms routes into a scale diorama.',
    badge: 'Diorama Lens',
  },
  solarSync: {
    title: 'Solar Day/Night Sync',
    caption:
      'Synchronizes the live sun & moon horizon arc, sky dome, and street lighting to playback time.',
    badge: 'Solar Cycle',
  },
  routeWidth: {
    title: 'Route Line Width',
    caption:
      'Adjusts your journey ribbon thickness from a sleek 2px hairline to a bold 8px corridor.',
    badge: '2px – 8px',
  },
  routeGlowIntensity: {
    title: 'Route Glow & Bloom',
    caption:
      'Controls the luminous neon halo radiating around your active route and comet tail.',
    badge: '0% – 150%',
  },
  particleDensity: {
    title: 'Weather Particle Density',
    caption:
      'Scales atmospheric snow, petals, fireflies, and falling leaves from subtle to dense.',
    badge: 'Off – 150%',
  },
  nightIntensity: {
    title: 'Night Darkness & Street Glow',
    caption:
      'Balances deep evening sky contrast against warm golden streetlamp highlights.',
    badge: '50% – 130%',
  },
  cockpitHud: {
    title: 'Glass-Cockpit Avionics HUD',
    caption:
      'Displays a live scrolling compass heading tape, altitude, climb rate, lateral cornering G, and a terrain cross-section profile.',
    badge: 'Avionics HUD',
  },
  volumetricMist: {
    title: 'Volumetric Mist & Cloud Shadows',
    caption:
      'Casts soft drifting multi-octave cloud shadows across 3D terrain and settles dawn & autumn valley mist into low basins.',
    badge: 'Atmosphere',
  },
  transportCrafts3D: {
    title: '3D Transport Crafts & Headlights',
    caption:
      'Pitch-reactive 3D mode crafts with physical cornering roll, subway conduit portals, volumetric night headlights, and deceleration brake flares.',
    badge: '120Hz 3D Craft',
  },
  stopDioramas3D: {
    title: '3D Floating Stop Dioramas',
    caption:
      'Roof-tethered translucent glass landmark cards with offline visit streaks, 1-tap inline naming, and low-angle arrival hero orbits.',
    badge: 'Spatial Stops',
  },
  spaceTimeCube: {
    title: '3D Space-Time Cube',
    caption:
      'Vertical WebGL Z-extrusion lifts your journey from 35m to 560m over the day with a translucent ground curtain, glass dwell monoliths, and a live sky-beacon.',
    badge: 'Z-Extrusion',
  },
};

interface SettingPreviewModalProps {
  previewId: SettingPreviewId | null;
  onClose: () => void;
}

const LOOP_SECONDS = 3.2;

function easeInOutSine(t: number): number {
  return -(Math.cos(Math.PI * t) - 1) / 2;
}

function drawPreviewFrame(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  previewId: SettingPreviewId,
  elapsedSec: number,
  foleyState?: { modeSpec: FoleyPreviewModeSpec; speedKmh: number; pan: number; audioOn: boolean }
): void {
  const phase = (elapsedSec % LOOP_SECONDS) / LOOP_SECONDS; // 0..1 continuous seamless loop
  const wave = 0.5 - 0.5 * Math.cos(phase * Math.PI * 2); // 0 -> 1 -> 0 smooth cycle
  const eased = easeInOutSine(wave);

  ctx.clearRect(0, 0, w, h);

  // Base dark cartographic obsidian canvas
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, '#090e1a');
  bg.addColorStop(1, '#060911');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Subtle coordinate grid
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
  ctx.lineWidth = 1;
  for (let x = 24; x < w; x += 32) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  for (let y = 22; y < h; y += 28) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  switch (previewId) {
    case 'scenery3D': {
      // Isometric buildings extruding smoothly upward + evening windows illuminating
      const buildings = [
        { x: 46, y: 128, bw: 44, maxH: 58 },
        { x: 102, y: 136, bw: 54, maxH: 82 },
        { x: 168, y: 132, bw: 48, maxH: 68 },
        { x: 228, y: 126, bw: 46, maxH: 52 },
      ];
      for (let i = 0; i < buildings.length; i++) {
        const b = buildings[i];
        const bh = 10 + eased * b.maxH;
        const topY = b.y - bh;

        // Building front face
        const faceGrad = ctx.createLinearGradient(0, topY, 0, b.y);
        faceGrad.addColorStop(0, '#1e293b');
        faceGrad.addColorStop(1, '#0f172a');
        ctx.fillStyle = faceGrad;
        ctx.fillRect(b.x, topY, b.bw, bh);

        // 3D side bevel
        ctx.fillStyle = '#0b1322';
        ctx.beginPath();
        ctx.moveTo(b.x + b.bw, topY);
        ctx.lineTo(b.x + b.bw + 10, topY - 7);
        ctx.lineTo(b.x + b.bw + 10, b.y - 7);
        ctx.lineTo(b.x + b.bw, b.y);
        ctx.closePath();
        ctx.fill();

        // Rooftop rim
        ctx.fillStyle = '#334155';
        ctx.beginPath();
        ctx.moveTo(b.x, topY);
        ctx.lineTo(b.x + 10, topY - 7);
        ctx.lineTo(b.x + b.bw + 10, topY - 7);
        ctx.lineTo(b.x + b.bw, topY);
        ctx.closePath();
        ctx.fill();

        ctx.strokeStyle = `rgba(56, 189, 248, ${(0.18 + eased * 0.45).toFixed(2)})`;
        ctx.lineWidth = 1;
        ctx.stroke();

        // Lit evening windows shimmering
        if (bh > 24) {
          const rows = Math.floor((bh - 12) / 10);
          for (let r = 0; r < rows; r++) {
            for (let c = 0; c < 3; c++) {
              const twinkle = 0.5 + 0.5 * Math.sin(elapsedSec * 4 + i * 1.9 + r * 2.3 + c);
              if (twinkle > 0.35) {
                ctx.fillStyle = `rgba(251, 191, 36, ${(eased * (0.4 + twinkle * 0.55)).toFixed(2)})`;
                ctx.fillRect(b.x + 7 + c * 11, topY + 7 + r * 10, 6, 4);
              }
            }
          }
        }
      }
      // Subtle cyan street route across base
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(16, 152);
      ctx.quadraticCurveTo(160, 140, 304, 154);
      ctx.stroke();
      break;
    }

    case 'buildingShadows': {
      const sunAngle = phase * Math.PI * 2;
      const dx = Math.cos(sunAngle) * 14 * (0.35 + 0.65 * eased);
      const dy = Math.sin(sunAngle) * 10 * (0.35 + 0.65 * eased) + 8;

      const blocks = [
        { x: 54, y: 54, bw: 56, bh: 44 },
        { x: 138, y: 42, bw: 62, bh: 52 },
        { x: 222, y: 62, bw: 48, bh: 56 },
        { x: 96, y: 112, bw: 76, bh: 34 },
      ];

      // Ground-contact AO shadows
      for (const b of blocks) {
        ctx.fillStyle = `rgba(2, 4, 12, ${(0.2 + eased * 0.58).toFixed(2)})`;
        ctx.fillRect(b.x + dx, b.y + dy, b.bw, b.bh);
      }

      // Crisp architectural roofs on top
      for (const b of blocks) {
        ctx.fillStyle = '#1e293b';
        ctx.fillRect(b.x, b.y, b.bw, b.bh);
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.32)';
        ctx.lineWidth = 1.2;
        ctx.strokeRect(b.x, b.y, b.bw, b.bh);
      }

      // Sun indicator dot orbiting upper corner
      ctx.fillStyle = '#fbbf24';
      ctx.beginPath();
      ctx.arc(38 - dx * 0.7, 26 + Math.sin(sunAngle) * 5, 5, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'seasonalDecorations': {
      // Smoothly cycles Winter snow roofs -> Spring blossoms -> Autumn leaves
      const seasonIdx = Math.floor(phase * 3) % 3; // 0: winter, 1: spring, 2: autumn
      const roofColor =
        seasonIdx === 0 ? '#f1f5f9' : seasonIdx === 1 ? '#f9a8d4' : '#d97706';
      const particleColor =
        seasonIdx === 0 ? '#e0f2fe' : seasonIdx === 1 ? '#fbcfe8' : '#f59e0b';
      const label =
        seasonIdx === 0 ? 'Winter Snow' : seasonIdx === 1 ? 'Spring Blossoms' : 'Autumn Leaves';

      // Stylized park canopy + buildings
      const buildings = [
        { x: 40, y: 84, bw: 54, bh: 64 },
        { x: 132, y: 66, bw: 62, bh: 82 },
        { x: 224, y: 88, bw: 54, bh: 60 },
      ];
      for (const b of buildings) {
        ctx.fillStyle = '#162235';
        ctx.fillRect(b.x, b.y, b.bw, b.bh);
        // Seasonal roof cap / canopy accent
        ctx.fillStyle = roofColor;
        ctx.fillRect(b.x - 2, b.y - 5, b.bw + 4, 8);
      }

      // Drifting seasonal particles
      for (let i = 0; i < 24; i++) {
        const px = ((i * 47 + elapsedSec * (28 + (i % 5) * 9)) % (w + 20)) - 10;
        const py = ((i * 31 + elapsedSec * (34 + (i % 4) * 11)) % (h + 20)) - 10;
        ctx.fillStyle = particleColor;
        ctx.globalAlpha = 0.55 + (i % 3) * 0.15;
        ctx.beginPath();
        ctx.arc(px, py, seasonIdx === 2 ? 3.2 : 2.6, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = '#e2e8f0';
      ctx.fillText(label, 14, 24);
      break;
    }

    case 'waterReflections': {
      // Curving river with animated golden/cyan solar specular reflections
      const riverGrad = ctx.createLinearGradient(0, 28, w, h - 20);
      riverGrad.addColorStop(0, '#0f294a');
      riverGrad.addColorStop(0.5, '#1d4ed8');
      riverGrad.addColorStop(1, '#0c2340');

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(0, 72);
      ctx.bezierCurveTo(95, 40, 210, 126, w, 66);
      ctx.lineTo(w, 128);
      ctx.bezierCurveTo(210, 184, 95, 102, 0, 134);
      ctx.closePath();
      ctx.fillStyle = riverGrad;
      ctx.fill();
      ctx.clip();

      // Animated sun-sheen reflection bands gliding across water
      const sheenX = phase * (w + 140) - 70;
      const sheen = ctx.createLinearGradient(sheenX - 65, 0, sheenX + 65, 0);
      sheen.addColorStop(0, 'rgba(251, 191, 36, 0)');
      sheen.addColorStop(0.5, 'rgba(254, 240, 138, 0.55)');
      sheen.addColorStop(1, 'rgba(251, 191, 36, 0)');
      ctx.fillStyle = sheen;
      ctx.fillRect(0, 0, w, h);

      // Specular ripple glints
      for (let i = 0; i < 16; i++) {
        const rx = ((i * 39 + elapsedSec * 36) % (w + 40)) - 20;
        const ry = 66 + Math.sin(rx * 0.025) * 26 + ((i % 4) - 1.5) * 11;
        const alpha = 0.25 + 0.55 * Math.abs(Math.sin(elapsedSec * 3 + i));
        ctx.strokeStyle = `rgba(254, 243, 199, ${alpha.toFixed(2)})`;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(rx - 10, ry);
        ctx.lineTo(rx + 10, ry);
        ctx.stroke();
      }
      ctx.restore();
      break;
    }

    case 'cartographic2D': {
      // Swiss flat 2D footprints + dashed rail + velocity-graded route
      ctx.fillStyle = '#152033';
      ctx.strokeStyle = '#334866';
      ctx.lineWidth = 1;
      const parcels = [
        [24, 26, 62, 34],
        [104, 22, 54, 42],
        [184, 30, 68, 30],
        [34, 114, 70, 38],
        [156, 112, 64, 40],
        [244, 102, 54, 44],
      ];
      for (const [x, y, bw, bh] of parcels) {
        ctx.fillRect(x, y, bw, bh);
        ctx.strokeRect(x, y, bw, bh);
      }

      // Dashed rail track
      ctx.save();
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.5)';
      ctx.setLineDash([6, 5]);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(0, 154);
      ctx.lineTo(w, 128);
      ctx.stroke();
      ctx.restore();

      // Speed-graded multi-color route (emerald -> cyan -> amber -> rose)
      const grad = ctx.createLinearGradient(20, 88, w - 20, 88);
      grad.addColorStop(0, '#10b981');
      grad.addColorStop(0.38, '#06b6d4');
      grad.addColorStop(0.72, '#f59e0b');
      grad.addColorStop(1, '#f43f5e');
      ctx.strokeStyle = grad;
      ctx.lineWidth = 4.5;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(22, 92);
      ctx.bezierCurveTo(100, 62, 195, 118, w - 22, 74);
      ctx.stroke();

      // Moving puck dot along curve
      const px = 22 + phase * (w - 44);
      const py = 86 - Math.sin(phase * Math.PI * 2) * 14;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(px, py, 5, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'tiltShiftVignette': {
      // Crisp center city diorama strip with animated top/bottom optical lens blur bands
      for (let r = 0; r < 5; r++) {
        const y = 18 + r * 30;
        const isCenter = r === 2;
        ctx.globalAlpha = isCenter ? 1 : 1 - eased * 0.62;
        for (let c = 0; c < 7; c++) {
          ctx.fillStyle = isCenter ? '#22334d' : '#152033';
          ctx.fillRect(18 + c * 42, y, 30, 18);
        }
      }
      ctx.globalAlpha = 1;

      // Bright center focal route
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(14, h / 2);
      ctx.lineTo(w - 14, h / 2);
      ctx.stroke();

      // Top & bottom miniature lens falloff bands
      const bandH = 26 + eased * 34;
      const topGrad = ctx.createLinearGradient(0, 0, 0, bandH);
      topGrad.addColorStop(0, `rgba(4, 7, 15, ${(0.25 + eased * 0.68).toFixed(2)})`);
      topGrad.addColorStop(1, 'rgba(4, 7, 15, 0)');
      ctx.fillStyle = topGrad;
      ctx.fillRect(0, 0, w, bandH);

      const botGrad = ctx.createLinearGradient(0, h - bandH, 0, h);
      botGrad.addColorStop(0, 'rgba(4, 7, 15, 0)');
      botGrad.addColorStop(1, `rgba(4, 7, 15, ${(0.25 + eased * 0.68).toFixed(2)})`);
      ctx.fillStyle = botGrad;
      ctx.fillRect(0, h - bandH, w, bandH);

      // Crisp focus zone brackets
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.45)';
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(12, bandH);
      ctx.lineTo(w - 12, bandH);
      ctx.moveTo(12, h - bandH);
      ctx.lineTo(w - 12, h - bandH);
      ctx.stroke();
      ctx.setLineDash([]);
      break;
    }

    case 'solarSync': {
      // Sky transitions daylight -> golden hour -> starry midnight
      const sky = ctx.createLinearGradient(0, 0, 0, h);
      if (eased < 0.5) {
        const k = eased * 2;
        sky.addColorStop(0, k < 0.5 ? '#1e4e8c' : '#7c3f2c');
        sky.addColorStop(1, k < 0.5 ? '#60a5fa' : '#f97316');
      } else {
        const k = (eased - 0.5) * 2;
        sky.addColorStop(0, k < 0.5 ? '#1e293b' : '#050814');
        sky.addColorStop(1, k < 0.5 ? '#4c1d45' : '#0f172a');
      }
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, w, h);

      // Stars at night
      if (eased > 0.55) {
        const starAlpha = (eased - 0.55) / 0.45;
        ctx.fillStyle = `rgba(248, 250, 252, ${starAlpha.toFixed(2)})`;
        for (let i = 0; i < 18; i++) {
          ctx.fillRect((i * 53 + 17) % w, (i * 29 + 11) % 88, 2, 2);
        }
      }

      // Horizon arc & traveling Sun/Moon orb
      const cx = w / 2;
      const cy = 132;
      const rx = 104;
      const ry = 82;
      ctx.strokeStyle = 'rgba(255,255,255,0.22)';
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, Math.PI, 0);
      ctx.stroke();
      ctx.setLineDash([]);

      const arcAngle = Math.PI * (1 - phase);
      const ox = cx + rx * Math.cos(arcAngle);
      const oy = cy - ry * Math.sin(arcAngle);
      const isNight = eased > 0.55;
      ctx.fillStyle = isNight ? '#c7d2fe' : '#fde047';
      ctx.beginPath();
      ctx.arc(ox, oy, 9, 0, Math.PI * 2);
      ctx.fill();

      // City skyline silhouette + lit streetlamps at night
      ctx.fillStyle = '#070b14';
      ctx.fillRect(0, 132, w, h - 132);
      for (let i = 0; i < 9; i++) {
        const bh = 16 + ((i * 17) % 28);
        ctx.fillRect(14 + i * 33, 132 - bh, 24, bh);
      }
      if (eased > 0.45) {
        ctx.strokeStyle = `rgba(251, 191, 36, ${((eased - 0.45) * 1.6).toFixed(2)})`;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.moveTo(16, 152);
        ctx.lineTo(w - 16, 152);
        ctx.stroke();
      }
      break;
    }

    case 'routeWidth': {
      const strokeW = 2 + eased * 6; // 2px -> 8px
      ctx.save();
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.28)';
      ctx.lineWidth = strokeW * 2.4;
      ctx.beginPath();
      ctx.moveTo(28, 128);
      ctx.bezierCurveTo(108, 36, 206, 140, w - 28, 52);
      ctx.stroke();

      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = strokeW;
      ctx.stroke();

      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = Math.max(1, strokeW * 0.28);
      ctx.stroke();
      ctx.restore();

      ctx.font = '600 12px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = '#a5f3fc';
      ctx.fillText(`${strokeW.toFixed(1)} px`, 14, 24);
      break;
    }

    case 'routeGlowIntensity': {
      const pct = Math.round(eased * 150); // 0% -> 150%
      const glowScale = pct / 100;
      ctx.save();
      ctx.lineCap = 'round';
      if (glowScale > 0.02) {
        ctx.shadowColor = '#22d3ee';
        ctx.shadowBlur = 4 + glowScale * 24;
        ctx.strokeStyle = `rgba(34, 211, 238, ${Math.min(0.95, 0.25 + glowScale * 0.55).toFixed(2)})`;
        ctx.lineWidth = 8 + glowScale * 10;
        ctx.beginPath();
        ctx.moveTo(28, 126);
        ctx.bezierCurveTo(110, 38, 208, 138, w - 28, 52);
        ctx.stroke();
      }
      ctx.shadowBlur = 0;
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(28, 126);
      ctx.bezierCurveTo(110, 38, 208, 138, w - 28, 52);
      ctx.stroke();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.restore();

      ctx.font = '600 12px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = '#a5f3fc';
      ctx.fillText(`Bloom ${pct}%`, 14, 24);
      break;
    }

    case 'particleDensity': {
      const densityPct = Math.round(eased * 150);
      const count = Math.round((densityPct / 150) * 56);
      for (let i = 0; i < count; i++) {
        const px = ((i * 59 + elapsedSec * (32 + (i % 5) * 10)) % (w + 16)) - 8;
        const py = ((i * 37 + elapsedSec * (38 + (i % 4) * 12)) % (h + 16)) - 8;
        const r = 1.6 + (i % 3) * 1.1;
        ctx.fillStyle = i % 3 === 0 ? '#fbcfe8' : '#e0f2fe';
        ctx.globalAlpha = 0.4 + (i % 4) * 0.14;
        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      ctx.font = '600 12px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = '#a5f3fc';
      ctx.fillText(densityPct === 0 ? 'Off' : `${densityPct}% Density`, 14, 24);
      break;
    }

    case 'nightIntensity': {
      const pct = Math.round(50 + eased * 80); // 50% -> 130%
      const nightAlpha = 0.25 + eased * 0.62;
      ctx.fillStyle = `rgba(3, 6, 16, ${nightAlpha.toFixed(2)})`;
      ctx.fillRect(0, 0, w, h);

      // Glowing arterial street grid brightening with night intensity
      ctx.save();
      ctx.shadowColor = '#f59e0b';
      ctx.shadowBlur = 4 + eased * 14;
      ctx.strokeStyle = `rgba(251, 191, 36, ${(0.3 + eased * 0.68).toFixed(2)})`;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(20, 62);
      ctx.lineTo(w - 20, 62);
      ctx.moveTo(20, 122);
      ctx.lineTo(w - 20, 122);
      ctx.moveTo(96, 18);
      ctx.lineTo(96, h - 16);
      ctx.moveTo(214, 18);
      ctx.lineTo(214, h - 16);
      ctx.stroke();
      ctx.restore();

      // Streetlamp intersection pools
      for (const [ix, iy] of [
        [96, 62],
        [214, 62],
        [96, 122],
        [214, 122],
      ]) {
        const glow = ctx.createRadialGradient(ix, iy, 1, ix, iy, 18 + eased * 10);
        glow.addColorStop(0, `rgba(254, 240, 138, ${(0.38 + eased * 0.55).toFixed(2)})`);
        glow.addColorStop(1, 'rgba(251, 191, 36, 0)');
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(ix, iy, 28, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.font = '600 12px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = '#fde68a';
      ctx.fillText(`Night Glow ${pct}%`, 14, 24);
      break;
    }

    case 'cockpitHud': {
      // Top scrolling compass heading ribbon
      ctx.fillStyle = 'rgba(10, 16, 28, 0.88)';
      ctx.fillRect(14, 14, w - 28, 34);
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.35)';
      ctx.lineWidth = 1;
      ctx.strokeRect(14, 14, w - 28, 34);

      const hdg = (phase * 360) % 360;
      const labels = ['330', 'N', '015', 'NE', '045', '060', 'E', '105'];
      ctx.save();
      ctx.beginPath();
      ctx.rect(72, 16, w - 144, 30);
      ctx.clip();
      const scrollPx = (phase * 160) % 160;
      ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, monospace';
      for (let i = -2; i < 12; i++) {
        const tx = 72 + i * 32 - scrollPx;
        ctx.strokeStyle = i % 2 === 0 ? '#22d3ee' : 'rgba(148,163,184,0.4)';
        ctx.beginPath();
        ctx.moveTo(tx, 16);
        ctx.lineTo(tx, i % 2 === 0 ? 25 : 21);
        ctx.stroke();
        ctx.fillStyle = i % 2 === 0 ? '#a5f3fc' : '#94a3b8';
        ctx.fillText(labels[((i % labels.length) + labels.length) % labels.length], tx - 8, 37);
      }
      ctx.restore();

      // Center lubber & digital heading
      ctx.fillStyle = '#22d3ee';
      ctx.beginPath();
      ctx.moveTo(w / 2 - 4, 15);
      ctx.lineTo(w / 2 + 4, 15);
      ctx.lineTo(w / 2, 21);
      ctx.closePath();
      ctx.fill();

      // Left Altitude + Climb & Right Lateral G
      ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = '#f8fafc';
      ctx.fillText(`${Math.round(240 + eased * 185)}m`, 20, 28);
      ctx.fillStyle = '#34d399';
      ctx.fillText(`+${(1.2 + eased * 3.1).toFixed(1)}m/s`, 20, 41);

      ctx.fillStyle = '#94a3b8';
      ctx.fillText('LAT G', w - 62, 27);
      ctx.fillStyle = '#fbbf24';
      ctx.fillText(`${(0.06 + eased * 0.28).toFixed(2)}G`, w - 62, 41);

      // Center heading readout badge
      ctx.fillStyle = '#06b6d4';
      ctx.fillText(`${String(Math.round(hdg)).padStart(3, '0')}°`, w / 2 - 12, 62);

      // Bottom Live Terrain Elevation Cross-Section + glowing dot
      const pts: Array<[number, number]> = [];
      for (let i = 0; i <= 32; i++) {
        const u = i / 32;
        const x = 18 + u * (w - 36);
        const ridge =
          Math.sin(u * Math.PI * 2.4) * 18 +
          Math.cos(u * Math.PI * 5.2) * 8 +
          Math.sin(u * Math.PI) * 16;
        const y = 148 - Math.max(0, ridge + 18);
        pts.push([x, y]);
      }

      const activeIdx = Math.min(pts.length - 1, Math.floor(phase * (pts.length - 1)));
      const [dx, dy] = pts[activeIdx];

      ctx.beginPath();
      pts.forEach(([x, y], idx) => (idx === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
      ctx.lineTo(w - 18, 160);
      ctx.lineTo(18, 160);
      ctx.closePath();
      ctx.fillStyle = 'rgba(34, 211, 238, 0.16)';
      ctx.fill();

      ctx.beginPath();
      pts.forEach(([x, y], idx) => (idx === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 2;
      ctx.stroke();

      // Glowing altitude dot riding terrain curve
      ctx.fillStyle = 'rgba(34, 211, 238, 0.35)';
      ctx.beginPath();
      ctx.arc(dx, dy, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(dx, dy, 3.5, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'volumetricMist': {
      // Sculpted sunlit ridges + drifting cloud shadows + dawn valley mist
      const skyGrad = ctx.createLinearGradient(0, 0, 0, h);
      skyGrad.addColorStop(0, '#4776b8');
      skyGrad.addColorStop(0.55, '#c7b8a8');
      skyGrad.addColorStop(1, '#1e293b');
      ctx.fillStyle = skyGrad;
      ctx.fillRect(0, 0, w, h);

      // Far mountain ridge crisp above the mist
      ctx.fillStyle = '#334155';
      ctx.beginPath();
      ctx.moveTo(0, 108);
      ctx.lineTo(52, 58);
      ctx.lineTo(118, 92);
      ctx.lineTo(184, 46);
      ctx.lineTo(252, 86);
      ctx.lineTo(w, 60);
      ctx.lineTo(w, h);
      ctx.lineTo(0, h);
      ctx.closePath();
      ctx.fill();

      // Valley basin mist layer settling between ridges
      const mistOffset = Math.sin(phase * Math.PI * 2) * 16;
      const mistGrad = ctx.createLinearGradient(0, 74, 0, 146);
      mistGrad.addColorStop(0, 'rgba(226, 236, 245, 0)');
      mistGrad.addColorStop(0.45, `rgba(232, 240, 248, ${(0.42 + eased * 0.32).toFixed(2)})`);
      mistGrad.addColorStop(1, 'rgba(226, 236, 245, 0.08)');
      ctx.fillStyle = mistGrad;
      ctx.fillRect(0, 74, w, 78);

      // Near dark ridge silhouette
      ctx.fillStyle = '#1e293b';
      ctx.beginPath();
      ctx.moveTo(0, 142);
      ctx.quadraticCurveTo(90, 104, 168, 134);
      ctx.quadraticCurveTo(246, 152, w, 118);
      ctx.lineTo(w, h);
      ctx.lineTo(0, h);
      ctx.closePath();
      ctx.fill();

      // Drifting cloud shadow silhouettes across landscape
      for (let i = 0; i < 4; i++) {
        const cx = ((i * 96 + phase * (w + 110) + mistOffset) % (w + 110)) - 55;
        const cy = 62 + (i % 2) * 44;
        const cGrad = ctx.createRadialGradient(cx, cy, 4, cx, cy, 44);
        cGrad.addColorStop(0, 'rgba(15, 23, 42, 0.36)');
        cGrad.addColorStop(1, 'rgba(15, 23, 42, 0)');
        ctx.fillStyle = cGrad;
        ctx.beginPath();
        ctx.ellipse(cx, cy, 48, 22, 0, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = '#f8fafc';
      ctx.fillText('Dawn Valley Mist & Cloud Shadows', 14, 24);
      break;
    }

    case 'transportCrafts3D': {
      // Cycles smoothly: Banking Aero Craft w/ Headlights & Brakes -> Articulated Rail Pod -> Subway Conduit Portal
      const modePhase = Math.floor(phase * 3) % 3;
      const subT = (phase * 3) % 1;

      // Curving night highway / conduit corridor
      ctx.save();
      ctx.strokeStyle = modePhase === 2 ? 'rgba(139, 92, 246, 0.55)' : 'rgba(34, 211, 238, 0.35)';
      ctx.lineWidth = 10;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(22, 134);
      ctx.bezierCurveTo(106, 132, 198, 56, w - 22, 62);
      ctx.stroke();

      ctx.strokeStyle = modePhase === 2 ? '#22d3ee' : modePhase === 1 ? '#fbbf24' : '#22d3ee';
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.restore();

      // Craft position along curve
      const cx = 42 + subT * (w - 84);
      const cy = 128 - easeInOutSine(subT) * 62;
      const bank = Math.sin(subT * Math.PI * 2) * 0.28;
      const isBraking = modePhase === 0 && subT > 0.62;

      if (modePhase === 2) {
        // Subway station portal rings
        for (const [px, py] of [
          [56, 126],
          [w - 56, 66],
        ]) {
          ctx.strokeStyle = '#a78bfa';
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.arc(px, py, 14, 0, Math.PI * 2);
          ctx.stroke();
          ctx.strokeStyle = '#22d3ee';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(px, py, 8, 0, Math.PI * 2);
          ctx.stroke();
        }
      }

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(-0.34 + bank * 0.5);

      // Dual volumetric headlight cones in Car & Rail modes
      if (modePhase !== 2) {
        const coneGrad = ctx.createLinearGradient(8, 0, 74, 0);
        coneGrad.addColorStop(0, 'rgba(255, 255, 255, 0.72)');
        coneGrad.addColorStop(0.45, 'rgba(254, 240, 138, 0.34)');
        coneGrad.addColorStop(1, 'rgba(186, 230, 253, 0)');
        ctx.fillStyle = coneGrad;
        ctx.beginPath();
        ctx.moveTo(10, -5);
        ctx.lineTo(74, -22);
        ctx.lineTo(74, -2);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(10, 5);
        ctx.lineTo(74, 2);
        ctx.lineTo(74, 22);
        ctx.closePath();
        ctx.fill();
      }

      // Crimson brake light flares during deceleration
      if (isBraking) {
        const brakeGrad = ctx.createRadialGradient(-16, 0, 1, -16, 0, 16);
        brakeGrad.addColorStop(0, 'rgba(255, 228, 230, 0.95)');
        brakeGrad.addColorStop(0.45, 'rgba(244, 63, 94, 0.85)');
        brakeGrad.addColorStop(1, 'rgba(244, 63, 94, 0)');
        ctx.fillStyle = brakeGrad;
        ctx.beginPath();
        ctx.arc(-16, 0, 16, 0, Math.PI * 2);
        ctx.fill();
      }

      // Craft body silhouette
      ctx.globalAlpha = modePhase === 2 ? 0.68 : 1;
      ctx.fillStyle =
        modePhase === 0 ? '#22d3ee' : modePhase === 1 ? '#fbbf24' : '#a78bfa';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      if (modePhase === 1) {
        ctx.roundRect(-18, -7, 36, 14, 5);
      } else {
        ctx.moveTo(18, 0);
        ctx.lineTo(-14, -10);
        ctx.lineTo(-10, 0);
        ctx.lineTo(-14, 10);
        ctx.closePath();
      }
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = '#a5f3fc';
      ctx.fillText(
        modePhase === 0
          ? isBraking
            ? 'Aero Craft · Brake Flare'
            : 'Aero Craft · Headlights'
          : modePhase === 1
            ? 'Articulated Rail Pod'
            : 'Subway Conduit Portals',
        14,
        24
      );
      break;
    }

    case 'stopDioramas3D': {
      // Extruded architectural blocks + laser-tethered translucent Glass Diorama Cards
      const orbitShift = Math.sin(phase * Math.PI * 2) * 14;
      const blocks = [
        { x: 46 + orbitShift * 0.4, y: 140, bw: 44, bh: 38 },
        { x: 122 + orbitShift * 0.6, y: 146, bw: 56, bh: 52 },
        { x: 214 + orbitShift * 0.4, y: 138, bw: 48, bh: 40 },
      ];
      for (const b of blocks) {
        ctx.fillStyle = '#162235';
        ctx.fillRect(b.x, b.y - b.bh, b.bw, b.bh);
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.28)';
        ctx.lineWidth = 1;
        ctx.strokeRect(b.x, b.y - b.bh, b.bw, b.bh);
      }

      const cards = [
        {
          ax: 150 + orbitShift * 0.6,
          ay: 108,
          title: 'Prague Castle',
          streak: '14×',
          sub: '42m · LANDMARK',
          highlight: true,
        },
        {
          ax: 238 + orbitShift * 0.4,
          ay: 112,
          title: 'Home',
          streak: '28×',
          sub: '9h · HOME',
          highlight: false,
        },
      ];

      for (const card of cards) {
        const stemTopY = card.ay - 36;
        // Ground footprint dot
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(card.ax, card.ay, 3, 0, Math.PI * 2);
        ctx.fill();

        // Hairline vertical laser tether
        const stemGrad = ctx.createLinearGradient(0, stemTopY, 0, card.ay);
        stemGrad.addColorStop(0, card.highlight ? '#34d399' : '#22d3ee');
        stemGrad.addColorStop(1, 'rgba(255,255,255,0.9)');
        ctx.strokeStyle = stemGrad;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(card.ax, card.ay);
        ctx.lineTo(card.ax, stemTopY);
        ctx.stroke();

        // Translucent floating Glass Diorama Card
        const cw = card.highlight ? 116 : 94;
        const ch = 34;
        const cx = card.ax - cw / 2;
        const cy = stemTopY - ch;
        ctx.fillStyle = 'rgba(10, 15, 28, 0.84)';
        ctx.strokeStyle = card.highlight
          ? `rgba(52, 211, 153, ${(0.55 + eased * 0.4).toFixed(2)})`
          : 'rgba(255, 255, 255, 0.24)';
        ctx.lineWidth = card.highlight ? 1.5 : 1;
        ctx.beginPath();
        ctx.roundRect(cx, cy, cw, ch, 8);
        ctx.fill();
        ctx.stroke();

        ctx.font = '600 9.5px ui-sans-serif, system-ui, sans-serif';
        ctx.fillStyle = '#f8fafc';
        ctx.fillText(card.title, cx + 8, cy + 14);

        ctx.font = '700 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillStyle = '#67e8f9';
        ctx.fillText(card.streak, cx + cw - 24, cy + 14);

        ctx.font = '500 8px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillStyle = '#34d399';
        ctx.fillText(card.sub, cx + 8, cy + 26);
      }

      ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = '#a7f3d0';
      ctx.fillText('Arrival Hero Orbit · 60° Pitch', 14, 24);
      break;
    }

    case 'spaceTimeCube': {
      // Isometric street base grid
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.14)';
      ctx.lineWidth = 1;
      for (let i = 0; i < 6; i++) {
        const y = 112 + i * 11;
        ctx.beginPath();
        ctx.moveTo(22 + i * 10, y);
        ctx.lineTo(w - 22 - i * 4, y - 16);
        ctx.stroke();
      }

      // Compute rising time-ribbon points (ground projection + sky elevation)
      const pts: Array<{ gx: number; gy: number; sy: number; col: string }> = [];
      const steps = 28;
      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        const gx = 32 + u * (w - 64);
        const gy = 148 - Math.sin(u * Math.PI * 1.4) * 18 - u * 10;
        const lift = 14 + u * 86;
        const sy = gy - lift;
        const col = u < 0.35 ? '#34d399' : u < 0.72 ? '#22d3ee' : '#fbbf24';
        pts.push({ gx, gy, sy, col });
      }

      // 1. Translucent vertical ground curtain (alpha ~0.12 for legibility on mini canvas)
      ctx.beginPath();
      ctx.moveTo(pts[0].gx, pts[0].gy);
      for (let i = 0; i < pts.length; i++) {
        ctx.lineTo(pts[i].gx, pts[i].sy);
      }
      for (let i = pts.length - 1; i >= 0; i--) {
        ctx.lineTo(pts[i].gx, pts[i].gy);
      }
      ctx.closePath();
      const curtainGrad = ctx.createLinearGradient(0, 42, 0, 152);
      curtainGrad.addColorStop(0, 'rgba(34, 211, 238, 0.22)');
      curtainGrad.addColorStop(1, 'rgba(34, 211, 238, 0.04)');
      ctx.fillStyle = curtainGrad;
      ctx.fill();

      // 2. Two 3D Glass Dwell Monoliths rising from street to departure altitude
      const monoliths = [
        { idx: 9, w: 18 },
        { idx: 20, w: 22 },
      ];
      for (const m of monoliths) {
        const pt = pts[m.idx];
        const mh = pt.gy - pt.sy + 8;
        ctx.fillStyle = 'rgba(34, 211, 238, 0.24)';
        ctx.strokeStyle = 'rgba(103, 232, 249, 0.75)';
        ctx.lineWidth = 1.1;
        ctx.fillRect(pt.gx - m.w / 2, pt.gy - mh, m.w, mh);
        ctx.strokeRect(pt.gx - m.w / 2, pt.gy - mh, m.w, mh);
        // Glowing top cap
        ctx.fillStyle = 'rgba(110, 231, 183, 0.9)';
        ctx.fillRect(pt.gx - m.w / 2 - 1, pt.gy - mh - 2, m.w + 2, 4);
      }

      // 3. Elevated mode-colored 3D time-ribbon
      ctx.lineWidth = 3.2;
      ctx.lineCap = 'round';
      for (let i = 0; i < pts.length - 1; i++) {
        ctx.strokeStyle = pts[i].col;
        ctx.beginPath();
        ctx.moveTo(pts[i].gx, pts[i].sy);
        ctx.lineTo(pts[i + 1].gx, pts[i + 1].sy);
        ctx.stroke();
      }

      // 4. Live Sky-Beacon 3D sphere + vertical hairline laser plumb-line
      const activeIdx = Math.min(pts.length - 1, Math.floor(phase * (pts.length - 1)));
      const bp = pts[activeIdx];
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.lineWidth = 1.2;
      ctx.setLineDash([3, 2]);
      ctx.beginPath();
      ctx.moveTo(bp.gx, bp.sy);
      ctx.lineTo(bp.gx, bp.gy);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = 'rgba(34, 211, 238, 0.35)';
      ctx.beginPath();
      ctx.arc(bp.gx, bp.sy, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(bp.gx, bp.sy, 4, 0, Math.PI * 2);
      ctx.fill();

      ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = '#a5f3fc';
      ctx.fillText('Space-Time Cube · 35m → 560m', 14, 24);
      break;
    }

    case 'spatialFoley': {
      const modeSpec = foleyState?.modeSpec ?? FOLEY_PREVIEW_MODES[1];
      const speed = foleyState?.speedKmh ?? 42;
      const slip = computeSlipstreamParams(speed);
      const pan = foleyState?.pan ?? Math.sin(elapsedSec * 1.4) * 0.72;
      const audioOn = foleyState?.audioOn ?? false;

      // Deep acoustic chamber background
      const bg = ctx.createLinearGradient(0, 0, 0, h);
      bg.addColorStop(0, '#070b14');
      bg.addColorStop(1, '#0b1220');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);

      // Stereo field concentric arcs
      const cx = w / 2;
      const cy = h * 0.56;
      for (let r = 24; r <= 120; r += 24) {
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(cx, cy, r, Math.PI, Math.PI * 2);
        ctx.stroke();
      }

      // Dynamic velocity-reactive acoustic waveform
      const amp = 10 + Math.min(28, (speed / 120) * 26);
      const freq = 0.03 + (slip.frequencyHz / 920) * 0.07;
      ctx.strokeStyle = modeSpec.color;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      for (let x = 16; x <= w - 16; x += 3) {
        const env = Math.sin(((x - 16) / (w - 32)) * Math.PI);
        const y =
          cy +
          Math.sin(x * freq + elapsedSec * (4 + speed * 0.08)) * amp * env +
          Math.cos(x * freq * 1.8 - elapsedSec * 6.5) * (amp * 0.32) * env;
        if (x === 16) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      // Stereo pan emitter orb
      const orbX = cx + pan * (w * 0.34);
      const orbY = cy - 28;
      ctx.fillStyle = `${modeSpec.color}33`;
      ctx.beginPath();
      ctx.arc(orbX, orbY, 13 + eased * 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = modeSpec.color;
      ctx.beginPath();
      ctx.arc(orbX, orbY, 5, 0, Math.PI * 2);
      ctx.fill();

      ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = '#94a3b8';
      ctx.fillText('L', 14, h - 12);
      ctx.fillText('R', w - 22, h - 12);
      ctx.fillStyle = '#e2e8f0';
      ctx.fillText(
        `${modeSpec.label.toUpperCase()} · ${Math.round(speed)} km/h · ${Math.round(slip.frequencyHz)}Hz${audioOn ? ' · LIVE' : ''}`,
        14,
        22
      );
      break;
    }
  }
}

export function SettingPreviewModal({
  previewId,
  onClose,
}: SettingPreviewModalProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [foleyModeIdx, setFoleyModeIdx] = useState(1);
  const [foleySpeed, setFoleySpeed] = useState(FOLEY_PREVIEW_MODES[1].defaultSpeedKmh);
  const [foleyAudioOn, setFoleyAudioOn] = useState(false);
  const [foleyPan, setFoleyPan] = useState(0);
  const foleyStateRef = useRef({
    modeSpec: FOLEY_PREVIEW_MODES[1],
    speedKmh: FOLEY_PREVIEW_MODES[1].defaultSpeedKmh,
    pan: 0,
    audioOn: false,
  });

  useEffect(() => {
    const spec = FOLEY_PREVIEW_MODES[foleyModeIdx] ?? FOLEY_PREVIEW_MODES[1];
    foleyStateRef.current = {
      modeSpec: spec,
      speedKmh: foleySpeed,
      pan: foleyPan,
      audioOn: foleyAudioOn,
    };
    if (previewId === 'spatialFoley' && foleyAudioOn) {
      spatialFoleyEngine.startPreview(spec.mode, spec.subtype, foleySpeed);
    }
  }, [previewId, foleyModeIdx, foleySpeed, foleyPan, foleyAudioOn]);

  useEffect(() => {
    if (previewId !== 'spatialFoley') {
      setFoleyAudioOn(false);
      spatialFoleyEngine.stopPreview();
      return;
    }
    return () => {
      spatialFoleyEngine.stopPreview();
    };
  }, [previewId]);

  useEffect(() => {
    if (!previewId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [previewId, onClose]);

  useEffect(() => {
    if (!previewId) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const logicalW = 320;
    const logicalH = 176;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(logicalW * dpr);
    canvas.height = Math.round(logicalH * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    let rafId: number | null = null;
    const startedMs = performance.now();

    const tick = (nowMs: number) => {
      drawPreviewFrame(
        ctx,
        logicalW,
        logicalH,
        previewId,
        (nowMs - startedMs) / 1000,
        foleyStateRef.current
      );
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [previewId]);

  if (!previewId) return null;

  const isSpatialFoley = previewId === 'spatialFoley';
  const meta = isSpatialFoley
    ? SOUND_PREVIEW_META.spatialFoley
    : GRAPHICS_PREVIEW_META[previewId];

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center p-5 bg-black/75 cursor-pointer animate-scrim-in"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`${meta.title} Preview`}
    >
      <div
        className="w-full max-w-[356px] rounded-[20px] border border-white/[0.12] bg-[#111317] overflow-hidden shadow-[0_24px_60px_rgba(0,0,0,0.72)] animate-sheet-up"
        style={{ backgroundColor: 'rgba(10, 13, 20, 0.94)' }}
        onClick={(e) => {
          if (isSpatialFoley) {
            e.stopPropagation();
          } else {
            onClose();
          }
        }}
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-white/[0.08] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-cyan-500/15 border border-cyan-400/35 text-[11px] font-mono font-semibold text-cyan-200 shrink-0">
              <Play className="w-2.5 h-2.5 fill-current" />
              <span>{meta.badge}</span>
            </span>
            <h3 className="text-[14px] font-semibold text-white truncate">
              {meta.title}
            </h3>
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onClose();
            }}
            className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.08]"
            aria-label="Close preview"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Dedicated 60fps Seamless Loop Canvas */}
        <div className="p-3.5 space-y-3">
          <div className="rounded-xl overflow-hidden border border-white/[0.1] bg-[#060911]">
            <canvas
              ref={canvasRef}
              className="w-full h-[176px] block"
              aria-hidden="true"
            />
          </div>

          {isSpatialFoley && (
            <div className="space-y-2.5 pt-0.5">
              <div className="flex items-center gap-1 flex-wrap">
                {FOLEY_PREVIEW_MODES.map((m, idx) => {
                  const active = idx === foleyModeIdx;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => {
                        setFoleyModeIdx(idx);
                        setFoleySpeed(m.defaultSpeedKmh);
                        setFoleyAudioOn(true);
                      }}
                      className="px-2 py-1 rounded-lg text-[11px] font-semibold border transition-all"
                      style={{
                        backgroundColor: active ? `${m.color}22` : 'rgba(255,255,255,0.04)',
                        borderColor: active ? `${m.color}88` : 'rgba(255,255,255,0.09)',
                        color: active ? '#f8fafc' : '#94a3b8',
                      }}
                    >
                      {m.label}
                    </button>
                  );
                })}
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-slate-400">Velocity sweep</span>
                  <span className="font-mono text-cyan-200 tabular-nums">
                    {Math.round(foleySpeed)} km/h
                  </span>
                </div>
                <input
                  type="range"
                  min={2}
                  max={240}
                  step={2}
                  value={foleySpeed}
                  onChange={(e) => {
                    setFoleySpeed(Number(e.target.value));
                    if (!foleyAudioOn) setFoleyAudioOn(true);
                  }}
                  className="w-full cursor-pointer"
                  style={{ accentColor: '#22d3ee' }}
                />
              </div>

              <div className="flex items-center justify-between gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    const next = !foleyAudioOn;
                    setFoleyAudioOn(next);
                    if (!next) {
                      spatialFoleyEngine.stopPreview();
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border border-cyan-400/40 bg-cyan-500/15 text-cyan-200 hover:bg-cyan-500/25"
                >
                  {foleyAudioOn ? (
                    <>
                      <VolumeX className="w-3.5 h-3.5" />
                      <span>Mute Preview</span>
                    </>
                  ) : (
                    <>
                      <Volume2 className="w-3.5 h-3.5" />
                      <span>Listen Live</span>
                    </>
                  )}
                </button>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      setFoleyAudioOn(true);
                      setFoleyPan(-0.8);
                      spatialFoleyEngine.unlock();
                      spatialFoleyEngine.triggerStereoCue('diorama', -0.8);
                    }}
                    className="px-2 py-1.5 rounded-lg text-[10px] font-mono font-semibold border border-white/10 bg-white/[0.05] text-slate-200 hover:bg-white/[0.1]"
                  >
                    Diorama L
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setFoleyAudioOn(true);
                      setFoleyPan(0.85);
                      spatialFoleyEngine.unlock();
                      spatialFoleyEngine.triggerStereoCue('ghost_overtake', 0.85);
                    }}
                    className="px-2 py-1.5 rounded-lg text-[10px] font-mono font-semibold border border-emerald-400/30 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25"
                  >
                    Ghost R
                  </button>
                </div>
              </div>
            </div>
          )}

          <p className="text-[13px] text-slate-300 leading-relaxed">
            {meta.caption}
          </p>

          <div className="text-center text-[11px] font-mono text-slate-500">
            {isSpatialFoley ? 'Tap outside or X to close' : 'Tap anywhere to close'}
          </div>
        </div>
      </div>
    </div>
  );
}
