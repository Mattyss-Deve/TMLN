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

interface ModeIconProps {
  mode: TransportMode;
  className?: string;
}

export function ModeIcon({ mode, className = 'w-3.5 h-3.5' }: ModeIconProps) {
  switch (mode) {
    case 'WALKING':
      return <Footprints className={className} />;
    case 'CYCLING':
      return <Bike className={className} />;
    case 'DRIVING':
      return <Car className={className} />;
    case 'TRANSIT':
      return <TrainFront className={className} />;
    case 'FLYING':
      return <Plane className={className} />;
    case 'STILL':
    default:
      return <MapPin className={className} />;
  }
}

export const SUBTYPE_COLORS: Record<ActivitySubtype, string> = {
  SUBWAY: '#fbbf24', // amber-400
  TRAM: '#fb923c', // orange-400
  BUS: '#f59e0b', // amber-500
  TRAIN: '#eab308', // yellow-500
  WALKING: '#34d399', // emerald-400
  DRIVING: '#22d3ee', // cyan-400
  CYCLING: '#a3e635', // lime-400
  FLYING: '#a78bfa', // violet-400
  STILL: '#94a3b8', // slate-400
};

export const SUBTYPE_LABELS: Record<ActivitySubtype, string> = {
  SUBWAY: 'Subway',
  TRAM: 'Tram',
  BUS: 'Bus',
  TRAIN: 'Train',
  WALKING: 'Walk',
  DRIVING: 'Car',
  CYCLING: 'Cycling',
  FLYING: 'Flight',
  STILL: 'Stop',
};

interface SubtypeIconProps {
  subtype: ActivitySubtype;
  className?: string;
}

/**
 * Distinct crisp vector icon for every transit & travel subtype
 * (Subway, Tram, Bus, Train, Walk, Car, Cycling, Flight).
 */
export function SubtypeIcon({
  subtype,
  className = 'w-3.5 h-3.5',
}: SubtypeIconProps) {
  switch (subtype) {
    case 'SUBWAY':
      return <TrainFront className={className} />;
    case 'TRAM':
      return <TramFront className={className} />;
    case 'BUS':
      return <Bus className={className} />;
    case 'TRAIN':
      return <TrainTrack className={className} />;
    case 'WALKING':
      return <Footprints className={className} />;
    case 'DRIVING':
      return <Car className={className} />;
    case 'CYCLING':
      return <Bike className={className} />;
    case 'FLYING':
      return <Plane className={className} />;
    case 'STILL':
    default:
      return <MapPin className={className} />;
  }
}
