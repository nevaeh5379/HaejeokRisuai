import { z } from "zod";
import {
  triggerConditionSchema,
  triggerEffectSchema,
} from "../../character/cards/importTriggerSchema";
import type { JsonObject, JsonValue } from "@risuai/protocol/json.ts";
import { parseJsonObject, parseJsonValue } from "@risuai/protocol/jsonValue.ts";
import type { RisuModule } from "@risuai/protocol/domain/modules.ts";
import type { ModuleRequestRule } from "@risuai/protocol/domain/moduleRequestRules.ts";
import type {
  customscript,
  loreBook,
  triggerscript,
} from "@risuai/protocol/domain/database.ts";
import type {
  triggerCondition,
  triggerEffect,
} from "@risuai/protocol/domain/triggers.ts";
import { decodeRPack, encodeRPack } from "../../rpack/rpack_js";

const bytesSchema = z.instanceof(Uint8Array);
const BLOCKED_OBJECT_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

/**
 * Reads a non-blocked own property value from a parsed JSON object.
 * 파싱된 JSON 객체에서 차단되지 않은 자체 속성 값을 읽습니다.
 */
function readOwnJsonValue(
  obj: JsonObject,
  key: string,
): JsonValue | undefined {
  if (BLOCKED_OBJECT_KEYS.has(key) || !Object.hasOwn(obj, key)) {
    return undefined;
  }
  return obj[key];
}

function readString(obj: JsonObject, key: string): string | undefined {
  const value = readOwnJsonValue(obj, key);
  return typeof value === "string" ? value : undefined;
}

function readNumber(obj: JsonObject, key: string): number | undefined {
  const value = readOwnJsonValue(obj, key);
  return typeof value === "number" ? value : undefined;
}

function readBoolean(obj: JsonObject, key: string): boolean | undefined {
  const value = readOwnJsonValue(obj, key);
  return typeof value === "boolean" ? value : undefined;
}

function readStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const result: string[] = [];
  for (const item of value) {
    if (typeof item === "string") result.push(item);
  }
  return result;
}

function firstNonEmptyString(
  ...values: (string | undefined)[]
): string {
  for (const value of values) {
    if (value) return value;
  }
  return "";
}

function parseTriggerType(value: unknown): triggerscript["type"] {
  switch (value) {
    case "start":
      return "start";
    case "manual":
      return "manual";
    case "output":
      return "output";
    case "input":
      return "input";
    case "display":
      return "display";
    case "request":
      return "request";
    default:
      return "manual";
  }
}

function parseConditions(value: unknown): triggerCondition[] {
  if (!Array.isArray(value)) return [];
  const items: triggerCondition[] = [];
  for (const entry of value) {
    const parsed = triggerConditionSchema.safeParse(entry);
    if (parsed.success) items.push(parsed.data);
  }
  return items;
}

function parseEffects(value: unknown): triggerEffect[] {
  if (!Array.isArray(value)) return [];
  const items: triggerEffect[] = [];
  for (const entry of value) {
    const parsed = triggerEffectSchema.safeParse(entry);
    if (parsed.success) items.push(parsed.data);
  }
  return items;
}

function parseLoreMode(value: unknown): loreBook["mode"] {
  switch (value) {
    case "multiple":
      return "multiple";
    case "constant":
      return "constant";
    case "normal":
      return "normal";
    case "child":
      return "child";
    case "folder":
      return "folder";
    default:
      return "normal";
  }
}

function parseLoreBookNestedOptions(
  obj: JsonObject,
  entry: loreBook,
): void {
  const extentions = parseJsonObject(readOwnJsonValue(obj, "extentions"));
  if (extentions) {
    const caseSensitive = readBoolean(extentions, "risu_case_sensitive");
    if (caseSensitive !== undefined) {
      entry.extentions = { risu_case_sensitive: caseSensitive };
    }
  }
  const loreCache = parseJsonObject(readOwnJsonValue(obj, "loreCache"));
  if (loreCache) {
    const key = readString(loreCache, "key");
    const data = readStringArray(readOwnJsonValue(loreCache, "data"));
    if (key !== undefined && data !== undefined) {
      entry.loreCache = { key, data };
    }
  }
}

