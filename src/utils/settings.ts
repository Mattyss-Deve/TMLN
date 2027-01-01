import type {
  AccentThemeId,
  AppSettings,
  FrameRateCap,
  GraphicsPresetId,
  GraphicsQualityId,
  GraphicsSettings,
  PixelRatioCap,
  SeasonOverride,
  SoundSettings,
} from '../types/timeline';

export const APP_VERSION = 'v5.2.0';
export const DEFAULT_COCKPIT_HUD_ENABLED = false;
export const DEFAULT_BUILDING_3D_MIN_ZOOM = 13.4;
export const BUILDING_3D_SOURCE_MINZOOM = 13.0;
export const BUILDING_FOOTPRINTS_MINZOOM = 12.2;
export const BUILDING_3D_GROWTH_SPAN = 1.0;
export const BUILDING_3D_SOLID_OPACITY = 0.98;
export const BUILDING_3D_FADE_BELOW = 0;
export const BUILDING_3D_FADE_ABOVE = BUILDING_3D_GROWTH_SPAN;
export const BUILDING_3D_MIN_HEIGHT_SCALE = 0;

/**
 * Realistic mobile GPU fill-rate pixelRatio ceilings by quality tier (v4.1.0):
 * - Performance (LOW / MEDIUM): Math.min(dpr, 1.35)
 * - Balanced (Default / HIGH):  Math.min(dpr, 1.75)
 * - Ultra (VERY_HIGH):          Math.min(dpr, 2.15)
 */
export const MOBILE_PIXEL_RATIO_CEILINGS = {
  PERFORMANCE: 1.35,
  BALANCED: 1.75,
  ULTRA: 2.15,
} as const;

export function resolvePresetPixelRatioCeiling(
  preset: GraphicsPresetId | 'Performance' | 'Balanced' | 'Ultra'
): number {
  switch (preset) {
    case 'Performance':
    case 'LOW':
    case 'MEDIUM':
      return MOBILE_PIXEL_RATIO_CEILINGS.PERFORMANCE;
    case 'Balanced':
    case 'HIGH':
      return MOBILE_PIXEL_RATIO_CEILINGS.BALANCED;
    case 'Ultra':
    case 'VERY_HIGH':
    case 'CUSTOM':
    default:
      return MOBILE_PIXEL_RATIO_CEILINGS.ULTRA;
  }
}

export function resolveMobilePixelRatio(
  devicePixelRatio: number,
  preset: GraphicsPresetId | 'Performance' | 'Balanced' | 'Ultra',
  userCap?: number
): number {
  const safeDpr =
    Number.isFinite(devicePixelRatio) && devicePixelRatio > 0
      ? devicePixelRatio
      : 1;
  const presetCeiling = resolvePresetPixelRatioCeiling(preset);
  const cap =
    typeof userCap === 'number' && Number.isFinite(userCap) && userCap > 0
      ? Math.min(userCap, presetCeiling)
      : presetCeiling;
  return Number(Math.min(safeDpr, cap).toFixed(2));
}

export interface Building3DZoomPreset {
  id: 'CLOSE' | 'BALANCED' | 'WIDE';
  label: string;
  tag: string;
  zoom: number;
}

export const BUILDING_3D_ZOOM_PRESETS: readonly Building3DZoomPreset[] = [
  { id: 'CLOSE', label: 'Close', tag: 'z13.8', zoom: 13.8 },
  { id: 'BALANCED', label: 'Balanced', tag: 'z13.4', zoom: 13.4 },
  { id: 'WIDE', label: 'Wide', tag: 'z13.0', zoom: 13.0 },
] as const;

/**
 * Normalizes a user-configured 3D building start zoom into `[13.0, 14.2]`,
 * migrating legacy v3.5.0 presets (`14.8 / 14.4 / 14.0`) cleanly onto the
 * v3.6.0 solid height-growth range (`13.8 / 13.4 / 13.0`).
 */
export function normalizeBuilding3DStartZoom(
  threshold = DEFAULT_BUILDING_3D_MIN_ZOOM
): number {
  if (!Number.isFinite(threshold)) return DEFAULT_BUILDING_3D_MIN_ZOOM;
  if (Math.abs(threshold - 14.8) < 0.02) return 13.8;
  if (Math.abs(threshold - 14.4) < 0.02) return 13.4;
  if (Math.abs(threshold - 14.0) < 0.02) return 13.0;
  return Number(Math.min(14.2, Math.max(BUILDING_3D_SOURCE_MINZOOM, threshold)).toFixed(1));
}

