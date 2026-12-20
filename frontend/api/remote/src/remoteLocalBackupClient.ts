import type {
  LocalBackupDatabaseStreamAppendInput,
  LocalBackupDatabaseStreamFinalizeResult,
  LocalBackupDatabaseStreamSession,
  LocalBackupExportJobCompletion,
  LocalBackupExportJobCreateInput,
  LocalBackupExportJobCreated,
  LocalBackupExportJobProgress,
  LocalBackupImportJobCompletion,
  LocalBackupImportJobCreated,
  LocalBackupImportJobProgress,
  LocalBackupImportUploadState,
} from "@risuai/backup-core/api";
import {
  validateLocalBackupDatabaseStreamFinalizeResult,
  validateLocalBackupDatabaseStreamSession,
  validateLocalBackupExportJobCompletion,
  validateLocalBackupExportJobCreated,
  validateLocalBackupExportJobProgress,
  validateLocalBackupImportJobCompletion,
  validateLocalBackupImportJobCreated,
  validateLocalBackupImportJobProgress,
  validateLocalBackupImportUploadState,
} from "@risuai/backup-core/api";
import { parseJsonObject } from "@risuai/protocol/jsonValue.ts";
import {
  errorBodyCode,
  errorBodyExpectedOffset,
  errorBodyMessage,
  readJsonBody,
} from "./jsonBody";
import type { NodeApiClient } from "./nodeApiClient";

// Keep resumable native/Tauri uploads at the server's bounded request limit.
// Browser File restores use the single streaming /file request instead, so
// they do not pay one HTTP round trip and one spool replay per chunk.
export const LOCAL_BACKUP_IMPORT_UPLOAD_CHUNK_SIZE = 8 * 1024 * 1024;
const LOCAL_BACKUP_IMPORT_REQUEST_ATTEMPTS = 3;

/**
 * Mutable counters and buffers shared by the import-stream pump.
 *
 * (KO) 임포트 스트림 펌프가 공유하는 가변 카운터와 버퍼.
 */
interface PumpCopyContext {
  buffer: Uint8Array;
  buffered: number;
  offset: number;
  chunkSize: number;
  totalBytes: number;
  flushChunk: (chunk: Uint8Array, offset: number) => Promise<number>;
}

/**
 * Copies `value` into the pump buffer, flushing full chunks through
 * `flushChunk`, and returns the updated buffered/offset counters.
 *
 * (KO) `value`를 펌프 버퍼에 복사하고 가득 찬 청크를 `flushChunk`로
 * 플러시하며, 갱신된 buffered/offset 카운터를 반환합니다.
 */
async function copyValueToPump(
  context: PumpCopyContext,
  value: Uint8Array,
): Promise<{ buffered: number; offset: number }> {
  if (
    context.offset + context.buffered + value.byteLength >
    context.totalBytes
  ) {
    throw new Error("Local backup source exceeded its declared size");
  }

  let { buffered, offset } = context;
  let sourceOffset = 0;
  while (sourceOffset < value.byteLength) {
    const copyLength = Math.min(
      context.chunkSize - buffered,
      value.byteLength - sourceOffset,
    );
    context.buffer.set(
      value.subarray(sourceOffset, sourceOffset + copyLength),
      buffered,
    );
    buffered += copyLength;
    sourceOffset += copyLength;
    if (buffered === context.chunkSize) {
      offset = await context.flushChunk(
        context.buffer.slice(0, buffered),
        offset,
      );
      buffered = 0;
    }
  }

  return { buffered, offset };
}

/**
 * Pumps a backup source stream into fixed-size chunks, invoking
 * `flushChunk` for every full chunk and returning the final offset.
 *
 * (KO) 백업 소스 스트림을 고정 크기 청크로 읽어 청크가 가득찰 때마다
 * `flushChunk`를 호출하고 최종 오프셋을 반환합니다.
 */
async function pumpImportSource(
  source: ReadableStream<Uint8Array>,
  chunkSize: number,
  totalBytes: number,
  flushChunk: (chunk: Uint8Array, offset: number) => Promise<number>,
): Promise<number> {
  const reader = source.getReader();
  const context: PumpCopyContext = {
    buffer: new Uint8Array(chunkSize),
    buffered: 0,
    offset: 0,
    chunkSize,
    totalBytes,
    flushChunk,
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value.byteLength) continue;
      const updated = await copyValueToPump(context, value);
      context.buffered = updated.buffered;
      context.offset = updated.offset;
    }
    if (context.buffered > 0) {
      context.offset = await flushChunk(
        context.buffer.slice(0, context.buffered),
        context.offset,
      );
    }
    return context.offset;
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

