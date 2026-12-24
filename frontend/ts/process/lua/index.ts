import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { SqlReadCache } from "src/ts/storage/sql/sqlReadCache";
import { onStorageChanged } from "src/ts/storage/sql/storageEvents.svelte";
import {
  acquireScriptingEngineState,
  ensureLuaFactory,
  releaseScriptingExecutionContext,
  trimScriptingEngines,
} from "./engine";
import {
  getActiveChatView,
  loadActiveScriptingCharacter,
} from "./helpers";
import {
  buildVariableAccessors,
  ensureEngineInitialized,
  finalizeExecutionChat,
  prepareExecutionState,
  registerAccessKey,
  revokeAccessKey,
  runEngineInvocation,
  type ScriptedExecution,
} from "./runHelpers";
import { commitChatMessages } from "../../storage/sql/messagePersistence";
import type { RunScriptedArg } from "./types";

export {
  runLuaButtonTrigger,
  runLuaEditTrigger,
  runLuaInteractionTrigger,
} from "./triggers";

/**
 * Collects message IDs from the current chat for change tracking.
 * 변경 추적을 위해 현재 채팅의 메시지 ID를 수집함.
 *
 * @param chat - Active chat, if any. 활성 채팅(있는 경우).
 * @returns Non-empty message IDs. 비어 있지 않은 메시지 ID 목록.
 */
function collectMessageIds(chat: ScriptedExecution["chat"]): string[] {
  const ids: string[] = [];
  for (const message of chat?.message ?? []) {
    if (message.chatId) ids.push(message.chatId);
  }
  return ids;
}

/**
 * Builds the immutable execution context for one scripted run.
 * 단일 스크립트 실행을 위한 불변 실행 컨텍스트를 생성함.
 *
 * @param code - Lua source code. Lua 소스 코드.
 * @param arg - Script invocation arguments. 스크립트 실행 인자.
 * @returns Execution context ready for the mutex run. 뮤텍스 실행 준비가 된 컨텍스트.
 */
const lowSpecModeCache = new SqlReadCache<string, boolean>({ maxEntries: 1 });

onStorageChanged("setting", (changedKey) => {
  if (!changedKey || changedKey === "lowSpecMode") {
    lowSpecModeCache.invalidateTag("setting:lowSpecMode");
  }
});

async function readLowSpecMode(
  sql: Awaited<ReturnType<typeof getSqlStorage>>,
): Promise<boolean> {
  return lowSpecModeCache.get("lowSpecMode", {
    tags: ["setting:lowSpecMode"],
    load: async () => (await sql.setting.get("lowSpecMode")) === true,
  });
}

async function createExecution(
  code: string,
  arg: RunScriptedArg,
): Promise<ScriptedExecution> {
  const sql = await getSqlStorage();
  const mode = arg.mode ?? "manual";
  const char = arg.char ?? (await loadActiveScriptingCharacter(sql));
  const chat =
    arg.chat ??
    (await getActiveChatView(sql, { readOnly: mode === "editDisplay" }));
  const lowSpecMode = await readLowSpecMode(sql);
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
  return {
    engineState,
    arg,
    sql,
    mode,
    code,
    lowLevelAccess: arg.lowLevelAccess ?? false,
    chat,
    char,
    data: arg.data ?? "",
    meta: arg.meta ?? {},
    accessors: buildVariableAccessors(arg),
    maxEngineEntries,
  };
}

/**
 * Executes a Lua trigger script within a pooled, mutex-protected engine state.
 * 풀링되고 뮤텍스로 보호되는 엔진 상태 내에서 Lua 트리거 스크립트를 실행함.
 */
export async function runScripted(code: string, arg: RunScriptedArg) {
  const execution = await createExecution(code, arg);
  const { engineState, mode, maxEngineEntries } = execution;
  const executionToken = Symbol();
  let invocationAccessKey: string | undefined;

  const run = engineState.mutex.runExclusive(async () => {
    engineState.executionToken = executionToken;
    engineState.activeMode = mode;
    let previousMessageIds =
      mode === "editDisplay" ? [] : collectMessageIds(execution.chat);
    await prepareExecutionState(execution);
    let flushChain: Promise<void> = Promise.resolve();
    let flushScheduled = false;
    engineState.flushMessages = () => {
      flushScheduled = false;
      flushChain = flushChain.then(async () => {
        const currentChat = engineState.chat;
        if (!engineState.messagesMutated || !currentChat?.id) return;
        engineState.messagesMutated = false;
        await commitChatMessages(
          currentChat.id,
          currentChat.message,
          previousMessageIds,
        );
        previousMessageIds = collectMessageIds(currentChat);
      });
      return flushChain;
    };
    engineState.scheduleFlushMessages = () => {
      if (flushScheduled) return;
      flushScheduled = true;
      queueMicrotask(() => {
        flushScheduled = false;
        void engineState.flushMessages?.();
      });
    };
    await ensureEngineInitialized(engineState, mode, code);

    const accessKey = registerAccessKey(mode, execution.lowLevelAccess);
    invocationAccessKey = accessKey;
    const res = await runEngineInvocation(execution, accessKey);
    revokeAccessKey(accessKey);

    const chat = await finalizeExecutionChat(execution, previousMessageIds);
    engineState.flushMessages = undefined;
    engineState.scheduleFlushMessages = undefined;
    return {
      stopSending: Boolean(engineState.stopSending),
      chat,
      res,
    };
  });

  return await run.finally(() => {
    if (invocationAccessKey) revokeAccessKey(invocationAccessKey);
    engineState.activeRuns = Math.max(0, engineState.activeRuns - 1);
    if (engineState.executionToken === executionToken) {
      releaseScriptingExecutionContext(engineState);
      engineState.executionToken = undefined;
    }
    trimScriptingEngines(maxEngineEntries);
  });
}
