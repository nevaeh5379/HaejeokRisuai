// @vitest-environment node

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { Packet } from "../../backend/runtimes/node/http/packet.ts";
import type { AssetEntry } from "../../backend/runtimes/node/serverTypes.ts";
import { BulkWriteAccumulator } from "../../backend/runtimes/node/api/bulk/bulkWriteProtocol.ts";
import { HttpStatusError } from "../../backend/runtimes/node/runtime/protocolError.ts";
import { LocalFsStorage } from "../../backend/runtimes/node/storage/assets/assetLocalFsStorage.ts";
import type { ISqlStorage } from "../../shared/storage/src/sqlStorage.ts";
import {
  describeSqlStorage,
  withSqlStorage,
} from "../storage/helpers/storageDrivers.ts";

interface BulkEnvironment {
  accumulator: BulkWriteAccumulator;
  assetStorage: LocalFsStorage;
  close: () => Promise<void>;
}

/**
 * Opens a local-fs asset storage and a bulk write accumulator wired to
 * provided SQL storage.
 * 로컬 fs 자산 저장소와, 전달된 SQL 저장소에 연결된 벌크 쓰기
 * 누산기를 연다.
 *
 * @param sqlStorage - Opened SQL storage. 열린 SQL 저장소.
 * @returns Opened environment with a cleanup function. 열린 환경과 정리 함수.
 */
async function openBulkEnvironment(
  sqlStorage: ISqlStorage,
): Promise<BulkEnvironment> {
  const saveDir = mkdtempSync(join(tmpdir(), "risuai-bulk-"));
  const assetStorage = new LocalFsStorage(join(saveDir, "assets"));
  await assetStorage.init();

  const accumulator = new BulkWriteAccumulator({
    storage: assetStorage,
    maxNameBytes: 64 * 1024,
    maxChunkBytes: 8 * 1024 * 1024,
    maxFiles: 10000,
    maxOpenFiles: 64,
    s3BulkUploadConcurrency: 12,
    createProtocolError: (message: string) =>
      new HttpStatusError(message, 400),
    upsertAssetCatalogEntries: async (entries: AssetEntry[]) => {
      await sqlStorage.assetCatalog.upsert(entries);
    },
  });

  return {
    accumulator,
    assetStorage,
    async close(): Promise<void> {
      rmSync(saveDir, { recursive: true, force: true });
    },
  };
}

/**
 * Encodes a list of named byte buffers into a bulk write packet stream.
 * 이름과 바이트 버퍼 목록을 벌크 쓰기 패킷 스트림으로 인코딩한다.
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
 * Reads a stored asset through the local-fs storage implementation.
 * 로컬 fs 저장소 구현을 통해 저장된 자산을 읽는다.
 *
 * @param storage - Local-fs asset storage. 로컬 fs 자산 저장소.
 * @param key - Asset key as sent in the bulk header. 벌크 헤더로 전송된 자산 키.
 * @returns Stored bytes. 저장된 바이트.
 */
