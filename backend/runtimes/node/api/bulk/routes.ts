import { Hono, type MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import * as fs from "fs/promises";
import { once } from "events";
import { toServerError } from "../../http/serverError.ts";
import { Packet } from "../../http/packet.ts";
import { streamResponse } from "../../http/streamResponse.ts";
import { requestChunks } from "../../http/requestStream.ts";
import { prefetchInOrder } from "../../util/bulkReadPrefetch.ts";
import { normalizeAuthHeader } from "../../http/headerValues.ts";
import type {
  AssetEntry,
  LegacyObject,
  ServerError,
} from "../../serverTypes.ts";

/**
 * Dependencies the bulk asset routes reach through accessors. The storage,
 * catalog helpers, and protocol constants stay on the server side; the
 * module keeps the binary framing and streaming loop verbatim.
 * 벌크 자산 라우트가 접근기를 통해 도달하는 의존성입니다. 저장소, 카탈로그
 * 헬퍼, 프로토콜 상수는 서버 측에 남고, 모듈은 이진 프레이밍과 스트리밍
 * 루프를 그대로 유지합니다.
 */
export interface BulkRouteDependencies {
  /** Per-route rate limiter. 라우트 단위 속도 제한기입니다. */
  limiter: MiddlewareHandler;
  /** Per-route authentication middleware. 라우트 단위 인증 미들웨어입니다. */
  requireAuth: MiddlewareHandler;
  /** Active asset storage. 활성 자산 저장소입니다. */
  getStorage: () => LegacyObject;
  /** Catalog-resolved keys for one prefix. 한 접두사에 대해 카탈로그로
   * 확인된 키입니다. */
  resolveCatalogedAssetKeys: (
    storage: LegacyObject,
    prefix: string,
  ) => Promise<{ keys: string[]; source: string }>;
  /** Whether one path looks like a hex key. 하나의 경로가 hex 키 형태로
   * 보이는지 여부입니다. */
  isHexPath: (value: unknown) => boolean;
  /** Persists completed catalog entries. 완료된 카탈로그 엔트리를
   * 영속화합니다. */
  upsertAssetCatalogEntries: (entries: AssetEntry[]) => Promise<void>;
  /** Content type of the bulk write protocol. 벌크 쓰기 프로토콜의
   * content-type입니다. */
  writeContentType: string;
  /** Prefetch concurrency for bulk reads. 벌크 읽기의(prefetch) 병행도입니다. */
  readPrefetchConcurrency: number;
  /** Maximum bulk file name bytes. 벌크 파일 이름의 최대 바이트 수입니다. */
  maxNameBytes: number;
  /** Maximum bulk chunk bytes. 벌크 청크의 최대 바이트 수입니다. */
  maxChunkBytes: number;
  /** Maximum files per bulk request. 요청당 최대 벌크 파일 수입니다. */
  maxFiles: number;
  /** Maximum simultaneously open files. 동시에 열 수 있는 최대 파일 수입니다. */
  maxOpenFiles: number;
  /** S3 bulk upload concurrency. S3 벌크 업로드 병행도입니다. */
  s3BulkUploadConcurrency: number;
  /** Builds a 400-status protocol error. 400 상태의 프로토콜 에러를
   * 만듭니다. */
  createProtocolError: (message: string) => Error;
}

/**
 * Builds the bulk asset routes (read-bulk and write-bulk). Both use the
 * custom binary packet protocol over Web request/response streams.
 * 벌크 자산 라우트(read-bulk와 write-bulk)를 만듭니다. 둘 모두 Web
 * 요청/응답 스트림 위에서 커스텀 이진 패킷 프로토콜을 사용합니다.
 *
 * @param deps - Middleware, storage, and protocol accessors. 미들웨어,
 *   저장소, 프로토콜 접근기입니다.
 * @returns The route app to mount under `/api`. `/api` 아래에 마운트할 라우트
 *   앱입니다.
 */
export function createBulkRoutes(deps: BulkRouteDependencies) {
  const app = new Hono();

  app.post("/read-bulk", deps.limiter, deps.requireAuth, async (c) => {
    const body = (await c.req.json().catch(() => undefined)) as
      LegacyObject | undefined;
    let filePaths = body?.filePaths;
    const prefix =
      typeof body?.prefix === "string" ? body.prefix.slice(0, 1024) : "";
    const isThumb =
      c.req.query("thumb") === "1" ||
      c.req.query("thumb") === "true" ||
      body?.thumb === true ||
      c.req.header("x-thumbnail") === "true";
    const isDisplay =
      c.req.query("size") === "display" || body?.size === "display";
    const reqWidth =
      parseInt(c.req.query("width") || body?.width) ||
      (isDisplay ? 512 : isThumb ? 128 : undefined);
    const reqHeight =
      parseInt(c.req.query("height") || body?.height) ||
      (isDisplay ? 768 : isThumb ? 128 : undefined);
    const useThumb = isThumb || isDisplay || Boolean(reqWidth && reqHeight);
    const thumbOptions = useThumb
      ? { width: reqWidth, height: reqHeight }
      : undefined;

    if (!Array.isArray(filePaths) && !prefix) {
      return c.json(
        { error: "filePaths isn't an array and prefix is missing." },
        400,
      );
    }
    const storage = deps.getStorage();
    const responseHeaders = new Headers({
      "Content-Type": "application/octet-stream",
      "Access-Control-Expose-Headers":
        "x-risu-total-files, x-risu-asset-list-source",
    });
    if (prefix) {
      const resolved =
        prefix === "assets/" && storage.type === "s3"
          ? await deps.resolveCatalogedAssetKeys(storage, prefix)
          : { keys: await storage.list(prefix), source: "storage" };
      responseHeaders.set("x-risu-asset-list-source", resolved.source);
      filePaths = resolved.keys
        .filter(
          (key: string) => typeof key === "string" && key.startsWith(prefix),
        )
        .map((key: string) => Buffer.from(key, "utf8").toString("hex"));
    }
    responseHeaders.set("x-risu-total-files", String(filePaths.length));

    const validFilePaths = filePaths.filter(deps.isHexPath);
    const prefetchedAssets = prefetchInOrder(
      validFilePaths,
      async (filePath: string) =>
        useThumb && typeof storage.readThumbnail === "function"
          ? await storage.readThumbnail(filePath, thumbOptions)
          : typeof storage.openReadStream === "function"
            ? await storage.openReadStream(filePath)
            : await storage.read(filePath),
      deps.readPrefetchConcurrency,
    );

    return streamResponse(
      async (sink) => {
        let fileId = 0;
        for await (const prefetched of prefetchedAssets) {
          const filePath = prefetched.item;
          if ("error" in prefetched) {
            console.error(
              "Error prefetching %s in read-bulk:",
              filePath,
              prefetched.error,
            );
            continue;
          }
          try {
            const result = prefetched.value;
            if (!result.exists) continue;
            const name = Buffer.from(
              normalizeAuthHeader(filePath),
              "hex",
            ).toString("utf8");
            const totalSize =
              result.contentLength ||
              (result.buffer ? result.buffer.length : 0);
            await Packet.write(
              sink,
              Packet.createHeader(fileId, name, totalSize),
            );

            if (result.filePath) {
              const fileHandle = await fs.open(result.filePath, "r");
              try {
                const stream = fileHandle.createReadStream({
                  autoClose: false,
                });
                for await (const chunk of stream) {
                  await Packet.write(sink, Packet.createChunk(fileId, chunk));
                }
              } finally {
                await fileHandle.close();
              }
            } else if (result.stream) {
              for await (const chunk of result.stream) {
                await Packet.write(
                  sink,
                  Packet.createChunk(
                    fileId,
                    Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk),
                  ),
                );
              }
            } else if (result.buffer) {
              const chunkSize = 256 * 1024;
              for (
                let offset = 0;
                offset < result.buffer.length;
                offset += chunkSize
              ) {
                const chunk = result.buffer.subarray(
                  offset,
                  Math.min(offset + chunkSize, result.buffer.length),
                );
                await Packet.write(sink, Packet.createChunk(fileId, chunk));
              }
            }
            await Packet.write(sink, Packet.createEnd(fileId));
            fileId += 1;
          } catch (error) {
            console.error("Error reading %s in read-bulk:", filePath, error);
          }
        }
      },
      { headers: responseHeaders },
    );
  });

  app.post("/write-bulk", deps.limiter, deps.requireAuth, async (c) => {
    const contentType = c.req.header("content-type") ?? "";
    if (
      contentType.split(";")[0].trim().toLowerCase() !==
      deps.writeContentType.toLowerCase()
    ) {
      return c.json(
        {
          error: `Content-Type must be ${deps.writeContentType}`,
        },
        415,
      );
    }

    const storage = deps.getStorage();
    const receivingFiles = new Map();
    const targetPaths = new Set();
    let pending = Buffer.alloc(0);
    let activeChunk = null;
    let fileCount = 0;
    const completedCatalogEntries: AssetEntry[] = [];
    const pendingFinalizations = new Set();
    let finalizationError = null;
    // Malformed-stream diagnostics: the first body bytes are captured once
    // and the failing parse offset is remembered, so a protocol error can
    // be traced from the server log alone.
    // 잘못된 스트림 진단: 본문의 첫 바이트를 한 번 캡처하고 파싱이 실패한
    // 오프셋을 기억해두어, 프로토콜 에러를 서버 로그만으로 추적할 수 있게
    // 한다.
    let bodyPrefix: Buffer | null = null;
    let failureOffset = -1;
    // Total body bytes the handler actually read, to compare against the
    // declared Content-Length and tell a malformed client from a stream that
    // was consumed elsewhere before this handler ran.
    // 핸들러가 실제로 읽은 본문 총 바이트. 선언된 Content-Length와 비교해,
    // 잘못된 클라이언트인지 이 핸들러보다 앞서 스트림이 소비된 것인지
    // 구분하는 용도이다.
    let totalReceived = 0;

    const cleanup = async () => {
      for (const file of receivingFiles.values()) {
        if (file.writer) {
          try {
            await file.writer.abort();
          } catch {
            // Abort 실패는 정리 절차를 막지 않는다.
          }
        }
      }
    };

    try {
      for await (const incomingChunk of requestChunks(c.req.raw)) {
        pending =
          pending.length === 0
            ? Buffer.from(incomingChunk)
            : Buffer.concat(
                [pending, incomingChunk],
                pending.length + incomingChunk.length,
              );
        if (bodyPrefix === null && pending.length > 0) {
          bodyPrefix = Buffer.from(
            pending.subarray(0, Math.min(pending.length, 64)),
          );
        }
        totalReceived += incomingChunk.length;
        let offset = 0;

        while (offset < pending.length) {
          const available = pending.length - offset;

          if (activeChunk) {
            const writeLength = Math.min(available, activeChunk.remaining);
            if (
              !activeChunk.file.writer.stream.write(
                pending.subarray(offset, offset + writeLength),
              )
            ) {
              await once(activeChunk.file.writer.stream, "drain");
            }

            activeChunk.file.receivedSize += BigInt(writeLength);
            activeChunk.remaining -= writeLength;
            offset += writeLength;
            if (activeChunk.remaining === 0) activeChunk = null;
            continue;
          }

          if (available < 1) break;

          const type = pending.readUInt8(offset);

          if (type === 0x01) {
            if (available < 9) break;

            const fileId = pending.readUInt32BE(offset + 1);
            const nameLength = pending.readUInt32BE(offset + 5);
            if (nameLength === 0 || nameLength > deps.maxNameBytes) {
              throw deps.createProtocolError("Invalid bulk file name length");
            }

            const packetLength = 1 + 4 + 4 + nameLength + 8;
            if (available < packetLength) break;
            if (receivingFiles.has(fileId)) {
              throw deps.createProtocolError(
                `Duplicate bulk file ID: ${fileId}`,
              );
            }

            if (fileCount >= deps.maxFiles) {
              throw deps.createProtocolError(
                "Too many files in bulk write request",
              );
            }

            if (receivingFiles.size >= deps.maxOpenFiles) {
              throw deps.createProtocolError(
                `Too many simultaneously open bulk files (maximum ${deps.maxOpenFiles})`,
              );
            }

            const nameStart = offset + 9;
            const nameEnd = nameStart + nameLength;
            const name = pending.subarray(nameStart, nameEnd).toString("utf8");
            const expectedSize = pending.readBigUInt64BE(nameEnd);
            const encodedName = Buffer.from(name, "utf8").toString("hex");
            if (targetPaths.has(encodedName)) {
              throw deps.createProtocolError(
                `Duplicate bulk file name: ${name}`,
              );
            }

            // Backup/CharX bulk restores should not regenerate a thumbnail
            // for every image. Required bot icons are generated lazily on
            // first read.
            // 백업/CharX 벌크 복원은 모든 이미지에 대해 썸네일을
            // 재생성하면 안 된다. 필요한 봇 아이콘은 첫 읽기에 지연
            // 생성된다.
            const writer = storage.createWriteStream(encodedName, {
              generateThumbnail: false,
            });
            receivingFiles.set(fileId, {
              name,
              expectedSize,
              receivedSize: 0n,
              writer,
            });
            targetPaths.add(encodedName);
            fileCount += 1;
            offset += packetLength;
            continue;
          }

          if (type === 0x02) {
            if (available < 9) break;

            const fileId = pending.readUInt32BE(offset + 1);
            const chunkSize = pending.readUInt32BE(offset + 5);
            if (chunkSize > deps.maxChunkBytes) {
              throw deps.createProtocolError("Bulk file chunk is too large");
            }

            const file = receivingFiles.get(fileId);
            if (!file) {
              throw deps.createProtocolError(
                `Chunk for unknown bulk file ID: ${fileId}`,
              );
            }

            const nextSize = file.receivedSize + BigInt(chunkSize);
            if (nextSize > file.expectedSize) {
              throw deps.createProtocolError(
                `Too much data for bulk file: ${file.name}`,
              );
            }

            offset += 9;
            activeChunk = { file, remaining: chunkSize };
            if (chunkSize === 0) activeChunk = null;
            continue;
          }

          if (type === 0x03) {
            if (available < 5) break;

            const fileId = pending.readUInt32BE(offset + 1);
            const file = receivingFiles.get(fileId);
            if (!file) {
              throw deps.createProtocolError(
                `End packet for unknown bulk file ID: ${fileId}`,
              );
            }

            if (file.receivedSize !== file.expectedSize) {
              throw deps.createProtocolError(
                `Incomplete bulk file: ${file.name}`,
              );
            }

            file.writer.stream.end();
            receivingFiles.delete(fileId);
            offset += 5;

            const finalize = file.writer
              .done()
              .then(() => {
                completedCatalogEntries.push({
                  key: file.name,
                  size: Number(file.expectedSize),
                });
              })
              .catch((error: ServerError) => {
                finalizationError ??= error;
              })
              .finally(() => {
                pendingFinalizations.delete(finalize);
              });
            pendingFinalizations.add(finalize);
            if (storage.type !== "s3") await finalize;
            else if (
              pendingFinalizations.size >= deps.s3BulkUploadConcurrency
            ) {
              await Promise.race(pendingFinalizations);
            }

            if (finalizationError) throw finalizationError;
            continue;
          }

          failureOffset = offset;
          throw deps.createProtocolError(`Unknown bulk packet type: ${type}`);
        }

        pending =
          offset === pending.length
            ? Buffer.alloc(0)
            : pending.subarray(offset);
      }

      if (pending.length !== 0 || activeChunk || receivingFiles.size !== 0) {
        throw deps.createProtocolError(
          "Bulk write request ended with an incomplete packet",
        );
      }

      await Promise.all(pendingFinalizations);
      if (finalizationError) throw finalizationError;

      await deps.upsertAssetCatalogEntries(completedCatalogEntries);
      return c.json({ success: true, written: fileCount });
    } catch (error) {
      const inFlightFiles = Array.from(
        receivingFiles.values(),
        (file) => file.name,
      );
      console.error(
        `[Server] write-bulk failed${inFlightFiles.length ? ` (in flight: ${inFlightFiles.join(", ")})` : ""}:`,
        toServerError(error).stack,
      );
      console.error(
        "[Server] write-bulk diagnostics:",
        JSON.stringify({
          failureOffset,
          pendingLength: pending.length,
          fileCount,
          openFiles: receivingFiles.size,
          contentLength: c.req.header("content-length") ?? null,
          totalReceived,
          bodyPrefixHex: bodyPrefix?.toString("hex") ?? null,
        }),
      );
      await cleanup();
      await Promise.all(pendingFinalizations);
      const failure = toServerError(error);
      if (failure.statusCode) {
        return c.json(
          { error: failure.message },
          failure.statusCode as ContentfulStatusCode,
        );
      }
      throw error;
    }
  });

  return app;
}

export type BulkRoutes = ReturnType<typeof createBulkRoutes>;
