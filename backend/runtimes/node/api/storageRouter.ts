import type { RealtimeDatabaseChangeEvent } from "../../../../shared/protocol/src/realtimeEvents.ts";
import type { SqlCommit } from "../../../../shared/protocol/src/sqlCommit.ts";
import type { BackendApiRouter } from "../../../api/router.ts";
import { createBackendApiRouter } from "../../../api/router.ts";
import type { ISqlStorage } from "../../../../shared/storage/src/sqlStorage.ts";
import { StorageDriverRegistry } from "../../../../shared/storage/src/driverSpi.ts";

/**
 * Storage surface exposed by the node server under `/api/v1`.
 * 노드 서버가 `/api/v1`로 공개하는 저장소 표면.
 */
export interface StorageRouterOptions {
  /** Driver registry exposed through `/api/v1/drivers`. `/api/v1/drivers`로 노출할 드라이버 레지스트리. */
  drivers: StorageDriverRegistry;
  /** Active storage instance, or null when unconfigured. 활성 저장소 (미구성 시 null). */
  getStorage: () => ISqlStorage | null;
  /** Switches the active storage after driver activation. 드라이버 활성화 후 활성 저장소를 교체한다. */
  setStorage: (storage: ISqlStorage) => Promise<void> | void;
  /** Reports typed mutation events to the runtime write observer. 타입 지정 변경 이벤트를 런타임 쓰기 관찰자에게 보고한다. */
  onMutation?: (
    event: RealtimeDatabaseChangeEvent,
    revision: number | null,
    sourceClientId: string | null,
  ) => void;
  /** Reports completed commits to the runtime write observer. 완료된 커밋을 런타임 쓰기 관찰자에게 보고한다. */
  onCommit?: (
    commit: SqlCommit,
    revision: number,
    sourceClientId: string | null,
  ) => void;
}

/**
 * Creates the storage API router mounted under `/api/v1`.
 * Reuses the web worker router so drivers run through one shared code path.
 * `/api/v1` 아래에 마운트할 저장소 API 라우터를 생성한다.
 * 웹 워커와 동일한 라우터를 사용해 드라이버가 단일 코드 경로로 실행된다.
 *
 * @param options - Router dependencies. 라우터 의존성.
 * @returns Web Standard fetch handler. Web 표준 fetch 핸들러.
 */
export function createStorageRouter(
  options: StorageRouterOptions,
): BackendApiRouter {
  return createBackendApiRouter({
    platform: "node",
    drivers: options.drivers,
    getStorage: options.getStorage,
    setStorage: options.setStorage,
    onMutation: options.onMutation,
    onCommit: options.onCommit,
  });
}
