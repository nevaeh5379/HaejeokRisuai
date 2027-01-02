import { SourceMapConsumer } from "source-map";
import mappingsWasmUrl from "source-map/lib/mappings.wasm?url";
import {
  CAPTURED_ALERT_STACK_MARKER,
  CAPTURED_FETCH_STACK_MARKER,
  isCapturedStackMarkerLine,
} from "./stackTrace";
import {
  asErrorInstance,
  logConsoleErrorWithCause,
} from "../boundaries/runtime";

export { CAPTURED_ALERT_STACK_MARKER, CAPTURED_FETCH_STACK_MARKER };

// Initialize the source-map library with the bundled wasm asset URL
SourceMapConsumer.initialize({
  "lib/mappings.wasm": mappingsWasmUrl,
});

// Timeout for fetch requests (10 seconds)
const FETCH_TIMEOUT_MS = 10000;

const STACK_LINE_PATTERN = /(http[s]?:\/\/[^\s)]+\.js):(\d+):(\d+)/;

export type StackTraceTranslationStatus =
  | "translated"
  | "not-applicable"
  | "failed";

export interface StackTraceTranslationResult {
  stackTrace: string;
  status: StackTraceTranslationStatus;
}

/**
 * Checks whether any stack line before the supplemental caller-frame marker
 * references a bundled `.js` URL.
 * 보충 호출자 프레임 마커 이전의 스택 줄 중 번들 `.js` URL을 참조하는 줄이 있는지 확인함.
 */
function hasOriginalBundledFrames(stackLines: string[]): boolean {
  for (const line of stackLines) {
    if (isCapturedStackMarkerLine(line)) {
      return false;
    }
    if (STACK_LINE_PATTERN.test(line)) {
      return true;
    }
  }
  return false;
}

/**
 * Collects the unique ".map" URLs referenced by stack trace lines.
 * 스택 트레이스 줄에서 참조하는 유일한 ".map" URL을 수집함.
 */
function collectMapUrls(stackLines: string[]): Set<string> {
  const urlsToFetch = new Set<string>();
  for (const line of stackLines) {
    if (isCapturedStackMarkerLine(line)) continue;
    const match = line.match(STACK_LINE_PATTERN);
    if (match) {
      urlsToFetch.add(match[1] + ".map");
    }
  }
  return urlsToFetch;
}

/**
 * Helper function to extract filename from URL for cleaner error messages
 */
function getFileName(url: string): string {
  try {
    const urlObj = new URL(url);
    return urlObj.pathname.split("/").pop() || url;
  } catch {
    return url;
  }
}

/**
 * Records a fetch/parse failure message and logs it to the console.
 * 가져오기/파싱 실패 메시지를 기록하고 콘솔에 출력함.
 */
function recordFailure(
  failedUrls: Map<string, string>,
  mapUrl: string,
  message: string,
  cause?: Error,
): void {
  failedUrls.set(mapUrl, message);
  logConsoleErrorWithCause(message, cause);
}

interface SourcemapFetchContext {
  consumerCache: Map<string, SourceMapConsumer>;
  failedUrls: Map<string, string>;
  signal?: AbortSignal;
}

/**
 * Parses the fetched sourcemap text body and stores the resulting consumer.
 * 가져온 sourcemap 텍스트 본문을 파싱하고 결과를 컨슈머로 저장함.
 */
async function storeParsedSourcemap(
  mapUrl: string,
  mapRes: Response,
  ctx: SourcemapFetchContext,
): Promise<void> {
  try {
    const mapText = await mapRes.text();
    if (ctx.signal?.aborted) return;
    const consumer = await new SourceMapConsumer(mapText);
    if (ctx.signal?.aborted) {
      consumer.destroy();
      return;
    }
    ctx.consumerCache.set(mapUrl, consumer);
  } catch (parseError) {
    if (ctx.signal?.aborted) return;
    const errorMsg = `Failed to parse sourcemap: ${getFileName(mapUrl)}`;
    ctx.failedUrls.set(mapUrl, errorMsg);
    logConsoleErrorWithCause(errorMsg, parseError);
  }
}

/**
 * Records a sourcemap network/timeout error unless aborted by the caller signal.
 * 호출자 시그널에 의해 중단되지 않은 경우 sourcemap 네트워크/시간 초과 오류를 기록함.
 */
function recordFetchError(
  mapUrl: string,
  fetchError: Error,
  ctx: SourcemapFetchContext,
): void {
  if (ctx.signal?.aborted) return;
  if (fetchError.name === "AbortError") {
    recordFailure(
      ctx.failedUrls,
      mapUrl,
      `Sourcemap fetch timed out: ${getFileName(mapUrl)}`,
    );
    return;
  }
  recordFailure(
    ctx.failedUrls,
    mapUrl,
    `Failed to fetch sourcemap: ${getFileName(mapUrl)}`,
    fetchError,
  );
}

/**
 * Records a sourcemap fetch failure for either an Error or non-Error thrown value.
 * Error 또는 비-Error 예외 값에 대한 sourcemap 가져오기 실패를 기록함.
 *
 * @param mapUrl - Sourcemap URL that failed. 실패한 sourcemap URL.
 * @param errorInstance - Narrowed Error instance, or null for non-Error throws. 좁혀진 Error 인스턴스 또는 비-Error 예외 시 null.
 * @param ctx - Fetch context containing cache, failures, and abort signal. 캐시, 실패 맵, 중단 시그널을 담은 컨텍스트.
 */
