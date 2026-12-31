import { z } from "zod";
import {
  triggerConditionSchema,
  triggerEffectSchema,
} from "../../character/cards/importTriggerSchema";
import type { RisuModule } from "@risuai/protocol/domain/modules.ts";
import type { ModuleRequestRule } from "@risuai/protocol/domain/moduleRequestRules.ts";
import type {
  customscript,
  loreBook,
  triggerscript,
} from "@risuai/protocol/domain/database.ts";

const BLOCKED_OBJECT_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

const stringArraySchema = z.array(z.string());

/** Zod schema for an imported lorebook entry. 가져온 로어북 항목의 Zod 스키마. */
export const rawLoreBookSchema = z.object({
  key: z.string().optional(),
  secondkey: z.string().optional(),
  insertorder: z.number().optional(),
  comment: z.string().optional(),
  content: z.string().optional(),
  mode: z.string().optional(),
  alwaysActive: z.boolean().optional(),
  selective: z.boolean().optional(),
  extentions: z
    .object({
      risu_case_sensitive: z.boolean().optional(),
    })
    .optional(),
  loreCache: z
    .object({
      key: z.string().optional(),
      data: stringArraySchema.optional(),
    })
    .optional(),
  activationPercent: z.number().optional(),
  useRegex: z.boolean().optional(),
  bookVersion: z.number().optional(),
  id: z.string().optional(),
  folder: z.string().optional(),
});

/** Zod schema for an imported custom regex script. 가져온 커스텀 정규식 스크립트의 Zod 스키마. */
export const rawCustomScriptSchema = z.object({
  comment: z.string().optional(),
  in: z.string().optional(),
  out: z.string().optional(),
  type: z.string().optional(),
  flag: z.string().optional(),
  ableFlag: z.boolean().optional(),
});

/** Zod schema for an imported trigger script entry. 가져온 트리거 스크립트 항목의 Zod 스키마. */
export const rawTriggerScriptSchema = z.object({
  comment: z.string().optional(),
  type: z.string().optional(),
  conditions: z.array(triggerConditionSchema).optional(),
  effect: z.array(triggerEffectSchema).optional(),
  lowLevelAccess: z.boolean().optional(),
  subModel: z.string().optional(),
  sourceModuleId: z.string().optional(),
  sandboxOwnerModuleIds: stringArraySchema.optional(),
  sandboxGroupId: z.string().optional(),
  sandboxGroupName: z.string().optional(),
  sandboxInstanceId: z.string().optional(),
  sandboxModuleIds: stringArraySchema.optional(),
});

const rawModuleRequestRuleSchema = z.object({
  enabled: z.boolean(),
  phrases: stringArraySchema,
  sourceModuleId: z.string().optional(),
  role: z.enum(["user", "assistant", "system"]).optional(),
  lastMessages: z.number().optional(),
  matchMode: z.enum(["any", "all", "all_request"]).optional(),
});

const rawMcpModuleSchema = z.object({
  url: z.string(),
});

const rawAssetTupleSchema = z.tuple([z.string(), z.string(), z.string()]);

/** Zod schema for an imported Risu module payload. 가져온 Risu 모듈 페이로드의 Zod 스키마. */
export const rawRisuModuleSchema = z.object({
  name: z.string().min(1),
  id: z.string().min(1),
  description: z.string().optional(),
  lorebook: z.array(rawLoreBookSchema).optional(),
  regex: z.array(rawCustomScriptSchema).optional(),
  trigger: z.array(z.union([z.string(), rawTriggerScriptSchema])).optional(),
  assets: z.array(rawAssetTupleSchema).optional(),
  mcp: rawMcpModuleSchema.optional(),
  subModelRequestRules: z.array(rawModuleRequestRuleSchema).optional(),
  cjs: z.string().optional(),
  lowLevelAccess: z.boolean().optional(),
  hideIcon: z.boolean().optional(),
  backgroundEmbedding: z.string().optional(),
  namespace: z.string().optional(),
  customModuleToggle: z.string().optional(),
  icon: z.string().optional(),
  folderId: z.string().optional(),
  subModel: z.string().optional(),
});

