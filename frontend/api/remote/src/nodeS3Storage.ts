import { z } from "zod";
import type {
  AssetStorageTarget,
  NodeS3MigrationResult,
  NodeS3ProgressEvent,
  NodeS3RollbackResult,
  NodeS3ServerConfig,
  NodeS3ServerConfigUpdate,
  NodeS3Stats,
  NodeS3TestResult,
  NodeS3ThumbnailsResult,
  NodeStorageAssetDetails,
  NodeStorageSummary,
} from "@risuai/protocol/storageConfig.ts";
import {
  createSameOriginNodeApiClient,
  type NodeApiClient,
} from "./nodeApiClient";
import {
  errorBodyMessage,
  parseErrorBody,
  parseSchema,
  readJsonBody,
  readRequiredJsonBody,
} from "./jsonBody";
import { forEachNdjsonEvent } from "./ndjsonStream";
import {
  nodeS3ConfigResponseSchema,
  nodeS3MigrationResultSchema,
  nodeS3ProgressEventSchema,
  nodeS3RollbackResultSchema,
  nodeS3ServerConfigSchema,
  nodeS3StatsSchema,
  nodeS3TestResultSchema,
  nodeS3ThumbnailsResultSchema,
  nodeStorageAssetDetailsSchema,
  nodeStorageSummarySchema,
  deletedKeysResultSchema,
  cleanLocalFsResultSchema,
  resyncAssetCatalogResultSchema,
} from "./storageAdminSchemas";
export type {
  AssetStorageTarget,
  AssetStorageType,
  NodeS3MigrationResult,
  NodeS3ProgressEvent,
  NodeS3RollbackResult,
  NodeS3ServerConfig,
  NodeS3ServerConfigUpdate,
  NodeS3Stats,
  NodeS3TestResult,
  NodeS3ThumbnailsResult,
  NodeStorageAssetDetails,
  NodeStorageAssetItem,
  NodeStorageSummary,
} from "@risuai/protocol/storageConfig.ts";

const nodeS3ErrorEventSchema = z.strictObject({
  type: z.literal("error"),
  error: z.string().optional(),
});

type NodeS3ErrorEvent = z.infer<typeof nodeS3ErrorEventSchema>;

const nodeS3MigrationEventSchema = z.discriminatedUnion("type", [
  nodeS3ProgressEventSchema,
  nodeS3MigrationResultSchema.extend({
    type: z.literal("done"),
    errors: z.array(z.string()).default([]),
  }),
  nodeS3ErrorEventSchema,
]);

const nodeS3RollbackEventSchema = z.discriminatedUnion("type", [
  nodeS3ProgressEventSchema,
  nodeS3RollbackResultSchema.extend({
    type: z.literal("done"),
    errors: z.array(z.string()).default([]),
  }),
  nodeS3ErrorEventSchema,
]);

const nodeS3ThumbnailsEventSchema = z.discriminatedUnion("type", [
  nodeS3ProgressEventSchema,
  nodeS3ThumbnailsResultSchema.extend({
    type: z.literal("done"),
    errors: z.array(z.string()).default([]),
  }),
  nodeS3ErrorEventSchema,
]);

async function responseError(response: Response, fallback: string) {
  const body = await readJsonBody(response);
  return new Error(errorBodyMessage(body, `${fallback} (${response.status})`));
}

/**
 * Reads the `error` string of an NDJSON error event, with a fallback.
 *
 * NDJSON 에러 이벤트의 `error` 문자열을 대체 값과 함께 읽음.
 */
function ndjsonErrorText(event: NodeS3ErrorEvent, fallback: string): string {
  const error = event.error;
  if (typeof error === "string" && error) return error;
  return fallback;
}

/**
 * Returns the first non-empty string among the given optional strings, or an
 * empty string when none qualifies.
 *
 * 주어진 선택적 문자열 중 첫 번째 비어 있지 않은 문자열을 반환하며,
 * 조건에 맞는 값이 없으면 빈 문자열을 반환함.
 */
function firstNonEmptyString(...values: (string | undefined)[]): string {
  for (const value of values) {
    if (typeof value === "string" && value) return value;
  }
  return "";
}

export class NodeS3Storage {
  constructor(
    private readonly getAuth: () => Promise<string>,
    private readonly apiClient: NodeApiClient = createSameOriginNodeApiClient(),
  ) {}

  private async authHeaders() {
    return {
      "risu-auth": await this.getAuth(),
    };
  }

