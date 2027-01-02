import type { ColumnType, Kysely, Selectable, Transaction, Updateable } from "kysely";
import type { OpenAIChat } from "../../../shared/chat/types.ts";
import type {
  ContextTokenBreakdown,
  Message,
  MessageGenerationInfo,
  MessagePresetInfo,
} from "../../../shared/protocol/domain/database.ts";
import type {
  MessageFields,
  MessagePatch,
} from "../../../shared/protocol/domain/message.ts";
import type { MessageCreate } from "../../../shared/protocol/domain/storageWrites.ts";
import type {
  MessageAttributeValue,
  MessageGenerationTable,
  MessagePromptInfoTable,
  MessagePromptTogglesTable,
  MessagesTable,
} from "../../../shared/protocol/tables/chat.ts";
import { projectFields } from "../fieldProjection.ts";
import { typedKeys } from "../keys.ts";
import { readBigIntNumber } from "../sqlDialect.ts";
import { PostgresRevisionConflictError } from "../storageErrors.ts";
import { buildMessage } from "./records.ts";

/**
 * Minimal table subset required by shared message field operations across SQL drivers.
 * SQL 드라이버 공용 메시지 필드 연산이 요구하는 최소 테이블 집합.
 */
export interface MessageFieldTables {
  "chat.messages": Omit<MessagesTable, "content_binary" | "updated_at"> & {
    content_binary: ColumnType<
      Uint8Array | null,
      Uint8Array | null | undefined,
      Uint8Array | null
    >;
    updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
  };
  "chat.message_generation": MessageGenerationTable;
  "chat.message_prompt_info": MessagePromptInfoTable;
  "chat.message_prompt_toggles": MessagePromptTogglesTable;
  "chat.message_prompt_items": {
    chat_id: string;
    message_id: string;
    position: number;
    payload: ColumnType<OpenAIChat, OpenAIChat | string, OpenAIChat | string>;
  };
  "chat.message_attributes": {
    chat_id: string;
    message_id: string;
    key: "illustrations" | "generationInfo.contextBreakdown";
    value: ColumnType<
      MessageAttributeValue,
      MessageAttributeValue | string,
      MessageAttributeValue | string
    >;
  };
}

/**
 * Driver-specific callbacks supplied to {@link createMessageFieldOps}.
 * {@link createMessageFieldOps}에 전달하는 드라이버별 콜백 어댑터.
 */
export interface MessageFieldDriverAdapter<DB> {
  pickTables(db: Kysely<DB>): Kysely<MessageFieldTables>;
  pickTrxTables(trx: Transaction<DB>): Transaction<MessageFieldTables>;
  encodeBinary(text: string): Uint8Array;
  decodeBinary(bytes: Uint8Array): string;
  insertPromptItems(
    trx: Transaction<DB>,
    chatId: string,
    messageId: string,
    items: readonly OpenAIChat[],
  ): Promise<void>;
  insertIllustrations(
    trx: Transaction<DB>,
    chatId: string,
    messageId: string,
    illustrations: Message["illustrations"],
  ): Promise<void>;
  insertContextBreakdown(
    trx: Transaction<DB>,
    chatId: string,
    messageId: string,
    breakdown: ContextTokenBreakdown,
  ): Promise<void>;
  lockStorageRevision(trx: Transaction<DB>): Promise<number>;
  beginRevision(trx: Transaction<DB>, action: string): Promise<number>;
  ensureChatBranchGraph(
    trx: Transaction<DB>,
    chatId: string,
  ): Promise<string | null | void>;
  linkIncomingMessagesToActiveBranches(
    trx: Transaction<DB>,
    messages: readonly { chatId: string; id: string; position: number }[],
  ): Promise<void>;
  detachMessagesFromBranchGraph(
    trx: Transaction<DB>,
    entries: readonly { chatId: string; ids: readonly string[] }[],
  ): Promise<void>;
  loadActiveBranchMessageIds(
    trx: Transaction<DB>,
    chatId: string,
  ): Promise<string[]>;
}

