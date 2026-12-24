import { z } from "zod";
import type { OpenAIChat } from "@risuai/chat-core/types.ts";
import type { triggerscript } from "@risuai/protocol/domain/database.ts";
import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";
import type { RisuModule } from "../../../../shared/protocol/domain/modules.ts";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import type { CharacterRuntimeFields } from "../../character/characterParseFields";
import {
  getModuleTriggers,
  resolveModuleTriggersFromModules,
} from "../modules/modules";
import {
  getActiveChatView,
  loadActiveScriptingCharacter,
} from "./helpers";
import { runScripted } from "./index";
import type { Chat } from "./types";

const nullishOpt = <T extends z.ZodType>(schema: T) =>
  schema
    .nullable()
    .transform((v) => v ?? undefined)
    .optional();

const rawTriggerEffectSchema = z.looseObject({
  type: z.string(),
  code: nullishOpt(z.string()),
});

const rawTriggerSchema = z.looseObject({
  effect: nullishOpt(z.array(rawTriggerEffectSchema)),
  lowLevelAccess: nullishOpt(z.boolean()),
  subModel: nullishOpt(z.string()),
  sourceModuleId: nullishOpt(z.string()),
  sandboxOwnerModuleIds: nullishOpt(z.array(z.string())),
  sandboxGroupId: nullishOpt(z.string()),
  sandboxInstanceId: nullishOpt(z.string()),
  sandboxModuleIds: nullishOpt(z.array(z.string())),
});

const luaStringArraySchema = z
  .union([
    z.array(z.string()),
    z
      .record(z.string(), z.unknown())
      .refine((obj) => Object.keys(obj).length === 0)
      .transform((): string[] => []),
  ])
  .nullable()
  .transform((v) => v ?? undefined)
  .optional();

const luaMultimodalSchema = z.object({
  type: z.enum(["image", "video", "audio", "signature"]),
  base64: z.string(),
  height: z.number().optional(),
  width: z.number().optional(),
});

const luaChatMessageSchema = z.object({
  role: z.enum(["system", "user", "assistant", "function"]),
  content: z.string(),
  memo: nullishOpt(z.string()),
  name: nullishOpt(z.string()),
  removable: nullishOpt(z.boolean()),
  attr: luaStringArraySchema,
  thoughts: luaStringArraySchema,
  multimodals: z
    .union([
      z.array(luaMultimodalSchema),
      z
        .record(z.string(), z.unknown())
        .refine((obj) => Object.keys(obj).length === 0)
        .transform(
          (): Array<z.infer<typeof luaMultimodalSchema>> => [],
        ),
    ])
    .nullable()
    .transform((v) => v ?? undefined)
    .optional(),
  cachePoint: nullishOpt(z.boolean()),
});

const editResultSchema = z.union([
  z.string(),
  z.array(luaChatMessageSchema),
]);

type RunnableTrigger = {
  effect?: Array<{ type?: string; code?: string }>;
  lowLevelAccess?: boolean;
  subModel?: string;
  sourceModuleId?: string;
  sandboxOwnerModuleIds?: string[];
  sandboxGroupId?: string;
  sandboxInstanceId?: string;
  sandboxModuleIds?: string[];
};

type TriggerCharacter = CharacterRuntimeFields;

type TriggerRuntime = {
  chat?: Chat;
  moduleTriggers: triggerscript[];
};

type TriggerInvocation = {
  char: TriggerCharacter;
  chat?: Chat;
  chatTarget?: ChatExecutionTarget;
  meta?: object;
};


/**
 * Applies a validated Lua edit result over the current content.
 * 검증된 Lua 편집 결과를 현재 내용에 적용함.
 *
 * @param current - Current content value. 현재 내용 값.
 * @param result - Raw result returned by Lua. Lua가 반환한 원본 결과.
 * @returns Updated content, or the current content when invalid. 갱신된 내용, 유효하지 않으면 현재 내용.
 */
function applyEditResult(
  current: string | OpenAIChat[],
  result: unknown,
): string | OpenAIChat[] {
  if (result === undefined || result === null) return current;
  if (typeof result === "string") return result;
  const parsed = editResultSchema.safeParse(result);
  return parsed.success ? parsed.data : current;
}

