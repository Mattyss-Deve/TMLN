import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Check,
  ChevronDown,
  ChevronLeft,
  Loader2,
  Pencil,
  Play,
  Search,
  Star,
  Trash2,
  Upload,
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
import {
  groupPhotoPinsIntoStacks,
  resolveDayCoverPin,
} from '../utils/photoStore';
import {
  getDayMetaKey,
  isDayDeleted,
  isDayFavorite,
  resolveDayTitle,
} from '../utils/userDataStore';
import { ICON_STROKE_WIDTH } from '../theme/designTokens';
import {
  ModeIcon,
  SUBTYPE_COLORS,
  SUBTYPE_LABELS,
} from './ModeIcon';
import { SectionHeading, SegmentedControl } from './ui/SurfacePrimitives';

export const DAY_ROW_HEIGHT = 76;
export const VIRTUAL_OVERSCAN = 6;

export interface VirtualWindowRange {
  startIndex: number;
  endIndex: number;
  totalHeight: number;
  offsetY: number;
}

/**
 * Pure O(1) virtual window calculator for the 120Hz full-width Day Feed.
 * Renders only visible rows plus `overscan` items above and below.
 */
export function computeVirtualWindow(
  totalCount: number,
  scrollTop: number,
  viewportHeight: number,
  rowHeight = DAY_ROW_HEIGHT,
  overscan = VIRTUAL_OVERSCAN
): VirtualWindowRange {
  if (totalCount <= 0 || rowHeight <= 0) {
    return { startIndex: 0, endIndex: -1, totalHeight: 0, offsetY: 0 };
  }
  const safeTop = Math.max(0, Number.isFinite(scrollTop) ? scrollTop : 0);
  const safeViewport = Math.max(
    rowHeight,
    Number.isFinite(viewportHeight) ? viewportHeight : rowHeight * 8
  );
  const visibleStart = Math.floor(safeTop / rowHeight);
  const visibleCount = Math.ceil(safeViewport / rowHeight);
  const startIndex = Math.max(0, visibleStart - overscan);
  const endIndex = Math.min(totalCount - 1, visibleStart + visibleCount + overscan);
  return {
    startIndex,
    endIndex,
    totalHeight: totalCount * rowHeight,
    offsetY: startIndex * rowHeight,
  };
}

type DiscoveryFilter = 'ALL' | 'FAVORITES' | 'LONGEST' | 'ON_THIS_DAY';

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
    return <div className={`bg-[#181B20] ${className}`} />;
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
  dayPadded: string;
  monthUpper: string;
  weekdayUpper: string;
  fullDateLabel: string;
} {
  const parts = dateKey.split('-');
  if (parts.length !== 3) {
    return {
      dayPadded: '--',
      monthUpper: dateKey,
      weekdayUpper: '',
      fullDateLabel: dateKey,
    };
  }
  const y = Number(parts[0]);
  const m = Number(parts[1]);
  const d = Number(parts[2]);
  const local = new Date(y, m - 1, d);
  return {
    dayPadded: String(d).padStart(2, '0'),
    monthUpper: local
      .toLocaleDateString(undefined, { month: 'short' })
      .toUpperCase(),
    weekdayUpper: local
      .toLocaleDateString(undefined, { weekday: 'short' })
      .toUpperCase(),
    fullDateLabel: local.toLocaleDateString(undefined, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    }),
  };
}

function formatMonthLabel(ym: string): string {
  const parts = ym.split('-');
  if (parts.length !== 2) return ym;
  const local = new Date(Number(parts[0]), Number(parts[1]) - 1, 1);
  return local.toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
}

/**
 * Subtle deterministic inline SVG route sparkline for each row in the virtualized
 * Day Feed (zero worker latency, zero allocation churn, clean minimalist geometry).
 */
