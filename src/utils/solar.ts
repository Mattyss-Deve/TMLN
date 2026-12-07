import type { MapStyleId, SeasonId, SolarPhase, SolarState } from '../types/timeline';
import { clamp } from './geo';

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const NIGHT_THRESHOLD_DEG = -2;
const DAY_MS = 86_400_000;

export interface SolarVeilSpec {
  color: string;
  opacity: number; // 0 (daylight) -> 0.34 (golden) -> 0.78 (dusk) -> 0.86 (midnight)
}

export interface SolarFogSpec {
  color: string;
  'high-color': string;
  'space-color': string;
  'star-intensity': number; // 0..0.9
}

export interface SolarPuckLighting {
  shadowDxPx: number;
  shadowDyPx: number;
  shadowOpacity: number; // 0..0.6 during daytime
  headlampOpacity: number; // 0..1 when elevation < 2°
  groundPoolOpacity: number; // 0..0.88 ambient ground light pool at night
}

export interface DynamicCityPalette {
  roadNightMix: number; // 0 (daylight >= 4°) .. 1 (night <= -8°)
  arterialRoadColor: string; // #F59E0B -> #FBBF24 golden streetlamp glow
  minorRoadColor: string; // #78350F muted warm amber
  waterColor: string; // golden specular at sunrise/sunset, azure at noon, moonlit navy at night
  labelColor: string;
  labelHaloColor: string;
  buildingBaseColor: string; // #E5DEC9 warm stone (day) -> #0F172A slate (night)
  buildingMidColor: string; // architectural window glow tint at night
  buildingRoofColor: string; // subtle warm/cyan architectural accent at night
}

export interface SolarAtmosphere {
  darkness: number; // 0 (noon) .. 1 (deep night)
  veil: SolarVeilSpec;
  light: {
    anchor: 'map';
    position: [number, number, number]; // [radial, azimuthalDeg, polarDeg]
    color: string;
    intensity: number;
  };
  sky: {
    'sky-color': string;
    'sky-horizon-blend': number;
    'horizon-color': string;
    'horizon-fog-blend': number;
    'fog-color': string;
    'fog-ground-blend': number;
    'atmosphere-blend': number;
  };
  fog: SolarFogSpec;
  city: DynamicCityPalette;
  buildingOpacity: number;
  routeGlowOpacityBoost: number; // multiplier 1.0..1.65
  puck: SolarPuckLighting;
}

function normalizeDeg(deg: number): number {
  const m = deg % 360;
  return m < 0 ? m + 360 : m;
}

function normalizeSignedDeg(deg: number): number {
  let d = normalizeDeg(deg);
  if (d > 180) d -= 360;
  return d;
}

/**
 * Computes exact local solar elevation (-90°..+90°), azimuth (0°..360°),
 * `isNight` (`elevation < -2°`), phase label, and continuous `arcProgress` (0..1):
 * - Daytime (`elevation >= -2°`): linear progress from local sunrise (0) -> zenith (0.5) -> sunset (1)
 * - Nighttime (`elevation < -2°`): linear progress from local sunset (0) -> midnight (0.5) -> next sunrise (1)
 */
