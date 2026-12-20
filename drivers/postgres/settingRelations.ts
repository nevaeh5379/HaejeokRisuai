import type {
  JsonObject,
  JsonRecord,
  JsonValue,
} from "../../shared/protocol/json.ts";
import { parseJsonValue } from "../../shared/protocol/jsonValue.ts";
import { objectProperty } from "../../shared/protocol/objectProperty.ts";
import { canUseText } from "./jsonCodec.ts";
import type { RelationRows } from "./settingRelationTables.ts";
import {
  ORDERED_TEXT_KEYS,
  SETTING_RELATION_DEFINITIONS as DEFINITIONS,
  STRING_MAP_KEYS,
} from "./settingRelationTables.ts";

/** One root setting upsert handed to the projection. */
type SettingUpsert = { key: string; value: unknown };

/** Projector appending one setting key's rows into the shared row buckets. */
type RelationRowProjector = (
  key: string,
  value: unknown,
  rows: RelationRows,
) => void;

const OPENROUTER_RULE_TYPES = new Set(["order", "only", "ignore"]);

function text(value: unknown): string | null {
  return typeof value === "string" && canUseText(value) ? value : null;
}

function scalarText(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return text(value);
}

function number(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function boolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function array(value: unknown): JsonValue[] {
  const parsed = parseJsonValue(value);
  return Array.isArray(parsed) ? parsed : [];
}

function record(value: unknown): JsonRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result: JsonRecord = {};
  for (const key of Object.keys(value)) {
    result[key] = parseJsonValue(objectProperty(value, key)) ?? undefined;
  }
  return result;
}

function emptyRelationRows(): RelationRows {
  const rows: RelationRows = {};
  for (const definition of DEFINITIONS) rows[definition.table] = [];
  return rows;
}

function pushAll(target: JsonObject[], items: JsonObject[]): void {
  target.push(...items);
}

function projectPersonas(key: string, value: unknown, rows: RelationRows): void {
  const target = rows["system.personas"];
  array(value).forEach((item, position) => {
    const persona = record(item);
    const embeddedModule = record(persona.embeddedModule);
    target.push({
      setting_key: key,
      position,
      persona_id: text(persona.id),
      name: text(persona.name),
      prompt: text(persona.personaPrompt),
      icon: text(persona.icon),
      large_portrait: boolean(persona.largePortrait),
      note: text(persona.note),
      embedded_module_id: text(embeddedModule.id),
    });
  });
}

function projectModules(key: string, value: unknown, rows: RelationRows): void {
  const target = rows["system.modules"];
  array(value).forEach((item, position) => {
    const module = record(item);
    const mcp = record(module.mcp);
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
      mcp_url: text(mcp.url),
      icon: text(module.icon),
    });
  });
}