/**
 * Solid 3D Building Physical Height Growth progress (`0..1`) across
 * `[startZoom, startZoom + 1.1]`:
 * - Strictly `0` at and below `startZoom` (flush with crisp 2D architectural footprints).
 * - Smooth linear ramp across `[startZoom, startZoom + 1.1]`.
 * - Strictly `1.0` at and above `startZoom + 1.1` (full physical building height).
 */
export function computeBuilding3DTransitionProgress(
  zoom: number,
  threshold = DEFAULT_BUILDING_3D_MIN_ZOOM
): number {
  const safeStart = Math.min(
    14.2,
    Math.max(
      BUILDING_3D_SOURCE_MINZOOM,
      Number.isFinite(threshold) ? threshold : DEFAULT_BUILDING_3D_MIN_ZOOM
    )
  );
  const growthEnd = safeStart + BUILDING_3D_GROWTH_SPAN;
  if (!Number.isFinite(zoom) || zoom <= safeStart) return 0;
  if (zoom >= growthEnd) return 1;
  return (zoom - safeStart) / (growthEnd - safeStart);
}

/**
 * Solid architectural 3D building opacity (`0.98` by default).
 * Never fades through sketchy translucent `0.1–0.7` ghost opacity.
 */
export function computeBuilding3DOpacity(
  _zoom: number,
  _threshold = DEFAULT_BUILDING_3D_MIN_ZOOM,
  peakOpacity = BUILDING_3D_SOLID_OPACITY
): number {
  return Math.min(1, Math.max(0.95, peakOpacity));
}

/**
 * Computes solid 3D building extrusion height scale (`0` at `startZoom`,
 * rising linearly `0 -> 1.0` across `[startZoom, startZoom + 1.1]`).
 */
export function computeBuilding3DHeightScale(
  zoom: number,
  threshold = DEFAULT_BUILDING_3D_MIN_ZOOM
): number {
  return computeBuilding3DTransitionProgress(zoom, threshold);
}

export interface AccentThemeConfig {
  id: AccentThemeId;
  name: string;
  primary: string;
  glow: string;
  softBg: string;
  border: string;
  text: string;
  buttonBg: string;
  buttonText: string;
}

export const ACCENT_THEMES: Record<AccentThemeId, AccentThemeConfig> = {
  CYAN: {
    id: 'CYAN',
    name: 'Chrono Sky',
    primary: '#38BDF8',
    glow: 'rgba(56, 189, 248, 0.16)',
    softBg: 'rgba(56, 189, 248, 0.12)',
    border: 'rgba(56, 189, 248, 0.34)',
    text: '#E0F2FE',
    buttonBg: '#F4F5F7',
    buttonText: '#0B0C0E',
  },
  CRIMSON: {
    id: 'CRIMSON',
    name: 'Prague Crimson',
    primary: '#f43f5e',
    glow: 'rgba(244, 63, 94, 0.35)',
    softBg: 'rgba(244, 63, 94, 0.16)',
    border: 'rgba(244, 63, 94, 0.50)',
    text: '#fecdd3',
    buttonBg: '#f43f5e',
    buttonText: '#ffffff',
  },
  EMERALD: {
    id: 'EMERALD',
    name: 'Emerald Pulse',
    primary: '#10b981',
    glow: 'rgba(16, 185, 129, 0.35)',
    softBg: 'rgba(16, 185, 129, 0.16)',
    border: 'rgba(16, 185, 129, 0.48)',
    text: '#a7f3d0',
    buttonBg: '#10b981',
    buttonText: '#022c22',
  },
  AMBER: {
    id: 'AMBER',
    name: 'Solar Amber',
    primary: '#f59e0b',
    glow: 'rgba(245, 158, 11, 0.35)',
    softBg: 'rgba(245, 158, 11, 0.16)',
    border: 'rgba(245, 158, 11, 0.50)',
    text: '#fde68a',
    buttonBg: '#f59e0b',
    buttonText: '#020617',
  },
};

export type NamedGraphicsPresetId = GraphicsQualityId;