/** Zod schema for one external lorebook entry (e.g. SillyTavern/NovelAI). 외부 로어북 항목 하나의 Zod 스키마. */
export const rawExternalLorebookEntrySchema = z.object({
  key: stringArraySchema.optional(),
  keys: stringArraySchema.optional(),
  keywords: stringArraySchema.optional(),
  secondary_keys: stringArraySchema.optional(),
  contextConfig: z
    .object({
      budgetPriority: z.number().optional(),
    })
    .optional(),
  order: z.number().optional(),
  priority: z.number().optional(),
  comment: z.string().optional(),
  name: z.string().optional(),
  displayName: z.string().optional(),
  content: z.string().optional(),
  entry: z.string().optional(),
  text: z.string().optional(),
  constant: z.boolean().optional(),
  forceActivation: z.boolean().optional(),
  selective: z.boolean().optional(),
});

/** Parsed raw lorebook entry. 파싱된 원시 로어북 항목. */
export type RawLoreBook = z.infer<typeof rawLoreBookSchema>;

/** Parsed raw custom script entry. 파싱된 원시 커스텀 스크립트 항목. */
export type RawCustomScript = z.infer<typeof rawCustomScriptSchema>;

/** Parsed raw trigger script entry. 파싱된 원시 트리거 스크립트 항목. */
export type RawTriggerScript = z.infer<typeof rawTriggerScriptSchema>;

/** Parsed raw Risu module entry. 파싱된 원시 Risu 모듈 항목. */
export type RawRisuModule = z.infer<typeof rawRisuModuleSchema>;

/** Parsed raw external lorebook entry. 파싱된 원시 외부 로어북 항목. */
export type RawExternalLorebookEntry = z.infer<
  typeof rawExternalLorebookEntrySchema
>;

function firstNonEmptyString(...values: (string | undefined)[]): string {
  for (const value of values) {
    if (value) return value;
  }
  return "";
}

function parseTriggerType(value: string | undefined): triggerscript["type"] {
  switch (value) {
    case "start":
    case "manual":
    case "output":
    case "input":
    case "display":
    case "request":
      return value;
    default:
      return "manual";
  }
}

function parseLoreMode(value: string | undefined): loreBook["mode"] {
  switch (value) {
    case "multiple":
    case "constant":
    case "normal":
    case "child":
    case "folder":
      return value;
    default:
      return "normal";
  }
}

function applyOptionalLoreBookNestedFields(
  entry: loreBook,
  obj: RawLoreBook,
): void {
  if (obj.extentions?.risu_case_sensitive !== undefined) {
    entry.extentions = {
      risu_case_sensitive: obj.extentions.risu_case_sensitive,
    };
  }
  if (obj.loreCache?.key !== undefined && obj.loreCache.data !== undefined) {
    entry.loreCache = { key: obj.loreCache.key, data: obj.loreCache.data };
  }
}

function applyOptionalLoreBookFields(
  entry: loreBook,
  obj: RawLoreBook,
): void {
  applyOptionalLoreBookNestedFields(entry, obj);
  if (obj.activationPercent !== undefined) {
    entry.activationPercent = obj.activationPercent;
  }
  if (obj.useRegex !== undefined) entry.useRegex = obj.useRegex;
  if (obj.bookVersion !== undefined) entry.bookVersion = obj.bookVersion;
  if (obj.id !== undefined) entry.id = obj.id;
  if (obj.folder !== undefined) entry.folder = obj.folder;
}

/**
 * Normalizes a parsed raw lorebook entry into a domain `loreBook`.
 * 파싱된 원시 로어북 항목을 도메인 `loreBook`으로 정규화한다.
 *
 * @param obj - Parsed raw lorebook entry. 파싱된 원시 로어북 항목.
 * @returns Normalized lorebook entry. 정규화된 로어북 항목.
 */
