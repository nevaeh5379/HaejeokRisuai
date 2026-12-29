import {
  sql,
  type Selectable,
  type Transaction,
  type Updateable,
} from "kysely";
import type { SqliteDatabase } from "../kysely/type.ts";
import { sqliteNow } from "../kysely/sqlHelpers.ts";
import type { ChatFields } from "../../../shared/protocol/domain/chat.ts";
import type { PortableMessage } from "../../../shared/protocol/domain/messageCodec.ts";
import type { ChatsTable } from "../../../shared/protocol/tables/chat.ts";
import type { JsonObject } from "../../../shared/protocol/json.ts";
import {
  CHAT_FIELD_STORAGE,
  rebuildLore,
  type ChatRelationKey,
} from "../codecs/relationalCodec.ts";
import { jsonValue } from "../codecs/relationalCodecCore.ts";
import { decodeJsonValue } from "../codecs/jsonCodec.ts";
import { z } from "zod";
import { projectFields, withProperty } from "../../common/fieldProjection.ts";
import { chatFieldsBase } from "../../common/projectionBases.ts";
import { messageSchema } from "../../common/domainSchemas.ts";
import { asUnknownArray } from "../../common/relationalRows.ts";
import type {
  AttributeRow,
  ChatBookmarkRow,
  ChatMemoryRow,
  ChatModuleRow,
  ChatScriptStateRow,
  ChatSuggestionRow,
} from "../../common/relationalRows.ts";
import { typedKeys } from "./keys.ts";

export type ChatRebuildRelations = {
  attributes?: readonly AttributeRow[];
  bookmarks?: readonly ChatBookmarkRow[];
  lore?: readonly object[];
  memory?: readonly ChatMemoryRow[];
  modules?: readonly ChatModuleRow[];
  scriptState?: readonly ChatScriptStateRow[];
  suggestions?: readonly ChatSuggestionRow[];
  activeBranchId?: string;
};

type ChatRawRow = Pick<Selectable<ChatsTable>, "id"> &
  Partial<Selectable<ChatsTable>>;

type ChatFieldReaders = {
  [K in keyof ChatFields]-?: (
    row: ChatRawRow,
    related: ChatRebuildRelations,
  ) => ChatFields[K];
};

/**
 * Finds the last decoded attribute value matching `key`, or `undefined` if absent.
 * `key`와 일치하는 마지막 디코딩 속성 값을 반환한다. 없으면 `undefined`를 반환한다.
 */
const hypaV2DataSchema = z.looseObject({
  lastMainChunkID: z.number(),
  mainChunks: z.array(
    z.looseObject({
      id: z.number(),
      text: z.string(),
      chatMemos: z.array(z.string().nullable()),
      lastChatMemo: z.string().nullable(),
    }),
  ),
  chunks: z.array(
    z.looseObject({
      mainChunkID: z.number(),
      text: z.string(),
    }),
  ),
});

const hypaV3DataSchema = z.looseObject({
  summaries: z.array(
    z.looseObject({
      text: z.string(),
      chatMemos: z.array(z.string().nullable()),
      isImportant: z.boolean(),
      categoryId: z.string().optional(),
      tags: z.array(z.string()).optional(),
    }),
  ),
});

const btwSessionConfigSchema = z.looseObject({
  promptPresetId: z.string().optional(),
  moduleIds: z.array(z.string()),
  toggleValues: z.record(z.string(), z.string()),
  jailbreakToggle: z.boolean(),
  pluginsEnabled: z.boolean(),
});

const btwSessionSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
  baseMessageCount: z.number(),
  messages: z.array(messageSchema),
  config: btwSessionConfigSchema,
});

function readRawAttribute<K extends keyof ChatFields>(
  rows: readonly AttributeRow[] | undefined,
  key: K,
): unknown {
  let match: AttributeRow | undefined;
  for (const row of rows ?? []) {
    if (row.key === key) match = row;
  }
  return match ? decodeJsonValue(match.value) : undefined;
}

