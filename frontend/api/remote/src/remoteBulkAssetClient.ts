import { Buffer } from "buffer";
import { z } from "zod";
import { parseJsonText } from "./jsonBody";
import type { NodeApiClient } from "./nodeApiClient";

export type NodeStorageBulkReadProgress = {
  completedFiles: number;
  totalFiles: number;
  currentFile: string | null;
  receivedBytes: number;
  totalBytes: bigint;
  assetListSource?: string;
};

export type NodeStorageBulkReadHandlers = {
  onFileStart: (name: string, size: bigint) => Promise<void> | void;
  onFileChunk: (name: string, chunk: Uint8Array) => Promise<void> | void;
  onFileEnd?: (name: string) => Promise<void> | void;
};

export type NodeStorageBulkWriteProgress = {
  uploadedBytes: number;
  totalBytes: number;
  percent: number;
};

/**
 * Subset of bulk-read options that may be served from the image cache.
 *
 * (KO) 이미지 캐시에서 제공할 수 있는 벌크 읽기 옵션의 부분 집합.
 */
interface BulkImageCacheOptions {
  thumbnail?: boolean;
  size?: "thumb" | "display" | "full";
  width?: number;
  height?: number;
}

/**
 * One file being reassembled from bulk-stream packets.
 *
 * (KO) 벌크 스트림 패킷으로 재조립 중인 파일 하나.
 */
interface BulkReceivingFile {
  name: string;
  expectedSize: bigint;
  receivedSize: number;
}

/**
 * Mutable state shared by the bulk-stream packet handlers.
 *
 * (KO) 벌크 스트림 패킷 핸들러가 공유하는 가변 상태.
 */
interface BulkStreamContext {
  handlers: NodeStorageBulkReadHandlers;
  assetListSource?: string;
  totalFiles: number;
  files: Map<number, BulkReceivingFile>;
  completedFiles: number;
  onProgress?: (progress: NodeStorageBulkReadProgress) => void;
}

const BULK_IMAGE_CACHE_NAME = "risu-node-bulk-images-v1";
const BULK_IMAGE_CACHE_MAX_ENTRIES = 256;
const bulkWriteErrorSchema = z.strictObject({ error: z.string().min(1) });

function writeUint64BE(
  target: Uint8Array,
  offset: number,
  value: number,
): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`Invalid unsigned 64-bit value: ${value}`);
  }

  const high = Math.floor(value / 0x1_0000_0000);
  const low = value >>> 0;
  const view = new DataView(
    target.buffer,
    target.byteOffset,
    target.byteLength,
  );
  view.setUint32(offset, high, false);
  view.setUint32(offset + 4, low, false);
}

function readUint64BE(source: Uint8Array, offset: number): bigint {
  const view = new DataView(
    source.buffer,
    source.byteOffset,
    source.byteLength,
  );
  const high = view.getUint32(offset, false);
  const low = view.getUint32(offset + 4, false);
  return (BigInt(high) << 32n) | BigInt(low);
}

function canUseBulkImageCache(): boolean {
  return typeof caches !== "undefined" && typeof Response !== "undefined";
}

function getBulkImageCacheUrl(
  key: string,
  options: BulkImageCacheOptions,
): string {
  const origin =
    typeof location !== "undefined" && location.origin
      ? location.origin
      : "http://localhost";
  const params = new URLSearchParams({
    path: Buffer.from(key, "utf8").toString("hex"),
    size: options.size ?? (options.thumbnail ? "thumb" : "full"),
    width: String(options.width ?? 0),
    height: String(options.height ?? 0),
  });
  return `${origin}/api/read-bulk-cache?${params.toString()}`;
}

/**
 * Returns the options when a bulk read is cacheable, otherwise `null`.
 *
 * (KO) 벌크 읽기가 캐시 가능하면 옵션을 반환하고, 그렇지 않으면 `null`을
 * 반환한다.
 */
