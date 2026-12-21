import { z } from "zod";
import { alertError } from "../gui/alert";
import { isCapacitor, isTauri } from "../core/platform";
import { LoadingStatusState, sqlConfiguredStore } from "../core/stores.svelte";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";
import { setSqlRuntime } from "../storage/sql/sqlRuntime";
import {
  isNodeSqlStorageAdmin,
  type ISqlStorage,
} from "@risuai/storage-core/sqlStorage";
import { objectProperty } from "@risuai/protocol/objectProperty.ts";
import {
  SQL_DATABASE_VENDORS,
  SQL_RUNTIME_STATUSES,
  type NodeSqlStorageRuntime,
} from "@risuai/protocol/storageConfig.ts";

const nodeSqlRuntimeErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
  hint: z.string(),
  operation: z.string(),
  failedAt: z.string(),
});

const nodeSqlRuntimeSchema = z.object({
  status: z.enum(SQL_RUNTIME_STATUSES),
  vendor: z.enum(SQL_DATABASE_VENDORS),
  error: nodeSqlRuntimeErrorSchema.nullable(),
  attemptStartedAt: z.string().nullable(),
  readyAt: z.string().nullable(),
});

const nodeDatabaseConfigSchema = z.looseObject({
  runtime: nodeSqlRuntimeSchema.optional(),
});

const nodeAdminSchema = z.object({
  getDatabaseConfig: z.function({
    input: z.tuple([]),
    output: z.promise(nodeDatabaseConfigSchema),
  }),
});

type NodeAdmin = z.infer<typeof nodeAdminSchema>;

/** Runtime check for a zero-argument method returning any value. */
const errorReaderSchema = z.function();

/**
 * Reads the last native SQLite initialization error when the storage
 * backend exposes a `getLastInitError` method.
 * 저장소 백엔드가 `getLastInitError` 메서드를 노출하는 경우 마지막 네이티브
 * SQLite 초기화 오류를 읽습니다.
 *
 * @param storage - Active SQL storage instance. 활성 SQL 저장소 인스턴스입니다.
 * @returns The native error text, or `null` when unavailable. 네이티브 오류
 *   텍스트이며 사용할 수 없으면 `null`입니다.
 */
function readNativeSqlInitError(storage: ISqlStorage): string | null {
  const probe = objectProperty(storage, "getLastInitError");
  const parsed = errorReaderSchema.safeParse(probe);
  if (!parsed.success) return null;
  const error: unknown = parsed.data();
  if (!error) return null;
  return String(error);
}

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
  storage: NodeAdmin,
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
 * Checks whether the node server reports an unconfigured or degraded SQL
 * runtime that must stop startup.
 * 노드 서버가 시작을 멈춰야 하는 미구성 또는 열화된 SQL 런타임을 보고하는지
 * 확인합니다.
 */
async function shouldGateNodeSql(
  nodeAdmin: NodeAdmin,
): Promise<boolean> {
  const runtime = await probeNodeSqlRuntime(nodeAdmin);
  return runtime?.status === "unconfigured" || runtime?.status === "degraded";
}

/**
 * Alerts the user about a failed SQL initialization, tailored to native
 * versus browser runtimes.
 * 실패한 SQL 초기화에 대해 네이티브와 브라우저 런타임에 맞게 사용자에게
 * 경고합니다.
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

  const nodeAdmin = isNodeSqlStorageAdmin(storage);
  if (nodeAdmin) {
    // Ask the server for its state first: while SQL is down the `root.init`
    // probe is answered with 503, which would surface as a bare error alert
    // instead of the setup/recovery gate.
    // 먼저 서버에 상태를 묻습니다. SQL이 죽어 있는 동안 `root.init` 프로브는
    // 503으로 응답하므로, 설정/복구 게이트 대신 맨 오류 경고가 뜹니다.
    const admin = nodeAdminSchema.safeParse(nodeAdmin);
    if (!admin.success) return gateSqlSetup();
    if (await shouldGateNodeSql(admin.data)) return gateSqlSetup();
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