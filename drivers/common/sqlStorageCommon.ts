"use strict";

import type { PluginMetadata } from "../../shared/protocol/domain/pluginTypes.ts";
import type { Message } from "../../shared/protocol/domain/database.ts";
import type {
  ChatShellRow,
  MessageGenerationRow,
  MessagePromptInfoRow,
  PluginRecordRow,
} from "./relationalRows.ts";
import {
  rebuildDatabaseGraph,
  type CharacterRelationRows,
  type CharacterRowGroups,
  type ChatRelationRows,
  type ChatRowGroups,
  type MessageRelationRows,
  type MessageRowGroups,
} from "./sqlStorageGraph.ts";
import { buildPluginMetadata } from "./domainSchemas.ts";
import {
  rebuildSettings,
  type SettingValueRowLike,
} from "../postgres/settingsCodec.ts";

import protocolSettings from "../../shared/protocol/settings.ts";
const {
  DEFERRED_SETTING_KEYS,
  DEFERRED_STARTUP_SETTING_KEYS,
  PROMPT_SETTING_KEYS,
  LEGACY_PERSONA_MIRROR_KEYS,
  DOMAIN_STORE_SETTING_KEYS,
  NON_SETTINGS_ROOT_KEYS,
  BOOTSTRAP_SETTING_KEYS,
} = protocolSettings;
const SETTINGS_STORE_EXCLUDED_KEYS: readonly string[] = [
  ...new Set([...NON_SETTINGS_ROOT_KEYS, ...DOMAIN_STORE_SETTING_KEYS]),
];

/**
 * Groups typed SQL rows by a single string foreign-key column.
 * 단일 문자열 외래 키 컬럼을 기준으로 타입 지정 SQL 행을 그룹화한다.
 *
 * @param rows - Source SQL rows. 원본 SQL 행 목록.
 * @param key - Column name to group by. 그룹 기준 컬럼 이름.
 * @returns Map from foreign-key value to matching rows. 외래 키별 행 맵.
 */
function groupRows<TRow, K extends keyof TRow>(
  rows: readonly TRow[],
  key: K,
): Map<TRow[K], TRow[]> {
  const grouped = new Map<TRow[K], TRow[]>();
  for (const row of rows) {
    const id = row[key];
    const items = grouped.get(id) ?? [];
    items.push(row);
    grouped.set(id, items);
  }
  return grouped;
}

function groupMessageRows<
  T extends { chat_id: string; message_id: string },
>(rows: readonly T[]): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const row of rows) {
    const key = `${row.chat_id}\0${row.message_id}`;
    const items = grouped.get(key) ?? [];
    items.push(row);
    grouped.set(key, items);
  }
  return grouped;
}

/** Chat entry carrying only the columns of the chat shell query. */
type ChatShell = {
  id: string;
  name: string;
  note: string;
  folderId: string | null;
  lastDate: number | string | null;
  message: Message[];
  messagesLoaded: boolean;
  messagesFullyLoaded: boolean;
  detailsLoaded: boolean;
};

function buildChatShell(row: ChatShellRow): ChatShell {
  return {
    id: row.id,
    name: row.name || "",
    note: row.note || "",
    folderId: row.folder_id,
    lastDate: row.last_message_time,
    message: [],
    messagesLoaded: false,
    messagesFullyLoaded: false,
    detailsLoaded: false,
  };
}

function createCharacterRelations({
  attributes,
  tags,
  greetings,
  biases,
  emotions,
  modules,
  groupMembers,
  chatFolders,
  scripts,
  sdData,
  assets,
  lore,
}: CharacterRelationRows): CharacterRowGroups {
  return {
    attributes: groupRows(attributes, "character_id"),
    tags: groupRows(tags, "character_id"),
    greetings: groupRows(greetings, "character_id"),
    biases: groupRows(biases, "character_id"),
    emotions: groupRows(emotions, "character_id"),
    modules: groupRows(modules, "character_id"),
    groupMembers: groupRows(groupMembers, "group_id"),
    chatFolders: groupRows(chatFolders, "character_id"),
    scripts: groupRows(scripts, "character_id"),
    sdData: groupRows(sdData, "character_id"),
    assets: groupRows(assets, "character_id"),
    lore: groupRows(lore, "character_id"),
  };
}

function createChatRelations({
  attributes,
  suggestions,
  modules,
  scriptState,
  bookmarks,
  memory,
  lore,
}: ChatRelationRows): ChatRowGroups {
  return {
    attributes: groupRows(attributes, "chat_id"),
    suggestions: groupRows(suggestions, "chat_id"),
    modules: groupRows(modules, "chat_id"),
    scriptState: groupRows(scriptState, "chat_id"),
    bookmarks: groupRows(bookmarks, "chat_id"),
    memory: groupRows(memory, "chat_id"),
    lore: groupRows(lore, "chat_id"),
  };
}

function createMessageRelations({
  attributes,
  generations,
  promptInfos,
  promptToggles,
  promptItems,
}: MessageRelationRows): MessageRowGroups {
  const messageKey = (row: { chat_id: string; message_id: string }) =>
    `${row.chat_id}\0${row.message_id}`;
  return {
    attributes: groupMessageRows(attributes),
    generation: new Map(
      generations.map((row): [string, MessageGenerationRow] => [
        messageKey(row),
        row,
      ]),
    ),
    promptInfo: new Map(
      promptInfos.map((row): [string, MessagePromptInfoRow] => [
        messageKey(row),
        row,
      ]),
    ),
    promptToggles: groupMessageRows(promptToggles),
    promptItems: groupMessageRows(promptItems),
  };
}

