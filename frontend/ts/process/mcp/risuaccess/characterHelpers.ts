import type { JsonValue } from "@risuai/protocol/json.ts";
import type {
  customscript,
  loreBook,
} from "@risuai/protocol/domain/database.ts";
import { pickHashRand } from "src/ts/util/util";

export type ReadCharacterFieldKey =
  | "name"
  | "firstMessage"
  | "desc"
  | "chaId"
  | "replaceGlobalNote"
  | "alternateGreetings"
  | "backgroundHTML";

export type WriteCharacterFieldKey = Exclude<
  ReadCharacterFieldKey,
  "chaId"
>;

export function getReadCharacterFieldKey(
  field: string,
): ReadCharacterFieldKey | undefined {
  switch (field) {
    case "name":
      return "name";
    case "greeting":
      return "firstMessage";
    case "description":
      return "desc";
    case "id":
      return "chaId";
    case "replaceGlobalNote":
      return "replaceGlobalNote";
    case "alternateGreetings":
      return "alternateGreetings";
    case "backgroundEmbedding":
      return "backgroundHTML";
    default:
      return undefined;
  }
}

export function getWriteCharacterFieldKey(
  field: string,
): WriteCharacterFieldKey | undefined {
  switch (field) {
    case "name":
      return "name";
    case "greeting":
      return "firstMessage";
    case "description":
      return "desc";
    case "replaceGlobalNote":
      return "replaceGlobalNote";
    case "alternateGreetings":
      return "alternateGreetings";
    case "backgroundEmbedding":
      return "backgroundHTML";
    default:
      return undefined;
  }
}

export function clampPagination(
  count: number = 100,
  offset: number = 0,
): { count: number; offset: number } {
  return {
    count: Math.min(Math.max(count, 1), 100),
    offset: Math.max(offset, 0),
  };
}

export function characterLorebookName(entry: loreBook): string {
  return entry.comment || "Unnamed " + pickHashRand(5515, entry.content);
}

export function characterRegexScriptName(script: customscript): string {
  return (
    script.comment ||
    "Unnamed " + pickHashRand(5515, script.in + script.out)
  );
}

export function characterAssetName(asset: [string, string, string]): string {
  return asset[0] || "Unnamed " + pickHashRand(5515, asset[1] + asset[2]);
}

export function coerceStringValue(value: JsonValue | undefined): string {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return "";
  return String(value);
}

export function coerceStringArrayValue(
  value: JsonValue | undefined,
): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const item of value) {
    if (typeof item === "string") result.push(item);
    else if (item !== null) result.push(String(item));
  }
  return result;
}
