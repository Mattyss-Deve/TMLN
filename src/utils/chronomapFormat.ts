import type {
  LifetimeStats,
  PlaceRoleBadge,
  PlaceVisit,
  PrebakedBinaryDay,
  PrebakedBinaryDwellRange,
  SubwayPortalRecord,
  TimelineParseStats,
  TimelineSchemaFormat,
  TimelineSummaryIndex,
  TransportMode,
  Trip,
  TripSegment,
  TripSummary,
  Waypoint,
} from '../types/timeline';
import { computeBounds } from './geo';

export const CHRONOMAP_MAGIC = 'CHRM';
export const CHRONOMAP_FORMAT_VERSION = 1;
export const CHRONOMAP_HEADER_BYTES = 24;
export const CHRONOMAP_TOC_ENTRY_BYTES = 40;
export const CHRONOMAP_DAY_HEADER_BYTES = 48;

export const CHRONOMAP_FLAG_PREBAKED_PHYSICS = 1 << 0;
export const CHRONOMAP_FLAG_GHOST_CORRIDORS = 1 << 1;
export const CHRONOMAP_FLAG_PLACE_INTELLIGENCE = 1 << 2;

export const MODE_INDEX_TO_MODE: readonly TransportMode[] = [
  'WALKING',
  'DRIVING',
  'CYCLING',
  'TRANSIT',
  'FLYING',
  'STILL',
] as const;

export const MODE_TO_MODE_INDEX: Record<TransportMode, number> = {
  WALKING: 0,
  DRIVING: 1,
  CYCLING: 2,
  TRANSIT: 3,
  FLYING: 4,
  STILL: 5,
};

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8');

export interface ChronoMapTocEntry {
  dateKey: string;
  dayStartMs: number;
  totalDistanceM: number;
  activeDurationS: number;
  stopCount: number;
  dominantMode: TransportMode;
  byteOffset: number;
  byteLength: number;
}

export interface ChronoMapGlobalPlaceEntry {
  clusterId: string;
  name: string;
  lat: number;
  lng: number;
  visitCount: number;
  totalDwellMs: number;
  roleBadge: PlaceRoleBadge | null;
}

export interface ChronoMapArchiveGlobalMeta {
  sourceFileName: string;
  sourceSchema: TimelineSchemaFormat;
  compiledAtMs: number;
  compilerVersion: string;
  rawBytes: number;
  compiledBytes: number;
  noisePointsRemoved: number;
  gapsReconstructed: number;
  compileDurationMs: number;
  yearMonths: string[];
  stats: TimelineParseStats;
  lifetimeStats: LifetimeStats;
  daySummaries: TripSummary[];
  globalPlaces: ChronoMapGlobalPlaceEntry[];
  corridorIndex: Record<string, string[]>;
}

export interface ChronoMapDayPayloadInput {
  dateKey: string;
  dayStartMs: number;
  dayEndMs: number;
  title: string;
  totalDistanceM: number;
  activeDurationS: number;
  dominantMode: TransportMode;
  modes: TransportMode[];
  bounds: [[number, number], [number, number]];
  arcStepM: number;
  smartTotalActiveWeightedMs: number;
  smartLongDwellCount: number;
  lngs: Float64Array;
  lats: Float64Array;
  cumDist: Float32Array;
  timestampsOffsetSec: Float32Array;
  dampedBearing: Float32Array;
  signedCurvature: Float32Array;
  speedsKmh: Float32Array;
  modeIds: Uint8Array;
  smartPaceLut: Float32Array;
  stops: PlaceVisit[];
  segments: TripSegment[];
  subwayPortals: SubwayPortalRecord[];
  corridorNeighborDayKeys: string[];
  dwellRanges: PrebakedBinaryDwellRange[];
}

export interface DecodedChronoMapDay extends ChronoMapDayPayloadInput {
  sampleCount: number;
  lngDeltas: Int32Array;
  latDeltas: Int32Array;
}

interface SerializedDayStopsMeta {
  title: string;
  bounds: [[number, number], [number, number]];
  modes: TransportMode[];
  stops: PlaceVisit[];
  segments: TripSegment[];
  subwayPortals: SubwayPortalRecord[];
  corridorNeighborDayKeys: string[];
  dwellRanges: PrebakedBinaryDwellRange[];
}