export class RemoteLocalBackupError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
    readonly expectedOffset?: number,
  ) {
    super(message);
    this.name = "RemoteLocalBackupError";
  }
}

export class RemoteLocalBackupClient {
  constructor(
    private readonly apiClient: NodeApiClient,
    private readonly getAuth: () => Promise<string>,
    private readonly clientId: string,
  ) {}

  private async authHeaders(): Promise<Record<string, string>> {
    return {
      "risu-auth": await this.getAuth(),
      "x-risu-client-id": this.clientId,
    };
  }

  private async retryImportRequest<T>(
    operation: () => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    let lastError: unknown;
    for (
      let attempt = 1;
      attempt <= LOCAL_BACKUP_IMPORT_REQUEST_ATTEMPTS;
      attempt++
    ) {
      try {
        return await operation();
      } catch (error) {
        lastError = error;
        if (signal?.aborted) throw error;
        const retryable =
          !(error instanceof RemoteLocalBackupError) ||
          error.status === 408 ||
          error.status === 429 ||
          error.status >= 500;
        if (!retryable || attempt === LOCAL_BACKUP_IMPORT_REQUEST_ATTEMPTS) {
          throw error;
        }
      }
    }

    throw lastError;
  }

  private async error(response: Response, fallback: string): Promise<never> {
    const body = await readJsonBody(response);
    throw new RemoteLocalBackupError(
      errorBodyMessage(body, `${fallback} (HTTP ${response.status})`),
      errorBodyCode(body, "local_backup_api_error"),
      response.status,
      errorBodyExpectedOffset(body),
    );
  }

  async createDatabaseStreamSession(
    signal?: AbortSignal,
  ): Promise<LocalBackupDatabaseStreamSession> {
    const response = await this.apiClient.request(
      "/api/local-backup/database-stream/sessions",
      {
        method: "POST",
        cache: "no-store",
        headers: await this.authHeaders(),
        signal,
      },
    );
    if (!response.ok) {
      return await this.error(
        response,
        "Could not create local backup database stream session",
      );
    }

    return validateLocalBackupDatabaseStreamSession(await response.json());
  }

  async appendDatabaseStreamRecords(
    id: string,
    input: LocalBackupDatabaseStreamAppendInput,
    signal?: AbortSignal,
  ): Promise<LocalBackupDatabaseStreamSession> {
    const response = await this.apiClient.request(
      `/api/local-backup/database-stream/sessions/${encodeURIComponent(id)}/records`,
      {
        method: "PUT",
        cache: "no-store",
        headers: {
          "content-type": "application/json",
          ...(await this.authHeaders()),
        },
        body: JSON.stringify(input),
        signal,
      },
    );
    if (!response.ok) {
      return await this.error(
        response,
        "Could not append local backup database records",
      );
    }

    return validateLocalBackupDatabaseStreamSession(await response.json());
  }

  async finalizeDatabaseStream(
    id: string,
    manifest: unknown,
    signal?: AbortSignal,
  ): Promise<LocalBackupDatabaseStreamFinalizeResult> {
    const response = await this.apiClient.request(
      `/api/local-backup/database-stream/sessions/${encodeURIComponent(id)}/finalize`,
      {
        method: "POST",
        cache: "no-store",
        headers: {
          "content-type": "application/json",
          ...(await this.authHeaders()),
        },
        body: JSON.stringify({ manifest }),
        signal,
      },
    );
    if (!response.ok) {
      return await this.error(
        response,
        "Could not finalize local backup database restore",
      );
    }

    return validateLocalBackupDatabaseStreamFinalizeResult(
      await response.json(),
    );
  }

  async cancelDatabaseStream(id: string): Promise<void> {
    const response = await this.apiClient.request(
      `/api/local-backup/database-stream/sessions/${encodeURIComponent(id)}`,
      {
        method: "DELETE",
        cache: "no-store",
        headers: await this.authHeaders(),
      },
    );
    if (!response.ok && response.status !== 404) {
      await this.error(response, "Could not cancel local backup restore");
    }
  }

  async createExportJob(
    input: LocalBackupExportJobCreateInput,
    signal?: AbortSignal,
  ): Promise<LocalBackupExportJobCreated> {
    const query = new URLSearchParams({
      mode: input.mode,
      pageSize: String(input.pageSize),
      fragmentRecords: String(input.fragmentRecords),
    });
    const response = await this.apiClient.request(
      `/api/local-backup/export/jobs?${query.toString()}`,
      {
        method: "POST",
        cache: "no-store",
        headers: await this.authHeaders(),
        signal,
      },
    );
    if (!response.ok) {
      return await this.error(response, "Could not create local backup export");
    }

    return validateLocalBackupExportJobCreated(await response.json());
  }