function toCacheableBulkImageOptions(
  options?: BulkImageCacheOptions,
): BulkImageCacheOptions | null {
  if (
    options &&
    (options.thumbnail ||
      options.size === "thumb" ||
      options.size === "display" ||
      (options.width && options.height))
  ) {
    return options;
  }

  return null;
}

/**
 * Builds the binary body (headers, chunks, footers) for a bulk write.
 *
 * (KO) 벌크 쓰기용 이진 본문(헤더, 청크, 푸터)을 구성한다.
 */
function buildBulkWriteParts(
  items: ReadonlyMap<string, Uint8Array>,
): BlobPart[] {
  const parts: BlobPart[] = [];
  const chunkSize = 256 * 1024;
  let fileId = 0;

  for (const [name, data] of items) {
    const nameBuffer = Buffer.from(name, "utf8");
    const header = Buffer.alloc(1 + 4 + 4 + nameBuffer.length + 8);
    let offset = 0;

    header.writeUInt8(0x01, offset);
    offset += 1;
    header.writeUInt32BE(fileId, offset);
    offset += 4;
    header.writeUInt32BE(nameBuffer.length, offset);
    offset += 4;
    nameBuffer.copy(header, offset);
    offset += nameBuffer.length;
    writeUint64BE(header, offset, data.byteLength);
    parts.push(new Uint8Array(header));

    for (
      let dataOffset = 0;
      dataOffset < data.byteLength;
      dataOffset += chunkSize
    ) {
      const chunk = data.subarray(
        dataOffset,
        Math.min(dataOffset + chunkSize, data.byteLength),
      );
      const chunkHeader = Buffer.alloc(1 + 4 + 4);
      chunkHeader.writeUInt8(0x02, 0);
      chunkHeader.writeUInt32BE(fileId, 1);
      chunkHeader.writeUInt32BE(chunk.byteLength, 5);
      parts.push(new Uint8Array(chunkHeader));
      parts.push(new Uint8Array(chunk));
    }

    const end = Buffer.alloc(1 + 4);
    end.writeUInt8(0x03, 0);
    end.writeUInt32BE(fileId, 1);
    parts.push(new Uint8Array(end));
    fileId += 1;
  }

  return parts;
}

/**
 * Extracts a non-empty error message from a bulk write error body.
 *
 * (KO) 벌크 쓰기 에러 본문에서 비어 있지 않은 에러 메시지를 추출한다.
 */
function bulkWriteErrorMessage(value: unknown): string {
  const parsed = bulkWriteErrorSchema.safeParse(value);
  return parsed.success ? parsed.data.error : "";
}

/**
 * Builds the error for a failed bulk write, preferring server messages.
 *
 * (KO) 실패한 벌크 쓰기 에러를 구성하며, 서버 메시지를 우선한다.
 */
function bulkWriteError(request: XMLHttpRequest): Error {
  let message: string = bulkWriteErrorMessage(request.response);
  if (!message && request.responseText) {
    message = bulkWriteErrorMessage(parseJsonText(request.responseText));
  }

  return new Error(message || `setItems Error: ${request.status}`);
}

/**
 * Reports bulk-read progress through the optional progress callback.
 *
 * (KO) 선택적 진행률 콜백을 통해 벌크 읽기 진행률을 보고한다.
 */
function reportBulkProgress(
  context: BulkStreamContext,
  currentFile: string | null,
  receivedBytes: number,
  totalBytes: bigint,
): void {
  context.onProgress?.({
    completedFiles: context.completedFiles,
    totalFiles: context.totalFiles,
    currentFile,
    receivedBytes,
    totalBytes,
    assetListSource: context.assetListSource,
  });
}

/**
 * Handles a `0x01` (file start) packet; returns the next offset, or `null`
 * when the packet is incomplete.
 *
 * (KO) `0x01`(파일 시작) 패킷을 처리한다. 패킷이 불완전하면 다음 오프셋
 * 대신 `null`을 반환한다.
 */
