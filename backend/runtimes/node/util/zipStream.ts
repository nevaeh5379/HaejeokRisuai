import type { ByteSink } from "../http/streamResponse.ts";

const UINT16_MAX = 0xffff;
const UINT32_MAX = 0xffffffffn;
const ZIP64_EXTRA_ID = 0x0001;
const UTF8_DATA_DESCRIPTOR_FLAGS = 0x0808;
const STORE_METHOD = 0;
const ZIP64_VERSION = 45;
const LOCAL_HEADER_SIGNATURE = 0x04034b50;
const DATA_DESCRIPTOR_SIGNATURE = 0x08074b50;
const CENTRAL_HEADER_SIGNATURE = 0x02014b50;
const ZIP64_END_SIGNATURE = 0x06064b50;
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
const END_RECORD_SIGNATURE = 0x06054b50;

type ZipBytes = Uint8Array | AsyncIterable<Uint8Array>;

interface ZipOpenResult {
  source?: ZipBytes;
  stream?: ZipBytes;
  size?: number;
}

interface ZipEntry {
  name: string;
  size?: number;
  source?: ZipBytes;
  mtime?: Date;
  open?: () => Promise<ZipOpenResult>;
}

interface ZipStreamOptions {
  initialOffset?: number;
}

interface ZipDosDateTime {
  time: number;
  date: number;
}

interface ZipCentralEntry {
  name: Buffer;
  size: bigint;
  crc: number;
  offset: bigint;
  time: number;
  date: number;
}

interface ZipStreamSummary {
  bytesWritten: bigint;
  entriesWritten: number;
}

interface ZipEntryBody {
  crc: number;
  size: bigint;
}

interface PreparedZipEntry {
  opened: ZipOpenResult | null;
  expectedSize: bigint;
}

const crcTable = new Uint32Array(256);
for (let index = 0; index < 256; index++) {
  let value = index;
  for (let bit = 0; bit < 8; bit++) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }

  crcTable[index] = value >>> 0;
}

function updateCrc32(crc: number, chunk: Uint8Array): number {
  let value = crc;
  for (let index = 0; index < chunk.length; index++) {
    value = crcTable[(value ^ chunk[index]) & 0xff] ^ (value >>> 8);
  }

  return value >>> 0;
}

function getDosDateTime(date: Date = new Date()): ZipDosDateTime {
  const year = Math.max(1980, Math.min(2107, date.getFullYear()));
  const time =
    (date.getHours() << 11) |
    (date.getMinutes() << 5) |
    Math.floor(date.getSeconds() / 2);
  const day = Math.max(1, date.getDate());
  const dosDate = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | day;
  return { time, date: dosDate };
}

function createZip64Extra(values: bigint[]): Buffer {
  if (values.length === 0) return Buffer.alloc(0);
  const extra = Buffer.alloc(4 + values.length * 8);
  extra.writeUInt16LE(ZIP64_EXTRA_ID, 0);
  extra.writeUInt16LE(values.length * 8, 2);
  for (let index = 0; index < values.length; index++) {
    extra.writeBigUInt64LE(values[index], 4 + index * 8);
  }

  return extra;
}

function zipSizeField(size: bigint): number {
  return size > UINT32_MAX ? Number(UINT32_MAX) : Number(size);
}

function createByteWriter(sink: ByteSink, initialOffset: bigint) {
  let offset = initialOffset;
  return {
    async write(chunk: Uint8Array): Promise<void> {
      await sink(chunk);
      offset += BigInt(chunk.length);
    },
    getOffset(): bigint {
      return offset;
    },
  };
}

type ByteWriter = ReturnType<typeof createByteWriter>;

function singleChunkIterable(chunk: Uint8Array): AsyncIterable<Uint8Array> {
  let emitted = false;
  return {
    [Symbol.asyncIterator]: () => ({
      next(): Promise<IteratorResult<Uint8Array, undefined>> {
        if (emitted) return Promise.resolve({ done: true, value: undefined });
        emitted = true;
        return Promise.resolve({ done: false, value: chunk });
      },
    }),
  };
}

function toByteStream(source: ZipBytes): AsyncIterable<Uint8Array> {
  if (source instanceof Uint8Array) {
    return singleChunkIterable(
      Buffer.from(source.buffer, source.byteOffset, source.byteLength),
    );
  }
  return source;
}

async function prepareEntry(entry: ZipEntry): Promise<PreparedZipEntry> {
  const opened =
    entry.size === undefined && typeof entry.open === "function"
      ? await entry.open()
      : null;
  const declaredSize = entry.size ?? opened?.size;
  if (declaredSize === undefined) {
    throw new TypeError(`ZIP entry size is required: ${entry.name}`);
  }
  const expectedSize = BigInt(declaredSize);
  if (expectedSize < 0n) {
    throw new Error(`Invalid ZIP entry size: ${entry.name}`);
  }
  return { opened, expectedSize };
}

