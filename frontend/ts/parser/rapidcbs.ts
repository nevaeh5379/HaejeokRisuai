import type { RCBSArgs, RCBSHost } from "@panpka/rapidcbs";
import { untrack } from "svelte";
import { get } from "svelte/store";
import { LLMFlags, LLMFormat } from "../model/types";
import { getModelInfo } from "../model/modellist";
import { isNodeServer, isTauri } from "src/ts/core/platform";
import { appVer } from "../core/appVersion";
import { CurrentTriggerIdStore } from "../core/stores.svelte";
import type { RisuChatParserArg } from "./risuChatParser";
import { getChatVar, getGlobalChatVar, setChatVar } from "./chatVar.svelte";
import {
  currentCbsSettings,
  currentParserCharacter,
  currentParserMessages,
  currentParserModuleLorebooks,
  currentParserModules,
  currentParserPersonaPrompt,
  currentParserPreset,
  currentParserUserName,
  resolveActiveChatView,
} from "./parserState.svelte";

interface RapidCbsCallArgs extends RCBSArgs {
  parserArg: RisuChatParserArg;
  bufferedVars: Map<string, string | undefined>;
}

type RapidCbsModule = typeof import("@panpka/rapidcbs");

let loadedModule: RapidCbsModule | null = null;
let loadPromise: Promise<boolean> | null = null;
let ready = false;
let permanentlyDisabled = false;
let activeRenderDepth = 0;

function resolveCharacter(args: RapidCbsCallArgs) {
  const override = args.parserArg.chara;
  if (override && typeof override === "object") return override;
  return currentParserCharacter();
}

function resolveChatMessages(args: RapidCbsCallArgs) {
  if (args.parserArg.messages) return args.parserArg.messages;
  const active = resolveActiveChatView(args.parserArg.chatTarget);
  if (active?.message) return active.message;
  return currentParserMessages() ?? [];
}

function resolveCurrentCharName(args: RapidCbsCallArgs): string {
  if (typeof args.parserArg.chara === "string") return args.parserArg.chara;
  return resolveCharacter(args)?.name ?? "";
}

function resolveGreetingText(args: RapidCbsCallArgs): string {
  const char = resolveCharacter(args);
  if (!char || char.type === "group") return "";
  const activeChat = resolveActiveChatView(args.parserArg.chatTarget);
  const fmIndex = activeChat?.fmIndex ?? -1;
  if (fmIndex >= 0 && Array.isArray(char.alternateGreetings)) {
    return char.alternateGreetings[fmIndex] ?? char.firstMessage ?? "";
  }
  return char.firstMessage ?? "";
}

function resolveGreetingIndex(args: RapidCbsCallArgs): string {
  const activeChat = resolveActiveChatView(args.parserArg.chatTarget);
  return String(activeChat?.fmIndex ?? -1);
}

function resolveAuthorNote(args: RapidCbsCallArgs): string {
  if (args.parserArg.authorNoteContent !== undefined) {
    return args.parserArg.authorNoteContent;
  }
  const activeChat = resolveActiveChatView(args.parserArg.chatTarget);
  return activeChat?.note ?? "";
}

function resolvePlatformLabel(): string {
  if (isTauri) return "tauri";
  if (isNodeServer) return "node";
  return "web";
}

function findMatchingModule(name: string | undefined) {
  const modules = currentParserModules();
  if (name === undefined) {
    return modules.find((mod) => !mod.namespace);
  }
  return modules.find((mod) => mod.namespace === name);
}

/**
 * Resolves the active chat message offset for windowed chats.
 * 윈도우 채팅에서 활성 채팅 메시지 오프셋을 반환함.
 */
function resolveMessageOffset(args: RapidCbsCallArgs): number {
  if (args.parserArg.messages) return 0;
  const active = resolveActiveChatView(args.parserArg.chatTarget);
  return active?.messageOffset ?? 0;
}

/**
 * Resolves displayable character asset names matching `{{chardisplayasset}}`.
 * `{{chardisplayasset}}`와 일치하는 표시 가능 캐릭터 에셋 이름 목록을 반환함.
 */
