//TODO Files requiring code review
import { randomUUID } from "node:crypto";
import { sql, type Kysely, type Transaction } from "kysely";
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
import {
  createSettingColumnMappers,
  PROMPT_SETTING_KEYS,
} from "../../common/sqlStorageCommon.ts";
import { PostgresPayloadError } from "../../common/storageErrors.ts";
import { canUseText } from "../jsonCodec.ts";
import {
  projectSettings,
  SETTING_RELATION_DEFINITIONS,
} from "../settingRelations.ts";
import { rebuildSettings, splitSetting } from "../settingsCodec.ts";
import type { JsonObject, JsonValue } from "../../../shared/protocol/json.ts";
import type { PostgresDatabase } from "../type.ts";
import { beginRevision, lockStorageRevision } from "./revision.ts";

type DbOrTrx = Kysely<PostgresDatabase> | Transaction<PostgresDatabase>;

const ACTIVE_PERSONA_SETTING_KEY = "activePersonaId";
const PERSONAS_SETTING_KEY = "personas";
const LOREBOOK_SETTING_KEY = "loreBook";
const GLOBAL_SCRIPT_SETTING_KEY = "globalscript";

const PROMPT_KEY_SET = new Set<string>(PROMPT_SETTING_KEYS);
const {
  mapSettingValueToColumns,
  mapColumnsToSettingValue: scalarSettingValue,
} = createSettingColumnMappers({
  encodeBool: (value) => value,
  decodeBool: (value) => Boolean(value),
});

function normalizePagination(options: { offset: number; limit: number }): {
  offset: number;
  limit: number;
} {
  const offset = Math.floor(Number(options?.offset ?? 0));
  const limit = Math.floor(Number(options?.limit ?? 0));
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new PostgresPayloadError("offset must be a non-negative integer");
  }
  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new PostgresPayloadError("limit must be a non-negative integer");
  }
  return { offset, limit };
}

function quoteTable(name: string): string {
  return name
    .split(".")
    .map((part) => `"${part}"`)
    .join(".");
}

interface SettingRelationDef {
  table: string;
  settingKeys: string[];
  columns: string[];
  types: string[];
}

/**
 * Reads a single root setting value inside a database or transaction handle.
 *
 * @param db - Database or transaction handle.
 * @param key - Root setting key.
 * @returns Stored value, or `undefined` if the key does not exist.
 */
export async function readSettingInTrx<K extends keyof SettingFields>(
  db: DbOrTrx,
  key: K,
): Promise<SettingFields[K] | undefined> {
  const values = await readSettingsManyInTrx(db, [key]);
  return values[key];
}

/**
 * Batch-reads requested root settings; absent keys are omitted from the returned record.
 *
 * @param db - Database or transaction handle.
 * @param keys - Setting keys to read.
 * @returns Partial record of found setting keys to their decoded values.
 */
export async function readSettingsManyInTrx<K extends keyof SettingFields>(
  db: DbOrTrx,
  keys: readonly K[],
): Promise<Partial<Pick<SettingFields, K>>> {
  const result: JsonObject = {};
  const uniqueKeys = [...new Set(keys)];
  if (uniqueKeys.length === 0) return result as Partial<Pick<SettingFields, K>>;

  const settingsRows = await db
    .selectFrom("system.settings")
    .select(["key", "text_val", "num_val", "bool_val"])
    .where("key", "in", uniqueKeys)
    .orderBy("key", "asc")
    .execute();

  if (settingsRows.length === 0)
    return result as Partial<Pick<SettingFields, K>>;

  const complexKeys: K[] = [];
  for (const row of settingsRows) {
    const key = row.key as K;
    if (
      row.text_val !== null ||
      row.num_val !== null ||
      row.bool_val !== null
    ) {
      result[row.key] = scalarSettingValue(row) as JsonValue;
    } else {
      complexKeys.push(key);
    }
  }

  if (complexKeys.length > 0) {
    const valueRows = await db
      .selectFrom("system.setting_values")
      .selectAll()
      .where("setting_key", "in", complexKeys)
      .orderBy("setting_key", "asc")
      .orderBy("node_id", "asc")
      .execute();

    const valueKeys = new Set(valueRows.map((r) => r.setting_key));
    const keysWithValues = complexKeys.filter((k) => valueKeys.has(k));
    if (keysWithValues.length > 0) {
      const rebuilt = rebuildSettings(
        keysWithValues.map((key) => ({ key })),
        valueRows as unknown as Parameters<typeof rebuildSettings>[1],
      );
      for (const k of keysWithValues) {
        result[String(k)] = rebuilt[k];
      }
    }
    for (const k of complexKeys) {
      if (!(String(k) in result)) {
        result[String(k)] = null;
      }
    }
  }

  return result as Partial<Pick<SettingFields, K>>;
}

