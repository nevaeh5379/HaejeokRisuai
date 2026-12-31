import { v4 } from "uuid";
import { z } from "zod";
import type { OpenAIChat } from "@risuai/chat-core/types.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getCachedAuthorNote } from "src/ts/storage/sql/character/authorNoteCache.svelte";
import { NoteSource } from "../../chat/authorNote";
import { getChatVar, setChatVar } from "../../parser/chatVar.svelte";
import { commitChatMessages } from "../../storage/sql/messagePersistence";
import {
  ScriptingEditDisplayIds,
  ScriptingLowLevelIds,
  ScriptingSafeIds,
  getLuaFactory,
} from "./engine";
import { createScriptingApiContext, loadChatFields } from "./helpers";
import { getModuleLorebooksWithSource } from "../modules/modules";
import { resolveModuleOverrideIds } from "./functions/lorebook/getLoreBooksMain";
import { luaCodeWrapper } from "./wrapper";
import { registerScriptingApis } from "./functions";
import type {
  CachedLuaCallable,
  Chat,
  DeclareApiFn,
  RunScriptedArg,
  ScriptMeta,
  ScriptingEngineState,
} from "./types";

const EDIT_MODES = new Set([
  "editRequest",
  "editDisplay",
  "editInput",
  "editOutput",
]);

const luaMultiModalSchema = z.strictObject({
  type: z.enum(["image", "video", "audio", "signature"]),
  base64: z.string(),
  height: z.number().optional(),
  width: z.number().optional(),
});

const luaChatMessageSchema = z.strictObject({
  role: z.enum(["system", "user", "assistant", "function"]),
  content: z.string(),
  memo: z.string().optional(),
  name: z.string().optional(),
  removable: z.boolean().optional(),
  attr: z.array(z.string()).optional(),
  multimodals: z.array(luaMultiModalSchema).optional(),
  thoughts: z.array(z.string()).optional(),
  cachePoint: z.boolean().optional(),
});

const luaFunctionArgSchema = z.union([
  z.string(),
  z.array(luaChatMessageSchema),
]);

const luaHandlerResultSchema = z.union([
  z.string(),
  z.boolean(),
  z.array(luaChatMessageSchema),
  z.null(),
  z.undefined(),
]);

export type LuaHandlerResult = z.infer<typeof luaHandlerResultSchema>;

const luaFunctionSchema = z.function({
  input: z.array(luaFunctionArgSchema),
});

type LuaCallable = CachedLuaCallable;

export type VariableAccessors = {
  setVar: NonNullable<RunScriptedArg["setVar"]>;
  getVar: NonNullable<RunScriptedArg["getVar"]>;
};

export interface ScriptedExecution {
  engineState: ScriptingEngineState;
  arg: RunScriptedArg;
  sql: ISqlStorage;
  mode: string;
  code: string;
  lowLevelAccess: boolean;
  chat: Chat | undefined;
  char: ScriptingEngineState["char"];
  data: string | OpenAIChat[];
  meta: ScriptMeta;
  accessors: VariableAccessors;
  maxEngineEntries: number;
}

interface InvocationContext {
  engine: NonNullable<ScriptingEngineState["engine"]>;
  mode: string;
  accessKey: string;
  data: string | OpenAIChat[];
  meta: ScriptMeta;
}

/**
 * Builds sandbox-aware variable accessors for the current script invocation.
 * 현재 스크립트 실행을 위한 샌드박스 인식 변수 접근자를 생성함.
 *
 * @param arg - Script invocation arguments. 스크립트 실행 인자.
 * @returns Paired variable getter and setter. 쌍을 이루는 변수 조회자와 설정자.
 */
export function buildVariableAccessors(
  arg: RunScriptedArg,
): VariableAccessors {
  const baseSetVar =
    arg.setVar ??
    ((key: string, value: string) => setChatVar(key, value, arg.chatTarget));
  const baseGetVar =
    arg.getVar ?? ((key: string) => getChatVar(key, arg.chatTarget));
  const sandboxVariablePrefix = arg.sandboxGroupId
    ? `__module_sandbox:${arg.sandboxGroupId}:`
    : "";
  if (!sandboxVariablePrefix) {
    return { setVar: baseSetVar, getVar: baseGetVar };
  }
  return {
    setVar: (key: string, value: string) =>
      baseSetVar(sandboxVariablePrefix + key, value),
    getVar: (key: string) => baseGetVar(sandboxVariablePrefix + key),
  };
}

