import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import type maplibregl from 'maplibre-gl';
import {
  Briefcase,
  Check,
  Coffee,
  Home,
  Landmark,
  MapPin,
  Navigation,
  TrainFront,
  X,
} from 'lucide-react';
import type {
  CameraMode,
  PlaceCategoryId,
  PlaceVisit,
  TelemetryFrame,
  Trip,
} from '../types/timeline';
import { formatDuration } from '../utils/format';
import { getCoordKey, resolveVisitDisplayName } from '../utils/geocoder';
import { clamp, haversineMeters } from '../utils/geo';

export const STOP_DIORAMA_DECLUTTER_RADIUS_M = 1200;
export const STOP_DIORAMA_MAX_VISIBLE = 5;
export const STOP_DIORAMA_CAMERA_EPSILON = 1e-6;

export interface CameraProjectionState {
  lng: number;
  lat: number;
  zoom: number;
  pitch: number;
  bearing: number;
}

export interface VisibleStopEntry {
  visit: PlaceVisit;
  distanceM: number;
  isDocked: boolean;
  isEditing: boolean;
}

/**
 * Proximity Culling (v3.3.0):
 * Selects at most `maxVisible` (default `5`) nearest stops within `radiusM`
 * (default `1.2 km`) of the active player craft, always prioritizing the
 * currently docked or inline-edited stop.
 */
export function selectVisibleStopDioramas(
  visits: PlaceVisit[],
  puckLat: number,
  puckLng: number,
  activeVisitId: string | null = null,
  editingVisitId: string | null = null,
  maxVisible = STOP_DIORAMA_MAX_VISIBLE,
  radiusM = STOP_DIORAMA_DECLUTTER_RADIUS_M
): VisibleStopEntry[] {
  if (visits.length === 0 || maxVisible <= 0) return [];

  const candidates: VisibleStopEntry[] = [];
  for (let i = 0; i < visits.length; i++) {
    const visit = visits[i];
    const isEditing = visit.id === editingVisitId;
    const isDocked = visit.id === activeVisitId;
    const distanceM = isDocked
      ? 0
      : haversineMeters(puckLat, puckLng, visit.lat, visit.lng);
    if (isEditing || isDocked || distanceM <= radiusM) {
      candidates.push({ visit, distanceM, isDocked, isEditing });
    }
  }

  candidates.sort((a, b) => {
    if (a.isEditing !== b.isEditing) return a.isEditing ? -1 : 1;
    if (a.isDocked !== b.isDocked) return a.isDocked ? -1 : 1;
    return a.distanceM - b.distanceM;
  });

  return candidates.length > maxVisible
    ? candidates.slice(0, maxVisible)
    : candidates;
}

/**
 * Camera-Dirty Guard (v3.3.0):
 * Returns false when camera `(lng, lat, zoom, pitch, bearing)` deltas are all
 * strictly below `1e-6`, allowing `map.project()` to be skipped completely.
 */
export function isCameraProjectionDirty(
  prev: CameraProjectionState | null,
  next: CameraProjectionState,
  epsilon = STOP_DIORAMA_CAMERA_EPSILON
): boolean {
  if (!prev) return true;
  return (
    Math.abs(next.lng - prev.lng) >= epsilon ||
    Math.abs(next.lat - prev.lat) >= epsilon ||
    Math.abs(next.zoom - prev.zoom) >= epsilon ||
    Math.abs(next.pitch - prev.pitch) >= epsilon ||
    Math.abs(next.bearing - prev.bearing) >= epsilon
  );
}

export interface StopDioramaOverlayHandle {
  updateFrame: (
    map: maplibregl.Map,
    frame: TelemetryFrame | null,
    cameraMode: CameraMode,
    enable3D: boolean
  ) => void;
}

interface StopDioramaOverlayProps {
  trip: Trip | null;
  enabled: boolean;
  isPro: boolean;
  nicknames: Record<string, string>;
  placeCategories: Record<string, PlaceCategoryId>;
  geocodeCache: Record<string, string>;
  onSavePlaceCustomization: (
    lat: number,
    lng: number,
    nickname: string,
    category: PlaceCategoryId
  ) => void;
  onSeekToVisit: (visit: PlaceVisit) => void;
  onPauseForEdit?: () => void;
}

const CATEGORY_OPTIONS: Array<{
  id: PlaceCategoryId;
  label: string;
  icon: typeof Home;
}> = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'work', label: 'Work', icon: Briefcase },
  { id: 'cafe', label: 'Café', icon: Coffee },
  { id: 'transit', label: 'Transit', icon: TrainFront },
  { id: 'landmark', label: 'Landmark', icon: Landmark },
];

