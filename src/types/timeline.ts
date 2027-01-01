export type TransportMode =
  | 'WALKING'
  | 'DRIVING'
  | 'CYCLING'
  | 'TRANSIT'
  | 'FLYING'
  | 'STILL';

export type ActivitySubtype =
  | 'SUBWAY'
  | 'TRAM'
  | 'BUS'
  | 'TRAIN'
  | 'WALKING'
  | 'RUNNING'
  | 'DRIVING'
  | 'CYCLING'
  | 'FLYING'
  | 'STILL';

export type PlaceRoleBadge = 'HOME' | 'BASE' | 'TRANSFER';
export type PlaceCategoryId = 'home' | 'work' | 'cafe' | 'transit' | 'landmark';

export interface PlaceIntelligence {
  clusterId: string;
  totalVisits: number;
  totalDwellMs: number;
  overnightCount: number;
  weekdayVisitCount: number;
  roleBadge: PlaceRoleBadge | null;
}

export type TimelineSchemaFormat =
  | 'ON_DEVICE_TIMELINE'
  | 'SEMANTIC_HISTORY'
  | 'RAW_RECORDS'
  | 'CHRONOMAP_BINARY'
  | 'UNKNOWN';

export type TimelineViewMode = 'DAY' | 'JOURNEY';

export type MapStyleId =
  | 'DARK'
  | 'DAYLIGHT'
  | 'SATELLITE'
  | 'DYNAMIC'
  | 'clay'
  | 'lidar';

export type CameraMode = 'CHASE' | 'DRONE' | 'OVERVIEW' | 'FREE';

export type AccentThemeId = 'CYAN' | 'CRIMSON' | 'EMERALD' | 'AMBER';

export type UnitSystem = 'METRIC' | 'IMPERIAL';

export type SeasonId = 'spring' | 'summer' | 'autumn' | 'winter';
export type SeasonOverride = 'auto' | SeasonId;
export type SeasonalParticleType = 'petals' | 'fireflies' | 'leaves' | 'snow';

export type GraphicsQualityId = 'LOW' | 'MEDIUM' | 'HIGH' | 'VERY_HIGH';
export type GraphicsPresetId = GraphicsQualityId | 'CUSTOM';

export type FrameRateCap = 30 | 60 | 'UNLIMITED';

export type TimelineScaleMode = 'story' | 'clock';

export type PixelRatioCap = 1 | 1.25 | 1.35 | 1.5 | 1.75 | 2 | 2.15;

export interface GraphicsSettings {
  preset: GraphicsPresetId;
  frameRate: FrameRateCap; // 30 fps | 60 fps | Unlimited (native 120Hz/144Hz)
  scenery3D: boolean; // 3D Buildings & Night Windows
  buildingShadows: boolean; // Building Ground Shadows
  waterReflections: boolean; // Water Reflections & Sun Sheen
  cartographic2D: boolean; // 2D Map Detail & Speed Colors
  tiltShiftVignette: boolean; // Tilt-Shift Miniature Lens
  routeGlowIntensity: number; // Route Glow & Bloom (0..150%)
  particleDensity: number; // Weather Particle Density (0..150%)
  nightIntensity: number; // Night Darkness & Street Glow (50..130%)
  pixelRatioCap: PixelRatioCap; // 1.0, 1.25, 1.5, 2.0 DPR
  cockpitHud: boolean; // Glass-Cockpit Avionics & Live Terrain Cross-Section HUD (Pro)
  volumetricMist: boolean; // Volumetric Valley Mist & Drifting Cloud Shadows (Pro)
  mistIntensity: number; // Mist & Cloud Shadow intensity (0..100%)
  transportCrafts3D: boolean; // Pitch-Reactive 3D Transport Crafts & Volumetric Headlights
  stopDioramas3D: boolean; // 3D Floating Glass Stop Dioramas (Pro)
  spaceTimeCube: boolean; // 3D Space-Time Cube Vertical Time-Extrusion (Pro)
  performanceOverlay: boolean; // Live 4Hz FPS, Zoom, 3D Cutoff & RAM Cache Hit Telemetry Pill
}

