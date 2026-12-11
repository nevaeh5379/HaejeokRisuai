import {
  activeCharacterState,
  characterListState,
  getSelectedCharacterId,
  selectCharacterById,
  selectChatByIndex,
  updateActiveChat,
} from "src/ts/storage/sql/activeCharacter.svelte";
import {
  diffChatUpdate,
  snapshotChatFields,
} from "src/ts/storage/sql/character/chatPatchDiff";
import {
  commitTriggeredMessages,
  deleteChatMessages,
  saveChatMessage,
  snapshotTriggeredMessages,
} from "../storage/sql/messagePersistence";
import type { ChatState as Chat } from "@risuai/protocol/domain/database.ts";
import { alertInput, alertMd, alertNormal, alertSelect } from "../alert";
import { sayTTS } from "./tts";
import { risuChatParser } from "../parser/parser.svelte";
import { sendChat } from "./index.svelte";
import { loadLoreBookV3Prompt } from "./lorebook.svelte";
import { runTrigger } from "./triggers";

export interface CommandTargetCoordinates {
  characterIndex: number;
  chatIndex: number;
}

export async function processMultiCommand(
  command: string,
  target?: CommandTargetCoordinates,
) {
  let pipe = "";
  const splited: string[] = [];
  let lastIndex = 0;
  let quoteDepth = false;
  for (let i = 0; i < command.length; i++) {
    const char = command[i];
    if (char === '"') quoteDepth = !quoteDepth;
    else if (char === "|" && quoteDepth === false) {
      splited.push(command.slice(lastIndex, i));
      lastIndex = i + 1;
    }
  }
  splited.push(command.slice(lastIndex));
  console.log(splited);
  for (let i = 0; i < splited.length; i++) {
    const result = await processCommand(splited[i].trim(), pipe, target);
    console.log(pipe);
    if (result === false) return false;
    else pipe = result;
  }
  return pipe;
}

