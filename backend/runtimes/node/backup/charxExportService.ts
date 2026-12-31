import { Readable } from "node:stream";
import { z } from "zod";
import type {
  AssetReadResult,
  CharxExportBody,
  CharxExportEntry,
  CharxExportJob,
} from "../serverTypes.ts";
import { keyToHex, type AssetStorageManager } from "../storage/assetStorage.ts";
import { loadSharp } from "../util/runtimeModules.ts";
import { streamZip } from "../util/zipStream.ts";
import { streamResponse, type ByteSink } from "../http/streamResponse.ts";
import { toServerError } from "../boundaries/error.ts";

/** Encodes a logical asset name to its hex storage key. 논리 자산 이름을 16진수 저장소 키로 인코딩한다. */
function hexAssetKey(key: string): string {
  return keyToHex(key);
}

/** Archive member prepared for ZIP streaming. ZIP 스트리밍을 위해 준비된 아카이브 멤버. */
interface CharxZipEntry {
  name: string;
  size?: number;
  source?: Uint8Array;
  open?: () => Promise<{
    source: Uint8Array | AsyncIterable<Uint8Array>;
    size: number;
  }>;
}

/** Prepared export metadata for building response headers. 응답 헤더 생성에 쓰이는 내보내기 메타데이터. */
export interface PreparedCharxExport {
  entries: CharxZipEntry[];
  isJpeg: boolean;
  downloadName: string;
  preview?: {
    body: AsyncIterable<Uint8Array> | Uint8Array;
  };
}

/** CharX export job store and streaming operations. CharX 내보내기 작업 저장소와 스트리밍 기능. */
export interface CharxExportService {
  readonly jobs: Map<string, CharxExportJob>;
  readonly maxJobs: number;
  readonly jobTtlMs: number;
  pruneJobs(): void;
  normalizeEntryName(value: string | undefined): string;
  validateManifest(body: CharxExportBody): void;
  prepare(body: CharxExportBody): Promise<PreparedCharxExport>;
  stream(
    prepared: PreparedCharxExport,
    onFinish?: (error?: Error) => void,
  ): Response;
}

/** Asset-storage surface required by CharX export. CharX 내보내기에 필요한 자산 저장소 표면. */
interface CharxAssetStorage {
  openReadStream?(key: string): Promise<AssetReadResult>;
  read(key: string): Promise<AssetReadResult>;
}

/** Sharp JPEG transform surface used by the preview pipeline. 미리보기 파이프라인이 사용하는 Sharp JPEG 변환 표면. */
interface SharpJpegTransform extends NodeJS.WritableStream {
  [Symbol.asyncIterator](): AsyncIterableIterator<Uint8Array>;
}

/** Sharp module factory surface. Sharp 모듈 팩토리 표면. */
type SharpFactory = () => {
  jpeg(options: { quality: number }): SharpJpegTransform;
};

/** Returns the asset storage from the manager. 관리자에서 자산 저장소를 반환한다. */
function charxAssetStorage(manager: {
  getStorage(): CharxAssetStorage;
}): CharxAssetStorage {
  return manager.getStorage();
}

/** Narrows the sharp module import to `SharpFactory`. sharp 모듈 임포트를 `SharpFactory`로 반환한다. */
function asSharpFactory(value: SharpFactory): SharpFactory {
  return value;
}

/** Validates a CharX asset source path. CharX 자산 소스 경로를 검증한다. */
function validateAssetPath(source: string): string {
  const normalized = source.replace(/\\/g, "/");
  if (
    !normalized.startsWith("assets/") ||
    normalized.includes("\0") ||
    normalized.split("/").includes("..")
  ) {
    throw new Error(`Invalid CharX asset source: ${source}`);
  }
  return normalized;
}