export interface SoundSettings {
  masterEnabled: boolean; // Master Sound Effects toggle
  masterVolume: number; // 0..100 (%)
  scrubberTicks: boolean; // Mechanical Scrubber Ticks
  arrivalChimes: boolean; // Stop Arrival & Mode Chimes
  ambientSoundscape: boolean; // Dynamic Ambient Soundscape
  uiFeedback: boolean; // UI & Cinema Feedback
  spatialFoley: boolean; // Velocity-Reactive 3D Spatial Foley & Acoustic Environments (Pro)
  foleyIntensity: number; // 0..100 (%)
}

export interface AppSettings {
  accentTheme: AccentThemeId;
  routeWidth: number;
  routeGlow: boolean;
  units: UnitSystem;
  mapStyle: MapStyleId;
  enable3D: boolean;
  globeProjection: boolean; // Native MapLibre v6 3D Earth Globe projection (default ON)
  building3dMinZoom: number; // Deterministic 3D Building Zoom Cutoff (13.0 | 13.4 | 13.8)
  solarSync: boolean;
  hapticsEnabled: boolean;
  smartPacing: boolean;
  timelineScaleMode: TimelineScaleMode; // 'story' (default non-linear) | 'clock' (24h linear)
  defaultCameraMode?: 'CHASE' | 'FREE' | 'OVERVIEW';
  worldAwakening?: boolean;
  autoDimHud?: boolean;
  seasonOverride: SeasonOverride;
  seasonalDecorations: boolean;
  graphics: GraphicsSettings;
  sounds: SoundSettings;
}

export interface UserDaysMetadata {
  favoriteDayIds: string[];
  customDayTitles: Record<string, string>;
  deletedDayIds: string[];
  placeNicknames: Record<string, string>;
  placeCategories?: Record<string, PlaceCategoryId>;
  updatedAtMs: number;
}

export interface CachedTimelineSummary {
  fileName: string;
  totalDays: number;
  totalJourneys: number;
  totalDistanceM: number;
  earliestDateKey: string | null;
  latestDateKey: string | null;
  savedAtMs: number;
}

export interface TripPreviewPolyline {
  mode: TransportMode;
  coords: [number, number][]; // [lng, lat]
}

export interface TripPreviewVisit {
  id: string;
  name: string;
  lat: number;
  lng: number;
  dwellDurationMs: number;
}

export interface TripPreviewData {
  tripId: string;
  viewMode: TimelineViewMode;
  bounds: [[number, number], [number, number]];
  polylines: TripPreviewPolyline[];
  startCoord: [number, number] | null;
  endCoord: [number, number] | null;
  visits: TripPreviewVisit[];
  modeBreakdown: ModeBreakdownItem[];
  activeDurationMs: number;
}

export type SolarPhase =
  | 'Night'
  | 'Blue Hour'
  | 'Dawn'
  | 'Daylight'
  | 'Golden Hour'
  | 'Dusk';

export interface SolarPosition {
  elevationDeg: number; // -90..+90
  azimuthDeg: number; // 0..360 (0=N, 90=E, 180=S, 270=W)
  phase: SolarPhase;
  isNight: boolean; // true when elevationDeg < -2°
  arcProgress: number; // 0..1 continuous left-to-right arc across day (sun) or night (moon)
}

export type SolarState = SolarPosition;

export interface ReelExportProgress {
  active: boolean;
  percent: number;
  frame: number;
  totalFrames: number;
  stage: string;
}

export type RenderAspectRatio = '9:16' | '16:9' | '1:1';
export type RenderResolutionTier = '720p' | '1080p';
export type RenderBitrateBps = 6_000_000 | 12_000_000 | 20_000_000;
export type RenderFps = 24 | 30 | 60;
export type RenderTrimRange = 'FULL_DAY' | 'ACTIVE_JOURNEY';
export type RenderMapStyleChoice = 'CURRENT' | MapStyleId;
export type GhostProfileKind = 'AVG' | 'BEST' | 'PREV';
export type GhostMode = 'OFF' | GhostProfileKind;

export interface GhostPaceTable {
  kind: GhostProfileKind;
  label: string;
  sourceTripId: string;
  sourceDateKey: string;
  totalDurationMs: number;
  distanceM: number;
  overlapRatio: number;
  runCount: number;
  targetStartTimeMs: number;
  targetEndTimeMs: number;
  steps: number; // 1000
  elapsedMsAtProgress: Float64Array; // length steps + 1 (monotonic non-decreasing)
  modeAtProgress: Uint8Array; // length steps + 1
}

