import type { Kysely, Transaction } from "kysely";
import type { z } from "zod";
import type { Database } from "../../../shared/protocol/domain/legacy/database.ts";
import type { SqlDatabaseSnapshotResult } from "../../../shared/storage/src/sqlStorage.ts";
import {
  createCharacterRelations,
  createChatRelations,
  createMessageRelations,
  rebuildDatabaseGraph,
  rebuildPluginRecords,
} from "../../common/sqlStorageCommon.ts";
import { asPlainObject } from "../../common/valueGuards.ts";
import { decodeDatabaseSnapshot } from "../../common/legacyDatabaseSnapshot.ts";
import { withProperty } from "../../common/fieldProjection.ts";
import {
  characterAssetRowSchema,
  characterAttributeRowSchema,
  characterBiasRowSchema,
  characterChatFolderRowSchema,
  characterEmotionRowSchema,
  characterGreetingRowSchema,
  characterGroupMemberRowSchema,
  characterLoreRowSchema,
  characterModuleRowSchema,
  characterScriptRowSchema,
  characterSdRowSchema,
  characterTagRowSchema,
  chatAttributeRowSchema,
  chatBookmarkRowSchema,
  chatLoreRowSchema,
  chatMemoryRowSchema,
  chatModuleRowSchema,
  chatScriptStateRowSchema,
  chatSuggestionRowSchema,
  messageAttributeRowSchema,
  messageGenerationRowSchema,
  messagePromptInfoRowSchema,
  messagePromptItemRowSchema,
  messagePromptToggleRowSchema,
} from "../../common/rowSchemas.ts";
import { decodeJsonValue, decodeScript } from "../jsonCodec.ts";
import { rebuildCharacter, rebuildMessage } from "../relationalCodec.ts";
import { rebuildSettings } from "../settingsCodec.ts";
import type { PostgresDatabase } from "../type.ts";
import { rebuildChatSnapshot } from "./chat.ts";
import { storedModulePayloadSchema } from "./module.ts";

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
type SnapshotSystemRows = Awaited<ReturnType<typeof loadSnapshotCore>> &
  Awaited<ReturnType<typeof loadSnapshotModules>> &
  Awaited<ReturnType<typeof loadSnapshotPlugins>>;

/**
 * Reads one own property from an opaque object.
 * 불투명한 객체에서 자체 속성 하나를 읽는다.
 *
 * @param value - Object to inspect. 검사할 객체.
 * @param key - Property name to read. 읽을 속성 이름.
 * @returns The property value, or `undefined` when absent. 속성 값 또는 없으면 `undefined`.
 */
function readProperty(value: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}

