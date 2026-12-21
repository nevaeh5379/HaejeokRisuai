import { SvelteMap } from "svelte/reactivity";
import { getFileSrc } from "src/ts/core/globalApi.svelte";
import type {
  AssetManagerPreviewRegistration,
  AssetManagerPreviewTarget,
} from "./AssetManagerModalUtils";

/** Reactive gallery element and low-spec getters for preview observation. 미리보기 관찰용 반응형 갤러리 요소 및 저사양 모드 getter입니다. */
export interface AssetManagerPreviewOptions {
  getGalleryEl: () => HTMLDivElement | null;
  getLowSpecMode: () => boolean;
}

/** Preview action returned to Svelte `use:` directives. Svelte `use:` 지시문에 반환되는 미리보기 액션입니다. */
export interface AssetManagerPreviewAction {
  update(nextTarget: AssetManagerPreviewTarget): void;
  destroy(): void;
}

/** Reactive asset preview controller returned to the modal component. 모달 컴포넌트에 반환되는 반응형 자산 미리보기 컨트롤러입니다. */
export interface AssetManagerPreviewController {
  readonly assetSrcMap: Record<string, string>;
  resolveAssetSrc(assetId: string): Promise<string>;
  observeAssetPreview(node: HTMLElement, initialTarget: AssetManagerPreviewTarget): AssetManagerPreviewAction;
}

/**
 * Viewport-aware asset preview controller for the asset manager modal.
 * 자산 관리자 모달용 뷰포트 인식 자산 미리보기 컨트롤러입니다.
 */
class PreviewController implements AssetManagerPreviewController {
  private assetSrcMapState = $state<Record<string, string>>({});
  private readonly previewRegistrations = new SvelteMap<HTMLElement, AssetManagerPreviewRegistration>();
  private readonly activePreviewRefs = new SvelteMap<string, number>();
  private previewObserver: IntersectionObserver | null = null;

  constructor(private readonly options: AssetManagerPreviewOptions) {}

  get assetSrcMap(): Record<string, string> {
    return this.assetSrcMapState;
  }

  /**
   * Resolves an asset id to a displayable source URL.
   * 자산 ID를 표시 가능한 소스 URL로 변환합니다.
   *
   * @param assetId - Asset identifier or URL. 자산 식별자 또는 URL입니다.
   * @returns Resolved source URL. 변환된 소스 URL입니다.
   */
  resolveAssetSrc(assetId: string): Promise<string> {
    if (/^(https?:|data:|blob:|\/)/i.test(assetId)) {
      return Promise.resolve(assetId);
    }
    return getFileSrc(assetId);
  }

  /**
   * Removes a cached preview source from component state.
   * 컴포넌트 상태에서 캐시된 미리보기 소스를 제거합니다.
   *
   * @param assetId - Asset identifier to remove. 제거할 자산 식별자입니다.
   */
  private removePreviewSource(assetId: string) {
    if (!this.assetSrcMapState[assetId]) return;
    const next = { ...this.assetSrcMapState };
    delete next[assetId];
    this.assetSrcMapState = next;
  }

  /**
   * Releases one viewport registration for an asset preview.
   * 자산 미리보기의 뷰포트 등록 하나를 해제합니다.
   *
   * @param registration - Preview registration to deactivate. 비활성화할 미리보기 등록입니다.
   */
  private deactivatePreview(registration: AssetManagerPreviewRegistration) {
    registration.loadVersion++;
    const assetId = registration.activeAssetId;
    if (!assetId) return;

    registration.activeAssetId = null;
    const nextRefCount = (this.activePreviewRefs.get(assetId) ?? 1) - 1;
    if (nextRefCount > 0) {
      this.activePreviewRefs.set(assetId, nextRefCount);
    } else {
      this.activePreviewRefs.delete(assetId);
      this.removePreviewSource(assetId);
    }
  }

  /**
   * Checks whether a registration should start loading a preview.
   * 등록이 미리보기 로드를 시작해야 하는지 확인합니다.
   *
   * @param registration - Preview registration to check. 확인할 미리보기 등록입니다.
   * @returns Whether activation is allowed. 활성화 허용 여부입니다.
   */
  private canActivatePreview(registration: AssetManagerPreviewRegistration): boolean {
    const { assetId, category } = registration.target;
    if (category !== "image") return false;
    if (!assetId) return false;
    return registration.activeAssetId !== assetId;
  }