export function normalizeLoreBook(obj: RawLoreBook): loreBook {
  const entry: loreBook = {
    key: obj.key ?? "",
    secondkey: obj.secondkey ?? "",
    insertorder: obj.insertorder ?? 0,
    comment: obj.comment ?? "",
    content: obj.content ?? "",
    mode: parseLoreMode(obj.mode),
    alwaysActive: obj.alwaysActive ?? false,
    selective: obj.selective ?? false,
  };
  applyOptionalLoreBookFields(entry, obj);
  return entry;
}

/**
 * Normalizes a parsed raw custom script into a domain `customscript`.
 * 파싱된 원시 커스텀 스크립트를 도메인 `customscript`로 정규화한다.
 *
 * @param obj - Parsed raw custom script. 파싱된 원시 커스텀 스크립트.
 * @returns Normalized custom script. 정규화된 커스텀 스크립트.
 */
export function normalizeCustomScript(obj: RawCustomScript): customscript {
  const script: customscript = {
    comment: obj.comment ?? "",
    in: obj.in ?? "",
    out: obj.out ?? "",
    type: obj.type ?? "editdisplay",
  };
  if (obj.flag !== undefined) script.flag = obj.flag;
  if (obj.ableFlag !== undefined) script.ableFlag = obj.ableFlag;
  return script;
}

function applyOptionalTriggerFields(
  trigger: triggerscript,
  obj: RawTriggerScript,
): void {
  if (obj.lowLevelAccess !== undefined) {
    trigger.lowLevelAccess = obj.lowLevelAccess;
  }
  if (obj.subModel !== undefined) trigger.subModel = obj.subModel;
  if (obj.sourceModuleId !== undefined) {
    trigger.sourceModuleId = obj.sourceModuleId;
  }
  if (obj.sandboxOwnerModuleIds !== undefined) {
    trigger.sandboxOwnerModuleIds = obj.sandboxOwnerModuleIds;
  }
  if (obj.sandboxGroupId !== undefined) {
    trigger.sandboxGroupId = obj.sandboxGroupId;
  }
  if (obj.sandboxGroupName !== undefined) {
    trigger.sandboxGroupName = obj.sandboxGroupName;
  }
  if (obj.sandboxInstanceId !== undefined) {
    trigger.sandboxInstanceId = obj.sandboxInstanceId;
  }
  if (obj.sandboxModuleIds !== undefined) {
    trigger.sandboxModuleIds = obj.sandboxModuleIds;
  }
}

function normalizeTriggerScript(obj: RawTriggerScript): triggerscript {
  const trigger: triggerscript = {
    comment: obj.comment ?? "",
    type: parseTriggerType(obj.type),
    conditions: obj.conditions ?? [],
    effect: obj.effect ?? [],
  };
  applyOptionalTriggerFields(trigger, obj);
  return trigger;
}

function parseRawTriggerEntry(
  value: string | RawTriggerScript,
): triggerscript | null {
  if (typeof value !== "string") return normalizeTriggerScript(value);
  try {
    const parsed = rawTriggerScriptSchema.safeParse(JSON.parse(value));
    return parsed.success ? normalizeTriggerScript(parsed.data) : null;
  } catch {
    return null;
  }
}

function normalizeModuleRequestRule(
  obj: z.infer<typeof rawModuleRequestRuleSchema>,
): ModuleRequestRule {
  const rule: ModuleRequestRule = { enabled: obj.enabled, phrases: obj.phrases };
  if (obj.sourceModuleId !== undefined) {
    rule.sourceModuleId = obj.sourceModuleId;
  }
  if (obj.role !== undefined) rule.role = obj.role;
  if (obj.lastMessages !== undefined) rule.lastMessages = obj.lastMessages;
  if (obj.matchMode !== undefined) rule.matchMode = obj.matchMode;
  return rule;
}

