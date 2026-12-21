"use strict";

/**
 * One `exportDatabaseSnapshot()` for every vendor.
 *
 * The snapshot is a fixed list of `SELECT *` reads (`SNAPSHOT_TABLES`) plus the
 * same assembly: settings, modules, plugins, presets, plugin storage and the
 * character/chat/message graph. Only the statement text and the JSON/script
 * decoding differ, and those come from the dialect and the driver.
 * 스냅샷은 고정된 테이블 목록 조회와 동일한 조립으로 이루어지므로 한 번만
 * 구현하고, 문장은 방언이, 스크립트 디코딩은 드라이버가 제공합니다.
 */

import type { SqlDialect, SqlRow } from "../../../../drivers/common/sqlDialect.ts";
import type { JsonValue } from "../../../../shared/protocol/json.ts";
import { parseJsonValue } from "../../../../shared/protocol/jsonValue.ts";
import {
  buildChatShell,
  createCharacterRelations,
  createChatRelations,
  createMessageRelations,
  rebuildDatabaseGraph,
  rebuildPluginRecords,
} from "../../../../drivers/common/sqlStorageCommon.ts";
import { asRows, decodePresetData } from "../../../../drivers/common/relationalRows.ts";
import { botPresetDataRowSchema, characterAttributeRowSchema, characterBiasRowSchema, characterChatFolderRowSchema, characterCoreRowSchema, characterEmotionRowSchema, characterGreetingRowSchema, characterGroupMemberRowSchema, characterLoreRowSchema, characterModuleRowSchema, characterScriptRowSchema, characterSdRowSchema, characterTagRowSchema, chatAttributeRowSchema, chatBookmarkRowSchema, chatLoreRowSchema, chatMemoryRowSchema, chatModuleRowSchema, chatScriptStateRowSchema, chatSuggestionRowSchema, messageAttributeRowSchema, messageGenerationRowSchema, messagePromptInfoRowSchema, messagePromptItemRowSchema, messagePromptToggleRowSchema, moduleRecordRowSchema, pluginRecordRowSchema, pluginScriptRowSchema, settingScalarRowSchema, settingValueRowSchema, sqlObjectRowSchema } from "../../../../drivers/common/rowSchemas.ts";
import {
  rebuildCharacter,
  rebuildMessage,
} from "../../../../drivers/postgres/relationalCodec.ts";
import { rebuildChatSnapshot } from "../../../../drivers/postgres/utils/chat.ts";
import { rebuildSettings } from "../../../../drivers/postgres/settingsCodec.ts";
import { SNAPSHOT_TABLES } from "../../../../drivers/common/sqlTables.ts";

/** Snapshot response shape shared by the three drivers. */
export type DatabaseSnapshot = {
  revision: number;
  initialized: boolean;
  database: SqlRow | null;
};

/** Driver-supplied pieces the shared snapshot cannot know about. */
export type SnapshotOptions = {
  /** Reads `revision`/`initialized` inside the same transaction. */
  readMeta: () => Promise<{ revision: number; initialized: boolean }>;
  /** Reads the author notes rows through the vendor's `authorNoteSql` adapter. */
  readAuthorNotes: () => Promise<SqlRow>;
  /**
   * Decodes a stored plugin script. Postgres encodes scripts; the other two
   * vendors store plain text.
   */
  decodeScript?: (value: string) => string;
  /** Decodes plugin storage JSON text; Postgres already returns parsed values. */
  decodePluginStorageValue?: (value: JsonValue) => JsonValue;
};

/** Reads one snapshot table out of the preloaded row map. 미리 로드된 행 맵에서 하나의 스냅샷 테이블을 읽습니다. */
type SnapshotReader = (table: string) => SqlRow[];

/** Alias used by `rebuildSettings`: relation tables store `<x>_id AS setting_key`. */
function withSettingKey(rows: readonly SqlRow[], idColumn: string): SqlRow[] {
  return rows.map((row) => ({ ...row, setting_key: row[idColumn] }));
}

/**
 * Reads every snapshot table through the dialect and assembles the database.
 * The caller owns the transaction and the meta read so that the snapshot stays
 * consistent with the revision it reports.
 */
