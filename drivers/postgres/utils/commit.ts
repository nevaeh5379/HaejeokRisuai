//TODO Files requiring code review
import { createHash, randomUUID } from "node:crypto";
import { sql, type Insertable, type Kysely, type Transaction } from "kysely";
import type { Database } from "../../../shared/protocol/domain/legacy/database.ts";
import type { PluginMetadata } from "../../../shared/protocol/domain/pluginTypes.ts";
import type { SettingFields } from "../../../shared/protocol/domain/setting.ts";
import {
  AuthorNoteError,
  NO_AUTHOR_NOTE,
  type AuthorNoteRow,
} from "../../../shared/protocol/src/authorNotes.ts";
import {
  createSqlCommitValidator,
  type SqlCommit,
  type SqlCommitResult,
} from "../../../shared/protocol/src/sqlCommit.ts";
import type { SqlDatabaseSnapshotResult } from "../../../shared/storage/src/sqlStorage.ts";
import {
  createCharacterRelations,
  createChatRelations,
  createMessageRelations,
  rebuildDatabaseGraph,
  rebuildPluginRecords,
} from "../../common/sqlStorageCommon.ts";
import {
  PostgresPayloadError,
  PostgresRevisionConflictError,
} from "../../common/storageErrors.ts";
import { decodeJsonValue, decodeScript, encodeJsonValue } from "../jsonCodec.ts";
import {
  rebuildCharacter,
  rebuildMessage,
  splitCharacter,
  splitChat,
} from "../relationalCodec.ts";
import { rebuildSettings } from "../settingsCodec.ts";
import type { PostgresDatabase } from "../type.ts";
import * as authorNoteUtils from "./authorNote.ts";
import {
  detachMessagesFromBranchGraph,
  ensureChatBranchGraphs,
  linkIncomingMessagesToActiveBranches,
} from "./branch.ts";
import { rebuild as rebuildChat } from "./chat.ts";
import { upsertMessageInTransaction } from "./message.ts";
import { reorderModulesInTrx, upsertModuleInTrx } from "./module.ts";
import {
  reorderPluginsInTrx,
  upsertPluginScriptsInTrx,
  upsertPluginsInTrx,
} from "./plugin.ts";
import { ACTIVE_BOT_PRESET_SETTING_KEY } from "./preset.ts";
import { beginRevision, lockStorageRevision } from "./revision.ts";
import { deleteSettingInTrx, writeSettingInTrx } from "./setting.ts";

const validateSqlCommit = createSqlCommitValidator({
  PayloadError: PostgresPayloadError,
});

function scalarSettingValue(row: {
  text_val: string | null;
  num_val: number | null;
  bool_val: boolean | null;
}): unknown {
  if (row.bool_val !== null && row.bool_val !== undefined) return row.bool_val;
  if (row.num_val !== null && row.num_val !== undefined) return row.num_val;
  if (row.text_val === null || row.text_val === undefined) return null;
  return row.text_val;
}

