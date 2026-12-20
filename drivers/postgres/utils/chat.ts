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
import {
  CHAT_FIELD_STORAGE,
  rebuildLore,
  type ChatRelationKey,
} from "../relationalCodec.ts";
import { decodeJsonValue } from "../jsonCodec.ts";
import type {
  AttributeRow,
  ChatBookmarkRow,
  ChatLoreRow,
  ChatMemoryRow,
  ChatModuleRow,
  ChatScriptStateRow,
  ChatSuggestionRow,
} from "../../common/relationalRows.ts";

export type ChatRebuildRelations = {
  attributes?: readonly AttributeRow[];
  bookmarks?: readonly ChatBookmarkRow[];
  lore?: readonly ChatLoreRow[];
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
function readAttribute<K extends keyof ChatFields>(
  rows: readonly AttributeRow[] | undefined,
  key: K,
): ChatFields[K] {
  let match: AttributeRow | undefined;
  for (const row of rows ?? []) {
    if (row.key === key) match = row;
  }
  return (match ? decodeJsonValue(match.value) : undefined) as ChatFields[K];
}

/**
 * Finds the decoded memory payload for the given memory type.
 * 지정된 메모리 타입의 디코딩된 메모리 페이로드를 반환합니다.
 *
 * @param rows - Memory rows loaded for the chat. 채팅에 대해 로드된 메모리 행 목록입니다.
 * @param kind - Memory type discriminator. 메모리 타입 구분자입니다.
 * @returns Decoded memory payload or `undefined`. 디코딩된 메모리 페이로드 또는 `undefined`입니다.
 */
function readMemory<K extends "hypaV2Data" | "hypaV3Data">(
  rows: readonly ChatMemoryRow[] | undefined,
  kind: K extends "hypaV2Data" ? "hypa-v2" : "hypa-v3",
): ChatFields[K] {
  let match: ChatMemoryRow | undefined;
  for (const item of rows ?? []) {
    const resolvedKind = item.memory_type === "hypa-v2" ? "hypa-v2" : "hypa-v3";
    if (resolvedKind === kind) match = item;
  }
  return (match ? decodeJsonValue(match.payload) : undefined) as ChatFields[K];
}

function applyChatBookmarks(
  bookmarks: readonly ChatBookmarkRow[],
): NonNullable<ChatFields["bookmarks"]> {
  return bookmarks.map((item) => ({
    messageId: item.message_id,
    name: item.name ?? undefined,
  }));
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
    readMemory<"hypaV2Data">(related.memory, "hypa-v2"),
  hypaV3Data: (_row, related) =>
    readMemory<"hypaV3Data">(related.memory, "hypa-v3"),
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
      state[item.key] =
        item.value_type === "null"
          ? null
          : item.value_type === "text"
            ? (item.text_value ?? "")
            : item.value_type === "number"
              ? Number(item.number_value ?? 0)
              : (item.boolean_value ?? false);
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
      ? applyChatBookmarks(bookmarks)
      : undefined;
  },
  globalAuthorNoteId: (_row, related) =>
    readAttribute(related.attributes, "globalAuthorNoteId"),
  useLocallySetGlobalVariables: (_row, related) =>
    readAttribute(related.attributes, "useLocallySetGlobalVariables"),
  GLGlobalVariables: (_row, related) =>
    readAttribute(related.attributes, "GLGlobalVariables"),
  onboardingDone: (_row, related) =>
    readAttribute(related.attributes, "onboardingDone"),
  btwSessions: (_row, related) =>
    readAttribute(related.attributes, "btwSessions"),
  activeBtwSessionId: (_row, related) =>
    readAttribute(related.attributes, "activeBtwSessionId"),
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
  const result = {} as Pick<ChatFields, K>;
  for (const key of keys) {
    const reader = CHAT_FIELD_READERS[key] as (
      row: ChatRawRow,
      related: ChatRebuildRelations,
    ) => ChatFields[K];
    result[key] = structuredClone(reader(row, related));
  }
  return result;
}

/** Every chat field key, in reader order. */
const ALL_CHAT_FIELD_KEYS = Object.keys(CHAT_FIELD_READERS) as (
  keyof ChatFields
)[];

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
  const raw = row as unknown as ChatRawRow;
  const relations = related as ChatRebuildRelations & {
    messages?: JsonObject[];
  };
  return {
    ...rebuild(raw, ALL_CHAT_FIELD_KEYS, relations),
    message: relations.messages ?? [],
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
    return (
      (
        await trx
          .selectFrom("chat.chats")
          .select((eb) => eb.fn.max("position").as("maxPosition"))
          .where("chat.chats.character_id", "=", id)
          .executeTakeFirstOrThrow()
      ).maxPosition ?? -1
    );
  },
};
