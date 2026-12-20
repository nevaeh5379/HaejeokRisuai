//TODO Files requiring code review
import type {
  NodePostgresCharacterSearchResult,
  NodePostgresMessageSearchResult,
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
import type {
  ChatFields,
  ChatFolder,
  ChatFolderUpdate,
  ChatUpdate,
} from "../../../shared/protocol/domain/chat.ts";
import type { Message } from "../../../shared/protocol/domain/database.ts";
import type { SqlCommitResult } from "../../../shared/protocol/src/sqlCommit.ts";
import type {
  RecentChat,
  SqlCharacterListItem,
  SqlChatListItem,
  SqlChatBranchGraphData,
  SqlChatBranchGraphPage,
  SqlChatBranchReason,
  SqlChatBranchSummary,
  SqlCreateChatBranchInput,
  SqlMessagePage,
} from "../../../shared/storage/src/sqlStorage.ts";
import { StoragePayloadError } from "../../common/storageErrors.ts";
import type { ISqliteExecutor } from "../adapters/executor.ts";
import { beginSqliteRevision } from "./revision.ts";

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
  const payload: Record<string, unknown> = {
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
  const data = JSON.parse(row.data_json) as Record<string, unknown>;
  const full: Record<string, unknown> = {
    ...data,
    chaId: row.id,
    type: row.kind,
    name: row.name,
    image: row.image ?? data.image,
  };
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    const raw = full[k as string];
    let value: unknown = raw === undefined ? characterDefault(k) : raw;
    if (k === "viewScreen" && value !== "emotion" && value !== "imggen") {
      value = "none";
    }
    out[k as string] = value;
  }
  return out as Pick<CharacterFields, K>;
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
  const unique = validateCharacterKeys(keys) as K[];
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
  const uniqueKeys = validateCharacterKeys(keys) as K[];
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
export async function updateCharacter(
  db: ISqliteExecutor,
  id: string,
  patch: CharacterUpdate,
  onRevision?: (rev: number) => void,
): Promise<void> {
  if (!patch || Object.keys(patch).length === 0) return;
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
    const data = JSON.parse(prev.data_json) as Record<string, unknown>;
    for (const [k, v] of Object.entries(patch)) {
      if (k === "chaId" || k === "type") continue;
      if (v === undefined) delete data[k];
      else data[k] = v;
    }

    const name = typeof data.name === "string" ? data.name : prev.name;
    const image = typeof data.image === "string" ? data.image : null;
    const lastInteraction =
      typeof data.lastInteraction === "number"
        ? data.lastInteraction
        : prev.last_interaction_time;
    const trashTime =
      typeof data.trashTime === "number" ? data.trashTime : null;

    const rev = await beginSqliteRevision(tx, "character:update");
    onRevision?.(rev.storageRevision);
    await tx.execute(
      `UPDATE characters
       SET name = ?, image = ?, last_interaction_time = ?, trash_time = ?, data_json = ?, updated_at = ?
       WHERE id = ?`,
      [name, image, lastInteraction, trashTime, JSON.stringify(data), Date.now(), id],
    );

    if ("tags" in patch) {
      await tx.execute("DELETE FROM character_tags WHERE character_id = ?", [id]);
      const tags = Array.isArray(data.tags) ? data.tags : [];
      for (let i = 0; i < tags.length; i++) {
        if (typeof tags[i] === "string") {
          await tx.execute(
            "INSERT INTO character_tags (character_id, position, tag) VALUES (?, ?, ?)",
            [id, i, tags[i]],
          );
        }
      }
    }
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
  const payload: Record<string, unknown> = {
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
  const data = JSON.parse(row.data_json) as Record<string, unknown>;
  const full: Record<string, unknown> = {
    ...data,
    chaId: row.id,
    type: "group",
    name: row.name,
    image: row.image ?? data.image,
  };
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    const raw = full[k as string];
    let value: unknown = raw === undefined ? groupChatDefault(k) : raw;
    if (
      k === "viewScreen" &&
      (typeof value !== "string" || !VALID_GROUP_VIEW_SCREENS.has(value))
    ) {
      value = "none";
    }
    out[k as string] = value;
  }
  return out as Pick<GroupChatFields, K>;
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
  const unique = validateGroupChatKeys(keys) as K[];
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
  const uniqueKeys = validateGroupChatKeys(keys) as K[];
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
  if (!patch || Object.keys(patch).length === 0) return;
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
    const data = JSON.parse(prev.data_json) as Record<string, unknown>;
    for (const [k, v] of Object.entries(patch)) {
      if (k === "chaId" || k === "type") continue;
      if (v === undefined) delete data[k];
      else data[k] = v;
    }

    const name = typeof data.name === "string" ? data.name : prev.name;
    const image = typeof data.image === "string" ? data.image : null;
    const lastInteraction =
      typeof data.lastInteraction === "number"
        ? data.lastInteraction
        : prev.last_interaction_time;
    const trashTime =
      typeof data.trashTime === "number" ? data.trashTime : null;

    const rev = await beginSqliteRevision(tx, "group:update");
    onRevision?.(rev.storageRevision);
    await tx.execute(
      `UPDATE characters
       SET name = ?, image = ?, last_interaction_time = ?, trash_time = ?, data_json = ?, updated_at = ?
       WHERE id = ? AND kind = 'group'`,
      [name, image, lastInteraction, trashTime, JSON.stringify(data), Date.now(), id],
    );
  });
}

// ── Chat Domain ──────────────────────────────────────────────────────────

/**
 * Checks chat existence and throws if missing.
 *
 * @param db - SQLite executor.
 * @param id - Chat ID.
 */
export async function assertChatExists(
  db: ISqliteExecutor,
  id: string,
): Promise<void> {
  const rows = await db.query<{ id: string }>(
    "SELECT id FROM chats WHERE id = ?",
    [id],
  );
  if (rows.length === 0) throw new Error(`Chat not found: ${id}`);
}

/**
 * Reads only the requested fields of a chat by ID.
 *
 * @param db - SQLite executor.
 * @param id - Chat ID.
 * @param keys - Non-empty list of fields to project.
 * @returns Projected chat fields.
 */
export async function readChat<K extends keyof ChatFields>(
  db: ISqliteExecutor,
  id: string,
  keys: readonly [K, ...K[]],
): Promise<Pick<ChatFields, K>> {
  const rows = await db.query<{
    id: string;
    character_id: string;
    position: number;
    name: string;
    folder_id: string | null;
    last_message_time: number | null;
    data_json: string;
  }>("SELECT * FROM chats WHERE id = ?", [id]);
  if (rows.length === 0) throw new Error(`Chat not found: ${id}`);
  const row = rows[0];
  const data = JSON.parse(row.data_json) as Record<string, unknown>;
  const full: Record<string, unknown> = {
    ...data,
    id: row.id,
    position: Number(row.position),
    name: row.name,
    ...(row.folder_id ? { folderId: row.folder_id } : {}),
    ...(row.last_message_time !== null
      ? { lastDate: Number(row.last_message_time) }
      : {}),
  };
  const out: Record<string, unknown> = {};
  for (const k of keys) out[k as string] = full[k as string];
  return out as Pick<ChatFields, K>;
}

