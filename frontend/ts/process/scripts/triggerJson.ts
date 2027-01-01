import { safeParseJsonWithSchema } from "@risuai/protocol/boundaries/json.ts";
import { multiModalSchema } from "@risuai/protocol/domain/chatMessageSchemas.ts";
import {
  parseJsonCollectionLength,
  parseJsonIncludesCollection,
} from "../boundaries/json";
import {
  TriggerJsonArray,
  TriggerJsonDict,
  parseJsonArrayText,
  parseJsonObjectText,
} from "../boundaries/triggerJson";
import { z } from "zod";

export {
  TriggerJsonArray,
  TriggerJsonDict,
  parseJsonArrayText,
  parseJsonObjectText,
};

const displayChatContentPartSchema = z.object({
  type: z.string().optional(),
  text: z.string().optional(),
});

/**
 * Schema for one chat request entry inspected or mutated by trigger IO effects.
 * 트리거 IO 이펙트가 조회·수정하는 채팅 요청 항목의 스키마.
 */
export const displayChatEntrySchema = z.object({
  role: z.string().optional(),
  content: z
    .union([z.string(), z.array(displayChatContentPartSchema)])
    .optional(),
  memo: z.string().optional(),
  name: z.string().optional(),
  removable: z.boolean().optional(),
  attr: z.array(z.string()).optional(),
  multimodals: z.array(multiModalSchema).optional(),
  thoughts: z.array(z.string()).optional(),
  cachePoint: z.boolean().optional(),
});
export type DisplayChatEntry = z.infer<typeof displayChatEntrySchema>;

/**
 * Parses a JSON text and returns its length when it is an array or string.
 * JSON 텍스트를 파싱하여 배열 또는 문자열일 때 길이를 반환한다.
 *
 * @param text - Raw JSON text. 원시 JSON 텍스트.
 * @returns Array/string length, or `0` otherwise. 배열/문자열 길이 또는 `0`.
 */
export function parseJsonLengthText(text: string): number {
  return parseJsonCollectionLength(text);
}

/**
 * Parses a serialized display chat array for trigger request-state effects.
 * 트리거 요청 상태 이펙트를 위해 직렬화된 표시 채팅 배열을 파싱한다.
 *
 * @param text - Raw JSON text. 원시 JSON 텍스트.
 * @returns Parsed `DisplayChatEntry[]` or `null`. 파싱된 `DisplayChatEntry[]` 또는 `null`.
 */
export function parseJsonChatArrayText(
  text: string,
): DisplayChatEntry[] | null {
  const arr = safeParseJsonWithSchema(text, z.array(displayChatEntrySchema));
  return arr?.success ? arr.data : null;
}

/**
 * Parses a JSON array or string and tests whether it includes `needle`.
 * JSON 배열 또는 문자열을 파싱하여 `needle` 포함 여부를 검사한다.
 *
 * @param text - Raw JSON text. 원시 JSON 텍스트.
 * @param needle - Substring or array item to search for. 검색할 문자열 또는 항목.
 * @returns Inclusion result, or `null` when not an array/string. 포함 여부 또는 `null`.
 */
export function parseJsonIncludesText(
  text: string,
  needle: string,
): boolean | null {
  return parseJsonIncludesCollection(text, needle);
}

export function getArrayItem<T>(
  items: readonly T[],
  index: number,
): T | undefined {
  return items[index];
}

export function getRecordItem<T>(
  record: Record<string, T>,
  key: string,
): T | undefined {
  return record[key];
}

export function getStringItem(
  value: string,
  index: number,
): string | undefined {
  return value[index];
}
