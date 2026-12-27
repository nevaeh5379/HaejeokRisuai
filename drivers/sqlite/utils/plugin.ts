//TODO Files requiring code review
import { type Kysely, type Transaction } from "kysely";
import { chunkIds, safeInsertBatchRows } from "../kysely/schemaMetadata.ts";
import { sqliteNow } from "../kysely/sqlHelpers.ts";
import type { PluginLoadOptions } from "../../../shared/protocol/domain/pluginStorage.ts";
import type {
  PluginMetadata,
  PluginRecordWithScript,
  PluginScript,
  PluginStorageValue,
} from "../../../shared/protocol/domain/pluginTypes.ts";
import {
  appendAll,
  pluginExtensionData,
  rebuildPluginRecords,
} from "../kysely/commonHelpers.ts";
import { PostgresPayloadError } from "../../common/storageErrors.ts";
import {
  decodeJsonValue,
  decodeScript,
  encodeJsonValue,
  encodeScript,
} from "../codecs/jsonCodec.ts";
import {
  splitSetting,
  type SettingValueRowLike,
} from "../codecs/settingsCodec.ts";
import type { JsonObject } from "../../../shared/protocol/json.ts";
import type { PostgresDatabase } from "../kysely/type.ts";
import { createPluginArgumentPatcher } from "../../common/pluginArguments.ts";
import { beginRevision, lockStorageRevision } from "./revision.ts";

type DbOrTrx = Kysely<PostgresDatabase> | Transaction<PostgresDatabase>;

function assertId(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new PostgresPayloadError(`${label} must be a non-empty string`);
  }
  return value;
}

function normalizePagination(options: { offset: number; limit: number }): {
  offset: number;
  limit: number;
} {
  const offset = Math.floor(Number(options.offset));
  const limit = Math.floor(Number(options.limit));
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new PostgresPayloadError("offset must be a non-negative integer");
  }
  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new PostgresPayloadError("limit must be a non-negative integer");
  }
  return { offset, limit };
}

/**
 * Loads a single plugin script from `system.plugin_scripts`.
 *
 * @param db - Database or transaction handle.
 * @param pluginId - Plugin ID.
 * @returns Plugin script record, or `null` if not found.
 */
export async function loadPluginScript(
  db: DbOrTrx,
  pluginId: string,
): Promise<PluginScript | null> {
  assertId(pluginId, "pluginId");
  const row = await db
    .selectFrom("system.plugin_scripts")
    .select(["plugin_id", "script"])
    .where("plugin_id", "=", pluginId)
    .executeTakeFirst();

  if (!row) return null;
  return {
    pluginId: row.plugin_id,
    script: decodeScript(row.script),
  };
}

/**
 * Upserts one or more plugin scripts inside an existing transaction.
 *
 * @param trx - Active database transaction.
 * @param scripts - Plugin scripts to upsert.
 */
export async function upsertPluginScriptsInTrx(
  trx: Transaction<PostgresDatabase>,
  scripts: readonly PluginScript[],
): Promise<void> {
  for (const item of scripts) {
    assertId(item.pluginId, "pluginId");
    const encoded = encodeScript(item.script);
    await trx
      .insertInto("system.plugin_scripts")
      .values({
        plugin_id: item.pluginId,
        script: encoded,
        updated_at: sqliteNow(),
      })
      .onConflict((oc) =>
        oc.column("plugin_id").doUpdateSet({
          script: encoded,
          updated_at: sqliteNow(),
        }),
      )
      .execute();
  }
}

/**
 * Upserts a single plugin script atomically with revision tracking.
 *
 * @param db - Kysely database instance.
 * @param script - Plugin script payload.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function upsertPluginScript(
  db: Kysely<PostgresDatabase>,
  script: PluginScript,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const rev = await beginRevision(trx, "pluginScript:upsert");
    onRevision?.(rev);
    await upsertPluginScriptsInTrx(trx, [script]);
  });
}

/**
 * Batch-upserts plugin scripts atomically with revision tracking.
 *
 * @param db - Kysely database instance.
 * @param scripts - Plugin scripts to upsert.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function upsertManyPluginScripts(
  db: Kysely<PostgresDatabase>,
  scripts: readonly PluginScript[],
  onRevision?: (rev: number) => void,
): Promise<void> {
  if (scripts.length === 0) return;
  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const rev = await beginRevision(trx, "pluginScript:upsertMany");
    onRevision?.(rev);
    await upsertPluginScriptsInTrx(trx, scripts);
  });
}

/**
 * Loads metadata for a single plugin by ID.
 *
 * @param db - Database or transaction handle.
 * @param pluginId - Plugin ID.
 * @returns Plugin metadata, or `null` if not found.
 */
