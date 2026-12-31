import type * as maplibregl from 'maplibre-gl';
import type { MapStyleId, SeasonId } from '../types/timeline';
import { clamp } from '../utils/geo';
import {
  BUILDING_3D_GROWTH_SPAN,
  BUILDING_3D_SOLID_OPACITY,
  BUILDING_3D_SOURCE_MINZOOM,
  DEFAULT_BUILDING_3D_MIN_ZOOM,
} from '../utils/settings';

export const SOLAR_ELEVATION_QUANTIZE_STEP_DEG = 1.0;
export const SOLAR_AZIMUTH_QUANTIZE_STEP_DEG = 2.0;
export const SOLAR_UPDATE_MIN_INTERVAL_MS = 1000; // Strict <= 1Hz Dynamic lighting scheduler
export const SOLAR_PAINT_TRANSITION_MS = 450;

export interface SolarLightSpec {
  anchor: 'map';
  color: string;
  intensity: number;
  position: [number, number, number]; // [radial, azimuthDeg, polarDeg]
}

export interface SolarSkySpec {
  'sky-color': string;
  'sky-horizon-blend': number;
  'horizon-color': string;
  'horizon-fog-blend': number;
  'fog-color': string;
  'fog-ground-blend': number;
  'atmosphere-blend': number;
}

export interface GlobeAtmosphereStyleSpec {
  spaceColor: string;
  limbColor: string;
  limbOuterColor: string;
}

/**
 * Pure GPU zoom-interpolated Rayleigh atmosphere blend for MapLibre v6 3D Globe:
 * Full glowing planetary rim suspended in space (`z <= 5.5`), melting cleanly
 * into street-level horizon mist (`z >= 7.5`).
 */
export const GLOBE_ATMOSPHERE_BLEND_EXPRESSION: maplibregl.ExpressionSpecification = [
  'interpolate',
  ['linear'],
  ['zoom'],
  0,
  1,
  5.5,
  0.9,
  7.5,
  0,
];

/**
 * Returns style-harmonized orbital space backdrop & Rayleigh atmospheric limb
 * colors for MapLibre v6 3D Globe projection.
 */
export function getGlobeAtmosphereSpec(
  mapStyle: MapStyleId
): GlobeAtmosphereStyleSpec {
  switch (mapStyle) {
    case 'DARK':
    case 'lidar':
      return {
        spaceColor: '#03050A',
        limbColor: '#1D3C6E',
        limbOuterColor: '#1D3C6E',
      };
    case 'clay':
      return {
        spaceColor: '#121316',
        limbColor: '#DFD8CC',
        limbOuterColor: '#DFD8CC',
      };
    case 'SATELLITE':
      return {
        spaceColor: '#030509',
        limbColor: '#4B8BE0',
        limbOuterColor: '#4B8BE0',
      };
    case 'DAYLIGHT':
    case 'DYNAMIC':
    default:
      return {
        spaceColor: '#04060B',
        limbColor: '#3B82D6',
        limbOuterColor: '#7AB8F5',
      };
  }
}

/**
 * Enhances a street-level `SolarAtmospherePalette.sky` with MapLibre v6's native
 * 3D Globe atmospheric rim & zoom-interpolated space-to-horizon transition when
 * `globeProjection` is enabled (ZERO offscreen FBOs, `map.setSky` ONLY).
 */
export function buildGlobeAwareSkySpec(
  palette: SolarAtmospherePalette,
  globeProjection: boolean
): maplibregl.SkySpecification {
  if (!globeProjection) {
    return palette.sky;
  }
  const atmo = getGlobeAtmosphereSpec(palette.style);
  return {
    'sky-color': [
      'interpolate',
      ['linear'],
      ['zoom'],
      0,
      atmo.spaceColor,
      5.5,
      atmo.spaceColor,
      7.5,
      palette.sky['sky-color'],
    ] as maplibregl.ExpressionSpecification,
    'sky-horizon-blend': palette.sky['sky-horizon-blend'],
    'horizon-color': [
      'interpolate',
      ['linear'],
      ['zoom'],
      0,
      atmo.limbColor,
      5.5,
      atmo.limbOuterColor,
      7.5,
      palette.sky['horizon-color'],
    ] as maplibregl.ExpressionSpecification,
    'horizon-fog-blend': palette.sky['horizon-fog-blend'],
    'fog-color': palette.sky['fog-color'],
    'fog-ground-blend': palette.sky['fog-ground-blend'],
    'atmosphere-blend': GLOBE_ATMOSPHERE_BLEND_EXPRESSION,
  };
}

export interface SolarAtmospherePalette {
  style: MapStyleId;
  elevationDeg: number;
  azimuthDeg: number;
  bucketKey: string;
  darkness: number; // 0 (midday) .. 1 (deep night)
  backgroundColor: string;
  landColor: string;
  parkColor: string;
  waterColor: string;
  waterBankColor: string;
  waterBankOpacity: number;
  arterialRoadColor: string;
  secondaryRoadColor: string;
  minorRoadColor: string;
  roadCasingColor: string;
  footprintFillColor: string;
  footprintOutlineColor: string;
  /** 4-stop architectural height-graded material shading: [0m, 14m, 35m, 80m+] */
  buildingColors: [string, string, string, string];
  buildingOpacity: number;
  shadowColor: string;
  shadowOpacity: number;
  labelColor: string;
  labelHaloColor: string;
  veilColor: string;
  veilOpacity: number;
  routeGlowBoost: number;
  light: SolarLightSpec;
  sky: SolarSkySpec;
}

export interface SolarSchedulerState {
  lastPushMs: number;
  lastElevDeg: number;
  lastAzDeg: number;
  lastBucketKey: string;
  lastStyle: MapStyleId | null;
}

export function createSolarSchedulerState(): SolarSchedulerState {
  return {
    lastPushMs: -Infinity,
    lastElevDeg: Number.NaN,
    lastAzDeg: Number.NaN,
    lastBucketKey: '',
    lastStyle: null,
  };
}

export function quantizeSolarElevationDeg(elevationDeg: number): number {
  const safe = Number.isFinite(elevationDeg) ? clamp(elevationDeg, -90, 90) : 25;
  return (
    Math.round(safe / SOLAR_ELEVATION_QUANTIZE_STEP_DEG) *
    SOLAR_ELEVATION_QUANTIZE_STEP_DEG
  );
}

