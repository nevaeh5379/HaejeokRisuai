import { z } from "zod";
import {
  activeSelection,
  selectCharacter,
  selectChat,
} from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import {
  diffChatUpdate,
  snapshotChatFields,
} from "src/ts/storage/sql/character/chatPatchDiff";
import {
  commitTriggeredMessages,
  deleteChatMessages,
  loadChatMessages,
  snapshotTriggeredMessages,
} from "../../storage/sql/messagePersistence";
import { v4 } from "uuid";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import { CHARACTER_KEYS } from "@risuai/protocol/domain/character.ts";
import type { GroupChatFields } from "@risuai/protocol/domain/groupChat.ts";
import { GROUP_CHAT_KEYS } from "@risuai/protocol/domain/groupChat.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type { Message, groupChat } from "@risuai/protocol/domain/database.ts";
import { parseJsonValue } from "@risuai/protocol/jsonValue.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { findCharacterIndexbyId } from "../../character/lookup";
import { alertInput, alertMd, alertNormal, alertSelect } from "../../gui/alert";
import { sayTTS } from "../tts/tts";
import { risuChatParser } from "../../parser/parser.svelte";
import { sendChat } from "../index.svelte";
import { loadLoreBookV3Prompt } from "../lorebook/lorebook.svelte";
import { runTrigger } from "../scripts/triggers";

export interface CommandTargetCoordinates {
  characterIndex: number;
  chatIndex: number;
}

type Chat = ChatFields & { message: Message[] };
type CommandRoom = CharacterFields | groupChat;

/**
 * Narrows a field-key list to a non-empty tuple for storage read calls.
 * 저장소 읽기 호출에 사용할 비어 있지 않은 튜플로 필드 키 목록을 좁힙니다.
 */
function nonEmptyReadKeys<K>(keys: readonly K[]): [K, ...K[]] {
  const [first, ...rest] = keys;
  if (first === undefined) throw new Error("Read keys cannot be empty");
  return [first, ...rest];
}

const CHARACTER_READ_KEYS = nonEmptyReadKeys(CHARACTER_KEYS);

const GROUP_READ_KEYS = nonEmptyReadKeys(GROUP_CHAT_KEYS);

/**
 * Builds a domain group room view for callers that do not need hydrated chats.
 * 하이드레이션된 채팅이 필요 없는 호출자를 위해 도메인 그룹 방 뷰를 만듭니다.
 */
function toGroupRoom(fields: GroupChatFields): groupChat {
  return { ...fields, chats: [], chatFolders: [], chatPage: 0 };
}

const CHAT_READ_KEYS: [keyof ChatFields, ...(keyof ChatFields)[]] = [
  "id",
  "characterId",
  "position",
  "lastDate",
  "activeBranchId",
  "note",
  "globalAuthorNoteId",
  "name",
  "localLore",
  "sdData",
  "supaMemoryData",
  "hypaV2Data",
  "lastMemory",
  "suggestMessages",
  "isStreaming",
  "activeStreamingDisplayOptimizationMode",
  "scriptstate",
  "modules",
  "bindedPersona",
  "fmIndex",
  "hypaV3Data",
  "folderId",
  "bookmarks",
  "useLocallySetGlobalVariables",
  "GLGlobalVariables",
  "onboardingDone",
  "btwSessions",
  "activeBtwSessionId",
];

const HELP_MESSAGE = `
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
            `;

interface CommandContext {
  sql: ISqlStorage;
  charId: string;
  currentChar: CommandRoom;
  currentChat: ChatFields;
  messages: Message[];
  chatList: Awaited<ReturnType<ISqlStorage["chat"]["list"]>>;
  chatTarget?: { characterId: string; chatId: string };
}

interface CommandArgs {
  arg: string;
  namedArg: { [key: string]: string };
  pipe: string;
}

type CommandResult = false | string;
type CommandHandler = (
  context: CommandContext,
  args: CommandArgs,
) => CommandResult | Promise<CommandResult>;