function align4(n: number): number {
  return (n + 3) & ~3;
}

/**
 * Encodes quantized 1e6 Int32 coordinates as raw first-value `Int32` (4 bytes)
 * followed by ZigZag + LEB128 varint `Int32` deltas for ~3x coordinate compression
 * with exact `~11 cm` (`1e-6` deg) precision.
 */
export function encodeDeltaInt32Stream(
  coords: Float64Array
): { bytes: Uint8Array; deltas: Int32Array } {
  const n = coords.length;
  if (n === 0) {
    return { bytes: new Uint8Array(0), deltas: new Int32Array(0) };
  }

  const deltas = new Int32Array(n);
  // Worst-case size: 4 bytes for first value + 5 bytes per remaining varint
  const out = new Uint8Array(4 + Math.max(0, n - 1) * 5);
  const view = new DataView(out.buffer);

  const q0 = Math.round(coords[0] * 1e6) | 0;
  deltas[0] = q0;
  view.setInt32(0, q0, true);

  let pos = 4;
  let prev = q0;

  for (let i = 1; i < n; i++) {
    const q = Math.round(coords[i] * 1e6) | 0;
    const d = (q - prev) | 0;
    deltas[i] = d;
    prev = q;

    let zz = ((d << 1) ^ (d >> 31)) >>> 0;
    while (zz >= 0x80) {
      out[pos++] = (zz & 0x7f) | 0x80;
      zz >>>= 7;
    }
    out[pos++] = zz;
  }

  return { bytes: out.subarray(0, pos), deltas };
}

/**
 * Decodes a delta-encoded Int32 ZigZag-varint stream back into both the exact
 * `Int32Array` deltas (`[q0, d1, d2, ...]`) and `Float64Array` degrees (`q / 1e6`).
 */
export function decodeDeltaInt32Stream(
  bytes: Uint8Array,
  sampleCount: number
): { values: Float64Array; deltas: Int32Array } {
  const values = new Float64Array(sampleCount);
  const deltas = new Int32Array(sampleCount);
  if (sampleCount === 0 || bytes.byteLength < 4) {
    return { values, deltas };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let acc = view.getInt32(0, true);
  deltas[0] = acc;
  values[0] = acc / 1e6;

  let pos = 4;
  const len = bytes.byteLength;

  for (let i = 1; i < sampleCount; i++) {
    let zz = 0;
    let shift = 0;
    while (pos < len) {
      const b = bytes[pos++];
      zz |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) break;
      shift += 7;
    }
    const d = (zz >>> 1) ^ -(zz & 1);
    deltas[i] = d;
    acc = (acc + d) | 0;
    values[i] = acc / 1e6;
  }

  return { values, deltas };
}

function writeFloat32ArrayLE(
  target: Uint8Array,
  byteOffset: number,
  src: Float32Array
): number {
  const view = new DataView(target.buffer, target.byteOffset + byteOffset, src.length * 4);
  for (let i = 0; i < src.length; i++) {
    view.setFloat32(i * 4, src[i], true);
  }
  return byteOffset + src.length * 4;
}

function readFloat32ArrayLE(
  buf: ArrayBuffer,
  byteOffset: number,
  count: number
): Float32Array {
  const out = new Float32Array(count);
  const view = new DataView(buf, byteOffset, count * 4);
  for (let i = 0; i < count; i++) {
    out[i] = view.getFloat32(i * 4, true);
  }
  return out;
}

