import type { AzureConnectionSettings } from "./assetStorageTypes.ts";

// ─────────────────────────────────────────────────────────────────────────
// Azure SQL (Microsoft SQL Server) Asset Storage
//
// Stores asset binaries as VARBINARY(MAX) rows in a pair of tables:
//   asset_files        - original asset blobs (key -> content + meta)
//   asset_thumbnails  - generated webp thumbnails (key + size -> content)
//
// Connection settings are sourced from the AssetStorageManager config
// (AZURE_ASSET_* environment variables + __azure_asset_config.json) and are
// intentionally separate from the data-DB azureStorage.cjs which uses the
// AZURE_* family. This lets operators point asset storage at a different
// Azure SQL database/server than the structured data storage.
// ─────────────────────────────────────────────────────────────────────────

// DDL executed once per init(). IF NOT EXISTS guards keep this idempotent.
// NVARCHAR(512) primary key accommodates long hex-encoded keys; VARBINARY(MAX)
// holds up to 2 GiB per row (well beyond typical asset sizes).
/** Idempotent schema DDL for the asset tables. 자산 테이블용 멱등 스키마 DDL입니다. */
export const AZURE_ASSET_SCHEMA_DDL: string = `
IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name = 'asset_files')
BEGIN
    CREATE TABLE asset_files (
        asset_key NVARCHAR(512) NOT NULL CONSTRAINT PK_asset_files PRIMARY KEY,
        content VARBINARY(MAX) NOT NULL,
        content_type NVARCHAR(128) NOT NULL DEFAULT 'application/octet-stream',
        size BIGINT NOT NULL DEFAULT 0,
        mtime DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME()
    );
END
IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name = 'asset_thumbnails')
BEGIN
    CREATE TABLE asset_thumbnails (
        asset_key NVARCHAR(512) NOT NULL,
        width INT NOT NULL,
        height INT NOT NULL,
        content VARBINARY(MAX) NOT NULL,
        content_type NVARCHAR(128) NOT NULL DEFAULT 'image/webp',
        size BIGINT NOT NULL DEFAULT 0,
        mtime DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
        CONSTRAINT PK_asset_thumbnails PRIMARY KEY (asset_key, width, height)
    );
END
`;

/** Selects one stored file row. 저장된 파일 행 하나를 조회합니다. */
export const AZURE_SELECT_FILE_SQL: string =
  "SELECT content, content_type, size FROM asset_files WHERE asset_key = @key";

/** Selects file metadata without the blob body. 본문 없이 파일 메타데이터를 조회합니다. */
export const AZURE_SELECT_FILE_META_SQL: string =
  "SELECT content_type, size, DATALENGTH(content) AS actual_size FROM asset_files WHERE asset_key = @key";

/** Selects one substring chunk of a stored blob. 저장된 본문의 부분 청크 하나를 조회합니다. */
export const AZURE_SELECT_CHUNK_SQL: string =
  "SELECT SUBSTRING(content, @offset, @length) AS chunk FROM asset_files WHERE asset_key = @key";

/** Selects one cached thumbnail row. 캐시된 썸네일 행 하나를 조회합니다. */
export const AZURE_SELECT_THUMBNAIL_SQL: string =
  "SELECT content, size FROM asset_thumbnails WHERE asset_key = @key AND width = @w AND height = @h";

/** Upserts one thumbnail row. 썸네일 행 하나를 upsert합니다. */
export const AZURE_MERGE_THUMBNAIL_SQL: string = `MERGE asset_thumbnails AS t
                    USING (SELECT @key AS asset_key, @w AS width, @h AS height) AS s
                    ON (t.asset_key = s.asset_key AND t.width = s.width AND t.height = s.height)
                    WHEN MATCHED THEN UPDATE SET content = @content, size = @size, mtime = SYSUTCDATETIME()
                    WHEN NOT MATCHED THEN INSERT (asset_key, width, height, content, size) VALUES (@key, @w, @h, @content, @size);`;

/** Upserts one asset file row. 자산 파일 행 하나를 upsert합니다. */
export const AZURE_MERGE_FILE_SQL: string = `MERGE asset_files AS t
                    USING (SELECT @key AS asset_key) AS s
                    ON (t.asset_key = s.asset_key)
                    WHEN MATCHED THEN UPDATE SET content = @content, content_type = @content_type, size = @size, mtime = SYSUTCDATETIME()
                    WHEN NOT MATCHED THEN INSERT (asset_key, content, content_type, size) VALUES (@key, @content, @content_type, @size);`;

/** Deletes one streamed temporary row. 스트리밍 임시 행 하나를 삭제합니다. */
export const AZURE_DELETE_TEMP_SQL: string =
  "DELETE FROM asset_files WHERE asset_key = @temporary_key";

/** Inserts the zero-length temporary row for a stream upload. 스트림 업로드용 0길이 임시 행을 삽입합니다. */
export const AZURE_INSERT_TEMP_SQL: string = `DELETE FROM asset_files WHERE asset_key = @temporary_key;
INSERT INTO asset_files (asset_key, content, content_type, size)
VALUES (@temporary_key, 0x, @content_type, 0);`;

/** Appends one chunk to the temporary streamed row. 임시 스트리밍 행에 청크 하나를 추가합니다. */
export const AZURE_APPEND_CHUNK_SQL: string = `UPDATE asset_files
SET content .WRITE(@content, NULL, 0),
    size = size + @size,
    mtime = SYSUTCDATETIME()
WHERE asset_key = @temporary_key;`;

