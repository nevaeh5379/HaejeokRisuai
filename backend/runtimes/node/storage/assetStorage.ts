// Asset storage has been split into cohesive modules under ./assets/.
// This file remains the stable public entry point and re-exports every
// symbol the legacy module ever exposed, so all importers keep working.
// 자산 저장소는 ./assets/ 이하의 응집된 모듈들로 분할되었습니다.
// 이 파일은 안정적인 공개 진입점으로 유지되며 레거시 모듈이 노출하던
// 모든 심볼을 다시 내보내므로 모든 가져오는 쪽이 계속 동작합니다.
export {
  isHex,
  hexToKey,
  keyToHex,
  isImageKey,
  normalizeAssetHexFilename,
  resolveAssetHexPath,
  normalizeThumbnailDimension,
  resolveThumbnailCachePath,
} from "./assets/assetKeyPaths.ts";
export {
  getContentType,
  detectContentTypeFromHeader,
  detectFileContentType,
} from "./assets/assetContentTypes.ts";
export {
  createThumbnailBuffer,
  removeThumbnailsForHex,
  readLocalThumbCache,
  cacheThumbBufferLocally,
  removeThumbCacheFiles,
} from "./assets/assetThumbnails.ts";
export {
  runWithConcurrency,
  migrateLocalDirectory,
  rollbackRemoteDirectory,
  runThumbnailBackfill,
  createThrottledProgressReporter,
  MIGRATE_CONCURRENCY,
  MIGRATE_STREAM_THRESHOLD,
  MIGRATE_PROGRESS_INTERVAL_MS,
} from "./assets/assetMigration.ts";
export { LocalFsStorage } from "./assets/assetLocalFsStorage.ts";
export { S3AssetStorage } from "./assets/assetS3Storage.ts";
export { AzureSqlAssetStorage } from "./assets/assetAzureStorage.ts";
export { AssetStorageManager } from "./assets/assetStorageManager.ts";
export { AZURE_ASSET_SCHEMA_DDL } from "./assets/assetAzureSchema.ts";