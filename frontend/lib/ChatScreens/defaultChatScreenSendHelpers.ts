import { getLogger } from "@logtape/logtape";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import {
  compactChatMessages,
} from "src/ts/storage/sql/chatMemoryControl";
import {
  commitChatMessages,
} from "src/ts/storage/sql/messagePersistence";
import {
  diffChatUpdate,
  snapshotChatFields,
} from "src/ts/storage/sql/character/chatPatchDiff";
import { alertError, alertNormal, alertWait } from "../../ts/gui/alert";
import { processScript } from "src/ts/process/scripts/scripts";
import { triggerAndroidHaptic } from "src/ts/android/androidNativeIntegration";
import { downloadFile } from "src/ts/core/globalApi.svelte";
import { sleep } from "src/ts/util/util";
import * as m from "src/paraglide/messages";
import { v4 } from "uuid";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type { Message } from "@risuai/protocol/domain/database.ts";
import {
  collectMessageIds,
  isGroupCharacterLike,
} from "./chatHelpers";
import { updateActiveChat } from "./defaultChatScreenHelpers";

const logger = getLogger(["haejeok", "chat", "send"]);

/** Registry that tracks active AbortControllers by chat identifier. */
/** 채팅 식별자별 활성 AbortController를 추적하는 레지스트리. */
export interface ChatAbortRegistry {
  set(chatId: string, controller: AbortController): void;
  get(chatId: string): AbortController | undefined;
  delete(chatId: string): void;
  abort(chatId: string): boolean;
}

/**
 * Creates a per-pane abort controller registry.
 * 패널별 중단 컨트롤러 레지스트리를 생성함.
 *
 * @returns Abort controller registry. 중단 컨트롤러 레지스트리.
 */
export function createChatAbortRegistry(): ChatAbortRegistry {
  const controllers = new Map<string, AbortController>();
  return {
    set(chatId, controller) {
      controllers.set(chatId, controller);
    },
    get(chatId) {
      return controllers.get(chatId);
    },
    delete(chatId) {
      controllers.delete(chatId);
    },
    abort(chatId) {
      const controller = controllers.get(chatId);
      if (!controller) return false;
      controller.abort();
      return true;
    },
  };
}

/** Options for translating input text as the user types. */
/** 사용자가 입력하는 동안 입력 텍스트를 번역하기 위한 옵션. */
export interface InputTranslateOptions {
  enabled: boolean;
  reverse: boolean;
  getInput: () => string;
  setInput: (value: string) => void;
  getTranslated: () => string;
  setTranslated: (value: string) => void;
}

/**
 * Applies one translated message to the appropriate input field.
 * 번역된 메시지를 적절한 입력 필드에 적용함.
 *
 * @param options - Input translation options. 입력 번역 옵션.
 * @param translate - Translation function. 번역 함수.
 * @param source - Source text to translate. 번역할 원본 텍스트.
 */
async function applyInputTranslation(
  options: InputTranslateOptions,
  translate: (text: string, reverse: boolean) => Promise<string>,
  source: string,
): Promise<void> {
  const translatedMessage = await translate(source, options.reverse);
  if (!translatedMessage) return;
  if (options.reverse) {
    options.setInput(translatedMessage);
  } else {
    options.setTranslated(translatedMessage);
  }
}

/**
 * Handles experimental translator debounce behavior.
 * 실험적 번역기의 디바운스 동작을 처리함.
 *
 * @param options - Input translation options. 입력 번역 옵션.
 * @param translate - Translation function. 번역 함수.
 */
async function updateExperimentalInputTranslation(
  options: InputTranslateOptions,
  translate: (text: string, reverse: boolean) => Promise<string>,
): Promise<void> {
  if (!options.reverse) {
    options.setTranslated("");
    return;
  }
  if (options.getTranslated() === "") {
    options.setInput("");
    return;
  }
  const lastValue = options.getTranslated();
  await sleep(1500);
  if (lastValue === options.getTranslated()) {
    await applyInputTranslation(options, translate, options.getTranslated());
  }
}

/**
 * Translates input fields using the configured translator.
 * 설정된 번역기를 사용해 입력 필드를 번역함.
 *
 * @param options - Input translation options. 입력 번역 옵션.
 */