const MESSAGE_COLUMNS: Record<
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

function planColumns(
  keys: readonly (keyof MessageFields)[],
): (keyof MessagesTable)[] {
  const columns = new Set<keyof MessagesTable>(["id"]);
  for (const key of keys) {
    for (const col of MESSAGE_COLUMNS[key]) columns.add(col);
  }
  return [...columns];
}

function encodeDisabled(
  disabled: Message["disabled"],
): "false" | "true" | "allBefore" {
  if (disabled === true) return "true";
  if (disabled === "allBefore") return "allBefore";
  return "false";
}

function readDisabled(
  scope: Selectable<MessagesTable>["disabled_scope"] | undefined,
): Message["disabled"] {
  if (scope === "true") return true;
  if (scope === "allBefore") return "allBefore";
  return false;
}

type MessageUpdateRow = Updateable<MessageFieldTables["chat.messages"]>;

type MessageColumnPatchers = {
  [K in keyof Omit<MessageFields, "chatId">]:
    | ((value: MessageFields[K]) => MessageUpdateRow)
    | null;
};

function createColumnPatchers(
  encodeBinary: (text: string) => Uint8Array,
): MessageColumnPatchers {
  return {
    role: (role) => ({ role }),
    data: (data) =>
      data.includes("\0")
        ? { content_text: null, content_binary: encodeBinary(data) }
        : { content_text: data, content_binary: null },
    saying: (saying) => ({ saying_character_id: saying }),
    time: (time) => ({ sent_time: time }),
    name: (name) => ({ sender_name: name }),
    otherUser: (otherUser) => ({ other_user: otherUser }),
    disabled: (disabled) => ({ disabled_scope: encodeDisabled(disabled) }),
    isComment: (isComment) => ({ is_comment: isComment }),
    illustrations: null,
    generationInfo: null,
    promptInfo: null,
  };
}

function patchColumnFor<K extends keyof Omit<MessageFields, "chatId">>(
  patchers: MessageColumnPatchers,
  key: K,
  value: MessageFields[K],
): MessageUpdateRow | null {
  const patcher = patchers[key];
  return patcher ? patcher(value) : null;
}

