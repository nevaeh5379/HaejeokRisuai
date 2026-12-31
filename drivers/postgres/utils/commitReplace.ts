import type { Kysely } from "kysely";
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
  rawCharacterSourceSchema,
  rawChatSourceSchema,
  rawMessageSourceSchema,
} from "../../common/relationalCodecSchemas.ts";
import { openAIChatSchema } from "../../common/domainSchemas.ts";
import { illustrationSchema } from "../../../shared/protocol/src/illustration.ts";
import type { PostgresDatabase } from "../type.ts";
import { commitChanges } from "./commitChanges.ts";
import { storedModulePayloadSchema } from "./module.ts";

const authorNoteRowSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string(),
  content: z.string(),
  contentHash: z.string(),
  updatedAt: z.number().int().nonnegative(),
});
const authorNoteRowsSchema = z.array(authorNoteRowSchema);
const authorNoteSettingsSchema = z.strictObject({
  allowScriptWrite: z.boolean(),
});

const snapshotPresetSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().optional(),
  image: z.string().optional(),
  apiType: z.string().optional(),
  aiModel: z.string().optional(),
  subModel: z.string().optional(),
  mainPrompt: z.string().optional(),
  jailbreak: z.string().optional(),
  globalNote: z.string().optional(),
  openAIKey: z.string().optional(),
  proxyKey: z.string().optional(),
  forceReplaceUrl: z.string().optional(),
  forceReplaceUrl2: z.string().optional(),
  temperature: z.number().optional(),
  maxContext: z.number().optional(),
  maxResponse: z.number().optional(),
  frequencyPenalty: z.number().optional(),
  PresensePenalty: z.number().optional(),
  promptPreprocess: z.boolean().optional(),
  localNetworkMode: z.boolean().optional(),
  localNetworkTimeoutSec: z.number().optional(),
  bias: z.array(z.tuple([z.string(), z.number()])).optional(),
  top_p: z.number().optional(),
  top_k: z.number().optional(),
  repetition_penalty: z.number().optional(),
  min_p: z.number().optional(),
  top_a: z.number().optional(),
});

const snapshotModuleSchema = z.strictObject({
  ...storedModulePayloadSchema.shape,
  id: z.string().min(1),
});

const snapshotPluginSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string(),
  script: z.string(),
  position: z.number().optional(),
  displayName: z.string().optional(),
  version: z
    .union([z.literal(1), z.literal(2), z.literal("2.1"), z.literal("3.0")])
    .optional(),
  versionOfPlugin: z.string().optional(),
  updateURL: z.string().optional(),
  enabled: z.boolean().optional(),
  allowedIPC: z.array(z.string()).optional(),
  arguments: z
    .record(
      z.string(),
      z.union([z.literal("int"), z.literal("string"), z.array(z.string())]),
    )
    .nullish(),
  realArg: z.record(z.string(), z.union([z.number(), z.string()])).nullish(),
  customLink: z
    .array(z.strictObject({ link: z.string(), hoverText: z.string().optional() }))
    .nullish(),
  argMeta: z
    .record(z.string(), z.record(z.string(), z.string()))
    .nullish(),
});

const snapshotPromptInfoSchema = z.strictObject({
  promptName: z.string().nullish(),
  promptToggles: z
    .array(z.strictObject({ key: z.string(), value: z.string().nullish() }))
    .nullish(),
  promptText: z.array(openAIChatSchema).nullish(),
});

const snapshotMessageSchema = z.strictObject({
  ...rawMessageSourceSchema.shape,
  chatId: z.string().min(1),
  role: z.enum(["user", "char"]).optional(),
  data: z.string().optional(),
  disabled: z.union([z.boolean(), z.literal("allBefore")]).nullish(),
  promptInfo: snapshotPromptInfoSchema.nullish(),
  illustrations: z.array(illustrationSchema).optional(),
});

const snapshotScriptStateValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
]);

