import type { z } from "zod";
import type {
  NodeProviderTransportResult,
  ProviderContentPart,
  ProviderFunctionCall,
  ProviderFunctionResponse,
  ProviderMessage,
  ProviderRequestBody,
  ProviderTransportData,
  ProviderTransportOutputItem,
  ProviderTransportPart,
  ProviderTransportResponseObject,
} from "../providerExecution.ts";

/** Returns `value` as a plain non-array object, or `null` otherwise. 배열이 아닌 일반 객체이면 `value`를, 아니면 `null`을 반환함. */
function toPlainObject(value: unknown): object | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value
    : null;
}

/** Reads an own property value from a plain object. 일반 객체에서 자체 속성 값을 읽음. */
function readOwnProp(source: object, key: string): unknown {
  if (!Object.hasOwn(source, key)) return undefined;
  for (const [entryKey, entryValue] of Object.entries(source)) {
    if (entryKey === key) return entryValue;
  }
  return undefined;
}

/** Hydrates optional `args` on a parsed function call from raw JSON. 원시 JSON에서 파싱된 함수 호출의 선택적 `args`를 복원함. */
function hydrateFunctionCall(
  rawPart: object,
  parsedCall: ProviderFunctionCall | undefined,
): void {
  if (!parsedCall) return;
  const rawCall = toPlainObject(readOwnProp(rawPart, "functionCall"));
  if (!rawCall) return;
  const rawArgs = readOwnProp(rawCall, "args");
  if (rawArgs === null) {
    parsedCall.args = null;
    return;
  }
  const plainArgs = toPlainObject(rawArgs);
  if (plainArgs) parsedCall.args = plainArgs;
}

/** Hydrates optional `response` on a parsed function response from raw JSON. 원시 JSON에서 파싱된 함수 응답의 선택적 `response`를 복원함. */
function hydrateFunctionResponse(
  rawPart: object,
  parsedResponse: ProviderFunctionResponse | undefined,
): void {
  if (!parsedResponse) return;
  const rawResponseObj = toPlainObject(readOwnProp(rawPart, "functionResponse"));
  if (!rawResponseObj) return;
  const rawResponse = readOwnProp(rawResponseObj, "response");
  if (rawResponse === null || typeof rawResponse === "string") {
    parsedResponse.response = rawResponse;
    return;
  }
  const plainResponse = toPlainObject(rawResponse);
  if (plainResponse) parsedResponse.response = plainResponse;
}

/** Hydrates optional `input` on a parsed tool-use content part from raw JSON. 원시 JSON에서 파싱된 도구 사용 콘텐츠 파트의 선택적 `input`을 복원함. */
function hydratePartInput(
  rawPart: object,
  target: { input?: object | null },
): void {
  const rawInput = readOwnProp(rawPart, "input");
  if (rawInput === null) {
    target.input = null;
    return;
  }
  const plainInput = toPlainObject(rawInput);
  if (plainInput) target.input = plainInput;
}

/** Hydrates opaque tool-argument objects on a list of request content parts. 요청 콘텐츠 파트 목록에서 불투명 도구 인자 객체를 복원함. */
function hydrateContentParts(
  rawParts: unknown,
  parsedParts: readonly (ProviderContentPart | string)[] | undefined,
): void {
  if (!Array.isArray(rawParts) || !parsedParts) return;
  for (let i = 0; i < parsedParts.length; i++) {
    const parsedPart = parsedParts[i];
    if (typeof parsedPart === "string") continue;
    const rawPart = toPlainObject(rawParts[i]);
    if (!rawPart) continue;
    hydratePartInput(rawPart, parsedPart);
    hydrateFunctionCall(rawPart, parsedPart.functionCall);
    hydrateFunctionResponse(rawPart, parsedPart.functionResponse);
    if (Array.isArray(parsedPart.content)) {
      hydrateContentParts(readOwnProp(rawPart, "content"), parsedPart.content);
    }
  }
}

/** Hydrates opaque tool-argument objects on a list of provider messages. 제공자 메시지 목록에서 불투명 도구 인자 객체를 복원함. */
function hydrateMessageList(
  rawMessages: unknown,
  parsedMessages: ProviderMessage[] | undefined,
): void {
  if (!Array.isArray(rawMessages) || !parsedMessages) return;
  for (let i = 0; i < parsedMessages.length; i++) {
    const rawMsg = toPlainObject(rawMessages[i]);
    const parsedMsg = parsedMessages[i];
    if (!rawMsg || !Array.isArray(parsedMsg.content)) continue;
    hydrateContentParts(readOwnProp(rawMsg, "content"), parsedMsg.content);
  }
}

/** Hydrates opaque tool-argument objects on Google `contents[].parts[]`. Google `contents[].parts[]`에서 불투명 도구 인자 객체를 복원함. */
function hydrateGoogleContents(
  rawContents: unknown,
  parsedContents: ProviderRequestBody["contents"],
): void {
  if (!Array.isArray(rawContents) || !parsedContents) return;
  for (let i = 0; i < parsedContents.length; i++) {
    const rawEntry = toPlainObject(rawContents[i]);
    if (!rawEntry) continue;
    hydrateContentParts(readOwnProp(rawEntry, "parts"), parsedContents[i].parts);
  }
}

