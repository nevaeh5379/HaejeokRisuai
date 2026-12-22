//TODO Files requiring code review
const BLOCKED_PATCH_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

import type {
  customscript,
  loreBook,
  RisuPersona,
} from "../../../shared/protocol/domain/database.ts";
import type {
  LorebookFields,
  LorebookUpdate,
} from "../../../shared/protocol/domain/lorebook.ts";
import type {
  PersonaFields,
  PersonaUpdate,
} from "../../../shared/protocol/domain/persona.ts";
import type {
  PromptFields,
  PromptUpdate,
} from "../../../shared/protocol/domain/prompt.ts";
import type { SettingFields } from "../../../shared/protocol/domain/setting.ts";
import protocolSettings from "../../../shared/protocol/settings.ts";
import type { JsonObject, JsonValue } from "../../../shared/protocol/json.ts";
import { parseJsonObject, parseJsonValue } from "../../../shared/protocol/jsonValue.ts";
import { StoragePayloadError } from "../../common/storageErrors.ts";
import { isArrayValue } from "../../common/valueGuards.ts";
import {
  emptyTypedObject,
  projectFields,
  withProperty,
} from "../../common/fieldProjection.ts";
import {
  customScriptSchema,
  loreBookSchema,
  normalizedPersonaSchema,
} from "../../common/domainSchemas.ts";
import { promptFieldsBase } from "../../common/projectionBases.ts";
import { parseKnownSettingKeys } from "../../common/settingKeys.ts";
import { queryRows, type ISqliteExecutor } from "../adapters/executor.ts";
import { beginSqliteRevision, recordAuditEvent } from "./revision.ts";
import {
  keyRowSchema,
  keyValueJsonRowSchema,
  valueJsonRowSchema,
} from "./rowSchemas.ts";

const PROMPT_SETTING_KEYS = protocolSettings.PROMPT_SETTING_KEYS;

const ACTIVE_PERSONA_KEY = "activePersonaId";
const PERSONAS_KEY = "personas";
const LOREBOOK_KEY = "loreBook";
const GLOBAL_SCRIPT_KEY = "globalscript";

function normalizePagination(options: { offset: number; limit: number }): {
  offset: number;
  limit: number;
} {
  const offset = Math.floor(Number(options.offset));
  const limit = Math.floor(Number(options.limit));
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new StoragePayloadError("offset must be a non-negative integer");
  }
  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new StoragePayloadError("limit must be a non-negative integer");
  }
  return { offset, limit };
}

function assertValidIndex(position: number, length: number, label: string): void {
  if (!Number.isInteger(position) || position < 0 || position >= length) {
    throw new StoragePayloadError(
      `Invalid ${label} position: ${position} (length ${length})`,
    );
  }
}

/**
 * Reads a single root setting value from `settings`.
 *
 * @param db - SQLite executor.
 * @param key - Setting key.
 * @returns Decoded value, or `undefined` if absent.
 */
export async function readSetting(
  db: ISqliteExecutor,
  key: keyof SettingFields,
): Promise<JsonValue | undefined> {
  const rows = await queryRows(
    db,
    valueJsonRowSchema,
    "SELECT value_json FROM settings WHERE key = ?",
    [key],
  );
  if (rows.length === 0) return undefined;
  return parseJsonValue(JSON.parse(rows[0].value_json));
}

/**
 * Batch-reads requested root settings; absent keys are omitted from the returned record.
 *
 * @param db - SQLite executor.
 * @param keys - Setting keys to fetch.
 * @returns Partial record of found keys to their decoded values.
 */
export async function readSettingsMany(
  db: ISqliteExecutor,
  keys: readonly (keyof SettingFields)[],
): Promise<JsonObject> {
  const result: JsonObject = {};
  const unique = [...new Set(keys)];
  if (unique.length === 0) return result;

  const placeholders = unique.map(() => "?").join(", ");
  const rows = await queryRows(
    db,
    keyValueJsonRowSchema,
    `SELECT key, value_json FROM settings WHERE key IN (${placeholders})`,
    unique,
  );
  for (const row of rows) {
    result[row.key] = parseJsonValue(JSON.parse(row.value_json));
  }
  return result;
}

