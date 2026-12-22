import type {
  ChatFields,
  ChatFolder,
  ChatFolderUpdate,
  ChatUpdate,
} from "../../../shared/protocol/domain/chat.ts";
import type { RecentChat, SqlChatListItem } from "../../../shared/storage/src/sqlStorage.ts";
import type { JsonObject } from "../../../shared/protocol/json.ts";
import { parseJsonObject } from "../../../shared/protocol/jsonValue.ts";
import { StoragePayloadError } from "../../common/storageErrors.ts";
import { z } from "zod";
import { queryRows, type ISqliteExecutor } from "../adapters/executor.ts";
import { beginSqliteRevision } from "./revision.ts";
import {
  characterKindSchema,
  countRowSchema,
  dataJsonRowSchema,
  idDataJsonRowSchema,
  idStringRowSchema,
  maxPosRowSchema,
} from "./rowSchemas.ts";

const chatRowSchema = z.object({
  id: z.string(),
  character_id: z.string(),
  position: z.number(),
  name: z.string(),
  folder_id: z.string().nullable(),
  last_message_time: z.number().nullable(),
  data_json: z.string().optional(),
});
const chatUpdateRowSchema = z.object({
  name: z.string(),
  folder_id: z.string().nullable(),
  last_message_time: z.number().nullable(),
  data_json: z.string(),
});
const chatListRowSchema = z.object({
  id: z.string(),
  position: z.number(),
  name: z.string().nullable(),
  folder_id: z.string().nullable(),
  last_message_time: z.number().nullable(),
});
const chatCharacterPositionRowSchema = z.object({
  character_id: z.string(),
  position: z.number(),
});
const chatCharacterIdRowSchema = z.object({ character_id: z.string() });
const recentChatRowSchema = z.object({
  character_id: z.string(),
  character_name: z.string(),
  character_image: z.string().nullable(),
  character_kind: characterKindSchema,
  chat_id: z.string(),
  chat_position: z.number(),
  chat_name: z.string(),
  folder_id: z.string().nullable(),
  last_message_time: z.number().nullable(),
  last_message_text: z.string().nullable(),
});
import { projectRuntimeFields } from "../../common/fieldProjection.ts";
import { chatFieldsBase } from "../../common/projectionBases.ts";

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
  const rows = await queryRows(
    db,
    idStringRowSchema,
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
const TOP_LEVEL_CHAT_KEYS = new Set<string>([
  "id",
  "characterId",
  "position",
  "name",
  "folderId",
  "lastDate",
]);
const STRIPPABLE_CHAT_JSON_KEYS = [
  "localLore",
  "hypaV3Data",
  "hypaV2Data",
  "supaMemoryData",
  "sdData",
  "btwSessions",
  "scriptstate",
  "lastMemory",
  "suggestMessages",
  "bookmarks",
] as const;
const chatJsonRemoveUnsupported = new WeakSet<ISqliteExecutor>();

/**
 * Checks whether any requested chat key requires reading `chats.data_json`.
 * 요청된 채팅 키 중 `chats.data_json` 조회가 필요한 항목이 있는지 확인한다.
 *
 * @param keys - Requested chat field names. 요청된 채팅 필드 이름 목록.
 * @returns `true` if `data_json` must be queried. `data_json` 조회가 필요하면 `true`.
 */
function needsChatDataJson(keys: readonly string[]): boolean {
  return keys.some((key) => !TOP_LEVEL_CHAT_KEYS.has(key));
}

/**
 * Builds the SQL expression for `chats.data_json`, stripping unrequested heavy
 * fields with `json_remove` when supported.
 * 지원 시 `json_remove`로 미요청 대용량 필드를 제외한 `chats.data_json` SQL
 * 식을 생성한다.
 *
 * @param db - SQLite executor. SQLite 실행기.
 * @param keys - Requested chat field names. 요청된 채팅 필드 이름 목록.
 * @returns Column SQL expression and whether `json_remove` is used. 컬럼 식과 `json_remove` 사용 여부.
 */
function buildChatDataColumn(
  db: ISqliteExecutor,
  keys: readonly string[],
): { column: string; usesJsonRemove: boolean } {
  const requested = new Set(keys);
  const removals = STRIPPABLE_CHAT_JSON_KEYS.filter(
    (key) => !requested.has(key),
  );
  if (chatJsonRemoveUnsupported.has(db) || removals.length === 0) {
    return { column: "data_json", usesJsonRemove: false };
  }
  const paths = removals.map((key) => `'$.${key}'`).join(", ");
  return {
    column: `json_remove(data_json, ${paths}) AS data_json`,
    usesJsonRemove: true,
  };
}

interface ChatProjectionQueryOptions {
  whereClause: string;
  params: readonly string[];
  keys: readonly string[];
}

/**
 * Queries chat rows using column-only projection or `json_remove`, falling
 * back to raw `data_json` when unsupported or malformed.
 * 컬럼 전용 투영 또는 `json_remove`로 채팅 행을 조회하며, 미지원이나 손상
 * JSON 오류 시 원본 `data_json`으로 폴백한다.
 *
 * @param db - SQLite executor. SQLite 실행기.
 * @param options - Filter clause, bind params, and requested keys. 필터 조건, 바인드 값, 요청 키 목록.
 * @returns Raw chat projection rows. 원시 채팅 투영 행 목록.
 */
async function queryChatProjectionRows(
  db: ISqliteExecutor,
  options: ChatProjectionQueryOptions,
) {
  const baseCols = "id, character_id, position, name, folder_id, last_message_time";
  if (!needsChatDataJson(options.keys)) {
    return queryRows(
      db,
      chatRowSchema,
      `SELECT ${baseCols} FROM chats WHERE ${options.whereClause}`,
      options.params,
    );
  }
  const { column, usesJsonRemove } = buildChatDataColumn(db, options.keys);
  if (usesJsonRemove) {
    try {
      return await queryRows(
        db,
        chatRowSchema,
        `SELECT ${baseCols}, ${column} FROM chats WHERE ${options.whereClause}`,
        options.params,
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : "";
      if (/no such function:\s*json_remove/i.test(msg)) {
        chatJsonRemoveUnsupported.add(db);
      } else if (!/malformed JSON/i.test(msg)) {
        throw error;
      }
    }
  }
  return queryRows(
    db,
    chatRowSchema,
    `SELECT ${baseCols}, data_json FROM chats WHERE ${options.whereClause}`,
    options.params,
  );
}

function chatFullRow(row: {
  id: string;
  character_id?: string;
  position: number;
  name: string;
  folder_id: string | null;
  last_message_time: number | null;
  data_json?: string;
}): JsonObject {
  const data = row.data_json ? (parseJsonObject(JSON.parse(row.data_json)) ?? {}) : {};
  return {
    ...data,
    id: row.id,
    ...(row.character_id ? { characterId: row.character_id } : {}),
    position: Number(row.position),
    name: row.name,
    ...(row.folder_id ? { folderId: row.folder_id } : {}),
    ...(row.last_message_time !== null
      ? { lastDate: Number(row.last_message_time) }
      : {}),
  };
}

function projectChatRow<K extends keyof ChatFields>(
  row: Parameters<typeof chatFullRow>[0],
  keys: readonly K[],
): Pick<ChatFields, K> {
  const raw = chatFullRow(row);
  return projectRuntimeFields(chatFieldsBase(), raw, keys);
}

export async function readChat<K extends keyof ChatFields>(
  db: ISqliteExecutor,
  id: string,
  keys: readonly [K, ...K[]],
): Promise<Pick<ChatFields, K>> {
  const rows = await queryChatProjectionRows(db, {
    whereClause: "id = ?",
    params: [id],
    keys,
  });
  if (rows.length === 0) throw new Error(`Chat not found: ${id}`);
  return projectChatRow(rows[0], keys);
}

/**
 * Reads requested fields for multiple chats in batched queries, omitting missing IDs.
 * 여러 채팅의 요청 필드를 배치 쿼리로 조회하며 존재하지 않는 ID는 생략한다.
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
    const rows = await queryChatProjectionRows(db, {
      whereClause: `id IN (${placeholders})`,
      params: chunk,
      keys,
    });
    for (const row of rows) {
      const projected = projectChatRow(row, keys);
      byId.set(row.id, { ...projected, id: row.id });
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
const BLOCKED_PATCH_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

function mergeChatData(
  previous: JsonObject,
  patch: ChatUpdate,
): JsonObject {
  const data: JsonObject = { ...previous };
  for (const [key, value] of Object.entries(patch)) {
    if (BLOCKED_PATCH_KEYS.has(key) || key === "id" || key === "position") {
      continue;
    }
    const patchValue: unknown = value;
    if (patchValue === undefined || (key === "folderId" && value === null)) {
      delete data[key];
    } else {
      data[key] = value;
    }
  }
  return data;
}

function chatUpdateColumns(
  previous: {
    name: string;
    last_message_time: number | null;
  },
  data: JsonObject,
) {
  return {
    name: typeof data.name === "string" ? data.name : previous.name,
    folderId:
      typeof data.folderId === "string" ? data.folderId : null,
    lastMessageTime:
      typeof data.lastDate === "number"
        ? data.lastDate
        : previous.last_message_time,
  };
}

export async function updateChat(
  db: ISqliteExecutor,
  id: string,
  patch: ChatUpdate,
  onRevision?: (rev: number) => void,
): Promise<void> {
  if (Object.keys(patch).length === 0) return;

  await db.transaction(async (tx) => {
    const rows = await queryRows(
      tx,
      chatUpdateRowSchema,
      "SELECT name, folder_id, last_message_time, data_json FROM chats WHERE id = ?",
      [id],
    );
    if (rows.length === 0) throw new Error(`Chat not found: ${id}`);

    const prev = rows[0];
    const data = mergeChatData(
      parseJsonObject(JSON.parse(prev.data_json)) ?? {},
      patch,
    );
    const columns = chatUpdateColumns(prev, data);
    const rev = await beginSqliteRevision(tx, "chat:update");
    onRevision?.(rev.storageRevision);
    await tx.execute(
      `UPDATE chats SET name = ?, folder_id = ?, last_message_time = ?, data_json = ?, updated_at = ?
       WHERE id = ?`,
      [columns.name, columns.folderId, columns.lastMessageTime, JSON.stringify(data), Date.now(), id],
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
  const rows = await queryRows(
    db,
    countRowSchema,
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

  const rows = await queryRows(
    db,
    chatListRowSchema,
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
export interface CreateChatInput {
  characterId: string;
  name: string;
  position?: number;
  onRevision?: (rev: number) => void;
}

export async function createChat(
  db: ISqliteExecutor,
  input: CreateChatInput,
): Promise<string> {
  const { characterId, name, position, onRevision } = input;
  const id = crypto.randomUUID();
  const payload = { id, name, note: "", localLore: [] };

  await db.transaction(async (tx) => {
    const maxRows = await queryRows(
      tx,
      maxPosRowSchema,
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
    const rows = await queryRows(
      tx,
      chatCharacterPositionRowSchema,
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
    const targetRows = await queryRows(
      tx,
      chatCharacterIdRowSchema,
      "SELECT character_id FROM chats WHERE id = ?",
      [id],
    );
    if (targetRows.length === 0) throw new Error(`Chat not found: ${id}`);
    const characterId = targetRows[0].character_id;

    const siblings = await queryRows(
      tx,
      idStringRowSchema,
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
  const rows = await queryRows(
    db,
    maxPosRowSchema,
    "SELECT MAX(position) AS maxPos FROM chats WHERE character_id = ?",
    [characterId],
  );
  return rows[0]?.maxPos ?? -1;
}

/**
 * Normalizes a raw `chatFolders` JSON array into valid {@link ChatFolder} entries.
 * 원시 `chatFolders` JSON 배열을 유효한 {@link ChatFolder} 항목 목록으로 정규화한다.
 */
function normalizeChatFolders(raw: unknown): ChatFolder[] {
  if (!Array.isArray(raw)) return [];
  const folders: ChatFolder[] = [];
  for (const item of raw) {
    const entry = parseJsonObject(item);
    if (!entry) continue;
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
 * 캐릭터에 속한 채팅 폴더 목록을 저장된 순서대로 조회한다.
 */
export async function listChatFolders(
  db: ISqliteExecutor,
  characterId: string,
): Promise<ChatFolder[]> {
  const rows = await queryRows(
    db,
    dataJsonRowSchema,
    "SELECT data_json FROM characters WHERE id = ?",
    [characterId],
  );
  if (rows.length === 0) return [];
  const data = (parseJsonObject(JSON.parse(rows[0].data_json)) ?? {});
  return normalizeChatFolders(data.chatFolders);
}

/**
 * Creates a chat folder on a character and returns it.
 * 캐릭터에 채팅 폴더를 생성하고 반환한다.
 */
export interface CreateChatFolderInput {
  characterId: string;
  name: string;
  position?: number;
  onRevision?: (rev: number) => void;
}

export async function createChatFolder(
  db: ISqliteExecutor,
  input: CreateChatFolderInput,
): Promise<ChatFolder> {
  const { characterId, name, position, onRevision } = input;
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
    const rows = await queryRows(
      tx,
      dataJsonRowSchema,
      "SELECT data_json FROM characters WHERE id = ?",
      [characterId],
    );
    if (rows.length === 0) {
      throw new Error(`Character not found: ${characterId}`);
    }
    const data = (parseJsonObject(JSON.parse(rows[0].data_json)) ?? {});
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
 * 기존 채팅 폴더의 필드를 수정하고 ID 변경 시 채팅 참조에도 반영한다.
 */
export interface UpdateChatFolderInput {
  characterId: string;
  folderId: string;
  patch: ChatFolderUpdate;
  onRevision?: (rev: number) => void;
}

function nextChatFolder(
  previous: ChatFolder,
  patch: ChatFolderUpdate,
): ChatFolder {
  const next: ChatFolder = {
    id: patch.id ?? previous.id,
    folded: patch.folded ?? previous.folded,
  };
  const name = "name" in patch ? patch.name : previous.name;
  if (name !== undefined) next.name = name;
  const color = "color" in patch ? patch.color : previous.color;
  if (color !== undefined) next.color = color;
  return next;
}

interface RenameChatFolderInput {
  characterId: string;
  folderId: string;
  nextId: string;
  now: number;
}

async function renameChatFolder(
  tx: ISqliteExecutor,
  input: RenameChatFolderInput,
): Promise<void> {
  const { characterId, folderId, nextId, now } = input;
  const chats = await queryRows(
    tx,
    idDataJsonRowSchema,
    "SELECT id, data_json FROM chats WHERE character_id = ? AND folder_id = ?",
    [characterId, folderId],
  );
  for (const chat of chats) {
    const data = parseJsonObject(JSON.parse(chat.data_json)) ?? {};
    data.folderId = nextId;
    await tx.execute(
      "UPDATE chats SET folder_id = ?, data_json = ?, updated_at = ? WHERE id = ?",
      [nextId, JSON.stringify(data), now, chat.id],
    );
  }
}

export async function updateChatFolder(
  db: ISqliteExecutor,
  input: UpdateChatFolderInput,
): Promise<void> {
  const { characterId, folderId, patch, onRevision } = input;
  if (Object.keys(patch).length === 0) return;

  await db.transaction(async (tx) => {
    const rows = await queryRows(
      tx,
      dataJsonRowSchema,
      "SELECT data_json FROM characters WHERE id = ?",
      [characterId],
    );
    if (rows.length === 0) {
      throw new Error(`Chat folder not found: ${characterId}/${folderId}`);
    }
    const data = (parseJsonObject(JSON.parse(rows[0].data_json)) ?? {});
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

    folders[idx] = nextChatFolder(folders[idx], patch);
    data.chatFolders = folders;

    const now = Date.now();
    const rev = await beginSqliteRevision(tx, "chat:folder:update");
    onRevision?.(rev.storageRevision);
    await tx.execute(
      "UPDATE characters SET data_json = ?, updated_at = ? WHERE id = ?",
      [JSON.stringify(data), now, characterId],
    );

    if (patch.id !== undefined && patch.id !== folderId) {
      await renameChatFolder(tx, {
        characterId,
        folderId,
        nextId: patch.id,
        now,
      });
    }
  });
}

/**
 * Deletes a chat folder and clears `folderId` on chats belonging to it.
 * 채팅 폴더를 삭제하고 해당 폴더에 속한 채팅의 `folderId`를 비운다.
 */
export async function deleteChatFolder(
  db: ISqliteExecutor,
  characterId: string,
  folderId: string,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction(async (tx) => {
    const rows = await queryRows(
      tx,
      dataJsonRowSchema,
      "SELECT data_json FROM characters WHERE id = ?",
      [characterId],
    );
    if (rows.length === 0) {
      throw new Error(`Chat folder not found: ${characterId}/${folderId}`);
    }
    const data = (parseJsonObject(JSON.parse(rows[0].data_json)) ?? {});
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

    const affectedChats = await queryRows(
      tx,
      idDataJsonRowSchema,
      "SELECT id, data_json FROM chats WHERE character_id = ? AND folder_id = ?",
      [characterId, folderId],
    );
    for (const chatRow of affectedChats) {
      const chatData = (parseJsonObject(JSON.parse(chatRow.data_json)) ?? {});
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
 * 소유 캐릭터 내에서 채팅 폴더를 새 0-기반 위치로 이동한다.
 */
export interface MoveChatFolderInput {
  characterId: string;
  folderId: string;
  position: number;
  onRevision?: (rev: number) => void;
}

export async function moveChatFolder(
  db: ISqliteExecutor,
  input: MoveChatFolderInput,
): Promise<void> {
  const { characterId, folderId, position, onRevision } = input;
  if (!Number.isInteger(position) || position < 0) {
    throw new Error("Invalid position: must be a non-negative integer");
  }

  await db.transaction(async (tx) => {
    const rows = await queryRows(
      tx,
      dataJsonRowSchema,
      "SELECT data_json FROM characters WHERE id = ?",
      [characterId],
    );
    if (rows.length === 0) {
      throw new Error(`Chat folder not found: ${characterId}/${folderId}`);
    }
    const data = (parseJsonObject(JSON.parse(rows[0].data_json)) ?? {});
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

  const rows = await queryRows(
    db,
    recentChatRowSchema,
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

