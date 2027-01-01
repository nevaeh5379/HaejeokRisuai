import type { MessageFields } from "../../../shared/protocol/domain/message.ts";
import { v4 as randomUuid } from "uuid";
import type { Transaction } from "kysely";
import type { ISqlStorage } from "../../../shared/storage/src/sqlStorage.ts";
import type { CharacterTables } from "../../../shared/protocol/tables/character.ts";
import type { ChatTables } from "../../../shared/protocol/tables/chat.ts";
import type { SystemTables } from "../../../shared/protocol/tables/system.ts";
import { NO_AUTHOR_NOTE } from "../../../shared/protocol/src/authorNotes.ts";
import type {
  MessageCreate,
  StorageEntry,
} from "../../../shared/protocol/domain/storageWrites.ts";
import { encodeJsonValue } from "../../postgres/jsonCodec.ts";

export type WriteTables = CharacterTables &
  SystemTables &
  Omit<ChatTables, "chat.messages">;
export type WriteTransaction = Transaction<WriteTables>;
export type CreateRows<
  K extends
    | "character"
    | "group"
    | "chat"
    | "message"
    | "module"
    | "authorNote"
    | "preset",
> = Parameters<ISqlStorage[K]["createMany"]>[0];

/** Assigns append positions without reading existing documents. 기존 문서를 읽지 않고 추가 위치를 할당한다. */
export async function insertOrdered<T extends { position?: number }>(
  trx: WriteTransaction,
  table:
    "character.characters" | "system.bot_presets" | "system.module_records",
  rows: readonly T[],
  insert: (row: Omit<T, "position">, position: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  if (rows.some((row) => row.position === undefined)) {
    const result = await trx
      .selectFrom(table)
      .select((eb) => eb.fn.max<number | null>("position").as("last"))
      .executeTakeFirstOrThrow();
    next = (result.last ?? -1) + 1;
  }
  for (const row of rows) {
    const { position: requested, ...fields } = row;
    const position = requested ?? next;
    next = Math.max(next, position + 1);
    await insert(fields, position);
  }
}

/** Inserts chats in order within each owner. 소유자별로 순서에 맞춰 채팅을 삽입한다. */
export async function insertChats(
  trx: WriteTransaction,
  rows: CreateRows<"chat">,
  insert: (
    row: Omit<CreateRows<"chat">[number], "id" | "position">,
    id: string,
    position: number,
  ) => Promise<void>,
  ensureGraphs: (ids: string[]) => Promise<void>,
): Promise<void> {
  const ids: string[] = [];
  const next = new Map<string, number>();
  for (const row of rows) {
    const { id = randomUuid(), position: requested, ...fields } = row;
    const { characterId } = fields;
    let position = requested;
    if (position === undefined) {
      position = next.get(characterId);
      if (position === undefined) {
        const result = await trx
          .selectFrom("chat.chats")
          .select((eb) => eb.fn.max<number | null>("position").as("last"))
          .where("character_id", "=", characterId)
          .executeTakeFirstOrThrow();
        position = (result.last ?? -1) + 1;
      }
      next.set(characterId, position + 1);
    } else {
      next.delete(characterId);
      await trx
        .updateTable("chat.chats")
        .set((eb) => ({ position: eb("position", "+", 1) }))
        .where("character_id", "=", characterId)
        .where("position", ">=", position)
        .execute();
    }
    await insert(fields, id, position);
    ids.push(id);
    if (ids.length === 400) await ensureGraphs(ids.splice(0));
  }
  if (ids.length) await ensureGraphs(ids);
}

function buildMessageFlags(fields: Omit<MessageCreate, "id" | "position">) {
  return {
    name: fields.name ?? "",
    otherUser: fields.otherUser ?? false,
    disabled: fields.disabled ?? false,
    isComment: fields.isComment ?? false,
  };
}

/** Fills omitted message fields without storing ordering metadata in the message. 메시지에 정렬 메타데이터를 저장하지 않고 누락된 필드를 채운다. */
export function buildMessage({ id, position, ...fields }: MessageCreate): {
  created: MessageFields;
  position?: number;
} {
  const created: MessageFields = {
    role: fields.role,
    data: fields.data,
    chatId: id ?? (fields.chatId || randomUuid()),
    illustrations: fields.illustrations ?? [],
    saying: fields.saying ?? "",
    time: fields.time ?? 0,
    generationInfo: fields.generationInfo ?? {},
    promptInfo: fields.promptInfo ?? {},
    ...buildMessageFlags(fields),
  };
  return { created, position };
}

/** Inserts validated notes with their original timestamps. 검증된 노트를 원래 타임스탬프와 함께 삽입한다. */
export async function insertNotes(
  trx: WriteTransaction,
  rows: CreateRows<"authorNote">,
  hash: (content: string) => Promise<string> | string,
): Promise<void> {
  for (const {
    id = randomUuid(),
    name,
    content = "",
    updatedAt = Date.now(),
  } of rows) {
    await trx
      .insertInto("system.global_author_notes")
      .values({
        id,
        name,
        content,
        content_hash: await hash(content),
        updated_at: updatedAt,
      })
      .execute();
  }
}

/** Writes plugin entries in bounded batches. 플러그인 항목을 제한된 배치로 저장한다. */
export async function writePluginEntries(
  trx: WriteTransaction,
  entries: readonly StorageEntry[],
): Promise<void> {
  for (let i = 0; i < entries.length; i += 300) {
    const values = new Map(
      entries.slice(i, i + 300).map(({ key, value }) => [key, value]),
    );
    await trx
      .insertInto("system.plugin_custom_storage")
      .values(
        Array.from(values, ([key, value]) => ({
          key,
          value: JSON.stringify(encodeJsonValue(value)),
        })),
      )
      .onConflict((oc) =>
        oc.column("key").doUpdateSet((eb) => ({
          value: eb.ref("excluded.value"),
          updated_at: eb.ref("excluded.updated_at"),
        })),
      )
      .execute();
  }
}

/** Clears the live data without touching staged records or assets. 스테이징된 레코드와 자산을 유지한 채 현재 데이터를 비운다. */
export async function clearRecords(trx: WriteTransaction): Promise<void> {
  await trx.deleteFrom("chat.chats").execute();
  await trx.deleteFrom("character.characters").execute();
  await trx.deleteFrom("system.settings").execute();
  await trx.deleteFrom("system.bot_presets").execute();
  await trx.deleteFrom("system.module_records").execute();
  await trx.deleteFrom("system.plugin_records").execute();
  await trx.deleteFrom("system.plugin_custom_storage").execute();
  await trx
    .deleteFrom("system.global_author_notes")
    .where("id", "!=", NO_AUTHOR_NOTE)
    .execute();
  await trx.deleteFrom("system.global_author_note_settings").execute();
}
