import { parseKeyValue } from "../util";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";
import type { ChatFields, ExactChatUpdate } from "@risuai/protocol/domain/chat.ts";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";

/** Explicit data required to resolve chat variables without global caches. */
export type ChatVarSnapshot = {
  character: Pick<CharacterFields, "defaultVariables">;
  chat: Pick<
    ChatFields,
    "scriptstate" | "GLGlobalVariables" | "useLocallySetGlobalVariables"
  >;
  templateDefaultVariables?: string;
  globalChatVariables?: Record<string, string>;
};

/** Execution target optionally carrying an explicit chat variable snapshot. */
export type ChatVarTarget = ChatExecutionTarget & Partial<ChatVarSnapshot>;

function persistActiveChat<T extends ExactChatUpdate<T>>(patch: T): void {
  const chatId = activeSelection.chatId;
  if (!chatId) return;
  void (async () => {
    const sql = await getSqlStorage();
    await sql.chat.update(chatId, patch);
  })();
}

function isActiveTarget(target?: ChatVarTarget): boolean {
  return (
    !target ||
    (target.characterId === activeSelection.chaId &&
      target.chatId === activeSelection.chatId)
  );
}

function resolveVariableTarget(
  target?: ChatVarTarget,
): ChatVarSnapshot | null {
  if (!isActiveTarget(target)) return null;
  if (!target?.character || !target.chat) return null;
  return {
    character: target.character,
    chat: target.chat,
    templateDefaultVariables: target.templateDefaultVariables,
    globalChatVariables: target.globalChatVariables,
  };
}

export function getChatVar(
  key: string,
  target?: ChatVarTarget,
): string {
  const resolved = resolveVariableTarget(target);
  if (!resolved) return "null";

  const { character: char, chat } = resolved;
  const state = chat.scriptstate?.["$" + key];
  if (state === undefined || state === null) {
    const defaultVariables = parseKeyValue(char.defaultVariables ?? "").concat(
      parseKeyValue(resolved.templateDefaultVariables ?? ""),
    );
    const findResult = defaultVariables.find((f) => {
      return f[0] === key;
    });
    if (findResult) return findResult[1];

    return "null";
  }
  return state.toString();
}

export function setChatVar(
  key: string,
  value: string,
  target?: ChatVarTarget,
): boolean {
  const resolved = resolveVariableTarget(target);
  if (!resolved) {
    if (!isActiveTarget(target)) return false;
    const chatId = target?.chatId ?? activeSelection.chatId;
    if (!chatId) return false;
    void (async () => {
      try {
        const sql = await getSqlStorage();
        const fields = await sql.chat.read(chatId, "scriptstate");
        if (fields.scriptstate?.["$" + key] === value) return;
        const scriptstate = { ...(fields.scriptstate ?? {}) };
        scriptstate["$" + key] = value;
        await sql.chat.update(chatId, { scriptstate });
      } catch {
        // Ignore persistence errors from fire-and-forget variable writes.
      }
    })();
    return true;
  }

  const { chat } = resolved;
  const scriptstate = { ...(chat.scriptstate ?? {}) };

  const stateKey = "$" + key;
  if (scriptstate[stateKey] === value) return false;

  scriptstate[stateKey] = value;
  chat.scriptstate = scriptstate;
  persistActiveChat({ scriptstate });
  return true;
}

function getCurrentChatForVars(target?: ChatVarTarget) {
  return resolveVariableTarget(target)?.chat;
}

export function getGLChatVar(
  key: string,
  target?: ChatVarTarget,
): string | undefined {
  return getCurrentChatForVars(target)?.GLGlobalVariables?.[key];
}

export function setGLChatVar(
  key: string,
  value: string,
  target?: ChatVarTarget,
): boolean {
  const chat = getCurrentChatForVars(target);
  if (!chat) return false;

  const globals = { ...(chat.GLGlobalVariables ?? {}) };
  if (globals[key] === value) return false;

  globals[key] = value;
  chat.GLGlobalVariables = globals;
  persistActiveChat({ GLGlobalVariables: globals });
  return true;
}

