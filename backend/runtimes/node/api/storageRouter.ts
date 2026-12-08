import type { BackendApiRouter } from "../../../api/router.ts";
import { createBackendApiRouter } from "../../../api/router.ts";
import type { ISqlStorage } from "../../../../shared/storage/src/sqlStorage.ts";
import { StorageDriverRegistry } from "../../../../shared/storage/src/driverSpi.ts";
import {
  readSourceClientId,
  runWithRequestContext,
} from "../http/requestContext.ts";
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
  });
}

/**
 * Express-compatible handler for {@link createStorageRouter}.
 *
 * The client identifier travels in AsyncLocalStorage so the observed storage
 * facade can stamp realtime events without changing the storage contract.
 * {@link createStorageRouter}용 Express 호환 핸들러입니다. 클라이언트 식별자는
 * AsyncLocalStorage로 전달되므로, 관찰 파사드가 저장소 계약을 바꾸지 않고도 실시간
 * 이벤트에 이 값을 붙일 수 있습니다.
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
      const context = { sourceClientId: readSourceClientId(req.headers) };
      const response = await runWithRequestContext(context, () =>
        router.fetch(toWebRequest(req)),
      );
      await sendWebResponse(res, response);
    } catch (error) {
      next(error);
    }
  };
}
