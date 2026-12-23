import { randomUUID } from "node:crypto";
import { z } from "zod";
import settings from "../../../../protocol/settings.ts";
import type { JsonObject } from "../../../../protocol/json.ts";

const LEGACY_PERSONA_MIRROR_KEY_SET = new Set<string>(
  settings.LEGACY_PERSONA_MIRROR_KEYS,
);

export interface FullBackupPayloadOptions {
  idFactory?: () => string;
}

/** Character row emitted by the full backup payload. */
interface FullBackupCharacterRecord {
  id: string;
  position: number;
  data: unknown;
}

/** Chat row emitted by the full backup payload. */
interface FullBackupChatRecord {
  id: string;
  characterId: string;
  position: number;
  data: unknown;
}

/** Message row emitted by the full backup payload. */
interface FullBackupMessageRecord {
  id: string;
  chatId: string;
  position: number;
  data: unknown;
}

/** Per-chat list of emitted message ids. */
interface FullBackupMessageManifest {
  chatId: string;
  ids: string[];
}

/** Per-character list of emitted chat ids. */
interface FullBackupChatManifest {
  characterId: string;
  ids: string[];
}

/** Source chat shape read from the database. */
interface FullPayloadSourceChat {
  id?: string;
  message?: Array<{ chatId?: string }>;
  messagesLoaded?: boolean;
  detailsLoaded?: boolean;
}

/** Source shape read from the database. */
interface FullPayloadSourceCharacter {
  chaId?: string;
  chats?: FullPayloadSourceChat[];
  detailsLoaded?: boolean;
}

const sourceMessageSchema = z.looseObject({
  chatId: z.string().optional().catch(undefined),
});

const sourceChatSchema = z.looseObject({
  id: z.string().optional().catch(undefined),
  message: z.array(sourceMessageSchema).optional().catch(undefined),
  messagesLoaded: z.boolean().optional().catch(undefined),
  detailsLoaded: z.boolean().optional().catch(undefined),
});

/** Validates untrusted character rows while preserving their extra fields. */
const sourceCharacterSchema = z.looseObject({
  chaId: z.string().optional().catch(undefined),
  chats: z.array(sourceChatSchema).optional().catch(undefined),
  detailsLoaded: z.boolean().optional().catch(undefined),
});

/** Accumulated payload rows emitted while walking the source database. */
interface FullBackupPayloadRows {
  characters: FullBackupCharacterRecord[];
  characterIds: string[];
  chats: FullBackupChatRecord[];
  chatManifests: FullBackupChatManifest[];
  messages: FullBackupMessageRecord[];
  messageManifests: FullBackupMessageManifest[];
}

function characterDataOf(character: FullPayloadSourceCharacter): object {
  const data = { ...character };
  delete data.chats;
  delete data.chaId;
  delete data.detailsLoaded;
  return data;
}

function chatDataOf(chat: FullPayloadSourceChat): object {
  const data = { ...chat };
  delete data.message;
  delete data.id;
  delete data.messagesLoaded;
  delete data.detailsLoaded;
  return data;
}

function messageDataOf(message: { chatId?: string }): object {
  const data = { ...message };
  delete data.chatId;
  return data;
}

function collectRootUpserts(
  database: JsonObject,
): Array<{ key: string; value: unknown }> {
  const rootUpserts: Array<{ key: string; value: unknown }> = [];
  for (const [key, value] of Object.entries(database)) {
    if (
      key === "characters" ||
      value === null ||
      LEGACY_PERSONA_MIRROR_KEY_SET.has(key)
    ) {
      continue;
    }

    rootUpserts.push({ key, value });
  }
  return rootUpserts;
}

function collectMessageRecords(
  rows: FullBackupPayloadRows,
  chat: FullPayloadSourceChat,
  chatId: string,
  idFactory: () => string,
): void {
  const messageIds: string[] = [];
  if (chat.messagesLoaded !== false) {
    const sourceMessages = Array.isArray(chat.message) ? chat.message : [];
    for (
      let messagePosition = 0;
      messagePosition < sourceMessages.length;
      messagePosition++
    ) {
      const message = sourceMessages[messagePosition];
      const messageId = message.chatId || idFactory();
      message.chatId = messageId;
      messageIds.push(messageId);

      rows.messages.push({
        id: messageId,
        chatId,
        position: messagePosition,
        data: messageDataOf(message),
      });
    }
  }
  rows.messageManifests.push({ chatId, ids: messageIds });
}

function collectChatRecords(
  rows: FullBackupPayloadRows,
  characterId: string,
  sourceChats: FullPayloadSourceChat[],
  idFactory: () => string,
): void {
  const chatIds: string[] = [];
  for (
    let chatPosition = 0;
    chatPosition < sourceChats.length;
    chatPosition++
  ) {
    const chat = sourceChats[chatPosition];
    const chatId = chat.id || idFactory();
    chat.id = chatId;
    chatIds.push(chatId);

    rows.chats.push({
      id: chatId,
      characterId,
      position: chatPosition,
      data: chatDataOf(chat),
    });

    collectMessageRecords(rows, chat, chatId, idFactory);
  }
  rows.chatManifests.push({ characterId, ids: chatIds });
}

function collectCharacterRecords(
  sourceCharacters: FullPayloadSourceCharacter[],
  idFactory: () => string,
): FullBackupPayloadRows {
  const rows: FullBackupPayloadRows = {
    characters: [],
    characterIds: [],
    chats: [],
    chatManifests: [],
    messages: [],
    messageManifests: [],
  };

  for (
    let characterPosition = 0;
    characterPosition < sourceCharacters.length;
    characterPosition++
  ) {
    const character = sourceCharacters[characterPosition];
    const characterId = character.chaId || idFactory();
    character.chaId = characterId;
    rows.characterIds.push(characterId);

    rows.characters.push({
      id: characterId,
      position: characterPosition,
      data: characterDataOf(character),
    });

    const sourceChats = Array.isArray(character.chats) ? character.chats : [];
    collectChatRecords(rows, characterId, sourceChats, idFactory);
  }

  return rows;
}

function parseSourceCharacters(
  value: unknown,
): FullPayloadSourceCharacter[] {
  const sourceCharacters: FullPayloadSourceCharacter[] = [];
  if (!Array.isArray(value)) return sourceCharacters;
  for (let index = 0; index < value.length; index += 1) {
    const item: unknown = value[index];
    const parsed = sourceCharacterSchema.safeParse(item);
    if (parsed.success) sourceCharacters.push(parsed.data);
  }
  return sourceCharacters;
}

export function buildFullBackupPayload(
  database: JsonObject,
  options: FullBackupPayloadOptions = {},
) {
  const idFactory = options.idFactory ?? randomUUID;
  const rootUpserts = collectRootUpserts(database);
  const sourceCharacters = parseSourceCharacters(database.characters);
  const rows = collectCharacterRecords(sourceCharacters, idFactory);

  return {
    replaceAll: true,
    baseRevision: 0,
    root: { upserts: rootUpserts, deletes: [] },
    ...rows,
  };
}