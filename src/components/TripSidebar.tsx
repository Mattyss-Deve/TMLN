import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  Compass,
  Database,
  Film,
  Flame,
  Frame,
  Image as ImageIcon,
  Layers,
  Loader2,
  MapPin,
  Pencil,
  Play,
  Plus,
  Search,
  Sparkles,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AccentThemeId,
  PhotoBurstStack,
  PhotoPin,
  SeasonOverride,
  TimelineSummaryIndex,
  TimelineViewMode,
  TripPreviewData,
  TripSummary,
  UnitSystem,
  UserDaysMetadata,
} from '../types/timeline';
import {
  formatDistance,
  formatDuration,
  formatShortTime,
} from '../utils/format';
import { MODE_COLORS, MODE_LABELS } from '../utils/geo';
import { resolveVisitDisplayName } from '../utils/geocoder';
import { triggerCrownTick } from '../utils/haptics';
import {
  groupPhotoPinsIntoStacks,
  resolveDayCoverPin,
} from '../utils/photoStore';
import { computeSeasonState } from '../utils/seasons';
import { ACCENT_THEMES, APP_VERSION } from '../utils/settings';
import { playScrubberTick, unlockAudioContext } from '../utils/soundEngine';
import {
  getDayMetaKey,
  isDayDeleted,
  isDayFavorite,
  resolveDayTitle,
} from '../utils/userDataStore';
import {
  ModeIcon,
  SUBTYPE_COLORS,
  SUBTYPE_LABELS,
  SubtypeIcon,
} from './ModeIcon';
import { SeasonBadge } from './SeasonBadge';

const SLOT_HEIGHT = 56;
const WHEEL_WINDOW_RADIUS = 55;

type DiscoveryFilter = 'ALL' | 'FAVORITES' | 'ON_THIS_DAY' | 'LONGEST';

interface TripSidebarProps {
  isOpen: boolean;
  onToggleOpen: () => void;
  index: TimelineSummaryIndex | null;
  viewMode: TimelineViewMode;
  onViewModeChange: (mode: TimelineViewMode) => void;
  selectedTripId: string | null;
  onSelectTrip: (tripId: string, viewMode: TimelineViewMode) => void;
  onGetTripPreview: (
    tripId: string,
    viewMode: TimelineViewMode
  ) => Promise<TripPreviewData | null>;
  isLoadingTrip: boolean;
  onFileSelected: (file: File) => void;
  onLoadSample: () => void;
  isParsing: boolean;
  parseProgress: number;
  parseStage: string;
  onCancelParse: () => void;
  units: UnitSystem;
  accentTheme: AccentThemeId;
  seasonOverride: SeasonOverride;
  isPro?: boolean;
  showHeatmap: boolean;
  onOpenStatsModal: () => void;
  onOpenYearInMotion?: () => void;
  onOpenPrintStudio?: () => void;
  userDaysMeta: UserDaysMetadata;
  onToggleFavorite: (item: TripSummary) => void;
  onRenameDay: (item: TripSummary, nextTitle: string) => void;
  onDeleteDay: (item: TripSummary) => void;
  geocodeCache: Record<string, string>;
  cachedFileName: string | null;
  isRestoringCache: boolean;
  photoPins: PhotoPin[];
  dayCoverPhotoIds: Record<string, string>;
  pendingPhotoCount: number;
  onOpenPhotoImport: () => void;
  onSelectPhotoStack: (stack: PhotoBurstStack) => void;
}

function SidebarPhotoThumb({
  blob,
  alt,
  className = '',
}: {
  blob: Blob;
  alt: string;
  className?: string;
}) {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    const objUrl = URL.createObjectURL(blob);
    setUrl(objUrl);
    return () => {
      URL.revokeObjectURL(objUrl);
    };
  }, [blob]);

  if (!url) {
    return <div className={`bg-slate-900/90 ${className}`} />;
  }

  return <img src={url} alt={alt} className={className} loading="lazy" />;
}

function getTodayMonthDay(): string {
  const now = new Date();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return `${mm}-${dd}`;
}

function parseDateParts(dateKey: string): {
  monthShort: string;
  dayNum: string;
  weekdayShort: string;
  yearShort: string;
} {
  const parts = dateKey.split('-');
  if (parts.length !== 3) {
    return { monthShort: dateKey, dayNum: '', weekdayShort: '', yearShort: '' };
  }
  const y = Number(parts[0]);
  const m = Number(parts[1]);
  const d = Number(parts[2]);
  const local = new Date(y, m - 1, d);
  return {
    monthShort: local.toLocaleDateString(undefined, { month: 'short' }),
    dayNum: String(d),
    weekdayShort: local.toLocaleDateString(undefined, { weekday: 'short' }),
    yearShort: String(y).slice(-2),
  };
}

function formatCompactYearMonth(ym: string): string {
  const parts = ym.split('-');
  if (parts.length !== 2) return ym;
  const local = new Date(Number(parts[0]), Number(parts[1]) - 1, 1);
  const mon = local.toLocaleDateString(undefined, { month: 'short' });
  return `${mon} '${parts[0].slice(-2)}`;
}

function formatFullReadableDate(dateKey: string, fallback: string): string {
  const parts = dateKey.split('-');
  if (parts.length !== 3) return fallback;
  const y = Number(parts[0]);
  const m = Number(parts[1]);
  const d = Number(parts[2]);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
    return fallback;
  }
  const local = new Date(y, m - 1, d);
  return local.toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function computeWheelRowMetrics(absDist: number): { opacity: number; scale: number } {
  if (absDist <= 0.08) {
    return { opacity: 1, scale: 1.04 };
  }
  if (absDist <= 1) {
    const t = (absDist - 0.08) / 0.92;
    return {
      opacity: 1 - t * (1 - 0.78),
      scale: 1.04 - t * (1.04 - 0.95),
    };
  }
  if (absDist <= 2) {
    const t = absDist - 1;
    return {
      opacity: 0.78 - t * (0.78 - 0.55),
      scale: 0.95 - t * (0.95 - 0.88),
    };
  }
  const t = Math.min(1, absDist - 2);
  return {
    opacity: 0.55 - t * (0.55 - 0.36),
    scale: 0.88 - t * (0.88 - 0.82),
  };
}

/**
 * Crisp SVG Area Mini-Map Preview rendered inside the Live Day Inspector Card:
 * Projects downsampled route polylines with cos(lat) aspect correction, start/end
 * markers, visit pins, fine coordinate grid, and bounding neighborhood context.
 */
