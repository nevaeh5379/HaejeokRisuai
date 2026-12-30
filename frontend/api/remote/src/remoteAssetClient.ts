import { z } from "zod";
import type { AssetStorageTarget } from "@risuai/protocol/storageConfig.ts";
import {
  parseErrorBody,
  parseJsonText,
  parseSchema,
  readJsonBody,
  readRequiredJsonBody,
} from "./jsonBody";
import type { NodeApiClient } from "./nodeApiClient";

const storageErrorBodySchema = z.strictObject({
  error: z.string().optional(),
  code: z.string().optional(),
  message: z.string().optional(),
  details: z.string().optional(),
});

const assetListResponseSchema = z.strictObject({
  error: z.string().optional(),
  content: z.array(z.string()).optional(),
});

export interface RemoteAssetReadOptions {
  thumbnail?: boolean;
  size?: "thumb" | "display" | "full";
  width?: number;
  height?: number;
  target?: AssetStorageTarget;
}

export interface RemoteAssetReadResult {
  data: Uint8Array;
  contentType: string;
}

export type RemoteAssetAuthProvider = () => Promise<string>;

function utf8ToHex(value: string): string {
  return Array.from(new TextEncoder().encode(value), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function readParams(options?: RemoteAssetReadOptions): URLSearchParams {
  const params = new URLSearchParams();
  if (!options) return params;
  if (options.thumbnail) params.set("thumb", "1");
  if (options.size) params.set("size", options.size);
  if (options.width) params.set("width", String(options.width));
  if (options.height) params.set("height", String(options.height));
  const { target } = options;
  if (target !== undefined && target !== "active") {
    params.set("target", target);
  }

  return params;
}

const MAX_STORAGE_ERROR_DETAIL_LENGTH = 2000;

function formatStorageValueSize(byteLength: number) {
  if (byteLength < 1024) return `${byteLength} bytes`;

  const units = ["KiB", "MiB", "GiB"];
  let size = byteLength;
  let unitIndex = -1;
  do {
    size /= 1024;
    unitIndex += 1;
  } while (size >= 1024 && unitIndex < units.length - 1);

  return `${byteLength} bytes (${size.toFixed(2)} ${units[unitIndex]})`;
}

/**
 * Serializes an unknown value for error messages, returning `undefined`
 * when serialization fails or yields no text.
 *
 * 에러 메시지용 직렬화로 미지 값을 변환하며, 직렬화에 실패하거나
 * 텍스트가 없으면 `undefined`를 반환함.
 */
function stringifyErrorValue(error: unknown): string | undefined {
  try {
    return JSON.stringify(error);
  } catch {
    return undefined;
  }
}

function formatUnknownError(error: unknown) {
  if (error instanceof Error) return error.message;

  if (typeof error === "string") return error;

  return stringifyErrorValue(error) ?? `${error}`;
}

function normalizeStorageErrorDetail(detail: string) {
  const normalized = detail
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s+/g, "\n")
    .trim();

  if (normalized.length <= MAX_STORAGE_ERROR_DETAIL_LENGTH) return normalized;

  return normalized.slice(0, MAX_STORAGE_ERROR_DETAIL_LENGTH) + "...";
}

async function getStorageResponseErrorDetail(response: Response) {
  let responseText: string;
  try {
    responseText = await response.text();
  } catch (error) {
    return `Could not read the server response: ${formatUnknownError(error)}`;
  }

  if (!responseText.trim()) return "";

  const parsedBody = storageErrorBodySchema.safeParse(
    parseJsonText(responseText),
  );
  if (parsedBody.success) {
    const { error, code, message, details } = parsedBody.data;
    const candidates = [error, code, message, details];
    const uniqueValues = candidates.filter(
      (value, index, all) =>
        value !== undefined && value !== "" && all.indexOf(value) === index,
    );
    if (uniqueValues.length > 0) {
      const formatted = uniqueValues.map((value) => formatUnknownError(value));
      return normalizeStorageErrorDetail(formatted.join(" | "));
    }
  }

  return normalizeStorageErrorDetail(responseText);
}

function getSetItemContext(key: string, byteLength: number) {
  return `Key: ${key}\nSize: ${formatStorageValueSize(byteLength)}`;
}

/**
 * Builds the request headers for a remote asset read request.
 *
 * 원격 에셋 읽기 요청의 헤더를 구성함.
 */
function buildReadHeaders(
  key: string,
  auth: string,
  options?: RemoteAssetReadOptions,
): Record<string, string> {
  const headers: Record<string, string> = {
    "file-path": utf8ToHex(key),
    "risu-auth": auth,
  };
  if (options?.thumbnail) headers["x-thumbnail"] = "true";
  const target = options?.target;
  if (target !== undefined && target !== "active") {
    headers["x-storage-target"] = target;
  }

  return headers;
}

export class RemoteAssetClient {
  constructor(
    readonly apiClient: NodeApiClient,
    private readonly getAuth: RemoteAssetAuthProvider,
  ) {}

  async getDirectUrl(
    key: string,
    options?: RemoteAssetReadOptions,
  ): Promise<string> {
    const params = readParams(options);
    params.set("path", utf8ToHex(key));
    params.set("auth", await this.getAuth());
    return this.apiClient.resolve(`/api/read?${params.toString()}`);
  }

  async setItem(key: string, value: Uint8Array): Promise<void> {
    const context = getSetItemContext(key, value.byteLength);
    let response: Response;
    try {
      response = await this.apiClient.request("/api/write", {
        method: "POST",
        body: new Uint8Array(value),
        headers: {
          "content-type": "application/octet-stream",
          "file-path": utf8ToHex(key),
          "risu-auth": await this.getAuth(),
        },
      });
    } catch (error) {
      throw new Error(
        `Node storage setItem request failed.\n${context}\nCause: ${formatUnknownError(error)}`,
        { cause: error },
      );
    }
    if (!response.ok) {
      const detail = await getStorageResponseErrorDetail(response);
      throw new Error(
        `Node storage setItem failed.\n${context}\nHTTP: ${response.status} ${response.statusText}` +
          (detail ? `\nServer: ${detail}` : ""),
      );
    }
    let body: z.infer<typeof storageErrorBodySchema>;
    try {
      body = parseSchema(
        storageErrorBodySchema,
        await readRequiredJsonBody(response),
        "The server returned an invalid write response.",
      );
    } catch (error) {
      throw new Error(
        `Node storage setItem received an invalid response.\n${context}\nCause: ${formatUnknownError(error)}`,
        { cause: error },
      );
    }
    const error = body.error;
    if (error) {
      throw new Error(
        `Node storage setItem failed.\n${context}\nServer: ${formatUnknownError(error)}`,
      );
    }
  }

  async getItemWithMetadata(
    key: string,
    options?: RemoteAssetReadOptions,
    cache: RequestCache = "no-cache",
  ): Promise<RemoteAssetReadResult | null> {
    const params = readParams(options);
    const query = params.size > 0 ? `?${params.toString()}` : "";
    const response = await this.apiClient.request(`/api/read${query}`, {
      method: "GET",
      cache,
      headers: buildReadHeaders(key, await this.getAuth(), options),
    });
    if (!response.ok) throw new Error(`getItem Error: ${response.status}`);
    const data = new Uint8Array(await response.arrayBuffer());
    if (data.byteLength === 0) return null;
    return {
      data,
      contentType:
        response.headers.get("content-type")?.split(";", 1)[0]?.trim() ||
        "application/octet-stream",
    };
  }

  async getItem(
    key: string,
    options?: RemoteAssetReadOptions,
  ): Promise<Uint8Array | null> {
    return (await this.getItemWithMetadata(key, options))?.data ?? null;
  }

  async getItemFromBrowserCache(
    key: string,
    options?: Pick<RemoteAssetReadOptions, "thumbnail" | "target">,
  ): Promise<Uint8Array | null> {
    try {
      return (
        (await this.getItemWithMetadata(key, options, "force-cache"))?.data ??
        null
      );
    } catch {
      return null;
    }
  }

  async keys(prefix = ""): Promise<string[]> {
    const search = prefix ? `?prefix=${encodeURIComponent(prefix)}` : "";
    const response = await this.apiClient.request(`/api/list${search}`, {
      method: "GET",
      headers: { "risu-auth": await this.getAuth() },
    });
    if (!response.ok) throw new Error(`listItem Error: ${response.status}`);
    const body = parseSchema(
      assetListResponseSchema,
      await readJsonBody(response),
      "The storage server returned an invalid asset list.",
    );
    if (body.error) throw new Error(body.error);
    return body.content ?? [];
  }

  async removeItem(key: string | string[]): Promise<void> {
    const value = Array.isArray(key) ? key.join("$$") : key;
    const response = await this.apiClient.request("/api/remove", {
      method: "GET",
      headers: {
        "file-path": utf8ToHex(value),
        "risu-auth": await this.getAuth(),
      },
    });
    if (!response.ok) throw new Error(`removeItem Error: ${response.status}`);
    const body = parseErrorBody(await readJsonBody(response));
    const error = body?.error;
    if (error) throw new Error(error);
  }
}
