import type { Selectable } from "kysely";
import { z } from "zod";
import type { ChatFields } from "../../../shared/protocol/domain/chat.ts";
import type { ChatsTable } from "../../../shared/protocol/tables/chat.ts";
import {
  CHAT_FIELD_STORAGE,
  type ChatRelationKey,
} from "../codecs/relationalCodecFields.ts";
import { rebuildLore } from "../codecs/relationalCodecLore.ts";
import {
  chatUpdateObjectSchema,
  hypaV2DataSchema,
  hypaV3DataSchema,
} from "../domainSchemas.ts";
import { projectFields } from "../fieldProjection.ts";
import { typedKeys } from "../keys.ts";
import { chatFieldsBase } from "../projectionBases.ts";
import type {
  ChatAttributeValueRow,
  ChatBookmarkRow,
  ChatCoreRow,
  ChatLoreRow,
  ChatMemoryRow,
  ChatModuleRow,
  ChatScriptStateRow,
  ChatSuggestionRow,
} from "../relationalRows.ts";
import { readBigIntNumber } from "../sqlDialect.ts";
import type { ChatRelatedRows } from "../sqlStorageGraph.ts";

/**
 * Related chat rows and optional active branch ID supplied to chat projection helpers.
 * 채팅 투영 헬퍼에 전달하는 연관 행과 선택적 활성 브랜치 ID.
 */
export type ChatRebuildRelations = {
  attributes?: readonly ChatAttributeValueRow[];
  bookmarks?: readonly ChatBookmarkRow[];
  lore?: readonly ChatLoreRow[];
  memory?: readonly ChatMemoryRow[];
  modules?: readonly ChatModuleRow[];
  scriptState?: readonly ChatScriptStateRow[];
  suggestions?: readonly ChatSuggestionRow[];
  activeBranchId?: string;
};

/**
 * Partial `chat.chats` row with mandatory `id` accepted by {@link createChatProjection}.
 * {@link createChatProjection}이 허용하는 필수 `id` 포함 부분 `chat.chats` 행.
 */
export type ChatRawRow = Pick<Selectable<ChatsTable>, "id"> &
  Partial<Selectable<ChatsTable>>;

/**
 * Driver-specific decoder that turns a stored JSON column cell into a validated domain value.
 * 저장된 JSON 컬럼 셀을 검증된 도메인 값으로 디코딩하는 드라이버별 디코더.
 */
export type ChatJsonCellDecoder = <T>(
  raw: ChatAttributeValueRow["value"] | ChatMemoryRow["payload"],
  schema: z.ZodType<T>,
) => T | undefined;

type ChatFieldReaders = {
  [K in keyof ChatFields]-?: (
    row: ChatRawRow,
    related: ChatRebuildRelations,
  ) => ChatFields[K];
};

const btwSessionsSchema = chatUpdateObjectSchema.shape.btwSessions.unwrap();

function scriptStateValue(
  item: ChatScriptStateRow,
): string | number | boolean | null {
  switch (item.value_type) {
    case "null":
      return null;
    case "text":
      return item.text_value ?? "";
    case "number":
      return item.number_value ?? 0;
    default:
      return item.boolean_value ?? false;
  }
}

function snapshotStreamingMode(
  value: string | null | undefined,
): "off" | "balanced" | "strong" | undefined {
  if (value === "off" || value === "balanced" || value === "strong") {
    return value;
  }
  return undefined;
}

/**
 * Adapts a typed `ChatCoreRow` into `ChatRawRow` without runtime re-parsing.
 * 런타임 재파싱 없이 타입된 `ChatCoreRow`를 `ChatRawRow`로 변환한다.
 */
export function chatSnapshotRow(row: ChatCoreRow): ChatRawRow {
  if (row.id.length === 0) {
    throw new Error("Chat row is missing its id");
  }
  return {
    id: row.id,
    character_id: row.character_id,
    position: row.position,
    name: row.name,
    note: row.note,
    sd_data: row.sd_data,
    supa_memory_data: row.supa_memory_data,
    last_memory: row.last_memory,
    is_streaming: row.is_streaming,
    streaming_optimization_mode: snapshotStreamingMode(
      row.streaming_optimization_mode,
    ),
    bound_persona_id: row.bound_persona_id,
    first_message_index: row.first_message_index,
    folder_id: row.folder_id,
    last_message_time: row.last_message_time,
  };
}