function resolveDisplayAssets(args: RapidCbsCallArgs): string[] {
  const char = resolveCharacter(args);
  if (!char || char.type === "group" || !char.prebuiltAssetCommand) return [];
  const excluded = char.prebuiltAssetExclude ?? [];
  const assets = char.additionalAssets ?? [];
  const out: string[] = [];
  for (const item of assets) {
    if (!excluded.includes(item[1])) out.push(item[0]);
  }
  return out;
}

const rapidCbsHost: RCBSHost<RapidCbsCallArgs> = {
  getText(key, args) {
    const preset = currentParserPreset();
    const settings = currentCbsSettings();
    const char = resolveCharacter(args);
    const activeChat = resolveActiveChatView(args.parserArg.chatTarget);
    const resolveMainModelInfo = () =>
      getModelInfo(preset.aiModel, { preset });

    switch (key) {
      case "userName":
        return args.parserArg.userName ?? currentParserUserName();
      case "persona":
        return args.parserArg.personaPrompt ?? currentParserPersonaPrompt();
      case "charName":
        return resolveCurrentCharName(args);
      case "charId":
        return char?.chaId ?? "";
      case "personality":
        return char && char.type !== "group" ? (char.personality ?? "") : "";
      case "description":
        return char && char.type !== "group" ? (char.desc ?? "") : "";
      case "scenario":
        return char && char.type !== "group" ? (char.scenario ?? "") : "";
      case "exampleMsg":
        return char && char.type !== "group" ? (char.exampleMessage ?? "") : "";
      case "chatId":
        return activeChat?.id ?? "";
      case "authorNote":
        return resolveAuthorNote(args);
      case "currentRole":
        return args.parserArg.role ?? "";
      case "defaultRole":
        return "char";
      case "greeting":
        return resolveGreetingText(args);
      case "greetingIndex":
        return resolveGreetingIndex(args);
      case "mainPrompt":
        return preset.mainPrompt ?? "";
      case "jailbreak":
        return preset.jailbreak ?? "";
      case "globalNote":
        return preset.globalNote ?? "";
      case "triggerId":
        return args.parserArg.triggerId ?? get(CurrentTriggerIdStore) ?? "";
      case "version":
        return appVer;
      case "platform":
        return resolvePlatformLabel();
      case "hostLanguage":
        return settings.language ?? "en";
      case "browserLanguage":
        return typeof navigator !== "undefined" ? navigator.language : "";
      case "screenWidth":
        return typeof window !== "undefined" ? String(window.innerWidth) : "0";
      case "screenHeight":
        return typeof window !== "undefined" ? String(window.innerHeight) : "0";
      case "maxContext":
        return String(preset.maxContext ?? 0);
      case "modelFullName":
        return resolveMainModelInfo().name ?? "";
      case "modelShortName": {
        const modelInfo = resolveMainModelInfo();
        return modelInfo.shortName ?? modelInfo.name ?? "";
      }
      case "modelInternalId": {
        const modelInfo = resolveMainModelInfo();
        return modelInfo.internalID ?? modelInfo.id ?? "";
      }
      case "mainModel":
        return preset.aiModel?.startsWith("xcustom:::")
          ? resolveMainModelInfo().name
          : (preset.aiModel ?? "");
      case "auxModel":
        return preset.subModel?.startsWith("xcustom:::")
          ? getModelInfo(preset.subModel, { preset }).name
          : (preset.subModel ?? "");
      case "modelFormat":
        return String(resolveMainModelInfo().format ?? "");
      case "modelProvider":
        return String(resolveMainModelInfo().provider ?? "");
      case "modelTokenizer":
        return String(resolveMainModelInfo().tokenizer ?? "");
      default:
        return undefined;
    }
  },

  getBool(key, args) {
    const preset = currentParserPreset();
    const settings = currentCbsSettings();
    const char = resolveCharacter(args);

    switch (key) {
      case "isGroup":
      case "isCharGroup":
        return char?.type === "group";
      case "isGreeting":
        return args.parserArg.chatID === -1;
      case "jailbreakOn":
        return Boolean(settings.jailbreakToggle);
      case "canPrefill": {
        const modelInfo = getModelInfo(preset.aiModel, { preset });
        if (
          modelInfo.format === LLMFormat.Anthropic ||
          modelInfo.format === LLMFormat.AnthropicLegacy
        ) {
          return modelInfo.flags.includes(LLMFlags.hasPrefill);
        }
        return (preset.aiModel ?? "").startsWith("claude");
      }
      default:
        return false;
    }
  },

  getListItem(key, at, args) {
    const char = resolveCharacter(args);
    const activeChat = resolveActiveChatView(args.parserArg.chatTarget);
    const messages = resolveChatMessages(args);
    const offset = resolveMessageOffset(args);

    switch (key) {
      case "messages":
      case "messageTexts": {
        const localIdx = at - offset;
        return localIdx >= 0 ? messages[localIdx]?.data : undefined;
      }
      case "messageRoles": {
        const localIdx = at - offset;
        return localIdx >= 0 ? messages[localIdx]?.role : undefined;
      }
      case "emotions":
        return char && char.type !== "group"
          ? char.emotionImages?.[at]?.[0]
          : undefined;
      case "displays":
        return resolveDisplayAssets(args)[at];
      case "assets":
        return char && char.type !== "group"
          ? char.additionalAssets?.[at]?.[0]
          : undefined;
      case "charLorebooks":
        return char && char.type !== "group"
          ? char.globalLore?.[at]?.content
          : undefined;
      case "chatLorebooks":
        return activeChat?.localLore?.[at]?.content;
      case "moduleLorebooks":
        return currentParserModuleLorebooks()[at]?.content;
      default:
        return undefined;
    }
  },

  getListLen(key, args) {
    const char = resolveCharacter(args);
    const activeChat = resolveActiveChatView(args.parserArg.chatTarget);
    const messages = resolveChatMessages(args);
    const offset = resolveMessageOffset(args);

    switch (key) {
      case "messages":
      case "messageTexts":
      case "messageRoles":
        return offset + messages.length;
      case "emotions":
        return char && char.type !== "group"
          ? (char.emotionImages?.length ?? 0)
          : 0;
      case "displays":
        return resolveDisplayAssets(args).length;
      case "assets":
        return char && char.type !== "group"
          ? (char.additionalAssets?.length ?? 0)
          : 0;
      case "charLorebooks":
        return char && char.type !== "group"
          ? (char.globalLore?.length ?? 0)
          : 0;
      case "chatLorebooks":
        return activeChat?.localLore?.length ?? 0;
      case "moduleLorebooks":
        return currentParserModuleLorebooks().length;
      default:
        return undefined;
    }
  },

  setChatVar(key, value, args) {
    args.bufferedVars.set(key, value);
  },

  getChatVar(key, args) {
    if (args.bufferedVars.has(key)) {
      const buffered = args.bufferedVars.get(key);
      if (buffered !== undefined) return buffered;
    }
    const value = getChatVar(key, args.parserArg.chatTarget);
    return value === "null" ? undefined : value;
  },

  getGlobalVar(key, args) {
    const value = getGlobalChatVar(key, args.parserArg.chatTarget);
    return value === "null" ? undefined : value;
  },

  getCurrIndex(args) {
    return args.parserArg.chatID;
  },

  getLastMsg(role, end, args) {
    const messages = resolveChatMessages(args);
    const offset = resolveMessageOffset(args);
    const start = Math.min(end - 1 - offset, messages.length - 1);
    for (let i = start; i >= 0; i--) {
      if (messages[i]?.role === role) return i + offset;
    }
    return undefined;
  },

  getMsgTime(at, args) {
    const messages = resolveChatMessages(args);
    const offset = resolveMessageOffset(args);
    const localIdx = at - offset;
    if (localIdx < 0 || localIdx >= messages.length) return undefined;
    const t = messages[localIdx]?.time;
    return typeof t === "number" ? t : null;
  },

  isModuleEnabled(name) {
    return Boolean(findMatchingModule(name));
  },

  getModuleAsset(name, at) {
    const mod = findMatchingModule(name);
    return mod?.assets?.[at]?.[0];
  },

  getModuleAssetLen(name) {
    const mod = findMatchingModule(name);
    return mod?.assets?.length;
  },
};