/** Validates the optional JPEG preview source path. 선택적 JPEG 미리보기 소스 경로를 검증한다. */
function validatePreviewPath(source: string): string {
  const normalized = source.replace(/\\/g, "/");
  if (
    !normalized.startsWith("assets/") ||
    normalized.includes("\0") ||
    normalized.split("/").includes("..")
  ) {
    throw new Error(`Invalid CharX JPEG preview source: ${source}`);
  }
  return normalized;
}

const charxEntryNameSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine((value) => !value.includes("\0"));

const charxManifestEntrySchema = z.strictObject({
  name: z.string().optional(),
  source: z.string().optional(),
  dataBase64: z.string().optional(),
});

const charxManifestSchema = z.strictObject({
  entries: z.array(charxManifestEntrySchema).min(1),
  filename: z.string().optional(),
  previewSource: z.string().optional(),
});

/** Normalizes and validates a CharX entry name. CharX 항목 이름을 정규화하고 검증한다. */
function normalizeEntryName(value: string | undefined): string {
  const parsed = charxEntryNameSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error("Invalid CharX entry name");
  }
  const normalized = parsed.data.replace(/\\/g, "/").replace(/^\/+/, "");
  const parts = normalized.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) {
    throw new Error(`Invalid CharX entry path: ${parsed.data}`);
  }
  return parts.join("/");
}

/** Validates a manifest entry and returns its inline character count. 매니페스트 항목을 검증하고 인라인 문자 수를 반환한다. */
function validateEntryForManifest(entry: CharxExportEntry): number {
  normalizeEntryName(entry.name);
  if (typeof entry.source === "string") {
    validateAssetPath(entry.source);
    return 0;
  }
  if (typeof entry.dataBase64 === "string") return entry.dataBase64.length;
  throw new Error(`CharX entry has no source or inline data: ${entry.name}`);
}

/** Validates the manifest shape and inline metadata size. 매니페스트 형태와 인라인 메타데이터 크기를 검증한다. */
function validateManifest(body: CharxExportBody): void {
  const parsed = charxManifestSchema.safeParse(body);
  if (!parsed.success) {
    throw new Error("CharX entries must contain at least one file");
  }
  let inlineCharacters = 0;
  for (const entry of parsed.data.entries) {
    inlineCharacters += validateEntryForManifest(entry);
  }
  if (parsed.data.previewSource !== undefined) {
    validatePreviewPath(parsed.data.previewSource);
  }
  if (inlineCharacters > 44 * 1024 * 1024) {
    throw new Error("CharX inline metadata exceeds 32MB");
  }
}

/** Opens an asset entry for streaming. 스트리밍용 자산 항목을 연다. */
async function openAssetEntry(
  storage: CharxAssetStorage,
  source: string,
): Promise<{
  source: Uint8Array | AsyncIterable<Uint8Array>;
  size: number;
}> {
  const result =
    typeof storage.openReadStream === "function"
      ? await storage.openReadStream(hexAssetKey(source))
      : await storage.read(hexAssetKey(source));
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
}

/** Prepares a manifest entry and rejects duplicates. 매니페스트 항목을 준비하고 중복 이름을 거부한다. */
function prepareEntry(
  entry: CharxExportEntry,
  seenNames: Set<string>,
  storage: CharxAssetStorage,
): CharxZipEntry {
  const name = normalizeEntryName(entry.name);
  if (seenNames.has(name)) {
    throw new Error(`Duplicate CharX entry: ${name}`);
  }
  seenNames.add(name);
  if (typeof entry.source === "string") {
    const source = validateAssetPath(entry.source);
    return { name, open: () => openAssetEntry(storage, source) };
  }
  if (typeof entry.dataBase64 !== "string") {
    throw new Error(`CharX entry has no source or inline data: ${name}`);
  }
  const data = Buffer.from(entry.dataBase64, "base64");
  return { name, size: data.length, source: data };
}

