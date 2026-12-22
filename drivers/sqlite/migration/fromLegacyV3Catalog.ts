import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type { JsonValue } from "../../../shared/protocol/json.ts";
import { parseJsonValue } from "../../../shared/protocol/jsonValue.ts";
import { encodeJsonValue, encodeScript } from "../codecs/jsonCodec.ts";
import { decodeUtf16LeBase64 } from "../kysely/binaryEncoding.ts";
import { sqliteNow } from "../kysely/sqlHelpers.ts";
import type { SqliteDatabase } from "../kysely/type.ts";
import {
  asJsonObject,
  decodeExtensionNodes,
  extensionNodeRowSchema,
  mergeExtensionObject,
  type ExtensionNodeRow,
} from "./extensionNodes.ts";
import {
  GENERIC_STREAM_BATCH,
  PRESET_STREAM_BATCH,
  buildModuleValueRows,
  buildPluginValueRows,
  insertChunked,
  migrateAuthorNoteSettings,
  migrateAuthorNotes,
  normalizeJsonText,
  writeSettingRow,
} from "./migrationHelpers.ts";

const settingRowSchema = z.object({
  key: z.string(),
  value_type: z.enum([
    "null",
    "undefined",
    "boolean",
    "number",
    "string",
    "array",
    "object",
  ]),
  text_value: z.string().nullable(),
  encoded_text_value: z.string().nullable(),
  number_value: z.number().nullable(),
  boolean_value: z.union([z.number(), z.boolean()]).nullable(),
});
const presetRowSchema = z.object({
  preset_id: z.string(),
  position: z.number(),
  name: z.string(),
  image: z.string(),
  api_type: z.string(),
  ai_model: z.string(),
  data: z.unknown(),
  content_hash: z.string(),
});
const moduleIdRowSchema = z.object({
  module_id: z.string(),
  position: z.number(),
});
const pluginRecordRowSchema = z.object({
  plugin_id: z.string(),
  position: z.number(),
  name: z.string(),
  display_name: z.string().nullable(),
  api_version: z.string().nullable(),
  plugin_version: z.string().nullable(),
  update_url: z.string().nullable(),
  enabled: z.union([z.number(), z.boolean()]),
});
const pluginScriptRowSchema = z.object({ script: z.string() });
const customStorageRowSchema = z.object({ key: z.string(), value: z.unknown() });
const coldArchiveRowSchema = z.object({
  archive_id: z.string(),
  archive_kind: z.string(),
});

/**
 * Decodes a scalar legacy v3 `system_settings` row.
 * 레거시 v3 `system_settings` 스칼라 행을 디코딩한다.
 *
 * @param row - Validated legacy setting row. 검증된 레거시 설정 행.
 * @returns Decoded scalar value, or `undefined` to skip. 디코딩된 스칼라 값 또는 건너뛸 경우 `undefined`.
 */
function decodeScalarSetting(
  row: z.infer<typeof settingRowSchema>,
): JsonValue | undefined {
  if (row.value_type === "undefined") return undefined;
  if (row.value_type === "null") return null;
  if (row.value_type === "boolean") return Boolean(row.boolean_value);
  if (row.value_type === "number") {
    return row.number_value !== null && Number.isFinite(row.number_value)
      ? row.number_value
      : null;
  }
  if (row.encoded_text_value !== null) {
    return decodeUtf16LeBase64(row.encoded_text_value);
  }
  return row.text_value ?? "";
}

/**
 * Reconstructs one legacy v3 `system_settings` row and its extension nodes.
 * 레거시 v3 `system_settings` 행 하나와 해당 확장 노드를 복원한다.
 *
 * @param row - Validated legacy setting row. 검증된 레거시 설정 행.
 * @param nodes - Extension node rows belonging to that setting key. 해당 설정 키의 확장 노드 행 목록.
 * @returns Decoded JSON value, or `undefined` to skip. 디코딩된 JSON 값 또는 건너뛸 경우 `undefined`.
 */
function decodeLegacySetting(
  row: z.infer<typeof settingRowSchema>,
  nodes: readonly ExtensionNodeRow[],
): JsonValue | undefined {
  if (row.value_type === "array") {
    const decoded = decodeExtensionNodes(nodes);
    return Array.isArray(decoded) ? decoded : [];
  }
  if (row.value_type === "object") {
    return asJsonObject(decodeExtensionNodes(nodes)) ?? {};
  }
  return decodeScalarSetting(row);
}