export function computeSolarState(
  latDeg: number,
  lngDeg: number,
  timestampMs: number
): SolarState {
  const safeLat = clamp(Number.isFinite(latDeg) ? latDeg : 0, -89.99, 89.99);
  const safeLng = Number.isFinite(lngDeg) ? lngDeg : 0;
  const safeTs = Number.isFinite(timestampMs) ? timestampMs : Date.now();

  // Days since J2000.0 (2000-01-01T12:00:00Z = 946728000000 ms)
  const d = (safeTs - 946_728_000_000) / DAY_MS;

  const L = normalizeDeg(280.460 + 0.9856474 * d);
  const g = normalizeDeg(357.528 + 0.9856003 * d);
  const gRad = g * DEG2RAD;

  const lambda = normalizeDeg(
    L + 1.915 * Math.sin(gRad) + 0.020 * Math.sin(2 * gRad)
  );
  const lambdaRad = lambda * DEG2RAD;
  const epsilonRad = (23.439 - 0.0000004 * d) * DEG2RAD;

  const sinLambda = Math.sin(lambdaRad);
  const cosLambda = Math.cos(lambdaRad);
  const raRad = Math.atan2(Math.cos(epsilonRad) * sinLambda, cosLambda);
  const declRad = Math.asin(clamp(Math.sin(epsilonRad) * sinLambda, -1, 1));

  // Greenwich Mean Sidereal Time & Local Hour Angle (signed -180°..+180°, 0° = solar noon)
  const gmstDeg = normalizeDeg(280.46061837 + 360.98564736629 * d);
  const lstDeg = normalizeDeg(gmstDeg + safeLng);
  const haDeg = normalizeSignedDeg(lstDeg - raRad * RAD2DEG);
  const haRad = haDeg * DEG2RAD;

  const latRad = safeLat * DEG2RAD;
  const sinAlt = clamp(
    Math.sin(latRad) * Math.sin(declRad) +
      Math.cos(latRad) * Math.cos(declRad) * Math.cos(haRad),
    -1,
    1
  );
  const elevationDeg = Math.asin(sinAlt) * RAD2DEG;

  // Compass azimuth clockwise from True North (0°=N, 90°=E, 180°=S, 270°=W)
  const yAz = -Math.sin(haRad) * Math.cos(declRad);
  const xAz =
    Math.sin(declRad) * Math.cos(latRad) -
    Math.cos(declRad) * Math.sin(latRad) * Math.cos(haRad);
  const azimuthDeg = normalizeDeg(Math.atan2(yAz, xAz) * RAD2DEG);

  // Exact hour-angle threshold H0 where solar elevation crosses NIGHT_THRESHOLD_DEG (-2°)
  const cosH0 =
    (Math.sin(NIGHT_THRESHOLD_DEG * DEG2RAD) - Math.sin(latRad) * Math.sin(declRad)) /
    Math.max(1e-6, Math.cos(latRad) * Math.cos(declRad));

  const isNight = elevationDeg < NIGHT_THRESHOLD_DEG;
  let arcProgress: number;

  if (cosH0 <= -1) {
    // Polar midnight sun: map full 24h cycle from anti-noon (-180°) -> noon (0°) -> +180°
    arcProgress = clamp((haDeg + 180) / 360, 0, 1);
  } else if (cosH0 >= 1) {
    // Polar night: map full 24h cycle from solar noon (0°) -> midnight (±180°) -> noon
    const nightHa = haDeg >= 0 ? haDeg : haDeg + 360;
    arcProgress = clamp(nightHa / 360, 0, 1);
  } else {
    const h0Deg = Math.acos(clamp(cosH0, -1, 1)) * RAD2DEG; // half-day span in degrees (0..180)
    if (!isNight) {
      // Daytime: haDeg runs from -h0Deg (sunrise) -> 0 (solar noon) -> +h0Deg (sunset)
      arcProgress = clamp((haDeg + h0Deg) / Math.max(1, 2 * h0Deg), 0, 1);
    } else {
      // Nighttime: runs from +h0Deg (sunset) -> ±180° (midnight) -> (360 - h0Deg) (next sunrise)
      const nightSpanDeg = Math.max(1, 360 - 2 * h0Deg);
      const elapsedNightDeg =
        haDeg >= h0Deg ? haDeg - h0Deg : haDeg + 360 - h0Deg;
      arcProgress = clamp(elapsedNightDeg / nightSpanDeg, 0, 1);
    }
  }

  const isMorning = haDeg < 0;
  let phase: SolarPhase;
  if (elevationDeg < -10) {
    phase = 'Night';
  } else if (elevationDeg < -1) {
    phase = 'Blue Hour';
  } else if (elevationDeg < 6) {
    phase = isMorning ? 'Dawn' : 'Dusk';
  } else if (elevationDeg < 12) {
    phase = 'Golden Hour';
  } else {
    phase = 'Daylight';
  }

  return {
    elevationDeg,
    azimuthDeg,
    phase,
    isNight,
    arcProgress,
  };
}

/** Backwards-compatible alias for `computeSolarState`. */
export const computeSolarPosition = computeSolarState;

interface RGB {
  r: number;
  g: number;
  b: number;
}

function hexToRgb(hex: string): RGB {
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  return {
    r: (n >> 16) & 255,
    g: (n >> 8) & 255,
    b: n & 255,
  };
}

function lerpColor(hexA: string, hexB: string, t: number): string {
  const k = clamp(t, 0, 1);
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  const r = Math.round(a.r + (b.r - a.r) * k);
  const g = Math.round(a.g + (b.g - a.g) * k);
  const bl = Math.round(a.b + (b.b - a.b) * k);
  return `#${((1 << 24) + (r << 16) + (g << 8) + bl).toString(16).slice(1)}`;
}

function lerpNum(a: number, b: number, t: number): number {
  const k = clamp(t, 0, 1);
  return a + (b - a) * k;
}

