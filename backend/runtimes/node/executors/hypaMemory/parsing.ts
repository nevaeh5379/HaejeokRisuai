import { z } from "zod";
import type { JsonValue } from "../../../../../shared/protocol/json.ts";
import type {
  HypaCharacter,
  HypaChatMessage,
  HypaConfig,
  HypaCustomEmbedding,
  HypaModel,
  HypaMode,
  HypaRoom,
  HypaRole,
  HypaStartRequest,
  HypaV3Settings,
} from "./types.ts";
import {
  parseJsonObject,
  parseJsonValue,
} from "../../../../../shared/protocol/jsonValue.ts";

const BLOCKED_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

const chatMessageEnvelopeSchema = z.object({
  role: z.unknown().optional(),
  content: z.unknown().optional(),
  memo: z.unknown().optional(),
});

const startRequestEnvelopeSchema = z.object({
  mode: z.unknown().optional(),
  chats: z.unknown().optional(),
  currentTokens: z.unknown().optional(),
  maxContextTokens: z.unknown().optional(),
  config: z.unknown().optional(),
  room: z.unknown().optional(),
  character: z.unknown().optional(),
});

/** Reads one property from a non-array object source, else `undefined`. 배열이 아닌 객체 소스에서 속성 하나를 읽거나 `undefined`를 반환. */
export function readProperty(source: unknown, key: string): unknown {
  if (!source || typeof source !== "object" || Array.isArray(source)) {
    return undefined;
  }
  if (BLOCKED_KEYS.has(key)) return undefined;
  for (const [entryKey, entryValue] of Object.entries(source)) {
    if (entryKey === key) {
      const value: unknown = entryValue;
      return value;
    }
  }
  return undefined;
}

/** Coerces a value to a display string mirroring the legacy `value || ""`. 레거시 `value || ""`와 동일한 표시 문자열 변환. */
export function toDisplayString(value: unknown): string {
  return value ? String(value) : "";
}

/** Coerces a value to a finite number, falling back to `fallback`. 유한 숫자로 변환하며 실패 시 `fallback` 사용. */
export function coerceNumberWithDefault(
  value: unknown,
  fallback: number,
): number {
  if (!value) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/** Coerces a value to a boolean, matching JavaScript truthiness. JavaScript의 참/거짓 판정과 동일한 불리언 변환. */
export function coerceBoolean(value: unknown): boolean {
  return Boolean(value);
}

/** Coerces a raw value to summary text. 원시 값을 요약 텍스트로 변환하는 함수. */
export function toText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return "";
  return String(value);
}

/** Reads one property coerced to a JSON-safe value. 속성 하나를 JSON 안전 값으로 변환해 읽는 함수. */
export function readJson(source: unknown, key: string): JsonValue {
  return parseJsonValue(readProperty(source, key)) ?? null;
}

/** Reads an array property from a raw object as a JSON list. 원시 객체의 배열 속성을 JSON 목록으로 읽는 함수. */
export function readJsonList(source: unknown, key: string): JsonValue[] {
  const parsed = parseJsonValue(readProperty(source, key));
  return Array.isArray(parsed) ? parsed : [];
}

/** Parses a chat memo list into strings. 채팅 메모리 목록을 문자열로 파싱하는 함수. */
export function parseMemoList(value: unknown): string[] {
  const parsed = parseJsonValue(value);
  const list: JsonValue[] = Array.isArray(parsed) ? parsed : [];
  return list.flatMap((memo): string[] =>
    typeof memo === "string" ? [memo] : [],
  );
}

/** Parses a chat role, returning `null` for invalid values. 잘못된 값은 `null`로 반환하는 채팅 역할 파서. */
export function parseHypaRole(value: unknown): HypaRole | null {
  if (value === "system" || value === "user") return value;
  if (value === "assistant" || value === "function") return value;
  return null;
}

/** Parses an execution mode, returning `null` for invalid values. 잘못된 값은 `null`로 반환하는 실행 모드 파서. */
export function parseHypaMode(value: unknown): HypaMode | null {
  if (value === "legacy" || value === "v2" || value === "v3") return value;
  return null;
}