export async function updateInputTranslateMessage(
  options: InputTranslateOptions,
): Promise<void> {
  if (!options.enabled) return;
  const { isExpTranslator, translate } =
    await import("../../ts/translator/translator");
  if (await isExpTranslator()) {
    await updateExperimentalInputTranslation(options, translate);
    return;
  }
  if (options.reverse && options.getTranslated() === "") {
    options.setInput("");
    return;
  }
  if (!options.reverse && options.getInput() === "") {
    options.setTranslated("");
    return;
  }
  const source = options.reverse
    ? options.getTranslated()
    : options.getInput();
  await applyInputTranslation(options, translate, source);
}

/** Options needed to prepare one outgoing chat payload. */
/** 발신 채팅 페이로드 하나를 준비하는 데 필요한 옵션. */
export interface SendPayloadOptions {
  messageInput: string;
  fileInput: readonly string[];
  currentChat: readonly Message[];
  currentCharacter: CharacterFields | null;
  activeChat: ChatFields;
  selectedCharacterIndex: number;
  selectedChatIndex: number;
  activePersonaName: string;
  useSayNothing: boolean;
  connectionOpen: boolean;
  refreshMessages: () => void;
}

/** Result of preparing a chat send payload. */
/** 채팅 발신 페이로드 준비 결과. */
export interface SendPayloadResult {
  handledCommand: boolean;
  messageInput: string;
  fileInput: string[];
  appendedUserMessage?: Message;
}

/**
 * Builds the user message for an empty input using say-nothing behavior.
 * 빈 입력에 대해 아무 말도 하지 않음 동작으로 사용자 메시지를 생성함.
 *
 * @param options - Send payload options. 발신 페이로드 옵션.
 * @returns User message when one should be appended. 추가할 사용자 메시지.
 */
function buildEmptyInputMessage(
  options: SendPayloadOptions,
): Message | undefined {
  if (isGroupCharacterLike(options.currentCharacter)) return undefined;
  const lastMessage = options.currentChat.at(-1);
  if (lastMessage?.role === "user") return undefined;
  if (!options.useSayNothing) return undefined;
  return {
    chatId: crypto.randomUUID(),
    illustrations: [],
    role: "user",
    data: "*says nothing*",
    saying: "",
    time: Date.now(),
    generationInfo: {},
    promptInfo: {},
    name: options.connectionOpen ? options.activePersonaName : "",
    otherUser: false,
    disabled: false,
    isComment: false,
  };
}

/**
 * Runs the input trigger and returns processed user input text.
 * 입력 트리거를 실행하고 처리된 사용자 입력 텍스트를 반환함.
 *
 * @param options - Send payload options. 발신 페이로드 옵션.
 * @param character - Character executing the input trigger. 입력 트리거를 실행하는 캐릭터.
 * @param inputText - Raw message input. 원본 메시지 입력.
 * @returns Processed text after input triggers and scripts. 입력 트리거와 스크립트 처리 후 텍스트.
 */
async function processCharacterInput(
  options: SendPayloadOptions,
  character: CharacterFields,
  inputText: string,
): Promise<string> {
  const startedAt = performance.now();
  const executionTarget = {
    characterId: character.chaId,
    chatId: options.activeChat.id,
  };
  const { runTrigger } = await import("src/ts/process/scripts/triggers");
  const beforeChat = snapshotChatFields(options.activeChat);
  const triggerResult = await runTrigger(character, "input", {
    chat: { ...options.activeChat, message: [...options.currentChat] },
    target: executionTarget,
  });
  if (triggerResult) {
    const previousIds = collectMessageIds(options.currentChat);
    const replacedMessages = triggerResult.chat.message;
    const persistedMessages = await commitChatMessages(
      options.activeChat.id,
      replacedMessages,
      previousIds,
    );
    const chatPatch = diffChatUpdate(beforeChat, triggerResult.chat);
    if (persistedMessages || chatPatch) {
      options.refreshMessages();
    }
    if (chatPatch) {
      void updateActiveChat(chatPatch);
    }
    logger.debug(
      "input trigger applied: {chatId} persisted={persisted} patched={patched} messages={messages} ms={ms}",
      {
        chatId: options.activeChat.id,
        persisted: persistedMessages,
        patched: Boolean(chatPatch),
        messages: replacedMessages.length,
        ms: Math.round(performance.now() - startedAt),
      },
    );
  } else {
    logger.debug("input trigger not matched: {chatId} ms={ms}", {
      chatId: options.activeChat.id,
      ms: Math.round(performance.now() - startedAt),
    });
  }
  return await processScript(
    character,
    inputText,
    "editinput",
    {},
    executionTarget,
  );
}

