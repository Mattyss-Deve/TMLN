import { isValidCoordinate } from './geo';

export interface ParsedExifMetadata {
  timestampMs: number | null;
  lat: number | null;
  lng: number | null;
  cameraModel?: string;
}

function readAscii(
  view: DataView,
  offset: number,
  length: number
): string {
  let out = '';
  const max = Math.min(view.byteLength, offset + length);
  for (let i = offset; i < max; i++) {
    const code = view.getUint8(i);
    if (code === 0) break;
    out += String.fromCharCode(code);
  }
  return out.trim();
}

function readRational(
  view: DataView,
  offset: number,
  littleEndian: boolean
): number {
  if (offset + 8 > view.byteLength) return 0;
  const num = view.getUint32(offset, littleEndian);
  const den = view.getUint32(offset + 4, littleEndian);
  return den === 0 ? 0 : num / den;
}

function parseExifDateString(
  raw: string,
  offsetStr?: string
): number | null {
  // Format: "YYYY:MM:DD HH:MM:SS"
  const m = raw.match(
    /^(\d{4}):(\d{2}):(\d{2})\s+(\d{2}):(\d{2}):(\d{2})/
  );
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  if (offsetStr && /^[+-]\d{2}:\d{2}$/.test(offsetStr)) {
    const parsed = Date.parse(`${y}-${mo}-${d}T${h}:${mi}:${s}${offsetStr}`);
    if (Number.isFinite(parsed)) return parsed;
  }
  const local = new Date(
    Number(y),
    Number(mo) - 1,
    Number(d),
    Number(h),
    Number(mi),
    Number(s)
  );
  const ms = local.getTime();
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Zero-dependency binary JPEG/EXIF/GPS parser running natively in Web Workers:
 * extracts `DateTimeOriginal`, `GPSLatitude`/`GPSLongitude`, and `Make`/`Model`
 * without external library dependencies.
 */
export function parseExifFromBuffer(buffer: ArrayBuffer): ParsedExifMetadata {
  const empty: ParsedExifMetadata = { timestampMs: null, lat: null, lng: null };
  if (buffer.byteLength < 14) return empty;

  const view = new DataView(buffer);
  // JPEG SOI marker 0xFFD8
  if (view.getUint16(0, false) !== 0xffd8) {
    return empty;
  }

  let offset = 2;
  let tiffStart = -1;

  while (offset + 4 <= view.byteLength) {
    if (view.getUint8(offset) !== 0xff) break;
    const marker = view.getUint8(offset + 1);
    if (marker === 0xda || marker === 0xd9) break; // SOS / EOI
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const segLen = view.getUint16(offset + 2, false);
    if (segLen < 2 || offset + 2 + segLen > view.byteLength) break;

    if (marker === 0xe1 && segLen >= 14) {
      // Check "Exif\0\0"
      if (readAscii(view, offset + 4, 4) === 'Exif') {
        tiffStart = offset + 10;
        break;
      }
    }
    offset += 2 + segLen;
  }

  if (tiffStart < 0 || tiffStart + 8 > view.byteLength) {
    return empty;
  }

  const byteOrder = view.getUint16(tiffStart, false);
  const littleEndian = byteOrder === 0x4949; // 'II'
  if (!littleEndian && byteOrder !== 0x4d4d) {
    return empty;
  }
  if (view.getUint16(tiffStart + 2, littleEndian) !== 0x002a) {
    return empty;
  }

  const ifd0Offset = view.getUint32(tiffStart + 4, littleEndian);
  const ifd0Pos = tiffStart + ifd0Offset;
  if (ifd0Pos + 2 > view.byteLength) return empty;

  let make = '';
  let model = '';
  let dateIfd0 = '';
  let dateOriginal = '';
  let dateDigitized = '';
  let offsetTimeOriginal = '';
  let exifIfdOffset = 0;
  let gpsIfdOffset = 0;

  const readStringValue = (
    count: number,
    valueOffsetFieldPos: number
  ): string => {
    if (count <= 0) return '';
    if (count <= 4) {
      return readAscii(view, valueOffsetFieldPos, count);
    }
    const rel = view.getUint32(valueOffsetFieldPos, littleEndian);
    const abs = tiffStart + rel;
    if (abs < 0 || abs >= view.byteLength) return '';
    return readAscii(view, abs, Math.min(count, 64));
  };

  const scanIfd = (
    ifdPos: number,
    onTag: (tag: number, type: number, count: number, valueFieldPos: number) => void
  ) => {
    if (ifdPos < tiffStart || ifdPos + 2 > view.byteLength) return;
    const count = view.getUint16(ifdPos, littleEndian);
    for (let i = 0; i < count; i++) {
      const entryPos = ifdPos + 2 + i * 12;
      if (entryPos + 12 > view.byteLength) break;
      const tag = view.getUint16(entryPos, littleEndian);
      const type = view.getUint16(entryPos + 2, littleEndian);
      const valCount = view.getUint32(entryPos + 4, littleEndian);
      onTag(tag, type, valCount, entryPos + 8);
    }
  };

  scanIfd(ifd0Pos, (tag, _type, count, valPos) => {
    if (tag === 0x010f) make = readStringValue(count, valPos);
    else if (tag === 0x0110) model = readStringValue(count, valPos);
    else if (tag === 0x0132) dateIfd0 = readStringValue(count, valPos);
    else if (tag === 0x8769) exifIfdOffset = view.getUint32(valPos, littleEndian);
    else if (tag === 0x8825) gpsIfdOffset = view.getUint32(valPos, littleEndian);
  });

  if (exifIfdOffset > 0) {
    scanIfd(tiffStart + exifIfdOffset, (tag, _type, count, valPos) => {
      if (tag === 0x9003) dateOriginal = readStringValue(count, valPos);
      else if (tag === 0x9004) dateDigitized = readStringValue(count, valPos);
      else if (tag === 0x9011) offsetTimeOriginal = readStringValue(count, valPos);
    });
  }

  let latRef = 'N';
  let lngRef = 'E';
  let latVal: number | null = null;
  let lngVal: number | null = null;

  if (gpsIfdOffset > 0) {
    scanIfd(tiffStart + gpsIfdOffset, (tag, _type, count, valPos) => {
      if (tag === 0x0001) {
        latRef = readStringValue(count, valPos).toUpperCase() || 'N';
      } else if (tag === 0x0003) {
        lngRef = readStringValue(count, valPos).toUpperCase() || 'E';
      } else if ((tag === 0x0002 || tag === 0x0004) && count >= 3) {
        const rel = view.getUint32(valPos, littleEndian);
        const abs = tiffStart + rel;
        if (abs + 24 <= view.byteLength) {
          const deg = readRational(view, abs, littleEndian);
          const min = readRational(view, abs + 8, littleEndian);
          const sec = readRational(view, abs + 16, littleEndian);
          const decimal = deg + min / 60 + sec / 3600;
          if (Number.isFinite(decimal)) {
            if (tag === 0x0002) latVal = decimal;
            else lngVal = decimal;
          }
        }
      }
    });
  }

  if (latVal !== null && latRef === 'S') latVal = -latVal;
  if (lngVal !== null && lngRef === 'W') lngVal = -lngVal;

  const validGps =
    latVal !== null && lngVal !== null && isValidCoordinate(latVal, lngVal);

  const rawDate = dateOriginal || dateDigitized || dateIfd0;
  const timestampMs = rawDate
    ? parseExifDateString(rawDate, offsetTimeOriginal || undefined)
    : null;

  const cameraModel =
    model && make && !model.toLowerCase().startsWith(make.toLowerCase())
      ? `${make} ${model}`
      : model || make || undefined;

  return {
    timestampMs,
    lat: validGps ? latVal : null,
    lng: validGps ? lngVal : null,
    cameraModel,
  };
}

/**
 * Fallback camera timestamp parser from standard mobile photo filenames:
 * e.g. `IMG_20251020_164210.jpg`, `PXL_20251020_144210123.jpg`,
 * `2025-10-20 16.42.10.jpg`, `Screenshot_20251020-164210.png`.
 */
export function parseTimestampFromFilename(fileName: string): number | null {
  const base = fileName.split('/').pop() ?? fileName;

  // Compact YYYYMMDD[_-]HHMMSS[mmm] (Android IMG_, Pixel PXL_ with 3ms digits, Screenshot_, VID_)
  const compact = base.match(
    /(?:^|[^\d])(20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])[_-]([01]\d|2[0-3])([0-5]\d)([0-5]\d)(?:\d{3})?(?:[^\d]|$)/
  );
  if (compact) {
    const [, y, mo, d, h, mi, s] = compact;
    const isPxlUtc = /^PXL_/i.test(base);
    const ms = isPxlUtc
      ? Date.UTC(
          Number(y),
          Number(mo) - 1,
          Number(d),
          Number(h),
          Number(mi),
          Number(s)
        )
      : new Date(
          Number(y),
          Number(mo) - 1,
          Number(d),
          Number(h),
          Number(mi),
          Number(s)
        ).getTime();
    if (Number.isFinite(ms)) return ms;
  }

  // Separated YYYY-MM-DD[ _T]HH[:.-]MM[:.-]SS
  const isoLike = base.match(
    /(20\d{2})[-_.](0[1-9]|1[0-2])[-_.](0[1-9]|[12]\d|3[01])[\s_T-]([01]\d|2[0-3])[:.-]([0-5]\d)[:.-]([0-5]\d)/
  );
  if (isoLike) {
    const [, y, mo, d, h, mi, s] = isoLike;
    const ms = new Date(
      Number(y),
      Number(mo) - 1,
      Number(d),
      Number(h),
      Number(mi),
      Number(s)
    ).getTime();
    if (Number.isFinite(ms)) return ms;
  }

  return null;
}

/**
 * Identifies screenshots, screen captures, and forwarded messaging memes from
 * either Google Takeout `googlePhotosOrigin` metadata or filename patterns.
 */
export function detectIsScreenshot(
  fileName: string,
  googlePhotosOrigin?: unknown
): boolean {
  const base = (fileName.split('/').pop() ?? fileName).toLowerCase();
  if (
    base.startsWith('screenshot') ||
    base.startsWith('screen_shot') ||
    base.startsWith('screen shot') ||
    base.startsWith('screencap') ||
    base.startsWith('fb_img_') ||
    base.startsWith('received_') ||
    base.includes('whatsapp image') ||
    base.includes('screenshot_') ||
    base.includes('screen_recording') ||
    /\bmeme\b/.test(base)
  ) {
    return true;
  }

  if (googlePhotosOrigin && typeof googlePhotosOrigin === 'object') {
    const jsonStr = JSON.stringify(googlePhotosOrigin).toLowerCase();
    if (
      jsonStr.includes('screenshot') ||
      jsonStr.includes('screen_capture') ||
      jsonStr.includes('screen capture') ||
      jsonStr.includes('meme')
    ) {
      return true;
    }
  }

  return false;
}
