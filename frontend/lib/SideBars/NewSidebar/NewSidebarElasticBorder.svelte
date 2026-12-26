<script lang="ts">
  import { ElasticBorderPhysics } from "./elasticBorderPhysics";

  interface Props {
    container: HTMLElement | undefined;
    side?: "left" | "right";
    active?: boolean;
  }

  let { container, side = "right", active = true }: Props = $props();

  const SVG_HALF_WIDTH = 32;
  const SVG_WIDTH = SVG_HALF_WIDTH * 2;

  const leftClipId = $derived(`rs-elastic-border-${side}-left`);
  const rightClipId = $derived(`rs-elastic-border-${side}-right`);
  const leftFillColor = $derived(
    side === "right" ? "var(--risu-theme-bgcolor)" : "var(--risu-theme-darkbg)",
  );
  const rightFillColor = $derived(
    side === "right" ? "var(--risu-theme-darkbg)" : "var(--risu-theme-bgcolor)",
  );

  let mainPathEle: SVGPathElement | undefined = $state();
  let glowPathEle: SVGPathElement | undefined = $state();
  let leftFillPathEle: SVGPathElement | undefined = $state();
  let rightFillPathEle: SVGPathElement | undefined = $state();
  let svgHeight = $state(720);

  /**
   * Computes lateral pluck impulse when a pointer crosses or brushes the sidebar border.
   * 포인터가 사이드바 경계선을 가로지르거나 스칠 때 가로 튕김 충격을 계산함.
   *
   * @param prevX - Previous pointer viewport X. 이전 포인터 뷰포트 X.
   * @param currX - Current pointer viewport X. 현재 포인터 뷰포트 X.
   * @param edgeX - Sidebar right border viewport X. 사이드바 우측 경계선 뷰포트 X.
   * @returns Impulse value, or 0 when unaffected. 충격 값, 영향 없으면 0.
   */
  function computeBorderImpulse(
    prevX: number,
    currX: number,
    edgeX: number,
  ): number {
    const dx = currX - prevX;
    if (Math.abs(dx) < 0.4) return 0;

    const prevSide = prevX - edgeX;
    const currSide = currX - edgeX;
    const crossed = prevSide * currSide <= 0;
    if (crossed) {
      const sign = dx > 0 ? 1 : -1;
      const base = Math.max(Math.abs(dx) * 18, 95);
      return sign * Math.min(base, 460);
    }

    if (Math.abs(currSide) <= 10) {
      return dx * 5.5;
    }

    return 0;
  }

  /**
   * Updates the SVG border paths, elastic background fills, and vibration opacity.
   * SVG 경계선 경로, 탄성 배경 채우기, 진동 투명도를 갱신함.
   *
   * @param physics - Active string simulation. 활성 줄 시뮬레이션.
   * @param height - Current border height in pixels. 픽셀 단위 현재 경계선 높이.
   * @param paths - SVG path elements and current vibration energy. SVG 경로 요소들과 현재 진동 에너지.
   */
  function syncSvgPaths(
    physics: ElasticBorderPhysics,
    height: number,
    paths: {
      main: SVGPathElement;
      glow: SVGPathElement;
      leftFill: SVGPathElement;
      rightFill: SVGPathElement;
      energy: number;
    },
  ): void {
    const d = physics.buildSvgPath(SVG_HALF_WIDTH, height);
    const hStr = height.toFixed(2);
    paths.main.setAttribute("d", d);
    paths.glow.setAttribute("d", d);
    paths.rightFill.setAttribute("d", `${d} L 0 ${hStr} L 0 0 Z`);
    paths.leftFill.setAttribute(
      "d",
      `${d} L ${SVG_WIDTH} ${hStr} L ${SVG_WIDTH} 0 Z`,
    );
    const glowAlpha = Math.min(paths.energy / 16, 0.55);
    paths.glow.setAttribute("stroke-opacity", glowAlpha.toFixed(3));
    paths.main.setAttribute(
      "stroke-opacity",
      (0.5 + Math.min(paths.energy / 28, 0.45)).toFixed(3),
    );
  }

  /**
   * Creates an on-demand animation loop controller that sleeps whenever the border settles.
   * 경계선이 안정되면 자동으로 정지하는 온디맨드 애니메이션 루프 컨트롤러를 생성함.
   *
   * @param physics - String physics engine. 줄 물리 엔진.
   * @param getHeight - Getter returning current border height. 현재 경계선 높이를 반환하는 게터.
   * @param elements - Main, glow, and elastic fill SVG path elements. 메인·글로우·탄성 채우기 SVG 경로 요소.
   * @returns Loop wake/stop/render controls. 루프 기동·정지·렌더 제어 객체.
   */
  function createLoopController(
    physics: ElasticBorderPhysics,
    getHeight: () => number,
    elements: {
      main: SVGPathElement;
      glow: SVGPathElement;
      leftFill: SVGPathElement;
      rightFill: SVGPathElement;
    },
  ): { wake: () => void; stop: () => void; render: (energy: number) => void } {
    let rafId: number | null = null;
    let lastTime = 0;

    const render = (energy: number) => {
      syncSvgPaths(physics, getHeight(), {
        main: elements.main,
        glow: elements.glow,
        leftFill: elements.leftFill,
        rightFill: elements.rightFill,
        energy,
      });
    };

    const tick = (now: number) => {
      const dt = Math.min((now - lastTime) / 1000, 0.033);
      lastTime = now;
      const moving = physics.step(dt);
      render(moving ? physics.getEnergy() : 0);
      if (moving) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        physics.reset();
        render(0);
        rafId = null;
      }
    };

    return {
      wake: () => {
        if (rafId !== null) return;
        lastTime = performance.now();
        rafId = window.requestAnimationFrame(tick);
      },
      stop: () => {
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
      },
      render,
    };
  }

  $effect(() => {
    const host = container;
    const mainPath = mainPathEle;
    const glowPath = glowPathEle;
    const leftFill = leftFillPathEle;
    const rightFill = rightFillPathEle;
    if (!active || !host || !mainPath || !glowPath || !leftFill || !rightFill) return;

    const physics = new ElasticBorderPhysics();
    let prevPointerX: number | null = null;
    let currentHeight = Math.max(host.clientHeight, 1);
    svgHeight = currentHeight;

    const prefersReducedMotion =
      typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const loop = createLoopController(physics, () => currentHeight, {
      main: mainPath,
      glow: glowPath,
      leftFill,
      rightFill,
    });
    loop.render(0);

    const onPointerMove = (event: PointerEvent) => {
      if (prefersReducedMotion) return;
      const rect = host.getBoundingClientRect();
      if (rect.height <= 0) return;

      const prevX = prevPointerX;
      prevPointerX = event.clientX;
      if (prevX === null || event.clientY < rect.top || event.clientY > rect.bottom) {
        return;
      }

      const edgeX = side === "left" ? rect.left : rect.right;
      const impulse = computeBorderImpulse(prevX, event.clientX, edgeX);
      if (impulse === 0) return;
      physics.pluck((event.clientY - rect.top) / rect.height, impulse);
      loop.wake();
    };

    const onPointerReset = () => { prevPointerX = null; };

    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            const nextH = Math.max(host.clientHeight, 1);
            if (nextH === currentHeight) return;
            currentHeight = nextH;
            svgHeight = nextH;
            loop.render(physics.getEnergy());
          })
        : null;
    resizeObserver?.observe(host);

    const docEl = document.documentElement;
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    docEl.addEventListener("pointerleave", onPointerReset, { passive: true });
    window.addEventListener("blur", onPointerReset);

    return () => {
      loop.stop();
      resizeObserver?.disconnect();
      window.removeEventListener("pointermove", onPointerMove);
      docEl.removeEventListener("pointerleave", onPointerReset);
      window.removeEventListener("blur", onPointerReset);
    };
  });
