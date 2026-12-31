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
import { readUntrustedResponseJson } from "../boundaries/httpJson.ts";
import {
  decodeIllustrationTagResponse,
  parseEchoBody,
  parseTagRequest,
} from "../boundaries/illustration.ts";
import { safeParseBoundaryValue } from "../boundaries/json.ts";

export { parseTagRequest };

const HORDE_POLL_TIMEOUT_MS = 10 * 60 * 1000;
const HORDE_POLL_INTERVAL_MS = 1000;
const TAG_REQUEST_TIMEOUT_MS = 10 * 60 * 1000;

/** Transport and prepared-request state needed to run one tag request. 태그 요청 하나 실행에 필요한 전송·준비 요청 상태. */
export interface TagRequestContext {
  fetchImpl?: typeof fetch;
  inputs: Map<string, IllustrationTagRequest | undefined>;
}

const hordeSubmitSchema = z.strictObject({
  id: z.string(),
});

const hordeStatusSchema = z.strictObject({
  done: z.boolean().optional(),
  faulted: z.boolean().optional(),
});

/**
 * Waits out an Echo delay and returns the echoed message.
 *
 * 한국어: Echo 지연을 기다린 뒤 응답 메시지를 반환하는 함수.
 */
export async function echoTagMessage(
  body: IllustrationTagRequest["body"],
): Promise<string> {
  const { delayMs, message } = parseEchoBody(body);
  await new Promise((resolve) =>
    setTimeout(resolve, Math.min(HORDE_POLL_TIMEOUT_MS, Math.max(0, delayMs))),
  );
  return message;
}

/**
 * Polls a Horde async job until it finishes, faults, or times out.
 *
 * 한국어: Horde 비동기 잡이 완료, 오류 또는 시간 초과될 때까지 폴링하는 함수.
 */
async function pollHordeTagResult(
  fetchImpl: typeof fetch,
  request: IllustrationTagRequest,
  jobId: string,
): Promise<string> {
  const url = new URL(request.url);
  url.pathname = `/api/v2/generate/text/status/${encodeURIComponent(jobId)}`;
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
    const result = await readUntrustedResponseJson(response);
    const status = safeParseBoundaryValue(result, hordeStatusSchema);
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
  const data = await readUntrustedResponseJson(response);
  if (request.url.includes("/api/v2/generate/text/async")) {
    const submitted = safeParseBoundaryValue(data, hordeSubmitSchema);
    if (!submitted.success) {
      throw new Error("The submodel job id is missing");
    }
    return pollHordeTagResult(fetchImpl, request, submitted.data.id);
  }
  return decodeIllustrationTagResponse(data);
}