/** Resolves the download file name. 다운로드 파일 이름을 결정한다. */
function resolveDownloadName(
  filename: string | undefined,
  isJpeg: boolean,
): string {
  const requested = filename ?? "character.charx";
  const safeName =
    requested
      .split(/[\\/]/)
      .pop()
      ?.replace(/[\r\n"\\]/g, "_")
      .slice(0, 200) || "character.charx";
  if (isJpeg) {
    return /\.jpe?g$/i.test(safeName) ? safeName : `${safeName}.jpeg`;
  }
  return safeName.endsWith(".charx") ? safeName : `${safeName}.charx`;
}

/** Loads the optional JPEG preview body. 선택적 JPEG 미리보기 본문을 불러온다. */
async function loadPreviewEntry(
  storage: CharxAssetStorage,
  body: CharxExportBody,
): Promise<PreparedCharxExport["preview"]> {
  if (body.previewSource === undefined) return undefined;
  const previewSource = validatePreviewPath(body.previewSource);
  const loaded =
    typeof storage.openReadStream === "function"
      ? await storage.openReadStream(hexAssetKey(previewSource))
      : await storage.read(hexAssetKey(previewSource));
  if (!loaded.exists) {
    throw new Error(`CharX JPEG preview not found: ${previewSource}`);
  }
  const previewBody = loaded.stream ?? loaded.buffer;
  if (!previewBody) {
    throw new Error(`CharX JPEG preview is not readable: ${previewSource}`);
  }
  return { body: previewBody };
}

/** Streams the JPEG preview prefix when present. 미리보기가 있으면 JPEG 접두사를 스트리밍한다. */
async function streamPreviewPrefix(
  sink: ByteSink,
  preview: PreparedCharxExport["preview"],
): Promise<number> {
  if (!preview) return 0;
  const sharp = asSharpFactory(await loadSharp());
  const previewBody = preview.body;
  const input =
    Buffer.isBuffer(previewBody) || previewBody instanceof Uint8Array
      ? Readable.from([previewBody])
      : Readable.from(previewBody);
  const jpegStream = input.pipe(sharp().jpeg({ quality: 85 }));
  let prefixSize = 0;
  for await (const chunk of jpegStream) {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    await sink(data);
    prefixSize += data.length;
  }
  return prefixSize;
}

/** Streams a prepared CharX export as a Web Response. 준비된 CharX 내보내기를 Web Response로 스트리밍한다. */
function streamPreparedCharxExport(
  prepared: PreparedCharxExport,
  onFinish?: (error?: Error) => void,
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
        const prefixSize = await streamPreviewPrefix(sink, prepared.preview);
        await streamZip(sink, entries, { initialOffset: prefixSize });
        onFinish?.();
      } catch (error) {
        onFinish?.(toServerError(error));
        throw error;
      }
    },
    { headers },
  );
}

/**
 * Creates the CharX export service.
 * CharX 내보내기 서비스를 생성한다.
 *
 * @param assetStorageManager - Active asset storage manager. 활성 자산 저장소 관리자.
 * @returns CharX export facade. CharX 내보내기 파사드.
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

  async function prepare(body: CharxExportBody): Promise<PreparedCharxExport> {
    validateManifest(body);
    const storage = charxAssetStorage(assetStorageManager);
    const seenNames = new Set<string>();
    const entries: CharxZipEntry[] = [];
    let inlineBytes = 0;
    for (const entry of body.entries) {
      const prepared = prepareEntry(entry, seenNames, storage);
      if (prepared.source) inlineBytes += prepared.source.length;
      if (inlineBytes > 32 * 1024 * 1024) {
        throw new Error("CharX inline metadata exceeds 32MB");
      }
      entries.push(prepared);
    }
    const isJpeg = body.previewSource !== undefined;
    const preview = await loadPreviewEntry(storage, body);
    return {
      entries,
      isJpeg,
      downloadName: resolveDownloadName(body.filename, isJpeg),
      preview,
    };
  }

  function stream(
    prepared: PreparedCharxExport,
    onFinish?: (error?: Error) => void,
  ): Response {
    return streamPreparedCharxExport(prepared, onFinish);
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