/**
 * Reads requested fields for multiple chats in batched SQLite queries; missing IDs are omitted.
 * 여러 채팅의 요청 필드를 배치 SQLite 쿼리로 조회하며, 존재하지 않는 ID는 생략합니다.
 *
 * @param db - SQLite executor. SQLite 실행기입니다.
 * @param ids - Chat IDs to read. 조회할 채팅 ID 목록입니다.
 * @param keys - Chat fields to project. 조회할 채팅 필드 키 목록입니다.
 * @returns Projected chat records ordered by requested IDs. 요청 ID 순서로 정렬된 채팅 필드 목록입니다.
 */
export async function readManyChats<K extends keyof ChatFields>(
  db: ISqliteExecutor,
  ids: readonly string[],
  keys: readonly [K, ...K[]],
): Promise<Array<Pick<ChatFields, K> & { id: string }>> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (unique.length === 0) return [];

  const CHUNK_SIZE = 500;
  const byId = new Map<string, Pick<ChatFields, K> & { id: string }>();
  for (let i = 0; i < unique.length; i += CHUNK_SIZE) {
    const chunk = unique.slice(i, i + CHUNK_SIZE);
    const placeholders = chunk.map(() => "?").join(", ");
    const rows = await db.query<{
      id: string;
      character_id: string;
      position: number;
      name: string;
      folder_id: string | null;
      last_message_time: number | null;
      data_json: string;
    }>(`SELECT * FROM chats WHERE id IN (${placeholders})`, chunk);
    for (const row of rows) {
      const data = JSON.parse(row.data_json) as Record<string, unknown>;
      const full: Record<string, unknown> = {
        ...data,
        id: row.id,
        characterId: row.character_id,
        position: Number(row.position),
        name: row.name,
        ...(row.folder_id ? { folderId: row.folder_id } : {}),
        ...(row.last_message_time !== null
          ? { lastDate: Number(row.last_message_time) }
          : {}),
      };
      const out: Record<string, unknown> = { id: row.id };
      for (const k of keys) out[k as string] = full[k as string];
      byId.set(row.id, out as Pick<ChatFields, K> & { id: string });
    }
  }

  const ordered: Array<Pick<ChatFields, K> & { id: string }> = [];
  for (const id of unique) {
    const item = byId.get(id);
    if (item) ordered.push(item);
  }
  return ordered;
}

/**
 * Partially updates a chat atomically.
 *
 * @param db - SQLite executor.
 * @param id - Chat ID.
 * @param patch - Partial chat fields to merge.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function updateChat(
  db: ISqliteExecutor,
  id: string,
  patch: ChatUpdate,
  onRevision?: (rev: number) => void,
): Promise<void> {
  if (!patch || Object.keys(patch).length === 0) return;

  await db.transaction(async (tx) => {
    const rows = await tx.query<{
      name: string;
      folder_id: string | null;
      last_message_time: number | null;
      data_json: string;
    }>("SELECT name, folder_id, last_message_time, data_json FROM chats WHERE id = ?", [
      id,
    ]);
    if (rows.length === 0) throw new Error(`Chat not found: ${id}`);

    const prev = rows[0];
    const data = JSON.parse(prev.data_json) as Record<string, unknown>;
    for (const [k, v] of Object.entries(patch)) {
      if (k === "id" || k === "position") continue;
      if (v === undefined || (k === "folderId" && v === null)) delete data[k];
      else data[k] = v;
    }

    const name = typeof data.name === "string" ? data.name : prev.name;
    const folderId =
      typeof data.folderId === "string" ? data.folderId : null;
    const lastMessageTime =
      typeof data.lastDate === "number"
        ? data.lastDate
        : prev.last_message_time;

    const rev = await beginSqliteRevision(tx, "chat:update");
    onRevision?.(rev.storageRevision);
    await tx.execute(
      `UPDATE chats SET name = ?, folder_id = ?, last_message_time = ?, data_json = ?, updated_at = ?
       WHERE id = ?`,
      [name, folderId, lastMessageTime, JSON.stringify(data), Date.now(), id],
    );
  });
}

/**
 * Counts chats belonging to a character.
 *
 * @param db - SQLite executor.
 * @param characterId - Owning character ID.
 * @returns Total chat count.
 */
export async function countChats(
  db: ISqliteExecutor,
  characterId: string,
): Promise<number> {
  const rows = await db.query<{ count: number }>(
    "SELECT COUNT(*) AS count FROM chats WHERE character_id = ?",
    [characterId],
  );
  return Number(rows[0]?.count ?? 0);
}

/**
 * Lists chat IDs and positions for a character with optional pagination.
 *
 * @param db - SQLite executor.
 * @param characterId - Owning character ID.
 * @param options - Optional offset and limit.
 * @returns Ordered chat position entries.
 */
export async function listChats(
  db: ISqliteExecutor,
  characterId: string,
  options?: { offset?: number; limit?: number },
): Promise<SqlChatListItem[]> {
  const offset = Math.max(0, Math.floor(Number(options?.offset ?? 0)));
  const hasLimit = options?.limit !== undefined;
  const limit = hasLimit ? Math.max(0, Math.floor(Number(options.limit))) : -1;
  if (hasLimit && limit === 0) return [];

  const rows = await db.query<{
    id: string;
    position: number;
    name: string | null;
    folder_id: string | null;
    last_message_time: number | null;
  }>(
    `SELECT id, position, name, folder_id, last_message_time FROM chats
     WHERE character_id = ?
     ORDER BY position ASC, id ASC LIMIT ? OFFSET ?`,
    [characterId, limit, offset],
  );
  return rows.map((r) => ({
    id: r.id,
    position: Number(r.position),
    name: r.name ?? "",
    folderId: r.folder_id ?? undefined,
    lastDate:
      r.last_message_time == null ? undefined : Number(r.last_message_time),
  }));
}

/**
 * Creates a new chat for a character and returns its ID.
 *
 * @param db - SQLite executor.
 * @param characterId - Owning character ID.
 * @param name - Chat display name.
 * @param position - Optional zero-based insertion position.
 * @param onRevision - Optional callback invoked with the new storage revision.
 * @returns Generated chat ID.
 */
