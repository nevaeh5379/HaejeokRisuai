import type {
  Message,
} from "@risuai/protocol/domain/database.ts";
import type { Chat } from "@risuai/protocol/domain/legacy/chat.ts";
import type {
  character,
  groupChat,
} from "@risuai/protocol/domain/legacy/character.ts";
import type { Database } from "@risuai/protocol/domain/legacy/database.ts";
import type { AuthorNoteRow } from "@risuai/protocol/src/authorNotes.ts";
import { objectProperty } from "@risuai/protocol/objectProperty.ts";
import { v4 as uuidv4 } from "uuid";
import { z } from "zod";
import { isLegacyPersonaMirrorKey } from "./sqlDeferredSettings";

export type {
  SqlSettingUpsert,
  SqlCharacterUpsert,
  SqlCharacterTouch,
  SqlChatUpsert,
  SqlMessageUpsert,
  SqlModuleUpsert,
  SqlCommitResult,
} from "../../../../shared/protocol/src/sqlCommit.ts";
import type {
  SqlCommit,
  SqlPresetUpsert,
} from "../../../../shared/protocol/src/sqlCommit.ts";

export type { SqlCommit, SqlPresetUpsert };

export class SqlRevisionConflictError extends Error {
  constructor(readonly currentRevision: number) {
    super(`SQL revision conflict: current revision is ${currentRevision}`);
    this.name = "SqlRevisionConflictError";
  }
}

export function createEmptySqlCommit(
  baseRevision: number,
  action?: string,
): SqlCommit {
  return {
    baseRevision,
    action,
    root: { upserts: [], deletes: [] },
    characters: [],
    characterTouches: [],
    characterDeletes: [],
    chats: [],
    chatManifests: [],
    chatDeletes: [],
    messages: [],
    messageManifests: [],
    messageDeletes: [],
  };
}

function hasRootChanges(commit: SqlCommit): boolean {
  return (
    (commit.authorNotes?.length ?? 0) > 0 ||
    commit.root.upserts.length > 0 ||
    commit.root.deletes.length > 0
  );
}

function hasPluginStorageChanges(commit: SqlCommit): boolean {
  const storage = commit.pluginStorage;
  if (!storage) return false;
  return (
    storage.upserts.length > 0 || storage.deletes.length > 0 || Boolean(storage.clear)
  );
}

function hasPresetsChanges(commit: SqlCommit): boolean {
  const presets = commit.presets;
  if (!presets) return false;
  return (
    presets.upserts.length > 0 ||
    presets.deletes.length > 0 ||
    presets.order !== undefined ||
    presets.activeId !== undefined
  );
}

function hasModulesChanges(commit: SqlCommit): boolean {
  const modules = commit.modules;
  if (!modules) return false;
  return (
    modules.upserts.length > 0 ||
    modules.deletes.length > 0 ||
    modules.order !== undefined
  );
}

function hasPluginsChanges(commit: SqlCommit): boolean {
  const plugins = commit.plugins;
  if (!plugins) return false;
  return (
    plugins.upserts.length > 0 ||
    plugins.deletes.length > 0 ||
    plugins.order !== undefined ||
    (plugins.scripts?.length ?? 0) > 0 ||
    (plugins.enabled?.length ?? 0) > 0
  );
}

function hasCharacterChanges(commit: SqlCommit): boolean {
  return (
    commit.characters.length > 0 ||
    (commit.characterTouches !== undefined &&
      commit.characterTouches.length > 0) ||
    commit.characterIds !== undefined ||
    (commit.characterDeletes !== undefined &&
      commit.characterDeletes.length > 0)
  );
}

function hasChatChanges(commit: SqlCommit): boolean {
  return (
    commit.chats.length > 0 ||
    commit.chatManifests.length > 0 ||
    (commit.chatDeletes !== undefined && commit.chatDeletes.length > 0)
  );
}

function hasMessageChanges(commit: SqlCommit): boolean {
  return (
    commit.messages.length > 0 ||
    commit.messageManifests.length > 0 ||
    (commit.messageDeletes !== undefined && commit.messageDeletes.length > 0)
  );
}

export function hasSqlCommitChanges(commit: SqlCommit): boolean {
  const checks: boolean[] = [
    hasRootChanges(commit),
    hasPluginStorageChanges(commit),
    hasPresetsChanges(commit),
    hasModulesChanges(commit),
    hasPluginsChanges(commit),
    hasCharacterChanges(commit),
    hasChatChanges(commit),
    hasMessageChanges(commit),
  ];
  return checks.some(Boolean);
}