/**
 * Exports a full legacy aggregate `Database` snapshot in a single transaction.
 *
 * @param db - Kysely database instance.
 * @returns Snapshot result containing revision and database object, or `null` if metadata is missing.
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
    const revision = Number(meta.revision ?? 0);
    if (!meta.initialized) {
      return { revision, database: null };
    }

    const [
      settingsRows,
      settingValueRows,
      pluginCustomStorageRows,
      botPresetRows,
      moduleRecords,
      moduleValues,
      pluginRecords,
      pluginValues,
      pluginScripts,
      characters,
      charAttributes,
      charTags,
      charGreetings,
      charBiases,
      charEmotions,
      charModules,
      charGroupMembers,
      charChatFolders,
      charScripts,
      charSdData,
      charAssets,
      charLore,
      chats,
      chatAttributes,
      chatSuggestions,
      chatModules,
      chatScriptState,
      chatBookmarks,
      chatMemory,
      chatLore,
      messages,
      msgAttributes,
      msgGeneration,
      msgPromptInfo,
      msgPromptToggles,
      msgPromptItems,
    ] = await Promise.all([
      trx.selectFrom("system.settings").selectAll().orderBy("key", "asc").execute(),
      trx
        .selectFrom("system.setting_values")
        .selectAll()
        .orderBy("setting_key", "asc")
        .orderBy("node_id", "asc")
        .execute(),
      trx
        .selectFrom("system.plugin_custom_storage")
        .selectAll()
        .orderBy("key", "asc")
        .execute(),
      trx
        .selectFrom("system.bot_presets")
        .selectAll()
        .orderBy("position", "asc")
        .execute(),
      trx
        .selectFrom("system.module_records")
        .selectAll()
        .orderBy("position", "asc")
        .execute(),
      trx
        .selectFrom("system.module_values")
        .select([
          "module_id as setting_key",
          "node_id",
          "parent_node_id",
          "member_key",
          "encoded_member_key",
          "position",
          "value_type",
          "text_value",
          "encoded_text_value",
          "number_value",
          "boolean_value",
        ])
        .orderBy("module_id", "asc")
        .orderBy("node_id", "asc")
        .execute(),
      trx
        .selectFrom("system.plugin_records")
        .selectAll()
        .orderBy("position", "asc")
        .execute(),
      trx
        .selectFrom("system.plugin_values")
        .select([
          "plugin_id as setting_key",
          "node_id",
          "parent_node_id",
          "member_key",
          "encoded_member_key",
          "position",
          "value_type",
          "text_value",
          "encoded_text_value",
          "number_value",
          "boolean_value",
        ])
        .orderBy("plugin_id", "asc")
        .orderBy("node_id", "asc")
        .execute(),
      trx.selectFrom("system.plugin_scripts").selectAll().execute(),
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

    const complexKeys = new Set(settingValueRows.map((r) => r.setting_key));
    const complexSettings = settingsRows.filter((r) => complexKeys.has(r.key));
    const database: Record<string, unknown> = rebuildSettings(
      complexSettings.map((r) => ({ key: r.key })),
      settingValueRows as unknown as Parameters<typeof rebuildSettings>[1],
    );
    for (const row of settingsRows) {
      if (!complexKeys.has(row.key)) {
        database[row.key] = scalarSettingValue(row);
      }
    }

    if (pluginCustomStorageRows.length > 0) {
      database.pluginCustomStorage = Object.fromEntries(
        pluginCustomStorageRows.map((r) => [r.key, decodeJsonValue(r.value)]),
      );
    }

    if (botPresetRows.length > 0) {
      database.botPresets = botPresetRows.map((row) => {
        const data = decodeJsonValue(row.data);
        return data && typeof data === "object" && !Array.isArray(data)
          ? { ...(data as Record<string, unknown>), id: row.preset_id }
          : { id: row.preset_id, name: row.name };
      });
    }

    if (moduleRecords.length > 0) {
      const rebuiltModules = rebuildSettings(
        moduleRecords.map((r) => ({ key: r.module_id })),
        moduleValues as unknown as Parameters<typeof rebuildSettings>[1],
      );
      database.modules = moduleRecords.map((r) => ({
        ...((rebuiltModules[r.module_id] as Record<string, unknown>) ?? {}),
        id: r.module_id,
      }));
    }

    if (pluginRecords.length > 0) {
      const scriptMap = new Map(
        pluginScripts.map((r) => [r.plugin_id, decodeScript(r.script)]),
      );
      const rebuiltPlugins = rebuildPluginRecords(
        pluginRecords as unknown as Parameters<typeof rebuildPluginRecords>[0],
        pluginValues as unknown as Parameters<typeof rebuildPluginRecords>[1],
      );
      database.plugins = rebuiltPlugins.map((p) => ({
        ...p,
        script: scriptMap.get(String(p.id)) ?? "",
      }));
    }

    const characterRelations = createCharacterRelations({
      attributes: charAttributes as unknown as Parameters<
        typeof createCharacterRelations
      >[0]["attributes"],
      tags: charTags as unknown as Parameters<
        typeof createCharacterRelations
      >[0]["tags"],
      greetings: charGreetings as unknown as Parameters<
        typeof createCharacterRelations
      >[0]["greetings"],
      biases: charBiases as unknown as Parameters<
        typeof createCharacterRelations
      >[0]["biases"],
      emotions: charEmotions as unknown as Parameters<
        typeof createCharacterRelations
      >[0]["emotions"],
      modules: charModules as unknown as Parameters<
        typeof createCharacterRelations
      >[0]["modules"],
      groupMembers: charGroupMembers as unknown as Parameters<
        typeof createCharacterRelations
      >[0]["groupMembers"],
      chatFolders: charChatFolders as unknown as Parameters<
        typeof createCharacterRelations
      >[0]["chatFolders"],
      scripts: charScripts as unknown as Parameters<
        typeof createCharacterRelations
      >[0]["scripts"],
      sdData: charSdData as unknown as Parameters<
        typeof createCharacterRelations
      >[0]["sdData"],
      assets: charAssets as unknown as Parameters<
        typeof createCharacterRelations
      >[0]["assets"],
      lore: charLore as unknown as Parameters<
        typeof createCharacterRelations
      >[0]["lore"],
    });

    const chatRelations = createChatRelations({
      attributes: chatAttributes as unknown as Parameters<
        typeof createChatRelations
      >[0]["attributes"],
      suggestions: chatSuggestions as unknown as Parameters<
        typeof createChatRelations
      >[0]["suggestions"],
      modules: chatModules as unknown as Parameters<
        typeof createChatRelations
      >[0]["modules"],
      scriptState: chatScriptState as unknown as Parameters<
        typeof createChatRelations
      >[0]["scriptState"],
      bookmarks: chatBookmarks as unknown as Parameters<
        typeof createChatRelations
      >[0]["bookmarks"],
      memory: chatMemory as unknown as Parameters<
        typeof createChatRelations
      >[0]["memory"],
      lore: chatLore as unknown as Parameters<
        typeof createChatRelations
      >[0]["lore"],
    });

    const messageRelations = createMessageRelations({
      attributes: msgAttributes as unknown as Parameters<
        typeof createMessageRelations
      >[0]["attributes"],
      generations: msgGeneration as unknown as Parameters<
        typeof createMessageRelations
      >[0]["generations"],
      promptInfos: msgPromptInfo as unknown as Parameters<
        typeof createMessageRelations
      >[0]["promptInfos"],
      promptToggles: msgPromptToggles as unknown as Parameters<
        typeof createMessageRelations
      >[0]["promptToggles"],
      promptItems: msgPromptItems as unknown as Parameters<
        typeof createMessageRelations
      >[0]["promptItems"],
    });

    rebuildDatabaseGraph({
      database,
      characters: characters as unknown as Parameters<
        typeof rebuildDatabaseGraph
      >[0]["characters"],
      chats: chats as unknown as Parameters<
        typeof rebuildDatabaseGraph
      >[0]["chats"],
      messages: messages as unknown as Parameters<
        typeof rebuildDatabaseGraph
      >[0]["messages"],
      characterRelations,
      chatRelations,
      messageRelations,
      rebuildCharacter,
      rebuildChat: rebuildChat as unknown as Parameters<
        typeof rebuildDatabaseGraph
      >[0]["rebuildChat"],
      rebuildMessage,
    });

    return { revision, database: database as unknown as Database };
  });
}

/**
 * Performs a snapshot/commit full-document character upsert within a transaction.
 *
 * @param trx - Active database transaction.
 * @param id - Character ID.
 * @param position - Character display position.
 * @param data - Full character payload.
 */
