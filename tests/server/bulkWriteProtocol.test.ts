// @vitest-environment node

import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { Packet } from "../../backend/runtimes/node/http/packet.ts";
import {
  BulkWriteAccumulator,
  type BulkAssetStorage,
  type BulkWriteStream,
} from "../../backend/runtimes/node/api/bulk/bulkWriteProtocol.ts";
import type { AssetEntry, AssetReadResult } from "../../backend/runtimes/node/serverTypes.ts";

/**
 * In-memory writable capture used to verify streamed bulk write payloads.
 * 스트리밍된 벌크 쓰기 페이로드를 검증하기 위한 메모리 내 쓰기 캡처입니다.
 */
interface CapturedStorage {
  storage: BulkAssetStorage;
  files: Map<string, Buffer>;
  catalog: AssetEntry[];
}

/**
 * Creates a writable bulk storage double backed by Node streams.
 * Node 스트림 기반의 쓰기 가능한 벌크 저장소 테스트 대역을 생성합니다.
 *
 * @returns Storage handle along with captured file buffers and catalog entries.
 *   저장소 핸들과 캡처된 파일 버퍼 및 카탈로그 항목.
 */
function createCapturedStorage(): CapturedStorage {
  const files = new Map<string, Buffer>();
  const catalog: AssetEntry[] = [];

  const storage: BulkAssetStorage = {
    type: "local",
    async read(): Promise<AssetReadResult> {
      return { exists: false };
    },
    async write(): Promise<{ success: boolean }> {
      return { success: true };
    },
    async delete(): Promise<{ success: boolean }> {
      return { success: true };
    },
    async list(): Promise<string[]> {
      return Array.from(files.keys());
    },
    async exists(key: string): Promise<boolean> {
      return files.has(key);
    },
    async getSize(key: string): Promise<number> {
      return files.get(key)?.length ?? 0;
    },
    createWriteStream(key: string): BulkWriteStream {
      const chunks: Buffer[] = [];
      let resolveDone: (() => void) | undefined;
      let rejectDone: ((error: Error) => void) | undefined;
      const donePromise = new Promise<void>((resolve, reject) => {
        resolveDone = resolve;
        rejectDone = reject;
      });
      const stream = new Writable({
        write(chunk, _encoding, callback) {
          chunks.push(
            Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)),
          );
          callback();
        },
        final(callback) {
          files.set(key, Buffer.concat(chunks));
          resolveDone?.();
          callback();
        },
      });
      stream.on("error", (error: Error) => {
        rejectDone?.(error);
      });
      return {
        stream,
        done: () => donePromise,
        async abort(): Promise<void> {
          stream.destroy();
        },
      };
    },
  };

  return { storage, files, catalog };
}

/**
 * Encodes a list of named byte buffers into a bulk write packet stream.
 * 이름과 바이트 버퍼 목록을 벌크 쓰기 패킷 스트림으로 인코딩합니다.
 *
 * @param entries - Files to encode in order. 순서대로 인코딩할 파일 목록.
 * @returns Concatenated binary bulk payload. 연결된 이진 벌크 페이로드.
 */
function encodeBulkPayload(
  entries: ReadonlyArray<{ name: string; data: Buffer }>,
): Buffer {
  const parts: Buffer[] = [];
  entries.forEach((entry, index) => {
    const fileId = index + 1;
    parts.push(Packet.createHeader(fileId, entry.name, entry.data.length));
    if (entry.data.length > 0) {
      parts.push(Packet.createChunk(fileId, entry.data));
    }
    parts.push(Packet.createEnd(fileId));
  });
  return Buffer.concat(parts);
}

/**
 * Creates a {@link BulkWriteAccumulator} configured with default protocol limits.
 * 기본 프로토콜 제한으로 설정된 {@link BulkWriteAccumulator}를 생성합니다.
 *
 * @param captured - Captured storage container. 캡처된 저장소 컨테이너.
 * @returns Configured accumulator instance. 설정된 누산기 인스턴스.
 */
function createAccumulator(captured: CapturedStorage): BulkWriteAccumulator {
  return new BulkWriteAccumulator({
    storage: captured.storage,
    maxNameBytes: 1024,
    maxChunkBytes: 1024 * 1024,
    maxFiles: 100,
    maxOpenFiles: 64,
    s3BulkUploadConcurrency: 4,
    createProtocolError: (message: string) => new Error(message),
    upsertAssetCatalogEntries: async (entries) => {
      captured.catalog.push(...entries);
    },
  });
}

describe("BulkWriteAccumulator", () => {
  it("handles packet headers, chunk headers, and end packets split across 1-byte chunks", async () => {
    const captured = createCapturedStorage();
    const accumulator = createAccumulator(captured);
    const entries = [
      { name: "assets/first.png", data: Buffer.from("hello bulk world") },
      { name: "assets/empty.png", data: Buffer.alloc(0) },
      { name: "assets/second.jpeg", data: Buffer.alloc(1024, 0x5a) },
    ];
    const payload = encodeBulkPayload(entries);

    for (let offset = 0; offset < payload.length; offset += 1) {
      await accumulator.consume(payload.subarray(offset, offset + 1));
    }
    const written = await accumulator.finish();

    expect(written).toBe(entries.length);
    expect(captured.catalog).toEqual(
      entries.map((entry) => ({ key: entry.name, size: entry.data.length })),
    );
    for (const entry of entries) {
      const encodedName = Buffer.from(entry.name, "utf8").toString("hex");
      expect(captured.files.get(encodedName)).toEqual(entry.data);
    }
  });

  it("streams multi-asset payloads across typical HTTP 64KB chunk boundaries", async () => {
    const captured = createCapturedStorage();
    const accumulator = createAccumulator(captured);
    const entries = Array.from({ length: 23 }, (_, index) => ({
      name: `assets/asset_${index + 1}.png`,
      data: Buffer.alloc(70_000 + index * 137, (index + 1) & 0xff),
    }));
    const payload = encodeBulkPayload(entries);
    const chunkSize = 64 * 1024;

    for (let offset = 0; offset < payload.length; offset += chunkSize) {
      await accumulator.consume(
        payload.subarray(offset, Math.min(offset + chunkSize, payload.length)),
      );
    }
    const written = await accumulator.finish();

    expect(written).toBe(entries.length);
    for (const entry of entries) {
      const encodedName = Buffer.from(entry.name, "utf8").toString("hex");
      expect(captured.files.get(encodedName)).toEqual(entry.data);
    }
  });

  it("rejects streams ending with an incomplete packet", async () => {
    const captured = createCapturedStorage();
    const accumulator = createAccumulator(captured);
    const payload = encodeBulkPayload([
      { name: "assets/truncated.png", data: Buffer.from("abc") },
    ]);

    await accumulator.consume(payload.subarray(0, payload.length - 2));
    await expect(accumulator.finish()).rejects.toThrow(
      "Bulk write request ended with an incomplete packet",
    );
    await accumulator.cleanup();
  });
});
