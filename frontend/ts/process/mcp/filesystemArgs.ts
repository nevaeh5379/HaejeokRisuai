import type { JsonObject } from "@risuai/protocol/json.ts";
import { objectProperty } from "@risuai/protocol/objectProperty.ts";
import type { RPCToolCallContent } from "./mcplib";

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
  const value = objectProperty(obj, key);
  return typeof value === "string" ? value : undefined;
}

export function readNumberField(
  obj: JsonObject,
  key: string,
): number | undefined {
  const value = objectProperty(obj, key);
  return typeof value === "number" ? value : undefined;
}

export function readBooleanField(
  obj: JsonObject,
  key: string,
): boolean | undefined {
  const value = objectProperty(obj, key);
  return typeof value === "boolean" ? value : undefined;
}

export function parseSearchFilesArgs(obj: JsonObject): SearchFilesArgs {
  return {
    pattern: readStringField(obj, "pattern"),
    content: readStringField(obj, "content"),
    path: readStringField(obj, "path") || "",
    maxDepth: readNumberField(obj, "maxDepth") || 10,
    caseSensitive: readBooleanField(obj, "caseSensitive") || false,
  };
}
