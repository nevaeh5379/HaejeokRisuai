import type Viewer from "viewerjs";

/**
 * Mutable controller state shared by the viewer event handlers.
 * 뷰어 이벤트 핸들러가 공유하는 가변 컨트롤러 상태.
 */
interface ViewerControllerState {
  viewer: Viewer | undefined;
  loading: boolean;
  disposed: boolean;
}

/**
 * Closes and forgets the currently open viewer instance.
 * 현재 열려 있는 뷰어 인스턴스를 닫고 제거한다.
 *
 * @param state - Shared controller state. 공유 컨트롤러 상태.
 */
function closeViewer(state: ViewerControllerState): void {
  const current = state.viewer;
  state.viewer = undefined;
  current?.destroy();
}

/**
 * Builds Viewer.js options wired to the shared controller state.
 * 공유 컨트롤러 상태에 연결된 Viewer.js 옵션을 생성한다.
 *
 * @param state - Shared controller state. 공유 컨트롤러 상태.
 * @param button - Host button refocusing the viewer. 뷰어 종료 후 포커스를 되찾을 버튼.
 * @returns Viewer.js options object. Viewer.js 옵션 객체.
 */
function buildViewerOptions(
  state: ViewerControllerState,
  button: HTMLButtonElement,
) {
  return {
    navbar: false,
    title: false,
    transition: false,
    toolbar: {
      zoomIn: true,
      zoomOut: true,
      oneToOne: true,
      reset: true,
    },
    hidden() {
      closeViewer(state);
      if (!state.disposed) button.focus({ preventScroll: true });
    },
  };
}

/**
 * Reads the disposed flag through a function so control-flow analysis cannot
 * narrow the mutable state field away.
 * 제어 흐름 분석이 가변 상태 필드를 좁히지 못하도록 함수를 통해
 * disposed 플래그를 읽는다.
 *
 * @param state - Shared controller state. 공유 컨트롤러 상태.
 * @returns Whether the controller was disposed. 컨트롤러 폐기 여부.
 */
function isDisposed(state: ViewerControllerState): boolean {
  return state.disposed;
}

/**
 * Loads a single-image viewer on demand and releases it with its image button.
 * 단일 이미지 뷰어를 필요 시 로드하고 이미지 버튼과 함께 해제한다.
 */
export function illustrationViewer(
  button: HTMLButtonElement,
  imageUrl?: string,
) {
  const state: ViewerControllerState = {
    viewer: undefined,
    loading: false,
    disposed: false,
  };
  let currentImageUrl = imageUrl;

  async function open(event: MouseEvent) {
    event.stopPropagation();
    if (state.disposed || state.loading || state.viewer) return;
    const image = button.querySelector("img");
    if (!image) return;
    state.loading = true;
    try {
      const [{ default: Viewer }] = await Promise.all([
        import("viewerjs"),
        import("viewerjs/dist/viewer.css"),
      ]);
      if (isDisposed(state)) return;
      state.viewer = new Viewer(image, buildViewerOptions(state, button));
      state.viewer.show();
    } catch (error) {
      closeViewer(state);
      console.error("Failed to open illustration viewer", error);
    } finally {
      state.loading = false;
    }
  }

  function handleClick(event: MouseEvent) {
    void open(event);
  }

  function stopPointer(event: PointerEvent) {
    event.stopPropagation();
  }

  button.addEventListener("click", handleClick);
  button.addEventListener("pointerdown", stopPointer);
  return {
    update(nextImageUrl: string) {
      if (nextImageUrl !== currentImageUrl) closeViewer(state);
      currentImageUrl = nextImageUrl;
    },
    destroy() {
      state.disposed = true;
      button.removeEventListener("click", handleClick);
      button.removeEventListener("pointerdown", stopPointer);
      closeViewer(state);
    },
  };
}