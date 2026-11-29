import { useEffect, useState } from 'react';
import {
  Check,
  Clapperboard,
  Crown,
  Film,
  Flame,
  Loader2,
  RotateCcw,
  Satellite,
  ShieldCheck,
  Sparkles,
  SunMoon,
  X,
} from 'lucide-react';
import type { AccentThemeId } from '../types/timeline';
import {
  PRO_FEATURE_DESCRIPTIONS,
  type EntitlementState,
  type ProFeatureId,
  type ProPlanId,
} from '../utils/entitlements';
import { ACCENT_THEMES } from '../utils/settings';

interface PaywallModalProps {
  isOpen: boolean;
  onClose: () => void;
  accentTheme: AccentThemeId;
  entitlement: EntitlementState;
  highlightedFeature: ProFeatureId | null;
  isBusy: boolean;
  billingError: string | null;
  onPurchasePlan: (planId: ProPlanId) => Promise<void>;
  onRestorePurchases: () => Promise<void>;
}

const PRO_HIGHLIGHTS: Array<{
  id: string;
  title: string;
  subtitle: string;
  accentColor: string;
  icon: 'solar' | 'satellite' | 'cinema' | 'render' | 'heatmap';
}> = [
  {
    id: 'solar-seasons',
    title: 'Dynamic Solar & 4-Season 3D',
    subtitle:
      'Live sunrise-to-city-lights cycle, winter snow roofs, 3D foliage & 60fps weather',
    accentColor: '#fbbf24',
    icon: 'solar',
  },
  {
    id: 'satellite-ultra',
    title: 'Satellite Hybrid & Ultra Graphics',
    subtitle:
      'Esri orbital imagery, 2.0x Retina DPR, Ground AO shadows & Tilt-Shift diorama',
    accentColor: '#38bdf8',
    icon: 'satellite',
  },
  {
    id: 'cinema-drone',
    title: "Director's Cinema & Drone FPV",
    subtitle:
      '2.39:1 widescreen theatre overlay and 56° banking spline drone chase camera',
    accentColor: '#a78bfa',
    icon: 'cinema',
  },
  {
    id: 'render-studio',
    title: '60fps Render Studio Video',
    subtitle:
      'Deterministic 1080p MP4 / WebM exports & 100% watermark-free Route Postcards',
    accentColor: '#34d399',
    icon: 'render',
  },
  {
    id: 'lifetime-stats',
    title: 'Lifetime Heatmap & Travel Stats',
    subtitle:
      'All-time spatial corridor density overlay, top places & multi-year analytics',
    accentColor: '#fb7185',
    icon: 'heatmap',
  },
];

function FeatureHighlightIcon({
  kind,
  color,
}: {
  kind: 'solar' | 'satellite' | 'cinema' | 'render' | 'heatmap';
  color: string;
}) {
  const cls = 'w-4 h-4 shrink-0';
  switch (kind) {
    case 'solar':
      return <SunMoon className={cls} style={{ color }} />;
    case 'satellite':
      return <Satellite className={cls} style={{ color }} />;
    case 'cinema':
      return <Clapperboard className={cls} style={{ color }} />;
    case 'render':
      return <Film className={cls} style={{ color }} />;
    case 'heatmap':
      return <Flame className={cls} style={{ color }} />;
  }
}