export interface GraphicsPresetMeta {
  id: GraphicsQualityId;
  label: string;
  values: Omit<GraphicsSettings, 'preset' | 'frameRate' | 'performanceOverlay'>;
}

export const GRAPHICS_PRESETS: Record<GraphicsQualityId, GraphicsPresetMeta> = {
  LOW: {
    id: 'LOW',
    label: 'Low',
    values: {
      scenery3D: false,
      buildingShadows: false,
      waterReflections: false,
      cartographic2D: false,
      tiltShiftVignette: false,
      routeGlowIntensity: 40,
      particleDensity: 40,
      nightIntensity: 90,
      pixelRatioCap: 1.35,
      cockpitHud: false,
      volumetricMist: false,
      mistIntensity: 0,
      transportCrafts3D: false,
      stopDioramas3D: false,
      spaceTimeCube: false,
    },
  },
  MEDIUM: {
    id: 'MEDIUM',
    label: 'Medium',
    values: {
      scenery3D: true,
      buildingShadows: false,
      waterReflections: true,
      cartographic2D: true,
      tiltShiftVignette: false,
      routeGlowIntensity: 85,
      particleDensity: 80,
      nightIntensity: 100,
      pixelRatioCap: 1.35,
      cockpitHud: false,
      volumetricMist: false,
      mistIntensity: 0,
      transportCrafts3D: true,
      stopDioramas3D: true,
      spaceTimeCube: false,
    },
  },
  HIGH: {
    id: 'HIGH',
    label: 'High',
    values: {
      scenery3D: true,
      buildingShadows: true,
      waterReflections: true,
      cartographic2D: true,
      tiltShiftVignette: true,
      routeGlowIntensity: 100,
      particleDensity: 100,
      nightIntensity: 100,
      pixelRatioCap: 1.75,
      cockpitHud: false,
      volumetricMist: true,
      mistIntensity: 65,
      transportCrafts3D: true,
      stopDioramas3D: true,
      spaceTimeCube: false,
    },
  },
  VERY_HIGH: {
    id: 'VERY_HIGH',
    label: 'Very High',
    values: {
      scenery3D: true,
      buildingShadows: true,
      waterReflections: true,
      cartographic2D: true,
      tiltShiftVignette: true,
      routeGlowIntensity: 135,
      particleDensity: 140,
      nightIntensity: 115,
      pixelRatioCap: 2.15,
      cockpitHud: false,
      volumetricMist: true,
      mistIntensity: 90,
      transportCrafts3D: true,
      stopDioramas3D: true,
      spaceTimeCube: false,
    },
  },
};

export const DEFAULT_GRAPHICS: GraphicsSettings = {
  preset: 'HIGH',
  frameRate: 60,
  performanceOverlay: false,
  ...GRAPHICS_PRESETS.HIGH.values,
};

export const DEFAULT_SOUNDS: SoundSettings = {
  masterEnabled: true,
  masterVolume: 70,
  scrubberTicks: true,
  arrivalChimes: true,
  ambientSoundscape: true,
  uiFeedback: true,
  spatialFoley: true,
  foleyIntensity: 75,
};

export const DEFAULT_SETTINGS: AppSettings = {
  accentTheme: 'CYAN',
  routeWidth: 4,
  routeGlow: true,
  units: 'METRIC',
  mapStyle: 'DARK',
  enable3D: false,
  globeProjection: true,
  building3dMinZoom: DEFAULT_BUILDING_3D_MIN_ZOOM,
  solarSync: true,
  hapticsEnabled: true,
  smartPacing: true,
  timelineScaleMode: 'story',
  defaultCameraMode: 'CHASE',
  worldAwakening: true,
  autoDimHud: true,
  seasonOverride: 'auto',
  seasonalDecorations: true,
  graphics: DEFAULT_GRAPHICS,
  sounds: DEFAULT_SOUNDS,
};

const STORAGE_KEY = 'chronomap.settings.v1';

