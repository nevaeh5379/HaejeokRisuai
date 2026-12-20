import type { Kysely, Transaction } from "kysely";
import type { SqlDatabaseSnapshotResult } from "../../../shared/storage/src/sqlStorage.ts";
import {
  createCharacterRelations,
  createChatRelations,
  createMessageRelations,
  rebuildDatabaseGraph,
  rebuildPluginRecords,
} from "../../common/sqlStorageCommon.ts";
import { parseJsonObject } from "../../../shared/protocol/jsonValue.ts";
import { decodeJsonValue, decodeScript } from "../jsonCodec.ts";
import { rebuildCharacter, rebuildMessage } from "../relationalCodec.ts";
import { rebuildSettings } from "../settingsCodec.ts";
import type { JsonObject, JsonValue } from "../../../shared/protocol/json.ts";
import type { PostgresDatabase } from "../type.ts";
import { rebuildChatSnapshot } from "./chat.ts";

/** Scalar fallback of one `system.settings` row. */
function scalarSettingValue(row: {
  text_val: string | null;
  num_val: number | null;
  bool_val: boolean | null;
}): JsonValue {
  if (row.bool_val !== null) return row.bool_val;
  if (row.num_val !== null) return row.num_val;
  if (row.text_val === null) return null;
  return row.text_val;
}

/** Settings, setting values and preset rows of the snapshot. */
async function loadSnapshotCore(trx: Transaction<PostgresDatabase>) {
  const [settingsRows, settingValueRows, botPresetRows] = await Promise.all([
    trx.selectFrom("system.settings").selectAll().orderBy("key", "asc").execute(),
    trx
      .selectFrom("system.setting_values")
      .selectAll()
      .orderBy("setting_key", "asc")
      .orderBy("node_id", "asc")
      .execute(),
    trx
      .selectFrom("system.bot_presets")
      .selectAll()
      .orderBy("position", "asc")
      .execute(),
  ]);
  return { settingsRows, settingValueRows, botPresetRows };
}

/** Module records and value rows of the snapshot. */
async function loadSnapshotModules(trx: Transaction<PostgresDatabase>) {
  const [moduleRecords, moduleValues] = await Promise.all([
    trx
      .selectFrom("system.module_records")
      .selectAll()
      .orderBy("position", "asc")
      .execute(),
    trx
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
      .execute(),
  ]);
  return { moduleRecords, moduleValues };
}

/** Plugin storage, records, values and scripts of the snapshot. */
async function loadSnapshotPlugins(trx: Transaction<PostgresDatabase>) {
  const [
    pluginCustomStorageRows,
    pluginRecords,
    pluginValues,
    pluginScripts,
  ] = await Promise.all([
    trx
      .selectFrom("system.plugin_custom_storage")
      .selectAll()
      .orderBy("key", "asc")
      .execute(),
    trx
      .selectFrom("system.plugin_records")
      .selectAll()
      .orderBy("position", "asc")
      .execute(),
    trx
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
      .execute(),
    trx.selectFrom("system.plugin_scripts").selectAll().execute(),
  ]);
  return { pluginCustomStorageRows, pluginRecords, pluginValues, pluginScripts };
}

/** Core character rows of the snapshot. */
async function loadSnapshotCharacterCore(trx: Transaction<PostgresDatabase>) {
  const [characters, charAttributes, charTags, charGreetings, charBiases, charEmotions] =
    await Promise.all([
      trx
        .selectFrom("character.characters")
        .selectAll()
        .orderBy("position", "asc")
        .orderBy("id", "asc")
        .execute(),
      trx
        .selectFrom("character.attributes")
        .selectAll()
        .orderBy("character_id", "asc")
        .orderBy("key", "asc")
        .execute(),
      trx
        .selectFrom("character.tags")
        .selectAll()
        .orderBy("character_id", "asc")
        .orderBy("position", "asc")
        .execute(),
      trx
        .selectFrom("character.greetings")
        .selectAll()
        .orderBy("character_id", "asc")
        .orderBy("greeting_type", "asc")
        .orderBy("position", "asc")
        .execute(),
      trx
        .selectFrom("character.biases")
        .selectAll()
        .orderBy("character_id", "asc")
        .orderBy("position", "asc")
        .execute(),
      trx
        .selectFrom("character.emotions")
        .selectAll()
        .orderBy("character_id", "asc")
        .orderBy("position", "asc")
        .execute(),
    ]);
  return { characters, charAttributes, charTags, charGreetings, charBiases, charEmotions };
}

