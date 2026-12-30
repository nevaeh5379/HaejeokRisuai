// Legacy single-setting row codec: one value per `system.settings`-style row.

import { encodeJsonValue } from "../../postgres/jsonCodec.ts";
import { decodeJson } from "./relationalCodecCore.ts";

/** One legacy setting row: a typed scalar column plus a JSON fallback. */
export type LegacySettingRow = {
  key: string;
  value_type: "null" | "text" | "number" | "boolean" | "json";
  text_value: string | null;
  number_value: number | null;
  boolean_value: boolean | null;
  json_value?: unknown;
};

const EMPTY_COLUMNS = {
  text_value: null,
  number_value: null,
  boolean_value: null,
} as const;

/**
 * Encodes one setting value into its legacy typed row.
 * 설정 값 하나를 레거시 타입별 행으로 인코딩한다.
 *
 * @param key - Setting key. 설정 키.
 * @param value - Setting value to encode. 인코딩할 설정 값.
 * @returns Encoded legacy setting row. 인코딩된 레거시 설정 행.
 */
export function encodeSetting(key: string, value: unknown): LegacySettingRow {
  const base = { key, ...EMPTY_COLUMNS };
  if (value === null || value === undefined) {
    return { ...base, value_type: "null" };
  }
  if (typeof value === "string" && !value.includes("\0")) {
    return { ...base, value_type: "text", text_value: value };
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return { ...base, value_type: "number", number_value: value };
  }
  if (typeof value === "boolean") {
    return { ...base, value_type: "boolean", boolean_value: value };
  }
  return {
    ...base,
    value_type: "json",
    json_value: encodeJsonValue(value) ?? null,
  };
}

/**
 * Decodes one legacy setting row back into its value.
 * 레거시 설정 행 하나를 원래 값으로 디코딩한다.
 *
 * @param row - Stored legacy setting row. 저장된 레거시 설정 행.
 * @returns Decoded setting value. 디코딩된 설정 값.
 */
export function decodeSetting(row: LegacySettingRow): unknown {
  const kind: string = row.value_type;
  switch (row.value_type) {
    case "null":
      return null;
    case "text":
      return row.text_value;
    case "number":
      return Number(row.number_value);
    case "boolean":
      return row.boolean_value;
    case "json":
      return decodeJson(row.json_value);
    default:
      throw new Error(`Unknown SQLite setting type: ${kind}`);
  }
}
