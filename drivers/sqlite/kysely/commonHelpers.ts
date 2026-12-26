import type { PluginMetadata } from "../../../shared/protocol/domain/pluginTypes.ts";
import type { JsonObject, JsonValue } from "../../../shared/protocol/json.ts";
import {
  parseJsonObject,
  parseJsonValue,
} from "../../../shared/protocol/jsonValue.ts";
import protocolSettings from "../../../shared/protocol/settings.ts";
import { pluginMetadataSchema } from "../../common/domainSchemas.ts";
import {
  pluginApiVersion,
  type MessageAttributeRow,
  type MessageGenerationRow,
  type MessagePromptInfoRow,
  type MessagePromptItemRow,
  type MessagePromptToggleRow,
  type PluginRecordRow,
} from "../../common/relationalRows.ts";
import {
  rebuildSettings,
  type SettingValueRowLike,
} from "../codecs/settingsCodec.ts";

/** Setting keys that compose the prompt domain. 프롬프트 도메인을 구성하는 설정 키 목록. */
export const PROMPT_SETTING_KEYS = protocolSettings.PROMPT_SETTING_KEYS;

/**
 * Appends every item of `items` to `target` iteratively without spreading onto the JS call stack.
 * JS 콜 스택에 펼치지 않고 반복문으로 `items`의 모든 원소를 `target`에 추가한다.
 *
 * @param target - Destination array mutated in place. 제자리에서 원소가 추가될 대상 배열.
 * @param items - Source items to append. 추가할 원본 원소 목록.
 */
export function appendAll<T>(target: T[], items: readonly T[]): void {
  for (const item of items) {
    target.push(item);
  }
}

type SqlRow = JsonObject;
type SqlRowGroups = Map<string, SqlRow[]>;
type RelatedRows = JsonObject;

/**
 * Groups rows by an identifier column while preserving row order.
 * 행 순서를 유지하면서 식별자 컬럼 기준으로 행을 그룹화한다.
 *
 * @param rows - Input rows. 입력 행 목록.
 * @param keyColumn - Grouping column name. 그룹화할 컬럼 이름.
 * @returns Map from group key to row arrays. 그룹 키별 행 배열 맵.
 */
function groupRows(rows: readonly SqlRow[], keyColumn: string): SqlRowGroups {
  const grouped = new Map<string, SqlRow[]>();
  for (const row of rows) {
    const rawKey = row[keyColumn];
    if (rawKey === null) continue;
    const key = String(rawKey);
    const items = grouped.get(key) ?? [];
    items.push(row);
    grouped.set(key, items);
  }
  return grouped;
}

/**
 * Groups message-scoped relation rows by `chat_id\0message_id`.
 * 메시지 범위 관계 행을 `chat_id\0message_id` 키로 그룹화한다.
 *
 * @param rows - Input message relation rows. 입력 메시지 관계 행 목록.
 * @returns Map from composite message key to row arrays. 복합 메시지 키별 행 배열 맵.
 */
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

type CharacterRelationRows = {
  attributes: readonly SqlRow[];
  tags: readonly SqlRow[];
  greetings: readonly SqlRow[];
  biases: readonly SqlRow[];
  emotions: readonly SqlRow[];
  modules: readonly SqlRow[];
  groupMembers: readonly SqlRow[];
  chatFolders: readonly SqlRow[];
  scripts: readonly SqlRow[];
  sdData: readonly SqlRow[];
  assets: readonly SqlRow[];
  lore: readonly SqlRow[];
};

/**
 * Groups character child relation rows by character/group identifier.
 * 캐릭터 자식 관계 행들을 캐릭터/그룹 식별자별로 그룹화한다.
 */
