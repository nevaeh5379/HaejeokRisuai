//TODO Files requiring code review
import type {
  AuthorNoteFields,
  AuthorNoteUpdate,
} from "../../../shared/protocol/domain/authorNote.ts";
import type { PluginLoadOptions } from "../../../shared/protocol/domain/pluginStorage.ts";
import type {
  PluginMetadata,
  PluginScript,
  PluginStorageValue,
} from "../../../shared/protocol/domain/pluginTypes.ts";
import {
  AuthorNoteError,
  hashAuthorNote,
  NO_AUTHOR_NOTE,
} from "../../../shared/protocol/src/authorNotes.ts";
import type {
  JsonObject,
} from "../../../shared/protocol/json.ts";
import { parseJsonObject } from "../../../shared/protocol/jsonValue.ts";
import { objectProperty } from "../../../shared/protocol/objectProperty.ts";
import { pluginApiVersion } from "../../common/relationalRows.ts";
import {
  normalizePagination,
  parseJsonRecord,
  projectFields,
} from "./catalogShared.ts";
import { StoragePayloadError } from "../../common/storageErrors.ts";
import { withProperty } from "../../common/fieldProjection.ts";
import { authorNoteFieldsBase } from "../../common/projectionBases.ts";
import { z } from "zod";
import { queryRows, type ISqliteExecutor } from "../adapters/executor.ts";
import { beginSqliteRevision, recordAuditEvent } from "./revision.ts";
import {
  countRowSchema,
  idStringRowSchema,
  keyRowSchema,
  pluginIdRowSchema,
  pluginMetadataRowSchema,
  pluginScriptRowSchema,
  valueJsonRowSchema,
} from "./rowSchemas.ts";

const authorNoteRowSchema = z.object({
  id: z.string(),
  name: z.string(),
  content: z.string(),
  updated_at: z.number(),
});
const authorNoteFullRowSchema = authorNoteRowSchema.extend({
  content_hash: z.string(),
});
const authorNoteHeaderRowSchema = z.object({
  id: z.string(),
  name: z.string(),
  updated_at: z.number(),
});
const allowScriptWriteRowSchema = z.object({ allow_script_write: z.number() });
const pluginPositionRowSchema = z.object({
  plugin_id: z.string(),
  position: z.number(),
});
const payloadJsonRowSchema = z.object({ payload_json: z.string() });
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeColdKey(key: string): string {
  const trimmed = typeof key === "string" ? key.trim().toLowerCase() : "";
  if (!UUID_REGEX.test(trimmed)) {
    throw new StoragePayloadError(`coldStorage key must be a valid UUID: ${key}`);
  }
  return trimmed;
}

// ── Author Note Domain ───────────────────────────────────────────────────

/**
 * Checks author note existence and throws {@link AuthorNoteError} if missing.
 *
 * @param db - SQLite executor.
 * @param id - Author note ID.
 */
export async function assertAuthorNoteExists(
  db: ISqliteExecutor,
  id: string,
): Promise<void> {
  const rows = await queryRows(
    db,
    idStringRowSchema,
    "SELECT id FROM global_author_notes WHERE id = ?",
    [id],
  );
  if (rows.length === 0) throw new AuthorNoteError("missing", id);
}

/**
 * Reads all fields of an author note by ID.
 *
 * @param db - SQLite executor.
 * @param id - Author note ID.
 * @returns Full author note fields.
 */
export async function readAuthorNote(
  db: ISqliteExecutor,
  id: string,
): Promise<AuthorNoteFields> {
  const rows = await queryRows(
    db,
    authorNoteRowSchema,
    "SELECT id, name, content, updated_at FROM global_author_notes WHERE id = ?",
    [id],
  );
  if (rows.length === 0) throw new AuthorNoteError("missing", id);
  return {
    id: rows[0].id,
    name: rows[0].name,
    content: rows[0].content,
    updatedAt: Number(rows[0].updated_at),
  };
}

