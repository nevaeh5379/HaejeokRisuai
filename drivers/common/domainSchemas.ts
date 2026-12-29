import { z } from "zod";
import { illustrationSchema } from "../../shared/protocol/src/illustration.ts";
import type { PluginMetadata } from "../../shared/protocol/domain/pluginTypes.ts";
import type { JsonValue } from "../../shared/protocol/json.ts";
import type { RestoreRecord } from "../../shared/storage/src/sqlStorage.ts";
import { pluginApiVersion, type PluginRecordRow } from "./relationalRows.ts";

/** Concrete runtime shape of any JSON value stored in a driver column. */
export const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(jsonValueSchema),
    z.record(z.string(), jsonValueSchema),
  ]),
);


/** Cell value returned by a SQL driver row, including binary and timestamps. */
export const sqlResultCellSchema = z.union([
  jsonValueSchema,
  z.date(),
  z.instanceof(Uint8Array),
]);

/** One raw SQL driver row used by snapshot graph rebuilds. */
export const sqlResultRowSchema = z.array(z.record(z.string(), sqlResultCellSchema));

/** One stored lorebook entry; unknown extensions survive the parse. */
export const loreBookSchema = z.looseObject({
  key: z.string(),
  secondkey: z.string(),
  insertorder: z.number(),
  comment: z.string(),
  content: z.string(),
  mode: z.enum(["multiple", "constant", "normal", "child", "folder"]),
  alwaysActive: z.boolean(),
  selective: z.boolean(),
  extentions: z
    .looseObject({ risu_case_sensitive: z.boolean() })
    .optional(),
  activationPercent: z.number().optional(),
  loreCache: z
    .looseObject({ key: z.string(), data: z.array(z.string()) })
    .optional(),
  useRegex: z.boolean().optional(),
  bookVersion: z.number().optional(),
  id: z.string().optional(),
  folder: z.string().optional(),
});

/** Concrete shape of one stored global regex script. */
export const customScriptSchema = z.looseObject({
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
export const risuPersonaSchema = z.looseObject({
  ...personaCoreShape,
  id: z.string().optional(),
});

/** Persona payload after the driver normalizes its required identity. */
export const normalizedPersonaSchema = z.looseObject({
  ...personaCoreShape,
  id: z.string(),
});

const pluginExtensionShape = {
  arguments: z
    .record(
      z.string(),
      z.union([z.literal("int"), z.literal("string"), z.array(z.string())]),
    )
    .catch(() => ({})),
  realArg: z
    .record(z.string(), z.union([z.number(), z.string()]))
    .catch(() => ({})),
  customLink: z
    .array(
      z.looseObject({
        link: z.string(),
        hoverText: z.string().optional(),
      }),
    )
    .catch(() => []),
  argMeta: z
    .record(z.string(), z.record(z.string(), z.string()))
    .catch(() => ({})),
  allowedIPC: z.array(z.string()).optional(),
};

/** Extension payload stored in `system__plugin_values` for one plugin record. */
export const pluginExtensionSchema = z.looseObject(pluginExtensionShape);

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
export const pluginMetadataSchema = z.looseObject({
  id: z.string(),
  position: z.number(),
  name: z.string().catch(""),
  displayName: z.string().optional(),
  version: z
    .union([z.literal(1), z.literal(2), z.literal("2.1"), z.literal("3.0")])
    .optional(),
  versionOfPlugin: z.string().optional(),
  updateURL: z.string().optional(),
  enabled: z.boolean().optional(),
  ...pluginExtensionShape,
});

const messageGenerationInfoSchema = z.object({
  model: z.string().optional(),
  generationId: z.string().optional(),
  inputTokens: z.number().optional(),
  outputTokens: z.number().optional(),
  maxContext: z.number().optional(),
  stageTiming: z
    .object({
      stage1: z.number().optional(),
      stage2: z.number().optional(),
      stage3: z.number().optional(),
      stage4: z.number().optional(),
    })
    .optional(),
});

const messagePresetInfoSchema = z.object({
  promptName: z.string().optional(),
  promptToggles: z
    .array(z.object({ key: z.string(), value: z.string() }))
    .optional(),
  promptText: z
    .array(
      z.object({
        role: z.enum(["system", "user", "assistant", "function"]),
        content: z.string(),
        memo: z.string().optional(),
        name: z.string().optional(),
        removable: z.boolean().optional(),
        attr: z.array(z.string()).optional(),
        multimodals: z
          .array(
            z.object({
              type: z.enum(["image", "video", "audio", "signature"]),
              base64: z.string(),
              height: z.number().optional(),
              width: z.number().optional(),
            }),
          )
          .optional(),
        thoughts: z.array(z.string()).optional(),
        cachePoint: z.boolean().optional(),
      }),
    )
    .optional(),
});

/** Message payload stored inside chat or branch records. */
export const messageSchema = z.object({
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

const authorNoteRecordSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  content: z.string(),
  contentHash: z.string(),
  updatedAt: z.number(),
});

/** Concrete discriminated schema of a staged backup restore record. */
export const restoreRecordSchema: z.ZodType<RestoreRecord> =
  z.discriminatedUnion("type", [
    z.looseObject({
      type: z.literal("author-note"),
      data: authorNoteRecordSchema,
    }),
    z.looseObject({
      type: z.literal("author-note-settings"),
      allowScriptWrite: z.boolean(),
    }),
    z.looseObject({
      type: z.literal("meta"),
      formatVersion: z.literal(1),
      revision: z.number(),
    }),
    z.looseObject({
      type: z.literal("setting"),
      key: z.string(),
      value: z.unknown(),
    }),
    z.looseObject({
      type: z.literal("plugin-storage"),
      key: z.string(),
      value: z.unknown(),
    }),
    z.looseObject({
      type: z.literal("plugin"),
      position: z.number(),
      id: z.string(),
      data: z.unknown(),
      script: z.string(),
    }),
    z.looseObject({
      type: z.literal("module"),
      position: z.number(),
      id: z.string(),
      data: z.unknown(),
    }),
    z.looseObject({
      type: z.literal("preset"),
      position: z.number(),
      id: z.string(),
      data: z.unknown(),
    }),
    z.looseObject({
      type: z.literal("character"),
      position: z.number(),
      id: z.string(),
      data: z.unknown(),
    }),
    z.looseObject({
      type: z.literal("chat"),
      characterId: z.string(),
      position: z.number(),
      id: z.string(),
      data: z.unknown(),
    }),
    z.looseObject({
      type: z.literal("branch"),
      chatId: z.string(),
      data: z.unknown(),
    }),
    z.looseObject({
      type: z.literal("active-branch"),
      chatId: z.string(),
      branchId: z.string(),
    }),
    z.looseObject({
      type: z.literal("message"),
      chatId: z.string(),
      id: z.string(),
      position: z.number(),
      parentMessageId: z.string().optional(),
      originBranchId: z.string(),
      data: z.unknown(),
    }),
    z.looseObject({
      type: z.literal("cold-storage"),
      key: z.string(),
      value: z.string(),
    }),
  ]);