export { mergeLegacyModulesIntoCommit } from "@risuai/storage-core/sqlCommitCompatibility";

export function sqlCharacterData(value: character | groupChat): unknown {
  const data = { ...value };
  Reflect.deleteProperty(data, "chats");
  Reflect.deleteProperty(data, "chaId");
  return data;
}

export function sqlChatData(value: Chat): unknown {
  const data = { ...value };
  Reflect.deleteProperty(data, "message");
  Reflect.deleteProperty(data, "id");
  return data;
}

export function sqlMessageData(value: Message): unknown {
  const data = { ...value };
  Reflect.deleteProperty(data, "chatId");
  return data;
}

const chatArraySchema = z.custom<Chat[]>((value) => Array.isArray(value));
const messageArraySchema = z.custom<Message[]>((value) => Array.isArray(value));
const legacyCharacterArraySchema = z.custom<Array<character | groupChat>>(
  (value) => Array.isArray(value),
);
const authorNoteRowsSchema = z.array(
  z.custom<AuthorNoteRow>(
    (value) =>
      value !== null && typeof value === "object" && !Array.isArray(value),
  ),
);

function readChats(value: object): Chat[] {
  const parsed = chatArraySchema.safeParse(objectProperty(value, "chats"));
  return parsed.success ? parsed.data : [];
}

function readMessages(value: object): Message[] {
  const parsed = messageArraySchema.safeParse(
    objectProperty(value, "message"),
  );
  return parsed.success ? parsed.data : [];
}

function readCharacters(database: Database): Array<character | groupChat> {
  const parsed = legacyCharacterArraySchema.safeParse(
    objectProperty(database, "characters"),
  );
  return parsed.success ? parsed.data : [];
}

function ensureCharacterId(value: character | groupChat): string {
  if (value.chaId.length === 0) value.chaId = uuidv4();
  return value.chaId;
}

function ensureChatId(chat: Chat): string {
  const existing = chat.id;
  if (existing) return existing;
  const created = uuidv4();
  chat.id = created;
  return created;
}

/**
 * Legacy saves can contain repeated message IDs within one chat. Relational
 * storage uses (chat_id, id) as the message primary key, so leaving those IDs
 * unchanged either drops a message or makes PostgreSQL reject the whole
 * restore. Keep the first occurrence stable and assign fresh IDs only to
 * missing or later conflicting messages.
 */
function ensureUniqueMessageIds(messages: Message[]): string[] {
  const usedIds = new Set<string>();
  const messageIds: string[] = [];

  for (const message of messages) {
    let messageId = message.chatId;
    if (!messageId || usedIds.has(messageId)) {
      do messageId = uuidv4();
      while (usedIds.has(messageId));
      message.chatId = messageId;
    }
    usedIds.add(messageId);
    messageIds.push(messageId);
  }

  return messageIds;
}

function readAuthorNoteRows(database: Database): AuthorNoteRow[] {
  const parsed = authorNoteRowsSchema.safeParse(
    objectProperty(database, "globalAuthorNotes"),
  );
  return parsed.success ? parsed.data : [];
}

function readAuthorNoteScriptWrite(database: Database): boolean {
  const settings = objectProperty(database, "globalAuthorNoteSettings");
  if (settings === null || typeof settings !== "object") return false;
  return objectProperty(settings, "allowScriptWrite") === true;
}

function buildAuthorNoteRestore(database: Database) {
  return [
    {
      type: "restore" as const,
      rows: readAuthorNoteRows(database),
      allowScriptWrite: readAuthorNoteScriptWrite(database),
    },
  ];
}

function ensurePluginStorage(database: Database): void {
  if (objectProperty(database, "pluginCustomStorage") == null) {
    database.pluginCustomStorage = {};
  }
}

function buildPluginStorageSection(database: Database) {
  return {
    upserts: Object.entries(database.pluginCustomStorage).map(
      ([key, value]) => ({ key, value }),
    ),
    deletes: [],
    clear: true,
  };
}

