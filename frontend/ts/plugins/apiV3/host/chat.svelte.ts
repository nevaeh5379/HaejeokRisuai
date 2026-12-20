import { toLegacyLorebook } from "../../legacyObjects";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { v4 } from "uuid";
import {
  risuChatParser,
  type CbsConditions,
} from "src/ts/parser/parser.svelte";
import { isChatGenerationActive } from "src/ts/process/chat/runtimeState";
import { processScriptFull } from "src/ts/process/scripts/scripts";
import { getModelInfo } from "src/ts/model/modellist";
import { getModuleLorebooks } from "src/ts/process/modules/modules";
import type { Message } from "@risuai/protocol/domain/database.ts";
import {
  CHARACTER_KEYS,
  type CharacterFields,
} from "@risuai/protocol/domain/character.ts";
import { getLogger } from "@logtape/logtape";

const logger = getLogger(["haejeok", "plugin", "api"]);
const CHARACTER_READ_KEYS = CHARACTER_KEYS as [
  keyof CharacterFields,
  ...(keyof CharacterFields)[],
];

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
    const chaId = activeSelection.chaId;
    if (!chaId) throw new Error("No character selected");

    const chatId = activeSelection.chatId;
    if (!chatId) throw new Error("No active chat found");

    const sql = await getSqlStorage();
    const [char, , messages] = await Promise.all([
      sql.character.read(chaId, ...CHARACTER_READ_KEYS),
      sql.chat.read(chatId, "id"),
      sql.message.list(chatId, { mode: "full" }),
    ]);

    const chatTarget = {
      characterId: chaId,
      chatId,
    };
    const chatID = options?.messageIndex ?? -1;
    if (
      !Number.isInteger(chatID) ||
      chatID < -1 ||
      chatID >= messages.length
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
  getCurrentLorebookEntries: async () => {
    logger.debug("getting current lorebook entries");
    const chaId = activeSelection.chaId;
    if (!chaId) return [];

    const chatId = activeSelection.chatId;
    const sql = await getSqlStorage();
    const [charFields, chatFields] = await Promise.all([
      sql.character.read(chaId, "globalLore"),
      chatId ? sql.chat.read(chatId, "localLore") : Promise.resolve(null),
    ]);
    const characterLore = charFields.globalLore ?? [];
    const chatLore = chatFields?.localLore ?? [];
    const moduleLore = await getModuleLorebooks();
    return $state
      .snapshot(characterLore.concat(chatLore).concat(moduleLore))
      .map(toLegacyLorebook);
  },
  sendChat: async (message: string) => {
    logger.debug("sending chat via plugin API");
    if (typeof message !== "string") {
      throw new Error("Message must be a string");
    }

    const sql = await getSqlStorage();
    const activePreset = await sql.preset.active.get();
    let aiModel = "";
    if (activePreset) {
      aiModel = (await activePreset.get("aiModel")).aiModel ?? "";
    } else {
      const firstPresets = await sql.preset.list({ offset: 0, limit: 1 });
      if (firstPresets.length > 0) {
        aiModel =
          (await sql.preset.read(firstPresets[0].id, "aiModel")).aiModel ?? "";
      }
    }
    if (getModelInfo(aiModel).id.startsWith("pluginmodel:::"))
    // Executing plugin provider is block because it can be used for loopholes for ipc right now.
    {
      throw new Error(
        "Sending chat with plugin-based model is currently blocked",
      );
    }

    const chaId = activeSelection.chaId;
    if (!chaId) throw new Error("No character selected");

    const chatId = activeSelection.chatId;
    if (!chatId) throw new Error("No active chat found");

    if (isChatGenerationActive(chatId)) {
      throw new Error("This chat already has a generation in progress");
    }

    if (message) {
      const appendedUserMessage: Message = {
        role: "user",
        data: message,
        chatId: v4(),
        time: Date.now(),
      };
      const existingMessages = await sql.message.list(chatId, {
        mode: "full",
      });
      await sql.message.save(chatId, {
        ...appendedUserMessage,
        position: existingMessages.length,
      });
    }

    const { sendChat: processSendChat } =
      await import("src/ts/process/index.svelte");
    await processSendChat(-1, {
      targetCharacterId: chaId,
      targetChatId: chatId,
    });

    return true;
  },
};
