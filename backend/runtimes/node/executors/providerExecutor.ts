import {
  canExecuteProviderRoute,
  executeProviderRoute,
  type ProviderHandlers,
} from "../../../../shared/chat/providerExecutor.ts";
import {
  resolveProviderRoute,
  type ProviderRoute,
} from "../../../../shared/chat/providerRouting.ts";
import {
  DEFAULT_MISTRAL_API_URL,
  decodeMistralResponse,
} from "../../../../shared/chat/mistralProvider.ts";
import {
  DEFAULT_OPENAI_CHAT_COMPLETIONS_URL,
  DEFAULT_OPENAI_RESPONSES_URL,
  DEFAULT_OPENAI_COMPLETIONS_URL,
} from "../../../../shared/chat/openAIProvider.ts";
import { DEFAULT_ANTHROPIC_MESSAGES_URL } from "../../../../shared/chat/anthropicProvider.ts";
import { buildGoogleGenerateContentUrl } from "../../../../shared/chat/googleProvider.ts";
import { DEFAULT_COHERE_CHAT_URL } from "../../../../shared/chat/cohereProvider.ts";
import { resolveNovelAIGenerateUrl } from "../../../../shared/chat/novelAIProvider.ts";
import { DEFAULT_NOVELLIST_API_URL } from "../../../../shared/chat/novelListProvider.ts";
import {
  resolveNanoGPTTransportUrl,
  type NanoGPTTransportApi,
} from "../../../../shared/chat/nanoGPTProvider.ts";
import {
  resolveOllamaCloudTransportUrl,
  type OllamaCloudTransportApi,
} from "../../../../shared/chat/ollamaProvider.ts";
import {
  STABLE_HORDE_TEXT_ASYNC_URL,
  buildStableHordeStatusUrl,
} from "../../../../shared/chat/hordeProvider.ts";
import type { Hono, MiddlewareHandler } from "hono";
import { z } from "zod";
import { LLM_FORMATS } from "../../../../shared/protocol/modelFormat.ts";
import {
  normalizeNodeProviderExecutionRequest,
  normalizeNodeProviderTransportRequest,
  providerTransportDataSchema,
  type NodeProviderExecutionPayload,
  type NodeProviderExecutionRequestInput,
  type NodeProviderExecutionResult,
  type NodeProviderSerializableResponse,
  type NodeProviderTransportPayload,
  type NodeProviderTransportRequestInput,
  type NodeProviderTransportResult,
  type ProviderTransportData,
} from "../../../../shared/protocol/providerExecution.ts";
import { executorRouteGuards } from "./executorRouteGuards.ts";

const MAX_BODY_BYTES = 16 * 1024 * 1024;
const MAX_ECHO_DELAY_MS = 3_600_000;
const HORDE_POLL_INTERVAL_MS = 2000;
const FORBIDDEN_TRANSPORT_HEADERS = new Set([
  "host",
  "connection",
  "content-length",
  "risu-auth",
  "anthropic-dangerous-direct-browser-access",
]);
const OLLAMA_ALLOWED_APIS = [
  "native",
  "openai-chat",
  "responses",
  "anthropic",
] as const satisfies readonly OllamaCloudTransportApi[];

/** Per-request cancellation context. 요청별 취소 문맥. */
interface ProviderExecutionContext {
  signal?: AbortSignal;
}

/** Injectable transport and handler overrides. 주입 가능한 전송·핸들러 재정의. */
interface ProviderExecutorOptions {
  sleep?: (delayMs?: number) => Promise<void>;
  fetchImpl?: typeof fetch;
  extraHandlers?: ProviderHandlers<
    NodeProviderExecutionPayload,
    ProviderExecutionContext
  >;
  extraFormats?: readonly number[];
}

/** Route registration options. 라우트 등록 옵션. */
interface ProviderRouteOptions {
  auth?: MiddlewareHandler;
  limiter?: MiddlewareHandler;
}

/** Normalized Echo handler input. 정규화된 Echo 핸들러 입력. */
interface EchoPayload {
  message: string;
  delayMs: number;
}

/** Normalized Mistral handler input. 정규화된 Mistral 핸들러 입력. */
interface MistralPayload {
  body: string;
  apiKey: string;
  httpErrorPrefix: string;
}

/** Normalized JSON transport payload. 정규화된 JSON 전송 페이로드. */
interface JsonTransportPayload {
  body: string;
  headers: Record<string, string>;
}

/** Provider payload fields consumed by JSON transport normalization. JSON 전송 정규화에 사용하는 제공자 페이로드 필드. */
type JsonTransportSource = Pick<
  NodeProviderExecutionPayload,
  "body" | "headers"
