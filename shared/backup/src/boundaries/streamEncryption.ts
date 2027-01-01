export type StreamingBackupValueEncoder = (
  value: unknown,
) => Promise<Uint8Array>;

export type StreamingBackupValueDecoder = (
  data: Uint8Array,
) => Promise<unknown>;

export type LegacyStreamingBackupDecrypt = (
  data: Uint8Array,
  secret: string,
) => Promise<Uint8Array>;

export interface StreamingBackupValueDecodeOptions {
  secret: string;
  decryptLegacy: LegacyStreamingBackupDecrypt;
}

/**
 * Serializes a streamed database value and optionally encrypts its entry.
 * 스트리밍 데이터베이스 값을 직렬화하고 선택적으로 엔트리를 암호화한다.
 *
 * @param input - Payload, entry name, encoder, encryptor, and optional secret. 페이로드·엔트리 이름·인코더·암호화기·선택적 비밀키.
 * @returns Encoded (and optionally encrypted) entry bytes. 인코딩(및 선택적 암호화)된 엔트리 바이트.
 */
export async function encodeStreamingBackupValueWithEncryptor(input: {
  value: unknown;
  entryName: string;
  encode: StreamingBackupValueEncoder;
  encrypt: (
    data: Uint8Array,
    secret: string,
    entryName: string,
  ) => Promise<Uint8Array>;
  secret?: string;
}): Promise<Uint8Array> {
  const encoded: Uint8Array = await input.encode(input.value);
  if (!input.secret) return encoded;
  return await input.encrypt(encoded, input.secret, input.entryName);
}

/**
 * Decrypts a streamed database entry using its authenticated envelope or legacy
 * decryptor, then decodes its value.
 * 인증된 엔벨로프 또는 레거시 복호화기로 스트리밍 데이터베이스 엔트리를 복호화한 뒤 값을 디코딩한다.
 *
 * @param input - Raw bytes, entry name, decoder, decryptor, header check, and optional options. 원시 바이트·엔트리 이름·디코더·복호화기·헤더 검사·선택적 옵션.
 * @returns Decoded streamed entry value. 디코딩된 스트림 엔트리 값.
 */
export async function decodeStreamingBackupValueWithDecryptor(input: {
  data: Uint8Array;
  entryName: string;
  decode: StreamingBackupValueDecoder;
  decrypt: (
    data: Uint8Array,
    secret: string,
    entryName: string,
  ) => Promise<Uint8Array>;
  isEncrypted: (data: Uint8Array) => boolean;
  options?: StreamingBackupValueDecodeOptions;
}): Promise<unknown> {
  let encoded: Uint8Array = input.data;
  if (input.options) {
    encoded = input.isEncrypted(input.data)
      ? await input.decrypt(input.data, input.options.secret, input.entryName)
      : await input.options.decryptLegacy(input.data, input.options.secret);
  }

  return await input.decode(encoded);
}