function parseLoreBookOptions(
  obj: JsonObject,
  entry: loreBook,
): void {
  parseLoreBookNestedOptions(obj, entry);
  const activationPercent = readNumber(obj, "activationPercent");
  if (activationPercent !== undefined) entry.activationPercent = activationPercent;
  const useRegex = readBoolean(obj, "useRegex");
  if (useRegex !== undefined) entry.useRegex = useRegex;
  const bookVersion = readNumber(obj, "bookVersion");
  if (bookVersion !== undefined) entry.bookVersion = bookVersion;
  const id = readString(obj, "id");
  if (id !== undefined) entry.id = id;
  const folder = readString(obj, "folder");
  if (folder !== undefined) entry.folder = folder;
}

function parseLoreBook(value: unknown): loreBook | null {
  const obj = parseJsonObject(value);
  if (!obj) return null;
  const entry: loreBook = {
    key: readString(obj, "key") ?? "",
    secondkey: readString(obj, "secondkey") ?? "",
    insertorder: readNumber(obj, "insertorder") ?? 0,
    comment: readString(obj, "comment") ?? "",
    content: readString(obj, "content") ?? "",
    mode: parseLoreMode(readOwnJsonValue(obj, "mode")),
    alwaysActive: readBoolean(obj, "alwaysActive") ?? false,
    selective: readBoolean(obj, "selective") ?? false,
  };
  parseLoreBookOptions(obj, entry);
  return entry;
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

function parseCustomScript(value: unknown): customscript | null {
  const obj = parseJsonObject(value);
  if (!obj) return null;
  const script: customscript = {
    comment: readString(obj, "comment") ?? "",
    in: readString(obj, "in") ?? "",
    out: readString(obj, "out") ?? "",
    type: readString(obj, "type") ?? "editdisplay",
  };
  const flag = readString(obj, "flag");
  if (flag !== undefined) script.flag = flag;
  const ableFlag = readBoolean(obj, "ableFlag");
  if (ableFlag !== undefined) script.ableFlag = ableFlag;
  return script;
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

function parseTriggerScriptFromObject(
  obj: JsonObject,
): triggerscript {
  const trigger: triggerscript = {
    comment: readString(obj, "comment") ?? "",
    type: parseTriggerType(readOwnJsonValue(obj, "type")),
    conditions: parseConditions(readOwnJsonValue(obj, "conditions")),
    effect: parseEffects(readOwnJsonValue(obj, "effect")),
  };
  const lowLevelAccess = readBoolean(obj, "lowLevelAccess");
  if (lowLevelAccess !== undefined) trigger.lowLevelAccess = lowLevelAccess;
  const subModel = readString(obj, "subModel");
  if (subModel !== undefined) trigger.subModel = subModel;
  const sourceModuleId = readString(obj, "sourceModuleId");
  if (sourceModuleId !== undefined) trigger.sourceModuleId = sourceModuleId;
  const sandboxOwnerModuleIds = readStringArray(
    readOwnJsonValue(obj, "sandboxOwnerModuleIds"),
  );
  if (sandboxOwnerModuleIds !== undefined) {
    trigger.sandboxOwnerModuleIds = sandboxOwnerModuleIds;
  }
  const sandboxGroupId = readString(obj, "sandboxGroupId");
  if (sandboxGroupId !== undefined) trigger.sandboxGroupId = sandboxGroupId;
  const sandboxGroupName = readString(obj, "sandboxGroupName");
  if (sandboxGroupName !== undefined) {
    trigger.sandboxGroupName = sandboxGroupName;
  }
  const sandboxInstanceId = readString(obj, "sandboxInstanceId");
  if (sandboxInstanceId !== undefined) {
    trigger.sandboxInstanceId = sandboxInstanceId;
  }
  const sandboxModuleIds = readStringArray(
    readOwnJsonValue(obj, "sandboxModuleIds"),
  );
  if (sandboxModuleIds !== undefined) trigger.sandboxModuleIds = sandboxModuleIds;
  return trigger;
}

export function parseTriggerScriptValue(
  value: unknown,
): triggerscript | null {
  let source = value;
  if (typeof value === "string") {
    const parsedValue = (() => {
      try {
        const raw: unknown = JSON.parse(value);
        return parseJsonValue(raw);
      } catch {
        return null;
      }
    })();
    if (parsedValue === null) return null;
    source = parsedValue;
  }
  const obj = parseJsonObject(source);
  if (!obj) return null;
  return parseTriggerScriptFromObject(obj);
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

function parseAssets(
  value: unknown,
): [string, string, string][] | undefined {
  const parsed = parseJsonValue(value);
  if (!Array.isArray(parsed)) return undefined;
  const result: [string, string, string][] = [];
  for (const item of parsed) {
    if (!Array.isArray(item)) continue;
    const first = item[0];
    const second = item[1];
    const third = item[2];
    if (
      typeof first === "string" &&
      typeof second === "string" &&
      typeof third === "string"
    ) {
      result.push([first, second, third]);
    }
  }
  return result;
}

function parseRequestRuleRole(
  value: string | undefined,
): ModuleRequestRule["role"] | undefined {
  if (value === "user" || value === "assistant" || value === "system") {
    return value;
  }
  return undefined;
}

function parseRequestRuleMatchMode(
  value: string | undefined,
): ModuleRequestRule["matchMode"] | undefined {
  if (value === "any" || value === "all" || value === "all_request") {
    return value;
  }
  return undefined;
}

function parseModuleRequestRule(value: unknown): ModuleRequestRule | null {
  const obj = parseJsonObject(value);
  if (!obj) return null;
  const enabled = readBoolean(obj, "enabled");
  const phrases = readStringArray(readOwnJsonValue(obj, "phrases"));
  if (enabled === undefined || phrases === undefined) return null;
  const rule: ModuleRequestRule = { enabled, phrases };
  const sourceModuleId = readString(obj, "sourceModuleId");
  if (sourceModuleId !== undefined) rule.sourceModuleId = sourceModuleId;
  const role = parseRequestRuleRole(readString(obj, "role"));
  if (role !== undefined) rule.role = role;
  const lastMessages = readNumber(obj, "lastMessages");
  if (lastMessages !== undefined) rule.lastMessages = lastMessages;
  const matchMode = parseRequestRuleMatchMode(readString(obj, "matchMode"));
  if (matchMode !== undefined) rule.matchMode = matchMode;
  return rule;
}

function parseModuleRequestRules(
  value: unknown,
): ModuleRequestRule[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const result: ModuleRequestRule[] = [];
  for (const item of value) {
    const rule = parseModuleRequestRule(item);
    if (rule) result.push(rule);
  }
  return result;
}

function parseMCPModule(value: unknown): { url: string } | undefined {
  const obj = parseJsonObject(value);
  if (!obj) return undefined;
  const url = readString(obj, "url");
  return url !== undefined ? { url } : undefined;
}

function assignOptionalString(
  target: RisuModule,
  obj: JsonObject,
  key: "cjs" | "backgroundEmbedding" | "namespace" | "customModuleToggle" | "icon" | "folderId" | "subModel",
): void {
  const value = readString(obj, key);
  if (value !== undefined) target[key] = value;
}

function assignOptionalBoolean(
  target: RisuModule,
  obj: JsonObject,
  key: "lowLevelAccess" | "hideIcon",
): void {
  const value = readBoolean(obj, key);
  if (value !== undefined) target[key] = value;
}

function assignOptionalModuleCollections(
  module: RisuModule,
  obj: JsonObject,
): void {
  const lorebook = parseLoreBookArray(readOwnJsonValue(obj, "lorebook"));
  if (lorebook) module.lorebook = lorebook;
  const regex = parseCustomScriptArray(readOwnJsonValue(obj, "regex"));
  if (regex) module.regex = regex;
  const trigger = parseTriggerScriptArray(readOwnJsonValue(obj, "trigger"));
  if (trigger) module.trigger = trigger;
  const assets = parseAssets(readOwnJsonValue(obj, "assets"));
  if (assets) module.assets = assets;
  const mcp = parseMCPModule(readOwnJsonValue(obj, "mcp"));
  if (mcp) module.mcp = mcp;
  const rules = parseModuleRequestRules(
    readOwnJsonValue(obj, "subModelRequestRules"),
  );
  if (rules) module.subModelRequestRules = rules;
}

export function parseRisuModule(value: unknown): RisuModule | null {
  const obj = parseJsonObject(value);
  if (!obj) return null;
  const name = readString(obj, "name");
  const id = readString(obj, "id");
  if (!name || !id) return null;
  const module: RisuModule = {
    name,
    description: readString(obj, "description") ?? "",
    id,
  };

  assignOptionalModuleCollections(module, obj);
  assignOptionalString(module, obj, "cjs");
  assignOptionalBoolean(module, obj, "lowLevelAccess");
  assignOptionalBoolean(module, obj, "hideIcon");
  assignOptionalString(module, obj, "backgroundEmbedding");
  assignOptionalString(module, obj, "namespace");
  assignOptionalString(module, obj, "customModuleToggle");
  assignOptionalString(module, obj, "icon");
  assignOptionalString(module, obj, "folderId");
  assignOptionalString(module, obj, "subModel");
  return module;
}

export function parseJsonObjectValue(value: unknown): JsonObject | null {
  return parseJsonObject(value);
}

export function readJsonString(
  obj: JsonObject,
  key: string,
): string | undefined {
  return readString(obj, key);
}

export function readJsonNumber(
  obj: JsonObject,
  key: string,
): number | undefined {
  return readNumber(obj, key);
}

export function readJsonBoolean(
  obj: JsonObject,
  key: string,
): boolean | undefined {
  return readBoolean(obj, key);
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

function parseExternalLorebookEntry(obj: JsonObject): loreBook {
  const keyArray = readStringArray(readOwnJsonValue(obj, "key"));
  const keysArray = readStringArray(readOwnJsonValue(obj, "keys"));
  const keywordsArray = readStringArray(readOwnJsonValue(obj, "keywords"));
  const secondaryKeys = readStringArray(
    readOwnJsonValue(obj, "secondary_keys"),
  );
  const contextConfig = parseJsonObject(
    readOwnJsonValue(obj, "contextConfig"),
  );
  const budgetPriority = contextConfig
    ? readNumber(contextConfig, "budgetPriority")
    : undefined;
  const insertorder =
    readNumber(obj, "order") ??
    readNumber(obj, "priority") ??
    budgetPriority ??
    0;
  const comment = firstNonEmptyString(
    readString(obj, "comment"),
    readString(obj, "name"),
    readString(obj, "displayName"),
  );
  const content = firstNonEmptyString(
    readString(obj, "content"),
    readString(obj, "entry"),
    readString(obj, "text"),
  );
  return {
    key: firstJoinedKeys(keyArray, keysArray, keywordsArray),
    insertorder,
    comment,
    content,
    mode: "normal",
    alwaysActive:
      readBoolean(obj, "constant") ??
      readBoolean(obj, "forceActivation") ??
      false,
    secondkey: secondaryKeys ? secondaryKeys.join(", ") : "",
    selective: readBoolean(obj, "selective") ?? false,
  };
}

export function convertExternalLorebookValue(
  value: unknown,
): loreBook[] | null {
  const entries = parseJsonObject(value);
  if (!entries) return null;
  const lore: loreBook[] = [];
  for (const [key, entryValue] of Object.entries(entries)) {
    if (BLOCKED_OBJECT_KEYS.has(key)) continue;
    const obj = parseJsonObject(entryValue);
    if (obj) lore.push(parseExternalLorebookEntry(obj));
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