function resolveEntrySource(
  entry: ZipEntry,
  opened: ZipOpenResult | null,
): ZipBytes {
  const source = opened?.source ?? opened?.stream ?? entry.source;
  if (source === undefined) {
    throw new Error("ZIP entry source is not streamable");
  }
  return source;
}

function buildLocalHeader(
  size: bigint,
  name: Buffer,
  extra: Buffer,
  dos: ZipDosDateTime,
): Buffer {
  const usesZip64 = size > UINT32_MAX;
  const header = Buffer.alloc(30);
  header.writeUInt32LE(LOCAL_HEADER_SIGNATURE, 0);
  header.writeUInt16LE(usesZip64 ? ZIP64_VERSION : 20, 4);
  header.writeUInt16LE(UTF8_DATA_DESCRIPTOR_FLAGS, 6);
  header.writeUInt16LE(STORE_METHOD, 8);
  header.writeUInt16LE(dos.time, 10);
  header.writeUInt16LE(dos.date, 12);
  header.writeUInt32LE(0, 14);
  header.writeUInt32LE(zipSizeField(size), 18);
  header.writeUInt32LE(zipSizeField(size), 22);
  header.writeUInt16LE(name.length, 26);
  header.writeUInt16LE(extra.length, 28);
  return header;
}

function buildDataDescriptor(crc: number, size: bigint): Buffer {
  const usesZip64 = size > UINT32_MAX;
  const descriptor = Buffer.alloc(usesZip64 ? 24 : 16);
  descriptor.writeUInt32LE(DATA_DESCRIPTOR_SIGNATURE, 0);
  descriptor.writeUInt32LE(crc, 4);
  if (usesZip64) {
    descriptor.writeBigUInt64LE(size, 8);
    descriptor.writeBigUInt64LE(size, 16);
  } else {
    descriptor.writeUInt32LE(Number(size), 8);
    descriptor.writeUInt32LE(Number(size), 12);
  }
  return descriptor;
}

async function streamEntryBody(
  writer: ByteWriter,
  entry: ZipEntry,
  expectedSize: bigint,
  opened: ZipOpenResult | null,
): Promise<ZipEntryBody> {
  const source = resolveEntrySource(entry, opened);
  let crc = 0xffffffff;
  let actualSize = 0n;
  for await (const value of toByteStream(source)) {
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
    if (chunk.length === 0) continue;
    crc = updateCrc32(crc, chunk);
    actualSize += BigInt(chunk.length);
    if (actualSize > expectedSize) {
      throw new Error(`ZIP entry exceeded declared size: ${entry.name}`);
    }

    await writer.write(chunk);
  }
  if (actualSize !== expectedSize) {
    throw new Error(
      `ZIP entry size mismatch for ${entry.name}: expected ${expectedSize}, received ${actualSize}`,
    );
  }

  return { crc: (crc ^ 0xffffffff) >>> 0, size: actualSize };
}

async function writeEntry(
  writer: ByteWriter,
  entry: ZipEntry,
  centralEntries: ZipCentralEntry[],
): Promise<void> {
  const name = Buffer.from(entry.name, "utf8");
  if (name.length === 0 || name.length > UINT16_MAX) {
    throw new Error(`Invalid ZIP entry name length: ${entry.name}`);
  }

  const { opened, expectedSize } = await prepareEntry(entry);
  const entryOffset = writer.getOffset();
  const localExtra =
    expectedSize > UINT32_MAX
      ? createZip64Extra([expectedSize, expectedSize])
      : Buffer.alloc(0);
  const dos = getDosDateTime(entry.mtime);
  await writer.write(buildLocalHeader(expectedSize, name, localExtra, dos));
  await writer.write(name);
  if (localExtra.length > 0) await writer.write(localExtra);

  const body = await streamEntryBody(writer, entry, expectedSize, opened);
  await writer.write(buildDataDescriptor(body.crc, body.size));
  centralEntries.push({
    name,
    size: body.size,
    crc: body.crc,
    offset: entryOffset,
    time: dos.time,
    date: dos.date,
  });
}

function buildCentralHeaderParts(entry: ZipCentralEntry): {
  header: Buffer;
  extra: Buffer;
} {
  const sizeIsZip64 = entry.size > UINT32_MAX;
  const offsetIsZip64 = entry.offset > UINT32_MAX;
  const zip64Values: bigint[] = [];
  if (sizeIsZip64) zip64Values.push(entry.size, entry.size);
  if (offsetIsZip64) zip64Values.push(entry.offset);
  const extra = createZip64Extra(zip64Values);
  const header = Buffer.alloc(46);
  header.writeUInt32LE(CENTRAL_HEADER_SIGNATURE, 0);
  header.writeUInt16LE(ZIP64_VERSION, 4);
  header.writeUInt16LE(sizeIsZip64 || offsetIsZip64 ? ZIP64_VERSION : 20, 6);
  header.writeUInt16LE(UTF8_DATA_DESCRIPTOR_FLAGS, 8);
  header.writeUInt16LE(STORE_METHOD, 10);
  header.writeUInt16LE(entry.time, 12);
  header.writeUInt16LE(entry.date, 14);
  header.writeUInt32LE(entry.crc, 16);
  header.writeUInt32LE(zipSizeField(entry.size), 20);
  header.writeUInt32LE(zipSizeField(entry.size), 24);
  header.writeUInt16LE(entry.name.length, 28);
  header.writeUInt16LE(extra.length, 30);
  header.writeUInt16LE(0, 32);
  header.writeUInt16LE(0, 34);
  header.writeUInt16LE(0, 36);
  header.writeUInt32LE(0, 38);
  header.writeUInt32LE(zipSizeField(entry.offset), 42);
  return { header, extra };
}