export async function createChat(
  db: ISqliteExecutor,
  characterId: string,
  name: string,
  position?: number,
  onRevision?: (rev: number) => void,
): Promise<string> {
  const id = crypto.randomUUID();
  const payload = { id, name, note: "", localLore: [] };

  await db.transaction(async (tx) => {
    const maxRows = await tx.query<{ maxPos: number | null }>(
      "SELECT MAX(position) AS maxPos FROM chats WHERE character_id = ?",
      [characterId],
    );
    const maxPos = maxRows[0]?.maxPos ?? -1;
    const insertPos = position === undefined ? maxPos + 1 : position;
    if (position !== undefined) {
      await tx.execute(
        "UPDATE chats SET position = position + 1 WHERE character_id = ? AND position >= ?",
        [characterId, position],
      );
    }
    const rev = await beginSqliteRevision(tx, "chat:create");
    onRevision?.(rev.storageRevision);
    await tx.execute(
      `INSERT INTO chats (id, character_id, position, name, folder_id, last_message_time, data_json, updated_at)
       VALUES (?, ?, ?, ?, NULL, NULL, ?, ?)`,
      [id, characterId, insertPos, name, JSON.stringify(payload), Date.now()],
    );
  });

  return id;
}

/**
 * Deletes a chat and its owned messages/branches atomically.
 *
 * @param db - SQLite executor.
 * @param id - Chat ID.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function deleteChat(
  db: ISqliteExecutor,
  id: string,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction(async (tx) => {
    const rows = await tx.query<{ character_id: string; position: number }>(
      "SELECT character_id, position FROM chats WHERE id = ?",
      [id],
    );
    if (rows.length === 0) throw new Error(`Chat not found: ${id}`);
    const rev = await beginSqliteRevision(tx, "chat:delete");
    onRevision?.(rev.storageRevision);
    await tx.execute("DELETE FROM chats WHERE id = ?", [id]);
    await tx.execute(
      "UPDATE chats SET position = position - 1 WHERE character_id = ? AND position > ?",
      [rows[0].character_id, rows[0].position],
    );
  });
}

/**
 * Moves a chat to a new zero-based position within its owning character atomically.
 *
 * @param db - SQLite executor.
 * @param id - Chat ID.
 * @param position - Target zero-based position.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function moveChat(
  db: ISqliteExecutor,
  id: string,
  position: number,
  onRevision?: (rev: number) => void,
): Promise<void> {
  if (!Number.isInteger(position) || position < 0) {
    throw new StoragePayloadError("position must be a non-negative integer");
  }
  await db.transaction(async (tx) => {
    const targetRows = await tx.query<{ character_id: string }>(
      "SELECT character_id FROM chats WHERE id = ?",
      [id],
    );
    if (targetRows.length === 0) throw new Error(`Chat not found: ${id}`);
    const characterId = targetRows[0].character_id;

    const siblings = await tx.query<{ id: string }>(
      "SELECT id FROM chats WHERE character_id = ? ORDER BY position ASC, id ASC",
      [characterId],
    );
    const idx = siblings.findIndex((s) => s.id === id);
    if (position >= siblings.length) {
      throw new StoragePayloadError(
        `Invalid position: must not exceed ${siblings.length - 1}`,
      );
    }
    if (idx === position) return;

    const ordered = siblings.map((s) => s.id);
    const [moved] = ordered.splice(idx, 1);
    ordered.splice(position, 0, moved);

    const rev = await beginSqliteRevision(tx, "chat:move");
    onRevision?.(rev.storageRevision);
    for (let i = 0; i < ordered.length; i++) {
      await tx.execute("UPDATE chats SET position = ? WHERE id = ?", [
        i,
        ordered[i],
      ]);
    }
  });
}

/**
 * Returns the maximum chat position for a character, or `-1` if it has no chats.
 *
 * @param db - SQLite executor.
 * @param characterId - Owning character ID.
 * @returns Maximum zero-based position or `-1`.
 */
export async function maxChatPosition(
  db: ISqliteExecutor,
  characterId: string,
): Promise<number> {
  const rows = await db.query<{ maxPos: number | null }>(
    "SELECT MAX(position) AS maxPos FROM chats WHERE character_id = ?",
    [characterId],
  );
  return rows[0]?.maxPos ?? -1;
}

/**
 * Normalizes a raw `chatFolders` JSON array into valid {@link ChatFolder} entries.
 * 원시 `chatFolders` JSON 배열을 유효한 {@link ChatFolder} 항목 목록으로 정규화합니다.
 *
 * @param raw - Raw `chatFolders` value from `characters.data_json`. `characters.data_json`의 원시 `chatFolders` 값입니다.
 * @returns Normalized folder list. 정규화된 폴더 목록입니다.
 */
function normalizeChatFolders(raw: unknown): ChatFolder[] {
  if (!Array.isArray(raw)) return [];
  const folders: ChatFolder[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    if (typeof entry.id !== "string" || entry.id.length === 0) continue;
    folders.push({
      id: entry.id,
      ...(typeof entry.name === "string" ? { name: entry.name } : {}),
      ...(typeof entry.color === "string" ? { color: entry.color } : {}),
      folded: Boolean(entry.folded),
    });
  }
  return folders;
}

/**
 * Lists chat folders belonging to a character in stored order.
 * 캐릭터에 속한 채팅 폴더 목록을 저장된 순서대로 조회합니다.
 *
 * @param db - SQLite executor. SQLite 실행기입니다.
 * @param characterId - Owning character ID. 소유 캐릭터 ID입니다.
 * @returns Ordered chat folders. 정렬된 채팅 폴더 목록입니다.
 */
export async function listChatFolders(
  db: ISqliteExecutor,
  characterId: string,
): Promise<ChatFolder[]> {
  const rows = await db.query<{ data_json: string }>(
    "SELECT data_json FROM characters WHERE id = ?",
    [characterId],
  );
  if (rows.length === 0) return [];
  const data = JSON.parse(rows[0].data_json) as Record<string, unknown>;
  return normalizeChatFolders(data.chatFolders);
}

/**
 * Creates a chat folder on a character and returns it.
 * 캐릭터에 채팅 폴더를 생성하고 반환합니다.
 *
 * @param db - SQLite executor. SQLite 실행기입니다.
 * @param characterId - Owning character ID. 소유 캐릭터 ID입니다.
 * @param name - Display name of the folder. 폴더 표시 이름입니다.
 * @param position - Optional zero-based insertion index. 선택적 0-기반 삽입 위치입니다.
 * @param onRevision - Optional callback invoked with the new storage revision. 새 저장소 리비전으로 호출되는 선택적 콜백입니다.
 * @returns Created chat folder. 생성된 채팅 폴더입니다.
 */
export async function createChatFolder(
  db: ISqliteExecutor,
  characterId: string,
  name: string,
  position?: number,
  onRevision?: (rev: number) => void,
): Promise<ChatFolder> {
  if (
    position !== undefined &&
    (!Number.isInteger(position) || position < 0)
  ) {
    throw new Error("Invalid position: must be a non-negative integer");
  }
  const created: ChatFolder = {
    id: crypto.randomUUID(),
    name,
    folded: false,
  };

  await db.transaction(async (tx) => {
    const rows = await tx.query<{ data_json: string }>(
      "SELECT data_json FROM characters WHERE id = ?",
      [characterId],
    );
    if (rows.length === 0) {
      throw new Error(`Character not found: ${characterId}`);
    }
    const data = JSON.parse(rows[0].data_json) as Record<string, unknown>;
    const folders = normalizeChatFolders(data.chatFolders);
    if (position !== undefined && position > folders.length) {
      throw new Error(`Invalid position: must not exceed ${folders.length}`);
    }
    folders.splice(position ?? folders.length, 0, created);
    data.chatFolders = folders;

    const rev = await beginSqliteRevision(tx, "chat:folder:create");
    onRevision?.(rev.storageRevision);
    await tx.execute(
      "UPDATE characters SET data_json = ?, updated_at = ? WHERE id = ?",
      [JSON.stringify(data), Date.now(), characterId],
    );
  });

  return created;
}

