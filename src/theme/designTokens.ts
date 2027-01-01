import type { ActivitySubtype, TransportMode } from '../types/timeline';

/**
 * Single Authoritative ChronoMap Design System Tokens (v5.0.0):
 * - Consolidated transport mode colors, labels, icon keys, and Google Takeout aliases
 * - Restrained Obsidian surface hierarchy (zero backdrop-filter over WebGL)
 * - Tactile GPU-only motion choreography & spacing scale
 */

export const SURFACE_TOKENS = {
  canvas: '#090A0C',
  sheet: '#111317',
  dock: 'rgba(15, 17, 21, 0.94)',
  hud: 'rgba(15, 17, 21, 0.90)',
  card: '#171A20',
  elevated: '#20242C',
  interactive: '#20242C',
  segmentedActive: '#272B33',
  hairline: 'rgba(255, 255, 255, 0.07)',
  borderSubtle: 'rgba(255, 255, 255, 0.08)',
  borderStrong: 'rgba(255, 255, 255, 0.16)',
  textPrimary: '#F4F5F7',
  textMuted: '#8B92A0',
  textSecondary: '#9CA3AF',
  textTertiary: '#6B7280',
  accentPrimary: '#F4F5F7',
  accentBrand: '#38BDF8',
  accentWarm: '#F59E0B',
  dockShadow: '0 14px 36px rgba(0, 0, 0, 0.46)',
  sheetShadow: '0 24px 60px rgba(0, 0, 0, 0.62)',
} as const;

export const SPACING_TOKENS = {
  touchMinPx: 44,
  dockRadiusPx: 20,
  sheetRadiusPx: 20,
  controlRadiusPx: 10,
  sheetPadX: 20,
  sheetPadY: 16,
  edgeGestureClearancePx: 20,
} as const;

export const MOTION_TOKENS = {
  easeOut: 'cubic-bezier(0.22, 1, 0.36, 1)',
  enterMs: 240,
  exitMs: 180,
  pressMs: 100,
  pressScale: 0.97,
  recenterMs: 450,
} as const;

export const ICON_STROKE_WIDTH = 1.6;

/**
 * Authoritative coarse transport mode palette.
 */
export const MODE_COLORS: Record<TransportMode, string> = {
  DRIVING: '#22d3ee', // cyan-400
  WALKING: '#34d399', // emerald-400
  CYCLING: '#a3e635', // lime-400
  TRANSIT: '#fbbf24', // amber-400
  FLYING: '#a78bfa', // violet-400
  STILL: '#94a3b8', // slate-400
};

export const MODE_LABELS: Record<TransportMode, string> = {
  DRIVING: 'Driving',
  WALKING: 'Walking',
  CYCLING: 'Cycling',
  TRANSIT: 'Transit',
  FLYING: 'Flying',
  STILL: 'Stationary',
};

export const MODE_ORDER: TransportMode[] = [
  'WALKING',
  'CYCLING',
  'DRIVING',
  'TRANSIT',
  'FLYING',
  'STILL',
];

/**
 * Authoritative fine-grained activity subtype palette & labels.
 */
export const SUBTYPE_COLORS: Record<ActivitySubtype, string> = {
  SUBWAY: '#8b5cf6', // violet-500 (Subterranean Subway Conduit)
  TRAM: '#fb923c', // orange-400
  BUS: '#22d3ee', // cyan-400
  TRAIN: '#fbbf24', // amber-400
  WALKING: '#34d399', // emerald-400
  RUNNING: '#10b981', // emerald-500
  DRIVING: '#22d3ee', // cyan-400
  CYCLING: '#a3e635', // lime-400
  FLYING: '#38bdf8', // sky-400
  STILL: '#94a3b8', // slate-400
};

export const SUBTYPE_LABELS: Record<ActivitySubtype, string> = {
  SUBWAY: 'Subway',
  TRAM: 'Tram',
  BUS: 'Bus',
  TRAIN: 'Train',
  WALKING: 'Walk',
  RUNNING: 'Run',
  DRIVING: 'Car',
  CYCLING: 'Cycling',
  FLYING: 'Flight',
  STILL: 'Stop',
};

export type RawGoogleActivityType =
  | 'WALKING'
  | 'RUNNING'
  | 'CYCLING'
  | 'IN_PASSENGER_VEHICLE'
  | 'IN_BUS'
  | 'IN_TRAM'
  | 'IN_TRAIN'
  | 'IN_SUBWAY'
  | 'FLYING'
  | 'STILL';

export type TransportIconKey =
  | 'Footprints'
  | 'Bike'
  | 'Car'
  | 'Bus'
  | 'TramFront'
  | 'TrainTrack'
  | 'TrainFront'
  | 'Plane'
  | 'MapPin';

export interface TransportModeSpec {
  id: RawGoogleActivityType;
  mode: TransportMode;
  subtype: ActivitySubtype;
  label: string;
  color: string;
  icon: TransportIconKey;
}