/**
 * Normalizes an edit trigger mode name, returning null for unsupported modes.
 * 편집 트리거 모드 이름을 정규화하며 지원되지 않는 모드는 null을 반환함.
 *
 * @param mode - Raw trigger mode. 원본 트리거 모드.
 * @returns Normalized mode, or null when the trigger should be skipped. 정규화된 모드, 건너뛸 경우 null.
 */
function normalizeEditMode(mode: string): string | null {
  switch (mode) {
    case "editinput":
      return "editInput";
    case "editoutput":
      return "editOutput";
    case "editdisplay":
      return "editDisplay";
    case "editprocess":
      return null;
    default:
      return mode;
  }
}

type CachedRawTriggerPair = {
  lowLevelTrue?: RunnableTrigger | null;
  lowLevelFalse?: RunnableTrigger | null;
};

const rawTriggerObjectCache = new WeakMap<object, CachedRawTriggerPair>();
const rawTriggerStringCache = new Map<string, RunnableTrigger | null>();
const MAX_RAW_TRIGGER_STRING_CACHE = 128;

function parseRawTriggerString(
  raw: string,
  lowLevelAccess: boolean,
): RunnableTrigger | null {
  const cacheKey = `${lowLevelAccess ? "1" : "0"}:${raw}`;
  if (rawTriggerStringCache.has(cacheKey)) {
    return rawTriggerStringCache.get(cacheKey) ?? null;
  }
  let parsed: RunnableTrigger | null = null;
  try {
    const json: unknown = JSON.parse(raw);
    const checked = rawTriggerSchema.safeParse(json);
    if (checked.success) parsed = { ...checked.data, lowLevelAccess };
  } catch {
    parsed = null;
  }
  if (rawTriggerStringCache.size >= MAX_RAW_TRIGGER_STRING_CACHE) {
    const oldest = rawTriggerStringCache.keys().next().value;
    if (oldest !== undefined) rawTriggerStringCache.delete(oldest);
  }
  rawTriggerStringCache.set(cacheKey, parsed);
  return parsed;
}

function parseRawTriggerObject(
  raw: object,
  lowLevelAccess: boolean,
): RunnableTrigger | null {
  const existing = rawTriggerObjectCache.get(raw);
  const cached = lowLevelAccess
    ? existing?.lowLevelTrue
    : existing?.lowLevelFalse;
  if (cached !== undefined) return cached;

  const checked = rawTriggerSchema.safeParse(raw);
  const parsed = checked.success ? { ...checked.data, lowLevelAccess } : null;
  const entry = existing ?? {};
  if (lowLevelAccess) entry.lowLevelTrue = parsed;
  else entry.lowLevelFalse = parsed;
  rawTriggerObjectCache.set(raw, entry);
  return parsed;
}

/**
 * Parses a raw trigger script object from persistence or JSON at the boundary,
 * memoizing parsed entries by object identity or bounded JSON string key.
 * 저장소 또는 JSON의 원본 트리거 스크립트 객체를 경계에서 해석하며,
 * 객체 식별자 또는 상한 JSON 문자열 키로 결과를 메모이제이션함.
 *
 * @param raw - Raw trigger value. 원본 트리거 값.
 * @param lowLevelAccess - Access level to enforce on the parsed trigger. 해석된 트리거에 적용할 접근 수준.
 * @returns Parsed runnable trigger, or null when invalid. 해석된 실행 가능 트리거, 유효하지 않으면 null.
 */
function parseRawTrigger(
  raw: unknown,
  lowLevelAccess: boolean,
): RunnableTrigger | null {
  if (typeof raw === "string") return parseRawTriggerString(raw, lowLevelAccess);
  if (typeof raw === "object" && raw !== null) {
    return parseRawTriggerObject(raw, lowLevelAccess);
  }
  return null;
}

/**
 * Collects parsed raw character triggers plus module triggers.
 * 해석된 원본 캐릭터 트리거와 모듈 트리거를 수집함.
 *
 * @param char - Source character or group. 원본 캐릭터 또는 그룹.
 * @param moduleTriggers - Triggers supplied by active modules. 활성 모듈이 제공한 트리거.
 * @param lowLevelAccess - Access level to enforce on raw triggers. 원본 트리거에 적용할 접근 수준.
 * @returns Triggers in execution order. 실행 순서대로 정렬된 트리거.
 */