/** Relation character rows of the snapshot. */
async function loadSnapshotCharacterRelations(
  trx: Transaction<PostgresDatabase>,
) {
  const [charModules, charGroupMembers, charChatFolders, charScripts, charSdData, charAssets, charLore] =
    await Promise.all([
      trx
        .selectFrom("character.modules")
        .selectAll()
        .orderBy("character_id", "asc")
        .orderBy("position", "asc")
        .execute(),
      trx
        .selectFrom("character.group_members")
        .selectAll()
        .orderBy("group_id", "asc")
        .orderBy("position", "asc")
        .execute(),
      trx
        .selectFrom("character.chat_folders")
        .selectAll()
        .orderBy("character_id", "asc")
        .orderBy("position", "asc")
        .execute(),
      trx
        .selectFrom("character.scripts")
        .selectAll()
        .orderBy("character_id", "asc")
        .orderBy("script_kind", "asc")
        .orderBy("position", "asc")
        .execute(),
      trx
        .selectFrom("character.sd_data")
        .selectAll()
        .orderBy("character_id", "asc")
        .orderBy("position", "asc")
        .execute(),
      trx
        .selectFrom("character.assets")
        .selectAll()
        .orderBy("character_id", "asc")
        .orderBy("position", "asc")
        .execute(),
      trx
        .selectFrom("character.lore_entries")
        .selectAll()
        .orderBy("character_id", "asc")
        .orderBy("position", "asc")
        .execute(),
    ]);
  return { charModules, charGroupMembers, charChatFolders, charScripts, charSdData, charAssets, charLore };
}

/** Core chat rows of the snapshot. */
async function loadSnapshotChatCore(trx: Transaction<PostgresDatabase>) {
  const [chats, chatAttributes, chatSuggestions, chatModules, chatScriptState, chatBookmarks] =
    await Promise.all([
      trx
        .selectFrom("chat.chats")
        .selectAll()
        .orderBy("character_id", "asc")
        .orderBy("position", "asc")
        .orderBy("id", "asc")
        .execute(),
      trx
        .selectFrom("chat.attributes")
        .selectAll()
        .orderBy("chat_id", "asc")
        .orderBy("key", "asc")
        .execute(),
      trx
        .selectFrom("chat.suggestions")
        .selectAll()
        .orderBy("chat_id", "asc")
        .orderBy("position", "asc")
        .execute(),
      trx
        .selectFrom("chat.modules")
        .selectAll()
        .orderBy("chat_id", "asc")
        .orderBy("position", "asc")
        .execute(),
      trx
        .selectFrom("chat.script_state")
        .selectAll()
        .orderBy("chat_id", "asc")
        .orderBy("key", "asc")
        .execute(),
      trx
        .selectFrom("chat.bookmarks")
        .selectAll()
        .orderBy("chat_id", "asc")
        .orderBy("position", "asc")
        .execute(),
    ]);
  return { chats, chatAttributes, chatSuggestions, chatModules, chatScriptState, chatBookmarks };
}

/** Memory and lore rows of the snapshot chats. */
async function loadSnapshotChatRelations(trx: Transaction<PostgresDatabase>) {
  const [chatMemory, chatLore] = await Promise.all([
    trx
      .selectFrom("chat.memory")
      .selectAll()
      .orderBy("chat_id", "asc")
      .orderBy("memory_type", "asc")
      .execute(),
    trx
      .selectFrom("chat.lore_entries")
      .selectAll()
      .orderBy("chat_id", "asc")
      .orderBy("position", "asc")
      .execute(),
  ]);
  return { chatMemory, chatLore };
}