/**
 * Builds the user message appended for non-empty chat input.
 * 비어 있지 않은 채팅 입력에 대해 추가할 사용자 메시지를 생성함.
 *
 * @param options - Send payload options. 발신 페이로드 옵션.
 * @param inputText - Message input text. 메시지 입력 텍스트.
 * @returns User message ready for persistence. 영속화 준비가 된 사용자 메시지.
 */
async function buildNonEmptyInputMessage(
  options: SendPayloadOptions,
  inputText: string,
): Promise<Message> {
  const character = options.currentCharacter;
  const messageName = options.connectionOpen
    ? options.activePersonaName
    : "";
  if (character && !isGroupCharacterLike(character)) {
    const data = await processCharacterInput(options, character, inputText);
    return {
      chatId: crypto.randomUUID(),
      illustrations: [],
      role: "user",
      data,
      saying: "",
      time: Date.now(),
      generationInfo: {},
      promptInfo: {},
      name: messageName,
      otherUser: false,
      disabled: false,
      isComment: false,
    };
  }
  return {
    chatId: crypto.randomUUID(),
    illustrations: [],
    role: "user",
    data: inputText,
    saying: "",
    time: Date.now(),
    generationInfo: {},
    promptInfo: {},
    name: messageName,
    otherUser: false,
    disabled: false,
    isComment: false,
  };
}

/**
 * Appends selected files to a message input as inlay tokens.
 * 선택한 파일을 인레이 토큰으로 메시지 입력에 추가함.
 *
 * @param input - Current message input. 현재 메시지 입력.
 * @param files - Selected file identifiers. 선택된 파일 식별자.
 * @returns Updated input text. 갱신된 입력 텍스트.
 */
function appendFileInlays(input: string, files: readonly string[]): string {
  let result = input;
  for (const file of files) {
    result += `{{inlayed::${file}}}`;
  }
  return result;
}

/**
 * Processes slash commands and builds the outbound user message.
 * 슬래시 명령을 처리하고 발신 사용자 메시지를 생성함.
 *
 * @param options - Send payload options. 발신 페이로드 옵션.
 * @returns Prepared payload result. 준비된 페이로드 결과.
 */
export async function prepareSendPayload(
  options: SendPayloadOptions,
): Promise<SendPayloadResult> {
  const startedAt = performance.now();
  let inputText = options.messageInput;
  let files = [...options.fileInput];

  if (inputText.startsWith("/")) {
    const { processMultiCommand } =
      await import("src/ts/process/chat/command");
    const commandProcessed = await processMultiCommand(inputText, {
      characterIndex: options.selectedCharacterIndex,
      chatIndex: options.selectedChatIndex,
    });
    if (commandProcessed !== false) {
      void compactChatMessages(options.activeChat.id);
      logger.debug("slash command handled: {chatId} ms={ms}", {
        chatId: options.activeChat.id,
        ms: Math.round(performance.now() - startedAt),
      });
      return {
        handledCommand: true,
        messageInput: "",
        fileInput: files,
      };
    }
  }

  if (files.length > 0) {
    inputText = appendFileInlays(inputText, files);
    files = [];
  }

  void triggerAndroidHaptic("confirm");

  const appendedUserMessage =
    inputText === ""
      ? buildEmptyInputMessage(options)
      : await buildNonEmptyInputMessage(options, inputText);
  logger.debug(
    "send payload prepared: {chatId} messages={messages} files={files} ms={ms}",
    {
      chatId: options.activeChat.id,
      messages: options.currentChat.length,
      files: options.fileInput.length,
      ms: Math.round(performance.now() - startedAt),
    },
  );

  return {
    handledCommand: false,
    messageInput: "",
    fileInput: files,
    appendedUserMessage,
  };
}

/**
 * Runs chat generation while tracking the active abort controller.
 * 활성 중단 컨트롤러를 추적하며 채팅 생성을 실행함.
 *
 * @param registry - Abort registry for this pane. 이 패널의 중단 레지스트리.
 * @param continued - Whether this is a continue response request. 이어쓰기 요청 여부.
 * @param clearInput - Callback clearing the composer input. 작성기 입력을 비우는 콜백.
 * @returns True when generation was cancelled or aborted. 생성이 취소되거나 중단되면 true.
 */
