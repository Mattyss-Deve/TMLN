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
} from 'lucide-react';

import { ICON_STROKE_WIDTH } from '../theme/designTokens';
import { ModalHeader, SheetShell } from './ui/SurfacePrimitives';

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
    title: 'Earth Globe',
    subtitle: 'Visited regions & orbital dive',
  },
  {
    id: 'CITY_VEINS',
    title: 'City Veins',
    subtitle: 'All-time flow & 24h heartbeat',
  },
  {
    id: 'TIME_SWARM',
    title: 'Time Swarm',
    subtitle: 'Replay 2–7 days on one clock',
  },
  {
    id: 'SPLIT_WIPE',
    title: 'Split Wipe',
    subtitle: 'Compare styles, eras, or days',
  },
  {
    id: 'LIFE_METRO_MAP',
    title: 'Life Metro Map',
    subtitle: 'Transit schematic & weekly rhythm',
  },
  {
    id: 'RENDER_STUDIO',
    title: 'Render Studio',
    subtitle: 'Export 9:16 and 16:9 video reels',
    requiresTrip: true,
  },
  {
    id: 'YEAR_IN_MOTION',
    title: 'Year-in-Motion',
    subtitle: '60-second highlight montage',
  },
  {
    id: 'PRINT_STUDIO',
    title: '4K Print Studio',
    subtitle: 'Archival vector map posters',
  },
  {
    id: 'STATS',
    title: 'Statistics',
    subtitle: 'Lifetime distance & top places',
  },
  {
    id: 'SETTINGS',
    title: 'Settings',
    subtitle: 'Graphics, audio & cached data',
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
    <SheetShell
      isOpen={isOpen}
      onClose={onClose}
      ariaLabel="Studio and Tools Menu"
      align="bottom"
      maxWidthClass="sm:max-w-[420px]"
      maxHeightClass="max-h-[84vh]"
    >
      <ModalHeader
        title="Studio & Tools"
        icon={<LayoutGrid className="w-4 h-4 text-[#8B92A0]" strokeWidth={ICON_STROKE_WIDTH} />}
        onClose={onClose}
        closeLabel="Close Studio Menu"
        showDragHandle
      />

        {/* Primary Action List (Hairline-divided, generous tap targets) */}
        <div className="flex-1 overflow-y-auto obsidian-scroll px-5 py-2 safe-bottom-dock">
          <div className="divide-y divide-white/[0.07]">
            {PRIMARY_TOOLS_ITEMS.map((item) => {
              const disabled = Boolean(item.requiresTrip && !hasActiveTrip);
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={disabled}
                  onClick={() => trigger(item.id)}
                  className="w-full min-h-[56px] py-3 flex items-center justify-between gap-3 text-left group transition-all duration-100 active:scale-[0.98] disabled:opacity-40"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="w-9 h-9 rounded-[10px] bg-[#181B20] border border-white/[0.07] flex items-center justify-center shrink-0 group-hover:bg-[#21252C] transition-colors">
                      <ToolRowIcon id={item.id} />
                    </div>
                    <div className="min-w-0">
                      <div className="text-[14px] font-medium text-[#F4F5F7] leading-snug">
                        {item.title}
                      </div>
                      <div className="text-[12px] text-[#8B92A0] leading-snug truncate mt-0.5">
                        {item.subtitle}
                      </div>
                    </div>
                  </div>
                  <ChevronRight
                    className="w-4 h-4 text-[#6B7280] group-hover:text-[#F4F5F7] shrink-0 transition-colors"
                    strokeWidth={ICON_STROKE_WIDTH}
                  />
                </button>
              );
            })}
          </div>

          {/* Secondary Quick Actions Strip (Cinema, Photos, Postcard, Home) */}
          <div className="pt-3 pb-2 border-t border-white/[0.07] grid grid-cols-2 gap-2">
            {hasActiveTrip && (
              <button
                type="button"
                onClick={() => trigger('CINEMA_MODE')}
                className="min-h-[44px] px-3 py-2.5 rounded-[11px] bg-[#181B20] hover:bg-[#21252C] border border-white/[0.07] flex items-center gap-2 text-[12px] font-medium text-[#D1D5DB] hover:text-[#F4F5F7] transition-all duration-100 active:scale-[0.97]"
              >
                <Clapperboard className="w-4 h-4 text-[#8B92A0] shrink-0" strokeWidth={ICON_STROKE_WIDTH} />
                <span className="truncate">Cinema Mode</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => trigger('PHOTOS')}
              className="relative min-h-[44px] px-3 py-2.5 rounded-[11px] bg-[#181B20] hover:bg-[#21252C] border border-white/[0.07] flex items-center gap-2 text-[12px] font-medium text-[#D1D5DB] hover:text-[#F4F5F7] transition-all duration-100 active:scale-[0.97]"
            >
              <ImageIcon className="w-4 h-4 text-[#8B92A0] shrink-0" strokeWidth={ICON_STROKE_WIDTH} />
              <span className="truncate">Photos</span>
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
                className="min-h-[44px] px-3 py-2.5 rounded-[11px] bg-[#181B20] hover:bg-[#21252C] border border-white/[0.07] flex items-center gap-2 text-[12px] font-medium text-[#D1D5DB] hover:text-[#F4F5F7] transition-all duration-100 active:scale-[0.97] disabled:opacity-50"
              >
                {isExportingPostcard ? (
                  <Loader2 className="w-4 h-4 text-[#38BDF8] animate-spin shrink-0" strokeWidth={ICON_STROKE_WIDTH} />
                ) : (
                  <Camera className="w-4 h-4 text-[#8B92A0] shrink-0" strokeWidth={ICON_STROKE_WIDTH} />
                )}
                <span className="truncate">Postcard</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => trigger('LAUNCH_HUB')}
              className="min-h-[44px] px-3 py-2.5 rounded-[11px] bg-[#181B20] hover:bg-[#21252C] border border-white/[0.07] flex items-center gap-2 text-[12px] font-medium text-[#D1D5DB] hover:text-[#F4F5F7] transition-all duration-100 active:scale-[0.97]"
            >
              <Home className="w-4 h-4 text-[#8B92A0] shrink-0" strokeWidth={ICON_STROKE_WIDTH} />
              <span className="truncate">Timeline Hub</span>
            </button>
          </div>
        </div>
    </SheetShell>
  );
}
