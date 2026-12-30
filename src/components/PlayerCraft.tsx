import type {
  ActivitySubtype,
  MapStyleId,
  TelemetryFrame,
  TransportMode,
  Trip,
} from '../types/timeline';
import { clamp, haversineMeters, MODE_COLORS } from '../utils/geo';

export type CraftSilhouetteKind =
  | 'BEACON'
  | 'TRANSIT_CRAFT'
  | 'RAIL_POD'
  | 'AIRCRAFT'
  | 'SUBWAY_GHOST'
  | 'CLASSIC_CHEVRON';

/**
 * Resolves the active 3D Transport Craft silhouette for the current segment.
 * Pro / 7-Day Trial unlocks Swept-Wing Aircraft (`FLYING`) and Subterranean
 * Ghost-Beacon (`IN_SUBWAY`). Toggling off 3D Crafts reverts cleanly to the
 * lightweight Classic Chevron.
 */
export function resolveCraftSilhouette(
  mode: TransportMode,
  subtype: ActivitySubtype,
  isPro: boolean,
  enabled3DCrafts: boolean
): CraftSilhouetteKind {
  if (!enabled3DCrafts) return 'CLASSIC_CHEVRON';
  if (isPro && subtype === 'SUBWAY') return 'SUBWAY_GHOST';
  if (isPro && (mode === 'FLYING' || subtype === 'FLYING')) return 'AIRCRAFT';
  if (
    subtype === 'TRAM' ||
    subtype === 'TRAIN' ||
    (mode === 'TRANSIT' && subtype !== 'BUS' && subtype !== 'SUBWAY')
  ) {
    return 'RAIL_POD';
  }
  if (mode === 'DRIVING' || mode === 'CYCLING' || subtype === 'BUS') {
    return 'TRANSIT_CRAFT';
  }
  return 'BEACON';
}

/**
 * Computes volumetric dual-headlight cone opacity (`0..1`) in Night (`DARK`),
 * Dynamic dusk/night (`solarElevationDeg < 4°`), and `LiDAR` map modes for
 * driving, rail, and cycling crafts (Pro / 7-Day Trial).
 */
export function computeVolumetricHeadlightOpacity(
  mapStyle: MapStyleId,
  solarElevationDeg: number,
  isPro: boolean,
  enabled3DCrafts: boolean,
  silhouette: CraftSilhouetteKind,
  isStationary: boolean
): number {
  if (!isPro || !enabled3DCrafts) return 0;
  if (silhouette !== 'TRANSIT_CRAFT' && silhouette !== 'RAIL_POD') return 0;

  let nightFactor = 0;
  if (mapStyle === 'DARK') {
    nightFactor = 0.94;
  } else if (mapStyle === 'lidar') {
    nightFactor = 0.88;
  } else if (mapStyle === 'DYNAMIC') {
    // Smooth dusk/night ramp below +4° solar elevation
    nightFactor = clamp((4 - solarElevationDeg) / 10, 0, 1);
  }
  if (nightFactor <= 0.02) return 0;
  return Number((nightFactor * (isStationary ? 0.42 : 1)).toFixed(3));
}

/**
 * Builds the `chronomap-subway-portals` GeoJSON FeatureCollection containing
 * glowing Subway Station Portal Rings at every `IN_SUBWAY` entry and exit
 * coordinate (deduplicated within 25m).
 */
export function buildSubwayPortalsGeoJson(
  trip: Trip | null
): GeoJSON.FeatureCollection {
  if (!trip || trip.segments.length === 0 || trip.waypoints.length === 0) {
    return { type: 'FeatureCollection', features: [] };
  }

  const portals: Array<{ lat: number; lng: number; kind: 'entry' | 'exit'; segId: string }> = [];
  const pushUnique = (lat: number, lng: number, kind: 'entry' | 'exit', segId: string) => {
    for (let i = 0; i < portals.length; i++) {
      if (haversineMeters(portals[i].lat, portals[i].lng, lat, lng) < 25) {
        return;
      }
    }
    portals.push({ lat, lng, kind, segId });
  };

  for (let i = 0; i < trip.segments.length; i++) {
    const seg = trip.segments[i];
    if (seg.kind !== 'ACTIVITY' || seg.subtype !== 'SUBWAY') continue;
    const startWp = trip.waypoints[clamp(seg.startWaypointIndex, 0, trip.waypoints.length - 1)];
    const endWp = trip.waypoints[clamp(seg.endWaypointIndex, 0, trip.waypoints.length - 1)];
    if (startWp) pushUnique(startWp.lat, startWp.lng, 'entry', seg.id);
    if (endWp) pushUnique(endWp.lat, endWp.lng, 'exit', seg.id);
  }

  return {
    type: 'FeatureCollection',
    features: portals.map((p, idx) => ({
      type: 'Feature',
      properties: {
        id: `subway-portal-${idx}`,
        portalKind: p.kind,
        segmentId: p.segId,
      },
      geometry: {
        type: 'Point',
        coordinates: [p.lng, p.lat],
      },
    })),
  };
}

