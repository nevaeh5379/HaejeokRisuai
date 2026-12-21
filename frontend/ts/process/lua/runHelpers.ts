import { v4 } from "uuid";
import { z } from "zod";
import { AuthorNoteError } from "@risuai/protocol/src/authorNotes.ts";
import type { OpenAIChat } from "@risuai/chat-core/types.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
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
import { luaCodeWrapper } from "./wrapper";
import { registerScriptingApis } from "./functions";
import type {
  Chat,
  DeclareApiFn,
  RunScriptedArg,
  ScriptingEngineState,
} from "./types";

const EDIT_MODES = new Set([
  "editRequest",
  "editDisplay",
  "editInput",
  "editOutput",
]);

const luaFunctionSchema = z.function({
  input: z.tuple([], z.unknown()),
  output: z.unknown(),
});

type LuaCallable = z.infer<typeof luaFunctionSchema>;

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
  meta: object;
  accessors: VariableAccessors;
  maxEngineEntries: number;
}

interface InvocationContext {
  engine: NonNullable<ScriptingEngineState["engine"]>;
  mode: string;
  accessKey: string;
  data: string | OpenAIChat[];
  meta: object;
}

/**
 * Builds sandbox-aware variable accessors for the current script invocation.
 * 현재 스크립트 실행을 위한 샌드박스 인식 변수 접근자를 생성합니다.
 *
 * @param arg - Script invocation arguments. 스크립트 실행 인자입니다.
 * @returns Paired variable getter and setter. 쌍을 이루는 변수 조회자와 설정자입니다.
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
 * 전역 저자 노트 핸들과 원본 내용을 엔진 상태에 불러옵니다.
 *
 * @param engineState - Engine state receiving note fields. 노트 필드를 받는 엔진 상태입니다.
 * @param chat - Active chat, if any. 활성 채팅(있는 경우)입니다.
 * @param sql - SQL storage used for note reads. 노트 조회에 사용하는 SQL 저장소입니다.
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
  const noteId = source.noteId;
  try {
    const fields = await sql.authorNote.read(noteId);
    engineState.authorNote = sql.authorNote.ref(noteId);
    engineState.authorNoteRaw = fields.content;
  } catch (error) {
    if (error instanceof AuthorNoteError && error.code === "missing") {
      engineState.authorNote = null;
      engineState.authorNoteRaw = "";
    } else {
      throw error;
    }
  }
}

/**
 * Populates all per-run fields on the pooled scripting engine state.
 * 풀링된 스크립팅 엔진 상태의 실행별 필드를 모두 채웁니다.
 *
 * @param execution - Current script execution context. 현재 스크립트 실행 컨텍스트입니다.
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
  engineState.stopSending = false;
  engineState.subModel = arg.subModel;
  engineState.sourceModuleId = arg.sourceModuleId;
  engineState.sandboxOwnerModuleId = arg.sandboxOwnerModuleId;
  engineState.sandboxGroupId = arg.sandboxGroupId;
  engineState.sandboxInstanceId = arg.sandboxInstanceId;
  engineState.sandboxModuleIds = arg.sandboxModuleIds;
}

/**
 * Creates and initializes the pooled Lua runtime for the current script code.
 * 현재 스크립트 코드에 대한 풀링된 Lua 런타임을 생성하고 초기화합니다.
 *
 * @param engineState - Engine state to initialize. 초기화할 엔진 상태입니다.
 * @param mode - Script execution mode. 스크립트 실행 모드입니다.
 * @param code - Lua source code. Lua 소스 코드입니다.
 */
export async function ensureEngineInitialized(
  engineState: ScriptingEngineState,
  mode: string,
  code: string,
): Promise<void> {
  if (code === engineState.code) return;
  console.log("Creating new Lua engine for mode:", mode);
  engineState.engine?.global.close();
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
  console.log("Running Lua code:", code);
  await engineState.engine.doString(luaCodeWrapper(code));
  engineState.code = code;
}

/**
 * Registers a new invocation access key in the active permission sets.
 * 활성 권한 집합에 새 실행 접근 키를 등록합니다.
 *
 * @param mode - Script execution mode. 스크립트 실행 모드입니다.
 * @param lowLevelAccess - Whether low-level APIs are granted. 로우 레벨 API 부여 여부입니다.
 * @returns Newly generated access key. 새로 생성된 접근 키입니다.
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
 * 모든 권한 집합에서 실행 접근 키를 제거합니다.
 *
 * @param accessKey - Access key to revoke. 해제할 접근 키입니다.
 */
export function revokeAccessKey(accessKey: string): void {
  ScriptingSafeIds.delete(accessKey);
  ScriptingEditDisplayIds.delete(accessKey);
  ScriptingLowLevelIds.delete(accessKey);
}

