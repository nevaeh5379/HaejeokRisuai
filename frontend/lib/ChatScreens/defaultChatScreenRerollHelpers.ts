import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { saveChatMessage } from "src/ts/storage/sql/messagePersistence";
import { resolveRerollTarget } from "src/ts/chat/chatReroll";
import { v4 } from "uuid";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type { Message } from "@risuai/protocol/domain/database.ts";
import type { SqlChatBranchSummary } from "@risuai/storage-core/sqlStorage";
import { updateActiveChat } from "./defaultChatScreenHelpers";

/** Resolved reroll branch alternatives for one message position. */
/** 한 메시지 위치에 대한 리롤 브랜치 대안입니다. */
export interface RerollAlternatives {
  parentBranchId: string;
  branchIds: string[];
  currentIndex: number;
}

/** Active branch resolution result. */
/** 활성 브랜치 확인 결과입니다. */
interface ActiveBranchResolution {
  activeId: string;
  active: SqlChatBranchSummary;
}

/**
 * Finds the active branch or falls back to the root branch.
 * 활성 브랜치를 찾거나 루트 브랜치로 대체합니다.
 *
 * @param branches - Branch summaries for the chat. 채팅의 브랜치 요약 목록입니다.
 * @param activeBranchId - Persisted active branch identifier. 저장된 활성 브랜치 식별자입니다.
 * @returns Resolved active branch, or null when unavailable. 확인된 활성 브랜치 또는 사용할 수 없으면 null입니다.
 */
function resolveActiveBranch(
  branches: readonly SqlChatBranchSummary[],
  activeBranchId: string | undefined,
): ActiveBranchResolution | null {
  const activeId =
    activeBranchId ?? branches.find((branch) => branch.reason === "root")?.id;
  if (!activeId) return null;
  const active = branches.find((branch) => branch.id === activeId);
  if (!active) return null;
  return { activeId, active };
}

/**
 * Checks whether the active branch shares the same reroll fork.
 * 활성 브랜치가 동일한 리롤 포크를 공유하는지 확인합니다.
 *
 * @param active - Active branch summary. 활성 브랜치 요약입니다.
 * @param forkMessageId - Current fork message identifier. 현재 포크 메시지 식별자입니다.
 * @returns True when the branch can reuse its parent. 브랜치가 부모를 재사용할 수 있으면 true입니다.
 */
function isSameRerollFork(
  active: SqlChatBranchSummary,
  forkMessageId: string | undefined,
): boolean {
  return (
    active.reason === "reroll" &&
    (!active.forkMessageId ||
      !forkMessageId ||
      active.forkMessageId === forkMessageId)
  );
}

/**
 * Resolves the parent branch identifier for reroll alternatives.
 * 리롤 대안의 부모 브랜치 식별자를 확인합니다.
 *
 * @param active - Active branch summary. 활성 브랜치 요약입니다.
 * @param forkMessageId - Current fork message identifier. 현재 포크 메시지 식별자입니다.
 * @returns Parent branch identifier. 부모 브랜치 식별자입니다.
 */
function resolveRerollParentBranchId(
  active: SqlChatBranchSummary,
  forkMessageId: string | undefined,
): string {
  return isSameRerollFork(active, forkMessageId)
    ? (active.parentBranchId ?? active.id)
    : active.id;
}

/**
 * Checks whether a branch is a sibling reroll alternative.
 * 브랜치가 형제 리롤 대안인지 확인합니다.
 *
 * @param branch - Candidate branch summary. 후보 브랜치 요약입니다.
 * @param parentBranchId - Parent branch identifier. 부모 브랜치 식별자입니다.
 * @param forkMessageId - Current fork message identifier. 현재 포크 메시지 식별자입니다.
 * @returns True when the branch belongs to the same reroll group. 브랜치가 같은 리롤 그룹에 속하면 true입니다.
 */
function isRerollSibling(
  branch: SqlChatBranchSummary,
  parentBranchId: string,
  forkMessageId: string | undefined,
): boolean {
  return (
    branch.reason === "reroll" &&
    branch.parentBranchId === parentBranchId &&
    (!forkMessageId ||
      !branch.forkMessageId ||
      branch.forkMessageId === forkMessageId)
  );
}

