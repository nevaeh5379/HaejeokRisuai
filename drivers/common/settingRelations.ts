import { z } from "zod";
import { isValidUtf8 } from "../sqlite/kysely/binaryEncoding.ts";
import type { RelationRows } from "./settingRelationTables.ts";
import {
  ORDERED_TEXT_KEYS,
  SETTING_RELATION_DEFINITIONS as DEFINITIONS,
  STRING_MAP_KEYS,
} from "./settingRelationTables.ts";

/** Returns whether a string can be stored directly as UTF-8 text without NUL or lone surrogates. 문자열이 NUL이나 단독 서로게이트 없이 UTF-8 텍스트로 직접 저장 가능한지 반환한다. */
function canUseText(value: string): boolean {
  return !value.includes("\0") && isValidUtf8(value);
}

/** One root setting upsert handed to the projection. */
type SettingUpsert = { key: string; value: unknown };

const OPENROUTER_RULE_TYPES = ["order", "only", "ignore"] as const;

const embeddedModuleSchema = z.strictObject({
  id: z.string().nullish(),
});

const personaItemSchema = z.strictObject({
  id: z.string().nullish(),
  name: z.string().nullish(),
  personaPrompt: z.string().nullish(),
  icon: z.string().nullish(),
  largePortrait: z.boolean().nullish(),
  note: z.string().nullish(),
  embeddedModule: embeddedModuleSchema.nullish(),
});

const moduleItemSchema = z.strictObject({
  id: z.string().nullish(),
  name: z.string().nullish(),
  description: z.string().nullish(),
  cjs: z.string().nullish(),
  lowLevelAccess: z.boolean().nullish(),
  hideIcon: z.boolean().nullish(),
  backgroundEmbedding: z.string().nullish(),
  namespace: z.string().nullish(),
  customModuleToggle: z.string().nullish(),
  icon: z.string().nullish(),
  mcp: z.strictObject({ url: z.string().nullish() }).nullish(),
});

const pluginItemSchema = z.strictObject({
  name: z.string().nullish(),
  displayName: z.string().nullish(),
  script: z.string().nullish(),
  version: z.union([z.number(), z.string()]).nullish(),
  versionOfPlugin: z.string().nullish(),
  updateURL: z.string().nullish(),
  enabled: z.boolean().nullish(),
});

const loreCacheSchema = z.strictObject({
  key: z.string(),
  data: z.array(z.string()),
});

const loreBookEntrySchema = z.strictObject({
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
    .nullish(),
  activationPercent: z.number().nullish(),
  loreCache: loreCacheSchema.nullish(),
  useRegex: z.boolean().nullish(),
  bookVersion: z.number().nullish(),
  id: z.string().nullish(),
  folder: z.string().nullish(),
});

const globalLorebookSchema = z.strictObject({
  name: z.string().nullish(),
  data: z.array(loreBookEntrySchema).nullish(),
});

const translatorPresetSchema = z.strictObject({
  name: z.string().nullish(),
  prompt: z.string().nullish(),
  maxResponse: z.number().nullish(),
});

const hotkeySchema = z.strictObject({
  key: z.string().nullish(),
  ctrl: z.boolean().nullish(),
  shift: z.boolean().nullish(),
  alt: z.boolean().nullish(),
  action: z.string().nullish(),
});

const customModelSchema = z.strictObject({
  id: z.string().nullish(),
  internalId: z.string().nullish(),
  url: z.string().nullish(),
  format: z.number().nullish(),
  tokenizer: z.number().nullish(),
  key: z.string().nullish(),
  name: z.string().nullish(),
  params: z.string().nullish(),
  flags: z.array(z.number().nullish()).nullish(),
});

const loadoutSchema = z.strictObject({
  id: z.string().nullish(),
  name: z.string().nullish(),
  lastUsed: z.number().nullish(),
  favorite: z.boolean().nullish(),
  presetName: z.string().nullish(),
  personaId: z.string().nullish(),
  characterIds: z.array(z.string().nullish()).nullish(),
  modules: z.array(z.string().nullish()).nullish(),
  globalVariables: z.record(z.string(), z.string().nullish()).nullish(),
  icons: z.array(z.string().nullish()).nullish(),
});

const sidebarItemSchema = z.strictObject({
  id: z.string().nullish(),
  type: z.string().nullish(),
  subType: z.string().nullish(),
  label: z.string().nullish(),
});

