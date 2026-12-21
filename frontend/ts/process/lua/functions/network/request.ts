import { getLogger } from "@logtape/logtape";
import { fetchNative } from "../../../../core/globalApi.svelte";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "network"]);

const BANNED_URLS = [
  "https://realm.risuai.net",
  "https://risuai.net",
  "https://risuai.xyz",
];

let lastRequestResetTime = 0;
let lastRequestsCount = 0;

/**
 * Applies the per-minute request limit and returns a limit response when hit.
 * 분당 요청 제한을 적용하고 초과 시 제한 응답을 반환합니다.
 *
 * @returns Rate-limit JSON response, or null when the request may proceed. 속도 제한 JSON 응답 또는 요청 진행 가능 시 null입니다.
 */
function checkRequestRateLimit(): string | null {
  if (lastRequestResetTime + 60000 < Date.now()) {
    lastRequestsCount = 0;
    lastRequestResetTime = Date.now();
  }
  if (lastRequestsCount > 5) {
    return JSON.stringify({
      status: 429,
      data: "Too many requests. you can request 5 times per minute",
    });
  }
  lastRequestsCount++;
  return null;
}

/**
 * Validates a request URL against length, scheme, and banned hosts.
 * 요청 URL을 길이, 스킴, 금지 호스트 기준으로 검증합니다.
 *
 * @param url - Requested URL string. 요청된 URL 문자열입니다.
 * @returns Error JSON response, or null when the URL is allowed. 오류 JSON 응답 또는 URL이 허용되면 null입니다.
 */
function validateRequestUrl(url: string): string | null {
  if (url.length > 120) {
    return JSON.stringify({
      status: 413,
      data: "URL to large. max is 120 characters",
    });
  }
  if (!url.startsWith("https://")) {
    return JSON.stringify({
      status: 400,
      data: "Only https requests are allowed",
    });
  }
  for (const banned of BANNED_URLS) {
    if (url.startsWith(banned)) {
      return JSON.stringify({
        status: 400,
        data: "request to " + url + " is not allowed",
      });
    }
  }
  return null;
}

/**
 * Performs the validated GET request and wraps transport failures.
 * 검증된 GET 요청을 수행하고 전송 실패를 감쌉니다.
 *
 * @param url - Allowed HTTPS URL. 허용된 HTTPS URL입니다.
 * @returns Response JSON string with status and data. 상태와 데이터를 담은 응답 JSON 문자열입니다.
 */
async function performRequest(url: string): Promise<string> {
  try {
    const response = await fetchNative(url, { method: "GET" });
    const text = await response.text();
    return JSON.stringify({ status: response.status, data: text });
  } catch {
    return JSON.stringify({ status: 400, data: "internal error" });
  }
}

/**
 * Scripting API definition for `request`.
 * Performs a rate-limited HTTPS GET request and returns the response as a
 * JSON string with `status` and `data` fields. Only https URLs of up to 120
 * characters are allowed, requests to banned hosts are rejected, and each
 * caller is limited to 5 requests per minute. The API is only available for
 * ids present in the context's low level id set.
 *
 * `request` 스크립팅 API 정의입니다.
 * 속도가 제한된 HTTPS GET 요청을 수행하고 응답을 `status`와 `data` 필드를
 * 가진 JSON 문자열로 반환합니다. 120자를 초과하지 않는 https URL만 허용되며,
 * 금지된 호스트로의 요청은 거부되고, 호출자는 분당 5회로 제한됩니다.
 * 이 API는 컨텍스트의 로우 레벨 ID 집합에 포함된 ID에 대해서만 사용할 수 있습니다.
 */
export const requestApi: ScriptingApiDefinition = {
  name: "request",
  /**
   * Creates the `request` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `request` 핸들러를 생성합니다.
   */
  create: (ctx) => {
    return async (id: string, url: string) => {
      logger.debug("request called: url={url}", { url, mode: ctx.mode });

      if (!ctx.lowLevelIds.has(id)) {
        logger.debug("request denied: id not allowed: {id}", {
          id,
          mode: ctx.mode,
        });
        return;
      }

      const limited = checkRequestRateLimit();
      if (limited) {
        logger.debug("request rate-limited: url={url}", {
          url,
          mode: ctx.mode,
        });
        return limited;
      }

      const invalid = validateRequestUrl(url);
      if (invalid) return invalid;
      return await performRequest(url);
    };
  },
};
