import type { ISqlStorage } from "./sqlStorageContracts.ts";
import type { NodePostgresServerConfig, NodePostgresServerConfigUpdate, NodePostgresTableData, NodePostgresTableInfo, SqlVendorConnectionParams } from "./sqlStorageTypes.ts";

export interface INodeSqlStorageAdmin extends ISqlStorage {
  table: {
    list(): Promise<NodePostgresTableInfo[]>;
    data(
      table: string,
      options?: {
        offset?: number;
        limit?: number;
        sortColumn?: string;
        sortOrder?: "asc" | "desc";
        search?: string;
        columns?: string[];
      },
    ): Promise<NodePostgresTableData>;
  };

  getServerConfig(): Promise<NodePostgresServerConfig>;
  configureServer(
    update: NodePostgresServerConfigUpdate,
  ): Promise<NodePostgresServerConfig>;
  getDatabaseConfig(): Promise<
    NodePostgresServerConfig & {
      params: SqlVendorConnectionParams;
      storedVendor: import("../../protocol/storageConfig.ts").DbVendor | null;
    }
  >;
  applyDatabaseConfig(
    vendor: import("../../protocol/storageConfig.ts").DbVendor,
    params: SqlVendorConnectionParams,
    migrate: boolean,
  ): Promise<
    NodePostgresServerConfig & {
      params: SqlVendorConnectionParams;
      storedVendor: import("../../protocol/storageConfig.ts").DbVendor | null;
    }
  >;
  testConnection(
    vendor: import("../../protocol/storageConfig.ts").DbVendor,
    params: SqlVendorConnectionParams,
  ): Promise<{ success: boolean; error?: string }>;
  migrateLegacyData(): Promise<{
    success: boolean;
    migrated: number;
    skipped: number;
  }>;
}


/**
 * Narrows a storage to the Node-server admin surface.
 * 저장소를 Node 서버 관리자 인터페이스로 좁힘.
 *
 * Returns the storage when it runs on the Node backend (`backendKind === "node"`,
 * which is exactly when the admin operations above are available),
 * otherwise `null`.
 * Node 백엔드(`backendKind === "node"`, 위 관리자 작업이 가능한 경우)에서
 * 실행 중이면 저장소를 반환하고, 그렇지 않으면 `null`을 반환함.
 */
export function isNodeSqlStorageAdmin(
  storage: ISqlStorage,
): ISqlStorage | null {
  return storage.backendKind === "node" ? storage : null;
}
