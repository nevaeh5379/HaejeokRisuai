import type {
  NodePostgresCharacterSearchResult,
} from "../../../shared/protocol/databaseApi.ts";
import {
  characterDefault,
  type CharacterFields,
  type CharacterUpdate,
  validateCharacterKeys,
  validateCharacterUpdate,
} from "../../../shared/protocol/domain/character.ts";
import {
  groupChatDefault,
  type GroupChatFields,
  type GroupChatUpdate,
  validateGroupChatKeys,
  validateGroupChatUpdate,
} from "../../../shared/protocol/domain/groupChat.ts";
import type { JsonObject, JsonValue } from "../../../shared/protocol/json.ts";
import type { SqlCharacterListItem } from "../../../shared/storage/src/sqlStorage.ts";
import { parseJsonObject, parseJsonValue } from "../../../shared/protocol/jsonValue.ts";
import { z } from "zod";
import { queryRows, type ISqliteExecutor } from "../adapters/executor.ts";
import { beginSqliteRevision } from "./revision.ts";
import {
  characterKindSchema,
  countRowSchema,
  idStringRowSchema,
  maxPosRowSchema,
} from "./rowSchemas.ts";

const characterListRowSchema = z.object({
  id: z.string(),
  position: z.number(),
  name: z.string(),
  image: z.string().nullable(),
  kind: characterKindSchema,
  trash_time: z.number().nullable(),
  last_interaction_time: z.number().nullable(),
});
const characterSearchRowSchema = z.object({
  id: z.string(),
  name: z.string(),
  image: z.string().nullable(),
  kind: characterKindSchema,
});
const characterDataRowSchema = z.object({
  id: z.string(),
  kind: characterKindSchema,
  name: z.string(),
  image: z.string().nullable(),
  last_interaction_time: z.number().nullable().optional(),
  trash_time: z.number().nullable().optional(),
  data_json: z.string().optional(),
});
const characterFullRowSchema = characterDataRowSchema.extend({
  last_interaction_time: z.number().nullable(),
  trash_time: z.number().nullable(),
  data_json: z.string(),
});
import { normalizePagination } from "./catalogShared.ts";
import { projectRuntimeFields } from "../../common/fieldProjection.ts";
import {
  characterFieldsBase,
  groupChatFieldsBase,
} from "../../common/projectionBases.ts";

// ── Character Domain ─────────────────────────────────────────────────────

/**
 * Counts stored characters and group chats without hydrating documents.
 *
 * @param db - SQLite executor.
 * @returns Total character count.
 */
export async function countCharacters(db: ISqliteExecutor): Promise<number> {
  const rows = await queryRows(
    db,
    countRowSchema,
    "SELECT COUNT(*) AS count FROM characters",
  );
  return Number(rows[0]?.count ?? 0);
}

/**
 * Lists lightweight character summaries ordered by position then ID.
 *
 * @param db - SQLite executor.
 * @param options - Pagination offset and limit.
 * @returns Bounded character list items.
 */
export async function listCharacters(
  db: ISqliteExecutor,
  options: { offset: number; limit: number },
): Promise<SqlCharacterListItem[]> {
  const { offset, limit } = normalizePagination(options);
  if (limit === 0) return [];
  const rows = await queryRows(
    db,
    characterListRowSchema,
    `SELECT id, position, name, image, kind, trash_time, last_interaction_time FROM characters
     ORDER BY position ASC, id ASC LIMIT ? OFFSET ?`,
    [limit, offset],
  );
  return rows.map((r) => ({
    chaId: r.id,
    position: Number(r.position),
    name: r.name,
    image: r.image ?? null,
    type: r.kind,
    trashTime: r.trash_time ?? null,
    lastInteraction: r.last_interaction_time ?? null,
  }));
}

/**
 * Searches characters by exact/partial tag match without hydrating full documents.
 *
 * @param db - SQLite executor.
 * @param tag - Tag search term.
 * @param limit - Maximum results (default 100, capped at 500).
 * @returns Matching character summaries.
 */
export async function searchCharactersByTag(
  db: ISqliteExecutor,
  tag: string,
  limit = 100,
): Promise<NodePostgresCharacterSearchResult[]> {
  const q = typeof tag === "string" ? tag.trim().toLowerCase() : "";
  if (!q) return [];
  const cap = Math.min(Math.max(1, Math.floor(Number(limit) || 100)), 500);
  const rows = await queryRows(
    db,
    characterSearchRowSchema,
    `SELECT DISTINCT c.id, c.name, c.image, c.kind
     FROM characters c
     JOIN character_tags t ON t.character_id = c.id
     WHERE LOWER(t.tag) LIKE ?
     ORDER BY c.position ASC, c.id ASC
     LIMIT ?`,
    [`%${q}%`, cap],
  );
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    image: r.image ?? null,
    kind: r.kind,
  }));
}

