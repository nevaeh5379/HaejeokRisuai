import type { SystemTables } from "../../../shared/protocol/tables/system.ts";
import { readSnapshotSettings } from "../../common/snapshotSettings.ts";
import { readBigIntNumber } from "../../common/sqlDialect.ts";
import type { Kysely, Transaction } from "kysely";
import type { z } from "zod";
import type { Database } from "../../../shared/protocol/domain/legacy/database.ts";
import type { SqlDatabaseSnapshotResult } from "../../../shared/storage/src/sqlStorage.ts";
import {
  createCharacterRelations,
  createChatRelations,
  createMessageRelations,
  rebuildDatabaseGraph,
} from "../../common/sqlStorageCommon.ts";
import { decodeDatabaseSnapshot } from "../../common/legacyDatabaseSnapshot.ts";
import {
  characterAssetRowSchema,
  characterAttributeRowSchema,
  characterBiasRowSchema,
  characterChatFolderRowSchema,
  characterEmotionRowSchema,
  characterGreetingRowSchema,
  characterGroupMemberRowSchema,
  characterLoreRowSchema,
  characterModuleRowSchema,
  characterScriptRowSchema,
  characterSdRowSchema,
  characterTagRowSchema,
  chatAttributeRowSchema,
  chatBookmarkRowSchema,
  chatLoreRowSchema,
  chatMemoryRowSchema,
  chatModuleRowSchema,
  chatScriptStateRowSchema,
  chatSuggestionRowSchema,
  messageAttributeRowSchema,
  messageGenerationRowSchema,
  messagePromptInfoRowSchema,
  messagePromptItemRowSchema,
  messagePromptToggleRowSchema,
} from "../../common/rowSchemas.ts";
import { rebuildCharacter, rebuildMessage } from "../relationalCodec.ts";
import type { PostgresDatabase } from "../type.ts";
import { rebuildChatSnapshot } from "./chat.ts";

/** Core character rows of the snapshot. 스냅샷의 캐릭터 기본 행. */
async function loadSnapshotCharacterCore(trx: Transaction<PostgresDatabase>) {
  const [characters, charAttributes, charTags, charGreetings, charBiases, charEmotions] = await Promise.all(
    [
      trx
        .selectFrom("character.characters")
        .selectAll()
        .orderBy("position", "asc")
        .orderBy("id", "asc")
        .execute(),
      trx
        .selectFrom("character.attributes")
        .selectAll()
        .orderBy("character_id", "asc")
        .orderBy("key", "asc")
        .execute(),
      trx
        .selectFrom("character.tags")
        .selectAll()
        .orderBy("character_id", "asc")
        .orderBy("position", "asc")
        .execute(),
      trx
        .selectFrom("character.greetings")
        .selectAll()
        .orderBy("character_id", "asc")
        .orderBy("greeting_type", "asc")
        .orderBy("position", "asc")
        .execute(),
      trx
        .selectFrom("character.biases")
        .selectAll()
        .orderBy("character_id", "asc")
        .orderBy("position", "asc")
        .execute(),
      trx
        .selectFrom("character.emotions")
        .selectAll()
        .orderBy("character_id", "asc")
        .orderBy("position", "asc")
        .execute(),
    ],
  );
  return {
    characters,
    charAttributes,
    charTags,
    charGreetings,
    charBiases,
    charEmotions,
  };
}

/** Relation character rows of the snapshot. 스냅샷의 캐릭터 관계 행. */
async function loadSnapshotCharacterRelations(trx: Transaction<PostgresDatabase>) {
  const [charModules, charGroupMembers, charChatFolders, charScripts, charSdData, charAssets, charLore] =
    await Promise.all([
      trx
        .selectFrom("character.modules")
        .selectAll()
        .orderBy("character_id", "asc")
        .orderBy("position", "asc")
        .execute(),
      trx
        .selectFrom("character.group_members")
        .selectAll()
        .orderBy("group_id", "asc")
        .orderBy("position", "asc")
        .execute(),
      trx
        .selectFrom("character.chat_folders")
        .selectAll()
        .orderBy("character_id", "asc")
        .orderBy("position", "asc")
        .execute(),
      trx
        .selectFrom("character.scripts")
        .selectAll()
        .orderBy("character_id", "asc")
        .orderBy("script_kind", "asc")
        .orderBy("position", "asc")
        .execute(),
      trx
        .selectFrom("character.sd_data")
        .selectAll()
        .orderBy("character_id", "asc")
        .orderBy("position", "asc")
        .execute(),
      trx
        .selectFrom("character.assets")
        .selectAll()
        .orderBy("character_id", "asc")
        .orderBy("position", "asc")
        .execute(),
      trx
        .selectFrom("character.lore_entries")
        .selectAll()
        .orderBy("character_id", "asc")
        .orderBy("position", "asc")
        .execute(),
    ]);
  return {
    charModules,
    charGroupMembers,
    charChatFolders,
    charScripts,
    charSdData,
    charAssets,
    charLore,
  };
}

