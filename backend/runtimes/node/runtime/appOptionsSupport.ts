import type { BackupVendor } from "../api/db/backup/routes.ts";
import { objectProperty } from "../../../../shared/protocol/objectProperty.ts";
import type { GenerationStateInput } from "../http/realtimeEvents.ts";
import type { StorageSyncFinalizeStatus } from "../sync/storageSyncFinalize.ts";

/** View of the storage-sync finalize gate. 저장소 동기화 finalize 게이트 뷰. */
export interface FinalizeGateView {
  enterRequest(): (() => void) | null;
  status(): StorageSyncFinalizeStatus;
}

/** Returns the finalize gate view. finalize 게이트 뷰를 반환한다. */
export function viewFinalizeGate(gate: FinalizeGateView): FinalizeGateView {
  return gate;
}

/** Converts a value to boolean. 값을 불리언으로 변환한다. */
export function asBooleanFlag(value: boolean): boolean {
  return Boolean(value);
}

/** Converts a value to string. 값을 문자열로 변환한다. */
export function asText(value: string): string {
  return String(value);
}

/** Clones the vendor list. 벤더 목록을 복사한다. */
export function asVendorList(
  value: readonly BackupVendor[],
): readonly BackupVendor[] {
  return [...value];
}

/** Clones the connection-test result. 연결 테스트 결과를 복사한다. */
export function asTestResult(value: {
  success: boolean;
  error?: string;
}): { success: boolean; error?: string } {
  return { ...value };
}

/** Parses a generation-state body. 생성 상태 본문을 파싱한다. */
export function generationStateInput(
  value: unknown,
): GenerationStateInput | null | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return {
    chatId: objectProperty(value, "chatId"),
    lifecycleId: objectProperty(value, "lifecycleId"),
    state: objectProperty(value, "state"),
    error: objectProperty(value, "error"),
  };
}