>;

/** Resolved transport target. 결정된 전송 대상. */
interface TransportTarget {
  name: string;
  url: string;
}

/** Fully resolved transport request. 완성된 전송 요청. */
interface TransportRequest {
  url: string;
  body: string;
  headers: Record<string, string>;
}

/** Shared surface consumed by the executor functions. 실행기 함수들이 사용하는 공유 표면. */
interface ProviderExecutorSurface {
  sleep: (delayMs?: number) => Promise<void>;
  fetchImpl: typeof fetch;
  handlers: ProviderHandlers<
    NodeProviderExecutionPayload,
    ProviderExecutionContext
  >;
  formats: readonly number[];
  routes: readonly ProviderRoute[];
  transportFormats: readonly number[];
  supportedFormats: Set<number>;
  supportedTransportFormats: Set<number>;
}

/**
 * Resolves after the requested delay.
 * 요청한 지연 후 해결되는 함수.
 *
 * @param delayMs - Delay in milliseconds. 밀리초 단위 지연.
 * @returns Resolves when the delay elapsed. 지연 종료 시 해결되는 프라미스.
 */
function defaultSleep(delayMs?: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

/**
 * Validates the Echo handler payload.
 * Echo 핸들러 페이로드를 검증하는 함수.
 *
 * @param payload - Untrusted provider payload. 신뢰할 수 없는 제공자 페이로드.
 * @returns Normalized Echo input. 정규화된 Echo 입력.
 * @throws For non-string messages or out-of-range delays. / 문자열이 아닌 메시지·범위 초과 지연 시.
 */
function normalizeEchoPayload(
  payload: NodeProviderExecutionPayload,
): EchoPayload {
  const message = payload.message;
  if (typeof message !== "string") {
    throw new TypeError("echo message must be a string");
  }
  const rawDelay = payload.delayMs ?? 0;
  if (
    !Number.isInteger(rawDelay) ||
    rawDelay < 0 ||
    rawDelay > MAX_ECHO_DELAY_MS
  ) {
    throw new RangeError(
      "echo delayMs must be an integer from 0 to 3600000",
    );
  }
  return { message, delayMs: rawDelay };
}

/**
 * Requires a non-array object payload field.
 * 배열이 아닌 객체 페이로드 필드를 요구하는 함수.
 *
 * @param value - Raw payload field. 원시 페이로드 필드.
 * @param providerName - Name used in error messages. 오류 메시지용 제공자 이름.
 * @param field - Field name. 필드 이름.
 * @returns The narrowed object. 좁혀진 객체.
 * @throws When the field is missing or not an object. / 필드가 없거나 객체가 아닐 시.
 */
function requireObjectPayload(
  value: unknown,
  providerName: string,
  field: string,
): object {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${providerName} ${field} must be an object`);
  }
  return value;
}

/**
 * Validates the Mistral handler payload and serializes its body.
 * Mistral 핸들러 페이로드를 검증하고 본문을 직렬화하는 함수.
 *
 * @param payload - Untrusted provider payload. 신뢰할 수 없는 제공자 페이로드.
 * @returns Normalized Mistral input. 정규화된 Mistral 입력.
 * @throws For invalid body, apiKey, prefix or oversized bodies. / 잘못된 본문·apiKey·접두사·크기 초과 시.
 */
function normalizeMistralPayload(
  payload: NodeProviderExecutionPayload,
): MistralPayload {
  const body = requireObjectPayload(payload.body, "mistral", "body");
  const apiKey = payload.apiKey;
  if (typeof apiKey !== "string" || apiKey.length > 16_384) {
    throw new TypeError(
      "mistral apiKey must be a string up to 16384 characters",
    );
  }
  const httpErrorPrefix = payload.httpErrorPrefix ?? "";
  if (httpErrorPrefix.length > 4096) {
    throw new TypeError(
      "mistral httpErrorPrefix must be a string up to 4096 characters",
    );
  }
  const serialized = JSON.stringify(body);
  if (Buffer.byteLength(serialized) > MAX_BODY_BYTES) {
    throw new RangeError("mistral body exceeds 16 MiB");
  }
  return { body: serialized, apiKey, httpErrorPrefix };
}

/**
 * Validates a generic JSON transport payload and filters forbidden headers.
 * 일반 JSON 전송 페이로드를 검증하고 금지 헤더를 걸러내는 함수.
 *
 * @param payload - Untrusted provider payload. 신뢰할 수 없는 제공자 페이로드.
 * @param providerName - Name used in error messages. 오류 메시지용 제공자 이름.
 * @returns Serialized body and sanitized headers. 직렬화된 본문과 정제된 헤더.
 * @throws For invalid body, headers or oversized bodies. / 잘못된 본문·헤더·크기 초과 시.
 */
function normalizeJsonTransportPayload(
  payload: JsonTransportSource,
  providerName: string,
): JsonTransportPayload {
  const body = requireObjectPayload(payload.body, providerName, "body");
  const headers = payload.headers;
  if (!headers) {
    throw new TypeError(`${providerName} headers must be an object`);
  }
  const normalizedHeaders: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (FORBIDDEN_TRANSPORT_HEADERS.has(key.toLowerCase())) continue;
    normalizedHeaders[key] = value;
  }
  const serialized = JSON.stringify(body);
  if (Buffer.byteLength(serialized) > MAX_BODY_BYTES) {
    throw new RangeError(`${providerName} body exceeds 16 MiB`);
  }
  return { body: serialized, headers: normalizedHeaders };
}

/**
 * Validates the Google transport payload.
 * Google 전송 페이로드를 검증하는 함수.
 *
 * @param payload - Untrusted provider payload. 신뢰할 수 없는 제공자 페이로드.
 * @returns Serialized body, headers and validated identifiers. 직렬화된 본문·헤더·검증된 식별자.
 */
function normalizeGoogleTransportPayload(
  payload: NodeProviderTransportPayload,
): JsonTransportPayload & { modelId: string; apiKey: string } {
  const normalized = normalizeJsonTransportPayload(payload, "google");
  const modelId = payload.modelId;
  if (
    typeof modelId !== "string" ||
    modelId.length === 0 ||
    modelId.length > 256 ||
    !/^[A-Za-z0-9._-]+$/.test(modelId)
  ) {
    throw new TypeError(
      "google modelId must be a safe model identifier up to 256 characters",
    );
  }
  const apiKey = payload.apiKey;
  if (typeof apiKey !== "string" || apiKey.length > 16_384) {
    throw new TypeError(
      "google apiKey must be a string up to 16384 characters",
    );
  }
  return { ...normalized, modelId, apiKey };
}

/**
 * Validates the NovelAI transport payload.
 * NovelAI 전송 페이로드를 검증하는 함수.
 *
 * @param payload - Untrusted provider payload. 신뢰할 수 없는 제공자 페이로드.
 * @returns Serialized body, headers and validated variant. 직렬화된 본문·헤더·검증된 variant.
 */
function normalizeNovelAITransportPayload(
  payload: NodeProviderTransportPayload,
): JsonTransportPayload & { variant: "kayra" | "clio" } {
  const normalized = normalizeJsonTransportPayload(payload, "novelai");
  const variant = payload.variant;
  if (variant === "kayra" || variant === "clio") {
    return { ...normalized, variant };
  }
  throw new TypeError("novelai variant must be kayra or clio");
}

/**
 * Parses the NanoGPT API discriminator without a predicate.
 * 단언 없이 NanoGPT API 판별자를 파싱하는 함수.
 *
 * @param value - Raw api field. 원시 api 필드.
 * @returns The allowed API, or null. 허용된 API 또는 null.
 */
function parseNanoGPTApi(
  value: NodeProviderTransportPayload["api"],
): NanoGPTTransportApi | null {
  if (value === "chat" || value === "responses") return value;
  return null;
}

/**
 * Parses the Ollama Cloud API discriminator without a predicate.
 * 단언 없이 Ollama Cloud API 판별자를 파싱하는 함수.
 *
 * @param value - Raw api field. 원시 api 필드.
 * @returns The allowed API, or null. 허용된 API 또는 null.
 */
function parseOllamaApi(
  value: NodeProviderTransportPayload["api"],
): OllamaCloudTransportApi | null {
  for (const api of OLLAMA_ALLOWED_APIS) {
    if (value === api) return api;
  }
  return null;
}

/**
 * Validates the NanoGPT transport payload.
 * NanoGPT 전송 페이로드를 검증하는 함수.
 *
 * @param payload - Untrusted provider payload. 신뢰할 수 없는 제공자 페이로드.
 * @returns Serialized body, headers and validated transport options. 직렬화된 본문·헤더·검증된 전송 옵션.
 */
function normalizeNanoGPTTransportPayload(
  payload: NodeProviderTransportPayload,
): JsonTransportPayload & { api: NanoGPTTransportApi; subscription: boolean } {
  const normalized = normalizeJsonTransportPayload(payload, "nanogpt");
  const api = parseNanoGPTApi(payload.api);
  if (api === null) {
    throw new TypeError("nanogpt api must be chat or responses");
  }
  const subscription = payload.subscription;
  if (typeof subscription !== "boolean") {
    throw new TypeError("nanogpt subscription must be a boolean");
  }
  return { ...normalized, api, subscription };
}

/**
 * Validates the Ollama Cloud transport payload.
 * Ollama Cloud 전송 페이로드를 검증하는 함수.
 *
 * @param payload - Untrusted provider payload. 신뢰할 수 없는 제공자 페이로드.
 * @returns Serialized body, headers and validated API. 직렬화된 본문·헤더·검증된 API.
 */
function normalizeOllamaTransportPayload(
  payload: NodeProviderTransportPayload,
): JsonTransportPayload & { api: OllamaCloudTransportApi } {
  const normalized = normalizeJsonTransportPayload(
    payload,
    "ollama cloud",
  );
  const api = parseOllamaApi(payload.api);
  if (api === null) {
    throw new TypeError(
      "ollama cloud api must be native, openai-chat, responses, or anthropic",
    );
  }
  return { ...normalized, api };
}

/**
 * Resolves the default transport target for a plain chat format.
 * 일반 채팅 형식의 기본 전송 대상을 결정하는 함수.
 *
 * @param format - Provider format number. 제공자 형식 번호.
 * @returns The target name and URL, or null. 대상 이름·URL 또는 null.
 */
function getTransportTarget(format: number): TransportTarget | null {
  if (format === LLM_FORMATS.OpenAICompatible) {
    return { name: "openai", url: DEFAULT_OPENAI_CHAT_COMPLETIONS_URL };
  }
  if (format === LLM_FORMATS.OpenAIResponseAPI) {
    return { name: "openai responses", url: DEFAULT_OPENAI_RESPONSES_URL };
  }
  if (format === LLM_FORMATS.OpenAILegacyInstruct) {
    return { name: "openai completions", url: DEFAULT_OPENAI_COMPLETIONS_URL };
  }
  if (format === LLM_FORMATS.Anthropic) {
    return { name: "anthropic", url: DEFAULT_ANTHROPIC_MESSAGES_URL };
  }
  if (format === LLM_FORMATS.Cohere) {
    return { name: "cohere", url: DEFAULT_COHERE_CHAT_URL };
  }
  if (format === LLM_FORMATS.NovelList) {
    return { name: "novellist", url: DEFAULT_NOVELLIST_API_URL };
  }
  return null;
}

/**
 * Parses a Horde JSON document without surfacing the parse error.
 * 파싱 오류를 노출하지 않고 Horde JSON 문서를 파싱하는 함수.
 *
 * @param text - Raw JSON text. 원시 JSON 텍스트.
 * @returns The parsed object, or null. 파싱된 객체 또는 null.
 */
function parseHordeJob(text: string): HordeJob | null {
  try {
    const parsed: unknown = JSON.parse(text);
    const job = hordeJobSchema.safeParse(parsed);
    return job.success ? job.data : null;
  } catch {
    return null;
  }
}

/**
 * Reads the Horde status URL and warning text from a job document.
 * 잡 문서에서 Horde 상태 URL과 경고 텍스트를 읽는 함수.
 *
 * @param job - Parsed Horde job document. 파싱된 Horde 잡 문서.
 * @returns Status URL, or null when the id is invalid. 상태 URL 또는 id가 잘못되면 null.
 */
function readHordeStatusUrl(job: HordeJob): string | null {
  const id = job.id;
  if (typeof id !== "string") return null;
  return buildStableHordeStatusUrl(id);
}

/**
 * Builds the Horde "response not possible" warning suffix.
 * Horde "응답 불가" 경고 접미사를 만드는 함수.
 *
 * @param job - Parsed Horde job document. 파싱된 Horde 잡 문서.
 * @returns Warning suffix, empty when absent. 경고 접미사 또는 없을 때 빈 문자열.
 */
function readHordeWarning(job: HordeJob): string {
  const message = job.message;
  return message ? `with ${message}` : "";
}

const hordeGenerationSchema = z.strictObject({
  text: z.string().nullable().optional(),
});

const hordeJobSchema = z.strictObject({
  id: z.string().optional(),
  message: z.string().optional(),
  is_possible: z.boolean().optional(),
  done: z.boolean().optional(),
  generations: z.array(hordeGenerationSchema).optional(),
});

type HordeJob = z.infer<typeof hordeJobSchema>;

/**
 * Reads the first generated text of a completed Horde response.
 * 완료된 Horde 응답의 첫 생성 텍스트를 읽는 함수.
 *
 * @param data - Parsed Horde status document. 파싱된 Horde 상태 문서.
 * @returns Success or empty-generation failure response. 성공 또는 generation 없음 실패 응답.
 */
function readHordeCompletion(data: HordeJob): NodeProviderSerializableResponse {
  const generation = data.generations?.[0];
  if (!generation) {
    return {
      type: "fail",
      result: "No Generations when done",
      noRetry: true,
    };
  }
  return {
    type: "success",
    result: generation.text ?? "",
  };
}

/** Polling inputs for one Horde status loop. Horde 상태 루프 한 회차의 폴링 입력. */
interface HordePollOptions {
  fetchImpl: typeof fetch;
  sleep: (delayMs?: number) => Promise<void>;
  statusUrl: string;
  warning: string;
  signal?: AbortSignal;
}

/** Outcome of one Horde status poll. Horde 상태 폴링 한 회차의 결과. */
interface HordeStatusOutcome {
  response: NodeProviderSerializableResponse;
  cancelJob: boolean;
}

/**
 * Builds the Horde cancellation helper.
 * Horde 취소 보조 함수를 만드는 함수.
 *
 * @param fetchImpl - Transport used for the delete call. 삭제 호출에 사용할 전송 함수.
 * @param statusUrl - Horde status URL. Horde 상태 URL.
 * @returns Cancellation helper that swallows transport errors. 전송 오류를 삼키는 취소 보조 함수.
 */
function createHordeCancel(
  fetchImpl: typeof fetch,
  statusUrl: string,
): () => Promise<void> {
  return async () => {
    try {
      await fetchImpl(statusUrl, { method: "DELETE", redirect: "error" });
    } catch {
      /* the Horde job may already be gone */
    }
  };
}

/**
 * Reads one Horde status update into a poll outcome.
 * Horde 상태 갱신 하나를 폴링 결과로 읽는 함수.
 *
 * @param statusResponse - Status response. 상태 응답.
 * @param statusText - Raw status text. 원시 상태 텍스트.
 * @param warning - Warning suffix for impossible responses. 응답 불가 경고 접미사.
 * @returns The outcome, or null to keep polling. 결과 또는 폴링 지속 시 null.
 */
function readHordeStatusUpdate(
  statusResponse: Response,
  statusText: string,
  warning: string,
): HordeStatusOutcome | null {
  const data = parseHordeJob(statusText);
  if (data === null) {
    return {
      response: {
        type: "fail",
        result: statusText || "Invalid Horde status response",
      },
      cancelJob: false,
    };
  }
  if (!statusResponse.ok) {
    return { response: { type: "fail", result: statusText }, cancelJob: false };
  }
  if (!data.is_possible) {
    return {
      response: {
        type: "fail",
        result: `Response not possible${warning}`,
        noRetry: true,
      },
      cancelJob: true,
    };
  }
  if (data.done && data.generations) {
    return { response: readHordeCompletion(data), cancelJob: false };
  }
  return null;
}

/**
 * Polls the Horde status URL until completion, fault or abort.
 * 완료·오류·중단까지 Horde 상태 URL을 폴링하는 함수.
 *
 * @param options - Polling inputs. 폴링 입력.
 * @returns The Horde chat response. Horde 채팅 응답.
 */
async function pollHordeStatus(
  options: HordePollOptions,
): Promise<NodeProviderSerializableResponse> {
  const cancel = createHordeCancel(options.fetchImpl, options.statusUrl);
  try {
    for (;;) {
      options.signal?.throwIfAborted();
      await options.sleep(HORDE_POLL_INTERVAL_MS);
      options.signal?.throwIfAborted();
      const statusResponse = await options.fetchImpl(options.statusUrl, {
        signal: options.signal,
        redirect: "error",
      });
      const statusText = await statusResponse.text();
      const outcome = readHordeStatusUpdate(
        statusResponse,
        statusText,
        options.warning,
      );
      if (outcome === null) continue;
      if (outcome.cancelJob) await cancel();
      return outcome.response;
    }
  } catch (error) {
    if (options.signal?.aborted) await cancel();
    throw error;
  }
}

/**
 * Runs the Stable Horde text-async handler end to end.
 * Stable Horde 텍스트 비동기 핸들러를 처음부터 끝까지 실행하는 함수.
 *
 * @param fetchImpl - Transport used for Horde calls. Horde 호출에 사용할 전송 함수.
 * @param sleep - Delay helper. 지연 보조 함수.
 * @param payload - Untrusted provider payload. 신뢰할 수 없는 제공자 페이로드.
 * @param context - Cancellation context. 취소 문맥.
 * @returns The Horde chat response. Horde 채팅 응답.
 */
async function runHordeHandler(
  fetchImpl: typeof fetch,
  sleep: (delayMs?: number) => Promise<void>,
  payload: NodeProviderExecutionPayload,
  context: ProviderExecutionContext | undefined,
): Promise<NodeProviderSerializableResponse> {
  const input = normalizeJsonTransportPayload(payload, "stable horde");
  const submission = await fetchImpl(STABLE_HORDE_TEXT_ASYNC_URL, {
    method: "POST",
    headers: input.headers,
    body: input.body,
    signal: context?.signal,
    redirect: "error",
  });
  const submissionText = await submission.text();
  if (submission.status !== 202) {
    return { type: "fail", result: submissionText };
  }
  const job = parseHordeJob(submissionText);
  if (job === null) {
    return {
      type: "fail",
      result: submissionText || "Invalid Horde response",
    };
  }
  const statusUrl = readHordeStatusUrl(job);
  if (!statusUrl) {
    return {
      type: "fail",
      result: "Invalid Horde generation id",
      noRetry: true,
    };
  }
  return pollHordeStatus({
    fetchImpl,
    sleep,
    statusUrl,
    warning: readHordeWarning(job),
    signal: context?.signal,
  });
}

/**
 * Builds the built-in and extra provider handlers.
 * 내장·추가 제공자 핸들러를 만드는 함수.
 *
 * @param options - Executor options. 실행기 옵션.
 * @returns The handler map. 핸들러 맵.
 */
function buildProviderHandlers(
  options: ProviderExecutorOptions,
): ProviderHandlers<NodeProviderExecutionPayload, ProviderExecutionContext> {
  const sleep = options.sleep ?? defaultSleep;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  return {
    echo: async (payload) => {
      const input = normalizeEchoPayload(payload);
      if (input.delayMs > 0) await sleep(input.delayMs);
      return { type: "success", result: input.message };
    },
    openai: async (payload, context) => {
      const input = normalizeMistralPayload(payload);
      const response = await fetchImpl(DEFAULT_MISTRAL_API_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${input.apiKey}`,
        },
        body: input.body,
        signal: context?.signal,
        redirect: "error",
      });
      const data: unknown = await response.json();
      return decodeMistralResponse(response.ok, data, input.httpErrorPrefix);
    },
    horde: async (payload, context) =>
      runHordeHandler(fetchImpl, sleep, payload, context),
    ...(options.extraHandlers ?? {}),
  };
}

