export type FeatureArtworkKey =
  | 'EARTH_GLOBE'
  | 'CITY_VEINS'
  | 'TIME_SWARM'
  | 'SPLIT_WIPE'
  | 'LIFE_METRO_MAP'
  | 'STATS'
  | 'RENDER_STUDIO'
  | 'YEAR_IN_MOTION'
  | 'PRINT_STUDIO';

export const FEATURE_ARTWORK_KEYS: readonly FeatureArtworkKey[] = [
  'EARTH_GLOBE',
  'CITY_VEINS',
  'TIME_SWARM',
  'SPLIT_WIPE',
  'LIFE_METRO_MAP',
  'STATS',
  'RENDER_STUDIO',
  'YEAR_IN_MOTION',
  'PRINT_STUDIO',
] as const;

interface ArtProps {
  className?: string;
}

const DEFAULT_ART_CLASS = 'w-full h-full block';

/**
 * 1. Earth Globe — Dark curved planetary limb, subtle cerulean atmosphere rim,
 *    golden twilight terminator curve, glowing constellation nodes & geodesic arc.
 */
export function EarthGlobeArt({ className = DEFAULT_ART_CLASS }: ArtProps) {
  return (
    <svg
      viewBox="0 0 180 96"
      preserveAspectRatio="xMidYMid slice"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <radialGradient id="cm-globe-atmo" cx="50%" cy="108%" r="74%">
          <stop offset="56%" stopColor="#0D1626" />
          <stop offset="76%" stopColor="#1B3C63" />
          <stop offset="86%" stopColor="#38BDF8" stopOpacity="0.48" />
          <stop offset="100%" stopColor="#0D0F14" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="cm-globe-body" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#16243A" />
          <stop offset="55%" stopColor="#0E1420" />
          <stop offset="100%" stopColor="#090B10" />
        </linearGradient>
      </defs>

      <rect width="180" height="96" fill="#0D0F14" />
      {/* Subtle orbital stars */}
      <circle cx="22" cy="18" r="0.9" fill="#F4F5F7" opacity="0.35" />
      <circle cx="48" cy="12" r="0.7" fill="#F4F5F7" opacity="0.24" />
      <circle cx="144" cy="16" r="0.9" fill="#F4F5F7" opacity="0.32" />
      <circle cx="162" cy="28" r="0.7" fill="#F4F5F7" opacity="0.22" />
      <circle cx="122" cy="10" r="0.8" fill="#38BDF8" opacity="0.38" />

      {/* Atmosphere limb */}
      <circle cx="90" cy="112" r="88" fill="url(#cm-globe-atmo)" />
      {/* Planetary body */}
      <circle
        cx="90"
        cy="112"
        r="82"
        fill="url(#cm-globe-body)"
        stroke="rgba(56, 189, 248, 0.44)"
        strokeWidth="1.2"
      />

      {/* Latitude / meridian architectural arcs */}
      <path
        d="M 24 70 Q 90 48 156 70"
        fill="none"
        stroke="rgba(255,255,255,0.07)"
        strokeWidth="0.9"
      />
      <path
        d="M 46 38 Q 90 58 134 38"
        fill="none"
        stroke="rgba(255,255,255,0.05)"
        strokeWidth="0.8"
      />

      {/* Golden twilight terminator curve */}
      <path
        d="M 74 30 Q 102 62 94 96"
        fill="none"
        stroke="#F4A261"
        strokeOpacity="0.65"
        strokeWidth="1.4"
      />
      <path
        d="M 74 30 Q 102 62 94 96 L 180 96 L 180 30 Z"
        fill="#07090E"
        opacity="0.46"
      />

      {/* Delicate geodesic flight arc */}
      <path
        d="M 52 68 Q 92 28 136 60"
        fill="none"
        stroke="#38BDF8"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeDasharray="3 2.5"
      />

      {/* Constellation city nodes */}
      <circle cx="52" cy="68" r="5" fill="#F4A261" opacity="0.24" />
      <circle cx="52" cy="68" r="2.3" fill="#FDEFD4" />
      <circle cx="98" cy="54" r="3.6" fill="#38BDF8" opacity="0.22" />
      <circle cx="98" cy="54" r="1.8" fill="#F4F5F7" />
      <circle cx="136" cy="60" r="4.5" fill="#38BDF8" opacity="0.26" />
      <circle cx="136" cy="60" r="2.1" fill="#F4F5F7" />
    </svg>
  );
}