async function handleStartPacket(
  context: BulkStreamContext,
  pending: Buffer,
  offset: number,
): Promise<number | null> {
  // Type(1) + File ID(4) + NameLength(4)
  if (pending.length - offset < 9) return null;

  const fileId = pending.readUInt32BE(offset + 1);
  const nameLength = pending.readUInt32BE(offset + 5);
  const packetLength = 1 + 4 + 4 + nameLength + 8;

  if (pending.length - offset < packetLength) return null;

  const nameStart = offset + 9;
  const nameEnd = nameStart + nameLength;

  const name = Buffer.from(
    pending.subarray(nameStart, nameEnd),
  ).toString("utf8");

  const expectedSize = readUint64BE(pending, nameEnd);

  context.files.set(fileId, {
    name,
    expectedSize,
    receivedSize: 0,
  });

  await context.handlers.onFileStart(name, expectedSize);

  reportBulkProgress(context, name, 0, expectedSize);

  return offset + packetLength;
}

/**
 * Handles a `0x02` (chunk) packet; returns the next offset, or `null` when
 * the packet is incomplete.
 *
 * (KO) `0x02`(청크) 패킷을 처리한다. 패킷이 불완전하면 다음 오프셋 대신
 * `null`을 반환한다.
 */
async function handleChunkPacket(
  context: BulkStreamContext,
  pending: Buffer,
  offset: number,
): Promise<number | null> {
  // Type(1) + File ID(4) + ChunkSize(4)
  if (pending.length - offset < 9) return null;

  const fileId = pending.readUInt32BE(offset + 1);
  const chunkSize = pending.readUInt32BE(offset + 5);
  const packetLength = 1 + 4 + 4 + chunkSize;

  if (pending.length - offset < packetLength) return null;

  const file = context.files.get(fileId);

  if (!file) {
    throw new Error(`Received chunk for unknown file ID: ${fileId}`);
  }

  const chunkStart = offset + 9;
  const chunk = pending.subarray(chunkStart, chunkStart + chunkSize);

  file.receivedSize += chunk.length;

  if (BigInt(file.receivedSize) > file.expectedSize) {
    throw new Error(`Received too much data for file: ${file.name}`);
  }

  await context.handlers.onFileChunk(file.name, chunk);

  reportBulkProgress(context, file.name, file.receivedSize, file.expectedSize);

  return offset + packetLength;
}

/**
 * Handles a `0x03` (file end) packet; returns the next offset, or `null`
 * when the packet is incomplete.
 *
 * (KO) `0x03`(파일 종료) 패킷을 처리한다. 패킷이 불완전하면 다음 오프셋
 * 대신 `null`을 반환한다.
 */
async function handleEndPacket(
  context: BulkStreamContext,
  pending: Buffer,
  offset: number,
): Promise<number | null> {
  // Type(1) + File ID(4)
  if (pending.length - offset < 5) return null;

  const fileId = pending.readUInt32BE(offset + 1);
  const file = context.files.get(fileId);

  if (!file) {
    throw new Error(
      `Received end packet for unknown file ID: ${fileId}`,
    );
  }

  if (BigInt(file.receivedSize) !== file.expectedSize) {
    throw new Error(
      `File size mismatch for ${file.name}: ` +
        `expected ${file.expectedSize}, received ${file.receivedSize}`,
    );
  }

  await context.handlers.onFileEnd?.(file.name);

  context.files.delete(fileId);
  context.completedFiles += 1;
  reportBulkProgress(context, null, 0, 0n);

  return offset + 5;
}

/**
 * Resolves the total file count from the response header, falling back to
 * the requested key count.
 *
 * (KO) 응답 헤더에서 전체 파일 수를 해석하며, 없으면 요청한 키 수로
 * 대체한다.
 */
