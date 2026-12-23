import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type { JsonObject, JsonValue } from "../../../shared/protocol/json.ts";
import { parseJsonValue } from "../../../shared/protocol/jsonValue.ts";
import { encodeJsonValue, encodeScript } from "../codecs/jsonCodec.ts";
import { decodeUtf16LeBase64 } from "../kysely/binaryEncoding.ts";
import { sqliteNow } from "../kysely/sqlHelpers.ts";
import type { SqliteDatabase } from "../kysely/type.ts";
import {
  legacyBooleanSchema,
  legacyNullableBooleanSchema,
  legacyNullableNumberSchema,
  legacyNullableStringSchema,
  legacyNumberSchema,
  legacyStringSchema,
} from "./legacyColumnSchemas.ts";
import {
  asJsonObject,
  loadExtensionNodesStreamed,
} from "./extensionNodes.ts";
import {
  CUSTOM_STORAGE_KEY_BATCH,
  PRESET_STREAM_BATCH,
  buildModuleValueRows,
  buildPluginValueRows,
  insertChunked,
  migrateAuthorNoteSettings,
  migrateAuthorNotes,
  normalizeJsonText,
  writeSettingRow,
} from "./migrationHelpers.ts";

const settingKeyRowSchema = z.object({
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
});
const keyOnlyRowSchema = z.object({ key: z.string() });
const eligibleFlagRowSchema = z.object({
  eligible: z.union([z.number(), z.boolean()]),
});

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
  text_value: legacyNullableStringSchema,
  encoded_text_value: legacyNullableStringSchema,
  number_value: legacyNullableNumberSchema,
  boolean_value: legacyNullableBooleanSchema,
});
const presetRowSchema = z.object({
  preset_id: z.string(),
  position: legacyNumberSchema,
  name: legacyStringSchema,
  image: legacyStringSchema,
  api_type: legacyStringSchema,
  ai_model: legacyStringSchema,
  data: z.unknown(),
  content_hash: legacyStringSchema,
});
const moduleIdRowSchema = z.object({
  module_id: z.string(),
  position: legacyNumberSchema,
});
const pluginRecordRowSchema = z.object({
  plugin_id: z.string(),
  position: legacyNumberSchema,
  name: legacyStringSchema,
  display_name: legacyNullableStringSchema,
  api_version: legacyNullableStringSchema,
  plugin_version: legacyNullableStringSchema,
  update_url: legacyNullableStringSchema,
  enabled: legacyBooleanSchema,
});
const pluginScriptRowSchema = z.object({ script: legacyStringSchema });
const customStorageRowSchema = z.object({ key: z.string(), value: z.unknown() });
const coldArchiveRowSchema = z.object({
  archive_id: z.string(),
  archive_kind: legacyStringSchema,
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
 * Checks whether a legacy `setting_extension_nodes` tree can be copied directly
 * into `system__setting_values` inside SQLite without round-tripping through V8.
 * 레거시 `setting_extension_nodes` 트리를 V8을 거치지 않고 SQLite 내부에서
 * `system__setting_values`로 직접 복사할 수 있는지 검사한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param key - Setting key. 설정 키.
 * @param valueType - Expected root container type. 기대하는 루트 컨테이너 타입.
 * @returns `true` when direct SQL migration is lossless and constraint-safe. 직접 SQL 마이그레이션이 무손실이며 제약 조건에 안전하면 `true`.
 */
async function canDirectMigrateSettingNodes(
  trx: Transaction<SqliteDatabase>,
  key: string,
  valueType: "array" | "object",
): Promise<boolean> {
  const result = await sql`
    SELECT CASE WHEN
      EXISTS (
        SELECT 1 FROM setting_extension_nodes
        WHERE setting_key = ${key} AND node_id = 0 AND parent_node_id IS NULL AND value_type = ${valueType}
      )
      AND NOT EXISTS (
        SELECT 1 FROM setting_extension_nodes
        WHERE setting_key = ${key} AND value_type = 'undefined'
      )
      AND NOT EXISTS (
        SELECT 1 FROM setting_extension_nodes
        WHERE setting_key = ${key} AND (
          instr(COALESCE(text_value, ''), char(0)) > 0
          OR instr(COALESCE(object_key, ''), char(0)) > 0
        )
      )
      AND NOT EXISTS (
        SELECT 1 FROM setting_extension_nodes AS n
        WHERE n.setting_key = ${key} AND n.node_id <> 0 AND (
          n.parent_node_id IS NULL
          OR NOT EXISTS (
            SELECT 1 FROM setting_extension_nodes AS p
            WHERE p.setting_key = n.setting_key
              AND p.node_id = n.parent_node_id
              AND p.value_type IN ('array', 'object')
          )
        )
      )
      AND NOT EXISTS (
        SELECT 1
        FROM setting_extension_nodes AS p
        JOIN setting_extension_nodes AS c
          ON c.setting_key = p.setting_key AND c.parent_node_id = p.node_id
        WHERE p.setting_key = ${key} AND p.value_type = 'array'
        GROUP BY p.node_id
        HAVING MIN(c.node_order) <> 0
          OR MAX(c.node_order) <> COUNT(*) - 1
          OR COUNT(DISTINCT c.node_order) <> COUNT(*)
      )
      AND NOT EXISTS (
        SELECT 1
        FROM setting_extension_nodes AS p
        JOIN setting_extension_nodes AS c
          ON c.setting_key = p.setting_key AND c.parent_node_id = p.node_id
        WHERE p.setting_key = ${key} AND p.value_type = 'object'
        GROUP BY p.node_id, COALESCE(c.object_key, ''), COALESCE(c.object_key_encoded, '')
        HAVING COUNT(*) > 1
      )
    THEN 1 ELSE 0 END AS eligible
  `.execute(trx);
  const firstRow = result.rows.at(0);
  if (!firstRow) return false;
  return Boolean(eligibleFlagRowSchema.parse(firstRow).eligible);
}

/**
 * Upserts a container-type root placeholder row into `system.settings`.
 * 컨테이너 타입 설정의 루트 자리 표시자 행을 `system.settings`에 업서트한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param key - Setting key. 설정 키.
 */
async function upsertContainerSettingRoot(
  trx: Transaction<SqliteDatabase>,
  key: string,
): Promise<void> {
  await trx
    .insertInto("system.settings")
    .values({
      key,
      text_val: null,
      num_val: null,
      bool_val: null,
      updated_at: sqliteNow(),
    })
    .onConflict((oc) =>
      oc.column("key").doUpdateSet({
        text_val: null,
        num_val: null,
        bool_val: null,
        updated_at: sqliteNow(),
      }),
    )
    .execute();
}

const DIRECT_COPY_SETTING_VALUES_HEAD_SQL = `
  INSERT INTO system__setting_values (
    setting_key, node_id, parent_node_id, member_key, encoded_member_key,
    position, value_type, text_value, encoded_text_value, number_value, boolean_value
  )
  SELECT
    n.setting_key,
    n.node_id,
    n.parent_node_id,
    CASE
      WHEN p.value_type = 'object' THEN COALESCE(n.object_key, CASE WHEN n.object_key_encoded IS NULL THEN '' ELSE NULL END)
      ELSE NULL
    END,
    CASE
      WHEN p.value_type = 'object' THEN n.object_key_encoded
      ELSE NULL
    END,
    CASE
      WHEN p.value_type = 'array' THEN n.node_order
      ELSE NULL
    END,
    CASE
      WHEN n.value_type = 'string' AND n.encoded_text_value IS NOT NULL THEN 'encoded-text'
      WHEN n.value_type = 'string' THEN 'text'
      WHEN n.value_type = 'number' AND (n.number_value IS NULL OR n.number_value != n.number_value OR abs(n.number_value) = 1e999) THEN 'null'
      ELSE n.value_type
    END,
    CASE
      WHEN n.value_type = 'string' AND n.encoded_text_value IS NULL THEN COALESCE(n.text_value, '')
      ELSE NULL
    END,
    CASE
      WHEN n.value_type = 'string' THEN n.encoded_text_value
      ELSE NULL
    END,
    CASE
      WHEN n.value_type = 'number' AND n.number_value IS NOT NULL AND n.number_value = n.number_value AND abs(n.number_value) < 1e999 THEN n.number_value
      ELSE NULL
    END,
    CASE
      WHEN n.value_type = 'boolean' THEN CASE WHEN n.boolean_value THEN 1 ELSE 0 END
      ELSE NULL
    END
  FROM setting_extension_nodes AS n
  LEFT JOIN setting_extension_nodes AS p
    ON p.setting_key = n.setting_key AND p.node_id = n.parent_node_id
  WHERE n.setting_key =
`;

/**
 * Copies a validated legacy `setting_extension_nodes` tree directly into
 * `system.settings` and `system__setting_values` inside SQLite.
 * 검증된 레거시 `setting_extension_nodes` 트리를 SQLite 내부에서
 * `system.settings`와 `system__setting_values`로 직접 복사한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param key - Setting key. 설정 키.
 * @param valueType - Root container type (`"array"` or `"object"`). 루트 컨테이너 타입(`"array"` 또는 `"object"`).
 * @returns `true` if migrated directly in SQL, `false` to fall back to JS streaming. SQL에서 직접 이관했으면 `true`, JS 스트리밍으로 폴백해야 하면 `false`.
 */
async function tryDirectMigrateSettingNodes(
  trx: Transaction<SqliteDatabase>,
  key: string,
  valueType: "array" | "object",
): Promise<boolean> {
  if (!(await canDirectMigrateSettingNodes(trx, key, valueType))) return false;
  await upsertContainerSettingRoot(trx, key);
  await sql`${sql.raw(DIRECT_COPY_SETTING_VALUES_HEAD_SQL)} ${key} ORDER BY n.node_id ASC`.execute(
    trx,
  );
  return true;
}

/**
 * Normalizes a decoded container setting value to match its declared root type.
 * 디코딩된 컨테이너 설정 값을 선언된 루트 타입에 맞게 정규화한다.
 *
 * @param decoded - Decoded extension node value. 디코딩된 확장 노드 값.
 * @param valueType - Declared container type. 선언된 컨테이너 타입.
 * @returns Normalized array or object value. 정규화된 배열 또는 객체 값.
 */
function normalizeContainerSetting(
  decoded: JsonValue | undefined,
  valueType: "array" | "object",
): JsonValue {
  if (valueType === "array") {
    return Array.isArray(decoded) ? decoded : [];
  }
  return asJsonObject(decoded) ?? {};
}

/**
 * Migrates one container (`array` or `object`) legacy v3 setting, preferring
 * direct SQL copying before falling back to streaming JS decoding.
 * 컨테이너(`array` 또는 `object`) 레거시 v3 설정 하나를 직접 SQL 복사로 우선
 * 이관하며, 불가능하면 스트리밍 JS 디코딩으로 폴백한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param key - Setting key. 설정 키.
 * @param valueType - Container root type. 컨테이너 루트 타입.
 * @param hasNodes - Whether `setting_extension_nodes` exists. `setting_extension_nodes` 존재 여부.
 */
async function migrateContainerSetting(
  trx: Transaction<SqliteDatabase>,
  key: string,
  valueType: "array" | "object",
  hasNodes: boolean,
): Promise<void> {
  if (hasNodes && (await tryDirectMigrateSettingNodes(trx, key, valueType))) {
    return;
  }
  const decoded = hasNodes
    ? await loadExtensionNodesStreamed(trx, "setting_extension_nodes", key)
    : undefined;
  await writeSettingRow(trx, key, normalizeContainerSetting(decoded, valueType));
}

/**
 * Migrates one scalar legacy v3 setting row.
 * 단일 스칼라 레거시 v3 설정 행을 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param key - Setting key. 설정 키.
 */
async function migrateScalarSetting(
  trx: Transaction<SqliteDatabase>,
  key: string,
): Promise<void> {
  const rowResult = await sql`
    SELECT key, value_type, text_value, encoded_text_value, number_value, boolean_value
    FROM system_settings
    WHERE key = ${key}
  `.execute(trx);
  const firstRow = rowResult.rows.at(0);
  if (!firstRow) return;
  const row = settingRowSchema.parse(firstRow);
  await writeSettingRow(trx, row.key, decodeScalarSetting(row));
}

/**
 * Migrates legacy `system_settings` and `setting_extension_nodes` one key at a time,
 * using direct SQL-to-SQL copying for large valid node trees.
 * 레거시 `system_settings`와 `setting_extension_nodes`를 키 하나씩 마이그레이션하며,
 * 유효한 대형 노드 트리는 직접 SQL-to-SQL 복사를 사용한다.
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
    SELECT key, value_type
    FROM system_settings
    ORDER BY key ASC
  `.execute(trx);

  for (const rawKey of keysResult.rows) {
    const keyRow = settingKeyRowSchema.parse(rawKey);
    if (keyRow.value_type === "undefined") continue;
    if (keyRow.value_type === "array" || keyRow.value_type === "object") {
      await migrateContainerSetting(trx, keyRow.key, keyRow.value_type, hasNodes);
    } else {
      await migrateScalarSetting(trx, keyRow.key);
    }
  }
}

/**
 * Migrates one keyset page of legacy `bot_presets` rows.
 * 레거시 `bot_presets` 행의 키셋 페이지 하나를 마이그레이션한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param cursor - Last migrated `(position, preset_id)` keyset cursor, or `null`. 마지막 마이그레이션된 키셋 커서 또는 `null`.
 * @param startPosition - Starting dense position index. 시작 밀집 위치 인덱스.
 * @param nowIso - Timestamp string for `updated_at`. `updated_at`용 타임스탬프 문자열.
 * @returns Migrated row count and next cursor. 마이그레이션된 행 수와 다음 커서.
 */
async function migrateLegacyV3PresetPage(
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
          SELECT preset_id, position, name, image, api_type, ai_model, data, content_hash
          FROM bot_presets
          ORDER BY position ASC, preset_id ASC
          LIMIT ${PRESET_STREAM_BATCH}
        `.execute(trx)
      : await sql`
          SELECT preset_id, position, name, image, api_type, ai_model, data, content_hash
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
      data: normalizeJsonText(
        typeof row.data === "string" ? row.data : JSON.stringify(row.data),
      ),
      content_hash: row.content_hash,
      updated_at: nowIso,
    };
  });
  await insertChunked(trx, "system.bot_presets", rows);
  return { count: result.rows.length, lastCursor };
}

