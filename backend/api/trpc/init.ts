import { initTRPC, TRPCError } from "@trpc/server";
import type { RealtimeDatabaseChangeEvent } from "../../../shared/protocol/src/realtimeEvents.ts";
import type { SqlCommit } from "../../../shared/protocol/src/sqlCommit.ts";
import type { ISqlStorage } from "../../../shared/storage/src/sqlStorageContracts.ts";

/**
 * Execution context passed to every storage tRPC procedure.
 * 모든 저장소 tRPC 프로시저에 전달되는 실행 컨텍스트.
 */
export interface StorageTrpcContext {
  /** Returns the active SQL storage backend, or `null` if unconfigured. 활성 SQL 저장소 백엔드를 반환하며 미구성 시 `null`. */
  getStorage: () => ISqlStorage | null;
  /** Originating client identifier forwarded from HTTP headers or WS connection params. HTTP 헤더 또는 WS 연결 매개변수에서 전달된 클라이언트 식별자. */
  sourceClientId: string | null;
  /** Optional typed write observer receiving realtime change events. 실시간 변경 이벤트를 수신하는 선택적 타입 쓰기 관찰자. */
  onMutation?: (
    event: RealtimeDatabaseChangeEvent,
    revision: number | null,
    sourceClientId: string | null,
  ) => void;
  /** Optional typed commit observer for realtime broadcast and backup mirroring. 실시간 전파 및 백업 미러링용 선택적 타입 커밋 관찰자. */
  onCommit?: (
    commit: SqlCommit,
    revision: number,
    sourceClientId: string | null,
  ) => void;
}

const t = initTRPC.context<StorageTrpcContext>().create();

/**
 * Reads the current storage revision without throwing if the backend is uninitialized.
 * 백엔드가 미초기화 상태여도 예외를 던지지 않고 현재 저장소 리비전을 읽음.
 *
 * @param storage - Active SQL storage instance. 활성 SQL 저장소 인스턴스.
 * @returns Current revision number or `null`. 현재 리비전 번호 또는 `null`.
 */
function readRevisionSafe(storage: ISqlStorage): number | null {
  try {
    return storage.getRevision();
  } catch {
    return null;
  }
}

/**
 * Maps driver-level conflict and payload errors into standard tRPC error codes.
 * 드라이버 수준의 충돌·페이로드 오류를 표준 tRPC 오류 코드로 매핑함.
 *
 * @param error - Thrown error instance. 발생한 오류 객체.
 * @returns Equivalent `TRPCError`. 대응되는 `TRPCError`.
 */
function toTrpcError(error: Error): TRPCError {
  if (error instanceof TRPCError) return error;
  if (
    error.name === "PostgresRevisionConflictError" ||
    error.name === "StorageRevisionConflictError"
  ) {
    return new TRPCError({
      code: "CONFLICT",
      message: error.message,
      cause: error,
    });
  }
  if (
    error.name === "PostgresPayloadError" ||
    error.name === "StoragePayloadError" ||
    error.name === "ZodError" ||
    error.name === "TypeError" ||
    error.name === "RangeError"
  ) {
    return new TRPCError({
      code: "BAD_REQUEST",
      message: error.message,
      cause: error,
    });
  }
  return new TRPCError({
    code: "INTERNAL_SERVER_ERROR",
    message: error.message,
    cause: error,
  });
}

/**
 * Router factory for storage tRPC sub-routers.
 * 저장소 tRPC 하위 라우터 생성기.
 */
export const createStorageRouter = t.router;

/**
 * Base storage procedure ensuring an active `ISqlStorage` exists, mapping
 * domain errors to tRPC error codes, and supplying typed mutation helpers.
 * 활성 `ISqlStorage` 존재를 보장하고 도메인 오류를 tRPC 오류 코드로 매핑하며
 * 타입 지정 변경 알림 도우미를 제공하는 기본 저장소 프로시저.
 */
export const storageProcedure = t.procedure.use(async ({ ctx, next }) => {
  const storage = ctx.getStorage();
  if (!storage) {
    throw new TRPCError({
      code: "SERVICE_UNAVAILABLE",
      message: "No active storage driver configured",
    });
  }

  const emitMutation = (event: RealtimeDatabaseChangeEvent): void => {
    if (!ctx.onMutation) return;
    try {
      ctx.onMutation(event, readRevisionSafe(storage), ctx.sourceClientId);
    } catch (error) {
      console.warn("[storage-trpc] mutation observer failed:", error);
    }
  };

  const emitCommit = (commit: SqlCommit, revision: number): void => {
    if (!ctx.onCommit) return;
    try {
      ctx.onCommit(commit, revision, ctx.sourceClientId);
    } catch (error) {
      console.warn("[storage-trpc] commit observer failed:", error);
    }
  };

  const result = await next({
    ctx: {
      ...ctx,
      storage,
      emitMutation,
      emitCommit,
    },
  });

  if (!result.ok) {
    throw toTrpcError(result.error);
  }
  return result;
});
