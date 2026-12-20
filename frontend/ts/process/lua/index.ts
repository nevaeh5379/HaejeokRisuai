import { v4 } from "uuid";
import { AuthorNoteError } from "@risuai/protocol/src/authorNotes.ts";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { NoteSource } from "../../chat/authorNote";
import { getChatVar, setChatVar } from "../../parser/chatVar.svelte";
import { commitChatMessages } from "../../storage/sql/messagePersistence";
import {
  ScriptingEditDisplayIds,
  ScriptingLowLevelIds,
  ScriptingSafeIds,
  acquireScriptingEngineState,
  ensureLuaFactory,
  getLuaFactory,
  releaseScriptingExecutionContext,
  trimScriptingEngines,
} from "./engine";
import {
  createScriptingApiContext,
  getActiveChatView,
  loadActiveScriptingCharacter,
  loadChatFields,
} from "./helpers";
import { luaCodeWrapper } from "./wrapper";
import { registerScriptingApis } from "./functions";
import type { DeclareApiFn, RunScriptedArg } from "./types";

export {
  runLuaButtonTrigger,
  runLuaEditTrigger,
  runLuaInteractionTrigger,
} from "./triggers";

/**
 * Executes a Lua trigger script within a pooled, mutex-protected engine state.
 * 풀링되고 뮤텍스로 보호되는 엔진 상태 내에서 Lua 트리거 스크립트를 실행합니다.
 */