export async function exportDatabaseSnapshotWith(
  dialect: SqlDialect,
  options: SnapshotOptions,
): Promise<DatabaseSnapshot> {
  const { revision, initialized } = await options.readMeta();
  if (!initialized) return { revision, initialized: false, database: null };

  const rows = new Map<string, SqlRow[]>();
  for (const table of SNAPSHOT_TABLES) {
    rows.set(table, await dialect.selectOrdered(table));
  }

  const read: SnapshotReader = (table) => rows.get(table) ?? [];

  const settingsDatabase = rebuildSettings(
    asRows(read("system.settings"), settingScalarRowSchema),
    asRows(read("system.setting_values"), settingValueRowSchema),
  );
  // Root settings that have no value rows still need their scalar column.
  for (const row of read("system.settings")) {
    const key = String(row.key);
    if (!Object.prototype.hasOwnProperty.call(settingsDatabase, key)) {
      settingsDatabase[key] = scalarSettingValue(row);
    }
  }

  const database: SqlRow = {
    ...settingsDatabase,
    ...(await options.readAuthorNotes()),
  };

  const decodePluginStorageValue =
    options.decodePluginStorageValue ?? ((value: JsonValue) => value);
  database.pluginCustomStorage = Object.fromEntries(
    read("system.plugin_custom_storage").map((row) => [
      String(row.key),
      decodePluginStorageValue(row.value),
    ]),
  );

  applyModulesSection(database, read);
  applyPluginsSection(database, read, options);
  applyBotPresetsSection(database, read);
  applyGraphSection(database, read);

  return { revision, initialized: true, database };
}

/**
 * Fills the `modules` section from the module record and value rows.
 * 모듈 레코드 행과 값 행에서 `modules` 섹션을 채웁니다.
 */
function applyModulesSection(database: SqlRow, read: SnapshotReader): void {
  const moduleRecords = asRows(read("system.module_records"), moduleRecordRowSchema);
  if (moduleRecords.length === 0) {
    database.modules = database.modules || [];
    return;
  }
  const rebuiltModules = rebuildSettings(
    moduleRecords.map((row) => ({ key: row.module_id })),
    asRows(
      withSettingKey(read("system.module_values"), "module_id"),
      settingValueRowSchema),
  );
  database.modules = moduleRecords.map((row) => ({
    ...decodePresetData(rebuiltModules[row.module_id]),
    id: row.module_id,
  }));
}

/**
 * Fills the `plugins` section, attaching each plugin's decoded script.
 * 각 플러그인의 디코드된 스크립트를 붙여 `plugins` 섹션을 채웁니다.
 */
function applyPluginsSection(
  database: SqlRow,
  read: SnapshotReader,
  options: SnapshotOptions,
): void {
  const decodeScript = options.decodeScript ?? ((value: string) => value);
  const pluginScriptMap = new Map<string, string>(
    asRows(read("system.plugin_scripts"), pluginScriptRowSchema).map((row) => [
      row.plugin_id,
      decodeScript(row.script),
    ]),
  );
  database.plugins = rebuildPluginRecords(
    asRows(read("system.plugin_records"), pluginRecordRowSchema),
    asRows(
      withSettingKey(read("system.plugin_values"), "plugin_id"),
      settingValueRowSchema),
  ).map((plugin) => {
    const script = pluginScriptMap.get(plugin.id);
    if (script === undefined) {
      throw new Error(`Plugin script is missing: ${plugin.id}`);
    }

    const metadata: SqlRow = { ...plugin };
    delete metadata.id;
    delete metadata.position;
    return { ...metadata, script };
  });
}

/**
 * Fills the `botPresets` section and resolves the active preset position.
 * `botPresets` 섹션을 채우고 활성 프리셋 위치를 결정합니다.
 */
function applyBotPresetsSection(database: SqlRow, read: SnapshotReader): void {
  const presetRows = asRows(read("system.bot_presets"), botPresetDataRowSchema);
  if (presetRows.length === 0) {
    database.botPresets = database.botPresets || [];
    database.botPresetsId = database.botPresetsId || 0;
    return;
  }
  database.botPresets = presetRows.map((row) => {
    const rest: SqlRow = { ...decodePresetData(row.data) };
    delete rest.id;
    return rest;
  });
  const activeId = database.activeBotPresetId;
  database.botPresetsId = Math.max(
    0,
    presetRows.findIndex((row) => row.preset_id === activeId),
  );
}

