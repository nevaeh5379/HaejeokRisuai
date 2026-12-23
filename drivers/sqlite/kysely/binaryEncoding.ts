import { hashAuthorNote } from "../../../shared/protocol/src/authorNotes.ts";

const BASE64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

const BASE64_LOOKUP = new Int16Array(128).fill(-1);
for (let index = 0; index < BASE64_ALPHABET.length; index++) {
  BASE64_LOOKUP[BASE64_ALPHABET.charCodeAt(index)] = index;
}

const STRING_CHUNK_SIZE = 8192;

/**
 * Encodes bytes to Base64 using the global `btoa` API in safe string chunks.
 * 안전한 문자열 청크 단위로 전역 `btoa` API를 사용해 바이트 배열을 Base64로 인코딩한다.
 *
 * @param bytes - Input byte sequence. 입력 바이트 시퀀스.
 * @returns Standard Base64 representation. 표준 Base64 문자열.
 */
function encodeBytesWithBtoa(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += STRING_CHUNK_SIZE) {
    const end = Math.min(bytes.length, offset + STRING_CHUNK_SIZE);
    let chunk = "";
    for (let index = offset; index < end; index++) {
      chunk += String.fromCharCode(bytes[index]);
    }
    binary += chunk;
  }
  return btoa(binary);
}

/**
 * Encodes bytes to standard Base64 without relying on `btoa` or Node `Buffer`.
 * `btoa`나 Node `Buffer`에 의존하지 않고 바이트 배열을 표준 Base64 문자열로 인코딩한다.
 *
 * @param bytes - Input byte sequence. 입력 바이트 시퀀스.
 * @returns Standard Base64 representation. 표준 Base64 문자열.
 */
function encodeBytesManualBase64(bytes: Uint8Array): string {
  let output = "";
  let index = 0;
  while (index < bytes.length) {
    const a = bytes[index++];
    const hasB = index < bytes.length;
    const b = hasB ? bytes[index++] : 0;
    const hasC = index < bytes.length;
    const c = hasC ? bytes[index++] : 0;

    const triplet = (a << 16) | (b << 8) | c;
    output += BASE64_ALPHABET[(triplet >>> 18) & 63];
    output += BASE64_ALPHABET[(triplet >>> 12) & 63];
    output += hasB ? BASE64_ALPHABET[(triplet >>> 6) & 63] : "=";
    output += hasC ? BASE64_ALPHABET[triplet & 63] : "=";
  }
  return output;
}

/**
 * Encodes arbitrary bytes to standard Base64 without relying on Node `Buffer`.
 * Node `Buffer`에 의존하지 않고 바이트 배열을 표준 Base64 문자열로 인코딩한다.
 *
 * @param bytes - Input byte sequence. 입력 바이트 시퀀스.
 * @returns Standard Base64 representation. 표준 Base64 문자열.
 */
export function bytesToBase64(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  if (typeof btoa === "function") return encodeBytesWithBtoa(bytes);
  return encodeBytesManualBase64(bytes);
}

/**
 * Decodes a Base64 string using the global `atob` API.
 * 전역 `atob` API를 사용해 Base64 문자열을 바이트 배열로 디코딩한다.
 *
 * @param encoded - Base64 input string. Base64 입력 문자열.
 * @returns Decoded bytes, or `null` if `atob` rejects the input. 디코딩된 바이트 배열, `atob`가 거부하면 `null`.
 */