function RouteSparkline({
  seedKey,
  segmentCount,
  isActive,
}: {
  seedKey: string;
  segmentCount: number;
  isActive: boolean;
}) {
  const spark = useMemo(() => {
    let h = 2166136261;
    for (let i = 0; i < seedKey.length; i++) {
      h ^= seedKey.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const pts: Array<[number, number]> = [];
    const steps = Math.max(4, Math.min(7, segmentCount + 2));
    for (let i = 0; i < steps; i++) {
      h ^= h << 13;
      h ^= h >>> 17;
      h ^= h << 5;
      const t = i / (steps - 1);
      const x = 4 + t * 36;
      const jitter = ((h >>> 0) % 1000) / 1000;
      const y = 5 + jitter * 16;
      pts.push([Number(x.toFixed(1)), Number(y.toFixed(1))]);
    }
    let d = `M ${pts[0][0]} ${pts[0][1]}`;
    for (let i = 1; i < pts.length; i++) {
      const [px, py] = pts[i - 1];
      const [cx, cy] = pts[i];
      const mx = Number(((px + cx) / 2).toFixed(1));
      const my = Number(((py + cy) / 2).toFixed(1));
      d += ` Q ${px} ${py}, ${mx} ${my}`;
    }
    const last = pts[pts.length - 1];
    d += ` L ${last[0]} ${last[1]}`;
    return { d, start: pts[0], end: last };
  }, [seedKey, segmentCount]);

  return (
    <svg
      width="44"
      height="26"
      viewBox="0 0 44 26"
      className="shrink-0 hidden xs:block sm:block"
      aria-hidden="true"
    >
      <path
        d={spark.d}
        fill="none"
        stroke={isActive ? '#38BDF8' : 'rgba(156, 163, 175, 0.45)'}
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle
        cx={spark.start[0]}
        cy={spark.start[1]}
        r="2"
        fill={isActive ? '#34D399' : 'rgba(52, 211, 153, 0.65)'}
      />
      <circle
        cx={spark.end[0]}
        cy={spark.end[1]}
        r="2"
        fill={isActive ? '#38BDF8' : 'rgba(244, 245, 247, 0.65)'}
      />
    </svg>
  );
}

/**
 * Full-width editorial route preview map for View 2 (Day Detail Sheet).
 * Zero raw lat/lng coordinates, zero neon glows.
 */
function DayDetailPreviewMap({
  preview,
  loading,
  nicknames,
  geocodeCache,
}: {
  preview: TripPreviewData | null;
  loading: boolean;
  nicknames: Record<string, string>;
  geocodeCache: Record<string, string>;
}) {
  const W = 380;
  const H = 186;
  const PAD = 22;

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
      .filter(
        (
          p
        ): p is {
          mode: TripPreviewData['polylines'][number]['mode'];
          d: string;
          color: string;
        } => p !== null
      );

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

    const caption =
      visits.length >= 2
        ? `${visits[0].label} → ${visits[visits.length - 1].label}`
        : visits.length === 1
          ? visits[0].label
          : 'Route overview';

    return { paths, startPt, endPt, visits, caption };
  }, [preview, nicknames, geocodeCache]);

  return (
    <div className="relative rounded-[14px] overflow-hidden border border-white/[0.08] bg-[#0B0D11]">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full h-[180px] sm:h-[200px] block"
        role="img"
        aria-label="Route preview map"
      >
        <rect width={W} height={H} fill="#0B0D11" />

        {/* Subtle editorial cartographic hairlines */}
        {[46, 93, 140].map((y) => (
          <line
            key={`h-${y}`}
            x1="0"
            y1={y}
            x2={W}
            y2={y}
            stroke="rgba(255,255,255,0.04)"
            strokeWidth="1"
          />
        ))}
        {[76, 152, 228, 304].map((x) => (
          <line
            key={`v-${x}`}
            x1={x}
            y1="0"
            x2={x}
            y2={H}
            stroke="rgba(255,255,255,0.04)"
            strokeWidth="1"
          />
        ))}

        {/* Clean Crisp Route Polylines (zero glow filter) */}
        {projected &&
          projected.paths.map((p, idx) => (
            <path
              key={`${p.mode}-${idx}`}
              d={p.d}
              fill="none"
              stroke={p.color}
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ))}

        {/* Stop Dots */}
        {projected &&
          projected.visits.map((v) => (
            <circle
              key={v.id}
              cx={v.x}
              cy={v.y}
              r="2.8"
              fill="#F4F5F7"
              stroke="#0B0D11"
              strokeWidth="1.2"
            />
          ))}

        {/* Origin & Destination Markers */}
        {projected?.startPt && (
          <circle
            cx={projected.startPt[0]}
            cy={projected.startPt[1]}
            r="4"
            fill="#34D399"
            stroke="#0B0D11"
            strokeWidth="1.5"
          />
        )}
        {projected?.endPt && (
          <circle
            cx={projected.endPt[0]}
            cy={projected.endPt[1]}
            r="4"
            fill="#38BDF8"
            stroke="#0B0D11"
            strokeWidth="1.5"
          />
        )}
      </svg>

      {/* Clean Origin -> Destination Caption */}
      <div className="absolute inset-x-0 bottom-0 px-3.5 pt-6 pb-2.5 bg-gradient-to-t from-[#0B0D11] via-[#0B0D11]/80 to-transparent">
        <div className="text-[12px] font-medium text-[#F4F5F7] truncate">
          {loading && !projected
            ? 'Loading route preview...'
            : projected?.caption || 'Route overview'}
        </div>
      </div>

      {loading && !projected && (
        <div className="absolute inset-0 flex items-center justify-center bg-[#0B0D11]/55">
          <Loader2 className="w-4 h-4 animate-spin text-[#38BDF8]" strokeWidth={1.5} />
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
  userDaysMeta,
  onToggleFavorite,
  onRenameDay,
  onDeleteDay,
  geocodeCache,
  cachedFileName,
  isRestoringCache,
  photoPins,
  dayCoverPhotoIds,
  onSelectPhotoStack,
}: TripSidebarProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const feedScrollRef = useRef<HTMLDivElement>(null);
  const previewCacheRef = useRef<Map<string, TripPreviewData>>(new Map());
  const previewReqSeqRef = useRef(0);
  const deleteTimerRef = useRef<number | null>(null);

  const [discoveryFilter, setDiscoveryFilter] = useState<DiscoveryFilter>('ALL');
  const [monthFilter, setMonthFilter] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  // Virtualized scroll state
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(520);
  const scrollRafRef = useRef<number | null>(null);

  // View 2: Full-width Day Detail Sheet state
  const [detailItemId, setDetailItemId] = useState<string | null>(null);
  const [activePreview, setActivePreview] = useState<TripPreviewData | null>(null);
  const [isLoadingPreview, setIsLoadingPreview] = useState(false);
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [pendingDeleteKey, setPendingDeleteKey] = useState<string | null>(null);

  const todayMonthDay = useMemo(() => getTodayMonthDay(), []);

  // Reset detail sheet when drawer closes or index changes
  useEffect(() => {
    if (!isOpen) {
      setDetailItemId(null);
      setIsEditingTitle(false);
      setPendingDeleteKey(null);
    }
  }, [isOpen]);

  useEffect(() => {
    previewCacheRef.current.clear();
    setActivePreview(null);
    setDetailItemId(null);
  }, [index]);

  // Escape key closes Detail first, then Sheet
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (detailItemId) {
          setDetailItemId(null);
        } else {
          onToggleOpen();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, detailItemId, onToggleOpen]);

  // Active non-deleted list with custom titles resolved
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

  const availableMonths = useMemo(() => {
    const set = new Set<string>();
    for (const item of activeList) {
      if (item.yearMonth) set.add(item.yearMonth);
    }
    return Array.from(set).sort((a, b) => (a < b ? 1 : -1));
  }, [activeList]);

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

  const detailItem = useMemo(
    () =>
      detailItemId
        ? filteredItems.find((it) => it.id === detailItemId) ??
          activeList.find((it) => it.id === detailItemId) ??
          null
        : null,
    [detailItemId, filteredItems, activeList]
  );

  // Measure virtualized scroll viewport
  useEffect(() => {
    if (!isOpen) return;
    const el = feedScrollRef.current;
    if (!el) return;
    const measure = () => {
      if (el.clientHeight > 0) {
        setViewportHeight(el.clientHeight);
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

  // Reset scroll when filters change
  useEffect(() => {
    const el = feedScrollRef.current;
    if (el) {
      el.scrollTop = 0;
    }
    setScrollTop(0);
  }, [viewMode, discoveryFilter, monthFilter, searchQuery]);

  const handleFeedScroll = useCallback(() => {
    const el = feedScrollRef.current;
    if (!el) return;
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      setScrollTop(el.scrollTop);
    });
  }, []);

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

  // Load route preview when View 2 (Day Detail) opens
  useEffect(() => {
    if (!isOpen || !detailItem) {
      setActivePreview(null);
      setIsLoadingPreview(false);
      return;
    }

    setIsEditingTitle(false);
    setPendingDeleteKey(null);

    const cacheKey = `${detailItem.viewMode}:${detailItem.id}`;
    const cached = previewCacheRef.current.get(cacheKey);
    if (cached) {
      setActivePreview(cached);
      setIsLoadingPreview(false);
      return;
    }

    const reqSeq = ++previewReqSeqRef.current;
    setIsLoadingPreview(true);

    void (async () => {
      try {
        const preview = await onGetTripPreview(detailItem.id, detailItem.viewMode);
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
  }, [isOpen, detailItem, onGetTripPreview]);

  const detailDayPhotoStacks = useMemo(() => {
    if (!detailItem) return [];
    const matching = photoPins.filter(
      (p) => p.dayId === detailItem.dateKey && p.status !== 'discarded'
    );
    return groupPhotoPinsIntoStacks(matching);
  }, [detailItem, photoPins]);

  const detailCoverPin = useMemo(() => {
    if (!detailItem) return null;
    return resolveDayCoverPin(detailItem.dateKey, photoPins, dayCoverPhotoIds);
  }, [detailItem, photoPins, dayCoverPhotoIds]);

  const virtualWindow = useMemo(
    () => computeVirtualWindow(filteredItems.length, scrollTop, viewportHeight),
    [filteredItems.length, scrollTop, viewportHeight]
  );

  const visibleRows = useMemo(() => {
    if (virtualWindow.endIndex < virtualWindow.startIndex) return [];
    return filteredItems.slice(
      virtualWindow.startIndex,
      virtualWindow.endIndex + 1
    );
  }, [filteredItems, virtualWindow.startIndex, virtualWindow.endIndex]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      onFileSelected(file);
      e.target.value = '';
    }
  };

  const commitTitleRename = () => {
    if (!detailItem) return;
    onRenameDay(detailItem, titleDraft);
    setIsEditingTitle(false);
  };

  const handleDeleteTap = (item: TripSummary) => {
    const key = getDayMetaKey(item);
    if (pendingDeleteKey === key) {
      setPendingDeleteKey(null);
      setDetailItemId(null);
      onDeleteDay(item);
      return;
    }
    setPendingDeleteKey(key);
    if (deleteTimerRef.current !== null) {
      window.clearTimeout(deleteTimerRef.current);
    }
    deleteTimerRef.current = window.setTimeout(() => {
      setPendingDeleteKey(null);
      deleteTimerRef.current = null;
    }, 3200);
  };

  if (!isOpen) return null;

  const isDetailOpen = Boolean(detailItem);
  const detailMetaKey = detailItem ? getDayMetaKey(detailItem) : null;
  const isDetailFav = detailItem ? isDayFavorite(userDaysMeta, detailItem) : false;
  const detailDateParts = detailItem ? parseDateParts(detailItem.dateKey) : null;

  // Proportional transport mode summary for View 2
  const subtypeTotals = activePreview?.modeBreakdown ?? [];
  const totalSubtypeDist = Math.max(
    1,
    subtypeTotals.reduce((acc, s) => acc + s.distanceM, 0)
  );

  return (
    <div
      className="fixed inset-0 z-40 flex items-end sm:items-stretch sm:justify-start bg-black/55 animate-scrim-in"
      onClick={onToggleOpen}
      role="dialog"
      aria-modal="true"
      aria-label="Journeys and Days Selector"
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".json,.zip,.chronomap,application/json,application/zip"
        onChange={handleFileChange}
        className="hidden"
      />

      {/* Full-Width Mobile Sheet / Desktop Side Sheet (20px radius on mobile) */}
      <aside
        onClick={(e) => e.stopPropagation()}
        className="relative w-full h-[90vh] sm:h-full sm:w-[440px] flex flex-col rounded-t-[20px] sm:rounded-none sm:rounded-r-[20px] obsidian-sheet overflow-hidden animate-sheet-up"
      >
        {/* Subtle Mobile Drag Handle */}
        <div className="sm:hidden pt-2.5 pb-1 flex justify-center shrink-0">
          <div className="w-9 h-1 rounded-full bg-white/15" />
        </div>

        {/* GPU-Composited 2-View Horizontal Slider (Feed <-> Day Detail) */}
        <div className="relative flex-1 min-h-0 overflow-hidden">
          <div
            className="flex w-[200%] h-full transition-transform duration-200 ease-out will-change-transform"
            style={{
              transform: isDetailOpen
                ? 'translate3d(-50%, 0, 0)'
                : 'translate3d(0%, 0, 0)',
            }}
          >
            {/* ===============================================================
                VIEW 1 — CLEAN FULL-WIDTH JOURNEY FEED (DEFAULT VIEW)
               =============================================================== */}
            <div className="w-1/2 h-full flex flex-col min-w-0">
              {/* Minimal Top Header: Segmented Days | Trips + Search & Close */}
              <div className="px-4 sm:px-5 pt-2.5 pb-3 flex items-center justify-between gap-3 shrink-0">
                <SegmentedControl<TimelineViewMode>
                  value={viewMode}
                  onChange={onViewModeChange}
                  ariaLabel="Timeline view mode"
                  options={[
                    { id: 'DAY', label: 'Days' },
                    { id: 'JOURNEY', label: 'Trips' },
                  ]}
                />

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setSearchOpen((v) => {
                        if (v) setSearchQuery('');
                        return !v;
                      });
                    }}
                    className={`w-11 h-11 rounded-[10px] flex items-center justify-center transition-colors active:scale-[0.97] ${
                      searchOpen
                        ? 'bg-[#20242C] text-[#38BDF8]'
                        : 'text-[#9CA3AF] hover:text-[#F4F5F7] hover:bg-[#171A20]'
                    }`}
                    aria-label="Toggle search"
                  >
                    <Search className="w-4 h-4" strokeWidth={ICON_STROKE_WIDTH} />
                  </button>
                  <button
                    type="button"
                    onClick={onToggleOpen}
                    className="w-11 h-11 -mr-1.5 rounded-[10px] flex items-center justify-center text-[#9CA3AF] hover:text-[#F4F5F7] hover:bg-[#171A20] transition-colors active:scale-[0.97]"
                    aria-label="Close selector"
                  >
                    <X className="w-4 h-4" strokeWidth={ICON_STROKE_WIDTH} />
                  </button>
                </div>
              </div>

              {/* Smoothly Revealed Full-Width Search Input */}
              {searchOpen && (
                <div className="px-4 sm:px-5 pb-3 shrink-0">
                  <div className="relative flex items-center">
                    <Search
                      className="w-4 h-4 text-[#6B7280] absolute left-3 pointer-events-none"
                      strokeWidth={1.5}
                    />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search places, dates, or modes..."
                      autoFocus
                      className="w-full pl-9 pr-8 py-2 rounded-[10px] bg-[#181B20] border border-white/[0.10] text-[13px] text-[#F4F5F7] placeholder:text-[#6B7280] focus:outline-none focus:border-[#38BDF8]"
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        className="absolute right-2.5 p-1 text-[#6B7280] hover:text-[#F4F5F7]"
                        aria-label="Clear search"
                      >
                        <X className="w-3.5 h-3.5" strokeWidth={1.5} />
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Single-Row Filter & Month Strip */}
              <div className="px-4 sm:px-5 pb-3 border-b border-white/[0.08] flex items-center gap-1.5 overflow-x-auto no-scrollbar shrink-0">
                {(
                  [
                    { id: 'ALL' as DiscoveryFilter, label: 'All' },
                    { id: 'FAVORITES' as DiscoveryFilter, label: 'Favorites' },
                    { id: 'LONGEST' as DiscoveryFilter, label: 'Longest' },
                    { id: 'ON_THIS_DAY' as DiscoveryFilter, label: 'On This Day' },
                  ] as const
                ).map((chip) => {
                  const active = discoveryFilter === chip.id;
                  return (
                    <button
                      key={chip.id}
                      type="button"
                      onClick={() => setDiscoveryFilter(chip.id)}
                      className={`min-h-[36px] px-3.5 py-1.5 rounded-[10px] text-[12px] font-medium whitespace-nowrap transition-colors shrink-0 border ${
                        active
                          ? 'bg-[#F4F5F7] text-[#0B0C0E] border-transparent'
                          : 'bg-[#171A20] text-[#9CA3AF] border-white/[0.08] hover:text-[#F4F5F7] hover:bg-[#20242C]'
                      }`}
                    >
                      {chip.label}
                    </button>
                  );
                })}

                {availableMonths.length > 0 && (
                  <div className="relative shrink-0 ml-auto">
                    <select
                      aria-label="Filter by month"
                      value={monthFilter}
                      onChange={(e) => setMonthFilter(e.target.value)}
                      className={`appearance-none pl-3 pr-7 py-1.5 rounded-[8px] text-[12px] font-medium border focus:outline-none cursor-pointer transition-colors ${
                        monthFilter
                          ? 'bg-[#21252C] border-[#38BDF8] text-[#F4F5F7]'
                          : 'bg-[#181B20] border-white/[0.08] text-[#9CA3AF] hover:text-[#F4F5F7]'
                      }`}
                    >
                      <option value="">Month</option>
                      {availableMonths.map((ym) => (
                        <option key={ym} value={ym}>
                          {formatMonthLabel(ym)}
                        </option>
                      ))}
                    </select>
                    <ChevronDown
                      className="w-3.5 h-3.5 text-[#9CA3AF] absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none"
                      strokeWidth={1.5}
                    />
                  </div>
                )}
              </div>

              {/* Active Parse Progress Strip */}
              {isParsing && (
                <div className="px-4 sm:px-5 py-2.5 border-b border-white/[0.08] bg-[#181B20] flex items-center justify-between gap-3 shrink-0">
                  <div className="flex items-center gap-2 min-w-0 text-[12px] text-[#F4F5F7]">
                    <Loader2
                      className="w-3.5 h-3.5 animate-spin text-[#38BDF8] shrink-0"
                      strokeWidth={1.5}
                    />
                    <span className="truncate">
                      {parseStage || 'Loading timeline...'}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-[12px] font-mono tabular-nums text-[#9CA3AF]">
                      {Math.round(parseProgress)}%
                    </span>
                    <button
                      type="button"
                      onClick={onCancelParse}
                      className="p-1 text-[#9CA3AF] hover:text-[#F4F5F7]"
                      aria-label="Cancel parsing"
                    >
                      <X className="w-3.5 h-3.5" strokeWidth={1.5} />
                    </button>
                  </div>
                </div>
              )}

              {/* 120Hz Virtualized Full-Width Day List */}
              <div
                ref={feedScrollRef}
                onScroll={handleFeedScroll}
                className="flex-1 min-h-0 overflow-y-auto obsidian-scroll"
              >
                {!index || activeList.length === 0 ? (
                  <div className="h-full flex flex-col items-center justify-center px-6 text-center gap-3">
                    <div className="text-[14px] font-medium text-[#F4F5F7]">
                      {isRestoringCache
                        ? 'Loading saved timeline...'
                        : 'No journeys loaded yet'}
                    </div>
                    <p className="text-[12px] text-[#9CA3AF] max-w-[260px] leading-relaxed">
                      Import a Google Timeline export or preview the sample Prague journey.
                    </p>
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="px-4 py-2 rounded-[8px] btn-primary-alabaster text-[13px] font-semibold transition-colors"
                      >
                        Import Timeline
                      </button>
                      <button
                        type="button"
                        onClick={onLoadSample}
                        className="px-4 py-2 rounded-[8px] bg-[#181B20] hover:bg-[#21252C] border border-white/[0.10] text-[13px] font-medium text-[#F4F5F7] transition-colors"
                      >
                        Try Demo
                      </button>
                    </div>
                  </div>
                ) : filteredItems.length === 0 ? (
                  <div className="py-16 px-6 text-center space-y-2">
                    <div className="text-[14px] font-medium text-[#F4F5F7]">
                      No matching {viewMode === 'DAY' ? 'days' : 'trips'}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setDiscoveryFilter('ALL');
                        setMonthFilter('');
                        setSearchQuery('');
                      }}
                      className="text-[12px] font-medium text-[#38BDF8] hover:underline"
                    >
                      Reset filters
                    </button>
                  </div>
                ) : (
                  <div
                    className="relative w-full"
                    style={{ height: `${virtualWindow.totalHeight}px` }}
                  >
                    <div
                      className="absolute inset-x-0 top-0 divide-y divide-white/[0.08]"
                      style={{
                        transform: `translate3d(0, ${virtualWindow.offsetY}px, 0)`,
                      }}
                    >
                      {visibleRows.map((item) => {
                        const isSelected = item.id === selectedTripId;
                        const fav = isDayFavorite(userDaysMeta, item);
                        const dateParts = parseDateParts(item.dateKey);
                        const stopText = `${item.visitCount} ${
                          item.visitCount === 1 ? 'stop' : 'stops'
                        }`;

                        return (
                          <div
                            key={item.id}
                            style={{ height: `${DAY_ROW_HEIGHT}px` }}
                            onClick={() => setDetailItemId(item.id)}
                            role="button"
                            tabIndex={0}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                setDetailItemId(item.id);
                              }
                            }}
                            className={`px-4 sm:px-5 flex items-center gap-3.5 cursor-pointer transition-colors ${
                              isSelected
                                ? 'bg-[#171A20]'
                                : 'hover:bg-[#171A20]/70 active:bg-[#20242C]'
                            }`}
                          >
                            {/* Left: Crisp Tabular Date Block */}
                            <div className="w-[56px] shrink-0 flex flex-col items-start">
                              <div className="flex items-center gap-1.5">
                                <span
                                  className={`text-[19px] font-mono font-semibold leading-none tabular-nums ${
                                    isSelected
                                      ? 'text-[#38BDF8]'
                                      : 'text-[#F4F5F7]'
                                  }`}
                                >
                                  {dateParts.dayPadded}
                                </span>
                                {fav && (
                                  <Star
                                    className="w-3 h-3 text-[#F4F5F7] fill-[#F4F5F7] shrink-0"
                                    strokeWidth={1.5}
                                  />
                                )}
                              </div>
                              <span className="mt-1 text-[10.5px] font-medium text-[#6B7280] tracking-wide whitespace-nowrap">
                                {dateParts.monthUpper} · {dateParts.weekdayUpper}
                              </span>
                            </div>

                            {/* Center: Readable Title + Inline Telemetry + Monochrome Mode Icons */}
                            <div className="flex-1 min-w-0">
                              <div className="text-[14px] font-medium text-[#F4F5F7] leading-snug truncate">
                                {item.title}
                              </div>
                              <div className="mt-1 flex items-center gap-2 min-w-0">
                                <span className="text-[12px] text-[#9CA3AF] font-mono tabular-nums truncate">
                                  {formatDistance(item.distanceM, units)} ·{' '}
                                  {formatDuration(item.durationMs)} · {stopText}
                                </span>
                                {item.modes.length > 0 && (
                                  <span className="inline-flex items-center gap-1 text-[#6B7280] shrink-0">
                                    {item.modes.slice(0, 3).map((m) => (
                                      <ModeIcon
                                        key={m}
                                        mode={m}
                                        className="w-3 h-3"
                                      />
                                    ))}
                                  </span>
                                )}
                              </div>
                            </div>

                            {/* Right: Minimalist SVG Sparkline + 44px 1-Tap Play Button */}
                            <div className="flex items-center gap-2.5 shrink-0">
                              <RouteSparkline
                                seedKey={item.id}
                                segmentCount={item.segmentCount}
                                isActive={isSelected}
                              />
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onSelectTrip(item.id, item.viewMode);
                                }}
                                disabled={isLoadingTrip}
                                className={`w-11 h-11 rounded-[11px] flex items-center justify-center transition-all active:scale-[0.96] shrink-0 ${
                                  isSelected
                                    ? 'btn-primary-alabaster'
                                    : 'bg-[#171A20] hover:bg-[#20242C] border border-white/[0.10] text-[#F4F5F7]'
                                }`}
                                title={`Play ${item.title}`}
                                aria-label={`Play ${item.title}`}
                              >
                                <Play
                                  className="w-4 h-4 fill-current translate-x-[0.5px]"
                                  strokeWidth={ICON_STROKE_WIDTH}
                                />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Subtle Single-Line Footer Bar */}
              <div className="px-4 sm:px-5 py-3 border-t border-white/[0.08] flex items-center justify-between gap-3 shrink-0 safe-bottom-dock">
                <span className="text-[12px] text-[#6B7280] tabular-nums truncate">
                  {cachedFileName || 'Sample Timeline'} ·{' '}
                  {activeList.length.toLocaleString()}{' '}
                  {viewMode === 'DAY'
                    ? activeList.length === 1
                      ? 'day'
                      : 'days'
                    : activeList.length === 1
                      ? 'trip'
                      : 'trips'}
                </span>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#F4F5F7] hover:text-[#38BDF8] transition-colors shrink-0"
                >
                  <Upload className="w-3.5 h-3.5" strokeWidth={1.5} />
                  <span>Import</span>
                </button>
              </div>
            </div>

            {/* ===============================================================
                VIEW 2 — FULL-WIDTH DAY DETAIL SHEET
               =============================================================== */}
            <div className="w-1/2 h-full flex flex-col min-w-0">
              {detailItem && detailDateParts && (
                <>
                  {/* Detail Top Bar: < All Days + Favorite, Rename, Delete */}
                  <div className="px-4 sm:px-5 pt-2.5 pb-3 border-b border-white/[0.08] flex items-center justify-between gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setDetailItemId(null)}
                      className="inline-flex items-center gap-1 py-1.5 pr-2 rounded-[8px] text-[13px] font-medium text-[#9CA3AF] hover:text-[#F4F5F7] transition-colors"
                    >
                      <ChevronLeft className="w-4 h-4" strokeWidth={1.5} />
                      <span>All {viewMode === 'DAY' ? 'Days' : 'Trips'}</span>
                    </button>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onToggleFavorite(detailItem)}
                        className="w-11 h-11 rounded-[10px] flex items-center justify-center text-[#9CA3AF] hover:text-[#F4F5F7] hover:bg-[#171A20] transition-colors"
                        aria-label={
                          isDetailFav ? 'Remove favorite' : 'Favorite day'
                        }
                        title="Favorite"
                      >
                        <Star
                          className={`w-4 h-4 ${
                            isDetailFav
                              ? 'text-[#F4F5F7] fill-[#F4F5F7]'
                              : ''
                          }`}
                          strokeWidth={ICON_STROKE_WIDTH}
                        />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setTitleDraft(detailItem.title);
                          setIsEditingTitle(true);
                        }}
                        className="w-11 h-11 rounded-[10px] flex items-center justify-center text-[#9CA3AF] hover:text-[#F4F5F7] hover:bg-[#171A20] transition-colors"
                        aria-label="Rename day"
                        title="Rename"
                      >
                        <Pencil className="w-4 h-4" strokeWidth={ICON_STROKE_WIDTH} />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteTap(detailItem)}
                        className={`min-h-[44px] px-2.5 rounded-[10px] flex items-center justify-center gap-1 text-[12px] font-medium transition-colors ${
                          pendingDeleteKey === detailMetaKey
                            ? 'bg-rose-500/20 text-rose-300 border border-rose-500/35'
                            : 'text-[#9CA3AF] hover:text-rose-300 hover:bg-[#171A20]'
                        }`}
                        aria-label="Delete day"
                        title="Delete day"
                      >
                        <Trash2 className="w-4 h-4" strokeWidth={ICON_STROKE_WIDTH} />
                        {pendingDeleteKey === detailMetaKey && (
                          <span>Confirm</span>
                        )}
                      </button>
                    </div>
                  </div>

                  {/* Scrollable Detail Content */}
                  <div className="flex-1 min-h-0 overflow-y-auto obsidian-scroll px-4 sm:px-5 py-4 space-y-5">
                    {/* Title & Date Header */}
                    <div className="space-y-1">
                      <div className="text-[12px] text-[#9CA3AF] tabular-nums">
                        {detailDateParts.fullDateLabel} ·{' '}
                        {formatShortTime(detailItem.startTimeMs)} –{' '}
                        {formatShortTime(detailItem.endTimeMs)}
                      </div>

                      {isEditingTitle ? (
                        <form
                          className="flex items-center gap-2 pt-1"
                          onSubmit={(e) => {
                            e.preventDefault();
                            commitTitleRename();
                          }}
                        >
                          <input
                            type="text"
                            value={titleDraft}
                            onChange={(e) => setTitleDraft(e.target.value)}
                            autoFocus
                            className="flex-1 min-w-0 px-3 py-1.5 rounded-[8px] bg-[#181B20] border border-white/[0.14] text-[14px] text-[#F4F5F7] focus:outline-none focus:border-[#38BDF8]"
                          />
                          <button
                            type="submit"
                            className="w-8 h-8 rounded-[8px] btn-primary-alabaster flex items-center justify-center shrink-0"
                            aria-label="Save title"
                          >
                            <Check className="w-4 h-4" strokeWidth={1.5} />
                          </button>
                          <button
                            type="button"
                            onClick={() => setIsEditingTitle(false)}
                            className="w-8 h-8 rounded-[8px] bg-[#181B20] text-[#9CA3AF] hover:text-[#F4F5F7] flex items-center justify-center shrink-0"
                            aria-label="Cancel rename"
                          >
                            <X className="w-4 h-4" strokeWidth={1.5} />
                          </button>
                        </form>
                      ) : (
                        <h3 className="text-[18px] font-semibold text-[#F4F5F7] leading-snug tracking-tight">
                          {detailItem.title}
                        </h3>
                      )}
                    </div>

                    {/* Large Full-Width Rounded Route Preview Map */}
                    <DayDetailPreviewMap
                      preview={activePreview}
                      loading={isLoadingPreview}
                      nicknames={userDaysMeta.placeNicknames}
                      geocodeCache={geocodeCache}
                    />

                    {/* Unified Editorial KPI Strip */}
                    <div className="grid grid-cols-3 rounded-[14px] bg-[#171A20] border border-white/[0.08] divide-x divide-white/[0.08]">
                      <div className="px-3.5 py-3">
                        <div className="text-[11px] text-[#8B92A0]">Distance</div>
                        <div className="mt-1 text-[16px] font-mono font-semibold text-[#F4F5F7] tabular-nums whitespace-nowrap">
                          {formatDistance(detailItem.distanceM, units)}
                        </div>
                      </div>
                      <div className="px-3.5 py-3">
                        <div className="text-[11px] text-[#8B92A0]">Active Time</div>
                        <div className="mt-1 text-[16px] font-mono font-semibold text-[#F4F5F7] tabular-nums whitespace-nowrap">
                          {formatDuration(
                            activePreview?.activeDurationMs ?? detailItem.durationMs
                          )}
                        </div>
                      </div>
                      <div className="px-3.5 py-3">
                        <div className="text-[11px] text-[#8B92A0]">Stops</div>
                        <div className="mt-1 text-[16px] font-mono font-semibold text-[#F4F5F7] tabular-nums whitespace-nowrap">
                          {detailItem.visitCount}
                        </div>
                      </div>
                    </div>

                    {/* Proportional Horizontal Transport-Mode Bar + Subtle Inline Labels */}
                    {subtypeTotals.length > 0 && (
                      <div className="pt-4 border-t border-white/[0.08] space-y-2.5">
                        <div className="h-2 w-full rounded-full bg-[#181B20] overflow-hidden flex gap-0.5">
                          {subtypeTotals.map((st) => {
                            const pct = Math.max(
                              3,
                              (st.distanceM / totalSubtypeDist) * 100
                            );
                            return (
                              <div
                                key={st.subtype}
                                style={{
                                  width: `${pct}%`,
                                  backgroundColor: SUBTYPE_COLORS[st.subtype],
                                }}
                                className="h-full first:rounded-l-full last:rounded-r-full"
                              />
                            );
                          })}
                        </div>
                        <div className="text-[12px] text-[#9CA3AF] leading-relaxed tabular-nums">
                          {subtypeTotals
                            .map(
                              (st) =>
                                `${SUBTYPE_LABELS[st.subtype]} ${formatDistance(
                                  st.distanceM,
                                  units
                                )}`
                            )
                            .join(' · ')}
                        </div>
                      </div>
                    )}

                    {/* Optional Linked Photo Memories Strip */}
                    {detailDayPhotoStacks.length > 0 && (
                      <div className="pt-4 border-t border-white/[0.08] space-y-2">
                        <div className="flex items-center justify-between text-[12px] text-[#9CA3AF]">
                          <span className="inline-flex items-center gap-1.5">
                            <Camera className="w-3.5 h-3.5" strokeWidth={1.5} />
                            <span>
                              {detailDayPhotoStacks.length} photo{' '}
                              {detailDayPhotoStacks.length === 1 ? 'moment' : 'moments'}
                            </span>
                          </span>
                          {detailCoverPin && (
                            <span className="text-[11px] text-[#6B7280]">
                              Tap to inspect
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
                          {detailDayPhotoStacks.slice(0, 8).map((stack) => (
                            <button
                              key={stack.stackId}
                              type="button"
                              onClick={() => onSelectPhotoStack(stack)}
                              className="w-14 h-14 rounded-[10px] overflow-hidden border border-white/[0.10] shrink-0"
                            >
                              <SidebarPhotoThumb
                                blob={stack.cover.thumbnailBlob}
                                alt="Day memory"
                                className="w-full h-full object-cover"
                              />
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Clean Vertical Stop Timeline (Start -> Key Stops -> End) */}
                    {activePreview && activePreview.visits.length > 0 && (
                      <div className="pt-4 border-t border-white/[0.08] space-y-2.5">
                        <SectionHeading
                          title="Stops"
                          meta={`${activePreview.visits.length}`}
                        />
                        <div className="relative pl-5 space-y-3">
                          <div
                            className="absolute left-[5px] top-2 bottom-2 w-px bg-white/[0.10]"
                            aria-hidden="true"
                          />
                          {activePreview.visits.map((v, idx) => {
                            const isFirst = idx === 0;
                            const isLast = idx === activePreview.visits.length - 1;
                            const label = resolveVisitDisplayName(
                              v,
                              userDaysMeta.placeNicknames,
                              geocodeCache
                            );
                            return (
                              <div
                                key={v.id}
                                className="relative flex items-baseline justify-between gap-3"
                              >
                                <span
                                  className={`absolute -left-5 top-1.5 w-2.5 h-2.5 rounded-full border-2 border-[#111317] ${
                                    isFirst
                                      ? 'bg-[#34D399]'
                                      : isLast
                                        ? 'bg-[#38BDF8]'
                                        : 'bg-[#9CA3AF]'
                                  }`}
                                  aria-hidden="true"
                                />
                                <span className="text-[13px] font-medium text-[#F4F5F7] truncate">
                                  {label}
                                </span>
                                <span className="text-[12px] text-[#6B7280] tabular-nums shrink-0">
                                  {formatDuration(v.dwellDurationMs)}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Thumb-Anchored Primary High-Contrast Play Journey CTA */}
                  <div
                    className="px-4 sm:px-5 pt-3.5 border-t border-white/[0.08] bg-[#111317] shrink-0"
                    style={{ paddingBottom: 'max(14px, env(safe-area-inset-bottom))' }}
                  >
                    <button
                      type="button"
                      disabled={isLoadingTrip}
                      onClick={() =>
                        onSelectTrip(detailItem.id, detailItem.viewMode)
                      }
                      className="w-full min-h-[48px] py-3 px-4 rounded-[12px] btn-primary-alabaster text-[14px] font-semibold flex items-center justify-center gap-2 transition-transform duration-100 active:scale-[0.98] disabled:opacity-50"
                    >
                      {isLoadingTrip ? (
                        <Loader2 className="w-4 h-4 animate-spin" strokeWidth={ICON_STROKE_WIDTH} />
                      ) : (
                        <Play className="w-4 h-4 fill-current" strokeWidth={ICON_STROKE_WIDTH} />
                      )}
                      <span>Play Journey</span>
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      </aside>
    </div>
  );
}
