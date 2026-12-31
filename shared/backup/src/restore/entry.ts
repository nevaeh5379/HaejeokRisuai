import { z } from "zod";
import { isColdStorageBackupData } from "../format/coldStorage.ts";
import {
  getColdStorageBackupKey,
  getInlayBackupKey,
  normalizeBackupAssetPath,
  type BackupEntryClassification,
} from "../container/entryPolicy.ts";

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
 * Decodes classified backup entries into strongly typed domain values without
 * invoking persistence callbacks or copying payload bytes.
 * 콜백 호출이나 바이트 복사 없이 분류된 엔트리를 타입 지정 도메인 값으로 디코딩.
 *
 * @example
 * ```ts
 * // Decode one archive item and dispatch by kind / 아카이브 항목 디코딩 후 kind별 분기
 * const decoder = new EntryDecoder();
 * const decoded = decoder.decode(item.entry.name, item.data, item.classification);
 * switch (decoded.kind) {
 *   case "database":
 *     pendingDb = decoded.data;
 *     break;
 *   case "asset":
 *     await saveAsset(decoded.path, decoded.data);
 *     break;
 * }
 * ```
 */
export class EntryDecoder {
  private readonly decoder: TextDecoder;

  /**
   * Creates an entry decoder with an optional reusable `TextDecoder`.
   * 선택적 재사용 `TextDecoder`로 엔트리 디코더 생성.
   *
   * @param decoder - Optional UTF-8 decoder instance. 선택적 UTF-8 디코더 인스턴스.
   */
  constructor(decoder?: TextDecoder) {
    this.decoder = decoder ?? new TextDecoder();
  }

  private decodeEncryption(data: Uint8Array): DecodedEntry {
    let parsed: ReturnType<typeof encryptionMetaSchema.safeParse>;
    try {
      parsed = encryptionMetaSchema.safeParse(
        JSON.parse(this.decoder.decode(data)),
      );
    } catch (error: unknown) {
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

  private decodeColdStorage(name: string, data: Uint8Array): DecodedEntry {
    const key: string | null = getColdStorageBackupKey(name);
    if (!key) {
      throw new Error(`Invalid cold storage backup entry: ${name}`);
    }

    try {
      const value: unknown = JSON.parse(this.decoder.decode(data));
      if (!isColdStorageBackupData(value)) {
        return { kind: "pluginColdStorage", key, name, value };
      }
      return { kind: "coldStorage", key, name, value };
    } catch (error: unknown) {
      return { kind: "coldStorageParseError", key, name, error };
    }
  }

  private decodeDatabaseStream(
    name: string,
    data: Uint8Array,
    normalized: string | null,
  ): DecodedEntry {
    if (!normalized) {
      throw new Error(`Invalid streaming database entry name: ${name}`);
    }
    return { kind: "databaseStream", name, normalizedName: normalized, data };
  }

  private decodeInlay(name: string, data: Uint8Array): DecodedEntry {
    const key: string | null = getInlayBackupKey(name);
    if (!key) {
      throw new Error(`Invalid inlay backup entry: ${name}`);
    }
    return { kind: "inlay", key, data };
  }

  /**
   * Decodes one classified backup archive entry into a discriminated domain union.
   * 분류된 백업 엔트리 1개를 판별 도메인 유니온으로 디코딩.
   *
   * @param name - Entry path name from the archive container. 아카이브 컨테이너 엔트리 경로 이름.
   * @param data - Raw entry payload bytes. 원본 엔트리 페이로드 바이트.
   * @param classification - Pre-computed entry classification metadata. 사전 계산된 엔트리 분류 메타데이터.
   * @returns Decoded domain entry union. 디코딩된 도메인 엔트리 유니온.
   * @throws {@link EncryptionMetaError} When account encryption metadata is malformed or incomplete. 계정 암호화 메타데이터 손상·불완전 시.
   * @throws Error when an entry name is invalid or an unsupported extension entry is passed. 엔트리 이름 오류 또는 미지원 확장 엔트리 전달 시.
   */
  decode(
    name: string,
    data: Uint8Array,
    classification: BackupEntryClassification,
  ): DecodedEntry {
    switch (classification.kind) {
      case "encryption":
        return this.decodeEncryption(data);
      case "database":
        return { kind: "database", data };
      case "databaseStream":
        return this.decodeDatabaseStream(name, data, classification.normalized);
      case "inlay":
        return this.decodeInlay(name, data);
      case "coldStorage":
        return this.decodeColdStorage(name, data);
      case "asset":
        return { kind: "asset", path: normalizeBackupAssetPath(name), data };
      case "extension":
        throw new Error(`Unsupported backup extension entry: ${name}`);
      case "invalid":
        throw new Error(`Invalid backup entry path: ${name}`);
    }
  }
}