function DayAreaMiniMap({
  preview,
  loading,
  accentColor,
  nicknames,
  geocodeCache,
}: {
  preview: TripPreviewData | null;
  loading: boolean;
  accentColor: string;
  nicknames: Record<string, string>;
  geocodeCache: Record<string, string>;
}) {
  const W = 280;
  const H = 136;
  const PAD = 18;

  const projected = useMemo(() => {
    if (!preview) return null;
    const [[west, south], [east, north]] = preview.bounds;
    const midLat = (south + north) / 2;
    const cosLat = Math.max(0.2, Math.cos((midLat * Math.PI) / 180));
    const spanX = Math.max(0.002, (east - west) * cosLat);
    const spanY = Math.max(0.002, north - south);

    const drawW = W - PAD * 2;
    const drawH = H - PAD * 2;
    const scale = Math.min(drawW / spanX, drawH / spanY);
    const offsetX = PAD + (drawW - spanX * scale) / 2;
    const offsetY = PAD + (drawH - spanY * scale) / 2;

    const project = (lng: number, lat: number): [number, number] => [
      Number((offsetX + (lng - west) * cosLat * scale).toFixed(1)),
      Number((offsetY + (north - lat) * scale).toFixed(1)),
    ];

    const paths = preview.polylines
      .map((pl) => {
        if (pl.coords.length < 2) return null;
        const d = pl.coords
          .map((c, idx) => {
            const [x, y] = project(c[0], c[1]);
            return `${idx === 0 ? 'M' : 'L'}${x} ${y}`;
          })
          .join(' ');
        return { mode: pl.mode, d, color: MODE_COLORS[pl.mode] };
      })
      .filter((p): p is { mode: TripPreviewData['polylines'][number]['mode']; d: string; color: string } => p !== null);

    const startPt = preview.startCoord
      ? project(preview.startCoord[0], preview.startCoord[1])
      : null;
    const endPt = preview.endCoord
      ? project(preview.endCoord[0], preview.endCoord[1])
      : null;

    const visits = preview.visits.map((v) => {
      const [x, y] = project(v.lng, v.lat);
      return {
        ...v,
        x,
        y,
        label: resolveVisitDisplayName(v, nicknames, geocodeCache),
      };
    });

    const contextLabel =
      visits.length >= 2
        ? `${visits[0].label} → ${visits[visits.length - 1].label}`
        : visits.length === 1
          ? visits[0].label
          : 'Route corridor';

    return { paths, startPt, endPt, visits, contextLabel };
  }, [preview, nicknames, geocodeCache]);

  return (
    <div className="relative rounded-2xl overflow-hidden border border-white/[0.08] bg-[#060911]">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full h-[132px] sm:h-[144px] block"
        role="img"
        aria-label="Route area mini-map preview"
      >
        <defs>
          <radialGradient id="minimap-vig" cx="50%" cy="50%" r="72%">
            <stop offset="0%" stopColor="#0f172a" stopOpacity="0.45" />
            <stop offset="100%" stopColor="#050810" stopOpacity="0.95" />
          </radialGradient>
          <filter id="minimap-glow" x="-25%" y="-25%" width="150%" height="150%">
            <feGaussianBlur stdDeviation="2.4" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        <rect width={W} height={H} fill="url(#minimap-vig)" />

        {/* Subtle cartographic graticule */}
        {[34, 68, 102].map((y) => (
          <line
            key={`h-${y}`}
            x1="0"
            y1={y}
            x2={W}
            y2={y}
            stroke="rgba(148,163,184,0.08)"
            strokeWidth="0.75"
          />
        ))}
        {[56, 112, 168, 224].map((x) => (
          <line
            key={`v-${x}`}
            x1={x}
            y1="0"
            x2={x}
            y2={H}
            stroke="rgba(148,163,184,0.08)"
            strokeWidth="0.75"
          />
        ))}

        {/* Route polylines */}
        {projected &&
          projected.paths.map((p, idx) => (
            <g key={`${p.mode}-${idx}`}>
              <path
                d={p.d}
                fill="none"
                stroke={p.color}
                strokeWidth="5"
                strokeOpacity="0.24"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path
                d={p.d}
                fill="none"
                stroke={p.color}
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                filter="url(#minimap-glow)"
              />
            </g>
          ))}

        {/* Visit pins */}
        {projected &&
          projected.visits.map((v) => (
            <g key={v.id}>
              <circle
                cx={v.x}
                cy={v.y}
                r="4.2"
                fill="rgba(52, 211, 153, 0.22)"
              />
              <circle
                cx={v.x}
                cy={v.y}
                r="2.1"
                fill="#e2e8f0"
                stroke="#060911"
                strokeWidth="0.9"
              />
            </g>
          ))}

        {/* Start & End markers */}
        {projected?.startPt && (
          <g>
            <circle
              cx={projected.startPt[0]}
              cy={projected.startPt[1]}
              r="5.5"
              fill="rgba(16, 185, 129, 0.28)"
            />
            <circle
              cx={projected.startPt[0]}
              cy={projected.startPt[1]}
              r="3"
              fill="#34d399"
              stroke="#ffffff"
              strokeWidth="1.1"
            />
          </g>
        )}
        {projected?.endPt && (
          <g>
            <circle
              cx={projected.endPt[0]}
              cy={projected.endPt[1]}
              r="5.5"
              fill={`${accentColor}38`}
            />
            <circle
              cx={projected.endPt[0]}
              cy={projected.endPt[1]}
              r="3"
              fill={accentColor}
              stroke="#ffffff"
              strokeWidth="1.1"
            />
          </g>
        )}

        {/* Tiny compass N mark */}
        <text
          x={W - 11}
          y={14}
          textAnchor="middle"
          fontSize="7.5"
          fontFamily="monospace"
          fill="rgba(148,163,184,0.6)"
        >
          N
        </text>
      </svg>

      {/* Clean Full-Width Route Label Caption (no raw coordinates) */}
      <div className="absolute inset-x-0 bottom-0 px-3 pt-5 pb-2 bg-gradient-to-t from-[#050810]/95 via-[#050810]/70 to-transparent">
        <div className="w-full truncate text-[11.5px] text-slate-100 font-medium">
          {loading && !projected
            ? 'Loading route preview...'
            : projected?.contextLabel || 'Route corridor'}
        </div>
      </div>

      {loading && !projected && (
        <div className="absolute inset-0 flex items-center justify-center bg-[#060911]/55">
          <Loader2
            className="w-4 h-4 animate-spin"
            style={{ color: accentColor }}
          />
        </div>
      )}
    </div>
  );
}

