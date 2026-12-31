"use strict";

/**
 * One `exportDatabaseSnapshot()` for every vendor.
 *
 * The snapshot is a fixed list of `SELECT *` reads (`SNAPSHOT_TABLES`) plus the
 * same assembly. Only the statement text and JSON/script decoding come from
 * the dialect and driver.
 * 스냅샷은 고정된 테이블 목록 조회와 동일한 조립으로 이루어지므로 한 번만
 * 구현하고, 문장은 방언이, 스크립트 디코딩은 드라이버가 제공한다.
 */

import { z } from "zod";
import type { SqlDialect, SqlRow } from "../../../../drivers/common/sqlDialect.ts";
import {
  botPresetPayloadSchema,
  type BotPresetPayload,
  type StoredBotPresetData,
} from "../../../../drivers/common/domainSchemas.ts";
import {
  buildChatShell,
  createCharacterRelations,
  createChatRelations,
  createMessageRelations,
  rebuildDatabaseGraph,
  rebuildPluginRecords,
} from "../../../../drivers/common/sqlStorageCommon.ts";
import type {
  SettingScalarRow,
  SettingValueRow,
} from "../../../../drivers/common/relationalRows.ts";
import {
  botPresetDataRowSchema,
  characterAssetRowSchema,
  characterAttributeRowSchema,
  characterBiasRowSchema,
  characterChatFolderRowSchema,
  characterCoreRowSchema,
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
  chatCoreRowSchema,
  chatLoreRowSchema,
  chatMemoryRowSchema,
  chatModuleRowSchema,
  chatScriptStateRowSchema,
  chatSuggestionRowSchema,
  messageAttributeRowSchema,
  messageCoreRowSchema,
  messageGenerationRowSchema,
  messagePromptInfoRowSchema,
  messagePromptItemRowSchema,
  messagePromptToggleRowSchema,
  moduleRecordRowSchema,
  pluginRecordRowSchema,
  pluginScriptRowSchema,
  settingScalarRowSchema,
  settingValueRowSchema,
} from "../../../../drivers/common/rowSchemas.ts";
import type { DatabaseGraphSnapshot } from "../../../../drivers/common/sqlStorageGraph.ts";
import {
  rebuildCharacter,
  rebuildMessage,
} from "../../../../drivers/postgres/relationalCodec.ts";
import { rebuildChatSnapshot } from "../../../../drivers/postgres/utils/chat.ts";
import {
  storedModulePayloadSchema,
  type StoredModulePayload,
} from "../../../../drivers/postgres/utils/module.ts";
import { rebuildSettings } from "../../../../drivers/postgres/settingsCodec.ts";
import { SNAPSHOT_TABLES } from "../../../../drivers/common/sqlTables.ts";
import type { PluginMetadata } from "../../../../shared/protocol/domain/pluginTypes.ts";
import type { SettingValue } from "../../../../shared/protocol/domain/settingSchema.ts";

/** Module entry reconstructed for the database snapshot. 데이터베이스 스냅샷용으로 재구성된 모듈 항목. */
export type SnapshotModule = StoredModulePayload & { id: string };

/** Plugin entry reconstructed for the database snapshot. 데이터베이스 스냅샷용으로 재구성된 플러그인 항목. */
export type SnapshotPlugin = Omit<PluginMetadata, "id" | "position"> & {
  script: string;
};

/** Stored scalar/string cell value inside `system.plugin_custom_storage`. `system.plugin_custom_storage`의 저장 셀 값 타입. */
export type SnapshotPluginStorageValue = string | number | boolean | null;

/** Plugin custom storage dictionary reconstructed for the snapshot. 스냅샷용으로 재구성된 플러그인 커스텀 저장소 사전. */
export type SnapshotPluginStorage = Record<string, SnapshotPluginStorageValue>;

/** Database object assembled by `exportDatabaseSnapshotWith`. `exportDatabaseSnapshotWith`가 조립하는 데이터베이스 객체. */
export type SnapshotDatabase = Omit<
  DatabaseGraphSnapshot,
  "modules" | "plugins" | "botPresets" | "botPresetsId" | "pluginCustomStorage"