  /**
   * Checks whether an async preview result is still current.
   * 비동기 미리보기 결과가 아직 최신인지 확인합니다.
   *
   * @param registration - Preview registration. 미리보기 등록입니다.
   * @param assetId - Requested asset identifier. 요청한 자산 식별자입니다.
   * @param version - Request load version. 요청 로드 버전입니다.
   * @returns Whether the result should be applied. 결과를 적용할지 여부입니다.
   */
  private isPreviewLoadCurrent(
    registration: AssetManagerPreviewRegistration,
    assetId: string,
    version: number,
  ): boolean {
    if (version !== registration.loadVersion) return false;
    if (!registration.isNearViewport) return false;
    return registration.activeAssetId === assetId;
  }

  /**
   * Starts loading an original asset preview for a near-viewport registration.
   * 뷰포트 근처 등록의 원본 자산 미리보기 로드를 시작합니다.
   *
   * @param registration - Preview registration to activate. 활성화할 미리보기 등록입니다.
   */
  private async activatePreview(registration: AssetManagerPreviewRegistration) {
    if (!this.canActivatePreview(registration)) return;
    const { assetId } = registration.target;

    registration.activeAssetId = assetId;
    this.activePreviewRefs.set(assetId, (this.activePreviewRefs.get(assetId) ?? 0) + 1);
    if (this.assetSrcMapState[assetId]) return;

    const version = ++registration.loadVersion;
    try {
      const url = await this.resolveAssetSrc(assetId);
      if (!this.isPreviewLoadCurrent(registration, assetId, version)) return;
      if (url && url !== "/none.webp") {
        this.assetSrcMapState = { ...this.assetSrcMapState, [assetId]: url };
      }
    } catch (error) {
      console.error("Failed to load original asset preview", error);
    }
  }

  /**
   * Returns a shared intersection observer for asset previews.
   * 자산 미리보기용 공유 교차 관찰자를 반환합니다.
   *
   * @returns Shared intersection observer. 공유 교차 관찰자입니다.
   */
  private getPreviewObserver(): IntersectionObserver {
    this.previewObserver ??= new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!(entry.target instanceof HTMLElement)) continue;
          const registration = this.previewRegistrations.get(entry.target);
          if (!registration) continue;
          const isNearViewport = entry.isIntersecting;
          if (registration.isNearViewport === isNearViewport) continue;
          registration.isNearViewport = isNearViewport;
          if (isNearViewport) void this.activatePreview(registration);
          else this.deactivatePreview(registration);
        }
      },
      {
        root: this.options.getGalleryEl(),
        rootMargin: this.options.getLowSpecMode() ? "100px 0px" : "200px 0px",
        threshold: 0,
      },
    );
    return this.previewObserver;
  }

  /**
   * Registers an asset element with the viewport preview observer.
   * 자산 요소를 뷰포트 미리보기 관찰자에 등록합니다.
   *
   * @param node - Asset thumbnail element. 자산 썸네일 요소입니다.
   * @param initialTarget - Initial preview target. 초기 미리보기 대상입니다.
   * @returns Svelte action handle. Svelte 액션 핸들입니다.
   */
  observeAssetPreview(
    node: HTMLElement,
    initialTarget: AssetManagerPreviewTarget,
  ): AssetManagerPreviewAction {
    const registration: AssetManagerPreviewRegistration = {
      target: initialTarget,
      isNearViewport: false,
      activeAssetId: null,
      loadVersion: 0,
    };
    this.previewRegistrations.set(node, registration);
    this.getPreviewObserver().observe(node);

    return {
      update: (nextTarget: AssetManagerPreviewTarget) => {
        if (
          nextTarget.assetId === registration.target.assetId &&
          nextTarget.category === registration.target.category
        ) return;
        this.deactivatePreview(registration);
        registration.target = nextTarget;
        if (registration.isNearViewport) void this.activatePreview(registration);
      },
      destroy: () => {
        this.previewObserver?.unobserve(node);
        this.deactivatePreview(registration);
        this.previewRegistrations.delete(node);
        if (this.previewRegistrations.size === 0) {
          this.previewObserver?.disconnect();
          this.previewObserver = null;
        }
      },
    };
  }
}

/**
 * Creates the viewport-aware asset preview controller for the asset manager modal.
 * 자산 관리자 모달용 뷰포트 인식 자산 미리보기 컨트롤러를 만듭니다.
 *
 * @param options - Live element and low-spec getters. 실시간 요소 및 저사양 모드 getter입니다.
 * @returns Preview controller. 미리보기 컨트롤러입니다.
 */
export function createAssetManagerPreviewController(
  options: AssetManagerPreviewOptions,
): AssetManagerPreviewController {
  return new PreviewController(options);
}
