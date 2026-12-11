import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type maplibregl from 'maplibre-gl';
import {
  Box,
  Boxes,
  Camera,
  ChevronRight,
  Clapperboard,
  Compass,
  Crosshair,
  Eye,
  Flame,
  Hand,
  Home,
  Image as ImageIcon,
  Layers,
  Loader2,
  Moon,
  Navigation2,
  Radar,
  Satellite,
  Settings,
  Sun,
  SunMoon,
  Video,
  X,
} from 'lucide-react';
import { AtmosphereOverlay } from './components/AtmosphereOverlay';
import { CinemaOverlay } from './components/CinemaOverlay';
import { CockpitHUD } from './components/CockpitHUD';
import { LaunchScreen } from './components/LaunchScreen';
import { MapCanvas } from './components/MapCanvas';
import { PaywallModal } from './components/PaywallModal';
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
import { StatsModal } from './components/StatsModal';
import { TelemetryHUD } from './components/TelemetryHUD';
import { ToastNotification } from './components/ToastNotification';
import { TripSidebar } from './components/TripSidebar';
import { YearInMotionModal } from './components/YearInMotionModal';
import { createPragueDemoTimelineJson } from './data/pragueDemo';
import { AnimationController } from './engine/animationController';
import {
  DEFAULT_ORBIT_DEG_PER_SEC,
  FREE_MAX_KEYFRAMES,
  generateAutoDirectorKeyframes,
  normalizeBearingDeg,
} from './engine/keyframeSpline';
import {
  createDefaultRenderConfig,
  downloadRenderedVideo,
  runDeterministicRender,
  shareRenderedVideo,
} from './engine/renderEngine';
import type {
  AppSettings,
  CachedTimelineSummary,
  CameraKeyframe,
  CameraMode,
  CorridorMatchResult,
  CorridorStagingState,
  GhostMode,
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
  SpeedPreset,
  TelemetryFrame,
  TimelineSummaryIndex,
  TimelineViewMode,
  ToastMessage,
  Trip,
  TripSummary,
  UserDaysMetadata,
} from './types/timeline';
import {
  isProCameraMode,
  isProMapStyle,
  sanitizeSettingsForEntitlement,
  useEntitlements,
  type ProFeatureId,
  type ProPlanId,
} from './utils/entitlements';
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
import { ACCENT_THEMES, loadSettings, saveSettings } from './utils/settings';
import { computeSolarState } from './utils/solar';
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

  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isStatsOpen, setIsStatsOpen] = useState(false);
  const [yearInMotionOpen, setYearInMotionOpen] = useState(false);
  const [printStudioOpen, setPrintStudioOpen] = useState(false);

  // Free vs Pro Entitlements & Paywall state (v2.1.0)
  const {
    entitlement,
    isPro,
    isBusy: isBillingBusy,
    billingError,
    purchasePlan,
    restorePurchases,
    clearError: clearBillingError,
  } = useEntitlements();
  const [paywallOpen, setPaywallOpen] = useState(false);
  const [paywallFeature, setPaywallFeature] = useState<ProFeatureId | null>(null);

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
    () => sanitizeSettingsForEntitlement(settings, isPro),
    [settings, isPro]
  );
  const effectiveCameraMode: CameraMode =
    !isPro && cameraMode === 'DRONE' ? 'CHASE' : cameraMode;

  const accent = ACCENT_THEMES[effectiveSettings.accentTheme];
  const nicknames = userDaysMeta.placeNicknames;
  const placeCategories = userDaysMeta.placeCategories ?? {};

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
    setSoundSettings(effectiveSettings.sounds, isPro);
  }, [effectiveSettings.sounds, isPro]);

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

  const handleOpenPaywall = useCallback(
    (feature: ProFeatureId | null = null) => {
      clearBillingError();
      controller.pause();
      setPaywallFeature(feature);
      setPaywallOpen(true);
    },
    [clearBillingError, controller]
  );

  const handlePurchasePlan = useCallback(
    async (planId: ProPlanId) => {
      const res = await purchasePlan(planId);
      if (res.ok) {
        triggerSuccessPulse();
        setPaywallOpen(false);
        setPaywallFeature(null);
        pushToast(
          'success',
          'Welcome to ChronoMap Pro',
          'All cinema, 4-Season 3D, satellite, and Render Studio engines are unlocked.'
        );
      } else if (res.error) {
        pushToast('info', 'Google Play Billing', res.error);
      }
    },
    [purchasePlan, pushToast]
  );

  const handleRestorePurchases = useCallback(async () => {
    const res = await restorePurchases();
    if (res.restored) {
      triggerSuccessPulse();
      setPaywallOpen(false);
      setPaywallFeature(null);
      pushToast(
        'success',
        'ChronoMap Pro restored',
        'Your active Google Play subscription has been verified.'
      );
    } else if (res.error) {
      pushToast('info', 'Restore Purchases', res.error);
    } else {
      pushToast(
        'info',
        'No active subscription found',
        'No previous ChronoMap Pro purchase was found on this Google Play account.'
      );
    }
  }, [restorePurchases, pushToast]);

  const handleOpenStatsModal = useCallback(() => {
    if (!isPro) {
      handleOpenPaywall('lifetime_stats');
      return;
    }
    setIsStatsOpen(true);
  }, [isPro, handleOpenPaywall]);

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
    setPrintStudioOpen(true);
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
      paywallOpen
    ) {
      return;
    }
    if (!isPro) {
      handleOpenPaywall('cinema_mode');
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
    paywallOpen,
    isPro,
    handleOpenPaywall,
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
      isPhotoModalOpen ||
      lightboxStack !== null ||
      paywallOpen ||
      showLaunchHub
    ) {
      return;
    }
    if (cinemaMode) {
      exitCinemaMode(false);
    } else if (activeTrip && isPro) {
      enterCinemaMode();
    }
  }, [
    renderStudioOpen,
    isSettingsOpen,
    isStatsOpen,
    yearInMotionOpen,
    printStudioOpen,
    isPhotoModalOpen,
    lightboxStack,
    paywallOpen,
    showLaunchHub,
    cinemaMode,
    activeTrip,
    isPro,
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

  // Keep AnimationController ghost LUT synced with active GhostMode & Pro entitlement
  useEffect(() => {
    const table = selectGhostTableForMode(corridorMatch, ghostMode, isPro);
    controller.setGhostTable(table);
  }, [corridorMatch, ghostMode, isPro, controller]);

  const handleSelectGhostMode = useCallback(
    (nextMode: GhostMode) => {
      if (!isPro && (nextMode === 'BEST' || nextMode === 'PREV')) {
        handleOpenPaywall('ghost_racing_pro');
        return;
      }
      setGhostMode(nextMode);
      triggerOvertakePulse();
    },
    [isPro, handleOpenPaywall]
  );

  const handleToggleSpaceTimeCube = useCallback(() => {
    if (!isPro) {
      handleOpenPaywall('space_time_cube');
      return;
    }
    const nextCube = !settings.graphics.spaceTimeCube;
    handleUpdateSettings({
      enable3D: nextCube ? true : settings.enable3D,
      graphics: {
        ...settings.graphics,
        spaceTimeCube: nextCube,
      },
    });
    triggerOvertakePulse();
  }, [isPro, handleOpenPaywall, settings.graphics, settings.enable3D, handleUpdateSettings]);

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
    if (!isPro && directorKeyframes.length >= FREE_MAX_KEYFRAMES) {
      handleOpenPaywall('director_keyframes_pro');
      return;
    }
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
  }, [
    activeTrip,
    isPro,
    directorKeyframes.length,
    handleOpenPaywall,
    controller,
    effectiveSettings.enable3D,
    cameraMode,
  ]);

  const handleAutoDirector = useCallback(() => {
    if (!activeTrip) return;
    if (!isPro) {
      handleOpenPaywall('director_keyframes_pro');
      return;
    }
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
  }, [
    activeTrip,
    isPro,
    handleOpenPaywall,
    effectiveSettings.enable3D,
    cameraMode,
    pushToast,
  ]);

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
    if (!isPro) {
      handleOpenPaywall('lifetime_stats');
      return;
    }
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
  }, [isPro, handleOpenPaywall, showHeatmap, heatmapGeoJson, getHeatmap, pushToast]);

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
        isPro,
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
    isPro,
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
    if (!isPro) {
      handleOpenPaywall('render_studio');
      return;
    }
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
    isPro,
    handleOpenPaywall,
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
        isPro,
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
    isPro,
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

  const handleSelectCameraMode = useCallback(
    (nextMode: CameraMode) => {
      if (!isPro && isProCameraMode(nextMode)) {
        handleOpenPaywall('drone_camera');
        return;
      }
      setCameraMode((prev) => {
        if (prev === nextMode) {
          setRecenterNonce((n) => n + 1);
        }
        return nextMode;
      });
    },
    [isPro, handleOpenPaywall]
  );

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
    setSidebarOpen(false);
    setShowLaunchHub(true);
  }, [controller]);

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
        if (paywallOpen && !isBillingBusy) {
          e.preventDefault();
          setPaywallOpen(false);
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
      }

      if (
        !activeTrip ||
        renderStudioOpen ||
        isPhotoModalOpen ||
        lightboxStack ||
        paywallOpen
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
            ? isPro
              ? 'DRONE'
              : 'OVERVIEW'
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
    paywallOpen,
    isBillingBusy,
    isPro,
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
  ]);

  const totalBadgeCount = summaryIndex
    ? (viewMode === 'DAY' ? summaryIndex.days : summaryIndex.journeys).filter(
        (it) => !isDayDeleted(userDaysMeta, it)
      ).length
    : 0;

  const mapStyles: {
    id: MapStyleId;
    label: string;
    title: string;
    icon: JSX.Element;
  }[] = [
    {
      id: 'DARK',
      label: 'Night',
      title: 'Night (Carto Dark Matter)',
      icon: <Moon className="w-3.5 h-3.5" />,
    },
    {
      id: 'DAYLIGHT',
      label: 'Day',
      title: 'Day (OpenFreeMap Daylight)',
      icon: <Sun className="w-3.5 h-3.5" />,
    },
    {
      id: 'SATELLITE',
      label: 'Sat',
      title: 'Satellite Hybrid (Esri Imagery)',
      icon: <Satellite className="w-3.5 h-3.5" />,
    },
    {
      id: 'DYNAMIC',
      label: 'Dynamic',
      title: 'Dynamic (Full-Scene Solar Day/Night Cycle)',
      icon: <SunMoon className="w-3.5 h-3.5" />,
    },
    {
      id: 'clay',
      label: 'Clay',
      title: 'Clay Maquette (Museum Architectural Plaster Model)',
      icon: <Layers className="w-3.5 h-3.5" />,
    },
    {
      id: 'lidar',
      label: 'LiDAR',
      title: 'LiDAR Scan (Obsidian Cyan Telemetry & Ground Sonar)',
      icon: <Radar className="w-3.5 h-3.5" />,
    },
  ];

  const cameraItems: {
    id: CameraMode;
    label: string;
    title: string;
    icon: JSX.Element;
  }[] = [
    {
      id: 'CHASE',
      label: 'Chase',
      title: 'Cinematic Chase camera',
      icon: <Navigation2 className="w-3.5 h-3.5" />,
    },
    {
      id: 'DRONE',
      label: 'Drone',
      title: 'Drone Chase (56° spline camera)',
      icon: <Video className="w-3.5 h-3.5" />,
    },
    {
      id: 'OVERVIEW',
      label: 'Overview',
      title: 'Frame entire route',
      icon: <Eye className="w-3.5 h-3.5" />,
    },
    {
      id: 'FREE',
      label: 'Free',
      title: 'Manual pan, zoom, and tilt',
      icon: <Hand className="w-3.5 h-3.5" />,
    },
  ];

  const activeCameraItem =
    cameraItems.find((item) => item.id === effectiveCameraMode) ?? cameraItems[0];

  const handleCycleCameraMode = useCallback(() => {
    setCameraMode((prev) =>
      prev === 'CHASE'
        ? isPro
          ? 'DRONE'
          : 'OVERVIEW'
        : prev === 'DRONE'
          ? 'OVERVIEW'
          : prev === 'OVERVIEW'
            ? 'FREE'
            : 'CHASE'
    );
  }, [isPro]);

  const hudHidden = cinemaMode || isRenderActive || showLaunchHub;

  const isRenderConfigOpen = renderStudioOpen && renderStudioStage === 'CONFIG';
  const activeSeasonOverride = isRenderConfigOpen
    ? renderConfig.seasonOverride
    : effectiveSettings.seasonOverride;
  const activeSeasonalEnabled =
    isPro &&
    (isRenderConfigOpen
      ? renderConfig.seasonalDecorations
      : effectiveSettings.seasonalDecorations);
  const liveTimestampMs =
    frame?.currentTimeMs ?? activeTrip?.startTimeMs ?? Date.now();
  const liveLat = frame?.lat ?? activeTrip?.waypoints[0]?.lat ?? 50;
  const liveLng = frame?.lng ?? activeTrip?.waypoints[0]?.lng ?? 14.4;
  const liveSeason = computeSeasonState(
    liveTimestampMs,
    liveLat,
    activeSeasonOverride
  );
  const liveSolar = computeSolarState(liveLat, liveLng, liveTimestampMs);

  // Sync Dynamic Ambient Soundscape with active playback, speed & solar phase
  useEffect(() => {
    const canPlayLiveAudio =
      Boolean(frame?.isPlaying) &&
      !showLaunchHub &&
      !isRenderActive &&
      !paywallOpen &&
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
    paywallOpen,
    yearInMotionOpen,
    printStudioOpen,
  ]);

  // Strict 20Hz (`50ms`) zero-allocation control-rate Spatial Foley DSP driver
  useEffect(() => {
    const muteLivePlayback =
      showLaunchHub ||
      isRenderActive ||
      paywallOpen ||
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
    paywallOpen,
    yearInMotionOpen,
    printStudioOpen,
  ]);

  return (
    <main className="relative w-screen h-screen overflow-hidden bg-[#0A0D14] text-slate-100">
      {/* Full-Viewport WebGL Map */}
      <MapCanvas
        controller={controller}
        trip={activeTrip}
        autoPlayOnReady={autoPlayOnReady}
        cameraMode={effectiveCameraMode}
        recenterNonce={recenterNonce}
        onCameraModeChange={setCameraMode}
        sidebarOpen={sidebarOpen && !hudHidden}
        settings={effectiveSettings}
        isPro={isPro}
        showHeatmap={showHeatmap && isPro}
        heatmapGeoJson={heatmapGeoJson}
        nicknames={nicknames}
        placeCategories={placeCategories}
        geocodeCache={geocodeCache}
        onSavePlaceCustomization={handleSaveNickname}
        photoStacks={activeDayConfirmedStacks}
        onSelectPhotoStack={handleOpenPhotoLightbox}
        cinemaMode={cinemaMode && isPro}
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
      />

      {/* Volumetric Valley Mist & Drifting Cloud Shadows Overlay (Pro Atmosphere Engine) */}
      <AtmosphereOverlay
        mapStyle={effectiveSettings.mapStyle}
        enable3D={effectiveSettings.enable3D}
        season={liveSeason.season}
        solar={liveSolar}
        enabled={
          isPro &&
          Boolean(activeTrip) &&
          !showLaunchHub &&
          !isRenderActive &&
          effectiveSettings.graphics.volumetricMist
        }
        intensity={effectiveSettings.graphics.mistIntensity}
      />

      {/* 60fps Hemisphere-Aware Seasonal Atmospheric Particles Overlay (Pro Engine) */}
      <SeasonalParticles
        season={liveSeason.season}
        solarElevationDeg={liveSolar.elevationDeg}
        density={effectiveSettings.graphics.particleDensity}
        enabled={
          isPro &&
          Boolean(activeTrip) &&
          !showLaunchHub &&
          !isRenderActive &&
          activeSeasonalEnabled
        }
      />

      {/* Optical Tilt-Shift Diorama Peripheral Lens Vignette (Pro Graphics Engine) */}
      {isPro &&
        !cinemaMode &&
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

      {/* Flagship Editorial Launch Hub + ChronoBake Timeline Optimizer Studio */}
      {showLaunchHub && (
        <LaunchScreen
          accentTheme={effectiveSettings.accentTheme}
          units={effectiveSettings.units}
          entitlement={entitlement}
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
          onOpenPaywall={handleOpenPaywall}
        />
      )}

      {/* Director's Cinema Mode Overlay (2.39:1 Letterbox + Scrub + Floating Title Card) */}
      <CinemaOverlay
        active={cinemaMode && isPro && !showLaunchHub}
        trip={activeTrip}
        frame={frame}
        accentTheme={effectiveSettings.accentTheme}
        solarSync={effectiveSettings.solarSync}
        pulseIcon={cinemaPulseIcon}
        onExit={() => exitCinemaMode(false)}
        onTogglePlay={handleCinemaPlayPause}
        onScrubProgress={handleSeekProgress}
      />

      {/* Corridor Pre-Staging Progress Overlay */}
      {staging.active && !renderStudioOpen && !showLaunchHub && (
        <div
          className={`fixed inset-x-0 top-20 z-30 flex justify-center px-4 pointer-events-none transition-all duration-200 ${
            sidebarOpen && !hudHidden ? 'lg:pl-[590px]' : ''
          }`}
        >
          <div className="w-full max-w-xs rounded-xl instrument-surface-strong px-3.5 py-2.5 space-y-2">
            <div className="flex items-center justify-between gap-3 text-xs">
              <span className="flex items-center gap-2 font-medium text-slate-100 truncate">
                <Loader2
                  className="w-3.5 h-3.5 animate-spin shrink-0"
                  style={{ color: accent.primary }}
                />
                <span className="truncate">
                  {staging.label || 'Staging 3D Corridor...'}
                </span>
              </span>
              <span
                className="font-mono tabular-nums text-[11px] font-medium shrink-0"
                style={{ color: accent.text }}
              >
                {Math.round(staging.percent)}%
              </span>
            </div>
            <div className="h-1 w-full rounded-full bg-white/[0.08] overflow-hidden">
              <div
                className="h-full rounded-full transition-all duration-200 ease-out"
                style={{
                  width: `${Math.max(4, Math.min(100, staging.percent))}%`,
                  backgroundColor: accent.primary,
                }}
              />
            </div>
          </div>
        </div>
      )}

      {/* Deterministic Render Studio Modal (Config Bottom Sheet / Active Render Monitor / Export & Share) */}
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

      {/* Unified Top Safe-Area Instrument Strip (fits comfortably inside 360px mobile screens) */}
      <header
        className={`fixed top-0 left-0 right-0 z-20 px-2 sm:px-3 pointer-events-none safe-top-hud transition-opacity duration-300 ${
          hudHidden ? 'opacity-0 pointer-events-none' : 'opacity-100'
        }`}
      >
        <div
          className={`pt-2 flex flex-wrap items-start justify-between gap-1.5 sm:gap-2 transition-all ${
            sidebarOpen ? 'lg:pl-[594px]' : ''
          }`}
        >
          {/* Left: Compact Unified Instrument Control Bar */}
          <div
            className={`${
              hudHidden ? 'pointer-events-none' : 'pointer-events-auto'
            } flex flex-wrap items-center gap-1 max-w-full min-w-0`}
          >
            <div className="instrument-surface rounded-xl p-1 flex items-center gap-0.5 sm:gap-1 max-w-full">
              {/* Subtle Home / Launch Hub Button */}
              <button
                type="button"
                onClick={handleOpenLaunchHub}
                className="w-6 h-7 sm:w-7 flex items-center justify-center rounded-lg text-slate-300 hover:text-white hover:bg-white/[0.07] active:scale-[0.98] transition-all shrink-0"
                title="Return to Launch Hub"
                aria-label="Return to Launch Hub"
              >
                <Home className="w-3.5 h-3.5" />
              </button>

              {/* Trips Wheel Drawer Trigger (when collapsed) */}
              {!sidebarOpen && (
                <>
                  <button
                    type="button"
                    onClick={() => setSidebarOpen(true)}
                    className="w-6 h-7 sm:w-auto sm:h-7 sm:px-2.5 flex items-center justify-center gap-1 rounded-lg text-xs font-medium text-slate-100 hover:bg-white/[0.07] active:scale-[0.98] transition-all shrink-0"
                    title="Open Wheel Date Selector"
                    aria-label="Open Wheel Date Selector"
                  >
                    <Compass
                      className="w-3.5 h-3.5 shrink-0"
                      style={{ color: accent.primary }}
                    />
                    <span className="hidden sm:inline">Days</span>
                    {totalBadgeCount > 0 && (
                      <span
                        className="hidden sm:inline px-1.5 py-0.5 rounded-md text-[10px] font-mono tabular-nums"
                        style={{
                          backgroundColor: accent.softBg,
                          color: accent.text,
                        }}
                      >
                        {totalBadgeCount}
                      </span>
                    )}
                    <ChevronRight className="hidden sm:inline w-3 h-3 text-slate-500 shrink-0" />
                  </button>
                  <div className="w-px h-3.5 bg-white/[0.08] shrink-0" />
                </>
              )}

              {/* 6 Map Modes: Night / Day / Sat (Pro) / Dynamic (Pro) / Clay (Pro) / LiDAR (Pro) */}
              {mapStyles.map((s) => {
                const locked = !isPro && isProMapStyle(s.id);
                const active = !locked && effectiveSettings.mapStyle === s.id;
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => {
                      if (locked) {
                        const featureId =
                          s.id === 'SATELLITE'
                            ? 'satellite_map'
                            : s.id === 'clay'
                              ? 'clay_maquette'
                              : s.id === 'lidar'
                                ? 'lidar_scan'
                                : 'dynamic_solar';
                        handleOpenPaywall(featureId);
                        return;
                      }
                      handleUpdateSettings({ mapStyle: s.id });
                    }}
                    className="relative h-7 px-1.5 sm:px-2 flex items-center justify-center gap-1 rounded-lg text-[10px] sm:text-[11px] font-medium active:scale-[0.98] transition-all border shrink-0"
                    style={{
                      backgroundColor: active ? accent.softBg : 'transparent',
                      borderColor: active ? accent.border : 'transparent',
                      color: active ? accent.text : '#94a3b8',
                    }}
                    title={locked ? `${s.title} (Pro)` : s.title}
                    aria-label={locked ? `${s.title} (Pro)` : s.title}
                  >
                    {s.icon}
                    <span className="hidden md:inline">{s.label}</span>
                    {locked && (
                      <span
                        className="absolute top-0.5 right-0.5 md:static w-1.5 h-1.5 md:w-auto md:h-auto md:px-1 md:py-0.5 rounded-full md:rounded bg-amber-400 md:bg-amber-400/20 md:border md:border-amber-400/45 text-[8px] font-mono font-bold text-amber-200 leading-none"
                        aria-hidden="true"
                      >
                        <span className="hidden md:inline">PRO</span>
                      </span>
                    )}
                  </button>
                );
              })}

              <div className="w-px h-3.5 bg-white/[0.08] shrink-0" />

              {/* True Flat 2D vs Extruded 3D Toggle */}
              <button
                type="button"
                onClick={() =>
                  handleUpdateSettings({ enable3D: !settings.enable3D })
                }
                className="w-6 h-7 sm:w-auto sm:px-2 flex items-center justify-center gap-1 rounded-lg text-[10px] sm:text-[11px] font-semibold active:scale-[0.98] transition-all border shrink-0"
                style={{
                  backgroundColor: settings.enable3D ? accent.softBg : 'transparent',
                  borderColor: settings.enable3D ? accent.border : 'transparent',
                  color: settings.enable3D ? accent.text : '#94a3b8',
                }}
                title="Toggle Swiss 2D vs Extruded 3D Scenery"
              >
                <Box className="hidden sm:inline w-3.5 h-3.5" />
                <span>3D</span>
              </button>

              {/* 3D Space-Time Cube Vertical Time-Extrusion Toggle (Pro) */}
              <button
                type="button"
                onClick={handleToggleSpaceTimeCube}
                className="relative w-6 h-7 sm:w-auto sm:px-2 flex items-center justify-center gap-1 rounded-lg text-[10px] sm:text-[11px] font-semibold active:scale-[0.98] transition-all border shrink-0"
                style={{
                  backgroundColor:
                    isPro && effectiveSettings.graphics.spaceTimeCube
                      ? 'rgba(34, 211, 238, 0.22)'
                      : 'transparent',
                  borderColor:
                    isPro && effectiveSettings.graphics.spaceTimeCube
                      ? 'rgba(34, 211, 238, 0.55)'
                      : 'transparent',
                  color:
                    isPro && effectiveSettings.graphics.spaceTimeCube
                      ? '#a5f3fc'
                      : '#94a3b8',
                }}
                title={
                  isPro
                    ? 'Toggle 3D Space-Time Cube (Vertical Time-Extrusion)'
                    : '3D Space-Time Cube (Pro)'
                }
                aria-label="Toggle 3D Space-Time Cube"
              >
                <Boxes className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden lg:inline">Cube</span>
                {!isPro && (
                  <span
                    className="absolute top-0.5 right-0.5 lg:static w-1.5 h-1.5 lg:w-auto lg:h-auto lg:px-1 lg:py-0.5 rounded-full lg:rounded bg-amber-400 lg:bg-amber-400/20 lg:border lg:border-amber-400/45 text-[8px] font-mono font-bold text-amber-200 leading-none"
                    aria-hidden="true"
                  >
                    <span className="hidden lg:inline">PRO</span>
                  </span>
                )}
              </button>

              {/* Camera, Cinema, Photos & Postcard Controls (when trip loaded) */}
              {activeTrip && (
                <>
                  <div className="w-px h-3.5 bg-white/[0.08] shrink-0" />

                  {/* Compact Mobile Camera Cycler (sm:hidden) */}
                  <button
                    type="button"
                    onClick={handleCycleCameraMode}
                    className="sm:hidden w-6 h-7 flex items-center justify-center rounded-lg border active:scale-[0.98] transition-all shrink-0"
                    style={{
                      backgroundColor: accent.softBg,
                      borderColor: accent.border,
                      color: accent.text,
                    }}
                    title={`Camera: ${activeCameraItem.label} (tap to cycle)`}
                    aria-label={`Cycle camera mode (current: ${activeCameraItem.label})`}
                  >
                    {activeCameraItem.icon}
                  </button>

                  {/* Expanded Camera Selector on Tablet/Desktop (sm+) */}
                  <div className="hidden sm:flex items-center gap-0.5">
                    {cameraItems.map((item) => {
                      const locked = !isPro && isProCameraMode(item.id);
                      const active = !locked && effectiveCameraMode === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => handleSelectCameraMode(item.id)}
                          className="relative h-7 px-2 flex items-center justify-center gap-1 rounded-lg text-[11px] font-medium active:scale-[0.98] transition-all border shrink-0"
                          style={{
                            backgroundColor: active ? accent.softBg : 'transparent',
                            borderColor: active ? accent.border : 'transparent',
                            color: active ? accent.text : '#94a3b8',
                          }}
                          title={locked ? `${item.title} (Pro)` : item.title}
                          aria-label={locked ? `${item.title} (Pro)` : item.title}
                        >
                          {item.icon}
                          <span className="hidden lg:inline">{item.label}</span>
                          {locked && (
                            <span
                              className="px-1 py-0.5 rounded bg-amber-400/20 border border-amber-400/45 text-[8px] font-mono font-bold text-amber-200 leading-none"
                              aria-hidden="true"
                            >
                              PRO
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>

                  {/* Director's Cinema Mode (Pro) */}
                  <button
                    type="button"
                    onClick={enterCinemaMode}
                    className="relative w-6 h-7 sm:w-7 xl:w-auto xl:px-2 flex items-center justify-center gap-1 rounded-lg text-[11px] font-medium text-slate-300 hover:text-white hover:bg-white/[0.07] active:scale-[0.98] transition-all shrink-0"
                    title={
                      isPro
                        ? "Enter Director's Cinema Mode (or tap empty map)"
                        : "Director's Cinema Mode (Pro)"
                    }
                    aria-label="Enter Cinema Mode"
                  >
                    <Clapperboard className="w-3.5 h-3.5" />
                    <span className="hidden xl:inline">Cinema</span>
                    {!isPro && (
                      <span
                        className="absolute top-0.5 right-0.5 xl:static w-1.5 h-1.5 xl:w-auto xl:h-auto xl:px-1 xl:py-0.5 rounded-full xl:rounded bg-amber-400 xl:bg-amber-400/20 xl:border xl:border-amber-400/45 text-[8px] font-mono font-bold text-amber-200 leading-none"
                        aria-hidden="true"
                      >
                        <span className="hidden xl:inline">PRO</span>
                      </span>
                    )}
                  </button>

                  {/* Photo Co-Import & 3D Memory Triage */}
                  <button
                    type="button"
                    onClick={handleOpenPhotoImport}
                    className="relative w-6 h-7 sm:w-7 xl:w-auto xl:px-2 flex items-center justify-center gap-1 rounded-lg text-[11px] font-medium active:scale-[0.98] transition-all border shrink-0"
                    style={{
                      backgroundColor:
                        activeDayConfirmedStacks.length > 0
                          ? accent.softBg
                          : 'transparent',
                      borderColor:
                        activeDayConfirmedStacks.length > 0
                          ? accent.border
                          : 'transparent',
                      color:
                        activeDayConfirmedStacks.length > 0
                          ? accent.text
                          : '#cbd5e1',
                    }}
                    title={
                      pendingPhotoCount > 0
                        ? `Photo Memories (${pendingPhotoCount} pending triage)`
                        : 'Co-Import Takeout Photos & 3D Memories'
                    }
                    aria-label="Photo Co-Import and Triage"
                  >
                    <ImageIcon className="w-3.5 h-3.5" />
                    <span className="hidden xl:inline">Photos</span>
                    {pendingPhotoCount > 0 && (
                      <span
                        className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-amber-400"
                        aria-hidden="true"
                      />
                    )}
                  </button>

                  {/* Quick Route Postcard Snapshot */}
                  <button
                    type="button"
                    onClick={() => void handleExportPostcard()}
                    disabled={isExportingPostcard || isRenderActive}
                    className="w-6 h-7 sm:w-7 flex items-center justify-center rounded-lg text-slate-300 hover:text-white hover:bg-white/[0.07] active:scale-[0.98] transition-all shrink-0 disabled:opacity-50"
                    title="Export 1080×1350 Route Postcard"
                    aria-label="Export Route Postcard"
                  >
                    {isExportingPostcard ? (
                      <Loader2
                        className="w-3.5 h-3.5 animate-spin"
                        style={{ color: accent.primary }}
                      />
                    ) : (
                      <Camera className="w-3.5 h-3.5" />
                    )}
                  </button>
                </>
              )}

              <div className="w-px h-3.5 bg-white/[0.08] shrink-0" />

              {/* Settings Trigger */}
              <button
                type="button"
                onClick={() => setIsSettingsOpen(true)}
                className="w-6 h-7 sm:w-7 flex items-center justify-center rounded-lg text-slate-300 hover:text-white hover:bg-white/[0.07] active:scale-[0.98] transition-all shrink-0"
                title="Settings & Graphics"
                aria-label="Open Settings"
              >
                <Settings className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Contextual Re-center & Heatmap Chips */}
            {activeTrip && cameraMode === 'FREE' && (
              <button
                type="button"
                onClick={() => handleSelectCameraMode('CHASE')}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl font-medium text-xs active:scale-[0.98] transition-all"
                style={{
                  backgroundColor: accent.buttonBg,
                  color: accent.buttonText,
                }}
              >
                <Crosshair className="w-3.5 h-3.5" />
                <span>Re-center</span>
              </button>
            )}

            {showHeatmap && (
              <button
                type="button"
                onClick={() => setShowHeatmap(false)}
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl instrument-surface border-rose-400/35 text-rose-200 hover:bg-rose-500/20 text-xs font-medium active:scale-[0.98] transition-all"
                title="Disable all-time heatmap"
              >
                <Flame className="w-3.5 h-3.5 text-rose-400" />
                <span>Heatmap</span>
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          {/* Right: Compact Low-Profile Telemetry Bar */}
          <div className="ml-auto shrink min-w-0">
            <TelemetryHUD
              frame={frame}
              units={effectiveSettings.units}
              accentTheme={effectiveSettings.accentTheme}
              solarSync={effectiveSettings.solarSync}
              seasonOverride={effectiveSettings.seasonOverride}
              isPro={isPro}
              nicknames={nicknames}
              geocodeCache={geocodeCache}
              onSaveNickname={handleSaveNickname}
              corridorMatch={corridorMatch}
              ghostMode={ghostMode}
              onSelectGhostMode={handleSelectGhostMode}
            />
          </div>
        </div>
      </header>

      {/* Split-Screen Wheel Date Selector & Live Day Inspector Drawer */}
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
          isPro={isPro}
          showHeatmap={showHeatmap && isPro}
          onOpenStatsModal={handleOpenStatsModal}
          onOpenYearInMotion={handleOpenYearInMotion}
          onOpenPrintStudio={handleOpenPrintStudio}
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

      {/* Glass-Cockpit Avionics Heading Tape & Live Terrain Cross-Section HUD (Pro) */}
      <CockpitHUD
        controller={controller}
        trip={activeTrip}
        frame={frame}
        units={effectiveSettings.units}
        accentTheme={effectiveSettings.accentTheme}
        sidebarOpen={sidebarOpen}
        visible={
          isPro &&
          effectiveSettings.graphics.cockpitHud &&
          !hudHidden &&
          !renderStudioOpen
        }
      />

      {/* Bottom Media Playback Dock */}
      {!hudHidden && !renderStudioOpen && (
        <PlaybackDock
          trip={activeTrip}
          frame={frame}
          sidebarOpen={sidebarOpen}
          units={effectiveSettings.units}
          accentTheme={effectiveSettings.accentTheme}
          isPro={isPro}
          onTogglePlay={handleTogglePlay}
          onSeekProgress={handleSeekProgress}
          onStepSegment={handleStepSegment}
          onStepTrip={handleStepTrip}
          onSelectSpeed={handleSelectSpeed}
          smartPacing={settings.smartPacing}
          onToggleSmartPacing={() =>
            handleUpdateSettings({ smartPacing: !settings.smartPacing })
          }
          onToggleLoop={handleToggleLoop}
          onExportPostcard={() => void handleExportPostcard()}
          isExportingPostcard={isExportingPostcard}
          onOpenRenderStudio={handleOpenRenderStudio}
          isRenderStudioActive={renderStudioOpen}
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

      {/* Settings Modal (General + Graphics Tabs) */}
      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        settings={settings}
        onUpdateSettings={handleUpdateSettings}
        deletedDayCount={userDaysMeta.deletedDayIds.length}
        onRestoreDeletedDays={handleRestoreDeletedDays}
        entitlement={entitlement}
        isBillingBusy={isBillingBusy}
        onOpenPaywall={handleOpenPaywall}
        onRestorePurchases={() => void handleRestorePurchases()}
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

      {/* Lifetime Stats & All-Time Heatmap Modal (Pro) */}
      <StatsModal
        isOpen={isStatsOpen && isPro}
        onClose={() => setIsStatsOpen(false)}
        stats={summaryIndex?.lifetimeStats ?? null}
        units={effectiveSettings.units}
        accentTheme={effectiveSettings.accentTheme}
        showHeatmap={showHeatmap && isPro}
        isLoadingHeatmap={isLoadingHeatmap}
        onToggleHeatmap={() => void handleToggleHeatmap()}
        nicknames={nicknames}
        geocodeCache={geocodeCache}
        onSaveNickname={handleSaveNickname}
        onOpenYearInMotion={handleOpenYearInMotion}
        onOpenPrintStudio={handleOpenPrintStudio}
      />

      {/* Year-in-Motion 60s Hyperlapse Montage Modal (v3.2.0) */}
      <YearInMotionModal
        isOpen={yearInMotionOpen}
        onClose={() => setYearInMotionOpen(false)}
        index={summaryIndex}
        favoriteDayIds={userDaysMeta.favoriteDayIds}
        units={effectiveSettings.units}
        accentTheme={effectiveSettings.accentTheme}
        mapStyle={effectiveSettings.mapStyle}
        isPro={isPro}
        getTrip={getTrip}
        onOpenPaywall={handleOpenPaywall}
        onNotify={pushToast}
      />

      {/* 4K Cartographic Print Studio Modal (v3.2.0) */}
      <PrintStudioModal
        isOpen={printStudioOpen}
        onClose={() => setPrintStudioOpen(false)}
        activeTrip={activeTrip}
        index={summaryIndex}
        units={effectiveSettings.units}
        accentTheme={effectiveSettings.accentTheme}
        isPro={isPro}
        getTrip={getTrip}
        onOpenPaywall={handleOpenPaywall}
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

      {/* Bespoke ChronoMap Pro Paywall Modal */}
      <PaywallModal
        isOpen={paywallOpen}
        onClose={() => setPaywallOpen(false)}
        accentTheme={effectiveSettings.accentTheme}
        entitlement={entitlement}
        highlightedFeature={paywallFeature}
        isBusy={isBillingBusy}
        billingError={billingError}
        onPurchasePlan={handlePurchasePlan}
        onRestorePurchases={handleRestorePurchases}
      />

      {/* Toast Notifications */}
      <ToastNotification toasts={toasts} onDismiss={dismissToast} />
    </main>
  );
}
