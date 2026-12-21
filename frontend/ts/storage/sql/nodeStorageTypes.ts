/**
 * Types the node storage UI needs, re-exported from their canonical modules.
 *
 * The node SQL storage used to own these re-exports. Now that the node frontend
 * talks to `ISqlStorage` over the storage RPC, only the type surface remains, so
 * the components import it here instead of from a storage implementation.
 * 노드 저장소 UI가 필요로 하는 타입을 정본 모듈에서 다시 내보냅니다. 예전에는 노드
 * SQL 저장소가 이 재수출을 담당했습니다. 노드 프론트엔드가 저장소 RPC로
 * `ISqlStorage`와 통신하는 지금은 타입 표면만 남으므로, 컴포넌트는 저장소 구현이
 * 아니라 이 모듈에서 가져옵니다.
 */

export type {
  NodePostgresAuditLogItem,
  NodeBackupConfig,
  NodeBackupFullSyncResult,
  NodeBackupProgressEvent,
  NodePostgresColumnInfo,
  NodePostgresRevision,
  NodePostgresRevisionDetails,
  NodePostgresRevisionDiff,
  NodePostgresRestorePreview,
  NodePostgresTableData,
  NodePostgresTableInfo,
  NodePostgresTableSummary,
  NodePostgresTokenUsage,
  NodePostgresMessageSearchResult,
  NodePostgresCharacterSearchResult,
  NodePostgresBotChatStats,
} from "@risuai/protocol/databaseApi.ts";

import type { DbVendor, SqlVendorConnectionParams } from "@risuai/protocol/storageConfig.ts";

export type {
  DbVendor,
  NodePostgresServerConfig,
  NodePostgresServerConfigUpdate,
  NodeSqlStorageRuntime,
  NodeSqlStorageRuntimeError,
  SqlVendorConnectionParams,
} from "@risuai/protocol/storageConfig.ts";

export type {
  BotChatStats,
  BotStatsSortType,
  DbExplorerTabType,
  DbOverallStats,
  ModelStatsSortType,
} from "../../../lib/Setting/Pages/DbExplorer/types.ts";

/** Form values the SQL vendor settings UI collects. SQL 벤더 설정 UI가 수집하는 폼 값입니다. */
export interface SqlVendorFormValues {
  connectionString?: string;
  server?: string;
  database?: string;
  user?: string;
  password?: string;
  tnsAlias?: string;
  walletPath?: string;
  walletPassword?: string;
  port?: number;
  poolMax: number;
}

/**
 * Builds the connection parameters sent to the node server.
 *
 * @param vendor - Selected database vendor. 선택한 데이터베이스 벤더입니다.
 * @param values - Values collected by the settings form. 설정 폼이 수집한 값입니다.
 * @returns Vendor-specific parameter map. 벤더별 파라미터 맵입니다.
 */
function trimmedOrEmpty(value: string | undefined): string {
  return value?.trim() || "";
}

function trimmedOrUndefined(value: string | undefined): string | undefined {
  return value?.trim() || undefined;
}

function buildPostgresParams(
  values: SqlVendorFormValues,
): SqlVendorConnectionParams {
  return {
    connectionString: trimmedOrEmpty(values.connectionString),
    poolMax: values.poolMax,
  };
}

function buildOracleParams(
  values: SqlVendorFormValues,
): SqlVendorConnectionParams {
  return {
    user: trimmedOrEmpty(values.user),
    password: values.password || "",
    tnsAlias: trimmedOrEmpty(values.tnsAlias),
    walletPath: trimmedOrUndefined(values.walletPath),
    walletPassword: values.walletPassword || undefined,
    poolMax: values.poolMax,
  };
}

function buildMssqlParams(
  values: SqlVendorFormValues,
): SqlVendorConnectionParams {
  return {
    server: trimmedOrEmpty(values.server),
    database: trimmedOrEmpty(values.database),
    user: trimmedOrEmpty(values.user),
    password: values.password || "",
    port: values.port || 1433,
    poolMax: values.poolMax,
  };
}

export function buildSqlVendorParams(
  vendor: DbVendor,
  values: SqlVendorFormValues,
): SqlVendorConnectionParams {
  if (vendor === "postgres") return buildPostgresParams(values);
  if (vendor === "oracle") return buildOracleParams(values);
  return buildMssqlParams(values);
}

/**
 * Reports whether the form has every parameter its vendor requires.
 *
 * @param vendor - Selected database vendor. 선택한 데이터베이스 벤더입니다.
 * @param values - Values collected by the settings form. 설정 폼이 수집한 값입니다.
 * @returns Whether the vendor parameters are complete. 벤더 파라미터가 완전한지 여부입니다.
 */
export function isSqlVendorParamsComplete(
  vendor: DbVendor,
  values: SqlVendorFormValues,
): boolean {
  const params = buildSqlVendorParams(vendor, values);
  if (vendor === "postgres") return Boolean(params.connectionString);

  if (vendor === "oracle") {
    return Boolean(params.user && params.password && params.tnsAlias);
  }

  return Boolean(
    params.server && params.database && params.user && params.password,
  );
}
