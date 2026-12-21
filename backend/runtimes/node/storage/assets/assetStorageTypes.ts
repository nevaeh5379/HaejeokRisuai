import type { Writable } from "node:stream";

/** Payload written through an asset write stream call. 자산 기록 스트림으로 기록되는 페이로드. */
export type AssetWriteContent = Buffer | Uint8Array | string;

/** Handle returned by `createWriteStream`. `createWriteStream`이 반환하는 핸들. */
export interface AssetWriteStreamHandle {
  stream: Writable;
  done(): Promise<{ success: boolean }>;
  abort(): Promise<void>;
}

/** Options accepted by remote storage write streams. 원격 저장소 기록 스트림 옵션. */
export interface StreamWriteOptions {
  generateThumbnail?: boolean;
}

/** Options accepted by thumbnail reads. 썸네일 읽기 옵션. */
export interface ThumbnailReadOptions {
  width?: unknown;
  height?: unknown;
}

/** Aggregate object/byte counters reported by a storage backend. 저장소 백엔드의 객체/바이트 합계. */
export interface AssetStorageStats {
  storageType?: string;
  bucketName?: string;
  endpoint?: string;
  totalObjects: number;
  totalSizeBytes: number;
}

/** Per-asset detail row of a storage listing. 저장소 목록의 자산별 상세 행. */
export interface AssetDetailEntry {
  key: string;
  size: number;
  mtime: number;
}

/** Full asset listing report of a storage backend. 저장소 백엔드의 전체 자산 목록 보고서. */
export interface AssetDetailsReport {
  storageType?: string;
  bucketName?: string;
  endpoint?: string;
  totalObjects: number;
  totalSizeBytes: number;
  assets: AssetDetailEntry[];
}

/** Result of removing one or more assets. 자산 제거 결과. */
export interface AssetRemovalResult {
  success: boolean;
}

/** Normalized connection settings for the S3 storage backend. S3 저장소 백엔드의 정규화된 연결 설정. */
export interface S3ConnectionSettings {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  forcePathStyle: boolean;
  autoCreateBucket: boolean;
}

/** Input accepted by S3 connection tests. S3 연결 테스트 입력. */
export interface S3ConnectionTestInput {
  endpoint?: unknown;
  bucket?: unknown;
  accessKeyId?: unknown;
  secretAccessKey?: unknown;
  region?: unknown;
  forcePathStyle?: unknown;
  autoCreateBucket?: unknown;
}

/** Result of an S3 connection test. S3 연결 테스트 결과. */
export interface S3ConnectionTestResult {
  success: boolean;
  bucketExists: boolean;
  message: string;
}

/** Normalized connection settings for the Azure SQL storage backend. Azure SQL 저장소 백엔드의 정규화된 연결 설정. */
export interface AzureConnectionSettings {
  server: string;
  database: string;
  user: string;
  password: string;
  port: number;
  poolMax: number;
}

/** Input accepted by Azure SQL connection tests. Azure SQL 연결 테스트 입력. */
export interface AzureConnectionTestInput {
  server?: unknown;
  database?: unknown;
  user?: unknown;
  password?: unknown;
  port?: unknown;
  poolMax?: unknown;
}

/** Result of an Azure SQL connection test. Azure SQL 연결 테스트 결과. */
export interface AzureConnectionTestResult {
  success: boolean;
  bucketExists: boolean;
  message: string;
}

/** Active storage selection used by the manager. 관리자가 사용하는 활성 저장소 선택. */
export interface ActiveAssetConfig {
  enabled?: boolean;
  storageType?: string;
  managedByEnvironment?: boolean;
  endpoint?: string;
  bucket?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  region?: string;
  forcePathStyle?: boolean;
  autoCreateBucket?: boolean;
  server?: string;
  database?: string;
  user?: string;
  password?: string;
  port?: number;
  poolMax?: number;
}

/** Config update payload accepted by the manager. 관리자가 수신하는 설정 업데이트 페이로드. */
export interface AssetConfigUpdate {
  storageType?: string;
  enabled?: unknown;
  endpoint?: string;
  bucket?: string;
  region?: string;
  forcePathStyle?: boolean;
  autoCreateBucket?: boolean;
  accessKeyId?: unknown;
  secretAccessKey?: unknown;
  azureServer?: unknown;
  azureDatabase?: unknown;
  azureUser?: unknown;
  azurePassword?: unknown;
  azurePort?: unknown;
}