/**
 * Updates an author note atomically; rejects reserved `NO_AUTHOR_NOTE`.
 *
 * @param db - SQLite executor.
 * @param id - Author note ID.
 * @param patch - Partial name and/or content update.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function updateAuthorNote(
  db: ISqliteExecutor,
  id: string,
  patch: AuthorNoteUpdate,
  onRevision?: (rev: number) => void,
): Promise<void> {
  if (id === NO_AUTHOR_NOTE) throw new AuthorNoteError("protected", id);
  if (patch.name === undefined && patch.content === undefined) return;

  await db.transaction(async (tx) => {
    const rows = await queryRows(
      tx,
      authorNoteFullRowSchema,
      "SELECT * FROM global_author_notes WHERE id = ?",
      [id],
    );
    if (rows.length === 0) throw new AuthorNoteError("missing", id);

    const prev = rows[0];
    const nextName = patch.name ?? prev.name;
    const nextContent = patch.content ?? prev.content;
    const nextHash =
      patch.content !== undefined
        ? await hashAuthorNote(nextContent)
        : prev.content_hash;
    const now = Date.now();

    const rev = await beginSqliteRevision(tx, "authorNote:update");
    onRevision?.(rev.storageRevision);
    await tx.execute(
      `UPDATE global_author_notes SET name = ?, content = ?, content_hash = ?, updated_at = ?
       WHERE id = ?`,
      [nextName, nextContent, nextHash, now, id],
    );
    await recordAuditEvent(tx, {
      revisionId: rev.revisionId,
      tableName: "global_author_notes",
      operation: "UPDATE",
      beforeRow: prev,
      afterRow: {
        id,
        name: nextName,
        content: nextContent,
        content_hash: nextHash,
        updated_at: now,
      },
    });
  });
}

/**
 * Creates a new global author note and returns its generated ID.
 *
 * @param db - SQLite executor.
 * @param name - Display name.
 * @param content - Initial note content (default `""`).
 * @param onRevision - Optional callback invoked with the new storage revision.
 * @returns Generated author note ID.
 */