/**
 * Writes a single root setting value and updates its value tree and relational projections.
 *
 * @param trx - Active database transaction.
 * @param key - Root setting key.
 * @param value - Value to persist, or `undefined` to delete the key.
 */
export async function writeSettingInTrx<K extends keyof SettingFields>(
  trx: Transaction<PostgresDatabase>,
  key: K,
  value: SettingFields[K] | undefined,
): Promise<void> {
  if (value === undefined) {
    await deleteSettingInTrx(trx, key);
    return;
  }

  const mapped =
    typeof value === "string" && !canUseText(value)
      ? { text_val: null, num_val: null, bool_val: null }
      : mapSettingValueToColumns(value);
  const boolVal =
    typeof mapped.bool_val === "boolean" ? mapped.bool_val : null;
  const isScalar =
    mapped.text_val !== null || mapped.num_val !== null || boolVal !== null;

  await trx
    .insertInto("system.settings")
    .values({
      key,
      text_val: mapped.text_val,
      num_val: mapped.num_val,
      bool_val: boolVal,
      updated_at: sql`now()`,
    })
    .onConflict((oc) =>
      oc.column("key").doUpdateSet({
        text_val: mapped.text_val,
        num_val: mapped.num_val,
        bool_val: boolVal,
        updated_at: sql`now()`,
      }),
    )
    .execute();

  await trx
    .deleteFrom("system.setting_values")
    .where("setting_key", "=", key)
    .execute();

  if (!isScalar) {
    const splitRows = splitSetting(key, value).values;
    const batchSize = 500;
    for (let i = 0; i < splitRows.length; i += batchSize) {
      const chunk = splitRows.slice(i, i + batchSize);
      await trx.insertInto("system.setting_values").values(chunk).execute();
    }
  }

  const defs = SETTING_RELATION_DEFINITIONS as SettingRelationDef[];
  const matchingDefs = defs.filter((d) => d.settingKeys.includes(key));
  if (matchingDefs.length > 0) {
    const projected = projectSettings([{ key, value }]) as Record<
      string,
      JsonObject[]
    >;
    for (let i = matchingDefs.length - 1; i >= 0; i--) {
      const def = matchingDefs[i];
      await sql`DELETE FROM ${sql.raw(quoteTable(def.table))} WHERE setting_key = ${key}`.execute(
        trx,
      );
    }
    for (const def of matchingDefs) {
      const rows = projected[def.table] ?? [];
      if (rows.length === 0) continue;
      const colList = sql.raw(def.columns.map((c) => `"${c}"`).join(", "));
      const batchSize = Math.max(1, Math.floor(10000 / def.columns.length));
      for (let start = 0; start < rows.length; start += batchSize) {
        const batch = rows.slice(start, start + batchSize);
        const valueTuples = batch.map(
          (row) =>
            sql`(${sql.join(
              def.columns.map(
                (col, idx) => sql`${row[col] ?? null}::${sql.raw(def.types[idx])}`,
              ),
              sql`, `,
            )})`,
        );
        await sql`
          INSERT INTO ${sql.raw(quoteTable(def.table))} (${colList})
          VALUES ${sql.join(valueTuples, sql`, `)}
        `.execute(trx);
      }
    }
  }
}

/**
 * Deletes a single root setting key (cascading value trees and relational projections).
 *
 * @param trx - Active database transaction.
 * @param key - Root setting key to delete.
 */
