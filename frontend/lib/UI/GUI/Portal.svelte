<script lang="ts">
	import { getAllContexts, mount, unmount } from "svelte";
	import PortalConsumer from "./PortalConsumer.svelte";

    interface Props {
        target?: HTMLElement;
        children: any;
    }

	const { target: target = document.body, children }:Props = $props();
	
	const context = getAllContexts();

	let instance: Record<string, unknown> | undefined;

	$effect(() => {
		instance = mount(PortalConsumer, { target, props: { children }, context })

		return () =>  {
			if (instance) {
				unmount(instance);
				instance = undefined;
			}
		}
	});
</script>