/**
 * Loads the global author note handle and raw content into the engine state.
 * 전역 저자 노트 핸들과 원본 내용을 엔진 상태에 불러옴.
 *
 * @param engineState - Engine state receiving note fields. 노트 필드를 받는 엔진 상태.
 * @param chat - Active chat, if any. 활성 채팅(있는 경우).
 * @param sql - SQL storage used for note reads. 노트 조회에 사용하는 SQL 저장소.
 */
async function prepareAuthorNoteState(
  engineState: ScriptingEngineState,
  chat: Chat | undefined,
  sql: ISqlStorage,
): Promise<void> {
  engineState.authorNote = undefined;
  engineState.authorNoteRaw = undefined;
  if (!chat) return;
  const source = NoteSource.get(chat);
  if (source.mode !== "global") return;
  const cached = await getCachedAuthorNote(source.noteId, sql);
  engineState.authorNote = cached.note;
  engineState.authorNoteRaw = cached.fields?.content ?? "";
}

/**
 * Populates all per-run fields on the pooled scripting engine state.
 * 풀링된 스크립팅 엔진 상태의 실행별 필드를 모두 채움.
 *
 * @param execution - Current script execution context. 현재 스크립트 실행 컨텍스트.
 */
export async function prepareExecutionState(
  execution: ScriptedExecution,
): Promise<void> {
  const { engineState, arg, chat, char, accessors } = execution;
  engineState.char = char;
  engineState.chat = chat;
  await prepareAuthorNoteState(engineState, chat, execution.sql);
  engineState.chatTarget = arg.chatTarget;
  engineState.triggerId = arg.triggerId;
  engineState.setVar = accessors.setVar;
  engineState.getVar = accessors.getVar;
  engineState.messagesMutated = false;
  engineState.chatFieldsMutated = false;
  engineState.stopSending = false;
  engineState.subModel = arg.subModel;
  engineState.sourceModuleId = arg.sourceModuleId;
  engineState.sandboxOwnerModuleId = arg.sandboxOwnerModuleId;
  engineState.sandboxGroupId = arg.sandboxGroupId;
  engineState.sandboxInstanceId = arg.sandboxInstanceId;
  engineState.sandboxModuleIds = arg.sandboxModuleIds;
  engineState.preloadedModuleLoreSources =
    char && char.type !== "group"
      ? await getModuleLorebooksWithSource(
          char,
          resolveModuleOverrideIds(engineState),
          chat,
        )
      : [];
}

/**
 * Creates and initializes the pooled Lua runtime for the current script code.
 * 현재 스크립트 코드에 대한 풀링된 Lua 런타임을 생성하고 초기화함.
 *
 * @param engineState - Engine state to initialize. 초기화할 엔진 상태.
 * @param mode - Script execution mode. 스크립트 실행 모드.
 * @param code - Lua source code. Lua 소스 코드.
 */
export async function ensureEngineInitialized(
  engineState: ScriptingEngineState,
  mode: string,
  code: string,
): Promise<void> {
  if (code === engineState.code) return;
  engineState.engine?.global.close();
  engineState.cachedCallables?.clear();
  engineState.code = code;
  engineState.engine = await getLuaFactory().createEngine({
    injectObjects: true,
    enableProxy: false,
  });
  const luaEngine = engineState.engine;
  const declareAPI: DeclareApiFn = (name, func) => {
    luaEngine.global.set(name, func);
  };
  registerScriptingApis(
    declareAPI,
    createScriptingApiContext(engineState, mode),
  );
  await engineState.engine.doString(luaCodeWrapper(code));
  engineState.code = code;
}

/**
 * Registers a new invocation access key in the active permission sets.
 * 활성 권한 집합에 새 실행 접근 키를 등록함.
 *
 * @param mode - Script execution mode. 스크립트 실행 모드.
 * @param lowLevelAccess - Whether low-level APIs are granted. 로우 레벨 API 부여 여부.
 * @returns Newly generated access key. 새로 생성된 접근 키.
 */
