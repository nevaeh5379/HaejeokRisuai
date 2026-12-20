import { mount, unmount } from "svelte";
import Chat from "src/lib/ChatScreens/Chat.svelte";
import { getCharImage } from "src/ts/character/image";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import type { simpleCharacterArgument } from "src/ts/parser/parser.svelte";
import { chatFoldedStateMessageIndex } from "src/ts/core/globalApi.svelte";
import { getAbsoluteChatMessageIndex } from "src/ts/chat/chatLoadPages";
import { illustrationDisplayLayout } from "src/ts/process/illustration/illustrationDisplay";
import {
  messageRenderKey,
  resolveLoadWindow,
  sameRenderSignature,
} from "./renderSignature";
import type {
  ChatInstance,
  ChatListSyncInput,
  RenderEntry,
  RenderSignature,
} from "./types";

/**
 * Manages the imperative DOM lifecycle of mounted `Chat.svelte` instances
 * inside a chat list container. Structural changes (message text, index,
 * streaming transitions) remount only the affected entry, while display-only
 * reloads are handled inside `Chat.svelte` via `displayController.revision`.
 *
 * 채팅 목록 컨테이너 내부에 마운트된 `Chat.svelte` 인스턴스들의 명령형 DOM
 * 생명주기를 관리합니다. 구조적 변경(메시지 텍스트, 인덱스, 스트리밍 전환)이
 * 있을 때만 해당 항목을 재마운트하며, 단순 디스플레이 리로드는 `Chat.svelte`
 * 내부의 `displayController.revision`으로 처리합니다.
 */
export class ChatListRenderer {
  private container: HTMLDivElement | null = null;
  private readonly entries = new Map<string, RenderEntry>();
  private syncSequence = 0;

  /**
   * Binds the target DOM container element that hosts rendered message nodes.
   * 렌더링된 메시지 노드를 담을 대상 DOM 컨테이너 요소를 연결합니다.
   *
   * @param container - Host container element or `null` when detached. 호스트 컨테이너 요소이며 분리 시 `null`입니다.
   */
  attach(container: HTMLDivElement | null): void {
    this.container = container;
  }

  /**
   * Unmounts every tracked `Chat` component and clears the container DOM.
   * 추적 중인 모든 `Chat` 컴포넌트를 언마운트하고 컨테이너 DOM을 비웁니다.
   */
  clear(): void {
    this.entries.forEach(({ instance }) => {
      try {
        unmount(instance);
      } catch {
        // Ignore teardown errors from already-destroyed components.
      }
    });
    this.entries.clear();
    if (this.container) {
      this.container.innerHTML = "";
    }
  }

