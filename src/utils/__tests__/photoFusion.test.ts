import { describe, expect, it } from 'vitest';
import type { PhotoPin, TimelineFusionDay } from '../../types/timeline';
import {
  detectIsScreenshot,
  parseExifFromBuffer,
  parseTimestampFromFilename,
} from '../exifParser';
import {
  groupPhotoPinsIntoStacks,
  PHOTO_DB_NAME,
  resolveDayCoverPin,
} from '../photoStore';
import {
  extractZipEntryBytes,
  extractZipEntryText,
  readZipCentralDirectory,
} from '../streamingZip';
import {
  computeGpsConfidence,
  fuseAndClusterPhotos,
  interpolateTimelinePosition,
  matchSidecarToMediaPath,
  parseTakeoutSidecarJson,
  type RawPhotoCandidate,
} from '../../workers/photoFusion';

const utf8Encoder = new TextEncoder();

/**
 * Constructs a valid, spec-compliant stored (method 0) PKZIP archive in memory
 * so we can test the zero-RAM streaming ZIP reader without external dependencies.
 */
function buildSyntheticStoredZip(
  entries: { name: string; content: Uint8Array }[]
): Blob {
  const localParts: Uint8Array<ArrayBuffer>[] = [];
  const cdParts: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = utf8Encoder.encode(entry.name);
    const data = new Uint8Array(entry.content.byteLength);
    data.set(entry.content);

    // Local File Header (30 bytes + name)
    const lh = new ArrayBuffer(30 + nameBytes.length);
    const lv = new DataView(lh);
    lv.setUint32(0, 0x04034b50, true); // Local header signature
    lv.setUint16(4, 20, true); // Version needed
    lv.setUint16(6, 0, true); // General purpose flags
    lv.setUint16(8, 0, true); // Compression method 0 (stored)
    lv.setUint16(10, 0, true); // Mod time
    lv.setUint16(12, 0, true); // Mod date
    lv.setUint32(14, 0, true); // CRC32 (not checked during read)
    lv.setUint32(18, data.byteLength, true); // Compressed size
    lv.setUint32(22, data.byteLength, true); // Uncompressed size
    lv.setUint16(26, nameBytes.length, true); // Name len
    lv.setUint16(28, 0, true); // Extra len
    new Uint8Array(lh, 30).set(nameBytes);

    localParts.push(new Uint8Array(lh), data);

    // Central Directory Header (46 bytes + name)
    const cd = new ArrayBuffer(46 + nameBytes.length);
    const cv = new DataView(cd);
    cv.setUint32(0, 0x02014b50, true); // Central Dir signature
    cv.setUint16(4, 20, true); // Version made by
    cv.setUint16(6, 20, true); // Version needed
    cv.setUint16(8, 0, true); // Flags
    cv.setUint16(10, 0, true); // Compression method 0 (stored)
    cv.setUint16(12, 0, true); // Mod time
    cv.setUint16(14, 0, true); // Mod date
    cv.setUint32(16, 0, true); // CRC32
    cv.setUint32(20, data.byteLength, true); // Compressed size
    cv.setUint32(24, data.byteLength, true); // Uncompressed size
    cv.setUint16(28, nameBytes.length, true); // Name len
    cv.setUint16(30, 0, true); // Extra len
    cv.setUint16(32, 0, true); // Comment len
    cv.setUint16(34, 0, true); // Disk number start
    cv.setUint16(36, 0, true); // Internal attr
    cv.setUint32(38, 0, true); // External attr
    cv.setUint32(42, offset, true); // Local header offset
    new Uint8Array(cd, 46).set(nameBytes);

    cdParts.push(new Uint8Array(cd));
    offset += 30 + nameBytes.length + data.byteLength;
  }

  const cdOffset = offset;
  let cdSize = 0;
  for (const part of cdParts) cdSize += part.byteLength;

  // End of Central Directory Record (22 bytes)
  const eocd = new ArrayBuffer(22);
  const ev = new DataView(eocd);
  ev.setUint32(0, 0x06054b50, true); // EOCD signature
  ev.setUint16(4, 0, true); // Disk number
  ev.setUint16(6, 0, true); // Disk with CD
  ev.setUint16(8, entries.length, true); // Entries on disk
  ev.setUint16(10, entries.length, true); // Total entries
  ev.setUint32(12, cdSize, true); // CD size
  ev.setUint32(16, cdOffset, true); // CD offset
  ev.setUint16(20, 0, true); // Comment len

  return new Blob([...localParts, ...cdParts, new Uint8Array(eocd)], {
    type: 'application/zip',
  });
}

