import { Readable } from "node:stream";
import type {
  CharxExportBody,
  CharxExportEntry,
  CharxExportJob,
} from "../serverTypes.ts";
import { keyToHex, type AssetStorageManager } from "../storage/assetStorage.ts";
import { loadSharp } from "../util/runtimeModules.ts";
import { streamZip } from "../util/zipStream.ts";
import { streamResponse, type ByteSink } from "../http/streamResponse.ts";
import { toServerError } from "../http/serverError.ts";

/** One archive member prepared for ZIP streaming. ZIP 스트리밍을 위해 준비된 아카이브 멤버 하나입니다. */
interface CharxZipEntry {
  name: string;
  size?: number;
  source?: Uint8Array;
  open?: () => Promise<{ source: Uint8Array; size: number }>;
}

/** Prepared export metadata used to build the response headers. 응답 헤더를 만드는 데 쓰는 준비된 내보내기 메타데이터입니다. */
export interface PreparedCharxExport {
  entries: CharxZipEntry[];
  isJpeg: boolean;
  downloadName: string;
  preview?: {
    body: AsyncIterable<Uint8Array> | Uint8Array;
  };
}

/** CharX export job store and streaming operations. CharX 내보내기 작업 저장소와 스트리밍 작업입니다. */
export interface CharxExportService {
  readonly jobs: Map<string, CharxExportJob>;
  readonly maxJobs: number;
  readonly jobTtlMs: number;
  pruneJobs(): void;
  normalizeEntryName(value: unknown): string;
  validateManifest(body: CharxExportBody): void;
  prepare(body: CharxExportBody): Promise<PreparedCharxExport>;
  stream(
    prepared: PreparedCharxExport,
    onFinish?: (error?: unknown) => void,
  ): Response;
}

/**
 * Creates the CharX export service.
 * CharX 내보내기 서비스를 만듭니다.
 *
 * @param assetStorageManager - Active asset storage manager. 활성 자산 저장소
 *   관리자입니다.
 * @returns CharX export facade. CharX 내보내기 파사드입니다.
 */
