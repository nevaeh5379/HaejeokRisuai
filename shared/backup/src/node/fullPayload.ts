import { randomUUID } from "node:crypto";
import settings from "../../../protocol/settings.ts";
import type { JsonObject } from "../../../protocol/json.ts";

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

function isFullPayloadSourceCharacters(
  value: unknown,
): value is FullPayloadSourceCharacter[] {
  return Array.isArray(value);
}

export function buildFullBackupPayload(
  database: JsonObject,
  options: FullBackupPayloadOptions = {},
) {
  const idFactory = options.idFactory ?? randomUUID;
  const rootUpserts: Array<{ key: string; value: unknown }> = [];
  const dbKeys = Object.keys(database);
  for (let i = 0; i < dbKeys.length; i++) {
    const key = dbKeys[i];
    const value = database[key];
    if (
      key === "characters" ||
      value === null ||
      LEGACY_PERSONA_MIRROR_KEY_SET.has(key)
    ) {
      continue;
    }

    rootUpserts.push({ key, value });
  }

  const characters: FullBackupCharacterRecord[] = [];
  const characterIds: string[] = [];
  const chats: FullBackupChatRecord[] = [];
  const chatManifests: FullBackupChatManifest[] = [];
  const messages: FullBackupMessageRecord[] = [];
  const messageManifests: FullBackupMessageManifest[] = [];
  const rawCharacters = database.characters;
  const sourceCharacters: FullPayloadSourceCharacter[] =
    isFullPayloadSourceCharacters(rawCharacters) ? rawCharacters : [];

  for (
    let characterPosition = 0;
    characterPosition < sourceCharacters.length;
    characterPosition++
  ) {
    const character = sourceCharacters[characterPosition];
    const characterId = character.chaId || idFactory();
    character.chaId = characterId;
    characterIds.push(characterId);

    const {
      chats: _chats,
      chaId: _chaId,
      detailsLoaded: _detailsLoaded,
      ...characterData
    } = character;
    characters.push({
      id: characterId,
      position: characterPosition,
      data: characterData,
    });

    const sourceChats = Array.isArray(character.chats) ? character.chats : [];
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

      const {
        message: _message,
        id: _id,
        messagesLoaded: _messagesLoaded,
        detailsLoaded: _chatDetailsLoaded,
        ...chatData
      } = chat;
      chats.push({
        id: chatId,
        characterId,
        position: chatPosition,
        data: chatData,
      });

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

          const { chatId: _messageId, ...messageData } = message;
          messages.push({
            id: messageId,
            chatId,
            position: messagePosition,
            data: messageData,
          });
        }
      }
      messageManifests.push({ chatId, ids: messageIds });
    }
    chatManifests.push({ characterId, ids: chatIds });
  }

  return {
    replaceAll: true,
    baseRevision: 0,
    root: { upserts: rootUpserts, deletes: [] },
    characters,
    characterIds,
    chats,
    chatManifests,
    messages,
    messageManifests,
  };
}
