import {
  classifyBackupEntry,
  normalizeBackupEntryName,
  type BackupEntryClassification,
} from "./entryPolicy.ts";

export const BACKUP_CONTAINER_MAX_NAME_BYTES = 1024 * 1024;
export const BACKUP_CONTAINER_MAX_ENTRY_BYTES = 0xffffffff;

/**
 * Header validation error for backup container entries.
 * 백업 컨테이너 엔트리 헤더 검증 오류.
 */
export class BackupContainerEntryHeaderError extends Error {
  readonly code: "invalid_name" | "invalid_size";

  /**
   * Creates a container entry header validation error.
   * 컨테이너 엔트리 헤더 검증 오류 생성.
   *
   * @param message - Human-readable error message. 오류 메시지.
   * @param code - Machine-readable failure reason. 기계 판독용 실패 코드.
   */
  constructor(message: string, code: "invalid_name" | "invalid_size") {
    super(message);
    this.code = code;
    this.name = "BackupContainerEntryHeaderError";
  }
}

/**
 * Normalizes and UTF-8 encodes an entry name within the size limit.
 * 엔트리 이름을 정규화해 크기 제한 내 UTF-8 바이트로 인코딩.
 *
 * @param name - Raw backup entry name. 원본 백업 엔트리 이름.
 * @returns UTF-8 encoded normalized entry name. 정규화된 엔트리 이름 UTF-8 바이트.
 * @throws {@link BackupContainerEntryHeaderError} When the normalized name is empty or exceeds the byte limit. 정규화 이름이 비었거나 바이트 한도 초과 시.
 */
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

/**
 * Validates that an entry size fits in an unsigned 32-bit integer.
 * 엔트리 크기가 부호 없는 32비트 정수 범위인지 검증.
 *
 * @param name - Entry name used in error messages. 오류 메시지에 쓸 엔트리 이름.
 * @param size - Candidate entry byte length. 검사할 엔트리 바이트 길이.
 * @returns Validated non-negative size as `bigint`. 검증된 비음수 `bigint` 크기.
 * @throws {@link BackupContainerEntryHeaderError} When `size` is unsafe, negative, or exceeds `uint32`. `size`가 안전 범위 밖·음수·`uint32` 초과 시.
 */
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

/**
 * Builds the binary length-prefixed header for a container entry.
 * 컨테이너 엔트리의 길이 접두 바이너리 헤더 생성.
 *
 * @param name - Backup entry path name. 백업 엔트리 경로 이름.
 * @param size - Entry payload size in bytes. 엔트리 페이로드 크기(바이트).
 * @returns Little-endian length-prefixed binary header. 리틀엔디언 길이 접두 바이너리 헤더.
 * @throws {@link BackupContainerEntryHeaderError} When `name` or `size` fails validation. `name` 또는 `size` 검증 실패 시.
 *
 * @example
 * ```ts
 * // Encode header before writing payload / 페이로드 기록 전 헤더 인코딩
 * const header = createBackupContainerEntryHeader("database.bin", payload.byteLength);
 * ```
 */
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

/**
 * Entry metadata emitted before payload bytes are read.
 * 페이로드 읽기 전에 방출되는 엔트리 메타데이터.
 */
export interface EntryInfo {
  name: string;
  size: number;
}

/**
 * Size guard options for container parsing.
 * 컨테이너 파싱 크기 제한 옵션.
 */
export interface ParserOptions {
  maxNameBytes?: number;
  maxEntryBytes?: number;
}

/**
 * Incremental parser event emitted for container entries.
 * 컨테이너 엔트리에 대해 방출되는 점진 파서 이벤트.
 */
export type ContainerEvent =
  | { readonly type: "entryStart"; readonly entry: EntryInfo }
  | {
      readonly type: "entryChunk";
      readonly entry: EntryInfo;
      readonly chunk: Uint8Array;
      readonly offset: number;
    }
  | { readonly type: "entryEnd"; readonly entry: EntryInfo };

