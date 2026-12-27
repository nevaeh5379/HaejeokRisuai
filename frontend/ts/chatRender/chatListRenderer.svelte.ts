import { mount, unmount, untrack } from "svelte";
import { SvelteMap, SvelteSet } from "svelte/reactivity";
import isEqual from "lodash/isEqual";
import Chat from "src/lib/ChatScreens/Chat.svelte";
import { getCharImage } from "src/ts/character/image";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import {
  projectCharacterParseFields,
  readCharacterParseFields,
  type CharacterParseFields,
} from "src/ts/character/characterParseFields";

const projectedCharacterCache = new WeakMap<
  CharacterFields,
  CharacterParseFields
>();

/**
 * Memoizes `projectCharacterParseFields` by character object identity so
 * repeated list syncs pass a stable reference to `ChatBody`, avoiding deep
 * `isEqual` comparisons across large asset and script arrays.
 * 반복적인 목록 동기화에서 `ChatBody`에 안정적인 참조를 전달해 대용량
 * 에셋·스크립트 배열의 깊은 `isEqual` 비교를 피하도록 캐릭터 객체 정체성별로
 * `projectCharacterParseFields`를 메모이제이션함.
 *
 * @param character - Source character fields. 원본 캐릭터 필드.
 * @returns Stable projected parse fields. 안정적인 투영 파싱 필드.
 */
function memoizedProjectCharacterParseFields(
  character: CharacterFields,
): CharacterParseFields {
  const cached = projectedCharacterCache.get(character);
  if (cached) return cached;
  const projected = projectCharacterParseFields(character);
  projectedCharacterCache.set(character, projected);
  return projected;
}
import { z } from "zod";

const chatInstanceHostSchema = z.object({
  updateStreamingDisplay: z.function(),
});
import { chatFoldedStateMessageIndex } from "src/ts/core/globalApi.svelte";
import { getAbsoluteChatMessageIndex } from "src/ts/chat/chatLoadPages";
import { illustrationDisplayLayoutEntries } from "src/ts/process/illustration/illustrationDisplay";
import type {
  Message,
  StreamingDisplayOptimizationMode,
} from "@risuai/protocol/domain/database.ts";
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
 * Render inputs shared by every message entry of one sync pass.
 * 한 번의 동기화 패스의 모든 메시지 항목이 공유하는 렌더링 입력값.
 */
interface ChatRenderContext {
  chatBody: HTMLDivElement;
  messages: Message[];
  messageOffset: number;
  totalMessageCount: number;
  currentUsername: string;
  userImage: Promise<string>;
  charImage: Promise<string>;
  parseCharacter: CharacterParseFields | null;
  characterName: string;
  characterLargePortrait: boolean;
  userIconPortrait: boolean | undefined;
  performanceMode: StreamingDisplayOptimizationMode;
  activeStreamingIndex: number;
  hideButtons: boolean;
  loadStart: number;
  loadEnd: number;
  onReroll: (messageIndex?: number) => void | Promise<void>;
  unReroll: (messageIndex?: number) => void | Promise<void>;
}

/**
 * Resolves the streaming performance mode and the active streaming message
 * index from the configured and per-chat optimization settings.
 * 전역 및 채팅별 최적화 설정으로부터 스트리밍 성능 모드와 활성
 * 스트리밍 메시지 인덱스를 계산함.
 *
 * @param configured - Globally configured optimization mode. 전역 설정된 최적화 모드.
 * @param chatFields - Chat fields loaded from SQL storage. SQL 저장소에서 불러온 채팅 필드.
 * @param messageCount - Total count of messages. 전체 메시지 수.
 * @returns Performance mode and active streaming index. 성능 모드와 활성 스트리밍 인덱스.
 */
