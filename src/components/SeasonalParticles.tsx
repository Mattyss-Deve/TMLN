import { useEffect, useRef } from 'react';
import type { SeasonId } from '../types/timeline';

export interface SeasonalParticle {
  x0: number; // 0..1 normalized start X
  y0: number; // 0..1 normalized start Y
  vx: number; // normalized screens/sec
  vy: number; // normalized screens/sec
  size: number; // base px at 720p reference
  depth: number; // 0.3..1.0 (parallax & bokeh depth)
  phase: number; // 0..2PI
  spinSpeed: number; // rad/sec
  flutterAmp: number; // normalized horizontal sway
  colorIdx: number;
}

const DEFAULT_PARTICLE_COUNT = 56; // Smooth 60fps mobile cap (45-65 range)

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Creates a deterministic reusable pool of seasonal particles (`45`–`65` cap)
 * shared between the live 60fps overlay and the deterministic RenderEngine.
 */
export function createSeasonalParticlePool(
  count = DEFAULT_PARTICLE_COUNT,
  seed = 20250401
): SeasonalParticle[] {
  const rand = mulberry32(seed);
  const clampedCount = Math.max(45, Math.min(65, count));
  const pool: SeasonalParticle[] = [];

  for (let i = 0; i < clampedCount; i++) {
    const depth = 0.32 + rand() * 0.68;
    pool.push({
      x0: rand(),
      y0: rand(),
      vx: 0.014 + rand() * 0.045,
      vy: 0.032 + rand() * 0.078,
      size: 3.2 + depth * 5.8,
      depth,
      phase: rand() * Math.PI * 2,
      spinSpeed: (rand() > 0.5 ? 1 : -1) * (1.1 + rand() * 2.4),
      flutterAmp: 0.012 + rand() * 0.028,
      colorIdx: i % 3,
    });
  }

  return pool;
}

function wrap01(v: number): number {
  const m = v % 1;
  return m < 0 ? m + 1 : m;
}

const SPRING_PETAL_COLORS = ['#fbcfe8', '#f9a8d4', '#fff1f2'] as const;
const AUTUMN_LEAF_COLORS = ['#d97706', '#dc2626', '#eab308'] as const;
const SUMMER_DAY_COLORS = ['#fef08a', '#fde68a', '#fffbeb'] as const;
const SUMMER_FIREFLY_COLORS = ['#fbbf24', '#fde047', '#bef264'] as const;

/**
 * Shared deterministic canvas renderer for all 4 seasonal particle systems.
 * Evaluates exact particle positions from `timeSec` so both live 60fps overlays
 * and exported Render Studio videos render identical smooth atmospheric motion.
 */