function collectTriggers(
  char: TriggerCharacter,
  moduleTriggers: readonly RunnableTrigger[],
  lowLevelAccess: boolean,
): RunnableTrigger[] {
  if (char.type === "group") return [...moduleTriggers];
  const triggers: RunnableTrigger[] = [];
  for (const raw of char.triggerscript) {
    const parsed = parseRawTrigger(raw, lowLevelAccess);
    if (parsed) triggers.push(parsed);
  }
  return triggers.concat(moduleTriggers);
}

/**
 * Loads active chat context and module triggers for a character.
 * 캐릭터에 대한 활성 채팅 컨텍스트와 모듈 트리거를 불러옴.
 *
 * @param char - Character or group being executed. 실행할 캐릭터 또는 그룹.
 * @param chatTarget - Optional explicit chat target. 선택적 명시 채팅 대상.
 * @param onePerModule - Whether module triggers run once per module. 모듈 트리거를 모듈당 한 번 실행할지 여부.
 * @returns Resolved chat and module triggers. 해석된 채팅과 모듈 트리거.
 */
async function loadTriggerRuntime(
  char: TriggerCharacter,
  chatTarget: ChatExecutionTarget | undefined,
  onePerModule: boolean,
): Promise<TriggerRuntime> {
  const targetCharacter =
    !chatTarget || activeSelection.chaId === chatTarget.characterId
      ? await loadActiveScriptingCharacter()
      : undefined;
  const chat =
    !chatTarget || activeSelection.chatId === chatTarget.chatId
      ? await getActiveChatView()
      : undefined;
  const moduleCharacter = "utilityBot" in char ? char : targetCharacter;
  const moduleTriggers = await getModuleTriggers(
    moduleCharacter,
    undefined,
    chat,
    onePerModule ? { onePerModule: true } : undefined,
  );
  return { chat, moduleTriggers };
}

/**
 * Returns the sandbox owner IDs to execute for a trigger.
 * 트리거에 대해 실행할 샌드박스 소유자 ID를 반환함.
 *
 * @param trigger - Trigger being inspected. 검사할 트리거.
 * @returns Sandbox owner IDs, using undefined for the shared environment. 샌드박스 소유자 ID(공유 환경은 undefined).
 */
function getSandboxOwners(
  trigger: RunnableTrigger,
): Array<string | undefined> {
  const owners = trigger.sandboxOwnerModuleIds;
  return owners?.length ? owners : [undefined];
}

/**
 * Returns the first triggerlua code string when present.
 * 존재하는 경우 첫 번째 triggerlua 코드 문자열을 반환함.
 *
 * @param trigger - Trigger to inspect. 검사할 트리거.
 * @returns Lua code, or null when the trigger is not a Lua trigger. Lua 코드, Lua 트리거가 아니면 null.
 */
function getLuaTriggerCode(trigger: RunnableTrigger): string | null {
  const effect = trigger.effect?.[0];
  if (effect?.type !== "triggerlua") return null;
  return effect.code ?? "";
}

/**
 * Builds runScripted arguments for one Lua trigger execution.
 * 단일 Lua 트리거 실행을 위한 runScripted 인자를 생성함.
 *
 * @param invocation - Shared trigger invocation fields. 공유 트리거 실행 필드.
 * @param trigger - Trigger being executed. 실행할 트리거.
 * @param code - Lua code to execute. 실행할 Lua 코드.
 * @param owner - Sandbox owner module ID. 샌드박스 소유 모듈 ID.
 * @returns Arguments passed to runScripted. runScripted에 전달할 인자.
 */
function buildTriggerArg(
  invocation: TriggerInvocation & { mode: string; data: string | OpenAIChat[]; lowLevelAccess: boolean },
  trigger: RunnableTrigger,
  code: string,
  owner: string | undefined,
) {
  return {
    char: invocation.char,
    chat: invocation.chat,
    chatTarget: invocation.chatTarget,
    lowLevelAccess: invocation.lowLevelAccess,
    mode: invocation.mode,
    data: invocation.data,
    meta: invocation.meta,
    subModel: trigger.subModel,
    sourceModuleId: trigger.sourceModuleId,
    sandboxOwnerModuleId: owner,
    sandboxGroupId: trigger.sandboxGroupId,
    sandboxInstanceId: trigger.sandboxInstanceId,
    sandboxModuleIds: trigger.sandboxModuleIds,
    code,
  };
}