interface PaletteStop {
  elev: number;
  darkness: number;
  veilColor: string;
  veilOpacity: number;
  lightColor: string;
  lightIntensity: number;
  skyColor: string;
  horizonColor: string;
  fogColor: string;
  spaceColor: string;
  starIntensity: number;
  arterialRoadColor: string;
  minorRoadColor: string;
  waterColor: string;
  labelColor: string;
  labelHaloColor: string;
  buildingBase: string;
  buildingMid: string;
  buildingRoof: string;
  glowBoost: number;
}

const SOLAR_STOPS: PaletteStop[] = [
  {
    // Midnight (< -10°)
    elev: -12,
    darkness: 1.0,
    veilColor: '#040711',
    veilOpacity: 0.86,
    lightColor: '#4e6ba8',
    lightIntensity: 0.28,
    skyColor: '#040711',
    horizonColor: '#0d152e',
    fogColor: '#050814',
    spaceColor: '#02040a',
    starIntensity: 0.9,
    arterialRoadColor: '#FBBF24', // Warm luminous golden streetlamps
    minorRoadColor: '#78350F', // Soft warm amber minor streets
    waterColor: '#06122B', // Rich moonlit navy
    labelColor: '#cbd5e1',
    labelHaloColor: '#040711',
    buildingBase: '#0F172A',
    buildingMid: '#1e293b',
    buildingRoof: '#38BDF8', // Subtle cyan/amber architectural rooftop accents
    glowBoost: 1.65,
  },
  {
    // Deep Twilight / Blue Hour (-10°..-1°)
    elev: -6,
    darkness: 0.78,
    veilColor: '#0D152E',
    veilOpacity: 0.72,
    lightColor: '#7288c4',
    lightIntensity: 0.42,
    skyColor: '#131d3d',
    horizonColor: '#2B4C7E',
    fogColor: '#101833',
    spaceColor: '#060a1a',
    starIntensity: 0.62,
    arterialRoadColor: '#F59E0B',
    minorRoadColor: '#78350F',
    waterColor: '#12264D', // Deep twilight reflection
    labelColor: '#e2e8f0',
    labelHaloColor: '#091024',
    buildingBase: '#162038',
    buildingMid: '#2a3958',
    buildingRoof: '#F59E0B',
    glowBoost: 1.45,
  },
  {
    // Horizon Crossing (-1°)
    elev: -1,
    darkness: 0.42,
    veilColor: '#FF7A29',
    veilOpacity: 0.34,
    lightColor: '#FF8C42',
    lightIntensity: 0.68,
    skyColor: '#2B4C7E',
    horizonColor: '#FF8C42',
    fogColor: '#7c5147',
    spaceColor: '#142342',
    starIntensity: 0.14,
    arterialRoadColor: '#F59E0B',
    minorRoadColor: '#92400E',
    waterColor: '#D99152', // Warm golden-amber sunset/sunrise specular sheen
    labelColor: '#f8fafc',
    labelHaloColor: '#1c1917',
    buildingBase: '#9c8573',
    buildingMid: '#cfa98a',
    buildingRoof: '#f5c28b',
    glowBoost: 1.25,
  },
  {
    // Sunrise / Golden Hour (5°)
    elev: 5,
    darkness: 0.18,
    veilColor: '#FF7A29',
    veilOpacity: 0.18,
    lightColor: '#FFB36B',
    lightIntensity: 0.82,
    skyColor: '#3d6fb0',
    horizonColor: '#FF8C42',
    fogColor: '#d9b08c',
    spaceColor: '#1e3c72',
    starIntensity: 0.0,
    arterialRoadColor: '#fbbf24',
    minorRoadColor: '#e2d7c8',
    waterColor: '#E5B075', // Golden hour warm river shimmer
    labelColor: '#1e293b',
    labelHaloColor: '#fff7ed',
    buildingBase: '#d8cbb8',
    buildingMid: '#e5d4be',
    buildingRoof: '#f3dfc4',
    glowBoost: 1.1,
  },
  {
    // Full Crisp Daylight (> 12°)
    elev: 12.5,
    darkness: 0.0,
    veilColor: '#FF7A29',
    veilOpacity: 0.0,
    lightColor: '#ffffff',
    lightIntensity: 0.92,
    skyColor: '#5da4f5',
    horizonColor: '#cfe5ff',
    fogColor: '#e2edf8',
    spaceColor: '#2a62b5',
    starIntensity: 0.0,
    arterialRoadColor: '#fde68a',
    minorRoadColor: '#ffffff',
    waterColor: '#60A5FA', // Deep sunlit azure
    labelColor: '#1e293b',
    labelHaloColor: '#ffffff',
    buildingBase: '#E5DEC9', // Sunlit warm stone
    buildingMid: '#ebe5d3',
    buildingRoof: '#f5f0e2',
    glowBoost: 1.0,
  },
];