/**
 * Builds the deduplicated route list for the supported formats.
 * 지원 형식의 중복 제거된 경로 목록을 만드는 함수.
 *
 * @param formats - Supported format numbers. 지원 형식 번호 목록.
 * @returns Frozen route list. 동결된 경로 목록.
 */
function buildProviderRoutes(
  formats: readonly number[],
): readonly ProviderRoute[] {
  const unique = new Set(formats.map(resolveProviderRoute));
  const routes: ProviderRoute[] = [];
  for (const route of unique) {
    if (route) routes.push(route);
  }
  return Object.freeze(routes);
}

/**
 * Checks whether a format has a local handler.
 * 로컬 핸들러가 있는 형식인지 확인하는 함수.
 *
 * @param surface - Executor surface. 실행기 표면.
 * @param format - Provider format number. 제공자 형식 번호.
 * @returns True when executable locally. 로컬 실행 가능하면 true.
 */
function supportsFormat(
  surface: ProviderExecutorSurface,
  format: number,
): boolean {
  return (
    surface.supportedFormats.has(format) &&
    canExecuteProviderRoute(format, surface.handlers)
  );
}

/**
 * Executes one normalized provider request.
 * 정규화된 제공자 요청 하나를 실행하는 함수.
 *
 * @param surface - Executor surface. 실행기 표면.
 * @param rawInput - Untrusted request body. 신뢰할 수 없는 요청 본문.
 * @param context - Cancellation context. 취소 문맥.
 * @returns Handled flag and chat response. 처리 여부와 채팅 응답.
 * @throws For invalid requests. / 잘못된 요청 시.
 */
