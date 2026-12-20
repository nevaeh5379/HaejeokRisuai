import {
  classifyBackupEntry,
  normalizeBackupEntryName,
  type BackupEntryClassification,
} from "./entryPolicy.ts";

export const BACKUP_CONTAINER_MAX_NAME_BYTES = 1024 * 1024;
export const BACKUP_CONTAINER_MAX_ENTRY_BYTES = 0xffffffff;

export class BackupContainerEntryHeaderError extends Error {
  readonly code: "invalid_name" | "invalid_size";
  constructor(message: string, code: "invalid_name" | "invalid_size") {
    super(message);
    this.code = code;
    this.name = "BackupContainerEntryHeaderError";
  }
}

function requireValidEntryName(name: string): Uint8Array {
  const normalizedName = normalizeBackupEntryName(name);
  if (!normalizedName) {
    throw new BackupContainerEntryHeaderError(
      `Invalid backup entry path: ${name}`,
      "invalid_name",
    );
  }

  const encodedName = new TextEncoder().encode(normalizedName);
  if (
    encodedName.byteLength === 0 ||
    encodedName.byteLength > BACKUP_CONTAINER_MAX_NAME_BYTES
  ) {
    throw new BackupContainerEntryHeaderError(
      `Invalid backup entry path: ${name}`,
      "invalid_name",
    );
  }
  return encodedName;
}

function requireValidEntrySize(name: string, size: number | bigint): bigint {
  if (
    (typeof size === "number" && !Number.isSafeInteger(size)) ||
    (typeof size === "bigint" && size < 0n)
  ) {
    throw new BackupContainerEntryHeaderError(
      `Backup entry is too large: ${name}`,
      "invalid_size",
    );
  }

  const normalizedSize = typeof size === "bigint" ? size : BigInt(size);
  if (
    normalizedSize < 0n ||
    normalizedSize > BigInt(BACKUP_CONTAINER_MAX_ENTRY_BYTES)
  ) {
    throw new BackupContainerEntryHeaderError(
      `Backup entry is too large: ${name}`,
      "invalid_size",
    );
  }
  return normalizedSize;
}

export function createBackupContainerEntryHeader(
  name: string,
  size: number | bigint,
): Uint8Array {
  const encodedName = requireValidEntryName(name);
  const normalizedSize = requireValidEntrySize(name, size);

  const header = new Uint8Array(8 + encodedName.byteLength);
  const view = new DataView(
    header.buffer,
    header.byteOffset,
    header.byteLength,
  );
  view.setUint32(0, encodedName.byteLength, true);
  header.set(encodedName, 4);
  view.setUint32(4 + encodedName.byteLength, Number(normalizedSize), true);
  return header;
}

export interface BackupContainerEntryInfo {
  name: string;
  size: number;
}

export interface BackupContainerParserHandlers {
  onEntryStart?(entry: BackupContainerEntryInfo): Promise<void> | void;
  onEntryChunk?(
    entry: BackupContainerEntryInfo,
    chunk: Uint8Array,
    offset: number,
  ): Promise<void> | void;
  onEntryEnd?(entry: BackupContainerEntryInfo): Promise<void> | void;
}

export interface BackupContainerParserOptions {
  maxNameBytes?: number;
  maxEntryBytes?: number;
}

type ParserPhase = "nameLength" | "name" | "dataLength" | "data";

export class BackupContainerParser {
  private readonly decoder = new TextDecoder();
  private readonly maxNameBytes: number;
  private readonly maxEntryBytes: number;
  private phase: ParserPhase = "nameLength";
  private readonly lengthBuffer = new Uint8Array(4);
  private lengthOffset = 0;
  private nameBuffer = new Uint8Array();
  private nameOffset = 0;
  private entryName = "";
  private entrySize = 0;
  private entryOffset = 0;
  private currentEntry: BackupContainerEntryInfo | null = null;

  private readonly handlers: BackupContainerParserHandlers;
  constructor(
    handlers: BackupContainerParserHandlers,
    options: BackupContainerParserOptions = {},
  ) {
    this.handlers = handlers;
    this.maxNameBytes = options.maxNameBytes ?? BACKUP_CONTAINER_MAX_NAME_BYTES;
    this.maxEntryBytes =
      options.maxEntryBytes ?? BACKUP_CONTAINER_MAX_ENTRY_BYTES;
  }

  private beginNameField(length: number): void {
    if (length === 0 || length > this.maxNameBytes) {
      throw new Error("Invalid backup entry name length");
    }

    this.nameBuffer = new Uint8Array(length);
    this.nameOffset = 0;
    this.phase = "name";
  }