> & {
  modules?: SnapshotModule[];
  plugins?: SnapshotPlugin[];
  botPresets?: BotPresetPayload[];
  botPresetsId?: number;
  pluginCustomStorage?: SnapshotPluginStorage;
  activeBotPresetId?: string;
};

/** Snapshot response shape shared by the three drivers. */
export type DatabaseSnapshot = {
  revision: number;
  initialized: boolean;
  database: SnapshotDatabase | null;
};

/** Driver-supplied pieces the shared snapshot cannot know about. */
export type SnapshotOptions = {
  /** Reads `revision`/`initialized` inside the same transaction. */
  readMeta: () => Promise<{ revision: number; initialized: boolean }>;
  /** Reads stored author notes. 저장된 작가 노트를 읽는다. */
  readAuthorNotes: () => Promise<DatabaseGraphSnapshot>;
  /**
   * Decodes a stored plugin script. Postgres encodes scripts; the other two
   * vendors store plain text.
   */
  decodeScript?: (value: string) => string;
  /** Decodes plugin storage JSON text; Postgres already returns parsed values. */
  decodePluginStorageValue?: (
    value: SnapshotPluginStorageValue,
  ) => SnapshotPluginStorageValue;
};

/** Schema of one plugin custom storage row. 플러그인 커스텀 저장소 행 하나의 스키마. */
const pluginCustomStorageRowSchema = z.strictObject({
  key: z.string(),
  value: z.union([z.string(), z.number(), z.boolean(), z.null()]),
});

/** Reads a snapshot table from the preloaded row map. 미리 로드된 행 맵에서 스냅샷 테이블을 읽는다. */
type SnapshotReader = (table: string) => SqlRow[];

/**
 * Parses raw SQL rows with the given Zod row schema.
 * 원시 SQL 행 목록을 지정된 Zod 행 스키마로 파싱한다.
 */
function parseRows<TRow>(
  rows: readonly SqlRow[],
  schema: z.ZodType<TRow>,
): TRow[] {
  return rows.map((row) => schema.parse(row));
}

/**
 * Decodes a stored preset payload from its legacy string or object form.
 * 저장된 프리셋 페이로드를 레거시 문자열 또는 객체 형태에서 디코딩한다.
 */
function decodePresetData(value: StoredBotPresetData): BotPresetPayload {
  return botPresetPayloadSchema.parse(
    typeof value === "string" ? parseJsonText(value) : value,
  );
}

/**
 * Projects `system.module_values` rows with `setting_key` expected by `rebuildSettings`.
 * `rebuildSettings`가 요구하는 `setting_key` 별칭으로 `system.module_values` 행을 투영한다.
 */
function withModuleSettingKey(rows: readonly SqlRow[]): SettingValueRow[] {
  return rows.map((row) => {
    if (!("module_id" in row)) {
      throw new Error("Expected module_id column on system.module_values row");
    }
    const { module_id, ...rest } = row;
    return settingValueRowSchema.parse({ ...rest, setting_key: module_id });
  });
}

/**
 * Projects `system.plugin_values` rows with `setting_key` expected by `rebuildSettings`.
 * `rebuildSettings`가 요구하는 `setting_key` 별칭으로 `system.plugin_values` 행을 투영한다.
 */
function withPluginSettingKey(rows: readonly SqlRow[]): SettingValueRow[] {
  return rows.map((row) => {
    if (!("plugin_id" in row)) {
      throw new Error("Expected plugin_id column on system.plugin_values row");
    }
    const { plugin_id, ...rest } = row;
    return settingValueRowSchema.parse({ ...rest, setting_key: plugin_id });
  });
}

/**
 * Builds the `pluginCustomStorage` dictionary from snapshot rows.
 * 스냅샷 행에서 `pluginCustomStorage` 사전을 구성한다.
 */