export interface CorridorMatchSummary {
  tripId: string;
  dateKey: string;
  title: string;
  durationMs: number;
  distanceM: number;
  overlapRatio: number;
  subCorridorStartProgress: number;
  subCorridorEndProgress: number;
}

export interface CorridorMatchResult {
  targetTripId: string;
  matchCount: number;
  matches: CorridorMatchSummary[];
  avgGhost: GhostPaceTable | null;
  bestGhost: GhostPaceTable | null;
  prevGhost: GhostPaceTable | null;
}

export interface CameraKeyframe {
  id: string;
  progress: number; // 0..1 normalized timeline progress
  lng: number;
  lat: number;
  zoom: number;
  pitch: number;
  bearing: number; // 0..360 deg
  speedMultiplier: number; // 0.25..4.0
  orbitDegPerSec: number; // 0 or deg/sec for 360° orbit
}

export type RenderCameraRig =
  | 'DRONE_CHASE'
  | 'DIRECTOR_ORBIT'
  | 'TOP_DOWN'
  | 'CINEMATIC_SWEEP'
  | 'DIRECTOR_SPLINE';
export type RenderCameraPitch = 'AUTO' | 0 | 35 | 55 | 65;
export type RenderMotionCurve = 'SMOOTH_EASE' | 'LINEAR' | 'SPEED_ADAPTIVE';

export interface RenderOverlayToggles {
  title: boolean;
  clock: boolean;
  speed: boolean;
  distance: boolean;
  modeBadge: boolean;
  watermark: boolean;
  photos: boolean;
}

export type PhotoSourceType = 'takeout-sidecar' | 'timeline-inferred' | 'exif';
export type PhotoPinStatus = 'confirmed' | 'pending' | 'discarded';

export interface PhotoPin {
  id: string;
  dayId: string; // Local YYYY-MM-DD
  timestampMs: number;
  lat: number;
  lng: number;
  sourceType: PhotoSourceType;
  confidence: number; // 0..100
  distanceToRouteMeters: number;
  status: PhotoPinStatus;
  isScreenshot: boolean;
  title: string;
  cameraModel?: string;
  thumbnailBlob: Blob;
  stackId: string;
  isStackCover?: boolean;
  byteSize?: number;
}

export interface PhotoBurstStack {
  stackId: string;
  dayId: string;
  cover: PhotoPin;
  photos: PhotoPin[];
  timestampMs: number;
  lat: number;
  lng: number;
  confidence: number;
}

export interface TimelineFusionDay {
  dayId: string; // Local YYYY-MM-DD
  startTimeMs: number;
  endTimeMs: number;
  waypoints: Array<{ t: number; lat: number; lng: number }>;
  visits: Array<{
    lat: number;
    lng: number;
    name: string;
    startTimeMs: number;
    endTimeMs: number;
  }>;
}

export interface PhotoImportProgress {
  phase: 'SCANNING' | 'FUSING' | 'BAKING' | 'COMPLETE';
  stage: string;
  percent: number;
  scannedEntries: number;
  sidecarCount: number;
  matchedCount: number;
  processedCount: number;
  totalMatched: number;
  screenshotSkippedCount: number;
}

export interface PhotoImportSummary {
  importedCount: number;
  confirmedCount: number;
  pendingCount: number;
  stackCount: number;
  screenshotSkippedCount: number;
  matchedDayIds: string[];
}

export interface RenderStudioConfig {
  durationSeconds: number; // 5..120
  trimRange: RenderTrimRange;
  compressLongStops: boolean;
  aspectRatio: RenderAspectRatio;
  resolution: RenderResolutionTier;
  bitrateBps: RenderBitrateBps;
  mapStyle: RenderMapStyleChoice;
  enable3D: boolean;
  bloomMultiplier: number; // 0.5..2.0
  seasonOverride: SeasonOverride;
  seasonalDecorations: boolean;
  cameraRig: RenderCameraRig;
  animationScale: number; // 0.7 (Corridor) .. 1.4 (Street)
  cameraPitch: RenderCameraPitch;
  motionCurve: RenderMotionCurve;
  fps: RenderFps;
  overlays: RenderOverlayToggles;
}