/**
 * Writes a single root setting inside an active transaction and records audit log.
 *
 * @param tx - Active transactional SQLite executor.
 * @param revisionId - Current audit revision ID.
 * @param key - Setting key.
 * @param value - Value to store, or `undefined` to delete.
 */
export async function writeSettingInTrx(
  tx: ISqliteExecutor,
  revisionId: number,
  key: string,
  value: unknown,
): Promise<void> {
  if (value === undefined) {
    await deleteSettingInTrx(tx, revisionId, key);
    return;
  }

  const prevRows = await tx.query(
    "SELECT * FROM settings WHERE key = ?",
    [key],
  );
  const now = Date.now();
  const valueJson = JSON.stringify(value);
  await tx.execute(
    `INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    [key, valueJson, now],
  );
  await recordAuditEvent(tx, {
    revisionId,
    tableName: "settings",
    operation: prevRows.length > 0 ? "UPDATE" : "INSERT",
    beforeRow: prevRows[0] ?? null,
    afterRow: { key, value_json: valueJson, updated_at: now },
  });
}

/**
 * Deletes a single root setting inside an active transaction and records audit log.
 *
 * @param tx - Active transactional SQLite executor.
 * @param revisionId - Current audit revision ID.
 * @param key - Setting key to delete.
 */
export async function deleteSettingInTrx(
  tx: ISqliteExecutor,
  revisionId: number,
  key: string,
): Promise<void> {
  const prevRows = await tx.query(
    "SELECT * FROM settings WHERE key = ?",
    [key],
  );
  if (prevRows.length === 0) return;
  await tx.execute("DELETE FROM settings WHERE key = ?", [key]);
  await recordAuditEvent(tx, {
    revisionId,
    tableName: "settings",
    operation: "DELETE",
    beforeRow: prevRows[0],
    afterRow: null,
  });
}

/**
 * Lists all persisted root setting keys ordered lexically.
 *
 * @param db - SQLite executor.
 * @returns Ordered list of setting keys.
 */
export async function listSettingKeys(
  db: ISqliteExecutor,
): Promise<Array<keyof SettingFields>> {
  const rows = await queryRows(
    db,
    keyRowSchema,
    "SELECT key FROM settings ORDER BY key ASC",
  );
  return parseKnownSettingKeys(rows.map((r) => r.key));
}

/**
 * Persists a root setting atomically with revision tracking.
 *
 * @param db - SQLite executor.
 * @param key - Setting key.
 * @param value - Value to store.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function setSetting<K extends keyof SettingFields>(
  db: ISqliteExecutor,
  key: K,
  value: SettingFields[K],
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction(async (tx) => {
    const rev = await beginSqliteRevision(tx, "setting:set");
    onRevision?.(rev.storageRevision);
    await writeSettingInTrx(tx, rev.revisionId, key, value);
  });
}

/**
 * Deletes a root setting atomically with revision tracking.
 *
 * @param db - SQLite executor.
 * @param key - Setting key.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function deleteSetting<K extends keyof SettingFields>(
  db: ISqliteExecutor,
  key: K,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction(async (tx) => {
    const rev = await beginSqliteRevision(tx, "setting:delete");
    onRevision?.(rev.storageRevision);
    await deleteSettingInTrx(tx, rev.revisionId, key);
  });
}

// ── Prompt Domain ────────────────────────────────────────────────────────

/**
 * Reads prompt-related root settings as a typed {@link PromptFields} object.
 *
 * @param db - SQLite executor.
 * @returns Current prompt settings.
 */
export async function readPromptSettings(
  db: ISqliteExecutor,
): Promise<PromptFields> {
  const values = await readSettingsMany(db, PROMPT_SETTING_KEYS);
  let result = emptyTypedObject(promptFieldsBase());
  for (const [key, value] of Object.entries(values)) {
    result = withProperty(result, key, value);
  }
  return result;
}

/**
 * Updates prompt-related root settings atomically.
 *
 * @param db - SQLite executor.
 * @param patch - Partial prompt settings to merge.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function updatePromptSettings(
  db: ISqliteExecutor,
  patch: PromptUpdate,
  onRevision?: (rev: number) => void,
): Promise<void> {
  const keys: Array<keyof PromptFields> = [];
  for (const key of PROMPT_SETTING_KEYS) {
    if (Object.hasOwn(patch, key)) keys.push(key);
  }
  if (keys.length === 0) return;

  await db.transaction(async (tx) => {
    const rev = await beginSqliteRevision(tx, "prompt:update");
    onRevision?.(rev.storageRevision);
    for (const key of keys) {
      await writeSettingInTrx(tx, rev.revisionId, key, patch[key]);
    }
  });
}

// ── Persona Domain ───────────────────────────────────────────────────────

type NormalizedPersona = RisuPersona & { id: string };

function normalizePersonas(raw: unknown): NormalizedPersona[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item, idx) => {
    const parsed = parseJsonObject(item);
    if (!parsed) return [];
    const id = parsed.id;
    const name = parsed.name;
    const personaPrompt = parsed.personaPrompt;
    const icon = parsed.icon;
    return [normalizedPersonaSchema.parse({
      ...parsed,
      id: typeof id === "string" && id.length > 0 ? id : `persona-${idx}`,
      name: typeof name === "string" ? name : "",
      personaPrompt:
        typeof personaPrompt === "string" ? personaPrompt : "",
      icon: typeof icon === "string" ? icon : "",
    })];
  });
}

/**
 * Checks persona existence and throws if missing.
 *
 * @param db - SQLite executor.
 * @param id - Persona ID.
 */
export async function assertPersonaExists(
  db: ISqliteExecutor,
  id: string,
): Promise<void> {
  const list = normalizePersonas(await readSetting(db, PERSONAS_KEY));
  if (!list.some((p) => p.id === id)) {
    throw new Error(`Persona not found: ${id}`);
  }
}

/**
 * Reads a full persona record by ID.
 *
 * @param db - SQLite executor.
 * @param id - Persona ID.
 * @returns Full persona fields including position.
 */
export async function readPersona(
  db: ISqliteExecutor,
  id: string,
): Promise<PersonaFields> {
  const list = normalizePersonas(await readSetting(db, PERSONAS_KEY));
  const idx = list.findIndex((p) => p.id === id);
  if (idx === -1) throw new Error(`Persona not found: ${id}`);
  return { ...list[idx], position: idx };
}

/**
 * Partially updates a persona atomically.
 *
 * @param db - SQLite executor.
 * @param id - Persona ID.
 * @param patch - Partial persona fields to merge.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function updatePersona(
  db: ISqliteExecutor,
  id: string,
  patch: PersonaUpdate,
  onRevision?: (rev: number) => void,
): Promise<void> {
  if (Object.keys(patch).length === 0) return;
  await db.transaction(async (tx) => {
    const list = normalizePersonas(await readSetting(tx, PERSONAS_KEY));
    const idx = list.findIndex((p) => p.id === id);
    if (idx === -1) throw new Error(`Persona not found: ${id}`);
    let next: NormalizedPersona = { ...list[idx] };
    for (const [key, value] of Object.entries(patch)) {
      if (BLOCKED_PATCH_KEYS.has(key) || key === "id" || key === "position") {
        continue;
      }
      const patchValue: unknown = value;
      if (patchValue === undefined) Reflect.deleteProperty(next, key);
      else next = withProperty(next, key, value);
    }
    next = withProperty(next, "id", id);
    list[idx] = next;

    const rev = await beginSqliteRevision(tx, "persona:update");
    onRevision?.(rev.storageRevision);
    await writeSettingInTrx(tx, rev.revisionId, PERSONAS_KEY, list);
  });
}

/**
 * Creates a new persona appended at the end and returns its generated ID.
 *
 * @param db - SQLite executor.
 * @param name - Display name.
 * @param onRevision - Optional callback invoked with the new storage revision.
 * @returns Generated persona ID.
 */
export async function createPersona(
  db: ISqliteExecutor,
  name: string,
  onRevision?: (rev: number) => void,
): Promise<string> {
  const id = crypto.randomUUID();
  await db.transaction(async (tx) => {
    const list = normalizePersonas(await readSetting(tx, PERSONAS_KEY));
    list.push({ id, name, personaPrompt: "", icon: "" });
    const rev = await beginSqliteRevision(tx, "persona:create");
    onRevision?.(rev.storageRevision);
    await writeSettingInTrx(tx, rev.revisionId, PERSONAS_KEY, list);
  });
  return id;
}

/**
 * Deletes a persona by ID and clears active selection if it referenced it.
 *
 * @param db - SQLite executor.
 * @param id - Persona ID.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function deletePersona(
  db: ISqliteExecutor,
  id: string,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction(async (tx) => {
    const list = normalizePersonas(await readSetting(tx, PERSONAS_KEY));
    const idx = list.findIndex((p) => p.id === id);
    if (idx === -1) throw new Error(`Persona not found: ${id}`);
    list.splice(idx, 1);

    const rev = await beginSqliteRevision(tx, "persona:delete");
    onRevision?.(rev.storageRevision);
    await writeSettingInTrx(tx, rev.revisionId, PERSONAS_KEY, list);
    if ((await readSetting(tx, ACTIVE_PERSONA_KEY)) === id) {
      await deleteSettingInTrx(tx, rev.revisionId, ACTIVE_PERSONA_KEY);
    }
  });
}

/**
 * Counts total stored personas.
 *
 * @param db - SQLite executor.
 * @returns Total persona count.
 */
export async function countPersonas(db: ISqliteExecutor): Promise<number> {
  return normalizePersonas(await readSetting(db, PERSONAS_KEY)).length;
}

/**
 * Lists paged personas ordered by position with requested fields projected.
 *
 * @param db - SQLite executor.
 * @param options - Pagination offset and limit.
 * @param keys - Additional `PersonaFields` keys to project.
 * @returns Paged persona list items.
 */
export async function listPersonas<K extends keyof PersonaFields = never>(
  db: ISqliteExecutor,
  options: { offset: number; limit: number },
  keys: readonly K[],
): Promise<Array<Pick<PersonaFields, K> & { id: string; position: number }>> {
  const { offset, limit } = normalizePagination(options);
  if (limit === 0) return [];
  const list = normalizePersonas(await readSetting(db, PERSONAS_KEY));
  return list.slice(offset, offset + limit).map((item, idx) => {
    const full: PersonaFields = { ...item, position: offset + idx };
    const projectKeys: Array<keyof PersonaFields> = [
      ...keys,
      "id",
      "position",
    ];
    return projectFields(full, projectKeys);
  });
}

/**
 * Moves a persona to a new zero-based position atomically.
 *
 * @param db - SQLite executor.
 * @param id - Persona ID.
 * @param position - Target zero-based position.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function movePersona(
  db: ISqliteExecutor,
  id: string,
  position: number,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction(async (tx) => {
    const list = normalizePersonas(await readSetting(tx, PERSONAS_KEY));
    const idx = list.findIndex((p) => p.id === id);
    if (idx === -1) throw new Error(`Persona not found: ${id}`);
    assertValidIndex(position, list.length, "persona");
    if (idx === position) return;
    const [moved] = list.splice(idx, 1);
    list.splice(position, 0, moved);

    const rev = await beginSqliteRevision(tx, "persona:move");
    onRevision?.(rev.storageRevision);
    await writeSettingInTrx(tx, rev.revisionId, PERSONAS_KEY, list);
  });
}

/**
 * Returns the currently selected active persona ID, or `null`.
 *
 * @param db - SQLite executor.
 * @returns Active persona ID, or `null`.
 */
export async function getActivePersonaId(
  db: ISqliteExecutor,
): Promise<string | null> {
  const values = await readSettingsMany(db, [
    ACTIVE_PERSONA_KEY,
    PERSONAS_KEY,
    "selectedPersona",
  ]);
  const list = normalizePersonas(values[PERSONAS_KEY]);
  const activeId = values[ACTIVE_PERSONA_KEY];
  if (typeof activeId === "string" && list.some((p) => p.id === activeId)) {
    return activeId;
  }
  const sel = values.selectedPersona;
  if (typeof sel === "number" && Number.isInteger(sel) && sel >= 0 && sel < list.length) {
    return list[sel].id;
  }
  return null;
}

/**
 * Persists the active persona ID atomically.
 *
 * @param db - SQLite executor.
 * @param id - Persona ID to activate.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function setActivePersonaId(
  db: ISqliteExecutor,
  id: string,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction(async (tx) => {
    const list = normalizePersonas(await readSetting(tx, PERSONAS_KEY));
    if (!list.some((p) => p.id === id)) throw new Error(`Persona not found: ${id}`);
    const rev = await beginSqliteRevision(tx, "persona:active");
    onRevision?.(rev.storageRevision);
    await writeSettingInTrx(tx, rev.revisionId, ACTIVE_PERSONA_KEY, id);
  });
}

// ── Global Lorebook Domain ───────────────────────────────────────────────

interface StoredLorebook {
  name: string;
  data: loreBook[];
}

function normalizeLorebooks(raw: unknown): StoredLorebook[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const parsed = parseJsonObject(item);
    if (!parsed) return [];
    const name = parsed.name;
    const data = parsed.data;
    return [{
      name: typeof name === "string" ? name : "",
      data: isArrayValue(data)
        ? loreBookSchema.array().parse(data)
        : [],
    }];
  });
}

/**
 * Counts global lorebooks.
 *
 * @param db - SQLite executor.
 * @returns Total global lorebook count.
 */
export async function countLorebooks(db: ISqliteExecutor): Promise<number> {
  return normalizeLorebooks(await readSetting(db, LOREBOOK_KEY)).length;
}

/**
 * Lists lightweight global lorebook headers ordered by position.
 *
 * @param db - SQLite executor.
 * @param options - Pagination offset and limit.
 * @returns Ordered lorebook headers.
 */
export async function listLorebooks(
  db: ISqliteExecutor,
  options: { offset: number; limit: number },
): Promise<Array<Pick<LorebookFields, "position" | "name">>> {
  const { offset, limit } = normalizePagination(options);
  if (limit === 0) return [];
  const books = normalizeLorebooks(await readSetting(db, LOREBOOK_KEY));
  return books.slice(offset, offset + limit).map((b, idx) => ({
    position: offset + idx,
    name: b.name,
  }));
}

/**
 * Reads a global lorebook and its entries by position.
 *
 * @param db - SQLite executor.
 * @param position - Zero-based position.
 * @returns Full lorebook record.
 */
export async function readLorebook(
  db: ISqliteExecutor,
  position: number,
): Promise<LorebookFields> {
  const books = normalizeLorebooks(await readSetting(db, LOREBOOK_KEY));
  assertValidIndex(position, books.length, "lorebook");
  return { position, name: books[position].name, data: books[position].data };
}

/**
 * Partially updates a global lorebook by position atomically.
 *
 * @param db - SQLite executor.
 * @param position - Zero-based position.
 * @param patch - Partial lorebook update.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function updateLorebook(
  db: ISqliteExecutor,
  position: number,
  patch: LorebookUpdate,
  onRevision?: (rev: number) => void,
): Promise<void> {
  if (Object.keys(patch).length === 0) return;
  await db.transaction(async (tx) => {
    const books = normalizeLorebooks(await readSetting(tx, LOREBOOK_KEY));
    assertValidIndex(position, books.length, "lorebook");
    books[position] = {
      name: patch.name !== undefined ? patch.name : books[position].name,
      data: patch.data !== undefined ? patch.data : books[position].data,
    };
    const rev = await beginSqliteRevision(tx, "lorebook:update");
    onRevision?.(rev.storageRevision);
    await writeSettingInTrx(tx, rev.revisionId, LOREBOOK_KEY, books);
  });
}

/**
 * Appends a new empty global lorebook and returns its position.
 *
 * @param db - SQLite executor.
 * @param name - Lorebook name.
 * @param onRevision - Optional callback invoked with the new storage revision.
 * @returns Zero-based position of the created lorebook.
 */
export async function createLorebook(
  db: ISqliteExecutor,
  name: string,
  onRevision?: (rev: number) => void,
): Promise<number> {
  return db.transaction(async (tx) => {
    const books = normalizeLorebooks(await readSetting(tx, LOREBOOK_KEY));
    const position = books.length;
    books.push({ name, data: [] });
    const rev = await beginSqliteRevision(tx, "lorebook:create");
    onRevision?.(rev.storageRevision);
    await writeSettingInTrx(tx, rev.revisionId, LOREBOOK_KEY, books);
    return position;
  });
}

/**
 * Deletes a global lorebook at `position` atomically.
 *
 * @param db - SQLite executor.
 * @param position - Zero-based position.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function deleteLorebook(
  db: ISqliteExecutor,
  position: number,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction(async (tx) => {
    const books = normalizeLorebooks(await readSetting(tx, LOREBOOK_KEY));
    assertValidIndex(position, books.length, "lorebook");
    books.splice(position, 1);
    const rev = await beginSqliteRevision(tx, "lorebook:delete");
    onRevision?.(rev.storageRevision);
    await writeSettingInTrx(tx, rev.revisionId, LOREBOOK_KEY, books);
  });
}

/**
 * Moves a global lorebook from `position` to `to` atomically.
 *
 * @param db - SQLite executor.
 * @param position - Current zero-based position.
 * @param to - Destination zero-based position.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function moveLorebook(
  db: ISqliteExecutor,
  position: number,
  to: number,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction(async (tx) => {
    const books = normalizeLorebooks(await readSetting(tx, LOREBOOK_KEY));
    assertValidIndex(position, books.length, "lorebook");
    assertValidIndex(to, books.length, "lorebook target");
    if (position === to) return;
    const [moved] = books.splice(position, 1);
    books.splice(to, 0, moved);
    const rev = await beginSqliteRevision(tx, "lorebook:move");
    onRevision?.(rev.storageRevision);
    await writeSettingInTrx(tx, rev.revisionId, LOREBOOK_KEY, books);
  });
}

// ── Global Regex Scripts Domain ──────────────────────────────────────────

function normalizeScripts(raw: unknown): customscript[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const parsed = parseJsonObject(item);
    return parsed ? [customScriptSchema.parse(parsed)] : [];
  });
}

/**
 * Counts global regex scripts.
 *
 * @param db - SQLite executor.
 * @returns Total global script count.
 */
export async function countScripts(db: ISqliteExecutor): Promise<number> {
  return normalizeScripts(await readSetting(db, GLOBAL_SCRIPT_KEY)).length;
}

/**
 * Lists lightweight global script metadata ordered by position.
 *
 * @param db - SQLite executor.
 * @param options - Pagination offset and limit.
 * @returns Ordered script metadata items.
 */
export async function listScripts(
  db: ISqliteExecutor,
  options: { offset: number; limit: number },
): Promise<
  Array<
    Pick<customscript, "comment" | "type" | "ableFlag"> & { position: number }
  >
> {
  const { offset, limit } = normalizePagination(options);
  if (limit === 0) return [];
  const scripts = normalizeScripts(await readSetting(db, GLOBAL_SCRIPT_KEY));
  return scripts.slice(offset, offset + limit).map((s, idx) => ({
    position: offset + idx,
    comment: s.comment,
    type: s.type,
    ...(s.ableFlag !== undefined ? { ableFlag: s.ableFlag } : {}),
  }));
}

/**
 * Reads a full global script by position.
 *
 * @param db - SQLite executor.
 * @param position - Zero-based position.
 * @returns Full custom script record.
 */
export async function readScript(
  db: ISqliteExecutor,
  position: number,
): Promise<customscript> {
  const scripts = normalizeScripts(await readSetting(db, GLOBAL_SCRIPT_KEY));
  assertValidIndex(position, scripts.length, "script");
  return scripts[position];
}

/**
 * Partially updates a global script by position atomically.
 *
 * @param db - SQLite executor.
 * @param position - Zero-based position.
 * @param patch - Partial script fields to merge.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function updateScript(
  db: ISqliteExecutor,
  position: number,
  patch: Partial<customscript>,
  onRevision?: (rev: number) => void,
): Promise<void> {
  if (Object.keys(patch).length === 0) return;
  await db.transaction(async (tx) => {
    const scripts = normalizeScripts(await readSetting(tx, GLOBAL_SCRIPT_KEY));
    assertValidIndex(position, scripts.length, "script");
    let next: customscript = { ...scripts[position] };
    for (const [key, value] of Object.entries(patch)) {
      if (BLOCKED_PATCH_KEYS.has(key)) continue;
      const patchValue: unknown = value;
      if (patchValue === undefined) Reflect.deleteProperty(next, key);
      else next = withProperty(next, key, value);
    }
    scripts[position] = next;
    const rev = await beginSqliteRevision(tx, "script:update");
    onRevision?.(rev.storageRevision);
    await writeSettingInTrx(tx, rev.revisionId, GLOBAL_SCRIPT_KEY, scripts);
  });
}

/**
 * Inserts a global script at `position` (or appends when omitted).
 *
 * @param db - SQLite executor.
 * @param value - Script record to insert.
 * @param position - Optional zero-based insertion index.
 * @param onRevision - Optional callback invoked with the new storage revision.
 * @returns Zero-based position where the script was inserted.
 */
export async function createScript(
  db: ISqliteExecutor,
  value: customscript,
  position?: number,
  onRevision?: (rev: number) => void,
): Promise<number> {
  return db.transaction(async (tx) => {
    const scripts = normalizeScripts(await readSetting(tx, GLOBAL_SCRIPT_KEY));
    const idx = position === undefined ? scripts.length : position;
    if (!Number.isInteger(idx) || idx < 0 || idx > scripts.length) {
      throw new StoragePayloadError(
        `Invalid script position: ${idx} (length ${scripts.length})`,
      );
    }
    scripts.splice(idx, 0, value);
    const rev = await beginSqliteRevision(tx, "script:create");
    onRevision?.(rev.storageRevision);
    await writeSettingInTrx(tx, rev.revisionId, GLOBAL_SCRIPT_KEY, scripts);
    return idx;
  });
}

/**
 * Deletes a global script at `position` atomically.
 *
 * @param db - SQLite executor.
 * @param position - Zero-based position.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function deleteScript(
  db: ISqliteExecutor,
  position: number,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction(async (tx) => {
    const scripts = normalizeScripts(await readSetting(tx, GLOBAL_SCRIPT_KEY));
    assertValidIndex(position, scripts.length, "script");
    scripts.splice(position, 1);
    const rev = await beginSqliteRevision(tx, "script:delete");
    onRevision?.(rev.storageRevision);
    await writeSettingInTrx(tx, rev.revisionId, GLOBAL_SCRIPT_KEY, scripts);
  });
}

/**
 * Moves a global script from `position` to `to` atomically.
 *
 * @param db - SQLite executor.
 * @param position - Current zero-based position.
 * @param to - Target zero-based position.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function moveScript(
  db: ISqliteExecutor,
  position: number,
  to: number,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction(async (tx) => {
    const scripts = normalizeScripts(await readSetting(tx, GLOBAL_SCRIPT_KEY));
    assertValidIndex(position, scripts.length, "script");
    assertValidIndex(to, scripts.length, "script target");
    if (position === to) return;
    const [moved] = scripts.splice(position, 1);
    scripts.splice(to, 0, moved);
    const rev = await beginSqliteRevision(tx, "script:move");
    onRevision?.(rev.storageRevision);
    await writeSettingInTrx(tx, rev.revisionId, GLOBAL_SCRIPT_KEY, scripts);
  });
}