/**
 * Migrates legacy `system_settings` and `setting_extension_nodes` one key at a time.
 * 레거시 `system_settings`와 `setting_extension_nodes`를 키 하나씩 스트리밍 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param existingTables - Existing SQLite table names. 존재하는 SQLite 테이블 이름 집합.
 */
export async function migrateLegacyV3Settings(
  trx: Transaction<SqliteDatabase>,
  existingTables: ReadonlySet<string>,
): Promise<void> {
  if (!existingTables.has("system_settings")) return;
  const hasNodes = existingTables.has("setting_extension_nodes");
  const keysResult = await sql`
    SELECT key, value_type, text_value, encoded_text_value, number_value, boolean_value
    FROM system_settings
    ORDER BY key ASC
  `.execute(trx);

  for (const rawRow of keysResult.rows) {
    const row = settingRowSchema.parse(rawRow);
    let nodes: ExtensionNodeRow[] = [];
    if (hasNodes && (row.value_type === "array" || row.value_type === "object")) {
      const nodeResult = await sql`
        SELECT node_id, parent_node_id, node_order, object_key, object_key_encoded, value_type, text_value, encoded_text_value, number_value, boolean_value
        FROM setting_extension_nodes
        WHERE setting_key = ${row.key}
        ORDER BY node_id ASC
      `.execute(trx);
      nodes = nodeResult.rows.map((n) => extensionNodeRowSchema.parse(n));
    }
    await writeSettingRow(trx, row.key, decodeLegacySetting(row, nodes));
  }
}

/**
 * Migrates one page of legacy `bot_presets` rows.
 * 레거시 `bot_presets` 행 한 페이지를 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param offset - Page row offset. 페이지 행 오프셋.
 * @param startPosition - Starting dense position index. 시작 밀집 위치 인덱스.
 * @param nowIso - Timestamp string for `updated_at`. `updated_at`용 타임스탬프 문자열.
 * @returns Number of rows migrated in this page. 이 페이지에서 마이그레이션된 행 수.
 */
