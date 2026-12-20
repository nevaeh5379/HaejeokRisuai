//TODO Files requiring code review
import { randomUUID } from "node:crypto";
import { sql, type Kysely, type Transaction } from "kysely";
import type {
  ModuleFields,
  ModuleUpdate,
} from "../../../shared/protocol/domain/module.ts";
import { PostgresPayloadError } from "../../common/storageErrors.ts";
import { rebuildSettings, splitSetting } from "../settingsCodec.ts";
import type { JsonObject, JsonValue } from "../../../shared/protocol/json.ts";
import type { PostgresDatabase } from "../type.ts";
import { beginRevision, lockStorageRevision } from "./revision.ts";

type DbOrTrx = Kysely<PostgresDatabase> | Transaction<PostgresDatabase>;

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

function buildModuleFields(
  id: string,
  position: number,
  raw: JsonObject,
): ModuleFields {
  return {
    ...(raw as unknown as ModuleFields),
    id,
    position,
    name: typeof raw.name === "string" ? raw.name : "",
    description: typeof raw.description === "string" ? raw.description : "",
  };
}

async function replaceModuleValuesInTrx(
  trx: Transaction<PostgresDatabase>,
  moduleId: string,
  payload: JsonObject,
): Promise<void> {
  await trx
    .deleteFrom("system.module_values")
    .where("module_id", "=", moduleId)
    .execute();

  const splitRows = splitSetting(moduleId, payload).values;
  if (splitRows.length === 0) return;

  const batchSize = 500;
  for (let i = 0; i < splitRows.length; i += batchSize) {
    const chunk = splitRows.slice(i, i + batchSize).map((row) => ({
      module_id: moduleId,
      node_id: row.node_id,
      parent_node_id: row.parent_node_id,
      member_key: row.member_key,
      encoded_member_key: row.encoded_member_key,
      position: row.position,
      value_type: row.value_type,
      text_value: row.text_value,
      encoded_text_value: row.encoded_text_value,
      number_value: row.number_value,
      boolean_value: row.boolean_value,
    }));
    await trx.insertInto("system.module_values").values(chunk).execute();
  }
}

/**
 * Upserts a module record and its value tree inside an existing transaction.
 *
 * @param trx - Active database transaction.
 * @param moduleId - Module ID.
 * @param position - Zero-based display position.
 * @param data - Module payload fields.
 */
export async function upsertModuleInTrx(
  trx: Transaction<PostgresDatabase>,
  moduleId: string,
  position: number,
  data: JsonObject,
): Promise<void> {
  await trx
    .insertInto("system.module_records")
    .values({
      module_id: moduleId,
      position,
      updated_at: sql`now()`,
    })
    .onConflict((oc) =>
      oc.column("module_id").doUpdateSet({
        updated_at: sql`now()`,
      }),
    )
    .execute();

  const payload: JsonObject = { ...data, id: moduleId };
  delete payload.position;
  await replaceModuleValuesInTrx(trx, moduleId, payload);
}

/**
 * Checks module existence and throws if the module record does not exist.
 *
 * @param db - Database or transaction handle.
 * @param id - Module ID to check.
 */
export async function assertModuleExists(
  db: DbOrTrx,
  id: string,
): Promise<void> {
  const row = await db
    .selectFrom("system.module_records")
    .select("module_id")
    .where("module_id", "=", id)
    .executeTakeFirst();
  if (!row) {
    throw new Error(`Module not found: ${id}`);
  }
}

/**
 * Reads a full module record by ID.
 *
 * @param db - Database or transaction handle.
 * @param id - Module ID to read.
 * @returns Full module fields including position.
 */
export async function readModule(
  db: DbOrTrx,
  id: string,
): Promise<ModuleFields> {
  const record = await db
    .selectFrom("system.module_records")
    .select(["module_id", "position"])
    .where("module_id", "=", id)
    .executeTakeFirst();
  if (!record) {
    throw new Error(`Module not found: ${id}`);
  }

  const valueRows = await db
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
    .where("module_id", "=", id)
    .orderBy("node_id", "asc")
    .execute();

  const rebuilt = rebuildSettings(
    [{ key: id }],
    valueRows as unknown as Parameters<typeof rebuildSettings>[1],
  );
  const raw = (rebuilt[id] as JsonObject | undefined) ?? {};
  return buildModuleFields(record.module_id, Number(record.position), raw);
}

/**
 * Batch-reads full module records for multiple IDs in two queries (`module_records` + `module_values`),
 * omitting missing IDs and preserving the requested order.
 * 여러 모듈 ID의 전체 레코드를 일괄 조회하며, 존재하지 않는 ID는 제외하고 요청 순서를 유지합니다.
 *
 * @param db - Database or transaction handle. 데이터베이스 또는 트랜잭션 핸들입니다.
 * @param ids - Module IDs to read. 조회할 모듈 ID 목록입니다.
 * @returns Full module fields in requested order. 요청 순서대로 정렬된 전체 모듈 필드 목록입니다.
 */
