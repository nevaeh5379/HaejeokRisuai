import { z } from "zod";
import {
  triggerConditionSchema,
  triggerEffectSchema,
} from "../../character/cards/importTriggerSchema";
import type { AuthorNote } from "@risuai/protocol/domain/authorNote.ts";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import { NoteSource } from "../../chat/authorNote";
import { getCachedAuthorNote } from "../../storage/sql/character/authorNoteCache.svelte";
import { activeSelection } from "../../storage/sql/activeSelection.svelte";
import { getSqlStorage } from "../../storage/sql/sqlStorageFactory";
import { displayController } from "../../chatRender";
import { countTokenTexts } from "../../tokenizer/tokenizer";
import { parseKeyValue } from "../../util/util";
import { safeStructuredClone } from "../../util/polyfill";
import {
  getModuleTriggers,
  resolveModuleTriggersFromModules,
} from "../modules/modules";
import type { RisuModule } from "../../../../shared/protocol/domain/modules.ts";
import type { ChatVarTarget } from "../../parser/chatVar.svelte";
import type {
  additonalSysPrompt,
  triggerEffect,
  triggerMode,
  triggerscript,
} from "../../../../shared/protocol/domain/triggers.ts";
import {
  displayAllowList,
  requestAllowList,
} from "./triggerAllowLists";
import { shouldRunTrigger } from "./triggerConditions";
import { getEffectHandler } from "./triggerEffectRegistry";
import {
  getEffectAt,
  type EffectLoopState,
} from "./triggerEffectTypes";
import {
  TriggerRuntime,
  type TriggerCharacter,
  type TriggerChat,
  type TriggerResult,
  type TriggerRunArg,
} from "./triggerRuntime";
import { optionalString } from "./triggerJson";
import type { ScriptParserContext } from "./scriptExecution";

type TriggerStorage = Awaited<ReturnType<typeof getSqlStorage>>;

type TriggerArg = {
  chat: TriggerChat;
  target?: ChatExecutionTarget;
  parserContext?: ScriptParserContext;
  recursiveCount?: number;
  additonalSysPrompt?: additonalSysPrompt;
  stopSending?: boolean;
  manualName?: string;
  triggerId?: string;
  displayMode?: boolean;
  displayData?: string;
  tempVars?: Record<string, string>;
  preloadedModules?: RisuModule[];
};

const triggerScriptSchema = z.object({
  comment: z.string(),
  type: z.enum(["start", "manual", "output", "input", "display", "request"]),
  conditions: z.array(triggerConditionSchema),
  effect: z.array(triggerEffectSchema),
  lowLevelAccess: z.boolean().optional().catch(undefined),
  subModel: z.string().optional().catch(undefined),
  sourceModuleId: z.string().optional().catch(undefined),
  sandboxGroupId: z.string().optional().catch(undefined),
  sandboxGroupName: z.string().optional().catch(undefined),
  sandboxInstanceId: z.string().optional().catch(undefined),
  sandboxOwnerModuleIds: z.array(z.string()).optional().catch(undefined),
  sandboxModuleIds: z.array(z.string()).optional().catch(undefined),
});

type ParsedTriggerScript = z.infer<typeof triggerScriptSchema>;

/**
 * Copies defined optional metadata fields from a parsed trigger script.
 * 파싱된 트리거 스크립트에서 정의된 선택적 메타데이터 필드를 복사합니다.
 */
function applyTriggerStringMetadata(
  parsed: ParsedTriggerScript,
  trigger: triggerscript,
): void {
  if (parsed.lowLevelAccess !== undefined) {
    trigger.lowLevelAccess = parsed.lowLevelAccess;
  }
  if (parsed.subModel !== undefined) trigger.subModel = parsed.subModel;
  if (parsed.sourceModuleId !== undefined) {
    trigger.sourceModuleId = parsed.sourceModuleId;
  }
  if (parsed.sandboxGroupId !== undefined) {
    trigger.sandboxGroupId = parsed.sandboxGroupId;
  }
  if (parsed.sandboxGroupName !== undefined) {
    trigger.sandboxGroupName = parsed.sandboxGroupName;
  }
  if (parsed.sandboxInstanceId !== undefined) {
    trigger.sandboxInstanceId = parsed.sandboxInstanceId;
  }
}

