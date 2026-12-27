<script lang="ts">
  import type { Message } from "@risuai/protocol/domain/database.ts";
  import { getAllContexts, onDestroy, untrack } from "svelte";
  import { selectedCharID } from "src/ts/core/stores.svelte";
  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
  import { ChatListRenderer } from "src/ts/chatRender";
  import { getChatScreenContext } from "./chatScreenContext.svelte";
  import { get } from "svelte/store";
  import { getLogger } from "@logtape/logtape";

  const logger = getLogger(["haejeok", "chats"]);
  const rootKeys = ["autoScrollToNewMessage", "alwaysScrollToNewMessage"] as const;
  const settingsDefaults = {
    autoScrollToNewMessage: false,
    alwaysScrollToNewMessage: false,
  };
  const settingsQuery = createSqlQuery({
    query: async () => {
      trackSettingKeys(rootKeys);
      const sql = await getSqlStorage();
      return sql.setting.getMany(rootKeys);
    },
  });
  const appSettings = $derived({
    ...settingsDefaults,
    ...(settingsQuery.data ?? {}),
  });
  const getCurrentChatRoomId = () => {
    if (targetCharacterIndex < 0 || targetChatIndex < 0) return null;
    return activeSelection.chatId;
  };

  let {
    messages,
    messagesReady = true,
    messageOffset = 0,
    totalMessageCount,
    onReroll = () => {},
    unReroll = () => {},
    currentUsername,
    userIcon,
    loadPages = messages.length,
    userIconPortrait,
    hasNewUnreadMessage = $bindable(false),
    hideButtons = false,
    renderFromBeginning = false,
    targetCharacterIndex = get(selectedCharID),
    targetChatIndex = 0,
  }: {
    messages: Message[];
    messagesReady?: boolean;
    messageOffset?: number;
    totalMessageCount?: number;
    onReroll?: (messageIndex?: number) => void | Promise<void>;
    unReroll?: (messageIndex?: number) => void | Promise<void>;
    currentUsername: string;
    userIcon: string;
    loadPages?: number;
    userIconPortrait?: boolean;
    hasNewUnreadMessage?: boolean;
    hideButtons?: boolean;
    renderFromBeginning?: boolean;
    targetCharacterIndex?: number;
    targetChatIndex?: number;
  } = $props();

  let chatBody: HTMLDivElement | null;
  const hostContext = getAllContexts<Map<string | symbol, object>>();
  const sharedChatScreen = getChatScreenContext();
  const renderer = new ChatListRenderer(hostContext);

  onDestroy(() => {
    renderer.dispose();
  });

  function checkIfAtBottom() {
    if (!chatBody || !chatBody.parentElement) return true;
    const sc = chatBody.parentElement;
    const lastEl = chatBody.firstElementChild;
    if (!lastEl) return true;
    const rect = lastEl.getBoundingClientRect();
    const scRect = sc.getBoundingClientRect();
    return rect.top <= scRect.bottom + 100;
  }

  export const scrollToLatestMessage = () => {
    if (!chatBody) return;
    hasNewUnreadMessage = false;
    const element = chatBody.firstElementChild;
    if (element) {
      element.scrollIntoView({ behavior: "instant", block: "start" });
    }
  };

  /**
   * Determines whether a newly arrived character message should trigger a
   * scroll or unread reaction in the chat list.
   * 새로 도착한 캐릭터 메시지가 채팅 목록에서 스크롤 또는 안읽음 반응을
   * 일으킬지 판단함.
   *
   * @param isSameChat - Whether the active chat room is unchanged since the previous sync. 이전 동기화 이후 활성 채팅방이 동일한지 여부.
   * @param totalCount - Total message count across the active chat. 활성 채팅의 전체 메시지 수.
   * @returns `true` when the latest message warrants a reaction. 최신 메시지에 반응해야 하면 `true`.
   */
  function isNewMessageWorthReacting(
    isSameChat: boolean,
    totalCount: number,
  ): boolean {
    const autoScroll = untrack(() => appSettings.autoScrollToNewMessage);
    return (
      !hideButtons &&
      isSameChat &&
      totalCount > previousLength &&
      messages[messages.length - 1]?.role === "char" &&
      autoScroll === true
    );
  }

  /**
   * Determines whether auto-scrolling to the latest message is allowed.
   * Scrolling is forbidden while reading from the beginning: the render window
   * is anchored at index 0, so the latest message is not mounted and
   * firstElementChild is not the latest message. An unread indicator is shown
   * instead, even when alwaysScrollToNewMessage is enabled.
   * 최신 메시지로 자동 스크롤할 수 있는지 판단함. 맨 위에서 읽는 중에는
   * 렌더 윈도우가 인덱스 0에 고정되어 최신 메시지가 마운트되지 않고
   * firstElementChild가 최신 메시지가 아니므로 스크롤을 금지함.
   * alwaysScrollToNewMessage가 활성화되어 있어도 안읽음 표시를 대신함.
   *
   * @param wasAtBottom - Whether the viewport was near the bottom before syncing. 동기화 전에 뷰포트가 하단 근처에 있었는지 여부.
   * @returns `true` when auto-scrolling to the latest message is permitted. 최신 메시지로 자동 스크롤이 허용되면 `true`.
   */
  function canAutoScrollToLatestMessage(wasAtBottom: boolean): boolean {
    const alwaysScroll = untrack(() => appSettings.alwaysScrollToNewMessage);
    return !renderFromBeginning && (wasAtBottom || alwaysScroll === true);
  }

  /**
   * Reacts to newly arrived messages: shows the unread button when scrolling
   * is not allowed, logs an error when scrolling is allowed but no element is
   * mounted, and otherwise auto-scrolls to the latest message.
   * 새로 도착한 메시지에 반응함. 자동 스크롤이 허용되지 않으면 안읽음
   * 버튼을 띄우고, 자동 스크롤이 허용됐지만 마운트된 요소가 없으면 에러를
   * 기록하며, 그 외에는 최신 메시지로 자동 스크롤함.
   *
   * @param isSameChat - Whether the active chat room is unchanged since the previous sync. 이전 동기화 이후 활성 채팅방이 동일한지 여부.
   * @param wasAtBottom - Whether the viewport was near the bottom before syncing. 동기화 전에 뷰포트가 하단 근처에 있었는지 여부.
   * @param totalCount - Total message count across the active chat. 활성 채팅의 전체 메시지 수.
   */
  function reactToNewMessage(
    isSameChat: boolean,
    wasAtBottom: boolean,
    totalCount: number,
  ): void {
    if (!isNewMessageWorthReacting(isSameChat, totalCount)) return;

    if (!canAutoScrollToLatestMessage(wasAtBottom)) {
      hasNewUnreadMessage = true;
      return;
    }

    const scrollTarget = chatBody?.firstElementChild ?? null;
    if (scrollTarget === null) {
      // If auto-scroll was allowed but no message element is mounted, this is
      // an exceptional state.
      // 자동 스크롤이 허용됐는데 마운트된 메시지 요소가 없으면 예외 상태다.
      logger.error(
        "Auto-scroll to the latest message was requested, but no message element is mounted in the chat body.",
      );
      return;
    }

    setTimeout(() => {
      scrollTarget.scrollIntoView({ behavior: "instant", block: "start" });
    }, 700);
  }

  let previousLength = 0;
  let previousChatRoomId: string | null = null;
  let sharedChatIsStreaming = $derived(sharedChatScreen?.chat?.isStreaming);
  let sharedChatStreamingMode = $derived(
    sharedChatScreen?.chat?.activeStreamingDisplayOptimizationMode,
  );
  let sharedStreamingMode = $derived(
    sharedChatScreen?.chatSettings.streamingDisplayOptimizationMode,
  );

  $effect(() => {
    if (chatBody === null) {
      logger.error("chatBody is null.");
    } else {
      renderer.attach(chatBody);
    }

    const currentChatRoomId = getCurrentChatRoomId();
    const isSameChat = currentChatRoomId === previousChatRoomId;
    if (!isSameChat) {
      untrack(() => {
        renderer.clear();
      });
    }
    if (!messagesReady) {
      previousLength = 0;
      previousChatRoomId = currentChatRoomId;
      return;
    }

    const totalCount = totalMessageCount ?? messageOffset + messages.length;
    const shouldReactToNewMessage = isNewMessageWorthReacting(
      isSameChat,
      totalCount,
    );
    const wasAtBottom = shouldReactToNewMessage ? checkIfAtBottom() : true;
    const streamingChatFields = sharedChatScreen
      ? {
          isStreaming: sharedChatIsStreaming,
          activeStreamingDisplayOptimizationMode: sharedChatStreamingMode,
        }
      : undefined;
    const syncInput = {
      messages,
      messageOffset,
      totalMessageCount: totalCount,
      currentUsername,
      userIcon,
      loadPages,
      userIconPortrait,
      hideButtons,
      renderFromBeginning,
      onReroll,
      unReroll,
      character: sharedChatScreen?.character,
      chat: streamingChatFields,
      streamingDisplayOptimizationMode: sharedStreamingMode,
    };
    untrack(() => {
      void renderer.sync(syncInput);
    });

    if (shouldReactToNewMessage) {
      reactToNewMessage(isSameChat, wasAtBottom, totalCount);
    }

    previousLength = totalCount;
    previousChatRoomId = currentChatRoomId;
  });
</script>

<div class="flex flex-col-reverse" bind:this={chatBody}></div>
