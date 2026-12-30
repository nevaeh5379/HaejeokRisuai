
import type { StorageRpcDomain } from "../../../shared/protocol/src/storageRpc.ts";

/**
 * Aggregated call statistics for a single WebSocket RPC key.
 * 단일 WebSocket RPC 키에 대한 누적 호출 통계.
 */
interface RpcCallStats {
  total: number;
  burstDup: number;
  lastAt: number;
  lastDeltaMs: number | null;
  lastInvalidation: string | null;
}

/**
 * Snapshot of the most recent read-cache invalidation event.
 * 가장 최근에 발생한 읽기 캐시 무효화 이벤트 스냅샷.
 */
interface InvalidationSnapshot {
  scope: string;
  detail: string;
  at: number;
}

/**
 * Row shape printed by `console.table` in the debug report.
 * 디버그 리포트의 `console.table` 출력에 사용하는 행 형식.
 */
interface WsRpcReportRow {
  key: string;
  total: number;
  burstDup: number;
  lastDeltaMs: number | null;
  lastInvalidation: string;
}

/**
 * Interactive debug controller exposed on `window.__wsRpcDebug` in DEV builds.
 * DEV 빌드에서 `window.__wsRpcDebug`로 노출되는 대화형 디버그 컨트롤러.
 */
export interface WsRpcDebugHandle {
  /** Prints duplicate (called at least twice) WebSocket RPC calls sorted by frequency. 2회 이상 호출된 중복 WebSocket RPC를 빈도순으로 출력함. */
  report(): WsRpcReportRow[];
  /** Prints all tracked WebSocket RPC calls sorted by frequency. 추적된 모든 WebSocket RPC를 빈도순으로 출력함. */
  all(): WsRpcReportRow[];
  /** Clears all collected statistics and invalidation history. 수집된 통계와 무효화 이력을 모두 초기화함. */
  reset(): void;
  /** Enables or disables real-time console logging. 실시간 콘솔 로깅을 켜거나 끔. */
  setEnabled(enabled: boolean): void;
  /** Toggles logging for every send and cache invalidation (not just duplicates). 중복뿐 아니라 모든 전송과 캐시 무효화 로깅을 토글함. */
  setVerbose(verbose: boolean): void;
  /** Updates the burst-duplicate detection window in milliseconds. 단기 중복 판정 시간 창(밀리초)을 변경함. */
  setWindowMs(windowMs: number): void;
}

declare global {
  interface Window {
    __wsRpcDebug?: WsRpcDebugHandle;
  }
}

const MAX_TRACKED_KEYS = 512;
const MAX_SERIALIZED_ARGS_LENGTH = 240;
const INVALIDATION_CORRELATION_MS = 1_000;
const DEFAULT_BURST_WINDOW_MS = 1_000;
const INTERNAL_STACK_MARKERS = [
  "wsRpcDebugTracer",
  "storageRpcWebSocket",
  "rpcExecutor",
];

const statsByKey = new Map<string, RpcCallStats>();
let lastInvalidation: InvalidationSnapshot | null = null;
let loggingEnabled = true;
let verboseLogging = false;
let burstWindowMs = DEFAULT_BURST_WINDOW_MS;
let handleRegistered = false;

/**
 * Returns whether the tracer should run in the current runtime environment.
 * 현재 실행 환경에서 트레이서가 동작해야 하는지 반환함.
 */
function isTracerActive(): boolean {
  return (
    import.meta.env.DEV &&
    import.meta.env.MODE !== "test" &&
    typeof window !== "undefined"
  );
}

/**
 * Truncates pre-serialized RPC arguments into a bounded string for grouping keys.
 * 사전 직렬화된 RPC 인자를 그룹화 키용 길이 제한 문자열로 자름.
 *
 * @param serializedArgs - Pre-serialized JSON argument array string. 사전 직렬화된 JSON 인자 배열 문자열.
 * @returns Truncated JSON representation. 길이가 제한된 JSON 문자열.
 */
function truncateSerializedArgs(serializedArgs: string): string {
  if (serializedArgs.length <= MAX_SERIALIZED_ARGS_LENGTH) {
    return serializedArgs;
  }
  return `${serializedArgs.slice(0, MAX_SERIALIZED_ARGS_LENGTH)}…(${serializedArgs.length})`;
}