/**
 * Copies defined sandbox module ID arrays from a parsed trigger script.
 * 파싱된 트리거 스크립트에서 정의된 샌드박스 모듈 ID 배열을 복사합니다.
 */
function applyTriggerSandboxMetadata(
  parsed: ParsedTriggerScript,
  trigger: triggerscript,
): void {
  if (parsed.sandboxOwnerModuleIds !== undefined) {
    trigger.sandboxOwnerModuleIds = parsed.sandboxOwnerModuleIds;
  }
  if (parsed.sandboxModuleIds !== undefined) {
    trigger.sandboxModuleIds = parsed.sandboxModuleIds;
  }
}

function parseTriggerScriptUnknown(value: unknown): triggerscript | null {
  const result = triggerScriptSchema.safeParse(value);
  if (!result.success) return null;
  const parsed = result.data;
  const trigger: triggerscript = {
    comment: parsed.comment,
    type: parsed.type,
    conditions: parsed.conditions,
    effect: parsed.effect,
  };
  applyTriggerStringMetadata(parsed, trigger);
  applyTriggerSandboxMetadata(parsed, trigger);
  return trigger;
}

function collectCharacterTriggers(
  char: TriggerCharacter,
  lowLevelAccess: boolean,
): triggerscript[] {
  const result: triggerscript[] = [];
  for (const raw of char.triggerscript) {
    let value: unknown = raw;
    if (typeof value === "string") {
      try {
        const parsed: unknown = JSON.parse(value);
        value = parsed;
      } catch {
        continue;
      }
    }
    const trigger = parseTriggerScriptUnknown(value);
    if (trigger) {
      result.push({ ...trigger, lowLevelAccess });
    }
  }
  return result;
}

async function loadSelectedChatModules(
  sql: TriggerStorage,
  selectedChatId: string | undefined,
): Promise<Pick<ChatFields, "modules" | "bindedPersona"> | undefined> {
  if (!selectedChatId) return undefined;
  try {
    return await sql.chat.read(selectedChatId, "modules", "bindedPersona");
  } catch {
    return undefined;
  }
}

function resolveTargetBase(
  char: TriggerCharacter,
  arg: TriggerRunArg,
  selectedChaId: string | undefined,
  selectedChatId: string | undefined,
): ChatVarTarget | undefined {
  if (arg.target) return arg.target;
  if (char.chaId && arg.chat.id) {
    return { characterId: char.chaId, chatId: arg.chat.id };
  }
  if (selectedChaId && selectedChatId) {
    return { characterId: selectedChaId, chatId: selectedChatId };
  }
  return undefined;
}

async function loadTargetCharacter(
  sql: TriggerStorage,
  target: ChatVarTarget | undefined,
  selectedChaId: string | undefined,
): Promise<Pick<CharacterFields, "modules"> | undefined> {
  if (!target || selectedChaId !== target.characterId) return undefined;
  try {
    return await sql.character.read(selectedChaId, "modules");
  } catch {
    return undefined;
  }
}

async function loadAllTriggers(
  char: TriggerCharacter,
  targetCharacter: Pick<CharacterFields, "modules"> | undefined,
  selectedChatModules: Pick<ChatFields, "modules" | "bindedPersona"> | undefined,
  preloadedModules?: RisuModule[],
): Promise<triggerscript[]> {
  const moduleRoom = targetCharacter ?? char;
  const characterTriggers = collectCharacterTriggers(
    char,
    char.lowLevelAccess ?? false,
  );
  const moduleTriggers =
    preloadedModules !== undefined
      ? await resolveModuleTriggersFromModules(preloadedModules, undefined)
      : await getModuleTriggers(moduleRoom, undefined, selectedChatModules);
  return characterTriggers.concat(moduleTriggers);
}