async function migrateLegacyV3PresetPage(
  trx: Transaction<SqliteDatabase>,
  offset: number,
  startPosition: number,
  nowIso: string,
): Promise<number> {
  const result = await sql`
    SELECT preset_id, position, name, image, api_type, ai_model, data, content_hash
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
      data: normalizeJsonText(
        typeof row.data === "string" ? row.data : JSON.stringify(row.data),
      ),
      content_hash: row.content_hash,
      updated_at: nowIso,
    };
  });
  await insertChunked(trx, "system.bot_presets", rows);
  return result.rows.length;
}

/**
 * Migrates legacy `bot_presets` in bounded chunks.
 * 레거시 `bot_presets`를 제한된 청크 단위로 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param existingTables - Existing SQLite table names. 존재하는 SQLite 테이블 이름 집합.
 */
export async function migrateLegacyV3BotPresets(
  trx: Transaction<SqliteDatabase>,
  existingTables: ReadonlySet<string>,
): Promise<void> {
  if (!existingTables.has("bot_presets")) return;
  const nowIso = new Date().toISOString();
  let offset = 0;
  let densePosition = 0;
  let hasMore = true;
  while (hasMore) {
    const count = await migrateLegacyV3PresetPage(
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
 * Migrates legacy `module_records` and `module_extension_nodes` one module at a time.
 * 레거시 `module_records`와 `module_extension_nodes`를 모듈 하나씩 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param existingTables - Existing SQLite table names. 존재하는 SQLite 테이블 이름 집합.
 */
export async function migrateLegacyV3Modules(
  trx: Transaction<SqliteDatabase>,
  existingTables: ReadonlySet<string>,
): Promise<void> {
  if (!existingTables.has("module_records")) return;
  const hasNodes = existingTables.has("module_extension_nodes");
  const recordsResult = await sql`
    SELECT module_id, position
    FROM module_records
    ORDER BY position ASC, module_id ASC
  `.execute(trx);

  let densePosition = 0;
  for (const raw of recordsResult.rows) {
    const record = moduleIdRowSchema.parse(raw);
    let nodes: ExtensionNodeRow[] = [];
    if (hasNodes) {
      const nodeResult = await sql`
        SELECT node_id, parent_node_id, node_order, object_key, object_key_encoded, value_type, text_value, encoded_text_value, number_value, boolean_value
        FROM module_extension_nodes
        WHERE module_id = ${record.module_id}
        ORDER BY node_id ASC
      `.execute(trx);
      nodes = nodeResult.rows.map((n) => extensionNodeRowSchema.parse(n));
    }
    const payload = mergeExtensionObject({ id: record.module_id }, nodes);
    delete payload.position;

    await trx
      .insertInto("system.module_records")
      .values({
        module_id: record.module_id,
        position: densePosition++,
        updated_at: sqliteNow(),
      })
      .execute();

    await insertChunked(
      trx,
      "system.module_values",
      buildModuleValueRows(record.module_id, payload),
    );
  }
}

/**
 * Copies one plugin's script row if present in legacy `plugin_scripts`.
 * 레거시 `plugin_scripts`에 스크립트 행이 있으면 복사한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param pluginId - Plugin identifier. 플러그인 식별자.
 */
async function copyLegacyV3PluginScript(
  trx: Transaction<SqliteDatabase>,
  pluginId: string,
): Promise<void> {
  const scriptResult = await sql`
    SELECT script FROM plugin_scripts WHERE plugin_id = ${pluginId}
  `.execute(trx);
  const firstRow = scriptResult.rows.at(0);
  if (!firstRow) return;
  const scriptRow = pluginScriptRowSchema.parse(firstRow);
  await trx
    .insertInto("system.plugin_scripts")
    .values({
      plugin_id: pluginId,
      script: encodeScript(scriptRow.script),
      updated_at: sqliteNow(),
    })
    .execute();
}

/**
 * Loads legacy `plugin_extension_nodes` for one plugin.
 * 단일 플러그인의 레거시 `plugin_extension_nodes`를 조회한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param pluginId - Plugin identifier. 플러그인 식별자.
 * @returns Validated extension node rows. 검증된 확장 노드 행 배열.
 */
async function loadPluginExtensionNodes(
  trx: Transaction<SqliteDatabase>,
  pluginId: string,
): Promise<ExtensionNodeRow[]> {
  const nodeResult = await sql`
    SELECT node_id, parent_node_id, node_order, object_key, object_key_encoded, value_type, text_value, encoded_text_value, number_value, boolean_value
    FROM plugin_extension_nodes
    WHERE plugin_id = ${pluginId}
    ORDER BY node_id ASC
  `.execute(trx);
  return nodeResult.rows.map((n) => extensionNodeRowSchema.parse(n));
}

/**
 * Migrates legacy `plugin_records`, `plugin_scripts`, and `plugin_extension_nodes`
 * one plugin at a time.
 * 레거시 `plugin_records`, `plugin_scripts`, `plugin_extension_nodes`를 플러그인 하나씩 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param existingTables - Existing SQLite table names. 존재하는 SQLite 테이블 이름 집합.
 */
export async function migrateLegacyV3Plugins(
  trx: Transaction<SqliteDatabase>,
  existingTables: ReadonlySet<string>,
): Promise<void> {
  if (!existingTables.has("plugin_records")) return;
  const hasScripts = existingTables.has("plugin_scripts");
  const hasNodes = existingTables.has("plugin_extension_nodes");
  const recordsResult = await sql`
    SELECT plugin_id, position, name, display_name, api_version, plugin_version, update_url, enabled
    FROM plugin_records
    ORDER BY position ASC, plugin_id ASC
  `.execute(trx);

  let densePosition = 0;
  for (const raw of recordsResult.rows) {
    const record = pluginRecordRowSchema.parse(raw);
    await trx
      .insertInto("system.plugin_records")
      .values({
        plugin_id: record.plugin_id,
        position: densePosition++,
        name: record.name,
        display_name: record.display_name,
        api_version: record.api_version,
        plugin_version: record.plugin_version,
        update_url: record.update_url,
        enabled: Boolean(record.enabled),
        updated_at: sqliteNow(),
      })
      .execute();

    if (hasScripts) await copyLegacyV3PluginScript(trx, record.plugin_id);
    const nodes = hasNodes
      ? await loadPluginExtensionNodes(trx, record.plugin_id)
      : [];
    const decoded = asJsonObject(decodeExtensionNodes(nodes)) ?? {};
    await insertChunked(
      trx,
      "system.plugin_values",
      buildPluginValueRows(record.plugin_id, decoded),
    );
  }
}

/**
 * Migrates one page of legacy `plugin_custom_storage` rows.
 * 레거시 `plugin_custom_storage` 행 한 페이지를 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param offset - Page row offset. 페이지 행 오프셋.
 * @param nowIso - Timestamp string for `updated_at`. `updated_at`용 타임스탬프 문자열.
 * @returns Number of rows processed in this page. 이 페이지에서 처리된 행 수.
 */
async function migrateLegacyV3CustomStoragePage(
  trx: Transaction<SqliteDatabase>,
  offset: number,
  nowIso: string,
): Promise<number> {
  const result = await sql`
    SELECT key, value
    FROM plugin_custom_storage
    ORDER BY key ASC
    LIMIT ${GENERIC_STREAM_BATCH} OFFSET ${offset}
  `.execute(trx);
  if (result.rows.length === 0) return 0;
  const rows = result.rows.map((raw) => {
    const row = customStorageRowSchema.parse(raw);
    return {
      key: row.key,
      value: normalizeJsonText(
        typeof row.value === "string" ? row.value : JSON.stringify(row.value),
      ),
      updated_at: nowIso,
    };
  });
  await insertChunked(trx, "system.plugin_custom_storage", rows);
  return result.rows.length;
}

/**
 * Migrates legacy `plugin_custom_storage`, `global_author_notes`, and
 * `global_author_note_settings` in small chunks.
 * 레거시 `plugin_custom_storage`, `global_author_notes`, `global_author_note_settings`를 소규모 청크로 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param existingTables - Existing SQLite table names. 존재하는 SQLite 테이블 이름 집합.
 */
export async function migrateLegacyV3AuxiliarySystemTables(
  trx: Transaction<SqliteDatabase>,
  existingTables: ReadonlySet<string>,
): Promise<void> {
  if (existingTables.has("plugin_custom_storage")) {
    const nowIso = new Date().toISOString();
    let offset = 0;
    let hasMore = true;
    while (hasMore) {
      const count = await migrateLegacyV3CustomStoragePage(trx, offset, nowIso);
      offset += count;
      hasMore = count === GENERIC_STREAM_BATCH;
    }
  }
  await migrateAuthorNotes(trx, existingTables);
  await migrateAuthorNoteSettings(trx, existingTables);
}

/**
 * Normalizes a legacy cold archive kind to the destination CHECK constraint.
 * 레거시 콜드 아카이브 종류를 대상 테이블 CHECK 제약에 맞게 정규화한다.
 *
 * @param kind - Legacy archive kind string. 레거시 아카이브 종류 문자열.
 * @returns Destination archive kind. 대상 아카이브 종류.
 */
function normalizeColdKind(kind: string): "character" | "chat" | "legacy" {
  if (kind === "character") return "character";
  if (kind === "chat") return "chat";
  return "legacy";
}

/**
 * Migrates legacy `cold_archives` and `cold_extension_nodes` one archive at a time.
 * 레거시 `cold_archives`와 `cold_extension_nodes`를 아카이브 하나씩 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param existingTables - Existing SQLite table names. 존재하는 SQLite 테이블 이름 집합.
 */
export async function migrateLegacyV3ColdArchives(
  trx: Transaction<SqliteDatabase>,
  existingTables: ReadonlySet<string>,
): Promise<void> {
  if (!existingTables.has("cold_archives")) return;
  const hasNodes = existingTables.has("cold_extension_nodes");
  const idsResult = await sql`
    SELECT archive_id, archive_kind FROM cold_archives ORDER BY archive_id ASC
  `.execute(trx);

  for (const raw of idsResult.rows) {
    const archive = coldArchiveRowSchema.parse(raw);
    let nodes: ExtensionNodeRow[] = [];
    if (hasNodes) {
      const nodeResult = await sql`
        SELECT node_id, parent_node_id, node_order, object_key, object_key_encoded, value_type, text_value, encoded_text_value, number_value, boolean_value
        FROM cold_extension_nodes
        WHERE archive_id = ${archive.archive_id}
        ORDER BY node_id ASC
      `.execute(trx);
      nodes = nodeResult.rows.map((n) => extensionNodeRowSchema.parse(n));
    }
    const payload = parseJsonValue(decodeExtensionNodes(nodes)) ?? null;

    await trx
      .insertInto("cold.archives")
      .values({
        id: archive.archive_id,
        kind: normalizeColdKind(archive.archive_kind),
        revision: 1,
        created_at: sqliteNow(),
        updated_at: sqliteNow(),
      })
      .execute();

    await trx
      .insertInto("cold.archive_attributes")
      .values({
        archive_id: archive.archive_id,
        key: "legacy",
        value: JSON.stringify(encodeJsonValue(payload)),
      })
      .execute();
  }
}