export function renderSeasonalParticlesFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  season: SeasonId,
  timeSec: number,
  solarElevationDeg: number,
  pool: SeasonalParticle[]
): void {
  if (width <= 0 || height <= 0 || pool.length === 0) return;

  const scale = Math.min(width, height) / 720;
  const isSummerNight = season === 'summer' && solarElevationDeg < 2;
  const autumnGust =
    season === 'autumn'
      ? Math.pow(Math.max(0, Math.sin(timeSec * 0.45)), 3) * 0.06
      : 0;

  ctx.save();

  for (let i = 0; i < pool.length; i++) {
    const p = pool[i];

    if (season === 'spring') {
      // Soft pink & white cherry blossom petals drifting diagonally with sinusoidal flutter
      const nx = wrap01(
        p.x0 +
          p.vx * 1.15 * timeSec +
          Math.sin(timeSec * 1.85 + p.phase) * p.flutterAmp
      );
      const ny = wrap01(
        p.y0 +
          p.vy * 0.85 * timeSec +
          Math.cos(timeSec * 1.4 + p.phase) * 0.008
      );
      const x = nx * width;
      const y = ny * height;
      const sz = p.size * 0.95 * scale;
      const rot = timeSec * p.spinSpeed * 0.65 + p.phase;
      const tilt = 0.48 + 0.52 * Math.abs(Math.cos(timeSec * 1.9 + p.phase));

      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rot);
      ctx.scale(1, tilt);
      ctx.globalAlpha = 0.42 + p.depth * 0.42;
      ctx.fillStyle = SPRING_PETAL_COLORS[p.colorIdx];

      // Sculpted sakura petal with subtle apical notch
      ctx.beginPath();
      ctx.moveTo(0, -sz);
      ctx.bezierCurveTo(sz * 0.85, -sz * 0.75, sz * 0.75, sz * 0.55, 0, sz);
      ctx.bezierCurveTo(-sz * 0.75, sz * 0.55, -sz * 0.85, -sz * 0.75, 0, -sz);
      ctx.fill();
      ctx.restore();
    } else if (season === 'summer') {
      // Day: warm golden sun-motes rising gently | Night (< 2°): glowing amber fireflies
      const driftX =
        Math.sin(timeSec * (isSummerNight ? 0.95 : 0.45) + p.phase) *
        (isSummerNight ? 0.045 : 0.018);
      const riseSpeed = isSummerNight ? p.vy * 0.28 : p.vy * 0.42;
      const nx = wrap01(p.x0 + p.vx * 0.25 * timeSec + driftX);
      const ny = wrap01(
        p.y0 -
          riseSpeed * timeSec +
          (isSummerNight ? Math.cos(timeSec * 1.2 + p.phase * 1.7) * 0.025 : 0)
      );
      const x = nx * width;
      const y = ny * height;
      const pulse = 0.35 + 0.65 * Math.pow(Math.sin(timeSec * (isSummerNight ? 2.6 : 1.3) + p.phase), 2);
      const r = p.size * (isSummerNight ? 0.72 : 0.62) * scale;
      const color = isSummerNight
        ? SUMMER_FIREFLY_COLORS[p.colorIdx]
        : SUMMER_DAY_COLORS[p.colorIdx];

      const grad = ctx.createRadialGradient(x, y, 0, x, y, r * (isSummerNight ? 2.9 : 2.3));
      grad.addColorStop(0, color);
      grad.addColorStop(0.35, `${color}99`);
      grad.addColorStop(1, `${color}00`);

      ctx.globalAlpha = (isSummerNight ? 0.45 : 0.25) + pulse * (isSummerNight ? 0.52 : 0.35);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(x, y, r * (isSummerNight ? 2.9 : 2.3), 0, Math.PI * 2);
      ctx.fill();

      if (isSummerNight && pulse > 0.55) {
        ctx.fillStyle = '#ffffff';
        ctx.globalAlpha = pulse * 0.85;
        ctx.beginPath();
        ctx.arc(x, y, Math.max(1, r * 0.38), 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (season === 'autumn') {
      // Tumbling amber, crimson & ochre maple leaves with 3D perspective flip + wind gusts
      const nx = wrap01(
        p.x0 +
          (p.vx * 1.25 + autumnGust) * timeSec +
          Math.sin(timeSec * 1.6 + p.phase) * p.flutterAmp * 1.35
      );
      const ny = wrap01(p.y0 + p.vy * 1.05 * timeSec);
      const x = nx * width;
      const y = ny * height;
      const sz = p.size * 1.15 * scale;
      const rot = timeSec * p.spinSpeed * 0.8 + p.phase;
      const flipX = Math.cos(timeSec * p.spinSpeed * 1.35 + p.phase);
      const safeFlip = Math.abs(flipX) < 0.16 ? (flipX < 0 ? -0.16 : 0.16) : flipX;

      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rot);
      ctx.scale(safeFlip, 1);
      ctx.globalAlpha = 0.52 + p.depth * 0.42;
      ctx.fillStyle = AUTUMN_LEAF_COLORS[p.colorIdx];

      // Crisp 3-lobe autumn maple leaf silhouette
      ctx.beginPath();
      ctx.moveTo(0, -sz);
      ctx.lineTo(sz * 0.28, -sz * 0.35);
      ctx.lineTo(sz * 0.92, -sz * 0.28);
      ctx.lineTo(sz * 0.42, sz * 0.15);
      ctx.lineTo(sz * 0.62, sz * 0.68);
      ctx.lineTo(0, sz * 0.38);
      ctx.lineTo(-sz * 0.62, sz * 0.68);
      ctx.lineTo(-sz * 0.42, sz * 0.15);
      ctx.lineTo(-sz * 0.92, -sz * 0.28);
      ctx.lineTo(-sz * 0.28, -sz * 0.35);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    } else {
      // Winter: multi-depth 3D bokeh snowflakes (soft foreground bokeh + crisp mid-ground flakes)
      const speedMult = 0.55 + p.depth * 0.95;
      const nx = wrap01(
        p.x0 +
          p.vx * 0.45 * speedMult * timeSec +
          Math.sin(timeSec * 1.15 + p.phase) * p.flutterAmp * 0.9
      );
      const ny = wrap01(p.y0 + p.vy * 0.95 * speedMult * timeSec);
      const x = nx * width;
      const y = ny * height;
      const isBokehForeground = p.depth > 0.74;
      const r = p.size * (isBokehForeground ? 1.15 : 0.46) * scale;

      if (isBokehForeground) {
        const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
        grad.addColorStop(0, 'rgba(241, 245, 249, 0.72)');
        grad.addColorStop(0.55, 'rgba(224, 242, 254, 0.32)');
        grad.addColorStop(1, 'rgba(224, 242, 254, 0)');
        ctx.globalAlpha = 0.85;
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.globalAlpha = 0.48 + p.depth * 0.46;
        ctx.fillStyle = p.colorIdx === 0 ? '#ffffff' : '#e0f2fe';
        ctx.beginPath();
        ctx.arc(x, y, Math.max(1.2, r), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  ctx.restore();
}

interface SeasonalParticlesProps {
  season: SeasonId;
  solarElevationDeg: number;
  enabled: boolean;
  density?: number; // 0..150 (%)
}

/**
 * Lightweight 60fps pointer-events-none HTML5 canvas overlay rendering
 * hemisphere-aware atmospheric particles (Spring sakura petals, Summer
 * sun-motes / night fireflies, Autumn 3D maple leaves, Winter bokeh snow).
 */
export function SeasonalParticles({
  season,
  solarElevationDeg,
  enabled,
  density = 100,
}: SeasonalParticlesProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const seasonRef = useRef<SeasonId>(season);
  seasonRef.current = season;
  const solarElevRef = useRef<number>(solarElevationDeg);
  solarElevRef.current = solarElevationDeg;
  const activeEnabled = enabled && density > 0;

  useEffect(() => {
    if (!activeEnabled) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const basePool = createSeasonalParticlePool(DEFAULT_PARTICLE_COUNT);
    const desiredCount = Math.max(
      6,
      Math.min(84, Math.round((DEFAULT_PARTICLE_COUNT * density) / 100))
    );
    const pool =
      desiredCount <= basePool.length
        ? basePool.slice(0, desiredCount)
        : [
            ...basePool,
            ...createSeasonalParticlePool(45, 20251129).slice(
              0,
              desiredCount - basePool.length
            ),
          ];
    let rafId: number | null = null;
    const startMs = performance.now();

    const syncCanvasSize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const w = Math.max(1, Math.floor(window.innerWidth));
      const h = Math.max(1, Math.floor(window.innerHeight));
      if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
        canvas.width = Math.floor(w * dpr);
        canvas.height = Math.floor(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    syncCanvasSize();
    window.addEventListener('resize', syncCanvasSize);

    const tick = (nowMs: number) => {
      if (document.visibilityState === 'hidden') {
        rafId = window.requestAnimationFrame(tick);
        return;
      }
      const w = window.innerWidth;
      const h = window.innerHeight;
      ctx.clearRect(0, 0, w, h);
      const elapsedSec = (nowMs - startMs) / 1000;
      renderSeasonalParticlesFrame(
        ctx,
        w,
        h,
        seasonRef.current,
        elapsedSec,
        solarElevRef.current,
        pool
      );
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.removeEventListener('resize', syncCanvasSize);
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    };
  }, [activeEnabled, density]);

  if (!activeEnabled) return null;

  return (
    <canvas
      ref={canvasRef}
      className="fixed inset-0 w-full h-full z-[12] pointer-events-none"
      aria-hidden="true"
    />
  );
}