export function getGlobalChatVar(
  key: string,
  target?: ChatVarTarget,
): string {
  const requestValue = target?.globalVariables?.[key];
  if (requestValue !== undefined) return requestValue;
  const localValue = getGLChatVar(key, target);
  if (localValue !== undefined) return localValue;

  return target?.globalChatVariables?.[key] ?? "null";
}

export function setGlobalChatVar(
  key: string,
  value: string,
  target?: ChatVarTarget,
): boolean {
  const resolved = resolveVariableTarget(target);
  if (resolved?.chat.useLocallySetGlobalVariables) {
    return setGLChatVar(key, value, target);
  }

  if (!resolved) {
    if (!isActiveTarget(target)) return false;
    const chatId = target?.chatId ?? activeSelection.chatId;
    if (!chatId) return false;
    void (async () => {
      try {
        const sql = await getSqlStorage();
        const [chatFields, currentGlobals] = await Promise.all([
          sql.chat.read(
            chatId,
            "useLocallySetGlobalVariables",
            "GLGlobalVariables",
          ),
          sql.setting.get("globalChatVariables"),
        ]);
        const localGlobals = { ...(chatFields.GLGlobalVariables ?? {}) };
        if (chatFields.useLocallySetGlobalVariables) {
          localGlobals[key] = value;
          await sql.chat.update(chatId, { GLGlobalVariables: localGlobals });
          return;
        }
        if (key in localGlobals) {
          delete localGlobals[key];
          await sql.chat.update(chatId, { GLGlobalVariables: localGlobals });
        }
        if ((currentGlobals ?? {})[key] === value) return;
        await sql.setting.set("globalChatVariables", {
          ...(currentGlobals ?? {}),
          [key]: value,
        });
      } catch {
        // Ignore persistence errors from fire-and-forget variable writes.
      }
    })();
    return true;
  }

  const { chat } = resolved;
  if (chat.useLocallySetGlobalVariables) {
    return setGLChatVar(key, value, target);
  }

  if (chat.GLGlobalVariables && key in chat.GLGlobalVariables) {
    const globals = { ...chat.GLGlobalVariables };
    delete globals[key];
    chat.GLGlobalVariables = globals;
    persistActiveChat({ GLGlobalVariables: globals });
  }

  const globals = { ...(target?.globalChatVariables ?? {}) };
  if (globals[key] === value) return false;
  globals[key] = value;
  if (target) target.globalChatVariables = globals;
  void (async () => {
    try {
      const sql = await getSqlStorage();
      await sql.setting.set("globalChatVariables", globals);
    } catch {
      // Ignore persistence errors from fire-and-forget variable writes.
    }
  })();
  return true;
}

export function isLocallyHandledGlobalChatVar(
  key: string,
  target?: ChatVarTarget,
): boolean {
  return getGLChatVar(key, target) !== undefined;
}

export function removeLocallyHandledGlobalChatVar(
  key: string,
  target?: ChatVarTarget,
): boolean {
  const chat = getCurrentChatForVars(target);
  if (chat) {
    if (!chat.GLGlobalVariables || !(key in chat.GLGlobalVariables)) {
      return false;
    }

    const globals = { ...chat.GLGlobalVariables };
    delete globals[key];
    chat.GLGlobalVariables = globals;
    persistActiveChat({ GLGlobalVariables: globals });
    return true;
  }

  if (!isActiveTarget(target)) return false;
  const chatId = target?.chatId ?? activeSelection.chatId;
  if (!chatId) return false;
  void (async () => {
    try {
      const sql = await getSqlStorage();
      const fields = await sql.chat.read(chatId, "GLGlobalVariables");
      if (!fields.GLGlobalVariables || !(key in fields.GLGlobalVariables)) {
        return;
      }
      const globals = { ...fields.GLGlobalVariables };
      delete globals[key];
      await sql.chat.update(chatId, { GLGlobalVariables: globals });
    } catch {
      // Ignore persistence errors from fire-and-forget variable writes.
    }
  })();
  return true;
}
