export type DbVendor = (typeof SQL_DATABASE_VENDORS)[number];

export type SqlStorageRuntimeStatus = (typeof SQL_RUNTIME_STATUSES)[number];

export type AssetStorageType = (typeof ASSET_STORAGE_TYPES)[number];

export type AssetStorageTarget = "active" | AssetStorageType;

//TODO Rmove prefix Node.
export interface NodeSqlStorageRuntimeError {
  code: string;
  message: string;
  hint: string;
  operation: string;
  failedAt: string;
}

export interface NodeSqlStorageRuntime {
  status: SqlStorageRuntimeStatus;
  vendor: DbVendor;
  error: NodeSqlStorageRuntimeError | null;
  attemptStartedAt: string | null;
  readyAt: string | null;
}

/**
 * Connection parameters for one SQL vendor, as submitted by the admin UI and
 * normalized per vendor on the server (postgres: connectionString/poolMax,
 * oracle: user/password/tnsAlias/wallet*, azure: server/database/user/password/port).
 * Form inputs may still arrive as strings, so numeric fields accept both.
 */
export interface SqlVendorConnectionParams {
  connectionString?: string;
  server?: string;
  database?: string;
  user?: string;
  password?: string;
  tnsAlias?: string;
  walletPath?: string;
  walletPassword?: string;
  port?: number | string;
  poolMax?: number | string;
}

export interface NodePostgresServerConfig {
  enabled: boolean;
  configured: boolean;
  managedByEnvironment: boolean;
  vendor: DbVendor;
  connectionDisplay: string;
  poolMax: number;
  revision: number | null;
  initialized: boolean;
  runtime?: NodeSqlStorageRuntime;
}

export interface NodePostgresServerConfigUpdate {
  enabled: boolean;
  connectionString?: string;
  poolMax: number;
  legacySnapshotReady?: boolean;
}

export interface NodeS3ServerConfig {
  enabled: boolean;
  storageType: AssetStorageType;
  endpoint: string;
  bucket: string;
  region: string;
  forcePathStyle: boolean;
  autoCreateBucket: boolean;
  accessKeyId: string;
  hasSecretAccessKey: boolean;
  accessKeyDisplay: string;
  managedByEnvironment: boolean;
  azureServer: string;
  azureDatabase: string;
  azureUser: string;
  azurePort: number;
  hasAzurePassword: boolean;
  azureManagedByEnvironment: boolean;
  s3ManagedByEnvironment: boolean;
}

export interface NodeS3ServerConfigUpdate {
  enabled: boolean;
  storageType?: AssetStorageType;
  endpoint?: string;
  bucket?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  region?: string;
  forcePathStyle?: boolean;
  autoCreateBucket?: boolean;
  azureServer?: string;
  azureDatabase?: string;
  azureUser?: string;
  azurePassword?: string;
  azurePort?: number;
}

export interface NodeS3TestResult {
  success: boolean;
  bucketExists: boolean;
  message: string;
}

export interface NodeS3Stats {
  storageType: AssetStorageType;
  bucketName?: string;
  endpoint?: string;
  totalObjects: number;
  totalSizeBytes: number;
  listSource?: "catalog" | "storage";
}

export interface NodeS3MigrationResult {
  total: number;
  migrated: number;
  skipped: number;
  errors: string[];
}

export interface NodeS3RollbackResult {
  total: number;
  downloaded: number;
  errors: string[];
}

export interface NodeS3ThumbnailsResult {
  total: number;
  created: number;
  skipped: number;
  errors: string[];
}

export interface NodeStorageSummary {
  activeType: AssetStorageType;
  localFs: NodeS3Stats;
  s3: NodeS3Stats | null;
  azuresql: NodeS3Stats | null;
  config: NodeS3ServerConfig;
}

export interface NodeStorageAssetItem {
  key: string;
  size: number;
  mtime: number;
}

export interface NodeStorageAssetDetails {
  storageType: AssetStorageType;
  bucketName?: string;
  endpoint?: string;
  totalObjects: number;
  totalSizeBytes: number;
  assets: NodeStorageAssetItem[];
  listSource?: "catalog" | "storage" | "storage-sync";
  catalogEmpty?: boolean;
}

export interface NodeS3ProgressEvent {
  type: "progress";
  current: number;
  total: number;
  migrated?: number;
  skipped?: number;
  downloaded?: number;
  created?: number;
  percentage: number;
  currentKey?: string;
}
("use strict");

const SQL_DATABASE_VENDORS: readonly ["postgres", "oracle", "azure"] =
  Object.freeze(["postgres", "oracle", "azure"]);
const SQL_RUNTIME_STATUSES: readonly [
  "starting",
  "ready",
  "degraded",
  "unconfigured",
] = Object.freeze(["starting", "ready", "degraded", "unconfigured"]);
const ASSET_STORAGE_TYPES: readonly ["fs", "s3", "azuresql"] = Object.freeze([
  "fs",
  "s3",
  "azuresql",
]);

export { SQL_DATABASE_VENDORS, SQL_RUNTIME_STATUSES, ASSET_STORAGE_TYPES };
