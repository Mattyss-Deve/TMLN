import type { SpatialViewMode } from '../types/timeline';

export interface BackNavigationSnapshot {
  showLaunchHub: boolean;
  // Priority 1: Active inspectors / popovers
  hasStopInspector: boolean;
  hasPlaybackPopover: boolean;
  hasSettingPreview: boolean;
  hasLightbox: boolean;
  hasCityVeinsHubChip: boolean;
  hasSelectedGlobePin: boolean;
  // Priority 2: Active modals / sheets / overlays
  isSettingsOpen: boolean;
  isStatsOpen: boolean;
  metroMapOpen: boolean;
  printStudioOpen: boolean;
  yearInMotionOpen: boolean;
  renderStudioOpen: boolean;
  renderStudioRendering: boolean;
  isPhotoModalOpen: boolean;
  isImportingPhotos: boolean;
  sidebarOpen: boolean;
  visualsSheetOpen: boolean;
  toolsSheetOpen: boolean;
  cinemaMode: boolean;
  // Priority 3: Special spatial modes
  spatialMode: SpatialViewMode;
}

export type BackNavigationAction =
  | 'CLOSE_STOP_INSPECTOR'
  | 'CLOSE_PLAYBACK_POPOVER'
  | 'CLOSE_SETTING_PREVIEW'
  | 'CLOSE_LIGHTBOX'
  | 'CLOSE_CITY_VEINS_HUB'
  | 'CLEAR_GLOBE_PIN'
  | 'CLOSE_SETTINGS'
  | 'CLOSE_STATS'
  | 'CLOSE_METRO_MAP'
  | 'CLOSE_PRINT_STUDIO'
  | 'CLOSE_YEAR_IN_MOTION'
  | 'CLOSE_RENDER_STUDIO'
  | 'CLOSE_PHOTO_MODAL'
  | 'CLOSE_SIDEBAR'
  | 'CLOSE_VISUALS_SHEET'
  | 'CLOSE_TOOLS_SHEET'
  | 'EXIT_CINEMA_MODE'
  | 'EXIT_SPATIAL_MODE'
  | 'ALLOW_EXIT';

/**
 * Deterministic 4-tier back-navigation priority resolver for Android hardware/gesture
 * Back and desktop Escape key:
 * 1. Active inspector / popover (`StopInspectorPopover`, speed popover, `SettingPreviewModal`, lightbox)
 * 2. Active modal / sheet (`Settings`, `Stats`, `MetroMap`, `PrintStudio`, `YearInMotion`, `RenderStudio`, `TripSidebar`, `MapVisualsSheet`, `ToolsMenuSheet`, `CinemaMode`)
 * 3. Special spatial mode (`veins` | `globe` | `swarm` | `split`) -> `'day'`
 * 4. Root `'day'` view with nothing open -> `'ALLOW_EXIT'`
 */
export function resolveBackNavigationAction(
  state: BackNavigationSnapshot
): BackNavigationAction {
  if (state.showLaunchHub) {
    return 'ALLOW_EXIT';
  }

  // Tier 1: Popovers & Inspectors
  if (state.hasSettingPreview) return 'CLOSE_SETTING_PREVIEW';
  if (state.hasLightbox) return 'CLOSE_LIGHTBOX';
  if (state.hasStopInspector) return 'CLOSE_STOP_INSPECTOR';
  if (state.hasPlaybackPopover) return 'CLOSE_PLAYBACK_POPOVER';
  if (state.hasCityVeinsHubChip) return 'CLOSE_CITY_VEINS_HUB';
  if (state.hasSelectedGlobePin) return 'CLEAR_GLOBE_PIN';

  // Tier 2: Modals, Sheets & Cinema Overlay
  if (state.visualsSheetOpen) return 'CLOSE_VISUALS_SHEET';
  if (state.toolsSheetOpen) return 'CLOSE_TOOLS_SHEET';
  if (state.isSettingsOpen) return 'CLOSE_SETTINGS';
  if (state.isStatsOpen) return 'CLOSE_STATS';
  if (state.metroMapOpen) return 'CLOSE_METRO_MAP';
  if (state.printStudioOpen) return 'CLOSE_PRINT_STUDIO';
  if (state.yearInMotionOpen) return 'CLOSE_YEAR_IN_MOTION';
  if (state.renderStudioOpen && !state.renderStudioRendering) {
    return 'CLOSE_RENDER_STUDIO';
  }
  if (state.isPhotoModalOpen && !state.isImportingPhotos) {
    return 'CLOSE_PHOTO_MODAL';
  }
  if (state.sidebarOpen) return 'CLOSE_SIDEBAR';
  if (state.cinemaMode) return 'EXIT_CINEMA_MODE';

  // Tier 3: Special Spatial Modes
  if (state.spatialMode !== 'day') {
    return 'EXIT_SPATIAL_MODE';
  }

  // Tier 4: Already at root `'day'` view
  return 'ALLOW_EXIT';
}
