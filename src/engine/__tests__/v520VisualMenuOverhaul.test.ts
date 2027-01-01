import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  AcousticWaveArt,
  ASPECT_RATIO_ICON_IDS,
  AspectRatioIcon,
  Buildings3DArt,
  CAMERA_RIG_ART_IDS,
  CameraRigArt,
  Crafts3DArt,
  EarthGlobeMiniArt,
  MAP_STYLE_ART_IDS,
  MapStyleTileArt,
  PRINT_EDITION_ART_IDS,
  PrintEditionArt,
  QUALITY_TIER_IDS,
  QualityTierArt,
  SEASON_ART_IDS,
  SeasonsArt,
  StopRingsArt,
  TIMELINE_MODE_ART_IDS,
  TimelineModeArt,
} from '../../components/hub/VisualArtwork';
import {
  buildSignatureLookPatch,
  MapVisualsSheet,
} from '../../components/MapVisualsSheet';
import {
  SETTINGS_TABS,
  SettingsModal,
} from '../../components/SettingsModal';
import { hasAccess, UNLOCKED_ENTITLEMENT } from '../../utils/entitlements';
import { APP_VERSION, DEFAULT_SETTINGS } from '../../utils/settings';

const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/u;

describe('ChronoMap v5.2.0 — 1. VisualArtwork Pure SVG Rendering Integrity', () => {
  it('renders all 6 MapStyleTileArt styles, 3 QualityTierArt tiers, 4 PrintEditionArt editions, TimelineModeArt, CameraRigArt, AspectRatioIcon, and world previews cleanly with valid viewBoxes and zero emojis', () => {
    expect(MAP_STYLE_ART_IDS).toHaveLength(6);
    for (const styleId of MAP_STYLE_ART_IDS) {
      const html = renderToStaticMarkup(createElement(MapStyleTileArt, { styleId }));
      expect(html).toContain('<svg');
      expect(html).toContain('viewBox="0 0 120 64"');
      expect(html).toContain('</svg>');
      expect(EMOJI_RE.test(html), `Emoji in MapStyleTileArt(${styleId})`).toBe(false);
    }

    expect(QUALITY_TIER_IDS).toHaveLength(3);
    for (const tier of QUALITY_TIER_IDS) {
      const html = renderToStaticMarkup(createElement(QualityTierArt, { tier }));
      expect(html).toContain('<svg');
      expect(html).toContain('viewBox="0 0 120 60"');
      expect(EMOJI_RE.test(html)).toBe(false);
    }

    expect(PRINT_EDITION_ART_IDS).toHaveLength(4);
    for (const edition of PRINT_EDITION_ART_IDS) {
      const html = renderToStaticMarkup(createElement(PrintEditionArt, { edition }));
      expect(html).toContain('<svg');
      expect(html).toContain('viewBox="0 0 100 124"');
      expect(EMOJI_RE.test(html)).toBe(false);
    }

    expect(TIMELINE_MODE_ART_IDS).toEqual(['story', 'clock']);
    for (const mode of TIMELINE_MODE_ART_IDS) {
      const html = renderToStaticMarkup(createElement(TimelineModeArt, { mode }));
      expect(html).toContain('viewBox="0 0 140 54"');
      expect(EMOJI_RE.test(html)).toBe(false);
    }

    expect(CAMERA_RIG_ART_IDS).toEqual(['CHASE', 'FREE', 'OVERVIEW']);
    for (const mode of CAMERA_RIG_ART_IDS) {
      const html = renderToStaticMarkup(createElement(CameraRigArt, { mode }));
      expect(html).toContain('viewBox="0 0 96 56"');
      expect(EMOJI_RE.test(html)).toBe(false);
    }

    expect(ASPECT_RATIO_ICON_IDS).toEqual(['9:16', '16:9', '3:4', '2:3', '1:1']);
    for (const aspect of ASPECT_RATIO_ICON_IDS) {
      const html = renderToStaticMarkup(createElement(AspectRatioIcon, { aspect }));
      expect(html).toContain('viewBox="0 0 24 24"');
      expect(EMOJI_RE.test(html)).toBe(false);
    }

    for (const season of SEASON_ART_IDS) {
      const html = renderToStaticMarkup(createElement(SeasonsArt, { season }));
      expect(html).toContain('viewBox="0 0 32 32"');
      expect(EMOJI_RE.test(html)).toBe(false);
    }

    for (const el of [
      createElement(Buildings3DArt, { cutoff: 'WIDE' }),
      createElement(Crafts3DArt),
      createElement(StopRingsArt),
      createElement(EarthGlobeMiniArt),
      createElement(AcousticWaveArt, { intensity: 75, active: true }),
    ]) {
      const html = renderToStaticMarkup(el);
      expect(html).toContain('<svg');
      expect(html).toContain('viewBox="');
      expect(EMOJI_RE.test(html)).toBe(false);
    }
  });
});