async function upsertCharacterInTrx(
  trx: Transaction<PostgresDatabase>,
  id: string,
  position: number,
  data: unknown,
): Promise<void> {
  const split = splitCharacter({ id, position, data });
  const core = split.core;

  await trx
    .insertInto("character.characters")
    .values({
      ...core,
      updated_at: sql`now()`,
    })
    .onConflict((oc) =>
      oc.column("id").doUpdateSet({
        ...core,
        updated_at: sql`now()`,
      }),
    )
    .execute();

  await Promise.all([
    trx.deleteFrom("character.attributes").where("character_id", "=", id).execute(),
    trx.deleteFrom("character.tags").where("character_id", "=", id).execute(),
    trx.deleteFrom("character.greetings").where("character_id", "=", id).execute(),
    trx.deleteFrom("character.biases").where("character_id", "=", id).execute(),
    trx.deleteFrom("character.emotions").where("character_id", "=", id).execute(),
    trx.deleteFrom("character.modules").where("character_id", "=", id).execute(),
    trx.deleteFrom("character.group_members").where("group_id", "=", id).execute(),
    trx.deleteFrom("character.chat_folders").where("character_id", "=", id).execute(),
    trx.deleteFrom("character.scripts").where("character_id", "=", id).execute(),
    trx.deleteFrom("character.sd_data").where("character_id", "=", id).execute(),
    trx.deleteFrom("character.assets").where("character_id", "=", id).execute(),
    trx.deleteFrom("character.lore_entries").where("character_id", "=", id).execute(),
  ]);

  if (split.attributes.length > 0) {
    await insertBatchedInTrx(
      trx,
      "character.attributes",
      split.attributes.map((r: { key: string; value: unknown }) => ({
        character_id: id,
        key: r.key,
        value: JSON.stringify(r.value),
      })),
    );
  }
  await insertBatchedInTrx(trx, "character.tags", split.tags);
  await insertBatchedInTrx(trx, "character.greetings", split.greetings);
  await insertBatchedInTrx(trx, "character.biases", split.biases);
  await insertBatchedInTrx(trx, "character.emotions", split.emotions);
  await insertBatchedInTrx(trx, "character.modules", split.modules);
  await insertBatchedInTrx(trx, "character.group_members", split.groupMembers);
  await insertBatchedInTrx(trx, "character.chat_folders", split.chatFolders);
  if (split.scripts.length > 0) {
    await insertBatchedInTrx(
      trx,
      "character.scripts",
      split.scripts.map((r: Record<string, unknown>) => ({
        ...r,
        trigger_payload:
          r.trigger_payload === null || r.trigger_payload === undefined
            ? null
            : JSON.stringify(r.trigger_payload),
      })) as never,
    );
  }
  await insertBatchedInTrx(trx, "character.sd_data", split.sdData);
  await insertBatchedInTrx(trx, "character.assets", split.assets);
  if (split.lore.length > 0) {
    await insertBatchedInTrx(
      trx,
      "character.lore_entries",
      split.lore.map((r: Record<string, unknown>) => ({
        ...r,
        cache_payload:
          r.cache_payload === null || r.cache_payload === undefined
            ? null
            : JSON.stringify(r.cache_payload),
      })) as never,
    );
  }
}

const MAX_PG_QUERY_PARAMS = 30000;
const BULK_INSERT_BATCH_ROWS = 500;

/**
 * Inserts rows in bounded batches so PostgreSQL never exceeds its 65,535 bind
 * parameter limit.
 * PostgreSQL의 65,535 바인드 파라미터 제한을 넘지 않도록 행을 제한된 배치로
 * 나누어 삽입합니다.
 *
 * @param trx - Active database transaction. 활성 데이터베이스 트랜잭션입니다.
 * @param table - Target table name. 대상 테이블 이름입니다.
 * @param rows - Rows to insert. 삽입할 행 목록입니다.
 */
async function insertBatchedInTrx<TB extends keyof PostgresDatabase & string>(
  trx: Transaction<PostgresDatabase>,
  table: TB,
  rows: readonly Insertable<PostgresDatabase[TB]>[],
): Promise<void> {
  if (rows.length === 0) return;
  const columns = Math.max(1, Object.keys(rows[0] ?? {}).length);
  const batchRows = Math.max(
    1,
    Math.min(
      BULK_INSERT_BATCH_ROWS,
      Math.floor(MAX_PG_QUERY_PARAMS / columns),
    ),
  );
  for (let start = 0; start < rows.length; start += batchRows) {
    await trx
      .insertInto(table)
      .values(rows.slice(start, start + batchRows))
      .execute();
  }
}

