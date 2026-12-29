<script lang="ts">
    import { onMount, tick } from 'svelte'
    import { SvelteMap } from 'svelte/reactivity'
    import './BranchGraphModal.css'
    import { Ellipsis, GitBranch, Maximize, ZoomIn, ZoomOut, XIcon } from '@lucide/svelte'

    import * as m from "src/paraglide/messages";
    import {
        buildChatGraphGitRows,
        buildChatGraphPackedLanes,
        buildChatMessageGraph,
        getChatBranches,
        getChatBranchesFromPersistentGraph,
        type ChatBranchGraph,
        type ChatGraphDensity,
        type RenderedChatNode,
    } from 'src/ts/gui/branches'
    import {
        getBranchGraphEdgeGeometry,
        getBranchGraphNodePosition,
        type BranchGraphLayout,
    } from './BranchGraphModalGeometry'
    import type { Message as DomainMessage } from '@risuai/protocol/domain/database.ts'
    import type { Chat } from '@risuai/protocol/domain/legacy/chat.ts'
    import type { SqlChatBranchGraphData } from '@risuai/storage-core/sqlStorage'

    interface Props {
        chat?: Chat | null
        branchGraph?: SqlChatBranchGraphData | null
        loading?: boolean
        onselect: (branchId: string) => void | Promise<void>
        onclose: () => void
    }

    let { chat, branchGraph = null, loading = false, onselect, onclose }: Props = $props()


    const padding = 64
    // Safety guard only — no practical zoom limit; keeps scale positive and finite.
    const minScale = 0.05
    const maxScale = 8
    let layout = $state<BranchGraphLayout>('tree')
    let density = $state<ChatGraphDensity>('smart')
    let focusCurrentPath = $state(false)

    const cardWidth = $derived.by(() => {
        if (layout === 'git') return 260
        if (layout === 'radial') return 264
        return 292
    })
    const cardHeight = $derived.by(() => {
        if (layout === 'git') return 104
        if (layout === 'radial') return 108
        return 116
    })
    const gapX = $derived.by(() => {
        if (layout === 'git') return 18
        if (layout === 'timeline') return 36
        return 28
    })
    const gapY = $derived.by(() => {
        if (layout === 'git') return 18
        if (layout === 'timeline') return 22
        return 32
    })
    let loadedGraph = $state<ChatBranchGraph | null>(null)
    const graph = $derived(branchGraph
        ? getChatBranchesFromPersistentGraph(branchGraph, { density })
        : loadedGraph ?? buildChatMessageGraph([], { density }))
    $effect(() => {
        if (branchGraph) return
        let cancelled = false
        const normalizedChat = chat
            ? {
                  message: chat.message.map((msg, index): DomainMessage => ({
                      id: msg.chatId ?? `legacy-${index}`,
                      role: msg.role,
                      data: msg.data,
                      saying: msg.saying,
                      time: msg.time,
                      generationInfo: msg.generationInfo,
                      promptInfo: msg.promptInfo,
                      name: msg.name,
                      otherUser: msg.otherUser ?? false,
                      disabled: msg.disabled ?? false,
                      isComment: msg.isComment ?? false,
                  })),
              }
            : chat
        void getChatBranches(normalizedChat, { density }).then((next) => {
            if (!cancelled) loadedGraph = next
        })
        return () => {
            cancelled = true
        }
    })
    const nodesById = $derived(new SvelteMap(graph.nodes.map((node) => [node.id, node])))
    const gitRows = $derived(buildChatGraphGitRows(graph))
    // Lanes are packed against the layout's flow axis so branches that do not
    // overlap reuse the same lane instead of stretching the canvas.
    const packedLanes = $derived(buildChatGraphPackedLanes(graph, (node) => layout === 'timeline' ? node.y : (gitRows.rowByNodeId.get(node.id) ?? 0)))
    const radialRadius = $derived(Math.max(0, graph.rows - 1) * 190)
    const standardColumns = $derived.by(() => {
        if (layout === 'timeline') return graph.rows
        if (layout === 'git') return packedLanes.columns
        return graph.columns
    })
    const standardRows = $derived.by(() => {
        if (layout === 'timeline') return packedLanes.columns
        if (layout === 'git') return gitRows.rows
        return graph.rows
    })
    const graphWidth = $derived(layout === 'radial'
        ? padding * 2 + radialRadius * 2 + cardWidth
        : padding * 2 + standardColumns * cardWidth + Math.max(0, standardColumns - 1) * gapX)
    const graphHeight = $derived(layout === 'radial'
        ? padding * 2 + radialRadius * 2 + cardHeight
        : padding * 2 + standardRows * cardHeight + Math.max(0, standardRows - 1) * gapY)
    const activeNode = $derived(graph.nodes.find((node) => node.activeTerminal)
        ?? graph.nodes.findLast((node) => node.activePath))
    let viewport: HTMLDivElement | undefined = $state()
    let panX = $state(0)
    let panY = $state(0)
    let scale = $state(1)
    let isPanning = $state(false)
    let panPointerId: number | null = null
    let panStart = { x: 0, y: 0, panX: 0, panY: 0 }
    const touchPointers = new SvelteMap<number, { x: number, y: number }>()
    let lastPinchCenter: { x: number, y: number } | null = null
    let lastPinchDistance: number | null = null
    let cachedViewportBounds: DOMRect | null = null
    let hasInteracted = false
    let canvasAnimating = $state(false)
    let canvasAnimatingTimer: ReturnType<typeof setTimeout> | undefined
    // At small scales the whole (huge) canvas is visible at once; heavy paints
    // like node shadows are dropped there since they are invisible anyway.
    const zoomedOut = $derived(scale < 0.45)
    // Below this scale node text is unreadable; render placeholder blocks
    // instead of full cards to keep the DOM/paint cost tiny.
    const lodThreshold = $derived(scale < 0.3)

    const layoutContext = $derived({
        metrics: {
            padding,
            cardWidth,
            cardHeight,
            gapX,
            gapY,
            graphWidth,
            graphHeight,
            columns: graph.columns,
        },
        packedLanes,
        gitRows,
    })

    /**
     * Computes a node position with the active graph layout.
     * 활성 그래프 레이아웃으로 노드 위치를 계산함.
     */
    function nodePosition(node: RenderedChatNode) {
        return getBranchGraphNodePosition(node, layout, layoutContext)
    }

    /**
     * Computes edge geometry with the active graph layout.
     * 활성 그래프 레이아웃으로 간선 기하를 계산함.
     */
    function edgeGeometry(from: RenderedChatNode, to: RenderedChatNode) {
        return getBranchGraphEdgeGeometry(from, to, layout, layoutContext)
    }

    const clampScale = (value: number) => Math.min(maxScale, Math.max(minScale, value))

    function triggerCanvasAnimation(duration = 200) {
        if(canvasAnimatingTimer) clearTimeout(canvasAnimatingTimer)
        canvasAnimating = true
        canvasAnimatingTimer = setTimeout(() => {
            canvasAnimating = false
        }, duration)
    }

    function reasonLabel(reason: 'root' | 'manual' | 'reroll'): string {
        if(reason === 'root') return m.branchGraphOriginal()
        if(reason === 'reroll') return m.branchGraphReroll()
        return m.branch()
    }

    function fitGraph(animate = true) {
        if(!viewport) return
        const inset = viewport.clientWidth < 640 ? 28 : 72
        const nextScale = clampScale(Math.min(
            1,
            (viewport.clientWidth - inset * 2) / graphWidth,
            (viewport.clientHeight - inset * 2) / graphHeight,
        ))
        scale = nextScale
        panX = (viewport.clientWidth - graphWidth * nextScale) / 2
        panY = (viewport.clientHeight - graphHeight * nextScale) / 2
        if(animate) triggerCanvasAnimation(200)
    }

    function focusActive() {
        if(!viewport || !activeNode) return
        const nextScale = clampScale(Math.max(scale, 0.9))
        const position = nodePosition(activeNode)
        const centerX = position.left + cardWidth / 2
        const centerY = position.top + cardHeight / 2
        scale = nextScale
        panX = viewport.clientWidth / 2 - centerX * nextScale
        panY = viewport.clientHeight / 2 - centerY * nextScale
        hasInteracted = true
        triggerCanvasAnimation(200)
    }

    function refitAfterDisplayChange() {
        hasInteracted = false
        void tick().then(() => fitGraph(false))
    }

    function setLayout(nextLayout: BranchGraphLayout) {
        if(layout === nextLayout) return
        layout = nextLayout
        refitAfterDisplayChange()
    }

    function setDensity(nextDensity: ChatGraphDensity) {
        if(density === nextDensity) return
        density = nextDensity
        refitAfterDisplayChange()
    }

    let isDraggingNode = false
    let dragThresholdPassed = false

    function selectMessageNode(node: RenderedChatNode) {
        if(loading || isDraggingNode || dragThresholdPassed) return
        const terminal = node.terminals.find((item) => item.active) ?? node.terminals.at(-1)
        if(terminal) void onselect(terminal.branchId)
    }

    function zoomAt(clientX: number, clientY: number, nextScale: number) {
        if(!viewport) return
        const bounds = viewport.getBoundingClientRect()
        const cursorX = clientX - bounds.left
        const cursorY = clientY - bounds.top
        const graphX = (cursorX - panX) / scale
        const graphY = (cursorY - panY) / scale
        const clamped = clampScale(nextScale)
        panX = cursorX - graphX * clamped
        panY = cursorY - graphY * clamped
        scale = clamped
        hasInteracted = true
    }

    function zoomFromCenter(factor: number) {
        if(!viewport) return
        const bounds = viewport.getBoundingClientRect()
        let nextScale = scale * factor
        if(factor > 1 && scale < 0.25) {
            nextScale = Math.max(scale * 1.35, scale + 0.04)
        } else if(factor < 1 && scale < 0.25) {
            nextScale = Math.min(scale * 0.75, scale - 0.03)
        }
        triggerCanvasAnimation(200)
        zoomAt(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2, nextScale)
    }

    function handleDblClick(event: MouseEvent) {
        if(!viewport) return
        triggerCanvasAnimation(200)
        if(scale < 0.6) {
            zoomAt(event.clientX, event.clientY, 1)
        } else {
            fitGraph(true)
        }
    }

    let pendingWheel: WheelEvent | null = null
    let wheelRafId: number | null = null

    function handleWheel(event: WheelEvent) {
        event.preventDefault()
        // Trackpads fire many wheel events per frame; coalesce into one zoom
        // update per animation frame.
        pendingWheel = event
        if(wheelRafId !== null) return
        wheelRafId = requestAnimationFrame(() => {
            wheelRafId = null
            const wheel = pendingWheel
            pendingWheel = null
            if(!wheel) return
            zoomAt(wheel.clientX, wheel.clientY, scale * Math.exp(-wheel.deltaY * 0.0015))
        })
    }

    // Reused across pointermove frames so pinch handling allocates nothing per frame.
    type TouchPoint = { x: number, y: number }
    const pinchPoints: { first: TouchPoint | null, second: TouchPoint | null } = {
        first: null,
        second: null,
    }

    function readPinchPoints() {
        const it = touchPointers.values()
        pinchPoints.first = it.next().value ?? null
        pinchPoints.second = it.next().value ?? null
        return pinchPoints.first && pinchPoints.second ? pinchPoints : null
    }

    function startPinch() {
        if(!viewport || touchPointers.size < 2) return
        const pinch = readPinchPoints()
        if(!pinch) return
        const first = pinch.first
        const second = pinch.second
        if(!first || !second) return
        const distance = Math.hypot(second.x - first.x, second.y - first.y)
        if(distance === 0) return
        lastPinchDistance = distance
        lastPinchCenter = {
            x: (first.x + second.x) / 2,
            y: (first.y + second.y) / 2,
        }
        cachedViewportBounds = viewport.getBoundingClientRect()
        panPointerId = null
        isPanning = true
        isDraggingNode = true
        dragThresholdPassed = true
        hasInteracted = true
        for(const pointerId of touchPointers.keys()) safeSetPointerCapture(pointerId)
    }

    function safeSetPointerCapture(pointerId: number) {
        if(!viewport) return
        try {
            viewport.setPointerCapture(pointerId)
        } catch {
            // Pointer may already be inactive or captured elsewhere.
        }
    }

    function safeReleasePointerCapture(pointerId: number) {
        if(!viewport) return
        try {
            if(viewport.hasPointerCapture(pointerId)) {
                viewport.releasePointerCapture(pointerId)
            }
        } catch {
            // Pointer capture may have already been implicitly released by the browser on pointerup/cancel,
            // or the pointer may already be inactive (common on mobile touch devices).
        }
    }