function toMessageColumnUpdate(
  patchers: MessageColumnPatchers,
  patch: MessagePatch,
): MessageUpdateRow {
  let columns: MessageUpdateRow = {};
  for (const key of typedKeys(patch)) {
    if (key === "chatId") continue;
    const value = patch[key];
    if (value === undefined) continue;
    const next = patchColumnFor(patchers, key, value);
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

function buildGenerationInsert(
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

async function replaceGenerationWithAdapter<DB>(
  adapter: MessageFieldDriverAdapter<DB>,
  trx: Transaction<DB>,
  target: MessageTarget,
  info: MessageGenerationInfo,
): Promise<void> {
  const { chatId, messageId } = target;
  const picked = adapter.pickTrxTables(trx);
  await picked
    .deleteFrom("chat.message_generation")
    .where("chat_id", "=", chatId)
    .where("message_id", "=", messageId)
    .execute();
  await picked
    .deleteFrom("chat.message_attributes")
    .where("chat_id", "=", chatId)
    .where("message_id", "=", messageId)
    .where("key", "=", "generationInfo.contextBreakdown")
    .execute();
  if (Object.keys(info).length === 0) return;
  await picked
    .insertInto("chat.message_generation")
    .values(buildGenerationInsert(chatId, messageId, info))
    .execute();
  if (info.contextBreakdown !== undefined) {
    await adapter.insertContextBreakdown(
      trx,
      chatId,
      messageId,
      info.contextBreakdown,
    );
  }
}

async function deletePromptRows(
  trx: Transaction<MessageFieldTables>,
  chatId: string,
  messageId: string,
): Promise<void> {
  await trx
    .deleteFrom("chat.message_prompt_items")
    .where("chat_id", "=", chatId)
    .where("message_id", "=", messageId)
    .execute();
  await trx
    .deleteFrom("chat.message_prompt_toggles")
    .where("chat_id", "=", chatId)
    .where("message_id", "=", messageId)
    .execute();
  await trx
    .deleteFrom("chat.message_prompt_info")
    .where("chat_id", "=", chatId)
    .where("message_id", "=", messageId)
    .execute();
}

interface MessageRelatedMaps {
  genById: Map<string, Selectable<MessageGenerationTable>>;
  breakdownById: Map<string, ContextTokenBreakdown>;
  promptInfoById: Map<string, Selectable<MessagePromptInfoTable>>;
  togglesById: Map<string, Selectable<MessagePromptTogglesTable>[]>;
  itemsById: Map<string, OpenAIChat[]>;
  illustrationsById: Map<string, Message["illustrations"]>;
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

/**
 * Indexes message attribute rows by message ID into illustrations and context breakdown maps.
 * 메시지 속성 행을 메시지 ID별 일러스트레이션 및 컨텍스트 분류 맵으로 색인한다.
 */
function indexMessageAttributes(
  attrRows: readonly {
    message_id: string;
    key: "illustrations" | "generationInfo.contextBreakdown";
    value: MessageAttributeValue;
  }[],
): {
  illustrationsById: Map<string, Message["illustrations"]>;
  breakdownById: Map<string, ContextTokenBreakdown>;
} {
  const illustrationsById = new Map<string, Message["illustrations"]>();
  const breakdownById = new Map<string, ContextTokenBreakdown>();
  for (const row of attrRows) {
    if (row.key === "illustrations" && Array.isArray(row.value)) {
      illustrationsById.set(row.message_id, row.value);
    } else if (
      row.key === "generationInfo.contextBreakdown" &&
      !Array.isArray(row.value)
    ) {
      breakdownById.set(row.message_id, row.value);
    }
  }
  return { illustrationsById, breakdownById };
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

async function loadPromptRows(
  db: Kysely<MessageFieldTables>,
  foundIds: string[],
  needPrompt: boolean,
) {
  if (!needPrompt) return [[], [], []] as const;
  return Promise.all([
    db
      .selectFrom("chat.message_prompt_info")
      .selectAll()
      .where("message_id", "in", foundIds)
      .execute(),
    db
      .selectFrom("chat.message_prompt_toggles")
      .selectAll()
      .where("message_id", "in", foundIds)
      .orderBy("position", "asc")
      .execute(),
    db
      .selectFrom("chat.message_prompt_items")
      .selectAll()
      .where("message_id", "in", foundIds)
      .orderBy("position", "asc")
      .execute(),
  ]);
}

async function loadRelatedMaps(
  db: Kysely<MessageFieldTables>,
  foundIds: string[],
  keySet: Set<keyof MessageFields>,
): Promise<MessageRelatedMaps> {
  const [genRows, [infoRows, toggleRows, itemRows], attrRows] =
    await Promise.all([
      keySet.has("generationInfo")
        ? db
            .selectFrom("chat.message_generation")
            .selectAll()
            .where("message_id", "in", foundIds)
            .execute()
        : Promise.resolve([]),
      loadPromptRows(db, foundIds, keySet.has("promptInfo")),
      keySet.has("illustrations") || keySet.has("generationInfo")
        ? db
            .selectFrom("chat.message_attributes")
            .select(["message_id", "key", "value"])
            .where("message_id", "in", foundIds)
            .where("key", "in", [
              "illustrations",
              "generationInfo.contextBreakdown",
            ])
            .execute()
        : Promise.resolve([]),
    ]);
  const togglesById = new Map<string, Selectable<MessagePromptTogglesTable>[]>();
  for (const t of toggleRows) {
    const list = togglesById.get(t.message_id) ?? [];
    list.push(t);
    togglesById.set(t.message_id, list);
  }
  const itemsById = new Map<string, OpenAIChat[]>();
  for (const item of itemRows) {
    const list = itemsById.get(item.message_id) ?? [];
    list.push(item.payload);
    itemsById.set(item.message_id, list);
  }
  const { illustrationsById, breakdownById } = indexMessageAttributes(attrRows);
  return {
    genById: new Map(genRows.map((r) => [r.message_id, r])),
    breakdownById,
    promptInfoById: new Map(infoRows.map((r) => [r.message_id, r])),
    togglesById,
    itemsById,
    illustrationsById,
  };
}

type MessagePartialRow = Partial<Selectable<MessageFieldTables["chat.messages"]>>;

function buildMessageFields(
  id: string,
  row: MessagePartialRow,
  maps: MessageRelatedMaps,
  decodeBinary: (bytes: Uint8Array) => string,
): MessageFields {
  const data =
    row.content_binary instanceof Uint8Array
      ? decodeBinary(row.content_binary)
      : (row.content_text ?? "");
  const generationInfo = mapGenerationRow(maps.genById.get(id));
  const breakdown = maps.breakdownById.get(id);
  if (breakdown !== undefined) generationInfo.contextBreakdown = breakdown;
  return {
    chatId: id,
    illustrations: maps.illustrationsById.get(id) ?? [],
    role: row.role ?? "user",
    data,
    saying: row.saying_character_id ?? "",
    time: row.sent_time != null ? readBigIntNumber(row.sent_time) : 0,
    generationInfo,
    promptInfo: mapPromptRow(id, maps),
    name: row.sender_name ?? "",
    otherUser: row.other_user === true,
    disabled: readDisabled(row.disabled_scope),
    isComment: row.is_comment === true,
  };
}

type MessageTarget = { chatId: string; messageId: string };

async function replacePromptInfoWithAdapter<DB>(
  adapter: MessageFieldDriverAdapter<DB>,
  trx: Transaction<DB>,
  target: MessageTarget,
  info: MessagePresetInfo,
): Promise<void> {
  const { chatId, messageId } = target;
  const picked = adapter.pickTrxTables(trx);
  await deletePromptRows(picked, chatId, messageId);
  if (Object.keys(info).length === 0) return;
  await picked
    .insertInto("chat.message_prompt_info")
    .values({
      chat_id: chatId,
      message_id: messageId,
      prompt_name: info.promptName ?? null,
    })
    .execute();
  if (info.promptToggles && info.promptToggles.length > 0) {
    await picked
      .insertInto("chat.message_prompt_toggles")
      .values(
        info.promptToggles.map((t, position) => ({
          chat_id: chatId,
          message_id: messageId,
          position,
          toggle_key: t.key,
          toggle_value: t.value,
        })),
      )
      .execute();
  }
  if (info.promptText && info.promptText.length > 0) {
    await adapter.insertPromptItems(trx, chatId, messageId, info.promptText);
  }
}

async function replaceIllustrationsWithAdapter<DB>(
  adapter: MessageFieldDriverAdapter<DB>,
  trx: Transaction<DB>,
  target: MessageTarget,
  illustrations: Message["illustrations"],
): Promise<void> {
  const { chatId, messageId } = target;
  const picked = adapter.pickTrxTables(trx);
  await picked
    .deleteFrom("chat.message_attributes")
    .where("chat_id", "=", chatId)
    .where("message_id", "=", messageId)
    .where("key", "=", "illustrations")
    .execute();
  if (illustrations.length === 0) return;
  await adapter.insertIllustrations(trx, chatId, messageId, illustrations);
}

async function nextMessagePosition(
  picked: Transaction<MessageFieldTables>,
  chatId: string,
  requested: number | undefined,
): Promise<number> {
  if (requested !== undefined) return requested;
  const last = await picked
    .selectFrom("chat.messages")
    .select("position")
    .where("chat_id", "=", chatId)
    .orderBy("position", "desc")
    .limit(1)
    .executeTakeFirst();
  return last ? last.position + 1 : 0;
}

async function createMessageWithAdapter<DB>(
  adapter: MessageFieldDriverAdapter<DB>,
  db: Kysely<DB>,
  input: {
    chatId: string;
    message: MessageCreate;
    onRevision?: (rev: number) => void;
  },
): Promise<Message> {
  const { chatId, message, onRevision } = input;
  const { created, position: requested } = buildMessage(message);
  const id = created.chatId;
  const revision = await db.transaction().execute(async (trx) => {
    const picked = adapter.pickTrxTables(trx);
    await adapter.lockStorageRevision(trx);
    const next = await adapter.beginRevision(trx, "message:create");
    const position = await nextMessagePosition(picked, chatId, requested);
    const isBinary = created.data.includes("\0");
    await picked
      .insertInto("chat.messages")
      .values({
        chat_id: chatId,
        id,
        position,
        role: created.role,
        content_text: isBinary ? null : created.data,
        content_binary: isBinary ? adapter.encodeBinary(created.data) : null,
        saying_character_id: created.saying,
        sent_time: created.time,
        sender_name: created.name,
        other_user: created.otherUser,
        disabled_scope: encodeDisabled(created.disabled),
        is_comment: created.isComment,
      })
      .execute();
    const target = { chatId, messageId: id };
    await replaceGenerationWithAdapter(adapter, trx, target, created.generationInfo);
    await replacePromptInfoWithAdapter(adapter, trx, target, created.promptInfo);
    await replaceIllustrationsWithAdapter(
      adapter,
      trx,
      target,
      created.illustrations,
    );
    await adapter.ensureChatBranchGraph(trx, chatId);
    await adapter.linkIncomingMessagesToActiveBranches(trx, [
      { chatId, id, position },
    ]);
    return next;
  });
  onRevision?.(revision);
  return created;
}

async function deleteMessageByIdWithAdapter<DB>(
  adapter: MessageFieldDriverAdapter<DB>,
  db: Kysely<DB>,
  id: string,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const picked = adapter.pickTrxTables(trx);
    const existing = await picked
      .selectFrom("chat.messages")
      .select("chat_id")
      .where("id", "=", id)
      .executeTakeFirst();
    if (!existing) return;
    await adapter.lockStorageRevision(trx);
    const revision = await adapter.beginRevision(trx, "message:delete");
    onRevision?.(revision);
    await adapter.detachMessagesFromBranchGraph(trx, [
      { chatId: existing.chat_id, ids: [id] },
    ]);
    await picked
      .deleteFrom("chat.messages")
      .where("chat_id", "=", existing.chat_id)
      .where("id", "=", id)
      .execute();
  });
}

async function readMessagesManyWithAdapter<DB, K extends keyof MessageFields>(
  adapter: MessageFieldDriverAdapter<DB>,
  db: Kysely<DB>,
  ids: readonly string[],
  keys: readonly [K, ...K[]],
): Promise<Array<Pick<MessageFields, K>>> {
  if (ids.length === 0) return [];
  const picked = adapter.pickTables(db);
  const rows: MessagePartialRow[] = await picked
    .selectFrom("chat.messages")
    .select(planColumns(keys))
    .where("id", "in", [...ids])
    .execute();
  if (rows.length === 0) return [];

  const byId = new Map<string, MessagePartialRow>();
  const foundIds: string[] = [];
  for (const row of rows) {
    if (row.id !== undefined) {
      byId.set(row.id, row);
      foundIds.push(row.id);
    }
  }
  const maps = await loadRelatedMaps(picked, foundIds, new Set(keys));
  const result: Array<Pick<MessageFields, K>> = [];
  for (const id of ids) {
    const row = byId.get(id);
    if (!row) continue;
    result.push(
      projectFields(
        buildMessageFields(id, row, maps, adapter.decodeBinary),
        keys,
      ),
    );
  }
  return result;
}

async function updateMessageWithAdapter<DB>(
  adapter: MessageFieldDriverAdapter<DB>,
  columnPatchers: MessageColumnPatchers,
  db: Kysely<DB>,
  input: {
    id: string;
    patch: MessagePatch;
    onRevision: (rev: number) => void;
    expectedRevision?: number;
  },
): Promise<void> {
  const { id, patch, onRevision, expectedRevision } = input;
  if (patch.chatId !== undefined && patch.chatId !== id) {
    throw new Error("Message ID mismatch");
  }
  if (Object.keys(patch).length === 0) return;
  const revision = await db.transaction().execute(async (trx) => {
    const picked = adapter.pickTrxTables(trx);
    const current = await adapter.lockStorageRevision(trx);
    if (expectedRevision !== undefined && current !== expectedRevision) {
      throw new PostgresRevisionConflictError(current);
    }
    const existing = await picked
      .selectFrom("chat.messages")
      .select("chat_id")
      .where("id", "=", id)
      .executeTakeFirst();
    if (!existing) throw new Error(`Message not found: ${id}`);
    const next = await adapter.beginRevision(trx, "message:update");
    const columns = toMessageColumnUpdate(columnPatchers, patch);
    if (Object.keys(columns).length > 0) {
      await picked
        .updateTable("chat.messages")
        .set(columns)
        .where("chat_id", "=", existing.chat_id)
        .where("id", "=", id)
        .execute();
    }
    const target = { chatId: existing.chat_id, messageId: id };
    if (patch.generationInfo !== undefined) {
      await replaceGenerationWithAdapter(adapter, trx, target, patch.generationInfo);
    }
    if (patch.promptInfo !== undefined) {
      await replacePromptInfoWithAdapter(adapter, trx, target, patch.promptInfo);
    }
    if (patch.illustrations !== undefined) {
      await replaceIllustrationsWithAdapter(
        adapter,
        trx,
        target,
        patch.illustrations,
      );
    }
    return next;
  });
  onRevision(revision);
}

/**
 * Builds the full set of single-message field CRUD operations for one SQL driver.
 * 단일 SQL 드라이버용 메시지 필드 CRUD 연산 모음을 생성한다.
 *
 * @param adapter - Driver-specific binary, JSON, revision, and branch callbacks. 드라이버별 바이너리·JSON·리비전·브랜치 콜백.
 * @returns Shared message field operations bound to `adapter`. `adapter`에 바인딩된 공용 메시지 필드 연산.
 */
export function createMessageFieldOps<DB>(
  adapter: MessageFieldDriverAdapter<DB>,
) {
  const columnPatchers = createColumnPatchers(adapter.encodeBinary);

  return {
    createMessage: (
      db: Kysely<DB>,
      chatId: string,
      message: MessageCreate,
      onRevision?: (rev: number) => void,
    ) => createMessageWithAdapter(adapter, db, { chatId, message, onRevision }),
    deleteMessageById: (
      db: Kysely<DB>,
      id: string,
      onRevision?: (rev: number) => void,
    ) => deleteMessageByIdWithAdapter(adapter, db, id, onRevision),
    listMessageIds: (db: Kysely<DB>, chatId: string) =>
      db
        .transaction()
        .execute((trx) => adapter.loadActiveBranchMessageIds(trx, chatId)),
    readMessagesMany: <K extends keyof MessageFields>(
      db: Kysely<DB>,
      ids: readonly string[],
      keys: readonly [K, ...K[]],
    ) => readMessagesManyWithAdapter(adapter, db, ids, keys),
    readMessage: async <K extends keyof MessageFields>(
      db: Kysely<DB>,
      id: string,
      keys: readonly [K, ...K[]],
    ): Promise<Pick<MessageFields, K>> => {
      const rows = await readMessagesManyWithAdapter(adapter, db, [id], keys);
      if (rows.length === 0) throw new Error(`Message not found: ${id}`);
      return rows[0];
    },
    updateMessage: (
      db: Kysely<DB>,
      id: string,
      patch: MessagePatch,
      options: { onRevision: (rev: number) => void; expectedRevision?: number },
    ) =>
      updateMessageWithAdapter(adapter, columnPatchers, db, {
        id,
        patch,
        ...options,
      }),
  };
}
