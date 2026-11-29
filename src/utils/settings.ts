import type {
  AccentThemeId,
  AppSettings,
  GraphicsPresetId,
  GraphicsSettings,
  PixelRatioCap,
  SeasonOverride,
} from '../types/timeline';

export const APP_VERSION = 'v2.1.0';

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
    name: 'Cyber Cyan',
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

export type NamedGraphicsPresetId = Exclude<GraphicsPresetId, 'CUSTOM'>;

export interface GraphicsPresetMeta {
  id: NamedGraphicsPresetId;
  label: string;
  subtitle: string;
  values: Omit<GraphicsSettings, 'preset'>;
}

export const GRAPHICS_PRESETS: Record<NamedGraphicsPresetId, GraphicsPresetMeta> = {
  BATTERY: {
    id: 'BATTERY',
    label: 'Battery Saver',
    subtitle: '1.0x DPR · Low GPU load',
    values: {
      scenery3D: false,
      buildingShadows: false,
      cartographic2D: false,
      tiltShiftVignette: false,
      routeGlowIntensity: 40,
      pixelRatioCap: 1,
    },
  },
  BALANCED: {
    id: 'BALANCED',
    label: 'Balanced (60fps)',
    subtitle: '1.5x DPR · Crisp 60fps',
    values: {
      scenery3D: true,
      buildingShadows: true,
      cartographic2D: true,
      tiltShiftVignette: true,
      routeGlowIntensity: 100,
      pixelRatioCap: 1.5,
    },
  },
  ULTRA: {
    id: 'ULTRA',
    label: 'Ultra Showcase',
    subtitle: '2.0x DPR · Max detail',
    values: {
      scenery3D: true,
      buildingShadows: true,
      cartographic2D: true,
      tiltShiftVignette: true,
      routeGlowIntensity: 140,
      pixelRatioCap: 2,
    },
  },
};

export const DEFAULT_GRAPHICS: GraphicsSettings = {
  preset: 'BALANCED',
  ...GRAPHICS_PRESETS.BALANCED.values,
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
  seasonOverride: 'auto',
  seasonalDecorations: true,
  graphics: DEFAULT_GRAPHICS,
};

const STORAGE_KEY = 'chronomap.settings.v1';

export function detectGraphicsPreset(
  g: Omit<GraphicsSettings, 'preset'>
): GraphicsPresetId {
  const keys: NamedGraphicsPresetId[] = ['BATTERY', 'BALANCED', 'ULTRA'];
  for (const key of keys) {
    const p = GRAPHICS_PRESETS[key].values;
    if (
      g.scenery3D === p.scenery3D &&
      g.buildingShadows === p.buildingShadows &&
      g.cartographic2D === p.cartographic2D &&
      g.tiltShiftVignette === p.tiltShiftVignette &&
      g.routeGlowIntensity === p.routeGlowIntensity &&
      g.pixelRatioCap === p.pixelRatioCap
    ) {
      return key;
    }
  }
  return 'CUSTOM';
}

export function buildGraphicsPreset(
  presetId: NamedGraphicsPresetId
): GraphicsSettings {
  return {
    preset: presetId,
    ...GRAPHICS_PRESETS[presetId].values,
  };
}

function normalizePixelRatioCap(val: unknown): PixelRatioCap {
  if (val === 1 || val === 1.5 || val === 2) return val;
  return DEFAULT_GRAPHICS.pixelRatioCap;
}

function normalizeGraphics(
  raw: Partial<GraphicsSettings> | undefined,
  legacyRouteGlow: boolean
): GraphicsSettings {
  if (!raw || typeof raw !== 'object') {
    const fallbackValues = {
      ...DEFAULT_GRAPHICS,
      routeGlowIntensity: legacyRouteGlow ? DEFAULT_GRAPHICS.routeGlowIntensity : 0,
    };
    return {
      ...fallbackValues,
      preset: detectGraphicsPreset(fallbackValues),
    };
  }

  const values: Omit<GraphicsSettings, 'preset'> = {
    scenery3D:
      typeof raw.scenery3D === 'boolean'
        ? raw.scenery3D
        : DEFAULT_GRAPHICS.scenery3D,
    buildingShadows:
      typeof raw.buildingShadows === 'boolean'
        ? raw.buildingShadows
        : DEFAULT_GRAPHICS.buildingShadows,
    cartographic2D:
      typeof raw.cartographic2D === 'boolean'
        ? raw.cartographic2D
        : DEFAULT_GRAPHICS.cartographic2D,
    tiltShiftVignette:
      typeof raw.tiltShiftVignette === 'boolean'
        ? raw.tiltShiftVignette
        : DEFAULT_GRAPHICS.tiltShiftVignette,
    routeGlowIntensity:
      typeof raw.routeGlowIntensity === 'number' &&
      Number.isFinite(raw.routeGlowIntensity)
        ? Math.min(150, Math.max(0, Math.round(raw.routeGlowIntensity)))
        : legacyRouteGlow
          ? DEFAULT_GRAPHICS.routeGlowIntensity
          : 0,
    pixelRatioCap: normalizePixelRatioCap(raw.pixelRatioCap),
  };

  return {
    preset: detectGraphicsPreset(values),
    ...values,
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
    const accentTheme =
      parsed.accentTheme && parsed.accentTheme in ACCENT_THEMES
        ? parsed.accentTheme
        : DEFAULT_SETTINGS.accentTheme;
    const routeWidth =
      typeof parsed.routeWidth === 'number' && Number.isFinite(parsed.routeWidth)
        ? Math.min(8, Math.max(2, Math.round(parsed.routeWidth)))
        : DEFAULT_SETTINGS.routeWidth;
    const legacyRouteGlow =
      typeof parsed.routeGlow === 'boolean'
        ? parsed.routeGlow
        : DEFAULT_SETTINGS.routeGlow;
    const graphics = normalizeGraphics(parsed.graphics, legacyRouteGlow);
    const routeGlow = graphics.routeGlowIntensity > 0;
    const units =
      parsed.units === 'IMPERIAL' || parsed.units === 'METRIC'
        ? parsed.units
        : DEFAULT_SETTINGS.units;
    const mapStyle =
      parsed.mapStyle === 'DARK' ||
      parsed.mapStyle === 'SATELLITE' ||
      parsed.mapStyle === 'DAYLIGHT' ||
      parsed.mapStyle === 'DYNAMIC'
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
      seasonOverride,
      seasonalDecorations,
      graphics,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(settings: AppSettings): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors
  }
}
