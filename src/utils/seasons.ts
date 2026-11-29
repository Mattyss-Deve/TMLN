import type {
  SeasonalParticleType,
  SeasonId,
  SeasonOverride,
  Trip,
} from '../types/timeline';
import { clamp } from './geo';

export interface SeasonPalette {
  id: SeasonId;
  label: string;
  shortLabel: string;
  accentColor: string;
  groundTint: string;
  groundTintOpacityDay: number;
  groundTintOpacityNight: number;
  parkColor: string;
  parkColorNight: string;
  waterColor: string;
  waterColorNight: string;
  roadAccentColor: string;
  buildingWallColor: string;
  buildingWallColorNight: string;
  buildingRoofColor: string;
  buildingRoofColorNight: string;
  windowGlowColor: string;
  foliageColors: [string, string, string];
  foliageHeightScale: number;
  fogHorizonColor: string;
  routeTintColor: string;
  particleType: SeasonalParticleType;
}

export interface SeasonState {
  season: SeasonId;
  label: string;
  isOverridden: boolean;
  hemisphere: 'north' | 'south';
  palette: SeasonPalette;
}

export const SEASON_PALETTES: Record<SeasonId, SeasonPalette> = {
  spring: {
    id: 'spring',
    label: 'Spring',
    shortLabel: 'Spring',
    accentColor: '#f472b6',
    groundTint: '#f0fdf4',
    groundTintOpacityDay: 0.08,
    groundTintOpacityNight: 0.14,
    parkColor: '#4ade80',
    parkColorNight: '#164e3f',
    waterColor: '#38bdf8',
    waterColorNight: '#0c2340',
    roadAccentColor: '#f9a8d4',
    buildingWallColor: '#efe7de',
    buildingWallColorNight: '#1a2338',
    buildingRoofColor: '#f9e3ea',
    buildingRoofColorNight: '#33415c',
    windowGlowColor: '#fde68a',
    foliageColors: ['#f9a8d4', '#86efac', '#bef264'], // Sakura pink, fresh leaf, chartreuse
    foliageHeightScale: 0.92,
    fogHorizonColor: '#fce7f3',
    routeTintColor: '#f472b6',
    particleType: 'petals',
  },
  summer: {
    id: 'summer',
    label: 'Summer',
    shortLabel: 'Summer',
    accentColor: '#34d399',
    groundTint: '#fef3c7',
    groundTintOpacityDay: 0.06,
    groundTintOpacityNight: 0.1,
    parkColor: '#16a34a',
    parkColorNight: '#0d3622',
    waterColor: '#0ea5e9',
    waterColorNight: '#061a36',
    roadAccentColor: '#fbbf24',
    buildingWallColor: '#e8dfd0',
    buildingWallColorNight: '#152036',
    buildingRoofColor: '#f5efe2',
    buildingRoofColorNight: '#283b58',
    windowGlowColor: '#fbbf24',
    foliageColors: ['#15803d', '#16a34a', '#22c55e'], // Lush dense emerald canopies
    foliageHeightScale: 1.25,
    fogHorizonColor: '#dbeafe',
    routeTintColor: '#22d3ee',
    particleType: 'fireflies',
  },
  autumn: {
    id: 'autumn',
    label: 'Autumn',
    shortLabel: 'Autumn',
    accentColor: '#f59e0b',
    groundTint: '#ffedd5',
    groundTintOpacityDay: 0.12,
    groundTintOpacityNight: 0.16,
    parkColor: '#d97706',
    parkColorNight: '#45240e',
    waterColor: '#3b82f6',
    waterColorNight: '#0c1c36',
    roadAccentColor: '#fb923c',
    buildingWallColor: '#e2cfb8',
    buildingWallColorNight: '#221c29',
    buildingRoofColor: '#d9a473',
    buildingRoofColorNight: '#47332a',
    windowGlowColor: '#f97316',
    foliageColors: ['#d97706', '#dc2626', '#eab308'], // Multi-tone amber, crimson, gold
    foliageHeightScale: 1.08,
    fogHorizonColor: '#fed7aa',
    routeTintColor: '#f59e0b',
    particleType: 'leaves',
  },
  winter: {
    id: 'winter',
    label: 'Winter',
    shortLabel: 'Winter',
    accentColor: '#7dd3fc',
    groundTint: '#e2e8f0',
    groundTintOpacityDay: 0.16,
    groundTintOpacityNight: 0.18,
    parkColor: '#cbd5e1',
    parkColorNight: '#1e2c40',
    waterColor: '#1d4ed8',
    waterColorNight: '#081733',
    roadAccentColor: '#bae6fd',
    buildingWallColor: '#d1dbe8',
    buildingWallColorNight: '#121d33',
    buildingRoofColor: '#f1f5f9',
    buildingRoofColorNight: '#cbd5e1',
    windowGlowColor: '#fde047',
    foliageColors: ['#64748b', '#94a3b8', '#cbd5e1'], // Frosted evergreen & silver
    foliageHeightScale: 0.62,
    fogHorizonColor: '#cbd5e1',
    routeTintColor: '#38bdf8',
    particleType: 'snow',
  },
};