async function executeProvider(
  surface: ProviderExecutorSurface,
  rawInput: NodeProviderExecutionRequestInput | undefined,
  context: ProviderExecutionContext = {},
): Promise<NodeProviderExecutionResult> {
  const normalized = normalizeNodeProviderExecutionRequest(rawInput);
  if (normalized.error !== undefined) {
    throw new TypeError(normalized.error);
  }
  const input = normalized.value;
  if (!supportsFormat(surface, input.format)) return { handled: false };
  const response = await executeProviderRoute(
    input.format,
    input.payload,
    surface.handlers,
    { context },
  );
  if (response.type === "streaming" || response.type === "multiline") {
    return {
      handled: true,
      response: {
        type: "fail",
        result: "Provider response is not serializable",
        noRetry: true,
      },
    };
  }
  return { handled: true, response };
}

/**
 * Builds the concrete transport request for a transport format.
 * 전송 형식의 구체적인 전송 요청을 만드는 함수.
 *
 * @param format - Provider format number. 제공자 형식 번호.
 * @param payload - Untrusted provider payload. 신뢰할 수 없는 제공자 페이로드.
 * @returns The transport request, or null when unsupported. 전송 요청 또는 미지원 시 null.
 */
function buildTransportRequest(
  format: number,
  payload: NodeProviderTransportPayload,
): TransportRequest | null {
  if (format === LLM_FORMATS.GoogleCloud) {
    const normalized = normalizeGoogleTransportPayload(payload);
    return {
      url: buildGoogleGenerateContentUrl(normalized.modelId, normalized.apiKey),
      body: normalized.body,
      headers: normalized.headers,
    };
  }
  if (format === LLM_FORMATS.NovelAI) {
    const normalized = normalizeNovelAITransportPayload(payload);
    const url = resolveNovelAIGenerateUrl(normalized.variant);
    if (!url) return null;
    return { url, body: normalized.body, headers: normalized.headers };
  }
  if (format === LLM_FORMATS.NanoGPT) {
    const normalized = normalizeNanoGPTTransportPayload(payload);
    const url = resolveNanoGPTTransportUrl(
      normalized.api,
      normalized.subscription,
    );
    if (!url) return null;
    return { url, body: normalized.body, headers: normalized.headers };
  }
  if (format === LLM_FORMATS.Ollama) {
    const normalized = normalizeOllamaTransportPayload(payload);
    const url = resolveOllamaCloudTransportUrl(normalized.api);
    if (!url) return null;
    return { url, body: normalized.body, headers: normalized.headers };
  }
  const target = getTransportTarget(format);
  if (!target) return null;
  const normalized = normalizeJsonTransportPayload(payload, target.name);
  return { url: target.url, body: normalized.body, headers: normalized.headers };
}