export function createCharxExportService(
  assetStorageManager: AssetStorageManager,
): CharxExportService {
  const jobs = new Map<string, CharxExportJob>();
  const jobTtlMs = 60 * 1000;
  const maxJobs = 8;

  function pruneJobs(): void {
    const now = Date.now();
    for (const [id, job] of jobs) {
      if (job.expiresAt <= now) jobs.delete(id);
    }
  }

  function normalizeEntryName(value: unknown): string {
    if (
      typeof value !== "string" ||
      value.length === 0 ||
      value.length > 4096 ||
      value.includes("\0")
    ) {
      throw new Error("Invalid CharX entry name");
    }
    const normalized = value.replace(/\\/g, "/").replace(/^\/+/, "");
    const parts = normalized.split("/");
    if (parts.some((part) => !part || part === "." || part === "..")) {
      throw new Error(`Invalid CharX entry path: ${value}`);
    }
    return parts.join("/");
  }

  function validateManifest(body: CharxExportBody): void {
    const requestedEntries = body?.entries;
    if (!Array.isArray(requestedEntries) || requestedEntries.length === 0) {
      throw new Error("CharX entries must contain at least one file");
    }
    let inlineCharacters = 0;
    for (const entry of requestedEntries) {
      normalizeEntryName(entry?.name);
      if (typeof entry?.source === "string") {
        const source = entry.source.replace(/\\/g, "/");
        if (
          !source.startsWith("assets/") ||
          source.includes("\0") ||
          source.split("/").includes("..")
        ) {
          throw new Error(`Invalid CharX asset source: ${entry.source}`);
        }
      } else if (typeof entry?.dataBase64 === "string") {
        inlineCharacters += entry.dataBase64.length;
      } else {
        throw new Error(
          `CharX entry has no source or inline data: ${entry?.name}`,
        );
      }
    }
    if (body?.previewSource !== undefined) {
      const previewSource = body.previewSource?.replace?.(/\\/g, "/");
      if (
        typeof previewSource !== "string" ||
        !previewSource.startsWith("assets/") ||
        previewSource.includes("\0") ||
        previewSource.split("/").includes("..")
      ) {
        throw new Error(
          `Invalid CharX JPEG preview source: ${body.previewSource}`,
        );
      }
    }
    if (inlineCharacters > 44 * 1024 * 1024) {
      throw new Error("CharX inline metadata exceeds 32MB");
    }
  }

  async function prepare(body: CharxExportBody): Promise<PreparedCharxExport> {
    validateManifest(body);
    const requestedEntries = body?.entries;
    if (!Array.isArray(requestedEntries) || requestedEntries.length === 0) {
      throw new Error("CharX entries must contain at least one file");
    }

    const storage = assetStorageManager.getStorage();
    const seenNames = new Set<string>();
    let inlineBytes = 0;
    const entries = requestedEntries.map((entry: CharxExportEntry) => {
      const name = normalizeEntryName(entry?.name);
      if (seenNames.has(name))
        throw new Error(`Duplicate CharX entry: ${name}`);
      seenNames.add(name);

      if (typeof entry?.source === "string") {
        const source = entry.source.replace(/\\/g, "/");
        if (
          !source.startsWith("assets/") ||
          source.includes("\0") ||
          source.split("/").includes("..")
        ) {
          throw new Error(`Invalid CharX asset source: ${entry.source}`);
        }
        return {
          name,
          open: async () => {
            const result =
              typeof storage.openReadStream === "function"
                ? await storage.openReadStream(keyToHex(source))
                : await storage.read(keyToHex(source));
            if (!result.exists) {
              throw new Error(`CharX asset not found: ${source}`);
            }
            const sourceBody = result.stream ?? result.buffer;
            if (!sourceBody) {
              throw new Error(`CharX asset is not readable: ${source}`);
            }
            const size = Number(result.contentLength ?? result.buffer?.length);
            if (!Number.isSafeInteger(size) || size < 0) {
              throw new Error(`CharX asset size is unavailable: ${source}`);
            }
            return { source: sourceBody, size };
          },
        };
      }

      if (typeof entry?.dataBase64 !== "string") {
        throw new Error(`CharX entry has no source or inline data: ${name}`);
      }
      const data = Buffer.from(entry.dataBase64, "base64");
      inlineBytes += data.length;
      if (inlineBytes > 32 * 1024 * 1024) {
        throw new Error("CharX inline metadata exceeds 32MB");
      }
      return { name, size: data.length, source: data };
    });

    const isJpeg = body?.previewSource !== undefined;
    const requestedName =
      typeof body?.filename === "string" ? body.filename : "character.charx";
    const safeName =
      requestedName
        .split(/[\\/]/)
        .pop()
        ?.replace(/[\r\n"\\]/g, "_")
        .slice(0, 200) || "character.charx";
    const downloadName = isJpeg
      ? /\.jpe?g$/i.test(safeName)
        ? safeName
        : `${safeName}.jpeg`
      : safeName.endsWith(".charx")
        ? safeName
        : `${safeName}.charx`;

    let preview: PreparedCharxExport["preview"];
    if (body?.previewSource !== undefined) {
      const previewSource = body.previewSource?.replace?.(/\\/g, "/");
      if (
        typeof previewSource !== "string" ||
        !previewSource.startsWith("assets/") ||
        previewSource.includes("\0") ||
        previewSource.split("/").includes("..")
      ) {
        throw new Error(
          `Invalid CharX JPEG preview source: ${body.previewSource}`,
        );
      }
      const loaded =
        typeof storage.openReadStream === "function"
          ? await storage.openReadStream(keyToHex(previewSource))
          : await storage.read(keyToHex(previewSource));
      if (!loaded.exists) {
        throw new Error(`CharX JPEG preview not found: ${previewSource}`);
      }
      const previewBody = loaded.stream ?? loaded.buffer;
      if (!previewBody) {
        throw new Error(`CharX JPEG preview is not readable: ${previewSource}`);
      }
      preview = { body: previewBody };
    }

    return { entries, isJpeg, downloadName, preview };
  }

  function stream(
    prepared: PreparedCharxExport,
    onFinish?: (error?: unknown) => void,
  ): Response {
    const { entries, isJpeg, downloadName } = prepared;
    const asciiDownloadName = downloadName.replace(/[^\x20-\x7e]/g, "_");
    const headers = new Headers({
      "Content-Type": isJpeg ? "image/jpeg" : "application/zip",
      "Content-Disposition": `attachment; filename="${asciiDownloadName}"; filename*=UTF-8''${encodeURIComponent(downloadName)}`,
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    });

    return streamResponse(
      async (sink: ByteSink) => {
        try {
          let prefixSize = 0;
          if (prepared.preview) {
            const sharp = await loadSharp();
            const previewBody = prepared.preview.body;
            const input =
              Buffer.isBuffer(previewBody) || previewBody instanceof Uint8Array
                ? Readable.from([previewBody])
                : Readable.from(previewBody);
            const jpegStream = input.pipe(sharp().jpeg({ quality: 85 }));
            for await (const chunk of jpegStream) {
              const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
              await sink(data);
              prefixSize += data.length;
            }
          }
          await writeArchive(sink, entries, prefixSize);
          onFinish?.();
        } catch (error) {
          onFinish?.(error);
          throw error;
        }
      },
      { headers },
    );
  }

  async function writeArchive(
    sink: ByteSink,
    entries: CharxZipEntry[],
    initialOffset: number,
  ): Promise<void> {
    await streamZip(sink, entries, { initialOffset });
  }

  return {
    jobs,
    maxJobs,
    jobTtlMs,
    pruneJobs,
    normalizeEntryName,
    validateManifest,
    prepare,
    stream,
  };
}