export async function deleteSettingInTrx<K extends keyof SettingFields>(
  trx: Transaction<PostgresDatabase>,
  key: K,
): Promise<void> {
  await trx.deleteFrom("system.settings").where("key", "=", key).execute();
}

/**
 * Lists all persisted root setting keys ordered lexically.
 *
 * @param db - Database or transaction handle.
 * @returns Lexically ordered setting keys.
 */
export async function listSettingKeys(
  db: DbOrTrx,
): Promise<Array<keyof SettingFields>> {
  const rows = await db
    .selectFrom("system.settings")
    .select("key")
    .orderBy("key", "asc")
    .execute();
  return rows.map((r) => r.key as keyof SettingFields);
}

/**
 * Persists a single setting atomically with revision tracking.
 *
 * @param db - Kysely database instance.
 * @param key - Root setting key.
 * @param value - Value to persist.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function setSetting<K extends keyof SettingFields>(
  db: Kysely<PostgresDatabase>,
  key: K,
  value: SettingFields[K],
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const rev = await beginRevision(trx, "setting:set");
    onRevision?.(rev);
    await writeSettingInTrx(trx, key, value);
  });
}

/**
 * Deletes a single setting atomically with revision tracking.
 *
 * @param db - Kysely database instance.
 * @param key - Root setting key to delete.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function deleteSetting<K extends keyof SettingFields>(
  db: Kysely<PostgresDatabase>,
  key: K,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const rev = await beginRevision(trx, "setting:delete");
    onRevision?.(rev);
    await deleteSettingInTrx(trx, key);
  });
}

// ── Prompt Domain ────────────────────────────────────────────────────────

/**
 * Reads prompt-related root settings as a typed `PromptFields` object.
 *
 * @param db - Database or transaction handle.
 * @returns Current prompt settings.
 */
export async function readPromptSettings(
  db: DbOrTrx,
): Promise<PromptFields> {
  const values = await readSettingsManyInTrx(db, PROMPT_SETTING_KEYS);
  const result: { [P in keyof PromptFields]?: unknown } = {};
  for (const key of PROMPT_SETTING_KEYS) {
    if (values[key] !== undefined) {
      result[key] = values[key];
    }
  }
  return result as unknown as PromptFields;
}

/**
 * Updates prompt-related root settings atomically.
 *
 * @param db - Kysely database instance.
 * @param patch - Partial prompt settings to update.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function updatePromptSettings(
  db: Kysely<PostgresDatabase>,
  patch: PromptUpdate,
  onRevision?: (rev: number) => void,
): Promise<void> {
  if (!patch) return;
  const keys = (Object.keys(patch) as Array<keyof PromptFields>).filter(
    (key) => PROMPT_KEY_SET.has(key) && patch[key] !== undefined,
  );
  if (keys.length === 0) return;

  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const rev = await beginRevision(trx, "prompt:update");
    onRevision?.(rev);
    for (const key of keys) {
      await writeSettingInTrx(trx, key, patch[key]);
    }
  });
}

// ── Persona Domain ───────────────────────────────────────────────────────

function normalizePersonaList(raw: unknown): RisuPersona[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is RisuPersona => item !== null && typeof item === "object")
    .map((item, idx) => ({
      ...item,
      id: typeof item.id === "string" && item.id.length > 0 ? item.id : `persona-${idx}`,
      name: typeof item.name === "string" ? item.name : "",
      personaPrompt: typeof item.personaPrompt === "string" ? item.personaPrompt : "",
      icon: typeof item.icon === "string" ? item.icon : "",
    }));
}

function toPersonaFields(item: RisuPersona, position: number): PersonaFields {
  return {
    ...item,
    id: item.id!,
    position,
  };
}

/**
 * Checks persona existence and throws if missing.
 *
 * @param db - Database or transaction handle.
 * @param id - Persona ID.
 */
export async function assertPersonaExists(
  db: DbOrTrx,
  id: string,
): Promise<void> {
  const personas = normalizePersonaList(
    await readSettingInTrx(db, PERSONAS_SETTING_KEY),
  );
  if (!personas.some((p) => p.id === id)) {
    throw new Error(`Persona not found: ${id}`);
  }
}

