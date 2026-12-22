import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type { JsonObject } from "../../../shared/protocol/json.ts";
import { encodeScript } from "../codecs/jsonCodec.ts";
import { sqliteNow } from "../kysely/sqlHelpers.ts";
import type { SqliteDatabase } from "../kysely/type.ts";
import { asJsonObject } from "./extensionNodes.ts";
import {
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

const settingRowSchema = z.object({
  key: z.string(),
  value_json: z.string(),
});
const customStorageRowSchema = z.object({
  key: z.string(),
  value_json: z.string(),
});
const presetRowSchema = z.object({
  preset_id: z.string(),
  position: z.number(),
  name: z.string(),
  image: z.string(),
  api_type: z.string(),
  ai_model: z.string(),
  data_json: z.string(),
  content_hash: z.string(),
});
const moduleRowSchema = z.object({
  module_id: z.string(),
  position: z.number(),
  name: z.string(),
  data_json: z.string(),
});
const pluginRowSchema = z.object({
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
const pluginScriptRowSchema = z.object({
  plugin_id: z.string(),
  script: z.string(),
});
const coldArchiveRowSchema = z.object({
  id: z.string(),
  payload_json: z.string(),
});
const assetCatalogRowSchema = z.object({
  asset_key: z.string(),
  size_bytes: z.number().nullable(),
  etag: z.string().nullable(),
  updated_at: z.number(),
});
const assetCatalogStateRowSchema = z.object({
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
  const keysResult = await sql`
    SELECT key, value_json FROM settings ORDER BY key ASC
  `.execute(trx);
  for (const raw of keysResult.rows) {
    const row = settingRowSchema.parse(raw);
    await writeSettingRow(trx, row.key, parseJsonText(row.value_json));
  }
}

/**
 * Migrates one page of `bot_presets` rows from `sqlite-relational-v1`.
 * `sqlite-relational-v1`의 `bot_presets` 행 한 페이지를 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param offset - Page row offset. 페이지 행 오프셋.
 * @param startPosition - Starting dense position index. 시작 밀집 위치 인덱스.
 * @param nowIso - Timestamp string for `updated_at`. `updated_at`용 타임스탬프 문자열.
 * @returns Number of rows migrated in this page. 이 페이지에서 마이그레이션된 행 수.
 */
async function migrateSqliteV1PresetPage(
  trx: Transaction<SqliteDatabase>,
  offset: number,
  startPosition: number,
  nowIso: string,
): Promise<number> {
  const result = await sql`
    SELECT preset_id, position, name, image, api_type, ai_model, data_json, content_hash
    FROM bot_presets
    ORDER BY position ASC, preset_id ASC
    LIMIT ${PRESET_STREAM_BATCH} OFFSET ${offset}
  `.execute(trx);
  if (result.rows.length === 0) return 0;
  let densePosition = startPosition;
  const rows = result.rows.map((raw) => {
    const row = presetRowSchema.parse(raw);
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
  return result.rows.length;
}

/**
 * Migrates `bot_presets` from `sqlite-relational-v1` in bounded chunks.
 * `sqlite-relational-v1`의 `bot_presets`를 제한된 청크 단위로 마이그레이션한다.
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
  let offset = 0;
  let densePosition = 0;
  let hasMore = true;
  while (hasMore) {
    const count = await migrateSqliteV1PresetPage(
      trx,
      offset,
      densePosition,
      nowIso,
    );
    offset += count;
    densePosition += count;
    hasMore = count === PRESET_STREAM_BATCH;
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
  const result = await sql`
    SELECT module_id, position, name, data_json
    FROM modules
    ORDER BY position ASC, module_id ASC
  `.execute(trx);

  let densePosition = 0;
  for (const raw of result.rows) {
    const row = moduleRowSchema.parse(raw);
    const parsed = asJsonObject(parseJsonText(row.data_json)) ?? {};
    const payload: JsonObject = {
      ...parsed,
      id: row.module_id,
      name: typeof parsed.name === "string" ? parsed.name : row.name,
    };
    delete payload.position;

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
 * Copies `plugin_scripts` rows matching migrated plugin IDs.
 * 마이그레이션된 플러그인 ID와 일치하는 `plugin_scripts` 행을 복사한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param migratedPluginIds - Migrated plugin ID set. 마이그레이션된 플러그인 ID 집합.
 */
async function copySqliteV1PluginScripts(
  trx: Transaction<SqliteDatabase>,
  migratedPluginIds: ReadonlySet<string>,
): Promise<void> {
  if (migratedPluginIds.size === 0) return;
  const scriptResult = await sql`
    SELECT plugin_id, script FROM plugin_scripts ORDER BY plugin_id ASC
  `.execute(trx);
  for (const raw of scriptResult.rows) {
    const row = pluginScriptRowSchema.parse(raw);
    if (!migratedPluginIds.has(row.plugin_id)) continue;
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
 * Migrates `plugins` and `plugin_scripts` from `sqlite-relational-v1`.
 * `sqlite-relational-v1`의 `plugins`와 `plugin_scripts`를 마이그레이션한다.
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
  const result = await sql`
    SELECT plugin_id, position, name, display_name, api_version, plugin_version, update_url, enabled, data_json
    FROM plugins
    ORDER BY position ASC, plugin_id ASC
  `.execute(trx);

  const migratedPluginIds = new Set<string>();
  let densePosition = 0;
  for (const raw of result.rows) {
    const row = pluginRowSchema.parse(raw);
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

    const parsed = asJsonObject(parseJsonText(row.data_json)) ?? {};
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
 * Migrates one page of `plugin_custom_storage` rows from `sqlite-relational-v1`.
 * `sqlite-relational-v1`의 `plugin_custom_storage` 행 한 페이지를 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param offset - Page row offset. 페이지 행 오프셋.
 * @param nowIso - Timestamp string for `updated_at`. `updated_at`용 타임스탬프 문자열.
 * @returns Number of rows processed in this page. 이 페이지에서 처리된 행 수.
 */
async function migrateSqliteV1CustomStoragePage(
  trx: Transaction<SqliteDatabase>,
  offset: number,
  nowIso: string,
): Promise<number> {
  const result = await sql`
    SELECT key, value_json
    FROM plugin_custom_storage
    ORDER BY key ASC
    LIMIT ${GENERIC_STREAM_BATCH} OFFSET ${offset}
  `.execute(trx);
  if (result.rows.length === 0) return 0;
  const rows = result.rows.map((raw) => {
    const row = customStorageRowSchema.parse(raw);
    return {
      key: row.key,
      value: normalizeJsonText(row.value_json),
      updated_at: nowIso,
    };
  });
  await insertChunked(trx, "system.plugin_custom_storage", rows);
  return result.rows.length;
}

/**
 * Migrates `plugin_custom_storage` from `sqlite-relational-v1` in bounded chunks.
 * `sqlite-relational-v1`의 `plugin_custom_storage`를 제한된 청크 단위로 마이그레이션한다.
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
  let offset = 0;
  let hasMore = true;
  while (hasMore) {
    const count = await migrateSqliteV1CustomStoragePage(trx, offset, nowIso);
    offset += count;
    hasMore = count === GENERIC_STREAM_BATCH;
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
