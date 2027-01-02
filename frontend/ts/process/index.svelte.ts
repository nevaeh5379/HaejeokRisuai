import { writable } from "svelte/store";
import {
  beginChatGeneration,
  endChatGeneration,
} from "./chat/runtimeState";
export { chatProcessStage, doingChat } from "./chat/runtimeState";
import {
  activeSelection,
  selectCharacter,
  selectChat,
} from "src/ts/storage/sql/activeSelection.svelte";
import { toBoundaryError } from "@risuai/protocol/boundaries/error.ts";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { createLocalChatExecutor } from "./chat/localExecutor";
import { runWithPresetChainGenerationGate } from "./chat/presetChainGenerationGate";
import type { ChatSendOptions } from "@risuai/chat-core/executor.ts";
import {
  beginNativeChatRequest,
  boundedNativeCall,
  endNativeChatRequest,
  NATIVE_BRIDGE_TIMEOUT_MS,
} from "../android/androidChatLifecycle";
import { ensureChatNotificationPermission } from "../chat/chatNotifications";
import { localGenerationController } from "./chat/generationCancellation";
import {
  beginNodeGenerationLifecycle,
  endNodeGenerationLifecycle,
  getActiveNodeGenerationLifecycleId,
  reportNodeGenerationFailure,
} from "./realtime/nodeGenerationLifecycle";

export type { MultiModal, OpenAIChat } from "@risuai/chat-core/types.ts";
import type { OpenAIChat } from "@risuai/chat-core/types.ts";

export interface requestTokenPart {
  name: string;
  tokens: number;
}

export const abortChat = writable(false);
export const requestTokenParts: { [key: string]: requestTokenPart[] } = {};
export let previewFormated: OpenAIChat[] = [];
export let previewBody: string = "";

const localChatExecutor = createLocalChatExecutor({
  setPreviewFormated: (chats) => {
    previewFormated = chats;
  },
  setPreviewBody: (body) => {
    previewBody = body;
  },
});

interface SendTargets {
  targetCharacterId: string | undefined;
  targetChatId: string | undefined;
}

interface SendState extends SendTargets {
  arg: ChatSendOptions;
  chatProcessIndex: number;
  keepAlive: boolean;
  locked: boolean;
  controller: AbortController | null;
  signal: AbortSignal | undefined;
  forwardAbort: () => void;
  lifecycleId: string | null;
}

function resolveSendTargets(arg: ChatSendOptions): SendTargets {
  const targetCharacterId =
    arg.targetCharacterId ?? activeSelection.chaId ?? undefined;
  if (targetCharacterId && targetCharacterId !== activeSelection.chaId) {
    selectCharacter(targetCharacterId);
  }
  const targetChatId =
    arg.targetChatId ?? activeSelection.chatId ?? undefined;
  if (targetChatId && targetChatId !== activeSelection.chatId) {
    selectChat(targetChatId);
  }
  return { targetCharacterId, targetChatId };
}

function createSendAbortState(
  locked: boolean,
  targetChatId: string | undefined,
  arg: ChatSendOptions,
): {
  controller: AbortController | null;
  signal: AbortSignal | undefined;
  forwardAbort: () => void;
} {
  const controller = locked ? new AbortController() : null;
  const forwardAbort = () => controller?.abort();
  if (arg.signal?.aborted) forwardAbort();
  else arg.signal?.addEventListener("abort", forwardAbort, { once: true });
  if (controller && targetChatId) {
    localGenerationController.register(targetChatId, {
      controller,
      lifecycleId: () => getActiveNodeGenerationLifecycleId(targetChatId),
    });
  }
  return {
    controller,
    signal: controller?.signal ?? arg.signal,
    forwardAbort,
  };
}

async function beginSendLifecycle(state: SendState): Promise<string | null> {
  let lifecycleId: string | null = null;
  if (state.locked && state.targetChatId) {
    lifecycleId = await beginNodeGenerationLifecycle(
      state.targetChatId,
      state.signal,
    );
  }
  if (state.keepAlive) {
    // Ask while we are still inside the send gesture: browsers drop the
    // notification permission prompt once the tab is backgrounded.
    // Both calls cross the native bridge; the lifecycle helpers bound
    // their bridge calls internally, so a vendor ROM hang cannot leave
    // the generation lock held forever.
    await ensureChatNotificationPermission();
    await beginNativeChatRequest();
  }
  return lifecycleId;
}

async function executeSend(
  state: SendState,
  serializeForPresetChain: boolean,
): Promise<boolean> {
  const result = await runWithPresetChainGenerationGate(
    serializeForPresetChain,
    async () => {
      if (state.signal?.aborted) return false;
      return localChatExecutor.execute(state.chatProcessIndex, {
        ...state.arg,
        signal: state.signal,
        targetCharacterId: state.targetCharacterId,
        targetChatId: state.targetChatId,
      });
    },
  );
  return state.signal?.aborted ? false : result;
}

async function cleanupSend(state: SendState): Promise<void> {
  state.arg.signal?.removeEventListener("abort", state.forwardAbort);
  if (state.controller && state.targetChatId) {
    localGenerationController.unregister(state.targetChatId, state.controller);
  }

  if (state.locked && state.targetChatId) {
    endChatGeneration(state.targetChatId);
  }
  if (state.targetChatId) {
    await boundedNativeCall(
      endNodeGenerationLifecycle(
        state.targetChatId,
        state.lifecycleId,
        state.signal?.aborted === true,
      ),
      NATIVE_BRIDGE_TIMEOUT_MS,
    );
  }

  if (state.keepAlive)
  // endNativeChatRequest bounds its bridge call internally.
  {
    await endNativeChatRequest();
  }
}

async function readPresetChain(
  sql: Awaited<ReturnType<typeof getSqlStorage>>,
  chatProcessIndex: number,
): Promise<string | undefined> {
  if (chatProcessIndex !== -1) return undefined;
  return await sql.setting.get("presetChain");
}

function createSendState(
  arg: ChatSendOptions,
  chatProcessIndex: number,
): SendState | null {
  const keepAlive = !arg.preview && !arg.previewPrompt;
  const targets = resolveSendTargets(arg);
  const locked =
    keepAlive && targets.targetChatId
      ? beginChatGeneration(targets.targetChatId)
      : false;
  if (keepAlive && targets.targetChatId && !locked) return null;
  const abortState = createSendAbortState(
    locked,
    targets.targetChatId,
    arg,
  );
  return {
    ...targets,
    arg,
    chatProcessIndex,
    keepAlive,
    locked,
    controller: abortState.controller,
    signal: abortState.signal,
    forwardAbort: abortState.forwardAbort,
    lifecycleId: null,
  };
}

export async function sendChat(
  chatProcessIndex = -1,
  arg: ChatSendOptions = {},
): Promise<boolean> {
  const sql = await getSqlStorage();
  const presetChain = await readPresetChain(sql, chatProcessIndex);
  const state = createSendState(arg, chatProcessIndex);
  if (!state) return false;
  const serializeForPresetChain =
    chatProcessIndex === -1 && Boolean(presetChain?.trim());
  try {
    state.lifecycleId = await beginSendLifecycle(state);
    return await executeSend(state, serializeForPresetChain);
  } catch (error) {
    reportNodeGenerationFailure(state.targetChatId, toBoundaryError(error));
    throw error;
  } finally {
    await cleanupSend(state);
  }
}
