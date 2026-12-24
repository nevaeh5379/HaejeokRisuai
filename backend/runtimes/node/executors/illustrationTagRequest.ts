/**
 * Prepared submodel tag-request execution and parsing for the Node executor.
 * Node 실행기의 보조 모델 태그 요청 실행 및 파싱 모듈.
 */
import { z } from "zod";
import {
  describeIllustrationError,
  IllustrationRequestError,
  type IllustrationTagRequest,
  type IllustrationTarget,
} from "../../../../shared/protocol/src/illustration.ts";
import type { IllustrationRecord } from "../../../../shared/protocol/src/illustrationRunner.ts";
import { illustrationJobKey } from "../../../../shared/protocol/src/illustrationRunner.ts";
import { parseJsonObject } from "../../../../shared/protocol/jsonValue.ts";
import type { JsonObject } from "../../../../shared/protocol/json.ts";
import { decodeIllustrationTagResponse } from "./illustrationTagResponse.ts";

const FORBIDDEN_SUBMODEL_HEADERS_REGEX =
  /^(host|connection|content-length|risu-auth|x-risu-client-id)$/i;
const HEADER_NEWLINE_REGEX = /[\r\n]/;
const MAX_TAG_REQUEST_BYTES = 16 * 1024 * 1024;
const HORDE_POLL_TIMEOUT_MS = 10 * 60 * 1000;
const HORDE_POLL_INTERVAL_MS = 1000;
const TAG_REQUEST_TIMEOUT_MS = 10 * 60 * 1000;

/** Transport and prepared-request state needed to run one tag request. 태그 요청 하나 실행에 필요한 전송·준비 요청 상태. */
export interface TagRequestContext {
  fetchImpl?: typeof fetch;
  inputs: Map<string, IllustrationTagRequest | undefined>;
}

const echoBodySchema = z.object({
  delayMs: z.union([z.number(), z.string()]).optional().catch(undefined),
  message: z.unknown().optional(),
});

const hordeSubmitSchema = z.object({
  id: z.string(),
});

const hordeStatusSchema = z.object({
  done: z.boolean().optional().catch(undefined),
  faulted: z.boolean().optional().catch(undefined),
});

const tagRequestEnvelopeSchema = z.object({
  url: z.string(),
  body: z.unknown(),
  headers: z.unknown().optional(),
});

/**
 * Waits out an Echo delay and returns the echoed message.
 *
 * 한국어: Echo 지연을 기다린 뒤 응답 메시지를 반환하는 함수.
 */
export async function echoTagMessage(body: JsonObject): Promise<string> {
  const parsed = echoBodySchema.safeParse(body);
  const delayMs = Number(parsed.success ? parsed.data.delayMs : undefined) || 0;
  await new Promise((resolve) =>
    setTimeout(resolve, Math.min(HORDE_POLL_TIMEOUT_MS, Math.max(0, delayMs))),
  );
  const message = parsed.success ? parsed.data.message : undefined;
  return String(message ?? "Echo Message");
}

/**
 * Polls a Horde async job until it finishes, faults, or times out.
 *
 * 한국어: Horde 비동기 잡이 완료, 오류 또는 시간 초과될 때까지 폴링하는 함수.
 */
async function pollHordeTagResult(
  fetchImpl: typeof fetch,
  request: IllustrationTagRequest,
  data: unknown,
): Promise<string> {
  const submitted = hordeSubmitSchema.safeParse(data);
  if (!submitted.success) {
    throw new Error("The submodel job id is missing");
  }
  const url = new URL(request.url);
  url.pathname = `/api/v2/generate/text/status/${encodeURIComponent(submitted.data.id)}`;
  const start = Date.now();
  while (Date.now() - start < HORDE_POLL_TIMEOUT_MS) {
    const response = await fetchImpl(url, {
      headers: request.headers,
      signal: AbortSignal.timeout(60000),
      redirect: "error",
    });
    if (!response.ok) {
      throw new IllustrationRequestError(
        describeIllustrationError({ status: response.status }, "tags").code,
        response.status,
      );
    }
    const result: unknown = await response.json();
    const status = hordeStatusSchema.safeParse(result);
    if (status.success && status.data.faulted) {
      throw new Error("The submodel job failed");
    }
    if (status.success && status.data.done) {
      return decodeIllustrationTagResponse(result);
    }
    await new Promise((resolve) =>
      setTimeout(resolve, HORDE_POLL_INTERVAL_MS),
    );
  }
  throw new Error("The submodel job timed out");
}