interface RawBodyExtension {
  readonly key: string;
  readonly json: string;
}

const FORBIDDEN_EXTENSION_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

const requestBodyExtensions = new WeakMap<
  ProviderRequestBody,
  readonly RawBodyExtension[]
>();

/** Captures vendor-specific extension fields from `rawBody` that were stripped by the known-field schema. 알려진 필드 스키마가 제거한 `rawBody`의 벤더 확장 필드를 보존한다. */
function captureRequestBodyExtensions(
  rawBody: object,
  parsedBody: ProviderRequestBody,
): void {
  const extensions: RawBodyExtension[] = [];
  for (const [key, value] of Object.entries(rawBody)) {
    if (
      FORBIDDEN_EXTENSION_KEYS.has(key) ||
      Object.hasOwn(parsedBody, key) ||
      value === undefined
    ) {
      continue;
    }
    const json = JSON.stringify(value);
    if (typeof json === "string") {
      extensions.push({ key, json });
    }
  }
  if (extensions.length > 0) {
    requestBodyExtensions.set(parsedBody, extensions);
  }
}

/**
 * Serializes a validated {@link ProviderRequestBody} while preserving any boundary-captured extension fields.
 * 경계에서 보존된 확장 필드를 유지한 채 검증된 {@link ProviderRequestBody}를 JSON 문자열로 직렬화한다.
 *
 * @param body - Validated provider request body. 검증된 제공자 요청 본문.
 * @returns Serialized JSON body string. 직렬화된 JSON 본문 문자열.
 */
export function serializeProviderRequestBody(
  body: ProviderRequestBody,
): string {
  const baseJson = JSON.stringify(body);
  const extensions = requestBodyExtensions.get(body);
  if (!extensions || extensions.length === 0) return baseJson;
  const serializedExtras = extensions
    .map((entry) => `${JSON.stringify(entry.key)}:${entry.json}`)
    .join(",");
  if (baseJson === "{}") return `{${serializedExtras}}`;
  return `${baseJson.slice(0, -1)},${serializedExtras}}`;
}

/**
 * Hydrates opaque tool-call argument objects and preserves extension fields onto a parsed {@link ProviderRequestBody}.
 * 파싱된 {@link ProviderRequestBody}에 불투명 도구 호출 인자 객체를 복원하고 확장 필드를 보존함.
 *
 * @param rawRequest - Raw request envelope containing `payload.body`. `payload.body`를 담은 원시 요청 봉투.
 * @param parsedBody - Validated provider request body to hydrate. 복원할 검증된 제공자 요청 본문.
 */
export function hydrateRequestToolArgsFromEnvelope(
  rawRequest: unknown,
  parsedBody: ProviderRequestBody | undefined,
): void {
  if (!parsedBody) return;
  const envelope = toPlainObject(rawRequest);
  const rawPayload = envelope ? toPlainObject(readOwnProp(envelope, "payload")) : null;
  const rawBody = rawPayload ? toPlainObject(readOwnProp(rawPayload, "body")) : null;
  if (!rawBody) return;

  captureRequestBodyExtensions(rawBody, parsedBody);
  hydrateMessageList(readOwnProp(rawBody, "messages"), parsedBody.messages);
  hydrateMessageList(readOwnProp(rawBody, "chat_history"), parsedBody.chat_history);
  if (Array.isArray(parsedBody.input)) {
    hydrateMessageList(readOwnProp(rawBody, "input"), parsedBody.input);
  }
  if (Array.isArray(parsedBody.system)) {
    hydrateContentParts(readOwnProp(rawBody, "system"), parsedBody.system);
  }
  hydrateGoogleContents(readOwnProp(rawBody, "contents"), parsedBody.contents);
}

/** Hydrates opaque tool-argument objects on transport response parts. 전송 응답 파트 목록에서 불투명 도구 인자 객체를 복원함. */
function hydrateTransportParts(
  rawParts: unknown,
  parsedParts: ProviderTransportPart[] | undefined,
): void {
  if (!Array.isArray(rawParts) || !parsedParts) return;
  for (let i = 0; i < parsedParts.length; i++) {
    const rawPart = toPlainObject(rawParts[i]);
    if (!rawPart) continue;
    const parsedPart = parsedParts[i];
    hydratePartInput(rawPart, parsedPart);
    hydrateFunctionCall(rawPart, parsedPart.functionCall);
  }
}

/** Hydrates opaque tool-argument objects on transport output items. 전송 출력 항목 목록에서 불투명 도구 인자 객체를 복원함. */
function hydrateTransportOutputItems(
  rawItems: unknown,
  parsedItems: ProviderTransportOutputItem[] | undefined,
): void {
  if (!Array.isArray(rawItems) || !parsedItems) return;
  for (let i = 0; i < parsedItems.length; i++) {
    const rawItem = toPlainObject(rawItems[i]);
    if (!rawItem) continue;
    hydrateTransportParts(readOwnProp(rawItem, "content"), parsedItems[i].content);
  }
}

