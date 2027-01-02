import { toBoundaryError } from "../../../../protocol/boundaries/error.ts";
import { decodeInlayAssetBackup } from "../../format/inlayCodec.ts";
import type { EntryWriter } from "./stagingStore.ts";

const MAX_INLAY_METADATA_BYTES = 1024 * 1024;

/**
 * Wraps an inlay destination writer and validates the leading backup payload
 * before any bytes reach the destination. Once validated, the captured prefix
 * is released so later chunks stream straight through.
 */
export class ValidatingInlayWriter implements EntryWriter {
  private readonly destination: EntryWriter;
  private readonly expectedSize: number;
  private readonly prefixChunks: Uint8Array[] = [];
  private prefixBytes = 0;
  private requiredPrefixBytes: number | null = null;
  private validated = false;
  private failed = false;

  constructor(destination: EntryWriter, expectedSize: number) {
    this.destination = destination;
    this.expectedSize = expectedSize;
  }

  private captureChunk(chunk: Uint8Array, from: number, count: number): void {
    if (count <= 0) return;
    this.prefixChunks.push(chunk.slice(from, from + count));
    this.prefixBytes += count;
  }

  private inspect(): boolean {
    if (this.validated || this.prefixBytes < 4) return this.validated;
    const prefix = Buffer.concat(
      this.prefixChunks.map((chunk) => Buffer.from(chunk)),
      this.prefixBytes,
    );
    if (this.requiredPrefixBytes === null) {
      const metadataBytes = prefix.readUInt32LE(0);
      if (
        metadataBytes === 0 ||
        metadataBytes > MAX_INLAY_METADATA_BYTES ||
        4 + metadataBytes > this.expectedSize
      ) {
        throw new Error("Invalid inlay backup metadata length");
      }

      this.requiredPrefixBytes = 4 + metadataBytes;
    }
    if (this.prefixBytes >= this.requiredPrefixBytes) {
      decodeInlayAssetBackup(
        new Uint8Array(prefix.subarray(0, this.requiredPrefixBytes)),
      );
      this.validated = true;
      this.prefixChunks.length = 0;
    }
    return this.validated;
  }

  private captureUnvalidated(chunk: Uint8Array): void {
    const captureLimit = this.requiredPrefixBytes ?? 4;
    const captureBytes = Math.min(
      chunk.byteLength,
      Math.max(0, captureLimit - this.prefixBytes),
    );
    this.captureChunk(chunk, 0, captureBytes);
    if (this.inspect() || this.requiredPrefixBytes === null) return;

    const remaining = this.requiredPrefixBytes - this.prefixBytes;
    const additional = Math.min(
      Math.max(0, chunk.byteLength - captureBytes),
      remaining,
    );
    this.captureChunk(chunk, captureBytes, additional);
    this.inspect();
  }

  private async fail(error: Error): Promise<never> {
    this.failed = true;
    await this.destination.abort().catch(() => {});
    throw error;
  }

  async write(chunk: Uint8Array): Promise<void> {
    if (this.failed) throw new Error("Inlay restore writer has failed");
    try {
      if (!this.validated) this.captureUnvalidated(chunk);
      await this.destination.write(chunk);
    } catch (error) {
      await this.fail(toBoundaryError(error));
    }
  }

  async close(): Promise<void> {
    try {
      this.inspect();
      if (!this.validated) throw new Error("Incomplete inlay backup metadata");
      await this.destination.close();
    } catch (error) {
      await this.fail(toBoundaryError(error));
    }
  }

  async abort(): Promise<void> {
    this.failed = true;
    await this.destination.abort();
  }
}