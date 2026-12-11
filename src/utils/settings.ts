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

export const APP_VERSION = 'v3.2.0';
export const DEFAULT_COCKPIT_HUD_ENABLED = false;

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
    name: 'Chrono Cyan',
    primary: '#22d3ee',
    glow: 'rgba(34, 211, 238, 0.35)',
    softBg: 'rgba(34, 211, 238, 0.16)',
    border: 'rgba(34, 211, 238, 0.48)',
    text: '#a5f3fc',
    buttonBg: '#22d3ee',
    buttonText: '#020617',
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
  values: Omit<GraphicsSettings, 'preset' | 'frameRate'>;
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
      pixelRatioCap: 1,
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
      pixelRatioCap: 1.25,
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
      pixelRatioCap: 1.5,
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
      pixelRatioCap: 2,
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
  solarSync: true,
  hapticsEnabled: true,
  smartPacing: true,
  seasonOverride: 'auto',
  seasonalDecorations: true,
  graphics: DEFAULT_GRAPHICS,
  sounds: DEFAULT_SOUNDS,
};

const STORAGE_KEY = 'chronomap.settings.v1';

export function detectGraphicsPreset(
  g: Omit<GraphicsSettings, 'preset' | 'frameRate'>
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
  frameRate: FrameRateCap = DEFAULT_GRAPHICS.frameRate
): GraphicsSettings {
  return {
    preset: presetId,
    frameRate,
    ...GRAPHICS_PRESETS[presetId].values,
  };
}

function normalizePixelRatioCap(val: unknown): PixelRatioCap {
  if (val === 1 || val === 1.25 || val === 1.5 || val === 2) return val;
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
    const fallbackValues: Omit<GraphicsSettings, 'preset' | 'frameRate'> = {
      ...GRAPHICS_PRESETS.HIGH.values,
      routeGlowIntensity: legacyRouteGlow
        ? GRAPHICS_PRESETS.HIGH.values.routeGlowIntensity
        : 0,
    };
    return {
      ...fallbackValues,
      frameRate: DEFAULT_GRAPHICS.frameRate,
      preset: detectGraphicsPreset(fallbackValues),
    };
  }

  // Migrate legacy v1.8–v2.1 preset names cleanly if user had stored them
  const rawPreset = (raw as { preset?: string }).preset;
  if (rawPreset === 'BATTERY' && raw.waterReflections === undefined) {
    return buildGraphicsPreset('LOW', normalizeFrameRate(raw.frameRate));
  }
  if (rawPreset === 'BALANCED' && raw.waterReflections === undefined) {
    return buildGraphicsPreset('HIGH', normalizeFrameRate(raw.frameRate));
  }
  if (rawPreset === 'ULTRA' && raw.waterReflections === undefined) {
    return buildGraphicsPreset('VERY_HIGH', normalizeFrameRate(raw.frameRate));
  }

  const values: Omit<GraphicsSettings, 'preset' | 'frameRate'> = {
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
      solarSync,
      hapticsEnabled,
      smartPacing,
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
