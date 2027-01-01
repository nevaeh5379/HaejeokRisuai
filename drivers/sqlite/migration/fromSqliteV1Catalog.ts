import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { storedModulePayloadSchema } from "../../../shared/protocol/domain/moduleSchema.ts";
import { sqliteV1PluginDataSchema } from "./legacyV1RecordSchemas.ts";
import type { SqlRow } from "../../common/sqlDialect.ts";
import { encodeScript } from "../../postgres/jsonCodec.ts";
import { sqliteNow } from "../kysely/sqlHelpers.ts";
import type { SqliteDatabase } from "../kysely/type.ts";
import {
  CUSTOM_STORAGE_KEY_BATCH,
  GENERIC_STREAM_BATCH,
  PRESET_STREAM_BATCH,
  buildModuleValueRows,
  buildPluginValueRows,
  idRowSchema,
  insertChunked,
  migrateAuthorNoteSettings,
  migrateAuthorNotes,
  normalizeJsonText,
  parseJsonText,
  writeSettingRow,
} from "./migrationHelpers.ts";

const keyOnlyRowSchema = z.strictObject({ key: z.string() });
const moduleHeaderRowSchema = z.strictObject({
  module_id: z.string(),
  position: z.number(),
  name: z.string(),
});
const pluginHeaderRowSchema = z.strictObject({
  plugin_id: z.string(),
  position: z.number(),
  name: z.string(),
  display_name: z.string().nullable(),
  api_version: z.string().nullable(),
  plugin_version: z.string().nullable(),
  update_url: z.string().nullable(),
  enabled: z.union([z.number(), z.boolean()]),
});

const settingRowSchema = z.strictObject({
  key: z.string(),
  value_json: z.string(),
});
const customStorageRowSchema = z.strictObject({
  key: z.string(),
  value_json: z.string(),
});
const presetRowSchema = z.strictObject({
  preset_id: z.string(),
  position: z.number(),
  name: z.string(),
  image: z.string(),
  api_type: z.string(),
  ai_model: z.string(),
  data_json: z.string(),
  content_hash: z.string(),
});
const moduleRowSchema = z.strictObject({
  module_id: z.string(),
  position: z.number(),
  name: z.string(),
  data_json: z.string(),
});
const pluginRowSchema = z.strictObject({
  plugin_id: z.string(),
  position: z.number(),
  name: z.string(),
  display_name: z.string().nullable(),
  api_version: z.string().nullable(),
  plugin_version: z.string().nullable(),
  update_url: z.string().nullable(),
  enabled: z.union([z.number(), z.boolean()]),
  data_json: z.string(),
});
const pluginScriptRowSchema = z.strictObject({
  plugin_id: z.string(),
  script: z.string(),
});
const coldArchiveRowSchema = z.strictObject({
  id: z.string(),
  payload_json: z.string(),
});
const assetCatalogRowSchema = z.strictObject({
  asset_key: z.string(),
  size_bytes: z.number().nullable(),
  etag: z.string().nullable(),
  updated_at: z.number(),
});
const assetCatalogStateRowSchema = z.strictObject({
  initialized: z.union([z.number(), z.boolean()]),
  source_id: z.string().nullable(),
  synced_at: z.number().nullable(),
});

/**
 * Migrates `settings` from `sqlite-relational-v1` one key at a time.
 * `sqlite-relational-v1`의 `settings`를 키 하나씩 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param existingTables - Existing SQLite table names. 존재하는 SQLite 테이블 이름 집합.
 */
export async function migrateSqliteV1Settings(
  trx: Transaction<SqliteDatabase>,
  existingTables: ReadonlySet<string>,
): Promise<void> {
  if (!existingTables.has("settings")) return;
  // Validate expected column presence without loading row payloads into memory.
  // 행 페이로드를 메모리에 적재하지 않고 기대 컬럼 존재 여부를 먼저 검증한다.
  await sql`SELECT key, value_json FROM settings LIMIT 0`.execute(trx);
  const keysResult = await sql`
    SELECT key FROM settings ORDER BY key ASC
  `.execute(trx);
  for (const rawKey of keysResult.rows) {
    const key = keyOnlyRowSchema.parse(rawKey).key;
    const rowResult = await sql`
      SELECT key, value_json FROM settings WHERE key = ${key}
    `.execute(trx);
    const firstRow = rowResult.rows.at(0);
    if (!firstRow) continue;
    const row = settingRowSchema.parse(firstRow);
    await writeSettingRow(trx, row.key, parseJsonText(row.value_json));
  }
}