/** Commits the streamed temporary row under its final key. 스트리밍된 임시 행을 최종 키로 커밋합니다. */
export const AZURE_FINALIZE_SQL: string = `SET XACT_ABORT ON;
BEGIN TRY
    BEGIN TRANSACTION;
    IF NOT EXISTS (
        SELECT 1 FROM asset_files
        WHERE asset_key = @temporary_key
          AND size = @size
          AND DATALENGTH(content) = @size
    ) THROW 51000, 'Azure SQL streamed asset size mismatch', 1;
    DELETE FROM asset_thumbnails WHERE asset_key = @key;
    DELETE FROM asset_files WHERE asset_key = @key;
    UPDATE asset_files
    SET asset_key = @key,
        content_type = @content_type,
        mtime = SYSUTCDATETIME()
    WHERE asset_key = @temporary_key;
    COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;`;

/** Deletes file rows by one key. 하나의 키로 파일 행을 삭제합니다. */
export const AZURE_DELETE_FILE_SQL: string =
  "DELETE FROM asset_files WHERE asset_key = @key";

/** Deletes thumbnail rows by one key. 하나의 키로 썸네일 행을 삭제합니다. */
export const AZURE_DELETE_THUMBNAILS_SQL: string =
  "DELETE FROM asset_thumbnails WHERE asset_key = @key";

/** Lists every stored asset key. 저장된 모든 자산 키를 나열합니다. */
export const AZURE_LIST_KEYS_SQL: string =
  "SELECT asset_key FROM asset_files ORDER BY asset_key";

/** Checks the existence of one asset key. 하나의 자산 키 존재 여부를 확인합니다. */
export const AZURE_EXISTS_SQL: string =
  "SELECT TOP 1 1 AS hit FROM asset_files WHERE asset_key = @key";

/** Aggregates object count and total bytes. 객체 수와 전체 바이트를 집계합니다. */
export const AZURE_STATS_SQL: string =
  "SELECT COUNT(*) AS total_objects, ISNULL(SUM(size), 0) AS total_size FROM asset_files";

/** Lists asset keys with size and mtime details. 크기 및 수정 시간 상세와 함께 자산 키를 나열합니다. */
export const AZURE_DETAILS_SQL: string =
  "SELECT asset_key, size, mtime FROM asset_files ORDER BY asset_key";

// Image files that have no thumbnail row yet.
// 아직 썸네일 행이 없는 이미지 파일들입니다.
/** Lists image asset keys eligible for thumbnail backfill. 썸네일 백필 대상 이미지 자산 키를 나열합니다. */
export const AZURE_IMAGE_KEYS_SQL: string = `SELECT f.asset_key
            FROM asset_files f
            WHERE (f.content_type LIKE 'image/%' OR f.asset_key LIKE '%.png' OR f.asset_key LIKE '%.jpg'
                   OR f.asset_key LIKE '%.jpeg' OR f.asset_key LIKE '%.webp' OR f.asset_key LIKE '%.gif'
                   OR f.asset_key LIKE '%.avif' OR f.asset_key LIKE '%.apng' OR f.asset_key LIKE '%.bmp'
                   OR f.asset_key LIKE '%.svg' OR f.asset_key LIKE '%.ico' OR f.asset_key LIKE '%.tiff'
                   OR f.asset_key LIKE '%.tif')
            ORDER BY f.asset_key`;

/** Lists keys that already own a thumbnail. 이미 썸네일을 가진 키들을 나열합니다. */
export const AZURE_THUMB_KEYS_SQL: string =
  "SELECT DISTINCT asset_key FROM asset_thumbnails";

/** Typed connection-pool configuration shape. 타입 지정된 연결 풀 설정 형태입니다. */
export interface AzurePoolSettings {
  server: string;
  port: number;
  database: string;
  user: string;
  password: string;
  connectionTimeout: number;
  requestTimeout: number;
  options: {
    encrypt: boolean;
    trustServerCertificate: boolean;
    enableArithAbort: boolean;
  };
  pool: {
    max: number;
    min: number;
    idleTimeoutMillis: number;
  };
}

/**
 * Builds the mssql connection-pool configuration for one asset config.
 * 하나의 자산 설정에 대한 mssql 연결 풀 설정을 만듭니다.
 */
export function buildAzureSqlPoolConfig(
  config: AzureConnectionSettings,
): AzurePoolSettings {
  return {
    server: config.server,
    port: config.port,
    database: config.database,
    user: config.user,
    password: config.password,
    connectionTimeout: 60000,
    requestTimeout: 300000,
    options: {
      encrypt: true,
      trustServerCertificate: true,
      enableArithAbort: true,
    },
    pool: {
      max: config.poolMax,
      min: 0,
      idleTimeoutMillis: 30000,
    },
  };
}

/**
 * Parses one loose integer setting, falling back like the legacy parser.
 * 레거시 파서처럼 폴백하며 느슨한 정수 설정 하나를 파싱합니다.
 */
export function parseIntegerSetting(value: unknown, fallback: number): number {
  const source = value || String(fallback);
  const parsed = Number.parseInt(String(source), 10);
  return Number.isNaN(parsed) ? fallback : parsed;
}