export async function loadPlugin(
  db: DbOrTrx,
  pluginId: string,
): Promise<PluginMetadata | null> {
  assertId(pluginId, "pluginId");

  const records = await db
    .selectFrom("system.plugin_records")
    .select([
      "plugin_id",
      "position",
      "name",
      "display_name",
      "api_version",
      "plugin_version",
      "update_url",
      "enabled",
    ])
    .where("plugin_id", "=", pluginId)
    .execute();

  if (records.length === 0) return null;

  const values = await db
    .selectFrom("system.plugin_values")
    .select([
      "plugin_id as setting_key",
      "node_id",
      "parent_node_id",
      "member_key",
      "encoded_member_key",
      "position",
      "value_type",
      "text_value",
      "encoded_text_value",
      "number_value",
      "boolean_value",
    ])
    .where("plugin_id", "=", pluginId)
    .orderBy("node_id", "asc")
    .execute();

  const rebuilt = rebuildPluginRecords(
    [...records],
    values,
  );

  return rebuilt[0] ?? null;
}

/**
 * Loads all plugin metadata records, optionally restricted to enabled plugins.
 *
 * @param db - Database or transaction handle.
 * @param options - Optional filter options (`enabledOnly`).
 * @returns Ordered plugin metadata records.
 */
export async function loadAllPlugins(
  db: DbOrTrx,
  options?: PluginLoadOptions,
): Promise<PluginMetadata[]> {
  let recQuery = db
    .selectFrom("system.plugin_records")
    .select([
      "plugin_id",
      "position",
      "name",
      "display_name",
      "api_version",
      "plugin_version",
      "update_url",
      "enabled",
    ])
    .orderBy("position", "asc");

  if (options?.enabledOnly) {
    recQuery = recQuery.where("enabled", "=", true);
  }

  const records = await recQuery.execute();
  if (records.length === 0) return [];

  const ids = records.map((r) => r.plugin_id);
  const values: SettingValueRowLike[] = [];
  for (const chunk of chunkIds(ids, "sqlite")) {
    const part = await db
      .selectFrom("system.plugin_values")
      .select([
        "plugin_id as setting_key",
        "node_id",
        "parent_node_id",
        "member_key",
        "encoded_member_key",
        "position",
        "value_type",
        "text_value",
        "encoded_text_value",
        "number_value",
        "boolean_value",
      ])
      .where("plugin_id", "in", chunk)
      .orderBy("plugin_id", "asc")
      .orderBy("node_id", "asc")
      .execute();
    appendAll(values, part);
  }

  return rebuildPluginRecords(
    [...records],
    values,
  );
}

/**
 * Loads all plugin metadata records together with their scripts inside a single
 * transaction so metadata and script pairs always come from one consistent snapshot.
 * 단일 트랜잭션 안에서 모든 플러그인 메타데이터와 스크립트를 함께 로드하여
 * 메타데이터와 스크립트 쌍이 항상 동일한 일관 스냅샷에서 나오도록 보장한다.
 *
 * @param db - Kysely database instance. Kysely 데이터베이스 인스턴스.
 * @param options - Optional filter options (`enabledOnly`). 선택적 필터 옵션(`enabledOnly`).
 * @returns Ordered plugin metadata and script pairs. 정렬된 플러그인 메타데이터·스크립트 쌍 목록.
 */
export async function loadAllPluginsWithScripts(
  db: Kysely<PostgresDatabase>,
  options?: PluginLoadOptions,
): Promise<PluginRecordWithScript[]> {
  return db.transaction().execute(async (trx) => {
    const plugins = await loadAllPlugins(trx, options);
    if (plugins.length === 0) return [];
    const scriptByPluginId = new Map<string, string>();
    for (const chunk of chunkIds(plugins.map((p) => p.id), "sqlite")) {
      const rows = await trx
        .selectFrom("system.plugin_scripts")
        .select(["plugin_id", "script"])
        .where("plugin_id", "in", chunk)
        .execute();
      for (const row of rows) {
        scriptByPluginId.set(row.plugin_id, decodeScript(row.script));
      }
    }
    return plugins.map((metadata) => ({
      metadata,
      script: scriptByPluginId.get(metadata.id) ?? "",
    }));
  });
}