function readAttribute<K extends keyof ChatFields>(
  rows: readonly AttributeRow[] | undefined,
  key: K,
  schema: z.ZodType<NonNullable<ChatFields[K]>>,
): ChatFields[K] | undefined {
  const decoded = readRawAttribute(rows, key);
  if (decoded === undefined) return undefined;
  return schema.parse(decoded);
}

function readRawMemory<K extends "hypaV2Data" | "hypaV3Data">(
  rows: readonly ChatMemoryRow[] | undefined,
  kind: K extends "hypaV2Data" ? "hypa-v2" : "hypa-v3",
): unknown {
  let match: ChatMemoryRow | undefined;
  for (const item of rows ?? []) {
    const resolvedKind = item.memory_type === "hypa-v2" ? "hypa-v2" : "hypa-v3";
    if (resolvedKind === kind) match = item;
  }
  return match ? decodeJsonValue(match.payload) : undefined;
}

/**
 * Finds the decoded memory payload for the given memory type.
 * 지정한 메모리 타입의 디코딩된 페이로드를 반환한다.
 */
function readMemory<K extends "hypaV2Data" | "hypaV3Data">(
  rows: readonly ChatMemoryRow[] | undefined,
  kind: K extends "hypaV2Data" ? "hypa-v2" : "hypa-v3",
  schema: z.ZodType<NonNullable<ChatFields[K]>>,
): ChatFields[K] | undefined {
  const decoded = readRawMemory<K>(rows, kind);
  if (decoded === undefined) return undefined;
  return schema.parse(decoded);
}

/** Reads a string field of a runtime row, or `undefined` when absent. 런타임 행의 문자열 필드를 읽는다(없으면 `undefined`). */
function rowText(source: JsonObject, key: string): string | undefined {
  if (!Object.hasOwn(source, key)) return undefined;
  const value = source[key];
  return typeof value === "string" ? value : undefined;
}

/** Reads a numeric field of a runtime row, or `undefined` when absent. 런타임 행의 숫자 필드를 읽는다(없으면 `undefined`). */
function rowNumber(source: JsonObject, key: string): number | undefined {
  if (!Object.hasOwn(source, key)) return undefined;
  const value = source[key];
  return typeof value === "number" ? value : undefined;
}

/** Reads a boolean field of a runtime row, or `undefined` when absent. 런타임 행의 불리언 필드를 읽는다(없으면 `undefined`). */
function rowBoolean(source: JsonObject, key: string): boolean | undefined {
  if (!Object.hasOwn(source, key)) return undefined;
  const value = source[key];
  return typeof value === "boolean" ? value : undefined;
}

/** Object rows under one relation key, dropping non-object entries. 관계 키 아래 객체 행(비객체 제외). */
function relationObjects(source: JsonObject, key: string): JsonObject[] {
  const raw = Object.hasOwn(source, key) ? source[key] : undefined;
  const list = asUnknownArray(raw) ?? [];
  const rows: JsonObject[] = [];
  for (const item of list) {
    if (item !== null && typeof item === "object" && !Array.isArray(item)) {
      rows.push(item);
    }
  }
  return rows;
}

/** Maps a runtime script-state row to its projected value. 런타임 script-state 행을 투영 값으로 변환한다. */
function scriptStateValue(
  item: ChatScriptStateRow,
): string | number | boolean | null {
  switch (item.value_type) {
    case "null":
      return null;
    case "text":
      return item.text_value ?? "";
    case "number":
      return Number(item.number_value ?? 0);
    default:
      return item.boolean_value ?? false;
  }
}

/** `chat.attributes` rows, dropping keyless entries. 키가 없는 항목을 제외한 `chat.attributes` 행. */
function snapshotAttributes(items: readonly JsonObject[]): AttributeRow[] {
  const rows: AttributeRow[] = [];
  for (const item of items) {
    const key = rowText(item, "key");
    if (key === undefined) continue;
    rows.push({
      key,
      value: jsonValue(Object.hasOwn(item, "value") ? item.value : undefined),
    });
  }
  return rows;
}

