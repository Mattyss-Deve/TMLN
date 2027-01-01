import {
  Bike,
  Bus,
  Car,
  Footprints,
  MapPin,
  Plane,
  TrainFront,
  TrainTrack,
  TramFront,
} from 'lucide-react';
import type { ActivitySubtype, TransportMode } from '../types/timeline';
import {
  ICON_STROKE_WIDTH,
  SUBTYPE_COLORS,
  SUBTYPE_LABELS,
} from '../theme/designTokens';

export { SUBTYPE_COLORS, SUBTYPE_LABELS };

interface ModeIconProps {
  mode: TransportMode;
  className?: string;
}

export function ModeIcon({ mode, className = 'w-3.5 h-3.5' }: ModeIconProps) {
  switch (mode) {
    case 'WALKING':
      return <Footprints className={className} strokeWidth={ICON_STROKE_WIDTH} />;
    case 'CYCLING':
      return <Bike className={className} strokeWidth={ICON_STROKE_WIDTH} />;
    case 'DRIVING':
      return <Car className={className} strokeWidth={ICON_STROKE_WIDTH} />;
    case 'TRANSIT':
      return <TrainFront className={className} strokeWidth={ICON_STROKE_WIDTH} />;
    case 'FLYING':
      return <Plane className={className} strokeWidth={ICON_STROKE_WIDTH} />;
    case 'STILL':
    default:
      return <MapPin className={className} strokeWidth={ICON_STROKE_WIDTH} />;
  }
}

interface SubtypeIconProps {
  subtype: ActivitySubtype;
  className?: string;
}

/**
 * Distinct crisp 1.6px-stroke Lucide icon for every transit & travel subtype
 * (Subway, Tram, Bus, Train, Walk, Car, Cycling, Flight).
 */
export function SubtypeIcon({
  subtype,
  className = 'w-3.5 h-3.5',
}: SubtypeIconProps) {
  switch (subtype) {
    case 'SUBWAY':
      return <TrainFront className={className} strokeWidth={ICON_STROKE_WIDTH} />;
    case 'TRAM':
      return <TramFront className={className} strokeWidth={ICON_STROKE_WIDTH} />;
    case 'BUS':
      return <Bus className={className} strokeWidth={ICON_STROKE_WIDTH} />;
    case 'TRAIN':
      return <TrainTrack className={className} strokeWidth={ICON_STROKE_WIDTH} />;
    case 'WALKING':
    case 'RUNNING':
      return <Footprints className={className} strokeWidth={ICON_STROKE_WIDTH} />;
    case 'DRIVING':
      return <Car className={className} strokeWidth={ICON_STROKE_WIDTH} />;
    case 'CYCLING':
      return <Bike className={className} strokeWidth={ICON_STROKE_WIDTH} />;
    case 'FLYING':
      return <Plane className={className} strokeWidth={ICON_STROKE_WIDTH} />;
    case 'STILL':
    default:
      return <MapPin className={className} strokeWidth={ICON_STROKE_WIDTH} />;
  }
}