/**
 * Captures a compact caller stack trace excluding internal RPC transport frames.
 * 내부 RPC 전송 프레임을 제외한 간결한 호출자 스택 트레이스를 수집함.
 *
 * @returns Multi-line caller stack snippet. 여러 줄의 호출자 스택 요약.
 */
function captureCallerStack(): string {
  const stack = new Error().stack;
  if (!stack) return "";
  const lines = stack
    .split("\n")
    .slice(1)
    .filter(
      (line) => !INTERNAL_STACK_MARKERS.some((marker) => line.includes(marker)),
    )
    .slice(0, 6);
  return lines.join("\n");
}

/**
 * Describes a recent cache invalidation if it occurred shortly before `now`.
 * `now` 직전에 발생한 캐시 무효화가 있으면 그 설명 문자열을 반환함.
 *
 * @param now - Current high-resolution timestamp. 현재 고해상도 타임스탬프.
 * @returns Correlation note or null. 연관 무효화 설명 또는 null.
 */
function describeRecentInvalidation(now: number): string | null {
  if (!lastInvalidation) return null;
  const elapsed = Math.round(now - lastInvalidation.at);
  if (elapsed > INVALIDATION_CORRELATION_MS) return null;
  return `${lastInvalidation.scope} via ${lastInvalidation.detail} (${elapsed}ms ago)`;
}

/**
 * Evicts the oldest tracked key when the bounded stats map reaches capacity.
 * 상한이 있는 통계 맵이 가득 차면 가장 오래된 추적 키를 제거함.
 */
function enforceKeyLimit(): void {
  if (statsByKey.size < MAX_TRACKED_KEYS) return;
  const oldestKey = statsByKey.keys().next().value;
  if (oldestKey !== undefined) {
    statsByKey.delete(oldestKey);
  }
}

/**
 * Builds sorted report rows from the tracked statistics map.
 * 추적된 통계 맵에서 정렬된 리포트 행 목록을 생성함.
 *
 * @param duplicatesOnly - When true, includes only keys called more than once. true이면 2회 이상 호출된 키만 포함함.
 * @returns Sorted report rows. 정렬된 리포트 행 배열.
 */
function buildReportRows(duplicatesOnly: boolean): WsRpcReportRow[] {
  const rows: WsRpcReportRow[] = [];
  for (const [key, entry] of statsByKey) {
    if (duplicatesOnly && entry.total <= 1) continue;
    rows.push({
      key,
      total: entry.total,
      burstDup: entry.burstDup,
      lastDeltaMs: entry.lastDeltaMs,
      lastInvalidation: entry.lastInvalidation ?? "-",
    });
  }
  rows.sort((a, b) => b.burstDup - a.burstDup || b.total - a.total);
  return rows;
}

/**
 * Registers the interactive `window.__wsRpcDebug` helper once in DEV mode.
 * DEV 모드에서 대화형 `window.__wsRpcDebug` 헬퍼를 한 번만 등록함.
 */
function ensureDebugHandle(): void {
  if (handleRegistered || typeof window === "undefined") return;
  handleRegistered = true;
  window.__wsRpcDebug = {
    report(): WsRpcReportRow[] {
      const rows = buildReportRows(true);
      console.table(rows);
      return rows;
    },
    all(): WsRpcReportRow[] {
      const rows = buildReportRows(false);
      console.table(rows);
      return rows;
    },
    reset(): void {
      statsByKey.clear();
      lastInvalidation = null;
      console.info("[WS-RPC] stats cleared");
    },
    setEnabled(enabled: boolean): void {
      loggingEnabled = enabled;
      console.info(`[WS-RPC] logging ${enabled ? "enabled" : "disabled"}`);
    },
    setVerbose(verbose: boolean): void {
      verboseLogging = verbose;
      console.info(`[WS-RPC] verbose ${verbose ? "enabled" : "disabled"}`);
    },
    setWindowMs(windowMs: number): void {
      burstWindowMs = Math.max(0, windowMs);
      console.info(`[WS-RPC] duplicate window set to ${burstWindowMs}ms`);
    },
  };
}

/**
 * Updates bounded per-key statistics for one outbound WebSocket RPC call.
 * 단일 송신 WebSocket RPC 호출에 대해 상한이 있는 키별 통계를 갱신함.
 *
 * @param key - Grouped RPC key. 그룹화된 RPC 키.
 * @param now - Current high-resolution timestamp. 현재 고해상도 타임스탬프.
 * @param recentInvalidation - Correlated recent invalidation description. 연관된 최근 무효화 설명.
 * @returns Updated stats entry and elapsed time since previous call. 갱신된 통계 항목과 직전 호출과의 경과 시간.
 */