function buildPluginCustomStorage(
  read: SnapshotReader,
  decodePluginStorageValue: (
    value: SnapshotPluginStorageValue,
  ) => SnapshotPluginStorageValue,
): SnapshotPluginStorage {
  const entries: Array<[string, SnapshotPluginStorageValue]> = parseRows(
    read("system.plugin_custom_storage"),
    pluginCustomStorageRowSchema,
  ).map((row): [string, SnapshotPluginStorageValue] => [
    row.key,
    decodePluginStorageValue(row.value),
  ]);
  return Object.fromEntries(entries);
}

/**
 * Collects scalar root setting rows that have no value-table subtree.
 * 값 테이블 서브트리가 없는 스칼라 루트 설정 행을 수집한다.
 */
function buildScalarSettingFallback(
  settingRows: readonly SettingScalarRow[],
  settingsDatabase: ReturnType<typeof rebuildSettings>,
): DatabaseGraphSnapshot {
  const fallback: Array<[string, SettingValue | null]> = [];
  for (const row of settingRows) {
    if (!Object.prototype.hasOwnProperty.call(settingsDatabase, row.key)) {
      fallback.push([row.key, scalarSettingValue(row)]);
    }
  }
  return Object.fromEntries(fallback);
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

  const settingRows = parseRows(
    read("system.settings"),
    settingScalarRowSchema,
  );
  const settingsDatabase = rebuildSettings(
    settingRows,
    parseRows(read("system.setting_values"), settingValueRowSchema),
  );
  const authorNotes = await options.readAuthorNotes();
  const scalarFallback = buildScalarSettingFallback(
    settingRows,
    settingsDatabase,
  );
  const decodePluginStorageValue =
    options.decodePluginStorageValue ??
    ((value: SnapshotPluginStorageValue): SnapshotPluginStorageValue => value);

  const modules = readModulesSection(settingsDatabase, read);
  const plugins = readPluginsSection(read, options);
  const presets = readBotPresetsSection(settingsDatabase, read);

  const graphBase: DatabaseGraphSnapshot = {
    ...settingsDatabase,
    ...authorNotes,
    ...scalarFallback,
  };
  const rebuilt = applyGraphSection(graphBase, read);

  const database: SnapshotDatabase = {
    ...rebuilt,
    pluginCustomStorage: buildPluginCustomStorage(
      read,
      decodePluginStorageValue,
    ),
    modules,
    plugins,
    botPresets: presets.botPresets,
    botPresetsId: presets.botPresetsId,
  };

  return { revision, initialized: true, database };
}

/**
 * Reads the `modules` section from module record and value rows.
 * 모듈 레코드 행과 값 행에서 `modules` 섹션을 읽는다.
 */
function readModulesSection(
  settingsDatabase: ReturnType<typeof rebuildSettings>,
  read: SnapshotReader,
): SnapshotModule[] {
  const moduleRecords = parseRows(
    read("system.module_records"),
    moduleRecordRowSchema,
  );
  if (moduleRecords.length === 0) {
    const existing = Object.prototype.hasOwnProperty.call(
      settingsDatabase,
      "modules",
    )
      ? settingsDatabase.modules
      : undefined;
    if (Array.isArray(existing)) {
      return existing.map((item) => {
        const parsed = storedModulePayloadSchema.extend({ id: z.string() }).parse(item);
        return parsed;
      });
    }
    return [];
  }
  const rebuiltModules = rebuildSettings(
    moduleRecords.map((row) => ({ key: row.module_id })),
    withModuleSettingKey(read("system.module_values")),
  );
  return moduleRecords.map((row) => {
    const raw = Object.prototype.hasOwnProperty.call(
      rebuiltModules,
      row.module_id,
    )
      ? rebuiltModules[row.module_id]
      : undefined;
    const stored = storedModulePayloadSchema.parse(raw);
    return { ...stored, id: row.module_id };
  });
}

/**
 * Projects a plugin metadata record onto its snapshot representation without `id` or `position`.
 * 플러그인 메타데이터 레코드를 `id`와 `position`을 제외한 스냅샷 표현으로 투영한다.
 */