/** Collects scalar settings entries of the snapshot database. */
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
  for (const key of Object.keys(rebuilt)) {
    entries.push([key, readProperty(rebuilt, key)]);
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
      rows.botPresetRows.map((row) => {
        const data = asPlainObject(decodeJsonValue(row.data));
        return data ? { ...data, id: row.preset_id } : { id: row.preset_id, name: row.name };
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
        const stored = storedModulePayloadSchema.parse(
          readProperty(rebuiltModules, r.module_id),
        );
        return { ...stored, id: r.module_id };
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

/** Parses raw SQL rows with a concrete row schema. 구체 행 스키마로 원시 SQL 행을 파싱한다. */
function parseRows<TRow>(
  rows: readonly object[],
  schema: z.ZodType<TRow>,
): TRow[] {
  return rows.map((row) => schema.parse(row));
}

/** Snapshot database assembled before the relational graph is attached. */
type SnapshotDatabase = Omit<Partial<Database>, "characters">;

/** Builds the character relation row groups from snapshot rows. */
function buildCharacterRelations(
  core: SnapshotGraphRows["charCore"],
  relations: SnapshotGraphRows["charRelations"],
): ReturnType<typeof createCharacterRelations> {
  return createCharacterRelations({
    attributes: parseRows(
      core.charAttributes,
      characterAttributeRowSchema,
    ),
    tags: parseRows(core.charTags, characterTagRowSchema),
    greetings: parseRows(core.charGreetings, characterGreetingRowSchema),
    biases: parseRows(core.charBiases, characterBiasRowSchema),
    emotions: parseRows(core.charEmotions, characterEmotionRowSchema),
    modules: parseRows(
      relations.charModules,
      characterModuleRowSchema,
    ),
    groupMembers: parseRows(
      relations.charGroupMembers,
      characterGroupMemberRowSchema,
    ),
    chatFolders: parseRows(
      relations.charChatFolders,
      characterChatFolderRowSchema,
    ),
    scripts: parseRows(relations.charScripts, characterScriptRowSchema),
    sdData: parseRows(relations.charSdData, characterSdRowSchema),
    assets: parseRows(relations.charAssets, characterAssetRowSchema),
    lore: parseRows(relations.charLore, characterLoreRowSchema),
  });
}

/** Builds the chat relation row groups from snapshot rows. */
function buildChatRelations(
  core: SnapshotGraphRows["chatCore"],
  relations: SnapshotGraphRows["chatRelations"],
): ReturnType<typeof createChatRelations> {
  return createChatRelations({
    attributes: parseRows(core.chatAttributes, chatAttributeRowSchema),
    suggestions: parseRows(core.chatSuggestions, chatSuggestionRowSchema),
    modules: parseRows(core.chatModules, chatModuleRowSchema),
    scriptState: parseRows(
      core.chatScriptState,
      chatScriptStateRowSchema,
    ),
    bookmarks: parseRows(core.chatBookmarks, chatBookmarkRowSchema),
    memory: parseRows(relations.chatMemory, chatMemoryRowSchema),
    lore: parseRows(relations.chatLore, chatLoreRowSchema),
  });
}

/** Builds the message relation row groups from snapshot rows. */
function buildMessageRelations(
  rows: SnapshotGraphRows["messageRows"],
): ReturnType<typeof createMessageRelations> {
  return createMessageRelations({
    attributes: parseRows(rows.msgAttributes, messageAttributeRowSchema),
    generations: parseRows(rows.msgGeneration, messageGenerationRowSchema),
    promptInfos: parseRows(rows.msgPromptInfo, messagePromptInfoRowSchema),
    promptToggles: parseRows(
      rows.msgPromptToggles,
      messagePromptToggleRowSchema,
    ),
    promptItems: parseRows(rows.msgPromptItems, messagePromptItemRowSchema),
  });
}

/** Rebuilds the relational graph sections of the snapshot database. */
function rebuildSnapshotGraph(
  database: SnapshotDatabase,
  rows: SnapshotGraphRows,
): SnapshotDatabase {
  const { charCore, charRelations, chatCore, chatRelations, messageRows } = rows;
  return rebuildDatabaseGraph({
    database,
    characters: [...charCore.characters],
    chats: [...chatCore.chats],
    messages: messageRows.messages.map((row) => ({
      ...row,
      content_binary:
        row.content_binary === null ? null : Buffer.from(row.content_binary),
    })),
    characterRelations: buildCharacterRelations(charCore, charRelations),
    chatRelations: buildChatRelations(chatCore, chatRelations),
    messageRelations: buildMessageRelations(messageRows),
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

    const snapshotEntries: Array<[string, unknown]> = [
      ...collectScalarSettingEntries(core.settingsRows, core.settingValueRows),
      ...collectSnapshotPluginEntries({
        ...core,
        ...modules,
        ...plugins,
      }),
    ];
    let database: SnapshotDatabase = {};
    for (const [key, value] of snapshotEntries) {
      database = withProperty(database, key, value);
    }
    const completeDatabase = rebuildSnapshotGraph(database, {
      charCore,
      charRelations,
      chatCore,
      chatRelations,
      messageRows,
    });

    return {
      revision,
      database: decodeDatabaseSnapshot(completeDatabase),
    };
  });
}