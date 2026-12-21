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
import { objectProperty } from "@risuai/protocol/objectProperty.ts";

/** Auth provider the connection endpoints expect. 연결 엔드포인트가 기대하는 인증 제공자입니다. */
type RemoteDatabaseAuthProvider = ConstructorParameters<
  typeof RemoteDatabaseAdminClient
>[1];

/**
 * Converts typed vendor connection parameters into an index-signature JSON
 * object accepted by the remote backup client.
 * 원격 백업 클라이언트가 받는 인덱스 서명 JSON 객체로 타입된 벤더 연결
 * 매개변수를 변환합니다.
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
 * Reads a proxy property across the prototype chain without assertions.
 * 타입 단언 없이 프로토타입 체인을 따라 프록시 속성을 읽습니다.
 */
function readProxyProperty(target: object, property: PropertyKey): unknown {
  if (typeof property === "string") return objectProperty(target, property);
  let current: object | null = target;
  while (current !== null && current !== Object.prototype) {
    const descriptor = Object.getOwnPropertyDescriptor(current, property);
    if (descriptor) {
      return descriptor.get
        ? Reflect.apply(descriptor.get, target, [])
        : descriptor.value;
    }
    current = Reflect.getPrototypeOf(current);
  }
  return undefined;
}

/**
 * Creates the Node-only admin and backup method table bound to the remote clients.
 * 원격 클라이언트에 바인딩된 노드 전용 관리자 및 백업 메서드 테이블을 생성합니다.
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
 *   노드 전용 연결 메서드가 붙은 RPC 저장소입니다.
 */
export function createNodeSqlStorage(
  transport: FetchTransport,
  apiClient: NodeApiClient,
  getAuth: RemoteDatabaseAuthProvider,
  clientId: string,
): NodeSqlStorage;
export function createNodeSqlStorage(
  transport: FetchTransport,
  apiClient: NodeApiClient,
  getAuth: RemoteDatabaseAuthProvider,
  clientId: string,
): unknown {
  const wsTransport =
    typeof globalThis.WebSocket === "function"
      ? new StorageRpcWebSocketClient({
          resolveUrl: () => apiClient.resolve("/api/v1/storage/ws"),
          getAuth,
          clientId,
        })
      : undefined;
  const rpc = new RpcSqlStorage(transport, "node", undefined, wsTransport);
  const adminMethods = createAdminMethods(
    new RemoteDatabaseAdminClient(apiClient, getAuth, clientId),
    new RemoteDatabaseBackupClient(apiClient, getAuth, clientId),
  );

  // A spread would drop the prototype methods of the RPC client and break the
  // `this` binding of its mutable state, so the connection methods are layered
  // on with a forwarding proxy instead.
  // 스프레드는 RPC 클라이언트의 프로토타입 메서드를 잃고 가변 상태의 `this` 바인딩도
  // 깨뜨리므로, 연결 메서드는 전달 프록시로 얹습니다.
  const storage = new Proxy(rpc, {
    get(target, property) {
      if (
        typeof property === "string" &&
        Object.hasOwn(adminMethods, property)
      ) {
        return objectProperty(adminMethods, property);
      }
      const value = readProxyProperty(target, property);
      if (typeof value !== "function") return value;
      const bound: unknown = value.bind(target);
      return bound;
    },
    has(target, property) {
      if (
        typeof property === "string" &&
        Object.hasOwn(adminMethods, property)
      ) {
        return true;
      }
      return property in target;
    },
    getOwnPropertyDescriptor(target, property) {
      if (
        typeof property === "string" &&
        Object.hasOwn(adminMethods, property)
      ) {
        return {
          configurable: true,
          enumerable: true,
          writable: true,
          value: objectProperty(adminMethods, property),
        };
      }
      return Reflect.getOwnPropertyDescriptor(target, property);
    },
  });
  return storage;
}
