<script lang="ts">
    import { ViewBoxsize } from '../../ts/core/stores.svelte';
    import { CharEmotion } from '../../ts/character/stores.svelte';
    import { onMount } from 'svelte';
    import TransitionImage from './TransitionImage.svelte';
    import { getEmotion } from '../../ts/character/emotion';

    let box = $state<HTMLDivElement>();
    let isResizing = false;
    let initialWidth = 0;
    let initialHeight = 0;
    let initialX = 0;
    let initialY = 0;

    /**
     * Reads the pointer coordinates from a mouse or touch event.
     *
     * 마우스 또는 터치 이벤트에서 포인터 좌표를 읽습니다.
     *
     * @param event - Mouse or touch event to read. 좌표를 읽을 마우스/터치 이벤트입니다.
     * @returns Client coordinates of the pointer. 포인터의 클라이언트 좌표입니다.
     */
    function pointerCoords(event: MouseEvent | TouchEvent): { x: number; y: number } {
        if ('touches' in event) {
            const touch = event.touches[0];
            return { x: touch.clientX, y: touch.clientY };
        }
        return { x: event.clientX, y: event.clientY };
    }

    function handleStart(event: MouseEvent | TouchEvent) {
        if (!box) return;
        isResizing = true;
        initialWidth = box.clientWidth;
        initialHeight = box.clientHeight;
        const coords = pointerCoords(event);
        initialX = coords.x;
        initialY = coords.y;
    }

    function handleEnd() {
        isResizing = false;
    }

    function handleMove(event: MouseEvent | TouchEvent) {
        if (!isResizing) return;
        event.preventDefault();

        const coords = pointerCoords(event);
        const deltaX = initialX - coords.x;
        const deltaY = coords.y - initialY;

        const newWidth = Math.min(initialWidth + deltaX, window.innerWidth * 0.8);
        const newHeight = Math.min(initialHeight + deltaY, window.innerHeight * 0.8);

        ViewBoxsize.set({
            width: newWidth,
            height: newHeight
        })
    }

    onMount(() => {
        window.addEventListener('mousemove', handleMove);
        window.addEventListener('mouseup', handleEnd);
        window.addEventListener('touchmove', handleMove, { passive: false });
        window.addEventListener('touchend', handleEnd);

        return () => {
        window.removeEventListener('mousemove', handleMove);
        window.removeEventListener('mouseup', handleEnd);
        window.removeEventListener('touchmove', handleMove);
        window.removeEventListener('touchend', handleEnd);
        };
    });
</script>

<style>
    .box {
        position: absolute;
        right: 0px;
        top: 0px;
        border-bottom: 1px solid var(--risu-theme-borderc);
        border-left: 1px solid var(--risu-theme-borderc);
        width: 12rem;
        height: 12rem;
        z-index: 5;
    }

    .resize-handle {
        position: absolute;
        width: 16px;
        height: 16px;
        border-top: 1px solid var(--risu-theme-borderc);
        border-right: 1px solid var(--risu-theme-borderc);
        cursor: sw-resize;
        bottom: 0;
        left: 0;
        z-index: 10;
    }
</style>

<div class="box bg-darkbg/70" bind:this="{box}" style="width: {$ViewBoxsize.width}px; height: {$ViewBoxsize.height}px;">
    <!-- Your content here -->
    <TransitionImage classType='risu' src={getEmotion($CharEmotion, 'plain')}/>
    <div role="button" tabindex="0"
      class="resize-handle"
      onmousedown={handleStart}
      onmouseup={handleEnd}
      ontouchstart={handleStart}
      ontouchend={handleEnd}
    ></div>
</div>