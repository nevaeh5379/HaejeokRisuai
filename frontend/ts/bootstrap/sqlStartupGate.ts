import { z } from "zod";
import { alertError } from "../gui/alert";
import { isCapacitor, isNodeServer, isTauri } from "../core/platform";
import { LoadingStatusState, sqlConfiguredStore } from "../core/stores.svelte";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";
import { setSqlRuntime } from "../storage/sql/sqlRuntime";
import type { NodeSqlStorage } from "../storage/sql/nodeSqlAdmin";
import {
  isNodeSqlStorageAdmin,
  type ISqlStorage,
} from "@risuai/storage-core/sqlStorage";
import type { NodeSqlStorageRuntime } from "@risuai/protocol/storageConfig.ts";

/** Runtime check for a storage backend exposing `getLastInitError`. */
const errorReaderHostSchema = z.strictObject({
  getLastInitError: z.function(),
});

/**
 * Reads the last native SQLite initialization error when the storage
 * backend exposes a `getLastInitError` method.
 * 저장소 백엔드가 `getLastInitError` 메서드를 노출하는 경우 마지막 네이티브
 * SQLite 초기화 오류를 읽음.
 *
 * @param storage - Active SQL storage instance. 활성 SQL 저장소 인스턴스.
 * @returns The native error text, or `null` when unavailable. 네이티브 오류
 *   텍스트, 사용할 수 없으면 `null`.
 */
function readNativeSqlInitError(storage: ISqlStorage): string | null {
  const parsed = errorReaderHostSchema.safeParse(storage);
  if (!parsed.success) return null;
  const error: unknown = Reflect.apply(
    parsed.data.getLastInitError,
    storage,
    [],
  );
  if (!error) return null;
  return String(error);
}

/**
 * Resolves the concrete Node SQL storage admin handle from the active asset
 * storage runtime.
 * 활성 에셋 저장소 런타임에서 구체적인 Node SQL 저장소 관리자 핸들을 가져옵니다.
 *
 * @returns Concrete NodeSqlStorage, or `null` when not running on NodeStorage.
 *   구체적인 NodeSqlStorage, NodeStorage 환경이 아니면 `null`.
 */
async function resolveNodeSqlAdmin(): Promise<NodeSqlStorage | null> {
  const [{ forageStorage }, { NodeStorage }] = await Promise.all([
    import("../core/globalApi.svelte"),
    import("../storage/files/nodeStorage"),
  ]);
  return forageStorage.realStorage instanceof NodeStorage
    ? forageStorage.realStorage.sql
    : null;
}

/**
 * Reads the node server's SQL runtime state from `/api/db-config`.
 *
 * The server closes application APIs while SQL is unavailable, and that gate
 * covers the storage RPC endpoint too. `/api/db-config` is the surface kept
 * reachable for exactly this reason, so state is read here before any
 * `ISqlStorage` call.
 *
 * 노드 서버의 SQL 런타임 상태를 `/api/db-config`로 읽음. 서버는 SQL을
 * 사용할 수 없는 동안 애플리케이션 API를 닫고, 그 게이트는 저장소 RPC
 * 엔드포인트까지 포함함. `/api/db-config`는 이 목적을 위해 열어둔
 * 표면이므로, `ISqlStorage` 호출 전에 이곳에서 상태를 읽음.
 *
 * @param storage - Node storage admin surface. 노드 저장소 관리자 표면.
 * @returns Reported runtime, or `null` when the probe itself failed.
 *   보고된 런타임, 프로브 자체가 실패하면 `null`.
 */
async function probeNodeSqlRuntime(
  storage: NodeSqlStorage,
): Promise<NodeSqlStorageRuntime | null> {
  try {
    const config = await storage.getDatabaseConfig();
    return config.runtime ?? null;
  } catch {
    // A failed probe is not "unconfigured": fall through to the init path,
    // which reports its own failure.
    // 프로브 실패는 "미구성"이 아닙니다. 초기화 경로로 넘겨 자체 오류를
    // 보고하게 함.
    return null;
  }
}

/**
 * Stops startup on the SQL setup/recovery gate.
 *
 * `appShellReady` stays false, so the app renders `SqlQuickSetup` (which reads
 * the same `/api/db-config` snapshot) instead of the shell.
 * SQL 설정/복구 게이트에서 시작을 멈춥니다. `appShellReady`가 false로 남으므로,
 * 앱은 셸 대신 `SqlQuickSetup`을 렌더함(같은 `/api/db-config` 스냅샷을
 * 읽음).
 *
 * @returns Always `null`, for the caller to return. 항상 `null`이며 호출자가
 *   그대로 반환함.
 */
