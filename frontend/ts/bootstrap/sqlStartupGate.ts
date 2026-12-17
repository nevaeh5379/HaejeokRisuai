import { alertError } from "../alert";
import { isCapacitor, isNodeServer, isTauri } from "../platform";
import { LoadingStatusState, sqlConfiguredStore } from "../stores.svelte";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";
import { setSqlRuntime } from "../storage/sql/sqlRuntime";
import {
  isNodeSqlStorageAdmin,
  type INodeSqlStorageAdmin,
  type ISqlStorage,
} from "@risuai/storage-core/sqlStorage";
import type { NodeSqlStorageRuntime } from "@risuai/protocol/storageConfig.ts";

/**
 * Reads the node server's SQL runtime state from `/api/db-config`.
 *
 * The server closes application APIs while SQL is unavailable, and that gate
 * covers the storage RPC endpoint too. `/api/db-config` is the surface kept
 * reachable for exactly this reason, so state is read here before any
 * `ISqlStorage` call.
 *
 * (KO) 노드 서버의 SQL 런타임 상태를 `/api/db-config`로 읽습니다. 서버는 SQL을
 * 사용할 수 없는 동안 애플리케이션 API를 닫고, 그 게이트는 저장소 RPC
 * 엔드포인트까지 포함합니다. `/api/db-config`는 바로 이 목적을 위해 열어둔
 * 표면이므로, `ISqlStorage` 호출 전에 이곳에서 상태를 읽습니다.
 *
 * @param storage - Node storage admin surface. 노드 저장소 관리자 표면입니다.
 * @returns Reported runtime, or `null` when the probe itself failed.
 *   보고된 런타임이며, 프로브 자체가 실패하면 `null`입니다.
 */
async function probeNodeSqlRuntime(
  storage: INodeSqlStorageAdmin,
): Promise<NodeSqlStorageRuntime | null> {
  try {
    const config = await storage.getDatabaseConfig();
    return config.runtime ?? null;
  } catch {
    // A failed probe is not "unconfigured": fall through to the init path,
    // which reports its own failure.
    // 프로브 실패는 "미구성"이 아닙니다. 초기화 경로로 넘겨 자체 오류를
    // 보고하게 합니다.
    return null;
  }
}

/**
 * Stops startup on the SQL setup/recovery gate.
 *
 * `appShellReady` stays false, so the app renders `SqlQuickSetup` (which reads
 * the same `/api/db-config` snapshot) instead of the shell.
 * SQL 설정/복구 게이트에서 시작을 멈춥니다. `appShellReady`가 false로 남으므로,
 * 앱은 셸 대신 `SqlQuickSetup`을 렌더합니다(같은 `/api/db-config` 스냅샷을
 * 읽습니다).
 *
 * @returns Always `null`, for the caller to return. 항상 `null`이며 호출자가
 *   그대로 반환합니다.
 */
function gateSqlSetup(): null {
  sqlConfiguredStore.set(false);
  LoadingStatusState.text = "SQL storage not configured";
  return null;
}

/**
 * Initialises the environment-appropriate SQL storage backend (open DB,
 * apply schema). Returns the initialised storage, or `null` when startup
 * must stop because either the Node SQL configuration UI gate is being
 * shown or the backend failed to initialise (the user has been alerted in
 * both cases).
 */
export async function initSqlStorageOrGate(): Promise<ISqlStorage | null> {
  LoadingStatusState.text = "Initialising Database...";
  const storage = await getSqlStorage();
  setSqlRuntime(storage);

  const nodeAdmin =
    isNodeServer && isNodeSqlStorageAdmin(storage) ? storage : null;
  if (nodeAdmin) {
    // Ask the server for its state first: while SQL is down the `root.init`
    // probe is answered with 503, which would surface as a bare error alert
    // instead of the setup/recovery gate.
    // 먼저 서버에 상태를 묻습니다. SQL이 죽어 있는 동안 `root.init` 프로브는
    // 503으로 응답하므로, 설정/복구 게이트 대신 맨 오류 경고가 뜹니다.
    const runtime = await probeNodeSqlRuntime(nodeAdmin);
    if (runtime?.status === "unconfigured" || runtime?.status === "degraded") {
      return gateSqlSetup();
    }
  }

  let ok = false;
  try {
    ok = await storage.init();
  } catch (error) {
    // The gate can still close between the probe and this call; for the node
    // server that is a state report, not an unexpected failure.
    // 프로브와 이 호출 사이에 게이트가 닫힐 수 있습니다. 노드 서버에서 그것은
    // 예기치 않은 실패가 아니라 상태 보고입니다.
    if (!nodeAdmin) throw error;
  }
  if (ok) return storage;

  // SQL backend could not be initialised.
  if (nodeAdmin) {
    // Node server: show SQL configuration UI.
    // The SQL settings gate UI is shown by the app.
    return gateSqlSetup();
  }
  if (isTauri || isCapacitor) {
    const nativeError =
      typeof (storage as any).getLastInitError === "function"
        ? (storage as any).getLastInitError()
        : null;
    alertError(
      nativeError
        ? `Failed to initialize native SQLite storage: ${nativeError}`
        : "Failed to initialize native SQLite storage. Please check the application logs for details.",
    );
  } else {
    alertError(
      "This browser does not support SQLite WASM (OPFS required). Please use a modern browser.",
    );
  }

  return null;
}

/**
 * Node server: refresh the SQL configuration state after the startup
 * snapshot has been installed.
 */
export function reportNodeSqlConfigured(storage: ISqlStorage): void {
  if (isNodeServer && isNodeSqlStorageAdmin(storage)) {
    sqlConfiguredStore.set(storage.isEnabled());
  }
}