/**
 * Performs a snapshot/commit full-document chat upsert within a transaction.
 *
 * @param trx - Active database transaction.
 * @param id - Chat ID.
 * @param characterId - Owning character ID.
 * @param position - Chat position within the character.
 * @param data - Full chat payload.
 */
async function upsertChatInTrx(
  trx: Transaction<PostgresDatabase>,
  id: string,
  characterId: string,
  position: number,
  data: unknown,
): Promise<void> {
  const split = splitChat({ id, characterId, position, data });
  const core = split.core;

  await trx
    .insertInto("chat.chats")
    .values({
      ...core,
      updated_at: sql`now()`,
    })
    .onConflict((oc) =>
      oc.column("id").doUpdateSet({
        ...core,
        updated_at: sql`now()`,
      }),
    )
    .execute();

  await Promise.all([
    trx.deleteFrom("chat.attributes").where("chat_id", "=", id).execute(),
    trx.deleteFrom("chat.suggestions").where("chat_id", "=", id).execute(),
    trx.deleteFrom("chat.modules").where("chat_id", "=", id).execute(),
    trx.deleteFrom("chat.script_state").where("chat_id", "=", id).execute(),
    trx.deleteFrom("chat.bookmarks").where("chat_id", "=", id).execute(),
    trx.deleteFrom("chat.memory").where("chat_id", "=", id).execute(),
    trx.deleteFrom("chat.lore_entries").where("chat_id", "=", id).execute(),
  ]);

  if (split.attributes.length > 0) {
    await insertBatchedInTrx(
      trx,
      "chat.attributes",
      split.attributes.map((r: { key: string; value: unknown }) => ({
        chat_id: id,
        key: r.key,
        value: JSON.stringify(r.value),
      })),
    );
  }
  await insertBatchedInTrx(trx, "chat.suggestions", split.suggestions);
  await insertBatchedInTrx(trx, "chat.modules", split.modules);
  await insertBatchedInTrx(trx, "chat.script_state", split.scriptState);
  await insertBatchedInTrx(trx, "chat.bookmarks", split.bookmarks);
  if (split.memory.length > 0) {
    await insertBatchedInTrx(
      trx,
      "chat.memory",
      split.memory.map((r: Record<string, unknown>) => ({
        ...r,
        payload: JSON.stringify(r.payload),
      })) as never,
    );
  }
  if (split.lore.length > 0) {
    await insertBatchedInTrx(
      trx,
      "chat.lore_entries",
      split.lore.map((r: Record<string, unknown>) => ({
        ...r,
        cache_payload:
          r.cache_payload === null || r.cache_payload === undefined
            ? null
            : JSON.stringify(r.cache_payload),
      })) as never,
    );
  }
}

async function reorderPresetsInTrx(
  trx: Transaction<PostgresDatabase>,
  order: readonly string[],
): Promise<void> {
  const existing = await trx
    .selectFrom("system.bot_presets")
    .select(["preset_id", "position"])
    .orderBy("position", "asc")
    .execute();
  if (existing.length === 0) return;

  const existingSet = new Set(existing.map((r) => r.preset_id));
  const orderedIds: string[] = [];
  const seen = new Set<string>();
  for (const id of order) {
    if (existingSet.has(id) && !seen.has(id)) {
      orderedIds.push(id);
      seen.add(id);
    }
  }
  for (const row of existing) {
    if (!seen.has(row.preset_id)) {
      orderedIds.push(row.preset_id);
      seen.add(row.preset_id);
    }
  }

  const maxPosition = existing.reduce(
    (max, r) => Math.max(max, Number(r.position)),
    -1,
  );
  const offset = maxPosition + orderedIds.length + 1;

  await trx
    .updateTable("system.bot_presets")
    .set((eb) => ({ position: eb("position", "+", offset) }))
    .execute();

  for (let i = 0; i < orderedIds.length; i++) {
    await trx
      .updateTable("system.bot_presets")
      .set({ position: i, updated_at: sql`now()` })
      .where("preset_id", "=", orderedIds[i])
      .execute();
  }
}

/**
 * Executes a revision-guarded atomic `SqlCommit` transaction.
 *
 * @param db - Kysely database instance.
 * @param rawCommit - Commit payload describing domain mutations.
 * @param onRevision - Optional callback invoked with the newly assigned storage revision.
 * @returns Commit result containing the new revision and any author-note receipts.
 */
