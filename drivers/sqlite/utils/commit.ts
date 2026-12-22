import type { Database } from "../../../shared/protocol/domain/legacy/database.ts";
import type {
  JsonObject,
  JsonValue,
} from "../../../shared/protocol/json.ts";
import {
  AuthorNoteError,
  hashAuthorNote,
  NO_AUTHOR_NOTE,
  type AuthorNoteOperation,
  type AuthorNoteRow,
} from "../../../shared/protocol/src/authorNotes.ts";
import {
  createSqlCommitValidator,
  type NormalizedSqlCommit,
  type SqlCommit,
  type SqlCommitResult,
} from "../../../shared/protocol/src/sqlCommit.ts";
import type { SqlDatabaseSnapshotResult } from "../../../shared/storage/src/sqlStorage.ts";
import { parseJsonObject, parseJsonValue } from "../../../shared/protocol/jsonValue.ts";
import {
  StoragePayloadError,
  StorageRevisionConflictError,
} from "../../common/storageErrors.ts";
import { decodeDatabaseSnapshot } from "../../common/legacyDatabaseSnapshot.ts";
import { z } from "zod";
import { queryRows, type ISqliteExecutor } from "../adapters/executor.ts";
import {
  idDataJsonRowSchema,
  keyValueJsonRowSchema,
  pluginScriptRowSchema,
  revisionMetaRowSchema,
  revisionOnlyRowSchema,
} from "./rowSchemas.ts";

const presetSnapshotRowSchema = z.object({
  preset_id: z.string(),
  data_json: z.string(),
});
const moduleSnapshotRowSchema = z.object({
  module_id: z.string(),
  data_json: z.string(),
});
const pluginSnapshotRowSchema = z.object({
  plugin_id: z.string(),
  name: z.string(),
  display_name: z.string().nullable(),
  api_version: z.string().nullable(),
  plugin_version: z.string().nullable(),
  update_url: z.string().nullable(),
  enabled: z.number(),
  data_json: z.string(),
});
const chatSnapshotRowSchema = z.object({
  id: z.string(),
  character_id: z.string(),
  data_json: z.string(),
});
const messageSnapshotRowSchema = z.object({
  chat_id: z.string(),
  id: z.string(),
  data_json: z.string(),
});
const contentHashRowSchema = z.object({ content_hash: z.string() });
import {
  detachMessageFromBranch,
  ensureChatBranchGraph,
} from "./conversation.ts";
import { upsertMessagesBatchInTrx } from "./messageBatch.ts";
import { beginSqliteRevision } from "./revision.ts";
import { deleteSettingInTrx, writeSettingInTrx } from "./setting.ts";
import { buildReplacementCommit } from "./commitReplacement.ts";

const validateSqlCommit = createSqlCommitValidator({
  PayloadError: StoragePayloadError,
});

type AuthorNoteReceipt = Pick<
  AuthorNoteRow,
  "id" | "contentHash" | "updatedAt"
>;

function parseJsonRecord(value: string): JsonObject {
  return parseJsonObject(JSON.parse(value)) ?? {};
}

function requireJsonObject(value: unknown, label: string): JsonObject {
  const parsed = parseJsonObject(value);
  if (!parsed) {
    throw new StoragePayloadError(`${label} must be a JSON object`);
  }
  return parsed;
}

function jsonArray(value: JsonValue | undefined): JsonValue[] {
  return Array.isArray(value) ? value : [];
}

async function readSnapshotCollections(
  db: ISqliteExecutor,
): Promise<JsonObject> {
  const result: JsonObject = {};
  const presets = await queryRows(
    db,
    presetSnapshotRowSchema,
    "SELECT preset_id, data_json FROM bot_presets ORDER BY position ASC, preset_id ASC",
  );
  if (presets.length > 0) {
    result.botPresets = presets.map((row) => ({
      ...parseJsonRecord(row.data_json),
      id: row.preset_id,
    }));
  }

  const modules = await queryRows(
    db,
    moduleSnapshotRowSchema,
    "SELECT module_id, data_json FROM modules ORDER BY position ASC, module_id ASC",
  );
  if (modules.length > 0) {
    result.modules = modules.map((row) => ({
      ...parseJsonRecord(row.data_json),
      id: row.module_id,
    }));
  }
  return result;
}