/**
 * Reads a full persona record by ID.
 *
 * @param db - Database or transaction handle.
 * @param id - Persona ID.
 * @returns Persona fields including position.
 */
export async function readPersona(
  db: DbOrTrx,
  id: string,
): Promise<PersonaFields> {
  const personas = normalizePersonaList(
    await readSettingInTrx(db, PERSONAS_SETTING_KEY),
  );
  const idx = personas.findIndex((p) => p.id === id);
  if (idx === -1) {
    throw new Error(`Persona not found: ${id}`);
  }
  return toPersonaFields(personas[idx], idx);
}

/**
 * Partially updates a persona atomically.
 *
 * @param db - Kysely database instance.
 * @param id - Persona ID.
 * @param patch - Partial persona fields to merge.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function updatePersona(
  db: Kysely<PostgresDatabase>,
  id: string,
  patch: PersonaUpdate,
  onRevision?: (rev: number) => void,
): Promise<void> {
  if (!patch || Object.keys(patch).length === 0) return;

  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const personas = normalizePersonaList(
      await readSettingInTrx(trx, PERSONAS_SETTING_KEY),
    );
    const idx = personas.findIndex((p) => p.id === id);
    if (idx === -1) {
      throw new Error(`Persona not found: ${id}`);
    }

    const updated: JsonObject = Object.assign({} as JsonObject, personas[idx]);
    for (const [key, value] of Object.entries(patch)) {
      if (key === "id" || key === "position") continue;
      if (value === undefined) {
        delete updated[key];
      } else {
        updated[key] = value as JsonValue;
      }
    }
    updated.id = id;
    personas[idx] = updated as unknown as RisuPersona;

    const rev = await beginRevision(trx, "persona:update");
    onRevision?.(rev);
    await writeSettingInTrx(trx, PERSONAS_SETTING_KEY, personas);
  });
}

/**
 * Creates a new persona appended at the end and returns its ID.
 *
 * @param db - Kysely database instance.
 * @param name - Display name of the new persona.
 * @param onRevision - Optional callback invoked with the new storage revision.
 * @returns Generated persona ID.
 */
export async function createPersona(
  db: Kysely<PostgresDatabase>,
  name: string,
  onRevision?: (rev: number) => void,
): Promise<string> {
  if (typeof name !== "string") {
    throw new PostgresPayloadError("Persona name must be a string");
  }
  const id = randomUUID();

  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const personas = normalizePersonaList(
      await readSettingInTrx(trx, PERSONAS_SETTING_KEY),
    );
    personas.push({
      id,
      name,
      personaPrompt: "",
      icon: "",
    });

    const rev = await beginRevision(trx, "persona:create");
    onRevision?.(rev);
    await writeSettingInTrx(trx, PERSONAS_SETTING_KEY, personas);
  });

  return id;
}

/**
 * Deletes a persona by ID and clears active selection if it pointed to it.
 *
 * @param db - Kysely database instance.
 * @param id - Persona ID to delete.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function deletePersona(
  db: Kysely<PostgresDatabase>,
  id: string,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const personas = normalizePersonaList(
      await readSettingInTrx(trx, PERSONAS_SETTING_KEY),
    );
    const idx = personas.findIndex((p) => p.id === id);
    if (idx === -1) {
      throw new Error(`Persona not found: ${id}`);
    }
    personas.splice(idx, 1);

    const rev = await beginRevision(trx, "persona:delete");
    onRevision?.(rev);
    await writeSettingInTrx(trx, PERSONAS_SETTING_KEY, personas);

    const activeId = await readSettingInTrx(trx, ACTIVE_PERSONA_SETTING_KEY);
    if (activeId === id) {
      await deleteSettingInTrx(trx, ACTIVE_PERSONA_SETTING_KEY);
    }
  });
}

/**
 * Counts stored personas.
 *
 * @param db - Database or transaction handle.
 * @returns Total number of personas.
 */