export function quantizeSolarAzimuthDeg(azimuthDeg: number): number {
  const norm = Number.isFinite(azimuthDeg) ? ((azimuthDeg % 360) + 360) % 360 : 180;
  return (
    (Math.round(norm / SOLAR_AZIMUTH_QUANTIZE_STEP_DEG) *
      SOLAR_AZIMUTH_QUANTIZE_STEP_DEG) %
    360
  );
}

/**
 * Quantized Solar Update Gate (v4.1.0):
 * Returns true ONLY when style changed, `force` is set, OR (`nowMs - lastPushMs >= 1000ms`
 * AND solar elevation changed by `>= 1.0°`). Never thrashes during playback.
 */
export function shouldPushSolarUpdate(
  state: SolarSchedulerState,
  style: MapStyleId,
  elevationDeg: number,
  azimuthDeg: number,
  nowMs: number,
  force = false
): boolean {
  if (force || state.lastStyle !== style || !Number.isFinite(state.lastElevDeg)) {
    return true;
  }
  if (style !== 'DYNAMIC') {
    return false;
  }
  if (nowMs - state.lastPushMs < SOLAR_UPDATE_MIN_INTERVAL_MS) {
    return false;
  }
  const elevDelta = Math.abs(elevationDeg - state.lastElevDeg);
  if (elevDelta >= SOLAR_ELEVATION_QUANTIZE_STEP_DEG) {
    return true;
  }
  void azimuthDeg;
  return false;
}

/**
 * Computes MapLibre `map.setLight({ position: [1.35, azimuth, polar] })` spherical
 * sun vector from true solar azimuth & elevation.
 */
