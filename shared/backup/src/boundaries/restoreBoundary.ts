import { z } from "zod";
import { isColdStorageBackupData } from "./formatValues.ts";
import type { FragmentSink, SinkFactory } from "../stream/restore.ts";

/**
 * Account encryption metadata schema parsed at the entry boundary.
 * 엔트리 경계에서 파싱하는 계정 암호화 메타데이터 스키마.
 */
export const encryptionMetaSchema = z.strictObject({
  type: z.literal("account"),
  time: z.number().finite().positive(),
});

export type EncryptionMeta = z.infer<typeof encryptionMetaSchema>;

/**
 * Error raised when a backup encryption metadata entry cannot be decoded or validated.
 * 백업 암호화 메타데이터 디코딩·검증 실패 오류.
 */
export class EncryptionMetaError extends Error {
  readonly reason: "parse" | "incomplete";

  /**
   * Creates an encryption metadata error with a structured failure reason.
   * 구조화된 실패 사유를 담은 암호화 메타데이터 오류 생성.
   *
   * @param message - Human-readable error message. 오류 메시지.
   * @param reason - Whether JSON parsing or schema validation failed. JSON 파싱 또는 스키마 검증 실패 구분.
   * @param cause - Optional underlying cause error. 선택적 원인 오류.
   */
  constructor(message: string, reason: "parse" | "incomplete", cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "EncryptionMetaError";
    this.reason = reason;
  }
}

/**
 * Discriminated union representing a decoded backup archive entry.
 * 디코딩된 백업 아카이브 엔트리 판별 유니온.
 */
export type DecodedEntry =
  | {
      readonly kind: "encryption";
      readonly metadata: EncryptionMeta;
    }
  | {
      readonly kind: "database";
      readonly data: Uint8Array;
    }
  | {
      readonly kind: "databaseStream";
      readonly name: string;
      readonly normalizedName: string;
      readonly data: Uint8Array;
    }
  | {
      readonly kind: "inlay";
      readonly key: string;
      readonly data: Uint8Array;
    }
  | {
      readonly kind: "coldStorage";
      readonly key: string;
      readonly name: string;
      readonly value: unknown;
    }
  | {
      readonly kind: "pluginColdStorage";
      readonly key: string;
      readonly name: string;
      readonly value: unknown;
    }
  | {
      readonly kind: "coldStorageParseError";
      readonly key: string;
      readonly name: string;
      readonly error: unknown;
    }
  | {
      readonly kind: "asset";
      readonly path: string;
      readonly data: Uint8Array;
    };

/**
 * Outcome returned when restoring one inlay backup entry.
 * 인레이 백업 엔트리 하나를 복원했을 때 반환되는 결과.
 */
export type InlayRestoreResult =
  | { status: "restored" }
  | { status: "invalid"; error: unknown }
  | { status: "storage-error"; error: unknown };

export interface AbortableSink extends FragmentSink {
  abort(): Promise<void>;
}

export interface EncryptionState {
  type: "none" | "account";
  time?: number;
}

/**
 * Host persistence and decoding port consumed by archive restoration.
 * 아카이브 복원이 사용하는 호스트 영속화·디코딩 포트.
 *
 * @typeParam TSink - Abortable streaming fragment sink type. 중단 가능한 스트리밍 프래그먼트 싱크 타입.
 */
export interface ArchiveHost<TSink extends AbortableSink>
  extends SinkFactory<TSink> {
  decodeStreamValue(
    data: Uint8Array,
    entryName: string,
    encryption: EncryptionState,
  ): Promise<unknown>;
  decodeRawDatabase(data: Uint8Array): Promise<unknown>;
  restoreInlay(key: string, data: Uint8Array): Promise<InlayRestoreResult>;
  restoreColdStorage(key: string, value: unknown): Promise<boolean>;
  restorePluginColdStorage?(key: string, value: unknown): Promise<boolean>;
  restoreAsset(path: string, data: Uint8Array): Promise<void>;
  flushAssets(): Promise<void>;
  resetStreamStorage?(): void;
}

export type ArchiveDiagnostic =
  | { readonly kind: "encryptionParseError"; readonly error: unknown }
  | {
      readonly kind: "invalidInlay";
      readonly key: string;
      readonly error: unknown;
    }
  | {
      readonly kind: "inlayStorageError";
      readonly key: string;
      readonly error: unknown;
    }
  | {
      readonly kind: "invalidColdStorage";
      readonly key: string;
      readonly entryName: string;
    }
  | {
      readonly kind: "coldStorageParseError";
      readonly key: string;
      readonly entryName: string;
      readonly error: unknown;
    }
  | { readonly kind: "extensionEntry"; readonly name: string }
  | { readonly kind: "containerFallback"; readonly error: unknown };

/**
 * Parses raw encryption metadata JSON text into a decoded entry.
 * 원시 암호화 메타데이터 JSON 텍스트를 디코딩된 엔트리로 파싱한다.
 *
 * @param text - UTF-8 JSON text from the encryption entry. 암호화 엔트리의 UTF-8 JSON 텍스트.
 * @returns Validated encryption entry. 검증된 암호화 엔트리.
 */