/**
 * 2. City Veins — Layered street-network arteries in cyan/emerald/amber weights
 *    with soft pulse dots and a 24h waveform hairline along the base.
 */
export function CityVeinsArt({ className = DEFAULT_ART_CLASS }: ArtProps) {
  return (
    <svg
      viewBox="0 0 180 96"
      preserveAspectRatio="xMidYMid slice"
      className={className}
      aria-hidden="true"
    >
      <rect width="180" height="96" fill="#0D0F14" />
      {/* Subtle city block context */}
      <path
        d="M 0 28 H 180 M 0 54 H 180 M 44 0 V 76 M 102 0 V 76 M 148 0 V 76"
        stroke="rgba(255,255,255,0.035)"
        strokeWidth="0.8"
      />

      {/* Secondary emerald & amber arterial streets */}
      <path
        d="M 16 64 L 54 44 L 84 48 L 122 26 L 164 32"
        fill="none"
        stroke="#34D399"
        strokeOpacity="0.62"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M 28 18 L 62 34 L 96 62 L 154 58"
        fill="none"
        stroke="#FBBF24"
        strokeOpacity="0.68"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M 76 12 L 84 48 L 116 68"
        fill="none"
        stroke="#A78BFA"
        strokeOpacity="0.58"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      {/* Primary cyan / champagne high-frequency artery */}
      <path
        d="M 12 52 L 54 44 L 96 34 L 136 44 L 170 20"
        fill="none"
        stroke="#38BDF8"
        strokeOpacity="0.30"
        strokeWidth="5.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M 12 52 L 54 44 L 96 34 L 136 44 L 170 20"
        fill="none"
        stroke="#FDEFD4"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      {/* Recurring hub rings + pulse dots */}
      <circle cx="54" cy="44" r="5.5" fill="rgba(253,239,212,0.14)" stroke="#FDEFD4" strokeWidth="1.2" />
      <circle cx="96" cy="34" r="4.5" fill="rgba(56,189,248,0.18)" stroke="#38BDF8" strokeWidth="1.1" />
      <circle cx="136" cy="44" r="2.2" fill="#F4F5F7" />
      <circle cx="72" cy="44" r="1.9" fill="#34D399" />
      <circle cx="118" cy="59" r="1.9" fill="#FBBF24" />

      {/* 24h heartbeat sparkline hairline along base */}
      <line x1="12" y1="84" x2="168" y2="84" stroke="rgba(255,255,255,0.10)" strokeWidth="1" />
      <path
        d="M 12 84 L 34 83 Q 48 83 58 75 T 82 78 T 110 73 T 136 80 L 168 83"
        fill="none"
        stroke="#38BDF8"
        strokeOpacity="0.72"
        strokeWidth="1.25"
        strokeLinecap="round"
      />
      <circle cx="110" cy="73" r="2.2" fill="#F4F5F7" />
    </svg>
  );
}

/**
 * 3. Time Swarm — 4 distinct color-coded paths converging across a subtle
 *    street grid with tapered comet tails and a minimal shared-clock badge.
 */
