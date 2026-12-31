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
  SqlPluginStorageUpsert,
  SqlPluginUpsert,
  SqlPresetUpsert,
  SqlSettingUpsert,
} from "../../../shared/protocol/src/sqlCommit.ts";
import { sqlSettingUpsertSchema } from "../../../shared/protocol/domain/settingSchema.ts";
import { z } from "zod";
import {
  characterDataSchema,
  chatDataSchema,
  messageDataSchema,
  moduleDataSchema,
  pluginDataSchema,
  presetDataSchema,
} from "../../../shared/protocol/src/sqlCommitPayloadSchemas.ts";
import type { PostgresDatabase } from "../kysely/type.ts";
import { commitChanges } from "./commitChanges.ts";

/** Legacy snapshot sections validated before destructive replacement. 파괴적 교체 전에 검증하는 레거시 스냅샷 구역. */
type LegacySnapshotInput = Omit<Database, "pluginCustomStorage"> & {
  pluginCustomStorage?: unknown;
  globalAuthorNotes?: unknown;
  globalAuthorNoteSettings?: unknown;
};

const authorNoteRowSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  content: z.string(),
  contentHash: z.string(),
  updatedAt: z.number(),
});
const authorNoteRowsSchema = z.array(authorNoteRowSchema);
const authorNoteSettingsSchema = z.strictObject({
  allowScriptWrite: z.boolean(),
});

const snapshotMessageSchema = messageDataSchema;
const snapshotChatSchema = z.strictObject({
  ...chatDataSchema.shape,
  message: z.array(snapshotMessageSchema).optional(),
});
type SnapshotChat = z.infer<typeof snapshotChatSchema>;

const snapshotCharacterSchema = z.strictObject({
  ...characterDataSchema.shape,
  chats: z.array(snapshotChatSchema).optional(),
});
type SnapshotCharacter = z.infer<typeof snapshotCharacterSchema>;

const snapshotPresetSchema = presetDataSchema;
const snapshotModuleSchema = moduleDataSchema;
const snapshotPluginSchema = z.strictObject({
  ...pluginDataSchema.shape,
  script: z.string().optional(),
});

const snapshotPresetIndexSchema = z
  .union([z.number(), z.string().regex(/^-?\d+$/)])
  .nullish();

/** Parses an optional snapshot array while rejecting invalid values. 선택적 스냅샷 배열을 검증하며 잘못된 값은 거부한다. */
function parseOptionalArray<T>(
  value: unknown,
  schema: z.ZodType<T[]>,
  label: string,
): T[] {
  if (value === undefined) return [];
  try {
    return schema.parse(value);
  } catch (error) {
    throw new TypeError(`${label} is invalid`, { cause: error });
  }
}

