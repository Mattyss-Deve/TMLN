import { useEffect } from 'react';
import {
  Activity,
  BarChart3,
  Camera,
  ChevronRight,
  Clapperboard,
  Film,
  Frame,
  Globe,
  Home,
  Image as ImageIcon,
  Layers2,
  LayoutGrid,
  Loader2,
  Settings,
  Sparkles,
  SplitSquareHorizontal,
  Waypoints,
  X,
} from 'lucide-react';

export type ToolsMenuActionId =
  | 'EARTH_GLOBE'
  | 'CITY_VEINS'
  | 'TIME_SWARM'
  | 'SPLIT_WIPE'
  | 'LIFE_METRO_MAP'
  | 'RENDER_STUDIO'
  | 'YEAR_IN_MOTION'
  | 'PRINT_STUDIO'
  | 'STATS'
  | 'SETTINGS'
  | 'CINEMA_MODE'
  | 'PHOTOS'
  | 'POSTCARD'
  | 'LAUNCH_HUB';

export interface ToolsMenuItemMeta {
  id: ToolsMenuActionId;
  title: string;
  subtitle: string;
  requiresTrip?: boolean;
}

export const PRIMARY_TOOLS_ITEMS: readonly ToolsMenuItemMeta[] = [
  {
    id: 'EARTH_GLOBE',
    title: 'Earth Globe & Atlas',
    subtitle: '3D solar-lit planet, visited constellation & orbital dive',
  },
  {
    id: 'CITY_VEINS',
    title: 'City Veins',
    subtitle: 'All-time arterial flow & 24h life heartbeat',
  },
  {
    id: 'TIME_SWARM',
    title: 'Multi-Day Time Swarm',
    subtitle: 'Replay 2–7 days together on one shared clock',
  },
  {
    id: 'SPLIT_WIPE',
    title: 'Split-Screen Wipe',
    subtitle: 'Swipe between map styles, eras, or days',
  },
  {
    id: 'LIFE_METRO_MAP',
    title: 'Life Metro Map',
    subtitle: 'Personal transit schematic & corridor speeds',
  },
  {
    id: 'RENDER_STUDIO',
    title: 'Director & Render Studio',
    subtitle: 'Camera keyframes & export 9:16 / 16:9 reels',
    requiresTrip: true,
  },
  {
    id: 'YEAR_IN_MOTION',
    title: 'Year-in-Motion',
    subtitle: '60-second highlight montage of your journeys',
  },
  {
    id: 'PRINT_STUDIO',
    title: '4K Print Studio',
    subtitle: 'High-resolution architectural map posters',
  },
  {
    id: 'STATS',
    title: 'All-Time Statistics',
    subtitle: 'Lifetime distance, transport breakdown & records',
  },
  {
    id: 'SETTINGS',
    title: 'Settings',
    subtitle: 'Graphics, spatial audio & timeline data',
  },
] as const;

export function getEnabledToolActions(hasActiveTrip: boolean): ToolsMenuActionId[] {
  return PRIMARY_TOOLS_ITEMS.filter(
    (item) => !item.requiresTrip || hasActiveTrip
  ).map((item) => item.id);
}

interface ToolsMenuSheetProps {
  isOpen: boolean;
  onClose: () => void;
  hasActiveTrip: boolean;
  pendingPhotoCount: number;
  isExportingPostcard: boolean;
  onSelectAction: (action: ToolsMenuActionId) => void;
}

function ToolRowIcon({ id }: { id: ToolsMenuActionId }) {
  const cls = 'w-4 h-4 text-[#D1D5DB] shrink-0';
  switch (id) {
    case 'EARTH_GLOBE':
      return <Globe className={cls} strokeWidth={1.5} />;
    case 'CITY_VEINS':
      return <Activity className={cls} strokeWidth={1.5} />;
    case 'TIME_SWARM':
      return <Layers2 className={cls} strokeWidth={1.5} />;
    case 'SPLIT_WIPE':
      return <SplitSquareHorizontal className={cls} strokeWidth={1.5} />;
    case 'LIFE_METRO_MAP':
      return <Waypoints className={cls} strokeWidth={1.5} />;
    case 'RENDER_STUDIO':
      return <Film className={cls} strokeWidth={1.5} />;
    case 'YEAR_IN_MOTION':
      return <Sparkles className={cls} strokeWidth={1.5} />;
    case 'PRINT_STUDIO':
      return <Frame className={cls} strokeWidth={1.5} />;
    case 'STATS':
      return <BarChart3 className={cls} strokeWidth={1.5} />;
    case 'SETTINGS':
    default:
      return <Settings className={cls} strokeWidth={1.5} />;
  }
}

