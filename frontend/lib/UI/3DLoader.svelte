<script lang="ts">
    import { onDestroy, onMount } from 'svelte';

    interface Props {
        width?: number;
        height?: number;
    }

    let { width = 800, height = 600 }: Props = $props();

    let canvas = $state<HTMLCanvasElement | undefined>();
    let animationFrameId: number | undefined;

    onMount(async () => {
        const { Scene, PerspectiveCamera, WebGLRenderer, AmbientLight, DirectionalLight } = await import('three');

        const scene = new Scene();
        const camera = new PerspectiveCamera(75, width / height, 0.1, 1000);
        const renderer = new WebGLRenderer({ canvas, alpha: true });

        scene.add(new AmbientLight(0x666666));
        scene.add(new DirectionalLight(0x887766));

        camera.position.set(0, 10, 20);
        camera.lookAt(scene.position);

        renderer.setSize(width, height);

        const animate = () => {
            animationFrameId = requestAnimationFrame(animate);
            renderer.render(scene, camera);
        };

        animate();
    });

    onDestroy(() => {
        if (animationFrameId !== undefined) {
            cancelAnimationFrame(animationFrameId);
        }
    });
</script>

<div>
<canvas bind:this={canvas} style="width: {width}px; height: {height}px;"></canvas>
</div>
