import { SourceMapConsumer } from "source-map";

// Initialize the source-map library with the wasm file location
SourceMapConsumer.initialize({
  "lib/mappings.wasm":
    "https://cdn.jsdelivr.net/npm/source-map@0.7.4/lib/mappings.wasm",
});

// Timeout for fetch requests (10 seconds)
const FETCH_TIMEOUT_MS = 10000;

const STACK_LINE_PATTERN = /(http[s]?:\/\/[^\s)]+\.js):(\d+):(\d+)/;

export interface StackTraceTranslationResult {
  stackTrace: string;
  didTranslate: boolean;
}

/**
 * Collects the unique ".map" URLs referenced by stack trace lines.
 * 스택 트레이스 줄에서 참조하는 유일한 ".map" URL을 수집합니다.
 */
function collectMapUrls(stackLines: string[]): Set<string> {
  const urlsToFetch = new Set<string>();
  for (const line of stackLines) {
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
 * 가져오기/파싱 실패 메시지를 기록하고 콘솔에 출력합니다.
 */
function recordFailure(
  failedUrls: Map<string, string>,
  mapUrl: string,
  message: string,
  cause?: unknown,
): void {
  failedUrls.set(mapUrl, message);
  if (cause === undefined) {
    console.error(message);
  } else {
    console.error(message, cause);
  }
}

/**
 * Parses the fetched JSON body and stores the resulting consumer.
 * 가져온 JSON 본문을 파싱하고 결과를 컨슈머로 저장합니다.
 */
async function storeParsedSourcemap(
  mapUrl: string,
  mapRes: Response,
  consumerCache: Map<string, SourceMapConsumer>,
  failedUrls: Map<string, string>,
): Promise<void> {
  try {
    const mapContent: unknown = await mapRes.json();
    const consumer = await new SourceMapConsumer(JSON.stringify(mapContent));
    consumerCache.set(mapUrl, consumer);
  } catch (parseError) {
    const errorMsg = `Failed to parse sourcemap: ${getFileName(mapUrl)}`;
    recordFailure(failedUrls, mapUrl, errorMsg, parseError);
  }
}

/**
 * Fetches one sourcemap URL with a timeout and caches its consumer.
 * 하나의 sourcemap URL을 시간 제한과 함께 가져와 컨슈머를 캐싱합니다.
 */
async function fetchSourcemapConsumer(
  mapUrl: string,
  consumerCache: Map<string, SourceMapConsumer>,
  failedUrls: Map<string, string>,
): Promise<void> {
  const controller = new AbortController();
  const timeoutId = setTimeout(
    () => controller.abort(),
    FETCH_TIMEOUT_MS,
  );

  try {
    const mapRes = await fetch(mapUrl, {
      method: "GET",
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    if (!mapRes.ok) {
      const errorMsg = `Sourcemap not found: ${getFileName(mapUrl)} (${mapRes.status} ${mapRes.statusText})`;
      recordFailure(failedUrls, mapUrl, errorMsg);
      return;
    }

    await storeParsedSourcemap(mapUrl, mapRes, consumerCache, failedUrls);
  } catch (fetchError) {
    clearTimeout(timeoutId);

    if (fetchError instanceof Error && fetchError.name === "AbortError") {
      const errorMsg = `Sourcemap fetch timed out: ${getFileName(mapUrl)}`;
      recordFailure(failedUrls, mapUrl, errorMsg);
    } else {
      const errorMsg = `Failed to fetch sourcemap: ${getFileName(mapUrl)}`;
      recordFailure(failedUrls, mapUrl, errorMsg, fetchError);
    }
  }
}

/**
 * Translates one stack line through its cached consumer, if available.
 * 사용 가능한 경우 캐시된 컨슈머를 통해 하나의 스택 줄을 변환합니다.
 */
function translateStackLine(
  line: string,
  consumerCache: Map<string, SourceMapConsumer>,
): { line: string; translated: boolean } {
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

export async function translateStackTrace(
  stackTrace: string,
): Promise<StackTraceTranslationResult> {
  if (!stackTrace) {
    return {
      stackTrace: "",
      didTranslate: false,
    };
  }

  const stackLines = stackTrace.split("\n");

  // Cache for SourceMapConsumer instances to avoid fetching/parsing the same map file multiple times
  const consumerCache = new Map<string, SourceMapConsumer>();
  // Track failed URLs to avoid duplicate warnings and repeated fetch attempts
  const failedUrls = new Map<string, string>(); // url -> error message

  // Step 1: Collect all unique mapUrls from stack trace
  const urlsToFetch = collectMapUrls(stackLines);

  if (urlsToFetch.size === 0) {
    return {
      stackTrace,
      didTranslate: false,
    };
  }

  // Step 2: Fetch all sourcemaps in parallel
  await Promise.all(
    Array.from(urlsToFetch).map((mapUrl) =>
      fetchSourcemapConsumer(mapUrl, consumerCache, failedUrls),
    ),
  );

  // Step 3: Process all stack lines in parallel while maintaining order
  let translatedFrameCount = 0;
  const newStackLines: string[] = [];
  try {
    const processedLines = stackLines.map((line) => {
      const result = translateStackLine(line, consumerCache);
      if (result.translated) translatedFrameCount += 1;
      return result.line;
    });
    newStackLines.push(...processedLines);
  } finally {
    // Clean up all cached consumers
    for (const consumer of consumerCache.values()) consumer.destroy();
  }

  if (translatedFrameCount === 0) {
    return {
      stackTrace,
      didTranslate: false,
    };
  }

  return {
    stackTrace: newStackLines.join("\n"),
    didTranslate: true,
  };
}
