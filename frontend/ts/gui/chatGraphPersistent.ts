import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { loadChatMessages } from "src/ts/storage/sql/messagePersistence";
import type { Message as LegacyMessage } from "@risuai/protocol/domain/legacy/chat.ts";
import type { Message } from "@risuai/protocol/domain/database.ts";
import type { SqlChatBranchGraphData } from "@risuai/storage-core/sqlStorage";
import type {
  ChatBranchGraph,
  ChatGraphBuildOptions,
} from "./chatGraphTypes";
import { buildChatMessageGraph } from "./chatGraphBuild";

/** Legacy chat object accepted by {@link getChatBranches}. {@link getChatBranches}가 받는 레거시 채팅 객체. */
type Chat = { message?: Array<Message | LegacyMessage> };

/**
 * Builds a chat branch graph from a persisted SQL branch graph snapshot.
 * 저장된 SQL 분기 그래프 스냅샷으로 채팅 분기 그래프를 빌드한다.
 *
 * @param snapshot - Persisted branch graph data. 저장된 분기 그래프 데이터.
 * @param options - Graph build options. 그래프 빌드 옵션.
 * @returns Rendered chat branch graph. 렌더링된 채팅 분기 그래프.
 */
export function getChatBranchesFromPersistentGraph(
  snapshot: SqlChatBranchGraphData,
  options: ChatGraphBuildOptions = {},
): ChatBranchGraph {
  const messageById = new Map<string, Message>();
  for (const message of snapshot.messages) {
    if (message.chatId) messageById.set(message.chatId, message);
  }
  const parentById = new Map(
    snapshot.links.map((link) => [link.messageId, link.parentMessageId]),
  );

  const timelineForHead = (headMessageId?: string): Message[] => {
    const reversed: Message[] = [];
    const seen = new Set<string>();
    let messageId = headMessageId;
    while (messageId && !seen.has(messageId)) {
      seen.add(messageId);
      const message = messageById.get(messageId);
      if (message) reversed.push(message);
      messageId = parentById.get(messageId);
    }
    return reversed.reverse();
  };

  return buildChatMessageGraph(
    snapshot.branches.map((branch) => ({
      branchId: branch.id,
      reason: branch.reason,
      active: branch.id === snapshot.activeBranchId,
      messages: timelineForHead(branch.headMessageId || branch.forkMessageId),
    })),
    options,
  );
}

/**
 * Builds a chat branch graph from a supplied chat or the active chat in SQL storage.
 * 전달된 채팅 또는 SQL 저장소의 활성 채팅으로 채팅 분기 그래프를 생성한다.
 *
 * @param targetChat - Explicit chat to render; `undefined` loads the active chat. 렌더링할 명시적 채팅 (`undefined`이면 활성 채팅 로드).
 * @param options - Graph build options. 그래프 빌드 옵션.
 * @returns Rendered chat branch graph. 렌더링된 채팅 분기 그래프.
 */
export async function getChatBranches(
  targetChat?: Chat | null,
  options: ChatGraphBuildOptions = {},
): Promise<ChatBranchGraph> {
  let messages: Message[];
  if (targetChat === undefined) {
    const chatId = activeSelection.chatId;
    if (!chatId) return buildChatMessageGraph([], options);
    const sql = await getSqlStorage();
    messages = await loadChatMessages(sql, chatId);
  } else {
    if (!targetChat) return buildChatMessageGraph([], options);
    const defaults = {
      illustrations: [],
      saying: "",
      chatId: "",
      time: 0,
      generationInfo: {},
      promptInfo: {},
      name: "",
      otherUser: false,
      disabled: false,
      isComment: false,
    };
    messages = (targetChat.message ?? []).map((m) =>
      "illustrations" in m ? m : { ...defaults, ...m },
    );
  }
  return buildChatMessageGraph(
    [
      {
        branchId: "__current__",
        reason: "root",
        active: true,
        messages,
      },
    ],
    options,
  );
}