/**
 * Rebuilds the character/chat/message graph inside the assembled database.
 * 조립된 데이터베이스 안에서 캐릭터/채팅/메시지 그래프를 재구성합니다.
 */
function applyGraphSection(database: SqlRow, read: SnapshotReader): void {
  const characterRelations = createCharacterRelations({
    attributes: asRows(read("character.attributes"), characterAttributeRowSchema),
    tags: asRows(read("character.tags"), characterTagRowSchema),
    greetings: asRows(read("character.greetings"), characterGreetingRowSchema),
    biases: asRows(read("character.biases"), characterBiasRowSchema),
    emotions: asRows(read("character.emotions"), characterEmotionRowSchema),
    modules: asRows(read("character.modules"), characterModuleRowSchema),
    groupMembers: asRows(
      read("character.group_members"),
      characterGroupMemberRowSchema),
    chatFolders: asRows(read("character.chat_folders"), characterChatFolderRowSchema),
    scripts: asRows(read("character.scripts"), characterScriptRowSchema),
    sdData: asRows(read("character.sd_data"), characterSdRowSchema),
    assets: asRows(read("character.assets"), sqlObjectRowSchema),
    lore: asRows(read("character.lore_entries"), characterLoreRowSchema),
  });
  const chatRelations = createChatRelations({
    attributes: asRows(read("chat.attributes"), chatAttributeRowSchema),
    suggestions: asRows(read("chat.suggestions"), chatSuggestionRowSchema),
    modules: asRows(read("chat.modules"), chatModuleRowSchema),
    scriptState: asRows(read("chat.script_state"), chatScriptStateRowSchema),
    bookmarks: asRows(read("chat.bookmarks"), chatBookmarkRowSchema),
    memory: asRows(read("chat.memory"), chatMemoryRowSchema),
    lore: asRows(read("chat.lore_entries"), chatLoreRowSchema),
  });
  const messageRelations = createMessageRelations({
    attributes: asRows(read("chat.message_attributes"), messageAttributeRowSchema),
    generations: asRows(read("chat.message_generation"), messageGenerationRowSchema),
    promptInfos: asRows(read("chat.message_prompt_info"), messagePromptInfoRowSchema),
    promptToggles: asRows(
      read("chat.message_prompt_toggles"),
      messagePromptToggleRowSchema),
    promptItems: asRows(
      read("chat.message_prompt_items"),
      messagePromptItemRowSchema),
  });

  rebuildDatabaseGraph({
    database,
    characters: asRows(read("character.characters"), characterCoreRowSchema),
    chats: asRows(read("chat.chats"), sqlObjectRowSchema),
    messages: asRows(read("chat.messages"), sqlObjectRowSchema),
    characterRelations,
    chatRelations,
    messageRelations,
    rebuildCharacter,
    rebuildChat: rebuildChatSnapshot,
    rebuildMessage,
  });
}

/**
 * Decodes one scalar settings row. `updated_at` and other columns are ignored;
 * this is the same rule the drivers used for root settings without value rows.
 */
function scalarSettingValue(row: SqlRow): JsonValue {
  if (row.bool_val !== null) return row.bool_val;
  if (row.num_val !== null) return row.num_val;
  if (row.text_val === null) return null;
  const text = String(row.text_val);
  if (text.startsWith("{") || text.startsWith("[") || text === "null") {
    return parseJsonText(text);
  }

  return text;
}

/**
 * Parses JSON text, falling back to the raw text when it is malformed.
 * JSON 텍스트를 파싱하며, 형식이 잘못된 경우 원시 텍스트로 폴백합니다.
 */
function parseJsonText(text: string): JsonValue {
  try {
    const parsed: unknown = JSON.parse(text);
    return parseJsonValue(parsed);
  } catch {
    return text;
  }
}

/** Re-exported so drivers can build the empty shell without importing twice. */
export { buildChatShell };