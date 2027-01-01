import { once } from "node:events";
import { createWriteStream, promises as fs } from "node:fs";
import { gzip, gunzipSync, inflateSync } from "node:zlib";
import { Packr, Unpackr } from "msgpackr";
import { z } from "zod";
import { stringErrorCodeObjectSchema } from "../../../protocol/boundaries/error.ts";
import {
  LEGACY_COMPRESSED_DATABASE_HEADER_BYTES,
  LEGACY_RAW_DATABASE_HEADER_BYTES,
} from "../format/legacyHeaders.ts";
import {
  isRisuSaveBlocks,
  decodeRisuSaveBlocks,
} from "../node/legacy/risuSaveBlocks.ts";
import {
  fieldValueSchema,
  isColdStorageBackupData,
  type LegacyBackupSqlRecord,
} from "./formatValues.ts";
import type { Fragment, Manifest } from "../stream/databaseBackup.ts";

const RAW_HEADER = Buffer.from(LEGACY_RAW_DATABASE_HEADER_BYTES);
const COMPRESSED_HEADER = Buffer.from(LEGACY_COMPRESSED_DATABASE_HEADER_BYTES);
const packr = new Packr({ useRecords: false });
const unpackr = new Unpackr({ int64AsType: "number", useRecords: false });

const gzipAsync = (input: Uint8Array): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    gzip(input, (error, result) => {
      if (error) reject(error);
      else resolve(result);
    });
  });

/** Encodes a portable SQL record into its transport representation. 포터블 SQL 레코드를 전송 표현으로 인코딩한다. */
export type BackupRecordEncoder = (record: LegacyBackupSqlRecord) => unknown;

/** Encodes a backup database payload or stream manifest into binary bytes. 백업 데이터베이스 페이로드 또는 매니페스트를 바이너리 바이트로 인코딩한다. */
export type BackupDatabaseEncoder = (value: unknown) => Promise<Uint8Array>;

/** Optional cold-storage export lookup result. 선택적 콜드 스토리지 내보내기 조회 결과. */
export interface LoadColdStorageExportValueResult {
  exists: boolean;
  value?: unknown;
}

/** Cold-storage staging port on a restore session. 복원 세션의 콜드 스토리지 스테이징 포트. */
export type StageColdStorageHandler = (
  key: string,
  value: unknown,
) => Promise<void>;

/**
 * Record codec adapter contract used by `LocalBackupDatabaseStreamStore`.
 * `LocalBackupDatabaseStreamStore`가 사용하는 레코드 코덱 어댑터 계약.
 */
export interface LocalBackupDatabaseStreamRecordAdapter<
  TRecord extends { type: string },
  TState,
> {
  createValidationState(): TState;
  cloneValidationState(state: TState): TState;
  decodeRecord(value: unknown): TRecord;
  encodeRecord(record: TRecord): unknown;
  validateRecord(record: TRecord, index: number, state: TState): void;
  getSourceRevision(state: TState): number | null;
}

/**
 * Extracts a string error code from a thrown boundary error, falling back to `fallbackCode`.
 * 던져진 경계 오류에서 문자열 오류 코드를 추출하며 없으면 `fallbackCode`를 반환한다.
 *
 * @param error - Thrown value from a catch block. catch 절의 던져진 값.
 * @param fallbackCode - Default code when missing. 누락 시 기본 코드.
 * @returns Extracted code string. 추출된 코드 문자열.
 */
export function readBackupRecordErrorCode(
  error: unknown,
  fallbackCode = "invalid_record",
): string {
  const parsed = stringErrorCodeObjectSchema.safeParse(error);
  return parsed.success ? parsed.data.code : fallbackCode;
}

