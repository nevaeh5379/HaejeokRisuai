import type { Selectable, Updateable } from "kysely";
import type {
  Message,
  MessageGenerationInfo,
  MessagePresetInfo,
} from "../../shared/protocol/domain/database.ts";
import type {
  MessageFields,
  MessagePatch,
} from "../../shared/protocol/domain/message.ts";
import type {
  MessageGenerationTable,
  MessagePromptInfoTable,
  MessagePromptTogglesTable,
  MessagesTable,
} from "../../shared/protocol/tables/chat.ts";
import { projectFields } from "./fieldProjection.ts";
import { messageSchema } from "./domainSchemas.ts";

const illustrationsSchema = messageSchema.shape.illustrations;
const promptItemSchema =
  messageSchema.shape.promptInfo.shape.promptText.unwrap().element;

type PromptTextItem = NonNullable<MessagePresetInfo["promptText"]>[number];

/**
 * Partial `chat.messages` row with driver-agnostic `Uint8Array` binary content.
 * 드라이버에 독립적인 `Uint8Array` 바이너리 본문을 가진 부분 `chat.messages` 행.
 */
export type MessagePartialRow = Omit<
  Partial<Selectable<MessagesTable>>,
  "content_binary"
> & {
  content_binary?: Uint8Array | null;
};

/**
 * Related message table rows indexed by message ID.
 * 메시지 ID별로 색인된 관련 메시지 테이블 행 맵.
 */
export interface MessageRelatedMaps {
  genById: Map<string, Selectable<MessageGenerationTable>>;
  promptInfoById: Map<string, Selectable<MessagePromptInfoTable>>;
  togglesById: Map<string, Selectable<MessagePromptTogglesTable>[]>;
  itemsById: Map<string, PromptTextItem[]>;
  illustrationsById: Map<string, Message["illustrations"]>;
}

/**
 * Exhaustive map from each `MessageFields` key to its `chat.messages` columns.
 * 각 `MessageFields` 키를 `chat.messages` 컬럼에 매핑하는 전수 테이블.
 */
export const MESSAGE_COLUMNS: Record<
  keyof MessageFields,
  readonly (keyof MessagesTable)[]
> = {
  chatId: ["id"],
  role: ["role"],
  data: ["content_text", "content_binary"],
  saying: ["saying_character_id"],
  time: ["sent_time"],
  name: ["sender_name"],
  otherUser: ["other_user"],
  disabled: ["disabled_scope"],
  isComment: ["is_comment"],
  illustrations: [],
  generationInfo: [],
  promptInfo: [],
};

/**
 * Returns the minimal `chat.messages` columns required to project `keys`.
 * `keys` 투영에 필요한 최소 `chat.messages` 컬럼 목록을 반환한다.
 */
export function planMessageColumns(
  keys: readonly (keyof MessageFields)[],
): (keyof MessagesTable)[] {
  const columns = new Set<keyof MessagesTable>(["id"]);
  for (const key of keys) {
    for (const col of MESSAGE_COLUMNS[key]) columns.add(col);
  }
  return [...columns];
}

/**
 * Encodes `Message["disabled"]` into the SQL `disabled_scope` column value.
 * `Message["disabled"]` 값을 SQL `disabled_scope` 컬럼 값으로 인코딩한다.
 */
export function encodeMessageDisabled(
  disabled: Message["disabled"],
): "false" | "true" | "allBefore" {
  if (disabled === true) return "true";
  if (disabled === "allBefore") return "allBefore";
  return "false";
}

/**
 * Decodes the SQL `disabled_scope` column value into `Message["disabled"]`.
 * SQL `disabled_scope` 컬럼 값을 `Message["disabled"]` 값으로 디코딩한다.
 */
export function decodeMessageDisabled(
  scope: Selectable<MessagesTable>["disabled_scope"] | undefined,
): Message["disabled"] {
  if (scope === "true") return true;
  if (scope === "allBefore") return "allBefore";
  return false;
}

/**
 * Updateable `chat.messages` payload parameterized by the driver's binary type.
 * 드라이버의 바이너리 타입으로 매개변수화된 수정 가능 `chat.messages` 페이로드.
 */
export type MessageColumnUpdate<TBinary extends Uint8Array = Uint8Array> = Omit<
  Updateable<MessagesTable>,
  "content_binary"
> & {
  content_binary?: TBinary | null;
};

type MessageColumnPatchers<TBinary extends Uint8Array> = {
  [K in keyof Omit<MessageFields, "chatId">]:
    | ((
        value: MessageFields[K],
        encodeBinary: (text: string) => TBinary,
      ) => MessageColumnUpdate<TBinary>)
    | null;
};

function createColumnPatchers<
  TBinary extends Uint8Array,
