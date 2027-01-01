import { toRowBuffer } from "./assetConvert.ts";
import type { AzurePool, MssqlModule } from "./assetMssqlRows.ts";
import {
  AZURE_APPEND_CHUNK_SQL,
  AZURE_DELETE_TEMP_SQL,
  AZURE_FINALIZE_SQL,
  AZURE_INSERT_TEMP_SQL,
} from "./assetAzureSchema.ts";
import type { PassThrough } from "node:stream";

/** Mutable flags of an Azure stream upload. Azure 스트림 업로드의 가변 플래그. */
export interface AzureUploadState {
  aborted: boolean;
  initialized: boolean;
}

/** Inputs required to drain a temporary upload row. 임시 행 드레인에 필요한 정보. */
export interface AzureStreamDrain {
  passThrough: PassThrough;
  state: AzureUploadState;
  temporaryKey: string;
  key: string;
  contentType: string;
  chunkSize: number;
}

/** Fields committing a streamed temporary row. 스트리밍 임시 행 커밋 필드. */
export interface AzureTemporaryFinalize {
  pool: AzurePool;
  sql: MssqlModule;
  temporaryKey: string;
  key: string;
  contentType: string;
  totalSize: number;
}

/** Reports whether a stream upload was aborted. 스트림 업로드가 중단되었는지 반환한다. */
export function isUploadAborted(state: AzureUploadState): boolean {
  return state.aborted;
}

/** Inserts the zero-length temporary row for a stream upload. 스트림 업로드용 0길이 임시 행을 삽입한다. */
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

/** Appends a chunk to the temporary row and returns its size. 임시 행에 청크를 추가하고 크기를 반환한다. */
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

/** Commits the streamed temporary row under its final key. 스트리밍된 임시 행을 최종 키로 커밋한다. */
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

/** Drains an upload stream into the temporary row, then commits it. 업로드 스트림을 임시 행으로 드레인한 뒤 커밋한다. */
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
  const chunks: AsyncIterable<Buffer | Uint8Array | string> =
    request.passThrough;
  for await (const value of chunks) {
    if (isUploadAborted(request.state)) {
      throw new Error("Azure SQL asset upload aborted");
    }
    const incoming = toRowBuffer(value);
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

/** Removes the temporary row when an upload ends before committing. 업로드가 커밋 전에 종료되면 임시 행을 제거한다. */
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