export async function readManyModules(
  db: DbOrTrx,
  ids: readonly string[],
): Promise<ModuleFields[]> {
  const uniqueIds = [...new Set(ids.filter(Boolean))];
  if (uniqueIds.length === 0) return [];

  const records = await db
    .selectFrom("system.module_records")
    .select(["module_id", "position"])
    .where("module_id", "in", uniqueIds)
    .execute();
  if (records.length === 0) return [];

  const foundIds = records.map((record) => record.module_id);
  const positionById = new Map(
    records.map((record) => [record.module_id, Number(record.position)] as const),
  );

  const valueRows = await db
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
    .where("module_id", "in", foundIds)
    .orderBy("module_id", "asc")
    .orderBy("node_id", "asc")
    .execute();

  const rebuilt = rebuildSettings(
    foundIds.map((key) => ({ key })),
    valueRows as unknown as Parameters<typeof rebuildSettings>[1],
  );

  const result: ModuleFields[] = [];
  for (const id of uniqueIds) {
    const position = positionById.get(id);
    if (position === undefined) continue;
    const raw = (rebuilt[id] as JsonObject | undefined) ?? {};
    result.push(buildModuleFields(id, position, raw));
  }
  return result;
}

/**
 * Partially updates a module record atomically.
 *
 * @param db - Kysely database instance.
 * @param id - Module ID to update.
 * @param patch - Partial module fields to merge.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function updateModule(
  db: Kysely<PostgresDatabase>,
  id: string,
  patch: ModuleUpdate,
  onRevision?: (rev: number) => void,
): Promise<void> {
  if (!patch || Object.keys(patch).length === 0) return;

  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);

    const existing = await readModule(trx, id);
    const merged: JsonObject = Object.assign({} as JsonObject, existing);
    delete merged.position;
    for (const [key, value] of Object.entries(patch)) {
      if (key === "id" || key === "position") continue;
      if (value === undefined) {
        delete merged[key];
      } else {
        merged[key] = value as JsonValue;
      }
    }
    merged.id = id;

    const rev = await beginRevision(trx, "module:update");
    onRevision?.(rev);

    await trx
      .updateTable("system.module_records")
      .set({ updated_at: sql`now()` })
      .where("module_id", "=", id)
      .execute();

    await replaceModuleValuesInTrx(trx, id, merged);
  });
}

/**
 * Creates a new module appended at the end and returns its ID.
 *
 * @param db - Kysely database instance.
 * @param name - Display name of the new module.
 * @param onRevision - Optional callback invoked with the new storage revision.
 * @returns Generated module ID.
 */
export async function createModule(
  db: Kysely<PostgresDatabase>,
  name: string,
  onRevision?: (rev: number) => void,
): Promise<string> {
  if (typeof name !== "string") {
    throw new PostgresPayloadError("Module name must be a string");
  }
  const id = randomUUID();

  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);

    const maxRow = await trx
      .selectFrom("system.module_records")
      .select((eb) => eb.fn.max<number>("position").as("maxPosition"))
      .executeTakeFirstOrThrow();
    const nextPosition = (maxRow.maxPosition ?? -1) + 1;

    const rev = await beginRevision(trx, "module:create");
    onRevision?.(rev);

    await upsertModuleInTrx(trx, id, nextPosition, {
      id,
      name,
      description: "",
      lorebook: [],
      regex: [],
      cjs: "",
      trigger: [],
    });
  });

  return id;
}

/**
 * Deletes a module and shifts subsequent positions atomically.
 *
 * @param db - Kysely database instance.
 * @param id - Module ID to delete.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function deleteModule(
  db: Kysely<PostgresDatabase>,
  id: string,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);

    const existing = await trx
      .selectFrom("system.module_records")
      .select("position")
      .where("module_id", "=", id)
      .executeTakeFirst();
    if (!existing) {
      throw new Error(`Module not found: ${id}`);
    }

    const maxRow = await trx
      .selectFrom("system.module_records")
      .select((eb) => eb.fn.max<number>("position").as("maxPosition"))
      .executeTakeFirstOrThrow();
    const maxPosition = maxRow.maxPosition ?? existing.position;

    const rev = await beginRevision(trx, "module:delete");
    onRevision?.(rev);

    await trx
      .deleteFrom("system.module_records")
      .where("module_id", "=", id)
      .execute();

    if (existing.position < maxPosition) {
      const offset = maxPosition + 1;
      await trx
        .updateTable("system.module_records")
        .set((eb) => ({ position: eb("position", "+", offset) }))
        .where("position", ">", existing.position)
        .execute();

      await trx
        .updateTable("system.module_records")
        .set((eb) => ({ position: eb("position", "-", offset + 1) }))
        .where("position", ">", existing.position + offset)
        .execute();
    }
  });
}

/**
 * Counts total stored module records.
 *
 * @param db - Database or transaction handle.
 * @returns Total number of modules.
 */
export async function countModules(db: DbOrTrx): Promise<number> {
  const row = await db
    .selectFrom("system.module_records")
    .select((eb) => eb.fn.countAll<string>().as("count"))
    .executeTakeFirstOrThrow();
  return Number(row.count ?? 0);
}