function updateCallStats(
  key: string,
  now: number,
  recentInvalidation: string | null,
): { entry: RpcCallStats; deltaMs: number | null } {
  const existing = statsByKey.get(key);
  const deltaMs = existing ? Math.round(now - existing.lastAt) : null;
  if (!existing) {
    enforceKeyLimit();
  }
  const entry: RpcCallStats = existing ?? {
    total: 0,
    burstDup: 0,
    lastAt: now,
    lastDeltaMs: null,
    lastInvalidation: null,
  };
  entry.total += 1;
  entry.lastAt = now;
  entry.lastDeltaMs = deltaMs;
  if (recentInvalidation) {
    entry.lastInvalidation = recentInvalidation;
  }
  statsByKey.set(key, entry);
  return { entry, deltaMs };
}

/**
 * Emits a duplicate warning or verbose send log for one recorded RPC call.
 * 기록된 단일 RPC 호출에 대해 중복 경고 또는 상세 전송 로그를 출력함.
 *
 * @param key - Grouped RPC key. 그룹화된 RPC 키.
 * @param entry - Updated stats entry. 갱신된 통계 항목.
 * @param deltaMs - Elapsed milliseconds since the previous identical call. 직전 동일 호출 이후 경과 밀리초.
 * @param recentInvalidation - Correlated recent invalidation description. 연관된 최근 무효화 설명.
 */
function logWsRpcSend(
  key: string,
  entry: RpcCallStats,
  deltaMs: number | null,
  recentInvalidation: string | null,
): void {
  if (deltaMs !== null && deltaMs <= burstWindowMs) {
    entry.burstDup += 1;
    const invNote = recentInvalidation
      ? `\n  after invalidation: ${recentInvalidation}`
      : "";
    console.warn(
      `[WS-RPC DUP +${deltaMs}ms] #${entry.total} (burst #${entry.burstDup}) ${key}${invNote}\n${captureCallerStack()}`,
    );
    return;
  }
  if (verboseLogging) {
    console.debug(`[WS-RPC SEND] #${entry.total} ${key}`);
  }
}

/**
 * Records an outbound WebSocket storage RPC frame and warns when the same
 * `domain.method(args)` repeats within the configured burst window.
 * 송신되는 WebSocket 저장소 RPC 프레임을 기록하며, 동일한
 * `domain.method(args)`가 설정된 시간 창 내에 반복되면 경고를 출력함.
 *
 * @param domain - Target storage domain. 대상 저장소 도메인.
 * @param method - Target method name. 대상 메서드 이름.
 * @param serializedArgs - Pre-serialized JSON argument array string. 사전 직렬화된 JSON 인자 배열 문자열.
 */
export function recordWsRpcSend(
  domain: StorageRpcDomain,
  method: string,
  serializedArgs: string,
): void {
  if (!isTracerActive()) return;
  ensureDebugHandle();

  const key = `${domain}.${method}(${truncateSerializedArgs(serializedArgs)})`;
  const now = performance.now();
  const recentInvalidation = describeRecentInvalidation(now);
  const { entry, deltaMs } = updateCallStats(key, now, recentInvalidation);

  if (loggingEnabled) {
    logWsRpcSend(key, entry, deltaMs, recentInvalidation);
  }
}

/**
 * Records a read-cache invalidation triggered by a mutation so subsequent
 * duplicate WebSocket reads can be correlated with their invalidation cause.
 * 변이로 인한 읽기 캐시 무효화를 기록하여, 직후 발생하는 중복 WebSocket
 * 읽기를 무효화 원인과 연결해 파악할 수 있게 함.
 *
 * @param scope - Invalidation scope label (e.g. `all`, `domain:chat`). 무효화 범위 라벨(예: `all`, `domain:chat`).
 * @param detail - Triggering mutation signature. 무효화를 유발한 변이 시그니처.
 */
export function recordRpcInvalidation(scope: string, detail: string): void {
  if (!isTracerActive()) return;
  ensureDebugHandle();

  lastInvalidation = {
    scope,
    detail,
    at: performance.now(),
  };

  if (loggingEnabled && verboseLogging) {
    console.debug(`[WS-RPC INVALIDATE] ${scope} <- ${detail}`);
  }
}
