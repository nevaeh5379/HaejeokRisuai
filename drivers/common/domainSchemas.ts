import { z } from "zod";
import type { OpenAIChat } from "../../shared/chat/types.ts";
import type { SerializableHypaV2Data } from "../../shared/protocol/domain/hypaV2Data.ts";
import type { SerializableHypaV3Data } from "../../shared/protocol/domain/hypaV3Data.ts";
import { presetSchema } from "../../shared/protocol/domain/presetSchema.ts";
import type { PluginMetadata } from "../../shared/protocol/domain/pluginTypes.ts";
import { illustrationSchema } from "../../shared/protocol/src/illustration.ts";
import type { RestoreRecord } from "../../shared/storage/src/sqlStorage.ts";
import type { PluginRecordRow } from "./relationalRows.ts";
import {
  characterDataSchema,
  chatDataSchema,
  messageDataSchema,
  moduleDataSchema,
  pluginDataSchema,
  presetDataSchema,
} from "../../shared/protocol/src/sqlCommitPayloadSchemas.ts";

export type { SqlRow as SqlResultRow } from "./sqlDialect.ts";

/** One persisted lorebook cache payload. */
export const loreCacheSchema = z.strictObject({
  key: z.string(),
  data: z.array(z.string()),
});
export type LoreCachePayload = z.infer<typeof loreCacheSchema>;

/** Stored bot preset payload; legacy and extension fields stay intact. */
export const botPresetPayloadSchema = z.strictObject({
  ...presetSchema.partial().shape,
  name: z.string().optional(),
  image: z.string().optional(),
  openAIKey: z.string().optional(),
  forceReplaceUrl2: z.string().optional(),
});
export type BotPresetPayload = z.infer<typeof botPresetPayloadSchema>;

/** Raw `system.bot_presets.data` value, including the legacy JSON text form. */
export const storedBotPresetDataSchema = z.union([
  z.string(),
  botPresetPayloadSchema,
]);
export type StoredBotPresetData = z.infer<typeof storedBotPresetDataSchema>;

const multiModalSchema = z.strictObject({
  type: z.enum(["image", "video", "audio", "signature"]),
  base64: z.string(),
  height: z.number().optional(),
  width: z.number().optional(),
});

/** One stored OpenAI chat message payload. */
export const openAIChatSchema: z.ZodType<OpenAIChat> = z.strictObject({
  role: z.enum(["system", "user", "assistant", "function"]),
  content: z.string(),
  memo: z.string().optional(),
  name: z.string().optional(),
  removable: z.boolean().optional(),
  attr: z.array(z.string()).optional(),
  multimodals: z.array(multiModalSchema).optional(),
  thoughts: z.array(z.string()).optional(),
  cachePoint: z.boolean().optional(),
});

/** Stored HYPA V2 memory payload. */
export const hypaV2DataSchema: z.ZodType<SerializableHypaV2Data> =
  z.strictObject({
    lastMainChunkID: z.number(),
    mainChunks: z.array(
      z.strictObject({
        id: z.number(),
        text: z.string(),
        chatMemos: z.array(z.string().nullable()),
        lastChatMemo: z.string().nullable(),
      }),
    ),
    chunks: z.array(
      z.strictObject({
        mainChunkID: z.number(),
        text: z.string(),
      }),
    ),
  });

/** Stored HYPA V3 memory payload. */
export const hypaV3DataSchema: z.ZodType<SerializableHypaV3Data> =
  z.strictObject({
    summaries: z.array(
      z.strictObject({
        text: z.string(),
        chatMemos: z.array(z.string().nullable()),
        isImportant: z.boolean(),
        categoryId: z.string().optional(),
        tags: z.array(z.string()).optional(),
      }),
    ),
    categories: z
      .array(z.strictObject({ id: z.string(), name: z.string() }))
      .optional(),
    lastSelectedSummaries: z.array(z.number()).optional(),
    metrics: z
      .strictObject({
        lastImportantSummaries: z.array(z.number()),
        lastRecentSummaries: z.array(z.number()),
        lastSimilarSummaries: z.array(z.number()),
        lastRandomSummaries: z.array(z.number()),
      })
      .optional(),
    modalSettings: z
      .strictObject({
        displayMode: z.enum(["All", "Range", "Recent"]),
        displayRangeFrom: z.number(),
        displayRangeTo: z.number(),
        displayRecentCount: z.number(),
        displayImportant: z.boolean(),
        displaySelected: z.boolean(),
      })
      .optional(),
  });

