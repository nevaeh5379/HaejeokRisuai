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

export interface BackupContainerParserOptions {
  maxNameBytes?: number;
  maxEntryBytes?: number;
}

export type BackupContainerEvent =
  | { readonly type: "entryStart"; readonly entry: BackupContainerEntryInfo }
  | {
      readonly type: "entryChunk";
      readonly entry: BackupContainerEntryInfo;
      readonly chunk: Uint8Array;
      readonly offset: number;
    }
  | { readonly type: "entryEnd"; readonly entry: BackupContainerEntryInfo };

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

  constructor(options: BackupContainerParserOptions = {}) {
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

  private *beginDataField(length: number): Generator<BackupContainerEvent> {
    if (length > this.maxEntryBytes) {
      throw new Error("Backup entry exceeds configured size limit");
    }

    this.entrySize = length;
    this.entryOffset = 0;
    this.currentEntry = { name: this.entryName, size: length };
    const entry = this.currentEntry;
    yield { type: "entryStart", entry };
    this.phase = "data";

    if (length === 0) {
      yield { type: "entryEnd", entry };
      this.resetEntry();
    }
  }

  private *consumeLengthField(
    chunk: Uint8Array,
    chunkOffset: number,
  ): Generator<BackupContainerEvent, number> {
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
      yield* this.beginDataField(length);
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

  private *consumeEntryData(
    chunk: Uint8Array,
    chunkOffset: number,
  ): Generator<BackupContainerEvent, number> {
    const entry = this.currentEntry;
    if (!entry) throw new Error("Backup parser lost current entry state");
    const copyLength = Math.min(
      this.entrySize - this.entryOffset,
      chunk.length - chunkOffset,
    );
    const entryChunk = chunk.subarray(chunkOffset, chunkOffset + copyLength);
    yield {
      type: "entryChunk",
      entry,
      chunk: entryChunk,
      offset: this.entryOffset,
    };
    this.entryOffset += copyLength;

    if (this.entryOffset === this.entrySize) {
      yield { type: "entryEnd", entry };
      this.resetEntry();
    }
    return copyLength;
  }

  private *consumeChunk(
    chunk: Uint8Array,
    chunkOffset: number,
  ): Generator<BackupContainerEvent, number> {
    if (this.phase === "nameLength" || this.phase === "dataLength") {
      return yield* this.consumeLengthField(chunk, chunkOffset);
    }

    if (this.phase === "name") {
      return this.consumeName(chunk, chunkOffset);
    }

    return yield* this.consumeEntryData(chunk, chunkOffset);
  }

  /**
   * Feeds a chunk into the container parser and yields zero-copy entry events.
   * 컨테이너 파서에 청크를 공급하고 무복사 엔트리 이벤트를 방출합니다.
   */
  *push(chunk: Uint8Array): Generator<BackupContainerEvent> {
    let chunkOffset = 0;
    while (chunkOffset < chunk.length) {
      chunkOffset += yield* this.consumeChunk(chunk, chunkOffset);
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

export type BackupArchiveItem =
  | {
      readonly type: "entry";
      readonly entry: BackupContainerEntryInfo;
      readonly classification: BackupEntryClassification;
      readonly data: Uint8Array;
      readonly bytesRead: number;
    }
  | {
      readonly type: "extension";
      readonly entry: BackupContainerEntryInfo;
      readonly classification: BackupEntryClassification;
      readonly bytesRead: number;
    }
  | {
      readonly type: "progress";
      readonly entryName: string;
      readonly bytesRead: number;
    };

export interface BackupArchiveReadSummary {
  readonly bytesRead: number;
  readonly entriesHandled: number;
  readonly ignoredExtensionEntries: number;
}

/**
 * Pull-based reader that materializes at most one supported backup entry at a time.
 * Entry names are classified centrally; invalid paths abort reading and unsupported
 * extension entries are skipped without allocating their payload buffer.
 * 한 번에 최대 하나의 지원되는 백업 엔트리만 메모리에 올리는 풀(pull) 기반 리더입니다.
 * 엔트리 이름은 중앙에서 분류하며, 잘못된 경로는 읽기를 중단하고 지원되지 않는 확장
 * 엔트리는 페이로드 버퍼를 할당하지 않고 건너뜁니다.
 */
export class BackupArchiveReader {
  private readonly parser: BackupContainerParser;
  private activeClassification: BackupEntryClassification | null = null;
  private activeData: Uint8Array | null = null;
  private currentEntryName = "";
  private bytesRead = 0;
  private entriesHandled = 0;
  private ignoredExtensionEntries = 0;

  constructor(options: BackupContainerParserOptions = {}) {
    this.parser = new BackupContainerParser(options);
  }

  /**
   * Returns a snapshot of the reader's byte and entry counters.
   * 리더의 바이트 및 엔트리 카운터 스냅샷을 반환합니다.
   */
  summary(): BackupArchiveReadSummary {
    return {
      bytesRead: this.bytesRead,
      entriesHandled: this.entriesHandled,
      ignoredExtensionEntries: this.ignoredExtensionEntries,
    };
  }

  private startEntry(entry: BackupContainerEntryInfo): void {
    const classification: BackupEntryClassification = classifyBackupEntry(
      entry.name,
    );
    if (classification.kind === "invalid") {
      throw new Error(`Invalid backup entry path: ${entry.name}`);
    }

    this.activeClassification = classification;
    this.activeData =
      classification.kind === "extension" ? null : new Uint8Array(entry.size);
    this.currentEntryName = entry.name;
  }

  private finishEntry(entry: BackupContainerEntryInfo): BackupArchiveItem {
    const classification = this.activeClassification;
    const data = this.activeData;
    this.activeClassification = null;
    this.activeData = null;
    this.currentEntryName = "";

    if (!classification) {
      throw new Error(`Backup entry ${entry.name} was not initialized`);
    }
    if (classification.kind === "extension") {
      this.ignoredExtensionEntries += 1;
      return {
        type: "extension",
        entry,
        classification,
        bytesRead: this.bytesRead,
      };
    }
    if (!data) {
      throw new Error(`Backup entry ${entry.name} has no payload`);
    }

    this.entriesHandled += 1;
    return {
      type: "entry",
      entry,
      classification,
      data,
      bytesRead: this.bytesRead,
    };
  }

  private handleParserEvent(
    event: BackupContainerEvent,
  ): BackupArchiveItem | null {
    switch (event.type) {
      case "entryStart":
        this.startEntry(event.entry);
        return null;
      case "entryChunk":
        this.activeData?.set(event.chunk, event.offset);
        return null;
      case "entryEnd":
        return this.finishEntry(event.entry);
    }
  }

  private *processChunk(chunk: Uint8Array): Generator<BackupArchiveItem> {
    this.bytesRead += chunk.byteLength;
    yield {
      type: "progress",
      entryName: this.currentEntryName,
      bytesRead: this.bytesRead,
    };
    for (const event of this.parser.push(chunk)) {
      const item = this.handleParserEvent(event);
      if (item !== null) yield item;
    }
  }

  /**
   * Streams classified entries, skipped extension notices, and byte progress items.
   * 분류된 엔트리, 건너뛴 확장 항목 알림, 바이트 진행률 항목을 스트리밍합니다.
   */
  async *read(
    chunks: AsyncIterable<Uint8Array>,
  ): AsyncGenerator<BackupArchiveItem> {
    const chunkIterator: AsyncIterator<Uint8Array> =
      chunks[Symbol.asyncIterator]();
    let chunksExhausted = false;
    try {
      for (;;) {
        const nextChunk: IteratorResult<Uint8Array> =
          await chunkIterator.next();
        if (nextChunk.done) {
          chunksExhausted = true;
          break;
        }
        yield* this.processChunk(nextChunk.value);
      }
    } finally {
      if (!chunksExhausted) await chunkIterator.return?.();
    }
    this.parser.finish();
  }
}