function assignOptionalModuleCollections(
  module: RisuModule,
  obj: RawRisuModule,
): void {
  if (obj.lorebook) {
    module.lorebook = obj.lorebook.map(normalizeLoreBook);
  }
  if (obj.regex) {
    module.regex = obj.regex.map(normalizeCustomScript);
  }
  if (obj.trigger) {
    const triggers: triggerscript[] = [];
    for (const item of obj.trigger) {
      const trigger = parseRawTriggerEntry(item);
      if (trigger) triggers.push(trigger);
    }
    module.trigger = triggers;
  }
  if (obj.assets) module.assets = obj.assets;
  if (obj.mcp) module.mcp = { url: obj.mcp.url };
  if (obj.subModelRequestRules) {
    module.subModelRequestRules = obj.subModelRequestRules.map(
      normalizeModuleRequestRule,
    );
  }
}

function assignOptionalModuleMetadata(
  module: RisuModule,
  obj: RawRisuModule,
): void {
  if (obj.cjs !== undefined) module.cjs = obj.cjs;
  if (obj.lowLevelAccess !== undefined) {
    module.lowLevelAccess = obj.lowLevelAccess;
  }
  if (obj.hideIcon !== undefined) module.hideIcon = obj.hideIcon;
  if (obj.backgroundEmbedding !== undefined) {
    module.backgroundEmbedding = obj.backgroundEmbedding;
  }
  if (obj.namespace !== undefined) module.namespace = obj.namespace;
  if (obj.customModuleToggle !== undefined) {
    module.customModuleToggle = obj.customModuleToggle;
  }
  if (obj.icon !== undefined) module.icon = obj.icon;
  if (obj.folderId !== undefined) module.folderId = obj.folderId;
  if (obj.subModel !== undefined) module.subModel = obj.subModel;
}

/**
 * Normalizes a parsed raw Risu module into a domain `RisuModule`.
 * 파싱된 원시 Risu 모듈을 도메인 `RisuModule`로 정규화한다.
 *
 * @param obj - Parsed raw module. 파싱된 원시 모듈.
 * @returns Normalized Risu module. 정규화된 Risu 모듈.
 */
export function normalizeRisuModule(obj: RawRisuModule): RisuModule {
  const module: RisuModule = {
    name: obj.name,
    description: obj.description ?? "",
    id: obj.id,
  };
  assignOptionalModuleCollections(module, obj);
  assignOptionalModuleMetadata(module, obj);
  return module;
}

function firstJoinedKeys(
  keyArray: string[] | undefined,
  keysArray: string[] | undefined,
  keywordsArray: string[] | undefined,
): string {
  if (keyArray !== undefined) return keyArray.join(", ");
  if (keysArray !== undefined) return keysArray.join(", ");
  if (keywordsArray !== undefined) return keywordsArray.join(", ");
  return "";
}

function convertExternalLorebookEntry(obj: RawExternalLorebookEntry): loreBook {
  const insertorder =
    obj.order ?? obj.priority ?? obj.contextConfig?.budgetPriority ?? 0;
  const comment = firstNonEmptyString(obj.comment, obj.name, obj.displayName);
  const content = firstNonEmptyString(obj.content, obj.entry, obj.text);
  return {
    key: firstJoinedKeys(obj.key, obj.keys, obj.keywords),
    insertorder,
    comment,
    content,
    mode: "normal",
    alwaysActive: obj.constant ?? obj.forceActivation ?? false,
    secondkey: obj.secondary_keys ? obj.secondary_keys.join(", ") : "",
    selective: obj.selective ?? false,
  };
}

/**
 * Converts a parsed map of external lorebook entries into domain `loreBook[]`.
 * 파싱된 외부 로어북 항목 맵을 도메인 `loreBook[]`로 변환한다.
 *
 * @param entries - Parsed external lorebook entry map. 파싱된 외부 로어북 항목 맵.
 * @returns Converted lorebook entries. 변환된 로어북 항목 목록.
 */
export function convertExternalLorebookEntries(
  entries: Record<string, RawExternalLorebookEntry>,
): loreBook[] {
  const lore: loreBook[] = [];
  for (const [key, entry] of Object.entries(entries)) {
    if (BLOCKED_OBJECT_KEYS.has(key)) continue;
    lore.push(convertExternalLorebookEntry(entry));
  }
  return lore;
}
