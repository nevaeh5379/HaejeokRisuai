import type { Kysely } from "kysely";
import { randomUuid } from "../kysely/binaryEncoding.ts";
import { appendAll } from "../kysely/commonHelpers.ts";
import type { SqliteWriteBatchController } from "../kysely/sqlHelpers.ts";
import type { Database } from "../../../shared/protocol/domain/legacy/database.ts";
import type {
  SqlChatUpsert,
  SqlCharacterUpsert,
  SqlCommit,
  SqlMessageUpsert,
  SqlModuleUpsert,
  SqlPluginScriptUpsert,
  SqlPluginUpsert,
  SqlPresetUpsert,
  SqlSettingUpsert,
} from "../../../shared/protocol/src/sqlCommit.ts";
import { asUnknownArray } from "../../common/relationalRows.ts";
import { parseJsonObject } from "../../../shared/protocol/jsonValue.ts";
import { z } from "zod";
import type { JsonObject } from "../../../shared/protocol/json.ts";
import type { PostgresDatabase } from "../kysely/type.ts";
import { commitChanges } from "./commitChanges.ts";

/** Object rows of one legacy snapshot list, dropping non-objects. */
function listObjects(value: unknown): JsonObject[] {
  const list = asUnknownArray(value);
  if (list === null) return [];
  const rows: JsonObject[] = [];
  for (const item of list) {
    if (item !== null && typeof item === "object" && !Array.isArray(item)) {
      rows.push(item);
    }
  }
  return rows;
}

/** Non-empty string id of one row, or the generated fallback. */
function rowId(row: JsonObject, key: string, fallback: () => string): string {
  const value = Object.hasOwn(row, key) ? row[key] : undefined;
  return typeof value === "string" && value.length > 0 ? value : fallback();
}

/** Root setting keys owned by the dedicated snapshot sections. */
const SNAPSHOT_ROOT_SECTION_KEYS = new Set([
  "characters",
  "botPresets",
  "botPresetsId",
  "modules",
  "plugins",
  "pluginCustomStorage",
  "globalAuthorNotes",
  "globalAuthorNoteSettings",
  "activeBotPresetId",
  "isSql",
]);

/** Collects the root setting upserts of one legacy snapshot. */
function collectRootUpserts(raw: JsonObject): SqlSettingUpsert[] {
  const rootUpserts: SqlSettingUpsert[] = [];
  for (const [key, value] of Object.entries(raw)) {
    if (SNAPSHOT_ROOT_SECTION_KEYS.has(key)) continue;
    rootUpserts.push({ key, value });
  }
  return rootUpserts;
}

const authorNoteRowSchema = z.object({
  id: z.string(),
  name: z.string(),
  content: z.string(),
  contentHash: z.string(),
  updatedAt: z.number(),
});
const authorNoteRowsSchema = z.array(authorNoteRowSchema);
const authorNoteSettingsSchema = z.object({
  allowScriptWrite: z.boolean(),
});

function collectAuthorNoteRestore(
  raw: JsonObject,
): NonNullable<SqlCommit["authorNotes"]> {
  const rows = authorNoteRowsSchema.safeParse(raw.globalAuthorNotes);
  const settings = authorNoteSettingsSchema.safeParse(
    raw.globalAuthorNoteSettings,
  );
  return [
    {
      type: "restore",
      rows: rows.success ? rows.data : [],
      allowScriptWrite: settings.success
        ? settings.data.allowScriptWrite
        : false,
      clear: true,
    },
  ];
}

/** Collects the plugin custom storage upserts of one snapshot. */
function collectPluginStorageUpserts(raw: JsonObject): SqlSettingUpsert[] {
  const storage = parseJsonObject(raw.pluginCustomStorage);
  const upserts: SqlSettingUpsert[] = [];
  if (storage === null) return upserts;
  for (const [key, value] of Object.entries(storage)) {
    upserts.push({ key, value });
  }
  return upserts;
}

