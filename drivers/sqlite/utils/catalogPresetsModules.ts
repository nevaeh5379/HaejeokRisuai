import type {
  ModuleFields,
  ModuleUpdate,
} from "../../../shared/protocol/domain/module.ts";
import type {
  PresetFields,
  PresetUpdate,
} from "../../../shared/protocol/domain/preset.ts";
import { hashAuthorNote } from "../../../shared/protocol/src/authorNotes.ts";
import type { JsonObject } from "../../../shared/protocol/json.ts";
import { parseJsonValue } from "../../../shared/protocol/jsonValue.ts";
import { StoragePayloadError } from "../../common/storageErrors.ts";
import { z } from "zod";
import { queryRows, type ISqliteExecutor } from "../adapters/executor.ts";
import { beginSqliteRevision } from "./revision.ts";
import {
  countRowSchema,
  maxPosRowSchema,
  positionRowSchema,
} from "./rowSchemas.ts";

const presetIdRowSchema = z.object({ preset_id: z.string() });
const presetRowSchema = z.object({
  preset_id: z.string(),
  position: z.number(),
  name: z.string(),
  image: z.string(),
  api_type: z.string(),
  ai_model: z.string(),
  data_json: z.string(),
});
const presetListRowSchema = z.object({
  preset_id: z.string(),
  position: z.number(),
  name: z.string(),
  image: z.string(),
  api_type: z.string(),
  ai_model: z.string(),
  data_json: z.string().optional(),
});
const presetPositionRowSchema = z.object({
  preset_id: z.string(),
  position: z.number(),
});
const moduleIdRowSchema = z.object({ module_id: z.string() });
const moduleRowSchema = z.object({
  module_id: z.string(),
  position: z.number(),
  data_json: z.string(),
});
const moduleListRowSchema = z.object({
  module_id: z.string(),
  position: z.number(),
  name: z.string(),
  data_json: z.string().optional(),
});
import { deleteSettingInTrx, readSetting, writeSettingInTrx } from "./setting.ts";
import {
  normalizePagination,
  parseJsonRecord,
  projectFields,
} from "./catalogShared.ts";
import {
  emptyTypedObject,
  withProperty,
} from "../../common/fieldProjection.ts";
import {
  moduleFieldsBase,
  presetFieldsBase,
} from "../../common/projectionBases.ts";

const ACTIVE_PRESET_KEY = "activeBotPresetId";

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
  const rows = await queryRows(
    db,
    presetIdRowSchema,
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
  const rows = await queryRows(
    db,
    presetRowSchema,
    "SELECT * FROM bot_presets WHERE preset_id = ?",
    [id],
  );
  if (rows.length === 0) throw new Error(`Preset not found: ${id}`);
  const row = rows[0];
  const data = parseJsonRecord(row.data_json);
  const raw: JsonObject = {
    ...data,
    id: row.preset_id,
    position: Number(row.position),
    name: row.name,
    image: row.image,
    apiType: row.api_type,
    aiModel: row.ai_model,
  };
  let full = presetFieldsBase();
  for (const key of keys) {
    const name = String(key);
    if (Object.hasOwn(raw, name)) {
      full = withProperty(full, name, raw[name]);
    }
  }
  return projectFields(full, keys);
}