/**
 * Migrates one keyset page of `bot_presets` rows from `sqlite-relational-v1`.
 * `sqlite-relational-v1`의 `bot_presets` 행의 키셋 페이지 하나를 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param cursor - Last migrated `(position, preset_id)` keyset cursor, or `null`. 마지막 마이그레이션된 키셋 커서 또는 `null`.
 * @param startPosition - Starting dense position index. 시작 밀집 위치 인덱스.
 * @param nowIso - Timestamp string for `updated_at`. `updated_at`용 타임스탬프 문자열.
 * @returns Migrated row count and next cursor. 마이그레이션된 행 수와 다음 커서.
 */
async function migrateSqliteV1PresetPage(
  trx: Transaction<SqliteDatabase>,
  cursor: { readonly position: number; readonly presetId: string } | null,
  startPosition: number,
  nowIso: string,
): Promise<{
  readonly count: number;
  readonly lastCursor: {
    readonly position: number;
    readonly presetId: string;
  } | null;
}> {
  const result =
    cursor === null
      ? await sql`
          SELECT preset_id, position, name, image, api_type, ai_model, data_json, content_hash
          FROM bot_presets
          ORDER BY position ASC, preset_id ASC
          LIMIT ${PRESET_STREAM_BATCH}
        `.execute(trx)
      : await sql`
          SELECT preset_id, position, name, image, api_type, ai_model, data_json, content_hash
          FROM bot_presets
          WHERE (position > ${cursor.position})
             OR (position = ${cursor.position} AND preset_id > ${cursor.presetId})
          ORDER BY position ASC, preset_id ASC
          LIMIT ${PRESET_STREAM_BATCH}
        `.execute(trx);
  if (result.rows.length === 0) return { count: 0, lastCursor: cursor };
  let densePosition = startPosition;
  let lastCursor: { position: number; presetId: string } | null = cursor;
  const rows = result.rows.map((raw) => {
    const row = presetRowSchema.parse(raw);
    lastCursor = { position: row.position, presetId: row.preset_id };
    return {
      preset_id: row.preset_id,
      position: densePosition++,
      name: row.name,
      image: row.image,
      api_type: row.api_type,
      ai_model: row.ai_model,
      data: normalizeJsonText(row.data_json),
      content_hash: row.content_hash,
      updated_at: nowIso,
    };
  });
  await insertChunked(trx, "system.bot_presets", rows);
  return { count: result.rows.length, lastCursor };
}

/**
 * Migrates `bot_presets` from `sqlite-relational-v1` in bounded keyset chunks.
 * `sqlite-relational-v1`의 `bot_presets`를 제한된 키셋 청크 단위로 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param existingTables - Existing SQLite table names. 존재하는 SQLite 테이블 이름 집합.
 */
export async function migrateSqliteV1BotPresets(
  trx: Transaction<SqliteDatabase>,
  existingTables: ReadonlySet<string>,
): Promise<void> {
  if (!existingTables.has("bot_presets")) return;
  const nowIso = new Date().toISOString();
  let cursor: { readonly position: number; readonly presetId: string } | null =
    null;
  let densePosition = 0;
  let hasMore = true;
  while (hasMore) {
    const page = await migrateSqliteV1PresetPage(
      trx,
      cursor,
      densePosition,
      nowIso,
    );
    cursor = page.lastCursor;
    densePosition += page.count;
    hasMore = page.count === PRESET_STREAM_BATCH;
  }
}

/**
 * Migrates `modules` from `sqlite-relational-v1` one module at a time.
 * `sqlite-relational-v1`의 `modules`를 모듈 하나씩 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param existingTables - Existing SQLite table names. 존재하는 SQLite 테이블 이름 집합.
 */
