import type { GlobalFetchArgs } from "./shared";

export interface fetchLog {
  body: string;
  header: string;
  response: string;
  success: boolean;
  date: string;
  url: string;
  responseType?: string;
  chatId?: string;
  status?: number;
}

const fetchLogs: fetchLog[] = [];

/**
 * Retrieves fetch data for a given chat ID.
 * 주어진 채팅 ID에 해당하는 페치 로그 항목을 조회함.
 *
 * @param id - Chat ID to search for in the fetch log. 페치 로그에서 검색할 채팅 ID.
 * @returns Matching fetch log entry, or null when not found. 일치하는 페치 로그 항목, 없으면 null.
 */
export function getFetchData(id: string) {
  for (const log of fetchLogs) if (log.chatId === id) return log;

  return null;
}

/**
 * Adds a fetch log entry.
 * 페치 로그 항목을 추가함.
 *
 * @param arg - Arguments for the fetch log entry (body, headers, response, success, url, resType, chatId, status). 페치 로그 항목 인자(body, headers, response, success, url, resType, chatId, status).
 * @returns Index of the added fetch log entry. 추가된 페치 로그 항목의 인덱스.
 */
export function addFetchLog(arg: {
  body: unknown;
  headers?: { [key: string]: string };
  response: unknown;
  success: boolean;
  url: string;
  resType?: string;
  chatId?: string;
  status?: number;
}): number {
  fetchLogs.unshift({
    body:
      typeof arg.body === "string"
        ? arg.body
        : JSON.stringify(arg.body, null, 2),
    header: JSON.stringify(arg.headers ?? {}, null, 2),
    response:
      typeof arg.response === "string"
        ? arg.response
        : JSON.stringify(arg.response, null, 2),
    responseType: arg.resType ?? "json",
    success: arg.success,
    date: new Date().toLocaleTimeString(),
    url: arg.url,
    chatId: arg.chatId,
    status: arg.status,
  });
  return 0;
}

/**
 * Metadata describing the outcome of a global fetch attempt.
 * 전역 페치 시도의 결과를 설명하는 메타데이터.
 */
export type FetchLogOutcome = {
  success: boolean;
  status?: number;
};

/**
 * Adds a fetch log entry in the global fetch log.
 *
 * @param response - The response data.
 * @param url - The URL of the fetch request.
 * @param arg - The arguments for the fetch request.
 * @param outcome - Success flag and HTTP status of the attempt.
 */
export function addFetchLogInGlobalFetch(
  response: unknown,
  url: string,
  arg: GlobalFetchArgs,
  outcome: FetchLogOutcome,
) {
  try {
    fetchLogs.unshift({
      body: JSON.stringify(arg.body, null, 2),
      header: JSON.stringify(arg.headers ?? {}, null, 2),
      response: JSON.stringify(response, null, 2),
      success: outcome.success,
      date: new Date().toLocaleTimeString(),
      url: url,
      chatId: arg.chatId,
      status: outcome.status,
    });
  } catch {
    fetchLogs.unshift({
      body: JSON.stringify(arg.body, null, 2),
      header: JSON.stringify(arg.headers ?? {}, null, 2),
      response: `${response}`,
      success: outcome.success,
      date: new Date().toLocaleTimeString(),
      url: url,
      chatId: arg.chatId,
      status: outcome.status,
    });
  }

  if (fetchLogs.length > 20) fetchLogs.pop();
}

/**
 * Retrieves the request log as a formatted string.
 * 요청 로그를 포맷된 문자열로 반환함.
 *
 * @returns Formatted request log. 포맷된 요청 로그 문자열.
 */
export function getRequestLog() {
  let logString = "";
  const b = "\n```json\n";
  const bend = "\n```\n";

  for (const log of fetchLogs) {
    logString +=
      `## ${log.date}\n\n* Request URL\n\n${b}${log.url}${bend}\n\n* Request Body\n\n${b}${log.body}${bend}\n\n* Request Header\n\n${b}${log.header}${bend}\n\n` +
      `* Response Body\n\n${b}${log.response}${bend}\n\n* Response Success\n\n${b}${log.success}${bend}\n\n`;
  }

  return logString;
}

/**
 * Retrieves the fetch logs array.
 * 페치 로그 배열을 반환함.
 *
 * @returns Fetch logs array. 페치 로그 배열.
 */
export function getFetchLogs() {
  return fetchLogs;
}

/**
 * Pipes the fetch log to a readable stream.
 * 페치 로그 기록을 위해 읽기 스트림을 분기함.
 *
 * @param fetchLogIndex - Index of the fetch log. 페치 로그 인덱스.
 * @param readableStream - Readable stream to pipe. 분기할 읽기 스트림.
 * @returns New readable stream for the caller. 호출자가 소비할 새 읽기 스트림.
 */
export function pipeFetchLog(
  fetchLogIndex: number,
  readableStream: ReadableStream<Uint8Array>,
) {
  // Capture the entry reference immediately so later unshift() calls never shift the target.
  const entry = fetchLogs[fetchLogIndex];
  if (!entry) return readableStream;

  const reader = readableStream.getReader();
  const decoder = new TextDecoder("utf-8");
  let captured = "";

  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            captured += decoder.decode();
            entry.response = captured;
            controller.close();
            return;
          }
          if (value) {
            captured += decoder.decode(value, { stream: true });
            controller.enqueue(value);
          }
        } catch (error) {
          captured += decoder.decode();
          entry.response = captured;
          controller.error(error);
        }
      },
      async cancel(reason) {
        captured += decoder.decode();
        entry.response = captured;
        await reader.cancel(reason);
      },
    },
    { highWaterMark: 0 },
  );
}
