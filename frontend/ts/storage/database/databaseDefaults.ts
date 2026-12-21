import type {
  botPreset,
  DatabaseSettings,
  StreamingDisplayOptimizationMode,
} from "@risuai/protocol/domain/database.ts";
import type { Database } from "@risuai/protocol/domain/legacy/database.ts";
import type { JsonObject, JsonValue } from "@risuai/protocol/json.ts";
import { z } from "zod";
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
import { assignDefaultIfMissing } from "./normalization/normalizeUtils";

export type SettingsInput = {
  [K in keyof DatabaseSettings]?: unknown;
};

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

/**
 * Validates that an input is a non-array object and returns it unchanged.
 * 입력이 배열이 아닌 객체인지 검증하고 변경 없이 반환함.
 */
const objectInputSchema = z.looseObject({});
const personaEntrySchema = z.looseObject({
  largePortrait: z.unknown().optional(),
});
const portablePresetEntrySchema = z.looseObject({
  promptTemplate: z.unknown().optional(),
  openrouterProvider: z.unknown().optional(),
  localNetworkMode: z.unknown().optional(),
  localNetworkTimeoutSec: z.unknown().optional(),
});
const characterChatsSchema = z.looseObject({
  chats: z.unknown().optional(),
});
const pluginsInputSchema = z.object({
  plugins: z.unknown().optional(),
});

function requireObject(input: unknown, label: string): object {
  const parsed = objectInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new TypeError(`${label} must be a non-array object`);
  }
  if (input === null || typeof input !== "object") {
    throw new TypeError(`${label} must be a non-array object`);
  }

  return input;
}

function assertSettingsOwnership(input: object): void {
  for (const key of Object.keys(input)) {
    if (NON_SETTINGS_KEYS.has(key)) {
      throw new Error(`${key} is owned by another domain store`);
    }
  }
}

/**
 * Normalizes all settings domains in place on the provided object.
 * 제공된 객체에 모든 설정 도메인을 제자리에서 정규화함.
 */
function normalizeSettingsObject(input: object): void {
  assertSettingsOwnership(input);
  normalizeCoreDatabaseSettings(input);
  normalizeContentDatabaseSettings(input);
  normalizeProviderDatabaseSettings(input);
  normalizeFeatureDatabaseSettings(input);
  normalizeRuntimeDatabaseSettings(input);
}

export function normalizeSettingsDefaults<T extends SettingsInput>(
  input: T,
): T & ValidatedSettingsDefaults;
export function normalizeSettingsDefaults(input: object): unknown {
  normalizeSettingsObject(input);
  return input;
}