/**
 * Parses a transport response body, keeping raw text when not JSON.
 * 전송 응답 본문을 파싱하고 JSON이 아니면 원문 텍스트를 유지하는 함수.
 *
 * @param text - Raw response text. 원시 응답 텍스트.
 * @returns Parsed JSON or the raw text. 파싱된 JSON 또는 원문 텍스트.
 */
function parseTransportData(text: string): ProviderTransportData {
  try {
    const parsed: unknown = JSON.parse(text);
    const validated = providerTransportDataSchema.safeParse(parsed);
    return validated.success ? validated.data : text;
  } catch {
    return text;
  }
}

/**
 * Executes one normalized provider transport request.
 * 정규화된 제공자 전송 요청 하나를 실행하는 함수.
 *
 * @param surface - Executor surface. 실행기 표면.
 * @param rawInput - Untrusted request body. 신뢰할 수 없는 요청 본문.
 * @param context - Cancellation context. 취소 문맥.
 * @returns Handled flag and transport response. 처리 여부와 전송 응답.
 * @throws For invalid requests. / 잘못된 요청 시.
 */
async function executeTransportProvider(
  surface: ProviderExecutorSurface,
  rawInput: NodeProviderTransportRequestInput | undefined,
  context: ProviderExecutionContext = {},
): Promise<NodeProviderTransportResult> {
  const normalized = normalizeNodeProviderTransportRequest(rawInput);
  if (normalized.error !== undefined) {
    throw new TypeError(normalized.error);
  }
  const input = normalized.value;
  if (!surface.supportedTransportFormats.has(input.format)) {
    return { handled: false };
  }
  const request = buildTransportRequest(input.format, input.payload);
  if (!request) return { handled: false };
  const response = await surface.fetchImpl(request.url, {
    method: "POST",
    headers: request.headers,
    body: request.body,
    signal: context.signal,
    redirect: "error",
  });
  const text = await response.text();
  return {
    handled: true,
    response: {
      ok: response.ok,
      status: response.status,
      data: parseTransportData(text),
    },
  };
}