/**
 * Starts dragging the graph canvas and captures the pointer.
 * 그래프 캔버스 드래그를 시작하고 포인터를 캡처함.
 *
 * @param event - Pointer event that began the drag. 드래그를 시작한 포인터 이벤트.
 */
    function beginCanvasPan(event: PointerEvent) {
        event.preventDefault()
        dragThresholdPassed = true
        isDraggingNode = false
        hasInteracted = true
        isPanning = true
        safeSetPointerCapture(event.pointerId)
    }

/**
 * Registers a touch pointer and begins pinch when a second finger arrives.
 * 터치 포인터를 등록하고 두 번째 손가락이 닿으면 핀치를 시작함.
 *
 * @param event - Touch pointer event. 터치 포인터 이벤트.
 * @returns Whether pinch handling consumed the event. 핀치 처리가 이벤트를 소비했는지 여부.
 */
    function beginTouchPointer(event: PointerEvent): boolean {
        if (event.pointerType !== 'touch') return false
        touchPointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
        if (touchPointers.size < 2) return false
        event.preventDefault()
        startPinch()
        return true
    }

/**
 * Checks whether a mouse button should not start canvas panning.
 * 마우스 버튼이 캔버스 팬을 시작하면 안 되는지 확인함.
 *
 * @param event - Pointer event to inspect. 확인할 포인터 이벤트.
 * @returns Whether the button is disabled for panning. 팬에 비활성화된 버튼 여부.
 */
    function isDisabledPanButton(event: PointerEvent): boolean {
        if (event.pointerType !== 'mouse') return false
        return event.button !== 0 && event.button !== 1
    }