export interface DeterministicCameraConfig {
  rig: RenderCameraRig;
  animationScale: number;
  pitch: RenderCameraPitch;
  enable3D: boolean;
  seasonOverride?: SeasonOverride;
  seasonalDecorations?: boolean;
  frameIndex: number;
  totalFrames: number;
  bounds: [[number, number], [number, number]];
  directorKeyframes?: CameraKeyframe[];
  useDirectorPath?: boolean;
  durationSeconds?: number;
}

export interface RenderDiagnostics {
  stage: string;
  currentFrame: number;
  totalFrames: number;
  percent: number;
  elapsedMs: number;
  etaMs: number;
  effectiveFps: number;
  codecLabel: string;
  bitrateBps: number;
  thumbnailDataUrl: string | null;
}

export interface RenderExportResult {
  blob: Blob;
  objectUrl: string;
  fileName: string;
  mimeType: string;
  extension: 'mp4' | 'webm';
  codecLabel: string;
  sizeBytes: number;
  width: number;
  height: number;
  totalFrames: number;
  durationSeconds: number;
  fps: RenderFps;
  elapsedMs: number;
}

export interface MapCanvasRenderHandle {
  getCanvas: () => HTMLCanvasElement | null;
  prestageCorridor: (
    bounds: [[number, number], [number, number]],
    options: {
      styleOverride?: MapStyleId;
      enable3D: boolean;
      bloomMultiplier: number;
      seasonOverride?: SeasonOverride;
      seasonalDecorations?: boolean;
      keyframeViewpoints?: Array<{ lat: number; lng: number; zoom?: number }>;
      timeoutMs?: number;
    },
    signal?: AbortSignal
  ) => Promise<void>;
  seekDeterministicFrame: (
    progress: number,
    cameraConfig: DeterministicCameraConfig,
    styleOverride?: MapStyleId,
    bloomMultiplier?: number
  ) => Promise<TelemetryFrame | null>;
  restoreInteractiveState: (restoreProgress: number) => Promise<void>;
}

export interface Waypoint {
  lat: number;
  lng: number;
  timestampMs: number;
  mode: TransportMode;
  speedKmh: number;
  bearing: number;
  cumulativeDistanceM: number;
  stationaryDurationMs?: number;
}

export interface PlaceVisit {
  id: string;
  name: string;
  address?: string;
  semanticType?: string;
  lat: number;
  lng: number;
  startTimeMs: number;
  endTimeMs: number;
  dwellDurationMs: number;
  intelligence?: PlaceIntelligence;
}

export interface TripSegment {
  id: string;
  kind: 'ACTIVITY' | 'VISIT';
  mode: TransportMode;
  subtype?: ActivitySubtype;
  startTimeMs: number;
  endTimeMs: number;
  durationMs: number;
  distanceM: number;
  avgSpeedKmh: number;
  maxSpeedKmh: number;
  startWaypointIndex: number;
  endWaypointIndex: number;
  visitId?: string;
  label: string;
}

export interface SubwayPortalRecord {
  segmentId: string;
  entryIndex: number;
  exitIndex: number;
  entryLat: number;
  entryLng: number;
  exitLat: number;
  exitLng: number;
}

export interface PrebakedBinaryDwellRange {
  startIdx: number;
  endIdx: number;
  durationMs: number;
}

export interface PrebakedBinaryDay {
  arcStepM: number;
  smartTotalActiveWeightedMs: number;
  smartLongDwellCount: number;
  sampleCount: number;
  lats: Float64Array;
  lngs: Float64Array;
  cumDist: Float32Array;
  timestampsOffsetSec: Float32Array;
  dampedBearing: Float32Array;
  signedCurvature: Float32Array;
  speedsKmh: Float32Array;
  modeIds: Uint8Array;
  smartPaceLut: Float32Array;
  subwayPortals: SubwayPortalRecord[];
  corridorNeighborDayKeys: string[];
  dwellRanges: PrebakedBinaryDwellRange[];
}

export type ChronoBakeStageNumber = 1 | 2 | 3 | 4 | 5 | 6;

export interface ChronoBakeProgress {
  stage: ChronoBakeStageNumber;
  stageLabel: string;
  detail: string;
  percent: number;
  daysCompiled: number;
  totalDays: number;
  noisePointsRemoved: number;
  gapsReconstructed: number;
  rawBytes: number;
  compiledBytes: number;
}

