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
import { parseJsonObject } from "../../../shared/protocol/jsonValue.ts";
import { objectProperty } from "../../../shared/protocol/objectProperty.ts";
import type { ISqliteExecutor } from "../adapters/executor.ts";
import { beginSqliteRevision } from "./revision.ts";
import { normalizePagination, projectFields } from "./catalogShared.ts";

// ── Character Domain ─────────────────────────────────────────────────────

/**
 * Counts stored characters and group chats without hydrating documents.
 *
 * @param db - SQLite executor.
 * @returns Total character count.
 */
export async function countCharacters(db: ISqliteExecutor): Promise<number> {
  const rows = await db.query<{ count: number }>(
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
  const rows = await db.query<{
    id: string;
    position: number;
    name: string;
    image: string | null;
    kind: "character" | "group";
    trash_time: number | null;
    last_interaction_time: number | null;
  }>(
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
  const rows = await db.query<{
    id: string;
    name: string;
    image: string | null;
    kind: "character" | "group";
  }>(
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
  const rows = await db.query<{
    id: string;
    name: string;
    image: string | null;
    kind: "character" | "group";
  }>(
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
  const rows = await db.query<{ id: string }>(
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
    const maxRows = await tx.query<{ maxPos: number | null }>(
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
 * Projects requested character fields from a SQLite row, applying protocol
 * defaults for missing fields to match the PostgreSQL driver.
 * SQLite 행에서 요청된 캐릭터 필드를 투영하며, PostgreSQL 드라이버와 일치하도록
 * 누락된 필드에 프로토콜 기본값을 적용합니다.
 *
 * @param row - Raw character row from the `characters` table. `characters` 테이블의 원시 캐릭터 행입니다.
 * @param keys - Field names to project. 투영할 필드 이름 목록입니다.
 * @returns Projected character fields. 투영된 캐릭터 필드입니다.
 */
const IDENTITY_KEYS = new Set(["chaId", "type", "id", "position"]);

function jsonValue(value: unknown): JsonValue {
  return Object.assign([], [value])[0];
}

function projectCharacterRow<K extends keyof CharacterFields>(
  row: {
    id: string;
    kind: "character" | "group";
    name: string;
    image: string | null;
    data_json: string;
  },
  keys: readonly K[],
): Pick<CharacterFields, K> {
  const data = parseJsonObject(JSON.parse(row.data_json)) ?? {};
  const full: JsonObject = {
    ...data,
    chaId: row.id,
    type: row.kind,
    name: row.name,
    image: row.image ?? data.image,
  };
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
  return projectFields<Pick<CharacterFields, K>>(out, keys);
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
  const unique = validateCharacterKeys(keys).map((key) =>
    Object.assign([], [key])[0],
  );
  const rows = await db.query<{
    id: string;
    kind: "character" | "group";
    name: string;
    image: string | null;
    data_json: string;
  }>(
    "SELECT id, kind, name, image, data_json FROM characters WHERE id = ? AND kind = 'character'",
    [id],
  );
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
  const uniqueKeys = validateCharacterKeys(keys).map((key) =>
    Object.assign([], [key])[0],
  );
  const placeholders = unique.map(() => "?").join(", ");
  const rows = await db.query<{
    id: string;
    kind: "character" | "group";
    name: string;
    image: string | null;
    data_json: string;
  }>(
    `SELECT id, kind, name, image, data_json FROM characters WHERE id IN (${placeholders}) AND kind = 'character'`,
    unique,
  );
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
function mergeEntityData(
  previous: JsonObject,
  patch: object,
  immutableKeys: ReadonlySet<string>,
): JsonObject {
  const data: JsonObject = { ...previous };
  for (const [key, value] of Object.entries(patch)) {
    if (immutableKeys.has(key)) continue;
    const patchValue = objectProperty(patch, key);
    if (patchValue === undefined) delete data[key];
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
    const rows = await tx.query<{
      id: string;
      kind: "character" | "group";
      name: string;
      image: string | null;
      last_interaction_time: number | null;
      trash_time: number | null;
      data_json: string;
    }>("SELECT * FROM characters WHERE id = ? AND kind = 'character'", [id]);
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
  const rows = await db.query<{ maxPos: number | null }>(
    "SELECT MAX(position) AS maxPos FROM characters",
  );
  return rows[0]?.maxPos ?? -1;
}

// ── Group Chat Domain ────────────────────────────────────────────────────

const VALID_GROUP_VIEW_SCREENS = new Set(["single", "multiple", "none", "emp"]);

/**
 * Verifies that a group chat row (`kind = 'group'`) exists in SQLite.
 * SQLite에 그룹 채팅 행(`kind = 'group'`)이 존재하는지 검증합니다.
 *
 * @param db - SQLite executor. SQLite 실행기입니다.
 * @param id - Group chat ID. 그룹 채팅 ID입니다.
 */
export async function assertGroupExists(
  db: ISqliteExecutor,
  id: string,
): Promise<void> {
  const rows = await db.query<{ id: string }>(
    "SELECT id FROM characters WHERE id = ? AND kind = 'group'",
    [id],
  );
  if (rows.length === 0) throw new Error(`Group chat not found: ${id}`);
}

/**
 * Creates a new group chat row (`kind = 'group'`) appended at the end and returns its ID.
 * 새 그룹 채팅 행(`kind = 'group'`)을 끝에 추가하고 그 ID를 반환합니다.
 *
 * @param db - SQLite executor. SQLite 실행기입니다.
 * @param name - Display name. 표시 이름입니다.
 * @param onRevision - Optional callback invoked with the new storage revision. 새 저장소 리비전을 전달받는 선택적 콜백입니다.
 * @param chaId - Optional explicit group chat ID. 선택적 명시 그룹 채팅 ID입니다.
 * @returns Created group chat ID. 생성된 그룹 채팅 ID입니다.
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
    const maxRows = await tx.query<{ maxPos: number | null }>(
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
 * Projects requested group chat fields from a SQLite row, applying protocol
 * defaults for missing fields to match the PostgreSQL driver.
 * SQLite 행에서 요청된 그룹 채팅 필드를 투영하며, PostgreSQL 드라이버와 일치하도록
 * 누락된 필드에 프로토콜 기본값을 적용합니다.
 *
 * @param row - Raw group row from the `characters` table. `characters` 테이블의 원시 그룹 행입니다.
 * @param keys - Validated field names to project. 투영할 검증된 필드 이름 목록입니다.
 * @returns Projected group chat fields. 투영된 그룹 채팅 필드입니다.
 */
function projectGroupRow<K extends keyof GroupChatFields>(
  row: {
    id: string;
    kind: "character" | "group";
    name: string;
    image: string | null;
    data_json: string;
  },
  keys: readonly K[],
): Pick<GroupChatFields, K> {
  const data = parseJsonObject(JSON.parse(row.data_json)) ?? {};
  const full: JsonObject = {
    ...data,
    chaId: row.id,
    type: "group",
    name: row.name,
    image: row.image ?? data.image,
  };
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
  return projectFields<Pick<GroupChatFields, K>>(out, keys);
}

/**
 * Reads only the requested fields of a group chat by ID.
 * ID로 그룹 채팅의 요청된 필드만 읽습니다.
 *
 * @param db - SQLite executor. SQLite 실행기입니다.
 * @param id - Group chat ID. 그룹 채팅 ID입니다.
 * @param keys - Non-empty list of fields to project. 투영할 비어 있지 않은 필드 목록입니다.
 * @returns Projected group chat fields. 투영된 그룹 채팅 필드입니다.
 */
export async function readGroup<K extends keyof GroupChatFields>(
  db: ISqliteExecutor,
  id: string,
  keys: readonly [K, ...K[]],
): Promise<Pick<GroupChatFields, K>> {
  const unique = validateGroupChatKeys(keys).map((key) =>
    Object.assign([], [key])[0],
  );
  const rows = await db.query<{
    id: string;
    kind: "character" | "group";
    name: string;
    image: string | null;
    data_json: string;
  }>(
    "SELECT id, kind, name, image, data_json FROM characters WHERE id = ? AND kind = 'group'",
    [id],
  );
  if (rows.length === 0) throw new Error(`Group chat not found: ${id}`);
  return projectGroupRow(rows[0], unique);
}

/**
 * Batch-reads requested fields for multiple group chats in one query; missing and non-group IDs are omitted.
 * 여러 그룹 채팅의 요청된 필드를 단일 쿼리로 일괄 조회하며, 없거나 그룹이 아닌 ID는 제외됩니다.
 *
 * @param db - SQLite executor. SQLite 실행기입니다.
 * @param ids - Group chat IDs to read. 조회할 그룹 채팅 ID 목록입니다.
 * @param keys - Fields to project. 투영할 필드 목록입니다.
 * @returns Projected group chat records. 투영된 그룹 채팅 레코드 목록입니다.
 */
export async function readManyGroups<K extends keyof GroupChatFields>(
  db: ISqliteExecutor,
  ids: readonly string[],
  keys: readonly K[],
): Promise<Array<Pick<GroupChatFields, K> & { chaId: string }>> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (unique.length === 0) return [];
  const uniqueKeys = validateGroupChatKeys(keys).map((key) =>
    Object.assign([], [key])[0],
  );
  const placeholders = unique.map(() => "?").join(", ");
  const rows = await db.query<{
    id: string;
    kind: "character" | "group";
    name: string;
    image: string | null;
    data_json: string;
  }>(
    `SELECT id, kind, name, image, data_json FROM characters WHERE id IN (${placeholders}) AND kind = 'group'`,
    unique,
  );
  return rows.map((row) => ({
    ...projectGroupRow(row, uniqueKeys),
    chaId: row.id,
  }));
}

/**
 * Partially updates a group chat atomically in SQLite.
 * SQLite에서 그룹 채팅을 원자적으로 부분 수정합니다.
 *
 * @param db - SQLite executor. SQLite 실행기입니다.
 * @param id - Group chat ID. 그룹 채팅 ID입니다.
 * @param patch - Partial group chat fields to merge. 병합할 부분 그룹 채팅 필드입니다.
 * @param onRevision - Optional callback invoked with the new storage revision. 새 저장소 리비전을 전달받는 선택적 콜백입니다.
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
    const rows = await tx.query<{
      id: string;
      kind: "character" | "group";
      name: string;
      image: string | null;
      last_interaction_time: number | null;
      trash_time: number | null;
      data_json: string;
    }>("SELECT * FROM characters WHERE id = ? AND kind = 'group'", [id]);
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