const groupRoomTypeSchema = z.object({ type: z.literal("group") });

async function readCommandRoom(
  sql: ISqlStorage,
  charId: string,
): Promise<CommandRoom | null> {
  try {
    const fields = await sql.character.read(charId, ...CHARACTER_READ_KEYS);
    if (groupRoomTypeSchema.safeParse(fields).success) {
      return toGroupRoom(await sql.group.read(charId, ...GROUP_READ_KEYS));
    }
    return fields;
  } catch {
    try {
      return toGroupRoom(await sql.group.read(charId, ...GROUP_READ_KEYS));
    } catch {
      return null;
    }
  }
}

async function selectTargetCharacter(
  sql: ISqlStorage,
  characterIndex: number,
): Promise<void> {
  if (characterIndex < 0) return;
  const items = await sql.character.list({ offset: characterIndex, limit: 1 });
  const selected = items.at(0);
  if (selected?.chaId) selectCharacter(selected.chaId);
}

function selectTargetChat(
  chatList: Awaited<ReturnType<ISqlStorage["chat"]["list"]>>,
  chatIndex: number,
): void {
  if (chatIndex < 0) return;
  const targetChat = chatList.at(chatIndex);
  if (targetChat && targetChat.id !== activeSelection.chatId) {
    selectChat(targetChat.id);
  }
}

async function resolveCommandContext(
  target?: CommandTargetCoordinates,
): Promise<CommandContext | null> {
  const sql = await getSqlStorage();
  if (target) await selectTargetCharacter(sql, target.characterIndex);
  const charId = activeSelection.chaId;
  if (!charId) return null;
  const currentChar = await readCommandRoom(sql, charId);
  if (!currentChar) return null;
  const chatList = await sql.chat.list(charId);
  if (target) selectTargetChat(chatList, target.chatIndex);
  const chatId = activeSelection.chatId;
  if (!chatId) return null;
  const currentChat = await sql.chat.read(chatId, ...CHAT_READ_KEYS);
  if (!currentChat.id) return null;
  const messages = await loadChatMessages(sql, currentChat.id);
  const chatTarget =
    currentChar.chaId && currentChat.id
      ? { characterId: currentChar.chaId, chatId: currentChat.id }
      : undefined;
  return {
    sql,
    charId,
    currentChar,
    currentChat,
    messages,
    chatList,
    chatTarget,
  };
}

function collectMessageIds(
  messages: readonly Message[],
  exclude?: ReadonlySet<string>,
): string[] {
  const ids: string[] = [];
  for (const message of messages) {
    if (message.chatId && !exclude?.has(message.chatId)) {
      ids.push(message.chatId);
    }
  }
  return ids;
}

function parseStringArray(raw: string): string[] | null {
  try {
    const rawParsed: unknown = JSON.parse(raw);
    const value = parseJsonValue(rawParsed);
    if (!Array.isArray(value)) return null;
    return value.map((item) => (typeof item === "string" ? item : String(item)));
  } catch {
    return null;
  }
}

async function handleBtw(
  context: CommandContext,
  args: CommandArgs,
): Promise<CommandResult> {
  const { openBtwPanel } = await import("../btw/btwSession.svelte");
  const characterIndex = await findCharacterIndexbyId(context.charId);
  const chatIndex = context.chatList.findIndex(
    (c) => c.id === context.currentChat.id,
  );
  await openBtwPanel(characterIndex, chatIndex, args.arg);
  return args.pipe;
}

async function handleButtons(
  _context: CommandContext,
  args: CommandArgs,
): Promise<CommandResult> {
  const labels = args.namedArg.labels;
  if (!labels) return args.pipe;
  const parsedLabels = parseStringArray(labels);
  if (!parsedLabels) return args.pipe;
  return await alertSelect(parsedLabels);
}