export async function sendChatMainWithRegistry(
  registry: ChatAbortRegistry,
  continued: boolean,
  clearInput: () => void,
): Promise<boolean> {
  const chaId = activeSelection.chaId;
  const chatId = activeSelection.chatId;
  if (!chaId || !chatId) return true;
  clearInput();
  const controller = new AbortController();
  registry.set(chatId, controller);
  let completed = false;
  try {
    const { sendChat } = await import("../../ts/process/index.svelte");
    completed = await sendChat(-1, {
      signal: controller.signal,
      continue: continued,
      targetCharacterId: chaId,
      targetChatId: chatId,
    });
  } catch (error) {
    console.error(error);
    void alertError(error);
  } finally {
    if (registry.get(chatId) === controller) {
      registry.delete(chatId);
    }
  }
  compactChatMessages(chatId);
  return !completed || controller.signal.aborted;
}

/**
 * Aborts generation for one chat through its controller or node runtime.
 * 컨트롤러 또는 노드 런타임을 통해 한 채팅의 생성을 중단함.
 *
 * @param registry - Abort registry for this pane. 이 패널의 중단 레지스트리.
 * @param chatId - Chat identifier to abort. 중단할 채팅 식별자.
 */
export async function abortChatWithRegistry(
  registry: ChatAbortRegistry,
  chatId: string | null | undefined,
): Promise<void> {
  if (!chatId) return;
  if (registry.abort(chatId)) return;
  const { cancelNodeChatGeneration } =
    await import("../../ts/process/realtime/nodeRealtimeSync");
  await cancelNodeChatGeneration(chatId);
}

/** Options for taking a screenshot of the chat screen. */
/** 채팅 화면 스크린샷 촬영을 위한 옵션. */
export interface ScreenshotOptions {
  setLoadPages: (value: number) => void;
  initialLoadPages: number;
}

/**
 * Captures all rendered chat messages into one downloadable PNG.
 * 렌더링된 모든 채팅 메시지를 하나의 다운로드 가능한 PNG로 캡처함.
 *
 * @param options - Screenshot state callbacks. 스크린샷 상태 콜백.
 */
export async function takeChatScreenshot(
  options: ScreenshotOptions,
): Promise<void> {
  try {
    options.setLoadPages(Infinity);
    const html2canvas = await import("html-to-image");
    const chats = document.querySelectorAll(".default-chat-screen .risu-chat");
    alertWait("Taking screenShot...");
    const canvases: HTMLCanvasElement[] = [];
    for (const chat of chats) {
      if (!(chat instanceof HTMLElement)) continue;
      const canvas = await html2canvas.toCanvas(chat);
      alertWait(
        "Taking screenShot... " + canvases.length + "/" + chats.length,
      );
      canvases.push(canvas);
    }
    await mergeScreenshotCanvases(canvases);
    alertNormal(m.screenshotSaved());
    options.setLoadPages(options.initialLoadPages);
  } catch (error) {
    console.error(error);
    void alertError("Error while taking screenshot");
  }
}

/**
 * Merges message canvases vertically and downloads the resulting PNG.
 * 메시지 캔버스를 세로로 병합하고 결과 PNG를 다운로드함.
 *
 * @param canvases - Captured message canvases. 캡처된 메시지 캔버스 목록.
 */
async function mergeScreenshotCanvases(
  canvases: HTMLCanvasElement[],
): Promise<void> {
  canvases.reverse();
  alertWait("Merging images...");
  const mergedCanvas = document.createElement("canvas");
  const mergedCtx = mergedCanvas.getContext("2d");
  if (!mergedCtx) throw new Error("Failed to get canvas context");

  let totalHeight = 0;
  let maxWidth = 0;
  for (const canvas of canvases) {
    totalHeight += canvas.height;
    maxWidth = Math.max(maxWidth, canvas.width);
  }
  mergedCanvas.width = maxWidth;
  mergedCanvas.height = totalHeight;
  mergedCtx.fillStyle = "var(--risu-theme-bgcolor)";
  mergedCtx.fillRect(0, 0, maxWidth, totalHeight);

  let offsetY = 0;
  for (const canvas of canvases) {
    offsetY += canvas.height;
    mergedCtx.drawImage(canvas, 0, offsetY - canvas.height);
    canvas.remove();
  }

  const pngData = mergedCanvas.toDataURL("png").split(",").at(-1);
  if (pngData) {
    await downloadFile(`chat-${v4()}.png`, Buffer.from(pngData, "base64"));
  }
  mergedCanvas.remove();
}