/**
 * Searches characters by case-insensitive name match.
 *
 * @param db - SQLite executor.
 * @param name - Name search term.
 * @param limit - Maximum results (default 100, capped at 500).
 * @returns Matching character summaries.
 */
export async function searchCharactersByName(
  db: ISqliteExecutor,
  name: string,
  limit = 100,
): Promise<NodePostgresCharacterSearchResult[]> {
  const q = typeof name === "string" ? name.trim().toLowerCase() : "";
  if (!q) return [];
  const cap = Math.min(Math.max(1, Math.floor(Number(limit) || 100)), 500);
  const rows = await queryRows(
    db,
    characterSearchRowSchema,
    `SELECT id, name, image, kind FROM characters
     WHERE LOWER(name) LIKE ?
     ORDER BY position ASC, id ASC
     LIMIT ?`,
    [`%${q}%`, cap],
  );
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    image: r.image ?? null,
    kind: r.kind,
  }));
}

/**
 * Checks character existence and throws if missing.
 *
 * @param db - SQLite executor.
 * @param id - Character ID.
 */
export async function assertCharacterExists(
  db: ISqliteExecutor,
  id: string,
): Promise<void> {
  const rows = await queryRows(
    db,
    idStringRowSchema,
    "SELECT id FROM characters WHERE id = ? AND kind = 'character'",
    [id],
  );
  if (rows.length === 0) throw new Error(`Character not found: ${id}`);
}

/**
 * Creates a new character appended at the end and returns its ID.
 *
 * @param db - SQLite executor.
 * @param name - Display name.
 * @param onRevision - Optional callback invoked with the new storage revision.
 * @returns Generated character ID.
 */
export async function createCharacter(
  db: ISqliteExecutor,
  name: string,
  onRevision?: (rev: number) => void,
  chaId?: string,
): Promise<string> {
  const id = chaId ?? crypto.randomUUID();
  const payload: JsonObject = {
    chaId: id,
    type: "character",
    name,
    firstMessage: "",
    desc: "",
    notes: "",
    tags: [],
  };

  await db.transaction(async (tx) => {
    const maxRows = await queryRows(
      tx,
      maxPosRowSchema,
      "SELECT MAX(position) AS maxPos FROM characters",
    );
    const pos = (maxRows[0]?.maxPos ?? -1) + 1;
    const rev = await beginSqliteRevision(tx, "character:create");
    onRevision?.(rev.storageRevision);
    await tx.execute(
      `INSERT INTO characters (id, position, kind, name, image, last_interaction_time, trash_time, data_json, updated_at)
       VALUES (?, ?, 'character', ?, NULL, NULL, NULL, ?, ?)`,
      [id, pos, name, JSON.stringify(payload), Date.now()],
    );
  });

  return id;
}

/**
 * Projects requested character fields from a SQLite row, applying protocol defaults for missing fields.
 * SQLite 행에서 요청된 캐릭터 필드를 투영하며 누락된 필드에 프로토콜 기본값을 적용한다.
 */
const IDENTITY_KEYS = new Set(["chaId", "type", "id", "position"]);
const TOP_LEVEL_CHARACTER_KEYS = new Set<string>([
  "chaId",
  "type",
  "name",
  "lastInteraction",
  "trashTime",
]);
const STRIPPABLE_CHARACTER_JSON_KEYS = [
  "globalLore",
  "additionalAssets",
  "emotionImages",
  "firstMessage",
  "alternateGreetings",
  "desc",
  "backgroundHTML",
  "customscript",
  "triggerscript",
  "exampleMessage",
  "creatorNotes",
  "systemPrompt",
  "replaceGlobalNote",
  "sdData",
  "depth_prompt",
  "onboarding",
  "chatFolders",
  "virtualscript",
  "ccAssets",
  "personality",
  "scenario",
  "notes",
] as const;
const characterJsonRemoveUnsupported = new WeakSet<ISqliteExecutor>();

