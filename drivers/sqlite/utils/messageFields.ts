import type { MessageCreate } from "../../../shared/protocol/domain/storageWrites.ts";
import { buildMessage } from "../../common/writes/records.ts";
import { PostgresRevisionConflictError } from "../../common/storageErrors.ts";
import type { Kysely, Selectable, Transaction, Updateable } from "kysely";
import type { OpenAIChat } from "../../../shared/chat/types.ts";
import type {
  Message,
  MessageGenerationInfo,
  MessagePresetInfo,
} from "../../../shared/protocol/domain/database.ts";
import type {
  MessageFields,
  MessagePatch,
} from "../../../shared/protocol/domain/message.ts";
import type {
  MessageGenerationTable,
  MessagePromptInfoTable,
  MessagePromptTogglesTable,
  MessagesTable,
} from "../../../shared/protocol/tables/chat.ts";
import { projectFields } from "../../common/fieldProjection.ts";
import {
  decodeUtf16LeBytes,
  encodeUtf16LeBytes,
} from "../kysely/binaryEncoding.ts";
import type { PostgresDatabase } from "../kysely/type.ts";
import {
  detachMessagesFromBranchGraph,
  ensureChatBranchGraph,
  linkIncomingMessagesToActiveBranches,
  loadActiveBranchMessageIds,
} from "./branch.ts";
import { beginRevision, lockStorageRevision } from "./revision.ts";
import { typedKeys } from "./keys.ts";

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

type MessageColumnPatchers = {
  [K in keyof Omit<MessageFields, "chatId">]:
    | ((value: MessageFields[K]) => Updateable<MessagesTable>)
    | null;
};

const MESSAGE_COLUMN_PATCHERS: MessageColumnPatchers = {
  role: (role) => ({ role }),
  data: (data) =>
    data.includes("\0")
      ? { content_text: null, content_binary: encodeUtf16LeBytes(data) }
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

function patchColumnFor<K extends keyof Omit<MessageFields, "chatId">>(
  key: K,
  value: MessageFields[K],
): Updateable<MessagesTable> | null {
  const patcher = MESSAGE_COLUMN_PATCHERS[key];
  return patcher ? patcher(value) : null;
}

function toMessageColumnUpdate(patch: MessagePatch): Updateable<MessagesTable> {
  let columns: Updateable<MessagesTable> = {};
  for (const key of typedKeys(patch)) {
    if (key === "chatId") continue;
    const value = patch[key];
    if (value === undefined) continue;
    const next = patchColumnFor(key, value);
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

async function replaceGeneration(
  trx: Transaction<PostgresDatabase>,
  chatId: string,
  messageId: string,
  info: MessageGenerationInfo,
): Promise<void> {
  await trx
    .deleteFrom("chat.message_generation")
    .where("chat_id", "=", chatId)
    .where("message_id", "=", messageId)
    .execute();
  if (Object.keys(info).length === 0) return;
  await trx
    .insertInto("chat.message_generation")
    .values(buildGenerationInsert(chatId, messageId, info))
    .execute();
}

async function replacePromptInfo(
  trx: Transaction<PostgresDatabase>,
  chatId: string,
  messageId: string,
  info: MessagePresetInfo,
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
  if (Object.keys(info).length === 0) return;
  await trx
    .insertInto("chat.message_prompt_info")
    .values({
      chat_id: chatId,
      message_id: messageId,
      prompt_name: info.promptName ?? null,
    })
    .execute();
  if (info.promptToggles && info.promptToggles.length > 0) {
    await trx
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
    await trx
      .insertInto("chat.message_prompt_items")
      .values(
        info.promptText.map((item, position) => ({
          chat_id: chatId,
          message_id: messageId,
          position,
          payload: JSON.stringify(item),
        })),
      )
      .execute();
  }
}

async function replaceIllustrations(
  trx: Transaction<PostgresDatabase>,
  chatId: string,
  messageId: string,
  illustrations: Message["illustrations"],
): Promise<void> {
  await trx
    .deleteFrom("chat.message_attributes")
    .where("chat_id", "=", chatId)
    .where("message_id", "=", messageId)
    .where("key", "=", "illustrations")
    .execute();
  if (illustrations.length === 0) return;
  await trx
    .insertInto("chat.message_attributes")
    .values({
      chat_id: chatId,
      message_id: messageId,
      key: "illustrations",
      value: JSON.stringify(illustrations),
    })
    .execute();
}

/**
 * Creates a message in `chatId` and links it to the active branch.
 * `chatId`에 메시지를 생성하고 활성 브랜치에 연결한다.
 */
export async function createMessage(
  db: Kysely<PostgresDatabase>,
  chatId: string,
  message: MessageCreate,
  onRevision?: (rev: number) => void,
): Promise<Message> {
  const { created, position: requested } = buildMessage(message);
  const id = created.chatId;
  const revision = await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const next = await beginRevision(trx, "message:create");
    let position = requested;
    if (position === undefined) {
      const last = await trx
        .selectFrom("chat.messages")
        .select("position")
        .where("chat_id", "=", chatId)
        .orderBy("position", "desc")
        .limit(1)
        .executeTakeFirst();
      position = last ? last.position + 1 : 0;
    }
    const isBinary = created.data.includes("\0");
    await trx
      .insertInto("chat.messages")
      .values({
        chat_id: chatId,
        id,
        position,
        role: created.role,
        content_text: isBinary ? null : created.data,
        content_binary: isBinary ? encodeUtf16LeBytes(created.data) : null,
        saying_character_id: created.saying,
        sent_time: created.time,
        sender_name: created.name,
        other_user: created.otherUser,
        disabled_scope: encodeDisabled(created.disabled),
        is_comment: created.isComment,
      })
      .execute();
    await replaceGeneration(trx, chatId, id, created.generationInfo);
    await replacePromptInfo(trx, chatId, id, created.promptInfo);
    await replaceIllustrations(trx, chatId, id, created.illustrations);
    await ensureChatBranchGraph(trx, chatId);
    await linkIncomingMessagesToActiveBranches(trx, [{ chatId, id, position }]);
    return next;
  });
  onRevision?.(revision);
  return created;
}

/**
 * Deletes a message by ID after detaching it from the branch graph.
 * 브랜치 그래프에서 분리한 뒤 ID로 메시지를 삭제한다.
 */
export async function deleteMessageById(
  db: Kysely<PostgresDatabase>,
  id: string,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const existing = await trx
      .selectFrom("chat.messages")
      .select("chat_id")
      .where("id", "=", id)
      .executeTakeFirst();
    if (!existing) return;
    await lockStorageRevision(trx);
    const revision = await beginRevision(trx, "message:delete");
    onRevision?.(revision);
    await detachMessagesFromBranchGraph(trx, [
      { chatId: existing.chat_id, ids: [id] },
    ]);
    await trx
      .deleteFrom("chat.messages")
      .where("chat_id", "=", existing.chat_id)
      .where("id", "=", id)
      .execute();
  });
}