export async function countPersonas(db: DbOrTrx): Promise<number> {
  const personas = normalizePersonaList(
    await readSettingInTrx(db, PERSONAS_SETTING_KEY),
  );
  return personas.length;
}

/**
 * Lists paged personas ordered by position with requested fields projected.
 *
 * @param db - Database or transaction handle.
 * @param options - Pagination offset and limit.
 * @param keys - Optional additional `PersonaFields` keys to project.
 * @returns Paged persona list items.
 */
export async function listPersonas<K extends keyof PersonaFields = never>(
  db: DbOrTrx,
  options: { offset: number; limit: number },
  keys: readonly K[],
): Promise<Array<Pick<PersonaFields, K> & { id: string; position: number }>> {
  const { offset, limit } = normalizePagination(options);
  if (limit === 0) return [];

  const personas = normalizePersonaList(
    await readSettingInTrx(db, PERSONAS_SETTING_KEY),
  );
  const slice = personas.slice(offset, offset + limit);

  return slice.map((item, idx) => {
    const full = toPersonaFields(item, offset + idx);
    const out: JsonObject = {
      id: full.id,
      position: full.position,
    };
    for (const k of keys) {
      out[k as string] = full[k] as JsonValue;
    }
    return out as Pick<PersonaFields, K> & { id: string; position: number };
  });
}

/**
 * Moves a persona to a new position atomically.
 *
 * @param db - Kysely database instance.
 * @param id - Persona ID to move.
 * @param position - Zero-based destination position.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function movePersona(
  db: Kysely<PostgresDatabase>,
  id: string,
  position: number,
  onRevision?: (rev: number) => void,
): Promise<void> {
  if (!Number.isInteger(position) || position < 0) {
    throw new PostgresPayloadError(
      "Invalid position: must be a non-negative integer",
    );
  }

  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const personas = normalizePersonaList(
      await readSettingInTrx(trx, PERSONAS_SETTING_KEY),
    );
    const currentIdx = personas.findIndex((p) => p.id === id);
    if (currentIdx === -1) {
      throw new Error(`Persona not found: ${id}`);
    }
    if (position >= personas.length) {
      throw new PostgresPayloadError(
        `Invalid position: must not exceed ${personas.length - 1}`,
      );
    }
    if (position === currentIdx) return;

    const [moved] = personas.splice(currentIdx, 1);
    personas.splice(position, 0, moved);

    const rev = await beginRevision(trx, "persona:move");
    onRevision?.(rev);
    await writeSettingInTrx(trx, PERSONAS_SETTING_KEY, personas);
  });
}

/**
 * Returns the active persona ID, or `null` if none is selected or it no longer exists.
 *
 * @param db - Database or transaction handle.
 * @returns Active persona ID, or `null`.
 */
export async function getActivePersonaId(
  db: DbOrTrx,
): Promise<string | null> {
  const settings = await readSettingsManyInTrx(db, [
    ACTIVE_PERSONA_SETTING_KEY,
    PERSONAS_SETTING_KEY,
    "selectedPersona",
  ]);
  const personas = normalizePersonaList(settings[PERSONAS_SETTING_KEY]);
  const activeId = settings[ACTIVE_PERSONA_SETTING_KEY];
  if (typeof activeId === "string" && personas.some((p) => p.id === activeId)) {
    return activeId;
  }
  const selectedIndex = settings.selectedPersona;
  if (
    typeof selectedIndex === "number" &&
    Number.isInteger(selectedIndex) &&
    selectedIndex >= 0 &&
    selectedIndex < personas.length
  ) {
    return personas[selectedIndex].id ?? null;
  }
  return null;
}