function encodeSingleDayPayload(day: ChronoMapDayPayloadInput): Uint8Array {
  const n = day.lngs.length;
  const lngStream = encodeDeltaInt32Stream(day.lngs);
  const latStream = encodeDeltaInt32Stream(day.lats);

  const stopsMeta: SerializedDayStopsMeta = {
    title: day.title,
    bounds: day.bounds,
    modes: day.modes,
    stops: day.stops,
    segments: day.segments,
    subwayPortals: day.subwayPortals,
    corridorNeighborDayKeys: day.corridorNeighborDayKeys,
    dwellRanges: day.dwellRanges,
  };
  const stopsMetaBytes = utf8Encoder.encode(JSON.stringify(stopsMeta));

  const floatBlockBytes = n * 4 * 5; // cumDist, timestampsOffsetSec, dampedBearing, signedCurvature, smartPaceLut
  const speedBlockBytes = align4(n * 2); // Uint16 deci-km/h
  const modeBlockBytes = align4(n); // Uint8 modeIds
  const lngBlockBytes = align4(lngStream.bytes.byteLength);
  const latBlockBytes = align4(latStream.bytes.byteLength);
  const metaBlockBytes = align4(stopsMetaBytes.byteLength);

  const totalBytes =
    CHRONOMAP_DAY_HEADER_BYTES +
    floatBlockBytes +
    speedBlockBytes +
    modeBlockBytes +
    lngBlockBytes +
    latBlockBytes +
    metaBlockBytes;

  const out = new Uint8Array(totalBytes);
  const hdr = new DataView(out.buffer);

  hdr.setUint32(0, n, true);
  hdr.setUint32(
    4,
    CHRONOMAP_FLAG_PREBAKED_PHYSICS |
      CHRONOMAP_FLAG_GHOST_CORRIDORS |
      CHRONOMAP_FLAG_PLACE_INTELLIGENCE,
    true
  );
  hdr.setFloat64(8, day.dayStartMs, true);
  hdr.setFloat64(16, day.dayEndMs, true);
  hdr.setFloat32(24, day.arcStepM, true);
  hdr.setFloat32(28, day.smartTotalActiveWeightedMs, true);
  hdr.setUint32(32, day.smartLongDwellCount >>> 0, true);
  hdr.setUint32(36, lngStream.bytes.byteLength >>> 0, true);
  hdr.setUint32(40, latStream.bytes.byteLength >>> 0, true);
  hdr.setUint32(44, stopsMetaBytes.byteLength >>> 0, true);

  let cursor = CHRONOMAP_DAY_HEADER_BYTES;
  cursor = writeFloat32ArrayLE(out, cursor, day.cumDist);
  cursor = writeFloat32ArrayLE(out, cursor, day.timestampsOffsetSec);
  cursor = writeFloat32ArrayLE(out, cursor, day.dampedBearing);
  cursor = writeFloat32ArrayLE(out, cursor, day.signedCurvature);
  cursor = writeFloat32ArrayLE(out, cursor, day.smartPaceLut);

  // Speeds quantized to 0.1 km/h (0..6553.5 km/h)
  const speedView = new DataView(out.buffer, cursor, n * 2);
  for (let i = 0; i < n; i++) {
    const deci = Math.max(0, Math.min(65535, Math.round((day.speedsKmh[i] || 0) * 10)));
    speedView.setUint16(i * 2, deci, true);
  }
  cursor += speedBlockBytes;

  out.set(day.modeIds.subarray(0, n), cursor);
  cursor += modeBlockBytes;

  out.set(lngStream.bytes, cursor);
  cursor += lngBlockBytes;

  out.set(latStream.bytes, cursor);
  cursor += latBlockBytes;

  out.set(stopsMetaBytes, cursor);

  return out;
}

/**
 * O(1) random-access single-day slice decoder (`< 3 ms` per day out of 1,000+ days).
 * Reads strictly `[entry.byteOffset .. entry.byteOffset + entry.byteLength)` without
 * touching any other day in the archive buffer.
 */