function toSnapshotPlugin(
  plugin: PluginMetadata,
  script: string,
): SnapshotPlugin {
  return {
    name: plugin.name,
    arguments: plugin.arguments,
    realArg: plugin.realArg,
    customLink: plugin.customLink,
    argMeta: plugin.argMeta,
    ...(plugin.displayName !== undefined
      ? { displayName: plugin.displayName }
      : {}),
    ...(plugin.version !== undefined ? { version: plugin.version } : {}),
    ...(plugin.versionOfPlugin !== undefined
      ? { versionOfPlugin: plugin.versionOfPlugin }
      : {}),
    ...(plugin.updateURL !== undefined ? { updateURL: plugin.updateURL } : {}),
    ...(plugin.enabled !== undefined ? { enabled: plugin.enabled } : {}),
    ...(plugin.allowedIPC !== undefined
      ? { allowedIPC: plugin.allowedIPC }
      : {}),
    script,
  };
}

/**
 * Reads the `plugins` section, attaching each plugin's decoded script.
 * 각 플러그인의 디코드된 스크립트를 붙여 `plugins` 섹션을 읽는다.
 */
function readPluginsSection(
  read: SnapshotReader,
  options: SnapshotOptions,
): SnapshotPlugin[] {
  const decodeScript = options.decodeScript ?? ((value: string) => value);
  const pluginScriptMap = new Map<string, string>(
    parseRows(read("system.plugin_scripts"), pluginScriptRowSchema).map(
      (row): [string, string] => [
        row.plugin_id,
        decodeScript(row.script),
      ],
    ),
  );
  return rebuildPluginRecords(
    parseRows(read("system.plugin_records"), pluginRecordRowSchema),
    withPluginSettingKey(read("system.plugin_values")),
  ).map((plugin) => {
    const script = pluginScriptMap.get(plugin.id);
    if (script === undefined) {
      throw new Error(`Plugin script is missing: ${plugin.id}`);
    }
    return toSnapshotPlugin(plugin, script);
  });
}

/**
 * Reads the `botPresets` section and resolves the active preset position.
 * `botPresets` 섹션을 읽고 활성 프리셋 위치를 결정한다.
 */
function readBotPresetsSection(
  settingsDatabase: ReturnType<typeof rebuildSettings>,
  read: SnapshotReader,
): { botPresets: BotPresetPayload[]; botPresetsId: number } {
  const presetRows = parseRows(
    read("system.bot_presets"),
    botPresetDataRowSchema,
  );
  if (presetRows.length === 0) {
    const existingPresets = Object.prototype.hasOwnProperty.call(
      settingsDatabase,
      "botPresets",
    )
      ? settingsDatabase.botPresets
      : undefined;
    const existingPresetId = Object.prototype.hasOwnProperty.call(
      settingsDatabase,
      "botPresetsId",
    )
      ? settingsDatabase.botPresetsId
      : undefined;
    return {
      botPresets: Array.isArray(existingPresets)
        ? existingPresets.map((item) => botPresetPayloadSchema.parse(item))
        : [],
      botPresetsId:
        typeof existingPresetId === "number" ? existingPresetId : 0,
    };
  }
  const botPresets = presetRows.map((row) => decodePresetData(row.data));
  const activeId = Object.prototype.hasOwnProperty.call(
    settingsDatabase,
    "activeBotPresetId",
  )
    ? settingsDatabase.activeBotPresetId
    : undefined;
  const botPresetsId = Math.max(
    0,
    presetRows.findIndex((row) => row.preset_id === activeId),
  );
  return { botPresets, botPresetsId };
}

/**
 * Builds character relation collections from snapshot rows.
 * 스냅샷 행에서 캐릭터 관계 컬렉션을 구성한다.
 */