/**
 * Decompresses a legacy compressed database payload, tolerating transitional zlib deflate bytes.
 * 과도기 zlib deflate 바이트를 허용하며 레거시 압축 데이터베이스 페이로드를 해제한다.
 *
 * @param payload - Compressed bytes after the header. 헤더 이후 압축 바이트.
 * @param maxOutputLength - Optional decompression ceiling. 선택적 압축 해제 상한.
 * @returns Decompressed bytes. 해제된 바이트.
 */
function decodeCompressedLegacyPayload(
  payload: Uint8Array,
  maxOutputLength?: number,
): Uint8Array {
  const options =
    maxOutputLength === undefined ? undefined : { maxOutputLength };
  try {
    return gunzipSync(payload, options);
  } catch (gzipError) {
    try {
      return inflateSync(payload, options);
    } catch {
      throw gzipError;
    }
  }
}

/**
 * Encodes a legacy backup database payload with MessagePack and gzip framing.
 * 레거시 백업 데이터베이스 페이로드를 MessagePack 및 gzip 프레이밍으로 인코딩한다.
 *
 * @param database - Database payload to encode. 인코딩할 데이터베이스 페이로드.
 * @returns Compressed framed buffer. 압축 프레이밍된 버퍼.
 */
export async function encodeLegacyBackupDatabase(
  database: unknown,
): Promise<Buffer> {
  const packed = packr.encode(database);
  const compressed = await gzipAsync(packed);
  return Buffer.concat([COMPRESSED_HEADER, compressed]);
}

/**
 * Decodes a framed legacy backup database or RisuSave block archive.
 * 프레이밍된 레거시 백업 데이터베이스 또는 RisuSave 블록 아카이브를 디코딩한다.
 *
 * @param data - Raw backup bytes. 원시 백업 바이트.
 * @param options - Optional decompression ceiling. 선택적 압축 해제 상한.
 * @returns Decoded payload value. 디코딩된 페이로드 값.
 */
export function decodeLegacyBackupDatabase(
  data: Uint8Array,
  options: { maxOutputBytes?: number } = {},
): unknown {
  if (isRisuSaveBlocks(data)) {
    return decodeRisuSaveBlocks(data, options.maxOutputBytes);
  }
  const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
  if (buffer.subarray(0, COMPRESSED_HEADER.length).equals(COMPRESSED_HEADER)) {
    return unpackr.decode(
      decodeCompressedLegacyPayload(
        buffer.subarray(COMPRESSED_HEADER.length),
        options.maxOutputBytes,
      ),
    );
  }
  if (buffer.subarray(0, RAW_HEADER.length).equals(RAW_HEADER)) {
    return unpackr.decode(buffer.subarray(RAW_HEADER.length));
  }
  return unpackr.decode(buffer);
}

/**
 * Reads and decodes a legacy backup database file as a manifest or fragment without exposing `unknown`.
 * `unknown`을 노출하지 않고 레거시 백업 데이터베이스 파일을 매니페스트 또는 프래그먼트로 디코딩한다.
 *
 * @param filePath - Path to the staged entry file. 스테이징된 엔트리 파일 경로.
 * @param reader - Boundary reader callback. 경계 리더 콜백.
 * @param options - Optional decompression ceiling. 선택적 압축 해제 상한.
 * @returns Parsed value returned by `reader`. `reader`가 반환한 파싱 결과.
 */
export async function readLegacyDatabaseEntryFile<TResult>(
  filePath: string,
  reader: (decoded: unknown) => TResult,
  options: { maxOutputBytes?: number } = {},
): Promise<TResult> {
  const decoded: unknown = decodeLegacyBackupDatabase(
    new Uint8Array(await fs.readFile(filePath)),
    options,
  );
  return reader(decoded);
}

/**
 * Decodes and validates a stream manifest payload or throws.
 * 스트림 매니페스트 페이로드를 디코딩·검증하고 실패 시 예외를 던진다.
 *
 * @param data - Raw decoded manifest value. 원시 디코딩 매니페스트 값.
 * @param readManifest - Manifest boundary reader. 매니페스트 경계 리더.
 * @returns Validated manifest. 검증된 매니페스트.
 */
