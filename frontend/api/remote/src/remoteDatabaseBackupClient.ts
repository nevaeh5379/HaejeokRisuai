import { type JsonObject, type JsonValue } from "@risuai/protocol/json.ts";
import { parseJsonObject } from "@risuai/protocol/jsonValue.ts";
import type { DbVendor } from "@risuai/protocol/storageConfig.ts";
import type {
  NodeBackupConfig,
  NodeBackupConfigUpdate,
  NodeBackupProgressEvent,
  NodeBackupFullSyncResult,
} from "@risuai/protocol/databaseApi.ts";
import type { NodeApiClient } from "./nodeApiClient";
import {
  errorBodyMessage,
  parseSchema,
  readJsonBody,
  readRequiredJsonBody,
} from "./jsonBody";
import { forEachNdjsonEvent } from "./ndjsonStream";
import {
  dbConnectionTestResultSchema,
  nodeBackupConfigSchema,
  nodeBackupFullSyncResultSchema,
} from "./storageAdminSchemas";

/**
 * Narrows a JSON value to an optional string field.
 *
 * (KO) JSON 값을 선택적 문자열 필드로 좁힙니다.
 */
function optionalString(value: JsonValue | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * Narrows a JSON value to an optional number field.
 *
 * (KO) JSON 값을 선택적 숫자 필드로 좁힙니다.
 */
function optionalNumber(value: JsonValue | undefined): number | undefined {
  return typeof value === "number" ? value : undefined;
}

/**
 * Converts a parsed NDJSON event into a typed {@link NodeBackupProgressEvent},
 * keeping unknown extra keys from the server.
 *
 * (KO) 파싱된 NDJSON 이벤트를 타입이 지정된 {@link NodeBackupProgressEvent}로
 * 변환하며, 서버의 알려지지 않은 추가 키는 그대로 유지합니다.
 */
function toBackupProgressEvent(event: JsonObject): NodeBackupProgressEvent {
  const type = event.type;
  return {
    ...event,
    type:
      type === "progress" || type === "done" || type === "error"
        ? type
        : undefined,
    stage: optionalString(event.stage),
    message: optionalString(event.message),
    percentage: optionalNumber(event.percentage),
    current: optionalNumber(event.current),
    total: optionalNumber(event.total),
    settingsCount: optionalNumber(event.settingsCount),
    charactersCount: optionalNumber(event.charactersCount),
    chatsCount: optionalNumber(event.chatsCount),
    messagesCount: optionalNumber(event.messagesCount),
    lastFullSyncAt: optionalString(event.lastFullSyncAt),
    error: optionalString(event.error),
  };
}

/**
 * Builds a {@link NodeBackupFullSyncResult} from a parsed NDJSON `done`
 * event, defaulting `success` to true when the server omits it.
 *
 * (KO) 파싱된 NDJSON `done` 이벤트로부터 {@link NodeBackupFullSyncResult}를
 * 생성하며, 서버가 `success`를 생략하면 true로 기본값을 정합니다.
 */
function toFullSyncResult(
  event: JsonObject,
  message: string,
): NodeBackupFullSyncResult {
  const done = parseSchema(nodeBackupFullSyncResultSchema, event, message);
  return {
    success: done.success !== false,
    lastFullSyncAt: done.lastFullSyncAt,
    settingsCount: done.settingsCount,
    charactersCount: done.charactersCount,
    chatsCount: done.chatsCount,
    messagesCount: done.messagesCount,
    revision: done.revision,
    changed: done.changed,
  };
}

export class RemoteDatabaseBackupClient {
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

  private async jsonBody(payload: unknown): Promise<{
    body: BodyInit;
    contentEncoding?: string;
  }> {
    const json = JSON.stringify(payload);
    if (json.length < 64 * 1024 || typeof CompressionStream === "undefined") {
      return { body: json };
    }

    const compressed = new Blob([json])
      .stream()
      .pipeThrough(new CompressionStream("gzip"));
    return {
      body: await new Response(compressed).arrayBuffer(),
      contentEncoding: "gzip",
    };
  }

  private async error(response: Response, fallback: string): Promise<Error> {
    const body = await readJsonBody(response);
    return new Error(errorBodyMessage(body, `${fallback} (${response.status})`));
  }

  async getStatus(): Promise<NodeBackupConfig> {
    const response = await this.apiClient.request("/api/db-backup", {
      method: "GET",
      cache: "no-cache",
      headers: await this.authHeaders(),
    });
    if (response.status < 200 || response.status >= 300) {
      throw await this.error(response, "Backup database status load failed");
    }

    return parseSchema(
      nodeBackupConfigSchema,
      await readRequiredJsonBody(response),
      "The backup server returned an invalid backup configuration.",
    );
  }

  async testConnection(
    vendor: DbVendor,
    params: JsonObject,
  ): Promise<{ success: boolean; error?: string }> {
    const encoded = await this.jsonBody({ vendor, params });
    const response = await this.apiClient.request("/api/db-backup/test", {
      method: "POST",
      body: encoded.body,
      headers: {
        "content-type": "application/json",
        ...(encoded.contentEncoding
          ? { "content-encoding": encoded.contentEncoding }
          : {}),
        ...(await this.authHeaders()),
      },
    });
    if (response.status < 200 || response.status >= 300) {
      throw await this.error(
        response,
        "Backup database connection test failed",
      );
    }

    return parseSchema(
      dbConnectionTestResultSchema,
      await readRequiredJsonBody(response),
      "The backup server returned an invalid connection test result.",
    );
  }

  async configure(update: NodeBackupConfigUpdate): Promise<NodeBackupConfig> {
    const encoded = await this.jsonBody(update);
    const response = await this.apiClient.request("/api/db-backup", {
      method: "POST",
      body: encoded.body,
      headers: {
        "content-type": "application/json",
        ...(encoded.contentEncoding
          ? { "content-encoding": encoded.contentEncoding }
          : {}),
        ...(await this.authHeaders()),
      },
    });
    if (response.status < 200 || response.status >= 300) {
      throw await this.error(response, "Backup database configuration failed");
    }

    return parseSchema(
      nodeBackupConfigSchema,
      await readRequiredJsonBody(response),
      "The backup server returned an invalid backup configuration.",
    );
  }

  private async runStreamingOperation(
    endpoint: string,
    fallback: string,
    onProgress?: (event: NodeBackupProgressEvent) => void,
  ): Promise<NodeBackupFullSyncResult> {
    const response = await this.apiClient.request(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(await this.authHeaders()),
      },
    });
    if (response.status < 200 || response.status >= 300) {
      const body = await readJsonBody(response);
      throw new Error(errorBodyMessage(body, fallback));
    }
    const reader = response.body?.getReader();
    if (!reader) {
      const body = parseJsonObject(await readRequiredJsonBody(response));
      if (!body) throw new Error(fallback);
      return toFullSyncResult(body, fallback);
    }

    let finalResult: NodeBackupFullSyncResult = { success: true };
    await forEachNdjsonEvent(reader, (event) => {
      if (event.type === "progress") {
        onProgress?.(toBackupProgressEvent(event));
      } else if (event.type === "done") {
        finalResult = toFullSyncResult(event, fallback);
      } else if (event.type === "error") {
        const error = event.error;
        throw new Error(
          typeof error === "string" && error ? error : fallback,
        );
      }
    });
    return finalResult;
  }

  async resync(
    onProgress?: (event: NodeBackupProgressEvent) => void,
  ): Promise<NodeBackupFullSyncResult> {
    return await this.runStreamingOperation(
      "/api/db-backup/resync",
      "Backup full sync failed",
      onProgress,
    );
  }

  async restore(
    onProgress?: (event: NodeBackupProgressEvent) => void,
  ): Promise<NodeBackupFullSyncResult> {
    return await this.runStreamingOperation(
      "/api/db-backup/restore",
      "Backup restore failed",
      onProgress,
    );
  }

  async remove(): Promise<NodeBackupConfig> {
    const response = await this.apiClient.request("/api/db-backup", {
      method: "DELETE",
      headers: await this.authHeaders(),
    });
    if (response.status < 200 || response.status >= 300) {
      throw await this.error(response, "Backup database removal failed");
    }

    return parseSchema(
      nodeBackupConfigSchema,
      await readRequiredJsonBody(response),
      "The backup server returned an invalid backup configuration.",
    );
  }
}