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
  SUBWAY: '#8b5cf6', // violet-500 (Subterranean Subway Conduit)
  TRAM: '#fb923c', // orange-400
  BUS: '#22d3ee', // cyan-400
  TRAIN: '#fbbf24', // amber-400
  WALKING: '#34d399', // emerald-400
  RUNNING: '#10b981', // emerald-500
  DRIVING: '#22d3ee', // cyan-400
  CYCLING: '#a3e635', // lime-400
  FLYING: '#38bdf8', // sky-400
  STILL: '#94a3b8', // slate-400
};

export const SUBTYPE_LABELS: Record<ActivitySubtype, string> = {
  SUBWAY: 'Subway',
  TRAM: 'Tram',
  BUS: 'Bus',
  TRAIN: 'Train',
  WALKING: 'Walk',
  RUNNING: 'Run',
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
    case 'RUNNING':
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