const stringMapSchema = z.record(z.string(), z.string().nullish());
const biasPairSchema = z.tuple([z.string().nullish(), z.number().nullish()]);
const additionalParamPairSchema = z.tuple([
  z.string().nullish(),
  z.string().nullish(),
]);
const fallbackModelsSchema = z.record(
  z.string(),
  z.array(z.string().nullish()).nullish(),
);
const openrouterProviderSchema = z.strictObject({
  order: z.array(z.string().nullish()).nullish(),
  only: z.array(z.string().nullish()).nullish(),
  ignore: z.array(z.string().nullish()).nullish(),
});

function text(value: string | null | undefined): string | null {
  return typeof value === "string" && canUseText(value) ? value : null;
}

function scalarText(value: string | number | null | undefined): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return typeof value === "string" && canUseText(value) ? value : null;
}

function number(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function boolean(value: boolean | null | undefined): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function emptyRelationRows(): RelationRows {
  return {
    "system.personas": [],
    "system.modules": [],
    "system.plugins": [],
    "system.global_lorebooks": [],
    "system.global_lore_entries": [],
    "system.global_lore_cache_items": [],
    "system.translator_presets": [],
    "system.hotkeys": [],
    "system.custom_models": [],
    "system.custom_model_flags": [],
    "system.loadouts": [],
    "system.loadout_character_refs": [],
    "system.loadout_module_refs": [],
    "system.loadout_variables": [],
    "system.loadout_icons": [],
    "system.custom_sidebar_items": [],
    "system.ordered_text_settings": [],
    "system.ordered_number_settings": [],
    "system.string_map_settings": [],
    "system.bias_entries": [],
    "system.additional_parameters": [],
    "system.fallback_models": [],
    "system.openrouter_provider_rules": [],
  };
}

function pushAll<T>(target: T[], items: readonly T[]): void {
  target.push(...items);
}

function projectPersonas(
  key: string,
  personas: readonly z.infer<typeof personaItemSchema>[],
  rows: RelationRows,
): void {
  const target = rows["system.personas"];
  personas.forEach((persona, position) => {
    const embeddedModule = persona.embeddedModule ?? undefined;
    target.push({
      setting_key: key,
      position,
      persona_id: text(persona.id),
      name: text(persona.name),
      prompt: text(persona.personaPrompt),
      icon: text(persona.icon),
      large_portrait: boolean(persona.largePortrait),
      note: text(persona.note),
      embedded_module_id: text(embeddedModule?.id),
    });
  });
}

function projectModules(
  key: string,
  modules: readonly z.infer<typeof moduleItemSchema>[],
  rows: RelationRows,
): void {
  const target = rows["system.modules"];
  modules.forEach((module, position) => {
    const mcp = module.mcp ?? undefined;
    target.push({
      setting_key: key,
      position,
      module_id: text(module.id),
      name: text(module.name),
      description: text(module.description),
      cjs: text(module.cjs),
      low_level_access: boolean(module.lowLevelAccess),
      hide_icon: boolean(module.hideIcon),
      background_embedding: text(module.backgroundEmbedding),
      namespace: text(module.namespace),
      custom_toggle: text(module.customModuleToggle),
      mcp_url: text(mcp?.url),
      icon: text(module.icon),
    });
  });
}

function projectPlugins(
  key: string,
  plugins: readonly z.infer<typeof pluginItemSchema>[],
  rows: RelationRows,
): void {
  const target = rows["system.plugins"];
  plugins.forEach((plugin, position) => {
    target.push({
      setting_key: key,
      position,
      name: text(plugin.name),
      display_name: text(plugin.displayName),
      script: text(plugin.script),
      api_version: scalarText(plugin.version),
      plugin_version: text(plugin.versionOfPlugin),
      update_url: text(plugin.updateURL),
      enabled: boolean(plugin.enabled),
    });
  });
}

function loreCacheRows(
  key: string,
  bookPosition: number,
  lorePosition: number,
  cache: z.infer<typeof loreCacheSchema>,
): RelationRows["system.global_lore_cache_items"] {
  const rows: RelationRows["system.global_lore_cache_items"] = [];
  cache.data.forEach((item, position) => {
    const value = text(item);
    if (value === null) return;
    rows.push({
      setting_key: key,
      book_position: bookPosition,
      lore_position: lorePosition,
      position,
      value,
    });
  });
  return rows;
}

/** One lore entry row plus its cache item rows. */
type LoreEntryProjection = {
  entry: RelationRows["system.global_lore_entries"][number];
  cacheItems: RelationRows["system.global_lore_cache_items"];
};

function projectLoreEntry(
  key: string,
  bookPosition: number,
  lorePosition: number,
  lore: z.infer<typeof loreBookEntrySchema>,
): LoreEntryProjection {
  const extensions = lore.extentions;
  const cache = lore.loreCache;
  const entry: RelationRows["system.global_lore_entries"][number] = {
    setting_key: key,
    book_position: bookPosition,
    position: lorePosition,
    lore_id: text(lore.id),
    primary_key: text(lore.key),
    secondary_key: text(lore.secondkey),
    insert_order: number(lore.insertorder),
    comment: text(lore.comment),
    content: text(lore.content),
    mode: text(lore.mode),
    always_active: boolean(lore.alwaysActive),
    selective: boolean(lore.selective),
    case_sensitive: boolean(extensions?.risu_case_sensitive),
    activation_percent: number(lore.activationPercent),
    use_regex: boolean(lore.useRegex),
    book_version: number(lore.bookVersion),
    folder: text(lore.folder),
    cache_key: text(cache?.key),
  };
  return {
    entry,
    cacheItems:
      cache === undefined || cache === null
        ? []
        : loreCacheRows(key, bookPosition, lorePosition, cache),
  };
}

function projectLoreBook(
  key: string,
  books: readonly z.infer<typeof globalLorebookSchema>[],
  rows: RelationRows,
): void {
  books.forEach((book, bookPosition) => {
    rows["system.global_lorebooks"].push({
      setting_key: key,
      position: bookPosition,
      name: text(book.name),
    });
    (book.data ?? []).forEach((loreItem, lorePosition) => {
      const projection = projectLoreEntry(
        key,
        bookPosition,
        lorePosition,
        loreItem,
      );
      rows["system.global_lore_entries"].push(projection.entry);
      pushAll(rows["system.global_lore_cache_items"], projection.cacheItems);
    });
  });
}

function projectTranslatorPresets(
  key: string,
  presets: readonly z.infer<typeof translatorPresetSchema>[],
  rows: RelationRows,
): void {
  const target = rows["system.translator_presets"];
  presets.forEach((preset, position) => {
    target.push({
      setting_key: key,
      position,
      name: text(preset.name),
      prompt: text(preset.prompt),
      max_response: number(preset.maxResponse),
    });
  });
}

function projectHotkeys(
  key: string,
  hotkeys: readonly z.infer<typeof hotkeySchema>[],
  rows: RelationRows,
): void {
  const target = rows["system.hotkeys"];
  hotkeys.forEach((hotkey, position) => {
    target.push({
      setting_key: key,
      position,
      key: text(hotkey.key),
      control: boolean(hotkey.ctrl),
      shift: boolean(hotkey.shift),
      alt: boolean(hotkey.alt),
      action: text(hotkey.action),
    });
  });
}

function modelFlagRows(
  key: string,
  modelPosition: number,
  flags: z.infer<typeof customModelSchema>["flags"],
): RelationRows["system.custom_model_flags"] {
  const target: RelationRows["system.custom_model_flags"] = [];
  (flags ?? []).forEach((item, flagPosition) => {
    const flag = number(item);
    if (flag === null) return;
    target.push({
      setting_key: key,
      model_position: modelPosition,
      position: flagPosition,
      flag,
    });
  });
  return target;
}

function projectCustomModels(
  key: string,
  models: readonly z.infer<typeof customModelSchema>[],
  rows: RelationRows,
): void {
  models.forEach((model, position) => {
    rows["system.custom_models"].push({
      setting_key: key,
      position,
      id: text(model.id),
      internal_id: text(model.internalId),
      url: text(model.url),
      format: number(model.format),
      tokenizer: number(model.tokenizer),
      api_key: text(model.key),
      name: text(model.name),
      params: text(model.params),
    });
    pushAll(
      rows["system.custom_model_flags"],
      modelFlagRows(key, position, model.flags),
    );
  });
}

function loadoutCharacterRefRows(
  key: string,
  position: number,
  loadout: z.infer<typeof loadoutSchema>,
): RelationRows["system.loadout_character_refs"] {
  const target: RelationRows["system.loadout_character_refs"] = [];
  (loadout.characterIds ?? []).forEach((item, refPosition) => {
    const characterId = text(item);
    if (characterId === null) return;
    target.push({
      setting_key: key,
      loadout_position: position,
      position: refPosition,
      character_id: characterId,
    });
  });
  return target;
}

function loadoutModuleRefRows(
  key: string,
  position: number,
  loadout: z.infer<typeof loadoutSchema>,
): RelationRows["system.loadout_module_refs"] {
  const target: RelationRows["system.loadout_module_refs"] = [];
  (loadout.modules ?? []).forEach((item, refPosition) => {
    const moduleId = text(item);
    if (moduleId === null) return;
    target.push({
      setting_key: key,
      loadout_position: position,
      position: refPosition,
      module_id: moduleId,
    });
  });
  return target;
}

function loadoutVariableRows(
  key: string,
  position: number,
  loadout: z.infer<typeof loadoutSchema>,
): RelationRows["system.loadout_variables"] {
  const target: RelationRows["system.loadout_variables"] = [];
  const variables = loadout.globalVariables ?? {};
  for (const [variableKey, variableValue] of Object.entries(variables)) {
    const projectedKey = text(variableKey);
    const projectedValue = text(variableValue);
    if (projectedKey === null || projectedValue === null) continue;
    target.push({
      setting_key: key,
      loadout_position: position,
      key: projectedKey,
      value: projectedValue,
    });
  }
  return target;
}

function loadoutIconRows(
  key: string,
  position: number,
  loadout: z.infer<typeof loadoutSchema>,
): RelationRows["system.loadout_icons"] {
  const target: RelationRows["system.loadout_icons"] = [];
  (loadout.icons ?? []).forEach((item, iconPosition) => {
    const assetId = text(item);
    if (assetId === null) return;
    target.push({
      setting_key: key,
      loadout_position: position,
      position: iconPosition,
      asset_id: assetId,
    });
  });
  return target;
}

function projectLoadouts(
  key: string,
  loadouts: readonly z.infer<typeof loadoutSchema>[],
  rows: RelationRows,
): void {
  loadouts.forEach((loadout, position) => {
    rows["system.loadouts"].push({
      setting_key: key,
      position,
      id: text(loadout.id),
      name: text(loadout.name),
      last_used: number(loadout.lastUsed),
      favorite: boolean(loadout.favorite),
      preset_name: text(loadout.presetName),
      persona_id: text(loadout.personaId),
      icons_present: Object.prototype.hasOwnProperty.call(loadout, "icons"),
    });
    pushAll(
      rows["system.loadout_character_refs"],
      loadoutCharacterRefRows(key, position, loadout),
    );
    pushAll(
      rows["system.loadout_module_refs"],
      loadoutModuleRefRows(key, position, loadout),
    );
    pushAll(
      rows["system.loadout_variables"],
      loadoutVariableRows(key, position, loadout),
    );
    pushAll(
      rows["system.loadout_icons"],
      loadoutIconRows(key, position, loadout),
    );
  });
}

function projectSidebarItems(
  key: string,
  items: readonly z.infer<typeof sidebarItemSchema>[],
  rows: RelationRows,
): void {
  const target = rows["system.custom_sidebar_items"];
  items.forEach((sidebarItem, position) => {
    target.push({
      setting_key: key,
      position,
      id: text(sidebarItem.id),
      item_type: text(sidebarItem.type),
      subtype: text(sidebarItem.subType),
      label: text(sidebarItem.label),
    });
  });
}

function projectOrderedText(
  key: string,
  items: readonly (string | null | undefined)[],
  rows: RelationRows,
): void {
  const target = rows["system.ordered_text_settings"];
  items.forEach((item, position) => {
    const projected = text(item);
    if (projected === null) return;
    target.push({ setting_key: key, position, value: projected });
  });
}

function projectOrderedNumbers(
  key: string,
  items: readonly (number | null | undefined)[],
  rows: RelationRows,
): void {
  const target = rows["system.ordered_number_settings"];
  items.forEach((item, position) => {
    const projected = number(item);
    if (projected === null) return;
    target.push({ setting_key: key, position, value: projected });
  });
}

function projectStringMap(
  key: string,
  map: Record<string, string | null | undefined>,
  rows: RelationRows,
): void {
  const target = rows["system.string_map_settings"];
  for (const [mapKey, mapValue] of Object.entries(map)) {
    const projectedKey = text(mapKey);
    const projectedValue = text(mapValue);
    if (projectedKey === null || projectedValue === null) continue;
    target.push({ setting_key: key, key: projectedKey, value: projectedValue });
  }
}

function projectBias(
  key: string,
  entries: readonly z.infer<typeof biasPairSchema>[],
  rows: RelationRows,
): void {
  const target = rows["system.bias_entries"];
  entries.forEach(([rawPhrase, rawBias], position) => {
    const phrase = text(rawPhrase);
    const bias = number(rawBias);
    if (phrase === null || bias === null) return;
    target.push({ setting_key: key, position, phrase, bias });
  });
}

function projectAdditionalParams(
  key: string,
  entries: readonly z.infer<typeof additionalParamPairSchema>[],
  rows: RelationRows,
): void {
  const target = rows["system.additional_parameters"];
  entries.forEach(([rawKey, rawValue], position) => {
    const parameterKey = text(rawKey);
    const parameterValue = text(rawValue);
    if (parameterKey === null || parameterValue === null) return;
    target.push({
      setting_key: key,
      position,
      key: parameterKey,
      value: parameterValue,
    });
  });
}

function projectFallbackModels(
  key: string,
  categories: z.infer<typeof fallbackModelsSchema>,
  rows: RelationRows,
): void {
  for (const [category, models] of Object.entries(categories)) {
    const projectedCategory = text(category);
    if (projectedCategory === null) continue;
    (models ?? []).forEach((item, position) => {
      const model = text(item);
      if (model === null) return;
      rows["system.fallback_models"].push({
        setting_key: key,
        category: projectedCategory,
        position,
        model,
      });
    });
  }
}

function projectOpenrouterProvider(
  key: string,
  rules: z.infer<typeof openrouterProviderSchema>,
  rows: RelationRows,
): void {
  for (const ruleType of OPENROUTER_RULE_TYPES) {
    (rules[ruleType] ?? []).forEach((item, position) => {
      const provider = text(item);
      if (provider === null) return;
      rows["system.openrouter_provider_rules"].push({
        setting_key: key,
        rule_type: ruleType,
        position,
        provider,
      });
    });
  }
}

/**
 * Helper binding a Zod boundary schema to its typed relation projector.
 * Zod 경계 스키마와 타입 지정 관계 투영기를 연결하는 헬퍼.
 */
function bindProjector<T>(
  schema: z.ZodType<T>,
  project: (key: string, data: T, rows: RelationRows) => void,
): (key: string, value: unknown, rows: RelationRows) => void {
  return (key, value, rows) => project(key, schema.parse(value), rows);
}

const PROJECTORS = new Map<
  string,
  (key: string, value: unknown, rows: RelationRows) => void
>([
  ["personas", bindProjector(z.array(personaItemSchema), projectPersonas)],
  ["modules", bindProjector(z.array(moduleItemSchema), projectModules)],
  ["plugins", bindProjector(z.array(pluginItemSchema), projectPlugins)],
  ["pluginV2", bindProjector(z.array(pluginItemSchema), projectPlugins)],
  ["loreBook", bindProjector(z.array(globalLorebookSchema), projectLoreBook)],
  [
    "translatorPresets",
    bindProjector(z.array(translatorPresetSchema), projectTranslatorPresets),
  ],
  ["hotkeys", bindProjector(z.array(hotkeySchema), projectHotkeys)],
  [
    "customModels",
    bindProjector(z.array(customModelSchema), projectCustomModels),
  ],
  ["loadouts", bindProjector(z.array(loadoutSchema), projectLoadouts)],
  [
    "customSidebarItems",
    bindProjector(z.array(sidebarItemSchema), projectSidebarItems),
  ],
  [
    "customFlags",
    bindProjector(z.array(z.number().nullish()), projectOrderedNumbers),
  ],
  ["bias", bindProjector(z.array(biasPairSchema), projectBias)],
  [
    "additionalParams",
    bindProjector(z.array(additionalParamPairSchema), projectAdditionalParams),
  ],
  [
    "fallbackModels",
    bindProjector(fallbackModelsSchema, projectFallbackModels),
  ],
  [
    "openrouterProvider",
    bindProjector(openrouterProviderSchema, projectOpenrouterProvider),
  ],
]);

function projectSetting(key: string, value: unknown, rows: RelationRows): void {
  if (ORDERED_TEXT_KEYS.has(key)) {
    projectOrderedText(key, z.array(z.string().nullish()).parse(value), rows);
    return;
  }
  if (STRING_MAP_KEYS.has(key)) {
    projectStringMap(key, stringMapSchema.parse(value), rows);
    return;
  }
  const projector = PROJECTORS.get(key);
  if (projector) projector(key, value, rows);
}

function projectSettings(upserts: readonly SettingUpsert[] = []): RelationRows {
  const rows = emptyRelationRows();
  for (const { key, value } of upserts) projectSetting(key, value, rows);
  return rows;
}

export { DEFINITIONS as SETTING_RELATION_DEFINITIONS, projectSettings };