export async function migrateSqliteV1Modules(
  trx: Transaction<SqliteDatabase>,
  existingTables: ReadonlySet<string>,
): Promise<void> {
  if (!existingTables.has("modules")) return;
  const headersResult = await sql`
    SELECT module_id, position, name
    FROM modules
    ORDER BY position ASC, module_id ASC
  `.execute(trx);

  let densePosition = 0;
  for (const rawHeader of headersResult.rows) {
    const header = moduleHeaderRowSchema.parse(rawHeader);
    const rowResult = await sql`
      SELECT module_id, position, name, data_json
      FROM modules
      WHERE module_id = ${header.module_id}
    `.execute(trx);
    const firstRow = rowResult.rows.at(0);
    if (!firstRow) continue;
    const row = moduleRowSchema.parse(firstRow);
    const parsedResult = storedModulePayloadSchema.safeParse(
      parseJsonText(row.data_json),
    );
    const parsed = parsedResult.success ? parsedResult.data : {};
    const payload: SqlRow = Object.fromEntries(
      Object.entries({
        ...parsed,
        id: row.module_id,
        name: parsed.name ?? row.name,
      }).filter(([key]) => key !== "position"),
    );

    await trx
      .insertInto("system.module_records")
      .values({
        module_id: row.module_id,
        position: densePosition++,
        updated_at: sqliteNow(),
      })
      .execute();

    await insertChunked(
      trx,
      "system.module_values",
      buildModuleValueRows(row.module_id, payload),
    );
  }
}

/**
 * Copies `plugin_scripts` rows matching migrated plugin IDs one script at a time.
 * 마이그레이션된 플러그인 ID와 일치하는 `plugin_scripts` 행을 하나씩 복사한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param migratedPluginIds - Migrated plugin ID set. 마이그레이션된 플러그인 ID 집합.
 */
async function copySqliteV1PluginScripts(
  trx: Transaction<SqliteDatabase>,
  migratedPluginIds: ReadonlySet<string>,
): Promise<void> {
  if (migratedPluginIds.size === 0) return;
  for (const pluginId of migratedPluginIds) {
    const scriptResult = await sql`
      SELECT plugin_id, script FROM plugin_scripts WHERE plugin_id = ${pluginId}
    `.execute(trx);
    const firstRow = scriptResult.rows.at(0);
    if (!firstRow) continue;
    const row = pluginScriptRowSchema.parse(firstRow);
    await trx
      .insertInto("system.plugin_scripts")
      .values({
        plugin_id: row.plugin_id,
        script: encodeScript(row.script),
        updated_at: sqliteNow(),
      })
      .execute();
  }
}

/**
 * Migrates `plugins` and `plugin_scripts` from `sqlite-relational-v1` one plugin at a time.
 * `sqlite-relational-v1`의 `plugins`와 `plugin_scripts`를 플러그인 하나씩 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param existingTables - Existing SQLite table names. 존재하는 SQLite 테이블 이름 집합.
 */
export async function migrateSqliteV1Plugins(
  trx: Transaction<SqliteDatabase>,
  existingTables: ReadonlySet<string>,
): Promise<void> {
  if (!existingTables.has("plugins")) return;
  const hasScripts = existingTables.has("plugin_scripts");
  const headersResult = await sql`
    SELECT plugin_id, position, name, display_name, api_version, plugin_version, update_url, enabled
    FROM plugins
    ORDER BY position ASC, plugin_id ASC
  `.execute(trx);

  const migratedPluginIds = new Set<string>();
  let densePosition = 0;
  for (const rawHeader of headersResult.rows) {
    const header = pluginHeaderRowSchema.parse(rawHeader);
    const rowResult = await sql`
      SELECT plugin_id, position, name, display_name, api_version, plugin_version, update_url, enabled, data_json
      FROM plugins
      WHERE plugin_id = ${header.plugin_id}
    `.execute(trx);
    const firstRow = rowResult.rows.at(0);
    if (!firstRow) continue;
    const row = pluginRowSchema.parse(firstRow);
    await trx
      .insertInto("system.plugin_records")
      .values({
        plugin_id: row.plugin_id,
        position: densePosition++,
        name: row.name,
        display_name: row.display_name,
        api_version: row.api_version,
        plugin_version: row.plugin_version,
        update_url: row.update_url,
        enabled: Boolean(row.enabled),
        updated_at: sqliteNow(),
      })
      .execute();

    const parsedResult = sqliteV1PluginDataSchema.safeParse(
      parseJsonText(row.data_json),
    );
    const parsed: SqlRow = parsedResult.success ? parsedResult.data : {};
    await insertChunked(
      trx,
      "system.plugin_values",
      buildPluginValueRows(row.plugin_id, parsed),
    );
    migratedPluginIds.add(row.plugin_id);
  }

  if (hasScripts) await copySqliteV1PluginScripts(trx, migratedPluginIds);
}