function resolvePerformanceMode(
  configured: StreamingDisplayOptimizationMode | undefined,
  chatFields: {
    isStreaming?: boolean;
    activeStreamingDisplayOptimizationMode?: StreamingDisplayOptimizationMode;
  } | null,
  messageCount: number,
): {
  performanceMode: StreamingDisplayOptimizationMode;
  activeStreamingIndex: number;
} {
  const isStreaming = chatFields?.isStreaming ?? false;
  const baseMode = configured ?? "off";
  const performanceMode = isStreaming
    ? (chatFields?.activeStreamingDisplayOptimizationMode ?? baseMode)
    : baseMode;
  const activeStreamingIndex = isStreaming ? messageCount - 1 : -1;
  return { performanceMode, activeStreamingIndex };
}

const INITIAL_MOUNT_BUDGET = 4;
const FOLLOWUP_MOUNT_BUDGET = 4;

/**
 * Yields control until the next animation frame (or macrotask when
 * `requestAnimationFrame` is unavailable) so progressive mounts keep input
 * responsive on mobile WebViews.
 * 모바일 WebView에서 점진적 마운트 중 입력 응답성을 유지하도록 다음
 * 애니메이션 프레임(또는 `requestAnimationFrame` 미지원 시 매크로태스크)까지
 * 제어권을 양보함.
 */