export function TimeSwarmArt({ className = DEFAULT_ART_CLASS }: ArtProps) {
  return (
    <svg
      viewBox="0 0 180 96"
      preserveAspectRatio="xMidYMid slice"
      className={className}
      aria-hidden="true"
    >
      <rect width="180" height="96" fill="#0D0F14" />
      {/* Subtle architectural grid */}
      <path
        d="M 0 24 H 180 M 0 48 H 180 M 0 72 H 180 M 36 0 V 96 M 72 0 V 96 M 108 0 V 96 M 144 0 V 96"
        stroke="rgba(255,255,255,0.04)"
        strokeWidth="0.8"
      />

      {/* 4 ghost day corridors */}
      <path d="M 16 74 Q 58 58 96 48 T 160 28" fill="none" stroke="#38BDF8" strokeOpacity="0.26" strokeWidth="1.4" />
      <path d="M 22 22 Q 66 36 100 50 T 158 68" fill="none" stroke="#F59E0B" strokeOpacity="0.26" strokeWidth="1.4" />
      <path d="M 18 52 Q 64 46 104 42 T 164 44" fill="none" stroke="#34D399" strokeOpacity="0.26" strokeWidth="1.4" />
      <path d="M 44 84 Q 80 62 114 44 T 150 18" fill="none" stroke="#FB7185" strokeOpacity="0.26" strokeWidth="1.4" />

      {/* Tapered comet tails + bright craft chevrons */}
      <path d="M 70 54 L 106 45" fill="none" stroke="#38BDF8" strokeWidth="2.4" strokeLinecap="round" />
      <circle cx="108" cy="45" r="3" fill="#38BDF8" />
      <circle cx="108" cy="45" r="1.3" fill="#F4F5F7" />

      <path d="M 68 39 L 98 49" fill="none" stroke="#F59E0B" strokeWidth="2.4" strokeLinecap="round" />
      <circle cx="100" cy="50" r="3" fill="#F59E0B" />
      <circle cx="100" cy="50" r="1.3" fill="#F4F5F7" />

      <path d="M 88 43 L 122 42" fill="none" stroke="#34D399" strokeWidth="2.4" strokeLinecap="round" />
      <circle cx="124" cy="42" r="3" fill="#34D399" />
      <circle cx="124" cy="42" r="1.3" fill="#F4F5F7" />

      <path d="M 96 53 L 120 38" fill="none" stroke="#FB7185" strokeWidth="2.2" strokeLinecap="round" />
      <circle cx="122" cy="37" r="2.8" fill="#FB7185" />
      <circle cx="122" cy="37" r="1.2" fill="#F4F5F7" />

      {/* Minimal shared-clock badge */}
      <rect x="12" y="10" width="44" height="17" rx="5" fill="#181B20" stroke="rgba(255,255,255,0.12)" strokeWidth="0.9" />
      <text
        x="34"
        y="21.5"
        textAnchor="middle"
        fontSize="8.5"
        fontWeight="600"
        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
        fill="#F4F5F7"
      >
        08:45
      </text>
    </svg>
  );
}

/**
 * 4. Split Wipe — Warm Clay architectural blocks on the left, midnight dark
 *    blocks with a glowing route on the right, divided by an alabaster handle.
 */