/**
 * Resolves a Lua global into a validated callable, or null when absent.
 * Lua 전역 값을 검증된 호출 가능 함수로 해석하거나 없으면 null을 반환합니다.
 *
 * @param engine - Lua engine whose globals are read. 전역 값을 읽을 Lua 엔진입니다.
 * @param name - Global function name. 전역 함수 이름입니다.
 * @returns Validated callable, or null when missing. 검증된 호출 가능 함수 또는 없으면 null입니다.
 */
function getLuaCallable(
  engine: NonNullable<ScriptingEngineState["engine"]>,
  name: string,
): LuaCallable | null {
  const value: unknown = engine.global.get(name);
  const parsed = luaFunctionSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * Maps a standard invocation mode to its Lua global handler name.
 * 표준 실행 모드를 해당 Lua 전역 핸들러 이름으로 매핑합니다.
 *
 * @param mode - Script execution mode. 스크립트 실행 모드입니다.
 * @returns Lua global handler name. Lua 전역 핸들러 이름입니다.
 */
function handlerNameForMode(mode: string): string {
  if (mode === "input") return "onInput";
  if (mode === "output") return "onOutput";
  if (mode === "start") return "onStart";
  return mode;
}

/**
 * Invokes the Lua edit listener bridge for edit modes.
 * 편집 모드에 대해 Lua 편집 리스너 브리지를 호출합니다.
 *
 * @param invocation - Invocation details. 호출 세부 정보입니다.
 * @returns Decoded listener result. 디코딩된 리스너 결과입니다.
 */
async function invokeEditMode(
  invocation: InvocationContext,
): Promise<unknown> {
  const func = getLuaCallable(invocation.engine, "callListenMain");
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
  if (directString) return raw;
  if (typeof raw !== "string") return raw;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed;
  } catch (error) {
    console.error(error);
    return raw;
  }
}

/**
 * Invokes the matching Lua handler for an invocation.
 * 호출에 해당하는 Lua 핸들러를 실행합니다.
 *
 * @param invocation - Invocation details. 호출 세부 정보입니다.
 * @returns Handler return value, or undefined when missing. 핸들러 반환값 또는 없으면 undefined입니다.
 */
async function invokeEngineMode(
  invocation: InvocationContext,
): Promise<unknown> {
  if (EDIT_MODES.has(invocation.mode)) return await invokeEditMode(invocation);
  const func = getLuaCallable(
    invocation.engine,
    handlerNameForMode(invocation.mode),
  );
  if (!func) return undefined;
  if (invocation.mode === "onFormSubmit") {
    return await func(
      invocation.accessKey,
      invocation.data,
      JSON.stringify(invocation.meta),
    );
  }
  if (invocation.mode === "onButtonClick") {
    return await func(invocation.accessKey, invocation.data);
  }
  return await func(invocation.accessKey);
}

/**
 * Executes the current mode handler on the engine and records stop requests.
 * 엔진에서 현재 모드 핸들러를 실행하고 전송 중단 요청을 기록합니다.
 *
 * @param execution - Current script execution context. 현재 스크립트 실행 컨텍스트입니다.
 * @param accessKey - Invocation access key. 실행 접근 키입니다.
 * @returns Handler return value. 핸들러 반환값입니다.
 */
export async function runEngineInvocation(
  execution: ScriptedExecution,
  accessKey: string,
): Promise<unknown> {
  const engine = execution.engineState.engine;
  if (!engine) return undefined;
  let res: unknown;
  try {
    res = await invokeEngineMode({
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
 * 새로 저장된 채팅 필드를 메모리 내 변경 사항과 병합합니다.
 *
 * @param persisted - Freshly loaded chat fields. 새로 불러온 채팅 필드입니다.
 * @param current - In-memory chat after script execution. 스크립트 실행 후 메모리 내 채팅입니다.
 * @param customSetVar - Whether a custom variable setter was supplied. 커스텀 변수 설정자 제공 여부입니다.
 * @returns Merged chat view. 병합된 채팅 뷰입니다.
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
 * 실행 후 저장된 채팅 필드를 갱신하고 변경된 메시지를 커밋합니다.
 *
 * @param execution - Current script execution context. 현재 스크립트 실행 컨텍스트입니다.
 * @param previousMessageIds - Message IDs before execution. 실행 전 메시지 ID 목록입니다.
 * @returns Final chat view. 최종 채팅 뷰입니다.
 */
export async function finalizeExecutionChat(
  execution: ScriptedExecution,
  previousMessageIds: string[],
): Promise<Chat | undefined> {
  let chat = execution.engineState.chat;
  if (chat?.id && activeSelection.chatId === chat.id) {
    try {
      const persisted = await loadChatFields(chat.id, execution.sql);
      chat = mergePersistedChat(persisted, chat, Boolean(execution.arg.setVar));
    } catch {
      // Keep the in-memory chat when the active chat row cannot be re-read.
      // 활성 채팅 행을 다시 읽을 수 없으면 메모리의 채팅을 유지합니다.
    }
  }
  if (execution.engineState.messagesMutated && chat?.id) {
    await commitChatMessages(chat.id, chat.message, previousMessageIds);
  }
  return chat;
}
