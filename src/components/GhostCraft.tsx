import type { GhostMode, TransportMode } from '../types/timeline';
import { clamp } from '../utils/geo';

export type GhostSilhouetteKind =
  | 'BEACON'
  | 'TRANSIT_CRAFT'
  | 'RAIL_POD'
  | 'AIRCRAFT';

export interface GhostCraftUpdateParams {
  visible: boolean;
  mode: TransportMode;
  ghostProfile: GhostMode;
  mapPitchDeg: number;
  enable3D: boolean;
  nowPerfMs: number;
}

export interface GhostCraftRigHandle {
  root: HTMLDivElement;
  update: (params: GhostCraftUpdateParams) => void;
  triggerOvertakeShimmer: (nowPerfMs: number) => void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const OVERTAKE_SHIMMER_DURATION_MS = 950;

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string>
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, v);
  }
  return el;
}

export function resolveGhostSilhouette(mode: TransportMode): GhostSilhouetteKind {
  if (mode === 'FLYING') return 'AIRCRAFT';
  if (mode === 'TRANSIT') return 'RAIL_POD';
  if (mode === 'DRIVING' || mode === 'CYCLING') return 'TRANSIT_CRAFT';
  return 'BEACON';
}

/**
 * Creates a zero-allocation, GPU-composited translucent amber/violet 3D Ghost Craft
 * (`opacity: 0.58`, glowing wireframe/glass rim) positioned purely via CSS
 * `translate3d` / `rotate3d` / `scale3d` at 120Hz.
 */