  /**
   * Synchronizes the mounted `Chat` instances against the latest message list.
   * Reads the active selection, character, chat, and streaming settings directly
   * from SQL storage before mounting message components.
   *
   * 최신 메시지 목록에 맞추어 마운트된 `Chat` 인스턴스들을 동기화합니다.
   * 메시지 컴포넌트를 마운트하기 전에 활성 선택, 캐릭터, 채팅, 스트리밍 설정을
   * SQL 저장소에서 직접 읽습니다.
   *
   * @param input - Current chat list render parameters. 현재 채팅 목록 렌더링 매개변수입니다.
   */
  async sync(input: ChatListSyncInput): Promise<void> {
    const chatBody = this.container;
    if (!chatBody) return;

    const {
      messages,
      currentUsername,
      userIcon,
      loadPages,
      userIconPortrait,
      hideButtons,
      renderFromBeginning,
      onReroll,
      unReroll,
    } = input;

    const sequence = ++this.syncSequence;
    const chaId = activeSelection.chaId;
    const chatId = activeSelection.chatId;
    const sql = await getSqlStorage();
    const [settings, characterFields, chatFields] = await Promise.all([
      sql.setting.getMany(["streamingDisplayOptimizationMode"]),
      chaId
        ? sql.character.read(
            chaId,
            "type",
            "image",
            "largePortrait",
            "name",
            "customscript",
            "chaId",
            "additionalAssets",
            "virtualscript",
            "emotionImages",
            "triggerscript",
          )
        : Promise.resolve(null),
      chatId
        ? sql.chat.read(
            chatId,
            "isStreaming",
            "activeStreamingDisplayOptimizationMode",
          )
        : Promise.resolve(null),
    ]);
    if (sequence !== this.syncSequence || this.container !== chatBody) return;

    let nextKey: string | null = null;
    const currentKeys = new Set<string>();
    const charImage = getCharImage(
      characterFields?.image ?? "",
      "css",
      { thumbnail: true },
    ).then((v) => v ?? "");
    const userImage = getCharImage(userIcon, "css", { thumbnail: true }).then(
      (v) => v ?? "",
    );
    const characterType: string = characterFields?.type ?? "";
    const simpleChar: simpleCharacterArgument | null =
      characterFields && characterType === "character"
        ? {
            type: "simple",
            customscript: characterFields.customscript,
            chaId: characterFields.chaId,
            additionalAssets: characterFields.additionalAssets,
            virtualscript: characterFields.virtualscript,
            emotionImages: characterFields.emotionImages,
            triggerscript: characterFields.triggerscript,
          }
        : null;

    const isStreaming = chatFields?.isStreaming ?? false;
    const configuredPerformanceMode =
      settings.streamingDisplayOptimizationMode ?? "off";
    const performanceMode = isStreaming
      ? (chatFields?.activeStreamingDisplayOptimizationMode ??
        configuredPerformanceMode)
      : configuredPerformanceMode;
    const activeStreamingIndex =
      performanceMode !== "off" && isStreaming ? messages.length - 1 : -1;

    const { loadStart, loadEnd } = resolveLoadWindow(
      messages.length,
      loadPages,
      renderFromBeginning,
      hideButtons,
      chatFoldedStateMessageIndex.index,
    );

    for (let i = loadStart; i >= loadEnd; i--) {
      if (i < 0) break;
      const message = messages[i];
      const scriptIdx = getAbsoluteChatMessageIndex(i, 0);
      const key = messageRenderKey(message, i);
      currentKeys.add(key);

      const messageLargePortrait =
        message.role === "user"
          ? (userIconPortrait ?? false)
          : (characterFields?.largePortrait ?? false);
      const activeStreamingMessage =
        i === activeStreamingIndex && message.role === "char";
      const rerollIcon = message.role === "char" || message.role === "user";

      const signature: RenderSignature = {
        // Image tokens change on completion/reroll without changing narrative text.
        data: activeStreamingMessage
          ? ""
          : illustrationDisplayLayout(message.data, message.illustrations)
              .display,
        idx: i,
        scriptIdx,
        role: message.role,
        name:
          message.role === "user"
            ? currentUsername
            : message.name || characterFields?.name || "",
        largePortrait: messageLargePortrait,
        disabled: message.disabled,
        hideButtons,
        isComment: message.isComment ?? false,
        activeStreaming: activeStreamingMessage,
        rerollIcon,
        generationInfo: message.generationInfo,
      };

      let entry = this.entries.get(key);
      if (!entry || !sameRenderSignature(entry.signature, signature)) {
        let element: HTMLDivElement;
        if (entry) {
          try {
            unmount(entry.instance);
          } catch {
            // Ignore teardown errors from already-destroyed components.
          }
          element = entry.element;
        } else {
          element = document.createElement("div");
          element.classList.add("chat-message-container");
          const nextElement = nextKey
            ? this.entries.get(nextKey)?.element
            : null;
          if (nextElement) {
            chatBody.insertBefore(element, nextElement.nextSibling);
          } else {
            chatBody.prepend(element);
          }
        }

        const messageState = $state({ value: message });
        const instance = mount(Chat, {
          target: element,
          props: {
            get message() {
              return messageState.value.data;
            },
            get sourceMessage() {
              return messageState.value;
            },
            isLastMemory: false,
            idx: i,
            scriptIdx,
            totalLength: messages.length,
            img: message.role === "user" ? userImage : charImage,
            onReroll,
            unReroll,
            rerollIcon,
            character: simpleChar,
            largePortrait: messageLargePortrait,
            messageGenerationInfo: message.generationInfo,
            role: message.role,
            name: signature.name,
            isComment: signature.isComment,
            disabled: message.disabled ?? false,
            isOptimizedStreamingMessage: activeStreamingMessage,
            streamingOptimizationMode: performanceMode,
            rawStreamingText: message.data,
            hideButtons,
          },
        }) as ChatInstance;

        entry = { signature, instance, element, messageState };
        this.entries.set(key, entry);
      } else {
        // Preserve Chat/ChatBody while SQL hydration replaces the resident message.
        entry.messageState.value = message;
        // Finished messages must not receive streaming-state writes on every hydration.
        if (activeStreamingMessage) {
          entry.instance.updateStreamingDisplay?.({
            isOptimizedStreamingMessage: activeStreamingMessage,
            streamingOptimizationMode: performanceMode,
            rawStreamingText: message.data,
          });
        }
      }
      nextKey = key;
    }

    for (const [key, entry] of this.entries) {
      if (currentKeys.has(key)) continue;
      try {
        unmount(entry.instance);
      } catch {
        // Ignore teardown errors from already-destroyed components.
      }
      entry.element.remove();
      this.entries.delete(key);
    }
  }

  /**
   * Releases all mounted components and detaches the host container reference.
   * 마운트된 모든 컴포넌트를 해제하고 호스트 컨테이너 참조를 분리합니다.
   */
  dispose(): void {
    this.clear();
    this.container = null;
  }
}
