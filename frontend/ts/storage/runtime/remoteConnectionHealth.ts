import type { RemoteStorageProfile } from "./storageProfile";
import { describeStorageStartupError } from "./storageProfileGate";

type StorageFailureValue = Error | string | null;

export interface RemoteConnectionHealthMonitorOptions {
  readonly getRemoteProfile: () => RemoteStorageProfile | null;
  readonly probeServer: () => Promise<void>;
  readonly onDisconnected: (
    profile: RemoteStorageProfile,
    error: string,
  ) => void;
  readonly onRecovered: () => void;
  readonly failureThreshold?: number;
  readonly baseReconnectDelayMs?: number;
  readonly maxReconnectDelayMs?: number;
}

export interface RemoteConnectionHealthMonitor {
  markConnected(): void;
  recordAttemptFailure(error: StorageFailureValue): Promise<void>;
  getReconnectDelayMs(): number;
  resetFailures(): void;
}

const DEFAULT_FAILURE_THRESHOLD = 2;
const DEFAULT_BASE_RECONNECT_DELAY_MS = 1_000;
const DEFAULT_MAX_RECONNECT_DELAY_MS = 15_000;
const MAX_BACKOFF_EXPONENT = 4;

/**
 * Creates a lightweight health monitor for remote self-hosted connections.
 * Consecutive realtime disconnects trigger a single deduplicated HTTP probe
 * before surfacing the recovery UI so WebSocket-blocking proxies do not cause
 * false-positive disconnect prompts.
 * 원격 셀프 호스팅 연결용 경량 상태 모니터를 생성함. 연속 실시간 연결 실패 시
 * 중복 제거된 HTTP 프로브를 한 번 실행한 뒤에만 복구 UI를 표시해, WebSocket을
 * 차단하는 프록시 환경에서 오탐이 발생하지 않도록 함.
 *
 * @param options - Probe, callback, and backoff configuration. 프로브, 콜백, 백오프 설정.
 * @returns Monitor instance managing failure counting and backoff. 실패 횟수와 백오프를 관리하는 모니터 인스턴스.
 */
export function createRemoteConnectionHealthMonitor(
  options: RemoteConnectionHealthMonitorOptions,
): RemoteConnectionHealthMonitor {
  const failureThreshold =
    options.failureThreshold ?? DEFAULT_FAILURE_THRESHOLD;
  const baseDelayMs =
    options.baseReconnectDelayMs ?? DEFAULT_BASE_RECONNECT_DELAY_MS;
  const maxDelayMs =
    options.maxReconnectDelayMs ?? DEFAULT_MAX_RECONNECT_DELAY_MS;

  let consecutiveFailures = 0;
  let activeProbe: Promise<void> | null = null;

  /**
   * Probes the server once when not already in flight and reports failure.
   * 진행 중인 프로브가 없을 때 서버를 한 번 확인하고 실패를 보고함.
   *
   * @param profile - Active remote storage profile. 활성 원격 저장소 프로필.
   * @param fallbackError - Original realtime error if the probe throws nothing useful. 프로브가 명확한 오류를 주지 않을 때 사용할 원본 실시간 오류.
   */
  async function runProbe(
    profile: RemoteStorageProfile,
    fallbackError: StorageFailureValue,
  ): Promise<void> {
    if (activeProbe) return await activeProbe;
    const task = (async () => {
      try {
        await options.probeServer();
      } catch (probeError) {
        const chosen = probeError ?? fallbackError;
        options.onDisconnected(profile, describeStorageStartupError(chosen));
      }
    })();
    activeProbe = task;
    try {
      await task;
    } finally {
      activeProbe = null;
    }
  }

  return {
    markConnected(): void {
      consecutiveFailures = 0;
      options.onRecovered();
    },

    async recordAttemptFailure(error: StorageFailureValue): Promise<void> {
      consecutiveFailures += 1;
      if (consecutiveFailures < failureThreshold) return;
      const profile = options.getRemoteProfile();
      if (!profile) return;
      await runProbe(profile, error);
    },

    getReconnectDelayMs(): number {
      const exponent = Math.min(consecutiveFailures, MAX_BACKOFF_EXPONENT);
      return Math.min(baseDelayMs * 2 ** exponent, maxDelayMs);
    },

    resetFailures(): void {
      consecutiveFailures = 0;
    },
  };
}