function scheduleNextFrame(): Promise<void> {
  if (typeof requestAnimationFrame === "function") {
    return new Promise((resolve) => {
      requestAnimationFrame(() => resolve());
    });
  }
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

/**
 * Per-entry mount request bundling the shared context and entry identity.
 * 공유 컨텍스트와 항목 식별자를 묶은 항목별 마운트 요청.
 */
interface MountEntryRequest {
  context: ChatRenderContext;
  key: string;
  signature: RenderSignature;
  index: number;
  message: Message;
  nextKey: string | null;
}

/**
 * Narrows a mounted Svelte component to a {@link ChatInstance} by probing the
 * exported streaming updater at runtime.
 * 런타임에 노출된 스트리밍 갱신기를 확인해 마운트된 Svelte 컴포넌트를
 * {@link ChatInstance}로 좁힘.
 *
 * @param mounted - Component instance returned by `mount`. `mount`가 반환한 컴포넌트 인스턴스.
 * @returns Instance exposing the imperative streaming updater. 명령형 스트리밍 갱신기를 노출하는 인스턴스.
 */
function narrowChatInstance(mounted: object): ChatInstance {
  const parsed = chatInstanceHostSchema.safeParse(mounted);
  if (!parsed.success) return {};
  const updateStreamingDisplay = parsed.data.updateStreamingDisplay;
  return {
    updateStreamingDisplay: (state) => {
      void Reflect.apply(updateStreamingDisplay, mounted, [state]);
    },
  };
}

/**
 * Checks whether a refreshed message carries identical reactive payload fields
 * so `entry.messageState.value` is not overwritten on no-op SQL hydrations.
 * 갱신된 메시지가 동일한 반응형 페이로드 필드를 가지는지 확인해, 변경 없는
 * SQL 재조회에서 `entry.messageState.value`를 불필요하게 덮어쓰지 않도록 함.
 *
 * @param previous - Currently stored message object. 현재 저장된 메시지 객체.
 * @param next - Newly hydrated message object. 새로 불러온 메시지 객체.
 * @returns `true` when all reactive fields match. 모든 반응형 필드가 일치하면 `true`.
 */
function sameOptionalDeepField<T>(left: T, right: T): boolean {
  return left === right || isEqual(left, right);
}

function sameMessagePayload(previous: Message, next: Message): boolean {
  if (previous === next) return true;
  return (
    previous.data === next.data &&
    previous.chatId === next.chatId &&
    previous.role === next.role &&
    previous.name === next.name &&
    previous.disabled === next.disabled &&
    previous.time === next.time &&
    previous.isComment === next.isComment &&
    sameOptionalDeepField(previous.illustrations, next.illustrations) &&
    sameOptionalDeepField(previous.generationInfo, next.generationInfo)
  );
}

/**
 * Manages the imperative DOM lifecycle of mounted `Chat.svelte` instances
 * inside a chat list container. Structural changes (message text, index,
 * streaming transitions) remount only the affected entry, while display-only
 * reloads are handled inside `Chat.svelte` via `displayController.revision`.
 *
 * 채팅 목록 컨테이너 내부에 마운트된 `Chat.svelte` 인스턴스들의 명령형 DOM
 * 생명주기를 관리함. 구조적 변경(메시지 텍스트, 인덱스, 스트리밍 전환)이
 * 있을 때만 해당 항목을 재마운트하고, 단순 디스플레이 리로드는 `Chat.svelte`
 * 내부의 `displayController.revision`으로 처리함.
 */
export class ChatListRenderer {
  private container: HTMLDivElement | null = null;
  private readonly hostContext?: Map<string | symbol, object>;
  private readonly entries = new SvelteMap<string, RenderEntry>();
  private syncSequence = 0;
  private cachedUserIconPath: string | null = null;
  private cachedUserImagePromise: Promise<string> | null = null;
  private cachedCharIconPath: string | null = null;
  private cachedCharImagePromise: Promise<string> | null = null;

  /**
   * Creates a chat list renderer that optionally forwards a host Svelte
   * context map into every imperatively mounted `Chat.svelte` instance.
   * 명령형으로 마운트되는 모든 `Chat.svelte` 인스턴스에 선택적으로 상위 Svelte
   * 컨텍스트 맵을 전달하는 채팅 목록 렌더러를 생성함.
   *
   * @param hostContext - Svelte context map captured from the host component. 호스트 컴포넌트에서 캡처한 Svelte 컨텍스트 맵.
   */
  constructor(hostContext?: Map<string | symbol, object>) {
    this.hostContext = hostContext;
  }

  /**
   * Binds the target DOM container element that hosts rendered message nodes.
   * 렌더링된 메시지 노드를 담을 대상 DOM 컨테이너 요소를 연결함.
   *
   * @param container - Host container element or `null` when detached. 호스트 컨테이너 요소, 분리 시 `null`.
   */
  attach(container: HTMLDivElement | null): void {
    this.container = container;
  }

  /**
   * Unmounts every tracked `Chat` component and clears the container DOM.
   * 추적 중인 모든 `Chat` 컴포넌트를 언마운트하고 컨테이너 DOM을 비움.
   */
  clear(): void {
    this.syncSequence += 1;
    untrack(() => {
      for (const { mounted } of this.entries.values()) {
        void unmount(mounted);
      }
      this.entries.clear();
    });
    if (this.container) {
      this.container.innerHTML = "";
    }
  }

  /**
   * Synchronizes the mounted `Chat` instances against the latest message list.
   * Reads the active selection, character, chat, and streaming settings directly
   * from SQL storage before mounting message components.
   *
   * 최신 메시지 목록에 맞추어 마운트된 `Chat` 인스턴스들을 동기화함.
   * 메시지 컴포넌트를 마운트하기 전에 활성 선택, 캐릭터, 채팅, 스트리밍 설정을
   * SQL 저장소에서 직접 읽음.
   *
   * @param input - Current chat list render parameters. 현재 채팅 목록 렌더링 매개변수.
   */
  async sync(input: ChatListSyncInput): Promise<void> {
    const chatBody = this.container;
    if (!chatBody) return;
    if (input.messages.length === 0 && untrack(() => this.entries.size) === 0) {
      return;
    }

    const sequence = ++this.syncSequence;
    const context = await this.loadRenderContext(input, chatBody);
    if (
      !context ||
      sequence !== this.syncSequence ||
      this.container !== chatBody
    ) {
      return;
    }

    const currentKeys = this.collectCurrentKeys(context);
    this.removeStaleEntries(currentKeys);
    await this.syncEntriesProgressively(context, sequence, chatBody);
  }

  /**
   * Collects render keys for every message index inside the active load window.
   * 활성 로드 창에 속하는 모든 메시지 인덱스의 렌더 키를 수집함.
   *
   * @param context - Shared render context. 공유 렌더링 컨텍스트.
   * @returns Set of keys visible in this sync pass. 이번 동기화 패스에 표시될 키 집합.
   */
  private collectCurrentKeys(context: ChatRenderContext): SvelteSet<string> {
    const currentKeys = new SvelteSet<string>();
    for (let i = context.loadStart; i >= context.loadEnd; i--) {
      if (i < 0) break;
      const absoluteIndex = getAbsoluteChatMessageIndex(
        i,
        context.messageOffset,
      );
      currentKeys.add(messageRenderKey(context.messages[i], absoluteIndex));
    }
    return currentKeys;
  }

  /**
   * Mounts or refreshes visible message entries in bounded animation-frame
   * chunks so initial chat opens stay responsive on mobile WebViews.
   * 모바일 WebView에서 채팅 초기 진입 시 응답성을 유지하도록 애니메이션 프레임
   * 단위 청크로 메시지 항목을 마운트하거나 제자리 갱신함.
   *
   * @param context - Shared render context. 공유 렌더링 컨텍스트.
   * @param sequence - Active sync sequence guard. 활성 동기화 시퀀스 가드.
   * @param chatBody - Host container element. 호스트 컨테이너 요소.
   */
  private async syncEntriesProgressively(
    context: ChatRenderContext,
    sequence: number,
    chatBody: HTMLDivElement,
  ): Promise<void> {
    let nextKey: string | null = null;
    let mountedInChunk = 0;
    let chunkBudget = INITIAL_MOUNT_BUDGET;
    for (let i = context.loadStart; i >= context.loadEnd; i--) {
      if (i < 0) break;
      const message = context.messages[i];
      const absoluteIndex = getAbsoluteChatMessageIndex(
        i,
        context.messageOffset,
      );
      const key = messageRenderKey(message, absoluteIndex);
      const signature = this.buildSignature(context, i, message);
      const mountedNew = this.mountOrRefreshEntry({
        context,
        key,
        signature,
        index: i,
        message,
        nextKey,
      });
      nextKey = key;
      if (!mountedNew) continue;
      mountedInChunk += 1;
      if (mountedInChunk < chunkBudget || i <= context.loadEnd) continue;
      await scheduleNextFrame();
      if (sequence !== this.syncSequence || this.container !== chatBody) return;
      mountedInChunk = 0;
      chunkBudget = FOLLOWUP_MOUNT_BUDGET;
    }
  }

  /**
   * Loads character/chat settings from SQL storage and resolves the render
   * context for the current sync pass.
   * SQL 저장소에서 캐릭터/채팅 설정을 읽어 현재 동기화 패스의 렌더링
   * 컨텍스트를 구성함.
   *
   * @param input - Current chat list render parameters. 현재 채팅 목록 렌더링 매개변수.
   * @param chatBody - Host container element. 호스트 컨테이너 요소.
   * @returns Resolved render context, or `null` when storage is unavailable. 렌더링 컨텍스트, 저장소를 사용할 수 없으면 `null`.
   */
  private async loadRenderContext(
    input: ChatListSyncInput,
    chatBody: HTMLDivElement,
  ): Promise<ChatRenderContext | null> {
    const {
      messages, messageOffset = 0, totalMessageCount, currentUsername,
      userIcon, loadPages, userIconPortrait, hideButtons,
      renderFromBeginning, onReroll, unReroll,
    } = input;

    const { settings, characterFields, chatFields } =
      await this.loadSqlRecords(input);
    const charIconPath = characterFields?.image ?? "";
    const userImage = this.resolveUserImage(userIcon);
    const charImage = this.resolveCharImage(charIconPath);

    const { performanceMode, activeStreamingIndex } = resolvePerformanceMode(
      settings.streamingDisplayOptimizationMode,
      chatFields,
      messages.length,
    );
    const localFoldedIndex =
      chatFoldedStateMessageIndex.index >= messageOffset
        ? chatFoldedStateMessageIndex.index - messageOffset
        : -1;
    const { loadStart, loadEnd } = resolveLoadWindow(messages.length, {
      loadPages,
      renderFromBeginning,
      hideButtons,
      foldedIndex: localFoldedIndex,
    });

    return {
      chatBody,
      messages,
      messageOffset,
      totalMessageCount: totalMessageCount ?? messageOffset + messages.length,
      currentUsername,
      userImage,
      charImage,
      parseCharacter: characterFields,
      characterName: characterFields?.name ?? "",
      characterLargePortrait: characterFields?.largePortrait ?? false,
      userIconPortrait,
      performanceMode,
      activeStreamingIndex,
      hideButtons,
      loadStart,
      loadEnd,
      onReroll,
      unReroll,
    };
  }

  /**
   * Reuses the user thumbnail CSS promise when the icon path has not changed.
   * 아이콘 경로가 바뀌지 않았으면 사용자 썸네일 CSS 프로미스를 재사용함.
   *
   * @param userIcon - Current user icon path. 현재 사용자 아이콘 경로.
   * @returns Resolved CSS image promise. 해석된 CSS 이미지 프로미스.
   */
  private resolveUserImage(userIcon: string): Promise<string> {
    if (this.cachedUserIconPath === userIcon && this.cachedUserImagePromise) {
      return this.cachedUserImagePromise;
    }
    this.cachedUserIconPath = userIcon;
    this.cachedUserImagePromise = getCharImage(userIcon, "css", {
      thumbnail: true,
    }).then((v) => v ?? "");
    return this.cachedUserImagePromise;
  }

  /**
   * Reuses the character thumbnail CSS promise when the icon path has not changed.
   * 아이콘 경로가 바뀌지 않았으면 캐릭터 썸네일 CSS 프로미스를 재사용함.
   *
   * @param charIconPath - Current character icon path. 현재 캐릭터 아이콘 경로.
   * @returns Resolved CSS image promise. 해석된 CSS 이미지 프로미스.
   */
  private resolveCharImage(charIconPath: string): Promise<string> {
    if (
      this.cachedCharIconPath === charIconPath &&
      this.cachedCharImagePromise
    ) {
      return this.cachedCharImagePromise;
    }
    this.cachedCharIconPath = charIconPath;
    this.cachedCharImagePromise = getCharImage(charIconPath, "css", {
      thumbnail: true,
    }).then((v) => v ?? "");
    return this.cachedCharImagePromise;
  }

  /**
   * Reuses character, chat, and streaming settings supplied by the host screen
   * context, reading only missing fields from SQL storage in parallel.
   * 상위 화면 컨텍스트가 제공한 캐릭터·채팅·스트리밍 설정을 재사용하고,
   * 누락된 필드만 SQL 저장소에서 병렬로 읽음.
   *
   * @param input - Current chat list render parameters. 현재 채팅 목록 렌더링 매개변수.
   * @returns Settings plus character/chat field records. 설정과 캐릭터/채팅 필드 레코드.
   */
  private async loadSqlRecords(input: ChatListSyncInput): Promise<{
    settings: { streamingDisplayOptimizationMode?: StreamingDisplayOptimizationMode };
    characterFields: CharacterParseFields | null;
    chatFields: {
      isStreaming?: boolean;
      activeStreamingDisplayOptimizationMode?: StreamingDisplayOptimizationMode;
    } | null;
  }> {
    if (
      input.character !== undefined &&
      input.chat !== undefined &&
      input.streamingDisplayOptimizationMode !== undefined
    ) {
      return {
        settings: {
          streamingDisplayOptimizationMode:
            input.streamingDisplayOptimizationMode,
        },
        characterFields: input.character
          ? memoizedProjectCharacterParseFields(input.character)
          : null,
        chatFields: input.chat,
      };
    }
    const sql = await getSqlStorage();
    const [settings, characterFields, chatFields] = await Promise.all([
      this.readStreamingSettings(sql, input),
      this.readCharacterFields(sql, input),
      this.readChatFields(sql, input),
    ]);
    return { settings, characterFields, chatFields };
  }

  private async readStreamingSettings(
    sql: Awaited<ReturnType<typeof getSqlStorage>>,
    input: ChatListSyncInput,
  ): Promise<{ streamingDisplayOptimizationMode?: StreamingDisplayOptimizationMode }> {
    if (input.streamingDisplayOptimizationMode !== undefined) {
      return {
        streamingDisplayOptimizationMode: input.streamingDisplayOptimizationMode,
      };
    }
    return sql.setting.getMany(["streamingDisplayOptimizationMode"]);
  }

  private async readCharacterFields(
    _sql: Awaited<ReturnType<typeof getSqlStorage>>,
    input: ChatListSyncInput,
  ): Promise<CharacterParseFields | null> {
    if (input.character !== undefined) {
      return input.character
        ? memoizedProjectCharacterParseFields(input.character)
        : null;
    }
    const chaId = activeSelection.chaId;
    if (!chaId) return null;
    return readCharacterParseFields(chaId);
  }

  private async readChatFields(
    sql: Awaited<ReturnType<typeof getSqlStorage>>,
    input: ChatListSyncInput,
  ): Promise<{
    isStreaming?: boolean;
    activeStreamingDisplayOptimizationMode?: StreamingDisplayOptimizationMode;
  } | null> {
    if (input.chat !== undefined) return input.chat;
    const chatId = activeSelection.chatId;
    if (!chatId) return null;
    return sql.chat.read(
      chatId,
      "isStreaming",
      "activeStreamingDisplayOptimizationMode",
    );
  }

  /**
   * Builds the structural render signature for one message index.
   * 한 메시지의 구조적 렌더링 시그니처를 생성함.
   *
   * @param context - Shared render context. 공유 렌더링 컨텍스트.
   * @param index - Rendered message index. 렌더링된 메시지 인덱스.
   * @param message - Message being rendered. 렌더링 중인 메시지.
   * @returns Structural signature for reuse checks. 재사용 검사용 구조적 시그니처.
   */
  private buildSignature(
    context: ChatRenderContext,
    index: number,
    message: Message,
  ): RenderSignature {
    const activeStreamingMessage =
      index === context.activeStreamingIndex && message.role === "char";
    const messageLargePortrait =
      message.role === "user"
        ? (context.userIconPortrait ?? false)
        : context.characterLargePortrait;

    const absoluteIndex = getAbsoluteChatMessageIndex(
      index,
      context.messageOffset,
    );

    return {
      // Image tokens change on completion/reroll without changing narrative text.
      data: activeStreamingMessage
        ? ""
        : illustrationDisplayLayoutEntries(
            message.data,
            message.illustrations,
          ).display,
      idx: absoluteIndex,
      scriptIdx: absoluteIndex,
      role: message.role,
      name:
        message.role === "user"
          ? context.currentUsername
          : message.name || context.characterName,
      largePortrait: messageLargePortrait,
      disabled: message.disabled,
      hideButtons: context.hideButtons,
      isComment: message.isComment ?? false,
      activeStreaming: activeStreamingMessage,
      // Message roles are limited to "user" and "char", so the icon always applies.
      rerollIcon: true,
      generationInfo: message.generationInfo,
    };
  }

  /**
   * Mounts a fresh `Chat` instance or refreshes an existing one in place.
   * 새로운 `Chat` 인스턴스를 마운트하거나 기존 인스턴스를 제자리에서 갱신함.
   *
   * @param request - Entry mount request containing context, key, signature, index, message, and nextKey. 컨텍스트, 키, 시그니처, 인덱스, 메시지, nextKey를 담은 항목 마운트 요청.
   */
  private mountOrRefreshEntry(request: MountEntryRequest): boolean {
    const { context, key, signature, message, nextKey } = request;
    const entry = this.entries.get(key);
    if (entry && sameRenderSignature(entry.signature, signature)) {
      // Preserve Chat/ChatBody while SQL hydration replaces the resident message.
      if (!sameMessagePayload(entry.messageState.value, message)) {
        entry.messageState.value = message;
      }
      // Finished messages must not receive streaming-state writes on every hydration.
      if (signature.activeStreaming) {
        entry.instance.updateStreamingDisplay?.({
          isOptimizedStreamingMessage: true,
          streamingOptimizationMode: context.performanceMode,
          rawStreamingText: message.data,
        });
      }
      return false;
    }

    const element = this.ensureElement(entry, nextKey, context.chatBody);
    if (entry) void unmount(entry.mounted);

    const messageState = $state({ value: message });
    const mounted = mount(Chat, {
      target: element,
      ...(this.hostContext ? { context: this.hostContext } : {}),
      props: {
        get message() {
          return messageState.value.data;
        },
        get sourceMessage() {
          return messageState.value;
        },
        isLastMemory: false,
        idx: signature.idx,
        scriptIdx: signature.scriptIdx,
        totalLength: context.totalMessageCount,
        img: message.role === "user" ? context.userImage : context.charImage,
        onReroll: context.onReroll,
        unReroll: context.unReroll,
        rerollIcon: signature.rerollIcon,
        character: context.parseCharacter,
        largePortrait: signature.largePortrait,
        messageGenerationInfo: message.generationInfo,
        role: message.role,
        name: signature.name,
        isComment: signature.isComment,
        disabled: message.disabled ?? false,
        isOptimizedStreamingMessage: signature.activeStreaming,
        streamingOptimizationMode: context.performanceMode,
        rawStreamingText: message.data,
        hideButtons: context.hideButtons,
      },
    });
    const instance = narrowChatInstance(mounted);

    this.entries.set(key, { signature, mounted, instance, element, messageState });
    return true;
  }

  /**
   * Resolves the DOM element for an entry, remounting position when needed.
   * 필요 시 배치 위치를 조정해 항목의 DOM 요소를 준비함.
   *
   * @param entry - Existing entry when remounting an old element. 기존 요소를 재마운트할 때의 기존 항목.
   * @param nextKey - Key of the previously rendered entry. 이전에 렌더링된 항목의 키.
   * @param chatBody - Host container element. 호스트 컨테이너 요소.
   * @returns Element hosting the `Chat` instance. `Chat` 인스턴스를 담을 요소.
   */
  private ensureElement(
    entry: RenderEntry | undefined,
    nextKey: string | null,
    chatBody: HTMLDivElement,
  ): HTMLDivElement {
    if (entry) return entry.element;
    const element = document.createElement("div");
    element.classList.add("chat-message-container");
    const nextElement = nextKey
      ? this.entries.get(nextKey)?.element
      : null;
    if (nextElement) {
      chatBody.insertBefore(element, nextElement.nextSibling);
    } else {
      chatBody.prepend(element);
    }
    return element;
  }

  /**
   * Unmounts and removes entries whose keys are no longer rendered.
   * 더 이상 렌더링되지 않는 키의 항목을 언마운트하고 제거함.
   *
   * @param currentKeys - Keys rendered in the latest pass. 최신 패스에서 렌더링된 키 목록.
   */
  private removeStaleEntries(currentKeys: ReadonlySet<string>): void {
    for (const [key, entry] of this.entries) {
      if (currentKeys.has(key)) continue;
      void unmount(entry.mounted);
      entry.element.remove();
      this.entries.delete(key);
    }
  }

  /**
   * Releases all mounted components and detaches the host container reference.
   * 마운트된 모든 컴포넌트를 해제하고 호스트 컨테이너 참조를 분리함.
   */
  dispose(): void {
    this.clear();
    this.container = null;
  }
}