export interface ChronoBakeCompileSummary {
  fileName: string;
  sourceFileName: string;
  sourceSchema: TimelineSchemaFormat;
  daysCompiled: number;
  noisePointsRemoved: number;
  gapsReconstructed: number;
  rawBytes: number;
  compiledBytes: number;
  compressionRatio: number;
  percentSmaller: number;
  compileDurationMs: number;
  placeClustersCount: number;
  corridorLinksCount: number;
}

export interface Trip {
  id: string;
  dateKey: string; // Local YYYY-MM-DD
  title: string;
  startTimeMs: number;
  endTimeMs: number;
  durationMs: number;
  distanceM: number;
  modes: TransportMode[];
  waypoints: Waypoint[];
  segments: TripSegment[];
  visits: PlaceVisit[];
  bounds: [[number, number], [number, number]]; // [[west, south], [east, north]]
  prebakedBinary?: PrebakedBinaryDay;
}

export interface TripSummary {
  id: string;
  viewMode: TimelineViewMode;
  dateKey: string; // Local YYYY-MM-DD
  dateLabel: string;
  yearMonth: string; // YYYY-MM
  title: string;
  startTimeMs: number;
  endTimeMs: number;
  durationMs: number;
  distanceM: number;
  totalDistanceKm: number;
  modes: TransportMode[];
  segmentCount: number;
  visitCount: number;
  visitNames: string[];
}

export interface ModeBreakdownItem {
  subtype: ActivitySubtype;
  label: string;
  mode: TransportMode;
  distanceM: number;
  durationMs: number;
  segmentCount: number;
}

export interface TopLocationItem {
  coordKey: string;
  name: string;
  lat: number;
  lng: number;
  visitCount: number;
  totalDwellMs: number;
}

export interface LifetimeStats {
  totalDistanceM: number;
  totalDurationMs: number;
  totalTrips: number;
  totalDays: number;
  totalVisits: number;
  modeBreakdown: ModeBreakdownItem[];
  topLocations: TopLocationItem[];
}

export interface TimelineParseStats {
  schema: TimelineSchemaFormat;
  totalInputRecords: number;
  totalWaypoints: number;
  filteredSpikes: number;
  totalTrips: number;
  totalDays: number;
  totalVisits: number;
  totalDistanceM: number;
  parseDurationMs: number;
}

export interface TimelineSummaryIndex {
  days: TripSummary[];
  journeys: TripSummary[];
  yearMonths: string[];
  stats: TimelineParseStats;
  lifetimeStats: LifetimeStats;
}

export interface ParsedTimelineResult {
  dayTrips: Trip[];
  trips: Trip[];
  index: TimelineSummaryIndex;
  stats: TimelineParseStats;
  heatmapGeoJson: GeoJSON.FeatureCollection;
}

export type SpeedPreset =
  | { kind: 'MULTIPLIER'; multiplier: 1 | 10 | 60 | 300; label: string }
  | { kind: 'FIT_DURATION'; seconds: 15 | 30 | 60; label: string };

export interface PrebakedColorStop {
  progress: number; // 0..1 normalized geometric progress along baked LineString
  color: string;
}

export interface PrebakedRoute {
  tripId: string;
  geojson: GeoJSON.FeatureCollection;
  colorStops: PrebakedColorStop[];
  speedColorStops: PrebakedColorStop[];
  pointCount: number;
  hasGeometry: boolean;
}

export interface CorridorStagingState {
  active: boolean;
  percent: number;
  label: string;
}

export interface FlightArcSegment {
  id: string;
  startBakedIndex: number;
  endBakedIndex: number;
  startTimeMs: number;
  endTimeMs: number;
  startLineProgress: number;
  endLineProgress: number;
  startLat: number;
  startLng: number;
  endLat: number;
  endLng: number;
  distanceM: number;
  peakAltitudeM: number;
  visualScale: number;
  sampleCount: number;
  sampleLngs: Float64Array;
  sampleLats: Float64Array;
  sampleAltitudesM: Float32Array;
  sampleProgresses: Float32Array;
}

