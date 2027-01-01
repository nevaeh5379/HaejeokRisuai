import type { ColumnType, InsertObject, Transaction } from "kysely";
import type {
  CharacterCreate,
  ChatCreate,
  GroupCreate,
} from "../../../shared/protocol/domain/storageWrites.ts";
import type { CharacterTables } from "../../../shared/protocol/tables/character.ts";
import type { ChatTables } from "../../../shared/protocol/tables/chat.ts";
import { encodeJsonValue } from "../../postgres/jsonCodec.ts";
import { splitCharacter } from "../codecs/relationalCodecCharacter.ts";
import { splitChat } from "../codecs/relationalCodecChat.ts";

/** Inputs of a full-document character insert. 전체 문서 캐릭터 삽입 입력. */
export type CharacterInsertInput = {
  id: string;
  position: number;
  data: CharacterCreate | GroupCreate;
};

/** Inputs of a full-document chat insert. 전체 문서 채팅 삽입 입력. */
export type ChatInsertInput = {
  id: string;
  characterId: string;
  position: number;
  data: ChatCreate;
};

/**
 * Minimal table subset populated by {@link createRecordInserters}.
 * {@link createRecordInserters}가 채우는 최소 테이블 집합.
 */
export interface RecordInsertDbTables {
  "character.attributes": Omit<
    CharacterTables["character.attributes"],
    "value"
  > & {
    value: ColumnType<
      CharacterTables["character.attributes"]["value"],
      CharacterTables["character.attributes"]["value"] | string,
      CharacterTables["character.attributes"]["value"] | string
    >;
  };
  "character.tags": CharacterTables["character.tags"];
  "character.greetings": CharacterTables["character.greetings"];
  "character.biases": CharacterTables["character.biases"];
  "character.emotions": CharacterTables["character.emotions"];
  "character.modules": CharacterTables["character.modules"];
  "character.group_members": CharacterTables["character.group_members"];
  "character.chat_folders": CharacterTables["character.chat_folders"];
  "character.lore_entries": Omit<
    CharacterTables["character.lore_entries"],
    "cache_payload"
  > & {
    cache_payload: ColumnType<
      CharacterTables["character.lore_entries"]["cache_payload"],
      CharacterTables["character.lore_entries"]["cache_payload"] | string,
      CharacterTables["character.lore_entries"]["cache_payload"] | string
    >;
  };
  "character.sd_data": CharacterTables["character.sd_data"];
  "character.assets": CharacterTables["character.assets"];
  "chat.attributes": Omit<ChatTables["chat.attributes"], "value"> & {
    value: ColumnType<
      ChatTables["chat.attributes"]["value"],
      ChatTables["chat.attributes"]["value"] | string,
      ChatTables["chat.attributes"]["value"] | string
    >;
  };
  "chat.suggestions": ChatTables["chat.suggestions"];
  "chat.modules": ChatTables["chat.modules"];
  "chat.script_state": ChatTables["chat.script_state"];
  "chat.bookmarks": ChatTables["chat.bookmarks"];
  "chat.memory": Omit<ChatTables["chat.memory"], "payload"> & {
    payload: ColumnType<
      ChatTables["chat.memory"]["payload"],
      ChatTables["chat.memory"]["payload"] | string,
      ChatTables["chat.memory"]["payload"] | string
    >;
  };
  "chat.lore_entries": Omit<
    ChatTables["chat.lore_entries"],
    "cache_payload"
  > & {
    cache_payload: ColumnType<
      ChatTables["chat.lore_entries"]["cache_payload"],
      ChatTables["chat.lore_entries"]["cache_payload"] | string,
      ChatTables["chat.lore_entries"]["cache_payload"] | string
    >;
  };
}

/**
 * Driver-specific table insert hooks supplied to {@link createRecordInserters}.
 * {@link createRecordInserters}에 전달하는 드라이버별 테이블 삽입 훅.
 */
export interface RecordInserterDriverAdapter<DB> {
  pickTrxTables(trx: Transaction<DB>): Transaction<RecordInsertDbTables>;
  batchSizeForColumns(columns: number): number;
  insertCharacterCore(
    trx: Transaction<DB>,
    core: ReturnType<typeof splitCharacter>["core"],
  ): Promise<void>;
  insertCharacterScripts(
    trx: Transaction<DB>,
    scripts: ReturnType<typeof splitCharacter>["scripts"],
  ): Promise<void>;
  insertChatCore(
    trx: Transaction<DB>,
    core: ReturnType<typeof splitChat>["core"],
  ): Promise<void>;
}