const snapshotChatSchema = z.strictObject({
  ...rawChatSourceSchema.shape,
  id: z.string().min(1),
  message: z.array(snapshotMessageSchema).optional(),
  scriptstate: z.record(z.string(), snapshotScriptStateValueSchema).nullish(),
  activeStreamingDisplayOptimizationMode: z
    .enum(["off", "balanced", "strong"])
    .nullish(),
});
type SnapshotChat = z.infer<typeof snapshotChatSchema>;

const snapshotCharacterSchema = z.strictObject({
  ...rawCharacterSourceSchema.shape,
  type: z.enum(["character", "group"]).nullish(),
  chaId: z.string().min(1),
  chats: z.array(snapshotChatSchema).optional(),
});
type SnapshotCharacter = z.infer<typeof snapshotCharacterSchema>;

const snapshotPresetIndexSchema = z
  .union([z.number(), z.string().regex(/^-?\d+$/)])
  .nullish();

const snapshotPluginStorageSchema = z.strictObject({
  _coldpluginIndex: z.string().optional(),
  _coldplugin: z.record(z.string(), z.string()).optional(),
});

const legacySnapshotSchema = z.strictObject({
  characters: z.array(snapshotCharacterSchema).optional(),
  botPresets: z.array(snapshotPresetSchema).optional(),
  botPresetsId: snapshotPresetIndexSchema,
  modules: z.array(snapshotModuleSchema).optional(),
  plugins: z.array(snapshotPluginSchema).optional(),
  pluginCustomStorage: snapshotPluginStorageSchema.nullish(),
  globalAuthorNotes: authorNoteRowsSchema.optional(),
  globalAuthorNoteSettings: authorNoteSettingsSchema.optional(),
});
type LegacySnapshot = z.infer<typeof legacySnapshotSchema>;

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
function collectRootUpserts(raw: LegacySnapshot): SqlSettingUpsert[] {
  const rootUpserts: SqlSettingUpsert[] = [];
  for (const [key, value] of Object.entries(raw)) {
    if (SNAPSHOT_ROOT_SECTION_KEYS.has(key)) continue;
    const parsed = sqlSettingUpsertSchema.safeParse({ key, value });
    if (parsed.success) rootUpserts.push(parsed.data);
  }
  return rootUpserts;
}

function collectAuthorNoteRestore(
  raw: LegacySnapshot,
): NonNullable<SqlCommit["authorNotes"]> {
  const rows = raw.globalAuthorNotes;
  const settings = raw.globalAuthorNoteSettings;
  if (rows === undefined) {
    if (settings === undefined) return [];
    return [{ type: "settings", allowScriptWrite: settings.allowScriptWrite }];
  }
  return [
    {
      type: "restore",
      rows,
      allowScriptWrite: settings?.allowScriptWrite ?? false,
      clear: true,
    },
  ];
}

/**
 * Collects the plugin custom storage upserts of one snapshot.
 * 스냅샷 하나의 플러그인 커스텀 저장소 업서트를 수집한다.
 */
function collectPluginStorageUpserts(
  raw: LegacySnapshot,
): SqlPluginStorageUpsert[] {
  const upserts: SqlPluginStorageUpsert[] = [];
  const storage = raw.pluginCustomStorage;
  if (storage === undefined || storage === null) return upserts;
  for (const [key, value] of Object.entries(storage)) {
    upserts.push({
      key,
      value: typeof value === "string" ? value : JSON.stringify(value),
    });
  }
  return upserts;
}

/**
 * Collects the preset upserts of one legacy snapshot.
 * 레거시 스냅샷 하나의 프리셋 업서트를 수집한다.
 */
function collectPresetUpserts(raw: LegacySnapshot): SqlPresetUpsert[] {
  const presetUpserts: SqlPresetUpsert[] = [];
  const presets = raw.botPresets ?? [];
  for (let i = 0; i < presets.length; i++) {
    const preset = presets[i];
    presetUpserts.push({ id: preset.id, position: i, data: preset });
  }
  return presetUpserts;
}

