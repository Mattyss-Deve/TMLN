import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type * as maplibregl from 'maplibre-gl';
import { Flame, X } from 'lucide-react';
import { AtmosphereOverlay } from './components/AtmosphereOverlay';
import { CinemaOverlay } from './components/CinemaOverlay';
import { CityVeinsDock } from './components/CityVeinsDock';
import { CockpitHUD } from './components/CockpitHUD';
import { GlobeAtlasDock } from './components/GlobeAtlasDock';
import { LaunchScreen } from './components/LaunchScreen';
import { MapCanvas } from './components/MapCanvas';
import { MapVisualsSheet } from './components/MapVisualsSheet';
import { MetroMapModal } from './components/MetroMapModal';
import { PerformanceHUD } from './components/PerformanceHUD';
import { PhotoImportModal } from './components/PhotoImportModal';
import { PhotoMemoryLightbox } from './components/PhotoMemoryLightbox';
import { PlaybackDock } from './components/PlaybackDock';
import { PrintStudioModal } from './components/PrintStudioModal';
import {
  RenderStudioModal,
  type RenderStudioStage,
} from './components/RenderStudioModal';
import { SeasonalParticles } from './components/SeasonalParticles';
import { SettingsModal } from './components/SettingsModal';
import { SplitWipeDock } from './components/SplitWipeDock';
import { SplitWipeOverlay } from './components/SplitWipeOverlay';
import { StatsModal } from './components/StatsModal';
import { TelemetryHUD } from './components/TelemetryHUD';
import { TimeSwarmDock } from './components/TimeSwarmDock';
import { ToastNotification } from './components/ToastNotification';
import {
  ToolsMenuSheet,
  type ToolsMenuActionId,
} from './components/ToolsMenuSheet';
import { TripSidebar } from './components/TripSidebar';
import { YearInMotionModal } from './components/YearInMotionModal';
import { createPragueDemoTimelineJson } from './data/pragueDemo';
import { AnimationController } from './engine/animationController';
import {
  DEFAULT_ORBIT_DEG_PER_SEC,
  generateAutoDirectorKeyframes,
  normalizeBearingDeg,
} from './engine/keyframeSpline';
import {
  createDefaultRenderConfig,
  downloadRenderedVideo,
  runDeterministicRender,
  shareRenderedVideo,
} from './engine/renderEngine';
import {
  buildSplitDayRouteGeoJson,
  clampSplitPct,
  combineBounds,
  getDefaultContrastingStyle,
  getMapStyleDisplayName,
  pickDefaultRightDay,
  resolveSplitEras,
  SPLIT_DEFAULT_PCT,
  SPLIT_LEFT_DAY_COLOR,
  SPLIT_MODE_LABELS,
  SPLIT_RIGHT_DAY_COLOR,
} from './engine/splitWipeEngine';
import {
  formatSwarmDayChip,
  getSwarmPresetDays,
  stageTimeSwarm,
  type StagedTimeSwarm,
} from './engine/timeSwarmEngine';
import type {
  AppSettings,
  CachedTimelineSummary,
  CameraKeyframe,
  CameraMode,
  CityVeinsModeFilter,
  CityVeinsNetworkResult,
  CityVeinsPlaybackMode,
  CityVeinsTimeframe,
  CorridorMatchResult,
  CorridorStagingState,
  GhostMode,
  GlobeAtlasPin,
  GlobeAtlasResult,
  MapCanvasRenderHandle,
  MapStyleId,
  PhotoBurstStack,
  PhotoImportSummary,
  PhotoPin,
  PhotoPinStatus,
  PlaceCategoryId,
  RenderDiagnostics,
  RenderExportResult,
  RenderStudioConfig,
  SpatialViewMode,
  SpeedPreset,
  SplitCompareMode,
  SwarmPresetId,
  SwarmSpeedPresetId,
  TelemetryFrame,
  TimelineSummaryIndex,
  TimelineViewMode,
  ToastMessage,
  Trip,
  TripSummary,
  UserDaysMetadata,
} from './types/timeline';
import { sanitizeSettingsForEntitlement } from './utils/entitlements';
import { formatDistance, formatSchemaName } from './utils/format';
import { loadGeocodeCache, ReverseGeocoderQueue } from './utils/geocoder';
import { setHapticsEnabled, triggerOvertakePulse, triggerSuccessPulse } from './utils/haptics';
import {
  getAllPhotoPins,
  getDayCoverPhotoIds,
  groupPhotoPinsIntoStacks,
  setDayCoverPhotoId,
  updatePhotoPinStatus,
} from './utils/photoStore';
import { exportRoutePostcard } from './utils/postcard';
import { computeSeasonState } from './utils/seasons';
import { loadSettings, saveSettings } from './utils/settings';
import { computeSolarState } from './utils/solar';
import { buildPreviewSunTimestampMs } from './engine/solarAtmosphere';
import {
  destroySoundEngine,
  playUiFeedback,
  setSoundSettings,
  unlockAudioContext,
  updateAmbientSoundscape,
} from './utils/soundEngine';
import { updateSpatialFoleyTelemetry } from './utils/spatialFoleyEngine';
import { ChronoMapBinaryArchive } from './utils/chronomapFormat';
import {
  exportChronoMapBinaryFile,
  getSavedTimelinePresenceFromIndexedDB,
  loadTimelineFromIndexedDB,
  saveChronoMapArchiveToIndexedDB,
  type StoredTimelineFormat,
} from './utils/storage';
import {
  buildCachedTimelineSummary,
  deleteDayMetadata,
  getDayMetaKey,
  hydrateUserDaysMetadata,
  isDayDeleted,
  loadCachedTimelineSummary,
  loadUserDaysMetadata,
  resolveDayTitle,
  restoreAllDeletedDaysMetadata,
  saveCachedTimelineSummary,
  saveUserDaysMetadata,
  setCustomDayTitleMetadata,
  setPlaceNicknameMetadata,
  toggleFavoriteDayMetadata,
} from './utils/userDataStore';
import { useChronoBakeWorker } from './workers/ChronoBakeWorker';
import { usePhotoImportWorker } from './workers/PhotoImportWorker';
import { selectGhostTableForMode } from './workers/corridorMatcher';
import { useTimelineWorker, type WorkerParseResult } from './workers/TimelineWorker';