/** Core chat rows of the snapshot. 스냅샷의 채팅 기본 행. */
async function loadSnapshotChatCore(trx: Transaction<PostgresDatabase>) {
  const [chats, chatAttributes, chatSuggestions, chatModules, chatScriptState, chatBookmarks] =
    await Promise.all([
      trx
        .selectFrom("chat.chats")
        .selectAll()
        .orderBy("character_id", "asc")
        .orderBy("position", "asc")
        .orderBy("id", "asc")
        .execute(),
      trx
        .selectFrom("chat.attributes")
        .selectAll()
        .orderBy("chat_id", "asc")
        .orderBy("key", "asc")
        .execute(),
      trx
        .selectFrom("chat.suggestions")
        .selectAll()
        .orderBy("chat_id", "asc")
        .orderBy("position", "asc")
        .execute(),
      trx
        .selectFrom("chat.modules")
        .selectAll()
        .orderBy("chat_id", "asc")
        .orderBy("position", "asc")
        .execute(),
      trx
        .selectFrom("chat.script_state")
        .selectAll()
        .orderBy("chat_id", "asc")
        .orderBy("key", "asc")
        .execute(),
      trx
        .selectFrom("chat.bookmarks")
        .selectAll()
        .orderBy("chat_id", "asc")
        .orderBy("position", "asc")
        .execute(),
    ]);
  return {
    chats,
    chatAttributes,
    chatSuggestions,
    chatModules,
    chatScriptState,
    chatBookmarks,
  };
}

/** Memory and lore rows of the snapshot chats. 스냅샷 채팅의 메모리 및 로어 행. */
async function loadSnapshotChatRelations(trx: Transaction<PostgresDatabase>) {
  const [chatMemory, chatLore] = await Promise.all([
    trx
      .selectFrom("chat.memory")
      .selectAll()
      .orderBy("chat_id", "asc")
      .orderBy("memory_type", "asc")
      .execute(),
    trx
      .selectFrom("chat.lore_entries")
      .selectAll()
      .orderBy("chat_id", "asc")
      .orderBy("position", "asc")
      .execute(),
  ]);
  return { chatMemory, chatLore };
}

/** Message rows and their relations in the snapshot. 스냅샷의 메시지 행과 관련 행. */
async function loadSnapshotMessages(trx: Transaction<PostgresDatabase>) {
  const [messages, msgAttributes, msgGeneration, msgPromptInfo, msgPromptToggles, msgPromptItems] =
    await Promise.all([
      trx
        .selectFrom("chat.messages")
        .selectAll()
        .orderBy("chat_id", "asc")
        .orderBy("position", "asc")
        .orderBy("id", "asc")
        .execute(),
      trx
        .selectFrom("chat.message_attributes")
        .selectAll()
        .where("key", "in", ["illustrations", "generationInfo.contextBreakdown"])
        .orderBy("chat_id", "asc")
        .orderBy("message_id", "asc")
        .orderBy("key", "asc")
        .execute(),
      trx.selectFrom("chat.message_generation").selectAll().execute(),
      trx.selectFrom("chat.message_prompt_info").selectAll().execute(),
      trx
        .selectFrom("chat.message_prompt_toggles")
        .selectAll()
        .orderBy("chat_id", "asc")
        .orderBy("message_id", "asc")
        .orderBy("position", "asc")
        .execute(),
      trx
        .selectFrom("chat.message_prompt_items")
        .selectAll()
        .orderBy("chat_id", "asc")
        .orderBy("message_id", "asc")
        .orderBy("position", "asc")
        .execute(),
    ]);
  return {
    messages,
    msgAttributes,
    msgGeneration,
    msgPromptInfo,
    msgPromptToggles,
    msgPromptItems,
  };
}

/** Relational snapshot rows grouped by domain. 도메인별로 묶은 관계형 스냅샷 행. */
type SnapshotGraphRows = {
  charCore: Awaited<ReturnType<typeof loadSnapshotCharacterCore>>;
  charRelations: Awaited<ReturnType<typeof loadSnapshotCharacterRelations>>;
  chatCore: Awaited<ReturnType<typeof loadSnapshotChatCore>>;
  chatRelations: Awaited<ReturnType<typeof loadSnapshotChatRelations>>;
  messageRows: Awaited<ReturnType<typeof loadSnapshotMessages>>;
};

/** Parses raw SQL rows with a concrete row schema. 구체 행 스키마로 원시 SQL 행을 파싱한다. */
function parseRows<TRow>(rows: readonly object[], schema: z.ZodType<TRow>): TRow[] {
  return rows.map((row) => schema.parse(row));
}

/** Snapshot database assembled before the relational graph is attached. 관계 그래프 연결 전에 조립한 스냅샷 데이터베이스. */
type SnapshotDatabase = Omit<Partial<Database>, "characters">;

