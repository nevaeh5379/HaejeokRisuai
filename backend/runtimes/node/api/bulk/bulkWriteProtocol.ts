import { once } from "node:events";
import type { Writable } from "node:stream";
import type { AssetEntry, AssetReadResult, AssetStorage } from "../../serverTypes.ts";
import { onBoundaryError } from "../../boundaries/error.ts";

export interface BulkWriteStream {
  stream: Writable;
  done(): Promise<{ success: boolean } | void>;
  abort(): Promise<void>;
}

export interface BulkAssetStorage extends AssetStorage {
  readThumbnail?(key: string, options?: { width?: number; height?: number }): Promise<AssetReadResult>;
  createWriteStream(key: string, options: { generateThumbnail: false }): BulkWriteStream;
}

export interface BulkProtocolDependencies {
  storage: BulkAssetStorage;
  maxNameBytes: number;
  maxChunkBytes: number;
  maxFiles: number;
  maxOpenFiles: number;
  s3BulkUploadConcurrency: number;
  createProtocolError: (message: string) => Error;
  upsertAssetCatalogEntries: (entries: AssetEntry[]) => Promise<void>;
}

interface ReceivingFile {
  name: string;
  expectedSize: bigint;
  receivedSize: bigint;
  writer: BulkWriteStream;
}

interface ActiveChunk {
  file: ReceivingFile;
  remaining: number;
}

const HEADER_PACKET = 0x01;
const CHUNK_PACKET = 0x02;
const END_PACKET = 0x03;

export class BulkWriteAccumulator {
  private pending = Buffer.alloc(0);
  private bodyPrefix: Buffer | null = null;
  private failureOffset = -1;
  private totalReceived = 0;
  private activeChunk: ActiveChunk | null = null;
  private fileCount = 0;
  private readonly receivingFiles = new Map<number, ReceivingFile>();
  private readonly targetPaths = new Set<string>();
  private readonly completedCatalogEntries: AssetEntry[] = [];
  private readonly pendingFinalizations = new Set<Promise<void>>();
  private finalizationError: Error | null = null;

  get openFileCount(): number {
    return this.receivingFiles.size;
  }

  get writtenFileCount(): number {
    return this.fileCount;
  }

  get pendingLength(): number {
    return this.pending.length;
  }

  get diagnosticOffset(): number {
    return this.failureOffset;
  }

  get diagnosticBodyPrefix(): Buffer | null {
    return this.bodyPrefix;
  }

  get diagnosticTotalReceived(): number {
    return this.totalReceived;
  }

  async consume(chunk: Uint8Array): Promise<void> {
    this.pending =
      this.pending.length === 0
        ? Buffer.from(chunk)
        : Buffer.concat([this.pending, Buffer.from(chunk)]);
    this.captureBodyPrefix();
    this.totalReceived += chunk.length;
    let offset = 0;
    while (offset < this.pending.length) {
      const consumed = await this.processPacket(offset);
      if (consumed === 0) break;
      offset += consumed;
    }
    this.pending =
      offset === this.pending.length
        ? Buffer.alloc(0)
        : this.pending.subarray(offset);
  }

  async finish(): Promise<number> {
    if (
      this.pending.length !== 0 ||
      this.activeChunk ||
      this.receivingFiles.size !== 0
    ) {
      throw this.dependencies.createProtocolError(
        "Bulk write request ended with an incomplete packet",
      );
    }
    await Promise.all(this.pendingFinalizations);
    this.throwFinalizationError();
    await this.dependencies.upsertAssetCatalogEntries(
      this.completedCatalogEntries,
    );
    return this.fileCount;
  }

  async cleanup(): Promise<void> {
    for (const file of this.receivingFiles.values()) {
      try {
        await file.writer.abort();
      } catch {
        // Cleanup must not hide the protocol failure.
      }
    }
    await Promise.allSettled(this.pendingFinalizations);
  }

  private readonly dependencies: BulkProtocolDependencies;

  constructor(dependencies: BulkProtocolDependencies) {
    this.dependencies = dependencies;
  }

  private captureBodyPrefix(): void {
    if (this.bodyPrefix !== null || this.pending.length === 0) return;
    this.bodyPrefix = Buffer.from(
      this.pending.subarray(0, Math.min(this.pending.length, 64)),
    );
  }

  private async processPacket(offset: number): Promise<number> {
    const available = this.pending.length - offset;
    if (this.activeChunk) return this.processActiveChunk(available, offset);
    if (available < 1) return 0;
    const type = this.pending.readUInt8(offset);
    if (type === HEADER_PACKET) return this.processHeader(offset, available);
    if (type === CHUNK_PACKET) return this.processChunk(offset, available);
    if (type === END_PACKET) return this.processEnd(offset, available);
    this.failureOffset = offset;
    throw this.dependencies.createProtocolError(
      `Unknown bulk packet type: ${type}`,
    );
  }