/**
 * Resolves all reroll branch alternatives for a message position.
 * 메시지 위치에 대한 모든 리롤 브랜치 대안을 확인합니다.
 *
 * @param chatId - Chat identifier. 채팅 식별자입니다.
 * @param branchMessageIndex - Message index where the branch starts. 브랜치가 시작되는 메시지 인덱스입니다.
 * @param messages - Current message list. 현재 메시지 목록입니다.
 * @param activeBranchId - Persisted active branch identifier. 저장된 활성 브랜치 식별자입니다.
 * @returns Resolved alternatives, or null when unavailable. 확인된 대안 또는 사용할 수 없으면 null입니다.
 */
export async function resolveRerollAlternatives(
  chatId: string | undefined,
  branchMessageIndex: number,
  messages: readonly Message[],
  activeBranchId: string | undefined,
): Promise<RerollAlternatives | null> {
  if (!chatId) return null;
  const storage = await getSqlStorage();
  const branches = await storage.branch.list(chatId);
  const forkMessageId = messages.at(branchMessageIndex)?.chatId;
  const resolved = resolveActiveBranch(branches, activeBranchId);
  if (!resolved) return null;
  const parentBranchId = resolveRerollParentBranchId(
    resolved.active,
    forkMessageId,
  );
  const siblings = branches
    .filter((branch) =>
      isRerollSibling(branch, parentBranchId, forkMessageId),
    )
    .sort((a, b) => a.createdAt - b.createdAt);
  const branchIds = [
    parentBranchId,
    ...siblings
      .map((branch) => branch.id)
      .filter((id) => id !== parentBranchId),
  ];
  return {
    parentBranchId,
    branchIds,
    currentIndex: Math.max(0, branchIds.indexOf(resolved.activeId)),
  };
}

/**
 * Activates a branch and refreshes chat messages.
 * 브랜치를 활성화하고 채팅 메시지를 새로고침합니다.
 *
 * @param chatId - Chat identifier. 채팅 식별자입니다.
 * @param branchId - Branch identifier to activate. 활성화할 브랜치 식별자입니다.
 * @param refreshMessages - Callback refreshing messages. 메시지를 새로고침하는 콜백입니다.
 */
async function persistBranchSwitch(
  chatId: string,
  branchId: string,
  refreshMessages: () => void,
): Promise<void> {
  const storage = await getSqlStorage();
  await storage.branch.activate(chatId, branchId);
  void updateActiveChat({ activeBranchId: branchId });
  refreshMessages();
}

interface CreateRerollBranchParams {
  chatId: string;
  branchMessageIndex: number;
  parentBranchId: string;
  messages: Message[];
  refreshMessages: () => void;
}

/**
 * Creates a reroll branch and truncates the working message list.
 * 리롤 브랜치를 생성하고 작업 메시지 목록을 잘라냅니다.
 *
 * @param params - Reroll branch creation parameters. 리롤 브랜치 생성 매개변수입니다.
 */
async function createRerollBranch(
  params: CreateRerollBranchParams,
): Promise<void> {
  const {
    chatId,
    branchMessageIndex,
    parentBranchId,
    messages,
    refreshMessages,
  } = params;
  const storage = await getSqlStorage();
  const forkMessage = messages.at(branchMessageIndex);
  if (!forkMessage?.chatId) {
    throw new Error(
      "Cannot reroll a message without a persistent message id",
    );
  }
  const branch = await storage.branch.create({
    id: v4(),
    chatId,
    parentBranchId,
    forkMessageId: forkMessage.chatId,
    reason: "reroll",
    createdAt: Date.now(),
  });
  void updateActiveChat({ activeBranchId: branch.id });
  messages.splice(branchMessageIndex + 1);
  refreshMessages();
}

interface ApplyPrerollParams {
  options: RerollConversationOptions;
  messages: Message[];
  branchMessageIndex: number;
  parentBranchId: string;
  sourceResponse: Message | undefined;
}

/**
 * Applies a stored preroll response when one is available.
 * 저장된 사전 리롤 응답이 있으면 적용합니다.
 *
 * @param params - Preroll application parameters. 사전 리롤 적용 매개변수입니다.
 * @returns True when a preroll response was applied. 사전 리롤 응답을 적용했으면 true입니다.
 */