/**
 * Sets the active persona ID atomically.
 *
 * @param db - Kysely database instance.
 * @param id - Persona ID to activate.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function setActivePersonaId(
  db: Kysely<PostgresDatabase>,
  id: string,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const personas = normalizePersonaList(
      await readSettingInTrx(trx, PERSONAS_SETTING_KEY),
    );
    const idx = personas.findIndex((p) => p.id === id);
    if (idx === -1) {
      throw new Error(`Persona not found: ${id}`);
    }

    const rev = await beginRevision(trx, "persona:active");
    onRevision?.(rev);
    await writeSettingInTrx(trx, ACTIVE_PERSONA_SETTING_KEY, id);
  });
}

// ── Global Lorebook Domain ───────────────────────────────────────────────

interface StoredGlobalLorebook {
  name: string;
  data: loreBook[];
}

function normalizeGlobalLorebooks(raw: unknown): StoredGlobalLorebook[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (item): item is JsonObject =>
        item !== null && typeof item === "object",
    )
    .map((item) => ({
      name: typeof item.name === "string" ? item.name : "",
      data: Array.isArray(item.data)
        ? (item.data as unknown as loreBook[])
        : [],
    }));
}

function assertValidIndex(position: number, length: number, label: string): void {
  if (!Number.isInteger(position) || position < 0 || position >= length) {
    throw new PostgresPayloadError(
      `Invalid ${label} position: ${position} (length ${length})`,
    );
  }
}

/**
 * Counts global lorebooks.
 *
 * @param db - Database or transaction handle.
 * @returns Total number of global lorebooks.
 */
export async function countLorebooks(db: DbOrTrx): Promise<number> {
  const books = normalizeGlobalLorebooks(
    await readSettingInTrx(db, LOREBOOK_SETTING_KEY),
  );
  return books.length;
}

/**
 * Lists lightweight global lorebook headers (position and name only).
 *
 * @param db - Database or transaction handle.
 * @param options - Pagination offset and limit.
 * @returns Ordered lorebook headers.
 */
export async function listLorebooks(
  db: DbOrTrx,
  options: { offset: number; limit: number },
): Promise<Array<Pick<LorebookFields, "position" | "name">>> {
  const { offset, limit } = normalizePagination(options);
  if (limit === 0) return [];

  const rows = await db
    .selectFrom("system.global_lorebooks")
    .select(["position", "name"])
    .orderBy("position", "asc")
    .offset(offset)
    .limit(limit)
    .execute();

  if (rows.length > 0) {
    return rows.map((r) => ({
      position: Number(r.position),
      name: r.name ?? "",
    }));
  }

  const books = normalizeGlobalLorebooks(
    await readSettingInTrx(db, LOREBOOK_SETTING_KEY),
  );
  return books.slice(offset, offset + limit).map((b, idx) => ({
    position: offset + idx,
    name: b.name,
  }));
}

/**
 * Reads a global lorebook and its entries at the given position.
 *
 * @param db - Database or transaction handle.
 * @param position - Zero-based lorebook position.
 * @returns Full lorebook record including entries.
 */
export async function readLorebook(
  db: DbOrTrx,
  position: number,
): Promise<LorebookFields> {
  const books = normalizeGlobalLorebooks(
    await readSettingInTrx(db, LOREBOOK_SETTING_KEY),
  );
  assertValidIndex(position, books.length, "lorebook");
  const book = books[position];
  return {
    position,
    name: book.name,
    data: book.data,
  };
}

/**
 * Partially updates a global lorebook at the given position atomically.
 *
 * @param db - Kysely database instance.
 * @param position - Zero-based lorebook position.
 * @param patch - Partial lorebook fields to update.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function updateLorebook(
  db: Kysely<PostgresDatabase>,
  position: number,
  patch: LorebookUpdate,
  onRevision?: (rev: number) => void,
): Promise<void> {
  if (!patch || Object.keys(patch).length === 0) return;

  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const books = normalizeGlobalLorebooks(
      await readSettingInTrx(trx, LOREBOOK_SETTING_KEY),
    );
    assertValidIndex(position, books.length, "lorebook");

    const current = books[position];
    books[position] = {
      name: patch.name !== undefined ? patch.name : current.name,
      data: patch.data !== undefined ? patch.data : current.data,
    };

    const rev = await beginRevision(trx, "lorebook:update");
    onRevision?.(rev);
    await writeSettingInTrx(trx, LOREBOOK_SETTING_KEY, books);
  });
}

/**
 * Appends a new empty global lorebook and returns its position.
 *
 * @param db - Kysely database instance.
 * @param name - Display name of the new lorebook.
 * @param onRevision - Optional callback invoked with the new storage revision.
 * @returns Zero-based position of the newly created lorebook.
 */
