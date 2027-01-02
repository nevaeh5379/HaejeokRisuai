import { z } from "zod";
import type { BackupVendor } from "../api/db/backup/routes.ts";
import type { GenerationStateInput } from "../http/realtimeEvents.ts";
import type { StorageSyncFinalizeStatus } from "../sync/storageSyncFinalize.ts";

export const generationStateInputSchema = z.strictObject({
  chatId: z.string(),
  lifecycleId: z.string(),
  state: z.enum(["started", "finished", "failed", "aborted"]),
  error: z.string().optional(),
});

/** Validated generation-state payload accepted at the realtime HTTP boundary. 실시간 HTTP 경계에서 허용되는 검증된 생성 상태 페이로드. */
export type GenerationStateInputValue = z.infer<
  typeof generationStateInputSchema
>;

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
  return value;
}

/** Converts a value to string. 값을 문자열로 변환한다. */
export function asText(value: string): string {
  return value;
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

/** Converts a validated generation-state body to the realtime hub input shape. 검증된 생성 상태 본문을 실시간 허브 입력 형태로 변환한다. */
export function generationStateInput(
  value: GenerationStateInputValue | null | undefined,
): GenerationStateInput | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return {
    chatId: value.chatId,
    lifecycleId: value.lifecycleId,
    state: value.state,
    error: value.error,
  };
}