  private async beginDataField(length: number): Promise<void> {
    if (length > this.maxEntryBytes) {
      throw new Error("Backup entry exceeds configured size limit");
    }

    this.entrySize = length;
    this.entryOffset = 0;
    this.currentEntry = { name: this.entryName, size: length };
    await this.handlers.onEntryStart?.(this.currentEntry);
    this.phase = "data";

    if (length === 0) {
      await this.handlers.onEntryEnd?.(this.currentEntry);
      this.resetEntry();
    }
  }

  private async consumeLengthField(
    chunk: Uint8Array,
    chunkOffset: number,
  ): Promise<number> {
    const copyLength = Math.min(
      4 - this.lengthOffset,
      chunk.length - chunkOffset,
    );
    this.lengthBuffer.set(
      chunk.subarray(chunkOffset, chunkOffset + copyLength),
      this.lengthOffset,
    );
    this.lengthOffset += copyLength;
    if (this.lengthOffset < 4) return copyLength;

    const length = new DataView(
      this.lengthBuffer.buffer,
      this.lengthBuffer.byteOffset,
      4,
    ).getUint32(0, true);
    this.lengthOffset = 0;

    if (this.phase === "nameLength") {
      this.beginNameField(length);
    } else {
      await this.beginDataField(length);
    }
    return copyLength;
  }

  private consumeName(chunk: Uint8Array, chunkOffset: number): number {
    const copyLength = Math.min(
      this.nameBuffer.length - this.nameOffset,
      chunk.length - chunkOffset,
    );
    this.nameBuffer.set(
      chunk.subarray(chunkOffset, chunkOffset + copyLength),
      this.nameOffset,
    );
    this.nameOffset += copyLength;
    if (this.nameOffset === this.nameBuffer.length) {
      this.entryName = this.decoder.decode(this.nameBuffer);
      this.phase = "dataLength";
    }
    return copyLength;
  }

  private async consumeEntryData(
    chunk: Uint8Array,
    chunkOffset: number,
  ): Promise<number> {
    const entry = this.currentEntry;
    if (!entry) throw new Error("Backup parser lost current entry state");
    const copyLength = Math.min(
      this.entrySize - this.entryOffset,
      chunk.length - chunkOffset,
    );
    const entryChunk = chunk.subarray(chunkOffset, chunkOffset + copyLength);
    await this.handlers.onEntryChunk?.(entry, entryChunk, this.entryOffset);
    this.entryOffset += copyLength;

    if (this.entryOffset === this.entrySize) {
      await this.handlers.onEntryEnd?.(entry);
      this.resetEntry();
    }
    return copyLength;
  }

  private async consumeChunk(
    chunk: Uint8Array,
    chunkOffset: number,
  ): Promise<number> {
    if (this.phase === "nameLength" || this.phase === "dataLength") {
      return this.consumeLengthField(chunk, chunkOffset);
    }

    if (this.phase === "name") {
      return this.consumeName(chunk, chunkOffset);
    }

    return this.consumeEntryData(chunk, chunkOffset);
  }

  async write(chunk: Uint8Array): Promise<void> {
    let chunkOffset = 0;
    while (chunkOffset < chunk.length) {
      chunkOffset += await this.consumeChunk(chunk, chunkOffset);
    }
  }

  finish(): void {
    if (this.phase !== "nameLength" || this.lengthOffset !== 0) {
      throw new Error("Backup file ended with an incomplete entry");
    }
  }

  private resetEntry(): void {
    this.phase = "nameLength";
    this.entryName = "";
    this.entrySize = 0;
    this.entryOffset = 0;
    this.currentEntry = null;
  }
}

export async function parseBackupContainer(
  chunks: AsyncIterable<Uint8Array>,
  handlers: BackupContainerParserHandlers,
  options?: BackupContainerParserOptions,
): Promise<void> {
  const parser = new BackupContainerParser(handlers, options);
  for await (const chunk of chunks) await parser.write(chunk);

  parser.finish();
}

export interface BufferedBackupContainerHandlers {
  onEntry(
    entry: BackupContainerEntryInfo,
    data: Uint8Array,
    classification: BackupEntryClassification,
  ): Promise<void> | void;
  onEntryStart?(
    entry: BackupContainerEntryInfo,
    classification: BackupEntryClassification,
  ): Promise<void> | void;
  onEntryEnd?(
    entry: BackupContainerEntryInfo,
    classification: BackupEntryClassification,
  ): Promise<void> | void;
  onExtensionEntry?(
    entry: BackupContainerEntryInfo,
    classification: BackupEntryClassification,
  ): Promise<void> | void;
  onChunk?(chunk: Uint8Array, totalBytesRead: number): Promise<void> | void;
}