/**
 * Resolves a pointer event target as an Element when possible.
 * 가능한 경우 포인터 이벤트 대상을 Element로 확인함.
 *
 * @param event - Pointer event to inspect. 확인할 포인터 이벤트.
 * @returns Target element or null. 대상 요소 또는 null.
 */
    function getPanEventTarget(event: PointerEvent): Element | null {
        if (event.target instanceof Element) return event.target
        return null
    }

    function startPan(event: PointerEvent) {
        if (isDisabledPanButton(event)) return
        const target = getPanEventTarget(event)
        if (target?.closest('.graph-tool')) return
        if (beginTouchPointer(event)) return

        const selectableNode = target?.closest('.branch-node--selectable')
        panPointerId = event.pointerId
        panStart = { x: event.clientX, y: event.clientY, panX, panY }

        if (selectableNode && event.button !== 1) {
            dragThresholdPassed = false
            isDraggingNode = false
            return
        }
        beginCanvasPan(event)
    }

/**
 * Applies pinch zoom around the current two-finger center point.
 * 현재 두 손가락 중심점을 기준으로 핀치 확대/축소를 적용함.
 *
 * @param currentCenter - Current pinch center. 현재 핀치 중심점.
 * @param distance - Current finger distance. 현재 손가락 거리.
 * @param previousDistance - Previous finger distance. 이전 손가락 거리.
 */
    function applyPinchZoom(
        currentCenter: { x: number; y: number },
        distance: number,
        previousDistance: number,
    ) {
        if (distance <= 5 || previousDistance <= 5) return
        const ratio = distance / previousDistance
        if (Math.abs(ratio - 1) <= 0.001) return
        if (!viewport) return
        if (!cachedViewportBounds) cachedViewportBounds = viewport.getBoundingClientRect()
        const bounds = cachedViewportBounds
        const relX = currentCenter.x - bounds.left
        const relY = currentCenter.y - bounds.top
        const graphX = (relX - panX) / scale
        const graphY = (relY - panY) / scale
        const nextScale = clampScale(scale * ratio)
        panX = relX - graphX * nextScale
        panY = relY - graphY * nextScale
        scale = nextScale
    }