/** Stored memory payload of a chat; the row's `memory_type` selects the variant. */
export const chatMemoryPayloadSchema = z.union([
  hypaV2DataSchema,
  hypaV3DataSchema,
]);
export type ChatMemoryPayload = z.infer<typeof chatMemoryPayloadSchema>;

/** Stored trigger script payload; trigger action fields remain open. */
export const triggerScriptPayloadSchema = z.strictObject({
  comment: z.string(),
  type: z.enum(["start", "manual", "output", "input", "display", "request"]),
  conditions: z.array(z.strictObject({ type: z.string() })),
  effect: z.array(z.strictObject({ type: z.string() })),
  lowLevelAccess: z.boolean().optional(),
  subModel: z.string().optional(),
});
export type TriggerScriptPayload = z.infer<typeof triggerScriptPayloadSchema>;

/** One stored lorebook entry; unknown extensions survive the parse. */
export const loreBookSchema = z.strictObject({
  key: z.string(),
  secondkey: z.string(),
  insertorder: z.number(),
  comment: z.string(),
  content: z.string(),
  mode: z.enum(["multiple", "constant", "normal", "child", "folder"]),
  alwaysActive: z.boolean(),
  selective: z.boolean(),
  extentions: z
    .strictObject({ risu_case_sensitive: z.boolean() })
    .optional(),
  activationPercent: z.number().optional(),
  loreCache: loreCacheSchema.optional(),
  useRegex: z.boolean().optional(),
  bookVersion: z.number().optional(),
  id: z.string().optional(),
  folder: z.string().optional(),
});

/** Concrete shape of one stored global regex script. */
export const customScriptSchema = z.strictObject({
  comment: z.string(),
  in: z.string(),
  out: z.string(),
  type: z.string(),
  flag: z.string().optional(),
  ableFlag: z.boolean().optional(),
});

const personaCoreShape = {
  personaPrompt: z.string(),
  name: z.string(),
  icon: z.string(),
  note: z.string().optional(),
  largePortrait: z.boolean().optional(),
};

/** Stored persona payload; `embeddedModule` and other extras stay intact. */
export const risuPersonaSchema = z.strictObject({
  ...personaCoreShape,
  id: z.string().optional(),
});

/** Persona payload after the driver normalizes its required identity. */
export const normalizedPersonaSchema = z.strictObject({
  ...personaCoreShape,
  id: z.string(),
});

const pluginExtensionShape = {
  arguments: z
    .record(
      z.string(),
      z.union([z.literal("int"), z.literal("string"), z.array(z.string())]),
    )
    .nullish()
    .transform(
      (value): Record<string, "int" | "string" | string[]> => value ?? {},
    ),
  realArg: z
    .record(z.string(), z.union([z.number(), z.string()]))
    .nullish()
    .transform((value): Record<string, number | string> => value ?? {}),
  customLink: z
    .array(
      z.strictObject({
        link: z.string(),
        hoverText: z.string().optional(),
      }),
    )
    .nullish()
    .transform(
      (value): Array<{ link: string; hoverText?: string }> => value ?? [],
    ),
  argMeta: z
    .record(z.string(), z.record(z.string(), z.string()))
    .nullish()
    .transform(
      (value): Record<string, Record<string, string>> => value ?? {},
    ),
  allowedIPC: z.array(z.string()).optional(),
};

/** Extension payload stored in `system__plugin_values` for one plugin record. */
export const pluginExtensionSchema = z.strictObject(pluginExtensionShape);
export type PluginExtension = z.infer<typeof pluginExtensionSchema>;

/** Stored API version strings are restricted to the plugin metadata union.
 * 저장된 API 버전 문자열은 플러그인 메타데이터 유니온으로 제한된다. */
export function pluginApiVersion(
  raw: string | null,
): PluginMetadata["version"] {
  if (raw === "1") return 1;
  if (raw === "2") return 2;
  if (raw === "2.1") return "2.1";
  if (raw === "3.0") return "3.0";
  return undefined;
}

/**
 * Builds one validated `PluginMetadata` record from its SQL row and `system__plugin_values` extension payload.
 * SQL 레코드 행과 `system__plugin_values` 확장 페이로드로부터 검증된 `PluginMetadata` 레코드 하나를 생성한다.
 */
export function buildPluginMetadata(
  row: PluginRecordRow,
  extension: unknown,
): PluginMetadata {
  return {
    ...pluginExtensionSchema.parse(extension),
    id: row.plugin_id,
    position: Number(row.position),
    name: row.name,
    displayName: row.display_name ?? undefined,
    version: pluginApiVersion(row.api_version),
    versionOfPlugin: row.plugin_version ?? undefined,
    updateURL: row.update_url ?? undefined,
    enabled: Boolean(row.enabled),
  };
}

