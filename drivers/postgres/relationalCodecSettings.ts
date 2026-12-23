// Legacy single-setting row codec: one value per `system.settings`-style row.

import type { JsonValue } from "../../shared/protocol/json.ts";
import { decodeJson, jsonColumn } from "./relationalCodecCore.ts";

/** One legacy setting row: a typed scalar column plus a JSON fallback. */
export type LegacySettingRow = {
  key: string;
  value_type: "null" | "text" | "number" | "boolean" | "json";
  text_value: string | null;
  number_value: number | null;
  boolean_value: boolean | null;
  json_value?: JsonValue | null;
};

const EMPTY_COLUMNS = {
  text_value: null,
  number_value: null,
  boolean_value: null,
} as const;

/** Encodes one setting value into its legacy typed row. */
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
  return { ...base, value_type: "json", json_value: jsonColumn(value) };
}

/** Decodes one legacy setting row back into its value. */
export function decodeSetting(row: LegacySettingRow): unknown {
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
      throw new Error(`Unknown PostgreSQL setting type: ${row.value_type}`);
  }
}