async function readSnapshotPlugins(
  db: ISqliteExecutor,
): Promise<JsonValue[]> {
  const plugins = await queryRows(
    db,
    pluginSnapshotRowSchema,
    "SELECT * FROM plugins ORDER BY position ASC, plugin_id ASC",
  );
  if (plugins.length === 0) return [];
  const scripts = await queryRows(
    db,
    pluginScriptRowSchema,
    "SELECT plugin_id, script FROM plugin_scripts",
  );
  const scriptMap = new Map(scripts.map((row) => [row.plugin_id, row.script]));
  return plugins.map((row) => ({
    ...parseJsonRecord(row.data_json),
    id: row.plugin_id,
    name: row.name,
    ...(row.display_name !== null ? { displayName: row.display_name } : {}),
    ...(row.api_version !== null ? { version: row.api_version } : {}),
    ...(row.plugin_version !== null
      ? { versionOfPlugin: row.plugin_version }
      : {}),
    ...(row.update_url !== null ? { updateURL: row.update_url } : {}),
    enabled: Boolean(row.enabled),
    script: scriptMap.get(row.plugin_id) ?? "",
  }));
}

async function readSnapshotEntities(
  db: ISqliteExecutor,
): Promise<JsonObject> {
  const charRows = await queryRows(
    db,
    idDataJsonRowSchema,
    "SELECT id, data_json FROM characters ORDER BY position ASC, id ASC",
  );
  const chatRows = await queryRows(
    db,
    chatSnapshotRowSchema,
    "SELECT id, character_id, data_json FROM chats ORDER BY character_id ASC, position ASC, id ASC",
  );
  const msgRows = await queryRows(
    db,
    messageSnapshotRowSchema,
    "SELECT chat_id, id, data_json FROM messages ORDER BY chat_id ASC, position ASC, id ASC",
  );

  const msgsByChat = new Map<string, JsonValue[]>();
  for (const row of msgRows) {
    const items = msgsByChat.get(row.chat_id) ?? [];
    items.push({
      ...parseJsonRecord(row.data_json),
      chatId: row.id,
    });
    msgsByChat.set(row.chat_id, items);
  }

  const chatsByChar = new Map<string, JsonValue[]>();
  for (const row of chatRows) {
    const items = chatsByChar.get(row.character_id) ?? [];
    items.push({
      ...parseJsonRecord(row.data_json),
      id: row.id,
      message: msgsByChat.get(row.id) ?? [],
    });
    chatsByChar.set(row.character_id, items);
  }

  return {
    characters: charRows.map((row) => ({
      ...parseJsonRecord(row.data_json),
      chaId: row.id,
      chats: chatsByChar.get(row.id) ?? [],
    })),
  };
}

/** Exports a full legacy aggregate `Database` snapshot from SQLite. */
export async function exportDatabaseSnapshot(
  db: ISqliteExecutor,
): Promise<SqlDatabaseSnapshotResult | null> {
  const metaRows = await queryRows(
    db,
    revisionMetaRowSchema,
    "SELECT revision, initialized FROM storage_meta WHERE singleton = 1",
  );
  if (metaRows.length === 0) return null;
  const revision = Number(metaRows[0].revision);
  if (!metaRows[0].initialized) {
    return { revision, database: null };
  }

  const database: JsonObject = {};
  const settings = await queryRows(
    db,
    keyValueJsonRowSchema,
    "SELECT key, value_json FROM settings ORDER BY key ASC",
  );
  for (const row of settings) {
    database[row.key] = parseJsonValue(JSON.parse(row.value_json));
  }

  const storage = await queryRows(
    db,
    keyValueJsonRowSchema,
    "SELECT key, value_json FROM plugin_custom_storage ORDER BY key ASC",
  );
  if (storage.length > 0) {
    database.pluginCustomStorage = Object.fromEntries(
      storage.map((row) => [
        row.key,
        parseJsonValue(JSON.parse(row.value_json)),
      ]),
    );
  }

  const snapshotCollections = await readSnapshotCollections(db);
  for (const [key, value] of Object.entries(snapshotCollections)) {
    database[key] = value;
  }
  const plugins = await readSnapshotPlugins(db);
  if (plugins.length > 0) database.plugins = plugins;
  const snapshotEntities = await readSnapshotEntities(db);
  for (const [key, value] of Object.entries(snapshotEntities)) {
    database[key] = value;
  }
  return { revision, database: decodeDatabaseSnapshot(database) };
}