async function replacePluginValueRows(
  trx: Transaction<PostgresDatabase>,
  pluginId: string,
  extensionData: JsonObject,
): Promise<void> {
  await trx
    .deleteFrom("system.plugin_values")
    .where("plugin_id", "=", pluginId)
    .execute();

  const splitRows = splitSetting(pluginId, extensionData).values;
  if (splitRows.length === 0) return;

  const batchSize = safeInsertBatchRows("sqlite", 11);
  for (let i = 0; i < splitRows.length; i += batchSize) {
    const chunk = splitRows.slice(i, i + batchSize).map((row) => ({
      plugin_id: pluginId,
      node_id: row.node_id,
      parent_node_id: row.parent_node_id,
      member_key: row.member_key,
      encoded_member_key: row.encoded_member_key,
      position: row.position,
      value_type: row.value_type,
      text_value: row.text_value,
      encoded_text_value: row.encoded_text_value,
      number_value: row.number_value,
      boolean_value: row.boolean_value,
    }));
    await trx.insertInto("system.plugin_values").values(chunk).execute();
  }
}

/** Position state shared by one plugin upsert batch. */
type PluginPositionState = {
  positions: Map<string, number>;
  occupied: Set<number>;
  maxPosition: number;
};

/** Resolves the record position for one plugin in the batch. */
function resolvePluginPosition(
  plugin: PluginMetadata,
  state: PluginPositionState,
): number {
  const existingPos = state.positions.get(plugin.id);
  if (existingPos !== undefined) return existingPos;

  let position: number;
  if (Number.isInteger(plugin.position) && plugin.position >= 0 &&
      !state.occupied.has(plugin.position)) {
    position = plugin.position;
    state.maxPosition = Math.max(state.maxPosition, position);
  } else {
    state.maxPosition += 1;
    position = state.maxPosition;
  }
  state.occupied.add(position);
  state.positions.set(plugin.id, position);
  return position;
}

/** Inserts or updates one plugin record row. */
async function insertPluginRecord(
  trx: Transaction<PostgresDatabase>,
  plugin: PluginMetadata,
  position: number,
): Promise<void> {
  const apiVersion =
    plugin.version === undefined ? null : String(plugin.version);
  await trx
    .insertInto("system.plugin_records")
    .values({
      plugin_id: plugin.id,
      position,
      name: plugin.name,
      display_name: plugin.displayName ?? null,
      api_version: apiVersion,
      plugin_version: plugin.versionOfPlugin ?? null,
      update_url: plugin.updateURL ?? null,
      enabled: plugin.enabled ?? true,
      updated_at: sqliteNow(),
    })
    .onConflict((oc) =>
      oc.column("plugin_id").doUpdateSet({
        name: plugin.name,
        display_name: plugin.displayName ?? null,
        api_version: apiVersion,
        plugin_version: plugin.versionOfPlugin ?? null,
        update_url: plugin.updateURL ?? null,
        enabled: plugin.enabled ?? true,
        updated_at: sqliteNow(),
      }),
    )
    .execute();
}

/**
 * Upserts one or more plugin metadata records inside an existing transaction.
 *
 * @param trx - Active database transaction.
 * @param plugins - Plugin metadata records to upsert.
 */
export async function upsertPluginsInTrx(
  trx: Transaction<PostgresDatabase>,
  plugins: readonly PluginMetadata[],
): Promise<void> {
  if (plugins.length === 0) return;

  const existingRows = await trx
    .selectFrom("system.plugin_records")
    .select(["plugin_id", "position"])
    .execute();
  const state: PluginPositionState = {
    positions: new Map(
      existingRows.map((r) => [r.plugin_id, Number(r.position)]),
    ),
    occupied: new Set(existingRows.map((r) => Number(r.position))),
    maxPosition: existingRows.reduce(
      (max, r) => Math.max(max, Number(r.position)),
      -1,
    ),
  };

  for (const plugin of plugins) {
    assertId(plugin.id, "plugin.id");
    assertId(plugin.name, "plugin.name");
    const position = resolvePluginPosition(plugin, state);
    await insertPluginRecord(trx, plugin, position);
    const ext = pluginExtensionData(plugin);
    await replacePluginValueRows(trx, plugin.id, ext);
  }
}

