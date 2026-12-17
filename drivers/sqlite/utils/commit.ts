//TODO Files requiring code review
import type { Database } from "../../../shared/protocol/domain/legacy/database.ts";
import type { SettingFields } from "../../../shared/protocol/domain/setting.ts";
import {
  AuthorNoteError,
  hashAuthorNote,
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
  StoragePayloadError,
  StorageRevisionConflictError,
} from "../../common/storageErrors.ts";
import type { ISqliteExecutor } from "../adapters/executor.ts";
import {
  detachMessageFromBranch,
  ensureChatBranchGraph,
  upsertMessageInTrx,
} from "./conversation.ts";
import { beginSqliteRevision } from "./revision.ts";
import { deleteSettingInTrx, writeSettingInTrx } from "./setting.ts";

const validateSqlCommit = createSqlCommitValidator({
  PayloadError: StoragePayloadError,
});

/**
 * Exports a full legacy aggregate `Database` snapshot from SQLite.
 *
 * @param db - SQLite executor.
 * @returns Snapshot containing the revision and reconstructed database object, or `null`.
 */
export async function exportDatabaseSnapshot(
  db: ISqliteExecutor,
): Promise<SqlDatabaseSnapshotResult | null> {
  const metaRows = await db.query<{ revision: number; initialized: number }>(
    "SELECT revision, initialized FROM storage_meta WHERE singleton = 1",
  );
  if (metaRows.length === 0) return null;
  const revision = Number(metaRows[0].revision ?? 0);
  if (!metaRows[0].initialized) {
    return { revision, database: null };
  }

  const database: Record<string, unknown> = {};

  const settings = await db.query<{ key: string; value_json: string }>(
    "SELECT key, value_json FROM settings ORDER BY key ASC",
  );
  for (const row of settings) {
    database[row.key] = JSON.parse(row.value_json);
  }

  const pcs = await db.query<{ key: string; value_json: string }>(
    "SELECT key, value_json FROM plugin_custom_storage ORDER BY key ASC",
  );
  if (pcs.length > 0) {
    database.pluginCustomStorage = Object.fromEntries(
      pcs.map((r) => [r.key, JSON.parse(r.value_json)]),
    );
  }

  const presets = await db.query<{ preset_id: string; data_json: string }>(
    "SELECT preset_id, data_json FROM bot_presets ORDER BY position ASC, preset_id ASC",
  );
  if (presets.length > 0) {
    database.botPresets = presets.map((r) => ({
      ...(JSON.parse(r.data_json) as Record<string, unknown>),
      id: r.preset_id,
    }));
  }

  const modules = await db.query<{ module_id: string; data_json: string }>(
    "SELECT module_id, data_json FROM modules ORDER BY position ASC, module_id ASC",
  );
  if (modules.length > 0) {
    database.modules = modules.map((r) => ({
      ...(JSON.parse(r.data_json) as Record<string, unknown>),
      id: r.module_id,
    }));
  }

  const plugins = await db.query<{
    plugin_id: string;
    name: string;
    display_name: string | null;
    api_version: string | null;
    plugin_version: string | null;
    update_url: string | null;
    enabled: number;
    data_json: string;
  }>("SELECT * FROM plugins ORDER BY position ASC, plugin_id ASC");
  if (plugins.length > 0) {
    const scripts = await db.query<{ plugin_id: string; script: string }>(
      "SELECT plugin_id, script FROM plugin_scripts",
    );
    const scriptMap = new Map(scripts.map((s) => [s.plugin_id, s.script]));
    database.plugins = plugins.map((p) => ({
      ...(JSON.parse(p.data_json) as Record<string, unknown>),
      id: p.plugin_id,
      name: p.name,
      displayName: p.display_name ?? undefined,
      version: p.api_version ?? undefined,
      versionOfPlugin: p.plugin_version ?? undefined,
      updateURL: p.update_url ?? undefined,
      enabled: Boolean(p.enabled),
      script: scriptMap.get(p.plugin_id) ?? "",
    }));
  }

  const charRows = await db.query<{ id: string; data_json: string }>(
    "SELECT id, data_json FROM characters ORDER BY position ASC, id ASC",
  );
  const chatRows = await db.query<{
    id: string;
    character_id: string;
    data_json: string;
  }>("SELECT id, character_id, data_json FROM chats ORDER BY character_id ASC, position ASC, id ASC");
  const msgRows = await db.query<{ chat_id: string; data_json: string }>(
    "SELECT chat_id, data_json FROM messages ORDER BY chat_id ASC, position ASC, id ASC",
  );

  const msgsByChat = new Map<string, unknown[]>();
  for (const m of msgRows) {
    let arr = msgsByChat.get(m.chat_id);
    if (!arr) {
      arr = [];
      msgsByChat.set(m.chat_id, arr);
    }
    arr.push(JSON.parse(m.data_json));
  }

  const chatsByChar = new Map<string, unknown[]>();
  for (const ch of chatRows) {
    let arr = chatsByChar.get(ch.character_id);
    if (!arr) {
      arr = [];
      chatsByChar.set(ch.character_id, arr);
    }
    arr.push({
      ...(JSON.parse(ch.data_json) as Record<string, unknown>),
      id: ch.id,
      message: msgsByChat.get(ch.id) ?? [],
    });
  }

  database.characters = charRows.map((c) => ({
    ...(JSON.parse(c.data_json) as Record<string, unknown>),
    chaId: c.id,
    chats: chatsByChar.get(c.id) ?? [],
  }));

  return { revision, database: database as unknown as Database };
}