/**
 * Partially updates a preset atomically.
 *
 * @param db - SQLite executor.
 * @param id - Preset ID.
 * @param patch - Partial preset fields to merge.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
const BLOCKED_PATCH_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

function mergePresetData(
  previous: JsonObject,
  patch: PresetUpdate,
): JsonObject {
  const data: JsonObject = { ...previous };
  for (const [key, value] of Object.entries(patch)) {
    if (BLOCKED_PATCH_KEYS.has(key) || key === "id" || key === "position") {
      continue;
    }
    const patchValue: unknown = value;
    if (patchValue === undefined) delete data[key];
    else data[key] = parseJsonValue(value) ?? null;
  }
  return data;
}

function presetColumns(
  previous: {
    name: string;
    image: string;
    api_type: string;
    ai_model: string;
  },
  data: JsonObject,
) {
  return [
    typeof data.name === "string" ? data.name : previous.name,
    typeof data.image === "string" ? data.image : previous.image,
    typeof data.apiType === "string" ? data.apiType : previous.api_type,
    typeof data.aiModel === "string" ? data.aiModel : previous.ai_model,
  ];
}

export async function updatePreset(
  db: ISqliteExecutor,
  id: string,
  patch: PresetUpdate,
  onRevision?: (rev: number) => void,
): Promise<void> {
  if (Object.keys(patch).length === 0) return;

  await db.transaction(async (tx) => {
    const rows = await queryRows(
      tx,
      presetRowSchema,
      "SELECT * FROM bot_presets WHERE preset_id = ?",
      [id],
    );
    if (rows.length === 0) throw new Error(`Preset not found: ${id}`);

    const prev = rows[0];
    const data = mergePresetData(parseJsonRecord(prev.data_json), patch);
    const serialized = JSON.stringify(data);
    const hash = await hashAuthorNote(serialized);
    const columns = presetColumns(prev, data);
    const now = Date.now();

    const rev = await beginSqliteRevision(tx, "preset:update");
    onRevision?.(rev.storageRevision);
    await tx.execute(
      `UPDATE bot_presets
       SET name = ?, image = ?, api_type = ?, ai_model = ?, data_json = ?, content_hash = ?, updated_at = ?
       WHERE preset_id = ?`,
      [...columns, serialized, hash, now, id],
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
    const maxRows = await queryRows(
      tx,
      maxPosRowSchema,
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
    const rows = await queryRows(
      tx,
      positionRowSchema,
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
  const rows = await queryRows(
    db,
    countRowSchema,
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
  const rows = await queryRows(
    db,
    presetListRowSchema,
    `SELECT ${cols} FROM bot_presets ORDER BY position ASC, preset_id ASC LIMIT ? OFFSET ?`,
    [limit, offset],
  );
  return rows.map((row) => {
    const data = row.data_json ? parseJsonRecord(row.data_json) : {};
    const raw: JsonObject = {
      ...data,
      id: row.preset_id,
      position: Number(row.position),
      name: row.name,
      image: row.image,
      apiType: row.api_type,
      aiModel: row.ai_model,
    };
    let full = presetFieldsBase();
    const projectKeys: Array<keyof PresetFields> = [
      ...keys,
      "id",
      "position",
    ];
    for (const key of projectKeys) {
      const name = String(key);
      if (Object.hasOwn(raw, name)) {
        full = withProperty(full, name, raw[name]);
      }
    }
    return projectFields(full, projectKeys);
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
    const rows = await queryRows(
      tx,
      presetPositionRowSchema,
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
  if (typeof active !== "string") return null;
  const rows = await queryRows(
    db,
    presetIdRowSchema,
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
  const rows = await queryRows(
    db,
    moduleIdRowSchema,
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
  const rows = await queryRows(
    db,
    moduleRowSchema,
    "SELECT module_id, position, data_json FROM modules WHERE module_id = ?",
    [id],
  );
  if (rows.length === 0) throw new Error(`Module not found: ${id}`);
  const raw = parseJsonRecord(rows[0].data_json);
  const combined: JsonObject = {
    ...raw,
    id: rows[0].module_id,
    position: Number(rows[0].position),
    name: typeof raw.name === "string" ? raw.name : "",
    description: typeof raw.description === "string" ? raw.description : "",
  };
  let full = emptyTypedObject(moduleFieldsBase());
  for (const key of Object.keys(combined)) {
    full = withProperty(full, key, combined[key]);
  }
  return full;
}

/**
 * Batch-reads full module fields for multiple IDs in one query, omitting missing IDs and preserving requested order.
 * 단일 쿼리로 여러 ID의 전체 모듈 필드를 일괄 조회하며 누락된 ID는 제외하고 요청 순서를 유지한다.
 */