/** Message rows and their relations in the snapshot. */
async function loadSnapshotMessages(trx: Transaction<PostgresDatabase>) {
  const [messages, msgAttributes, msgGeneration, msgPromptInfo, msgPromptToggles, msgPromptItems] =
    await Promise.all([
      trx
        .selectFrom("chat.messages")
        .selectAll()
        .orderBy("chat_id", "asc")
        .orderBy("position", "asc")
        .orderBy("id", "asc")
        .execute(),
      trx
        .selectFrom("chat.message_attributes")
        .selectAll()
        .orderBy("chat_id", "asc")
        .orderBy("message_id", "asc")
        .orderBy("key", "asc")
        .execute(),
      trx.selectFrom("chat.message_generation").selectAll().execute(),
      trx.selectFrom("chat.message_prompt_info").selectAll().execute(),
      trx
        .selectFrom("chat.message_prompt_toggles")
        .selectAll()
        .orderBy("chat_id", "asc")
        .orderBy("message_id", "asc")
        .orderBy("position", "asc")
        .execute(),
      trx
        .selectFrom("chat.message_prompt_items")
        .selectAll()
        .orderBy("chat_id", "asc")
        .orderBy("message_id", "asc")
        .orderBy("position", "asc")
        .execute(),
    ]);
  return { messages, msgAttributes, msgGeneration, msgPromptInfo, msgPromptToggles, msgPromptItems };
}

/** System rows of one snapshot load. */
type SnapshotSystemRows = {
  settingsRows: { key: string; text_val: string | null; num_val: number | null; bool_val: boolean | null }[];
  settingValueRows: readonly { setting_key: string }[];
  botPresetRows: readonly { preset_id: string; name: string; data: unknown }[];
  pluginCustomStorageRows: readonly { key: string; value: unknown }[];
  moduleRecords: readonly { module_id: string }[];
  moduleValues: readonly object[];
  pluginRecords: readonly object[];
  pluginValues: readonly object[];
  pluginScripts: readonly { plugin_id: string; script: string }[];
};

/** Merges scalar settings into the rebuilt settings document. */
function mergeScalarSettings(
  database: JsonObject,
  settingsRows: SnapshotSystemRows["settingsRows"],
  settingValueRows: SnapshotSystemRows["settingValueRows"],
): void {
  const complexKeys = new Set(settingValueRows.map((r) => r.setting_key));
  const complexSettings = settingsRows.filter((r) => complexKeys.has(r.key));
  const rebuilt = rebuildSettings(
    complexSettings.map((r) => ({ key: r.key })),
    Object.assign([], settingValueRows),
  );
  for (const [key, value] of Object.entries(rebuilt)) {
    database[key] = value;
  }
  for (const row of settingsRows) {
    if (!complexKeys.has(row.key)) {
      database[row.key] = scalarSettingValue(row);
    }
  }
}

/** Writes the plugin-related sections of the snapshot database. */
function writeSnapshotPlugins(
  database: JsonObject,
  rows: Pick<
    SnapshotSystemRows,
    "pluginCustomStorageRows" | "moduleRecords" | "moduleValues" |
    "pluginRecords" | "pluginValues" | "pluginScripts" | "botPresetRows"
  >,
): void {
  if (rows.pluginCustomStorageRows.length > 0) {
    database.pluginCustomStorage = Object.fromEntries(
      rows.pluginCustomStorageRows.map((r) => [
        r.key,
        Object.assign([], [decodeJsonValue(r.value)])[0],
      ]),
    );
  }

  if (rows.botPresetRows.length > 0) {
    database.botPresets = Object.assign(
      [],
      rows.botPresetRows.map((row) => {
        const data = parseJsonObject(decodeJsonValue(row.data));
        return data === null
          ? { id: row.preset_id, name: row.name }
          : { ...data, id: row.preset_id };
      }),
    );
  }

  if (rows.moduleRecords.length > 0) {
    const rebuiltModules = rebuildSettings(
      rows.moduleRecords.map((r) => ({ key: r.module_id })),
      Object.assign([], rows.moduleValues),
    );
    database.modules = rows.moduleRecords.map((r) => {
      const stored = parseJsonObject(rebuiltModules[r.module_id]) ?? {};
      return { ...stored, id: r.module_id };
    });
  }

  if (rows.pluginRecords.length > 0) {
    const scriptMap = new Map(
      rows.pluginScripts.map((r) => [r.plugin_id, decodeScript(r.script)]),
    );
    const rebuiltPlugins = rebuildPluginRecords(
      Object.assign([], rows.pluginRecords),
      Object.assign([], rows.pluginValues),
    );
    database.plugins = rebuiltPlugins.map((p) => ({
      ...p,
      script: scriptMap.get(String(p.id)) ?? "",
    }));
  }
}