describe('ChronoMap v5.2.0 — 2. SettingsModal 4-Tab Architecture, Inline 3D Cutoff & Collapsed Diagnostics', () => {
  const baseProps = {
    isOpen: true,
    onClose: () => {},
    settings: {
      ...DEFAULT_SETTINGS,
      enable3D: true,
      graphics: { ...DEFAULT_SETTINGS.graphics, scenery3D: true },
    },
    onUpdateSettings: () => {},
    deletedDayCount: 2,
    onRestoreDeletedDays: () => {},
    savedFileName: 'Timeline.json',
    dayCount: 180,
    totalDistanceM: 4_250_000,
    onOpenOptimizerStudio: () => {},
  };

  it('exposes exact 4-tab navigation (Visuals, Audio, Playback, Data), reveals 3D cutoff only when 3D is ON, and collapses Engine & Diagnostics by default', () => {
    expect(SETTINGS_TABS.map((t) => t.label)).toEqual([
      'Visuals',
      'Audio',
      'Playback',
      'Data',
    ]);

    // Visuals tab with 3D Buildings ON
    const visualsOnHtml = renderToStaticMarkup(
      createElement(SettingsModal, { ...baseProps, initialTab: 'VISUALS' })
    );
    expect(visualsOnHtml).toContain('Visuals');
    expect(visualsOnHtml).toContain('Audio');
    expect(visualsOnHtml).toContain('Playback');
    expect(visualsOnHtml).toContain('Data');
    expect(visualsOnHtml).toContain('Performance');
    expect(visualsOnHtml).toContain('Balanced');
    expect(visualsOnHtml).toContain('Ultra');
    expect(visualsOnHtml).toContain('3D Buildings');
    expect(visualsOnHtml).toContain('3D building emergence');
    expect(visualsOnHtml).toContain('Engine &amp; Diagnostics');
    // Collapsed by default: aria-expanded="false" and inner Performance Overlay hidden
    expect(visualsOnHtml).toContain('aria-expanded="false"');
    expect(visualsOnHtml).not.toContain('Toggle Performance Overlay');

    // Visuals tab with 3D Buildings OFF hides inline emergence cutoff control
    const visualsOffHtml = renderToStaticMarkup(
      createElement(SettingsModal, {
        ...baseProps,
        settings: { ...DEFAULT_SETTINGS, enable3D: false },
        initialTab: 'VISUALS',
      })
    );
    expect(visualsOffHtml).not.toContain('3D building emergence');

    // Audio tab exposes live sound preview chips
    const audioHtml = renderToStaticMarkup(
      createElement(SettingsModal, { ...baseProps, initialTab: 'AUDIO' })
    );
    expect(audioHtml).toContain('3D Spatial Foley');
    expect(audioHtml).toContain('Foley Intensity');
    expect(audioHtml).toContain('Walk');
    expect(audioHtml).toContain('Tram');
    expect(audioHtml).toContain('Subway');
    expect(audioHtml).toContain('Flight');
    expect(audioHtml).toContain('UI Micro-Clicks');
    expect(audioHtml).toContain('Haptic Detents');

    // Playback tab exposes Story-Time vs 24h Real Time and Camera rigs
    const playbackHtml = renderToStaticMarkup(
      createElement(SettingsModal, { ...baseProps, initialTab: 'PLAYBACK' })
    );
    expect(playbackHtml).toContain('Story-Time');
    expect(playbackHtml).toContain('24h Real Time');
    expect(playbackHtml).toContain('World Awakening Entry');
    expect(playbackHtml).toContain('Auto-Dim HUD While Playing');

    // Data tab exposes archive metrics, import CTA, tile cache clear, and guarded reset
    const dataHtml = renderToStaticMarkup(
      createElement(SettingsModal, { ...baseProps, initialTab: 'DATA' })
    );
    expect(dataHtml).toContain('Import New Timeline.json');
    expect(dataHtml).toContain('Clear Map Tile Cache');
    expect(dataHtml).toContain('Reset Custom Place Names &amp; Favorites');
    expect(dataHtml).toContain('96 MB');
    expect(dataHtml).toContain(`ChronoMap ${APP_VERSION} · 100% Offline Archive`);
  });
});