/**
 * Crafts a minimal valid JPEG containing a Little-Endian TIFF APP1 EXIF block
 * with Make, Model, DateTimeOriginal, OffsetTimeOriginal, and GPS DMS coordinates.
 */
function buildSyntheticExifJpeg(): ArrayBuffer {
  const tiffBuf = new ArrayBuffer(512);
  const tv = new DataView(tiffBuf);
  const tb = new Uint8Array(tiffBuf);

  const writeAscii = (pos: number, text: string): number => {
    const bytes = utf8Encoder.encode(`${text}\0`);
    tb.set(bytes, pos);
    return bytes.length;
  };

  // TIFF Header (Little-Endian "II", magic 42, IFD0 offset 8)
  tv.setUint16(0, 0x4949, false);
  tv.setUint16(2, 42, true);
  tv.setUint32(4, 8, true);

  // Layout offsets inside TIFF
  const ifd0Pos = 8; // 4 entries -> 2 + 4*12 + 4 = 54 bytes (ends at 62)
  const exifIfdPos = 64; // 2 entries -> 2 + 2*12 + 4 = 30 bytes (ends at 94)
  const gpsIfdPos = 96; // 4 entries -> 2 + 4*12 + 4 = 54 bytes (ends at 150)

  let dataCursor = 160;
  const makeOffset = dataCursor;
  const makeLen = writeAscii(dataCursor, 'Google');
  dataCursor += makeLen + 2;

  const modelOffset = dataCursor;
  const modelLen = writeAscii(dataCursor, 'Pixel 9 Pro');
  dataCursor += modelLen + 2;

  const dateOffset = dataCursor;
  const dateLen = writeAscii(dataCursor, '2025:10:20 16:42:10');
  dataCursor += dateLen + 2;

  const tzOffset = dataCursor;
  const tzLen = writeAscii(dataCursor, '+02:00');
  dataCursor += tzLen + 2;

  // GPS Latitude: 50° 5' 27.24" N = 50.0909
  const latOffset = dataCursor;
  tv.setUint32(dataCursor, 50, true);
  tv.setUint32(dataCursor + 4, 1, true);
  tv.setUint32(dataCursor + 8, 5, true);
  tv.setUint32(dataCursor + 12, 1, true);
  tv.setUint32(dataCursor + 16, 2724, true);
  tv.setUint32(dataCursor + 20, 100, true);
  dataCursor += 24;

  // GPS Longitude: 14° 24' 1.80" E = 14.4005
  const lngOffset = dataCursor;
  tv.setUint32(dataCursor, 14, true);
  tv.setUint32(dataCursor + 4, 1, true);
  tv.setUint32(dataCursor + 8, 24, true);
  tv.setUint32(dataCursor + 12, 1, true);
  tv.setUint32(dataCursor + 16, 180, true);
  tv.setUint32(dataCursor + 20, 100, true);
  dataCursor += 24;

  const writeIfdEntry = (
    base: number,
    index: number,
    tag: number,
    type: number,
    count: number,
    valueOrOffset: number
  ) => {
    const p = base + 2 + index * 12;
    tv.setUint16(p, tag, true);
    tv.setUint16(p + 2, type, true);
    tv.setUint32(p + 4, count, true);
    tv.setUint32(p + 8, valueOrOffset, true);
  };

  // IFD0: Make, Model, ExifIFD, GPSIFD
  tv.setUint16(ifd0Pos, 4, true);
  writeIfdEntry(ifd0Pos, 0, 0x010f, 2, makeLen, makeOffset);
  writeIfdEntry(ifd0Pos, 1, 0x0110, 2, modelLen, modelOffset);
  writeIfdEntry(ifd0Pos, 2, 0x8769, 4, 1, exifIfdPos);
  writeIfdEntry(ifd0Pos, 3, 0x8825, 4, 1, gpsIfdPos);

  // ExifIFD: DateTimeOriginal, OffsetTimeOriginal
  tv.setUint16(exifIfdPos, 2, true);
  writeIfdEntry(exifIfdPos, 0, 0x9003, 2, dateLen, dateOffset);
  writeIfdEntry(exifIfdPos, 1, 0x9011, 2, tzLen, tzOffset);

  // GPSIFD: LatRef 'N', Lat, LngRef 'E', Lng
  tv.setUint16(gpsIfdPos, 4, true);
  writeIfdEntry(gpsIfdPos, 0, 0x0001, 2, 2, 0x004e); // 'N\0' inline
  writeIfdEntry(gpsIfdPos, 1, 0x0002, 5, 3, latOffset);
  writeIfdEntry(gpsIfdPos, 2, 0x0003, 2, 2, 0x0045); // 'E\0' inline
  writeIfdEntry(gpsIfdPos, 3, 0x0004, 5, 3, lngOffset);

  const tiffLen = dataCursor;
  const app1PayloadLen = 2 + 6 + tiffLen; // length field + "Exif\0\0" + TIFF
  const jpeg = new ArrayBuffer(2 + 2 + app1PayloadLen + 2);
  const jv = new DataView(jpeg);
  const jb = new Uint8Array(jpeg);

  jv.setUint16(0, 0xffd8, false); // SOI
  jv.setUint16(2, 0xffe1, false); // APP1
  jv.setUint16(4, app1PayloadLen, false);
  jb.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 6); // "Exif\0\0"
  jb.set(tb.subarray(0, tiffLen), 12);
  jv.setUint16(12 + tiffLen, 0xffd9, false); // EOI

  return jpeg;
}

