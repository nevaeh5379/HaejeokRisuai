import { randomUUID } from "node:crypto";
import type { Kysely } from "kysely";
import type { RisuPersona } from "../../../shared/protocol/domain/database.ts";
import type {
  PersonaFields,
  PersonaUpdate,
} from "../../../shared/protocol/domain/persona.ts";
import { PostgresPayloadError } from "../../common/storageErrors.ts";
import { asUnknownArray } from "../../common/relationalRows.ts";
import { parse } from "valibot";
import { jsonObjectSchema } from "../../common/valueSchema.ts";
import type { JsonObject } from "../../../shared/protocol/json.ts";
import type { PostgresDatabase } from "../type.ts";
import { beginRevision, lockStorageRevision } from "./revision.ts";
import {
  deleteSettingInTrx,
  entryText,
  normalizePagination,
  readSettingInTrx,
  readSettingsManyInTrx,
  writeSettingInTrx,
  type DbOrTrx,
} from "./settingCore.ts";

const ACTIVE_PERSONA_SETTING_KEY = "activePersonaId";
const PERSONAS_SETTING_KEY = "personas";

/** Id of one persona entry, falling back to its list index. */
function personaId(entry: object, idx: number): string {
  const id = entryText(entry, "id");
  return id !== undefined && id.length > 0 ? id : `persona-${idx}`;
}

function normalizePersonaList(raw: unknown): RisuPersona[] {
  const list = asUnknownArray(raw);
  if (list === null) return [];
  const personas: RisuPersona[] = [];
  for (const [idx, entry] of list.entries()) {
    if (
      entry === null ||
      typeof entry !== "object" ||
      Array.isArray(entry)
    ) {
      continue;
    }
    const persona: JsonObject = {
      ...entry,
      id: personaId(entry, idx),
      name: entryText(entry, "name") ?? "",
      personaPrompt: entryText(entry, "personaPrompt") ?? "",
      icon: entryText(entry, "icon") ?? "",
    };
    personas.push(parse(jsonObjectSchema<RisuPersona>(), persona));
  }
  return personas;
}

function toPersonaFields(item: RisuPersona, position: number): PersonaFields {
  return {
    ...item,
    id: item.id ?? "",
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
  if (Object.keys(patch).length === 0) return;

  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const personas = normalizePersonaList(
      await readSettingInTrx(trx, PERSONAS_SETTING_KEY),
    );
    const idx = personas.findIndex((p) => p.id === id);
    if (idx === -1) {
      throw new Error(`Persona not found: ${id}`);
    }

    const updated: JsonObject = { ...personas[idx] };
    const entries: Array<[string, JsonObject[string] | undefined]> =
      Object.entries(patch);
    for (const [key, value] of entries) {
      if (value === undefined) {
        delete updated[key];
      } else {
        updated[key] = value;
      }
    }
    updated.id = id;
    personas[idx] = parse(jsonObjectSchema<RisuPersona>(), updated);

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
    const out: { [P in keyof PersonaFields]?: unknown } = {
      id: full.id,
      position: full.position,
    };
    for (const k of keys) {
      out[k] = full[k];
    }
    return parse(
      jsonObjectSchema<Pick<PersonaFields, K> & {
        id: string;
        position: number;
      }>(),
      out,
    );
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