type ParserPhase = "nameLength" | "name" | "dataLength" | "data";

/**
 * Streaming pull-based parser for length-prefixed backup containers.
 * 길이 접두 백업 컨테이너용 풀 기반 스트리밍 파서.
 *
 * @example
 * ```ts
 * // Feed chunks incrementally and validate EOF / 청크 순차 공급 후 EOF 검증
 * const parser = new ContainerParser({ maxNameBytes: 16 * 1024 });
 * for await (const chunk of chunks) {
 *   for (const event of parser.push(chunk)) {
 *     if (event.type === "entryEnd") handleEnd(event.entry);
 *   }
 * }
 * parser.finish();
 * ```
 */
export class ContainerParser {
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
  private currentEntry: EntryInfo | null = null;

  /**
   * Creates a pull-based container parser with optional size limits.
   * 선택적 크기 제한을 적용한 풀 기반 컨테이너 파서 생성.
   *
   * @param options - Maximum entry name and payload byte limits. 최대 엔트리 이름·페이로드 바이트 제한.
   */
  constructor(options: ParserOptions = {}) {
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

  private *beginDataField(length: number): Generator<ContainerEvent> {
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
  ): Generator<ContainerEvent, number> {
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
  ): Generator<ContainerEvent, number> {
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
  ): Generator<ContainerEvent, number> {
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
   * 컨테이너 파서에 청크를 넣고 무복사 엔트리 이벤트 방출.
   *
   * @param chunk - Next raw container byte chunk. 다음 원본 컨테이너 바이트 청크.
   * @returns Generator yielding start, zero-copy chunk, and end events. 시작·무복사 청크·종료 이벤트 제너레이터.
   * @throws Error when an entry name length or payload size exceeds configured limits or state is invalid. 이름 길이·페이로드 크기 한도 초과 또는 내부 상태 이상 시.
   */
  *push(chunk: Uint8Array): Generator<ContainerEvent> {
    let chunkOffset = 0;
    while (chunkOffset < chunk.length) {
      chunkOffset += yield* this.consumeChunk(chunk, chunkOffset);
    }
  }

  /**
   * Verifies no partial entry remains at EOF.
   * EOF 시 미완성 엔트리 잔존 여부 검증.
   *
   * @throws Error when the stream ended mid-entry or mid-header. 엔트리·헤더 도중 스트림 종료 시.
   */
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

export type ArchiveItem =
  | {
      readonly type: "entry";
      readonly entry: EntryInfo;
      readonly classification: BackupEntryClassification;
      readonly data: Uint8Array;
      readonly bytesRead: number;
    }
  | {
      readonly type: "extension";
      readonly entry: EntryInfo;
      readonly classification: BackupEntryClassification;
      readonly bytesRead: number;
    }
  | {
      readonly type: "progress";
      readonly entryName: string;
      readonly bytesRead: number;
    };

export interface ReadSummary {
  readonly bytesRead: number;
  readonly entriesHandled: number;
  readonly skippedExtensions: number;
}

/**
 * Pull-based reader that materializes at most one supported backup entry at a time.
 * Entry names are classified centrally; invalid paths abort reading and unsupported
 * extension entries are skipped without allocating their payload buffer.
 * 한 번에 지원 엔트리 1개만 메모리에 적재하는 풀 기반 리더.
 * 이름은 중앙에서 분류하며 잘못된 경로는 중단, 미지원 확장 엔트리는 버퍼 할당 없이 건너뜀.
 *
 * @example
 * ```ts
 * // Pull classified entries and read counters / 분류 엔트리 순회 후 카운터 조회
 * const reader = new ArchiveReader({ maxEntryBytes: source.size });
 * for await (const item of reader.read(chunks)) {
 *   if (item.type === "entry") {
 *     await handleEntry(item.entry.name, item.data, item.classification);
 *   } else if (item.type === "extension") {
 *     console.info("Skipped extension:", item.entry.name);
 *   }
 * }
 * const { bytesRead, entriesHandled, skippedExtensions } = reader.summary();
 * ```
 */
export class ArchiveReader {
  private readonly parser: ContainerParser;
  private currentKind: BackupEntryClassification | null = null;
  private buffer: Uint8Array | null = null;
  private entryName = "";
  private bytesRead = 0;
  private entriesHandled = 0;
  private skippedExtensions = 0;

  /**
   * Creates a pull-based archive reader with optional container size limits.
   * 선택적 컨테이너 크기 제한을 적용한 풀 기반 아카이브 리더 생성.
   *
   * @param options - Parser size guard options. 파서 크기 제한 옵션.
   */
  constructor(options: ParserOptions = {}) {
    this.parser = new ContainerParser(options);
  }

  /**
   * Returns a snapshot of the reader's byte and entry counters.
   * 리더의 바이트·엔트리 카운터 스냅샷 반환.
   *
   * @returns Byte read, handled entry, and skipped extension counts. 읽은 바이트·처리 엔트리·건너뛴 확장 수.
   */
  summary(): ReadSummary {
    return {
      bytesRead: this.bytesRead,
      entriesHandled: this.entriesHandled,
      skippedExtensions: this.skippedExtensions,
    };
  }

  private startEntry(entry: EntryInfo): void {
    const classification: BackupEntryClassification = classifyBackupEntry(
      entry.name,
    );
    if (classification.kind === "invalid") {
      throw new Error(`Invalid backup entry path: ${entry.name}`);
    }

    this.currentKind = classification;
    this.buffer =
      classification.kind === "extension" ? null : new Uint8Array(entry.size);
    this.entryName = entry.name;
  }

  private finishEntry(entry: EntryInfo): ArchiveItem {
    const classification = this.currentKind;
    const data = this.buffer;
    this.currentKind = null;
    this.buffer = null;
    this.entryName = "";

    if (!classification) {
      throw new Error(`Backup entry ${entry.name} was not initialized`);
    }
    if (classification.kind === "extension") {
      this.skippedExtensions += 1;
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

  private handleEvent(event: ContainerEvent): ArchiveItem | null {
    switch (event.type) {
      case "entryStart":
        this.startEntry(event.entry);
        return null;
      case "entryChunk":
        this.buffer?.set(event.chunk, event.offset);
        return null;
      case "entryEnd":
        return this.finishEntry(event.entry);
    }
  }

  private *processChunk(chunk: Uint8Array): Generator<ArchiveItem> {
    this.bytesRead += chunk.byteLength;
    yield {
      type: "progress",
      entryName: this.entryName,
      bytesRead: this.bytesRead,
    };
    for (const event of this.parser.push(chunk)) {
      const item = this.handleEvent(event);
      if (item !== null) yield item;
    }
  }

  /**
   * Streams classified entries, skipped extension notices, and byte progress items.
   * 분류 엔트리, 건너뛴 확장 알림, 진행 바이트 항목 스트리밍.
   *
   * @param chunks - Async byte stream of the backup container. 백업 컨테이너 비동기 바이트 스트림.
   * @returns Async generator yielding progress, entry, and extension items. 진행률·엔트리·확장 항목 비동기 제너레이터.
   * @throws Error when an entry path is invalid, oversized, or the archive ends mid-entry. 경로 오류·크기 초과·미완성 EOF 시.
   */
  async *read(
    chunks: AsyncIterable<Uint8Array>,
  ): AsyncGenerator<ArchiveItem> {
    const iter: AsyncIterator<Uint8Array> = chunks[Symbol.asyncIterator]();
    let done = false;
    try {
      for (;;) {
        const step: IteratorResult<Uint8Array> = await iter.next();
        if (step.done) {
          done = true;
          break;
        }
        yield* this.processChunk(step.value);
      }
    } finally {
      if (!done) await iter.return?.();
    }
    this.parser.finish();
  }
}
