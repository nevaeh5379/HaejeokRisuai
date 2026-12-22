import { randomUUID } from "node:crypto";
import type { Kysely } from "kysely";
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
import type { PostgresDatabase } from "../type.ts";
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
    const id = rowId(preset, "id", randomUUID);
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
    const id = rowId(mod, "id", randomUUID);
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
    const id = rowId(p, "id", () => rowId(p, "name", randomUUID));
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
    const msgId = rowId(msgObj, "chatId", randomUUID);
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
    const nestedChatId = rowId(chatObj, "id", randomUUID);
    const chatRest: JsonObject = { ...chatObj };
    delete chatRest.message;
    chatUpserts.push({
      id: nestedChatId,
      characterId: charId,
      position: hi,
      data: chatRest,
    });
    messageUpserts.push(...collectMessageUpserts(chatObj, nestedChatId));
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
    const charId = rowId(charObj, "chaId", randomUUID);
    const charRest: JsonObject = { ...charObj };
    delete charRest.chats;
    characterUpserts.push({ id: charId, position: ci, data: charRest });
    const nested = collectChatUpserts(charObj, charId);
    chatUpserts.push(...nested.chatUpserts);
    messageUpserts.push(...nested.messageUpserts);
  }
  return { characterUpserts, chatUpserts, messageUpserts };
}

/**
 * Replaces the entire database contents from a legacy `Database` snapshot.
 *
 * @param db - Kysely database instance.
 * @param database - Full legacy database snapshot to write.
 * @param onProgress - Optional progress callback receiving status text and fraction `[0, 1]`.
 * @param onRevision - Optional callback invoked with the newly assigned storage revision.
 * @returns `true` once the replacement transaction commits.
 */
export async function replaceDatabase(
  db: Kysely<PostgresDatabase>,
  database: Database,
  onProgress?: (status: string, progress?: number) => void,
  onRevision?: (rev: number) => void,
): Promise<boolean> {
  onProgress?.("Preparing PostgreSQL database replacement...", 0);

  const raw = parseJsonObject(database) ?? {};
  const rootUpserts = collectRootUpserts(raw);
  const pluginStorageUpserts = collectPluginStorageUpserts(raw);
  const presets = collectPresetSection(raw);
  const moduleUpserts = collectModuleUpserts(raw);
  const { pluginUpserts, pluginScripts } = collectPluginUpserts(raw);
  const { characterUpserts, chatUpserts, messageUpserts } =
    collectCharacterGraphUpserts(raw);

  onProgress?.("Writing PostgreSQL replacement transaction...", 0.2);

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

  await commitChanges(db, commit, onRevision);
  onProgress?.("Database replacement complete", 1);
  return true;
}