type PluginExtensionData = Pick<
  PluginMetadata,
  "arguments" | "realArg" | "customLink" | "argMeta"
> & { allowedIPC: string[] };

/** Extension columns of one `system.plugin_values`-backed plugin record. */
function pluginExtensionData(data: PluginMetadata): PluginExtensionData {
  return {
    arguments: data.arguments,
    realArg: data.realArg,
    customLink: data.customLink,
    argMeta: data.argMeta,
    allowedIPC: data.allowedIPC ?? [],
  };
}

/** Rebuilds plugin metadata from its record rows and extension values. */
function rebuildPluginRecords(
  records: readonly PluginRecordRow[],
  valueRows: readonly SettingValueRowLike[],
): PluginMetadata[] {
  const extension = rebuildSettings(
    records.map((row) => ({ key: row.plugin_id })),
    valueRows,
  );
  return records.map((row) =>
    buildPluginMetadata(row, extension[row.plugin_id]),
  );
}

/** Pattern the database explorer accepts for table and column names. */
const DB_EXPLORER_IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Builds the database-explorer identifier validator with vendor-specific error wording.
 * 벤더별 에러 타입과 문구로 데이터베이스 탐색기 식별자 검증기를 만든다.
 */
function createDbExplorerIdentifierValidator(options: {
  PayloadError: new (message?: string) => Error;
  tooLong: (field: string) => string;
  invalid: (field: string) => string;
}): (value: string, field: string) => string {
  return (value, field) => {
    if (value.length === 0 || value.length > 128) {
      throw new options.PayloadError(options.tooLong(field));
    }

    const parts = value.split(".");
    if (parts.length === 1 && DB_EXPLORER_IDENTIFIER_PATTERN.test(parts[0])) {
      return value;
    }

    if (
      parts.length === 2 &&
      DB_EXPLORER_IDENTIFIER_PATTERN.test(parts[0]) &&
      DB_EXPLORER_IDENTIFIER_PATTERN.test(parts[1])
    ) {
      return value;
    }

    throw new options.PayloadError(options.invalid(field));
  };
}

/** Scalar columns shared by every vendor's settings row. */
type ScalarSettingColumns<TBoolean> = {
  text_val: string | null;
  num_val: number | null;
  bool_val: TBoolean | null;
};

/** Scalar settings row shared by every vendor, with a vendor boolean column. */
type ScalarSettingRow<TBoolean> = ScalarSettingColumns<TBoolean> & {
  key: string;
};

/**
 * Builds scalar setting column mappers around a vendor's boolean encoding.
 * 벤더별 불리언 인코딩에 맞춘 스칼라 설정 컬럼 매퍼를 만든다.
 */
function createSettingColumnMappers<TBoolean>(options: {
  encodeBool: (value: boolean) => TBoolean;
  decodeBool: (value: TBoolean) => boolean;
  /** Drivers that hand `num_val` back as a string need `Number`. */
  decodeNumber?: (value: number) => number;
}) {
  function mapSettingValueToColumns(
    value: unknown,
  ): ScalarSettingColumns<TBoolean> {
    if (typeof value === "boolean") {
      return {
        text_val: null,
        num_val: null,
        bool_val: options.encodeBool(value),
      };
    }

    if (typeof value === "number" && Number.isFinite(value)) {
      return { text_val: null, num_val: value, bool_val: null };
    }

    if (typeof value === "string") {
      return { text_val: value, num_val: null, bool_val: null };
    }

    return { text_val: null, num_val: null, bool_val: null };
  }

  function mapColumnsToSettingValue(
    row: Omit<ScalarSettingRow<TBoolean>, "key">,
  ): unknown {
    if (row.bool_val !== null) return options.decodeBool(row.bool_val);
    if (row.num_val !== null) {
      return options.decodeNumber
        ? options.decodeNumber(row.num_val)
        : row.num_val;
    }

    if (row.text_val === null) return null;
    const text = row.text_val;
    if (text.startsWith("{") || text.startsWith("[") || text === "null") {
      try {
        return JSON.parse(text);
      } catch {
        return text;
      }
    }

    return text;
  }

  return { mapSettingValueToColumns, mapColumnsToSettingValue };
}

export {
  DEFERRED_SETTING_KEYS,
  DEFERRED_STARTUP_SETTING_KEYS,
  PROMPT_SETTING_KEYS,
  LEGACY_PERSONA_MIRROR_KEYS,
  DOMAIN_STORE_SETTING_KEYS,
  SETTINGS_STORE_EXCLUDED_KEYS,
  BOOTSTRAP_SETTING_KEYS,
  groupRows,
  groupMessageRows,
  buildChatShell,
  createCharacterRelations,
  createChatRelations,
  createMessageRelations,
  rebuildDatabaseGraph,
  pluginExtensionData,
  rebuildPluginRecords,
  createSettingColumnMappers,
  createDbExplorerIdentifierValidator,
};

export type { ScalarSettingColumns, ScalarSettingRow };
