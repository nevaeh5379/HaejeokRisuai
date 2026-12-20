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
 *
 * @param {string} id - The chat ID to search for in the fetch log.
 * @returns {fetchLog | null} - The fetch log entry if found, otherwise null.
 */
export function getFetchData(id: string) {
  for (const log of fetchLogs) if (log.chatId === id) return log;

  return null;
}

/**
 * Adds a fetch log entry.
 *
 * @param {Object} arg - The arguments for the fetch log entry.
 * @param {unknown} arg.body - The body of the request.
 * @param {{ [key: string]: string }} [arg.headers] - The headers of the request.
 * @param {unknown} arg.response - The response from the request.
 * @param {boolean} arg.success - Whether the request was successful.
 * @param {string} arg.url - The URL of the request.
 * @param {string} [arg.resType] - The response type.
 * @param {string} [arg.chatId] - The chat ID associated with the request.
 * @returns {number} - The index of the added fetch log entry.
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
 * 전역 페치 시도의 결과를 설명하는 메타데이터입니다.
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
 *
 * @returns {string} The formatted request log.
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
 *
 * @returns {fetchLog[]} The fetch logs array.
 */
export function getFetchLogs() {
  return fetchLogs;
}

/**
 * Pipes the fetch log to a readable stream.
 * @param {number} fetchLogIndex - The index of the fetch log.
 * @param {ReadableStream<Uint8Array>} readableStream - The readable stream to pipe.
 * @returns {ReadableStream<Uint8Array>} - The new readable stream.
 */
export function pipeFetchLog(
  fetchLogIndex: number,
  readableStream: ReadableStream<Uint8Array>,
) {
  const splited = readableStream.tee();

  void (async () => {
    const text = await new Response(splited[0]).text();
    fetchLogs[fetchLogIndex].response = text;
  })();

  return splited[1];
}