/**
 * Executes the transient submodel request, including Echo delays and Horde polling.
 *
 * 한국어: 임시 보관한 보조 모델 요청을 실행하며 Echo 지연 및 Horde 결과 조회를 처리하는 함수.
 *
 * @param context - Transport and prepared-request state. / 전송 및 준비 요청 상태.
 * @param target - Stable slot identifiers. / 삽화 대상 식별자.
 * @param record - Record carrying the requested version. / 요청 버전을 담은 레코드.
 * @returns Tag text written by the submodel. / 보조 모델이 생성한 태그 텍스트.
 */
export async function runTagRequest(
  context: TagRequestContext,
  target: IllustrationTarget,
  record: IllustrationRecord,
): Promise<string> {
  const request = context.inputs.get(
    `${illustrationJobKey(target)}:${record.item.version}`,
  );
  if (!request) throw new Error("The prepared submodel request is missing");
  if (request.url === "risu:echo") {
    return echoTagMessage(request.body);
  }
  const fetchImpl = context.fetchImpl ?? fetch;
  const response = await fetchImpl(request.url, {
    method: "POST",
    headers: request.headers,
    body: JSON.stringify(request.body),
    redirect: "error",
    signal: AbortSignal.timeout(TAG_REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new IllustrationRequestError(
      describeIllustrationError({ status: response.status }, "tags").code,
      response.status,
    );
  }
  const data: unknown = await response.json();
  if (request.url.includes("/api/v2/generate/text/async")) {
    return pollHordeTagResult(fetchImpl, request, data);
  }
  return decodeIllustrationTagResponse(data);
}

/** Parses and sanitizes caller-supplied submodel headers. 호출자가 제공한 보조 모델 헤더를 파싱하고 정제한다. */
function parseTagRequestHeaders(value: unknown): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (value === undefined || value === null) return headers;
  const parsed = z.record(z.string(), z.string()).safeParse(value);
  if (!parsed.success) {
    throw new TypeError("Invalid submodel header");
  }
  for (const [key, text] of Object.entries(parsed.data)) {
    if (HEADER_NEWLINE_REGEX.test(`${key}${text}`)) {
      throw new TypeError("Invalid submodel header");
    }
    if (!FORBIDDEN_SUBMODEL_HEADERS_REGEX.test(key)) {
      headers[key.toLowerCase()] = text;
    }
  }
  return headers;
}

/**
 * Parses the optional prepared submodel request from untrusted input.
 *
 * 한국어: 외부 입력에서 선택적 보조 모델 요청을 파싱하는 함수.
 *
 * @param value - Raw tagRequest field. / 원시 tagRequest 필드.
 * @returns Prepared request, or undefined when absent. / 준비된 요청, 없으면 undefined.
 * @throws For invalid url, body, headers, or oversized requests. / 잘못된 url, 본문, 헤더 또는 크기 초과 시 예외를 던진다.
 */
export function parseTagRequest(
  value: unknown,
): IllustrationTagRequest | undefined {
  if (value === undefined) return undefined;
  const parsed = tagRequestEnvelopeSchema.safeParse(value);
  if (!parsed.success) {
    throw new TypeError("Invalid submodel request");
  }
  const body = parseJsonObject(parsed.data.body);
  if (!body) throw new TypeError("Invalid submodel body");
  const headers = parseTagRequestHeaders(parsed.data.headers);
  const request: IllustrationTagRequest = {
    url: parsed.data.url,
    headers,
    body,
  };
  if ("stream" in body) body.stream = false;
  if (Buffer.byteLength(JSON.stringify(request)) > MAX_TAG_REQUEST_BYTES) {
    throw new TypeError("Submodel request exceeds 16 MiB");
  }
  return request;
}