export function createGhostCraftRig(): GhostCraftRigHandle {
  const root = document.createElement('div');
  root.className = 'relative w-28 h-28 pointer-events-none select-none';
  root.style.willChange = 'transform, opacity';
  root.style.backdropFilter = 'none';
  root.style.display = 'none';

  // Soft spectral halo pool underneath the ghost craft
  const halo = document.createElement('div');
  halo.style.position = 'absolute';
  halo.style.left = '50%';
  halo.style.top = '50%';
  halo.style.width = '64px';
  halo.style.height = '64px';
  halo.style.marginLeft = '-32px';
  halo.style.marginTop = '-32px';
  halo.style.borderRadius = '9999px';
  halo.style.background =
    'radial-gradient(circle, rgba(167, 139, 250, 0.34) 0%, rgba(245, 158, 11, 0.14) 48%, rgba(167, 139, 250, 0) 76%)';
  halo.style.willChange = 'transform, opacity';

  // Overtake shimmer ring (fires purely on GPU when player passes ghost)
  const shimmerRing = document.createElement('div');
  shimmerRing.style.position = 'absolute';
  shimmerRing.style.left = '50%';
  shimmerRing.style.top = '50%';
  shimmerRing.style.width = '54px';
  shimmerRing.style.height = '54px';
  shimmerRing.style.marginLeft = '-27px';
  shimmerRing.style.marginTop = '-27px';
  shimmerRing.style.borderRadius = '9999px';
  shimmerRing.style.border = '2px solid rgba(52, 211, 153, 0.95)';
  shimmerRing.style.boxShadow = '0 0 18px rgba(52, 211, 153, 0.8)';
  shimmerRing.style.opacity = '0';
  shimmerRing.style.willChange = 'transform, opacity';

  // Translucent 3D Ghost Body Container (`opacity: 0.58`)
  const craftBody = document.createElement('div');
  craftBody.style.position = 'absolute';
  craftBody.style.left = '50%';
  craftBody.style.top = '50%';
  craftBody.style.width = '46px';
  craftBody.style.height = '46px';
  craftBody.style.marginLeft = '-23px';
  craftBody.style.marginTop = '-23px';
  craftBody.style.opacity = '0.58';
  craftBody.style.transformStyle = 'preserve-3d';
  craftBody.style.willChange = 'transform, opacity';

  const svg = svgEl('svg', {
    viewBox: '0 0 48 48',
    width: '46',
    height: '46',
  });
  svg.style.overflow = 'visible';

  // Glowing wireframe rim defs
  const beaconGroup = svgEl('g', { display: 'none' });
  const beaconPath = svgEl('path', {
    d: 'M24 6 L11 34 L24 27 L37 34 Z',
    fill: 'rgba(167, 139, 250, 0.34)',
    stroke: '#c4b5fd',
    'stroke-width': '1.7',
    'stroke-linejoin': 'round',
  });
  const beaconSpine = svgEl('path', {
    d: 'M24 9 L24 26',
    stroke: '#fde68a',
    'stroke-width': '1.2',
    'stroke-dasharray': '3 2',
  });
  beaconGroup.appendChild(beaconPath);
  beaconGroup.appendChild(beaconSpine);

  const transitGroup = svgEl('g', { display: 'none' });
  const transitHull = svgEl('path', {
    d: 'M24 5 C18.5 6 14.5 11.5 13.5 19 L12.5 36 C12.5 39 16 41 24 41 C32 41 35.5 39 35.5 36 L34.5 19 C33.5 11.5 29.5 6 24 5 Z',
    fill: 'rgba(167, 139, 250, 0.3)',
    stroke: '#f59e0b',
    'stroke-width': '1.65',
    'stroke-linejoin': 'round',
  });
  const transitWire = svgEl('path', {
    d: 'M24 7 L24 39 M17 18 L31 18 M15.5 29 L32.5 29',
    stroke: 'rgba(253, 230, 138, 0.85)',
    'stroke-width': '1.0',
    'stroke-dasharray': '2.5 2',
  });
  transitGroup.appendChild(transitHull);
  transitGroup.appendChild(transitWire);

  const railGroup = svgEl('g', { display: 'none' });
  const railHull = svgEl('rect', {
    x: '15.5',
    y: '5',
    width: '17',
    height: '38',
    rx: '6',
    fill: 'rgba(245, 158, 11, 0.28)',
    stroke: '#fde68a',
    'stroke-width': '1.6',
    'stroke-dasharray': '4 2',
  });
  const railCenter = svgEl('line', {
    x1: '24',
    y1: '8',
    x2: '24',
    y2: '40',
    stroke: '#c4b5fd',
    'stroke-width': '1.2',
  });
  railGroup.appendChild(railHull);
  railGroup.appendChild(railCenter);

  const aircraftGroup = svgEl('g', { display: 'none' });
  const aircraftHull = svgEl('path', {
    d: 'M24 4 L27 16 L43 27 L42 31 L27 25 L26.5 36 L33 41 L32 43.5 L24 40.5 L16 43.5 L15 41 L21.5 36 L21 25 L6 31 L5 27 L21 16 Z',
    fill: 'rgba(167, 139, 250, 0.3)',
    stroke: '#fde68a',
    'stroke-width': '1.5',
    'stroke-linejoin': 'round',
  });
  aircraftGroup.appendChild(aircraftHull);

  svg.appendChild(beaconGroup);
  svg.appendChild(transitGroup);
  svg.appendChild(railGroup);
  svg.appendChild(aircraftGroup);
  craftBody.appendChild(svg);

  root.appendChild(halo);
  root.appendChild(shimmerRing);
  root.appendChild(craftBody);

  const groups: Record<GhostSilhouetteKind, SVGGElement> = {
    BEACON: beaconGroup,
    TRANSIT_CRAFT: transitGroup,
    RAIL_POD: railGroup,
    AIRCRAFT: aircraftGroup,
  };

  let lastSilhouette: GhostSilhouetteKind | null = null;
  let lastProfile: GhostMode | null = null;
  let shimmerStartMs = -10_000;

  const triggerOvertakeShimmer = (nowPerfMs: number) => {
    shimmerStartMs = nowPerfMs;
  };

  const update = (params: GhostCraftUpdateParams): void => {
    const { visible, mode, ghostProfile, mapPitchDeg, enable3D, nowPerfMs } = params;
    if (!visible) {
      if (root.style.display !== 'none') {
        root.style.display = 'none';
      }
      return;
    }
    if (root.style.display !== 'block') {
      root.style.display = 'block';
    }

    const sil = resolveGhostSilhouette(mode);
    if (sil !== lastSilhouette) {
      if (lastSilhouette) {
        groups[lastSilhouette].setAttribute('display', 'none');
      }
      groups[sil].setAttribute('display', 'block');
      lastSilhouette = sil;
    }

    if (ghostProfile !== lastProfile) {
      lastProfile = ghostProfile;
      const isBest = ghostProfile === 'BEST';
      const stroke = isBest ? '#fbbf24' : '#c4b5fd';
      const fill = isBest ? 'rgba(245, 158, 11, 0.30)' : 'rgba(167, 139, 250, 0.30)';
      const glow = isBest
        ? 'drop-shadow(0 0 11px rgba(245, 158, 11, 0.85))'
        : 'drop-shadow(0 0 11px rgba(167, 139, 250, 0.85))';
      svg.style.filter = glow;
      beaconPath.setAttribute('stroke', stroke);
      beaconPath.setAttribute('fill', fill);
      transitHull.setAttribute('stroke', stroke);
      transitHull.setAttribute('fill', fill);
      railHull.setAttribute('stroke', stroke);
      railHull.setAttribute('fill', fill);
      aircraftHull.setAttribute('stroke', stroke);
      aircraftHull.setAttribute('fill', fill);
      halo.style.background = isBest
        ? 'radial-gradient(circle, rgba(251, 191, 36, 0.34) 0%, rgba(167, 139, 250, 0.14) 50%, rgba(251, 191, 36, 0) 76%)'
        : 'radial-gradient(circle, rgba(167, 139, 250, 0.34) 0%, rgba(245, 158, 11, 0.12) 50%, rgba(167, 139, 250, 0) 76%)';
    }

    // Gentle spectral hover pulse + pitch-reactive 3D tilt (pure CSS translate3d/rotate3d/scale3d)
    const liveTiltX = enable3D ? clamp(mapPitchDeg * 0.56, 8, 36) : 6;
    const hoverScale = 0.96 + 0.04 * Math.sin(nowPerfMs * 0.0045);

    // Overtake shimmer boost when player just passed ghost craft
    const shimmerAgeMs = nowPerfMs - shimmerStartMs;
    let bodyOpacity = 0.58;
    if (shimmerAgeMs >= 0 && shimmerAgeMs <= OVERTAKE_SHIMMER_DURATION_MS) {
      const t = shimmerAgeMs / OVERTAKE_SHIMMER_DURATION_MS;
      const ringScale = 0.75 + t * 1.9;
      const ringOpacity = (1 - t) * 0.92;
      shimmerRing.style.opacity = ringOpacity.toFixed(2);
      shimmerRing.style.transform = `translate3d(0, 0, 0) scale3d(${ringScale.toFixed(
        2
      )}, ${ringScale.toFixed(2)}, 1)`;
      bodyOpacity = 0.58 + Math.sin(t * Math.PI) * 0.32;
    } else if (shimmerRing.style.opacity !== '0') {
      shimmerRing.style.opacity = '0';
    }

    craftBody.style.opacity = bodyOpacity.toFixed(2);
    craftBody.style.transform = `translate3d(0, 0, 0) perspective(260px) rotate3d(1, 0, 0, ${liveTiltX.toFixed(
      1
    )}deg) scale3d(${hoverScale.toFixed(3)}, ${hoverScale.toFixed(3)}, 1)`;
  };

  return { root, update, triggerOvertakeShimmer };
}