/** Collects the preset upserts of one legacy snapshot. */
function collectPresetUpserts(raw: JsonObject): SqlPresetUpsert[] {
  const presetUpserts: SqlPresetUpsert[] = [];
  const presets = listObjects(raw.botPresets);
  for (let i = 0; i < presets.length; i++) {
    const preset = presets[i];
    const id = rowId(preset, "id", randomUuid);
    presetUpserts.push({ id, position: i, data: preset });
  }
  return presetUpserts;
}

function collectPresetSection(
  raw: JsonObject,
): NonNullable<SqlCommit["presets"]> {
  const upserts = collectPresetUpserts(raw);
  const presetCount = listObjects(raw.botPresets).length;
  const activeIndex =
    presetCount === 0
      ? -1
      : Math.max(
          0,
          Math.min(
            Math.trunc(Number(raw.botPresetsId) || 0),
            presetCount - 1,
          ),
        );
  const active =
    upserts.find((item) => item.position === activeIndex) ?? upserts.at(0);
  return {
    upserts,
    deletes: [],
    order: upserts.map((item) => item.id),
    ...(active ? { activeId: active.id } : {}),
  };
}

/** Collects the module upserts of one legacy snapshot. */
function collectModuleUpserts(raw: JsonObject): SqlModuleUpsert[] {
  const moduleUpserts: SqlModuleUpsert[] = [];
  const modules = listObjects(raw.modules);
  for (let i = 0; i < modules.length; i++) {
    const mod = modules[i];
    const id = rowId(mod, "id", randomUuid);
    moduleUpserts.push({ id, position: i, data: mod });
  }
  return moduleUpserts;
}

/** Collects the plugin upserts and scripts of one legacy snapshot. */
function collectPluginUpserts(raw: JsonObject): {
  pluginUpserts: SqlPluginUpsert[];
  pluginScripts: SqlPluginScriptUpsert[];
} {
  const pluginUpserts: SqlPluginUpsert[] = [];
  const pluginScripts: SqlPluginScriptUpsert[] = [];
  const plugins = listObjects(raw.plugins);
  for (let i = 0; i < plugins.length; i++) {
    const p = plugins[i];
    const id = rowId(p, "id", () => rowId(p, "name", randomUuid));
    const { script, ...meta } = p;
    pluginUpserts.push({ id, position: i, data: meta });
    if (typeof script === "string") {
      pluginScripts.push({ id, script });
    }
  }
  return { pluginUpserts, pluginScripts };
}

/** Collects the message upserts of one legacy chat object. */
function collectMessageUpserts(
  chatObj: JsonObject,
  chatId: string,
): SqlMessageUpsert[] {
  const messageUpserts: SqlMessageUpsert[] = [];
  const msgList = listObjects(chatObj.message);
  for (let mi = 0; mi < msgList.length; mi++) {
    const msgObj = msgList[mi];
    const msgId = rowId(msgObj, "chatId", randomUuid);
    messageUpserts.push({ id: msgId, chatId, position: mi, data: msgObj });
  }
  return messageUpserts;
}

/** Chat and message upserts of one legacy character object. */
type CharacterChatUpserts = {
  chatUpserts: SqlChatUpsert[];
  messageUpserts: SqlMessageUpsert[];
};

/** Collects the chat and message upserts of one legacy character. */
function collectChatUpserts(
  charObj: JsonObject,
  charId: string,
): CharacterChatUpserts {
  const chatUpserts: SqlChatUpsert[] = [];
  const messageUpserts: SqlMessageUpsert[] = [];
  const chatList = listObjects(charObj.chats);
  for (let hi = 0; hi < chatList.length; hi++) {
    const chatObj = chatList[hi];
    const nestedChatId = rowId(chatObj, "id", randomUuid);
    const chatRest: JsonObject = { ...chatObj };
    delete chatRest.message;
    chatUpserts.push({
      id: nestedChatId,
      characterId: charId,
      position: hi,
      data: chatRest,
    });
    appendAll(messageUpserts, collectMessageUpserts(chatObj, nestedChatId));
  }
  return { chatUpserts, messageUpserts };
}