function collectPresetSection(
  raw: LegacySnapshot,
): NonNullable<SqlCommit["presets"]> {
  const upserts = collectPresetUpserts(raw);
  const presetCount = upserts.length;
  const activeIndex =
    presetCount === 0
      ? -1
      : Math.max(
          0,
          Math.min(
            Math.trunc(Number(raw.botPresetsId ?? 0)),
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

/**
 * Collects the module upserts of one legacy snapshot.
 * 레거시 스냅샷 하나의 모듈 업서트를 수집한다.
 */
function collectModuleUpserts(raw: LegacySnapshot): SqlModuleUpsert[] {
  const moduleUpserts: SqlModuleUpsert[] = [];
  const modules = raw.modules ?? [];
  for (let i = 0; i < modules.length; i++) {
    const mod = modules[i];
    moduleUpserts.push({ id: mod.id, position: i, data: mod });
  }
  return moduleUpserts;
}

/**
 * Collects the plugin upserts and scripts of one legacy snapshot.
 * 레거시 스냅샷 하나의 플러그인 업서트와 스크립트를 수집한다.
 */
function collectPluginUpserts(raw: LegacySnapshot): {
  pluginUpserts: SqlPluginUpsert[];
  pluginScripts: SqlPluginScriptUpsert[];
} {
  const pluginUpserts: SqlPluginUpsert[] = [];
  const pluginScripts: SqlPluginScriptUpsert[] = [];
  const plugins = raw.plugins ?? [];
  for (let i = 0; i < plugins.length; i++) {
    const p = plugins[i];
    const { script, ...meta } = p;
    pluginUpserts.push({ id: p.id, position: i, data: meta });
    pluginScripts.push({ id: p.id, script });
  }
  return { pluginUpserts, pluginScripts };
}

/**
 * Collects the message upserts of one legacy chat object.
 * 레거시 채팅 객체 하나의 메시지 업서트를 수집한다.
 */
function collectMessageUpserts(
  chatObj: SnapshotChat,
  chatId: string,
): SqlMessageUpsert[] {
  const messageUpserts: SqlMessageUpsert[] = [];
  const msgList = chatObj.message ?? [];
  for (let mi = 0; mi < msgList.length; mi++) {
    const msgObj = msgList[mi];
    messageUpserts.push({
      id: msgObj.chatId,
      chatId,
      position: mi,
      data: msgObj,
    });
  }
  return messageUpserts;
}

/** Chat and message upserts of one legacy character object. */
type CharacterChatUpserts = {
  chatUpserts: SqlChatUpsert[];
  messageUpserts: SqlMessageUpsert[];
};

/**
 * Collects the chat and message upserts of one legacy character.
 * 레거시 캐릭터 하나의 채팅과 메시지 업서트를 수집한다.
 */
function collectChatUpserts(
  charObj: SnapshotCharacter,
  charId: string,
): CharacterChatUpserts {
  const chatUpserts: SqlChatUpsert[] = [];
  const messageUpserts: SqlMessageUpsert[] = [];
  const chatList = charObj.chats ?? [];
  for (let hi = 0; hi < chatList.length; hi++) {
    const chatObj = chatList[hi];
    const nestedChatId = chatObj.id;
    const chatRest = { ...chatObj };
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

/**
 * Collects the character graph upserts of one legacy snapshot.
 * 레거시 스냅샷 하나의 캐릭터 그래프 업서트를 수집한다.
 */
function collectCharacterGraphUpserts(
  raw: LegacySnapshot,
): CharacterGraphUpserts {
  const characterUpserts: SqlCharacterUpsert[] = [];
  const chatUpserts: SqlChatUpsert[] = [];
  const messageUpserts: SqlMessageUpsert[] = [];
  const characters = raw.characters ?? [];
  for (let ci = 0; ci < characters.length; ci++) {
    const charObj = characters[ci];
    const charId = charObj.chaId;
    const charRest = { ...charObj };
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

  const raw = legacySnapshotSchema.parse(database);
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