  private async processActiveChunk(available: number, offset: number) {
    if (!this.activeChunk) return 0;
    const writeLength = Math.min(available, this.activeChunk.remaining);
    if (
      !this.activeChunk.file.writer.stream.write(
        this.pending.subarray(offset, offset + writeLength),
      )
    ) {
      await once(this.activeChunk.file.writer.stream, "drain");
    }
    this.activeChunk.file.receivedSize += BigInt(writeLength);
    this.activeChunk.remaining -= writeLength;
    if (this.activeChunk.remaining === 0) this.activeChunk = null;
    return writeLength;
  }

  private processHeader(offset: number, available: number): number {
    if (available < 9) return 0;
    const fileId = this.pending.readUInt32BE(offset + 1);
    const nameLength = this.pending.readUInt32BE(offset + 5);
    this.validateNameLength(nameLength);
    const packetLength = 1 + 4 + 4 + nameLength + 8;
    if (available < packetLength) return 0;
    this.validateFileLimits(fileId);
    const nameStart = offset + 9;
    const nameEnd = nameStart + nameLength;
    const name = this.pending.subarray(nameStart, nameEnd).toString("utf8");
    const expectedSize = this.pending.readBigUInt64BE(nameEnd);
    const encodedName = Buffer.from(name, "utf8").toString("hex");
    if (this.targetPaths.has(encodedName)) {
      throw this.dependencies.createProtocolError(
        `Duplicate bulk file name: ${name}`,
      );
    }
    const writer = this.dependencies.storage.createWriteStream(encodedName, {
      generateThumbnail: false,
    });
    this.receivingFiles.set(fileId, {
      name,
      expectedSize,
      receivedSize: 0n,
      writer,
    });
    this.targetPaths.add(encodedName);
    this.fileCount += 1;
    return packetLength;
  }

  private validateNameLength(nameLength: number): void {
    if (nameLength === 0 || nameLength > this.dependencies.maxNameBytes) {
      throw this.dependencies.createProtocolError(
        "Invalid bulk file name length",
      );
    }
  }

  private validateFileLimits(fileId: number): void {
    if (this.receivingFiles.has(fileId)) {
      throw this.dependencies.createProtocolError(
        `Duplicate bulk file ID: ${fileId}`,
      );
    }
    if (this.fileCount >= this.dependencies.maxFiles) {
      throw this.dependencies.createProtocolError(
        "Too many files in bulk write request",
      );
    }
    if (this.receivingFiles.size >= this.dependencies.maxOpenFiles) {
      throw this.dependencies.createProtocolError(
        `Too many simultaneously open bulk files (maximum ${this.dependencies.maxOpenFiles})`,
      );
    }
  }

  private processChunk(offset: number, available: number): number {
    if (available < 9) return 0;
    const fileId = this.pending.readUInt32BE(offset + 1);
    const chunkSize = this.pending.readUInt32BE(offset + 5);
    if (chunkSize > this.dependencies.maxChunkBytes) {
      throw this.dependencies.createProtocolError(
        "Bulk file chunk is too large",
      );
    }
    const file = this.receivingFiles.get(fileId);
    if (!file) {
      throw this.dependencies.createProtocolError(
        `Chunk for unknown bulk file ID: ${fileId}`,
      );
    }
    if (file.receivedSize + BigInt(chunkSize) > file.expectedSize) {
      throw this.dependencies.createProtocolError(
        `Too much data for bulk file: ${file.name}`,
      );
    }
    this.activeChunk = { file, remaining: chunkSize };
    if (chunkSize === 0) this.activeChunk = null;
    return 9;
  }

  private async processEnd(offset: number, available: number): Promise<number> {
    if (available < 5) return 0;
    const fileId = this.pending.readUInt32BE(offset + 1);
    const file = this.receivingFiles.get(fileId);
    if (!file) {
      throw this.dependencies.createProtocolError(
        `End packet for unknown bulk file ID: ${fileId}`,
      );
    }
    if (file.receivedSize !== file.expectedSize) {
      throw this.dependencies.createProtocolError(
        `Incomplete bulk file: ${file.name}`,
      );
    }
    file.writer.stream.end();
    this.receivingFiles.delete(fileId);
    await this.trackFinalization(file);
    return 5;
  }

  private async trackFinalization(file: ReceivingFile): Promise<void> {
    const finalize = file.writer
      .done()
      .then(() => {
        this.completedCatalogEntries.push({
          key: file.name,
          size: Number(file.expectedSize),
        });
      })
      .catch(
        onBoundaryError((error) => {
          this.finalizationError ??= error;
        }),
      )
      .finally(() => {
        this.pendingFinalizations.delete(finalize);
      });
    this.pendingFinalizations.add(finalize);
    await this.awaitFinalization(finalize);
  }

  private async awaitFinalization(finalize: Promise<void>): Promise<void> {
    if (this.dependencies.storage.type === "s3") {
      if (this.pendingFinalizations.size >= this.dependencies.s3BulkUploadConcurrency) {
        await Promise.race(this.pendingFinalizations);
      }
      return;
    }
    await finalize;
    this.throwFinalizationError();
  }

  private throwFinalizationError(): void {
    if (this.finalizationError instanceof Error) throw this.finalizationError;
  }
}