/**
 * Migrates one keyset page of `plugin_custom_storage` rows from
 * `sqlite-relational-v1`, fetching and inserting one value at a time.
 * `sqlite-relational-v1`의 `plugin_custom_storage` 행의 키셋 페이지 하나를
 * 값을 키 하나씩 조회·삽입하며 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param lastKey - Last migrated keyset cursor, or `null`. 마지막 마이그레이션된 키 또는 `null`.
 * @param nowIso - Timestamp string for `updated_at`. `updated_at`용 타임스탬프 문자열.
 * @returns Key count processed and next cursor. 처리된 키 수와 다음 커서.
 */
async function migrateSqliteV1CustomStoragePage(
  trx: Transaction<SqliteDatabase>,
  lastKey: string | null,
  nowIso: string,
): Promise<{ readonly count: number; readonly lastKey: string | null }> {
  const keysResult =
    lastKey === null
      ? await sql`
          SELECT key
          FROM plugin_custom_storage
          ORDER BY key ASC
          LIMIT ${CUSTOM_STORAGE_KEY_BATCH}
        `.execute(trx)
      : await sql`
          SELECT key
          FROM plugin_custom_storage
          WHERE key > ${lastKey}
          ORDER BY key ASC
          LIMIT ${CUSTOM_STORAGE_KEY_BATCH}
        `.execute(trx);
  if (keysResult.rows.length === 0) return { count: 0, lastKey };

  let cursor = lastKey;
  for (const rawKey of keysResult.rows) {
    const key = keyOnlyRowSchema.parse(rawKey).key;
    cursor = key;
    const rowResult = await sql`
      SELECT key, value_json FROM plugin_custom_storage WHERE key = ${key}
    `.execute(trx);
    const firstRow = rowResult.rows.at(0);
    if (!firstRow) continue;
    const row = customStorageRowSchema.parse(firstRow);
    await trx
      .insertInto("system.plugin_custom_storage")
      .values({
        key: row.key,
        value: normalizeJsonText(row.value_json),
        updated_at: nowIso,
      })
      .execute();
  }
  return { count: keysResult.rows.length, lastKey: cursor };
}

/**
 * Migrates `plugin_custom_storage` from `sqlite-relational-v1` in bounded keyset chunks.
 * `sqlite-relational-v1`의 `plugin_custom_storage`를 제한된 키셋 청크 단위로 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param existingTables - Existing SQLite table names. 존재하는 SQLite 테이블 이름 집합.
 */
async function migrateSqliteV1CustomStorage(
  trx: Transaction<SqliteDatabase>,
  existingTables: ReadonlySet<string>,
): Promise<void> {
  if (!existingTables.has("plugin_custom_storage")) return;
  const nowIso = new Date().toISOString();
  let lastKey: string | null = null;
  let hasMore = true;
  while (hasMore) {
    const page = await migrateSqliteV1CustomStoragePage(trx, lastKey, nowIso);
    lastKey = page.lastKey;
    hasMore = page.count === CUSTOM_STORAGE_KEY_BATCH;
  }
}

/**
 * Migrates one page of `asset_catalog` rows from `sqlite-relational-v1`.
 * `sqlite-relational-v1`의 `asset_catalog` 행 한 페이지를 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param offset - Page row offset. 페이지 행 오프셋.
 * @returns Number of rows processed in this page. 이 페이지에서 처리된 행 수.
 */
async function migrateSqliteV1AssetCatalogPage(
  trx: Transaction<SqliteDatabase>,
  offset: number,
): Promise<number> {
  const result = await sql`
    SELECT asset_key, size_bytes, etag, updated_at
    FROM asset_catalog
    ORDER BY asset_key ASC
    LIMIT ${GENERIC_STREAM_BATCH} OFFSET ${offset}
  `.execute(trx);
  if (result.rows.length === 0) return 0;
  const rows = result.rows.map((raw) => {
    const row = assetCatalogRowSchema.parse(raw);
    return {
      asset_key: row.asset_key,
      size_bytes: row.size_bytes,
      etag: row.etag,
      updated_at: new Date(row.updated_at).toISOString(),
    };
  });
  await insertChunked(trx, "system.asset_catalog", rows);
  return result.rows.length;
}