function resolveTotalFiles(headerValue: string | null, fallback: number): number {
  const parsed = Number.parseInt(headerValue ?? "", 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * Builds the read-bulk URL and JSON request body for a bulk read.
 *
 * (KO) 벌크 읽기의 read-bulk URL과 JSON 요청 본문을 구성한다.
 */
function buildBulkReadRequest(
  filePaths: string[],
  options?: {
    thumbnail?: boolean;
    prefix?: string;
    size?: "thumb" | "display" | "full";
    width?: number;
    height?: number;
  },
): { url: string; body: string } {
  const { thumbnail, prefix, size, width, height } = options ?? {};
  const isThumb = thumbnail ?? false;
  const isDisplay = size === "display";
  const params: string[] = [];
  if (isThumb) params.push("thumb=1");
  if (isDisplay) params.push("size=display");
  if (width) params.push(`width=${width}`);
  if (height) params.push(`height=${height}`);
  const queryStr = params.length > 0 ? `?${params.join("&")}` : "";

  return {
    url: `/api/read-bulk${queryStr}`,
    body: JSON.stringify({
      ...(prefix ? { prefix } : { filePaths }),
      thumb: isThumb,
      size,
      width,
      height,
    }),
  };
}

/**
 * Consumes complete packets from `pending` until an incomplete packet or
 * the end of the buffer; returns the unconsumed offset.
 *
 * (KO) 불완전한 패킷이나 버퍼 끝까지 `pending`에서 완성된 패킷을
 * 소비하며, 소비되지 않은 오프셋을 반환한다.
 */
async function consumeBulkPackets(
  context: BulkStreamContext,
  pending: Buffer,
): Promise<number> {
  let offset = 0;
  while (offset < pending.length) {
    const type = pending.readUInt8(offset);
    let next: number | null;
    if (type === 0x01) {
      next = await handleStartPacket(context, pending, offset);
    } else if (type === 0x02) {
      next = await handleChunkPacket(context, pending, offset);
    } else if (type === 0x03) {
      next = await handleEndPacket(context, pending, offset);
    } else {
      throw new Error(`Unknown bulk packet type: ${type}`);
    }
    if (next === null) break;
    offset = next;
  }

  return offset;
}

/**
 * Verifies that the bulk stream ended cleanly with every file complete.
 *
 * (KO) 벌크 스트림이 모든 파일 완료와 함께 깨끗하게 끝났는지 검증한다.
 */
function verifyBulkStreamComplete(
  context: BulkStreamContext,
  totalFiles: number,
  pending: Buffer,
): void {
  if (pending.length !== 0) {
    throw new Error("Bulk response ended with an incomplete packet");
  }

  if (context.files.size !== 0) {
    throw new Error("Bulk response ended before all files were completed");
  }

  if (context.completedFiles !== totalFiles) {
    throw new Error(
      `Bulk response completed ${context.completedFiles} of ${totalFiles} files`,
    );
  }
}

export class RemoteBulkAssetClient {
  constructor(
    private readonly apiClient: NodeApiClient,
    private readonly getAuth: () => Promise<string>,
  ) {}

  private async openBulkImageCache(): Promise<Cache | null> {
    if (!canUseBulkImageCache()) return null;
    try {
      return await caches.open(BULK_IMAGE_CACHE_NAME);
    } catch {
      return null;
    }
  }

  private async trimBulkImageCache(cache: Cache): Promise<void> {
    try {
      const requests = await cache.keys();
      const excess = requests.length - BULK_IMAGE_CACHE_MAX_ENTRIES;
      if (excess <= 0) return;
      await Promise.all(
        requests.slice(0, excess).map((request) => cache.delete(request)),
      );
    } catch {
      // CacheStorage is only an optimization.
    }
  }

  async invalidateCache(keys: Iterable<string>): Promise<void> {
    const cache = await this.openBulkImageCache();
    if (!cache) return;
    const encodedKeys = new Set<string>();
    for (const key of keys) {
      encodedKeys.add(Buffer.from(key, "utf8").toString("hex"));
    }

    if (encodedKeys.size === 0) return;
    try {
      const requests = await cache.keys();
      await Promise.all(
        requests
          .filter((request) => {
            try {
              return encodedKeys.has(
                new URL(request.url).searchParams.get("path") ?? "",
              );
            } catch {
              return false;
            }
          })
          .map((request) => cache.delete(request)),
      );
    } catch {
      // A stale cache entry is preferable to failing a completed write.
    }
  }

  private async loadCachedItems(
    keys: string[],
    cache: Cache,
    cacheOptions: BulkImageCacheOptions,
  ): Promise<Map<string, Buffer>> {
    const results = new Map<string, Buffer>();
    await Promise.all(
      keys.map(async (key) => {
        try {
          const cached = await cache.match(
            getBulkImageCacheUrl(key, cacheOptions),
          );
          if (cached) {
            const data = Buffer.from(await cached.arrayBuffer());
            if (data.length > 0) {
              results.set(key, data);
            }
          }
        } catch {
          // Treat an unreadable entry as a miss and repair it from the server.
        }
      }),
    );

    return results;
  }

  async setItems(
    items: ReadonlyMap<string, Uint8Array>,
    onProgress?: (progress: NodeStorageBulkWriteProgress) => void,
  ): Promise<void> {
    const parts = buildBulkWriteParts(items);
    const body = new Blob(parts, { type: "application/x-risu-bulk" });
    const auth = await this.getAuth();

    await new Promise<void>((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.open("POST", this.apiClient.resolve("/api/write-bulk"));
      request.responseType = "json";
      request.setRequestHeader("content-type", body.type);
      request.setRequestHeader("risu-auth", auth);

      request.upload.onprogress = (event) => {
        const totalBytes = event.lengthComputable ? event.total : body.size;
        const percent =
          totalBytes === 0
            ? 100
            : Math.min(100, (event.loaded / totalBytes) * 100);
        onProgress?.({
          uploadedBytes: event.loaded,
          totalBytes,
          percent,
        });
      };
      request.onerror = () => reject(new Error("setItems network error"));
      request.onabort = () => reject(new Error("setItems request aborted"));
      request.onload = () => {
        if (request.status < 200 || request.status >= 300) {
          reject(bulkWriteError(request));
          return;
        }
        onProgress?.({
          uploadedBytes: body.size,
          totalBytes: body.size,
          percent: 100,
        });
        resolve();
      };

      request.send(body);
    });
    await this.invalidateCache(items.keys());
  }

  /**
   * Builds the bulk-read handlers that reassemble received files into
   * `results` and optionally warm the image cache.
   *
   * (KO) 수신한 파일을 `results`에 재조립하고 필요하면 이미지 캐시를
   *예열하는 벌크 읽기 핸들러를 구성한다.
   */
  private createReceiveHandlers(
    results: Map<string, Buffer>,
    receivingChunks: Map<string, Buffer[]>,
    cache: Cache | null,
    cacheOptions: BulkImageCacheOptions | null,
  ): {
    handlers: NodeStorageBulkReadHandlers;
    cacheWrites: Promise<void>[];
  } {
    const cacheWrites: Promise<void>[] = [];
    const handlers: NodeStorageBulkReadHandlers = {
      onFileStart: (name) => {
        receivingChunks.set(name, []);
      },
      onFileChunk: (name, chunk) => {
        const chunks = receivingChunks.get(name);
        if (!chunks) {
          throw new Error(`Received chunk before file start: ${name}`);
        }

        chunks.push(Buffer.from(chunk));
      },
      onFileEnd: (name) => {
        const chunks = receivingChunks.get(name);
        if (!chunks) {
          throw new Error(`Received file end before file start: ${name}`);
        }

        const data = Buffer.concat(chunks);
        results.set(name, data);
        receivingChunks.delete(name);
        if (cache && cacheOptions) {
          cacheWrites.push(
            cache
              .put(
                getBulkImageCacheUrl(name, cacheOptions),
                new Response(new Uint8Array(data), {
                  headers: { "content-type": "application/octet-stream" },
                }),
              )
              .catch(() => undefined),
          );
        }
      },
    };

    return { handlers, cacheWrites };
  }

  /**
   * Splits `keys` into cache hits (stored into `results`) and the keys that
   * still need a server fetch.
   *
   * (KO) `keys`를 캐시 적중(결과를 `results`에 저장)과 서버 조회가 필요한
   * 키로 나눈다.
   */
  private async partitionKeysByCache(
    keys: string[],
    results: Map<string, Buffer>,
    cache: Cache | null,
    cacheOptions: BulkImageCacheOptions | null,
  ): Promise<string[]> {
    if (!cache || !cacheOptions) return [...keys];

    const cachedItems = await this.loadCachedItems(keys, cache, cacheOptions);
    const missingKeys: string[] = [];
    for (const key of keys) {
      const cached = cachedItems.get(key);
      if (cached) {
        results.set(key, cached);
      } else {
        missingKeys.push(key);
      }
    }

    return missingKeys;
  }

  async getItems(
    keys: string[],
    onProgress?: (progress: NodeStorageBulkReadProgress) => void,
    options?: BulkImageCacheOptions,
  ): Promise<Map<string, Buffer>> {
    const results = new Map<string, Buffer>();
    const receivingChunks = new Map<string, Buffer[]>();

    const cacheOptions = toCacheableBulkImageOptions(options);
    const cache = cacheOptions ? await this.openBulkImageCache() : null;
    const missingKeys = await this.partitionKeysByCache(
      keys,
      results,
      cache,
      cacheOptions,
    );

    if (missingKeys.length === 0) return results;

    const { handlers, cacheWrites } = this.createReceiveHandlers(
      results,
      receivingChunks,
      cache,
      cacheOptions,
    );
    await this.streamItems(missingKeys, handlers, onProgress, options);

    if (cache && cacheWrites.length > 0) {
      await Promise.all(cacheWrites);
      await this.trimBulkImageCache(cache);
    }

    return results;
  }

  async streamItems(
    keys: string[],
    handlers: NodeStorageBulkReadHandlers,
    onProgress?: (progress: NodeStorageBulkReadProgress) => void,
    options?: {
      thumbnail?: boolean;
      prefix?: string;
      size?: "thumb" | "display" | "full";
      width?: number;
      height?: number;
    },
  ): Promise<void> {
    const filePaths = keys.map((key) =>
      Buffer.from(key, "utf8").toString("hex"),
    );
    const { url, body } = buildBulkReadRequest(filePaths, options);

    const response = await this.apiClient.request(url, {
      method: "POST",
      body,
      cache: "no-cache",
      headers: {
        "content-type": "application/json",
        "risu-auth": await this.getAuth(),
      },
    });

    if (!response.ok) throw new Error(`getItems Error: ${response.status}`);

    if (!response.body) {
      throw new Error("getItems Error: response body is missing");
    }

    const totalFiles = resolveTotalFiles(
      response.headers.get("x-risu-total-files"),
      keys.length,
    );
    const assetListSource =
      response.headers.get("x-risu-asset-list-source") ?? undefined;

    const context: BulkStreamContext = {
      handlers,
      assetListSource,
      totalFiles,
      files: new Map<number, BulkReceivingFile>(),
      completedFiles: 0,
      onProgress,
    };

    const reader = response.body.getReader();
    let pending = Buffer.alloc(0);

    reportBulkProgress(context, null, 0, 0n);

    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      pending = Buffer.concat([pending, Buffer.from(value)]);

      const offset = await consumeBulkPackets(context, pending);
      pending = Buffer.from(pending.subarray(offset));
    }

    verifyBulkStreamComplete(context, totalFiles, pending);
  }
}