/**
 * Upserts a single plugin metadata record atomically.
 *
 * @param db - Kysely database instance.
 * @param plugin - Plugin metadata record.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function upsertPlugin(
  db: Kysely<PostgresDatabase>,
  plugin: PluginMetadata,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const rev = await beginRevision(trx, "plugin:upsert");
    onRevision?.(rev);
    await upsertPluginsInTrx(trx, [plugin]);
  });
}

/**
 * Batch-upserts plugin metadata records atomically.
 *
 * @param db - Kysely database instance.
 * @param plugins - Plugin metadata records to upsert.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function upsertManyPlugins(
  db: Kysely<PostgresDatabase>,
  plugins: readonly PluginMetadata[],
  onRevision?: (rev: number) => void,
): Promise<void> {
  if (plugins.length === 0) return;
  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const rev = await beginRevision(trx, "plugin:upsertMany");
    onRevision?.(rev);
    await upsertPluginsInTrx(trx, plugins);
  });
}

/**
 * Reorders plugin records atomically inside an existing transaction.
 *
 * @param trx - Active database transaction.
 * @param pluginIds - Desired ordered list of plugin IDs.
 */
export async function reorderPluginsInTrx(
  trx: Transaction<PostgresDatabase>,
  pluginIds: readonly string[],
): Promise<void> {
  const existing = await trx
    .selectFrom("system.plugin_records")
    .select(["plugin_id", "position"])
    .orderBy("position", "asc")
    .execute();
  if (existing.length === 0) return;

  const existingSet = new Set(existing.map((r) => r.plugin_id));
  const orderedIds: string[] = [];
  const seen = new Set<string>();
  for (const id of pluginIds) {
    if (existingSet.has(id) && !seen.has(id)) {
      orderedIds.push(id);
      seen.add(id);
    }
  }
  for (const row of existing) {
    if (!seen.has(row.plugin_id)) {
      orderedIds.push(row.plugin_id);
      seen.add(row.plugin_id);
    }
  }

  const maxPosition = existing.reduce(
    (max, r) => Math.max(max, Number(r.position)),
    -1,
  );
  const offset = maxPosition + orderedIds.length + 1;

  await trx
    .updateTable("system.plugin_records")
    .set((eb) => ({ position: eb("position", "+", offset) }))
    .execute();

  for (let i = 0; i < orderedIds.length; i++) {
    await trx
      .updateTable("system.plugin_records")
      .set({ position: i, updated_at: sqliteNow() })
      .where("plugin_id", "=", orderedIds[i])
      .execute();
  }
}

/**
 * Deletes one or more plugins and compacts remaining positions atomically.
 *
 * @param db - Kysely database instance.
 * @param pluginIds - Plugin IDs to delete.
 * @param action - Revision action label.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function deletePlugins(
  db: Kysely<PostgresDatabase>,
  pluginIds: readonly string[],
  action: "plugin:delete" | "plugin:deleteMany",
  onRevision?: (rev: number) => void,
): Promise<void> {
  const uniqueIds = [...new Set(pluginIds.filter((id) => typeof id === "string" && id.length > 0))];
  if (uniqueIds.length === 0) return;

  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const rev = await beginRevision(trx, action);
    onRevision?.(rev);

    for (const chunk of chunkIds(uniqueIds, "sqlite")) {
      await trx
        .deleteFrom("system.plugin_records")
        .where("plugin_id", "in", chunk)
        .execute();
    }

    await reorderPluginsInTrx(trx, []);
  });
}

/**
 * Sets the enabled state of a plugin.
 *
 * @param db - Kysely database instance.
 * @param pluginId - Plugin ID.
 * @param enabled - Target enabled state.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function setPluginEnabled(
  db: Kysely<PostgresDatabase>,
  pluginId: string,
  enabled: boolean,
  onRevision?: (rev: number) => void,
): Promise<void> {
  assertId(pluginId, "pluginId");
  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const rev = await beginRevision(trx, "plugin:enable");
    onRevision?.(rev);

    await trx
      .updateTable("system.plugin_records")
      .set({ enabled: Boolean(enabled), updated_at: sqliteNow() })
      .where("plugin_id", "=", pluginId)
      .execute();
  });
}

/**
 * Reorders plugins atomically with revision tracking.
 *
 * @param db - Kysely database instance.
 * @param pluginIds - Desired ordered list of plugin IDs.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function reorderPlugins(
  db: Kysely<PostgresDatabase>,
  pluginIds: readonly string[],
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const rev = await beginRevision(trx, "plugin:reorder");
    onRevision?.(rev);
    await reorderPluginsInTrx(trx, pluginIds);
  });
}

// ── Plugin Custom Storage ────────────────────────────────────────────────

/**
 * Counts keys in `system.plugin_custom_storage`.
 *
 * @param db - Database or transaction handle.
 * @returns Total number of stored keys.
 */