function projectPlugins(key: string, value: unknown, rows: RelationRows): void {
  const target = rows["system.plugins"];
  array(value).forEach((item, position) => {
    const plugin = record(item);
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
  cache: JsonRecord,
): JsonObject[] {
  const target: JsonObject[] = [];
  array(cache.data).forEach((item, position) => {
    const value = text(item);
    if (value === null) return;
    target.push({
      setting_key: key,
      book_position: bookPosition,
      lore_position: lorePosition,
      position,
      value,
    });
  });
  return target;
}

/** One lore entry row plus its cache item rows. */
type LoreEntryProjection = { entry: JsonObject; cacheItems: JsonObject[] };

function projectLoreEntry(
  key: string,
  bookPosition: number,
  lorePosition: number,
  item: unknown,
): LoreEntryProjection {
  const lore = record(item);
  const extensions = record(lore.extentions);
  const cache = record(lore.loreCache);
  const entry: JsonObject = {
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
    case_sensitive: boolean(extensions.risu_case_sensitive),
    activation_percent: number(lore.activationPercent),
    use_regex: boolean(lore.useRegex),
    book_version: number(lore.bookVersion),
    folder: text(lore.folder),
    cache_key: text(cache.key),
  };
  return { entry, cacheItems: loreCacheRows(key, bookPosition, lorePosition, cache) };
}

function projectLoreBook(key: string, value: unknown, rows: RelationRows): void {
  array(value).forEach((item, bookPosition) => {
    const book = record(item);
    rows["system.global_lorebooks"].push({
      setting_key: key,
      position: bookPosition,
      name: text(book.name),
    });
    array(book.data).forEach((loreItem, lorePosition) => {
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
  value: unknown,
  rows: RelationRows,
): void {
  const target = rows["system.translator_presets"];
  array(value).forEach((item, position) => {
    const preset = record(item);
    target.push({
      setting_key: key,
      position,
      name: text(preset.name),
      prompt: text(preset.prompt),
      max_response: number(preset.maxResponse),
    });
  });
}

function projectHotkeys(key: string, value: unknown, rows: RelationRows): void {
  const target = rows["system.hotkeys"];
  array(value).forEach((item, position) => {
    const hotkey = record(item);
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
  flags: unknown,
): JsonObject[] {
  const target: JsonObject[] = [];
  array(flags).forEach((item, flagPosition) => {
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
  value: unknown,
  rows: RelationRows,
): void {
  array(value).forEach((item, position) => {
    const model = record(item);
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
    pushAll(rows["system.custom_model_flags"], modelFlagRows(key, position, model.flags));
  });
}

function loadoutCharacterRefRows(
  key: string,
  position: number,
  loadout: JsonRecord,
): JsonObject[] {
  const target: JsonObject[] = [];
  array(loadout.characterIds).forEach((item, refPosition) => {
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
  loadout: JsonRecord,
): JsonObject[] {
  const target: JsonObject[] = [];
  array(loadout.modules).forEach((item, refPosition) => {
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
  loadout: JsonRecord,
): JsonObject[] {
  const target: JsonObject[] = [];
  const variables = record(loadout.globalVariables);
  for (const variableKey of Object.keys(variables)) {
    const projectedKey = text(variableKey);
    const projectedValue = text(variables[variableKey]);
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
  loadout: JsonRecord,
): JsonObject[] {
  const target: JsonObject[] = [];
  array(loadout.icons).forEach((item, iconPosition) => {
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

function projectLoadouts(key: string, value: unknown, rows: RelationRows): void {
  array(value).forEach((item, position) => {
    const loadout = record(item);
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
    pushAll(rows["system.loadout_icons"], loadoutIconRows(key, position, loadout));
  });
}

function projectSidebarItems(
  key: string,
  value: unknown,
  rows: RelationRows,
): void {
  const target = rows["system.custom_sidebar_items"];
  array(value).forEach((item, position) => {
    const sidebarItem = record(item);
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

function projectOrderedText(key: string, value: unknown, rows: RelationRows): void {
  const target = rows["system.ordered_text_settings"];
  array(value).forEach((item, position) => {
    const projected = text(item);
    if (projected === null) return;
    target.push({ setting_key: key, position, value: projected });
  });
}

function projectOrderedNumbers(
  key: string,
  value: unknown,
  rows: RelationRows,
): void {
  const target = rows["system.ordered_number_settings"];
  array(value).forEach((item, position) => {
    const projected = number(item);
    if (projected === null) return;
    target.push({ setting_key: key, position, value: projected });
  });
}

function projectStringMap(key: string, value: unknown, rows: RelationRows): void {
  const target = rows["system.string_map_settings"];
  const map = record(value);
  for (const mapKey of Object.keys(map)) {
    const projectedKey = text(mapKey);
    const projectedValue = text(map[mapKey]);
    if (projectedKey === null || projectedValue === null) continue;
    target.push({ setting_key: key, key: projectedKey, value: projectedValue });
  }
}

function projectBias(key: string, value: unknown, rows: RelationRows): void {
  const target = rows["system.bias_entries"];
  array(value).forEach((item, position) => {
    const pair = array(item);
    const phrase = text(pair[0]);
    const bias = number(pair[1]);
    if (phrase === null || bias === null) return;
    target.push({ setting_key: key, position, phrase, bias });
  });
}

function projectAdditionalParams(
  key: string,
  value: unknown,
  rows: RelationRows,
): void {
  const target = rows["system.additional_parameters"];
  array(value).forEach((item, position) => {
    const pair = array(item);
    const parameterKey = text(pair[0]);
    const parameterValue = text(pair[1]);
    if (parameterKey === null || parameterValue === null) return;
    target.push({ setting_key: key, position, key: parameterKey, value: parameterValue });
  });
}

function projectFallbackModels(
  key: string,
  value: unknown,
  rows: RelationRows,
): void {
  const categories = record(value);
  for (const category of Object.keys(categories)) {
    const projectedCategory = text(category);
    if (projectedCategory === null) continue;
    array(categories[category]).forEach((item, position) => {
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
  value: unknown,
  rows: RelationRows,
): void {
  const rules = record(value);
  for (const ruleType of Object.keys(rules)) {
    if (!OPENROUTER_RULE_TYPES.has(ruleType)) continue;
    const projectedType = text(ruleType);
    if (projectedType === null) continue;
    array(rules[ruleType]).forEach((item, position) => {
      const provider = text(item);
      if (provider === null) return;
      rows["system.openrouter_provider_rules"].push({
        setting_key: key,
        rule_type: projectedType,
        position,
        provider,
      });
    });
  }
}

const PROJECTORS = new Map<string, RelationRowProjector>([
  ["personas", projectPersonas],
  ["modules", projectModules],
  ["plugins", projectPlugins],
  ["pluginV2", projectPlugins],
  ["loreBook", projectLoreBook],
  ["translatorPresets", projectTranslatorPresets],
  ["hotkeys", projectHotkeys],
  ["customModels", projectCustomModels],
  ["loadouts", projectLoadouts],
  ["customSidebarItems", projectSidebarItems],
  ["customFlags", projectOrderedNumbers],
  ["bias", projectBias],
  ["additionalParams", projectAdditionalParams],
  ["fallbackModels", projectFallbackModels],
  ["openrouterProvider", projectOpenrouterProvider],
]);

function projectSetting(key: string, value: unknown, rows: RelationRows): void {
  if (ORDERED_TEXT_KEYS.has(key)) {
    projectOrderedText(key, value, rows);
    return;
  }
  if (STRING_MAP_KEYS.has(key)) {
    projectStringMap(key, value, rows);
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

export {
  DEFINITIONS as SETTING_RELATION_DEFINITIONS,
  projectSettings,
};