/**
 * Updates fields on an existing chat folder and cascades ID renames to chats.
 * 기존 채팅 폴더의 필드를 수정하고 ID 변경 시 채팅 참조에도 반영합니다.
 *
 * @param db - SQLite executor. SQLite 실행기입니다.
 * @param characterId - Owning character ID. 소유 캐릭터 ID입니다.
 * @param folderId - Target folder ID. 대상 폴더 ID입니다.
 * @param patch - Partial folder fields to update. 수정할 폴더 필드입니다.
 * @param onRevision - Optional callback invoked with the new storage revision. 새 저장소 리비전으로 호출되는 선택적 콜백입니다.
 */
export async function updateChatFolder(
  db: ISqliteExecutor,
  characterId: string,
  folderId: string,
  patch: ChatFolderUpdate,
  onRevision?: (rev: number) => void,
): Promise<void> {
  if (!patch || Object.keys(patch).length === 0) return;

  await db.transaction(async (tx) => {
    const rows = await tx.query<{ data_json: string }>(
      "SELECT data_json FROM characters WHERE id = ?",
      [characterId],
    );
    if (rows.length === 0) {
      throw new Error(`Chat folder not found: ${characterId}/${folderId}`);
    }
    const data = JSON.parse(rows[0].data_json) as Record<string, unknown>;
    const folders = normalizeChatFolders(data.chatFolders);
    const idx = folders.findIndex((f) => f.id === folderId);
    if (idx === -1) {
      throw new Error(`Chat folder not found: ${characterId}/${folderId}`);
    }
    if (
      patch.id !== undefined &&
      patch.id !== folderId &&
      folders.some((f) => f.id === patch.id)
    ) {
      throw new Error(`Chat folder already exists: ${characterId}/${patch.id}`);
    }

    const prev = folders[idx];
    const next: ChatFolder = {
      id: patch.id ?? prev.id,
      folded: patch.folded ?? prev.folded,
    };
    const nextName = "name" in patch ? patch.name : prev.name;
    if (nextName !== undefined) next.name = nextName;
    const nextColor = "color" in patch ? patch.color : prev.color;
    if (nextColor !== undefined) next.color = nextColor;

    folders[idx] = next;
    data.chatFolders = folders;

    const now = Date.now();
    const rev = await beginSqliteRevision(tx, "chat:folder:update");
    onRevision?.(rev.storageRevision);
    await tx.execute(
      "UPDATE characters SET data_json = ?, updated_at = ? WHERE id = ?",
      [JSON.stringify(data), now, characterId],
    );

    if (patch.id !== undefined && patch.id !== folderId) {
      const affectedChats = await tx.query<{ id: string; data_json: string }>(
        "SELECT id, data_json FROM chats WHERE character_id = ? AND folder_id = ?",
        [characterId, folderId],
      );
      for (const chatRow of affectedChats) {
        const chatData = JSON.parse(chatRow.data_json) as Record<
          string,
          unknown
        >;
        chatData.folderId = patch.id;
        await tx.execute(
          "UPDATE chats SET folder_id = ?, data_json = ?, updated_at = ? WHERE id = ?",
          [patch.id, JSON.stringify(chatData), now, chatRow.id],
        );
      }
    }
  });
}

/**
 * Deletes a chat folder and clears `folderId` on chats belonging to it.
 * 채팅 폴더를 삭제하고 해당 폴더에 속한 채팅의 `folderId`를 비웁니다.
 *
 * @param db - SQLite executor. SQLite 실행기입니다.
 * @param characterId - Owning character ID. 소유 캐릭터 ID입니다.
 * @param folderId - Target folder ID. 대상 폴더 ID입니다.
 * @param onRevision - Optional callback invoked with the new storage revision. 새 저장소 리비전으로 호출되는 선택적 콜백입니다.
 */
export async function deleteChatFolder(
  db: ISqliteExecutor,
  characterId: string,
  folderId: string,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction(async (tx) => {
    const rows = await tx.query<{ data_json: string }>(
      "SELECT data_json FROM characters WHERE id = ?",
      [characterId],
    );
    if (rows.length === 0) {
      throw new Error(`Chat folder not found: ${characterId}/${folderId}`);
    }
    const data = JSON.parse(rows[0].data_json) as Record<string, unknown>;
    const folders = normalizeChatFolders(data.chatFolders);
    const idx = folders.findIndex((f) => f.id === folderId);
    if (idx === -1) {
      throw new Error(`Chat folder not found: ${characterId}/${folderId}`);
    }
    folders.splice(idx, 1);
    data.chatFolders = folders;

    const now = Date.now();
    const rev = await beginSqliteRevision(tx, "chat:folder:delete");
    onRevision?.(rev.storageRevision);
    await tx.execute(
      "UPDATE characters SET data_json = ?, updated_at = ? WHERE id = ?",
      [JSON.stringify(data), now, characterId],
    );

    const affectedChats = await tx.query<{ id: string; data_json: string }>(
      "SELECT id, data_json FROM chats WHERE character_id = ? AND folder_id = ?",
      [characterId, folderId],
    );
    for (const chatRow of affectedChats) {
      const chatData = JSON.parse(chatRow.data_json) as Record<string, unknown>;
      delete chatData.folderId;
      await tx.execute(
        "UPDATE chats SET folder_id = NULL, data_json = ?, updated_at = ? WHERE id = ?",
        [JSON.stringify(chatData), now, chatRow.id],
      );
    }
  });
}

/**
 * Moves a chat folder to a new zero-based position within its owning character.
 * 소유 캐릭터 내에서 채팅 폴더를 새 0-기반 위치로 이동합니다.
 *
 * @param db - SQLite executor. SQLite 실행기입니다.
 * @param characterId - Owning character ID. 소유 캐릭터 ID입니다.
 * @param folderId - Target folder ID. 대상 폴더 ID입니다.
 * @param position - Target zero-based position. 목표 0-기반 위치입니다.
 * @param onRevision - Optional callback invoked with the new storage revision. 새 저장소 리비전으로 호출되는 선택적 콜백입니다.
 */