export async function readManyModules(
  db: ISqliteExecutor,
  ids: readonly string[],
): Promise<ModuleFields[]> {
  const uniqueIds = [...new Set(ids.filter(Boolean))];
  if (uniqueIds.length === 0) return [];
  const placeholders = uniqueIds.map(() => "?").join(", ");
  const rows = await queryRows(
    db,
    moduleRowSchema,
    `SELECT module_id, position, data_json FROM modules WHERE module_id IN (${placeholders})`,
    uniqueIds,
  );
  const byId = new Map<string, ModuleFields>();
  for (const row of rows) {
    const raw = parseJsonRecord(row.data_json);
    const combined: JsonObject = {
      ...raw,
      id: row.module_id,
      position: Number(row.position),
      name: typeof raw.name === "string" ? raw.name : "",
      description: typeof raw.description === "string" ? raw.description : "",
    };
    let full = emptyTypedObject(moduleFieldsBase());
    for (const key of Object.keys(combined)) {
      full = withProperty(full, key, combined[key]);
    }
    byId.set(row.module_id, full);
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
  if (Object.keys(patch).length === 0) return;
  await db.transaction(async (tx) => {
    const existing = await readModule(tx, id);
    const next: JsonObject = { ...existing };
    delete next.position;
    for (const [k, v] of Object.entries(patch)) {
      if (BLOCKED_PATCH_KEYS.has(k) || k === "id" || k === "position") {
        continue;
      }
      const patchValue: unknown = v;
      if (patchValue === undefined) delete next[k];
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
    const maxRows = await queryRows(
      tx,
      maxPosRowSchema,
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
    const rows = await queryRows(
      tx,
      positionRowSchema,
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
  const rows = await queryRows(
    db,
    countRowSchema,
    "SELECT COUNT(*) AS count FROM modules",
  );
  return Number(rows[0]?.count ?? 0);
}

const STRIPPABLE_MODULE_JSON_KEYS = [
  "lorebook",
  "regex",
  "cjs",
  "trigger",
  "backgroundEmbedding",
  "assets",
  "customModuleToggle",
  "icon",
  "description",
  "subModelRequestRules",
] as const;

const jsonRemoveUnsupported = new WeakSet<ISqliteExecutor>();

/**
 * Builds the `data_json` projection expression for `listModules`, stripping
 * heavy unrequested JSON properties via SQLite `json_remove` when supported.
 * `listModules`용 `data_json` 투영 식을 생성하며, 지원될 때 SQLite `json_remove`로
 * 요청되지 않은 대용량 JSON 프로퍼티를 제거한다.
 *
 * @param db - SQLite executor checked for `json_remove` support. `json_remove` 지원 여부를 확인할 SQLite 실행기.
 * @param keys - Requested module field names. 요청된 모듈 필드 이름 목록.
 * @returns Column SQL expression and whether `json_remove` is used. 컬럼 SQL 식과 `json_remove` 사용 여부.
 */
function buildModuleListDataColumn(
  db: ISqliteExecutor,
  keys: readonly (keyof ModuleFields)[],
): { column: string; usesJsonRemove: boolean } {
  const requested = new Set<string>(keys.map((key) => String(key)));
  const removals = STRIPPABLE_MODULE_JSON_KEYS.filter(
    (key) => !requested.has(key),
  );
  if (jsonRemoveUnsupported.has(db) || removals.length === 0) {
    return { column: "data_json", usesJsonRemove: false };
  }
  const paths = removals.map((key) => `'$.${key}'`).join(", ");
  return {
    column: `json_remove(data_json, ${paths}) AS data_json`,
    usesJsonRemove: true,
  };
}

/**
 * Checks whether an error indicates SQLite lacks the `json_remove` function.
 * 오류가 SQLite에 `json_remove` 함수가 없음을 나타내는지 확인한다.
 *
 * @param error - Caught error value. 잡힌 오류 값.
 * @returns `true` if `json_remove` is unavailable. `json_remove`를 사용할 수 없으면 `true`.
 */
function isMissingJsonRemoveError(error: unknown): boolean {
  return (
    error instanceof Error &&
    /no such function:\s*json_remove/i.test(error.message)
  );
}

/**
 * Checks whether an error indicates malformed JSON inside a stored row.
 * 오류가 저장된 행 내부의 잘못된 JSON 형식을 나타내는지 확인한다.
 *
 * @param error - Caught error value. 잡힌 오류 값.
 * @returns `true` if SQLite reported malformed JSON. SQLite가 잘못된 JSON 오류를 반환하면 `true`.
 */
function isMalformedJsonError(error: unknown): boolean {
  return error instanceof Error && /malformed JSON/i.test(error.message);
}

interface ModuleListQueryOptions {
  limit: number;
  offset: number;
  needsData: boolean;
  keys: readonly (keyof ModuleFields)[];
}

/**
 * Queries ordered module rows, preferring `json_remove` to drop heavy unused
 * fields and transparently falling back to raw `data_json` when unsupported or
 * encountering malformed JSON.
 * 정렬된 모듈 행을 조회하며, 지원 시 `json_remove`로 미요청 대용량 필드를
 * 제외하고 미지원 또는 잘못된 JSON 오류 시 원본 `data_json`으로 자동 폴백한다.
 *
 * @param db - SQLite executor. SQLite 실행기.
 * @param options - Pagination and projection options. 페이지네이션 및 투영 옵션.
 * @returns Raw module list rows. 원시 모듈 목록 행 배열.
 */
async function queryModuleListRows(
  db: ISqliteExecutor,
  options: ModuleListQueryOptions,
) {
  const { limit, offset, needsData, keys } = options;
  if (!needsData) {
    return queryRows(
      db,
      moduleListRowSchema,
      "SELECT module_id, position, name FROM modules ORDER BY position ASC, module_id ASC LIMIT ? OFFSET ?",
      [limit, offset],
    );
  }
  const { column, usesJsonRemove } = buildModuleListDataColumn(db, keys);
  if (usesJsonRemove) {
    try {
      return await queryRows(
        db,
        moduleListRowSchema,
        `SELECT module_id, position, name, ${column} FROM modules ORDER BY position ASC, module_id ASC LIMIT ? OFFSET ?`,
        [limit, offset],
      );
    } catch (error) {
      if (isMissingJsonRemoveError(error)) {
        jsonRemoveUnsupported.add(db);
      } else if (!isMalformedJsonError(error)) {
        throw error;
      }
    }
  }
  return queryRows(
    db,
    moduleListRowSchema,
    "SELECT module_id, position, name, data_json FROM modules ORDER BY position ASC, module_id ASC LIMIT ? OFFSET ?",
    [limit, offset],
  );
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
  const rows = await queryModuleListRows(db, {
    limit,
    offset,
    needsData,
    keys,
  });
  return rows.map((r) => {
    const data = r.data_json ? parseJsonRecord(r.data_json) : {};
    const raw: JsonObject = {
      ...data,
      id: r.module_id,
      position: Number(r.position),
      name: r.name,
      description:
        typeof data.description === "string" ? data.description : "",
    };
    let full = moduleFieldsBase();
    const projectKeys: Array<keyof ModuleFields> = [
      ...keys,
      "id",
      "position",
    ];
    for (const key of projectKeys) {
      const name = String(key);
      if (Object.hasOwn(raw, name)) {
        full = withProperty(full, name, raw[name]);
      }
    }
    return projectFields(full, projectKeys);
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
    const rows = await queryRows(
      tx,
      moduleIdRowSchema,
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