async function handleSend(
  context: CommandContext,
  args: CommandArgs,
  role: "user" | "char",
): Promise<CommandResult> {
  const sql = await getSqlStorage();
  await sql.message.create(context.currentChat.id, {
    chatId: v4(),
    illustrations: [],
    role,
    data: args.arg,
    saying: "",
    time: Date.now(),
    generationInfo: {},
    promptInfo: {},
    name: "",
    otherUser: false,
    disabled: false,
    isComment: false,
  });
  return args.pipe;
}

async function handleSpeak(
  context: CommandContext,
  args: CommandArgs,
): Promise<CommandResult> {
  if (context.currentChar.type === "character") {
    await sayTTS(context.currentChar, args.arg);
  }
  return args.pipe;
}

async function handleComment(
  context: CommandContext,
  args: CommandArgs,
): Promise<CommandResult> {
  const addition = `<Comment>\n${args.arg}\n</Comment>`;
  const last = context.messages.at(-1);
  if (last) {
    last.data += addition;
    const sql = await getSqlStorage();
    await sql.message.update(last.chatId, { data: last.data });
  }
  return args.pipe;
}

async function handleCut(
  context: CommandContext,
  args: CommandArgs,
): Promise<CommandResult> {
  if (args.arg.includes("-")) {
    const [start, end] = args.arg.split("-");
    const kept = context.messages.slice(Number.parseInt(start), Number.parseInt(end));
    const keptIds = new Set(collectMessageIds(kept));
    await deleteChatMessages(
      context.currentChat.id,
      collectMessageIds(context.messages, keptIds),
    );
  } else if (!Number.isNaN(Number.parseInt(args.arg))) {
    const target = context.messages.at(Number.parseInt(args.arg));
    if (target?.chatId) {
      await deleteChatMessages(context.currentChat.id, [target.chatId]);
    }
  } else {
    await deleteChatMessages(context.currentChat.id, [args.arg]);
  }
  return args.pipe;
}

async function handleDelete(
  context: CommandContext,
  args: CommandArgs,
): Promise<CommandResult> {
  const size = Number.parseInt(args.arg);
  if (!Number.isNaN(size)) {
    const keepFrom = Math.max(0, context.messages.length - size);
    await deleteChatMessages(
      context.currentChat.id,
      collectMessageIds(context.messages.slice(0, keepFrom)),
    );
  }
  return args.pipe;
}

function handleLength(
  _context: CommandContext,
  args: CommandArgs,
): CommandResult {
  try {
    const parsed: unknown = JSON.parse(args.arg);
    if (Array.isArray(parsed)) return parsed.length.toString();
  } catch {
    // Invalid JSON leaves the pipe unchanged.
  }
  return args.pipe;
}

async function clearAllMessages(context: CommandContext): Promise<void> {
  await deleteChatMessages(
    context.currentChat.id,
    collectMessageIds(context.messages),
  );
}

async function handleMultiSend(
  context: CommandContext,
  args: CommandArgs,
): Promise<CommandResult> {
  const splited = args.arg.split("|||");
  const clearMode = splited.at(0)?.trim() === "clear";
  if (clearMode) splited.shift();
  for (const entry of splited) {
    if (clearMode) await clearAllMessages(context);
    const sql = await getSqlStorage();
    await sql.message.create(context.currentChat.id, {
      chatId: v4(),
      illustrations: [],
      role: "user",
      data: entry,
      saying: "",
      time: Date.now(),
      generationInfo: {},
      promptInfo: {},
      name: "",
      otherUser: false,
      disabled: false,
      isComment: false,
    });
    await sendChat(-1);
  }
  return "";
}

async function handleSetVar(
  context: CommandContext,
  args: CommandArgs,
): Promise<CommandResult> {
  console.log(args.namedArg, args.arg);
  const scriptstate = context.currentChat.scriptstate ?? {};
  scriptstate["$" + args.namedArg["key"]] = args.arg;
  await context.sql.chat.update(context.currentChat.id, { scriptstate });
  return "";
}

async function handleAddVar(
  context: CommandContext,
  args: CommandArgs,
): Promise<CommandResult> {
  const scriptstate = context.currentChat.scriptstate ?? {};
  const key = "$" + args.namedArg["key"];
  scriptstate[key] = (Number(scriptstate[key]) + Number(args.arg)).toString();
  await context.sql.chat.update(context.currentChat.id, { scriptstate });
  return "";
}