export async function moveChatFolder(
  db: ISqliteExecutor,
  characterId: string,
  folderId: string,
  position: number,
  onRevision?: (rev: number) => void,
): Promise<void> {
  if (!Number.isInteger(position) || position < 0) {
    throw new Error("Invalid position: must be a non-negative integer");
  }

  await db.transaction(async (tx) => {
    const rows = await tx.query<{ data_json: string }>(
      "SELECT data_json FROM characters WHERE id = ?",
      [characterId],
    );
    if (rows.length === 0) {
      throw new Error(`Chat folder not found: ${characterId}/${folderId}`);
    }
    const data = JSON.parse(rows[0].data_json) as Record<string, unknown>;
    const folders = normalizeChatFolders(data.chatFolders);
    const idx = folders.findIndex((f) => f.id === folderId);
    if (idx === -1) {
      throw new Error(`Chat folder not found: ${characterId}/${folderId}`);
    }
    if (position >= folders.length) {
      throw new Error(
        `Invalid position: must not exceed ${folders.length - 1}`,
      );
    }
    if (idx === position) return;

    const [moved] = folders.splice(idx, 1);
    folders.splice(position, 0, moved);
    data.chatFolders = folders;

    const rev = await beginSqliteRevision(tx, "chat:folder:move");
    onRevision?.(rev.storageRevision);
    await tx.execute(
      "UPDATE characters SET data_json = ?, updated_at = ? WHERE id = ?",
      [JSON.stringify(data), Date.now(), characterId],
    );
  });
}

/**
 * Lists recent chats across non-trashed characters, pinning `activeChatId` first.
 *
 * @param db - SQLite executor.
 * @param rawLimit - Maximum results (default 50, capped at 100).
 * @param activeChatId - Optional chat ID to pin at the top.
 * @returns Ordered recent chat summaries.
 */
export async function listRecentChats(
  db: ISqliteExecutor,
  rawLimit?: number,
  activeChatId?: string,
): Promise<RecentChat[]> {
  const parsed = Number.parseInt(String(rawLimit ?? 50), 10);
  const limit = Number.isSafeInteger(parsed)
    ? Math.min(Math.max(parsed, 1), 100)
    : 50;
  const active = activeChatId ?? null;

  const rows = await db.query<{
    character_id: string;
    character_name: string;
    character_image: string | null;
    character_kind: "character" | "group";
    chat_id: string;
    chat_position: number;
    chat_name: string;
    folder_id: string | null;
    last_message_time: number | null;
    last_message_text: string | null;
  }>(
    `SELECT ch.character_id,
            c.name AS character_name,
            c.image AS character_image,
            c.kind AS character_kind,
            ch.id AS chat_id,
            ch.position AS chat_position,
            ch.name AS chat_name,
            ch.folder_id,
            ch.last_message_time,
            (SELECT m.content_text FROM messages m
             WHERE m.chat_id = ch.id
             ORDER BY m.position DESC, COALESCE(m.sent_time, 0) DESC, m.id DESC
             LIMIT 1) AS last_message_text
     FROM chats ch
     JOIN characters c ON c.id = ch.character_id
     WHERE c.trash_time IS NULL
     ORDER BY CASE WHEN ch.id = ? THEN 1 ELSE 0 END DESC,
              COALESCE(ch.last_message_time, c.last_interaction_time, 0) DESC,
              ch.id ASC
     LIMIT ?`,
    [active, limit],
  );

  return rows.map((r) => ({
    characterId: r.character_id,
    characterName: r.character_name,
    characterImage: r.character_image ?? null,
    characterType: r.character_kind,
    chatId: r.chat_id,
    chatPosition: Number(r.chat_position),
    chatName: r.chat_name,
    folderId: r.folder_id ?? null,
    lastDate:
      r.last_message_time === null ? null : Number(r.last_message_time),
    lastMessage: r.last_message_text ?? "",
  }));
}

// ── Branch & Message Helpers ─────────────────────────────────────────────

interface BranchRow {
  id: string;
  chat_id: string;
  parent_branch_id: string | null;
  fork_message_id: string | null;
  head_message_id: string | null;
  reason: SqlChatBranchReason;
  created_at: number;
}

function mapBranch(row: BranchRow): SqlChatBranchSummary {
  return {
    id: row.id,
    chatId: row.chat_id,
    ...(row.parent_branch_id ? { parentBranchId: row.parent_branch_id } : {}),
    ...(row.fork_message_id ? { forkMessageId: row.fork_message_id } : {}),
    ...(row.head_message_id ? { headMessageId: row.head_message_id } : {}),
    reason: row.reason,
    createdAt: Number(row.created_at ?? 0),
  };
}

/**
 * Ensures the root branch, linear message links, and active branch pointer exist for a chat.
 *
 * @param tx - SQLite executor.
 * @param chatId - Chat ID.
 * @returns Active branch ID, or `null` if the chat does not exist.
 */
export async function ensureChatBranchGraph(
  tx: ISqliteExecutor,
  chatId: string,
): Promise<string | null> {
  const existing = await tx.query<{ branch_id: string }>(
    "SELECT branch_id FROM chat_active_branches WHERE chat_id = ?",
    [chatId],
  );
  if (existing.length > 0) return existing[0].branch_id;

  const chatRows = await tx.query<{ id: string }>(
    "SELECT id FROM chats WHERE id = ?",
    [chatId],
  );
  if (chatRows.length === 0) return null;

  const rootId = `${chatId}:root`;
  const msgs = await tx.query<{ id: string }>(
    "SELECT id FROM messages WHERE chat_id = ? ORDER BY position ASC, id ASC",
    [chatId],
  );
  const headId = msgs.length > 0 ? msgs[msgs.length - 1].id : null;

  await tx.execute(
    `INSERT OR IGNORE INTO chat_branches (chat_id, id, parent_branch_id, fork_message_id, head_message_id, reason, created_at)
     VALUES (?, ?, NULL, NULL, ?, 'root', 0)`,
    [chatId, rootId, headId],
  );

  for (let i = 0; i < msgs.length; i++) {
    const parentId = i === 0 ? null : msgs[i - 1].id;
    await tx.execute(
      `INSERT OR IGNORE INTO message_branch_links (chat_id, message_id, parent_message_id, origin_branch_id)
       VALUES (?, ?, ?, ?)`,
      [chatId, msgs[i].id, parentId, rootId],
    );
  }

  await tx.execute(
    "INSERT OR IGNORE INTO chat_active_branches (chat_id, branch_id) VALUES (?, ?)",
    [chatId, rootId],
  );

  return rootId;
}

/**
 * Upserts a message row and links it to the active branch inside a transaction.
 *
 * @param tx - Active transactional SQLite executor.
 * @param chatId - Owning chat ID.
 * @param messageId - Message ID.
 * @param position - Zero-based message position.
 * @param message - Message payload.
 */