export function registerAccessKey(
  mode: string,
  lowLevelAccess: boolean,
): string {
  const accessKey = v4();
  if (mode === "editDisplay") {
    ScriptingEditDisplayIds.add(accessKey);
    return accessKey;
  }
  ScriptingSafeIds.add(accessKey);
  if (lowLevelAccess) ScriptingLowLevelIds.add(accessKey);
  return accessKey;
}

/**
 * Removes an invocation access key from all permission sets.
 * 모든 권한 집합에서 실행 접근 키를 제거함.
 *
 * @param accessKey - Access key to revoke. 해제할 접근 키.
 */
export function revokeAccessKey(accessKey: string): void {
  ScriptingSafeIds.delete(accessKey);
  ScriptingEditDisplayIds.delete(accessKey);
  ScriptingLowLevelIds.delete(accessKey);
}

/**
 * Resolves a Lua global into a validated callable, or null when absent.
 * Lua 전역 값을 검증된 호출 가능 함수로 해석하거나 없으면 null을 반환함.
 *
 * @param engine - Lua engine whose globals are read. 전역 값을 읽을 Lua 엔진.
 * @param name - Global function name. 전역 함수 이름.
 * @returns Validated callable, or null when missing. 검증된 호출 가능 함수, 없으면 null.
 */
function getLuaCallable(
  engineState: ScriptingEngineState,
  engine: NonNullable<ScriptingEngineState["engine"]>,
  name: string,
): LuaCallable | null {
  const cache = engineState.cachedCallables;
  if (cache && cache.has(name)) {
    return cache.get(name) ?? null;
  }
  const parsed = luaFunctionSchema.safeParse(engine.global.get(name));
  const resolved = parsed.success ? parsed.data : null;
  if (!engineState.cachedCallables) {
    engineState.cachedCallables = new Map();
  }
  engineState.cachedCallables.set(name, resolved);
  return resolved;
}

/**
 * Maps a standard invocation mode to its Lua global handler name.
 * 표준 실행 모드를 해당 Lua 전역 핸들러 이름으로 매핑함.
 *
 * @param mode - Script execution mode. 스크립트 실행 모드.
 * @returns Lua global handler name. Lua 전역 핸들러 이름.
 */
function handlerNameForMode(mode: string): string {
  if (mode === "input") return "onInput";
  if (mode === "output") return "onOutput";
  if (mode === "start") return "onStart";
  return mode;
}

/**
 * Invokes the Lua edit listener bridge for edit modes.
 * 편집 모드에 대해 Lua 편집 리스너 브리지를 호출함.
 *
 * @param invocation - Invocation details. 호출 세부 정보.
 * @returns Decoded listener result. 디코딩된 리스너 결과.
 */
async function invokeEditMode(
  engineState: ScriptingEngineState,
  invocation: InvocationContext,
): Promise<LuaHandlerResult> {
  const func = getLuaCallable(engineState, invocation.engine, "callListenMain");
  if (!func) return undefined;
  const directString = invocation.mode === "editDisplay";
  const value = directString
    ? invocation.data
    : JSON.stringify(invocation.data);
  const raw = await func(
    invocation.mode,
    invocation.accessKey,
    value,
    JSON.stringify(invocation.meta),
  );
  const checked = luaHandlerResultSchema.safeParse(raw);
  const result = checked.success ? checked.data : undefined;
  if (directString || typeof result !== "string") return result;
  try {
    const parsed = luaHandlerResultSchema.safeParse(JSON.parse(result));
    return parsed.success ? parsed.data : result;
  } catch (error) {
    console.error(error);
    return result;
  }
}

/**
 * Invokes the non-edit Lua handler for an invocation mode.
 * 편집 모드가 아닌 Lua 핸들러를 호출함.
 *
 * @param func - Validated Lua callable. 검증된 Lua 호출 가능 함수.
 * @param invocation - Invocation details. 호출 세부 정보.
 * @returns Validated handler result. 검증된 핸들러 결과.
 */
