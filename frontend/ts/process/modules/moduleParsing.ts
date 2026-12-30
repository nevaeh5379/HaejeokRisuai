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
import { decodeRPack, encodeRPack } from "../../rpack/rpack_js";

const bytesSchema = z.instanceof(Uint8Array);
const BLOCKED_OBJECT_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

const stringArraySchema = z.array(z.string());

const rawLoreBookSchema = z.strictObject({
  key: z.string().optional(),
  secondkey: z.string().optional(),
  insertorder: z.number().optional(),
  comment: z.string().optional(),
  content: z.string().optional(),
  mode: z.string().optional(),
  alwaysActive: z.boolean().optional(),
  selective: z.boolean().optional(),
  extentions: z
    .strictObject({
      risu_case_sensitive: z.boolean().optional(),
    })
    .optional(),
  loreCache: z
    .strictObject({
      key: z.string().optional(),
      data: z.unknown().optional(),
    })
    .optional(),
  activationPercent: z.number().optional(),
  useRegex: z.boolean().optional(),
  bookVersion: z.number().optional(),
  id: z.string().optional(),
  folder: z.string().optional(),
});

const rawCustomScriptSchema = z.strictObject({
  comment: z.string().optional(),
  in: z.string().optional(),
  out: z.string().optional(),
  type: z.string().optional(),
  flag: z.string().optional(),
  ableFlag: z.boolean().optional(),
});