export function decodeManifestOrThrow(
  data: unknown,
  readManifest: (value: unknown) => Manifest | null,
): Manifest {
  const parsed = readManifest(data);
  if (!parsed) {
    throw new Error("Portable database stream manifest is invalid");
  }
  return parsed;
}

/**
 * Decodes and validates a stream fragment payload or throws.
 * 스트림 프래그먼트 페이로드를 디코딩·검증하고 실패 시 예외를 던진다.
 *
 * @param data - Raw decoded fragment value. 원시 디코딩 프래그먼트 값.
 * @param readFragment - Fragment boundary reader. 프래그먼트 경계 리더.
 * @param options - Expected index and entry name for errors. 기대 인덱스 및 오류용 엔트리 이름.
 * @returns Validated fragment. 검증된 프래그먼트.
 */
export function decodeFragmentOrThrow(
  data: unknown,
  readFragment: (
    value: unknown,
    opts: { expectedIndex: number },
  ) => Fragment | null,
  options: { expectedIndex: number; name: string },
): Fragment {
  const parsed = readFragment(data, { expectedIndex: options.expectedIndex });
  if (!parsed) {
    throw new Error(`Invalid portable database fragment: ${options.name}`);
  }
  return parsed;
}

/**
 * Encodes one portable SQL record and writes it as an NDJSON line to `output`.
 * 포터블 SQL 레코드 하나를 인코딩하여 `output`에 NDJSON 한 줄로 기록한다.
 *
 * @param output - Target writable stream. 대상 쓰기 스트림.
 * @param encodeRecord - Boundary record encoder. 경계 레코드 인코더.
 * @param record - Record to encode and write. 인코딩·기록할 레코드.
 */
export async function writeEncodedRecordLine(
  output: ReturnType<typeof createWriteStream>,
  encodeRecord: BackupRecordEncoder,
  record: LegacyBackupSqlRecord,
): Promise<void> {
  const encoded: unknown = encodeRecord(record);
  const line = `${JSON.stringify(encoded)}\n`;
  if (!output.write(line, "utf8")) await once(output, "drain");
}

/**
 * Parses a UTF-8 JSON file holding an upstream cold-plugin value and validates it as a `FieldValue`.
 * 업스트림 콜드 플러그인 값을 담은 UTF-8 JSON 파일을 파싱해 `FieldValue`로 검증한다.
 *
 * @param filePath - Path to the cold-storage entry file. 콜드 스토리지 엔트리 파일 경로.
 * @returns Validated field value. 검증된 필드 값.
 */
export async function readColdPluginFieldFile(
  filePath: string,
): Promise<z.infer<typeof fieldValueSchema>> {
  const raw: unknown = JSON.parse(await fs.readFile(filePath, "utf8"));
  return fieldValueSchema.parse(raw);
}

/**
 * Reads a cold-storage JSON file, retains it at `retainedPath`, and stages it
 * if its payload matches a cold-storage backup record.
 * 콜드 스토리지 JSON 파일을 읽어 `retainedPath`로 이동하고, 콜드 스토리지 백업 레코드와 일치하면 스테이징한다.
 *
 * @param filePath - Source staged file path. 원본 스테이징 파일 경로.
 * @param retainedPath - Destination retained file path. 보존 대상 파일 경로.
 * @param key - Cold-storage key. 콜드 스토리지 키.
 * @param stage - Staging callback invoked when valid. 유효할 때 호출할 스테이징 콜백.
 */
export async function retainAndStageColdStorageFile(
  filePath: string,
  retainedPath: string,
  key: string,
  stage: StageColdStorageHandler,
): Promise<void> {
  const value: unknown = JSON.parse(await fs.readFile(filePath, "utf8"));
  await fs.rename(filePath, retainedPath);
  if (isColdStorageBackupData(value)) {
    await stage(key, value);
  }
}