export async function createLorebook(
  db: Kysely<PostgresDatabase>,
  name: string,
  onRevision?: (rev: number) => void,
): Promise<number> {
  if (typeof name !== "string") {
    throw new PostgresPayloadError("Lorebook name must be a string");
  }

  return db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const books = normalizeGlobalLorebooks(
      await readSettingInTrx(trx, LOREBOOK_SETTING_KEY),
    );
    const position = books.length;
    books.push({ name, data: [] });

    const rev = await beginRevision(trx, "lorebook:create");
    onRevision?.(rev);
    await writeSettingInTrx(trx, LOREBOOK_SETTING_KEY, books);
    return position;
  });
}

/**
 * Deletes a global lorebook at the given position and shifts subsequent books.
 *
 * @param db - Kysely database instance.
 * @param position - Zero-based lorebook position to delete.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function deleteLorebook(
  db: Kysely<PostgresDatabase>,
  position: number,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const books = normalizeGlobalLorebooks(
      await readSettingInTrx(trx, LOREBOOK_SETTING_KEY),
    );
    assertValidIndex(position, books.length, "lorebook");
    books.splice(position, 1);

    const rev = await beginRevision(trx, "lorebook:delete");
    onRevision?.(rev);
    await writeSettingInTrx(trx, LOREBOOK_SETTING_KEY, books);
  });
}

/**
 * Moves a global lorebook from `position` to `to` atomically.
 *
 * @param db - Kysely database instance.
 * @param position - Current zero-based position.
 * @param to - Target zero-based position.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function moveLorebook(
  db: Kysely<PostgresDatabase>,
  position: number,
  to: number,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const books = normalizeGlobalLorebooks(
      await readSettingInTrx(trx, LOREBOOK_SETTING_KEY),
    );
    assertValidIndex(position, books.length, "lorebook");
    assertValidIndex(to, books.length, "lorebook target");
    if (position === to) return;

    const [moved] = books.splice(position, 1);
    books.splice(to, 0, moved);

    const rev = await beginRevision(trx, "lorebook:move");
    onRevision?.(rev);
    await writeSettingInTrx(trx, LOREBOOK_SETTING_KEY, books);
  });
}

// ── Global Regex Scripts Domain ──────────────────────────────────────────

function normalizeScripts(raw: unknown): customscript[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is customscript => item !== null && typeof item === "object",
  );
}

/**
 * Counts global regex scripts.
 *
 * @param db - Database or transaction handle.
 * @returns Total number of global scripts.
 */
export async function countScripts(db: DbOrTrx): Promise<number> {
  const scripts = normalizeScripts(
    await readSettingInTrx(db, GLOBAL_SCRIPT_SETTING_KEY),
  );
  return scripts.length;
}

/**
 * Lists lightweight global script metadata ordered by position.
 *
 * @param db - Database or transaction handle.
 * @param options - Pagination offset and limit.
 * @returns Ordered script metadata items.
 */
export async function listScripts(
  db: DbOrTrx,
  options: { offset: number; limit: number },
): Promise<
  Array<
    Pick<customscript, "comment" | "type" | "ableFlag"> & {
      position: number;
    }
  >
> {
  const { offset, limit } = normalizePagination(options);
  if (limit === 0) return [];

  const scripts = normalizeScripts(
    await readSettingInTrx(db, GLOBAL_SCRIPT_SETTING_KEY),
  );
  return scripts.slice(offset, offset + limit).map((s, idx) => ({
    position: offset + idx,
    comment: s.comment ?? "",
    type: s.type ?? "",
    ...(s.ableFlag !== undefined ? { ableFlag: s.ableFlag } : {}),
  }));
}

/**
 * Reads a full global script by position.
 *
 * @param db - Database or transaction handle.
 * @param position - Zero-based script position.
 * @returns Full custom script record.
 */