export function TripSidebar({
  isOpen,
  onToggleOpen,
  index,
  viewMode,
  onViewModeChange,
  selectedTripId,
  onSelectTrip,
  onGetTripPreview,
  isLoadingTrip,
  onFileSelected,
  onLoadSample,
  isParsing,
  parseProgress,
  parseStage,
  onCancelParse,
  units,
  accentTheme,
  seasonOverride,
  isPro = true,
  showHeatmap,
  onOpenStatsModal,
  onOpenYearInMotion,
  onOpenPrintStudio,
  userDaysMeta,
  onToggleFavorite,
  onRenameDay,
  onDeleteDay,
  geocodeCache,
  cachedFileName,
  isRestoringCache,
  photoPins,
  dayCoverPhotoIds,
  pendingPhotoCount,
  onOpenPhotoImport,
  onSelectPhotoStack,
}: TripSidebarProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const wheelRef = useRef<HTMLDivElement>(null);
  const previewCacheRef = useRef<Map<string, TripPreviewData>>(new Map());
  const previewReqSeqRef = useRef(0);
  const lastWheelIndexRef = useRef<number>(-1);
  const scrollRafRef = useRef<number | null>(null);
  const programmaticScrollRef = useRef(false);

  const [isDragging, setIsDragging] = useState(false);
  const [discoveryFilter, setDiscoveryFilter] = useState<DiscoveryFilter>('ALL');
  const [monthFilter, setMonthFilter] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  const [inspectedIdx, setInspectedIdx] = useState(0);
  const [scrollFloat, setScrollFloat] = useState(0);
  const [wheelViewportHeight, setWheelViewportHeight] = useState(320);
  const [activePreview, setActivePreview] = useState<TripPreviewData | null>(null);
  const [isLoadingPreview, setIsLoadingPreview] = useState(false);

  // Inline rename & 2-tap delete confirm state
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [pendingDeleteKey, setPendingDeleteKey] = useState<string | null>(null);
  const deleteTimerRef = useRef<number | null>(null);

  const accent = ACCENT_THEMES[accentTheme];
  const todayMonthDay = useMemo(() => getTodayMonthDay(), []);

  const photoCountByDay = useMemo(() => {
    const map = new Map<string, number>();
    for (const pin of photoPins) {
      if (pin.status === 'discarded') continue;
      map.set(pin.dayId, (map.get(pin.dayId) ?? 0) + 1);
    }
    return map;
  }, [photoPins]);

  // Clear preview cache when a new timeline index is loaded
  useEffect(() => {
    previewCacheRef.current.clear();
    setActivePreview(null);
  }, [index]);

  // Active non-deleted list with custom user titles resolved
  const activeList: TripSummary[] = useMemo(() => {
    if (!index) return [];
    const raw = viewMode === 'DAY' ? index.days : index.journeys;
    return raw
      .filter((item) => !isDayDeleted(userDaysMeta, item))
      .map((item) => {
        const resolvedTitle = resolveDayTitle(userDaysMeta, item);
        return resolvedTitle === item.title
          ? item
          : { ...item, title: resolvedTitle };
      });
  }, [index, viewMode, userDaysMeta]);

  const discoveryCounts = useMemo(() => {
    let favorites = 0;
    let onThisDay = 0;
    for (const item of activeList) {
      if (isDayFavorite(userDaysMeta, item)) favorites++;
      if (item.dateKey.slice(5) === todayMonthDay) onThisDay++;
    }
    return { favorites, onThisDay };
  }, [activeList, userDaysMeta, todayMonthDay]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const matched = activeList.filter((item) => {
      if (discoveryFilter === 'FAVORITES' && !isDayFavorite(userDaysMeta, item)) {
        return false;
      }
      if (
        discoveryFilter === 'ON_THIS_DAY' &&
        item.dateKey.slice(5) !== todayMonthDay
      ) {
        return false;
      }
      if (monthFilter && item.yearMonth !== monthFilter) return false;
      if (!q) return true;
      if (item.title.toLowerCase().includes(q)) return true;
      if (item.dateKey.includes(q)) return true;
      if (item.dateLabel.toLowerCase().includes(q)) return true;
      if (item.modes.some((m) => MODE_LABELS[m].toLowerCase().includes(q))) {
        return true;
      }
      if (item.visitNames.some((n) => n.toLowerCase().includes(q))) {
        return true;
      }
      return false;
    });

    if (discoveryFilter === 'LONGEST') {
      return [...matched].sort((a, b) => b.distanceM - a.distanceM);
    }
    return matched;
  }, [
    activeList,
    discoveryFilter,
    userDaysMeta,
    todayMonthDay,
    monthFilter,
    searchQuery,
  ]);

  const scrollToWheelIndex = useCallback(
    (targetIdx: number, behavior: ScrollBehavior = 'smooth', fireHaptic = false) => {
      const clamped = Math.max(0, Math.min(filteredItems.length - 1, targetIdx));
      setInspectedIdx(clamped);
      setScrollFloat(clamped);
      if (fireHaptic && clamped !== lastWheelIndexRef.current) {
        unlockAudioContext();
        triggerCrownTick();
        playScrubberTick();
      }
      lastWheelIndexRef.current = clamped;

      const el = wheelRef.current;
      if (el) {
        programmaticScrollRef.current = true;
        el.scrollTo({ top: clamped * SLOT_HEIGHT, behavior });
        window.setTimeout(() => {
          programmaticScrollRef.current = false;
        }, behavior === 'smooth' ? 280 : 40);
      }
    },
    [filteredItems.length]
  );

  // Measure wheel viewport height precisely via ResizeObserver so center spacer
  // aligns item idx dead-on inside the fixed center reticle at scrollTop = idx * SLOT_HEIGHT
  useEffect(() => {
    if (!isOpen) return;
    const el = wheelRef.current;
    if (!el) return;

    const measure = () => {
      const h = el.clientHeight;
      if (h > 0) {
        setWheelViewportHeight((prev) => (Math.abs(prev - h) > 1 ? h : prev));
      }
    };
    measure();

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [isOpen, filteredItems.length]);

  // Sync wheel position when drawer opens, resizes, or filter/list changes
  useEffect(() => {
    if (!isOpen || filteredItems.length === 0) return;
    const matchIdx = selectedTripId
      ? filteredItems.findIndex((it) => it.id === selectedTripId)
      : -1;
    const nextIdx =
      matchIdx >= 0
        ? matchIdx
        : Math.min(inspectedIdx, Math.max(0, filteredItems.length - 1));
    scrollToWheelIndex(nextIdx, 'auto', false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    isOpen,
    wheelViewportHeight,
    viewMode,
    discoveryFilter,
    monthFilter,
    filteredItems.length,
  ]);

  const clampedIdx =
    filteredItems.length > 0
      ? Math.max(0, Math.min(filteredItems.length - 1, inspectedIdx))
      : 0;
  const inspectedItem = filteredItems[clampedIdx] ?? null;
  const inspectedMetaKey = inspectedItem ? getDayMetaKey(inspectedItem) : null;

  // Reset inline edit & delete confirmation when inspected day changes
  useEffect(() => {
    setIsEditingTitle(false);
    setPendingDeleteKey(null);
    if (deleteTimerRef.current !== null) {
      window.clearTimeout(deleteTimerRef.current);
      deleteTimerRef.current = null;
    }
  }, [inspectedItem?.id]);

  // Fetch lightweight preview coordinates + mode subtype breakdown for Live Day Inspector
  useEffect(() => {
    if (!isOpen || !inspectedItem) {
      setActivePreview(null);
      setIsLoadingPreview(false);
      return;
    }

    const cacheKey = `${inspectedItem.viewMode}:${inspectedItem.id}`;
    const cached = previewCacheRef.current.get(cacheKey);
    if (cached) {
      setActivePreview(cached);
      setIsLoadingPreview(false);
      return;
    }

    const reqSeq = ++previewReqSeqRef.current;
    setIsLoadingPreview(true);

    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const preview = await onGetTripPreview(
            inspectedItem.id,
            inspectedItem.viewMode
          );
          if (reqSeq !== previewReqSeqRef.current) return;
          if (preview) {
            previewCacheRef.current.set(cacheKey, preview);
          }
          setActivePreview(preview);
        } catch {
          if (reqSeq === previewReqSeqRef.current) {
            setActivePreview(null);
          }
        } finally {
          if (reqSeq === previewReqSeqRef.current) {
            setIsLoadingPreview(false);
          }
        }
      })();
    }, 35);

    return () => {
      window.clearTimeout(timer);
    };
  }, [isOpen, inspectedItem, onGetTripPreview]);

  const handleWheelScroll = useCallback(() => {
    const el = wheelRef.current;
    if (!el || filteredItems.length === 0) return;

    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const curTop = el.scrollTop;
      const floatIdx = curTop / SLOT_HEIGHT;
      const nearest = Math.max(
        0,
        Math.min(filteredItems.length - 1, Math.round(floatIdx))
      );

      setScrollFloat(floatIdx);
      if (nearest !== lastWheelIndexRef.current) {
        if (!programmaticScrollRef.current && lastWheelIndexRef.current !== -1) {
          unlockAudioContext();
          triggerCrownTick();
          playScrubberTick();
        }
        lastWheelIndexRef.current = nearest;
        setInspectedIdx(nearest);
      }
    });
  }, [filteredItems.length]);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
      }
      if (deleteTimerRef.current !== null) {
        window.clearTimeout(deleteTimerRef.current);
      }
    };
  }, []);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      onFileSelected(file);
      e.target.value = '';
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      onFileSelected(file);
    }
  };

  const commitTitleRename = () => {
    if (!inspectedItem) return;
    onRenameDay(inspectedItem, titleDraft);
    setIsEditingTitle(false);
  };

  const handleDeleteTap = () => {
    if (!inspectedItem || !inspectedMetaKey) return;
    if (pendingDeleteKey === inspectedMetaKey) {
      if (deleteTimerRef.current !== null) {
        window.clearTimeout(deleteTimerRef.current);
        deleteTimerRef.current = null;
      }
      setPendingDeleteKey(null);
      onDeleteDay(inspectedItem);
    } else {
      setPendingDeleteKey(inspectedMetaKey);
      if (deleteTimerRef.current !== null) {
        window.clearTimeout(deleteTimerRef.current);
      }
      deleteTimerRef.current = window.setTimeout(() => {
        setPendingDeleteKey(null);
        deleteTimerRef.current = null;
      }, 3500);
    }
  };

  if (!isOpen) {
    return null;
  }

  const filterChips: { id: DiscoveryFilter; label: string; count?: number }[] = [
    { id: 'ALL', label: 'All' },
    {
      id: 'FAVORITES',
      label: 'Favorites ★',
      count: discoveryCounts.favorites > 0 ? discoveryCounts.favorites : undefined,
    },
    {
      id: 'ON_THIS_DAY',
      label: 'On This Day',
      count: discoveryCounts.onThisDay > 0 ? discoveryCounts.onThisDay : undefined,
    },
    { id: 'LONGEST', label: 'Longest' },
  ];

  // Windowed wheel range for smooth 60fps inertial scroll on 2,000+ day histories
  const totalCount = filteredItems.length;
  const winStart =
    totalCount > 220 ? Math.max(0, clampedIdx - WHEEL_WINDOW_RADIUS) : 0;
  const winEnd =
    totalCount > 220
      ? Math.min(totalCount, clampedIdx + WHEEL_WINDOW_RADIUS + 1)
      : totalCount;
  const centerPadPx = Math.max(
    0,
    Math.round(wheelViewportHeight / 2 - SLOT_HEIGHT / 2)
  );
  const topSpacerPx = centerPadPx + winStart * SLOT_HEIGHT;
  const bottomSpacerPx =
    centerPadPx + Math.max(0, (totalCount - winEnd) * SLOT_HEIGHT);
  const wheelSlice = filteredItems.slice(winStart, winEnd);

  const inspectedIsFavorite = inspectedItem
    ? isDayFavorite(userDaysMeta, inspectedItem)
    : false;
  const inspectedIsPlaying = inspectedItem?.id === selectedTripId;
  const isConfirmingDelete =
    inspectedMetaKey !== null && pendingDeleteKey === inspectedMetaKey;
  const inspectedLat =
    activePreview?.tripId === inspectedItem?.id
      ? activePreview.startCoord?.[1] ??
        (activePreview.bounds[0][1] + activePreview.bounds[1][1]) / 2
      : 50;
  const inspectedSeason = inspectedItem
    ? computeSeasonState(inspectedItem.startTimeMs, inspectedLat, seasonOverride)
    : null;
  const inspectedDayPins = inspectedItem
    ? photoPins.filter(
        (p) => p.dayId === inspectedItem.dateKey && p.status !== 'discarded'
      )
    : [];
  const inspectedConfirmedPins = inspectedDayPins.filter(
    (p) => p.status === 'confirmed'
  );
  const inspectedPhotoStacks = groupPhotoPinsIntoStacks(
    inspectedConfirmedPins.length > 0
      ? inspectedConfirmedPins
      : inspectedDayPins
  );
  const inspectedCoverPin = inspectedItem
    ? resolveDayCoverPin(inspectedItem.dateKey, photoPins, dayCoverPhotoIds)
    : null;

  return (
    <aside
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDragging(false);
      }}
      onDrop={handleDrop}
      className={`fixed safe-top-drawer left-2.5 sm:left-3 bottom-3 z-30 w-[min(95vw,584px)] flex flex-col rounded-2xl instrument-surface-strong overflow-hidden transition-colors ${
        isDragging ? 'ring-1 ring-cyan-400/60' : ''
      }`}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".json,application/json"
        onChange={handleFileChange}
        className="hidden"
      />

      {/* Row 1: Zero-Overlap Segmented Pill (Days | Trips) + 32px Circular Icon Actions */}
      <div className="px-3 py-2.5 border-b border-white/[0.06] flex items-center justify-between gap-2">
        <div className="flex items-center shrink-0">
          {index ? (
            <div className="inline-flex items-center p-0.5 rounded-xl bg-white/[0.04] border border-white/[0.08] shrink-0">
              <button
                type="button"
                onClick={() => onViewModeChange('DAY')}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold tabular-nums whitespace-nowrap transition-all border shrink-0"
                style={{
                  backgroundColor: viewMode === 'DAY' ? accent.softBg : 'transparent',
                  borderColor: viewMode === 'DAY' ? accent.border : 'transparent',
                  color: viewMode === 'DAY' ? accent.text : '#94a3b8',
                }}
              >
                <span>Days</span>
                <span className="font-mono text-[11px] opacity-85 tabular-nums">
                  {index.days.filter((d) => !isDayDeleted(userDaysMeta, d)).length}
                </span>
              </button>
              <button
                type="button"
                onClick={() => onViewModeChange('JOURNEY')}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold tabular-nums whitespace-nowrap transition-all border shrink-0"
                style={{
                  backgroundColor:
                    viewMode === 'JOURNEY' ? accent.softBg : 'transparent',
                  borderColor:
                    viewMode === 'JOURNEY' ? accent.border : 'transparent',
                  color: viewMode === 'JOURNEY' ? accent.text : '#94a3b8',
                }}
              >
                <span>Trips</span>
                <span className="font-mono text-[11px] opacity-85 tabular-nums">
                  {index.journeys.filter((j) => !isDayDeleted(userDaysMeta, j)).length}
                </span>
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2 shrink-0">
              <div
                className="w-7 h-7 rounded-lg border flex items-center justify-center shrink-0"
                style={{
                  backgroundColor: accent.softBg,
                  borderColor: accent.border,
                }}
              >
                <Compass className="w-4 h-4" style={{ color: accent.primary }} />
              </div>
              <h1 className="text-sm font-semibold tracking-tight text-white">
                ChronoMap
              </h1>
            </div>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {index && (
            <>
              <button
                type="button"
                onClick={() => setSearchOpen((v) => !v)}
                className="w-8 h-8 rounded-full flex items-center justify-center border border-white/[0.08] bg-white/[0.04] text-slate-300 hover:text-white hover:bg-white/[0.1] active:scale-[0.95] transition-all shrink-0"
                style={
                  searchOpen
                    ? {
                        color: accent.text,
                        backgroundColor: accent.softBg,
                        borderColor: accent.border,
                      }
                    : undefined
                }
                title="Search dates or places"
                aria-label="Search dates or places"
              >
                <Search className="w-4 h-4" />
              </button>
              {onOpenYearInMotion && (
                <button
                  type="button"
                  onClick={onOpenYearInMotion}
                  className="w-8 h-8 rounded-full flex items-center justify-center border border-white/[0.08] bg-white/[0.04] text-slate-300 hover:text-white hover:bg-white/[0.1] active:scale-[0.95] transition-all shrink-0"
                  title="Year-in-Motion 60s Montage"
                  aria-label="Year-in-Motion 60s Montage"
                >
                  <Film className="w-4 h-4" style={{ color: accent.primary }} />
                </button>
              )}
              {onOpenPrintStudio && (
                <button
                  type="button"
                  onClick={onOpenPrintStudio}
                  className="w-8 h-8 rounded-full flex items-center justify-center border border-white/[0.08] bg-white/[0.04] text-slate-300 hover:text-white hover:bg-white/[0.1] active:scale-[0.95] transition-all shrink-0"
                  title="4K Cartographic Print Studio"
                  aria-label="4K Cartographic Print Studio"
                >
                  <Frame className="w-4 h-4 text-amber-300" />
                </button>
              )}
              <button
                type="button"
                onClick={onOpenStatsModal}
                className="relative w-8 h-8 rounded-full flex items-center justify-center border border-white/[0.08] bg-white/[0.04] text-slate-300 hover:text-white hover:bg-white/[0.1] active:scale-[0.95] transition-all shrink-0"
                title={
                  isPro
                    ? 'All-Time Stats & Heatmap'
                    : 'All-Time Stats & Heatmap (Pro)'
                }
                aria-label="All-Time Stats & Heatmap"
              >
                {showHeatmap && isPro ? (
                  <Flame className="w-4 h-4 text-rose-400" />
                ) : (
                  <BarChart3 className="w-4 h-4" />
                )}
                {!isPro && (
                  <span className="absolute top-0.5 right-0.5 w-1.5 h-1.5 rounded-full bg-amber-400" />
                )}
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="w-8 h-8 rounded-full flex items-center justify-center border border-white/[0.08] bg-white/[0.04] text-slate-300 hover:text-white hover:bg-white/[0.1] active:scale-[0.95] transition-all shrink-0"
                title="Import Google Timeline JSON"
                aria-label="Import Google Timeline JSON"
              >
                <Plus className="w-4 h-4" />
              </button>
            </>
          )}
          <button
            type="button"
            onClick={onToggleOpen}
            className="w-8 h-8 rounded-full flex items-center justify-center border border-white/[0.08] bg-white/[0.04] text-slate-300 hover:text-white hover:bg-white/[0.1] active:scale-[0.95] transition-all shrink-0"
            aria-label="Close day selector"
            title="Close day selector"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Quick-Launch Studio Actions Strip (Year-in-Motion 60s + 4K Print Studio) */}
      {index && (onOpenYearInMotion || onOpenPrintStudio) && (
        <div className="px-3 py-2 border-b border-white/[0.06] bg-white/[0.015] flex items-center gap-1.5">
          {onOpenYearInMotion && (
            <button
              type="button"
              onClick={onOpenYearInMotion}
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold active:scale-[0.98] transition-all"
              style={{
                backgroundColor: accent.softBg,
                borderColor: accent.border,
                color: accent.text,
              }}
            >
              <Film className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">Year-in-Motion 60s</span>
            </button>
          )}
          {onOpenPrintStudio && (
            <button
              type="button"
              onClick={onOpenPrintStudio}
              className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] text-[11px] font-semibold text-slate-200 active:scale-[0.98] transition-all shrink-0"
            >
              <Frame className="w-3.5 h-3.5 text-amber-300 shrink-0" />
              <span>Print Studio</span>
            </button>
          )}
        </div>
      )}

      {/* Dedicated Full-Width Slide-Open Search Bar Row directly beneath Header */}
      {index && searchOpen && (
        <div className="px-3 py-2 border-b border-white/[0.06] bg-white/[0.02]">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              autoFocus
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search places, dates, or modes..."
              className="w-full pl-9 pr-8 py-1.5 rounded-xl bg-white/[0.05] border border-white/[0.1] text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-white/25"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                aria-label="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Parsing Progress Strip (if active) */}
      {(isParsing || isRestoringCache) && (
        <div className="px-3.5 py-2 border-b border-white/[0.06] bg-white/[0.02] space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span
              className="font-medium truncate pr-2 flex items-center gap-1.5"
              style={{ color: accent.text }}
            >
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              <span className="truncate">
                {isRestoringCache
                  ? 'Restoring cached timeline...'
                  : parseStage || 'Parsing file...'}
              </span>
            </span>
            {!isRestoringCache && (
              <div className="flex items-center gap-2 shrink-0">
                <span className="font-mono text-[11px] text-slate-300 tabular-nums">
                  {Math.round(parseProgress)}%
                </span>
                <button
                  type="button"
                  onClick={onCancelParse}
                  className="text-slate-400 hover:text-rose-300"
                  title="Cancel parsing"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
          <div className="h-1 w-full rounded-full bg-white/10 overflow-hidden">
            <div
              className="h-full transition-all duration-150"
              style={{
                width: `${Math.max(8, isRestoringCache ? 45 : parseProgress)}%`,
                backgroundColor: accent.primary,
              }}
            />
          </div>
        </div>
      )}

      {/* Row 2: Single Horizontal Pill Strip (All, Favorites, On This Day, Longest, Month ▾, Photos) */}
      {index && (
        <div className="px-3 py-2 border-b border-white/[0.06]">
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            {filterChips.map((chip) => {
              const active = discoveryFilter === chip.id;
              return (
                <button
                  key={chip.id}
                  type="button"
                  onClick={() => setDiscoveryFilter(chip.id)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11.5px] font-medium whitespace-nowrap border active:scale-[0.98] transition-all shrink-0"
                  style={{
                    backgroundColor: active
                      ? accent.softBg
                      : 'rgba(255,255,255,0.03)',
                    borderColor: active
                      ? accent.border
                      : 'rgba(255,255,255,0.07)',
                    color: active ? accent.text : '#94a3b8',
                  }}
                >
                  <span>{chip.label}</span>
                  {chip.count !== undefined && (
                    <span className="font-mono text-[10px] tabular-nums opacity-80">
                      {chip.count}
                    </span>
                  )}
                </button>
              );
            })}

            {index.yearMonths.length > 1 && (
              <label className="relative inline-flex items-center shrink-0">
                <select
                  aria-label="Filter by month"
                  value={monthFilter}
                  onChange={(e) => setMonthFilter(e.target.value)}
                  className="appearance-none pl-2.5 pr-6 py-1 rounded-full text-[11.5px] font-medium whitespace-nowrap border cursor-pointer focus:outline-none transition-all"
                  style={{
                    backgroundColor: monthFilter
                      ? accent.softBg
                      : 'rgba(255,255,255,0.03)',
                    borderColor: monthFilter
                      ? accent.border
                      : 'rgba(255,255,255,0.07)',
                    color: monthFilter ? accent.text : '#94a3b8',
                  }}
                >
                  <option value="" className="bg-[#0b101b] text-slate-200">
                    Month
                  </option>
                  {index.yearMonths.map((ym) => (
                    <option
                      key={ym}
                      value={ym}
                      className="bg-[#0b101b] text-slate-100"
                    >
                      {formatCompactYearMonth(ym)}
                    </option>
                  ))}
                </select>
                <ChevronDown
                  className="w-3 h-3 pointer-events-none absolute right-2"
                  style={{ color: monthFilter ? accent.text : '#94a3b8' }}
                />
              </label>
            )}

            <button
              type="button"
              onClick={onOpenPhotoImport}
              className="relative inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11.5px] font-medium whitespace-nowrap border border-white/[0.07] bg-white/[0.03] text-slate-300 hover:text-white active:scale-[0.98] transition-all shrink-0"
              title="Photo memories & co-import"
            >
              <ImageIcon className="w-3 h-3" style={{ color: accent.primary }} />
              <span>Photos</span>
              {pendingPhotoCount > 0 && (
                <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
              )}
            </button>
          </div>
        </div>
      )}

      {/* Main Split-Screen Body */}
      {!index ? (
        <div className="flex-1 flex flex-col items-center justify-center text-center px-6 py-8 gap-3">
          <div className="w-11 h-11 rounded-xl instrument-inset flex items-center justify-center">
            <MapPin className="w-5 h-5 text-slate-400" />
          </div>
          <div className="space-y-1">
            <p className="text-xs font-semibold text-slate-100">
              No timeline loaded
            </p>
            <p className="text-[11px] text-slate-400 max-w-xs leading-relaxed">
              Import a Google Timeline{' '}
              <code style={{ color: accent.primary }}>.json</code> file or preview
              the Prague Golden Hour demo journey.
            </p>
          </div>
          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="px-3 py-2 rounded-lg instrument-inset hover:bg-white/[0.08] text-xs font-medium text-slate-100 active:scale-[0.98]"
            >
              + Import JSON
            </button>
            <button
              type="button"
              onClick={onLoadSample}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium active:scale-[0.98]"
              style={{
                backgroundColor: accent.buttonBg,
                color: accent.buttonText,
              }}
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Prague Preview</span>
            </button>
          </div>
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center text-center px-6 py-8">
          <p className="text-xs font-medium text-slate-300">
            {discoveryFilter === 'FAVORITES'
              ? 'No favorite days yet'
              : discoveryFilter === 'ON_THIS_DAY'
                ? `No entries recorded on ${todayMonthDay}`
                : `No ${viewMode === 'DAY' ? 'days' : 'journeys'} match current filters`}
          </p>
          <button
            type="button"
            onClick={() => {
              setDiscoveryFilter('ALL');
              setMonthFilter('');
              setSearchQuery('');
            }}
            className="mt-2.5 px-3 py-1.5 rounded-lg instrument-inset hover:bg-white/[0.08] text-[11px] font-medium active:scale-[0.98]"
            style={{ color: accent.text }}
          >
            Reset filters
          </button>
        </div>
      ) : (
        <div className="flex-1 flex min-h-0 overflow-hidden">
          {/* LEFT PANE (~38%): iPhone-Style 3D Cylindrical Drum Wheel */}
          <div className="w-[38%] min-w-[116px] shrink-0 border-r border-white/[0.08] relative flex flex-col bg-[#060910]/65">
            {/* Crisp Single-Day Step Up Button */}
            <button
              type="button"
              disabled={clampedIdx <= 0}
              onClick={() => scrollToWheelIndex(clampedIdx - 1, 'smooth', true)}
              className="h-7 shrink-0 flex items-center justify-center border-b border-white/[0.06] text-slate-400 hover:text-white hover:bg-white/[0.06] active:scale-[0.97] disabled:opacity-25 transition-all z-20"
              aria-label="Previous day on wheel"
              title="Step up 1 day"
            >
              <ChevronUp className="w-4 h-4" />
            </button>

            {/* 3D Scroll-Snap Drum Viewport */}
            <div className="relative flex-1 min-h-0 overflow-hidden">
              {/* Subtle Top & Bottom Cylindrical Depth Fade Gradients */}
              <div
                className="pointer-events-none absolute inset-x-0 top-0 h-10 z-10"
                style={{
                  background:
                    'linear-gradient(to bottom, rgba(7,10,17,0.68) 0%, rgba(7,10,17,0.22) 55%, rgba(7,10,17,0) 100%)',
                }}
              />
              <div
                className="pointer-events-none absolute inset-x-0 bottom-0 h-10 z-10"
                style={{
                  background:
                    'linear-gradient(to top, rgba(7,10,17,0.68) 0%, rgba(7,10,17,0.22) 55%, rgba(7,10,17,0) 100%)',
                }}
              />

              {/* Fixed Center Selection Reticle */}
              <div
                className="pointer-events-none absolute inset-x-1.5 top-1/2 -translate-y-1/2 h-[56px] rounded-xl z-10 border transition-colors"
                style={{
                  backgroundColor: accent.softBg,
                  borderColor: accent.border,
                  boxShadow: `inset 0 1px 0 rgba(255,255,255,0.12), 0 0 18px ${accent.glow}`,
                }}
              >
                <div
                  className="absolute left-0 top-2.5 bottom-2.5 w-[2.5px] rounded-r-full"
                  style={{ backgroundColor: accent.primary }}
                />
              </div>

              {/* Inertial Scroll-Snap Drum Track (exact ResizeObserver-centered spacers) */}
              <div
                ref={wheelRef}
                onScroll={handleWheelScroll}
                className="h-full overflow-y-auto no-scrollbar wheel-drum-scroll px-1.5"
                style={{
                  perspective: '520px',
                }}
              >
                {topSpacerPx > 0 && <div style={{ height: `${topSpacerPx}px` }} />}

                {wheelSlice.map((item, localIdx) => {
                  const idx = winStart + localIdx;
                  const dist = idx - scrollFloat;
                  const absDist = Math.abs(dist);
                  const rotateX = Math.max(-48, Math.min(48, -dist * 15));
                  const isCenter = idx === clampedIdx;
                  const metrics = computeWheelRowMetrics(absDist);
                  const opacity = isCenter && absDist < 0.35 ? 1 : metrics.opacity;
                  const scale = isCenter && absDist < 0.35 ? 1.04 : metrics.scale;
                  const isFav = isDayFavorite(userDaysMeta, item);
                  const dayPhotoCount = photoCountByDay.get(item.dateKey) ?? 0;
                  const parts = parseDateParts(item.dateKey);

                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => scrollToWheelIndex(idx, 'smooth', true)}
                      className="wheel-drum-slot w-full flex flex-col justify-center px-2.5 text-left focus:outline-none"
                      style={{
                        height: `${SLOT_HEIGHT}px`,
                        transform: `rotateX(${rotateX.toFixed(1)}deg) scale(${scale.toFixed(3)})`,
                        opacity: Number(opacity.toFixed(2)),
                      }}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span
                          className={`text-xs font-semibold tabular-nums truncate ${
                            isCenter ? 'text-white' : 'text-slate-300'
                          }`}
                        >
                          {parts.monthShort} {parts.dayNum}
                        </span>
                        <div className="flex items-center gap-1 shrink-0">
                          {dayPhotoCount > 0 && (
                            <span
                              className="inline-flex items-center gap-0.5 text-[9px] font-mono text-cyan-300/90 tabular-nums"
                              title={`${dayPhotoCount} linked photo${
                                dayPhotoCount === 1 ? '' : 's'
                              }`}
                            >
                              <Camera className="w-2.5 h-2.5" />
                              <span>{dayPhotoCount}</span>
                            </span>
                          )}
                          {isFav && (
                            <Star className="w-2.5 h-2.5 text-amber-400 fill-amber-400" />
                          )}
                          <span
                            className={`text-[10px] font-mono tabular-nums ${
                              isCenter ? 'text-slate-300' : 'text-slate-500'
                            }`}
                          >
                            &apos;{parts.yearShort}
                          </span>
                        </div>
                      </div>
                      <div className="flex items-center justify-between gap-1 mt-0.5 text-[10.5px]">
                        <span
                          className={`truncate ${
                            isCenter ? 'text-slate-200' : 'text-slate-400'
                          }`}
                        >
                          {viewMode === 'JOURNEY'
                            ? formatShortTime(item.startTimeMs)
                            : parts.weekdayShort}
                        </span>
                        <span
                          className="font-mono font-medium tabular-nums shrink-0"
                          style={{ color: isCenter ? accent.text : '#94a3b8' }}
                        >
                          {formatDistance(item.distanceM, units)}
                        </span>
                      </div>
                    </button>
                  );
                })}

                {bottomSpacerPx > 0 && (
                  <div style={{ height: `${bottomSpacerPx}px` }} />
                )}
              </div>
            </div>

            {/* Crisp Single-Day Step Down Button */}
            <button
              type="button"
              disabled={clampedIdx >= filteredItems.length - 1}
              onClick={() => scrollToWheelIndex(clampedIdx + 1, 'smooth', true)}
              className="h-7 shrink-0 flex items-center justify-center border-t border-white/[0.06] text-slate-400 hover:text-white hover:bg-white/[0.06] active:scale-[0.97] disabled:opacity-25 transition-all z-20"
              aria-label="Next day on wheel"
              title="Step down 1 day"
            >
              <ChevronDown className="w-4 h-4" />
            </button>
          </div>

          {/* RIGHT PANE (~62%): Flagship Open-Hierarchy Day Inspector */}
          <div className="w-[62%] flex-1 flex flex-col min-w-0 overflow-y-auto obsidian-scroll p-3.5 gap-3.5">
            {inspectedItem && (
              <>
                {/* 1. Hero Area Mini-Map Preview */}
                <DayAreaMiniMap
                  preview={
                    activePreview?.tripId === inspectedItem.id
                      ? activePreview
                      : null
                  }
                  loading={isLoadingPreview}
                  accentColor={accent.primary}
                  nicknames={userDaysMeta.placeNicknames}
                  geocodeCache={geocodeCache}
                />

                {/* 2. Clean Date, Season Badge, Actions & Editable Day Title */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 flex-wrap min-w-0">
                      <span
                        className="text-xs font-medium tracking-tight whitespace-nowrap"
                        style={{ color: accent.text }}
                      >
                        {formatFullReadableDate(
                          inspectedItem.dateKey,
                          inspectedItem.dateLabel
                        )}
                        {viewMode === 'JOURNEY'
                          ? ` · ${formatShortTime(inspectedItem.startTimeMs)}`
                          : ''}
                      </span>
                      {isPro && inspectedSeason && (
                        <SeasonBadge season={inspectedSeason.season} />
                      )}
                    </div>

                    <div className="flex items-center gap-0.5 shrink-0">
                      {/* Clean Icon-Only Favorite Star Toggle */}
                      <button
                        type="button"
                        onClick={() => onToggleFavorite(inspectedItem)}
                        className={`p-1.5 rounded-lg transition-all active:scale-[0.95] ${
                          inspectedIsFavorite
                            ? 'bg-amber-400/15 text-amber-400'
                            : 'text-slate-400 hover:text-amber-300 hover:bg-white/[0.06]'
                        }`}
                        title={
                          inspectedIsFavorite
                            ? 'Remove from Favorites'
                            : 'Add to Favorites'
                        }
                        aria-label={
                          inspectedIsFavorite
                            ? 'Remove from Favorites'
                            : 'Add to Favorites'
                        }
                      >
                        <Star
                          className={`w-4 h-4 ${
                            inspectedIsFavorite ? 'fill-current' : ''
                          }`}
                        />
                      </button>

                      {/* Clean Icon-Only 2-Tap Delete Button */}
                      <button
                        type="button"
                        onClick={handleDeleteTap}
                        className={`flex items-center gap-1 p-1.5 rounded-lg text-[10.5px] font-medium transition-all active:scale-[0.95] ${
                          isConfirmingDelete
                            ? 'px-2 bg-rose-500/20 text-rose-200 border border-rose-400/40'
                            : 'text-slate-400 hover:text-rose-300 hover:bg-white/[0.06]'
                        }`}
                        title={
                          isConfirmingDelete
                            ? 'Tap again to hide this day (restorable in Settings)'
                            : 'Delete / hide day'
                        }
                        aria-label="Delete day"
                      >
                        <Trash2 className="w-4 h-4 shrink-0" />
                        {isConfirmingDelete && <span>Confirm?</span>}
                      </button>
                    </div>
                  </div>

                  {/* Inline Editable Day Title (17px Bold) */}
                  {isEditingTitle ? (
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        autoFocus
                        value={titleDraft}
                        onChange={(e) => setTitleDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            commitTitleRename();
                          } else if (e.key === 'Escape') {
                            setIsEditingTitle(false);
                          }
                        }}
                        placeholder="Custom day title..."
                        className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg bg-white/[0.06] border border-white/25 text-sm font-semibold text-white focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={commitTitleRename}
                        className="p-1.5 rounded-lg text-emerald-300 bg-emerald-500/15 border border-emerald-400/35 active:scale-[0.96]"
                        aria-label="Save day title"
                      >
                        <Check className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setIsEditingTitle(false)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.06]"
                        aria-label="Cancel rename"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setTitleDraft(inspectedItem.title);
                        setIsEditingTitle(true);
                      }}
                      className="w-full group flex items-start justify-between gap-2 text-left rounded-lg hover:bg-white/[0.03] px-1.5 py-0.5 -mx-1.5 transition-colors"
                      title="Tap to rename day"
                    >
                      <span className="text-[17px] font-bold tracking-tight text-white leading-snug line-clamp-2">
                        {inspectedItem.title}
                      </span>
                      <Pencil className="w-3.5 h-3.5 text-slate-500 group-hover:text-slate-200 shrink-0 mt-1" />
                    </button>
                  )}
                </div>

                {/* 3. Open Unified Tabular KPI Strip (No Narrow Boxes, Subtle Vertical Hairlines) */}
                <div className="flex items-center justify-between px-3 py-2.5 rounded-xl bg-white/[0.03] border border-white/[0.06]">
                  <span className="text-xs font-mono font-semibold text-white tabular-nums whitespace-nowrap">
                    {formatDistance(inspectedItem.distanceM, units)}
                  </span>
                  <span className="w-px h-3.5 bg-white/[0.08] shrink-0" />
                  <span className="text-xs font-mono font-semibold text-slate-200 tabular-nums whitespace-nowrap">
                    {formatDuration(
                      activePreview?.tripId === inspectedItem.id
                        ? activePreview.activeDurationMs
                        : inspectedItem.durationMs
                    )}
                  </span>
                  <span className="w-px h-3.5 bg-white/[0.08] shrink-0" />
                  <span className="text-xs font-mono font-semibold text-slate-200 tabular-nums whitespace-nowrap">
                    {inspectedItem.visitCount}{' '}
                    <span className="font-sans font-normal text-slate-400">
                      {inspectedItem.visitCount === 1 ? 'stop' : 'stops'}
                    </span>
                  </span>
                </div>

                {/* 4. Compact Inline Transport Pills */}
                <div className="flex flex-wrap gap-1.5">
                  {activePreview?.tripId === inspectedItem.id &&
                  activePreview.modeBreakdown.length > 0
                    ? activePreview.modeBreakdown.map((item) => {
                        const color = SUBTYPE_COLORS[item.subtype];
                        return (
                          <span
                            key={item.subtype}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/[0.035] border border-white/[0.07] text-[11px] font-medium whitespace-nowrap"
                            title={`${SUBTYPE_LABELS[item.subtype]}: ${formatDistance(
                              item.distanceM,
                              units
                            )} · ${formatDuration(item.durationMs)}`}
                          >
                            <span style={{ color }}>
                              <SubtypeIcon
                                subtype={item.subtype}
                                className="w-3 h-3"
                              />
                            </span>
                            <span className="text-slate-200">
                              {SUBTYPE_LABELS[item.subtype]}
                            </span>
                            <span className="font-mono text-[10.5px] text-slate-400 tabular-nums">
                              {formatDistance(item.distanceM, units)}
                            </span>
                          </span>
                        );
                      })
                    : inspectedItem.modes
                        .filter(
                          (m) => m !== 'STILL' || inspectedItem.modes.length === 1
                        )
                        .map((mode) => (
                          <span
                            key={mode}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/[0.035] border border-white/[0.07] text-[11px] font-medium whitespace-nowrap"
                            style={{ color: MODE_COLORS[mode] }}
                          >
                            <ModeIcon mode={mode} className="w-3 h-3" />
                            <span className="text-slate-200">
                              {MODE_LABELS[mode]}
                            </span>
                          </span>
                        ))}
                </div>

                {/* 5. Synced Photo Memories Strip (Only shown when day has linked photos) */}
                {inspectedCoverPin && (
                  <div className="pt-2 border-t border-white/[0.06] space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-slate-300">
                        {inspectedDayPins.length}{' '}
                        {inspectedDayPins.length === 1
                          ? 'Photo Memory'
                          : 'Photo Memories'}
                      </span>
                      <button
                        type="button"
                        onClick={onOpenPhotoImport}
                        className="text-[11px] font-medium hover:underline shrink-0"
                        style={{ color: accent.text }}
                      >
                        Manage
                      </button>
                    </div>
                    <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                      {inspectedPhotoStacks.slice(0, 6).map((stack) => (
                        <button
                          key={stack.stackId}
                          type="button"
                          onClick={() => onSelectPhotoStack(stack)}
                          className="relative w-11 h-11 rounded-lg overflow-hidden border border-white/12 shrink-0 hover:border-white/35 active:scale-[0.96] transition-all"
                          title={stack.cover.title}
                        >
                          <SidebarPhotoThumb
                            blob={stack.cover.thumbnailBlob}
                            alt={stack.cover.title}
                            className="w-full h-full object-cover"
                          />
                          {stack.photos.length > 1 && (
                            <span className="absolute bottom-0.5 right-0.5 inline-flex items-center gap-0.5 px-1 rounded bg-black/80 text-[8px] font-mono text-white">
                              <Layers className="w-2 h-2" />
                              {stack.photos.length}
                            </span>
                          )}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* 6. Minimal Key Stops Vertical Route Timeline (Start -> Key Stop -> End) */}
                {activePreview?.tripId === inspectedItem.id &&
                  activePreview.visits.length > 0 && (() => {
                    const allVisits = activePreview.visits;
                    const keyStops =
                      allVisits.length <= 3
                        ? allVisits
                        : [
                            allVisits[0],
                            allVisits[Math.floor(allVisits.length / 2)],
                            allVisits[allVisits.length - 1],
                          ];
                    return (
                      <div className="pt-2.5 border-t border-white/[0.06] space-y-0">
                        {keyStops.map((v, stopIdx) => {
                          const isFirst = stopIdx === 0;
                          const isLast = stopIdx === keyStops.length - 1;
                          const dotColor = isFirst
                            ? '#34d399'
                            : isLast
                              ? accent.primary
                              : '#94a3b8';
                          return (
                            <div
                              key={v.id}
                              className="flex items-stretch gap-2.5 min-w-0"
                            >
                              <div className="flex flex-col items-center w-3 shrink-0">
                                <span
                                  className="w-2 h-2 rounded-full mt-1.5 shrink-0"
                                  style={{ backgroundColor: dotColor }}
                                />
                                {!isLast && (
                                  <span className="w-px flex-1 min-h-[14px] bg-white/[0.12] my-0.5" />
                                )}
                              </div>
                              <div
                                className={`flex items-baseline justify-between gap-2 min-w-0 flex-1 ${
                                  isLast ? 'pb-0.5' : 'pb-2'
                                }`}
                              >
                                <span className="text-xs text-slate-200 truncate">
                                  {resolveVisitDisplayName(
                                    v,
                                    userDaysMeta.placeNicknames,
                                    geocodeCache
                                  )}
                                </span>
                                <span className="text-[10px] font-mono text-slate-500 uppercase tracking-wider shrink-0">
                                  {keyStops.length === 1
                                    ? 'Stop'
                                    : isFirst
                                      ? 'Start'
                                      : isLast
                                        ? 'End'
                                        : 'Stop'}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })()}

                {/* 7. Primary Launch CTA ("Play Day" / "Play Journey") */}
                <div className="mt-auto pt-1">
                  <button
                    type="button"
                    disabled={isLoadingTrip}
                    onClick={() =>
                      onSelectTrip(inspectedItem.id, inspectedItem.viewMode)
                    }
                    className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold active:scale-[0.98] hover:brightness-110 transition-all disabled:opacity-60"
                    style={{
                      backgroundColor: accent.buttonBg,
                      color: accent.buttonText,
                      boxShadow: `0 6px 20px ${accent.glow}`,
                    }}
                  >
                    {isLoadingTrip ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Play className="w-3.5 h-3.5 fill-current" />
                    )}
                    <span>
                      {inspectedIsPlaying
                        ? viewMode === 'DAY'
                          ? 'Replay Day'
                          : 'Replay Journey'
                        : viewMode === 'DAY'
                          ? 'Play Day'
                          : 'Play Journey'}
                    </span>
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Subtle Instrument Footer with Version & Cache State */}
      <div className="px-3.5 py-2 border-t border-white/[0.08] flex items-center justify-between gap-2 text-[10px] text-slate-500">
        <span className="flex items-center gap-1.5 truncate">
          {isLoadingTrip ? (
            <Loader2
              className="w-3 h-3 animate-spin shrink-0"
              style={{ color: accent.primary }}
            />
          ) : (
            <Database className="w-3 h-3 shrink-0 text-slate-500" />
          )}
          <span className="truncate">
            {cachedFileName
              ? `${cachedFileName} · Cached`
              : 'Private on-device storage'}
          </span>
        </span>
        <span className="font-mono tabular-nums text-slate-400 shrink-0">
          ChronoMap {APP_VERSION}
        </span>
      </div>
    </aside>
  );
}