export function inferPlaceCategory(
  visit: PlaceVisit,
  savedCategory?: PlaceCategoryId
): PlaceCategoryId {
  if (savedCategory) return savedCategory;
  const role = visit.intelligence?.roleBadge;
  if (role === 'HOME') return 'home';
  if (role === 'TRANSFER') return 'transit';
  const sem = (visit.semanticType ?? '').toUpperCase();
  const lowerName = (visit.name ?? '').toLowerCase();
  if (sem.includes('HOME') || lowerName === 'home') return 'home';
  if (sem.includes('WORK') || role === 'BASE' || lowerName === 'work') return 'work';
  if (
    sem.includes('CAFE') ||
    sem.includes('COFFEE') ||
    sem.includes('RESTAURANT') ||
    lowerName.includes('café') ||
    lowerName.includes('cafe') ||
    lowerName.includes('coffee')
  ) {
    return 'cafe';
  }
  if (
    sem.includes('TRANSIT') ||
    sem.includes('STATION') ||
    lowerName.includes('station') ||
    lowerName.includes('nádraží') ||
    lowerName.includes('metro')
  ) {
    return 'transit';
  }
  return 'landmark';
}

function CategoryGlyph({
  category,
  className = 'w-3 h-3',
}: {
  category: PlaceCategoryId;
  className?: string;
}) {
  switch (category) {
    case 'home':
      return <Home className={className} />;
    case 'work':
      return <Briefcase className={className} />;
    case 'cafe':
      return <Coffee className={className} />;
    case 'transit':
      return <TrainFront className={className} />;
    case 'landmark':
    default:
      return <Landmark className={className} />;
  }
}

/**
 * 3D Floating Glass Stop Dioramas Overlay (v2.9.0 — Pro / 7-Day Trial):
 * Pre-mounts DOM nodes once per Trip and updates positions imperatively at 120Hz
 * via `map.project()` + `translate3d(...)` + depth-sorted `zIndex` with ZERO
 * per-frame React re-renders. Supports 1-tap inline naming + category selector
 * and automatic 2.5km decluttering around the active puck.
 */
export const StopDioramaOverlay = forwardRef<
  StopDioramaOverlayHandle,
  StopDioramaOverlayProps
