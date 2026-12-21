import { SvelteSet } from "svelte/reactivity";

/**
 * Centralized controller for global chat display reloads and script cache
 * invalidation. Replaces the legacy `ReloadGUIPointer` and `ReloadChatPointer`
 * stores with a single reactive revision counter and explicit `reload()` entry
 * point.
 *
 * 전역 채팅 디스플레이 리로드와 스크립트 캐시 무효화를 전담하는 컨트롤러입니다.
 * 기존의 `ReloadGUIPointer`와 `ReloadChatPointer` 스토어를 단일 반응형 리비전
 * 카운터와 명시적 `reload()` 진입점으로 대체합니다.
 */
export class DisplayReloadController {
  /**
   * Reactive global display revision incremented on every {@link reload}.
   * {@link reload}가 호출될 때마다 증가하는 반응형 전역 디스플레이 리비전입니다.
   */
  revision = $state(0);

  /**
   * Monotonic revision appended to script cache keys so stale display script
   * results are immediately invalidated before re-parsing.
   * 재파싱 직전에 오래된 디스플레이 스크립트 결과를 즉시 무효화하기 위해
   * 스크립트 캐시 키에 포함되는 단조 증가 리비전입니다.
   */
  scriptCacheRevision = 0;

  private readonly listeners = new SvelteSet<() => void>();
  private readonly resetCache: () => void;

  /**
   * Creates a new {@link DisplayReloadController}.
   * 새 {@link DisplayReloadController}를 생성합니다.
   *
   * @param resetCache - Optional cache-clearing callback for testing or custom wiring. 테스트나 커스텀 연결을 위한 선택적 캐시 초기화 콜백입니다.
   */
  constructor(resetCache?: () => void) {
    this.resetCache =
      resetCache ??
      (() => {
        void import("../process/scripts/scripts").then(({ resetScriptCache }) =>
          resetScriptCache(),
        );
      });
  }

  /**
   * Invalidates script caches and triggers a single display refresh pass across
   * mounted chat views without unmounting `Chat` components.
   * 스크립트 캐시를 무효화하고, `Chat` 컴포넌트를 언마운트하지 않은 채 마운트된
   * 채팅 뷰 전반에 단일 디스플레이 갱신을 트리거합니다.
   */
  reload(): void {
    this.scriptCacheRevision += 1;
    this.resetCache();
    this.revision += 1;
    for (const listener of this.listeners) {
      listener();
    }
  }

  /**
   * Registers a non-Svelte listener invoked whenever {@link reload} is called.
   * {@link reload}가 호출될 때마다 실행되는 비-Svelte 리스너를 등록합니다.
   *
   * @param listener - Callback executed on reload. 리로드 시 실행할 콜백입니다.
   * @returns Unsubscribe function. 구독 해제 함수입니다.
   */
  onReload(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

/**
 * Shared singleton display reload controller for the frontend runtime.
 * 프론트엔드 런타임에서 공유하는 싱글톤 디스플레이 리로드 컨트롤러입니다.
 */
export const displayController = new DisplayReloadController();