export async function createAuthorNote(
  db: ISqliteExecutor,
  name: string,
  content = "",
  onRevision?: (rev: number) => void,
): Promise<string> {
  const id = crypto.randomUUID();
  const contentHash = await hashAuthorNote(content);
  const now = Date.now();

  await db.transaction(async (tx) => {
    const rev = await beginSqliteRevision(tx, "authorNote:create");
    onRevision?.(rev.storageRevision);
    await tx.execute(
      `INSERT INTO global_author_notes (id, name, content, content_hash, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
      [id, name, content, contentHash, now],
    );
    await recordAuditEvent(tx, {
      revisionId: rev.revisionId,
      tableName: "global_author_notes",
      operation: "INSERT",
      beforeRow: null,
      afterRow: {
        id,
        name,
        content,
        content_hash: contentHash,
        updated_at: now,
      },
    });
  });

  return id;
}

/**
 * Deletes an author note by ID; rejects reserved `NO_AUTHOR_NOTE`.
 *
 * @param db - SQLite executor.
 * @param id - Author note ID.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function deleteAuthorNote(
  db: ISqliteExecutor,
  id: string,
  onRevision?: (rev: number) => void,
): Promise<void> {
  if (id === NO_AUTHOR_NOTE) throw new AuthorNoteError("protected", id);

  await db.transaction(async (tx) => {
    const rows = await tx.query(
      "SELECT * FROM global_author_notes WHERE id = ?",
      [id],
    );
    if (rows.length === 0) throw new AuthorNoteError("missing", id);

    const rev = await beginSqliteRevision(tx, "authorNote:delete");
    onRevision?.(rev.storageRevision);
    await tx.execute("DELETE FROM global_author_notes WHERE id = ?", [id]);
    await recordAuditEvent(tx, {
      revisionId: rev.revisionId,
      tableName: "global_author_notes",
      operation: "DELETE",
      beforeRow: rows[0],
      afterRow: null,
    });
  });
}

/**
 * Counts global author notes (excluding the reserved sentinel row).
 *
 * @param db - SQLite executor.
 * @returns Number of user author notes.
 */
export async function countAuthorNotes(db: ISqliteExecutor): Promise<number> {
  const rows = await queryRows(
    db,
    countRowSchema,
    "SELECT COUNT(*) AS count FROM global_author_notes WHERE id != ?",
    [NO_AUTHOR_NOTE],
  );
  return Number(rows[0]?.count ?? 0);
}

/**
 * Lists paged author note headers ordered by name then ID without loading content.
 *
 * @param db - SQLite executor.
 * @param options - Pagination offset and limit.
 * @param keys - Optional projected fields (`"name"` | `"updatedAt"`).
 * @returns Paged author note header items.
 */
export async function listAuthorNotes<K extends "name" | "updatedAt" = never>(
  db: ISqliteExecutor,
  options: { offset: number; limit: number },
  keys: readonly K[],
): Promise<Array<Pick<AuthorNoteFields, K> & { id: string }>> {
  const { offset, limit } = normalizePagination(options);
  if (limit === 0) return [];
  const rows = await queryRows(
    db,
    authorNoteHeaderRowSchema,
    `SELECT id, name, updated_at FROM global_author_notes
     WHERE id != ?
     ORDER BY name ASC, id ASC
     LIMIT ? OFFSET ?`,
    [NO_AUTHOR_NOTE, limit, offset],
  );
  return rows.map((row) => {
    let full = withProperty(authorNoteFieldsBase(), "id", row.id);
    const projectKeys: Array<keyof AuthorNoteFields> = ["id"];
    for (const key of keys) {
      if (key === "name") {
        full = withProperty(full, "name", row.name);
        projectKeys.push("name");
      }
      if (key === "updatedAt") {
        full = withProperty(full, "updatedAt", Number(row.updated_at));
        projectKeys.push("updatedAt");
      }
    }
    return projectFields(full, projectKeys);
  });
}

/**
 * Reads the global author-note script-write permission flag.
 *
 * @param db - SQLite executor.
 * @returns `true` if scripts may modify global author notes.
 */
export async function getAuthorNoteScriptWrite(
  db: ISqliteExecutor,
): Promise<boolean> {
  const rows = await queryRows(
    db,
    allowScriptWriteRowSchema,
    "SELECT allow_script_write FROM global_author_note_settings WHERE singleton = 1",
  );
  return Boolean(rows[0]?.allow_script_write);
}

/**
 * Updates the global author-note script-write permission flag atomically.
 *
 * @param db - SQLite executor.
 * @param enabled - Whether scripts may write global author notes.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function setAuthorNoteScriptWrite(
  db: ISqliteExecutor,
  enabled: boolean,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction(async (tx) => {
    const rev = await beginSqliteRevision(tx, "authorNote:scriptWrite");
    onRevision?.(rev.storageRevision);
    await tx.execute(
      `UPDATE global_author_note_settings SET allow_script_write = ?, updated_at = ?
       WHERE singleton = 1`,
      [enabled ? 1 : 0, Date.now()],
    );
  });
}

export {
  assertPresetExists,
  readPreset,
  updatePreset,
  createPreset,
  deletePreset,
  countPresets,
  listPresets,
  movePreset,
  getActivePresetId,
  setActivePresetId,
  assertModuleExists,
  readModule,
  readManyModules,
  updateModule,
  createModule,
  deleteModule,
  countModules,
  listModules,
  moveModule,
} from "./catalogPresetsModules.ts";

// ── Plugin & Plugin Custom Storage Domain ────────────────────────────────

/**
 * Loads a plugin script by plugin ID.
 *
 * @param db - SQLite executor.
 * @param pluginId - Plugin ID.
 * @returns Plugin script record, or `null` if not found.
 */
export async function loadPluginScript(
  db: ISqliteExecutor,
  pluginId: string,
): Promise<PluginScript | null> {
  const rows = await queryRows(
    db,
    pluginScriptRowSchema,
    "SELECT plugin_id, script FROM plugin_scripts WHERE plugin_id = ?",
    [pluginId],
  );
  if (rows.length === 0) return null;
  return { pluginId: rows[0].plugin_id, script: rows[0].script };
}

/**
 * Upserts one or more plugin scripts atomically.
 *
 * @param db - SQLite executor.
 * @param scripts - Plugin scripts to upsert.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function upsertPluginScripts(
  db: ISqliteExecutor,
  scripts: readonly PluginScript[],
  onRevision?: (rev: number) => void,
): Promise<void> {
  if (scripts.length === 0) return;
  await db.transaction(async (tx) => {
    const rev = await beginSqliteRevision(tx, "pluginScript:upsert");
    onRevision?.(rev.storageRevision);
    const now = Date.now();
    for (const s of scripts) {
      await tx.execute(
        `INSERT INTO plugin_scripts (plugin_id, script, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(plugin_id) DO UPDATE SET script = excluded.script, updated_at = excluded.updated_at`,
        [s.pluginId, s.script, now],
      );
    }
  });
}

function rowToPluginMetadata(row: {
  plugin_id: string;
  position: number;
  name: string;
  display_name: string | null;
  api_version: string | null;
  plugin_version: string | null;
  update_url: string | null;
  enabled: number;
  data_json: string;
}): PluginMetadata {
  const extra = parseJsonRecord(row.data_json);
  return {
    arguments: {},
    realArg: {},
    customLink: [],
    argMeta: {},
    ...extra,
    id: row.plugin_id,
    position: Number(row.position),
    name: row.name,
    ...(row.display_name ? { displayName: row.display_name } : {}),
    ...(row.api_version
      ? { version: pluginApiVersion(row.api_version) }
      : {}),
    ...(row.plugin_version ? { versionOfPlugin: row.plugin_version } : {}),
    ...(row.update_url ? { updateURL: row.update_url } : {}),
    enabled: Boolean(row.enabled),
  };
}

/**
 * Loads plugin metadata by ID.
 *
 * @param db - SQLite executor.
 * @param pluginId - Plugin ID.
 * @returns Plugin metadata, or `null` if not found.
 */
export async function loadPlugin(
  db: ISqliteExecutor,
  pluginId: string,
): Promise<PluginMetadata | null> {
  const rows = await queryRows(
    db,
    pluginMetadataRowSchema,
    "SELECT * FROM plugins WHERE plugin_id = ?",
    [pluginId],
  );
  return rows.length > 0 ? rowToPluginMetadata(rows[0]) : null;
}

/**
 * Loads all plugin metadata records, optionally restricted to enabled plugins.
 *
 * @param db - SQLite executor.
 * @param options - Optional filter (`enabledOnly`).
 * @returns Ordered plugin metadata list.
 */
export async function loadAllPlugins(
  db: ISqliteExecutor,
  options?: PluginLoadOptions,
): Promise<PluginMetadata[]> {
  const sql = options?.enabledOnly
    ? "SELECT * FROM plugins WHERE enabled = 1 ORDER BY position ASC, plugin_id ASC"
    : "SELECT * FROM plugins ORDER BY position ASC, plugin_id ASC";
  const rows = await queryRows(db, pluginMetadataRowSchema, sql);
  return rows.map(rowToPluginMetadata);
}

/**
 * Upserts one or more plugin metadata records atomically.
 *
 * @param db - SQLite executor.
 * @param plugins - Plugin metadata records.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
interface PluginPositionState {
  positions: Map<string, number>;
  maxPosition: number;
}

function pluginPosition(
  plugin: PluginMetadata,
  state: PluginPositionState,
): number {
  const existing = state.positions.get(plugin.id);
  if (existing !== undefined) return existing;
  const position =
    Number.isInteger(plugin.position) && plugin.position >= 0
      ? plugin.position
      : ++state.maxPosition;
  state.maxPosition = Math.max(state.maxPosition, position);
  state.positions.set(plugin.id, position);
  return position;
}

function pluginData(plugin: PluginMetadata): string {
  return JSON.stringify({
    arguments: plugin.arguments,
    realArg: plugin.realArg,
    customLink: plugin.customLink,
    argMeta: plugin.argMeta,
    ...(plugin.allowedIPC ? { allowedIPC: plugin.allowedIPC } : {}),
  });
}

export async function upsertPlugins(
  db: ISqliteExecutor,
  plugins: readonly PluginMetadata[],
  onRevision?: (rev: number) => void,
): Promise<void> {
  if (plugins.length === 0) return;
  await db.transaction(async (tx) => {
    const rev = await beginSqliteRevision(tx, "plugin:upsert");
    onRevision?.(rev.storageRevision);
    const existing = await queryRows(
      tx,
      pluginPositionRowSchema,
      "SELECT plugin_id, position FROM plugins",
    );
    const positionState: PluginPositionState = {
      positions: new Map(existing.map((r) => [r.plugin_id, Number(r.position)])),
      maxPosition: existing.reduce(
        (maximum, r) => Math.max(maximum, Number(r.position)),
        -1,
      ),
    };
    const now = Date.now();

    for (const p of plugins) {
      const pos = pluginPosition(p, positionState);
      await tx.execute(
        `INSERT INTO plugins (plugin_id, position, name, display_name, api_version, plugin_version, update_url, enabled, data_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(plugin_id) DO UPDATE SET
           name = excluded.name,
           display_name = excluded.display_name,
           api_version = excluded.api_version,
           plugin_version = excluded.plugin_version,
           update_url = excluded.update_url,
           enabled = excluded.enabled,
           data_json = excluded.data_json,
           updated_at = excluded.updated_at`,
        [
          p.id,
          pos,
          p.name,
          p.displayName ?? null,
          p.version !== undefined ? String(p.version) : null,
          p.versionOfPlugin ?? null,
          p.updateURL ?? null,
          p.enabled === false ? 0 : 1,
          pluginData(p),
          now,
        ],
      );
    }
  });
}

/**
 * Deletes one or more plugins and compacts positions atomically.
 *
 * @param db - SQLite executor.
 * @param pluginIds - Plugin IDs to delete.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function deletePlugins(
  db: ISqliteExecutor,
  pluginIds: readonly string[],
  onRevision?: (rev: number) => void,
): Promise<void> {
  const unique = [...new Set(pluginIds.filter(Boolean))];
  if (unique.length === 0) return;
  await db.transaction(async (tx) => {
    const rev = await beginSqliteRevision(tx, "plugin:delete");
    onRevision?.(rev.storageRevision);
    const placeholders = unique.map(() => "?").join(", ");
    await tx.execute(
      `DELETE FROM plugins WHERE plugin_id IN (${placeholders})`,
      unique,
    );
    const remaining = await queryRows(
      tx,
      pluginIdRowSchema,
      "SELECT plugin_id FROM plugins ORDER BY position ASC, plugin_id ASC",
    );
    for (let i = 0; i < remaining.length; i++) {
      await tx.execute("UPDATE plugins SET position = ? WHERE plugin_id = ?", [
        i,
        remaining[i].plugin_id,
      ]);
    }
  });
}

/**
 * Updates the enabled flag for a plugin atomically.
 *
 * @param db - SQLite executor.
 * @param pluginId - Plugin ID.
 * @param enabled - Target enabled state.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function setPluginEnabled(
  db: ISqliteExecutor,
  pluginId: string,
  enabled: boolean,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction(async (tx) => {
    const rev = await beginSqliteRevision(tx, "plugin:enable");
    onRevision?.(rev.storageRevision);
    await tx.execute(
      "UPDATE plugins SET enabled = ?, updated_at = ? WHERE plugin_id = ?",
      [enabled ? 1 : 0, Date.now(), pluginId],
    );
  });
}

/**
 * Reorders plugins atomically according to `pluginIds`.
 *
 * @param db - SQLite executor.
 * @param pluginIds - Desired ordered list of plugin IDs.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function reorderPlugins(
  db: ISqliteExecutor,
  pluginIds: readonly string[],
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction(async (tx) => {
    const existing = await queryRows(
      tx,
      pluginIdRowSchema,
      "SELECT plugin_id FROM plugins ORDER BY position ASC, plugin_id ASC",
    );
    const existingSet = new Set(existing.map((r) => r.plugin_id));
    const ordered: string[] = [];
    const seen = new Set<string>();
    for (const id of pluginIds) {
      if (existingSet.has(id) && !seen.has(id)) {
        ordered.push(id);
        seen.add(id);
      }
    }
    for (const row of existing) {
      if (!seen.has(row.plugin_id)) {
        ordered.push(row.plugin_id);
        seen.add(row.plugin_id);
      }
    }
    const rev = await beginSqliteRevision(tx, "plugin:reorder");
    onRevision?.(rev.storageRevision);
    for (let i = 0; i < ordered.length; i++) {
      await tx.execute("UPDATE plugins SET position = ? WHERE plugin_id = ?", [
        i,
        ordered[i],
      ]);
    }
  });
}

/**
 * Counts keys in `plugin_custom_storage`.
 *
 * @param db - SQLite executor.
 * @returns Total stored key count.
 */
export async function countPluginCustomStorage(
  db: ISqliteExecutor,
): Promise<number> {
  const rows = await queryRows(
    db,
    countRowSchema,
    "SELECT COUNT(*) AS count FROM plugin_custom_storage",
  );
  return Number(rows[0]?.count ?? 0);
}

/**
 * Lists lexically ordered keys from `plugin_custom_storage` with pagination.
 *
 * @param db - SQLite executor.
 * @param options - Pagination offset and limit.
 * @returns Ordered key list.
 */
export async function listPluginCustomStorageKeys(
  db: ISqliteExecutor,
  options: { offset: number; limit: number },
): Promise<string[]> {
  const { offset, limit } = normalizePagination(options);
  if (limit === 0) return [];
  const rows = await queryRows(
    db,
    keyRowSchema,
    "SELECT key FROM plugin_custom_storage ORDER BY key ASC LIMIT ? OFFSET ?",
    [limit, offset],
  );
  return rows.map((r) => r.key);
}

/**
 * Reads a single value from `plugin_custom_storage`.
 *
 * @param db - SQLite executor.
 * @param key - Storage key.
 * @returns Decoded value, or `undefined` if absent.
 */
export async function getPluginCustomStorageValue(
  db: ISqliteExecutor,
  key: string,
): Promise<PluginStorageValue> {
  const rows = await queryRows(
    db,
    valueJsonRowSchema,
    "SELECT value_json FROM plugin_custom_storage WHERE key = ?",
    [key],
  );
  return rows.length > 0 ? JSON.parse(rows[0].value_json) : undefined;
}

/**
 * Upserts (or deletes when `undefined`) a key-value entry in `plugin_custom_storage`.
 *
 * @param db - SQLite executor.
 * @param key - Storage key.
 * @param value - Value to store, or `undefined` to delete.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function setPluginCustomStorageValue(
  db: ISqliteExecutor,
  key: string,
  value: PluginStorageValue,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction(async (tx) => {
    const rev = await beginSqliteRevision(tx, "pluginCustomStorage:set");
    onRevision?.(rev.storageRevision);
    if (value === undefined) {
      await tx.execute("DELETE FROM plugin_custom_storage WHERE key = ?", [key]);
      return;
    }
    await tx.execute(
      `INSERT INTO plugin_custom_storage (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      [key, JSON.stringify(value), Date.now()],
    );
  });
}

/**
 * Deletes a key from `plugin_custom_storage` (no-op if missing).
 *
 * @param db - SQLite executor.
 * @param key - Storage key.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function deletePluginCustomStorageValue(
  db: ISqliteExecutor,
  key: string,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction(async (tx) => {
    const rev = await beginSqliteRevision(tx, "pluginCustomStorage:delete");
    onRevision?.(rev.storageRevision);
    await tx.execute("DELETE FROM plugin_custom_storage WHERE key = ?", [key]);
  });
}

/**
 * Clears all entries from `plugin_custom_storage`.
 *
 * @param db - SQLite executor.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function clearPluginCustomStorage(
  db: ISqliteExecutor,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction(async (tx) => {
    const rev = await beginSqliteRevision(tx, "pluginCustomStorage:clear");
    onRevision?.(rev.storageRevision);
    await tx.execute("DELETE FROM plugin_custom_storage");
  });
}

// ── Cold Storage Domain ──────────────────────────────────────────────────

/**
 * Counts stored cold-storage archives.
 *
 * @param db - SQLite executor.
 * @returns Total archive count.
 */
export async function countColdStorage(db: ISqliteExecutor): Promise<number> {
  const rows = await queryRows(
    db,
    countRowSchema,
    "SELECT COUNT(*) AS count FROM cold_archives",
  );
  return Number(rows[0]?.count ?? 0);
}

/**
 * Lists lexically ordered cold-storage archive keys with pagination.
 *
 * @param db - SQLite executor.
 * @param options - Pagination offset and limit.
 * @returns Ordered archive UUIDs.
 */
export async function listColdStorageKeys(
  db: ISqliteExecutor,
  options: { offset: number; limit: number },
): Promise<string[]> {
  const { offset, limit } = normalizePagination(options);
  if (limit === 0) return [];
  const rows = await queryRows(
    db,
    idStringRowSchema,
    "SELECT id FROM cold_archives ORDER BY id ASC LIMIT ? OFFSET ?",
    [limit, offset],
  );
  return rows.map((r) => r.id);
}

/**
 * Reads a cold-storage archive payload by UUID key.
 *
 * @param db - SQLite executor.
 * @param key - Archive UUID key.
 * @returns Decoded payload, or `null` if not found.
 */
export async function getColdStorageItem(
  db: ISqliteExecutor,
  key: string,
): Promise<unknown | null> {
  const id = normalizeColdKey(key);
  const rows = await queryRows(
    db,
    payloadJsonRowSchema,
    "SELECT payload_json FROM cold_archives WHERE id = ?",
    [id],
  );
  return rows.length > 0 ? JSON.parse(rows[0].payload_json) : null;
}

/**
 * Upserts a cold-storage archive payload and indexes chat messages when present.
 *
 * @param db - SQLite executor.
 * @param key - Archive UUID key.
 * @param value - JSON-compatible archive payload.
 */
function coldMessageColumns(value: JsonObject, position: number) {
  return [
    typeof value.chatId === "string" ? value.chatId : `cold-${position}`,
    value.role === "user" ? "user" : "char",
    typeof value.data === "string" ? value.data : null,
    typeof value.time === "number" ? value.time : null,
    typeof value.name === "string" ? value.name : null,
  ];
}

function coldGenerationColumns(generation: JsonObject | null) {
  return [
    typeof generation?.model === "string" ? generation.model : null,
    typeof generation?.inputTokens === "number"
      ? generation.inputTokens
      : null,
    typeof generation?.outputTokens === "number"
      ? generation.outputTokens
      : null,
  ];
}

async function indexColdMessage(
  tx: ISqliteExecutor,
  archiveId: string,
  position: number,
  value: JsonObject,
): Promise<void> {
  const generation = parseJsonObject(objectProperty(value, "generationInfo"));
  await tx.execute(
    `INSERT INTO cold_messages (archive_id, position, message_id, role, content_text, sent_time, sender_name, model, input_tokens, output_tokens)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      archiveId,
      position,
      ...coldMessageColumns(value, position),
      ...coldGenerationColumns(generation),
    ],
  );
}

async function indexColdMessages(
  tx: ISqliteExecutor,
  archiveId: string,
  value: unknown,
): Promise<void> {
  const archive = parseJsonObject(value);
  const rawMessages = objectProperty(archive ?? {}, "message");
  if (!Array.isArray(rawMessages)) return;
  for (let index = 0; index < rawMessages.length; index++) {
    const message = parseJsonObject(rawMessages[index]);
    if (message) await indexColdMessage(tx, archiveId, index, message);
  }
}

export async function setColdStorageItem(
  db: ISqliteExecutor,
  key: string,
  value: unknown,
): Promise<void> {
  const id = normalizeColdKey(key);
  await db.transaction(async (tx) => {
    await beginSqliteRevision(tx, "coldStorage:set", "cold-storage");
    await tx.execute(
      `INSERT INTO cold_archives (id, payload_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at`,
      [id, JSON.stringify(value), Date.now()],
    );
    await tx.execute("DELETE FROM cold_messages WHERE archive_id = ?", [id]);
    await indexColdMessages(tx, id, value);
  });
}

/**
 * Deletes specified cold-storage archives and returns the number removed.
 *
 * @param db - SQLite executor.
 * @param keys - Archive UUID keys (duplicates counted once).
 * @returns Number of deleted archive rows.
 */
export async function deleteColdStorageItems(
  db: ISqliteExecutor,
  keys: readonly string[],
): Promise<number> {
  const unique = [...new Set(keys.map(normalizeColdKey))];
  if (unique.length === 0) return 0;
  return db.transaction(async (tx) => {
    await beginSqliteRevision(tx, "coldStorage:delete", "cold-storage");
    const placeholders = unique.map(() => "?").join(", ");
    const res = await tx.execute(
      `DELETE FROM cold_archives WHERE id IN (${placeholders})`,
      unique,
    );
    return res.changes;
  });
}

/**
 * Deletes all cold-storage archives except those listed in `retainedKeys`.
 *
 * @param db - SQLite executor.
 * @param retainedKeys - Archive UUID keys to preserve.
 * @returns Number of pruned archive rows.
 */
export async function pruneColdStorageItems(
  db: ISqliteExecutor,
  retainedKeys: readonly string[],
): Promise<number> {
  const unique = [...new Set(retainedKeys.map(normalizeColdKey))];
  return db.transaction(async (tx) => {
    await beginSqliteRevision(tx, "coldStorage:prune", "cold-storage");
    if (unique.length === 0) {
      const res = await tx.execute("DELETE FROM cold_archives");
      return res.changes;
    }
    const placeholders = unique.map(() => "?").join(", ");
    const res = await tx.execute(
      `DELETE FROM cold_archives WHERE id NOT IN (${placeholders})`,
      unique,
    );
    return res.changes;
  });
}