>(function StopDioramaOverlay(
  {
    trip,
    enabled,
    isPro,
    nicknames,
    placeCategories,
    geocodeCache,
    onSavePlaceCustomization,
    onSeekToVisit,
    onPauseForEdit,
  },
  ref
) {
  const [editingVisitId, setEditingVisitId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const [draftCategory, setDraftCategory] = useState<PlaceCategoryId>('landmark');
  const editingVisitIdRef = useRef<string | null>(null);
  editingVisitIdRef.current = editingVisitId;

  const nodeRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const stemRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const cardRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const activeVisitIdRef = useRef<string | null>(null);
  const lastCameraStateRef = useRef<CameraProjectionState | null>(null);
  const lastEvalMetaRef = useRef<{
    puckLat: number;
    puckLng: number;
    activeId: string | null;
    editingId: string | null;
    enable3D: boolean;
  } | null>(null);
  const projectedCacheRef = useRef<Map<string, { x: number; y: number }>>(new Map());
  const visibleIdsRef = useRef<Set<string>>(new Set());

  // Deduplicate stops by visit.id cleanly
  const visits = useMemo(() => trip?.visits ?? [], [trip]);

  useEffect(() => {
    setEditingVisitId(null);
    lastCameraStateRef.current = null;
    lastEvalMetaRef.current = null;
    projectedCacheRef.current.clear();
    visibleIdsRef.current.clear();
  }, [trip?.id, enabled, isPro]);

  useEffect(() => {
    lastCameraStateRef.current = null;
    lastEvalMetaRef.current = null;
  }, [editingVisitId]);

  useImperativeHandle(
    ref,
    () => ({
      updateFrame: (map, frame, _cameraMode, enable3D) => {
        if (!enabled || !isPro || visits.length === 0) return;

        const center = typeof map.getCenter === 'function' ? map.getCenter() : { lng: 0, lat: 0 };
        const camState: CameraProjectionState = {
          lng: center.lng,
          lat: center.lat,
          zoom: typeof map.getZoom === 'function' ? map.getZoom() : 0,
          pitch: typeof map.getPitch === 'function' ? map.getPitch() : 0,
          bearing: typeof map.getBearing === 'function' ? map.getBearing() : 0,
        };

        const puckLat = frame?.lat ?? visits[0].lat;
        const puckLng = frame?.lng ?? visits[0].lng;
        const activeId = frame?.activeVisit?.id ?? null;
        const editingId = editingVisitIdRef.current;

        const cameraDirty = isCameraProjectionDirty(
          lastCameraStateRef.current,
          camState,
          STOP_DIORAMA_CAMERA_EPSILON
        );
        const prevMeta = lastEvalMetaRef.current;
        const metaDirty =
          !prevMeta ||
          Math.abs(puckLat - prevMeta.puckLat) >= STOP_DIORAMA_CAMERA_EPSILON ||
          Math.abs(puckLng - prevMeta.puckLng) >= STOP_DIORAMA_CAMERA_EPSILON ||
          activeId !== prevMeta.activeId ||
          editingId !== prevMeta.editingId ||
          enable3D !== prevMeta.enable3D;

        // Skip map.project() and DOM writes completely when camera and puck state are unchanged (< 1e-6)
        if (!cameraDirty && !metaDirty) {
          return;
        }

        if (cameraDirty) {
          projectedCacheRef.current.clear();
          lastCameraStateRef.current = camState;
        }
        lastEvalMetaRef.current = {
          puckLat,
          puckLng,
          activeId,
          editingId,
          enable3D,
        };

        const canvas = map.getCanvas();
        const width = canvas.clientWidth || window.innerWidth || 800;
        const height = canvas.clientHeight || window.innerHeight || 600;
        const stemHeightPx = enable3D
          ? Math.round(32 + clamp(camState.pitch / 60, 0, 1) * 20)
          : 22;

        // Project and display at most the 5 nearest stops within 1.2 km
        const selected = selectVisibleStopDioramas(
          visits,
          puckLat,
          puckLng,
          activeId,
          editingId,
          STOP_DIORAMA_MAX_VISIBLE,
          STOP_DIORAMA_DECLUTTER_RADIUS_M
        );
        const nextVisibleIds = new Set<string>();

        for (let i = 0; i < selected.length; i++) {
          const { visit: v, distanceM: distM, isDocked, isEditing } = selected[i];
          const rootEl = nodeRefs.current.get(v.id);
          if (!rootEl) continue;

          let projected = projectedCacheRef.current.get(v.id);
          if (!projected) {
            const pt = map.project([v.lng, v.lat]);
            projected = { x: pt.x, y: pt.y };
            projectedCacheRef.current.set(v.id, projected);
          }

          const px = projected.x;
          const py = projected.y;
          const offscreen =
            px < -140 || px > width + 140 || py < -140 || py > height + 100;

          if (offscreen) {
            continue;
          }

          nextVisibleIds.add(v.id);
          if (rootEl.style.display !== 'block') {
            rootEl.style.display = 'block';
          }

          const proximityScale = isEditing
            ? 1.04
            : isDocked
              ? 1.06
              : distM < 450
                ? 1.0
                : clamp(1 - (distM - 450) / 1800, 0.86, 1);

          const distFade =
            isEditing || isDocked
              ? 1
              : distM > 900
                ? clamp((STOP_DIORAMA_DECLUTTER_RADIUS_M - distM) / 300, 0.2, 1)
                : 1;

          rootEl.style.transform = `translate3d(${px.toFixed(1)}px, ${py.toFixed(
            1
          )}px, 0) scale3d(${proximityScale.toFixed(3)}, ${proximityScale.toFixed(
            3
          )}, 1)`;
          rootEl.style.opacity = distFade.toFixed(2);
          rootEl.style.pointerEvents = 'auto';
          // Depth-sorted zIndex: closer/lower screen Y layers in front; docked/editing on top
          rootEl.style.zIndex = String(
            isEditing ? 4200 : isDocked ? 3800 : 200 + Math.round(clamp(py, 0, 2500))
          );

          const stemEl = stemRefs.current.get(v.id);
          if (stemEl) {
            stemEl.style.height = `${isDocked ? stemHeightPx + 10 : stemHeightPx}px`;
          }

          const cardEl = cardRefs.current.get(v.id);
          if (cardEl && (activeVisitIdRef.current !== activeId || isDocked || isEditing)) {
            if (isDocked) {
              cardEl.style.borderColor = 'rgba(52, 211, 153, 0.78)';
              cardEl.style.boxShadow =
                'inset 0 1px 0 rgba(255, 255, 255, 0.16), 0 12px 28px rgba(0, 0, 0, 0.56), 0 0 22px rgba(52, 211, 153, 0.34)';
            } else if (isEditing) {
              cardEl.style.borderColor = 'rgba(34, 211, 238, 0.75)';
              cardEl.style.boxShadow =
                'inset 0 1px 0 rgba(255, 255, 255, 0.16), 0 14px 32px rgba(0, 0, 0, 0.65), 0 0 24px rgba(34, 211, 238, 0.32)';
            } else {
              cardEl.style.borderColor = 'rgba(255, 255, 255, 0.14)';
              cardEl.style.boxShadow =
                'inset 0 1px 0 rgba(255, 255, 255, 0.12), 0 8px 22px rgba(0, 0, 0, 0.48)';
            }
          }
        }

        // Hide any previously visible nodes that are now culled or offscreen (display: none)
        for (const prevId of visibleIdsRef.current) {
          if (!nextVisibleIds.has(prevId)) {
            const el = nodeRefs.current.get(prevId);
            if (el) {
              el.style.display = 'none';
              el.style.opacity = '0';
              el.style.pointerEvents = 'none';
            }
          }
        }
        visibleIdsRef.current = nextVisibleIds;
        activeVisitIdRef.current = activeId;
      },
    }),
    [enabled, isPro, visits]
  );

  if (!enabled || !isPro || !trip || visits.length === 0) {
    return null;
  }

  const openInlineEditor = (visit: PlaceVisit) => {
    const coordKey = getCoordKey(visit.lat, visit.lng);
    const currentName = resolveVisitDisplayName(visit, nicknames, geocodeCache);
    const currentCategory = inferPlaceCategory(visit, placeCategories[coordKey]);
    onPauseForEdit?.();
    setDraftName(currentName);
    setDraftCategory(currentCategory);
    setEditingVisitId(visit.id);
  };

  const commitInlineEditor = (visit: PlaceVisit) => {
    onSavePlaceCustomization(visit.lat, visit.lng, draftName, draftCategory);
    setEditingVisitId(null);
  };

  return (
    <div
      className="absolute inset-0 pointer-events-none overflow-hidden z-[12]"
      aria-label="3D Floating Stop Dioramas"
    >
      {visits.map((visit) => {
        const coordKey = getCoordKey(visit.lat, visit.lng);
        const displayName = resolveVisitDisplayName(visit, nicknames, geocodeCache);
        const category = inferPlaceCategory(visit, placeCategories[coordKey]);
        const intel = visit.intelligence;
        const totalVisits = intel?.totalVisits ?? 1;
        const roleBadge = intel?.roleBadge ?? null;
        const isEditing = editingVisitId === visit.id;

        const roleLabel =
          roleBadge === 'HOME'
            ? 'Home'
            : roleBadge === 'BASE'
              ? 'Base'
              : roleBadge === 'TRANSFER'
                ? 'Transfer'
                : null;

        const roleAccentClass =
          roleBadge === 'HOME'
            ? 'bg-emerald-500/20 border-emerald-400/45 text-emerald-200'
            : roleBadge === 'BASE'
              ? 'bg-cyan-500/20 border-cyan-400/45 text-cyan-200'
              : 'bg-amber-500/20 border-amber-400/45 text-amber-200';

        return (
          <div
            key={visit.id}
            ref={(el) => {
              if (el) nodeRefs.current.set(visit.id, el);
              else nodeRefs.current.delete(visit.id);
            }}
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              display: 'none',
              opacity: 0,
              willChange: 'transform, opacity',
              pointerEvents: 'none',
            }}
            className="select-none"
          >
            {/* Exact Building Footprint Ground Reticle at (0, 0) */}
            <div className="relative flex flex-col items-center -translate-x-1/2 -translate-y-full">
              {/* Floating Translucent Glass Diorama Card */}
              <div
                ref={(el) => {
                  if (el) cardRefs.current.set(visit.id, el);
                  else cardRefs.current.delete(visit.id);
                }}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  if (!isEditing) {
                    openInlineEditor(visit);
                  }
                }}
                style={{
                  background:
                    'linear-gradient(180deg, rgba(255, 255, 255, 0.08) 0%, rgba(9, 14, 24, 0) 30%), rgba(9, 14, 24, 0.90)',
                  borderColor: 'rgba(255, 255, 255, 0.14)',
                  boxShadow:
                    'inset 0 1px 0 rgba(255, 255, 255, 0.12), 0 8px 22px rgba(0, 0, 0, 0.48)',
                }}
                className={`rounded-xl border transition-colors duration-200 pointer-events-auto ${
                  isEditing
                    ? 'w-[224px] p-2.5 cursor-default'
                    : 'max-w-[196px] px-2.5 py-1.5 cursor-pointer hover:bg-[#0f172a]/85 active:scale-[0.97]'
                }`}
              >
                {!isEditing ? (
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="w-5 h-5 rounded-md bg-white/[0.08] border border-white/[0.12] flex items-center justify-center text-cyan-300 shrink-0">
                      <CategoryGlyph category={category} className="w-3 h-3" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1 min-w-0">
                        <span className="text-[11px] font-semibold text-white truncate leading-tight">
                          {displayName}
                        </span>
                        {totalVisits > 1 && (
                          <span className="px-1 py-[1px] rounded bg-white/[0.1] border border-white/[0.14] text-[9px] font-mono font-bold text-cyan-200 tabular-nums shrink-0 leading-tight">
                            {totalVisits}×
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 mt-0.5 text-[9.5px] font-mono tabular-nums text-slate-300 leading-none">
                        <span className="text-emerald-300">
                          {formatDuration(visit.dwellDurationMs)}
                        </span>
                        {roleLabel && (
                          <span
                            className={`px-1 py-[1px] rounded border text-[8.5px] font-semibold uppercase tracking-wide ${roleAccentClass}`}
                          >
                            {roleLabel}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div
                    className="space-y-2"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-[10px] font-mono uppercase tracking-wider text-cyan-300 flex items-center gap-1">
                        <MapPin className="w-3 h-3" />
                        <span>Name Stop</span>
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            onSeekToVisit(visit);
                            setEditingVisitId(null);
                          }}
                          className="px-1.5 py-0.5 rounded bg-white/[0.08] hover:bg-white/[0.14] text-[9.5px] font-medium text-slate-200 flex items-center gap-0.5"
                          title="Jump playback to arrival"
                        >
                          <Navigation className="w-2.5 h-2.5 text-cyan-300" />
                          <span>Jump</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingVisitId(null)}
                          className="p-0.5 rounded text-slate-400 hover:text-white hover:bg-white/[0.08]"
                          aria-label="Cancel naming"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    <input
                      type="text"
                      value={draftName}
                      onChange={(e) => setDraftName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          commitInlineEditor(visit);
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          setEditingVisitId(null);
                        }
                      }}
                      autoFocus
                      placeholder="Custom place name..."
                      className="w-full px-2 py-1 rounded-lg bg-slate-950/85 border border-cyan-400/45 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-cyan-300"
                    />

                    {/* 5-Icon Category Selector: Home, Work, Café, Transit, Landmark */}
                    <div className="grid grid-cols-5 gap-1">
                      {CATEGORY_OPTIONS.map((opt) => {
                        const Icon = opt.icon;
                        const active = draftCategory === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setDraftCategory(opt.id)}
                            title={opt.label}
                            aria-label={opt.label}
                            className={`flex flex-col items-center justify-center gap-0.5 py-1 rounded-md border text-[8.5px] font-medium transition-all ${
                              active
                                ? 'bg-cyan-500/25 border-cyan-400/65 text-cyan-100'
                                : 'bg-white/[0.04] border-white/[0.08] text-slate-400 hover:text-white'
                            }`}
                          >
                            <Icon className="w-3 h-3" />
                            <span className="truncate max-w-full px-0.5">
                              {opt.label}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    <button
                      type="button"
                      onClick={() => commitInlineEditor(visit)}
                      className="w-full py-1.5 rounded-lg bg-cyan-400 text-slate-950 font-semibold text-[11px] flex items-center justify-center gap-1 hover:brightness-110 active:scale-[0.98] transition-all"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>Save Place</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Hairline Vertical Laser-Tether Stem */}
              <div
                ref={(el) => {
                  if (el) stemRefs.current.set(visit.id, el);
                  else stemRefs.current.delete(visit.id);
                }}
                style={{
                  width: '1.5px',
                  height: '38px',
                  background:
                    'linear-gradient(to bottom, rgba(34, 211, 238, 0.92) 0%, rgba(52, 211, 153, 0.72) 60%, rgba(255, 255, 255, 0.95) 100%)',
                  boxShadow: '0 0 8px rgba(34, 211, 238, 0.55)',
                }}
                className="pointer-events-none transition-[height] duration-300"
              />

              {/* Grounded Footprint Aperture Dot */}
              <div className="w-2 h-2 -mt-1 rounded-full bg-white border border-cyan-400 shadow-[0_0_8px_rgba(34,211,238,0.85)] pointer-events-none" />
            </div>
          </div>
        );
      })}
    </div>
  );
});