export function decodeEncryptionMetaEntry(text: string): DecodedEntry {
  let parsed: ReturnType<typeof encryptionMetaSchema.safeParse>;
  try {
    const raw: unknown = JSON.parse(text);
    parsed = encryptionMetaSchema.safeParse(raw);
  } catch (error) {
    throw new EncryptionMetaError(
      "This backup is encrypted, but its encryption metadata is invalid.",
      "parse",
      error,
    );
  }

  if (!parsed.success) {
    throw new EncryptionMetaError(
      "This backup is encrypted, but its encryption metadata is incomplete.",
      "incomplete",
    );
  }

  return { kind: "encryption", metadata: parsed.data };
}

/**
 * Parses a cold-storage JSON entry and classifies it as standard or plugin cold storage.
 * 콜드 스토리지 JSON 엔트리를 파싱하고 일반 또는 플러그인 콜드 스토리지로 분류한다.
 *
 * @param key - Validated cold-storage backup key. 검증된 콜드 스토리지 백업 키.
 * @param name - Archive entry name. 아카이브 엔트리 이름.
 * @param text - UTF-8 JSON text. UTF-8 JSON 텍스트.
 * @returns Classified decoded entry or parse-error entry. 분류된 디코딩 엔트리 또는 파싱 오류 엔트리.
 */
export function decodeColdStorageEntry(
  key: string,
  name: string,
  text: string,
): DecodedEntry {
  try {
    const value: unknown = JSON.parse(text);
    if (!isColdStorageBackupData(value)) {
      return { kind: "pluginColdStorage", key, name, value };
    }
    return { kind: "coldStorage", key, name, value };
  } catch (error) {
    return { kind: "coldStorageParseError", key, name, error };
  }
}

/**
 * Extracts a non-null object reference from a decoded fallback database value.
 * 디코딩된 폴백 데이터베이스 값에서 null이 아닌 객체 참조를 추출한다.
 *
 * @param value - Decoded raw database candidate. 디코딩된 원시 데이터베이스 후보 값.
 * @returns Object reference when valid, otherwise `null`. 유효하면 객체 참조, 아니면 `null`.
 */
export function readDecodedDatabaseObject(value: unknown): object | null {
  if (!value || typeof value !== "object") return null;
  return value;
}

/**
 * Extracts the underlying `cause` from an {@link EncryptionMetaError} when its
 * failure reason is `"parse"`.
 * 실패 사유가 `"parse"`일 때 {@link EncryptionMetaError}의 원인(`cause`)을 추출한다.
 *
 * @param error - Caught error value. 포착된 오류 값.
 * @returns Diagnostic event if it is a parse error, otherwise `null`. 파싱 오류면 진단 이벤트, 아니면 `null`.
 */
export function readEncryptionParseDiagnostic(
  error: unknown,
): ArchiveDiagnostic | null {
  if (error instanceof EncryptionMetaError && error.reason === "parse") {
    return { kind: "encryptionParseError", error: error.cause };
  }
  return null;
}

/**
 * Invokes `host.decodeStreamValue` and passes the opaque decoded entry payload
 * directly into `accept` without exposing `unknown` to callers.
 * `host.decodeStreamValue`를 호출하고 디코딩된 불투명 페이로드를 호출자에 `unknown`을
 * 노출하지 않고 `accept`로 전달한다.
 *
 * @param host - Archive host port. 아카이브 호스트 포트.
 * @param input - Stream entry decode parameters. 스트림 엔트리 디코딩 매개변수.
 * @param accept - Consumer callback accepting the decoded entry value. 디코딩된 엔트리 값을 수락하는 콜백.
 * @returns Accepted result returned by `accept`. `accept`가 반환한 수락 결과.
 */
export async function decodeAndAcceptStreamEntry<
  TSink extends AbortableSink,
  TResult,
>(
  host: ArchiveHost<TSink>,
  input: {
    data: Uint8Array;
    entryName: string;
    encryption: EncryptionState;
  },
  accept: (value: unknown) => Promise<TResult>,
): Promise<TResult> {
  const value: unknown = await host.decodeStreamValue(
    input.data,
    input.entryName,
    input.encryption,
  );
  return await accept(value);
}

/**
 * Decodes a raw fallback database via `host.decodeRawDatabase` and validates
 * that it is a non-null object.
 * `host.decodeRawDatabase`로 원시 폴백 데이터베이스를 디코딩하고 null이 아닌 객체인지 검증한다.
 *
 * @param host - Archive host port. 아카이브 호스트 포트.
 * @param rawBytes - Raw backup bytes. 원시 백업 바이트.
 * @returns Decoded database object, or `null` when invalid. 디코딩된 데이터베이스 객체 또는 유효하지 않으면 `null`.
 */
export async function decodeRawDatabaseObject<TSink extends AbortableSink>(
  host: ArchiveHost<TSink>,
  rawBytes: Uint8Array,
): Promise<object | null> {
  const rawDatabase: unknown = await host.decodeRawDatabase(rawBytes);
  return readDecodedDatabaseObject(rawDatabase);
}
