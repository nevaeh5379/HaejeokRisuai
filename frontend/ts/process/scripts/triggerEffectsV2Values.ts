import * as m from "src/paraglide/messages";
import { AuthorNoteError } from "@risuai/protocol/src/authorNotes.ts";
import { getSqlStorage } from "../../storage/sql/sqlStorageFactory";
import { alertToast } from "../../gui/alert";
import type { Message } from "@risuai/protocol/domain/database.ts";
import type { EffectHandlerEntry } from "./triggerEffectTypes";
import type { TriggerRuntime } from "./triggerRuntime";
import {
  getArrayItem,
  getStringItem,
  optionalString,
  parseJsonArrayText,
} from "./triggerJson";

type EffectLike = Parameters<EffectHandlerEntry[1]>[2];

function getMessageData(
  message: Message | undefined,
): string {
  if (!message) return "null";
  return message.data;
}

function handleGetLastMessage(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2GetLastMessage") return;
  const messages = runtime.chat.message;
  const message = getArrayItem(messages, messages.length - 1);
  runtime.setVarText(effect.outputVar, getMessageData(message));
}

function handleGetMessageAtIndex(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2GetMessageAtIndex") return;
  const index = runtime.resolveNumber(effect.index, effect.indexType);
  const message = getArrayItem(runtime.chat.message, index);
  runtime.setVarText(effect.outputVar, getMessageData(message));
}

function handleGetMessageCount(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2GetMessageCount") return;
  runtime.setVarText(effect.outputVar, runtime.chat.message.length.toString());
}

function handleGetLastUserMessage(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2GetLastUserMessage") return;
  const message = runtime.chat.message.findLast((item) => item.role === "user");
  runtime.setVarText(effect.outputVar, getMessageData(message));
}

function handleGetLastCharMessage(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2GetLastCharMessage") return;
  const message = runtime.chat.message.findLast((item) => item.role === "char");
  runtime.setVarText(effect.outputVar, getMessageData(message));
}

function handleGetFirstMessage(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2GetFirstMessage") return;
  const fmIndex = runtime.chat.fmIndex ?? -1;
  const alternate =
    fmIndex === -1
      ? undefined
      : getArrayItem(runtime.char.alternateGreetings, fmIndex);
  runtime.setVarText(
    effect.outputVar,
    alternate ?? runtime.char.firstMessage,
  );
}

function handleRandom(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2Random") return;
  const min = runtime.resolveNumber(effect.min, effect.minType);
  const max = runtime.resolveNumber(effect.max, effect.maxType);
  const output = Math.floor(Math.random() * (max - min + 1) + min);
  runtime.setVarText(effect.outputVar, output.toString());
}

function handleGetCharAt(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2GetCharAt") return;
  const source = runtime.resolveValue(effect.source, effect.sourceType);
  const index = runtime.resolveNumber(effect.index, effect.indexType);
  runtime.setVarText(
    effect.outputVar,
    getStringItem(source, index) ?? "null",
  );
}

function handleGetCharCount(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2GetCharCount") return;
  const source = runtime.resolveValue(effect.source, effect.sourceType);
  runtime.setVarText(effect.outputVar, source.length.toString());
}

function handleToLowerCase(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2ToLowerCase") return;
  const source = runtime.resolveValue(effect.source, effect.sourceType);
  runtime.setVarText(effect.outputVar, source.toLowerCase());
}

function handleToUpperCase(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2ToUpperCase") return;
  const source = runtime.resolveValue(effect.source, effect.sourceType);
  runtime.setVarText(effect.outputVar, source.toUpperCase());
}

function handleSetCharAt(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2SetCharAt") return;
  const source = runtime.resolveValue(effect.source, effect.sourceType);
  const index = runtime.resolveNumber(effect.index, effect.indexType);
  const value = runtime.resolveValue(effect.value, effect.valueType);
  const chars = [...source];
  chars[index] = value;
  runtime.setVarText(effect.outputVar, chars.join(""));
}

function handleJoinArrayVar(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2JoinArrayVar") return;
  const varValue = runtime.resolveValue(effect.var, effect.varType);
  const arr = parseJsonArrayText(varValue);
  if (arr === null) {
    runtime.setVarText(effect.outputVar, "");
    return;
  }
  const delimiter = runtime.resolveValue(
    effect.delimiter,
    effect.delimiterType,
  );
  runtime.setVarText(effect.outputVar, arr.join(delimiter));
}

function splitWithRegex(
  source: string,
  delimiter: string,
): string[] {
  try {
    const regexMatch = delimiter.match(/^\/(.+)\/([gimuy]*)$/);
    if (!regexMatch) return source.split(new RegExp(delimiter));
    const pattern = regexMatch[1];
    const flags = regexMatch[2];
    return source.split(new RegExp(pattern, flags));
  } catch {
    return [source];
  }
}

function handleSplitString(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2SplitString") return;
  const source = runtime.resolveValue(effect.source, effect.sourceType);
  const delimiterType =
    effect.delimiterType === "var" ? "var" : "value";
  const delimiter = runtime.resolveValue(effect.delimiter, delimiterType);
  const result =
    effect.delimiterType === "regex"
      ? splitWithRegex(source, delimiter)
      : source.split(delimiter);
  runtime.setVarText(effect.outputVar, JSON.stringify(result));
}

function handleConcatString(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2ConcatString") return;
  const source1 = runtime.resolveValue(effect.source1, effect.source1Type);
  const source2 = runtime.resolveValue(effect.source2, effect.source2Type);
  runtime.setVarText(effect.outputVar, source1 + source2);
}

