import { readLegacyPresetFields } from "../presets/legacyPresetCompatibility";
import type {
  botPreset,
  DatabaseSettings,
  StreamingDisplayOptimizationMode,
} from "@risuai/protocol/domain/database.ts";
import type { Database } from "@risuai/protocol/domain/legacy/database.ts";
import type { JsonObject, JsonValue } from "@risuai/protocol/json.ts";
import { safeStructuredClone } from "../../util/polyfill";
import { presetTemplate } from "../presets/presetDefaults";
import { SETTINGS_STORE_EXCLUDED_KEYS } from "../sql/sqlDeferredSettings";
import {
  normalizeCoreDatabaseSettings,
  type CoreValidatedDefaults,
} from "./normalization/core";
import {
  normalizeContentDatabaseSettings,
  type ContentValidatedDefaults,
} from "./normalization/content";
import {
  normalizeProviderDatabaseSettings,
  normalizePortablePreset,
  type ProviderValidatedDefaults,
} from "./normalization/providers";
import {
  normalizeFeatureDatabaseSettings,
  type FeatureValidatedDefaults,
} from "./normalization/features";
import {
  normalizeRuntimeDatabaseSettings,
  type RuntimeValidatedDefaults,
} from "./normalization/runtime";

export type SettingsInput = {
  [K in keyof DatabaseSettings]?: unknown;
} & JsonObject;

export type ValidatedSettingsDefaults = CoreValidatedDefaults &
  ContentValidatedDefaults &
  ProviderValidatedDefaults &
  FeatureValidatedDefaults &
  RuntimeValidatedDefaults;

export type NormalizedSettingsInput = SettingsInput & ValidatedSettingsDefaults;

/** Known settings remain optional unless the normalizer supplies their defaults. */
export type NormalizedSettingsState = Partial<DatabaseSettings> &
  Required<Pick<DatabaseSettings, keyof ValidatedSettingsDefaults>>;

const NON_SETTINGS_KEYS = new Set<string>(SETTINGS_STORE_EXCLUDED_KEYS);

function requireObject(input: unknown, label: string): JsonObject {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError(`${label} must be a non-array object`);
  }

  return input as JsonObject;
}

function assertSettingsOwnership(input: JsonObject): void {
  for (const key of Object.keys(input)) {
    if (NON_SETTINGS_KEYS.has(key)) {
      throw new Error(`${key} is owned by another domain store`);
    }
  }
}

export function normalizeSettingsDefaults<T extends SettingsInput>(
  input: T,
): T & ValidatedSettingsDefaults {
  assertSettingsOwnership(input);
  const settingsData = input as unknown as DatabaseSettings;
  const legacyData = input as unknown as Database;
  normalizeCoreDatabaseSettings(settingsData);
  normalizeContentDatabaseSettings(legacyData);
  normalizeProviderDatabaseSettings(settingsData);
  normalizeFeatureDatabaseSettings(settingsData);
  normalizeRuntimeDatabaseSettings(settingsData);
  return input as T & ValidatedSettingsDefaults;
}

export function normalizeSettingsInput(
  input: unknown,
): NormalizedSettingsInput {
  const data = requireObject(input, "Settings input") as SettingsInput;
  return normalizeSettingsDefaults(data);
}
type DeepPartial<T> = T extends readonly (infer TItem)[]
  ? DeepPartial<TItem>[]
  : T extends object
  ? { [TKey in keyof T]?: DeepPartial<T[TKey]> }
  : T;

type LegacyBotPresetInput = Omit<
  DeepPartial<botPreset>,
  "openrouterProvider"
> & {
  openrouterProvider?: botPreset["openrouterProvider"] | string;
};

type LegacyDatabaseOverrides = {
  openrouterProvider?: Database["openrouterProvider"] | string;
  largeChatPerformanceMode?: StreamingDisplayOptimizationMode;
  botPresets?: LegacyBotPresetInput[];
  botPresetsId?: number;
};

