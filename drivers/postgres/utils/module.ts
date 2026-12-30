//TODO Files requiring code review
import { randomUUID } from "node:crypto";
import { sql, type Kysely, type Transaction } from "kysely";
import { z } from "zod";
import type {
  ModuleFields,
  ModuleUpdate,
} from "../../../shared/protocol/domain/module.ts";
import { PostgresPayloadError } from "../../common/storageErrors.ts";
import { rebuildSettings, splitSetting } from "../settingsCodec.ts";
import { projectFields, withProperty } from "../../common/fieldProjection.ts";
import { moduleFieldsBase } from "../../common/projectionBases.ts";
import type { PostgresDatabase } from "../type.ts";
import { beginRevision, lockStorageRevision } from "./revision.ts";

type DbOrTrx = Kysely<PostgresDatabase> | Transaction<PostgresDatabase>;

/** Stored module payload; identity and description fields stay typed while extensions remain open.
 * 저장된 모듈 페이로드. 식별자와 설명 필드는 타입이 유지되고 확장 필드는 열려 있다. */
export const storedModulePayloadSchema = z.strictObject({
  id: z.string().optional(),
  name: z.string().optional(),
  description: z.string().optional(),
});
export type StoredModulePayload = z.infer<typeof storedModulePayloadSchema>;

/** Reads one rebuilt setting value by key. 키로 재구성된 설정 값 하나를 읽는다. */
function readSettingValue(rebuilt: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(rebuilt, key)?.value;
}

function normalizePagination(options: { offset: number; limit: number }): {
  offset: number;
  limit: number;
} {
  const offset = Math.floor(Number(options.offset));
  const limit = Math.floor(Number(options.limit));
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
  raw: StoredModulePayload,
): ModuleFields {
  return {
    ...raw,
    id,
    position,
    name: raw.name ?? "",
    description: raw.description ?? "",
  };
}

/** Value-tree rows of modules ordered by module and node. 모듈·노드 순으로 정렬된 모듈 값 트리 행. */
async function loadModuleValueRows(db: DbOrTrx, ids: readonly string[]) {
  return db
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
}

async function replaceModuleValuesInTrx(
  trx: Transaction<PostgresDatabase>,
  moduleId: string,
  payload: StoredModulePayload,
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
 * 기존 트랜잭션에서 모듈 레코드와 값 트리를 업서트한다.
 */
export async function upsertModuleInTrx(
  trx: Transaction<PostgresDatabase>,
  moduleId: string,
  position: number,
  data: unknown,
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

  const payload = storedModulePayloadSchema.parse(data);
  const merged: StoredModulePayload = { ...payload, id: moduleId };
  Reflect.deleteProperty(merged, "position");
  await replaceModuleValuesInTrx(trx, moduleId, merged);
}

/**
 * Checks module existence and throws if missing.
 * 모듈 존재 여부를 확인하고 없으면 예외를 던진다.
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
 * ID로 전체 모듈 레코드를 읽는다.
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
    valueRows,
  );
  const raw = storedModulePayloadSchema.parse(readSettingValue(rebuilt, id));
  return buildModuleFields(record.module_id, Number(record.position), raw);
}

/**
 * Batch-reads full module records in two queries (`module_records` + `module_values`),
 * omitting missing IDs and preserving requested order.
 * 두 쿼리(`module_records` + `module_values`)로 여러 모듈 레코드를 일괄 조회한다.
 * 없는 ID는 제외하고 요청 순서를 유지한다.
 *
 * @param db - Database or transaction handle. 데이터베이스 또는 트랜잭션 핸들.
 * @param ids - Module IDs to read. 조회할 모듈 ID 목록.
 * @returns Full module fields in requested order. 요청 순서의 전체 모듈 필드 목록.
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

  const valueRows = await loadModuleValueRows(db, foundIds);

  const rebuilt = rebuildSettings(
    foundIds.map((key) => ({ key })),
    valueRows,
  );

  const result: ModuleFields[] = [];
  for (const id of uniqueIds) {
    const position = positionById.get(id);
    if (position === undefined) continue;
    const raw = storedModulePayloadSchema.parse(readSettingValue(rebuilt, id));
    result.push(buildModuleFields(id, position, raw));
  }
  return result;
}

/**
 * Partially updates a module record atomically.
 * 모듈 레코드를 원자적으로 부분 수정한다.
 */
export async function updateModule(
  db: Kysely<PostgresDatabase>,
  id: string,
  patch: ModuleUpdate,
  onRevision?: (rev: number) => void,
): Promise<void> {
  if (Object.keys(patch).length === 0) return;

  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);

    const existing = await readModule(trx, id);
    let merged: StoredModulePayload = { ...existing };
    Reflect.deleteProperty(merged, "position");
    const entries: Array<[string, unknown]> =
      Object.entries(patch);
    for (const [key, value] of entries) {
      if (value === undefined) {
        Reflect.deleteProperty(merged, key);
      } else {
        merged = withProperty(merged, key, value);
      }
    }
    merged = withProperty(merged, "id", id);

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
 * 끝에 새 모듈을 추가하고 ID를 반환한다.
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
      .select(() =>
        sql<number>`COALESCE(MAX(position), -1)`.as("maxPosition"),
      )
      .executeTakeFirstOrThrow();
    const nextPosition = maxRow.maxPosition + 1;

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
 * 모듈을 삭제하고 뒤쪽 위치를 원자적으로 당긴다.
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
      .select(() =>
        sql<number>`COALESCE(MAX(position), ${existing.position})`.as(
          "maxPosition",
        ),
      )
      .executeTakeFirstOrThrow();
    const maxPosition = maxRow.maxPosition;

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
 * 저장된 전체 모듈 레코드 수를 반환한다.
 */
export async function countModules(db: DbOrTrx): Promise<number> {
  const row = await db
    .selectFrom("system.module_records")
    .select((eb) => eb.fn.countAll<string>().as("count"))
    .executeTakeFirstOrThrow();
  return Number(row.count);
}

/**
 * Lists paged modules ordered by position then ID; hydrates value trees only when extra keys are requested.
 * 위치·ID 순으로 모듈 페이지를 조회한다. 추가 키 요청 시에만 값 트리를 로드한다.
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
    return records.map((r) => {
      let full = withProperty(moduleFieldsBase(), "id", r.module_id);
      full = withProperty(full, "position", Number(r.position));
      const projectKeys: Array<keyof ModuleFields> = [
        ...keys,
        "id",
        "position",
      ];
      return projectFields(full, projectKeys);
    });
  }

  const ids = records.map((r) => r.module_id);
  const valueRows = await loadModuleValueRows(db, ids);

  const rebuilt = rebuildSettings(
    ids.map((key) => ({ key })),
    valueRows,
  );

  return records.map((r) => {
    const full = buildModuleFields(
      r.module_id,
      Number(r.position),
      storedModulePayloadSchema.parse(readSettingValue(rebuilt, r.module_id)),
    );
    const projectKeys: Array<keyof ModuleFields> = [
      ...keys,
      "id",
      "position",
    ];
    return projectFields(full, projectKeys);
  });
}

/**
 * Moves a module to a new position atomically.
 * 모듈을 새 위치로 원자적으로 이동한다.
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
      .select(() => sql<number>`COALESCE(MAX(position), -1)`.as("maxPosition"))
      .executeTakeFirstOrThrow();
    const maxPosition = maxRow.maxPosition;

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
 * 기존 트랜잭션에서 모듈 순서를 원자적으로 변경한다.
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