/** Returns a non-empty string id, or the generated fallback. 비어 있지 않은 문자열 ID 또는 생성된 대체 ID를 반환한다. */
function nonEmptyId(
  value: string | null | undefined,
  fallback: () => string,
): string {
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
function collectRootUpserts(raw: LegacySnapshotInput): SqlSettingUpsert[] {
  const rootUpserts: SqlSettingUpsert[] = [];
  for (const [key, value] of Object.entries(raw)) {
    if (SNAPSHOT_ROOT_SECTION_KEYS.has(key)) continue;
    const parsed = sqlSettingUpsertSchema.safeParse({ key, value });
    if (parsed.success) rootUpserts.push(parsed.data);
  }
  return rootUpserts;
}

/** Collects the author-note restore of one legacy snapshot. 레거시 스냅샷 하나의 작성자 노트 복원을 수집한다. */
function collectAuthorNoteRestore(
  raw: LegacySnapshotInput,
): NonNullable<SqlCommit["authorNotes"]> {
  const rows =
    raw.globalAuthorNotes === undefined
      ? []
      : authorNoteRowsSchema.parse(raw.globalAuthorNotes);
  const settings =
    raw.globalAuthorNoteSettings === undefined
      ? undefined
      : authorNoteSettingsSchema.parse(raw.globalAuthorNoteSettings);
  return [
    {
      type: "restore",
      rows,
      allowScriptWrite:
        settings === undefined ? false : settings.allowScriptWrite,
      clear: true,
    },
  ];
}

/** Collects the plugin custom storage upserts of one snapshot. */
function collectPluginStorageUpserts(
  raw: LegacySnapshotInput,
): SqlPluginStorageUpsert[] {
  const storage = raw.pluginCustomStorage;
  const upserts: SqlPluginStorageUpsert[] = [];
  if (storage === undefined) return upserts;
  if (storage === null || typeof storage !== "object" || Array.isArray(storage)) {
    throw new TypeError("pluginCustomStorage must be an object");
  }
  for (const [key, value] of Object.entries(storage)) {
    if (value === undefined) continue;
    upserts.push({
      key,
      value: typeof value === "string" ? value : JSON.stringify(value),
    });
  }
  return upserts;
}

/** Collects the preset upserts of one legacy snapshot. */
function collectPresetUpserts(raw: LegacySnapshotInput): SqlPresetUpsert[] {
  const presetUpserts: SqlPresetUpsert[] = [];
  const presets = parseOptionalArray(
    raw.botPresets,
    z.array(snapshotPresetSchema),
    "botPresets",
  );
  for (let i = 0; i < presets.length; i++) {
    const preset = presets[i];
    presetUpserts.push({
      id: nonEmptyId(preset.id, randomUuid),
      position: i,
      data: preset,
    });
  }
  return presetUpserts;
}

function collectPresetSection(
  raw: LegacySnapshotInput,
): NonNullable<SqlCommit["presets"]> {
  const upserts = collectPresetUpserts(raw);
  const presetCount = upserts.length;
  const rawIndex = snapshotPresetIndexSchema.parse(raw.botPresetsId);
  const activeIndex =
    presetCount === 0
      ? -1
      : Math.max(
          0,
          Math.min(Math.trunc(Number(rawIndex ?? 0)), presetCount - 1),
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
function collectModuleUpserts(raw: LegacySnapshotInput): SqlModuleUpsert[] {
  const moduleUpserts: SqlModuleUpsert[] = [];
  const modules = parseOptionalArray(
    raw.modules,
    z.array(snapshotModuleSchema),
    "modules",
  );
  for (let i = 0; i < modules.length; i++) {
    const mod = modules[i];
    moduleUpserts.push({
      id: nonEmptyId(mod.id, randomUuid),
      position: i,
      data: mod,
    });
  }
  return moduleUpserts;
}

/** Collects the plugin upserts and scripts of one legacy snapshot. */
function collectPluginUpserts(raw: LegacySnapshotInput): {
  pluginUpserts: SqlPluginUpsert[];
  pluginScripts: SqlPluginScriptUpsert[];
} {
  const pluginUpserts: SqlPluginUpsert[] = [];
  const pluginScripts: SqlPluginScriptUpsert[] = [];
  const plugins = parseOptionalArray(
    raw.plugins,
    z.array(snapshotPluginSchema),
    "plugins",
  );
  for (let i = 0; i < plugins.length; i++) {
    const plugin = plugins[i];
    const id = nonEmptyId(plugin.id, () =>
      nonEmptyId(plugin.name, randomUuid),
    );
    const { script, ...data } = plugin;
    pluginUpserts.push({ id, position: i, data });
    if (script !== undefined) {
      pluginScripts.push({ id, script });
    }
  }
  return { pluginUpserts, pluginScripts };
}

/** Collects the message upserts of one legacy chat object. */
function collectMessageUpserts(
  chatObj: SnapshotChat,
  chatId: string,
): SqlMessageUpsert[] {
  const messageUpserts: SqlMessageUpsert[] = [];
  const messages = chatObj.message ?? [];
  for (let mi = 0; mi < messages.length; mi++) {
    const message = messages[mi];
    messageUpserts.push({
      id: nonEmptyId(message.chatId, randomUuid),
      chatId,
      position: mi,
      data: message,
    });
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
  charObj: SnapshotCharacter,
  charId: string,
): CharacterChatUpserts {
  const chatUpserts: SqlChatUpsert[] = [];
  const messageUpserts: SqlMessageUpsert[] = [];
  const chats = charObj.chats ?? [];
  for (let hi = 0; hi < chats.length; hi++) {
    const chatObj = chats[hi];
    const nestedChatId = nonEmptyId(chatObj.id, randomUuid);
    const chatData = { ...chatObj };
    Reflect.deleteProperty(chatData, "message");
    chatUpserts.push({
      id: nestedChatId,
      characterId: charId,
      position: hi,
      data: chatData,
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
  raw: LegacySnapshotInput,
): CharacterGraphUpserts {
  const characterUpserts: SqlCharacterUpsert[] = [];
  const chatUpserts: SqlChatUpsert[] = [];
  const messageUpserts: SqlMessageUpsert[] = [];
  const characters = parseOptionalArray(
    raw.characters,
    z.array(snapshotCharacterSchema),
    "characters",
  );
  for (let ci = 0; ci < characters.length; ci++) {
    const charObj = characters[ci];
    const charId = nonEmptyId(charObj.chaId, randomUuid);
    const charData = { ...charObj };
    Reflect.deleteProperty(charData, "chats");
    characterUpserts.push({ id: charId, position: ci, data: charData });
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

  const raw: LegacySnapshotInput = database;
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
