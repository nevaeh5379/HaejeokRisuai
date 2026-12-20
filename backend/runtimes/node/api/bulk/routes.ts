import { Hono, type Context, type MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import * as fs from "fs/promises";
import { z } from "zod";
import { toServerError } from "../../http/serverError.ts";
import { Packet } from "../../http/packet.ts";
import { streamResponse, type ByteSink } from "../../http/streamResponse.ts";
import { requestChunks } from "../../http/requestStream.ts";
import { prefetchInOrder } from "../../util/bulkReadPrefetch.ts";
import { normalizeAuthHeader } from "../../http/headerValues.ts";
import type { AssetReadResult } from "../../serverTypes.ts";
import { parseJsonObject } from "../../../../../shared/protocol/jsonValue.ts";
import { objectProperty } from "../../../../../shared/protocol/objectProperty.ts";
import {
  BulkWriteAccumulator,
  type BulkAssetStorage,
} from "./bulkWriteProtocol.ts";

/** Dependencies the bulk asset routes reach through accessors. */
export interface BulkRouteDependencies {
  limiter: MiddlewareHandler;
  requireAuth: MiddlewareHandler;
  getStorage: () => BulkAssetStorage;
  resolveCatalogedAssetKeys: (
    storage: BulkAssetStorage,
    prefix: string,
  ) => Promise<{ keys: string[]; source: string }>;
  isHexPath: (value: unknown) => boolean;
  upsertAssetCatalogEntries: (entries: import("../../serverTypes.ts").AssetEntry[]) => Promise<void>;
  writeContentType: string;
  readPrefetchConcurrency: number;
  maxNameBytes: number;
  maxChunkBytes: number;
  maxFiles: number;
  maxOpenFiles: number;
  s3BulkUploadConcurrency: number;
  createProtocolError: (message: string) => Error;
}

interface ReadBulkBody {
  filePaths: unknown;
  prefix: unknown;
  thumb: unknown;
  size: unknown;
  width: unknown;
  height: unknown;
}

const assetReadResultSchema = z.custom<AssetReadResult>(
  (value) => Boolean(value) && typeof value === "object",
);
const prefetchEntrySchema = z.union([
  z.object({ item: z.string(), error: z.unknown() }),
  z.object({ item: z.string(), value: assetReadResultSchema }),
]);

function readBody(value: unknown): ReadBulkBody {
  const parsed = parseJsonObject(value);
  return {
    filePaths: parsed ? objectProperty(parsed, "filePaths") : undefined,
    prefix: parsed ? objectProperty(parsed, "prefix") : undefined,
    thumb: parsed ? objectProperty(parsed, "thumb") : undefined,
    size: parsed ? objectProperty(parsed, "size") : undefined,
    width: parsed ? objectProperty(parsed, "width") : undefined,
    height: parsed ? objectProperty(parsed, "height") : undefined,
  };
}

function defaultDimension(isDisplay: boolean, isThumb: boolean): number | undefined {
  if (isDisplay) return isThumb ? 768 : 512;
  return isThumb ? 128 : undefined;
}

function parseDimension(
  queryValue: string | undefined,
  bodyValue: unknown,
  isDisplay: boolean,
  isThumb: boolean,
): number | undefined {
  const raw = queryValue || (typeof bodyValue === "string" || typeof bodyValue === "number" ? String(bodyValue) : "");
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed !== 0 ? parsed : defaultDimension(isDisplay, isThumb);
}

interface ResolvedFilePaths {
  keys: string[];
  source: string;
}

async function resolveFilePaths(
  deps: BulkRouteDependencies,
  storage: BulkAssetStorage,
  body: ReadBulkBody,
  prefix: string,
): Promise<ResolvedFilePaths> {
  if (!prefix) {
    const raw = Array.isArray(body.filePaths) ? body.filePaths : [];
    return {
      keys: raw.flatMap((key) => (typeof key === "string" ? [key] : [])),
      source: "storage",
    };
  }
  const resolved =
    prefix === "assets/" && storage.type === "s3"
      ? await deps.resolveCatalogedAssetKeys(storage, prefix)
      : { keys: await storage.list(prefix), source: "storage" };
  return {
    keys: resolved.keys
      .filter((key) => typeof key === "string" && key.startsWith(prefix))
      .map((key) => Buffer.from(key, "utf8").toString("hex")),
    source: resolved.source,
  };
}

async function readAsset(
  storage: BulkAssetStorage,
  filePath: string,
  useThumb: boolean,
  thumbOptions: { width?: number; height?: number } | undefined,
): Promise<AssetReadResult> {
  if (useThumb && typeof storage.readThumbnail === "function") {
    return storage.readThumbnail(filePath, thumbOptions);
  }
  if (typeof storage.openReadStream === "function") {
    return storage.openReadStream(filePath);
  }
  return storage.read(filePath);
}

async function writeFilePath(
  sink: ByteSink,
  fileId: number,
  filePath: string,
): Promise<void> {
  const fileHandle = await fs.open(filePath, "r");
  try {
    const chunks: AsyncIterable<Buffer> = fileHandle.createReadStream({
      autoClose: false,
    });
    for await (const chunk of chunks) {
      await Packet.write(sink, Packet.createChunk(fileId, chunk));
    }
  } finally {
    await fileHandle.close();
  }
}

async function writeAssetStream(
  sink: ByteSink,
  fileId: number,
  stream: AsyncIterable<Uint8Array>,
): Promise<void> {
  for await (const chunk of stream) {
    await Packet.write(
      sink,
      Packet.createChunk(
        fileId,
        Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk),
      ),
    );
  }
}

