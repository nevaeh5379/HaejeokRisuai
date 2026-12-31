import { triggerscriptSchema } from "../../shared/protocol/domain/triggerSchema.ts";
import { risuModuleSchema } from "../../shared/protocol/domain/moduleSchema.ts";
import { z } from "zod";
import {
  customScriptSchema,
  loreBookSchema,
  loreCacheSchema,
} from "../../shared/protocol/domain/moduleSchema.ts";
import { presetSchema } from "../../shared/protocol/domain/presetSchema.ts";
import type { PluginMetadata } from "../../shared/protocol/domain/pluginTypes.ts";
import type { SettingFields } from "../../shared/protocol/domain/setting.ts";
import type { PluginRecordRow } from "./relationalRows.ts";
import { decodeJsonValue } from "../postgres/jsonCodec.ts";
import { hypaV2DataSchema, hypaV3DataSchema } from "../../shared/protocol/domain/restoreRecord.ts";
export {
  openAIChatSchema, hypaV2DataSchema, hypaV3DataSchema, characterUpdateObjectSchema,
  groupChatUpdateObjectSchema, chatUpdateObjectSchema, messageSchema, restoreRecordSchema,
} from "../../shared/protocol/domain/restoreRecord.ts";

export type { SqlRow as SqlResultRow } from "./sqlDialect.ts";
export { customScriptSchema, loreBookSchema, loreCacheSchema };
export type LoreCachePayload = z.infer<typeof loreCacheSchema>;

/** Stored bot preset payload; legacy and extension fields stay intact. */
export const botPresetPayloadSchema = z.strictObject({
  ...presetSchema.partial().shape,
  id: z.string().optional(),
  position: z.number().optional(),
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

/**
 * Parses a stored `system.bot_presets.data` JSON string or object into a validated preset payload.
 * 저장된 `system.bot_presets.data` JSON 문자열 또는 객체를 검증된 프리셋 페이로드로 파싱한다.
 *
 * @param raw - Raw column value (JSON string, object, or empty). 원시 컬럼 값(JSON 문자열, 객체 또는 빈 값).
 * @returns Validated preset payload. 검증된 프리셋 페이로드.
 */
export function parseStoredBotPresetData(
  raw: StoredBotPresetData | null | undefined,
): BotPresetPayload {
  if (raw === undefined || raw === null) return {};
  return botPresetPayloadSchema.parse(
    decodeJsonValue(typeof raw === "string" ? JSON.parse(raw) : raw),
  );
}

/** Stored memory payload of a chat; the row's `memory_type` selects the variant. */
export const chatMemoryPayloadSchema = z.union([
  hypaV2DataSchema,
  hypaV3DataSchema,
]);
export type ChatMemoryPayload = z.infer<typeof chatMemoryPayloadSchema>;

export const triggerScriptPayloadSchema = triggerscriptSchema;
export type TriggerScriptPayload = z.infer<typeof triggerScriptPayloadSchema>;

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
  embeddedModule: risuModuleSchema.optional(),
  id: z.string().optional(),
});

/** Persona payload after the driver normalizes its required identity. */
export const normalizedPersonaSchema = z.strictObject({
  ...personaCoreShape,
  embeddedModule: risuModuleSchema.optional(),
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
  extension: SettingFields[keyof SettingFields] | undefined,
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