  async getServerConfig(): Promise<NodeS3ServerConfig> {
    const response = await this.apiClient.request("/api/s3-config", {
      method: "GET",
      cache: "no-cache",
      headers: await this.authHeaders(),
    });
    if (response.status < 200 || response.status >= 300) {
      throw await responseError(
        response,
        "S3 storage configuration load failed",
      );
    }

    return parseSchema(
      nodeS3ServerConfigSchema,
      await readRequiredJsonBody(response),
      "The storage server returned an invalid S3 configuration.",
    );
  }

  async configureServer(
    update: NodeS3ServerConfigUpdate,
  ): Promise<NodeS3ServerConfig> {
    const response = await this.apiClient.request("/api/s3-config", {
      method: "POST",
      body: JSON.stringify(update),
      headers: {
        "content-type": "application/json",
        ...(await this.authHeaders()),
      },
    });
    if (response.status < 200 || response.status >= 300) {
      throw await responseError(
        response,
        "S3 storage configuration update failed",
      );
    }

    const data = parseSchema(
      nodeS3ConfigResponseSchema,
      await readRequiredJsonBody(response),
      "The storage server returned an invalid S3 configuration.",
    );
    return data.config;
  }

  async testConnection(
    config: NodeS3ServerConfigUpdate,
  ): Promise<NodeS3TestResult> {
    const response = await this.apiClient.request("/api/s3-test", {
      method: "POST",
      body: JSON.stringify(config),
      headers: {
        "content-type": "application/json",
        ...(await this.authHeaders()),
      },
    });
    if (response.status < 200 || response.status >= 300) {
      const body = parseErrorBody(await readJsonBody(response));
      return {
        success: false,
        bucketExists: false,
        message:
          firstNonEmptyString(body?.message, body?.error) ||
          `Connection test failed (${response.status})`,
      };
    }
    return parseSchema(
      nodeS3TestResultSchema,
      await readRequiredJsonBody(response),
      "The storage server returned an invalid connection test result.",
    );
  }

  async getStats(): Promise<NodeS3Stats> {
    const response = await this.apiClient.request("/api/s3-stats", {
      method: "GET",
      cache: "no-cache",
      headers: await this.authHeaders(),
    });
    if (response.status < 200 || response.status >= 300) {
      throw await responseError(response, "Failed to fetch storage stats");
    }

    return parseSchema(
      nodeS3StatsSchema,
      await readRequiredJsonBody(response),
      "The storage server returned an invalid storage stats payload.",
    );
  }

  async migrateLocalToS3(
    onProgress?: (event: NodeS3ProgressEvent) => void,
  ): Promise<NodeS3MigrationResult> {
    const response = await this.apiClient.request("/api/s3-migrate", {
      method: "POST",
      headers: await this.authHeaders(),
    });
    if (response.status < 200 || response.status >= 300) {
      throw await responseError(response, "Local to S3 migration failed");
    }

    const reader = response.body?.getReader();
    if (!reader) {
      return parseSchema(
        nodeS3MigrationResultSchema,
        await readRequiredJsonBody(response),
        "The storage server returned an invalid migration result.",
      );
    }

    let finalResult: NodeS3MigrationResult = {
      total: 0,
      migrated: 0,
      skipped: 0,
      errors: [],
    };

    await forEachNdjsonEvent(reader, nodeS3MigrationEventSchema, (event) => {
      if (event.type === "progress") {
        onProgress?.(event);
      } else if (event.type === "done") {
        finalResult = {
          total: event.total,
          migrated: event.migrated,
          skipped: event.skipped,
          errors: event.errors,
        };
      } else {
        throw new Error(
          ndjsonErrorText(event, "Local to S3 migration failed"),
        );
      }
    });

    return finalResult;
  }

  async rollbackS3ToLocal(
    onProgress?: (event: NodeS3ProgressEvent) => void,
  ): Promise<NodeS3RollbackResult> {
    const response = await this.apiClient.request("/api/s3-rollback", {
      method: "POST",
      headers: await this.authHeaders(),
    });
    if (response.status < 200 || response.status >= 300) {
      throw await responseError(response, "S3 to local rollback failed");
    }

    const reader = response.body?.getReader();
    if (!reader) {
      return parseSchema(
        nodeS3RollbackResultSchema,
        await readRequiredJsonBody(response),
        "The storage server returned an invalid rollback result.",
      );
    }

    let finalResult: NodeS3RollbackResult = {
      total: 0,
      downloaded: 0,
      errors: [],
    };

    await forEachNdjsonEvent(reader, nodeS3RollbackEventSchema, (event) => {
      if (event.type === "progress") {
        onProgress?.(event);
      } else if (event.type === "done") {
        finalResult = {
          total: event.total,
          downloaded: event.downloaded,
          errors: event.errors,
        };
      } else {
        throw new Error(ndjsonErrorText(event, "S3 to local rollback failed"));
      }
    });

    return finalResult;
  }

