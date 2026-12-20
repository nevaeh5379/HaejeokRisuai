import type { NodeApiClient } from "@risuai/storage-remote/nodeApiClient";
import {
  RemoteDatabaseAdminClient,
  type RemoteDatabaseConfig,
} from "@risuai/storage-remote/remoteDatabaseAdminClient";
import { RemoteDatabaseBackupClient } from "@risuai/storage-remote/remoteDatabaseBackupClient";
import type {
  NodeBackupConfig,
  NodeBackupConfigUpdate,
  NodeBackupFullSyncResult,
  NodeBackupProgressEvent,
} from "@risuai/protocol/databaseApi.ts";
import type {
  DbVendor,
  NodePostgresServerConfig,
  NodePostgresServerConfigUpdate,
  SqlVendorConnectionParams,
} from "../../../../shared/protocol/storageConfig.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import type { FetchTransport } from "../../../api/transport";
import { RpcSqlStorage } from "../../../api/rpcSqlStorage";
import { StorageRpcWebSocketClient } from "../../../api/storageRpcWebSocket";

/** Auth provider the connection endpoints expect. 연결 엔드포인트가 기대하는 인증 제공자입니다. */
type RemoteDatabaseAuthProvider = ConstructorParameters<
  typeof RemoteDatabaseAdminClient
>[1];

/**
 * Node-only connection management layered on top of the storage RPC client.
 *
 * `ISqlStorage` has no notion of an external connection to configure, so the
 * server keeps that surface on separate endpoints. Composing it here keeps the
 * storage contract clean while the settings UI still gets one object.
 * 저장소 RPC 클라이언트 위에 얹은 노드 전용 연결 관리입니다. `ISqlStorage`에는 구성할
 * 외부 연결이라는 개념이 없으므로 서버는 그 표면을 별도 엔드포인트로 유지합니다.
 * 이곳에서 합성하면 저장소 계약은 깨끗하게 유지되고 설정 UI는 여전히 하나의 객체를
 * 사용합니다.
 */
/** Backup replica management endpoints served by the node server. 노드 서버가 제공하는 백업 레플리카 관리 엔드포인트입니다. */
export interface NodeSqlStorageBackupAdmin {
  getBackupStatus(): Promise<NodeBackupConfig>;
  testBackupConnection(
    vendor: DbVendor,
    params: SqlVendorConnectionParams,
  ): Promise<{ success: boolean; error?: string }>;
  configureBackup(update: NodeBackupConfigUpdate): Promise<NodeBackupConfig>;
  resyncBackup(
    onProgress?: (event: NodeBackupProgressEvent) => void,
  ): Promise<NodeBackupFullSyncResult>;
  restoreFromBackup(
    onProgress?: (event: NodeBackupProgressEvent) => void,
  ): Promise<NodeBackupFullSyncResult>;
  removeBackup(): Promise<NodeBackupConfig>;
}

export interface NodeSqlStorageAdmin extends NodeSqlStorageBackupAdmin {
  getServerConfig(): Promise<NodePostgresServerConfig>;
  configureServer(
    update: NodePostgresServerConfigUpdate,
  ): Promise<NodePostgresServerConfig>;
  getDatabaseConfig(): Promise<RemoteDatabaseConfig>;
  applyDatabaseConfig(
    vendor: DbVendor,
    params: SqlVendorConnectionParams,
    migrate: boolean,
  ): Promise<RemoteDatabaseConfig>;
  retryDatabaseConnection(): Promise<RemoteDatabaseConfig>;
  testConnection(
    vendor: DbVendor,
    params: SqlVendorConnectionParams,
  ): Promise<{ success: boolean; error?: string }>;
  migrateLegacyData(): Promise<{
    success: boolean;
    migrated: number;
    skipped: number;
  }>;
}

/** Storage the node frontend uses: the RPC contract plus connection management. */
export type NodeSqlStorage = ISqlStorage & NodeSqlStorageAdmin;

/**
 * Builds the node storage handle.
 *
 * @param transport - Fetch transport pointed at the node server.
 * @param apiClient - Node API client used by the connection endpoints.
 * @returns The RPC storage with the node-only connection methods attached.
 *   노드 전용 연결 메서드가 붙은 RPC 저장소입니다.
 */
export function createNodeSqlStorage(
  transport: FetchTransport,
  apiClient: NodeApiClient,
  getAuth: RemoteDatabaseAuthProvider,
  clientId: string,
): NodeSqlStorage {
  const wsTransport =
    typeof globalThis.WebSocket === "function"
      ? new StorageRpcWebSocketClient({
          resolveUrl: () => apiClient.resolve("/api/v1/storage/ws"),
          getAuth,
          clientId,
        })
      : undefined;
  const rpc = new RpcSqlStorage(transport, "node", undefined, wsTransport);
  const admin = new RemoteDatabaseAdminClient(apiClient, getAuth, clientId);
  const backup = new RemoteDatabaseBackupClient(apiClient, getAuth, clientId);

  const adminMethods: NodeSqlStorageAdmin = {
    getServerConfig: () => admin.getPostgresConfig(),
    configureServer: (update) => admin.configurePostgres(update),
    getDatabaseConfig: () => admin.getDatabaseConfig(),
    applyDatabaseConfig: (vendor, params, migrate) =>
      admin.applyDatabaseConfig(vendor, params, migrate),
    retryDatabaseConnection: () => admin.retryDatabaseConnection(),
    testConnection: (vendor, params) => admin.testConnection(vendor, params),
    migrateLegacyData: () => admin.migrateLegacyData(),
    getBackupStatus: () => backup.getStatus(),
    testBackupConnection: (vendor, params) =>
      backup.testConnection(vendor, params),
    configureBackup: (update) => backup.configure(update),
    resyncBackup: (onProgress) => backup.resync(onProgress),
    restoreFromBackup: (onProgress) => backup.restore(onProgress),
    removeBackup: () => backup.remove(),
  };

  // A spread would drop the prototype methods of the RPC client and break the
  // `this` binding of its mutable state, so the connection methods are layered
  // on with a forwarding proxy instead.
  // 스프레드는 RPC 클라이언트의 프로토타입 메서드를 잃고 가변 상태의 `this` 바인딩도
  // 깨뜨리므로, 연결 메서드는 전달 프록시로 얹습니다.
  const storage = new Proxy(rpc, {
    get(target, property) {
      if (typeof property === "string" && property in adminMethods) {
        return adminMethods[property as keyof NodeSqlStorageAdmin];
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  // The proxy answers the connection methods above, which the RPC client type
  // does not declare.
  // 위의 프록시가 연결 메서드에 응답하지만, RPC 클라이언트 타입에는 선언되어 있지
  // 않습니다.
  return Object.assign(storage, adminMethods);
}
