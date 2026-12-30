<script lang="ts">
  import type { LavaLampEngine } from "./lavaLampEngine";

  interface Props {
    container: HTMLElement | undefined;
    active?: boolean;
  }

  let { container, active = true }: Props = $props();

  let canvasEle: HTMLCanvasElement | undefined = $state();
  let engine: LavaLampEngine | null = null;
  let loadToken = 0;

  /**
   * Computes normalized `(0..1)` coordinates inside the sidebar container.
   * 사이드바 컨테이너 내부의 정규화된 `(0..1)` 좌표를 계산함.
   *
   * @param host - Sidebar container element. 사이드바 컨테이너 요소.
   * @param clientX - Viewport X coordinate. 뷰포트 X 좌표.
   * @param clientY - Viewport Y coordinate. 뷰포트 Y 좌표.
   * @returns Normalized coordinates, or null when the container has zero size. 정규화 좌표, 크기가 0이면 null.
   */
  function getNormalizedPointer(
    host: HTMLElement,
    clientX: number,
    clientY: number,
  ): { nx: number; ny: number } | null {
    const rect = host.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      nx: (clientX - rect.left) / rect.width,
      ny: (clientY - rect.top) / rect.height,
    };
  }

  /**
   * Lazily loads Three.js and initializes the 3D lava lamp engine when the sidebar becomes visible.
   * 사이드바가 표시될 때 Three.js를 지연 로드하고 3D 라바 램프 엔진을 초기화함.
   */
  async function initEngine(
    canvas: HTMLCanvasElement,
    host: HTMLElement,
    token: number,
  ): Promise<void> {
    try {
      const [THREE, { LavaLampEngine: EngineClass, resolveThemeLavaPalette }] =
        await Promise.all([import("three"), import("./lavaLampEngine")]);
      if (token !== loadToken) return;

      const palette = resolveThemeLavaPalette(host);
      const instance = new EngineClass(THREE, canvas, palette, {
        width: host.clientWidth || 288,
        height: host.clientHeight || 720,
      });
      engine = instance;

      const prefersReducedMotion =
        typeof window !== "undefined" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;

      if (prefersReducedMotion) {
        instance.renderStaticFrame();
        return;
      }

      if (typeof document === "undefined" || !document.hidden) {
        instance.start();
      }
    } catch {
      // Gracefully skip rendering when WebGL is unavailable.
    }
  }

  /**
   * Attaches passive mouse/touch, resize, and visibility listeners to the host sidebar.
   * 호스트 사이드바에 수동 마우스/터치, 리사이즈, 가시성 리스너를 연결함.
   *
   * @param host - Sidebar container element. 사이드바 컨테이너 요소.
   * @returns Cleanup callback removing all listeners. 모든 리스너를 해제하는 정리 콜백.
   */
  function bindHostInteractions(host: HTMLElement): () => void {
    const onPointerMove = (event: PointerEvent) => {
      if (!engine) return;
      const pos = getNormalizedPointer(host, event.clientX, event.clientY);
      if (pos) engine.setPointer(pos.nx, pos.ny, true);
    };

    const onPointerDown = (event: PointerEvent) => {
      if (!engine) return;
      const pos = getNormalizedPointer(host, event.clientX, event.clientY);
      if (pos) engine.triggerPulse(pos.nx, pos.ny);
    };

    const onPointerUp = (event: PointerEvent) => {
      if (event.pointerType === "touch") engine?.clearPointer();
    };

    const onPointerLeave = () => {
      engine?.clearPointer();
    };

    const onVisibilityChange = () => {
      if (!engine) return;
      if (document.hidden) {
        engine.stop();
      } else {
        engine.start();
      }
    };

    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            if (!engine || host.clientWidth <= 0 || host.clientHeight <= 0) return;
            engine.resize(host.clientWidth, host.clientHeight);
          })
        : null;
    resizeObserver?.observe(host);

    host.addEventListener("pointermove", onPointerMove, { passive: true });
    host.addEventListener("pointerdown", onPointerDown, { passive: true });
    host.addEventListener("pointerup", onPointerUp, { passive: true });
    host.addEventListener("pointerleave", onPointerLeave, { passive: true });
    host.addEventListener("pointercancel", onPointerLeave, { passive: true });
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      resizeObserver?.disconnect();
      host.removeEventListener("pointermove", onPointerMove);
      host.removeEventListener("pointerdown", onPointerDown);
      host.removeEventListener("pointerup", onPointerUp);
      host.removeEventListener("pointerleave", onPointerLeave);
      host.removeEventListener("pointercancel", onPointerLeave);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }

  $effect(() => {
    const canvas = canvasEle;
    const host = container;
    if (!active || !canvas || !host) {
      loadToken += 1;
      engine?.dispose();
      engine = null;
      return;
    }

    const token = ++loadToken;
    void initEngine(canvas, host, token);
    const unbind = bindHostInteractions(host);

    return () => {
      loadToken += 1;
      unbind();
      engine?.dispose();
      engine = null;
    };
  });
</script>

<div
  class="rs-lava-lamp-backdrop pointer-events-none absolute inset-0 z-0 overflow-hidden select-none"
  aria-hidden="true"
>
  <canvas
    bind:this={canvasEle}
    class="rs-lava-lamp-canvas h-full w-full"
  ></canvas>
</div>

<style>
  .rs-lava-lamp-backdrop {
    background: radial-gradient(
      ellipse 95% 38% at 50% 102%,
      rgb(255 118 112 / 0.22) 0%,
      rgb(168 78 214 / 0.08) 55%,
      transparent 100%
    );
  }

  .rs-lava-lamp-canvas {
    opacity: 0.45;
  }
</style>
