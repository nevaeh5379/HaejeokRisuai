import type { Kysely, Transaction } from "kysely";
import type { SqlDatabaseSnapshotResult } from "../../../shared/storage/src/sqlStorage.ts";
import {
  createCharacterRelations,
  createChatRelations,
  createMessageRelations,
  rebuildDatabaseGraph,
  rebuildPluginRecords,
} from "../kysely/commonHelpers.ts";
import { asPlainObject, requirePlainObject } from "../../common/valueGuards.ts";
import { decodeDatabaseSnapshot } from "../../common/legacyDatabaseSnapshot.ts";
import type { SqlRow } from "../../common/sqlDialect.ts";
import { decodeJsonValue, decodeScript } from "../../postgres/jsonCodec.ts";
import { rebuildCharacter, rebuildMessage } from "../codecs/relationalCodec.ts";
import { rebuildSettings } from "../codecs/settingsCodec.ts";
import type { PostgresDatabase } from "../kysely/type.ts";
import { rebuildChatSnapshot } from "./chat.ts";

/** Scalar fallback of one `system.settings` row. */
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

/** Settings, setting values and preset rows of the snapshot. */
async function loadSnapshotCore(trx: Transaction<PostgresDatabase>) {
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

/** Module records and value rows of the snapshot. */
async function loadSnapshotModules(trx: Transaction<PostgresDatabase>) {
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

/** Plugin storage, records, values and scripts of the snapshot. */
async function loadSnapshotPlugins(trx: Transaction<PostgresDatabase>) {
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
  return { pluginCustomStorageRows, pluginRecords, pluginValues, pluginScripts };
}

/** Core character rows of the snapshot. */
async function loadSnapshotCharacterCore(trx: Transaction<PostgresDatabase>) {
  const characters = await trx
    .selectFrom("character.characters")
    .selectAll()
    .orderBy("position", "asc")
    .orderBy("id", "asc")
    .execute();
  const charAttributes = await trx
    .selectFrom("character.attributes")
    .selectAll()
    .orderBy("character_id", "asc")
    .orderBy("key", "asc")
    .execute();
  const charTags = await trx
    .selectFrom("character.tags")
    .selectAll()
    .orderBy("character_id", "asc")
    .orderBy("position", "asc")
    .execute();
  const charGreetings = await trx
    .selectFrom("character.greetings")
    .selectAll()
    .orderBy("character_id", "asc")
    .orderBy("greeting_type", "asc")
    .orderBy("position", "asc")
    .execute();
  const charBiases = await trx
    .selectFrom("character.biases")
    .selectAll()
    .orderBy("character_id", "asc")
    .orderBy("position", "asc")
    .execute();
  const charEmotions = await trx
    .selectFrom("character.emotions")
    .selectAll()
    .orderBy("character_id", "asc")
    .orderBy("position", "asc")
    .execute();
  return { characters, charAttributes, charTags, charGreetings, charBiases, charEmotions };
}

/** Relation character rows of the snapshot. */
async function loadSnapshotCharacterRelations(
  trx: Transaction<PostgresDatabase>,
) {
  const charModules = await trx
    .selectFrom("character.modules")
    .selectAll()
    .orderBy("character_id", "asc")
    .orderBy("position", "asc")
    .execute();
  const charGroupMembers = await trx
    .selectFrom("character.group_members")
    .selectAll()
    .orderBy("group_id", "asc")
    .orderBy("position", "asc")
    .execute();
  const charChatFolders = await trx
    .selectFrom("character.chat_folders")
    .selectAll()
    .orderBy("character_id", "asc")
    .orderBy("position", "asc")
    .execute();
  const charScripts = await trx
    .selectFrom("character.scripts")
    .selectAll()
    .orderBy("character_id", "asc")
    .orderBy("script_kind", "asc")
    .orderBy("position", "asc")
    .execute();
  const charSdData = await trx
    .selectFrom("character.sd_data")
    .selectAll()
    .orderBy("character_id", "asc")
    .orderBy("position", "asc")
    .execute();
  const charAssets = await trx
    .selectFrom("character.assets")
    .selectAll()
    .orderBy("character_id", "asc")
    .orderBy("position", "asc")
    .execute();
  const charLore = await trx
    .selectFrom("character.lore_entries")
    .selectAll()
    .orderBy("character_id", "asc")
    .orderBy("position", "asc")
    .execute();
  return { charModules, charGroupMembers, charChatFolders, charScripts, charSdData, charAssets, charLore };
}

/** Core chat rows of the snapshot. */
async function loadSnapshotChatCore(trx: Transaction<PostgresDatabase>) {
  const chats = await trx
    .selectFrom("chat.chats")
    .selectAll()
    .orderBy("character_id", "asc")
    .orderBy("position", "asc")
    .orderBy("id", "asc")
    .execute();
  const chatAttributes = await trx
    .selectFrom("chat.attributes")
    .selectAll()
    .orderBy("chat_id", "asc")
    .orderBy("key", "asc")
    .execute();
  const chatSuggestions = await trx
    .selectFrom("chat.suggestions")
    .selectAll()
    .orderBy("chat_id", "asc")
    .orderBy("position", "asc")
    .execute();
  const chatModules = await trx
    .selectFrom("chat.modules")
    .selectAll()
    .orderBy("chat_id", "asc")
    .orderBy("position", "asc")
    .execute();
  const chatScriptState = await trx
    .selectFrom("chat.script_state")
    .selectAll()
    .orderBy("chat_id", "asc")
    .orderBy("key", "asc")
    .execute();
  const chatBookmarks = await trx
    .selectFrom("chat.bookmarks")
    .selectAll()
    .orderBy("chat_id", "asc")
    .orderBy("position", "asc")
    .execute();
  return { chats, chatAttributes, chatSuggestions, chatModules, chatScriptState, chatBookmarks };
}

/** Memory and lore rows of the snapshot chats. */
async function loadSnapshotChatRelations(trx: Transaction<PostgresDatabase>) {
  const chatMemory = await trx
    .selectFrom("chat.memory")
    .selectAll()
    .orderBy("chat_id", "asc")
    .orderBy("memory_type", "asc")
    .execute();
  const chatLore = await trx
    .selectFrom("chat.lore_entries")
    .selectAll()
    .orderBy("chat_id", "asc")
    .orderBy("position", "asc")
    .execute();
  return { chatMemory, chatLore };
}

/** Message rows and their relations in the snapshot. */
async function loadSnapshotMessages(trx: Transaction<PostgresDatabase>) {
  const messages = await trx
    .selectFrom("chat.messages")
    .selectAll()
    .orderBy("chat_id", "asc")
    .orderBy("position", "asc")
    .orderBy("id", "asc")
    .execute();
  const msgAttributes = await trx
    .selectFrom("chat.message_attributes")
    .selectAll()
    .orderBy("chat_id", "asc")
    .orderBy("message_id", "asc")
    .orderBy("key", "asc")
    .execute();
  const msgGeneration = await trx
    .selectFrom("chat.message_generation")
    .selectAll()
    .execute();
  const msgPromptInfo = await trx
    .selectFrom("chat.message_prompt_info")
    .selectAll()
    .execute();
  const msgPromptToggles = await trx
    .selectFrom("chat.message_prompt_toggles")
    .selectAll()
    .orderBy("chat_id", "asc")
    .orderBy("message_id", "asc")
    .orderBy("position", "asc")
    .execute();
  const msgPromptItems = await trx
    .selectFrom("chat.message_prompt_items")
    .selectAll()
    .orderBy("chat_id", "asc")
    .orderBy("message_id", "asc")
    .orderBy("position", "asc")
    .execute();
  return { messages, msgAttributes, msgGeneration, msgPromptInfo, msgPromptToggles, msgPromptItems };
}

/** System rows of one snapshot load. */
type SnapshotSystemRows = Awaited<ReturnType<typeof loadSnapshotCore>> &
  Awaited<ReturnType<typeof loadSnapshotModules>> &
  Awaited<ReturnType<typeof loadSnapshotPlugins>>;

/** Merges scalar settings into the rebuilt settings document. */
function collectScalarSettingEntries(
  settingsRows: SnapshotSystemRows["settingsRows"],
  settingValueRows: SnapshotSystemRows["settingValueRows"],
): Array<[string, unknown]> {
  const entries: Array<[string, unknown]> = [];
  const complexKeys = new Set(settingValueRows.map((r) => r.setting_key));
  const complexSettings = settingsRows.filter((r) => complexKeys.has(r.key));
  const rebuilt = rebuildSettings(
    complexSettings.map((r) => ({ key: r.key })),
    settingValueRows,
  );
  for (const [key, value] of Object.entries(rebuilt)) {
    entries.push([key, value]);
  }
  for (const row of settingsRows) {
    if (!complexKeys.has(row.key)) {
      entries.push([row.key, scalarSettingValue(row)]);
    }
  }
  return entries;
}

/** Collects the plugin-related sections of the snapshot database. */
function collectSnapshotPluginEntries(
  rows: Pick<
    SnapshotSystemRows,
    "pluginCustomStorageRows" | "moduleRecords" | "moduleValues" |
    "pluginRecords" | "pluginValues" | "pluginScripts" | "botPresetRows"
  >,
): Array<[string, unknown]> {
  const entries: Array<[string, unknown]> = [];
  if (rows.pluginCustomStorageRows.length > 0) {
    const storageEntries: Array<[string, unknown]> =
      rows.pluginCustomStorageRows.map((r) => [r.key, decodeJsonValue(r.value)]);
    entries.push(["pluginCustomStorage", Object.fromEntries(storageEntries)]);
  }

  if (rows.botPresetRows.length > 0) {
    entries.push([
      "botPresets",
      rows.botPresetRows.map((row): SqlRow => {
        const data = asPlainObject(decodeJsonValue(row.data));
        return data
          ? { ...data, id: row.preset_id }
          : { id: row.preset_id, name: row.name };
      }),
    ]);
  }

  if (rows.moduleRecords.length > 0) {
    const rebuiltModules = rebuildSettings(
      rows.moduleRecords.map((r) => ({ key: r.module_id })),
      rows.moduleValues,
    );
    entries.push([
      "modules",
      rows.moduleRecords.map((r) => {
        const rawModule: unknown = Object.getOwnPropertyDescriptor(
          rebuiltModules,
          r.module_id,
        )?.value;
        const parsed = requirePlainObject(rawModule, "module data");
        return { ...parsed, id: r.module_id };
      }),
    ]);
  }

  if (rows.pluginRecords.length > 0) {
    const scriptMap = new Map(
      rows.pluginScripts.map((r) => [r.plugin_id, decodeScript(r.script)]),
    );
    const rebuiltPlugins = rebuildPluginRecords(
      [...rows.pluginRecords],
      rows.pluginValues,
    );
    entries.push([
      "plugins",
      rebuiltPlugins.map((p) => ({
        ...p,
        script: scriptMap.get(String(p.id)) ?? "",
      })),
    ]);
  }
  return entries;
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
/** Bridges raw SQL rows into the JSON row shape the graph rebuild consumes. */
function sqlRows<T extends object>(rows: readonly T[]): SqlRow[] {
  return rows.map((row) => requirePlainObject(row, "snapshot row"));
}

function rebuildSnapshotGraph(
  database: SqlRow,
  rows: SnapshotGraphRows,
): void {
  const { charCore, charRelations, chatCore, chatRelations, messageRows } = rows;
  rebuildDatabaseGraph({
    database,
    characters: sqlRows(charCore.characters),
    chats: sqlRows(chatCore.chats),
    messages: sqlRows(messageRows.messages),
    characterRelations: createCharacterRelations({
      attributes: [...charCore.charAttributes],
      tags: [...charCore.charTags],
      greetings: [...charCore.charGreetings],
      biases: [...charCore.charBiases],
      emotions: [...charCore.charEmotions],
      modules: [...charRelations.charModules],
      groupMembers: [...charRelations.charGroupMembers],
      chatFolders: [...charRelations.charChatFolders],
      scripts: [...charRelations.charScripts],
      sdData: [...charRelations.charSdData],
      assets: [...charRelations.charAssets],
      lore: [...charRelations.charLore],
    }),
    chatRelations: createChatRelations({
      attributes: [...chatCore.chatAttributes],
      suggestions: [...chatCore.chatSuggestions],
      modules: [...chatCore.chatModules],
      scriptState: [...chatCore.chatScriptState],
      bookmarks: [...chatCore.chatBookmarks],
      memory: [...chatRelations.chatMemory],
      lore: [...chatRelations.chatLore],
    }),
    messageRelations: createMessageRelations({
      attributes: [...messageRows.msgAttributes],
      generations: [...messageRows.msgGeneration],
      promptInfos: [...messageRows.msgPromptInfo],
      promptToggles: [...messageRows.msgPromptToggles],
      promptItems: [...messageRows.msgPromptItems],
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

    // Run snapshot reads sequentially on SQLite's single connection so Android
    // never opens 36 concurrent NativeSqlite query pipes and threads at once.
    // Android에서 36개의 NativeSqlite 쿼리 파이프와 스레드를 동시에 열지 않도록
    // 스냅샷 읽기를 SQLite 단일 커넥션에서 순차적으로 실행한다.
    const core = await loadSnapshotCore(trx);
    const modules = await loadSnapshotModules(trx);
    const plugins = await loadSnapshotPlugins(trx);
    const charCore = await loadSnapshotCharacterCore(trx);
    const charRelations = await loadSnapshotCharacterRelations(trx);
    const chatCore = await loadSnapshotChatCore(trx);
    const chatRelations = await loadSnapshotChatRelations(trx);
    const messageRows = await loadSnapshotMessages(trx);

    const database: SqlRow = Object.fromEntries([
      ...collectScalarSettingEntries(core.settingsRows, core.settingValueRows),
      ...collectSnapshotPluginEntries({
        ...core,
        ...modules,
        ...plugins,
      }),
    ]);
    rebuildSnapshotGraph(database, {
      charCore,
      charRelations,
      chatCore,
      chatRelations,
      messageRows,
    });

    return {
      revision,
      database: decodeDatabaseSnapshot(database),
    };
  });
}