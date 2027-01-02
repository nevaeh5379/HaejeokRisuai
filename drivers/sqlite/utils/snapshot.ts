import type { SystemTables } from "../../../shared/protocol/tables/system.ts";
import { readSnapshotSettings } from "../../common/snapshotSettings.ts";
import type { Kysely, Transaction } from "kysely";
import type { SqlDatabaseSnapshotResult } from "../../../shared/storage/src/sqlStorage.ts";
import {
  createCharacterRelations,
  createChatRelations,
  createMessageRelations,
  rebuildDatabaseGraph,
} from "../kysely/commonHelpers.ts";
import {
  characterAttributeRowSchema,
  chatAttributeRowSchema,
} from "../../common/rowSchemas.ts";
import { decodeDatabaseSnapshot } from "../../common/legacyDatabaseSnapshot.ts";
import { rebuildCharacter, rebuildMessage } from "../codecs/relationalCodec.ts";
import type { PostgresDatabase } from "../kysely/type.ts";
import { rebuildChatSnapshot } from "./chat.ts";

/** Core character rows of the snapshot. 스냅샷의 캐릭터 기본 행. */
async function loadSnapshotCharacterCore(trx: Transaction<PostgresDatabase>) {
  const characters = await trx
    .selectFrom("character.characters")
    .selectAll()
    .orderBy("position", "asc")
    .orderBy("id", "asc")
    .execute();
  const charAttributes = await trx
    .selectFrom("character.attributes")
    .selectAll()
    .orderBy("character_id", "asc")
    .orderBy("key", "asc")
    .execute();
  const charTags = await trx
    .selectFrom("character.tags")
    .selectAll()
    .orderBy("character_id", "asc")
    .orderBy("position", "asc")
    .execute();
  const charGreetings = await trx
    .selectFrom("character.greetings")
    .selectAll()
    .orderBy("character_id", "asc")
    .orderBy("greeting_type", "asc")
    .orderBy("position", "asc")
    .execute();
  const charBiases = await trx
    .selectFrom("character.biases")
    .selectAll()
    .orderBy("character_id", "asc")
    .orderBy("position", "asc")
    .execute();
  const charEmotions = await trx
    .selectFrom("character.emotions")
    .selectAll()
    .orderBy("character_id", "asc")
    .orderBy("position", "asc")
    .execute();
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
async function loadSnapshotCharacterRelations(
  trx: Transaction<PostgresDatabase>,
) {
  const charModules = await trx
    .selectFrom("character.modules")
    .selectAll()
    .orderBy("character_id", "asc")
    .orderBy("position", "asc")
    .execute();
  const charGroupMembers = await trx
    .selectFrom("character.group_members")
    .selectAll()
    .orderBy("group_id", "asc")
    .orderBy("position", "asc")
    .execute();
  const charChatFolders = await trx
    .selectFrom("character.chat_folders")
    .selectAll()
    .orderBy("character_id", "asc")
    .orderBy("position", "asc")
    .execute();
  const charScripts = await trx
    .selectFrom("character.scripts")
    .selectAll()
    .orderBy("character_id", "asc")
    .orderBy("script_kind", "asc")
    .orderBy("position", "asc")
    .execute();
  const charSdData = await trx
    .selectFrom("character.sd_data")
    .selectAll()
    .orderBy("character_id", "asc")
    .orderBy("position", "asc")
    .execute();
  const charAssets = await trx
    .selectFrom("character.assets")
    .selectAll()
    .orderBy("character_id", "asc")
    .orderBy("position", "asc")
    .execute();
  const charLore = await trx
    .selectFrom("character.lore_entries")
    .selectAll()
    .orderBy("character_id", "asc")
    .orderBy("position", "asc")
    .execute();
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
  const chats = await trx
    .selectFrom("chat.chats")
    .selectAll()
    .orderBy("character_id", "asc")
    .orderBy("position", "asc")
    .orderBy("id", "asc")
    .execute();
  const chatAttributes = await trx
    .selectFrom("chat.attributes")
    .selectAll()
    .orderBy("chat_id", "asc")
    .orderBy("key", "asc")
    .execute();
  const chatSuggestions = await trx
    .selectFrom("chat.suggestions")
    .selectAll()
    .orderBy("chat_id", "asc")
    .orderBy("position", "asc")
    .execute();
  const chatModules = await trx
    .selectFrom("chat.modules")
    .selectAll()
    .orderBy("chat_id", "asc")
    .orderBy("position", "asc")
    .execute();
  const chatScriptState = await trx
    .selectFrom("chat.script_state")
    .selectAll()
    .orderBy("chat_id", "asc")
    .orderBy("key", "asc")
    .execute();
  const chatBookmarks = await trx
    .selectFrom("chat.bookmarks")
    .selectAll()
    .orderBy("chat_id", "asc")
    .orderBy("position", "asc")
    .execute();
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
  const chatMemory = await trx
    .selectFrom("chat.memory")
    .selectAll()
    .orderBy("chat_id", "asc")
    .orderBy("memory_type", "asc")
    .execute();
  const chatLore = await trx
    .selectFrom("chat.lore_entries")
    .selectAll()
    .orderBy("chat_id", "asc")
    .orderBy("position", "asc")
    .execute();
  return { chatMemory, chatLore };
}

/** Message rows and their relations in the snapshot. 스냅샷의 메시지 행과 관련 행. */
async function loadSnapshotMessages(trx: Transaction<PostgresDatabase>) {
  const messages = await trx
    .selectFrom("chat.messages")
    .selectAll()
    .orderBy("chat_id", "asc")
    .orderBy("position", "asc")
    .orderBy("id", "asc")
    .execute();
  const msgAttributes = await trx
    .selectFrom("chat.message_attributes")
    .selectAll()
    .where("key", "in", ["illustrations", "generationInfo.contextBreakdown"])
    .orderBy("chat_id", "asc")
    .orderBy("message_id", "asc")
    .orderBy("key", "asc")
    .execute();
  const msgGeneration = await trx
    .selectFrom("chat.message_generation")
    .selectAll()
    .execute();
  const msgPromptInfo = await trx
    .selectFrom("chat.message_prompt_info")
    .selectAll()
    .execute();
  const msgPromptToggles = await trx
    .selectFrom("chat.message_prompt_toggles")
    .selectAll()
    .orderBy("chat_id", "asc")
    .orderBy("message_id", "asc")
    .orderBy("position", "asc")
    .execute();
  const msgPromptItems = await trx
    .selectFrom("chat.message_prompt_items")
    .selectAll()
    .orderBy("chat_id", "asc")
    .orderBy("message_id", "asc")
    .orderBy("position", "asc")
    .execute();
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

/** Rebuilds the relational graph sections of the snapshot database. 스냅샷 데이터베이스의 관계 그래프를 재구성한다. */
function rebuildSnapshotGraph(
  database: ReturnType<typeof decodeDatabaseSnapshot>,
  rows: SnapshotGraphRows,
): void {
  const { charCore, charRelations, chatCore, chatRelations, messageRows } =
    rows;
  rebuildDatabaseGraph({
    database,
    characters: charCore.characters,
    chats: chatCore.chats,
    messages: messageRows.messages,
    characterRelations: createCharacterRelations({
      attributes: charCore.charAttributes.map((row) =>
        characterAttributeRowSchema.parse(row),
      ),
      tags: charCore.charTags,
      greetings: charCore.charGreetings,
      biases: charCore.charBiases,
      emotions: charCore.charEmotions,
      modules: charRelations.charModules,
      groupMembers: charRelations.charGroupMembers,
      chatFolders: charRelations.charChatFolders,
      scripts: charRelations.charScripts,
      sdData: charRelations.charSdData,
      assets: charRelations.charAssets,
      lore: charRelations.charLore,
    }),
    chatRelations: createChatRelations({
      attributes: chatCore.chatAttributes.map((row) =>
        chatAttributeRowSchema.parse(row),
      ),
      suggestions: chatCore.chatSuggestions,
      modules: chatCore.chatModules,
      scriptState: chatCore.chatScriptState,
      bookmarks: chatCore.chatBookmarks,
      memory: chatRelations.chatMemory,
      lore: chatRelations.chatLore,
    }),
    messageRelations: createMessageRelations({
      attributes: messageRows.msgAttributes,
      generations: messageRows.msgGeneration,
      promptInfos: messageRows.msgPromptInfo,
      promptToggles: messageRows.msgPromptToggles,
      promptItems: messageRows.msgPromptItems,
    }),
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
    const revision = meta.revision;
    if (!meta.initialized) {
      return { revision, database: null };
    }

    // Run snapshot reads sequentially on SQLite's single connection so Android
    // never opens 36 concurrent NativeSqlite query pipes and threads at once.
    // Android에서 36개의 NativeSqlite 쿼리 파이프와 스레드를 동시에 열지 않도록
    // 스냅샷 읽기를 SQLite 단일 커넥션에서 순차적으로 실행한다.
    const settings = await readSnapshotSettings(
      trx.$pickTables<keyof SystemTables>(),
    );
    const charCore = await loadSnapshotCharacterCore(trx);
    const charRelations = await loadSnapshotCharacterRelations(trx);
    const chatCore = await loadSnapshotChatCore(trx);
    const chatRelations = await loadSnapshotChatRelations(trx);
    const messageRows = await loadSnapshotMessages(trx);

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