/**
 * Executes a revision-guarded atomic `SqlCommit` transaction against SQLite.
 *
 * @param db - SQLite executor.
 * @param rawCommit - Commit payload.
 * @param onRevision - Optional callback invoked with the newly assigned revision.
 * @returns Commit result containing the new revision and any author-note receipts.
 */
export async function commitChanges(
  db: ISqliteExecutor,
  rawCommit: SqlCommit,
  onRevision?: (rev: number) => void,
): Promise<SqlCommitResult> {
  const commit = validateSqlCommit(rawCommit);

  return db.transaction(async (tx) => {
    const metaRows = await tx.query<{ revision: number }>(
      "SELECT revision FROM storage_meta WHERE singleton = 1",
    );
    const currentRevision = Number(metaRows[0]?.revision ?? 0);
    if (!commit.replaceAll && commit.baseRevision !== currentRevision) {
      throw new StorageRevisionConflictError(currentRevision);
    }

    const action = commit.action || (commit.replaceAll ? "replace" : "commit");
    const rev = await beginSqliteRevision(tx, action);
    onRevision?.(rev.storageRevision);
    const now = Date.now();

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
      await deleteSettingInTrx(
        tx,
        rev.revisionId,
        key as keyof SettingFields,
      );
    }
    for (const item of commit.rootUpserts) {
      await writeSettingInTrx(
        tx,
        rev.revisionId,
        item.key as keyof SettingFields,
        item.value as SettingFields[keyof SettingFields],
      );
    }

    if (commit.pluginStorageClear) {
      await tx.execute("DELETE FROM plugin_custom_storage");
    }
    if (commit.pluginStorageDeletes.length > 0) {
      const ph = commit.pluginStorageDeletes.map(() => "?").join(", ");
      await tx.execute(
        `DELETE FROM plugin_custom_storage WHERE key IN (${ph})`,
        commit.pluginStorageDeletes,
      );
    }
    for (const item of commit.pluginStorageUpserts) {
      if (item.value === undefined) {
        await tx.execute("DELETE FROM plugin_custom_storage WHERE key = ?", [
          item.key,
        ]);
      } else {
        await tx.execute(
          `INSERT INTO plugin_custom_storage (key, value_json, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
          [item.key, JSON.stringify(item.value), now],
        );
      }
    }

    if (commit.presets) {
      if (commit.presets.deletes.length > 0) {
        const ph = commit.presets.deletes.map(() => "?").join(", ");
        await tx.execute(
          `DELETE FROM bot_presets WHERE preset_id IN (${ph})`,
          commit.presets.deletes,
        );
      }
      for (const item of commit.presets.upserts) {
        const dataObj = { ...(item.data as Record<string, unknown>) };
        delete dataObj.id;
        const serialized = JSON.stringify(dataObj);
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
            typeof dataObj.name === "string" ? dataObj.name : "",
            typeof dataObj.image === "string" ? dataObj.image : "",
            typeof dataObj.apiType === "string" ? dataObj.apiType : "",
            typeof dataObj.aiModel === "string" ? dataObj.aiModel : "",
            serialized,
            hash,
            now,
          ],
        );
      }
      if (commit.presets.activeId !== undefined) {
        await writeSettingInTrx(
          tx,
          rev.revisionId,
          "activeBotPresetId",
          commit.presets.activeId,
        );
      }
    }

    if (commit.modules) {
      if (commit.modules.deletes.length > 0) {
        const ph = commit.modules.deletes.map(() => "?").join(", ");
        await tx.execute(
          `DELETE FROM modules WHERE module_id IN (${ph})`,
          commit.modules.deletes,
        );
      }
      for (const item of commit.modules.upserts) {
        const dataObj: Record<string, unknown> = {
          ...(item.data as Record<string, unknown>),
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
            typeof dataObj.name === "string" ? dataObj.name : "",
            JSON.stringify(dataObj),
            now,
          ],
        );
      }
    }

    if (commit.plugins) {
      if (commit.plugins.deletes.length > 0) {
        const ph = commit.plugins.deletes.map(() => "?").join(", ");
        await tx.execute(
          `DELETE FROM plugins WHERE plugin_id IN (${ph})`,
          commit.plugins.deletes,
        );
      }
      for (const item of commit.plugins.upserts) {
        const p = item.data as Record<string, unknown>;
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
            typeof p.name === "string" ? p.name : item.id,
            typeof p.displayName === "string" ? p.displayName : null,
            p.version !== undefined ? String(p.version) : null,
            typeof p.versionOfPlugin === "string" ? p.versionOfPlugin : null,
            typeof p.updateURL === "string" ? p.updateURL : null,
            p.enabled === false ? 0 : 1,
            JSON.stringify(p),
            now,
          ],
        );
      }
      for (const s of commit.plugins.scripts ?? []) {
        await tx.execute(
          `INSERT INTO plugin_scripts (plugin_id, script, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(plugin_id) DO UPDATE SET script = excluded.script, updated_at = excluded.updated_at`,
          [s.id, s.script, now],
        );
      }
      for (const e of commit.plugins.enabled ?? []) {
        await tx.execute(
          "UPDATE plugins SET enabled = ?, updated_at = ? WHERE plugin_id = ?",
          [e.enabled ? 1 : 0, now, e.id],
        );
      }
    }

    let authorNoteReceipts:
      | Pick<AuthorNoteRow, "id" | "contentHash" | "updatedAt">[]
      | undefined;
    if (commit.authorNotes && commit.authorNotes.length > 0) {
      authorNoteReceipts = [];
      for (const op of commit.authorNotes) {
        if (op.type === "settings") {
          await tx.execute(
            "UPDATE global_author_note_settings SET allow_script_write = ?, updated_at = ? WHERE singleton = 1",
            [op.allowScriptWrite ? 1 : 0, now],
          );
        } else if (op.type === "create") {
          if (op.id === NO_AUTHOR_NOTE) throw new AuthorNoteError("protected", op.id);
          const contentHash = await hashAuthorNote(op.content);
          await tx.execute(
            "INSERT INTO global_author_notes (id, name, content, content_hash, updated_at) VALUES (?, ?, ?, ?, ?)",
            [op.id, op.name, op.content, contentHash, now],
          );
          authorNoteReceipts.push({ id: op.id, contentHash, updatedAt: now });
        } else if (op.type === "rename") {
          if (op.id === NO_AUTHOR_NOTE) throw new AuthorNoteError("protected", op.id);
          const existing = await tx.query<{ content_hash: string }>(
            "SELECT content_hash FROM global_author_notes WHERE id = ?",
            [op.id],
          );
          if (existing.length === 0) throw new AuthorNoteError("missing", op.id);
          await tx.execute(
            "UPDATE global_author_notes SET name = ?, updated_at = ? WHERE id = ?",
            [op.name, now, op.id],
          );
          authorNoteReceipts.push({
            id: op.id,
            contentHash: existing[0].content_hash,
            updatedAt: now,
          });
        } else if (op.type === "content") {
          if (op.id === NO_AUTHOR_NOTE) throw new AuthorNoteError("protected", op.id);
          const existing = await tx.query<{ content_hash: string }>(
            "SELECT content_hash FROM global_author_notes WHERE id = ?",
            [op.id],
          );
          if (existing.length === 0) throw new AuthorNoteError("missing", op.id);
          if (
            !op.force &&
            op.expectedHash !== null &&
            existing[0].content_hash !== op.expectedHash
          ) {
            throw new AuthorNoteError("conflict", op.id);
          }
          const contentHash = await hashAuthorNote(op.content);
          await tx.execute(
            "UPDATE global_author_notes SET content = ?, content_hash = ?, updated_at = ? WHERE id = ?",
            [op.content, contentHash, now, op.id],
          );
          authorNoteReceipts.push({ id: op.id, contentHash, updatedAt: now });
        } else if (op.type === "remove") {
          if (op.id === NO_AUTHOR_NOTE) throw new AuthorNoteError("protected", op.id);
          await tx.execute("DELETE FROM global_author_notes WHERE id = ?", [
            op.id,
          ]);
        } else if (op.type === "restore") {
          if (op.clear) {
            await tx.execute("DELETE FROM global_author_notes WHERE id != ?", [
              NO_AUTHOR_NOTE,
            ]);
          }
          for (const row of op.rows) {
            if (row.id === NO_AUTHOR_NOTE) continue;
            const contentHash =
              row.contentHash || (await hashAuthorNote(row.content));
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
            authorNoteReceipts.push({ id: row.id, contentHash, updatedAt });
          }
          await tx.execute(
            "UPDATE global_author_note_settings SET allow_script_write = ?, updated_at = ? WHERE singleton = 1",
            [op.allowScriptWrite ? 1 : 0, now],
          );
        }
      }
    }

    if (commit.characterDeletes && commit.characterDeletes.length > 0) {
      const ph = commit.characterDeletes.map(() => "?").join(", ");
      await tx.execute(
        `DELETE FROM characters WHERE id IN (${ph})`,
        commit.characterDeletes,
      );
    }
    if (commit.characterIds != null) {
      if (commit.characterIds.length === 0) {
        await tx.execute("DELETE FROM characters");
      } else {
        const ph = commit.characterIds.map(() => "?").join(", ");
        await tx.execute(
          `DELETE FROM characters WHERE id NOT IN (${ph})`,
          commit.characterIds,
        );
      }
    }
    for (const ch of commit.characters) {
      const data = ch.data as Record<string, unknown>;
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
          ch.id,
          ch.position,
          kind,
          typeof data.name === "string" ? data.name : "",
          typeof data.image === "string" ? data.image : null,
          typeof data.lastInteraction === "number" ? data.lastInteraction : null,
          typeof data.trashTime === "number" ? data.trashTime : null,
          JSON.stringify(data),
          now,
        ],
      );
      await tx.execute("DELETE FROM character_tags WHERE character_id = ?", [
        ch.id,
      ]);
      const tags = Array.isArray(data.tags) ? data.tags : [];
      for (let i = 0; i < tags.length; i++) {
        if (typeof tags[i] === "string") {
          await tx.execute(
            "INSERT INTO character_tags (character_id, position, tag) VALUES (?, ?, ?)",
            [ch.id, i, tags[i]],
          );
        }
      }
    }
    for (const touch of commit.characterTouches) {
      await tx.execute(
        "UPDATE characters SET last_interaction_time = ?, updated_at = ? WHERE id = ?",
        [touch.lastInteraction, now, touch.id],
      );
    }

    if (commit.chatDeletes && commit.chatDeletes.length > 0) {
      const ph = commit.chatDeletes.map(() => "?").join(", ");
      await tx.execute(
        `DELETE FROM chats WHERE id IN (${ph})`,
        commit.chatDeletes,
      );
    }
    for (const manifest of commit.chatManifests) {
      if (manifest.ids.length === 0) {
        await tx.execute("DELETE FROM chats WHERE character_id = ?", [
          manifest.characterId,
        ]);
      } else {
        const ph = manifest.ids.map(() => "?").join(", ");
        await tx.execute(
          `DELETE FROM chats WHERE character_id = ? AND id NOT IN (${ph})`,
          [manifest.characterId, ...manifest.ids],
        );
      }
    }
    for (const ch of commit.chats) {
      const data = ch.data as Record<string, unknown>;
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
          ch.id,
          ch.characterId,
          ch.position,
          typeof data.name === "string" ? data.name : "",
          typeof data.folderId === "string" ? data.folderId : null,
          typeof data.lastDate === "number" ? data.lastDate : null,
          JSON.stringify(data),
          now,
        ],
      );
      await ensureChatBranchGraph(tx, ch.id);
    }

    if (commit.messageDeletes && commit.messageDeletes.length > 0) {
      for (const del of commit.messageDeletes) {
        for (const msgId of del.ids) {
          await detachMessageFromBranch(tx, del.chatId, msgId);
          await tx.execute(
            "DELETE FROM messages WHERE chat_id = ? AND id = ?",
            [del.chatId, msgId],
          );
        }
      }
    }
    for (const msg of commit.messages) {
      await upsertMessageInTrx(
        tx,
        msg.chatId,
        msg.id,
        msg.position,
        msg.data as Record<string, unknown>,
      );
    }

    await tx.execute(
      "UPDATE storage_meta SET initialized = 1, updated_at = ? WHERE singleton = 1",
      [now],
    );

    return {
      revision: rev.storageRevision,
      ...(authorNoteReceipts ? { authorNotes: authorNoteReceipts } : {}),
    };
  });
}

/**
 * Replaces the entire SQLite database contents from a legacy `Database` snapshot.
 *
 * @param db - SQLite executor.
 * @param database - Full legacy database snapshot.
 * @param onProgress - Optional progress callback.
 * @param onRevision - Optional callback invoked with the new storage revision.
 * @returns `true` once replacement commits.
 */
export async function replaceDatabase(
  db: ISqliteExecutor,
  database: Database,
  onProgress?: (status: string, progress?: number) => void,
  onRevision?: (rev: number) => void,
): Promise<boolean> {
  onProgress?.("Preparing SQLite database replacement...", 0);

  const raw = database as unknown as Record<string, unknown>;
  const skipKeys = new Set([
    "characters",
    "botPresets",
    "modules",
    "plugins",
    "pluginCustomStorage",
  ]);
  const rootUpserts: SqlCommit["root"]["upserts"] = [];
  for (const [k, v] of Object.entries(raw)) {
    if (!skipKeys.has(k) && v !== undefined) rootUpserts.push({ key: k, value: v });
  }

  const pcs = raw.pluginCustomStorage;
  const pluginStorageUpserts: SqlCommit["root"]["upserts"] = [];
  if (pcs && typeof pcs === "object" && !Array.isArray(pcs)) {
    for (const [k, v] of Object.entries(pcs as Record<string, unknown>)) {
      if (v !== undefined) pluginStorageUpserts.push({ key: k, value: v });
    }
  }

  const presetUpserts: NonNullable<SqlCommit["presets"]>["upserts"] = (
    Array.isArray(raw.botPresets) ? raw.botPresets : []
  )
    .filter((p): p is Record<string, unknown> => p !== null && typeof p === "object")
    .map((p, i) => ({
      id: typeof p.id === "string" && p.id ? p.id : crypto.randomUUID(),
      position: i,
      data: p as unknown as NonNullable<SqlCommit["presets"]>["upserts"][number]["data"],
    }));

  const moduleUpserts: NonNullable<SqlCommit["modules"]>["upserts"] = (
    Array.isArray(raw.modules) ? raw.modules : []
  )
    .filter((m): m is Record<string, unknown> => m !== null && typeof m === "object")
    .map((m, i) => ({
      id: typeof m.id === "string" && m.id ? m.id : crypto.randomUUID(),
      position: i,
      data: m,
    }));

  const pluginUpserts: NonNullable<SqlCommit["plugins"]>["upserts"] = [];
  const pluginScripts: NonNullable<SqlCommit["plugins"]>["scripts"] = [];
  for (const [i, p] of (Array.isArray(raw.plugins) ? raw.plugins : []).entries()) {
    if (!p || typeof p !== "object") continue;
    const rec = p as Record<string, unknown>;
    const id =
      typeof rec.id === "string" && rec.id
        ? rec.id
        : typeof rec.name === "string" && rec.name
          ? rec.name
          : crypto.randomUUID();
    const { script, ...meta } = rec;
    pluginUpserts.push({ id, position: i, data: meta });
    if (typeof script === "string") pluginScripts.push({ id, script });
  }

  const characterUpserts: SqlCommit["characters"] = [];
  const chatUpserts: SqlCommit["chats"] = [];
  const messageUpserts: SqlCommit["messages"] = [];
  for (const [ci, c] of (
    Array.isArray(raw.characters) ? raw.characters : []
  ).entries()) {
    if (!c || typeof c !== "object") continue;
    const charRec = c as Record<string, unknown>;
    const charId =
      typeof charRec.chaId === "string" && charRec.chaId
        ? charRec.chaId
        : crypto.randomUUID();
    const { chats, ...charRest } = charRec;
    characterUpserts.push({ id: charId, position: ci, data: charRest });

    for (const [hi, ch] of (Array.isArray(chats) ? chats : []).entries()) {
      if (!ch || typeof ch !== "object") continue;
      const chatRec = ch as Record<string, unknown>;
      const chatId =
        typeof chatRec.id === "string" && chatRec.id
          ? chatRec.id
          : crypto.randomUUID();
      const { message, ...chatRest } = chatRec;
      chatUpserts.push({
        id: chatId,
        characterId: charId,
        position: hi,
        data: chatRest,
      });

      for (const [mi, m] of (Array.isArray(message) ? message : []).entries()) {
        if (!m || typeof m !== "object") continue;
        const msgRec = m as Record<string, unknown>;
        const msgId =
          typeof msgRec.chatId === "string" && msgRec.chatId
            ? msgRec.chatId
            : crypto.randomUUID();
        messageUpserts.push({ id: msgId, chatId, position: mi, data: msgRec });
      }
    }
  }

  onProgress?.("Writing SQLite replacement transaction...", 0.25);

  await commitChanges(
    db,
    {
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
    },
    onRevision,
  );

  onProgress?.("SQLite replacement complete", 1);
  return true;
}