/** `chat.bookmarks` rows, dropping keyless entries. 키가 없는 항목을 제외한 `chat.bookmarks` 행. */
function snapshotBookmarks(items: readonly JsonObject[]): ChatBookmarkRow[] {
  const rows: ChatBookmarkRow[] = [];
  for (const item of items) {
    const messageId = rowText(item, "message_id");
    if (messageId === undefined) continue;
    rows.push({
      chat_id: rowText(item, "chat_id") ?? "",
      position: rowNumber(item, "position") ?? 0,
      message_id: messageId,
      name: rowText(item, "name") ?? null,
    });
  }
  return rows;
}

/** `chat.memory` rows, dropping typeless entries. 타입이 없는 항목을 제외한 `chat.memory` 행. */
function snapshotMemory(items: readonly JsonObject[]): ChatMemoryRow[] {
  const rows: ChatMemoryRow[] = [];
  for (const item of items) {
    const memoryType = rowText(item, "memory_type");
    if (memoryType === undefined) continue;
    rows.push({
      chat_id: rowText(item, "chat_id") ?? "",
      memory_type: memoryType,
      payload: jsonValue(
        Object.hasOwn(item, "payload") ? item.payload : undefined,
      ),
    });
  }
  return rows;
}

/** `chat.suggestions` rows, dropping contentless entries. 내용이 없는 항목을 제외한 `chat.suggestions` 행. */
function snapshotSuggestions(
  items: readonly JsonObject[],
): ChatSuggestionRow[] {
  const rows: ChatSuggestionRow[] = [];
  for (const item of items) {
    const content = rowText(item, "content");
    if (content === undefined) continue;
    rows.push({
      chat_id: rowText(item, "chat_id") ?? "",
      position: rowNumber(item, "position") ?? 0,
      content,
    });
  }
  return rows;
}

/** `chat.modules` rows, dropping idless entries. ID가 없는 항목을 제외한 `chat.modules` 행. */
function snapshotModules(items: readonly JsonObject[]): ChatModuleRow[] {
  const rows: ChatModuleRow[] = [];
  for (const item of items) {
    const moduleId = rowText(item, "module_id");
    if (moduleId === undefined) continue;
    rows.push({
      chat_id: rowText(item, "chat_id") ?? "",
      position: rowNumber(item, "position") ?? 0,
      module_id: moduleId,
    });
  }
  return rows;
}

/** Script-state row, or `null` when keyless. script-state 행(키가 없으면 `null`). */
function scriptStateRow(item: JsonObject): ChatScriptStateRow | null {
  const key = rowText(item, "key");
  const valueType = rowText(item, "value_type");
  if (key === undefined) return null;
  if (valueType !== "text" && valueType !== "number" &&
      valueType !== "boolean" && valueType !== "null") {
    return null;
  }
  return {
    chat_id: rowText(item, "chat_id") ?? "",
    key,
    value_type: valueType,
    text_value: rowText(item, "text_value") ?? null,
    number_value: rowNumber(item, "number_value") ?? null,
    boolean_value: rowBoolean(item, "boolean_value") ?? null,
  };
}

/** `chat.script_state` rows, dropping invalid entries. 유효하지 않은 항목을 제외한 `chat.script_state` 행. */
function snapshotScriptState(
  items: readonly JsonObject[],
): ChatScriptStateRow[] {
  const rows: ChatScriptStateRow[] = [];
  for (const item of items) {
    const built = scriptStateRow(item);
    if (built !== null) rows.push(built);
  }
  return rows;
}

/** Scalar text columns copied from a snapshot row. 스냅샷 행에서 복사하는 스칼라 텍스트 컬럼. */
const TEXT_SNAPSHOT_COLUMNS = [
  "character_id",
  "name",
  "note",
  "sd_data",
  "supa_memory_data",
  "last_memory",
  "bound_persona_id",
  "folder_id",
] as const;