export async function upsertMessageInTrx(
  tx: ISqliteExecutor,
  chatId: string,
  messageId: string,
  position: number,
  message: Record<string, unknown>,
): Promise<void> {
  const gen = message.generationInfo as Record<string, unknown> | undefined;
  const contentText = typeof message.data === "string" ? message.data : null;
  const sentTime = typeof message.time === "number" ? message.time : null;

  await tx.execute(
    `INSERT INTO messages (chat_id, id, position, role, content_text, sent_time, sender_name, model, input_tokens, output_tokens, data_json, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(chat_id, id) DO UPDATE SET
       position = excluded.position,
       role = excluded.role,
       content_text = excluded.content_text,
       sent_time = excluded.sent_time,
       sender_name = excluded.sender_name,
       model = excluded.model,
       input_tokens = excluded.input_tokens,
       output_tokens = excluded.output_tokens,
       data_json = excluded.data_json,
       updated_at = excluded.updated_at`,
    [
      chatId,
      messageId,
      position,
      message.role === "user" ? "user" : "char",
      contentText,
      sentTime,
      typeof message.name === "string" ? message.name : null,
      typeof gen?.model === "string" ? gen.model : null,
      typeof gen?.inputTokens === "number" ? gen.inputTokens : null,
      typeof gen?.outputTokens === "number" ? gen.outputTokens : null,
      JSON.stringify(message),
      Date.now(),
    ],
  );

  if (sentTime !== null) {
    await tx.execute(
      `UPDATE chats SET last_message_time = MAX(COALESCE(last_message_time, 0), ?), updated_at = ?
       WHERE id = ?`,
      [sentTime, Date.now(), chatId],
    );
  }

  const activeBranchId = await ensureChatBranchGraph(tx, chatId);
  if (!activeBranchId) return;

  const existingLink = await tx.query<{ message_id: string }>(
    "SELECT message_id FROM message_branch_links WHERE chat_id = ? AND message_id = ?",
    [chatId, messageId],
  );
  if (existingLink.length === 0) {
    const branchRows = await tx.query<{ head_message_id: string | null }>(
      "SELECT head_message_id FROM chat_branches WHERE chat_id = ? AND id = ?",
      [chatId, activeBranchId],
    );
    const parentId = branchRows[0]?.head_message_id ?? null;
    await tx.execute(
      `INSERT INTO message_branch_links (chat_id, message_id, parent_message_id, origin_branch_id)
       VALUES (?, ?, ?, ?)`,
      [chatId, messageId, parentId, activeBranchId],
    );
    await tx.execute(
      "UPDATE chat_branches SET head_message_id = ? WHERE chat_id = ? AND id = ?",
      [messageId, chatId, activeBranchId],
    );
  }
}

/**
 * Detaches a message from the branch graph before deleting it.
 *
 * @param tx - Active transactional SQLite executor.
 * @param chatId - Chat ID.
 * @param messageId - Message ID being removed.
 */
export async function detachMessageFromBranch(
  tx: ISqliteExecutor,
  chatId: string,
  messageId: string,
): Promise<void> {
  const removed = await tx.query<{ parent_message_id: string | null }>(
    "SELECT parent_message_id FROM message_branch_links WHERE chat_id = ? AND message_id = ?",
    [chatId, messageId],
  );
  const parentId = removed[0]?.parent_message_id ?? null;

  await tx.execute(
    "UPDATE message_branch_links SET parent_message_id = ? WHERE chat_id = ? AND parent_message_id = ?",
    [parentId, chatId, messageId],
  );
  await tx.execute(
    "UPDATE chat_branches SET head_message_id = ? WHERE chat_id = ? AND head_message_id = ?",
    [parentId, chatId, messageId],
  );
  await tx.execute(
    "UPDATE chat_branches SET fork_message_id = NULL WHERE chat_id = ? AND fork_message_id = ?",
    [chatId, messageId],
  );
  await tx.execute(
    "DELETE FROM message_branch_links WHERE chat_id = ? AND message_id = ?",
    [chatId, messageId],
  );
}

/**
 * Saves one message atomically with revision tracking.
 *
 * @param db - SQLite executor.
 * @param chatId - Owning chat ID.
 * @param message - Message payload including position.
 * @param onRevision - Optional callback invoked with the new storage revision.
 * @returns Commit result containing the new revision.
 */
export async function saveMessage(
  db: ISqliteExecutor,
  chatId: string,
  message: Message & { position: number },
  onRevision?: (rev: number) => void,
): Promise<SqlCommitResult> {
  const messageId =
    typeof message.chatId === "string" && message.chatId.length > 0
      ? message.chatId
      : (message as { id?: string }).id;
  if (!messageId) {
    throw new StoragePayloadError("message must have a non-empty chatId");
  }
  return db.transaction(async (tx) => {
    const rev = await beginSqliteRevision(tx, "message:save");
    onRevision?.(rev.storageRevision);
    await upsertMessageInTrx(
      tx,
      chatId,
      messageId,
      message.position ?? 0,
      message as unknown as Record<string, unknown>,
    );
    return { revision: rev.storageRevision };
  });
}

/**
 * Deletes a message from a chat atomically, detaching it from the branch graph first.
 *
 * @param db - SQLite executor.
 * @param chatId - Owning chat ID.
 * @param messageId - Message ID to delete.
 * @param onRevision - Optional callback invoked with the new storage revision.
 * @returns Commit result containing the new revision.
 */
export async function deleteMessage(
  db: ISqliteExecutor,
  chatId: string,
  messageId: string,
  onRevision?: (rev: number) => void,
): Promise<SqlCommitResult> {
  return db.transaction(async (tx) => {
    const rev = await beginSqliteRevision(tx, "message:delete");
    onRevision?.(rev.storageRevision);
    await detachMessageFromBranch(tx, chatId, messageId);
    await tx.execute("DELETE FROM messages WHERE chat_id = ? AND id = ?", [
      chatId,
      messageId,
    ]);
    return { revision: rev.storageRevision };
  });
}

async function loadBranchPathPage(
  db: ISqliteExecutor,
  chatId: string,
  branchId: string,
  options: { before?: number; limit?: number } = {},
): Promise<SqlMessagePage> {
  const countRows = await db.query<{ total: number }>(
    `WITH RECURSIVE branch_path(message_id) AS (
       SELECT head_message_id FROM chat_branches WHERE chat_id = ? AND id = ?
       UNION ALL
       SELECT links.parent_message_id
       FROM branch_path path
       JOIN message_branch_links links
         ON links.chat_id = ? AND links.message_id = path.message_id
       WHERE links.parent_message_id IS NOT NULL
     )
     SELECT COUNT(message_id) AS total FROM branch_path`,
    [chatId, branchId, chatId],
  );
  const total = Number(countRows[0]?.total ?? 0);
  const end =
    options.before === undefined
      ? total
      : Math.max(0, Math.min(total, Math.floor(Number(options.before) || 0)));
  const requestedLimit =
    options.limit === undefined
      ? end
      : Math.max(1, Math.floor(Number(options.limit) || 1));
  const offset = Math.max(0, end - requestedLimit);
  const pageSize = Math.max(0, end - offset);
  if (pageSize === 0) {
    return { messages: [], offset, total, hasMore: offset > 0 };
  }

  const rows = await db.query<{ data_json: string }>(
    `WITH RECURSIVE branch_path(message_id, depth) AS (
       SELECT head_message_id, 0 FROM chat_branches WHERE chat_id = ? AND id = ?
       UNION ALL
       SELECT links.parent_message_id, path.depth + 1
       FROM branch_path path
       JOIN message_branch_links links
         ON links.chat_id = ? AND links.message_id = path.message_id
       WHERE links.parent_message_id IS NOT NULL
     )
     SELECT m.data_json
     FROM branch_path p
     JOIN messages m ON m.chat_id = ? AND m.id = p.message_id
     ORDER BY p.depth DESC
     LIMIT ? OFFSET ?`,
    [chatId, branchId, chatId, chatId, pageSize, offset],
  );

  return {
    messages: rows.map((r) => JSON.parse(r.data_json) as Message),
    offset,
    total,
    hasMore: offset > 0,
  };
}