export interface TelemetryFrame {
  tripId: string;
  isPlaying: boolean;
  loop: boolean;
  currentTimeMs: number;
  startTimeMs: number;
  endTimeMs: number;
  progress: number;
  storyProgress: number; // 0..1 non-linear Story-Time scrubber progress (or linear in 'clock' mode)
  timelineScaleMode: TimelineScaleMode;
  lineProgress: number; // 0..1 geometric distance ratio matching MapLibre line-progress
  bakedIndex: number; // Exact index in pre-baked spline table <= currentTimeMs
  lat: number;
  lng: number;
  bearing: number;
  cameraBearing: number; // 140m lookahead tangent bearing with < 1.5 m/s stationary lock
  isBearingLocked: boolean; // True when stationary or speed < 1.5 m/s (zero phantom spin)
  speedKmh: number;
  mode: TransportMode;
  cumulativeDistanceM: number;
  totalDistanceM: number;
  activeSegmentIndex: number;
  activeSegment: TripSegment | null;
  activeVisit: PlaceVisit | null;
  activeVisitProgress: number;
  traveledWaypointIndex: number;
  speedPreset: SpeedPreset;
  effectiveMultiplier: number;
  smartPacing?: boolean;
  altitudeM: number; // Ground elevation + parabolic flight altitude (m)
  groundElevationM: number; // Pre-sampled terrain ground elevation (m)
  flightAltitudeAglM: number; // Parabolic flight arc height above ground (m)
  climbRateMs: number; // Vertical climb/descent rate (m/s)
  lateralG: number; // Lateral cornering acceleration (G)
  isFlightArc: boolean; // True while riding a 3D parabolic flight arc
  flightArcProgress: number; // 0..1 normalized progress along current flight arc
  flightArcIndex: number; // Active flight arc index (-1 if grounded)
  uTurnProximity: number; // 0..1 severity of sharp (>100°) heading reversal within 300m
  activitySubtype: ActivitySubtype; // Fine-grained transit/movement subtype (SUBWAY, TRAM, BUS, RUNNING, etc.)
  signedCurvatureDeg: number; // Signed local turn angle (-180..+180 deg, + right / - left)
  craftRollDeg: number; // Physical cornering roll/bank angle (±18° max)
  accelMps2: number; // Instantaneous longitudinal acceleration dv/dt (m/s²)
  brakeIntensity: number; // 0..1 deceleration brake flare intensity
  isSubway: boolean; // True while traversing an IN_SUBWAY subterranean conduit segment
  cinemaAccelLagM: number; // Spring-damped acceleration lag offset (m) for Cinema Chase
  cinemaCurveLeadDeg: number; // Gentle look-into-turn curve lead (±6°) for Cinema Chase
  ghostActive: boolean; // True when Chrono-Ghost pace duel is active
  ghostProgress: number; // 0..1 spatial progress of ghost craft along active corridor
  ghostLat: number;
  ghostLng: number;
  ghostBearing: number;
  ghostMode: TransportMode;
  ghostDeltaSeconds: number; // activeElapsed - ghostElapsedAtSameProgress (<0 ahead emerald, >0 behind amber)
  ghostOvertakeSeq: number; // Increments whenever player overtakes ghost (delta crosses 0)
}

export type CityVeinsModeFilter = 'all' | 'transit' | 'walk' | 'drive';
export type CityVeinsTimeframe = 'all' | string;
export type CityVeinsPlaybackMode = 'all_flow' | 'heartbeat_24h';

export interface CityVeinsHub {
  id: string;
  name: string;
  lng: number;
  lat: number;
  visits: number;
  peakHour: number; // 0..23
  hourWeights: Float32Array; // length 24, normalized 0..1
}

export interface CityVeinsEdge {
  id: string;
  lng0: number;
  lat0: number;
  lng1: number;
  lat1: number;
  count: number;
  weight: number; // 0.08..1.0 logarithmic
  dominantMode: TransportMode;
  dominantSubtype: ActivitySubtype;
  modeCounts: Record<TransportMode, number>;
  hourBins: Uint16Array; // length 24
  peakHour: number;
}

