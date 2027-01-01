import { createStorageRouter } from "./init.ts";
import { recordTrpcRouters } from "./recordRouter.ts";
import { systemTrpcRouters } from "./systemRouter.ts";

/**
 * Root tRPC router exposing the complete `ISqlStorage` contract over HTTP and WebSocket.
 * HTTP 및 WebSocket을 통해 전체 `ISqlStorage` 계약을 노출하는 루트 tRPC 라우터.
 */
export const storageTrpcRouter = createStorageRouter({
  ...recordTrpcRouters,
  ...systemTrpcRouters,
});

/**
 * Inferred type of {@link storageTrpcRouter} consumed by `@trpc/client`.
 * `@trpc/client`가 소비하는 {@link storageTrpcRouter}의 추론 타입.
 */
export type StorageTrpcRouter = typeof storageTrpcRouter;