/**
 * Applies one pinch translation and zoom step to the canvas.
 * 캔버스에 핀치 이동 및 확대/축소 단계 하나를 적용함.
 */
    function applyPinchGesture() {
        if (!viewport || !lastPinchCenter || !lastPinchDistance) return
        const pinch = readPinchPoints()
        if (!pinch?.first || !pinch.second) return
        const { first, second } = pinch
        const distance = Math.hypot(second.x - first.x, second.y - first.y)
        const currentCenter = {
            x: (first.x + second.x) / 2,
            y: (first.y + second.y) / 2,
        }

        panX += currentCenter.x - lastPinchCenter.x
        panY += currentCenter.y - lastPinchCenter.y
        applyPinchZoom(currentCenter, distance, lastPinchDistance)

        lastPinchCenter = currentCenter
        lastPinchDistance = distance
        isDraggingNode = true
        hasInteracted = true
    }

/**
 * Updates multi-touch tracking and handles active pinch gestures.
 * 멀티터치 추적을 갱신하고 활성 핀치 제스처를 처리함.
 *
 * @param event - Touch pointer event. 터치 포인터 이벤트.
 * @returns Whether multi-touch handling consumed the event. 멀티터치 처리가 이벤트를 소비했는지 여부.
 */
    function updateMultiTouch(event: PointerEvent): boolean {
        if (event.pointerType !== 'touch' || !touchPointers.has(event.pointerId)) return false
        touchPointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
        if (touchPointers.size < 2) return false
        event.preventDefault()
        if (!lastPinchCenter || !lastPinchDistance) startPinch()
        applyPinchGesture()
        return true
    }

    function movePan(event: PointerEvent) {
        if (updateMultiTouch(event)) return
        if (panPointerId !== event.pointerId) return
        const dx = event.clientX - panStart.x
        const dy = event.clientY - panStart.y
        if (!dragThresholdPassed) {
            if (Math.hypot(dx, dy) <= 8) return
            dragThresholdPassed = true
            isDraggingNode = true
            hasInteracted = true
            isPanning = true
            safeSetPointerCapture(event.pointerId)
            panStart.x = event.clientX
            panStart.y = event.clientY
            panStart.panX = panX
            panStart.panY = panY
            return
        }
        panX = panStart.panX + (event.clientX - panStart.x)
        panY = panStart.panY + (event.clientY - panStart.y)
    }