/** Relational snapshot rows grouped by domain. */
type SnapshotGraphRows = {
  charCore: Awaited<ReturnType<typeof loadSnapshotCharacterCore>>;
  charRelations: Awaited<ReturnType<typeof loadSnapshotCharacterRelations>>;
  chatCore: Awaited<ReturnType<typeof loadSnapshotChatCore>>;
  chatRelations: Awaited<ReturnType<typeof loadSnapshotChatRelations>>;
  messageRows: Awaited<ReturnType<typeof loadSnapshotMessages>>;
};

/** Rebuilds the relational graph sections of the snapshot database. */
function rebuildSnapshotGraph(
  database: JsonObject,
  rows: SnapshotGraphRows,
): void {
  const { charCore, charRelations, chatCore, chatRelations, messageRows } = rows;
  rebuildDatabaseGraph({
    database,
    characters: Object.assign([], charCore.characters),
    chats: Object.assign([], chatCore.chats),
    messages: Object.assign([], messageRows.messages),
    characterRelations: createCharacterRelations({
      attributes: Object.assign([], charCore.charAttributes),
      tags: Object.assign([], charCore.charTags),
      greetings: Object.assign([], charCore.charGreetings),
      biases: Object.assign([], charCore.charBiases),
      emotions: Object.assign([], charCore.charEmotions),
      modules: Object.assign([], charRelations.charModules),
      groupMembers: Object.assign([], charRelations.charGroupMembers),
      chatFolders: Object.assign([], charRelations.charChatFolders),
      scripts: Object.assign([], charRelations.charScripts),
      sdData: Object.assign([], charRelations.charSdData),
      assets: Object.assign([], charRelations.charAssets),
      lore: Object.assign([], charRelations.charLore),
    }),
    chatRelations: createChatRelations({
      attributes: Object.assign([], chatCore.chatAttributes),
      suggestions: Object.assign([], chatCore.chatSuggestions),
      modules: Object.assign([], chatCore.chatModules),
      scriptState: Object.assign([], chatCore.chatScriptState),
      bookmarks: Object.assign([], chatCore.chatBookmarks),
      memory: Object.assign([], chatRelations.chatMemory),
      lore: Object.assign([], chatRelations.chatLore),
    }),
    messageRelations: createMessageRelations({
      attributes: Object.assign([], messageRows.msgAttributes),
      generations: Object.assign([], messageRows.msgGeneration),
      promptInfos: Object.assign([], messageRows.msgPromptInfo),
      promptToggles: Object.assign([], messageRows.msgPromptToggles),
      promptItems: Object.assign([], messageRows.msgPromptItems),
    }),
    rebuildCharacter,
    rebuildChat: rebuildChatSnapshot,
    rebuildMessage,
  });
}

/**
 * Exports a full legacy aggregate `Database` snapshot in a single transaction.
 *
 * @param db - Kysely database instance.
 * @returns Snapshot result containing revision and database object, or `null` if metadata is missing.
 */
export async function exportDatabaseSnapshot(
  db: Kysely<PostgresDatabase>,
): Promise<SqlDatabaseSnapshotResult | null> {
  return db.transaction().execute(async (trx) => {
    const meta = await trx
      .selectFrom("system.storage_meta")
      .select(["revision", "initialized"])
      .where("singleton", "=", true)
      .executeTakeFirst();

    if (!meta) return null;
    const revision = Number(meta.revision);
    if (!meta.initialized) {
      return { revision, database: null };
    }

    const [core, modules, plugins, charCore, charRelations, chatCore, chatRelations, messageRows] =
      await Promise.all([
        loadSnapshotCore(trx),
        loadSnapshotModules(trx),
        loadSnapshotPlugins(trx),
        loadSnapshotCharacterCore(trx),
        loadSnapshotCharacterRelations(trx),
        loadSnapshotChatCore(trx),
        loadSnapshotChatRelations(trx),
        loadSnapshotMessages(trx),
      ]);

    const database: JsonObject = {};
    mergeScalarSettings(database, core.settingsRows, core.settingValueRows);
    writeSnapshotPlugins(database, {
      ...core,
      ...modules,
      ...plugins,
    });
    rebuildSnapshotGraph(database, {
      charCore,
      charRelations,
      chatCore,
      chatRelations,
      messageRows,
    });

    return { revision, database: Object.assign([], [database])[0] };
  });
}