export function PaywallModal({
  isOpen,
  onClose,
  accentTheme,
  entitlement,
  highlightedFeature,
  isBusy,
  billingError,
  onPurchasePlan,
  onRestorePurchases,
}: PaywallModalProps) {
  const [selectedPlan, setSelectedPlan] = useState<ProPlanId>('annual');

  useEffect(() => {
    if (isOpen) {
      setSelectedPlan('annual');
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const accent = ACCENT_THEMES[accentTheme];
  const featurePrompt = highlightedFeature
    ? PRO_FEATURE_DESCRIPTIONS[highlightedFeature]
    : null;
  const annualOffer = entitlement.plans.annual;
  const monthlyOffer = entitlement.plans.monthly;
  const isSubscribed = entitlement.status === 'subscribed';
  const isTrial = entitlement.status === 'trial';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-black/75 backdrop-blur-md"
      onClick={isBusy ? undefined : onClose}
      role="dialog"
      aria-modal="true"
      aria-label="ChronoMap Pro Upgrade"
    >
      <div
        className="relative w-full max-w-md max-h-[90vh] flex flex-col rounded-2xl border border-white/[0.12] overflow-hidden shadow-[0_24px_80px_rgba(0,0,0,0.75)] backdrop-blur-2xl"
        style={{
          backgroundColor: 'rgba(10, 13, 20, 0.92)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Ambient Zenith Pro Illumination */}
        <div
          className="pointer-events-none absolute -top-24 left-1/2 -translate-x-1/2 w-80 h-44 rounded-full blur-3xl opacity-35"
          style={{
            background:
              'radial-gradient(circle, rgba(34,211,238,0.55) 0%, rgba(245,158,11,0.32) 55%, transparent 80%)',
          }}
          aria-hidden="true"
        />

        {/* Header */}
        <div className="relative px-4 pt-4 pb-3 border-b border-white/[0.08] flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className="w-10 h-10 rounded-xl border flex items-center justify-center shrink-0"
              style={{
                background:
                  'linear-gradient(135deg, rgba(245,158,11,0.22) 0%, rgba(34,211,238,0.18) 100%)',
                borderColor: 'rgba(251,191,36,0.42)',
                boxShadow: '0 0 22px rgba(245,158,11,0.22)',
              }}
            >
              <Crown className="w-5 h-5 text-amber-300" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <h2 className="text-base font-semibold tracking-tight text-white">
                  ChronoMap Pro
                </h2>
                <span className="px-1.5 py-0.5 rounded-md bg-gradient-to-r from-amber-400/20 to-cyan-400/20 border border-amber-400/40 text-[10px] font-mono font-semibold text-amber-200 uppercase">
                  PRO
                </span>
              </div>
              <p className="text-[11px] text-slate-400 mt-0.5">
                {isSubscribed
                  ? 'Active Google Play subscription · All studio engines unlocked'
                  : isTrial
                    ? `Pro Trial active · ${entitlement.trialDaysRemaining} ${
                        entitlement.trialDaysRemaining === 1 ? 'day' : 'days'
                      } remaining`
                    : 'Cinema-grade spatial cartography, 4-Season 3D & 60fps Render Studio'}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={isBusy}
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.08] active:scale-[0.96] transition-all disabled:opacity-40"
            aria-label="Close Pro Paywall"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="relative flex-1 overflow-y-auto obsidian-scroll px-4 py-3.5 space-y-3.5">
          {/* Context-Specific Locked Feature Banner */}
          {featurePrompt && !isSubscribed && (
            <div
              className="rounded-xl p-3 border flex items-start gap-2.5"
              style={{
                backgroundColor: 'rgba(245, 158, 11, 0.09)',
                borderColor: 'rgba(251, 191, 36, 0.34)',
              }}
            >
              <Sparkles className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <div className="text-xs font-semibold text-amber-100">
                  Unlock {featurePrompt.title}
                </div>
                <p className="text-[11px] text-amber-200/80 leading-relaxed mt-0.5">
                  {featurePrompt.subtitle}
                </p>
              </div>
            </div>
          )}

          {/* Integrity / Clock Warning Banner if detected natively */}
          {(entitlement.isTampered || entitlement.clockTampered) && (
            <div className="rounded-xl p-2.5 border border-rose-400/35 bg-rose-500/10 text-[11px] text-rose-200 leading-relaxed">
              {entitlement.isTampered
                ? 'App integrity check failed. Reinstall ChronoMap from Google Play to unlock Pro.'
                : 'Device clock rollback detected. Local 7-day trial was ended — subscribe or restore via Google Play to continue with Pro.'}
            </div>
          )}

          {/* Visual Pro Comparison Highlights */}
          <div className="space-y-1.5">
            {PRO_HIGHLIGHTS.map((item) => (
              <div
                key={item.id}
                className="flex items-start gap-2.5 px-3 py-2 rounded-xl bg-white/[0.03] border border-white/[0.07]"
              >
                <div
                  className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0 mt-0.5"
                  style={{
                    backgroundColor: `${item.accentColor}1c`,
                    border: `1px solid ${item.accentColor}38`,
                  }}
                >
                  <FeatureHighlightIcon kind={item.icon} color={item.accentColor} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-semibold text-slate-100 leading-snug">
                    {item.title}
                  </div>
                  <p className="text-[10.5px] text-slate-400 leading-snug mt-0.5">
                    {item.subtitle}
                  </p>
                </div>
                <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-1" />
              </div>
            ))}
          </div>

          {/* Plan Selector Cards (Annual Best Value vs Monthly) */}
          {!isSubscribed && (
            <div className="grid grid-cols-2 gap-2 pt-0.5">
              {/* Annual Card */}
              <button
                type="button"
                disabled={isBusy}
                onClick={() => setSelectedPlan('annual')}
                className="relative rounded-xl p-3 text-left border transition-all active:scale-[0.98] flex flex-col justify-between gap-2"
                style={{
                  backgroundColor:
                    selectedPlan === 'annual'
                      ? 'rgba(34, 211, 238, 0.14)'
                      : 'rgba(255, 255, 255, 0.03)',
                  borderColor:
                    selectedPlan === 'annual'
                      ? 'rgba(34, 211, 238, 0.65)'
                      : 'rgba(255, 255, 255, 0.09)',
                  boxShadow:
                    selectedPlan === 'annual'
                      ? '0 0 20px rgba(34, 211, 238, 0.18)'
                      : 'none',
                }}
              >
                <span className="absolute -top-2 right-2 px-1.5 py-0.5 rounded-md bg-gradient-to-r from-amber-400 to-cyan-400 text-[#020617] text-[9px] font-mono font-bold uppercase tracking-wide">
                  Save 45%
                </span>
                <div className="space-y-0.5">
                  <div className="text-[11px] font-semibold text-white">
                    Annual
                  </div>
                  <div className="text-[10px] text-amber-300 font-medium">
                    Best Value
                  </div>
                </div>
                <div>
                  <div className="text-base font-mono font-bold text-white tabular-nums">
                    {annualOffer.formattedPrice}
                    <span className="text-[10px] font-normal text-slate-400">
                      /yr
                    </span>
                  </div>
                  <div className="text-[10px] text-slate-400 mt-0.5">
                    {annualOffer.hasFreeTrial
                      ? 'Includes 7-day Play trial'
                      : 'Billed yearly'}
                  </div>
                </div>
              </button>

              {/* Monthly Card */}
              <button
                type="button"
                disabled={isBusy}
                onClick={() => setSelectedPlan('monthly')}
                className="rounded-xl p-3 text-left border transition-all active:scale-[0.98] flex flex-col justify-between gap-2"
                style={{
                  backgroundColor:
                    selectedPlan === 'monthly'
                      ? 'rgba(34, 211, 238, 0.14)'
                      : 'rgba(255, 255, 255, 0.03)',
                  borderColor:
                    selectedPlan === 'monthly'
                      ? 'rgba(34, 211, 238, 0.65)'
                      : 'rgba(255, 255, 255, 0.09)',
                }}
              >
                <div className="space-y-0.5">
                  <div className="text-[11px] font-semibold text-white">
                    Monthly
                  </div>
                  <div className="text-[10px] text-slate-400">Flexible</div>
                </div>
                <div>
                  <div className="text-base font-mono font-bold text-white tabular-nums">
                    {monthlyOffer.formattedPrice}
                    <span className="text-[10px] font-normal text-slate-400">
                      /mo
                    </span>
                  </div>
                  <div className="text-[10px] text-slate-400 mt-0.5">
                    Cancel anytime
                  </div>
                </div>
              </button>
            </div>
          )}

          {/* Billing Status / Error Notice */}
          {billingError && (
            <div className="rounded-lg px-3 py-2 bg-rose-500/12 border border-rose-400/30 text-[11px] text-rose-200 leading-snug">
              {billingError}
            </div>
          )}

          {/* Primary Purchase CTA */}
          {isSubscribed ? (
            <div className="rounded-xl p-3 bg-emerald-500/12 border border-emerald-400/35 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-medium text-emerald-200">
                <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>ChronoMap Pro is active on this device</span>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 rounded-lg bg-emerald-400 text-slate-950 text-xs font-semibold active:scale-[0.97]"
              >
                Done
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              <button
                type="button"
                disabled={isBusy || entitlement.isTampered}
                onClick={() => void onPurchasePlan(selectedPlan)}
                className="w-full py-3 px-4 rounded-xl text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.985] hover:brightness-110 transition-all disabled:opacity-50"
                style={{
                  background: `linear-gradient(135deg, ${accent.buttonBg} 0%, #38bdf8 100%)`,
                  color: '#020617',
                  boxShadow: `0 10px 28px ${accent.glow}`,
                }}
              >
                {isBusy ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Connecting to Google Play...</span>
                  </>
                ) : (
                  <span>
                    Continue ·{' '}
                    {selectedPlan === 'annual'
                      ? `${annualOffer.formattedPrice}/yr`
                      : `${monthlyOffer.formattedPrice}/mo`}
                  </span>
                )}
              </button>

              <div className="flex items-center justify-between gap-2 px-1">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void onRestorePurchases()}
                  className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-300 hover:text-white transition-colors disabled:opacity-50"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Restore Purchases</span>
                </button>
                <span className="inline-flex items-center gap-1 text-[10px] font-mono text-emerald-300/90">
                  <ShieldCheck className="w-3 h-3" />
                  <span>100% On-Device Private</span>
                </span>
              </div>
            </div>
          )}

          {/* Legal Subscription Terms Footer */}
          <p className="text-[10px] text-slate-500 leading-relaxed text-center pt-1 border-t border-white/[0.06]">
            Payment is charged to your Google Play account upon confirmation (or
            after any eligible 7-day introductory trial). Subscriptions
            auto-renew unless cancelled at least 24 hours before the end of the
            current period in Google Play → Payments &amp; subscriptions. Core
            Timeline.json import, 2D/3D replay, and local day edits remain free
            forever.
          </p>
        </div>
      </div>
    </div>
  );
}