export function detectGraphicsPreset(
  g: Omit<GraphicsSettings, 'preset' | 'frameRate' | 'performanceOverlay'>
): GraphicsPresetId {
  const keys: GraphicsQualityId[] = ['LOW', 'MEDIUM', 'HIGH', 'VERY_HIGH'];
  for (const key of keys) {
    const p = GRAPHICS_PRESETS[key].values;
    if (
      g.scenery3D === p.scenery3D &&
      g.buildingShadows === p.buildingShadows &&
      g.waterReflections === p.waterReflections &&
      g.cartographic2D === p.cartographic2D &&
      g.tiltShiftVignette === p.tiltShiftVignette &&
      g.routeGlowIntensity === p.routeGlowIntensity &&
      g.particleDensity === p.particleDensity &&
      g.nightIntensity === p.nightIntensity &&
      g.pixelRatioCap === p.pixelRatioCap &&
      g.cockpitHud === p.cockpitHud &&
      g.volumetricMist === p.volumetricMist &&
      g.mistIntensity === p.mistIntensity &&
      g.transportCrafts3D === p.transportCrafts3D &&
      g.stopDioramas3D === p.stopDioramas3D &&
      g.spaceTimeCube === p.spaceTimeCube
    ) {
      return key;
    }
  }
  return 'CUSTOM';
}

export function buildGraphicsPreset(
  presetId: GraphicsQualityId,
  frameRate: FrameRateCap = DEFAULT_GRAPHICS.frameRate,
  performanceOverlay = DEFAULT_GRAPHICS.performanceOverlay
): GraphicsSettings {
  return {
    preset: presetId,
    frameRate,
    performanceOverlay,
    ...GRAPHICS_PRESETS[presetId].values,
  };
}

function normalizePixelRatioCap(val: unknown): PixelRatioCap {
  if (
    val === 1 ||
    val === 1.25 ||
    val === 1.35 ||
    val === 1.5 ||
    val === 1.75 ||
    val === 2 ||
    val === 2.15
  ) {
    return val;
  }
  return DEFAULT_GRAPHICS.pixelRatioCap;
}

function normalizeFrameRate(val: unknown): FrameRateCap {
  if (val === 30 || val === 60 || val === 'UNLIMITED') return val;
  return DEFAULT_GRAPHICS.frameRate;
}

function clampInt(val: unknown, min: number, max: number, fallback: number): number {
  if (typeof val === 'number' && Number.isFinite(val)) {
    return Math.min(max, Math.max(min, Math.round(val)));
  }
  return fallback;
}