/**
 * Migrates `asset_catalog` from `sqlite-relational-v1` in bounded chunks.
 * `sqlite-relational-v1`의 `asset_catalog`를 제한된 청크 단위로 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param existingTables - Existing SQLite table names. 존재하는 SQLite 테이블 이름 집합.
 */
async function migrateSqliteV1AssetCatalog(
  trx: Transaction<SqliteDatabase>,
  existingTables: ReadonlySet<string>,
): Promise<void> {
  if (!existingTables.has("asset_catalog")) return;
  let offset = 0;
  let hasMore = true;
  while (hasMore) {
    const count = await migrateSqliteV1AssetCatalogPage(trx, offset);
    offset += count;
    hasMore = count === GENERIC_STREAM_BATCH;
  }
}

/**
 * Migrates the singleton `asset_catalog_state` row from `sqlite-relational-v1`.
 * `sqlite-relational-v1`의 `asset_catalog_state` 단일 행을 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param existingTables - Existing SQLite table names. 존재하는 SQLite 테이블 이름 집합.
 */
async function migrateSqliteV1AssetCatalogState(
  trx: Transaction<SqliteDatabase>,
  existingTables: ReadonlySet<string>,
): Promise<void> {
  if (!existingTables.has("asset_catalog_state")) return;
  const result = await sql`
    SELECT initialized, source_id, synced_at
    FROM asset_catalog_state
    WHERE singleton = 1
  `.execute(trx);
  const firstRow = result.rows.at(0);
  if (!firstRow) return;
  const row = assetCatalogStateRowSchema.parse(firstRow);
  const syncedAt = row.synced_at === null ? null : new Date(row.synced_at);
  await trx
    .insertInto("system.asset_catalog_state")
    .values({
      singleton: true,
      initialized: Boolean(row.initialized),
      source_id: row.source_id,
      synced_at: syncedAt,
    })
    .onConflict((oc) =>
      oc.column("singleton").doUpdateSet({
        initialized: Boolean(row.initialized),
        source_id: row.source_id,
        synced_at: syncedAt,
      }),
    )
    .execute();
}

/**
 * Migrates `plugin_custom_storage`, `global_author_notes`,
 * `global_author_note_settings`, `asset_catalog`, and `asset_catalog_state`.
 * `plugin_custom_storage`, `global_author_notes`, `global_author_note_settings`,
 * `asset_catalog`, `asset_catalog_state`를 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param existingTables - Existing SQLite table names. 존재하는 SQLite 테이블 이름 집합.
 */
export async function migrateSqliteV1AuxiliarySystemTables(
  trx: Transaction<SqliteDatabase>,
  existingTables: ReadonlySet<string>,
): Promise<void> {
  await migrateSqliteV1CustomStorage(trx, existingTables);
  await migrateAuthorNotes(trx, existingTables);
  await migrateAuthorNoteSettings(trx, existingTables);
  await migrateSqliteV1AssetCatalog(trx, existingTables);
  await migrateSqliteV1AssetCatalogState(trx, existingTables);
}

/**
 * Migrates `cold_archives` from `sqlite-relational-v1` one archive at a time.
 * `sqlite-relational-v1`의 `cold_archives`를 아카이브 하나씩 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param existingTables - Existing SQLite table names. 존재하는 SQLite 테이블 이름 집합.
 */
export async function migrateSqliteV1ColdArchives(
  trx: Transaction<SqliteDatabase>,
  existingTables: ReadonlySet<string>,
): Promise<void> {
  if (!existingTables.has("cold_archives")) return;
  const idsResult = await sql`
    SELECT id FROM cold_archives ORDER BY id ASC
  `.execute(trx);

  for (const rawId of idsResult.rows) {
    const id = idRowSchema.parse(rawId).id;
    const rowResult = await sql`
      SELECT id, payload_json FROM cold_archives WHERE id = ${id}
    `.execute(trx);
    const firstRow = rowResult.rows.at(0);
    if (!firstRow) continue;
    const archive = coldArchiveRowSchema.parse(firstRow);

    await trx
      .insertInto("cold.archives")
      .values({
        id: archive.id,
        kind: "legacy",
        revision: 1,
        created_at: sqliteNow(),
        updated_at: sqliteNow(),
      })
      .execute();

    await trx
      .insertInto("cold.archive_attributes")
      .values({
        archive_id: archive.id,
        key: "legacy",
        value: normalizeJsonText(archive.payload_json),
      })
      .execute();
  }
}
