export interface StreamingZipEntry {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  isDirectory: boolean;
}

const EOCD_SIG = 0x06054b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const ZIP64_EOCD_SIG = 0x06064b50;
const CENTRAL_DIR_SIG = 0x02014b50;
const LOCAL_HEADER_SIG = 0x04034b50;

const utf8Decoder = new TextDecoder('utf-8');

function readUint64AsNumber(view: DataView, offset: number): number {
  const lo = view.getUint32(offset, true);
  const hi = view.getUint32(offset + 4, true);
  return hi * 4294967296 + lo;
}

/**
 * Zero-RAM Streaming ZIP / ZIP64 Central Directory reader:
 * Reads ONLY the tail EOCD record (`<= 65 KB`) and Central Directory bytes via
 * `file.slice()` so multi-gigabyte Google Takeout archives never blow up memory.
 */
export async function readZipCentralDirectory(
  file: Blob
): Promise<StreamingZipEntry[]> {
  if (file.size < 22) {
    throw new Error('ZIP file is too small or corrupted.');
  }

  const tailSize = Math.min(file.size, 65_557);
  const tailStart = file.size - tailSize;
  const tailBuf = await file.slice(tailStart, file.size).arrayBuffer();
  const tailView = new DataView(tailBuf);

  // Scan backward from tail for End-of-Central-Directory signature (0x06054b50)
  let eocdOffsetInTail = -1;
  for (let i = tailBuf.byteLength - 22; i >= 0; i--) {
    if (tailView.getUint32(i, true) === EOCD_SIG) {
      const commentLen = tailView.getUint16(i + 20, true);
      if (i + 22 + commentLen <= tailBuf.byteLength) {
        eocdOffsetInTail = i;
        break;
      }
    }
  }

  if (eocdOffsetInTail < 0) {
    throw new Error(
      'Unable to locate ZIP End-of-Central-Directory record. Ensure this is a valid .zip archive.'
    );
  }

  let totalEntries = tailView.getUint16(eocdOffsetInTail + 10, true);
  let cdSize = tailView.getUint32(eocdOffsetInTail + 12, true);
  let cdOffset = tailView.getUint32(eocdOffsetInTail + 16, true);

  // Handle ZIP64 archives (> 4 GB or > 65,535 entries, common in Google Takeout)
  if (
    totalEntries === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff
  ) {
    const locOffset = eocdOffsetInTail - 20;
    if (locOffset >= 0 && tailView.getUint32(locOffset, true) === ZIP64_LOCATOR_SIG) {
      const zip64EocdOffset = readUint64AsNumber(tailView, locOffset + 8);
      const z64Buf = await file
        .slice(zip64EocdOffset, zip64EocdOffset + 56)
        .arrayBuffer();
      const z64View = new DataView(z64Buf);
      if (z64Buf.byteLength >= 56 && z64View.getUint32(0, true) === ZIP64_EOCD_SIG) {
        totalEntries = readUint64AsNumber(z64View, 32);
        cdSize = readUint64AsNumber(z64View, 40);
        cdOffset = readUint64AsNumber(z64View, 48);
      }
    }
  }

  if (cdOffset < 0 || cdOffset + cdSize > file.size) {
    throw new Error('ZIP Central Directory bounds exceed archive size.');
  }

  const cdBuf = await file.slice(cdOffset, cdOffset + cdSize).arrayBuffer();
  const cdView = new DataView(cdBuf);
  const cdBytes = new Uint8Array(cdBuf);

  const entries: StreamingZipEntry[] = [];
  let cursor = 0;

  while (cursor + 46 <= cdBuf.byteLength) {
    if (cdView.getUint32(cursor, true) !== CENTRAL_DIR_SIG) {
      break;
    }

    const compressionMethod = cdView.getUint16(cursor + 10, true);
    let compressedSize = cdView.getUint32(cursor + 20, true);
    let uncompressedSize = cdView.getUint32(cursor + 24, true);
    const nameLen = cdView.getUint16(cursor + 28, true);
    const extraLen = cdView.getUint16(cursor + 30, true);
    const commentLen = cdView.getUint16(cursor + 32, true);
    let localHeaderOffset = cdView.getUint32(cursor + 42, true);

    const nameStart = cursor + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd > cdBuf.byteLength) break;

    const name = utf8Decoder.decode(cdBytes.subarray(nameStart, nameEnd));

    // Parse ZIP64 Extended Information Extra Field (0x0001) when needed
    if (
      uncompressedSize === 0xffffffff ||
      compressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      let ex = nameEnd;
      const exEnd = Math.min(cdBuf.byteLength, nameEnd + extraLen);
      while (ex + 4 <= exEnd) {
        const headerId = cdView.getUint16(ex, true);
        const dataSize = cdView.getUint16(ex + 2, true);
        ex += 4;
        if (headerId === 0x0001 && ex + dataSize <= exEnd) {
          let zPtr = ex;
          if (uncompressedSize === 0xffffffff && zPtr + 8 <= ex + dataSize) {
            uncompressedSize = readUint64AsNumber(cdView, zPtr);
            zPtr += 8;
          }
          if (compressedSize === 0xffffffff && zPtr + 8 <= ex + dataSize) {
            compressedSize = readUint64AsNumber(cdView, zPtr);
            zPtr += 8;
          }
          if (localHeaderOffset === 0xffffffff && zPtr + 8 <= ex + dataSize) {
            localHeaderOffset = readUint64AsNumber(cdView, zPtr);
          }
          break;
        }
        ex += dataSize;
      }
    }

    entries.push({
      name,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      isDirectory: name.endsWith('/'),
    });

    cursor = nameEnd + extraLen + commentLen;
  }

  return entries;
}