export default function App() {
  const controllerRef = useRef<AnimationController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = new AnimationController();
  }
  const controller = controllerRef.current;

  const {
    isParsing,
    progress: parseProgress,
    stage: parseStage,
    parseFile,
    parseText,
    loadChronoMapArchive,
    getTrip,
    getTripPreview,
    getHeatmap,
    getCityVeins,
    getGlobeAtlas,
    getMetroMap,
    getFusionIndex,
    matchCorridors,
    cancel: cancelParse,
  } = useTimelineWorker();

  const {
    isCompiling,
    progress: compileProgress,
    lastResult: compiledArchiveResult,
    compileFile: compileTimelineFile,
    cancelCompile,
    clearCompiledResult,
  } = useChronoBakeWorker();

  const {
    isImporting: isImportingPhotos,
    progress: photoImportProgress,
    importTakeoutZip,
    importPhotoFiles,
    cancelImport: cancelPhotoImport,
  } = usePhotoImportWorker();

  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());
  const [userDaysMeta, setUserDaysMeta] = useState<UserDaysMetadata>(() =>
    loadUserDaysMetadata()
  );
  const userDaysMetaRef = useRef<UserDaysMetadata>(userDaysMeta);
  userDaysMetaRef.current = userDaysMeta;

  // Launch Hub state (shown on initial entry & reachable via top HUD Home button)
  const [showLaunchHub, setShowLaunchHub] = useState(true);
  const [hasSavedTimeline, setHasSavedTimeline] = useState(false);
  const [savedFormat, setSavedFormat] = useState<StoredTimelineFormat | null>(null);
  const [savedSummary, setSavedSummary] = useState<CachedTimelineSummary | null>(() =>
    loadCachedTimelineSummary()
  );
  const [savedFileSizeBytes, setSavedFileSizeBytes] = useState<number | null>(null);
  const [isExportingArchive, setIsExportingArchive] = useState(false);

  const [summaryIndex, setSummaryIndex] = useState<TimelineSummaryIndex | null>(null);
  const [viewMode, setViewMode] = useState<TimelineViewMode>('DAY');
  const [activeTrip, setActiveTrip] = useState<Trip | null>(null);
  const [selectedTripId, setSelectedTripId] = useState<string | null>(null);
  const [isLoadingTrip, setIsLoadingTrip] = useState(false);

  const [cachedFileName, setCachedFileName] = useState<string | null>(null);
  const [isRestoringCache, setIsRestoringCache] = useState(false);
  const [isExportingPostcard, setIsExportingPostcard] = useState(false);

  // Render Studio v1.9.0 state
  const [renderStudioOpen, setRenderStudioOpen] = useState(false);
  const [renderStudioStage, setRenderStudioStage] =
    useState<RenderStudioStage>('CONFIG');
  const [renderConfig, setRenderConfig] = useState<RenderStudioConfig>(() =>
    createDefaultRenderConfig(
      settings.enable3D,
      settings.seasonOverride,
      settings.seasonalDecorations
    )
  );
  const [renderDiagnostics, setRenderDiagnostics] =
    useState<RenderDiagnostics | null>(null);
  const [renderResult, setRenderResult] = useState<RenderExportResult | null>(null);
  const renderAbortRef = useRef<AbortController | null>(null);
  const renderHandleRef = useRef<MapCanvasRenderHandle | null>(null);

  const isRenderActive = renderStudioOpen && renderStudioStage === 'RENDERING';

  const [cinemaMode, setCinemaMode] = useState(false);
  const [cinemaPulseIcon, setCinemaPulseIcon] = useState<'play' | 'pause' | null>(null);
  const cinemaPulseTimerRef = useRef<number | null>(null);
  const cinemaHistoryPushedRef = useRef(false);

  const [showHeatmap, setShowHeatmap] = useState(false);
  const [heatmapGeoJson, setHeatmapGeoJson] =
    useState<GeoJSON.FeatureCollection | null>(null);
  const [isLoadingHeatmap, setIsLoadingHeatmap] = useState(false);

  // Mutually exclusive spatial modes (`'day' | 'veins' | 'globe' | 'swarm' | 'split'`)
  const [spatialMode, setSpatialMode] = useState<SpatialViewMode>('day');
  const cityVeinsActive = spatialMode === 'veins';
  const globeModeActive = spatialMode === 'globe';
  const swarmModeActive = spatialMode === 'swarm';
  const splitModeActive = spatialMode === 'split';

  // v4.5.0 Multi-Day "Time Swarm" Synchronized 3D Replay state
  const [swarmPreset, setSwarmPreset] = useState<SwarmPresetId>('week');
  const [swarmCustomDayIds, setSwarmCustomDayIds] = useState<string[]>([]);
  const [stagedSwarm, setStagedSwarm] = useState<StagedTimeSwarm | null>(null);
  const [swarmLoading, setSwarmLoading] = useState(false);
  const [swarmPlaying, setSwarmPlaying] = useState(true);
  const [swarmSpeedPreset, setSwarmSpeedPreset] =
    useState<SwarmSpeedPresetId>('fit30s');
  const [swarmClockSec, setSwarmClockSec] = useState(7 * 3600);
  const [swarmMovingDayIds, setSwarmMovingDayIds] = useState<Set<string>>(
    () => new Set()
  );
  const [swarmFocusedDayId, setSwarmFocusedDayId] = useState<string | null>(null);
  const [swarmSeekRequest, setSwarmSeekRequest] = useState<{
    seq: number;
    clockSec: number;
  } | null>(null);
  const swarmStageSeqRef = useRef(0);
  const swarmSeekSeqRef = useRef(0);

  // v4.5.0 Live Split-Screen Wipe state
  const [splitCompareMode, setSplitCompareMode] =
    useState<SplitCompareMode>('styles');
  const [splitPct, setSplitPct] = useState<number>(SPLIT_DEFAULT_PCT);
  const [splitLeftStyle, setSplitLeftStyle] = useState<MapStyleId>(
    () => loadSettings().mapStyle
  );
  const [splitRightStyle, setSplitRightStyle] = useState<MapStyleId>(() =>
    getDefaultContrastingStyle(loadSettings().mapStyle)
  );
  const [splitLeftYear, setSplitLeftYear] = useState<string | null>(null);
  const [splitRightYear, setSplitRightYear] = useState<string | null>(null);
  const [splitEraLeftNet, setSplitEraLeftNet] =
    useState<CityVeinsNetworkResult | null>(null);
  const [splitEraRightNet, setSplitEraRightNet] =
    useState<CityVeinsNetworkResult | null>(null);
  const [splitErasLoading, setSplitErasLoading] = useState(false);
  const [splitRightDayId, setSplitRightDayId] = useState<string | null>(null);
  const [splitRightTrip, setSplitRightTrip] = useState<Trip | null>(null);
  const [splitRightDayLoading, setSplitRightDayLoading] = useState(false);
  const [splitFitSeq, setSplitFitSeq] = useState(0);
  const splitEraFetchSeqRef = useRef(0);
  const splitDayFetchSeqRef = useRef(0);

  // v4.2.0 City Veins — All-Time Arterial Flow Network & 24-Hour Life Heartbeat
  const [cityVeinsNetwork, setCityVeinsNetwork] =
    useState<CityVeinsNetworkResult | null>(null);
  const [cityVeinsLoading, setCityVeinsLoading] = useState(false);
  const [cityVeinsTimeframe, setCityVeinsTimeframe] =
    useState<CityVeinsTimeframe>('all');
  const [cityVeinsModeFilter, setCityVeinsModeFilter] =
    useState<CityVeinsModeFilter>('all');
  const [cityVeinsPlaybackMode, setCityVeinsPlaybackMode] =
    useState<CityVeinsPlaybackMode>('all_flow');
  const [cityVeinsPlaying, setCityVeinsPlaying] = useState(true);
  const [cityVeinsHeartbeatHour, setCityVeinsHeartbeatHour] = useState(8.5);
  const cityVeinsFetchSeqRef = useRef(0);

  // v4.3.0 3D Solar-Lit Earth Globe, Life Constellation Atlas & Orbital Dive
  const [globeAtlas, setGlobeAtlas] = useState<GlobeAtlasResult | null>(null);
  const [globeAtlasLoading, setGlobeAtlasLoading] = useState(false);
  const [globeAutoSpin, setGlobeAutoSpin] = useState(true);
  const [globeSolarUtcHour, setGlobeSolarUtcHour] = useState<number | null>(null);
  const [selectedGlobePin, setSelectedGlobePin] = useState<GlobeAtlasPin | null>(null);
  const [orbitalDiveRequest, setOrbitalDiveRequest] = useState<{
    seq: number;
    trip: Trip;
    autoPlay: boolean;
  } | null>(null);
  const globeAtlasFetchSeqRef = useRef(0);
  const orbitalDiveSeqRef = useRef(0);

  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isStatsOpen, setIsStatsOpen] = useState(false);
  const [yearInMotionOpen, setYearInMotionOpen] = useState(false);
  const [printStudioOpen, setPrintStudioOpen] = useState(false);
  const [metroMapOpen, setMetroMapOpen] = useState(false);
  const [visualsSheetOpen, setVisualsSheetOpen] = useState(false);
  const [solarPreviewHour, setSolarPreviewHour] = useState<number | null>(null);
  const [toolsSheetOpen, setToolsSheetOpen] = useState(false);
  const [controlsDimmed, setControlsDimmed] = useState(false);

  // On-Device Photo Co-Import, Triage & 3D Memory Focus state (v2.1.0)
  const [allPhotoPins, setAllPhotoPins] = useState<PhotoPin[]>([]);
  const [dayCoverPhotoIds, setDayCoverPhotoIds] = useState<Record<string, string>>(
    {}
  );
  const [isPhotoModalOpen, setIsPhotoModalOpen] = useState(false);
  const [lastPhotoImportSummary, setLastPhotoImportSummary] =
    useState<PhotoImportSummary | null>(null);
  const [lightboxStack, setLightboxStack] = useState<PhotoBurstStack | null>(
    null
  );

  const [geocodeCache, setGeocodeCache] = useState<Record<string, string>>(() =>
    loadGeocodeCache()
  );

  const [frame, setFrame] = useState<TelemetryFrame | null>(null);
  const [autoPlayOnReady, setAutoPlayOnReady] = useState(false);
  const [staging, setStaging] = useState<CorridorStagingState>({
    active: false,
    percent: 0,
    label: '',
  });
  const [cameraMode, setCameraMode] = useState<CameraMode>('CHASE');
  const lastFollowCameraModeRef = useRef<'CHASE' | 'DRONE'>('CHASE');
  const [recenterNonce, setRecenterNonce] = useState(0);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  // v3.0.0 Chrono-Ghost Pace Racing & Recurring Corridor Duel state
  const [corridorMatch, setCorridorMatch] = useState<CorridorMatchResult | null>(
    null
  );
  const [ghostMode, setGhostMode] = useState<GhostMode>('OFF');
  const corridorMatchSeqRef = useRef(0);

  // v3.0.0 DJI-Style Cinematic Camera Keyframes & Bezier Flight Paths state
  const [directorEnabled, setDirectorEnabled] = useState(false);
  const [directorKeyframes, setDirectorKeyframes] = useState<CameraKeyframe[]>([]);

  const mapInstanceRef = useRef<maplibregl.Map | null>(null);
  const tripFetchSeqRef = useRef(0);
  const geocoderRef = useRef<ReverseGeocoderQueue | null>(null);
  const hasCheckedStartupRef = useRef(false);

  const effectiveSettings = useMemo(
    () => sanitizeSettingsForEntitlement(settings, true),
    [settings]
  );

  const nicknames = userDaysMeta.placeNicknames;
  const placeCategories = userDaysMeta.placeCategories ?? {};
  const metroCustomPlaces = useMemo(
    () => ({
      placeNicknames: nicknames,
      placeCategories,
      geocodeCache,
    }),
    [nicknames, placeCategories, geocodeCache]
  );
  const metroDatasetVersion = useMemo(
    () =>
      summaryIndex
        ? summaryIndex.days.length * 100_000 +
          Math.round(summaryIndex.stats.totalDistanceM / 1000)
        : 0,
    [summaryIndex]
  );

  // Sync runtime haptics, frame rate governor, and Web Audio sound engine with settings
  useEffect(() => {
    setHapticsEnabled(settings.hapticsEnabled);
  }, [settings.hapticsEnabled]);

  useEffect(() => {
    controller.setFrameRateCap(effectiveSettings.graphics.frameRate);
  }, [controller, effectiveSettings.graphics.frameRate]);

  useEffect(() => {
    controller.setSmartPacing(settings.smartPacing);
  }, [controller, settings.smartPacing]);

  useEffect(() => {
    controller.setTimelineScaleMode(settings.timelineScaleMode ?? 'story');
  }, [controller, settings.timelineScaleMode]);

  useEffect(() => {
    setSoundSettings(effectiveSettings.sounds, true);
  }, [effectiveSettings.sounds]);

  useEffect(() => {
    const onGesture = () => unlockAudioContext();
    window.addEventListener('pointerdown', onGesture, { passive: true });
    window.addEventListener('keydown', onGesture, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', onGesture);
      window.removeEventListener('keydown', onGesture);
      destroySoundEngine();
    };
  }, []);

  // Startup hydration: check IndexedDB saved timeline presence & update-safe user edits
  useEffect(() => {
    if (hasCheckedStartupRef.current) return;
    hasCheckedStartupRef.current = true;

    let cancelled = false;
    const bootstrap = async () => {
      try {
        const [hydratedMeta, savedPresence, storedPhotos, storedCovers] =
          await Promise.all([
            hydrateUserDaysMetadata(),
            getSavedTimelinePresenceFromIndexedDB(),
            getAllPhotoPins(),
            getDayCoverPhotoIds(),
          ]);
        if (cancelled) return;
        setUserDaysMeta(hydratedMeta);
        setAllPhotoPins(storedPhotos);
        setDayCoverPhotoIds(storedCovers);
        if (savedPresence) {
          setHasSavedTimeline(true);
          setSavedFormat(savedPresence.format);
          setSavedFileSizeBytes(savedPresence.fileSizeBytes);
          setCachedFileName((prev) => prev ?? savedPresence.fileName);
        }
      } catch {
        // Gracefully fall back to localStorage state
      }
    };

    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleUpdateSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      saveSettings(next);
      return next;
    });
  }, []);

  const pushToast = useCallback(
    (kind: ToastMessage['kind'], title: string, description?: string) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-2), { id, kind, title, description }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4800);
    },
    []
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const handleSaveNickname = useCallback(
    (lat: number, lng: number, nickname: string, category?: PlaceCategoryId) => {
      setUserDaysMeta((prev) => {
        const next = setPlaceNicknameMetadata(prev, lat, lng, nickname, category);
        saveUserDaysMetadata(next);
        return next;
      });
    },
    []
  );

  const handleToggleFavorite = useCallback((item: TripSummary) => {
    const key = getDayMetaKey(item);
    setUserDaysMeta((prev) => {
      const next = toggleFavoriteDayMetadata(prev, key, item.id);
      saveUserDaysMetadata(next);
      return next;
    });
  }, []);

  const handleRenameDay = useCallback((item: TripSummary, nextTitle: string) => {
    const key = getDayMetaKey(item);
    setUserDaysMeta((prev) => {
      const next = setCustomDayTitleMetadata(prev, key, nextTitle, item.id);
      saveUserDaysMetadata(next);
      return next;
    });
    const trimmed = nextTitle.trim();
    setActiveTrip((prev) => {
      if (!prev || prev.id !== item.id) return prev;
      return { ...prev, title: trimmed || item.title };
    });
  }, []);

  const loadTripFromWorker = useCallback(
    async (tripId: string, targetMode: TimelineViewMode, autoPlay: boolean) => {
      const reqSeq = ++tripFetchSeqRef.current;
      setIsLoadingTrip(true);
      try {
        const trip = await getTrip(tripId, targetMode);
        if (reqSeq !== tripFetchSeqRef.current || !trip) return;
        const resolvedTitle = resolveDayTitle(userDaysMetaRef.current, {
          ...trip,
          viewMode: targetMode,
        });
        const hydratedTrip: Trip =
          resolvedTitle === trip.title ? trip : { ...trip, title: resolvedTitle };
        setActiveTrip(hydratedTrip);
        setSelectedTripId(hydratedTrip.id);
        setAutoPlayOnReady(autoPlay);
        controller.loadTrip(hydratedTrip, false);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to load trip.';
        pushToast('error', 'Trip load failed', msg);
      } finally {
        if (reqSeq === tripFetchSeqRef.current) {
          setIsLoadingTrip(false);
        }
      }
    },
    [getTrip, controller, pushToast]
  );

  const handleDeleteDay = useCallback(
    (item: TripSummary) => {
      const key = getDayMetaKey(item);
      let nextMeta = userDaysMetaRef.current;
      setUserDaysMeta((prev) => {
        nextMeta = deleteDayMetadata(prev, key);
        saveUserDaysMetadata(nextMeta);
        return nextMeta;
      });
      pushToast(
        'info',
        'Day hidden from timeline',
        'You can restore deleted days anytime in Settings → General.'
      );

      // If user hid the currently playing trip, advance cleanly to the next visible entry
      if (selectedTripId === item.id && summaryIndex) {
        const pool = item.viewMode === 'DAY' ? summaryIndex.days : summaryIndex.journeys;
        const remaining = pool.filter(
          (entry) => entry.id !== item.id && !isDayDeleted(nextMeta, entry)
        );
        if (remaining.length > 0) {
          void loadTripFromWorker(remaining[0].id, item.viewMode, false);
        } else {
          setActiveTrip(null);
          setSelectedTripId(null);
          controller.loadTrip(null, false);
        }
      }
    },
    [selectedTripId, summaryIndex, loadTripFromWorker, controller, pushToast]
  );

  const handleRestoreDeletedDays = useCallback(() => {
    setUserDaysMeta((prev) => {
      const next = restoreAllDeletedDaysMetadata(prev);
      saveUserDaysMetadata(next);
      return next;
    });
    triggerSuccessPulse();
    pushToast('success', 'Restored deleted days', 'All hidden days are visible again.');
  }, [pushToast]);

  const handleOpenStatsModal = useCallback(() => {
    setIsStatsOpen(true);
  }, []);

  const handleOpenYearInMotion = useCallback(() => {
    controller.pause();
    setSidebarOpen(false);
    setIsSettingsOpen(false);
    setIsStatsOpen(false);
    setPrintStudioOpen(false);
    setYearInMotionOpen(true);
  }, [controller]);

  const handleOpenPrintStudio = useCallback(() => {
    controller.pause();
    setSidebarOpen(false);
    setIsSettingsOpen(false);
    setIsStatsOpen(false);
    setYearInMotionOpen(false);
    setMetroMapOpen(false);
    setPrintStudioOpen(true);
  }, [controller]);

  const handleOpenMetroMap = useCallback(() => {
    controller.pause();
    setSidebarOpen(false);
    setIsSettingsOpen(false);
    setIsStatsOpen(false);
    setYearInMotionOpen(false);
    setPrintStudioOpen(false);
    setVisualsSheetOpen(false);
    setToolsSheetOpen(false);
    setMetroMapOpen(true);
  }, [controller]);

  const pendingPhotoCount = useMemo(
    () => allPhotoPins.filter((p) => p.status === 'pending').length,
    [allPhotoPins]
  );

  const activeDayConfirmedStacks = useMemo(() => {
    if (!activeTrip) return [];
    const confirmed = allPhotoPins.filter(
      (p) => p.dayId === activeTrip.dateKey && p.status === 'confirmed'
    );
    return groupPhotoPinsIntoStacks(confirmed);
  }, [activeTrip, allPhotoPins]);

  const handleOpenPhotoImport = useCallback(() => {
    controller.pause();
    setSidebarOpen(false);
    setIsSettingsOpen(false);
    setIsStatsOpen(false);
    setIsPhotoModalOpen(true);
  }, [controller]);

  const handleOpenPhotoLightbox = useCallback(
    (stack: PhotoBurstStack) => {
      controller.pause();
      setLightboxStack(stack);
    },
    [controller]
  );

  const handleImportTakeoutZip = useCallback(
    async (file: File, includeScreenshots: boolean) => {
      if (!summaryIndex) {
        pushToast(
          'info',
          'Import a timeline first',
          'Load a Google Timeline .json or Prague demo before co-importing photos.'
        );
        return;
      }
      try {
        const fusionDays = await getFusionIndex();
        const summary = await importTakeoutZip(
          file,
          fusionDays,
          includeScreenshots
        );
        setLastPhotoImportSummary(summary);
        const refreshed = await getAllPhotoPins();
        setAllPhotoPins(refreshed);
        if (summary.importedCount > 0) {
          triggerSuccessPulse();
          const dayCount = summary.matchedDayIds.length;
          pushToast(
            'success',
            `Linked ${summary.importedCount} photo${
              summary.importedCount === 1 ? '' : 's'
            }`,
            `${dayCount} ${dayCount === 1 ? 'day' : 'days'} · ${
              summary.stackCount
            } burst moment${summary.stackCount === 1 ? '' : 's'} (${
              summary.confirmedCount
            } confirmed, ${summary.pendingCount} pending)`
          );
        } else {
          pushToast(
            'info',
            'No matching photos in archive',
            'No Takeout photos matched the loaded timeline dates.'
          );
        }
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Unable to import Takeout .zip.';
        if (msg !== 'Photo import cancelled.') {
          pushToast('error', 'Takeout import failed', msg);
        }
      }
    },
    [summaryIndex, getFusionIndex, importTakeoutZip, pushToast]
  );

  const handleImportPhotoFiles = useCallback(
    async (files: File[], includeScreenshots: boolean) => {
      if (!summaryIndex) {
        pushToast(
          'info',
          'Import a timeline first',
          'Load a Google Timeline .json or Prague demo before co-importing photos.'
        );
        return;
      }
      try {
        const fusionDays = await getFusionIndex();
        const summary = await importPhotoFiles(
          files,
          fusionDays,
          includeScreenshots
        );
        setLastPhotoImportSummary(summary);
        const refreshed = await getAllPhotoPins();
        setAllPhotoPins(refreshed);
        if (summary.importedCount > 0) {
          triggerSuccessPulse();
          const dayCount = summary.matchedDayIds.length;
          pushToast(
            'success',
            `Linked ${summary.importedCount} photo${
              summary.importedCount === 1 ? '' : 's'
            }`,
            `${dayCount} ${dayCount === 1 ? 'day' : 'days'} · ${
              summary.stackCount
            } burst moment${summary.stackCount === 1 ? '' : 's'} (${
              summary.confirmedCount
            } confirmed, ${summary.pendingCount} pending)`
          );
        } else {
          pushToast(
            'info',
            'No matching photos found',
            'Selected photos did not match the loaded timeline date range.'
          );
        }
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Unable to process selected photos.';
        if (msg !== 'Photo import cancelled.') {
          pushToast('error', 'Photo import failed', msg);
        }
      }
    },
    [summaryIndex, getFusionIndex, importPhotoFiles, pushToast]
  );

  const handleUpdatePhotoStatus = useCallback(
    (pinIds: string[], status: PhotoPinStatus) => {
      if (pinIds.length === 0) return;
      const idSet = new Set(pinIds);
      setAllPhotoPins((prev) =>
        prev.map((pin) => (idSet.has(pin.id) ? { ...pin, status } : pin))
      );
      void updatePhotoPinStatus(pinIds, status);
      if (status === 'discarded') {
        setLightboxStack((prev) => {
          if (!prev) return null;
          const remaining = prev.photos.filter((p) => !idSet.has(p.id));
          if (remaining.length === 0) return null;
          return {
            ...prev,
            cover: remaining[0],
            photos: remaining,
          };
        });
      } else if (status === 'confirmed' && pinIds.length > 1) {
        triggerSuccessPulse();
        pushToast(
          'success',
          `Confirmed ${pinIds.length} photos`,
          'Confirmed memories now float along the 3D route during playback & Render Studio.'
        );
      }
    },
    [pushToast]
  );

  const handleSetDayCover = useCallback(
    async (dayId: string, photoPinId: string) => {
      const nextCovers = await setDayCoverPhotoId(dayId, photoPinId);
      setDayCoverPhotoIds(nextCovers);
      triggerSuccessPulse();
      pushToast(
        'success',
        'Day Cover synced',
        `Updated cover photo for ${dayId} in the Wheel Explorer.`
      );
    },
    [pushToast]
  );

  const handleJumpToPhoto = useCallback(
    async (pin: PhotoPin) => {
      setIsPhotoModalOpen(false);
      setLightboxStack(null);
      if (activeTrip && activeTrip.dateKey === pin.dayId) {
        controller.seekToTime(pin.timestampMs);
        return;
      }
      if (!summaryIndex) return;
      const targetDay = summaryIndex.days.find((d) => d.dateKey === pin.dayId);
      if (!targetDay) return;
      setViewMode('DAY');
      await loadTripFromWorker(targetDay.id, 'DAY', false);
      controller.seekToTime(pin.timestampMs);
    },
    [activeTrip, summaryIndex, loadTripFromWorker, controller]
  );

  // Cinema Mode enter/exit with Android Back (`popstate`) support
  const enterCinemaMode = useCallback(() => {
    if (
      !activeTrip ||
      renderStudioOpen ||
      showLaunchHub ||
      isPhotoModalOpen ||
      lightboxStack !== null ||
      visualsSheetOpen ||
      toolsSheetOpen
    ) {
      return;
    }
    setIsSettingsOpen(false);
    setIsStatsOpen(false);
    setCinemaMode(true);
    playUiFeedback('cinema');
    if (!cinemaHistoryPushedRef.current && typeof window !== 'undefined') {
      try {
        window.history.pushState({ chronomapCinema: true }, '');
        cinemaHistoryPushedRef.current = true;
      } catch {
        // Ignore history restrictions
      }
    }
  }, [
    activeTrip,
    renderStudioOpen,
    showLaunchHub,
    isPhotoModalOpen,
    lightboxStack,
    visualsSheetOpen,
    toolsSheetOpen,
  ]);

  const exitCinemaMode = useCallback((fromPopState = false) => {
    setCinemaMode(false);
    playUiFeedback('cinema');
    if (!fromPopState && cinemaHistoryPushedRef.current && typeof window !== 'undefined') {
      cinemaHistoryPushedRef.current = false;
      try {
        if (window.history.state?.chronomapCinema) {
          window.history.back();
        }
      } catch {
        // Ignore history errors
      }
    } else if (fromPopState) {
      cinemaHistoryPushedRef.current = false;
    }
  }, []);

  useEffect(() => {
    const onPopState = () => {
      if (cinemaMode) {
        exitCinemaMode(true);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [cinemaMode, exitCinemaMode]);

  const handleCinemaPlayPause = useCallback(() => {
    unlockAudioContext();
    const snap = controller.getSnapshot();
    const willPlay = !(snap?.isPlaying ?? false);
    controller.togglePlay();
    playUiFeedback(willPlay ? 'play' : 'pause');
    setCinemaPulseIcon(willPlay ? 'play' : 'pause');
    if (cinemaPulseTimerRef.current !== null) {
      window.clearTimeout(cinemaPulseTimerRef.current);
    }
    cinemaPulseTimerRef.current = window.setTimeout(() => {
      setCinemaPulseIcon(null);
      cinemaPulseTimerRef.current = null;
    }, 520);
  }, [controller]);

  const handleMapSingleTap = useCallback(() => {
    if (
      renderStudioOpen ||
      isSettingsOpen ||
      isStatsOpen ||
      yearInMotionOpen ||
      printStudioOpen ||
      metroMapOpen ||
      isPhotoModalOpen ||
      lightboxStack !== null ||
      visualsSheetOpen ||
      toolsSheetOpen ||
      showLaunchHub ||
      cityVeinsActive ||
      globeModeActive ||
      swarmModeActive ||
      splitModeActive
    ) {
      return;
    }
    if (cinemaMode) {
      exitCinemaMode(false);
    } else if (activeTrip) {
      enterCinemaMode();
    }
  }, [
    renderStudioOpen,
    isSettingsOpen,
    isStatsOpen,
    yearInMotionOpen,
    printStudioOpen,
    metroMapOpen,
    isPhotoModalOpen,
    lightboxStack,
    visualsSheetOpen,
    toolsSheetOpen,
    showLaunchHub,
    cityVeinsActive,
    globeModeActive,
    swarmModeActive,
    splitModeActive,
    cinemaMode,
    activeTrip,
    enterCinemaMode,
    exitCinemaMode,
  ]);

  // Initialize rate-limited Nominatim reverse-geocoding queue
  useEffect(() => {
    const queue = new ReverseGeocoderQueue((coordKey, resolvedName) => {
      setGeocodeCache((prev) => ({ ...prev, [coordKey]: resolvedName }));
    });
    geocoderRef.current = queue;
    return () => {
      queue.destroy();
      geocoderRef.current = null;
    };
  }, []);

  // Lazily reverse-geocode unnamed visits when activeTrip changes
  useEffect(() => {
    if (!geocoderRef.current) return;
    geocoderRef.current.clear();
    if (activeTrip && activeTrip.visits.length > 0) {
      geocoderRef.current.enqueue(activeTrip.visits, nicknames, geocodeCache);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTrip]);

  // v3.0.0 / v3.3.0: Defer Background Worker Recurring Corridor Match by 2.5s after trip load
  // so 100% of CPU & worker bandwidth during staging goes to tile preloading & 3D building geometry.
  useEffect(() => {
    const seq = ++corridorMatchSeqRef.current;
    setGhostMode('OFF');
    setCorridorMatch(null);
    controller.setGhostTable(null);
    setDirectorEnabled(false);
    setDirectorKeyframes([]);
    controller.setExternalSpeedScale(1);

    if (!activeTrip) return;

    const deferTimerId = window.setTimeout(() => {
      if (seq !== corridorMatchSeqRef.current) return;
      void matchCorridors(activeTrip.id, viewMode)
        .then((res) => {
          if (seq !== corridorMatchSeqRef.current) return;
          setCorridorMatch(res.matchCount > 0 ? res : null);
        })
        .catch(() => {
          if (seq === corridorMatchSeqRef.current) {
            setCorridorMatch(null);
          }
        });
    }, 2500);

    return () => {
      window.clearTimeout(deferTimerId);
    };
  }, [activeTrip, viewMode, matchCorridors, controller]);

  // Keep AnimationController ghost LUT synced with active GhostMode
  useEffect(() => {
    const table = selectGhostTableForMode(corridorMatch, ghostMode, true);
    controller.setGhostTable(table);
  }, [corridorMatch, ghostMode, controller]);

  const handleSelectGhostMode = useCallback((nextMode: GhostMode) => {
    setGhostMode(nextMode);
    triggerOvertakePulse();
  }, []);

  const handleToggleDirector = useCallback(() => {
    if (!directorEnabled && directorKeyframes.length < 2) {
      pushToast(
        'info',
        'Add 2+ Camera Keyframes',
        'Use + Keyframe along the timeline or tap Auto-Director to fly a smooth Bezier path.'
      );
      return;
    }
    const next = !directorEnabled;
    setDirectorEnabled(next);
    if (next && cameraMode === 'FREE') {
      setCameraMode('CHASE');
    }
    triggerOvertakePulse();
  }, [directorEnabled, directorKeyframes.length, cameraMode, pushToast]);

  const handleAddKeyframe = useCallback(() => {
    if (!activeTrip) return;
    const map = mapInstanceRef.current;
    const snap = controller.getSnapshot();
    const progress = snap?.progress ?? 0;
    const center = map?.getCenter();
    const lng = center ? center.lng : snap?.lng ?? activeTrip.waypoints[0]?.lng ?? 0;
    const lat = center ? center.lat : snap?.lat ?? activeTrip.waypoints[0]?.lat ?? 0;
    const zoom = map ? map.getZoom() : 15.2;
    const pitch = map ? map.getPitch() : effectiveSettings.enable3D ? 54 : 0;
    const bearing = normalizeBearingDeg(map ? map.getBearing() : snap?.bearing ?? 0);

    const newKf: CameraKeyframe = {
      id: `kf-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      progress,
      lng,
      lat,
      zoom,
      pitch,
      bearing,
      speedMultiplier: 1,
      orbitDegPerSec: 0,
    };

    setDirectorKeyframes((prev) => {
      const next = [...prev, newKf].sort((a, b) => a.progress - b.progress);
      if (next.length >= 2) {
        setDirectorEnabled(true);
        if (cameraMode === 'FREE') {
          setCameraMode('CHASE');
        }
      }
      return next;
    });
    triggerOvertakePulse();
  }, [activeTrip, controller, effectiveSettings.enable3D, cameraMode]);

  const handleAutoDirector = useCallback(() => {
    if (!activeTrip) return;
    const generated = generateAutoDirectorKeyframes(
      activeTrip,
      effectiveSettings.enable3D
    );
    if (generated.length < 2) return;
    setDirectorKeyframes(generated);
    setDirectorEnabled(true);
    if (cameraMode === 'FREE') {
      setCameraMode('CHASE');
    }
    triggerSuccessPulse();
    pushToast(
      'success',
      'Auto-Director Path Ready',
      '4 cinematic Bezier keyframes generated (Launch → Side-Track → Hero Orbit → Finale).'
    );
  }, [activeTrip, effectiveSettings.enable3D, cameraMode, pushToast]);

  const handleUpdateKeyframeAngle = useCallback(
    (id: string) => {
      const map = mapInstanceRef.current;
      if (!map) return;
      const center = map.getCenter();
      const zoom = map.getZoom();
      const pitch = map.getPitch();
      const bearing = normalizeBearingDeg(map.getBearing());
      setDirectorKeyframes((prev) =>
        prev.map((kf) =>
          kf.id === id
            ? { ...kf, lng: center.lng, lat: center.lat, zoom, pitch, bearing }
            : kf
        )
      );
      triggerOvertakePulse();
      pushToast('success', 'Keyframe angle updated');
    },
    [pushToast]
  );

  const handleToggleKeyframeOrbit = useCallback((id: string) => {
    setDirectorKeyframes((prev) =>
      prev.map((kf) =>
        kf.id === id
          ? {
              ...kf,
              orbitDegPerSec:
                kf.orbitDegPerSec === 0 ? DEFAULT_ORBIT_DEG_PER_SEC : 0,
            }
          : kf
      )
    );
    triggerOvertakePulse();
  }, []);

  const handleDeleteKeyframe = useCallback((id: string) => {
    setDirectorKeyframes((prev) => {
      const next = prev.filter((kf) => kf.id !== id);
      if (next.length < 2) {
        setDirectorEnabled(false);
      }
      return next;
    });
    triggerOvertakePulse();
  }, []);

  const handleJumpToKeyframe = useCallback(
    (kf: CameraKeyframe) => {
      controller.pause();
      controller.seekToProgress(kf.progress);
      const map = mapInstanceRef.current;
      if (map) {
        map.easeTo({
          center: [kf.lng, kf.lat],
          zoom: kf.zoom,
          pitch: effectiveSettings.enable3D ? kf.pitch : 0,
          bearing: kf.bearing,
          duration: 380,
        });
      }
    },
    [controller, effectiveSettings.enable3D]
  );

  const handleDirectorManualOverride = useCallback(() => {
    setDirectorEnabled(false);
  }, []);

  // Subscribe to throttled HUD frames & destroy controller on unmount
  useEffect(() => {
    const unsub = controller.subscribeHud((nextFrame) => {
      setFrame(nextFrame);
    });
    return () => {
      unsub();
      controller.destroy();
    };
  }, [controller]);

  const applyWorkerParseResult = useCallback(
    async (
      result: WorkerParseResult,
      autoPlay: boolean,
      options?: { restoredName?: string; persistSummaryFileName?: string }
    ) => {
      const meta = userDaysMetaRef.current;
      const initialMode = result.initialViewMode;
      const list = initialMode === 'DAY' ? result.index.days : result.index.journeys;

      let chosenTrip = result.initialTrip;
      if (
        chosenTrip &&
        isDayDeleted(meta, { ...chosenTrip, viewMode: initialMode })
      ) {
        const firstVisible = list.find((it) => !isDayDeleted(meta, it));
        chosenTrip = firstVisible
          ? await getTrip(firstVisible.id, initialMode)
          : null;
      }

      if (chosenTrip) {
        const resolvedTitle = resolveDayTitle(meta, {
          ...chosenTrip,
          viewMode: initialMode,
        });
        if (resolvedTitle !== chosenTrip.title) {
          chosenTrip = { ...chosenTrip, title: resolvedTitle };
        }
      }

      if (options?.persistSummaryFileName) {
        const summary = buildCachedTimelineSummary(
          options.persistSummaryFileName,
          result.index
        );
        saveCachedTimelineSummary(summary);
        setSavedSummary(summary);
        setHasSavedTimeline(true);
      }

      setSummaryIndex(result.index);
      setViewMode(initialMode);
      setActiveTrip(chosenTrip);
      setSelectedTripId(chosenTrip?.id ?? null);
      setShowHeatmap(false);
      setHeatmapGeoJson(null);
      setCameraMode('CHASE');
      setAutoPlayOnReady(autoPlay);
      setShowLaunchHub(false);
      setSidebarOpen(false);
      controller.loadTrip(chosenTrip, false);

      const { stats } = result.index;
      pushToast(
        'success',
        options?.restoredName
          ? `Resumed ${options.restoredName}`
          : `Loaded ${stats.totalDays} ${stats.totalDays === 1 ? 'day' : 'days'} · ${
              stats.totalTrips
            } journeys`,
        `${formatSchemaName(stats.schema)} · ${formatDistance(
          stats.totalDistanceM,
          settings.units
        )} · ${stats.parseDurationMs}ms`
      );
    },
    [controller, getTrip, pushToast, settings.units]
  );

  const handleResumeSavedTimeline = useCallback(async () => {
    if (isParsing || isRestoringCache || isCompiling) return;

    // Fast path: already loaded in memory from saved timeline
    if (summaryIndex && activeTrip && cachedFileName) {
      setShowLaunchHub(false);
      return;
    }

    setIsRestoringCache(true);
    try {
      const record = await loadTimelineFromIndexedDB();
      if (!record) {
        setHasSavedTimeline(false);
        setSavedFormat(null);
        pushToast(
          'info',
          'No saved timeline found',
          'Optimize a Google Timeline .json/.zip or load a .chronomap file to begin.'
        );
        return;
      }

      let result: WorkerParseResult;
      if (record.format === 'chronomap') {
        const buf = await record.file.arrayBuffer();
        result = await loadChronoMapArchive(buf, record.fileName);
      } else {
        result = await parseFile(record.file);
      }

      setCachedFileName(record.fileName);
      setSavedFormat(record.format);
      setSavedFileSizeBytes(record.fileSizeBytes);
      await applyWorkerParseResult(result, false, {
        restoredName: record.fileName,
        persistSummaryFileName: record.fileName,
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Unable to restore cached timeline.';
      if (msg !== 'Parsing cancelled.') {
        pushToast('error', 'Failed to resume saved timeline', msg);
      }
    } finally {
      setIsRestoringCache(false);
    }
  }, [
    isParsing,
    isRestoringCache,
    isCompiling,
    summaryIndex,
    activeTrip,
    cachedFileName,
    loadChronoMapArchive,
    parseFile,
    applyWorkerParseResult,
    pushToast,
  ]);

  const handleLoadChronoMapFile = useCallback(
    async (file: File) => {
      try {
        const buffer = await file.arrayBuffer();
        if (!ChronoMapBinaryArchive.isChronoMapBuffer(buffer)) {
          pushToast(
            'error',
            'Invalid .chronomap file',
            'The selected file does not contain a valid CHRM binary archive header.'
          );
          return;
        }
        const archive = ChronoMapBinaryArchive.fromBuffer(buffer);
        const result = await loadChronoMapArchive(buffer, file.name);
        setCachedFileName(file.name);
        setSavedFormat('chronomap');
        setSavedFileSizeBytes(buffer.byteLength);
        setHasSavedTimeline(true);
        await applyWorkerParseResult(result, false, {
          persistSummaryFileName: file.name,
        });
        void saveChronoMapArchiveToIndexedDB(buffer, file.name, {
          fileName: file.name,
          sourceFileName: archive.globalMeta.sourceFileName,
          sourceSchema: archive.globalMeta.sourceSchema,
          daysCompiled: archive.dayCount,
          noisePointsRemoved: archive.globalMeta.noisePointsRemoved,
          gapsReconstructed: archive.globalMeta.gapsReconstructed,
          rawBytes: archive.globalMeta.rawBytes,
          compiledBytes: buffer.byteLength,
          compressionRatio:
            buffer.byteLength > 0
              ? Number((archive.globalMeta.rawBytes / buffer.byteLength).toFixed(2))
              : 1,
          percentSmaller:
            archive.globalMeta.rawBytes > 0
              ? Number(
                  Math.max(
                    0,
                    (1 - buffer.byteLength / archive.globalMeta.rawBytes) * 100
                  ).toFixed(1)
                )
              : 0,
          compileDurationMs: archive.globalMeta.compileDurationMs,
          placeClustersCount: archive.globalMeta.globalPlaces.length,
          corridorLinksCount: Object.values(archive.globalMeta.corridorIndex).reduce(
            (acc, arr) => acc + arr.length,
            0
          ),
        });
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Unable to load .chronomap archive.';
        if (msg !== 'Parsing cancelled.') {
          pushToast('error', 'Failed to open .chronomap file', msg);
        }
      }
    },
    [loadChronoMapArchive, applyWorkerParseResult, pushToast]
  );

  const handleOptimizeRawFile = useCallback(
    async (file: File) => {
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.chronomap')) {
        await handleLoadChronoMapFile(file);
        return;
      }
      if (
        !lower.endsWith('.json') &&
        !lower.endsWith('.zip') &&
        file.type !== 'application/json' &&
        file.type !== 'application/zip' &&
        file.type !== 'application/x-zip-compressed'
      ) {
        pushToast(
          'error',
          'Unsupported file type',
          'Select a Google Timeline .json / .zip export, or use Load Pre-Optimized .chronomap.'
        );
        return;
      }

      try {
        const output = await compileTimelineFile(file, file.name, true);
        setCachedFileName(output.summary.fileName);
        setSavedFormat('chronomap');
        setSavedFileSizeBytes(output.summary.compiledBytes);
        setHasSavedTimeline(true);

        // Update lightweight saved summary so Launch Hub stays in sync immediately
        const archive = ChronoMapBinaryArchive.fromBuffer(output.buffer);
        const summary = buildCachedTimelineSummary(
          output.summary.fileName,
          archive.buildSummaryIndex()
        );
        saveCachedTimelineSummary(summary);
        setSavedSummary(summary);

        pushToast(
          'success',
          `Compiled ${output.summary.daysCompiled.toLocaleString()} days`,
          output.summary.percentSmaller > 0
            ? `${Math.round(output.summary.percentSmaller)}% smaller · Ready to save or launch`
            : 'Pre-baked for zero-overhead 120Hz playback'
        );
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Unable to optimize timeline file.';
        if (msg !== 'Compilation cancelled.') {
          pushToast('error', 'ChronoBake optimization failed', msg);
        }
      }
    },
    [compileTimelineFile, handleLoadChronoMapFile, pushToast]
  );

  const handleUpgradeCachedTimeline = useCallback(async () => {
    if (isCompiling || isParsing || isRestoringCache) return;
    setShowLaunchHub(true);
    try {
      const record = await loadTimelineFromIndexedDB();
      if (!record) {
        pushToast(
          'info',
          'No cached timeline found',
          'Select a raw .json or .zip export to optimize with ChronoBake.'
        );
        return;
      }
      if (record.format === 'chronomap') {
        pushToast(
          'info',
          'Already optimized',
          `${record.fileName} is already compiled with ChronoBake.`
        );
        return;
      }
      await handleOptimizeRawFile(record.file);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Unable to upgrade cached timeline.';
      pushToast('error', 'Upgrade failed', msg);
    }
  }, [
    isCompiling,
    isParsing,
    isRestoringCache,
    handleOptimizeRawFile,
    pushToast,
  ]);

  const handleSaveChronoMapFile = useCallback(async () => {
    if (isExportingArchive) return;
    setIsExportingArchive(true);
    try {
      let buffer: ArrayBuffer | null = compiledArchiveResult?.buffer ?? null;
      let fileName =
        compiledArchiveResult?.summary.fileName ??
        cachedFileName ??
        'Timeline.chronomap';

      if (!buffer) {
        const record = await loadTimelineFromIndexedDB();
        if (record && record.format === 'chronomap') {
          buffer = await record.file.arrayBuffer();
          fileName = record.fileName;
        }
      }

      if (!buffer) {
        pushToast(
          'info',
          'No compiled archive ready',
          'Optimize a Timeline .json or .zip file first to export .chronomap.'
        );
        return;
      }

      const outcome = await exportChronoMapBinaryFile(buffer, fileName);
      if (outcome === 'filesystem') {
        pushToast('success', 'Saved to Downloads', fileName);
      } else if (outcome === 'shared') {
        pushToast('success', 'Shared .chronomap archive', fileName);
      } else if (outcome === 'downloaded') {
        pushToast('success', 'Downloaded .chronomap archive', fileName);
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Failed to save .chronomap file.';
      pushToast('error', 'Export failed', msg);
    } finally {
      setIsExportingArchive(false);
    }
  }, [compiledArchiveResult, cachedFileName, isExportingArchive, pushToast]);

  const handleOpenCompiledVisualizer = useCallback(async () => {
    if (!compiledArchiveResult) return;
    try {
      const result = await loadChronoMapArchive(
        compiledArchiveResult.buffer,
        compiledArchiveResult.summary.fileName
      );
      setCachedFileName(compiledArchiveResult.summary.fileName);
      setSavedFormat('chronomap');
      setSavedFileSizeBytes(compiledArchiveResult.summary.compiledBytes);
      await applyWorkerParseResult(result, false, {
        persistSummaryFileName: compiledArchiveResult.summary.fileName,
      });
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Unable to launch compiled visualizer.';
      pushToast('error', 'Visualizer launch failed', msg);
    }
  }, [compiledArchiveResult, loadChronoMapArchive, applyWorkerParseResult, pushToast]);

  const handleLaunchPragueDemo = useCallback(async () => {
    try {
      const demoJson = createPragueDemoTimelineJson();
      const result = await parseText(demoJson);
      setCachedFileName(null);
      await applyWorkerParseResult(result, true);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Unable to load Prague demo journey.';
      pushToast('error', 'Demo preview error', msg);
    }
  }, [parseText, applyWorkerParseResult, pushToast]);

  const handleSelectTrip = useCallback(
    (tripId: string, targetMode: TimelineViewMode) => {
      setViewMode(targetMode);
      void loadTripFromWorker(tripId, targetMode, true);
      setSidebarOpen(false);
    },
    [loadTripFromWorker]
  );

  const handleSelectMetroDay = useCallback(
    (dayId: string) => {
      setMetroMapOpen(false);
      if (spatialMode !== 'day') {
        setSpatialMode('day');
        setSelectedGlobePin(null);
      }
      const match = summaryIndex?.days.find(
        (d) =>
          d.id === dayId ||
          d.dateKey === dayId ||
          d.id === `day-${dayId}`
      );
      const targetId = match?.id ?? dayId;
      setViewMode('DAY');
      void loadTripFromWorker(targetId, 'DAY', true);
    },
    [spatialMode, summaryIndex, loadTripFromWorker]
  );

  const handleViewModeChange = useCallback(
    (nextMode: TimelineViewMode) => {
      setViewMode(nextMode);
      if (!summaryIndex) return;
      const meta = userDaysMetaRef.current;
      const list = (nextMode === 'DAY' ? summaryIndex.days : summaryIndex.journeys).filter(
        (it) => !isDayDeleted(meta, it)
      );
      if (list.length === 0) return;
      const matchSameDate = activeTrip
        ? list.find((item) => item.dateKey === activeTrip.dateKey)
        : undefined;
      const target = matchSameDate ?? list[0];
      void loadTripFromWorker(target.id, nextMode, false);
    },
    [summaryIndex, activeTrip, loadTripFromWorker]
  );

  const handleToggleHeatmap = useCallback(async () => {
    if (showHeatmap) {
      setShowHeatmap(false);
      return;
    }
    if (!heatmapGeoJson) {
      setIsLoadingHeatmap(true);
      try {
        const geo = await getHeatmap();
        setHeatmapGeoJson(geo);
        setShowHeatmap(true);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to build heatmap.';
        pushToast('error', 'Heatmap error', msg);
      } finally {
        setIsLoadingHeatmap(false);
      }
    } else {
      setShowHeatmap(true);
    }
  }, [showHeatmap, heatmapGeoJson, getHeatmap, pushToast]);

  const handleExportPostcard = useCallback(async () => {
    if (!activeTrip || isExportingPostcard || isRenderActive) return;
    const map = mapInstanceRef.current;
    if (!map) {
      pushToast('error', 'Map not ready', 'Wait for the map canvas to finish loading.');
      return;
    }

    setIsExportingPostcard(true);
    try {
      map.triggerRepaint();
      await new Promise<void>((resolve) => {
        window.requestAnimationFrame(() => resolve());
      });

      const outcome = await exportRoutePostcard({
        mapCanvas: map.getCanvas(),
        trip: activeTrip,
        units: effectiveSettings.units,
        accentTheme: effectiveSettings.accentTheme,
        isPro: true,
      });

      if (outcome === 'shared') {
        triggerSuccessPulse();
        playUiFeedback('success');
        pushToast('success', 'Route postcard shared', `${activeTrip.title} · 1080×1350`);
      } else if (outcome === 'downloaded') {
        triggerSuccessPulse();
        playUiFeedback('success');
        pushToast(
          'success',
          'Route postcard saved',
          `Saved chronomap-${activeTrip.dateKey}.png (1080×1350)`
        );
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Unable to capture map snapshot.';
      pushToast('error', 'Postcard export failed', msg);
    } finally {
      setIsExportingPostcard(false);
    }
  }, [
    activeTrip,
    isExportingPostcard,
    isRenderActive,
    effectiveSettings.units,
    effectiveSettings.accentTheme,
    pushToast,
  ]);

  // Revoke previous rendered video ObjectURL on cleanup / reset
  const revokeRenderResultUrl = useCallback((res: RenderExportResult | null) => {
    if (res?.objectUrl) {
      try {
        URL.revokeObjectURL(res.objectUrl);
      } catch {
        // Ignore revoke errors
      }
    }
  }, []);

  useEffect(() => {
    return () => {
      renderAbortRef.current?.abort();
    };
  }, []);

  const handleOpenRenderStudio = useCallback(() => {
    if (!activeTrip || isRenderActive) return;
    controller.pause();
    setSidebarOpen(false);
    setIsSettingsOpen(false);
    setIsStatsOpen(false);
    setRenderConfig((prev) => ({
      ...prev,
      enable3D: settings.enable3D,
      seasonOverride: settings.seasonOverride,
      seasonalDecorations: settings.seasonalDecorations,
      cameraRig:
        directorEnabled && directorKeyframes.length >= 2
          ? 'DIRECTOR_SPLINE'
          : prev.cameraRig === 'DIRECTOR_SPLINE' && directorKeyframes.length < 2
            ? 'DRONE_CHASE'
            : prev.cameraRig,
    }));
    setRenderStudioStage('CONFIG');
    setRenderStudioOpen(true);
  }, [
    activeTrip,
    isRenderActive,
    controller,
    settings.enable3D,
    settings.seasonOverride,
    settings.seasonalDecorations,
    directorEnabled,
    directorKeyframes.length,
  ]);

  const handleCloseRenderStudio = useCallback(() => {
    if (renderStudioStage === 'RENDERING') {
      renderAbortRef.current?.abort();
      return;
    }
    setRenderResult((prev) => {
      revokeRenderResultUrl(prev);
      return null;
    });
    setRenderDiagnostics(null);
    setRenderStudioStage('CONFIG');
    setRenderStudioOpen(false);
  }, [renderStudioStage, revokeRenderResultUrl]);

  const handleUpdateRenderConfig = useCallback(
    (patch: Partial<RenderStudioConfig>) => {
      setRenderConfig((prev) => ({ ...prev, ...patch }));
    },
    []
  );

  const handleCancelRender = useCallback(() => {
    renderAbortRef.current?.abort();
  }, []);

  const handleStartRender = useCallback(async () => {
    if (!activeTrip || isRenderActive) return;
    const handle = renderHandleRef.current;
    if (!handle) {
      pushToast('error', 'Map not ready', 'Wait for the map canvas to finish loading.');
      return;
    }

    const abortController = new AbortController();
    renderAbortRef.current = abortController;
    const initialProgress = controller.getSnapshot()?.progress ?? 0;

    setRenderResult((prev) => {
      revokeRenderResultUrl(prev);
      return null;
    });
    setRenderDiagnostics(null);
    setRenderStudioStage('RENDERING');
    setSidebarOpen(false);

    try {
      const exportResult = await runDeterministicRender({
        trip: activeTrip,
        config: renderConfig,
        renderHandle: handle,
        currentMapStyle: effectiveSettings.mapStyle,
        initialProgress,
        units: effectiveSettings.units,
        accentTheme: effectiveSettings.accentTheme,
        solarSync: effectiveSettings.solarSync,
        isPro: true,
        photoStacks: activeDayConfirmedStacks,
        directorKeyframes,
        useDirectorPath:
          directorKeyframes.length >= 2 &&
          (directorEnabled || renderConfig.cameraRig === 'DIRECTOR_SPLINE'),
        signal: abortController.signal,
        onDiagnostics: setRenderDiagnostics,
      });

      if (!exportResult) {
        setRenderStudioStage('CONFIG');
        pushToast('info', 'Render cancelled', 'Map view restored cleanly.');
        return;
      }

      setRenderResult(exportResult);
      setRenderStudioStage('EXPORT');
      triggerSuccessPulse();
      playUiFeedback('success');
      pushToast(
        'success',
        'Render complete',
        `${exportResult.width}×${exportResult.height} · ${exportResult.fps}fps · ${exportResult.codecLabel}`
      );
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Unable to complete Render Studio encoding.';
      setRenderStudioStage('CONFIG');
      pushToast('error', 'Render Studio failed', msg);
    } finally {
      renderAbortRef.current = null;
    }
  }, [
    activeTrip,
    isRenderActive,
    controller,
    renderConfig,
    effectiveSettings.mapStyle,
    effectiveSettings.units,
    effectiveSettings.accentTheme,
    effectiveSettings.solarSync,
    activeDayConfirmedStacks,
    directorKeyframes,
    directorEnabled,
    revokeRenderResultUrl,
    pushToast,
  ]);

  const handleSaveRenderedVideo = useCallback(() => {
    if (!renderResult) return;
    downloadRenderedVideo(renderResult);
    triggerSuccessPulse();
    pushToast('success', 'Video saved to device', renderResult.fileName);
  }, [renderResult, pushToast]);

  const handleShareRenderedVideo = useCallback(async () => {
    if (!renderResult || !activeTrip) return;
    try {
      const outcome = await shareRenderedVideo(renderResult, activeTrip.title);
      if (outcome === 'shared') {
        triggerSuccessPulse();
        pushToast('success', 'Video shared', renderResult.fileName);
      } else if (outcome === 'unsupported') {
        downloadRenderedVideo(renderResult);
        pushToast(
          'info',
          'Direct share unavailable — downloaded instead',
          renderResult.fileName
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to share video.';
      pushToast('error', 'Share failed', msg);
    }
  }, [renderResult, activeTrip, pushToast]);

  const handleResetRenderToConfig = useCallback(() => {
    setRenderResult((prev) => {
      revokeRenderResultUrl(prev);
      return null;
    });
    setRenderDiagnostics(null);
    setRenderStudioStage('CONFIG');
  }, [revokeRenderResultUrl]);

  const handleSelectCameraMode = useCallback((nextMode: CameraMode) => {
    if (nextMode === 'CHASE' || nextMode === 'DRONE') {
      lastFollowCameraModeRef.current = nextMode;
    }
    setCameraMode((prev) => {
      if (prev === nextMode) {
        setRecenterNonce((n) => n + 1);
      }
      return nextMode;
    });
  }, []);

  const handleRecenterCamera = useCallback(() => {
    const restoreMode = lastFollowCameraModeRef.current;
    setCameraMode(restoreMode);
    setRecenterNonce((n) => n + 1);
  }, []);

  const handleTogglePlay = useCallback(() => {
    unlockAudioContext();
    const willPlay = !(controller.getSnapshot()?.isPlaying ?? false);
    controller.togglePlay();
    playUiFeedback(willPlay ? 'play' : 'pause');
  }, [controller]);

  const handleSeekProgress = useCallback(
    (progress: number) => {
      controller.seekToProgress(progress);
    },
    [controller]
  );

  const handleSeekStoryProgress = useCallback(
    (storyProgress: number) => {
      controller.seekToStoryProgress(storyProgress);
    },
    [controller]
  );

  const handleStepSegment = useCallback(
    (delta: -1 | 1) => {
      controller.stepSegment(delta);
    },
    [controller]
  );

  const handleStepTrip = useCallback(
    (delta: -1 | 1) => {
      if (!summaryIndex || !selectedTripId) return;
      const meta = userDaysMetaRef.current;
      const list = (viewMode === 'DAY' ? summaryIndex.days : summaryIndex.journeys).filter(
        (it) => !isDayDeleted(meta, it)
      );
      if (list.length <= 1) return;
      const curIdx = list.findIndex((item) => item.id === selectedTripId);
      if (curIdx === -1) return;
      const nextIdx = curIdx - delta;
      if (nextIdx < 0 || nextIdx >= list.length) {
        pushToast(
          'info',
          delta > 0 ? 'Already at latest entry' : 'Already at earliest entry'
        );
        return;
      }
      const nextItem = list[nextIdx];
      void loadTripFromWorker(nextItem.id, viewMode, false);
    },
    [summaryIndex, selectedTripId, viewMode, loadTripFromWorker, pushToast]
  );

  const handleSelectSpeed = useCallback(
    (preset: SpeedPreset) => {
      controller.setSpeedPreset(preset);
    },
    [controller]
  );

  const handleToggleLoop = useCallback(() => {
    const snap = controller.getSnapshot();
    controller.setLoop(!(snap?.loop ?? false));
  }, [controller]);

  const handleMapError = useCallback(
    (message: string) => {
      pushToast('info', 'Map rendering notice', message);
    },
    [pushToast]
  );

  const handleOpenLaunchHub = useCallback(() => {
    controller.pause();
    setSwarmPlaying(false);
    setSwarmFocusedDayId(null);
    setSpatialMode('day');
    setSelectedGlobePin(null);
    setOrbitalDiveRequest(null);
    setSidebarOpen(false);
    setShowLaunchHub(true);
  }, [controller]);

  // Reset spatial mode caches when a different timeline dataset is loaded
  useEffect(() => {
    setSpatialMode('day');
    setCityVeinsNetwork(null);
    setCityVeinsTimeframe('all');
    setCityVeinsModeFilter('all');
    setGlobeAtlas(null);
    setSelectedGlobePin(null);
    setOrbitalDiveRequest(null);
    setStagedSwarm(null);
    setSwarmFocusedDayId(null);
    setSwarmCustomDayIds([]);
    setSwarmPreset('week');
    setSplitEraLeftNet(null);
    setSplitEraRightNet(null);
    setSplitLeftYear(null);
    setSplitRightYear(null);
    setSplitRightDayId(null);
    setSplitRightTrip(null);
  }, [summaryIndex]);

  // Lazy Life Constellation & Geodesic Arc Atlas builder (runs in Web Worker once per dataset)
  const requestGlobeAtlas = useCallback(() => {
    if (!summaryIndex) return;
    const seq = ++globeAtlasFetchSeqRef.current;
    setGlobeAtlasLoading(true);
    void getGlobeAtlas(userDaysMetaRef.current.placeNicknames)
      .then((atlas) => {
        if (seq !== globeAtlasFetchSeqRef.current) return;
        if (atlas) {
          setGlobeAtlas(atlas);
        }
      })
      .catch((err) => {
        if (seq !== globeAtlasFetchSeqRef.current) return;
        const msg =
          err instanceof Error
            ? err.message
            : 'Unable to chart Earth Globe constellation.';
        pushToast('error', 'Globe Atlas error', msg);
      })
      .finally(() => {
        if (seq === globeAtlasFetchSeqRef.current) {
          setGlobeAtlasLoading(false);
        }
      });
  }, [summaryIndex, getGlobeAtlas, pushToast]);

  // Lazy City Veins aggregation in Web Worker ONLY while City Veins is active
  useEffect(() => {
    if (!cityVeinsActive || !summaryIndex) return;
    let cancelled = false;
    const seq = ++cityVeinsFetchSeqRef.current;
    setCityVeinsLoading(true);

    void getCityVeins(cityVeinsTimeframe, cityVeinsModeFilter)
      .then((network) => {
        if (cancelled || seq !== cityVeinsFetchSeqRef.current) return;
        if (network) {
          setCityVeinsNetwork(network);
        }
      })
      .catch((err) => {
        if (cancelled || seq !== cityVeinsFetchSeqRef.current) return;
        const msg =
          err instanceof Error
            ? err.message
            : 'Unable to compute City Veins network.';
        pushToast('error', 'City Veins error', msg);
      })
      .finally(() => {
        if (!cancelled && seq === cityVeinsFetchSeqRef.current) {
          setCityVeinsLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    cityVeinsActive,
    summaryIndex,
    cityVeinsTimeframe,
    cityVeinsModeFilter,
    getCityVeins,
    pushToast,
  ]);

  // Battery-smart 24-hour heartbeat clock loop (24 seconds = full 00:00 -> 24:00 cycle)
  useEffect(() => {
    if (
      !cityVeinsActive ||
      cityVeinsPlaybackMode !== 'heartbeat_24h' ||
      !cityVeinsPlaying ||
      showLaunchHub
    ) {
      return;
    }

    let rafId: number | null = null;
    let lastPerf = performance.now();
    let lastCommit = lastPerf;
    let accumHours = 0;

    const tick = (now: number) => {
      if (document.visibilityState === 'visible') {
        const dtSec = Math.min(0.1, Math.max(0, (now - lastPerf) * 0.001));
        accumHours += dtSec; // 1.0 hour/sec => ~24s per full day cycle
        if (now - lastCommit >= 50 && accumHours > 0) {
          const delta = accumHours;
          accumHours = 0;
          lastCommit = now;
          setCityVeinsHeartbeatHour((prev) => (prev + delta) % 24);
        }
      }
      lastPerf = now;
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [
    cityVeinsActive,
    cityVeinsPlaybackMode,
    cityVeinsPlaying,
    showLaunchHub,
  ]);

  const handleEnterCityVeins = useCallback(() => {
    if (!summaryIndex) {
      pushToast('info', 'Load a timeline first', 'Import a Google Timeline or launch the Prague demo.');
      return;
    }
    controller.pause();
    setShowHeatmap(false);
    setSidebarOpen(false);
    setVisualsSheetOpen(false);
    setToolsSheetOpen(false);
    setSelectedGlobePin(null);
    setOrbitalDiveRequest(null);
    setSwarmPlaying(false);
    setSwarmFocusedDayId(null);
    setCityVeinsPlaying(true);
    setSpatialMode('veins');
  }, [controller, summaryIndex, pushToast]);

  const handleExitCityVeins = useCallback(() => {
    setSpatialMode('day');
  }, []);

  const handleToggleCityVeins = useCallback(() => {
    if (cityVeinsActive) {
      handleExitCityVeins();
    } else {
      handleEnterCityVeins();
    }
  }, [cityVeinsActive, handleEnterCityVeins, handleExitCityVeins]);

  // v4.3.0: Mutually exclusive 3D Earth Globe mode & 2-Phase Orbital Dive handlers
  const handleEnterGlobeMode = useCallback(() => {
    controller.pause();
    setCinemaMode(false);
    setShowHeatmap(false);
    setSidebarOpen(false);
    setVisualsSheetOpen(false);
    setToolsSheetOpen(false);
    setSelectedGlobePin(null);
    setOrbitalDiveRequest(null);
    setSwarmPlaying(false);
    setSwarmFocusedDayId(null);
    setGlobeAutoSpin(true);
    setSpatialMode('globe');
    if (summaryIndex && !globeAtlas) {
      requestGlobeAtlas();
    }
  }, [controller, summaryIndex, globeAtlas, requestGlobeAtlas]);

  const handleExitGlobeMode = useCallback(() => {
    setSelectedGlobePin(null);
    setOrbitalDiveRequest(null);
    setSpatialMode('day');
  }, []);

  const handleToggleGlobeMode = useCallback(() => {
    if (globeModeActive) {
      handleExitGlobeMode();
    } else {
      handleEnterGlobeMode();
    }
  }, [globeModeActive, handleEnterGlobeMode, handleExitGlobeMode]);

  const handlePauseGlobeAutoSpin = useCallback(() => {
    setGlobeAutoSpin(false);
  }, []);

  const handleDiveToCurrentDay = useCallback(() => {
    if (!activeTrip) {
      handleExitGlobeMode();
      return;
    }
    setSelectedGlobePin(null);
    setGlobeAutoSpin(false);
    const seq = ++orbitalDiveSeqRef.current;
    setOrbitalDiveRequest({ seq, trip: activeTrip, autoPlay: false });
  }, [activeTrip, handleExitGlobeMode]);

  const handleDiveToDay = useCallback(
    async (dayId: string, autoPlay: boolean) => {
      setSelectedGlobePin(null);
      setGlobeAutoSpin(false);

      let targetTrip: Trip | null =
        activeTrip && activeTrip.id === dayId ? activeTrip : null;

      if (!targetTrip) {
        const reqSeq = ++tripFetchSeqRef.current;
        setIsLoadingTrip(true);
        try {
          const loaded = await getTrip(dayId, 'DAY');
          if (reqSeq !== tripFetchSeqRef.current || !loaded) return;
          const resolvedTitle = resolveDayTitle(userDaysMetaRef.current, {
            ...loaded,
            viewMode: 'DAY',
          });
          targetTrip =
            resolvedTitle === loaded.title
              ? loaded
              : { ...loaded, title: resolvedTitle };
          setViewMode('DAY');
          setActiveTrip(targetTrip);
          setSelectedTripId(targetTrip.id);
          setAutoPlayOnReady(false);
          controller.loadTrip(targetTrip, false);
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Unable to load day for dive.';
          pushToast('error', 'Orbital Dive failed', msg);
          return;
        } finally {
          if (reqSeq === tripFetchSeqRef.current) {
            setIsLoadingTrip(false);
          }
        }
      }

      if (!targetTrip) return;
      const seq = ++orbitalDiveSeqRef.current;
      setOrbitalDiveRequest({ seq, trip: targetTrip, autoPlay });
    },
    [activeTrip, getTrip, controller, pushToast]
  );

  const handleOrbitalDiveComplete = useCallback(
    (info: { tripId: string; autoPlay: boolean }) => {
      setOrbitalDiveRequest(null);
      setSelectedGlobePin(null);
      setSpatialMode('day');
      setCameraMode('CHASE');
      triggerSuccessPulse();
      if (info.autoPlay) {
        controller.play();
      }
    },
    [controller]
  );

  const handleOrbitalDiveCancel = useCallback(() => {
    setOrbitalDiveRequest(null);
    setSpatialMode('day');
    setCameraMode('FREE');
  }, []);

  // v4.5.0: Visible recorded days pool for Multi-Day Time Swarm & Live Split-Screen Wipe
  const visibleDays = useMemo(() => {
    if (!summaryIndex) return [];
    return summaryIndex.days.filter((d) => !isDayDeleted(userDaysMeta, d));
  }, [summaryIndex, userDaysMeta]);

  const swarmSelectedDays = useMemo(
    () =>
      getSwarmPresetDays(
        visibleDays,
        activeTrip?.id ?? selectedTripId,
        swarmPreset,
        swarmCustomDayIds
      ),
    [visibleDays, activeTrip?.id, selectedTripId, swarmPreset, swarmCustomDayIds]
  );

  const swarmSelectedDayIds = useMemo(
    () => swarmSelectedDays.map((d) => d.id),
    [swarmSelectedDays]
  );
  const swarmSelectedIdsKey = swarmSelectedDayIds.join('|');

  // Lazy-stage 2–7 selected trips for Multi-Day Time Swarm ONLY while `'swarm'` is active
  useEffect(() => {
    if (!swarmModeActive || !summaryIndex) return;
    if (swarmSelectedDayIds.length === 0) {
      setStagedSwarm(null);
      return;
    }

    let cancelled = false;
    const seq = ++swarmStageSeqRef.current;
    setSwarmLoading(true);

    void Promise.all(
      swarmSelectedDayIds.map((id) =>
        activeTrip && activeTrip.id === id
          ? Promise.resolve(activeTrip)
          : getTrip(id, 'DAY')
      )
    )
      .then((loaded) => {
        if (cancelled || seq !== swarmStageSeqRef.current) return;
        const validTrips = loaded.filter((t): t is Trip => Boolean(t));
        if (validTrips.length === 0) {
          setStagedSwarm(null);
          return;
        }
        const staged = stageTimeSwarm(validTrips);
        setStagedSwarm(staged);
        setSwarmClockSec(staged.activeStartSec);
        setSwarmFocusedDayId(null);
      })
      .catch((err) => {
        if (cancelled || seq !== swarmStageSeqRef.current) return;
        const msg =
          err instanceof Error
            ? err.message
            : 'Unable to stage Multi-Day Time Swarm.';
        pushToast('error', 'Time Swarm error', msg);
      })
      .finally(() => {
        if (!cancelled && seq === swarmStageSeqRef.current) {
          setSwarmLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [swarmModeActive, summaryIndex, swarmSelectedIdsKey, activeTrip, getTrip, pushToast]);

  const handleEnterSwarmMode = useCallback(() => {
    if (!summaryIndex || visibleDays.length === 0) {
      pushToast(
        'info',
        'Load a timeline first',
        'Import a Google Timeline or launch the Prague demo.'
      );
      return;
    }
    controller.pause();
    setCinemaMode(false);
    setShowHeatmap(false);
    setSidebarOpen(false);
    setVisualsSheetOpen(false);
    setToolsSheetOpen(false);
    setSelectedGlobePin(null);
    setOrbitalDiveRequest(null);
    setSwarmFocusedDayId(null);
    setSwarmPlaying(true);
    setSpatialMode('swarm');
  }, [controller, summaryIndex, visibleDays.length, pushToast]);

  const handleExitSwarmMode = useCallback(() => {
    setSwarmPlaying(false);
    setSwarmFocusedDayId(null);
    setSpatialMode('day');
  }, []);

  const handleSwarmClockTick = useCallback(
    (clockSec: number, movingDayIds: string[]) => {
      setSwarmClockSec(clockSec);
      setSwarmMovingDayIds(new Set(movingDayIds));
    },
    []
  );

  const handleScrubSwarmClock = useCallback((clockSec: number) => {
    setSwarmClockSec(clockSec);
    const seq = ++swarmSeekSeqRef.current;
    setSwarmSeekRequest({ seq, clockSec });
  }, []);

  const handleToggleSwarmFocusDay = useCallback((dayId: string) => {
    setSwarmFocusedDayId((prev) => (prev === dayId ? null : dayId));
  }, []);

  const handleClearSwarmFocus = useCallback(() => {
    setSwarmFocusedDayId(null);
  }, []);

  const handleApplyCustomSwarmDays = useCallback((dayIds: string[]) => {
    setSwarmCustomDayIds(dayIds);
    setSwarmPreset('custom');
  }, []);

  // v4.5.0: Live Split-Screen Wipe Era resolution & lazy comparisons
  const splitEraResolution = useMemo(
    () => resolveSplitEras(visibleDays, splitLeftYear, splitRightYear),
    [visibleDays, splitLeftYear, splitRightYear]
  );

  // Lazily build Left & Right Era arterial GeoJSONs via memoized cityVeinsBuilder ONLY in Split Eras mode
  useEffect(() => {
    if (!splitModeActive || splitCompareMode !== 'eras' || !summaryIndex) return;

    let cancelled = false;
    const seq = ++splitEraFetchSeqRef.current;
    setSplitErasLoading(true);

    const leftEra = splitEraResolution.leftEra;
    const rightEra = splitEraResolution.rightEra;

    void Promise.all([
      getCityVeins(leftEra.timeframe, 'all', leftEra.dateRange),
      getCityVeins(rightEra.timeframe, 'all', rightEra.dateRange),
    ])
      .then(([leftNet, rightNet]) => {
        if (cancelled || seq !== splitEraFetchSeqRef.current) return;
        setSplitEraLeftNet(leftNet);
        setSplitEraRightNet(rightNet);
        setSplitFitSeq((s) => s + 1);
      })
      .catch((err) => {
        if (cancelled || seq !== splitEraFetchSeqRef.current) return;
        const msg =
          err instanceof Error
            ? err.message
            : 'Unable to load Era comparison routes.';
        pushToast('error', 'Split Eras error', msg);
      })
      .finally(() => {
        if (!cancelled && seq === splitEraFetchSeqRef.current) {
          setSplitErasLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    splitModeActive,
    splitCompareMode,
    summaryIndex,
    splitEraResolution.leftEra.id,
    splitEraResolution.rightEra.id,
    splitEraResolution.leftEra.timeframe,
    splitEraResolution.rightEra.timeframe,
    getCityVeins,
    pushToast,
  ]);

  // Lazily load Right comparison day ONLY in Split Days mode
  useEffect(() => {
    if (!splitModeActive || splitCompareMode !== 'days' || !summaryIndex) return;

    const targetId =
      splitRightDayId ??
      pickDefaultRightDay(visibleDays, activeTrip?.id)?.id ??
      null;
    if (!targetId) {
      setSplitRightTrip(null);
      return;
    }
    if (splitRightDayId !== targetId) {
      setSplitRightDayId(targetId);
    }

    let cancelled = false;
    const seq = ++splitDayFetchSeqRef.current;
    setSplitRightDayLoading(true);

    const loader =
      activeTrip && activeTrip.id === targetId
        ? Promise.resolve(activeTrip)
        : getTrip(targetId, 'DAY');

    void loader
      .then((loaded) => {
        if (cancelled || seq !== splitDayFetchSeqRef.current) return;
        setSplitRightTrip(loaded);
        setSplitFitSeq((s) => s + 1);
      })
      .catch(() => {
        if (!cancelled && seq === splitDayFetchSeqRef.current) {
          setSplitRightTrip(null);
        }
      })
      .finally(() => {
        if (!cancelled && seq === splitDayFetchSeqRef.current) {
          setSplitRightDayLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    splitModeActive,
    splitCompareMode,
    summaryIndex,
    splitRightDayId,
    visibleDays,
    activeTrip,
    getTrip,
  ]);

  const handleEnterSplitMode = useCallback(() => {
    if (!summaryIndex) {
      pushToast(
        'info',
        'Load a timeline first',
        'Import a Google Timeline or launch the Prague demo.'
      );
      return;
    }
    controller.pause();
    setCinemaMode(false);
    setShowHeatmap(false);
    setSidebarOpen(false);
    setVisualsSheetOpen(false);
    setToolsSheetOpen(false);
    setSelectedGlobePin(null);
    setOrbitalDiveRequest(null);
    setSwarmPlaying(false);
    setSwarmFocusedDayId(null);

    const curStyle = effectiveSettings.mapStyle;
    setSplitLeftStyle(curStyle);
    setSplitRightStyle(getDefaultContrastingStyle(curStyle));
    setSplitPct(SPLIT_DEFAULT_PCT);
    setSplitCompareMode('styles');
    setSplitFitSeq((s) => s + 1);
    setSpatialMode('split');
  }, [controller, summaryIndex, effectiveSettings.mapStyle, pushToast]);

  const handleExitSplitMode = useCallback(() => {
    setSpatialMode('day');
  }, []);

  const handleSwapSplitStyles = useCallback(() => {
    setSplitLeftStyle(splitRightStyle);
    setSplitRightStyle(splitLeftStyle);
  }, [splitLeftStyle, splitRightStyle]);

  const handleRecenterSplit = useCallback(() => {
    setSplitPct(SPLIT_DEFAULT_PCT);
  }, []);

  const splitActiveDayGeoJsonLeft = useMemo(
    () => buildSplitDayRouteGeoJson(activeTrip, SPLIT_LEFT_DAY_COLOR),
    [activeTrip]
  );

  const splitRightDayGeoJson = useMemo(
    () => buildSplitDayRouteGeoJson(splitRightTrip, SPLIT_RIGHT_DAY_COLOR),
    [splitRightTrip]
  );

  const splitLeftGeoJson = useMemo<GeoJSON.FeatureCollection>(() => {
    if (!splitModeActive) return { type: 'FeatureCollection', features: [] };
    if (splitCompareMode === 'eras') {
      return (
        splitEraLeftNet?.edgesGeoJson ?? {
          type: 'FeatureCollection',
          features: [],
        }
      );
    }
    return splitActiveDayGeoJsonLeft;
  }, [
    splitModeActive,
    splitCompareMode,
    splitEraLeftNet,
    splitActiveDayGeoJsonLeft,
  ]);

  const splitRightGeoJson = useMemo<GeoJSON.FeatureCollection>(() => {
    if (!splitModeActive) return { type: 'FeatureCollection', features: [] };
    if (splitCompareMode === 'eras') {
      return (
        splitEraRightNet?.edgesGeoJson ?? {
          type: 'FeatureCollection',
          features: [],
        }
      );
    }
    if (splitCompareMode === 'days') {
      return splitRightDayGeoJson;
    }
    return splitActiveDayGeoJsonLeft;
  }, [
    splitModeActive,
    splitCompareMode,
    splitEraRightNet,
    splitRightDayGeoJson,
    splitActiveDayGeoJsonLeft,
  ]);

  const splitFitBounds = useMemo<[[number, number], [number, number]] | null>(() => {
    if (!splitModeActive) return null;
    if (splitCompareMode === 'eras') {
      return combineBounds(
        splitEraLeftNet?.coreBounds,
        splitEraRightNet?.coreBounds
      );
    }
    if (splitCompareMode === 'days') {
      return combineBounds(activeTrip?.bounds, splitRightTrip?.bounds);
    }
    return activeTrip?.bounds ?? null;
  }, [
    splitModeActive,
    splitCompareMode,
    splitEraLeftNet?.coreBounds,
    splitEraRightNet?.coreBounds,
    activeTrip?.bounds,
    splitRightTrip?.bounds,
  ]);

  const splitOverlayBadges = useMemo(() => {
    if (splitCompareMode === 'eras') {
      const l = splitEraResolution.leftEra;
      const r = splitEraResolution.rightEra;
      return {
        leftLabel: `${l.label} · ${l.dayCount}d · ${formatDistance(
          l.totalDistanceM,
          effectiveSettings.units
        )}`,
        rightLabel: `${r.label} · ${r.dayCount}d · ${formatDistance(
          r.totalDistanceM,
          effectiveSettings.units
        )}`,
        leftDot: undefined as string | undefined,
        rightDot: undefined as string | undefined,
      };
    }
    if (splitCompareMode === 'days') {
      return {
        leftLabel: activeTrip
          ? `${formatSwarmDayChip(activeTrip.dateKey)} · ${formatDistance(
              activeTrip.distanceM,
              effectiveSettings.units
            )}`
          : 'Left Day',
        rightLabel: splitRightTrip
          ? `${formatSwarmDayChip(splitRightTrip.dateKey)} · ${formatDistance(
              splitRightTrip.distanceM,
              effectiveSettings.units
            )}`
          : 'Right Day',
        leftDot: SPLIT_LEFT_DAY_COLOR,
        rightDot: SPLIT_RIGHT_DAY_COLOR,
      };
    }
    return {
      leftLabel: `Left: ${getMapStyleDisplayName(splitLeftStyle)}`,
      rightLabel: `Right: ${getMapStyleDisplayName(splitRightStyle)}`,
      leftDot: undefined as string | undefined,
      rightDot: undefined as string | undefined,
    };
  }, [
    splitCompareMode,
    splitEraResolution,
    activeTrip,
    splitRightTrip,
    splitLeftStyle,
    splitRightStyle,
    effectiveSettings.units,
  ]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (showLaunchHub) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.code === 'Escape') {
        if (visualsSheetOpen) {
          e.preventDefault();
          setVisualsSheetOpen(false);
          return;
        }
        if (toolsSheetOpen) {
          e.preventDefault();
          setToolsSheetOpen(false);
          return;
        }
        if (lightboxStack) {
          e.preventDefault();
          setLightboxStack(null);
          return;
        }
        if (isPhotoModalOpen && !isImportingPhotos) {
          e.preventDefault();
          setIsPhotoModalOpen(false);
          return;
        }
        if (renderStudioOpen && renderStudioStage !== 'RENDERING') {
          e.preventDefault();
          handleCloseRenderStudio();
          return;
        }
        if (cinemaMode) {
          e.preventDefault();
          exitCinemaMode(false);
          return;
        }
        if (cityVeinsActive) {
          e.preventDefault();
          handleExitCityVeins();
          return;
        }
        if (globeModeActive) {
          e.preventDefault();
          if (selectedGlobePin) {
            setSelectedGlobePin(null);
          } else {
            handleExitGlobeMode();
          }
          return;
        }
        if (swarmModeActive) {
          e.preventDefault();
          handleExitSwarmMode();
          return;
        }
        if (splitModeActive) {
          e.preventDefault();
          handleExitSplitMode();
          return;
        }
      }

      if (cityVeinsActive && e.code === 'Space') {
        e.preventDefault();
        setCityVeinsPlaying((p) => !p);
        return;
      }

      if (globeModeActive && e.code === 'Space') {
        e.preventDefault();
        setGlobeAutoSpin((s) => !s);
        return;
      }

      if (swarmModeActive && e.code === 'Space') {
        e.preventDefault();
        setSwarmPlaying((p) => !p);
        return;
      }

      if (
        !activeTrip ||
        cityVeinsActive ||
        globeModeActive ||
        swarmModeActive ||
        splitModeActive ||
        renderStudioOpen ||
        isPhotoModalOpen ||
        lightboxStack ||
        visualsSheetOpen ||
        toolsSheetOpen
      ) {
        return;
      }

      if (e.code === 'Space') {
        e.preventDefault();
        if (cinemaMode) {
          handleCinemaPlayPause();
        } else {
          controller.togglePlay();
        }
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        controller.stepSegment(-1);
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        controller.stepSegment(1);
      } else if (e.key.toLowerCase() === 'c') {
        setCameraMode((prev) =>
          prev === 'CHASE'
            ? 'DRONE'
            : prev === 'DRONE'
              ? 'OVERVIEW'
              : prev === 'OVERVIEW'
                ? 'FREE'
                : 'CHASE'
        );
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    showLaunchHub,
    visualsSheetOpen,
    toolsSheetOpen,
    lightboxStack,
    isPhotoModalOpen,
    isImportingPhotos,
    renderStudioOpen,
    renderStudioStage,
    handleCloseRenderStudio,
    controller,
    activeTrip,
    cinemaMode,
    exitCinemaMode,
    handleCinemaPlayPause,
    cityVeinsActive,
    handleExitCityVeins,
    globeModeActive,
    selectedGlobePin,
    handleExitGlobeMode,
    swarmModeActive,
    handleExitSwarmMode,
    splitModeActive,
    handleExitSplitMode,
  ]);

  // Subtle 3-second playback auto-dim for top-right action buttons
  useEffect(() => {
    const isActivelyPlaying =
      Boolean(frame?.isPlaying) &&
      !showLaunchHub &&
      !sidebarOpen &&
      !visualsSheetOpen &&
      !toolsSheetOpen &&
      !isSettingsOpen &&
      !isStatsOpen &&
      !renderStudioOpen &&
      !yearInMotionOpen &&
      !printStudioOpen &&
      !metroMapOpen &&
      !isPhotoModalOpen;

    if (!isActivelyPlaying) {
      setControlsDimmed(false);
      return;
    }

    let timerId: number | null = window.setTimeout(() => {
      setControlsDimmed(true);
    }, 3000);

    const resetDim = () => {
      setControlsDimmed(false);
      if (timerId !== null) window.clearTimeout(timerId);
      timerId = window.setTimeout(() => {
        setControlsDimmed(true);
      }, 3000);
    };

    window.addEventListener('pointerdown', resetDim, { passive: true });
    window.addEventListener('keydown', resetDim, { passive: true });

    return () => {
      if (timerId !== null) window.clearTimeout(timerId);
      window.removeEventListener('pointerdown', resetDim);
      window.removeEventListener('keydown', resetDim);
    };
  }, [
    frame?.isPlaying,
    showLaunchHub,
    sidebarOpen,
    visualsSheetOpen,
    toolsSheetOpen,
    isSettingsOpen,
    isStatsOpen,
    renderStudioOpen,
    yearInMotionOpen,
    printStudioOpen,
    metroMapOpen,
    isPhotoModalOpen,
  ]);

  const handleToolsMenuAction = useCallback(
    (action: ToolsMenuActionId) => {
      switch (action) {
        case 'EARTH_GLOBE':
          handleEnterGlobeMode();
          break;
        case 'CITY_VEINS':
          handleEnterCityVeins();
          break;
        case 'TIME_SWARM':
          handleEnterSwarmMode();
          break;
        case 'SPLIT_WIPE':
          handleEnterSplitMode();
          break;
        case 'LIFE_METRO_MAP':
          handleOpenMetroMap();
          break;
        case 'RENDER_STUDIO':
          handleOpenRenderStudio();
          break;
        case 'YEAR_IN_MOTION':
          handleOpenYearInMotion();
          break;
        case 'PRINT_STUDIO':
          handleOpenPrintStudio();
          break;
        case 'STATS':
          handleOpenStatsModal();
          break;
        case 'SETTINGS':
          setIsSettingsOpen(true);
          break;
        case 'CINEMA_MODE':
          enterCinemaMode();
          break;
        case 'PHOTOS':
          handleOpenPhotoImport();
          break;
        case 'POSTCARD':
          void handleExportPostcard();
          break;
        case 'LAUNCH_HUB':
          handleOpenLaunchHub();
          break;
      }
    },
    [
      handleEnterGlobeMode,
      handleOpenRenderStudio,
      handleEnterCityVeins,
      handleEnterSwarmMode,
      handleEnterSplitMode,
      handleOpenMetroMap,
      handleOpenYearInMotion,
      handleOpenPrintStudio,
      handleOpenStatsModal,
      enterCinemaMode,
      handleOpenPhotoImport,
      handleExportPostcard,
      handleOpenLaunchHub,
    ]
  );

  const hudHidden = cinemaMode || isRenderActive || showLaunchHub;

  const isRenderConfigOpen = renderStudioOpen && renderStudioStage === 'CONFIG';
  const activeSeasonOverride = isRenderConfigOpen
    ? renderConfig.seasonOverride
    : effectiveSettings.seasonOverride;
  const activeSeasonalEnabled = isRenderConfigOpen
    ? renderConfig.seasonalDecorations
    : effectiveSettings.seasonalDecorations;
  const liveTimestampMs =
    frame?.currentTimeMs ?? activeTrip?.startTimeMs ?? Date.now();
  const liveLat = frame?.lat ?? activeTrip?.waypoints[0]?.lat ?? 50;
  const liveLng = frame?.lng ?? activeTrip?.waypoints[0]?.lng ?? 14.4;
  const liveSeason = computeSeasonState(
    liveTimestampMs,
    liveLat,
    activeSeasonOverride
  );
  const effectiveSolarTimestampMs =
    effectiveSettings.mapStyle === 'DYNAMIC' && solarPreviewHour !== null
      ? buildPreviewSunTimestampMs(liveTimestampMs, liveLng, solarPreviewHour)
      : liveTimestampMs;
  const liveSolar = computeSolarState(liveLat, liveLng, effectiveSolarTimestampMs);
  const liveLocalSolarHour = useMemo(() => {
    const d = new Date(liveTimestampMs);
    const utcHours = d.getUTCHours() + d.getUTCMinutes() / 60;
    const localHours = (utcHours + liveLng / 15 + 24) % 24;
    return Number(localHours.toFixed(1));
  }, [liveTimestampMs, liveLng]);

  const liveUtcHour = useMemo(() => {
    const now = new Date();
    return Number((now.getUTCHours() + now.getUTCMinutes() / 60).toFixed(1));
  }, [globeModeActive, globeSolarUtcHour]);

  const currentDayCompactLabel = useMemo(() => {
    if (!activeTrip) return undefined;
    const parts = activeTrip.dateKey.split('-');
    if (parts.length !== 3) return activeTrip.dateKey;
    const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    return Number.isNaN(d.getTime())
      ? activeTrip.dateKey
      : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }, [activeTrip]);

  // Sync Dynamic Ambient Soundscape with active playback, speed & solar phase
  useEffect(() => {
    const canPlayLiveAudio =
      Boolean(frame?.isPlaying) &&
      !showLaunchHub &&
      !isRenderActive &&
      !yearInMotionOpen &&
      !printStudioOpen;

    updateAmbientSoundscape({
      isPlaying: canPlayLiveAudio,
      speedKmh: frame?.speedKmh ?? 0,
      solarElevationDeg: liveSolar.elevationDeg,
    });
  }, [
    frame?.isPlaying,
    frame?.speedKmh,
    liveSolar.elevationDeg,
    showLaunchHub,
    isRenderActive,
    yearInMotionOpen,
    printStudioOpen,
  ]);

  // Strict 20Hz (`50ms`) zero-allocation control-rate Spatial Foley DSP driver
  useEffect(() => {
    const muteLivePlayback =
      showLaunchHub ||
      isRenderActive ||
      yearInMotionOpen ||
      printStudioOpen;

    if (muteLivePlayback) {
      if (!isRenderActive && !yearInMotionOpen) {
        updateSpatialFoleyTelemetry({
          isPlaying: false,
          speedKmh: 0,
          mode: 'STILL',
          force: true,
        });
      }
      return;
    }

    return controller.subscribeControlRate((ctrlFrame) => {
      updateSpatialFoleyTelemetry({
        isPlaying: ctrlFrame.isPlaying,
        speedKmh: ctrlFrame.speedKmh,
        effectiveMultiplier: ctrlFrame.effectiveMultiplier,
        mode: ctrlFrame.mode,
        activitySubtype: ctrlFrame.activitySubtype,
        isSubway: ctrlFrame.isSubway,
        signedCurvatureDeg: ctrlFrame.signedCurvatureDeg,
        accelMps2: ctrlFrame.accelMps2,
        brakeIntensity: ctrlFrame.brakeIntensity,
      });
    });
  }, [
    controller,
    showLaunchHub,
    isRenderActive,
    yearInMotionOpen,
    printStudioOpen,
  ]);

  return (
    <main className="relative w-screen h-screen overflow-hidden bg-[#090A0C] text-[#F4F5F7]">
      {/* Full-Viewport WebGL Map */}
      <MapCanvas
        controller={controller}
        trip={activeTrip}
        autoPlayOnReady={autoPlayOnReady}
        cameraMode={cameraMode}
        recenterNonce={recenterNonce}
        onCameraModeChange={setCameraMode}
        sidebarOpen={sidebarOpen && !hudHidden}
        settings={effectiveSettings}
        isPro={true}
        showHeatmap={showHeatmap}
        heatmapGeoJson={heatmapGeoJson}
        nicknames={nicknames}
        placeCategories={placeCategories}
        geocodeCache={geocodeCache}
        onSavePlaceCustomization={handleSaveNickname}
        photoStacks={activeDayConfirmedStacks}
        onSelectPhotoStack={handleOpenPhotoLightbox}
        cinemaMode={cinemaMode}
        mapInstanceRef={mapInstanceRef}
        renderHandleRef={renderHandleRef}
        cropGuide={
          isRenderConfigOpen
            ? {
                aspectRatio: renderConfig.aspectRatio,
                resolution: renderConfig.resolution,
              }
            : null
        }
        onMapSingleTap={handleMapSingleTap}
        onMapDoubleTap={handleCinemaPlayPause}
        onStagingChange={setStaging}
        onMapError={handleMapError}
        ghostMode={ghostMode}
        directorEnabled={directorEnabled}
        directorKeyframes={directorKeyframes}
        onDirectorManualOverride={handleDirectorManualOverride}
        solarPreviewHour={
          effectiveSettings.mapStyle === 'DYNAMIC' ? solarPreviewHour : null
        }
        cityVeinsActive={cityVeinsActive}
        cityVeinsNetwork={cityVeinsNetwork}
        cityVeinsPlaybackMode={cityVeinsPlaybackMode}
        cityVeinsPlaying={cityVeinsPlaying}
        cityVeinsHeartbeatHour={cityVeinsHeartbeatHour}
        globeModeActive={globeModeActive}
        globeAtlas={globeAtlas}
        globeAutoSpin={globeAutoSpin}
        onPauseGlobeAutoSpin={handlePauseGlobeAutoSpin}
        globeSolarUtcHour={globeSolarUtcHour}
        selectedGlobePin={selectedGlobePin}
        onSelectGlobePin={setSelectedGlobePin}
        onRequestGlobeAtlas={requestGlobeAtlas}
        orbitalDiveRequest={orbitalDiveRequest}
        onOrbitalDiveComplete={handleOrbitalDiveComplete}
        onOrbitalDiveCancel={handleOrbitalDiveCancel}
        swarmActive={swarmModeActive}
        stagedSwarm={stagedSwarm}
        swarmPlaying={swarmPlaying}
        swarmSpeedPreset={swarmSpeedPreset}
        swarmSeekRequest={swarmSeekRequest}
        swarmFocusedDayId={swarmFocusedDayId}
        onClearSwarmFocus={handleClearSwarmFocus}
        onSwarmClockTick={handleSwarmClockTick}
        splitActive={splitModeActive}
        splitCompareMode={splitCompareMode}
        splitLeftStyleOverride={
          splitModeActive && splitCompareMode === 'styles'
            ? splitLeftStyle
            : null
        }
        splitLeftGeoJson={splitLeftGeoJson}
        splitFitBounds={splitFitBounds}
        splitFitSeq={splitFitSeq}
      />

      {/* Lazy-Mounted 120fps Live Split-Screen Wipe Overlay (Unmounts & calls compareMap.remove() when inactive) */}
      {splitModeActive && !hudHidden && !renderStudioOpen && (
        <SplitWipeOverlay
          primaryMap={mapInstanceRef.current}
          compareMode={splitCompareMode}
          rightStyle={
            splitCompareMode === 'styles'
              ? splitRightStyle
              : effectiveSettings.mapStyle
          }
          rightGeoJson={splitRightGeoJson}
          enable3D={effectiveSettings.enable3D}
          building3dMinZoom={effectiveSettings.building3dMinZoom}
          solarElevationDeg={liveSolar.elevationDeg}
          solarAzimuthDeg={liveSolar.azimuthDeg}
          nightIntensity={effectiveSettings.graphics.nightIntensity}
          splitPct={splitPct}
          onCommitSplitPct={(pct) => setSplitPct(clampSplitPct(pct))}
          leftBadgeLabel={splitOverlayBadges.leftLabel}
          rightBadgeLabel={splitOverlayBadges.rightLabel}
          leftDotColor={splitOverlayBadges.leftDot}
          rightDotColor={splitOverlayBadges.rightDot}
        />
      )}

      {/* Volumetric Valley Mist & Drifting Cloud Shadows Overlay */}
      <AtmosphereOverlay
        mapStyle={effectiveSettings.mapStyle}
        enable3D={effectiveSettings.enable3D}
        season={liveSeason.season}
        solar={liveSolar}
        enabled={
          Boolean(activeTrip) &&
          !globeModeActive &&
          !swarmModeActive &&
          !splitModeActive &&
          !showLaunchHub &&
          !isRenderActive &&
          effectiveSettings.graphics.volumetricMist
        }
        intensity={effectiveSettings.graphics.mistIntensity}
      />

      {/* 60fps Hemisphere-Aware Seasonal Atmospheric Particles Overlay */}
      <SeasonalParticles
        season={liveSeason.season}
        solarElevationDeg={liveSolar.elevationDeg}
        density={effectiveSettings.graphics.particleDensity}
        enabled={
          Boolean(activeTrip) &&
          !globeModeActive &&
          !swarmModeActive &&
          !splitModeActive &&
          !showLaunchHub &&
          !isRenderActive &&
          activeSeasonalEnabled
        }
      />

      {/* Peripheral Diorama Lens Vignette (zero backdrop-filter blur) */}
      {!cinemaMode &&
        !showLaunchHub &&
        !isRenderActive &&
        effectiveSettings.graphics.tiltShiftVignette && (
          <>
            <div
              className="fixed top-0 left-0 right-0 h-14 sm:h-16 z-10 pointer-events-none tilt-shift-top"
              aria-hidden="true"
            />
            <div
              className="fixed bottom-0 left-0 right-0 h-16 sm:h-20 z-10 pointer-events-none tilt-shift-bottom"
              aria-hidden="true"
            />
          </>
        )}

      {/* Editorial Launch Hub + ChronoBake Timeline Optimizer Studio */}
      {showLaunchHub && (
        <LaunchScreen
          accentTheme={effectiveSettings.accentTheme}
          units={effectiveSettings.units}
          hasSavedTimeline={hasSavedTimeline}
          savedFormat={savedFormat}
          savedFileName={cachedFileName}
          savedSummary={savedSummary}
          savedFileSizeBytes={savedFileSizeBytes}
          hasActiveSession={Boolean(activeTrip)}
          isParsing={isParsing}
          isRestoringCache={isRestoringCache}
          parseProgress={parseProgress}
          parseStage={parseStage}
          isCompiling={isCompiling}
          compileProgress={compileProgress}
          compileSummary={compiledArchiveResult?.summary ?? null}
          isExportingArchive={isExportingArchive}
          onResumeSaved={() => void handleResumeSavedTimeline()}
          onOptimizeRawFile={(file) => void handleOptimizeRawFile(file)}
          onLoadChronoMapFile={(file) => void handleLoadChronoMapFile(file)}
          onUpgradeCachedTimeline={() => void handleUpgradeCachedTimeline()}
          onCancelCompile={cancelCompile}
          onSaveChronoMapFile={() => void handleSaveChronoMapFile()}
          onOpenCompiledVisualizer={() => void handleOpenCompiledVisualizer()}
          onResetStudio={clearCompiledResult}
          onLaunchPragueDemo={() => void handleLaunchPragueDemo()}
          onCancelParse={cancelParse}
          onReturnToMap={
            activeTrip ? () => setShowLaunchHub(false) : undefined
          }
        />
      )}

      {/* Director's Cinema Mode Overlay */}
      <CinemaOverlay
        active={cinemaMode && !showLaunchHub}
        trip={activeTrip}
        frame={frame}
        accentTheme={effectiveSettings.accentTheme}
        solarSync={effectiveSettings.solarSync}
        pulseIcon={cinemaPulseIcon}
        onExit={() => exitCinemaMode(false)}
        onTogglePlay={handleCinemaPlayPause}
        onScrubProgress={handleSeekProgress}
      />

      {/* Deterministic Render Studio Modal */}
      <RenderStudioModal
        isOpen={renderStudioOpen}
        stage={renderStudioStage}
        trip={activeTrip}
        accentTheme={settings.accentTheme}
        config={renderConfig}
        diagnostics={renderDiagnostics}
        result={renderResult}
        onUpdateConfig={handleUpdateRenderConfig}
        onStartRender={() => void handleStartRender()}
        onCancelRender={handleCancelRender}
        onSaveVideo={handleSaveRenderedVideo}
        onShareVideo={() => void handleShareRenderedVideo()}
        onResetToConfig={handleResetRenderToConfig}
        onClose={handleCloseRenderStudio}
        directorKeyframes={directorKeyframes}
        directorEnabled={directorEnabled}
        onToggleDirector={handleToggleDirector}
        onAddKeyframe={handleAddKeyframe}
        onAutoDirector={handleAutoDirector}
        onDeleteKeyframe={handleDeleteKeyframe}
        onJumpToKeyframe={handleJumpToKeyframe}
      />

      {/* Ultra-Clean 3-Element Top Bar */}
      <header
        className={`fixed top-0 left-0 right-0 z-20 px-3 sm:px-4 pointer-events-none safe-top-hud transition-opacity duration-300 ${
          hudHidden ? 'opacity-0 pointer-events-none' : 'opacity-100'
        }`}
      >
        <TelemetryHUD
          trip={activeTrip}
          frame={frame}
          units={effectiveSettings.units}
          ghostMode={ghostMode}
          staging={staging}
          controlsDimmed={controlsDimmed}
          visualsOpen={visualsSheetOpen}
          toolsOpen={toolsSheetOpen}
          cityVeinsActive={cityVeinsActive}
          globeModeActive={globeModeActive}
          swarmModeActive={swarmModeActive}
          swarmDayCount={stagedSwarm?.members.length ?? swarmSelectedDays.length}
          splitModeActive={splitModeActive}
          splitModeLabel={SPLIT_MODE_LABELS[splitCompareMode]}
          onOpenDaySelector={() => {
            if (globeModeActive) {
              handleExitGlobeMode();
            } else if (cityVeinsActive) {
              handleExitCityVeins();
            } else if (swarmModeActive) {
              handleExitSwarmMode();
            } else if (splitModeActive) {
              handleExitSplitMode();
            } else {
              setSidebarOpen(true);
            }
          }}
          onOpenVisuals={() => {
            setToolsSheetOpen(false);
            setVisualsSheetOpen(true);
          }}
          onOpenTools={() => {
            setVisualsSheetOpen(false);
            setToolsSheetOpen(true);
          }}
        />

        {/* Optional Live 4Hz Performance Telemetry Pill (beneath top-left Journey Pill) */}
        <PerformanceHUD
          enabled={
            effectiveSettings.graphics.performanceOverlay &&
            !hudHidden &&
            !showLaunchHub &&
            !isRenderActive
          }
          mapInstanceRef={mapInstanceRef}
          enable3D={effectiveSettings.enable3D}
          building3dMinZoom={effectiveSettings.building3dMinZoom}
        />

        {/* Quiet contextual dismiss chip ONLY when All-Time Heatmap is active */}
        {showHeatmap && !hudHidden && (
          <div className="mt-2 flex justify-start">
            <button
              type="button"
              onClick={() => setShowHeatmap(false)}
              className="pointer-events-auto inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[8px] instrument-surface text-[12px] font-medium text-[#F4F5F7] hover:bg-[#181B20] transition-colors"
              title="Turn off all-time heatmap"
            >
              <Flame className="w-3.5 h-3.5 text-rose-400" strokeWidth={1.5} />
              <span>Heatmap</span>
              <X className="w-3.5 h-3.5 text-[#9CA3AF]" strokeWidth={1.5} />
            </button>
          </div>
        )}
      </header>

      {/* Progressive-Disclosure Map Visuals Half-Sheet */}
      <MapVisualsSheet
        isOpen={visualsSheetOpen && !hudHidden}
        onClose={() => setVisualsSheetOpen(false)}
        settings={effectiveSettings}
        onUpdateSettings={handleUpdateSettings}
        cameraMode={cameraMode}
        onSelectCameraMode={handleSelectCameraMode}
        hasActiveTrip={Boolean(activeTrip)}
        corridorMatch={corridorMatch}
        ghostMode={ghostMode}
        onSelectGhostMode={handleSelectGhostMode}
        solarPreviewHour={solarPreviewHour}
        onChangeSolarPreviewHour={setSolarPreviewHour}
        liveSolarHour={liveLocalSolarHour}
        liveSolarPhase={liveSolar.phase}
        cityVeinsActive={cityVeinsActive}
        onToggleCityVeins={handleToggleCityVeins}
        globeModeActive={globeModeActive}
        onToggleGlobeMode={handleToggleGlobeMode}
        hasTimelineData={Boolean(summaryIndex)}
      />

      {/* Progressive-Disclosure Studio & Tools Action Sheet */}
      <ToolsMenuSheet
        isOpen={toolsSheetOpen && !hudHidden}
        onClose={() => setToolsSheetOpen(false)}
        hasActiveTrip={Boolean(activeTrip)}
        pendingPhotoCount={pendingPhotoCount}
        isExportingPostcard={isExportingPostcard}
        onSelectAction={handleToolsMenuAction}
      />

      {/* Reworked 120Hz Virtualized Full-Width Day / Journey Selector */}
      {!hudHidden && (
        <TripSidebar
          isOpen={sidebarOpen}
          onToggleOpen={() => setSidebarOpen((v) => !v)}
          index={summaryIndex}
          viewMode={viewMode}
          onViewModeChange={handleViewModeChange}
          selectedTripId={selectedTripId}
          onSelectTrip={handleSelectTrip}
          onGetTripPreview={getTripPreview}
          isLoadingTrip={isLoadingTrip}
          onFileSelected={(file) => {
            if (file.name.toLowerCase().endsWith('.chronomap')) {
              void handleLoadChronoMapFile(file);
            } else {
              setShowLaunchHub(true);
              void handleOptimizeRawFile(file);
            }
          }}
          onLoadSample={() => void handleLaunchPragueDemo()}
          isParsing={isParsing}
          parseProgress={parseProgress}
          parseStage={parseStage}
          onCancelParse={cancelParse}
          units={effectiveSettings.units}
          accentTheme={effectiveSettings.accentTheme}
          seasonOverride={effectiveSettings.seasonOverride}
          userDaysMeta={userDaysMeta}
          onToggleFavorite={handleToggleFavorite}
          onRenameDay={handleRenameDay}
          onDeleteDay={handleDeleteDay}
          geocodeCache={geocodeCache}
          cachedFileName={cachedFileName}
          isRestoringCache={isRestoringCache}
          photoPins={allPhotoPins}
          dayCoverPhotoIds={dayCoverPhotoIds}
          pendingPhotoCount={pendingPhotoCount}
          onOpenPhotoImport={handleOpenPhotoImport}
          onSelectPhotoStack={handleOpenPhotoLightbox}
        />
      )}

      {/* Glass-Cockpit Avionics Heading Tape & Live Terrain Cross-Section HUD */}
      <CockpitHUD
        controller={controller}
        trip={activeTrip}
        frame={frame}
        units={effectiveSettings.units}
        accentTheme={effectiveSettings.accentTheme}
        sidebarOpen={sidebarOpen}
        visible={
          effectiveSettings.graphics.cockpitHud &&
          !cityVeinsActive &&
          !globeModeActive &&
          !swarmModeActive &&
          !splitModeActive &&
          !hudHidden &&
          !renderStudioOpen
        }
      />

      {/* Minimal 3D Earth Globe & Life Constellation Dock (Replaces PlaybackDock ONLY in 'globe' mode) */}
      {!hudHidden && !renderStudioOpen && globeModeActive && (
        <GlobeAtlasDock
          atlas={globeAtlas}
          isLoading={globeAtlasLoading}
          units={effectiveSettings.units}
          autoSpin={globeAutoSpin}
          onToggleAutoSpin={() => setGlobeAutoSpin((s) => !s)}
          solarUtcHour={globeSolarUtcHour}
          liveUtcHour={liveUtcHour}
          onChangeSolarUtcHour={setGlobeSolarUtcHour}
          selectedPin={selectedGlobePin}
          onClearSelectedPin={() => setSelectedGlobePin(null)}
          hasActiveTrip={Boolean(activeTrip)}
          currentDayLabel={currentDayCompactLabel}
          onDiveToCurrentDay={handleDiveToCurrentDay}
          onDiveToDay={(dayId, autoPlay) => void handleDiveToDay(dayId, autoPlay)}
          onExit={handleExitGlobeMode}
          sidebarOpen={sidebarOpen}
        />
      )}

      {/* Minimal, Tactile City Veins Dock (Replaces PlaybackDock ONLY while City Veins is active) */}
      {!hudHidden && !renderStudioOpen && cityVeinsActive && (
        <CityVeinsDock
          network={cityVeinsNetwork}
          isLoading={cityVeinsLoading}
          timeframe={cityVeinsTimeframe}
          onChangeTimeframe={setCityVeinsTimeframe}
          modeFilter={cityVeinsModeFilter}
          onChangeModeFilter={setCityVeinsModeFilter}
          playbackMode={cityVeinsPlaybackMode}
          onChangePlaybackMode={setCityVeinsPlaybackMode}
          isPlaying={cityVeinsPlaying}
          onTogglePlay={() => setCityVeinsPlaying((p) => !p)}
          heartbeatHour={cityVeinsHeartbeatHour}
          onScrubHeartbeatHour={setCityVeinsHeartbeatHour}
          onExit={handleExitCityVeins}
          sidebarOpen={sidebarOpen}
        />
      )}

      {/* Minimal Multi-Day Time Swarm Dock (Replaces PlaybackDock ONLY in 'swarm' mode) */}
      {!hudHidden && !renderStudioOpen && swarmModeActive && (
        <TimeSwarmDock
          stagedSwarm={stagedSwarm}
          isLoading={swarmLoading}
          allDays={visibleDays}
          preset={swarmPreset}
          selectedDayIds={swarmSelectedDayIds}
          onSelectPreset={(p) => setSwarmPreset(p)}
          onApplyCustomDays={handleApplyCustomSwarmDays}
          clockSec={swarmClockSec}
          movingDayIds={swarmMovingDayIds}
          isPlaying={swarmPlaying}
          onTogglePlay={() => setSwarmPlaying((p) => !p)}
          onScrubClockSec={handleScrubSwarmClock}
          speedPreset={swarmSpeedPreset}
          onSelectSpeedPreset={setSwarmSpeedPreset}
          focusedDayId={swarmFocusedDayId}
          onToggleFocusDay={handleToggleSwarmFocusDay}
          units={effectiveSettings.units}
          onExit={handleExitSwarmMode}
          sidebarOpen={sidebarOpen}
        />
      )}

      {/* Minimal Live Split-Screen Wipe Dock (Replaces PlaybackDock ONLY in 'split' mode) */}
      {!hudHidden && !renderStudioOpen && splitModeActive && (
        <SplitWipeDock
          compareMode={splitCompareMode}
          onChangeCompareMode={(m) => {
            setSplitCompareMode(m);
            setSplitFitSeq((s) => s + 1);
          }}
          leftStyle={splitLeftStyle}
          rightStyle={splitRightStyle}
          onChangeLeftStyle={setSplitLeftStyle}
          onChangeRightStyle={setSplitRightStyle}
          onSwapStyles={handleSwapSplitStyles}
          eraResolution={splitEraResolution}
          erasLoading={splitErasLoading}
          onSelectLeftYear={setSplitLeftYear}
          onSelectRightYear={setSplitRightYear}
          allDays={visibleDays}
          leftDay={activeTrip}
          rightDay={splitRightTrip}
          rightDayLoading={splitRightDayLoading}
          onSelectRightDayId={setSplitRightDayId}
          onRecenterSplit={handleRecenterSplit}
          units={effectiveSettings.units}
          onExit={handleExitSplitMode}
          sidebarOpen={sidebarOpen}
        />
      )}

      {/* Calm, Focused Bottom Media Playback Dock */}
      {!hudHidden &&
        !renderStudioOpen &&
        !cityVeinsActive &&
        !globeModeActive &&
        !swarmModeActive &&
        !splitModeActive && (
        <PlaybackDock
          trip={activeTrip}
          frame={frame}
          sidebarOpen={sidebarOpen}
          units={effectiveSettings.units}
          accentTheme={effectiveSettings.accentTheme}
          onTogglePlay={handleTogglePlay}
          onSeekProgress={handleSeekProgress}
          onSeekStoryProgress={handleSeekStoryProgress}
          onStepSegment={handleStepSegment}
          onStepTrip={handleStepTrip}
          onSelectSpeed={handleSelectSpeed}
          smartPacing={settings.smartPacing}
          onToggleSmartPacing={() =>
            handleUpdateSettings({ smartPacing: !settings.smartPacing })
          }
          timelineScaleMode={settings.timelineScaleMode ?? 'story'}
          onChangeTimelineScaleMode={(mode) =>
            handleUpdateSettings({ timelineScaleMode: mode })
          }
          onToggleLoop={handleToggleLoop}
          isDetachedCamera={cameraMode === 'FREE'}
          onRecenterCamera={handleRecenterCamera}
          directorEnabled={directorEnabled}
          directorKeyframes={directorKeyframes}
          onToggleDirector={handleToggleDirector}
          onAddKeyframe={handleAddKeyframe}
          onAutoDirector={handleAutoDirector}
          onUpdateKeyframeAngle={handleUpdateKeyframeAngle}
          onToggleKeyframeOrbit={handleToggleKeyframeOrbit}
          onDeleteKeyframe={handleDeleteKeyframe}
          onJumpToKeyframe={handleJumpToKeyframe}
        />
      )}

      {/* Settings Modal (General + Graphics + Sounds Tabs) */}
      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        settings={settings}
        onUpdateSettings={handleUpdateSettings}
        deletedDayCount={userDaysMeta.deletedDayIds.length}
        onRestoreDeletedDays={handleRestoreDeletedDays}
        savedFileName={cachedFileName}
        savedFormat={savedFormat}
        savedFileSizeBytes={savedFileSizeBytes}
        hasCompiledArchiveReady={Boolean(compiledArchiveResult)}
        isExportingArchive={isExportingArchive}
        onOpenOptimizerStudio={() => {
          clearCompiledResult();
          setShowLaunchHub(true);
        }}
        onUpgradeCachedTimeline={() => void handleUpgradeCachedTimeline()}
        onExportChronoMapArchive={() => void handleSaveChronoMapFile()}
      />

      {/* Lifetime Stats & All-Time Heatmap Modal */}
      <StatsModal
        isOpen={isStatsOpen}
        onClose={() => setIsStatsOpen(false)}
        stats={summaryIndex?.lifetimeStats ?? null}
        units={effectiveSettings.units}
        accentTheme={effectiveSettings.accentTheme}
        showHeatmap={showHeatmap}
        isLoadingHeatmap={isLoadingHeatmap}
        onToggleHeatmap={() => void handleToggleHeatmap()}
        nicknames={nicknames}
        geocodeCache={geocodeCache}
        onSaveNickname={handleSaveNickname}
        onOpenYearInMotion={handleOpenYearInMotion}
        onOpenPrintStudio={handleOpenPrintStudio}
        onOpenMetroMap={handleOpenMetroMap}
      />

      {/* Personal Metro Map & Weekly Spatial Rhythm Studio (v4.4.0) */}
      <MetroMapModal
        isOpen={metroMapOpen}
        onClose={() => setMetroMapOpen(false)}
        units={effectiveSettings.units}
        customPlaces={metroCustomPlaces}
        datasetVersion={metroDatasetVersion}
        getMetroMap={getMetroMap}
        onSelectDay={handleSelectMetroDay}
        onNotify={pushToast}
      />

      {/* Year-in-Motion 60s Hyperlapse Montage Modal */}
      <YearInMotionModal
        isOpen={yearInMotionOpen}
        onClose={() => setYearInMotionOpen(false)}
        index={summaryIndex}
        favoriteDayIds={userDaysMeta.favoriteDayIds}
        units={effectiveSettings.units}
        accentTheme={effectiveSettings.accentTheme}
        mapStyle={effectiveSettings.mapStyle}
        getTrip={getTrip}
        onNotify={pushToast}
      />

      {/* 4K Cartographic Print Studio Modal */}
      <PrintStudioModal
        isOpen={printStudioOpen}
        onClose={() => setPrintStudioOpen(false)}
        activeTrip={activeTrip}
        index={summaryIndex}
        units={effectiveSettings.units}
        accentTheme={effectiveSettings.accentTheme}
        getTrip={getTrip}
        onNotify={pushToast}
      />

      {/* Google Takeout Photo Co-Import & Burst-Moment Triage Modal */}
      <PhotoImportModal
        isOpen={isPhotoModalOpen}
        onClose={() => setIsPhotoModalOpen(false)}
        accentTheme={effectiveSettings.accentTheme}
        hasTimelineLoaded={Boolean(summaryIndex)}
        activeDayId={activeTrip?.dateKey ?? null}
        allPins={allPhotoPins}
        dayCoverPhotoIds={dayCoverPhotoIds}
        isImporting={isImportingPhotos}
        importProgress={photoImportProgress}
        lastSummary={lastPhotoImportSummary}
        onImportTakeoutZip={(file, inc) =>
          void handleImportTakeoutZip(file, inc)
        }
        onImportPhotoFiles={(files, inc) =>
          void handleImportPhotoFiles(files, inc)
        }
        onCancelImport={cancelPhotoImport}
        onUpdateStatus={handleUpdatePhotoStatus}
        onSetDayCover={(dayId, pinId) => void handleSetDayCover(dayId, pinId)}
        onJumpToPhoto={(pin) => void handleJumpToPhoto(pin)}
      />

      {/* 3D Photo Memory Burst Gallery Lightbox */}
      <PhotoMemoryLightbox
        stack={lightboxStack}
        accentTheme={effectiveSettings.accentTheme}
        dayCoverPhotoIds={dayCoverPhotoIds}
        onClose={() => setLightboxStack(null)}
        onSetDayCover={(dayId, pinId) => void handleSetDayCover(dayId, pinId)}
        onUpdateStatus={handleUpdatePhotoStatus}
        onSeekToPhoto={(pin) => void handleJumpToPhoto(pin)}
      />

      {/* Toast Notifications */}
      <ToastNotification toasts={toasts} onDismiss={dismissToast} />
    </main>
  );
}
