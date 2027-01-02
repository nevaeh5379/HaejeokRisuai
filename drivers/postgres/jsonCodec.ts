import { decodeJsonValue, encodeJsonValue } from "./boundaries/jsonCodec.ts";

// Persisted tag values must remain compatible with previously stored data.
const SCRIPT_TAG = "__risu_pg_script_utf16le_v1_8e81b0b9__:";

/**
 * Encodes a plugin script containing NUL or lone surrogates using UTF-16LE base64.
 * NUL 또는 단독 서로게이트가 포함된 플러그인 스크립트를 UTF-16LE base64로 인코딩한다.
 *
 * @param script - Raw plugin script source. 원시 플러그인 스크립트 소스.
 * @returns Storage-safe script string. 저장소 안전 스크립트 문자열.
 */
function encodeScript(script: string): string {
  if (canUseText(script) && !script.startsWith(SCRIPT_TAG)) return script;
  return SCRIPT_TAG + Buffer.from(script, "utf16le").toString("base64");
}

/**
 * Decodes a UTF-16LE base64 encoded plugin script back to its original string.
 * UTF-16LE base64로 인코딩된 플러그인 스크립트를 원본 문자열로 디코딩한다.
 *
 * @param script - Stored plugin script string. 저장된 플러그인 스크립트 문자열.
 * @returns Decoded plugin script source. 디코딩된 플러그인 스크립트 소스.
 */
function decodeScript(script: string): string {
  if (!script.startsWith(SCRIPT_TAG)) return script;
  const encoded = script.slice(SCRIPT_TAG.length);
  const buffer = Buffer.from(encoded, "base64");
  if (buffer.length % 2 !== 0 || buffer.toString("base64") !== encoded) {
    return script;
  }
  return buffer.toString("utf16le");
}

/**
 * Returns whether a string can be stored directly as UTF-8 text in Postgres.
 * 문자열을 Postgres UTF-8 텍스트로 직접 저장할 수 있는지 반환한다.
 *
 * @param value - String to inspect. 검사할 문자열.
 * @returns `true` when free of NUL bytes and lone surrogates. NUL과 단독 서로게이트가 없으면 `true`.
 */
function canUseText(value: string): boolean {
  if (value.includes("\0")) return false;
  // A UTF-8 round trip fails exactly for lone surrogates, the same values
  // `String.prototype.isWellFormed` rejects, without needing a lib hook.
  return Buffer.from(value, "utf8").toString("utf8") === value;
}

export {
  canUseText,
  decodeScript,
  decodeJsonValue,
  encodeScript,
  encodeJsonValue,
};