export function normalizeSettingsInput(
  input: unknown,
): NormalizedSettingsInput;
export function normalizeSettingsInput(input: unknown): unknown {
  const data = requireObject(input, "Settings input");
  normalizeSettingsObject(data);
  return data;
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
type AggregateDatabaseTarget = {
  username?: unknown;
  userIcon?: unknown;
  userNote?: unknown;
  personaPrompt?: unknown;
  characters?: unknown;
  plugins?: unknown;
  modules?: unknown;
  enabledModules?: unknown;
  moduleFolders?: unknown;
  moduleOrder?: unknown;
  moduleSandboxGroups?: unknown;
  personas?: unknown;
  selectedPersona?: unknown;
  botPresets?: unknown;
  botPresetsId?: unknown;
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

type LegacyPresetFieldTarget = {
  NAIsettings?: unknown;
  NAISettings?: unknown;
  presetRegex?: unknown;
  regex?: unknown;
  reasoningEffort?: unknown;
  reasonEffort?: unknown;
};

/**
 * Migrates legacy preset field aliases in place.
 * 레거시 프리셋 필드 별칭을 제자리에서 마이그레이션함.
 */
function migrateLegacyPresetFields(root: LegacyPresetFieldTarget): void {
  if (root.NAISettings == null && root.NAIsettings != null) {
    root.NAISettings = root.NAIsettings;
  }
  if (root.regex == null && root.presetRegex != null) {
    root.regex = root.presetRegex;
  }
  if (root.reasonEffort == null && root.reasoningEffort != null) {
    root.reasonEffort = root.reasoningEffort;
  }
  delete root.NAIsettings;
  delete root.presetRegex;
  delete root.reasoningEffort;
}

/**
 * Mirrors legacy persona fields into the normalized persona shape.
 * 레거시 페르소나 필드를 정규화된 페르소나 형태로 반영함.
 */
function normalizeLegacyPersonaMirrors(data: AggregateDatabaseTarget): {
  username: string;
  userIcon: string;
  userNote: string;
  personaPrompt: string;
} {
  const username = typeof data.username === "string" ? data.username : "User";
  const userIcon = typeof data.userIcon === "string" ? data.userIcon : "";
  const userNote = typeof data.userNote === "string" ? data.userNote : "";
  const personaPrompt =
    typeof data.personaPrompt === "string" ? data.personaPrompt : "";
  data.username = username;
  data.userIcon = userIcon;
  data.userNote = userNote;
  data.personaPrompt = personaPrompt;
  return { username, userIcon, userNote, personaPrompt };
}

/**
 * Ensures a persona entry has a boolean largePortrait value.
 * 페르소나 항목에 불리언 largePortrait 값을 보장함.
 */
function normalizePersonaEntry(item: unknown): unknown {
  const parsed = personaEntrySchema.safeParse(item);
  if (!parsed.success) return item;
  if (parsed.data.largePortrait != null) return item;
  return { ...parsed.data, largePortrait: false };
}

/**
 * Ensures the legacy persona list is populated and normalized.
 * 레거시 페르소나 목록이 채워지고 정규화되도록 보장함.
 */
function normalizePersonas(
  data: AggregateDatabaseTarget,
  mirrors: {
    username: string;
    userIcon: string;
    userNote: string;
    personaPrompt: string;
  },
): void {
  const existing = data.personas;
  if (!Array.isArray(existing) || existing.length === 0) {
    data.personas = [
      {
        name: mirrors.username,
        icon: mirrors.userIcon,
        personaPrompt: mirrors.personaPrompt,
        note: mirrors.userNote,
        largePortrait: false,
      },
    ];
    return;
  }
  data.personas = existing.map(normalizePersonaEntry);
}

/**
 * Repairs an out-of-range selected persona index.
 * 범위를 벗어난 선택된 페르소나 인덱스를 보정함.
 */
function normalizeSelectedPersona(data: AggregateDatabaseTarget): void {
  const selected = data.selectedPersona;
  const personas = data.personas;
  const valid =
    typeof selected === "number" &&
    Number.isInteger(selected) &&
    Array.isArray(personas) &&
    Boolean(personas[selected]);
  if (!valid) data.selectedPersona = 0;
}

/**
 * Normalizes a single portable preset entry while preserving other fields.
 * 다른 필드를 보존하면서 단일 휴대용 프리셋 항목을 정규화함.
 */
function normalizePortablePresetEntry(item: unknown): unknown {
  const parsed = portablePresetEntrySchema.safeParse(item);
  if (!parsed.success) return item;
  const {
    promptTemplate: template,
    openrouterProvider: provider,
    localNetworkMode,
    localNetworkTimeoutSec,
  } = parsed.data;
  const entry = {
    ...parsed.data,
    ...(Array.isArray(template) ? { promptTemplate: template } : {}),
    localNetworkMode,
    localNetworkTimeoutSec,
    ...(provider !== undefined ? { openrouterProvider: provider } : {}),
  };
  normalizePortablePreset(entry);
  return entry;
}

/**
 * Ensures legacy bot presets exist and are normalized.
 * 레거시 봇 프리셋이 존재하고 정규화되도록 보장함.
 */
function normalizeBotPresets(data: AggregateDatabaseTarget): void {
  let presets = data.botPresets;
  if (!Array.isArray(presets) || presets.length === 0) {
    data.botPresets = [
      {
        ...safeStructuredClone(presetTemplate),
        name: "Default",
      },
    ];
    presets = data.botPresets;
  }
  if (Array.isArray(presets)) {
    data.botPresets = presets.map(normalizePortablePresetEntry);
  }
  assignDefaultIfMissing(data, "botPresetsId", 0);
}

/**
 * Normalizes a single chat streaming state entry.
 * 단일 채팅 스트리밍 상태 항목을 정규화함.
 */
function normalizeChatStreaming(item: unknown): unknown {
  if (item === null || typeof item !== "object" || Array.isArray(item)) {
    return item;
  }
  return {
    ...item,
    isStreaming: false,
    activeStreamingDisplayOptimizationMode: undefined,
  };
}

/**
 * Normalizes streaming state across chats of one character or group.
 * 캐릭터 또는 그룹의 채팅 전반에 걸쳐 스트리밍 상태를 정규화함.
 */
function normalizeCharacterStreaming(item: unknown): unknown {
  const parsed = characterChatsSchema.safeParse(item);
  if (!parsed.success) return item;
  if (!Array.isArray(parsed.data.chats)) return item;
  return {
    ...parsed.data,
    chats: parsed.data.chats.map(normalizeChatStreaming),
  };
}

/**
 * Resets runtime streaming flags for all character chats.
 * 모든 캐릭터 채팅의 런타임 스트리밍 플래그를 초기화함.
 */
function normalizeCharacterStreamingList(
  data: AggregateDatabaseTarget,
): void {
  const characters = data.characters;
  if (Array.isArray(characters)) {
    data.characters = characters.map(normalizeCharacterStreaming);
  }
}

function normalizeAggregateDomains(data: AggregateDatabaseTarget): void {
  const mirrors = normalizeLegacyPersonaMirrors(data);
  assignDefaultIfMissing(data, "characters", []);
  assignDefaultIfMissing(data, "plugins", []);
  assignDefaultIfMissing(data, "modules", []);
  assignDefaultIfMissing(data, "enabledModules", []);
  assignDefaultIfMissing(data, "moduleFolders", []);
  assignDefaultIfMissing(data, "moduleOrder", []);
  assignDefaultIfMissing(data, "moduleSandboxGroups", []);

  normalizePersonas(data, mirrors);
  normalizeSelectedPersona(data);
  normalizeBotPresets(data);
  normalizeCharacterStreamingList(data);
}

/**
 * Runs all database default normalizers in place on the target object.
 * 대상 객체에 모든 데이터베이스 기본값 정규화기를 제자리에서 실행함.
 */
function normalizeDatabaseObject(input: object): void {
  migrateLegacyPresetFields(input);
  normalizeCoreDatabaseSettings(input);
  normalizeContentDatabaseSettings(input);
  normalizeProviderDatabaseSettings(input);
  normalizeFeatureDatabaseSettings(input);
  normalizeRuntimeDatabaseSettings(input, {
    hasPlugins: objectHasPlugins(input),
  });
  normalizeAggregateDomains(input);
}

/**
 * Detects whether the runtime plugins field contains at least one entry.
 * 런타임 plugins 필드에 하나 이상의 항목이 있는지 감지함.
 */
function objectHasPlugins(input: object): boolean {
  const parsed = pluginsInputSchema.safeParse(input);
  return (
    parsed.success &&
    Array.isArray(parsed.data.plugins) &&
    parsed.data.plugins.length > 0
  );
}

export function normalizeDatabaseDefaults(data: Database): Database;
export function normalizeDatabaseDefaults<T extends DatabaseInput>(
  data: T,
): T & NormalizedDatabaseInput;
export function normalizeDatabaseDefaults(
  input: Database | DatabaseInput,
): unknown {
  normalizeDatabaseObject(input);
  return input;
}

export function normalizeDatabaseInput(
  input: unknown,
): NormalizedDatabaseInput;
export function normalizeDatabaseInput(input: unknown): unknown {
  const data = requireObject(input, "Database input");
  normalizeDatabaseObject(data);
  return data;
}

