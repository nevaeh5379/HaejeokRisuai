import { toLegacyLorebook } from "../../legacyObjects";
import { activePreset } from "src/ts/storage/sql/presetStorage.svelte";
import {
  activeCharacterState,
  saveActiveMessage,
} from "src/ts/storage/sql/activeCharacter.svelte";
import { v4 } from "uuid";
import {
  risuChatParser,
  type CbsConditions,
} from "src/ts/parser/parser.svelte";
import { isChatGenerationActive } from "src/ts/process/chat/runtimeState";
import { processScriptFull } from "src/ts/process/scripts";
import { getModelInfo } from "src/ts/model/modellist";
import { getModuleLorebooks } from "src/ts/process/modules";
import type { Message } from "@risuai/protocol/domain/database.ts";
import { getLogger } from "@logtape/logtape";

const logger = getLogger(["haejeok", "plugin", "api"]);

export const pluginChat = {
  parseRisuChat: async (
    text: string,
    options?: {
      messageIndex?: number;
      role?: string;
      processRegex?: boolean;
      runVar?: boolean;
      rmVar?: boolean;
      tokenizeAccurate?: boolean;
      cbsConditions?: CbsConditions;
    },
  ) => {
    logger.debug("parsing risu chat");
    const char = activeCharacterState.character;
    if (!char) throw new Error("No character selected");

    const chat = activeCharacterState.activeChat;
    if (!chat) throw new Error("No active chat found");

    const chatTarget = {
      characterId: char.chaId,
      chatId: chat.id,
    };
    const chatID = options?.messageIndex ?? -1;
    if (
      !Number.isInteger(chatID) ||
      chatID < -1 ||
      chatID >= activeCharacterState.messages.length
    ) {
      throw new Error(`Invalid messageIndex: ${chatID}`);
    }

    const role = options?.role;
    const cbsConditions: CbsConditions = {
      ...(role ? { chatRole: role } : {}),
      ...(options?.cbsConditions ?? {}),
    };
    const parsed = risuChatParser(text ?? "", {
      chara: char,
      chatID,
      role,
      runVar: options?.runVar,
      rmVar: options?.rmVar,
      tokenizeAccurate: options?.tokenizeAccurate,
      chatTarget,
      cbsConditions,
    });

    if (!options?.processRegex) return parsed;

    return (
      await processScriptFull(
        char,
        parsed,
        "editprocess",
        chatID,
        cbsConditions,
        chatTarget,
      )
    ).data;
  },
  getCurrentLorebookEntries: () => {
    logger.debug("getting current lorebook entries");
    const char = activeCharacterState.character;
    if (!char) return [];

    const characterLore = char.globalLore ?? [];
    const chatLore = activeCharacterState.activeChat?.localLore ?? [];
    const moduleLore = getModuleLorebooks();
    return $state
      .snapshot(characterLore.concat(chatLore).concat(moduleLore))
      .map(toLegacyLorebook);
  },
  sendChat: async (message: string) => {
    logger.debug("sending chat via plugin API");
    if (typeof message !== "string") {
      throw new Error("Message must be a string");
    }

    if (getModelInfo(activePreset.aiModel).id.startsWith("pluginmodel:::"))
    // Executing plugin provider is block because it can be used for loopholes for ipc right now.
    {
      throw new Error(
        "Sending chat with plugin-based model is currently blocked",
      );
    }

    const char = activeCharacterState.character;
    if (!char) throw new Error("No character selected");

    const chat = activeCharacterState.activeChat;
    if (!chat) throw new Error("No active chat found");

    if (isChatGenerationActive(chat.id)) {
      throw new Error("This chat already has a generation in progress");
    }

    if (message) {
      const appendedUserMessage: Message = {
        role: "user",
        data: message,
        chatId: v4(),
        time: Date.now(),
      };
      const position =
        activeCharacterState.messageOffset + activeCharacterState.messages.length;
      activeCharacterState.messages.push(appendedUserMessage);
      activeCharacterState.messageTotal += 1;
      await saveActiveMessage(appendedUserMessage, position);
    }

    const { sendChat: processSendChat } =
      await import("src/ts/process/index.svelte");
    await processSendChat(-1, {
      targetCharacterId: char.chaId,
      targetChatId: chat.id,
    });

    return true;
  },
};
