import type { loreBook } from "@risuai/protocol/domain/database.ts";
import type { triggerEffectV2 } from "../../../../shared/protocol/domain/triggers.ts";
import type { EffectHandlerEntry } from "./triggerEffectTypes";
import type { TriggerRuntime } from "./triggerRuntime";
import { getArrayItem, optionalString } from "./triggerJson";

type EffectLike = Parameters<EffectHandlerEntry[1]>[2];

function getLoreEntryAt(lore: loreBook[], index: number): loreBook | null {
  if (Number.isNaN(index) || index < 0 || index >= lore.length) return null;
  return getArrayItem(lore, index) ?? null;
}

function handleModifyLorebook(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2ModifyLorebook") return;
  const lore = runtime.ensureGlobalLore();
  const target = runtime.resolveValue(effect.target, effect.targetType);
  const value = runtime.resolveValue(effect.value, effect.valueType);
  const index = lore.findIndex((item) => item.comment === target);
  if (index !== -1) {
    const entry = getArrayItem(lore, index);
    if (entry) entry.content = value;
  }
  runtime.persistGlobalLore();
}

function handleGetLorebook(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2GetLorebook") return;
  const lore = runtime.ensureGlobalLore();
  const target = runtime.resolveValue(effect.target, effect.targetType);
  const index = lore.findIndex((item) => item.comment === target);
  const entry = index === -1 ? undefined : getArrayItem(lore, index);
  runtime.setVarText(effect.outputVar, entry ? entry.content : "null");
}

function handleGetLorebookCount(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2GetLorebookCount") return;
  const lore = runtime.ensureGlobalLore();
  runtime.setVarText(effect.outputVar, lore.length.toString());
}

function handleGetLorebookEntry(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2GetLorebookEntry") return;
  const lore = runtime.ensureGlobalLore();
  let index = runtime.resolveNumber(effect.index, effect.indexType);
  if (Number.isNaN(index)) index = 0;
  const entry = getArrayItem(lore, index);
  runtime.setVarText(effect.outputVar, entry?.content ?? "null");
}

function handleSetLorebookActivation(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2SetLorebookActivation") return;
  const lore = runtime.ensureGlobalLore();
  const index = runtime.resolveNumber(effect.index, effect.indexType);
  const entry = getLoreEntryAt(lore, index);
  if (entry) entry.alwaysActive = effect.value;
  runtime.persistGlobalLore();
}

function handleGetLorebookIndexViaName(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2GetLorebookIndexViaName") return;
  const lore = runtime.ensureGlobalLore();
  const name = runtime.resolveValue(effect.name, effect.nameType);
  const index = lore.findIndex((item) => item.comment === name);
  runtime.setVarText(effect.outputVar, index.toString());
}

function handleGetAllLorebooks(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2GetAllLorebooks") return;
  const lore = runtime.ensureGlobalLore();
  const allPrompts: string[] = [];
  for (let i = 0; i < lore.length; i++) {
    const entry = getArrayItem(lore, i);
    if (!entry) continue;
    const content = optionalString(entry.content);
    if (content !== undefined) allPrompts.push(content);
  }
  runtime.setVarText(effect.outputVar, JSON.stringify(allPrompts));
}

function handleGetLorebookByName(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2GetLorebookByName") return;
  const lore = runtime.ensureGlobalLore();
  const name = runtime.resolveValue(effect.name, effect.nameType);
  const regex = new RegExp(name, "i");
  const matchingIndices: number[] = [];
  for (let i = 0; i < lore.length; i++) {
    const entry = getArrayItem(lore, i);
    if (!entry) continue;
    const comment = optionalString(entry.comment);
    if (comment !== undefined && regex.test(comment)) matchingIndices.push(i);
  }
  runtime.setVarText(effect.outputVar, JSON.stringify(matchingIndices));
}

function handleGetLorebookByIndex(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2GetLorebookByIndex") return;
  const lore = runtime.ensureGlobalLore();
  const index = runtime.resolveNumber(effect.index, effect.indexType);
  const entry = getLoreEntryAt(lore, index);
  const content = entry ? optionalString(entry.content) : undefined;
  runtime.setVarText(effect.outputVar, content ?? "null");
}

