import { type Transaction } from "kysely";
import { sha256Hex } from "../kysely/binaryEncoding.ts";
import { chunkIds } from "../kysely/schemaMetadata.ts";
import { sqliteNow } from "../kysely/sqlHelpers.ts";
import type {
  NormalizedSqlCommit,
  SqlPresetUpsert,
} from "../../../shared/protocol/src/sqlCommit.ts";
import { pluginMetadataSchema } from "../../common/domainSchemas.ts";
import { encodeJsonValue } from "../../postgres/jsonCodec.ts";
import type { PostgresDatabase } from "../kysely/type.ts";
import {
  detachMessagesFromBranchGraph,
  ensureChatBranchGraphs,
  linkIncomingMessagesToActiveBranches,
} from "./branch.ts";
import {
  reorderPresetsInTrx,
  upsertCharacterInTrx,
  upsertChatInTrx,
} from "./commitWrites.ts";
import { reorderModulesInTrx, upsertModuleInTrx } from "./module.ts";
import {
  reorderPluginsInTrx,
  upsertPluginScriptsInTrx,
  upsertPluginsInTrx,
} from "./plugin.ts";
import { bulkUpsertMessagesInTransaction } from "./message.ts";
import { ACTIVE_BOT_PRESET_SETTING_KEY } from "./preset.ts";
import {
  deleteSettingInTrx,
  entryText,
  writeSettingInTrx,
} from "./settingCore.ts";

/** Position state of one domain upsert batch. */
type UpsertPositionState = {
  positions: Map<string, number>;
  occupied: Set<number>;
  maxPosition: number;
};

/** Resolves the record position for one upsert item. */
function resolveUpsertPosition(
  id: string,
  requested: number | undefined,
  state: UpsertPositionState,
): number {
  const existing = state.positions.get(id);
  if (existing !== undefined) return existing;

  let pos: number;
  if (
    typeof requested === "number" &&
    Number.isInteger(requested) &&
    requested >= 0 &&
    !state.occupied.has(requested)
  ) {
    pos = requested;
    state.maxPosition = Math.max(state.maxPosition, pos);
  } else {
    state.maxPosition += 1;
    pos = state.maxPosition;
  }
  state.occupied.add(pos);
  state.positions.set(id, pos);
  return pos;
}

/** Deletes every domain row for a replace-all commit. */
async function deleteAllDomainRows(
  trx: Transaction<PostgresDatabase>,
): Promise<void> {
  await trx.deleteFrom("chat.messages").execute();
  await trx.deleteFrom("chat.chats").execute();
  await trx.deleteFrom("character.characters").execute();
  await trx.deleteFrom("system.settings").execute();
  await trx.deleteFrom("system.bot_presets").execute();
  await trx.deleteFrom("system.module_records").execute();
  await trx.deleteFrom("system.plugin_records").execute();
  await trx.deleteFrom("system.plugin_custom_storage").execute();
}

/** Applies the root settings section of one commit. */
async function applyRootSettings(
  trx: Transaction<PostgresDatabase>,
  commit: NormalizedSqlCommit,
): Promise<void> {
  for (const key of commit.rootDeletes) {
    await deleteSettingInTrx(trx, key);
  }
  for (const item of commit.rootUpserts) {
    await writeSettingInTrx(trx, item.key, item.value);
  }
}

/** Applies the plugin custom storage section of one commit. */
async function applyPluginStorage(
  trx: Transaction<PostgresDatabase>,
  commit: NormalizedSqlCommit,
): Promise<void> {
  if (commit.pluginStorageClear) {
    await trx.deleteFrom("system.plugin_custom_storage").execute();
  }
  if (commit.pluginStorageDeletes.length > 0) {
    for (const chunk of chunkIds(commit.pluginStorageDeletes, "sqlite")) {
      await trx
        .deleteFrom("system.plugin_custom_storage")
        .where("key", "in", chunk)
        .execute();
    }
  }
  for (const item of commit.pluginStorageUpserts) {
    if (item.value === undefined) {
      await trx
        .deleteFrom("system.plugin_custom_storage")
        .where("key", "=", item.key)
        .execute();
      continue;
    }
    const encoded = JSON.stringify(encodeJsonValue(item.value));
    await trx
      .insertInto("system.plugin_custom_storage")
      .values({ key: item.key, value: encoded, updated_at: sqliteNow() })
      .onConflict((oc) =>
        oc
          .column("key")
          .doUpdateSet({ value: encoded, updated_at: sqliteNow() }),
      )
      .execute();
  }
}

