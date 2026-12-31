import { z } from "zod";
import type { Database } from "../../shared/protocol/domain/legacy/database.ts";
import type { botPreset } from "../../shared/protocol/domain/legacy/preset.ts";
import type { RisuModule } from "../../shared/protocol/domain/modules.ts";
import { storedModulePayloadSchema } from "../../shared/protocol/domain/moduleSchema.ts";
import { presetSchema } from "../../shared/protocol/domain/presetSchema.ts";
import { settingFieldsSchema } from "../../shared/protocol/domain/settingSchema.ts";
import {
  botPresetPayloadSchema,
  pluginMetadataSchema,
} from "./domainSchemas.ts";
import { databaseBase } from "./legacyDatabaseBase.ts";

const snapshotPresetSchema = botPresetPayloadSchema.extend({
  name: z.string(),
  id: z.string(),
});

const snapshotModuleSchema = storedModulePayloadSchema.extend({
  id: z.string(),
});

const snapshotPluginSchema = pluginMetadataSchema.extend({
  script: z.string(),
});

const legacyDatabaseSnapshotSchema = z.object({
  ...settingFieldsSchema.partial().shape,
  pluginCustomStorage: z.record(z.string(), z.string()).optional(),
  botPresets: z.array(snapshotPresetSchema).optional(),
  modules: z.array(snapshotModuleSchema).optional(),
  plugins: z.array(snapshotPluginSchema).optional(),
  botPresetsId: z.number().optional(),
  username: z.string().optional(),
  userIcon: z.string().optional(),
  userNote: z.string().optional(),
  personaPrompt: z.string().optional(),
  isSql: z.boolean().optional(),
});

function toLegacyBotPreset(
  preset: z.infer<typeof snapshotPresetSchema>,
): botPreset {
  const defaults = presetSchema.parse({});
  const merged = { ...defaults, ...preset };
  const promptTemplate =
    merged.promptTemplate === null ? undefined : merged.promptTemplate;
  const thinkingTokens =
    merged.thinkingTokens === null ? undefined : merged.thinkingTokens;
  return {
    ...merged,
    promptTemplate,
    thinkingTokens,
  };
}

function toLegacyModule(
  moduleEntry: z.infer<typeof snapshotModuleSchema>,
): RisuModule {
  return {
    ...moduleEntry,
    name: moduleEntry.name ?? "",
    description: moduleEntry.description ?? "",
  };
}

/**
 * Validates and decodes a legacy database snapshot object from storage,
 * overlaying validated fields onto a fresh `databaseBase()`.
 * 저장소에서 읽은 레거시 데이터베이스 스냅샷 객체를 검증하고
 * 새 `databaseBase()` 위에 병합하여 디코딩한다.
 */
export function decodeDatabaseSnapshot(value: object): Database {
  const parsed = legacyDatabaseSnapshotSchema.parse(value);
  const base = databaseBase();
  const {
    botPresets,
    modules,
    plugins,
    hypaV3Settings,
    hypaV3Presets,
    ...settings
  } = parsed;
  const mergedHypaV3Settings =
    hypaV3Settings === undefined
      ? base.hypaV3Settings
      : { ...base.hypaV3Settings, ...hypaV3Settings };
  const mergedHypaV3Presets =
    hypaV3Presets === undefined
      ? base.hypaV3Presets
      : hypaV3Presets.map((preset) => ({
          ...preset,
          settings: { ...base.hypaV3Settings, ...preset.settings },
        }));
  return {
    ...base,
    ...settings,
    hypaV3Settings: mergedHypaV3Settings,
    hypaV3Presets: mergedHypaV3Presets,
    promptTemplate: settings.promptTemplate ?? base.promptTemplate,
    thinkingTokens: settings.thinkingTokens ?? base.thinkingTokens,
    ...(botPresets !== undefined
      ? { botPresets: botPresets.map(toLegacyBotPreset) }
      : {}),
    ...(modules !== undefined ? { modules: modules.map(toLegacyModule) } : {}),
    ...(plugins !== undefined ? { plugins } : {}),
  };
}