/**
 * Engine-level map style entitlement resolver:
 * Satellite Hybrid, Dynamic Solar Day/Night, Clay Maquette, and LiDAR Scan
 * automatically fall back to static Day (`DAYLIGHT`) when `isPro === false`.
 */
export function resolveEffectiveMapStyle(
  mapStyle: MapStyleId,
  isPro: boolean
): MapStyleId {
  if (
    !isPro &&
    (mapStyle === 'SATELLITE' ||
      mapStyle === 'DYNAMIC' ||
      mapStyle === 'clay' ||
      mapStyle === 'lidar')
  ) {
    return 'DAYLIGHT';
  }
  return mapStyle;
}

/**
 * Computes volumetric valley mist intensity (0..1) for Dawn/Sunrise (-2°..10°)
 * and Autumn mornings so soft translucent mist settles in river valleys and low
 * basins while ridges and tall building tops remain crisp above the fog.
 */
export function computeValleyMistFactor(
  solar: SolarState,
  season: SeasonId,
  mistEnabled: boolean,
  mistIntensityPct: number
): number {
  if (!mistEnabled || mistIntensityPct <= 0) return 0;
  const userScale = clamp(mistIntensityPct / 100, 0, 1);
  const elev = solar.elevationDeg;
  const isMorning = solar.azimuthDeg < 180;

  // Dawn/Sunrise mist window (-2°..10°), peaking right around sunrise (~2.5°)
  let dawnMist = 0;
  if (elev >= -2 && elev <= 10) {
    const center = 2.5;
    const dist = Math.abs(elev - center);
    const span = elev < center ? 4.5 : 7.5;
    dawnMist = clamp(1 - dist / span, 0, 1);
    if (!isMorning) {
      // Gentle evening valley haze is subtle compared to morning dawn mist
      dawnMist *= 0.35;
    }
  }

  // Autumn morning basin mist lingers into late morning (-2°..18°)
  let autumnMorningMist = 0;
  if (season === 'autumn' && isMorning && elev >= -3 && elev <= 18) {
    const t = clamp(1 - Math.abs(elev - 6) / 12, 0, 1);
    autumnMorningMist = t * 0.85;
  }

  const combined = clamp(Math.max(dawnMist, autumnMorningMist), 0, 1);
  return Number((combined * userScale).toFixed(3));
}

/**
 * Computes full-scene Dynamic Day/Night atmosphere:
 * - Full-world `chronomap-solar-veil` background layer beneath roads/buildings/labels
 * - Sunset/dusk/midnight sky dome (`setSky` + `setFog` star-intensity up to 0.9)
 * - Lit city streetlamp colors (`#F59E0B`/`#FBBF24` arterials, `#78350F` minor streets)
 * - Sunlit warm stone (#E5DEC9) -> dark slate (#0F172A) + architectural accents on 3D buildings
 * - Daytime directional sun shadow crossfading into bright night headlamp + ground pool
 *
 * When `isPro === false`, Dynamic/Satellite styles fall back to static crisp Daylight.
 */