/** Builds the character relation row groups from snapshot rows. 스냅샷에서 캐릭터 관계 행을 묶는다. */
function buildCharacterRelations(
  core: SnapshotGraphRows["charCore"],
  relations: SnapshotGraphRows["charRelations"],
): ReturnType<typeof createCharacterRelations> {
  return createCharacterRelations({
    attributes: parseRows(core.charAttributes, characterAttributeRowSchema),
    tags: parseRows(core.charTags, characterTagRowSchema),
    greetings: parseRows(core.charGreetings, characterGreetingRowSchema),
    biases: parseRows(core.charBiases, characterBiasRowSchema),
    emotions: parseRows(core.charEmotions, characterEmotionRowSchema),
    modules: parseRows(relations.charModules, characterModuleRowSchema),
    groupMembers: parseRows(relations.charGroupMembers, characterGroupMemberRowSchema),
    chatFolders: parseRows(relations.charChatFolders, characterChatFolderRowSchema),
    scripts: parseRows(relations.charScripts, characterScriptRowSchema),
    sdData: parseRows(relations.charSdData, characterSdRowSchema),
    assets: parseRows(relations.charAssets, characterAssetRowSchema),
    lore: parseRows(relations.charLore, characterLoreRowSchema),
  });
}

/** Builds the chat relation row groups from snapshot rows. 스냅샷에서 채팅 관계 행을 묶는다. */
function buildChatRelations(
  core: SnapshotGraphRows["chatCore"],
  relations: SnapshotGraphRows["chatRelations"],
): ReturnType<typeof createChatRelations> {
  return createChatRelations({
    attributes: parseRows(core.chatAttributes, chatAttributeRowSchema),
    suggestions: parseRows(core.chatSuggestions, chatSuggestionRowSchema),
    modules: parseRows(core.chatModules, chatModuleRowSchema),
    scriptState: parseRows(core.chatScriptState, chatScriptStateRowSchema),
    bookmarks: parseRows(core.chatBookmarks, chatBookmarkRowSchema),
    memory: parseRows(relations.chatMemory, chatMemoryRowSchema),
    lore: parseRows(relations.chatLore, chatLoreRowSchema),
  });
}

/** Builds the message relation row groups from snapshot rows. 스냅샷에서 메시지 관계 행을 묶는다. */
function buildMessageRelations(
  rows: SnapshotGraphRows["messageRows"],
): ReturnType<typeof createMessageRelations> {
  return createMessageRelations({
    attributes: parseRows(rows.msgAttributes, messageAttributeRowSchema),
    generations: parseRows(rows.msgGeneration, messageGenerationRowSchema),
    promptInfos: parseRows(rows.msgPromptInfo, messagePromptInfoRowSchema),
    promptToggles: parseRows(rows.msgPromptToggles, messagePromptToggleRowSchema),
    promptItems: parseRows(rows.msgPromptItems, messagePromptItemRowSchema),
  });
}

/** Rebuilds the relational graph sections of the snapshot database. 스냅샷 데이터베이스의 관계 그래프를 재구성한다. */
function rebuildSnapshotGraph(database: SnapshotDatabase, rows: SnapshotGraphRows): void {
  const { charCore, charRelations, chatCore, chatRelations, messageRows } = rows;
  rebuildDatabaseGraph({
    database,
    characters: charCore.characters,
    chats: chatCore.chats,
    messages: messageRows.messages.map((row) => ({
      ...row,
      content_binary: row.content_binary === null ? null : Buffer.from(row.content_binary),
    })),
    characterRelations: buildCharacterRelations(charCore, charRelations),
    chatRelations: buildChatRelations(chatCore, chatRelations),
    messageRelations: buildMessageRelations(messageRows),
    rebuildCharacter,
    rebuildChat: rebuildChatSnapshot,
    rebuildMessage,
  });
}

/**
 * Exports a full legacy aggregate `Database` snapshot in a single transaction. 단일 트랜잭션에서 전체 레거시 데이터베이스 스냅샷을 내보낸다.
 *
 * @param db - Kysely database instance. Kysely 데이터베이스 인스턴스.
 * @returns Snapshot result containing revision and database object, or `null` if metadata is missing. 리비전과 데이터베이스를 담은 스냅샷 결과 또는 메타데이터가 없을 때 null.
 */
export async function exportDatabaseSnapshot(
  db: Kysely<PostgresDatabase>,
): Promise<SqlDatabaseSnapshotResult | null> {
  return db.transaction().execute(async (trx) => {
    const meta = await trx
      .selectFrom("system.storage_meta")
      .select(["revision", "initialized"])
      .where("singleton", "=", true)
      .executeTakeFirst();

    if (!meta) return null;
    const revision = readBigIntNumber(meta.revision);
    if (!meta.initialized) {
      return { revision, database: null };
    }

    const settings = await readSnapshotSettings(trx.$pickTables<keyof SystemTables>());
    const [charCore, charRelations, chatCore, chatRelations, messageRows] = await Promise.all([
      loadSnapshotCharacterCore(trx),
      loadSnapshotCharacterRelations(trx),
      loadSnapshotChatCore(trx),
      loadSnapshotChatRelations(trx),
      loadSnapshotMessages(trx),
    ]);

    const database = decodeDatabaseSnapshot(settings);
    rebuildSnapshotGraph(database, {
      charCore,
      charRelations,
      chatCore,
      chatRelations,
      messageRows,
    });

    return {
      revision,
      database,
    };
  });
}