export function ToolsMenuSheet({
  isOpen,
  onClose,
  hasActiveTrip,
  pendingPhotoCount,
  isExportingPostcard,
  onSelectAction,
}: ToolsMenuSheetProps) {
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const trigger = (action: ToolsMenuActionId) => {
    onClose();
    onSelectAction(action);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 animate-scrim-in"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Studio and Tools Menu"
    >
      <div
        className="w-full sm:max-w-[420px] max-h-[84vh] flex flex-col rounded-t-[20px] sm:rounded-[20px] obsidian-sheet overflow-hidden animate-sheet-up"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Drag Handle (mobile) */}
        <div className="sm:hidden pt-2.5 pb-1 flex justify-center">
          <div className="w-9 h-1 rounded-full bg-white/15" />
        </div>

        {/* Sheet Header */}
        <div className="px-5 py-3.5 border-b border-white/[0.08] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <LayoutGrid className="w-4 h-4 text-[#9CA3AF]" strokeWidth={1.5} />
            <h2 className="text-[15px] font-semibold text-[#F4F5F7] tracking-tight">
              Studio &amp; Tools
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-[8px] flex items-center justify-center text-[#9CA3AF] hover:text-[#F4F5F7] hover:bg-[#21252C] transition-colors"
            aria-label="Close Studio Menu"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        {/* Primary Action List (Hairline-divided, generous tap targets) */}
        <div className="flex-1 overflow-y-auto obsidian-scroll px-5 py-2 safe-bottom-dock">
          <div className="divide-y divide-white/[0.08]">
            {PRIMARY_TOOLS_ITEMS.map((item) => {
              const disabled = Boolean(item.requiresTrip && !hasActiveTrip);
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={disabled}
                  onClick={() => trigger(item.id)}
                  className="w-full py-3.5 flex items-center justify-between gap-3 text-left group transition-opacity disabled:opacity-40"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="w-9 h-9 rounded-[10px] bg-[#181B20] border border-white/[0.08] flex items-center justify-center shrink-0 group-hover:bg-[#21252C] transition-colors">
                      <ToolRowIcon id={item.id} />
                    </div>
                    <div className="min-w-0">
                      <div className="text-[14px] font-medium text-[#F4F5F7] leading-snug">
                        {item.title}
                      </div>
                      <div className="text-[12px] text-[#9CA3AF] leading-snug truncate mt-0.5">
                        {item.subtitle}
                      </div>
                    </div>
                  </div>
                  <ChevronRight
                    className="w-4 h-4 text-[#6B7280] group-hover:text-[#F4F5F7] shrink-0 transition-colors"
                    strokeWidth={1.5}
                  />
                </button>
              );
            })}
          </div>

          {/* Secondary Quick Actions Strip (Cinema, Photos, Postcard, Home) */}
          <div className="pt-3 pb-2 border-t border-white/[0.08] grid grid-cols-2 gap-2">
            {hasActiveTrip && (
              <button
                type="button"
                onClick={() => trigger('CINEMA_MODE')}
                className="px-3 py-2.5 rounded-[10px] bg-[#181B20] hover:bg-[#21252C] border border-white/[0.08] flex items-center gap-2 text-[12px] font-medium text-[#D1D5DB] hover:text-[#F4F5F7] transition-colors"
              >
                <Clapperboard className="w-4 h-4 text-[#9CA3AF] shrink-0" strokeWidth={1.5} />
                <span className="truncate">Cinema Mode</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => trigger('PHOTOS')}
              className="relative px-3 py-2.5 rounded-[10px] bg-[#181B20] hover:bg-[#21252C] border border-white/[0.08] flex items-center gap-2 text-[12px] font-medium text-[#D1D5DB] hover:text-[#F4F5F7] transition-colors"
            >
              <ImageIcon className="w-4 h-4 text-[#9CA3AF] shrink-0" strokeWidth={1.5} />
              <span className="truncate">Photo Memories</span>
              {pendingPhotoCount > 0 && (
                <span className="ml-auto text-[11px] font-mono tabular-nums text-[#38BDF8]">
                  {pendingPhotoCount}
                </span>
              )}
            </button>

            {hasActiveTrip && (
              <button
                type="button"
                disabled={isExportingPostcard}
                onClick={() => trigger('POSTCARD')}
                className="px-3 py-2.5 rounded-[10px] bg-[#181B20] hover:bg-[#21252C] border border-white/[0.08] flex items-center gap-2 text-[12px] font-medium text-[#D1D5DB] hover:text-[#F4F5F7] transition-colors disabled:opacity-50"
              >
                {isExportingPostcard ? (
                  <Loader2 className="w-4 h-4 text-[#38BDF8] animate-spin shrink-0" strokeWidth={1.5} />
                ) : (
                  <Camera className="w-4 h-4 text-[#9CA3AF] shrink-0" strokeWidth={1.5} />
                )}
                <span className="truncate">Route Postcard</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => trigger('LAUNCH_HUB')}
              className="px-3 py-2.5 rounded-[10px] bg-[#181B20] hover:bg-[#21252C] border border-white/[0.08] flex items-center gap-2 text-[12px] font-medium text-[#D1D5DB] hover:text-[#F4F5F7] transition-colors"
            >
              <Home className="w-4 h-4 text-[#9CA3AF] shrink-0" strokeWidth={1.5} />
              <span className="truncate">Timeline Hub</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