export function computeSolarAtmosphere(
  solar: SolarState,
  mapStyle: MapStyleId,
  isPro = true
): SolarAtmosphere {
  const effectiveStyle = resolveEffectiveMapStyle(mapStyle, isPro);
  const elev = !isPro && mapStyle === 'DYNAMIC' ? 45 : solar.elevationDeg;
  let s0 = SOLAR_STOPS[0];
  let s1 = SOLAR_STOPS[SOLAR_STOPS.length - 1];
  let localT = 0;

  if (elev <= SOLAR_STOPS[0].elev) {
    s0 = SOLAR_STOPS[0];
    s1 = SOLAR_STOPS[0];
    localT = 0;
  } else if (elev >= SOLAR_STOPS[SOLAR_STOPS.length - 1].elev) {
    s0 = SOLAR_STOPS[SOLAR_STOPS.length - 1];
    s1 = s0;
    localT = 0;
  } else {
    for (let i = 0; i < SOLAR_STOPS.length - 1; i++) {
      if (elev >= SOLAR_STOPS[i].elev && elev <= SOLAR_STOPS[i + 1].elev) {
        s0 = SOLAR_STOPS[i];
        s1 = SOLAR_STOPS[i + 1];
        localT = (elev - s0.elev) / Math.max(0.001, s1.elev - s0.elev);
        break;
      }
    }
  }

  const darkness = Number(lerpNum(s0.darkness, s1.darkness, localT).toFixed(3));
  const polarDeg = clamp(90 - Math.max(4, elev), 14, 84);
  const azimuthDeg = normalizeDeg(solar.azimuthDeg);

  // Smooth transition for full-world veil (0 above 12°, 0.34 at -1°, 0.78 around -10°, 0.86 at midnight)
  const veilColor = lerpColor(s0.veilColor, s1.veilColor, localT);
  const veilOpacity =
    effectiveStyle === 'DYNAMIC'
      ? Number(lerpNum(s0.veilOpacity, s1.veilOpacity, localT).toFixed(3))
      : 0;

  const skyColor = lerpColor(s0.skyColor, s1.skyColor, localT);
  const horizonColor = lerpColor(s0.horizonColor, s1.horizonColor, localT);
  const fogColor = lerpColor(s0.fogColor, s1.fogColor, localT);
  const spaceColor = lerpColor(s0.spaceColor, s1.spaceColor, localT);
  const starIntensity = Number(
    lerpNum(s0.starIntensity, s1.starIntensity, localT).toFixed(2)
  );

  // City streetlamps turn on progressively as solar elevation drops below 4°
  const roadNightMix = Number(clamp((4 - elev) / 12, 0, 1).toFixed(3));

  // Daytime directional sun shadow opposite azimuth + bright night headlamp & ground light pool
  const oppositeAzRad = normalizeDeg(azimuthDeg + 180) * DEG2RAD;
  const shadowReachPx = lerpNum(12, 3.5, clamp((elev - 2) / 55, 0, 1));
  const shadowDxPx = Number((Math.sin(oppositeAzRad) * shadowReachPx).toFixed(1));
  const shadowDyPx = Number((-Math.cos(oppositeAzRad) * shadowReachPx).toFixed(1));
  const shadowOpacity = Number((clamp((elev - 2) / 14, 0, 1) * 0.58).toFixed(2));
  const headlampOpacity = Number(clamp((2 - elev) / 8, 0, 1).toFixed(2));
  const groundPoolOpacity = Number((headlampOpacity * 0.88).toFixed(2));

  return {
    darkness,
    veil: {
      color: veilColor,
      opacity: veilOpacity,
    },
    light: {
      anchor: 'map',
      position: [1.5, azimuthDeg, polarDeg],
      color: lerpColor(s0.lightColor, s1.lightColor, localT),
      intensity: Number(lerpNum(s0.lightIntensity, s1.lightIntensity, localT).toFixed(2)),
    },
    sky: {
      'sky-color': skyColor,
      'sky-horizon-blend': 0.58,
      'horizon-color': horizonColor,
      'horizon-fog-blend': 0.52,
      'fog-color': fogColor,
      'fog-ground-blend': 0.42,
      'atmosphere-blend': 0.72,
    },
    fog: {
      color: fogColor,
      'high-color': skyColor,
      'space-color': spaceColor,
      'star-intensity': starIntensity,
    },
    city: {
      roadNightMix,
      arterialRoadColor: lerpColor(s0.arterialRoadColor, s1.arterialRoadColor, localT),
      minorRoadColor: lerpColor(s0.minorRoadColor, s1.minorRoadColor, localT),
      waterColor: lerpColor(s0.waterColor, s1.waterColor, localT),
      labelColor: lerpColor(s0.labelColor, s1.labelColor, localT),
      labelHaloColor: lerpColor(s0.labelHaloColor, s1.labelHaloColor, localT),
      buildingBaseColor: lerpColor(s0.buildingBase, s1.buildingBase, localT),
      buildingMidColor: lerpColor(s0.buildingMid, s1.buildingMid, localT),
      buildingRoofColor: lerpColor(s0.buildingRoof, s1.buildingRoof, localT),
    },
    buildingOpacity: Number(lerpNum(0.88, 0.78, clamp((elev + 10) / 24, 0, 1)).toFixed(2)),
    routeGlowOpacityBoost: Number(
      lerpNum(s0.glowBoost, s1.glowBoost, localT).toFixed(2)
    ),
    puck: {
      shadowDxPx,
      shadowDyPx,
      shadowOpacity,
      headlampOpacity,
      groundPoolOpacity,
    },
  };
}

export function getSolarPhaseAccent(phase: SolarPhase): string {
  switch (phase) {
    case 'Night':
      return '#818cf8';
    case 'Blue Hour':
      return '#60a5fa';
    case 'Dawn':
      return '#fb923c';
    case 'Golden Hour':
      return '#fbbf24';
    case 'Dusk':
      return '#f472b6';
    case 'Daylight':
    default:
      return '#fde047';
  }
}
