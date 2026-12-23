import { tick } from "svelte";
import { compactChatMessages } from "src/ts/storage/sql/chatMemoryControl";
import { sleep } from "src/ts/util/util";

/** Options for scrolling the chat to its latest message. */
/** 채팅을 최신 메시지로 스크롤하기 위한 옵션. */
export interface ScrollToBottomOptions {
  readingFromBeginning: boolean;
  activeChatId: string | null;
  setReadingFromBeginning: (value: boolean) => void;
  scrollToLatest: () => void;
}

/**
 * Scrolls the chat to the latest message and compacts expanded history.
 * 채팅을 최신 메시지로 스크롤하고 확장된 이력을 압축함.
 *
 * @param options - Scroll behavior options. 스크롤 동작 옵션.
 */
export async function scrollChatToBottom(
  options: ScrollToBottomOptions,
): Promise<void> {
  const shouldCompactHistory = options.readingFromBeginning;
  options.setReadingFromBeginning(false);
  if (shouldCompactHistory && options.activeChatId) {
    compactChatMessages(options.activeChatId);
  }
  await tick();
  options.scrollToLatest();
}

/**
 * Waits for an image to finish loading or fail.
 * 이미지 로딩 완료 또는 실패를 기다립니다.
 *
 * @param image - Image element to wait for. 기다릴 이미지 요소.
 * @returns Promise resolved when complete. 완료 시 해결되는 Promise.
 */
function waitForImage(image: HTMLImageElement): Promise<void> {
  if (image.complete) return Promise.resolve();
  return new Promise<void>((resolve) => {
    image.addEventListener("load", () => resolve(), { once: true });
    image.addEventListener("error", () => resolve(), { once: true });
  });
}

/**
 * Waits for all images in a container with a timeout fallback.
 * 컨테이너의 모든 이미지를 타임아웃 대체와 함께 기다립니다.
 *
 * @param container - Container to inspect. 검사할 컨테이너.
 */
async function waitForContainerImages(container: HTMLElement): Promise<void> {
  const images = Array.from(container.querySelectorAll("img"));
  if (!images.some((image) => !image.complete)) return;
  await Promise.race([
    Promise.all(images.map((image) => waitForImage(image))),
    sleep(1500),
  ]);
}

/**
 * Waits for the next animation frame.
 * 다음 애니메이션 프레임을 기다립니다.
 *
 * @returns Promise resolved on the next frame. 다음 프레임에서 해결되는 Promise.
 */
function nextAnimationFrame(): Promise<void> {
  return new Promise<void>((resolve) =>
    requestAnimationFrame(() => resolve()),
  );
}

/** Options for scrolling the chat to its beginning. */
/** 채팅을 맨 처음으로 스크롤하기 위한 옵션. */
export interface ScrollToBeginningOptions {
  isScrollingToMessage: boolean;
  activeChatId: string | null;
  setScrollingToMessage: (value: boolean) => void;
  closeMenu: () => void;
  setReadingFromBeginning: (value: boolean) => void;
  setFullHistoryRequested?: (value: boolean) => void;
  setLoadPages: (value: number) => void;
  initialLoadPages: number;
  setShowNewMessageButton: (value: boolean) => void;
  refreshMessages: () => void;
  getScrollContainer: () => HTMLDivElement | undefined;
}

/**
 * Loads full history and scrolls the chat viewport to the beginning.
 * 전체 이력을 불러오고 채팅 뷰포트를 맨 처음으로 스크롤함.
 *
 * @param options - Scroll to beginning options. 맨 처음 스크롤 옵션.
 */
