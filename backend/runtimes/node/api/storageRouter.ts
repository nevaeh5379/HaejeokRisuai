import type {
  BackendApiRouter,
  StorageRpcInvocation,
} from "../../../api/router.ts";
import { createBackendApiRouter } from "../../../api/router.ts";
import type { ISqlStorage } from "../../../../shared/storage/src/sqlStorage.ts";
import { StorageDriverRegistry } from "../../../../shared/storage/src/driverSpi.ts";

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