async function processCommand(
  command: string,
  pipe: string,
  target?: CommandTargetCoordinates,
): Promise<false | string> {
  if (
    target &&
    target.characterIndex !== getSelectedCharacterId() &&
    characterListState.items[target.characterIndex]
  ) {
    await selectCharacterById(
      characterListState.items[target.characterIndex].chaId,
    );
  }
  const currentChar = activeCharacterState.character;
  if (!currentChar) return false;
  if (target && target.chatIndex !== activeCharacterState.activeChatIndex) {
    await selectChatByIndex(target.chatIndex);
  }
  const currentChat = activeCharacterState.activeChat;
  if (!currentChat) return false;
  const chatTarget =
    currentChar?.chaId && currentChat?.id
      ? { characterId: currentChar.chaId, chatId: currentChat.id }
      : undefined;
  let { commandName, arg, namedArg } = commandParser(command, pipe);

  if (!arg) arg = pipe;

  arg = risuChatParser(arg, {
    chara: currentChar.type === "character" ? currentChar : null,
    chatTarget,
  });

  const namedArgKeys = Object.keys(namedArg);
  for (const key of namedArgKeys) {
    namedArg[key] = risuChatParser(namedArg[key], {
      chara: currentChar.type === "character" ? currentChar : null,
      chatTarget,
    });
  }

  switch (commandName) {
    case "btw": {
      const { openBtwPanel } = await import("./btwSession.svelte");
      await openBtwPanel(
        getSelectedCharacterId(),
        activeCharacterState.activeChatIndex,
        arg,
      );
      return pipe;
    }
    //STScript compatibility commands
    case "input": {
      pipe = await alertInput(arg);
      return pipe;
    }
    case "echo":
    case "popup": {
      alertNormal(arg);
      return pipe;
    }
    case "pass": {
      pipe = arg;
      return pipe;
    }
    case "buttons": {
      if (namedArg.labels) {
        try {
          const JSONLabels = JSON.parse(namedArg.labels);
          if (Array.isArray(JSONLabels)) pipe = await alertSelect(JSONLabels);
        } catch (error) {}
      }

      return pipe;
    }
    case "setinput": {
      //NOT IMPLEMENTED
      return false;
    }
    case "speak": {
      if (currentChar.type === "character") {
        await sayTTS(currentChar, arg);
        return pipe;
      }
      if (currentChar.type === "group")
      //NOT IMPLEMENTED
      {
        return pipe;
      }

      return pipe;
    }
    case "send": {
      await saveChatMessage(currentChat.id, {
        role: "user",
        data: arg,
      });
      return pipe;
    }
    case "sendas": {
      //name not implemented
      await saveChatMessage(currentChat.id, {
        role: "char",
        data: arg,
      });
      return pipe;
    }
    case "comment": {
      //works differently, but its close enough
      const addition = `<Comment>\n${arg}\n</Comment>`;
      const messages = activeCharacterState.messages;
      const last = messages[messages.length - 1];
      if (last) {
        last.data += addition;
        await saveChatMessage(currentChat.id, last);
      }
      return pipe;
    }
    case "cut": {
      const messages = activeCharacterState.messages;
      if (arg.includes("-")) {
        const [start, end] = arg.split("-");
        const kept = messages.slice(parseInt(start), parseInt(end));
        const keptIds = new Set(
          kept.map((m) => m.chatId).filter((id): id is string => Boolean(id)),
        );
        await deleteChatMessages(
          currentChat.id,
          messages
            .map((m) => m.chatId)
            .filter(
              (id): id is string => id !== undefined && !keptIds.has(id),
            ),
        );
      } else if (!isNaN(parseInt(arg))) {
        const index = parseInt(arg);
        const target = messages[index];
        if (target?.chatId) {
          await deleteChatMessages(currentChat.id, [target.chatId]);
        }
      } else {
        //For risu, doesn'ts work for STScript
        const id = arg;
        await deleteChatMessages(currentChat.id, [id]);
      }
      return pipe;
    }
    case "del": {
      const size = parseInt(arg);
      if (!isNaN(size)) {
        const messages = activeCharacterState.messages;
        const keepFrom = Math.max(0, messages.length - size);
        await deleteChatMessages(
          currentChat.id,
          messages
            .slice(0, keepFrom)
            .map((m) => m.chatId)
            .filter((id): id is string => Boolean(id)),
        );
      }

      return pipe;
    }
    case "len": {
      try {
        const parsed = JSON.parse(arg);
        if (Array.isArray(parsed)) pipe = parsed.length.toString();
      } catch (error) {}
      return pipe;
    }
    case "multisend": {
      const splited = arg.split("|||");
      let clearMode = false;
      if (splited[0] && splited[0].trim() === "clear") {
        clearMode = true;
        splited.shift();
      }
      for (const e of splited) {
        if (clearMode) {
          await deleteChatMessages(
            currentChat.id,
            activeCharacterState.messages
              .map((m) => m.chatId)
              .filter((id): id is string => Boolean(id)),
          );
        }

        await saveChatMessage(currentChat.id, {
          role: "user",
          data: e,
        });
        await sendChat(-1);
      }
      return "";
    }
    case "setvar": {
      console.log(namedArg, arg);
      const chat = activeCharacterState.activeChat;
      if (!chat) return "";
      chat.scriptstate = chat.scriptstate ?? {};
      chat.scriptstate["$" + namedArg["key"]] = arg;
      console.log(chat.scriptstate);

      void updateActiveChat({ scriptstate: chat.scriptstate });
      return "";
    }
    case "addvar": {
      const chat = activeCharacterState.activeChat;
      if (!chat) return "";
      chat.scriptstate = chat.scriptstate ?? {};
      chat.scriptstate["$" + namedArg["key"]] = (
        Number(chat.scriptstate["$" + namedArg["key"]]) + Number(arg)
      ).toString();

      void updateActiveChat({ scriptstate: chat.scriptstate });
      return "";
    }
    case "getvar": {
      const chat = activeCharacterState.activeChat;
      if (!chat) return "";
      chat.scriptstate = chat.scriptstate ?? {};
      pipe = chat.scriptstate["$" + namedArg["key"]]?.toString() ?? "null";
      return pipe;
    }
    case "test_lorebook": {
      const p = await loadLoreBookV3Prompt();
      console.log(p);
      alertNormal(p.actives.map((e) => e.prompt).join("§"));
      return JSON.stringify(p);
    }
    case "trigger": {
      const triggerChar = activeCharacterState.character;
      if (!triggerChar || (triggerChar as { type?: string }).type === "group") return pipe;

      const triggeredChatId = activeCharacterState.activeChatId;
      const beforeChat = snapshotChatFields(activeCharacterState.activeChat);
      const messageSnapshot = snapshotTriggeredMessages(
        activeCharacterState.messages,
      );
      const triggerResult = await runTrigger(triggerChar, "manual", {
        chat: activeCharacterState.activeChat
          ? ({
              ...activeCharacterState.activeChat,
              message: activeCharacterState.messages,
            } as Chat)
          : undefined,
        manualName: arg,
      });
      if (triggerResult?.chat) {
        const replaced = triggerResult.chat;
        if (
          Array.isArray(replaced.message) &&
          replaced.message !== activeCharacterState.messages
        ) {
          activeCharacterState.messages = replaced.message;
        }
        const chatPatch = diffChatUpdate(beforeChat, replaced);
        if (chatPatch) {
          void updateActiveChat(chatPatch);
        }
      }
      if (triggeredChatId) {
        await commitTriggeredMessages(
          triggeredChatId,
          messageSnapshot,
          activeCharacterState.messages,
        );
      }

      return pipe;
    }
    case "?": {
      alertMd(`
            # /input [text]
            - Show input dialog
            - Return input text
            - Example: /input Hello World
            # /echo [text]
            - Show alert dialog
            - Return input text
            - Example: /echo Hello World
            # /popup [text]
            - Show alert dialog
            - Return input text
            - Example: /popup Hello World
            # /pass [text]
            - Return input text
            - Example: /pass Hello World
            # /buttons [labels]
            - Show select dialog
            - Return selected label
            - Example: /buttons Yes§No
            # /speak [text]
            - Speak text
            - Example: /speak Hello World
            # /send [text]
            - Send text to chat
            - Example: /send Hello World
            # /sendas [text]
            - Send text to chat as character
            - Example: /sendas Hello World
            # /comment [text]
            - Add comment to chat
            - Example: /comment Hello World
            # /cut [index]
            - Cut chat message
            - Example: /cut 1
            # /del [size]
            - Delete chat message
            - Example: /del 1
            # /len [array]
            - Return length of array
            - Example: /len Hello§World
            # /setvar key=[key] [value]
            - Set variable
            - Example: /setvar key=hello world
            # /addvar key=[key] [value]
            - Add value to variable
            - Example: /addvar key=damage 10
            # /getvar key=[key]
            - Get variable
            - Example: /getvar key=damage
            # /trigger [name]
            - Run trigger
            # /?
            - Show help
            `);
      return "help";
    }
  }
  return false;
}

function commandParser(command: string, pipe: string) {
  if (command.startsWith("/")) command = command.slice(1);

  const sliced = command.split(" ").filter((e) => e != "");
  const commandName = sliced[0];
  const argArray: string[] = [];
  const namedArg: { [key: string]: string } = {};
  for (let i = 1; i < sliced.length; i++) {
    if (sliced[i].includes("=")) {
      const [key, value] = sliced[i].split("=");
      namedArg[key] = value;
    } else argArray.push(sliced[i]);
  }

  const arg = argArray
    .join(" ")
    .replace("{{pipe}}", pipe) //STScript compatibility
    .replace("{{slot}}", pipe); //Risu default
  return { commandName, arg, namedArg };
}
