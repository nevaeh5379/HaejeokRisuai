import type { Writable } from "node:stream";

/** Payload written through one asset write stream call. 자산 기록 스트림 호출로 기록되는 페이로드입니다. */
export type AssetWriteContent = Buffer | Uint8Array | string;

/** Handle returned by the createWriteStream implementations. createWriteStream 구현체가 반환하는 핸들입니다. */
export interface AssetWriteStreamHandle {
  stream: Writable;
  done(): Promise<{ success: boolean }>;
  abort(): Promise<void>;
}

/** Options accepted by remote storage write streams. 원격 저장소 기록 스트림이 수신하는 옵션입니다. */
export interface StreamWriteOptions {
  generateThumbnail?: boolean;
}

/** Options accepted by thumbnail reads. 썸네일 읽기가 수신하는 옵션입니다. */
export interface ThumbnailReadOptions {
  width?: unknown;
  height?: unknown;
}

/** Aggregate object/byte counters reported by one storage backend. 하나의 저장소 백엔드가 보고하는 객체/바이트 합계입니다. */
export interface AssetStorageStats {
  storageType?: string;
  bucketName?: string;
  endpoint?: string;
  totalObjects: number;
  totalSizeBytes: number;
}

/** One per-asset detail row of a storage listing. 저장소 목록의 자산별 상세 행 하나입니다. */
export interface AssetDetailEntry {
  key: string;
  size: number;
  mtime: number;
}

/** Full asset listing report of one storage backend. 하나의 저장소 백엔드 전체 자산 목록 보고서입니다. */
export interface AssetDetailsReport {
  storageType?: string;
  bucketName?: string;
  endpoint?: string;
  totalObjects: number;
  totalSizeBytes: number;
  assets: AssetDetailEntry[];
}

/** Result of removing one or more assets. 하나 이상의 자산을 제거한 결과입니다. */
export interface AssetRemovalResult {
  success: boolean;
}

/** Normalized connection settings for the S3 storage backend. S3 저장소 백엔드의 정규화된 연결 설정입니다. */
export interface S3ConnectionSettings {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  forcePathStyle: boolean;
  autoCreateBucket: boolean;
}

/** Loose input accepted by S3 connection tests. S3 연결 테스트가 수신하는 느슨한 입력입니다. */
export interface S3ConnectionTestInput {
  endpoint?: unknown;
  bucket?: unknown;
  accessKeyId?: unknown;
  secretAccessKey?: unknown;
  region?: unknown;
  forcePathStyle?: unknown;
  autoCreateBucket?: unknown;
}

/** Result of one S3 connection test. 하나의 S3 연결 테스트 결과입니다. */
export interface S3ConnectionTestResult {
  success: boolean;
  bucketExists: boolean;
  message: string;
}

/** Normalized connection settings for the Azure SQL storage backend. Azure SQL 저장소 백엔드의 정규화된 연결 설정입니다. */
export interface AzureConnectionSettings {
  server: string;
  database: string;
  user: string;
  password: string;
  port: number;
  poolMax: number;
}

/** Loose input accepted by Azure SQL connection tests. Azure SQL 연결 테스트가 수신하는 느슨한 입력입니다. */
export interface AzureConnectionTestInput {
  server?: unknown;
  database?: unknown;
  user?: unknown;
  password?: unknown;
  port?: unknown;
  poolMax?: unknown;
}

/** Result of one Azure SQL connection test. 하나의 Azure SQL 연결 테스트 결과입니다. */
export interface AzureConnectionTestResult {
  success: boolean;
  bucketExists: boolean;
  message: string;
}

/** Active storage selection used by the manager. 관리자가 사용하는 활성 저장소 선택입니다. */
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

/** Config update payload accepted by the manager. 관리자가 수신하는 설정 업데이트 페이로드입니다. */
export interface AssetConfigUpdate {
  storageType?: string;
  enabled?: unknown;
  accessKeyId?: unknown;
  secretAccessKey?: unknown;
  azureServer?: unknown;
  azureDatabase?: unknown;
  azureUser?: unknown;
  azurePassword?: unknown;
  azurePort?: unknown;
}