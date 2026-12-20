import type { Database } from "../../../shared/protocol/domain/legacy/database.ts";
import type { JsonObject, JsonValue } from "../../../shared/protocol/json.ts";
import type { NormalizedSqlCommit } from "../../../shared/protocol/src/sqlCommit.ts";
import { parseJsonObject } from "../../../shared/protocol/jsonValue.ts";
import { objectProperty } from "../../../shared/protocol/objectProperty.ts";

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
    "modules",
    "plugins",
    "pluginCustomStorage",
  ]);
  return Object.entries(database)
    .filter(([key]) => !skipKeys.has(key))
    .map(([key, value]) => ({ key, value }));
}

function pluginStorageUpserts(database: JsonObject) {
  const value = objectProperty(database, "pluginCustomStorage");
  const record = parseJsonObject(value);
  if (!record) return [];
  return Object.entries(record).map(([key, value]) => ({ key, value }));
}

function collectionUpserts(
  database: JsonObject,
  key: string,
  dataKey: "id" | "chaId",
) {
  return jsonArray(objectProperty(database, key)).flatMap((value, position) => {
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
  NormalizedSqlCommit["plugins"]
>["upserts"][number];
type PluginCollectionScript = NonNullable<
  NormalizedSqlCommit["plugins"]
>["scripts"][number];

function pluginCollectionUpserts(database: JsonObject) {
  const upserts: PluginCollectionUpsert[] = [];
  const scripts: PluginCollectionScript[] = [];
  for (const [position, value] of jsonArray(
    objectProperty(database, "plugins"),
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
  character?: NormalizedSqlCommit["characters"][number];
  chats: NormalizedSqlCommit["chats"];
  messages: NormalizedSqlCommit["messages"];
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
  const chatResult: NormalizedSqlCommit["chats"] = [];
  const messageResult: NormalizedSqlCommit["messages"] = [];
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
  const characters: NormalizedSqlCommit["characters"] = [];
  const chats: NormalizedSqlCommit["chats"] = [];
  const messages: NormalizedSqlCommit["messages"] = [];
  jsonArray(objectProperty(database, "characters")).forEach(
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

export function buildReplacementCommit(database: Database): NormalizedSqlCommit {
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
    presets: { upserts: collectionUpserts(raw, "botPresets", "id"), deletes: [] },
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
