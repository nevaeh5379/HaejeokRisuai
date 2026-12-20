/**
 * Prepared submodel tag-request execution and parsing for the Node executor.
 * Node 실행기를 위한 준비된 보조 모델 태그 요청 실행·파싱 모듈입니다.
 */
import {
  describeIllustrationError,
  IllustrationRequestError,
  type IllustrationTagRequest,
  type IllustrationTarget,
} from "../../../../shared/protocol/src/illustration.ts";
import type { IllustrationRecord } from "../../../../shared/protocol/src/illustrationRunner.ts";
import { illustrationJobKey } from "../../../../shared/protocol/src/illustrationRunner.ts";
import { objectProperty } from "../../../../shared/protocol/objectProperty.ts";
import { parseJsonObject } from "../../../../shared/protocol/jsonValue.ts";
import type { JsonObject } from "../../../../shared/protocol/json.ts";
import {
  decodeIllustrationTagResponse,
  readCandidate,
} from "./illustrationTagResponse.ts";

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

/**
 * Waits out an Echo delay and returns the echoed message.
 * Echo 지연을 기다린 뒤 메아리친 메시지를 반환하는 함수.
 *
 * @param body - Prepared Echo body. 준비된 Echo 본문.
 * @returns The echoed message text. 메아리친 메시지 텍스트.
 */
export async function echoTagMessage(
  body: JsonObject,
): Promise<string> {
  const delayMs = Number(objectProperty(body, "delayMs")) || 0;
  await new Promise((resolve) =>
    setTimeout(resolve, Math.min(HORDE_POLL_TIMEOUT_MS, Math.max(0, delayMs))),
  );
  const message = objectProperty(body, "message");
  return String(message ?? "Echo Message");
}

/**
 * Polls a Horde async job until it finishes, faults or times out.
 * Horde 비동기 잡이 완료·오류·시간 초과까지 폴링하는 함수.
 *
 * @param fetchImpl - Transport used for status checks. 상태 조회에 사용할 전송 함수.
 * @param request - Prepared Horde tag request. 준비된 Horde 태그 요청.
 * @param data - Submission response carrying the job id. 잡 id를 담은 제출 응답.
 * @returns Decoded tag text. 디코딩된 태그 텍스트.
 */
async function pollHordeTagResult(
  fetchImpl: typeof fetch,
  request: IllustrationTagRequest,
  data: unknown,
): Promise<string> {
  const jobId = readHordeJobId(data);
  const url = new URL(request.url);
  url.pathname = `/api/v2/generate/text/status/${encodeURIComponent(jobId)}`;
  const start = Date.now();
  while (Date.now() - start < HORDE_POLL_TIMEOUT_MS) {
    const status = await fetchHordeStatus(fetchImpl, request, url);
    const result: unknown = await status.json();
    if (readCandidate(result, ["faulted"])) {
      throw new Error("The submodel job failed");
    }
    if (readCandidate(result, ["done"])) {
      return decodeIllustrationTagResponse(result);
    }
    await new Promise((resolve) =>
      setTimeout(resolve, HORDE_POLL_INTERVAL_MS),
    );
  }
  throw new Error("The submodel job timed out");
}

/**
 * Reads and validates the Horde job id from the submission response.
 * 제출 응답에서 Horde 잡 id를 읽어 검증하는 함수.
 *
 * @param data - Submission response. 제출 응답.
 * @returns The job id. 잡 id.
 * @throws When the id is missing. / id가 없으면.
 */
function readHordeJobId(data: unknown): string {
  const jobId = readCandidate(data, ["id"]);
  if (typeof jobId !== "string") {
    throw new Error("The submodel job id is missing");
  }
  return jobId;
}

/**
 * Fetches one Horde status update, rejecting non-OK responses.
 * Horde 상태 갱신 하나를 조회하고 OK가 아닌 응답을 거부하는 함수.
 *
 * @param fetchImpl - Transport used for the check. 조회에 사용할 전송 함수.
 * @param request - Prepared Horde tag request. 준비된 Horde 태그 요청.
 * @param url - Status URL. 상태 조회 URL.
 * @returns The status response. 상태 응답.
 */