function handleGetVar(
  context: CommandContext,
  args: CommandArgs,
): CommandResult {
  const scriptstate = context.currentChat.scriptstate ?? {};
  return scriptstate["$" + args.namedArg["key"]]?.toString() ?? "null";
}

async function handleTestLorebook(): Promise<CommandResult> {
  const p = await loadLoreBookV3Prompt();
  console.log(p);
  alertNormal(p.actives.map((e) => e.prompt).join("§"));
  return JSON.stringify(p);
}

async function handleTrigger(
  context: CommandContext,
  args: CommandArgs,
): Promise<CommandResult> {
  const triggerChar = context.currentChar;
  if (triggerChar.type === "group") return args.pipe;
  const triggeredChatId = context.currentChat.id;
  const beforeChat = snapshotChatFields(context.currentChat);
  const messageSnapshot = snapshotTriggeredMessages(context.messages);
  const chat: Chat = { ...context.currentChat, message: context.messages };
  const triggerResult = await runTrigger(triggerChar, "manual", {
    chat,
    manualName: args.arg,
  });
  if (triggerResult?.chat) {
    const replaced = triggerResult.chat;
    if (Array.isArray(replaced.message)) {
      context.messages = replaced.message;
    }
    const chatPatch = diffChatUpdate(beforeChat, replaced);
    if (chatPatch) await context.sql.chat.update(triggeredChatId, chatPatch);
  }
  await commitTriggeredMessages(
    triggeredChatId,
    messageSnapshot,
    context.messages,
  );
  return args.pipe;
}

function handleHelp(): CommandResult {
  alertMd(HELP_MESSAGE);
  return "help";
}

const COMMAND_HANDLERS: { [key: string]: CommandHandler | undefined } = {
  btw: handleBtw,
  input: async (_context, args) => await alertInput(args.arg),
  echo: (_context, args) => {
    alertNormal(args.arg);
    return args.pipe;
  },
  popup: (_context, args) => {
    alertNormal(args.arg);
    return args.pipe;
  },
  pass: (_context, args) => args.arg,
  buttons: handleButtons,
  setinput: () => false,
  speak: handleSpeak,
  send: (context, args) => handleSend(context, args, "user"),
  sendas: (context, args) => handleSend(context, args, "char"),
  comment: handleComment,
  cut: handleCut,
  del: handleDelete,
  len: handleLength,
  multisend: handleMultiSend,
  setvar: handleSetVar,
  addvar: handleAddVar,
  getvar: handleGetVar,
  test_lorebook: handleTestLorebook,
  trigger: handleTrigger,
  "?": handleHelp,
};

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
    pipe = result;
  }
  return pipe;
}

async function processCommand(
  command: string,
  pipe: string,
  target?: CommandTargetCoordinates,
): Promise<false | string> {
  const context = await resolveCommandContext(target);
  if (!context) return false;
  const { commandName, arg, namedArg } = commandParser(command, pipe);
  const resolvedArg = arg || pipe;
  const parsedArg = risuChatParser(resolvedArg, {
    chara: context.currentChar,
    chatTarget: context.chatTarget,
  });
  const named: { [key: string]: string } = {};
  for (const key of Object.keys(namedArg)) {
    named[key] = risuChatParser(namedArg[key], {
      chara: context.currentChar,
      chatTarget: context.chatTarget,
    });
  }
  const handler = COMMAND_HANDLERS[commandName];
  if (!handler) return false;
  return await handler(context, { arg: parsedArg, namedArg: named, pipe });
}

function commandParser(command: string, pipe: string) {
  const normalized = command.startsWith("/") ? command.slice(1) : command;
  const sliced = normalized.split(" ").filter((e) => e !== "");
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
    .replace("{{pipe}}", pipe)
    .replace("{{slot}}", pipe);
  return { commandName, arg, namedArg };
}
