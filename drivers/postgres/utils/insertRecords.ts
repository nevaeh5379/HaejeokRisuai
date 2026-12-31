import { sql, type Transaction } from "kysely";
import type { PostgresDatabase } from "../type.ts";
import { encodeJsonValue } from "../jsonCodec.ts";
import { splitCharacter, splitChat } from "../relationalCodec.ts";

import { insertBatched } from "../domains/shared.ts";
import type {
  CharacterCreate,
  GroupCreate,
  ChatCreate,
} from "../../../shared/protocol/domain/storageWrites.ts";

/** Inputs of a full-document character insert. 전체 문서 캐릭터 삽입 입력. */
type CharacterInsertInput = {
  id: string;
  position: number;
  data: CharacterCreate | GroupCreate;
};

/** Inserts script and lore relation rows of a split character. 분리된 캐릭터의 스크립트·로어 관계 행을 삽입한다. */
async function insertCharacterPayloadRelations(
  trx: Transaction<PostgresDatabase>,
  split: ReturnType<typeof splitCharacter>,
): Promise<void> {
  if (split.scripts.length > 0) {
    await insertBatched(
      trx,
      "character.scripts",
      split.scripts.map((r) => ({
        ...r,
        trigger_payload:
          r.trigger_payload === null
            ? null
            : sql<
                PostgresDatabase["character.scripts"]["trigger_payload"]
              >`${JSON.stringify(encodeJsonValue(r.trigger_payload))}::jsonb`,
      })),
    );
  }
  if (split.lore.length > 0) {
    await insertBatched(trx, "character.lore_entries", split.lore);
  }
  await insertBatched(trx, "character.sd_data", split.sdData);
  await insertBatched(trx, "character.assets", split.assets);
}

/**
 * Performs a full-document character insert within a transaction.
 * 트랜잭션 안에서 전체 문서 캐릭터 삽입를 수행한다.
 */
export async function insertCharacterInTrx(
  trx: Transaction<PostgresDatabase>,
  input: CharacterInsertInput,
): Promise<void> {
  const { id, position, data } = input;
  const split = splitCharacter({ id, position, data });
  const core = split.core;

  await trx
    .insertInto("character.characters")
    .values({
      ...core,
      updated_at: sql`now()`,
    })
    .execute();

  if (split.attributes.length > 0) {
    await insertBatched(
      trx,
      "character.attributes",
      split.attributes.map((r) => ({
        character_id: id,
        key: r.key,
        value: JSON.stringify(encodeJsonValue(r.value)),
      })),
    );
  }
  await insertBatched(trx, "character.tags", split.tags);
  await insertBatched(trx, "character.greetings", split.greetings);
  await insertBatched(trx, "character.biases", split.biases);
  await insertBatched(trx, "character.emotions", split.emotions);
  await insertBatched(trx, "character.modules", split.modules);
  await insertBatched(trx, "character.group_members", split.groupMembers);
  await insertBatched(trx, "character.chat_folders", split.chatFolders);
  await insertCharacterPayloadRelations(trx, split);
}

/** Inputs of a full-document chat insert. 전체 문서 채팅 삽입 입력. */
export type ChatInsertInput = {
  id: string;
  characterId: string;
  position: number;
  data: ChatCreate;
};

/** Inserts memory and lore relation rows of a split chat. 분리된 채팅의 메모리·로어 관계 행을 삽입한다. */
async function insertChatPayloadRelations(
  trx: Transaction<PostgresDatabase>,
  split: ReturnType<typeof splitChat>,
): Promise<void> {
  if (split.memory.length > 0) {
    await insertBatched(trx, "chat.memory", split.memory);
  }
  if (split.lore.length > 0) {
    await insertBatched(trx, "chat.lore_entries", split.lore);
  }
}

/**
 * Performs a full-document chat insert within a transaction.
 * 트랜잭션 안에서 전체 문서 채팅 삽입를 수행한다.
 */
export async function insertChatInTrx(
  trx: Transaction<PostgresDatabase>,
  input: ChatInsertInput,
): Promise<void> {
  const { id, characterId, position, data } = input;
  const split = splitChat({ id, characterId, position, data });
  const core = split.core;

  await trx
    .insertInto("chat.chats")
    .values({
      ...core,
      updated_at: sql`now()`,
    })
    .execute();

  if (split.attributes.length > 0) {
    await insertBatched(
      trx,
      "chat.attributes",
      split.attributes.map((r) => ({
        chat_id: id,
        key: r.key,
        value: JSON.stringify(encodeJsonValue(r.value)),
      })),
    );
  }
  await insertBatched(trx, "chat.suggestions", split.suggestions);
  await insertBatched(trx, "chat.modules", split.modules);
  await insertBatched(trx, "chat.script_state", split.scriptState);
  await insertBatched(trx, "chat.bookmarks", split.bookmarks);
  await insertChatPayloadRelations(trx, split);
}