function handleCreateLorebook(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2CreateLorebook") return;
  const lore = runtime.ensureGlobalLore();
  const name = runtime.resolveValue(effect.name, effect.nameType);
  const key = runtime.resolveValue(effect.key, effect.keyType);
  const content = runtime.resolveValue(effect.content, effect.contentType);
  const insertOrder = runtime.resolveNumber(
    effect.insertOrder,
    effect.insertOrderType,
  );
  lore.push({
    key,
    comment: name,
    content,
    mode: "normal",
    insertorder: Number.isNaN(insertOrder) ? 100 : insertOrder,
    alwaysActive: false,
    secondkey: "",
    selective: false,
  });
  runtime.persistGlobalLore();
}

function updateLoreEntry(
  runtime: TriggerRuntime,
  effect: Extract<triggerEffectV2, { type: "v2ModifyLorebookByIndex" }>,
  entry: loreBook,
): void {
  const name = runtime
    .resolveValue(effect.name, effect.nameType)
    .replace(/{{slot}}/g, entry.comment || "");
  entry.comment = name;
  const key = runtime
    .resolveValue(effect.key, effect.keyType)
    .replace(/{{slot}}/g, entry.key || "");
  entry.key = key;
  const content = runtime
    .resolveValue(effect.content, effect.contentType)
    .replace(/{{slot}}/g, entry.content || "");
  entry.content = content;
  const insertOrder = runtime
    .resolveValue(effect.insertOrder, effect.insertOrderType)
    .replace(/{{slot}}/g, (entry.insertorder || 100).toString());
  const insertOrderNum = Number(insertOrder);
  if (!Number.isNaN(insertOrderNum)) entry.insertorder = insertOrderNum;
}

function handleModifyLorebookByIndex(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2ModifyLorebookByIndex") return;
  const lore = runtime.ensureGlobalLore();
  const index = runtime.resolveNumber(effect.index, effect.indexType);
  const entry = getLoreEntryAt(lore, index);
  if (!entry) return;
  updateLoreEntry(runtime, effect, entry);
  runtime.persistGlobalLore();
}

function handleDeleteLorebookByIndex(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2DeleteLorebookByIndex") return;
  const lore = runtime.ensureGlobalLore();
  const index = runtime.resolveNumber(effect.index, effect.indexType);
  const entry = getLoreEntryAt(lore, index);
  if (!entry) return;
  lore.splice(index, 1);
  runtime.persistGlobalLore();
}

function handleGetLorebookCountNew(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2GetLorebookCountNew") return;
  const lore = runtime.ensureGlobalLore();
  runtime.setVarText(effect.outputVar, lore.length.toString());
}

function handleSetLorebookAlwaysActive(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2SetLorebookAlwaysActive") return;
  const lore = runtime.ensureGlobalLore();
  const index = runtime.resolveNumber(effect.index, effect.indexType);
  const entry = getLoreEntryAt(lore, index);
  if (!entry) return;
  entry.alwaysActive = effect.value;
  runtime.persistGlobalLore();
}

export const v2LoreEffectHandlers: readonly EffectHandlerEntry[] = [
  ["v2ModifyLorebook", (r, _t, e) => handleModifyLorebook(r, e)],
  ["v2GetLorebook", (r, _t, e) => handleGetLorebook(r, e)],
  ["v2GetLorebookCount", (r, _t, e) => handleGetLorebookCount(r, e)],
  ["v2GetLorebookEntry", (r, _t, e) => handleGetLorebookEntry(r, e)],
  ["v2SetLorebookActivation", (r, _t, e) => handleSetLorebookActivation(r, e)],
  [
    "v2GetLorebookIndexViaName",
    (r, _t, e) => handleGetLorebookIndexViaName(r, e),
  ],
  ["v2GetAllLorebooks", (r, _t, e) => handleGetAllLorebooks(r, e)],
  ["v2GetLorebookByName", (r, _t, e) => handleGetLorebookByName(r, e)],
  ["v2GetLorebookByIndex", (r, _t, e) => handleGetLorebookByIndex(r, e)],
  ["v2CreateLorebook", (r, _t, e) => handleCreateLorebook(r, e)],
  [
    "v2ModifyLorebookByIndex",
    (r, _t, e) => handleModifyLorebookByIndex(r, e),
  ],
  [
    "v2DeleteLorebookByIndex",
    (r, _t, e) => handleDeleteLorebookByIndex(r, e),
  ],
  ["v2GetLorebookCountNew", (r, _t, e) => handleGetLorebookCountNew(r, e)],
  [
    "v2SetLorebookAlwaysActive",
    (r, _t, e) => handleSetLorebookAlwaysActive(r, e),
  ],
];
