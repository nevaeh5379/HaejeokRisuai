import { writable } from "svelte/store";
import type { RemoteStorageProfile } from "./storageProfile";

export type StorageProfileGateState =
  | { status: "idle" }
  | {
      status: "failure";
      profile: RemoteStorageProfile;
      error: string;
    }
  | {
      status: "disconnected";
      profile: RemoteStorageProfile;
      error: string;
      dismissed: boolean;
      showSetup: boolean;
    };

export const storageProfileGate = writable<StorageProfileGateState>({
  status: "idle",
});

/**
 * Formats an unknown startup or connection error into a user-facing string.
 * 알 수 없는 시작 또는 연결 오류를 사용자에게 표시할 문자열로 변환함.
 *
 * @param error - Thrown error value. 발생한 오류 값.
 * @returns Human-readable error text. 사람이 읽을 수 있는 오류 문구.
 */
export function describeStorageStartupError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Opens the blocking startup recovery screen for a failed remote profile.
 * 실패한 원격 프로필에 대해 시작 복구 화면을 염.
 *
 * @param profile - Remote storage profile that failed to connect. 연결에 실패한 원격 저장소 프로필.
 * @param error - Formatted failure description. 포맷된 실패 설명.
 */
export function openStartupStorageFailureGate(
  profile: RemoteStorageProfile,
  error: string,
): void {
  storageProfileGate.set({ status: "failure", profile, error });
}

/**
 * Records that the active remote storage server became unreachable mid-session.
 * Startup failure takes precedence; repeated reports for the same server preserve
 * the user's current `dismissed` and `showSetup` choices.
 * 세션 도중 활성 원격 저장소 서버에 연결할 수 없게 되었음을 기록함. 시작 실패가
 * 우선하며, 같은 서버에 대한 반복 보고는 사용자의 현재 `dismissed`와
 * `showSetup` 선택을 유지함.
 *
 * @param profile - Active remote storage profile. 활성 원격 저장소 프로필.
 * @param error - Formatted disconnect description. 포맷된 연결 끊김 설명.
 */
export function reportRemoteStorageDisconnected(
  profile: RemoteStorageProfile,
  error: string,
): void {
  storageProfileGate.update((current) => {
    if (current.status === "failure") return current;
    if (
      current.status === "disconnected" &&
      current.profile.baseUrl === profile.baseUrl
    ) {
      return { ...current, error };
    }
    return {
      status: "disconnected",
      profile,
      error,
      dismissed: false,
      showSetup: false,
    };
  });
}

/**
 * Minimizes the runtime disconnect modal into a non-blocking banner.
 * 런타임 연결 끊김 모달을 비차단 배너로 최소화함.
 */
export function dismissRemoteStorageDisconnect(): void {
  storageProfileGate.update((current) => {
    if (current.status !== "disconnected") return current;
    return { ...current, dismissed: true, showSetup: false };
  });
}

/**
 * Opens the server-switch form inside the runtime disconnect recovery modal.
 * 런타임 연결 끊김 복구 모달 내부의 서버 전환 폼을 염.
 */
export function openRemoteStorageDisconnectSetup(): void {
  storageProfileGate.update((current) => {
    if (current.status !== "disconnected") return current;
    return { ...current, dismissed: false, showSetup: true };
  });
}

/**
 * Reopens the runtime disconnect recovery modal from its minimized banner.
 * 최소화된 배너에서 런타임 연결 끊김 복구 모달을 다시 염.
 */
export function reopenRemoteStorageDisconnectModal(): void {
  storageProfileGate.update((current) => {
    if (current.status !== "disconnected") return current;
    return { ...current, dismissed: false, showSetup: false };
  });
}

/**
 * Clears the runtime disconnect overlay/banner after connectivity recovers.
 * 연결이 복구되면 런타임 연결 끊김 오버레이/배너를 닫음.
 */
export function clearRemoteStorageDisconnect(): void {
  storageProfileGate.update((current) => {
    if (current.status !== "disconnected") return current;
    return { status: "idle" };
  });
}

/**
 * Resets the storage profile gate to the idle state.
 * 저장소 프로필 게이트를 유휴 상태로 초기화함.
 */
export function resetStorageProfileGate(): void {
  storageProfileGate.set({ status: "idle" });
}