  async getExportProgress(
    id: string,
    signal?: AbortSignal,
  ): Promise<LocalBackupExportJobProgress> {
    const response = await this.apiClient.request(
      `/api/local-backup/export/jobs/${encodeURIComponent(id)}/progress`,
      {
        method: "GET",
        cache: "no-store",
        headers: await this.authHeaders(),
        signal,
      },
    );
    if (!response.ok) {
      return await this.error(
        response,
        "Could not read backup export progress",
      );
    }

    return validateLocalBackupExportJobProgress(await response.json());
  }

  async waitForExport(
    id: string,
    signal?: AbortSignal,
  ): Promise<LocalBackupExportJobCompletion> {
    const response = await this.apiClient.request(
      `/api/local-backup/export/jobs/${encodeURIComponent(id)}`,
      {
        method: "GET",
        cache: "no-store",
        headers: await this.authHeaders(),
        signal,
      },
    );
    if (!response.ok) {
      return await this.error(response, "Local backup export failed");
    }

    return validateLocalBackupExportJobCompletion(await response.json());
  }

  async createImportJob(
    signal?: AbortSignal,
  ): Promise<LocalBackupImportJobCreated> {
    const response = await this.apiClient.request(
      "/api/local-backup/import/jobs",
      {
        method: "POST",
        cache: "no-store",
        headers: await this.authHeaders(),
        signal,
      },
    );
    if (!response.ok) {
      return await this.error(response, "Could not create local backup import");
    }

    return validateLocalBackupImportJobCreated(await response.json());
  }

  async getImportProgress(
    id: string,
    signal?: AbortSignal,
  ): Promise<LocalBackupImportJobProgress> {
    const response = await this.apiClient.request(
      `/api/local-backup/import/jobs/${encodeURIComponent(id)}/progress`,
      {
        method: "GET",
        cache: "no-store",
        headers: await this.authHeaders(),
        signal,
      },
    );
    if (!response.ok) {
      return await this.error(
        response,
        "Could not read backup import progress",
      );
    }

    return validateLocalBackupImportJobProgress(await response.json());
  }

  async waitForImport(
    id: string,
    signal?: AbortSignal,
  ): Promise<LocalBackupImportJobCompletion> {
    const response = await this.apiClient.request(
      `/api/local-backup/import/jobs/${encodeURIComponent(id)}`,
      {
        method: "GET",
        cache: "no-store",
        headers: await this.authHeaders(),
        signal,
      },
    );
    if (!response.ok) {
      return await this.error(response, "Local backup import failed");
    }

    return validateLocalBackupImportJobCompletion(await response.json());
  }

  /**
   * Returns the URL and headers for single-request backup upload.
   * 단일 요청 백업 업로드에 필요한 URL과 헤더를 반환합니다.
   *
   * @param id - Import job identifier. 가져오기 작업 식별자입니다.
   * @param uploadToken - Upload token issued by `createImportJob`. `createImportJob`에서 발급한 업로드 토큰입니다.
   * @returns Upload URL and headers. 업로드 URL과 헤더입니다.
   */
  getDirectUploadTarget(
    id: string,
    uploadToken: string,
  ): { url: string; headers: Record<string, string> } {
    return {
      url: this.apiClient.resolve(
        `/api/local-backup/import/jobs/${encodeURIComponent(id)}/file`,
      ),
      headers: {
        "content-type": "application/octet-stream",
        "x-risu-backup-upload-token": uploadToken,
        "x-risu-client-id": this.clientId,
      },
    };
  }

  /**
   * Parses and validates the response from a direct backup upload.
   * 직접 백업 업로드 응답을 파싱하고 검증합니다.
   *
   * @param status - HTTP status code. HTTP 상태 코드입니다.
   * @param body - Response body text. 응답 본문 텍스트입니다.
   * @returns Validated import completion payload. 검증된 가져오기 완료 페이로드입니다.
   */
  parseImportCompletionResponse(
    status: number,
    body: string,
  ): LocalBackupImportJobCompletion {
    let parsed: unknown = null;
    if (body.trim()) {
      try {
        parsed = JSON.parse(body);
      } catch {
        parsed = null;
      }
    }
    if (status < 200 || status >= 300) {
      const record = parseJsonObject(parsed);
      const error = record?.error;
      const errorMessage =
        typeof error === "string"
          ? error
          : `Could not import local backup (${status})`;
      throw new Error(errorMessage);
    }
    return validateLocalBackupImportJobCompletion(parsed);
  }