describe('ChronoMap v5.2.0 — 3. MapVisualsSheet Dynamic Solar Scrubber & Style Selection', () => {
  const baseVisualsProps = {
    isOpen: true,
    onClose: () => {},
    onUpdateSettings: () => {},
    cameraMode: 'CHASE' as const,
    onSelectCameraMode: () => {},
    hasActiveTrip: true,
    corridorMatch: null,
    ghostMode: 'OFF' as const,
    onSelectGhostMode: () => {},
    solarPreviewHour: null,
    onChangeSolarPreviewHour: () => {},
    liveSolarHour: 14.5,
    liveSolarPhase: 'Daylight' as const,
  };

  it('shows the Dynamic Sun Scrubber ONLY when Dynamic map style is active and updates style patches cleanly', () => {
    const darkHtml = renderToStaticMarkup(
      createElement(MapVisualsSheet, {
        ...baseVisualsProps,
        settings: { ...DEFAULT_SETTINGS, mapStyle: 'DARK' },
      })
    );
    expect(darkHtml).toContain('Dynamic Cinema');
    expect(darkHtml).toContain('Midnight Flight');
    expect(darkHtml).toContain('Museum Clay');
    expect(darkHtml).toContain('Telemetry');
    expect(darkHtml).not.toContain('Preview Sun Time');

    const dynamicHtml = renderToStaticMarkup(
      createElement(MapVisualsSheet, {
        ...baseVisualsProps,
        settings: { ...DEFAULT_SETTINGS, mapStyle: 'DYNAMIC' },
      })
    );
    expect(dynamicHtml).toContain('Preview Sun Time');
    expect(dynamicHtml).toContain('14:30');
    expect(dynamicHtml).toContain('Dawn');
    expect(dynamicHtml).toContain('Midday');

    const clayPatch = buildSignatureLookPatch(DEFAULT_SETTINGS, 'MUSEUM_CLAY');
    expect(clayPatch.mapStyle).toBe('clay');
    expect(clayPatch.enable3D).toBe(true);

    const dynPatch = buildSignatureLookPatch(DEFAULT_SETTINGS, 'DYNAMIC_CINEMA');
    expect(dynPatch.mapStyle).toBe('DYNAMIC');
    expect(dynPatch.enable3D).toBe(true);
  });
});

describe('ChronoMap v5.2.0 — 4. Codebase Zero-Emoji, Zero-FBO & Build/Signing Regression Guard', () => {
  it('enforces zero emojis, zero neon/blur slop, zero banned FBO properties, and v5.2.0 / versionCode 36 invariants', () => {
    expect(APP_VERSION).toBe('v5.2.0');
    expect(UNLOCKED_ENTITLEMENT.isPro).toBe(true);
    expect(hasAccess('print_studio_4k')).toBe(true);

    const pkg = JSON.parse(
      readFileSync(resolve(process.cwd(), 'package.json'), 'utf8')
    ) as { version: string; dependencies: Record<string, string> };
    expect(pkg.version).toBe('5.2.0');
    expect(Object.keys(pkg.dependencies).sort()).toEqual([
      '@capacitor/android',
      '@capacitor/core',
      '@capacitor/haptics',
      'lucide-react',
      'maplibre-gl',
      'react',
      'react-dom',
    ]);

    const gradle = readFileSync(
      resolve(process.cwd(), 'android/app/build.gradle'),
      'utf8'
    );
    expect(gradle).toContain('versionCode 36');
    expect(gradle).toContain('versionName "5.2.0"');
    expect(gradle).toContain('chronomap-debug.keystore');
    expect(gradle).toContain('com.android.billingclient:billing:8.3.0');

    const walkTsx = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walkTsx(full));
        else if (entry.name.endsWith('.tsx')) out.push(full);
      }
      return out;
    };

    const slopRe =
      /(shadow-(cyan|sky|purple|amber|emerald|rose|violet|indigo|fuchsia)-|drop-shadow-\[0_0_|bg-clip-text|backdrop-blur|backdrop-filter\s*:|animate-pulse)/;
    const fboRe =
      /(line-layer-blend|line-layer-opacity|fill-layer-blend|fill-layer-opacity)/;

    for (const file of walkTsx(resolve(process.cwd(), 'src/components'))) {
      const src = readFileSync(file, 'utf8');
      expect(EMOJI_RE.test(src), `Raw emoji found in ${file}`).toBe(false);
      const codeOnly = src
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      expect(slopRe.test(codeOnly), `Neon/blur/pulse slop in ${file}`).toBe(false);
      expect(fboRe.test(codeOnly), `Banned FBO property in ${file}`).toBe(false);
    }
  });
});