function normalizeGraphics(
  raw: Partial<GraphicsSettings> | undefined,
  legacyRouteGlow: boolean
): GraphicsSettings {
  if (!raw || typeof raw !== 'object') {
    const fallbackValues: Omit<
      GraphicsSettings,
      'preset' | 'frameRate' | 'performanceOverlay'
    > = {
      ...GRAPHICS_PRESETS.HIGH.values,
      routeGlowIntensity: legacyRouteGlow
        ? GRAPHICS_PRESETS.HIGH.values.routeGlowIntensity
        : 0,
    };
    return {
      ...fallbackValues,
      frameRate: DEFAULT_GRAPHICS.frameRate,
      performanceOverlay: DEFAULT_GRAPHICS.performanceOverlay,
      preset: detectGraphicsPreset(fallbackValues),
    };
  }

  // Migrate legacy v1.8–v2.1 preset names cleanly if user had stored them
  const rawPreset = (raw as { preset?: string }).preset;
  const normalizedPerfOverlay =
    typeof raw.performanceOverlay === 'boolean'
      ? raw.performanceOverlay
      : DEFAULT_GRAPHICS.performanceOverlay;
  if (rawPreset === 'BATTERY' && raw.waterReflections === undefined) {
    return buildGraphicsPreset(
      'LOW',
      normalizeFrameRate(raw.frameRate),
      normalizedPerfOverlay
    );
  }
  if (rawPreset === 'BALANCED' && raw.waterReflections === undefined) {
    return buildGraphicsPreset(
      'HIGH',
      normalizeFrameRate(raw.frameRate),
      normalizedPerfOverlay
    );
  }
  if (rawPreset === 'ULTRA' && raw.waterReflections === undefined) {
    return buildGraphicsPreset(
      'VERY_HIGH',
      normalizeFrameRate(raw.frameRate),
      normalizedPerfOverlay
    );
  }

  const values: Omit<
    GraphicsSettings,
    'preset' | 'frameRate' | 'performanceOverlay'
  > = {
    scenery3D:
      typeof raw.scenery3D === 'boolean'
        ? raw.scenery3D
        : DEFAULT_GRAPHICS.scenery3D,
    buildingShadows:
      typeof raw.buildingShadows === 'boolean'
        ? raw.buildingShadows
        : DEFAULT_GRAPHICS.buildingShadows,
    waterReflections:
      typeof raw.waterReflections === 'boolean'
        ? raw.waterReflections
        : DEFAULT_GRAPHICS.waterReflections,
    cartographic2D:
      typeof raw.cartographic2D === 'boolean'
        ? raw.cartographic2D
        : DEFAULT_GRAPHICS.cartographic2D,
    tiltShiftVignette:
      typeof raw.tiltShiftVignette === 'boolean'
        ? raw.tiltShiftVignette
        : DEFAULT_GRAPHICS.tiltShiftVignette,
    routeGlowIntensity: clampInt(
      raw.routeGlowIntensity,
      0,
      150,
      legacyRouteGlow ? DEFAULT_GRAPHICS.routeGlowIntensity : 0
    ),
    particleDensity: clampInt(
      raw.particleDensity,
      0,
      150,
      DEFAULT_GRAPHICS.particleDensity
    ),
    nightIntensity: clampInt(
      raw.nightIntensity,
      50,
      130,
      DEFAULT_GRAPHICS.nightIntensity
    ),
    pixelRatioCap: normalizePixelRatioCap(raw.pixelRatioCap),
    cockpitHud:
      typeof raw.cockpitHud === 'boolean'
        ? raw.cockpitHud
        : DEFAULT_GRAPHICS.cockpitHud,
    volumetricMist:
      typeof raw.volumetricMist === 'boolean'
        ? raw.volumetricMist
        : DEFAULT_GRAPHICS.volumetricMist,
    mistIntensity: clampInt(
      raw.mistIntensity,
      0,
      100,
      DEFAULT_GRAPHICS.mistIntensity
    ),
    transportCrafts3D:
      typeof raw.transportCrafts3D === 'boolean'
        ? raw.transportCrafts3D
        : DEFAULT_GRAPHICS.transportCrafts3D,
    stopDioramas3D:
      typeof raw.stopDioramas3D === 'boolean'
        ? raw.stopDioramas3D
        : DEFAULT_GRAPHICS.stopDioramas3D,
    spaceTimeCube:
      typeof raw.spaceTimeCube === 'boolean'
        ? raw.spaceTimeCube
        : DEFAULT_GRAPHICS.spaceTimeCube,
  };

  return {
    preset: detectGraphicsPreset(values),
    frameRate: normalizeFrameRate(raw.frameRate),
    performanceOverlay: normalizedPerfOverlay,
    ...values,
  };
}

function normalizeSounds(raw: Partial<SoundSettings> | undefined): SoundSettings {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_SOUNDS };
  }
  return {
    masterEnabled:
      typeof raw.masterEnabled === 'boolean'
        ? raw.masterEnabled
        : DEFAULT_SOUNDS.masterEnabled,
    masterVolume: clampInt(raw.masterVolume, 0, 100, DEFAULT_SOUNDS.masterVolume),
    scrubberTicks:
      typeof raw.scrubberTicks === 'boolean'
        ? raw.scrubberTicks
        : DEFAULT_SOUNDS.scrubberTicks,
    arrivalChimes:
      typeof raw.arrivalChimes === 'boolean'
        ? raw.arrivalChimes
        : DEFAULT_SOUNDS.arrivalChimes,
    ambientSoundscape:
      typeof raw.ambientSoundscape === 'boolean'
        ? raw.ambientSoundscape
        : DEFAULT_SOUNDS.ambientSoundscape,
    uiFeedback:
      typeof raw.uiFeedback === 'boolean'
        ? raw.uiFeedback
        : DEFAULT_SOUNDS.uiFeedback,
    spatialFoley:
      typeof raw.spatialFoley === 'boolean'
        ? raw.spatialFoley
        : DEFAULT_SOUNDS.spatialFoley,
    foleyIntensity: clampInt(
      raw.foleyIntensity,
      0,
      100,
      DEFAULT_SOUNDS.foleyIntensity
    ),
  };
}