  async uploadImportFile(
    id: string,
    file: Blob,
    uploadToken: string,
    signal?: AbortSignal,
  ): Promise<LocalBackupImportJobCompletion> {
    const response = await this.apiClient.request(
      `/api/local-backup/import/jobs/${encodeURIComponent(id)}/file`,
      {
        method: "PUT",
        cache: "no-store",
        headers: {
          "content-type": "application/octet-stream",
          "x-risu-backup-upload-token": uploadToken,
          "x-risu-client-id": this.clientId,
        },
        body: file,
        signal,
      },
    );
    if (!response.ok) {
      return await this.error(response, "Could not import local backup");
    }

    return validateLocalBackupImportJobCompletion(await response.json());
  }

  async appendImportChunk(
    id: string,
    offset: number,
    chunk: Uint8Array,
    options: { totalBytes: number; signal?: AbortSignal },
  ): Promise<LocalBackupImportUploadState> {
    const query = new URLSearchParams({
      offset: String(offset),
      totalBytes: String(options.totalBytes),
    });
    const response = await this.apiClient.request(
      `/api/local-backup/import/jobs/${encodeURIComponent(id)}/chunks?${query.toString()}`,
      {
        method: "PUT",
        cache: "no-store",
        headers: {
          "content-type": "application/octet-stream",
          ...(await this.authHeaders()),
        },
        body: new Uint8Array(chunk).buffer,
        signal: options.signal,
      },
    );
    if (!response.ok) {
      return await this.error(response, "Could not upload local backup chunk");
    }

    return validateLocalBackupImportUploadState(await response.json());
  }

  async finalizeImportUpload(
    id: string,
    signal?: AbortSignal,
  ): Promise<LocalBackupImportJobCompletion> {
    const response = await this.apiClient.request(
      `/api/local-backup/import/jobs/${encodeURIComponent(id)}/finalize-upload`,
      {
        method: "POST",
        cache: "no-store",
        headers: await this.authHeaders(),
        signal,
      },
    );
    if (!response.ok) {
      return await this.error(
        response,
        "Could not finalize local backup upload",
      );
    }

    return validateLocalBackupImportJobCompletion(await response.json());
  }

  async cancelImportJob(id: string, signal?: AbortSignal): Promise<void> {
    const response = await this.apiClient.request(
      `/api/local-backup/import/jobs/${encodeURIComponent(id)}`,
      {
        method: "DELETE",
        cache: "no-store",
        headers: await this.authHeaders(),
        signal,
      },
    );
    if (!response.ok && response.status !== 404) {
      await this.error(response, "Could not cancel local backup import");
    }
  }

  async uploadImportStream(
    id: string,
    source: ReadableStream<Uint8Array>,
    totalBytes: number,
    options: {
      signal?: AbortSignal;
      chunkSize?: number;
      onProgress?: (state: LocalBackupImportUploadState) => void;
    } = {},
  ): Promise<LocalBackupImportJobCompletion> {
    if (!Number.isSafeInteger(totalBytes) || totalBytes <= 0) {
      throw new TypeError(
        "Local backup upload size must be a positive safe integer",
      );
    }

    const chunkSize =
      options.chunkSize ?? LOCAL_BACKUP_IMPORT_UPLOAD_CHUNK_SIZE;
    if (!Number.isSafeInteger(chunkSize) || chunkSize <= 0) {
      throw new TypeError(
        "Local backup upload chunk size must be a positive safe integer",
      );
    }

    try {
      const offset = await pumpImportSource(
        source,
        chunkSize,
        totalBytes,
        async (chunk, chunkOffset) => {
          const state = await this.retryImportRequest(
            async () =>
              await this.appendImportChunk(id, chunkOffset, chunk, {
                totalBytes,
                signal: options.signal,
              }),
            options.signal,
          );
          options.onProgress?.(state);
          return state.receivedBytes;
        },
      );
      if (offset !== totalBytes) {
        throw new Error(
          `Local backup source ended early: ${offset} / ${totalBytes} bytes`,
        );
      }

      return await this.retryImportRequest(
        async () => await this.finalizeImportUpload(id, options.signal),
        options.signal,
      );
    } catch (error) {
      await this.cancelImportJob(id).catch(() => {});
      throw error;
    }
  }

  async openExportStream(id: string, signal?: AbortSignal): Promise<Response> {
    const response = await this.apiClient.request(
      `/api/local-backup/export/${encodeURIComponent(id)}`,
      {
        method: "GET",
        cache: "no-store",
        headers: await this.authHeaders(),
        signal,
      },
    );
    if (!response.ok) {
      return await this.error(response, "Local backup download failed");
    }

    return response;
  }

  async getExportDownloadUrl(id: string): Promise<string> {
    const auth = await this.getAuth();
    return this.apiClient.resolve(
      `/api/local-backup/export/${encodeURIComponent(id)}?auth=${encodeURIComponent(auth)}`,
    );
  }
}