async function readStoredAsset(
  storage: LocalFsStorage,
  key: string,
): Promise<Buffer> {
  const encodedName = Buffer.from(key, "utf8").toString("hex");
  const result = await storage.read(encodedName);
  if (!result.exists || !result.stream) {
    throw new Error(`Asset was not stored: ${key}`);
  }
  const chunks: Buffer[] = [];
  for await (const chunk of result.stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

/**
 * Sends an encoded payload in fixed-size network chunks and finishes it.
 * 인코딩된 페이로드를 고정 크기 네트워크 청크로 전송하고 종료한다.
 *
 * @param accumulator - BulkWriteAccumulator receiving the chunks. 청크를 전달받을 BulkWriteAccumulator.
 * @param payload - Encoded bulk payload. 인코딩된 벌크 페이로드.
 * @param chunkSize - Consume call size in bytes. consume 호출당 바이트 크기.
 * @returns Number of written files reported by finish(). finish()가 반환한 기록 파일 수.
 */
async function writeInChunks(
  accumulator: BulkWriteAccumulator,
  payload: Buffer,
  chunkSize: number,
): Promise<number> {
  for (let offset = 0; offset < payload.length; offset += chunkSize) {
    await accumulator.consume(
      payload.subarray(offset, Math.min(offset + chunkSize, payload.length)),
    );
  }
  return accumulator.finish();
}

/**
 * Asserts that every entry was persisted to local-fs storage.
 * 모든 항목이 로컬 fs 저장소에 기록되었는지 확인한다.
 *
 * @param env - Opened environment. 열린 환경.
 * @param entries - Expected files. 기대 파일 목록.
 */
async function expectAssetsStored(
  env: BulkEnvironment,
  entries: ReadonlyArray<{ name: string; data: Buffer }>,
): Promise<void> {
  for (const entry of entries) {
    expect(await readStoredAsset(env.assetStorage, entry.name)).toEqual(
      entry.data,
    );
  }
}

interface OneByteWriteResult {
  writtenCount: number;
  actualCatalog: Array<{ key: string; size: number }>;
  expectedCatalog: Array<{ key: string; size: number }>;
}

/**
 * Runs a 1-byte chunked bulk write, verifies stored assets, and returns catalog summaries.
 * 1바이트 단위 분할 벌크 쓰기를 실행해 저장된 자산을 검증하고 카탈로그 요약을 반환한다.
 *
 * @param sqlStorage - Opened SQL storage. 열린 SQL 저장소.
 * @returns Written file count and sorted actual/expected catalog entries. 기록된 파일 수와 정렬된 실제·기대 카탈로그 항목.
 */
async function runOneByteChunkedWrite(
  sqlStorage: ISqlStorage,
): Promise<OneByteWriteResult> {
  const env = await openBulkEnvironment(sqlStorage);
  try {
    const entries = [
      { name: "assets/first.png", data: Buffer.from("hello bulk world") },
      { name: "assets/empty.png", data: Buffer.alloc(0) },
      { name: "assets/second.jpeg", data: Buffer.alloc(1024, 0x5a) },
    ];
    const writtenCount = await writeInChunks(
      env.accumulator,
      encodeBulkPayload(entries),
      1,
    );

    await expectAssetsStored(env, entries);
    const catalogPage = await sqlStorage.assetCatalog.page("", {
      offset: 0,
      limit: 100,
    });
    const actualCatalog = catalogPage.entries
      .map((entry) => ({ key: entry.key, size: entry.size }))
      .sort((left, right) => left.key.localeCompare(right.key));
    const expectedCatalog = entries
      .map((entry) => ({ key: entry.name, size: entry.data.length }))
      .sort((left, right) => left.key.localeCompare(right.key));

    return { writtenCount, actualCatalog, expectedCatalog };
  } finally {
    await env.close();
  }
}

/**
 * Runs a 64KB chunked multi-asset bulk write, verifies stored assets, and returns counts.
 * 64KB 청크 경계 다중 자산 벌크 쓰기를 실행해 저장된 자산을 검증하고 개수를 반환한다.
 *
 * @param sqlStorage - Opened SQL storage. 열린 SQL 저장소.
 * @returns Written and expected file counts. 기록된 파일 수와 기대 파일 수.
 */
async function runMultiChunkWrite(
  sqlStorage: ISqlStorage,
): Promise<{ writtenCount: number; expectedCount: number }> {
  const env = await openBulkEnvironment(sqlStorage);
  try {
    const entries = Array.from({ length: 23 }, (_, index) => ({
      name: `assets/asset_${index + 1}.png`,
      data: Buffer.alloc(70_000 + index * 137, (index + 1) & 0xff),
    }));
    const writtenCount = await writeInChunks(
      env.accumulator,
      encodeBulkPayload(entries),
      64 * 1024,
    );

    await expectAssetsStored(env, entries);
    return { writtenCount, expectedCount: entries.length };
  } finally {
    await env.close();
  }
}

/**
 * Feeds a truncated bulk payload and attempts to finish, cleaning up afterwards.
 * 잘린 벌크 페이로드를 주입하고 종료를 시도한 뒤 정리한다.
 *
 * @param sqlStorage - Opened SQL storage. 열린 SQL 저장소.
 */
async function runIncompletePacketWrite(
  sqlStorage: ISqlStorage,
): Promise<void> {
  const env = await openBulkEnvironment(sqlStorage);
  try {
    const payload = encodeBulkPayload([
      { name: "assets/truncated.png", data: Buffer.from("abc") },
    ]);

    await env.accumulator.consume(payload.subarray(0, payload.length - 2));
    await env.accumulator.finish();
  } finally {
    await env.accumulator.cleanup();
    await env.close();
  }
}

describeSqlStorage("BulkWriteAccumulator", (driver) => {
  it("handles packet headers, chunk headers, and end packets split across 1-byte chunks", async () => {
    await withSqlStorage(driver, async (sqlStorage) => {
      const result = await runOneByteChunkedWrite(sqlStorage);
      expect(result.writtenCount).toBe(result.expectedCatalog.length);
      expect(result.actualCatalog).toEqual(result.expectedCatalog);
    });
  });

  it("streams multi-asset payloads across typical HTTP 64KB chunk boundaries", async () => {
    await withSqlStorage(driver, async (sqlStorage) => {
      const result = await runMultiChunkWrite(sqlStorage);
      expect(result.writtenCount).toBe(result.expectedCount);
    });
  });

  it("rejects streams ending with an incomplete packet", async () => {
    await expect(
      withSqlStorage(driver, runIncompletePacketWrite),
    ).rejects.toThrow("Bulk write request ended with an incomplete packet");
  });
});
