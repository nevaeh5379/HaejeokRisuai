import type {
  BackendApiRouter,
  StorageRpcInvocation,
} from "../../../api/router.ts";
import { createBackendApiRouter } from "../../../api/router.ts";
import type { ISqlStorage } from "../../../../shared/storage/src/sqlStorage.ts";
import { StorageDriverRegistry } from "../../../../shared/storage/src/driverSpi.ts";
import { sendWebResponse, toWebRequest } from "../http/fetchBridge.ts";
import type { IncomingMessage, ServerResponse } from "node:http";

/**
 * Storage surface the node server publishes over `/api/v1`.
 * 노드 서버가 `/api/v1`로 공개하는 저장소 표면입니다.
 */
export interface StorageRouterOptions {
  /** Driver registry exposed through `/api/v1/drivers`. `/api/v1/drivers`로 노출할 드라이버 레지스트리입니다. */
  drivers: StorageDriverRegistry;
  /** Active storage instance, or null while none is configured. 활성 저장소이거나, 구성이 없으면 null입니다. */
  getStorage: () => ISqlStorage | null;
  /** Switches the active storage after a driver activation. 드라이버 활성화 후 활성 저장소를 교체합니다. */
  setStorage: (storage: ISqlStorage) => Promise<void> | void;
  /** Reports completed RPC calls to the runtime's write observer. 완료된 RPC 호출을 런타임의 쓰기 관찰자에게 보고합니다. */
  onStorageRpc?: (invocation: StorageRpcInvocation) => void;
}

/**
 * Creates the storage API router mounted under `/api/v1`.
 *
 * The router is the same one the web worker uses, so a driver is exercised by
 * exactly one code path regardless of platform.
 * `/api/v1` 아래에 마운트할 저장소 API 라우터를 만듭니다. 웹 워커가 사용하는 것과
 * 같은 라우터이므로, 플랫폼과 무관하게 드라이버가 하나의 코드 경로로만 실행됩니다.
 *
 * @param options - Router dependencies. 라우터 의존성입니다.
 * @returns A Web Standard fetch handler. Web 표준 fetch 핸들러입니다.
 */
export function createStorageRouter(
  options: StorageRouterOptions,
): BackendApiRouter {
  return createBackendApiRouter({
    platform: "node",
    drivers: options.drivers,
    getStorage: options.getStorage,
    setStorage: options.setStorage,
    onStorageRpc: options.onStorageRpc,
  });
}

/**
 * Express-compatible handler for {@link createStorageRouter}.
 *
 * Request-scoped values reach the write observer through the router hook, so
 * nothing has to travel in ambient async context.
 * {@link createStorageRouter}용 Express 호환 핸들러입니다. 요청 범위 값은 라우터
 * 훅을 통해 쓰기 관찰자에게 전달되므로, 주변 비동기 컨텍스트로 흘려보낼 필요가
 * 없습니다.
 *
 * @param router - Router created by {@link createStorageRouter}. {@link createStorageRouter}가 만든 라우터입니다.
 * @returns Handler that reads the request, serves it, and writes the response.
 *   요청을 읽고 처리한 뒤 응답을 기록하는 핸들러입니다.
 */
export function createStorageRouteHandler(router: BackendApiRouter) {
  /**
   * @param req - Incoming Node request. 들어오는 Node 요청입니다.
   * @param res - Node response to write to. 기록 대상 Node 응답입니다.
   * @param next - Express error continuation. Express 오류 전달 함수입니다.
   */
  return async (
    req: IncomingMessage,
    res: ServerResponse,
    next: (error?: unknown) => void,
  ): Promise<void> => {
    try {
      const response = await router.fetch(toWebRequest(req));
      await sendWebResponse(res, response);
    } catch (error) {
      next(error);
    }
  };
}
