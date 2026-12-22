import type { Database } from "../../../shared/protocol/domain/legacy/database.ts";
import type { JsonObject, JsonValue } from "../../../shared/protocol/json.ts";
import type { SqlCommit } from "../../../shared/protocol/src/sqlCommit.ts";
import { parseJsonObject } from "../../../shared/protocol/jsonValue.ts";
import { z } from "zod";

function jsonArray(value: JsonValue | undefined): JsonValue[] {
  return Array.isArray(value) ? value : [];
}

function fallbackId(...values: readonly (string | undefined)[]): string {
  return values.find((value) => typeof value === "string" && value.length > 0) ??
    crypto.randomUUID();
}

function rootUpserts(database: JsonObject) {
  const skipKeys = new Set([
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
  return Object.entries(database)
    .filter(([key]) => !skipKeys.has(key))
    .map(([key, value]) => ({ key, value }));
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

function authorNoteRestore(
  database: JsonObject,
): NonNullable<SqlCommit["authorNotes"]> {
  const rows = authorNoteRowsSchema.safeParse(database.globalAuthorNotes);
  const settings = authorNoteSettingsSchema.safeParse(
    database.globalAuthorNoteSettings,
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

function pluginStorageUpserts(database: JsonObject) {
  const record = parseJsonObject(database.pluginCustomStorage);
  if (!record) return [];
  return Object.entries(record).map(([key, value]) => ({ key, value }));
}

function collectionUpserts(
  database: JsonObject,
  key: string,
  dataKey: "id" | "chaId",
) {
  return jsonArray(database[key]).flatMap((value, position) => {
    const record = parseJsonObject(value);
    if (!record) return [];
    const id = record[dataKey];
    return [{
      id: fallbackId(typeof id === "string" ? id : undefined),
      position,
      data: record,
    }];
  });
}

type PluginCollectionUpsert = NonNullable<
  SqlCommit["plugins"]
>["upserts"][number];
type PluginCollectionScript = NonNullable<
  NonNullable<SqlCommit["plugins"]>["scripts"]
>[number];

function pluginCollectionUpserts(database: JsonObject) {
  const upserts: PluginCollectionUpsert[] = [];
  const scripts: PluginCollectionScript[] = [];
  for (const [position, value] of jsonArray(
    database.plugins,
  ).entries()) {
    const record = parseJsonObject(value);
    if (!record) continue;
    const id = fallbackId(
      typeof record.id === "string" ? record.id : undefined,
      typeof record.name === "string" ? record.name : undefined,
    );
    const { script, ...meta } = record;
    upserts.push({ id, position, data: meta });
    if (typeof script === "string") scripts.push({ id, script });
  }
  return { upserts, scripts };
}

type ChatCollectionResult = {
  character?: SqlCommit["characters"][number];
  chats: SqlCommit["chats"];
  messages: SqlCommit["messages"];
};

function chatCollectionUpserts(
  characterId: string,
  value: JsonValue,
  characterPosition: number,
): ChatCollectionResult {
  const character = parseJsonObject(value);
  if (!character) {
    return { chats: [], messages: [] };
  }
  const { chats, ...characterData } = character;
  const chatResult: SqlCommit["chats"] = [];
  const messageResult: SqlCommit["messages"] = [];
  jsonArray(chats).forEach((chatValue, chatPosition) => {
    const chat = parseJsonObject(chatValue);
    if (!chat) return;
    const idValue = chat.id;
    const chatId = fallbackId(typeof idValue === "string" ? idValue : undefined);
    const { message, ...chatData } = chat;
    chatResult.push({
      id: chatId,
      characterId,
      position: chatPosition,
      data: chatData,
    });
    jsonArray(message).forEach((messageValue, messagePosition) => {
      const messageRecord = parseJsonObject(messageValue);
      if (!messageRecord) return;
      const messageIdValue = messageRecord.chatId;
      messageResult.push({
        id: fallbackId(
          typeof messageIdValue === "string" ? messageIdValue : undefined,
        ),
        chatId,
        position: messagePosition,
        data: messageRecord,
      });
    });
  });
  return {
    character: {
      id: fallbackId(
        typeof character.chaId === "string" ? character.chaId : undefined,
      ),
      position: characterPosition,
      data: characterData,
    },
    chats: chatResult,
    messages: messageResult,
  };
}

function replacementCollections(database: JsonObject) {
  const characters: SqlCommit["characters"] = [];
  const chats: SqlCommit["chats"] = [];
  const messages: SqlCommit["messages"] = [];
  jsonArray(database.characters).forEach(
    (value, position) => {
      const result = chatCollectionUpserts("", value, position);
      if (!result.character) return;
      characters.push(result.character);
      chats.push(...result.chats);
      messages.push(...result.messages);
    },
  );
  return { characters, chats, messages };
}

function presetSection(
  database: JsonObject,
): NonNullable<SqlCommit["presets"]> {
  const upserts = collectionUpserts(database, "botPresets", "id");
  const presetCount = jsonArray(database.botPresets).length;
  const activeIndex =
    presetCount === 0
      ? -1
      : Math.max(
          0,
          Math.min(
            Math.trunc(Number(database.botPresetsId) || 0),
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

export function buildReplacementCommit(database: Database): SqlCommit {
  const raw = parseJsonObject(database) ?? {};
  const collections = replacementCollections(raw);
  const plugins = pluginCollectionUpserts(raw);
  return {
    baseRevision: 0,
    replaceAll: true,
    action: "replace",
    root: { upserts: rootUpserts(raw), deletes: [] },
    pluginStorage: {
      upserts: pluginStorageUpserts(raw),
      deletes: [],
      clear: true,
    },
    presets: presetSection(raw),
    authorNotes: authorNoteRestore(raw),
    modules: { upserts: collectionUpserts(raw, "modules", "id"), deletes: [] },
    plugins: {
      upserts: plugins.upserts,
      deletes: [],
      scripts: plugins.scripts,
    },
    characters: collections.characters,
    chats: collections.chats,
    chatManifests: [],
    messages: collections.messages,
    messageManifests: [],
  };
}