async function writeRootAndPluginStorage(
  tx: ISqliteExecutor,
  commit: NormalizedSqlCommit,
  revisionId: number,
  now: number,
): Promise<void> {
  if (commit.replaceAll) {
    await tx.execute("DELETE FROM messages");
    await tx.execute("DELETE FROM chats");
    await tx.execute("DELETE FROM characters");
    await tx.execute("DELETE FROM settings");
    await tx.execute("DELETE FROM bot_presets");
    await tx.execute("DELETE FROM modules");
    await tx.execute("DELETE FROM plugins");
    await tx.execute("DELETE FROM plugin_custom_storage");
  }

  for (const key of commit.rootDeletes) {
    await deleteSettingInTrx(tx, revisionId, key);
  }
  for (const item of commit.rootUpserts) {
    await writeSettingInTrx(tx, revisionId, item.key, item.value);
  }

  if (commit.pluginStorageClear) {
    await tx.execute("DELETE FROM plugin_custom_storage");
  }
  if (commit.pluginStorageDeletes.length > 0) {
    const placeholders = commit.pluginStorageDeletes.map(() => "?").join(", ");
    await tx.execute(
      `DELETE FROM plugin_custom_storage WHERE key IN (${placeholders})`,
      commit.pluginStorageDeletes,
    );
  }
  for (const item of commit.pluginStorageUpserts) {
    if (item.value === undefined) {
      await tx.execute(
        "DELETE FROM plugin_custom_storage WHERE key = ?",
        [item.key],
      );
    } else {
      await tx.execute(
        `INSERT INTO plugin_custom_storage (key, value_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
        [item.key, JSON.stringify(item.value), now],
      );
    }
  }
}

async function writePreset(
  tx: ISqliteExecutor,
  item: NonNullable<NormalizedSqlCommit["presets"]>["upserts"][number],
  now: number,
): Promise<void> {
  const data = { ...requireJsonObject(item.data, "preset data") };
  delete data.id;
  const serialized = JSON.stringify(data);
  const hash = await hashAuthorNote(serialized);
  await tx.execute(
    `INSERT INTO bot_presets (preset_id, position, name, image, api_type, ai_model, data_json, content_hash, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(preset_id) DO UPDATE SET
       position = excluded.position,
       name = excluded.name,
       image = excluded.image,
       api_type = excluded.api_type,
       ai_model = excluded.ai_model,
       data_json = excluded.data_json,
       content_hash = excluded.content_hash,
       updated_at = excluded.updated_at`,
    [
      item.id,
      item.position ?? 0,
      typeof data.name === "string" ? data.name : "",
      typeof data.image === "string" ? data.image : "",
      typeof data.apiType === "string" ? data.apiType : "",
      typeof data.aiModel === "string" ? data.aiModel : "",
      serialized,
      hash,
      now,
    ],
  );
}

async function writePresets(
  tx: ISqliteExecutor,
  commit: NormalizedSqlCommit,
  revisionId: number,
  now: number,
): Promise<void> {
  const presets = commit.presets;
  if (!presets) return;
  if (presets.deletes.length > 0) {
    const placeholders = presets.deletes.map(() => "?").join(", ");
    await tx.execute(
      `DELETE FROM bot_presets WHERE preset_id IN (${placeholders})`,
      presets.deletes,
    );
  }
  for (const item of presets.upserts) await writePreset(tx, item, now);
  if (presets.activeId !== undefined) {
    await writeSettingInTrx(
      tx,
      revisionId,
      "activeBotPresetId",
      presets.activeId,
    );
  }
}

async function writeModules(
  tx: ISqliteExecutor,
  commit: NormalizedSqlCommit,
  now: number,
): Promise<void> {
  const modules = commit.modules;
  if (!modules) return;
  if (modules.deletes.length > 0) {
    const placeholders = modules.deletes.map(() => "?").join(", ");
    await tx.execute(
      `DELETE FROM modules WHERE module_id IN (${placeholders})`,
      modules.deletes,
    );
  }
  for (const item of modules.upserts) {
    const data: JsonObject = {
      ...requireJsonObject(item.data, "module data"),
      id: item.id,
    };
    await tx.execute(
      `INSERT INTO modules (module_id, position, name, data_json, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(module_id) DO UPDATE SET
         position = excluded.position,
         name = excluded.name,
         data_json = excluded.data_json,
         updated_at = excluded.updated_at`,
      [
        item.id,
        item.position ?? 0,
        typeof data.name === "string" ? data.name : "",
        JSON.stringify(data),
        now,
      ],
    );
  }
}

async function writePlugin(
  tx: ISqliteExecutor,
  item: NonNullable<NormalizedSqlCommit["plugins"]>["upserts"][number],
  now: number,
): Promise<void> {
  const data = requireJsonObject(item.data, "plugin data");
  await tx.execute(
    `INSERT INTO plugins (plugin_id, position, name, display_name, api_version, plugin_version, update_url, enabled, data_json, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(plugin_id) DO UPDATE SET
       position = excluded.position,
       name = excluded.name,
       display_name = excluded.display_name,
       api_version = excluded.api_version,
       plugin_version = excluded.plugin_version,
       update_url = excluded.update_url,
       enabled = excluded.enabled,
       data_json = excluded.data_json,
       updated_at = excluded.updated_at`,
    [
      item.id,
      item.position ?? 0,
      typeof data.name === "string" ? data.name : item.id,
      typeof data.displayName === "string" ? data.displayName : null,
      Object.hasOwn(data, "version") ? String(data.version) : null,
      typeof data.versionOfPlugin === "string" ? data.versionOfPlugin : null,
      typeof data.updateURL === "string" ? data.updateURL : null,
      data.enabled === false ? 0 : 1,
      JSON.stringify(data),
      now,
    ],
  );
}

async function writePlugins(
  tx: ISqliteExecutor,
  commit: NormalizedSqlCommit,
  now: number,
): Promise<void> {
  const plugins = commit.plugins;
  if (!plugins) return;
  if (plugins.deletes.length > 0) {
    const placeholders = plugins.deletes.map(() => "?").join(", ");
    await tx.execute(
      `DELETE FROM plugins WHERE plugin_id IN (${placeholders})`,
      plugins.deletes,
    );
  }
  for (const item of plugins.upserts) await writePlugin(tx, item, now);
  for (const script of plugins.scripts ?? []) {
    await tx.execute(
      `INSERT INTO plugin_scripts (plugin_id, script, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(plugin_id) DO UPDATE SET script = excluded.script, updated_at = excluded.updated_at`,
      [script.id, script.script, now],
    );
  }
  for (const enabled of plugins.enabled ?? []) {
    await tx.execute(
      "UPDATE plugins SET enabled = ?, updated_at = ? WHERE plugin_id = ?",
      [enabled.enabled ? 1 : 0, now, enabled.id],
    );
  }
}

function protectedAuthorNote(id: string): void {
  if (id === NO_AUTHOR_NOTE) throw new AuthorNoteError("protected", id);
}

async function existingAuthorNoteHash(
  tx: ISqliteExecutor,
  id: string,
): Promise<string> {
  const rows = await queryRows(
    tx,
    contentHashRowSchema,
    "SELECT content_hash FROM global_author_notes WHERE id = ?",
    [id],
  );
  if (rows.length === 0) throw new AuthorNoteError("missing", id);
  return rows[0].content_hash;
}

async function applyAuthorNoteCreate(
  tx: ISqliteExecutor,
  operation: Extract<AuthorNoteOperation, { type: "create" }>,
  now: number,
): Promise<AuthorNoteReceipt> {
  protectedAuthorNote(operation.id);
  const contentHash = await hashAuthorNote(operation.content);
  await tx.execute(
    "INSERT INTO global_author_notes (id, name, content, content_hash, updated_at) VALUES (?, ?, ?, ?, ?)",
    [operation.id, operation.name, operation.content, contentHash, now],
  );
  return { id: operation.id, contentHash, updatedAt: now };
}

async function applyAuthorNoteRename(
  tx: ISqliteExecutor,
  operation: Extract<AuthorNoteOperation, { type: "rename" }>,
  now: number,
): Promise<AuthorNoteReceipt> {
  protectedAuthorNote(operation.id);
  const contentHash = await existingAuthorNoteHash(tx, operation.id);
  await tx.execute(
    "UPDATE global_author_notes SET name = ?, updated_at = ? WHERE id = ?",
    [operation.name, now, operation.id],
  );
  return { id: operation.id, contentHash, updatedAt: now };
}

async function applyAuthorNoteContent(
  tx: ISqliteExecutor,
  operation: Extract<AuthorNoteOperation, { type: "content" }>,
  now: number,
): Promise<AuthorNoteReceipt> {
  protectedAuthorNote(operation.id);
  const existingHash = await existingAuthorNoteHash(tx, operation.id);
  if (
    !operation.force &&
    operation.expectedHash !== null &&
    existingHash !== operation.expectedHash
  ) {
    throw new AuthorNoteError("conflict", operation.id);
  }
  const contentHash = await hashAuthorNote(operation.content);
  await tx.execute(
    "UPDATE global_author_notes SET content = ?, content_hash = ?, updated_at = ? WHERE id = ?",
    [operation.content, contentHash, now, operation.id],
  );
  return { id: operation.id, contentHash, updatedAt: now };
}

async function applyAuthorNoteRestore(
  tx: ISqliteExecutor,
  operation: Extract<AuthorNoteOperation, { type: "restore" }>,
  now: number,
): Promise<AuthorNoteReceipt[]> {
  if (operation.clear) {
    await tx.execute(
      "DELETE FROM global_author_notes WHERE id != ?",
      [NO_AUTHOR_NOTE],
    );
  }
  const receipts: AuthorNoteReceipt[] = [];
  for (const row of operation.rows) {
    if (row.id === NO_AUTHOR_NOTE) continue;
    const contentHash = row.contentHash || (await hashAuthorNote(row.content));
    const updatedAt = row.updatedAt || now;
    await tx.execute(
      `INSERT INTO global_author_notes (id, name, content, content_hash, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         content = excluded.content,
         content_hash = excluded.content_hash,
         updated_at = excluded.updated_at`,
      [row.id, row.name, row.content, contentHash, updatedAt],
    );
    receipts.push({ id: row.id, contentHash, updatedAt });
  }
  await tx.execute(
    "UPDATE global_author_note_settings SET allow_script_write = ?, updated_at = ? WHERE singleton = 1",
    [operation.allowScriptWrite ? 1 : 0, now],
  );
  return receipts;
}

async function applyAuthorNoteOperation(
  tx: ISqliteExecutor,
  operation: AuthorNoteOperation,
  now: number,
): Promise<AuthorNoteReceipt[]> {
  switch (operation.type) {
    case "settings":
      await tx.execute(
        "UPDATE global_author_note_settings SET allow_script_write = ?, updated_at = ? WHERE singleton = 1",
        [operation.allowScriptWrite ? 1 : 0, now],
      );
      return [];
    case "create":
      return [await applyAuthorNoteCreate(tx, operation, now)];
    case "rename":
      return [await applyAuthorNoteRename(tx, operation, now)];
    case "content":
      return [await applyAuthorNoteContent(tx, operation, now)];
    case "remove":
      protectedAuthorNote(operation.id);
      await tx.execute("DELETE FROM global_author_notes WHERE id = ?", [
        operation.id,
      ]);
      return [];
    case "restore":
      return applyAuthorNoteRestore(tx, operation, now);
  }
}

async function writeAuthorNotes(
  tx: ISqliteExecutor,
  commit: NormalizedSqlCommit,
  now: number,
): Promise<AuthorNoteReceipt[] | undefined> {
  if (!commit.authorNotes?.length) return undefined;
  const receipts: AuthorNoteReceipt[] = [];
  for (const operation of commit.authorNotes) {
    receipts.push(...(await applyAuthorNoteOperation(tx, operation, now)));
  }
  return receipts;
}

async function writeCharacterTags(
  tx: ISqliteExecutor,
  characterId: string,
  data: JsonObject,
): Promise<void> {
  await tx.execute("DELETE FROM character_tags WHERE character_id = ?", [
    characterId,
  ]);
  const tags = jsonArray(data.tags);
  for (let index = 0; index < tags.length; index++) {
    const tag = tags[index];
    if (typeof tag === "string") {
      await tx.execute(
        "INSERT INTO character_tags (character_id, position, tag) VALUES (?, ?, ?)",
        [characterId, index, tag],
      );
    }
  }
}

async function writeCharacter(
  tx: ISqliteExecutor,
  item: NormalizedSqlCommit["characters"][number],
  now: number,
): Promise<void> {
  const data = requireJsonObject(item.data, "character data");
  const kind = data.type === "group" ? "group" : "character";
  await tx.execute(
    `INSERT INTO characters (id, position, kind, name, image, last_interaction_time, trash_time, data_json, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       position = excluded.position,
       kind = excluded.kind,
       name = excluded.name,
       image = excluded.image,
       last_interaction_time = excluded.last_interaction_time,
       trash_time = excluded.trash_time,
       data_json = excluded.data_json,
       updated_at = excluded.updated_at`,
    [
      item.id,
      item.position,
      kind,
      typeof data.name === "string" ? data.name : "",
      typeof data.image === "string" ? data.image : null,
      typeof data.lastInteraction === "number" ? data.lastInteraction : null,
      typeof data.trashTime === "number" ? data.trashTime : null,
      JSON.stringify(data),
      now,
    ],
  );
  await writeCharacterTags(tx, item.id, data);
}

async function writeCharacters(
  tx: ISqliteExecutor,
  commit: NormalizedSqlCommit,
  now: number,
): Promise<void> {
  if (commit.characterDeletes?.length) {
    const placeholders = commit.characterDeletes.map(() => "?").join(", ");
    await tx.execute(
      `DELETE FROM characters WHERE id IN (${placeholders})`,
      commit.characterDeletes,
    );
  }
  if (commit.characterIds !== undefined) {
    if (commit.characterIds.length === 0) {
      await tx.execute("DELETE FROM characters");
    } else {
      const placeholders = commit.characterIds.map(() => "?").join(", ");
      await tx.execute(
        `DELETE FROM characters WHERE id NOT IN (${placeholders})`,
        commit.characterIds,
      );
    }
  }
  for (const item of commit.characters) await writeCharacter(tx, item, now);
  for (const touch of commit.characterTouches) {
    await tx.execute(
      "UPDATE characters SET last_interaction_time = ?, updated_at = ? WHERE id = ?",
      [touch.lastInteraction, now, touch.id],
    );
  }
}

async function writeChat(
  tx: ISqliteExecutor,
  item: NormalizedSqlCommit["chats"][number],
  now: number,
): Promise<void> {
  const data = requireJsonObject(item.data, "chat data");
  await tx.execute(
    `INSERT INTO chats (id, character_id, position, name, folder_id, last_message_time, data_json, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       character_id = excluded.character_id,
       position = excluded.position,
       name = excluded.name,
       folder_id = excluded.folder_id,
       last_message_time = excluded.last_message_time,
       data_json = excluded.data_json,
       updated_at = excluded.updated_at`,
    [
      item.id,
      item.characterId,
      item.position,
      typeof data.name === "string" ? data.name : "",
      typeof data.folderId === "string" ? data.folderId : null,
      typeof data.lastDate === "number" ? data.lastDate : null,
      JSON.stringify(data),
      now,
    ],
  );
  await ensureChatBranchGraph(tx, item.id);
}

async function writeChats(
  tx: ISqliteExecutor,
  commit: NormalizedSqlCommit,
  now: number,
): Promise<void> {
  if (commit.chatDeletes?.length) {
    const placeholders = commit.chatDeletes.map(() => "?").join(", ");
    await tx.execute(
      `DELETE FROM chats WHERE id IN (${placeholders})`,
      commit.chatDeletes,
    );
  }
  for (const manifest of commit.chatManifests) {
    if (manifest.ids.length === 0) {
      await tx.execute("DELETE FROM chats WHERE character_id = ?", [
        manifest.characterId,
      ]);
    } else {
      const placeholders = manifest.ids.map(() => "?").join(", ");
      await tx.execute(
        `DELETE FROM chats WHERE character_id = ? AND id NOT IN (${placeholders})`,
        [manifest.characterId, ...manifest.ids],
      );
    }
  }
  for (const item of commit.chats) await writeChat(tx, item, now);
}

async function writeMessages(
  tx: ISqliteExecutor,
  commit: NormalizedSqlCommit,
): Promise<void> {
  for (const deletion of commit.messageDeletes ?? []) {
    for (const messageId of deletion.ids) {
      await detachMessageFromBranch(tx, deletion.chatId, messageId);
      await tx.execute(
        "DELETE FROM messages WHERE chat_id = ? AND id = ?",
        [deletion.chatId, messageId],
      );
    }
  }
  await upsertMessagesBatchInTrx(
    tx,
    commit.messages.map((message) => ({
      chatId: message.chatId,
      messageId: message.id,
      position: message.position,
      message: requireJsonObject(message.data, "message data"),
    })),
  );
}

/** Executes a revision-guarded atomic `SqlCommit` transaction against SQLite. */
export async function commitChanges(
  db: ISqliteExecutor,
  rawCommit: SqlCommit,
  onRevision?: (rev: number) => void,
): Promise<SqlCommitResult> {
  const commit = validateSqlCommit(rawCommit);

  return db.transaction(async (tx) => {
    const metaRows = await queryRows(
      tx,
      revisionOnlyRowSchema,
      "SELECT revision FROM storage_meta WHERE singleton = 1",
    );
    const currentRevision = Number(metaRows[0].revision);
    if (!commit.replaceAll && commit.baseRevision !== currentRevision) {
      throw new StorageRevisionConflictError(currentRevision);
    }

    const action = commit.action || (commit.replaceAll ? "replace" : "commit");
    const revision = await beginSqliteRevision(tx, action);
    onRevision?.(revision.storageRevision);
    const now = Date.now();
    await writeRootAndPluginStorage(tx, commit, revision.revisionId, now);
    await writePresets(tx, commit, revision.revisionId, now);
    await writeModules(tx, commit, now);
    await writePlugins(tx, commit, now);
    const authorNotes = await writeAuthorNotes(tx, commit, now);
    await writeCharacters(tx, commit, now);
    await writeChats(tx, commit, now);
    await writeMessages(tx, commit);
    await tx.execute(
      "UPDATE storage_meta SET initialized = 1, updated_at = ? WHERE singleton = 1",
      [now],
    );

    return {
      revision: revision.storageRevision,
      ...(authorNotes ? { authorNotes } : {}),
    };
  });
}

/** Replaces the entire SQLite database contents from a legacy snapshot. */
export async function replaceDatabase(
  db: ISqliteExecutor,
  database: Database,
  onProgress?: (status: string, progress?: number) => void,
  onRevision?: (rev: number) => void,
): Promise<boolean> {
  onProgress?.("Preparing SQLite database replacement...", 0);
  await commitChanges(
    db,
    buildReplacementCommit(database),
    onRevision,
  );
  onProgress?.("SQLite replacement complete", 1);
  return true;
}
