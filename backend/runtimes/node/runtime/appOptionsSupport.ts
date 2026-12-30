import { z } from "zod";
import type { BackupVendor } from "../api/db/backup/routes.ts";
import type { GenerationStateInput } from "../http/realtimeEvents.ts";
import type { StorageSyncFinalizeStatus } from "../sync/storageSyncFinalize.ts";

const generationStateInputSchema = z.strictObject({
  chatId: z.string(),
  lifecycleId: z.string(),
  state: z.enum(["started", "finished", "failed", "aborted"]),
  error: z.string().optional(),
});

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
  const parsed = generationStateInputSchema.safeParse(value);
  if (!parsed.success) return null;
  return {
    chatId: parsed.data.chatId,
    lifecycleId: parsed.data.lifecycleId,
    state: parsed.data.state,
    error: parsed.data.error,
  };
}