/**
 * Maps a caught route error onto a client failure descriptor.
 * 캐치된 라우트 오류를 클라이언트 실패 서술자로 바꾸는 함수.
 *
 * @param error - Caught error. 캐치된 오류.
 * @returns Failure descriptor, or null to rethrow. 실패 서술자 또는 재발생용 null.
 */
function providerRouteFailure(
  error: unknown,
): { message: string; status: 204 | 400 } | null {
  if (error instanceof TypeError || error instanceof RangeError) {
    return { message: error.message, status: 400 };
  }
  if (error instanceof Error && error.name === "AbortError") {
    return { message: "", status: 204 };
  }
  return null;
}

/**
 * Registers capabilities and execution routes with caller-provided guards.
 * 전달받은 보호 미들웨어로 capability·실행 라우트를 등록하는 함수.
 *
 * @param app - Hono application. Hono 앱.
 * @param options - Auth and limiter middlewares. 인증·제한 미들웨어.
 * @param surface - Executor surface. 실행기 표면.
 */
function registerProviderRoutes(
  app: Hono,
  options: ProviderRouteOptions,
  surface: ProviderExecutorSurface,
): void {
  const guards = executorRouteGuards(options.auth, options.limiter);
  if (guards.length) app.use("/api/chat-executor/providers", ...guards);
  app.get("/api/chat-executor/providers", (c) =>
    c.json({
      formats: surface.formats,
      routes: surface.routes,
      transportFormats: surface.transportFormats,
    }),
  );

  if (guards.length) app.use("/api/chat-executor/provider", ...guards);
  app.post("/api/chat-executor/provider", async (c) => {
    try {
      const body = await c.req
        .json<NodeProviderExecutionRequestInput | undefined>()
        .catch(() => undefined);
      return c.json(
        await executeProvider(surface, body, {
          signal: c.req.raw.signal,
        }),
      );
    } catch (error) {
      const failure = providerRouteFailure(error);
      if (!failure) throw error;
      if (failure.status === 204) return c.body(null, 204);
      return c.json({ error: failure.message }, 400);
    }
  });

  if (guards.length) app.use("/api/chat-executor/transport", ...guards);
  app.post("/api/chat-executor/transport", async (c) => {
    try {
      const body = await c.req
        .json<NodeProviderTransportRequestInput | undefined>()
        .catch(() => undefined);
      return c.json(
        await executeTransportProvider(surface, body, {
          signal: c.req.raw.signal,
        }),
      );
    } catch (error) {
      const failure = providerRouteFailure(error);
      if (!failure) throw error;
      if (failure.status === 204) return c.body(null, 204);
      return c.json({ error: failure.message }, 400);
    }
  });
}