describe('Zero-RAM Streaming ZIP Reader (streamingZip.ts)', () => {
  it('reads Central Directory and extracts targeted Takeout entries via slice()', async () => {
    const sidecarPayload = JSON.stringify({
      title: 'PXL_20251020_144210.jpg',
      photoTakenTime: { timestamp: '1760971330' },
      geoData: { latitude: 50.0909, longitude: 14.4005 },
    });
    const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xd9]);

    const zipBlob = buildSyntheticStoredZip([
      {
        name: 'Takeout/Google Photos/Photos from 2025/PXL_20251020_144210.jpg',
        content: fakeJpeg,
      },
      {
        name: 'Takeout/Google Photos/Photos from 2025/PXL_20251020_144210.jpg.supplemental-metadata.json',
        content: utf8Encoder.encode(sidecarPayload),
      },
    ]);

    const entries = await readZipCentralDirectory(zipBlob);
    expect(entries).toHaveLength(2);
    expect(entries[0].name).toContain('PXL_20251020_144210.jpg');
    expect(entries[1].name).toContain('.supplemental-metadata.json');

    const extractedText = await extractZipEntryText(zipBlob, entries[1]);
    expect(JSON.parse(extractedText).title).toBe('PXL_20251020_144210.jpg');

    const extractedImg = await extractZipEntryBytes(zipBlob, entries[0]);
    expect(Array.from(extractedImg)).toEqual(Array.from(fakeJpeg));
  });
});

describe('Binary EXIF/GPS Parser & Screenshot Heuristics (exifParser.ts)', () => {
  it('extracts DateTimeOriginal, GPS coordinates, and Camera Model from JPEG EXIF', () => {
    const jpeg = buildSyntheticExifJpeg();
    const parsed = parseExifFromBuffer(jpeg);

    expect(parsed.timestampMs).toBe(Date.parse('2025-10-20T16:42:10+02:00'));
    expect(parsed.lat).not.toBeNull();
    expect(parsed.lng).not.toBeNull();
    expect(parsed.lat!).toBeCloseTo(50.0909, 4);
    expect(parsed.lng!).toBeCloseTo(14.4005, 4);
    expect(parsed.cameraModel).toBe('Google Pixel 9 Pro');
  });

  it('parses fallback timestamps from Android, Pixel UTC, and ISO filenames', () => {
    expect(parseTimestampFromFilename('PXL_20251020_144210123.jpg')).toBe(
      Date.UTC(2025, 9, 20, 14, 42, 10)
    );
    expect(parseTimestampFromFilename('IMG_20251020_164210.jpg')).toBe(
      new Date(2025, 9, 20, 16, 42, 10).getTime()
    );
    expect(parseTimestampFromFilename('2025-10-20 16.42.10.jpg')).toBe(
      new Date(2025, 9, 20, 16, 42, 10).getTime()
    );
  });

  it('detects screenshots and forwarded messaging images accurately', () => {
    expect(detectIsScreenshot('Screenshot_20251020-164210.png')).toBe(true);
    expect(detectIsScreenshot('WhatsApp Image 2025-10-20 at 16.42.jpg')).toBe(true);
    expect(
      detectIsScreenshot('IMG_001.png', {
        mobileUpload: { deviceFolder: { localFolderName: 'Screenshots' } },
      })
    ).toBe(true);
    expect(detectIsScreenshot('PXL_20251020_144210.jpg')).toBe(false);
  });
});