function readCharacterRelations(read: SnapshotReader) {
  return createCharacterRelations({
    attributes: parseRows(
      read("character.attributes"),
      characterAttributeRowSchema,
    ),
    tags: parseRows(read("character.tags"), characterTagRowSchema),
    greetings: parseRows(
      read("character.greetings"),
      characterGreetingRowSchema,
    ),
    biases: parseRows(read("character.biases"), characterBiasRowSchema),
    emotions: parseRows(
      read("character.emotions"),
      characterEmotionRowSchema,
    ),
    modules: parseRows(
      read("character.modules"),
      characterModuleRowSchema,
    ),
    groupMembers: parseRows(
      read("character.group_members"),
      characterGroupMemberRowSchema,
    ),
    chatFolders: parseRows(
      read("character.chat_folders"),
      characterChatFolderRowSchema,
    ),
    scripts: parseRows(
      read("character.scripts"),
      characterScriptRowSchema,
    ),
    sdData: parseRows(
      read("character.sd_data"),
      characterSdRowSchema,
    ),
    assets: parseRows(read("character.assets"), characterAssetRowSchema),
    lore: parseRows(
      read("character.lore_entries"),
      characterLoreRowSchema,
    ),
  });
}

/**
 * Builds chat relation collections from snapshot rows.
 * 스냅샷 행에서 채팅 관계 컬렉션을 구성한다.
 */
function readChatRelations(read: SnapshotReader) {
  return createChatRelations({
    attributes: parseRows(
      read("chat.attributes"),
      chatAttributeRowSchema,
    ),
    suggestions: parseRows(
      read("chat.suggestions"),
      chatSuggestionRowSchema,
    ),
    modules: parseRows(read("chat.modules"), chatModuleRowSchema),
    scriptState: parseRows(
      read("chat.script_state"),
      chatScriptStateRowSchema,
    ),
    bookmarks: parseRows(
      read("chat.bookmarks"),
      chatBookmarkRowSchema,
    ),
    memory: parseRows(read("chat.memory"), chatMemoryRowSchema),
    lore: parseRows(read("chat.lore_entries"), chatLoreRowSchema),
  });
}

/**
 * Builds message relation collections from snapshot rows.
 * 스냅샷 행에서 메시지 관계 컬렉션을 구성한다.
 */
function readMessageRelations(read: SnapshotReader) {
  return createMessageRelations({
    attributes: parseRows(
      read("chat.message_attributes"),
      messageAttributeRowSchema,
    ),
    generations: parseRows(
      read("chat.message_generation"),
      messageGenerationRowSchema,
    ),
    promptInfos: parseRows(
      read("chat.message_prompt_info"),
      messagePromptInfoRowSchema,
    ),
    promptToggles: parseRows(
      read("chat.message_prompt_toggles"),
      messagePromptToggleRowSchema,
    ),
    promptItems: parseRows(
      read("chat.message_prompt_items"),
      messagePromptItemRowSchema,
    ),
  });
}

/**
 * Rebuilds the character/chat/message graph inside the assembled database.
 * 조립된 데이터베이스 안에서 캐릭터/채팅/메시지 그래프를 재구성한다.
 */
function applyGraphSection(
  database: DatabaseGraphSnapshot,
  read: SnapshotReader,
): DatabaseGraphSnapshot {
  return rebuildDatabaseGraph({
    database,
    characters: parseRows(
      read("character.characters"),
      characterCoreRowSchema,
    ),
    chats: parseRows(read("chat.chats"), chatCoreRowSchema),
    messages: parseRows(read("chat.messages"), messageCoreRowSchema),
    characterRelations: readCharacterRelations(read),
    chatRelations: readChatRelations(read),
    messageRelations: readMessageRelations(read),
    rebuildCharacter,
    rebuildChat: rebuildChatSnapshot,
    rebuildMessage,
  });
}

/**
 * Decodes one scalar settings row. `updated_at` and other columns are ignored;
 * this is the same rule the drivers used for root settings without value rows.
 */
function scalarSettingValue(row: SettingScalarRow): SettingValue | null {
  if (row.bool_val !== null) return row.bool_val;
  if (row.num_val !== null) return row.num_val;
  if (row.text_val === null) return null;
  return row.text_val;
}

/**
 * Parses JSON text, falling back to the raw text when malformed.
 * JSON 텍스트를 파싱하며 형식이 잘못되면 원시 텍스트로 폴백한다.
 */
function parseJsonText(text: string): unknown {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch {
    return text;
  }
}

/** Re-exported so drivers can build the empty shell without importing twice. */
export { buildChatShell };