export async function commitChanges(
  db: Kysely<PostgresDatabase>,
  rawCommit: SqlCommit,
  onRevision?: (rev: number) => void,
): Promise<SqlCommitResult> {
  const commit = validateSqlCommit(rawCommit);

  return db.transaction().execute(async (trx) => {
    const currentRevision = await lockStorageRevision(trx);
    if (!commit.replaceAll && commit.baseRevision !== currentRevision) {
      throw new PostgresRevisionConflictError(currentRevision);
    }

    const action = commit.action || (commit.replaceAll ? "replace" : "commit");
    const nextRevision = await beginRevision(trx, action);
    onRevision?.(nextRevision);

    if (commit.replaceAll) {
      await trx.deleteFrom("chat.messages").execute();
      await trx.deleteFrom("chat.chats").execute();
      await trx.deleteFrom("character.characters").execute();
      await trx.deleteFrom("system.settings").execute();
      await trx.deleteFrom("system.bot_presets").execute();
      await trx.deleteFrom("system.module_records").execute();
      await trx.deleteFrom("system.plugin_records").execute();
      await trx.deleteFrom("system.plugin_custom_storage").execute();
    }

    for (const key of commit.rootDeletes) {
      await deleteSettingInTrx(trx, key as keyof SettingFields);
    }
    for (const item of commit.rootUpserts) {
      await writeSettingInTrx(
        trx,
        item.key as keyof SettingFields,
        item.value as SettingFields[keyof SettingFields],
      );
    }

    if (commit.pluginStorageClear) {
      await trx.deleteFrom("system.plugin_custom_storage").execute();
    }
    if (commit.pluginStorageDeletes.length > 0) {
      await trx
        .deleteFrom("system.plugin_custom_storage")
        .where("key", "in", commit.pluginStorageDeletes)
        .execute();
    }
    for (const item of commit.pluginStorageUpserts) {
      if (item.value === undefined) {
        await trx
          .deleteFrom("system.plugin_custom_storage")
          .where("key", "=", item.key)
          .execute();
      } else {
        const encoded = JSON.stringify(encodeJsonValue(item.value));
        await trx
          .insertInto("system.plugin_custom_storage")
          .values({ key: item.key, value: encoded, updated_at: sql`now()` })
          .onConflict((oc) =>
            oc
              .column("key")
              .doUpdateSet({ value: encoded, updated_at: sql`now()` }),
          )
          .execute();
      }
    }

    if (commit.presets) {
      if (commit.presets.deletes.length > 0) {
        await trx
          .deleteFrom("system.bot_presets")
          .where("preset_id", "in", commit.presets.deletes)
          .execute();
      }
      if (commit.presets.upserts.length > 0) {
        const existingPresets = await trx
          .selectFrom("system.bot_presets")
          .select(["preset_id", "position"])
          .execute();
        const existingPos = new Map(
          existingPresets.map((r) => [r.preset_id, Number(r.position)]),
        );
        const occupied = new Set(existingPresets.map((r) => Number(r.position)));
        let maxPos = existingPresets.reduce(
          (m, r) => Math.max(m, Number(r.position)),
          -1,
        );

        for (const item of commit.presets.upserts) {
          const dataObj = { ...(item.data as Record<string, unknown>) };
          delete dataObj.id;
          const serialized = JSON.stringify(encodeJsonValue(dataObj));
          const contentHash = createHash("sha256")
            .update(serialized)
            .digest("hex");

          let pos = existingPos.get(item.id);
          if (pos === undefined) {
            if (
              typeof item.position === "number" &&
              Number.isInteger(item.position) &&
              item.position >= 0 &&
              !occupied.has(item.position)
            ) {
              pos = item.position;
              maxPos = Math.max(maxPos, pos);
            } else {
              maxPos += 1;
              pos = maxPos;
            }
            occupied.add(pos);
            existingPos.set(item.id, pos);
          }

          await trx
            .insertInto("system.bot_presets")
            .values({
              preset_id: item.id,
              position: pos,
              name: typeof dataObj.name === "string" ? dataObj.name : "",
              image: typeof dataObj.image === "string" ? dataObj.image : "",
              api_type:
                typeof dataObj.apiType === "string" ? dataObj.apiType : "",
              ai_model:
                typeof dataObj.aiModel === "string" ? dataObj.aiModel : "",
              data: serialized,
              content_hash: contentHash,
              updated_at: sql`now()`,
            })
            .onConflict((oc) =>
              oc.column("preset_id").doUpdateSet({
                name: typeof dataObj.name === "string" ? dataObj.name : "",
                image: typeof dataObj.image === "string" ? dataObj.image : "",
                api_type:
                  typeof dataObj.apiType === "string" ? dataObj.apiType : "",
                ai_model:
                  typeof dataObj.aiModel === "string" ? dataObj.aiModel : "",
                data: serialized,
                content_hash: contentHash,
                updated_at: sql`now()`,
              }),
            )
            .execute();
        }
      }
      if (commit.presets.order) {
        await reorderPresetsInTrx(trx, commit.presets.order);
      } else if (commit.presets.deletes.length > 0) {
        await reorderPresetsInTrx(trx, []);
      }
      if (commit.presets.activeId !== undefined) {
        await writeSettingInTrx(
          trx,
          ACTIVE_BOT_PRESET_SETTING_KEY,
          commit.presets.activeId,
        );
      }
    }

    if (commit.modules) {
      if (commit.modules.deletes.length > 0) {
        await trx
          .deleteFrom("system.module_records")
          .where("module_id", "in", commit.modules.deletes)
          .execute();
      }
      if (commit.modules.upserts.length > 0) {
        const existingMods = await trx
          .selectFrom("system.module_records")
          .select(["module_id", "position"])
          .execute();
        const existingPos = new Map(
          existingMods.map((r) => [r.module_id, Number(r.position)]),
        );
        const occupied = new Set(existingMods.map((r) => Number(r.position)));
        let maxPos = existingMods.reduce(
          (m, r) => Math.max(m, Number(r.position)),
          -1,
        );

        for (const item of commit.modules.upserts) {
          let pos = existingPos.get(item.id);
          if (pos === undefined) {
            if (
              typeof item.position === "number" &&
              Number.isInteger(item.position) &&
              item.position >= 0 &&
              !occupied.has(item.position)
            ) {
              pos = item.position;
              maxPos = Math.max(maxPos, pos);
            } else {
              maxPos += 1;
              pos = maxPos;
            }
            occupied.add(pos);
            existingPos.set(item.id, pos);
          }
          await upsertModuleInTrx(
            trx,
            item.id,
            pos,
            item.data as Record<string, unknown>,
          );
        }
      }
      if (commit.modules.order) {
        await reorderModulesInTrx(trx, commit.modules.order);
      } else if (commit.modules.deletes.length > 0) {
        await reorderModulesInTrx(trx, []);
      }
    }

    if (commit.plugins) {
      if (commit.plugins.deletes.length > 0) {
        await trx
          .deleteFrom("system.plugin_records")
          .where("plugin_id", "in", commit.plugins.deletes)
          .execute();
      }
      if (commit.plugins.upserts.length > 0) {
        const pluginMetas = commit.plugins.upserts.map(
          (item) =>
            ({
              ...(item.data as Record<string, unknown>),
              id: item.id,
              position: item.position ?? 0,
            }) as unknown as PluginMetadata,
        );
        await upsertPluginsInTrx(trx, pluginMetas);
      }
      if (commit.plugins.scripts && commit.plugins.scripts.length > 0) {
        await upsertPluginScriptsInTrx(
          trx,
          commit.plugins.scripts.map((s) => ({
            pluginId: s.id,
            script: s.script,
          })),
        );
      }
      if (commit.plugins.enabled && commit.plugins.enabled.length > 0) {
        for (const item of commit.plugins.enabled) {
          await trx
            .updateTable("system.plugin_records")
            .set({ enabled: item.enabled, updated_at: sql`now()` })
            .where("plugin_id", "=", item.id)
            .execute();
        }
      }
      if (commit.plugins.order) {
        await reorderPluginsInTrx(trx, commit.plugins.order);
      } else if (commit.plugins.deletes.length > 0) {
        await reorderPluginsInTrx(trx, []);
      }
    }

    let authorNoteReceipts:
      | Pick<AuthorNoteRow, "id" | "contentHash" | "updatedAt">[]
      | undefined;

    if (commit.authorNotes && commit.authorNotes.length > 0) {
      authorNoteReceipts = [];
      for (const op of commit.authorNotes) {
        if (op.type === "settings") {
          await trx
            .updateTable("system.global_author_note_settings")
            .set({
              allow_script_write: op.allowScriptWrite,
              updated_at: Date.now(),
            })
            .where("singleton", "=", 1)
            .execute();
        } else if (op.type === "create") {
          if (op.id === NO_AUTHOR_NOTE) {
            throw new AuthorNoteError("protected", op.id);
          }
          const contentHash = await authorNoteUtils.computeContentHash(
            op.content,
          );
          const updatedAt = Date.now();
          await trx
            .insertInto("system.global_author_notes")
            .values({
              id: op.id,
              name: op.name,
              content: op.content,
              content_hash: contentHash,
              updated_at: updatedAt,
            })
            .execute();
          authorNoteReceipts.push({ id: op.id, contentHash, updatedAt });
        } else if (op.type === "rename") {
          if (op.id === NO_AUTHOR_NOTE) {
            throw new AuthorNoteError("protected", op.id);
          }
          const existing = await trx
            .selectFrom("system.global_author_notes")
            .select(["id", "content_hash"])
            .where("id", "=", op.id)
            .executeTakeFirst();
          if (!existing) throw new AuthorNoteError("missing", op.id);
          const updatedAt = Date.now();
          await trx
            .updateTable("system.global_author_notes")
            .set({ name: op.name, updated_at: updatedAt })
            .where("id", "=", op.id)
            .execute();
          authorNoteReceipts.push({
            id: op.id,
            contentHash: existing.content_hash,
            updatedAt,
          });
        } else if (op.type === "content") {
          if (op.id === NO_AUTHOR_NOTE) {
            throw new AuthorNoteError("protected", op.id);
          }
          if (op.script) {
            const settings = await trx
              .selectFrom("system.global_author_note_settings")
              .select("allow_script_write")
              .where("singleton", "=", 1)
              .executeTakeFirst();
            if (!settings?.allow_script_write) {
              throw new AuthorNoteError("script-blocked", op.id);
            }
          }
          const existing = await trx
            .selectFrom("system.global_author_notes")
            .select(["id", "content_hash"])
            .where("id", "=", op.id)
            .executeTakeFirst();
          if (!existing) throw new AuthorNoteError("missing", op.id);
          if (
            !op.force &&
            op.expectedHash !== null &&
            existing.content_hash !== op.expectedHash
          ) {
            throw new AuthorNoteError("conflict", op.id);
          }
          const contentHash = await authorNoteUtils.computeContentHash(
            op.content,
          );
          const updatedAt = Date.now();
          await trx
            .updateTable("system.global_author_notes")
            .set({
              content: op.content,
              content_hash: contentHash,
              updated_at: updatedAt,
            })
            .where("id", "=", op.id)
            .execute();
          authorNoteReceipts.push({ id: op.id, contentHash, updatedAt });
        } else if (op.type === "remove") {
          if (op.id === NO_AUTHOR_NOTE) {
            throw new AuthorNoteError("protected", op.id);
          }
          await trx
            .deleteFrom("system.global_author_notes")
            .where("id", "=", op.id)
            .execute();
        } else if (op.type === "restore") {
          if (op.clear) {
            await trx
              .deleteFrom("system.global_author_notes")
              .where("id", "!=", NO_AUTHOR_NOTE)
              .execute();
          }
          for (const row of op.rows) {
            if (row.id === NO_AUTHOR_NOTE) continue;
            const contentHash =
              row.contentHash ||
              (await authorNoteUtils.computeContentHash(row.content));
            const updatedAt = row.updatedAt || Date.now();
            await trx
              .insertInto("system.global_author_notes")
              .values({
                id: row.id,
                name: row.name,
                content: row.content,
                content_hash: contentHash,
                updated_at: updatedAt,
              })
              .onConflict((oc) =>
                oc.column("id").doUpdateSet({
                  name: row.name,
                  content: row.content,
                  content_hash: contentHash,
                  updated_at: updatedAt,
                }),
              )
              .execute();
            authorNoteReceipts.push({ id: row.id, contentHash, updatedAt });
          }
          await trx
            .updateTable("system.global_author_note_settings")
            .set({
              allow_script_write: op.allowScriptWrite,
              updated_at: Date.now(),
            })
            .where("singleton", "=", 1)
            .execute();
        }
      }
    }

    if (commit.characterDeletes && commit.characterDeletes.length > 0) {
      await trx
        .deleteFrom("character.characters")
        .where("id", "in", commit.characterDeletes)
        .execute();
    }
    if (commit.characterIds != null) {
      if (commit.characterIds.length === 0) {
        await trx.deleteFrom("character.characters").execute();
      } else {
        await trx
          .deleteFrom("character.characters")
          .where("id", "not in", commit.characterIds)
          .execute();
      }
    }
    for (const ch of commit.characters) {
      await upsertCharacterInTrx(trx, ch.id, ch.position, ch.data);
    }
    for (const touch of commit.characterTouches) {
      await trx
        .updateTable("character.characters")
        .set({ last_interaction_time: touch.lastInteraction, updated_at: sql`now()` })
        .where("id", "=", touch.id)
        .execute();
    }

    if (commit.chatDeletes && commit.chatDeletes.length > 0) {
      await trx
        .deleteFrom("chat.chats")
        .where("id", "in", commit.chatDeletes)
        .execute();
    }
    for (const manifest of commit.chatManifests) {
      if (manifest.ids.length === 0) {
        await trx
          .deleteFrom("chat.chats")
          .where("character_id", "=", manifest.characterId)
          .execute();
      } else {
        await trx
          .deleteFrom("chat.chats")
          .where("character_id", "=", manifest.characterId)
          .where("id", "not in", manifest.ids)
          .execute();
      }
    }
    for (const ch of commit.chats) {
      await upsertChatInTrx(trx, ch.id, ch.characterId, ch.position, ch.data);
    }

    if (commit.messageDeletes && commit.messageDeletes.length > 0) {
      await detachMessagesFromBranchGraph(trx, commit.messageDeletes);
      for (const del of commit.messageDeletes) {
        if (del.ids.length > 0) {
          await trx
            .deleteFrom("chat.messages")
            .where("chat_id", "=", del.chatId)
            .where("id", "in", del.ids)
            .execute();
        }
      }
    }
    for (const manifest of commit.messageManifests) {
      const toDelete =
        manifest.ids.length === 0
          ? await trx
              .selectFrom("chat.messages")
              .select("id")
              .where("chat_id", "=", manifest.chatId)
              .execute()
          : await trx
              .selectFrom("chat.messages")
              .select("id")
              .where("chat_id", "=", manifest.chatId)
              .where("id", "not in", manifest.ids)
              .execute();
      if (toDelete.length > 0) {
        const ids = toDelete.map((r) => r.id);
        await detachMessagesFromBranchGraph(trx, [
          { chatId: manifest.chatId, ids },
        ]);
        await trx
          .deleteFrom("chat.messages")
          .where("chat_id", "=", manifest.chatId)
          .where("id", "in", ids)
          .execute();
      }
    }

    const savedMessages: Array<{ chatId: string; id: string; position: number }> =
      [];
    for (const msg of commit.messages) {
      savedMessages.push(
        await upsertMessageInTransaction(
          trx,
          msg.chatId,
          msg.id,
          msg.position,
          msg.data,
        ),
      );
    }

    const touchedChatIds = [
      ...new Set([
        ...commit.chats.map((c) => c.id),
        ...savedMessages.map((m) => m.chatId),
      ]),
    ];
    if (touchedChatIds.length > 0) {
      await ensureChatBranchGraphs(trx, touchedChatIds);
      await linkIncomingMessagesToActiveBranches(trx, savedMessages);
    }

    await trx
      .updateTable("system.storage_meta")
      .set({ initialized: true, updated_at: sql`now()` })
      .where("singleton", "=", true)
      .execute();

    return {
      revision: nextRevision,
      ...(authorNoteReceipts ? { authorNotes: authorNoteReceipts } : {}),
    };
  });
}

