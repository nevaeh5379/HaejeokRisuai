import {
  sql,
  type Selectable,
  type Transaction,
  type Updateable,
} from "kysely";
import type { PostgresDatabase } from "../type.ts";
import type { ChatFields } from "../../../shared/protocol/domain/chat.ts";
import type { ChatsTable } from "../../../shared/protocol/tables/chat.ts";
import {
  CHAT_FIELD_STORAGE,
  rebuildLore,
  type ChatRelationKey,
} from "../relationalCodec.ts";
import { decodeJsonValue } from "../jsonCodec.ts";
import { z } from "zod";
import { projectFields, withProperty } from "../../common/fieldProjection.ts";
import { chatFieldsBase } from "../../common/projectionBases.ts";
import {
  hypaV2DataSchema,
  hypaV3DataSchema,
  messageSchema,
} from "../../common/domainSchemas.ts";
import { storedLoreRowSchema } from "../../common/relationalCodecSchemas.ts";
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

const btwSessionConfigSchema = z.strictObject({
  promptPresetId: z.string().optional(),
  moduleIds: z.array(z.string()),
  toggleValues: z.record(z.string(), z.string()),
  jailbreakToggle: z.boolean(),
  pluginsEnabled: z.boolean(),
});

const btwSessionSchema = z.strictObject({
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

const snapshotAttributeSchema = z.strictObject({
  chat_id: z.string().nullish(),
  key: z.string(),
  value: z.unknown().optional(),
});
type SnapshotAttribute = z.infer<typeof snapshotAttributeSchema>;

const snapshotBookmarkSchema = z.strictObject({
  chat_id: z.string().nullish(),
  position: z.number().nullish(),
  message_id: z.string(),
  name: z.string().nullish(),
});
type SnapshotBookmark = z.infer<typeof snapshotBookmarkSchema>;

const snapshotMemorySchema = z.discriminatedUnion("memory_type", [
  z.strictObject({
    chat_id: z.string().nullish(),
    memory_type: z.literal("hypa-v2"),
    payload: hypaV2DataSchema,
  }),
  z.strictObject({
    chat_id: z.string().nullish(),
    memory_type: z.literal("hypa-v3"),
    payload: hypaV3DataSchema,
  }),
]);
type SnapshotMemory = z.infer<typeof snapshotMemorySchema>;

const snapshotSuggestionSchema = z.strictObject({
  chat_id: z.string().nullish(),
  position: z.number().nullish(),
  content: z.string(),
});
type SnapshotSuggestion = z.infer<typeof snapshotSuggestionSchema>;

const snapshotModuleSchema = z.strictObject({
  chat_id: z.string().nullish(),
  position: z.number().nullish(),
  module_id: z.string(),
});
type SnapshotModule = z.infer<typeof snapshotModuleSchema>;

const snapshotScriptStateSchema = z.strictObject({
  chat_id: z.string().nullish(),
  key: z.string(),
  value_type: z.enum(["text", "number", "boolean", "null"]),
  text_value: z.string().nullish(),
  number_value: z.number().nullish(),
  boolean_value: z.boolean().nullish(),
});
type SnapshotScriptState = z.infer<typeof snapshotScriptStateSchema>;

/**
 * Maps a runtime script-state row to its projected value.
 * 런타임 script-state 행을 투영 값으로 변환한다.
 */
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

/**
 * Maps snapshot attribute rows to their runtime shape.
 * 스냅샷 속성 행을 런타임 형태로 변환한다.
 */
function snapshotAttributes(items: readonly SnapshotAttribute[]): AttributeRow[] {
  return items.map((item) => ({
    key: item.key,
    value: item.value ?? null,
  }));
}

/**
 * Maps snapshot bookmark rows to their runtime shape.
 * 스냅샷 북마크 행을 런타임 형태로 변환한다.
 */
function snapshotBookmarks(
  items: readonly SnapshotBookmark[],
): ChatBookmarkRow[] {
  return items.map((item) => ({
    chat_id: item.chat_id ?? "",
    position: item.position ?? 0,
    message_id: item.message_id,
    name: item.name ?? null,
  }));
}

/**
 * Maps snapshot memory rows to their runtime shape.
 * 스냅샷 메모리 행을 런타임 형태로 변환한다.
 */
function snapshotMemory(items: readonly SnapshotMemory[]): ChatMemoryRow[] {
  return items.map((item) => ({
    chat_id: item.chat_id ?? "",
    memory_type: item.memory_type,
    payload: item.payload,
  }));
}

/**
 * Maps snapshot suggestion rows to their runtime shape.
 * 스냅샷 제안 행을 런타임 형태로 변환한다.
 */
function snapshotSuggestions(
  items: readonly SnapshotSuggestion[],
): ChatSuggestionRow[] {
  return items.map((item) => ({
    chat_id: item.chat_id ?? "",
    position: item.position ?? 0,
    content: item.content,
  }));
}

/**
 * Maps snapshot module rows to their runtime shape.
 * 스냅샷 모듈 행을 런타임 형태로 변환한다.
 */
function snapshotModules(items: readonly SnapshotModule[]): ChatModuleRow[] {
  return items.map((item) => ({
    chat_id: item.chat_id ?? "",
    position: item.position ?? 0,
    module_id: item.module_id,
  }));
}

/**
 * Maps snapshot script-state rows to their runtime shape.
 * 스냅샷 스크립트 상태 행을 런타임 형태로 변환한다.
 */
function snapshotScriptState(
  items: readonly SnapshotScriptState[],
): ChatScriptStateRow[] {
  return items.map((item) => ({
    chat_id: item.chat_id ?? "",
    key: item.key,
    value_type: item.value_type,
    text_value: item.text_value ?? null,
    number_value: item.number_value ?? null,
    boolean_value: item.boolean_value ?? null,
  }));
}

const chatSnapshotRowSchema = z.strictObject({
  updated_at: z.date(),
  id: z.string().nullish(),
  character_id: z.string().nullish(),
  position: z.number().nullish(),
  name: z.string().nullish(),
  note: z.string().nullish(),
  sd_data: z.string().nullish(),
  supa_memory_data: z.string().nullish(),
  last_memory: z.string().nullish(),
  is_streaming: z.boolean().nullish(),
  streaming_optimization_mode: z.string().nullish(),
  bound_persona_id: z.string().nullish(),
  first_message_index: z.number().nullish(),
  folder_id: z.string().nullish(),
  last_message_time: z.union([z.string(), z.number()]).nullish(),
});

const chatSnapshotRelationsSchema = z.strictObject({
  activeBranchId: z.string().nullish(),
  attributes: z.array(snapshotAttributeSchema).optional(),
  bookmarks: z.array(snapshotBookmarkSchema).optional(),
  lore: z.array(storedLoreRowSchema).optional(),
  memory: z.array(snapshotMemorySchema).optional(),
  modules: z.array(snapshotModuleSchema).optional(),
  scriptState: z.array(snapshotScriptStateSchema).optional(),
  suggestions: z.array(snapshotSuggestionSchema).optional(),
  messages: z.array(messageSchema).optional(),
});

type ChatSnapshotRelationsSource = z.infer<
  typeof chatSnapshotRelationsSchema
>;

/** Maps a nullable snapshot text column to its optional runtime value. */
function optionalSnapshotText(
  value: string | null | undefined,
): string | undefined {
  return value ?? undefined;
}

/** Maps a nullable snapshot number column to its optional runtime value. */
function optionalSnapshotNumber(
  value: number | null | undefined,
): number | undefined {
  return value ?? undefined;
}

/** Keeps only valid streaming display optimization modes. */
function snapshotStreamingMode(
  value: string | null | undefined,
): "off" | "balanced" | "strong" | undefined {
  if (value === "off" || value === "balanced" || value === "strong") {
    return value;
  }
  return undefined;
}

/** Maps a nullable timestamp column to its numeric chat date value. */
function snapshotLastMessageTime(
  value: string | number | null | undefined,
): number | undefined {
  return value == null ? undefined : Number(value);
}

/** Chat scalar columns read from a snapshot row. 스냅샷 행에서 읽은 채팅 스칼라 컬럼. */
function chatSnapshotRow(row: unknown): ChatRawRow {
  const parsed = chatSnapshotRowSchema.parse(row);
  const id = optionalSnapshotText(parsed.id);
  if (id === undefined) {
    throw new Error("Chat row is missing its id");
  }
  return {
    id,
    character_id: optionalSnapshotText(parsed.character_id),
    position: optionalSnapshotNumber(parsed.position),
    name: optionalSnapshotText(parsed.name),
    note: optionalSnapshotText(parsed.note),
    sd_data: optionalSnapshotText(parsed.sd_data),
    supa_memory_data: optionalSnapshotText(parsed.supa_memory_data),
    last_memory: optionalSnapshotText(parsed.last_memory),
    is_streaming: parsed.is_streaming ?? undefined,
    streaming_optimization_mode: snapshotStreamingMode(
      parsed.streaming_optimization_mode,
    ),
    bound_persona_id: optionalSnapshotText(parsed.bound_persona_id),
    first_message_index: optionalSnapshotNumber(parsed.first_message_index),
    folder_id: optionalSnapshotText(parsed.folder_id),
    last_message_time: snapshotLastMessageTime(parsed.last_message_time),
  };
}

/**
 * Reads relation rows from a parsed snapshot relation object.
 * 파싱된 스냅샷 관계 객체에서 관계 행을 읽는다.
 */
function chatSnapshotRelations(
  source: ChatSnapshotRelationsSource,
): ChatRebuildRelations {
  const relations: ChatRebuildRelations = {};
  const activeBranchId = source.activeBranchId ?? undefined;
  if (activeBranchId !== undefined) relations.activeBranchId = activeBranchId;
  relations.attributes = snapshotAttributes(source.attributes ?? []);
  relations.bookmarks = snapshotBookmarks(source.bookmarks ?? []);
  relations.lore = source.lore ?? [];
  relations.memory = snapshotMemory(source.memory ?? []);
  relations.modules = snapshotModules(source.modules ?? []);
  relations.scriptState = snapshotScriptState(source.scriptState ?? []);
  relations.suggestions = snapshotSuggestions(source.suggestions ?? []);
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
 * Rebuilds a full chat projection for the snapshot graph, including hydrated `related.messages`.
 * 스냅샷 그래프용 전체 채팅 투영(`related.messages` 포함)을 조립한다.
 */
export function rebuildChatSnapshot(row: unknown, related: unknown) {
  const source = chatSnapshotRelationsSchema.parse(related);
  return {
    ...rebuild(
      chatSnapshotRow(row),
      ALL_CHAT_FIELD_KEYS,
      chatSnapshotRelations(source),
    ),
    message: source.messages ?? [],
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
 * 채팅 행의 컬럼 값을 수정하고 `updated_at`을 갱신한다.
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
   * Returns the max chat position for a character, or `-1` if none exist.
   * 캐릭터의 최대 채팅 위치를 반환한다. 채팅이 없으면 `-1`을 반환한다.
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