export interface BufferedBackupContainerResult {
  bytesRead: number;
  entriesHandled: number;
  ignoredExtensionEntries: number;
}

interface BufferedEntryTracker {
  parserHandlers: BackupContainerParserHandlers;
  snapshot(): BufferedBackupContainerResult;
  addBytes(count: number): void;
  getBytesRead(): number;
}

class BufferedEntryState {
  classification: BackupEntryClassification | null = null;
  data: Uint8Array | null = null;
}

interface BufferedEntryCounters {
  bytesRead: number;
  entriesHandled: number;
  ignoredExtensionEntries: number;
}

async function onBufferedEntryStart(
  entry: BackupContainerEntryInfo,
  handlers: BufferedBackupContainerHandlers,
  state: BufferedEntryState,
): Promise<void> {
  const classification: BackupEntryClassification = classifyBackupEntry(
    entry.name,
  );
  if (classification.kind === "invalid") {
    throw new Error(`Invalid backup entry path: ${entry.name}`);
  }

  state.classification = classification;
  state.data =
    classification.kind === "extension" ? null : new Uint8Array(entry.size);
  await handlers.onEntryStart?.(entry, classification);
}

async function onBufferedEntryEnd(
  entry: BackupContainerEntryInfo,
  handlers: BufferedBackupContainerHandlers,
  state: BufferedEntryState,
  counters: BufferedEntryCounters,
): Promise<void> {
  const classification: BackupEntryClassification | null =
    state.classification;
  const data: Uint8Array | null = state.data;
  state.classification = null;
  state.data = null;
  if (!classification) {
    throw new Error(`Backup entry ${entry.name} was not initialized`);
  }

  try {
    if (classification.kind === "extension") {
      counters.ignoredExtensionEntries += 1;
      await handlers.onExtensionEntry?.(entry, classification);
      return;
    }
    if (!data) {
      throw new Error(`Backup entry ${entry.name} has no payload`);
    }

    await handlers.onEntry(entry, data, classification);
    counters.entriesHandled += 1;
  } finally {
    await handlers.onEntryEnd?.(entry, classification);
  }
}

function createBufferedEntryTracker(
  handlers: BufferedBackupContainerHandlers,
): BufferedEntryTracker {
  const state = new BufferedEntryState();
  const counters: BufferedEntryCounters = {
    bytesRead: 0,
    entriesHandled: 0,
    ignoredExtensionEntries: 0,
  };

  return {
    parserHandlers: {
      onEntryStart: (entry: BackupContainerEntryInfo): Promise<void> =>
        onBufferedEntryStart(entry, handlers, state),
      onEntryChunk: (
        _entry: BackupContainerEntryInfo,
        chunk: Uint8Array,
        offset: number,
      ): void => {
        state.data?.set(chunk, offset);
      },
      onEntryEnd: (entry: BackupContainerEntryInfo): Promise<void> =>
        onBufferedEntryEnd(entry, handlers, state, counters),
    },
    snapshot: (): BufferedBackupContainerResult => ({
      bytesRead: counters.bytesRead,
      entriesHandled: counters.entriesHandled,
      ignoredExtensionEntries: counters.ignoredExtensionEntries,
    }),
    addBytes: (count: number): void => {
      counters.bytesRead += count;
    },
    getBytesRead: (): number => counters.bytesRead,
  };
}

/**
 * Parses a backup container and materializes at most one supported entry at a
 * time. Entry names are classified centrally; invalid paths abort parsing and
 * unsupported extension entries are consumed without allocating their
 * payload. Hosts keep platform I/O and progress reporting in callbacks.
 */
export async function parseBufferedBackupContainer(
  chunks: AsyncIterable<Uint8Array>,
  handlers: BufferedBackupContainerHandlers,
  options: BackupContainerParserOptions = {},
): Promise<BufferedBackupContainerResult> {
  const tracker = createBufferedEntryTracker(handlers);
  const parser: BackupContainerParser = new BackupContainerParser(
    tracker.parserHandlers,
    options,
  );

  const chunkIterator: AsyncIterator<Uint8Array> =
    chunks[Symbol.asyncIterator]();
  let chunksExhausted: boolean = false;
  try {
    for (;;) {
      const nextChunk: IteratorResult<Uint8Array> = await chunkIterator.next();
      if (nextChunk.done) {
        chunksExhausted = true;
        break;
      }
      tracker.addBytes(nextChunk.value.byteLength);
      await handlers.onChunk?.(nextChunk.value, tracker.getBytesRead());
      await parser.write(nextChunk.value);
    }
  } finally {
    if (!chunksExhausted) await chunkIterator.return?.();
  }
  parser.finish();
  return tracker.snapshot();
}
