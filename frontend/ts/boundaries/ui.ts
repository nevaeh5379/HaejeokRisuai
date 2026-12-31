import { z } from "zod";
import { parseBoundaryValue } from "@risuai/protocol/boundaries/json.ts";
import type { loreBook } from "@risuai/protocol/domain/database.ts";

const openChatMessageSchema = z.object({
  type: z.literal("OPEN_CHAT"),
  chatId: z.string(),
  characterId: z.string().optional(),
});

/** Validated `OPEN_CHAT` service-worker payload. 검증된 `OPEN_CHAT` 서비스 워커 페이로드. */
export type OpenChatMessage = Pick<
  z.infer<typeof openChatMessageSchema>,
  "chatId" | "characterId"
>;

/**
 * Extracts an `OPEN_CHAT` payload from a service-worker `MessageEvent`.
 * 서비스 워커 `MessageEvent`에서 `OPEN_CHAT` 페이로드를 추출함.
 *
 * @param event - Incoming service-worker message event. 수신된 서비스 워커 메시지 이벤트.
 * @returns Parsed payload, or `null` when invalid. 파싱된 페이로드, 유효하지 않으면 `null`.
 */
export function parseServiceWorkerOpenChat(
  event: MessageEvent,
): OpenChatMessage | null {
  const data: unknown = event.data;
  const parsed = openChatMessageSchema.safeParse(data);
  if (!parsed.success) return null;
  return {
    chatId: parsed.data.chatId,
    characterId: parsed.data.characterId,
  };
}

/**
 * Reads a WaveSpeed model list response from either a JSON string or decoded object.
 * JSON 문자열 또는 디코딩된 객체에서 WaveSpeed 모델 목록 응답을 읽음.
 *
 * @param data - Raw response payload returned by `globalFetch`. `globalFetch`가 반환한 원시 응답 페이로드.
 * @param parseModels - Concrete schema parser for the WaveSpeed payload. WaveSpeed 페이로드용 구체 스키마 파서.
 * @returns Parse outcome discriminating syntax failures from schema failures. 구문 실패와 스키마 실패를 구분하는 파싱 결과.
 */
export function decodeWaveSpeedModelsPayload<T>(
  data: unknown,
  parseModels: (payload: unknown) => T | null,
): { status: "ok"; models: T } | { status: "parse-error" } | { status: "invalid" } {
  let raw: unknown;
  try {
    raw = typeof data === "string" ? JSON.parse(data) : data;
  } catch {
    return { status: "parse-error" };
  }
  const models = parseModels(raw);
  if (!models) return { status: "invalid" };
  return { status: "ok", models };
}

/**
 * Creates a WaveSpeed models parser bound to a concrete Zod response schema.
 * 구체 Zod 응답 스키마에 바인딩된 WaveSpeed 모델 파서를 생성함.
 *
 * @param schema - WaveSpeed response Zod schema. WaveSpeed 응답 Zod 스키마.
 * @param transform - Maps a validated response to the domain model list. 검증된 응답을 도메인 모델 목록으로 변환함.
 * @returns Parser accepting raw decoded API payloads. 디코딩된 원본 API 페이로드를 받는 파서.
 */
export function createWaveSpeedPayloadParser<TRaw, TResult>(
  schema: z.ZodType<TRaw>,
  transform: (parsed: TRaw) => TResult | null,
): (payload: unknown) => TResult | null {
  return (payload: unknown): TResult | null => {
    const parsed = schema.safeParse(payload);
    if (!parsed.success) return null;
    return transform(parsed.data);
  };
}

/**
 * Parses a lorebook import JSON text against either the Risu or external lorebook schema.
 * Risu 또는 외부 로어북 스키마로 로어북 가져오기 JSON 텍스트를 파싱함.
 *
 * @param text - Raw JSON file text. 원본 JSON 파일 텍스트.
 * @param risuSchema - Schema for native Risu lorebook files. 기본 Risu 로어북 파일 스키마.
 * @param externalSchema - Schema for external lorebook files. 외부 로어북 파일 스키마.
 * @param convertExternal - Converts validated external lorebook entries into Risu entries. 검증된 외부 로어북 항목을 Risu 항목으로 변환함.
 * @returns Parsed Risu lorebook entries, or empty when neither schema matches. 파싱된 Risu 로어북 항목, 둘 다 불일치 시 빈 배열.
 */
export function parseImportedLorebookJson<TRisu, TExternal>(
  text: string,
  risuSchema: z.ZodType<{ data: TRisu[] }>,
  externalSchema: z.ZodType<TExternal>,
  convertExternal: (external: TExternal) => loreBook[],
): TRisu[] | loreBook[] {
  const parsed: unknown = JSON.parse(text);
  const risu = risuSchema.safeParse(parsed);
  if (risu.success) return [...risu.data.data];
  const external = externalSchema.safeParse(parsed);
  if (!external.success) return [];
  return convertExternal(external.data);
}

/**
 * Creates a settings merger that validates an arbitrary saved value against a Zod schema before merging onto defaults.
 * 기본값에 병합하기 전에 임의의 저장 값을 Zod 스키마로 검증하는 설정 병합기를 생성함.
 *
 * @param schema - Concrete Zod schema for a partial settings object. 부분 설정 객체용 구체 Zod 스키마.
 * @param defaults - Default settings object. 기본 설정 객체.
 * @returns Merger returning a full validated settings object. 검증된 전체 설정 객체를 반환하는 병합기.
 */
export function createSettingsMerger<T extends object>(
  schema: z.ZodType<Partial<T>>,
  defaults: T,
): (saved: unknown) => T {
  return (saved: unknown): T => {
    const parsed = schema.safeParse(saved);
    if (!parsed.success) return { ...defaults };
    return { ...defaults, ...parsed.data };
  };
}

/**
 * Ensures a JSON-decoded workflow payload is a non-null object before conversion.
 * 변환 전에 JSON 디코딩된 워크플로우 페이로드가 null이 아닌 객체인지 확인함.
 *
 * @param value - Decoded workflow payload. 디코딩된 워크플로우 페이로드.
 * @returns Non-null object value. null이 아닌 객체 값.
 */
export function assertJsonObject(value: unknown): object {
  if (value === null || typeof value !== "object") {
    throw new Error("Workflow JSON must be an object.");
  }
  return value;
}

/**
 * Formats a JSON value returned by `parseBoundaryValue` when a string schema check fails.
 * 문자열 스키마 검사가 실패할 때 `parseBoundaryValue`로 검증한 JSON 값을 포맷함.
 *
 * @param rawInput - Raw JSON string. 원시 JSON 문자열.
 * @param schema - Concrete Zod array schema. 구체 Zod 배열 스키마.
 * @returns Parsed array when valid, or pretty-printed raw JSON text. 유효하면 파싱된 배열, 아니면 들여쓰기된 원본 JSON 텍스트.
 */
export function parseJsonOrFormatFallback<T>(
  rawInput: string,
  schema: z.ZodType<T>,
): { matched: true; data: T } | { matched: false; formatted: string } {
  const parsed: unknown = JSON.parse(rawInput);
  const result = schema.safeParse(parsed);
  if (result.success) {
    return { matched: true, data: result.data };
  }
  return { matched: false, formatted: JSON.stringify(parsed, null, 2) };
}

export { parseBoundaryValue };