/** Hydrates opaque tool-argument objects on Google `candidates[].content.parts[]`. Google `candidates[].content.parts[]`에서 불투명 도구 인자 객체를 복원함. */
function hydrateTransportCandidates(
  rawCandidates: unknown,
  parsedCandidates: ProviderTransportResponseObject["candidates"],
): void {
  if (!Array.isArray(rawCandidates) || !parsedCandidates) return;
  for (let i = 0; i < parsedCandidates.length; i++) {
    const rawCandidate = toPlainObject(rawCandidates[i]);
    const rawContent = rawCandidate
      ? toPlainObject(readOwnProp(rawCandidate, "content"))
      : null;
    const parsedParts = parsedCandidates[i]?.content?.parts;
    if (!rawContent || !parsedParts) continue;
    hydrateTransportParts(readOwnProp(rawContent, "parts"), parsedParts);
  }
}

/** Hydrates opaque tool-argument objects on one parsed transport response object. 파싱된 전송 응답 객체 하나에서 불투명 도구 인자 객체를 복원함. */
function hydrateTransportResponseObject(
  rawObj: object,
  parsedObj: ProviderTransportResponseObject,
): void {
  if (Array.isArray(parsedObj.content)) {
    hydrateTransportParts(readOwnProp(rawObj, "content"), parsedObj.content);
  }
  hydrateTransportCandidates(
    readOwnProp(rawObj, "candidates"),
    parsedObj.candidates,
  );
  if (Array.isArray(parsedObj.output)) {
    hydrateTransportOutputItems(readOwnProp(rawObj, "output"), parsedObj.output);
  }
  const rawNested = toPlainObject(readOwnProp(rawObj, "response"));
  if (rawNested && parsedObj.response?.output) {
    hydrateTransportOutputItems(
      readOwnProp(rawNested, "output"),
      parsedObj.response.output,
    );
  }
}

/**
 * Hydrates opaque tool-argument objects onto a validated {@link ProviderTransportData}.
 * 검증된 {@link ProviderTransportData}에 불투명 도구 인자 객체를 복원함.
 *
 * @param rawData - Raw decoded JSON value. 원시 디코딩 JSON 값.
 * @param parsedData - Validated transport response payload. 검증된 전송 응답 페이로드.
 */
export function hydrateTransportDataToolArgs(
  rawData: unknown,
  parsedData: ProviderTransportData,
): void {
  if (parsedData === null || typeof parsedData !== "object") return;
  if (Array.isArray(parsedData)) {
    if (!Array.isArray(rawData)) return;
    for (let i = 0; i < parsedData.length; i++) {
      const rawItem = toPlainObject(rawData[i]);
      if (rawItem) {
        hydrateTransportResponseObject(rawItem, parsedData[i]);
      }
    }
    return;
  }
  const rawObj = toPlainObject(rawData);
  if (rawObj) hydrateTransportResponseObject(rawObj, parsedData);
}

/**
 * Parses a raw JSON transport response string with a schema and hydrates opaque tool arguments.
 * 원시 JSON 전송 응답 문자열을 스키마로 파싱하고 불투명 도구 인자를 복원함.
 *
 * @param text - Raw response text. 원시 응답 텍스트.
 * @param schema - Transport data Zod schema. 전송 데이터 Zod 스키마.
 * @returns Validated transport data or raw text fallback. 검증된 전송 데이터 또는 원문 텍스트.
 */
export function parseProviderTransportDataText(
  text: string,
  schema: z.ZodType<ProviderTransportData>,
): ProviderTransportData {
  try {
    const raw: unknown = JSON.parse(text);
    const parsed = schema.safeParse(raw);
    if (!parsed.success) return text;
    hydrateTransportDataToolArgs(raw, parsed.data);
    return parsed.data;
  } catch {
    return text;
  }
}

/**
 * Parses a Node provider transport result envelope and hydrates opaque tool arguments on `response.data`.
 * Node 제공자 전송 결과 봉투를 파싱하고 `response.data`의 불투명 도구 인자를 복원함.
 *
 * @param value - Raw JSON response body. 원시 JSON 응답 본문.
 * @param schema - Transport result Zod schema. 전송 결과 Zod 스키마.
 * @param message - Error message on validation failure. 검증 실패 시 오류 메시지.
 * @returns Validated transport result. 검증된 전송 결과.
 */
export function parseNodeProviderTransportResultBody(
  value: unknown,
  schema: z.ZodType<NodeProviderTransportResult>,
  message: string,
): NodeProviderTransportResult {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new Error(message);
  if (parsed.data.handled) {
    const rawEnvelope = toPlainObject(value);
    const rawResponse = rawEnvelope
      ? toPlainObject(readOwnProp(rawEnvelope, "response"))
      : null;
    if (rawResponse) {
      hydrateTransportDataToolArgs(
        readOwnProp(rawResponse, "data"),
        parsed.data.response.data,
      );
    }
  }
  return parsed.data;
}