/** Character, chat and message upserts of one legacy snapshot. */
type CharacterGraphUpserts = {
  characterUpserts: SqlCharacterUpsert[];
  chatUpserts: SqlChatUpsert[];
  messageUpserts: SqlMessageUpsert[];
};

/** Collects the character graph upserts of one legacy snapshot. */
function collectCharacterGraphUpserts(
  raw: JsonObject,
): CharacterGraphUpserts {
  const characterUpserts: SqlCharacterUpsert[] = [];
  const chatUpserts: SqlChatUpsert[] = [];
  const messageUpserts: SqlMessageUpsert[] = [];
  const characters = listObjects(raw.characters);
  for (let ci = 0; ci < characters.length; ci++) {
    const charObj = characters[ci];
    const charId = rowId(charObj, "chaId", randomUuid);
    const charRest: JsonObject = { ...charObj };
    delete charRest.chats;
    characterUpserts.push({ id: charId, position: ci, data: charRest });
    const nested = collectChatUpserts(charObj, charId);
    appendAll(chatUpserts, nested.chatUpserts);
    appendAll(messageUpserts, nested.messageUpserts);
  }
  return { characterUpserts, chatUpserts, messageUpserts };
}

/**
 * Optional callbacks and batching hook for {@link replaceDatabase}.
 * {@link replaceDatabase}용 선택적 콜백 및 배칭 훅.
 */
export interface ReplaceDatabaseOptions {
  onProgress?: (status: string, progress?: number) => void;
  onRevision?: (rev: number) => void;
  batchController?: SqliteWriteBatchController;
}

/**
 * Replaces the entire database contents from a legacy `Database` snapshot.
 * 레거시 `Database` 스냅샷으로 데이터베이스 전체 내용을 교체한다.
 *
 * @param db - Kysely database instance. Kysely 데이터베이스 인스턴스.
 * @param database - Full legacy database snapshot to write. 기록할 전체 레거시 데이터베이스 스냅샷.
 * @param options - Optional callbacks and write batch controller. 선택적 콜백 및 쓰기 배치 컨트롤러.
 * @returns `true` once the replacement transaction commits. 교체 트랜잭션 커밋 완료 시 `true`.
 */
export async function replaceDatabase(
  db: Kysely<PostgresDatabase>,
  database: Database,
  options?: ReplaceDatabaseOptions,
): Promise<boolean> {
  const { onProgress, onRevision, batchController } = options ?? {};
  onProgress?.("Preparing SQLite database replacement...", 0);

  const raw = parseJsonObject(database) ?? {};
  const rootUpserts = collectRootUpserts(raw);
  const pluginStorageUpserts = collectPluginStorageUpserts(raw);
  const presets = collectPresetSection(raw);
  const moduleUpserts = collectModuleUpserts(raw);
  const { pluginUpserts, pluginScripts } = collectPluginUpserts(raw);
  const { characterUpserts, chatUpserts, messageUpserts } =
    collectCharacterGraphUpserts(raw);

  onProgress?.("Writing SQLite replacement transaction...", 0.2);

  const commit: SqlCommit = {
    baseRevision: 0,
    replaceAll: true,
    action: "replace",
    root: { upserts: rootUpserts, deletes: [] },
    pluginStorage: { upserts: pluginStorageUpserts, deletes: [], clear: true },
    presets,
    authorNotes: collectAuthorNoteRestore(raw),
    modules: { upserts: moduleUpserts, deletes: [] },
    plugins: { upserts: pluginUpserts, deletes: [], scripts: pluginScripts },
    characters: characterUpserts,
    chats: chatUpserts,
    chatManifests: [],
    messages: messageUpserts,
    messageManifests: [],
  };

  await commitChanges(db, commit, onRevision, batchController);
  onProgress?.("Database replacement complete", 1);
  return true;
}