/**
 * Clears drag state immediately or after a short release delay.
 * 드래그 상태를 즉시 또는 짧은 해제 지연 후 초기화함.
 */
    function clearDragSoon() {
        if (!isDraggingNode) {
            dragThresholdPassed = false
            return
        }
        setTimeout(() => {
            isDraggingNode = false
            dragThresholdPassed = false
        }, 120)
    }

/**
 * Continues panning from the remaining finger after a pinch ends.
 * 핀치 종료 후 남은 손가락으로 팬을 계속함.
 *
 * @param wasPinching - Whether pinch mode was active. 핀치 모드가 활성이었는지 여부.
 */
    function resumeSingleTouch(wasPinching: boolean) {
        const remaining = touchPointers.entries().next().value
        if (!remaining) return
        const [pointerId, pointer] = remaining
        panPointerId = pointerId
        panStart = { x: pointer.x, y: pointer.y, panX, panY }
        dragThresholdPassed = wasPinching
        isPanning = wasPinching
        isDraggingNode = wasPinching
        safeSetPointerCapture(pointerId)
    }

/**
 * Finishes one touch pointer and restores the appropriate pan mode.
 * 터치 포인터 하나를 종료하고 적절한 팬 모드를 복원함.
 *
 * @param pointerId - Released pointer identifier. 해제된 포인터 식별자.
 */
    function finishTouchPan(pointerId: number) {
        safeReleasePointerCapture(pointerId)
        const wasPinching = lastPinchCenter !== null || lastPinchDistance !== null
        if (touchPointers.size >= 2) {
            startPinch()
            return
        }
        lastPinchCenter = null
        lastPinchDistance = null
        cachedViewportBounds = null
        if (touchPointers.size === 1) {
            resumeSingleTouch(wasPinching)
            return
        }
        panPointerId = null
        isPanning = false
        clearDragSoon()
    }

    function finishPan(event: PointerEvent) {
        if (event.pointerType === 'touch' && touchPointers.delete(event.pointerId)) {
            finishTouchPan(event.pointerId)
            return
        }
        if (panPointerId !== event.pointerId) return
        safeReleasePointerCapture(event.pointerId)
        panPointerId = null
        isPanning = false
        clearDragSoon()
    }

    function handleKeydown(event: KeyboardEvent) {
        if (event.key === 'Escape') {
            onclose()
            return
        }
        if (event.metaKey || event.ctrlKey) return
        if (event.key === '+' || event.key === '=') {
            zoomFromCenter(1.16)
            return
        }
        if (event.key === '-') {
            zoomFromCenter(1 / 1.16)
            return
        }
        if (event.key === '0') fitGraph()
    }

    $effect(() => {
        void graph
        if(!viewport || hasInteracted) return
        void tick().then(() => {
            if(viewport && !hasInteracted) fitGraph(false)
        })
    })

    onMount(() => {
        let observer: ResizeObserver | undefined
        void tick().then(() => {
            fitGraph(false)
            if(!viewport) return
            observer = new ResizeObserver(() => {
                if(!hasInteracted) fitGraph(false)
            })
            observer.observe(viewport)
        })
        return () => {
            observer?.disconnect()
            if(wheelRafId !== null) cancelAnimationFrame(wheelRafId)
            if(canvasAnimatingTimer) clearTimeout(canvasAnimatingTimer)
        }
    })
</script>

<svelte:window onkeydown={handleKeydown} />