/**
 * Checks whether any requested key requires reading `characters.data_json`.
 * 요청된 키 중 `characters.data_json` 조회가 필요한 항목이 있는지 확인한다.
 *
 * @param keys - Requested character or group field names. 요청된 캐릭터·그룹 필드 이름 목록.
 * @returns `true` if `data_json` must be queried. `data_json` 조회가 필요하면 `true`.
 */
function needsCharacterDataJson(keys: readonly string[]): boolean {
  return keys.some((key) => !TOP_LEVEL_CHARACTER_KEYS.has(key));
}

/**
 * Builds the SQL expression for `characters.data_json`, stripping unrequested
 * heavy fields with `json_remove` when supported.
 * 지원 시 `json_remove`로 미요청 대용량 필드를 제외한 `characters.data_json`
 * SQL 식을 생성한다.
 *
 * @param db - SQLite executor. SQLite 실행기.
 * @param keys - Requested field names. 요청된 필드 이름 목록.
 * @returns Column SQL expression and whether `json_remove` is used. 컬럼 식과 `json_remove` 사용 여부.
 */
function buildCharacterDataColumn(
  db: ISqliteExecutor,
  keys: readonly string[],
): { column: string; usesJsonRemove: boolean } {
  const requested = new Set(keys);
  const removals = STRIPPABLE_CHARACTER_JSON_KEYS.filter(
    (key) => !requested.has(key),
  );
  if (characterJsonRemoveUnsupported.has(db) || removals.length === 0) {
    return { column: "data_json", usesJsonRemove: false };
  }
  const paths = removals.map((key) => `'$.${key}'`).join(", ");
  return {
    column: `json_remove(data_json, ${paths}) AS data_json`,
    usesJsonRemove: true,
  };
}

interface CharacterProjectionQueryOptions {
  whereClause: string;
  params: readonly string[];
  keys: readonly string[];
}

/**
 * Queries character/group rows using column-only projection or `json_remove`,
 * falling back to raw `data_json` when unsupported or malformed.
 * 컬럼 전용 투영 또는 `json_remove`로 캐릭터·그룹 행을 조회하며, 미지원이나
 * 손상 JSON 오류 시 원본 `data_json`으로 폴백한다.
 *
 * @param db - SQLite executor. SQLite 실행기.
 * @param options - Filter clause, bind params, and requested keys. 필터 조건, 바인드 값, 요청 키 목록.
 * @returns Raw character projection rows. 원시 캐릭터 투영 행 목록.
 */