export interface CityVeinsNetworkResult {
  cacheKey: string;
  timeframe: CityVeinsTimeframe;
  modeFilter: CityVeinsModeFilter;
  availableYears: string[];
  dayCount: number;
  edgeCount: number;
  maxEdgeCount: number;
  edges: CityVeinsEdge[];
  edgesGeoJson: GeoJSON.FeatureCollection;
  hubsGeoJson: GeoJSON.FeatureCollection;
  hubs: CityVeinsHub[];
  hourlyActivity: Float32Array; // length 24, normalized 0..1
  coreBounds: [[number, number], [number, number]];
  pulseBuffer: Float32Array; // pulseCount * 12 floats
  pulseCount: number;
}

export type SpatialViewMode = 'day' | 'veins' | 'globe' | 'swarm' | 'split';

export type SwarmPresetId = 'week' | 'recent5' | 'busiest5' | 'custom';
export type SwarmSpeedPresetId = 'fit30s' | '60x' | '180x' | '360x';
export type SplitCompareMode = 'styles' | 'eras' | 'days';

export interface GlobeAtlasDayRef {
  id: string;
  dateKey: string;
  title: string;
  distanceM: number;
  visitCount: number;
  startLat: number;
  startLng: number;
}

export interface GlobeAtlasPin {
  id: string;
  name: string;
  lng: number;
  lat: number;
  dayCount: number;
  totalKm: number;
  lastVisitedDate: string;
  dayIds: string[];
  days: GlobeAtlasDayRef[];
  weight: number; // 0.2..1.0 logarithmic weight
}

export interface GlobeAtlasArc {
  id: string;
  fromPinId: string;
  toPinId: string;
  fromName: string;
  toName: string;
  isFlight: boolean;
  distanceKm: number;
  count: number;
  weight: number; // 0.2..1.0 logarithmic weight
}

export interface GlobeAtlasResult {
  datasetKey: string;
  pins: GlobeAtlasPin[];
  arcs: GlobeAtlasArc[];
  pinsGeoJson: GeoJSON.FeatureCollection;
  arcsGeoJson: GeoJSON.FeatureCollection;
  totalPlaces: number;
  totalDays: number;
  totalKm: number;
  farthestKmFromHome: number;
  homeCentroid: [number, number]; // [lng, lat]
}

export type MetroTransitMode =
  | 'WALK'
  | 'CYCLE'
  | 'CAR'
  | 'BUS'
  | 'TRAM'
  | 'TRAIN'
  | 'SUBWAY'
  | 'FLIGHT';

export type MetroDensity = 'compact' | 'standard';
export type MetroTimeframe = 'all' | string;
export type MetroThemeId = 'obsidian' | 'paper';
export type MetroLabelAnchor =
  | 'top-right'
  | 'bottom-right'
  | 'top-left'
  | 'bottom-left';

export interface MetroCustomPlacesInput {
  placeNicknames?: Record<string, string>;
  placeCategories?: Record<string, PlaceCategoryId>;
  geocodeCache?: Record<string, string>;
}

export interface MetroStationDayRef {
  dayId: string;
  dateKey: string;
  title: string;
  distanceM: number;
}

export interface MetroStation {
  id: string;
  name: string;
  category: PlaceCategoryId;
  role: PlaceRoleBadge | null;
  isInterchange: boolean;
  lng: number;
  lat: number;
  visits: number;
  totalDwellHours: number;
  peakHour: number; // 0..23
  recentDayIds: string[];
  recentDays: MetroStationDayRef[];
  zone: 1 | 2;
  // Deterministic layout coordinates in 1000x720 virtual SVG viewBox
  x: number;
  y: number;
  degree: number;
  labelAnchor: MetroLabelAnchor;
  labelX: number;
  labelY: number;
}

export interface MetroCorridorModeStat {
  mode: MetroTransitMode;
  label: string;
  trips: number;
  avgDurationSec: number;
  fastestDurationSec: number;
  fastestDayId: string;
  avgDistanceKm: number;
}

export interface MetroCorridorTrack {
  id: string;
  corridorId: string;
  mode: MetroTransitMode;
  offsetUnits: number; // 0 or ±5.5 perpendicular offset
  vertices: Array<[number, number]>; // strictly 0° / 45° / 90° octilinear vertices
  filletRadius: number;
  svgPath: string;
}

export interface MetroCorridor {
  id: string; // `${minId}::${maxId}`
  fromId: string;
  toId: string;
  fromName: string;
  toName: string;
  totalTrips: number;
  dayIds: string[];
  fastestDayId: string;
  fastestDurationSec: number;
  modeStats: MetroCorridorModeStat[];
  tracks: MetroCorridorTrack[];
}