function gateSqlSetup(): null {
  sqlConfiguredStore.set(false);
  LoadingStatusState.text = "SQL storage not configured";
  return null;
}

/**
 * Checks whether the node server reports an unconfigured or degraded SQL
 * runtime that must stop startup.
 * 노드 서버가 시작을 멈춰야 하는 미구성 또는 열화된 SQL 런타임을 보고하는지
 * 확인함.
 */
async function shouldGateNodeSql(
  nodeAdmin: NodeSqlStorage,
): Promise<boolean> {
  const runtime = await probeNodeSqlRuntime(nodeAdmin);
  return runtime?.status === "unconfigured" || runtime?.status === "degraded";
}

/**
 * Alerts the user about a failed SQL initialization, tailored to native
 * versus browser runtimes.
 * 실패한 SQL 초기화에 대해 네이티브와 브라우저 런타임에 맞게 사용자에게
 * 경고함.
 */
function alertSqlInitFailure(storage: ISqlStorage): void {
  if (isTauri || isCapacitor) {
    const nativeError = readNativeSqlInitError(storage);
    void alertError(
      nativeError
        ? `Failed to initialize native SQLite storage: ${nativeError}`
        : "Failed to initialize native SQLite storage. Please check the application logs for details.",
    );
  } else {
    void alertError(
      "This browser does not support SQLite WASM (OPFS required). Please use a modern browser.",
    );
  }
}

/**
 * Handles an exception thrown by `storage.init()` for a Node SQL backend.
 * Remote clients rethrow unreachable/auth failures unless the server reports
 * an unconfigured or degraded SQL runtime.
 * 노드 SQL 백엔드에서 `storage.init()`이 던진 예외를 처리함. 원격 클라이언트는
 * 서버가 미구성 또는 열화 상태를 보고한 경우가 아니면 연결 불가/인증 실패를
 * 다시 던짐.
 *
 * @param nodeAdmin - Optional Node SQL admin handle. 선택적 노드 SQL 관리자 핸들.
 * @param error - Thrown initialization error. 발생한 초기화 오류.
 */
async function handleNodeSqlInitError(
  nodeAdmin: NodeSqlStorage | null,
  error: unknown,
): Promise<void> {
  if (isNodeServer) return;
  if (nodeAdmin && (await shouldGateNodeSql(nodeAdmin))) return;
  throw error;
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

  const isNodeBackend = isNodeSqlStorageAdmin(storage) !== null;
  const nodeAdmin = isNodeBackend ? await resolveNodeSqlAdmin() : null;
  if (nodeAdmin && (await shouldGateNodeSql(nodeAdmin))) {
    // Ask the server for its state first: while SQL is down the `root.init`
    // probe is answered with 503, which would surface as a bare error alert
    // instead of the setup/recovery gate.
    // 먼저 서버에 상태를 물음. SQL이 죽어 있는 동안 `root.init` 프로브는
    // 503으로 응답하므로, 설정/복구 게이트 대신 맨 오류 경고가 뜹니다.
    return gateSqlSetup();
  }

  let ok = false;
  try {
    ok = await storage.init();
  } catch (error) {
    // The gate can still close between the probe and this call; for the node
    // server that is a state report, not an unexpected failure. Remote clients
    // must rethrow unreachable/auth failures so the storage recovery UI opens.
    // 프로브와 이 호출 사이에 게이트가 닫힐 수 있음. 노드 서버에서 이는
    // 예기치 않은 실패가 아니라 상태 보고임. 원격 클라이언트는 연결 불가/인증
    // 실패를 다시 던져 저장소 복구 UI가 열리도록 함.
    if (!isNodeBackend) throw error;
    await handleNodeSqlInitError(nodeAdmin, error);
  }
  if (ok) return storage;

  // SQL backend could not be initialised.
  if (isNodeBackend) {
    // Node server: show SQL configuration UI.
    // The SQL settings gate UI is shown by the app.
    return gateSqlSetup();
  }
  alertSqlInitFailure(storage);

  return null;
}

/**
 * Node server: refresh the SQL configuration state after the startup
 * snapshot has been installed.
 */
export function reportNodeSqlConfigured(storage: ISqlStorage): void {
  if (isNodeSqlStorageAdmin(storage)) {
    sqlConfiguredStore.set(storage.isEnabled());
  }
}