async function writeCentralEntry(
  writer: ByteWriter,
  entry: ZipCentralEntry,
): Promise<void> {
  const { header, extra } = buildCentralHeaderParts(entry);
  await writer.write(header);
  await writer.write(entry.name);
  if (extra.length > 0) await writer.write(extra);
}

function archiveNeedsZip64(
  centralEntries: ZipCentralEntry[],
  centralOffset: bigint,
  centralSize: bigint,
): boolean {
  return (
    BigInt(centralEntries.length) > BigInt(UINT16_MAX) ||
    centralOffset > UINT32_MAX ||
    centralSize > UINT32_MAX ||
    centralEntries.some(
      (entry) => entry.size > UINT32_MAX || entry.offset > UINT32_MAX,
    )
  );
}

async function writeZip64EndRecords(
  writer: ByteWriter,
  entryCount: bigint,
  centralOffset: bigint,
  centralSize: bigint,
): Promise<void> {
  const zip64EndOffset = writer.getOffset();
  const zip64End = Buffer.alloc(56);
  zip64End.writeUInt32LE(ZIP64_END_SIGNATURE, 0);
  zip64End.writeBigUInt64LE(44n, 4);
  zip64End.writeUInt16LE(ZIP64_VERSION, 12);
  zip64End.writeUInt16LE(ZIP64_VERSION, 14);
  zip64End.writeUInt32LE(0, 16);
  zip64End.writeUInt32LE(0, 20);
  zip64End.writeBigUInt64LE(entryCount, 24);
  zip64End.writeBigUInt64LE(entryCount, 32);
  zip64End.writeBigUInt64LE(centralSize, 40);
  zip64End.writeBigUInt64LE(centralOffset, 48);
  await writer.write(zip64End);

  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(ZIP64_LOCATOR_SIGNATURE, 0);
  locator.writeUInt32LE(0, 4);
  locator.writeBigUInt64LE(zip64EndOffset, 8);
  locator.writeUInt32LE(1, 16);
  await writer.write(locator);
}

function buildEndRecord(
  needsZip64: boolean,
  entryCount: bigint,
  centralSize: bigint,
  centralOffset: bigint,
): Buffer {
  const end = Buffer.alloc(22);
  end.writeUInt32LE(END_RECORD_SIGNATURE, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(needsZip64 ? UINT16_MAX : Number(entryCount), 8);
  end.writeUInt16LE(needsZip64 ? UINT16_MAX : Number(entryCount), 10);
  end.writeUInt32LE(needsZip64 ? Number(UINT32_MAX) : Number(centralSize), 12);
  end.writeUInt32LE(needsZip64 ? Number(UINT32_MAX) : Number(centralOffset), 16);
  end.writeUInt16LE(0, 20);
  return end;
}

async function writeEndRecords(
  writer: ByteWriter,
  centralEntries: ZipCentralEntry[],
  centralOffset: bigint,
  centralSize: bigint,
): Promise<void> {
  const entryCount = BigInt(centralEntries.length);
  const needsZip64 = archiveNeedsZip64(
    centralEntries,
    centralOffset,
    centralSize,
  );
  if (needsZip64) {
    await writeZip64EndRecords(writer, entryCount, centralOffset, centralSize);
  }
  await writer.write(
    buildEndRecord(needsZip64, entryCount, centralSize, centralOffset),
  );
}

/**
 * Streams an uncompressed ZIP/ZIP64 archive to a byte sink.
 * Only central-directory metadata is retained; entry bodies are never buffered.
 */
async function streamZip(
  sink: ByteSink,
  entries: readonly ZipEntry[],
  options: ZipStreamOptions = {},
): Promise<ZipStreamSummary> {
  const writer = createByteWriter(sink, BigInt(options.initialOffset ?? 0));
  const centralEntries: ZipCentralEntry[] = [];
  for (const entry of entries) {
    await writeEntry(writer, entry, centralEntries);
  }

  const centralOffset = writer.getOffset();
  for (const entry of centralEntries) {
    await writeCentralEntry(writer, entry);
  }

  const centralSize = writer.getOffset() - centralOffset;
  await writeEndRecords(writer, centralEntries, centralOffset, centralSize);
  return {
    bytesWritten: writer.getOffset(),
    entriesWritten: centralEntries.length,
  };
}

export { streamZip, updateCrc32 };