export function decodeDaySlice(
  buffer: ArrayBuffer,
  entry: ChronoMapTocEntry
): DecodedChronoMapDay {
  if (
    entry.byteOffset < CHRONOMAP_HEADER_BYTES ||
    entry.byteOffset + entry.byteLength > buffer.byteLength ||
    entry.byteLength < CHRONOMAP_DAY_HEADER_BYTES
  ) {
    throw new Error(`Invalid .chronomap slice bounds for day ${entry.dateKey}.`);
  }

  const hdr = new DataView(buffer, entry.byteOffset, CHRONOMAP_DAY_HEADER_BYTES);
  const sampleCount = hdr.getUint32(0, true);
  const dayStartMs = hdr.getFloat64(8, true);
  const dayEndMs = hdr.getFloat64(16, true);
  const arcStepM = hdr.getFloat32(24, true);
  const smartTotalActiveWeightedMs = hdr.getFloat32(28, true);
  const smartLongDwellCount = hdr.getUint32(32, true);
  const lngDeltaByteLen = hdr.getUint32(36, true);
  const latDeltaByteLen = hdr.getUint32(40, true);
  const stopsMetaByteLen = hdr.getUint32(44, true);

  let cursor = entry.byteOffset + CHRONOMAP_DAY_HEADER_BYTES;
  const cumDist = readFloat32ArrayLE(buffer, cursor, sampleCount);
  cursor += sampleCount * 4;

  const timestampsOffsetSec = readFloat32ArrayLE(buffer, cursor, sampleCount);
  cursor += sampleCount * 4;

  const dampedBearing = readFloat32ArrayLE(buffer, cursor, sampleCount);
  cursor += sampleCount * 4;

  const signedCurvature = readFloat32ArrayLE(buffer, cursor, sampleCount);
  cursor += sampleCount * 4;

  const smartPaceLut = readFloat32ArrayLE(buffer, cursor, sampleCount);
  cursor += sampleCount * 4;

  const speedsKmh = new Float32Array(sampleCount);
  const speedView = new DataView(buffer, cursor, sampleCount * 2);
  for (let i = 0; i < sampleCount; i++) {
    speedsKmh[i] = speedView.getUint16(i * 2, true) / 10;
  }
  cursor += align4(sampleCount * 2);

  const modeIds = new Uint8Array(sampleCount);
  modeIds.set(new Uint8Array(buffer, cursor, sampleCount));
  cursor += align4(sampleCount);

  const lngStreamBytes = new Uint8Array(buffer, cursor, lngDeltaByteLen);
  const lngDecoded = decodeDeltaInt32Stream(lngStreamBytes, sampleCount);
  cursor += align4(lngDeltaByteLen);

  const latStreamBytes = new Uint8Array(buffer, cursor, latDeltaByteLen);
  const latDecoded = decodeDeltaInt32Stream(latStreamBytes, sampleCount);
  cursor += align4(latDeltaByteLen);

  const metaSlice = new Uint8Array(buffer, cursor, stopsMetaByteLen);
  const parsedMeta = JSON.parse(utf8Decoder.decode(metaSlice)) as SerializedDayStopsMeta;

  return {
    dateKey: entry.dateKey,
    dayStartMs,
    dayEndMs,
    title: parsedMeta.title || entry.dateKey,
    totalDistanceM: entry.totalDistanceM,
    activeDurationS: entry.activeDurationS,
    dominantMode: entry.dominantMode,
    modes: parsedMeta.modes ?? [entry.dominantMode],
    bounds: parsedMeta.bounds,
    arcStepM,
    smartTotalActiveWeightedMs,
    smartLongDwellCount,
    sampleCount,
    lngs: lngDecoded.values,
    lats: latDecoded.values,
    lngDeltas: lngDecoded.deltas,
    latDeltas: latDecoded.deltas,
    cumDist,
    timestampsOffsetSec,
    dampedBearing,
    signedCurvature,
    speedsKmh,
    modeIds,
    smartPaceLut,
    stops: parsedMeta.stops ?? [],
    segments: parsedMeta.segments ?? [],
    subwayPortals: parsedMeta.subwayPortals ?? [],
    corridorNeighborDayKeys: parsedMeta.corridorNeighborDayKeys ?? [],
    dwellRanges: parsedMeta.dwellRanges ?? [],
  };
}

/**
 * Hydrates a `Trip` object from a single decoded binary day slice, attaching
 * `prebakedBinary` so `AnimationController` bypasses runtime jitter clustering
 * and spline resampling completely.
 */