/**
 * Checks whether any candidate trigger defines a `triggerlua` effect.
 * 후보 트리거 중 `triggerlua` 효과를 정의한 항목이 있는지 확인한다.
 *
 * @param triggers - Candidate runnable triggers. 후보 실행 가능 트리거 목록.
 * @returns `true` if at least one trigger executes Lua code. Lua 코드를 실행하는 트리거가 하나 이상 있으면 `true`.
 */
function hasLuaTriggerEffect(triggers: readonly RunnableTrigger[]): boolean {
  return triggers.some((trigger) => getLuaTriggerCode(trigger) !== null);
}

/**
 * Parses raw trigger entries from preloaded modules for a zero-SQL Lua prefilter.
 * SQL 조회 없는 Lua 사전 필터링을 위해 사전 로드된 모듈의 원본 트리거를 해석한다.
 *
 * @param modules - Preloaded module list. 사전 로드된 모듈 목록.
 * @returns Parsed runnable triggers from modules. 모듈에서 해석된 실행 가능 트리거 목록.
 */
function collectRawModuleTriggers(
  modules: readonly RisuModule[],
): RunnableTrigger[] {
  const triggers: RunnableTrigger[] = [];
  for (const mod of modules) {
    for (const raw of mod.trigger ?? []) {
      const parsed = parseRawTrigger(raw, mod.lowLevelAccess ?? false);
      if (parsed) triggers.push(parsed);
    }
  }
  return triggers;
}

/**
 * Resolves trigger scripts and chat context for `runLuaEditTrigger`, returning
 * `null` without loading chat/messages when no Lua trigger exists.
 * `runLuaEditTrigger`용 트리거와 채팅 컨텍스트를 해석하며, Lua 트리거가 없으면
 * 채팅·메시지를 로드하지 않고 `null`을 반환한다.
 *
 * @param char - Source character or group. 원본 캐릭터 또는 그룹.
 * @param chatTarget - Optional explicit chat execution target. 선택적 명시 채팅 실행 대상.
 * @param preloadedModules - Optional already-loaded module list. 선택적 사전 로드 모듈 목록.
 * @returns Runtime triggers and chat, or `null` when no Lua trigger applies. 트리거·채팅 컨텍스트 또는 해당 Lua 트리거가 없으면 `null`.
 */
async function loadEditTriggerRuntime(
  char: TriggerCharacter,
  chatTarget: ChatExecutionTarget | undefined,
  preloadedModules: readonly RisuModule[] | undefined,
  readOnlyChat: boolean,
): Promise<{ triggers: RunnableTrigger[]; chat?: Chat } | null> {
  if (preloadedModules !== undefined) {
    const rawCandidates = collectTriggers(
      char,
      collectRawModuleTriggers(preloadedModules),
      false,
    );
    if (!hasLuaTriggerEffect(rawCandidates)) return null;
    const moduleTriggers = await resolveModuleTriggersFromModules(
      [...preloadedModules],
      undefined,
      { onePerModule: true },
    );
    const triggers = collectTriggers(char, moduleTriggers, false);
    if (!hasLuaTriggerEffect(triggers)) return null;
    const chat =
      !chatTarget || activeSelection.chatId === chatTarget.chatId
        ? await getActiveChatView(undefined, { readOnly: readOnlyChat })
        : undefined;
    return { triggers, chat };
  }

  const moduleTriggers = await getModuleTriggers(
    "utilityBot" in char ? char : undefined,
    undefined,
    undefined,
    { onePerModule: true },
  );
  const triggers = collectTriggers(char, moduleTriggers, false);
  if (!hasLuaTriggerEffect(triggers)) return null;
  const chat =
    !chatTarget || activeSelection.chatId === chatTarget.chatId
      ? await getActiveChatView(undefined, { readOnly: readOnlyChat })
      : undefined;
  return { triggers, chat };
}

