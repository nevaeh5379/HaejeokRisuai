import {
  decodeColdStorageEntry,
  decodeEncryptionMetaEntry,
  EncryptionMetaError,
  encryptionMetaSchema,
  type DecodedEntry,
  type EncryptionMeta,
} from "../boundaries/restoreBoundary.ts";
import {
  getColdStorageBackupKey,
  getInlayBackupKey,
  normalizeBackupAssetPath,
  type BackupEntryClassification,
} from "../container/entryPolicy.ts";

export {
  EncryptionMetaError,
  encryptionMetaSchema,
  type DecodedEntry,
  type EncryptionMeta,
};

/**
 * Decodes classified backup entries into strongly typed domain values without
 * invoking persistence callbacks or copying payload bytes.
 * 콜백 호출이나 바이트 복사 없이 분류된 엔트리를 타입 지정 도메인 값으로 디코딩.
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
    return decodeEncryptionMetaEntry(this.decoder.decode(data));
  }

  private decodeColdStorage(name: string, data: Uint8Array): DecodedEntry {
    const key: string | null = getColdStorageBackupKey(name);
    if (!key) {
      throw new Error(`Invalid cold storage backup entry: ${name}`);
    }
    return decodeColdStorageEntry(key, name, this.decoder.decode(data));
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