export async function scrollChatToBeginning(
  options: ScrollToBeginningOptions,
): Promise<void> {
  if (options.isScrollingToMessage || !options.activeChatId) return;
  options.setScrollingToMessage(true);
  options.closeMenu();
  options.setFullHistoryRequested?.(true);
  options.setReadingFromBeginning(true);
  options.setLoadPages(options.initialLoadPages);
  options.setShowNewMessageButton(false);
  try {
    const { preLoadChat } =
      await import("src/ts/process/coldstorage/coldstorage.svelte");
    await preLoadChat({ full: true });
    options.refreshMessages();
    options.setShowNewMessageButton(false);
    await tick();
    const container = options.getScrollContainer();
    if (!container) return;
    await waitForContainerImages(container);
    await tick();
    await nextAnimationFrame();
    container.scrollTop = Math.min(
      0,
      container.clientHeight - container.scrollHeight,
    );
    await nextAnimationFrame();
    container.scrollTop = Math.min(
      0,
      container.clientHeight - container.scrollHeight,
    );
  } finally {
    options.setScrollingToMessage(false);
  }
}

/** Options for scrolling to one message index. */
/** 하나의 메시지 인덱스로 스크롤하기 위한 옵션. */
export interface ScrollToMessageOptions {
  currentChatLength: number;
  totalMessageCount?: number;
  loadPages: number;
  readingFromBeginning: boolean;
  setLoadPages: (value: number) => void;
  setReadingFromBeginning: (value: boolean) => void;
  setScrollingToMessage: (value: boolean) => void;
}

/**
 * Waits until a rendered message element appears.
 * 렌더링된 메시지 요소가 나타날 때까지 기다립니다.
 *
 * @param index - Message index to find. 찾을 메시지 인덱스.
 * @returns Message element, or null on timeout. 메시지 요소 또는 타임아웃 시 null.
 */
async function waitForMessageElement(index: number): Promise<Element | null> {
  for (let attempt = 0; attempt < 50; attempt++) {
    const element = document.querySelector(`[data-chat-index="${index}"]`);
    if (element) return element;
    await sleep(100);
  }
  return null;
}

/**
 * Waits for images inside the chat container with a timeout fallback.
 * 채팅 컨테이너 내부 이미지를 타임아웃 대체와 함께 기다립니다.
 *
 * @param container - Chat container element. 채팅 컨테이너 요소.
 */
async function waitForChatImages(container: Element): Promise<void> {
  const images = Array.from(container.querySelectorAll("img"));
  const promises = images.map((image) => {
    if (image.complete) return Promise.resolve();
    return new Promise<void>((resolve) => {
      image.onload = () => resolve();
      image.onerror = () => resolve();
    });
  });
  await Promise.race([Promise.all(promises), sleep(4000)]);
}

/**
 * Highlights a message element temporarily with a blue ring.
 * 메시지 요소를 일시적으로 파란색 링으로 강조함.
 *
 * @param element - Message element to highlight. 강조할 메시지 요소.
 */
function highlightMessageElement(element: Element): void {
  element.classList.add("ring-2", "ring-blue-500");
  setTimeout(() => {
    element.classList.remove("ring-2", "ring-blue-500");
  }, 2000);
}

/**
 * Scrolls to and highlights the message at the specified index.
 * 지정된 인덱스의 메시지로 스크롤하고 강조함.
 *
 * @param index - Message index to reveal. 표시할 메시지 인덱스.
 * @param options - Scroll to message options. 메시지 스크롤 옵션.
 */
export async function scrollChatToMessage(
  index: number,
  options: ScrollToMessageOptions,
): Promise<void> {
  options.setScrollingToMessage(true);
  try {
    if (options.readingFromBeginning) {
      options.setReadingFromBeginning(false);
      await tick();
    }
    const totalCount = options.totalMessageCount ?? options.currentChatLength;
    const neededLoadPages = totalCount - index + 5;
    if (options.loadPages < neededLoadPages) {
      options.setLoadPages(neededLoadPages);
      await tick();
    }
    const element = await waitForMessageElement(index);
    const preElement = document.querySelector(
      `[data-chat-index="${Math.max(0, index - 3)}"]`,
    );
    const initialTarget = preElement ?? element;
    initialTarget?.scrollIntoView({ behavior: "instant", block: "start" });
    await sleep(50);
    if (!element) return;
    const container = document.querySelector(".default-chat-screen");
    if (container) await waitForChatImages(container);
    element.scrollIntoView({ behavior: "instant", block: "start" });
    await sleep(50);
    element.scrollIntoView({ behavior: "instant", block: "start" });
    highlightMessageElement(element);
  } finally {
    options.setScrollingToMessage(false);
  }
}