/**
 * Migrates legacy `bot_presets` in bounded keyset-paginated chunks.
 * 레거시 `bot_presets`를 제한된 키셋 페이지네이션 청크 단위로 마이그레이션한다.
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
  let cursor: { readonly position: number; readonly presetId: string } | null =
    null;
  let densePosition = 0;
  let hasMore = true;
  while (hasMore) {
    const page = await migrateLegacyV3PresetPage(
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
    const decoded = hasNodes
      ? asJsonObject(
          await loadExtensionNodesStreamed(
            trx,
            "module_extension_nodes",
            record.module_id,
          ),
        )
      : null;
    const payload: JsonObject = decoded
      ? { ...decoded, id: record.module_id }
      : { id: record.module_id };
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
    const decoded = hasNodes
      ? (asJsonObject(
          await loadExtensionNodesStreamed(
            trx,
            "plugin_extension_nodes",
            record.plugin_id,
          ),
        ) ?? {})
      : {};
    await insertChunked(
      trx,
      "system.plugin_values",
      buildPluginValueRows(record.plugin_id, decoded),
    );
  }
}

/**
 * Migrates one keyset page of legacy `plugin_custom_storage` rows, fetching and
 * inserting one value at a time so oversized plugin entries stay bounded.
 * 레거시 `plugin_custom_storage` 행의 키셋 페이지 하나를 처리하되, 대형 플러그인
 * 항목이 누적되지 않도록 값을 키 하나씩 조회·삽입한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param lastKey - Last migrated keyset cursor, or `null`. 마지막 마이그레이션된 키 또는 `null`.
 * @param nowIso - Timestamp string for `updated_at`. `updated_at`용 타임스탬프 문자열.
 * @returns Key count processed and next cursor. 처리된 키 수와 다음 커서.
 */
async function migrateLegacyV3CustomStoragePage(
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
      SELECT key, value FROM plugin_custom_storage WHERE key = ${key}
    `.execute(trx);
    const firstRow = rowResult.rows.at(0);
    if (!firstRow) continue;
    const row = customStorageRowSchema.parse(firstRow);
    await trx
      .insertInto("system.plugin_custom_storage")
      .values({
        key: row.key,
        value: normalizeJsonText(
          typeof row.value === "string" ? row.value : JSON.stringify(row.value),
        ),
        updated_at: nowIso,
      })
      .execute();
  }
  return { count: keysResult.rows.length, lastKey: cursor };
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
    let lastKey: string | null = null;
    let hasMore = true;
    while (hasMore) {
      const page = await migrateLegacyV3CustomStoragePage(trx, lastKey, nowIso);
      lastKey = page.lastKey;
      hasMore = page.count === CUSTOM_STORAGE_KEY_BATCH;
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
    const decoded = hasNodes
      ? await loadExtensionNodesStreamed(
          trx,
          "cold_extension_nodes",
          archive.archive_id,
        )
      : undefined;
    const payload = parseJsonValue(decoded) ?? null;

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