export async function readScript(
  db: DbOrTrx,
  position: number,
): Promise<customscript> {
  const scripts = normalizeScripts(
    await readSettingInTrx(db, GLOBAL_SCRIPT_SETTING_KEY),
  );
  assertValidIndex(position, scripts.length, "script");
  return scripts[position];
}

/**
 * Partially updates a global script at the given position atomically.
 *
 * @param db - Kysely database instance.
 * @param position - Zero-based script position.
 * @param patch - Partial script fields to merge.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function updateScript(
  db: Kysely<PostgresDatabase>,
  position: number,
  patch: Partial<customscript>,
  onRevision?: (rev: number) => void,
): Promise<void> {
  if (!patch || Object.keys(patch).length === 0) return;

  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const scripts = normalizeScripts(
      await readSettingInTrx(trx, GLOBAL_SCRIPT_SETTING_KEY),
    );
    assertValidIndex(position, scripts.length, "script");

    const updated: JsonObject = { ...scripts[position] };
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) {
        delete updated[key];
      } else {
        updated[key] = value as JsonValue;
      }
    }
    scripts[position] = updated as unknown as customscript;

    const rev = await beginRevision(trx, "script:update");
    onRevision?.(rev);
    await writeSettingInTrx(trx, GLOBAL_SCRIPT_SETTING_KEY, scripts);
  });
}

/**
 * Inserts a global script at `position` (or appends when omitted) and returns its position.
 *
 * @param db - Kysely database instance.
 * @param value - Script record to insert.
 * @param position - Optional zero-based insertion position.
 * @param onRevision - Optional callback invoked with the new storage revision.
 * @returns Zero-based position where the script was inserted.
 */
export async function createScript(
  db: Kysely<PostgresDatabase>,
  value: customscript,
  position?: number,
  onRevision?: (rev: number) => void,
): Promise<number> {
  return db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const scripts = normalizeScripts(
      await readSettingInTrx(trx, GLOBAL_SCRIPT_SETTING_KEY),
    );
    const insertAt = position === undefined ? scripts.length : position;
    if (
      !Number.isInteger(insertAt) ||
      insertAt < 0 ||
      insertAt > scripts.length
    ) {
      throw new PostgresPayloadError(
        `Invalid script position: ${insertAt} (length ${scripts.length})`,
      );
    }
    scripts.splice(insertAt, 0, value);

    const rev = await beginRevision(trx, "script:create");
    onRevision?.(rev);
    await writeSettingInTrx(trx, GLOBAL_SCRIPT_SETTING_KEY, scripts);
    return insertAt;
  });
}

/**
 * Deletes a global script at `position` and shifts subsequent scripts.
 *
 * @param db - Kysely database instance.
 * @param position - Zero-based script position to delete.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function deleteScript(
  db: Kysely<PostgresDatabase>,
  position: number,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const scripts = normalizeScripts(
      await readSettingInTrx(trx, GLOBAL_SCRIPT_SETTING_KEY),
    );
    assertValidIndex(position, scripts.length, "script");
    scripts.splice(position, 1);

    const rev = await beginRevision(trx, "script:delete");
    onRevision?.(rev);
    await writeSettingInTrx(trx, GLOBAL_SCRIPT_SETTING_KEY, scripts);
  });
}

/**
 * Moves a global script from `position` to `to` atomically.
 *
 * @param db - Kysely database instance.
 * @param position - Current zero-based position.
 * @param to - Target zero-based position.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function moveScript(
  db: Kysely<PostgresDatabase>,
  position: number,
  to: number,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const scripts = normalizeScripts(
      await readSettingInTrx(trx, GLOBAL_SCRIPT_SETTING_KEY),
    );
    assertValidIndex(position, scripts.length, "script");
    assertValidIndex(to, scripts.length, "script target");
    if (position === to) return;

    const [moved] = scripts.splice(position, 1);
    scripts.splice(to, 0, moved);

    const rev = await beginRevision(trx, "script:move");
    onRevision?.(rev);
    await writeSettingInTrx(trx, GLOBAL_SCRIPT_SETTING_KEY, scripts);
  });
}