export const SEASON_ORDER: SeasonId[] = ['spring', 'summer', 'autumn', 'winter'];

export function blendHexColor(hexA: string, hexB: string, t: number): string {
  const k = clamp(t, 0, 1);
  const parse = (h: string) => {
    const clean = h.replace('#', '');
    const n = parseInt(clean, 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  };
  const a = parse(hexA);
  const b = parse(hexB);
  const r = Math.round(a.r + (b.r - a.r) * k);
  const g = Math.round(a.g + (b.g - a.g) * k);
  const bl = Math.round(a.b + (b.b - a.b) * k);
  return `#${((1 << 24) + (r << 16) + (g << 8) + bl).toString(16).slice(1)}`;
}

/**
 * Hemisphere-aware 4-season solver:
 * - Northern Hemisphere (`lat >= 0`): Mar–May Spring, Jun–Aug Summer, Sep–Nov Autumn, Dec–Feb Winter
 * - Southern Hemisphere (`lat < 0`): inverted cleanly by 6 months
 * - Manual `override` locks any season explicitly.
 */
export function computeSeasonState(
  timestampMs: number,
  lat: number,
  override: SeasonOverride = 'auto'
): SeasonState {
  const safeLat = Number.isFinite(lat) ? lat : 0;
  const safeTs = Number.isFinite(timestampMs) ? timestampMs : Date.now();
  const hemisphere: 'north' | 'south' = safeLat >= 0 ? 'north' : 'south';

  if (override !== 'auto' && override in SEASON_PALETTES) {
    const palette = SEASON_PALETTES[override];
    return {
      season: override,
      label: palette.label,
      isOverridden: true,
      hemisphere,
      palette,
    };
  }

  const rawMonth = new Date(safeTs).getMonth(); // 0=Jan .. 11=Dec
  const effectiveMonth = hemisphere === 'north' ? rawMonth : (rawMonth + 6) % 12;

  let season: SeasonId;
  if (effectiveMonth >= 2 && effectiveMonth <= 4) {
    season = 'spring';
  } else if (effectiveMonth >= 5 && effectiveMonth <= 7) {
    season = 'summer';
  } else if (effectiveMonth >= 8 && effectiveMonth <= 10) {
    season = 'autumn';
  } else {
    season = 'winter';
  }

  const palette = SEASON_PALETTES[season];
  return {
    season,
    label: palette.label,
    isOverridden: false,
    hemisphere,
    palette,
  };
}

/**
 * Deterministic PRNG (Mulberry32) so seasonal micro-props never jump between frames.
 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildPolygonRing(
  centerLat: number,
  centerLng: number,
  radiusMeters: number,
  sides: number,
  rotationRad: number
): [number, number][] {
  const degPerMeterLat = 1 / 111_320;
  const cosLat = Math.max(0.2, Math.cos((centerLat * Math.PI) / 180));
  const degPerMeterLng = degPerMeterLat / cosLat;

  const ring: [number, number][] = [];
  for (let i = 0; i < sides; i++) {
    const theta = rotationRad + (i / sides) * Math.PI * 2;
    const dLat = Math.sin(theta) * radiusMeters * degPerMeterLat;
    const dLng = Math.cos(theta) * radiusMeters * degPerMeterLng;
    ring.push([
      Number((centerLng + dLng).toFixed(6)),
      Number((centerLat + dLat).toFixed(6)),
    ]);
  }
  ring.push(ring[0]);
  return ring;
}

/**
 * Generates lightweight corridor-scoped low-poly 3D seasonal micro-props placed
 * cleanly beside the active trip's visit stops and sampled street intersections:
 * - Spring: pastel sakura blossom tree clusters
 * - Summer: lush tiered emerald crowns
 * - Autumn: golden-crimson maple tree clusters
 * - Winter: frosted ice-crystal spires & warm golden lantern plinths
 */
export function buildSeasonalMicroPropsGeoJson(
  trip: Trip | null,
  season: SeasonId
): GeoJSON.FeatureCollection {
  if (!trip || (trip.visits.length === 0 && trip.waypoints.length === 0)) {
    return { type: 'FeatureCollection', features: [] };
  }

  const palette = SEASON_PALETTES[season];
  const features: GeoJSON.Feature<GeoJSON.Polygon>[] = [];

  // Collect anchor points: visit stops + evenly sampled corridor intersections
  const anchors: { lat: number; lng: number; isVisit: boolean }[] = [];
  for (const v of trip.visits.slice(0, 14)) {
    anchors.push({ lat: v.lat, lng: v.lng, isVisit: true });
  }

  const wpCount = trip.waypoints.length;
  if (wpCount >= 6) {
    const targetIntersections = Math.min(18, Math.max(6, Math.floor(wpCount / 20)));
    const stride = Math.max(1, Math.floor(wpCount / targetIntersections));
    for (let i = stride; i < wpCount - 1; i += stride) {
      const wp = trip.waypoints[i];
      if (wp.mode === 'FLYING') continue;
      anchors.push({ lat: wp.lat, lng: wp.lng, isVisit: false });
      if (anchors.length >= 28) break;
    }
  }

  const seedBase =
    trip.id.split('').reduce((acc, ch) => acc * 31 + ch.charCodeAt(0), 7) ^
    season.charCodeAt(0);
  const rand = mulberry32(seedBase);

  for (let aIdx = 0; aIdx < anchors.length; aIdx++) {
    const anchor = anchors[aIdx];
    const clusterCount = anchor.isVisit ? 3 : 2;
    const degPerMeterLat = 1 / 111_320;
    const cosLat = Math.max(0.2, Math.cos((anchor.lat * Math.PI) / 180));
    const degPerMeterLng = degPerMeterLat / cosLat;

    for (let c = 0; c < clusterCount; c++) {
      // Offset 14m..30m around the anchor so props frame the route without blocking the puck
      const angle = (c / clusterCount) * Math.PI * 2 + rand() * 1.1;
      const distM = 14 + rand() * 16;
      const pLat = anchor.lat + Math.sin(angle) * distM * degPerMeterLat;
      const pLng = anchor.lng + Math.cos(angle) * distM * degPerMeterLng;

      if (season === 'winter') {
        const isLantern = anchor.isVisit && c === 0;
        if (isLantern) {
          // Warm glowing architectural winter lantern plinth
          features.push({
            type: 'Feature',
            properties: {
              color: '#334155',
              base: 0,
              height: 3.0,
              kind: 'lantern-base',
            },
            geometry: {
              type: 'Polygon',
              coordinates: [buildPolygonRing(pLat, pLng, 1.5, 4, Math.PI / 4)],
            },
          });
          features.push({
            type: 'Feature',
            properties: {
              color: '#fde047',
              base: 3.0,
              height: 4.8,
              kind: 'lantern-glow',
            },
            geometry: {
              type: 'Polygon',
              coordinates: [buildPolygonRing(pLat, pLng, 1.8, 6, 0)],
            },
          });
        } else {
          // Faceted frosted ice-crystal spire (tier 1 + sparkling snow apex)
          const spireH = Number((5.8 + rand() * 4.4).toFixed(1));
          const rot = rand() * Math.PI;
          features.push({
            type: 'Feature',
            properties: {
              color: c % 2 === 0 ? '#bae6fd' : '#cbd5e1',
              base: 0,
              height: spireH,
              kind: 'ice-spire',
            },
            geometry: {
              type: 'Polygon',
              coordinates: [buildPolygonRing(pLat, pLng, 2.8 + rand() * 1.1, 5, rot)],
            },
          });
          features.push({
            type: 'Feature',
            properties: {
              color: '#f8fafc',
              base: Number((spireH * 0.65).toFixed(1)),
              height: Number((spireH + 1.8).toFixed(1)),
              kind: 'ice-apex',
            },
            geometry: {
              type: 'Polygon',
              coordinates: [buildPolygonRing(pLat, pLng, 1.5, 5, rot + 0.35)],
            },
          });
        }
      } else {
        // Organic seasonal tree crown (trunk + sculptural canopy polygon)
        const trunkH = Number((2.2 + rand() * 1.2).toFixed(1));
        const crownH = Number(
          (trunkH + (3.2 + rand() * 3.8) * palette.foliageHeightScale).toFixed(1)
        );
        const crownRadius = (3.0 + rand() * 2.2) * (season === 'summer' ? 1.15 : 1.0);
        const colorIdx = (aIdx + c) % palette.foliageColors.length;
        const crownColor = palette.foliageColors[colorIdx];
        const rot = rand() * Math.PI;

        features.push({
          type: 'Feature',
          properties: {
            color: season === 'spring' ? '#5c4033' : '#4a3728',
            base: 0,
            height: trunkH,
            kind: 'trunk',
          },
          geometry: {
            type: 'Polygon',
            coordinates: [buildPolygonRing(pLat, pLng, 0.9, 6, rot)],
          },
        });
        features.push({
          type: 'Feature',
          properties: {
            color: crownColor,
            base: Number((trunkH * 0.85).toFixed(1)),
            height: crownH,
            kind: 'crown',
          },
          geometry: {
            type: 'Polygon',
            coordinates: [buildPolygonRing(pLat, pLng, crownRadius, 7, rot)],
          },
        });
      }
    }
  }

  return {
    type: 'FeatureCollection',
    features,
  };
}