/**
 * Runs Lua edit triggers (editInput, editOutput, editDisplay, editRequest) for a character and active modules.
 * 캐릭터와 활성 모듈에 대해 Lua 편집 트리거(editInput, editOutput, editDisplay, editRequest)를 실행함.
 */
export async function runLuaEditTrigger(
  char: TriggerCharacter,
  mode: string,
  content: string,
  ...options: [
    meta?: object,
    chatTarget?: ChatExecutionTarget,
    preloadedModules?: readonly RisuModule[],
  ]
): Promise<string>;
export async function runLuaEditTrigger(
  char: TriggerCharacter,
  mode: string,
  content: OpenAIChat[],
  ...options: [
    meta?: object,
    chatTarget?: ChatExecutionTarget,
    preloadedModules?: readonly RisuModule[],
  ]
): Promise<OpenAIChat[]>;
export async function runLuaEditTrigger(
  char: TriggerCharacter,
  mode: string,
  content: string | OpenAIChat[],
  ...options: [
    meta?: object,
    chatTarget?: ChatExecutionTarget,
    preloadedModules?: readonly RisuModule[],
  ]
): Promise<string | OpenAIChat[]> {
  const [meta, chatTarget, preloadedModules] = options;
  const normalizedMode = normalizeEditMode(mode);
  if (normalizedMode === null) return content;

  try {
    let data: string | OpenAIChat[] = content;
    const runtime = await loadEditTriggerRuntime(
      char,
      chatTarget,
      preloadedModules,
      normalizedMode === "editDisplay",
    );
    if (!runtime) return content;
    for (const trigger of runtime.triggers) {
      const code = getLuaTriggerCode(trigger);
      if (code === null) continue;
      for (const owner of getSandboxOwners(trigger)) {
        const runResult = await runScripted(
          code,
          buildTriggerArg(
            {
              char,
              chat: runtime.chat,
              chatTarget,
              meta,
              mode: normalizedMode,
              data,
              lowLevelAccess: false,
            },
            trigger,
            code,
            owner,
          ),
        );
        data = applyEditResult(data, runResult.res);
      }
    }
    return data;
  } catch {
    return content;
  }
}

/**
 * Runs Lua interaction triggers (onButtonClick or onFormSubmit) for a character and active modules.
 * 캐릭터와 활성 모듈에 대해 Lua 상호작용 트리거(onButtonClick 또는 onFormSubmit)를 실행함.
 */
export async function runLuaInteractionTrigger(
  type: "button" | "form",
  char: TriggerCharacter,
  triggerKey: string,
  ...options: [meta?: object, chatTarget?: ChatExecutionTarget]
): Promise<Awaited<ReturnType<typeof runScripted>> | undefined> {
  const [meta, chatTarget] = options;
  const mode = type === "button" ? "onButtonClick" : "onFormSubmit";
  let runResult: Awaited<ReturnType<typeof runScripted>> | undefined;

  const runtime = await loadTriggerRuntime(char, chatTarget, false);
  const lowLevelAccess =
    char.lowLevelAccess ?? false;
  const triggers = collectTriggers(
    char,
    runtime.moduleTriggers,
    lowLevelAccess,
  );
  for (const trigger of triggers) {
    const code = getLuaTriggerCode(trigger);
    if (code === null) continue;
    for (const owner of getSandboxOwners(trigger)) {
      const latestChat =
        !chatTarget || activeSelection.chatId === chatTarget.chatId
          ? await getActiveChatView()
          : runtime.chat;
      runResult = await runScripted(
        code,
        buildTriggerArg(
          {
            char,
            chat: latestChat,
            chatTarget,
            meta,
            mode,
            data: triggerKey,
            lowLevelAccess: trigger.lowLevelAccess ?? false,
          },
          trigger,
          code,
          owner,
        ),
      );
    }
  }
  return runResult;
}

/**
 * Convenience wrapper that executes a Lua button click interaction trigger.
 * Lua 버튼 클릭 상호작용 트리거를 실행하는 편의 래퍼 함수.
 */
export function runLuaButtonTrigger(
  char: CharacterRuntimeFields,
  data: string,
  chatTarget?: ChatExecutionTarget,
) {
  return runLuaInteractionTrigger("button", char, data, undefined, chatTarget);
}