export function hydrateTripFromDecodedDay(day: DecodedChronoMapDay): Trip {
  const n = day.sampleCount;
  const waypoints: Waypoint[] = new Array(n);
  const t0 = day.dayStartMs;

  for (let i = 0; i < n; i++) {
    const modeIdx = day.modeIds[i] ?? 5;
    const mode = MODE_INDEX_TO_MODE[modeIdx] ?? 'STILL';
    waypoints[i] = {
      lat: day.lats[i],
      lng: day.lngs[i],
      timestampMs: t0 + Math.round(day.timestampsOffsetSec[i] * 1000),
      mode,
      speedKmh: day.speedsKmh[i],
      bearing: day.dampedBearing[i],
      cumulativeDistanceM: day.cumDist[i],
    };
  }

  const prebakedBinary: PrebakedBinaryDay = {
    arcStepM: day.arcStepM,
    smartTotalActiveWeightedMs: day.smartTotalActiveWeightedMs,
    smartLongDwellCount: day.smartLongDwellCount,
    sampleCount: day.sampleCount,
    lats: day.lats,
    lngs: day.lngs,
    cumDist: day.cumDist,
    timestampsOffsetSec: day.timestampsOffsetSec,
    dampedBearing: day.dampedBearing,
    signedCurvature: day.signedCurvature,
    speedsKmh: day.speedsKmh,
    modeIds: day.modeIds,
    smartPaceLut: day.smartPaceLut,
    subwayPortals: day.subwayPortals,
    corridorNeighborDayKeys: day.corridorNeighborDayKeys,
    dwellRanges: day.dwellRanges,
  };

  const bounds =
    day.bounds && day.bounds.length === 2 ? day.bounds : computeBounds(waypoints);

  return {
    id: `day-${day.dateKey}`,
    dateKey: day.dateKey,
    title: day.title,
    startTimeMs: day.dayStartMs,
    endTimeMs: day.dayEndMs,
    durationMs: Math.max(1000, day.dayEndMs - day.dayStartMs),
    distanceM: day.totalDistanceM,
    modes: day.modes.length > 0 ? day.modes : [day.dominantMode],
    waypoints,
    segments: day.segments,
    visits: day.stops,
    bounds,
    prebakedBinary,
  };
}

export class ChronoMapBinaryArchive {
  public readonly version: number;
  public readonly flags: number;
  public readonly dayCount: number;
  public readonly tocByteOffset: number;
  public readonly tocByteLength: number;
  public readonly metaByteLength: number;
  public readonly globalMeta: ChronoMapArchiveGlobalMeta;
  public readonly toc: ChronoMapTocEntry[];

  private readonly buffer: ArrayBuffer;
  private readonly tocByDateKey: Map<string, ChronoMapTocEntry>;

  private constructor(
    buffer: ArrayBuffer,
    version: number,
    flags: number,
    dayCount: number,
    tocByteOffset: number,
    tocByteLength: number,
    metaByteLength: number,
    globalMeta: ChronoMapArchiveGlobalMeta,
    toc: ChronoMapTocEntry[]
  ) {
    this.buffer = buffer;
    this.version = version;
    this.flags = flags;
    this.dayCount = dayCount;
    this.tocByteOffset = tocByteOffset;
    this.tocByteLength = tocByteLength;
    this.metaByteLength = metaByteLength;
    this.globalMeta = globalMeta;
    this.toc = toc;
    this.tocByDateKey = new Map(toc.map((entry) => [entry.dateKey, entry]));
  }

  public static isChronoMapBuffer(data: ArrayBuffer | Uint8Array): boolean {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    if (bytes.byteLength < CHRONOMAP_HEADER_BYTES) return false;
    return (
      bytes[0] === 0x43 && // 'C'
      bytes[1] === 0x48 && // 'H'
      bytes[2] === 0x52 && // 'R'
      bytes[3] === 0x4d // 'M'
    );
  }