  async generateMissingThumbnails(
    onProgress?: (event: NodeS3ProgressEvent) => void,
  ): Promise<NodeS3ThumbnailsResult> {
    const response = await this.apiClient.request(
      "/api/s3-generate-thumbnails",
      {
        method: "POST",
        headers: await this.authHeaders(),
      },
    );
    if (response.status < 200 || response.status >= 300) {
      throw await responseError(response, "S3 thumbnail generation failed");
    }

    const reader = response.body?.getReader();
    if (!reader) {
      return parseSchema(
        nodeS3ThumbnailsResultSchema,
        await readRequiredJsonBody(response),
        "The storage server returned an invalid thumbnails result.",
      );
    }

    let finalResult: NodeS3ThumbnailsResult = {
      total: 0,
      created: 0,
      skipped: 0,
      errors: [],
    };

    await forEachNdjsonEvent(reader, nodeS3ThumbnailsEventSchema, (event) => {
      if (event.type === "progress") {
        onProgress?.(event);
      } else if (event.type === "done") {
        finalResult = {
          total: event.total,
          created: event.created,
          skipped: event.skipped,
          errors: event.errors,
        };
      } else {
        throw new Error(
          ndjsonErrorText(event, "S3 thumbnail generation failed"),
        );
      }
    });

    return finalResult;
  }

  async getStorageSummary(): Promise<NodeStorageSummary> {
    const response = await this.apiClient.request("/api/storage-summary", {
      method: "GET",
      cache: "no-cache",
      headers: await this.authHeaders(),
    });
    if (response.status < 200 || response.status >= 300) {
      throw await responseError(response, "Failed to fetch storage summary");
    }

    return parseSchema(
      nodeStorageSummarySchema,
      await readRequiredJsonBody(response),
      "The storage server returned an invalid storage summary.",
    );
  }

  async getAssetDetails(
    target: AssetStorageTarget = "active",
  ): Promise<NodeStorageAssetDetails> {
    const url =
      target === "active"
        ? "/api/s3-asset-details"
        : `/api/s3-asset-details?target=${target}`;
    const response = await this.apiClient.request(url, {
      method: "GET",
      cache: "no-cache",
      headers: await this.authHeaders(),
    });
    if (response.status < 200 || response.status >= 300) {
      throw await responseError(response, "Failed to fetch asset details");
    }

    return parseSchema(
      nodeStorageAssetDetailsSchema,
      await readRequiredJsonBody(response),
      "The storage server returned an invalid asset details payload.",
    );
  }

  async deleteAssetKeys(
    keys: string[],
    target: AssetStorageTarget = "active",
  ): Promise<{ deleted: number }> {
    const response = await this.apiClient.request(
      "/api/storage-assets-delete",
      {
        method: "POST",
        body: JSON.stringify({ keys, target }),
        headers: {
          "content-type": "application/json",
          ...(await this.authHeaders()),
        },
      },
    );
    if (response.status < 200 || response.status >= 300) {
      throw await responseError(response, "Failed to delete assets");
    }

    return parseSchema(
      deletedKeysResultSchema,
      await readRequiredJsonBody(response),
      "The storage server returned an invalid delete result.",
    );
  }

  async cleanLocalFs(): Promise<{ deleted: number; freedBytes: number }> {
    const response = await this.apiClient.request("/api/storage-local-clean", {
      method: "POST",
      headers: await this.authHeaders(),
    });
    if (response.status < 200 || response.status >= 300) {
      throw await responseError(response, "Failed to clean local storage");
    }

    return parseSchema(
      cleanLocalFsResultSchema,
      await readRequiredJsonBody(response),
      "The storage server returned an invalid local clean result.",
    );
  }

  async resyncAssetCatalog(): Promise<{
    success: boolean;
    count: number;
    source: string;
  }> {
    const response = await this.apiClient.request("/api/asset-catalog/resync", {
      method: "POST",
      headers: await this.authHeaders(),
    });
    if (response.status < 200 || response.status >= 300) {
      throw await responseError(response, "Failed to resync asset catalog");
    }

    return parseSchema(
      resyncAssetCatalogResultSchema,
      await readRequiredJsonBody(response),
      "The storage server returned an invalid resync result.",
    );
  }
}