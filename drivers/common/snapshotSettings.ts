import type { Transaction } from "kysely";
import { z } from "zod";
import type { SystemTables } from "../../shared/protocol/tables/system.ts";
import type { SettingValue } from "../../shared/protocol/domain/settingSchema.ts";
import { storedModulePayloadSchema } from "../../shared/protocol/domain/moduleSchema.ts";
import { decodeJsonValue, decodeScript } from "../postgres/jsonCodec.ts";
import { parseStoredBotPresetData } from "./domainSchemas.ts";
import { rebuildSettings } from "./settingsCodec.ts";
import { rebuildPluginRecords } from "./sqlStorageCommon.ts";

/** Scalar fallback of one `system.settings` row. 행 하나의 스칼라 기본값을 반환한다. */
function scalarSettingValue(row: {
  text_val: string | null;
  num_val: number | null;
  bool_val: boolean | null;
}): string | number | boolean | null {
  if (row.bool_val !== null) return row.bool_val;
  if (row.num_val !== null) return row.num_val;
  if (row.text_val === null) return null;
  return row.text_val;
}

/** Settings, setting values and preset rows of the snapshot. 스냅샷의 해당 행을 읽는다. */
async function loadSnapshotCore(trx: Transaction<SystemTables>) {
  const settingsRows = await trx
    .selectFrom("system.settings")
    .selectAll()
    .orderBy("key", "asc")
    .execute();
  const settingValueRows = await trx
    .selectFrom("system.setting_values")
    .selectAll()
    .orderBy("setting_key", "asc")
    .orderBy("node_id", "asc")
    .execute();
  const botPresetRows = await trx
    .selectFrom("system.bot_presets")
    .selectAll()
    .orderBy("position", "asc")
    .execute();
  return { settingsRows, settingValueRows, botPresetRows };
}

/** Module records and value rows of the snapshot. 스냅샷의 해당 행을 읽는다. */
async function loadSnapshotModules(trx: Transaction<SystemTables>) {
  const moduleRecords = await trx
    .selectFrom("system.module_records")
    .selectAll()
    .orderBy("position", "asc")
    .execute();
  const moduleValues = await trx
    .selectFrom("system.module_values")
    .select([
      "module_id as setting_key",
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
    .orderBy("module_id", "asc")
    .orderBy("node_id", "asc")
    .execute();
  return { moduleRecords, moduleValues };
}

/** Plugin storage, records, values and scripts of the snapshot. 스냅샷의 해당 행을 읽는다. */
async function loadSnapshotPlugins(trx: Transaction<SystemTables>) {
  const pluginCustomStorageRows = await trx
    .selectFrom("system.plugin_custom_storage")
    .selectAll()
    .orderBy("key", "asc")
    .execute();
  const pluginRecords = await trx
    .selectFrom("system.plugin_records")
    .selectAll()
    .orderBy("position", "asc")
    .execute();
  const pluginValues = await trx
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
    .orderBy("plugin_id", "asc")
    .orderBy("node_id", "asc")
    .execute();
  const pluginScripts = await trx
    .selectFrom("system.plugin_scripts")
    .selectAll()
    .execute();
  return {
    pluginCustomStorageRows,
    pluginRecords,
    pluginValues,
    pluginScripts,
  };
}

/** Reads system collections sequentially to bound concurrent queries. 동시 쿼리 수를 제한하기 위해 시스템 컬렉션을 순차 조회한다. */
export async function readSnapshotSettings(trx: Transaction<SystemTables>) {
  const { settingsRows, settingValueRows, botPresetRows } =
    await loadSnapshotCore(trx);
  const { moduleRecords, moduleValues } = await loadSnapshotModules(trx);
  const {
    pluginCustomStorageRows,
    pluginRecords,
    pluginValues,
    pluginScripts,
  } = await loadSnapshotPlugins(trx);
  const complex = new Set(settingValueRows.map((row) => row.setting_key));
  const settings: Record<string, SettingValue | null> = rebuildSettings(
    settingsRows.filter((row) => complex.has(row.key)),
    settingValueRows,
  );
  for (const row of settingsRows) {
    if (!complex.has(row.key)) settings[row.key] = scalarSettingValue(row);
  }
  const storage = Object.fromEntries(
    pluginCustomStorageRows.map(
      (row) => [row.key, z.string().parse(decodeJsonValue(row.value))] as const,
    ),
  );
  const modules = rebuildSettings(
    moduleRecords.map((row) => ({ key: row.module_id })),
    moduleValues,
  );
  const scripts = new Map(
    pluginScripts.map((row) => [row.plugin_id, decodeScript(row.script)]),
  );
  const plugins = rebuildPluginRecords(pluginRecords, pluginValues);
  return {
    ...settings,
    ...(pluginCustomStorageRows.length && { pluginCustomStorage: storage }),
    ...(botPresetRows.length && {
      botPresets: botPresetRows.map((row) => ({
        name: row.name,
        ...parseStoredBotPresetData(row.data),
        id: row.preset_id,
      })),
    }),
    ...(moduleRecords.length && {
      modules: moduleRecords.map((row) => ({
        ...storedModulePayloadSchema.parse(modules[row.module_id]),
        id: row.module_id,
      })),
    }),
    ...(plugins.length && {
      plugins: plugins.map((plugin) => ({
        ...plugin,
        script: scripts.get(plugin.id) ?? "",
      })),
    }),
  };
}
