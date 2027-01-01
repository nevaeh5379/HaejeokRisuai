import { z } from "zod";
import {
  describeBoundaryError,
  toBoundaryError,
} from "@risuai/protocol/boundaries/error.ts";
import {
  decodeStreamingBackupValue,
  encodeStreamingBackupValue,
  type StreamingBackupValueDecodeOptions,
} from "../drive/streamingBackupEncryption";
import {
  decodeRisuSave,
  encodeRisuSaveLegacyAsync,
} from "../storage/backup/risuSave";
import { legacyDatabaseSchema } from "../storage/database/legacyDatabaseSchema";
import {
  getColdStorageBackupName,
  isColdStorageBackupData,
  setColdStorageItem,
} from "../process/coldstorage/coldstorage.svelte";
import type { EncryptionState } from "@risuai/backup-core/restore/archive";
import type { StreamingBackupExportInventory } from "@risuai/backup-core/stream/inventory";
import type {
  PortableDatabaseStreamFragment,
  PortableDatabaseStreamManifest,
} from "../storage/backup/portableDatabaseStream";
import type { LocalWriter } from "../core/globalApi.svelte";

const driveApiErrorResponseSchema = z.object({
  error: z
    .object({
      message: z.string(),
    })
    .optional(),
});

/** Validated legacy database snapshot type. 검증된 레거시 데이터베이스 스냅샷 타입. */
export type LegacyBackupDatabase = z.infer<typeof legacyDatabaseSchema>;

/**
 * Parses a decoded legacy database value against `legacyDatabaseSchema`.
 * 디코딩된 레거시 DB 값을 `legacyDatabaseSchema`로 검증 및 파싱함.
 *
 * @param value - Decoded raw database payload. 디코딩된 원본 DB 페이로드.
 * @returns Schema-validated legacy database object. 스키마 검증 완료 레거시 DB 객체.
 * @throws Error when schema validation fails. 스키마 검증 실패 시 오류를 던짐.
 */
export function parseLegacyBackupDatabase(value: unknown): LegacyBackupDatabase {
  const parsed = legacyDatabaseSchema.safeParse(value);
  if (!parsed.success) throw new Error("Invalid database backup");
  return parsed.data;
}

/**
 * Encodes one streaming backup fragment or manifest value using legacy RisuSave compression.
 * 레거시 RisuSave 압축으로 스트리밍 백업 프래그먼트 또는 매니페스트 값을 인코딩함.
 *
 * @param value - Fragment or manifest payload. 프래그먼트 또는 매니페스트 페이로드.
 * @param entryName - Target archive entry name. 대상 아카이브 엔트리 이름.
 * @param encryptionKey - Optional encryption secret. 선택적 암호화 키.
 * @returns Encoded payload bytes. 인코딩된 페이로드 바이트.
 */
export async function encodeStreamingDatabasePayload(
  value: PortableDatabaseStreamFragment | PortableDatabaseStreamManifest,
  entryName: string,
  encryptionKey?: string,
): Promise<Uint8Array> {
  return await encodeStreamingBackupValue(
    value,
    entryName,
    async (data: unknown): Promise<Uint8Array> => {
      if (typeof data !== "object" || data === null) {
        throw new TypeError("Streaming backup payload must be an object");
      }
      return await encodeRisuSaveLegacyAsync(data, "compression");
    },
    encryptionKey,
  );
}

/**
 * Creates the `writeColdStorage` export hook that validates opaque cold-storage payloads at the backup boundary.
 * 백업 경계에서 불투명한 콜드 스토리지 페이로드를 검증하는 `writeColdStorage` 내보내기 훅을 생성함.
 *
 * @param inventory - Export inventory tracking exported/unavailable keys. 내보낸 키와 누락 키를 추적하는 인벤토리.
 * @param writer - Local backup archive writer. 로컬 백업 아카이브 라이터.
 * @returns Cold-storage write hook matching `PortableDatabaseStreamExportHooks`. `PortableDatabaseStreamExportHooks`와 일치하는 콜드 스토리지 쓰기 훅.
 */
export function createColdStorageBackupWriter(
  inventory: StreamingBackupExportInventory,
  writer: LocalWriter,
): (key: string, value: unknown) => Promise<void> {
  return async (key: string, value: unknown): Promise<void> => {
    if (!isColdStorageBackupData(value)) {
      inventory.markColdStorageUnavailable(key);
      return;
    }
    inventory.markColdStorageExported(key);
    await writer.writeBackup(
      getColdStorageBackupName(key),
      new TextEncoder().encode(JSON.stringify(value)),
    );
  };
}

/**
 * Creates the boundary decoding and cold-storage restore hooks used by `LocalArchiveHost`.
 * `LocalArchiveHost`가 사용하는 경계 디코딩 및 콜드 스토리지 복원 훅을 생성함.
 *
 * @param resolveDecodeOptions - Resolves optional decryption options for an entry. 엔트리의 선택적 복호화 옵션을 해석함.
 * @returns Archive host boundary methods. 아카이브 호스트 경계 메서드 모음.
 */