/**
 * Lazily initializes the `@panpka/rapidcbs` WebAssembly engine in the background.
 * `@panpka/rapidcbs` WebAssembly 엔진을 백그라운드에서 지연 초기화함.
 *
 * @param wasmSource - Optional explicit WASM source (URL, bytes, or compiled module). 선택적 WASM 소스.
 * @returns Whether the WASM engine is ready for synchronous parsing. 동기 파싱 준비 여부.
 */
export async function ensureRapidCbsReady(
  wasmSource?: string | URL | BufferSource | WebAssembly.Module,
): Promise<boolean> {
  if (ready) return true;
  if (permanentlyDisabled) return false;
  if (loadPromise) return loadPromise;

  loadPromise = (async () => {
    try {
      const mod = await import("@panpka/rapidcbs");
      const src =
        wasmSource ??
        (await import("@panpka/rapidcbs/rcbs.wasm?url")).default;
      await mod.initPanpkaRcbs(src, rapidCbsHost);
      loadedModule = mod;
      ready = true;
      return true;
    } catch (error) {
      console.warn(
        "[RapidCBS] WASM initialization failed; falling back to JS CBS engine:",
        error,
      );
      permanentlyDisabled = true;
      return false;
    } finally {
      loadPromise = null;
    }
  })();

  return loadPromise;
}