/**
 * Projections needed for a chat read, grouped by storage location.
 * 저장 위치별로 묶인 채팅 읽기 투영.
 */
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
        throw new Error(
          `Unhandled chat storage kind: ${JSON.stringify(unhandled)}`,
        );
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

function readChatAttribute<K extends keyof ChatFields>(
  decodeCell: ChatJsonCellDecoder,
  rows: readonly ChatAttributeValueRow[] | undefined,
  key: K,
  schema: z.ZodType<NonNullable<ChatFields[K]>>,
): ChatFields[K] | undefined {
  let match: ChatAttributeValueRow | undefined;
  for (const row of rows ?? []) {
    if (row.key === key) match = row;
  }
  return match ? decodeCell(match.value, schema) : undefined;
}

function readChatMemory<K extends "hypaV2Data" | "hypaV3Data">(
  decodeCell: ChatJsonCellDecoder,
  rows: readonly ChatMemoryRow[] | undefined,
  kind: K extends "hypaV2Data" ? "hypa-v2" : "hypa-v3",
  schema: z.ZodType<NonNullable<ChatFields[K]>>,
): ChatFields[K] | undefined {
  let match: ChatMemoryRow | undefined;
  for (const item of rows ?? []) {
    const resolvedKind =
      item.memory_type === "hypa-v2" ? "hypa-v2" : "hypa-v3";
    if (resolvedKind === kind) match = item;
  }
  return match ? decodeCell(match.payload, schema) : undefined;
}

function buildChatColumnReaders() {
  return {
    id: (row: ChatRawRow) => row.id,
    characterId: (row: ChatRawRow) => {
      if (typeof row.character_id !== "string") {
        throw new Error("Chat row is missing its character_id");
      }
      return row.character_id;
    },
    position: (row: ChatRawRow) => {
      if (typeof row.position !== "number") {
        throw new Error("Chat row is missing its position");
      }
      return row.position;
    },
    lastDate: (row: ChatRawRow) =>
      row.last_message_time == null
        ? undefined
        : readBigIntNumber(row.last_message_time),
    activeBranchId: (_row: ChatRawRow, related: ChatRebuildRelations) =>
      related.activeBranchId,
    note: (row: ChatRawRow) => row.note ?? "",
    name: (row: ChatRawRow) => row.name ?? "",
    sdData: (row: ChatRawRow) => row.sd_data ?? undefined,
    supaMemoryData: (row: ChatRawRow) => row.supa_memory_data ?? undefined,
    lastMemory: (row: ChatRawRow) => row.last_memory ?? undefined,
    isStreaming: (row: ChatRawRow) => row.is_streaming ?? undefined,
    activeStreamingDisplayOptimizationMode: (row: ChatRawRow) =>
      row.streaming_optimization_mode ?? undefined,
    bindedPersona: (row: ChatRawRow) => row.bound_persona_id ?? undefined,
    fmIndex: (row: ChatRawRow) => row.first_message_index ?? undefined,
    folderId: (row: ChatRawRow) => row.folder_id ?? undefined,
  };
}

function buildChatRelationReaders(decodeCell: ChatJsonCellDecoder) {
  return {
    localLore: (_row: ChatRawRow, related: ChatRebuildRelations) =>
      (related.lore ?? []).map(rebuildLore),
    hypaV2Data: (_row: ChatRawRow, related: ChatRebuildRelations) =>
      readChatMemory<"hypaV2Data">(
        decodeCell,
        related.memory,
        "hypa-v2",
        hypaV2DataSchema,
      ),
    hypaV3Data: (_row: ChatRawRow, related: ChatRebuildRelations) =>
      readChatMemory<"hypaV3Data">(
        decodeCell,
        related.memory,
        "hypa-v3",
        hypaV3DataSchema,
      ),
    suggestMessages: (_row: ChatRawRow, related: ChatRebuildRelations) => {
      const suggestions = related.suggestions ?? [];
      return suggestions.length
        ? suggestions.map((item) => item.content)
        : undefined;
    },
    scriptstate: (_row: ChatRawRow, related: ChatRebuildRelations) => {
      const scriptState = related.scriptState ?? [];
      if (scriptState.length === 0) return undefined;
      const state: NonNullable<ChatFields["scriptstate"]> = {};
      for (const item of scriptState) {
        state[item.key] = scriptStateValue(item);
      }
      return state;
    },
    modules: (_row: ChatRawRow, related: ChatRebuildRelations) => {
      const modules = related.modules ?? [];
      return modules.length ? modules.map((item) => item.module_id) : undefined;
    },
    bookmarks: (_row: ChatRawRow, related: ChatRebuildRelations) => {
      const bookmarks = related.bookmarks;
      return bookmarks !== undefined && bookmarks.length !== 0
        ? bookmarks.map((item) => ({
            messageId: item.message_id,
            name: item.name ?? undefined,
          }))
        : undefined;
    },
  };
}