/** Options for handling scroll pagination events. */
/** 스크롤 페이지네이션 이벤트 처리를 위한 옵션. */
export interface ChatScrollHandlerOptions {
  readingFromBeginning: boolean;
  currentChatLength: number;
  hasOlderMessages?: boolean;
  loadPages: number;
  additionalLoadPages: number;
  fixedChatTextarea: boolean;
  setLoadPages: (value: number) => void;
  setShowNewMessageButton: (value: boolean) => void;
}

/**
 * Loads more pages when a reading-from-beginning anchor is near the edge.
 * 맨 위부터 읽는 앵커가 가장자리 근처일 때 페이지를 더 불러옴.
 *
 * @param container - Scrollable chat container. 스크롤 가능한 채팅 컨테이너.
 * @param options - Scroll handler options. 스크롤 핸들러 옵션.
 */
async function loadMoreAtBeginningEdge(
  container: HTMLElement,
  options: ChatScrollHandlerOptions,
): Promise<void> {
  if (!options.readingFromBeginning) return;
  const anchorIndex = Math.min(
    options.currentChatLength - 1,
    Math.max(0, options.loadPages - 1),
  );
  const anchor = container.querySelector(
    `[data-chat-index="${anchorIndex}"]`,
  );
  if (!(anchor instanceof HTMLElement)) {
    options.setLoadPages(options.loadPages + options.additionalLoadPages);
    return;
  }
  const previousTop = anchor.getBoundingClientRect().top;
  options.setLoadPages(options.loadPages + options.additionalLoadPages);
  await tick();
  const newTop = anchor.getBoundingClientRect().top;
  container.scrollTop += newTop - previousTop;
}

/**
 * Updates the new-message button based on viewport position.
 * 뷰포트 위치에 따라 새 메시지 버튼을 갱신함.
 *
 * @param container - Scrollable chat container. 스크롤 가능한 채팅 컨테이너.
 * @param options - Scroll handler options. 스크롤 핸들러 옵션.
 */
function updateNewMessageButtonVisibility(
  container: HTMLElement,
  options: ChatScrollHandlerOptions,
): void {
  const firstChild = container.children.item(0);
  const secondChild = container.children.item(1);
  const chatsContainer =
    options.fixedChatTextarea && secondChild ? secondChild : firstChild;
  if (!chatsContainer) {
    options.setShowNewMessageButton(false);
    return;
  }
  const lastElement = chatsContainer.firstElementChild;
  if (!lastElement) {
    options.setShowNewMessageButton(false);
    return;
  }
  const isAtBottom =
    lastElement.getBoundingClientRect().top <=
    container.getBoundingClientRect().bottom + 100;
  if (isAtBottom) {
    options.setShowNewMessageButton(false);
  }
}

/**
 * Handles scroll events for pagination and new-message detection.
 * 페이지네이션 및 새 메시지 감지를 위해 스크롤 이벤트를 처리함.
 *
 * @param container - Scrollable chat container. 스크롤 가능한 채팅 컨테이너.
 * @param options - Scroll handler options. 스크롤 핸들러 옵션.
 */
export async function handleChatScroll(
  container: HTMLElement,
  options: ChatScrollHandlerOptions,
): Promise<void> {
  const scrolledFromTop =
    container.scrollHeight - container.clientHeight + container.scrollTop;
  const reachedPaginationEdge = options.readingFromBeginning
    ? Math.abs(container.scrollTop) < 100
    : scrolledFromTop < 100;
  const hasMoreToShow = options.readingFromBeginning
    ? options.currentChatLength > options.loadPages
    : options.currentChatLength > options.loadPages ||
      options.hasOlderMessages === true;
  if (reachedPaginationEdge && hasMoreToShow) {
    if (options.readingFromBeginning) {
      await loadMoreAtBeginningEdge(container, options);
    } else {
      options.setLoadPages(options.loadPages + options.additionalLoadPages);
    }
  }
  updateNewMessageButtonVisibility(container, options);
}