export interface MetroEfficiencyComparison {
  corridorId: string;
  fromId: string;
  toId: string;
  fromName: string;
  toName: string;
  totalTrips: number;
  fasterMode: MetroCorridorModeStat;
  slowerMode: MetroCorridorModeStat;
  modes: MetroCorridorModeStat[];
  savedSec: number;
  fastestDayId: string;
  summaryLabel: string;
}

export interface MetroWeeklyRhythm {
  // 7 rows (0=Mon .. 6=Sun) x 24 columns (0..23), normalized 0..1
  weeklyGrid: number[][];
  busiestDayIndex: number; // 0..6
  busiestDayLabel: string; // 'Mon'..'Sun'
  peakHourStart: number; // 0..23
  peakHourWindow: string; // e.g. 'Thu 17:00–19:00'
  quietestWindow: string; // e.g. 'Sun morning'
  hasActivity: boolean;
}

export interface PersonalMetroMapResult {
  cacheKey: string;
  timeframe: MetroTimeframe;
  density: MetroDensity;
  availableYears: string[];
  viewBoxWidth: number;
  viewBoxHeight: number;
  ringCenter: [number, number];
  zone1Radius: number;
  zone2Radius: number;
  dayCount: number;
  totalCorridorTrips: number;
  activeModes: MetroTransitMode[];
  stations: MetroStation[];
  corridors: MetroCorridor[];
  weeklyRhythm: MetroWeeklyRhythm;
  efficiencyComparisons: MetroEfficiencyComparison[];
}

export type WorkerRequest =
  | { id: number; type: 'PARSE_FILE'; file: File }
  | { id: number; type: 'PARSE_TEXT'; text: string }
  | {
      id: number;
      type: 'LOAD_CHRONOMAP_ARCHIVE';
      buffer: ArrayBuffer;
      fileName: string;
    }
  | { id: number; type: 'GET_TRIP'; tripId: string; viewMode: TimelineViewMode }
  | {
      id: number;
      type: 'GET_TRIP_PREVIEW';
      tripId: string;
      viewMode: TimelineViewMode;
    }
  | { id: number; type: 'GET_FUSION_INDEX' }
  | { id: number; type: 'GET_HEATMAP' }
  | {
      id: number;
      type: 'GET_CITY_VEINS';
      timeframe: CityVeinsTimeframe;
      modeFilter: CityVeinsModeFilter;
      dateRange?: [string, string];
    }
  | {
      id: number;
      type: 'GET_GLOBE_ATLAS';
      placeNicknames?: Record<string, string>;
    }
  | {
      id: number;
      type: 'GET_METRO_MAP';
      timeframe: MetroTimeframe;
      density: MetroDensity;
      customPlaces?: MetroCustomPlacesInput;
    }
  | {
      id: number;
      type: 'MATCH_CORRIDORS';
      tripId: string;
      viewMode: TimelineViewMode;
    };

export type WorkerResponse =
  | { id: number; type: 'PROGRESS'; percent: number; stage: string }
  | {
      id: number;
      type: 'INDEX_READY';
      index: TimelineSummaryIndex;
      initialTrip: Trip | null;
      initialViewMode: TimelineViewMode;
    }
  | { id: number; type: 'TRIP_DATA'; trip: Trip | null }
  | { id: number; type: 'TRIP_PREVIEW_DATA'; preview: TripPreviewData | null }
  | { id: number; type: 'FUSION_INDEX_DATA'; days: TimelineFusionDay[] }
  | { id: number; type: 'HEATMAP_DATA'; geojson: GeoJSON.FeatureCollection }
  | { id: number; type: 'CITY_VEINS_DATA'; network: CityVeinsNetworkResult }
  | { id: number; type: 'GLOBE_ATLAS_DATA'; atlas: GlobeAtlasResult }
  | { id: number; type: 'METRO_MAP_DATA'; metroMap: PersonalMetroMapResult }
  | { id: number; type: 'CORRIDOR_MATCHES_DATA'; result: CorridorMatchResult }
  | { id: number; type: 'ERROR'; message: string };

export interface ToastMessage {
  id: string;
  kind: 'error' | 'info' | 'success';
  title: string;
  description?: string;
}