/** Scalar numeric columns copied from a snapshot row. 스냅샷 행에서 복사하는 스칼라 숫자 컬럼. */
const NUMBER_SNAPSHOT_COLUMNS = ["position", "first_message_index"] as const;

/** Reads listed columns with `read`, keeping present values. `read`로 지정된 컬럼을 읽어 존재하는 값만 유지한다. */
function snapshotColumns<T>(
  row: JsonObject,
  columns: readonly string[],
  read: (source: JsonObject, key: string) => T | undefined,
): { [key: string]: T } {
  const values: { [key: string]: T } = {};
  for (const column of columns) {
    const value = read(row, column);
    if (value !== undefined) values[column] = value;
  }
  return values;
}

/** Chat scalar columns read from a snapshot row. 스냅샷 행에서 읽은 채팅 스칼라 컬럼. */
function chatSnapshotRow(row: JsonObject): ChatRawRow {
  const id = rowText(row, "id");
  if (id === undefined) {
    throw new Error("Chat row is missing its id");
  }
  const texts = snapshotColumns(row, TEXT_SNAPSHOT_COLUMNS, rowText);
  const numbers = snapshotColumns(row, NUMBER_SNAPSHOT_COLUMNS, rowNumber);
  const booleans = snapshotColumns(row, ["is_streaming"], rowBoolean);
  const mode = rowText(row, "streaming_optimization_mode");
  const lastMessageTime = Object.hasOwn(row, "last_message_time")
    ? row.last_message_time
    : undefined;
  return {
    id,
    character_id: texts.character_id,
    position: numbers.position,
    name: texts.name,
    note: texts.note,
    sd_data: texts.sd_data,
    supa_memory_data: texts.supa_memory_data,
    last_memory: texts.last_memory,
    is_streaming: booleans.is_streaming,
    streaming_optimization_mode:
      mode === "off" || mode === "balanced" || mode === "strong"
        ? mode
        : undefined,
    bound_persona_id: texts.bound_persona_id,
    first_message_index: numbers.first_message_index,
    folder_id: texts.folder_id,
    last_message_time:
      typeof lastMessageTime === "string" ||
      typeof lastMessageTime === "number"
        ? String(lastMessageTime)
        : undefined,
  };
}

/** Relation rows read from a snapshot relation object. 스냅샷 관계 객체에서 읽은 관계 행. */
function chatSnapshotRelations(
  related: JsonObject,
): ChatRebuildRelations {
  const relations: ChatRebuildRelations = {};
  const activeBranchId = rowText(related, "activeBranchId");
  if (activeBranchId !== undefined) relations.activeBranchId = activeBranchId;
  relations.attributes =
    snapshotAttributes(relationObjects(related, "attributes"));
  relations.bookmarks =
    snapshotBookmarks(relationObjects(related, "bookmarks"));
  relations.lore = relationObjects(related, "lore");
  relations.memory = snapshotMemory(relationObjects(related, "memory"));
  relations.modules = snapshotModules(relationObjects(related, "modules"));
  relations.scriptState =
    snapshotScriptState(relationObjects(related, "scriptState"));
  relations.suggestions =
    snapshotSuggestions(relationObjects(related, "suggestions"));
  return relations;
}