/** Returns `value` when it is a plain non-array object, otherwise `{}`. 일반 객체이면 그대로, 아니면 `{}`를 반환한다. */
function plainObject(value: unknown): object {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  return value;
}

/** Inserts or updates one preset row. */
async function insertPresetRow(
  trx: Transaction<PostgresDatabase>,
  item: SqlPresetUpsert,
  pos: number,
): Promise<void> {
  const dataObj: object = { ...plainObject(item.data) };
  Reflect.deleteProperty(dataObj, "id");
  const serialized = JSON.stringify(encodeJsonValue(dataObj));
  const contentHash = await sha256Hex(serialized);
  const name = entryText(dataObj, "name") ?? "";
  const image = entryText(dataObj, "image") ?? "";
  const apiType = entryText(dataObj, "apiType") ?? "";
  const aiModel = entryText(dataObj, "aiModel") ?? "";

  await trx
    .insertInto("system.bot_presets")
    .values({
      preset_id: item.id,
      position: pos,
      name,
      image,
      api_type: apiType,
      ai_model: aiModel,
      data: serialized,
      content_hash: contentHash,
      updated_at: sqliteNow(),
    })
    .onConflict((oc) =>
      oc.column("preset_id").doUpdateSet({
        name,
        image,
        api_type: apiType,
        ai_model: aiModel,
        data: serialized,
        content_hash: contentHash,
        updated_at: sqliteNow(),
      }),
    )
    .execute();
}

/** Upserts the preset rows of one commit section. */
async function upsertPresetRows(
  trx: Transaction<PostgresDatabase>,
  upserts: readonly SqlPresetUpsert[],
): Promise<void> {
  const existingPresets = await trx
    .selectFrom("system.bot_presets")
    .select(["preset_id", "position"])
    .execute();
  const state: UpsertPositionState = {
    positions: new Map(
      existingPresets.map((r) => [r.preset_id, Number(r.position)]),
    ),
    occupied: new Set(existingPresets.map((r) => Number(r.position))),
    maxPosition: existingPresets.reduce(
      (m, r) => Math.max(m, Number(r.position)),
      -1,
    ),
  };

  for (const item of upserts) {
    const pos = resolveUpsertPosition(item.id, item.position, state);
    await insertPresetRow(trx, item, pos);
  }
}

/** Applies the presets section of one commit. */
async function applyPresetCommit(
  trx: Transaction<PostgresDatabase>,
  presets: NonNullable<NormalizedSqlCommit["presets"]>,
): Promise<void> {
  if (presets.deletes.length > 0) {
    for (const chunk of chunkIds(presets.deletes, "sqlite")) {
      await trx
        .deleteFrom("system.bot_presets")
        .where("preset_id", "in", chunk)
        .execute();
    }
  }
  if (presets.upserts.length > 0) {
    await upsertPresetRows(trx, presets.upserts);
  }
  if (presets.order) {
    await reorderPresetsInTrx(trx, presets.order);
  } else if (presets.deletes.length > 0) {
    await reorderPresetsInTrx(trx, []);
  }
  if (presets.activeId !== undefined) {
    await writeSettingInTrx(
      trx,
      ACTIVE_BOT_PRESET_SETTING_KEY,
      presets.activeId,
    );
  }
}

/** Applies the modules section of one commit. */
async function applyModuleCommit(
  trx: Transaction<PostgresDatabase>,
  modules: NonNullable<NormalizedSqlCommit["modules"]>,
): Promise<void> {
  if (modules.deletes.length > 0) {
    for (const chunk of chunkIds(modules.deletes, "sqlite")) {
      await trx
        .deleteFrom("system.module_records")
        .where("module_id", "in", chunk)
        .execute();
    }
  }
  if (modules.upserts.length > 0) {
    const existingMods = await trx
      .selectFrom("system.module_records")
      .select(["module_id", "position"])
      .execute();
    const state: UpsertPositionState = {
      positions: new Map(
        existingMods.map((r) => [r.module_id, Number(r.position)]),
      ),
      occupied: new Set(existingMods.map((r) => Number(r.position))),
      maxPosition: existingMods.reduce(
        (m, r) => Math.max(m, Number(r.position)),
        -1,
      ),
    };

    for (const item of modules.upserts) {
      const pos = resolveUpsertPosition(item.id, item.position, state);
      await upsertModuleInTrx(
        trx,
        item.id,
        pos,
        plainObject(item.data),
      );
    }
  }
  if (modules.order) {
    await reorderModulesInTrx(trx, modules.order);
  } else if (modules.deletes.length > 0) {
    await reorderModulesInTrx(trx, []);
  }
}