function buildChatAttributeReaders(decodeCell: ChatJsonCellDecoder) {
  return {
    globalAuthorNoteId: (_row: ChatRawRow, related: ChatRebuildRelations) =>
      readChatAttribute(
        decodeCell,
        related.attributes,
        "globalAuthorNoteId",
        z.string(),
      ),
    useLocallySetGlobalVariables: (
      _row: ChatRawRow,
      related: ChatRebuildRelations,
    ) =>
      readChatAttribute(
        decodeCell,
        related.attributes,
        "useLocallySetGlobalVariables",
        z.boolean(),
      ),
    GLGlobalVariables: (_row: ChatRawRow, related: ChatRebuildRelations) =>
      readChatAttribute(
        decodeCell,
        related.attributes,
        "GLGlobalVariables",
        z.record(z.string(), z.string()),
      ),
    onboardingDone: (_row: ChatRawRow, related: ChatRebuildRelations) =>
      readChatAttribute(
        decodeCell,
        related.attributes,
        "onboardingDone",
        z.boolean(),
      ),
    btwSessions: (_row: ChatRawRow, related: ChatRebuildRelations) =>
      readChatAttribute(
        decodeCell,
        related.attributes,
        "btwSessions",
        btwSessionsSchema,
      ),
    activeBtwSessionId: (_row: ChatRawRow, related: ChatRebuildRelations) =>
      readChatAttribute(
        decodeCell,
        related.attributes,
        "activeBtwSessionId",
        z.string(),
      ),
  };
}

function buildChatFieldReaders(
  decodeCell: ChatJsonCellDecoder,
): ChatFieldReaders {
  return {
    ...buildChatColumnReaders(),
    ...buildChatRelationReaders(decodeCell),
    ...buildChatAttributeReaders(decodeCell),
  };
}

/**
 * Creates `rebuild` and `rebuildChatSnapshot` bound to a driver's JSON column decoder.
 * 드라이버의 JSON 컬럼 디코더에 바인딩된 `rebuild`와 `rebuildChatSnapshot`을 생성한다.
 *
 * @param decodeCell - Driver-specific JSON cell decoder. 드라이버별 JSON 셀 디코더.
 * @returns Shared chat projection functions. 공용 채팅 투영 함수 모음.
 */
export function createChatProjection(decodeCell: ChatJsonCellDecoder) {
  const readers = buildChatFieldReaders(decodeCell);
  const allKeys = typedKeys(readers);

  function rebuild<K extends keyof ChatFields>(
    row: ChatRawRow,
    keys: readonly K[],
    related: ChatRebuildRelations = {},
  ): Pick<ChatFields, K> {
    if (typeof row.id !== "string" || row.id.length === 0) {
      throw new Error("Chat row is missing its id");
    }
    let result = chatFieldsBase();
    for (const key of keys) {
      const reader = readers[key];
      result = {
        ...result,
        [key]: structuredClone(reader(row, related)),
      };
    }
    return projectFields(result, keys);
  }

  function rebuildChatSnapshot(row: ChatCoreRow, related: ChatRelatedRows) {
    return {
      ...rebuild(chatSnapshotRow(row), allKeys, related),
      message: related.messages,
    };
  }

  return { rebuild, rebuildChatSnapshot };
}