export function computeDirectionalSunPosition(
  azimuthDeg: number,
  elevationDeg: number
): [number, number, number] {
  const az = Number.isFinite(azimuthDeg) ? ((azimuthDeg % 360) + 360) % 360 : 195;
  const clampedElev = Number.isFinite(elevationDeg) ? clamp(elevationDeg, -20, 85) : 32;
  // Polar angle measured from zenith (0° = straight overhead, 90° = horizon)
  const polarDeg =
    clampedElev >= 0
      ? clamp(90 - Math.max(8, clampedElev), 16, 82)
      : clamp(62 + Math.min(18, Math.abs(clampedElev) * 0.9), 56, 80);
  return [1.35, Number(az.toFixed(1)), Number(polarDeg.toFixed(1))];
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function lerpHex(hexA: string, hexB: string, t: number): string {
  const k = clamp(t, 0, 1);
  const [ar, ag, ab] = hexToRgb(hexA);
  const [br, bg, bb] = hexToRgb(hexB);
  const r = Math.round(ar + (br - ar) * k);
  const g = Math.round(ag + (bg - ag) * k);
  const b = Math.round(ab + (bb - ab) * k);
  return `#${((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1)}`;
}

function lerpNum(a: number, b: number, t: number): number {
  return a + (b - a) * clamp(t, 0, 1);
}

interface DynamicAtmosphereStop {
  elev: number;
  darkness: number;
  backgroundColor: string;
  landColor: string;
  parkColor: string;
  waterColor: string;
  waterBankColor: string;
  waterBankOpacity: number;
  arterialRoadColor: string;
  secondaryRoadColor: string;
  minorRoadColor: string;
  roadCasingColor: string;
  footprintFillColor: string;
  footprintOutlineColor: string;
  buildingColors: [string, string, string, string];
  shadowColor: string;
  shadowOpacity: number;
  labelColor: string;
  labelHaloColor: string;
  veilColor: string;
  veilOpacity: number;
  routeGlowBoost: number;
  lightColor: string;
  lightIntensity: number;
  skyColor: string;
  horizonColor: string;
  fogColor: string;
  skyHorizonBlend: number;
  horizonFogBlend: number;
  fogGroundBlend: number;
  atmosphereBlend: number;
}

const DYNAMIC_STOPS: readonly DynamicAtmosphereStop[] = [
  {
    // Deep Night (<= -12°): Velvet obsidian-indigo city blocks + warm champagne avenues + deep midnight mist
    elev: -12,
    darkness: 1.0,
    backgroundColor: '#0A0D16',
    landColor: '#0D121E',
    parkColor: '#0E191D',
    waterColor: '#0A111F',
    waterBankColor: '#192B4A',
    waterBankOpacity: 0.42,
    arterialRoadColor: '#C89B5A',
    secondaryRoadColor: '#4E4135',
    minorRoadColor: '#182030',
    roadCasingColor: '#070A12',
    footprintFillColor: '#111624',
    footprintOutlineColor: '#1E283D',
    buildingColors: ['#141926', '#1C2336', '#28324C', '#344162'],
    shadowColor: '#03050A',
    shadowOpacity: 0.42,
    labelColor: '#CBD5E1',
    labelHaloColor: '#080B12',
    veilColor: '#060912',
    veilOpacity: 0.10,
    routeGlowBoost: 1.44,
    lightColor: '#8AA4D6',
    lightIntensity: 0.36,
    skyColor: '#040710',
    horizonColor: '#0F1830',
    fogColor: '#080E1E',
    skyHorizonBlend: 0.56,
    horizonFogBlend: 0.68,
    fogGroundBlend: 0.85,
    atmosphereBlend: 0.82,
  },
  {
    // Blue Hour / Civil Twilight (-5°)
    elev: -5,
    darkness: 0.72,
    backgroundColor: '#111726',
    landColor: '#151D30',
    parkColor: '#15242B',
    waterColor: '#0F1E38',
    waterBankColor: '#274370',
    waterBankOpacity: 0.44,
    arterialRoadColor: '#D4A15B',
    secondaryRoadColor: '#665341',
    minorRoadColor: '#222D40',
    roadCasingColor: '#0C1220',
    footprintFillColor: '#192236',
    footprintOutlineColor: '#2A3854',
    buildingColors: ['#1B243A', '#25324E', '#334466', '#4E536E'],
    shadowColor: '#060914',
    shadowOpacity: 0.38,
    labelColor: '#E2E8F0',
    labelHaloColor: '#0C1322',
    veilColor: '#0E1730',
    veilOpacity: 0.08,
    routeGlowBoost: 1.32,
    lightColor: '#A2B6E0',
    lightIntensity: 0.46,
    skyColor: '#111B3A',
    horizonColor: '#2F4474',
    fogColor: '#172242',
    skyHorizonBlend: 0.58,
    horizonFogBlend: 0.64,
    fogGroundBlend: 0.82,
    atmosphereBlend: 0.78,
  },
  {
    // Dawn / Golden Hour / Dusk (+2°): Warm honey-amber sun grazing facades against deep twilight indigo horizon haze
    elev: 2.0,
    darkness: 0.24,
    backgroundColor: '#DED5C8',
    landColor: '#E5DCCE',
    parkColor: '#CCD5C2',
    waterColor: '#8CA3BC',
    waterBankColor: '#D8B796',
    waterBankOpacity: 0.48,
    arterialRoadColor: '#EBD1A7',
    secondaryRoadColor: '#EFE6D8',
    minorRoadColor: '#E9E1D4',
    roadCasingColor: '#C8BCAA',
    footprintFillColor: '#D2C7B7',
    footprintOutlineColor: '#BEB19E',
    buildingColors: ['#CFC2B0', '#DFD2BF', '#ECE0CD', '#F8EFE0'],
    shadowColor: '#241D18',
    shadowOpacity: 0.30,
    labelColor: '#2A231D',
    labelHaloColor: '#F7EFE4',
    veilColor: '#E49B5C',
    veilOpacity: 0.06,
    routeGlowBoost: 1.16,
    lightColor: '#FFD4A3',
    lightIntensity: 0.62,
    skyColor: '#1E2C52',
    horizonColor: '#E8A56B',
    fogColor: '#3B4268',
    skyHorizonBlend: 0.62,
    horizonFogBlend: 0.68,
    fogGroundBlend: 0.78,
    atmosphereBlend: 0.78,
  },
  {
    // Midday / Full Daylight (>= +14°): Sunlit warm ivory/limestone roofs, pale cerulean water, soft sage parks
    elev: 14.0,
    darkness: 0.0,
    backgroundColor: '#ECE9E2',
    landColor: '#F0EDE6',
    parkColor: '#D8E4D3',
    waterColor: '#B8D4E8',
    waterBankColor: '#91B6D1',
    waterBankOpacity: 0.44,
    arterialRoadColor: '#EAE3D5',
    secondaryRoadColor: '#F5F2EB',
    minorRoadColor: '#F1EEE7',
    roadCasingColor: '#D5CFC4',
    footprintFillColor: '#DFDAD0',
    footprintOutlineColor: '#CCC6BA',
    buildingColors: ['#D5CFC4', '#E6E0D5', '#EFEAE0', '#F6F3EC'],
    shadowColor: '#333A45',
    shadowOpacity: 0.22,
    labelColor: '#27313F',
    labelHaloColor: '#F8F6F1',
    veilColor: '#FFFFFF',
    veilOpacity: 0.0,
    routeGlowBoost: 1.0,
    lightColor: '#FFFDF8',
    lightIntensity: 0.52,
    skyColor: '#7CB0E4',
    horizonColor: '#D6E8F8',
    fogColor: '#E2EDF6',
    skyHorizonBlend: 0.56,
    horizonFogBlend: 0.54,
    fogGroundBlend: 0.55,
    atmosphereBlend: 0.66,
  },
];

/**
 * Computes the complete quantized solar/mode atmospheric palette for unified
 * OpenFreeMap vector rendering (zero `map.setStyle` swaps between Day/Night/Dynamic/Clay/LiDAR).
 */
export function computeSolarAtmospherePalette(params: {
  mapStyle: MapStyleId;
  solarElevationDeg: number;
  solarAzimuthDeg: number;
  valleyMist?: number;
  nightIntensity?: number;
  season?: SeasonId;
}): SolarAtmospherePalette {
  const {
    mapStyle,
    solarElevationDeg,
    solarAzimuthDeg,
    valleyMist = 0,
    nightIntensity = 100,
    season = 'summer',
  } = params;

  const mist = clamp(Number.isFinite(valleyMist) ? valleyMist : 0, 0, 1);
  const nightScale = clamp((Number.isFinite(nightIntensity) ? nightIntensity : 100) / 100, 0.5, 1.3);

  if (mapStyle === 'DARK') {
    const base = DYNAMIC_STOPS[0];
    const roadAvenue =
      nightScale > 1.05
        ? lerpHex(base.arterialRoadColor, '#F2C97D', clamp((nightScale - 1) * 0.8, 0, 0.35))
        : nightScale < 0.95
          ? lerpHex(base.arterialRoadColor, '#5B5146', clamp((1 - nightScale) * 0.7, 0, 0.4))
          : base.arterialRoadColor;
    return {
      style: 'DARK',
      elevationDeg: -14,
      azimuthDeg: 225,
      bucketKey: `DARK:${Math.round(nightScale * 20)}`,
      darkness: 1.0,
      backgroundColor: '#0A0D16',
      landColor: '#0D121E',
      parkColor: '#0E191D',
      waterColor: '#0A111F',
      waterBankColor: '#192B4A',
      waterBankOpacity: 0.42,
      arterialRoadColor: roadAvenue,
      secondaryRoadColor: '#4E4135',
      minorRoadColor: '#182030',
      roadCasingColor: '#070A12',
      footprintFillColor: '#111624',
      footprintOutlineColor: '#1E283D',
      buildingColors: ['#141926', '#1C2336', '#28324C', '#344162'],
      buildingOpacity: BUILDING_3D_SOLID_OPACITY,
      shadowColor: '#020408',
      shadowOpacity: 0.42,
      labelColor: '#CBD5E1',
      labelHaloColor: '#080B10',
      veilColor: '#060912',
      veilOpacity: 0,
      routeGlowBoost: 1.44,
      light: {
        anchor: 'map',
        color: '#8AA4D6',
        intensity: 0.36,
        position: [1.35, 225, 58],
      },
      sky: {
        'sky-color': '#040710',
        'sky-horizon-blend': 0.56,
        'horizon-color': '#0F1830',
        'horizon-fog-blend': 0.68,
        'fog-color': '#080E1E',
        'fog-ground-blend': 0.85,
        'atmosphere-blend': 0.82,
      },
    };
  }

  if (mapStyle === 'DAYLIGHT') {
    const base = DYNAMIC_STOPS[DYNAMIC_STOPS.length - 1];
    const fogColor = mist > 0.02 ? lerpHex(base.fogColor, season === 'autumn' ? '#E8DFD3' : '#E3EEF8', mist * 0.55) : base.fogColor;
    const horizonColor = mist > 0.02 ? lerpHex(base.horizonColor, '#E8EFF7', mist * 0.45) : base.horizonColor;
    return {
      style: 'DAYLIGHT',
      elevationDeg: 46,
      azimuthDeg: 205,
      bucketKey: `DAYLIGHT:${Math.round(mist * 10)}:${season}`,
      darkness: 0,
      backgroundColor: base.backgroundColor,
      landColor: base.landColor,
      parkColor: base.parkColor,
      waterColor: base.waterColor,
      waterBankColor: base.waterBankColor,
      waterBankOpacity: base.waterBankOpacity,
      arterialRoadColor: base.arterialRoadColor,
      secondaryRoadColor: base.secondaryRoadColor,
      minorRoadColor: base.minorRoadColor,
      roadCasingColor: base.roadCasingColor,
      footprintFillColor: base.footprintFillColor,
      footprintOutlineColor: base.footprintOutlineColor,
      buildingColors: [...base.buildingColors] as [string, string, string, string],
      buildingOpacity: BUILDING_3D_SOLID_OPACITY,
      shadowColor: base.shadowColor,
      shadowOpacity: base.shadowOpacity,
      labelColor: base.labelColor,
      labelHaloColor: base.labelHaloColor,
      veilColor: base.veilColor,
      veilOpacity: 0,
      routeGlowBoost: 1.0,
      light: {
        anchor: 'map',
        color: '#FFFDF8',
        intensity: 0.52,
        position: [1.35, 205, 38],
      },
      sky: {
        'sky-color': base.skyColor,
        'sky-horizon-blend': base.skyHorizonBlend,
        'horizon-color': horizonColor,
        'horizon-fog-blend': clamp(base.horizonFogBlend + mist * 0.25, 0.5, 0.9),
        'fog-color': fogColor,
        'fog-ground-blend': clamp(base.fogGroundBlend + mist * 0.22, 0.55, 0.82),
        'atmosphere-blend': base.atmosphereBlend,
      },
    };
  }

  if (mapStyle === 'clay') {
    return {
      style: 'clay',
      elevationDeg: 52,
      azimuthDeg: 215,
      bucketKey: 'clay',
      darkness: 0,
      backgroundColor: '#EAE4DA',
      landColor: '#EAE4DA',
      parkColor: '#DFD9CE',
      waterColor: '#C9D3DC',
      waterBankColor: '#B3C0CC',
      waterBankOpacity: 0.48,
      arterialRoadColor: '#F3EEE5',
      secondaryRoadColor: '#E4DED3',
      minorRoadColor: '#E0DAD0',
      roadCasingColor: '#CFC7B9',
      footprintFillColor: '#DDD6CA',
      footprintOutlineColor: '#C7BFB1',
      buildingColors: ['#EAE4DA', '#F1ECE3', '#F7F3EC', '#FBF9F4'],
      buildingOpacity: BUILDING_3D_SOLID_OPACITY,
      shadowColor: '#25211D',
      shadowOpacity: 0.34,
      labelColor: '#6D665E',
      labelHaloColor: '#F5F1E9',
      veilColor: '#EAE4DA',
      veilOpacity: 0,
      routeGlowBoost: 1.05,
      light: {
        anchor: 'map',
        color: '#FFFDF8',
        intensity: 0.58,
        position: [1.35, 215, 34],
      },
      sky: {
        'sky-color': '#EAE4DA',
        'sky-horizon-blend': 0.56,
        'horizon-color': '#F3EFE7',
        'horizon-fog-blend': 0.62,
        'fog-color': '#EAE4DA',
        'fog-ground-blend': 0.75,
        'atmosphere-blend': 0.62,
      },
    };
  }

  if (mapStyle === 'lidar') {
    return {
      style: 'lidar',
      elevationDeg: 38,
      azimuthDeg: 195,
      bucketKey: 'lidar',
      darkness: 0.94,
      backgroundColor: '#060A10',
      landColor: '#070C14',
      parkColor: '#08111C',
      waterColor: '#071424',
      waterBankColor: '#164E63',
      waterBankOpacity: 0.55,
      arterialRoadColor: '#143852',
      secondaryRoadColor: '#0F2B40',
      minorRoadColor: '#0B1F30',
      roadCasingColor: '#040B13',
      footprintFillColor: '#0A1624',
      footprintOutlineColor: '#164E63',
      buildingColors: ['#0B1826', '#10253A', '#173852', '#225678'],
      buildingOpacity: BUILDING_3D_SOLID_OPACITY,
      shadowColor: '#02050A',
      shadowOpacity: 0.45,
      labelColor: '#7DD3FC',
      labelHaloColor: '#050910',
      veilColor: '#060A10',
      veilOpacity: 0,
      routeGlowBoost: 1.4,
      light: {
        anchor: 'map',
        color: '#67E8F9',
        intensity: 0.52,
        position: [1.35, 195, 42],
      },
      sky: {
        'sky-color': '#04080E',
        'sky-horizon-blend': 0.54,
        'horizon-color': '#0B293C',
        'horizon-fog-blend': 0.64,
        'fog-color': '#060E18',
        'fog-ground-blend': 0.80,
        'atmosphere-blend': 0.76,
      },
    };
  }

  if (mapStyle === 'SATELLITE') {
    const qElev = quantizeSolarElevationDeg(solarElevationDeg);
    const qAz = quantizeSolarAzimuthDeg(solarAzimuthDeg);
    return {
      style: 'SATELLITE',
      elevationDeg: qElev,
      azimuthDeg: qAz,
      bucketKey: `SATELLITE:${Math.round(mist * 10)}`,
      darkness: 0.2,
      backgroundColor: '#0B1320',
      landColor: '#131D24',
      parkColor: '#1A2B24',
      waterColor: '#0E2438',
      waterBankColor: '#335775',
      waterBankOpacity: 0.35,
      arterialRoadColor: '#CBD5E1',
      secondaryRoadColor: '#94A3B8',
      minorRoadColor: '#64748B',
      roadCasingColor: '#0F172A',
      footprintFillColor: '#1E293B',
      footprintOutlineColor: '#334155',
      buildingColors: ['#243145', '#324259', '#445773', '#5A708F'],
      buildingOpacity: BUILDING_3D_SOLID_OPACITY,
      shadowColor: '#020617',
      shadowOpacity: 0.36,
      labelColor: '#F1F5F9',
      labelHaloColor: '#090D16',
      veilColor: '#0B1320',
      veilOpacity: 0,
      routeGlowBoost: 1.25,
      light: {
        anchor: 'map',
        color: '#FFF9F0',
        intensity: 0.76,
        position: computeDirectionalSunPosition(205, 44),
      },
      sky: {
        'sky-color': '#2B5B99',
        'sky-horizon-blend': 0.56,
        'horizon-color': mist > 0.02 ? '#C9D9E8' : '#8EB5DB',
        'horizon-fog-blend': clamp(0.54 + mist * 0.25, 0.54, 0.88),
        'fog-color': mist > 0.02 ? '#C5D5E4' : '#7BA0C7',
        'fog-ground-blend': clamp(0.56 + mist * 0.24, 0.56, 0.82),
        'atmosphere-blend': 0.72,
      },
    };
  }

  // DYNAMIC mode: quantized 0.5° solar elevation palette interpolation
  const qElev = quantizeSolarElevationDeg(solarElevationDeg);
  const qAz = quantizeSolarAzimuthDeg(solarAzimuthDeg);

  let s0 = DYNAMIC_STOPS[0];
  let s1 = DYNAMIC_STOPS[DYNAMIC_STOPS.length - 1];
  let t = 0;

  if (qElev <= DYNAMIC_STOPS[0].elev) {
    s0 = DYNAMIC_STOPS[0];
    s1 = DYNAMIC_STOPS[0];
    t = 0;
  } else if (qElev >= DYNAMIC_STOPS[DYNAMIC_STOPS.length - 1].elev) {
    s0 = DYNAMIC_STOPS[DYNAMIC_STOPS.length - 1];
    s1 = s0;
    t = 0;
  } else {
    for (let i = 0; i < DYNAMIC_STOPS.length - 1; i++) {
      if (qElev >= DYNAMIC_STOPS[i].elev && qElev <= DYNAMIC_STOPS[i + 1].elev) {
        s0 = DYNAMIC_STOPS[i];
        s1 = DYNAMIC_STOPS[i + 1];
        t = (qElev - s0.elev) / Math.max(0.001, s1.elev - s0.elev);
        break;
      }
    }
  }

  const darkness = Number(lerpNum(s0.darkness, s1.darkness, t).toFixed(3));
  const baseHorizon = lerpHex(s0.horizonColor, s1.horizonColor, t);
  const baseFog = lerpHex(s0.fogColor, s1.fogColor, t);
  const mistTone = season === 'autumn' ? '#E5DACD' : '#DCE7F3';
  const horizonColor = mist > 0.02 ? lerpHex(baseHorizon, mistTone, mist * 0.42) : baseHorizon;
  const fogColor = mist > 0.02 ? lerpHex(baseFog, mistTone, mist * 0.52) : baseFog;

  const arterialBase = lerpHex(s0.arterialRoadColor, s1.arterialRoadColor, t);
  const arterialRoadColor =
    darkness > 0.4 && nightScale !== 1
      ? nightScale > 1
        ? lerpHex(arterialBase, '#F4CC80', clamp((nightScale - 1) * 0.75 * darkness, 0, 0.35))
        : lerpHex(arterialBase, '#524942', clamp((1 - nightScale) * 0.7 * darkness, 0, 0.4))
      : arterialBase;

  return {
    style: 'DYNAMIC',
    elevationDeg: qElev,
    azimuthDeg: qAz,
    bucketKey: `DYNAMIC:${qElev.toFixed(1)}:${qAz.toFixed(0)}:${Math.round(mist * 10)}:${Math.round(nightScale * 20)}`,
    darkness,
    backgroundColor: lerpHex(s0.backgroundColor, s1.backgroundColor, t),
    landColor: lerpHex(s0.landColor, s1.landColor, t),
    parkColor: lerpHex(s0.parkColor, s1.parkColor, t),
    waterColor: lerpHex(s0.waterColor, s1.waterColor, t),
    waterBankColor: lerpHex(s0.waterBankColor, s1.waterBankColor, t),
    waterBankOpacity: Number(lerpNum(s0.waterBankOpacity, s1.waterBankOpacity, t).toFixed(2)),
    arterialRoadColor,
    secondaryRoadColor: lerpHex(s0.secondaryRoadColor, s1.secondaryRoadColor, t),
    minorRoadColor: lerpHex(s0.minorRoadColor, s1.minorRoadColor, t),
    roadCasingColor: lerpHex(s0.roadCasingColor, s1.roadCasingColor, t),
    footprintFillColor: lerpHex(s0.footprintFillColor, s1.footprintFillColor, t),
    footprintOutlineColor: lerpHex(s0.footprintOutlineColor, s1.footprintOutlineColor, t),
    buildingColors: [
      lerpHex(s0.buildingColors[0], s1.buildingColors[0], t),
      lerpHex(s0.buildingColors[1], s1.buildingColors[1], t),
      lerpHex(s0.buildingColors[2], s1.buildingColors[2], t),
      lerpHex(s0.buildingColors[3], s1.buildingColors[3], t),
    ],
    buildingOpacity: BUILDING_3D_SOLID_OPACITY,
    shadowColor: lerpHex(s0.shadowColor, s1.shadowColor, t),
    shadowOpacity: Number(lerpNum(s0.shadowOpacity, s1.shadowOpacity, t).toFixed(2)),
    labelColor: lerpHex(s0.labelColor, s1.labelColor, t),
    labelHaloColor: lerpHex(s0.labelHaloColor, s1.labelHaloColor, t),
    veilColor: lerpHex(s0.veilColor, s1.veilColor, t),
    veilOpacity: Number(clamp(lerpNum(s0.veilOpacity, s1.veilOpacity, t) * nightScale, 0, 0.25).toFixed(3)),
    routeGlowBoost: Number(lerpNum(s0.routeGlowBoost, s1.routeGlowBoost, t).toFixed(2)),
    light: {
      anchor: 'map',
      color: lerpHex(s0.lightColor, s1.lightColor, t),
      intensity: Number(lerpNum(s0.lightIntensity, s1.lightIntensity, t).toFixed(2)),
      position: computeDirectionalSunPosition(qAz, qElev),
    },
    sky: {
      'sky-color': lerpHex(s0.skyColor, s1.skyColor, t),
      'sky-horizon-blend': Number(lerpNum(s0.skyHorizonBlend, s1.skyHorizonBlend, t).toFixed(2)),
      'horizon-color': horizonColor,
      'horizon-fog-blend': Number(clamp(lerpNum(s0.horizonFogBlend, s1.horizonFogBlend, t) + mist * 0.22, 0.45, 0.92).toFixed(2)),
      'fog-color': fogColor,
      'fog-ground-blend': Number(clamp(lerpNum(s0.fogGroundBlend, s1.fogGroundBlend, t) + mist * 0.16, 0.50, 0.88).toFixed(2)),
      'atmosphere-blend': Number(lerpNum(s0.atmosphereBlend, s1.atmosphereBlend, t).toFixed(2)),
    },
  };
}

/**
 * Pure GPU zoom-interpolation expression for solid physical 3D building growth:
 * - At `zoom <= startZoom`: height = `0` (flush with crisp 2D architectural footprints)
 * - Across `startZoom -> startZoom + 1.1`: smoothly grows `0 -> 1.0 * render_height`
 */
export function buildSolid3DBuildingHeightExpression(
  startZoom = DEFAULT_BUILDING_3D_MIN_ZOOM
): maplibregl.ExpressionSpecification {
  const z0 = Number(
    clamp(
      Number.isFinite(startZoom) ? startZoom : DEFAULT_BUILDING_3D_MIN_ZOOM,
      BUILDING_3D_SOURCE_MINZOOM,
      14.2
    ).toFixed(2)
  );
  const z1 = Number((z0 + BUILDING_3D_GROWTH_SPAN).toFixed(2));
  return [
    'interpolate',
    ['linear'],
    ['zoom'],
    z0,
    0,
    z1,
    ['coalesce', ['get', 'render_height'], ['get', 'height'], 12],
  ] as maplibregl.ExpressionSpecification;
}

/**
 * Matching pure GPU zoom-interpolation expression for `fill-extrusion-base` so
 * multi-part building roofs and setbacks scale identically without floating.
 */
export function buildSolid3DBuildingBaseExpression(
  startZoom = DEFAULT_BUILDING_3D_MIN_ZOOM
): maplibregl.ExpressionSpecification {
  const z0 = Number(
    clamp(
      Number.isFinite(startZoom) ? startZoom : DEFAULT_BUILDING_3D_MIN_ZOOM,
      BUILDING_3D_SOURCE_MINZOOM,
      14.2
    ).toFixed(2)
  );
  const z1 = Number((z0 + BUILDING_3D_GROWTH_SPAN).toFixed(2));
  return [
    'interpolate',
    ['linear'],
    ['zoom'],
    z0,
    0,
    z1,
    ['coalesce', ['get', 'render_min_height'], ['get', 'min_height'], 0],
  ] as maplibregl.ExpressionSpecification;
}

/**
 * Matching pure GPU zoom-interpolation expression for winter snow-capped roofs.
 */
export function buildSolid3DSnowRoofHeightExpression(
  startZoom = DEFAULT_BUILDING_3D_MIN_ZOOM
): maplibregl.ExpressionSpecification {
  const z0 = Number(
    clamp(
      Number.isFinite(startZoom) ? startZoom : DEFAULT_BUILDING_3D_MIN_ZOOM,
      BUILDING_3D_SOURCE_MINZOOM,
      14.2
    ).toFixed(2)
  );
  const z1 = Number((z0 + BUILDING_3D_GROWTH_SPAN).toFixed(2));
  return [
    'interpolate',
    ['linear'],
    ['zoom'],
    z0,
    0,
    z1,
    ['+', ['coalesce', ['get', 'render_height'], ['get', 'height'], 12], 0.65],
  ] as maplibregl.ExpressionSpecification;
}

/**
 * 4-stop height-graded architectural material shading (`0m`, `14m`, `35m`, `80m+`)
 * executed purely in the single `chronomap-3d-buildings` draw call.
 */
export function buildHeightGradedBuildingColorExpression(
  colors: [string, string, string, string]
): maplibregl.ExpressionSpecification {
  return [
    'interpolate',
    ['linear'],
    ['coalesce', ['get', 'render_height'], ['get', 'height'], 12],
    0,
    colors[0],
    14,
    colors[1],
    35,
    colors[2],
    80,
    colors[3],
  ] as maplibregl.ExpressionSpecification;
}

export interface UnifiedBaseLayerRegistry {
  firstOverlayLayerId?: string;
  backgroundIds: string[];
  landFillIds: string[];
  parkFillIds: string[];
  waterFillIds: string[];
  waterLineIds: string[];
  arterialRoadIds: string[];
  secondaryRoadIds: string[];
  minorRoadIds: string[];
  roadCasingIds: string[];
  baseBuildingFillIds: string[];
  labelIds: string[];
  minorPoiLayerIds: string[];
}

/**
 * Inspects a loaded OpenFreeMap style once on `style.load` to classify every
 * layer for zero-stall uniform paint transitions across Day, Night, Dynamic,
 * Clay, and LiDAR without ever calling `map.setStyle()`.
 */
export function inspectUnifiedStyleLayers(
  map: maplibregl.Map
): UnifiedBaseLayerRegistry {
  const layers = map.getStyle()?.layers ?? [];
  const reg: UnifiedBaseLayerRegistry = {
    firstOverlayLayerId: undefined,
    backgroundIds: [],
    landFillIds: [],
    parkFillIds: [],
    waterFillIds: [],
    waterLineIds: [],
    arterialRoadIds: [],
    secondaryRoadIds: [],
    minorRoadIds: [],
    roadCasingIds: [],
    baseBuildingFillIds: [],
    labelIds: [],
    minorPoiLayerIds: [],
  };

  for (const layer of layers) {
    const id = layer.id;
    if (
      id.startsWith('chronomap-') ||
      id.startsWith('ghost-') ||
      id.startsWith('active-') ||
      id.startsWith('alltime-')
    ) {
      continue;
    }

    const lower = id.toLowerCase();

    if (layer.type === 'background') {
      reg.backgroundIds.push(id);
      continue;
    }

    const isRoadLike =
      layer.type === 'line' &&
      (lower.includes('road') ||
        lower.includes('highway') ||
        lower.includes('street') ||
        lower.includes('motorway') ||
        lower.includes('trunk') ||
        lower.includes('primary') ||
        lower.includes('secondary') ||
        lower.includes('tertiary') ||
        lower.includes('bridge') ||
        lower.includes('tunnel') ||
        lower.includes('link') ||
        lower.includes('minor') ||
        lower.includes('service') ||
        lower.includes('path') ||
        lower.includes('rail'));

    const isBuildingOrLabel =
      layer.type === 'fill-extrusion' ||
      layer.type === 'symbol' ||
      lower.includes('building');

    if (!reg.firstOverlayLayerId && (isRoadLike || isBuildingOrLabel)) {
      reg.firstOverlayLayerId = id;
    }

    if (layer.type === 'fill') {
      if (lower.includes('water') || lower.includes('ocean') || lower.includes('river')) {
        reg.waterFillIds.push(id);
      } else if (
        lower.includes('park') ||
        lower.includes('wood') ||
        lower.includes('forest') ||
        lower.includes('grass') ||
        lower.includes('green') ||
        lower.includes('meadow') ||
        lower.includes('garden')
      ) {
        reg.parkFillIds.push(id);
      } else if (lower.includes('building')) {
        reg.baseBuildingFillIds.push(id);
      } else {
        reg.landFillIds.push(id);
      }
      continue;
    }

    if (layer.type === 'line') {
      if (lower.includes('waterway') || lower.includes('river') || lower.includes('canal')) {
        reg.waterLineIds.push(id);
      } else if (lower.includes('casing') || lower.includes('outline')) {
        reg.roadCasingIds.push(id);
      } else if (isRoadLike) {
        if (
          lower.includes('motorway') ||
          lower.includes('trunk') ||
          lower.includes('primary') ||
          lower.includes('highway')
        ) {
          reg.arterialRoadIds.push(id);
        } else if (lower.includes('secondary') || lower.includes('tertiary')) {
          reg.secondaryRoadIds.push(id);
        } else {
          reg.minorRoadIds.push(id);
        }
      }
      continue;
    }

    if (layer.type === 'symbol') {
      reg.labelIds.push(id);
      const isMajorKeep =
        lower.includes('place') ||
        lower.includes('city') ||
        lower.includes('town') ||
        lower.includes('country') ||
        lower.includes('state') ||
        lower.includes('continent') ||
        lower.includes('neighbourhood') ||
        lower.includes('neighborhood') ||
        lower.includes('suburb') ||
        lower.includes('district') ||
        lower.includes('quarter') ||
        lower.includes('water') ||
        lower.includes('ocean') ||
        lower.includes('lake') ||
        lower.includes('river') ||
        lower.includes('road_major') ||
        lower.includes('road_primary') ||
        lower.includes('road_secondary') ||
        lower.includes('highway_name');
      const isNoisyClutter =
        lower.includes('poi') ||
        lower.includes('housenumber') ||
        lower.includes('amenity') ||
        lower.includes('shop') ||
        lower.includes('transit') ||
        lower.includes('station') ||
        lower.includes('bus') ||
        lower.includes('tram') ||
        lower.includes('subway') ||
        lower.includes('rail') ||
        lower.includes('ferry') ||
        lower.includes('oneway') ||
        lower.includes('shield') ||
        lower.includes('building_number');
      if (!isMajorKeep && isNoisyClutter) {
        reg.minorPoiLayerIds.push(id);
      }
    }
  }

  return reg;
}

/**
 * Configures smooth `450ms` GPU paint transitions once after `style.load` so
 * subsequent uniform color updates morph fluidly with zero frame stalls.
 */
export function configureSmoothAtmosphereTransitions(
  map: maplibregl.Map,
  reg: UnifiedBaseLayerRegistry,
  durationMs = SOLAR_PAINT_TRANSITION_MS
): void {
  const transition = { duration: durationMs, delay: 0 };
  const setTr = (id: string, prop: string) => {
    if (!map.getLayer(id)) return;
    try {
      map.setPaintProperty(id, `${prop}-transition` as never, transition as never);
    } catch {
      // Ignore layers that don't support this paint property
    }
  };

  for (const id of reg.backgroundIds) setTr(id, 'background-color');
  for (const id of reg.landFillIds) setTr(id, 'fill-color');
  for (const id of reg.parkFillIds) setTr(id, 'fill-color');
  for (const id of reg.waterFillIds) setTr(id, 'fill-color');
  for (const id of reg.waterLineIds) setTr(id, 'line-color');
  for (const id of reg.arterialRoadIds) setTr(id, 'line-color');
  for (const id of reg.secondaryRoadIds) setTr(id, 'line-color');
  for (const id of reg.minorRoadIds) setTr(id, 'line-color');
  for (const id of reg.roadCasingIds) setTr(id, 'line-color');

  setTr('chronomap-solar-veil', 'background-color');
  setTr('chronomap-solar-veil', 'background-opacity');
  setTr('chronomap-water-bank', 'line-color');
  setTr('chronomap-building-footprints', 'fill-color');
  setTr('chronomap-building-footprints', 'fill-outline-color');
  setTr('chronomap-3d-buildings', 'fill-extrusion-color');
}

/**
 * Declutters noisy minor POI / shop / transit-stop text layers when `3D City`
 * is active, keeping clean neighborhood/district, major water, and major road labels.
 * Called ONLY on style load or 3D toggle — NEVER inside playback solar ticks.
 */
export function applyPoiDeclutterToMap(
  map: maplibregl.Map,
  reg: UnifiedBaseLayerRegistry,
  enable3D: boolean
): void {
  const poiVis = enable3D ? 'none' : 'visible';
  for (const poiId of reg.minorPoiLayerIds) {
    if (!map.getLayer(poiId)) continue;
    try {
      map.setLayoutProperty(poiId, 'visibility', poiVis);
    } catch {
      // Ignore transient style errors
    }
  }
}

/**
 * Applies a quantized `SolarAtmospherePalette` strictly via lightweight uniform
 * paint properties (`background-color`, `fill-color`, `line-color`,
 * `fill-extrusion-color`, `map.setLight`, `map.setSky`).
 *
 * ZERO offscreen FBO blend modes (`line-layer-blend` / `line-layer-opacity`),
 * NEVER mutates `fill-extrusion-height`, `fill-extrusion-base`, or layout properties
 * during playback, NEVER calls `map.setFog`, and NEVER tears down `SourceCache`.
 */
export function applySolarAtmospherePaletteToMap(
  map: maplibregl.Map,
  palette: SolarAtmospherePalette,
  reg: UnifiedBaseLayerRegistry,
  options: {
    waterReflections?: boolean;
    enable3D?: boolean;
    applyPoiVisibility?: boolean;
    globeProjection?: boolean;
  } = {}
): void {
  const safePaint = (id: string, prop: string, val: unknown) => {
    if (!map.getLayer(id)) return;
    try {
      map.setPaintProperty(id, prop as never, val as never);
    } catch {
      // Skip layers with incompatible paint property
    }
  };

  // 1. Directional GPU Sun Rig (`map.setLight`)
  try {
    if (typeof map.setLight === 'function') {
      map.setLight(palette.light);
    }
  } catch {
    // Ignore transient light update errors
  }

  // 2. Native MapLibre GPU Sky + Horizon Fog / 3D Globe Atmospheric Rim (`map.setSky` ONLY — NEVER `setFog`)
  try {
    if (typeof map.setSky === 'function') {
      const skySpec =
        options.globeProjection === true
          ? buildGlobeAwareSkySpec(palette, true)
          : palette.sky;
      map.setSky(skySpec);
    }
  } catch {
    // Ignore environments without sky support
  }

  // 3. Base vector cartography (skip raster-only Satellite base layers)
  if (palette.style !== 'SATELLITE') {
    for (const id of reg.backgroundIds) {
      safePaint(id, 'background-color', palette.backgroundColor);
    }
    for (const id of reg.landFillIds) {
      safePaint(id, 'fill-color', palette.landColor);
    }
    for (const id of reg.parkFillIds) {
      safePaint(id, 'fill-color', palette.parkColor);
    }
    for (const id of reg.waterFillIds) {
      safePaint(id, 'fill-color', palette.waterColor);
    }
    for (const id of reg.waterLineIds) {
      safePaint(id, 'line-color', palette.waterColor);
    }
    for (const id of reg.roadCasingIds) {
      safePaint(id, 'line-color', palette.roadCasingColor);
    }
    for (const id of reg.arterialRoadIds) {
      safePaint(id, 'line-color', palette.arterialRoadColor);
    }
    for (const id of reg.secondaryRoadIds) {
      safePaint(id, 'line-color', palette.secondaryRoadColor);
    }
    for (const id of reg.minorRoadIds) {
      safePaint(id, 'line-color', palette.minorRoadColor);
    }
    for (const id of reg.baseBuildingFillIds) {
      safePaint(id, 'fill-color', palette.footprintFillColor);
      safePaint(id, 'fill-outline-color', palette.footprintOutlineColor);
    }
    for (const id of reg.labelIds) {
      safePaint(id, 'text-color', palette.labelColor);
      safePaint(id, 'text-halo-color', palette.labelHaloColor);
    }
  }

  // 4. Subtle solar veil, living water hairline banks, crisp 2D footprints & 4-stop 3D buildings
  safePaint('chronomap-solar-veil', 'background-color', palette.veilColor);
  safePaint('chronomap-solar-veil', 'background-opacity', palette.veilOpacity);

  safePaint('chronomap-water-bank', 'line-color', palette.waterBankColor);
  safePaint(
    'chronomap-water-bank',
    'line-opacity',
    options.waterReflections === false ? 0.18 : palette.waterBankOpacity
  );

  safePaint('chronomap-building-footprints', 'fill-color', palette.footprintFillColor);
  safePaint('chronomap-building-footprints', 'fill-outline-color', palette.footprintOutlineColor);

  safePaint('chronomap-2d-building-footprints', 'fill-color', palette.footprintFillColor);
  safePaint('chronomap-2d-building-outlines', 'line-color', palette.footprintOutlineColor);

  safePaint('chronomap-3d-building-shadows', 'fill-color', palette.shadowColor);
  safePaint('chronomap-3d-building-shadows', 'fill-opacity', palette.shadowOpacity);

  safePaint(
    'chronomap-3d-buildings',
    'fill-extrusion-color',
    buildHeightGradedBuildingColorExpression(palette.buildingColors)
  );
  safePaint('chronomap-3d-buildings', 'fill-extrusion-opacity', palette.buildingOpacity);

  // 5. Declutter minor POI/shop/transit text ONLY when explicitly requested (style load / 3D toggle)
  if (options.applyPoiVisibility && typeof options.enable3D === 'boolean') {
    applyPoiDeclutterToMap(map, reg, options.enable3D);
  }
}

/**
 * Converts a local preview sun hour (`5.0 .. 23.0`) on the active trip's date
 * into a UTC timestamp aligned with the coordinate's approximate local solar longitude.
 */
export function buildPreviewSunTimestampMs(
  baseTimestampMs: number,
  lngDeg: number,
  previewLocalHour: number
): number {
  const safeBase = Number.isFinite(baseTimestampMs) ? baseTimestampMs : Date.now();
  const safeHour = clamp(Number.isFinite(previewLocalHour) ? previewLocalHour : 12, 0, 24);
  const d = new Date(safeBase);
  const utcMidnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 0, 0);
  // Convert approximate local solar time at `lngDeg` to UTC (15° = 1 hour)
  const utcOffsetHours = Number.isFinite(lngDeg) ? lngDeg / 15 : 0;
  const targetUtcHours = safeHour - utcOffsetHours;
  return utcMidnight + Math.round(targetUtcHours * 3_600_000);
}