export type DatabaseInput = Omit<
  DeepPartial<Database>,
  keyof LegacyDatabaseOverrides
> &
  LegacyDatabaseOverrides &
  JsonObject;
//TODO 이게 전부다 Database 객체에 포함되어야 하지 않았을까.... 
type FullDatabase = Database &
  Partial<DatabaseSettings> & {
    moduleFolders?: JsonValue[];
    moduleSandboxGroups?: JsonValue[];
  };

export type NormalizedDatabaseInput = DatabaseInput &
  NormalizedSettingsInput &
  Required<
    Pick<
      Database,
      | "characters"
      | "personas"
      | "selectedPersona"
      | "modules"
      | "enabledModules"
    >
  > & {
    moduleFolders: JsonValue[];
    moduleSandboxGroups: JsonValue[];
  };

function normalizeLegacyPersonaMirrors(data: FullDatabase): void {
  if (typeof data.username !== "string") data.username = "User";
  if (typeof data.userIcon !== "string") data.userIcon = "";
  if (typeof data.userNote !== "string") data.userNote = "";
  if (typeof data.personaPrompt !== "string") data.personaPrompt = "";
}

function normalizeAggregateDomains(data: FullDatabase): void {
  normalizeLegacyPersonaMirrors(data);
  data.characters ??= [];
  data.plugins ??= [];
  data.modules ??= [];
  data.enabledModules ??= [];
  data.moduleFolders ??= [];
  data.moduleOrder ??= [];
  data.moduleSandboxGroups ??= [];

  if (!Array.isArray(data.personas) || data.personas.length === 0) {
    data.personas = [
      {
        name: data.username,
        icon: data.userIcon,
        personaPrompt: data.personaPrompt,
        note: data.userNote,
        largePortrait: false,
      },
    ];
  } else for (const persona of data.personas) persona.largePortrait ??= false;

  if (
    typeof data.selectedPersona !== "number" ||
    !Number.isInteger(data.selectedPersona) ||
    !data.personas[data.selectedPersona]
  ) {
    data.selectedPersona = 0;
  }

  const portable = data;
  if (!Array.isArray(portable.botPresets) || portable.botPresets.length === 0) {
    portable.botPresets = [
      {
        ...safeStructuredClone(presetTemplate),
        name: "Default",
      } as unknown as Database["botPresets"][number],
    ];
  }

  for (const preset of portable.botPresets) {
    normalizePortablePreset(preset as unknown as botPreset);
  }
  portable.botPresetsId ??= 0;

  for (const character of data.characters) {
    for (const chat of character.chats ?? []) {
      chat.isStreaming = false;
      chat.activeStreamingDisplayOptimizationMode = undefined;
    }
  }
}

export function normalizeDatabaseDefaults(data: Database): Database;
export function normalizeDatabaseDefaults<T extends DatabaseInput>(
  data: T,
): T & NormalizedDatabaseInput;
export function normalizeDatabaseDefaults(
  input: Database | DatabaseInput,
): Database | NormalizedDatabaseInput {
  const data = input as FullDatabase;
  const settingsData = input as unknown as DatabaseSettings;
  readLegacyPresetFields(input as JsonObject);
  normalizeCoreDatabaseSettings(settingsData);
  normalizeContentDatabaseSettings(data);
  normalizeProviderDatabaseSettings(settingsData);
  normalizeFeatureDatabaseSettings(settingsData);
  normalizeRuntimeDatabaseSettings(settingsData, {
    hasPlugins: Array.isArray(data.plugins) && data.plugins.length > 0,
  });
  normalizeAggregateDomains(data);
  return input as Database | NormalizedDatabaseInput;
}

export function normalizeDatabaseInput(
  input: unknown,
): NormalizedDatabaseInput {
  const data = requireObject(input, "Database input") as DatabaseInput;
  return normalizeDatabaseDefaults(data);
}