async function queryCharacterProjectionRows(
  db: ISqliteExecutor,
  options: CharacterProjectionQueryOptions,
) {
  const baseCols = "id, kind, name, image, last_interaction_time, trash_time";
  if (!needsCharacterDataJson(options.keys)) {
    return queryRows(
      db,
      characterDataRowSchema,
      `SELECT ${baseCols} FROM characters WHERE ${options.whereClause}`,
      options.params,
    );
  }
  const { column, usesJsonRemove } = buildCharacterDataColumn(db, options.keys);
  if (usesJsonRemove) {
    try {
      return await queryRows(
        db,
        characterDataRowSchema,
        `SELECT ${baseCols}, ${column} FROM characters WHERE ${options.whereClause}`,
        options.params,
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : "";
      if (/no such function:\s*json_remove/i.test(msg)) {
        characterJsonRemoveUnsupported.add(db);
      } else if (!/malformed JSON/i.test(msg)) {
        throw error;
      }
    }
  }
  return queryRows(
    db,
    characterDataRowSchema,
    `SELECT ${baseCols}, data_json FROM characters WHERE ${options.whereClause}`,
    options.params,
  );
}

function jsonValue(value: unknown): JsonValue {
  return parseJsonValue(value) ?? null;
}

/**
 * Builds the merged JSON object used to project character or group fields,
 * falling back to indexed timestamp columns when `data_json` was omitted.
 * 캐릭터 또는 그룹 필드 투영에 사용할 병합 JSON 객체를 생성하며,
 * `data_json`이 생략된 경우 색인된 타임스탬프 컬럼으로 폴백한다.
 *
 * @param row - Raw projection row from `characters`. `characters` 원시 투영 행.
 * @param kind - Entity kind override (`"character"` or `"group"`). 엔티티 종류.
 * @returns Merged JSON field record. 병합된 JSON 필드 객체.
 */
function buildEntityProjectionSource(
  row: {
    id: string;
    name: string;
    image: string | null;
    last_interaction_time?: number | null;
    trash_time?: number | null;
    data_json?: string;
  },
  kind: "character" | "group",
): JsonObject {
  const data = row.data_json
    ? (parseJsonObject(JSON.parse(row.data_json)) ?? {})
    : {};
  const full: JsonObject = {
    ...data,
    chaId: row.id,
    type: kind,
    name: row.name,
    image: row.image ?? data.image,
  };
  if (
    !Object.hasOwn(data, "lastInteraction") &&
    row.last_interaction_time !== undefined &&
    row.last_interaction_time !== null
  ) {
    full.lastInteraction = row.last_interaction_time;
  }
  if (
    !Object.hasOwn(data, "trashTime") &&
    row.trash_time !== undefined &&
    row.trash_time !== null
  ) {
    full.trashTime = row.trash_time;
  }
  return full;
}

function projectCharacterRow<K extends keyof CharacterFields>(
  row: {
    id: string;
    kind: "character" | "group";
    name: string;
    image: string | null;
    last_interaction_time?: number | null;
    trash_time?: number | null;
    data_json?: string;
  },
  keys: readonly K[],
): Pick<CharacterFields, K> {
  const full = buildEntityProjectionSource(row, row.kind);
  const out: JsonObject = {};
  for (const k of keys) {
    const hasValue = Object.hasOwn(full, k);
    let value: JsonValue | undefined;
    if (hasValue) {
      value = full[k];
    } else {
      const defaultValue = characterDefault(k);
      if (defaultValue !== undefined) value = jsonValue(defaultValue);
    }
    if (k === "viewScreen" && value !== "emotion" && value !== "imggen") {
      value = "none";
    }
    if (value !== undefined) out[k] = value;
  }
  return projectRuntimeFields(characterFieldsBase(), out, keys);
}

/**
 * Reads only the requested fields of a character by ID.
 *
 * @param db - SQLite executor.
 * @param id - Character ID.
 * @param keys - Non-empty list of fields to project.
 * @returns Projected character fields.
 */
export async function readCharacter<K extends keyof CharacterFields>(
  db: ISqliteExecutor,
  id: string,
  keys: readonly [K, ...K[]],
): Promise<Pick<CharacterFields, K>> {
  const unique = validateCharacterKeys(keys);
  const rows = await queryCharacterProjectionRows(db, {
    whereClause: "id = ? AND kind = 'character'",
    params: [id],
    keys: unique,
  });
  if (rows.length === 0) throw new Error(`Character not found: ${id}`);
  return projectCharacterRow(rows[0], unique);
}

/**
 * Batch-reads requested fields for multiple characters in one query; missing IDs are omitted.
 *
 * @param db - SQLite executor.
 * @param ids - Character IDs to read.
 * @param keys - Fields to project.
 * @returns Projected character records.
 */
export async function readManyCharacters<K extends keyof CharacterFields>(
  db: ISqliteExecutor,
  ids: readonly string[],
  keys: readonly K[],
): Promise<Array<Pick<CharacterFields, K> & { chaId: string }>> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (unique.length === 0) return [];
  const uniqueKeys = validateCharacterKeys(keys);
  const placeholders = unique.map(() => "?").join(", ");
  const rows = await queryCharacterProjectionRows(db, {
    whereClause: `id IN (${placeholders}) AND kind = 'character'`,
    params: unique,
    keys: uniqueKeys,
  });
  return rows.map((row) => ({
    ...projectCharacterRow(row, uniqueKeys),
    chaId: row.id,
  }));
}