function buildPresetsSection(
  database: Database,
): NonNullable<SqlCommit["presets"]> | undefined {
  const portablePresets = Array.isArray(database.botPresets)
    ? database.botPresets
    : [];
  if (portablePresets.length === 0) return undefined;
  const activePresetIndex = Math.max(
    0,
    Math.min(
      Number(database.botPresetsId) || 0,
      portablePresets.length - 1,
    ),
  );
  const presetIds = portablePresets.map(() => uuidv4());
  const upserts: SqlPresetUpsert[] = portablePresets.map((data, position) => {
    const migratedData =
      position === activePresetIndex &&
      typeof database.moduleIntergration === "string"
        ? { ...data, moduleIntergration: database.moduleIntergration }
        : data;
    return {
      id: presetIds[position],
      position,
      data: migratedData,
    };
  });
  return {
    upserts,
    deletes: [],
    order: presetIds,
    activeId: presetIds[activePresetIndex],
  };
}

function buildModulesSection(database: Database) {
  const modules = Array.isArray(database.modules) ? database.modules : [];
  return {
    upserts: modules.map((data, position) => ({
      id: data.id,
      position,
      data,
    })),
    deletes: [],
    order: modules.map((module) => module.id),
  };
}

function buildPluginsSection(database: Database) {
  const plugins = Array.isArray(database.plugins) ? database.plugins : [];
  const pluginIds = plugins.map(() => uuidv4());
  return {
    upserts: plugins.map((plugin, position) => {
      const data = { ...plugin };
      Reflect.deleteProperty(data, "script");
      return { id: pluginIds[position], position, data };
    }),
    deletes: [],
    order: pluginIds,
    scripts: plugins.map((plugin, position) => ({
      id: pluginIds[position],
      script: plugin.script,
    })),
  };
}

const ROOT_SKIP_KEYS = new Set<string>([
  "globalAuthorNotes",
  "globalAuthorNoteSettings",
  "characters",
  "isSql",
  "botPresets",
  "botPresetsId",
  "modules",
  "plugins",
  // Preset activation is owned by the presets section: the server derives
  // `activeBotPresetId` from presets.activeId and pushes it into the root
  // upserts itself. Emitting it here as well would duplicate the key in a
  // single bulk upsert, which PostgreSQL rejects with "ON CONFLICT DO
  // UPDATE command cannot affect row a second time" during restores.
  "activeBotPresetId",
]);

function shouldEmitRootSetting(key: string, value: unknown): boolean {
  return (
    !ROOT_SKIP_KEYS.has(key) &&
    value !== undefined &&
    typeof value !== "function" &&
    !isLegacyPersonaMirrorKey(key)
  );
}

function appendRootUpserts(database: Database, commit: SqlCommit): void {
  for (const [key, value] of Object.entries(database)) {
    if (shouldEmitRootSetting(key, value)) {
      commit.root.upserts.push({ key, value });
    }
  }
}

function appendReplaceChat(
  commit: SqlCommit,
  chat: Chat,
  characterId: string,
  position: number,
): void {
  const chatId = ensureChatId(chat);
  commit.chats.push({
    id: chatId,
    characterId,
    position,
    data: sqlChatData(chat),
  });
  const messages = readMessages(chat);
  const messageIds = ensureUniqueMessageIds(messages);
  commit.messageManifests.push({ chatId, ids: messageIds });
  for (let index = 0; index < messages.length; index++) {
    commit.messages.push({
      id: messageIds[index],
      chatId,
      position: index,
      data: sqlMessageData(messages[index]),
    });
  }
}

function appendReplaceCharacter(
  commit: SqlCommit,
  characterIds: string[],
  current: character | groupChat,
  position: number,
): void {
  const characterId = ensureCharacterId(current);
  characterIds.push(characterId);
  commit.characters.push({
    id: characterId,
    position,
    data: sqlCharacterData(current),
  });
  const chats = readChats(current);
  commit.chatManifests.push({
    characterId,
    ids: chats.map(ensureChatId),
  });
  for (let chatPosition = 0; chatPosition < chats.length; chatPosition++) {
    appendReplaceChat(commit, chats[chatPosition], characterId, chatPosition);
  }
}

function appendReplaceCharacters(
  database: Database,
  commit: SqlCommit,
): void {
  const characterIds: string[] = [];
  const characters = readCharacters(database);
  for (let position = 0; position < characters.length; position++) {
    appendReplaceCharacter(commit, characterIds, characters[position], position);
  }
  commit.characterIds = characterIds;
}

