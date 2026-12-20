"use strict";

import * as fs from "node:fs";
import { STORAGE_SYNC_CHUNK_SIZE_BYTES } from "./storageSync.ts";
import { parseJsonObject } from "../../../../shared/protocol/jsonValue.ts";
import { objectProperty } from "../../../../shared/protocol/objectProperty.ts";

/** Runtime view of a storage-sync session carried into finalize/recovery. */
export interface FinalizeSessionView {
  id?: unknown;
  role?: unknown;
  direction?: unknown;
  status?: unknown;
  serverRevision?: unknown;
  peerRevision?: unknown;
  summary?: unknown;
}

/** One staged asset entry as produced by the staging plan serializer. */
export interface AssetPlanEntry {
  id: string;
  key: string;
  state: string;
  size: number;
  sha256: string;
}

/** Validated view of the staged asset plan. */
export interface AssetPlan {
  remainingBytes: number;
  assets: AssetPlanEntry[];
}

function parsePlanEntry(value: unknown): AssetPlanEntry | null {
  if (!value || typeof value !== "object") return null;
  const id = objectProperty(value, "id");
  const key = objectProperty(value, "key");
  const state = objectProperty(value, "state");
  const size = objectProperty(value, "size");
  const sha256 = objectProperty(value, "sha256");
  if (
    typeof id !== "string" ||
    typeof key !== "string" ||
    typeof state !== "string" ||
    typeof size !== "number" ||
    typeof sha256 !== "string"
  ) {
    return null;
  }
  return { id, key, state, size, sha256 };
}

/** Validates an untyped staging plan into a concrete `AssetPlan`. */
export function parseAssetPlan(value: unknown): AssetPlan | null {
  const parsed = parseJsonObject(value);
  if (!parsed) return null;
  const remainingBytes = objectProperty(parsed, "remainingBytes");
  const assets = objectProperty(parsed, "assets");
  if (typeof remainingBytes !== "number" || !Array.isArray(assets)) {
    return null;
  }
  const entries: AssetPlanEntry[] = [];
  for (const item of assets) {
    const entry = parsePlanEntry(item);
    if (!entry) return null;
    entries.push(entry);
  }
  return { remainingBytes, assets: entries };
}

/** Factory building the sync-specific error thrown while validating a chunk.
 * 청크 검증 중 발생시킬 동기화 전용 오류를 만드는 팩토리입니다.
 */
export type ChunkErrorFactory = (message: string, code: string) => Error;

/** Validates a chunk payload size and converts it into a Node buffer.
 * 청크 페이로드 크기를 검증하고 Node 버퍼로 변환합니다.
 */
export function requireChunkBuffer(
  data: unknown,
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

/** Validates that a chunk offset continues the staged entry exactly.
 * 청크 오프셋이 스테이징된 엔트리를 정확히 이어가는지 검증합니다.
 */
export function requireChunkOffset(
  entryOffset: number,
  offset: unknown,
  label: string,
  makeError: ChunkErrorFactory,
): number {
  if (
    typeof offset !== "number" ||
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

/** Writes a chunk buffer fully at the given file offset.
 * 청크 버퍼를 지정된 파일 오프셋에 완전히 기록합니다.
 */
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

/** Checks whether a caught error carries the given Node error code.
 * 잡아낸 오류가 지정된 Node 오류 코드를 가지고 있는지 확인합니다.
 */
export function hasErrorCode(error: unknown, code: string): boolean {
  if (!error || typeof error !== "object") return false;
  return objectProperty(error, "code") === code;
}

/** Reports the size of a file, treating a missing file as zero bytes.
 * 파일의 크기를 보고하며, 없는 파일은 0 바이트로 취급합니다.
 */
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

/** Reads the validated session id from a session view.
 * 세션 뷰에서 검증된 세션 id를 읽습니다.
 */
export function requireSessionId(session: { id?: unknown }): string {
  const id = session.id;
  if (typeof id !== "string") {
    throw new Error("Storage sync session id is missing");
  }
  return id;
}