/**
 * Updates plugin scripts, enabled flags, and ordering for one commit.
 * 단일 커밋의 플러그인 스크립트·활성화 플래그·정렬 순서를 갱신한다.
 *
 * @param trx - Active SQLite transaction. 활성 SQLite 트랜잭션.
 * @param plugins - Normalized plugins commit section. 정규화된 플러그인 커밋 섹션.
 */
async function applyPluginDetails(
  trx: Transaction<PostgresDatabase>,
  plugins: NonNullable<NormalizedSqlCommit["plugins"]>,
): Promise<void> {
  if (plugins.scripts && plugins.scripts.length > 0) {
    await upsertPluginScriptsInTrx(
      trx,
      plugins.scripts.map((s) => ({
        pluginId: s.id,
        script: s.script,
      })),
    );
  }
  if (plugins.enabled && plugins.enabled.length > 0) {
    for (const item of plugins.enabled) {
      await trx
        .updateTable("system.plugin_records")
        .set({ enabled: item.enabled, updated_at: sqliteNow() })
        .where("plugin_id", "=", item.id)
        .execute();
    }
  }
  if (plugins.order) {
    await reorderPluginsInTrx(trx, plugins.order);
  } else if (plugins.deletes.length > 0) {
    await reorderPluginsInTrx(trx, []);
  }
}

/** Applies the plugins section of one commit. */
async function applyPluginCommit(
  trx: Transaction<PostgresDatabase>,
  plugins: NonNullable<NormalizedSqlCommit["plugins"]>,
): Promise<void> {
  for (const chunk of chunkIds(plugins.deletes, "sqlite")) {
    await trx
      .deleteFrom("system.plugin_records")
      .where("plugin_id", "in", chunk)
      .execute();
  }
  if (plugins.upserts.length > 0) {
    const pluginMetas = plugins.upserts.map((item) =>
      pluginMetadataSchema.parse({
        ...plainObject(item.data),
        id: item.id,
        position: item.position ?? 0,
      }),
    );
    await upsertPluginsInTrx(trx, pluginMetas);
  }
  await applyPluginDetails(trx, plugins);
}

/**
 * Removes characters not present in the authoritative manifest ID list.
 * 기준 매니페스트 ID 목록에 없는 캐릭터를 제거한다.
 *
 * @param trx - Active SQLite transaction. 활성 SQLite 트랜잭션.
 * @param retainedIds - Character IDs to keep. 유지할 캐릭터 ID 목록.
 */
async function pruneCharactersOutsideManifest(
  trx: Transaction<PostgresDatabase>,
  retainedIds: readonly string[],
): Promise<void> {
  if (retainedIds.length === 0) {
    await trx.deleteFrom("character.characters").execute();
    return;
  }
  const retained = new Set(retainedIds);
  const existing = await trx
    .selectFrom("character.characters")
    .select("id")
    .execute();
  const stale = existing.map((row) => row.id).filter((id) => !retained.has(id));
  for (const chunk of chunkIds(stale, "sqlite")) {
    await trx
      .deleteFrom("character.characters")
      .where("id", "in", chunk)
      .execute();
  }
}

/** Applies the characters section of one commit. */
async function applyCharacterCommit(
  trx: Transaction<PostgresDatabase>,
  commit: NormalizedSqlCommit,
): Promise<void> {
  if (commit.characterDeletes && commit.characterDeletes.length > 0) {
    for (const chunk of chunkIds(commit.characterDeletes, "sqlite")) {
      await trx
        .deleteFrom("character.characters")
        .where("id", "in", chunk)
        .execute();
    }
  }
  if (commit.characterIds != null) {
    await pruneCharactersOutsideManifest(trx, commit.characterIds);
  }
  for (const ch of commit.characters) {
    await upsertCharacterInTrx(trx, {
      id: ch.id,
      position: ch.position,
      data: ch.data,
    });
  }
  for (const touch of commit.characterTouches) {
    await trx
      .updateTable("character.characters")
      .set({
        last_interaction_time: touch.lastInteraction,
        updated_at: sqliteNow(),
      })
      .where("id", "=", touch.id)
      .execute();
  }
}