async function insertRowsBatched<T extends keyof RecordInsertDbTables>(
  picked: Transaction<RecordInsertDbTables>,
  batchSizeForColumns: (columns: number) => number,
  table: T,
  rows: readonly InsertObject<RecordInsertDbTables, T>[],
): Promise<void> {
  if (rows.length === 0) return;
  const columns = Math.max(1, Object.keys(rows[0] ?? {}).length);
  const batchRows = Math.max(1, batchSizeForColumns(columns));
  for (let start = 0; start < rows.length; start += batchRows) {
    await picked
      .insertInto(table)
      .values(rows.slice(start, start + batchRows))
      .execute();
  }
}

async function insertCharacterWithAdapter<DB>(
  adapter: RecordInserterDriverAdapter<DB>,
  trx: Transaction<DB>,
  input: CharacterInsertInput,
): Promise<void> {
  const { id, position, data } = input;
  const split = splitCharacter({ id, position, data });
  const picked = adapter.pickTrxTables(trx);
  const batch = adapter.batchSizeForColumns;

  await adapter.insertCharacterCore(trx, split.core);
  if (split.attributes.length > 0) {
    const attrRows = split.attributes.map((r) => ({
      character_id: id,
      key: r.key,
      value: JSON.stringify(encodeJsonValue(r.value)),
    }));
    await insertRowsBatched(picked, batch, "character.attributes", attrRows);
  }
  await insertRowsBatched(picked, batch, "character.tags", split.tags);
  await insertRowsBatched(picked, batch, "character.greetings", split.greetings);
  await insertRowsBatched(picked, batch, "character.biases", split.biases);
  await insertRowsBatched(picked, batch, "character.emotions", split.emotions);
  await insertRowsBatched(picked, batch, "character.modules", split.modules);
  await insertRowsBatched(picked, batch, "character.group_members", split.groupMembers);
  await insertRowsBatched(picked, batch, "character.chat_folders", split.chatFolders);
  await adapter.insertCharacterScripts(trx, split.scripts);
  await insertRowsBatched(picked, batch, "character.lore_entries", split.lore);
  await insertRowsBatched(picked, batch, "character.sd_data", split.sdData);
  await insertRowsBatched(picked, batch, "character.assets", split.assets);
}

async function insertChatWithAdapter<DB>(
  adapter: RecordInserterDriverAdapter<DB>,
  trx: Transaction<DB>,
  input: ChatInsertInput,
): Promise<void> {
  const { id, characterId, position, data } = input;
  const split = splitChat({ id, characterId, position, data });
  const picked = adapter.pickTrxTables(trx);
  const batchSize = adapter.batchSizeForColumns;

  await adapter.insertChatCore(trx, split.core);
  if (split.attributes.length > 0) {
    await insertRowsBatched(
      picked,
      batchSize,
      "chat.attributes",
      split.attributes.map((r) => ({
        chat_id: id,
        key: r.key,
        value: JSON.stringify(encodeJsonValue(r.value)),
      })),
    );
  }
  await insertRowsBatched(
    picked,
    batchSize,
    "chat.suggestions",
    split.suggestions,
  );
  await insertRowsBatched(picked, batchSize, "chat.modules", split.modules);
  await insertRowsBatched(
    picked,
    batchSize,
    "chat.script_state",
    split.scriptState,
  );
  await insertRowsBatched(picked, batchSize, "chat.bookmarks", split.bookmarks);
  await insertRowsBatched(picked, batchSize, "chat.memory", split.memory);
  await insertRowsBatched(picked, batchSize, "chat.lore_entries", split.lore);
}

/**
 * Builds shared `insertCharacterInTrx` and `insertChatInTrx` helpers for one SQL driver.
 * 단일 SQL 드라이버용 공용 `insertCharacterInTrx`와 `insertChatInTrx` 헬퍼를 생성한다.
 *
 * @param adapter - Driver-specific core and batched insert callbacks. 드라이버별 핵심 행 및 배치 삽입 콜백.
 * @returns Full-document character and chat inserters. 전체 문서 캐릭터·채팅 삽입 함수 모음.
 */
export function createRecordInserters<DB>(
  adapter: RecordInserterDriverAdapter<DB>,
) {
  return {
    insertCharacterInTrx: (trx: Transaction<DB>, input: CharacterInsertInput) =>
      insertCharacterWithAdapter(adapter, trx, input),
    insertChatInTrx: (trx: Transaction<DB>, input: ChatInsertInput) =>
      insertChatWithAdapter(adapter, trx, input),
  };
}