/**
 * Partially updates a character atomically and refreshes indexed tags when modified.
 *
 * @param db - SQLite executor.
 * @param id - Character ID.
 * @param patch - Partial character fields to merge.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
const BLOCKED_PATCH_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

function mergeEntityData(
  previous: JsonObject,
  patch: object,
  immutableKeys: ReadonlySet<string>,
): JsonObject {
  const data: JsonObject = { ...previous };
  for (const [key, value] of Object.entries(patch)) {
    if (BLOCKED_PATCH_KEYS.has(key) || immutableKeys.has(key)) continue;
    if (value === undefined) delete data[key];
    else data[key] = jsonValue(value);
  }
  return data;
}

function entityUpdateColumns(
  previous: {
    name: string;
    last_interaction_time: number | null;
  },
  data: JsonObject,
) {
  return {
    name: typeof data.name === "string" ? data.name : previous.name,
    image: typeof data.image === "string" ? data.image : null,
    lastInteraction:
      typeof data.lastInteraction === "number"
        ? data.lastInteraction
        : previous.last_interaction_time,
    trashTime:
      typeof data.trashTime === "number" ? data.trashTime : null,
  };
}

async function updateCharacterTags(
  tx: ISqliteExecutor,
  id: string,
  data: JsonObject,
): Promise<void> {
  await tx.execute("DELETE FROM character_tags WHERE character_id = ?", [id]);
  const tags = Array.isArray(data.tags) ? data.tags : [];
  for (let index = 0; index < tags.length; index++) {
    const tag = tags[index];
    if (typeof tag === "string") {
      await tx.execute(
        "INSERT INTO character_tags (character_id, position, tag) VALUES (?, ?, ?)",
        [id, index, tag],
      );
    }
  }
}

export async function updateCharacter(
  db: ISqliteExecutor,
  id: string,
  patch: CharacterUpdate,
  onRevision?: (rev: number) => void,
): Promise<void> {
  if (Object.keys(patch).length === 0) return;
  validateCharacterUpdate(id, patch);

  await db.transaction(async (tx) => {
    const rows = await queryRows(
      tx,
      characterFullRowSchema,
      "SELECT * FROM characters WHERE id = ? AND kind = 'character'",
      [id],
    );
    if (rows.length === 0) throw new Error(`Character not found: ${id}`);

    const prev = rows[0];
    const previousData = parseJsonObject(JSON.parse(prev.data_json)) ?? {};
    const data = mergeEntityData(previousData, patch, IDENTITY_KEYS);
    const columns = entityUpdateColumns(prev, data);
    const revision = await beginSqliteRevision(tx, "character:update");
    onRevision?.(revision.storageRevision);
    await tx.execute(
      `UPDATE characters
       SET name = ?, image = ?, last_interaction_time = ?, trash_time = ?, data_json = ?, updated_at = ?
       WHERE id = ?`,
      [columns.name, columns.image, columns.lastInteraction, columns.trashTime, JSON.stringify(data), Date.now(), id],
    );

    if ("tags" in patch) await updateCharacterTags(tx, id, data);
  });
}

/**
 * Returns the highest character position, or `-1` if no characters exist.
 *
 * @param db - SQLite executor.
 * @returns Maximum zero-based position or `-1`.
 */
export async function maxCharacterPosition(db: ISqliteExecutor): Promise<number> {
  const rows = await queryRows(
    db,
    maxPosRowSchema,
    "SELECT MAX(position) AS maxPos FROM characters",
  );
  return rows[0]?.maxPos ?? -1;
}

// ── Group Chat Domain ────────────────────────────────────────────────────

const VALID_GROUP_VIEW_SCREENS = new Set(["single", "multiple", "none", "emp"]);

/**
 * Verifies that a group chat row (`kind = 'group'`) exists.
 * 그룹 채팅 행(`kind = 'group'`)이 존재하는지 검증한다.
 */
export async function assertGroupExists(
  db: ISqliteExecutor,
  id: string,
): Promise<void> {
  const rows = await queryRows(
    db,
    idStringRowSchema,
    "SELECT id FROM characters WHERE id = ? AND kind = 'group'",
    [id],
  );
  if (rows.length === 0) throw new Error(`Group chat not found: ${id}`);
}

/**
 * Creates a group chat row (`kind = 'group'`) at the end and returns its ID.
 * 그룹 채팅 행(`kind = 'group'`)을 끝에 추가하고 ID를 반환한다.
 */
export async function createGroup(
  db: ISqliteExecutor,
  name: string,
  onRevision?: (rev: number) => void,
  chaId?: string,
): Promise<string> {
  const id = chaId ?? crypto.randomUUID();
  const payload: JsonObject = {
    chaId: id,
    type: "group",
    name,
    firstMessage: "",
    viewScreen: "none",
    characters: [],
    characterTalks: [],
    characterActive: [],
    globalLore: [],
    autoMode: false,
    useCharacterLore: false,
    emotionImages: [],
    customscript: [],
  };

  await db.transaction(async (tx) => {
    const maxRows = await queryRows(
      tx,
      maxPosRowSchema,
      "SELECT MAX(position) AS maxPos FROM characters",
    );
    const pos = (maxRows[0]?.maxPos ?? -1) + 1;
    const rev = await beginSqliteRevision(tx, "group:create");
    onRevision?.(rev.storageRevision);
    await tx.execute(
      `INSERT INTO characters (id, position, kind, name, image, last_interaction_time, trash_time, data_json, updated_at)
       VALUES (?, ?, 'group', ?, NULL, NULL, NULL, ?, ?)`,
      [id, pos, name, JSON.stringify(payload), Date.now()],
    );
  });

  return id;
}

