"use strict";

import * as fs from "node:fs";
import { z } from "zod";
import {
  STORAGE_SYNC_CHUNK_SIZE_BYTES,
  type StorageSyncDirection,
  type StorageSyncRole,
  type StorageSyncSummary,
} from "./storageSync.ts";

const assetPlanEntrySchema = z.strictObject({
  id: z.string(),
  key: z.string(),
  state: z.string(),
  size: z.number(),
  sha256: z.string(),
});

const assetPlanSchema = z.strictObject({
  remainingBytes: z.number(),
  assets: z.array(assetPlanEntrySchema),
});

const errorCodeSchema = z.strictObject({
  code: z.string(),
});

/** Runtime view of a storage-sync session carried into finalize/recovery. */
export interface FinalizeSessionView {
  id: string;
  role: StorageSyncRole;
  direction: StorageSyncDirection;
  status: string;
  serverRevision: number;
  peerRevision: number | null;
  summary: StorageSyncSummary;
}

/** One staged asset entry as produced by the staging plan serializer. */
export type AssetPlanEntry = z.infer<typeof assetPlanEntrySchema>;

/** Validated view of the staged asset plan. */
export type AssetPlan = z.infer<typeof assetPlanSchema>;

/** Validates a staging plan into an `AssetPlan`. 스테이징 플랜을 `AssetPlan`으로 검증한다. */
export function parseAssetPlan(value: AssetPlan): AssetPlan | null {
  const parsed = assetPlanSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Factory building the sync-specific error thrown while validating a chunk. 청크 검증 중 발생시킬 동기화 오류 팩토리. */
export type ChunkErrorFactory = (message: string, code: string) => Error;

/** Validates a chunk payload size and converts it into a Node buffer. 청크 페이로드 크기를 검증하고 Node 버퍼로 변환한다. */
export function requireChunkBuffer(
  data: Uint8Array,
  label: string,
  makeError: ChunkErrorFactory,
): Buffer {
  if (
    !(data instanceof Uint8Array) ||
    data.byteLength > STORAGE_SYNC_CHUNK_SIZE_BYTES
  ) {
    throw makeError(
      `Storage sync ${label} chunks must not exceed ${STORAGE_SYNC_CHUNK_SIZE_BYTES} bytes`,
      "chunk_too_large",
    );
  }
  return Buffer.from(data);
}

/** Validates that a chunk offset continues the staged entry exactly. 청크 오프셋이 스테이징 엔트리를 정확히 이어가는지 검증한다. */
export function requireChunkOffset(
  entryOffset: number,
  offset: number,
  label: string,
  makeError: ChunkErrorFactory,
): number {
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset !== entryOffset
  ) {
    throw makeError(
      `Storage sync ${label} offset mismatch; expected ${entryOffset}`,
      "offset_mismatch",
    );
  }
  return offset;
}

/** Writes a chunk buffer fully at the given file offset. 청크 버퍼를 지정된 파일 오프셋에 완전히 기록한다. */
export async function writeFileChunk(
  filePath: string,
  offset: number,
  buffer: Buffer,
  onStall: () => never,
): Promise<void> {
  const handle = await fs.promises.open(filePath, offset === 0 ? "w" : "r+");
  try {
    let written = 0;
    while (written < buffer.length) {
      const result = await handle.write(
        buffer,
        written,
        buffer.length - written,
        offset + written,
      );
      if (!result.bytesWritten) onStall();
      written += result.bytesWritten;
    }
  } finally {
    await handle.close();
  }
}

/** Checks whether a caught error carries the given Node error code. 오류가 지정된 Node 오류 코드를 가지는지 확인한다. */
export function hasErrorCode(error: unknown, code: string): boolean {
  const parsed = errorCodeSchema.safeParse(error);
  return parsed.success && parsed.data.code === code;
}

/** Reports the size of a file, treating a missing file as zero bytes. 파일 크기를 반환하며 없는 파일은 0바이트로 취급한다. */
export async function statFileIfExists(
  filePath: string,
): Promise<{ size: number; exists: boolean }> {
  try {
    return { size: (await fs.promises.stat(filePath)).size, exists: true };
  } catch (error) {
    if (!hasErrorCode(error, "ENOENT")) throw error;
    return { size: 0, exists: false };
  }
}

/** Reads the validated session id from a session view. 세션 뷰에서 검증된 세션 id를 읽는다. */
export function requireSessionId(session: { id?: string }): string {
  const id = session.id;
  if (typeof id !== "string") {
    throw new Error("Storage sync session id is missing");
  }
  return id;
}