/**
 * Lists paged modules ordered by position then ID; hydrates value trees only when extra keys are requested.
 *
 * @param db - Database or transaction handle.
 * @param options - Pagination offset and limit.
 * @param keys - Optional additional `ModuleFields` keys to project.
 * @returns Paged module list items.
 */
export async function listModules<K extends keyof ModuleFields = never>(
  db: DbOrTrx,
  options: { offset: number; limit: number },
  keys: readonly K[],
): Promise<Array<Pick<ModuleFields, K> & { id: string; position: number }>> {
  const { offset, limit } = normalizePagination(options);
  if (limit === 0) return [];

  const records = await db
    .selectFrom("system.module_records")
    .select(["module_id", "position"])
    .orderBy("position", "asc")
    .orderBy("module_id", "asc")
    .offset(offset)
    .limit(limit)
    .execute();

  if (records.length === 0) return [];

  const extraKeys = keys.filter((k) => k !== "id" && k !== "position");
  if (extraKeys.length === 0) {
    return records.map((r) => ({
      id: r.module_id,
      position: Number(r.position),
    })) as Array<Pick<ModuleFields, K> & { id: string; position: number }>;
  }

  const ids = records.map((r) => r.module_id);
  const valueRows = await db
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
    .where("module_id", "in", ids)
    .orderBy("module_id", "asc")
    .orderBy("node_id", "asc")
    .execute();

  const rebuilt = rebuildSettings(
    ids.map((key) => ({ key })),
    valueRows as unknown as Parameters<typeof rebuildSettings>[1],
  );

  return records.map((r) => {
    const full = buildModuleFields(
      r.module_id,
      Number(r.position),
      (rebuilt[r.module_id] as JsonObject | undefined) ?? {},
    );
    const out: JsonObject = {
      id: full.id,
      position: full.position,
    };
    for (const k of keys) {
      out[k as string] = full[k] as JsonValue;
    }
    return out as Pick<ModuleFields, K> & { id: string; position: number };
  });
}

/**
 * Moves a module to a new position atomically.
 *
 * @param db - Kysely database instance.
 * @param id - Module ID to move.
 * @param position - Zero-based destination position.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function moveModule(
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

    const current = await trx
      .selectFrom("system.module_records")
      .select("position")
      .where("module_id", "=", id)
      .executeTakeFirst();
    if (!current) {
      throw new Error(`Module not found: ${id}`);
    }

    const maxRow = await trx
      .selectFrom("system.module_records")
      .select((eb) => eb.fn.max<number>("position").as("maxPosition"))
      .executeTakeFirstOrThrow();
    const maxPosition = maxRow.maxPosition ?? -1;

    if (position > maxPosition) {
      throw new PostgresPayloadError(
        `Invalid position: must not exceed ${maxPosition}`,
      );
    }
    if (position === current.position) return;

    const rev = await beginRevision(trx, "module:move");
    onRevision?.(rev);

    const minAffected = Math.min(current.position, position);
    const maxAffected = Math.max(current.position, position);
    const offset = maxPosition + 1;
    const shift = position < current.position ? 1 : -1;

    await trx
      .updateTable("system.module_records")
      .set((eb) => ({ position: eb("position", "+", offset) }))
      .where("position", ">=", minAffected)
      .where("position", "<=", maxAffected)
      .execute();

    await trx
      .updateTable("system.module_records")
      .set((eb) => ({
        position: eb
          .case()
          .when("module_id", "=", id)
          .then(position)
          .else(eb("position", "-", offset - shift))
          .end(),
      }))
      .where("position", ">=", minAffected + offset)
      .where("position", "<=", maxAffected + offset)
      .execute();
  });
}

/**
 * Reorders modules atomically inside an existing transaction.
 *
 * @param trx - Active database transaction.
 * @param moduleIds - Desired ordered list of module IDs.
 */
export async function reorderModulesInTrx(
  trx: Transaction<PostgresDatabase>,
  moduleIds: readonly string[],
): Promise<void> {
  const existing = await trx
    .selectFrom("system.module_records")
    .select(["module_id", "position"])
    .orderBy("position", "asc")
    .execute();
  if (existing.length === 0) return;

  const existingSet = new Set(existing.map((r) => r.module_id));
  const orderedIds: string[] = [];
  const seen = new Set<string>();
  for (const id of moduleIds) {
    if (existingSet.has(id) && !seen.has(id)) {
      orderedIds.push(id);
      seen.add(id);
    }
  }
  for (const row of existing) {
    if (!seen.has(row.module_id)) {
      orderedIds.push(row.module_id);
      seen.add(row.module_id);
    }
  }

  const maxPosition = existing.reduce(
    (max, r) => Math.max(max, Number(r.position)),
    -1,
  );
  const offset = maxPosition + orderedIds.length + 1;

  await trx
    .updateTable("system.module_records")
    .set((eb) => ({ position: eb("position", "+", offset) }))
    .execute();

  for (let i = 0; i < orderedIds.length; i++) {
    await trx
      .updateTable("system.module_records")
      .set({ position: i, updated_at: sql`now()` })
      .where("module_id", "=", orderedIds[i])
      .execute();
  }
}
