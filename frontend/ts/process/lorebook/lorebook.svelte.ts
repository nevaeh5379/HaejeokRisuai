import {
  getChatVar,
  loadChatVarTarget,
  setChatVar,
  type ChatVarTarget,
} from "../../parser/chatVar.svelte";
import type { Message, loreBook } from "@risuai/protocol/domain/database.ts";
import type {
  CharacterFields as CharacterFieldMap,
} from "@risuai/protocol/domain/character.ts";
import { CHARACTER_KEYS } from "@risuai/protocol/domain/character.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { loadChatDataForTarget } from "../coldstorage/coldstorage.svelte";
import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";
import { countTokenTexts } from "../../tokenizer/tokenizer";
import { risuChatParser } from "../../parser/parser.svelte";
import { getUserName, pickHashRand, selectSingleFile } from "../../util/util";
import { alertError, alertNormal } from "../../gui/alert";
import { language } from "../../../lang";
import { downloadFile, forageStorage } from "../../core/globalApi.svelte";
import { getModuleLorebooks } from "../modules/modules";
import { CCardLib } from "@risuai/ccardlib";
import { v4 } from "uuid";
import { isNodeServer } from "../../core/platform";
import { NodeStorage } from "../../storage/files/nodeStorage";
import {
  prepareLoreEntriesForServer,
  type PreparedServerLoreEntry,
} from "./loreServerPrepare";

type Chat = ChatFields & { message: Message[] };

const CHARACTER_READ_KEYS = [...CHARACTER_KEYS] as [
  keyof CharacterFieldMap,
  ...(keyof CharacterFieldMap)[],
];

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

export async function addLorebook(type: number) {
  const sql = await getSqlStorage();
  const chaId = activeSelection.chaId;
  if (!chaId) return;
  if (type === 0) {
    const char = await sql.character.read(chaId, "globalLore");
    const globalLore = [...(char.globalLore ?? [])];
    globalLore.push({
      key: "",
      comment: `New Lore ${globalLore.length + 1}`,
      content: "",
      mode: "normal",
      insertorder: 100,
      alwaysActive: false,
      secondkey: "",
      selective: false,
    });
    await sql.character.update(chaId, { globalLore });
  } else {
    const chatId = activeSelection.chatId;
    if (!chatId) return;
    const chat = await sql.chat.read(chatId, "localLore");
    const localLore = [...(chat.localLore ?? [])];
    localLore.push({
      key: "",
      comment: `New Lore ${localLore.length + 1}`,
      content: "",
      mode: "normal",
      insertorder: 100,
      alwaysActive: false,
      secondkey: "",
      selective: false,
    });
    await sql.chat.update(chatId, { localLore });
  }
}

export async function addLorebookFolder(type: number) {
  const sql = await getSqlStorage();
  const chaId = activeSelection.chaId;
  if (!chaId) return;
  const id = v4();
  if (type === 0) {
    const char = await sql.character.read(chaId, "globalLore");
    const globalLore = [...(char.globalLore ?? [])];
    globalLore.push({
      key: "\uf000folder:" + id,
      comment: `New Folder`,
      content: "",
      mode: "folder",
      insertorder: 100,
      alwaysActive: false,
      secondkey: "",
      selective: false,
    });
    await sql.character.update(chaId, { globalLore });
  } else {
    const chatId = activeSelection.chatId;
    if (!chatId) return;
    const chat = await sql.chat.read(chatId, "localLore");
    const localLore = [...(chat.localLore ?? [])];
    localLore.push({
      key: "\uf000folder:" + id,
      comment: `New Folder`,
      content: "",
      mode: "folder",
      insertorder: 100,
      alwaysActive: false,
      secondkey: "",
      selective: false,
    });
    await sql.chat.update(chatId, { localLore });
  }
}