/**
 * Replaces the entire database contents from a legacy `Database` snapshot.
 *
 * @param db - Kysely database instance.
 * @param database - Full legacy database snapshot to write.
 * @param onProgress - Optional progress callback receiving status text and fraction `[0, 1]`.
 * @param onRevision - Optional callback invoked with the newly assigned storage revision.
 * @returns `true` once the replacement transaction commits.
 */
export async function replaceDatabase(
  db: Kysely<PostgresDatabase>,
  database: Database,
  onProgress?: (status: string, progress?: number) => void,
  onRevision?: (rev: number) => void,
): Promise<boolean> {
  onProgress?.("Preparing PostgreSQL database replacement...", 0);

  const raw = database as unknown as Record<string, unknown>;
  const rootUpserts: SqlCommit["root"]["upserts"] = [];
  const skipRootKeys = new Set([
    "characters",
    "botPresets",
    "modules",
    "plugins",
    "pluginCustomStorage",
  ]);

  for (const [key, value] of Object.entries(raw)) {
    if (skipRootKeys.has(key) || value === undefined) continue;
    rootUpserts.push({ key, value });
  }

  const pluginCustomStorage = raw.pluginCustomStorage;
  const pluginStorageUpserts: SqlCommit["root"]["upserts"] = [];
  if (
    pluginCustomStorage &&
    typeof pluginCustomStorage === "object" &&
    !Array.isArray(pluginCustomStorage)
  ) {
    for (const [key, value] of Object.entries(
      pluginCustomStorage as Record<string, unknown>,
    )) {
      if (value !== undefined) pluginStorageUpserts.push({ key, value });
    }
  }

  const botPresets = Array.isArray(raw.botPresets) ? raw.botPresets : [];
  const presetUpserts: NonNullable<SqlCommit["presets"]>["upserts"] = [];
  for (let i = 0; i < botPresets.length; i++) {
    const preset = botPresets[i] as Record<string, unknown>;
    if (!preset || typeof preset !== "object") continue;
    const id =
      typeof preset.id === "string" && preset.id.length > 0
        ? preset.id
        : randomUUID();
    presetUpserts.push({
      id,
      position: i,
      data: preset as unknown as NonNullable<SqlCommit["presets"]>["upserts"][number]["data"],
    });
  }

  const modules = Array.isArray(raw.modules) ? raw.modules : [];
  const moduleUpserts: NonNullable<SqlCommit["modules"]>["upserts"] = [];
  for (let i = 0; i < modules.length; i++) {
    const mod = modules[i] as Record<string, unknown>;
    if (!mod || typeof mod !== "object") continue;
    const id =
      typeof mod.id === "string" && mod.id.length > 0 ? mod.id : randomUUID();
    moduleUpserts.push({ id, position: i, data: mod });
  }

  const plugins = Array.isArray(raw.plugins) ? raw.plugins : [];
  const pluginUpserts: NonNullable<SqlCommit["plugins"]>["upserts"] = [];
  const pluginScripts: NonNullable<SqlCommit["plugins"]>["scripts"] = [];
  for (let i = 0; i < plugins.length; i++) {
    const p = plugins[i] as Record<string, unknown>;
    if (!p || typeof p !== "object") continue;
    const id =
      typeof p.id === "string" && p.id.length > 0
        ? p.id
        : typeof p.name === "string" && p.name.length > 0
          ? p.name
          : randomUUID();
    const { script, ...meta } = p;
    pluginUpserts.push({ id, position: i, data: meta });
    if (typeof script === "string") {
      pluginScripts.push({ id, script });
    }
  }

  const characters = Array.isArray(raw.characters) ? raw.characters : [];
  const characterUpserts: SqlCommit["characters"] = [];
  const chatUpserts: SqlCommit["chats"] = [];
  const messageUpserts: SqlCommit["messages"] = [];

  for (let ci = 0; ci < characters.length; ci++) {
    const charObj = characters[ci] as Record<string, unknown>;
    if (!charObj || typeof charObj !== "object") continue;
    const charId =
      typeof charObj.chaId === "string" && charObj.chaId.length > 0
        ? charObj.chaId
        : randomUUID();
    const { chats, ...charRest } = charObj;
    characterUpserts.push({ id: charId, position: ci, data: charRest });

    const chatList = Array.isArray(chats) ? chats : [];
    for (let hi = 0; hi < chatList.length; hi++) {
      const chatObj = chatList[hi] as Record<string, unknown>;
      if (!chatObj || typeof chatObj !== "object") continue;
      const chatId =
        typeof chatObj.id === "string" && chatObj.id.length > 0
          ? chatObj.id
          : randomUUID();
      const { message, ...chatRest } = chatObj;
      chatUpserts.push({
        id: chatId,
        characterId: charId,
        position: hi,
        data: chatRest,
      });

      const msgList = Array.isArray(message) ? message : [];
      for (let mi = 0; mi < msgList.length; mi++) {
        const msgObj = msgList[mi] as Record<string, unknown>;
        if (!msgObj || typeof msgObj !== "object") continue;
        const msgId =
          typeof msgObj.chatId === "string" && msgObj.chatId.length > 0
            ? msgObj.chatId
            : randomUUID();
        messageUpserts.push({
          id: msgId,
          chatId,
          position: mi,
          data: msgObj,
        });
      }
    }
  }

  onProgress?.("Writing PostgreSQL replacement transaction...", 0.2);

  const commit: SqlCommit = {
    baseRevision: 0,
    replaceAll: true,
    action: "replace",
    root: { upserts: rootUpserts, deletes: [] },
    pluginStorage: { upserts: pluginStorageUpserts, deletes: [], clear: true },
    presets: { upserts: presetUpserts, deletes: [] },
    modules: { upserts: moduleUpserts, deletes: [] },
    plugins: { upserts: pluginUpserts, deletes: [], scripts: pluginScripts },
    characters: characterUpserts,
    chats: chatUpserts,
    chatManifests: [],
    messages: messageUpserts,
    messageManifests: [],
  };

  await commitChanges(db, commit, onRevision);
  onProgress?.("Database replacement complete", 1);
  return true;
}