export interface PlayerCraftUpdateParams {
  frame: TelemetryFrame;
  mapPitchDeg: number;
  enable3D: boolean;
  mapStyle: MapStyleId;
  solarElevationDeg: number;
  solarAzimuthDeg: number;
  shadowDxPx: number;
  shadowDyPx: number;
  shadowOpacity: number;
  groundPoolOpacity: number;
  isPro: boolean;
  enabled3DCrafts: boolean;
  nowPerfMs: number;
}

export interface PlayerCraftRigHandle {
  root: HTMLDivElement;
  update: (params: PlayerCraftUpdateParams) => void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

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

/**
 * Creates a zero-allocation, GPU-composited 3D Transport Craft DOM rig driven
 * purely by CSS `translate3d` / `rotate3d` / `scale3d` transforms at 120Hz.
 * Mounts all 6 craft silhouettes once and toggles visibility strictly on mode
 * transitions to avoid any heap allocations or GC churn during playback.
 */
export function createPlayerCraftRig(): PlayerCraftRigHandle {
  const root = document.createElement('div');
  root.className = 'relative w-32 h-32 pointer-events-none select-none';
  root.style.willChange = 'transform';
  root.style.backdropFilter = 'none';

  // 1. Grounded Radial Illumination Pool (mode-tinted pool, intensifies gracefully at dusk/night)
  const groundPool = document.createElement('div');
  groundPool.style.position = 'absolute';
  groundPool.style.left = '50%';
  groundPool.style.top = '50%';
  groundPool.style.width = '78px';
  groundPool.style.height = '78px';
  groundPool.style.transform = 'translate3d(-50%, -50%, 0)';
  groundPool.style.borderRadius = '9999px';
  groundPool.style.pointerEvents = 'none';
  groundPool.style.willChange = 'opacity';
  groundPool.style.background =
    'radial-gradient(circle, rgba(56, 189, 248, 0.34) 0%, rgba(56, 189, 248, 0.14) 44%, rgba(56, 189, 248, 0) 76%)';
  groundPool.style.opacity = '0.24';

  // 1b. Grounded Radial Contact Shadow directly beneath 3D craft silhouette (anchors craft into streetscape)
  const contactShadow = document.createElement('div');
  contactShadow.style.position = 'absolute';
  contactShadow.style.left = '50%';
  contactShadow.style.top = '50%';
  contactShadow.style.width = '34px';
  contactShadow.style.height = '34px';
  contactShadow.style.marginLeft = '-17px';
  contactShadow.style.marginTop = '-15px';
  contactShadow.style.borderRadius = '9999px';
  contactShadow.style.pointerEvents = 'none';
  contactShadow.style.willChange = 'transform, opacity';
  contactShadow.style.background =
    'radial-gradient(circle, rgba(2, 6, 16, 0.72) 0%, rgba(2, 6, 16, 0.36) 44%, rgba(2, 6, 16, 0) 78%)';
  contactShadow.style.opacity = '0.72';

  // 2. Dual Volumetric Headlight Cones (forward-projecting left & right beams)
  const headlightsWrap = document.createElement('div');
  headlightsWrap.style.position = 'absolute';
  headlightsWrap.style.left = '50%';
  headlightsWrap.style.top = '50%';
  headlightsWrap.style.width = '112px';
  headlightsWrap.style.height = '136px';
  headlightsWrap.style.marginLeft = '-56px';
  headlightsWrap.style.marginTop = '-114px';
  headlightsWrap.style.pointerEvents = 'none';
  headlightsWrap.style.opacity = '0';
  headlightsWrap.style.willChange = 'transform, opacity';
  headlightsWrap.style.transformOrigin = '50% 84%';

  const makeBeam = (leftPct: string, skewDeg: number) => {
    const beam = document.createElement('div');
    beam.style.position = 'absolute';
    beam.style.left = leftPct;
    beam.style.bottom = '16px';
    beam.style.width = '46px';
    beam.style.height = '108px';
    beam.style.marginLeft = '-23px';
    beam.style.transformOrigin = '50% 100%';
    beam.style.transform = `translate3d(0, 0, 0) rotate(${skewDeg}deg)`;
    beam.style.background =
      'linear-gradient(to top, rgba(255, 255, 255, 0.72) 0%, rgba(254, 249, 195, 0.36) 30%, rgba(186, 230, 253, 0.12) 66%, rgba(186, 230, 253, 0) 100%)';
    beam.style.clipPath = 'polygon(44% 100%, 56% 100%, 96% 0%, 4% 0%)';
    return beam;
  };
  const leftBeam = makeBeam('43%', -6);
  const rightBeam = makeBeam('57%', 6);
  headlightsWrap.appendChild(leftBeam);
  headlightsWrap.appendChild(rightBeam);

  // 3. Crimson Deceleration Tail / Brake Light Flares (dual rear crimson bloom)
  const brakeWrap = document.createElement('div');
  brakeWrap.style.position = 'absolute';
  brakeWrap.style.left = '50%';
  brakeWrap.style.top = '50%';
  brakeWrap.style.width = '36px';
  brakeWrap.style.height = '28px';
  brakeWrap.style.marginLeft = '-18px';
  brakeWrap.style.marginTop = '8px';
  brakeWrap.style.pointerEvents = 'none';
  brakeWrap.style.opacity = '0';
  brakeWrap.style.willChange = 'transform, opacity';

  const makeBrakeFlare = (leftPx: number) => {
    const flare = document.createElement('div');
    flare.style.position = 'absolute';
    flare.style.left = `${leftPx}px`;
    flare.style.top = '0px';
    flare.style.width = '14px';
    flare.style.height = '20px';
    flare.style.borderRadius = '9999px';
    flare.style.background =
      'radial-gradient(ellipse at 50% 25%, rgba(255, 228, 230, 0.96) 0%, rgba(244, 63, 94, 0.85) 34%, rgba(225, 29, 72, 0.28) 68%, rgba(225, 29, 72, 0) 100%)';
    return flare;
  };
  brakeWrap.appendChild(makeBrakeFlare(4));
  brakeWrap.appendChild(makeBrakeFlare(18));

  // 4. Directional Solar Shadow
  const shadow = document.createElement('div');
  shadow.style.position = 'absolute';
  shadow.style.left = '50%';
  shadow.style.top = '50%';
  shadow.style.width = '24px';
  shadow.style.height = '26px';
  shadow.style.marginLeft = '-12px';
  shadow.style.marginTop = '-13px';
  shadow.style.borderRadius = '9999px';
  shadow.style.background =
    'radial-gradient(circle, rgba(2, 6, 23, 0.72) 0%, rgba(2, 6, 23, 0.28) 46%, rgba(2, 6, 23, 0) 76%)';
  shadow.style.opacity = '0';
  shadow.style.willChange = 'transform, opacity';

  // 5. Rhythmic Walking/Running Cadence Pulse Ring
  const cadenceRing = document.createElement('div');
  cadenceRing.style.position = 'absolute';
  cadenceRing.style.left = '50%';
  cadenceRing.style.top = '50%';
  cadenceRing.style.width = '38px';
  cadenceRing.style.height = '38px';
  cadenceRing.style.marginLeft = '-19px';
  cadenceRing.style.marginTop = '-19px';
  cadenceRing.style.borderRadius = '9999px';
  cadenceRing.style.border = '1.5px solid #34d399';
  cadenceRing.style.backgroundColor = 'rgba(52, 211, 153, 0.14)';
  cadenceRing.style.opacity = '0';
  cadenceRing.style.willChange = 'transform, opacity';

  // 6. Stationary Sonar Stop Rings
  const sonarWrap = document.createElement('div');
  sonarWrap.style.position = 'absolute';
  sonarWrap.style.inset = '0';
  sonarWrap.style.pointerEvents = 'none';
  sonarWrap.style.opacity = '0';
  sonarWrap.style.transition = 'opacity 220ms ease';

  const sonar1 = document.createElement('div');
  sonar1.className = 'puck-sonar-ring absolute left-1/2 top-1/2 w-10 h-10 rounded-full border';
  sonar1.style.borderColor = '#22d3ee';
  sonar1.style.backgroundColor = 'rgba(34, 211, 238, 0.22)';

  const sonar2 = document.createElement('div');
  sonar2.className = 'puck-sonar-ring-delay absolute left-1/2 top-1/2 w-10 h-10 rounded-full border';
  sonar2.style.borderColor = '#22d3ee';
  sonar2.style.backgroundColor = 'rgba(34, 211, 238, 0.14)';
  sonarWrap.appendChild(sonar1);
  sonarWrap.appendChild(sonar2);

  // 7. LiDAR Ground Sonar Rings
  const lidarScanWrap = document.createElement('div');
  lidarScanWrap.style.position = 'absolute';
  lidarScanWrap.style.inset = '0';
  lidarScanWrap.style.pointerEvents = 'none';
  lidarScanWrap.style.opacity = '0';
  lidarScanWrap.style.transition = 'opacity 260ms ease';

  const lidarRing1 = document.createElement('div');
  lidarRing1.className = 'lidar-scan-ring absolute left-1/2 top-1/2 w-14 h-14 rounded-full border-2';
  lidarRing1.style.borderColor = '#22d3ee';
  lidarRing1.style.backgroundColor = 'rgba(6, 182, 212, 0.14)';
  lidarRing1.style.boxShadow = '0 0 18px rgba(34, 211, 238, 0.55)';

  const lidarRing2 = document.createElement('div');
  lidarRing2.className = 'lidar-scan-ring-delay absolute left-1/2 top-1/2 w-14 h-14 rounded-full border';
  lidarRing2.style.borderColor = '#06b6d4';
  lidarRing2.style.backgroundColor = 'rgba(34, 211, 238, 0.08)';
  lidarScanWrap.appendChild(lidarRing1);
  lidarScanWrap.appendChild(lidarRing2);

  // 8. Pitch-Reactive 3D Craft Body Container (pure CSS translate3d/rotate3d/scale3d)
  const craftBody = document.createElement('div');
  craftBody.style.position = 'absolute';
  craftBody.style.left = '50%';
  craftBody.style.top = '50%';
  craftBody.style.width = '48px';
  craftBody.style.height = '48px';
  craftBody.style.marginLeft = '-24px';
  craftBody.style.marginTop = '-24px';
  craftBody.style.transformStyle = 'preserve-3d';
  craftBody.style.willChange = 'transform, opacity';

  const craftSvg = svgEl('svg', {
    viewBox: '0 0 48 48',
    width: '48',
    height: '48',
  });
  craftSvg.style.overflow = 'visible';

  // --- Silhouette A: Walking / Running Tactical Dual-Fin Beacon Chevron ---
  const beaconGroup = svgEl('g', { display: 'none' });
  const beaconLeftFin = svgEl('path', {
    d: 'M24 6 L11 33 L21 26.5 L24 30 Z',
    fill: '#34d399',
    stroke: '#ffffff',
    'stroke-width': '1.2',
    'stroke-linejoin': 'round',
  });
  const beaconRightFin = svgEl('path', {
    d: 'M24 6 L37 33 L27 26.5 L24 30 Z',
    fill: '#10b981',
    'fill-opacity': '0.82',
    stroke: '#ffffff',
    'stroke-width': '1.2',
    'stroke-linejoin': 'round',
  });
  const beaconCore = svgEl('circle', {
    cx: '24',
    cy: '21',
    r: '3.2',
    fill: '#ffffff',
  });
  beaconGroup.appendChild(beaconLeftFin);
  beaconGroup.appendChild(beaconRightFin);
  beaconGroup.appendChild(beaconCore);

  // --- Silhouette B: Car / Bus / Cycling Sculpted Aerodynamic Transit Craft ---
  const transitCraftGroup = svgEl('g', { display: 'none' });
  const craftHullLeft = svgEl('path', {
    d: 'M24 5 C19 6 15 11 14 19 L13 36 C13 39 16 41 24 41 Z',
    fill: '#22d3ee',
    stroke: '#ffffff',
    'stroke-width': '1.15',
    'stroke-linejoin': 'round',
  });
  const craftHullRight = svgEl('path', {
    d: 'M24 5 C29 6 33 11 34 19 L35 36 C35 39 32 41 24 41 Z',
    fill: '#0891b2',
    'fill-opacity': '0.86',
    stroke: '#ffffff',
    'stroke-width': '1.15',
    'stroke-linejoin': 'round',
  });
  const craftCanopy = svgEl('path', {
    d: 'M24 12 C20.5 12.5 18 16 17.5 22 L30.5 22 C30 16 27.5 12.5 24 12 Z',
    fill: '#0f172a',
    'fill-opacity': '0.85',
    stroke: 'rgba(255,255,255,0.75)',
    'stroke-width': '0.8',
  });
  const craftSheen = svgEl('path', {
    d: 'M24 7 L24 39',
    stroke: 'rgba(255,255,255,0.72)',
    'stroke-width': '1.1',
    'stroke-linecap': 'round',
  });
  const craftBrakeBar = svgEl('rect', {
    x: '15.5',
    y: '38.2',
    width: '17',
    height: '2.6',
    rx: '1.3',
    fill: '#fb7185',
    opacity: '0.38',
  });
  transitCraftGroup.appendChild(craftHullLeft);
  transitCraftGroup.appendChild(craftHullRight);
  transitCraftGroup.appendChild(craftCanopy);
  transitCraftGroup.appendChild(craftSheen);
  transitCraftGroup.appendChild(craftBrakeBar);

  // --- Silhouette C: Tram / Train Sleek Articulated Rail Pod ---
  const railPodGroup = svgEl('g', { display: 'none' });
  const railNose = svgEl('rect', {
    x: '16',
    y: '4',
    width: '16',
    height: '20',
    rx: '6',
    fill: '#fbbf24',
    stroke: '#ffffff',
    'stroke-width': '1.15',
  });
  const railJoint = svgEl('rect', {
    x: '18.5',
    y: '23',
    width: '11',
    height: '3.5',
    rx: '1',
    fill: '#1e293b',
  });
  const railRear = svgEl('rect', {
    x: '16.5',
    y: '26',
    width: '15',
    height: '18',
    rx: '5',
    fill: '#d97706',
    stroke: '#ffffff',
    'stroke-width': '1.1',
  });
  // Warm illuminated cabin window slits
  const railWindows = svgEl('g', { fill: '#fef08a', opacity: '0.94' });
  for (const wy of [10, 14.5, 19, 29.5, 34, 38.5]) {
    railWindows.appendChild(
      svgEl('rect', { x: '17.2', y: String(wy), width: '2.2', height: '3.1', rx: '0.7' })
    );
    railWindows.appendChild(
      svgEl('rect', { x: '28.6', y: String(wy), width: '2.2', height: '3.1', rx: '0.7' })
    );
  }
  // Electric pantograph glint atop roof
  const railPantograph = svgEl('path', {
    d: 'M20 15 L24 11 L28 15 M21 13 L27 13',
    fill: 'none',
    stroke: '#67e8f9',
    'stroke-width': '1.35',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  });
  const railSpark = svgEl('circle', {
    cx: '24',
    cy: '11',
    r: '2.2',
    fill: '#e0f2fe',
    opacity: '0.85',
  });
  railPodGroup.appendChild(railRear);
  railPodGroup.appendChild(railJoint);
  railPodGroup.appendChild(railNose);
  railPodGroup.appendChild(railWindows);
  railPodGroup.appendChild(railPantograph);
  railPodGroup.appendChild(railSpark);

  // --- Silhouette D: Flying Swept-Wing Aircraft with Dual Wingtip Contrail Ribbons (Pro) ---
  const aircraftGroup = svgEl('g', { display: 'none' });
  const contrailLeft = svgEl('path', {
    d: 'M7 29 L5 58',
    stroke: 'rgba(224, 242, 254, 0.65)',
    'stroke-width': '2',
    'stroke-linecap': 'round',
  });
  const contrailRight = svgEl('path', {
    d: 'M41 29 L43 58',
    stroke: 'rgba(224, 242, 254, 0.65)',
    'stroke-width': '2',
    'stroke-linecap': 'round',
  });
  const aircraftWings = svgEl('path', {
    d: 'M24 4 L27 16 L43 27 L42 31 L27 25 L26.5 36 L33 41 L32 43.5 L24 40.5 L16 43.5 L15 41 L21.5 36 L21 25 L6 31 L5 27 L21 16 Z',
    fill: '#38bdf8',
    stroke: '#ffffff',
    'stroke-width': '1.15',
    'stroke-linejoin': 'round',
  });
  const aircraftSpine = svgEl('path', {
    d: 'M24 6 L24 39',
    stroke: 'rgba(255,255,255,0.9)',
    'stroke-width': '1.35',
    'stroke-linecap': 'round',
  });
  aircraftGroup.appendChild(contrailLeft);
  aircraftGroup.appendChild(contrailRight);
  aircraftGroup.appendChild(aircraftWings);
  aircraftGroup.appendChild(aircraftSpine);

  // --- Silhouette E: Subterranean Subway Ghost-Beacon (opacity 0.65, Pro) ---
  const subwayGroup = svgEl('g', { display: 'none', opacity: '0.65' });
  const subwayRing = svgEl('circle', {
    cx: '24',
    cy: '24',
    r: '15',
    fill: 'rgba(139, 92, 246, 0.22)',
    stroke: '#22d3ee',
    'stroke-width': '1.5',
    'stroke-dasharray': '5 3',
  });
  const subwayPod = svgEl('path', {
    d: 'M24 8 L33 31 L24 26 L15 31 Z',
    fill: '#a78bfa',
    stroke: '#67e8f9',
    'stroke-width': '1.4',
    'stroke-linejoin': 'round',
  });
  const subwayCore = svgEl('circle', {
    cx: '24',
    cy: '21',
    r: '2.8',
    fill: '#e0f2fe',
  });
  subwayGroup.appendChild(subwayRing);
  subwayGroup.appendChild(subwayPod);
  subwayGroup.appendChild(subwayCore);

  // --- Silhouette F: Classic Lightweight 2D/3D Chevron Fallback ---
  const classicGroup = svgEl('g', { display: 'block' });
  const classicLeft = svgEl('path', {
    d: 'M24 7 L10 38 L24 30 Z',
    fill: '#22d3ee',
    stroke: '#ffffff',
    'stroke-width': '1.25',
    'stroke-linejoin': 'round',
  });
  const classicRight = svgEl('path', {
    d: 'M24 7 L38 38 L24 30 Z',
    fill: '#0ea5e9',
    'fill-opacity': '0.74',
    stroke: '#ffffff',
    'stroke-width': '1.25',
    'stroke-linejoin': 'round',
  });
  const classicSpine = svgEl('path', {
    d: 'M24 9 L24 29',
    stroke: 'rgba(255,255,255,0.92)',
    'stroke-width': '1.4',
    'stroke-linecap': 'round',
  });
  classicGroup.appendChild(classicLeft);
  classicGroup.appendChild(classicRight);
  classicGroup.appendChild(classicSpine);

  craftSvg.appendChild(beaconGroup);
  craftSvg.appendChild(transitCraftGroup);
  craftSvg.appendChild(railPodGroup);
  craftSvg.appendChild(aircraftGroup);
  craftSvg.appendChild(subwayGroup);
  craftSvg.appendChild(classicGroup);
  craftBody.appendChild(craftSvg);

  root.appendChild(groundPool);
  root.appendChild(contactShadow);
  root.appendChild(headlightsWrap);
  root.appendChild(brakeWrap);
  root.appendChild(shadow);
  root.appendChild(lidarScanWrap);
  root.appendChild(sonarWrap);
  root.appendChild(cadenceRing);
  root.appendChild(craftBody);

  const silhouetteGroups: Record<CraftSilhouetteKind, SVGGElement> = {
    BEACON: beaconGroup,
    TRANSIT_CRAFT: transitCraftGroup,
    RAIL_POD: railPodGroup,
    AIRCRAFT: aircraftGroup,
    SUBWAY_GHOST: subwayGroup,
    CLASSIC_CHEVRON: classicGroup,
  };

  let lastSilhouette: CraftSilhouetteKind | null = null;
  let lastModeColor = '';

  const update = (params: PlayerCraftUpdateParams): void => {
    const {
      frame,
      mapPitchDeg,
      enable3D,
      mapStyle,
      solarElevationDeg,
      solarAzimuthDeg,
      shadowDxPx,
      shadowDyPx,
      shadowOpacity,
      groundPoolOpacity,
      isPro,
      enabled3DCrafts,
      nowPerfMs,
    } = params;

    const silhouette = resolveCraftSilhouette(
      frame.mode,
      frame.activitySubtype,
      isPro,
      enabled3DCrafts
    );

    if (silhouette !== lastSilhouette) {
      if (lastSilhouette) {
        silhouetteGroups[lastSilhouette].setAttribute('display', 'none');
      }
      silhouetteGroups[silhouette].setAttribute('display', 'block');
      lastSilhouette = silhouette;
    }

    const modeColor =
      silhouette === 'SUBWAY_GHOST'
        ? '#a78bfa'
        : silhouette === 'AIRCRAFT'
          ? '#38bdf8'
          : MODE_COLORS[frame.mode];

    if (modeColor !== lastModeColor) {
      lastModeColor = modeColor;
      craftSvg.style.filter =
        silhouette === 'SUBWAY_GHOST'
          ? 'drop-shadow(0 0 11px rgba(139, 92, 246, 0.85))'
          : `drop-shadow(0 3px 9px ${modeColor})`;
      beaconLeftFin.setAttribute('fill', modeColor);
      beaconRightFin.setAttribute('fill', modeColor);
      craftHullLeft.setAttribute('fill', modeColor);
      craftHullRight.setAttribute('fill', modeColor);
      classicLeft.setAttribute('fill', modeColor);
      classicRight.setAttribute('fill', modeColor);
      sonar1.style.borderColor = modeColor;
      sonar1.style.backgroundColor = `${modeColor}36`;
      sonar2.style.borderColor = modeColor;
      sonar2.style.backgroundColor = `${modeColor}22`;
      cadenceRing.style.borderColor = modeColor;
      cadenceRing.style.backgroundColor = `${modeColor}24`;
      groundPool.style.background = `radial-gradient(circle, ${modeColor}52 0%, ${modeColor}22 44%, ${modeColor}00 76%)`;
    }

    // 1. Live pitch-reactive & physical roll/bank 3D transform (pure GPU translate3d/rotate3d/scale3d)
    const liveTiltX = enable3D
      ? clamp(mapPitchDeg * 0.56, 8, 36)
      : 6;
    const rollDeg = clamp(frame.craftRollDeg, -18, 18);
    // Subtle solar-azimuth specular lift & rail glint modulation
    const relSunRad = ((solarAzimuthDeg - frame.bearing) * Math.PI) / 180;
    const solarSpecular = 0.5 + 0.5 * Math.cos(relSunRad);
    const scaleFactor =
      silhouette === 'AIRCRAFT'
        ? 1.14
        : silhouette === 'RAIL_POD'
          ? 1.06
          : silhouette === 'SUBWAY_GHOST'
            ? 0.96
            : 1.0;

    craftBody.style.transform = `translate3d(0, 0, 0) perspective(260px) rotate3d(1, 0, 0, ${liveTiltX.toFixed(
      1
    )}deg) rotate3d(0, 1, 0, ${(rollDeg * 1.1).toFixed(1)}deg) rotate3d(0, 0, 1, ${(
      rollDeg * 0.35
    ).toFixed(1)}deg) scale3d(${scaleFactor}, ${scaleFactor}, 1)`;
    craftBody.style.opacity = silhouette === 'SUBWAY_GHOST' ? '0.65' : '1';

    // Specular highlight & electric pantograph glint
    if (silhouette === 'TRANSIT_CRAFT') {
      craftSheen.setAttribute('stroke-opacity', (0.42 + solarSpecular * 0.52).toFixed(2));
    } else if (silhouette === 'RAIL_POD') {
      const sparkFlicker =
        frame.speedKmh > 3
          ? 0.45 + 0.55 * Math.abs(Math.sin(nowPerfMs * 0.014))
          : 0.25;
      railSpark.setAttribute('opacity', sparkFlicker.toFixed(2));
    }

    // 2. Rhythmic cadence pulse ring when walking/running
    const isStationary = frame.speedKmh < 1.5 || frame.mode === 'STILL';
    if (silhouette === 'BEACON' && !isStationary) {
      const cadenceHz = frame.activitySubtype === 'RUNNING' ? 2.8 : 1.75;
      const cycle = ((nowPerfMs / 1000) * cadenceHz) % 1;
      const ringScale = 0.72 + cycle * 0.85;
      const ringAlpha = (1 - cycle) * 0.65;
      cadenceRing.style.opacity = ringAlpha.toFixed(2);
      cadenceRing.style.transform = `translate3d(0, 0, 0) scale3d(${ringScale.toFixed(
        2
      )}, ${ringScale.toFixed(2)}, 1)`;
    } else {
      cadenceRing.style.opacity = '0';
    }

    // 3. Dual Volumetric Headlight Cones (Night, Dynamic dusk/night, LiDAR on Pro)
    const headlightOpacity = computeVolumetricHeadlightOpacity(
      mapStyle,
      solarElevationDeg,
      isPro,
      enabled3DCrafts,
      silhouette,
      isStationary
    );
    headlightsWrap.style.opacity = String(headlightOpacity);
    if (headlightOpacity > 0.01) {
      const beamLengthScale = 0.88 + clamp(frame.speedKmh / 95, 0, 0.34);
      headlightsWrap.style.transform = `translate3d(0, 0, 0) scale3d(1, ${beamLengthScale.toFixed(
        2
      )}, 1)`;
    }

    // 4. Crimson Tail / Brake Light Flares driven by instantaneous deceleration dv/dt (Pro)
    const showBrake =
      isPro &&
      enabled3DCrafts &&
      (silhouette === 'TRANSIT_CRAFT' || silhouette === 'RAIL_POD') &&
      frame.brakeIntensity > 0.06;
    if (showBrake) {
      const flareScale = 0.82 + frame.brakeIntensity * 0.48;
      brakeWrap.style.opacity = clamp(frame.brakeIntensity * 0.96, 0, 0.96).toFixed(2);
      brakeWrap.style.transform = `translate3d(0, 0, 0) scale3d(${flareScale.toFixed(
        2
      )}, ${flareScale.toFixed(2)}, 1)`;
      craftBrakeBar.setAttribute('opacity', clamp(0.45 + frame.brakeIntensity * 0.55, 0, 1).toFixed(2));
    } else {
      brakeWrap.style.opacity = '0';
      craftBrakeBar.setAttribute('opacity', '0.28');
    }

    // 5. Grounded radial contact shadow, directional solar shadow, mode-tinted illumination pool, stationary sonar, and LiDAR scan
    const isSubwayGhost = silhouette === 'SUBWAY_GHOST';
    const isAircraft = silhouette === 'AIRCRAFT';
    contactShadow.style.opacity = isSubwayGhost ? '0' : isAircraft ? '0.42' : '0.78';
    const contactScale = isAircraft ? 0.85 : silhouette === 'RAIL_POD' ? 1.12 : 1.0;
    contactShadow.style.transform = `translate3d(0, ${enable3D ? '2.5px' : '1px'}, 0) scale3d(${contactScale}, ${(contactScale * 0.92).toFixed(2)}, 1)`;

    shadow.style.opacity = isSubwayGhost ? '0' : String(shadowOpacity);
    if (shadowOpacity > 0.01) {
      shadow.style.transform = `translate3d(${shadowDxPx.toFixed(1)}px, ${shadowDyPx.toFixed(
        1
      )}px, 0)`;
    }

    const isNightish =
      mapStyle === 'DARK' ||
      mapStyle === 'lidar' ||
      (mapStyle === 'DYNAMIC' && solarElevationDeg < 4);
    const resolvedPoolOpacity = isSubwayGhost
      ? 0.36
      : isNightish
        ? clamp(Math.max(groundPoolOpacity, 0.52), 0.35, 0.88)
        : clamp(Math.max(groundPoolOpacity * 0.5, 0.18), 0.16, 0.34);
    groundPool.style.opacity = resolvedPoolOpacity.toFixed(2);

    sonarWrap.style.opacity = isStationary ? '1' : '0';
    lidarScanWrap.style.opacity = mapStyle === 'lidar' ? '1' : '0';
  };

  return { root, update };
}

/**
 * Lightweight React badge summarizing the active 3D craft silhouette (optional
 * utility component for HUD / preview inspection).
 */
export function PlayerCraftBadge({
  mode,
  subtype,
  isPro,
  enabled3DCrafts,
}: {
  mode: TransportMode;
  subtype: ActivitySubtype;
  isPro: boolean;
  enabled3DCrafts: boolean;
}) {
  const kind = resolveCraftSilhouette(mode, subtype, isPro, enabled3DCrafts);
  const label =
    kind === 'SUBWAY_GHOST'
      ? 'Subterranean Conduit'
      : kind === 'AIRCRAFT'
        ? 'Airborne Craft'
        : kind === 'RAIL_POD'
          ? 'Rail Pod'
          : kind === 'TRANSIT_CRAFT'
            ? 'Aero Craft'
            : kind === 'BEACON'
              ? 'Beacon'
              : 'Chevron';
  return (
    <span
      style={{
        background:
          'linear-gradient(180deg, rgba(255, 255, 255, 0.08) 0%, rgba(9, 14, 24, 0) 32%), rgba(9, 14, 24, 0.90)',
        border: '1px solid rgba(255, 255, 255, 0.14)',
        boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.12)',
      }}
      className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-mono uppercase tracking-wider text-slate-200"
    >
      {label}
    </span>
  );
}
