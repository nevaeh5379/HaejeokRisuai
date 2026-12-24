import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import {
  CurrentTriggerIdStore,
} from "src/ts/core/stores.svelte";
import {
  diffChatUpdate,
  snapshotChatFields,
} from "src/ts/storage/sql/character/chatPatchDiff";
import { commitChatMessages } from "src/ts/storage/sql/messagePersistence";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { batchStorageNotifications } from "src/ts/storage/sql/storageEvents.svelte";
import { displayController } from "src/ts/chatRender";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type { Message } from "@risuai/protocol/domain/database.ts";
import {
  collectMessageIds,
  isGroupCharacterLike,
  loadFullCharacter,
  loadFullChat,
  loadFullMessages,
} from "./chatHelpers";

/**
 * Chat payload returned by script and Lua triggers.
 * 스크립트 및 Lua 트리거가 반환하는 채팅 페이로드.
 */
type TriggerResultLike =
  | {
      chat?: ChatFields & { message: Message[] };
    }
  | null
  | undefined;

/**
 * Persists the chat mutations produced by an interaction trigger.
 * 상호작용 트리거가 만든 채팅 변경 사항을 저장함.
 *
 * @param currentChat - Chat snapshot before the trigger. 트리거 실행 전 채팅 스냅샷.
 * @param messages - Messages before the trigger. 트리거 실행 전 메시지 목록.
 * @param triggerResult - Result returned by the trigger. 트리거가 반환한 결과.
 */
async function persistTriggerResult(
  currentChat: ChatFields,
  messages: readonly Message[],
  triggerResult: TriggerResultLike,
): Promise<void> {
  const triggerChat = triggerResult?.chat;
  if (!triggerChat) return;
  const previousIds = collectMessageIds(messages);
  const replacedMessages = triggerChat.message;
  const beforeChat = snapshotChatFields(currentChat);
  const chatPatch = diffChatUpdate(beforeChat, triggerChat);
  await batchStorageNotifications(async () => {
    await commitChatMessages(currentChat.id, replacedMessages, previousIds);
    if (chatPatch) {
      const chatId = currentChat.id || activeSelection.chatId;
      if (chatId) {
        const sql = await getSqlStorage();
        await sql.chat.update(chatId, chatPatch);
      }
    }
  });
  displayController.reload();
}

/**
 * Parameters for executing a button trigger.
 * 버튼 트리거 실행 매개변수.
 */
interface ButtonTriggerParams {
  currentChar: NonNullable<Awaited<ReturnType<typeof loadFullCharacter>>>;
  currentChat: ChatFields;
  messages: Message[];
  triggerName: string | null;
  triggerId: string | null;
  buttonEvent: string | null;
}

/**
 * Runs a manual or Lua button trigger for the clicked element.
 * 클릭한 요소에 대한 수동 또는 Lua 버튼 트리거를 실행함.
 *
 * @param params - Button trigger execution parameters. 버튼 트리거 실행 매개변수.
 * @returns Trigger result when one was produced. 생성된 트리거 결과.
 */
async function executeButtonTrigger(
  params: ButtonTriggerParams,
): Promise<TriggerResultLike> {
  const { currentChar, currentChat, messages, triggerName, triggerId, buttonEvent } =
    params;
  const executionTarget = {
    characterId: currentChar.chaId,
    chatId: currentChat.id,
  };
  if (triggerName) {
    const { runTrigger } = await import("src/ts/process/scripts/triggers");
    return runTrigger(currentChar, "manual", {
      chat: { ...currentChat, message: messages },
      target: executionTarget,
      manualName: triggerName,
      triggerId: triggerId || undefined,
    });
  }
  if (buttonEvent) {
    const { runLuaInteractionTrigger } = await import("src/ts/process/lua");
    return runLuaInteractionTrigger(
      "button",
      currentChar,
      buttonEvent,
      undefined,
      executionTarget,
    );
  }
  return null;
}