<div class="fixed inset-0 z-[1000] flex flex-col overflow-hidden bg-black/85">
    <header class="relative z-30 flex shrink-0 items-center gap-3 border-b border-darkborderc/70 bg-darkbg/95 px-3.5 py-2.5 pt-[max(env(safe-area-inset-top),0.625rem)] shadow-xl sm:px-5 sm:py-4">
        <div class="flex size-9 shrink-0 items-center justify-center rounded-xl border border-selected/60 bg-selected/20 text-textcolor shadow-inner sm:size-10">
            <GitBranch size={18} class="sm:hidden" />
            <GitBranch size={20} class="hidden sm:block" />
        </div>
        <div class="min-w-0 flex-1">
            <div class="flex items-center gap-2">
                <h2 class="m-0 truncate text-base font-bold text-textcolor sm:text-lg">{m.branchGraphTitle()}</h2>
                <span class="flex items-center gap-1 rounded-full border border-darkborderc/60 bg-bgcolor/60 px-2 py-0.5 text-[10px] text-textcolor2 sm:hidden">
                    <span class="size-1.5 rounded-full bg-green-500 shadow-[0_0_6px_rgb(34_197_94/0.7)]"></span>
                    {m.branchGraphTimelineCount().replace('{}', graph.timelineCount.toString())}
                </span>
            </div>
            <div class="mt-0.5 hidden truncate text-xs text-textcolor2 sm:block">{m.branchGraphDescription()}</div>
        </div>
        <div class="hidden items-center gap-1.5 rounded-full border border-darkborderc/70 bg-bgcolor/70 px-3 py-1.5 text-xs text-textcolor2 sm:flex">
            <span class="size-1.5 rounded-full bg-green-500 shadow-[0_0_8px_rgb(34_197_94/0.75)]"></span>
            {m.branchGraphMessageCount().replace('{}', graph.messageCount.toString())}
            {#if graph.collapsedMessageCount > 0}
                <span class="text-textcolor2/40">·</span>
                {m.branchGraphCollapsedMessages().replace('{}', graph.collapsedMessageCount.toString())}
            {/if}
            <span class="text-textcolor2/40">·</span>
            {m.branchGraphTimelineCount().replace('{}', graph.timelineCount.toString())}
        </div>
        <button class="shrink-0 rounded-xl border border-darkborderc bg-bgcolor p-2 text-textcolor2 transition-colors hover:border-selected hover:text-textcolor" onclick={onclose} title={m.branchGraphClose()} aria-label={m.branchGraphClose()}>
            <XIcon size={20} />
        </button>
    </header>

    <div class="graph-display-bar relative z-20 flex shrink-0 items-center gap-2 overflow-x-auto border-b border-darkborderc/60 bg-darkbg/90 px-3 py-1.5 text-xs text-textcolor2 sm:px-5 sm:py-2">
        <span class="shrink-0 text-[11px] font-semibold text-textcolor sm:text-xs">{m.branchGraphLayout()}</span>
        <div class="flex shrink-0 items-center rounded-xl border border-darkborderc/70 bg-bgcolor/70 p-0.5 sm:p-1">
            <button class="graph-mode" class:graph-mode--active={layout === 'tree'} aria-pressed={layout === 'tree'} onclick={() => setLayout('tree')}>{m.branchGraphLayoutTree()}</button>
            <button class="graph-mode" class:graph-mode--active={layout === 'timeline'} aria-pressed={layout === 'timeline'} onclick={() => setLayout('timeline')}>{m.branchGraphLayoutTimeline()}</button>
            <button class="graph-mode" class:graph-mode--active={layout === 'git'} aria-pressed={layout === 'git'} onclick={() => setLayout('git')}>{m.branchGraphLayoutGit()}</button>
            <button class="graph-mode" class:graph-mode--active={layout === 'radial'} aria-pressed={layout === 'radial'} onclick={() => setLayout('radial')}>{m.branchGraphLayoutRadial()}</button>
        </div>
        <span class="ml-1 shrink-0 text-[11px] font-semibold text-textcolor sm:text-xs">{m.branchGraphDensity()}</span>
        <div class="flex shrink-0 items-center rounded-xl border border-darkborderc/70 bg-bgcolor/70 p-0.5 sm:p-1">
            <button class="graph-mode" class:graph-mode--active={density === 'smart'} aria-pressed={density === 'smart'} onclick={() => setDensity('smart')}>{m.branchGraphDensitySmart()}</button>
            <button class="graph-mode" class:graph-mode--active={density === 'all'} aria-pressed={density === 'all'} onclick={() => setDensity('all')}>{m.branchGraphDensityAll()}</button>
            <button class="graph-mode" class:graph-mode--active={density === 'branches'} aria-pressed={density === 'branches'} onclick={() => setDensity('branches')}>{m.branchGraphDensityBranches()}</button>
        </div>
        <button
            class="graph-mode ml-1 shrink-0 border border-darkborderc/70 bg-bgcolor/70"
            class:graph-mode--active={focusCurrentPath}
            aria-pressed={focusCurrentPath}
            onclick={() => focusCurrentPath = !focusCurrentPath}
        >
            {m.branchGraphFocusPath()}
        </button>
    </div>

    <div
        bind:this={viewport}
        class="graph-viewport relative flex-1 overflow-hidden touch-none select-none"
        class:is-panning={isPanning}
        onwheel={handleWheel}
        onpointerdown={startPan}
        onpointermove={movePan}
        onpointerup={finishPan}
        onpointercancel={finishPan}
        ondblclick={handleDblClick}
        role="application"
        aria-label={m.branchGraphTitle()}
    >
        <div
            class="graph-canvas absolute left-0 top-0 touch-none select-none"
            class:graph-canvas--zoomed-out={zoomedOut}
            class:graph-canvas--animated={canvasAnimating}
            style={`width:${graphWidth}px;height:${graphHeight}px;transform:translate3d(${panX}px,${panY}px,0) scale(${scale});`}
        >
            <svg class="pointer-events-none absolute inset-0 overflow-visible" width={graphWidth} height={graphHeight} aria-hidden="true">
                {#each graph.edges as edge (`${edge.from}-${edge.to}`)}
                    {@const from = nodesById.get(edge.from)}
                    {@const to = nodesById.get(edge.to)}
                    {#if from && to}
                        {@const geometry = edgeGeometry(from, to)}
                        <path
                            class:active-edge={edge.active}
                            class:branch-edge--muted={focusCurrentPath && !edge.active}
                            class="branch-edge"
                            d={geometry.path}
                            fill="none"
                            stroke-width={edge.active ? 3 : 2}
                            stroke-dasharray={edge.active || layout === 'git' ? undefined : '5 7'}
                        />
                        {#if !zoomedOut}
                            <circle
                                class:active-junction={edge.active}
                                class:branch-junction--muted={focusCurrentPath && !edge.active}
                                class="branch-junction"
                                cx={geometry.x2}
                                cy={geometry.y2}
                                r={edge.active ? 5 : 4}
                            />
                        {/if}
                    {/if}
                {/each}
            </svg>

            {#each graph.nodes as node (node.id)}
                {@const position = nodePosition(node)}
                {#if lodThreshold}
                    <!-- LOD: below the readable threshold full cards cost more to
                         paint than the viewport can show; plain blocks keep zoom
                         smooth and still communicate structure/color. -->
                    <div
                        class="branch-node branch-node--lod absolute z-10 touch-none select-none"
                        class:branch-node--active={node.activeTerminal}
                        class:branch-node--path={!node.activeTerminal && node.activePath}
                        class:branch-node--summary={node.kind === 'summary'}
                        class:branch-node--muted={focusCurrentPath && !node.activePath && !node.activeTerminal}
                        style={`left:${position.left}px;top:${position.top}px;width:${cardWidth}px;height:${cardHeight}px;`}
                    ></div>
                {:else}
                <button
                    class="branch-node absolute z-10 flex flex-col overflow-hidden rounded-2xl border px-4 py-3 text-left touch-none select-none"
                    class:branch-node--active={node.activeTerminal}
                    class:branch-node--path={!node.activeTerminal && node.activePath}
                    class:branch-node--selectable={!loading && node.terminals.length > 0}
                    class:branch-node--summary={node.kind === 'summary'}
                    class:branch-node--fork={node.branchPoint}
                    class:branch-node--git={layout === 'git'}
                    class:branch-node--radial={layout === 'radial'}
                    class:branch-node--muted={focusCurrentPath && !node.activePath && !node.activeTerminal}
                    style={`left:${position.left}px;top:${position.top}px;width:${cardWidth}px;height:${cardHeight}px;`}
                    aria-current={node.activeTerminal ? 'true' : undefined}
                    aria-disabled={loading || node.terminals.length === 0 ? 'true' : undefined}
                    tabindex={!loading && node.terminals.length > 0 ? 0 : -1}
                    onclick={() => selectMessageNode(node)}
                >
                    {#if node.activeTerminal && !zoomedOut}<span class="branch-node-glow pointer-events-none absolute -right-8 -top-12 size-28 rounded-full opacity-0 blur-2xl"></span>{/if}
                    {#if node.kind === 'summary'}
                        <div class="relative flex w-full items-center gap-2">
                            <span class="flex size-7 shrink-0 items-center justify-center rounded-lg border border-dashed border-textcolor2/40 bg-textcolor/5 text-textcolor2">
                                <Ellipsis size={17} />
                            </span>
                            <span class="text-xs font-bold text-textcolor">
                                {m.branchGraphCollapsedMessages().replace('{}', node.collapsedCount.toString())}
                            </span>
                            <span class="ml-auto text-[10px] tabular-nums text-textcolor2">
                                {m.branchGraphCollapsedRange()
                                    .replace('{}', (node.messageIndex + 1).toString())
                                    .replace('{}', (node.endMessageIndex + 1).toString())}
                            </span>
                        </div>
                        <div class="relative mt-2 flex min-h-0 flex-1 flex-col justify-center gap-1 text-[10px] leading-4 text-textcolor2">
                            <div class="truncate" title={node.preview}>{node.preview || m.branchGraphNoMessages()}</div>
                            <div class="flex items-center gap-2 text-textcolor2/45"><span class="h-px flex-1 bg-textcolor2/20"></span>···<span class="h-px flex-1 bg-textcolor2/20"></span></div>
                            <div class="truncate" title={node.endPreview}>{node.endPreview || m.branchGraphNoMessages()}</div>
                        </div>
                    {:else}
                        <div class="relative flex w-full min-w-0 items-center gap-2">
                            <span class="message-role flex shrink-0 items-center gap-1 rounded-full border border-selected/70 bg-selected/20 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-textcolor2">
                                <span class="size-1.5 rounded-full" class:bg-green-500={node.role === 'char'} class:bg-textcolor2={node.role === 'user'}></span>
                                {#if node.isComment}
                                    {m.branchGraphComment()}
                                {:else if node.role === 'user'}
                                    {m.branchGraphUser()}
                                {:else}
                                    {m.branchGraphAssistant()}
                                {/if}
                            </span>
                            <span class="text-[10px] tabular-nums text-textcolor2">#{node.messageIndex + 1}</span>
                            {#if node.branchPoint}
                                <span class="flex items-center gap-1 rounded-full border border-selected bg-selected/30 px-2 py-0.5 text-[10px] font-bold text-textcolor">
                                    <GitBranch size={11} />
                                    {m.branchGraphForkCount().replace('{}', node.continuationCount.toString())}
                                </span>
                            {/if}
                            {#if node.activeTerminal}
                                <span class="ml-auto flex items-center gap-1 text-[10px] font-bold uppercase text-green-500">
                                    <span class="size-1.5 rounded-full bg-green-500 shadow-[0_0_7px_rgb(34_197_94/0.8)]"></span>
                                    {m.branchGraphActive()}
                                </span>
                            {/if}
                        </div>
                        <div class="relative mt-2 line-clamp-2 w-full text-xs leading-4 text-textcolor" title={node.preview}>
                            {node.preview || m.branchGraphNoMessages()}
                        </div>
                        <div class="relative mt-auto flex min-h-4 w-full items-end gap-2 text-[10px] text-textcolor2">
                            {#if node.model}<span class="truncate" title={node.model}>{node.model}</span>{/if}
                            {#if node.terminals.length > 0}
                                {@const terminal = node.terminals.find((item) => item.active) ?? node.terminals.at(-1)}
                                {#if terminal}
                                    <span class="ml-auto shrink-0 font-semibold" class:text-green-500={node.activeTerminal}>
                                        {reasonLabel(terminal.reason)}
                                    </span>
                                {/if}
                            {/if}
                        </div>
                    {/if}
                </button>
                {/if}
            {/each}
        </div>

        <div class="pointer-events-none absolute bottom-[max(var(--risu-safe-area-inset-bottom),1.25rem)] left-1/2 z-30 -translate-x-1/2 sm:bottom-6">
            <div class="pointer-events-auto flex items-center gap-1 rounded-2xl border border-darkborderc/80 bg-darkbg/90 p-1.5 text-textcolor2 shadow-2xl backdrop-blur-sm">
                <button class="graph-tool" onclick={() => zoomFromCenter(1 / 1.16)} title={m.branchGraphZoomOut()} aria-label={m.branchGraphZoomOut()}>
                    <ZoomOut size={17} />
                </button>
                <span class="min-w-12 px-1 text-center text-[11px] font-bold tabular-nums text-textcolor">{Math.round(scale * 100)}%</span>
                <button class="graph-tool" onclick={() => zoomFromCenter(1.16)} title={m.branchGraphZoomIn()} aria-label={m.branchGraphZoomIn()}>
                    <ZoomIn size={17} />
                </button>
                <span class="mx-1 h-5 w-px bg-darkborderc/70"></span>
                <button class="graph-tool" onclick={() => fitGraph()} title={m.branchGraphFit()} aria-label={m.branchGraphFit()}>
                    <Maximize size={17} />
                </button>
                {#if activeNode}
                    <button class="graph-tool" onclick={focusActive} title={m.branchGraphFocusActive()} aria-label={m.branchGraphFocusActive()}>
                        <GitBranch size={17} />
                    </button>
                {/if}
            </div>
        </div>

        <div class="pointer-events-none absolute bottom-[max(var(--risu-safe-area-inset-bottom),1.25rem)] right-5 hidden rounded-full border border-darkborderc/60 bg-darkbg/70 px-3 py-1.5 text-[11px] text-textcolor2 sm:block">
            {m.branchGraphHint()}
        </div>
    </div>
</div>