function handleGetCharacterDesc(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2GetCharacterDesc") return;
  runtime.setVarText(effect.outputVar, runtime.char.desc);
}

function handleSetCharacterDesc(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2SetCharacterDesc") return;
  const value = runtime.resolveValue(effect.value, effect.valueType);
  runtime.char.desc = value;
  runtime.persistCharacterDescription();
}

async function getActiveOrFirstPersona(runtime: TriggerRuntime) {
  const active = await runtime.sql.persona.active.get();
  if (active) return await active.get();
  const list = await runtime.sql.persona.list(
    { offset: 0, limit: 1 },
    "name",
    "icon",
    "personaPrompt",
    "note",
    "largePortrait",
  );
  return list.at(0);
}

async function handleGetPersonaDesc(
  runtime: TriggerRuntime,
  effect: EffectLike,
): Promise<void> {
  if (effect.type !== "v2GetPersonaDesc") return;
  const activePersona = await getActiveOrFirstPersona(runtime);
  runtime.setVarText(
    effect.outputVar,
    activePersona?.personaPrompt ?? "",
  );
}

async function handleSetPersonaDesc(
  runtime: TriggerRuntime,
  effect: EffectLike,
): Promise<void> {
  if (effect.type !== "v2SetPersonaDesc") return;
  const value = runtime.resolveValue(effect.value, effect.valueType);
  const storage = await getSqlStorage();
  const active = await storage.persona.active.get();
  if (active) await active.update({ personaPrompt: value });
}

function handleGetReplaceGlobalNote(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2GetReplaceGlobalNote") return;
  runtime.setVarText(
    effect.outputVar,
    optionalString(runtime.char.replaceGlobalNote) ?? "",
  );
}

function handleSetReplaceGlobalNote(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2SetReplaceGlobalNote") return;
  const value = runtime.resolveValue(effect.value, effect.valueType);
  runtime.char.replaceGlobalNote = value;
  runtime.persistReplaceGlobalNote();
}

function handleGetAuthorNote(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2GetAuthorNote") return;
  runtime.setVarText(effect.outputVar, runtime.authorNoteContent);
}

async function updateGlobalAuthorNote(
  runtime: TriggerRuntime,
  value: string,
): Promise<void> {
  if (!runtime.arg.displayMode) {
    const storage = await getSqlStorage();
    if (!(await storage.authorNote.scriptWrite.get())) {
      alertToast(m.globalAuthorNote_scriptBlocked());
      return;
    }
    if (!runtime.sharedNote || runtime.sharedNote.id === "__none__") return;
    try {
      await runtime.sharedNote.update({ content: value });
      runtime.authorNoteContent = value;
    } catch (error) {
      if (!(error instanceof AuthorNoteError)) throw error;
      alertToast(m.globalAuthorNote_scriptConflict());
    }
  }
}

async function handleSetAuthorNote(
  runtime: TriggerRuntime,
  effect: EffectLike,
): Promise<void> {
  if (effect.type !== "v2SetAuthorNote") return;
  const value = runtime.resolveValue(effect.value, effect.valueType);
  if (runtime.noteSource.mode === "local") {
    runtime.chat.note = value;
    runtime.authorNoteContent = value;
    if (!runtime.arg.displayMode) runtime.persistTargetAuthorNote(value);
    return;
  }
  await updateGlobalAuthorNote(runtime, value);
}

export const v2ValueEffectHandlers: readonly EffectHandlerEntry[] = [
  ["v2GetLastMessage", (r, _t, e) => handleGetLastMessage(r, e)],
  ["v2GetMessageAtIndex", (r, _t, e) => handleGetMessageAtIndex(r, e)],
  ["v2GetMessageCount", (r, _t, e) => handleGetMessageCount(r, e)],
  ["v2GetLastUserMessage", (r, _t, e) => handleGetLastUserMessage(r, e)],
  ["v2GetLastCharMessage", (r, _t, e) => handleGetLastCharMessage(r, e)],
  ["v2GetFirstMessage", (r, _t, e) => handleGetFirstMessage(r, e)],
  ["v2Random", (r, _t, e) => handleRandom(r, e)],
  ["v2GetCharAt", (r, _t, e) => handleGetCharAt(r, e)],
  ["v2GetCharCount", (r, _t, e) => handleGetCharCount(r, e)],
  ["v2ToLowerCase", (r, _t, e) => handleToLowerCase(r, e)],
  ["v2ToUpperCase", (r, _t, e) => handleToUpperCase(r, e)],
  ["v2SetCharAt", (r, _t, e) => handleSetCharAt(r, e)],
  ["v2JoinArrayVar", (r, _t, e) => handleJoinArrayVar(r, e)],
  ["v2SplitString", (r, _t, e) => handleSplitString(r, e)],
  ["v2ConcatString", (r, _t, e) => handleConcatString(r, e)],
  ["v2GetCharacterDesc", (r, _t, e) => handleGetCharacterDesc(r, e)],
  ["v2SetCharacterDesc", (r, _t, e) => handleSetCharacterDesc(r, e)],
  ["v2GetPersonaDesc", (r, _t, e) => handleGetPersonaDesc(r, e)],
  ["v2SetPersonaDesc", (r, _t, e) => handleSetPersonaDesc(r, e)],
  ["v2GetReplaceGlobalNote", (r, _t, e) => handleGetReplaceGlobalNote(r, e)],
  ["v2SetReplaceGlobalNote", (r, _t, e) => handleSetReplaceGlobalNote(r, e)],
  ["v2GetAuthorNote", (r, _t, e) => handleGetAuthorNote(r, e)],
  ["v2SetAuthorNote", (r, _t, e) => handleSetAuthorNote(r, e)],
];