async function loadPresetTemplateVariables(
  sql: TriggerStorage,
): Promise<string> {
  const activePresetHandle = await sql.preset.active.get();
  let targetPresetId: string | null = null;
  if (activePresetHandle) targetPresetId = activePresetHandle.id;
  else {
    const list = await sql.preset.list({ offset: 0, limit: 1 });
    const first = list.at(0);
    if (first) targetPresetId = first.id;
  }
  if (!targetPresetId) return "";
  const fields = await sql.preset.read(
    targetPresetId,
    "templateDefaultVariables",
  );
  return optionalString(fields.templateDefaultVariables) ?? "";
}

function updateIndent(effect: triggerEffect, runtime: TriggerRuntime): void {
  if (!("indent" in effect)) {
    runtime.currentIndent = 0;
    return;
  }
  if (effect.indent >= 0) runtime.currentIndent = effect.indent;
}

function isAllowedEffect(mode: triggerMode, type: string): boolean {
  if (mode === "display") return displayAllowList.includes(type);
  if (mode === "request") return requestAllowList.includes(type);
  return true;
}

async function runEffectAt(
  runtime: TriggerRuntime,
  trigger: triggerscript,
  loop: EffectLoopState,
): Promise<void> {
  const effect = getEffectAt(loop.effects, loop.index);
  if (!effect) return;
  if (!isAllowedEffect(runtime.mode, effect.type)) return;
  updateIndent(effect, runtime);
  const handler = getEffectHandler(effect.type);
  if (handler) await handler(runtime, trigger, effect, loop);
}

async function runTriggerEffects(
  runtime: TriggerRuntime,
  trigger: triggerscript,
): Promise<void> {
  const loop: EffectLoopState = {
    effects: trigger.effect,
    index: 0,
    loopTemps: {},
  };
  while (loop.index < loop.effects.length) {
    await runEffectAt(runtime, trigger, loop);
    if (runtime.aborted) return;
    loop.index++;
  }
}

async function executeTriggers(runtime: TriggerRuntime): Promise<void> {
  for (const trigger of runtime.triggers) {
    runtime.currentTriggerAxModel = runtime.enableModuleSubModel
      ? trigger.subModel
      : undefined;
    try {
      if (!shouldRunTrigger(runtime, trigger)) continue;
      await runTriggerEffects(runtime, trigger);
      if (runtime.aborted) return;
    } finally {
      runtime.currentTriggerAxModel = undefined;
    }
  }
}

type RuntimeSetup = {
  char: TriggerCharacter;
  mode: triggerMode;
  arg: TriggerRunArg;
  sql: TriggerStorage;
  triggers: triggerscript[];
  target?: ChatVarTarget;
  chat: TriggerChat;
  defaultVariables: [string, string][];
  enableModuleSubModel: boolean;
};

async function setupRuntime(
  char: TriggerCharacter,
  mode: triggerMode,
  arg: TriggerArg,
): Promise<RuntimeSetup | null> {
  const selectedChaId = activeSelection.chaId ?? undefined;
  const selectedChatId = activeSelection.chatId ?? undefined;
  const sql = await getSqlStorage();
  const selectedChatModules =
    arg.preloadedModules !== undefined
      ? undefined
      : await loadSelectedChatModules(sql, selectedChatId);
  const baseTarget = resolveTargetBase(
    char,
    arg,
    selectedChaId,
    selectedChatId,
  );
  const targetCharacter =
    arg.preloadedModules !== undefined
      ? undefined
      : await loadTargetCharacter(sql, baseTarget, selectedChaId);
  const triggers = await loadAllTriggers(
    char,
    targetCharacter,
    selectedChatModules,
    arg.preloadedModules,
  );
  const enableModuleSubModel =
    (await sql.setting.get("enableModuleSubModel")) ?? false;
  const templateDefaultVariables = await loadPresetTemplateVariables(sql);
  const defaultVariables = parseKeyValue(char.defaultVariables ?? "").concat(
    parseKeyValue(templateDefaultVariables),
  );
  const chat: TriggerChat = arg.displayMode
    ? arg.chat
    : safeStructuredClone(arg.chat);
  if (triggers.length === 0) return null;
  const target = baseTarget
    ? {
        ...baseTarget,
        character: char,
        chat,
        templateDefaultVariables,
      }
    : undefined;
  return {
    char,
    mode,
    arg,
    sql,
    triggers,
    target,
    chat,
    defaultVariables,
    enableModuleSubModel,
  };
}