async function writeAssetBuffer(
  sink: ByteSink,
  fileId: number,
  buffer: Buffer,
): Promise<void> {
  const chunkSize = 256 * 1024;
  for (let offset = 0; offset < buffer.length; offset += chunkSize) {
    const chunk = buffer.subarray(
      offset,
      Math.min(offset + chunkSize, buffer.length),
    );
    await Packet.write(sink, Packet.createChunk(fileId, chunk));
  }
}

async function writeAssetSource(
  sink: ByteSink,
  fileId: number,
  result: AssetReadResult,
): Promise<void> {
  if (result.filePath) await writeFilePath(sink, fileId, result.filePath);
  else if (result.stream) await writeAssetStream(sink, fileId, result.stream);
  else if (result.buffer) await writeAssetBuffer(sink, fileId, result.buffer);
  await Packet.write(sink, Packet.createEnd(fileId));
}

async function writeAssetResult(
  sink: ByteSink,
  fileId: number,
  filePath: string,
  result: AssetReadResult,
): Promise<void> {
  if (!result.exists) return;
  const name = Buffer.from(normalizeAuthHeader(filePath), "hex").toString("utf8");
  const totalSize =
    result.contentLength || (result.buffer ? result.buffer.length : 0);
  await Packet.write(sink, Packet.createHeader(fileId, name, totalSize));
  await writeAssetSource(sink, fileId, result);
}

interface ReadBulkOptions {
  prefix: string;
  useThumb: boolean;
  thumbOptions: { width?: number; height?: number } | undefined;
}

function readBulkOptions(c: Context, body: ReadBulkBody): ReadBulkOptions {
  const prefix =
    typeof body.prefix === "string" ? body.prefix.slice(0, 1024) : "";
  const isThumb =
    c.req.query("thumb") === "1" ||
    c.req.query("thumb") === "true" ||
    body.thumb === true ||
    c.req.header("x-thumbnail") === "true";
  const isDisplay =
    c.req.query("size") === "display" || body.size === "display";
  const reqWidth = parseDimension(
    c.req.query("width"),
    body.width,
    isDisplay,
    isThumb,
  );
  const reqHeight = parseDimension(
    c.req.query("height"),
    body.height,
    isDisplay,
    isThumb,
  );
  const useThumb = isThumb || isDisplay || Boolean(reqWidth && reqHeight);
  return {
    prefix,
    useThumb,
    thumbOptions: useThumb
      ? { width: reqWidth, height: reqHeight }
      : undefined,
  };
}

async function streamPrefetched(
  sink: ByteSink,
  prefetchedAssets: AsyncIterable<unknown>,
): Promise<void> {
  let fileId = 0;
  for await (const raw of prefetchedAssets) {
    const entry = prefetchEntrySchema.safeParse(raw);
    if (!entry.success) continue;
    if (!("value" in entry.data)) {
      console.error(
        "Error prefetching %s in read-bulk:",
        entry.data.item,
        entry.data.error,
      );
      continue;
    }
    try {
      await writeAssetResult(sink, fileId, entry.data.item, entry.data.value);
      fileId += 1;
    } catch (error) {
      console.error(
        "Error reading %s in read-bulk:",
        entry.data.item,
        error,
      );
    }
  }
}