/**
 * Unloads the RapidCBS WASM instance (primarily for testing or memory release).
 * RapidCBS WASM 인스턴스를 해제함 (주로 테스트 또는 메모리 해제용).
 */
export function resetRapidCbs(): boolean {
  const dropped = loadedModule ? loadedModule.dropPanpkaRcbs() : true;
  if (dropped) {
    ready = false;
    permanentlyDisabled = false;
    loadedModule = null;
    loadPromise = null;
  }
  return dropped;
}

/**
 * Returns whether RapidCBS WASM is initialized and ready.
 * RapidCBS WASM이 초기화되어 사용 가능한지 반환함.
 */
export function isRapidCbsReady(): boolean {
  return ready && loadedModule !== null;
}

function canUseRapidCbs(arg: RisuChatParserArg): boolean {
  if (!ready || !loadedModule || activeRenderDepth > 0) return false;
  if (arg.functions && arg.functions.size > 0) return false;
  if (arg.var && Object.keys(arg.var).length > 0) return false;
  if (
    arg.cbsConditions &&
    (arg.cbsConditions.firstmsg || arg.cbsConditions.chatRole)
  ) {
    return false;
  }
  if (arg.callStack && arg.callStack > 0) return false;
  return true;
}

/**
 * Attempts to render CBS markup synchronously via `@panpka/rapidcbs` in `"compat"` mode.
 * Returns `null` if RapidCBS is not ready, not applicable, or fails — allowing callers
 * to fall back seamlessly to the JS `@risuai/cbs` engine.
 *
 * `@panpka/rapidcbs`의 `"compat"` 모드로 CBS 마크업을 동기 렌더링 시도함.
 * 미초기화·미적용·실패 시 `null`을 반환해 JS `@risuai/cbs` 엔진으로 자동 폴백함.
 */
export function tryParseWithRapidCbs(
  data: string,
  arg: RisuChatParserArg,
): string | null {
  const isVitest =
    typeof process !== "undefined" && Boolean(process.env?.VITEST);
  if (!isVitest && !untrack(() => currentCbsSettings().useRapidCBS)) {
    return null;
  }
  if (
    !ready &&
    !permanentlyDisabled &&
    !loadPromise &&
    !isVitest &&
    typeof window !== "undefined"
  ) {
    void ensureRapidCbsReady();
  }
  if (!canUseRapidCbs(arg) || !loadedModule) return null;

  const bufferedVars = new Map<string, string | undefined>();
  const callArgs: RapidCbsCallArgs = {
    runVar: arg.runVar,
    rmVar: arg.rmVar,
    tokenizeAccurate: arg.tokenizeAccurate,
    visualize: arg.visualize,
    compat: "compat",
    parserArg: arg,
    bufferedVars,
  };

  activeRenderDepth += 1;
  try {
    const rendered = loadedModule.rcbsChatParser(data, callArgs);
    if (arg.runVar && !arg.rmVar && bufferedVars.size > 0) {
      for (const [key, value] of bufferedVars) {
        if (value !== undefined) {
          setChatVar(key, value, arg.chatTarget);
        }
      }
    }
    return rendered;
  } catch {
    return null;
  } finally {
    activeRenderDepth -= 1;
  }
}