const CHAT_FIELD_READERS: ChatFieldReaders = {
  id: (row) => row.id,
  characterId: (row) => {
    if (typeof row.character_id !== "string") {
      throw new Error("Chat row is missing its character_id");
    }
    return row.character_id;
  },
  position: (row) => {
    if (typeof row.position !== "number") {
      throw new Error("Chat row is missing its position");
    }
    return row.position;
  },
  lastDate: (row) =>
    row.last_message_time == null ? undefined : Number(row.last_message_time),
  activeBranchId: (_row, related) => related.activeBranchId,
  note: (row) => row.note ?? "",
  name: (row) => row.name ?? "",
  localLore: (_row, related) => (related.lore ?? []).map(rebuildLore),
  sdData: (row) => row.sd_data ?? undefined,
  supaMemoryData: (row) => row.supa_memory_data ?? undefined,
  hypaV2Data: (_row, related) =>
    readMemory<"hypaV2Data">(related.memory, "hypa-v2", hypaV2DataSchema),
  hypaV3Data: (_row, related) =>
    readMemory<"hypaV3Data">(related.memory, "hypa-v3", hypaV3DataSchema),
  lastMemory: (row) => row.last_memory ?? undefined,
  suggestMessages: (_row, related) => {
    const suggestions = related.suggestions ?? [];
    return suggestions.length
      ? suggestions.map((item) => item.content)
      : undefined;
  },
  isStreaming: (row) => row.is_streaming ?? undefined,
  activeStreamingDisplayOptimizationMode: (row) =>
    row.streaming_optimization_mode ?? undefined,
  scriptstate: (_row, related) => {
    const scriptState = related.scriptState ?? [];
    if (scriptState.length === 0) return undefined;
    const state: NonNullable<ChatFields["scriptstate"]> = {};
    for (const item of scriptState) {
      state[item.key] = scriptStateValue(item);
    }
    return state;
  },
  modules: (_row, related) => {
    const modules = related.modules ?? [];
    return modules.length ? modules.map((item) => item.module_id) : undefined;
  },
  bindedPersona: (row) => row.bound_persona_id ?? undefined,
  fmIndex: (row) => row.first_message_index ?? undefined,
  folderId: (row) => row.folder_id ?? undefined,
  bookmarks: (_row, related) => {
    const bookmarks = related.bookmarks;
    return bookmarks !== undefined && bookmarks.length !== 0
      ? bookmarks.map((item) => ({
          messageId: item.message_id,
          name: item.name ?? undefined,
        }))
      : undefined;
  },
  globalAuthorNoteId: (_row, related) =>
    readAttribute(related.attributes, "globalAuthorNoteId", z.string()),
  useLocallySetGlobalVariables: (_row, related) =>
    readAttribute(
      related.attributes,
      "useLocallySetGlobalVariables",
      z.boolean(),
    ),
  GLGlobalVariables: (_row, related) =>
    readAttribute(
      related.attributes,
      "GLGlobalVariables",
      z.record(z.string(), z.string()),
    ),
  onboardingDone: (_row, related) =>
    readAttribute(related.attributes, "onboardingDone", z.boolean()),
  btwSessions: (_row, related) =>
    readAttribute(
      related.attributes,
      "btwSessions",
      z.array(btwSessionSchema),
    ),
  activeBtwSessionId: (_row, related) =>
    readAttribute(related.attributes, "activeBtwSessionId", z.string()),
};

/**
 * Projects requested chat fields from a SQL row and its loaded relations.
 * SQL 행과 로드된 관계 데이터에서 요청된 채팅 필드만 투영한다.
 *
 * @param row - Chat row with at least `id` and selected scalar columns. `id`와 선택된 스칼라 컬럼을 포함한 행.
 * @param keys - Chat field keys to project. 투영할 채팅 필드 키 목록.
 * @param related - Related rows and optional active branch ID. 로드된 관계 행과 선택적 활성 브랜치 ID.
 * @returns Projected object with only requested fields. 요청된 필드만 포함한 투영 객체.
 */
export function rebuild<K extends keyof ChatFields>(
  row: ChatRawRow,
  keys: readonly K[],
  related: ChatRebuildRelations = {},
): Pick<ChatFields, K> {
  if (typeof row.id !== "string" || row.id.length === 0) {
    throw new Error("Chat row is missing its id");
  }
  let result = chatFieldsBase();
  for (const key of keys) {
    const reader = CHAT_FIELD_READERS[key];
    result = withProperty(
      result,
      String(key),
      structuredClone(reader(row, related)),
    );
  }
  return projectFields(result, keys);
}