function decodeBase64WithAtob(encoded: string): Uint8Array | null {
  let binary: string;
  try {
    binary = atob(encoded);
  } catch {
    return null;
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

/**
 * Counts trailing Base64 padding characters (`=`).
 * Base64 문자열 끝의 패딩 문자(`=`) 개수를 센다.
 *
 * @param encoded - Base64 input string. Base64 입력 문자열.
 * @returns Padding length (`0`, `1`, or `2`). 패딩 길이(`0`, `1`, 또는 `2`).
 */
function countBase64Padding(encoded: string): number {
  if (encoded.endsWith("==")) return 2;
  if (encoded.endsWith("=")) return 1;
  return 0;
}

/**
 * Looks up the 6-bit Base64 value for an ASCII character code.
 * ASCII 문자 코드에 대응하는 6비트 Base64 값을 조회한다.
 *
 * @param code - UTF-16 code unit. UTF-16 코드 유닛.
 * @returns Value in `0..63`, or `-1` when invalid. `0..63` 범위의 값, 잘못된 문자면 `-1`.
 */
function lookupBase64Code(code: number): number {
  return code >= 0 && code < 128 ? BASE64_LOOKUP[code] : -1;
}

/**
 * Validates padding placement for a single 4-character Base64 quantum.
 * 단일 4문자 Base64 블록의 패딩 위치를 검증한다.
 *
 * @param isPad2 - Whether the third character is `=`. 세 번째 문자가 `=`인지 여부.
 * @param isPad3 - Whether the fourth character is `=`. 네 번째 문자가 `=`인지 여부.
 * @param isFinal - Whether this is the final quantum in the string. 문자열의 마지막 블록인지 여부.
 * @returns `true` when padding placement is valid. 패딩 위치가 올바르면 `true`.
 */
function hasValidBase64Padding(
  isPad2: boolean,
  isPad3: boolean,
  isFinal: boolean,
): boolean {
  if (isPad2 && !isPad3) return false;
  return (!isPad2 && !isPad3) || isFinal;
}

/**
 * Decodes one 4-character Base64 quantum into a 24-bit triplet and output byte count.
 * 4문자 Base64 블록 하나를 24비트 값과 출력 바이트 수로 디코딩한다.
 *
 * @param encoded - Base64 input string. Base64 입력 문자열.
 * @param index - Starting offset of the quantum. 블록 시작 오프셋.
 * @param isFinal - Whether this is the final quantum. 마지막 블록인지 여부.
 * @returns Decoded triplet and byte count, or `null` if invalid. 디코딩된 값과 바이트 수, 잘못되면 `null`.
 */
function decodeBase64Quad(
  encoded: string,
  index: number,
  isFinal: boolean,
): { readonly triplet: number; readonly byteCount: number } | null {
  const v0 = lookupBase64Code(encoded.charCodeAt(index));
  const v1 = lookupBase64Code(encoded.charCodeAt(index + 1));
  const c2 = encoded.charCodeAt(index + 2);
  const c3 = encoded.charCodeAt(index + 3);
  const isPad2 = c2 === 61;
  const isPad3 = c3 === 61;
  if (!hasValidBase64Padding(isPad2, isPad3, isFinal)) return null;

  const v2 = isPad2 ? 0 : lookupBase64Code(c2);
  const v3 = isPad3 ? 0 : lookupBase64Code(c3);
  if ((v0 | v1 | v2 | v3) < 0) return null;

  const triplet = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
  const byteCount = 3 - (isPad2 ? 1 : 0) - (isPad3 ? 1 : 0);
  return { triplet, byteCount };
}

/**
 * Decodes a strict standard Base64 string without relying on `atob` or Node `Buffer`.
 * `atob`나 Node `Buffer`에 의존하지 않고 엄격한 표준 Base64 문자열을 디코딩한다.
 *
 * @param encoded - Base64 input string with length divisible by 4. 길이가 4의 배수인 Base64 입력 문자열.
 * @returns Decoded bytes, or `null` if invalid. 디코딩된 바이트 배열, 잘못된 입력이면 `null`.
 */
function decodeBase64Manual(encoded: string): Uint8Array | null {
  const padding = countBase64Padding(encoded);
  const bytes = new Uint8Array((encoded.length / 4) * 3 - padding);
  let outIndex = 0;

  for (let index = 0; index < encoded.length; index += 4) {
    const quad = decodeBase64Quad(encoded, index, index + 4 === encoded.length);
    if (!quad) return null;
    bytes[outIndex++] = (quad.triplet >>> 16) & 0xff;
    if (quad.byteCount >= 2) bytes[outIndex++] = (quad.triplet >>> 8) & 0xff;
    if (quad.byteCount === 3) bytes[outIndex++] = quad.triplet & 0xff;
  }

  return bytes;
}

/**
 * Decodes a strict standard Base64 string into bytes without relying on Node `Buffer`.
 * Node `Buffer`에 의존하지 않고 엄격한 표준 Base64 문자열을 바이트 배열로 디코딩한다.
 *
 * @param encoded - Base64 input string. Base64 입력 문자열.
 * @returns Decoded bytes, or `null` if the input is not valid canonical Base64. 디코딩된 바이트 배열, 유효한 표준 Base64가 아니면 `null`.
 */
export function tryBase64ToBytes(encoded: string): Uint8Array | null {
  if (encoded.length === 0) return new Uint8Array(0);
  if (encoded.length % 4 !== 0) return null;
  if (typeof atob === "function") return decodeBase64WithAtob(encoded);
  return decodeBase64Manual(encoded);
}

/**
 * Decodes a Base64 string into bytes, throwing on invalid input.
 * Base64 문자열을 바이트 배열로 디코딩하며 잘못된 입력이면 예외를 던진다.
 *
 * @param encoded - Base64 input string. Base64 입력 문자열.
 * @returns Decoded bytes. 디코딩된 바이트 배열.
 */
export function base64ToBytes(encoded: string): Uint8Array {
  const bytes = tryBase64ToBytes(encoded);
  if (bytes === null) {
    throw new Error("Invalid Base64 value in relational storage");
  }
  return bytes;
}

/**
 * Encodes a JavaScript UTF-16 string into little-endian UTF-16 bytes.
 * JavaScript UTF-16 문자열을 리틀 엔디안 UTF-16 바이트 배열로 인코딩한다.
 *
 * @param value - Input string. 입력 문자열.
 * @returns UTF-16LE bytes. UTF-16LE 바이트 배열.
 */
export function encodeUtf16LeBytes(value: string): Uint8Array {
  const bytes = new Uint8Array(value.length * 2);
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    bytes[index * 2] = code & 0xff;
    bytes[index * 2 + 1] = code >>> 8;
  }
  return bytes;
}

/**
 * Decodes little-endian UTF-16 bytes into a JavaScript string without risking
 * call-stack overflow on large messages.
 * 대용량 메시지에서 호출 스택 오버플로 없이 리틀 엔디안 UTF-16 바이트 배열을 문자열로 디코딩한다.
 *
 * @param bytes - Input UTF-16LE byte sequence. 입력 UTF-16LE 바이트 시퀀스.
 * @returns Decoded string. 디코딩된 문자열.
 */
export function decodeUtf16LeBytes(bytes: Uint8Array): string {
  if (bytes.length % 2 !== 0) {
    throw new Error("Invalid UTF-16LE byte length");
  }
  let result = "";
  for (let offset = 0; offset < bytes.length; offset += STRING_CHUNK_SIZE * 2) {
    const end = Math.min(bytes.length, offset + STRING_CHUNK_SIZE * 2);
    let chunk = "";
    for (let index = offset; index < end; index += 2) {
      chunk += String.fromCharCode(bytes[index] | (bytes[index + 1] << 8));
    }
    result += chunk;
  }
  return result;
}

/**
 * Encodes a string as Base64-wrapped UTF-16LE bytes.
 * 문자열을 Base64로 감싼 UTF-16LE 바이트 문자열로 인코딩한다.
 *
 * @param value - Input string. 입력 문자열.
 * @returns Base64-encoded UTF-16LE string. Base64로 인코딩된 UTF-16LE 문자열.
 */
export function encodeUtf16LeBase64(value: string): string {
  return bytesToBase64(encodeUtf16LeBytes(value));
}

/**
 * Decodes a Base64-wrapped UTF-16LE string strictly, returning `null` if invalid
 * or non-canonical.
 * Base64로 감싼 UTF-16LE 문자열을 엄격하게 디코딩하며 잘못되거나 비정규 형식이면 `null`을 반환한다.
 *
 * @param encoded - Base64 UTF-16LE string. Base64 UTF-16LE 문자열.
 * @returns Decoded string, or `null` on invalid input. 디코딩된 문자열, 잘못된 입력이면 `null`.
 */
export function tryDecodeUtf16LeBase64(encoded: string): string | null {
  const bytes = tryBase64ToBytes(encoded);
  if (!bytes || bytes.length % 2 !== 0 || bytesToBase64(bytes) !== encoded) {
    return null;
  }
  return decodeUtf16LeBytes(bytes);
}

/**
 * Decodes a Base64-wrapped UTF-16LE string, throwing on invalid input.
 * Base64로 감싼 UTF-16LE 문자열을 디코딩하며 잘못된 입력이면 예외를 던진다.
 *
 * @param encoded - Base64 UTF-16LE string. Base64 UTF-16LE 문자열.
 * @returns Decoded string. 디코딩된 문자열.
 */
export function decodeUtf16LeBase64(encoded: string): string {
  const bytes = base64ToBytes(encoded);
  return decodeUtf16LeBytes(bytes);
}

/**
 * Checks whether a JavaScript string contains no lone UTF-16 surrogates, making
 * it lossless when encoded as UTF-8.
 * JavaScript 문자열에 단독 UTF-16 서로게이트가 없어 UTF-8로 무손실 인코딩 가능한지 확인한다.
 *
 * @param value - String to inspect. 검사할 문자열.
 * @returns `true` when every surrogate is properly paired. 모든 서로게이트가 올바르게 짝지어져 있으면 `true`.
 */
export function isValidUtf8(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      if (index + 1 >= value.length) return false;
      const next = value.charCodeAt(index + 1);
      if (next < 0xdc00 || next > 0xdfff) return false;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}

/**
 * Generates a RFC 4122 v4 UUID using the platform Web Crypto API.
 * 플랫폼 Web Crypto API를 사용해 RFC 4122 v4 UUID를 생성한다.
 *
 * @returns Newly generated UUID string. 새로 생성된 UUID 문자열.
 */
export function randomUuid(): string {
  if (typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    throw new Error("Secure random UUID generation is unavailable in this runtime");
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"));
  return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10, 16).join("")}`;
}

/**
 * Computes a lowercase SHA-256 hex digest using pure JavaScript (`@aws-crypto/sha256-js`).
 * 순수 JavaScript(`@aws-crypto/sha256-js`)로 소문자 SHA-256 16진수 해시를 계산한다.
 *
 * @param value - Input string to hash. 해시할 입력 문자열.
 * @returns Lowercase 64-character SHA-256 hex digest. 소문자 64자 SHA-256 16진수 해시.
 */
export async function sha256Hex(value: string): Promise<string> {
  return hashAuthorNote(value);
}