>(): MessageColumnPatchers<TBinary> {
  return {
    role: (role) => ({ role }),
    data: (data, encodeBinary) =>
      data.includes("\0")
        ? { content_text: null, content_binary: encodeBinary(data) }
        : { content_text: data, content_binary: null },
    saying: (saying) => ({ saying_character_id: saying }),
    time: (time) => ({ sent_time: time }),
    name: (name) => ({ sender_name: name }),
    otherUser: (otherUser) => ({ other_user: otherUser }),
    disabled: (disabled) => ({
      disabled_scope: encodeMessageDisabled(disabled),
    }),
    isComment: (isComment) => ({ is_comment: isComment }),
    illustrations: null,
    generationInfo: null,
    promptInfo: null,
  };
}

function typedObjectKeys<T extends object>(obj: T): (keyof T)[] {
  const result: (keyof T)[] = [];
  for (const key in obj) {
    if (Object.hasOwn(obj, key)) result.push(key);
  }
  return result;
}

function patchColumnFor<
  K extends keyof Omit<MessageFields, "chatId">,
  TBinary extends Uint8Array,
>(
  patchers: MessageColumnPatchers<TBinary>,
  key: K,
  value: MessageFields[K],
  encodeBinary: (text: string) => TBinary,
): MessageColumnUpdate<TBinary> | null {
  const patcher = patchers[key];
  return patcher ? patcher(value, encodeBinary) : null;
}

/**
 * Converts a `MessagePatch` into a Kysely `Updateable<MessagesTable>` payload.
 * `MessagePatch`를 Kysely `Updateable<MessagesTable>` 페이로드로 변환한다.
 */
export function toMessageColumnUpdate<TBinary extends Uint8Array>(
  patch: MessagePatch,
  encodeBinary: (text: string) => TBinary,
): MessageColumnUpdate<TBinary> {
  const patchers = createColumnPatchers<TBinary>();
  let columns: MessageColumnUpdate<TBinary> = {};
  for (const key of typedObjectKeys(patch)) {
    const value = patch[key];
    if (value === undefined) continue;
    const next = patchColumnFor(patchers, key, value, encodeBinary);
    if (next) columns = { ...columns, ...next };
  }
  return columns;
}

function buildStageTimingInsert(timing: MessageGenerationInfo["stageTiming"]) {
  return {
    stage1_time: timing?.stage1 ?? null,
    stage2_time: timing?.stage2 ?? null,
    stage3_time: timing?.stage3 ?? null,
    stage4_time: timing?.stage4 ?? null,
  };
}

/**
 * Builds the insertable row payload for `chat.message_generation`.
 * `chat.message_generation`에 삽입할 행 페이로드를 생성한다.
 */
export function buildMessageGenerationInsert(
  chatId: string,
  messageId: string,
  info: MessageGenerationInfo,
) {
  return {
    chat_id: chatId,
    message_id: messageId,
    model: info.model ?? null,
    generation_id: info.generationId ?? null,
    input_tokens: info.inputTokens ?? null,
    output_tokens: info.outputTokens ?? null,
    max_context: info.maxContext ?? null,
    ...buildStageTimingInsert(info.stageTiming),
  };
}

/**
 * Raw related query rows passed to {@link buildMessageRelatedMaps}.
 * {@link buildMessageRelatedMaps}에 전달되는 원시 관련 조회 행 묶음.
 */
export interface MessageRelatedRowsInput {
  genRows: readonly Selectable<MessageGenerationTable>[];
  infoRows: readonly Selectable<MessagePromptInfoTable>[];
  toggleRows: readonly Selectable<MessagePromptTogglesTable>[];
  itemRows: readonly { message_id: string; payload: unknown }[];
  attrRows: readonly { message_id: string; value: unknown }[];
  decodeJsonValue: (value: unknown) => unknown;
}

/**
 * Groups related message query rows into lookup maps keyed by message ID.
 * 조회된 관련 메시지 행들을 메시지 ID 기준 조회 맵으로 묶는다.
 */
export function buildMessageRelatedMaps(
  input: MessageRelatedRowsInput,
): MessageRelatedMaps {
  const {
    genRows,
    infoRows,
    toggleRows,
    itemRows,
    attrRows,
    decodeJsonValue,
  } = input;
  const togglesById = new Map<
    string,
    Selectable<MessagePromptTogglesTable>[]
  >();
  for (const toggle of toggleRows) {
    const list = togglesById.get(toggle.message_id) ?? [];
    list.push(toggle);
    togglesById.set(toggle.message_id, list);
  }
  const itemsById = new Map<string, PromptTextItem[]>();
  for (const item of itemRows) {
    const list = itemsById.get(item.message_id) ?? [];
    list.push(promptItemSchema.parse(decodeJsonValue(item.payload)));
    itemsById.set(item.message_id, list);
  }
  return {
    genById: new Map(genRows.map((row) => [row.message_id, row])),
    promptInfoById: new Map(infoRows.map((row) => [row.message_id, row])),
    togglesById,
    itemsById,
    illustrationsById: new Map(
      attrRows.map((row) => [
        row.message_id,
        illustrationsSchema.parse(decodeJsonValue(row.value)),
      ]),
    ),
  };
}