/** Used only by explicit database import/reset. Normal persistence must not call this. */
export function buildSqlReplaceCommit(
  database: Database,
  baseRevision: number,
): SqlCommit {
  const commit = createEmptySqlCommit(baseRevision, "replace-all");
  commit.replaceAll = true;
  commit.authorNotes = buildAuthorNoteRestore(database);
  ensurePluginStorage(database);
  commit.pluginStorage = buildPluginStorageSection(database);
  const presets = buildPresetsSection(database);
  if (presets) commit.presets = presets;
  commit.modules = buildModulesSection(database);
  commit.plugins = buildPluginsSection(database);
  appendRootUpserts(database, commit);
  appendReplaceCharacters(database, commit);
  return commit;
}

/**
 * Build only the root/settings portion of a replace-all commit. Capacitor uses
 * this together with entity batches so a large legacy database is never
 * duplicated into one giant SqlCommit object before native streaming starts.
 */
export function buildSqlReplaceRootCommit(
  database: Database,
  baseRevision: number,
): SqlCommit {
  const withoutCharacters = { ...database };
  Reflect.deleteProperty(withoutCharacters, "characters");
  return buildSqlReplaceCommit(withoutCharacters, baseRevision);
}

interface CharacterEntityCommitInput {
  current: character | groupChat;
  characterId: string;
  position: number;
  chats: Chat[];
  baseRevision: number;
}

function buildCharacterEntityCommit(
  input: CharacterEntityCommitInput,
): SqlCommit {
  const commit = createEmptySqlCommit(input.baseRevision, "replace-entities");
  commit.characters.push({
    id: input.characterId,
    position: input.position,
    data: sqlCharacterData(input.current),
  });
  commit.chatManifests.push({
    characterId: input.characterId,
    ids: input.chats.map(ensureChatId),
  });
  return commit;
}

interface ChatEntityCommitInput {
  chat: Chat;
  character: character | groupChat;
  position: number;
  messageIds: string[];
  baseRevision: number;
}

function buildChatEntityCommit(input: ChatEntityCommitInput): SqlCommit {
  const commit = createEmptySqlCommit(input.baseRevision, "replace-entities");
  const chatId = ensureChatId(input.chat);
  commit.chats.push({
    id: chatId,
    characterId: ensureCharacterId(input.character),
    position: input.position,
    data: sqlChatData(input.chat),
  });
  commit.messageManifests.push({
    chatId,
    ids: input.messageIds,
  });
  return commit;
}

interface MessageBatchCommitInput {
  chat: Chat;
  messageIds: string[];
  messages: Message[];
  baseRevision: number;
  messageBatchSize: number;
}

function* iterateMessageBatchCommits(
  input: MessageBatchCommitInput,
): Generator<SqlCommit> {
  const chatId = ensureChatId(input.chat);
  for (
    let offset = 0;
    offset < input.messages.length;
    offset += input.messageBatchSize
  ) {
    const commit = createEmptySqlCommit(input.baseRevision, "replace-entities");
    const end = Math.min(
      input.messages.length,
      offset + input.messageBatchSize,
    );
    for (let index = offset; index < end; index++) {
      commit.messages.push({
        id: input.messageIds[index],
        chatId,
        position: index,
        data: sqlMessageData(input.messages[index]),
      });
    }
    yield commit;
  }
}

export function* iterateSqlReplaceEntityCommits(
  database: Database,
  baseRevision: number,
  messageBatchSize = 128,
): Generator<SqlCommit> {
  if (!Number.isSafeInteger(messageBatchSize) || messageBatchSize < 1) {
    throw new Error(
      "SQL restore message batch size must be a positive integer",
    );
  }

  const characterIds: string[] = [];
  const characters = readCharacters(database);
  for (let position = 0; position < characters.length; position++) {
    const current = characters[position];
    const characterId = ensureCharacterId(current);
    characterIds.push(characterId);
    const chats = readChats(current);
    yield buildCharacterEntityCommit({
      current,
      characterId,
      position,
      chats,
      baseRevision,
    });
    for (let chatPosition = 0; chatPosition < chats.length; chatPosition++) {
      const chat = chats[chatPosition];
      const messages = readMessages(chat);
      const messageIds = ensureUniqueMessageIds(messages);
      yield buildChatEntityCommit({
        chat,
        character: current,
        position: chatPosition,
        messageIds,
        baseRevision,
      });
      yield* iterateMessageBatchCommits({
        chat,
        messageIds,
        messages,
        baseRevision,
        messageBatchSize,
      });
    }
  }

  const orderCommit = createEmptySqlCommit(baseRevision, "replace-entities");
  orderCommit.characterIds = characterIds;
  yield orderCommit;
}
