import {
  createFetchLogAppender,
  createGlobalFetchLogAppender,
  type FetchLogOutcome,
  type StoredFetchLog,
} from "../../../boundaries/network";

export type { FetchLogOutcome };
export type fetchLog = StoredFetchLog;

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
 */
export const addFetchLog = createFetchLogAppender(fetchLogs);

/**
 * Adds a fetch log entry in the global fetch log.
 * 전역 페치 로그에 페치 로그 항목을 추가함.
 */
export const addFetchLogInGlobalFetch = createGlobalFetchLogAppender(fetchLogs);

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
  const splited = readableStream.tee();
  const logEntry = fetchLogs.at(fetchLogIndex);

  void (async () => {
    try {
      const text = await new Response(splited[0]).text();
      if (logEntry) logEntry.response = text;
    } catch (error) {
      // Stream errors are already surfaced to the caller via splited[1];
      // record the failure in the log entry without emitting an unhandled rejection.
      // 스트림 오류는 splited[1]을 통해 호출자에게 이미 전달되므로,
      // 처리되지 않은 거부 없이 로그 항목에만 실패를 기록함.
      if (logEntry) {
        logEntry.response = error instanceof Error ? error.message : String(error);
        logEntry.success = false;
      }
    }
  })();

  return splited[1];
}