/** Concrete metadata shape persisted for one plugin record. */
export const pluginMetadataSchema = z.strictObject({
  id: z.string(),
  position: z.number(),
  name: z.string(),
  displayName: z.string().optional(),
  version: z
    .union([z.literal(1), z.literal(2), z.literal("2.1"), z.literal("3.0")])
    .optional(),
  versionOfPlugin: z.string().optional(),
  updateURL: z.string().optional(),
  enabled: z.boolean().optional(),
  ...pluginExtensionShape,
});

const messageGenerationInfoSchema = z.strictObject({
  model: z.string().optional(),
  generationId: z.string().optional(),
  inputTokens: z.number().optional(),
  outputTokens: z.number().optional(),
  maxContext: z.number().optional(),
  stageTiming: z
    .strictObject({
      stage1: z.number().optional(),
      stage2: z.number().optional(),
      stage3: z.number().optional(),
      stage4: z.number().optional(),
    })
    .optional(),
});

const messagePresetInfoSchema = z.strictObject({
  promptName: z.string().optional(),
  promptToggles: z
    .array(z.strictObject({ key: z.string(), value: z.string() }))
    .optional(),
  promptText: z.array(openAIChatSchema).optional(),
});

/** Message payload stored inside chat or branch records. */
export const messageSchema = z.strictObject({
  illustrations: z.array(illustrationSchema),
  role: z.enum(["user", "char"]),
  data: z.string(),
  saying: z.string(),
  chatId: z.string(),
  time: z.number(),
  generationInfo: messageGenerationInfoSchema,
  promptInfo: messagePresetInfoSchema,
  name: z.string(),
  otherUser: z.boolean(),
  disabled: z.union([z.boolean(), z.literal("allBefore")]),
  isComment: z.boolean(),
});

const authorNoteRecordSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  content: z.string(),
  contentHash: z.string(),
  updatedAt: z.number(),
});

const branchRecordSchema = z.strictObject({
  id: z.string(),
  chatId: z.string().optional(),
  parentBranchId: z.string().nullish(),
  forkMessageId: z.string().nullish(),
  headMessageId: z.string().nullish(),
  reason: z.enum(["root", "manual", "reroll"]),
  createdAt: z.number().optional(),
});

/** Concrete discriminated schema of a staged backup restore record. */
export const restoreRecordSchema: z.ZodType<RestoreRecord> =
  z.discriminatedUnion("type", [
    z.strictObject({
      type: z.literal("author-note"),
      data: authorNoteRecordSchema,
    }),
    z.strictObject({
      type: z.literal("author-note-settings"),
      allowScriptWrite: z.boolean(),
    }),
    z.strictObject({
      type: z.literal("meta"),
      formatVersion: z.literal(1),
      revision: z.number(),
    }),
    z.strictObject({
      type: z.literal("setting"),
      key: z.string(),
      value: z.unknown(),
    }),
    z.strictObject({
      type: z.literal("plugin-storage"),
      key: z.string(),
      value: z.unknown(),
    }),
    z.strictObject({
      type: z.literal("plugin"),
      position: z.number(),
      id: z.string(),
      data: pluginDataSchema,
      script: z.string(),
    }),
    z.strictObject({
      type: z.literal("module"),
      position: z.number(),
      id: z.string(),
      data: moduleDataSchema,
    }),
    z.strictObject({
      type: z.literal("preset"),
      position: z.number(),
      id: z.string(),
      data: presetDataSchema,
    }),
    z.strictObject({
      type: z.literal("character"),
      position: z.number(),
      id: z.string(),
      data: characterDataSchema,
    }),
    z.strictObject({
      type: z.literal("chat"),
      characterId: z.string(),
      position: z.number(),
      id: z.string(),
      data: chatDataSchema,
    }),
    z.strictObject({
      type: z.literal("branch"),
      chatId: z.string(),
      data: branchRecordSchema,
    }),
    z.strictObject({
      type: z.literal("active-branch"),
      chatId: z.string(),
      branchId: z.string(),
    }),
    z.strictObject({
      type: z.literal("message"),
      chatId: z.string(),
      id: z.string(),
      position: z.number(),
      parentMessageId: z.string().optional(),
      originBranchId: z.string(),
      data: messageDataSchema,
    }),
    z.strictObject({
      type: z.literal("cold-storage"),
      key: z.string(),
      value: z.string(),
    }),
  ]);

