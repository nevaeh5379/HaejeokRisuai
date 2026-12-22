import { z } from "zod";
import { isColdStorageBackupData } from "./coldStorage.ts";
import {
  getColdStorageBackupKey,
  getInlayBackupKey,
  normalizeBackupAssetPath,
  type BackupEntryClassification,
} from "./entryPolicy.ts";

export const accountBackupEncryptionMetadataSchema = z.object({
  type: z.literal("account"),
  time: z.number().finite().positive(),
});

export type AccountBackupEncryptionMetadata = z.infer<
  typeof accountBackupEncryptionMetadataSchema
>;

/**
 * Error raised when a backup encryption metadata entry cannot be decoded or validated.
 * 백업 암호화 메타데이터 엔트리를 디코딩하거나 검증할 수 없을 때 발생하는 오류입니다.
 */
export class BackupEncryptionMetadataError extends Error {
  readonly reason: "parse" | "incomplete";

  constructor(message: string, reason: "parse" | "incomplete", cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "BackupEncryptionMetadataError";
    this.reason = reason;
  }
}

export type DecodedBackupEntry =
  | {
      readonly kind: "encryption";
      readonly metadata: AccountBackupEncryptionMetadata;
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
 * 영속화 콜백을 호출하거나 페이로드 바이트를 복사하지 않고 분류된 백업 엔트리를
 * 강한 타입의 도메인 값으로 디코딩합니다.
 */
export class BackupEntryDecoder {
  private readonly textDecoder: TextDecoder;

  constructor(textDecoder?: TextDecoder) {
    this.textDecoder = textDecoder ?? new TextDecoder();
  }

  private decodeEncryption(data: Uint8Array): DecodedBackupEntry {
    let value: unknown;
    try {
      value = JSON.parse(this.textDecoder.decode(data));
    } catch (error: unknown) {
      throw new BackupEncryptionMetadataError(
        "This backup is encrypted, but its encryption metadata is invalid.",
        "parse",
        error,
      );
    }

    const parsed = accountBackupEncryptionMetadataSchema.safeParse(value);
    if (!parsed.success) {
      throw new BackupEncryptionMetadataError(
        "This backup is encrypted, but its encryption metadata is incomplete.",
        "incomplete",
      );
    }

    return { kind: "encryption", metadata: parsed.data };
  }

  private decodeColdStorage(name: string, data: Uint8Array): DecodedBackupEntry {
    const key: string | null = getColdStorageBackupKey(name);
    if (!key) {
      throw new Error(`Invalid cold storage backup entry: ${name}`);
    }

    try {
      const value: unknown = JSON.parse(this.textDecoder.decode(data));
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
  ): DecodedBackupEntry {
    if (!normalized) {
      throw new Error(`Invalid streaming database entry name: ${name}`);
    }
    return { kind: "databaseStream", name, normalizedName: normalized, data };
  }

  private decodeInlay(name: string, data: Uint8Array): DecodedBackupEntry {
    const key: string | null = getInlayBackupKey(name);
    if (!key) {
      throw new Error(`Invalid inlay backup entry: ${name}`);
    }
    return { kind: "inlay", key, data };
  }

  /**
   * Decodes one classified backup archive entry into a discriminated domain union.
   * 분류된 백업 아카이브 엔트리 하나를 판별 가능한 도메인 유니온으로 디코딩합니다.
   */
  decode(
    name: string,
    data: Uint8Array,
    classification: BackupEntryClassification,
  ): DecodedBackupEntry {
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