/**
 * Lists all messages on the active branch of a chat.
 *
 * @param db - SQLite executor.
 * @param chatId - Chat ID.
 * @returns Ordered messages along the active branch.
 */
export async function listMessages(
  db: ISqliteExecutor,
  chatId: string,
): Promise<Message[]> {
  return db.transaction(async (tx) => {
    const branchId = await ensureChatBranchGraph(tx, chatId);
    if (!branchId) return [];
    const page = await loadBranchPathPage(tx, chatId, branchId);
    return page.messages;
  });
}

/**
 * Lists active-branch messages for multiple chats in a single SQLite transaction.
 * 단일 SQLite 트랜잭션에서 여러 채팅의 활성 브랜치 메시지를 일괄 조회합니다.
 *
 * @param db - SQLite executor. SQLite 실행기입니다.
 * @param chatIds - Chat IDs to query. 조회할 채팅 ID 목록입니다.
 * @returns Map of chat ID to ordered active-branch messages. 채팅 ID별 활성 브랜치 메시지 배열 맵입니다.
 */
export async function listMessagesMany(
  db: ISqliteExecutor,
  chatIds: readonly string[],
): Promise<Record<string, Message[]>> {
  const uniqueIds = [
    ...new Set(chatIds.filter((id) => typeof id === "string" && id.trim().length > 0)),
  ];
  const result: Record<string, Message[]> = {};
  for (const id of uniqueIds) {
    result[id] = [];
  }
  if (uniqueIds.length === 0) return result;

  return db.transaction(async (tx) => {
    for (const chatId of uniqueIds) {
      const branchId = await ensureChatBranchGraph(tx, chatId);
      if (!branchId) continue;
      const page = await loadBranchPathPage(tx, chatId, branchId);
      result[chatId] = page.messages;
    }
    return result;
  });
}

/**
 * Loads a paginated slice of messages on the active branch of a chat.
 *
 * @param db - SQLite executor.
 * @param chatId - Chat ID.
 * @param before - Optional exclusive upper message index.
 * @param limit - Maximum number of messages to return.
 * @returns Paginated message result.
 */
export async function pageMessages(
  db: ISqliteExecutor,
  chatId: string,
  before: number | undefined,
  limit: number,
): Promise<SqlMessagePage> {
  return db.transaction(async (tx) => {
    const branchId = await ensureChatBranchGraph(tx, chatId);
    if (!branchId) return { messages: [], offset: 0, total: 0, hasMore: false };
    return loadBranchPathPage(tx, chatId, branchId, { before, limit });
  });
}

/**
 * Searches messages across active and/or cold storage using case-insensitive substring matching.
 *
 * @param db - SQLite executor.
 * @param rawQuery - Search query string.
 * @param scope - Search scope (`"all"`, `"active"`, or `"cold"`).
 * @param rawLimit - Maximum results (default 50, capped at 500).
 * @returns Matching search results with snippets.
 */
export async function searchMessages(
  db: ISqliteExecutor,
  rawQuery: string,
  scope: "all" | "active" | "cold" = "all",
  rawLimit = 50,
): Promise<NodePostgresMessageSearchResult[]> {
  const query = typeof rawQuery === "string" ? rawQuery.trim() : "";
  if (!query) {
    throw new StoragePayloadError("search query must be a non-empty string");
  }
  const limit = Math.min(Math.max(1, Math.floor(Number(rawLimit) || 50)), 500);
  const pattern = `%${query.toLowerCase()}%`;
  const results: NodePostgresMessageSearchResult[] = [];

  if (scope === "all" || scope === "active") {
    const activeRows = await db.query<{
      character_id: string | null;
      character_name: string | null;
      chat_id: string;
      chat_name: string;
      message_id: string;
      position: number;
      role: "user" | "char";
      sent_time: number | null;
      sender_name: string | null;
      content_text: string;
    }>(
      `SELECT ch.character_id, c.name AS character_name, m.chat_id, ch.name AS chat_name,
              m.id AS message_id, m.position, m.role, m.sent_time, m.sender_name, m.content_text
       FROM messages m
       JOIN chats ch ON ch.id = m.chat_id
       LEFT JOIN characters c ON c.id = ch.character_id
       WHERE m.content_text IS NOT NULL AND LOWER(m.content_text) LIKE ?
       ORDER BY COALESCE(m.sent_time, 0) DESC
       LIMIT ?`,
      [pattern, limit],
    );
    for (const r of activeRows) {
      results.push({
        storageState: "active",
        archiveId: null,
        characterId: r.character_id,
        characterName: r.character_name,
        chatId: r.chat_id,
        chatName: r.chat_name,
        messageId: r.message_id,
        position: Number(r.position),
        role: r.role,
        sentTime: r.sent_time === null ? null : Number(r.sent_time),
        senderName: r.sender_name,
        snippet: r.content_text.slice(0, 200),
      });
    }
  }

  if (scope === "all" || scope === "cold") {
    const remaining = limit - results.length;
    if (remaining > 0) {
      const coldRows = await db.query<{
        archive_id: string;
        message_id: string;
        position: number;
        role: "user" | "char";
        sent_time: number | null;
        sender_name: string | null;
        content_text: string;
      }>(
        `SELECT archive_id, message_id, position, role, sent_time, sender_name, content_text
         FROM cold_messages
         WHERE content_text IS NOT NULL AND LOWER(content_text) LIKE ?
         ORDER BY COALESCE(sent_time, 0) DESC
         LIMIT ?`,
        [pattern, remaining],
      );
      for (const r of coldRows) {
        results.push({
          storageState: "cold",
          archiveId: r.archive_id,
          characterId: null,
          characterName: null,
          chatId: null,
          chatName: "",
          messageId: r.message_id,
          position: Number(r.position),
          role: r.role,
          sentTime: r.sent_time === null ? null : Number(r.sent_time),
          senderName: r.sender_name,
          snippet: r.content_text.slice(0, 200),
        });
      }
    }
  }

  return results;
}