async function handleReadBulk(
  deps: BulkRouteDependencies,
  c: Context,
): Promise<Response> {
  const body = readBody(await c.req.json<unknown>().catch(() => undefined));
  const options = readBulkOptions(c, body);
  if (!Array.isArray(body.filePaths) && !options.prefix) {
    return c.json(
      { error: "filePaths isn't an array and prefix is missing." },
      400,
    );
  }
  const storage = deps.getStorage();
  const resolvedPaths = await resolveFilePaths(
    deps,
    storage,
    body,
    options.prefix,
  );
  const responseHeaders = new Headers({
    "Content-Type": "application/octet-stream",
    "Access-Control-Expose-Headers":
      "x-risu-total-files, x-risu-asset-list-source",
  });
  if (options.prefix) {
    responseHeaders.set(
      "x-risu-asset-list-source",
      resolvedPaths.source,
    );
  }
  responseHeaders.set(
    "x-risu-total-files",
    String(resolvedPaths.keys.length),
  );
  const prefetchedAssets = prefetchInOrder(
    resolvedPaths.keys.filter(deps.isHexPath),
    (filePath: string) =>
      readAsset(storage, filePath, options.useThumb, options.thumbOptions),
    deps.readPrefetchConcurrency,
  );
  return streamResponse(
    (sink) => streamPrefetched(sink, prefetchedAssets),
    { headers: responseHeaders },
  );
}

function jsonStatus(status: number): ContentfulStatusCode {
  if (status === 400) return 400;
  if (status === 401) return 401;
  if (status === 403) return 403;
  if (status === 404) return 404;
  if (status === 409) return 409;
  if (status === 413) return 413;
  if (status === 415) return 415;
  if (status === 429) return 429;
  return 500;
}

function logWriteFailure(
  deps: BulkRouteDependencies,
  accumulator: BulkWriteAccumulator,
  c: Context,
  error: unknown,
): void {
  console.error(
    "[Server] write-bulk failed:",
    toServerError(error).stack,
  );
  console.error("[Server] write-bulk diagnostics:", JSON.stringify({
    failureOffset: accumulator.diagnosticOffset,
    pendingLength: accumulator.pendingLength,
    fileCount: accumulator.writtenFileCount,
    openFiles: accumulator.openFileCount,
    contentLength: c.req.header("content-length") ?? null,
    totalReceived: accumulator.diagnosticTotalReceived,
    bodyPrefixHex: accumulator.diagnosticBodyPrefix?.toString("hex") ?? null,
  }));
}

async function handleWriteBulk(
  deps: BulkRouteDependencies,
  c: Context,
): Promise<Response> {
  const contentType = c.req.header("content-type") ?? "";
  if (
    contentType.split(";")[0].trim().toLowerCase() !==
    deps.writeContentType.toLowerCase()
  ) {
    return c.json(
      { error: `Content-Type must be ${deps.writeContentType}` },
      415,
    );
  }
  const accumulator = new BulkWriteAccumulator({
    storage: deps.getStorage(),
    maxNameBytes: deps.maxNameBytes,
    maxChunkBytes: deps.maxChunkBytes,
    maxFiles: deps.maxFiles,
    maxOpenFiles: deps.maxOpenFiles,
    s3BulkUploadConcurrency: deps.s3BulkUploadConcurrency,
    createProtocolError: deps.createProtocolError,
    upsertAssetCatalogEntries: deps.upsertAssetCatalogEntries,
  });
  try {
    for await (const chunk of requestChunks(c.req.raw)) {
      await accumulator.consume(chunk);
    }
    const written = await accumulator.finish();
    return c.json({ success: true, written });
  } catch (error) {
    logWriteFailure(deps, accumulator, c, error);
    await accumulator.cleanup();
    const failure = toServerError(error);
    if (failure.statusCode) {
      return c.json(
        { error: failure.message },
        jsonStatus(failure.statusCode),
      );
    }
    throw error;
  }
}

/** Builds the bulk asset read and write routes. 벌크 자산 라우트를 만듭니다. */
export function createBulkRoutes(deps: BulkRouteDependencies) {
  const app = new Hono();
  app.post(
    "/read-bulk",
    deps.limiter,
    deps.requireAuth,
    (c) => handleReadBulk(deps, c),
  );
  app.post(
    "/write-bulk",
    deps.limiter,
    deps.requireAuth,
    (c) => handleWriteBulk(deps, c),
  );
  return app;
}

export type BulkRoutes = ReturnType<typeof createBulkRoutes>;