export function SplitWipeArt({ className = DEFAULT_ART_CLASS }: ArtProps) {
  return (
    <svg
      viewBox="0 0 180 96"
      preserveAspectRatio="xMidYMid slice"
      className={className}
      aria-hidden="true"
    >
      {/* Left pane: Warm Clay architectural blocks */}
      <rect x="0" y="0" width="90" height="96" fill="#DDD6CA" />
      <rect x="14" y="14" width="22" height="16" rx="2" fill="#F3EFE8" stroke="#C6BEB0" strokeWidth="1" />
      <rect x="44" y="10" width="28" height="22" rx="2" fill="#F6F3ED" stroke="#C6BEB0" strokeWidth="1" />
      <rect x="18" y="44" width="26" height="18" rx="2" fill="#ECE6DC" stroke="#C6BEB0" strokeWidth="1" />
      <rect x="52" y="56" width="24" height="20" rx="2" fill="#F3EFE8" stroke="#C6BEB0" strokeWidth="1" />
      <path d="M 10 78 L 46 60 L 90 46" fill="none" stroke="#181B20" strokeWidth="2.4" strokeLinecap="round" />

      {/* Right pane: Midnight obsidian blocks + bright route */}
      <rect x="90" y="0" width="90" height="96" fill="#0D0F14" />
      <rect x="104" y="12" width="24" height="18" rx="2" fill="#181B20" stroke="rgba(255,255,255,0.08)" strokeWidth="1" />
      <rect x="138" y="16" width="26" height="16" rx="2" fill="#1C2028" stroke="rgba(255,255,255,0.08)" strokeWidth="1" />
      <rect x="108" y="58" width="28" height="20" rx="2" fill="#181B20" stroke="rgba(255,255,255,0.08)" strokeWidth="1" />
      <rect x="146" y="48" width="22" height="24" rx="2" fill="#151820" stroke="rgba(255,255,255,0.07)" strokeWidth="1" />
      <path d="M 90 46 L 132 34 L 168 20" fill="none" stroke="#38BDF8" strokeOpacity="0.28" strokeWidth="6" strokeLinecap="round" />
      <path d="M 90 46 L 132 34 L 168 20" fill="none" stroke="#38BDF8" strokeWidth="2.4" strokeLinecap="round" />

      {/* Center vertical alabaster hairline & circular grab handle */}
      <line x1="90" y1="0" x2="90" y2="96" stroke="#F4F5F7" strokeOpacity="0.85" strokeWidth="1.4" />
      <circle cx="90" cy="48" r="9.5" fill="#111317" stroke="#F4F5F7" strokeWidth="1.4" />
      <path d="M 88 44 V 52 M 92 44 V 52" stroke="#F4F5F7" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

/**
 * 5. Life Metro Map — Massimo Vignelli 0/45/90-degree octilinear transit lines
 *    with crisp white/obsidian interchange roundels.
 */
export function MetroMapArt({ className = DEFAULT_ART_CLASS }: ArtProps) {
  return (
    <svg
      viewBox="0 0 180 96"
      preserveAspectRatio="xMidYMid slice"
      className={className}
      aria-hidden="true"
    >
      <rect width="180" height="96" fill="#0D0F14" />
      {/* Subtle concentric Zone ring */}
      <circle cx="90" cy="48" r="34" fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="1" strokeDasharray="3 4" />

      {/* 0 / 45 / 90 degree octilinear lines */}
      <path
        d="M 18 68 H 58 L 82 44 H 160"
        fill="none"
        stroke="#38BDF8"
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M 32 22 L 58 48 H 112 L 136 72 H 164"
        fill="none"
        stroke="#FBBF24"
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M 82 14 V 78"
        fill="none"
        stroke="#34D399"
        strokeWidth="3.2"
        strokeLinecap="round"
      />

      {/* Regular & Interchange roundels */}
      <circle cx="34" cy="68" r="3.6" fill="#0D0F14" stroke="#F4F5F7" strokeWidth="1.8" />
      <circle cx="136" cy="44" r="3.6" fill="#0D0F14" stroke="#F4F5F7" strokeWidth="1.8" />
      <circle cx="136" cy="72" r="3.6" fill="#0D0F14" stroke="#F4F5F7" strokeWidth="1.8" />
      <circle cx="82" cy="24" r="3.6" fill="#0D0F14" stroke="#F4F5F7" strokeWidth="1.8" />

      {/* Primary Interchange double roundel */}
      <circle cx="82" cy="44" r="6.2" fill="#0D0F14" stroke="#F4F5F7" strokeWidth="2.4" />
      <circle cx="82" cy="44" r="2.1" fill="#F4F5F7" />
    </svg>
  );
}

/**
 * 6. Lifetime Stats — Quiet Swiss editorial metric bars and proportional
 *    transport mode ribbon.
 */
export function StatsArt({ className = DEFAULT_ART_CLASS }: ArtProps) {
  return (
    <svg
      viewBox="0 0 180 96"
      preserveAspectRatio="xMidYMid slice"
      className={className}
      aria-hidden="true"
    >
      <rect width="180" height="96" fill="#0D0F14" />

      {/* Subtle baseline grid */}
      <line x1="16" y1="24" x2="164" y2="24" stroke="rgba(255,255,255,0.06)" strokeWidth="0.9" />
      <line x1="16" y1="46" x2="164" y2="46" stroke="rgba(255,255,255,0.06)" strokeWidth="0.9" />
      <line x1="16" y1="68" x2="164" y2="68" stroke="rgba(255,255,255,0.08)" strokeWidth="1" />

      {/* Architectural vertical metric bars */}
      <rect x="22" y="48" width="12" height="20" rx="2.5" fill="#21252C" />
      <rect x="40" y="34" width="12" height="34" rx="2.5" fill="#272B33" />
      <rect x="58" y="40" width="12" height="28" rx="2.5" fill="#21252C" />
      <rect x="76" y="20" width="12" height="48" rx="2.5" fill="#38BDF8" />
      <rect x="94" y="30" width="12" height="38" rx="2.5" fill="#34D399" />
      <rect x="112" y="38" width="12" height="30" rx="2.5" fill="#272B33" />
      <rect x="130" y="26" width="12" height="42" rx="2.5" fill="#FBBF24" />
      <rect x="148" y="44" width="12" height="24" rx="2.5" fill="#21252C" />

      {/* Proportional transport mode ribbon */}
      <rect x="16" y="78" width="60" height="5" rx="2.5" fill="#38BDF8" />
      <rect x="80" y="78" width="42" height="5" rx="2.5" fill="#34D399" />
      <rect x="126" y="78" width="24" height="5" rx="2.5" fill="#FBBF24" />
      <rect x="154" y="78" width="10" height="5" rx="2.5" fill="#A78BFA" />
    </svg>
  );
}

/**
 * 7. Reel Studio — Minimalist 9:16 viewfinder corner brackets framing a
 *    sweeping curved journey line and keyframe diamonds.
 */
export function ReelStudioArt({ className = DEFAULT_ART_CLASS }: ArtProps) {
  return (
    <svg
      viewBox="0 0 180 96"
      preserveAspectRatio="xMidYMid slice"
      className={className}
      aria-hidden="true"
    >
      <rect width="180" height="96" fill="#0D0F14" />
      {/* Subtle 9:16 center frame */}
      <rect
        x="63"
        y="8"
        width="54"
        height="80"
        rx="4"
        fill="#11151E"
        stroke="rgba(255,255,255,0.14)"
        strokeWidth="1"
      />
      {/* Corner viewfinder L-brackets */}
      <path d="M 63 18 V 8 H 73" fill="none" stroke="#F4F5F7" strokeWidth="1.6" />
      <path d="M 107 8 H 117 V 18" fill="none" stroke="#F4F5F7" strokeWidth="1.6" />
      <path d="M 63 78 V 88 H 73" fill="none" stroke="#F4F5F7" strokeWidth="1.6" />
      <path d="M 107 88 H 117 V 78" fill="none" stroke="#F4F5F7" strokeWidth="1.6" />

      {/* Sweeping journey curve */}
      <path
        d="M 72 74 C 76 54, 108 52, 102 24"
        fill="none"
        stroke="#38BDF8"
        strokeOpacity="0.28"
        strokeWidth="6"
        strokeLinecap="round"
      />
      <path
        d="M 72 74 C 76 54, 108 52, 102 24"
        fill="none"
        stroke="#38BDF8"
        strokeWidth="2.2"
        strokeLinecap="round"
      />

      {/* Keyframe diamonds */}
      <polygon points="75,64 79,68 75,72 71,68" fill="#FBBF24" />
      <polygon points="94,46 98,50 94,54 90,50" fill="#F4F5F7" />
      <polygon points="102,22 106,26 102,30 98,26" fill="#FBBF24" />

      {/* Subtle REC dot inside top of frame */}
      <circle cx="72" cy="17" r="2.2" fill="#FB7185" />
    </svg>
  );
}

/**
 * 8. Year in Motion — Layered kinetic date-card frame (JAN -> DEC) over
 *    glowing multi-route traces with an odometer counter hairline.
 */
export function YearInMotionArt({ className = DEFAULT_ART_CLASS }: ArtProps) {
  return (
    <svg
      viewBox="0 0 180 96"
      preserveAspectRatio="xMidYMid slice"
      className={className}
      aria-hidden="true"
    >
      <rect width="180" height="96" fill="#0D0F14" />

      {/* Woven multi-route traces */}
      <path d="M 14 70 Q 62 32 114 58 T 168 34" fill="none" stroke="#38BDF8" strokeOpacity="0.45" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M 18 50 Q 74 74 120 36 T 166 64" fill="none" stroke="#34D399" strokeOpacity="0.45" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M 24 80 Q 84 44 134 62 T 170 46" fill="none" stroke="#FBBF24" strokeOpacity="0.45" strokeWidth="1.5" strokeLinecap="round" />

      {/* Layered kinetic date-card frame */}
      <rect x="26" y="16" width="128" height="44" rx="8" fill="#141821" stroke="rgba(255,255,255,0.08)" strokeWidth="1" />
      <rect x="20" y="12" width="128" height="44" rx="8" fill="#181B20" stroke="rgba(255,255,255,0.14)" strokeWidth="1" />
      <text
        x="32"
        y="32"
        fontSize="12"
        fontWeight="700"
        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
        fill="#F4F5F7"
      >
        JAN → DEC
      </text>
      <rect x="32" y="40" width="46" height="3" rx="1.5" fill="#38BDF8" />
      <rect x="82" y="40" width="32" height="3" rx="1.5" fill="rgba(255,255,255,0.16)" />

      {/* Odometer counter hairline */}
      <line x1="20" y1="80" x2="160" y2="80" stroke="rgba(255,255,255,0.10)" strokeWidth="1.2" />
      <line x1="20" y1="80" x2="112" y2="80" stroke="#F4F5F7" strokeWidth="1.8" strokeLinecap="round" />
      <circle cx="112" cy="80" r="2.5" fill="#F4F5F7" />
    </svg>
  );
}

/**
 * 9. Print Studio — Framed museum poster sheet with thin typographic border,
 *    city traces, and engraved coordinate footer.
 */
export function PrintStudioArt({ className = DEFAULT_ART_CLASS }: ArtProps) {
  return (
    <svg
      viewBox="0 0 180 96"
      preserveAspectRatio="xMidYMid slice"
      className={className}
      aria-hidden="true"
    >
      <rect width="180" height="96" fill="#0D0F14" />

      {/* Museum poster mat sheet */}
      <rect
        x="52"
        y="7"
        width="76"
        height="82"
        rx="2.5"
        fill="#161920"
        stroke="rgba(255,255,255,0.18)"
        strokeWidth="1"
      />
      {/* Inner map window hairline */}
      <rect
        x="59"
        y="13"
        width="62"
        height="50"
        fill="#0B0E14"
        stroke="rgba(245,158,11,0.34)"
        strokeWidth="0.9"
      />

      {/* Gold-leaf cartographic city traces */}
      <path
        d="M 64 52 L 82 36 L 96 42 L 116 22"
        fill="none"
        stroke="#F59E0B"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M 66 28 L 88 38 L 112 54"
        fill="none"
        stroke="#FDEFD4"
        strokeOpacity="0.65"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
      <circle cx="82" cy="36" r="2.2" fill="#FDEFD4" />
      <circle cx="96" cy="42" r="1.8" fill="#F59E0B" />

      {/* Engraved coordinate typography footer */}
      <rect x="59" y="68" width="14" height="1.8" rx="0.9" fill="#F59E0B" />
      <rect x="59" y="73" width="38" height="2.4" rx="1" fill="#F4F5F7" opacity="0.82" />
      <rect x="59" y="79" width="24" height="1.8" rx="0.9" fill="#8B92A0" opacity="0.7" />
      <rect x="103" y="79" width="18" height="1.8" rx="0.9" fill="#8B92A0" opacity="0.55" />
    </svg>
  );
}

export function FeatureArtwork({
  artwork,
  className = DEFAULT_ART_CLASS,
}: {
  artwork: FeatureArtworkKey;
  className?: string;
}) {
  switch (artwork) {
    case 'EARTH_GLOBE':
      return <EarthGlobeArt className={className} />;
    case 'CITY_VEINS':
      return <CityVeinsArt className={className} />;
    case 'TIME_SWARM':
      return <TimeSwarmArt className={className} />;
    case 'SPLIT_WIPE':
      return <SplitWipeArt className={className} />;
    case 'LIFE_METRO_MAP':
      return <MetroMapArt className={className} />;
    case 'STATS':
      return <StatsArt className={className} />;
    case 'RENDER_STUDIO':
      return <ReelStudioArt className={className} />;
    case 'YEAR_IN_MOTION':
      return <YearInMotionArt className={className} />;
    case 'PRINT_STUDIO':
    default:
      return <PrintStudioArt className={className} />;
  }
}
