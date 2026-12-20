import { writable } from "svelte/store";
import {
  beginChatGeneration,
  chatProcessStage,
  doingChat,
  endChatGeneration,
} from "./chat/runtimeState";
export { chatProcessStage, doingChat } from "./chat/runtimeState";
import {
  activeSelection,
  selectCharacter,
  selectChat,
} from "src/ts/storage/sql/activeSelection.svelte";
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

export async function sendChat(
  chatProcessIndex = -1,
  arg: ChatSendOptions = {},
): Promise<boolean> {
  const keepAlive = !arg.preview && !arg.previewPrompt;
  const targetCharacterId = arg.targetCharacterId ?? activeSelection.chaId ?? undefined;
  if (targetCharacterId && targetCharacterId !== activeSelection.chaId) {
    selectCharacter(targetCharacterId);
  }
  const targetChatId = arg.targetChatId ?? activeSelection.chatId ?? undefined;
  if (targetChatId && targetChatId !== activeSelection.chatId) {
    selectChat(targetChatId);
  }
  const sql = await getSqlStorage();
  const presetChain =
    chatProcessIndex === -1
      ? await sql.setting.get("presetChain")
      : undefined;
  const locked =
    keepAlive && targetChatId ? beginChatGeneration(targetChatId) : false;
  if (keepAlive && targetChatId && !locked) return false;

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

  const signal = controller?.signal ?? arg.signal;
  let lifecycleId: string | null = null;
  const serializeForPresetChain =
    chatProcessIndex === -1 && Boolean(presetChain?.trim());
  try {
    if (locked && targetChatId) {
      lifecycleId = await beginNodeGenerationLifecycle(targetChatId, signal);
    }

    if (keepAlive) {
      // Ask while we are still inside the send gesture: browsers drop the
      // notification permission prompt once the tab is backgrounded.
      // Both calls cross the native bridge; the lifecycle helpers bound
      // their bridge calls internally, so a vendor ROM hang cannot leave
      // the generation lock held forever.
      await ensureChatNotificationPermission();
      await beginNativeChatRequest();
    }
    const result = await runWithPresetChainGenerationGate(
      serializeForPresetChain,
      async () => {
        if (signal?.aborted) return false;
        return localChatExecutor.execute(chatProcessIndex, {
          ...arg,
          signal,
          targetCharacterId,
          targetChatId,
        });
      },
    );
    return signal?.aborted ? false : result;
  } catch (error) {
    reportNodeGenerationFailure(targetChatId, error);
    throw error;
  } finally {
    arg.signal?.removeEventListener("abort", forwardAbort);
    if (controller && targetChatId) {
      localGenerationController.unregister(targetChatId, controller);
    }

    if (locked && targetChatId) endChatGeneration(targetChatId);
    if (targetChatId) {
      await boundedNativeCall(
        endNodeGenerationLifecycle(
          targetChatId,
          lifecycleId,
          signal?.aborted === true,
        ),
        NATIVE_BRIDGE_TIMEOUT_MS,
      );
    }

    if (keepAlive)
    // endNativeChatRequest bounds its bridge call internally.
    {
      await endNativeChatRequest();
    }
  }
}