export function loadSettings(): AppSettings {
  if (typeof window === 'undefined' || !window.localStorage) {
    return DEFAULT_SETTINGS;
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    // v2.2.0 standardizes on ChronoMap's signature Cyan/Amber instrument palette
    const accentTheme: AccentThemeId = 'CYAN';
    const routeWidth = clampInt(
      parsed.routeWidth,
      2,
      8,
      DEFAULT_SETTINGS.routeWidth
    );
    const legacyRouteGlow =
      typeof parsed.routeGlow === 'boolean'
        ? parsed.routeGlow
        : DEFAULT_SETTINGS.routeGlow;
    const graphics = normalizeGraphics(parsed.graphics, legacyRouteGlow);
    const sounds = normalizeSounds(parsed.sounds);
    const routeGlow = graphics.routeGlowIntensity > 0;
    const units =
      parsed.units === 'IMPERIAL' || parsed.units === 'METRIC'
        ? parsed.units
        : DEFAULT_SETTINGS.units;
    const mapStyle =
      parsed.mapStyle === 'DARK' ||
      parsed.mapStyle === 'SATELLITE' ||
      parsed.mapStyle === 'DAYLIGHT' ||
      parsed.mapStyle === 'DYNAMIC' ||
      parsed.mapStyle === 'clay' ||
      parsed.mapStyle === 'lidar'
        ? parsed.mapStyle
        : DEFAULT_SETTINGS.mapStyle;
    const enable3D =
      typeof parsed.enable3D === 'boolean'
        ? parsed.enable3D
        : DEFAULT_SETTINGS.enable3D;
    const globeProjection =
      typeof parsed.globeProjection === 'boolean'
        ? parsed.globeProjection
        : DEFAULT_SETTINGS.globeProjection;
    const building3dMinZoom =
      typeof parsed.building3dMinZoom === 'number' &&
      Number.isFinite(parsed.building3dMinZoom)
        ? normalizeBuilding3DStartZoom(parsed.building3dMinZoom)
        : DEFAULT_SETTINGS.building3dMinZoom;
    const solarSync =
      typeof parsed.solarSync === 'boolean'
        ? parsed.solarSync
        : DEFAULT_SETTINGS.solarSync;
    const hapticsEnabled =
      typeof parsed.hapticsEnabled === 'boolean'
        ? parsed.hapticsEnabled
        : DEFAULT_SETTINGS.hapticsEnabled;
    const smartPacing =
      typeof parsed.smartPacing === 'boolean'
        ? parsed.smartPacing
        : DEFAULT_SETTINGS.smartPacing;
    const timelineScaleMode =
      parsed.timelineScaleMode === 'story' || parsed.timelineScaleMode === 'clock'
        ? parsed.timelineScaleMode
        : DEFAULT_SETTINGS.timelineScaleMode;
    const defaultCameraMode =
      parsed.defaultCameraMode === 'CHASE' ||
      parsed.defaultCameraMode === 'FREE' ||
      parsed.defaultCameraMode === 'OVERVIEW'
        ? parsed.defaultCameraMode
        : DEFAULT_SETTINGS.defaultCameraMode;
    const worldAwakening =
      typeof parsed.worldAwakening === 'boolean'
        ? parsed.worldAwakening
        : DEFAULT_SETTINGS.worldAwakening;
    const autoDimHud =
      typeof parsed.autoDimHud === 'boolean'
        ? parsed.autoDimHud
        : DEFAULT_SETTINGS.autoDimHud;
    const seasonOverride: SeasonOverride =
      parsed.seasonOverride === 'auto' ||
      parsed.seasonOverride === 'spring' ||
      parsed.seasonOverride === 'summer' ||
      parsed.seasonOverride === 'autumn' ||
      parsed.seasonOverride === 'winter'
        ? parsed.seasonOverride
        : DEFAULT_SETTINGS.seasonOverride;
    const seasonalDecorations =
      typeof parsed.seasonalDecorations === 'boolean'
        ? parsed.seasonalDecorations
        : DEFAULT_SETTINGS.seasonalDecorations;

    return {
      accentTheme,
      routeWidth,
      routeGlow,
      units,
      mapStyle,
      enable3D,
      globeProjection,
      building3dMinZoom,
      solarSync,
      hapticsEnabled,
      smartPacing,
      timelineScaleMode,
      defaultCameraMode,
      worldAwakening,
      autoDimHud,
      seasonOverride,
      seasonalDecorations,
      graphics,
      sounds,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(settings: AppSettings): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ...settings, accentTheme: 'CYAN' })
    );
  } catch {
    // Ignore storage quota errors
  }
}