/** Normalizes an embedding model, falling back to the default. 임베딩 모델을 정규화하며 실패 시 기본값 사용. */
export function normalizeHypaModel(model: unknown): HypaModel {
  if (
    model === "custom" ||
    model === "ada" ||
    model === "openai3small" ||
    model === "openai3large" ||
    model === "voyageContext3" ||
    model === "voyageContext4"
  ) {
    return model;
  }
  return "openai3small";
}

/** Ensures a value is a non-array object, else throws. 배열이 아닌 객체임을 보장하고 실패 시 예외를 던지는 함수. */
function requireObject(value: unknown, message: string): object {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(message);
  }
  return value;
}

/** Parses one chat message, throwing `TypeError` for invalid shapes. 잘못된 형태는 `TypeError`로 거부하는 채팅 메시지 파서. */
export function parseChatMessage(raw: unknown, index: number): HypaChatMessage {
  const source = requireObject(raw, `chats[${index}] must be an object`);
  const parsed = chatMessageEnvelopeSchema.safeParse(source);
  const role = parseHypaRole(parsed.success ? parsed.data.role : undefined);
  const content = parsed.success ? parsed.data.content : undefined;
  if (role === null || typeof content !== "string") {
    throw new TypeError(`chats[${index}] has an invalid role or content`);
  }
  const memo = parsed.success ? parsed.data.memo : undefined;
  const extras = parseJsonObject(source) ?? {};
  return {
    ...extras,
    role,
    content,
    memo: typeof memo === "string" ? memo : "",
  };
}

/** Parses the custom embedding endpoint block. 사용자 정의 임베딩 엔드포인트 블록 파서. */
export function parseCustomEmbedding(raw: unknown): HypaCustomEmbedding {
  return {
    url: toDisplayString(readProperty(raw, "url")),
    model: toDisplayString(readProperty(raw, "model")),
    key: toDisplayString(readProperty(raw, "key")),
  };
}

/** Parses the v3 settings block with legacy-compatible coercions. 레거시 호환 변환으로 v3 설정 블록을 파싱. */
export function parseV3Settings(raw: unknown): HypaV3Settings {
  return {
    reSummarizationPrompt: toDisplayString(
      readProperty(raw, "reSummarizationPrompt"),
    ),
    summarizationPrompt: toDisplayString(readProperty(raw, "summarizationPrompt")),
    summaryChunkSeparator: readProperty(raw, "summaryChunkSeparator"),
    useExperimentalImpl: readProperty(raw, "useExperimentalImpl") === true,
    queryChatCount: coerceNumberWithDefault(
      readProperty(raw, "queryChatCount"),
      0,
    ),
    maxChatsPerSummary: coerceNumberWithDefault(
      readProperty(raw, "maxChatsPerSummary"),
      1,
    ),
    doNotSummarizeUserMessage: coerceBoolean(
      readProperty(raw, "doNotSummarizeUserMessage"),
    ),
    recentMemoryRatio: coerceNumberWithDefault(
      readProperty(raw, "recentMemoryRatio"),
      0,
    ),
    similarMemoryRatio: coerceNumberWithDefault(
      readProperty(raw, "similarMemoryRatio"),
      0,
    ),
    memoryTokensRatio: coerceNumberWithDefault(
      readProperty(raw, "memoryTokensRatio"),
      0,
    ),
    extraSummarizationRatio: coerceNumberWithDefault(
      readProperty(raw, "extraSummarizationRatio"),
      0,
    ),
    preserveOrphanedMemory: coerceBoolean(
      readProperty(raw, "preserveOrphanedMemory"),
    ),
    enableSimilarityCorrection: coerceBoolean(
      readProperty(raw, "enableSimilarityCorrection"),
    ),
  };
}