/**
 * Lists ordered active-branch message IDs for a chat.
 * 채팅의 활성 브랜치 메시지 ID 목록을 순서대로 조회한다.
 */
export async function listMessageIds(
  db: Kysely<PostgresDatabase>,
  chatId: string,
): Promise<string[]> {
  return db.transaction().execute((trx) =>
    loadActiveBranchMessageIds(trx, chatId),
  );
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

interface MessageRelatedMaps {
  genById: Map<string, Selectable<MessageGenerationTable>>;
  promptInfoById: Map<string, Selectable<MessagePromptInfoTable>>;
  togglesById: Map<string, Selectable<MessagePromptTogglesTable>[]>;
  itemsById: Map<string, OpenAIChat[]>;
  illustrationsById: Map<string, Message["illustrations"]>;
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
  db: Kysely<PostgresDatabase>,
  foundIds: string[],
  needPrompt: boolean,
) {
  if (!needPrompt) return [[], [], []] as const;
  return Promise.all([
    db.selectFrom("chat.message_prompt_info").selectAll().where("message_id", "in", foundIds).execute(),
    db.selectFrom("chat.message_prompt_toggles").selectAll().where("message_id", "in", foundIds).orderBy("position", "asc").execute(),
    db.selectFrom("chat.message_prompt_items").selectAll().where("message_id", "in", foundIds).orderBy("position", "asc").execute(),
  ]);
}

async function loadRelatedMaps(
  db: Kysely<PostgresDatabase>,
  foundIds: string[],
  keySet: Set<keyof MessageFields>,
): Promise<MessageRelatedMaps> {
  const [genRows, [infoRows, toggleRows, itemRows], attrRows] = await Promise.all([
    keySet.has("generationInfo")
      ? db.selectFrom("chat.message_generation").selectAll().where("message_id", "in", foundIds).execute()
      : Promise.resolve([]),
    loadPromptRows(db, foundIds, keySet.has("promptInfo")),
    keySet.has("illustrations")
      ? db.selectFrom("chat.message_attributes").select(["message_id", "value"]).where("message_id", "in", foundIds).where("key", "=", "illustrations").execute()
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
  return {
    genById: new Map(genRows.map((r) => [r.message_id, r])),
    promptInfoById: new Map(infoRows.map((r) => [r.message_id, r])),
    togglesById,
    itemsById,
    illustrationsById: new Map(attrRows.map((r) => [r.message_id, r.value])),
  };
}

type MessagePartialRow = Omit<
  Partial<Selectable<MessagesTable>>,
  "content_binary"
> & {
  content_binary?: Uint8Array | null;
};

function buildMessageFields(
  id: string,
  row: MessagePartialRow,
  maps: MessageRelatedMaps,
): MessageFields {
  const data =
    row.content_binary instanceof Uint8Array
      ? decodeUtf16LeBytes(row.content_binary)
      : (row.content_text ?? "");
  return {
    chatId: id,
    illustrations: maps.illustrationsById.get(id) ?? [],
    role: row.role ?? "user",
    data,
    saying: row.saying_character_id ?? "",
    time: row.sent_time != null ? row.sent_time : 0,
    generationInfo: mapGenerationRow(maps.genById.get(id)),
    promptInfo: mapPromptRow(id, maps),
    name: row.sender_name ?? "",
    otherUser: row.other_user === true,
    disabled: readDisabled(row.disabled_scope),
    isComment: row.is_comment === true,
  };
}

/**
 * Reads requested fields for multiple messages in input ID order.
 * 입력 ID 순서대로 여러 메시지의 요청 필드를 조회한다.
 */
export async function readMessagesMany<K extends keyof MessageFields>(
  db: Kysely<PostgresDatabase>,
  ids: readonly string[],
  keys: readonly [K, ...K[]],
): Promise<Array<Pick<MessageFields, K>>> {
  if (ids.length === 0) return [];
  const rows: MessagePartialRow[] = await db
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
  const maps = await loadRelatedMaps(db, foundIds, new Set(keys));
  const result: Array<Pick<MessageFields, K>> = [];
  for (const id of ids) {
    const row = byId.get(id);
    if (!row) continue;
    result.push(projectFields(buildMessageFields(id, row, maps), keys));
  }
  return result;
}

/**
 * Reads requested fields for a single message by ID.
 * ID로 단일 메시지의 요청 필드를 조회한다.
 */
export async function readMessage<K extends keyof MessageFields>(
  db: Kysely<PostgresDatabase>,
  id: string,
  keys: readonly [K, ...K[]],
): Promise<Pick<MessageFields, K>> {
  const rows = await readMessagesMany(db, [id], keys);
  if (rows.length === 0) throw new Error(`Message not found: ${id}`);
  return rows[0];
}

/**
 * Partially updates fields on an existing message by ID.
 * ID로 기존 메시지의 필드를 부분 수정한다.
 */
export async function updateMessage(
  db: Kysely<PostgresDatabase>,
  id: string,
  patch: MessagePatch,
  { onRevision, expectedRevision }: { onRevision: (rev: number) => void; expectedRevision?: number },
): Promise<void> {
  if (patch.chatId !== undefined && patch.chatId !== id) {
    throw new Error("Message ID mismatch");
  }
  if (Object.keys(patch).length === 0) return;
  const revision = await db.transaction().execute(async (trx) => {
    const current = await lockStorageRevision(trx);
    if (expectedRevision !== undefined && current !== expectedRevision) {
      throw new PostgresRevisionConflictError(current);
    }
    const existing = await trx
      .selectFrom("chat.messages")
      .select("chat_id")
      .where("id", "=", id)
      .executeTakeFirst();
    if (!existing) throw new Error(`Message not found: ${id}`);
    const revision = await beginRevision(trx, "message:update");
    const columns = toMessageColumnUpdate(patch);
    if (Object.keys(columns).length > 0) {
      await trx
        .updateTable("chat.messages")
        .set(columns)
        .where("chat_id", "=", existing.chat_id)
        .where("id", "=", id)
        .execute();
    }
    if (patch.generationInfo !== undefined) {
      await replaceGeneration(trx, existing.chat_id, id, patch.generationInfo);
    }
    if (patch.promptInfo !== undefined) {
      await replacePromptInfo(trx, existing.chat_id, id, patch.promptInfo);
    }
    if (patch.illustrations !== undefined) {
      await replaceIllustrations(trx, existing.chat_id, id, patch.illustrations);
    }
    return revision;
  });
  onRevision(revision);
}
