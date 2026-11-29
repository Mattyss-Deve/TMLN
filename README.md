# ChronoMap — Private Google Timeline Replay (`v2.1.0`)

A privacy-first, 100% client-side web application, installable PWA, and Capacitor Android app for importing Google Timeline `.json` exports and replaying journeys with a 60fps MapLibre GL animation engine. Zero location data or photos ever leave the device.

## Features

- **Free vs. Pro Tier Architecture, 7-Day Reverse Trial, Play Billing 8.3.0+ & Anti-Tamper Vault (`android/app/src/main/java/com/chronomap/app/ChronoBillingPlugin.kt`, `MainActivity.java`, `src/utils/entitlements.ts`, `src/components/PaywallModal.tsx`)**
  - **Native Android Anti-Tamper & Hardware Vault:** Disables `WebView.setWebContentsDebuggingEnabled(false)` on release builds, verifies APK signing certificate SHA-256 & installer source at startup, stores 7-day reverse trial and subscription state in Android Keystore-backed `EncryptedSharedPreferences` with monotonic `System.currentTimeMillis()` + `SystemClock.elapsedRealtime()` rollback detection, and returns per-session HMAC-SHA256 signed frozen entitlement payloads to JS.
  - **Google Play Billing `8.3.0+` (`billing-ktx:8.3.0`):** Connects with `PendingPurchasesParams` + `enableAutoServiceReconnection()`, queries `"chronomap_pro"` (`"monthly"` and `"annual"` base plans with 7-day Play trial offers), acknowledges valid purchases, and syncs active subscriptions via `queryPurchasesAsync` with a 7-day offline grace window.
  - **Engine-Level Free vs. Pro Enforcement:** Always-free core (40MB+ `Timeline.json`, IndexedDB cache, Wheel Date Selector, Day Inspector, day/place edits, Night & Day maps, Flat 2D & Standard 3D, 60fps playback, Chase/Overview/Free cameras, haptics, Cyber Cyan) vs. Pro tier (Satellite Hybrid, Dynamic Solar Day/Night, 4-Season 3D Engine & particles, Ultra Showcase / Ground AO / Tilt-Shift / >100% Bloom / 2.0x DPR, Drone Chase & Director's Cinema Mode, All-Time Heatmap & Lifetime Stats, 60fps Render Studio Video, watermark-free Route Postcards, and extra themes).
  - **Bespoke Glassmorphic Pro Paywall & Trial Status UI:** `PaywallModal.tsx` with Annual (Save 45%) & Monthly localized plan cards, live trial countdown pills in `LaunchScreen.tsx` and `SettingsModal.tsx`, and 1-tap Restore Purchases.
- **On-Device Google Takeout Photo Co-Import, Sensor-Fusion & 3D Memory Focus (`src/utils/photoStore.ts`, `src/utils/streamingZip.ts`, `src/utils/exifParser.ts`, `src/workers/photoFusion.ts`, `src/workers/photoImport.worker.ts`, `src/components/PhotoImportModal.tsx`, `src/components/PhotoMemoryLightbox.tsx`)**
  - **Update-Safe Isolated Photo Store (`chronomap_photos_v1`):** Stores `PhotoPin` records (`480px` WebP/JPEG baked thumbnails, confidence, route distance, triage status, burst `stackId`) and `dayCoverPhotoIds` in a dedicated IndexedDB database separate from timeline cache so APK updates or re-importing `Timeline.json` never erase linked photos.
  - **Zero-RAM Streaming Takeout `.zip` & Direct Photo Worker:** Reads only the ZIP/ZIP64 EOCD & Central Directory via `file.slice()` + native `DecompressionStream('deflate-raw')` (Three-Pass: Central Directory scan → JSON sidecar metadata fusion → selective `OffscreenCanvas` `480px` thumbnail baking), plus direct multi-photo EXIF/GPS binary parsing and filename timestamp fallback.
  - **Sensor-Fusion & Burst-Moment Stacking:** Automatically filters screenshots/memes (opt-in toggle), snaps noisy GPS shots within `30m` of visited stops (`100%` confidence `<= 35m`), interpolates GPS-less indoor/Metro photos onto the exact timeline spline (`sourceType: 'timeline-inferred'`, `78%` confidence), and clusters rapid burst photos (`< 3 min` & `< 40m`) into stacked moments with best-cover selection.
  - **Confirm/Discard Triage, Day Cover Sync & 3D Memory Focus:** Dual-tab `PhotoImportModal` (Co-Import + Triage with **Confirm**, **Discard**, **Confirm All ≥75%**, and **Set as Day Cover**), Day Cover banner & photo filmstrip synced into `TripSidebar`, 3D floating glass photo pins on `MapCanvas` that smoothly elevate/scale/bloom into focus during playback and open `PhotoMemoryLightbox` on tap, plus choreographed Floating Memory Focus Cards composited directly into **Render Studio** videos (toggled via the `Photo Memories` overlay chip).
- **Hemisphere-Aware 4-Season Engine (`src/utils/seasons.ts`, `src/components/SeasonalParticles.tsx`, `src/components/SeasonBadge.tsx`)**
  - **Automatic Hemisphere Detection & Palettes:** `computeSeasonState(timestampMs, lat, override)` resolves Spring, Summer, Autumn, and Winter automatically from playback date (Mar–May Spring, Jun–Aug Summer, Sep–Nov Autumn, Dec–Feb Winter for `lat >= 0`, inverted by 6 months for Southern Hemisphere `lat < 0`), with manual override (`Auto`, `Spring`, `Summer`, `Autumn`, `Winter`) persisted in Settings and lockable per-export in Render Studio.
  - **3D Seasonal Decorations & Grading (`src/components/MapCanvas.tsx`):** Extruded frosted snow-capped winter roofs (`chronomap-3d-snow-roofs`, `#F1F5F9`), seasonal 3D foliage canopies (`chronomap-3d-foliage` + `chronomap-3d-parks` with sakura pink/chartreuse in Spring, dense emerald in Summer, amber/crimson/gold in Autumn, and frosted silver-evergreen in Winter), corridor-scoped procedural 3D micro-props (blossom clusters, emerald crowns, maple clusters, winter ice spires & glowing lantern plinths at `minzoom: 14`), plus seasonal ground veil, water, building wall/roof, and window-glow grading blended with solar elevation.
  - **60fps Seasonal Atmospheric Particles & Video Compositing:** Shared deterministic particle engine (`56` particles) renders drifting Spring sakura petals, Summer rising golden sun-motes (shifting to glowing amber fireflies below `2°` solar elevation), tumbling 3D-flipping Autumn maple leaves with wind gusts, and Winter multi-depth bokeh snowflakes both live over the map and deterministically inside Render Studio videos.
  - **Season Badges & Controls:** Custom SVG season badges in `TelemetryHUD` and the `TripSidebar` Day Inspector card, plus Season selector and **3D Seasonal Scenery & Particles** toggle in both `SettingsModal` (Graphics tab) and `RenderStudioModal`.
- **Deterministic Render Studio Engine (`src/engine/renderEngine.ts`, `src/components/RenderStudioModal.tsx`, `src/components/MapCanvas.tsx`)**
  - **Main Map Entry & Live Safe-Zone Crop Guide:** Prominent **Render** button directly in `PlaybackDock` opens the three-state studio bottom sheet while displaying a centered translucent **Safe-Zone Crop Frame** (`9:16`, `16:9`, or `1:1`) with rule-of-thirds guides over the live map.
  - **Deterministic Frame-Stepping Capture:** Pre-stages corridor tiles (`2.5s` cap), steps `MapCanvas` synchronously via `seekDeterministicFrame` without React state throttling, composites high-DPI vector HUD overlays onto an offscreen master canvas, and commits exact frames via `captureStream(0)` + `videoTrack.requestFrame()` using hardware-supported **H.264 MP4** (`video/mp4;codecs=avc1`) or **VP9/VP8 WebM** at `6M` / `12M` / `20M` bps.
  - **Studio Controls & Pre-Flight Telemetry:** Full controls for **Length** (`10s`/`15s`/`30s`/`60s` + `5s–120s` custom slider, `Full Day` vs `Active Journey` trim, and **Compress Long Stops** `> 3 min → 0.8s`), **Graphics** (`9:16`/`16:9`/`1:1`, `720p`/`1080p`, bitrate, map style override, 3D scenery toggle, `0.5x–2.0x` route bloom), **Animation Scale** (`Drone Chase`, `Director Orbit`, `Tactical Top-Down`, `Cinematic Sweep`, `0.7x–1.4x` zoom scale, pitch `Auto`/`0°`/`35°`/`55°`/`65°`, `Smooth Ease`/`Linear`/`Speed-Adaptive` motion curves), and **FPS & HUD** (`24`/`30`/`60 fps` + individual toggle chips for Title, Clock, Speed, Distance, Mode Badge, Watermark), with live Pre-Flight dimensions/frames/size/ETA, Active Render Monitor (live thumbnail + circular gauge + cancel), and inline `<video>` Export & Share state.
- **Flagship Editorial Launch Hub (`src/components/LaunchScreen.tsx`, `src/data/pragueDemo.ts`)**
  - Animated dark cartographic coordinate grid and glowing amber/cyan trajectory arcs behind the custom ChronoMap emblem and crisp `v2.1.0` badge.
  - Three tactile entry cards: **Resume Saved Timeline** (auto-detected from IndexedDB with total days, total distance, and date range), **Import Google `Timeline.json`** (`100% On-Device • Offline Private`), and **Interactive Prague Preview** (3-day multi-modal Golden Hour to City Lights showcase).
  - Subtle **Home** launcher icon in the top HUD strip lets you return to the Launch Hub anytime.
- **Split-Screen iPhone-Style 3D Wheel Date Selector & Live Day Inspector (`src/components/TripSidebar.tsx`, `src/workers/timeline.worker.ts`)**
  - **Top Filter Strip:** Quick filter chips (`All`, `Favorites ★`, `On This Day`, `Longest`), horizontal Year/Month jump pills, inline search, and compact `+ Import`.
  - **Left Pane (~38%) — 3D Drum Wheel:** Vertical inertial scroll-snap wheel (`scroll-snap-type: y mandatory`) with cylindrical `rotateX`/scale/opacity falloff around the center selection reticle, crisp up/down single-day step buttons, windowed virtualization for multi-year timelines, and `triggerCrownTick()` mechanical haptics on every day notch crossed.
  - **Right Pane (~62%) — Live Day Inspector Card:** Requests lightweight downsampled route geometry & subtype breakdowns lazily from the worker (`GET_TRIP_PREVIEW`) and displays a crisp SVG **Area Mini-Map Preview** (with aspect-corrected route paths, start/end markers, visit pins, and neighborhood context), inline editable **Rename Day** title, **Favorite Star** toggle, 2-tap **Delete Day** confirm, day stats, custom vector transport icons/pills (`Subway`, `Tram`, `Bus`, `Train`, `Walk`, `Car`, `Cycling`, `Flight`), and a primary **Play Day** CTA.
- **Update-Safe Persistent Day Metadata (`src/utils/userDataStore.ts`)**
  - Persists `favoriteDayIds`, `customDayTitles`, `deletedDayIds`, and `placeNicknames` under version-stable key `chronomap_user_days_v1` in `localStorage` mirrored to IndexedDB (`chronomap_user_metadata_v1`) so APK updates and re-importing a `Timeline.json` never wipe user customizations. Automatically migrates prior `v1.2–v1.7` starred entries and nicknames.
- **3D & 2D Scenery Details + Choreographed Intro Fly-In (`src/components/MapCanvas.tsx`, `src/engine/animationController.ts`)**
  - **3D Scenery Enhancements:** Low-height 3D park & forest canopy relief extrusions (`chronomap-3d-parks`, `chronomap-3d-canopy`), rooftop rim-light outlines (`chronomap-3d-roof-rim`), ground-contact ambient occlusion building shadows (`chronomap-3d-building-shadows`), and warm architectural window-light shimmer (`chronomap-3d-window-lights`) on tall buildings during dusk/night.
  - **2D Swiss Cartographic Mode:** When 3D Mode is OFF, renders crisp architectural building footprints (`chronomap-2d-building-footprints`, `chronomap-2d-building-outlines`) with soft offset ground shadows (`chronomap-2d-building-shadows`), enhanced road/bridge casings (`chronomap-2d-road-casings`) & dashed rail tracks (`chronomap-2d-rail-lines`), and speed-graded route coloring (`getSpeedGradeColor`).
  - **Choreographed `1.1s` Route Intro Fly-In:** After Corridor Pre-Staging finishes, executes a smooth `1.1s` cubic ease-out camera glide from an elevated overview down to the starting puck while pulsing the route ahead before launching playback.
- **Dedicated General & Graphics Tabs in Settings (`src/components/SettingsModal.tsx`, `src/utils/settings.ts`)**
  - **General:** Accent Theme, Units (`km`/`mi`), Route Stroke Width, Watch-Crown Haptics, Solar Sync, and **Restore Deleted Days**.
  - **Graphics:** 1-tap quality presets (*Battery Saver*, *Balanced (60fps)*, *Ultra Showcase*) plus live custom toggles for *3D Scenery & Night Window Lights*, *Building Ground Shadows*, *2D Cartographic Footprints & Speed Tint*, *Tilt-Shift Diorama Vignette*, *Route Bloom & Glow Intensity* (`0%`–`150%`), and *Render Resolution Cap* (`1.0x`, `1.5x`, `2.0x` DPR via `map.setPixelRatio`).
- **Multi-Schema Web Worker Parser & Instant IndexedDB Persistence (`src/workers/timelineParser.ts`, `src/utils/storage.ts`)**
  - Supports **On-Device `Timeline.json`**, **Classic Semantic Location History**, and **Raw `Records.json`** with spike filtering, `hierarchyLevel` deduplication, `~3m` simplification, and local IndexedDB caching (`chronomap-cache-v1`).
- **Dynamic Full-Scene Day/Night Cycle, Kinetic Comet-Tail, Spring Camera, Cinema Mode & Export (`src/utils/solar.ts`, `src/engine/springCamera.ts`, `src/components/CinemaOverlay.tsx`, `src/utils/postcard.ts`, `src/utils/reelExporter.ts`)**
  - 4 map modes (**Night**, **Day**, **Satellite**, **Dynamic**), live Sun/Moon horizon arc, 3-layer comet-tail ribbon + 3D banking chevron puck + vertical stop beacons, critically damped spring-damper camera with look-ahead & speed breathing, Director's Cinema Mode (`2.39:1`), `1080×1350` Route Postcard export, and automated `9:16` `720×1280` Video Reel export.

## Local Development

```bash
npm install
npm test
npm run build
npm run dev
```

Regenerate Android adaptive launcher icons & PWA icons (requires Pillow):

```bash
python scripts/generate_app_icons.py
```

## Versioning Convention

ChronoMap follows **Semantic Versioning (`MAJOR.MINOR.PATCH`)**. When cutting a new release, bump all three version locations together before syncing Android:

1. **`package.json`**: update `"version": "X.Y.Z"`.
2. **`android/app/build.gradle`**: increment `versionCode` by `1` (monotonic integer required by Android for in-place APK upgrades; keep `signingConfigs.debug` / `chronomap-debug.keystore` untouched) and update `versionName "X.Y.Z"`.
3. **`src/utils/settings.ts`**: update `export const APP_VERSION = 'vX.Y.Z';` (displayed in `LaunchScreen`, `SettingsModal`, `TripSidebar`, and exported Route Postcards).

## GitHub Actions & Android APK Builds

- **GitHub Pages Web/PWA Deploy (`.github/workflows/deploy.yml`):** Automatically builds `dist/` and deploys to GitHub Pages on pushes to `main`/`master`.
- **Automated Android APK Build (`.github/workflows/build-apk.yml`):** Runs `npm ci && npm run build && npx cap sync android`, signs debug APKs consistently using `android/app/chronomap-debug.keystore` for seamless in-place updates without wiping app data, compiles `android/app/build/outputs/apk/debug/app-debug.apk` with Java 21 (Temurin) + Gradle, and uploads it as the **`ChronoMap-APK`** workflow artifact.