/** Parses the executor config block. 실행기 설정 블록 파서. */
export function parseHypaConfig(raw: unknown): HypaConfig {
  return {
    hypaModel: normalizeHypaModel(readProperty(raw, "hypaModel")),
    customEmbedding: parseCustomEmbedding(
      readProperty(raw, "customEmbedding"),
    ),
    voyageApiKey: toDisplayString(readProperty(raw, "voyageApiKey")),
    supaMemoryKey: toDisplayString(readProperty(raw, "supaMemoryKey")),
    supaModelType: toDisplayString(readProperty(raw, "supaModelType")),
    supaMemoryPrompt: toDisplayString(readProperty(raw, "supaMemoryPrompt")),
    maxSupaChunkSize: coerceNumberWithDefault(
      readProperty(raw, "maxSupaChunkSize"),
      0,
    ),
    removePunctuationHypa: coerceBoolean(
      readProperty(raw, "removePunctuationHypa"),
    ),
    userName: toDisplayString(readProperty(raw, "userName")),
    maxResponse: coerceNumberWithDefault(readProperty(raw, "maxResponse"), 0),
    hypaAllocatedTokens: coerceNumberWithDefault(
      readProperty(raw, "hypaAllocatedTokens"),
      0,
    ),
    hypaChunkSize: coerceNumberWithDefault(
      readProperty(raw, "hypaChunkSize"),
      0,
    ),
    v3Settings: parseV3Settings(readProperty(raw, "v3Settings")),
  };
}

/** Parses the room block. 방 블록 파서. */
export function parseRoom(raw: unknown): HypaRoom {
  const supaMemoryData = readProperty(raw, "supaMemoryData");
  return {
    id: toDisplayString(readProperty(raw, "id")),
    supaMemoryData: typeof supaMemoryData === "string" ? supaMemoryData : "",
    hypaV2Data: readProperty(raw, "hypaV2Data"),
    hypaV3Data: readProperty(raw, "hypaV3Data"),
  };
}

/** Parses the character block. 캐릭터 블록 파서. */
export function parseCharacter(raw: unknown): HypaCharacter {
  return {
    id: toDisplayString(readProperty(raw, "id")),
    name: toDisplayString(readProperty(raw, "name")),
    type: toDisplayString(readProperty(raw, "type")),
  };
}

/** Validates a token budget field, throwing `TypeError` when invalid. 잘못된 토큰 예산 필드는 `TypeError`로 거부하는 검증. */
function parseTokenBudget(value: unknown, key: string): number {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > 10_000_000
  ) {
    throw new TypeError(`${key} is invalid`);
  }
  return value;
}

/** Parses the chats field into normalized messages. chats 필드를 정규화된 메시지로 파싱하는 함수. */
function parseChatsField(value: unknown): HypaChatMessage[] {
  const parsed = parseJsonValue(value);
  if (!Array.isArray(parsed) || parsed.length > 4096) {
    throw new TypeError("chats must be an array of at most 4096 messages");
  }
  return parsed.map((item, index) => parseChatMessage(item, index));
}

/** Parses a defaulted object sub-block. 기본값이 적용된 객체 하위 블록을 파싱하는 함수. */
function parseObjectBlock(value: unknown): object {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value
    : {};
}

/** Parses and validates the whole start request body. 시작 요청 본문 전체를 파싱하고 검증하는 함수. */
export function parseStartRequest(input: unknown): HypaStartRequest {
  const parsed = startRequestEnvelopeSchema.safeParse(input);
  if (!parsed.success) {
    throw new TypeError("Request body must be an object");
  }
  const body = parsed.data;
  const mode = parseHypaMode(body.mode);
  if (mode === null) {
    throw new TypeError("mode must be legacy, v2, or v3");
  }
  const chats = parseChatsField(body.chats);
  const currentTokens = parseTokenBudget(body.currentTokens, "currentTokens");
  const maxContextTokens = parseTokenBudget(
    body.maxContextTokens,
    "maxContextTokens",
  );
  const config = parseHypaConfig(
    requireObject(body.config, "config must be an object"),
  );
  return {
    mode,
    chats,
    currentTokens,
    maxContextTokens,
    config,
    room: parseRoom(parseObjectBlock(body.room)),
    character: parseCharacter(parseObjectBlock(body.character)),
  };
}