// ── Branch API ───────────────────────────────────────────────────────────

/**
 * Lists all branches for a chat ordered by creation time and ID.
 *
 * @param db - SQLite executor.
 * @param chatId - Chat ID.
 * @returns Ordered branch summaries.
 */
export async function listChatBranches(
  db: ISqliteExecutor,
  chatId: string,
): Promise<SqlChatBranchSummary[]> {
  return db.transaction(async (tx) => {
    await ensureChatBranchGraph(tx, chatId);
    const rows = await tx.query<BranchRow>(
      "SELECT * FROM chat_branches WHERE chat_id = ? ORDER BY created_at ASC, id ASC",
      [chatId],
    );
    return rows.map(mapBranch);
  });
}

/**
 * Loads the complete branch graph for a chat.
 *
 * @param db - SQLite executor.
 * @param chatId - Chat ID.
 * @returns Full branch graph data.
 */
export async function loadChatBranchGraph(
  db: ISqliteExecutor,
  chatId: string,
): Promise<SqlChatBranchGraphData> {
  const page = await loadChatBranchGraphPage(db, chatId, 0, 100_000);
  return {
    branches: page.branches,
    activeBranchId: page.activeBranchId,
    messages: page.messages,
    links: page.links,
  };
}

/**
 * Loads a paginated slice of the chat branch graph.
 *
 * @param db - SQLite executor.
 * @param chatId - Chat ID.
 * @param rawOffset - Zero-based offset.
 * @param rawLimit - Maximum number of linked messages to load.
 * @returns Paginated branch graph data.
 */
export async function loadChatBranchGraphPage(
  db: ISqliteExecutor,
  chatId: string,
  rawOffset: number,
  rawLimit: number,
): Promise<SqlChatBranchGraphPage> {
  const offset = Math.max(0, Math.floor(Number(rawOffset) || 0));
  const limit = Math.max(1, Math.floor(Number(rawLimit) || 256));

  return db.transaction(async (tx) => {
    const activeBranchId = await ensureChatBranchGraph(tx, chatId);
    const branchRows = await tx.query<BranchRow>(
      "SELECT * FROM chat_branches WHERE chat_id = ? ORDER BY created_at ASC, id ASC",
      [chatId],
    );
    const countRows = await tx.query<{ total: number }>(
      "SELECT COUNT(*) AS total FROM message_branch_links WHERE chat_id = ?",
      [chatId],
    );
    const total = Number(countRows[0]?.total ?? 0);

    const rows = await tx.query<{
      id: string;
      position: number;
      data_json: string;
      parent_message_id: string | null;
      origin_branch_id: string;
    }>(
      `SELECT m.id, m.position, m.data_json, l.parent_message_id, l.origin_branch_id
       FROM message_branch_links l
       JOIN messages m ON m.chat_id = l.chat_id AND m.id = l.message_id
       WHERE l.chat_id = ?
       ORDER BY m.position ASC, m.id ASC
       LIMIT ? OFFSET ?`,
      [chatId, limit, offset],
    );

    return {
      branches: branchRows.map(mapBranch),
      activeBranchId: activeBranchId ?? undefined,
      messages: rows.map((r) => JSON.parse(r.data_json) as Message),
      links: rows.map((r) => ({
        messageId: r.id,
        position: Number(r.position),
        ...(r.parent_message_id ? { parentMessageId: r.parent_message_id } : {}),
        originBranchId: r.origin_branch_id,
      })),
      offset,
      total,
      hasMore: offset + rows.length < total,
    };
  });
}

/**
 * Loads messages scoped to a specific branch.
 *
 * @param db - SQLite executor.
 * @param chatId - Chat ID.
 * @param branchId - Branch ID.
 * @param options - Optional message limit.
 * @returns Ordered messages on the branch.
 */
export async function loadBranchMessages(
  db: ISqliteExecutor,
  chatId: string,
  branchId: string,
  options?: { messageLimit?: number },
): Promise<Message[]> {
  return db.transaction(async (tx) => {
    await ensureChatBranchGraph(tx, chatId);
    const page = await loadBranchPathPage(tx, chatId, branchId, {
      limit: options?.messageLimit,
    });
    return page.messages;
  });
}

/**
 * Creates a new branch on a chat and activates it atomically.
 *
 * @param db - SQLite executor.
 * @param input - Branch creation parameters.
 * @param onRevision - Optional callback invoked with the new storage revision.
 * @returns Created branch summary.
 */
export async function createChatBranch(
  db: ISqliteExecutor,
  input: SqlCreateChatBranchInput,
  onRevision?: (rev: number) => void,
): Promise<SqlChatBranchSummary> {
  return db.transaction(async (tx) => {
    const activeId = await ensureChatBranchGraph(tx, input.chatId);
    const parentBranchId = input.parentBranchId ?? activeId;
    if (!parentBranchId) {
      throw new StoragePayloadError("Chat branch root does not exist");
    }

    const rev = await beginSqliteRevision(tx, "branch:create");
    onRevision?.(rev.storageRevision);
    const forkId = input.forkMessageId ?? null;
    const createdAt = Number.isFinite(Number(input.createdAt))
      ? Math.trunc(Number(input.createdAt))
      : Date.now();

    await tx.execute(
      `INSERT INTO chat_branches (chat_id, id, parent_branch_id, fork_message_id, head_message_id, reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [input.chatId, input.id, parentBranchId, forkId, forkId, input.reason, createdAt],
    );
    await tx.execute(
      `INSERT INTO chat_active_branches (chat_id, branch_id) VALUES (?, ?)
       ON CONFLICT(chat_id) DO UPDATE SET branch_id = excluded.branch_id`,
      [input.chatId, input.id],
    );

    return {
      id: input.id,
      chatId: input.chatId,
      parentBranchId,
      ...(forkId ? { forkMessageId: forkId, headMessageId: forkId } : {}),
      reason: input.reason,
      createdAt,
    };
  });
}

/**
 * Sets the active branch pointer for a chat atomically.
 *
 * @param db - SQLite executor.
 * @param chatId - Chat ID.
 * @param branchId - Existing branch ID to activate.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function activateChatBranch(
  db: ISqliteExecutor,
  chatId: string,
  branchId: string,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction(async (tx) => {
    await ensureChatBranchGraph(tx, chatId);
    const exists = await tx.query<{ id: string }>(
      "SELECT id FROM chat_branches WHERE chat_id = ? AND id = ?",
      [chatId, branchId],
    );
    if (exists.length === 0) {
      throw new StoragePayloadError("Chat branch does not exist");
    }
    const rev = await beginSqliteRevision(tx, "branch:activate");
    onRevision?.(rev.storageRevision);
    await tx.execute(
      `INSERT INTO chat_active_branches (chat_id, branch_id) VALUES (?, ?)
       ON CONFLICT(chat_id) DO UPDATE SET branch_id = excluded.branch_id`,
      [chatId, branchId],
    );
  });
}