/**
 * Handles clicks on elements marked with trigger attributes inside a message.
 * 메시지 내부의 트리거 속성이 있는 요소 클릭을 처리함.
 *
 * @param event - Captured click event. 캡처된 클릭 이벤트.
 * @param hideButtons - Whether message interactions are hidden. 메시지 상호작용 숨김 여부.
 * @param hasActiveCharacter - Whether a character is currently active. 현재 활성 캐릭터 존재 여부.
 */
export async function handleButtonTriggerWithin(
  event: UIEvent,
  hideButtons: boolean,
  hasActiveCharacter: boolean,
): Promise<void> {
  if (hideButtons || !hasActiveCharacter) return;
  if (!(event.target instanceof Element)) return;
  const origin = event.target.closest("[risu-trigger], [risu-btn]");
  if (!origin) return;

  const [currentChar, currentChat, messages] = await Promise.all([
    loadFullCharacter(),
    loadFullChat(),
    loadFullMessages(),
  ]);
  if (!currentChar || isGroupCharacterLike(currentChar) || !currentChat) {
    return;
  }

  const triggerName = origin.getAttribute("risu-trigger");
  const triggerId = origin.getAttribute("risu-id");
  const buttonEvent = origin.getAttribute("risu-btn");
  const triggerResult = await executeButtonTrigger({
    currentChar,
    currentChat,
    messages,
    triggerName,
    triggerId,
    buttonEvent,
  });
  await persistTriggerResult(currentChat, messages, triggerResult);

  if (triggerName && triggerId) {
    setTimeout(() => {
      CurrentTriggerIdStore.set(null);
    }, 100);
  }
}

/**
 * Collects form fields into a typed record, preserving repeated keys as arrays.
 * 반복 키를 배열로 보존하면서 폼 필드를 타입이 지정된 레코드로 수집함.
 *
 * @param form - Form element being submitted. 제출 중인 폼 요소.
 * @param submitter - Submit button that triggered submission. 제출을 트리거한 버튼.
 * @returns Collected form entries. 수집된 폼 항목.
 */
function readFormData(
  form: HTMLFormElement,
  submitter: HTMLElement | null,
): Record<string, FormDataEntryValue | FormDataEntryValue[]> {
  const data: Record<string, FormDataEntryValue | FormDataEntryValue[]> = {};
  for (const [key, value] of new FormData(form, submitter)) {
    const existing = Object.hasOwn(data, key) ? data[key] : undefined;
    if (existing === undefined) {
      data[key] = value;
    } else if (Array.isArray(existing)) {
      existing.push(value);
    } else {
      data[key] = [existing, value];
    }
  }
  return data;
}

/**
 * Handles form submissions inside a message.
 * 메시지 내부의 폼 제출을 처리함.
 *
 * @param event - Captured submit event. 캡처된 제출 이벤트.
 * @param hideButtons - Whether message interactions are hidden. 메시지 상호작용 숨김 여부.
 */
export async function handleFormTriggerWithin(
  event: SubmitEvent,
  hideButtons: boolean,
): Promise<void> {
  event.preventDefault();
  if (hideButtons) return;
  if (!(event.target instanceof HTMLFormElement)) return;
  const formEvent = event.target.getAttribute("risu-form");
  if (!formEvent) return;

  const [currentChar, currentChat, messages] = await Promise.all([
    loadFullCharacter(),
    loadFullChat(),
    loadFullMessages(),
  ]);
  if (!currentChar || isGroupCharacterLike(currentChar) || !currentChat) {
    return;
  }

  const data = readFormData(event.target, event.submitter);
  const { runLuaInteractionTrigger } = await import("src/ts/process/lua");
  const triggerResult = await runLuaInteractionTrigger(
    "form",
    currentChar,
    formEvent,
    { data },
    {
      characterId: currentChar.chaId,
      chatId: currentChat.id,
    },
  );
  await persistTriggerResult(currentChat, messages, triggerResult);
}
