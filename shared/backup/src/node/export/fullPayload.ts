import { randomUUID } from "node:crypto";
import type { Database } from "../../../../protocol/domain/legacy/database.ts";
import type {
  character,
  groupChat,
} from "../../../../protocol/domain/legacy/character.ts";
import type { Chat, Message } from "../../../../protocol/domain/legacy/chat.ts";
import {
  sqlSettingUpsertSchema,
  type SqlSettingUpsert,
} from "../../../../protocol/domain/settingSchema.ts";
import settings from "../../../../protocol/settings.ts";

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
  data: object;
}

/** Chat row emitted by the full backup payload. */
interface FullBackupChatRecord {
  id: string;
  characterId: string;
  position: number;
  data: object;
}

/** Message row emitted by the full backup payload. */
interface FullBackupMessageRecord {
  id: string;
  chatId: string;
  position: number;
  data: object;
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

/** Accumulated payload rows emitted while walking the source database. */
interface FullBackupPayloadRows {
  characters: FullBackupCharacterRecord[];
  characterIds: string[];
  chats: FullBackupChatRecord[];
  chatManifests: FullBackupChatManifest[];
  messages: FullBackupMessageRecord[];
  messageManifests: FullBackupMessageManifest[];
}

type FullBackupCharacter = (character | groupChat) & {
  detailsLoaded?: boolean;
};

type FullBackupChat = Chat & {
  messagesLoaded?: boolean;
  detailsLoaded?: boolean;
};

function characterDataOf(entry: FullBackupCharacter): object {
  const data: Partial<FullBackupCharacter> = { ...entry };
  delete data.chats;
  delete data.chaId;
  delete data.detailsLoaded;
  return data;
}

function chatDataOf(chat: FullBackupChat): object {
  const data: Partial<FullBackupChat> = { ...chat };
  delete data.message;
  delete data.id;
  delete data.messagesLoaded;
  delete data.detailsLoaded;
  return data;
}

function messageDataOf(message: Message): object {
  const data: Partial<Message> = { ...message };
  delete data.chatId;
  return data;
}

function collectRootUpserts(
  database: Partial<Database>,
): SqlSettingUpsert[] {
  const rootUpserts: SqlSettingUpsert[] = [];
  for (const [key, value] of Object.entries(database)) {
    if (key === "characters" || LEGACY_PERSONA_MIRROR_KEY_SET.has(key)) {
      continue;
    }

    const parsed = sqlSettingUpsertSchema.safeParse({ key, value });
    if (parsed.success) rootUpserts.push(parsed.data);
  }
  return rootUpserts;
}

function collectMessageRecords(
  rows: FullBackupPayloadRows,
  chat: FullBackupChat,
  chatId: string,
  idFactory: () => string,
): void {
  const messageIds: string[] = [];
  if (chat.messagesLoaded !== false) {
    const sourceMessages = chat.message;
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
  sourceChats: FullBackupChat[],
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
  sourceCharacters: FullBackupCharacter[],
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
    const entry = sourceCharacters[characterPosition];
    const characterId = entry.chaId || idFactory();
    entry.chaId = characterId;
    rows.characterIds.push(characterId);

    rows.characters.push({
      id: characterId,
      position: characterPosition,
      data: characterDataOf(entry),
    });

    collectChatRecords(rows, characterId, entry.chats, idFactory);
  }

  return rows;
}

/**
 * Builds a full-replacement SQL sync payload from a typed database snapshot.
 * 타입이 지정된 데이터베이스 스냅샷에서 전체 교체 SQL 동기화 페이로드를 생성함.
 *
 * @param database - Source database snapshot. 원본 데이터베이스 스냅샷.
 * @param options - Optional ID generator overrides. 선택적 ID 생성기 재정의 옵션.
 * @returns Full backup payload ready for SQL commit. SQL 커밋용 전체 백업 페이로드.
 */
export function buildFullBackupPayload(
  database: Partial<Database>,
  options: FullBackupPayloadOptions = {},
) {
  const idFactory = options.idFactory ?? randomUUID;
  const rootUpserts = collectRootUpserts(database);
  const rows = collectCharacterRecords(database.characters ?? [], idFactory);

  return {
    replaceAll: true,
    baseRevision: 0,
    root: { upserts: rootUpserts, deletes: [] },
    ...rows,
  };
}