describe('Google Takeout Sidecar Matching, Sensor Fusion & Burst Stacking', () => {
  it('parses Takeout JSON sidecars and matches truncated & duplicate media paths', () => {
    const parsed = parseTakeoutSidecarJson(
      {
        title: 'IMG_001(1).jpg',
        photoTakenTime: { timestamp: '1760971330' },
        geoData: { latitude: 0, longitude: 0 },
        geoDataExif: { latitude: 50.0865, longitude: 14.4114 },
        googlePhotosOrigin: { mobileUpload: { deviceType: 'ANDROID_PHONE' } },
      },
      'fallback.jpg'
    );

    expect(parsed).not.toBeNull();
    expect(parsed!.timestampMs).toBe(1760971330000);
    expect(parsed!.lat).toBeCloseTo(50.0865, 4);
    expect(parsed!.lng).toBeCloseTo(14.4114, 4);
    expect(parsed!.cameraModel).toBe('Android Phone');
    expect(parsed!.isScreenshot).toBe(false);

    const mediaList = [
      'Takeout/Google Photos/Photos from 2025/IMG_001(1).jpg',
      'Takeout/Google Photos/Photos from 2025/very_long_camera_burst_filename_in_prague_castle_sunset.jpg',
    ];

    // Duplicate numbering: IMG_001.jpg(1).json -> IMG_001(1).jpg
    expect(
      matchSidecarToMediaPath(
        'Takeout/Google Photos/Photos from 2025/IMG_001.jpg(1).json',
        'IMG_001.jpg(1)',
        mediaList
      )
    ).toBe(mediaList[0]);

    // 46-char Takeout truncation match
    expect(
      matchSidecarToMediaPath(
        'Takeout/Google Photos/Photos from 2025/very_long_camera_burst_filename_in_prague_cast.supplemental-metadata.json',
        'very_long_camera_burst_filename_in_prague_cast',
        mediaList
      )
    ).toBe(mediaList[1]);
  });

  it('sensor-fuses GPS photos, snaps within 30m of visits, infers GPS-less indoor shots, filters screenshots, and clusters bursts', () => {
    const t0 = Date.parse('2025-10-20T15:00:00Z');
    const tMid = Date.parse('2025-10-20T15:30:00Z');
    const t1 = Date.parse('2025-10-20T16:00:00Z');

    const day: TimelineFusionDay = {
      dayId: '2025-10-20',
      startTimeMs: t0,
      endTimeMs: t1,
      waypoints: [
        { t: t0, lat: 50.0909, lng: 14.4005 },
        { t: tMid, lat: 50.0887, lng: 14.4060 },
        { t: t1, lat: 50.0865, lng: 14.4114 },
      ],
      visits: [
        {
          lat: 50.0909,
          lng: 14.4005,
          name: 'Prague Castle',
          startTimeMs: t0,
          endTimeMs: t0 + 10 * 60_000,
        },
      ],
    };

    // Binary-search interpolation check
    const interp = interpolateTimelinePosition(day, tMid);
    expect(interp!.lat).toBeCloseTo(50.0887, 4);
    expect(computeGpsConfidence(20)).toBe(100);
    expect(computeGpsConfidence(300)).toBeLessThan(80);

    const candidates: RawPhotoCandidate[] = [
      // 1. Noisy GPS ~12m away from Prague Castle visit -> should snap to visit & 100% confidence
      {
        id: 'pin-burst-1',
        fileName: 'PXL_1.jpg',
        title: 'Prague Castle Courtyard',
        timestampMs: t0 + 60_000,
        lat: 50.0910,
        lng: 14.40055,
        sourceType: 'takeout-sidecar',
        isScreenshot: false,
        byteSize: 28_000,
      },
      // 2. Burst companion 90s later & ~15m away -> same stackId, larger byteSize wins cover
      {
        id: 'pin-burst-2',
        fileName: 'PXL_2.jpg',
        title: 'Prague Castle Panorama',
        timestampMs: t0 + 150_000,
        lat: 50.09098,
        lng: 14.40062,
        sourceType: 'takeout-sidecar',
        isScreenshot: false,
        byteSize: 42_000,
      },
      // 3. GPS-less indoor/metro photo -> timeline-inferred with 78% confidence
      {
        id: 'pin-indoor',
        fileName: 'PXL_3.jpg',
        title: 'Malostranska Metro',
        timestampMs: tMid,
        lat: null,
        lng: null,
        sourceType: 'exif',
        isScreenshot: false,
        byteSize: 19_000,
      },
      // 4. Screenshot -> filtered by default
      {
        id: 'pin-screen',
        fileName: 'Screenshot_20251020.png',
        title: 'Screenshot_20251020.png',
        timestampMs: tMid + 60_000,
        lat: null,
        lng: null,
        sourceType: 'exif',
        isScreenshot: true,
      },
      // 5. Unrelated year -> ignored
      {
        id: 'pin-other-year',
        fileName: 'OLD.jpg',
        title: 'OLD.jpg',
        timestampMs: Date.parse('2023-05-01T12:00:00Z'),
        lat: 50.09,
        lng: 14.40,
        sourceType: 'exif',
        isScreenshot: false,
      },
    ];

    const { fused, screenshotSkippedCount } = fuseAndClusterPhotos(candidates, [day]);
    expect(screenshotSkippedCount).toBe(1);
    expect(fused).toHaveLength(3);

    const p1 = fused.find((p) => p.id === 'pin-burst-1')!;
    const p2 = fused.find((p) => p.id === 'pin-burst-2')!;
    const pIndoor = fused.find((p) => p.id === 'pin-indoor')!;

    // Stop snap & 100% confidence (auto-confirmed at >= 85%)
    expect(p1.lat).toBe(50.0909);
    expect(p1.lng).toBe(14.4005);
    expect(p1.confidence).toBe(100);
    expect(p1.status).toBe('confirmed');

    // Burst-Moment stacking (< 3 min & < 40m)
    expect(p1.stackId).toBe(p2.stackId);
    expect(p2.isStackCover).toBe(true);
    expect(p1.isStackCover).toBe(false);

    // Timeline-inferred indoor shot (queued as pending for Confirm/Discard triage)
    expect(pIndoor.sourceType).toBe('timeline-inferred');
    expect(pIndoor.confidence).toBe(78);
    expect(pIndoor.status).toBe('pending');
    expect(pIndoor.lat).toBeCloseTo(50.0887, 4);
    expect(pIndoor.lng).toBeCloseTo(14.4060, 4);
    expect(pIndoor.stackId).not.toBe(p1.stackId);

    // Including screenshots when opted in
    const withScreens = fuseAndClusterPhotos(candidates, [day], {
      includeScreenshots: true,
    });
    expect(withScreens.screenshotSkippedCount).toBe(0);
    expect(withScreens.fused).toHaveLength(4);
  });

  it('groups pins into Burst Stacks and resolves Day Cover sync cleanly', () => {
    expect(PHOTO_DB_NAME).toBe('chronomap_photos_v1');
    const dummyBlob = new Blob(['img'], { type: 'image/webp' });
    const pins: PhotoPin[] = [
      {
        id: 'a',
        dayId: '2025-10-20',
        timestampMs: 1000,
        lat: 50.09,
        lng: 14.4,
        sourceType: 'takeout-sidecar',
        confidence: 92,
        distanceToRouteMeters: 40,
        status: 'confirmed',
        isScreenshot: false,
        title: 'Shot A',
        thumbnailBlob: dummyBlob,
        stackId: 'stack-1',
        isStackCover: false,
        byteSize: 12000,
      },
      {
        id: 'b',
        dayId: '2025-10-20',
        timestampMs: 2000,
        lat: 50.09,
        lng: 14.4,
        sourceType: 'takeout-sidecar',
        confidence: 100,
        distanceToRouteMeters: 8,
        status: 'confirmed',
        isScreenshot: false,
        title: 'Shot B',
        thumbnailBlob: dummyBlob,
        stackId: 'stack-1',
        isStackCover: true,
        byteSize: 24000,
      },
      {
        id: 'c',
        dayId: '2025-10-20',
        timestampMs: 9000,
        lat: 50.08,
        lng: 14.41,
        sourceType: 'timeline-inferred',
        confidence: 78,
        distanceToRouteMeters: 0,
        status: 'discarded',
        isScreenshot: false,
        title: 'Discarded Shot',
        thumbnailBlob: dummyBlob,
        stackId: 'stack-2',
        isStackCover: true,
        byteSize: 50000,
      },
    ];

    const stacks = groupPhotoPinsIntoStacks(
      pins.filter((p) => p.status === 'confirmed')
    );
    expect(stacks).toHaveLength(1);
    expect(stacks[0].cover.id).toBe('b');
    expect(stacks[0].photos).toHaveLength(2);

    // Fallback chooses highest confidence confirmed pin ('b'), ignoring discarded 'c'
    expect(resolveDayCoverPin('2025-10-20', pins, {})?.id).toBe('b');

    // Explicit Day Cover selection overrides default
    expect(
      resolveDayCoverPin('2025-10-20', pins, { '2025-10-20': 'a' })?.id
    ).toBe('a');

    // Explicit pointing at discarded pin falls back safely to 'b'
    expect(
      resolveDayCoverPin('2025-10-20', pins, { '2025-10-20': 'c' })?.id
    ).toBe('b');
  });
});
