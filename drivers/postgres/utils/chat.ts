import {
  sql,
  type Selectable,
  type Transaction,
  type Updateable,
} from "kysely";
import type { PostgresDatabase } from "../type.ts";
import type { ChatFields } from "../../../shared/protocol/domain/chat.ts";
import type { ChatsTable } from "../../../shared/protocol/tables/chat.ts";
import type { JsonObject } from "../../../shared/protocol/json.ts";
import { objectProperty } from "../../../shared/protocol/objectProperty.ts";
import {
  CHAT_FIELD_STORAGE,
  rebuildLore,
  type ChatRelationKey,
} from "../relationalCodec.ts";
import { jsonValue } from "../relationalCodecCore.ts";
import { decodeJsonValue } from "../jsonCodec.ts";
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
 * `key`와 일치하는 마지막 디코딩 속성 값을 반환하며, 없으면 `undefined`를 반환합니다.
 *
 * @param rows - Attribute rows loaded for the chat. 채팅에 대해 로드된 속성 행 목록입니다.
 * @param key - Target chat attribute key. 조회할 채팅 속성 키입니다.
 * @returns Decoded attribute value or `undefined`. 디코딩된 속성 값 또는 `undefined`입니다.
 */
const hypaV2DataSchema = z.looseObject({
  lastMainChunkID: z.number(),
  mainChunks: z.array(
    z.looseObject({
      id: z.number(),
      text: z.string(),
      chatMemos: z.array(z.string()),
      lastChatMemo: z.string(),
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
      chatMemos: z.array(z.string()),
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
 * 지정된 메모리 타입의 디코딩된 메모리 페이로드를 반환합니다.
 *
 * @param rows - Memory rows loaded for the chat. 채팅에 대해 로드된 메모리 행 목록입니다.
 * @param kind - Memory type discriminator. 메모리 타입 구분자입니다.
 * @param schema - Concrete schema of the stored payload. 저장된 페이로드의 구체 스키마입니다.
 * @returns Decoded memory payload or `undefined`. 디코딩된 메모리 페이로드 또는 `undefined`입니다.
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

/** Reads one string field of a runtime row, undefined when absent. */
function rowText(source: object, key: string): string | undefined {
  const value = objectProperty(source, key);
  return typeof value === "string" ? value : undefined;
}

/** Reads one numeric field of a runtime row, undefined when absent. */
function rowNumber(source: object, key: string): number | undefined {
  const value = objectProperty(source, key);
  return typeof value === "number" ? value : undefined;
}

/** Reads one boolean field of a runtime row, undefined when absent. */
function rowBoolean(source: object, key: string): boolean | undefined {
  const value = objectProperty(source, key);
  return typeof value === "boolean" ? value : undefined;
}

/** Object rows under one relation key, dropping non-object entries. */
function relationObjects(source: JsonObject, key: string): JsonObject[] {
  const list = asUnknownArray(objectProperty(source, key)) ?? [];
  const rows: JsonObject[] = [];
  for (const item of list) {
    if (item !== null && typeof item === "object" && !Array.isArray(item)) {
      rows.push(item);
    }
  }
  return rows;
}

/** Maps one runtime script-state row onto its projected value. */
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

/** Runtime rows of `chat.attributes`, dropping keyless entries. */
function snapshotAttributes(items: object[]): AttributeRow[] {
  const rows: AttributeRow[] = [];
  for (const item of items) {
    const key = rowText(item, "key");
    if (key === undefined) continue;
    rows.push({ key, value: jsonValue(objectProperty(item, "value")) });
  }
  return rows;
}

/** Runtime rows of `chat.bookmarks`, dropping keyless entries. */
function snapshotBookmarks(items: object[]): ChatBookmarkRow[] {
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

/** Runtime rows of `chat.memory`, dropping typeless entries. */
function snapshotMemory(items: object[]): ChatMemoryRow[] {
  const rows: ChatMemoryRow[] = [];
  for (const item of items) {
    const memoryType = rowText(item, "memory_type");
    if (memoryType === undefined) continue;
    rows.push({
      chat_id: rowText(item, "chat_id") ?? "",
      memory_type: memoryType,
      payload: jsonValue(objectProperty(item, "payload")),
    });
  }
  return rows;
}

/** Runtime rows of `chat.suggestions`, dropping contentless entries. */
function snapshotSuggestions(items: object[]): ChatSuggestionRow[] {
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

/** Runtime rows of `chat.modules`, dropping idless entries. */
function snapshotModules(items: object[]): ChatModuleRow[] {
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

/** One validated script-state row, or null when keyless. */
function scriptStateRow(item: object): ChatScriptStateRow | null {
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

/** Runtime rows of `chat.script_state`, dropping invalid entries. */
function snapshotScriptState(items: object[]): ChatScriptStateRow[] {
  const rows: ChatScriptStateRow[] = [];
  for (const item of items) {
    const built = scriptStateRow(item);
    if (built !== null) rows.push(built);
  }
  return rows;
}

/** Scalar text columns copied from a loose snapshot row. */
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

/** Scalar numeric columns copied from a loose snapshot row. */
const NUMBER_SNAPSHOT_COLUMNS = ["position", "first_message_index"] as const;

/** Reads the listed columns with `read`, keeping only present values. */
function snapshotColumns<T>(
  row: JsonObject,
  columns: readonly string[],
  read: (source: object, key: string) => T | undefined,
): { [key: string]: T } {
  const values: { [key: string]: T } = {};
  for (const column of columns) {
    const value = read(row, column);
    if (value !== undefined) values[column] = value;
  }
  return values;
}

/** Chat scalar columns read from a loose snapshot row. */
function chatSnapshotRow(row: JsonObject): ChatRawRow {
  const id = rowText(row, "id");
  if (id === undefined) {
    throw new Error("Chat row is missing its id");
  }
  const texts = snapshotColumns(row, TEXT_SNAPSHOT_COLUMNS, rowText);
  const numbers = snapshotColumns(row, NUMBER_SNAPSHOT_COLUMNS, rowNumber);
  const booleans = snapshotColumns(row, ["is_streaming"], rowBoolean);
  const mode = rowText(row, "streaming_optimization_mode");
  const lastMessageTime = objectProperty(row, "last_message_time");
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

/** Typed relation rows read from a loose snapshot relation object. */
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
 * Projects exactly the requested chat fields from a SQL row and its loaded relations.
 * SQL 행과 로드된 관계 데이터에서 요청된 채팅 필드만 정확히 투영합니다.
 *
 * @param row - Chat row containing at least `id` and any selected scalar columns. `id`와 선택된 스칼라 컬럼을 포함한 채팅 행입니다.
 * @param keys - Chat field keys to project. 투영할 채팅 필드 키 목록입니다.
 * @param related - Related rows and optional active branch ID loaded for the chat. 채팅에 대해 로드된 관계 행 및 선택적 활성 브랜치 ID입니다.
 * @returns Projected object containing only the requested fields. 요청된 필드만 포함한 투영 객체입니다.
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

/** Every chat field key, in reader order. */
const ALL_CHAT_FIELD_KEYS = typedKeys(CHAT_FIELD_READERS);

/**
 * Rebuilds one full chat projection for the snapshot graph: every chat field
 * plus the hydrated `message` list the graph passes through `related.messages`.
 * The graph hands loose JSON rows and relations, so both are narrowed here;
 * the field readers validate the values they project at runtime.
 * 스냅샷 그래프용 채팅 전체 투영: 모든 채팅 필드와 `related.messages`로 넘어온
 * 메시지 목록을 조립합니다. 그래프가 느슨한 JSON 행을 넘기므로 여기서 좁힙니다.
 */
export function rebuildChatSnapshot(
  row: JsonObject,
  related: JsonObject,
): JsonObject {
  return {
    ...rebuild(
      chatSnapshotRow(row),
      ALL_CHAT_FIELD_KEYS,
      chatSnapshotRelations(related),
    ),
    message: relationObjects(related, "messages"),
  };
}

/** Projections one chat read needs, one entry per storage location. */
export type ChatReadPlan = {
  columns: (keyof ChatsTable)[];
  attributeKeys: (keyof ChatFields)[];
  relationKeys: ChatRelationKey[];
  needsActiveBranch: boolean;
};

/**
 * Groups the requested chat fields by where `CHAT_FIELD_STORAGE` says they live.
 * `id` is always selected so the row can be identified. A storage kind this
 * switch does not handle fails to compile instead of silently reading nothing.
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
 *
 * @param id - Chat id to look up.
 * @param trx - Transaction used for the lookup.
 * @returns `true` when the chat exists, otherwise `false`.
 * @example
 * if (!(await chat.exists(id, trx))) throw new Error(`Chat not found: ${id}`);
 */
export async function exists(
  id: string,
  trx: Transaction<PostgresDatabase>,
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
 *
 * @param id - Chat id to update.
 * @param columns - Column values to write.
 * @param trx - Transaction used for the update.
 * @example
 * await chat.updateColumns("chat-id", { name: "New Name" }, trx);
 */
export async function updateColumns(
  id: string,
  columns: Updateable<ChatsTable>,
  trx: Transaction<PostgresDatabase>,
): Promise<void> {
  await trx
    .updateTable("chat.chats")
    .set({ ...columns, updated_at: sql`now()` })
    .where("id", "=", id)
    .execute();
}

export const position = {
  /**
   * @param id character id.
   * @return value max position. or -1 if character has no any chats.
   */
  max: async (
    id: string,
    trx: Transaction<PostgresDatabase>,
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