async function inflateRawBytes(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error(
      'Native DecompressionStream("deflate-raw") is not available in this browser.'
    );
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  // Create a clean ArrayBuffer slice copy so Transferable/BufferSource typing stays strict
  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  void writer.write(copy).then(() => writer.close());

  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let totalLen = 0;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      totalLen += value.byteLength;
    }
  }

  const out = new Uint8Array(totalLen);
  let offset = 0;
  for (const ch of chunks) {
    out.set(ch, offset);
    offset += ch.byteLength;
  }
  return out;
}

/**
 * Extracts and decompresses ONLY a single entry from a streaming ZIP `Blob`
 * using `file.slice()` + native `DecompressionStream('deflate-raw')` or stored
 * `method === 0`, keeping peak memory bounded to one file at a time.
 */
export async function extractZipEntryBytes(
  file: Blob,
  entry: StreamingZipEntry
): Promise<Uint8Array> {
  const headerBuf = await file
    .slice(entry.localHeaderOffset, entry.localHeaderOffset + 30)
    .arrayBuffer();
  const headerView = new DataView(headerBuf);
  if (headerBuf.byteLength < 30 || headerView.getUint32(0, true) !== LOCAL_HEADER_SIG) {
    throw new Error(`Invalid local ZIP header for ${entry.name}`);
  }

  const localNameLen = headerView.getUint16(26, true);
  const localExtraLen = headerView.getUint16(28, true);
  const dataStart = entry.localHeaderOffset + 30 + localNameLen + localExtraLen;
  const dataEnd = dataStart + entry.compressedSize;

  const rawBuf = await file.slice(dataStart, dataEnd).arrayBuffer();
  const rawBytes = new Uint8Array(rawBuf);

  if (entry.compressionMethod === 0) {
    return rawBytes;
  }
  if (entry.compressionMethod === 8) {
    return inflateRawBytes(rawBytes);
  }

  throw new Error(
    `Unsupported ZIP compression method (${entry.compressionMethod}) for ${entry.name}`
  );
}

export async function extractZipEntryText(
  file: Blob,
  entry: StreamingZipEntry
): Promise<string> {
  const bytes = await extractZipEntryBytes(file, entry);
  return utf8Decoder.decode(bytes);
}