</script>

<svg
  class="pointer-events-none absolute top-0 bottom-0 z-30 select-none overflow-visible"
  style="{side}: -{SVG_HALF_WIDTH}px; width: {SVG_WIDTH}px; height: 100%;"
  viewBox="0 0 {SVG_WIDTH} {svgHeight}"
  preserveAspectRatio="none"
  aria-hidden="true"
>
  <defs>
    <clipPath id={leftClipId}>
      <rect x="0" y="0" width={SVG_HALF_WIDTH} height={svgHeight} />
    </clipPath>
    <clipPath id={rightClipId}>
      <rect
        x={SVG_HALF_WIDTH}
        y="0"
        width={SVG_HALF_WIDTH}
        height={svgHeight}
      />
    </clipPath>
  </defs>
  <path
    bind:this={rightFillPathEle}
    d="M {SVG_HALF_WIDTH} 0 L {SVG_HALF_WIDTH} {svgHeight} L 0 {svgHeight} L 0 0 Z"
    fill={rightFillColor}
    clip-path="url(#{rightClipId})"
  />
  <path
    bind:this={leftFillPathEle}
    d="M {SVG_HALF_WIDTH} 0 L {SVG_HALF_WIDTH} {svgHeight} L {SVG_WIDTH} {svgHeight} L {SVG_WIDTH} 0 Z"
    fill={leftFillColor}
    clip-path="url(#{leftClipId})"
  />
  <path
    bind:this={glowPathEle}
    d="M {SVG_HALF_WIDTH} 0 L {SVG_HALF_WIDTH} {svgHeight}"
    fill="none"
    stroke="var(--risu-theme-selected)"
    stroke-width="3"
    stroke-opacity="0"
    stroke-linecap="round"
  />
  <path
    bind:this={mainPathEle}
    d="M {SVG_HALF_WIDTH} 0 L {SVG_HALF_WIDTH} {svgHeight}"
    fill="none"
    stroke="var(--risu-theme-darkborderc)"
    stroke-width="1"
    stroke-opacity="0.5"
    stroke-linecap="round"
  />
</svg>