export async function runScripted(code: string, arg: RunScriptedArg) {
  const sql = await getSqlStorage();
  const char =
    arg.char && arg.char.type !== "simple"
      ? arg.char
      : await loadActiveScriptingCharacter(sql);
  const data = arg.data ?? "";
  const baseSetVar =
    arg.setVar ??
    ((key: string, value: string) => setChatVar(key, value, arg.chatTarget));
  const baseGetVar =
    arg.getVar ?? ((key: string) => getChatVar(key, arg.chatTarget));
  const sandboxVariablePrefix = arg.sandboxGroupId
    ? `__module_sandbox:${arg.sandboxGroupId}:`
    : "";
  const setVar = sandboxVariablePrefix
    ? (key: string, value: string) =>
        baseSetVar(sandboxVariablePrefix + key, value)
    : baseSetVar;
  const getVar = sandboxVariablePrefix
    ? (key: string) => baseGetVar(sandboxVariablePrefix + key)
    : baseGetVar;
  const meta = arg.meta ?? {};
  const mode = arg.mode ?? "manual";

  let chat = arg.chat ?? (await getActiveChatView(sql));
  const lowLevelAccess = arg.lowLevelAccess ?? false;
  const lowSpecMode = (await sql.setting.get("lowSpecMode")) === true;
  const maxEngineEntries = lowSpecMode ? 4 : 8;

  await ensureLuaFactory();

  const engineState = acquireScriptingEngineState(
    mode,
    code,
    arg.sourceModuleId,
    arg.sandboxOwnerModuleId,
    arg.sandboxGroupId,
    maxEngineEntries,
  );
  const executionToken = Symbol();
  let invocationAccessKey: string | undefined;

  const run = engineState.mutex.runExclusive(async () => {
    engineState.executionToken = executionToken;
    const previousMessageIds = (chat?.message ?? [])
      .map((message) => message.chatId)
      .filter((id): id is string => Boolean(id));
    engineState.char = char;
    engineState.chat = chat;
    engineState.authorNote = undefined;
    engineState.authorNoteRaw = undefined;
    if (chat && NoteSource.get(chat).mode === "global") {
      const noteId = chat.globalAuthorNoteId!;
      try {
        const fields = await sql.authorNote.read(noteId);
        engineState.authorNote = sql.authorNote.ref(noteId);
        engineState.authorNoteRaw = fields.content ?? "";
      } catch (error) {
        if (error instanceof AuthorNoteError && error.code === "missing") {
          engineState.authorNote = null;
          engineState.authorNoteRaw = "";
        } else {
          throw error;
        }
      }
    }
    engineState.chatTarget = arg.chatTarget;
    engineState.triggerId = arg.triggerId;
    engineState.setVar = setVar;
    engineState.getVar = getVar;
    engineState.messagesMutated = false;
    engineState.stopSending = false;
    engineState.subModel = arg.subModel;
    engineState.sourceModuleId = arg.sourceModuleId;
    engineState.sandboxOwnerModuleId = arg.sandboxOwnerModuleId;
    engineState.sandboxGroupId = arg.sandboxGroupId;
    engineState.sandboxInstanceId = arg.sandboxInstanceId;
    engineState.sandboxModuleIds = arg.sandboxModuleIds;

    if (code !== engineState.code) {
      console.log("Creating new Lua engine for mode:", mode);
      engineState.engine?.global.close();
      engineState.code = code;
      engineState.engine = await getLuaFactory().createEngine({
        injectObjects: true,
        enableProxy: false,
      });
      const luaEngine = engineState.engine;
      const declareAPI: DeclareApiFn = (name: string, func: Function) => {
        luaEngine.global.set(name, func);
      };

      const apiCtx = createScriptingApiContext(engineState, mode);
      registerScriptingApis(declareAPI, apiCtx);

      console.log("Running Lua code:", code);
      await engineState.engine.doString(luaCodeWrapper(code));
      engineState.code = code;
    }

    const accessKey = v4();
    invocationAccessKey = accessKey;
    if (mode === "editDisplay") ScriptingEditDisplayIds.add(accessKey);
    else {
      ScriptingSafeIds.add(accessKey);
      if (lowLevelAccess) ScriptingLowLevelIds.add(accessKey);
    }

    let res: any;
    if (engineState.engine) {
      const luaEngine = engineState.engine;
      try {
        switch (mode) {
          case "input": {
            const func = luaEngine.global.get("onInput");
            if (func) res = await func(accessKey);

            break;
          }
          case "output": {
            const func = luaEngine.global.get("onOutput");
            if (func) res = await func(accessKey);

            break;
          }
          case "start": {
            const func = luaEngine.global.get("onStart");
            if (func) res = await func(accessKey);

            break;
          }
          case "onButtonClick": {
            const func = luaEngine.global.get("onButtonClick");
            if (func) res = await func(accessKey, data);

            break;
          }
          case "onFormSubmit": {
            const func = luaEngine.global.get("onFormSubmit");
            if (func) res = await func(accessKey, data, JSON.stringify(meta));

            break;
          }
          case "editRequest":
          case "editDisplay":
          case "editInput":
          case "editOutput": {
            const func = luaEngine.global.get("callListenMain");
            if (func) {
              // editDisplay takes a raw string, and must output a raw string
              const directString = mode === "editDisplay";
              const value = directString ? data : JSON.stringify(data);
              const serializedMeta = JSON.stringify(meta);

              res = await func(mode, accessKey, value, serializedMeta);
              if (!directString) res = JSON.parse(res);
            }
            break;
          }
          default: {
            const func = luaEngine.global.get(mode);
            if (func) res = await func(accessKey);

            break;
          }
        }
        if (res === false) engineState.stopSending = true;
      } catch (error) {
        console.error(error);
      }
    }

    ScriptingSafeIds.delete(accessKey);
    ScriptingEditDisplayIds.delete(accessKey);
    ScriptingLowLevelIds.delete(accessKey);
    chat = engineState.chat;
    if (chat?.id && activeSelection.chatId === chat.id) {
      // Preserve persisted active chat fields updated during execution (e.g.
      // scriptstate / GLGlobalVariables via setChatVar/setGLChatVar) while keeping
      // mutated messages and any scriptstate updates written by a custom
      // arg.setVar (e.g. runTrigger).
      // 실행 중 setChatVar/setGLChatVar 등으로 저장된 최신 채팅 필드
      // (scriptstate, GLGlobalVariables 등)를 보존하면서 수정된 message와
      // 커스텀 arg.setVar(예: runTrigger)가 기록한 scriptstate 변경분을 함께 유지합니다.
      try {
        const persistedChat = await loadChatFields(chat.id, sql);
        chat = {
          ...persistedChat,
          ...(arg.setVar && chat.scriptstate
            ? {
                scriptstate: {
                  ...persistedChat.scriptstate,
                  ...chat.scriptstate,
                },
              }
            : {}),
          message: chat.message,
        };
      } catch {
        // Keep the in-memory chat when the active chat row cannot be re-read.
        // 활성 채팅 행을 다시 읽을 수 없으면 메모리의 채팅을 유지합니다.
      }
    }

    if (engineState.messagesMutated && chat?.id) {
      await commitChatMessages(
        chat.id,
        chat.message ?? [],
        previousMessageIds,
      );
    }

    return {
      stopSending: Boolean(engineState.stopSending),
      chat,
      res,
    };
  });

  return await run.finally(() => {
    if (invocationAccessKey) {
      ScriptingSafeIds.delete(invocationAccessKey);
      ScriptingEditDisplayIds.delete(invocationAccessKey);
      ScriptingLowLevelIds.delete(invocationAccessKey);
    }
    engineState.activeRuns = Math.max(0, engineState.activeRuns - 1);
    if (engineState.executionToken === executionToken) {
      releaseScriptingExecutionContext(engineState);
      engineState.executionToken = undefined;
    }
    trimScriptingEngines(maxEngineEntries);
  });
}