/** All chat field keys in reader order. 로더 순서의 모든 채팅 필드 키. */
const ALL_CHAT_FIELD_KEYS = typedKeys(CHAT_FIELD_READERS);

/**
 * Rebuilds a full chat projection for the snapshot graph, including hydrated portable messages.
 * 스냅샷 그래프용 전체 채팅 투영(포터블 메시지 포함)을 조립한다.
 */
export function rebuildChatSnapshot(
  row: JsonObject,
  related: JsonObject,
  messages: readonly PortableMessage[] = [],
): JsonObject {
  return {
    ...rebuild(
      chatSnapshotRow(row),
      ALL_CHAT_FIELD_KEYS,
      chatSnapshotRelations(related),
    ),
    message: [...messages],
  };
}

/** Projections needed for a chat read, grouped by storage location. 저장 위치별로 묶인 채팅 읽기 투영. */
export type ChatReadPlan = {
  columns: (keyof ChatsTable)[];
  attributeKeys: (keyof ChatFields)[];
  relationKeys: ChatRelationKey[];
  needsActiveBranch: boolean;
};

/**
 * Groups requested chat fields by storage location in `CHAT_FIELD_STORAGE`.
 * Always selects `id` for row identification.
 * `CHAT_FIELD_STORAGE` 기준으로 요청된 채팅 필드를 저장 위치별로 묶는다.
 * 행 식별을 위해 `id`는 항상 선택한다.
 */
export function planChatRead(
  keys: readonly (keyof ChatFields)[],
): ChatReadPlan {
  const columns = new Set<keyof ChatsTable>(["id"]);
  const attributeKeys: (keyof ChatFields)[] = [];
  const relationKeys = new Set<ChatRelationKey>();
  let needsActiveBranch = false;

  for (const key of keys) {
    const storage = CHAT_FIELD_STORAGE[key];
    switch (storage.kind) {
      case "column":
        columns.add(storage.column);
        break;
      case "relation":
        relationKeys.add(storage.relation);
        break;
      case "branch":
        needsActiveBranch = true;
        break;
      case "attribute":
        attributeKeys.push(key);
        break;
      default: {
        const unhandled: never = storage;
        throw new Error(`Unhandled chat storage kind: ${unhandled}`);
      }
    }
  }

  return {
    columns: [...columns],
    attributeKeys,
    relationKeys: [...relationKeys],
    needsActiveBranch,
  };
}

/**
 * Checks whether a chat row exists inside the given transaction.
 * 주어진 트랜잭션에서 채팅 행의 존재 여부를 확인한다.
 */
export async function exists(
  id: string,
  trx: Transaction<SqliteDatabase>,
): Promise<boolean> {
  const row = await trx
    .selectFrom("chat.chats")
    .select("id")
    .where("id", "=", id)
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * Updates the chat row's column values and refreshes `updated_at`.
 * 채팅 행의 컬럼 값을 수정하고 `updated_at`을 갱신한다.
 */
export async function updateColumns(
  id: string,
  columns: Updateable<ChatsTable>,
  trx: Transaction<SqliteDatabase>,
): Promise<void> {
  await trx
    .updateTable("chat.chats")
    .set({ ...columns, updated_at: sqliteNow() })
    .where("id", "=", id)
    .execute();
}

export const position = {
  /**
   * Returns the max chat position for a character, or `-1` if none exist.
   * 캐릭터의 최대 채팅 위치를 반환한다. 채팅이 없으면 `-1`을 반환한다.
   */
  max: async (
    id: string,
    trx: Transaction<SqliteDatabase>,
  ): Promise<number> => {
    const row = await trx
      .selectFrom("chat.chats")
      .select(() =>
        sql<number>`COALESCE(MAX(position), -1)`.as("maxPosition"),
      )
      .where("chat.chats.character_id", "=", id)
      .executeTakeFirstOrThrow();
    return row.maxPosition;
  },
};
