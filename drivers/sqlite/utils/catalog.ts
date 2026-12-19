//TODO Files requiring code review
import type {
  AuthorNoteFields,
  AuthorNoteUpdate,
} from "../../../shared/protocol/domain/authorNote.ts";
import type {
  ModuleFields,
  ModuleUpdate,
} from "../../../shared/protocol/domain/module.ts";
import type { PluginLoadOptions } from "../../../shared/protocol/domain/pluginStorage.ts";
import type {
  PluginMetadata,
  PluginScript,
  PluginStorageValue,
} from "../../../shared/protocol/domain/pluginTypes.ts";
import type {
  PresetFields,
  PresetUpdate,
} from "../../../shared/protocol/domain/preset.ts";
import {
  AuthorNoteError,
  hashAuthorNote,
  NO_AUTHOR_NOTE,
} from "../../../shared/protocol/src/authorNotes.ts";
import { StoragePayloadError } from "../../common/storageErrors.ts";
import type { ISqliteExecutor } from "../adapters/executor.ts";
import { beginSqliteRevision, recordAuditEvent } from "./revision.ts";
import { deleteSettingInTrx, readSetting, writeSettingInTrx } from "./setting.ts";

const ACTIVE_PRESET_KEY = "activeBotPresetId";
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizePagination(options: { offset: number; limit: number }): {
  offset: number;
  limit: number;
} {
  const offset = Math.floor(Number(options?.offset ?? 0));
  const limit = Math.floor(Number(options?.limit ?? 0));
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new StoragePayloadError("offset must be a non-negative integer");
  }
  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new StoragePayloadError("limit must be a non-negative integer");
  }
  return { offset, limit };
}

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
  const rows = await db.query<{ id: string }>(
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
  const rows = await db.query<{
    id: string;
    name: string;
    content: string;
    updated_at: number;
  }>("SELECT id, name, content, updated_at FROM global_author_notes WHERE id = ?", [
    id,
  ]);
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
  if (!patch || (patch.name === undefined && patch.content === undefined)) return;

  await db.transaction(async (tx) => {
    const rows = await tx.query<{
      id: string;
      name: string;
      content: string;
      content_hash: string;
      updated_at: number;
    }>("SELECT * FROM global_author_notes WHERE id = ?", [id]);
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
    await recordAuditEvent(tx, rev.revisionId, "global_author_notes", "UPDATE", prev, {
      id,
      name: nextName,
      content: nextContent,
      content_hash: nextHash,
      updated_at: now,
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
    await recordAuditEvent(tx, rev.revisionId, "global_author_notes", "INSERT", null, {
      id,
      name,
      content,
      content_hash: contentHash,
      updated_at: now,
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
    const rows = await tx.query<Record<string, unknown>>(
      "SELECT * FROM global_author_notes WHERE id = ?",
      [id],
    );
    if (rows.length === 0) throw new AuthorNoteError("missing", id);

    const rev = await beginSqliteRevision(tx, "authorNote:delete");
    onRevision?.(rev.storageRevision);
    await tx.execute("DELETE FROM global_author_notes WHERE id = ?", [id]);
    await recordAuditEvent(
      tx,
      rev.revisionId,
      "global_author_notes",
      "DELETE",
      rows[0],
      null,
    );
  });
}

/**
 * Counts global author notes (excluding the reserved sentinel row).
 *
 * @param db - SQLite executor.
 * @returns Number of user author notes.
 */
export async function countAuthorNotes(db: ISqliteExecutor): Promise<number> {
  const rows = await db.query<{ count: number }>(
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
  const rows = await db.query<{ id: string; name: string; updated_at: number }>(
    `SELECT id, name, updated_at FROM global_author_notes
     WHERE id != ?
     ORDER BY name ASC, id ASC
     LIMIT ? OFFSET ?`,
    [NO_AUTHOR_NOTE, limit, offset],
  );
  return rows.map((row) => {
    const out: Record<string, unknown> = { id: row.id };
    for (const k of keys) {
      if (k === "name") out.name = row.name;
      if (k === "updatedAt") out.updatedAt = Number(row.updated_at);
    }
    return out as Pick<AuthorNoteFields, K> & { id: string };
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
  const rows = await db.query<{ allow_script_write: number }>(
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

// ── Preset Domain ────────────────────────────────────────────────────────

/**
 * Checks preset existence and throws if missing.
 *
 * @param db - SQLite executor.
 * @param id - Preset ID.
 */
export async function assertPresetExists(
  db: ISqliteExecutor,
  id: string,
): Promise<void> {
  const rows = await db.query<{ preset_id: string }>(
    "SELECT preset_id FROM bot_presets WHERE preset_id = ?",
    [id],
  );
  if (rows.length === 0) throw new Error(`Preset not found: ${id}`);
}

/**
 * Reads only the requested fields of a preset by ID.
 *
 * @param db - SQLite executor.
 * @param id - Preset ID.
 * @param keys - Non-empty list of preset field names to project.
 * @returns Projected preset fields.
 */
export async function readPreset<K extends keyof PresetFields>(
  db: ISqliteExecutor,
  id: string,
  keys: readonly [K, ...K[]],
): Promise<Pick<PresetFields, K>> {
  const rows = await db.query<{
    preset_id: string;
    position: number;
    name: string;
    image: string;
    api_type: string;
    ai_model: string;
    data_json: string;
  }>("SELECT * FROM bot_presets WHERE preset_id = ?", [id]);
  if (rows.length === 0) throw new Error(`Preset not found: ${id}`);
  const row = rows[0];
  const data = JSON.parse(row.data_json) as Record<string, unknown>;
  const full: Record<string, unknown> = {
    ...data,
    id: row.preset_id,
    position: Number(row.position),
    name: row.name,
    image: row.image,
    apiType: row.api_type,
    aiModel: row.ai_model,
  };
  const out: Record<string, unknown> = {};
  for (const k of keys) out[k as string] = full[k as string];
  return out as Pick<PresetFields, K>;
}

/**
 * Partially updates a preset atomically.
 *
 * @param db - SQLite executor.
 * @param id - Preset ID.
 * @param patch - Partial preset fields to merge.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function updatePreset(
  db: ISqliteExecutor,
  id: string,
  patch: PresetUpdate,
  onRevision?: (rev: number) => void,
): Promise<void> {
  if (!patch || Object.keys(patch).length === 0) return;

  await db.transaction(async (tx) => {
    const rows = await tx.query<{
      preset_id: string;
      position: number;
      name: string;
      image: string;
      api_type: string;
      ai_model: string;
      data_json: string;
    }>("SELECT * FROM bot_presets WHERE preset_id = ?", [id]);
    if (rows.length === 0) throw new Error(`Preset not found: ${id}`);

    const prev = rows[0];
    const data = JSON.parse(prev.data_json) as Record<string, unknown>;
    for (const [k, v] of Object.entries(patch)) {
      if (k === "id" || k === "position") continue;
      if (v === undefined) delete data[k];
      else data[k] = v;
    }
    const serialized = JSON.stringify(data);
    const hash = await hashAuthorNote(serialized);
    const name = typeof data.name === "string" ? data.name : prev.name;
    const image = typeof data.image === "string" ? data.image : prev.image;
    const apiType =
      typeof data.apiType === "string" ? data.apiType : prev.api_type;
    const aiModel =
      typeof data.aiModel === "string" ? data.aiModel : prev.ai_model;
    const now = Date.now();

    const rev = await beginSqliteRevision(tx, "preset:update");
    onRevision?.(rev.storageRevision);
    await tx.execute(
      `UPDATE bot_presets
       SET name = ?, image = ?, api_type = ?, ai_model = ?, data_json = ?, content_hash = ?, updated_at = ?
       WHERE preset_id = ?`,
      [name, image, apiType, aiModel, serialized, hash, now, id],
    );
  });
}

/**
 * Creates a new preset appended at the end and returns its ID.
 *
 * @param db - SQLite executor.
 * @param name - Display name of the preset.
 * @param onRevision - Optional callback invoked with the new storage revision.
 * @returns Generated preset ID.
 */
export async function createPreset(
  db: ISqliteExecutor,
  name: string,
  onRevision?: (rev: number) => void,
): Promise<string> {
  const id = crypto.randomUUID();
  const data = { name, image: "", apiType: "", aiModel: "" };
  const serialized = JSON.stringify(data);
  const hash = await hashAuthorNote(serialized);

  await db.transaction(async (tx) => {
    const maxRows = await tx.query<{ maxPos: number | null }>(
      "SELECT MAX(position) AS maxPos FROM bot_presets",
    );
    const position = (maxRows[0]?.maxPos ?? -1) + 1;
    const rev = await beginSqliteRevision(tx, "preset:create");
    onRevision?.(rev.storageRevision);
    await tx.execute(
      `INSERT INTO bot_presets (preset_id, position, name, image, api_type, ai_model, data_json, content_hash, updated_at)
       VALUES (?, ?, ?, '', '', '', ?, ?, ?)`,
      [id, position, name, serialized, hash, Date.now()],
    );
  });

  return id;
}

/**
 * Deletes a preset by ID, compacts subsequent positions, and clears active selection if needed.
 *
 * @param db - SQLite executor.
 * @param id - Preset ID to delete.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function deletePreset(
  db: ISqliteExecutor,
  id: string,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction(async (tx) => {
    const rows = await tx.query<{ position: number }>(
      "SELECT position FROM bot_presets WHERE preset_id = ?",
      [id],
    );
    if (rows.length === 0) throw new Error(`Preset not found: ${id}`);
    const pos = Number(rows[0].position);

    const rev = await beginSqliteRevision(tx, "preset:delete");
    onRevision?.(rev.storageRevision);
    await tx.execute("DELETE FROM bot_presets WHERE preset_id = ?", [id]);
    await tx.execute(
      "UPDATE bot_presets SET position = position - 1 WHERE position > ?",
      [pos],
    );
    if ((await readSetting(tx, ACTIVE_PRESET_KEY)) === id) {
      await deleteSettingInTrx(tx, rev.revisionId, ACTIVE_PRESET_KEY);
    }
  });
}

/**
 * Counts stored bot presets.
 *
 * @param db - SQLite executor.
 * @returns Total preset count.
 */
export async function countPresets(db: ISqliteExecutor): Promise<number> {
  const rows = await db.query<{ count: number }>(
    "SELECT COUNT(*) AS count FROM bot_presets",
  );
  return Number(rows[0]?.count ?? 0);
}

/**
 * Lists paged presets ordered by position then ID.
 *
 * @param db - SQLite executor.
 * @param options - Pagination offset and limit.
 * @param keys - Optional additional preset fields to project.
 * @returns Paged preset items.
 */
export async function listPresets<K extends keyof PresetFields = never>(
  db: ISqliteExecutor,
  options: { offset: number; limit: number },
  keys: readonly K[],
): Promise<Array<Pick<PresetFields, K> & { id: string; position: number }>> {
  const { offset, limit } = normalizePagination(options);
  if (limit === 0) return [];
  const needsData = keys.some(
    (k) =>
      k !== "id" &&
      k !== "position" &&
      k !== "name" &&
      k !== "image" &&
      k !== "apiType" &&
      k !== "aiModel",
  );
  const cols = needsData
    ? "preset_id, position, name, image, api_type, ai_model, data_json"
    : "preset_id, position, name, image, api_type, ai_model";
  const rows = await db.query<{
    preset_id: string;
    position: number;
    name: string;
    image: string;
    api_type: string;
    ai_model: string;
    data_json?: string;
  }>(
    `SELECT ${cols} FROM bot_presets ORDER BY position ASC, preset_id ASC LIMIT ? OFFSET ?`,
    [limit, offset],
  );
  return rows.map((row) => {
    const data = row.data_json
      ? (JSON.parse(row.data_json) as Record<string, unknown>)
      : {};
    const full: Record<string, unknown> = {
      ...data,
      id: row.preset_id,
      position: Number(row.position),
      name: row.name,
      image: row.image,
      apiType: row.api_type,
      aiModel: row.ai_model,
    };
    const out: Record<string, unknown> = {
      id: row.preset_id,
      position: Number(row.position),
    };
    for (const k of keys) out[k as string] = full[k as string];
    return out as Pick<PresetFields, K> & { id: string; position: number };
  });
}

/**
 * Moves a preset to a new zero-based position atomically.
 *
 * @param db - SQLite executor.
 * @param id - Preset ID.
 * @param position - Target zero-based position.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function movePreset(
  db: ISqliteExecutor,
  id: string,
  position: number,
  onRevision?: (rev: number) => void,
): Promise<void> {
  if (!Number.isInteger(position) || position < 0) {
    throw new StoragePayloadError("position must be a non-negative integer");
  }
  await db.transaction(async (tx) => {
    const rows = await tx.query<{ preset_id: string; position: number }>(
      "SELECT preset_id, position FROM bot_presets ORDER BY position ASC, preset_id ASC",
    );
    const idx = rows.findIndex((r) => r.preset_id === id);
    if (idx === -1) throw new Error(`Preset not found: ${id}`);
    if (position >= rows.length) {
      throw new StoragePayloadError(
        `Invalid position: must not exceed ${rows.length - 1}`,
      );
    }
    if (idx === position) return;

    const ordered = rows.map((r) => r.preset_id);
    const [moved] = ordered.splice(idx, 1);
    ordered.splice(position, 0, moved);

    const rev = await beginSqliteRevision(tx, "preset:move");
    onRevision?.(rev.storageRevision);
    for (let i = 0; i < ordered.length; i++) {
      await tx.execute(
        "UPDATE bot_presets SET position = ? WHERE preset_id = ?",
        [i, ordered[i]],
      );
    }
  });
}

/**
 * Returns the active preset ID, or `null` if none is selected or it does not exist.
 *
 * @param db - SQLite executor.
 * @returns Active preset ID, or `null`.
 */
export async function getActivePresetId(
  db: ISqliteExecutor,
): Promise<string | null> {
  const active = await readSetting(db, ACTIVE_PRESET_KEY);
  if (typeof active !== "string" || !active) return null;
  const rows = await db.query<{ preset_id: string }>(
    "SELECT preset_id FROM bot_presets WHERE preset_id = ?",
    [active],
  );
  return rows[0]?.preset_id ?? null;
}

/**
 * Persists the active preset ID atomically.
 *
 * @param db - SQLite executor.
 * @param id - Preset ID to activate.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function setActivePresetId(
  db: ISqliteExecutor,
  id: string,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction(async (tx) => {
    await assertPresetExists(tx, id);
    const rev = await beginSqliteRevision(tx, "preset:active");
    onRevision?.(rev.storageRevision);
    await writeSettingInTrx(tx, rev.revisionId, ACTIVE_PRESET_KEY, id);
  });
}

// ── Module Domain ────────────────────────────────────────────────────────

/**
 * Checks module existence and throws if missing.
 *
 * @param db - SQLite executor.
 * @param id - Module ID.
 */
export async function assertModuleExists(
  db: ISqliteExecutor,
  id: string,
): Promise<void> {
  const rows = await db.query<{ module_id: string }>(
    "SELECT module_id FROM modules WHERE module_id = ?",
    [id],
  );
  if (rows.length === 0) throw new Error(`Module not found: ${id}`);
}

/**
 * Reads a full module record by ID.
 *
 * @param db - SQLite executor.
 * @param id - Module ID.
 * @returns Full module fields including position.
 */
export async function readModule(
  db: ISqliteExecutor,
  id: string,
): Promise<ModuleFields> {
  const rows = await db.query<{
    module_id: string;
    position: number;
    data_json: string;
  }>("SELECT module_id, position, data_json FROM modules WHERE module_id = ?", [
    id,
  ]);
  if (rows.length === 0) throw new Error(`Module not found: ${id}`);
  const raw = JSON.parse(rows[0].data_json) as Record<string, unknown>;
  return {
    ...(raw as unknown as ModuleFields),
    id: rows[0].module_id,
    position: Number(rows[0].position),
    name: typeof raw.name === "string" ? raw.name : "",
    description: typeof raw.description === "string" ? raw.description : "",
  };
}

/**
 * Batch-reads full module fields for multiple IDs in one SQLite query,
 * omitting missing IDs and preserving requested order.
 * 단일 SQLite 쿼리로 여러 ID의 전체 모듈 필드를 일괄 조회하며, 누락된 ID는 제외하고 요청 순서를 유지합니다.
 *
 * @param db - SQLite executor. SQLite 실행기입니다.
 * @param ids - Module IDs to read. 조회할 모듈 ID 목록입니다.
 * @returns Full module fields in requested order. 요청 순서대로 정렬된 전체 모듈 필드 목록입니다.
 */
export async function readManyModules(
  db: ISqliteExecutor,
  ids: readonly string[],
): Promise<ModuleFields[]> {
  const uniqueIds = [...new Set(ids.filter(Boolean))];
  if (uniqueIds.length === 0) return [];
  const placeholders = uniqueIds.map(() => "?").join(", ");
  const rows = await db.query<{
    module_id: string;
    position: number;
    data_json: string;
  }>(
    `SELECT module_id, position, data_json FROM modules WHERE module_id IN (${placeholders})`,
    uniqueIds,
  );
  const byId = new Map<string, ModuleFields>();
  for (const row of rows) {
    const raw = JSON.parse(row.data_json) as Record<string, unknown>;
    byId.set(row.module_id, {
      ...(raw as unknown as ModuleFields),
      id: row.module_id,
      position: Number(row.position),
      name: typeof raw.name === "string" ? raw.name : "",
      description: typeof raw.description === "string" ? raw.description : "",
    });
  }
  const result: ModuleFields[] = [];
  for (const id of uniqueIds) {
    const mod = byId.get(id);
    if (mod) result.push(mod);
  }
  return result;
}

/**
 * Partially updates a module atomically.
 *
 * @param db - SQLite executor.
 * @param id - Module ID.
 * @param patch - Partial module fields to merge.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function updateModule(
  db: ISqliteExecutor,
  id: string,
  patch: ModuleUpdate,
  onRevision?: (rev: number) => void,
): Promise<void> {
  if (!patch || Object.keys(patch).length === 0) return;
  await db.transaction(async (tx) => {
    const existing = await readModule(tx, id);
    const next: Record<string, unknown> = { ...existing };
    delete next.position;
    for (const [k, v] of Object.entries(patch)) {
      if (k === "id" || k === "position") continue;
      if (v === undefined) delete next[k];
      else next[k] = v;
    }
    next.id = id;
    const rev = await beginSqliteRevision(tx, "module:update");
    onRevision?.(rev.storageRevision);
    await tx.execute(
      "UPDATE modules SET name = ?, data_json = ?, updated_at = ? WHERE module_id = ?",
      [
        typeof next.name === "string" ? next.name : "",
        JSON.stringify(next),
        Date.now(),
        id,
      ],
    );
  });
}

/**
 * Creates a new module appended at the end and returns its ID.
 *
 * @param db - SQLite executor.
 * @param name - Display name.
 * @param onRevision - Optional callback invoked with the new storage revision.
 * @returns Generated module ID.
 */
export async function createModule(
  db: ISqliteExecutor,
  name: string,
  onRevision?: (rev: number) => void,
): Promise<string> {
  const id = crypto.randomUUID();
  const payload = {
    id,
    name,
    description: "",
    lorebook: [],
    regex: [],
    cjs: "",
    trigger: [],
  };
  await db.transaction(async (tx) => {
    const maxRows = await tx.query<{ maxPos: number | null }>(
      "SELECT MAX(position) AS maxPos FROM modules",
    );
    const pos = (maxRows[0]?.maxPos ?? -1) + 1;
    const rev = await beginSqliteRevision(tx, "module:create");
    onRevision?.(rev.storageRevision);
    await tx.execute(
      "INSERT INTO modules (module_id, position, name, data_json, updated_at) VALUES (?, ?, ?, ?, ?)",
      [id, pos, name, JSON.stringify(payload), Date.now()],
    );
  });
  return id;
}

/**
 * Deletes a module by ID and compacts subsequent positions atomically.
 *
 * @param db - SQLite executor.
 * @param id - Module ID.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function deleteModule(
  db: ISqliteExecutor,
  id: string,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction(async (tx) => {
    const rows = await tx.query<{ position: number }>(
      "SELECT position FROM modules WHERE module_id = ?",
      [id],
    );
    if (rows.length === 0) throw new Error(`Module not found: ${id}`);
    const pos = Number(rows[0].position);
    const rev = await beginSqliteRevision(tx, "module:delete");
    onRevision?.(rev.storageRevision);
    await tx.execute("DELETE FROM modules WHERE module_id = ?", [id]);
    await tx.execute(
      "UPDATE modules SET position = position - 1 WHERE position > ?",
      [pos],
    );
  });
}

/**
 * Counts stored modules.
 *
 * @param db - SQLite executor.
 * @returns Total module count.
 */
export async function countModules(db: ISqliteExecutor): Promise<number> {
  const rows = await db.query<{ count: number }>(
    "SELECT COUNT(*) AS count FROM modules",
  );
  return Number(rows[0]?.count ?? 0);
}

/**
 * Lists paged modules ordered by position then ID; avoids loading `data_json` when only `id`/`position`/`name` are requested.
 *
 * @param db - SQLite executor.
 * @param options - Pagination offset and limit.
 * @param keys - Optional additional `ModuleFields` keys to project.
 * @returns Paged module list items.
 */
export async function listModules<K extends keyof ModuleFields = never>(
  db: ISqliteExecutor,
  options: { offset: number; limit: number },
  keys: readonly K[],
): Promise<Array<Pick<ModuleFields, K> & { id: string; position: number }>> {
  const { offset, limit } = normalizePagination(options);
  if (limit === 0) return [];
  const needsData = keys.some(
    (k) => k !== "id" && k !== "position" && k !== "name",
  );
  const cols = needsData
    ? "module_id, position, name, data_json"
    : "module_id, position, name";
  const rows = await db.query<{
    module_id: string;
    position: number;
    name: string;
    data_json?: string;
  }>(
    `SELECT ${cols} FROM modules ORDER BY position ASC, module_id ASC LIMIT ? OFFSET ?`,
    [limit, offset],
  );
  return rows.map((r) => {
    const data = r.data_json
      ? (JSON.parse(r.data_json) as Record<string, unknown>)
      : {};
    const full: Record<string, unknown> = {
      ...data,
      id: r.module_id,
      position: Number(r.position),
      name: r.name,
      description:
        typeof data.description === "string" ? data.description : "",
    };
    const out: Record<string, unknown> = {
      id: r.module_id,
      position: Number(r.position),
    };
    for (const k of keys) out[k as string] = full[k as string];
    return out as Pick<ModuleFields, K> & { id: string; position: number };
  });
}

/**
 * Moves a module to a new zero-based position atomically.
 *
 * @param db - SQLite executor.
 * @param id - Module ID.
 * @param position - Target zero-based position.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function moveModule(
  db: ISqliteExecutor,
  id: string,
  position: number,
  onRevision?: (rev: number) => void,
): Promise<void> {
  if (!Number.isInteger(position) || position < 0) {
    throw new StoragePayloadError("position must be a non-negative integer");
  }
  await db.transaction(async (tx) => {
    const rows = await tx.query<{ module_id: string }>(
      "SELECT module_id FROM modules ORDER BY position ASC, module_id ASC",
    );
    const idx = rows.findIndex((r) => r.module_id === id);
    if (idx === -1) throw new Error(`Module not found: ${id}`);
    if (position >= rows.length) {
      throw new StoragePayloadError(
        `Invalid position: must not exceed ${rows.length - 1}`,
      );
    }
    if (idx === position) return;
    const ordered = rows.map((r) => r.module_id);
    const [moved] = ordered.splice(idx, 1);
    ordered.splice(position, 0, moved);
    const rev = await beginSqliteRevision(tx, "module:move");
    onRevision?.(rev.storageRevision);
    for (let i = 0; i < ordered.length; i++) {
      await tx.execute("UPDATE modules SET position = ? WHERE module_id = ?", [
        i,
        ordered[i],
      ]);
    }
  });
}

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
  const rows = await db.query<{ plugin_id: string; script: string }>(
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
  const extra = JSON.parse(row.data_json) as Record<string, unknown>;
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
      ? { version: row.api_version as PluginMetadata["version"] }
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
  const rows = await db.query<Parameters<typeof rowToPluginMetadata>[0]>(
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
  const rows = await db.query<Parameters<typeof rowToPluginMetadata>[0]>(sql);
  return rows.map(rowToPluginMetadata);
}

/**
 * Upserts one or more plugin metadata records atomically.
 *
 * @param db - SQLite executor.
 * @param plugins - Plugin metadata records.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function upsertPlugins(
  db: ISqliteExecutor,
  plugins: readonly PluginMetadata[],
  onRevision?: (rev: number) => void,
): Promise<void> {
  if (plugins.length === 0) return;
  await db.transaction(async (tx) => {
    const rev = await beginSqliteRevision(tx, "plugin:upsert");
    onRevision?.(rev.storageRevision);
    const existing = await tx.query<{ plugin_id: string; position: number }>(
      "SELECT plugin_id, position FROM plugins",
    );
    const posById = new Map(existing.map((r) => [r.plugin_id, Number(r.position)]));
    let maxPos = existing.reduce((m, r) => Math.max(m, Number(r.position)), -1);
    const now = Date.now();

    for (const p of plugins) {
      let pos = posById.get(p.id);
      if (pos === undefined) {
        pos =
          Number.isInteger(p.position) && p.position >= 0
            ? p.position
            : ++maxPos;
        maxPos = Math.max(maxPos, pos);
        posById.set(p.id, pos);
      }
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
          JSON.stringify({
            arguments: p.arguments ?? {},
            realArg: p.realArg ?? {},
            customLink: p.customLink ?? [],
            argMeta: p.argMeta ?? {},
            ...(p.allowedIPC ? { allowedIPC: p.allowedIPC } : {}),
          }),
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
    const remaining = await tx.query<{ plugin_id: string }>(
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
    const existing = await tx.query<{ plugin_id: string }>(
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
  const rows = await db.query<{ count: number }>(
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
  const rows = await db.query<{ key: string }>(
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
  const rows = await db.query<{ value_json: string }>(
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
  const rows = await db.query<{ count: number }>(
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
  const rows = await db.query<{ id: string }>(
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
  const rows = await db.query<{ payload_json: string }>(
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

    if (
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Array.isArray((value as Record<string, unknown>).message)
    ) {
      const messages = (value as Record<string, unknown>).message as unknown[];
      for (let i = 0; i < messages.length; i++) {
        const msg = messages[i] as Record<string, unknown>;
        if (!msg || typeof msg !== "object") continue;
        const gen = msg.generationInfo as Record<string, unknown> | undefined;
        await tx.execute(
          `INSERT INTO cold_messages (archive_id, position, message_id, role, content_text, sent_time, sender_name, model, input_tokens, output_tokens)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            i,
            typeof msg.chatId === "string" ? msg.chatId : `cold-${i}`,
            msg.role === "user" ? "user" : "char",
            typeof msg.data === "string" ? msg.data : null,
            typeof msg.time === "number" ? msg.time : null,
            typeof msg.name === "string" ? msg.name : null,
            typeof gen?.model === "string" ? gen.model : null,
            typeof gen?.inputTokens === "number" ? gen.inputTokens : null,
            typeof gen?.outputTokens === "number" ? gen.outputTokens : null,
          ],
        );
      }
    }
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