export function createCharacterRelations({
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
}: CharacterRelationRows): Record<keyof CharacterRelationRows, SqlRowGroups> {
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

type ChatRelationRows = {
  attributes: readonly SqlRow[];
  suggestions: readonly SqlRow[];
  modules: readonly SqlRow[];
  scriptState: readonly SqlRow[];
  bookmarks: readonly SqlRow[];
  memory: readonly SqlRow[];
  lore: readonly SqlRow[];
};

/**
 * Groups chat child relation rows by chat identifier.
 * 채팅 자식 관계 행들을 채팅 식별자별로 그룹화한다.
 */
export function createChatRelations({
  attributes,
  suggestions,
  modules,
  scriptState,
  bookmarks,
  memory,
  lore,
}: ChatRelationRows): Record<keyof ChatRelationRows, SqlRowGroups> {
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

type MessageRelationRows = {
  attributes: readonly MessageAttributeRow[];
  generations: readonly MessageGenerationRow[];
  promptInfos: readonly MessagePromptInfoRow[];
  promptToggles: readonly MessagePromptToggleRow[];
  promptItems: readonly MessagePromptItemRow[];
};

type MessageRowGroups = {
  attributes: Map<string, MessageAttributeRow[]>;
  generation: Map<string, MessageGenerationRow>;
  promptInfo: Map<string, MessagePromptInfoRow>;
  promptToggles: Map<string, MessagePromptToggleRow[]>;
  promptItems: Map<string, MessagePromptItemRow[]>;
};

type MessageRelatedRows = {
  attributes: MessageAttributeRow[];
  generation: MessageGenerationRow | null;
  promptInfo: MessagePromptInfoRow | null;
  promptToggles: MessagePromptToggleRow[];
  promptItems: MessagePromptItemRow[];
};

/**
 * Groups message child relation rows by composite `chat_id\0message_id` key.
 * 메시지 자식 관계 행들을 복합 `chat_id\0message_id` 키로 그룹화한다.
 */
export function createMessageRelations({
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

type RebuildRow = (
  row: SqlRow,
  related: RelatedRows,
  options?: { shallow: boolean },
) => SqlRow;

type RebuildMessageRow = (row: SqlRow, related: MessageRelatedRows) => SqlRow;

interface RebuildDatabaseGraphOptions {
  database: SqlRow;
  characters: readonly SqlRow[];
  chats: readonly SqlRow[];
  messages?: readonly SqlRow[];
  characterRelations: Record<string, SqlRowGroups>;
  chatRelations: Record<string, SqlRowGroups>;
  messageRelations?: MessageRowGroups | null;
  rebuildCharacter: RebuildRow;
  rebuildChat: RebuildRow;
  rebuildMessage: RebuildMessageRow;
  shallow?: boolean;
}

/** Collects rebuilt message rows grouped by `chat_id`. */
function buildMessagesByChat(
  messages: readonly SqlRow[],
  messageRelations: MessageRowGroups | null,
  shallow: boolean,
  rebuildMessage: RebuildMessageRow,
): Map<string, SqlRow[]> {
  const result = new Map<string, SqlRow[]>();
  if (shallow || !messageRelations) return result;
  for (const row of messages) {
    const key = `${String(row.chat_id)}\0${String(row.id)}`;
    const related: MessageRelatedRows = {
      attributes: messageRelations.attributes.get(key) ?? [],
      generation: messageRelations.generation.get(key) ?? null,
      promptInfo: messageRelations.promptInfo.get(key) ?? null,
      promptToggles: messageRelations.promptToggles.get(key) ?? [],
      promptItems: messageRelations.promptItems.get(key) ?? [],
    };
    const chatId = String(row.chat_id);
    const items = result.get(chatId) ?? [];
    items.push(rebuildMessage(row, related));
    result.set(chatId, items);
  }
  return result;
}

/** Merges grouped relation rows for a single entity ID. */
function relatedWithGroups(
  row: SqlRow,
  groups: Record<string, SqlRowGroups>,
  base: RelatedRows,
): RelatedRows {
  const result: RelatedRows = { ...base };
  const key = String(row.id);
  for (const [name, grouped] of Object.entries(groups)) {
    result[name] = grouped.get(key) ?? [];
  }
  return result;
}

/** Rebuilds the full character → chat → message graph from flat relational rows. */
export function rebuildDatabaseGraph(
  options: RebuildDatabaseGraphOptions,
): SqlRow {
  const {
    database,
    characters,
    chats,
    messages = [],
    characterRelations,
    chatRelations,
    messageRelations = null,
    rebuildCharacter,
    rebuildChat,
    rebuildMessage,
    shallow = false,
  } = options;
  const messagesByChat = buildMessagesByChat(
    messages,
    messageRelations,
    shallow,
    rebuildMessage,
  );
  const chatsByCharacter = new Map<string, SqlRow[]>();
  for (const row of chats) {
    const related = relatedWithGroups(row, chatRelations, {
      messages: messagesByChat.get(String(row.id)) ?? [],
    });
    const rebuilt = rebuildChat(row, related);
    rebuilt.messagesLoaded = !shallow;
    rebuilt.detailsLoaded = !shallow;
    const characterId = String(row.character_id);
    const items = chatsByCharacter.get(characterId) ?? [];
    items.push(rebuilt);
    chatsByCharacter.set(characterId, items);
  }
  database.characters = characters.map((row) => {
    const related = relatedWithGroups(row, characterRelations, {
      chats: chatsByCharacter.get(String(row.id)) ?? [],
    });
    const rebuilt = rebuildCharacter(row, related, { shallow });
    rebuilt.detailsLoaded = !shallow;
    return rebuilt;
  });
  return database;
}

/** Extracts extension properties stored in `system.plugin_values`. */
export function pluginExtensionData(data: unknown): SqlRow {
  const source = parseJsonObject(data) ?? {};
  return {
    arguments: source.arguments ?? {},
    realArg: source.realArg ?? {},
    customLink: source.customLink ?? [],
    argMeta: source.argMeta ?? {},
    allowedIPC: source.allowedIPC ?? [],
  };
}

/** Rebuilds plugin metadata from record rows and extension value rows. */
export function rebuildPluginRecords(
  records: readonly PluginRecordRow[],
  valueRows: readonly SettingValueRowLike[],
): PluginMetadata[] {
  const extension: SqlRow = rebuildSettings(
    records.map((row) => ({ key: row.plugin_id })),
    valueRows,
  );
  return records.map((row) => {
    const rawExtension = extension[row.plugin_id];
    if (
      !rawExtension ||
      typeof rawExtension !== "object" ||
      Array.isArray(rawExtension)
    ) {
      throw new Error(`Invalid plugin extension payload: ${row.plugin_id}`);
    }
    return pluginMetadataSchema.parse({
      ...rawExtension,
      id: row.plugin_id,
      position: Number(row.position),
      name: row.name,
      displayName: row.display_name ?? undefined,
      version: pluginApiVersion(row.api_version),
      versionOfPlugin: row.plugin_version ?? undefined,
      updateURL: row.update_url ?? undefined,
      enabled: Boolean(row.enabled),
    });
  });
}

const DB_EXPLORER_IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Builds a strict SQL identifier validator for the DB explorer UI.
 * DB 탐색기 UI용 엄격한 SQL 식별자 검증기를 생성한다.
 */
export function createDbExplorerIdentifierValidator(options: {
  PayloadError: new (message?: string) => Error;
  tooLong: (field: string) => string;
  invalid: (field: string) => string;
}): (value: unknown, field: string) => string {
  return (value, field) => {
    if (typeof value !== "string" || value.length === 0 || value.length > 128) {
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

/** Scalar columns shared by setting rows. */
export type ScalarSettingColumns<TBoolean> = {
  text_val: string | null;
  num_val: number | null;
  bool_val: TBoolean | null;
};

/** Scalar settings row with key. */
export type ScalarSettingRow<TBoolean> = ScalarSettingColumns<TBoolean> & {
  key: string;
};

/**
 * Builds scalar setting column mappers around SQLite's boolean encoding.
 * SQLite 불리언 인코딩에 맞춘 스칼라 설정 컬럼 매퍼를 생성한다.
 */
export function createSettingColumnMappers<TBoolean>(options: {
  encodeBool: (value: boolean) => TBoolean;
  decodeBool: (value: TBoolean) => unknown;
  decodeNumber?: (value: number) => unknown;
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

  /**
   * Decodes a stored boolean setting column into a JSON scalar value.
   * 저장된 불리언 설정 컬럼 값을 JSON 스칼라 값으로 디코딩한다.
   *
   * @param value - Encoded boolean column value. 인코딩된 불리언 컬럼 값.
   * @returns Decoded JSON scalar, or `null` for unsupported values. 디코딩된 JSON 스칼라 또는 지원하지 않는 값이면 `null`.
   */
  function decodeSettingBool(value: TBoolean): JsonValue {
    const decoded = options.decodeBool(value);
    if (
      typeof decoded === "boolean" ||
      typeof decoded === "number" ||
      typeof decoded === "string"
    ) {
      return decoded;
    }
    return null;
  }

  /**
   * Decodes a stored numeric setting column using the optional number decoder.
   * 선택적 숫자 디코더를 사용해 저장된 숫자 설정 컬럼 값을 디코딩한다.
   *
   * @param value - Raw numeric column value. 원시 숫자 컬럼 값.
   * @returns Decoded number value. 디코딩된 숫자 값.
   */
  function decodeSettingNumber(value: number): number {
    const decoded = options.decodeNumber ? options.decodeNumber(value) : value;
    return typeof decoded === "number" ? decoded : Number(decoded);
  }

  /**
   * Decodes a stored text setting column, parsing JSON containers when applicable.
   * 저장된 텍스트 설정 컬럼 값을 디코딩하며 JSON 컨테이너 형식이면 파싱한다.
   *
   * @param text - Raw text column value. 원시 텍스트 컬럼 값.
   * @returns Parsed JSON value or original text. 파싱된 JSON 값 또는 원본 텍스트.
   */
  function decodeSettingText(text: string): JsonValue {
    if (text.startsWith("{") || text.startsWith("[") || text === "null") {
      try {
        return parseJsonValue(JSON.parse(text)) ?? text;
      } catch {
        return text;
      }
    }
    return text;
  }

  function mapColumnsToSettingValue(
    row: Omit<ScalarSettingRow<TBoolean>, "key">,
  ): JsonValue {
    if (row.bool_val !== null) return decodeSettingBool(row.bool_val);
    if (row.num_val !== null) return decodeSettingNumber(row.num_val);
    if (row.text_val === null) return null;
    return decodeSettingText(row.text_val);
  }

  return { mapSettingValueToColumns, mapColumnsToSettingValue };
}