/**
 * Creates the Node provider executor.
 * Node 제공자 실행기를 만드는 함수.
 *
 * @param options - Transport, sleep and handler overrides. 전송·지연·핸들러 재정의.
 * @returns Capability, execution and route registration surface. capability·실행·라우트 등록 표면.
 */
export function createNodeProviderExecutor(
  options: ProviderExecutorOptions = {},
) {
  const formats = Object.freeze([
    LLM_FORMATS.Echo,
    LLM_FORMATS.Mistral,
    LLM_FORMATS.Horde,
    ...(options.extraFormats ?? []),
  ]);
  const transportFormats = Object.freeze([
    LLM_FORMATS.OpenAICompatible,
    LLM_FORMATS.OpenAIResponseAPI,
    LLM_FORMATS.OpenAILegacyInstruct,
    LLM_FORMATS.Anthropic,
    LLM_FORMATS.GoogleCloud,
    LLM_FORMATS.Cohere,
    LLM_FORMATS.NovelAI,
    LLM_FORMATS.NovelList,
    LLM_FORMATS.NanoGPT,
    LLM_FORMATS.Ollama,
  ]);
  const surface: ProviderExecutorSurface = {
    sleep: options.sleep ?? defaultSleep,
    fetchImpl: options.fetchImpl ?? globalThis.fetch,
    handlers: buildProviderHandlers(options),
    formats,
    routes: buildProviderRoutes(formats),
    transportFormats,
    supportedFormats: new Set<number>(formats),
    supportedTransportFormats: new Set<number>(transportFormats),
  };
  return {
    formats: surface.formats,
    routes: surface.routes,
    transportFormats: surface.transportFormats,
    supports: (format: number) => supportsFormat(surface, format),
    supportsTransport: (format: number) =>
      surface.supportedTransportFormats.has(format),
    execute: (
      rawInput: NodeProviderExecutionRequestInput | undefined,
      context?: ProviderExecutionContext,
    ) => executeProvider(surface, rawInput, context),
    executeTransport: (
      rawInput: NodeProviderTransportRequestInput | undefined,
      context?: ProviderExecutionContext,
    ) => executeTransportProvider(surface, rawInput, context),
    registerRoutes: (app: Hono, routeOptions: ProviderRouteOptions = {}) =>
      registerProviderRoutes(app, routeOptions, surface),
    resolveRoute: resolveProviderRoute,
  };
}