function handleFetchException(
  mapUrl: string,
  errorInstance: Error | null,
  ctx: SourcemapFetchContext,
): void {
  if (ctx.signal?.aborted) return;
  if (errorInstance) {
    recordFetchError(mapUrl, errorInstance, ctx);
    return;
  }
  const msg = `Failed to fetch sourcemap: ${getFileName(mapUrl)}`;
  ctx.failedUrls.set(mapUrl, msg);
  logConsoleErrorWithCause(msg);
}

/**
 * Fetches one sourcemap URL with a timeout and caches its consumer.
 * 하나의 sourcemap URL을 시간 제한과 함께 가져와 컨슈머를 캐싱함.
 */
async function fetchSourcemapConsumer(
  mapUrl: string,
  ctx: SourcemapFetchContext,
): Promise<void> {
  if (ctx.signal?.aborted) return;

  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  ctx.signal?.addEventListener("abort", onExternalAbort, { once: true });
  const timeoutId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const mapRes = await fetch(mapUrl, {
      method: "GET",
      signal: controller.signal,
    });
    if (ctx.signal?.aborted) return;
    if (!mapRes.ok) {
      recordFailure(
        ctx.failedUrls,
        mapUrl,
        `Sourcemap not found: ${getFileName(mapUrl)} (${mapRes.status} ${mapRes.statusText})`,
      );
      return;
    }
    await storeParsedSourcemap(mapUrl, mapRes, ctx);
  } catch (fetchError) {
    handleFetchException(mapUrl, asErrorInstance(fetchError), ctx);
  } finally {
    clearTimeout(timeoutId);
    ctx.signal?.removeEventListener("abort", onExternalAbort);
  }
}

/**
 * Translates one stack line through its cached consumer, if available.
 * 사용 가능한 경우 캐시된 컨슈머를 통해 하나의 스택 줄을 변환함.
 */
function translateStackLine(
  line: string,
  consumerCache: Map<string, SourceMapConsumer>,
): { line: string; translated: boolean } {
  if (isCapturedStackMarkerLine(line)) return { line, translated: false };
  const match = line.match(STACK_LINE_PATTERN);
  if (!match) return { line, translated: false };

  const [, url, lineNumber, columnNumber] = match;
  const consumer = consumerCache.get(url + ".map");
  if (!consumer) return { line, translated: false };

  const originalPosition = consumer.originalPositionFor({
    line: parseInt(lineNumber),
    column: parseInt(columnNumber),
  });
  if (!originalPosition.source) return { line, translated: false };

  if (originalPosition.name) {
    return {
      line: `    at ${originalPosition.name} (${originalPosition.source}:${originalPosition.line}:${originalPosition.column})`,
      translated: true,
    };
  }
  return {
    line: `    at ${originalPosition.source}:${originalPosition.line}:${originalPosition.column}`,
    translated: true,
  };
}

/**
 * Translates stack lines using cached consumers and destroys all consumers afterwards.
 * 캐시된 컨슈머로 스택 줄을 변환한 뒤 모든 컨슈머를 정리함.
 */
function applyConsumersAndCleanup(
  stackLines: string[],
  consumerCache: Map<string, SourceMapConsumer>,
  signal?: AbortSignal,
): { lines: string[]; translatedFrameCount: number } {
  let translatedFrameCount = 0;
  try {
    if (signal?.aborted) {
      return { lines: stackLines, translatedFrameCount: 0 };
    }
    const lines = stackLines.map((line) => {
      const result = translateStackLine(line, consumerCache);
      if (result.translated) translatedFrameCount += 1;
      return result.line;
    });
    return { lines, translatedFrameCount };
  } finally {
    for (const consumer of consumerCache.values()) consumer.destroy();
  }
}

export async function translateStackTrace(
  stackTrace: string,
  signal?: AbortSignal,
): Promise<StackTraceTranslationResult> {
  if (!stackTrace || signal?.aborted) {
    return { stackTrace: stackTrace || "", status: "not-applicable" };
  }

  const stackLines = stackTrace.split("\n");
  const urlsToFetch = collectMapUrls(stackLines);
  if (urlsToFetch.size === 0) {
    return { stackTrace, status: "not-applicable" };
  }

  const ctx: SourcemapFetchContext = {
    consumerCache: new Map<string, SourceMapConsumer>(),
    failedUrls: new Map<string, string>(),
    signal,
  };

  await Promise.all(
    Array.from(urlsToFetch).map((mapUrl) =>
      fetchSourcemapConsumer(mapUrl, ctx),
    ),
  );

  const { lines, translatedFrameCount } = applyConsumersAndCleanup(
    stackLines,
    ctx.consumerCache,
    signal,
  );

  if (signal?.aborted) {
    return { stackTrace, status: "not-applicable" };
  }
  if (translatedFrameCount === 0) {
    return {
      stackTrace,
      status: hasOriginalBundledFrames(stackLines)
        ? "failed"
        : "not-applicable",
    };
  }
  return {
    stackTrace: lines.join("\n"),
    status: "translated",
  };
}