export async function countPluginCustomStorage(
  db: DbOrTrx,
): Promise<number> {
  const row = await db
    .selectFrom("system.plugin_custom_storage")
    .select((eb) => eb.fn.countAll<string>().as("count"))
    .executeTakeFirstOrThrow();
  return Number(row.count);
}

/**
 * Lists lexically ordered keys in `system.plugin_custom_storage` with pagination.
 *
 * @param db - Database or transaction handle.
 * @param options - Pagination offset and limit.
 * @returns Lexically ordered storage keys.
 */
export async function listPluginCustomStorageKeys(
  db: DbOrTrx,
  options: { offset: number; limit: number },
): Promise<string[]> {
  const { offset, limit } = normalizePagination(options);
  if (limit === 0) return [];
  const rows = await db
    .selectFrom("system.plugin_custom_storage")
    .select("key")
    .orderBy("key", "asc")
    .offset(offset)
    .limit(limit)
    .execute();
  return rows.map((r) => r.key);
}

/**
 * Reads a single value from `system.plugin_custom_storage`.
 *
 * @param db - Database or transaction handle.
 * @param key - Storage key.
 * @returns Decoded value, or `undefined` if absent.
 */
export async function getPluginCustomStorageValue(
  db: DbOrTrx,
  key: string,
): Promise<PluginStorageValue> {
  const row = await db
    .selectFrom("system.plugin_custom_storage")
    .select("value")
    .where("key", "=", key)
    .executeTakeFirst();
  if (!row) return undefined;
  return decodeJsonValue(row.value);
}

/**
 * Upserts (or deletes when `undefined`) a key-value entry in `system.plugin_custom_storage`.
 *
 * @param db - Kysely database instance.
 * @param key - Storage key.
 * @param value - Value to store, or `undefined` to remove the key.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function setPluginCustomStorageValue(
  db: Kysely<PostgresDatabase>,
  key: string,
  value: PluginStorageValue,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const rev = await beginRevision(trx, "pluginCustomStorage:set");
    onRevision?.(rev);

    if (value === undefined) {
      await trx
        .deleteFrom("system.plugin_custom_storage")
        .where("key", "=", key)
        .execute();
      return;
    }

    const encoded = JSON.stringify(encodeJsonValue(value));
    await trx
      .insertInto("system.plugin_custom_storage")
      .values({ key, value: encoded, updated_at: sqliteNow() })
      .onConflict((oc) =>
        oc.column("key").doUpdateSet({
          value: encoded,
          updated_at: sqliteNow(),
        }),
      )
      .execute();
  });
}

/**
 * Deletes a key from `system.plugin_custom_storage` (no-op if missing).
 *
 * @param db - Kysely database instance.
 * @param key - Storage key to delete.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function deletePluginCustomStorageValue(
  db: Kysely<PostgresDatabase>,
  key: string,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const rev = await beginRevision(trx, "pluginCustomStorage:delete");
    onRevision?.(rev);

    await trx
      .deleteFrom("system.plugin_custom_storage")
      .where("key", "=", key)
      .execute();
  });
}

/**
 * Deletes all rows from `system.plugin_custom_storage`.
 *
 * @param db - Kysely database instance.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function clearPluginCustomStorage(
  db: Kysely<PostgresDatabase>,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const rev = await beginRevision(trx, "pluginCustomStorage:clear");
    onRevision?.(rev);

    await trx.deleteFrom("system.plugin_custom_storage").execute();
  });
}

export const patchPluginArguments = createPluginArgumentPatcher<PostgresDatabase>({
  lockStorageRevision, beginRevision, loadPlugin, pluginExtensionData, replacePluginValueRows,
});