async function loadAuthorNoteState(
  chat: TriggerChat,
): Promise<{
  noteSource: ReturnType<typeof NoteSource.get>;
  sharedNote: AuthorNote | null;
  authorNoteContent: string;
}> {
  const noteSource = NoteSource.get(chat);
  let sharedNote: AuthorNote | null = null;
  let authorNoteContent = optionalString(chat.note) ?? "";
  if (noteSource.mode === "global") {
    const cached = await getCachedAuthorNote(noteSource.noteId);
    sharedNote = cached.note;
    authorNoteContent = cached.fields?.content ?? "";
  }
  return { noteSource, sharedNote, authorNoteContent };
}

async function createRuntime(
  char: TriggerCharacter,
  mode: triggerMode,
  arg: TriggerArg,
): Promise<TriggerRuntime | null> {
  const setup = await setupRuntime(char, mode, arg);
  if (!setup) return null;
  const noteState = await loadAuthorNoteState(setup.chat);
  const runtime = new TriggerRuntime({
    char: setup.char,
    mode: setup.mode,
    arg: setup.arg,
    sql: setup.sql,
    triggers: setup.triggers,
    target: setup.target,
    chat: setup.chat,
    noteSource: noteState.noteSource,
    sharedNote: noteState.sharedNote,
    authorNoteContent: noteState.authorNoteContent,
    defaultVariables: setup.defaultVariables,
    enableModuleSubModel: setup.enableModuleSubModel,
    runNested: (nestedChar, nestedMode, nestedArg) =>
      runTrigger(nestedChar, nestedMode, nestedArg),
  });
  return runtime;
}

function isNullish(value: unknown): boolean {
  return value === null || value === undefined;
}

async function finalizeRuntime(runtime: TriggerRuntime): Promise<TriggerResult> {
  let calculatedTokens = 0;
  const sysPromptTexts = [
    runtime.additonalSysPrompt.start,
    runtime.additonalSysPrompt.historyend,
    runtime.additonalSysPrompt.promptend,
  ].filter((text) => text.length > 0);
  if (sysPromptTexts.length > 0) {
    const counts = await countTokenTexts(sysPromptTexts);
    for (const count of counts) calculatedTokens += count;
  }
  if (runtime.varChanged) {
    const chatId = activeSelection.chatId;
    if (chatId) {
      void runtime.sql.chat.update(chatId, {
        scriptstate: runtime.chat.scriptstate,
      });
    }
    displayController.reload();
  }
  return runtime.buildResult(calculatedTokens);
}

export async function runTrigger(
  char: CharacterFields | character,
  mode: triggerMode,
  arg: TriggerArg,
): Promise<TriggerResult | null | undefined> {
  if (isNullish(char)) return;
  arg.recursiveCount ??= 0;
  const effectiveChar = arg.displayMode ? char : safeStructuredClone(char);
  const runtime = await createRuntime(effectiveChar, mode, arg);
  if (!runtime) return null;
  await executeTriggers(runtime);
  if (runtime.aborted) return;
  return await finalizeRuntime(runtime);
}
