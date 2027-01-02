const SHARED_TEXT_ENCODER = new TextEncoder();

export interface AccountBackupEncryptionMetadata {
  time: number;
  type: "account";
  databaseEncryption?: string;
}

export interface PrepareAccountBackupEncryptionOptions {
  enabled: boolean;
  metadataEntryName: string;
  requestKey(time: number): Promise<string>;
  write(name: string, data: Uint8Array): Promise<void>;
  databaseEncryption?: string;
  now?(): number;
}

/**
 * Requests an account-backup key and writes its portable metadata entry.
 * 계정 백업 키를 요청하고 포터블 메타데이터 엔트리를 기록한다.
 *
 * @param options - Encryption configuration and key/write callbacks. 암호화 설정 및 키 요청·쓰기 콜백.
 * @returns Non-empty encryption key when enabled, otherwise `undefined`. 활성화 시 비어 있지 않은 암호화 키, 비활성화 시 `undefined`.
 */
export async function prepareAccountBackupEncryption(
  options: PrepareAccountBackupEncryptionOptions,
): Promise<string | undefined> {
  if (!options.enabled) return undefined;

  const time: number = (options.now ?? Date.now)();
  const key: string = await options.requestKey(time);
  if (key.length === 0) {
    throw new Error("The backup encryption service returned an invalid key");
  }
  const metadata: AccountBackupEncryptionMetadata = {
    time,
    type: "account",
    ...(options.databaseEncryption
      ? { databaseEncryption: options.databaseEncryption }
      : {}),
  };
  const encoded: Uint8Array = SHARED_TEXT_ENCODER.encode(
    JSON.stringify(metadata),
  );
  await options.write(options.metadataEntryName, encoded);
  return key;
}