  /**
   * Encodes compiled days + global place/corridor metadata into a self-contained
   * `.chronomap` binary `ArrayBuffer` with O(1) random-access TOC.
   */
  public static encode(
    days: ChronoMapDayPayloadInput[],
    globalMeta: ChronoMapArchiveGlobalMeta
  ): ArrayBuffer {
    const dayPayloads: Uint8Array[] = new Array(days.length);
    for (let i = 0; i < days.length; i++) {
      dayPayloads[i] = encodeSingleDayPayload(days[i]);
    }

    const tocByteLength = days.length * CHRONOMAP_TOC_ENTRY_BYTES;

    // Two-pass metadata encoding so compiledBytes inside globalMeta is exact
    const computeLayout = (metaBytesLen: number) => {
      const metaAlignedLen = align4(metaBytesLen);
      const tocByteOffset = CHRONOMAP_HEADER_BYTES + metaAlignedLen;
      let dataCursor = tocByteOffset + tocByteLength;
      const offsets: number[] = new Array(days.length);
      for (let i = 0; i < days.length; i++) {
        offsets[i] = dataCursor;
        dataCursor += align4(dayPayloads[i].byteLength);
      }
      return { metaAlignedLen, tocByteOffset, offsets, totalBytes: dataCursor };
    };

    const metaDraft: ChronoMapArchiveGlobalMeta = { ...globalMeta };
    let metaBytes = utf8Encoder.encode(JSON.stringify(metaDraft));
    let layout = computeLayout(metaBytes.byteLength);
    metaDraft.compiledBytes = layout.totalBytes;
    metaBytes = utf8Encoder.encode(JSON.stringify(metaDraft));
    layout = computeLayout(metaBytes.byteLength);
    if (metaDraft.compiledBytes !== layout.totalBytes) {
      metaDraft.compiledBytes = layout.totalBytes;
      metaBytes = utf8Encoder.encode(JSON.stringify(metaDraft));
      layout = computeLayout(metaBytes.byteLength);
    }

    const out = new Uint8Array(layout.totalBytes);
    const view = new DataView(out.buffer);

    // 1. Header (24 bytes)
    out[0] = 0x43; // 'C'
    out[1] = 0x48; // 'H'
    out[2] = 0x52; // 'R'
    out[3] = 0x4d; // 'M'
    view.setUint16(4, CHRONOMAP_FORMAT_VERSION, true);
    view.setUint16(
      6,
      CHRONOMAP_FLAG_PREBAKED_PHYSICS |
        CHRONOMAP_FLAG_GHOST_CORRIDORS |
        CHRONOMAP_FLAG_PLACE_INTELLIGENCE,
      true
    );
    view.setUint32(8, days.length >>> 0, true);
    view.setUint32(12, layout.tocByteOffset >>> 0, true);
    view.setUint32(16, tocByteLength >>> 0, true);
    view.setUint32(20, metaBytes.byteLength >>> 0, true);

    // 2. Global place/corridor metadata JSON
    out.set(metaBytes, CHRONOMAP_HEADER_BYTES);

    // 3. Per-day fixed-stride TOC entries (40 bytes each)
    let tocCursor = layout.tocByteOffset;
    for (let i = 0; i < days.length; i++) {
      const d = days[i];
      const keyBytes = utf8Encoder.encode(d.dateKey.slice(0, 10));
      out.set(keyBytes.subarray(0, Math.min(10, keyBytes.byteLength)), tocCursor);
      view.setUint16(tocCursor + 10, Math.min(65535, d.stops.length), true);
      view.setUint8(tocCursor + 12, MODE_TO_MODE_INDEX[d.dominantMode] ?? 5);
      view.setUint8(tocCursor + 13, 0);
      view.setUint16(tocCursor + 14, 0, true);
      view.setFloat64(tocCursor + 16, d.dayStartMs, true);
      view.setFloat32(tocCursor + 24, d.totalDistanceM, true);
      view.setFloat32(tocCursor + 28, d.activeDurationS, true);
      view.setUint32(tocCursor + 32, layout.offsets[i] >>> 0, true);
      view.setUint32(tocCursor + 36, dayPayloads[i].byteLength >>> 0, true);
      tocCursor += CHRONOMAP_TOC_ENTRY_BYTES;
    }

    // 4. Per-day pre-baked payloads
    for (let i = 0; i < days.length; i++) {
      out.set(dayPayloads[i], layout.offsets[i]);
    }

    return out.buffer;
  }

