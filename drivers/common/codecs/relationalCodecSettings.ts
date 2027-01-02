// Legacy single-setting row codec: one value per `system.settings`-style row.
// 레거시 단일 설정 행 코덱: `system.settings` 계열 행 하나에 값 하나.

import { decodeJsonValue, encodeJsonValue } from "../../postgres/jsonCodec.ts";

/** Concrete JSON-setting value supported by the legacy row codec. 레거시 행 코덱이 지원하는 구체 JSON 설정 값. */
export type LegacySettingValue =
  | null
  | string
  | number
  | boolean
  | object;

/** One legacy setting row: a typed scalar column plus a JSON fallback. */
export type LegacySettingRow = {
  key: string;
  value_type: "null" | "text" | "number" | "boolean" | "json";
  text_value: string | null;
  number_value: number | null;
  boolean_value: boolean | null;
  json_value?: LegacySettingValue;
};

const EMPTY_COLUMNS = {
  text_value: null,
  number_value: null,
  boolean_value: null,
} as const;

/** Normalizes a dynamically encoded JSON result into a concrete legacy value. 동적으로 인코딩된 JSON 결과를 구체 레거시 값으로 정규화한다. */
function encodeSettingJson(value: LegacySettingValue): LegacySettingValue {
  const encoded = encodeJsonValue(value);
  if (encoded === null || encoded === undefined) return null;
  if (
    typeof encoded === "string" ||
    typeof encoded === "number" ||
    typeof encoded === "boolean"
  ) {
    return encoded;
  }
  return encoded;
}

/** Normalizes a decoded JSON result into a concrete legacy value. 디코딩된 JSON 결과를 구체 레거시 값으로 정규화한다. */
function decodeSettingJson(value: LegacySettingValue | undefined): LegacySettingValue {
  const decoded = decodeJsonValue(value);
  if (decoded === undefined) return null;
  if (
    decoded === null ||
    typeof decoded === "string" ||
    typeof decoded === "number" ||
    typeof decoded === "boolean"
  ) {
    return decoded;
  }
  return decoded;
}

/** Encodes one setting value into its legacy typed row. 설정 값 하나를 레거시 타입별 행으로 인코딩한다. */
export function encodeSetting(
  key: string,
  value: LegacySettingValue | undefined,
): LegacySettingRow {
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
    json_value: encodeSettingJson(value),
  };
}

/** Decodes one legacy setting row back into its value. 레거시 설정 행 하나를 원래 값으로 디코딩한다. */
export function decodeSetting(row: LegacySettingRow): LegacySettingValue {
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
      return decodeSettingJson(row.json_value);
    default:
      throw new Error(`Unknown setting type: ${String(row.value_type)}`);
  }
}