async function fetchHordeStatus(
  fetchImpl: typeof fetch,
  request: IllustrationTagRequest,
  url: URL,
): Promise<Response> {
  const status = await fetchImpl(url, {
    headers: request.headers,
    signal: AbortSignal.timeout(60000),
    redirect: "error",
  });
  if (!status.ok) {
    throw new IllustrationRequestError(
      describeIllustrationError({ status: status.status }, "tags").code,
      status.status,
    );
  }
  return status;
}

/**
 * Executes the transient submodel request, including Echo delays and Horde result polling.
 *
 * 한국어: 작업 중 임시 보관한 보조 모델 요청을 실행하고 Echo 지연·Horde 결과 조회도 처리하는 함수.
 *
 * @param context - Transport and prepared-request state. 전송·준비 요청 상태.
 * @param target - Stable slot identifiers. 안정적인 삽화 대상 ID.
 * @param record - Record carrying the requested version. 요청 버전을 담은 레코드.
 * @returns Tag text written by the submodel. 보조 모델이 작성한 태그 텍스트.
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
  const data = await sendTagRequest(fetchImpl, request);
  // Horde accepts a task first; poll its authenticated result on the server.
  if (request.url.includes("/api/v2/generate/text/async")) {
    return pollHordeTagResult(fetchImpl, request, data);
  }
  return decodeIllustrationTagResponse(data);
}

/**
 * Sends the prepared tag request and parses its JSON response.
 * 준비된 태그 요청을 보내 JSON 응답을 파싱하는 함수.
 *
 * @param fetchImpl - Transport used for the call. 호출에 사용할 전송 함수.
 * @param request - Prepared tag request. 준비된 태그 요청.
 * @returns Parsed response data. 파싱된 응답 데이터.
 */
async function sendTagRequest(
  fetchImpl: typeof fetch,
  request: IllustrationTagRequest,
): Promise<unknown> {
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
  return response.json();
}

/**
 * Parses and sanitizes the caller-supplied submodel headers.
 * 호출자가 제공한 보조 모델 헤더를 파싱·정제하는 함수.
 *
 * @param value - Raw headers bag. 원시 헤더 모음.
 * @returns Allowed headers with a JSON content type. JSON 콘텐츠 타입이 포함된 허용 헤더.
 * @throws For non-string values or header injection. / 문자열이 아닌 값·헤더 주입 시.
 */
function parseTagRequestHeaders(value: unknown): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (value === undefined || value === null) return headers;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("Invalid submodel header");
  }
  for (const [key, entry] of Object.entries(value)) {
    const text = typeof entry === "string" ? entry : null;
    if (text === null || HEADER_NEWLINE_REGEX.test(`${key}${text}`)) {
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
 * 신뢰할 수 없는 입력에서 선택적 준비 보조 모델 요청을 파싱하는 함수.
 *
 * @param value - Raw tagRequest field. 원시 tagRequest 필드.
 * @returns The prepared request, or undefined when absent. 준비 요청 또는 없으면 undefined.
 * @throws For invalid url, body, headers or oversized requests. / 잘못된 url·본문·헤더·크기 초과 시.
 */
export function parseTagRequest(
  value: unknown,
): IllustrationTagRequest | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("Invalid submodel request");
  }
  const url = objectProperty(value, "url");
  if (typeof url !== "string") throw new TypeError("Invalid submodel url");
  const body = parseJsonObject(objectProperty(value, "body"));
  if (!body) throw new TypeError("Invalid submodel body");
  const headers = parseTagRequestHeaders(objectProperty(value, "headers"));
  const request: IllustrationTagRequest = { url, headers, body };
  if ("stream" in body) body.stream = false;
  if (Buffer.byteLength(JSON.stringify(request)) > MAX_TAG_REQUEST_BYTES) {
    throw new TypeError("Submodel request exceeds 16 MiB");
  }
  return request;
}