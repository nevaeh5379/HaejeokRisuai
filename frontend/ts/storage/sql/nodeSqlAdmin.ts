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
import type { JsonObject } from "@risuai/protocol/json.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import type { FetchTransport } from "../../../api/transport";
import { RpcSqlStorage } from "../../../api/rpcSqlStorage";
import { StorageRpcWebSocketClient } from "../../../api/storageRpcWebSocket";

/** Auth provider the connection endpoints expect. 연결 엔드포인트가 기대하는 인증 제공자. */
type RemoteDatabaseAuthProvider = ConstructorParameters<
  typeof RemoteDatabaseAdminClient
>[1];

/**
 * Converts typed vendor connection parameters into an index-signature JSON
 * object accepted by the remote backup client.
 * 원격 백업 클라이언트가 받는 인덱스 서명 JSON 객체로 타입된 벤더 연결
 * 매개변수를 변환함.
 */
function vendorParamsToJson(
  params: SqlVendorConnectionParams,
): JsonObject {
  const result: JsonObject = {};
  const entries: [string, string | number | undefined][] = [
    ["connectionString", params.connectionString],
    ["server", params.server],
    ["database", params.database],
    ["user", params.user],
    ["password", params.password],
    ["tnsAlias", params.tnsAlias],
    ["walletPath", params.walletPath],
    ["walletPassword", params.walletPassword],
    ["port", params.port],
    ["poolMax", params.poolMax],
  ];
  for (const [key, value] of entries) {
    if (value !== undefined) result[key] = value;
  }
  return result;
}

/**
 * Node-only connection management layered on top of the storage RPC client.
 *
 * `ISqlStorage` has no notion of an external connection to configure, so the
 * server keeps that surface on separate endpoints. Composing it here keeps the
 * storage contract clean while the settings UI still gets one object.
 * 저장소 RPC 클라이언트 위에 얹은 노드 전용 연결 관리. `ISqlStorage`에는 구성할
 * 외부 연결이라는 개념이 없으므로 서버는 그 표면을 별도 엔드포인트로 유지함.
 * 이곳에서 합성하면 저장소 계약은 깨끗하게 유지되고 설정 UI는 여전히 하나의 객체를
 * 사용함.
 */
/** Backup replica management endpoints served by the node server. 노드 서버가 제공하는 백업 레플리카 관리 엔드포인트. */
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
 * RPC storage client composed with the Node-only admin and backup methods.
 * 노드 전용 관리자 및 백업 메서드를 합성한 RPC 저장소 클라이언트.
 */
class NodeRpcSqlStorage extends RpcSqlStorage implements NodeSqlStorageAdmin {
  private readonly admin: NodeSqlStorageAdmin;

  constructor(
    transport: FetchTransport,
    wsTransport: StorageRpcWebSocketClient | undefined,
    admin: NodeSqlStorageAdmin,
  ) {
    super(transport, "node", undefined, wsTransport);
    this.admin = admin;
  }

  getServerConfig(): Promise<NodePostgresServerConfig> {
    return this.admin.getServerConfig();
  }

  configureServer(
    update: NodePostgresServerConfigUpdate,
  ): Promise<NodePostgresServerConfig> {
    return this.admin.configureServer(update);
  }

  getDatabaseConfig(): Promise<RemoteDatabaseConfig> {
    return this.admin.getDatabaseConfig();
  }

  applyDatabaseConfig(
    vendor: DbVendor,
    params: SqlVendorConnectionParams,
    migrate: boolean,
  ): Promise<RemoteDatabaseConfig> {
    return this.admin.applyDatabaseConfig(vendor, params, migrate);
  }

  retryDatabaseConnection(): Promise<RemoteDatabaseConfig> {
    return this.admin.retryDatabaseConnection();
  }

  testConnection(
    vendor: DbVendor,
    params: SqlVendorConnectionParams,
  ): Promise<{ success: boolean; error?: string }> {
    return this.admin.testConnection(vendor, params);
  }

  migrateLegacyData(): Promise<{
    success: boolean;
    migrated: number;
    skipped: number;
  }> {
    return this.admin.migrateLegacyData();
  }

  getBackupStatus(): Promise<NodeBackupConfig> {
    return this.admin.getBackupStatus();
  }

  testBackupConnection(
    vendor: DbVendor,
    params: SqlVendorConnectionParams,
  ): Promise<{ success: boolean; error?: string }> {
    return this.admin.testBackupConnection(vendor, params);
  }

  configureBackup(update: NodeBackupConfigUpdate): Promise<NodeBackupConfig> {
    return this.admin.configureBackup(update);
  }

  resyncBackup(
    onProgress?: (event: NodeBackupProgressEvent) => void,
  ): Promise<NodeBackupFullSyncResult> {
    return this.admin.resyncBackup(onProgress);
  }

  restoreFromBackup(
    onProgress?: (event: NodeBackupProgressEvent) => void,
  ): Promise<NodeBackupFullSyncResult> {
    return this.admin.restoreFromBackup(onProgress);
  }

  removeBackup(): Promise<NodeBackupConfig> {
    return this.admin.removeBackup();
  }
}

/**
 * Creates the Node-only admin and backup method table bound to the remote clients.
 * 원격 클라이언트에 바인딩된 노드 전용 관리자 및 백업 메서드 테이블을 생성함.
 */
function createAdminMethods(
  admin: RemoteDatabaseAdminClient,
  backup: RemoteDatabaseBackupClient,
): NodeSqlStorageAdmin {
  return {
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
      backup.testConnection(vendor, vendorParamsToJson(params)),
    configureBackup: (update) => backup.configure(update),
    resyncBackup: (onProgress) => backup.resync(onProgress),
    restoreFromBackup: (onProgress) => backup.restore(onProgress),
    removeBackup: () => backup.remove(),
  };
}

/**
 * Builds the node storage handle.
 *
 * @param transport - Fetch transport pointed at the node server.
 * @param apiClient - Node API client used by the connection endpoints.
 * @returns The RPC storage with the node-only connection methods attached.
 *   노드 전용 연결 메서드가 붙은 RPC 저장소.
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
  const adminMethods = createAdminMethods(
    new RemoteDatabaseAdminClient(apiClient, getAuth, clientId),
    new RemoteDatabaseBackupClient(apiClient, getAuth, clientId),
  );
  return new NodeRpcSqlStorage(transport, wsTransport, adminMethods);
}