/** Applies the chats section of one commit. */
async function applyChatCommit(
  trx: Transaction<PostgresDatabase>,
  commit: NormalizedSqlCommit,
): Promise<void> {
  if (commit.chatDeletes && commit.chatDeletes.length > 0) {
    for (const chunk of chunkIds(commit.chatDeletes, "sqlite")) {
      await trx
        .deleteFrom("chat.chats")
        .where("id", "in", chunk)
        .execute();
    }
  }
  for (const manifest of commit.chatManifests) {
    if (manifest.ids.length === 0) {
      await trx
        .deleteFrom("chat.chats")
        .where("character_id", "=", manifest.characterId)
        .execute();
    } else {
      const retained = new Set(manifest.ids);
      const existing = await trx
        .selectFrom("chat.chats")
        .select("id")
        .where("character_id", "=", manifest.characterId)
        .execute();
      const stale = existing
        .map((row) => row.id)
        .filter((id) => !retained.has(id));
      for (const chunk of chunkIds(stale, "sqlite")) {
        await trx
          .deleteFrom("chat.chats")
          .where("character_id", "=", manifest.characterId)
          .where("id", "in", chunk)
          .execute();
      }
    }
  }
  for (const ch of commit.chats) {
    await upsertChatInTrx(trx, {
      id: ch.id,
      characterId: ch.characterId,
      position: ch.position,
      data: ch.data,
    });
  }
}

/** Deletes the messages one manifest does not retain. */
async function applyMessageManifest(
  trx: Transaction<PostgresDatabase>,
  manifest: { chatId: string; ids: string[] },
): Promise<void> {
  const existing = await trx
    .selectFrom("chat.messages")
    .select("id")
    .where("chat_id", "=", manifest.chatId)
    .execute();
  const retained = new Set(manifest.ids);
  const ids =
    manifest.ids.length === 0
      ? existing.map((r) => r.id)
      : existing.map((r) => r.id).filter((id) => !retained.has(id));
  if (ids.length === 0) return;

  await detachMessagesFromBranchGraph(trx, [
    { chatId: manifest.chatId, ids },
  ]);
  for (const chunk of chunkIds(ids, "sqlite")) {
    await trx
      .deleteFrom("chat.messages")
      .where("chat_id", "=", manifest.chatId)
      .where("id", "in", chunk)
      .execute();
  }
}

/** Applies the messages section of one commit. */
async function applyMessageCommit(
  trx: Transaction<PostgresDatabase>,
  commit: NormalizedSqlCommit,
): Promise<void> {
  if (commit.messageDeletes && commit.messageDeletes.length > 0) {
    await detachMessagesFromBranchGraph(trx, commit.messageDeletes);
    for (const del of commit.messageDeletes) {
      for (const chunk of chunkIds(del.ids, "sqlite")) {
        await trx
          .deleteFrom("chat.messages")
          .where("chat_id", "=", del.chatId)
          .where("id", "in", chunk)
          .execute();
      }
    }
  }
  for (const manifest of commit.messageManifests) {
    await applyMessageManifest(trx, manifest);
  }
}

/** Saves the message upserts of one commit. */
async function saveCommitMessages(
  trx: Transaction<PostgresDatabase>,
  commit: NormalizedSqlCommit,
): Promise<Array<{ chatId: string; id: string; position: number }>> {
  return bulkUpsertMessagesInTransaction(
    trx,
    commit.messages.map((msg) => ({
      chatId: msg.chatId,
      messageId: msg.id,
      position: msg.position,
      data: msg.data,
    })),
  );
}

/** Links saved messages to the active branches of touched chats. */
export async function linkCommitMessages(
  trx: Transaction<PostgresDatabase>,
  commit: NormalizedSqlCommit,
  savedMessages: Array<{ chatId: string; id: string; position: number }>,
): Promise<void> {
  const touchedChatIds = [
    ...new Set([
      ...commit.chats.map((c) => c.id),
      ...savedMessages.map((m) => m.chatId),
    ]),
  ];
  if (touchedChatIds.length === 0) return;
  await ensureChatBranchGraphs(trx, touchedChatIds);
  await linkIncomingMessagesToActiveBranches(trx, savedMessages);
}

export {
  applyCharacterCommit,
  applyChatCommit,
  applyMessageCommit,
  applyModuleCommit,
  applyPluginCommit,
  applyPluginStorage,
  applyPresetCommit,
  applyRootSettings,
  deleteAllDomainRows,
  saveCommitMessages,
};