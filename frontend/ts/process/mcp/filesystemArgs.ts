import type { JsonObject, JsonValue } from "@risuai/protocol/json.ts";
import { z } from "zod";
import type { RPCToolCallContent } from "./mcplib";

const BLOCKED_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

const searchFilesArgsSchema = z.object({
  pattern: z.string().optional().catch(undefined),
  content: z.string().optional().catch(undefined),
  path: z.string().optional().catch(undefined),
  maxDepth: z.number().optional().catch(undefined),
  caseSensitive: z.boolean().optional().catch(undefined),
});

/**
 * Reads an own enumerable property value from a JSON object while blocking prototype-related keys.
 * 프로토타입 관련 키를 차단하면서 JSON 객체의 고유 열거 가능 속성 값을 읽는다.
 */
function readOwnField(obj: JsonObject, key: string): JsonValue | undefined {
  if (BLOCKED_KEYS.has(key)) return undefined;
  for (const [entryKey, value] of Object.entries(obj)) {
    if (entryKey === key) return value;
  }
  return undefined;
}

export type SearchFilesArgs = {
  pattern?: string;
  content?: string;
  path: string;
  maxDepth: number;
  caseSensitive: boolean;
};

export function noDirectoryResult(): RPCToolCallContent[] {
  return [
    {
      type: "text",
      text: "No directory available. Directory selection may have been cancelled or failed.",
    },
  ];
}

export function readStringField(
  obj: JsonObject,
  key: string,
): string | undefined {
  const value = readOwnField(obj, key);
  return typeof value === "string" ? value : undefined;
}

export function readNumberField(
  obj: JsonObject,
  key: string,
): number | undefined {
  const value = readOwnField(obj, key);
  return typeof value === "number" ? value : undefined;
}

export function readBooleanField(
  obj: JsonObject,
  key: string,
): boolean | undefined {
  const value = readOwnField(obj, key);
  return typeof value === "boolean" ? value : undefined;
}

export function parseSearchFilesArgs(obj: JsonObject): SearchFilesArgs {
  const parsed = searchFilesArgsSchema.safeParse(obj);
  const data = parsed.success ? parsed.data : {};
  return {
    pattern: data.pattern,
    content: data.content,
    path: data.path || "",
    maxDepth: data.maxDepth || 10,
    caseSensitive: data.caseSensitive || false,
  };
}