/**
 * Projects requested group chat fields from a SQLite row, applying protocol defaults for missing fields.
 * SQLite 행에서 요청된 그룹 채팅 필드를 투영하며 누락된 필드에 프로토콜 기본값을 적용한다.
 */
function projectGroupRow<K extends keyof GroupChatFields>(
  row: {
    id: string;
    kind: "character" | "group";
    name: string;
    image: string | null;
    last_interaction_time?: number | null;
    trash_time?: number | null;
    data_json?: string;
  },
  keys: readonly K[],
): Pick<GroupChatFields, K> {
  const full = buildEntityProjectionSource(row, "group");
  const out: JsonObject = {};
  for (const k of keys) {
    const hasValue = Object.hasOwn(full, k);
    let value: JsonValue | undefined;
    if (hasValue) {
      value = full[k];
    } else {
      const defaultValue = groupChatDefault(k);
      if (defaultValue !== undefined) value = jsonValue(defaultValue);
    }
    if (
      k === "viewScreen" &&
      (typeof value !== "string" || !VALID_GROUP_VIEW_SCREENS.has(value))
    ) {
      value = "none";
    }
    if (value !== undefined) out[k] = value;
  }
  return projectRuntimeFields(groupChatFieldsBase(), out, keys);
}

/**
 * Reads only the requested fields of a group chat by ID.
 * ID로 그룹 채팅의 요청된 필드만 읽는다.
 */
export async function readGroup<K extends keyof GroupChatFields>(
  db: ISqliteExecutor,
  id: string,
  keys: readonly [K, ...K[]],
): Promise<Pick<GroupChatFields, K>> {
  const unique = validateGroupChatKeys(keys);
  const rows = await queryCharacterProjectionRows(db, {
    whereClause: "id = ? AND kind = 'group'",
    params: [id],
    keys: unique,
  });
  if (rows.length === 0) throw new Error(`Group chat not found: ${id}`);
  return projectGroupRow(rows[0], unique);
}

/**
 * Batch-reads requested fields for multiple group chats in one query, omitting missing and non-group IDs.
 * 여러 그룹 채팅의 요청된 필드를 단일 쿼리로 일괄 조회하며 없거나 그룹이 아닌 ID는 제외한다.
 */
export async function readManyGroups<K extends keyof GroupChatFields>(
  db: ISqliteExecutor,
  ids: readonly string[],
  keys: readonly K[],
): Promise<Array<Pick<GroupChatFields, K> & { chaId: string }>> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (unique.length === 0) return [];
  const uniqueKeys = validateGroupChatKeys(keys);
  const placeholders = unique.map(() => "?").join(", ");
  const rows = await queryCharacterProjectionRows(db, {
    whereClause: `id IN (${placeholders}) AND kind = 'group'`,
    params: unique,
    keys: uniqueKeys,
  });
  return rows.map((row) => ({
    ...projectGroupRow(row, uniqueKeys),
    chaId: row.id,
  }));
}

/**
 * Partially updates a group chat atomically.
 * 그룹 채팅을 원자적으로 부분 수정한다.
 */
export async function updateGroup(
  db: ISqliteExecutor,
  id: string,
  patch: GroupChatUpdate,
  onRevision?: (rev: number) => void,
): Promise<void> {
  if (Object.keys(patch).length === 0) return;
  validateGroupChatUpdate(id, patch);

  await db.transaction(async (tx) => {
    const rows = await queryRows(
      tx,
      characterFullRowSchema,
      "SELECT * FROM characters WHERE id = ? AND kind = 'group'",
      [id],
    );
    if (rows.length === 0) throw new Error(`Group chat not found: ${id}`);

    const prev = rows[0];
    const previousData = parseJsonObject(JSON.parse(prev.data_json)) ?? {};
    const data = mergeEntityData(previousData, patch, IDENTITY_KEYS);
    const columns = entityUpdateColumns(prev, data);
    const revision = await beginSqliteRevision(tx, "group:update");
    onRevision?.(revision.storageRevision);
    await tx.execute(
      `UPDATE characters
       SET name = ?, image = ?, last_interaction_time = ?, trash_time = ?, data_json = ?, updated_at = ?
       WHERE id = ? AND kind = 'group'`,
      [columns.name, columns.image, columns.lastInteraction, columns.trashTime, JSON.stringify(data), Date.now(), id],
    );
  });
}

