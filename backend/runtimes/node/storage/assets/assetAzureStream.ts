import { toRowBuffer } from "./assetConvert.ts";
import type { AzurePool, MssqlModule } from "./assetMssqlRows.ts";
import {
  AZURE_APPEND_CHUNK_SQL,
  AZURE_DELETE_TEMP_SQL,
  AZURE_FINALIZE_SQL,
  AZURE_INSERT_TEMP_SQL,
} from "./assetAzureSchema.ts";
import type { PassThrough } from "node:stream";

/** Mutable flags of one Azure stream upload. 하나의 Azure 스트림 업로드의 가변 플래그입니다. */
export interface AzureUploadState {
  aborted: boolean;
  initialized: boolean;
}

/** Everything one temporary-row drain needs. 하나의 임시 행 드레인이 필요로 하는 모든 것입니다. */
export interface AzureStreamDrain {
  passThrough: PassThrough;
  state: AzureUploadState;
  temporaryKey: string;
  key: string;
  contentType: string;
  chunkSize: number;
}

/** Fields committing one streamed temporary row. 하나의 스트리밍 임시 행을 커밋하기 위한 필드입니다. */
export interface AzureTemporaryFinalize {
  pool: AzurePool;
  sql: MssqlModule;
  temporaryKey: string;
  key: string;
  contentType: string;
  totalSize: number;
}

/**
 * Reports whether one stream upload was aborted.
 * 하나의 스트림 업로드가 중단되었는지 보고합니다.
 */
export function isUploadAborted(state: AzureUploadState): boolean {
  return state.aborted;
}

/**
 * Inserts the zero-length temporary row for one stream upload.
 * 하나의 스트림 업로드에 대해 0길이 임시 행을 삽입합니다.
 */
export async function insertTemporaryRow(
  pool: AzurePool,
  sql: MssqlModule,
  temporaryKey: string,
  contentType: string,
): Promise<void> {
  await pool
    .request()
    .input("temporary_key", sql.NVarChar(512), temporaryKey)
    .input("content_type", sql.NVarChar(128), contentType)
    .query(AZURE_INSERT_TEMP_SQL);
}

/**
 * Appends one chunk to the temporary row, returning its size.
 * 임시 행에 청크 하나를 추가하고 그 크기를 반환합니다.
 */
export async function appendTemporaryChunk(
  pool: AzurePool,
  sql: MssqlModule,
  temporaryKey: string,
  chunk: Buffer,
): Promise<number> {
  await pool
    .request()
    .input("temporary_key", sql.NVarChar(512), temporaryKey)
    .input("content", sql.VarBinary(sql.MAX), chunk)
    .input("size", sql.BigInt, chunk.length)
    .query(AZURE_APPEND_CHUNK_SQL);
  return chunk.length;
}

/**
 * Commits the streamed temporary row under its final key.
 * 스트리밍된 임시 행을 최종 키로 커밋합니다.
 */
export async function finalizeTemporaryRow(
  request: AzureTemporaryFinalize,
): Promise<void> {
  await request.pool
    .request()
    .input("temporary_key", request.sql.NVarChar(512), request.temporaryKey)
    .input("key", request.sql.NVarChar(512), request.key)
    .input("content_type", request.sql.NVarChar(128), request.contentType)
    .input("size", request.sql.BigInt, request.totalSize)
    .query(AZURE_FINALIZE_SQL);
}

/**
 * Drains one upload stream into the temporary row, then commits it.
 * 하나의 업로드 스트림을 임시 행으로 드레인한 뒤 커밋합니다.
 */
export async function drainTemporaryUpload(
  pool: AzurePool,
  sql: MssqlModule,
  request: AzureStreamDrain,
): Promise<void> {
  await insertTemporaryRow(
    pool,
    sql,
    request.temporaryKey,
    request.contentType,
  );
  request.state.initialized = true;

  let totalSize = 0;
  for await (const value of request.passThrough) {
    if (isUploadAborted(request.state)) {
      throw new Error("Azure SQL asset upload aborted");
    }
    const chunkValue: unknown = value;
    const incoming = toRowBuffer(chunkValue);
    if (!incoming) {
      throw new Error("Azure SQL asset upload chunk is not binary");
    }
    for (
      let offset = 0;
      offset < incoming.length;
      offset += request.chunkSize
    ) {
      if (isUploadAborted(request.state)) {
        throw new Error("Azure SQL asset upload aborted");
      }
      const chunk = incoming.subarray(
        offset,
        Math.min(offset + request.chunkSize, incoming.length),
      );
      totalSize += await appendTemporaryChunk(
        pool,
        sql,
        request.temporaryKey,
        chunk,
      );
    }
  }
  if (isUploadAborted(request.state)) {
    throw new Error("Azure SQL asset upload aborted");
  }

  await finalizeTemporaryRow({
    pool,
    sql,
    temporaryKey: request.temporaryKey,
    key: request.key,
    contentType: request.contentType,
    totalSize,
  });
  request.state.initialized = false;
}

/**
 * Removes the temporary row when an upload ends before committing.
 * 업로드가 커밋 전에 종료되면 임시 행을 제거합니다.
 */
export async function removeTemporaryRowFor(
  pool: AzurePool,
  sql: MssqlModule,
  temporaryKey: string,
): Promise<void> {
  await pool
    .request()
    .input("temporary_key", sql.NVarChar(512), temporaryKey)
    .query(AZURE_DELETE_TEMP_SQL);
}