export function createArchiveHostBoundaryMethods(
  resolveDecodeOptions: (
    encryption: EncryptionState,
  ) => Promise<StreamingBackupValueDecodeOptions | undefined>,
) {
  return {
    async decodeStreamValue(
      data: Uint8Array,
      entryName: string,
      encryption: EncryptionState,
    ): Promise<unknown> {
      const decodeOptions = await resolveDecodeOptions(encryption);
      return await decodeStreamingBackupValue(
        data,
        entryName,
        async (encoded: Uint8Array): Promise<unknown> =>
          await decodeRisuSave(encoded),
        decodeOptions,
      );
    },
    async decodeRawDatabase(data: Uint8Array): Promise<unknown> {
      return await decodeRisuSave(data);
    },
    async restoreColdStorage(key: string, value: unknown): Promise<boolean> {
      const restored: boolean = await setColdStorageItem(key, value);
      if (!restored) {
        console.error(`Failed to restore cold storage item ${key}`);
      }
      return restored;
    },
    restorePluginColdStorage(key: string, value: unknown): Promise<boolean> {
      return setColdStorageItem(key, value);
    },
  };
}

/** Validated localForage IndexedDB backing metadata. 검증된 localForage IndexedDB 백엔드 메타데이터. */
export interface ForageIdbInfo {
  db: IDBDatabase;
  storeName: string;
}

/**
 * Parses localForage's private `_dbInfo` record into a validated IndexedDB handle.
 * localForage의 비공개 `_dbInfo` 레코드를 검증된 IndexedDB 핸들로 파싱함.
 *
 * @param storage - Storage backend object potentially carrying `_dbInfo`. `_dbInfo`를 가질 수 있는 저장소 백엔드 객체.
 * @returns Validated IndexedDB info, or `null` when unavailable. 검증된 IndexedDB 정보, 불가 시 `null`.
 */
export function readForageIdbInfo(storage: object): ForageIdbInfo | null {
  if (!("_dbInfo" in storage)) return null;
  const value: unknown = storage._dbInfo;
  if (
    typeof IDBDatabase !== "function" ||
    value === null ||
    typeof value !== "object" ||
    !("db" in value) ||
    !("storeName" in value)
  ) {
    return null;
  }
  if (!(value.db instanceof IDBDatabase) || typeof value.storeName !== "string") {
    return null;
  }
  return { db: value.db, storeName: value.storeName };
}

/**
 * Creates a backup error callback that normalizes thrown values into `Error` instances.
 * 던져진 값을 `Error` 인스턴스로 정규화하는 백업 오류 콜백을 생성함.
 *
 * @param onError - Handler receiving a concrete `Error`. 구체 `Error`를 받는 핸들러.
 * @returns Boundary error handler suitable for file pickers. 파일 선택기에 적합한 경계 오류 핸들러.
 */
export function createBackupErrorCallback(
  onError: (error: Error) => void,
): (error: unknown) => void {
  return (error: unknown) => {
    onError(toBoundaryError(error, String(error)));
  };
}

/**
 * Decodes and restores one cold-storage JSON entry downloaded from Google Drive.
 * Google Drive에서 다운로드한 콜드 스토리지 JSON 항목 하나를 디코딩하고 복원함.
 *
 * @param bytes - Raw UTF-8 JSON bytes. 원시 UTF-8 JSON 바이트.
 * @param key - Cold-storage item key. 콜드 스토리지 항목 키.
 * @param fileName - Source Drive file name for logging. 로깅용 원본 Drive 파일 이름.
 * @returns `true` when validated and stored successfully. 검증 및 저장 성공 시 `true`.
 */
export async function restoreDriveColdStorageBytes(
  bytes: Uint8Array,
  key: string,
  fileName: string,
): Promise<boolean> {
  const jsonData: unknown = JSON.parse(new TextDecoder().decode(bytes));
  if (!isColdStorageBackupData(jsonData)) {
    console.warn(`Skipping invalid cold storage Drive item ${fileName}`);
    return false;
  }
  return await setColdStorageItem(key, jsonData);
}

/**
 * Reads a Google Drive multipart upload response and throws a readable API error on failure.
 * Google Drive 멀티파트 업로드 응답을 읽고 실패 시 읽기 쉬운 API 오류를 던짐.
 *
 * @param response - Fetch response from Drive upload API. Drive 업로드 API의 페치 응답.
 * @returns Parsed response object when successful. 성공 시 파싱된 응답 객체.
 */
export async function readDriveUploadResponse(
  response: Response,
): Promise<unknown> {
  const result: unknown = await response.json();
  if (response.ok) return result;
  console.error("Error creating file:", result);
  const parsed = driveApiErrorResponseSchema.safeParse(result);
  const message =
    parsed.success && parsed.data.error
      ? parsed.data.error.message
      : describeBoundaryError(result, "Drive API error");
  throw new Error(message);
}