function mapStageTiming(
  row: Selectable<MessageGenerationTable>,
): MessageGenerationInfo["stageTiming"] | undefined {
  const timing: NonNullable<MessageGenerationInfo["stageTiming"]> = {};
  if (row.stage1_time !== null) timing.stage1 = row.stage1_time;
  if (row.stage2_time !== null) timing.stage2 = row.stage2_time;
  if (row.stage3_time !== null) timing.stage3 = row.stage3_time;
  if (row.stage4_time !== null) timing.stage4 = row.stage4_time;
  return Object.keys(timing).length > 0 ? timing : undefined;
}

function mapGenerationRow(
  row: Selectable<MessageGenerationTable> | undefined,
): MessageGenerationInfo {
  if (!row) return {};
  const info: MessageGenerationInfo = {};
  if (row.model !== null) info.model = row.model;
  if (row.generation_id !== null) info.generationId = row.generation_id;
  if (row.input_tokens !== null) info.inputTokens = row.input_tokens;
  if (row.output_tokens !== null) info.outputTokens = row.output_tokens;
  if (row.max_context !== null) info.maxContext = row.max_context;
  const stageTiming = mapStageTiming(row);
  if (stageTiming) info.stageTiming = stageTiming;
  return info;
}

function mapPromptRow(
  id: string,
  maps: MessageRelatedMaps,
): MessagePresetInfo {
  const infoRow = maps.promptInfoById.get(id);
  if (!infoRow) return {};
  const prompt: MessagePresetInfo = {};
  if (infoRow.prompt_name !== null) prompt.promptName = infoRow.prompt_name;
  const toggles = maps.togglesById.get(id);
  if (toggles && toggles.length > 0) {
    prompt.promptToggles = toggles.map((t) => ({
      key: t.toggle_key,
      value: t.toggle_value ?? "",
    }));
  }
  const promptText = maps.itemsById.get(id);
  if (promptText && promptText.length > 0) {
    prompt.promptText = promptText;
  }
  return prompt;
}

function mapMessageRow(
  id: string,
  row: MessagePartialRow,
  maps: MessageRelatedMaps,
  decodeBinary: (bytes: Uint8Array) => string,
): MessageFields {
  const data =
    row.content_binary instanceof Uint8Array
      ? decodeBinary(row.content_binary)
      : (row.content_text ?? "");
  return {
    chatId: id,
    illustrations: maps.illustrationsById.get(id) ?? [],
    role: row.role ?? "user",
    data,
    saying: row.saying_character_id ?? "",
    time: row.sent_time != null ? Number(row.sent_time) : 0,
    generationInfo: mapGenerationRow(maps.genById.get(id)),
    promptInfo: mapPromptRow(id, maps),
    name: row.sender_name ?? "",
    otherUser: row.other_user === true,
    disabled: decodeMessageDisabled(row.disabled_scope),
    isComment: row.is_comment === true,
  };
}

/**
 * Indexes partial message rows by ID and collects the list of found IDs.
 * 부분 메시지 행을 ID별로 색인하고 조회된 ID 목록을 수집한다.
 */
export function indexMessageRowsById(rows: readonly MessagePartialRow[]): {
  byId: Map<string, MessagePartialRow>;
  foundIds: string[];
} {
  const byId = new Map<string, MessagePartialRow>();
  const foundIds: string[] = [];
  for (const row of rows) {
    if (row.id !== undefined) {
      byId.set(row.id, row);
      foundIds.push(row.id);
    }
  }
  return { byId, foundIds };
}

/**
 * Input options for {@link projectOrderedMessages}.
 * {@link projectOrderedMessages}의 입력 옵션.
 */
export interface ProjectOrderedMessagesInput<K extends keyof MessageFields> {
  ids: readonly string[];
  byId: ReadonlyMap<string, MessagePartialRow>;
  maps: MessageRelatedMaps;
  keys: readonly [K, ...K[]];
  decodeBinary: (bytes: Uint8Array) => string;
}

/**
 * Projects indexed message rows and related maps into requested fields in input ID order.
 * 색인된 메시지 행과 관련 맵을 입력 ID 순서대로 요청 필드로 투영한다.
 */
export function projectOrderedMessages<K extends keyof MessageFields>(
  input: ProjectOrderedMessagesInput<K>,
): Array<Pick<MessageFields, K>> {
  const { ids, byId, maps, keys, decodeBinary } = input;
  const result: Array<Pick<MessageFields, K>> = [];
  for (const id of ids) {
    const row = byId.get(id);
    if (!row) continue;
    result.push(
      projectFields(mapMessageRow(id, row, maps, decodeBinary), keys),
    );
  }
  return result;
}