const rawTriggerScriptSchema = z.strictObject({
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

const rawModuleRequestRuleSchema = z.strictObject({
  enabled: z.boolean(),
  phrases: stringArraySchema,
  sourceModuleId: z.string().optional(),
  role: z.enum(["user", "assistant", "system"]).optional(),
  lastMessages: z.number().optional(),
  matchMode: z.enum(["any", "all", "all_request"]).optional(),
});

const rawMcpModuleSchema = z.strictObject({
  url: z.string(),
});

const rawAssetTupleSchema = z.tuple([z.string(), z.string(), z.string()]);

const rawRisuModuleSchema = z.strictObject({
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

const rawExternalLorebookEntrySchema = z.strictObject({
  key: z.unknown().optional(),
  keys: z.unknown().optional(),
  keywords: z.unknown().optional(),
  secondary_keys: z.unknown().optional(),
  contextConfig: z
    .strictObject({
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

function readStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const result: string[] = [];
  for (const item of value) {
    if (typeof item === "string") result.push(item);
  }
  return result;
}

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
  obj: z.infer<typeof rawLoreBookSchema>,
): void {
  if (obj.extentions?.risu_case_sensitive !== undefined) {
    entry.extentions = {
      risu_case_sensitive: obj.extentions.risu_case_sensitive,
    };
  }
  if (obj.loreCache?.key !== undefined) {
    const cacheData = readStringArray(obj.loreCache.data);
    if (cacheData !== undefined) {
      entry.loreCache = { key: obj.loreCache.key, data: cacheData };
    }
  }
}

function applyOptionalLoreBookFields(
  entry: loreBook,
  obj: z.infer<typeof rawLoreBookSchema>,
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

function normalizeLoreBook(obj: z.infer<typeof rawLoreBookSchema>): loreBook {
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

function parseLoreBook(value: unknown): loreBook | null {
  const parsed = rawLoreBookSchema.safeParse(value);
  return parsed.success ? normalizeLoreBook(parsed.data) : null;
}

export function parseLoreBookArray(value: unknown): loreBook[] | null {
  if (!Array.isArray(value)) return null;
  const result: loreBook[] = [];
  for (const item of value) {
    const entry = parseLoreBook(item);
    if (entry) result.push(entry);
  }
  return result;
}

function normalizeCustomScript(
  obj: z.infer<typeof rawCustomScriptSchema>,
): customscript {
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

function parseCustomScript(value: unknown): customscript | null {
  const parsed = rawCustomScriptSchema.safeParse(value);
  return parsed.success ? normalizeCustomScript(parsed.data) : null;
}

export function parseCustomScriptArray(
  value: unknown,
): customscript[] | null {
  if (!Array.isArray(value)) return null;
  const result: customscript[] = [];
  for (const item of value) {
    const script = parseCustomScript(item);
    if (script) result.push(script);
  }
  return result;
}

function applyOptionalTriggerFields(
  trigger: triggerscript,
  obj: z.infer<typeof rawTriggerScriptSchema>,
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

function parseTriggerScriptFromRaw(
  obj: z.infer<typeof rawTriggerScriptSchema>,
): triggerscript {
  const trigger: triggerscript = {
    comment: obj.comment ?? "",
    type: parseTriggerType(obj.type),
    conditions: obj.conditions ?? [],
    effect: obj.effect ?? [],
  };
  applyOptionalTriggerFields(trigger, obj);
  return trigger;
}

export function parseTriggerScriptValue(
  value: unknown,
): triggerscript | null {
  let source = value;
  if (typeof value === "string") {
    try {
      source = JSON.parse(value);
    } catch {
      return null;
    }
  }
  const parsed = rawTriggerScriptSchema.safeParse(source);
  if (!parsed.success) return null;
  return parseTriggerScriptFromRaw(parsed.data);
}

export function parseTriggerScriptArray(
  value: unknown,
): triggerscript[] | null {
  if (!Array.isArray(value)) return null;
  const result: triggerscript[] = [];
  for (const item of value) {
    const trigger = parseTriggerScriptValue(item);
    if (trigger) result.push(trigger);
  }
  return result;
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
  obj: z.infer<typeof rawRisuModuleSchema>,
): void {
  if (obj.lorebook) {
    module.lorebook = obj.lorebook.map((item) => normalizeLoreBook(item));
  }
  if (obj.regex) {
    module.regex = obj.regex.map((item) => normalizeCustomScript(item));
  }
  if (obj.trigger) {
    const triggers = parseTriggerScriptArray(obj.trigger);
    if (triggers) module.trigger = triggers;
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
  obj: z.infer<typeof rawRisuModuleSchema>,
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

export function parseRisuModule(value: unknown): RisuModule | null {
  const parsed = rawRisuModuleSchema.safeParse(value);
  if (!parsed.success) return null;
  const obj = parsed.data;
  const module: RisuModule = {
    name: obj.name,
    description: obj.description ?? "",
    id: obj.id,
  };
  assignOptionalModuleCollections(module, obj);
  assignOptionalModuleMetadata(module, obj);
  return module;
}

export function readJsonStringArray(value: unknown): string[] | undefined {
  return readStringArray(value);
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

function parseExternalLorebookEntry(
  obj: z.infer<typeof rawExternalLorebookEntrySchema>,
): loreBook {
  const keyArray = readStringArray(obj.key);
  const keysArray = readStringArray(obj.keys);
  const keywordsArray = readStringArray(obj.keywords);
  const secondaryKeys = readStringArray(obj.secondary_keys);
  const insertorder =
    obj.order ?? obj.priority ?? obj.contextConfig?.budgetPriority ?? 0;
  const comment = firstNonEmptyString(obj.comment, obj.name, obj.displayName);
  const content = firstNonEmptyString(obj.content, obj.entry, obj.text);
  return {
    key: firstJoinedKeys(keyArray, keysArray, keywordsArray),
    insertorder,
    comment,
    content,
    mode: "normal",
    alwaysActive: obj.constant ?? obj.forceActivation ?? false,
    secondkey: secondaryKeys ? secondaryKeys.join(", ") : "",
    selective: obj.selective ?? false,
  };
}

export function convertExternalLorebookValue(
  value: unknown,
): loreBook[] | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const lore: loreBook[] = [];
  for (const [key, entryValue] of Object.entries(value)) {
    if (BLOCKED_OBJECT_KEYS.has(key)) continue;
    const parsed = rawExternalLorebookEntrySchema.safeParse(entryValue);
    if (parsed.success) lore.push(parseExternalLorebookEntry(parsed.data));
  }
  return lore;
}

export async function decodeRPackToBytes(
  data: Uint8Array,
): Promise<Uint8Array> {
  const decoded: unknown = await decodeRPack(data);
  const parsed = bytesSchema.safeParse(decoded);
  if (!parsed.success) throw new Error("Invalid encoded module data");
  return parsed.data;
}

export async function encodeRPackToBytes(
  data: Uint8Array,
): Promise<Uint8Array> {
  const encoded: unknown = await encodeRPack(data);
  const parsed = bytesSchema.safeParse(encoded);
  if (!parsed.success) throw new Error("Invalid encoded module data");
  return parsed.data;
}