/**
 * Complete authoritative registry covering all Google Timeline activity types,
 * coarse transport modes, Lucide icon mappings, and exact hex colors.
 */
export const TRANSPORT_MODE_REGISTRY: Record<
  RawGoogleActivityType,
  TransportModeSpec
> = {
  WALKING: {
    id: 'WALKING',
    mode: 'WALKING',
    subtype: 'WALKING',
    label: SUBTYPE_LABELS.WALKING,
    color: SUBTYPE_COLORS.WALKING,
    icon: 'Footprints',
  },
  RUNNING: {
    id: 'RUNNING',
    mode: 'WALKING',
    subtype: 'RUNNING',
    label: SUBTYPE_LABELS.RUNNING,
    color: SUBTYPE_COLORS.RUNNING,
    icon: 'Footprints',
  },
  CYCLING: {
    id: 'CYCLING',
    mode: 'CYCLING',
    subtype: 'CYCLING',
    label: SUBTYPE_LABELS.CYCLING,
    color: SUBTYPE_COLORS.CYCLING,
    icon: 'Bike',
  },
  IN_PASSENGER_VEHICLE: {
    id: 'IN_PASSENGER_VEHICLE',
    mode: 'DRIVING',
    subtype: 'DRIVING',
    label: SUBTYPE_LABELS.DRIVING,
    color: SUBTYPE_COLORS.DRIVING,
    icon: 'Car',
  },
  IN_BUS: {
    id: 'IN_BUS',
    mode: 'TRANSIT',
    subtype: 'BUS',
    label: SUBTYPE_LABELS.BUS,
    color: SUBTYPE_COLORS.BUS,
    icon: 'Bus',
  },
  IN_TRAM: {
    id: 'IN_TRAM',
    mode: 'TRANSIT',
    subtype: 'TRAM',
    label: SUBTYPE_LABELS.TRAM,
    color: SUBTYPE_COLORS.TRAM,
    icon: 'TramFront',
  },
  IN_TRAIN: {
    id: 'IN_TRAIN',
    mode: 'TRANSIT',
    subtype: 'TRAIN',
    label: SUBTYPE_LABELS.TRAIN,
    color: SUBTYPE_COLORS.TRAIN,
    icon: 'TrainTrack',
  },
  IN_SUBWAY: {
    id: 'IN_SUBWAY',
    mode: 'TRANSIT',
    subtype: 'SUBWAY',
    label: SUBTYPE_LABELS.SUBWAY,
    color: SUBTYPE_COLORS.SUBWAY,
    icon: 'TrainFront',
  },
  FLYING: {
    id: 'FLYING',
    mode: 'FLYING',
    subtype: 'FLYING',
    label: SUBTYPE_LABELS.FLYING,
    color: SUBTYPE_COLORS.FLYING,
    icon: 'Plane',
  },
  STILL: {
    id: 'STILL',
    mode: 'STILL',
    subtype: 'STILL',
    label: SUBTYPE_LABELS.STILL,
    color: SUBTYPE_COLORS.STILL,
    icon: 'MapPin',
  },
};

export function resolveTransportSpec(
  key: RawGoogleActivityType | ActivitySubtype | TransportMode
): TransportModeSpec {
  if (key in TRANSPORT_MODE_REGISTRY) {
    return TRANSPORT_MODE_REGISTRY[key as RawGoogleActivityType];
  }
  switch (key) {
    case 'DRIVING':
      return TRANSPORT_MODE_REGISTRY.IN_PASSENGER_VEHICLE;
    case 'BUS':
      return TRANSPORT_MODE_REGISTRY.IN_BUS;
    case 'TRAM':
      return TRANSPORT_MODE_REGISTRY.IN_TRAM;
    case 'TRAIN':
    case 'TRANSIT':
      return TRANSPORT_MODE_REGISTRY.IN_TRAIN;
    case 'SUBWAY':
      return TRANSPORT_MODE_REGISTRY.IN_SUBWAY;
    case 'WALKING':
      return TRANSPORT_MODE_REGISTRY.WALKING;
    case 'RUNNING':
      return TRANSPORT_MODE_REGISTRY.RUNNING;
    case 'CYCLING':
      return TRANSPORT_MODE_REGISTRY.CYCLING;
    case 'FLYING':
      return TRANSPORT_MODE_REGISTRY.FLYING;
    case 'STILL':
    default:
      return TRANSPORT_MODE_REGISTRY.STILL;
  }
}

export function resolveTransportColor(
  mode: TransportMode,
  subtype?: ActivitySubtype
): string {
  if (subtype && subtype in SUBTYPE_COLORS) {
    return SUBTYPE_COLORS[subtype];
  }
  return MODE_COLORS[mode] ?? MODE_COLORS.STILL;
}