export async function loadLoreBookV3Prompt(
  target?: ChatExecutionTarget,
  generation?: {
    chat?: Chat;
    moduleIds?: string[];
    chatVariables?: Record<string, string>;
    /**
     * Evaluates historical illustration lore without writing persistent activation chat variables.
     *
     * 한국어: 활성화 관련 영구 채팅 변수를 기록하지 않고 과거 삽화 장면의 로어를 평가하는 옵션.
     */
    readOnly?: boolean;
  },
) {
  const activeChaId = activeSelection.chaId;
  const activeChatId = activeSelection.chatId;
  const targetActive =
    !target ||
    (target.characterId === activeChaId && target.chatId === activeChatId);
  let char: CharacterFieldMap | null;
  let resolvedChat: Chat | null;
  if (targetActive) {
    if (!activeChaId || !activeChatId) {
      char = null;
      resolvedChat = null;
    } else {
      const sql = await getSqlStorage();
      const [charFields, chatFields, messages] = await Promise.all([
        sql.character
          .read(activeChaId, ...CHARACTER_READ_KEYS)
          .catch(() => null),
        sql.chat.read(activeChatId, ...CHAT_READ_KEYS).catch(() => null),
        sql.message
          .list(activeChatId, { mode: "full" })
          .catch(() => [] as Message[]),
      ]);
      char = (charFields ?? null) as CharacterFieldMap | null;
      resolvedChat = chatFields
        ? ({ ...chatFields, message: messages } as Chat)
        : null;
    }
  } else {
    const data = await loadChatDataForTarget(
      target.characterId,
      target.chatId,
    );
    char = (data?.characterFields as CharacterFieldMap | null) ?? null;
    resolvedChat = data
      ? ({ ...data.chatFields, message: data.messages } as Chat)
      : null;
  }
  if (!char) {
    throw new Error(
      target
        ? `Chat target not found: ${target.characterId}/${target.chatId}`
        : "No chat is selected",
    );
  }
  if (!resolvedChat?.id) {
    throw new Error(
      target
        ? `Chat target not found: ${target.characterId}/${target.chatId}`
        : "No chat is selected",
    );
  }
  const targetChar = char;
  const sourceChat = generation?.chat ?? resolvedChat;
  const chatVarTarget: ChatVarTarget = await loadChatVarTarget(
    {
      ...(target ?? {}),
      characterId: targetChar.chaId,
      chatId: resolvedChat.id,
      authorNoteContent: target?.authorNoteContent,
      globalVariables: generation?.chatVariables ?? target?.globalVariables,
    },
    {
      character: targetChar,
      chat: sourceChat,
    },
  );
  const userName = await getUserName(chatVarTarget);
  const characterLore = targetChar.globalLore ?? [];
  const chatLore = sourceChat.localLore ?? [];
  const moduleLorebook = await getModuleLorebooks(
    targetChar,
    generation?.moduleIds,
  );
  const fullLore = safeStructuredClone(
    characterLore.concat(chatLore).concat(moduleLorebook),
  );
  const currentChat = sourceChat.message;
  const sql = await getSqlStorage();
  const globalSettings = await sql.setting.getMany([
    "loreBookDepth",
    "loreBookToken",
  ]);
  const loreDepth =
    targetChar.loreSettings?.scanDepth ?? globalSettings.loreBookDepth ?? 5;
  const loreToken =
    targetChar.loreSettings?.tokenBudget ?? globalSettings.loreBookToken ?? 800;
  const sayingIds = [
    ...new Set(
      currentChat
        .map((message) => message.saying)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const characterNamesById = new Map<string, string>();
  if (sayingIds.length > 0) {
    const namedCharacters = await sql.character
      .readMany(sayingIds, ["name"])
      .catch(() => []);
    for (const namedCharacter of namedCharacters) {
      characterNamesById.set(namedCharacter.chaId, namedCharacter.name);
    }
  }
  const fullWordMatchingSetting =
    targetChar.loreSettings?.fullWordMatching ?? false;
  const chatLength = currentChat.length + 1; //includes first message
  const recursiveScanning = targetChar.loreSettings?.recursiveScanning ?? true;
  const resolveMessageDisplayName = (msg: Message) => {
    if (msg.name) return msg.name;
    if (msg.saying) {
      const found = characterNamesById.get(msg.saying);
      if (found) return found;
    }
    return targetChar.name;
  };
  const recursivePrompt: {
    prompt: string;
    source: string;
    data: string;
  }[] = [];
  const matchLog: {
    prompt: string;
    source: string;
    activated: string;
  }[] = [];

  type LoreMatchRequest = {
    keys: string[];
    searchDepth: number;
    regex: boolean;
    fullWordMatching: boolean;
    all?: boolean;
    dontSearchWhenRecursive: boolean;
  };
  type LoreMatchResult = {
    matched: boolean;
    logs: { prompt: string; source: string; activated: string }[];
  };
  let precomputedMatchResults: Map<string, LoreMatchResult> | null = null;
  const loreMatchCacheKey = (arg: LoreMatchRequest) =>
    JSON.stringify([
      arg.keys.map((key) => key.trim()).filter(Boolean),
      arg.searchDepth,
      arg.regex,
      arg.fullWordMatching,
      arg.all ?? false,
      arg.dontSearchWhenRecursive,
    ]);

  const searchMatch = (messages: Message[], arg: LoreMatchRequest) => {
    const precomputed = precomputedMatchResults?.get(loreMatchCacheKey(arg));
    if (precomputed) {
      matchLog.push(...precomputed.logs);
      return precomputed.matched;
    }
    const sliced = messages.slice(
      messages.length - arg.searchDepth,
      messages.length,
    );
    const newKeys = [];
    for (const key of arg.keys) {
      const trimmed = key.trim();
      if (trimmed.length > 0) newKeys.push(trimmed);
    }
    arg.keys = newKeys;
    let mList: {
      source: string;
      prompt: string;
      data: string;
    }[] = sliced
      .map((msg, i) => {
        if (msg.role === "user") {
          return {
            source: `message ${i} by user`,
            prompt: `\x01{{${userName}}}:` + msg.data + "\x01",
            data: msg.data,
          };
        } else {
          return {
            source: `message ${i} by char`,
            prompt:
              `\x01{{${resolveMessageDisplayName(msg)}}}:` +
              msg.data +
              "\x01",
            data: msg.data,
          };
        }
      })
      .concat(
        arg.dontSearchWhenRecursive
          ? []
          : recursivePrompt.map((msg) => {
              return {
                source: "lorebook " + msg.source,
                prompt: msg.prompt,
                data: msg.data,
              };
            }),
      );

    if (arg.regex) {
      const regexes: { regex: RegExp; source: string }[] = [];
      for (const regexString of arg.keys) {
        const parsed = regexString.match(/^\/([\s\S]*)\/([dgimsuvy]*)$/);
        if (!parsed) return false;

        const [, pattern, flags] = parsed;

        try {
          regexes.push({
            regex: new RegExp(pattern, flags),
            source: regexString,
          });
        } catch (error) {
          return false;
        }
      }
      for (const mText of mList) {
        for (const { regex, source } of regexes) {
          regex.lastIndex = 0;
          if (regex.test(mText.data)) {
            matchLog.push({
              prompt: mText.prompt,
              source: mText.source,
              activated: source,
            });
            return true;
          }
        }
      }

      return false;
    }

    mList = mList.map((m) => {
      return {
        source: m.source,
        prompt: m.prompt
          .toLocaleLowerCase()
          .replace(/\{\{\/\/(.+?)\}\}/g, "")
          .replace(/\{\{comment:(.+?)\}\}/g, ""),
        data: m.data
          .toLocaleLowerCase()
          .replace(/\{\{\/\/(.+?)\}\}/g, "")
          .replace(/\{\{comment:(.+?)\}\}/g, ""),
      };
    });

    const allMode = arg.all ?? false;
    let allModeMatched = true;

    for (const m of mList) {
      let mText = m.data;
      if (arg.fullWordMatching) {
        const splited = mText.split(" ");
        for (const key of arg.keys) {
          if (splited.includes(key.toLocaleLowerCase())) {
            matchLog.push({
              prompt: m.prompt,
              source: m.source,
              activated: key,
            });
            if (!allMode) return true;
          } else if (allMode) allModeMatched = false;
        }
      } else {
        mText = mText.replace(/ /g, "");
        for (const key of arg.keys) {
          const realKey = key.toLocaleLowerCase().replace(/ /g, "");
          if (mText.includes(realKey)) {
            matchLog.push({
              prompt: m.prompt,
              source: m.source,
              activated: key,
            });
            if (!allMode) return true;
          } else if (allMode) allModeMatched = false;
        }
      }
    }
    if (allMode && allModeMatched) return true;

    return false;
  };

  async function prepareServerLoreMatches() {
    if (recursiveScanning || !isNodeServer) return;
    if (!(forageStorage.realStorage instanceof NodeStorage)) return;
    if (fullLore.some((lore) => lore.mode === "child")) return;

    const requests = new Map<string, LoreMatchRequest>();
    try {
      for (const lore of fullLore) {
        if (!lore.alwaysActive && !lore.key) continue;
        if (
          lore.content.split("\n").some((line) => line.trim().startsWith("@@@"))
        ) {
          return;
        }
        let scanDepth = loreDepth;
        let fullWordMatching = fullWordMatchingSetting;
        let dontSearchWhenRecursive = false;
        let unsafeRecursiveOverride = false;
        const searchQueries: Array<{ keys: string[]; all?: boolean }> = [];

        CCardLib.decorator.parse(lore.content, (name, arg) => {
          if (name === "scan_depth") scanDepth = parseInt(arg[0]);
          else if (name === "additional_keys" || name === "exclude_keys") {
            searchQueries.push({ keys: arg });
          } else if (name === "exclude_keys_all") {
            searchQueries.push({ keys: arg, all: true });
          } else if (name === "match_full_word") fullWordMatching = true;
          else if (name === "match_partial_word") fullWordMatching = false;
          else if (name === "no_recursive_search") {
            dontSearchWhenRecursive = true;
          } else if (name === "recursive") unsafeRecursiveOverride = true;

          return;
        });

        if (unsafeRecursiveOverride || !Number.isFinite(scanDepth)) return;
        if (!lore.alwaysActive) {
          searchQueries.push({ keys: lore.key.split(",") });
          if (lore.secondkey && lore.selective) {
            searchQueries.push({ keys: lore.secondkey.split(",") });
          }
        }
        for (const query of searchQueries) {
          const request: LoreMatchRequest = {
            keys: query.keys,
            searchDepth: scanDepth,
            regex: lore.useRegex ?? false,
            fullWordMatching,
            all: query.all,
            dontSearchWhenRecursive,
          };
          requests.set(loreMatchCacheKey(request), request);
        }
      }
    } catch {
      return;
    }

    if (requests.size === 0) return;
    let maxDepth = 0;
    const requestKeys: string[] = [];
    const requestValues: LoreMatchRequest[] = [];
    for (const [key, request] of requests.entries()) {
      requestKeys.push(key);
      requestValues.push(request);
      if (request.searchDepth > maxDepth) maxDepth = request.searchDepth;
    }
    const messages = (maxDepth > 0 ? currentChat.slice(-maxDepth) : []).map(
      (msg) => ({
        role: msg.role,
        data: msg.data,
        displayName: resolveMessageDisplayName(msg),
      }),
    );

    try {
      const results = await forageStorage.realStorage.loreMatchBatch({
        messages,
        requests: requestValues,
        username: userName,
        charName: targetChar.name,
      });
      if (results.length !== requestKeys.length) return;
      precomputedMatchResults = new Map(
        requestKeys.map((key, index) => [key, results[index]]),
      );
    } catch (error) {
      console.warn("Server lore matching failed; using browser matcher", error);
    }
  }

  async function prepareServerRecursiveLore(): Promise<{
    entries: Map<number, PreparedServerLoreEntry>;
    activatedIndexes: number[];
    logs: LoreMatchResult["logs"];
  } | null> {
    if (!recursiveScanning || !isNodeServer) return null;
    if (!(forageStorage.realStorage instanceof NodeStorage)) return null;

    const prepared = prepareLoreEntriesForServer(fullLore, {
      scanDepth: loreDepth,
      fullWordMatching: fullWordMatchingSetting,
      recursiveScanning,
      chatLength,
      greetingIndex: (sourceChat.fmIndex ?? -1) + 1,
    });
    if (!prepared) return null;

    const maxDepth = Math.max(...prepared.map((entry) => entry.scanDepth), 0);
    const messages = (maxDepth > 0 ? currentChat.slice(-maxDepth) : []).map(
      (msg) => ({
        role: msg.role,
        data: msg.data,
        displayName: resolveMessageDisplayName(msg),
      }),
    );

    try {
      const result = await forageStorage.realStorage.loreResolve({
        messages,
        entries: prepared,
        username: userName,
        charName: targetChar.name,
      });
      return {
        entries: new Map(prepared.map((entry) => [entry.index, entry])),
        activatedIndexes: result.activatedIndexes,
        logs: result.logs,
      };
    } catch (error) {
      console.warn(
        "Server recursive lore resolution failed; using browser engine",
        error,
      );
      return null;
    }
  }

  const serverRecursiveLore = await prepareServerRecursiveLore();
  if (!serverRecursiveLore) await prepareServerLoreMatches();

  const selectedTokens = 0;
  const selectedCount = 0;
  const addedKeys: string[] = [];
  const logs: {
    key: string;
    content: string;
    comment: string;
    mode: string;
    reason: string;
  }[] = [];

  const loreOrder: {
    order: number;
    type: "character" | "chat" | "module";
    lore: loreBook;
    index: number;
  }[] = [];

  let matching = !serverRecursiveLore;
  const actives: {
    depth: number;
    pos: string;
    prompt: string;
    role: "system" | "user" | "assistant";
    order: number;
    tokens: number;
    priority: number;
    source: string;
    inject: {
      operation: "append" | "prepend" | "replace";
      location: string;
      param: string;
      lore: boolean;
    } | null;
  }[] = [];
  const activatedIndexes: number[] = [];
  const activeTokenTexts: string[] = [];
  const disabledUIPrompts: string[] = [];
  const matchTimes = 0;

  if (serverRecursiveLore) {
    matchLog.push(...serverRecursiveLore.logs);
    for (const index of serverRecursiveLore.activatedIndexes) {
      const entry = serverRecursiveLore.entries.get(index);
      if (!entry) continue;
      activeTokenTexts.push(
        risuChatParser(entry.content, {
          chara: targetChar,
          chatTarget: chatVarTarget,
          userName,
          moduleLorebooks: moduleLorebook,
        }),
      );
      actives.push({
        depth: entry.depth,
        pos: entry.pos,
        prompt: entry.content,
        role: entry.role,
        order: entry.order,
        tokens: 0,
        priority: entry.priority,
        source: entry.source,
        inject: entry.inject,
      });
      activatedIndexes.push(index);
    }
  }

  while (matching) {
    matching = false;
    for (let i = 0; i < fullLore.length; i++) {
      if (activatedIndexes.includes(i)) continue;

      if (!fullLore[i].alwaysActive && !fullLore[i].key) continue;

      let activated = true;
      let pos = "";
      let inject: {
        operation: "append" | "prepend" | "replace";
        location: string;
        param: string;
        lore: boolean;
      } | null = null;
      let depth = 0;
      let scanDepth = loreDepth;
      const order = fullLore[i].insertorder;
      let priority = fullLore[i].insertorder;
      let forceState: string = "none";
      let role: "system" | "user" | "assistant" = "system";
      const searchQueries: {
        keys: string[];
        negative: boolean;
        all?: boolean;
      }[] = [];
      let fullWordMatching = fullWordMatchingSetting;
      let dontSearchWhenRecursive = false;
      let keepActivateAfterMatch = false;
      let dontActivateAfterMatch = false;

      if (fullLore[i].mode === "child") {
        activated = false;
        for (let j = 0; j < i; j++) {
          if (fullLore[j].id === fullLore[i].id) {
            if (!activatedIndexes.includes(j)) {
              fullLore[i].comment = fullLore[j].comment;
              fullLore[i].content = fullLore[j].content;
              fullLore[i].alwaysActive = true;
              activated = true;
            }
            break;
          }
        }
      }
      let itemRecursive: "global" | true | false = "global";
      const content = CCardLib.decorator.parse(
        fullLore[i].content,
        (name, arg) => {
          switch (name) {
            case "end": {
              pos = "depth";
              depth = 0;
              return;
            }
            case "activate_only_after": {
              const int = parseInt(arg[0]);
              if (Number.isNaN(int)) return false;

              if (chatLength < int) activated = false;

              return;
            }
            case "activate_only_every": {
              const int = parseInt(arg[0]);
              if (Number.isNaN(int)) return false;

              if (chatLength % int !== 0) activated = false;

              return;
            }
            case "keep_activate_after_match": {
              const vara = getChatVar(
                "__internal_ka_" +
                  (fullLore[i].id ??
                    pickHashRand(5555, fullLore[i].content).toString()),
                chatVarTarget,
              );
              if (vara === "true") forceState = "activate";
              else keepActivateAfterMatch = true;

              return false;
            }
            case "dont_activate_after_match": {
              const vara = getChatVar(
                "__internal_da_" +
                  (fullLore[i].id ??
                    pickHashRand(5555, fullLore[i].content).toString()),
                chatVarTarget,
              );
              if (vara === "true") forceState = "deactivate";
              else dontActivateAfterMatch = true;

              return false;
            }
            case "depth":
            case "reverse_depth": {
              const int = parseInt(arg[0]);
              if (Number.isNaN(int)) return false;

              depth = int;
              pos = name === "depth" ? "depth" : "reverse_depth";
              return;
            }
            case "instruct_depth":
            case "reverse_instruct_depth":
            case "instruct_scan_depth": {
              //the instruct mode does not exists in risu
              return false;
            }
            case "role": {
              if (
                arg[0] === "user" ||
                arg[0] === "assistant" ||
                arg[0] === "system"
              ) {
                role = arg[0];
                return;
              }
              return false;
            }
            case "scan_depth": {
              scanDepth = parseInt(arg[0]);
              return;
            }
            case "is_greeting": {
              const int = parseInt(arg[0]);
              if (Number.isNaN(int)) return false;

              if ((sourceChat.fmIndex ?? -1) + 1 !== int) activated = false;

              return;
            }
            case "position": {
              if (
                arg[0].startsWith("pt_") ||
                [
                  "after_desc",
                  "before_desc",
                  "personality",
                  "scenario",
                ].includes(arg[0])
              ) {
                pos = arg[0];
                return;
              }
              return false;
            }
            case "inject_lore": {
              inject ??= {
                operation: "append",
                location: "",
                param: "",
                lore: true,
              };
              inject.location = arg.join(" ");
              inject.lore = true;
              return;
            }
            case "inject_at": {
              inject ??= {
                operation: "append",
                location: "",
                param: "",
                lore: false,
              };
              inject.location = arg.join(" ");
              inject.lore = false;
              return;
            }
            case "inject_replace": {
              inject ??= {
                operation: "replace",
                location: "",
                param: "",
                lore: false,
              };
              inject.operation = "replace";
              inject.param = arg.join(" ");
              return;
            }
            case "inject_prepend": {
              inject ??= {
                operation: "prepend",
                location: "",
                param: "",
                lore: false,
              };
              inject.operation = "prepend";
              inject.param = arg.join(" ");
              return;
            }
            case "ignore_on_max_context": {
              priority = -1000;
              return;
            }
            case "additional_keys": {
              searchQueries.push({
                keys: arg,
                negative: false,
              });
              return;
            }
            case "exclude_keys": {
              searchQueries.push({
                keys: arg,
                negative: true,
              });
              return;
            }
            case "exclude_keys_all": {
              searchQueries.push({
                keys: arg,
                negative: true,
                all: true,
              });
              return;
            }
            case "match_full_word": {
              fullWordMatching = true;
              return;
            }
            case "match_partial_word": {
              fullWordMatching = false;
              return;
            }
            case "is_user_icon": {
              //TODO
              return false;
            }
            case "activate": {
              forceState = "activate";
              return;
            }
            case "dont_activate": {
              forceState = "deactivate";
              return;
            }
            case "disable_ui_prompt": {
              if (
                ["post_history_instructions", "system_prompt"].includes(arg[0])
              ) {
                disabledUIPrompts.push(arg[0]);
                return;
              }
              return false;
            }
            case "probability": {
              if (Math.random() * 100 > parseInt(arg[0])) activated = false;

              return;
            }
            case "priority": {
              priority = parseInt(arg[0]);
              return;
            }
            //We can already do it with search depth, but its more readable and performant this way
            case "unrecursive": {
              itemRecursive = false;
              return;
            }
            case "recursive": {
              itemRecursive = true;
              return;
            }
            case "no_recursive_search": {
              dontSearchWhenRecursive = true;
              return;
            }
            default: {
              return false;
            }
          }
        },
      );

      if (!activated || forceState !== "none" || fullLore[i].alwaysActive) {
        //if the lore is not activated or force activated, skip the search
      } else {
        searchQueries.push({
          keys: fullLore[i].key.split(","),
          negative: false,
        });

        if (fullLore[i].secondkey && fullLore[i].selective) {
          searchQueries.push({
            keys: fullLore[i].secondkey.split(","),
            negative: false,
          });
        }

        for (const query of searchQueries) {
          const result = searchMatch(currentChat, {
            keys: query.keys,
            searchDepth: scanDepth,
            regex: fullLore[i].useRegex ?? false,
            fullWordMatching: fullWordMatching,
            all: query.all,
            dontSearchWhenRecursive: dontSearchWhenRecursive,
          });
          if (query.negative) {
            if (result) {
              activated = false;
              break;
            }
          } else if (!result) {
            activated = false;
            break;
          }
        }
      }

      if (forceState === "activate") activated = true;
      else if (forceState === "deactivate") activated = false;

      if (activated) {
        // Evaluate CBS now to preserve the original chat-variable timing, then batch only
        // the expensive tokenizer work after activation is complete.
        activeTokenTexts.push(
          risuChatParser(content, {
            chara: targetChar,
            chatTarget: chatVarTarget,
            userName,
            moduleLorebooks: moduleLorebook,
          }),
        );
        actives.push({
          depth: depth,
          pos: pos,
          prompt: content,
          role: role,
          order: order,
          tokens: 0,
          priority: priority,
          source: fullLore[i].comment || `lorebook ${i}`,
          inject: inject ?? null,
        });
        activatedIndexes.push(i);

        if (keepActivateAfterMatch && !generation?.readOnly) {
          setChatVar(
            "__internal_ka_" +
              (fullLore[i].id ??
                pickHashRand(5555, fullLore[i].content).toString()),
            "true",
            chatVarTarget,
          );
        }

        if (dontActivateAfterMatch && !generation?.readOnly) {
          setChatVar(
            "__internal_da_" +
              (fullLore[i].id ??
                pickHashRand(5555, fullLore[i].content).toString()),
            "true",
            chatVarTarget,
          );
        }

        let recursive = recursiveScanning;
        if (itemRecursive !== "global") recursive = itemRecursive;

        if (recursive) {
          matching = true;
          recursivePrompt.push({
            prompt: content,
            data: content,
            source: fullLore[i].comment || `lorebook ${i}`,
          });
        }
      }
    }
  }

  const activeTokenCounts = await countTokenTexts(activeTokenTexts);
  for (let i = 0; i < actives.length; i++) {
    actives[i].tokens = activeTokenCounts[i] ?? 0;
  }

  const activesSorted = actives.sort((a, b) => {
    return b.priority - a.priority;
  });

  let usedTokens = 0;

  const activesFiltered = activesSorted.filter((act) => {
    if (usedTokens + act.tokens <= loreToken) {
      usedTokens += act.tokens;
      return true;
    }
    return false;
  });

  let activesResorted = activesFiltered.sort((a, b) => {
    return b.order - a.order;
  });

  const loreinjectionLores = activesResorted.filter((act) => {
    return act?.inject?.lore;
  });

  activesResorted = activesResorted.filter((act) => {
    return !act?.inject?.lore;
  });

  //I know this will make token count wrong, but performance is more important here

  console.log("loreinjectionLores", loreinjectionLores);
  for (const lore of loreinjectionLores) {
    const inject = lore.inject;
    if (!inject) continue;
    const foundLoreIndex = activesResorted.findIndex((l) => {
      return l.source === inject.location;
    });
    if (foundLoreIndex !== -1) {
      const foundLore = activesResorted[foundLoreIndex];
      switch (inject.operation) {
        case "append": {
          foundLore.prompt += " " + lore.prompt;
          break;
        }
        case "prepend": {
          foundLore.prompt = lore.prompt + " " + foundLore.prompt;
          break;
        }
        case "replace": {
          foundLore.prompt = foundLore.prompt.replace(
            inject.param,
            lore.prompt,
          );
          break;
        }
      }
    }
  }

  return {
    actives: activesResorted.reverse(),
    matchLog: matchLog,
  };
}

export async function importLoreBook(mode: "global" | "local" | "sglobal") {
  const sql = await getSqlStorage();
  const chaId = activeSelection.chaId;
  if (!chaId) return;
  const chatId = activeSelection.chatId;
  if (mode !== "global" && !chatId) return;
  const lore =
    mode === "global"
      ? [...((await sql.character.read(chaId, "globalLore")).globalLore ?? [])]
      : [...((await sql.chat.read(chatId!, "localLore")).localLore ?? [])];
  const loreFile = await selectSingleFile(["json", "lorebook"]);
  if (!loreFile) return;
  const lorebook = loreFile.data;
  if (!lorebook) return;

  try {
    const importedlore = JSON.parse(Buffer.from(lorebook).toString("utf-8"));
    if (importedlore.type === "risu" && importedlore.data) {
      const datas: loreBook[] = importedlore.data;
      for (const data of datas) lore.push(data);
    } else if (importedlore.entries) {
      const entries: { [key: string]: CCLorebook } = importedlore.entries;
      lore.push(...convertExternalLorebook(entries));
    }
    if (mode === "global") {
      await sql.character.update(chaId, { globalLore: lore });
    } else {
      await sql.chat.update(chatId!, { localLore: lore });
    }
  } catch (error) {
    alertError(error);
  }
}

export interface CCLorebook {
  key: string[];
  comment: string;
  content: string;
  order: number;
  constant: boolean;
  name: string;
  keywords: string[];
  priority: number;
  entry: string;
  secondary_keys: string[];
  selective: boolean;
  forceActivation: boolean;
  keys: string[];
  displayName: string;
  text: string;
  contextConfig?: {
    budgetPriority: number;
    prefix: string;
    suffix: string;
  };
}

export function convertExternalLorebook(entries: {
  [key: string]: CCLorebook;
}) {
  const lore: loreBook[] = [];
  for (const key in entries) {
    const currentLore = entries[key];
    lore.push({
      key: currentLore.key
        ? currentLore.key.join(", ")
        : currentLore.keys
          ? currentLore.keys.join(", ")
          : currentLore.keywords
            ? currentLore.keywords.join(", ")
            : "",
      insertorder:
        currentLore.order ??
        currentLore.priority ??
        currentLore?.contextConfig?.budgetPriority ??
        0,
      comment:
        currentLore.comment ||
        currentLore.name ||
        currentLore.displayName ||
        "",
      content:
        currentLore.content || currentLore.entry || currentLore.text || "",
      mode: "normal",
      alwaysActive:
        currentLore.constant ?? currentLore.forceActivation ?? false,
      secondkey: currentLore.secondary_keys
        ? currentLore.secondary_keys.join(", ")
        : "",
      selective: currentLore.selective ?? false,
    });
  }
  return lore;
}

export async function exportLoreBook(mode: "global" | "local" | "sglobal") {
  try {
    const sql = await getSqlStorage();
    let lore: loreBook[] | undefined;
    if (mode === "global") {
      const chaId = activeSelection.chaId;
      if (chaId) {
        const char = await sql.character
          .read(chaId, "globalLore")
          .catch(() => null);
        lore = char?.globalLore;
      }
    } else {
      const chatId = activeSelection.chatId;
      if (chatId) {
        const chat = await sql.chat
          .read(chatId, "localLore")
          .catch(() => null);
        lore = chat?.localLore;
      }
    }
    const stringl = Buffer.from(
      JSON.stringify({
        type: "risu",
        ver: 1,
        data: lore,
      }),
      "utf-8",
    );

    await downloadFile(`lorebook_export.json`, stringl);

    alertNormal(language.successExport);
  } catch (error) {
    alertError(error);
  }
}