  /**
   * Opens a `.chronomap` binary `ArrayBuffer` in O(1) header + TOC time
   * without deserializing any day payloads.
   */
  public static fromBuffer(buffer: ArrayBuffer): ChronoMapBinaryArchive {
    if (!ChronoMapBinaryArchive.isChronoMapBuffer(buffer)) {
      throw new Error('Invalid .chronomap file: missing CHRM binary header.');
    }

    const view = new DataView(buffer);
    const version = view.getUint16(4, true);
    if (version !== CHRONOMAP_FORMAT_VERSION) {
      throw new Error(`Unsupported .chronomap format version: ${version}.`);
    }

    const flags = view.getUint16(6, true);
    const dayCount = view.getUint32(8, true);
    const tocByteOffset = view.getUint32(12, true);
    const tocByteLength = view.getUint32(16, true);
    const metaByteLength = view.getUint32(20, true);

    if (
      CHRONOMAP_HEADER_BYTES + metaByteLength > buffer.byteLength ||
      tocByteOffset + tocByteLength > buffer.byteLength ||
      tocByteLength < dayCount * CHRONOMAP_TOC_ENTRY_BYTES
    ) {
      throw new Error('Corrupted .chronomap archive: header bounds exceed file size.');
    }

    const metaSlice = new Uint8Array(buffer, CHRONOMAP_HEADER_BYTES, metaByteLength);
    const globalMeta = JSON.parse(
      utf8Decoder.decode(metaSlice)
    ) as ChronoMapArchiveGlobalMeta;

    const toc: ChronoMapTocEntry[] = new Array(dayCount);
    const rawBytes = new Uint8Array(buffer);
    let tocCursor = tocByteOffset;

    for (let i = 0; i < dayCount; i++) {
      const dateKey = utf8Decoder
        .decode(rawBytes.subarray(tocCursor, tocCursor + 10))
        .replace(/\0+$/, '');
      const stopCount = view.getUint16(tocCursor + 10, true);
      const dominantModeIdx = view.getUint8(tocCursor + 12);
      const dayStartMs = view.getFloat64(tocCursor + 16, true);
      const totalDistanceM = view.getFloat32(tocCursor + 24, true);
      const activeDurationS = view.getFloat32(tocCursor + 28, true);
      const byteOffset = view.getUint32(tocCursor + 32, true);
      const byteLength = view.getUint32(tocCursor + 36, true);

      toc[i] = {
        dateKey,
        dayStartMs,
        totalDistanceM,
        activeDurationS,
        stopCount,
        dominantMode: MODE_INDEX_TO_MODE[dominantModeIdx] ?? 'STILL',
        byteOffset,
        byteLength,
      };
      tocCursor += CHRONOMAP_TOC_ENTRY_BYTES;
    }

    return new ChronoMapBinaryArchive(
      buffer,
      version,
      flags,
      dayCount,
      tocByteOffset,
      tocByteLength,
      metaByteLength,
      globalMeta,
      toc
    );
  }

  public getBuffer(): ArrayBuffer {
    return this.buffer;
  }

  public getTocEntry(dateKey: string): ChronoMapTocEntry | null {
    const normalized = dateKey.startsWith('day-') ? dateKey.slice(4) : dateKey;
    return this.tocByDateKey.get(normalized) ?? null;
  }

  public decodeDaySlice(
    dateKeyOrEntry: string | ChronoMapTocEntry
  ): DecodedChronoMapDay | null {
    const entry =
      typeof dateKeyOrEntry === 'string'
        ? this.getTocEntry(dateKeyOrEntry)
        : dateKeyOrEntry;
    if (!entry) return null;
    return decodeDaySlice(this.buffer, entry);
  }

  public decodeDayAsTrip(dateKeyOrTripId: string): Trip | null {
    const decoded = this.decodeDaySlice(dateKeyOrTripId);
    if (!decoded) return null;
    return hydrateTripFromDecodedDay(decoded);
  }

  public buildSummaryIndex(): TimelineSummaryIndex {
    const days = this.globalMeta.daySummaries ?? [];
    return {
      days,
      journeys: days.map((d) => ({ ...d, viewMode: 'JOURNEY' as const })),
      yearMonths: this.globalMeta.yearMonths ?? [],
      stats: {
        ...this.globalMeta.stats,
        schema: 'CHRONOMAP_BINARY',
      },
      lifetimeStats: this.globalMeta.lifetimeStats,
    };
  }
}