async function applyPrerollResponse(
  params: ApplyPrerollParams,
): Promise<boolean> {
  const {
    options,
    messages,
    branchMessageIndex,
    parentBranchId,
    sourceResponse,
  } = params;
  if (!sourceResponse) return false;
  const genId = sourceResponse.generationInfo?.generationId;
  if (!genId) return false;
  const { Prereroll } = await import("src/ts/process/chat/prereroll");
  const preroll = Prereroll(genId);
  if (!preroll) return false;
  await createRerollBranch({
    chatId: options.activeChat.id,
    branchMessageIndex,
    parentBranchId,
    messages,
    refreshMessages: options.refreshMessages,
  });
  const rerolledMessage = {
    ...sourceResponse,
    data: preroll,
    chatId: v4(),
  };
  messages.push(rerolledMessage);
  await saveChatMessage(options.activeChat.id, rerolledMessage);
  options.refreshMessages();
  return true;
}

/** Options for rerolling the active conversation. */
/** 활성 대화를 리롤하기 위한 옵션입니다. */
export interface RerollConversationOptions {
  activeChat: ChatFields;
  messages: readonly Message[];
  targetMessageIndex?: number;
  activeBranchId?: string;
  refreshMessages: () => void;
  closeMenu: () => void;
  sendChatMain: () => Promise<boolean>;
  snapshotMessage: (message: Message) => Message;
}

/**
 * Rerolls the conversation or moves to the next existing branch.
 * 대화를 리롤하거나 다음 기존 브랜치로 이동합니다.
 *
 * @param options - Reroll conversation options. 리롤 대화 옵션입니다.
 */
export async function rerollConversation(
  options: RerollConversationOptions,
): Promise<void> {
  if (options.messages.length === 0) return;
  const messages = [...options.messages];
  const target = resolveRerollTarget(messages, options.targetMessageIndex);
  if (!target) return;
  const alternatives = await resolveRerollAlternatives(
    options.activeChat.id,
    target.branchMessageIndex,
    messages,
    options.activeBranchId,
  );
  if (!alternatives) return;

  const nextBranchId = alternatives.branchIds.at(
    alternatives.currentIndex + 1,
  );
  if (nextBranchId) {
    await persistBranchSwitch(
      options.activeChat.id,
      nextBranchId,
      options.refreshMessages,
    );
    return;
  }

  const responseCandidate =
    target.responseMessageIndex === null
      ? undefined
      : messages.at(target.responseMessageIndex);
  const sourceResponse = responseCandidate
    ? options.snapshotMessage(responseCandidate)
    : undefined;
  const appliedPreroll = await applyPrerollResponse({
    options,
    messages,
    branchMessageIndex: target.branchMessageIndex,
    parentBranchId: alternatives.parentBranchId,
    sourceResponse,
  });
  if (appliedPreroll) return;

  options.closeMenu();
  await createRerollBranch({
    chatId: options.activeChat.id,
    branchMessageIndex: target.branchMessageIndex,
    parentBranchId: alternatives.parentBranchId,
    messages,
    refreshMessages: options.refreshMessages,
  });
  await options.sendChatMain();
}

/**
 * Moves to the previous reroll branch when one exists.
 * 이전 리롤 브랜치가 있으면 이동합니다.
 *
 * @param options - Reroll conversation options. 리롤 대화 옵션입니다.
 */
export async function unRerollConversation(
  options: RerollConversationOptions,
): Promise<void> {
  const messages = [...options.messages];
  const target = resolveRerollTarget(messages, options.targetMessageIndex);
  if (!target) return;
  const alternatives = await resolveRerollAlternatives(
    options.activeChat.id,
    target.branchMessageIndex,
    messages,
    options.activeBranchId,
  );
  if (!alternatives || alternatives.currentIndex <= 0) return;
  const previousBranchId = alternatives.branchIds.at(
    alternatives.currentIndex - 1,
  );
  if (!previousBranchId) return;
  await persistBranchSwitch(
    options.activeChat.id,
    previousBranchId,
    options.refreshMessages,
  );
}