async function callModeHandler(
  func: LuaCallable,
  invocation: InvocationContext,
): Promise<LuaHandlerResult> {
  let result: unknown;
  if (invocation.mode === "onFormSubmit") {
    result = await func(
      invocation.accessKey,
      invocation.data,
      JSON.stringify(invocation.meta),
    );
  } else if (invocation.mode === "onButtonClick") {
    result = await func(invocation.accessKey, invocation.data);
  } else {
    result = await func(invocation.accessKey);
  }
  const parsed = luaHandlerResultSchema.safeParse(result);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Invokes the matching Lua handler for an invocation.
 * 호출에 해당하는 Lua 핸들러를 실행함.
 *
 * @param invocation - Invocation details. 호출 세부 정보.
 * @returns Handler return value, or undefined when missing. 핸들러 반환값, 없으면 undefined.
 */
async function invokeEngineMode(
  engineState: ScriptingEngineState,
  invocation: InvocationContext,
): Promise<LuaHandlerResult> {
  if (EDIT_MODES.has(invocation.mode)) {
    return await invokeEditMode(engineState, invocation);
  }
  const func = getLuaCallable(
    engineState,
    invocation.engine,
    handlerNameForMode(invocation.mode),
  );
  if (!func) return undefined;
  return await callModeHandler(func, invocation);
}

/**
 * Executes the current mode handler on the engine and records stop requests.
 * 엔진에서 현재 모드 핸들러를 실행하고 전송 중단 요청을 기록함.
 *
 * @param execution - Current script execution context. 현재 스크립트 실행 컨텍스트.
 * @param accessKey - Invocation access key. 실행 접근 키.
 * @returns Handler return value. 핸들러 반환값.
 */
export async function runEngineInvocation(
  execution: ScriptedExecution,
  accessKey: string,
): Promise<LuaHandlerResult> {
  const engine = execution.engineState.engine;
  if (!engine) return undefined;
  let res: LuaHandlerResult;
  try {
    res = await invokeEngineMode(execution.engineState, {
      engine,
      mode: execution.mode,
      accessKey,
      data: execution.data,
      meta: execution.meta,
    });
    if (res === false) execution.engineState.stopSending = true;
  } catch (error) {
    console.error(error);
  }
  return res;
}

/**
 * Merges freshly persisted chat fields with in-memory mutations.
 * 새로 저장된 채팅 필드를 메모리 내 변경 사항과 병합함.
 *
 * @param persisted - Freshly loaded chat fields. 새로 불러온 채팅 필드.
 * @param current - In-memory chat after script execution. 스크립트 실행 후 메모리 내 채팅.
 * @param customSetVar - Whether a custom variable setter was supplied. 커스텀 변수 설정자 제공 여부.
 * @returns Merged chat view. 병합된 채팅 뷰.
 */
function mergePersistedChat(
  persisted: Omit<Chat, "message">,
  current: Chat,
  customSetVar: boolean,
): Chat {
  if (!customSetVar || !current.scriptstate) {
    return { ...persisted, message: current.message };
  }
  return {
    ...persisted,
    scriptstate: {
      ...persisted.scriptstate,
      ...current.scriptstate,
    },
    message: current.message,
  };
}

/**
 * Refreshes persisted chat fields after execution and commits mutated messages.
 * 실행 후 저장된 채팅 필드를 갱신하고 변경된 메시지를 커밋함.
 *
 * @param execution - Current script execution context. 현재 스크립트 실행 컨텍스트.
 * @param previousMessageIds - Message IDs before execution. 실행 전 메시지 ID 목록.
 * @returns Final chat view. 최종 채팅 뷰.
 */
export async function finalizeExecutionChat(
  execution: ScriptedExecution,
  previousMessageIds: string[],
): Promise<Chat | undefined> {
  let chat = execution.engineState.chat;
  if (execution.engineState.chatFieldsMutated && chat?.id && activeSelection.chatId === chat.id) {
    try {
      const persisted = await loadChatFields(chat.id, execution.sql);
      chat = mergePersistedChat(persisted, chat, Boolean(execution.arg.setVar));
    } catch {
      // Keep the in-memory chat when the active chat row cannot be re-read.
      // 활성 채팅 행을 다시 읽을 수 없으면 메모리의 채팅을 유지함.
    }
  }
  if (execution.engineState.messagesMutated && chat?.id) {
    await commitChatMessages(chat.id, chat.message, previousMessageIds);
  }
  return chat;
}
